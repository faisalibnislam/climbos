"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { estimate, hostOf, ids, isPrivate, model, title, webAddress, type Devices, type Mode } from "@climbos/engine";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about, DOLLAR } from "@/lib/format";
import { Button, Card, Field, NumberField, Pad, PageHeader, Radios, Row, Scroll, Select, Switch, TextArea, textLink, Notice } from "@/ui/kit";
import { draft, type Draft, EVERYDAY, useApp } from "./app";
import { useSets } from "./sets";
import { SignInWindow } from "./window";

export function NewTest() {
  const { team } = useApp(), router = useRouter(), { sets } = useSets(), { data: t } = useData("teams.get", { team }), { data: credit } = useData("credits.balance", { team });
  const [d, setD] = useState<Draft>(draft.now), { busy, error, setError, act } = useAct();
  const set = (part: Partial<Draft>) => { draft.now = { ...draft.now, ...part }; setD(draft.now); setError(null); };
  const people = sets.find((s) => s.id === d.set) ?? sets[0]!, most = people.people.length, own = Boolean(t?.customKey.tail);
  const count = Math.min(d.count ?? t?.defaults.visitorCount ?? 10, most), limit = d.limit ?? (t ? t.defaults.spendLimit / DOLLAR : 20);
  const cost = t ? estimate(count, t.defaults.visitorModel, t.defaults.reportModel) * (own ? 1 : 1.5) : null;
  const url = webAddress(d.address), local = url !== null && isPrivate(url), broke = credit !== undefined && !own && credit.balance <= 0;
  const host = url ? hostOf(url) : "", { data: kept } = useData("signIns.list", { team }), saved = Boolean(kept?.some((k) => k.host === host)), needs = d.signedIn && !saved, [signing, setSigning] = useState(false);
  const start = () => act(async () => {
    const run = await call("tests.start", { team, url: d.address, mode: d.mode, task: d.task, devices: d.devices, set: people.id, count, spendLimit: limit, signedIn: d.signedIn });
    draft.now = { ...draft.now, address: "", task: "" };
    refresh("runs.list");
    router.push(`/app/tests/${run.uuid}`);
  });
  return (
    <>
      <PageHeader title="New test" subtitle="Simulated visitors explore your website and tell you what they think">
        <Button kind="primary" icon="play" disabled={busy || !url || local || broke || needs || (d.mode === "task" && !d.task.trim())} onClick={() => void start()}>{busy ? "Starting…" : "Start test"}</Button>
      </PageHeader>
      <Scroll width="max-w-[768px]">
        <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); if (url && !local && !broke && !needs && !busy) void start(); }}>
          {error && <Notice text={error} />}
          {broke && <Notice tone="amber" text="This team has no credit yet. Add a pack to run a test."><Link href="/app/settings/credits" className="font-medium underline underline-offset-2">Add credit</Link></Notice>}
          <section className="flex flex-col gap-2">
            <h2 className="text-section-title">Website</h2>
            <Field focus={!d.address} label="Website" inputMode="url" placeholder="example.com" height="h-10" value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} />
            {local ? <p className="text-meta text-amber">That address is only reachable from your own computer or network. Test it with climbOS for Mac.</p> : <p className="text-meta text-fg-2">Test websites that are yours or that you have permission to test.</p>}
          </section>
          <Card title="What visitors are told">
            <Pad className="flex flex-col gap-3">
              <Radios<Mode> label="What visitors are told" value={d.mode} onChange={(mode) => set({ mode })} options={ids<Mode>("mode").map((id) => ({ id, title: title("mode", id), note: title("modeHelp", id) }))} />
              {d.mode === "task" && <TextArea label="Task" rows={2} maxLength={1000} placeholder="Find out what delivery to Spain costs" value={d.task} onChange={(task) => set({ task })} />}
            </Pad>
          </Card>
          <Card title="Visitors" note={<div className="flex justify-between gap-4"><span>{people.id === EVERYDAY ? "The first ten cover every age group, both devices and several countries." : ""}</span><Link href={`/app/visitors?set=${encodeURIComponent(people.id)}`} className={textLink}>See visitors</Link></div>}>
            <Row title="Who visits"><Select label="Who visits" value={people.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => set({ set: id })} /></Row>
            <Row title="Number of visitors"><Select label="Number of visitors" value={count} options={[...new Set([3, 5, 10, 15, 20, 30, 40, 50, count, most])].filter((n) => n <= most).sort((a, b) => a - b)} title={String} onChange={(n) => set({ count: n })} /></Row>
            <Row title="Devices"><Select label="Devices" value={d.devices} options={ids<Devices>("devices")} title={(id) => title("devices", id)} onChange={(devices) => set({ devices })} /></Row>
          </Card>
          <Card note={d.signedIn && "Use a test account if you can. Visitors act inside this account, and what it shows goes to Anthropic in screenshots. climbOS stops buttons and requests that would change the account, but a website can work in ways it doesn’t recognize."}>
            <Row title="Visit while signed in"><Switch label="Visit while signed in" on={d.signedIn} onChange={(signedIn) => set({ signedIn })} /></Row>
            {d.signedIn && (url && !local ? <Row title={host}><span className="text-fg-2">{saved ? "Sign-in saved" : "Not signed in"}</span><Button onClick={() => setSigning(true)}>{saved ? "Sign in again…" : "Sign in…"}</Button></Row> : <Row title={<span className="text-fg-2">Enter the website first.</span>} />)}
          </Card>
          <Card title="Cost" note={t && <>{own ? "Anthropic charges your own API key." : "Tests use your team’s credit. You pay for what the test used, not the estimate."}{t.models && <> Visitors play on {model(t.defaults.visitorModel).title}; change that in <Link href="/app/settings/testing" className={textLink}>Settings</Link>.</>}</>}>
            <Row title="Estimate"><span className="tabular-nums text-fg-2">{cost === null ? "…" : about(cost)}</span></Row>
            <Row title="Pause and ask at"><NumberField label="Pause and ask at" prefix="$" min={1} max={500} value={limit} onChange={(n) => set({ limit: n })} /></Row>
          </Card>
        </form>
      </Scroll>
      {signing && url && <SignInWindow address={url} host={host} onClose={() => setSigning(false)} />}
    </>
  );
}
