# Testing more than websites

21 December 2026. A menu to pick from. Nothing here is built yet.

## Where we are

Today every test is about one website. A test sends a group of simulated visitors through the site. Each visitor has a background, a goal and a mood, and you can test with several audiences at once. The report gives a grade, findings ranked by how much they hurt, what each visitor did and said, Technical checks, and a way to ask every visitor a follow-up question. Tests can run in the cloud or, through the Mac app, in a chat app at no cost.

Almost all of that works for things that aren't websites. Visitors become **readers**: people who get the newsletter, see the ad in their feed or open the proposal. The grade, findings, audiences, Ask everyone, comparisons, comments, sharing, projects and the Mac chat-app mode carry over unchanged. Each new type needs three new pieces:

1. **A way in.** Paste text, upload a file (PDF, image, video, .eml), or give a link. Connecting accounts (Gmail, Google Ads, Meta) comes later and only read-only.
2. **A scene.** Readers see the thing where real people meet it: an email in an inbox next to other emails, an ad in a feed between other posts, a search ad on a results page above competitors. That is what makes "would you open/click/stop?" a fair question.
3. **Free checks.** Rules a computer can check without AI, like the Technical tab today: email authentication, length limits, broken links, image sizes, unsubscribe links, ad policy limits.

The same rules hold for every type: simulated readers don't predict sales or open rates, and the report says so. climbOS never sends an email, publishes a post or spends on an ad. Gender and income never go into a reader's prompt.

## The types

Sizes: **S** is about a week of work on top of the shared pieces, **M** about two, **L** three or more.

### Email

| Type | What it checks | Scene | Size |
|---|---|---|---|
| **Newsletter** | Subject and preview text, whether the first screen earns a scroll, one clear action, length, tone, dark mode and mobile rendering, image-to-text balance, unsubscribe and sender details | Gmail-style inbox with 8 other real-looking newsletters | M |
| **Cold email** | Would the reader open, read to the end, reply or mark as spam? Personal or template-feeling, the ask, length, claims that sound made up. Free checks: SPF, DKIM, DMARC and MX on the sending domain, spam-trigger words, link and tracking count, plain-text version | Busy work inbox; readers are the job titles you target | M |
| **Email sequence** | 3 to 7 emails read in order over simulated days: does interest hold, does any email repeat or contradict another, where do readers drop off | Same inbox, day by day | M, after the two above |
| **Product and onboarding emails** | Welcome, receipt, password reset, trial ending: clear next step, right moment, brand voice | Inbox | S, after Newsletter |

### Ads

| Type | What it checks | Scene | Size |
|---|---|---|---|
| **Google search ads** | Headlines and descriptions against the search term, character limits, policy words, which of the 15 headlines pull their weight | A results page for the search term with 3 to 4 competitor ads and organic results | M |
| **Social ads** (Meta, LinkedIn, TikTok, X) | Image or video creative plus copy: does it stop the scroll, is the message clear in 2 seconds, text over the image, safe zones per placement, the first 3 seconds of a video, sound-off captions | A feed with organic posts around the ad, per network | L (video is the big part) |
| **Display banners** | Readable at each size, logo and offer visible, one action | Banner placed on a sample article page | S |
| **Ad to page match** | Runs the ad test, then sends the readers who clicked into a normal website test of the landing page. Does the page keep the ad's promise? | Ad scene, then the website | S once ads and websites exist. Nobody else does this well |

### Social posts

| Type | What it checks | Scene | Size |
|---|---|---|---|
| **Organic posts** (LinkedIn, X, Instagram, Facebook, Threads) | Hook, would they like, comment, share or scroll past, what the comments would say, hashtag and length checks | Network feed | S once social ads exist |
| **Profile or page** | LinkedIn company page, Instagram bio and grid: is it clear what you do and why to follow | The profile as a visitor sees it | S |

### Documents

| Type | What it checks | Scene | Size |
|---|---|---|---|
| **Sales deck and pitch deck** | Slide by slide: where attention drops, objections nobody answers, claims without proof, the ask | Reader flips through on a laptop with limited time | M |
| **Proposal and quote** | Is the price clear, the scope clear, what makes them say no, what a buying committee (finance, user, boss) each worries about | Reader with the decision to make | M (shares most of its build with decks) |
| **One-pager, case study, lead magnet PDF** | Skim test: what do people remember after 30 seconds, is the proof believable | Reader skims | S after decks |
| **Press release, job post** | Would a journalist pick it up; would the right candidate apply and the wrong one stop | Inbox or job board | S each |

### Other ideas

- **App Store and Google Play listing**: title, screenshots, first lines of the description, among similar apps in search. S.
- **YouTube title and thumbnail**: on a crowded home screen next to other videos. S.
- **AI search answer**: ask several AI assistants about your product category and report how they describe you and who they recommend instead. Useful, but it calls outside AI services. M.
- **Brand voice check**: upload several pieces and get one report on where the voice drifts. S.
- **Support replies and chatbot answers**: paste real replies; readers judge whether the problem was solved and the tone. S.
- **Whole campaign**: ad, landing page and email sequence as one journey with the same readers start to finish. The most valuable report we could make, built last because it needs the other parts.

## What changes in the app

- **New test** opens with a type picker: Website, Email, Ad, Social post, Document, and later the rest. Each type has its own short form (paste, upload or link) and the same audience step as today.
- **Projects** hold any type. A project for a brand can have its website, newsletters and ads side by side.
- **The report** keeps its tabs. Technical becomes "Checks" for non-website types. The visitor replay becomes a reader replay: what they looked at, in order, and what they thought.
- **Compare** works across versions: subject line A against B, or two ad creatives with the same readers. This is probably the most-used feature for email and ads.
- **Data:** a test gets a type and points at an uploaded file or pasted text instead of only a website address. All new fields are optional, so nothing breaks for existing tests.
- **Mac chat-app mode** works for every type, since a chat app can read text and look at images.

## Suggested order

1. **Shared pieces** (type picker, uploads, scenes, Checks tab, reader replay): about 2 weeks.
2. **Newsletter and cold email**: the most reuse, and the free checks alone are useful. About 2 weeks.
3. **Google search ads and ad to page match**: search ads are text, so cheap to test, and the match test ties back to what we already do well. About 2 weeks.
4. **Social ads and organic posts**, images first and video after. About 3 weeks.
5. **Decks, proposals and the other documents**: about 2 weeks.
6. **Email sequences, whole campaigns, then the smaller ideas** as wanted.

## What you decide

1. Which types we build, and in what order.
2. Paste and upload only, or also read-only connections to Gmail, Google Ads and Meta later.
3. Whether video ads are in the first version of social ads or come after images.
4. Whether a quick version (3 readers, one-page answer, like the website quick check) comes with every type from the start.
