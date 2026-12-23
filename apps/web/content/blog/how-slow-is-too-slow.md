---
title: How slow is too slow for a website?
description: The three numbers Google uses to call a page fast or slow, what a wait feels like to a visitor, how to measure yours for free, and what to fix first.
topic: websites
search: website speed user experience
short: The thresholds, and what to fix
next: mobile-usability-testing, dead-clicks, landing-page-review
---
If the main thing on your page takes more than 2.5 seconds to appear, it’s slower than Google’s mark for a good page. Past 4 seconds, Google calls it poor. A press should show a reaction within 200 milliseconds, and the page shouldn’t jump about while it loads.

Those are the three Core Web Vitals, and they’re the most sensible yardstick there is for an ordinary site. What they leave out is how a wait feels, which depends on what the page tells you in the meantime.

## The three measurements

| Name | In plain words | Good | Poor |
|---|---|---|---|
| [LCP](https://web.dev/articles/lcp) | When the largest picture or block of text has appeared | 2.5 seconds or less | Over 4 seconds |
| [INP](https://web.dev/articles/inp) | How long the page takes to show it noticed a press | 200 ms or less | Over 500 ms |
| [CLS](https://web.dev/articles/cls) | How much things move while you’re looking at them | 0.1 or less | Over 0.25 |

Two details people miss. Each is judged at the [75th percentile](https://web.dev/articles/vitals), so three out of four visits have to be good, and phones and computers are counted separately. Your own fast visit from the office is one visit.

CLS has no unit because it’s a score, made from how much of the screen moved and how far. You don’t need the formula. You’ve felt it whenever a page shifted just as you went to tap something.

## What a wait feels like

Jakob Nielsen published [three limits for how people react to a delay](https://www.nngroup.com/articles/response-times-3-important-limits/) in 1993, before most people had seen a website. They’ve held up, because they describe attention and have little to do with computers.

:::steps Three limits
0.1 second | It feels as if you did it yourself, with nothing in between.
1 second | You notice the gap, but you don’t lose your thread.
10 seconds | Your mind has wandered, and you’ll need a moment to remember what you were doing.
:::

Between one second and ten, what matters is whether the page admits it’s busy. Three seconds with a button that says “Checking the date…” are tolerable. The same three seconds in front of a button that didn’t react lead to a second press, and then you’ve got two bookings.

This is why a page can pass every measurement and still feel slow. The speed test never searches your catalogue or applies a discount code. Your visitors do, and those are often the longest waits on the site.

## Do small delays matter?

They do, though the effect is smaller than people selling speed tools suggest. In 2009 Google slowed its own results pages on purpose. A delay of 400 milliseconds led to [0.44% fewer searches](https://research.google/blog/speed-matters/) per person in the first three weeks, and 0.76% in the next three.

That’s one very fast site with very determined users, a long time ago, so it says nothing about your sales. You’ll see claims that each second costs a fixed share of revenue. Ask where the number was measured, and on whom.

For a small site the practical view is simpler. Going from six seconds to three is worth a week of work. From 2.4 to 2.1, there’s probably something better to do with your time.

## Measure yours

Go to PageSpeed Insights, which is free, and enter the address of a page people land on. Use a product page or an article as well as the home page.

The report has two parts, and they answer different questions. The top part, if it’s there, comes from real Chrome users [over the past 28 days](https://developers.google.com/speed/docs/insights/v5/about). Trust that one. The lower part is a single simulated visit on a mid-range phone. It’s useful for finding causes, and it wobbles from run to run, so don’t celebrate three points.

Small sites often get no real-user data because too few people visited. Then your own phone on mobile data is the best instrument you have. Load the page in a private window and count aloud: one number for when you can read, a second for when you can press.

## What to fix first

Start with pictures, because the sums are easy. A photo straight from a camera might be 4 megabytes. On a connection of 8 megabits per second, which moves 1 megabyte a second, that’s four seconds for one picture. Saved at the size it’s shown, the same photo might be 200 kilobytes.

:::bars Seconds to download one photo at 8 megabits per second
Straight from the camera, 4 MB | 4
Resized to 1 MB | 1
Saved at the size it’s shown, 0.2 MB | 0.2
:::

If pictures are already small, ask your developer about these, roughly in this order:

1. Is the main picture set to load lazily? It should start at once. Google’s guide to [improving LCP](https://web.dev/articles/optimize-lcp) says so plainly, and it’s a common accident, because many site builders apply lazy loading to everything.
2. How long before the server sends anything at all? If that takes two seconds, nothing on the page can make up for it.
3. Which outside scripts run on this page? Chat bubbles, heatmaps, review widgets and old advertising tags add up. Remove whatever no one has looked at since spring.
4. Do pictures, ads and embedded videos have [their space reserved](https://web.dev/articles/optimize-cls)? That stops the jumping, and it’s usually a small change.

Change one thing at a time and measure after each, or you won’t know which one helped.

## When you can’t make it faster

Some waits are real. A price has to come from a supplier, or a payment has to go to a bank. In that case be honest on the screen.

:::swap Waiting, described better
A button that stays the same after a press | The same button, now saying “Sending…” | They know it was heard
A spinner for 12 seconds | “Asking three airlines for prices. This takes about 15 seconds.” | They can decide to wait
An empty page while the results load | The page’s frame and headings, with the results filling in | There’s something to read
:::

For anything over about ten seconds, show progress and let people leave without losing their place.

## The visitor on the slow train

Averages hide the people you’re most likely to lose: an old phone, a village with one bar, a data plan that’s nearly used up. Set aside ten minutes to be one of them. [Testing on your own phone](/blog/mobile-usability-testing) describes how, and a basement car park does nicely.

If the page is usable there, stop optimizing and go and work on what it says.
