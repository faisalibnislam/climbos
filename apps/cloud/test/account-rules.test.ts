// What the web app shares with the cloud about connected accounts.
import { expect, test } from "vitest";
import { LEAST_SENT, pictureOf, replyRate } from "@climbos/cloud/accounts";

test("the web app can import it: it brings no other file along", () => {
  const code = Object.values(import.meta.glob<string>("../convex/accountRules.ts", { query: "?raw", import: "default", eager: true }))[0]!;
  expect(code.match(/^(import|export .* from)\b.*$/gm)).toEqual(['import type { Proposal } from "./providers";']);
});
test("a reply rate, and none from too few", () => {
  expect(replyRate({ sent: LEAST_SENT + 2, replied: 3, bounced: 2 })).toEqual([{ measure: "replyRate", value: 10, counts: "3 of 30 emails that arrived" }]);
  expect(replyRate({ sent: LEAST_SENT, replied: 3, bounced: 1 })[0]!.value).toBeNull();
});
test("only a picture at Meta is one", () => {
  expect(pictureOf("https://scontent.fbcdn.net/a.jpg")).toBe("https://scontent.fbcdn.net/a.jpg");
  for (const x of ["http://scontent.fbcdn.net/a.jpg", "https://fbcdn.net.evil.test/a.jpg", "https://u:p@scontent.fbcdn.net/a.jpg", "https://scontent.fbcdn.net:8443/a.jpg", "https://l.facebook.com/l.php?u=https://evil.test", "", null]) expect(pictureOf(x)).toBeNull();
});
