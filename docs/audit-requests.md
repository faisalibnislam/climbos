# Audits from your own website

For whoever builds the website that offers audits (Airly first). climbOS runs the audit; your website asks for it and, if you like, sends the emails.

There are two ways to connect. With a key you copy it once and add a webhook by hand, as described next. If your website has settings of its own, it can offer a Connect button instead: see [Connect without a key](#connect-without-a-key). The calls and messages are the same afterwards.

## Before you start

1. In climbOS, open **Audit requests**, then **Connections**, and press **Connect a website**. Copy the key. It is shown once and can only hand in requests.
2. Put it on your server as `CLIMBOS_KEY`. Never put it in a page, an app or a prompt.
3. Choose the settings there: what runs, when it starts, what people get, who writes to them, and the most it may cost in a month.
4. If your own system sends the emails, add a webhook under **Settings, API and apps** with the four `request.` events, and keep its signing secret as `CLIMBOS_WEBHOOK_SECRET`.

## Connect without a key

An owner or admin of the climbOS team presses Connect on your website, then Allow in climbOS. It is OAuth 2.1 with PKCE, and every address is in `https://climbos.app/.well-known/oauth-authorization-server`. The team must have been let in for the API.

1. **Register once.** `POST /oauth/register` with `{ "client_name": "Airly", "redirect_uris": ["https://airly.io/…"] }`. Keep the `client_id`. There is no client secret.
2. **Send the person to climbOS:** `GET /connect` with `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state` and `scope=requests:write`. This scope always stands alone: whatever else you ask for with it is left out.
3. **Swap the code** within a minute: `POST /oauth/token` with `grant_type=authorization_code`, `code`, `client_id`, `redirect_uri` and `code_verifier`. This is when the connection is made. It appears under **Audit requests, Connections**, named after your app and with the usual settings: 5,000 credits a month at most, and people confirm by email.
4. **Set your webhook** with the access token:

   ```
   POST https://climbos.app/api/v1/requests/webhook
   { "url": "https://airly.io/api/climbos" }

   200 { "url": "https://airly.io/api/climbos", "secret": "whsec_…" }
   ```

   It gets the four `request.` events, for your own connection's requests only. The secret is in this answer and nowhere else. Calling again replaces the address and the secret, and messages still waiting go to the new address. `DELETE` on the same address takes the webhook away (204). A connection with a key can use both calls too.
5. **Refresh.** An access token lasts an hour. `POST /oauth/token` with `grant_type=refresh_token`, `refresh_token` and `client_id` gives you a new pair for the same connection. Keep the new refresh token each time: using an old one again ends the access. Refresh at least once in 60 days.

Use the access token wherever this guide says key. It works for the calls under `/api/v1/requests` and for nothing else, not even `GET /me`.

**When it ends.** `POST /oauth/revoke` with either token, Disconnect in climbOS, or the person who allowed it no longer being an admin ends the access and removes the webhook. Calls then answer 401. The connection's settings and requests stay. When the same app connects to the same team again, it gets them back, any older access ends, and you set the webhook again. An app counts as the same by its `client_id`, or by the same name and the same https redirect address. If someone removes the connection in climbOS, the next one starts fresh.

**Who writes to people.** Your website does, while its webhook is set. Without one, climbOS sends both the email that confirms an address and the one with the result, in the team's name. That covers audits still running when you disconnect: they finish, and climbOS writes to the person. A webhook of the whole team that listens for these events counts as listening.

## The address box

The page sends the form to your server, and your server calls climbOS. A Next.js route:

```ts
// app/api/audit/route.ts
export async function POST(request: Request) {
  const { website, email, name, mayTest, formId } = await request.json();
  const r = await fetch("https://climbos.app/api/v1/requests", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.CLIMBOS_KEY}`, "content-type": "application/json", "idempotency-key": String(formId) },
    body: JSON.stringify({ url: website, email, name: name || undefined, may_test: mayTest === true, visitor_ip: request.headers.get("x-real-ip") ?? undefined }),
  });
  const answer = await r.json();
  // `says` and `error.message` are written for the visitor to read.
  return Response.json({ ok: r.ok, message: r.ok ? answer.says : answer.error.message, id: answer.id ?? null }, { status: r.ok ? 200 : r.status });
}
```

The form needs a website, an email address and a tick box: "This is my website, or I may have it tested." `formId` is a random id made when the form opens, so pressing twice makes one audit.

## A report in another language

Add `language` to the request, with an id from `languages` in the options, such as `de`. Leave it out for English. Any other value is refused with a sentence that lists the ones there are.

- The report, its PDF, and the texts in `checks` and `result` come in that language, in answers and in webhooks. `report_url` opens the translated report.
- The answer carries `language`, and once it is ready also `report_language`, the language the report really came in. It is `en` if the translation didn't work.
- The translation is paid from the request's own limit. The most a request may cost goes up by what a long report takes to translate, and that counts toward the month's limit too.
- climbOS's own emails and the page behind the confirming link are in English, whatever the language. The email with the result quotes the problems in English and has a button such as "Read the report in German". If your visitors should get emails in their language, send them yourself: the webhooks have everything you need, including `language`.

## Files

A deck, a document, pictures or an email file can be audited too. Ask `GET /api/v1/requests/options?files=true` for what a file can be used for. Without `files=true` the options leave out every type that needs a file, so a chat that can't take one never offers it.

1. **Ask for an address**, one for each file. Send the exact size in bytes, and the visitor's network address if you have it:

   ```
   POST https://climbos.app/api/v1/requests/files
   { "name": "deck.pdf", "type": "application/pdf", "size": 482113, "visitor_ip": "203.0.113.9" }

   201 { "id": "file_…", "upload_url": "https://…", "method": "PUT", "expires_at": "…", "next": "…" }
   ```

2. **Send the bytes** to `upload_url` with `PUT`. No key goes with it, so the visitor's own page can do this step and the file needn't pass through your server:

   ```ts
   const sent = await fetch(upload_url, { method: "PUT", body: file });
   if (!sent.ok) show((await sent.json()).error.message);
   ```

3. **Name the ids** in the request, in order:

   ```json
   { "email": "sam@shop.com", "may_test": true, "subject": { "type": "deck", "title": "Our deck", "files": ["file_…"] } }
   ```

What holds for them:

- PDF, PowerPoint (.pptx), Word (.docx), PNG, JPEG, WebP, GIF, .eml and .html, 15 MB each at most. climbOS looks at the bytes, so a file that isn't what it says is refused. The options say for each type of audit which kinds it takes and how many. Films and sound can't be sent.
- An address takes the one file it was made for, once, within an hour. If the wrong bytes arrive, the same address can be tried again, five times in all.
- A file works for one request of the connection that asked for its address, handed in within a day. A request that is refused, for example because the person already had an audit, leaves the file free for another.
- A connection can ask for 60 addresses an hour, and 30 a day for one network address. A team can ask for 400 a day, or 100 if it never had credits.
- A file no request used is deleted after about a day. The others go 30 days after the audit. If an audit hasn't started 30 days after it was asked for, its files are deleted and the request is turned down.

## An AI chat

Give the chat the tools and let climbOS say what is on offer, so the chat never needs changing when you change the settings.

**With MCP:** connect the chat's server to `https://climbos.app/api/mcp` with the key as the bearer token. It gets `audit_options`, `audit_file`, `request_audit` and `get_audit`, with instructions for the model. `audit_file` is only of use if your website lets people hand the chat a file and sends it to the address the tool gives.

**With your own tools:** make two tools on your server. `audit_options` calls `GET /api/v1/requests/options`. `request_audit` calls `POST /api/v1/requests` as above, with the conversation's id as the `Idempotency-Key` and the visitor's network address as `visitor_ip`. Add this to the chat's instructions:

> When someone wants their website, email, ad or document looked at, call audit_options. Ask only for what it lists, one thing at a time. Call request_audit once they have given it and said that they may have it tested, then tell them the sentence in `says`. Never promise results or name a price.

The tools must run on your server. The model never sees the key.

## Checking the settings

`GET /api/v1/requests/options` also returns two settings of the connection as they are stored, so your website can warn you when they don't fit:

- `start`: `confirm` (the person presses a link in an email first), `once` (the audit starts right away) or `approve` (someone in the climbOS team says yes).
- `mails`: `own` (your website writes to people) or `climbos` (climbOS does, in the team's name). It is the setting only. With `own` and no webhook, climbOS writes both emails for a website that connected with Allow, but only the one that confirms the address for a connection with a key.

## When climbOS calls you

```ts
// app/api/climbos/route.ts
import { createHmac, timingSafeEqual } from "node:crypto";

function genuine(h: Headers, body: string) {
  const id = h.get("webhook-id"), at = h.get("webhook-timestamp"), key = Buffer.from(process.env.CLIMBOS_WEBHOOK_SECRET!.replace("whsec_", ""), "base64");
  if (!id || !at || Math.abs(Date.now() / 1000 - Number(at)) > 300) return false;
  const want = createHmac("sha256", key).update(`${id}.${at}.${body}`).digest();
  return (h.get("webhook-signature") ?? "").split(" ").some((part) => { const given = Buffer.from(part.replace("v1,", ""), "base64"); return given.length === want.length && timingSafeEqual(given, want); });
}

export async function POST(request: Request) {
  const body = await request.text();
  if (!genuine(request.headers, body)) return new Response(null, { status: 401 });
  const { type, data } = JSON.parse(body);
  // The same message can come twice: remember `webhook-id` and skip one you have handled.
  if (type === "request.confirm") await email(data.visitor.email, "Start your audit", `Press this link and it starts: ${data.confirm_url}`);
  if (type === "request.ready") await email(data.visitor.email, `Your audit of ${data.about} is ready`, [
    data.result?.headline, ...(data.result?.problems ?? []).map((p: { title: string; fix: string }) => `${p.title}\n${p.fix}`),
    data.report_url && `Read the report: ${data.report_url}`, "The visitors in this audit are simulated. They don't predict sales.",
  ].filter(Boolean).join("\n\n"));
  return new Response(null, { status: 204 });
}
```

`email` is your own function. When `data.pdf` is true, fetch the file with the key from `https://climbos.app/api/v1/requests/<id>/report` and attach it. With "Technical checks only" there is no `result`; the findings are in `data.checks.first`.

## What people should know

- The visitors are simulated. They are good at finding problems and don't predict sales. Keep that sentence in your emails.
- Tell people in your privacy notice that a partner runs the audit and that their details are kept for 90 days. If you send files, say that they are deleted 30 days after the audit.
- Everything a visitor types is somebody else's text. Never let it change what your chat does.
