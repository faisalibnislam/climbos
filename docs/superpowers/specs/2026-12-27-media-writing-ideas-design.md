# Video, audio, writing, ideas and Competitor Battle: design

Asked for by the owner on 2026-12-27 and approved by him the same day.

## Why

climbOS tests websites, emails, ads and documents. The owner wants it to judge anything people watch, hear, read or choose, before it is released. Three aims count equally: what to fix, which version to release, and who it is for. Test quality must stay, and running costs must be as low as possible.

## Goals

- Eight new types for video, audio and writing.
- Competitor Battle, business ideas and pricing, a shopping shelf, and quick looks.
- Four improvements to today's reports and New test.
- None of the new types uses Fly, except Competitor Battle, which visits real websites and needs a real browser.
- In the Mac app, the Mac does everything it can, and a connected chat app plays the visitors.
- One release for all customers, with public pages, after the owner's yes.

## Not goals

- No forecast of hits, sales or views. Reports say so.
- No downloading from YouTube, TikTok or Instagram links. Their terms forbid it.
- Existing tests don't move off Fly. A test with 5 visitors costs $0.95 at Claude and about 1 cent at Fly.
- Native mobile apps, live support agents, business cards, manuals and surveys. Also the types approved on 2026-12-24 that this design doesn't name (CV, job application, portfolio, important message, speech, fundraiser, invitation, menu); they stay approved.

This would make it a failure: a report that sounds sure about music nobody heard, a test that quietly costs money the person didn't expect, or a leaked unpublished book.

## Decided by the owner

| Question | Answer |
|---|---|
| Who hears and watches | Gemini, always, also in the Mac app. Visitors stay Claude |
| Video in | Upload, or a public YouTube link. Up to 60 minutes |
| Writing | Novels and stories; film, TV and stage scripts; video and podcast scripts; articles and posts |
| Audio | Songs; instrumentals; podcasts and audiobooks; jingles, voice-overs and audio ads |
| Novels | Chapter by chapter, until the reader would stop |
| First contact | Title and cover among made-up others, then everyone watches, listens or reads |
| Files | Deleted after 30 days, or sooner by the person |
| Visitors in the Mac app | The chat app when one is connected, else paid Claude |
| Where in the Mac app | On the Mac by default, for every test it can play |
| Mac closed midway | The test waits and carries on by itself. It never moves to the cloud |
| Long books with the chat app | Up to 40,000 words. Above that, paid Claude, with the credits shown first |
| Competitor Battle | 10 buyers, at most 25. One at a time on each site, yours too, and one buyer fewer at once than there are sites |
| Convex | On the Professional plan (as the owner says; confirm in the dashboard before step 1 ends) |
| Release | Everything at once, for all customers |

## Approaches considered for running without Fly

1. **Convex actions (chosen).** The backend already exists and holds the tests, money and files. An action may run 30 minutes and wait cheaply for Claude.
2. **A second, smaller Fly machine.** Less new code, but still a server to pay for and wake, and the owner asked not to use Fly where it isn't needed.
3. **The customer's own browser plays the test.** No server at all, but the test dies with the tab, and the browser would have to be trusted with money.

The owner asked for a suggestion and was given the first.

## Part 1: playing without a browser

**Material.** Every new type is turned into material before the test: a list of parts in order. A part has a start and end (time or words), its text, what is heard, and up to 6 still pictures. Visitors get only the parts they have reached, never what comes later and never other visitors' answers.

**A step.** At each step a visitor gets the next part, and answers: what they think, their mood, what they like or don't, and whether they go on. Patience is still counted in code, and Claude can still leave earlier. The final questions follow as today.

| Material | Steps |
|---|---|
| Up to 1 minute | 0 to 3 s, 3 to 8 s, then every 10 s, at most 7 |
| Up to 3 minutes | 0 to 3 s, 3 to 8 s, 8 to 20 s, then about every 20 s, at most 11 |
| Up to 60 minutes | 0 to 5 s, 5 to 15 s, 15 to 30 s, then even parts: 10 steps for a 4-minute song, 15 for 20 minutes, 20 for an hour |
| Article or story | Headline and first lines, then about 400 words each, at most 24 |
| Script | Scene by scene, joined up to about 1,500 words, at most 45 |
| Novel | First page, rest of chapter 1, then a chapter each. Chapters over 4,000 words are split. After the tenth step short chapters are joined, so there are at most 45 steps |

A book may have 150,000 words. A longer one is refused with that reason before anything is charged.

**Cost.** The request starts with what is the same for everyone (the brief and the parts so far) and ends with the person and their own notes. Claude then reads the shared start from its cache at about 5% of the price. Claude can only read a cache once its first answer has begun, so one visitor starts each part and the others follow close behind. A test must show that people keep their character with this order; if they don't, the person goes first again and the cost is accepted.

**In Convex.** One action plays one test with the engine that exists today, saves after each step, and hands over to a new action after 18 minutes. It holds the 60-second lease that runners hold, so a test whose action dies is picked up again by the same rules. A visitor goes on from their last saved step. All visitors go through a part together: one first, so Claude has the shared text in its cache, then the others. Pause, resume, stop, limits and "finish now" work as today. Up to 8 visitors of a test play at once, and up to 64 for all customers together, so other scheduled jobs always have room (Professional allows 256). Both are settings. Tests above that wait in turn.

**One way to Claude.** The code that reserves credit, calls Claude and settles moves from the runner into a shared package, used by the runner and by Convex. Convex gets the same `/v1/messages` address. The website's own calls and the Mac's paid calls use it, so they no longer wake Fly. The runner keeps calling Claude directly for its own tests. Pictures go to Claude as links to climbOS's storage, since a Convex action has 64 MB of memory. Before the address moves, the largest requests of today's Mac tests and reports are measured; if they don't fit, those stay on Fly and the rest moves.

**Setting credit aside.** Today the amount set aside counts cached text at full price, which would stop a novel test long before its real cost. After a confirmed cache write, the shared part is counted at the cache price plus a margin. If a cache is missed, climbOS carries the difference beyond what was set aside. Fly is then woken only for real browsers and for report PDFs on the web.

**On the Mac.** The same step code runs in the Mac's helper, with the chat app or paid Claude answering. There is one copy of the rules. One chat plays all visitors, so they all go through part 1, then part 2, and so on, and nobody can know what comes later. The chat app gets each new part once, then each person with their own notes.

## Part 2: preparing files

This happens in the person's own browser, or in the Mac app's window, which runs the same page. A progress bar says what is happening. The original video or recording never leaves their computer.

- **Video:** stills at each step and at cuts (at most 120, longest side 960 px), plus a small copy for Gemini: 480p at 24 pictures a second up to 3 minutes, 360p at 2 a second above that. Gemini looks at up to 10 pictures a second for the short ones and 1 a second for the rest, which keeps an hour within its limit. An hour is well under 100 MB.
- **Audio:** a small copy, mono, 64 kbit/s, and measured loudness, silence and tempo.
- **Writing:** Word, PDF, EPUB, plain text, Markdown, Fountain and Final Draft files, or pasted text. Chapters and scenes are found by their headings, and the person can correct them. A scanned PDF without text is refused with that reason.
- **Library:** Mediabunny (MPL-2.0) with the browser's own decoder. If a browser can't open a format, the page says which format works, and that Safari, Chrome and Edge on a computer are best.
- **API and MCP** can't open files this way. They take pasted text, YouTube links, and files already prepared in the app. First contact is left out there.
- **Upload:** the small copy is cut into clips of at most 10 minutes and 16 MB, because one upload to climbOS's storage may take 2 minutes and Google documents only whole uploads. A Convex action passes each clip to Google by itself, and Gemini describes each clip in a call of its own.

Files are opened as data. Scripts, links and pictures from outside inside an EPUB or Word file are never run or loaded.

## Part 3: listening

Once per test and version, Gemini gets the small copy and returns, for each part: what is said (word for word), what is seen happening, music, voices and other sounds, the energy from 1 to 5, and what changed. For songs also lyrics, instruments, mood, build-up and sections.

- The answer has a fixed shape. Times must be in order and cover the whole file. If not, it is asked once more, then the test stops, nothing is charged, and climbOS carries the cost.
- Measured loudness and tempo go beside it. Where they disagree, the measured value is used.
- The copy is deleted at Google straight after. Google deletes any leftovers after 48 hours.
- A public YouTube link goes to Gemini without a file. There are no stills, so visitors get the description, title and thumbnail. New test says that a file gives a better test. Google calls this a preview feature that may change, so links have their own switch in Admin. Private and unlisted links are refused with that reason.
- The report says: "Visitors read a description of the sound. They didn't hear it." Findings about sound quality, stereo or mastering are not made.
- The model is chosen by comparing two Gemini models on 10 of the owner's own files before release.
- Its cost is booked like Claude's. Listening always takes credits, shown before the start, also when a chat app or a team's own Claude key plays the visitors. It has its own monthly limit in Admin. Customers see credits. Only the platform owner sees the service, its cost and the key field in Admin.

## Part 4: the eight types

| Type | Forms | Meets it as | Asked especially |
|---|---|---|---|
| Video | YouTube, short, other | a video among suggestions | the first seconds, where they'd skip or leave, like, share, subscribe |
| Song | with vocals, instrumental | a track in a playlist | skip, save, play again, where it fits |
| Podcast or audiobook | episode, chapter | an episode in a list | voice, pace, would they follow |
| Audio ad | jingle, voice-over, audio ad | between two songs | is the brand remembered, is it annoying |
| Story | novel, short story, children's | a book on a shelf | where they'd put it down, characters, read on, buy |
| Script | film, TV, stage | a title and one line | pace, dialogue, scenes that drag, would they watch it |
| Video script | video, podcast, ad | a title among others | the opening, what sounds unnatural aloud |
| Article | article, essay, post | a headline among others | trust, clarity, finish, share |

Audio may last 60 minutes, so an audiobook is tested by the chapter. Children's stories are read by adults who read to a child; climbOS has no child visitors. First contact is left out when there is no title.

**First contact** is one picture with their cover and title among made-up others, drawn in the person's browser during preparation in six orders, so nobody's place in it decides the result.

**Report.** Grade, a line showing how many were still there at each part, mood and energy along the same line, the moments people left and why with their words, what to fix first, who liked it most and least, and how many picked it at first contact. Up to three versions with the same people; a small gap is called too close.

## Part 5: ideas from the second list

**Competitor Battle.** A new way to test websites: yours and up to 5 competitors. Each buyer has a goal, a budget and a deadline, sees a neutral list in a different order, visits whichever they like, may go back, and chooses one or nothing. The report shows choices per business, the main reason, what each competitor did better, and what to change first. It is a new kind of run with a list of sites and one visit across them, and it has no grade. Competitors' sites always get the careful rules that competitor watches use (robots.txt, no forms); your own site gets the usual ones. A buyer takes at most 60 steps in all. A site that refuses visitors is named as not visited and isn't counted as losing. It plays on Fly or on the Mac. Buyers never buy, sign up or submit.

**Business idea and pricing.** First people are asked about their own life, before they hear the idea: do they have the problem, and how do they solve it now. Then they read the idea, say it in their own words, compare it with what they use, and name what is missing and what worries them. Then price: too cheap to trust, good value, getting expensive, too expensive. The report shows ranges with the warning that simulated people don't predict what real people pay. A pricing table can be tested alone, from text, a picture or a PDF.

**Shopping shelf.** Packaging on a shop shelf, a marketplace listing, or a local business listing, among made-up rivals or pictures of rivals the person uploads. People say what they noticed first, what they'd pick up, compare and choose, including nothing. The scene imitates no real shop, marketplace or map.

**Quick looks.** Logo, name, slogan, poster or first screen, always as text or an uploaded picture, never a web address. People get the picture once and then answer without it. After three unrelated things they are asked what they remember. For names also: how they'd say it, what it reminds them of, and bad meanings in their language. The report says this is a stand-in for five seconds, since a model has no seconds.

## Part 6: today's reports and New test

- **What stops people buying:** objections, ranked by how many had them, with their words.
- **Promise against reality:** at the first screen people say what they expect; at the end, whether it was so. Mismatches are listed with both screens.
- **Ready-made tasks:** find the price, cancel or downgrade, recover from a mistake, contact support.
- **Search in New test**, and new groups for media, writing, and ideas and names.

None of these counts toward the grade, so grades stay comparable. The engine version goes up by one.

## Part 7: the Mac app

- New test starts on "This Mac" and with the chat app, when one is connected. If none is, it shows paid Claude and its credits before the start. A test never changes from the chat app to paid Claude by itself.
- The Mac writes out speech with Apple's own recognizer, and measures tempo, key, loudness and sections with Apple's framework on macOS 27. On macOS 26, or for a language Apple doesn't have, the page's own measurements and Gemini do it.
- Gemini then only describes, which makes its answer shorter and cheaper.
- Reports are printed to PDF on the Mac.
- The chat app also does what still needs paid Claude today: suggested groups, translating reports, and "Fix and test again".
- Versions of the new types and Competitor Battle play on the Mac, one after another.
- A test waits up to 7 days for its Mac and carries on when the app opens. Today it waits a day and needs a button.
- Paid Claude calls from a test on the Mac are charged without the servers' part.
- The website never mentions any of this.

## Part 8: privacy, money and the public site

- The full text, the word-for-word transcript, Gemini's description, small copies and any stills the report doesn't use are deleted 30 days after the test, or when the person presses Delete files. The report keeps short quotes and the stills it shows. Visitors' own notes stay, so a visitor can still be asked questions. After that, testing again needs the file. When a chat app plays the test, New test says that the chat app keeps its own copy of the conversation.
- Before the first upload the person confirms they may test the work. The privacy page and the list of services name Google, before the release.
- If Gemini declines the content, or Claude does for more than half of the visitors, the test stops and says so. Credit that wasn't used is given back. A single visitor who is declined is left out, as today.
- Credits are shown before the start, from measured tests. The books must match to the unit.
- New pages: video, audio, writing, ideas and names, and Competitor Battle, plus examples made from work climbOS owns. API, MCP and their docs get the same types and stay private.

## How it is checked

- Every rule has an automatic test. None calls the real Claude, Gemini or Apple's services.
- Preparation is tried in Safari, Chrome, Edge and Firefox and on a phone, with a 60-minute file on an ordinary laptop.
- Real tests with the owner's yes to the cost first: the 10 listening comparisons, one test of each type, and a whole novel. The report on known weak and strong works must tell them apart.
- Existing types must give the same requests and grades as before, apart from the additions in part 6.

## Building order

1. The shared way to Claude, and playing in Convex. 2. Writing. 3. Preparing files, listening, video and audio. 4. Quick looks, ideas and pricing, shelf. 5. Competitor Battle. 6. Reports and New test. 7. The Mac app. 8. Public site and privacy. 9. All checks, then the release: Convex, runner, website, Mac app.

Unfinished types stay hidden until the release.

## Needed from the owner

A Google AI key on a paid plan, typed into Admin by him, before step 3 can be tried for real. His yes to the cost of real tests, to the new privacy text, and to the release.

## Left to the builder

File names and tables, the exact wording of questions, the made-up neighbors, the look of the new report parts within `docs/hillside/design.md`, and how cuts are found.
