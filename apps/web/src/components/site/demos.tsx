"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconAsk,
  IconBell,
  IconCalendar,
  IconChart,
  IconChat,
  IconCheck,
  IconChevronDown,
  IconCircleCheck,
  IconCirclePause,
  IconClock,
  IconCoins,
  IconFlask,
  IconHome,
  IconInbox,
  IconIntent,
  IconLayout,
  IconLock,
  IconMail,
  IconMegaphone,
  IconSearch,
  IconSend,
  IconSpark,
  IconShieldCheck,
  IconTarget,
  IconTrend,
  IconUpload,
  IconUser,
  IconUsers,
  IconX,
} from "@/components/icons";
import { typed, typedEnd, usePlayhead } from "./playhead";

/*
  The home page's product window (ProductDemo below): climbOS for Mac drawn in HTML, never a screenshot, showing only
  what the app really does.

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
const paneLabel = "flex h-10 shrink-0 items-center gap-2 border-b border-line px-5 text-meta text-fg-3";

// ─── Find: the whole Leads screen ───────────────────────────────────────────────────────────────────

const QUERY = "Dental practice owners in Texas";
const Q_START = 900;
const Q_END = typedEnd(QUERY, Q_START, 26);
const SENT = Q_END + 350;
const CHIPS = ["Industry: Dental practices", "Location: Texas", "Seniority: Owner"];

// The app's own sidebar, in its order. Only the items that open a screen of this window are clickable.
const NAV: [string, { label: string; icon: ReactNode }[]][] = [
  ["", [{ label: "Overview", icon: <IconHome /> }, { label: "Ask climbOS", icon: <IconAsk /> }]],
  [
    "Grow",
    [
      { label: "Leads", icon: <IconTarget /> },
      { label: "Outreach", icon: <IconSend /> },
      { label: "Growth plan", icon: <IconSpark /> },
      { label: "Partners", icon: <IconUsers /> },
      { label: "Ads", icon: <IconMegaphone /> },
    ],
  ],
  [
    "Engage",
    [
      { label: "Journeys", icon: <IconMail /> },
      { label: "Content", icon: <IconCalendar /> },
      { label: "Landing pages", icon: <IconLayout /> },
    ],
  ],
  [
    "Understand",
    [
      { label: "Measure", icon: <IconChart /> },
      { label: "Money", icon: <IconCoins /> },
      { label: "Forecast", icon: <IconTrend /> },
      { label: "Customer insights", icon: <IconChat /> },
      { label: "Experiments", icon: <IconFlask /> },
    ],
  ],
  [
    "Workspace",
    [
      { label: "My tasks", icon: <IconCircleCheck /> },
      { label: "Approvals", icon: <IconInbox /> },
      { label: "Notifications", icon: <IconBell /> },
    ],
  ],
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

const cols = "grid grid-cols-[1.5rem_minmax(0,2.2fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.6fr)] gap-3 max-md:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)]";

function PersonRow({ r, i, picked, dim, match, onPick }: { r: Row; i: number; picked: boolean; dim: boolean; match: boolean; onPick?: () => void }) {
  return (
    <div
      onClick={onPick}
      className={`enter-rise ${cols} border-b border-line px-3 py-3 ${onPick ? "cursor-pointer hover:bg-hover" : ""} ${picked ? "bg-lime-soft/60 hover:bg-lime-soft/80" : ""} ${dim ? "opacity-40" : ""}`}
      style={{ animationDelay: `${i * 70}ms` }}
    >
      {onPick ? (
        <button
          type="button"
          aria-label={`${picked ? "Unpick" : "Pick"} ${r.name}`}
          aria-pressed={picked}
          onClick={(e) => {
            e.stopPropagation();
            onPick();
          }}
          className="h-fit pt-0.5"
        >
          <Box on={picked} />
        </button>
      ) : (
        <span className="pt-0.5">
          <Box on={false} />
        </span>
      )}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-ui font-medium">{r.name}</span>
        <span className="truncate text-meta text-fg-2">{r.title}</span>
        <span className="truncate text-meta text-fg-3">{r.level}</span>
        {match && <span className="truncate text-meta text-sage max-lg:hidden">Matches your buyers: Texas</span>}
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

// ─── The app window ───────────────────────────────────────────────────────────────────────────────────

type Screen = "find" | "companies" | "signals" | "approve" | "mailboxes" | "unibox" | "pipeline" | "tasks" | "ask";
type SceneProps = { t: number; go: (s: Screen) => void; touch: () => void; restart: () => void };

const SCREENS: { id: Screen; tab: string; title: string; body: string; loop: number; rest: number }[] = [
  {
    id: "find",
    tab: "Find leads",
    title: "Find the people who fit",
    body: "Describe your customer in plain words. climbOS searches 137 million people and ranks the best fits first.",
    loop: 11000,
    rest: 8800,
  },
  {
    id: "companies",
    tab: "Companies",
    title: "Know each company before you write",
    body: "climbOS reads each company's website and keeps what matters: what they do, where they are, what just changed.",
    loop: 8000,
    rest: 6000,
  },
  {
    id: "signals",
    tab: "Signals",
    title: "Reach out when something changes",
    body: "New offices, hiring, new leaders and fresh funding, on the companies that fit you.",
    loop: 8000,
    rest: 6000,
  },
  {
    id: "approve",
    tab: "Write and approve",
    title: "Write it, then approve it",
    body: "Sequences send from your own Gmail, Outlook or SMTP mailbox, and only after an owner says yes.",
    loop: 9000,
    rest: 7000,
  },
  {
    id: "mailboxes",
    tab: "Mailboxes",
    title: "Your own mailboxes, kept healthy",
    body: "Gmail, Outlook or any SMTP mailbox, each inside its own sending hours, with health you can see.",
    loop: 7000,
    rest: 5000,
  },
  {
    id: "unibox",
    tab: "Unibox",
    title: "Every reply, sorted",
    body: "Replies from every mailbox land in one inbox, labelled. The labels act for you.",
    loop: 10000,
    rest: 8600,
  },
  {
    id: "pipeline",
    tab: "Pipeline",
    title: "Every deal on one board",
    body: "An interested reply puts the person on your pipeline. Move each deal along your own stages.",
    loop: 8000,
    rest: 6000,
  },
  {
    id: "tasks",
    tab: "My tasks",
    title: "Every follow-up on one list",
    body: "Replies and deals turn into tasks with a due date, so nobody is forgotten.",
    loop: 8000,
    rest: 6000,
  },
  {
    id: "ask",
    tab: "Ask climbOS",
    title: "Ask climbOS",
    body: "Press ⌘J and ask about your own leads, replies and deals. It checks with you before it acts.",
    loop: 9000,
    rest: 7000,
  },
];

const navOf: Record<Screen, string> = {
  find: "Leads",
  companies: "Leads",
  signals: "Leads",
  pipeline: "Leads",
  approve: "Outreach",
  mailboxes: "Outreach",
  unibox: "Outreach",
  tasks: "My tasks",
  ask: "Ask climbOS",
};
const navTarget: Record<string, Screen> = { "Ask climbOS": "ask", Leads: "find", Outreach: "approve", Approvals: "approve", "My tasks": "tasks" };

/*
  The home page's product window: climbOS for Mac with made-up sample data. It opens on Leads and plays each screen in
  turn, the tab's bar showing how far along it is. Clicking a tab, a sidebar item or anything inside a screen takes over:
  the tour stops and the screen stays where it is. With reduced motion every screen shows its finished state.
*/
export function ProductDemo() {
  const [screen, setScreen] = useState<Screen>("find");
  const [auto, setAuto] = useState(true);
  const [run, setRun] = useState(0);
  const meta = SCREENS.find((s) => s.id === screen)!;
  const go = useCallback((s: Screen) => {
    setAuto(false);
    setScreen(s);
    setRun((r) => r + 1);
  }, []);
  const next = useCallback(() => setScreen((s) => SCREENS[(SCREENS.findIndex((x) => x.id === s) + 1) % SCREENS.length].id), []);
  const touch = useCallback(() => setAuto(false), []);
  return (
    <article className="overflow-hidden rounded-panel text-fg shadow-[0_1px_2px_rgb(30_39_25/0.06),0_24px_64px_-28px_rgb(30_39_25/0.3)] ring-1 ring-line">
      <header className="flex flex-col items-center gap-0.5 bg-white/75 px-5 py-3.5 text-center backdrop-blur-md sm:px-8 sm:py-4">
        <h3 className="font-display text-site-title">{meta.title}</h3>
        <p className="min-h-[3lh] text-body text-fg-2 sm:min-h-[1lh]">{meta.body}</p>
      </header>
      <Stage key={`${screen}-${run}`} screen={screen} auto={auto} onDone={next} go={go} touch={touch} />
    </article>
  );
}

function Stage({ screen, auto, onDone, go, touch }: { screen: Screen; auto: boolean; onDone: () => void; go: (s: Screen) => void; touch: () => void }) {
  const meta = SCREENS.find((s) => s.id === screen)!;
  const { ref, t, reduced, restart } = usePlayhead({ loop: meta.loop, rest: meta.rest, once: true });
  const done = useRef(false);
  useEffect(() => {
    if (auto && !reduced && t >= meta.loop && !done.current) {
      done.current = true;
      onDone();
    }
  }, [auto, reduced, t, meta.loop, onDone]);
  const ending = auto && !reduced && t > meta.loop - 400;
  const props: SceneProps = { t, go, touch, restart };
  return (
    <div ref={ref} className="bg-white">
      <div role="tablist" aria-label="climbOS screens" className="flex gap-1 overflow-x-auto bg-lime-ink px-3 sm:px-6 [&>:first-child]:ml-auto [&>:last-child]:mr-auto">
        {SCREENS.map((s) => {
          const on = s.id === screen;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => go(s.id)}
              className={`relative h-11 shrink-0 rounded-t-control px-3 text-ui transition-colors ${on ? "font-medium text-white" : "text-white/60 hover:text-white"}`}
            >
              {s.tab}
              {on && (
                <span className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-full bg-white/15">
                  <span className="block h-full bg-lime" style={{ width: auto && !reduced ? `${Math.min(100, (t / meta.loop) * 100)}%` : "100%" }} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex h-[53rem] bg-white text-left max-lg:h-[40rem] max-md:h-[36rem]">
        <Sidebar active={navOf[screen]} go={go} />
        <div role="tabpanel" aria-label={meta.tab} className={`min-w-0 flex-1 overflow-hidden transition-opacity duration-300 ${ending ? "opacity-0" : "opacity-100"}`}>
          {screen === "find" && <FindScene {...props} />}
          {screen === "companies" && <CompaniesScene {...props} />}
          {screen === "signals" && <SignalsScene {...props} />}
          {screen === "approve" && <ApproveScene {...props} />}
          {screen === "mailboxes" && <MailboxesScene {...props} />}
          {screen === "tasks" && <TasksScene {...props} />}
          {screen === "unibox" && <UniboxScene {...props} />}
          {screen === "pipeline" && <PipelineScene {...props} />}
          {screen === "ask" && <AskScene {...props} />}
        </div>
      </div>
    </div>
  );
}

function Sidebar({ active, go }: { active: string; go: (s: Screen) => void }) {
  return (
    <aside className="flex w-52 shrink-0 flex-col gap-3 border-r border-line bg-sidebar px-2.5 py-4 max-lg:hidden">
      <div className="px-1.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/climbos-logo.svg" alt="climbOS" width={92} height={16} />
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
      <nav aria-label="climbOS sidebar" className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      {NAV.map(([group, items]) => (
        <div key={group || "top"} className="flex shrink-0 flex-col gap-px">
          {group && <span className="px-2 pb-0.5 text-caption text-fg-3">{group}</span>}
          {items.map((it) => {
            const on = it.label === active;
            const target = navTarget[it.label];
            const cls = `flex h-7 items-center gap-2 rounded-control px-2 text-left text-ui [&>svg]:size-4 ${on ? "bg-white font-medium text-fg shadow-xs" : "text-fg-2"}`;
            return target ? (
              <button key={it.label} type="button" onClick={() => go(target)} className={`${cls} ${on ? "" : "hover:bg-hover hover:text-fg"}`}>
                {it.icon}
                {it.label}
              </button>
            ) : (
              <span key={it.label} className={cls}>
                {it.icon}
                {it.label}
              </span>
            );
          })}
        </div>
      ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-line px-1.5 pt-3">
        <span className="grid size-7 place-items-center rounded-full bg-sage-soft text-caption text-sage">MO</span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ui font-medium">Maya Ortiz</span>
          <span className="text-caption text-fg-3">Brightline Studio</span>
        </span>
      </div>
    </aside>
  );
}

/** A page's title, one line and its tabs. Tabs that lead to another screen of the window work. */
function PageHead({ title, sub, tabs, active, go }: { title: string; sub: string; tabs?: [string, Screen?][]; active?: string; go: (s: Screen) => void }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="text-title font-semibold">{title}</span>
        <span className="truncate text-meta text-fg-2">{sub}</span>
      </div>
      {tabs && (
        <div className="flex shrink-0 gap-4 overflow-hidden border-b border-line text-ui">
          {tabs.map(([label, target], i) => {
            const on = label === active;
            const cls = `-mb-px shrink-0 pb-2 ${on ? "border-b-2 border-lime-ink font-medium text-fg" : "text-fg-2"} ${i > 3 ? "max-sm:hidden" : ""}`;
            return target && !on ? (
              <button key={label} type="button" onClick={() => go(target)} className={`${cls} hover:text-fg`}>
                {label}
              </button>
            ) : (
              <span key={label} className={cls}>
                {label}
              </span>
            );
          })}
        </div>
      )}
    </>
  );
}

const page = "flex h-full min-h-0 flex-col gap-4 px-5 pt-5 sm:px-6";
const LEADS_TABS: [string, Screen?][] = [["Find", "find"], ["Companies", "companies"], ["People"], ["Lists"], ["Signals", "signals"], ["Pipeline", "pipeline"]];
const OUTREACH_TABS: [string, Screen?][] = [["Campaigns", "approve"], ["Unibox", "unibox"], ["Mailboxes", "mailboxes"], ["Deliverability"]];
const btn = "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-meta font-medium active:scale-[0.97]";

// ─── Find ─────────────────────────────────────────────────────────────────────────────────────────────

function FindScene({ t, go, touch }: SceneProps) {
  const [manual, setManual] = useState<boolean[] | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const sent = t >= SENT;
  const results = t >= SENT + 500;
  const autoPick = (i: number) => i < 3 && t >= SENT + 3000 + i * 350;
  const picked = (i: number) => (manual ? manual[i] : autoPick(i));
  const nPicked = AFTER.filter((_, i) => picked(i)).length;
  const pick = (i: number) => {
    touch();
    setAdded(null);
    setManual((m) => {
      const base = m ?? AFTER.map((_, j) => autoPick(j));
      return base.map((v, j) => (j === i ? !v : v));
    });
  };
  return (
    <div className={page}>
      <PageHead title="Leads" sub="Find businesses that fit, learn about them from their websites, and track every deal." tabs={LEADS_TABS} active="Find" go={go} />
      <div className="grid shrink-0 grid-cols-3 gap-2 max-md:hidden">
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
      <div className="flex shrink-0 flex-col gap-2">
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
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-end justify-between gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="figure text-ui">{results ? "1,284 people" : "137,364,912 people"}</span>
              <span className="truncate text-meta text-fg-3 max-sm:hidden">
                {added !== null ? `Added ${added} to Dental practices in Texas` : results ? "1,281 new · 3 already in your leads · sorted by fit" : "The whole Directory"}
              </span>
            </span>
            {nPicked > 0 ? (
              <button
                type="button"
                onClick={() => {
                  touch();
                  setAdded(nPicked);
                  setManual(AFTER.map(() => false));
                }}
                className={`enter-rise ${btn} bg-lime text-lime-ink hover:bg-lime-hover`}
              >
                Add {nPicked} to a list
              </button>
            ) : added !== null ? (
              <span className={`enter-rise ${btn} text-sage`}>
                <IconCheck className="size-3.5" /> Added {added}
              </span>
            ) : (
              <span className={`${btn} border border-line-2 font-normal`}>
                Sort: Best fit <IconChevronDown className="size-3" />
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2">
            <div className={`${cols} border-b border-line bg-surface-2 px-3 py-2 text-meta text-fg-3`}>
              <Box on={false} />
              <span>Person</span>
              <span className="max-md:hidden">Company</span>
              <span className="max-md:hidden">Location</span>
              <span>Contact</span>
            </div>
            {results
              ? AFTER.map((r, i) => <PersonRow key={r.name} r={r} i={i} picked={picked(i)} dim={false} match onPick={() => pick(i)} />)
              : BEFORE.map((r, i) => <PersonRow key={r.name} r={r} i={i} picked={false} dim={sent} match={false} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Write and approve ────────────────────────────────────────────────────────────────────────────────

const STEPS: [string, ReactNode, string][] = [
  ["Day 1", <IconMail key="i" />, "New patients for {{company}}"],
  ["Day 3", <IconMail key="i" />, "Re: the second office"],
  ["Day 6", <IconUser key="i" />, "Call {{first_name}}"],
  ["Day 9", <IconMail key="i" />, "Should I close the loop?"],
];

function ApproveScene({ t, go, touch }: SceneProps) {
  const [clicked, setClicked] = useState(false);
  const pointer = !clicked && t >= 3800;
  const pressed = !clicked && t >= 4700 && t < 4900;
  const approved = clicked || t >= 4900;
  return (
    <div className={page}>
      <PageHead title="Outreach" sub="Campaigns from your own mailboxes, and every reply in one place." tabs={OUTREACH_TABS} active="Campaigns" go={go} />
      <div className="grid min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
        <div className="flex min-w-0 flex-col border-line max-lg:hidden lg:border-r">
          <div className={paneLabel}>Dental practices in Texas</div>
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
        <div className="flex min-w-0 flex-col">
          <div className={paneLabel}>Step 1, email to 248 people</div>
          <div className="flex flex-1 flex-col gap-3 overflow-hidden px-5 py-4 text-body">
            <div className="grid grid-cols-[4rem_1fr] gap-y-1.5 text-ui">
              <span className="text-fg-3">To</span>
              <span className="truncate">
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
                  Saw <span className={field}>Harbor View</span> just opened a second office in Pearland. Congratulations. We help dental practices in Texas
                  fill new chairs with local search and ads.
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
          <div className="relative flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-t border-line bg-surface-2 px-5 py-3">
            {!approved ? (
              <>
                <span className="flex items-center gap-1.5 text-ui text-amber">
                  <IconClock className="size-3.5" /> Waiting for an owner&apos;s approval
                </span>
                <button
                  type="button"
                  onClick={() => {
                    touch();
                    setClicked(true);
                  }}
                  className={`ml-auto inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-ui font-medium text-lime-ink transition-[background-color,scale] duration-150 hover:bg-lime-hover active:scale-95 ${
                    pressed ? "scale-95 bg-lime-hover" : "bg-lime"
                  }`}
                >
                  <IconCheck className="size-3.5" /> Approve and send
                </button>
              </>
            ) : (
              <span className="enter-rise flex items-center gap-2 text-ui">
                <span className="grid size-5 place-items-center rounded-full bg-lime text-lime-ink">
                  <IconCheck className="size-3" />
                </span>
                Approved by Maya Ortiz. The first emails go out Tuesday at 9:00 AM.
              </span>
            )}
            {!approved && (
              <svg
                width="18"
                height="22"
                viewBox="0 0 18 22"
                aria-hidden
                className={`pointer-events-none absolute right-14 top-1/2 drop-shadow-sm transition-[translate,opacity] duration-[900ms] ease-[var(--ease-out-quint)] ${
                  pointer ? "translate-x-0 translate-y-0 opacity-100" : "translate-x-36 translate-y-20 opacity-0"
                }`}
              >
                <path d="M1.5 1.5v16.2l4.4-4.1 2.9 6.6 3-1.3-2.9-6.5 6-.4L1.5 1.5Z" fill="white" stroke="#1e2719" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Unibox ───────────────────────────────────────────────────────────────────────────────────────────

const REPLIES: { name: string; company: string; short: string; text: string; full: string; tone: Tone; label: string; effect?: ReactNode; draft?: string }[] = [
  {
    name: "Dana Ruiz",
    company: "Harbor View Dental",
    short: "Harbor View",
    text: "Yes, send over some times for Thursday.",
    full: "Yes, send over some times for Thursday. I'll bring our office manager along.",
    tone: "green",
    label: "Interested",
    draft: "Thursday at 2 or 4 PM works on my side. Which suits you?",
  },
  {
    name: "Marcus Bell",
    company: "Cedar Ridge Orthodontics",
    short: "Cedar Ridge",
    text: "Not this quarter. Try me again later.",
    full: "Not this quarter, we're mid-renovation. Try me again later in the year.",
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
    company: "Lakeline Smiles",
    short: "Lakeline Smiles",
    text: "I'm out of the office until Monday.",
    full: "I'm out of the office until Monday with limited access to email.",
    tone: "blue",
    label: "Out of office",
    effect: (
      <>
        <IconCirclePause className="size-3" /> Sequence paused until she&apos;s back
      </>
    ),
  },
  {
    name: "Tom Becker",
    company: "Sunbelt Family Dental",
    short: "Sunbelt",
    text: "Thanks, but we already have an agency.",
    full: "Thanks, but we already have an agency we're happy with.",
    tone: "red",
    label: "Not interested",
  },
];
const REPLY_START = 5300;

function UniboxScene({ t, go, touch }: SceneProps) {
  const [chosen, setChosen] = useState<number | null>(null);
  const open = chosen ?? (t >= 4400 ? 0 : null);
  const r = open === null ? null : REPLIES[open];
  const draft = r?.draft ? (chosen === null ? typed(r.draft, t, REPLY_START, 40) : r.draft) : "";
  return (
    <div className={page}>
      <PageHead title="Outreach" sub="Campaigns from your own mailboxes, and every reply in one place." tabs={OUTREACH_TABS} active="Unibox" go={go} />
      <div className="grid min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex min-w-0 flex-col border-line max-lg:border-b lg:border-r">
          <div className={`${paneLabel} justify-between`}>
            <span>All mailboxes</span>
            <span>4 new</span>
          </div>
          <ul className="flex flex-col">
            {REPLIES.map((x, i) => {
              const at = 500 + i * 900;
              if (chosen === null && t < at) return null;
              const labelled = chosen !== null || t >= at + 600;
              return (
                <li key={x.name} className="enter-rise border-b border-line">
                  <button
                    type="button"
                    onClick={() => {
                      touch();
                      setChosen(i);
                    }}
                    className={`flex w-full gap-3 px-4 py-3 text-left ${open === i ? "bg-lime-soft/70" : "hover:bg-hover"}`}
                  >
                    <Avatar name={x.name} />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-ui font-medium">{x.name}</span>
                        <span className="ml-auto">{labelled ? <Tag tone={x.tone}>{x.label}</Tag> : <span className="text-meta text-fg-3">Sorting</span>}</span>
                      </span>
                      <span className="truncate text-ui text-fg-2">{x.text}</span>
                      {x.effect && (chosen !== null || t >= at + 900) && <span className="enter-rise flex items-center gap-1.5 text-meta text-sage">{x.effect}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="flex min-w-0 flex-col max-lg:hidden">
          <div className={paneLabel}>{r ? `Re: New patients for ${r.short}` : "Reply"}</div>
          {!r ? (
            <div className="grid flex-1 place-items-center p-10 text-meta text-fg-3">Pick a reply to answer it.</div>
          ) : (
            <div key={r.name} className="enter-rise flex flex-1 flex-col gap-4 p-5">
              <div className="flex gap-3">
                <Avatar name={r.name} />
                <div className="flex flex-col gap-1 text-ui">
                  <span className="font-medium">
                    {r.name} <span className="font-normal text-fg-3">{r.company}</span>
                  </span>
                  <p className="text-fg-2">{r.full}</p>
                  {r.effect && <span className="flex items-center gap-1.5 text-meta text-sage">{r.effect}</span>}
                </div>
              </div>
              <div className="mt-auto flex flex-col gap-3 rounded-card border border-line-2 bg-white p-3.5 shadow-sm">
                <p className="min-h-10 text-body">
                  {draft || <span className="text-fg-3">Write a reply…</span>}
                  {chosen === null && r.draft && t >= REPLY_START && t < typedEnd(r.draft, REPLY_START, 40) && <Caret />}
                </p>
                <div className="flex items-center justify-between">
                  <span className="text-meta text-fg-3">From Maya&apos;s Gmail</span>
                  <span className={`${btn} bg-lime text-lime-ink`}>Send</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Pipeline ─────────────────────────────────────────────────────────────────────────────────────────

const STAGES = ["Lead", "Qualified", "Booked or quoted", "Won"];
const DEAL_LIST: { name: string; person: string; value: number; stage: number; from?: string; at?: number; moveAt?: number }[] = [
  { name: "Cedar Ridge Orthodontics", person: "Marcus Bell", value: 4000, stage: 0, from: "From an Interested reply", at: 900 },
  { name: "Pecan Street Dental", person: "Alicia Grant", value: 3000, stage: 0 },
  { name: "Lakeline Smiles", person: "Priya Nair", value: 5500, stage: 1 },
  { name: "Sunbelt Family Dental", person: "Tom Becker", value: 5500, stage: 1 },
  { name: "Harbor View Dental", person: "Dana Ruiz", value: 6500, stage: 2, moveAt: 3200 },
  { name: "Bayou City Smiles", person: "Lena Ford", value: 4500, stage: 3 },
];
const money = (n: number) => `$${n.toLocaleString("en-US")}`;

function PipelineScene({ t, go, touch }: SceneProps) {
  const [moves, setMoves] = useState<Record<string, number>>({});
  const stageOf = (d: (typeof DEAL_LIST)[number]) => Math.min(3, d.stage + (d.moveAt !== undefined && t >= d.moveAt ? 1 : 0) + (moves[d.name] ?? 0));
  const shown = DEAL_LIST.filter((d) => d.at === undefined || t >= d.at || moves[d.name] !== undefined);
  return (
    <div className={page}>
      <PageHead title="Leads" sub="Click a deal to move it to the next stage." tabs={LEADS_TABS} active="Pipeline" go={go} />
      <div className="grid min-h-0 flex-1 gap-3 overflow-x-auto pb-4 [grid-template-columns:repeat(4,minmax(11rem,1fr))]">
        {STAGES.map((stage, si) => {
          const deals = shown.filter((d) => stageOf(d) === si);
          const sum = deals.reduce((a, d) => a + d.value, 0);
          return (
            <div key={stage} className="flex min-w-0 flex-col gap-2 rounded-card bg-surface-2 p-2">
              <div className="flex items-baseline justify-between gap-2 px-1.5 pt-1">
                <span className="truncate text-ui font-medium">
                  {stage} <span className="tnum font-normal text-fg-3">{deals.length}</span>
                </span>
                <span className="figure shrink-0 text-meta text-fg-2">{money(sum)}/mo</span>
              </div>
              {deals.map((d) => (
                <button
                  key={d.name}
                  type="button"
                  onClick={() => {
                    touch();
                    setMoves((m) => ({ ...m, [d.name]: (m[d.name] ?? 0) + 1 }));
                  }}
                  disabled={si === 3}
                  aria-label={si === 3 ? `${d.name}, won` : `Move ${d.name} to ${STAGES[si + 1]}`}
                  className={`enter-rise flex flex-col gap-1 rounded-control border bg-white p-3 text-left shadow-xs transition-colors ${
                    si === 3 ? "border-leaf" : "border-line-2 hover:border-line-3"
                  }`}
                >
                  <span className="truncate text-ui font-medium">{d.name}</span>
                  <span className="truncate text-meta text-fg-3">{d.person}</span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="figure text-meta">{money(d.value)}/mo</span>
                    {si === 3 && <Tag tone="green">Won</Tag>}
                  </span>
                  {d.from && si === 0 && <span className="text-meta text-sage">{d.from}</span>}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Ask climbOS ──────────────────────────────────────────────────────────────────────────────────────

const QUESTIONS = ["Which deals could close this month?", "Who replied this week?"];
const ASK_START = 600;
const DEALS = [
  ["Harbor View Dental", "Booked or quoted", "$6,500/mo"],
  ["Lakeline Smiles", "Qualified", "$5,500/mo"],
  ["Sunbelt Family Dental", "Qualified", "$5,500/mo"],
];

function AskScene({ t, go, touch, restart }: SceneProps) {
  const [q, setQ] = useState(0);
  const ask = QUESTIONS[q];
  const end = typedEnd(ask, ASK_START, 30);
  const sent = t >= end + 300;
  return (
    <div className={page}>
      <PageHead title="Ask climbOS" sub="Questions about your own leads, replies and deals. It checks with you before it acts." go={go} />
      <div className="flex min-h-0 flex-1 flex-col items-center gap-5 overflow-hidden pt-4">
        <div className="flex w-full max-w-xl flex-col gap-3 rounded-card border border-line-2 bg-white p-3.5 text-left shadow-sm">
          <p className="min-h-6 text-body">
            {typed(ask, t, ASK_START, 30) || <span className="text-fg-3">Ask climbOS…</span>}
            {!sent && t >= ASK_START && <Caret />}
          </p>
          <div className="flex items-center justify-between">
            <kbd className="rounded-tiny border border-line-2 px-1 font-sans text-caption text-fg-3">⌘J</kbd>
            <span className={`${btn} bg-lime text-lime-ink`}>Ask</span>
          </div>
        </div>
        <div className="flex w-full max-w-xl flex-wrap items-center gap-1.5 text-meta">
          <span className="text-fg-3">Try</span>
          {QUESTIONS.map((x, i) => (
            <button
              key={x}
              type="button"
              disabled={i === q}
              onClick={() => {
                touch();
                setQ(i);
                restart();
              }}
              className={`inline-flex h-7 items-center rounded-control border px-2.5 ${i === q ? "border-leaf bg-lime-soft text-sage" : "border-line-2 bg-white hover:bg-hover"}`}
            >
              {x}
            </button>
          ))}
        </div>
        {sent && q === 0 && (
          <div className="flex w-full max-w-xl flex-col gap-3 text-left">
            {t >= end + 700 && <p className="enter-rise text-body">Three deals could close this month, $17,500 a month together:</p>}
            <ul className="flex flex-col gap-1.5">
              {DEALS.map(([name, stage, value], i) =>
                t >= end + 1000 + i * 200 ? (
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
            {t >= end + 2000 && (
              <div className="enter-rise flex flex-wrap items-center gap-2 rounded-card bg-surface-2 p-3">
                <span className="flex-1 text-ui">Draft a follow-up to each of them?</span>
                <span className={`${btn} bg-lime text-lime-ink`}>Draft follow-ups</span>
                <span className={`${btn} border border-line-2 bg-white font-normal`}>Not now</span>
              </div>
            )}
          </div>
        )}
        {sent && q === 1 && (
          <div className="flex w-full max-w-xl flex-col gap-3 text-left">
            {t >= end + 700 && <p className="enter-rise text-body">Four people replied this week. One wants to meet:</p>}
            <ul className="flex flex-col gap-1.5">
              {REPLIES.map((x, i) =>
                t >= end + 1000 + i * 180 ? (
                  <li key={x.name} className="enter-rise flex items-center gap-3 rounded-card border border-line-2 px-3 py-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-ui font-medium">{x.name}</span>
                      <span className="truncate text-meta text-fg-3">{x.company}</span>
                    </span>
                    <Tag tone={x.tone}>{x.label}</Tag>
                  </li>
                ) : null,
              )}
            </ul>
            {t >= end + 2000 && (
              <div className="enter-rise flex flex-wrap items-center gap-2 rounded-card bg-surface-2 p-3">
                <span className="flex-1 text-ui">Draft a reply to Dana with times for Thursday?</span>
                <span className={`${btn} bg-lime text-lime-ink`}>Draft reply</span>
                <span className={`${btn} border border-line-2 bg-white font-normal`}>Not now</span>
              </div>
            )}
          </div>
        )}
        {sent && t >= end + 2000 && (
          <p className="enter-rise flex w-full max-w-xl items-center gap-1.5 text-meta text-fg-3">
            <IconLock className="size-3" /> Emails and phone numbers are masked before anything goes to a cloud model.
          </p>
        )}
      </div>
    </div>
  );
}

// ─── Companies ────────────────────────────────────────────────────────────────────────────────────────

const COMPANIES: { name: string; site: string; city: string; staff: string; facts: string[]; signal: string }[] = [
  {
    name: "Harbor View Dental",
    site: "harborviewdental.example",
    city: "Houston, TX",
    staff: "11 to 50 staff",
    facts: ["Family and cosmetic dentistry", "Two offices, Houston and Pearland", "Books new patients online", "Open Saturdays"],
    signal: "Opened a second office",
  },
  {
    name: "Cedar Ridge Orthodontics",
    site: "cedarridgeortho.example",
    city: "Dallas, TX",
    staff: "11 to 50 staff",
    facts: ["Braces and clear aligners", "One office, mid-renovation", "Free first consultation", "Payment plans on the site"],
    signal: "New practice manager",
  },
  {
    name: "Lakeline Smiles",
    site: "lakelinesmiles.example",
    city: "Austin, TX",
    staff: "11 to 50 staff",
    facts: ["General and children's dentistry", "One office in north Austin", "Hiring a hygienist", "Reviews on the home page"],
    signal: "Hiring a hygienist",
  },
  {
    name: "Sunbelt Family Dental",
    site: "sunbeltfamilydental.example",
    city: "San Antonio, TX",
    staff: "1 to 10 staff",
    facts: ["Family dentistry since 2009", "One office", "Works with an agency already", "Spanish spoken"],
    signal: "No recent signals",
  },
];

function CompaniesScene({ t, go, touch }: SceneProps) {
  const [chosen, setChosen] = useState<number | null>(null);
  const open = chosen ?? 0;
  const c = COMPANIES[open];
  const read = (i: number) => chosen !== null || t >= 1400 + i * 650;
  return (
    <div className={page}>
      <PageHead title="Leads" sub="Find businesses that fit, learn about them from their websites, and track every deal." tabs={LEADS_TABS} active="Companies" go={go} />
      <div className="grid min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex min-w-0 flex-col border-line max-lg:border-b lg:border-r">
          <div className={`${paneLabel} justify-between`}>
            <span>4 companies</span>
            <span>Dental practices in Texas</span>
          </div>
          <ul>
            {COMPANIES.map((x, i) => (
              <li key={x.name} className="border-b border-line">
                <button
                  type="button"
                  onClick={() => {
                    touch();
                    setChosen(i);
                  }}
                  className={`flex w-full items-center gap-3 px-4 py-3 text-left ${open === i ? "bg-lime-soft/70" : "hover:bg-hover"}`}
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-control border border-line-2 bg-white text-caption text-fg-2">{x.name[0]}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui font-medium">{x.name}</span>
                    <span className="truncate text-meta text-fg-3">
                      {x.city} · {x.staff}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div key={c.name} className="flex min-w-0 flex-col max-lg:hidden">
          <div className={paneLabel}>{c.site}</div>
          <div className="flex flex-col gap-5 p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-card border border-line-2 bg-white text-ui font-medium">{c.name[0]}</span>
              <span className="flex flex-col">
                <span className="text-title font-semibold">{c.name}</span>
                <span className="text-meta text-fg-3">
                  {c.city} · {c.staff}
                </span>
              </span>
            </div>
            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-2 text-meta text-fg-3">
                From their website
                {!read(c.facts.length - 1) && <span className="text-sage">Reading {c.site}…</span>}
              </span>
              <ul className="flex flex-col gap-1.5">
                {c.facts.map((f, i) =>
                  read(i) ? (
                    <li key={f} className="enter-rise flex items-center gap-2 text-ui">
                      <IconCheck className="size-3.5 text-sage" /> {f}
                    </li>
                  ) : null,
                )}
              </ul>
            </div>
            {read(c.facts.length - 1) && (
              <div className="enter-rise flex flex-col gap-2 border-t border-line pt-4">
                <span className="text-meta text-fg-3">Latest signal</span>
                <span className="flex items-center gap-2 text-ui">
                  <IconIntent className="size-4 text-sage" /> {c.signal}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Signals ──────────────────────────────────────────────────────────────────────────────────────────

const SIGNALS: { kind: string; tone: Tone; company: string; text: string; when: string }[] = [
  { kind: "New office", tone: "green", company: "Harbor View Dental", text: "Opened a second office in Pearland.", when: "2 days ago" },
  { kind: "Hiring", tone: "blue", company: "Lakeline Smiles", text: "Hiring a dental hygienist. More chairs to fill soon.", when: "4 days ago" },
  { kind: "Raised money", tone: "amber", company: "Bayou City Smiles", text: "Filed a Form D for a $2.5M raise.", when: "5 days ago" },
  { kind: "New leader", tone: "grey", company: "Cedar Ridge Orthodontics", text: "Named a new practice manager.", when: "1 week ago" },
];

function SignalsScene({ t, go, touch }: SceneProps) {
  const [added, setAdded] = useState<Record<string, boolean>>({});
  return (
    <div className={page}>
      <PageHead title="Leads" sub="Find businesses that fit, learn about them from their websites, and track every deal." tabs={LEADS_TABS} active="Signals" go={go} />
      <div className="flex gap-1.5 text-meta">
        {["Signals", "Mentions", "Tenders"].map((x, i) => (
          <span key={x} className={`inline-flex h-7 items-center rounded-control px-2.5 ${i === 0 ? "bg-surface-2 font-medium text-fg" : "text-fg-2"}`}>
            {x}
          </span>
        ))}
        <span className="ml-auto inline-flex h-7 items-center text-fg-3">For dental practices in Texas</span>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        {SIGNALS.map((s, i) => {
          const at = 400 + i * 700;
          if (t < at && Object.keys(added).length === 0) return null;
          const isAdded = added[s.company] || (Object.keys(added).length === 0 && i === 0 && t >= 4200);
          return (
            <li key={s.company} className="enter-rise flex items-start gap-3 rounded-card border border-line-2 p-4">
              <span className="mt-0.5 text-sage [&>svg]:size-4">
                <IconIntent />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-ui font-medium">{s.company}</span>
                  <Tag tone={s.tone}>{s.kind}</Tag>
                  <span className="text-meta text-fg-3">{s.when}</span>
                </span>
                <span className="text-ui text-fg-2">{s.text}</span>
              </span>
              {isAdded ? (
                <span className={`enter-rise ${btn} text-sage`}>
                  <IconCheck className="size-3.5" /> In your leads
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    touch();
                    setAdded((a) => ({ ...a, [s.company]: true, ...(Object.keys(a).length === 0 && t >= 4200 ? { [SIGNALS[0].company]: true } : {}) }));
                  }}
                  className={`${btn} border border-line-2 bg-white font-normal hover:bg-hover`}
                >
                  Add to leads
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Mailboxes ────────────────────────────────────────────────────────────────────────────────────────

const MAILBOXES: { address: string; kind: string; health: number; today: string; sent: string; inbox: string; replies: string }[] = [
  { address: "maya@brightline.example", kind: "Gmail", health: 96, today: "38", sent: "412", inbox: "97%", replies: "31" },
  { address: "jon@brightline.example", kind: "Outlook", health: 92, today: "35", sent: "388", inbox: "95%", replies: "24" },
  { address: "hello@brightline.example", kind: "SMTP", health: 88, today: "12", sent: "140", inbox: "93%", replies: "9" },
];

function MailboxesScene({ t, go, touch }: SceneProps) {
  const [paused, setPaused] = useState<Record<string, boolean>>({});
  const grow = Math.min(1, Math.max(0, (t - 400) / 1600));
  const mcols = "grid grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.9fr)] items-center gap-3 max-md:grid-cols-[minmax(0,1fr)_auto]";
  return (
    <div className={page}>
      <PageHead title="Outreach" sub="Campaigns from your own mailboxes, and every reply in one place." tabs={OUTREACH_TABS} active="Mailboxes" go={go} />
      <div className="min-h-0 flex-1 overflow-hidden rounded-t-card border border-b-0 border-line-2">
        <div className={`${mcols} border-b border-line bg-surface-2 px-4 py-2 text-meta text-fg-3`}>
          <span>Mailbox</span>
          <span>Status</span>
          <span className="max-md:hidden">Health</span>
          <span className="max-md:hidden">Today</span>
          <span className="max-md:hidden">Sent (14 days)</span>
          <span className="max-md:hidden">Landed in inbox</span>
          <span className="max-md:hidden">Replies</span>
        </div>
        {MAILBOXES.map((m) => {
          const off = paused[m.address];
          return (
            <div key={m.address} className={`${mcols} border-b border-line px-4 py-3.5`}>
              <span className="flex min-w-0 items-center gap-3">
                <span className="grid size-7 shrink-0 place-items-center rounded-control bg-surface-2 text-fg-2 [&>svg]:size-3.5">
                  <IconMail />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-ui">{m.address}</span>
                  <span className="text-meta text-fg-3">{m.kind} · Sends Tue to Thu, 9 AM to 4 PM</span>
                </span>
              </span>
              <span>
                <button
                  type="button"
                  onClick={() => {
                    touch();
                    setPaused((p) => ({ ...p, [m.address]: !p[m.address] }));
                  }}
                  aria-label={`${off ? "Resume" : "Pause"} ${m.address}`}
                  className="rounded-chip"
                >
                  <Tag tone={off ? "grey" : "green"}>{off ? "Paused" : "Sending"}</Tag>
                </button>
              </span>
              <span className="flex items-center gap-2 max-md:hidden">
                <span className="h-1.5 w-12 overflow-hidden rounded-full bg-line-2">
                  <span className="block h-full rounded-full bg-leaf" style={{ width: `${m.health * grow}%` }} />
                </span>
                <span className="figure text-meta">{Math.round(m.health * grow)}</span>
              </span>
              <span className="figure text-meta max-md:hidden">{off ? "0" : m.today}</span>
              <span className="figure text-meta max-md:hidden">{m.sent}</span>
              <span className="figure text-meta max-md:hidden">{m.inbox}</span>
              <span className="figure text-meta max-md:hidden">{m.replies}</span>
            </div>
          );
        })}
        {t >= 2400 && (
          <p className="enter-rise flex items-center gap-1.5 px-4 py-3 text-meta text-fg-3">
            <IconShieldCheck className="size-3.5 text-sage" /> Nothing is holding these mailboxes back. Click a status to pause or resume a mailbox.
          </p>
        )}
      </div>
    </div>
  );
}

// ─── My tasks ─────────────────────────────────────────────────────────────────────────────────────────

const TASKS: { group: string; title: string; who: string; due: string; from?: string; at?: number }[] = [
  { group: "Today", title: "Send Dana times for Thursday", who: "Dana Ruiz · Harbor View Dental", due: "Today", from: "From an Interested reply", at: 900 },
  { group: "Today", title: "Call Alicia about the Round Rock office", who: "Alicia Grant · Pecan Street Dental", due: "Today" },
  { group: "Upcoming", title: "Check in with Priya after her time off", who: "Priya Nair · Lakeline Smiles", due: "Mon" },
  { group: "Upcoming", title: "Try Marcus again", who: "Marcus Bell · Cedar Ridge Orthodontics", due: "In 60 days", from: "From a Not now reply" },
];

function TasksScene({ t, go, touch }: SceneProps) {
  const [done, setDone] = useState<Record<string, boolean>>({});
  const autoDone = (title: string) => title === TASKS[1].title && t >= 3400;
  const isDone = (title: string) => done[title] ?? autoDone(title);
  return (
    <div className={page}>
      <PageHead title="My tasks" sub="Follow-ups from your replies and deals, in the order they're due." go={go} />
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden">
        {["Today", "Upcoming"].map((g) => (
          <div key={g} className="flex flex-col gap-2">
            <span className="text-meta text-fg-3">{g}</span>
            <ul className="flex flex-col overflow-hidden rounded-card border border-line-2">
              {TASKS.filter((x) => x.group === g).map((x) => {
                if (x.at !== undefined && t < x.at && done[x.title] === undefined) return null;
                const d = isDone(x.title);
                return (
                  <li key={x.title} className="enter-rise border-b border-line last:border-b-0">
                    <button
                      type="button"
                      onClick={() => {
                        touch();
                        setDone((m) => ({ ...m, [x.title]: !d }));
                      }}
                      aria-pressed={d}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover"
                    >
                      <span
                        className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border transition-colors ${d ? "border-leaf bg-leaf text-white" : "border-line-3 bg-white"}`}
                      >
                        {d && <IconCheck className="size-2.5" />}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className={`text-ui ${d ? "text-fg-3 line-through" : "font-medium"}`}>{x.title}</span>
                        <span className="truncate text-meta text-fg-3">{x.who}</span>
                        {x.from && <span className="text-meta text-sage">{x.from}</span>}
                      </span>
                      <span className="shrink-0 text-meta text-fg-2">{x.due}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
