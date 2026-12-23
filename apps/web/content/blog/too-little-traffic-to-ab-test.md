---
title: What to do with too little traffic to A/B test
description: Work out in two minutes whether your site has enough visitors for an A/B test, and what to do when it doesn’t. With sample sizes and worked sums.
topic: research
search: a/b testing low traffic
short: Better options than a hopeless test
next: how-many-people-usability-test, what-heatmaps-show, testing-subject-lines
---
Most small sites can’t run a useful A/B test on sales. If you have 600 visitors a week and 2% of them buy, spotting a rise to 2.4% would take well over a year. You’d be better off using that year to watch people, fix what’s in their way, and make a few large changes you can judge without a split test.

Do the sum before you decide, though. It takes two minutes, and now and then the answer is yes.

## How many visitors a test needs

A common [rule of thumb](https://www.evanmiller.org/how-not-to-run-an-ab-test.html), explained by Evan Miller, gives the number of visitors for each version:

16 × p × (1 − p) ÷ d²

Take p as the average of the two rates and d as the difference between them, both as decimals. It assumes the usual settings, an 80% chance of noticing a real difference and a 5% chance of being fooled when there is none.

For a shop where 2% buy today and you hope for 3%, p is 0.025 and d is 0.01. So 16 × 0.025 × 0.975 ÷ 0.0001 = 3,900 visitors per version, or 7,800 altogether. At 600 a week that’s 13 weeks.

Watch what happens when the hope gets smaller.

:::bars Visitors needed per version, starting from 2% who buy
Hoping for 4% | 1164 | twice as many orders
Hoping for 3% | 3900 | half as many again
Hoping for 2.4% | 21516 | a fifth more
Hoping for 2.2% | 82236 | a tenth more
Source: [the formula Evan Miller explains](https://www.evanmiller.org/how-not-to-run-an-ab-test.html)
:::

Halving the improvement you’re looking for roughly quadruples the visitors you need. That’s the d² at work, and no testing tool can get round it.

How big are real improvements? Usually small. In a paper on [rules of thumb for experimenters](https://trimstray.github.io/assets/pdfs/2014experimentersRulesOfThumb.pdf), people who ran tests at Microsoft, Amazon and LinkedIn reported that at Bing most experiments fail, and that the successful ones move the main figures by between 0.1% and 1%. Your site has had less polishing than Bing, so bigger wins are available to you. A new button color still won’t double your orders.

## The mistake that makes it look possible

You start a test anyway, look every morning, and on day nine version B is ahead with a green “95% confident” label. You stop and celebrate.

Miller worked out what checking after every visitor does to a test that promises to be wrong 5% of the time: it’s wrong 26% of the time. The two versions could be identical and one would still “win” at some point in about a quarter of tests. If you can’t resist looking, write down the finishing date and the visitor count first, and let nobody declare a winner before then.

## Can you make the test smaller?

Sometimes. Try these in order before you give up on it.

**Measure an earlier step.** More people put something in the basket than pay for it. Say 12% do, and you’d like 15%. The sum gives about 2,100 visitors per version, which is seven weeks at 600 a week. The catch is that baskets aren’t orders. A louder button can fill baskets with things that people then abandon, so keep an eye on sales too.

**Test something bold.** Optimizely, which sells testing software, tells customers with low traffic to [go for big changes and earlier actions](https://docs.optimizely.com/experimentation-strategy/docs/test-tips-for-low-traffic-sites), and the arithmetic agrees. A new offer, a page half as long or a price shown up front can make a difference large enough to see. A reworded subheading can’t.

**Use two versions, never four.** Every extra version needs its own full share of visitors.

**Move the test to a busier place.** Your email list or an ad may reach more people in a day than the page does in a month. If two promises compete for your headline, try them as ads. (The guide on [testing ad copy](/guides/how-to-test-ad-copy) covers doing that fairly.)

If the answer is still more than about eight weeks, stop. Over a longer stretch, seasons, sales and your own changes seep into the result.

## What to do instead

A split test answers one question: which of these two gets more people to act? You probably have a more pressing one, which is what’s stopping them in the first place. That takes far fewer people.

:::steps A month without a split test
Week 1 | Watch five people try to buy something, and list where they stop.
Week 2 | Fix whatever stopped two or more of them.
Week 3 | Have five new people do the same tasks.
Week 4 | Release it, note the date, and leave the page alone for a while.
:::

Five is enough because you’re [looking for problems](/blog/how-many-people-usability-test), and a problem that hits a third of your visitors will show itself to at least one of five people 87% of the time. You don’t need statistics to know that a dead button should work.

Read what people send you, as well. A customer who writes “I wasn’t sure if you ship to Canada” has just told you what to test, or more likely what to add.

[Simulated visitors](/test/websites) fit in around week one, for finding what’s broken or unclear before you ask anybody for their time. They can’t stand in for the split test. A simulated group that prefers version B tells you nothing about how many more people will buy.

## Comparing before and after

Once you’ve changed the page, you’ll want to know if it helped. Comparing this month with last month is weaker evidence than a split test, because everything else changed as well: the weather, the ads, a mention in somebody’s newsletter. You can still make the comparison fairer.

:::check When you compare before with after
You changed one page and left the rest of the site alone.
Both periods contain whole weeks, and neither has a holiday or a sale.
The mix of visitors is similar, with no new campaign in one of them.
You wrote down beforehand what result would make you undo the change.
You looked at the numbers behind the percentage.
:::

That last item deserves a look. Going from 9 orders to 13 is a rise of 44%, and also four people. It would be no surprise to get 9 in one month and 13 in the next with no change at all. Be glad, keep the new page, and don’t put 44% in a presentation.

## Deciding without proof

Some changes don’t need any. Showing the delivery price earlier, making text readable and saying what a form is for are worth doing because the reasons are good, and if the numbers stay flat you’ve lost nothing.

Keep split tests for choices that are expensive, hard to reverse and truly uncertain. For everything else, being able to change it back next week is protection enough. And do the sum again every six months or so. If the fixes work, you may have the traffic after all.
