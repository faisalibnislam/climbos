---
title: How to test a checkout without buying anything
description: Use your payment provider’s test mode, a set of awkward orders and one person who has never seen your shop to test a checkout without spending money.
topic: shops
search: checkout usability testing
short: Test orders and awkward cases
next: cart-abandonment-reasons, sale-week-checklist, forms-people-finish
---
Payment providers give you a test mode: a copy of the payment step that accepts made-up card numbers and moves no money. Turn it on, go through your own shop with a pretend card, and you can place as many orders as you like.

One warning before you do. On some systems the test mode applies to the whole shop, which means real customers can’t pay while it’s on. Shopify says exactly that about its [store-wide test mode](https://help.shopify.com/en/manual/checkout-settings/test-orders), and offers a way to test a single checkout session that leaves live sales alone. Look for the equivalent in your system before you flip a switch on a Friday afternoon.

## Test modes in three common systems

| System | How to test | Watch out for |
|---|---|---|
| [Shopify](https://help.shopify.com/en/manual/checkout-settings/test-orders/payments-test-mode) | The single checkout test in the preview bar, or store-wide test mode in the Shopify Payments settings | The single test leaves out gift cards and some express buttons. Test orders may count in your conversion rate |
| [Stripe](https://docs.stripe.com/testing) | A sandbox with test keys and Stripe’s test cards | Stripe’s agreement forbids testing in live mode with real card details |
| [WooPayments](https://woocommerce.com/document/woopayments/testing-and-troubleshooting/testing/) | “Enable test mode” in the payment settings | Refunding a real order to yourself doesn’t return the fees |

If you use another provider, search its help pages for “sandbox” or “test cards”. Ideally you’d do all this on a staging copy of the shop. Many small shops don’t have one, and then a quiet hour and the single-session route will do.

These numbers work in Stripe’s test mode, and Shopify Payments accepts the first three as well. Use any future expiry date and any three digits for the code.

| Card number | What it does |
|---|---|
| 4242 4242 4242 4242 | Pays |
| 4000 0000 0000 0002 | Is declined |
| 4000 0000 0000 9995 | Is declined for lack of funds |
| 4000 0000 0000 3220 | Asks for the bank’s extra confirmation (Stripe) |

Most people only ever try the first. The declines are where checkouts fall apart. What does the shopper read when the bank says no? Is the basket still full? Do they have to type the address again?

## Awkward orders to try

A tidy order for one item, sent to a tidy address, will nearly always work. Your customers are less tidy.

:::check Orders that find trouble
The delivery address differs from the billing address, and the parcel is a gift.
The surname has an apostrophe, an accent or only two letters.
The address has a flat number, no house number, or a postcode typed with a space.
A discount code has expired, or takes the basket below your free delivery line.
Someone presses Back from the payment step, changes the quantity and comes forward again.
Two tabs are open with different baskets.
The last item in stock is in the basket and somebody else buys it first.
The phone rings halfway, and the shopper comes back after twenty minutes.
The browser fills in the whole form by itself, including the fields you hoped nobody would skip.
:::

Do each on a phone first. Check which keyboard comes up for the card number and the postcode, and whether the button that continues is hidden behind it. [How to design a form people finish](/blog/forms-people-finish) covers the fields one by one.

## Watch a person do it

Test orders find faults in the machine. To find what’s confusing, you need someone who hasn’t seen your shop. With the test mode on, sit beside them and hand over a card with a pretend name, address and card number, so they never type their own details.

:::steps A 20-minute session
Set the scene | “Your friend turns 40 on Saturday. Find something under $50 and have it sent to her.”
Stay quiet | Note where they pause, scroll back or read something twice.
Surprise them | Give them the declining card first, and see if they can recover.
Stop at the last button | Ask what they expect to be charged and when it’ll arrive. Then let them press it.
Ask two things | What nearly stopped you? What did you have to guess?
:::

The question before the last button is the most useful one of the session. If they name the wrong total or the wrong day, the page looked finished to you and wasn’t.

You don’t need many people. Three will usually give you a list long enough for a week’s work, and you can bring in three more after you’ve fixed it.

climbOS runs a similar exercise with [simulated shoppers](/for/online-shops). They fill in the checkout like anyone else, and climbOS stops the final request before it leaves the browser, so no order goes through. No safeguard of that kind is perfect, so use a test mode as well if a stray order would do harm.

## What a test mode can’t show you

A pretend payment skips the parts that belong to other companies. Stripe points out that a sandbox [isn’t a perfect stand-in](https://docs.stripe.com/rate-limits) for live payments, and that response times differ. Some things need a real order:

- wallets such as Apple Pay and Google Pay, on a real phone with a real card in it
- the confirmation email as it lands in an ordinary inbox, including whether it lands in spam
- the name on the bank statement, which should be one the customer recognizes
- stock going down, the packing slip, the message to your warehouse

Check what your provider allows here. Shopify describes [placing a real order, then cancelling and refunding it](https://help.shopify.com/en/manual/checkout-settings/test-orders), and warns that you may pay a processing fee. Stripe’s agreement rules out testing in live mode with real card details, so there you’d follow the first genuine order after a change from the payment to the parcel. If you do refund yourself, time how long the money takes to show up, because customers ask.

## Clean up afterwards

Before you walk away:

1. Turn test mode off, then open the shop in a private window and check that the payment step no longer mentions a test.
2. Delete or tag the test orders, so nobody packs them.
3. Put the stock back if your system took it.
4. Remove any discount code you made for the occasion. A code called TEST100 will be found.

Write the awkward orders down as a list with today’s date and the result of each. The next time somebody installs an app or changes the theme, that list turns a vague worry into half an hour of checking. It’s also the first thing to pull out [before a sale week](/blog/sale-week-checklist).
