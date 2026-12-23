---
title: Simulated visitors or heatmaps and recordings
description: Heatmaps show what your real visitors did. Simulated visitors tell you what got in their way, even before launch. When to use which, or both.
topic: compare
search: heatmap alternatives
short: Before launch, after launch, and the reasons
next: what-heatmaps-show, dead-clicks
---
If your page is live and people visit it, start with heatmaps and recordings. They show what your real visitors did, and nothing simulated can replace that. If the page isn’t public yet, or hardly anyone comes, there’s nothing to record, and simulated visitors are the more useful of the two.

The other reason to pick simulated visitors is a map you can’t explain. You can see that people stop at the price table and have no idea what’s bothering them. A simulated visitor says what it was looking for at each step, which gives you possible reasons to check. It can’t tell you how many of your customers share them.

| | Simulated visitors | Heatmaps and recordings |
|---|---|---|
| Whose behavior | An AI model playing people you describe | Your real visitors |
| When you can use it | Before launch, on a prototype, or on a live page | Once the page is live and has visitors |
| What you install | Nothing on your site | A script on each page you want to see |
| Tells you why | Gives a reason for every step, which may be wrong | Leaves you to guess |
| Tells you how common it is | No | Yes, for the visits it recorded |
| Consent and privacy | No customers are recorded | You record real people, so consent rules may apply |
| Time to a result | Usually 10 to 40 minutes | As long as it takes enough people to come by |

## What only real clicks can tell you

How often something happens. If 300 of last month’s 2,000 visitors tapped a picture that isn’t a link, that’s a fact about your customers. Ten simulated visitors who tap the same picture show that it can be mistaken for a link, and there the evidence ends.

Nor should you treat a simulated click map as a forecast of the real one. In a [2026 study of first clicks](https://arxiv.org/html/2605.18302), an AI model’s clicks were spread differently from people’s, to a statistically significant degree, in 53% of 45 tasks. Its favorite spot matched theirs in 71%. The model was choosing from marked areas on still pictures, so a visit in a browser may go differently, in either direction.

climbOS does draw maps of where its visitors clicked and how far down they got. Read those as a record of one small test. For the behavior of your own customers, use a recording tool.

Recordings also catch the things you’d never think to test. Somebody reaches your shop from an old link in a forum, on a tablet from 2017, with the page translated by their browser. You couldn’t have invented that visitor.

## What a map leaves out

A click map can list clicks that had no effect, and Microsoft’s tool, Clarity, [separates those from the others](https://learn.microsoft.com/en-us/clarity/heatmaps/click-maps). It can’t say what the person had hoped would happen. Three visitors might tap a photo of a tent for three reasons: one wants a bigger picture, one wants the packed size, and one missed the button next to it.

:::swap The same spot, seen both ways [The map shows / A simulated visitor says]
Many taps on a photo that isn’t a link | “I wanted to see how small it packs” | Add the packed size, then see if the taps stop
Half the visitors never reach the size guide | “I didn’t know there was one” | Link to it beside the size menu
People go back and forth between two plans | “I can’t tell what the extra $9 gets me” | Name the difference in the first line
:::

The middle column is invented, and so would be the reason a simulated visitor gives you, in a sense. It’s a model’s account of why someone might do that. Take it as a lead. If you then look at your page and the packed size really is missing, you no longer need to care who raised it.

## Before there’s anyone to record

Heatmap tools begin on the day you launch, which means your first customers find the faults for you. Simulated visitors can go through a page that isn’t announced yet, or [click through the screens of a prototype](/test/websites). Fixing a confusing step in a drawing takes an afternoon.

Small sites have a similar problem that never goes away. Microsoft says its tool has [no minimum traffic for a heatmap](https://learn.microsoft.com/en-us/clarity/heatmaps/heatmaps-overview), so you’ll get a colorful picture from a dozen visits. The red patch could be two people. With so few, open the recordings and watch each one. Don’t put it off for long, because the same tool [keeps most recordings for 30 days](https://learn.microsoft.com/en-us/clarity/session-recordings/recordings-overview).

## The consent question

Recording tools watch real people, often with cookies. Microsoft’s, for example, now [asks for a consent signal](https://learn.microsoft.com/en-us/clarity/setup-and-installation/consent-mode) for visits from the European Economic Area, the UK and Switzerland before all its features work. Say in your privacy policy that you record visits, hide whatever people type, and check with a lawyer about the rules where your customers live.

There’s a side effect. If some visitors decline, your maps show the ones who agreed, and those may differ from the rest.

A simulated visit records no customers. It does send what’s on your page to the companies that run the test, so read the privacy policy of any tool you use, ours included.

## When a recording tool is all you need

:::check You can leave climbOS out if
Your page is live and gets steady visits every day.
You want to know how many people do something, or whether that changed since last month.
You have an hour a week to watch recordings, and you do watch them.
The puzzling spots explain themselves once you’ve tried the page on your own phone.
:::

If you’ve never watched a visit to your own site, do that before you pay for any kind of testing.

## Putting the two together

Before launch, send simulated visitors through and fix what they stumble on. Switch the recording tool on when the page goes live. After a few weeks, look for the places where the map surprises you.

Turn each surprise into a task. If people leave at the delivery step, have visitors try to find out what delivery costs to their town, and read what they say when they get there. Then check your fix against the recordings, because that’s where you’ll see if your customers noticed. The post on [what heatmaps can and can’t tell you](/blog/what-heatmaps-show) covers the reading of the maps themselves, including the traps.
