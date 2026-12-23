// A pretend server for the tests of whole screens: each test says what it answers. Used with dom.fixture.
import { act, type ReactNode } from "react";
import { vi } from "vitest";
import { AppContext, type App } from "@/screens/app";
import { find } from "./dom.fixture";

/** What the server answers. Throwing `refuse` is an error the person reads. */
export const server: { answer: (fn: string, args: Record<string, never>) => unknown; asked: { fn: string; args: Record<string, unknown> }[] } = { answer: () => null, asked: [] };
class Refused extends Error { constructor(readonly code: string, message: string) { super(message); } }
export const refuse = (message: string, code = "forbidden"): never => { throw new Refused(code, message); };
vi.stubGlobal("fetch", async (_: string, init: { body: string }) => {
  const { fn, args } = JSON.parse(init.body) as { fn: string; args: Record<string, never> };
  server.asked.push({ fn, args });
  try { const value = await server.answer(fn, args); return { json: async () => ({ value }) }; } catch (e) { return { json: async () => ({ error: { code: (e as Refused).code ?? "server", message: (e as Error).message } }) }; }
});
export const askedFor = (fn: string) => server.asked.filter((a) => a.fn === fn).map((a) => a.args);
export const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
export const Team = ({ children, role = "member", team = "t1", ...more }: { children: ReactNode; role?: string; team?: string } & Partial<Omit<App, "role" | "team">>) =>
  <AppContext.Provider value={{ me: { teams: [{ id: team, name: "Team", role }], invites: [], staff: false, email: "a@example.com" }, switchTeam: async () => {}, ...more, team, role } as never}>{children}</AppContext.Provider>;
/** Opens a menu and picks from it. */
export const pick = async (menu: string | RegExp, item: string) => {
  const t = find("button", menu); if (!t) throw new Error(`No menu ${menu}`);
  await act(async () => { for (const e of ["pointerdown", "mousedown", "pointerup", "mouseup"]) t.dispatchEvent(new MouseEvent(e, { bubbles: true })); t.click(); }); await wait(60);
  const i = find("menuitem", item); if (!i) throw new Error(`No ${item} in the menu`);
  await act(async () => i.click()); await wait(60);
};
export const person = (id: string) => ({ id, name: id, age: 40, gender: "Woman", country: "Spain", language: "Spanish", english: "native", occupation: "baker", income: "middle", temperament: "", device: "desktop", need: "none", techSkill: 5, patience: 5, priceSensitivity: 5, trustThreshold: 5, curiosity: 5, attention: 5, riskTolerance: 5, impulsiveness: 5, reading: 5, frustrationTolerance: 5 });
