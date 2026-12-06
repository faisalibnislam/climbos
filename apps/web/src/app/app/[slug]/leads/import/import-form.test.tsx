// @vitest-environment jsdom
// Leads › Import's Owner: "No owner" by default, then me and each teammate, in climbOS's own menu (no native select),
// sent with the import. The server action is stubbed.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const importCsv = vi.hoisted(() => vi.fn(async () => ({ ok: "Imported 1 company.", added: 1 })));
vi.mock("@/app/leads-enrich-actions", () => ({ importCsv }));
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: () => ({ state: "idle" }) }));

import { ImportForm, ownerOptions } from "./import-form";
import { UIProvider } from "@/components/ui";

afterEach(cleanup);

const members = [
  { id: "u-me", name: "Olive Owner" },
  { id: "u-mo", name: "Mo Member" },
];

describe("Import: Owner", () => {
  it("offers No owner first, then me, then each teammate", () => {
    expect(ownerOptions("u-me", members)).toEqual([
      { value: "", label: "No owner" },
      { value: "u-me", label: "Me (Olive Owner)" },
      { value: "u-mo", label: "Mo Member" },
    ]);
    expect(ownerOptions(null, members).map((o) => o.label)).toEqual(["No owner", "Olive Owner", "Mo Member"]);
  });

  it("sends the picked owner with the import, and none by default", async () => {
    const { container } = render(
      <UIProvider>
        <ImportForm slug="acme" me="u-me" members={members} />
      </UIProvider>,
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, new File(["name,website\nAcme,acme.test\n"], "c.csv", { type: "text/csv" }));
    const owner = await screen.findByRole("combobox", { name: "Owner" });
    expect(owner.textContent).toContain("No owner");
    expect(container.querySelector("select")).toBeNull();
    await userEvent.click(owner);
    await userEvent.click(await screen.findByRole("option", { name: "Mo Member" }));
    await userEvent.click(screen.getByRole("button", { name: "Import companies" }));
    await waitFor(() => expect(importCsv).toHaveBeenCalled());
    const fd = (importCsv.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect([fd.get("owner"), fd.get("kind"), fd.get("filename")]).toEqual(["u-mo", "companies", "c.csv"]);
  });
});
