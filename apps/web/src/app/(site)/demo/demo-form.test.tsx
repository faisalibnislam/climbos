// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_REQUEST_URL, DemoForm } from "./demo-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function relay(answer: { status: number; json: unknown }) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response(JSON.stringify(answer.json), { status: answer.status, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

describe("Request a demo (climbos.app/demo)", () => {
  it("posts the form, the hidden field and when the form was shown to the relay", async () => {
    const calls = relay({ status: 200, json: { ok: true } });
    const before = Date.now();
    render(<DemoForm />);
    await userEvent.type(screen.getByLabelText("Your name"), "Ada Lovelace");
    await userEvent.type(screen.getByLabelText("Work email"), "ada@example.com");
    await userEvent.type(screen.getByLabelText("Business name"), "Engines Ltd");
    await userEvent.click(screen.getByRole("button", { name: "Request a demo" }));
    expect(await screen.findByText(/we've got your request/)).toBeTruthy();
    expect(DEMO_REQUEST_URL).toBe("https://sync.climbos.app/v1/demo-requests");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(DEMO_REQUEST_URL);
    const { t, ...rest } = calls[0]!.body;
    expect(rest).toEqual({ name: "Ada Lovelace", email: "ada@example.com", company: "Engines Ltd", website: "", message: "", company_url: "" });
    expect(Number(t)).toBeGreaterThanOrEqual(before);
  });

  it("shows the relay's own message when it refuses, and checks the email first", async () => {
    const calls = relay({ status: 429, json: { error: "You've sent a few requests already. We'll be in touch soon." } });
    render(<DemoForm />);
    await userEvent.type(screen.getByLabelText("Your name"), "Ada");
    await userEvent.type(screen.getByLabelText("Work email"), "ada");
    await userEvent.click(screen.getByRole("button", { name: "Request a demo" }));
    expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
    expect(calls).toHaveLength(0);
    await userEvent.type(screen.getByLabelText("Work email"), "@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Request a demo" }));
    await waitFor(() => expect(screen.getByText(/sent a few requests already/)).toBeTruthy());
  });
});
