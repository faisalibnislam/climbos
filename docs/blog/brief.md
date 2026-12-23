# How to write a climbOS post

You write for busy people who own or run a website, shop, newsletter or ad account. Most aren't researchers. The post must be useful to someone who never buys climbOS.

**Read first:** `docs/blog/plan.md` (your topic's rows), `apps/web/src/site/guides.tsx` (the voice to match, and what's already said), `apps/web/src/app/(site)/how-it-works/page.tsx` and `apps/web/src/app/(site)/questions/page.tsx` (what climbOS really does). Say nothing about climbOS that those pages don't.

## Facts
- Every number, study, law or claim about another company needs a source you opened with WebFetch while writing, linked in the sentence. Open the original (the study, the regulator, the company's own help page). If you can't open it, leave the claim out. Never quote a figure from memory or from a search summary.
- Say when a source is old, small, or sells something.
- No made-up customers, quotes, results or experience. We have none to report. "In our tests" is not allowed. Invented examples are welcome when the reader can see they're invented ("say you sell tea").
- Quote other people's text rarely: at most one quotation in a post, under 15 words, with its source.
- Laws: one plain sentence, the source, and "check with a lawyer" where money or fines are involved.
- Simulated visitors find problems. They don't predict sales or sign-ups. Never suggest otherwise.

## Voice
Plain English, short words, "you". Curly quotes and apostrophes (“ ” ’). Follow the humanizer skill at `~/.agents/skills/humanizer/SKILL.md`: no "not X but Y", no one-line closers that repeat the point, no staged openings, no forced threes, no string of fragments, no bold on every line, no dashes joining clauses (use none at all), no "crucial / seamless / landscape / robust / delve / unlock / leverage". Vary how posts open and close; ten posts that all begin with a scene, or all end with "start with one page", read like a machine. Headings say what's under them, in sentence case.
- Never write: Mac app, local MCP, any AI model's name or version, WebGrade, prices of climbOS, or that people can sign up (it's invite only; say "request an invitation" if you must).
- Write "climbOS".

## Shape
- 900 to 1,400 words. Longer only if the subject needs it.
- Answer the question in the first two paragraphs.
- climbOS may appear once or twice where it truly helps, in one or two sentences, with a link. Some posts need no mention beyond the page's own ending, which the site adds.
- Link to 2 to 4 other pages where they help: site pages (`/test/websites`, `/test/emails`, `/test/ads-and-social`, `/test/documents`, `/test/listings-and-ai-answers`, `/for/online-shops`, `/for/agencies`, `/people`, `/how-it-works`, `/sample`), guides (addresses in `apps/web/src/site/pages.ts`) and other posts (`/blog/<slug>`, only slugs in the plan).
- 2 or 3 drawn blocks, each showing something the text doesn't repeat.

## File
`apps/web/content/blog/<slug>.md`:

```
---
title: exactly the plan's title
description: 100 to 155 characters, a full sentence that says what the reader gets
topic: websites | shops | emails-and-ads | research | simulated-visitors
search: the main search phrase
short: 3 to 7 words for a card, plain
next: slug-one, slug-two
---
Body in Markdown.
```

Allowed Markdown: paragraphs, `##` and `###`, `-` and `1.` lists (one level), `**bold**`, `*italic*`, `[text](address)`, tables, `> quote`. No images, no HTML, no `#` heading.

Drawn blocks (each closes with `:::` on its own line):

```
:::steps What the row of steps is about
Short name | One sentence.
:::
:::bars What the bars show, with its unit
Label | 48 | optional note
Source: [name](address)
:::
:::climb An invented example: 20 people on the way to an order
Opened the page | 20
Added to basket | 9
Paid | 4
:::
:::swap What changes
Before text | After text | Why (optional)
:::
:::check What to check
One thing to look at, as a full sentence.
:::
:::note Heading
One short paragraph.
:::
```
`bars` needs real, sourced numbers or arithmetic shown in the text. `climb` is for invented or worked examples and says so in its title.

## Before you finish
Read each post aloud in your head and fix what sounds like a machine. Check every link you added opens. Then run, from the repository's root: `node apps/web/content/check.mjs <topic>`; fix what it reports.
