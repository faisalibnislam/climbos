"use client";
// The owner's other products: connecting one, and the page shown until it is.
import { useState, type ReactNode } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { ConnectionCard, type Link } from "@/ui/connection";
import { Button, Empty, Field, Notice, Row, Scroll, Sheet, Waiting, type IconName } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";

export type Partner = Answer<"partners.status">[number];
export type Product = Partner["product"];
export const ABOUT: Record<Product, { name: string; icon: IconName; does: string; things: string; wait: string; key: string }> = {
  livoform: { name: "Livoform", icon: "rectangle-list", does: "Answers from your forms arrive on the right person.", things: "answers", wait: "Connect Livoform and choose the forms that matter.", key: "In Livoform, open Settings, then API, and make a key." },
  meetrao: { name: "Meetrao", icon: "calendar", does: "Bookings arrive on the right person.", things: "bookings", wait: "Connect Meetrao and see every booking on the right person.", key: "In Meetrao, open Settings, then API, and make a key." },
  influaincer: { name: "Influaincer", icon: "share-nodes", does: "Shows what is planned to post and how posts did.", things: "posts", wait: "Connect Influaincer to see what is planned and how posts did.", key: "In Influaincer, open Settings, then API, and make a key." },
  involets: { name: "Involets", icon: "file-invoice", does: "Makes invoices from your deals and shows when they’re paid.", things: "invoices", wait: "Connect Involets to make invoices from deals.", key: "In Involets, open Settings, then API, and make a key." },
};
export function usePartner(product: Product) { const { team } = useApp(), { data, error } = useData("partners.status", { team }, 60_000); return { partner: data?.find((p) => p.product === product), error }; }
const changed = () => refresh("partners.status", "forms.list", "forms.chosen", "meetings.list", "meetings.types", "social.accounts", "social.list", "invoices.list");

export function PartnerCard({ partner: p }: { partner: Partner }) {
  const { team, role } = useApp(), a = ABOUT[p.product], [asks, setAsks] = useState(false), { busy, error, act } = useAct();
  const link: Link = { id: p.product, name: a.name, icon: a.icon, does: a.does, things: a.things, state: busy ? "checking" : !p.link ? "off" : p.link.problem ? "trouble" : "on", account: p.link?.account, last: p.link ? (p.link.heardAt ? `last heard ${when(p.link.heardAt)}` : `connected ${when(p.link.since)}`) : undefined, trouble: p.link?.problem ?? undefined };
  return (
    <div className="flex flex-col gap-2">
      <ConnectionCard link={link} canChange={role !== "member"} onConnect={() => setAsks(true)} onDisconnect={() => void act(async () => { const { clean } = await call("partners.disconnect", { team, product: p.product }); changed(); toast({ text: clean ? `${a.name} is disconnected.` : `${a.name} is disconnected here. Delete its key there too.` }); })}>
        {role !== "member" && <Row title="Key" note={`Ends in ${p.link?.tail ?? ""}`}><Button size="small" disabled={busy} onClick={() => void act(async () => { const r = await call("partners.check", { team, product: p.product }); changed(); toast({ text: r.message, tone: r.ok ? "plain" : "red" }); })}>Check it</Button></Row>}
        {p.product === "meetrao" && p.link && <BookingPage key={p.link.page ?? ""} page={p.link.page} />}
      </ConnectionCard>
      {error && <Notice text={error} />}{role === "member" && !p.link && <p className="text-meta text-fg-2">An admin connects it once for the whole team.</p>}
      <Connect product={p.product} open={asks} onClose={() => setAsks(false)} />
    </div>
  );
}
function BookingPage({ page }: { page: string | null }) {
  const { team, role } = useApp(), [text, setText] = useState(page ?? ""), { error, act } = useAct();
  return <Row title="Booking page" note="Where people book you, so climbOS can give out links"><div className="w-72 max-w-full"><Field label="Booking page" placeholder="https://meetrao.com/yourname" disabled={role === "member"} value={text} error={error ?? undefined} onChange={setText} onBlur={() => { if (text.trim() !== (page ?? "")) void act(async () => { await call("partners.setPage", { team, page: text.trim() }); changed(); }); }} /></div></Row>;
}
function Connect({ product, open, onClose }: { product: Product; open: boolean; onClose: () => void }) {
  const { team } = useApp(), a = ABOUT[product], [key, setKey] = useState(""), [url, setUrl] = useState(""), [other, setOther] = useState(false), { busy, error, act } = useAct();
  return (
    <Sheet title={`Connect ${a.name}`} open={open} onClose={onClose} onSubmit={() => void act(async () => { const r = await call("partners.connect", { team, product, key: key.trim(), url: url.trim() || undefined }); setKey(""); changed(); onClose(); toast({ text: `${r.name} is connected.${r.live ? "" : " New things arrive every few minutes."}` }); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || key.trim().length < 10}>{busy ? "Checking…" : "Connect"}</Button></>}>
      <div className="flex flex-col gap-4">{error && <Notice text={error} />}<p className="text-fg-2">{a.key} climbOS keeps it locked and never shows it again.</p>
        <label className="flex flex-col gap-1.5"><span className="font-medium">API key</span><Field label="API key" type="password" autoComplete="off" value={key} onChange={setKey} /></label>
        {other ? <label className="flex flex-col gap-1.5"><span className="font-medium">Address</span><Field label="Address" placeholder="https://" value={url} onChange={setUrl} /></label> : <button type="button" onClick={() => setOther(true)} className="self-start rounded-tiny text-sage hover:underline">It runs at another address</button>}
        {busy && <Waiting now text={`Checking the key with ${a.name}`} />}</div>
    </Sheet>
  );
}

/** Shows the connection until there is one, and above the page when it's in trouble. */
export function NeedsPartner({ product, children }: { product: Product; children: ReactNode }) {
  const { partner: p, error } = usePartner(product);
  if (error && !p) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("partners.status")} /></div>;
  if (!p) return <Waiting text="Opening" />;
  if (!p.link) return <Scroll width="max-w-[640px]"><p className="mb-3 text-fg-2">{ABOUT[product].wait}</p><PartnerCard partner={p} /></Scroll>;
  return <>{p.link.problem && <div className="px-gutter pt-4"><PartnerCard partner={p} /></div>}{children}</>;
}
/** The button in the page's corner that opens the connection. */
export function ConnectionButton({ product }: { product: Product }) {
  const { partner: p } = usePartner(product), [open, setOpen] = useState(false);
  if (!p?.link) return null;
  return <><Button icon="link" onClick={() => setOpen(true)}>Connection</Button><Sheet title={ABOUT[product].name} open={open} onClose={() => setOpen(false)} footer={<Button kind="primary" onClick={() => setOpen(false)}>Done</Button>}><PartnerCard partner={p} /></Sheet></>;
}
export const partnerUrl = (p: Partner | undefined) => p?.link?.url;
/** Settings: all four in one place. */
export function Partners() {
  const { team } = useApp(), { data, error } = useData("partners.status", { team });
  if (error) return <Failed text={error.message} />; if (!data) return <Waiting text="Loading your connections" />;
  return <div className="flex flex-col gap-3">{data.map((p) => <PartnerCard key={p.product} partner={p} />)}{!data.length && <Empty icon="link" title="Nothing to connect yet" />}</div>;
}
