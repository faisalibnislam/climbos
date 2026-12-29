# Three more tools, two groups of test types, blanks in files, and launch safety

Asked for by the owner on 29 December 2026: "build and complete these and anything else remained". He left the details to the builder, so every choice below that he hasn't seen is marked **(builder)**. Nothing goes live, and nothing that costs money each month is added, without his yes.

## Rules for every part

- All rules in HANDOFF.md ("Rules that must not be weakened") hold. Simulated visitors and the desk tools are never mixed: no desk tool reads a visitor test, and no visitor test reads a desk tool or a business brief.
- No automated test calls the real Claude, Google, mail or Polar.
- Tests first. Text that people read is plain, short and passes the humanizer rules. The product is spelled "climbOS".
- UI: no native browser controls, corners of 12px at most, one-line subtitles, a progress bar for any wait over half a second, words never in `text-fg-3`, right at 375, 768, 1024, 1280 and 1440 px, dark and light, web and Mac shell alike. Reuse `ui/kit` and the critics' screens as the pattern.
- Everything added to the schema is optional or a new table, so the live backend's rows stay valid.
- The public website never mentions the Mac app or a chat app on the Mac.

## 1. The desk tools

Three more entries in `apps/web/src/lib/tools.ts`, each with a home, a New page, its results and a delete, like Marketing critics. They share one backend table and one server file **(builder)**, because they differ only in what is asked and drawn.

- `apps/cloud/convex/works.ts` with a table `works`: `uuid`, `team`, `tool` (`voice`, `copy`, `search`), `host?`, `title`, `ask`, `material?`, `body?`, `first?`, `status`, `hold`, `error?`, who and when. It copies the ways of `reviews.ts`: claim before answering, a hold of six minutes, `FINISH` for late writes, 60 starts an hour, limits on lengths, viewers read only, deletes with the project and the team, sharing at `/r/`, export.
- `apps/web/src/server/works.ts` runs one, in `after()`, as `critics.ts` does. Spending shows the kinds `voice`, `copy` and `search`.
- Doors `voice`, `copy` and `search` in Admin > Access, for all teams or one, open unless closed, as with critics **(builder)**.
- The business brief is read by Copy desk and Search check when the project has one, with the same switch to leave it out. Customer voice doesn't read it, so that it hears only customers.
- API and MCP: `/works` (`tool` in the body), and `start_work`, `get_work`, `list_works`. The brief's words and the pasted material are never sent to a program.

### Customer voice

Paste reviews, survey answers, support messages or call notes (up to 60,000 letters), or add a .txt or .csv file, read in the browser. Code splits them into numbered voices: rows of a CSV, else blocks between empty lines, else lines. The person sees how many there are before starting. Names, emails, phone numbers and addresses are taken out first (`scrub.ts`), and only the cleaned text is stored.

Result: what to do first; themes, each of one kind (loves, struggles, wishes, doubts, reason to buy) with a sentence, the voices it rests on and up to three quotes; words customers use themselves; what is safe to say and what isn't.

Checked in code: a quote stands exactly in the voice it names, or it is dropped; a theme without a quote is dropped; the count of a theme is the count of voices that exist, never a number Claude gave; under 3 voices a theme is called "One or two people said this". A sample under 20 says that it is small. No percentages of "customers", since a pasted pile isn't a sample.
Useful lines can be put into the project's business brief as suggestions, beside what stands there. Nothing in the brief changes by itself.

### Copy desk

A pasted text (email, ad, post, page, other; up to 20,000 letters) or a web address, what it should achieve, and a tone if wanted. It gives a list of changes: the words now, the new words, and why in one sentence. The person takes or leaves each one, sees the whole text with the taken changes, and copies it. It also offers up to five first lines or subject lines to choose from.

Checked in code: the words now stand exactly in the text, once, and no two changes overlap; every figure, price, customer's name and link in the new words is in the text or the brief; no forecast, no famous marketer. A change that fails is dropped; if all fail, it is asked again once, and if none holds then either, the result says so. Blanks such as {{first_name}} stay as they are. Which changes were taken is kept.
"Test it with visitors" opens New test with the text filled in, for the types that take pasted text. It carries over the text and nothing else.

### Search check

A web address. The runner reads that page and up to four more of the same site, politely and through the guard that every visit uses. It answers two questions: can search engines and AI assistants reach and read it, and does it answer what people ask?

Checks by code, no AI: answers with 200, https, redirects, `noindex`, robots.txt for the search and AI crawlers that matter, canonical, sitemap, title, description, one h1, language, structured data that parses and its types, words that are there without JavaScript, pictures without alt, links that lead nowhere. Each says pass, fail or not checked, with what was seen and how to fix it.
By Claude: up to eight questions a buyer would ask, and for each whether the pages answer it, with the exact words, and what to add when they don't. A quote that isn't on the page is dropped, and then the answer counts as missing.
It says plainly that nobody can promise a place in Google or an answer by an assistant. It recommends no trick that Google calls spam, and nothing whose use isn't documented.

## 2. Critics and desk tools by a chat app on the Mac

`chat-jobs.ts` replays any code that takes a `Brain`, so reviews, desk tools and brief drafts become new kinds of job. The person's chat app answers each critic's question and the chair's in turn; the same checks hold; nothing is charged, and Spending shows a $0 line. Offered only in the Mac app with a chat app connected and allowed. It never falls back to the paid way. Each take is kept as it comes. Pages are still read by the server.

## 3. Jobs and career, Everyday

From the design approved on 24 December 2026 (`2026-12-24-new-test-without-a-website-design.md`). Ideas, names, offers and packaging were built on 27 December.

| Group | Type | Played as |
|---|---|---|
| Jobs and career | Job application | an email in a recruiter's inbox |
| | CV | a document met among other CVs, with the job ad beside it when one is given |
| | Portfolio | the website, met by people who hire |
| Everyday | Important message | a message on a phone, or an email |
| | Speech | words heard once, in order |
| | Fundraiser | a page; nobody gives |
| | Invitation | an email or a card |

Each has its own questions, words, free checks, report sections and usual readers. New ready-made groups: Hiring managers and recruiters (20) and Job seekers (20), with pictures. A job post, which exists, gets Job seekers as its usual group. Reports on a CV never judge age, gender, origin, faith, family or health, and say so if the CV gives them away. Readers never answer, give or accept.
The Mac app plays the new types only once a version says that it can.

## 4. Blanks in Word files and decks

`[Name]`, `{{company}}` and the like are filled in for each reader in Word files and PowerPoint decks, for proposals, one-pagers, decks and press releases, just as in pasted text. **CVs are the exception:** the name, the employer, the town and every other blank in a CV are the applicant's, never the recruiter's, so New test asks the person to type them. The same goes, in every type, for a name that is plainly the sender's ("My name is [Name]", the name under "Kind regards"), and in an application, a message or an invitation for a blank typed by hand whose owner the words around it don't show. The text of these files is read into blocks (`office.ts`), and blanks that Word splits over several runs are joined before they are looked for. The person's own file is never changed. PDFs are pictures of pages, so their blanks are listed and not filled, and New test says so.

## 5. Launch safety and speed

1. Each test plays in a process of its own, so a crash ends only that test. The line for memory (`doors.ts`), leases and the health page stay in the parent. A test whose process dies gives its credit back as climbOS's own fault and tells the owner's error log.
2. A page from a site that isn't the team's own can't send more than a set number of bytes through `route.fetch`.
3. Ceilings per team: projects, visitor groups and people in a group, folders, unlinked uploads, briefs and works. High enough that no real team meets them, and with a sentence when one does.
4. `projects.list` stops reading up to 4,000 problems: the open count is kept on the project, written where problems change, with a backfill that is safe to run again.
5. `intake.spentIn` no longer reads whole requests.
6. New test and the report load less code at the start: parts that aren't on the first screen come when they are needed. Measured before and after.

## 6. Public page for Marketing critics

`/marketing-critics` on the public site, in the menu, the sitemap and the footer: what it does, who the eight are, a made-up example that is labelled as such, how it differs from visitor tests, what it doesn't do, the price in credits. Once the desk tools are built, each gets a section on the same page **(builder)**.

## 7. Loose ends

The quote card over "Picking a tea" at 768 to 850 px, the cut "Last tested" date and the narrow setting and schedule rows on phones; `stoppedOver` meeting "Price hard to find" and "Never saw a price"; a language and files in audit requests; empty SPF lookups; the first link after a day's ninth step.

## Left for the owner

A second test server (monthly cost), whether the grade counts intent, the license, Polar, Turnstile and the legal texts, local AI models, tests with the real Claude or Google.
