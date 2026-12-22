// A website's panel: a fixed group of people who see every test of it and remember the earlier ones.
import "server-only";
import { LEAST_PANEL, MOST_PANEL } from "@climbos/cloud/panels";
import type { Args } from "@climbos/cloud/client";
import { testPeople, withFaces } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import { groupOf } from "./tests";

type Who = Pick<Args<"web", "panels.create">, "token" | "team">;
type PanelId = Args<"web", "panels.start">["panel"];

/** Makes the panel from the people a test of that group and size would get. They are saved whole, with their pictures, so they look the same in every test. */
export async function createPanel(who: Who, p: { host: string; name: string; set: string; size: number }): Promise<PanelId> {
  const size = Number(p.size);
  if (!Number.isInteger(size) || size < LEAST_PANEL || size > MOST_PANEL) throw new CloudError("invalid", `A panel has ${LEAST_PANEL} to ${MOST_PANEL} people.`);
  const group = await groupOf(who, String(p.set));
  if (group.people.length < size) throw new CloudError("invalid", `${group.name} has ${group.people.length} ${group.people.length === 1 ? "person" : "people"}. Choose fewer, or a bigger group.`);
  return await cloud("panels.create", { token: who.token, team: who.team, host: String(p.host), name: String(p.name), people: JSON.stringify(withFaces(testPeople(group.people, size, false))) });
}
/** How many of a panel's people remember an earlier test. One that was stopped before its report leaves no memories. */
export async function panelRemembers(who: Who, panel: string): Promise<number> {
  return Object.keys((await cloud("panels.start", { token: who.token, team: who.team, panel: panel as PanelId })).remembers).length;
}
