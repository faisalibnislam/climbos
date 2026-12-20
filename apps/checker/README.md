# climbOS checker

Asks mail servers whether a mailbox exists. It is [Reacher](https://docs.reacher.email), unchanged, on a machine of our own. Only the runner talks to it. What it can't settle goes to MillionVerifier.

**Not deployed yet, and never tried against real mail servers.** The tests use stand-ins (`apps/runner/test/mail.ts`).

## Where to run it

Two things decide whether it works: outgoing port 25 has to be open, and the server's address needs a clean name with mail providers. Many providers refuse cloud addresses, so expect a share of addresses to go on to MillionVerifier.

- **Fly.io** (`fly.toml` here): close to the runner and private, but Fly addresses are often refused. Pair it with a SOCKS5 proxy made for this, set as `RCH__PROXY__HOST`, `RCH__PROXY__PORT`, `RCH__PROXY__USERNAME` and `RCH__PROXY__PASSWORD`.
- **A small server elsewhere**, such as Hetzner, which opens port 25 on request. Run the same image with the same settings. It is then on the internet, so put HTTPS in front and set the secret.

## Setting it up

1. Create the server, then give it a secret: `fly secrets set RCH__HEADER_SECRET=…` (any long random text).
2. Point `checker.climbos.app` at its address and set the reverse DNS to the same name.
3. On the runner: `fly secrets set REACHER_URL=http://climbos-checker.internal:8080 REACHER_SECRET=… MILLIONVERIFIER_KEY=…`
4. Check a few addresses of your own, including one that doesn't exist.
5. Open it to customers: `npx convex env set EMAIL_CHECKS on`. Until then the app says email verification isn't open, and the home page doesn't mention it.

The runner works with only one of the two. Without `REACHER_URL` every address goes to MillionVerifier, which costs about $3.90 per 1,000 in packs of 10,000. Without `MILLIONVERIFIER_KEY` the unsettled ones stay Unknown, which is free for the customer.

## Runner settings

| Setting | Default | Meaning |
|---|---|---|
| `EMAILS_AT_ONCE` | 10 | Addresses being checked at the same time |
| `MAIL_GAP_MS` | 500 | Pause between two questions to one domain |
| `MILLIONVERIFIER_COST` | 3900 | What one paid check costs us, in millionths of a dollar |
