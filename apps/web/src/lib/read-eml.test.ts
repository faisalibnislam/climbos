// Reading an .eml away from the page, and by the page itself when a worker can't start.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { readEml } from "./read-eml";

const signed = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../../packages/email/test/fixtures/signed.eml", import.meta.url))));
const READ = { subject: "Signed offer", preview: "Signed offer html", fromName: "Shop", fromAddress: "shop@mail.example.com" };
let ended = 0;
/** A worker that does this with what it is sent. */
const worker = (does: (w: { onmessage?(e: { data: unknown }): void; onerror?(): void }, bytes: Uint8Array) => void) => vi.stubGlobal("Worker", class { onmessage?: (e: { data: unknown }) => void; onerror?: () => void; postMessage(bytes: Uint8Array) { does(this, bytes); } terminate() { ended++; } });
afterEach(() => { vi.unstubAllGlobals(); ended = 0; });

test("the worker's answer is used, and the worker ends", async () => {
  worker((w) => w.onmessage!({ data: { eml: { ...READ, subject: "From the worker" } } }));
  expect((await readEml(signed)).subject).toBe("From the worker");
  expect(ended).toBe(1);
});
test("an email the worker can't read isn't read a second time", async () => {
  worker((w) => w.onmessage!({ data: { error: "No email" } }));
  await expect(readEml(signed)).rejects.toThrow("No email");
  expect(ended).toBe(1);
});
test("a worker that doesn't load, or can't be made, leaves it to the page", async () => {
  worker((w) => w.onerror!());
  expect(await readEml(signed)).toEqual(READ);
  vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
  expect(await readEml(signed)).toEqual(READ);
  vi.stubGlobal("Worker", undefined);
  expect(await readEml(signed)).toEqual(READ);
});
test("the worker answers with the words only, or with what went wrong", async () => {
  const self = { onmessage: null as unknown as (e: { data: Uint8Array }) => Promise<void>, postMessage: vi.fn() };
  vi.stubGlobal("self", self);
  await import("./eml.worker");
  await self.onmessage({ data: signed });
  expect(self.postMessage).toHaveBeenLastCalledWith({ eml: READ });
  await self.onmessage({ data: new Uint8Array(11 * 1024 * 1024) });
  expect(self.postMessage).toHaveBeenLastCalledWith({ error: "This email is too big to read (over 10 MB)." });
});
