// The pages may send files to the backend's storage and open a chosen video, and nothing else beyond themselves.
import { expect, test } from "vitest";
import { policy, uploadOrigin } from "./csp";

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
