---
title: Accessibility testing: what checkers can’t see
description: Automated checkers miss many barriers. How to test a page by hand with a keyboard, zoom and a screen reader, and when to ask disabled people.
topic: simulated-visitors
search: accessibility testing manual
short: Keyboard, zoom and screen reader
next: when-ai-assistants-visit, mobile-usability-testing
---
In 2017 the British government’s digital team built what it called the world’s least accessible web page. It had 143 deliberate barriers. The team then ran [10 free checking tools](https://accessibility.blog.gov.uk/2017/02/24/what-we-found-when-we-tested-tools-on-the-worlds-least-accessible-webpage/) over it to see what they’d catch.

:::bars Share of the 143 planted barriers found, in percent
Weakest tool | 17
Best tool, errors and warnings only | 37
Best tool, including its prompts to check by hand | 41
All ten tools together | 71 | 42 barriers were missed by every one
Source: [Government Digital Service, February 2017](https://accessibility.blog.gov.uk/2017/02/24/what-we-found-when-we-tested-tools-on-the-worlds-least-accessible-webpage/)
:::

The tools have improved since, and a page built to be terrible isn’t a normal page. But the reason for the gap hasn’t changed. A checker can see that a picture has a description. It can’t see that the description says “IMG_4471” in nicer words. W3C, which writes the accessibility guidelines, says that [human judgment is required](https://www.w3.org/WAI/test-evaluate/tools/selecting/), and that tools sometimes give false results as well.

You can do a useful part of the human half yourself in under an hour. Use one page that matters, such as your booking form.

## Run the checker first anyway

It’s quick, and it clears away the plain faults. There are usually some: WebAIM scans a million home pages each year, and in [February 2026](https://webaim.org/projects/million/) it detected failures on 95.9% of them. Pale text was the most common, followed by pictures with no description and form fields with no label.

Fix what it finds. Then close it, because a clean result is where the rest of this post begins.

## Put the mouse in a drawer

Load the page and press Tab. Something should light up. Keep pressing, and follow the highlight.

You’re looking for four things. Can you always see where you are? Does the order make sense, or does it jump from the menu to the footer and back? Can you reach and operate everything a mouse can? And can you get out again? A pop-up you can enter but not leave is called a keyboard trap, and it ends the visit.

Use Enter for links, Enter or Space for buttons, the arrow keys inside lists and groups of options, and Escape to close things. WebAIM has [a table of the expected keys](https://webaim.org/techniques/keyboard/). In Safari on a Mac, you may have to [switch on Tab for links](https://webaim.org/articles/voiceover/) in the settings first, or you’ll think your site is broken when it isn’t.

Now finish the task. Pick a date, choose a size, submit the form with a mistake in it. Calendars and custom menus are where it usually goes wrong, since somebody drew those by hand.

## Make it big

Two checks, with different purposes.

Set the browser’s zoom to 200%. The guidelines ask that [text can be doubled in size](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html) without losing content or function. Look for words cut off, prices sitting on top of each other, and a sticky header that has taken over half the window.

Then go to 400% in a window 1,280 pixels wide. That leaves the page [the equivalent of 320 pixels](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), about the width of a small phone. Ordinary text should rearrange into one column. If you have to scroll sideways to finish each sentence, so does everybody who works this way all day. Things like maps and large tables are allowed to be wider.

Do it on a phone as well, by raising the text size in the phone’s own settings. Plenty of people who’d never call themselves disabled have done that.

## Listen to it

This is the check people put off. It’s awkward for the first ten minutes, and then you hear your page read “button, button, link, image” and you understand the problem better than any report could explain it.

On an iPhone, [turn on VoiceOver](https://support.apple.com/guide/iphone/turn-on-and-practice-voiceover-iph3e2e415f/ios) under Settings, Accessibility. Use its practice screen first, because it changes how touching the screen works. [Swipe right to move to the next item and double-tap to press it](https://support.apple.com/guide/iphone/use-voiceover-gestures-iph3e2e2281/ios). Learn how to switch it off before you switch it on.

:::steps Ten minutes with a screen reader
Close your eyes | Swipe through the top of the page and say what this site is for.
Jump by headings | Move from heading to heading, and see if they work as a table of contents.
Find the main button | Check that its name makes sense without the words around it.
Fill in one field | Hear whether you’re told what to type before you type it.
Make a mistake | Submit the form and find out if anything is said at all.
:::

Headings deserve the attention. In [WebAIM’s survey of 1,539 screen reader users](https://webaim.org/projects/screenreadersurvey10/), from the winter of 2023 to 2024, 71.6% said they go through the headings first to find something on a long page. The same people named bot checks as the most troublesome thing on the web, followed by menus and dialogs that behave unexpectedly.

The mistake at the end is my favorite check on the list. Many forms turn a field’s border red and leave it there. Someone listening hears silence, presses the button again, and hears silence again.

## Read it for sense

The last part needs no equipment. Read the page and ask what a rule can’t.

- Does each picture’s description tell you what the picture is doing there? “Two people shaking hands” is accurate, and no use if the picture shows how to hold the tool.
- Would “click here” mean anything in a list of links read on its own?
- Does an error explain what to do, or only that you failed?
- Are instructions given before they’re needed?
- Is anything explained by color alone, such as “fields in red are required”?

W3C’s [Easy Checks](https://www.w3.org/WAI/test-evaluate/preliminary/) covers much of this ground with pictures and is a good thing to hand to a colleague. It also warns that a page can appear to pass and still have serious barriers.

## What you still won’t know

An hour with a screen reader makes you a beginner with a screen reader. People who use one every day are faster and have their own shortcuts, and they give up at different points. So bring some in, and pay them. W3C’s advice on [involving users](https://www.w3.org/WAI/test-evaluate/involving-users/) is to repair the obvious barriers first, so that the session is spent on things you couldn’t have found, and to remember that one person’s experience doesn’t stand for everyone with the same disability.

Software agents don’t fill this gap either. Researchers who recorded 16 people, half of them blind or with low vision, [set an AI agent the same 60 tasks](https://arxiv.org/abs/2602.09310). It managed 78% in its normal mode, 42% with only a keyboard and 28% with a magnifier, and it didn’t reflect how people really use those tools. climbOS has [visitors with access needs](/people), such as low vision, and you can add someone who uses a screen reader. They can point out plain faults. We wouldn’t call that an accessibility test, and you shouldn’t either.

If your site has to meet a legal standard, none of the above shows that it does. That takes a full review against the guidelines, and a lawyer can tell you which rules apply to you.

:::check Write these down for each page you test
The task you tried, and whether you could finish it without a mouse.
The first place where the highlight disappeared or jumped.
What broke at 200% and at 400%.
Every button or field whose spoken name made no sense.
What you heard after submitting a form with a mistake.
:::

Give that list to whoever maintains the site, with the page address and the steps that led to each fault. “The calendar can’t be opened with the keyboard” is something a developer can start on this afternoon.
