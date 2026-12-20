# A better audit: the plan

Written 20 December 2026. The owner approved stages 1 to 5 the same day and left out stage 6, real people. They are built, but not yet measured with the real Claude: the figures in stage 2 need an API key and up to $100 of credit. The text below is the plan as written; "What was built" at the end says where the result differs.

The engine that came from WebGrade gives good reports, so this plan adds to it. The visitors' instructions, the patience counter, the safety stops and the grade stay as they are. Anything that could change a result has to prove itself on a test bench first, next to today's engine.

## The short version

1. **Draw what we already record.** Every step stores where the visitor clicked, how they felt and whether anything happened. The report shows little of it. Click maps, scroll reach and a path to the goal cost no credit to add.
2. **Check the findings.** The analyst writes findings from text records. Nothing confirms that the cited step shows the problem.
3. **Measure the engine.** We have no figure for how many real problems it finds. A set of small websites with planted faults gives us one, and tells us whether later changes help.
4. **Spread the people out more.** In the built-in fifty, older people are nearly always worse with technology. Real groups aren't that tidy.

Start with stages 1 and 2 below. Together I'd expect them to improve the report most, and they carry little risk.

## What stays exactly as it is

- **Patience is counted in code.** Prompted models carry on long after people would leave. [1]
- **Behaviour comes first. Gender and income are never in a visitor's prompt.** Prompting by demographics flattens groups into types. [2]
- **"Don't be kind, don't hunt for faults."** Nielsen Norman Group found synthetic users too favourable. [3]
- **A real browser, real screenshots and recorded steps.** What visitors did outranks what they said.
- **Numbers are counted in code.** Claude judges text and never supplies a total.
- **One-person problems stay in the report**, marked as one person.
- **The final-button stop.** Visitors never buy, send or sign up.
- **The fifty people and their order**, so old and new tests can be compared.
- **How the grade is worked out.** New checks appear without a grade at first. Adding them to the Accessibility mark would move every customer's grade and break "Since the last test".

## Where the gaps are

| Gap | What happens today |
|---|---|
| No map of the page | Click points are stored, and shown one step at a time |
| No scroll reach | The engine reads the scroll position at every step, then throws it away |
| No path to the goal | Task success is whatever the visitor says it was |
| Findings aren't checked against their evidence | We check that the cited step exists, not that it shows the problem |
| Small score changes look like news | Two runs on an unchanged site differ, and we don't say by how much |
| Few accessibility checks | Six of our own, where the axe-core list has about 60 rules |
| Forms are barely tested | Visitors are stopped before sending, so they rarely see an error message |
| Only our own speed figure | Google publishes real visitors' speed for busier sites |
| Nothing on cookie banners, AI crawlers or search basics | Not looked at |
| People are too predictable | See "The people" below |
| No measured accuracy | A test on the real Claude hasn't been run yet |

## Stage 0: save the data now

About a day. No change to any result.

Each step gets three more numbers: scroll position, page height and window height. Each test stores the engine version, a fingerprint of the prompts and every model it used. Reach maps and fair comparisons need this, and tests run before it can never have them.

## Stage 1: use what we already record

About two to three weeks. No extra credit per test, apart from the finding check.

### Click, reach and friction maps

One picture of each page, for laptop and phone separately. On it: where visitors clicked, which clicks did nothing, which final buttons they reached, and how far down each of them got ("7 of 10 got this far"). A second view marks where they were confused or annoyed. Each dot opens that visitor's step.

Microsoft Clarity offers the same views for real traffic. [4] [5] We should draw separate dots and counts, never a red and yellow blur. A blur made from ten visitors looks like thousands. The label reads: "Where 10 simulated visitors clicked. Not real traffic."

Tests run before stage 0 can show clicks on the first screen only. Their later scroll positions were never saved.

### The path to the goal

For task tests: landed, found the right page, reached the form, pressed the last button. It shows who dropped out where, in their words. The owner can name the page or text that counts as success, and the report puts "said they did it" beside "got there". It also says whether the first click led the right way. In one often-quoted study, 87% of people succeeded after a correct first click and 46% after a wrong one. [6]

It shows people, never a rate. In one study GPT-4 finished 100% of tasks where people finished 88%. [7]

### Findings checked against their evidence

After the report is written, each finding goes back to Claude with the screenshots it cites and one question: does this show the problem? Supported findings stay. Unsupported ones move to "Check with people" and aren't deleted. Expect 4% to 9% more credit per test.

The need is real: experts judged about 60% of one tool's AI findings valid. [8] I found no study showing that a second check fixes this, so the bench in stage 2 decides whether it stays.

### Why a problem ranks where it does

Under each finding: how many visitors hit it, whether they left, whether it came back, and whether it sat on the way to a main feature. Those are Nielsen's three factors, frequency, impact and persistence, and code can count them. [9] A confidence line follows, such as "seen by 1 visitor" or "seen by 4 and confirmed by a measurement".

### Words and trust

Visitors already name confusing words and say why they did or didn't trust a site. The report hardly uses either. Add a table of confusing words by page, and a list of trust signals found or not found on the pages we checked: contact details, company name, prices, returns and dated reviews.

## Stage 2: the test bench

About two weeks, plus roughly $100 to $300 of Claude for the first full baseline. The owner approves that first.

Build six to eight small websites. Each has a clean version and versions with one to four planted faults: a dead button, a hidden price, a vague label, a misleading menu, an unlabelled field, a slow page. Run today's engine five times on each. That gives four numbers:

- the share of planted faults it finds
- false alarms on clean versions
- how much the grade moves between identical runs
- the cost

In a comparable study, 32 simulated visitors surfaced 9 of 17 planted problems, and a report from 10 real people had 11. Each found some the other missed. [10]

**The rule from then on:** a change to the engine ships only if it finds at least as many faults with no more false alarms. A third of the websites stay hidden, so nobody tunes to them. Planted faults are easier than real ones, so the score describes the bench and shouldn't appear in marketing.

The bench also settles two smaller things:

- **Honest comparisons.** A score change inside the normal spread is labelled "within normal variation". For an important decision the owner can run the test twice and see which findings came back. GPT-4o agreed with itself only moderately over three runs of one website. [11]
- **How many visitors are enough.** Plot new faults found at 3, 5, 10, 20 and 30 visitors, and base our advice on that.

## Stage 3: more measured checks

About three to four weeks. No extra credit per test, and all ungraded at first.

| Check | What it adds | How we word it |
|---|---|---|
| Accessibility rules | axe-core on each page, plus a keyboard walk: visible focus, traps, hidden focus, zoom to 400% | "Automated checks find some barriers, not all." Never "compliant" |
| Forms | Fields, labels, phone keyboards, and whether a wrong email gets a useful message before sending | "Errors after sending were not tested" |
| Real visitors' speed | Google's public Chrome figures beside our own load | Two columns. "Not enough public data" when absent |
| Cookie banner | What is set before a choice and after "Reject", and whether Reject is as easy to find as Accept | Observations. Never "breaks GDPR" |
| Can machines read it? | Text without JavaScript, robots rules for search and AI crawlers, sitemap, structured data | Blocking AI crawlers may be deliberate, so it isn't a fault |
| Security headers | Four or five, in plain words | Information, not a security audit |

Deque says automated rules catch 57% of accessibility problems by volume. That is the maker's own figure. [12] Baymard found 31% of shops give no error message until a form is sent. [13] Google's speed service is free and covers 28 days, but it means sending the tested address to Google, so we would say so and skip private addresses. [14]

Before bundling axe-core, check its licence terms.

## Stage 4: the people

About two weeks. No extra credit per test.

I measured the built-in fifty:

- Age and technology skill correlate at −0.87, where −1 is a perfect match. Nobody of 60 or over scores above 58 for skill, and nobody under 30 scores below 62.
- Distrust and risk-taking correlate at −0.91, so they are nearly one trait.
- No one scores above 75 for patience, attention, risk or tolerance of frustration. The strongest wording for each is never used.

When climbOS writes visitors for a customer, it tells Claude not to tie traits to age. Our own set does exactly that.

**What to do:**

1. Keep "Everyday people" as it is. Add **Everyday people 2**: looser links between traits, the missing extremes, and a good spread in the first 3, 5, 10 and 20.
2. Spread the numbers in code for sets that Claude writes as well. Models drift back to types, and more people don't fix it. [15]
3. Show the spread on the Visitors page, so a customer can see whom they are testing with.
4. Don't write longer life stories. More model-written detail increased the skew in one study. [16]

**How we'd know:** on the bench, more different first clicks, paths and reasons to leave, and no fewer faults found. Then change only a name, a country or an age and confirm that behaviour stays the same.

**Optional conditions, marked experimental and kept out of the grade:** a slow connection first, then larger text, a returning visitor and an interruption. I found no research that validates the last two.

## Stage 5: fixes over time

About two weeks. A small amount of credit.

Each problem gets a lasting identity and a history: open, marked fixed, not seen in the retest, seen again. "Retest this" sends the same visitors to the same page. climbOS says "fixed" only when a measured check changed or the owner marked it. Otherwise it says "not seen this time".

This fits the scheduled tests, "Send the fix" and client folders built in December 2026.

## Stage 6: compare with real people

Two to three months alongside the rest. Recruiting costs money: 5 to 8 websites with 8 to 10 people each.

Give real people the same tasks and record which problems both groups found, which only people found and which only climbOS found. Set the target before starting, and publish the result even if it is weak. A 2026 review of simulated users found no study reporting how well their findings agree with human tests of the same interface. [17] Our figure would be worth having.

Use it to tune patience in a separate engine version. On Amazon, AI visitors took about 6 actions per session and people about 16. [18]

## What I'd leave out

- **Attention or eye-tracking heat maps.** Our visitors have no eyes, and their timing is the model's thinking time. Nielsen Norman Group advises 39 real people for a stable one. [19] A prediction model could come later, on its own tab and never in the grade, if customers ask.
- **Rage clicks and time on page.** The data can't support them.
- **Predicted sales, and "which design wins".** In a study of 78 first-click tasks, GPT-4.1 matched people's first choice about half the time, and its authors advise against using it for opinions on designs. [20]
- **A WCAG or GDPR badge.** Automated checks can't establish either.
- **A role-played blind visitor.** A leading model succeeded 42% of the time with a screen reader, where blind people reached about 85%. [21] A failure would often be the model's. Our keyboard and low-vision visitors carry some of the same risk, so a measured cause should back any serious finding that rests on them alone.
- **Standard survey scores such as SUS.** Synthetic ones tend to run high. [22]
- **An llms.txt check.** Google says Search doesn't use it. [23]
- **Hundreds of visitors sold as certainty.** They share one model's blind spots.

## Order, effort and credit

| Stage | Effort | Extra credit per test | Can it change results? |
|---|---|---|---|
| 0 Save the data | 1 day | None | No |
| 1 Maps, path, checked findings | 2–3 weeks | 0–9% | Only which findings are listed |
| 2 Test bench | 2 weeks | None for customers | No |
| 3 Measured checks | 3–4 weeks | None | Adds ungraded checks |
| 4 People | 2 weeks | None | New set only |
| 5 Fixes over time | 2 weeks | Small | No |
| 6 Real people | 2–3 months, alongside | None | Later, as a new version |

Effort and credit are estimates for one developer.

## Decisions for the owner

1. Build stages 0 and 1 next? I recommend it.
2. Approve $100 to $300 of Claude for the first baseline on the bench.
3. A budget for real people in stage 6, or leave it until there are customers.

## What was built

| Stage | Where | Left open |
|---|---|---|
| 1 Maps, path, checked findings | `insight.ts` in `packages/engine/src` | |
| 2 Test bench | `apps/runner/bench`: eight practice sites with known faults | The baseline, and the size of chance differences (`NOISE` in `figures.ts` is a placeholder of 5 points) |
| 3 Measured checks | `extra.ts` in `packages/engine/src` and in `apps/runner/src` | They stay ungraded. Field data from Chrome needs a Google key (`CRUX_KEY`) |
| 4 People | `spread.ts`: a second set of fifty with evenly spread traits, and the trial conditions | Whether the new set finds more is for the bench to say. The old fifty stay the default |
| 5 Fixes over time | The Problems page, retests and the API | |
| 6 Real people | Not built, by the owner's choice | |

## Sources and how far to trust them

Pages marked "read" were opened through a tool that summarises, and long papers only in part. Check a figure against the paper before publishing it. Pages marked "search" were seen only in search results.

1. Agents on a shopping site, read: https://arxiv.org/html/2503.20749v8
2. Demographic prompting, read: https://arxiv.org/html/2402.01908v3
3. Synthetic users, read: https://www.nngroup.com/articles/synthetic-users/
4. Clarity click maps, read: https://learn.microsoft.com/en-us/clarity/heatmaps/click-maps
5. Clarity scroll maps, read: https://learn.microsoft.com/en-us/clarity/heatmaps/scroll-maps
6. First-click testing, read, secondary source: https://www.lyssna.com/guides/first-click-testing-guide
7. Task completion, read: https://arxiv.org/html/2512.03568
8. Expert review of AI findings, read: https://arxiv.org/html/2411.00634v3
9. Severity ratings, read: https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/
10. UXCascade, read: https://arxiv.org/html/2601.15777
11. Repeat runs, abstract read: https://arxiv.org/abs/2512.04262
12. Deque coverage report, read: https://www.deque.com/automated-accessibility-coverage-report/ and the rules: https://github.com/dequelabs/axe-core/blob/develop/doc/rule-descriptions.md
13. Baymard on form errors, read: https://baymard.com/blog/inline-form-validation
14. Chrome UX Report API, read: https://developer.chrome.com/docs/crux/api
15. Persona traits, read: https://arxiv.org/html/2604.24698
16. Model-written persona text, read: https://arxiv.org/html/2503.16527
17. Review of simulated users, partly read: https://arxiv.org/html/2611.30674
18. Amazon sessions, read: https://arxiv.org/html/2504.09723v4
19. How many test users, read: https://www.nngroup.com/articles/how-many-test-users/
20. First-click study, read: https://arxiv.org/html/2605.18311 and https://arxiv.org/html/2605.18302
21. Assistive technology, read: https://arxiv.org/html/2602.09310
22. Synthetic SUS scores, search: https://measuringu.com/how-well-do-synthetic-users-predict-sus-scores/
23. Google on AI features in Search, read: https://developers.google.com/search/docs/fundamentals/ai-optimization-guide

Most of these studies used older models, so Opus 5.5 may do better or worse. I didn't check what UserTesting, Maze, Contentsquare or Hotjar offer today. I found no primary research on thumb reach, ADHD, dyslexia or five-second tests, so the plan doesn't lean on them.
