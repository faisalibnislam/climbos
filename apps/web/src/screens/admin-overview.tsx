"use client";
// Admin's first page: what came in and went out, where the money goes, what needs a person and whether everything works. Money is for the platform owner.
import type { ReactNode } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { creditNumber, day, money, plural, when } from "@/lib/format";
import { Button, cx, Icon, Meter, Notice, PANEL, textLink, Waiting } from "@/ui/kit";
import type { IconName } from "@/ui/icons";
import type { AdminPage } from "./admin";
import { cents, Figures, WhereItGoes } from "./admin-figures";
import { useApp } from "./app";

type Need = Answer<"admin.needs">[number];
const KINDS: Record<Need["kind"], [string, IconName]> = { order: ["Payment without credits", "triangle-exclamation"], payment: ["Card refused", "triangle-exclamation"], refund: ["Refund", "rotate-left"], tests: ["Tests keep breaking", "triangle-exclamation"], fast: ["Spends far more than usual", "bolt"], listening: ["Listening has stopped", "triangle-exclamation"], sending: ["Teams’ own sending addresses", "triangle-exclamation"] };
const whole = (n: number) => n.toLocaleString("en-US"), HOUR = 3_600_000;

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className={cx(PANEL, "min-w-0")}><div className="flex items-baseline justify-between gap-3 pb-3.5"><h2 className="text-title">{title}</h2>{action}</div>{children}</section>;
}
const To = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => <button type="button" onClick={onClick} className={cx(textLink, "min-h-6 text-meta font-medium")}>{children}</button>;

/** What each key spent of its month. */
function Limits() {
  const { data: claude } = useData("models.account", {}, 15_000), { data: google } = useData("models.listenAccount", {}, 15_000);
  const line = (name: string, a: { spent: number; monthLimit: number } | undefined) => a && <div key={name} className="flex flex-col gap-1.5"><div className="flex justify-between gap-3"><span>{name}</span><span className={cx("tabular-nums", a.spent >= a.monthLimit * 0.9 ? "text-amber" : "text-fg-2")}>{money(a.spent)} of {money(a.monthLimit)}</span></div><Meter label={`${name}, share of the monthly limit`} value={a.spent} total={a.monthLimit} className="h-2" /></div>;
  return <div className="flex flex-col gap-4">{claude || google ? [line("Claude", claude), line("Google, which listens", google)] : <Waiting text="Reading the limits" />}</div>;
}
type State = "good" | "wait" | "bad" | "off";
const DOT: Record<State, [IconName, string]> = { good: ["circle-check", "text-sage"], wait: ["clock", "text-amber"], bad: ["circle-xmark", "text-red"], off: ["circle-minus", "text-fg-3"] };
/** Each part in words. Only what climbOS knows by itself: nobody outside is asked. */
export function healthLines(h: Answer<"admin.health">, running: number, now = Date.now()): [name: string, state: State, says: string][] {
  return [
    ["Test server", running ? "good" : h.runner && now - h.runner < 24 * HOUR ? "good" : "wait", running ? `${plural(running, "test")} running` : h.runner ? (now - h.runner < 24 * HOUR ? "Ready, asleep while there is nothing to do" : `Not heard of since ${day(h.runner)}. It wakes when a test starts`) : "Not heard of yet"],
    ["Claude", !h.claude.key ? "bad" : h.breaking ? "wait" : "good", !h.claude.key ? "No key, so no test can run" : h.breaking ? "Tests keep breaking" : h.claude.calls ? `${whole(h.claude.calls)} ${h.claude.calls === 1 ? "answer" : "answers"} since yesterday` : "Key saved, nothing asked since yesterday"],
    ["Google", !h.google.key ? "off" : h.google.restsUntil && h.google.restsUntil > now ? "wait" : "good", !h.google.key ? "No key, so videos and sound can’t be tested" : h.google.restsUntil && h.google.restsUntil > now ? `Not answering. Tried again ${when(h.google.restsUntil)}` : "Key saved"],
    ["Email", !h.mail.set ? "bad" : h.mail.stuck ? "wait" : "good", !h.mail.set ? "Not set up" : h.mail.stuck ? `${plural(h.mail.stuck, "email")} can’t be sent` : h.mail.waiting ? `${plural(h.mail.waiting, "email")} on the way` : "Everything is sent"],
    ["Payments", h.payments ? "good" : "off", h.payments ? "Ready" : "Not set up"],
    ["Sign-up", h.signUp ? "good" : "off", h.signUp ? "Open to everyone" : "By invitation only"],
  ];
}
function Health({ running }: { running: number }) {
  const { data, error } = useData("admin.health", {}, 30_000);
  if (!data) return error ? <Notice text={error.message} /> : <Waiting text="Looking at each part" />;
  return <ul className="flex flex-col divide-y divide-line-2">{healthLines(data, running).map(([name, state, says]) => <li key={name} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0"><Icon name={DOT[state][0]} size={14} className={cx("mt-0.5 shrink-0", DOT[state][1])} /><span className="w-24 shrink-0">{name}</span><span className="min-w-0 flex-1 text-fg-2">{says}</span></li>)}</ul>;
}

export function AdminOverview({ onTeam, go }: { onTeam: (id: string) => void; go: (to: AdminPage) => void }) {
  const owner = useApp().me.platformOwner, { data: needs, error: lostNeeds } = useData("admin.needs", {}, 30_000), { data: t, error: lost } = useData("admin.totals", { days: 30 }, 60_000), { data: o } = useData("admin.overview", {}, 15_000), { data: asked } = useData("requests.list", {}, 60_000), { data: open } = useData("admin.invites", {}, 60_000), { busy, error, act } = useAct();
  const m = t?.money, n = t?.now, was = (now: number, before: number, say: (x: number) => string) => (now === before ? "Same as the 30 days before" : `${say(before)} in the 30 days before`), wrong = error ?? lostNeeds?.message ?? lost?.message, waits = asked?.length ?? 0;
  return (
    <>
      {wrong && <Notice text={wrong} />}
      {!t || !n ? <Waiting text="Adding up the days" /> : m ? <Figures list={[
        { name: "Paid by customers", now: cents(m.now.paid), note: was(m.now.paid, m.before.paid, cents) }, { name: "AI", now: money(m.now.cost), note: n.tests ? `${plural(n.tests, "test")}, ${money(m.now.cost / n.tests)} each` : was(m.now.cost, m.before.cost, money) },
        { name: "Servers", now: money(m.now.server), note: "Estimated" }, { name: "Left over", now: money(m.now.profit), tone: m.now.profit < 0 ? "bad" : "good", note: "After fees and refunds", strong: true }, { name: "Tests", now: whole(n.tests), note: o ? `${o.running} running, ${o.queued} waiting` : was(n.tests, t.before.tests, whole) },
      ]} /> : <Figures list={[{ name: "New people", now: whole(n.people), note: was(n.people, t.before.people, whole) }, { name: "New teams", now: whole(n.teams), note: was(n.teams, t.before.teams, whole) }, { name: "Tests", now: whole(n.tests), note: o ? `${o.running} running, ${o.queued} waiting` : was(n.tests, t.before.tests, whole) }, { name: "Credits used", now: creditNumber(n.used), note: was(n.used, t.before.used, creditNumber) }]} />}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @min-[900px]/page:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Needs you">
            {!needs ? <p className="text-fg-2">Looking</p> : <ul className="flex flex-col divide-y divide-line-2">
              {needs.map((x) => <li key={x.id} className="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0"><Icon name={KINDS[x.kind][1]} size={14} className="mt-0.5 shrink-0 text-amber" /><div className="min-w-0 flex-1 basis-52"><p className="font-medium">{KINDS[x.kind][0]} {x.team && <span className="font-normal text-fg-2">{x.team.name}</span>}</p><p className="break-words text-fg-2">{x.text} {when(x.at)}</p></div><div className="flex gap-2">{x.team && <Button size="small" onClick={() => onTeam(x.team!.id)}>Open team</Button>}<Button size="small" disabled={busy} onClick={() => void act(async () => { await call("admin.dealtWith", { id: x.id }); refresh("admin.needs"); })}>Done</Button></div></li>)}
              {waits > 0 && <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"><Icon name="envelope" size={14} className="shrink-0 text-fg-2" /><span className="min-w-0 flex-1">{plural(waits, "request")} for an invitation</span><Button size="small" onClick={() => go("invites")}>Answer</Button></li>}
              {!needs.length && !waits && <li className="flex items-center gap-2 text-fg-2"><Icon name="circle-check" size={14} className="text-sage" />Nothing needs you now</li>}
            </ul>}
            {Boolean(open?.length) && <p className="pt-3 text-meta text-fg-2">{plural(open!.length, "invitation")} not accepted yet.</p>}
          </Panel>
          <Panel title="Health"><Health running={o?.running ?? 0} /></Panel>
        </div>
        {owner && <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Where the money goes" action={<To onClick={() => go("models")}>Models and jobs</To>}>{o?.money ? <WhereItGoes jobs={o.money.jobs} /> : <Waiting text="Adding up the work" />}</Panel>
          <Panel title="This month’s limits" action={<To onClick={() => go("keys")}>Keys and limits</To>}><Limits /></Panel>
        </div>}
      </div>
    </>
  );
}
