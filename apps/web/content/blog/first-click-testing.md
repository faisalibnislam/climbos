---
title: First click testing: how to run one in an hour
description: Run a first click test in an hour with a screenshot, ten people and a pen. How to write the tasks, count the clicks and decide what to change.
topic: websites
search: first click testing
short: One screenshot, ten people, one click
next: website-navigation-testing, dead-clicks, usability-test-tasks
---
A first click test shows someone a picture of a page, gives them something to do, and asks where they’d click first. You note the spot and how long they took. Then the task is over, even if they’d have ended up on the wrong page.

It answers one narrow question: does this page send people the right way? Ten people and one screenshot are enough to find a page that plainly doesn’t, and you can fit the whole thing between lunch and your next meeting.

## Get the picture ready

Take a screenshot of one page at the size people really see it. If most of your visitors are on phones, that means a phone screenshot, first screen only. Print it, or put it full screen on a tablet.

A sketch works too. Because nothing has to function, you can test a page that hasn’t been built, which is the best time to find out that nobody notices the button.

Before you show it to anyone, mark the right answers on your own copy. Some tasks have two. “Find out if we deliver on Saturday” might be fairly answered by Delivery or by Help, and it’s better to decide that now than after you’ve seen where people clicked.

## Write three tasks

Take them from what visitors come for. Your inbox is a good source, since every question people email you is something they couldn’t find.

Give a reason and a goal, and keep the words on your buttons out of it. A task that contains the label is a matching game: people scan for the word and find it, and you learn that they can read.

:::swap Tasks that give the answer away, and better ones
Find our Delivery page | It’s Tuesday and you need this by Saturday. Will it come in time? | The person has to work out which label covers it
Click on Gift sets | Your aunt loves tea. You have $30 to spend on her. | “Gift” never appears, so the menu has to do the work
Book a demo | You’d like to see this working before you talk to your boss. | Shows whether “demo” is the word they look for
:::

Three tasks is a comfortable number. By the fifth, people have learned the page and are clicking from memory.

## Run it

You need people who don’t know the site. They needn’t be your exact customers for a page that anyone might use, but if you sell dental equipment, ask dentists.

:::steps One person, about four minutes
Read the task | Say it aloud with the picture still hidden, then ask them to repeat it in their own words.
Show the page | Turn the picture over and start counting seconds.
Take one click | They point, and you mark the spot with the number of the task.
Ask one thing | “What did you expect to happen there?” is enough, and you write the answer down word for word.
:::

If they ask whether they got it right, say you’ll tell them at the end. A smile after the first task changes how they do the second.

Change the order of the tasks from person to person. The first task always gets the freshest eyes, so if everyone starts with the same one it’ll look easier or harder than it is.

You can also run this online with a tool that records the clicks and draws a map of them. That gets you more people for less effort, and you lose the reasons, because nobody is there to ask.

## Read the marks

Lay the ten sheets side by side. Here’s an invented result for the Saturday delivery question on a tea shop’s home page:

| Where they clicked | People | What they expected |
|---|---|---|
| Delivery, in the footer | 4 | “The days you deliver” |
| Help | 2 | “Some sort of list of questions” |
| The product photo | 3 | “It’ll say on the page for the tea” |
| Search | 1 | “I’d just type Saturday” |

Six people landed on an answer you’d accept. The three on the product photo are more interesting. They agree with each other, and their reasoning is sensible, so the cheap fix is to put the delivery days on the product page and leave the menu alone.

That’s the general rule for reading wrong clicks. When they pile up in one place, people share an expectation, and you can often meet it where it is. When they scatter, no part of the page looked like the answer, and the wording needs work.

Time tells you something as well. Someone who finds the right spot after twenty seconds of hunting has technically passed. A real visitor might have gone.

## How much ten people can prove

Less than the percentage suggests. If seven of ten click correctly, the true share among all your visitors could plausibly be anywhere from about 40% to 90% (that’s the 95% range by a common method, the adjusted Wald interval). So “70% found it” is a poor thing to put in a presentation.

Ten people are plenty for spotting a page that fails badly, and for hearing why. If you need to say that version B beats version A, you need a lot more. For studies that aim at numbers, Nielsen Norman Group says to test [at least 20 people](https://www.nngroup.com/articles/how-many-test-users/), and more for a tight estimate. If you do compare two versions, show each person only one of them.

## What this test can’t see

The task stops at the click. You won’t learn whether the next page was any good, whether the button worked, or whether the form behind it was a misery. Nielsen Norman Group’s [comparison of navigation tests](https://www.nngroup.com/articles/navigation-ia-tests/) puts it neatly: a click test looks at the interface, a tree test looks at the categories behind it, and a usability test covers both and tells you why.

People also click more bravely on paper. There’s no loading time and no fear of being signed up for something. If your doubt is about trust, watch someone use the live page instead.

:::check Before the first person sits down
The screenshot is the size and shape of the device most visitors use.
Every accepted answer is marked on your own copy.
None of the tasks contains a word from the page’s buttons or menu.
Somebody who hasn’t seen the tasks has read them and understood each one.
:::

## What to do on the same afternoon

Change the one thing the pile of wrong clicks points to, take a new screenshot, and ask three fresh people. If the pile has gone, ship it. If it has only moved, you may have a menu problem that no single page can solve, and [testing your navigation](/blog/website-navigation-testing) is the next job.

To see whole journeys, [simulated visitors on the live site](/test/websites) go on past the first click, and the report shows what each one tried and what they thought they’d find.
