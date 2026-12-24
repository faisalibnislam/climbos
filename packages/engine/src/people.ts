// The people every team starts with. In a file of their own: they are large, and a page that shows none of them shouldn't load them.
import everyday from "../shared/everyday.json" with { type: "json" };
import second from "../shared/people2.json" with { type: "json" };
import american from "../shared/us.json" with { type: "json" };
import roles from "../shared/roles.json" with { type: "json" };
import type { Persona } from "./types.ts";

export const personas = everyday as Persona[];
/** Fifty other people. Their traits cover the whole range evenly, and none gives another away; their habits were written to match. */
export const people2 = second as Persona[];
/** The sets every team starts with. A changed copy is stored under the same id. */
export const builtIn: { id: string; name: string; about: string; people: Persona[] }[] = [
  { id: "built-in", name: "Everyday people", about: "Fifty adults aged 19 to 78 from 35 countries, about half on phones, with every level of skill and patience. One in five has an access need.", people: personas },
  { id: "built-in-2", name: "Everyday people 2", about: "Fifty more adults aged 19 to 81 from 39 countries, mostly on phones, with every level of skill and patience. One in five has an access need.", people: people2 },
  // Twelve groups of Americans: two broad mixes and ten narrower ones, of 50, 20 or 10 people.
  ...(american as { id: string; name: string; about: string; people: Persona[] }[]),
  // Groups of one line of work.
  ...(roles as { id: string; name: string; about: string; people: Persona[] }[]),
];
