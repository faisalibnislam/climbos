# More test types: design

21 December 2026. Approved by the owner: "Build everything including Other ideas and everything you have mentioned." The menu is in [docs/plans/2026-12-21-audit-types-plan.md](../../plans/2026-12-21-audit-types-plan.md); this file adds how it gets built.

## Intent

climbOS tests websites with simulated visitors. The owner's teams also send newsletters and cold email, run search and social ads, post on social networks and send decks and proposals. They want the same kind of test for all of it, before it goes out. Internal use only (1 to 2 teams).

## Goals

Every type in the menu, built in the suggested order:

1. Shared pieces: type picker, uploads, scenes, Checks tab, reader replay, quick check for every type.
2. Newsletter, cold email.
3. Google search ads, ad to page.
4. Social ads (images and video), banners, organic posts, profiles.
5. Decks, proposals, one-pagers, case studies, lead magnets, press releases, job posts.
6. Email sequences, product emails, app store listings, YouTube title and thumbnail, AI search answer, brand voice, support replies, whole campaign.
7. Read-only connections: Gmail, Google Ads, Meta.

Better people, added by the owner on 21 December and built in phase 1:

- a work and media profile on every person (optional fields)
- audiences written from the team's real customers: pasted reviews, survey answers, call notes or a customer list
- a sameness check that flags a test whose readers agreed far more than real people would
- a "how right were we" score from real results the team enters later (open rate, click rate, reply rate, an A/B winner)
- Opus 5.5 writes new people instead of Haiku

## Non-goals and anti-goals

- climbOS never sends an email, publishes a post, changes an ad or spends ad money. Connections are read-only.
- Simulated readers don't predict open rates, click rates or sales. Every report says so.
- Gender and income never go in a reader's prompt.
- A website test must play exactly as it does today. Same prompts, same prompt mark, same report. Breaking it is the worst failure.
- No public URL ever shows a team's unpublished newsletter, ad or deck.

## Approaches considered

| | How | Trade-off |
|---|---|---|
| **A. Scenes (chosen)** | Each item is drawn into an HTML page that looks like where people meet it: an inbox, a feed, a search results page, a slide viewer. The existing visitor engine browses that page like a website. | Reuses the whole engine: visitor loop, screenshots, replay, interview, findings, second look, Ask everyone, comparisons, Mac and chat-app mode. Needs a scene per type. |
| B. One-shot readers | One Claude call per reader with the item's images; no browsing. | Cheaper per test, but no replay, no "did they open it", and a second report format. The chat-app path would need new tools. |
| C. Separate product | A new app per channel. | Everything built twice. Ruled out. |

A wins because it keeps one engine and one report, and the chat app on the Mac can play every type with no new tools.

## Decisions (the builder's calls, stated to the owner)

- **Scenes are never public.** The runner's browser answers requests to `https://scene.climbos.invalid/...` itself, from the test's stored files. No web server serves them.
- **Every test still has a website address**: the brand it belongs to (sender domain for email, landing page for ads). Projects keep grouping by it, so a brand's site, newsletters and ads sit together.
- **A test type** lives in the run's setup as `subject`. No `subject` means a website test, so every stored test stays valid.
- **Kinds.** Each type is a small module in the engine with its wording (what the reader is told, what the analyst is told) and its free checks. The website kind returns today's text unchanged.
- **Ways in:** paste, upload (PDF, PNG, JPEG, WebP, GIF, MP4, MOV, .eml, .html), or a link. Connections come last, in phase 7.
- **Video:** frames every second for the first 3 seconds, then every 3 seconds, plus on-screen text, shown as the feed plays sound-off. A speech transcript (whisper.cpp on the runner) is added in the same phase for readers who turn sound on.
- **AI search answer:** Claude with web search, asked as different kinds of buyer. Other assistants are added when the owner puts their keys in Admin, like the Anthropic key.
- **Quick check** (3 readers, one-page answer) exists for every type from the start.
- **People from real customers:** emails and phone numbers are removed before the text goes to Claude, names and quotes are never copied into a person, and only a one-line summary of what the audience was based on is kept, not the pasted text.
- **Real results never become predictions.** The score says how often readers pointed the same way as the real result, shown only once there are at least 5 results.
- **Personas get a work and media profile** (optional fields): job level, industry, company size, buying role, networks used, inbox load. Cold email, ads and decks need them; website tests ignore them.

## Improvements (owner: "Add all of them", 21 December)

Everything in [docs/plans/2026-12-21-improvements.md](../../plans/2026-12-21-improvements.md) is in scope. Order:

- **Phase 1.5, before email:** one check before every release, a staging copy, error tracking, "Was this useful?" on findings, proof on every finding, severity from what happened, the group spread card, people who act out of character flagged, "People" instead of "Visitors", faster lists, Mac app comforts.
- **With phase 2 (email):** confirmed findings (seen twice), fix and test again (subject lines first), templates for the email types.
- **With phase 3 and 4:** real results feed back per type, panels, design prototypes, templates for ads and posts.
- **With phase 5 and 6:** groups from analytics, screen-reader people, competitor watch, translated pages, accessibility report, templates for documents.
- **At the next Mac and web release:** tidy the six built-in people (changes the website prompt mark once; say so in the release notes).

Staging and error tracking need new projects in the owner's Convex, Vercel and PostHog or Sentry accounts: ask before creating them.

## Phases and plans

One plan per phase, written when the phase starts, each from this spec:

| Phase | Plan |
|---|---|
| 1 Shared pieces and better people | `docs/superpowers/plans/2026-12-21-test-types-1-foundation.md` |
| 2 Email | written when phase 1 is merged |
| 3 Search ads | " |
| 4 Social | " |
| 5 Documents | " |
| 6 The rest | " |
| 7 Connections | " (needs the owner to create the Google and Meta apps) |

## Left to the builder

Scene styling (each scene looks like the real place without copying any company's logo or brand), exact check lists per type, and wording, following DESIGN.md and the UI rules: no native browser UI, 12px radius at most, one-line subtitles, autosave, a progress bar for any wait over half a second, web and Mac alike.
