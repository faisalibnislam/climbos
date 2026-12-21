// A helper packed without pdf.js must still start: only reading a PDF may fail.
import { expect, test, vi } from "vitest";

vi.mock("node:module", async (real) => {
  const mod = await real<typeof import("node:module")>();
  const createRequire = (from: string | URL) => {
    const req = mod.createRequire(from);
    const resolve = Object.assign((id: string, o?: { paths?: string[] }) => { if (id.startsWith("pdfjs-dist")) throw new Error(`Cannot find module '${id}'`); return req.resolve(id, o); }, { paths: req.resolve.paths });
    return Object.assign((id: string) => req(id), req, { resolve });
  };
  return { ...mod, createRequire, default: { ...mod, createRequire } };
});

test("the runner loads without pdf.js, and only a PDF fails", async () => {
  const subject = await import("../src/subject.ts");
  expect(typeof subject.subjectFiles).toBe("function");
  await expect(subject.pdfPages(new TextEncoder().encode("%PDF-1.4\n"), 1)).rejects.toThrow(/pdf/i);
});
