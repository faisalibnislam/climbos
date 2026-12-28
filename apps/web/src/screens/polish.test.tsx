// @vitest-environment happy-dom
// What the review of every screen found on 2026-12-27, where a pretend browser can see it. That no page is wider than its window is checked in WebKit (scripts/web-check.mjs).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/settings/credits" }));
const { draw, clear, said, find, waits } = await import("./dom.fixture");
const { server, wait, Team, refuse } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call"), { Button, Field, Select, Sheet } = await import("@/ui/kit"), { Settings } = await import("./settings");

beforeEach(() => { server.asked = []; server.answer = () => null; });
afterEach(clear);

describe("a dialog that is closed", () => {
  function Page() {
    const [open, setOpen] = useState(false), [name, setName] = useState("");
    return <><Button onClick={() => setOpen(true)}>New group</Button>{open && <Sheet open title="New group" onClose={() => setOpen(false)} footer={<Button onClick={() => setOpen(false)}>Cancel</Button>}><Field focus label="Name" value={name} onChange={setName} /></Sheet>}</>;
  }
  test("gives the keyboard back to the button that opened it, also when a field in it took the focus first", async () => {
    await draw(<Page />);
    const opener = find("button", "New group")!;
    await act(async () => { opener.focus(); opener.click(); }); await wait();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Name");
    await act(async () => find("button", "Cancel")!.click()); await wait(60);
    expect(document.activeElement).toBe(find("button", "New group"));
  });
});

test("an open list says what it is a list of", async () => {
  await draw(<Select label="Grade" value="a" options={["a", "b"]} title={(x) => x.toUpperCase()} onChange={() => {}} />);
  await act(async () => find("combobox", "Grade")!.click()); await wait();
  expect(document.querySelector("[role=listbox]")!.getAttribute("aria-label")).toBe("Grade");
});

test("credits that can’t be added up say so, and don’t go on adding for ever", async () => {
  server.answer = (fn) => (fn === "credits.history" ? refuse("climbOS had a problem. Try again in a minute.", "server") : fn === "teams.get" ? { id: "t1", name: "A", pays: "credit", people: [], defaults: {}, costs: {}, doors: {} } : null);
  refresh("credits.history", "teams.get");
  await draw(<Team role="owner"><Settings section="credits" /></Team>); await wait(60);
  expect(said()).toContain("climbOS had a problem. Try again in a minute.");
  expect(waits()).not.toContain("Adding up your credits");
});
test("a menu for sentences is never as narrow as the button that opens it", () => {
  // “Extras” and the assistant's clock opened a column one or two words wide (2026-12-28).
  const kit = readFileSync(join(import.meta.dirname, "../ui/kit.tsx"), "utf8"), menu = kit.slice(kit.indexOf("export function Menu("), kit.indexOf("export function Switch("));
  expect(menu).toContain("max-w-(--available-width)"); expect(menu).not.toContain("anchor-width");
});
