---
title: How to test a pricing page
description: Four small tests that show whether people can work out what they’d pay, choose the right plan and trust the number, even if you have little traffic.
topic: shops
search: pricing page testing
short: Can people work out their price?
next: subscription-terms, too-little-traffic-to-ab-test, test-your-homepage-headline
---
Can a stranger look at your pricing page and tell you, correctly, what they would pay next month? That’s the first thing to test, and it takes one other person and five minutes. Until the answer is yes, there’s little point in testing button colors, plan names or whether $29 beats $30.

The tests below go in that order: whether people can work out the price, whether they pick the plan you’d have picked for them, and what makes them hesitate. None of them needs traffic.

## The questions people bring

Someone on a pricing page is halfway through a decision. They want to know:

- what it will cost *them*, with their number of people, orders or sites
- what they’d lose by taking the cheaper plan
- what gets added later, such as tax, setup or going over a limit
- how long they’re tied in, and how they get out
- what happens at the end of a free trial

Print the page and write a number beside the spot that answers each. Two kinds of trouble tend to show up. Some answers turn out to live in the help pages. Others are on the page but only in a tooltip, which nobody on a phone will find.

If your page says “Contact us” where the price should be, you have a larger problem than layout. Nielsen Norman Group has argued since at least 2013 that price is [the information business buyers most want](https://www.nngroup.com/articles/show-price/), and that they go to competitors when it’s missing. The article gives no sample sizes, so treat it as experienced opinion. Its advice for complicated prices is practical all the same: show [what a few typical customers pay](https://www.nngroup.com/articles/show-prices-for-common-scenarios/).

## Test 1: work out the bill

Write a situation with one right answer. Suppose you sell a staff-rota app for cafés: “You run two cafés with 14 staff between them. You want to pay yearly. What would the first year cost?”

Do the sum yourself first, using your real billing rules. Then give the page and the situation to people one at a time, let them use a calculator, and ask them to talk while they do it.

:::climb An invented result: ten people work out the café bill
Tried to work it out | 10
Chose the right plan | 8
Noticed the charge per extra person | 5
Gave the right yearly total | 3
:::

A result like this points at one line of the page. Eight people found the plan, and three of them then walked past the extra charge. You’d move that charge up beside the plan’s price and run the test again with new people.

Wrong answers that are too low should worry you most. Those people might have signed up and been annoyed by the first invoice.

## Test 2: pick a plan for somebody else

Describe three customers in a line each and ask which plan each should take. Choosing for someone else keeps people from answering with “the cheapest”, and it makes them read.

Listen to how they decide. If they compare the plans by one clear difference (“this one stops at five projects, she has nine”), the page works. If they count check marks, you’ve given them a table to audit. Rows that are the same in every plan can go below, under a line such as “Every plan includes”.

Then cover the plan names with your thumb. Names like Growth and Scale rarely say who they’re for. A short line underneath can: “For one café with up to 10 staff.”

## Test 3: ask what happens next

Point at the main button and ask: “If you press this, what will happen? When will you first pay?” Write the answer down before you react to it.

:::swap Lines that change the answers people give
Start free trial | Start 14 days free, no card needed | Says what they won’t be asked for
$24/month | $24 a month, paid yearly ($288 today) | The first charge is the one people remember
Fair usage applies | Up to 2,000 orders a month, then $0.02 each | A limit you can plan around
Cancel anytime | Cancel in Settings. You keep access until the paid month ends | Answers the question behind the promise
:::

The second row is where most pages get into trouble. A price shown per month and charged per year is a surprise of eleven extra months. In the UK, the regulator’s guidance is that a contract with a minimum term should show [either the total for the whole term, or the monthly price with the number of months](https://www.gov.uk/government/publications/price-transparency-cma209/providing-clear-and-accurate-information-about-prices-summary). Ask a lawyer how that applies to you. [Subscription terms people understand](/blog/subscription-terms) has more on wording.

## Test 4: read it next to a competitor

Nobody sees your prices on their own. Put your page and two others in three browser tabs, and ask someone to choose one for the café. Don’t tell them which is yours.

They’ll build their own comparison, and you’ll hear which facts they needed for it. If every competitor states the price per person and you state it per location, they’ll have to convert, and they may get it wrong in the other company’s favor. You don’t have to copy anyone’s pricing to help with that. One worked example (“14 staff in two cafés: $58 a month”) does the conversion for them.

## Where a split test fits

These four tests show whether the page is understood. They won’t show what people are willing to pay, since nobody in them is spending money. For that you need real purchases, and enough of them. A pricing page usually gets only part of your traffic, so an A/B test there can take months; [what to do with too little traffic](/blog/too-little-traffic-to-ab-test) works through the numbers.

Be careful with testing different prices on different visitors at the same time. People compare notes, and an explanation about statistics won’t satisfy the one who paid more. Changing the price for all new customers from a date is slower to learn from and easier to defend.

For the understanding part, you can also send [simulated visitors](/test/websites) with the café situation as their task. Check the totals they give against your own sum, as you would with people.

## How often to repeat it

Run test 1 again whenever the billing rules change, even if the page doesn’t look different. Pages drift away from invoices: a limit changes, a tax rule is added, somebody retires a plan but leaves its row. Keep the café question and its right answer in a file, and the check takes minutes the next time.
