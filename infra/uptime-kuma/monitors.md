# Uptime Kuma monitors

Set these up in the Uptime Kuma dashboard (`https://climbos-uptime.fly.dev`)
after the first deploy; the first visit creates the admin account, so open it
right after deploying. Intervals are a
starting point. Alerts: email to the owner first (Resend SMTP), Slack later.

| Monitor | Type | Target | Interval | Healthy when |
| --- | --- | --- | --- | --- |
| climbOS site | HTTP(s) | `https://climbos.app/` | 60 s | 200 |
| climbOS app health | HTTP(s) - Json Query | `https://climbos.app/api/health`, query `ok`, expected `true` | 60 s | 200 and `ok` is true (app runs and Supabase answers) |
| Worker | HTTP(s) | `http://climbos-worker.internal:8080/healthz` (Fly private network) | 60 s | 200 (job runner running, database answers) |
| Supabase API | HTTP(s) | `https://<project-ref>.supabase.co/auth/v1/health`, header `apikey: <publishable key>` | 120 s | 200 |
| Supabase status | HTTP(s) - Keyword | `https://status.supabase.com/` keyword `All Systems Operational` | 300 s | keyword found (warning only) |
| GlitchTip | HTTP(s) | `https://errors.climbos.app/` | 300 s | 200 |
| Public landing pages | HTTP(s) | one published page, `https://climbos.app/p/<workspace>/<page>` | 300 s | 200 |
| TLS expiry | (option on the climbOS site monitor) | certificate expiry notification at 14 days | | |

Later, when they exist: Resend (`https://resend-status.com`), DataForSEO,
BetterContact, Sim and the Python tools service on the worker.

Notes:

- The worker has no public address. Uptime Kuma reaches it because both apps are
  in the same Fly.io organisation; `.internal` names only resolve there. The
  worker's health server listens on `::` so IPv6 private-network requests work.
- `/api/health` and `/healthz` return only `ok`, a state and `database: ok|down`;
  they never show versions, keys or error text. `/api/health` reuses its result
  for 15 seconds per server instance, so frequent checks don't load the database.
- The publishable Supabase key is safe to store in Uptime Kuma (it only works
  with row-level security). Never put the secret key there.
- A public status page can be made from the first four monitors and served at
  `status.climbos.app` (CNAME to `climbos-uptime.fly.dev`, then
  `fly certs add status.climbos.app --app climbos-uptime`).
- Back up Uptime Kuma's settings from Settings > Backup after changes; the Fly
  volume also has daily snapshots.
