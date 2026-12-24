# New test without a website

Approved by the owner on 2026-12-24 from a clickable mockup: https://claude.ai/artifact/VjxBdS4FyEugUb6eo8HsUp
Branch `newtest`, from what is live. It goes live before credits (branch `launch`), names and design together, on the owner's yes.

## Why

The owner tested a job application as a cold email. Two things went wrong:

- climbOS asked "Which website is this for?" and wouldn't start without one. A job application has none.
- All readers complained about `[Full Name]` and `[Company Name]`. Sending tools such as Apollo and Instantly fill those in, so the test said nothing about the email. And the readers were a roofer and a motel owner, not people who hire.

## Goals

1. Type of test first (Website is chosen), then only the box that type needs.
2. No test asks for a website unless it tests one.
3. Readers get what a real receiver would get: their own name, company, city and job.
4. The readers fit the type.
5. New types: Jobs and career, Ideas and names, Everyday.

Not in this change: credits, sending email, importing contact lists.

## Projects

A test belongs to a **project**: a website, or anything with a name ("Job search"). The sidebar and pages say Projects.
Today everything is grouped by `host`, about 700 lines read it, and a `projects` row exists only when something was arranged. So:

- A named project keeps a key in the same `host` field that can never be an address: `~` and 12 letters or digits, such as `~k3f9a2m7q1xz`. Its name is `projects.name`. Nothing is migrated and old reports, links and problems stay.
- `isNamed(host)` and `projectName(host, rows)` are the only ways to tell and to show them. No screen, email, export, API answer or webhook may show the key.
- What needs an address is refused or hidden for named projects: website tests, watches, sign-ins, site checks, speed history, hooks after an update, "Test all audiences" of a website.
- Outside climbOS nothing asks a named project's key for anything. The runner never opens it: typed tests are played on the scene address.
- For types that need an address of their own (a search ad's final URL, a social ad's link), that address no longer has to be on the project's website when the project is named.
- New test chooses the project by itself: the one used last for this type, else the last one, else a new "My tests". One quiet line says where the test is saved, with Change and New project. Typing a website makes that website the project.
- API and MCP: `project` (a name or id) may be sent instead of `url` for typed tests. Answers add `project: { id, name }`; `website` is null for named ones.

## Blanks

`packages/engine/src/blanks.ts`, pure and used by the runner, the web server and the browser.

- Finds `{{first_name}}`, `{{ first_name | default: "there" }}`, `{{first_name|there}}`, `{first_name}`, `*|FNAME|*`, `%FIRSTNAME%`, `[Full Name]`, `<<First Name>>`, and spintax such as `{Hi|Hello|Hey}`. Marks that climbOS puts in support tests ( `[email]`, `[phone]`, `[name]` …) are left alone, and so are dates, links and code.
- Knows by name: full, first and last name; company; job; city; country; industry. Everything else is the person's own blank.
- A reader has no company in their profile, so `companyOf(persona)` gives a made-up one that is always the same for them and fits their industry. When a test uses it, the reader is told that it is where they work. Real companies' names are never used.
- The person's own blanks get one believable line for each reader, written in one request with the team's prepare model when the test starts (charged as "Filled-in blanks"), or the text the person typed for everyone. They are kept in `setup.fills`, so a test taken over by another runner, the report and a retest show the same words.
- Filled in where a reader sees it: subject, preview text, text and HTML of emails, sequences, press releases and product emails; pasted text of pages, proposals and one-pagers; support replies. In HTML the values are escaped, and nothing is put inside a tag's address other than a plain word.
- Off with one press ("Leave them blank") for someone who wants to check that very thing.
- The report is told that blanks were filled in, never blames them, and quotes the filled text. A free check lists each blank and warns about one without a fallback, since real lists have gaps.
- New test shows every blank, what fills it, and the email as each reader gets it.

## Fitting readers

Each type has a usual group, used until the person picks another for that type: hiring managers and recruiters for job applications, CVs and portfolios; job seekers for job posts; journalists for press releases; business owners for cold emails and decks; people close to the sender for a message, speech or invitation; everyday people for the rest. "Because …" says why in one line.
New ready-made groups: Hiring managers and recruiters (20) and Job seekers (20), made from the worldwide people as `scripts` did for the others, with pictures.

## New types

| Group | Types | Played as |
|---|---|---|
| Jobs and career | Job application, CV, Portfolio | an email in a recruiter's inbox; a document skimmed among other CVs; a website |
| Ideas and names | Product idea, Name or slogan, Offer or price list, Packaging or menu | a page; names met one at a time; a page; a picture on a shelf or table |
| Everyday | Important message, Speech, Fundraiser, Invitation | a chat or email; a text heard once, in order; a page; an email or card |

Each reuses a scene that exists, with its own questions, words, report sections and checks. Rules stay: readers never submit, pay, sign up or change anything, and reports say that simulated people don't predict results. A Fundraiser is never sent, and nobody gives.

## Order of work

1. Blanks. 2. Named projects. 3. New test. 4. Fitting readers. 5. Types, a group at a time. 6. All tests, a look at every screen on web, phone and in the Mac shell, then live on the owner's yes, and merge into `launch`.
