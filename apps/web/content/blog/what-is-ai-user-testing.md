---
title: What is AI user testing?
description: What AI user testing means, the four kinds of tool sold under that name, what happens during a simulated visit, and which jobs it suits.
topic: simulated-visitors
search: ai user testing
short: Four kinds of tool, explained
next: what-simulated-visitors-get-wrong, can-chatgpt-review-your-website
---
AI user testing means letting software do part of the work of a usability test. In its fullest form, an AI model plays a person with a reason to visit, uses your website in a browser, and says where it got confused or gave up. You read what happened and decide what to change.

The trouble with the phrase is that it covers at least three other things too, and they answer different questions. Before you compare prices, find out which one you’re looking at.

## Four things sold under one name

| Kind of tool | What the AI does | Who the evidence comes from |
|---|---|---|
| Analysis of real sessions | Transcribes and sorts recordings of people you recruited | Real people |
| An AI interviewer | Asks real people questions and follows up on the answers | Real people |
| Synthetic respondents | Answers interview or survey questions as an invented person | A model, from memory |
| Simulated visitors | Uses the page step by step as an invented person | A model, reacting to your actual page |

The first two are ordinary research with less typing. If a tool summarizes your recordings badly, you can go back and watch them.

The third is closer to asking a well-read stranger to imagine your customer. Nielsen Norman Group [tried this against three of its own studies](https://www.nngroup.com/articles/synthetic-users/) in 2024. Real learners often hadn’t finished their online courses, while the synthetic ones said they had completed them all.

The fourth is what we make, so read the rest of this post knowing that. It has weaknesses of its own, and [we’ve listed them separately](/blog/what-simulated-visitors-get-wrong).

## What happens in one simulated visit

Say you sell tea, and you want to know if a stranger can find a present under $20. The model is told who it is, why it came and how patient it is. It gets a picture of the screen, and perhaps the text and buttons behind it. Then it does one thing, sees what changed, and does the next.

:::steps One visit to an invented tea shop
Look | A 58-year-old on a phone sees a large photo and the words “Rooted in ritual”.
Guess | She thinks it might be a spa, and scrolls to find out.
Act | She taps “Gifts”, and the menu closes without opening anything.
Try again | She taps once more, then uses the search box and types “gift”.
Leave | The results have no prices, so she says she’d look elsewhere.
:::

The finding here is the menu. You can open it on your own phone and see whether it closes. Her opinion of the photo is weaker evidence, because it depends on how well a model imagines a 58-year-old, and you can’t check that by tapping.

That distinction is worth keeping in mind whenever you read such a report. Observations about the page can be verified. Statements about feelings are prompts for a conversation with a customer.

## Which jobs it suits

Simulated visits fit work you’d otherwise skip because arranging people takes too long:

- looking over a page the day before it goes live
- checking that last month’s fix still works after this month’s redesign
- going through a long form in several states of impatience
- clearing out obvious faults before you spend money on recruiting

Researchers use it for rehearsal as well. The authors of [UXAgent](https://arxiv.org/abs/2504.09407) built simulated participants so that a researcher could try out a study before running it with people. The 16 UX researchers who reviewed the system liked the idea and had doubts about where it would lead. The paper didn’t compare the agents with human shoppers, and says so.

It doesn’t suit questions about demand. A model that says it would pay $40 has no $40. It also can’t tell you what your regulars are annoyed about, since nobody has told it. For those, talk to people, and [five of them can go a long way](/blog/how-many-people-usability-test).

## How it differs from an automated scan

A scanner loads the page and compares it with rules: is there a title, does the image have a description, how long did loading take? It gives the same answer every time and doesn’t care what your page is for.

A simulated visitor has a goal. It can notice that the delivery cost is missing, or that two buttons seem to mean the same thing, which no rule covers. In exchange it’s less consistent. Run it twice and you’ll get slightly different visits.

You want both, plus somebody who actually uses a screen reader if accessibility is the question. [What checkers can’t see](/blog/accessibility-beyond-the-checker) goes into that.

## Questions to put to any seller

Demos are always impressive, because they’re run on pages where the tool does well. Ask for a test on a page whose problems you already know, and bring these along.

:::check Before you pay for an AI testing tool
Find out whether it opens your page in a browser or only looks at a picture of it.
Ask to see the screen behind each finding, at the moment it happened.
Ask what it does at the last step of a checkout, so you don’t wake up to twelve test orders.
Look for an accuracy claim, then ask what was compared, with whom, and who did the counting.
Check that the report says plainly that the visitors were simulated.
:::

climbOS, for the record, opens a real browser, attaches a screenshot to each problem and [stops orders and sign-ups before they leave the browser](/how-it-works). It publishes no accuracy figure, because we haven’t measured one we’d stand behind.

## Reading your first report

Start with the problems that several visitors hit, and reproduce each one by hand. Expect to throw some away. A model may misread an icon, or complain about something your customers have understood for years.

Then resist the percentages. “Seven of ten visitors left” describes ten runs of one piece of software. It’s a fair reason to look at the page where they left, and a poor thing to put in a forecast.

If you’d like to see the format before deciding anything, [our example report](/sample) covers a tea shop we made up, from the grade to the fixes.
