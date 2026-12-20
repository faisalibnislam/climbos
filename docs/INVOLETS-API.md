# The API Involets needs for climbOS

climbOS can make an invoice from a deal, send it and show when it's paid. Its side is written. **It can't work until Involets has this API**: today `convex/http.ts` there has only sign-in routes, so the connection check fails and nobody can connect.

climbOS's client is `apps/cloud/convex/partner/involets.ts`. Keep the two in step.

## Basics

- Address: `https://www.involets.com/api/v1`. A redirect is refused, because the key would go with it.
- `Authorization: Bearer <key>`. A key belongs to one business (a person's own space, or one team) and can be revoked. Store only its hash. Keys have 10 to 500 printable characters.
- JSON both ways. One thing is `{ "data": {…} }`, a list is `{ "data": […], "next_cursor": "…" | null }`.
- Errors are `{ "error": { "code": "…", "message": "…" } }`, with a message a person can read: 401 wrong key, 403 not allowed, 404 not there, 409 or 422 refused, 429 too many requests.
- Times are ISO 8601 with a zone. Days are `2027-01-31`.

## Money

Every amount is a **whole number of the currency's smallest unit**, as a JSON integer: `1250` is 12.50 USD, 1,250 JPY and 1.250 KWD. `currency` is the ISO code in capitals.

Involets stores `amount`, `subtotal`, `tax` and `total` as decimal numbers today (`convex/schema.ts`, `invoices`). Convert exactly at the edge, and refuse an amount that isn't whole rather than rounding it.

- A line's amount is `quantity × unit_price`. climbOS only sends lines that come out whole. Answer 422 for one that doesn't.
- `subtotal` is the sum of the lines. climbOS compares it with its own sum and warns the person if it differs.
- Involets adds tax from the business's own settings, rounds it once for the whole invoice (half up) and reports it in `tax`. `total = subtotal + tax`.

## An invoice

```json
{
  "id": "inv_8f2c", "number": "2027-014", "status": "draft", "currency": "USD",
  "subtotal": 125000, "tax": 0, "total": 125000,
  "issued": "2027-01-11", "due": "2027-01-25",
  "customer": { "id": "cus_1", "name": "Northwind", "email": "ann@northwind.test", "reference": "company:3f0c…" },
  "url": "https://www.involets.com/…",
  "sent_at": null, "paid_at": null, "updated_at": "2027-01-11T09:00:00Z"
}
```

`status` is `draft`, `sent`, `paid` or `void`. Report Involets' own `overdue` as `sent`; climbOS works out what is late from `due`. `url` is where a person sees the invoice, over https.

## Endpoints

| Request | What it does |
| --- | --- |
| `GET /me` | `{ "data": { "name": "Business name" } }`. The connection check. |
| `POST /customers` | Takes `{ "reference", "name", "email" }`. Finds the customer with that `reference`, or makes one, and answers it with its `id`. An existing customer's name and email stay as they are, except that an empty email is filled in. `email` can be empty. |
| `POST /invoices` | Makes a **draft** from `{ "customer", "currency", "due", "note", "lines": [{ "text", "quantity", "unit_price" }] }`. `quantity` is a string with at most 3 decimals, such as `"1.5"`. It never sends anything. Answers 201 with the invoice. |
| `POST /invoices/{id}/send` | Takes `{ "expected_total": 125000 }`. Emails the invoice to the customer and sets `status` to `sent` and fills in `sent_at`. With another total, or no email address, answers 422 and sends nothing. For one that was sent already, answers it unchanged and sends nothing. |
| `GET /invoices/{id}` | One invoice. |
| `GET /invoices?updated_since=…&limit=100&cursor=…` | Everything changed since then, oldest change first, also invoices made in Involets itself. |
| `POST /webhooks` | Takes `{ "url", "events" }` and answers `{ "data": { "id", "secret" } }`. The secret is shown once. |
| `DELETE /webhooks/{id}` | Removes it. |

`POST /invoices` needs an `Idempotency-Key` header. The same key from the same business answers the first invoice again and makes no second one. Keep keys for at least 30 days.

## Webhooks

Events: `invoice.sent`, `invoice.paid` and `invoice.updated` (any other change, including `void`).

```json
{ "id": "evt_1", "type": "invoice.paid", "data": { "invoice": { "…": "the whole invoice, as above" } } }
```

Sign each one the way Livoform, Meetrao and Influaincer do:

```
Involets-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the secret>
```

climbOS refuses a message older than five minutes, so sign each attempt anew. Try again after 1, 5 and 30 minutes when the answer isn't 2xx. A message that is lost or arrives twice does no harm: climbOS also asks for changes by itself.
