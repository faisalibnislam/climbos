# Company profile test set

Labelled set of 48 real company websites for the AI company-profile quality gate. Each `<slug>/` has `pages.json` (the recorded pages) and `truth.json` (the hand-checked profile: industry, languages, what they sell and to whom, business model, locations, markets, certifications, with an evidence quote per field). `index.json` lists the slugs in a fixed order; even and odd positions form two 24-company halves that each cover 13 industries and 8 site languages (use one for tuning, one held out).

How it was recorded
- The companies come from `../companies/` (recorded earlier). Their home/about/team pages are referenced in place (`"recorded": "existing"`, path `../../companies/<slug>/pages/...`), not copied.
- On 2026-12-01, up to 3 more same-site pages per company were recorded (`"recorded": "2026-12-01"`, saved gzipped in `<slug>/pages/NN-<kind>.html.gz`). They were picked from the home page's links by link text or path (services, products, solutions, industries, customers/cases, locations, contact, certifications, also in the site's language), with a final manual pick to drop blog posts, legal pages and duplicates.
- Fetch rules: User-Agent `ClimbosBot/1.0 (+https://climbos.app/bot)`; robots.txt read first and obeyed for that agent (falling back to `*`). A 4xx robots.txt counted as "no restrictions" per RFC 9309; unreadable robots meant nothing extra was recorded. At least 2 s between requests to one site, 10 s timeout, at most 3 redirects, same host only (www and apex count as the same), HTML only, 1.5 MB max. Pages that redirected off-site were dropped. So were client-rendered shells with no content (manufactum-de).
- Pages: 124 existing plus 120 new, 244 in total. One company has no extra pages.

Coverage (own industry): professional_services 8, it_services 5, manufacturing 5, software 4, healthcare 4, construction 3, retail 3, hospitality 3, logistics 3, finance 3, nonprofit 3, education 2, energy 1, real_estate 1.
Main site language: en 27, de 6, es 4, fr 3, it 2, and one each for da, nl, no, sv, pt, ja. Many sites offer more languages; see `lang`.

Labels were written by reading the text of every recorded page (tags stripped, nav and footer used only when a fact appeared nowhere else). Labels are literal: a field is empty when the pages don't say. Every evidence quote was checked to appear verbatim in the page text. Ambiguous calls are explained in each file's `notes`.
