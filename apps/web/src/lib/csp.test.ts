// The pages may send files to the backend's storage and open a chosen video, and nothing else beyond themselves.
import { expect, test } from "vitest";
import { madeAnew, policy, uploadOrigin } from "./csp";

test("uploads go to the backend's storage address and nowhere else", () => {
  expect(uploadOrigin("https://quiet-lark-1.convex.site")).toBe("https://quiet-lark-1.convex.cloud");
  expect(uploadOrigin("https://quiet-lark-1.eu-west-1.convex.site/")).toBe("https://quiet-lark-1.eu-west-1.convex.cloud");
  expect(uploadOrigin("https://cloud.larkfield.example/x")).toBe("https://cloud.larkfield.example");
  for (const none of [undefined, "", "nonsense", "http://127.0.0.1:3211"]) expect(uploadOrigin(none)).toBeNull();
  const live = policy(false, "https://quiet-lark-1.convex.site");
  expect(live).toContain("connect-src 'self' https://quiet-lark-1.convex.cloud;");
  expect(live).toContain("media-src 'self' blob:;");
  expect(live).not.toContain("unsafe-eval");
  expect(live).not.toContain("127.0.0.1");
});
test("on a developer's computer the local backend is allowed", () => {
  expect(policy(true, "http://127.0.0.1:3211")).toContain("connect-src 'self' ws: http://127.0.0.1:*;");
});

test("a page made for one request runs only scripts with that request's mark, and shows only climbOS's own pictures", () => {
  const marked = policy(false, "https://x.convex.site", "abc123"), open = policy(false, "https://x.convex.site");
  expect(marked).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'"); expect(marked).not.toContain("script-src 'self' 'unsafe-inline'");
  expect(marked).toContain("img-src 'self' data: blob: https://avatars.climbos.app https://x.convex.cloud;"); expect(open).toContain("'unsafe-inline'");
  expect(["/app", "/app/tests/x", "/sign-in", "/connect/a", "/link/b", "/", "/pricing", "/apple", "/blog/app", "/r/x"].map(madeAnew)).toEqual([true, true, true, true, true, false, false, false, false, false]);
});
test("the app's own pages may load a team's font for the preview of its emails and reports, and the public pages none", () => {
  const marked = policy(false, "https://x.convex.site", "abc123"); expect(marked).toContain("font-src 'self' data: https://x.convex.cloud;"); expect(policy(false, "https://x.convex.site")).toContain("font-src 'self';");
  expect(policy(true, "http://127.0.0.1:3211", "abc123")).toContain("font-src 'self' data: http://127.0.0.1:*;");
  // The preview stands in the page itself, so no other address may be shown in a frame.
  expect(marked).toContain("frame-src https://challenges.cloudflare.com;");
});
