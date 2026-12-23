# Opening climbOS to the public: design

Decided by the owner on 2026-12-24.

## What and why

Anyone can sign up, buy credits once, and run tests. The owner earns a set margin on each package. Nobody but the platform owner sees what the AI costs.

## Credits

- Customers read **credits** everywhere: balance, estimates, limits, spending, emails, API, assistant, public pages. No dollars of usage, no "at Anthropic", no model prices.
- 1 credit is $0.005 of what a test costs to run: the AI and the server it runs on. In the books amounts stay whole micro-units, and 10,000 of them are one credit, so `charge(cost) = (cost + SERVER) × 2`.
- `SERVER` is $0.0004 for every request to Claude, which is how the servers' cost reaches the customer (owner, 2026-12-24). Fly bills a started performance-2x with 4 GB at $66 a month, $0.0015 a minute. A visitor's step takes 10 to 15 seconds, so one step pays for the whole machine even when nobody else uses it. A test with 10 visitors makes about 125 requests: $0.05 charged for about $0.02 of Fly. The rest helps with hosting, storage and email. It grows with long tests by itself, and is part of the estimate. Old balances, limits and history keep their numbers: $30.00 becomes 3,000 credits.
- Customers see whole credits, rounded up for a cost and down for a balance. Under one credit says "less than 1 credit".

| Package | Credits | AI and server cost covered | Margin | Left after Polar's 5% + 50¢ |
| - | - | - | - | - |
| $10 | 1,000 | $5.00 | 50% | $4.00 |
| $30 | 3,300 | $16.50 | 45% | $11.50 |
| $50 | 6,000 | $30.00 | 40% | $17.00 |
| $100 | 15,000 | $75.00 | 25% | $19.50 |

- Bought once, no subscription. Automatic top-up stays, off by default, and buys one of the four packages.
- A refund takes back the same share of the credits. A new team starts with none.
- The API's `*_usd` fields become `credits_*`. Nobody outside uses the API yet, so the old names go.

## Who sees money

- The platform owner alone sees AI and server cost, model prices, models by job, the Claude account and profit, in Admin and on a test's page. Other staff see credits.
- A team with its own Anthropic key exists only where the owner allows it, and sees no amounts.

## Admin for thousands

- People, teams and invitations come in pages of 50 from indexes, never "the newest 300". Search by email, person's name, team name or website.
- Counts and money come from daily totals that are kept as things happen, never from reading every row: sign-ups, teams, tests, credits sold and used, revenue, AI cost, Polar's fees, profit.
- One page per team: people, balance, history, purchases, tests, and the actions (give credits, suspend, delete).
- A list of what needs a person: failed payments, disputes, tests that keep failing, teams spending unusually fast.

## The Mac app

Only the owner and the owner's own team. The switch for other teams and people goes away. Everyone else who signs in there is told it isn't for them. The website still never mentions it.

## Signing up

- Bot check: Cloudflare Turnstile on sign-up and on asking for a code, checked by the server. The limits per network and day stay.
- The switch in Admin stays. It can't be turned on while something needed is missing, and says what: Polar, the bot check, the Claude account, the inbox.

## When the AI account runs low

Sales and new tests pause for everyone, with a plain message, before it is empty. The owner gets an email at 50%, 20% and 5% of the month's limit.

## Not in this

Subscriptions, free trials, coupons, invoices by hand, reselling.

## Only the owner can do

Polar's account and verification for Space Cherries LLC, money on the Anthropic account, a hosting plan that allows selling, an inbox for hello@climbos.app, and the legal review. Polar lists credits and marketing services among the businesses it looks at more closely, so approval isn't certain.
