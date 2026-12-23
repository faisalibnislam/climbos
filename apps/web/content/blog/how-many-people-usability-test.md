---
title: How many people does a usability test need?
description: Five people are enough to find the common problems on a website. See the sum behind that rule, when it stops being true, and what to do instead.
topic: research
search: how many users usability test
short: The five-user rule, worked out
next: usability-test-tasks, too-little-traffic-to-ab-test, rating-usability-problems
---
Five, if you want to find out what’s wrong with a website and the people you invite are fairly alike. Test with five, fix what they ran into, then test with five more.

You need more than that if you want a number you can quote (“70% can find the returns page”), if you have two or three quite different kinds of customer, or if you’re hunting for a problem that only a few people meet. Those cases are further down, with the arithmetic, because the five-person rule gets repeated far more often than it gets explained.

## Where the number comes from

Jakob Nielsen made the case in [an article from 2000](https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/), using a model he had worked out with Thomas Landauer. The model says that the share of problems you find with a number of people is:

1 − (1 − L)ⁿ

Here n is the number of people, and L is the share of all the problems that one person runs into on average. Across the projects they studied, L came to 31%.

The idea underneath is simple. The first person shows you about a third of what’s wrong. The second trips over some of the same things and a few new ones. By the fifth, most of what you see is a repeat.

:::bars Share of problems found when one person meets 31% of them
1 person | 31
2 people | 52
3 people | 67
5 people | 84 | often rounded to 85
10 people | 98
Source: [the formula in Nielsen’s article](https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/)
:::

So the sixth to tenth person together add about as much as the third did alone. Nielsen’s advice was to spend a budget for fifteen people on three rounds of five, with repairs in between. The second round checks whether your repairs worked, and finds things that the first set of problems was hiding.

## What the 31% hides

That figure is an average over projects from more than 25 years ago, and yours may be lower. A large site where everyone does something different gives each visitor less chance of meeting any one problem. Put 10% into the formula in place of 31% and five people find 41% of the problems. You’d need about eighteen to reach 85%.

You can’t know your own L before you start. You can watch for signs of it, though. If person five is still showing you problems that nobody else had, you haven’t seen most of them yet, so carry on. If person four and person five told you nothing new, stop early and start fixing.

It also helps to turn the question round. Forget “all problems” and take one. Suppose the discount box on your checkout confuses one visitor in ten. What’s the chance that at least one of your five meets it?

| The problem affects | Chance that five people show it to you |
| --- | --- |
| 1 in 2 people | 97% |
| 1 in 3 people | 87% |
| 1 in 5 people | 67% |
| 1 in 10 people | 41% |
| 1 in 20 people | 23% |

Five people are very good at showing you what trips up half your visitors. For something that catches one in twenty, you’ll probably miss it, and your support inbox is a better place to look. That’s an acceptable trade when you begin, since the common problems cost you the most.

## When five is the wrong number

**You have different kinds of customer.** A site for landlords and tenants has two sets of tasks and two ways of getting lost. Nielsen suggests three or four people from each group when there are two, and three from each when there are more.

**You want to measure something.** Finding problems and measuring them are separate jobs. For studies that produce figures such as time or success rate, Nielsen Norman Group recommends [at least 20 people](https://www.nngroup.com/articles/how-many-test-users/), and even then the result is loose. With twenty, it puts the [margin of error at about 19% of the average, either way](https://www.nngroup.com/articles/quantitative-studies-how-many-users/).

**The mistake would be serious.** If a wrong tap sends money to a stranger or books the wrong operation, a problem that one person in fifty has is worth finding. Test more people, and add expert checks as well.

**You’re sorting content into groups.** Asking people to arrange topics into a menu is a different kind of study. The same Nielsen Norman Group article puts that at 15 or more per group.

The British government’s service manual, written for teams that do this every month, says a round of interviews or usability tests typically has [4 to 8 participants](https://www.gov.uk/service-manual/user-research/find-user-research-participants). That’s a sensible range to plan with. Invite six, expect one to cancel.

## Don’t turn five people into a percentage

Say four of your five testers finished the order. It’s tempting to write “80% success rate” in the summary. Work out the range that result is consistent with (a 95% interval, by the Wilson method) and you get anything from 38% to 96%. Write “four of five” and leave the percent sign out.

The same goes for comparing. If four people managed with the old page and five with the new one, you have learned nothing about which page is better. What you can compare is what happened: did the thing that stopped people last time stop anybody this time?

:::swap How to write down what five people did
80% of users can check out | Four of five finished; one couldn’t find the delivery options | Five people can’t give you a rate
Users prefer the new page | Nobody asked what the plan includes this time | Describes what changed
Only one person had this problem | One person had this problem, and it ended the visit | The count alone makes it sound minor
:::

## Who the five are matters more than the count

Eight colleagues will teach you less than three strangers who have your customer’s problem. Colleagues know the vocabulary, forgive the odd corners and want you to do well. Look for people who recently bought something like what you sell, and include someone who uses large text, a screen reader or a second language, because they’ll meet obstacles the others glide past.

If finding people is what keeps stopping you, send [simulated visitors](/test/websites) through first and repair the obvious faults, so that your five real people spend their time on harder things. Don’t count the simulated ones towards your five. One model plays all of them, so ten who agree are weaker evidence than ten people would be. [Simulated users or real people?](/guides/simulated-users-or-real-people) goes through which questions suit which.

## A plan for a first month

:::steps Two rounds of five in four weeks
Week 1 | Write three tasks and invite six people like your customers.
Week 2 | Run the sessions over two days and list what stopped each person.
Week 3 | Repair the three worst problems and leave the rest on the list.
Week 4 | Invite five new people and give them the same tasks.
:::

New people matter in week four, because the first group has already learned its way round. If you haven’t written tasks before, [how to write usability test tasks](/blog/usability-test-tasks) covers the wording that gives the answer away. And if round two turns up as many problems as round one did, that isn’t a failure of the method. Run a third.
