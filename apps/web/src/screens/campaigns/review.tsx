"use client";
// The last look before a campaign goes: who gets it, what still needs fixing, how it looks to one of them, and the yes.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { call, Problem, refresh, useAct, useData } from "@/lib/call";
import { ApprovalSheet } from "@/ui/approval";
import { Combobox } from "@/ui/combobox";
import { Button, ButtonLink, Card, cx, Icon, Notice, PageHeader, Scroll, Segmented, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { atWords, n, people, WHY } from "./data";
import { EmailFrame } from "./frame";
import { campaignsChanged, LeftOut, SendTest, testCampaign, useMyId, WhenPick } from "./parts";

const FIX: Record<string, { title: string; href: (id: string, segment?: string) => string }> = {
  sending: { title: "Open Sending", href: () => "/app/settings/sending" }, consent: { title: "Open Consent", href: () => "/app/settings/consent" }, segment: { title: "Choose people", href: (id) => `/app/campaigns/${id}` }, from: { title: "Choose a sender", href: (id) => `/app/campaigns/${id}` },
  subject: { title: "Write the subject", href: (id) => `/app/campaigns/${id}` }, email: { title: "Edit the email", href: (id) => `/app/campaigns/${id}/edit` }, when: { title: "Choose when", href: (id) => `/app/campaigns/${id}` },
};
export function Review({ id }: { id: string }) {
  const { team, role } = useApp(), myId = useMyId(), router = useRouter(), admin = manages(role), [waits, setWaits] = useState(false), { data: r, error } = useData("campaigns.review", { team, id }, waits ? 3000 : 20_000), { data: c } = useData("campaigns.get", { team, id }), { data: t } = useData("teams.get", admin ? null : { team });
  const [left, setLeft] = useState(false), [open, setOpen] = useState(false), [when, setWhen] = useState(false), [person, setPerson] = useState<string | null>(null), [size, setSize] = useState<"desktop" | "phone">("desktop"), { busy, error: failed, act } = useAct();
  useEffect(() => setWaits(Boolean(r && !r.audience.counted)), [r]);
  const { data: some } = useData("segments.people", r?.segment ? { team, id: r.segment.id, limit: 100 } : null), { data: seen, error: unseen } = useData("campaigns.preview", c?.doc ? { team, id, ...(person ? { person } : {}) } : null), shown = useMemo(() => some?.items.filter((p) => !p.why).map((p) => ({ id: p.id, title: p.title })), [some]);
  const back = { href: `/app/campaigns/${id}`, title: c?.name ?? "Campaign" };
  if (error) return <><PageHeader title="Review and send" back={back} /><div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("campaigns.review")} /></div></>;
  if (!r || !c) return <><PageHeader title="Review and send" back={back} /><Waiting text="Checking everything" className="p-gutter" /></>;
  if (!["draft", "asked"].includes(r.state)) return <><PageHeader title="Review and send" back={back} /><div className="flex flex-wrap items-center gap-3 p-gutter"><p className="text-fg-2">This campaign was already approved.</p><ButtonLink href={`/app/campaigns/${id}`}>Open the campaign</ButtonLink></div></>;
  const a = r.audience, gone = (["none", "unknown", "stopped", "dead", "topic"] as const).filter((k) => a.left[k] > 0), at = r.when?.at ? atWords(r.when.at, r.when.zone) : "As soon as it’s approved", mine = r.state === "asked" && !admin, admins = t?.people.filter((p) => p.role !== "member" && !p.you).map((p) => ({ id: p.id, title: p.name || p.email, note: p.email })) ?? [];
  const act_ = !r.when?.at ? `Send to ${people(a.people)}` : `Schedule for ${people(a.people)}`;
  const approve = async () => {
    try { await call("campaigns.approve", { team, id, rev: r.rev, people: a.people }); } catch (e) { if (e instanceof Problem) refresh("campaigns.review", "campaigns.get"); throw e; }
    campaignsChanged(); router.push(`/app/campaigns/${id}`);
    // The server holds it for the half minute, so Stop works from anywhere and also when this page is closed.
    if (!r.when?.at) toast({ text: `Sending to ${people(a.people)} in 30 seconds.`, seconds: 28, action: { title: "Stop", onClick: () => void call("campaigns.unschedule", { team, id }).then(() => { campaignsChanged(); toast({ text: "Stopped. Nothing was sent." }); }, (e: unknown) => toast({ text: e instanceof Problem ? e.message : "It couldn’t be stopped. Open the campaign to pause it.", tone: "red" })) } }); else toast({ text: `Scheduled for ${at}.` });
  };
  const line = (label: string, inside: ReactNode) => <div className="grid grid-cols-[72px_1fr] gap-3 px-4 py-2.5"><dt className="text-fg-2">{label}</dt><dd className="min-w-0 break-words">{inside}</dd></div>;
  return (
    <>
      <PageHeader title="Review and send" subtitle="Nothing goes out before the yes" back={back}>
        <SendTest off={!c.doc} run={testCampaign(team, id)} />{!mine && <Button kind="primary" disabled={!r.can || !a.counted || busy} onClick={() => setOpen(true)}>{admin ? "Approve…" : "Ask for approval…"}</Button>}
      </PageHeader>
      <Scroll><div className="flex flex-col gap-4">
        {failed && <Notice text={failed} />}
        {r.state === "asked" && c.ask && <Notice tone="amber" text={`${c.ask.byId === myId ? "You" : (c.ask.by ?? "Someone who left")} asked ${c.ask.of ?? "an admin"} to approve this.${c.ask.note ? ` “${c.ask.note}”` : ""}`}>{(admin || c.ask.byId === myId) && <Button size="small" disabled={busy} onClick={() => void act(async () => { await call("campaigns.withdraw", { team, id }); campaignsChanged(); router.push(`/app/campaigns/${id}`); })}>{c.ask.byId === myId ? "Take it back" : "Send it back"}</Button>}</Notice>}
        <Card title="Who gets it" action={gone.length > 0 && <Button size="small" onClick={() => setLeft(true)}>See who is left out</Button>}>
          {!a.counted ? <Waiting text="Counting who can get it" className="px-4 py-3" /> : <dl className="px-4 py-3 tabular-nums"><div className="flex justify-between gap-4 py-1"><dt>In the segment {r.segment?.name}</dt><dd>{n(a.total)}</dd></div>{gone.map((k) => <div key={k} className="flex justify-between gap-4 py-1 text-fg-2"><dt>{WHY[k]}</dt><dd>−{n(a.left[k])}</dd></div>)}<div className="mt-1 flex justify-between gap-4 border-t border-line-2 pt-2 font-medium"><dt>Get this email</dt><dd>{n(a.people)}</dd></div></dl>}
        </Card>
        <Card title="Checks"><ul className="divide-y divide-line">{r.checks.map((k, i) => { const f = k.fix && FIX[k.fix]; return <li key={i} className="flex flex-wrap items-center gap-3 px-4 py-2.5"><Icon name={k.state === "pass" ? "circle-check" : k.state === "warn" ? "triangle-exclamation" : "circle-xmark"} size={14} label={k.state === "pass" ? "Fine" : k.state === "warn" ? "Worth a look" : "Must be fixed"} className={k.state === "pass" ? "text-sage" : k.state === "warn" ? "text-amber" : "text-red"} /><span className="min-w-0 flex-1 basis-56">{k.text}</span>{f && k.state !== "pass" && (admin || !["sending", "consent"].includes(k.fix!)) && <ButtonLink size="small" href={f.href(id)}>{f.title}</ButtonLink>}</li>; })}</ul></Card>
        <Card title="What goes out"><dl className="divide-y divide-line">
          {line("From", r.from ? `${r.from.name} <${r.from.address}>` : "Nobody chosen yet")}{r.topic && line("Topic", r.topic)}{line("Subject", seen?.subject || r.subject || "Not written yet")}
          {line("When", <div className="flex flex-col gap-3"><div className="flex flex-wrap items-center justify-between gap-2"><span>{r.when ? at : "Not chosen"}</span>{r.state === "draft" && <Button size="small" aria-expanded={when} onClick={() => setWhen(!when)}>{when ? "Done" : "Change"}</Button>}</div>{when && <WhenPick value={r.when} onChange={(w) => void act(async () => { await call("campaigns.save", { team, id, when: w }); refresh("campaigns.review", "campaigns.get", "campaigns.list"); })} />}</div>)}
        </dl></Card>
        <Card title="How it looks" action={<Segmented label="Size" value={size} options={[{ id: "desktop", title: "Desktop", icon: "laptop" }, { id: "phone", title: "Phone", icon: "mobile" }]} onChange={setSize} />}>
          <div className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2"><span className="text-fg-2">Shown as</span><Combobox label="Shown as" placeholder="You" clearable value={person} options={shown} onChange={setPerson} className="w-60" /></div>
            {unseen ? <Failed text={unseen.message} onAgain={() => refresh("campaigns.preview")} /> : !c.doc ? <p className="text-fg-2">The email isn’t written yet.</p> : !seen ? <Waiting text="Drawing the email" /> : <EmailFrame title="The email as it’s sent" html={seen.html} className={cx("mx-auto h-[640px] w-full rounded-card border border-line-2", size === "phone" && "max-w-[360px]")} />}
          </div>
        </Card>
      </div></Scroll>
      {left && <LeftOut id={id} onClose={() => setLeft(false)} />}
      <ApprovalSheet open={open} onClose={() => setOpen(false)} title={admin ? (r.when?.at ? "Schedule this campaign?" : "Send this campaign?") : "Ask for approval"} what={r.name} from={r.from ? `${r.from.name} <${r.from.address}>` : undefined} to={{ count: a.people, noun: a.people === 1 ? "person" : "people", who: r.segment?.name ?? "", left: gone.map((k) => ({ count: a.left[k], why: WHY[k]!.toLowerCase() })), onSee: () => { setOpen(false); setLeft(true); } }} when={at}
        checks={r.checks.filter((k) => k.state !== "pass").map(({ state, text }) => ({ state, text }))} act={{ title: act_, doing: r.when?.at ? "Scheduling" : "Sending", run: approve }}
        ask={admin ? undefined : { admins, run: async (of, note) => { await call("campaigns.ask", { team, id, rev: r.rev, of: of as NonNullable<Parameters<typeof call<"campaigns.ask">>[1]["of"]>, note: note || undefined }); campaignsChanged(); router.push(`/app/campaigns/${id}`); } }} />
    </>
  );
}
