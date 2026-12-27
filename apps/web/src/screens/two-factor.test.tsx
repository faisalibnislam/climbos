// @vitest-environment happy-dom
// Two-factor authentication is a choice: joining never asks for an app, Settings offers it, and without it a sensitive change asks for the password or a code by email.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app" }));
const { draw, clear, said, find, click, type } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team } = await import("./audit.fixture");
const { call } = await import("@/lib/call");
const { SignIn } = await import("./sign-in"), { SignInCard } = await import("./settings-sign-in"), { Proof } = await import("./proof");

const went: string[] = [];
beforeEach(() => { server.asked = []; server.answer = () => null; went.length = 0; localStorage.clear(); vi.spyOn(location, "assign").mockImplementation((to) => { went.push(String(to)); }); });
afterEach(async () => { await clear(); vi.restoreAllMocks(); });
const me = (more: object) => ({ me: { teams: [], invites: [], staff: false, email: "a@example.com", twoFactor: false, hasPassword: true, recoveryLeft: 0, ...more } }) as never;
const As = ({ is, children }: { is: object; children: ReactNode }) => <Team {...(me(is) as object)}>{children}</Team>;

describe("signing in", () => {
  test("someone new gives a name and is in, without a word about an app", async () => {
    await draw(<SignIn next="/app" isNew={false} start={{ stage: "setup", email: "a@example.com" }} />);
    expect(said()).toContain("What’s your name?"); expect(said()).not.toMatch(/authenticator|two-factor|recovery/i);
    expect(find("button", "Open climbOS")).toHaveProperty("disabled", true);
    await type("Your name", "Ann Lee"); await click("button", "Open climbOS"); await wait();
    expect(askedFor("auth.finish")).toEqual([{ name: "Ann Lee" }]); expect(went).toEqual(["/app"]);
  });
  test("the password alone opens climbOS, and leads to the code only where it is on", async () => {
    let stage = "full"; server.answer = (fn) => (fn === "auth.enter" ? { ok: true, stage } : null);
    const go = async () => { await draw(<SignIn next="/app/new" isNew={false} start={null} />); await type("Email", "a@example.com"); await type("Password", "three plain spoons"); await click("button", "Continue"); await wait(); };
    await go(); expect(went).toEqual(["/app/new"]);
    await clear(); stage = "second"; await go(); expect(went).toHaveLength(1); expect(said()).toContain("Enter your second code");
  });
});

describe("Settings", () => {
  test("two-factor is off and offered, with nothing about codes until it is on", async () => {
    server.answer = (fn) => (fn === "auth.beginTotp" ? { secret: "ABCD", uri: "otpauth://totp/x?secret=ABCD" } : fn === "auth.confirmTotp" ? { ok: true, recovery: ["aaaaa-bbbbb"] } : null);
    await draw(<As is={{}}><SignInCard /></As>);
    expect(said()).toContain("You sign in with your password."); expect(said()).not.toMatch(/Recovery codes|Authenticator app/);
    await click("button", "Turn on…"); await wait(); expect(find("img", "QR code for your authenticator app")).toBeDefined();
    await type("Code from the app", "123456"); await wait();
    expect(askedFor("auth.confirmTotp")).toEqual([{ code: "123456" }]); expect(said()).toContain("Save your recovery codes"); expect(said()).toContain("aaaaa-bbbbb");
  });
  test("it can be turned off again, after a question", async () => {
    await draw(<As is={{ twoFactor: true, recoveryLeft: 9 }}><SignInCard /></As>);
    expect(said()).toContain("9 codes left"); await click("button", "Turn off…"); await wait(); expect(askedFor("auth.turnOffTotp")).toEqual([]);
    expect(said()).toContain("Turn off two-factor authentication?"); await click("button", "Turn off"); await wait(); expect(askedFor("auth.turnOffTotp")).toHaveLength(1);
  });
  test("someone who only uses Google is told so and can add a password", async () => {
    await draw(<As is={{ hasPassword: false }}><SignInCard /></As>);
    expect(said()).toContain("You sign in with Google."); expect(find("button", "Add…")).toBeDefined(); expect(find("button", "Change…")).toBeUndefined();
  });
});

describe("before a sensitive change", () => {
  /** Refuses once, until something proves who is there. */
  const guarded = (way: string) => { let proved = false; server.answer = (fn) => { if (fn === way) { proved = true; return { ok: true }; } if (fn === "auth.renewRecovery") return proved ? ["done"] : refuse("Confirm it’s you first.", "prove"); return null; }; };
  test("the password does", async () => {
    guarded("auth.proveByPassword"); await draw(<As is={{}}><Proof /></As>); const change = call("auth.renewRecovery", {}); await wait();
    expect(said()).toContain("Type your password to go on."); expect(said()).not.toMatch(/authenticator|recovery/i);
    await type("Your password", "three plain spoons"); await click("button", "Confirm"); expect(await change).toEqual(["done"]);
    expect(askedFor("auth.proveByPassword")).toEqual([{ password: "three plain spoons" }]);
  });
  test("or a code by email, which goes out by itself for someone without a password", async () => {
    guarded("auth.proveByCode"); await draw(<As is={{ hasPassword: false }}><Proof /></As>); const change = call("auth.renewRecovery", {}); await wait();
    expect(askedFor("auth.sendProof")).toHaveLength(1); expect(said()).toContain("We sent a code to a@example.com.");
    await type("Code from your email", "123456"); await wait(); expect(await change).toEqual(["done"]);
  });
  test("a forgotten password isn't the end: the code by email is one press away", async () => {
    guarded("auth.proveByCode"); await draw(<As is={{}}><Proof /></As>); const change = call("auth.renewRecovery", {}).catch((e: Error) => e.message); await wait();
    await click("button", "Email me a code instead"); await wait(); expect(askedFor("auth.sendProof")).toHaveLength(1); expect(said()).toContain("We sent a code");
    await click("button", "Cancel"); expect(await change).toBe("");
  });
  test("with two-factor on only the app or a recovery code counts", async () => {
    guarded("auth.checkSecond"); await draw(<As is={{ twoFactor: true }}><Proof /></As>); const change = call("auth.renewRecovery", {}); await wait();
    expect(find("button", "Use a recovery code")).toBeDefined(); expect(said()).not.toMatch(/Email me|password/);
    await type("Code from your authenticator app", "123456"); await wait(); expect(await change).toEqual(["done"]);
  });
});
