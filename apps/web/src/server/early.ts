import "server-only";
// The first questions of a page, asked while the page is made. The server sits next to the backend, so the answers are on their way before the browser has loaded any code.
// Reads only, and only for the team the app opens with. Whatever fails here, the browser asks for itself.
import { DESK } from "@climbos/engine/desk-parts";
import type { Early } from "@/lib/call";
import type { Me } from "@/screens/app";
import { costsOf } from "@/lib/costs";
import { cloud } from "./cloud";

type Team = Me["teams"][number]["id"];
/** What a team page shows of the team: its models only when it may choose them, and what tests cost with the ones in use. The Mac app hears besides what they cost when they play there. */
export async function teamFor(token: string, team: Team, mac = false) {
  const { use, ...t } = await cloud("teams.get", { token, team });
  return { ...t, use: t.models ? use : null, costs: costsOf(use), ...(mac ? { macCosts: costsOf(use, true) } : {}) };
}
const SHELL = ["projects.list", "teams.get", "credits.balance", "comments.inbox"] as const;
/** What each page asks besides, in the words its screen uses: an answer is found by the exact question. */
const PAGES: Record<string, readonly string[]> = {
  "/app": ["problems.list"], "/app/problems": ["problems.list", "projects.names"], "/app/visitors": ["runs.sets"], "/app/new": ["runs.sets", "projects.names", "signIns.list"], "/app/schedules": ["schedules.list", "watches.list"],
  "/app/critics": ["reviews.list"], "/app/critics/reviews": ["reviews.list"], "/app/critics/todo": ["reviews.todo"], "/app/critics/who": ["ownCritics.list"], "/app/critics/new": ["projects.names"],
  "/app/council": ["council.list"], "/app/council/new": ["projects.names"],
};

export function early(token: string, me: Me, address: string, mac = false): Early {
  const known: Early = [{ fn: "auth.me", args: {}, value: Promise.resolve({ value: me }) }], team = (me.teams.find((t) => t.id === me.team) ?? me.teams[0])?.id;
  if (!team) return known;
  const path = address.split("?")[0]!, report = /^\/app\/tests\/([\w-]{1,64})$/.exec(path)?.[1];
  const ask = (fn: string, args: object) => known.push({ fn: fn as never, args, value: (fn === "teams.get" ? teamFor(token, team, mac) : (cloud as (fn: string, args: object) => Promise<unknown>)(fn, { ...args, token })).then((value) => ({ value: value ?? null }), () => null) });
  for (const fn of SHELL) ask(fn, { team });
  if (report) { ask("runs.get", { team, uuid: report }); ask("projects.names", { team }); }
  const review = /^\/app\/critics\/reviews\/([\w-]{1,64})$/.exec(path)?.[1];
  if (review) ask("reviews.get", { team, uuid: review });
  const design = /^\/app\/council\/reviews(?:\/([\w-]{1,64}))?$/.exec(path);
  if (design?.[1]) ask("council.get", { team, uuid: design[1] }); else if (design) { const host = new URLSearchParams(address.split("?")[1]).get("project"); ask("council.list", { team, ...(host ? { host } : {}) }); }
  const desk = DESK.find((d) => d.ready && (path === d.home || path.startsWith(`${d.home}/`)));
  if (desk) { const one = /^\/results\/([\w-]{1,64})$/.exec(path.slice(desk.home.length))?.[1]; if (one) ask("desk.get", { team, uuid: one }); else if (!path.endsWith("/new")) ask("desk.list", { team, tool: desk.id }); else ask("projects.names", { team }); }
  for (const fn of (Object.hasOwn(PAGES, path) && PAGES[path]) || []) ask(fn, { team });
  return known;
}
