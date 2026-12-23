---
title: How to design a form people finish
description: Go through your form field by field: what to cut, how to label it, which errors to rewrite and how to let browsers fill in the rest. With wording examples.
topic: websites
search: form usability
short: Fewer fields, better errors
next: checkout-testing, mobile-usability-testing, rating-usability-problems
---
For each field in your form, ask what you’d do differently if it came back empty. If you can’t name anything, delete it. That one question does more for a form than any amount of styling, and most of what’s left is about labels, errors and letting the browser do the typing.

Checkouts show how far there is to go. Baymard Institute, which researches online shops and sells that research, found in 2024 that the average one had [11.3 fields when most sites need 8](https://baymard.com/blog/checkout-flow-average-form-fields).

## Decide what to ask

Print the form and write a reason beside each field. “Marketing wants it” is a reason, so write it down, and then find out who in marketing uses it and for what. Quite often the person who asked for “How did you hear about us?” left two years ago.

Then sort what survives:

- **Needed now**, to do what the visitor asked for.
- **Needed later.** Ask later. A delivery time can wait until there’s a delivery.
- **Can be worked out.** The city usually follows from the postcode, and the card type from the card number.

If something is needed but looks nosy, say why, right next to it. “Phone number, so the driver can call if nobody’s home” is a fair exchange. A bare “Phone number (required)” isn’t, and people respond by typing 0000000.

Once you’ve cut, there should be few optional fields left. Mark those with the word “optional”. Red stars leave people guessing which way round you meant it.

:::swap What the cut looks like on an invented workshop booking form
Title, first name, middle name, last name | Full name | You were going to print it on a badge either way
Company, job title, company size | Removed | Nobody could say what they’d do with it
Email, and the same email again | Email, shown back on the next screen | People copy and paste the first one, mistake included
Comments | Anything we should know, such as allergies? (optional) | A real question gets real answers
:::

## Labels that stay put

Put the label above the field and leave it there. Grey words inside the box, which vanish as soon as you type, look tidy and cause trouble: people forget what was asked, can’t check their answers before sending, and sometimes think the box is already filled in. Nielsen Norman Group lists [the problems with placeholder text](https://www.nngroup.com/articles/form-design-placeholders/) at length.

Use one column. Eyes move straight down, and a second column makes people wonder which box comes next. Make each box about as wide as the answer, since a tiny postcode box and a long street box tell people what you expect before they read a word.

And ask in the words a person would use. “Date of travel” beats “Service date”.

## Errors that help

An error message has two jobs: say what’s wrong, and say how to put it right. The British government’s design team has published [a short guide to writing them](https://design-system.service.gov.uk/components/error-message/), with templates you can copy. Their advice includes putting the message beside the field, keeping everything the person typed, and dropping words like “invalid”.

:::swap Error messages
Invalid input | Enter the date like this: 24 3 2027 | Shows the shape of a right answer
This field is required | Enter your street and house number | Says which field and what goes in it
Card declined (code 51) | Your bank turned this card down. Try another card, or call the number on the back. | Tells them who to talk to
Password doesn’t meet requirements | Add at least 4 more characters | They know how close they are
:::

Better than a good message is not needing one. Accept phone numbers with spaces, brackets and a plus sign, and tidy them up yourself. Accept a postcode in small letters. When a form rejects “07700 900 123” because of the spaces, the computer has handed its work to the customer.

Timing matters too. A field that turns red while you’re still typing your email address is calling you wrong for being halfway. Check it when the person leaves the field, and let the message disappear as soon as they’ve fixed it.

After a failed send, take people to the first mistake. On a phone, the error is often two screens above the button they just pressed, and all they see is a button that does nothing.

## Let the browser type

Most visitors have already told their phone their name, address and card number. A form can use that, if each field says what it’s for in a way the browser understands. It’s done with an attribute called autocomplete, with fixed values such as email, postal-code and tel. Google’s course on forms has [a readable introduction](https://web.dev/learn/forms/autofill), and accessibility guidelines [ask for it as well](https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html), because it spares people who find typing or remembering hard.

You can test this without reading code. Open the form on your own phone, tap the first field and accept the suggestion. Did the whole address land in the right boxes? If your street ended up in the company field, forward a screenshot to your developer with that link.

Never block pasting, least of all in password fields. Password managers paste.

## Long forms

Some forms are long because the job is: insurance, a grant, a visa. Splitting them into pages helps if each page is about one subject and people can go back without losing anything. Say at the start what they’ll need to have at hand (“your policy number and a photo of the damage”) and roughly how long it takes. Save as they go.

Sending someone off to find a document halfway through is how you lose them. They do mean to come back.

## Watch it being filled in

Your own form is the hardest one to judge, because you know all the answers it wants. Ask three people to complete it on their own phones, with their real details if they’re comfortable, on a test copy that doesn’t send anything.

Say nothing and note four things: where they stop, what they ask aloud, what they type wrongly and what they have to type twice. A pause of five seconds in front of an ordinary field usually means the label is bad.

:::check Try to break it yourself
Send the form empty and see whether you’re taken to the first mistake.
Enter an apostrophe or an accent in the name, as O’Brien and Zoë do every day.
Press back after a long page and check that your answers are still there.
Double-press the last button and make sure you didn’t send it twice.
Finish it with only the keyboard.
:::

If your form ends in a payment, [testing a checkout](/blog/checkout-testing) covers doing this without spending money. Simulated visitors can go through a live form as well. In climbOS they may fill it in, and [the final request is stopped](/questions) before it leaves the browser.

## After it’s live

Count how often each error message appears. It’s a small job for a developer, and the result is a ranked list of what’s wrong with your form, written by the people who used it. If one in five people gets the date wrong, there’s nothing wrong with the people.
