"use client";
// Choosing what a shared link or an export shows, and the export sheet with slides.
import { partsOffered, partTitle, type ReportPart } from "@climbos/engine";
import { useState } from "react";
import { call, refresh, useAct } from "@/lib/call";
import { download as fetchFile } from "@/lib/download";
import { Button, Notice, Picks, Row, Select, Sheet, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { useWords } from "@/lib/test-types";
import { useCalled } from "@/lib/use-called";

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

type Format = "pdf" | "html" | "slides" | "slides-pdf";
const FORMATS: Format[] = ["pdf", "html", "slides-pdf", "slides"];
const FORMAT_NAMES: Record<Format, string> = { pdf: "PDF", html: "Web page", "slides-pdf": "Slides as PDF", slides: "Slides as a web page" };
const FORMAT_NOTES: Record<Format, string> = { pdf: "The whole report, for reading or printing", html: "One file that opens without the internet", "slides-pdf": "A 16:9 deck, ready to present", slides: "A 16:9 deck. Print it to make a PDF" };
const EXTENSION: Record<Format, string> = { pdf: "pdf", html: "html", "slides-pdf": "pdf", slides: "html" };

/** Export with a choice of format and parts. Branding follows the team's settings, as on shared links. */
export function ExportSheet({ uuid, host, battle, onClose }: { uuid: string; host: string; battle: boolean; onClose: () => void }) {
  const all = partsOffered(battle), name = useCalled();
  const { team } = useApp(), w = useWords(), [format, setFormat] = useState<Format>("slides-pdf"), [parts, setParts] = useState<ReportPart[]>(all), { busy, error, act } = useAct();
  const go = () => act(async () => {
    const chosen = parts.length === all.length ? "" : `&parts=${parts.join(",")}`, slides = format.startsWith("slides");
    await fetchFile(`/api/export/${uuid}?team=${team}&format=${format}${chosen}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${name(host)} ${slides ? "slides" : "report"}.${EXTENSION[format]}`);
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
