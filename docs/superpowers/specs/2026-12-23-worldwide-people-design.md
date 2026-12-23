# Worldwide people: design

Approved by the owner on 2026-12-23 ("Yes, build it").

## Why

climbOS is used mostly by US agencies, and it should work as well for a company in Bangladesh, India or Singapore. Today 333 of the 430 built-in people live in the US and one lives in Bangladesh. The thesis of the same day also found that in 13 of 15 groups traits rise and fall together, so people differ less than they seem to.

## Goals

1. 100 ready-made people for each of 12 countries: US, Canada, UK, Australia, India, Bangladesh, Singapore, UAE, Germany, Brazil, Nigeria, Japan. In two groups of 50, because a group and a test hold 50 at most.
2. A group for any other country, written on the spot with the team's credit.
3. People follow public statistics for age, place, region, language, phone use and religion. Their ten traits are spread and not linked.
4. The 13 linked groups get new, unlinked traits. Names and backgrounds stay.
5. New details: region and kind of place, household, schooling, payment methods, internet connection, other languages, religion, and habits by topic (food, faith, money, family, public life).
6. Religion and public views reach a visitor only when what is tested is about them, and as habits. Never as a label.

## Not goals

- Predicting votes, or choosing a message for a religious or political group.
- Matching a census exactly. Shares are followed as closely as 50 people allow.
- Claims of realism. Only a comparison with real people could support them.

## What would make this a failure

- A person who acts out their religion or country instead of their traits.
- An old report, schedule or comparison that changes or breaks.
- A web page that loads a megabyte of people nobody asked for.

## Approaches

| Way | Trade-off |
|---|---|
| A. A library of ready-made people | Free and the same every time. Can't cover 200 countries. |
| B. Written on the spot for any country | Covers everywhere. Costs credit, and each group differs. |
| **C. Both (chosen)** | Ready-made for the countries most used, on the spot for the rest, from the same statistics and the same plan. |

## How it works

- `Persona` gets an optional `life`. People without one are told exactly what they are told today.
- The home line (place, household, connection, payment) is told in tests of websites, pages, prototypes, app listings, product emails and search ads.
- Before a test, the step that reads the site also says which of the five topics it is about. Habits for those topics are told, and no others.
- Religion and schooling are never told. They only shape who is written.
- A plan of rows (age, gender, place, region, language, religion, device, traits) is made by a program from the statistics. People are written to fit the rows, whether ready-made or on the spot.
- A country's group is added to the team's groups with one press and saved like any other, so tests, schedules, the assistant and the API need nothing new.
- Rebuilt people get new ids. A test is then never compared with an older one as if the same people had come.

## My calls

- Statistics: World Bank (CC BY 4.0) and Unicode CLDR for every country; census and regulator pages for the 12, with the address of each source kept in the file.
- Countries without religion figures: the writer is told to vary it as in that country, and nothing claims a share.
- Portraits: only 123 South Asian and 89 Southeast Asian ones exist, so about 200 more are made with ChatGPT.
