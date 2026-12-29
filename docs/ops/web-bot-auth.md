# Signed visits (Web Bot Auth): what the owner does

climbOS's cloud runner can sign every request it sends to a tested website, so that a firewall can tell climbOS from someone who only claims to be it. It is built and switched off. Nobody has made a key or registered climbOS anywhere.

Signing says who we are. The site still decides, and when it asks for proof of a person anyway, the test ends with the same message as before. Facts below were read from the linked pages on 29 December 2026.

## Decide this first

Cloudflare calls a robot verified only if it [obeys robots.txt](https://developers.cloudflare.com/bots/concepts/bot/verified-bots/) and says honestly what it does. climbOS asks robots.txt for sites that a team marked as not its own, for rivals and for competitor watches. For a team's own website it doesn't ask, and "own" is the team's word. Either ask robots.txt there too before you submit, or say plainly in the submission that people start these visits for their own sites.

Cloudflare also wants a public page that describes the robot and matches the privacy policy, terms and product pages. climbOS has no such page yet.

## 1. Make the key

On a trusted Mac, in `apps/runner`, with a new folder outside every repository:

```
node --import tsx ops/web-bot-auth.ts make --out ~/climbos-bot-key
```

| File | What it is | Where it goes |
|---|---|---|
| `runner.env` | the private key | Fly only: `fly secrets import -a climbos-runner < ~/climbos-bot-key/runner.env` |
| `website.json` | the public key, signed for climbos.app | Vercel, Production: the whole content as `WEB_BOT_AUTH_DIRECTORY`, then redeploy |

The script never prints the private key and never writes over a file. Keep `runner.env` in a password manager and delete the folder afterwards. Never put it in the website, the Mac app or the repository: whoever has it can sign as climbOS.

Set the website first. Then open https://climbos.app/.well-known/http-message-signatures-directory and check that it answers 200 with one key. The path must not redirect, and Cloudflare must be able to read it without a check of its own.

Setting the Fly secret restarts the runner and starts the signing. To stop, run `fly secrets unset WEB_BOT_AUTH_KEY -a climbos-runner`.

## 2. Register

### Shopify

Guide: https://shopify.dev/docs/api/usage/web-bot-auth. You need a Shopify organization or store account with the permission "Register and manage web bots".

1. Open **Settings > Users > Security**. Under **Web Bot Auth**, click **Add web bot**.
2. Bot name `climbos`, directory `climbos.app`, and the category that fits best, such as Search engine optimization or Accessibility.
3. Copy the text in **Challenge**. It is good for an hour. Sign it:
   ```
   node --import tsx ops/web-bot-auth.ts prove --key ~/climbos-bot-key/runner.env --challenge 'shopify-web-bot-verify-v1|…' --out ~/climbos-bot-key/answer.txt
   ```
4. Paste the content of `answer.txt` into **Signature** and click **Add web bot**. The status becomes Active.

Verified robots get consistent identification and higher limits than unverified ones. Shopify says it "might still throttle or block" them. It reads the directory again every day.

### Cloudflare

Guide: https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/

1. In the dashboard, open **BotBase > Submission form** (https://dash.cloudflare.com/?to=/:account/application-security/botbase/form).
2. Identity attestation method: **Web Bot Auth**. Signature URL: the full address of the directory.
3. Fill in the rest. "SEO" is the behavior that covers site audits and accessibility checks. Submit, and follow it under **Submission history**.

Cloudflare reviews each submission and can decline it. After approval a key can take a day to work. Site owners can still block verified robots, and Cloudflare can take the status away.

### Vercel

1. Send the form at https://bots.fyi/new-bot: name, what it does, documentation page, how to verify it (Web Bot Auth, with the directory's address) and a contact email.

Vercel says its bot protection and Attack Mode [let verified robots through](https://vercel.com/docs/bot-management). Its page gives no time for a review and no promise to accept. It doesn't say which form of `Signature-Agent` it reads; climbOS sends Cloudflare's.

## 3. Each year, and for a new key

The proof on the public keys lasts 365 days. Before it ends, run `publish --key runner.env --out website.json`, set `WEB_BOT_AUTH_DIRECTORY` again and redeploy. Once it has ended, Cloudflare refuses the directory. Shopify still takes it, with a warning.

To replace a key, make a second one in another folder. Publish both with `publish --key new/runner.env --also old/runner.env --out both.json`, wait a day, change the Fly secret, and then publish the new one alone.

## How it works

- `apps/runner/src/sign.ts` signs, and `apps/runner/src/badge.ts` decides what a request carries. Only the tested website's own address, with and without "www.", is signed, over https. Other hosts never get a signature, also after a redirect.
- Shopify and Cloudflare read `Signature-Agent` in two forms, and each refuses the other's. Shopify wants `sig1="<directory>"` and `"signature-agent";key="sig1"`. Cloudflare wants `"https://climbos.app"` and refuses both of those. So climbOS sends Shopify's form to `*.myshopify.com` and to any host whose answers carry Shopify's headers, and Cloudflare's form to everyone else. A store on its own address is first asked in Cloudflare's form. If it refuses, it is asked once more in Shopify's.
- When a team has set the site's own key (Site access), that goes to its address in place of our signature, because both use the same headers.
- A signature is made for each request and ends after five minutes.
- **The user agent stays a browser's.** Cloudflare allows that for signed robots. Naming climbOS there could make a site show a robot's version of a page, and the test would then judge something no visitor sees. The signature names us to anyone who checks it, but a site that only reads user agents won't notice us.
- Tests on a Mac aren't signed, and neither are share links of prototypes, sign-in windows, films, event streams, web sockets, forms with files and single files over 20 MB.
- With a key set, the runner fetches the website's own files itself. On this Mac a page of 92 files took about 0.15 seconds longer to load, so load times in reports go up a little. The browser's cache is off in such visits.

## Before switching it on

With signing on, the runner fetches the site's own files itself, so the browser's loading times aren't what people would see. The checks "First content appears" and "Pages finish loading" then say "Not checked", and grades can shift once although a website stayed the same (they count 3 and 2 in the technical grade). Tell people before, or first build a way to measure those times without the signature.
