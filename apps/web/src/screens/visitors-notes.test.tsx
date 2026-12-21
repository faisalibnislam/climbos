// Create visitors can start from what a team knows about its customers: a paste box and a file drop, and a group shows one line on it.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));
const { CustomerNotes, BasedOn } = await import("./visitors-notes");
const none = { files: [], onAdd: () => {}, onRemove: () => {}, onRetry: () => {} };

test("off, it is one switch with one line under it", () => {
  const out = renderToStaticMarkup(<CustomerNotes on={false} onTurn={() => {}} text="" onText={() => {}} {...none} />);
  expect(out).toContain("From your customers");
  expect(out).toContain('role="switch"');
  expect(out).not.toContain("Paste");
  expect(out).not.toContain("Choose files");
});

test("on, it has a paste box and climbOS's own file drop, and says what happens to them", () => {
  const out = renderToStaticMarkup(<CustomerNotes on onTurn={() => {}} text="They wanted it cheaper." onText={() => {}} {...none}
    files={[{ key: "k", name: "survey.csv", mime: "text/csv", size: 2048, progress: 0.5, done: false }]} />);
  expect(out).toContain("They wanted it cheaper.");
  expect(out).toMatch(/aria-label="Customer notes"/);
  expect(out).toContain("Choose files");
  expect(out).toContain("Text, CSV or PDF, up to 25 MB each");
  expect(out).toContain("survey.csv");
  expect(out).toContain('role="meter"');
  expect(out).toContain("Emails, phone numbers and tracking links come out first. Claude is told not to copy names or quotes. The notes are deleted once the visitors are written.");
  expect(out).not.toContain("won’t be read");
  // The browser's file input stays hidden; nothing native shows.
  expect(out).toMatch(/<input[^>]*type="file"[^>]*class="hidden"/);
  expect(out).not.toMatch(/<select/);
});

test("with a paste that fills what Claude reads, it says the files won't be read", () => {
  const out = renderToStaticMarkup(<CustomerNotes on onTurn={() => {}} text={"x".repeat(120_000)} onText={() => {}} {...none}
    files={[{ key: "k", name: "survey.csv", mime: "text/csv", size: 2048, progress: 1, done: true }]} />);
  expect(out).toContain("With this much pasted text, the files won’t be read.");
});

test("a group written from notes shows the one line, and nothing without it", () => {
  expect(renderToStaticMarkup(<BasedOn line="Written from pasted notes and 2 files, about 3,100 words." />)).toContain("Written from pasted notes and 2 files, about 3,100 words.");
  expect(renderToStaticMarkup(<BasedOn line={undefined} />)).toBe("");
});
