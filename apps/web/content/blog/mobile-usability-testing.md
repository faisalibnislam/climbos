---
title: Mobile usability testing with the phone you own
description: Test your website on the phone in your pocket: thumb reach, keyboards, sunlight, large text and slow networks, with a pass that takes about an hour.
topic: websites
search: mobile usability testing
short: An hour with your own phone
next: how-slow-is-too-slow, forms-people-finish, dead-clicks
---
You can do a useful mobile test with one ordinary phone, one hand and a walk around the block. Pick the thing most visitors come to do, do it from start to finish on the phone, and make conditions gradually worse: one thumb, bright light, large text, a poor signal. Note each point where you slow down.

The preview in your computer’s browser is no substitute. Google’s own documentation for Chrome calls its phone view a [first-order approximation](https://developer.chrome.com/docs/devtools/device-mode), and says the page isn’t running on a phone at all. It’s fine for checking a layout. It can’t show you a keyboard covering the button you need.

## Set the phone up like a stranger’s

Your phone knows you. It’s signed in, it has your address saved and it has already downloaded your logo. Open a private window, turn off Wi-Fi, and close the site’s app if you have one.

Then come in the way visitors do. Send yourself the link from your newsletter or search for what you sell, and tap that. Links opened inside a social media app use that app’s built-in browser, where a payment button or a sign-in can behave differently, so try that route too if you get visitors from there.

## One thumb

Steven Hoober watched people use phones on streets, trains and in cafés, and [logged 1,333 observations](https://www.uxmatters.com/mt/archives/2013/02/how-do-users-really-hold-mobile-devices.php). Of the 780 who were touching the screen, about half were using one hand.

:::bars How people held their phones, in % of 780 people touching the screen
One hand | 49
Cradled in one hand, touched with the other | 36
Two hands | 15
Source: [Steven Hoober, UXmatters, 2013](https://www.uxmatters.com/mt/archives/2013/02/how-do-users-really-hold-mobile-devices.php)
:::

Phones have grown since 2013, so don’t lean on the exact shares. Hoober also took back the famous picture of a “thumb zone” that came with that work. His [later writing](https://www.uxmatters.com/mt/archives/2017/03/design-for-fingers-touch-and-people-part-1.php) says people shift their grip all the time, prefer to touch the middle of the screen, and are least accurate in the corners.

So you don’t need to drag every button to the bottom. Do this instead: hold the phone in the hand you don’t normally use and complete the task. Whenever you miss, note what you hit by accident. Small targets near an edge, and two links stacked close together, cause most of it.

For a number to give a developer, the accessibility guidelines ask for targets of [at least 24 by 24 CSS pixels](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), or enough empty space around smaller ones. That’s a floor. The cross that closes your pop-up deserves more.

## The keyboard

Tap into every field on the site and look at two things: which keyboard comes up, and what it covers.

A phone number field should bring up digits, and an email field should offer the @ sign. If you get the full alphabet for a card number, the field is missing a line of code. Your developer will know it as [the inputmode attribute](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inputmode) or the field’s type.

Next, with the keyboard still open, try to go on. Can you see the field you’re typing in? Can you see the error message, if there is one? Is the button behind the keyboard, and does anything tell you so? Turn the phone sideways and check again, since hardly any screen is left in that position.

Watch for words the phone “corrects”. If your last name isn’t in a dictionary, you already know this one.

## Sunlight and big letters

Go outside. Set the brightness where it normally is, stand in the sun and read a product page aloud, including the price, the small print and the hints inside form fields. Whatever you skip because you can’t make it out goes on the list.

Then go into the phone’s settings and make the text much larger. Many people over fifty have it that way permanently, and they never think of it as an accessibility feature. Accessibility guidelines say text should scale to [200% without losing content or function](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html). What tends to break is a button whose label no longer fits, a price that slides under a picture, or a menu whose last item has dropped off the bottom.

## A bad connection

Take the phone somewhere the signal is poor: a basement, a lift lobby, the back of a supermarket. Load the page you care about and count aloud until you can read something. Count again until you can press something. They’re often different numbers.

Now press a button and watch what tells you it worked. On a fast connection you never see the state in between, so nobody on your team may know that yours has none.

While you’re waiting, notice whether the page jumps. A banner that arrives late and pushes everything down makes you tap the wrong thing, and it only happens to people on slow connections. [How slow is too slow](/blog/how-slow-is-too-slow) has the thresholds and what to do about them.

:::steps The hour, in order
Arrive | Come in from an email or a search result in a private window, on mobile data.
Finish the task | Use one thumb, in the hand you don’t normally use, and write down each miss.
Fill the form | Open every field and look at the keyboard and what it hides.
Go outside | Read the prices and small print in daylight.
Make it hard | Set large text, find a weak signal and do the task once more.
:::

## Take screenshots as you go

A list that says “checkout bad on phone” helps nobody next week. Take a screenshot at each stumble, and at the end put them in order with a few words each: what you tried, what happened. Screen recording is built into most phones and is better still for anything that moves.

Sort them by what they cost. Something that stopped you goes first. Something that made you press twice comes after that, and matters more when it’s on the way to paying. Things that were merely ugly can wait.

## Someone else’s phone

You have one phone, and you know the site. Both are limits. After fixing your own list, ask two people to do the same task on theirs, ideally one with the other operating system and one with an old or cheap model. Sit where you can see the screen and don’t help. When their thumb hovers, wait.

:::note When it isn’t your phone
Ask before you look on, and let them use a private window. Their messages will pop up, and so will saved addresses and cards.
:::

Your statistics will tell you which screen sizes and browsers your visitors use, and if there’s one you can’t lay hands on, a service that rents out real devices can fill the gap. For a second opinion on the journey itself, you can include [simulated people](/people) with weak eyesight or little patience in a test. They won’t feel the sun on the screen, though. That part’s yours.
