// People for a country: the ready-made groups, and the plan for people written on the spot. Read only here, so a browser never loads groups nobody asked for.
import "server-only";
import type { Persona } from "@climbos/engine";
import { countries, countryOf, planPeople, type Row } from "@climbos/engine/world";
import ae from "@climbos/engine/shared/world/ae.json";
import au from "@climbos/engine/shared/world/au.json";
import bd from "@climbos/engine/shared/world/bd.json";
import br from "@climbos/engine/shared/world/br.json";
import ca from "@climbos/engine/shared/world/ca.json";
import de from "@climbos/engine/shared/world/de.json";
import gb from "@climbos/engine/shared/world/gb.json";
import india from "@climbos/engine/shared/world/in.json";
import jp from "@climbos/engine/shared/world/jp.json";
import ng from "@climbos/engine/shared/world/ng.json";
import sg from "@climbos/engine/shared/world/sg.json";
import us from "@climbos/engine/shared/world/us.json";

type Group = { id: string; name: string; about: string; people: Persona[] };
const files = [us, ca, gb, au, india, bd, sg, ae, de, br, ng, jp] as unknown as { code: string; groups: Group[] }[];
export type Ready = { code: string; name: string; groups: { id: string; name: string; about: string }[] };
/** The countries with people of their own, and all others, by name. */
export const ready: Ready[] = files.map((f) => ({ code: f.code, name: countryOf(f.code)!.name, groups: f.groups.map(({ id, name, about }) => ({ id, name, about })) }));
export const others: { code: string; name: string }[] = countries.filter((c) => !files.some((f) => f.code === c.code)).map(({ code, name }) => ({ code, name }));
export const readyGroup = (id: string): Group | undefined => files.flatMap((f) => f.groups).find((g) => g.id === id);
/** Who to write for a country, or undefined for one we don't know. */
export function planFor(code: string, count: number): { country: string; rows: Row[] } | undefined { const c = countryOf(code); return c && { country: c.name, rows: planPeople(c, count) }; }
