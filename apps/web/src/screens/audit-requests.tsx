"use client";
// Audits people asked for on another website, such as an agency's own: every request with its state and report, and the connections they come through.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { creditNumber, credits, day, plural, used, when } from "@/lib/format";
import { typeLook } from "@/lib/test-types";
import { Button, ButtonLink, Card, Confirm, Copy, Empty, Field, Grade, Icon, IconButton, Menu, Notice, PageHeader, Row, Scroll, Sheet, Tabs, Tag, Waiting, inlineLink, type Choice } from "@/ui/kit";
import { languages, type SubjectType } from "@climbos/engine";
import { manages, spends, useApp } from "./app";
import { IntakeRules } from "./intake-rules";

type Ask = Answer<"intake.asks">["asks"][number];
const STATE: Record<Ask["state"], { text: string; tone: "gray" | "amber" | "green" | "red" }> = {
  confirm_email: { text: "Waits for their email", tone: "gray" }, waiting_for_approval: { text: "Waits for you", tone: "amber" }, checking: { text: "Checking", tone: "gray" }, testing: { text: "Being visited", tone: "gray" },
  ready: { text: "Ready", tone: "green" }, refused: { text: "Turned down", tone: "gray" }, failed: { text: "Didn’t work", tone: "red" },
};
/** Asked again often while something is on its way. */
const often = (d?: Answer<"intake.asks">) => (d?.asks.some((a) => a.state === "checking" || a.state === "testing") ? 6000 : 30_000);

export function AuditRequests() {
  const { role } = useApp(), can = manages(role), q = useSearchParams(), router = useRouter(), tab = q.get("tab") === "connections" && can ? "connections" : "requests";
  return (
    <>
      <PageHeader title="Audit requests" subtitle="What people asked you to audit on another website" tabs={can ? <Tabs tabs={[{ id: "requests", title: "Requests" }, { id: "connections", title: "Connections" }]} value={tab} onChange={(t) => router.replace(t === "requests" ? "/app/requests" : "/app/requests?tab=connections")} /> : undefined} />
      <Scroll>{tab === "connections" ? <Connections /> : <Requests can={can} />}</Scroll>
    </>
  );
}

function Requests({ can }: { can: boolean }) {
  const { team, role } = useApp(), { data, error } = useData("intake.asks", { team }, often);
  if (error && !data) return <Notice text={error.message} />;
  if (!data) return <Waiting text="Loading the requests" />;
  if (!data.asks.length) return data.connections
    ? <Empty icon="inbox" title="No requests yet" text="When someone asks for an audit on your website, it stands here with its state and report." />
    : <Empty icon="inbox" title="Audits from your own website" text="Let visitors of your website ask for an audit. climbOS runs it, and the report goes back to them in your name.">{can && <ButtonLink kind="primary" href="/app/requests?tab=connections">Connect a website</ButtonLink>}</Empty>;
  return <Card note={data.asks.length >= 200 ? "The newest 200 are shown." : undefined}>{data.asks.map((a) => <Request key={a.id} a={a} may={spends(role)} can={can} />)}</Card>;
}

/** What goes when somebody is forgotten. A file goes later than the rest only while the test still needs it. */
export function forgetText(a: Pick<Ask, "state" | "files" | "run">) {
  const waits = a.state === "waiting_for_approval" || a.state === "confirm_email", going = a.run !== null && (a.state === "checking" || a.state === "testing"), what = a.files === 1 ? "The file they sent is" : "The files they sent are";
  return `Their name and address are deleted now, and their link to the report stops working.${a.files ? ` ${what} deleted ${going ? "as soon as the test has ended" : "too"}.` : ""}${waits ? " The audit is turned down." : " You keep the report."} It can’t be undone.`;
}

function Request({ a, may, can }: { a: Ask; may: boolean; can: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [asks, setAsks] = useState<"refuse" | "forget" | null>(null), look = typeLook(a.type as SubjectType), state = STATE[a.state];
  const done = () => refresh("intake.asks"), start = () => void act(async () => { await call("intake.approve", { team, id: a.id }); done(); }), who = [a.name, a.company].filter(Boolean).join(", "), waits = a.state === "waiting_for_approval" || a.state === "confirm_email";
  const items: Choice[] = [
    ...(may && a.state === "confirm_email" ? [{ title: "Start without waiting", icon: "play" as const, onClick: start }] : []),
    ...(may && waits ? [{ title: "Turn down", icon: "xmark" as const, onClick: () => setAsks("refuse") }] : []),
    ...(can && !a.forgotten ? [{ title: "Forget who asked…", danger: true, onClick: () => setAsks("forget") }] : []),
  ];
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Icon name={look.icon} size={15} className="text-fg-2" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words font-medium">{a.run ? <Link href={`/app/tests/${a.run}`} className="hover:underline">{a.about}</Link> : a.about}</span><Tag text={state.text} tone={state.tone} /></p>
          <p className="break-words text-meta text-fg-2">{a.forgotten ? "Who asked was forgotten" : <>{who && `${who} · `}{a.email}{a.phone && ` · ${a.phone}`}</>} · {when(a.createdAt)}{a.connection && ` · ${a.connection}`}{a.files > 0 && ` · ${plural(a.files, "file")}`}{a.language && ` · Report in ${languages.find((l) => l.id === a.language)?.title ?? a.language}`}{a.cost > 0 && a.state === "ready" && ` · ${used(a.cost)}`}</p>
          {(a.problem ?? a.headline ?? (a.checks && a.state !== "ready" ? `Technical checks: ${a.checks.score ?? "no"} of 100, ${plural(a.checks.found, "thing")} to fix.` : null)) && <p className={a.problem ? "text-amber" : undefined}>{a.problem ?? a.headline ?? `Technical checks: ${a.checks!.score ?? "no"} of 100, ${plural(a.checks!.found, "thing")} to fix.`}</p>}
        </div>
        {a.grade && <Grade letter={a.grade} size={28} />}
        {may && (a.state === "waiting_for_approval" || a.again) && <Button kind={a.again ? "secondary" : "primary"} disabled={busy} onClick={start}>{busy ? "Starting…" : a.again ? "Start again" : "Start audit"}</Button>}
        {a.run && a.state === "ready" && <ButtonLink href={`/app/tests/${a.run}`}>Read the report</ButtonLink>}
        {items.length > 0 && <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${a.about}`} />} items={items} />}
      </div>
      {error && <div className="pt-2"><Notice text={error} /></div>}
      <Confirm open={asks === "refuse"} title={`Turn down the audit of ${a.about}?`} text="It won’t run. The person isn’t told by climbOS." actions={[{ title: "Turn down", danger: true, onClick: () => void act(async () => { await call("intake.refuse", { team, id: a.id }); done(); }) }]} onClose={() => setAsks(null)} />
      <Confirm open={asks === "forget"} title="Forget who asked?" text={forgetText(a)} actions={[{ title: "Forget", danger: true, onClick: () => void act(async () => { await call("intake.forget", { team, id: a.id }); done(); }) }]} onClose={() => setAsks(null)} />
    </div>
  );
}

function Connections() {
  const { team } = useApp(), { data, error } = useData("intake.list", { team }), { data: t } = useData("teams.get", { team }), { busy, error: failed, act } = useAct();
  const [open, setOpen] = useState<string | null>(null), [naming, setNaming] = useState(false), [name, setName] = useState(""), [secret, setSecret] = useState<string | null>(null), [asks, setAsks] = useState<{ title: string; text: string; go: string; run: () => Promise<unknown> } | null>(null);
  if (error && !data) return <Notice text={error.message} />;
  if (!data || !t) return <Waiting text="Loading the connections" />;
  const shut = !t.doors.api && !t.doors.mcp, renew = async (id: string) => setSecret((await call("intake.renew", { team, id: id as never })).key);
  return (
    <>
      {shut && <Notice tone="amber" text="The API and MCP server aren’t open for this team, so connections don’t work now." />}
      {failed && <Notice text={failed} />}
      <Card title="Websites that ask for audits" action={!shut && <Button size="small" icon="plus" onClick={() => { setName(""); setNaming(true); }}>Connect a website</Button>} note={<>Each can only hand in requests, with a key or with the access you allowed its app. <a href="/docs#requests" className={inlineLink}>How to connect yours</a></>}>
        {!data.intakes.length && <Row title={<span className="text-fg-2">None yet</span>} />}
        {data.intakes.map((x) => { const family = x.app?.family; return (
          <div key={x.id}>
            <Row title={<span className="flex flex-wrap items-center gap-2 font-medium">{x.name}{x.app && !x.app.connected && <Tag text="Disconnected" tone="amber" />}</span>} note={<>{x.app ? x.app.connected ? `Connected by ${x.app.name} with Allow` : `It can’t hand in requests now. Connect it again from ${x.app.name} to go on with these settings` : <span className="font-mono">cos_live_…{x.tail ?? "deleted"}</span>}. {x.usedAt ? `Last used ${day(x.usedAt)}` : "Not used yet"}. {creditNumber(x.spent)} of {credits(x.rules.monthLimit)} this month, {plural(x.count, "request")}.</>}>
              <Button aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? "Close" : "Settings"}</Button>
              <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${x.name}`} />} items={[...(x.app ? (family ? [{ title: "Disconnect…", onClick: () => setAsks({ title: `Disconnect ${x.name}?`, text: `${x.app!.name} can’t hand in requests any more. Audits that are on their way still finish${x.rules.mails === "own" && data.hears.ready ? "" : ", and climbOS writes to the people who asked"}. The settings and requests stay for when you connect it again.`, go: "Disconnect", run: () => call("keys.disconnect", { team, family }) }) }, null] : []) : [{ title: "New key…", onClick: () => setAsks({ title: `Make a new key for ${x.name}?`, text: "The old key stops at once, so put the new one on your server right after.", go: "Make a new key", run: () => renew(x.id) }) }, null]), { title: "Remove…", danger: true, onClick: () => setAsks({ title: `Remove ${x.name}?`, text: `It can’t hand in requests any more${x.app ? ", and its settings are gone" : ""}. Audits that are on their way still finish.`, go: "Remove", run: () => call("intake.remove", { team, id: x.id }) }) }]} />
            </Row>
            {open === x.id && <IntakeRules key={x.id} intake={x} hears={x.hears} />}
          </div>
        ); })}
      </Card>
      {naming && <Sheet open title="Connect a website" onClose={() => setNaming(false)} onSubmit={() => void act(async () => { const made = await call("intake.create", { team, name }); setNaming(false); setSecret(made.key); setOpen(made.id); refresh("intake.list", "auth.me"); })} footer={<><Button onClick={() => setNaming(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !name.trim()}>{busy ? "Connecting…" : "Make its key"}</Button></>}><div className="flex flex-col gap-3"><Field focus label="Website" placeholder="airly.io" maxLength={60} value={name} onChange={setName} />{failed && <Notice text={failed} />}</div></Sheet>}
      {secret && <Sheet open title="Its key" onClose={() => setSecret(null)} footer={<Button kind="primary" onClick={() => setSecret(null)}>Done</Button>}><div className="flex flex-col gap-3"><p className="text-fg-2">Copy it now. We don’t keep it, so it can’t be shown again. Keep it on your server: anyone who has it can ask for audits on your account.</p><div className="flex gap-2"><Field label="Its key" className="font-mono" value={secret} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={secret} /></div></div></Sheet>}
      <Confirm open={asks !== null} title={asks?.title ?? ""} text={asks?.text ?? ""} actions={[{ title: asks?.go ?? "", danger: true, onClick: () => void act(async () => { await asks!.run(); refresh("intake.list", "auth.me", "keys.list"); }) }]} onClose={() => setAsks(null)} />
    </>
  );
}
