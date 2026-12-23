---
title: When AI assistants visit your website
description: What an AI agent reads on your pages, why unlabeled buttons stop it, which bots you can turn away, and how to check your site by hand.
topic: simulated-visitors
search: ai agents website
short: What agents read, and what blocks them
next: accessibility-beyond-the-checker, what-ai-says-about-you
---
Someone asks an assistant to find a dentist with a free slot on Friday. The assistant opens four websites. On yours the calendar is a picture, the phone number is part of a banner, and the “Book” button is a colored box with no name. It reports back about the other three.

You can’t control which assistants come, but the things that help them are familiar: real text, buttons that say what they are, and forms with labels. Those also help people, which makes this one of the few pieces of advice about AI that won’t look silly in two years.

## Three ways of looking at a page

Google’s guide for developers says that agents can [take in a site in three ways](https://web.dev/articles/ai-agent-site-ux). They look at a picture of the rendered page. They read the HTML. Or they use the accessibility tree, a list the browser keeps of everything on the page that has a role and a name, originally for the benefit of screen readers.

Many combine them. A button drawn as a styled box may pass in the picture and be absent from the tree, so the agent sees something it can’t identify.

The same guide suggests practical repairs. Use proper buttons and links. Tie each label to its field. Don’t lay invisible layers over things people are meant to press. Keep the main button in the same place from one product to the next.

:::swap The same page, easier to read by software
A box styled to look like a button | A real button that says “Book an appointment” | It has a role and a name
Opening hours inside a photo | Opening hours as text | It can be read, copied and translated
“Click here” | “See prices for repairs” | The link makes sense on its own
A gray hint inside the field as its only label | A label above the field, tied to it | It’s still there after typing starts
:::

## Which visitors are which

The word “bot” covers visits with quite different purposes, and it pays to separate them before you block anything. Some collect text for training models. Some build a search index. Others fetch a page because a person has just asked a question.

| Name in your logs | What its owner says it’s for |
|---|---|
| GPTBot | Collecting pages that may be used to train OpenAI’s models |
| OAI-SearchBot | Showing sites in ChatGPT’s search answers |
| ChatGPT-User | Visits started by a person using ChatGPT |
| PerplexityBot | Showing and linking sites in Perplexity’s results |
| Google-Agent | Agents on Google’s systems acting on a person’s request |

The first three are described on [OpenAI’s page about its crawlers](https://developers.openai.com/api/docs/bots), the others by [Perplexity](https://docs.perplexity.ai/guides/bots) and [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers). These lists change, so check the originals before you edit anything.

Your robots.txt file can treat them separately. If you’d rather not contribute to training but do want to appear in ChatGPT’s search, turn away GPTBot and allow OAI-SearchBot. OpenAI says a site that opts out of the second won’t be shown in its search answers.

For visits that a person has started, the file counts for less. OpenAI says its rules may not apply to those, and Google and Perplexity say theirs generally ignore them. In any case, robots.txt is a request. [Google’s own documentation](https://developers.google.com/search/docs/crawling-indexing/robots/intro) advises a password for anything that has to stay private.

## Where they get stuck

Some blocks are deliberate and right. A bot check on your login page is doing its job. Others are accidents, usually set up years ago by someone who has left:

- a security service that challenges every visitor it doesn’t recognize, including on the opening hours page
- a cookie notice that covers the page and has no working “no” button
- prices that load only after the visitor has scrolled or picked a region
- a calendar that needs a mouse to drag across dates

Ask whoever runs your hosting what gets challenged, and where. You may decide that public pages should be open and that anything involving an account shouldn’t. That’s a reasonable place to draw the line.

:::note Don’t let a page speak for its visitors
Text on a page can try to give orders to an agent. In [one benchmark from late 2025](https://arxiv.org/abs/2512.23128), six models were led astray in 25% of tasks on average. If strangers can post reviews or comments on your site, remove hidden or odd instructions as you would remove spam, and never plant any yourself.
:::

## Check your own site without any AI

Begin with the keyboard. Put the mouse aside and try to do the main thing your site is for, using Tab, Enter and the arrow keys. Where you get stuck, software that depends on the page’s structure may get stuck too. It’s no exact stand-in, but it finds the worst faults in a few minutes.

Next, look at the tree. In Chrome, open the developer tools, select your main button and find the Accessibility panel. It shows the element’s name and role. “Button, Book an appointment” is what you want. If the name is empty, send your developer a screenshot of that panel. It says everything they need.

Then select all the text on the page, copy it, and paste it into a blank document. Read what’s left. Are your prices there? Your address, your opening hours, what you actually sell? Anything that vanished was in a picture, or arrives some other way that not every visitor waits for.

Finally, ask an assistant to do the job. “Find out what a boiler service costs at this company and when they could come” is a good request, with your address attached. Stop it before it books. Read how it describes the trip, and treat its complaints as leads to check, since assistants also make mistakes that have nothing to do with you.

## Special files for AI

You’ll be offered files, tags and plug-ins that promise to make a site visible to AI. Google’s position on its own search is that you need [no new AI text files or special markup](https://developers.google.com/search/docs/appearance/ai-features) to appear in its AI features. The page has to be indexed and allowed to show a snippet. Other companies may come to different arrangements, so ask any seller which assistant reads the file, and where that company says so.

## Decide what an agent may finish

It’s worth ten minutes to think about the last step. If an assistant fills in your booking form for someone, are you content to receive it? What if it picks the wrong branch? A confirmation page that repeats the date, the place and the price in plain text protects the customer whether a person or a program pressed the button, and so does a cancellation link that works.

Visits by agents acting for a buyer are a different matter from [simulated visitors](/how-it-works), which come to test the site and are stopped before they order anything. They do trip over some of the same things. If a nameless button defeats one, look at your logs before assuming that it never bothered anyone else.
