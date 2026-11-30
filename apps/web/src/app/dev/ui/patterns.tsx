"use client";

import { useState, type ReactNode } from "react";
import { ActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ApprovalCard, type ApprovalCardData } from "@/components/ui/approval-card";
import { mergeParts } from "@/lib/merge-fields";
import { IconInbox, IconPlus, IconSearch, IconSpark, IconTarget } from "@/components/icons";
import {
  Banner,
  Button,
  DataTable,
  DataTableToolbar,
  DetailsList,
  EmptyState,
  Field,
  FilterTag,
  LinkTabs,
  PageHeader,
  Pill,
  Section,
  Segmented,
  Skeleton,
  Stat,
  StatGrid,
  inputClass,
  textareaClass,
} from "@/components/ui";

/*
  The page patterns from DESIGN.md Components, for /dev/ui. Flip the theme at
  the top of the gallery to check them in dark too.
*/

type Company = { id: string; name: string; city: string; employees: number | null; status: string };
const COMPANIES: Company[] = [
  { id: "1", name: "Bright Smile Dental", city: "Leeds", employees: 24, status: "Opted in" },
  { id: "2", name: "Harbour Physio", city: "Bristol", employees: 9, status: "Draft" },
  { id: "3", name: "Oak & Pine Interiors", city: "", employees: null, status: "Draft" },
];

const TYPE: { token: string; sample: string }[] = [
  { token: "text-page-title", sample: "Page title, 22/600" },
  { token: "text-title", sample: "Title, 16/600" },
  { token: "text-section-title", sample: "Section title, 14/600" },
  { token: "text-body", sample: "Body, 14/22: readable paragraphs and page descriptions." },
  { token: "text-ui", sample: "UI, 13/19: controls, tables, nav and labels." },
  { token: "text-meta", sample: "Meta, 12/17: helper text, timestamps and tags." },
  { token: "text-caption", sample: "Caption, 11/14: count badges and chart ticks." },
  { token: "text-code font-mono", sample: "Code, 12/18: https://livoform.com/pricing" },
];

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line py-6 last:border-0">
      <h2 className="text-meta font-medium text-fg-2">{title}</h2>
      {children}
    </section>
  );
}

// A pretend server action: fails while the name says "fail", so the echo-back can be tried.
async function fakeSave(_: { error?: string; ok?: string } | undefined, fd: FormData) {
  await new Promise((r) => setTimeout(r, 900));
  const name = String(fd.get("name") ?? "");
  if (!name || /fail/i.test(name)) return { error: "Couldn't save. Try a name without “fail”." };
  return { ok: `Saved ${name}.` };
}


const SAMPLE_APPROVAL: ApprovalCardData = {
  id: "00000000-0000-0000-0000-000000000001",
  kind: "journey.activate",
  typeLabel: "Journey",
  headline: "Turn on Welcome: 2 emails to 14 people",
  approveLabel: "Approve and turn on",
  status: "pending",
  asked: "Asked by Faisal, 30 Nov 2026, 12:03",
  decided: null,
  reach: "14 people in this journey",
  cost: "No spend",
  note: "Each person gets the next email only while they can still be emailed.",
  source: { href: "#", label: "Open journey" },
  editHref: "#",
  preview: {
    type: "email",
    sample: { name: "Ada Lovelace", detail: "ada@example.com", real: true },
    emails: [
      { label: "Email 1, straight away", subject: mergeParts("Welcome to {{business}}, {{firstName}}", { firstName: "Ada", business: "Acme" }), body: mergeParts("Hi {{firstName}},\n\nThanks for joining. Here's how to get started: {{link}}", { firstName: "Ada" }) },
      { label: "Email 2, 3 days later", subject: mergeParts("Anything we can help with?"), body: mergeParts("Hi {{firstName}}, just checking in.", { firstName: "Ada" }) },
    ],
  },
};

export function Patterns() {
  const [range, setRange] = useState("30");
  return (
    <div className="flex flex-col">
      <Block title="Type scale (eleven tokens; site sizes on the public pages)">
        <div className="flex flex-col gap-2">
          {TYPE.map((t) => (
            <p key={t.token} className={t.token}>
              {t.sample}
            </p>
          ))}
          <p className="figure text-figure">1,204</p>
        </div>
      </Block>

      <Block title="Greys and focus">
        <div className="flex flex-col gap-1">
          <p className="text-ui text-fg">fg: primary text and figures</p>
          <p className="text-ui text-fg-2">fg-2 (64%): secondary text people read, 5.3:1</p>
          <p className="text-ui text-fg-3">fg-3 (54%): placeholders, icons and dashes only</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="w-64"><input className={inputClass} placeholder="Focus me: sage border and ring" /></span>
          <Button variant="secondary">Tab to me: 2px sage ring</Button>
          <a href="#type" className="text-ui text-sage underline">A link</a>
        </div>
      </Block>

      <Block title="Page header">
        <div className="overflow-hidden rounded-panel border border-line bg-surface">
          <PageHeader
            title="Companies"
            description="Businesses you might sell to, with what climbOS found about each."
            breadcrumb={[{ label: "Leads", href: "#" }, { label: "Companies" }]}
            actions={
              <>
                <Button variant="secondary">Export</Button>
                <Button>
                  <IconPlus /> Add company
                </Button>
              </>
            }
            tabs={
              <LinkTabs
                aria-label="Leads"
                items={[
                  { href: "#find", label: "Find", active: false },
                  { href: "#companies", label: "Companies", active: true, count: 24 },
                  { href: "#people", label: "People", active: false },
                  { href: "#lists", label: "Lists", active: false },
                  { href: "#pipeline", label: "Pipeline", active: false },
                ]}
              />
            }
          />
          <div className="p-gutter text-ui text-fg-2">Page body: 24px gutter (16px on phones).</div>
        </div>
      </Block>

      <Block title="Segmented control (a view of the same data)">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented aria-label="Range" value={range} onValueChange={setRange} options={[{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "A year" }]} />
          <Segmented aria-label="View" size="sm" defaultValue="month" options={[{ value: "month", label: "Month" }, { value: "week", label: "Week" }]} />
          <span className="text-meta text-fg-2">Showing {range} days</span>
        </div>
      </Block>

      <Block title="Stat tiles (Inter tabular figures; 4 go 4 or 2 across)">
        <StatGrid count={4}>
          <Stat label="Visits" icon={<IconTarget />} value="12,480" delta={{ label: "+12%", tone: "good" }} href="#" />
          <Stat label="Enquiries" icon={<IconInbox />} value="318" delta={{ label: "-4%", tone: "bad" }} />
          <Stat label="Average place in Google" value="8.4" delta={{ label: "-1.2", tone: "good" }} />
          <Stat label="Credits" value="1,900" />
        </StatGrid>
      </Block>

      <Block title="Section and card">
        <div className="grid gap-3 lg:grid-cols-2">
          <Section card title="Sender details" description="Shown in every email footer." actions={<Button variant="ghost" size="sm">Edit</Button>}>
            <DetailsList
              items={[
                { label: "From name", value: "Faisal at Livoform" },
                { label: "Address", value: "1 High Street, Leeds" },
                { label: "Time zone", value: null },
              ]}
            />
          </Section>
          <Section title="On the panel, not a card" description="Plain lists sit directly on the panel.">
            <Banner tone="warn" icon={<IconSpark />} action={<Button variant="secondary" size="sm">Add address</Button>}>
              Add your postal address before sending.
            </Banner>
            <Banner tone="neutral">
              Email sending is coming soon. <Pill>Coming soon</Pill>
            </Banner>
          </Section>
        </div>
      </Block>

      <Block title="Data table (toolbar, filters, row actions; stacked rows on phones)">
        <DataTableToolbar
          search={<input className={inputClass} placeholder="Search companies" aria-label="Search companies" />}
          filters={<Button variant="secondary">Filters <span className="tnum grid h-4 min-w-4 place-items-center rounded-full bg-lime px-1 text-caption text-lime-ink">1</span></Button>}
          actions={<Button><IconPlus /> Add company</Button>}
        >
          <FilterTag clearHref="#" label="Remove filter: Leeds">Leeds</FilterTag>
        </DataTableToolbar>
        <DataTable
          caption="Companies"
          count="3 companies"
          rows={COMPANIES}
          rowKey={(r) => r.id}
          columns={[
            { key: "name", header: "Company", cell: (r) => r.name },
            { key: "city", header: "City", cell: (r) => r.city },
            { key: "employees", header: "People", align: "right", priority: 2, cell: (r) => (r.employees === null ? null : r.employees.toLocaleString("en-GB")) },
            { key: "status", header: "Status", priority: 3, cell: (r) => <Pill tone={r.status === "Opted in" ? "good" : "neutral"}>{r.status}</Pill> },
          ]}
          actions={() => (
            <Button variant="ghost" size="sm" aria-label="More actions">
              ...
            </Button>
          )}
        />
        <div className="grid gap-3 lg:grid-cols-2">
          <DataTable
            caption="Companies"
            rows={[] as Company[]}
            rowKey={(r) => r.id}
            columns={[{ key: "name", header: "Company", cell: (r) => r.name }]}
            empty={<EmptyState kind="no-results" icon={<IconSearch />} title="No companies match these filters" body="Try a wider area, or clear the filters." action={<Button variant="secondary">Clear filters</Button>} />}
          />
          <DataTable caption="Loading companies" loading rows={[] as Company[]} rowKey={(r) => r.id} columns={[{ key: "name", header: "Company", cell: (r) => r.name }, { key: "city", header: "City", cell: (r) => r.city }]} />
        </div>
      </Block>

      <Block title="Empty states (first run, no results, all done)">
        <div className="grid gap-3 lg:grid-cols-3">
          <div className="rounded-card border border-line">
            <EmptyState icon={<IconSpark />} title="Check your website" body="climbOS finds what holds your site back and ranks what to fix." action={<Button>Check my website</Button>} />
          </div>
          <div className="rounded-card border border-line">
            <EmptyState kind="no-results" icon={<IconSearch />} title="No people match" body="Try another name or clear the filters." action={<Button variant="secondary">Clear filters</Button>} />
          </div>
          <div className="rounded-card border border-line">
            <EmptyState kind="all-done" icon={<IconInbox />} title="Nothing waiting" body="climbOS will ask when something's ready." />
          </div>
        </div>
      </Block>

      <Block title="Skeletons (a slow sweep; static with reduced motion)">
        <div className="flex flex-col gap-2 rounded-card border border-line p-4">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-80 max-w-full" />
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-20 rounded-card" />
            <Skeleton className="h-20 rounded-card" />
            <Skeleton className="h-20 rounded-card" />
          </div>
        </div>
      </Block>

      <Block title="Forms: input is kept when the action fails (type “fail”)">
        <ActionForm action={fakeSave} className="grid max-w-form gap-4 sm:grid-cols-2">
          <Field label="Name" hint="What people see.">
            <input name="name" className={inputClass} defaultValue="fail on purpose" />
          </Field>
          <Field label="Note (optional)">
            <textarea name="note" rows={2} className={textareaClass} defaultValue="This text stays after the error." />
          </Field>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <SubmitButton icon={<IconPlus />}>Save details</SubmitButton>
            <Button variant="secondary" pending>
              Pending button
            </Button>
            <FormMessage idle="Saving keeps your input if it fails." />
          </div>
        </ActionForm>
      </Block>
      <Block title="Approval card (waiting, then compact and decided)">
        <ApprovalCard data={SAMPLE_APPROVAL} canDecide decide={async () => ({ ok: "Approved." })} />
        <ApprovalCard data={SAMPLE_APPROVAL} canDecide decide={async () => ({ ok: "Approved." })} variant="compact" />
        <ApprovalCard data={{ ...SAMPLE_APPROVAL, id: "00000000-0000-0000-0000-000000000002", status: "approved", decided: "Faisal, 30 Nov 2026, 12:05" }} canDecide={false} variant="compact" />
      </Block>
    </div>
  );
}
