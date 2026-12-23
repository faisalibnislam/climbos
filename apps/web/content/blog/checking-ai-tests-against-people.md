---
title: How to check an AI user test against real people
description: Run the same tasks with an AI testing tool and with five people, then compare the two lists of problems. A method with worked numbers.
topic: simulated-visitors
search: synthetic users accuracy
short: A comparison you can run yourself
next: how-many-people-usability-test, rating-usability-problems
---
Take one page and one task. Give both to the AI tool and to five people who’ve never seen the page, and write down the problems each side runs into. Then count how many of the people’s problems the tool found, and how many of the tool’s problems turn out to be real.

Those two numbers tell you more than a published accuracy figure, because they’re about your site and your kind of visitor. The work takes a few evenings. Most of the care goes into not cheating by accident.

## Fix the rules before anyone starts

Write the task down once and use the same words for both sides: “You need a birthday present for a colleague and don’t want to spend more than $20. Find one and go as far as you would.” If the tool gets a more helpful version, you’re comparing tasks. ([How to write usability test tasks](/blog/usability-test-tasks) has more examples.)

Keep the device the same as well. Problems on a phone and on a laptop overlap less than you’d hope.

Agree on what counts as a problem. A workable rule is that somebody was stopped, went the wrong way, misunderstood something or said they’d leave. “I’m not keen on the green” doesn’t count for either side.

:::steps The order that keeps it fair
Run the tool first | Save the report without opening it.
Watch five people | Take notes on what they do, with the report still closed.
Write their list | One line for each problem, with the page it happened on.
Open the report | Write its problems in the same form, on a second sheet.
Match them | Do it with a colleague, and argue about the doubtful pairs.
:::

The sealed report is the important part. If you’ve read that the size menu is confusing, you’ll see every hesitation near the size menu and miss the one by the postcode field.

## Match the lists

Two entries match when one repair would fix both. “Couldn’t find delivery cost” and “Surprised by $6 at the end” are the same problem if the answer is a line on the product page. “Checkout is confusing” matches nothing until someone says what was confusing about it.

You’ll end up with three piles: found by both, found by people alone, and found by the tool alone. Here’s an invented result.

:::bars An invented comparison: 19 problems on a shop’s gift page
Found by both | 7
Found by people alone | 5
Found by the tool alone | 7
:::

The people found 12 problems, and the tool caught 7 of them, or 58%. That’s its catch rate. The tool listed 14 problems in all, and half of those were confirmed by people.

Don’t stop there and call the other seven false. Five people miss things too. Go through the tool’s own pile by hand and sort it: can you make it happen? Suppose four are real, such as a dead link nobody happened to press, and three are nonsense. Then 11 of the tool’s 14 findings were sound, or 79%.

## Read the pile of misses

The five problems that only people found are the most useful thing you’ll get out of this exercise. Look for what they have in common. Perhaps they all depend on knowing your trade, or on worry about money, or on something happening away from the screen, like getting up to look for a credit card.

Next time, you’ll know which kind of question to keep for people. A tool with a modest catch rate and predictable misses is easier to work with than a slightly better one whose misses follow no pattern.

## What would be a good score?

Less than 100%, because people don’t reach that with each other. A [2003 review of 11 studies](https://lists.w3.org/Archives/Public/w3c-wai-gl/2005AprJun/0292.html) found that two evaluators looking at the same system agreed on between 5% and 65% of the problems. That’s old, but a [later study](https://econpapers.repec.org/RePEc:taf:tbitxx:v:33:y:2014:i:2:p:144-162) had 19 experienced professionals watch recordings of the same five users and again found large disagreements, even about the worst problems.

A more recent comparison gives you a sense of how AI output differs. Four human inspectors and two assistants [went through the same 16 screens](https://arxiv.org/html/2510.17056) of a medical system. The assistants matched 28% and 33% of what the humans had listed. Between them they also found 55 defects the humans hadn’t. It’s one system, inspected from pictures, so take the pattern from it and leave the percentages.

If you have the time, split your people into two groups of five and compare the groups with each other first. That’s the ceiling. When two sets of humans share 60% of their problems, a tool that shares 55% with them is doing well.

:::note Small numbers wobble
With 12 problems on the list, a single disputed match moves the catch rate by eight points. Report the counts, “7 of 12”, and leave decimals out.
:::

## Compare severity separately

Give each problem a rating from both sides: did it stop someone, slow them down or merely annoy them? (Our post on [rating problems](/blog/rating-usability-problems) has a scale.) Finding 7 of 12 sounds poor until you see that the 7 include all three that stopped people from buying. It can also go the other way, with a tool that finds every small thing and walks straight past the wall.

## Things this can’t tell you

You’ve measured one tool, on one page, with one task. A result for a gift page says little about your booking form. The software behind these tools also changes, so a comparison from last spring describes last spring’s tool. Repeat it when you’re about to rely on the thing for something new.

You also haven’t tested predictions. If the tool claims that 30% of visitors will click, five people can’t confirm or refute it. Only live traffic can, and it needs [far more visitors than most sites have](/blog/too-little-traffic-to-ab-test).

This method works on climbOS as well as on anyone else’s product, and we’d be glad if you ran it. We don’t publish an accuracy figure of our own because [we haven’t yet measured one we’d stand behind](/questions). Your two sheets of paper would be a better guide to your site than our number in any case.
