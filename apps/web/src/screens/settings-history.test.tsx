// The team's History shows what happened to its connected accounts as sentences, never as the codes the cloud logs.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const answers: Record<string, unknown> = {
  "teams.get": { name: "Ann’s team", owner: "u1", people: [], invites: [], picture: null },
  "teams.history": [{ what: "connections.disconnectElsewhere meta", at: 1, who: "climbOS" }, { what: "Left the team", at: 1, who: "Ben" }],
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/call", () => ({ useData: (fn: string, args: unknown) => ({ data: args ? answers[fn] : undefined, error: undefined }), useAct: () => ({ busy: false, error: null, act: async () => true }), call: async () => null, refresh: () => {}, Problem: Error }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false, teams: [] } }) }));
const { Settings } = await import("./settings");

test("History", () => {
  const page = renderToStaticMarkup(<Settings section="team" />);
  expect(page).toContain("The Meta account was disconnected, because someone disconnected the same account somewhere else on climbOS");
  expect(page).toContain("Left the team");
  expect(page).not.toContain("connections.");
});
