"use client";
// Choosing what a shared link or an export shows, and the export sheet with slides.
import { partsOffered, partTitle, type ReportPart } from "@climbos/engine";
import { useState } from "react";
import { call, refresh, useAct } from "@/lib/call";
import { download as fetchFile } from "@/lib/download";
import { DayPick, today } from "@/ui/day-pick";
import { Button, Field, Notice, Picks, Row, Select, Sheet, Switch, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { useWords } from "@/lib/test-types";

const summary = (parts: readonly string[], all: readonly string[]) => (parts.length === all.length ? "Every part" : `${parts.length} of ${all.length} parts`);

/** In the Share sheet: which parts the link shows. Saved as soon as it changes. */
export function ShareParts({ uuid, battle, parts }: { uuid: string; battle: boolean; parts: string[] | null }) {
  const all = partsOffered(battle), { team } = useApp(), w = useWords(), [shown, setShown] = useState<ReportPart[]>(() => (parts?.length ? all.filter((p) => parts.includes(p)) : all)), { busy, error, act } = useAct();
  const save = (next: ReportPart[]) => {
    if (!next.length) return;
    setShown(next);
    void act(async () => { await call("shares.setParts", { team, uuid, parts: next.length === all.length ? [] : next }); refresh("shares.of"); });
  };
  return (
    <div className="flex flex-col gap-2">
      <Row title="What the link shows" note={busy ? "Saving…" : "How the report was made is always included."}><Picks label="What the link shows" value={shown} options={all} title={(p) => partTitle(p, w.Many)} onChange={(v) => save(v as ReportPart[])} /></Row>
      {error && <Notice text={error} />}
    </div>
  );
}

type Kind = "report" | "study" | "review" | "work" | "folder";
export type LinkSettings = { password: boolean; last: { day: string; zone: string; over: boolean } | null; download: boolean };
/** Where the settings of each kind of link are read, so what they show follows a change at once. */
const READ = { report: ["shares.of"], study: ["shares.ofStudy"], /* The critics' and the council's. */ review: ["reviews.get", "council.get"], work: ["desk.get"], folder: [] } as const;
/** As in the backend (links.ts). */
const LEAST = 6;
/** "Dhaka" of "Asia/Dhaka". */
const placeOf = (zone: string) => zone.split("/").at(-1)!.replaceAll("_", " ");

/** In every Share sheet: who gets in, until when, and whether files can be had. Each is saved as soon as it changes, except the password, which would otherwise be saved half typed. */
export function LinkAccess({ kind, id, access = { password: false, last: null, download: false } }: { kind: Kind; /** The uuid of what is shared, or a folder's id. */ id: string; access?: LinkSettings }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [typed, setTyped] = useState<string | null>(null), [fresh, setFresh] = useState(false), { password, last, download } = access;
  const save = (what: { password?: string | null; last?: { day: string; zone: string } | null; download?: boolean }) => act(async () => { await call("links.setAccess", { team, kind, id, ...what }); refresh(...READ[kind], "shares.listed"); });
  const words = typed?.trim() ?? "", set = async () => { if (words.length >= LEAST && (await save({ password: words }))) { setTyped(null); setFresh(true); } };
  return (
    <div className="flex flex-col gap-2">
      <Row title="Password" note={typed !== null ? `At least ${LEAST} characters. climbOS can’t show it again later.` : !password ? "Anyone with the link can open it." : fresh ? "Set. Send it to your readers." : "People need it to open the link."}>
        {typed !== null ? <>
          {/* Enter would otherwise be the sheet's. */}
          <Field label="New password" className="!w-28 sm:!w-44" value={typed} maxLength={100} focus spellCheck={false} data-1p-ignore onChange={setTyped} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void set(); } }} />
          <Button kind="primary" disabled={busy || words.length < LEAST} onClick={() => void set()}>Save</Button><Button disabled={busy} onClick={() => setTyped(null)}>Cancel</Button>
        </> : password ? <><Button disabled={busy} onClick={() => setTyped("")}>Change</Button><Button disabled={busy} onClick={() => { setFresh(false); void save({ password: null }); }}>Remove</Button></> : <Button icon="lock" disabled={busy} onClick={() => setTyped("")}>Set a password</Button>}
      </Row>
      <Row title="Last day" note={!last ? "It works until you turn it off." : last.over ? "That day is over, so the link is off. Pick a later one to open it again." : `It works until that day ends (${placeOf(last.zone)} time).`}>
        <DayPick label="Last day" empty="None" clear="No last day" value={last?.day ?? null} from={today()} disabled={busy} onChange={(day) => void save({ last: day === null ? null : { day, zone: Intl.DateTimeFormat().resolvedOptions().timeZone } })} />
      </Row>
      <Row title="Downloads" note="Puts “Download as PDF” on the page."><Switch label="Downloads" on={download} disabled={busy} onChange={(on) => void save({ download: on })} /></Row>
      {busy && <Waiting text="Saving" />}
      {error && <Notice text={error} />}
    </div>
  );
}

type Format = "pdf" | "html" | "slides" | "slides-pdf";
const FORMATS: Format[] = ["pdf", "html", "slides-pdf", "slides"];
const FORMAT_NAMES: Record<Format, string> = { pdf: "PDF", html: "Web page", "slides-pdf": "Slides as PDF", slides: "Slides as a web page" };
const FORMAT_NOTES: Record<Format, string> = { pdf: "The whole report, for reading or printing", html: "One file that opens without the internet", "slides-pdf": "A 16:9 deck, ready to present", slides: "A 16:9 deck. Print it to make a PDF" };
const EXTENSION: Record<Format, string> = { pdf: "pdf", html: "html", "slides-pdf": "pdf", slides: "html" };

/** Export with a choice of format and parts. Branding follows the team's settings, as on shared links. */
export function ExportSheet({ uuid, file, battle, onClose }: { uuid: string; /** What the file is called after. */ file: string; battle: boolean; onClose: () => void }) {
  const all = partsOffered(battle);
  const { team } = useApp(), w = useWords(), [format, setFormat] = useState<Format>("slides-pdf"), [parts, setParts] = useState<ReportPart[]>(all), { busy, error, act } = useAct();
  const go = () => act(async () => {
    const chosen = parts.length === all.length ? "" : `&parts=${parts.join(",")}`, slides = format.startsWith("slides");
    await fetchFile(`/api/export/${uuid}?team=${team}&format=${format}${chosen}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${file} ${slides ? "slides" : "report"}.${EXTENSION[format]}`);
    onClose();
  });
  return (
    <Sheet open title="Export" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={busy || !parts.length} onClick={() => void go()}>{busy ? "Preparing…" : "Export"}</Button></>}>
      <div className="flex flex-col gap-4">
        <Row title="Format" note={FORMAT_NOTES[format]}><Select label="Format" value={format} options={FORMATS} title={(f) => FORMAT_NAMES[f]} onChange={setFormat} /></Row>
        <Row title="Parts" note={summary(parts, all)}><Picks label="Parts" value={parts} options={all} title={(p) => partTitle(p, w.Many)} onChange={(v) => setParts(v as ReportPart[])} /></Row>
        {busy && <Waiting text={format.endsWith("pdf") ? "Making the PDF. This takes up to a minute" : "Preparing the file"} />}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
