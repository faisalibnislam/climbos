---
title: Heuristic evaluation or usability test?
description: An expert review is quick and finds many faults. A usability test shows which ones stop people. When each is the better choice, and how to run both.
topic: research
search: heuristic evaluation vs usability testing
short: Expert review or watching people?
next: rating-usability-problems, how-many-people-usability-test, think-aloud-testing
---
Run a usability test if you can only do one. Choose a heuristic evaluation when you have a day and no participants, when the design is still a sketch, or when you suspect the site is so full of plain faults that you’d be wasting people’s time by inviting them.

The longer answer is that they find different things, and the best order is to do the quick one first.

## What each one is

In a **heuristic evaluation**, a few people who know about interfaces go through your site with a list of principles and note where it breaks them. No customers are involved. The usual list is [Nielsen’s ten heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) from 1994, with entries such as showing people what’s going on, using their words, letting them undo things and preventing errors.

In a **usability test**, people like your customers try to do something on the site while you watch. Nobody checks a list. You see where they stop.

A reviewer can say, “This form doesn’t explain what went wrong.” A tester shows you somebody typing the same phone number four times, getting slower each time, and then closing the tab.

## What happened when both were tried on the same product

In 1991, researchers at Hewlett-Packard had four groups examine [the same unreleased software with four different methods](https://www.miramontes.com/writing/uievaluation/). Four specialists did a heuristic evaluation. A tester ran a usability test with six people. (The other two methods were written guidelines and a step-by-step walkthrough.) Every problem was then rated for severity.

| | Heuristic evaluation | Usability test |
| --- | --- | --- |
| Problems found, without duplicates | 105 | 31 |
| In the most severe third | 28 | 18 |
| In the least severe third | 52 | 2 |
| Hours of analysis | 20 | 199 |

You can read this table two ways and both are right. The specialists found more of everything, serious problems included, in a tenth of the time. And over half of what the usability test found was serious, against about a quarter for the specialists, so there was much less to dig through.

:::bars Share of each method’s findings that were in the most severe third, in percent
Usability test | 58 | 18 of 31
Heuristic evaluation | 27 | 28 of 105
Source: [Jeffries and others, 1991](https://www.miramontes.com/writing/uievaluation/)
:::

Don’t lean on the exact figures. It was one product, decades ago, tested by specialists who were given two weeks. The specialists also needed about 15 hours to learn the software, which the table leaves out. The pattern is still useful: reviews give you a long list with many small things in it, tests give you a short list that matters.

## When a review is the better choice

- **There’s nothing to use yet.** You can review a drawing. It’s hard to ask a customer to buy something from one.
- **You need an answer by Thursday.** Nielsen Norman Group suggests keeping each person’s review to [one or two hours](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/).
- **You want consistency checked.** Testers rarely mention that a button is called Save on one page and Update on another. A reviewer will.
- **The site has never been looked at.** Clear away the dead links and unlabeled fields before you spend anyone’s goodwill on them.

Get more than one reviewer. Nielsen found that a single evaluator catches [about 35% of the problems](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/theory-heuristic-evaluations/), and recommended three to five working separately. One person going through a list twice is still one pair of eyes.

## When a test is the better choice

- **You’re arguing about it.** Two informed opinions can go on for weeks. Three people failing at the same step end the discussion.
- **Your customers know things you don’t.** If you sell to nurses or beekeepers, a design specialist can’t guess which of your words are wrong.
- **The faults are gone and people still leave.** A page can follow every principle and answer a question that no one is asking.
- **You need to know how much a problem matters.** Reviewers overrate things that offend their training. A test shows which of them people step over without noticing.

A broken principle also isn’t automatically a problem. Nielsen Norman Group says as much in its guide: the right choice depends on the context. A long page of dense text breaks someone’s rule about simplicity, and is exactly what a person comparing pension plans wants.

## Doing both in a week

:::steps One small site, five working days
Monday | Three people review the same two tasks alone, an hour each, with the ten heuristics beside them.
Tuesday | Merge the lists, and repair whatever is plainly broken and quick.
Wednesday | Turn what’s left into questions, such as “Will people understand Collections?”
Thursday | Watch five people try tasks that pass through those spots.
Friday | Rate everything together and choose what to fix.
:::

Wednesday is the step people skip. A review produces a list of suspicions, and suspicions make excellent tasks. If two of your reviewers disagreed about whether the menu makes sense, write a task that can only be finished through the menu.

Keep the reviewers’ list out of the room on Thursday. If you watch while expecting trouble at the menu, you’ll lean forward when they reach it, and they’ll notice.

On Friday, mark each problem with where it came from: review, test, or both. Those found by both go to the top. Those that only the reviewers saw and all five people sailed past can move down, though a barrier for someone using a screen reader shouldn’t, unless one of your five used one. [How to rate usability problems](/blog/rating-usability-problems) helps with the rest.

## A review you can do yourself

You don’t need to be a specialist to catch the obvious ones. Take one task on your own site and go through it slowly on a phone.

:::check Six questions from the ten heuristics, in plain words
After every tap, can you tell that something happened?
Would your customers use the same words as this page?
If you change your mind, is there an obvious way back?
Does the same thing have the same name everywhere?
Is a mistake prevented, or at least explained in a sentence you’d say aloud?
Do you ever have to remember something from an earlier page?
:::

Your blind spot is that you know where everything is. So do that review, then let someone else have a go, with [a task that doesn’t name the button](/blog/usability-test-tasks).

## And simulated visitors?

They sit somewhere between the two. Like a reviewer, they’re quick and good at finding what’s visibly wrong. Like a tester, they have a goal, a limited amount of patience and [no list of principles in hand](/how-it-works). They aren’t your customers, though, so use them where you’d use a review: early, often, and [before the real people come](/guides/simulated-users-or-real-people).
