---
title: How to test an app store listing
description: What people see of your app before they tap, how to test the name and first screenshots cheaply, and how Apple’s and Google’s experiments work.
topic: simulated-visitors
search: app store listing optimization
short: Name, screenshots, store experiments
next: testing-subject-lines, too-little-traffic-to-ab-test
---
Test the parts people see in search results first: the icon, the name, the line under it and the first screenshots. Someone who scrolls past never opens your page, so a better paragraph in the description can’t reach them.

Do that in two rounds. Show the listing to a handful of people among its competitors to find what’s unclear. Then, if you have the traffic, let Apple’s or Google’s own experiments choose between the versions that survive.

## What you have to work with

| Part | App Store | Google Play |
|---|---|---|
| Name | 30 characters | 30 characters |
| Short line | Subtitle, 30 characters | Short description, 80 characters |
| Phone screenshots | Up to 10 | 2 to 8 |
| Long description | Only the start shows before “more” | Up to 4,000 characters |

These come from [Apple’s product page guide](https://developer.apple.com/app-store/product-page/), its [screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/), and Google’s help pages on [listings](https://support.google.com/googleplay/android-developer/answer/9859152?hl=en) and [preview images](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en). Check them before you design anything, because both stores adjust their rules.

Apple says that if you have no preview video, the first one to three screenshots appear in search results, depending on which way they’re turned. Those three pictures are an advertisement, whatever you meant them to be. Google may show screenshots in search and on its home page too.

## Look at yourself in a crowd

Take your phone, search for the phrase your users would type, and take a screenshot of the results. Not your app’s name: “split bills with friends”, or “bird song identifier”. If you’re not there yet, paste your icon, name and first screenshots into the picture with any image editor.

Show it to someone for five seconds and ask which app they’d tap. Then ask what they think yours does. Do this with five or six people who’ve never heard of it. Their choice isn’t a forecast, with so few of them. Their description of your app is what you’re after.

Listen for these:

- They describe a different app. The name or the first screenshot is misleading.
- They describe the category. “It’s a budget thing” means nothing sets you apart.
- They can’t read the words on the screenshot. At this size, neither can anyone else.
- They mention the rating before anything else. You may have a problem no listing will fix.

## The name and the line under it

Your name can be charming or it can explain itself, and in 30 characters it’s hard to do both. Let the second line do whatever the first doesn’t.

:::swap An invented app that identifies garden birds
Name: Warble | Name: Warble: Bird Song ID | Someone searching for bird song can see it’s relevant
Subtitle: Discover nature’s music | Subtitle: Hear a bird, learn its name | Says what you do and what you get
First screenshot: the logo on a sunrise | First screenshot: a phone naming a robin | Shows the moment people came for
Caption: The #1 app for bird lovers | Caption: Works without a signal | A fact, and a reason to pick it
:::

The last row has a rule behind it as well as taste. Google asks developers to [keep words such as “Best” and “#1” out of screenshots](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en), along with calls such as “download now”, and to limit captions to a fifth of the picture.

To check a name, say it to someone on the phone and ask them to type it into the store. If they misspell it, so will everybody who hears about you from a friend.

## The first three screenshots

Print them small, or shrink them until each is about the width of your thumb. Then ask what each one adds. A common set goes welcome screen, sign-up screen, settings. All real, and none is a reason to install anything.

Try to give each of the three a different question to answer. What is it? What will it do for me? Why this one? Put the app’s real screen in all of them, since people like to know what they’ll be looking at, and Google asks for the actual experience.

Watch out for the picture that depends on its neighbor. A panorama that runs across three screenshots looks lovely on your designer’s monitor and can become a slice of an elbow when only one is shown.

## Then the page itself

For those who do tap, have a person open your listing on their own phone and decide aloud whether to install it. Leave them alone until they’ve decided. You’ll hear what they check: how recent the reviews are, whether it costs anything, what the bad reviews say.

If your app has a subscription, notice when they find out. People who discover the price after installing tend to say so in a review.

Read the first sentence of your description too. Apple points out that it’s the one [people see without tapping for more](https://developer.apple.com/app-store/product-page/). If it begins “Welcome to the all-new”, you have a sentence to spare.

## Let the stores run the final

Both stores can split real visitors between versions, for free.

:::steps From a drawing to a decision
Clear out | Use the five-second test to drop anything people misread.
Pick a difference | Choose two versions that make different promises, and leave shades of blue for later.
Set it up | Use product page optimization at Apple, or store listing experiments at Google.
Wait | Leave it alone until the store reports a clear result or a tie.
Write it down | Note what you tried and what happened, including the losers.
:::

[Apple’s tool](https://developer.apple.com/app-store/product-page-optimization/) compares up to three alternatives with your current page and covers icons, screenshots and preview videos. A test can run for up to 90 days, and new pictures go through review first. Alternative icons have to be in the published app already. Apple suggests waiting for at least 90% confidence before acting.

[Google’s tool](https://support.google.com/googleplay/android-developer/answer/12053285?hl=en) tests up to two variants against the current listing and stops by itself after six months. It covers the icon, the feature graphic and screenshots, and localized experiments can include descriptions. Google recommends changing one asset at a time.

Neither tests your name. For that you have the people around you, and a bit of nerve.

## Do you have enough visitors?

Say 30% of the people who open your page install the app, and you’d like to notice a rise to 33%. With the usual rule of thumb, 16 × p × (1 − p) ÷ d², where p is the average rate and d the difference, you need:

16 × 0.315 × 0.685 ÷ 0.03² ≈ 3,800 visitors for each version.

An app with 100 page views a day would take about 77 days to give two versions that many. That fits inside Apple’s limit, barely. If you get 20 a day, skip the experiment, make the change that people understood better, and keep an eye on the installs. [Too little traffic](/blog/too-little-traffic-to-ab-test) has other ways to decide.

Simulated people can take part in the first round. In climbOS they [see your app among made-up ones](/test/listings-and-ai-answers), pick one and say why, which is handy for catching an icon that nobody can identify. The neighbors have drawn pictures, so yours stands out more than it would in the store, and the picks won’t predict your installs.

Come back to the listing whenever the app changes. An old screenshot of a screen you’ve since redesigned is a small untruth, and new users meet it in their first minute.
