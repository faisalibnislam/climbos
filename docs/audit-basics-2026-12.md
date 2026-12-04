# Basics audit (2026-12-04)

Read-only audit of native/1.5 for the basic things a CRM / lead-finding / outreach user expects. Paths are relative to `apps/web/src/app/app/[slug]/` unless noted. The owner approved building all 15 (2026-12-04).

Known and handled elsewhere: removing a company from Companies or a list (branch `co-remove`).

## Top 15 missing basics
1. **Edit a person.** The person page is read-only; edit exists only in the public API (`updateContact`, `lib/api/service.ts:162`).
2. **Person history, notes and related records.** No emails sent/replies, campaigns, lists, deals or unsubscribe state on the person page. Sends are logged but only the company History tab shows them; replies aren't logged.
3. **Bulk delete and export on Companies and People.** The Companies row menu has no Delete either.
4. **Undo / trash for deletes.** Deleting a company is permanent and by default erases its people (`company-forms.tsx:158-165`); same for deals, lists, journeys, pages. Undo only exists for merges, plan runs and advice.
5. **People lists.** Lists hold companies only; "Add to list" from People adds the person's company and fails without one (`app/leads-enrich-actions.ts:104-109`).
6. **Tasks and reminders.** Only untimed tasks on opportunities; no due date, no "My tasks".
7. **Export follows filters and selection.** `/leads/export` dumps the whole table; People, lists, campaign people, form responses and Unibox have no export; the workspace ZIP misses list members, opportunities, signals and outreach threads/messages.
8. **Owner/assignee** on companies, people and deals (only opportunities today).
9. **Tags and a manual lead status** (new, contacted, not a fit, customer).
10. **Unibox:** search, bulk actions, link to person/company, create deal from a reply, new email, forward, attachments.
11. **⌘K search** misses campaigns, reply threads and mailboxes (`search_workspace`, migration `20261217100000`).
12. **Campaigns:** duplicate, delete, archive, search; the list stops at 200.
13. **Table basics:** sort by name, column sort, column chooser, "last contacted" column/filter, Previous page.
14. **"Add person" on People** (only in a company page's ⋯ menu; can't add someone without a company).
15. **Log calls and meetings** ("Calendar" is the content calendar).

Close behind: edit/delete notes; manual merge of two picked records; edit/delete partners; editable pipeline stages; deal close date and lost reason.

Oddities: deal pickers capped at 500 companies / 1,000 people (`pipeline/page.tsx:45`, `pipeline/[id]/page.tsx:49-50`); the workspace "never contact" action (`suppress`, `app/leads-actions.ts:170`) has no UI.

## Hard to find
Delete company (company ⋯ only); remove from a list (list chips on the company page); exports, duplicates/merge (Companies ⋯); full workspace export (Settings › Danger zone); do-not-contact list (Admin › Data › Privacy); add a person (company ⋯); Mac right-click bulk actions (no hint); pause all outreach (switch on Campaigns); keyboard shortcuts (no list).
