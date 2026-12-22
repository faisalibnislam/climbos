# Test types, phase 7: read-only connections to Gmail, Google Ads and Meta. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A team's Owner or Admin connects a Gmail mailbox, a Google Ads account or a Meta ad account once. After that, New test has a "From Gmail", "From Google Ads" or "From Meta" button that fills the form with an email or an ad the team already has, and a finished report has a "Get from…" button that reads the real numbers and offers them as real results, which are saved only when the person presses Add. climbOS reads and never writes: nothing is sent, posted, edited or spent in a connected account.

**Architecture:** A connection is one row in the cloud holding the provider's tokens, sealed the way saved sign-ins are (`seal` with AES-256-GCM, bound to the team, provider and account). Every call to a provider is made by a Convex action through one function, `ask`, which refuses any request that isn't on a short list of read calls. The web server never holds a provider token or secret: it passes the one-time code from the provider's redirect to the cloud, and the cloud trades it. An import returns exactly what a person could have typed or uploaded (form fields, an `.eml` file, picture addresses), so everything after it is the existing path: the same validation, the same sanitising, the same checks, the same scenes. No engine, scene, email-package or runner file changes, so no prompt mark can move. Each connection is hidden until its keys exist in the cloud and staff switch it on in Admin. A pretend provider built into the cloud (`CONNECT_FAKE=1`) answers every call from fixtures, so the whole phase is built, tested and previewed before any app exists at Google or Meta.

**Tech stack:** TypeScript, Vitest, convex-test, Next.js 16, zod, Swift (one new file and one bridge key in the Mac shell). Plain `fetch` to Google's OAuth 2.0 and token endpoints, the Gmail API v1, the Google Ads API REST v26 and Meta's Graph API v27.0. No new npm dependency, no SDK, no new workspace package, no download.

**Spec:** [docs/superpowers/specs/2026-12-21-more-test-types-design.md](../specs/2026-12-21-more-test-types-design.md) (goal 7, "Connections are read-only", "Ways in: connections come last, in phase 7", and the phase table's "needs the owner to create the Google and Meta apps"), "A way in" in [docs/plans/2026-12-21-audit-types-plan.md](../../plans/2026-12-21-audit-types-plan.md), the phase 7 lines in the phase 3, 4, 5 and 6 plans (ad platforms, profiles and Meta, Google Slides links and analytics, a competitor's ads), and [docs/plans/2026-12-22-build-rulings.md](../../plans/2026-12-22-build-rulings.md).

This plan was written against the code as phase 4 leaves it (branch `test-types-4-all` at `91399727`). Names used from there: `seal`, `unseal`, `fail`, `DAY`, `MINUTE`, `HOUR`, `sha256` (`apps/cloud/convex/lib.ts`); `member`, `person`, `staff`, `provedStaff`, `atLeast`, `limit`, `note`, `caller` (`access.ts`); `signIns.forget` and its callers in `teams.ts` and `auth.ts`; `assets.add`, `MIMES`, `MAX_SIZE`, `FETCHED_MIMES`, `FETCHED_SIZE`, `MOST_FETCHED` (`assets.ts`, `uploads.ts`); `outcomes.add`, `outcomes.forRun`; the `web` table in `apps/cloud/table.ts`; `direct`, `custom` and `perform` in `apps/web/src/server/actions.ts`; `cloud`, `site`, `CloudError` (`server/cloud.ts`); `fetchImages`, `sniff` (`server/email-images.ts`); `keep` in `server/tests.ts`; `Draft`, `DraftSubject`, `DraftFile`, `draft` (`screens/app.ts`); `AdForm`, `LinesField` (`new-test-ad.tsx`); `RealResults` (`real-results.tsx`); `measuresFor`, `measureName`, `isRate` (`lib/measures.ts`); `withoutHidden`, `adLines` (`lib/ad-lines.ts`); `useMac`, `useMacInfo`, `askMac` (`lib/mac.ts`); `Sheet`, `Confirm`, `Waiting`, `Meter`, `Notice`, `Row`, `Segmented`, `Search`, `Copy`, `Tabs` (`ui/kit.tsx`); `GoogleSignIn.swift` and `Shell.info` in the Mac app. From phase 5 nothing is used. From phase 6 (by its plan): the `sequence` and `productEmail` types and their forms in `new-test-more.tsx`, and the watch link `?watch=&type=&site=` into New test. If a name differs when phase 6 lands, the implementer of Task 8 uses the real one and says so in the ledger.

Work on a new branch `test-types-7` from `test-types-6` after its hand-off commit.

## What the providers require (read 22 December 2026)

Everything below comes from the providers' own pages, read on 22 December 2026. Where a page didn't answer, it says so. Nothing here is from memory except the lines marked "not confirmed".

| | Gmail | Google Ads | Meta |
|---|---|---|---|
| Smallest read permission | `https://www.googleapis.com/auth/gmail.readonly` ("View messages and settings"). `gmail.metadata` can't read a body and is restricted too. There is no narrower scope for reading a chosen message. [Scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) | `https://www.googleapis.com/auth/adwords`. It is the only scope and it also allows changes, so read-only is enforced by climbOS's own guard. [REST auth](https://developers.google.com/google-ads/api/rest/auth) | `ads_read` ("pull Ads report information for Ad accounts you own"). For a Page's own posts and their numbers: `pages_show_list`, `pages_read_engagement`, `read_insights`. [Permissions](https://developers.facebook.com/docs/permissions) |
| Class | Restricted | Not stated on the pages read. Google's console lists it when the scope is added (not confirmed: it has long been a sensitive scope) | Standard access is automatic for people with a role on the app |
| Review for a public app | Restricted-scope verification, "several weeks", plus a yearly security assessment by an outside lab when the data passes through a server. Google's Health API page puts the lab's fee at $500 to $4,500. [Restricted verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [Security assessment](https://support.google.com/cloud/answer/13465431), [fee](https://developers.google.com/health/app-verification) | Sensitive-scope verification, "up to 10 days", with a demo video, a privacy policy and a verified domain. [Sensitive verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) | App Review per permission plus Business Verification for Advanced access. [Access levels](https://developers.facebook.com/docs/graph-api/overview/access-levels) |
| What works for a private app with a few named users | Any of three, no review: (a) user type **Internal** when every person who connects is in one Google Workspace: no warning, no cap, no expiry; (b) **External, In production, unverified**: a "Google hasn't verified this app" screen, 100 users over the project's life, allowed as "personal use" (a few users known to you); (c) **External, Testing**: up to 100 listed test users and every connection ends 7 days after consent. [App audience](https://support.google.com/cloud/answer/15549945) | The same three for the consent screen. For the API itself see the next row | Keep the app in **Development mode**. Only people with a role on the app (Admin, Developer, Tester) can connect, and "Business verification and App Review are not needed". [App modes](https://developers.facebook.com/docs/development/build-and-test/app-modes) |
| API access | Enable the Gmail API. No fee | Developer tokens were retired on 9 September 2026. Access is per Google Cloud project: enabling the API gives **Test** (test accounts only); **Explorer** (real accounts, 2,880 operations a day) is applied for on the API's Overview page and is "automated … in most cases"; Basic needs brand verification; Standard takes 10 business days. No manager account needed. [Access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels), [token sunset](https://developers.google.com/google-ads/api/docs/api-policy/developer-token) | Adding the Marketing API product gives **Limited** access, "for development only", on real data. [Authorization](https://developers.facebook.com/docs/marketing-api/get-started/authorization) |
| Token life | Access token about an hour. Refresh token lasts until revoked, unused for six months, the password changes (Gmail scopes), the 100-tokens-per-account-per-client limit pushes it out, or 7 days in Testing. [OAuth 2.0](https://developers.google.com/identity/protocols/oauth2) | Same as Gmail, without the password rule | Short-lived token: hours. Long-lived: about 60 days, got by `fb_exchange_token` on the server. There is no refresh token: "You can not use an expired token to request a long-lived token." Data access also ends after 90 days without activity. [Long-lived tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived), [auth vs data](https://developers.facebook.com/docs/facebook-login/auth-vs-data) |
| Revoke | `POST https://oauth2.googleapis.com/revoke` with the token. It ends every scope that Google account gave this project. [Web server flow](https://developers.google.com/identity/protocols/oauth2/web-server) | Same | `DELETE /{user-id}/permissions`: "any user access token for the person will be invalidated". [Revoke](https://developers.facebook.com/docs/facebook-login/guides/permissions/request-revoke) |
| Limits | 6,000 quota units a minute per user, 1,200,000 per project. `messages.list` 5, `messages.get` 20 (60 for `raw`), `threads.get` 40. [Quota](https://developers.google.com/workspace/gmail/api/reference/quota) | 2,880 operations a day at Explorer. Search returns pages of 10,000 rows. [Search](https://developers.google.com/google-ads/api/rest/common/search) | Development tier: a score of 60 with a 300-second decay, blocked 300 seconds at the top; insights 600 an hour per ad account plus 400 per active ad. [Rate limiting](https://developers.facebook.com/docs/marketing-api/overview/rate-limiting) |
| Other rules | Google forbids sending an authorization request "to an embedded user-agent", and asks for a separate project per deployment tier and for scopes to be requested in context. A person can untick a scope on the consent screen. [Policies](https://developers.google.com/identity/protocols/oauth2/policies) | Same | The app's settings need a data-deletion instructions address or callback. [Data deletion](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback) |

Not confirmed from the pages read, and treated as such in the tasks: the exact GAQL field names and the `creative{…}` field names in Tasks 6 and 7 (they fail as a 400 on the first live call, never in the fakes); whether exchanging a still-valid long-lived Meta token pushes its end date out; whether Meta's token exchange accepts PKCE; the Meta Ad Library's access rules (its page refused to load).

## Global constraints

- A website test plays, asks and reports exactly as before. **This phase changes no file under `packages/engine`, `packages/scenes`, `packages/email` or `apps/runner`.** `promptsMark()` is `1b556a5b8b6d6533` for a setup without `subject`, every other mark pinned in `kinds.test.ts` is unchanged, and `ENGINE_VERSION` stays as phase 6 leaves it. Task 12 runs those suites once to prove it.
- **Read-only everywhere.** climbOS never sends an email, publishes a post, changes an ad, a draft, a label or a setting, and never spends ad money. Every request to a provider goes through `ask`, which refuses any method and path not in `READS`. No other file calls `fetch` with a provider's address (a test greps for the hosts).
- **Tokens are sealed, and stay in the cloud.** A token is sealed with `seal` before it is stored, bound to `${team}:${provider}:${subject}`. It is never returned by a query, a mutation or an action in `table.ts`, never sent to the web server, a browser, the Mac app, the runner, a chat app, an API key holder, a webhook or a channel, never put in a prompt, a report, an export, an audit line, an error or a log line. The provider's own error text is never shown or logged either: only a status and a code matching `/^[\w.]{1,60}$/`.
- **Who may do what.** A team's Owner or Admin connects and disconnects (`member(…, "admin")`). A Member may use a Google Ads or Meta connection to import and to fetch results. A Gmail connection is one person's mailbox: only the person who connected it can open its picker; other admins can see that it exists and remove it. A Viewer sees nothing. A connection can't be reached with an API key, a connected app's grant or the assistant's tools: the functions take a signed-in person's session only.
- **Disconnecting erases and revokes.** Disconnecting marks the row ended at once, so nothing can use it, tells the provider to revoke, then deletes the row. If the provider can't be reached, the row is deleted anyway within the hour, the audit log says the revoke wasn't confirmed, and the person is told where to remove climbOS at the provider. The same happens when the person who connected leaves the team, deletes their account, or the team is deleted.
- **Imported content is untrusted.** An imported email is an uploaded `.eml` and goes through phase 2's sanitiser. Imported ad text fills form fields and goes through the same validation as typed text (`withoutHidden`, length limits, one line per headline). An imported picture is fetched by the web server's existing `fetchImages`, sniffed, size-checked and stored like any fetched picture. Text from an account is never read as an instruction by any code or model: it is only ever shown to simulated readers as the thing under test.
- **Other people's personal data from a mailbox is kept to what the test needs.** The picker shows a subject, a sender and a date and stores nothing. Only mail the team itself wrote (Drafts and Sent) or bulk mail (carrying `List-Unsubscribe` or `List-Id`) can be imported; a personal letter from someone else can't. An imported email loses its recipients and routing headers before it is stored. Counting replies reads headers only and keeps two numbers.
- **Real results are filled in only with the person's OK.** Fetching shows the numbers and where they came from. Nothing is saved until the person presses Add on a line, which calls the existing `outcomes.add`. Simulated people don't predict opens, clicks or sales, and a fetched number is listed beside what they did, never turned into a forecast. No cost or spend figure is ever requested from a provider.
- **Hidden until its keys exist.** A connection shows in the app only when its keys are in the cloud's settings (`CONNECT_GOOGLE_ID` and `CONNECT_GOOGLE_SECRET`, or `CONNECT_META_ID` and `CONNECT_META_SECRET`) and staff have switched that provider on in Admin. With neither, no button, section text, menu entry or template mentions it.
- **Buildable against fakes.** No automated test calls Google, Meta, real Claude, real DNS, Fly, Vercel or a cloud Convex. Cloud tests stub `fetch` with `fakeFetch`. With `CONNECT_FAKE=1` the cloud itself answers from the same fixtures and every connection screen carries a "Pretend accounts" tag. `CONNECT_FAKE` is never set on production; Task 12's release check fails if it is.
- Every wait over 0.5 s shows a progress bar that says what is happening and what is slow ("Asking Google Ads for your ads…", "Counted 150 of about 300 emails"). No exceptions.
- It works on the web and in the Mac app's WebKit shell alike. Google won't show its consent screen inside the app's own window, so the Mac app opens it in a system window (Task 11) or, on an older app, tells the admin to connect in a browser; the connection then works in the app too. Check the Mac window width (1180 px) and the window-button space. Public website pages never mention the Mac app.
- UI: no native browser UI (custom menus, dialogs, pickers; no `title=` tooltips, no native date input), 12px radius at most, pills only when logical, one-line subtitles, autosave, centred content. Numbers in Inter tabular figures. Copy is short and plain, as in DESIGN.md. Write "climbOS" in prose.
- Convex changes must be safe against live data: new fields are optional, indexes and tables are only added, no stored row needs a backfill. Object syntax, validators on args and returns, `withIndex` reads, every read bounded with `take`. Regenerate `_generated` with `npx convex codegen` (it reads `.env.local`, an anonymous local deployment; never pass production settings).
- Anything that needs a new account, an app at a provider, a paid service or a decision is the owner's, listed under "Owner steps" with what works without it.
- Run from the repo root with `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`. Never commit `apps/relay/`, `apps/web/.next-preview/` or `apps/cloud/test/preview.harness.test.ts`. Commit locally after each task with `git -c user.email=109661415+faisalibnislam@users.noreply.github.com commit -m "…" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>" -- <paths>`; an implementer staging part of a shared file diffs against the real HEAD first. Don't push before the hand-off.
- Implementers stop at passing tests. The coordinator does every preview step and screenshot, one at a time. Per task, run the suites of the files touched plus the typecheck of the packages touched; `pnpm check` runs once before deploy.
- At most 5 agents at once, reviews included, and 1 beside a Mac release. The order is in "Lanes".
- Deploy order: Convex, then Vercel, then the Mac release with `connect: true`. The Fly runner isn't deployed: nothing in it changed. The owner's standing instruction is to deploy phases 1 to 7 without asking; everything ships switched off, and creating the apps at Google and Meta still needs the owner.

## Lessons from the reviews of phases 3 to 6

- Two tasks each added an export line to one shared file and one overwrote the other (phase 3, F4). Task 1 creates every file, table, `table.ts` line and `direct` entry; later tasks fill a file of their own.
- A staged shared file silently reverted another task's line. Diff against the real HEAD before staging part of a shared file.
- A paid or outward call was made before a refusal. Here: every refusal (role, switch, ended connection, rate limit, bad argument) comes before the first request to a provider.
- A lost answer started work twice. Here: a start row is used once, and `finish` is safe to call twice (the second call fails cleanly and changes nothing).
- Words claimed more than was known. A fetched rate says what it is, its two counts and its dates, and "Too few to give a rate" below the thresholds.
- Checks failed ordinary work. Here that means ordinary accounts: an account with no ads, a mailbox with no drafts, an ad with no picture and a manager account with no children each get a plain empty state, not an error.
- A preview step was done by an implementer and collided on the fixed port. Preview steps are the coordinator's.

## Review focus

1. **No write can leave.** `ask` is the only door, `READS` is the whole list, and the test tries every write a reviewer can think of. The Google Ads scope allows changes, so this guard is the only thing that makes it read-only.
2. **No token leaves the cloud or reaches a log.** Every function in `table.ts` that this phase adds is called in a test whose serialized answer, thrown error and captured `console` output are searched for the fixture tokens.
3. **Role and ownership.** Member, Viewer, API key and another team's Admin are each tried against every function. A Gmail connection is tried by another Admin of the same team.
4. **Disconnect.** The provider's revoke was called with the right token, the row is gone, and a provider that is down doesn't leave a token behind.
5. **The mailbox rule.** A personal letter from someone else can't be listed with content, can't be imported, and no recipient address survives an import.
6. **Nothing is saved without Add.** Fetching results writes no row.
7. **Hidden means hidden.** With no keys or the switch off, the rendered app has no trace of the provider.

---

### Task 1: Tables, the guard, the switches and every shared name

Alone in step 1. Creates every file and shared line the other tasks need, with the guard complete and everything else a placeholder that throws `fail("not_built", "This isn’t built yet.")`.

**Files:**
- Create: `apps/cloud/convex/providers.ts`, `connections.ts`, `origins.ts`, `gmail.ts`, `googleAds.ts`, `meta.ts`, `fake/index.ts`, `fake/oauth.ts`, `fake/gmail.ts`, `fake/googleAds.ts`, `fake/meta.ts`
- Create: `apps/cloud/test/providers.test.ts`, `apps/cloud/test/seed-connection.ts`
- Create: `apps/web/src/lib/connect.ts`, `apps/web/src/lib/connect.test.ts`, `apps/web/src/server/import.ts`, and placeholders `apps/web/src/screens/settings-connections.tsx`, `from-account.tsx`, `real-results-fetch.tsx`, `admin-connections.tsx` (each exports its component returning `null`)
- Modify: `apps/cloud/convex/schema.ts`, `apps/cloud/table.ts`, `apps/cloud/convex/crons.ts`, `apps/web/src/server/actions.ts` (the `direct` list), `apps/web/src/screens/app.ts` (`Draft.origin`), `packages/errors/src/scrub.ts` and its test
- Regenerate: `apps/cloud/convex/_generated`

**Schema (all new, nothing existing changes):**

```ts
export const provider = v.union(v.literal("gmail"), v.literal("googleAds"), v.literal("meta"));
connections: defineTable({
  team: v.id("teams"), provider, /** Who connected it. */ user: v.id("users"),
  /** The provider's own id for the account: Google's `sub`, Meta's user id. */ subject: v.string(),
  /** Shown to the team: an email address or a name. */ label: v.string(),
  /** JSON { access, refresh?, expiresAt }, sealed, bound to `${team}:${provider}:${subject}`. */ sealed: v.string(),
  scopes: v.array(v.string()), connectedAt: v.number(), usedAt: v.optional(v.number()),
  /** When Meta's token stops working. */ endsAt: v.optional(v.number()),
  ended: v.optional(v.object({ at: v.number(), why: v.union(v.literal("removed"), v.literal("refused"), v.literal("expired")) })),
  last: v.optional(v.object({ ok: v.boolean(), code: v.string(), at: v.number() })),
}).index("by_team", ["team", "provider"]).index("by_subject", ["provider", "subject"]).index("by_user", ["user"]).index("by_ended", ["ended.at"]),
connectStarts: defineTable({ hash: v.string(), team: v.id("teams"), user: v.id("users"), provider, /** Sealed PKCE verifier, bound to the hash. */ verifier: v.string(), mac: v.optional(v.boolean()), posts: v.optional(v.boolean()), expiresAt: v.number() })
  .index("by_hash", ["hash"]).index("by_expiry", ["expiresAt"]),
origins: defineTable({ team: v.id("teams"), run: v.id("runs"), provider, connection: v.id("connections"), account: v.string(), via: v.optional(v.string()), item: v.string(), by: v.id("users"), at: v.number() }).index("by_run", ["run"]),
```

`settings` gains `connect: v.optional(v.object({ gmail: v.optional(v.boolean()), googleAds: v.optional(v.boolean()), meta: v.optional(v.boolean()) }))`.

**`providers.ts` (complete in this task):**

```ts
export type Provider = "gmail" | "googleAds" | "meta";
export const PROVIDERS: Provider[] = ["gmail", "googleAds", "meta"];
export const HOME: Record<Provider, "google" | "meta"> = { gmail: "google", googleAds: "google", meta: "meta" };
export const SCOPES: Record<Provider, string[]> = {
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"],
  googleAds: ["openid", "email", "https://www.googleapis.com/auth/adwords"],
  meta: ["ads_read"],
};
/** Asked for only when the admin ticks "Page posts too". */
export const META_POSTS = ["pages_show_list", "pages_read_engagement", "read_insights"];
/** The scope a connection is useless without. */
export const NEEDS: Record<Provider, string> = { gmail: SCOPES.gmail[2]!, googleAds: SCOPES.googleAds[2]!, meta: "ads_read" };
export const ADS_VERSION = "v26", GRAPH = "v27.0";
export const MOST_PER_PROVIDER = 3;
export const READS: { host: string; method: "GET" | "POST" | "DELETE"; path: RegExp }[];
export const allowed: (method: string, url: string, body?: string) => boolean;
export type Asked = { status: number; json: unknown; headers: Headers };
export type Asker = (url: string, init?: { method?: "GET" | "POST" | "DELETE"; token?: string; body?: string | URLSearchParams; headers?: Record<string, string> }) => Promise<Asked>;
export const ask: Asker;
export const keysOf: (home: "google" | "meta") => { id: string; secret: string } | null;
export const fakeOn: () => boolean; // process.env.CONNECT_FAKE === "1"
export const codeOf: (json: unknown) => string; // the provider's error code, or "" when it doesn't match /^[\w.]{1,60}$/
export const sentence: (provider: Provider, status: number, code: string) => string;
export const taken: Validator; // v.object of Taken, below
```

`READS` is exactly: `oauth2.googleapis.com` POST `/token` and POST `/revoke`; `gmail.googleapis.com` GET `/gmail/v1/users/me/(profile|messages|threads|drafts)(/[\w-]+)?`; `googleads.googleapis.com` GET `/v26/customers:listAccessibleCustomers` and POST `/v26/customers/\d+/googleAds:search`; `graph.facebook.com` GET `/v27.0/…` and DELETE `/v27.0/me/permissions`. `allowed` also needs `https:`, no port, no user info, and for `googleAds:search` a JSON body whose `query` starts with `SELECT ` and contains no `;`.

`ask` refuses before fetching when `allowed` is false (`fail("read_only", "climbOS only reads from connected accounts.")`). It sends the token as `Authorization: Bearer`, never in the address, with `redirect: "error"` and a 15-second timeout. When `fakeOn()` it answers from `fake/index.ts` and never fetches. It never throws the provider's text: a network failure is `fail("offline", …)`, and a caller reads `status` and `codeOf(json)`. It logs at most `console.error("provider", host, status, code)`.

`sentence` maps what admins and members will meet to plain words, for example Google Ads `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` → "Google hasn’t approved climbOS to read real Google Ads accounts yet. climbOS staff can apply for it."; any 401 or `invalid_grant` → "This account’s connection has ended. An owner or admin can connect it again in Settings."; 429 and Meta's codes 4, 17, 32, 613 and 80000 to 80014 → "That account has answered too many requests for now. Try again in a few minutes."; anything else → "Google couldn’t be read just now. Try again in a minute." (or "Meta").

**`fake/index.ts`:** `export function fakeFetch(url: string, init?: RequestInit): Response` tries `oauth`, `gmail`, `googleAds`, `meta` in turn (each file exports `answer(url: URL, init: RequestInit): Response | null`) and returns 404 JSON for anything unknown. `fake/oauth.ts` is complete in this task: Google token (`code` `fake-code` → `access_token` `fake-access-1`, `refresh_token` `fake-refresh-1`, `expires_in` 3600, the scopes asked, an `id_token` for `sub` `fake-sub`, `owner@example.test`; `code` `fake-noscope` → the same without the needed scope; `code` `fake-norefresh` → no refresh token; refresh → `fake-access-2`; refresh of `fake-dead` → 400 `invalid_grant`), Google revoke (200, and it records the token in an exported `revoked: string[]`; token `fake-down` → 503), Meta code exchange, `fb_exchange_token` (→ `fake-meta-long`, `expires_in` 5184000), `/me`, `/me/permissions` (granted `ads_read`; `fake-declined` → declined) and DELETE `/me/permissions`. The other three files export `answer = () => null` until their tasks.

**`connections.ts` in this task:** the real `withToken` without refresh, and every other export as a placeholder.

```ts
/** For provider actions. Refuses before any request: not a member, switch off, connection of another team, ended, or a Gmail mailbox that isn't the caller's. */
export async function withToken(ctx: ActionCtx, a: { token: string; team: Id<"teams">; id: Id<"connections">; provider: Provider }): Promise<{ access: string; row: { id: Id<"connections">; subject: string; scopes: string[] } }>;
export const use: internalMutation; // what withToken calls: the checks, limit(`use:${team}`, 600, HOUR), unseal, usedAt
```

**`table.ts` lines (all added now):** `connections.on` (query), `connections.begin` (mutation), `connections.finish` (action), `connections.list` (query), `connections.remove` (mutation), `connections.switches` (query), `connections.setSwitch` (mutation), `gmail.list`, `gmail.take`, `gmail.replies`, `googleAds.accounts`, `googleAds.ads`, `googleAds.take`, `googleAds.results`, `meta.accounts`, `meta.ads`, `meta.take`, `meta.results`, `meta.pages`, `meta.posts`, `meta.takePost` (actions), `origins.remember` (mutation), `origins.of` (query). The same names go in `direct` in `actions.ts`, except `connections.finish`, which only the server calls.

**`lib/connect.ts`:**

```ts
export type Provider = "gmail" | "googleAds" | "meta";
export const NAME: Record<Provider, string> = { gmail: "Gmail", googleAds: "Google Ads", meta: "Meta" };
/** Which account a test type can be filled from. */
export const SOURCES: Partial<Record<SubjectType, Provider>> = { newsletter: "gmail", coldEmail: "gmail", sequence: "gmail", productEmail: "gmail", searchAd: "googleAds", socialAd: "meta", socialPost: "meta" };
export type Origin = { provider: Provider; connection: string; account: string; via?: string; item: string };
export type Taken = { title?: string; text?: string; fields: Record<string, string>; files: { id: string; name: string; mime: string; size: number }[]; pictures: string[]; notes: string[]; origin: Origin };
export const READS_WHAT: Record<Provider, { reads: string[]; never: string }>;
export const PROBLEMS: Record<string, string>; // the fixed list a redirect may carry: cancelled, expired, other_person, no_permission, full, off, failed
```

`READS_WHAT.gmail` is `{ reads: ["Your drafts and sent emails, when you pick one to test", "Newsletters you received, when you search for one", "How many of a cold email’s recipients answered, as two numbers"], never: "climbOS can’t send, delete or change anything in your mailbox." }`; Google Ads and Meta say ads, their text and pictures, and how often they were shown and clicked, and "climbOS can’t change an ad, a budget or anything else in the account, and never reads what it cost."

**`scrub.ts`:** add the token shapes to what error reports remove: `ya29\.[\w-]+`, `1//[\w-]+`, `EAA[A-Za-z0-9]{20,}` and any `fake-(access|refresh|meta)-\w+`.

- [ ] **Step 1:** Write `providers.test.ts`. Assertions: each of these throws `read_only` and the stubbed `fetch` is called 0 times: POST `gmail…/users/me/messages/send`, POST `…/drafts`, POST `…/messages/abc/modify`, POST `…/messages/abc/trash`, DELETE `…/messages/abc`, GET `gmail…/users/someone@else.test/messages`, POST `googleads…/v26/customers/1/googleAds:mutate`, POST `…/customers/1/campaigns:mutate`, POST `…/customers/1/googleAds:search` with query `UPDATE x`, POST `graph…/v27.0/act_1/ads`, POST `graph…/v27.0/123/feed`, DELETE `graph…/v27.0/123`, GET `http://graph.facebook.com/v27.0/me`, GET `https://graph.facebook.com.evil.test/v27.0/me`, GET `https://graph.facebook.com:8443/v27.0/me`. Each allowed call in `READS` passes. A request's address never contains the token. With `fetch` rejecting, the error is `offline` and holds no address. `codeOf({ error: { status: "<script>" } })` is `""`. With `CONNECT_FAKE=1`, `fetch` is never called.
- [ ] **Step 2:** Run it: fails (no `providers.ts`).
- [ ] **Step 3:** Add the schema, `providers.ts`, the fakes, `withToken` and `use`, the placeholders, the `table.ts` and `direct` lines, `lib/connect.ts`, `Draft.origin?: Origin`, the scrub patterns and `seed-connection.ts` (`seedConnection(t, { team, user, provider, access?, refresh?, expiresAt?, ended? }): Promise<Id<"connections">>`, which seals as the real code does). Regenerate `_generated`.
- [ ] **Step 4:** Add to `providers.test.ts`: `withToken` refuses a Viewer, a Member of another team, a switched-off provider (`not_found`, "That connection isn’t available."), an ended connection, and a Gmail connection opened by another Admin ("Only the person who connected this mailbox can open it."), each with 0 fetches; it returns `fake-access-1` to the right person. A grep test: no file under `apps/cloud/convex`, `apps/web/src` or `apps/runner/src` other than `providers.ts`, `fake/*` and `apps/web/src/server/google.ts` contains `googleapis.com` or `graph.facebook.com`.
- [ ] **Step 5:** Run `pnpm --filter @climbos/cloud test providers` and the cloud, web and errors typechecks: all pass. `kinds.test.ts` and `speaks.test.ts` pass untouched.
- [ ] **Step 6:** Commit.

### Task 2: Connecting, refreshing, disconnecting and forgetting

**Files:**
- Modify: `apps/cloud/convex/connections.ts` (fill), `teams.ts` and `auth.ts` (one line beside each `signIns.forget` call), `crons.ts`
- Create: `apps/cloud/test/connections.test.ts`

**Functions:**

```ts
/** What a person in the team may see: which providers are on, and whether they may connect. */
on: internalQuery({ args: { token, team }, returns: { gmail: boolean, googleAds: boolean, meta: boolean, fake: boolean, canConnect: boolean } }) // member(…, "viewer"); a Viewer gets all false
begin: internalMutation({ args: { token, team, provider, mac?: boolean, posts?: boolean }, returns: { url: string } }) // member(…, "admin"); limit(`connect:${user}`, 10, HOUR)
finish: internalAction({ args: { token, state, code }, returns: { provider, label: string } })
list: internalQuery({ args: { token, team }, returns: Row[] }) // member(…, "member")
remove: internalMutation({ args: { token, team, id }, returns: { also: Provider[] } })
switches / setSwitch // staff / provedStaff
export async function forget(ctx: MutationCtx, team: Id<"teams">, user?: Id<"users">): Promise<void>;
tend: internalMutation // daily
```

- `begin` refuses when the provider is off or the team already has `MOST_PER_PROVIDER` live connections of it ("A team can connect 3 accounts of each kind. Disconnect one first."). It makes a 32-byte state (prefixed `m.` for the Mac app) and, for Google, a PKCE verifier; stores `connectStarts` with the state's sha256, the sealed verifier and a 10-minute expiry; returns the provider's address. Google: `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri` `${site}/link/google/back`, `response_type=code`, the provider's `SCOPES`, `state`, `code_challenge` (S256), `access_type=offline`, `prompt=consent`. Meta: `https://www.facebook.com/v27.0/dialog/oauth` with `client_id`, `redirect_uri` `${site}/link/meta/back`, `state`, `scope` (`ads_read`, plus `META_POSTS` when `posts`), `response_type=code`. With `fakeOn()`: `${site}/link/fake?state=…&for=…`. `site` is read the way `mail.ts` builds its links.
- `finish` first runs an internal mutation `claim` that checks the session is a full sign-in, finds the start row by hash, refuses if it expired or belongs to another person (`other_person`, and the row is left for its owner), deletes it, and returns the team, provider, verifier and `posts`. Then it trades the code through `ask`. Google: it needs a `refresh_token` and a `scope` answer that includes `NEEDS[provider]` (a person can untick it); if either is missing it revokes whatever came back and fails with `no_permission`, "Google didn’t give climbOS permission to read that. Connect again and leave the box ticked." The account comes from the `id_token` (`sub`, `email`, and `email_verified` must be true). Meta: it trades the code, then `fb_exchange_token` for the long-lived token, reads `/me?fields=id,name` and `/me/permissions`, and fails with `no_permission` when `ads_read` wasn't granted. Last, an internal mutation `keep` checks the role again, replaces a row with the same team, provider and subject, seals `{ access, refresh, expiresAt }`, sets `endsAt` for Meta, and writes the audit line `connections.connect gmail` (no label).
- `list` returns `{ id, provider, label, by: string, mine: boolean, connectedAt, usedAt?, endsAt?, ended?, canRemove: boolean, shares: Provider[] }`. `shares` names the team's other live connections with the same Google subject, because Google ends them together. A Member sees Google Ads and Meta rows; Gmail rows are returned to the person who connected them and to Admins.
- `remove` is allowed for an Admin or the person who connected. It sets `ended: { why: "removed" }` on the row and on every row in any team with the same `HOME` and subject when the home is Google (returned as `also`), and schedules the internal action `goodbye` with the row ids. `goodbye` opens each token through an internal mutation, calls revoke (Google: POST `/revoke` with the refresh token; Meta: DELETE `/me/permissions`), then calls `erase`, which deletes the rows. If revoke fails three times a minute apart, it erases anyway and writes `connections.revokeUnconfirmed gmail` to the audit log.
- `withToken` gains the refresh: when Google's `expiresAt` is within 60 seconds it asks `/token` with `grant_type=refresh_token`, seals the new access token through `save`, and on `invalid_grant` sets `ended: { why: "refused" }` and fails with the "connection has ended" sentence. A Meta row past `endsAt` is ended as `expired` the same way. It also records `last`.
- `forget` ends and schedules `goodbye` for a leaving person's connections in that team, or the whole team's. It is called beside `signIns.forget` in `teams.remove`, `auth.deleteAccount`, `teams.destroy` and `teams.purge`.
- `tend` (added to `crons.ts` as `crons.daily("tend connections", { hourUTC: 4, minuteUTC: 30 }, internal.connections.tend, {})`) deletes rows ended more than an hour ago and schedules, for each Meta row ending within 7 days, one `fb_exchange_token` attempt that keeps the later of the two end dates. `crons.sweep` gains the expired `connectStarts`.
- `switches` returns `{ keys: { google: boolean, meta: boolean }, on, redirect: { google: string, meta: string }, fake: boolean, live: Record<Provider, number>, errors: { provider, code, at }[] }` (the last 20 `last` values that weren't ok). `setSwitch` takes `{ token, provider, on }`, needs `provedStaff`, and writes an audit line.

- [ ] **Step 1:** Write `connections.test.ts` with `fetch` stubbed by `fakeFetch` and every `console` method captured. Assertions:
  - A Member's `begin` fails with "Only the owner or an admin can do this." An Admin's returns an address on `accounts.google.com` whose `scope` is exactly the three in `SCOPES.gmail` and whose `redirect_uri` ends `/link/google/back`. With the switch off or no keys it fails with `not_found`.
  - `finish` by another signed-in person fails with `other_person` and the right person can still finish. A second `finish` with the same state fails and changes nothing. A start older than 10 minutes fails with `expired`.
  - After `finish`, the stored `sealed` doesn't contain `fake-access-1` or `fake-refresh-1`, and `unseal` with another team's bound throws.
  - `fake-norefresh` and `fake-noscope` each fail with `no_permission`, store no row, and `revoked` holds the access token.
  - `JSON.stringify` of every answer from `on`, `begin`, `finish`, `list`, `remove`, `switches`, of every thrown error and of all captured console output contains none of `fake-access`, `fake-refresh`, `fake-meta`.
  - A fourth Gmail connection fails with the "3 accounts" sentence. Connecting the same account again replaces its row.
  - `remove`: `revoked` holds `fake-refresh-1`; after `t.finishAllScheduledFunctions(vi.runAllTimers)` the row is gone. With revoke answering 503 the row is still gone and the audit log has `connections.revokeUnconfirmed gmail`. Removing Gmail returns `also: ["googleAds"]` when the same account has both, and both rows are gone.
  - Between `remove` and `erase`, `withToken` on that row fails with 0 fetches.
  - A Member can't remove an Admin's connection. The person who connected can, even after being made a Member.
  - `teams.remove` of the person who connected, `auth.deleteAccount` and `teams.destroy` each end with the row gone and `revoked` holding its token.
  - Refresh: a row expiring in 30 seconds makes one `/token` call and the new access token is sealed; `fake-dead` ends the row as `refused`.
  - A Meta row with `endsAt` yesterday is ended as `expired`. `tend` extends a Meta row ending in 3 days and leaves one ending in 30.
  - A `cos_` API key and a `cos_at_` grant are refused by every function with `signed_out`.
  - `setSwitch` without a recent authenticator code fails with `prove`.
- [ ] **Step 2:** Run: fails (placeholders).
- [ ] **Step 3:** Implement. Keep `finish`'s provider requests after every check `claim` can make.
- [ ] **Step 4:** Run `pnpm --filter @climbos/cloud test connections providers` and the cloud typecheck: pass.
- [ ] **Step 5:** Commit.

### Task 3: The redirect pages and Settings → Accounts

**Files:**
- Create: `apps/web/src/app/link/[home]/back/route.ts`, `apps/web/src/app/link/finish/route.ts`, `apps/web/src/app/link/fake/page.tsx`, `apps/web/src/server/connect.ts`, `apps/web/src/server/connect.test.ts`, `apps/web/src/screens/settings-connections.test.tsx`
- Modify: `apps/web/src/screens/settings-connections.tsx` (fill), `apps/web/src/screens/settings.tsx` (one `SECTIONS` entry: id `accounts`, name "Accounts", shown only when `connections.on` has any provider on)

The path is `/link/…` because `/connect` is already the screen where a chat app asks to use climbOS.

**`server/connect.ts`:**

```ts
/** Where the provider's redirect goes next. Never a provider's own words. */
export function back(home: "google" | "meta", q: URLSearchParams, session: string | null): Promise<string>;
export const SETTINGS = "/app/settings/accounts";
```

`back` returns, in order: `climbos://connect?state=…&code=…` when the state starts with `m.` (the Mac app's system window has no climbOS session, so the app finishes it); `${SETTINGS}?problem=cancelled` when the provider sent `error`; `/sign-in?next=/app/settings/accounts` when there is no session (the connection isn’t finished and its start runs out); otherwise it calls `cloud("connections.finish", …)` and returns `${SETTINGS}?connected=gmail`, or `?problem=<code>` for a `CloudError` whose code is a key of `PROBLEMS`, else `?problem=failed`. Both routes answer with `cache-control: no-store` and `referrer-policy: no-referrer`. `link/finish` takes `state` and `code` from the Mac app's own window, where the session cookie is, and does the same.

`link/fake/page.tsx` renders only when `connections.on` says `fake`: a plain card, "Pretend account. No real provider is asked.", with Allow (goes to the `back` route with `code=fake-code`) and Cancel (`error=access_denied`).

**`settings-connections.tsx`:** `export function Connections()`. One card per provider that is on, each with its name, a one-line subtitle, the three `reads` lines, the `never` line, and:
- for an Owner or Admin, **Connect** (on the web: `call("connections.begin", …)` then `location.assign(url)`; in the Mac app with `info.connect`: `askMac("connect", { url })`; in an older Mac app: "Open climbOS in your browser to connect an account. It then works here too." with `Copy` of the Settings address). Meta's card has a `Check` "Page posts too" that sets `posts`.
- for everyone else: "An owner or admin connects accounts."
- a `Row` per connection: its label, who connected it and when, "Ends 14 February. Connect again to keep it." for Meta, a red `Notice` when `ended` ("Google ended this connection. Connect it again."), and **Disconnect** behind a `Confirm`: "Disconnect owner@example.test? climbOS forgets it and tells Google to end its access." plus, when `shares` isn't empty, "Google ends Google Ads for this account at the same time."
- `Waiting` ("Finishing with Google…") while `?connected` or a `call` is in flight, a sage `Notice` after `?connected=`, the `PROBLEMS` sentence after `?problem=`, and a "Pretend accounts" `Tag` on every card when `fake`.

- [ ] **Step 1:** Write the tests. `connect.test.ts` (cloud mocked): each branch of `back` above; `error_description=<script>` never appears in the address returned; a state starting `m.` never calls the cloud; a `CloudError` with code `weird` becomes `failed`; the address returned always starts with `/app/settings/accounts`, `/sign-in` or `climbos://connect`. `settings-connections.test.tsx`: a Member sees no Connect and the "An owner or admin" line; a provider that is off renders nothing and the string "Meta" is absent; with all three off the component renders nothing; Disconnect opens the dialog with the account's label and the shared-end sentence only when `shares` has an entry; the Meta row shows its end date; `fake` shows the tag; in the Mac app without `info.connect` the browser sentence and Copy show and there is no Connect; no element has a `title` attribute.
- [ ] **Step 2:** Run: fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm --filter @climbos/web test connect settings-connections` and the web typecheck: pass. `csp.test.ts` still passes (the consent screen is a top-level navigation, so the policy needs no new source).
- [ ] **Step 5:** Commit.

### Task 4: Admin → Connections

**Files:**
- Modify: `apps/web/src/screens/admin-connections.tsx` (fill), `apps/web/src/screens/admin.tsx` (one tab, "Connections")
- Create: `apps/web/src/screens/admin-connections.test.tsx`

`export function AdminConnections()` reads `connections.switches`. Per provider: a `Switch` (disabled with "Add its keys to the cloud’s settings first." while the keys are missing), how many accounts are connected, and its last errors as code and time. Above them, the two redirect addresses with `Copy` ("Paste this at Google as an authorised redirect address."), a line each for "Google keys: found" or "missing" and the same for Meta (never a value), and an amber `Notice` when `fake`: "Pretend accounts are on. Never on the live site." Admin stays dark, with its own layout.

- [ ] **Step 1:** Write the test: a switch is disabled without keys and enabled with them; turning one on calls `connections.setSwitch` and, on `prove`, shows the existing authenticator prompt; the redirect addresses end `/link/google/back` and `/link/meta/back`; no key value, id or secret is in the markup; the fake notice shows only when `fake`.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/web test admin-connections` and the typecheck: pass. **Step 5:** Commit.

### Task 5: Gmail: list, take one email, count replies

**Files:**
- Modify: `apps/cloud/convex/gmail.ts` (fill), `apps/cloud/convex/fake/gmail.ts` (fill)
- Create: `apps/cloud/test/gmail.test.ts`

The logic is in pure functions that take an `Asker`, so they are tested without a connection. The three actions are thin: `withToken`, then the pure function with `ask` bound to the token.

```ts
export type Box = "drafts" | "sent" | "received";
export type Listed = { id: string; subject: string; from: string; at: number };
export const MOST_LISTED = 20, MOST_THREADS = 300, THREADS_PER_CALL = 50, STRIPPED: string[];
export function query(box: Box, typed: string): string | null;
export async function listMail(ask: Asker, box: Box, typed: string, page?: string): Promise<{ items: Listed[]; next?: string }>;
/** Whether this message may be imported, from its headers and its thread's. */
export function importable(box: Box, own: string, headers: Record<string, string>, earlierFrom: string[]): boolean;
/** The raw email without its recipients and its route. Only the header block is touched. */
export function stripEmail(raw: Uint8Array): Uint8Array;
export async function takeMail(ask: Asker, own: string, box: Box, id: string): Promise<{ name: string; bytes: Uint8Array }>;
export async function countReplies(ask: Asker, own: string, subject: string, days: number, page?: string): Promise<{ sent: number; replied: number; bounced: number; next?: string }>;
// actions
list: { token, team, id, box, typed?: string, page?: string } → { items, next? }
take: { token, team, id, box, messages: string[] } → Taken          // 1 message, or 3 to 7 for a sequence
replies: { token, team, id, subject, days, page? } → { sent, replied, bounced, next? }
```

- `query`: drafts → `in:drafts`; sent → `in:sent`; received → `in:inbox ` plus the typed words with every operator character (`: " ( ) { } -` and a leading `in`, `from`, `label`, `is`, `has`) removed, and `null` when fewer than 3 letters remain. A person searches received mail by typing; nothing is listed before they do.
- `listMail` calls `messages.list` (or `drafts.list`) with `maxResults=20`, then `messages.get?format=metadata` for each with `metadataHeaders` `Subject`, `From`, `Date`, `List-Unsubscribe`, `List-Id`, `In-Reply-To`, and returns only the items `importable` allows. It never asks for `format=full`, never returns a snippet, a recipient or a label. About 500 quota units a page, against 6,000 a minute.
- `importable`: a draft, always. A sent message when it starts its thread or every earlier message in the thread is from `own` (a follow-up to the team's own email, not a reply inside someone's conversation). A received message only when it has `List-Unsubscribe` or `List-Id`. Anything else: no.
- `stripEmail` removes these header lines with their folded continuation lines and leaves the body bytes untouched: `To`, `Cc`, `Bcc`, `Delivered-To`, `Received`, `X-Received`, `Return-Path`, `In-Reply-To`, `References`, `X-Forwarded-To`, `X-Forwarded-For`, `X-Original-To`, `Envelope-To`, and every `X-Google-*` and `X-Gm-*`. It adds `To: undisclosed-recipients:;`. `From`, `Subject`, `Date`, `Reply-To`, `List-*`, `DKIM-Signature` and the MIME headers stay, because phase 2's checks read them.
- `takeMail` re-checks `importable` (the id comes from the browser), fetches `format=raw`, refuses over `MAX_SIZE` ("That email is over 25 MB."), strips it, and names it from the subject. The action stores it with `ctx.storage.store` as `message/rfc822`, keeps it with `assets.add` under the caller's token, and returns `Taken` with `files`, no `fields`, `notes: ["Imported without its recipients."]` and the origin.
- `countReplies` lists sent messages for `in:sent subject:"<subject>" newer_than:<days>d` (the subject with quotes removed), 50 threads a call, 300 in all. For each thread it calls `threads.get?format=metadata` with `From`, `Auto-Submitted`, `X-Autoreply`, `X-Failed-Recipients`: a thread counts as `bounced` when a later message is from `mailer-daemon@` or `postmaster@` or has `X-Failed-Recipients`, as `replied` when a later message is from someone other than `own` and isn't auto-submitted. It returns counts and nothing else. 50 threads cost about 2,000 units, so the browser makes at most three calls a minute (Task 9 paces them).
- `fake/gmail.ts`: a profile for `owner@example.test`; two drafts; four sent messages (one starting a thread, one own follow-up, one reply inside a customer's thread, one over 25 MB); five received (two newsletters with `List-Unsubscribe`, three personal letters); raw bodies with `To`, `Cc`, `Bcc` and `Received` lines holding `alice@customer.test`; a subject with 120 sent threads of which 9 have a human reply, 4 a bounce and 6 an auto-reply.

- [ ] **Step 1:** Write `gmail.test.ts`. Assertions:
  - `query("received", "ab")` is `null`; `query("received", "from:boss in:anywhere pricing")` has no `from:` and no `in:anywhere`, and starts `in:inbox `.
  - `listMail(…, "received", "weekly")` returns the two newsletters and none of the three letters. No request has `format=full` or `format=raw`. No returned field holds `alice@customer.test`.
  - `listMail(…, "sent", "")` returns the first email and the own follow-up, not the reply inside the customer's thread.
  - `takeMail` of a personal letter's id, and of the reply inside the customer's thread, fails with "That email can’t be imported. climbOS imports your own drafts and sent emails, and newsletters." and makes no `format=raw` request.
  - `stripEmail`: the result has no `alice@customer.test`, no `Received:` line, keeps `From`, `Subject`, `DKIM-Signature` and `List-Unsubscribe`, drops a folded `To:` spread over three lines whole, and the bytes after the first blank line are identical to the input's. An email with CRLF and one with LF line ends both work. An email with no blank line is returned with headers only stripped and doesn't throw.
  - The `take` action's stored asset is `message/rfc822`, its bytes hold no recipient, and its answer's `files[0].id` is that asset. Three to seven messages give that many files in the order picked; two or eight fail with "A sequence has 3 to 7 emails."
  - `countReplies` over the fixture adds up to `{ sent: 120, replied: 9, bounced: 4 }` across pages, the six auto-replies count as neither, and no page asks for more than 50 threads. The action's answer has only those keys and `next`.
  - Every action refuses a Member who didn't connect the mailbox, with 0 fetches.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/cloud test gmail providers` and the typecheck: pass. **Step 5:** Commit.

### Task 6: Google Ads: accounts, search ads, one ad, its numbers

**Files:**
- Modify: `apps/cloud/convex/googleAds.ts` (fill), `apps/cloud/convex/fake/googleAds.ts` (fill)
- Create: `apps/cloud/test/google-ads.test.ts`

```ts
export type AdAccount = { id: string; name: string; via?: string }; // via: the manager account it is reached through
export type ListedAd = { id: string; campaign: string; group: string; headline: string; paused: boolean };
export const DAILY = 2500, MOST_ACCOUNTS = 50, MOST_ADS = 200;
export const GAQL: { account: string; children: string; ads: string; ad: (id: string) => string; keywords: (group: string) => string; numbers: (id: string, from: string, to: string) => string };
export async function accountsOf(ask: Asker): Promise<AdAccount[]>;
export async function adsOf(ask: Asker, a: AdAccount): Promise<ListedAd[]>;
export async function takeAd(ask: Asker, a: AdAccount, ad: string): Promise<Pick<Taken, "title" | "fields" | "notes">>;
export async function numbersOf(ask: Asker, a: AdAccount, ad: string, from: string, to: string): Promise<{ shown: number; clicks: number; conversions: number }>;
export function proposals(n: { shown: number; clicks: number; conversions: number }): Proposal[];
// actions: accounts { token, team, id } · ads { …, account, via? } · take { …, account, via?, ad } → Taken · results { …, account, via?, ad, days: 7 | 14 | 30 | 90 } → Fetched
```

`Proposal` and `Fetched` are declared in `providers.ts` by this task's first step if Task 7 hasn't yet (whichever lands first adds them; the other diffs against HEAD): `type Proposal = { measure: "clickRate" | "conversionRate" | "engagementRate" | "replyRate"; value: number | null; counts: string }` and `type Fetched = { from: string; to: string; proposals: Proposal[]; notes: string[] }`. A `value` of `null` means too few to give a rate.

- `accountsOf`: GET `customers:listAccessibleCustomers`, then for up to 20 of them one search with `GAQL.account` (`SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1`). A manager is replaced by its direct children (`GAQL.children`, on `customer_client` where `level = 1` and `manager = FALSE`), each with `via` set and the header `login-customer-id`. An account the search refuses is left out, not an error.
- `adsOf`: `GAQL.ads` selects responsive search ads that aren't removed, with campaign and ad group names, ordered by campaign, `LIMIT 200`. `headline` is the first headline.
- `takeAd`: one search for the ad (headlines, descriptions, final URLs, the two paths) and one for the ad group's enabled keywords (`LIMIT 20`). Fields, as the search ad form names them: `headlines` and `descriptions` one per line after `withoutHidden`-style cleaning and clipping to the form's limits, `finalUrl` (the first final URL), `path` (the two paths joined with `/`). The keywords go into `notes` as "People search for: …" (the first five), for the person to copy into what the searcher typed. Nothing else is read: no budget, bid, cost or audience.
- `numbersOf`: one search, `SELECT metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE ad_group_ad.ad.id = … AND segments.date BETWEEN …`. No query in `GAQL` contains `cost`, `budget`, `bid` or `amount`.
- `proposals`: click-through rate = clicks ÷ shown, to one decimal, when shown ≥ 100, else `null`; conversion rate = conversions ÷ clicks when clicks ≥ 30, else `null`. `counts` reads "212 of 5,048 times shown".
- Each search first calls `limit(ctx, "googleAds:day", DAILY, DAY, "Google Ads has answered its daily number of requests for climbOS. Try again tomorrow.")` through the action, so the 2,880-a-day allowance is never met by surprise.
- The GAQL field names are checked against the v26 reference by the implementer before the commit. The fakes can't prove them; the first live call can (owner step).
- `fake/googleAds.ts`: one plain account, one manager with two children, an account with no ads, six ads across two campaigns (one paused, one with a headline holding a right-to-left override and 400 characters), keywords, numbers for one ad (5,048 shown, 212 clicks, 31 conversions) and for a thin one (40 shown), and a `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` answer for account `9999999999`.

- [ ] **Step 1:** Write `google-ads.test.ts`. Assertions: `accountsOf` returns the plain account and the two children with `via`, not the manager; every request is GET `listAccessibleCustomers` or POST `googleAds:search` whose `query` starts `SELECT`; a child's requests carry `login-customer-id`. `adsOf` on the empty account is `[]`. `takeAd` gives `headlines` as lines with no hidden character and none over the form's limit, `finalUrl` an `https` address, and a note starting "People search for:". No request body in the whole file matches `/cost|budget|bid|amount|mutate/i`. `proposals({ shown: 5048, clicks: 212, conversions: 31 })` is click-through 4.2 and conversion 14.6; with 40 shown both are `null`. Account `9999999999` fails with the "hasn’t approved" sentence. The 2,501st search of a day fails with the daily sentence and 0 fetches. A Viewer is refused; a Member may list and take.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/cloud test google-ads providers` and the typecheck: pass. **Step 5:** Commit.

### Task 7: Meta: ad accounts, ads, one ad, its numbers

**Files:**
- Modify: `apps/cloud/convex/meta.ts` (fill, except the three posts functions), `apps/cloud/convex/fake/meta.ts` (fill)
- Create: `apps/cloud/test/meta.test.ts`

```ts
export const PER_FIVE_MINUTES = 40, PICTURE_HOSTS: RegExp; // /(^|\.)fbcdn\.net$|(^|\.)facebook\.com$/
export async function accountsOf(ask: Asker): Promise<{ id: string; name: string }[]>;
export async function adsOf(ask: Asker, account: string, after?: string): Promise<{ items: { id: string; name: string; text: string; paused: boolean; video: boolean }[]; next?: string }>;
export async function takeAd(ask: Asker, ad: string): Promise<Pick<Taken, "title" | "text" | "fields" | "pictures" | "notes">>;
export async function numbersOf(ask: Asker, ad: string, from: string, to: string): Promise<{ shown: number; clicks: number; engaged: number }>;
export function proposals(n: { shown: number; clicks: number; engaged: number }): Proposal[];
// actions: accounts · ads { …, account, after? } · take { …, ad } → Taken · results { …, ad, days } → Fetched
```

- `accountsOf`: GET `/me/adaccounts?fields=account_id,name&limit=50`.
- `adsOf`: GET `/act_<id>/ads?fields=name,effective_status,creative{body,title,video_id}&limit=25`, with the `after` cursor. `text` is the first 80 characters of the body.
- `takeAd`: GET `/<ad>?fields=name,creative{body,title,image_url,thumbnail_url,video_id,call_to_action_type,link_url,object_story_spec}`. Fields, as the social ad form names them: `text` (the primary text), `headline`, `button` (the call to action as words: `LEARN_MORE` → "Learn more"; an unknown one is left empty), `name` (the Page's name, when the story spec gives it). `pictures` is the image address, or the thumbnail for a video, kept only when its host matches `PICTURE_HOSTS` and it is `https`. A video ad adds the note "This ad is a video. Its still picture was imported. Upload the video to test its opening." The landing address goes to `fields.link` only when the form has that field; otherwise into a note.
- `numbersOf`: GET `/<ad>/insights?fields=impressions,inline_link_clicks,actions&time_range={…}`. `engaged` is the `post_engagement` action's value. The `fields` never include `spend`, `cpc`, `cpm`, `cost_per_*` or `budget`.
- `proposals`: click-through rate = link clicks ÷ shown when shown ≥ 100; engagement rate = engaged ÷ shown when shown ≥ 100.
- Each request first calls `limit(ctx, `meta:${team}`, PER_FIVE_MINUTES, 5 * MINUTE, "Meta has answered enough requests for now. Try again in a few minutes.")`, which keeps under the development tier's score of 60.
- The `creative{…}` and insights field names are checked against the v27.0 reference before the commit; the first live call proves them (owner step).
- `fake/meta.ts`: two ad accounts; seven ads over two pages of results (an image ad, a video ad, a paused ad, an ad with no picture, an ad whose body holds a `<script>` tag and an instruction-like sentence, an ad whose picture is on `evil.test`); insights for one ad (20,000 shown, 300 link clicks, 900 engaged) and a thin one; an error answer with code 17.

- [ ] **Step 1:** Write `meta.test.ts`. Assertions: every request is GET on `graph.facebook.com/v27.0/` with the token in the header and never in the address; `adsOf` follows `after` to the second page; `takeAd` of the image ad gives `text`, `headline`, `button: "Learn more"` and one picture on `fbcdn.net`; the `evil.test` picture is dropped and a note says "Its picture couldn’t be imported."; the video ad has `video: true`, one thumbnail and the video note; the hostile body comes back as plain text in `fields.text`, unchanged apart from hidden characters, and nothing acts on it; no request's address matches `/spend|cpc|cpm|cost|budget/`; `proposals({ shown: 20000, clicks: 300, engaged: 900 })` is 1.5 and 4.5; code 17 gives the "too many requests" sentence; the 41st request in five minutes fails with 0 fetches; a Viewer is refused.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/cloud test meta providers` and the typecheck: pass. **Step 5:** Commit.

### Task 8: "From…" in New test

**Files:**
- Modify: `apps/web/src/screens/from-account.tsx` (fill), `apps/web/src/server/import.ts` (fill), `apps/web/src/server/actions.ts` (the `custom` entry `import.pictures`), `apps/web/src/server/tests.ts` (export `keep` if it isn't), and one line each in `new-test-email.tsx`, `new-test-ad.tsx`, `new-test-social.tsx` and `new-test-more.tsx` (the `sequence` and `productEmail` forms) that renders `<FromAccount type={…} />` beside the upload control
- Create: `apps/web/src/lib/import.ts`, `apps/web/src/lib/import.test.ts`, `apps/web/src/screens/from-account.test.tsx`, `apps/web/src/server/import.test.ts`

```ts
// lib/import.ts
/** What an import changes in the draft: the same fields and files a person would have typed and uploaded. */
export function intoDraft(d: Draft, type: Exclude<SubjectType, "website">, t: Taken, pictures: DraftFile[]): Partial<Draft>;
// server/import.ts
/** Fetches up to 4 imported pictures the way an email's pictures are fetched, and keeps them as the team's uploads. */
export async function pictures(a: Ask, p: { team: TeamId; urls: string[] }): Promise<{ id: string; name: string; mime: string; size: number }[]>;
// screens/from-account.tsx
export function FromAccount(p: { type: Exclude<SubjectType, "website"> }): React.ReactNode;
```

- `FromAccount` renders nothing unless `SOURCES[type]` is on (`connections.on`) and the team has a live connection the person may use. Otherwise a button, "From Gmail" (or "From Google Ads", "From Meta"), opens a `Sheet`:
  - one connection: straight to it; several: a list to choose from.
  - Gmail: `Segmented` Drafts / Sent / Received, a `Search` field for Received with "Type a sender or a subject to search newsletters you received.", rows of subject, sender and date, **Use this email**. For a sequence the rows have `Check` boxes and the button reads "Use these 4 emails", enabled for 3 to 7.
  - Google Ads: account, then ads grouped by campaign with the first headline. Meta: ad account, then ads with their first words, "Video" beside a video ad, **More** for the next page.
  - every request shows `Waiting` with its own words ("Asking Gmail for your drafts…", "Reading the ad…", "Fetching its picture…"); an empty list says so ("No drafts in this mailbox."); a failure shows the sentence the cloud sent and **Try again**; an ended connection shows "This account’s connection has ended." with a link to Settings → Accounts for an Admin.
  - on take: `intoDraft`, the sheet closes, and a sage `Notice` under the form lists `notes`.
- `intoDraft`: sets `subject.fields` to the draft's fields overlaid with the imported ones (an imported empty value never clears a typed one), appends files as `DraftFile` (`key` from the asset id, `progress: 1`), sets `title` when the draft's is empty, sets `address` from `fields.finalUrl` or the sender's domain only when the draft's is empty, and sets `origin`. It replaces the files of an email type (one email is one file) and appends for a sequence up to 7.
- `pictures` (server): refuses more than 4 addresses, calls `fetchImages`, drops what `sniff` or the size check refuses, and stores each with `keep`. It needs a Member.
- The imported text then meets the form's own validation exactly as typed text does: `adWhy`, the social form's limits, phase 2's email checks at start.

- [ ] **Step 1:** Write the tests. `import.test.ts` (lib): a search ad's `Taken` fills `headlines`, `descriptions`, `finalUrl`, `path` and leaves a typed `business` alone; an empty draft address becomes `https://shop.example` from the final URL and a typed one is kept; an email `Taken` replaces the one file; a sequence appends and stops at 7; `origin` is set; a `Taken` field name the form doesn't have is ignored. `import.test.ts` (server, `fetch` mocked): five addresses are refused; an address answering HTML is dropped; a 3 MB picture is dropped; a Viewer is refused. `from-account.test.tsx`: nothing renders when the provider is off, when there is no connection, or for a Gmail connection someone else made; the Received tab asks nothing until 3 letters are typed; the sequence button is disabled at 2 and 8 picked; a `Waiting` is in the tree during each request; the ended state shows its sentence; after a take the form's own error for a too-long headline shows (the import went through validation); no element has a `title` attribute.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/web test import from-account new-test` and the typecheck: pass. **Step 5:** Commit.

### Task 9: Real results from the account

**Files:**
- Modify: `apps/cloud/convex/origins.ts` (fill), `apps/cloud/convex/connections.ts` (one line in `forget`, after Task 2), `apps/web/src/screens/real-results-fetch.tsx` (fill), `apps/web/src/screens/real-results.tsx` (one line rendering `<FetchResults … />` above the form), `apps/web/src/screens/new-test.tsx` (one line after a successful start: `if (d.origin) void call("origins.remember", { team, uuid, origin: d.origin })`)
- Create: `apps/cloud/test/origins.test.ts`, `apps/web/src/screens/real-results-fetch.test.tsx`

```ts
// origins.ts
remember: internalMutation({ args: { token, team, uuid, origin: { provider, connection, account, via?, item } }, returns: v.null() }) // member; the test and the connection must be the team's; one row per test, replaced
of: internalQuery({ args: { token, team, uuid }, returns: v.union(v.null(), v.object({ provider, connection, account, via?, item, usable: v.boolean() })) }) // viewer reads; usable is false for a Viewer, an ended connection, a switched-off provider or someone else's mailbox
// real-results-fetch.tsx
export function FetchResults(p: { uuid: string; type: SubjectType; subject: string; added: () => void }): React.ReactNode;
```

- `FetchResults` renders nothing unless `origins.of` is `usable`, or the type has a source the person can use (then it first asks which ad, with the picker's account and ad lists). Otherwise: a button "Get from Google Ads", a `Segmented` of Last 7, 14, 30 or 90 days, then `Waiting` ("Asking Google Ads how the ad did…"), then one `Row` per proposal: "Click-through rate 4.2%", under it "212 of 5,048 times shown, 22 November to 21 December", and **Add**. A `null` value shows the counts and "Too few to give a rate." with no Add. Add calls the existing `outcomes.add` with the measure, the value and the note "From Google Ads: 212 of 5,048 times shown, 22 Nov to 21 Dec", then `added()`. Nothing is written before Add, and nothing is added twice: a line whose measure and note already exist shows "Added".
- For a cold email with a Gmail origin (or the person's own mailbox and the test's subject line), the button is "Count replies in Gmail". It calls `gmail.replies` page by page, no more than three calls a minute, with a `Meter` and "Counted 150 of about 300 emails. Gmail allows a few hundred a minute." It proposes reply rate = replied ÷ (sent − bounced) when that base is at least 30, with "9 of 116 answered, 4 bounced, last 30 days". A **Stop** button ends the counting and proposes nothing.
- A comparison shows each side's fetched rates side by side and leaves the winner to the person, through the form that is already there.

- [ ] **Step 1:** Write the tests. `origins.test.ts`: a Member remembers and reads; a test or a connection of another team is refused; a second `remember` replaces the first; `of` is `usable: false` for a Viewer, an ended connection and another person's mailbox; deleting the test's team leaves no origin row (extend `teams.purge`'s sweep in this file's exported `forgetOrigins`, called beside `connections.forget`). `real-results-fetch.test.tsx`: fetching calls no `outcomes.add`; Add calls it once with `clickRate`, `4.2` and a note starting "From Google Ads:"; a `null` proposal has no Add; a second render after Add shows "Added"; the reply counter makes its second call no sooner than 20 seconds after the first (fake timers), shows the `Meter`, and Stop makes no further call; with no usable origin and no source for the type, nothing renders.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @climbos/cloud test origins outcomes` and `pnpm --filter @climbos/web test real-results` and both typechecks: pass. **Step 5:** Commit.

### Task 10: A Page's own posts from Meta (first to drop)

**Files:**
- Modify: `apps/cloud/convex/meta.ts` (`pages`, `posts`, `takePost` and their pure functions), `apps/cloud/convex/fake/meta.ts`, `apps/web/src/screens/from-account.tsx` (the Meta sheet gains a "Page posts" tab for `socialPost`), `apps/web/src/lib/import.ts`
- Modify tests: `meta.test.ts`, `from-account.test.tsx`, `import.test.ts`

Only for a connection whose `scopes` hold all of `META_POSTS`. `pagesOf` reads `/me/accounts?fields=id,name,access_token`; the Page token is used for that one request chain and never stored or returned. `postsOf` reads `/<page>/posts?fields=message,created_time,full_picture&limit=25` with it. `takePost` returns `text`, one picture and the Page's name as `fields.name`. `results` for a post origin reads `/<post>/insights?metric=post_impressions,post_clicks` and proposes an engagement rate. Other people's comments, names and reactions are never requested: no request names `comments`, `reactions`, `from` or `likes`.

- [ ] **Step 1:** Tests: without the three scopes the tab is absent and `meta.pages` fails with "Connect Meta again with Page posts ticked."; the Page token appears in no action's answer and no stored row; no request address matches `/comments|reactions|likes|from/`; a post fills the social post form's text and picture.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Run the three suites and both typechecks: pass. **Step 5:** Commit.

### Task 11: The Mac app opens the consent screen in a system window

**Files:**
- Create: `apps/mac/App/ConnectWindow.swift`
- Modify: `apps/mac/App/Shell.swift` (hold a `ConnectWindow`, answer the bridge ask `connect`, add `"connect": true` to `info`), `apps/web/src/lib/mac.ts` (the `connect` ask in `Asks`)
- Test: the Mac package's tests beside `GoogleSignIn`'s

`ConnectWindow` copies `GoogleSignIn`'s shape and leaves `GoogleSignIn.swift` untouched. `start(url:in:open:)` accepts only an `https` address whose host is `accounts.google.com` or `www.facebook.com`, or the site's own `/link/fake` when it is the configured site; anything else is ignored. It opens an `ASWebAuthenticationSession` with the callback scheme `climbos`, and when the system hands back `climbos://connect?state=…&code=…` it opens `<site>/link/finish?state=…&code=…` in the app's window, where the session is. A closed window does nothing. The code alone is useless to another app that claimed the scheme: the cloud needs the signed-in person's session and, for Google, the verifier it kept.

- [ ] **Step 1:** Write tests for the pure parts: `page(for:)` builds the finish address from a callback and returns nil for a callback without `state` or `code`; `allowed(_:)` accepts the two providers' hosts and refuses `https://accounts.google.com.evil.test/`, an `http` address and a `file` address.
- [ ] **Step 2:** Run: fails. **Step 3:** Implement. **Step 4:** Build the app and run its tests: pass. The existing Google sign-in test still passes.
- [ ] **Step 5:** Commit. The Mac release itself happens in Task 12, alone, following the app's own release notes and the version rules (a patch bump).

### Task 12: Privacy page, the owner's guide, the release check, hand-off and deploy

Alone, last.

**Files:**
- Modify: `apps/web/src/app/(site)/privacy/…` (one section), `HANDOFF.md`, the release check script
- Create: `docs/ops/connections.md`

- [ ] **Step 1:** Add "Connected accounts" to the privacy page: what climbOS reads from Gmail, Google Ads and Meta, that it never changes or sends anything, that tokens are encrypted, how to disconnect (Settings → Accounts, or at the provider), and that disconnecting deletes what climbOS holds. Add Google's required sentence that climbOS's use of information received from Google APIs follows the Google API Services User Data Policy, including its Limited Use requirements. The page doesn't mention the Mac app. This section's address is what Meta's "data deletion instructions" field takes.
- [ ] **Step 2:** Write `docs/ops/connections.md` from "Owner steps" below, with each console's click path, the exact redirect addresses, the four setting names and the order: keys into the cloud, then the Admin switch.
- [ ] **Step 3:** Add to the release check: it fails when the production cloud has `CONNECT_FAKE` set, and when any `connections` function is missing from `table.ts`.
- [ ] **Step 4:** Run everything once: the engine, scenes and email suites untouched (`kinds.test.ts`, `speaks.test.ts`, the pinned report hash), the full cloud and web suites, `pnpm check`. Run `git diff --stat test-types-6 -- packages/engine packages/scenes packages/email apps/runner` and confirm it is empty.
- [ ] **Step 5:** The coordinator previews with `CONNECT_FAKE=1` on the local deployment, one step at a time: connect each pretend account as an Admin; see nothing as a Member's Connect; import an email, a sequence, a search ad and a social ad; start a test from each; fetch results and press Add; count replies; disconnect; the same in the Mac app's window at 1180 px.
- [ ] **Step 6:** Update `HANDOFF.md`: Features (the three connections, what each reads, the guard, who may connect, the mailbox rule, results only with Add), Current state (shipped switched off, no app at Google or Meta yet), Next steps (the owner steps), and the small issues this phase leaves. Commit.
- [ ] **Step 7:** Deploy: Convex, then Vercel. Confirm in production that Settings has no Accounts section and Admin → Connections shows both key lines as missing. Then the Mac release with `connect: true`, alone.

---

## Lanes

Five seats at most, reviews included.

| Step | A cloud core | B Gmail | C Google Ads | D Meta | E web |
|---|---|---|---|---|---|
| 1 | 1 | | | | |
| 2 | 2 | 5 | 6 | 7 | |
| 3 | 9 (cloud half first) | | | 10 (cloud half) | 3, then 4 |
| 4 | | | | | 8, then 9's and 10's web halves |
| 5 | 11 (Mac, with nothing else building) | | | | |
| 6 | 12 alone | | | | |

- In step 2 four implementers run and the fifth seat reviews as each lands. Step 3 has room for Task 3 and Task 4 in parallel if a seat is free; they share no file.
- Longest chain: 1, 2, 3, 8, 9, 12.
- **Shared files and their order:** `schema.ts`, `table.ts`, `actions.ts` `direct`, `crons.ts`, `lib/connect.ts`, `screens/app.ts`: Task 1 only (Task 2 adds one `crons.ts` line and Task 8 one `custom` entry, each after diffing HEAD). `connections.ts`: 1, then 2. `providers.ts`: 1, then whichever of 6 and 7 lands first adds `Proposal` and `Fetched`, and the other diffs HEAD. `meta.ts` and `fake/meta.ts`: 7, then 10. `from-account.tsx` and `lib/import.ts`: 8, then 10. `settings.tsx`: 3 only. `admin.tsx`: 4 only. The four form files and `tests.ts`: 8 only. `real-results.tsx` and `new-test.tsx`: 9 only. `teams.ts` and `auth.ts`: 2 only (9 adds `forgetOrigins` inside `connections.forget`, in `connections.ts`, after 2). `Shell.swift` and `lib/mac.ts`: 11 only.
- **Reviews:** own review for 1 (the guard), 2 (tokens, roles, disconnect) and 5 (the mailbox rule). Combined: 6 with 7; 3 with 4; 8 with 9 and 10; 11 alone. One final review of the whole branch against "Review focus" before Task 12.

## What to drop first if time is short

1. Task 10, a Page's own posts. It needs three more Meta permissions for one form.
2. Counting replies in Gmail (the last third of Tasks 5 and 9). It is Gmail's only real result and its slowest part.
3. Task 11, the Mac system window. An admin connects once in a browser and the connection works in the app.
4. Remembering where a test came from (`origins`). Without it the person picks the ad again when fetching results.
5. Gmail as a whole (Task 5 and its parts of 8 and 9). See "Is each connection worth building" below.

Not droppable without the owner: the guard, sealing, the Owner-or-Admin rule, revoke on disconnect, the mailbox rule, and results only with Add.

## Is each connection worth building

- **Google Ads: yes.** Explorer access is applied for in the console and is usually automatic, the daily allowance is far above what one or two teams need, and it gives both the ad and its real click-through rate, which is what "how right were we" has been waiting for.
- **Meta: yes, with two costs.** Every admin who connects must hold a role on the Meta app (so needs a Meta developer account), and the connection ends about every 60 days and must be made again. Both come from staying in Development mode, which is what avoids App Review and Business Verification.
- **Gmail: the weakest.** It saves downloading an `.eml`, which upload already handles, and it counts replies. Gmail knows nothing about opens or clicks, and a newsletter sent from a sending service is in the mailbox only as a test copy. It is free only if every mailbox is in one Google Workspace (Internal) or the people connecting accept Google's "hasn't verified this app" screen. If Google ever requires verification for this use, it means weeks and a yearly lab fee of $500 to $4,500, and then it isn't worth keeping.
- **Not worth building at all:** reading a competitor's ads from Meta's Ad Library (its API returns ads that reached the EU, and elsewhere only political ones, under separate access rules) or from Google's transparency pages (no API). Adding a competitor's ad by hand, as phase 6 built, stays.

## Conflict scan of this plan

| Conflict found | Fix in the plan |
|---|---|
| Google forbids its consent screen in an embedded web view, and the Mac app is a WebKit shell | Task 11 opens a system window; an older app says to connect in a browser; the connection is the team's, so it then works in the app |
| The system window has no climbOS session, so the redirect can't finish there | `back` hands a `m.` state to `climbos://connect`, and the app's own window calls `link/finish` |
| `/connect` is already the screen where chat apps ask for access | routes live under `/link` |
| Google sign-in's keys live on Vercel; connection tokens must never reach the web server | separate keys in the cloud (`CONNECT_GOOGLE_*`), and the cloud trades the code |
| Google's policy wants a project per deployment tier, and restricted scopes shouldn't put the sign-in project at risk | a new Google Cloud project for connections (owner step); staging uses pretend accounts only |
| Revoking one Google token ends every scope that account gave the project | `remove` ends the sibling connections too, `list` names them as `shares`, and the dialog says so first |
| The Google Ads scope can change ads | `READS` allows POST only to `googleAds:search` with a `SELECT` |
| Developer tokens no longer exist | no token field anywhere; access is the project's, and `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` has its own sentence |
| A person can untick a scope on Google's screen | `finish` checks the granted scope, revokes and explains |
| Meta has no refresh token | `endsAt` on the row, the end date in Settings, a daily attempt to extend, and an `expired` state |
| Meta's token exchange puts the app secret in a GET address | addresses are never logged or returned; `ask` logs host, status and code only |
| A scheduled function's arguments are kept by Convex for days | `goodbye` gets row ids, never tokens; the token stays sealed in the row until `erase` |
| Notifications need a test to point at | an ended connection is shown where it is used and in Settings, not in the bell |
| `caller` lets API keys and connected apps act for a team | every function here uses `member`, and Task 2 tests both kinds of key |
| The assistant can run team actions | no connection function is added to its tools; Task 12's check lists them |
| Gmail allows 6,000 units a minute per user and counting replies costs 40 a thread | 50 threads a call, three calls a minute, 300 threads at most, with a progress bar |
| Explorer allows 2,880 operations a day | a shared daily counter stops at 2,500 with a plain sentence |
| Meta's development tier blocks for five minutes at a score of 60 | 40 requests per five minutes per team |
| An import could carry a recipient's address into a stored file | `stripEmail`, and a test that greps the stored bytes |
| A reply inside a customer's thread quotes the customer | only thread starters and own follow-ups are importable |
| Imported ad text could hold hidden characters or instructions | it becomes form text and meets the form's validation; it is never read by code as anything but text |
| A picture address from Meta could point anywhere | `PICTURE_HOSTS`, then the web server's existing fetch, sniff and size check |
| Exports and shared reports must not show account ids | the origin is its own table, never on the test; nothing in a report reads it |
| `Proposal` and `Fetched` are needed by Tasks 6 and 7 in the same step | first to land adds them to `providers.ts`; the other diffs HEAD |
| Phase 6's form file names aren't in the code yet | Task 8 names them from the phase 6 plan and uses the real ones if they differ |
| The fake mode could be left on in production | a tag on every screen, an Admin warning, and the release check fails |

## Rulings made while planning

- Ruling: tokens and provider secrets live only in the cloud; the web server passes the code through. Cost if wrong: none; it is the stricter choice.
- Ruling: a connection is the team's, except Gmail, which only the person who connected can open. Cost if wrong: a team that wants a shared sending mailbox has its Admin do the imports.
- Ruling: only Drafts, Sent and bulk mail can be imported, and a received email must be searched for by typing. Support replies are not imported from Gmail at all, because they are other people's letters. Cost if wrong: a person exports that one email by hand.
- Ruling: an imported email keeps its body as written, greeting included, exactly as an uploaded `.eml` does; only recipients and routing headers go. Cost if wrong: a first name in a cold email is stored with the test, as it already is for uploads.
- Ruling: no cost, spend, budget or bid is ever read. Cost if wrong: no cost-per-click beside a result; a person can type it in a note.
- Ruling: climbOS shows two sides' real rates and never names the winner itself. Cost if wrong: one more click.
- Ruling: a rate is offered only from 100 times shown, 30 clicks or 30 delivered emails. Cost if wrong: retune three numbers.
- Ruling: 3 accounts per provider per team. Cost if wrong: one constant.
- Ruling: Google Ads imports responsive search ads only. Display and video ads, and banners, are still uploaded. Cost if wrong: one more task later.
- Ruling: Meta imports an ad's text and one still picture. A video is uploaded by hand. Instagram accounts are not read: their permission depends on one that reads other people's content. Cost if wrong: one more task later.
- Ruling: Google Analytics, Google Slides and Docs links, LinkedIn, TikTok and X are not in this phase. The phase 5 plan pointed analytics and document links here, but the spec's goal 7 names three connections, each more is another consent screen and review, and the CSV and upload paths work. `Provider`, `ask` and `READS` are shaped so one more is a task, not a redesign. Cost if wrong: the owner asks, and it is one task per connection plus its provider steps.
- Ruling: a provider is on only with its keys and a staff switch, and Google's two share keys but have a switch each. Cost if wrong: one extra click for staff.
- Ruling: disconnecting one Google connection ends the same account's other one, because Google revokes them together and the alternative is not revoking. Cost if wrong: a reconnect.
- Ruling: the Mac app gets a new `ConnectWindow` and the working `GoogleSignIn` isn't refactored. Cost if wrong: two similar files.
- Ruling: the pretend provider lives in the cloud's own code so previews and staging work with no network. Cost if wrong: about 300 lines of fixtures deployed and never run in production.
- Ruling: no notification, email or digest line is sent about an ending connection. Cost if wrong: someone finds out when they next use it; one line in the weekly digest later.

## Owner steps

Nothing below blocks the build: everything ships switched off and is tested against pretend accounts. Each list is in the order to do it. Setting names go in the cloud's (Convex) settings, never in Vercel.

**Decisions first**

1. Is every person who will connect a Google account in one Google Workspace? If yes, choose **Internal**: no warning, no limit, nothing expires. If no, choose **External** and publish it without verification: people see "Google hasn't verified this app" once and continue, and at most 100 Google accounts can ever connect. Don't choose Testing: connections would end every 7 days.
2. Do you want Gmail at all? It is the least useful of the three (see above). You can skip it and switch on only Google Ads.
3. For Meta: are you content that each admin who connects needs a Meta developer account and reconnects about every 60 days? And do you want Page posts as well as ads (three more permissions)?

**Google (Gmail and Google Ads), free**

1. In the Google Cloud console, create a new project, "climbOS connections". Don't reuse "climbOS Desktop", which holds sign-in.
2. Enable the Gmail API and the Google Ads API (skip the one you don't want).
3. Set up the consent screen: the app's name, your support email, the user type from decision 1, the home page and the privacy page address on climbos.app. Under data access add `gmail.readonly` and `adwords`.
4. Create an OAuth client of type "Web application". Paste the redirect address shown in climbOS Admin → Connections.
5. Put the client's ID and secret in the cloud's settings as `CONNECT_GOOGLE_ID` and `CONNECT_GOOGLE_SECRET`.
6. For Google Ads: on the Google Ads API's Overview page in the same project, apply for **Explorer** access. It is usually approved automatically. Until it is, only test accounts can be read and climbOS says so in plain words.
7. In climbOS Admin → Connections, switch on Gmail and Google Ads. Connect one account in Settings → Accounts, import one ad and fetch its numbers once: that first real call is what proves the field names the pretend accounts can't.
- Cost: nothing. You can skip: verification, the security assessment, Basic or Standard access, a manager account, and Gmail entirely.

**Meta, free**

1. At developers.facebook.com, create an app of the Business type, "climbOS connections", and add the Marketing API and Facebook Login for Business products.
2. In Facebook Login's settings, paste the redirect address shown in climbOS Admin → Connections.
3. In the app's basic settings, set the privacy policy address and, as the data deletion instructions address, the "Connected accounts" section of climbOS's privacy page.
4. Leave the app in **Development mode**. Under App roles, add each person who will connect as an Admin, Developer or Tester; each accepts the invitation in their own Meta developer account.
5. Put the app's ID and secret in the cloud's settings as `CONNECT_META_ID` and `CONNECT_META_SECRET`.
6. In climbOS Admin → Connections, switch on Meta. Connect, import one ad and fetch its numbers once.
- Cost: nothing. You can skip: App Review, Business Verification, Live mode, and Page posts. The price of skipping is the 60-day reconnect and the role on the app.

**After that**

- A Mac release carrying `connect: true` follows the deploy, so admins can connect from the app. Until then they connect in a browser.
- If you later want more than a few people outside one Workspace to use Gmail, that is Google's verification and a yearly assessment. Ask before starting it.
