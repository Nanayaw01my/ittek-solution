# The weekly backup into Google Drive

The shop's database is backed up **every night at 2am** already. That copy
goes to Cloudinary and to the owner's inbox, and the last thirty nights are
kept.

This is the **second line**: one copy a week, every Sunday at 3am, into a
folder in the shop's own Google Drive, and a year of them is kept.

## Why bother, when the nightly one works

The nightly copies all live in one Cloudinary account. If that account is
lost, suspended, or simply stops being paid for, all thirty go at once — and
nobody would notice until the day they were needed.

A copy in the shop's own Drive survives that. It is a different company, a
different login, and the owner can open the folder in a browser and see the
files with their own eyes.

A year of weekly copies also covers the slow kind of disaster the nightly
ones cannot: a bad import, or a wrong price applied for months. Thirty days
of backups all contain the mistake. A copy from before it started does not.

## What you need to do, once

It takes about ten minutes and is done once, for good.

### 1. Make a folder in Google Drive

In the shop's Google account, make a folder — call it `ITTEK Backups`.

Open it, and look at the address bar:

```
https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz
                                       └──────── this part ────────┘
```

That is the **folder id**. Keep it to hand.

### 2. Make a service account

A service account is a key the shop issues to the server. It is not anybody's
login: it cannot read the owner's mail, and it can be revoked on its own
without changing anyone's password.

1. Go to <https://console.cloud.google.com/> and sign in with the shop's
   Google account.
2. Make a project, or pick one. Any name.
3. **APIs & Services → Library**, search for **Google Drive API**, press
   **Enable**.
4. **APIs & Services → Credentials → Create credentials → Service account**.
   Name it `ittek-backup`. Press through the optional steps.
5. Open the new service account, go to **Keys → Add key → Create new key →
   JSON**. A `.json` file downloads. **This is the key — treat it like a
   password.**
6. On that same page, copy the service account's **email address**. It looks
   like `ittek-backup@your-project.iam.gserviceaccount.com`.

### 3. Share the folder with the service account

Back in Google Drive: right-click the `ITTEK Backups` folder → **Share** →
paste the service account's email address → give it **Editor** → **Send**.

**This step is the one everybody forgets.** Without it the server can sign in
perfectly and still be told the folder does not exist.

### 4. Put them on the server

In Render → the service → **Environment**, add two variables:

| Name | Value |
|---|---|
| `GOOGLE_DRIVE_KEY` | the entire contents of the `.json` file you downloaded |
| `GOOGLE_DRIVE_FOLDER_ID` | the folder id from step 1 |

Paste the JSON whole, braces and all. Render will escape the newlines inside
it; the server expects that and handles it.

If pasting the whole file is awkward, the two fields that matter can be given
separately instead:

| Name | Value |
|---|---|
| `GOOGLE_DRIVE_EMAIL` | `ittek-backup@your-project.iam.gserviceaccount.com` |
| `GOOGLE_DRIVE_PRIVATE_KEY` | the `private_key` field, including the BEGIN and END lines |

Save. Render restarts the service.

### 5. Check it

Open **Backup & Restore** in the app. The panel reads **Weekly copy — Google
Drive**. Press **Save one now** — do not wait until Sunday to find out
whether the key was pasted correctly.

Within a few seconds the file appears in the list and in the Drive folder.

## When something is wrong

The screen repeats Google's own words, because they say which of the four
settings is at fault:

| What it says | What it means |
|---|---|
| *Still needed on the server: …* | That variable is not set on Render |
| *The Google private key could not be read* | The key is truncated or mangled. Paste it whole, including the BEGIN and END lines |
| *Google refused the key: invalid_grant* | Usually the key is for a deleted service account, or the server clock is far out |
| *Google refused the key: unauthorized_client* | The Drive API was never enabled (step 2.3) |
| *…check the folder id, and that the folder is shared* | Step 3 was skipped, or the folder id is wrong |

## What it does, exactly

- **Sunday, 3am.** After the nightly backup at 2am, so the two never read the
  database at the same moment.
- Makes **its own** backup rather than reusing the night's file. The point of
  a second line is that it does not depend on the first.
- Compresses it — a shop's data is JSON, which gzips to about a tenth.
- Uploads it as `ittek-weekly-YYYY-MM-DD.json.gz`.
- Deletes anything past the newest **52**, so the folder stays bounded.
- Tells the owners it ran, in Notifications.
- If Drive is not set up, says so once rather than failing in silence.

## Restoring from one

1. Download the `.json.gz` file from Drive.
2. Unzip it. You get a `.json` file.
3. **Backup & Restore → Restore Backup**, and upload the `.json`.

Restoring empties the database and writes the file over the top of it, so it
is **Super Admin only**. Take a fresh backup first.

## What the service account can and cannot do

The server asks for the scope `drive.file`, which is the narrowest Google
offers: **only files this server itself created**. It cannot list, read or
delete anything else in the Drive account, even in the shared folder.

The key is never written into the code or the database. It lives only in
Render's environment settings.
