"use client";
// One result of a desk tool: while it is at work, when it stopped, and once it is done. The frame is the same for each tool, and the tool draws what is inside.
import { deskOf, type WorkTool } from "@climbos/engine/desk-parts";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { DESK_WORDS } from "@/lib/desk-words";
import { download } from "@/lib/download";
import { about, when } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, Empty, Menu, Notice, PageHeader, Scroll, Waiting, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { HeldByChat, useChatOffer, whyStopped } from "./chat-app";
import { dropWork, renameWork, resultsHref } from "./desk";
import { ShareSheet } from "./made-page";
import { atWork, DeleteAsk, RenameSheet } from "./made-rows";

export type StoredWork = NonNullable<Answer<"desk.get">>;
/** What a tool's page is given. `body` is null until it is done, and `material` while it is still being read. */
export type Shown<Ask, Material, Body> = { r: StoredWork; ask: Ask & { brief?: string }; material: Material | null; body: Body | null; /** What somebody chose in it, as it was kept with `desk.choose`. */ choices: unknown };
type Page<Ask, Material, Body> = {
  tool: WorkTool; id: string; /** What was given, in a few words, for the line under the title. */ kind: (w: Shown<Ask, Material, Body>) => string; /** What happens now, while it is at work. */ doing: (w: Shown<Ask, Material, Body>) => string;
  /** The result. */ children: (w: Shown<Ask, Material, Body> & { body: Body }) => ReactNode;
  /** Fills in the form with the same thing once more. */ again: { title: string; fill: (w: Shown<Ask, Material, Body>) => void };
  /** What a link shows, and what it leaves out. */ sees: string; unseen?: (w: Shown<Ask, Material, Body>) => string | null; /** More for its menu. */ more?: (w: Shown<Ask, Material, Body>) => { title: string; icon: IconName; onClick: () => void }[];
};
const read = (json: string | null) => (json === null ? null : JSON.parse(json));

export function WorkPage<Ask, Material, Body>(p: Page<Ask, Material, Body>) {
  const { team, role } = useApp(), { tool, id } = p, { data: r, error: lost } = useData("desk.get", { team, uuid: id }, (d) => (!d || atWork(d) ? (d?.job ? 5000 : 2000) : 0)), mac = useMac(), router = useRouter(), [sheet, setSheet] = useState<"rename" | "delete" | "share" | null>(null), files = useAct(), shares = useAct();
  const w = useMemo<Shown<Ask, Material, Body> | null>(() => (r ? { r, ask: read(r.ask), material: read(r.material), body: read(r.body), choices: read(r.choices) } : null), [r]);
  useBelongsTo(r?.host ?? undefined);
  if (lost) return <Empty fill icon="circle-exclamation" title={lost.code === "not_found" ? "This result isn’t here" : "The result can’t be opened"} text={lost.code === "not_found" ? "It was deleted, or it belongs to another team." : lost.message}><ButtonLink href={resultsHref(tool)}>All results</ButtonLink></Empty>;
  if (!r || !w) return <div className="p-gutter"><Waiting text="Opening the result" /></div>;
  const done = r.status === "done" && w.body !== null, stopped = r.status === "stopped", mine = spends(role), more = p.more?.(w) ?? [];
  const file = (format: "pdf" | "html") => void files.act(() => download(`/api/desk/${id}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${r.title.replace(/[/\\:]/g, "-")}.${format}`));
  return (
    <>
      <PageHeader title={r.title} subtitle={`${p.kind(w)} · ${when(r.createdAt)}${r.by ? ` · ${r.by}` : ""}${mac && done && r.chat ? ` · Done by ${r.chat}` : ""}`}>
        {(done || mine) && <Menu trigger={<Button icon="ellipsis" disabled={files.busy}>More</Button>} items={[
          ...(done ? [{ title: "Export as PDF", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("pdf") }, { title: "Export as a web page", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("html") }] : []), ...more,
          ...(mine ? [...(done || more.length ? [null] : []), { title: "Rename…", icon: "pen" as IconName, onClick: () => setSheet("rename") }, ...(r.mayDelete ? [{ title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setSheet("delete") }] : [])] : []),
        ]} />}
        {done && <Button icon="globe" onClick={() => setSheet("share")}>Share</Button>}
        {done && mine && <Button kind="primary" icon="arrows-rotate" onClick={() => { p.again.fill(w); router.push(`${deskOf(tool).home}/new`); }}>{p.again.title}</Button>}
      </PageHeader>
      <Scroll>
        {(files.busy || files.error) && <div className="pb-4">{files.busy ? <Waiting text="Preparing the file" /> : <Notice text={files.error!} />}</div>}
        {done ? p.children({ ...w, body: w.body! }) : <div className="mx-auto flex max-w-[640px] flex-col gap-6 pt-4">
          {stopped ? <div className="flex flex-col gap-3">
            <Notice tone="amber" text={whyStopped(r.error, r.chat, mac)} />
            {mine && <Again r={r} />}
          </div> : r.job && r.chat ? <HeldByChat job={r.job} app={r.chat} having="this done" stop={() => call("desk.halt", { team, uuid: id })} changed={() => refresh("desk.get", "desk.list")} /> : <><Waiting now text={p.doing(w)} /><p className="text-meta text-fg-2">You can leave this page. It goes on, and you find it under Results.</p></>}
        </div>}
      </Scroll>
      {sheet === "rename" && <RenameSheet title="Rename result" name={r.title} save={renameWork(team, id)} onClose={() => setSheet(null)} />}
      <DeleteAsk what="result" open={sheet === "delete"} drop={dropWork(team, id)} onClose={() => setSheet(null)} onDone={() => router.push(resultsHref(tool))} />
      {sheet === "share" && <ShareSheet what="result" sees={p.sees} note={p.unseen?.(w)} share={r.share} busy={shares.busy} error={shares.error} onClose={() => setSheet(null)} turn={(on) => void shares.act(async () => { await call("desk.share", { team, uuid: id, on }); refresh("desk.get"); })} />}
    </>
  );
}
/** Another try, by whoever had it. What a chat app was doing never goes on for credits unless that is chosen here, or said with its price where there is no choice. */
function Again({ r }: { r: StoredWork }) {
  const { team } = useApp(), { chat, sure, picker } = useChatOffer({ was: r.chat }), pays = sure && !chat && (r.chat !== null || picker !== null), { data: cost } = useData("desk.cost", pays ? { team, tool: r.tool, letters: Math.ceil((r.material?.length ?? 6000) / 1000) * 1000 } : null), { busy, error, act } = useAct();
  return (
    <div className="flex flex-col gap-3">
      {picker && <div className="flex items-center justify-between gap-4"><span className="font-medium">Done by</span>{picker()}</div>}
      {chat ? <p className="text-meta text-fg-2">{chat} does it on your own plan. No credits are used.</p> : pays && <p className="text-meta text-fg-2">{cost === undefined ? "Working out the cost" : `It takes ${about(cost)}.`}</p>}
      <div><Button kind="primary" disabled={busy || !sure} onClick={() => void act(async () => { await call("desk.again", { team, uuid: r.uuid, ...(chat ? { chat } : r.chat ? { credit: true } : {}) }); refresh("desk.get", "desk.list"); })}>Try again</Button></div>
      {error && <Notice text={error} />}
    </div>
  );
}
/** What a tool says of itself below a result. */
export const Caution = ({ tool }: { tool: WorkTool }) => { const { caution } = DESK_WORDS[tool]; return caution ? <p className="text-pretty text-meta text-fg-2">{caution}</p> : null; };
