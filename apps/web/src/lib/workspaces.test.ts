import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(), currentUser: vi.fn() }));

const { slugify } = await import("./workspaces");

describe("slugify", () => {
  it("makes a short, URL-safe slug that matches the database rule", () => {
    const rule = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
    for (const name of ["Acme Dental", "  Café Déjà Vu!! ", "ÅÄÖ & Co.", "---", "A".repeat(90)]) {
      const s = slugify(name);
      expect(s).toMatch(rule);
    }
    expect(slugify("Acme Dental")).toBe("acme-dental");
    expect(slugify("Café Déjà Vu")).toBe("cafe-deja-vu");
    expect(slugify("---")).toBe("workspace");
  });
});
