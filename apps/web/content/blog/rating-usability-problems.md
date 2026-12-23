---
title: How to rate usability problems
description: Rate usability problems so the right ones get fixed first. A simple 0 to 4 scale, how frequency and impact combine, and fair ways to settle a tie.
topic: research
search: usability severity rating
short: A fair way to order the fixes
next: usability-reports-people-act-on, heuristic-evaluation-or-usability-test, how-many-people-usability-test
---
You’ve watched a few people use your site and you have a list of 23 problems. You can fix five this month. A severity rating is how you choose the five without the loudest person in the room choosing for you.

For each problem ask how many people meet it, how badly it hurts when they do, and whether it hurts again the next time. Give it a number from 0 to 4. Have two other people do the same without seeing yours, and take the average. For 23 problems that’s perhaps half an hour each.

## The scale

Jakob Nielsen published [this one in 1994](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/), and it has aged well. In plain words:

| Rating | Meaning | An example from a shop |
| --- | --- | --- |
| 0 | We don’t think this is a problem | One person would prefer a darker green |
| 1 | Cosmetic; fix it if there’s time | Two icons are different sizes |
| 2 | Minor; low priority | The filter forgets your choice when you go back |
| 3 | Major; fix it soon | People can’t tell which size is sold out until they try to buy it |
| 4 | Must be fixed before you release | On a phone, the keyboard covers the Pay button |

If five steps feel like too many, use three. The US Department of Homeland Security’s [lesson on reporting](https://www.dhs.gov/cx/cx-learning/usability-testing/reporting-on-usability-testing) uses critical, serious and minor, where critical means that people can’t complete the task. A short scale that everyone reads the same way beats a finer one that they argue over.

## What goes into the number

Nielsen names three ingredients: how often the problem occurs, how hard it is to get past, and whether people keep running into it once they know about it. The third is easy to skip. A strange icon on a page people visit once and a strange icon in a tool they open every morning are different problems, even if they’re the same icon.

Rate the two main ones first, frequency and impact, and keep them apart as long as you can. They pull in different directions, and squashing them together too early hides the interesting cases:

- **Many people, small harm.** Everybody hesitates at the word “Dispatch” and then works it out. Usually a 2, and often a five-minute fix.
- **Few people, great harm.** One tester in six typed a space after their email address and was locked out. The count says ignore it. The harm says 3 at least.
- **Many people, great harm.** Rare after launch, because somebody would have shouted. If you find one, stop rating and go and fix it.

Be careful with frequency when you’ve only watched a handful of people. “One of five” could be one in fifty or one in two among your visitors. Use the count to break a tie, and let impact lead.

:::note What the rating leaves out
Effort isn’t part of severity. If you let “but that’s hard to fix” into the number, a bad problem turns into a mild one and nobody remembers why. Rate first, estimate the work in a second column, and look at both together when you plan.
:::

## Why one opinion isn’t enough

People who do this for a living disagree with each other a great deal. In [a study from 1998](https://mortenhertzum.dk/publ/HFES1998.pdf), four evaluators each went through the same four recorded test sessions and noted the problems they saw. Between them they found 93.

:::bars Who found the 93 problems, in percent
Only one of the four evaluators | 46
Two or three of them | 34
All four | 20
Source: [Jacobsen, Hertzum and John, 1998](https://mortenhertzum.dk/publ/HFES1998.pdf)
:::

Each then picked the ten most severe. No problem made it onto all four lists. It’s a small, old study with one piece of software, but anyone who has sat in a prioritizing meeting will recognize the result.

Nielsen’s remedy is to average the ratings of three people, which he calls satisfactory for many practical purposes, and to treat a single person’s ratings as too unreliable to trust. The important word is independently. If you rate aloud around a table, the second person anchors on the first and you’ve collected one opinion three times.

Your three don’t have to be specialists. Someone who answers customer emails will know things about persistence that a designer doesn’t.

## A worked example

Here’s an invented list from a shop, rated by three people.

| Problem | Ratings | Average |
| --- | --- | --- |
| Delivery cost appears only on the payment page | 3, 4, 3 | 3.3 |
| A form error clears everything you typed | 3, 2, 4 | 3.0 |
| The discount box looks required | 3, 3, 3 | 3.0 |
| “Collections” in the menu means nothing to people | 2, 3, 2 | 2.3 |
| Photo captions are pale grey | 1, 1, 2 | 1.3 |

Before you sort by average, look for spread. The form error got a 2 and a 4 from people looking at the same evidence, so they’re picturing different things. Ask them. Perhaps one saw it on a two-field form and the other on the address page. After that conversation the number often moves by itself, and it moves for a reason you can write down.

## Settling a tie

The form error and the discount box both sit at 3.0. Go through these in order, and stop at the first one that separates them:

1. **Which one ends the visit?** A person who has to retype an address may leave. A person puzzled by the discount box mostly carries on.
2. **Which comes earlier?** A problem on the first page is met by everyone. One on the last page is met by whoever is left.
3. **Which can people get past without help?** If they need to write to you, it costs both of you.
4. **Which is quicker to fix?** Effort is allowed in now, because the severity is settled.

By the first test, the form error wins.

There’s a case for ignoring the order once in a while. If four problems rated 2 are all on the same page, repairing them together may do more than one 3 somewhere else, and you only have to open that page once.

## Keep the ratings honest

Write the evidence next to the number: who hit it, on which page, and what they said. A 3 with a screenshot survives a meeting and a 3 without one gets negotiated. The [report guide](/blog/usability-reports-people-act-on) shows how to lay that out so it gets read.

Rate again after the repair, using the same words for the same numbers. If the discount box was a 3 and people still hesitate for a second, it might now be a 1, and you can leave it there with a clear conscience.

Ratings say what to fix first among the problems you know of. They don’t say how much more you’ll sell once it’s done, and it’s wise not to let anyone read them that way. If you’d like to see an ordered list with its evidence attached, there’s one in our [example report](/sample), about a tea shop that doesn’t exist.
