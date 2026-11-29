-- Polar's SubscriptionStatus also has "paused" and "trial_ended"
-- (checked 2026-11-29 against https://api.polar.sh/openapi.json). Neither
-- grants access: entitlement checks only count active, trialing and past_due.
alter table public.subscriptions drop constraint subscriptions_status_check;
alter table public.subscriptions add constraint subscriptions_status_check check (status in (
  'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused', 'trial_ended'
));
