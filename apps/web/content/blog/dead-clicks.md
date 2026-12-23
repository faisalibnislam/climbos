---
title: Dead clicks: what they are and how to find them
description: Dead clicks are clicks that get no answer from the page. Learn the four usual causes, how to find them by hand or with a free tool, and how to fix each.
topic: websites
search: dead clicks
short: Clicks that get no answer
next: what-heatmaps-show, first-click-testing, mobile-usability-testing
---
A dead click is a click that gets no answer. Someone presses a thing on your page, nothing visibly changes, and no new page opens. Either the thing is broken, or it’s too slow to react, or it was never a button and only looked like one.

You can find most of yours in half an hour by pressing everything on your busiest pages. A recording tool finds the rest, including the ones on the other fourteen phones you don’t own.

## What the tools count

Microsoft Clarity, which is one of the tools that reports them, marks a dead click when someone clicks an element and gets [no feedback in a reasonable time](https://learn.microsoft.com/en-us/clarity/insights/semantic-metrics): the screen doesn’t change and they stay on the page. Its help page doesn’t say how many seconds “reasonable” is.

The same page describes a close relative, the rage click, which is several clicks in the same small area in quick succession. One often follows the other. A person presses once and waits, then presses five more times.

Two warnings before you panic at a percentage. Some people click on text while they read, the way others follow a line with a finger. And some clicks do something the tool can’t see, like copying a code to the clipboard. The total is a reason to look, and what you look at is the list of elements.

## Four causes

**It looks like a button.** This is the most common one on sites that otherwise work. Nielsen Norman Group’s article on [what looks clickable](https://www.nngroup.com/articles/clickable-elements/) lists the usual suspects: blue headings that aren’t links, headings on a colored background, and boxes with a label that sit there like buttons and do nothing. Product photos belong here too. People press them expecting a larger picture.

**Only part of it works.** A card has a photo, a title and a price, and the link is on the title. Everyone aims for the photo because it’s bigger.

**It works, slowly.** The button sent its request and the page is waiting for a reply. From the outside, that’s the same as broken. Google’s measure of responsiveness, INP, calls a page good when it shows a reaction [within 200 milliseconds](https://web.dev/articles/inp) and poor above 500.

**It’s broken.** A script failed, a transparent layer is lying on top of the button, or the code only works in the browser your developer uses.

## Finding them by hand

Open your three most visited pages on a phone, in a private window, signed out. Then press everything: each picture, icon, heading, badge, logo, price and underlined word. Write down whatever stays silent.

It feels silly, and it works because you’re pressing things you know aren’t links. You’ve had years to learn which parts of your site do nothing. Your visitors have had eight seconds.

:::steps A half-hour sweep
Press every element | Go from top to bottom on a phone, and include the things you’d never press yourself.
Repeat on a slow connection | Buttons that react late only show up when the network is bad.
Try the keyboard | On a computer, move with Tab and press Enter, since some buttons answer only to a mouse.
Turn on an ad blocker | Blocked scripts sometimes take a menu or a form down with them.
:::

Do it again after each large change to the site. A new banner or chat bubble that covers part of a button is easy to miss from a desk.

## Finding them with a tool

A tool that records visits will list the elements that collect dead clicks. Sort by page, then ignore everything that happened once or twice.

For each element that’s left, watch three recordings. You want to know what the person did next, because that tells you how much it matters:

| What they did next | What it probably means | Hurry? |
|---|---|---|
| Found the real button just after | A small stumble | No |
| Pressed again, several times | They’re sure it should work | Yes |
| Went back, or left | It was their way forward | Yes, this one first |
| Carried on reading | A fidget | Ignore it |

These recordings show real people on your site, so tell visitors about the tool in your privacy notice and check that form fields are masked. Whether you need consent first depends on where you and your visitors are, so check with a lawyer.

## Fixing them

There are three honest repairs. Make the thing do what people expected, make it stop looking as if it would, or make it answer faster.

:::swap Repairs for the common ones
A product photo that ignores taps | The photo opens a larger version | People were asking to see it better
Only the title of a card is a link | The whole card is a link | The target grows from a line to a block
A blue subheading that isn’t a link | The same subheading in the text color | It no longer promises anything
“Pay” sits still for three seconds | “Pay” turns into “Paying…” at once and can’t be pressed twice | They know it heard them
:::

The first kind is worth more than it looks. If two hundred people a week press a photo of your packaging, they’ve told you what they want to see, and you didn’t have to ask them.

For slow buttons, change the button itself the moment it’s pressed. The work behind it can take as long as before. What people can’t stand is wondering whether to press again, and on a payment page that worry is reasonable.

If a button is broken, your developer needs the page, the device, the browser and what you pressed. “The site doesn’t work on my phone” will cost you both an afternoon.

:::note Don’t chase zero
Someone will always click on a blank bit of page. Once the elements that lose people are fixed, leave the number alone and look again after your next redesign.
:::

## The silent ones that aren’t clicks

Some dead ends never show up in a click report. A form that refuses to submit and puts its error message off the screen feels dead, though technically the page changed. So does a filter that updates results below the part you can see, or a basket whose little counter goes from 0 to 1 in a far corner.

You’ll catch those only by watching someone try to finish something. Ask a friend to buy a present on your site while you sit beside them and keep quiet. [Simulated visitors](/test/websites) are a decent stand-in when no friend is free, because each step they take is recorded with its screenshot, so you can see the press and what came after it. [The example report](/sample) shows how that looks for a tea shop we made up.
