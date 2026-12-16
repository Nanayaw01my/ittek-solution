const crypto = require('crypto');

/**
 * Putting a file into the shop's Google Drive.
 *
 * The nightly backup already goes to Cloudinary. This is the second
 * line, and the whole point of it is that it is somewhere else: if the
 * Cloudinary account is lost, suspended or simply stops being paid
 * for, thirty nights of backups go with it. A copy in a folder the
 * owner can open in their own browser survives that.
 *
 * Written against Google's HTTP API with nothing but Node's own crypto
 * and fetch. The official library is fifteen megabytes and pulls in a
 * hundred packages, which is a lot of machinery on a small Render
 * instance for "sign a token and POST a file".
 *
 * A SERVICE ACCOUNT, not the owner's own Google login. A login would
 * mean storing somebody's password or a refresh token that expires
 * when they change it; a service account is a key the shop issues to
 * the server, revocable on its own, and it cannot read the owner's
 * mail or anything else in the account.
 */

/** Only files this server creates. It cannot see the rest of the Drive. */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const FILES_URL = 'https://www.googleapis.com/drive/v3/files';

/**
 * The service account, from the environment.
 *
 * Two shapes are accepted because Google hands out one and Render's
 * settings page suits the other: the whole JSON key file in
 * GOOGLE_DRIVE_KEY, or the two fields that matter set separately. A
 * shop that pasted the JSON and a shop that pasted the email and key
 * must both work, or the one that guessed wrong is told its backups
 * are not configured and has no idea why.
 */
const account = () => {
  const raw = process.env.GOOGLE_DRIVE_KEY;
  if (raw && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.client_email && parsed.private_key) {
        return { email: parsed.client_email, key: parsed.private_key };
      }
    } catch {
      // Falls through to the separate variables, and driveConfigured
      // reports it as not set up rather than throwing at 4am.
    }
  }

  const email = process.env.GOOGLE_DRIVE_EMAIL;
  const key = process.env.GOOGLE_DRIVE_PRIVATE_KEY;
  if (email && key) return { email, key };
  return null;
};

/**
 * Render stores a multi-line value with the newlines escaped, so the
 * key arrives as one line of "-----BEGIN...\n...". PEM parsing then
 * fails with an error that says nothing about why.
 */
const pem = (key) => String(key).replace(/\\n/g, '\n').trim();

/** Where the copies go. A folder the owner shared with the service account. */
const folderId = () => process.env.GOOGLE_DRIVE_FOLDER_ID || '';

const driveConfigured = () => Boolean(account() && folderId());

/** base64url, which a JWT needs and Buffer does not do by that name. */
const b64 = (input) => Buffer.from(input).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * A signed assertion that this server is the service account, traded
 * for an access token. Good for an hour; not cached, because the job
 * runs once a week and an hour-old token in memory is of no use to it.
 */
const accessToken = async () => {
  const who = account();
  if (!who) throw new Error('No Google service account is set on the server.');

  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64(JSON.stringify({
    iss: who.email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  }));

  let signature;
  try {
    signature = crypto.createSign('RSA-SHA256')
      .update(`${header}.${claims}`)
      .sign(pem(who.key), 'base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch (err) {
    // Almost always the key, and almost always the newlines in it.
    throw new Error(
      `The Google private key could not be read (${err.message}). `
      + 'Paste the whole key including the BEGIN and END lines.'
    );
  }

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    /**
     * Google's own words, kept. "invalid_grant" means the clock or the
     * key; "unauthorized_client" means the account exists and has not
     * been allowed. Replacing either with "could not sign in" would
     * throw away the one clue there is.
     */
    throw new Error(
      `Google refused the key: ${body.error || res.status}`
      + `${body.error_description ? ` — ${body.error_description}` : ''}`
    );
  }
  return body.access_token;
};

/**
 * Upload one file into the shared folder.
 *
 * Multipart rather than resumable: a gzipped shop database is a few
 * megabytes, and resumable upload is three round trips and a session
 * to manage for a file that fits in one request.
 */
const uploadToDrive = async ({ name, data, mimeType = 'application/gzip' }) => {
  if (!driveConfigured()) throw new Error('Google Drive is not set up on this server.');

  const token = await accessToken();
  const boundary = `ittek${crypto.randomBytes(12).toString('hex')}`;

  const metadata = JSON.stringify({ name, parents: [folderId()] });
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`
      + `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
    ),
    Buffer.isBuffer(data) ? data : Buffer.from(data),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const res = await fetch(
    // supportsAllDrives, so a shop using a shared drive rather than
    // "My Drive" is not told the folder does not exist.
    `${UPLOAD_URL}?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,createdTime`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = out?.error?.message || `HTTP ${res.status}`;
    throw new Error(
      `Google Drive refused the file: ${why}`
      + (res.status === 404
        ? ' — check the folder id, and that the folder is shared with the service account.'
        : '')
    );
  }
  return out;
};

/** What is in the folder, newest first. */
const listDriveBackups = async ({ limit = 60 } = {}) => {
  if (!driveConfigured()) return [];
  const token = await accessToken();

  const params = new URLSearchParams({
    q: `'${folderId()}' in parents and trashed = false`,
    orderBy: 'createdTime desc',
    pageSize: String(Math.min(100, limit)),
    fields: 'files(id,name,size,createdTime)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const res = await fetch(`${FILES_URL}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error?.message || `HTTP ${res.status}`);
  return out.files || [];
};

/**
 * Keep a year of weekly copies and delete the rest.
 *
 * Fifty-two is a deliberate number: a fault that corrupts data slowly
 * — a bad import, a wrong price applied for months — is only
 * recoverable if there is a copy from before it started.
 */
const KEEP_WEEKS = 52;

const pruneDriveBackups = async ({ keep = KEEP_WEEKS } = {}) => {
  try {
    const files = await listDriveBackups({ limit: 100 });
    const old = files.slice(keep);
    let deleted = 0;
    for (const file of old) {
      const token = await accessToken();
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(`${FILES_URL}/${file.id}?supportsAllDrives=true`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) deleted += 1;
    }
    return deleted;
  } catch (err) {
    // Housekeeping. A folder that grows is a far smaller problem than
    // a backup job that stops because it could not tidy up.
    console.error('[Drive] Could not prune old copies:', err.message);
    return 0;
  }
};

module.exports = {
  driveConfigured, uploadToDrive, listDriveBackups, pruneDriveBackups,
  accessToken, account, folderId, pem, SCOPE, KEEP_WEEKS,
};
