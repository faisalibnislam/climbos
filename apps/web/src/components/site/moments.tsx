import type { ReactNode } from "react";
import {
  IconAsk,
  IconBell,
  IconCircleCheck,
  IconHome,
  IconTarget,
  IconCalendar,
  IconCheck,
  IconCirclePause,
  IconClock,
  IconCompose,
  IconDeal,
  IconInbox,
  IconIntent,
  IconLock,
  IconMail,
  IconSearch,
  IconSend,
  IconShieldCheck,
  IconUser,
} from "@/components/icons";
import { MomentLoop } from "./moment-loop";

/*
  The public site's product moments: hand-made HTML cards of climbOS for Mac, each showing one thing happening, in a
  gentle 12-second loop (app/(site)/site.css has the beats). They draw only what the app really does.

  The sample data is made up: Brightline Studio, a small marketing agency in Austin, finding dental practices and
  clinics in Texas. None of these people or businesses exist.
*/

type Tone = "green" | "amber" | "red" | "blue" | "grey";
const TONES: Record<Tone, string> = {
  green: "bg-lime-soft text-sage",
  amber: "bg-amber-soft text-amber",
  red: "bg-red-soft text-red",
  blue: "bg-blue-soft text-blue",
  grey: "bg-hover text-fg-2",
};

function Tag({ tone, children, className = "" }: { tone: Tone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex h-5 w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-chip px-1.5 text-caption ${TONES[tone]} ${className}`}>{children}</span>;
}

function Avatar({ name }: { name: string }) {
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2);
  return <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-caption text-sage">{initials}</span>;
}

const TILE_TONES = ["bg-lime text-lime-ink", "bg-blue-soft text-blue", "bg-amber-soft text-amber", "bg-sage-soft text-sage", "bg-red-soft text-red"];

/** A company's square: its initials on one of a few soft colours. */
function CompanyTile({ name, i }: { name: string; i: number }) {
  const initials = name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return <span className={`grid size-7 shrink-0 place-items-center rounded-chip text-caption ${TILE_TONES[i % TILE_TONES.length]}`}>{initials}</span>;
}

/** The window the moment sits in: a light app panel with its title bar. */
function Frame({ title, icon, meta, children, className = "" }: { title: string; icon: ReactNode; meta?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-panel border border-line-2 bg-surface text-fg shadow-[0_1px_2px_rgb(30_39_25/0.08),0_24px_56px_-20px_rgb(30_39_25/0.32)] ${className}`}>
      <div className="flex h-10 items-center gap-2 border-b border-line bg-surface-2 px-3.5 text-ui font-medium">
        <span className="text-fg-3 [&>svg]:size-3.5">{icon}</span>
        <span className="min-w-0 truncate">{title}</span>
        {meta && <span className="ml-auto shrink-0 text-meta font-normal text-fg-3">{meta}</span>}
      </div>
      {children}
    </div>
  );
}

const field = "rounded-tiny bg-lime-soft px-px text-sage";

// ─── Hero: the whole app window. A campaign waits for an owner's yes, gets it, and is scheduled ─────

// Only screens that work today (no Journeys, Ads or Landing pages).
const SIDEBAR: [string, { label: string; icon: ReactNode; on?: boolean; badge?: boolean }[]][] = [
  ["", [{ label: "Overview", icon: <IconHome /> }, { label: "Ask climbOS", icon: <IconAsk /> }]],
  ["Grow", [{ label: "Leads", icon: <IconTarget /> }, { label: "Outreach", icon: <IconSend />, on: true }]],
  ["Workspace", [{ label: "My tasks", icon: <IconCircleCheck /> }, { label: "Approvals", icon: <IconInbox />, badge: true }, { label: "Notifications", icon: <IconBell /> }]],
];

const CAMPAIGNS: { name: string; people: string; state: ReactNode; on?: boolean }[] = [
  {
    name: "Dental practices in Texas",
    people: "248 people",
    on: true,
    state: (
      <span className="m-stack">
        <Tag tone="amber" className="m-out-4">Needs approval</Tag>
        <Tag tone="green" className="m-in-5">Scheduled</Tag>
      </span>
    ),
  },
  {
    name: "Med spas in Austin",
    people: "112 people",
    state: (
      <span className="flex w-full items-center gap-2">
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-hover">
          <span className="block h-full w-[62%] rounded-full bg-leaf" />
        </span>
        <span className="tnum text-caption text-fg-3">62%</span>
      </span>
    ),
  },
  { name: "Law firms, second touch", people: "86 people", state: <Tag tone="grey">Draft</Tag> },
  { name: "Home services, Houston", people: "190 people", state: <Tag tone="blue">Replies in</Tag> },
];

function Dots() {
  return (
    <span aria-hidden className="flex gap-1.5">
      <span className="size-2.5 rounded-full bg-[#ff5f57]" />
      <span className="size-2.5 rounded-full bg-[#febc2e]" />
      <span className="size-2.5 rounded-full bg-[#28c840]" />
    </span>
  );
}

export function AppWindowMoment() {
  return (
    <MomentLoop
      className="relative"
      label="climbOS for Mac, the Outreach screen: a campaign to 248 dental practices waits for approval, is approved and scheduled, and the first reply comes in"
    >
      {/* The signal that prompted the email, pinned above the card. */}
      <div className="m-in-1 absolute -top-14 right-6 z-10 flex items-center gap-2 rounded-card border border-line-2 bg-surface px-3 py-2 text-meta shadow-md max-sm:hidden">
        <Tag tone="green">Growth</Tag>
        Harbor View Dental opened a second office
      </div>
      {/* The first reply, arriving after the send. */}
      <div className="m-in-7 absolute -bottom-10 -left-6 z-10 flex w-80 items-start gap-3 rounded-card border border-line-2 bg-surface p-3 shadow-lg max-lg:-left-2 max-sm:hidden">
        <Avatar name="Dana Ruiz" />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2 text-ui font-medium">
            Dana Ruiz replied <Tag tone="green">Interested</Tag>
          </span>
          <span className="text-meta text-fg-2">Yes, send over some times for Thursday.</span>
        </span>
      </div>
      <div className="flex overflow-hidden rounded-panel border border-line-2 bg-surface text-left text-fg shadow-[0_1px_2px_rgb(30_39_25/0.08),0_40px_80px_-24px_rgb(30_39_25/0.4)]">
        {/* Sidebar */}
        <aside className="flex w-52 shrink-0 flex-col gap-4 border-r border-line bg-sidebar px-2.5 pb-4 max-lg:hidden">
          <div className="flex h-11 items-center px-1.5">
            <Dots />
          </div>
          <div className="flex items-center gap-2 px-1.5">
            <span className="grid size-6 place-items-center rounded-chip bg-lime text-caption text-lime-ink">BS</span>
            <span className="truncate text-ui font-medium">Brightline Studio</span>
          </div>
          <div className="flex h-8 items-center gap-2 rounded-control border border-line-2 bg-surface px-2 text-meta text-fg-3">
            <IconSearch className="size-3.5" /> Search
            <kbd className="ml-auto font-sans text-caption">⌘K</kbd>
          </div>
          {SIDEBAR.map(([group, items]) => (
            <div key={group || "top"} className="flex flex-col gap-0.5">
              {group && <span className="px-2 pb-1 text-caption text-fg-3">{group}</span>}
              {items.map((it) => (
                <span
                  key={it.label}
                  className={`flex h-8 items-center gap-2 rounded-control px-2 text-ui [&>svg]:size-4 ${it.on ? "bg-surface font-medium text-fg shadow-xs" : "text-fg-2"}`}
                >
                  {it.icon}
                  {it.label}
                  {it.badge && (
                    <span className="m-out-4 figure ml-auto grid size-4.5 place-items-center rounded-full bg-lime text-caption text-lime-ink">1</span>
                  )}
                </span>
              ))}
            </div>
          ))}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Toolbar: page title and the Outreach tabs */}
          <div className="flex h-11 items-center gap-4 border-b border-line px-4">
            <span className="lg:hidden">
              <Dots />
            </span>
            <span className="text-ui font-semibold">Outreach</span>
            <span className="flex items-center gap-1 text-meta max-sm:hidden">
              {["Campaigns", "Unibox", "Mailboxes"].map((t, i) => (
                <span key={t} className={`inline-flex h-7 items-center rounded-chip px-2.5 ${i === 0 ? "bg-hover font-medium text-fg" : "text-fg-2"}`}>
                  {t}
                </span>
              ))}
            </span>
            <span className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink max-sm:hidden">
              <IconCompose className="size-3.5" /> New campaign
            </span>
          </div>

          <div className="flex min-w-0 flex-1">
            {/* Campaign list */}
            <ul className="flex w-60 shrink-0 flex-col gap-1 border-r border-line p-2 max-md:hidden">
              {CAMPAIGNS.map((c) => (
                <li key={c.name} className={`flex flex-col gap-1.5 rounded-control px-2.5 py-2.5 ${c.on ? "bg-lime-soft" : ""}`}>
                  <span className="truncate text-ui font-medium">{c.name}</span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="tnum shrink-0 text-meta text-fg-3">{c.people}</span>
                    {c.state}
                  </span>
                </li>
              ))}
            </ul>

            {/* The campaign being approved */}
            <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div className="flex flex-col gap-1">
<span className="text-body font-semibold">Dental practices in Texas</span>
<div className="m-stack text-ui">
            <span className="m-out-4 flex items-center gap-1.5 text-amber">
              <IconClock className="size-3.5" /> Waiting for an owner&apos;s approval
            </span>
            <span className="m-in-5 flex items-center gap-1.5 text-sage">
              <IconCheck className="size-3.5" /> Approved by Maya Ortiz
            </span>
          </div>
</div>
<span className="tnum shrink-0 whitespace-nowrap text-meta text-fg-3 max-sm:hidden">248 people, 3 steps</span>
        </div>

        <div className="flex flex-col gap-3 px-4 py-4 text-body">
          <div className="grid grid-cols-[3.5rem_1fr] gap-y-1.5 text-ui">
            <span className="text-fg-3">To</span>
            <span className="flex items-center gap-1.5">
              Dana Ruiz <span className="text-fg-3">Harbor View Dental</span>
            </span>
            <span className="text-fg-3">Subject</span>
            <span>
              New patients for <span className={field}>Harbor View</span>
            </span>
          </div>
          <div className="flex flex-col gap-2.5 border-t border-line pt-3 leading-[1.55] text-fg">
            <p>
              Hi <span className={field}>Dana</span>,
            </p>
            <p className="m-in-1">
              Saw <span className={field}>Harbor View</span> just opened a second office in Pearland. Congratulations. We help dental practices in Texas
              fill new chairs with local search and ads.
            </p>
            <p className="m-in-2">Worth a 15-minute call next week?</p>
            <p className="m-in-2">Maya</p>
          </div>
          <div className="m-in-3 flex flex-wrap items-center gap-1.5">
            <Tag tone="green">
              <IconShieldCheck className="size-3" /> 241 emails valid
            </Tag>
            <Tag tone="amber">7 catch-all</Tag>
            <Tag tone="grey">Sends Tue to Thu, 9 AM to 4 PM</Tag>
          </div>
        </div>

        <div className="m-stack border-t border-line bg-surface-2 px-4 py-3">
          <div className="m-out-4 flex items-center justify-end gap-2">
            <span className="inline-flex h-8 items-center rounded-control border border-line-2 bg-surface px-3 text-ui">Edit</span>
            <span className="m-press-4 inline-flex h-8 items-center gap-1.5 rounded-control bg-lime px-3 text-ui font-medium text-lime-ink">
              <IconCheck className="size-3.5" /> Approve and send
            </span>
          </div>
          <div className="m-in-5 flex items-center gap-2 text-ui">
            <span className="grid size-5 place-items-center rounded-full bg-lime text-lime-ink">
              <IconCheck className="size-3" />
            </span>
            Scheduled. The first emails go out Tuesday at 9:00 AM from Maya&apos;s Gmail.
          </div>
        </div>
            </div>
          </div>
        </div>
      </div>
    </MomentLoop>
  );
}

// ─── Find: a search fills with the people who fit best ──────────────────────────────────────────────

const PEOPLE = [
  ["Dana Ruiz", "Practice owner", "Harbor View Dental", "Houston", 94],
  ["Marcus Bell", "Marketing director", "Cedar Ridge Orthodontics", "Dallas", 91],
  ["Priya Nair", "Operations lead", "Lakeline Smiles", "Austin", 88],
  ["Tom Becker", "Owner", "Sunbelt Family Dental", "San Antonio", 84],
  ["Alicia Grant", "Office manager", "Pecan Street Dental", "Round Rock", 79],
] as const;

export function FindMoment() {
  return (
    <MomentLoop label="climbOS for Mac: a search for dental practices in Texas, ranked by best fit">
      <Frame title="Find" icon={<IconSearch />} meta={<span className="m-in-1 tnum">1,284 people</span>}>
        <div className="flex flex-wrap gap-1.5 border-b border-line px-4 py-3">
          {["Dental practices", "Texas", "5 to 50 staff", "Owners and marketing"].map((f) => (
            <span key={f} className="inline-flex h-6 items-center rounded-chip border border-line-2 bg-surface-2 px-2 text-meta">
              {f}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-3 px-4 pb-1 pt-3 text-meta text-fg-3">
          <span className="flex-1">Person</span>
          <span className="w-24 max-md:hidden">City</span>
          <span className="w-24 text-right max-sm:w-14">Fit</span>
        </div>
        <ul className="flex flex-col px-2 pb-2">
          {PEOPLE.map(([name, role, company, city, fit], i) => (
            <li key={name} className={`m-in-${i + 2} flex items-center gap-3 rounded-control px-2 py-2 ${i === 0 ? "bg-lime-soft/60" : ""}`}>
              <CompanyTile name={company} i={i} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui font-medium">{name}</span>
                <span className="truncate text-meta text-fg-2">
                  {role}, {company}
                </span>
              </span>
              <span className="w-24 truncate text-meta text-fg-2 max-md:hidden">{city}, TX</span>
              <span className="flex w-24 items-center gap-2 max-sm:w-14">
                <span className="h-1 flex-1 overflow-hidden rounded-full bg-hover max-sm:hidden">
                  <span className="block h-full rounded-full bg-leaf" style={{ width: `${fit}%` }} />
                </span>
                <span className="figure w-6 text-right text-ui">{fit}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="m-in-8 flex items-center justify-between gap-3 border-t border-line bg-surface-2 px-4 py-2.5">
          <span className="text-meta text-fg-2">5 selected</span>
          <span className="inline-flex h-7 items-center gap-1.5 rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">
            <IconCheck className="size-3" /> Add to Texas dental list
          </span>
        </div>
      </Frame>
    </MomentLoop>
  );
}

// ─── Verify: each email is checked before anyone writes ─────────────────────────────────────────────

const CHECKS: [string, string, Tone, string][] = [
  ["Dana Ruiz", "Harbor View Dental", "green", "Valid"],
  ["Marcus Bell", "Cedar Ridge Orthodontics", "green", "Valid"],
  ["Priya Nair", "Lakeline Smiles", "amber", "Catch-all"],
  ["Tom Becker", "Sunbelt Family Dental", "red", "Bounces"],
];

export function VerifyMoment() {
  return (
    <MomentLoop label="climbOS for Mac: emails being checked, marked valid, catch-all or bouncing">
      <Frame title="Check emails" icon={<IconShieldCheck />}>
        <div className="px-4 pt-3">
          <div className="h-1 overflow-hidden rounded-full bg-hover">
            <div className="m-fill h-full rounded-full bg-leaf" />
          </div>
        </div>
        <ul className="flex flex-col px-4 py-2">
          {CHECKS.map(([name, company, tone, label], i) => (
            <li key={name} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui font-medium">{name}</span>
                <span className="truncate text-meta text-fg-2">{company}</span>
              </span>
              <span className="m-stack justify-items-end">
                <span className={`m-out-${i + 2} text-meta text-fg-3`}>Checking</span>
                <Tag tone={tone} className={`m-in-${i + 2}`}>
                  {label}
                </Tag>
              </span>
            </li>
          ))}
        </ul>
        <div className="m-in-7 flex flex-col gap-2 border-t border-line bg-surface-2 px-4 py-3">
          <div className="flex h-1.5 overflow-hidden rounded-full">
            <span className="bg-leaf" style={{ width: "86%" }} />
            <span className="bg-amber/60" style={{ width: "10%" }} />
            <span className="bg-red/60" style={{ width: "4%" }} />
          </div>
          <span className="tnum text-meta text-fg-2">241 valid, 7 catch-all, 3 removed</span>
        </div>
      </Frame>
    </MomentLoop>
  );
}

// ─── Signals: buying signals arrive for the companies you follow ────────────────────────────────────

const SIGNALS: [string, string, Tone, string, string][] = [
  ["Harbor View Dental", "Opened a second office in Pearland", "green", "Growth", "2d"],
  ["Cedar Ridge Orthodontics", "Hiring a marketing coordinator", "blue", "Hiring", "3d"],
  ["Brazos Vet Group", "Filed a $4M raise with the SEC", "amber", "Funding", "5d"],
  ["Lakeline Smiles", "New practice owner started", "grey", "Leadership", "1w"],
];

export function SignalsMoment() {
  return (
    <MomentLoop label="climbOS for Mac: buying signals such as a new office, hiring and funding">
      <Frame title="Signals" icon={<IconIntent />}>
        <ul className="flex flex-col px-2 py-2">
          {SIGNALS.map(([company, what, tone, kind, ago], i) => (
            <li key={company} className={`m-in-${i * 2 + 1} flex gap-3 rounded-control px-2 py-2`}>
              <CompanyTile name={company} i={i} />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 truncate text-meta text-fg-2">{company}</span>
                  <span className="tnum ml-auto text-meta text-fg-3">{ago}</span>
                </span>
                <span className="text-ui">{what}</span>
                <Tag tone={tone}>{kind}</Tag>
              </span>
            </li>
          ))}
        </ul>
      </Frame>
    </MomentLoop>
  );
}

// ─── Sequence: the steps of a campaign, with variants and merge fields ──────────────────────────────

const STEPS: [string, ReactNode, string, ReactNode][] = [
  ["Day 1", <IconMail key="i" />, "Email", <>New patients for <span key="f" className={field}>{"{{company}}"}</span></>],
  ["Day 3", <IconMail key="i" />, "Email", "Re: the second office"],
  ["Day 6", <IconUser key="i" />, "Task", <>Call <span key="f" className={field}>{"{{first_name}}"}</span></>],
  ["Day 9", <IconMail key="i" />, "Email", "Should I close the loop?"],
];

export function SequenceMoment() {
  return (
    <MomentLoop label="climbOS for Mac: a four-step sequence with emails, a call task and merge fields">
      <Frame title="Sequence" icon={<IconCompose />} meta="Texas dental">
        <div className="flex items-center gap-1 border-b border-line px-4 py-2">
          <span className="inline-flex h-6 items-center rounded-chip bg-lime px-2 text-meta font-medium text-lime-ink">Variant A</span>
          <span className="inline-flex h-6 items-center rounded-chip px-2 text-meta text-fg-2">Variant B</span>
          <span className="ml-auto text-meta text-fg-3">4 steps, 9 days</span>
        </div>
        <ol className="flex flex-col px-4 py-3">
          {STEPS.map(([day, icon, kind, text], i) => (
            <li key={day} className={`m-in-${i * 2 + 1} relative flex gap-3 pb-3 last:pb-0`}>
              {i < STEPS.length - 1 && <span aria-hidden className="absolute bottom-0 left-[13px] top-7 w-px bg-line-2" />}
              <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-2 text-fg-2 [&>svg]:size-3.5">{icon}</span>
              <span className="flex min-w-0 flex-col pt-0.5">
                <span className="tnum text-meta text-fg-3">
                  {day}, {kind}
                </span>
                <span className="truncate text-ui">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </Frame>
    </MomentLoop>
  );
}

// ─── Ask climbOS: a question, an answer from your data, and a yes before it acts ────────────────────

export function AskMoment() {
  return (
    <MomentLoop label="Ask climbOS: a question about this week's replies, an answer and an offer to draft replies">
      <Frame title="Ask climbOS" icon={<IconAsk />} meta={<kbd className="rounded-tiny border border-line-2 px-1 font-sans text-caption">⌘J</kbd>}>
        <div className="flex flex-col gap-3 px-4 py-3">
          <p className="m-type self-end whitespace-nowrap rounded-control bg-surface-2 px-3 py-2 text-ui">Who wants a call this week?</p>
          <div className="m-in-4 flex flex-col gap-2 text-ui">
            <p>Two people asked for times:</p>
            <ul className="flex flex-col gap-1 text-fg-2">
              <li>Dana Ruiz, Harbor View Dental</li>
              <li>Luis Romero, Hill Country Dental</li>
            </ul>
          </div>
          <div className="m-in-6 flex flex-col gap-2 rounded-control border border-line-2 p-2.5">
            <p className="text-ui">Draft a reply to each of them?</p>
            <div className="flex gap-1.5">
              <span className="inline-flex h-7 items-center rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">Draft replies</span>
              <span className="inline-flex h-7 items-center rounded-control border border-line-2 px-2.5 text-meta">Not now</span>
            </div>
          </div>
          <p className="flex items-center gap-1.5 text-meta text-fg-3">
            <IconLock className="size-3" /> Emails and phone numbers are masked
          </p>
        </div>
      </Frame>
    </MomentLoop>
  );
}

// ─── Unibox: replies arrive and are labelled, and the labels act ────────────────────────────────────

const REPLIES: [string, string, Tone, string, ReactNode | null][] = [
  ["Dana Ruiz", "Yes, send over some times for Thursday.", "green", "Interested", null],
  ["Marcus Bell", "Not this quarter. Try me again in March.", "grey", "Not now", <><IconCalendar className="size-3" /> Follow-up task on March 3</>],
  ["Priya Nair", "I'm out of the office until Monday.", "blue", "Out of office", <><IconCirclePause className="size-3" /> Sequence paused until she&apos;s back</>],
  ["Tom Becker", "Thanks, but we already have an agency.", "red", "Not interested", null],
];

export function UniboxMoment() {
  return (
    <MomentLoop label="The climbOS Unibox: replies labelled Interested, Not now, Out of office and Not interested">
      <Frame title="Unibox" icon={<IconInbox />} meta="All mailboxes">
        <div className="flex items-center gap-1 overflow-hidden border-b border-line px-3 py-2">
          {[["All", "24"], ["Interested", "6"], ["Not now", "4"], ["Out of office", "3"]].map(([l, n], i) => (
            <span key={l} className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-chip px-2 text-meta ${i === 0 ? "bg-lime font-medium text-lime-ink" : "text-fg-2"}`}>
              {l} <span className="tnum opacity-70">{n}</span>
            </span>
          ))}
        </div>
        <ul className="flex flex-col">
          {REPLIES.map(([name, text, tone, label, effect], i) => (
            <li key={name} className={`m-in-${i * 2 + 1} flex gap-3 border-b border-line px-4 py-3 last:border-0`}>
              <Avatar name={name} />
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center gap-2">
                  <span className="text-ui font-medium">{name}</span>
                  <span className="m-stack ml-auto">
                    <span className={`m-out-${i * 2 + 2} text-meta text-fg-3`}>Sorting</span>
                    <Tag tone={tone} className={`m-in-${i * 2 + 2}`}>
                      {label}
                    </Tag>
                  </span>
                </span>
                <span className="truncate text-ui text-fg-2">{text}</span>
                {effect && <span className={`m-in-${i * 2 + 2} flex items-center gap-1.5 text-meta text-sage`}>{effect}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Frame>
    </MomentLoop>
  );
}

// ─── Pipeline: a deal moves to Won and the month's total goes up ────────────────────────────────────

function Deal({ name, value, className = "" }: { name: string; value: string; className?: string }) {
  return (
    <div className={`flex flex-col gap-0.5 rounded-card border border-line-2 bg-surface px-2.5 py-2 shadow-xs ${className}`}>
      <span className="truncate text-meta font-medium">{name}</span>
      <span className="figure text-meta text-fg-2">{value}/mo</span>
    </div>
  );
}

export function PipelineMoment() {
  return (
    <MomentLoop label="climbOS for Mac: a deal moves from Negotiation to Won and the month's won total rises">
      <Frame
        title="Pipeline"
        icon={<IconDeal />}
        meta={
          <span className="m-stack justify-items-end">
            <span className="m-out-5 figure text-fg-2">$18,400 won this month</span>
            <span className="m-in-5 figure text-sage">$24,900 won this month</span>
          </span>
        }
      >
        <div className="grid grid-cols-3 gap-2 p-3">
          {["Proposal", "Negotiation", "Won"].map((c) => (
            <span key={c} className="px-1 text-meta text-fg-3">
              {c}
            </span>
          ))}
          <Deal name="Pecan Street Dental" value="$3,200" />
          <Deal name="Sunbelt Family Dental" value="$4,800" />
          <Deal name="Lakeline Smiles" value="$5,500" />
          <Deal name="Brazos Vet Group" value="$7,000" />
          <Deal name="Harbor View Dental" value="$6,500" className="m-move relative z-10 [--move:calc(100%+8px)]" />
          <span />
        </div>
        <div className="flex items-end gap-2 border-t border-line bg-surface-2 px-4 pb-3 pt-4">
          {[["Jul", 38], ["Aug", 52], ["Sep", 46], ["Oct", 64], ["Nov", 74]].map(([m, h]) => (
            <span key={m} className="flex flex-1 flex-col items-center gap-1.5">
              <span className="w-full rounded-tiny bg-leaf/35" style={{ height: `${h}px` }} />
              <span className="text-caption text-fg-3">{m}</span>
            </span>
          ))}
          <span className="flex flex-1 flex-col items-center gap-1.5">
            <span className="m-stack w-full items-end" style={{ height: "100px" }}>
              <span className="m-out-5 w-full self-end rounded-tiny bg-leaf" style={{ height: "74px" }} />
              <span className="m-in-5 w-full self-end rounded-tiny bg-leaf" style={{ height: "100px" }} />
            </span>
            <span className="text-caption font-medium text-fg">Dec</span>
          </span>
        </div>
      </Frame>
    </MomentLoop>
  );
}
