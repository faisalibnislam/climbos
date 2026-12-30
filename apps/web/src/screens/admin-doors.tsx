"use client";
// Admin > Access: the main switch for the API, the MCP server, Marketing critics, the Design council and each desk tool, and the teams that are let in on their own.
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { DESK, deskOf, type WorkTool } from "@climbos/engine/desk-parts";
import { DESK_WORDS } from "@/lib/desk-words";
import { Card, Confirm, Notice, Pad, Row, Search, Switch, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Door = "api" | "mcp" | "critics" | "council" | WorkTool;
const NAME: Record<Door, string> = { api: "API", mcp: "MCP server", critics: "Marketing critics", council: "Design council", voice: deskOf("voice").title, copy: deskOf("copy").title, search: deskOf("search").title }, DOORS: Door[] = ["api", "mcp", "critics", "council", ...DESK.map((d) => d.id)], SHORT: Record<Door, string> = { ...NAME, mcp: "MCP", critics: "Critics", council: "Council" };
const later = (id: WorkTool) => (deskOf(id).ready ? "" : ". Nobody sees it before it is finished"), NOTE: Record<Door, string> = { api: "Keys, webhooks, audit requests and the developer documentation", mcp: "climbOS as a connector in Claude, ChatGPT and other chat apps", critics: "Specialists review a page, a text or a question", council: "Simulated designers review a page, a task, pictures or a prototype", voice: `${DESK_WORDS.voice.note}${later("voice")}`, copy: `${DESK_WORDS.copy.note}${later("copy")}`, search: `${DESK_WORDS.search.note}${later("search")}` };
const DESK_OPENS = "Every team then finds it in the switcher and can use it on its credit.";
const OPENS: Record<Door, string> = { api: "Every team can then make keys that start tests and spend its credit, and the developer documentation is public.", mcp: "Every team can then connect chat apps that start tests and spend its credit.", critics: "Every team then sees the switcher and can start reviews on its credit.", council: "Every team then finds it in the switcher and can start reviews on its credit.", voice: DESK_OPENS, copy: DESK_OPENS, search: DESK_OPENS };
export function Doors() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("doors.list", {}), { busy, error, act } = useAct(), [ask, setAsk] = useState<Door | null>(null), [find, setFind] = useState(""), text = find.trim();
  const { data: found } = useData("admin.search", owner && text.length > 1 ? { text } : null);
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading who is let in" />;
  const all = (door: Door, open: boolean) => void act(async () => { await call("doors.setAll", { door, open }); refresh("doors.list", "teams.get", "auth.me"); }), one = (team: string, door: Door, open: boolean) => void act(async () => { await call("doors.setTeam", { team: team as never, door, open }); refresh("doors.list", "teams.get", "auth.me"); });
  const more = (found?.teams ?? []).filter((t) => !data.teams.some((x) => x.id === t.id)).slice(0, 8).map((t) => ({ id: t.id, name: t.name, owner: t.owner, api: false, mcp: false, critics: false, council: false, voice: false, copy: false, search: false, keys: 0, apps: 0, usedAt: null as number | null })), rows = text.length > 1 ? [...data.teams.filter((t) => t.name.toLowerCase().includes(text.toLowerCase())), ...more] : data.teams;
  return (
    <>
      {error && <Notice text={error} />}
      <Card title="Every team" note="Off, only the teams below can use them. Keys, reviews and results that were made stay, and work again when you turn this on. Developers’ pages on the website show within five minutes.">
        {DOORS.map((d) => <Row key={d} title={`${NAME[d]} for every team`} note={NOTE[d]}><Switch label={`${NAME[d]} for every team`} on={data.all[d]} disabled={!owner || busy} onChange={(on) => (on ? setAsk(d) : all(d, false))} /></Row>)}
      </Card>
      <Card title="Teams you let in" note={owner ? "Search for a team to let it in." : "Only climbOS’s owner changes this."}>
        {owner && <Pad><Search value={find} onChange={setFind} placeholder="Find a team" /></Pad>}
        {!rows.length && <Row title={<span className="text-fg-2">{text ? "No team matches" : "None yet"}</span>} />}
        {rows.map((t) => <Row key={t.id} title={t.name} note={`${t.owner ? `${t.owner}. ` : ""}${plural(t.keys, "key")}, ${plural(t.apps, "connected app")}${t.usedAt ? `. Last used ${day(t.usedAt)}` : ""}`}>{DOORS.map((d) => <span key={d} className="flex items-center gap-2 text-fg-2">{SHORT[d]}<Switch label={`${NAME[d]} for ${t.name}`} on={data.all[d] || t[d]} disabled={!owner || busy || data.all[d]} onChange={(on) => one(t.id, d, on)} /></span>)}</Row>)}
      </Card>
      <Confirm open={ask !== null} title={`Open ${ask === "api" || ask === "mcp" ? "the " : ""}${ask ? NAME[ask] : ""} to every team?`} text={ask ? OPENS[ask] : ""} actions={[{ title: "Open it", onClick: () => all(ask!, true) }]} onClose={() => setAsk(null)} />
    </>
  );
}
