# Public launch: plan

**Spec:** ../specs/2026-12-24-public-launch-design.md. Branch `launch`. Tests first, nothing real is called: no Polar, Claude or mail in a test.

1. **Money.** `convex/money.ts`: `CREDIT = 10_000`, `SERVER = 400` for each request, `charge = (cost + SERVER) × 2`, counted when money is set aside and when it is settled, and in every estimate; `PACKS` = 10/30/50/100 with their credits; `credits.ts` and `topUp.ts` post the package's credits, refunds by share. Test: the table in the spec, to the cent.
2. **One way to say an amount.** `web/src/lib/format.ts`: `credits(micro)`, and `cost(micro)` for the owner. One `rate(pays)` replaces every `1.5`. A test fails when a customer's page, email or API answer holds a dollar amount of usage.
3. **Screens.** New test, live, report, Settings, Spending, schedules, watches, problems, campaign, assistant. Limits are typed in credits.
4. **Outside.** API, MCP, docs page, emails, pricing page, questions, terms, privacy.
5. **Owner only.** AI cost, model prices and models by job need the platform owner in the backend, not only on the page.
6. **Admin for thousands.** Paged lists, daily totals, team page, what needs a person. Test with 5,000 people and 2,000 teams.
7. **Mac access.** Owner's team only, in the backend.
8. **Bot check and the sign-up switch's conditions.**
9. **Polar.** Four one-time products, webhook and return address, first in the sandbox: buy, refund, failed card, top-up, a webhook sent twice.
10. **All tests, a review of the money code by someone who hasn't seen it, then live in this order:** backend, runner, website, Polar, and sign-up last, each on the owner's yes.
