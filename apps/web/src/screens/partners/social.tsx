"use client";
// Posts planned in Influaincer, and how they did. Writing and publishing stay there.
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { refresh, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { Stat } from "@/ui/chart";
import { DateRange, preset, type Range } from "@/ui/date";
import { ButtonLink, Empty, Notice, PageHeader, Tabs, Tag, Waiting } from "@/ui/kit";
import { Peek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { useApp } from "../app";
import { ConnectionButton, NeedsPartner, partnerUrl, usePartner } from "./connect";

type Post = Answer<"social.list">["items"][number];
const word = (s: string) => s.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase()), wrong = (p: Post) => p.versions.some((v) => v.problem || /fail|error/i.test(v.status)), sum = (p: Post, k: "seen" | "reach" | "engagement" | "clicks") => p.results.reduce<number | null>((n, r) => (r[k] === null ? n : (n ?? 0) + r[k]), null);
const said = (n: number | null) => (n === null ? "–" : n.toLocaleString());
export function SocialPage() {
  const done = useSearchParams().get("tab") === "published", { partner } = usePartner("influaincer"), url = partnerUrl(partner);
  return <><PageHeader title="Social" subtitle="Posts planned in Influaincer, and how they did" tabs={<Tabs value={done ? "published" : "planned"} tabs={[{ id: "planned", title: "Planned", href: "/app/social" }, { id: "published", title: "Published", href: "/app/social?tab=published" }]} />}><ConnectionButton product="influaincer" />{url && <ButtonLink kind="primary" href={url} target="_blank" rel="noreferrer" icon="arrow-up-right-from-square">Open Influaincer</ButtonLink>}</PageHeader><NeedsPartner product="influaincer">{done ? <Published /> : <Planned url={url} />}</NeedsPartner></>;
}
const isOut = (p: Post) => p.versions.some((v) => v.publishedAt) || /publish/i.test(p.status);
function Planned({ url }: { url?: string }) {
  const { team } = useApp(), from = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }, []), { data, error } = useData("social.list", { team, from }, 120_000), [open, setOpen] = useState<Post | null>(null), list = data?.items.filter((p) => !isOut(p)), days = useMemo(() => { const m = new Map<string, Post[]>(); for (const p of list ?? []) { const k = p.at ? new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(p.at) : "No time yet"; m.set(k, [...(m.get(k) ?? []), p]); } return [...m]; }, [list]);
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("social.list")} /></div>; if (!list) return <Waiting text="Loading posts" />;
  if (!list.length) return <Empty icon="share-nodes" title="Nothing planned" text="Posts you plan in Influaincer show here.">{url && <ButtonLink kind="primary" href={url} target="_blank" rel="noreferrer">Open Influaincer</ButtonLink>}</Empty>;
  return <div className="flex min-h-0 flex-1"><div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-gutter py-4">{days.map(([d, posts]) => <section key={d} className="mb-5"><h2 className="mb-1 text-meta text-fg-2">{d}</h2><ul>{posts.map((p) => <li key={p.id}><button type="button" onClick={() => setOpen(p)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-2.5 text-left hover:bg-hover"><span className="w-18 shrink-0 whitespace-nowrap tabular-nums">{p.at ? new Date(p.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : ""}</span><span className="flex gap-1">{p.versions.map((v) => <Tag key={v.id} text={word(v.network)} />)}</span><span className="min-w-0 flex-1 basis-40 truncate">{p.versions[0]?.text || p.idea}</span><StateOf p={p} /></button></li>)}</ul></section>)}</div><PostPeek post={open} onClose={() => setOpen(null)} /></div>;
}
const StateOf = ({ p }: { p: Post }) => wrong(p) ? <Tag tone="red" icon="circle-xmark" text="Didn’t publish" /> : p.notes.length ? <Tag tone="amber" icon="triangle-exclamation" text="Needs a look" /> : isOut(p) ? <Tag tone="green" text="Published" /> : <Tag tone="blue" text={/plan|schedul/i.test(p.status) || !p.status ? "Planned" : word(p.status)} />;
function Published() {
  const { team } = useApp(), [range, setRange] = useState<Range>(() => preset("Last 30 days")), from = new Date(`${range.from}T00:00`).getTime(), to = new Date(`${range.to}T23:59:59`).getTime(), { data, error } = useData("social.list", { team, from, to }, 300_000), [open, setOpen] = useState<Post | null>(null), list = data?.items.filter(isOut).reverse();
  const all = (k: "seen" | "engagement" | "clicks") => list?.reduce<number | null>((n, p) => { const x = sum(p, k); return x === null ? n : (n ?? 0) + x; }, null) ?? null;
  return (
    <div className="flex min-h-0 flex-1"><div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-gutter py-4"><div className="mb-4"><DateRange label="Dates" value={range} onChange={setRange} /></div>
      {error ? <Failed text={error.message} onAgain={() => refresh("social.list")} /> : !list ? <Waiting text="Loading posts" /> : !list.length ? <p className="py-10 text-center text-fg-2">No posts in these dates.</p> : <>
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4"><Stat label="Posts" value={list.length.toLocaleString()} /><Stat label="Seen" value={said(all("seen"))} /><Stat label="Likes, comments and shares" value={said(all("engagement"))} /><Stat label="Clicks" value={said(all("clicks"))} /></div>
        {data!.more && <div className="mb-3"><Notice tone="amber" text="These are the first 500 posts. Choose fewer days to see the rest." /></div>}
        <div className="overflow-x-auto"><table className="w-full min-w-[36rem]"><thead className="text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="py-2 font-medium">Post</th><th className="w-40 font-medium">When</th><th className="w-20 text-right font-medium">Seen</th><th className="w-24 text-right font-medium">Reactions</th><th className="w-20 text-right font-medium">Clicks</th></tr></thead><tbody>{list.map((p) => <tr key={p.id} onClick={() => setOpen(p)} className="h-11 cursor-pointer border-b border-line hover:bg-hover"><td className="max-w-0 truncate pr-3"><button type="button" className="max-w-full truncate hover:underline">{p.versions[0]?.text || p.idea}</button></td><td className="text-fg-2">{p.at ? when(p.at) : ""}</td><td className="text-right tabular-nums">{said(sum(p, "seen"))}</td><td className="text-right tabular-nums">{said(sum(p, "engagement"))}</td><td className="text-right tabular-nums">{said(sum(p, "clicks"))}</td></tr>)}</tbody></table></div></>}</div>
      <PostPeek post={open} onClose={() => setOpen(null)} /></div>
  );
}
function PostPeek({ post: p, onClose }: { post: Post | null; onClose: () => void }) {
  return <Peek open={p !== null} title="Post" onClose={onClose}>{p && <div className="flex flex-col gap-5">{p.notes.map((n) => <Notice key={n} tone="amber" text={n} />)}{p.versions.map((v) => { const r = p.results.find((x) => x.id === v.id); return <section key={v.id} className="flex flex-col gap-2"><div className="flex items-center gap-2"><Tag text={word(v.network)} /><span className="text-meta text-fg-2">{v.publishedAt ? `Published ${when(v.publishedAt)}` : v.at ? `Planned for ${when(v.at)}` : "No time yet"}</span></div><p className="whitespace-pre-wrap break-words">{v.text}</p>{v.problem && <Notice text={v.problem} />}{r && <p className="text-meta text-fg-2">Seen {said(r.seen)} · reached {said(r.reach)} · reactions {said(r.engagement)} · clicks {said(r.clicks)}</p>}{v.link && <a href={v.link} target="_blank" rel="noreferrer" className="self-start text-sage hover:underline">Open the post</a>}</section>; })}{p.resultsAt && <p className="text-meta text-fg-2">Numbers from {when(p.resultsAt)}</p>}</div>}</Peek>;
}
