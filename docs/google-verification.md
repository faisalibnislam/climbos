# Google OAuth verification

What to submit so Google verifies climbOS's OAuth consent screen, which lifts
the 100-test-user cap. Search Console and Analytics read-only scopes are
**sensitive** (not restricted), so no CASA security assessment is needed;
expect brand verification in a few days and scope review in a few weeks.
Guide: https://support.google.com/cloud/answer/13463817

## Before submitting

- [ ] climbos.app is live, owned and verified in Google Search Console by the
      account that owns the Google Cloud project (domain property `climbos.app`).
- [ ] Home page describes what climbOS does and links to the privacy policy and
      terms (site footer).
- [ ] Privacy policy at `https://climbos.app/privacy` names each Google scope,
      how its data is used, stored, shared and deleted, and has the Limited Use
      statement (done in `apps/web/src/app/(site)/privacy/page.tsx`).
- [ ] Consent screen: app name **climbOS**, logo (120×120 PNG), support email,
      home page, privacy and terms links, authorised domain `climbos.app`,
      developer contact.
- [ ] Only the scopes below are requested in the code (`apps/web/src/lib/google.ts`)
      and listed on the consent screen. Remove anything unused.
- [ ] A way to disconnect inside climbOS that also revokes the token
      (`https://oauth2.googleapis.com/revoke`) and deletes the stored tokens.
      Reviewers look for this; it isn't built yet.
- [ ] Demo video recorded (script below), uploaded to YouTube as unlisted.
- [ ] Publishing status switched from Testing to In production.

## Scopes and justifications

Paste these into the "How will the scopes be used?" fields.

| Scope | Type | Justification |
| --- | --- | --- |
| `openid`, `email`, `profile` (`.../auth/userinfo.email`, `.../auth/userinfo.profile`) | Non-sensitive | Used to sign the user in to climbOS (through Supabase Auth) and to show their name and picture to teammates in their workspace. When the user connects Search Console and Analytics, the email shows which Google account was connected. |
| `https://www.googleapis.com/auth/webmasters.readonly` | Sensitive | climbOS is a growth tool for small businesses. After the user connects Google Search Console and picks one of their own sites, climbOS reads that site's search performance (clicks, impressions, average position, top queries and pages) once a day. It shows these numbers in the Measure page and uses them to rank the tasks in the user's growth plan (for example, pages with many impressions but few clicks get a "rewrite the title" task). climbOS never changes anything in Search Console. A narrower scope doesn't exist: this is the read-only scope for search analytics. |
| `https://www.googleapis.com/auth/analytics.readonly` | Sensitive | After the user connects Google Analytics and picks one of their own GA4 properties, climbOS reads daily totals (sessions, users, traffic sources, conversions) to show them next to sales and search data, measure whether completed growth tasks worked, and forecast the next weeks. climbOS never changes Analytics settings or data. This is the narrowest scope that allows reading reports through the Analytics Data API. |

Answers for the data-use questions:

- **Who sees the data:** only members of the user's own climbOS workspace.
- **Storage:** daily totals are stored in climbOS's database (Supabase,
  encrypted at rest, row-level security per workspace). OAuth tokens are
  encrypted with AES-256-GCM before storage.
- **Sharing:** only with the service providers that host climbOS, and with an
  AI provider for a single request when the user asks climbOS to explain their
  numbers; the provider doesn't train on it. No selling, no advertising.
- **Retention and deletion:** kept while the connection or workspace exists;
  deleted on request (privacy@climbos.app) within 30 days, backups within a
  further 30 days. Revoking access at myaccount.google.com/permissions stops all
  reading.
- **Limited Use:** the privacy policy states that climbOS's use and transfer of
  information received from Google APIs adheres to the Google API Services User
  Data Policy, including the Limited Use requirements.

## Demo video script (about 3 minutes)

Record at 1080p on the production site, in English, with the browser address
bar visible the whole time. No cuts in the OAuth part. Use the owner's own
business account and site.

1. **Home page (0:00–0:15).** Open `https://climbos.app`. Say: "climbOS helps
   small businesses grow. This video shows how it uses Google sign-in, Search
   Console and Analytics." Scroll to the footer, open the privacy policy and
   show the "Google user data" section and the Limited Use sentence.
2. **Sign in (0:15–0:40).** Click Sign in, then Continue with Google. Show the
   Google consent screen with the app name **climbOS** and the client ID in the
   URL (zoom in on the address bar). Choose the account and continue.
3. **Workspace (0:40–0:55).** Land in the workspace overview. Say: "Each
   business has its own workspace; only its members can see its data."
4. **Connect (0:55–1:35).** Go to Measure, click Connect Google. On the consent
   screen, pause and point at both permissions: "View Search Console data for
   your verified sites" and "See and download your Google Analytics data". Say
   that both are read-only. Allow.
5. **Choose sources (1:35–1:55).** Pick one Search Console site and one GA4
   property. Say that climbOS reads only the site and property chosen here.
6. **Use of Search Console data (1:55–2:20).** Click Sync. Show the Measure
   charts (clicks, impressions, position, top queries), then the Growth plan
   with a task that cites Search Console numbers as evidence.
7. **Use of Analytics data (2:20–2:40).** Show sessions and sources next to
   sales on the overview, and the forecast built from them.
8. **Disconnect and delete (2:40–3:00).** Show the in-app disconnect (once
   built) or open myaccount.google.com/permissions and remove climbOS. Say:
   "Removing access stops all reading; we delete stored tokens, and you can ask
   us to delete imported data at privacy@climbos.app."

## After approval

- Keep the scopes list and the privacy policy in step: adding a scope (for
  example Google Ads or Business Profile later) needs a new review.
- Re-verify when the app name, logo or domains change.
