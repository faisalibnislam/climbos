// @vitest-environment jsdom
// Admin › Directory › AI clean-up (Mac app only): counts per field, switches that
// save at once, each dataset's last run, and the review list with Accept and
// Reject on chosen values, "accept all above X%", and Undo. The engine's
// answers are fixtures.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/components/ui";

const calls: { name: string; args: Record<string, unknown> }[] = [];
const review = (status: string) =>
  status === "applied"
    ? { total: 1, items: [{ key: "vertriebsleiterin", value: "Vertriebsleiterin", suggestion: { department: "sales", seniority: "head", region: null }, confidence: 0.93, cleaned_by: "rule", model: "rules@1", reason: "area word in another language", rows: 2, examples: [] }] }
    : {
        total: 2,
        items: [
          { key: "store associate", value: "Store Associate", suggestion: { department: "operations", seniority: "staff", region: null }, confidence: 0.9, cleaned_by: "e5", model: "e5-small@614241f", reason: "nearest known title: Store Manager", rows: 40, examples: ["Acme", "Beta"] },
          { key: "vp, eng & ops (emea)", value: "VP, Eng & Ops (EMEA)", suggestion: { department: "engineering", seniority: "vp", region: "EMEA" }, confidence: 0.88, cleaned_by: "e5", model: "e5-small@614241f", reason: "nearest known title: VP of Engineering", rows: 3, examples: [] },
        ],
      };
const STATUS = {
  switches: { title: true, company: true, industry: true, place: true, junk: true, qwen: false },
  models: { embed: true, entities: true, llm: false },
  fields: {
    title: { auto: 120, accepted: 4, review: 2, rejected: 1, undone: 0, unsure: 30, rows_fixed: 15400 },
    company: { auto: 50, accepted: 0, review: 0, rejected: 0, undone: 0, unsure: 0, rows_fixed: 300 },
    industry: { auto: 10, accepted: 0, review: 3, rejected: 0, undone: 0, unsure: 2, rows_fixed: 900 },
    place: { auto: 0, accepted: 0, review: 0, rejected: 0, undone: 0, unsure: 0, rows_fixed: 0 },
  },
  junk: { auto: 3, accepted: 0, review: 1, rejected: 0, undone: 0, unsure: 0, rows_fixed: 80, flagged_rows: 80 },
  datasets: [
    { id: "d1", name: "Leads 2026", status: "ready", job_id: "j0", job_status: "done", progress: { fields: { title: { found: 200, cached: 50, auto: 120, review: 2, rows_auto: 15000 } } }, finished_at: "2026-12-01T10:00:00Z", error: null },
    { id: "d2", name: "Old list", status: "ready", job_id: null, job_status: null, progress: null, finished_at: null, error: null },
  ],
  jobs: [] as unknown[],
};

const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
  calls.push({ name, args });
  if (name === "climbos_directory_ai_clean_status") return { data: STATUS, error: null };
  if (name === "climbos_directory_ai_clean_review") return { data: review(String(args.status)), error: null };
  if (name === "climbos_directory_ai_clean_switch") return { data: { switches: { ...STATUS.switches, [String(args.field)]: args.on }, job_id: null }, error: null };
  if (name === "climbos_directory_jobs") return { data: [], error: null };
  return { data: { changed: 2, job_id: null }, error: null };
});
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/admin/directory" }));

import { AiCleanup, describeSuggestion } from "./ai-cleanup";

const show = () =>
  render(
    <UIProvider>
      <AiCleanup />
    </UIProvider>,
  );
const last = (name: string) => [...calls].reverse().find((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  rpc.mockClear();
});
afterEach(() => cleanup());

describe("AI clean-up", () => {
  it("shows the counts per field, each dataset's last run and what runs on this Mac", async () => {
    show();
    const table = await screen.findByRole("table", { name: "" }).catch(() => screen.getAllByRole("table")[0]!);
    expect(within(table).getByText("Job titles")).toBeTruthy();
    expect(within(table).getByText("15,400 rows")).toBeTruthy();
    expect(within(table).getByText("80 rows hidden")).toBeTruthy();
    expect(screen.getByText(/200 values looked at \(50 already known\), 120 fixed automatically, 2 to review/)).toBeTruthy();
    expect(screen.getByText("Not cleaned yet")).toBeTruthy();
    expect(screen.getByText(/On this Mac: e5, GLiNER\./)).toBeTruthy();
  });

  it("saves a switch as soon as it is flipped", async () => {
    show();
    const sw = await screen.findByRole("switch", { name: /Industries/ });
    fireEvent.click(sw);
    await waitFor(() => expect(last("climbos_directory_ai_clean_switch")?.args).toEqual({ field: "industry", on: false }));
  });

  it("lists suggestions with the original, the suggestion, how sure and examples; accepts and rejects the chosen ones", async () => {
    show();
    expect(await screen.findByText("Store Associate")).toBeTruthy();
    expect(screen.getByText("Operations · Individual contributor")).toBeTruthy();
    expect(screen.getByText("Engineering · Vice president · region EMEA")).toBeTruthy();
    expect(screen.getByText("90%")).toBeTruthy();
    expect(screen.getByText("e.g. Acme, Beta")).toBeTruthy();
    expect(screen.getByText(/e5 · nearest known title: Store Manager/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose Store Associate" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose VP, Eng & Ops (EMEA)" }));
    fireEvent.click(screen.getByRole("button", { name: "Accept 2" }));
    await waitFor(() => expect(last("climbos_directory_ai_clean_decide")?.args).toEqual({ field: "title", keys: ["store associate", "vp, eng & ops (emea)"], decision: "accept" }));
    expect(await screen.findByText(/2 values accepted\. Searches update in the background\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose every value shown" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject 2" }));
    await waitFor(() => expect(last("climbos_directory_ai_clean_decide")?.args).toMatchObject({ decision: "reject" }));
  });

  it("accepts every suggestion above a confidence", async () => {
    show();
    await screen.findByText("Store Associate");
    fireEvent.change(screen.getByRole("textbox", { name: /Confidence to accept above/ }), { target: { value: "85" } });
    fireEvent.blur(screen.getByRole("textbox", { name: /Confidence to accept above/ }));
    const accept = screen.getAllByRole("button", { name: "Accept" }).at(-1)!;
    fireEvent.click(accept);
    await waitFor(() => expect(last("climbos_directory_ai_clean_decide")?.args).toEqual({ field: "title", min_confidence: 0.85, decision: "accept" }));
  });

  it("undoes chosen applied values, and a whole field after asking in the app's own dialog", async () => {
    show();
    await screen.findByText("Store Associate");
    fireEvent.click(screen.getByRole("radio", { name: "Applied" }));
    expect(await screen.findByText("Vertriebsleiterin")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose Vertriebsleiterin" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo 1" }));
    await waitFor(() => expect(last("climbos_directory_ai_clean_undo")?.args).toEqual({ field: "title", keys: ["vertriebsleiterin"] }));
    calls.length = 0;
    fireEvent.click(screen.getAllByRole("button", { name: "Undo all" })[0]!);
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(within(dialog).getByText("Undo every job titles fix?")).toBeTruthy();
    expect(last("climbos_directory_ai_clean_undo")).toBeUndefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(last("climbos_directory_ai_clean_undo")?.args).toEqual({ field: "title" }));
  });

  it("describes suggestions of every field", () => {
    expect(describeSuggestion("place", { city: "Springfield", state: "IL", country: "US" })).toBe("Springfield, IL, US");
    expect(describeSuggestion("company", { name: "Acme" })).toBe("Acme");
    expect(describeSuggestion("industry", { industry: "Insurance" })).toBe("Insurance");
    expect(describeSuggestion("junk", { flag: "Team inbox, no name" })).toBe("Team inbox, no name");
  });
});
