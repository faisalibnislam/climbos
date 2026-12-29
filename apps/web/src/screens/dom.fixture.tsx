// Draws a component in a pretend browser for the tests that click. A test file that uses it starts with "@vitest-environment happy-dom".
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
export const draw = async (node: React.ReactElement) => { if (!root) { document.body.innerHTML = "<div id=root></div>"; root = createRoot(document.getElementById("root")!); } await act(async () => root!.render(node)); };
export const clear = async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; };
/** Waits for the parts of a report that come when they are opened. */
export const arrived = async () => { for (let n = 0; n < 200 && /Opening |Comparing the groups/.test(document.body.textContent ?? ""); n++) await act(async () => { await new Promise((go) => setTimeout(go, 5)); }); };
/** What the page says, dialogs included. */
export const said = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const names = (e: Element) => [e.getAttribute("aria-label"), e.textContent?.replace(/\s+/g, " ").trim()];
export const all = (role: string) => [...document.querySelectorAll<HTMLElement>(role === "button" ? "button:not([role])" : `[role=${role}]`)];
/** The first control of a role with this name, the whole of it or what a pattern finds. */
export const find = (role: string, name: string | RegExp) => all(role).find((e) => names(e).some((n) => n != null && (typeof name === "string" ? n === name : name.test(n))));
export const click = async (role: string, name: string | RegExp) => { const e = find(role, name); if (!e) throw new Error(`No ${role} called ${name}. The page says: ${said().slice(0, 600)}`); await act(async () => e.click()); };
export const type = async (label: string, value: string) => {
  const e = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); });
};
/** What each running wait says. */
export const waits = () => all("status").map((e) => e.textContent);
/** An answer the test gives when it is ready to. */
export function later<T>() { let give!: (v: T) => Promise<void>, refuse!: (e: unknown) => Promise<void>; const promise = new Promise<T>((ok, no) => { give = async (v) => await act(async () => ok(v)); refuse = async (e) => await act(async () => no(e)); }); promise.catch(() => undefined); return { promise, give, refuse }; }
