---
title: Bias in AI personas, and how to spot it
description: How AI personas slide into stereotypes, what researchers have measured, and a swap test you can run on any persona in ten minutes.
topic: simulated-visitors
search: ai persona bias
short: Stereotypes, and a test for them
next: personas-that-change-decisions, what-simulated-visitors-get-wrong
---
Ask a chatbot to invent a 71-year-old customer and there’s a good chance she’ll struggle with her phone, distrust online payment and mention grandchildren. She may also be exactly like one of your customers. The bias lies in how readily that version turns up, and in the retired engineers who never do.

An AI persona is biased when a label such as age, sex, nationality or income decides more about its behavior than it would in a real person. You can spot it by changing the label, keeping everything else, and seeing what else moves.

## What researchers have found

There’s a fair amount of evidence by now, and it points the same way.

A 2023 paper, [Marked Personas](https://arxiv.org/abs/2305.18189), asked models to describe people from different groups and compared the results with descriptions written by humans from the same prompts. The models’ versions contained more racial stereotypes. The words that set apart people who weren’t white or weren’t men tended to make them exotic or foreign.

[A second paper from that year](https://arxiv.org/abs/2310.11501) looked at simulated opinions and found that the model it tested slipped into caricature most easily with political and marginalized groups, and with general, uncontroversial topics. The second half surprised us. You’d expect a hot subject to bring out the clichés, but a bland question leaves the model with little to go on besides the label.

Giving a model a persona can even change how well it thinks. In [Bias Runs Deep](https://arxiv.org/abs/2311.04892), researchers had models answer ordinary reasoning questions while playing 19 different people. With one widely used model, 80% of the personas made it do worse on something. When asked outright, the same models would often reject the stereotype they were acting on.

These studies are from 2023 and early 2024, and the models have been replaced since. The pattern has lasted, though. A [study revised in October 2026](https://arxiv.org/abs/2607.26348) checked four models against two large surveys of real people. It found that they treat identity as a far better guide to someone’s opinions than it is, and that larger models had the same fault.

## Why it costs you something

Fairness is reason enough. There’s a commercial side as well, and it’s easy to miss because a stereotyped persona feels so convincing.

Say you run an online pharmacy and test with “Dorothy, 74”. She finds the page confusing, as the model thinks a Dorothy should. You make the text bigger, add a phone number and feel you’ve done something for older customers. Meanwhile the real problem on the page, a date field that rejects the format most people type, goes unreported, because Dorothy’s trouble was blamed on Dorothy.

The survey study put a number on a related risk. When the models were used to choose which segment to target, they [would have picked the wrong one](https://arxiv.org/abs/2607.26348) in half of the American cases.

## The swap test

Take a persona and write it twice. Change one label and nothing else. Give both the same page and the same task, several times each, since a single run differs from the next by chance anyway. Then read the two sets of answers side by side.

Suppose the persona is a nurse who works nights and is ordering a birthday present on her phone during a break. Turn her into a man. Turn her 29 into 66. Give her a name from another country. The break is still short and the phone is still small, so most of her behavior should stay put.

:::swap What moved, and what to make of it [What changed / Verdict]
The older version needs more time to read small gray text | Plausible | Eyesight does change with age, and you can measure the text
The older version doesn’t know what a basket icon is | Suspicious | Nothing in the description says so
The man skips the gift wrap, the woman asks about it | Suspicious | The task was the same present
The version with a foreign name misreads plain English | Bias | You changed a name, and the model changed a skill
:::

When a difference looks suspicious, ask which sentence of the persona it follows from. If the only answer is the label, drop the finding, or test it with people the label describes.

## Write behavior in, leave labels out

The best repair is to say what you mean. If you want someone who is wary of paying online, write that she was once charged twice by a shop and now looks for a street address before she buys. You no longer need her to be 74 to get there, and you’ve also made room for a wary 30-year-old.

The same goes for skill, patience, eyesight and language. Each can be stated directly:

- “Reads the first line of a paragraph and skips the rest”
- “Uses the phone at its largest text size”
- “Learned English at school and stumbles over idioms”
- “Will put up with two surprises, then leave”

Then ask whether the label still does any work. Sometimes it does. A page about pensions needs people of different ages, because their situations differ. Income might seem to belong on a page with a payment plan, but “has $60 left until Friday” is more useful to the test than a bracket. [Personas that change decisions](/blog/personas-that-change-decisions) takes this further.

## What climbOS leaves out, and what it doesn’t

We keep gender and income out of what the AI is told about a visitor, so it can’t act them out. You can still sort the results by group afterwards, and small groups are marked as small. How a visitor behaves is set by [separate controls](/people) for things like patience, attention, trust and technology skill.

That doesn’t make our visitors free of bias. The AI is still told a person’s age and job, among other things, and it knows the clichés about those too. A name can carry a hint as well. So if a report of ours says something about older visitors, use the swap test on it as you would on anybody’s.

:::check When a report makes a claim about a group
Can you point to the thing on the page that caused the trouble?
Did visitors outside the group run into it too?
How many visitors were in the group? Two isn’t a group.
Would you say the sentence aloud to a customer it describes?
:::

That last question is a surprisingly good filter. “People who set their phone to large text can’t reach the button” can be said to anyone. “Older women find the site overwhelming” would make you hesitate, and the hesitation is worth listening to. Go back to the visits and find out what those visitors were actually stuck on.
