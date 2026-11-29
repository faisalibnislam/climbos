# Database backups

A nightly logical backup of the climbOS database, kept outside Supabase so a
Supabase account or project problem can't take both copies. It adds to
Supabase's own daily backups (and point-in-time recovery, once bought); it
doesn't replace them. Nothing here has been run against a real project yet.

```
Fly scheduled machine (climbos-backup, daily)
  pg_dump --format=custom  ->  pg_restore --list (archive check)
  -> age -r <public key>   ->  Tigris bucket climbos-backups/<prefix>climbos-<UTC time>.dump.age
  -> size check, prune by retention  ->  Uptime Kuma push heartbeat
```

| File | What |
| --- | --- |
| `Dockerfile` | `postgres:17.11-alpine3.24` (pinned by digest) with `age`, the AWS CLI, `bash`, `curl` |
| `backup.sh` | The nightly job (the image's entrypoint) |
| `retention.sh` | Picks backups to delete; tested by `tests/backup-retention.test.ts` |
| `restore.sh` | Download, check, decrypt and restore; run on your own computer |
| `fly.toml` | App `climbos-backup`, used only to build and push the image |

## Retention

Grandfather-father-son, counted in periods that have a backup (as restic
does), so missed nights never push the last good backups out:

- the newest backup of each of the newest **14 days**,
- of each of the newest **8 weeks** (Monday to Sunday, UTC),
- of each of the newest **12 months**.

That is about 33 objects at steady state. The newest backup is always kept,
and keys that don't look like `climbos-YYYY-MM-DDTHHMMSSZ.dump.age` are never
deleted. Don't add a Tigris lifecycle rule that deletes by age; it would delete
the monthly backups. Change the counts with `BACKUP_KEEP_DAILY`,
`BACKUP_KEEP_WEEKLY` and `BACKUP_KEEP_MONTHLY`.

## Environment

| Name | Secret | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Supabase > Connect > session pooler (port 5432) or direct connection. Not the transaction pooler (6543) |
| `BACKUP_AGE_RECIPIENT` | no | The age **public** key (`age1…`), several separated by spaces. The script refuses anything else |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | yes | From `fly storage create` (Tigris). Scope them to this bucket |
| `AWS_ENDPOINT_URL_S3` | no | `https://fly.storage.tigris.dev` |
| `AWS_REGION` | no | `auto` (default) |
| `BACKUP_BUCKET` | no | `climbos-backups` |
| `BACKUP_PREFIX` | no | Default `db/`. Use `prod/` and `dev/` for two databases in one bucket |
| `BACKUP_HEARTBEAT_URL` | yes* | Uptime Kuma push URL. *It holds the monitor's token |
| `BACKUP_KEEP_DAILY`, `BACKUP_KEEP_WEEKLY`, `BACKUP_KEEP_MONTHLY` | no | Default 14, 8, 12 |
| `BACKUP_PRUNE` | no | `false` skips deleting |
| `BACKUP_WORK_DIR` | no | Default `/tmp`. Needs about twice the compressed dump size |

Exit codes: 0 done, 1 failed (no heartbeat, so Uptime Kuma alerts), 2 bad
configuration. A failed prune or heartbeat only logs a warning, since the
backup is already uploaded.

## Set up (owner, once)

1. **Postgres version.** In the Supabase SQL editor run `select version();`.
   The image's `pg_dump` (17) must be the same major version or newer. If
   Supabase moves to Postgres 18, move the image to `postgres:18.x-alpine` first.
2. **Encryption key, offline.** On your own computer:
   `age-keygen -o climbos-backup.key`. Put the whole file (it holds the
   private key) in the password manager, note the printed public key
   (`age1…`), then delete the file. The private key never goes on Fly,
   GitHub or in chat. Optional: a second key for a second person, passed as a
   second recipient.
3. **Bucket.** `fly storage create --name climbos-backups --org <org>` (private
   by default). Save the access key pair it prints only into the Fly secrets
   below. No lifecycle rule (see Retention). <!-- verify: Tigris bucket-scoped keys; `fly storage create` flags -->
4. **Database role.** The dump needs to read every table, including
   `auth.users`. Start with the `postgres` role's session pooler URL; a
   dedicated read-only role (`pg_read_all_data`) is better once checked on
   Supabase. <!-- verify: whether Supabase lets you grant pg_read_all_data -->
5. **Heartbeat.** In Uptime Kuma add a monitor of type **Push**, name
   "Database backup", heartbeat interval 26 hours (93600 s) and retries 0, so
   one missed night alerts. Copy its push URL.
6. **App, secrets, image, schedule** (from the repository root; type values
   in your own terminal with a leading space, or use `fly secrets import`):

   ```sh
   fly apps create climbos-backup
   fly secrets set --app climbos-backup --stage \
     DATABASE_URL=... BACKUP_AGE_RECIPIENT=age1... \
     AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... BACKUP_HEARTBEAT_URL=...
   fly deploy infra/backup --config infra/backup/fly.toml --build-only --push --image-label v1
   fly machine run registry.fly.io/climbos-backup:v1 --app climbos-backup --schedule daily \
     --region iad --vm-size shared-cpu-1x --vm-memory 512 --restart no \
     --env BACKUP_BUCKET=climbos-backups --env AWS_ENDPOINT_URL_S3=https://fly.storage.tigris.dev \
     --env AWS_REGION=auto --env BACKUP_PREFIX=prod/
   ```

   <!-- verify: that app secrets reach a machine created with `fly machine run`, and the --build-only/--image-label flags -->

   `--schedule daily` lets Fly pick the time of day; it isn't configurable.
   Don't run plain `fly deploy` for this app: it would create an always-on
   machine that restarts the backup in a loop.
7. **First run now:** `fly machine start <id> --app climbos-backup`, then
   `fly logs --app climbos-backup` (look for `backup: done:`), check the
   object in the bucket and the green heartbeat in Uptime Kuma.
8. Do the restore drill below once, then record the date in `HANDOFF.md`.

To update the image: change the files, `fly deploy … --build-only --push
--image-label v2`, then `fly machine update <id> --app climbos-backup --image
registry.fly.io/climbos-backup:v2`.

## Restore drill (every quarter)

Proves the backups can be read back. About 30 minutes. Do it on your own
computer with `age`, Postgres 17 client tools and the AWS CLI installed.

1. Create a scratch Supabase project (Free plan is fine, e.g.
   `climbos-restore-drill`). Don't apply any migrations to it.
2. Fetch the age private key from the password manager into a file
   (`chmod 600`), and a read-only key pair for the bucket.
3. Run, with the scratch project's **session pooler** URL:

   ```sh
   export AGE_IDENTITY_FILE=./climbos-backup.key
   export BACKUP_BUCKET=climbos-backups BACKUP_PREFIX=prod/ AWS_ENDPOINT_URL_S3=https://fly.storage.tigris.dev
   export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
   export RESTORE_DATABASE_URL='postgresql://postgres.<scratch-ref>:<password>@aws-0-us-east-1.pooler.supabase.com:5432/postgres'
   export RESTORE_CONFIRM_HOST=aws-0-us-east-1.pooler.supabase.com
   infra/backup/restore.sh latest
   ```

   It downloads the newest backup, checks its SHA-256 against the upload,
   decrypts it, checks the archive, restores `auth.users` and
   `auth.identities` rows, then the `public` and `graphile_worker` schemas
   (tables, data, functions, policies, grants), and prints row counts.
   <!-- verify: auth.identities' columns match between the source and a new project; if Supabase Auth has changed them, restore auth.users only (-t users) and re-link identities by signing in -->
4. Check the counts against production (Admin console > Overview, or the same
   queries in the SQL editor). In the scratch project's SQL editor, check that
   row-level security is on: `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where nspname = 'public' and relkind = 'r' and not relrowsecurity;` returns no rows.
5. Optional: point a local web app at the scratch project
   (`apps/web/.env.local`) and sign in.
6. Delete the scratch project, the decrypted files and the key file. Write
   the date, the backup's name and the counts in `HANDOFF.md`.

`RESTORE_MODE=download` only downloads, checks and decrypts, and prints the
dump's path (for `pg_restore -t <table>` of a single table).
`RESTORE_MODE=full` restores every schema without owners or grants, into a
plain Postgres. `RESTORE_CONFIRM_HOST` must equal the target's host, so a
mistyped URL can't restore over the wrong database.

For a real recovery into a fresh production project, follow the same steps
into the new project, then re-point Vercel and the worker at it. Restoring
into the damaged project itself isn't supported by this script; use
Supabase's dashboard restore for that.

## Tested

`tests/backup-retention.test.ts` checks the retention choice. `backup.sh`
and `restore.sh` were run end to end on 2026-11-29 against a local Postgres
17.11 with every migration applied, with a stand-in for the AWS CLI (a local
folder as the bucket): the dump, archive check, encryption, upload, size
check, pruning of 667 of 697 seeded backups, heartbeat, `latest` lookup,
checksum check, decryption and the `supabase`-mode restore (183 functions and
149 policies restored, grants intact). Not yet run: the image build, Fly, Tigris and a
Supabase project.
