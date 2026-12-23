---
title: Simulated visitors or A/B testing
description: An A/B test proves which version gets more sales. Simulated visitors help you find what to change. How much traffic you need, and how to use both.
topic: compare
search: a/b testing alternatives
short: Finding what to change, then proving it
next: too-little-traffic-to-ab-test, landing-page-review
---
An A/B test tells you which of two versions gets more people to act. Simulated visitors tell you what might be stopping people from acting at all. So if you have two finished versions and plenty of traffic, run the A/B test. If you don’t know what to change, or you’d wait months for enough visitors, start with the simulated ones.

They don’t compete for the same decision. No simulated test can prove that version B will sell more, and climbOS doesn’t claim to. An A/B test, for its part, will never mention that both of your versions hide the delivery cost.

| | Simulated visitors | A/B test |
|---|---|---|
| The question it answers | What’s in people’s way? | Which version gets more of them to act? |
| Who takes part | An AI model playing 5 to 50 people | Your real visitors, split at random |
| Visitors you need | None of your own | Often thousands for each version |
| Time to a result | Usually 10 to 40 minutes | Weeks on most sites |
| What you hold at the end | A list of problems with screenshots | A difference, and how sure you can be of it |
| Gives a reason | Yes, to be checked | No |
| Risk to sales | Orders are stopped before they’re sent | Half your visitors see the version that may be worse |

## Do the traffic sum first

There’s a [rule of thumb explained by Evan Miller](https://www.evanmiller.org/how-not-to-run-an-ab-test.html) for the number of visitors in each version: 16 × p × (1 − p) ÷ d². Here p is the rate you expect, d is the smallest change you’d want to notice, and both are decimals.

Say 5% of visitors ask for a quote on your site. In the sums below, p is the average of the old rate and the hoped-for one.

:::bars Visitors needed in each version, starting from 5% who ask for a quote
Hoping for 10% | 444
Hoping for 7.5% | 1500
Hoping for 6% | 8316
Hoping for 5.5% | 31836
Source: [the formula Evan Miller explains](https://www.evanmiller.org/how-not-to-run-an-ab-test.html)
:::

With 1,000 visitors a week, a rise from 5% to 6% needs 16,632 visitors across both versions, or about 17 weeks. A doubling would show up in one. Few changes double anything, so most small sites are looking at the longer end.

You can’t shorten this by looking every day and stopping when B is ahead. In Miller’s example, checking after each visitor found a “winner” 26.1% of the time between two versions that were identical, in a test that was supposed to be wrong 5% of the time.

If the number of weeks makes you wince, our post on [too little traffic to A/B test](/blog/too-little-traffic-to-ab-test) has other routes.

## Why a winner doesn’t come with an explanation

Nielsen Norman Group’s [introduction to A/B testing](https://www.nngroup.com/articles/ab-testing/) says it shows how behavior changes and can’t show why, and advises combining it with research that can.

Suppose the short form beats the long one. Was it the number of fields, or was it the phone number you no longer ask for? If you don’t know, you can’t use the lesson on your next form. Suppose instead that there’s no difference. Perhaps the idea was bad, or perhaps nobody could read the button in either version.

## What simulated visitors add before the test

A visitor in climbOS uses your page in a real browser with a reason to be there, and says at each step what it’s thinking. The report groups the problems, worst first, with the screen where each one happened. You can look at [a sample report](/sample) to see what that’s like.

From there you have two piles. Some findings are plain faults, such as an error message that doesn’t say which field is wrong. Fix those and don’t test them, because there’s no version of your business that wants the bad error message.

The rest are open questions. “Three visitors didn’t understand what happens after they send the form” could lead to a line under the button, a different button or a short page of steps. That’s a real choice between ideas, and a good subject for an A/B test.

:::swap From a finding to something you can test [What a visitor ran into / What to test]
Visitors weren’t sure what happens after they send the form | A line under the button: “We’ll call within one working day” | Test it, since it may also put people off
Visitors missed the price below the photo | Price beside the product name | Just do it
Visitors asked if there’s a minimum order | “No minimum order” in the headline | Test it against your current headline
:::

If climbOS visitors prefer one of two versions, don’t announce a winner. What you can use is the reason they give, if you can see it on the page.

## When an A/B test is the better buy

You don’t need climbOS for this decision when your site has the traffic, both versions work, and all that’s left to learn is which one earns more. The same applies to prices, discounts and offers. A simulated visitor spends no money, so its opinion of $29 against $35 is worth nothing.

Changes that are expensive to get wrong also belong here, as long as you have the visitors. If a new checkout could cost you a tenth of your orders, you want to see that in a test with half your traffic, before everyone gets it.

And if you already have a list of twenty good ideas from customer emails, you’re short of proof, so spend your time on that.

## A sequence that uses both

:::steps From a vague worry to a tested change
Look | Send simulated visitors through the page to collect what trips them up.
Repair | Fix the plain faults in the version everyone sees.
Choose | Pick the one open question that could matter most to sales.
Prove | Split your real visitors and wait for the number you worked out beforehand.
:::

Before you start the split, send a few simulated visitors through version B as well. A broken button in the new version would make your idea look bad for reasons that have nothing to do with the idea, and you’d find out after 17 weeks.
