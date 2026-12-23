---
title: Can a chatbot review your website?
description: What a chatbot can judge from a screenshot of your website, what it can’t see, and a prompt that gets fewer generic answers out of it.
topic: simulated-visitors
search: chatgpt review website
short: A screenshot, a prompt, and the limits
next: landing-page-review, what-is-ai-user-testing
---
Yes, for the words, and with supervision. Paste a screenshot or a page of text into ChatGPT or a similar assistant and it will tell you what it thinks you sell, which sentences are vague and what seems to be missing. That’s useful, and it takes two minutes.

It’s a poor judge of whether your website works. From a picture, it can’t know that the menu sticks or that the form throws away everything after an error. It will give you advice about those things anyway, in the same confident tone.

## A test from 2023, and its age

In October 2023, the research firm Baymard [gave a chatbot screenshots of 12 shopping pages](https://baymard.com/blog/gpt-ux-audit) and asked what could be improved. Then its staff compared the answers with those of six trained reviewers, who had spent between two and ten hours on each page.

:::bars How the chatbot did in 2023, in percent
Suggestions that held up | 20 | the other 80% were useless or harmful
Problems found, of those visible in the picture | 26
Problems found, of those on the live page | 14 | much of a page can’t be seen in a picture
Source: [Baymard Institute, October 2023](https://baymard.com/blog/gpt-ux-audit)
:::

Two cautions. The model Baymard used is long out of date, and Baymard sells reviews of shopping sites, now including an automated one. In [a later article](https://baymard.com/blog/ai-heuristic-evaluations) it puts public tests of newer tools at 50% to 75% accuracy. The tests aren’t directly comparable, but if that range is right, somewhere between a quarter and half of the advice is still wrong.

The mistakes are instructive whatever the year. The chatbot told all 12 sites to become mobile friendly, though it had only been shown the desktop version. It recommended features that were already there. This is what advice looks like when it comes from having read a thousand articles about websites and hardly having looked at yours.

## What it can judge from a picture or a text

Ask it about meaning. A chatbot has read more plain English than any of us, and it doesn’t know your business, which for once is an advantage.

- What does this company sell, and to whom?
- Which sentence could appear on any competitor’s site?
- What would a buyer still need to know before paying?
- Do the headline and the button promise the same thing?

If it gets the first one wrong, take that seriously. It had every word on the screen in front of it, and more patience than a visitor will have.

It’s good for grammar, for consistency between pages, and for turning a paragraph of company language into something you’d say across a counter.

## What a picture hides

Everything that happens after a click is out of reach: errors, loading, menus, what the basket does when you go back. So is anything below the edge of the screenshot. The assistant may also misread what it’s given. OpenAI’s own notes on [image input](https://help.openai.com/en/articles/8400551-chatgpt-image-inputs-faq) say that images are resized before they’re analyzed, that locating things precisely is difficult and that counts can be approximate. Small gray print on a tall screenshot is asking for trouble.

Pasting a web address instead has its own problem. Depending on the assistant and its settings, it may read the page’s text, search for your company, or look at an old copy, and you often can’t tell which. Ask it to quote the first sentence and the last one. If they’re wrong, so is the rest.

And it can’t tell you what your customers do. “Users will find this confusing” is a guess about people it hasn’t met.

## A prompt that behaves better

“Review my website” invites a list of twenty tips that would suit any website. The version below gives the assistant a reader to be, asks for evidence and allows it to find nothing. Send it with one screenshot of a phone screen, at full size.

> You have never heard of this company. You arrived from a search for [what they searched for] and you want to [what they want]. Look only at this picture.
>
> First: in one sentence, what is this page offering, and to whom?
>
> Second: what would you do next, and which words made you choose that?
>
> Third: list up to three things that would make you hesitate. For each, quote the exact words or describe the exact spot. If you can’t point to it, leave it out.
>
> Fourth: what would you need to know that isn’t on this screen?
>
> Don’t give general advice. Don’t comment on anything the picture can’t show, such as speed or what happens after a click. If you find fewer than three problems, say so.

Run it three times in new chats. Points that come up each time are worth a look. Those that appear once are often filler.

Then ask one more question, which people tend to skip: “Which of these are you least sure about?” It won’t give you a real probability, but it often gives up the weakest item on the list.

## Sorting the answers

Before you change anything, put each suggestion through this.

:::check Keep a suggestion only if
It points to words or a place you can find on your page.
You can say what a visitor would fail to do because of it.
The thing it wants added isn’t there already.
It would be bad advice for at least some other websites.
:::

The last line gets rid of a remarkable amount. “Add social proof” and “use a clear call to action” suit everybody, so they can’t have come from looking at your page.

Don’t feed the assistant its own suggestion and ask if the page is better now. It will nearly always say yes.

## When you need more than a picture

If your worry is the wording, the chatbot and a colleague will take you a long way. Our [review for landing pages](/blog/landing-page-review) gives you an order to work in.

If your worry is that people get stuck, somebody has to use the site. Watch a friend do it on their phone. Tools with simulated visitors, [ours included](/test/websites), open the page in a real browser and press the buttons, so they can see what follows a click. They’re built on the same kind of AI as the chatbot and [share some of its weaknesses](/blog/what-simulated-visitors-get-wrong), agreeableness among them.

And if you already know that people leave on the delivery page, you don’t need a review at all. Go and look at the delivery page.
