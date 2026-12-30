# Rival study: what climbOS can learn without changing its design

UX research, 30 December 2026. Every link was read on that day.

## How to read the evidence

| Label | Meaning |
|---|---|
| **[own]** | Seen on the product's own pages |
| **[review]** | Independent review or research paper |
| **[code]** | Read in climbOS's code |
| **[judgement]** | Expert judgement, mine |

- I created no accounts, so no rival was used from the inside. Where a step couldn't be seen, it says "not visible without an account".
- G2, Capterra and some UserTesting help pages refused to open. What I say about them comes from search extracts, marked *(extract)*.
- I read climbOS's code in the `brand` worktree (commit 2b25a78c, which holds work that isn't live). I didn't run the app or watch anyone use it. File paths below are in `apps/web/src/screens` unless they say otherwise.

## Short answer

climbOS already covers most of what these rivals show in public. The gaps are small: before the start, on the way from a finding to its proof, and in what a fixer receives. My first change would be **Copy the fix**. In a report it copies a title and a recommendation, and leaves out the website, the page and the proof, though climbOS already has all three.

## Group A: rivals of climbOS as a whole

I chose seven. Two sell simulated people (Uxia, Synthetic Users) and one moved to AI agents that watch a site (Loop11). Four are well-known tools with real testers, whose reports set people's expectations (UserTesting, Maze, Lyssna, Userbrain).

Hotjar and Contentsquare are out because they need a site's real traffic. Attention Insight and Baymard judge a design, so they are in group B.

### Uxia: the closest rival

- **First result:** choose an audience, choose a method, launch. It takes prototypes, live websites and static designs, and promises AI results in 10–15 minutes ([home](https://www.uxia.app/)) [own]. The screens in between and the wait are not visible without an account.
- **Result:** heatmaps, task success, think-aloud sessions, transcripts and one report for AI and human testers ([home](https://www.uxia.app/)) [own]. A reviewer got ranked themes and findings in a report that could be shared ([The Good](https://thegood.com/insights/ai-research-tools/)) [review].
- **Acting on it:** chat with the results, and a connection to Claude, ChatGPT and Codex ([home](https://www.uxia.app/)) [own].
- **Price:** one free test with 3 testers; after that, a plan by demo with no public price ([pricing](https://www.uxia.app/pricing)) [own].
- **Praise and complaints:** its top finding matched a study with real people, but it took placeholder pictures for real content and a menu for a page ([The Good](https://thegood.com/insights/ai-research-tools/)) [review].

### Synthetic Users

- **First result:** describe the audience, plan the study, run interviews, read the report ([home](https://www.syntheticusers.com/)) [own]. Its guide for developers says larger audiences take longer ([first study](https://docs.syntheticusers.com/guides/first-study)) [own]. The wait in the app is not visible without an account.
- **Result:** a summary, themes, quotes and recommendations, with follow-up questions and transcripts ([home](https://www.syntheticusers.com/)) [own]. Reports can be saved as PDF ([first study](https://docs.syntheticusers.com/guides/first-study)) [own].
- **Price:** from $12,500 a year ([pricing](https://www.syntheticusers.com/pricing)) [own].
- **Praise and complaints:** it matched real people on the major issues, but its report repeated the same three or four findings. The reviewer said it couldn't test live addresses in early 2026 ([The Good](https://thegood.com/insights/ai-research-tools/)) [review]; the pricing page now mentions live websites. Nielsen Norman Group found its answers much less varied than people's ([NN/g, October 2026](https://www.nngroup.com/articles/synthetic-users-vs-human-respondents/)) [review].

### Loop11

- **First result:** choose an agent, give it tasks, read the report ([guide](https://www.loop11.com/?p=23287)) [own].
- **Result:** the monitoring product shows each step as pass or fail with its duration, compares it with an earlier run, and runs again before it raises an alarm. Alerts go to Slack and email ([home](https://loop11.com/)) [own].
- **Acting on it:** send a doubtful change to 5 real people for $199, with video within 24 hours ([pricing](https://www.loop11.com/pricing/)) [own].
- **Price:** monitoring from $99 a month, testing from $179 a month billed yearly ([pricing](https://www.loop11.com/pricing/)) [own].
- **Limits:** in its own comparison of March 2025, agents finished 0–25% of tasks on most of one prototype, against 62–95% for people ([study](https://www.loop11.com/ai-vs-human-usability-testing-a-comparative-analysis-using-loop11/)) [own].

### UserTesting

- **First result:** a free trial test gives a video of a real person, typically in under an hour ([plans](https://www.usertesting.com/plans)) [own]. The test builder is not visible without an account.
- **Result:** each AI insight leads to the moment in the video that supports it ([AI Insight Summary](https://usertesting.com/blog/ai-insight-summary), 2023) [own].
- **Sharing:** links, clips and highlight reels *(extract of its [help pages](https://help.usertesting.com/hc/en-us/sections/12573200981021-Analyze-Your-Results-with-UserTesting))* [own].
- **Price:** by quote ([plans](https://www.usertesting.com/plans)) [own].
- **Praise and complaints:** praised for quick feedback; criticized for its price and a crowded dashboard *(extract, [Capterra](https://www.capterra.com/p/173755/UserTesting/))* [review].

### Maze

- **First result:** pick a template, preview its questions, copy it and change it ([templates](https://help.maze.co/hc/en-us/articles/1500007704581)) [own].
- **Result:** an automatic report with a score from 0 to 100 and screens sorted into "Screens to rework", "Screens to check" and "Great screens" ([reports](https://help.maze.co/hc/en-us/articles/360052722693)) [own].
- **Sharing:** a public link that needs no account and always shows the latest results, plus comments and a presentation view. Its help pages disagree on which plans get the PDF ([sharing](https://help.maze.co/hc/en-us/articles/9668945030675), [reports](https://help.maze.co/hc/en-us/articles/360052722693)) [own].
- **Price:** free for 1 study a month, then by quote ([pricing](https://maze.co/pricing/)) [own].
- **Complaint:** the AI's follow-up questions felt shallow ([The Good](https://thegood.com/insights/ai-research-tools/)) [review].

### Lyssna

- **Result:** heatmaps, click clusters and time per task. People can edit or rate an AI summary before it is added ([results](https://www.lyssna.com/blog/analyzing-test-results-in-lyssna/)) [own]. Since December 2026, themes for website recordings link to each recording ([changelog](https://www.lyssna.com/changelog/)) [own].
- **First result and wait:** not visible without an account.
- **Price:** free with 15 responses of your own; Growth is listed at $166 a month ([pricing](https://www.lyssna.com/pricing/)) [own].
- **Praise and complaints:** easy to use; costs are hard to predict and the panel is uneven *(extract, [G2](https://www.g2.com/products/lyssna/reviews))* [review].

### Userbrain

- **First result:** start from a template and choose its testers or your own ([home](https://www.userbrain.com/en/)) [own]. The wait is not visible without an account.
- **Result:** a report by task, where every single result, note and AI insight opens the right moment in the video ([reports](https://help.userbrain.com/doc/how-userbrain-s-reporting-feature-works)) [own].
- **Sharing:** a link can start at a chosen second, or show only a clip ([sharing](https://help.userbrain.com/doc/how-can-i-share-the-feedback-with-my-team)) [own].
- **Price:** from $49 a month with 3 testers ([pricing](https://www.userbrain.com/en/pricing)) [own].
- **Praise and complaints:** quick to set up; people want better ways to organize reports *(extract, [G2](https://www.g2.com/products/userbrain/reviews))* [review].

## Group B: tools that critique a design

| Tool | Way to a first result | Result and link to the picture | Acting on it | Price | What reviewers say |
|---|---|---|---|---|---|
| **Baymard UX-Ray** | Type an address, press Scan Site. You can close the tab and get an email ([help](https://ask.baymard.com/help-center/ux-ray)) [own] | A list of insights, each with its guideline, fix and examples ([help](https://ask.baymard.com/help-center/ux-ray)) [own]. Grouped by page type with thumbnails ([The Good](https://thegood.com/insights/ai-research-tools/)) [review] | Compare with up to 4 more sites ([help](https://ask.baymard.com/help-center/ux-ray)) [own]. Export and sharing: not described | No figures on its [pricing page](https://baymard.com/pricing) [own]; $399 a month for the middle plan according to [The Good](https://thegood.com/insights/ai-research-tools/) [review] | Clear and well founded, but one site got 342 insights with no order by business effect or effort ([The Good](https://thegood.com/insights/ai-research-tools/)) [review] |
| **UX Pilot** | Add a screenshot or Figma frame, choose a kind of review, run it ([audit](https://uxpilot.ai/ai-ux-audit)) [own] | Issues from critical to minor with a fix; heatmap beside the design ([audit](https://uxpilot.ai/ai-ux-audit)) [own]. Pins on the picture: not described | On Figma designs, select issues, fix them with AI, review again ([audit](https://uxpilot.ai/ai-ux-audit)) [own] | Free plan, then $14 or $22 a month ([Dupple](https://dupple.com/reviews/ux-pilot)) [review] | Catches technical faults; the heatmap doesn't replace real people ([Dupple](https://dupple.com/reviews/ux-pilot)) [review] |
| **Figma's AI design review** | Select a frame or flow and say what to look at ([page](https://www.figma.com/solutions/ai-design-review-assistant/)) [own] | Areas to refine; how they attach to the frame isn't described | Change it by hand, then ask again ([page](https://www.figma.com/solutions/ai-design-review-assistant/)) [own] | Not stated on that page | No independent review found |
| **Attention Insight** | Give it a design; the steps are not visible without an account | Predicted heatmap, a clarity score and the share of attention for areas you mark ([features](https://attentioninsight.com/features)) [own] | PDF or slides, comparison of versions ([features](https://attentioninsight.com/features)) [own] | From €29 a month ([pricing](https://attentioninsight.com/pricing/)) [own] | Easy and quick; one reviewer wanted better recommendations ([Trustpilot](https://ca.trustpilot.com/review/www.attentioninsight.com)) [review] |
| **CritiqueCrew** (research, not on sale) | Select a frame, give goals, brand words and audience, press once ([paper](https://arxiv.org/html/2602.01796v1)) [review] | An ordered list; choosing an issue zooms to its part of the design [review] | Preview a change, apply or undo it, ask one of the roles [review] | None | See below |

Two papers matter more to the Design council than any product page:

- **CritiqueCrew** is the nearest thing to a council: UX, product and engineering roles with a coordinator. Among 24 designers, the version with several roles led to more issues found than one "expert" did (11.08 against 9.92 on average). The authors warn that the coordinator may explain part of that ([paper](https://arxiv.org/html/2602.01796v1)) [review].
- **A GPT-4 critique plugin** was rated on 51 screens: 52% of its suggestions were accurate, 19% partly and 29% not. After designers had made changes, only 39% of new suggestions were accurate ([Duan and others, 2024](https://arxiv.org/html/2403.13139v1)) [review]. The model is old, so take the pattern and not the exact figures.

## The same jobs, side by side

| Job | What the rivals show | climbOS today [code] |
|---|---|---|
| **First result** | One address and Scan (UX-Ray); audience, method, launch (Uxia); templates (Maze, Userbrain) | One address is enough. From an empty Home it takes Next, Next, Next, Start test. An estimate and a spending limit are shown first |
| **Knowing the wait** | Uxia says 10–15 minutes; UserTesting typically under an hour; UX-Ray emails you | The live page says you can close it and whether an email comes. The start form gives no duration for a usual website test |
| **Reading a result** | Ranked insights, scores, heatmaps | Verdict, grade, counts, three fixes, where people stopped |
| **Reaching the proof** | Every insight opens a moment in the video (UserTesting, Userbrain) | Every finding shows who said what and the screen with the click marked. A critic's point only links to a picture in a new tab |
| **Acting on it** | Fix with AI (UX Pilot); chat apps (Uxia, Lyssna) | Copy the fix for everyone. The full prompt and tracker tasks only where Admin allows them |
| **Rejecting a point** | Dismiss it, and the next review hears of it (the 2024 plugin) | Critics' points have "Not for us". A visitor finding can only be open or fixed |
| **Coming back** | Scans of one address are grouped (UX-Ray); alarm after a second run (Loop11) | Home lists what needs you; problems are followed between tests; one problem can be retested |
| **Sharing** | Link from a chosen second, or a clip (Userbrain); live public link (Maze) | Link with chosen parts, password, last day and downloads (the last three aren't live). No button for a link to one problem |

Keep three things I saw nowhere else in this form: a second check of every finding, retesting one problem with the people who hit it, and stating the limits on the result itself [judgement].

## Improvements that leave the design as it is

They are ranked by expected benefit against effort [judgement]. "Expected" means exactly that: none has been measured.

### 1. Let "Copy the fix" carry what a fixer needs

- **Job and place:** acting on a result. `report-summary.tsx:83`, `report-problems.tsx:55`, and Home's `problem-item.tsx:36`.
- **Seen in climbOS:** both report buttons copy only the title and recommendation. Home adds the website. None gives the page, severity, reach, proof or a link [code]. The engine already writes a full version (`fixTask` and `fixPrompt` in `packages/engine/src/fix.ts`), used behind a switch that is off at first (`after.tsx:111`) [code].
- **Others:** UX Pilot goes from selected issues straight to a fix ([audit](https://uxpilot.ai/ai-ux-audit)) [own]. Designers in the 2024 study asked for more specific guidance ([paper](https://arxiv.org/html/2403.13139v1)) [review].
- **Smallest change:** same button, richer text: website, page, severity, "3 of 10 simulated visitors", one quote and a link to the problem.
- **Benefit:** a developer or an AI tool can find the fault without coming back to ask.
- **Could get worse:** the text is longer to paste into a chat, and the link only opens for the team. Say so in the text.
- **Check:** give five findings to a developer or coding tool in the old and new form, and count how many places they find unaided.

### 2. Say how long a test takes, before and during it

- **Job and place:** first result. The Cost card in step 3, `new-test.tsx:436`; the phases in `live.tsx:135`.
- **Seen in climbOS:** a critics' review has a row "How long it takes" (`critics-new.tsx:142`), and so does a competitor battle (`new-test-battle.tsx:117`). A usual website test has none. While it runs, minutes left appear only after the first visitor is done and vanish before the report is written. The public site says 10 to 40 minutes, but the MCP server tells chat apps 5 to 20 (`app/api/mcp/route.ts:56`) [code].
- **Others:** Uxia states 10–15 minutes ([home](https://www.uxia.app/)) [own]. UX-Ray says you can close the tab and wait for an email ([help](https://ask.baymard.com/help-center/ux-ray)) [own].
- **Smallest change:** the same Row in the Cost card, with a range from climbOS's own finished tests of that size, and one range everywhere.
- **Benefit:** people know whether to wait or leave.
- **Could get worse:** a wrong estimate costs trust. Use a range, and none for kinds with too few tests.
- **Check:** compare the stated range with real durations. Most tests should fall inside it.

### 3. Show the picture beside a critic's point

- **Job and place:** reading a result. `critics-points.tsx:78`.
- **Seen in climbOS:** a point about a screen has a small text link that opens the whole picture in a new tab. The pictures stand together at the end of the page (`critics-review.tsx:142`). Findings from visitor tests show their screen right there (`Happened` in `report-problems.tsx`) [code].
- **Others:** CritiqueCrew zooms to the part a point is about ([paper](https://arxiv.org/html/2602.01796v1)) [review]. The 2024 plugin draws a box around it ([paper](https://arxiv.org/html/2403.13139v1)) [review].
- **Smallest change:** the picture at the size visitor findings use, still opening in full when pressed. No marks yet, because critics don't store a position.
- **Benefit:** a reader can judge the point without losing their place.
- **Could get worse:** a longer page. Show each screen once per critic.
- **Check:** ask five people which part of the page a point is about, before and after, and note errors and time.

### 4. Let people say that a finding is wrong

- **Job and place:** acting on a result. `Follow` in `problems.tsx:64` and `convex/problems.ts`.
- **Seen in climbOS:** a followed problem is open, fixed or joined to another. A thumb down is stored as a vote and doesn't change that. So a finding the team disagrees with stays on Home and in the open count, unless somebody falsely marks it fixed. Critics' points already have "Not for us" (`critics-points.tsx`) [code].
- **Others:** the 2024 plugin has a dismiss button and tells the next review ([paper](https://arxiv.org/html/2403.13139v1)) [review].
- **Smallest change:** the same "Not for us" button and optional note beside "Mark as fixed", with Undo. It leaves the open count and doesn't touch the grade.
- **Benefit:** the list keeps only what the team means to do.
- **Could get worse:** people could dismiss real problems. Keep dismissed ones in a filter, and say so when a later test finds one again.
- **Effort:** the largest of these, since the backend, the counts and the API all need a new state.
- **Check:** see how many open problems have a thumb down today. If almost none do, wait.

### 5. Add a link to one problem

- **Job and place:** sharing. The tools row in `report-problems.tsx`.
- **Seen in climbOS:** each problem already has its own address after the `#`, and the CSV export includes it, but no button copies it. In shared reports each finding also has an anchor (`packages/engine/src/report.ts:107`) [code].
- **Others:** Userbrain links to a chosen second or a clip ([sharing](https://help.userbrain.com/doc/how-can-i-share-the-feedback-with-my-team)) [own].
- **Smallest change:** a Copy link button beside the comment button. If the report is shared and shows its findings, offer the public address too.
- **Benefit:** "look at this one" takes one press.
- **Could get worse:** someone could send a team link to a client who can't open it. Name the two links differently.
- **Check:** open both kinds signed in and signed out, with a password, and with findings hidden.

### 6. Make the way to the proof visible in "Fix these first"

- **Job and place:** reading a result. `report-summary.tsx:79`.
- **Seen in climbOS:** a fix's title leads to its proof, but it looks like plain text until the pointer is over it. On a phone there is no pointer. The visible link says "All 12 problems" once there are more than three [code].
- **Others:** UserTesting and Userbrain lead from each insight to its moment ([UserTesting](https://usertesting.com/blog/ai-insight-summary), [Userbrain](https://help.userbrain.com/doc/how-userbrain-s-reporting-feature-works)) [own].
- **Smallest change:** a "See the proof" text link in the line with severity and reach, in the existing link style.
- **Benefit:** people check a claim before they act on it.
- **Could get worse:** one more thing in a tidy row. Keep it lighter than Copy the fix.
- **Check:** ask five people to show who hit the first problem, on a phone, and count who finds it unaided.

### 7. Offer the example report before the first test

- **Job and place:** first result. `FirstHill` in `home.tsx:75`.
- **Seen in climbOS:** an empty Home asks for an address. The example report at `/sample` is on the public site and in the sign-in form's request path, but isn't offered here [code].
- **Others:** Uxia and UserTesting show newcomers a real result through a free test ([Uxia](https://www.uxia.app/pricing), [UserTesting](https://www.usertesting.com/plans)) [own]. What their empty accounts show is not visible without an account.
- **Smallest change:** "See an example report" beside "Not a website?", in the same style.
- **Benefit:** people see what they will get before they spend credits.
- **Could get worse:** some will read and never start. Open it in a new tab.
- **Check:** compare how many new teams start a first test in the month before and after.

## Bigger decisions for the owner

- **A free first look.** Uxia, UX Pilot, Maze and UserTesting offer something free. The owner decided against free credit on 24 December; improvement 7 is the mild alternative.
- **Who gets "Send the fix".** Its ready prompt for Claude Code or Cursor is off until Admin allows it. The council's "Fix it with AI" will meet the same rule, so settle both together.
- **Real people as a second step.** Loop11 sells five for $199, and Uxia mixes both kinds. climbOS lists questions for real people but offers no way to ask them.
- **Alarms for one flow.** Loop11 watches single steps and runs again before an alarm. climbOS watches the grade. This would be a new feature.

## Only hypotheses

- Three steps may be more than a returning person needs. The owner chose them on purpose, so first count how often people change anything in step 2.
- Small pictures in "Fix these first" might help people recognize a problem, or push the third fix off the screen.
- Seeing findings that failed the second check ("Check with people") may make people trust the report more.

## What the Design council should learn

1. **Tie each point to a place.** Choosing a point should highlight its spot, and choosing the spot should open the point. When a member can't name a place, say so and draw no mark.
2. **Lead with a short agenda.** A few ranked points, then the rest. 342 unranked insights is the warning.
3. **Show disagreement and leave the decision to the person.** CritiqueCrew does this, and climbOS's critics already do.
4. **Ask for the goal and audience.** The business brief already holds much of it.
5. **Give exact fixes.** Name the element, the current value and the new value when it can be measured.
6. **Say a repeated fault once** and list where it occurs. Testers of the 2024 plugin complained about repeats.
7. **Let people dismiss a point,** and tell the next review.
8. **In a second review, check the old points first.** The 2024 study found later suggestions less accurate, so don't hunt for new faults to fill the page.
9. **Look at the whole flow.** One tester asked the 2024 plugin for this, and CritiqueCrew handles only single frames.

## What it should avoid

- **An accuracy figure without a test behind it.** Baymard claims at least 95%, against expert ratings of the same guidelines ([help](https://ask.baymard.com/help-center/ux-ray)) [own]. climbOS has no such measurement for the council.
- **Heatmaps that look measured.** They are predictions.
- **Members who seem real.** They will have names, faces and careers, so say they are invented wherever they speak, including links and PDFs. NN/g asks for the source to be always clear ([article, 2024](https://www.nngroup.com/articles/synthetic-users/)) [review].
- **Counting votes as proof.** Ten members played by one model aren't ten independent opinions [judgement].
- **Misreading unfinished designs.** Uxia took placeholders for content. Ask whether the picture is a draft, and let members say "I can't tell".
- **Changes applied without a preview.** The CritiqueCrew authors warn that one press can spread a wrong suggestion.
- **Rules applied too literally,** such as a label for every familiar icon, which testers of the 2024 plugin disliked.

## What I couldn't verify

- Any rival's screens after sign-in, including how most of them show the wait.
- Uxia's help pages, which showed no text without the app, and its paid prices.
- UX-Ray's exports, sharing and current prices, and how Figma's review marks a frame.
- Current G2 and Capterra pages in full, so I give no ratings from them.
- How often climbOS's users meet the seven points above. That needs usage figures or five short sessions with real users.
