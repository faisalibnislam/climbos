---
title: What simulated visitors get wrong
description: Seven weaknesses of synthetic users, with the studies that found them, and what each one means when you read a report from a tool like ours.
topic: simulated-visitors
search: synthetic users limitations
short: Seven weaknesses, with the research
next: checking-ai-tests-against-people, bias-in-ai-personas
---
Simulated visitors click in the wrong places, finish tasks people fail, agree with each other too much and are nicer about your ideas than anyone you’d meet. Each of those has been measured by researchers, and none has been fully solved.

We build a product on simulated visitors. You should know what the case against them is, and it’s better that you hear it from us with the sources attached.

## They don’t click where people click

The most direct test we know of is [a 2026 paper on first clicks](https://arxiv.org/abs/2605.18302). The authors took 12 first-click studies from real design work, with 3,431 human participants, and had a model take the same 45 tasks.

:::bars Tasks, out of 100, in the first-click study
Click pattern clearly different from people’s | 53 | the model’s clicks were bunched on fewer spots
Same most popular spot as people | 71 | the top choice often matched, the rest didn’t
Source: [Study of 45 first-click tasks, 2026](https://arxiv.org/html/2605.18302)
:::

So the model often guessed the favorite and missed the spread. If a fifth of your visitors go to the wrong menu, the spread is where you’d have seen it. Giving the model more detailed personas didn’t help its clicks in any significant way, and extra reasoning time didn’t either.

One qualification: the model was given labels for the areas of the screen and asked to choose. It wasn’t browsing a live site. We’d expect that to change the numbers, but we can’t tell you in which direction.

## They’re too good at finishing

In a [2025 comparison](https://arxiv.org/html/2512.03568v1) on two phone apps, ten people completed 88.2% of their tasks. One model completed all of them and another 97.2%, in fewer steps. The people ran into ten likely points of failure between them. All the model runs together found three.

If a simulated visitor completes your checkout, then, you’ve learned that it can be completed. You haven’t learned that your customers manage it. The same authors found that models got better at predicting trouble spots when given more context, so this weakness may shrink. It hasn’t gone.

## They’re polite

Nielsen Norman Group set synthetic users beside [three studies it had run with people](https://www.nngroup.com/articles/synthetic-users/). Real learners avoided the discussion forums in their online courses, finding them contrived. The synthetic learners reported taking part happily. Shown a plan to deliver medical samples by drone, a synthetic user was full of praise.

Treat enthusiasm in a simulated report as noise. Complaints deserve more of your attention, provided you can see what they’re about.

## They all resemble each other

Ten people bring ten histories. Ten simulated visitors bring one model wearing ten hats. In October 2026 Nielsen Norman Group [published a comparison](https://www.nngroup.com/articles/synthetic-users-vs-human-respondents/) of 604 professionals and 120 synthetic ones, all asked to name one field of work. People used more than 50 different labels. The synthetic group used about 12.

Both groups did arrive at the same most common answer, which is a fair point in the method’s favor. The rare answers were what disappeared. And the article notes that its human sample leaned toward people who already knew the field.

## They exaggerate the difference between groups

You’d think the opposite problem would follow, with every group sounding the same. On attitudes, another team found that models lean too hard on the label. Their [study of two large social surveys](https://arxiv.org/abs/2607.26348) reports that simulated answers inflated the gaps between segments two to fourfold, and that a bigger model didn’t cure it.

Better information does help. When [another team](https://arxiv.org/abs/2411.10109) built simulations from long interviews and surveys of 1,052 real Americans, the simulations matched those people’s survey answers 73% of the time, against 60% when the model knew only the demographics. The people themselves, asked again two weeks later, matched their own answers 80% of the time. Few website tests start with a two-hour interview for every visitor, ours included.

For you, this means a line such as “older visitors hated it” needs checking before it changes a campaign. We’ve written more about this under [bias in AI personas](/blog/bias-in-ai-personas).

## They invent problems

A model asked to find faults will find some. When researchers had two assistants inspect 16 screens of a hospital system, [17% and 18% of what they reported was wrong](https://arxiv.org/html/2510.17056), against about 8% for four human inspectors. Some complaints concerned missing feedback after an action, which a still picture can’t show in the first place.

That study used screenshots, which makes such errors more likely than a live visit would. The habit carries over all the same.

## They have no stake in it

No study is needed for this one. A simulated visitor isn’t tired, isn’t spending its own money, and has never waited three weeks for your parcel. It can be told to act impatient. It will then act the way a model believes impatience looks.

## What still holds up

After that list you could reasonably ask why anyone uses these things. Our answer is narrow. Many faults don’t depend on who’s looking. A button that does nothing is dead for everyone, and a delivery price that first appears on the last page is late for everyone. A visitor that goes through the page, acts on it and keeps a record will come across faults like that, and you can confirm them yourself in a minute.

:::swap How to read a line in a simulated report [The report says / What to do]
“Nobody could open the size menu” | Open it on your phone. If it’s broken, fix it today. | It’s about the page
“Visitors loved the new headline” | Set it aside. | Politeness
“8 of 10 would buy” | Delete it before anyone puts it on a slide. | Nothing was bought
“Older visitors found it hard to read” | Measure the contrast and the text size. | The claim about age is weak, the contrast can be checked
:::

climbOS tries to work with these limits. Visitors have limited patience and may leave, each finding is checked a second time against its evidence, and [every report lists questions only real customers can answer](/questions). None of that turns a simulation into a person. If you want to know how far to trust any tool of this kind on your own site, [compare it with a few people](/blog/checking-ai-tests-against-people). It takes about a week, and you’ll believe the result more than anything a vendor tells you.
