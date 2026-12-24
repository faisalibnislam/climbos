// @vitest-environment happy-dom
// What only shows in a drawn page: the bar while an added .eml is read, where the thumb of a segmented choice stands, and what "Test again" sets.
import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { blank, draft, type Draft } from "./app";
import { clear, click, draw, find, said, waits } from "./dom.fixture";
import { pickType } from "./new-test-types";

const stored = vi.hoisted(() => ({ now: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, useData: () => ({ data: undefined, error: undefined }), call: async () => stored.now, first: async () => stored.now }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "admin", me: { staff: false } }) }));
const { EmailForm } = await import("./new-test-email"), { Segmented } = await import("@/ui/kit"), { Test } = await import("./test");
afterEach(async () => { await clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("an added .eml", () => {
  function Form() {
    const [d, setD] = useState<Draft>(draft.now);
    return <EmailForm d={d} set={(p) => { draft.now = { ...draft.now, ...p }; setD(draft.now); }} remove={() => {}}
      add={(files) => { draft.now = { ...draft.now, subject: { ...draft.now.subject!, files: files.map((f) => ({ key: "k", name: f.name, mime: "message/rfc822", size: f.size, progress: 0 })) } }; setD(draft.now); }} />;
  }
  test("shows a bar and what is happening until it is read, from the start for a large one", async () => {
    let answer: ((e: { data: unknown }) => void) | undefined;
    vi.stubGlobal("Worker", class { onmessage?: (e: { data: unknown }) => void; postMessage() { answer = this.onmessage; } terminate() {} });
    draft.now = pickType(blank(), "newsletter");
    await draw(<Form />);
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!, file = new File([new Uint8Array(3_000_000)], "a.eml", { type: "message/rfc822" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(waits()).toContain("Reading the email’s subject line and sender");
    expect(find("status", "Reading the email’s subject line and sender")!.className).not.toContain("wait");
    await act(async () => { answer!({ data: { eml: { subject: "Spring sale", preview: "", fromName: "", fromAddress: "a@shop.example" } } }); await new Promise((r) => setTimeout(r)); });
    expect(said()).not.toContain("Reading the email");
    expect(draft.now.subject!.title).toBe("Spring sale");
  });
});

test("the thumb of a segmented choice stands where the picked one is, whatever the widths", async () => {
  const wide: Record<string, [number, number]> = { "A file": [2, 60], "Text pasted here": [62, 140] };
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return wide[this.textContent ?? ""]?.[0] ?? 0; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return wide[this.textContent ?? ""]?.[1] ?? 0; });
  const pick = (value: string) => draw(<Segmented label="How" value={value} options={[{ id: "a", title: "A file" }, { id: "b", title: "Text pasted here" }]} onChange={() => {}} />);
  const thumb = () => { const { width, transform } = document.querySelector<HTMLElement>("[role=radiogroup] > span")!.style; return [width, transform]; };
  await pick("a"); expect(thumb()).toEqual(["60px", "translateX(2px)"]);
  await pick("b"); expect(thumb()).toEqual(["140px", "translateX(62px)"]);
});

describe("Test again on a search ad", () => {
  const setup = { url: "https://scene.climbos.invalid/", mode: "motivation", task: "", devices: "mixed", personas: [{ id: "p1" }], signedIn: false, spendLimit: 5, subject: { type: "searchAd", title: "plumber", files: [], fields: { finalUrl: "https://larkfield.example" } } };
  const again = async (o: object) => {
    stored.now = { uuid: "r1", host: "larkfield.example", status: "failed", place: "cloud", date: 0, updatedAt: 0, done: 0, visitors: 1, charged: 0, limit: 5_000_000, mine: true, visits: [], body: JSON.stringify({ id: "r1", date: "2026-12-22T00:00:00Z", status: "failed", visits: [], setup }), ...o };
    draft.now = blank();
    await draw(<Test id="r1" />);
    await vi.waitFor(() => expect(find("button", "Test again")).toBeDefined());
    await click("button", "Test again");
    return draft.now;
  };
  test("that also tested its landing page starts with that switch on, and the limit both shared", async () => {
    expect(await again({ pair: "r1", side: 0, relation: "adToPage" })).toMatchObject({ type: "searchAd", landing: true, limit: 10 });
  });
  test("alone, in a campaign or in a comparison starts with it off", async () => {
    for (const o of [{}, { pair: "r1", side: 0, relation: "campaign" }, { pair: "r1", side: 1, relation: "versions" }]) { const d = await again(o); expect(d.landing).toBeFalsy(); expect(d.limit).toBe(5); await clear(); }
  });
});
