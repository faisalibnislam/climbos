"use client";
// Admin > Invitations: who asked, who was invited, and whether anyone may sign up.
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day } from "@/lib/format";
import { Button, Card, Confirm, Field, Notice, NumberField, Pad, Radios, Row, Select, Switch, Tag, Waiting } from "@/ui/kit";
import { roleName, useApp } from "./app";

/** The most credits the platform owner and other staff give at once. The backend holds the same limits. */
export const OWNER_GRANT_MOST = 100_000, STAFF_GRANT_MOST = 10_000;
const SHARED = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\./;
/** A first name for a new team: from their website, else their company address, else their own name. */
export function teamFor(email: string, site = "") {
  const [who = "", host = ""] = email.split("@"), from = site.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#\s]/)[0] || (SHARED.test(host) ? "" : host), word = (from ? from.split(".").at(-2) ?? from : who.split(/[.+_\d]/)[0] || who).slice(0, 50);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Invite someone to a team that exists, or make a team for them that they'll own. */
export function Invites() {
  const { platformOwner } = useApp().me, most = platformOwner ? OWNER_GRANT_MOST : STAFF_GRANT_MOST, { data: teams } = useData("admin.teams", {}), { data: open, error: lost } = useData("admin.invites", {}, 30_000), { data: asked } = useData("requests.list", {}, 30_000), { busy, error, act } = useAct();
  const [email, setEmail] = useState(""), [where, setWhere] = useState<"new" | "team">("new"), [name, setName] = useState(""), [team, setTeam] = useState(""), [role, setRole] = useState<"admin" | "member" | "viewer">("member"), [starting, setStarting] = useState(0), [sent, setSent] = useState(""), [cancels, setCancels] = useState<Answer<"admin.invites">[number] | null>(null);
  const chosen = team || teams?.[0]?.id || "", again = () => refresh("admin.invites", "requests.list", "admin.teams", "admin.search");
  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) && (where === "new" ? name.trim().length > 0 : Boolean(chosen));
  const send = () => void act(async () => {
    await call("admin.invite", { email: email.trim(), ...(where === "new" ? { newTeam: name.trim() } : { team: chosen as never, role }), ...(starting > 0 ? { credits: starting } : {}) });
    setSent(email.trim()); setEmail(""); setName(""); setStarting(0); again();
  });
  return (
    <>
      {platformOwner && <SignUpRule />}
      {asked && asked.length > 0 && <Card title={asked.length === 1 ? "1 request" : `${asked.length} requests`} note="People who asked for an invitation on the website. Inviting someone takes them off this list.">
        {asked.map((r) => (
          <Row key={r.id} title={<span className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{r.email}</span>{r.has && <Tag text={r.has === "account" ? "Has an account" : "Invited"} />}</span>} note={<>{[r.site, r.wants].filter(Boolean).map((x) => <span key={x} className="block break-words">{x}</span>)}Asked {day(r.createdAt)}</>}>
            <Button disabled={busy} onClick={() => { setEmail(r.email); setName(teamFor(r.email, r.site)); setWhere("new"); setSent(""); document.getElementById("invite-someone")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" }); }}>Invite…</Button>
            <Button disabled={busy} onClick={() => void act(async () => { await call("requests.remove", { id: r.id }); again(); })}>Remove</Button>
          </Row>
        ))}
      </Card>}
      <div id="invite-someone" /><Card title="Invite someone" note="They get an email, then sign in with Google or set a password with this address.">
        <Pad className="flex flex-col gap-4">
          <Field label="Email" type="email" placeholder="name@company.com" autoComplete="off" value={email} onChange={(v) => { setEmail(v); setSent(""); }} />
          <Radios label="Team" value={where} onChange={setWhere} options={[{ id: "new", title: "A new team for them", note: "They become its owner when they join." }, { id: "team", title: "A team that exists", note: "They join it with the role you choose." }]} />
          {where === "new" ? <Field label="Team name" placeholder="Team name" maxLength={60} value={name} onChange={setName} /> : (
            <div className="flex flex-wrap gap-3">
              {teams?.length ? <Select label="Team" className="w-64" value={chosen} options={teams.map((t) => t.id as string)} title={(id) => teams.find((t) => t.id === id)?.name ?? ""} onChange={setTeam} /> : <p className="text-fg-2">No teams yet.</p>}
              <Select label="Role" className="w-40" value={role} options={["admin", "member", "viewer"] as const} title={(r) => roleName[r]} onChange={setRole} />
            </div>
          )}
          <div className="flex items-center justify-between gap-4"><span>Starting credits <span className="text-fg-2">(optional)</span></span><NumberField label="Starting credits" min={0} max={most} value={starting} onChange={(n) => setStarting(Math.round(n))} /></div>
          {error && <Notice text={error} />}
          {sent && <Notice tone="sage" text={`Invitation sent to ${sent}.`} />}
          <div className="flex justify-end"><Button kind="primary" disabled={busy || !ready} onClick={send}>{busy ? "Sending…" : "Send invitation"}</Button></div>
        </Pad>
      </Card>
      <Card title="Open invitations" note="Sent and not yet accepted. Each lasts 14 days; sending it again restarts the 14 days.">
        {!open ? (lost ? <Notice text={lost.message} /> : <Waiting text="Loading invitations" />) : !open.length ? <Row title={<span className="text-fg-2">No open invitations</span>} /> : open.map((i) => (
          <Row key={i.id} title={<span className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{i.email}</span><Tag text={roleName[i.role]} /></span>} note={`${i.team}. Sent by ${i.by || "climbOS"}, ends ${day(i.expiresAt)}`}>
            <Button disabled={busy} onClick={() => void act(async () => { await call("admin.resendInvite", { id: i.id }); again(); })}>Send again</Button>
            <Button disabled={busy} onClick={() => setCancels(i)}>Cancel…</Button>
          </Row>
        ))}
      </Card>
      <Confirm open={Boolean(cancels)} title={`Cancel the invitation to ${cancels?.email ?? ""}?`} text="The link in their email stops working. A team made for them stays, empty, until you delete it." actions={[{ title: "Cancel invitation", danger: true, onClick: () => void act(async () => { await call("admin.cancelInvite", { id: cancels!.id }); again(); }) }]} onClose={() => setCancels(null)} />
    </>
  );
}

/** Who can make an account. The website changes its buttons with it, within a few minutes. */
const MISSING = { polar: "Payments: Polar’s keys and all four packages", bot: "The check for scripts: Cloudflare Turnstile’s two keys", claude: "climbOS’s Anthropic key", mail: "Sending email: Resend’s key" } as const;
function SignUpRule() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("models.account", {}), { busy, error, act } = useAct(), [ask, setAsk] = useState(false);
  const set = (open: boolean) => void act(async () => { await call("models.setSignUp", { open }); refresh("models.account"); });
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the sign-up setting" />;
  return (
    <Card title="Sign-up" note="Off, only people you invite can make an account, and the website says climbOS is invite only.">
      <Row title="Anyone can sign up" note="New people get a team of their own, with no credits. The website shows Sign up within five minutes.">
        <Switch label="Anyone can sign up" on={data.openSignUp} disabled={!owner || busy || (!data.openSignUp && data.missing.length > 0)} onChange={(on) => (on ? setAsk(true) : set(false))} />
      </Row>
      {!data.openSignUp && data.missing.length > 0 && <Pad className="flex flex-col gap-1.5 text-fg-2"><p>Before it can open, these are still missing:</p><ul className="flex list-disc flex-col gap-1 pl-5">{data.missing.map((m) => <li key={m}>{MISSING[m]}</li>)}</ul></Pad>}
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={ask} title="Let anyone sign up?" text="Do this once people can buy credits and the terms have been reviewed. You can turn it off again; accounts made meanwhile stay." actions={[{ title: "Open sign-up", onClick: () => set(true) }]} onClose={() => setAsk(false)} />
    </Card>
  );
}

