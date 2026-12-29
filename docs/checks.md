# What a website test checks, and what it doesn't

Measured without Claude. The code is in `packages/engine/src/audit.ts` (graded), `extra.ts` and `craft.ts` (shown, not graded), collected by `apps/runner/src/{audit,extra,craft}.ts`. When something slips through a test, plant it in `apps/runner/test/craft.test.ts`, see it missed, then add the check. Every check also needs a look-alike done on purpose in the second test of that file, so it doesn't cry wolf.

A new check is never graded: a site that stayed the same keeps its grade. The ones in `FAULTS` are shown under Problems and told to the report's writer.

| Part | Checked |
|---|---|
| Speed | first content, loading, server answer, page weight, largest content, layout shift, Google's figures from real visitors, size of pictures, pictures loaded too early, packed files, files kept for the next visit, files that hold up the page, files from other addresses, fonts |
| Pictures and layout | pictures that don't load, blurry, stretched, text on text, text cut off, tablet and small laptop widths, bars and boxes that cover the page, tab icon |
| Text | filler and unfilled blanks, broken letters, common misspellings, footer year, line length and spacing |
| Accessibility | contrast, contrast over pictures, contrast in dark mode, text size, picture descriptions, names, labels, language, heading order, axe rules, keyboard, 400% zoom, vague links, sound that starts by itself, captions, less motion |
| Links and errors | broken links, script errors, links that do nothing, links to a part of the page, test sites, email and phone links, social links, missing files, the page for a wrong address |
| Phone | viewport, fits the screen, tap targets, fields that make an iPhone zoom |
| Forms | phone keyboard, filling in by itself, mistyped email, needed fields, pasting |
| Search | titles, descriptions, main heading, noindex, sharing title and picture, text without scripts, robots.txt, sitemap, structured data, canonical address, other ways to type the address |
| Privacy and security | cookies before and after a choice, privacy page, HTTPS, secure files, server settings, how forms send, certificate |

Emails: also text size, picture descriptions, vague, empty and test links, email and phone links, layout faults, filler and misspellings. Everything else with words: filler and misspellings.

## Not checked

- **Chrome, Edge and Firefox.** The runner has Safari's engine only.
- **A slow phone or a slow connection**, other than Google's figures for busy sites.
- **What happens after a form is sent, or after paying.** Nothing is ever sent, bought or signed up for.
- **Whether an email's links open.** Opening one could unsubscribe someone or count as a click.
- **Full spelling and grammar.** Only about 100 common misspellings and doubled words. Copy desk reads the wording.
- **Security holes.** Looking for them on a live site is a penetration test and needs its owner's consent.
- **Pages past the ones a test opens**, five unless it asks for more. Dark mode, less motion, widths, text over pictures and links that do nothing: the home page only.
