---
title: What heatmaps can and can’t tell you
description: Heatmaps show where people click, scroll and pause. How to read each kind, the traps that fool careful people, and how to find out the reason behind one.
topic: research
search: heatmap analysis website
short: Reading heatmaps without fooling yourself
next: dead-clicks, too-little-traffic-to-ab-test, questions-after-a-usability-test
---
A heatmap adds up what many visitors did on a page and paints the total over a picture of it. Red means a lot, blue means little. It’s good at answering “where?” and it has no idea about “why?”.

That sounds obvious, and yet the usual way to read one is to look at a red patch and announce what people were feeling. A cluster of clicks on a photo might mean delight. It might also be people trying to enlarge it, or taking it for a link. All three look the same in red.

## Three maps, three questions

Tools name them differently. These are the kinds you’ll meet in most, described here from [Microsoft Clarity’s documentation](https://learn.microsoft.com/en-us/clarity/heatmaps/heatmaps-overview), because it’s free and explains itself in public.

**Click maps** count clicks and taps on each element. Ask them what people treat as a button. The most useful view is often the clicks on things that do nothing, which Clarity [lists separately](https://learn.microsoft.com/en-us/clarity/heatmaps/click-maps) as dead clicks. There’s a post about [finding and fixing those](/blog/dead-clicks).

**Scroll maps** show what share of visitors got down to each point. Ask them how many people ever had the chance to see something. If your guarantee sits where 20% arrive, it’s no use debating its wording yet.

**Attention maps** show how long each part of the page was on screen. Ask them which sections people lingered on, and then be careful, because lingering has several causes. A clear paragraph that people enjoy and a muddled one they read three times both come out warm.

Some tools also offer **movement maps**, drawn from the mouse pointer. They get treated as a picture of what people looked at, and the evidence for that is mixed. In a lab study of [36 people searching the web](https://microsoft.com/en-us/research/wp-content/uploads/2012/01/Final_GazeCursor_CHI12.pdf), the pointer trailed behind the eyes by 700 milliseconds on average, and how closely the two matched varied a lot from person to person. When the mouse was resting, it was further from the gaze still. And on a phone there’s no pointer to follow.

:::swap What the map shows, and what it doesn’t say [On the map / What it may mean]
Red on a picture | People clicked it; they may have wanted to zoom, or expected a link | Check whether the picture does anything
Blue on a paragraph | Few clicks, as with any text; many may have read it | Clicks don’t measure reading
A cold footer | Few people went that far, or few needed it | Compare with the scroll map
Long time on the price table | Interest, or trouble comparing | Watch someone use it
:::

## The traps

**The top of the page always wins.** Everyone sees it, so it’s always the warmest part. In Nielsen Norman Group’s [eye-tracking study from 2018](https://www.nngroup.com/articles/scrolling-and-attention/), 120 people on desktop screens spent 57% of their viewing time above the fold and 74% within the first two screens. A hot top is the normal shape of a page. Look for places that differ from the slope around them.

**Phones and computers get mixed.** The same page is one long column on a phone and three columns on a desktop. Add the two together and you get a map of a page that nobody visited. Always split by device first.

**The picture isn’t what everyone saw.** Clarity says that it [lays the data over one recording picked at random](https://learn.microsoft.com/en-us/clarity/heatmaps/heatmaps-features), and that clicks on parts that open and close, such as a drop-down menu, may not show. If you ran a sale banner for half the month, half of your visitors saw a different layout from the one under the colors.

**Colors are relative.** The warmest spot on a page is red whether it got nine clicks or nine thousand. Find the number before you say anything about the color. With 60 visits, a red spot may be four people, one of whom was you.

**A link that works well looks unimportant.** If people find what they need in the first line and leave happy, the rest of the page is blue. That’s a success, and “people don’t engage with our content” would be the wrong lesson.

## A worked example

Say you sell bicycle lights. This month, 1,000 people opened the product page on a phone.

:::climb An invented example: 1,000 phone visitors on a product page
Opened the page | 1000
Scrolled as far as the battery life | 420
Tapped the battery picture | 150
Tapped “Add to basket” | 38
:::

The button is far down the page and only 38 people tapped it, so the first idea is to move it up. But 150 of the 420 people who got to the battery picture tapped it, and it isn’t a link. More than a third of them wanted something there.

You could guess: they want to see how long the light lasts on full power. It’s a good guess. It’s still yours, though, and the map can’t confirm it. So you ask three people to find out whether this light would last their ride home in winter, and you watch what they do when they reach that picture. Perhaps they tap it because the text in it is too small to read. That’s a different repair.

## From a map to a reason

Treat each odd spot as a question, and write it as one. “Why do people tap the battery picture?” is something you can go and find out. “Users are engaged with the battery section” closes the matter without learning anything.

Then take the quickest route to an answer. Watch five or six session recordings of people who clicked there, if your tool has them. Try the page yourself on the same size of screen. After that, give a real person [a task that leads through the spot](/blog/usability-test-tasks) and keep quiet.

:::check Before you act on a heatmap
You looked at one device type at a time.
You know how many visits and clicks are behind the red.
Nothing on the page changed during the period you chose.
You compared the spot with its neighbors, since the top is always warm.
You can say what else could explain it.
:::

## When you have few visitors

Heatmaps need a crowd. There’s no official minimum, and Clarity will draw a map from almost nothing, which is part of the trouble. As a rough guide, if the busiest spot has fewer than about 30 clicks, watch the recordings themselves and forget the colors. Thirty is a rule of thumb, so don’t defend it to the death.

With a page that gets a handful of visits a day, you’ll learn more from watching. Five people on a video call will do, or a round of [simulated visitors](/test/websites), whose clicks come with a sentence about what each of them was after. What neither can give you is the thing a heatmap is really good at, namely how common something is among the people who truly come to your site.

## Privacy

These tools record what people do, so say so in your privacy policy and mask anything visitors type. Clarity now [requires a consent signal](https://learn.microsoft.com/en-us/clarity/setup-and-installation/consent-mode) for visits from the European Economic Area, the UK and Switzerland before all its features work. Other tools have their own arrangements. Check with a lawyer about which rules apply to you before you switch the recording on.
