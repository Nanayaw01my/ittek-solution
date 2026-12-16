const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const scheduler = fs.readFileSync(path.join(__dirname, '..', 'utils', 'scheduler.js'), 'utf8');
const autoBackup = fs.readFileSync(path.join(__dirname, '..', 'utils', 'autoBackup.js'), 'utf8');
const driveSrc = fs.readFileSync(path.join(__dirname, '..', 'utils', 'googleDrive.js'), 'utf8');

/** A real key pair, so the signature is verified rather than assumed. */
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const fresh = (env, fetchImpl) => {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('googleDrive')) delete require.cache[key];
  }
  for (const key of ['GOOGLE_DRIVE_KEY', 'GOOGLE_DRIVE_EMAIL',
    'GOOGLE_DRIVE_PRIVATE_KEY', 'GOOGLE_DRIVE_FOLDER_ID']) delete process.env[key];
  Object.assign(process.env, env);
  if (fetchImpl) global.fetch = fetchImpl;
  // eslint-disable-next-line global-require
  return require('../utils/googleDrive');
};

const EMAIL = 'ittek-backup@shop.iam.gserviceaccount.com';

/** Render stores a multi-line value with the newlines escaped. */
const escaped = privateKey.replace(/\n/g, '\\n');

const capturing = () => {
  const seen = {};
  const impl = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      const body = new URLSearchParams(opts.body.toString());
      seen.grant = body.get('grant_type');
      const [h, c, sig] = body.get('assertion').split('.');
      seen.signatureValid = crypto.createVerify('RSA-SHA256').update(`${h}.${c}`)
        .verify(publicKey, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
      seen.claims = JSON.parse(Buffer.from(c.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
      return { ok: true, json: async () => ({ access_token: 'tok-abc' }) };
    }
    seen.uploadUrl = u;
    seen.auth = opts.headers.Authorization;
    const raw = opts.body.toString('binary');
    seen.metadata = JSON.parse(raw.match(/\{"name".*?\}/)[0]);
    seen.body = raw;
    return { ok: true, json: async () => ({ id: 'file789', name: seen.metadata.name, size: '2048' }) };
  };
  return { seen, impl };
};

test('a key pasted with escaped newlines still signs', async () => {
  const { seen, impl } = capturing();
  const drive = fresh({
    GOOGLE_DRIVE_KEY: JSON.stringify({ client_email: EMAIL, private_key: escaped }),
    GOOGLE_DRIVE_FOLDER_ID: 'folder123',
  }, impl);

  await drive.uploadToDrive({ name: 'w.json.gz', data: Buffer.from('bytes') });
  assert.equal(seen.signatureValid, true,
    'Render escapes the newlines; a key read literally will not parse');
});

test('both ways of giving the account work', async () => {
  const whole = fresh({
    GOOGLE_DRIVE_KEY: JSON.stringify({ client_email: EMAIL, private_key: escaped }),
    GOOGLE_DRIVE_FOLDER_ID: 'f',
  });
  assert.equal(whole.driveConfigured(), true, 'the whole JSON key file');

  const split = fresh({
    GOOGLE_DRIVE_EMAIL: EMAIL,
    GOOGLE_DRIVE_PRIVATE_KEY: privateKey,
    GOOGLE_DRIVE_FOLDER_ID: 'f',
  });
  assert.equal(split.driveConfigured(), true, 'or the two fields separately');
});

test('a folder without a key, or a key without a folder, is not set up', () => {
  assert.equal(fresh({ GOOGLE_DRIVE_FOLDER_ID: 'f' }).driveConfigured(), false);
  assert.equal(fresh({ GOOGLE_DRIVE_EMAIL: EMAIL, GOOGLE_DRIVE_PRIVATE_KEY: privateKey })
    .driveConfigured(), false);
  assert.equal(fresh({}).driveConfigured(), false);
});

/** It must not be able to read the rest of the owner's Drive. */
test('it asks for the narrowest scope there is', async () => {
  const { seen, impl } = capturing();
  const drive = fresh({
    GOOGLE_DRIVE_KEY: JSON.stringify({ client_email: EMAIL, private_key: escaped }),
    GOOGLE_DRIVE_FOLDER_ID: 'folder123',
  }, impl);
  await drive.uploadToDrive({ name: 'w.json.gz', data: Buffer.from('b') });

  assert.equal(seen.claims.scope, 'https://www.googleapis.com/auth/drive.file',
    'drive.file is only the files this server creates');
  assert.equal(seen.grant, 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.equal(seen.claims.iss, EMAIL);
});

test('the file goes into the shared folder, with the token', async () => {
  const { seen, impl } = capturing();
  const drive = fresh({
    GOOGLE_DRIVE_KEY: JSON.stringify({ client_email: EMAIL, private_key: escaped }),
    GOOGLE_DRIVE_FOLDER_ID: 'folder123',
  }, impl);
  const file = await drive.uploadToDrive({
    name: 'ittek-weekly-2026-12-20.json.gz', data: Buffer.from('PRETEND-GZIP'),
  });

  assert.deepEqual(seen.metadata.parents, ['folder123']);
  assert.equal(seen.auth, 'Bearer tok-abc');
  assert.ok(seen.body.includes('PRETEND-GZIP'), 'the file itself must be in the request');
  assert.ok(seen.uploadUrl.includes('supportsAllDrives=true'),
    'a shop on a shared drive must not be told the folder does not exist');
  assert.equal(file.id, 'file789');
});

// ── the failures somebody will actually hit ─────────────────────────

test('a key that is not a key says so, and says what to paste', async () => {
  const drive = fresh({
    GOOGLE_DRIVE_EMAIL: EMAIL,
    GOOGLE_DRIVE_PRIVATE_KEY: 'this is not a PEM',
    GOOGLE_DRIVE_FOLDER_ID: 'f',
  });
  await assert.rejects(
    () => drive.uploadToDrive({ name: 'x', data: 'y' }),
    /private key could not be read[\s\S]*BEGIN and END/
  );
});

test("Google's own refusal reaches the screen", async () => {
  const drive = fresh({
    GOOGLE_DRIVE_EMAIL: EMAIL, GOOGLE_DRIVE_PRIVATE_KEY: privateKey, GOOGLE_DRIVE_FOLDER_ID: 'f',
  }, async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }),
  }));
  await assert.rejects(
    () => drive.uploadToDrive({ name: 'x', data: 'y' }),
    /invalid_grant — Invalid JWT Signature/
  );
});

/** The commonest mistake of all: the folder was never shared. */
test('an unshared folder is named as the likely cause', async () => {
  const drive = fresh({
    GOOGLE_DRIVE_EMAIL: EMAIL, GOOGLE_DRIVE_PRIVATE_KEY: privateKey, GOOGLE_DRIVE_FOLDER_ID: 'f',
  }, async (url) => (String(url).includes('oauth2')
    ? { ok: true, json: async () => ({ access_token: 't' }) }
    : { ok: false, status: 404, json: async () => ({ error: { message: 'File not found: f.' } }) }));

  await assert.rejects(
    () => drive.uploadToDrive({ name: 'x', data: 'y' }),
    /shared with the service account/
  );
});

// ── when it runs ────────────────────────────────────────────────────

test('the weekly job is Sunday, after the nightly one', () => {
  assert.ok(scheduler.includes("name: 'weekly_offsite_backup'"));
  assert.ok(/dayOfWeek: 0,\s*\n\s*hour: 3/.test(scheduler),
    'Sunday at three, after the nightly backup at two');
  assert.ok(scheduler.includes('retryOnFail: true'),
    'a week without its off-site copy is the point of having one');
});

/** The field is new; every existing job must be untouched by it. */
test('a job with no day still runs every day', () => {
  assert.ok(scheduler.includes(
    'if (job.dayOfWeek !== undefined && now.getUTCDay() !== job.dayOfWeek) continue;'
  ), 'absent means daily, as it was before');
});

test('the weekly copy makes its own backup rather than reusing the night’s', () => {
  const weekly = autoBackup.slice(autoBackup.indexOf('const runWeeklyOffsiteBackup'));
  assert.ok(weekly.includes('await createBackup()'),
    'reaching for last night’s file would make the second line depend on the first');
});

test('an unconfigured Drive tells the owners instead of failing silently', () => {
  const weekly = autoBackup.slice(autoBackup.indexOf('const runWeeklyOffsiteBackup'));
  assert.ok(weekly.includes('if (!driveConfigured())'));
  assert.ok(weekly.includes('notifyOwners'));
  assert.ok(weekly.includes("tag: 'drive-not-set-up'"), 'tagged, so it is said once and not nightly');
});

/** Tidying up must never be the reason a backup is recorded as failed. */
test('pruning cannot fail the job', () => {
  const prune = driveSrc.slice(driveSrc.indexOf('const pruneDriveBackups'));
  assert.ok(prune.includes('try {') && prune.includes('return 0;'),
    'a folder that grows is a smaller problem than a backup that stopped');
});

test('a year of weekly copies is kept', () => {
  assert.ok(driveSrc.includes('const KEEP_WEEKS = 52'),
    'a fault that corrupts data slowly is only recoverable from before it started');
});
