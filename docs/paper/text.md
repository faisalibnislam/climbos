# Abstract

climbOS sends simulated people through a website, an email, an ad, a document or another piece of work before real people see it. Each simulated person has an age, a job, a device, a level of English and ten behavioral settings. A language model plays the person inside a real web browser. It sees screenshots, chooses one action at a time and says what the person would mutter. Program code, and not the model, decides how long the person's patience lasts, stops them from buying or sending anything, and counts what happened. A second set of model calls writes a report, checks each problem against the screens it names, and proposes a fix.

This paper describes the whole platform as it stood on December 24, 2026: 22 kinds of test, {n} ready-made people, the way a visit is played, the way a report is made, and the tools around it. It explains the reasons behind the main design choices and compares them with published research on simulated users. It also reports an internal audit of the same month, which found 143 weaknesses. The most common one was that the system blamed the tested website for things the test itself had caused.

The paper makes no claim that simulated people predict what real people will do. climbOS has not yet been compared with real participants, and this is its most important gap. The last chapters list the known limits, the plan for the coming months and the questions on which outside reviewers can help most.

# For reviewers

## What this paper is for

You are asked to read this as a critic. The aim is to find what is wrong, missing or unclear in the product, and to hear what would make it more useful. Comments on the writing are welcome, but the product matters more.

No knowledge of programming or statistics is needed. Terms that may be unfamiliar are explained in the glossary at the end. If you have half an hour, read Chapters 1, 3, 9 and 11, then the questions in Chapter 12.

## How to read the status of a feature

climbOS is young, and parts of it are at different stages. The paper uses three words for them:

- **Live** means that it runs on climbos.app today. Unless the text says otherwise, a feature is live.
- **Built** means that the code is written and tested by programs, but isn't on climbos.app yet.
- **Planned** means that the design is agreed or proposed, and the work hasn't been finished.

"Live" doesn't mean "proven". Many of the newer kinds of test have been checked by automatic tests and by hand with a stand-in for the model, and have had few or no paid runs with a customer's own material.

# Introduction

## The problem

Most teams learn what is wrong with a website, an email or a proposal after it has gone out. The usual ways to learn it earlier all have a price. Watching real people use a site takes days to arrange and costs money for each participant. An expert review depends on the expert. Analytics show where people leave, though not why, and only once there is enough traffic. An A/B test needs even more traffic and answers one narrow question at a time.

Small teams therefore often publish without any test. Agencies face the same problem many times over: they have to defend a design to a client, and "we think it's clear" is a weak argument.

## The idea

Language models can now look at a screenshot, understand it and decide what to do next. If a model is told that it is a 63-year-old retired bus driver with little patience and a dislike of jargon, it can go through a website and say where that person would struggle. It can do so in minutes, at any hour, as often as needed.

The idea is attractive and easy to do badly. A model that is simply asked to "act like a customer" explores every page, understands every word, forgives every fault and finds something polite to say. climbOS is built around the ways in which a capable model differs from an ordinary person, and most of its design consists of limits placed on the model.

## What climbOS is

climbOS is a web application at climbos.app, owned by Space Cherries LLC. A customer says what to test and who should see it. climbOS plays the visits on its own servers and delivers a report with a grade, the problems in order of importance, a proposed fix for each, and a replay of every visit.

It is meant for four groups:

- marketing teams who want to try a message before they send it,
- owners of online shops and small businesses who have no researcher,
- agencies who have to show clients why something should change,
- product and design teams who want an early opinion between rounds of real research.

At the time of writing it is open by invitation. Public sign-up and payment are planned.

## Four situations

**A shop before a sale.** The owner has a new page for the holidays. She sends ten online shoppers through it with the task of finding a present for less than $20, and names the basket page as success. Seven get there. The report shows that the other three stopped at the same filter on a phone.

**A marketer with two subject lines.** He tests a newsletter with twenty readers. Few of them open it, and the report quotes what they thought of the subject line in the list. He lets climbOS write an alternative and tests both with the same readers and the same inbox.

**An agency with a doubtful client.** The client loves the big animation on the home page. The agency tests it with people of different ages and shares a report under its own name. The client can open each visit and see where people waited.

**A founder with a proposal.** Before sending it, she has it read by people with a say in buying at companies like the one she hopes to win. The report lists the worries of a finance lead and of a technical lead separately.

These situations are typical examples and not customer stories.

## What it is not

climbOS doesn't forecast sales, open rates or conversion. It doesn't replace research with real people. It finds places where a page or a text is likely to confuse, bore or worry somebody, shows the evidence, and leaves the decision to a person. The reports say so, and Chapter 9 explains why.

# Background

## Usability testing with few people

In a classic usability test, a handful of people try to complete tasks while thinking aloud, and a researcher notes where they get stuck. Nielsen and Landauer (1993) modeled how the number of problems found grows with the number of participants, and their work is the origin of the advice that a few participants find most of the common problems. The value of such a test lies in seeing what happens and hearing why. It doesn't measure how many people in the whole population would have the problem.

climbOS takes this tradition as its model. It produces observations and reasons from a small group, and counts are always shown out of the number of simulated people who took part.

## Simulated people

Research on language models as stand-ins for people has grown quickly. Argyle et al. (2023) showed that a model given the backgrounds of survey participants could reproduce some patterns in their answers. Park et al. (2023) let simulated characters live in a small virtual town and found their behavior believable. Later work by Park et al. (2024) compared simulations of 1,052 real adults with those adults' own answers. Simulations built from demographic facts alone reached 60.4% accuracy on held-out survey questions, and simulations built from long interviews and surveys together reached 72.8%, against 79.5% for the participants when they answered the same questions again.

The same field has documented serious faults. Models tend to flatten groups into types (Wang et al., 2024) and to write marked and stereotyped descriptions of minorities (Cheng, Durmus & Jurafsky, 2023). How the person is described in the prompt changes the results considerably (Lutz et al., 2025). Different simulated people can collapse into the same voice (Xiao et al., 2026).

## Simulated users of websites

Several research systems send simulated users to websites. UXAgent generates large numbers of simulated users and lets researchers interview them afterward. Sixteen UX researchers praised the idea and raised concerns about how it would be used (Lu et al., 2025a). AgentA/B applies the approach to A/B tests (Lu et al., 2025b). SimAB was tested against 47 past A/B tests with known outcomes. It picked the right winner in 67% of them, and in 83% of the cases where it was confident (Rieder et al., 2026).

Other findings are a warning. In twelve real first-click tests with 3,431 people, the clicks of a GPT model were distributed differently from the real ones in 53% of the tasks (Kuric et al., 2026). A comparison with 451 real people found that simulated users are too cooperative, too uniform in style and lacking in realistic frustration (Zhou et al., 2026). Zerhoudi (2026) showed that agreement between simulators can hide an error they all share, although such errors partly cancel when two versions are compared with each other. Baymard Institute asked a general model to audit twelve web pages and judged about 80% of its suggestions to be wrong (Holst, 2023). Nielsen Norman Group advises using synthetic users to form ideas and not as a substitute for real ones (Moran & Rosala, 2024).

## What climbOS takes from this

Five decisions follow from the literature:

1. Describe behavior before identity. What a person does with a screen is told in detail, and gender and income are never told.
2. Put limits in code. Patience, safety and counting are not left to the model.
3. Record actions, and trust them more than opinions.
4. Make every claim in a report point to a step that can be opened and checked.
5. Say plainly what the result can't show.

# The platform at a glance

## One test from start to finish

{F:flow} shows the path of a test. The customer first chooses the type of test and gives climbOS the thing to be tested, such as a web address, an email file or a PDF. Then they choose who will see it and how many people take part. The last step shows an estimate of the cost, a limit that the test can't pass without asking, and the button that starts it.

FIG:flow|The path of one test

A server opens the material in a real browser and takes its measurements. The model reads the page and writes a short answer key: what this is, who it is for, and which one to three things matter most on it. Each simulated person receives a reason to be there. The visits are then played, up to four at the same time. When they are over, the model writes the report from the records, a second look checks each finding, and code works out the grade.

A full test usually takes between 10 and 40 minutes. The customer can watch each visitor's latest screen, words, mood and remaining patience, and can pause or stop the test.

## Kinds of test

There are 22 kinds of test. {T:kinds} groups them by the place in which people meet the material. That place matters. An email is judged in an inbox among other emails, and an ad among other ads, because the first question in real life is whether anyone notices.

TAB:kinds|What can be tested, and where people meet it

Several of these can be combined. An *ad to page* test sends the people who tapped an ad on to its landing page. A *campaign* test follows the same people from an ad to a page to a series of emails, and shows where they were lost.

## Sizes of a test

- A **full test** uses 1 to 50 people from one group, and up to six groups at once.
- A **quick check** uses three people and gives a one-page answer.
- A **comparison** shows two or three versions to the same people, or sets a site against a competitor's.
- A **confirmed test** sends a second group of three people after the first. The report marks the problems that both groups met.

# What can be tested

## Websites

A website test opens the live site. Visitors can be sent in three ways. In a *motivation driven* visit, which is the default, each person gets a reason of their own to look at the site. In *blind exploration* they are told nothing about it. In a *task driven* visit they have something to get done, and the customer can name a page or words that prove success. climbOS then sees for itself who got there and doesn't rely on what visitors say.

A site can be tested while signed in. The customer signs in through a browser window on climbOS's server, and the session is stored encrypted for 90 days. A test can also include trial conditions such as a slow connection, larger text, a second visit or an interruption. Such a test gets no grade, because it was made harder on purpose. A translated site can be read by people whose first language it is, who quote the lines that sound translated.

## Pages and prototypes

A *page* is a text, a PDF or a picture shown as one plain page. It suits drafts that aren't on the web yet. A *prototype* is either a set of uploaded screens or the public link of a design tool. The share link is played in the design tool itself, and climbOS keeps visitors from signing in, commenting or asking for access.

## Emails

Newsletters, cold emails, press releases, product emails and sequences of three to seven emails are tested in an inbox with eight other made-up emails. The customer can upload the email as a file, paste it, or give the link of its web version. Readers see only what a real inbox would show: the sender, the subject line and the preview. They decide whether to open it. climbOS counts who opened it, clicked, replied, deleted it, unsubscribed or reported it as spam.

A mass email contains blanks such as "Hi (first name)". Sending tools fill them in for each receiver. climbOS now does the same for each reader: their own name, a made-up company, their job and their town. The sender's own blanks, such as a personal opening line, are written for each reader before the test starts. This part is built and not live yet.

Free checks look at the technical side as well: whether the sender's domain is set up correctly (SPF, DKIM, DMARC and MX records), the links, the tracking, the size, the way to unsubscribe and words that spam filters distrust.

## Ads, posts, banners and profiles

A *search ad* is shown on a results page with three rival ads and eight other results. The system builds the ad from the customer's headlines and descriptions, as an ad platform would, so different people see different combinations. *Social ads and posts* appear in a feed among made-up posts. The customer can choose a photo, video, work, short text or general feed. *Banners* stand on an article page. A *profile* is the page of a person or company on a social network.

Viewers aren't told which post or ad is being tested until their visit is over. The opinion of someone who never noticed the ad isn't counted, and when too few people notice it, the report leads with that and gives no grade.

## Documents and job posts

Decks, proposals, one-pagers, case studies and lead magnets can be uploaded as PDF, PowerPoint or Word files. Readers go through them slide by slide or page by page and stop when they have had enough. The report shows where they stopped, what they remembered and, for proposals, which worries each role at the table had. A *job post* sits on a made-up job site among other posts. The report shows who would apply and who passed, and why.

## Listings, AI answers, brand voice and support replies

An *app listing* or a *video* (its title and picture) stands on a shelf with others. An *AI answer* test asks Claude, with web search, the questions that buyers would ask, and counts how often the customer's brand is named and what is said about it. A *brand voice* test shows several pieces of one company's writing and asks which one sounds as if somebody else wrote it. A *support reply* test lets the person who asked the question read the answer.

## Why the surroundings are made up

An inbox, a feed or a results page needs other content around the tested item. climbOS uses made-up senders, businesses and people for it, for two reasons. Real brands would influence the visitors through what the model knows about them, and using them without permission would be wrong. The other results on a search page are written for each search. The other emails, posts and articles come from a fixed collection, so two tests can meet the same neighbors.

This choice has a cost. The other posts and emails are in English even when the tested one isn't, and they don't follow the news or the season. Both points are on the list of known weaknesses.

## Types that are planned

The next group is designed and partly built. It covers job applications, CVs and portfolios; product ideas, names, slogans, offers, price lists, packaging and menus; and everyday texts such as an important message, a speech, a fundraiser or an invitation. The same change removes the need for a website: a project can then be a website or simply a name, such as "Job search". A test of a CV or an application will ask for the job post as well, since a recruiter can't judge a CV without knowing the job.

# The simulated people

## What describes a person

A simulated person is a list of settings. Some of them are told to the model as sentences, some change the browser, some feed the patience counter, and some are used only to sort results in the report. {T:person} gives an overview.

TAB:person|What describes a simulated person, and where it is used

The ten behavioral settings are scores from 0 to 100. The model never sees the number. Each score is turned into one of four sentences. For reading, the lowest band says "You read headlines and buttons only", and the highest says "You read carefully, small print included". Sentences are used because "reading: 23" means nothing definite to a model, while a described habit does.

## Why gender and income are left out

A person's gender, income and appearance are never told to the model. Research shows that models fill in such facts with stereotypes. climbOS stores them so that reports can be checked for differences between groups, and warns that such differences are the ones most likely to be a stereotype. Religion and schooling are treated in the same way. A habit that is linked to belief, such as not eating pork, is told only when the test is about food, and only as a habit.

## Access needs

Six access needs can be chosen: low vision, color blindness, dyslexia, limited hand movement, using only the keyboard, and using a screen reader. They change what happens and are more than a description. A visitor with low vision sees a zoomed page. A color-blind visitor sees the page in altered colors. The clicks of someone with limited hand movement land slightly beside the target. A keyboard user can't click at all. A screen reader user gets no picture and hears only what a screen reader would announce, taken from the page's own structure.

## The ready-made population

climbOS has {n} ready-made people. The first {base} are in fifteen groups, among them everyday people, online shoppers, working professionals, small-business owners, parents, students, people over 65, people with access needs and journalists. A further 1,200 live in twelve countries, with 100 people for each: the United States, Canada, the United Kingdom, Australia, India, Bangladesh, Singapore, the United Arab Emirates, Germany, Brazil, Nigeria and Japan. These follow public statistics for age, place, language, phone use and religion as closely as groups of 50 allow.

Together they live in {countries} countries and have {languages} first languages. Their ages run from 18 to 92. {needs} of them ({needsp}%) have an access need, and {phone}% use a phone. {F:people} shows the mix. For any other country, climbOS plans a group from the same kind of statistics and the model writes the people.

FIG:people|The {n} ready-made people by age, level of English and access need

An earlier internal study found a weakness in the first {base} people: in most groups the behavioral settings rose and fell together, so that patient people were also always calm and careful. Those groups have since received new settings that vary independently, and every group is now checked for this.

## How people are written from statistics

A group for a country starts as a plan and not as a text. A program reads public figures for the country and draws up fifty rows. Each row holds an age, a gender, a kind of place, a region, languages, a device and ten behavioral scores, and together the rows follow the country's figures as closely as fifty people can. The scores are spread separately, so that being old says nothing about being slow with technology.

Only then does the model write. It gives each row a name, a job, a household and a short temperament, and it can't change what the row decides. Another check removes descriptions that rest on a stereotype or that mention faith where it has no place. The sources are kept with each country's file.

The method has a limit. The figures describe the country, and nobody has checked whether the fifty people behave like people from that country.

## Your own people

A customer can describe an audience in a sentence and let the model write it, edit every field by hand, or upload a table of their real visitors from an analytics tool so that the group matches it. They can ask one visitor or all of them a question after a test. A website can also have a *panel*: the same people return for later tests and remember one line about each earlier one. This makes it possible to ask whether a change helped the same people.

## Pictures

Every person has a portrait. All of them were made by AI, and reports say so. A portrait makes a list of visitors easier to follow. It has no effect on the visit, because the model is never told what the person looks like.

# How a visit is played

## The browser

A website visit runs in a real browser with the engine used by Safari, on a screen of 1,280 by 800 points for a laptop or 390 by 844 for a phone. The visitor therefore meets the same layout, pop-ups and cookie notices that the site would send to any browser from that place. Everything other than a website is drawn by climbOS as a *scene*: a plain, unbranded inbox, feed, results page, job site or document viewer.

## One step at a time

At each step the model receives a picture of the current screen and a short message about what just happened. It answers with exactly one action: click, hover, type, choose from a list, scroll, go back, press a key, wait or leave. With the action come a comment, a mood and, if something got in the way, a short note about it.

The standing instructions correct typical habits of a language model. People glance and act on the first thing that looks right. They know only what is on the screen. They miss things. Leaving after one screen is a normal result. They don't explore in order to be thorough, and they don't try to help the study. "It's fine" is a useful answer.

## Patience is counted

Language models carry on long after a person would have left. climbOS therefore gives each person a budget of 100 points, and program code takes points away at every step. The price of a step depends on the person:

EQ:price of a step = 100 ÷ (5 + 17 × stamina), where stamina = 50% patience + 30% attention + 20% curiosity

Problems cost extra. A click that does nothing costs between 6 and 22 points, depending on how easily the person gets annoyed. Slow pages, confusion, boredom and suspicion cost extra too, and delight makes a step cheaper. The person is told in words how much patience is left. When it reaches zero, the visit ends.

If nothing goes wrong, the ready-made people last between {stepmin} and {stepmax} steps, and half of them last {stepmid} or fewer. {F:patience} shows three of them, with and without trouble.

FIG:patience|How long patience lasts for three people

The newest version, built and not live, separates two endings that the live version mixes up. Someone who has looked around for as long as such a person would has simply "seen enough". Someone whose patience was used up by problems was driven away. Only the second counts against the site.

## An example of a visit

The public example report contains a visit by Maya Thompson, 22, a student with a phone. The visits in that report were written by hand and played by the real engine, so they show the form of a record and not the judgment of the model.

Her reason to come reads: "Your flatmate's birthday is on Saturday and they drink tea all day. You have about $20 and found this site in a search." Her five steps are:

1. She presses "Find my tea" and thinks "I have no idea what to pick, so this button is for me". Nothing happens.
2. She presses it again: "Nothing happened. Maybe I missed it". Nothing happens.
3. She presses "See all teas": "Fine, I'll look through them myself".
4. She adds a tin to the basket: "$14, that's in budget".
5. She leaves: "Delivery is $9.50? On a $14 tin? No".

Afterward she says that the shop sells loose tea in tins, rates it 4 for clarity, 2 for ease and 3 for trust, and would show the delivery price next to the tea. The report takes two findings from this visit: a main button that does nothing, and a delivery price that comes as a surprise. Each of them can be checked by opening the step.

A real person might have behaved differently. The value of the record is that a dead button and a hidden price are now impossible to overlook.

## Nobody buys, sends or signs up

Visitors may fill in a form. They can never complete it. A guard in the browser recognizes buttons that would pay, order, send, publish, create an account or delete something, in 28 languages, and stops the press. The visitor is told to count it as done. The rule is enforced in code and not by asking the model to behave.

Visits can't reach private or internal addresses. When the site belongs to a competitor, further limits apply: climbOS follows the site's rules for automated visitors, never sends a form and leaves if it is refused.

## The closing questions

When the visit is over, the browser closes and the person answers a short interview. What is this for? What could you do there? How clear, easy and trustworthy was it, from 1 to 5? Would you come back? What was best and worst? What would you change? They also name the words they didn't understand. The questions are adapted to the kind of test, and for ads, posts and most emails they name the item under test for the first time.

# From visits to a report

## What is measured without a model

While the page is open, climbOS makes about 40 measurements without any AI. They cover speed, accessibility, links, forms, the phone layout, privacy, search and security. Appendix B lists them. Where Google publishes figures from real visitors of a site, those are shown too. Emails, ads and documents have their own sets of free checks.

## How problems are found

The model that writes the report receives the answer key, the failed measurements and a transcript of every visit. Its instructions ask for problems that rest on what people did or said, with the steps that show them. It must keep a serious problem even if only one person met it, must not explain results by stereotypes, and must not predict how real people will behave.

Each problem comes with an area, a severity, the people who met it, one to three steps as evidence, a proposed change and an estimate of the effort.

## The second look

A finding can be plausible and wrong. After the report is written, a separate call receives each finding with the screenshots of the steps it names and answers one question: do these screens show it? A finding that isn't shown is moved to a list called "Check with people", with the reason. Findings without a quote and a screen go there as well.

In the newest version the second look answers another question: whose doing was it? It can say that something was the visitor's own slip, or was caused by the test itself, and such findings leave the main list.

## How severity is decided

The writer suggests a severity, and code compares it with what happened. A problem becomes *critical* when at least a fifth of the visitors met it and couldn't go on, *high* when anyone was stopped by it or at least 40% met it, *medium* when at least 15% met it, and *low* otherwise. In the newest version a person counts as stopped by a problem only when their visit ended near it, and the result can't differ from the writer's own rating by more than one level.

## The grade

Five scores make up the grade: clarity, navigation, trust, ease of use and accessibility. {T:grade} shows their weights and what goes into them. The letter follows the usual school bands: A from 90, B from 80, C from 70, D from 60 and F below that.

TAB:grade|How the grade is made

Visitors are told that the middle of each scale is a normal answer. Until now, a middle rating of 3 out of 5 was worth 50 points, which is an F. From the next release a 3 is worth 75 points (C), a 4 is worth 85 (B) and a 5 is worth 100 (A). Reports that are already finished keep their grade, and climbOS never compares grades made on the two scales.

The grade is meant for following one site over time. It isn't a mark of quality that can be compared between companies.

## How emails and ads are counted

For an email, a post or an ad, what people did matters more than how they rated it. The report opens with counts: how many opened, clicked, replied, tapped through or passed. They come from the pages each person stood on, and the model has no part in them. The grade then describes how clear and trustworthy the item was to those who read it.

These counts are the numbers most easily misread. Ten simulated readers who open an email say nothing about an open rate. They can show that the subject line gave six of them no reason to look, and what those six said about it.

## How versions are compared

When two or three versions are compared, the same people see each of them, at the same place in the same surroundings, with the same reason to be there. Differences between people then cancel out. The report says for how many people the outcome changed and in which direction. For search ads clicks decide, for emails opens, and for websites the grade and what people reached. If the gap is small, the report says that the result is too close to call.

A website can also be compared with its own earlier test. The report lists what got better or worse and which problems were seen again. It warns when the two tests weren't alike, for example because other people came or another model played them.

## Low numbers and honest words

A small group invites overconfidence, so several rules limit what a report may say:

- Counts are shown as "3 of 10" and never as a percentage of all visitors.
- Changes of up to five points between two tests are called normal variation.
- Groups of one or two people are marked as too small to compare.
- An ad gets no grade if fewer than three people, or less than half of the group, noticed it. In the newest version an email gets none if fewer than three people opened it.
- In a comparison, a small gap is called too close to call.
- Each report states that the visitors are simulated and don't predict sales.

## What a report contains

{F:top} and {F:finding} show parts of the public example report, for a tea shop that doesn't exist. Its visits were written by hand to show what a report looks like.

FIG:top|The first part of the example report

A full report has these parts:

- an overview with the grade, a summary in five lines and what to fix first,
- maps of where people clicked, how far they scrolled and where they struggled,
- a line for every visit that rises and falls with the person's mood,
- the findings, each with its evidence, its reason for ranking and a fix,
- a replay of every visit, step by step,
- results by age, device, skill and other groups,
- the measured checks,
- a comparison with the test before.

FIG:finding|One finding, with the reason for its rank, the fix and two quotes

# Working with the results

## Following problems over time

On a website, each problem keeps its identity from test to test. It is open until a measurement shows that it is fixed or a person marks it as fixed, and it opens again if a later test meets it. A single problem can be retested by sending the people who met it back to the page.

For a subject line, a search ad or a social text, climbOS can write one or two alternatives and test them against the original with the same people. What people did decides, and not what they said they preferred.

## Real results beside simulated ones

After a campaign, a customer can type in what really happened, such as the open rate or which version won. climbOS shows it beside the result of the simulation and, after five such results, says how often both pointed in the same direction. It never calls this a forecast. This record is the beginning of the evidence that the product still lacks.

## Looking across tests

The home screen shows what needs attention: problems that are still open, grades that fell by more than normal variation, and tests that wait for an answer. A search field accepts a question in plain words, such as "where did older people get stuck in the checkout?", and looks through past reports. A search can be kept, and then reports new matches after each test.

A project page shows one website over time, with its grade after each test and the changes that the team marked, such as "new pricing page". Projects that are not websites show their latest report instead. That last part is built and not live yet.

## Sharing and teamwork

Reports can be shared by link, exported as a PDF or as one file that works offline, translated, and commented on by the team. Agencies can put their own name, color and web address on reports, which then don't mention climbOS. A client page can list all shared reports of one client.

Teams have four roles: owner, admin, member and viewer. Viewers read, members test, admins manage people and connections, and the owner pays.

## Help and automation

- An **assistant** inside the app answers questions about tests and can prepare new ones. It asks for approval before anything that costs money, sends something or deletes something.
- **Schedules** repeat a test every week or month, or after the site changes, and send a message when the grade falls by more than a chosen number of points.
- A **watch** tests a competitor's public site once a month with a small group and reports what changed.
- A programming interface (**API**), signed **webhooks** and a connector for AI assistants (**MCP**) let other software start tests and read results.
- Messages can go to **Slack** or **Microsoft Teams**. Read-only connections to Gmail, Google Ads and Meta are built and switched off for now.

# What climbOS can't tell you

## Simulated people aren't real people

This is the central limit, and no later chapter removes it. The people are descriptions played by a language model. They have no money to lose, no history with a brand and no bad day. Published comparisons find that such models are too agreeable and too similar to each other. When several simulated people agree, the agreement may only show that one model holds one opinion.

The results are therefore best read as a list of well-documented suspicions. A finding with a dead button in a screenshot is a fact. A finding that "three of ten didn't trust the company" is a suspicion worth checking.

## No measured accuracy yet

climbOS has a test bench of small practice websites with planted faults, which can measure how many of them the engine finds. The bench is built. It hasn't produced a baseline with the current model, and there has been no comparison with real participants. The company therefore publishes no accuracy figure. Until it can, a buyer has to judge the product by the quality of its evidence and not by a number.

## Limits of the setup

- **Place.** Visits start from one server in the United States. A shop that adapts prices, languages or cookie notices to the visitor's country shows the American version, even to a visitor from Germany.
- **Browser.** Only the engine of Safari is used. Problems that exist only in Chrome or Firefox are missed.
- **Senses.** Sound is off, videos are seen as still pictures, and visitors can't swipe or pinch.
- **History.** Nobody has bought there before, follows the company or has seen the ad five times already.
- **The last step.** Nobody gets past the final button, so confirmation pages and real deliveries are never tested.
- **Speed.** Pages load on a server without a graphics card, so waiting times say little about a visitor's own device. Google's figures are better where they exist.
- **Inbox.** climbOS shows one made-up inbox. It doesn't show how an email looks in each mail app, and doesn't test whether it lands in the spam folder.

## Limits that come from the model

- **It knows too much.** A model has read about most products and conventions. The instructions tell it to use only what this person would know, and nobody can fully verify that it does.
- **It reads too well.** People skip most words on a page. The visitors are told to skim, and they still understand more of what they see than a tired person on a bus.
- **One author.** One family of models plays the people, writes the report and checks it. A blind spot of that model can pass through all three.
- **It changes.** When a newer model takes over, results can shift even though nothing else did. Reports store which model was used, and comparisons say when it differs.
- **It has been trained to be pleasant.** The instructions work against this. Published comparisons suggest that it can't be removed entirely.

## Where not to use it

climbOS shouldn't be used to decide how a real group of people feels about a political, religious or medical question, to screen job applicants, to claim that a product is accessible, or as the only evidence for a large investment. The planned test for CVs is meant for a person's own CV and will never rank applicants.

# An internal audit, and what it changed

## What was done

In December 2026 the product was audited in five parts: emails; ads and social posts; documents and the other types; websites and grading; and everything around the tests. The reviewers were AI agents that read the program code and ran parts of it, and the most serious claims were then checked again in the code. Real reports from the owner's own tests were read alongside. No paid tests were run for the audit, so it shows which faults exist and not how often they occur.

The audit produced 143 findings, about 130 of them distinct. By the evening of December 24, about 80 had been fixed in a version that is built and not yet released.

## Examples of ordinary faults

Not every finding was deep. A test that had been deleted left its problems on the home screen. The button for testing an email again sent the old text and charged for it. The first screen asked for a website even from someone who had only a CV to test. A job post was shown with "Full-time" above it although nobody had typed that. Such faults don't change what the method can do, but they decide whether a person trusts the result enough to use it.

## The main lesson

Most of the serious findings had the same cause. **The system reported its own doing as a fault of the tested thing.** {T:audit} gives examples.

TAB:audit|Examples from the audit

The lesson applies to any tool of this kind. A simulated study has a researcher too, in the form of software, and that researcher influences what participants do. The influence has to be written down and given to whoever writes the report.

## What is still open

- Readers don't always fit the material. A local business still gets visitors from several countries by default, and a pitch deck is read by people who aren't investors.
- Nobody in the ready-made groups uses a screen reader yet. Such a person has to be made by hand.
- When a site blocks automated visitors halfway through, the affected visits can still count against it.
- A website is graded even with very few visitors, and the uncertainty of a grade isn't shown.
- The server plays two tests at the same time for all customers together. This has to grow before public sign-up opens.

# How it is built

## The parts

{F:parts} shows the main parts. The web application and the public site run on Vercel. Accounts, teams, credit and test records are kept in a database service, Convex, which is the only source of truth. A separate server on Fly.io plays the visits in real browsers and talks to the language models. It sleeps when there is nothing to do.

FIG:parts|The main parts of the platform

The people are played by Claude, a family of language models by Anthropic. Different steps use different models, because playing a visit, writing a report and checking a finding have different needs. Results that depend on wording are guarded: more than 5,000 automatic tests cover the code, and some of them fix the exact instructions, so that they can't change by accident. Each report stores the version of the engine that made it.

## When something breaks

A test survives a restart of the server. Its progress is saved as it goes, and another server can take it over. If a test breaks off four times through climbOS's own fault, it ends. In the newest version the credit then comes back by itself and the person gets an email.

## Cost

A test is paid from a prepaid balance that the team shares. Before each call to a model, the system sets aside the most it could cost, and afterward it charges only for what was used. A test pauses and asks when it reaches its limit. There is no subscription. Four packages are planned for the public launch, at $10, $30, $50 and $100.

## Privacy and security

- Signing in with a password needs a second step with an authenticator app.
- Saved website sessions, keys and similar secrets are stored encrypted.
- Uploaded files are used for the test and are deleted with it. A deleted test is erased after 30 days.
- Support replies are cleaned of names, numbers and addresses before anyone reads them.
- Material from customers and websites is treated as content to be judged and never as instructions, because a page could contain text that tries to steer the model.
- Personal documents such as CVs will need clearer rules before that type of test opens.

## Ethical choices

Three choices were made on principle. Reports never present the simulated people as real, and their portraits are marked as made by AI. Traits that invite stereotypes stay out of the model's instructions. And visitors do no harm: they don't order, write to people, create accounts or put load on a competitor's site.

# Outlook and questions

## How it compares with other methods

{T:methods} places climbOS among the methods that teams already use. The most sensible use is before and between them: to clear away the obvious problems, so that time with real people is spent on the questions that only they can answer.

TAB:methods|climbOS beside other ways to test

## What comes next

1. Release the corrected version, after a few real tests that compare it with the old one.
2. Finish the new start of a test: type first, no website needed, and readers that fit.
3. Add job applications, CVs, names, offers and the other planned types.
4. Raise the number of tests that can run at once, then open sign-up and payment.
5. Measure accuracy on the bench, and publish the result whatever it is.
6. Compare a set of tests with real participants. This is the step that would change most how far the product can be trusted.

## Questions for reviewers

Please answer the ones where you have an opinion, and ignore the rest.

1. After reading this, what would you use climbOS for? What would you never use it for?
2. Which claim in this paper do you find hardest to believe, and what would convince you?
3. Which kinds of test would you remove? With 22 kinds, the product may be too broad to be good at any of them.
4. What is missing from the report that you would need in order to act on it?
5. Is a single grade helpful, or does it give a false sense of precision? What should stand in its place?
6. How should uncertainty be shown to someone who has no training in statistics?
7. How would you design a fair comparison with real people, on a small budget?
8. Where could this product do harm, and what rule would prevent it?
9. Which people are missing from the ready-made population, or likely to be played badly?
10. If you work in an agency: would you show such a report to a client? What would they ask first?
11. What would you expect to pay for a test of ten people, and would you rather pay for each test or each month?
12. Which existing product does this one remind you of, and what does that product do better?

# Conclusion

climbOS turns a capable language model into a set of limited, impatient and different readers, lets them loose on a piece of work and keeps a full record of what they do. Its strength is the evidence: every problem leads to a step, a screen and a sentence that anyone can open and judge. Its weakness is that nobody has yet measured how closely those readers resemble real ones.

The audit of December 2026 showed how easily such a tool can mistake its own influence for a finding, and how much is gained by writing that influence down. The next step is to look outward. This paper is part of it: it asks people who didn't build the product to say where it is wrong.

# Glossary

TAB:glossary|Terms used in this paper

# References

REF:Argyle, L. P., Busby, E. C., Fulda, N., Gubler, J. R., Rytting, C., & Wingate, D. (2023). Out of one, many: Using language models to simulate human samples. *Political Analysis, 31*(3), 337–351. https://doi.org/10.1017/pan.2023.2
REF:Cheng, M., Durmus, E., & Jurafsky, D. (2023). *Marked personas: Using natural language prompts to measure stereotypes in language models.* arXiv:2305.18189.
REF:Holst, C. (2023). *Testing ChatGPT-4 for 'UX audits' shows an 80% error rate & 14–26% discoverability rate.* Baymard Institute. https://baymard.com/blog/gpt-ux-audit
REF:Kuric, E., Demcak, P., & Krajcovic, M. (2026). *What would GPT click: Practical effects of human-AI behavioral misalignment and the cost of synthetic participants in user experience.* arXiv:2605.18302.
REF:Lu, Y., Yao, B., Gu, H., Huang, J., Wang, J., Li, Y., Gesi, J., He, Q., Li, T. J.-J., & Wang, D. (2025a). *UXAgent: A system for simulating usability testing of web design with LLM agents.* arXiv:2504.09407.
REF:Lu, Y., Hsu, T.-Y., Gu, H., Cui, L., Xie, Y., Headden, W., Yao, B., Veeragouni, A., Liu, J., Nag, S., Wang, J., & Wang, D. (2025b). *AgentA/B: Automated and scalable web A/B testing with interactive LLM agents.* arXiv:2504.09723.
REF:Lutz, M., Sen, I., Ahnert, G., Rogers, E., & Strohmaier, M. (2025). *The prompt makes the person(a): A systematic evaluation of sociodemographic persona prompting for large language models.* arXiv:2507.16076.
REF:Moran, K., & Rosala, M. (2024). *Synthetic users: If, when, and how to use AI-generated "research".* Nielsen Norman Group. https://www.nngroup.com/articles/synthetic-users/
REF:Nielsen, J., & Landauer, T. K. (1993). A mathematical model of the finding of usability problems. In *Proceedings of INTERCHI '93* (pp. 206–213). ACM.
REF:Park, J. S., O'Brien, J. C., Cai, C. J., Morris, M. R., Liang, P., & Bernstein, M. S. (2023). *Generative agents: Interactive simulacra of human behavior.* arXiv:2304.03442.
REF:Park, J. S., Zou, C. Q., Kamphorst, J., Egan, N., Shaw, A., Hill, B. M., Cai, C., Morris, M. R., Liang, P., Willer, R., & Bernstein, M. S. (2024). *AI simulations grounded in rich self-reports increase accuracy and reduce distortion.* arXiv:2411.10109.
REF:Rieder, T., Schneider, M., Truss, M., Tsaplin, V., Rublea, A., Dere, S., Sanz, F. C., Reiss, T., & Dogan, M. D. (2026). *SimAB: Simulating A/B tests with persona-conditioned AI agents for rapid design evaluation.* arXiv:2603.01024.
REF:Wang, A., Morgenstern, J., & Dickerson, J. P. (2024). *Large language models that replace human participants can harmfully misportray and flatten identity groups.* arXiv:2402.01908.
REF:Xiao, Y., Zhang, V. J., Yang, C., Xuan, W., & Huang, J.-t. (2026). *The chameleon's limit: Investigating persona collapse and homogenization in large language models.* arXiv:2604.24698.
REF:Zerhoudi, S. (2026). *Wrong together: Shared bias in user simulation.* arXiv:2611.01354.
REF:Zhou, X., Sun, W., Ma, Q., Xie, Y., Liu, J., Du, W., Welleck, S., Yang, Y., Neubig, G., Wu, S. T., & Sap, M. (2026). *Mind the Sim2Real gap in user simulation for agentic tasks.* arXiv:2603.11245.
