"use client";
// Settings, Team: the reports anyone with a link can open, so a team never has to remember what it shared.
import { deskOf } from "@climbos/engine/desk-parts";
import Link from "next/link";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { dayName } from "@/ui/day-pick";
import { Button, Card, Confirm, Copy, Notice, Pad, Row, textLink, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Shared = Answer<"shares.listed">["links"][number];
/** How many show before "Show all". */
const FIRST = 5;

export function PublicLinks() {
  const { team } = useApp(), { data, error } = useData("shares.listed", { team }), [all, setAll] = useState(false), [stops, setStops] = useState<Shared | null>(null), { busy, error: failed, act } = useAct();
  const links = data?.links ?? [], shown = all ? links : links.slice(0, FIRST);
  const stop = (l: Shared) => void act(async () => {
    if (l.kind === "review" || l.kind === "council" || l.kind === "work") await call(l.kind === "work" ? "desk.share" : l.kind === "council" ? "council.share" : "reviews.share", { team, uuid: l.id, on: false }); else await call(l.kind === "study" ? "shares.removeStudy" : "shares.remove", { team, uuid: l.id });
    refresh("shares.listed", "reviews.get", "council.get", "desk.get", "shares.of", "shares.ofStudy", "teams.history");
  });
  return (
    <Card title="Public reports" note={links.length ? "Anyone with the link can read these. They don’t have to sign in." : "Reports you share with a link are listed here."}>
      {(failed ?? error?.message) && <Pad><Notice text={(failed ?? error?.message)!} /></Pad>}
      {!data && !error && <Pad><Waiting text="Looking for shared reports" /></Pad>}
      {data && !links.length && <Pad className="text-fg-2">Nothing is public.</Pad>}
      {shown.map((l) => (
        <Row key={`${l.kind}${l.id}`} title={<Link href={l.kind === "work" ? `${deskOf(l.tool!).home}/results/${l.id}` : `/app/${{ study: "studies", report: "tests", review: "critics/reviews", council: "council/reviews" }[l.kind]}/${l.id}`} className={textLink}>{l.title ?? l.on}</Link>}
          note={[l.title && l.on, l.kind === "study" && "All audiences", l.kind === "review" && "Review by the marketing critics", l.kind === "council" && "Review by the Design council", l.kind === "work" && `Result of ${deskOf(l.tool!).title}`, l.some && "Only some parts", l.access?.password && "Password", l.access?.last && (l.access.last.over ? `Off since ${dayName(l.access.last.day)} ended` : `Until ${dayName(l.access.last.day)}`), `Shared ${day(l.at)}${l.by ? ` by ${l.by}` : ""}`].filter(Boolean).join(" · ")}>
          <Copy text={l.url} label="Copy link" /><Button disabled={busy} onClick={() => setStops(l)}>Stop sharing…</Button>
        </Row>
      ))}
      {!all && links.length > FIRST && <Pad><Button onClick={() => setAll(true)}>Show all {links.length}</Button></Pad>}
      {all && data?.more && <Pad className="text-fg-2">Only the newest {plural(links.length, "link")} show here.</Pad>}
      <Confirm open={Boolean(stops)} title="Stop sharing this report?" text="The link stops working at once. Sharing it again makes a new link." actions={[{ title: "Stop sharing", danger: true, onClick: () => stops && stop(stops) }]} onClose={() => setStops(null)} />
    </Card>
  );
}
