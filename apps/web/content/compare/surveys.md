---
title: Simulated visitors or surveys
description: A survey tells you what real customers think and say. A simulated visit shows where a page trips people up. How to pick, and how to pair them.
topic: compare
search: website survey alternatives
short: What people say against what happens on the page
next: questions-after-a-usability-test, bias-in-ai-personas
---
“Was anything confusing on our website today?” Most people close that box. The few who answer often say “no”, or tell you about a parcel. If what you want is a list of places where the page goes wrong, simulated visitors will serve you better than that question, because they have to use the page and you can see where they stopped.

For anything about your customers themselves, send the survey. Why they came, what else they considered, whether they’re happy, what they’d like next: only they know. Simulated people will happily answer those questions as well, and you should ignore what they say.

| | Simulated visitors | Survey |
|---|---|---|
| Who answers | An AI model playing people you choose | Real customers or visitors, the ones willing to reply |
| Based on | Using the page, step by step | Memory and opinion |
| Good questions | Can people find the price? Is the form clear? | Why did you come? What nearly stopped you? |
| Counts mean something | No, a model plays them all | Yes, if enough of the right people reply |
| Time to a result | Usually 10 to 40 minutes | Days, and longer with a small list |
| Asks your customers for | Nothing | A few minutes, and some goodwill |
| Main trap | Agreeable answers that sound like research | Leading questions, and only the keenest replying |

## What people say and what they do

People aren’t lying when they fill in a survey. They’ve forgotten the details, they’re being nice, or they’ve made up a sensible reason for something they did without thinking. Jakob Nielsen made this case in 2001 under the title [“First Rule of Usability? Don’t Listen to Users”](https://www.nngroup.com/articles/first-rule-of-usability-dont-listen-to-users/): watch what people do, and be wary of what they say they do or would do. It’s an old article and a blunt one, and the advice has aged well.

He does make an exception for asking visitors why they came. You can’t see that by watching, and they know the answer.

So a customer who writes “checkout was fine” may have tried the discount code three times. By the evening it was fine. Someone looking over their shoulder would have written down something else.

A simulated visit sits on the watching side. In climbOS, visitors go through the page in a real browser, and [each step is kept with its screenshot](/how-it-works). They answer a few questions afterwards about what they understood and what nearly made them leave, using only what they saw. When an answer interests you, go back to the step it came from.

## Don’t use simulated people as survey respondents

It’s tempting. You could put your twelve questions to 500 invented customers and have a chart by lunch.

The trouble shows when you compare groups. A [study using two large social surveys](https://arxiv.org/abs/2607.26348) found that AI answers inflated the differences between segments two to fourfold, and would have pointed a team to the wrong segment in about half of the US cases. If you picked your audience from a chart like that, you could pick the wrong one with great confidence.

climbOS runs visits, and it asks its questions about the visit. Please don’t add up those answers and present them as customer opinion. “Seven of ten found the page trustworthy” was said by one model seven times.

## Your questions can bend the answers too

Real people have their own way of misleading you, and you’re usually the cause. Pew Research Center has a good example in its [guide to writing questions](https://www.pewresearch.org/writing-survey-questions/). In a 2008 poll about what mattered most in the election, some people chose from a list read aloud, and others answered in their own words.

:::bars People who named the economy as the top issue in 2008, in percent
Chose from a list of five | 58
Answered in their own words | 35
Source: [Pew Research Center](https://www.pewresearch.org/writing-survey-questions/)
:::

In the second group, 43% said something that wasn’t on the list at all. Imagine you’d asked your customers to tick “price”, “delivery” or “range”. Someone who left because they couldn’t tell if the boots were waterproof would have to tick one of those.

:::swap Three survey questions, repaired
How easy was our new checkout? | What, if anything, slowed you down when you paid? | The first one assumes it was easy
Would you use a loyalty program? | When did you last use a shop’s loyalty card? | Asks about something that happened
Did you like the website? | What were you trying to do today, and did you manage it? | You can act on the answer
:::

## When a survey does the job without climbOS

Send a survey, and skip the simulation, if your page works well enough and your open questions are about the people. A bakery deciding between Saturday delivery and a second pickup point has nothing to test on a screen. Neither does a software company that wants to know why customers cancel.

It’s also the right choice when you need numbers about your own customers for a decision, as long as you ask enough of them and think about who didn’t reply. People who love you and people who are furious answer surveys. The middle is busy.

If you have fewer than about thirty customers, forget both and phone them. (Thirty is our rough guess at where phoning gets tedious.)

## How they help each other

:::steps Two weeks with a survey and a simulated test
Ask | Put one question on the page after purchase: “What nearly stopped you?”
Sort | Mark the replies that are about something on the screen.
Look | Give simulated visitors a task that leads through those spots.
Fix | Change what you can confirm with your own eyes.
Ask again | Keep the same question running, and see if that reply gets rarer.
:::

It works in the other direction as well. Say several simulated visitors hesitate at “Membership” in your menu because they expect to be charged. You can’t tell if customers read it that way. One question will tell you: “What would you expect to find under Membership?” Leave the box empty and let them type.

Many replies will have nothing to do with your website, and those are often the ones to read twice. No visitor, simulated or otherwise, will learn from your checkout page that the courier leaves parcels in the rain.
