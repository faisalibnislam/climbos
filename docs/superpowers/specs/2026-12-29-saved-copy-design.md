# Testing a saved copy of a website

Asked for by the owner on 29 December 2026 ("Yes"), as a last resort when a website lets neither climbOS's server nor many visitors from a Mac in. The first ways stay the first: a test on this Mac, a key from the site's owner, signed visits. Choices he hasn't seen are marked **(builder)**.

## What it is

The Mac app opens a website once, slowly, from the person's own network, and keeps up to 25 pages of it as they look. Visitors then go through that copy. The site isn't visited again, however many people look at it.

It is for a site the person may test. They say so before it is saved, as before any test. It is no way around a check: when the site asks for proof of a person while the copy is made, climbOS stops there, keeps the pages it has if there are at least three, and says so **(builder)**.

## What works in a copy and what doesn't

- Works: reading, scrolling, looking at pictures, following links between saved pages, menus and folds that CSS alone or `<details>` opens, going back.
- Doesn't: anything a script does. Cart, checkout, search, sign-in, filters, most pickers for size and color, chat, forms, videos that stream.
- A link to a page that wasn't saved leads to a plain page that says "This page isn't in the saved copy".

## Making it

- In the Mac app only: on a failed test that met a robot check, and in New test under "When and where" as "Saved copy" once the site has one or when the person asks for it **(builder)**. In a browser the choice isn't shown or mentioned.
- The app's own helper opens each page in its WebKit, on a computer and on a phone screen, one at a time with a pause of two seconds, and never presses anything but closes a cookie notice the way visitors' checks already do. Pages: the front page, then those the menu names, then products or articles, by the order `pagesToVisit` knows. The person may give up to five addresses that must be in it.
- A page is kept as it stands after it has loaded: its elements without scripts, its styles, pictures and fonts, with links rewritten. Pictures are made no larger than a visitor's screen shows them. 60 MB in all, 25 pages.
- The person sees every saved page as a small picture and can leave pages out before anything is sent to climbOS **(builder)**. A copy may show what only they see when they are signed in, so the helper uses a clean browser without their sign-ins.
- Kept in the cloud for 30 days with the team's files, deleted with the project, one copy for each website; a new one replaces it for later tests, and tests that ran keep their report.

## Playing it

- `setup.copy` names the copy; the test is a website test on climbOS's servers or on a Mac, with any number of visitors and groups. The copy is served like the scenes of other tests: on a private host, with no way out to the network, under a content policy without scripts.
- Visitors are told in one sentence what a copy is: some buttons won't answer, that is because of the copy, and they should say what they would have done next. An action on something that isn't there costs no patience.
- Code, not only the prompt: a finding about a button, cart, search, form, sign-in or picker that doesn't answer, about a missing page, about speed or about broken links is dropped; so are the technical checks that need the live site. What is dropped is counted.
- Task and goal tests that need a cart or a checkout are refused with a sentence before they start, or end at the last page that is in the copy when the person wants that.

## The report

- Says at the top, in exports and shared links too: "Tested on a saved copy of example.com from 29 December 2026: 18 pages. Cart, checkout, search and sign-in weren't part of it."
- The grade is worked out from what can be judged and carries the mark "Saved copy". It is never compared with a grade of the live site, isn't the website's grade in Projects, and closes no problem as fixed.
- API and MCP: a test says `copy: { saved_at, pages }`. Copies can't be made by API.

## Limits

A copy is somebody's website: it is only shown to simulated visitors and, as small pictures, to the team. It can't be downloaded or shared as a website.

## Order

Engine and scene first, then the helper that saves, then storage and New test, then the report. It needs a new version of the Mac app.
