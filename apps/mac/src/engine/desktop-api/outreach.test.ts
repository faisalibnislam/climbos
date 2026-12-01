import { describe, expect, it } from "vitest";
import { mailboxOptions, outreachApi } from "./outreach";

const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
const microsoft = { MICROSOFT_CLIENT_ID: "id", MICROSOFT_CLIENT_SECRET: "secret" };

describe("outreach desktop API", () => {
  it("offers a mailbox only when its OAuth client is set and Connect is served", () => {
    expect(mailboxOptions({ env: google, connectServed: () => true })).toEqual({ gmail: true, outlook: false });
    expect(mailboxOptions({ env: { ...google, ...microsoft }, connectServed: () => true })).toEqual({ gmail: true, outlook: true });
    expect(mailboxOptions({ env: { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: " " }, connectServed: () => true })).toEqual({ gmail: false, outlook: false });
    // The bundle alone (no Next.js beside it) can't run the sign-in, so no Connect buttons.
    expect(mailboxOptions({ env: { ...google, ...microsoft }, connectServed: () => false })).toEqual({ gmail: false, outlook: false });
  });

  it("answers only its own paths", async () => {
    const deps = { env: google, connectServed: () => true };
    expect(await outreachApi("GET", "/__climbos/sync", deps)).toBeNull();
    expect(await outreachApi("GET", "/__climbos/outreach/mailbox-options", deps)).toEqual({ status: 200, body: { gmail: true, outlook: false } });
    expect((await outreachApi("POST", "/__climbos/outreach/send", deps))?.status).toBe(404);
  });
});
