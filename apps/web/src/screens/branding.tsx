"use client";
// Settings, Branding: a team's own look on its emails to people outside climbOS and on what it shares. The choices on the left save by themselves, and the preview follows them before that.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EMAILS, type EmailKind, LIMITS, type Look, type Picture, usualLook } from "@climbos/engine/brand";
import { both, type Change, changed, hardPairs, type Saved } from "@/lib/branding";
import { type Answer, call, Problem, refresh, useData } from "@/lib/call";
import { Button, Card, Field, Notice, Pad, Row, Segmented, Select, Slider, Switch, Waiting } from "@/ui/kit";
import { manages, type TeamId, useApp } from "./app";
import { ReportAddress, SendingAddress } from "./branding-address";
import { AddressField, ColorField, EditContext, EmailWords, FontFile, FontFiles, FontPick, More, PartOrder, PictureTile, ReportButton, SocialLinks, standIns, useEdit, type Where, Words } from "./branding-parts";
import { EMAIL_NAMES, Preview, type See } from "./branding-preview";

/** How long after the last change it is saved. */
const PAUSE = 700;
const isEmpty = (c: Change) => !c.brand && !c.look && !c.words;
/** One thing the server is told: only the fields that were changed, so that two people on this page don't undo each other. */
type Step = { change: Change; send: (leaving: boolean) => Promise<unknown> };
const steps = (team: TeamId, c: Change): Step[] => [
  ...(c.brand ? [{ change: { brand: c.brand }, send: (leaving: boolean) => call("teams.setBranding", { team, ...c.brand }, undefined, leaving) }] : []),
  ...(c.look ? [{ change: { look: c.look }, send: (leaving: boolean) => call("looks.set", { team, part: c.look }, undefined, leaving) }] : []),
  ...(Object.entries(c.words ?? {}) as [EmailKind, object][]).map(([kind, words]) => ({ change: { words: { [kind]: words } }, send: (leaving: boolean) => call("looks.setWording", { team, kind, ...words }, undefined, leaving) })),
];
/** The settings with everything typed so far over what is saved. One save at a time. What the server refuses goes back to how it was, and what couldn't get there is kept, to be tried again. */
function useSettings(team: TeamId) {
  const { data, error: lost } = useData("looks.get", { team }), [base, setBase] = useState<Saved | undefined>(data), [mine, setMine] = useState<Change>({}), [problem, setProblem] = useState<{ text: string; again: boolean } | null>(null);
  const at = useRef({ waiting: {} as Change, flying: null as Change | null, here: true, timer: undefined as ReturnType<typeof setTimeout> | undefined }).current;
  useEffect(() => { if (data) setBase(data); }, [data]);
  const show = useCallback(() => { if (at.here) setMine(both(at.flying ?? {}, at.waiting)); }, [at]);
  const save = useCallback(async (leaving = false) => {
    clearTimeout(at.timer);
    // A page that goes away can't wait for the save before this one.
    if (isEmpty(at.waiting) || (at.flying && !leaving)) return;
    const all = steps(team, at.waiting);
    if (leaving) { at.waiting = {}; for (const s of all) void s.send(true).catch(() => undefined); return; }
    at.flying = at.waiting; at.waiting = {}; if (at.here) setProblem(null);
    let kept: Change = {}, stuck: Change = {}, wrong: { text: string; again: boolean } | null = null;
    for (const s of all) try { await s.send(false); kept = both(kept, s.change); } catch (e) {
      const again = !(e instanceof Problem) || ["offline", "server", "slow_down"].includes(e.code);
      if (again) stuck = both(stuck, s.change);
      wrong = { text: e instanceof Problem && e.message ? e.message : "That couldn’t be saved.", again };
    }
    // What was typed meanwhile wins over what didn't get there.
    const typed = !isEmpty(at.waiting); at.flying = null; at.waiting = both(stuck, at.waiting);
    if (!isEmpty(kept)) { if (at.here) setBase((b) => b && changed(b, kept)); refresh("looks.get", "teams.get"); }
    show(); if (at.here && wrong) setProblem(wrong);
    if (typed) { clearTimeout(at.timer); if (at.here) at.timer = setTimeout(() => void save(), PAUSE); else void save(); }
  }, [team, at, show]);
  const edit = useCallback((c: Change) => { at.waiting = both(at.waiting, c); show(); clearTimeout(at.timer); at.timer = setTimeout(() => void save(), PAUSE); }, [at, show, save]);
  useEffect(() => { at.here = true; const leave = () => void save(true); addEventListener("pagehide", leave); return () => { at.here = false; removeEventListener("pagehide", leave); void save(); }; }, [save, at]);
  const now = useMemo(() => base && changed(base, mine), [base, mine]);
  return { now, lost, problem, edit, again: () => void save() };
}

export function Branding({ t }: { t: Answer<"teams.get"> }) {
  const { team, role } = useApp(), can = manages(role), { now, lost, problem, edit, again } = useSettings(team), [see, setSee] = useState<See>({ medium: "email", kind: "report", end: false });
  if (!now) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening your branding" />;
  const show = (s: Partial<See>) => setSee((was) => ({ ...was, ...s }));
  // The preview goes to what was changed. A PDF is a report too, so it stays.
  const change = (c: Change, where: Where = {}) => { edit(c); setSee((was) => ({ ...was, end: where.end ?? false, medium: where.in === "email" ? "email" : where.in === "report" && was.medium === "email" ? "report" : was.medium })); };
  return (
    <EditContext.Provider value={{ team, can, now, see, edit: change, show }}>
      {!can && <Notice tone="amber" text="Only the team’s owner and admins can change branding." />}
      {problem && <Notice text={problem.text}>{problem.again && <Button size="small" onClick={again}>Try again</Button>}</Notice>}
      <Card><Row title="Use our branding" note="Emails to people outside climbOS, shared pages, PDFs and the API then show your company and never name climbOS."><Switch label="Use our branding" disabled={!can} on={now.on} onChange={(on) => change({ brand: { on, ...(on && !now.company.trim() ? { company: t.name } : {}) } })} /></Row></Card>
      <div className="flex flex-col gap-3 @min-[750px]/page:grid @min-[750px]/page:grid-cols-[minmax(0,1fr)_minmax(0,46%)] @min-[750px]/page:gap-6">
        <Preview see={see} onSee={show} now={now} />
        {/* On a narrow page a field that gets the keyboard has to come out from under the picture. */}
        <div className="mt-3 flex min-w-0 flex-col gap-7 @max-[750px]/page:[&_:is(input,textarea,button)]:scroll-mt-60 @min-[750px]/page:mt-0">
          <FontFiles />
          <Company /><Logos /><Fonts /><Colors /><Emails /><Reports />
          <section aria-label="Links and address" className="flex flex-col gap-4"><ReportAddress t={t} can={can} /><SendingAddress can={can} on={now.on} />
            <p className="text-meta text-fg-2">Each shared link has its own password, last day and downloads. Set them where you share the report.</p></section>
        </div>
      </div>
    </EditContext.Provider>
  );
}

function Company() {
  const { can, now, edit } = useEdit(), [typed, setTyped] = useState<string | null>(null), none = typed !== null && !typed.trim();
  return (
    <Card title="Your company">
      {/* An empty name isn't kept: the last one stays in use. */}
      <Pad className="flex flex-col gap-1.5"><span>Name</span><Field label="Company" disabled={!can} maxLength={60} aria-invalid={none || undefined} value={typed ?? now.company} onChange={(company) => { setTyped(company); if (company.trim()) edit({ brand: { company } }); }} onBlur={() => setTyped(null)} />{none && <span className="text-meta text-red">Type a name to show on your reports.</span>}</Pad>
      <Pad className="flex flex-col gap-1.5"><span>Website</span><AddressField label="Website" placeholder="example.com" value={now.website} onChange={(website) => edit({ brand: { website } }, { in: "report", end: true })} /></Pad>
      <Pad className="flex flex-col gap-1.5"><span>Footer</span><Words label="Footer" rows={2} most={300} placeholder="Prepared by Example Studio. Questions? hello@example.com" value={now.footer} onChange={(footer) => edit({ brand: { footer } }, { end: true })} /></Pad>
    </Card>
  );
}

const usualOf = (now: Saved): Look => usualLook(now.color);
const SHOWS = [{ id: "wide", title: "Horizontal" }, { id: "square", title: "Square" }, { id: "name", title: "Name only" }] as const;
function Logos() {
  const { can, now, edit } = useEdit(), { logo } = now.look, usual = usualOf(now).logo, { pictures } = now, has = (k: "wide" | "square") => Boolean(pictures[k] ?? pictures[`${k}Dark`]);
  // The first logo of a kind is what somebody wants to see, unless another one shows already.
  const added = (k: "wide" | "square") => () => { if (logo.show !== k && logo.show !== "name" && !has(logo.show)) edit({ look: { logo: { show: k } } }); };
  const pair = (k: "wide" | "square", title: string) => <Pad className="flex flex-col gap-2"><span>{title}</span><div className="flex flex-wrap gap-3"><PictureTile picture={k} title={`${title} on light`} short="On light" added={added(k)} /><PictureTile picture={`${k}Dark`} title={`${title} on dark`} short="On dark" dark spare={pictures[k]} added={added(k)} /></div></Pad>;
  return (
    <Card title="Logos" note="PNG, JPEG, WebP or SVG, up to 3 MB">
      {pair("wide", "Horizontal logo")}{pair("square", "Square logo")}
      <Pad className="flex flex-col gap-2"><span>Shown</span><Segmented label="Which logo shows" disabled={!can} value={logo.show} options={[...SHOWS]} onChange={(show) => edit({ look: { logo: { show } } })} />
        {logo.show !== "name" && !has(logo.show) && <p className="text-meta text-fg-2">Your name shows until you add a {logo.show === "wide" ? "horizontal" : "square"} logo.</p>}</Pad>
      <Row title="Height" note={`${logo.height} pixels`}><Slider label="Logo height" min={18} max={60} value={logo.height} valueText={`${logo.height} pixels`} disabled={!can} onChange={(height) => edit({ look: { logo: { height } } })} className="w-44" /></Row>
      <More changed={logo.align !== usual.align || logo.plate !== usual.plate}>
        <Row title="Place"><Segmented label="Place of the logo" disabled={!can} value={logo.align} options={[{ id: "left", title: "Left" }, { id: "center", title: "Center" }]} onChange={(align) => edit({ look: { logo: { align } } })} /></Row>
        <Row title="White plate" note="A white box behind the logo in a colored header"><Switch label="White plate" disabled={!can} on={logo.plate} onChange={(plate) => edit({ look: { logo: { plate } } })} /></Row>
      </More>
    </Card>
  );
}

function Fonts() {
  const { now } = useEdit();
  return (
    <Card title="Fonts" note={`Gmail and Outlook show the closest standard font: ${standIns(now.look)}.`}>
      <Row title="Headings"><FontPick part="heading" label="Font for headings" /></Row>
      <Row title="Text"><FontPick part="text" label="Font for text" /></Row>
      <More title="Your own font files" changed={Boolean(now.fonts.heading ?? now.fonts.text)}><FontFile part="heading" title="For headings" /><FontFile part="text" title="For text" /></More>
    </Card>
  );
}

const CORNERS = [{ id: "0", title: "Square" }, { id: "4", title: "4 px" }, { id: "8", title: "8 px" }, { id: "12", title: "12 px" }] as const;
function Colors() {
  const { can, now, edit } = useEdit(), { look } = now, usual = usualOf(now), row = (key: keyof Look["color"], title: string, note?: string) => <Row title={title} note={note}><ColorField label={title} value={look.color[key]} onChange={(hex) => edit({ look: { color: { [key]: hex } } })} /></Row>;
  const pairs = hardPairs(look), rest = (["ink", "paper", "page"] as const).some((k) => look.color[k] !== usual.color[k]);
  return (
    <Card title="Colors and shape">
      <Row title="Main color" note="The header and the button follow it"><ColorField label="Main color" value={now.color} onChange={(color) => edit({ brand: { color } })} /></Row>
      {row("header", "Header")}{row("button", "Button")}
      {pairs.length > 0 && <Pad className="flex flex-col gap-2">{pairs.map((p) => <Notice key={p} tone="amber" text={p} />)}</Pad>}
      <Pad className="flex flex-col gap-2"><span>Style of the header</span><Segmented label="Style of the header" disabled={!can} value={look.header} options={[{ id: "color", title: "In color" }, { id: "white", title: "White" }, { id: "banner", title: "With a banner" }]} onChange={(header) => edit({ look: { header } })} />
        {look.header === "banner" && <div className="flex"><PictureTile picture="banner" title="Banner" short="Best at 1200 by 360 pixels" /></div>}</Pad>
      <Pad className="flex flex-col gap-2"><span>Corners</span><Segmented label="Corners" disabled={!can} value={String(look.corners) as (typeof CORNERS)[number]["id"]} options={[...CORNERS]} onChange={(c) => edit({ look: { corners: Number(c) as Look["corners"] } })} /></Pad>
      <More title="More colors" changed={rest}>{row("ink", "Text")}{row("paper", "Paper", "Behind the text")}{row("page", "Page", "Around the paper")}</More>
    </Card>
  );
}

function Emails() {
  const { can, now, see, edit, show } = useEdit(), { email } = now.look, end = { in: "email", end: true } as const;
  return (
    <Card title="Emails">
      <Pad className="flex flex-col gap-1.5"><Select label="Email to change" value={see.kind} options={EMAILS} title={(k) => EMAIL_NAMES[k].title} onChange={(kind) => show({ kind, medium: "email", end: false })} className="w-full" /><p className="text-meta text-fg-2">{EMAIL_NAMES[see.kind].note}</p></Pad>
      <EmailWords key={see.kind} kind={see.kind} />
      <More title="Sign-off, postal address and social links" changed={Boolean(email.signName || email.signRole || email.address || email.social.length)}>
        <Pad className="flex flex-col gap-1.5"><span>Sign-off</span><div className="flex flex-wrap gap-2"><Words label="Name in the sign-off" placeholder="Ann Lee" most={LIMITS.sign} value={email.signName} onChange={(signName) => edit({ look: { email: { signName } } }, end)} className="min-w-36 flex-1" /><Words label="Role in the sign-off" placeholder="Example Studio" most={LIMITS.sign} value={email.signRole} onChange={(signRole) => edit({ look: { email: { signRole } } }, end)} className="min-w-36 flex-1" /></div></Pad>
        <Pad className="flex flex-col gap-1.5"><span>Postal address</span><Words label="Postal address" rows={2} most={LIMITS.address} value={email.address} onChange={(address) => edit({ look: { email: { address } } }, end)} /></Pad>
        {(can || email.social.length > 0) && <SocialLinks />}
      </More>
    </Card>
  );
}

function Reports() {
  const { now, edit } = useEdit(), { report } = now.look, tile = (picture: Picture, title: string, note: string) => <Pad className="flex flex-col gap-1.5"><span>{title}</span><p className="text-meta text-fg-2">{note}</p><div className="flex"><PictureTile picture={picture} title={title} /></div></Pad>;
  return (
    <Card title="Shared reports">
      <Pad className="flex flex-col gap-1.5"><span>Introduction</span><Words label="Introduction" rows={3} most={LIMITS.intro} placeholder="Here is what we found on your website, and what we would fix first." value={report.intro} onChange={(intro) => edit({ look: { report: { intro } } }, { in: "report" })} /></Pad>
      <ReportButton />
      <More title="Order of the parts, icon and link picture" changed={report.order.length > 0 || Boolean(now.pictures.icon ?? now.pictures.preview)}>
        <PartOrder />{tile("icon", "Browser icon", "In the browser’s tab, 128 pixels square")}{tile("preview", "Link picture", "In a message with the link, best at 1200 by 630 pixels")}
      </More>
    </Card>
  );
}
