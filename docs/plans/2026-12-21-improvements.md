# Improving climbOS: suggestions

21 December 2026. A menu to pick from. Nothing here is built yet. It comes from building phase 1, the reviews of every task, and the problems those reviews caught.

Sizes: **S** is a day or two, **M** about a week, **L** two weeks or more.

## 1. How the reports reach their findings

Today a report gets a second look: each finding is checked against the screens it names, and weak ones are set aside. That is good. These would make the findings more trustworthy.

| Idea | What it does | Size |
|---|---|---|
| **Was this useful?** | A thumbs up or down on every finding. Over time climbOS learns which kinds of finding your team acts on and which it ignores, and the report writer is told. | S |
| **Confirmed findings** | Run the same quick check twice in the background. A finding that shows up both times is marked "seen twice"; one that shows up once is marked "seen once". It costs about one extra quick check. | M |
| **Proof on every finding** | Each finding must quote what the person said and show the screen. A finding without both is moved to "unsure" automatically. Most findings already have this; it becomes a rule. | S |
| **Severity from what happened** | Severity is set by how many people hit the problem and whether it stopped them reaching their goal, not only by the writer's judgement. | S |
| **Real results feed back** | Once your team has entered real results (built in phase 1), show by test type how often readers pointed the right way, and suggest the model setting that agreed best. | M |

## 2. People (personas)

| Idea | What it does | Size |
|---|---|---|
| **Panels** | A fixed group of, say, 20 people who see every test of a project for months and remember what they saw before. Good for "did the redesign fix it?" | M |
| **Groups from your analytics** | Import the shape of your real traffic (countries, devices, new or returning) from Google Analytics or PostHog, and climbOS weights the group to match. | M |
| **Check the people act like themselves** | After a test, flag anyone whose behaviour doesn't fit their traits, such as a very patient person leaving after one screen with no reason. Those visits are marked so the report trusts them less. | S |
| **Screen-reader people** | People with a screen reader get the page's accessibility tree instead of only a picture, so problems for blind users are found the way they really happen. | M |
| **See the spread before you start** | Before a test, a small card shows the group's ages, countries, devices and skill levels, so a lopsided group is obvious. | S |
| **Tidy the built-in people** | Six of the 50 built-in people describe themselves in website terms. Rewording them changes the website prompts, so do it once, at a release, and say so in the release notes. | S |
| **"People" instead of "Visitors"** | The sidebar says Visitors, but they now read pages too, and soon newsletters and ads. | S |

## 3. The app overall

| Idea | Why | Size |
|---|---|---|
| **One check before every release** | One command that runs every test suite, the web build and the Mac helper's start-up check. The final review caught a Mac helper that would have failed on start; this would catch it every time. | S |
| **A staging copy** | A separate test backend plus a Vercel preview, so new work is tried on real infrastructure (a real PDF upload, a real Page test) before production. | S |
| **Error tracking** | Errors from the web app, test server and Mac app collected in one place (PostHog or Sentry, self-hosted or cloud), so problems are seen before you hit them. | S |
| **Faster lists** | Store each test's title in its own field instead of reading the whole test to show a list row, and slim the "how right were we" query. Matters once there are thousands of tests. | S |
| **Templates per test type** | Ready-made starting points ("Black Friday newsletter", "LinkedIn launch post") with the right group of people and settings. | S |
| **Mac app comforts** | Back and forward in the Go menu with their shortcuts, and the app remembers its window size and sidebar. | S |

## 4. New things I would add

| Idea | What it does | Size |
|---|---|---|
| **Fix and test again** | For wording problems (a subject line, a headline, a button), climbOS writes two better versions and tests them against the original with the same people, in one click. | M |
| **Design prototypes** | Test a design before it's built: upload a set of screens or a Figma prototype link, and people click through it. It reuses the Page scenes. | M |
| **Competitor watch** | A monthly test of a competitor's site, newsletter or ads, with a short note when something changes. Uses the existing schedules. | M |
| **Translated pages** | People who read in Spanish, German or Japanese test the translated version, and the report says where the translation loses them. | S |
| **Accessibility report** | A plain report of accessibility problems, grouped by the WCAG rule, for teams that must show compliance. | S |

## What I would do first

1. **One check before every release**, **a staging copy** and **error tracking**. They protect everything else, cost little, and would have caught this week's worst bug.
2. **Was this useful?** and **proof on every finding**. They make reports more trustworthy for very little work.
3. **Fix and test again**. It turns a report into a better newsletter or ad, which is the point of testing.
4. **Panels** and **design prototypes**, once the email and ad types are in.

These fit between the phases already planned and don't slow them down: the first group goes in before phase 2, and the rest alongside later phases.
