---
title: How to test a website redesign before it ships
description: Test the old site first, run the same tasks on both versions, list what must survive, and get your redirects right. A plan for the weeks before launch.
topic: websites
search: website redesign testing
short: Old against new, before launch
next: website-navigation-testing, how-many-people-usability-test, first-click-testing
---
Test the old site before you test the new one. Give a few people the five tasks your visitors come for, on the site as it is today, and write down what happened. Without that record, all you can say about the redesign is that the team prefers it.

Then run the same tasks on the new version as soon as there’s something to click, fix what got worse, and check the redirects. The rest of this post takes those in order.

## What the old site does well

Every old site has ugly parts that work. A dense table of sizes, a phone number in an odd place, a page from 2017 that brings in a third of your visitors. Redesigns tend to sweep these away because they look dated, and nobody notices until the calls start.

So make a list of what has to survive. Pull it from four places:

- your statistics: the twenty pages most people arrive on
- the paths that end in a sale, a booking or a call
- whoever answers the phone, who knows what customers mention
- the test on the old site, where people went straight to something without thinking

:::swap What tends to get lost, and how to keep it
A long page that answers everything | The same answers, better spaced | Length was the reason people found it in search
Prices in a plain table | The same table in the new colors | People were comparing, and cards make that harder
A phone number at the top | A phone number at the top | Some of your customers only call
:::

Nielsen Norman Group’s advice on [radical and incremental redesigns](https://www.nngroup.com/articles/radical-incremental-redesign/) is blunter. It says to make the smallest change that solves the problem, and to keep the big overhaul for cases such as outdated technology or a structure that’s been patched past repair. If your test of the old site turns up four fixable faults, you may have saved yourself a project.

## The same tasks on both

Pick five tasks and don’t change them afterwards. For an invented bike shop: find out whether a repair can be done by Friday, compare two children’s bikes, find the opening hours, book a service, send something back.

Use different people for each version. Someone who has just found the opening hours on the old site will find them faster on the new one, and it proves nothing. Five people per version is a reasonable size for finding problems.

Here’s a made-up result:

| Task | Old site | New site |
|---|---|---|
| Repair by Friday? | 2 of 5 | 5 of 5 |
| Compare two bikes | 4 of 5 | 2 of 5 |
| Opening hours | 5 of 5 | 5 of 5 |
| Book a service | 3 of 5 | 4 of 5 |
| Send something back | 1 of 5 | 1 of 5 |

Add it up and the new site wins, 17 to 15. Don’t put that in a presentation as “13% better”, because five people a side can’t carry a percentage. Use the table to decide where to look. Comparing got worse, so go and see what those three people ran into. Returns were bad and still are, which means the redesign copied the problem over with new paint.

## When to test what

You don’t have to wait for a finished site, and you shouldn’t. The later you find a fault, the more people have to be talked into fixing it.

:::steps From first idea to launch day
Menu on paper | Check the new names and groups with cards before anyone draws a page.
Sketches | Show one screen, give a task and ask where people would click.
Clickable draft | Run the five tasks, and expect the most useful round of all.
Test copy of the site | Run them again with real texts, real prices and long product names.
The week before | Follow every redirect, form and email on a phone.
:::

[Testing navigation](/blog/website-navigation-testing) covers the first of those, and [first click testing](/blog/first-click-testing) the second.

Ask for real content early. A draft with three tidy product names of equal length will always look better than your actual catalogue, which has one called “Children’s Balance Bike with Removable Pedals, 14 inch, Blue/Orange”.

## Regulars will grumble

People who know the old site will dislike the new one at first, because they’ve lost their shortcuts. Nielsen wrote in 2009 that [users hate change](https://www.nngroup.com/articles/fresh-vs-familiar-aggressive-redesign/), and that a design should therefore evolve gently when it can.

That makes feedback in launch week hard to read. Sort it by asking whether the person couldn’t do something or didn’t like something. “I can’t find my old orders” needs an answer today. “The blue was nicer” can wait a month, and by then you’ll seldom hear it.

Include two regulars in your testing for this reason, and note their results separately. Newcomers tell you if it’s clear. Regulars tell you what you moved.

## Redirects

If any address changes, visitors with old bookmarks and links will hit an error page unless you send them on. Search engines need the same help. Google’s guide to [moving a site](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes) is clear and worth reading in full. The parts that matter most:

- List every old address and the new page that replaces it. Your sitemap, your statistics and Search Console will give you most of them.
- Use permanent redirects, the kind called 301 or 308, straight to the final page.
- Don’t send everything to the home page. It confuses people, and Google may treat it as an error.
- Keep the redirects for at least a year. Longer is kinder to visitors.

The best plan is to change no addresses that don’t need changing. A new look rarely requires new links.

Expect some movement in search results even when it’s all done properly. Google says a medium-sized site can take a few weeks to settle, so avoid launching just before your busiest season.

:::check On the test copy, and again an hour after launch
The twenty most visited old addresses each lead to the right new page.
The test copy sits behind a password, so neither customers nor search engines find it.
Any rule that kept search engines away has been removed from the live site.
Forms, payments and confirmation emails work from start to finish.
Someone knows how to put the old site back, and has tried it.
:::

## Launch small if you can

Some systems let you show the new version to a tenth of visitors first, or replace one section at a time. Both make a mistake cheaper. If yours can’t, launch early on a Tuesday, with the people who built it at their desks.

Write down the numbers you’ll compare before launch: bookings, calls, searches on the site, messages that begin with “where is”. Then compare the same weekdays, and give it a month, since the first two weeks are mostly regulars finding their feet.

And repeat the five tasks once the site is live. If you use climbOS for this, you can [send the same visitors back](/how-it-works), and the report shows what’s gone, what’s left and what’s new. With people, find five new ones. The bike comparison is the one to watch.
