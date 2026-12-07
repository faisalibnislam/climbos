"use client";

import type { ReactNode } from "react";
import {
  IconAsk,
  IconBell,
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconCircleCheck,
  IconCirclePause,
  IconClock,
  IconCoins,
  IconHome,
  IconInbox,
  IconLock,
  IconMail,
  IconSearch,
  IconSend,
  IconShieldCheck,
  IconTarget,
  IconUpload,
  IconUser,
  IconUsers,
  IconX,
} from "@/components/icons";
import { typed, typedEnd, usePlayhead } from "./playhead";

/*
  The home page's animated examples of climbOS for Mac, one card per major feature. Each plays a short scene on a loop
  while it is on screen, with a pause button; with reduced motion it shows the scene's end and no button. They draw
  only what the app really does.

  Sample data, all made up: Brightline Studio, a small marketing agency in Austin, finding dental practices in Texas.
*/

type Tone = "green" | "amber" | "red" | "blue" | "grey";
const TONES: Record<Tone, string> = {
  green: "bg-lime-soft text-sage",
  amber: "bg-amber-soft text-amber",
  red: "bg-red-soft text-red",
  blue: "bg-blue-soft text-blue",
  grey: "bg-hover text-fg-2",
};

function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`enter-rise inline-flex h-5 w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-chip px-1.5 text-caption ${TONES[tone]}`}>{children}</span>;
}

function Avatar({ name }: { name: string }) {
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2);
  return <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-caption text-sage">{initials}</span>;
}

function Caret() {
  return <span className="ml-px inline-block h-[1.05em] w-px translate-y-[0.2em] bg-fg" />;
}

const field = "rounded-tiny bg-lime-soft px-px text-sage";

/** The card around each example: its name, one line, and pause. */
function DemoCard({
  title,
  body,
  description,
  loop,
  rest,
  children,
}: {
  title: string;
  body: string;
  description: string;
  loop: number;
  rest: number;
  children: (t: number) => ReactNode;
}) {
  const { ref, t, playing, reduced, toggle } = usePlayhead({ loop, rest });
  // The scene fades out over its last half second, then starts again.
  const ending = !reduced && t > loop - 500;
  return (
    <article ref={ref} className="overflow-hidden rounded-panel bg-white text-fg shadow-[0_1px_2px_rgb(30_39_25/0.06),0_24px_64px_-28px_rgb(30_39_25/0.3)] ring-1 ring-line">
      <header className="flex items-start justify-between gap-6 border-b border-line px-5 py-5 sm:px-8 sm:py-6">
        <div className="flex flex-col gap-1">
          <h3 className="font-display text-site-title">{title}</h3>
          <p className="text-body text-fg-2 sm:text-site-lede">{body}</p>
        </div>
        {!reduced && (
          <button
            type="button"
            onClick={toggle}
            aria-label={playing ? `Pause the ${title} example` : `Play the ${title} example`}
            className="grid size-9 shrink-0 place-items-center rounded-control text-fg hover:bg-hover active:scale-[0.97]"
          >
            {playing ? (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="currentColor">
                <rect x="2" y="1.5" width="3" height="9" rx="0.75" />
                <rect x="7" y="1.5" width="3" height="9" rx="0.75" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="currentColor">
                <path d="M3 1.8v8.4a.6.6 0 0 0 .9.5l6.6-4.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5Z" />
              </svg>
            )}
          </button>
        )}
      </header>
      <p className="sr-only">{description} This is an animated example with made-up sample data.</p>
      <div aria-hidden className={`transition-opacity duration-500 ${ending ? "opacity-0" : "opacity-100"}`}>
        {children(t)}
      </div>
    </article>
  );
}

const pane = "flex min-w-0 flex-col";
const paneLabel = "flex h-10 shrink-0 items-center gap-2 border-b border-line px-5 text-meta text-fg-3";

// ─── Find: the whole Leads screen ───────────────────────────────────────────────────────────────────

const QUERY = "Dental practice owners in Texas";
const Q_START = 900;
const Q_END = typedEnd(QUERY, Q_START, 26);
const SENT = Q_END + 350;
const CHIPS = ["Industry: Dental practices", "Location: Texas", "Seniority: Owner"];

// Only screens that work today (no Journeys, Ads, Landing pages or Map listings).
const NAV: [string, { label: string; icon: ReactNode; on?: boolean }[]][] = [
  ["", [{ label: "Overview", icon: <IconHome /> }, { label: "Ask climbOS", icon: <IconAsk /> }]],
  ["Grow", [{ label: "Leads", icon: <IconTarget />, on: true }, { label: "Outreach", icon: <IconSend /> }]],
  ["Workspace", [{ label: "My tasks", icon: <IconCircleCheck /> }, { label: "Approvals", icon: <IconInbox /> }, { label: "Notifications", icon: <IconBell /> }]],
];

const SOURCES: { label: string; body: string; icon: ReactNode; on?: boolean }[] = [
  { label: "Directory", body: "Business people from public sources.", icon: <IconUsers />, on: true },
  { label: "Raised money", body: "US companies that just filed a Form D.", icon: <IconCoins /> },
  { label: "Import a CSV", body: "A spreadsheet of companies or people.", icon: <IconUpload /> },
];

const SENIORITY: [string, string, boolean][] = [
  ["Owner", "1,284", true],
  ["Manager", "2,106", false],
  ["Director", "418", false],
  ["C-suite", "236", false],
  ["Senior", "1,930", false],
];

type Row = { name: string; title: string; level: string; company: string; seen: string; city: string; email: string; check: [Tone, string] };

// What the Directory shows before the search: anyone, across the US.
const BEFORE: Row[] = [
  { name: "Jordan Hale", title: "Operations Manager", level: "Manager · Operations", company: "Northwind Freight", seen: "At least 310 people seen", city: "Denver, CO", email: "jordan.hale@northwind.example", check: ["grey", "Not checked"] },
  { name: "Renee Ortiz", title: "Account Executive", level: "Entry level · Sales", company: "Bluefield Software", seen: "At least 85 people seen", city: "Portland, OR", email: "renee@bluefield.example", check: ["grey", "Not checked"] },
  { name: "Sam Whitaker", title: "IT Director", level: "Director · Engineering", company: "Lakeside Health", seen: "At least 1,200 people seen", city: "Columbus, OH", email: "s.whitaker@lakeside.example", check: ["grey", "Not checked"] },
  { name: "Mia Chen", title: "Marketing Lead", level: "Senior · Marketing", company: "Copper & Pine", seen: "At least 40 people seen", city: "Raleigh, NC", email: "mia@copperpine.example", check: ["grey", "Not checked"] },
];

const AFTER: Row[] = [
  { name: "Dana Ruiz", title: "Practice Owner", level: "Owner · Dentistry", company: "Harbor View Dental", seen: "At least 24 people seen", city: "Houston, TX", email: "dana@harborviewdental.example", check: ["green", "Valid · checked 4 Dec"] },
  { name: "Marcus Bell", title: "Owner and Orthodontist", level: "Owner · Dentistry", company: "Cedar Ridge Orthodontics", seen: "At least 18 people seen", city: "Dallas, TX", email: "marcus@cedarridgeortho.example", check: ["green", "Valid · checked 4 Dec"] },
  { name: "Priya Nair", title: "Co-owner", level: "Owner · Operations", company: "Lakeline Smiles", seen: "At least 31 people seen", city: "Austin, TX", email: "priya@lakelinesmiles.example", check: ["amber", "Catch-all · checked 4 Dec"] },
  { name: "Tom Becker", title: "Owner", level: "Owner · Dentistry", company: "Sunbelt Family Dental", seen: "At least 12 people seen", city: "San Antonio, TX", email: "tom@sunbeltfamilydental.example", check: ["grey", "Not checked"] },
  { name: "Alicia Grant", title: "Practice Owner", level: "Owner · Dentistry", company: "Pecan Street Dental", seen: "At least 9 people seen", city: "Round Rock, TX", email: "alicia@pecanstreetdental.example", check: ["grey", "Not checked"] },
];

function Box({ on }: { on: boolean }) {
  return (
    <span className={`grid size-4 shrink-0 place-items-center rounded-tiny border transition-colors duration-150 ${on ? "border-lime-ink bg-lime-ink text-white" : "border-line-3 bg-white"}`}>
      {on && <IconCheck className="size-2.5" />}
    </span>
  );
}

function PersonRow({ r, i, picked, dim }: { r: Row; i: number; picked: boolean; dim: boolean }) {
  return (
    <div className={`enter-rise grid grid-cols-[1.5rem_minmax(0,2.2fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.6fr)] gap-3 border-b border-line px-3 py-3 max-md:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)] ${picked ? "bg-lime-soft/60" : ""} ${dim ? "opacity-40" : ""}`} style={{ animationDelay: `${i * 70}ms` }}>
      <span className="pt-0.5"><Box on={picked} /></span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui font-medium">{r.name}</span>
        <span className="truncate text-meta text-fg-2">{r.title}</span>
        <span className="truncate text-meta text-fg-3">{r.level}</span>
        {!dim && <span className="truncate text-meta text-sage max-lg:hidden">Matches your buyers: Texas</span>}
      </span>
      <span className="flex min-w-0 gap-2 max-md:hidden">
        <span className="grid size-5 shrink-0 place-items-center rounded-tiny border border-line-2 text-caption text-fg-2">{r.company[0]}</span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-ui">{r.company}</span>
          <span className="truncate text-meta text-fg-3">{r.seen}</span>
        </span>
      </span>
      <span className="truncate text-meta text-fg-2 max-md:hidden">{r.city}</span>
      <span className="flex min-w-0 flex-col items-start gap-1">
        <span className="max-w-full truncate text-meta">{r.email}</span>
        <span className="flex flex-wrap gap-1">
          <span className="inline-flex h-5 items-center rounded-chip border border-line-2 px-1.5 text-caption text-fg-2">Work</span>
          <span className={`inline-flex h-5 items-center whitespace-nowrap rounded-chip px-1.5 text-caption ${TONES[r.check[0]]}`}>{r.check[1]}</span>
        </span>
        <span className="text-meta text-fg-3 max-lg:hidden">
          No phone <span className="text-sage">LinkedIn</span>
        </span>
      </span>
    </div>
  );
}

export function FindDemo() {
  return (
    <DemoCard
      title="Find the people who fit"
      body="Describe your customer in plain words. climbOS searches 137 million people and ranks the best fits first."
      description="The Leads screen: a search for dental practice owners in Texas is read as filters and returns 1,284 people, ranked by fit, and three are picked."
      loop={14000}
      rest={11500}
    >
      {(t) => {
        const sent = t >= SENT;
        const results = t >= SENT + 500;
        const picked = (i: number) => t >= SENT + 3200 + i * 350;
        const nPicked = [0, 1, 2].filter(picked).length;
        return (
          <div className="flex h-[38rem] overflow-hidden bg-white text-left max-md:h-[34rem]">
            {/* Sidebar */}
            <aside className="flex w-52 shrink-0 flex-col gap-4 border-r border-line bg-sidebar px-2.5 py-4 max-lg:hidden">
              <div className="flex items-center gap-2 px-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand/climbos-logo.svg" alt="" width={92} height={16} />
              </div>
              <div className="flex items-center gap-2 px-1.5">
                <span className="grid size-7 place-items-center rounded-chip bg-lime text-caption text-lime-ink">B</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-ui font-medium">Brightline Studio</span>
                  <span className="text-caption text-fg-3">Owner</span>
                </span>
              </div>
              <div className="flex h-8 items-center gap-2 rounded-control border border-line-2 bg-white px-2 text-meta text-fg-3">
                <IconSearch className="size-3.5" /> Search
                <kbd className="ml-auto font-sans text-caption">⌘K</kbd>
              </div>
              {NAV.map(([group, items]) => (
                <div key={group || "top"} className="flex flex-col gap-0.5">
                  {group && <span className="px-2 pb-1 text-caption text-fg-3">{group}</span>}
                  {items.map((it) => (
                    <span key={it.label} className={`flex h-8 items-center gap-2 rounded-control px-2 text-ui [&>svg]:size-4 ${it.on ? "bg-white font-medium text-fg shadow-xs" : "text-fg-2"}`}>
                      {it.icon}
                      {it.label}
                    </span>
                  ))}
                </div>
              ))}
              <div className="mt-auto flex items-center gap-2 px-1.5">
                <span className="grid size-7 place-items-center rounded-full bg-sage-soft text-caption text-sage">MO</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-ui font-medium">Maya Ortiz</span>
                  <span className="text-caption text-fg-3">Brightline Studio</span>
                </span>
              </div>
            </aside>

            {/* The Leads page */}
            <div className="flex min-w-0 flex-1 flex-col gap-4 px-5 pt-5 sm:px-6">
              <div className="flex flex-col gap-1">
                <span className="text-title font-semibold">Leads</span>
                <span className="text-meta text-fg-2">Find businesses that fit, learn about them from their websites, and track every deal.</span>
              </div>
              <div className="flex gap-4 border-b border-line text-ui">
                {["Find", "Companies", "People", "Lists", "Signals", "Pipeline"].map((tab, i) => (
                  <span key={tab} className={`-mb-px pb-2 ${i === 0 ? "border-b-2 border-lime-ink font-medium text-fg" : "text-fg-2"} ${i > 3 ? "max-sm:hidden" : ""}`}>
                    {tab}
                  </span>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2 max-md:hidden">
                {SOURCES.map((s) => (
                  <span key={s.label} className={`flex flex-col gap-0.5 rounded-card border px-3 py-2.5 ${s.on ? "border-leaf bg-lime-soft" : "border-line-2"}`}>
                    <span className="flex items-center gap-1.5 text-ui font-medium [&>svg]:size-3.5">
                      {s.icon} {s.label}
                      {s.on && <IconCheck className="ml-auto size-3.5 text-sage" />}
                    </span>
                    <span className="truncate text-meta text-fg-2">{s.body}</span>
                  </span>
                ))}
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex h-9 items-center gap-2 rounded-control border border-line-2 bg-white px-3 text-ui shadow-xs">
                  <IconSearch className="size-3.5 shrink-0 text-fg-3" />
                  <span className="min-w-0 truncate">
                    {typed(QUERY, t, Q_START, 26) || <span className="text-fg-3">Try &ldquo;VPs of sales at logistics companies in Germany&rdquo;</span>}
                    {!sent && t >= Q_START && <Caret />}
                  </span>
                </div>
                <div className="flex min-h-7 flex-wrap items-center gap-1.5 text-meta">
                  <span className="text-fg-3">Read as</span>
                  {sent ? (
                    CHIPS.map((c, i) =>
                      t >= SENT + i * 150 ? (
                        <span key={c} className="enter-rise inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 bg-surface-2 px-2">
                          {c} <IconX className="size-2.5 text-fg-3" />
                        </span>
                      ) : null,
                    )
                  ) : (
                    <span className="text-fg-3">nothing yet</span>
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-1 gap-4">
                {/* Filters */}
                <div className="flex w-48 shrink-0 flex-col gap-3 max-lg:hidden">
                  <span className="flex items-center justify-between text-ui font-medium">
                    Filters <span className="text-meta font-normal text-fg-3">{sent ? "Clear all (3)" : ""}</span>
                  </span>
                  <span className="flex items-center gap-1.5 border-t border-line pt-3 text-ui">
                    <IconChevronDown className="size-3 text-fg-3" /> Job titles
                  </span>
                  <span className="flex h-8 items-center rounded-control border border-line-2 px-2 text-meta text-fg-3">Is any of</span>
                  <span className="flex items-center gap-1.5 border-t border-line pt-3 text-ui">
                    <IconChevronDown className="size-3 text-fg-3" /> Seniority
                  </span>
                  {SENIORITY.map(([label, n, on]) => (
                    <span key={label} className="flex items-center gap-2 text-meta">
                      <Box on={on && sent} />
                      {label}
                      <span className="tnum ml-auto text-fg-3">{sent ? n : "—"}</span>
                    </span>
                  ))}
                </div>

                {/* Results */}
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex items-end justify-between gap-3">
                    <span className="flex flex-col">
                      <span className="figure text-ui">{results ? "1,284 people" : "137,364,912 people"}</span>
                      <span className="text-meta text-fg-3 max-sm:hidden">
                        {results ? "1,281 new · 3 already in your leads · sorted by fit" : "The whole Directory"}
                      </span>
                    </span>
                    {nPicked > 0 ? (
                      <span className="enter-rise inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">
                        Add {nPicked} to a list
                      </span>
                    ) : (
                      <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-control border border-line-2 px-2.5 text-meta">
                        Sort: Best fit <IconChevronDown className="size-3" />
                      </span>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2">
                    <div className="grid grid-cols-[1.5rem_minmax(0,2.2fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.6fr)] gap-3 border-b border-line bg-surface-2 px-3 py-2 text-meta text-fg-3 max-md:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)]">
                      <Box on={false} />
                      <span>Person</span>
                      <span className="max-md:hidden">Company</span>
                      <span className="max-md:hidden">Location</span>
                      <span>Contact</span>
                    </div>
                    {results
                      ? AFTER.map((r, i) => <PersonRow key={r.name} r={r} i={i} picked={picked(i)} dim={false} />)
                      : BEFORE.map((r, i) => <PersonRow key={r.name} r={r} i={i} picked={false} dim={sent} />)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      }}
    </DemoCard>
  );
}

// ─── Write and approve ──────────────────────────────────────────────────────────────────────────────

const STEPS: [string, ReactNode, string][] = [
  ["Day 1", <IconMail key="i" />, "New patients for {{company}}"],
  ["Day 3", <IconMail key="i" />, "Re: the second office"],
  ["Day 6", <IconUser key="i" />, "Call {{first_name}}"],
  ["Day 9", <IconMail key="i" />, "Should I close the loop?"],
];

export function ApproveDemo() {
  return (
    <DemoCard
      title="Write it, then approve it"
      body="Sequences send from your own Gmail, Outlook or SMTP mailbox, and only after an owner says yes."
      description="A four-step sequence's first email is written, checked and approved by an owner, then scheduled."
      loop={13000}
      rest={11000}
    >
      {(t) => {
        const pointer = t >= 3800;
        const pressed = t >= 4700 && t < 4900;
        const approved = t >= 4900;
        return (
          <div className="grid lg:h-[30rem] lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
            <div className={`${pane} border-line max-lg:hidden lg:border-r`}>
              <div className={paneLabel}>Sequence: Dental practices in Texas</div>
              <ol className="flex flex-col gap-1 p-3">
                {STEPS.map(([day, icon, subject], i) => (
                  <li key={day} className={`flex items-center gap-3 rounded-control px-2.5 py-2.5 ${i === 0 ? "bg-lime-soft" : ""}`}>
                    <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line-2 bg-white text-fg-2 [&>svg]:size-3.5">{icon}</span>
                    <span className="flex min-w-0 flex-col">
                      <span className="tnum text-meta text-fg-3">{day}</span>
                      <span className="truncate text-ui">{subject}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <div className={pane}>
              <div className={paneLabel}>Step 1, email to 248 people</div>
              <div className="flex flex-1 flex-col gap-3 px-5 py-4 text-body">
                <div className="grid grid-cols-[4rem_1fr] gap-y-1.5 text-ui">
                  <span className="text-fg-3">To</span>
                  <span>
                    Dana Ruiz <span className="text-fg-3">Harbor View Dental</span>
                  </span>
                  <span className="text-fg-3">Subject</span>
                  <span>
                    New patients for <span className={field}>Harbor View</span>
                  </span>
                </div>
                <div className="flex flex-col gap-2.5 border-t border-line pt-3 leading-[1.55]">
                  {t >= 500 && (
                    <p className="enter-rise">
                      Hi <span className={field}>Dana</span>,
                    </p>
                  )}
                  {t >= 1100 && (
                    <p className="enter-rise">
                      Saw <span className={field}>Harbor View</span> just opened a second office in Pearland. Congratulations. We help dental practices in
                      Texas fill new chairs with local search and ads.
                    </p>
                  )}
                  {t >= 1800 && <p className="enter-rise">Worth a 15-minute call next week?</p>}
                  {t >= 2200 && <p className="enter-rise">Maya</p>}
                </div>
                {t >= 2900 && (
                  <div className="flex flex-wrap gap-1.5">
                    <Tag tone="green">
                      <IconShieldCheck className="size-3" /> 241 emails valid
                    </Tag>
                    <Tag tone="amber">7 catch-all</Tag>
                    <Tag tone="grey">Sends Tue to Thu, 9 AM to 4 PM</Tag>
                  </div>
                )}
              </div>
              <div className="relative flex min-h-14 items-center gap-3 border-t border-line bg-surface-2 px-5 py-3">
                {!approved ? (
                  <>
                    <span className="flex items-center gap-1.5 text-ui text-amber">
                      <IconClock className="size-3.5" /> Waiting for an owner&apos;s approval
                    </span>
                    <span
                      className={`ml-auto inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-ui font-medium text-lime-ink transition-[background-color,scale] duration-150 ${
                        pressed ? "scale-95 bg-lime-hover" : "bg-lime"
                      }`}
                    >
                      <IconCheck className="size-3.5" /> Approve and send
                    </span>
                  </>
                ) : (
                  <span className="enter-rise flex items-center gap-2 text-ui">
                    <span className="grid size-5 place-items-center rounded-full bg-lime text-lime-ink">
                      <IconCheck className="size-3" />
                    </span>
                    Approved by Maya Ortiz. The first emails go out Tuesday at 9:00 AM.
                  </span>
                )}
                {/* The owner's pointer, moving to the button. */}
                {!approved && (
                  <svg
                    width="18"
                    height="22"
                    viewBox="0 0 18 22"
                    className={`absolute right-14 top-1/2 drop-shadow-sm transition-[translate,opacity] duration-[900ms] ease-[var(--ease-out-quint)] ${
                      pointer ? "translate-x-0 translate-y-0 opacity-100" : "translate-x-36 translate-y-20 opacity-0"
                    }`}
                  >
                    <path d="M1.5 1.5v16.2l4.4-4.1 2.9 6.6 3-1.3-2.9-6.5 6-.4L1.5 1.5Z" fill="white" stroke="#1e2719" strokeWidth="1.5" strokeLinejoin="round" />
                  </svg>
                )}
              </div>
            </div>
          </div>
        );
      }}
    </DemoCard>
  );
}

// ─── Unibox ─────────────────────────────────────────────────────────────────────────────────────────

const REPLIES: { name: string; text: string; tone: Tone; label: string; effect?: ReactNode }[] = [
  { name: "Dana Ruiz", text: "Yes, send over some times for Thursday.", tone: "green", label: "Interested" },
  {
    name: "Marcus Bell",
    text: "Not this quarter. Try me again later.",
    tone: "grey",
    label: "Not now",
    effect: (
      <>
        <IconCalendar className="size-3" /> Follow-up task in 60 days
      </>
    ),
  },
  {
    name: "Priya Nair",
    text: "I'm out of the office until Monday.",
    tone: "blue",
    label: "Out of office",
    effect: (
      <>
        <IconCirclePause className="size-3" /> Sequence paused until she&apos;s back
      </>
    ),
  },
  { name: "Tom Becker", text: "Thanks, but we already have an agency.", tone: "red", label: "Not interested" },
];
const REPLY_TEXT = "Thursday at 2 or 4 PM works on my side. Which suits you?";
const REPLY_START = 5300;

export function UniboxDemo() {
  return (
    <DemoCard
      title="Every reply, sorted"
      body="Replies from every mailbox land in one inbox, labelled. The labels act for you."
      description="Four replies arrive and are labelled Interested, Not now, Out of office and Not interested, then a reply to the interested one is written."
      loop={12000}
      rest={10000}
    >
      {(t) => (
        <div className="grid lg:h-[30rem] lg:grid-cols-[minmax(0,6fr)_minmax(0,6fr)]">
          <div className={`${pane} border-line max-lg:border-b lg:border-r`}>
            <div className={`${paneLabel} justify-between`}>
              <span>Unibox</span>
              <span>All mailboxes</span>
            </div>
            <ul className="flex flex-col">
              {REPLIES.map((r, i) => {
                const at = 500 + i * 900;
                if (t < at) return null;
                return (
                  <li key={r.name} className={`enter-rise flex gap-3 border-b border-line px-5 py-3 ${i === 0 && t >= 4400 ? "bg-lime-soft/70" : ""}`}>
                    <Avatar name={r.name} />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <span className="text-ui font-medium">{r.name}</span>
                        <span className="ml-auto">{t >= at + 600 ? <Tag tone={r.tone}>{r.label}</Tag> : <span className="text-meta text-fg-3">Sorting</span>}</span>
                      </span>
                      <span className="truncate text-ui text-fg-2">{r.text}</span>
                      {r.effect && t >= at + 900 && <span className="enter-rise flex items-center gap-1.5 text-meta text-sage">{r.effect}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className={pane}>
            <div className={paneLabel}>Re: New patients for Harbor View</div>
            {t < 4400 ? (
              <div className="grid flex-1 place-items-center p-10 text-meta text-fg-3 max-lg:min-h-48">Pick a reply to answer it.</div>
            ) : (
              <div className="enter-rise flex flex-1 flex-col gap-4 p-5">
                <div className="flex gap-3">
                  <Avatar name="Dana Ruiz" />
                  <div className="flex flex-col gap-1 text-ui">
                    <span className="font-medium">Dana Ruiz</span>
                    <p className="text-fg-2">Yes, send over some times for Thursday. I&apos;ll bring our office manager along.</p>
                  </div>
                </div>
                <div className="mt-auto flex flex-col gap-3 rounded-card border border-line-2 bg-white p-3.5 shadow-sm">
                  <p className="min-h-10 text-body">
                    {typed(REPLY_TEXT, t, REPLY_START, 40) || <span className="text-fg-3">Write a reply…</span>}
                    {t >= REPLY_START && t < typedEnd(REPLY_TEXT, REPLY_START, 40) && <Caret />}
                  </p>
                  <div className="flex items-center justify-between">
                    <span className="text-meta text-fg-3">From Maya&apos;s Gmail</span>
                    <span className="inline-flex h-7 items-center rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">Send</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </DemoCard>
  );
}

// ─── Ask climbOS ────────────────────────────────────────────────────────────────────────────────────

const ASK = "Which deals could close this month?";
const ASK_START = 800;
const ASK_END = typedEnd(ASK, ASK_START, 30);
const DEALS = [
  ["Harbor View Dental", "Negotiation", "$6,500/mo"],
  ["Lakeline Smiles", "Negotiation", "$5,500/mo"],
  ["Sunbelt Family Dental", "Proposal sent", "$5,500/mo"],
];

export function AskDemo() {
  return (
    <DemoCard
      title="Ask climbOS"
      body="Press ⌘J and ask about your own leads, replies and deals. It checks with you before it acts."
      description="A question about which deals could close this month is answered with three deals, and climbOS offers to draft follow-ups."
      loop={12000}
      rest={10000}
    >
      {(t) => {
        const sent = t >= ASK_END + 300;
        return (
          <div className="flex flex-col items-center gap-6 px-5 py-10 text-center lg:h-[30rem] lg:justify-center">
            {!sent && (
              <div className="flex flex-col gap-1.5">
                <p className="font-display text-site-headline">Your pipeline has answers.</p>
                <p className="text-body text-fg-2">Ask a question. Get the deals behind the answer.</p>
              </div>
            )}
            <div className="flex w-full max-w-lg flex-col gap-3 rounded-card border border-line-2 bg-white p-3.5 text-left shadow-sm">
              <p className="min-h-6 text-body">
                {typed(ASK, t, ASK_START, 30) || <span className="text-fg-3">Ask climbOS…</span>}
                {!sent && t >= ASK_START && <Caret />}
              </p>
              <div className="flex items-center justify-between">
                <kbd className="rounded-tiny border border-line-2 px-1 font-sans text-caption text-fg-3">⌘J</kbd>
                <span className="inline-flex h-7 items-center rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">Ask</span>
              </div>
            </div>
            {sent && (
              <div className="flex w-full max-w-lg flex-col gap-3 text-left">
                {t >= ASK_END + 700 && <p className="enter-rise text-body">Three deals could close this month, $17,500 a month together:</p>}
                <ul className="flex flex-col gap-1.5">
                  {DEALS.map(([name, stage, value], i) =>
                    t >= ASK_END + 1000 + i * 200 ? (
                      <li key={name} className="enter-rise flex items-center gap-3 rounded-card border border-line-2 px-3 py-2">
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-ui font-medium">{name}</span>
                          <span className="text-meta text-fg-3">{stage}</span>
                        </span>
                        <span className="figure text-ui">{value}</span>
                      </li>
                    ) : null,
                  )}
                </ul>
                {t >= ASK_END + 2000 && (
                  <div className="enter-rise flex flex-wrap items-center gap-2 rounded-card bg-surface-2 p-3">
                    <span className="flex-1 text-ui">Draft a follow-up to each of them?</span>
                    <span className="inline-flex h-7 items-center rounded-control bg-lime px-2.5 text-meta font-medium text-lime-ink">Draft follow-ups</span>
                    <span className="inline-flex h-7 items-center rounded-control border border-line-2 bg-white px-2.5 text-meta">Not now</span>
                  </div>
                )}
                {t >= ASK_END + 2000 && (
                  <p className="enter-rise flex items-center gap-1.5 text-meta text-fg-3">
                    <IconLock className="size-3" /> Emails and phone numbers are masked before anything goes to a cloud model.
                  </p>
                )}
              </div>
            )}
          </div>
        );
      }}
    </DemoCard>
  );
}
