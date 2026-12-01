// The Mac app has no billing (owner: invite-only for the team, prices hidden, Polar skipped): no Billing
// entry, no plans, prices or credit counts, in its Next.js build (NEXT_PUBLIC_CLIMBOS_LOCAL) and its
// desktop bundle (NEXT_PUBLIC_CLIMBOS_DESKTOP). Credits still gate AI runs there (the daily cap and the
// balance are checked as on the web); only what they cost and how many are left is not shown.
// The web app (neither flag) is unchanged.
export const BILLING_HIDDEN = process.env.NEXT_PUBLIC_CLIMBOS_LOCAL === "1" || process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";
