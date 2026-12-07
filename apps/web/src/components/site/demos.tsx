"use client";

import type { ReactNode } from "react";
import { IconCalendar, IconCheck, IconCirclePause, IconClock, IconLock, IconMail, IconSearch, IconShieldCheck, IconUser } from "@/components/icons";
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

// ─── Find ───────────────────────────────────────────────────────────────────────────────────────────

const QUERY = "Dental practice owners in Texas, 5 to 50 staff";
const Q_START = 700;
const Q_END = typedEnd(QUERY, Q_START, 30);
const PEOPLE = [
  ["Dana Ruiz", "Practice owner", "Harbor View Dental", "Houston", 94],
  ["Marcus Bell", "Owner", "Cedar Ridge Orthodontics", "Dallas", 91],
  ["Priya Nair", "Co-owner", "Lakeline Smiles", "Austin", 88],
  ["Tom Becker", "Owner", "Sunbelt Family Dental", "San Antonio", 84],
  ["Alicia Grant", "Practice owner", "Pecan Street Dental", "Round Rock", 79],
] as const;

export function FindDemo() {
  return (
    <DemoCard
      title="Find the people who fit"
      body="Describe your customer in plain words. climbOS searches 137 million people and ranks the best fits first."
      description="A search for dental practice owners in Texas is read as filters and returns 1,284 people, ranked by fit."
      loop={12000}
      rest={9500}
    >
      {(t) => {
        const sent = t >= Q_END + 350;
        const results = t >= Q_END + 900;
        return (
          <div className="grid lg:h-[30rem] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className={`${pane} border-line max-lg:border-b lg:border-r`}>
              <div className={paneLabel}>
                <IconSearch className="size-3.5" /> Find
              </div>
              <div className="flex flex-col gap-4 p-5">
                <div className="flex flex-col gap-3 rounded-card border border-line-2 bg-white p-3.5 shadow-sm">
                  <p className="min-h-12 text-body">
                    {typed(QUERY, t, Q_START, 30) || <span className="text-fg-3">Describe who you&apos;re looking for…</span>}
                    {!sent && t >= Q_START && <Caret />}
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="tnum text-meta text-fg-3">137.4M people in the Directory</span>
                    <span
                      className={`inline-flex h-7 items-center rounded-control px-2.5 text-meta font-medium transition-[background-color,scale] duration-150 ${
                        t >= Q_END && !sent ? "scale-95 bg-lime-hover" : "bg-lime"
                      } text-lime-ink`}
                    >
                      Search
                    </span>
                  </div>
                </div>
                {sent && (
                  <div className="flex flex-col gap-2">
                    <span className="enter-rise text-meta text-fg-3">Read as</span>
                    <div className="flex flex-wrap gap-1.5">
                      {["Industry: Dental practices", "Location: Texas", "Staff: 5 to 50", "Role: Owner"].map((c, i) =>
                        t >= Q_END + 450 + i * 140 ? (
                          <span key={c} className="enter-rise inline-flex h-7 items-center rounded-chip border border-line-2 bg-surface-2 px-2 text-meta">
                            {c}
                          </span>
                        ) : null,
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className={pane}>
              <div className={`${paneLabel} justify-between`}>
                <span>Results</span>
                {results && <span className="enter-rise tnum text-fg-2">1,284 people, best fit first</span>}
              </div>
              {!results ? (
                <div className="grid flex-1 place-items-center p-10 text-center text-meta text-fg-3 max-lg:min-h-48">The people who fit appear here.</div>
              ) : (
                <ul className="flex flex-col p-2">
                  {PEOPLE.map(([name, role, company, city, fit], i) =>
                    t >= Q_END + 1100 + i * 200 ? (
                      <li key={name} className={`enter-rise flex items-center gap-3 rounded-control px-3 py-2.5 ${i === 0 ? "bg-lime-soft/70" : ""}`}>
                        <Avatar name={name} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-ui font-medium">{name}</span>
                          <span className="truncate text-meta text-fg-2">
                            {role}, {company}
                          </span>
                        </span>
                        <span className="w-24 truncate text-meta text-fg-2 max-sm:hidden">{city}, TX</span>
                        <span className="figure w-8 text-right text-ui">{fit}</span>
                      </li>
                    ) : null,
                  )}
                </ul>
              )}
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
