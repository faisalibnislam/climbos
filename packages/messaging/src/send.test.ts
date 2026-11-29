import { describe, expect, it } from "vitest";
import {
  JOURNEY_TEMPLATES,
  ProviderError,
  resendSender,
  schedule,
  twilioSender,
  unsubscribeHeaders,
  whatsappCloudSender,
  type Journey,
} from "./index";

const H = 3_600_000;
const start = new Date("2026-03-02T12:00:00Z"); // a Monday, outside DST changes

const journey: Journey = {
  id: "j",
  kind: "custom",
  name: "Test",
  steps: [
    { id: "a", waitHours: 0, channel: "email", subject: "A", body: "a" },
    { id: "b", waitHours: 24, channel: "email", subject: "B", body: "b", condition: "not_purchased" },
    { id: "c", waitHours: 48, channel: "email", subject: "C", body: "c", condition: "not_opened" },
  ],
};
const at = (h: number) => new Date(start.getTime() + h * H);

describe("schedule", () => {
  it("sends the first step straight away", () => {
    const r = schedule(journey, start, [], {}, start);
    expect(r.due?.id).toBe("a");
    expect(r.at?.toISOString()).toBe(start.toISOString());
    expect(r.done).toBe(false);
  });

  it("waits from the previous send time", () => {
    const progress = [{ stepId: "a", sentAt: at(1).toISOString() }];
    const early = schedule(journey, start, progress, {}, at(10));
    expect(early.due).toBeNull();
    expect(early.at?.toISOString()).toBe(at(25).toISOString());
    expect(schedule(journey, start, progress, {}, at(25)).due?.id).toBe("b");
  });

  it("skips not_purchased steps after a purchase, keeping their wait", () => {
    const progress = [{ stepId: "a", sentAt: start.toISOString() }];
    const r = schedule(journey, start, progress, { purchased: true }, at(30));
    expect(r.due).toBeNull();
    expect(r.at?.toISOString()).toBe(at(72).toISOString());
    expect(schedule(journey, start, progress, { purchased: true }, at(72)).due?.id).toBe("c");
  });

  it("skips not_opened steps when the last message was opened, and finishes", () => {
    const progress = [
      { stepId: "a", sentAt: start.toISOString() },
      { stepId: "b", sentAt: at(24).toISOString(), opened: true },
    ];
    expect(schedule(journey, start, progress, {}, at(100))).toEqual({ due: null, at: null, done: true });
  });

  it("sends not_opened steps when the last message wasn't opened", () => {
    const progress = [
      { stepId: "a", sentAt: start.toISOString(), opened: true },
      { stepId: "b", sentAt: at(24).toISOString(), opened: false },
    ];
    expect(schedule(journey, start, progress, {}, at(72)).due?.id).toBe("c");
  });

  it("is done when every step is sent", () => {
    const progress = journey.steps.map((s, i) => ({ stepId: s.id, sentAt: at(i).toISOString() }));
    expect(schedule(journey, start, progress, {}, at(500)).done).toBe(true);
  });

  it("ends an abandoned-cart journey once the customer buys", () => {
    const cart = JOURNEY_TEMPLATES.abandoned_cart({ name: "Shop" });
    expect(schedule(cart, start, [], { purchased: true }, at(1))).toEqual({ due: null, at: null, done: true });
  });

  describe("quiet hours", () => {
    const quiet: Journey = { ...journey, quietHours: { start: 21, end: 8, tz: "Europe/London" } };

    it("moves a send inside quiet hours to the end of the window", () => {
      const lateStart = new Date("2026-03-02T22:30:00Z"); // 22:30 in London (GMT)
      const r = schedule(quiet, lateStart, [], {}, lateStart);
      expect(r.due).toBeNull();
      expect(r.at?.toISOString()).toBe("2026-03-03T08:00:00.000Z");
      expect(schedule(quiet, lateStart, [], {}, new Date("2026-03-03T08:00:00Z")).due?.id).toBe("a");
    });

    it("holds an overdue step while it is quiet now", () => {
      const progress = [{ stepId: "a", sentAt: start.toISOString() }];
      const now = new Date("2026-03-03T23:00:00Z"); // b was due at 12:00
      const r = schedule(quiet, start, progress, {}, now);
      expect(r.due).toBeNull();
      expect(r.at?.toISOString()).toBe("2026-03-04T08:00:00.000Z");
    });

    it("uses the journey's time zone, including half-hour offsets", () => {
      const india: Journey = { ...journey, quietHours: { start: 21, end: 8, tz: "Asia/Kolkata" } };
      const s = new Date("2026-03-02T16:00:00Z"); // 21:30 in India
      expect(schedule(india, s, [], {}, s).at?.toISOString()).toBe("2026-03-03T02:30:00.000Z"); // 08:00 IST
    });

    it("handles a window that doesn't cross midnight", () => {
      const lunch: Journey = { ...journey, quietHours: { start: 12, end: 14, tz: "UTC" } };
      expect(schedule(lunch, start, [], {}, start).at?.toISOString()).toBe("2026-03-02T14:00:00.000Z");
    });
  });
});

type Call = { url: string; init: RequestInit };
function fakeFetch(response: unknown, status = 200) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(response), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}
const hdrs = (c: Call) => c.init.headers as Record<string, string>;

describe("resendSender", () => {
  const msg = {
    from: "Hill & Co <hello@send.climbos.app>",
    replyTo: "owner@hill.example",
    to: "sam@example.com",
    subject: "Hi",
    text: "Hello",
    html: "<p>Hello</p>",
    headers: unsubscribeHeaders("https://climbos.app/u/tok"),
    idempotencyKey: "k".repeat(64),
  };

  it("posts the documented shape with idempotency and unsubscribe headers", async () => {
    const f = fakeFetch({ id: "re_123" });
    const r = await resendSender({ apiKey: "re_test", fetch: f.fn }).email(msg);
    expect(r).toEqual({ id: "re_123" });
    const [call] = f.calls;
    expect(call?.url).toBe("https://api.resend.com/emails");
    expect(call?.init.method).toBe("POST");
    expect(hdrs(call!)).toMatchObject({
      Authorization: "Bearer re_test",
      "Content-Type": "application/json",
      "Idempotency-Key": msg.idempotencyKey,
    });
    expect(JSON.parse(String(call?.init.body))).toEqual({
      from: msg.from,
      to: ["sam@example.com"],
      subject: "Hi",
      text: "Hello",
      html: "<p>Hello</p>",
      reply_to: "owner@hill.example",
      headers: {
        "List-Unsubscribe": "<https://climbos.app/u/tok>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
  });

  it("always adds List-Unsubscribe-Post and refuses mail with no unsubscribe header", async () => {
    const f = fakeFetch({ id: "re_1" });
    const s = resendSender({ apiKey: "re_test", fetch: f.fn });
    await s.email({ ...msg, headers: { "list-unsubscribe": "<https://x.example/u>" } });
    expect(JSON.parse(String(f.calls[0]?.init.body)).headers).toEqual({
      "List-Unsubscribe": "<https://x.example/u>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    const { headers: _, ...noHeaders } = msg;
    await expect(s.email(noHeaders)).rejects.toThrow("List-Unsubscribe");
    await expect(s.email({ ...msg, idempotencyKey: "" })).rejects.toThrow("idempotencyKey");
    expect(f.calls).toHaveLength(1);
  });

  it("throws a ProviderError without the key on failure", async () => {
    const f = fakeFetch({ statusCode: 422, message: "Invalid `to` field." }, 422);
    const err = await resendSender({ apiKey: "re_secret", fetch: f.fn }).email(msg).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).status).toBe(422);
    expect((err as Error).message).toContain("Invalid `to` field.");
    expect((err as Error).message).not.toContain("re_secret");
  });
});

describe("twilioSender", () => {
  const sid = `AC${"a".repeat(32)}`;
  it("posts a form to the Messages endpoint with basic auth", async () => {
    const f = fakeFetch({ sid: "SM123" });
    const r = await twilioSender({ accountSid: sid, authToken: "tok", from: "+15005550006", fetch: f.fn }).sms({
      to: "+447700900123",
      body: "Hi\nReply STOP to opt out",
      idempotencyKey: "k1",
    });
    expect(r).toEqual({ id: "SM123" });
    const [call] = f.calls;
    expect(call?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`);
    expect(hdrs(call!)).toEqual({
      Authorization: `Basic ${Buffer.from(`${sid}:tok`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const form = new URLSearchParams(String(call?.init.body));
    expect(Object.fromEntries(form)).toEqual({ To: "+447700900123", From: "+15005550006", Body: "Hi\nReply STOP to opt out" });
  });

  it("uses MessagingServiceSid for a messaging service", async () => {
    const f = fakeFetch({ sid: "SM1" });
    const mg = `MG${"b".repeat(32)}`;
    await twilioSender({ accountSid: sid, authToken: "t", from: mg, fetch: f.fn }).sms({ to: "+1", body: "x", idempotencyKey: "k" });
    const form = new URLSearchParams(String(f.calls[0]?.init.body));
    expect(form.get("MessagingServiceSid")).toBe(mg);
    expect(form.has("From")).toBe(false);
  });

  it("reports Twilio errors", async () => {
    const f = fakeFetch({ code: 21211, message: "Invalid 'To' Phone Number" }, 400);
    await expect(
      twilioSender({ accountSid: sid, authToken: "t", from: "+1", fetch: f.fn }).sms({ to: "x", body: "x", idempotencyKey: "k" }),
    ).rejects.toThrow("Invalid 'To' Phone Number");
  });
});

describe("provider errors", () => {
  it("keeps Resend's error name with its message", async () => {
    const f = fakeFetch({ statusCode: 409, name: "invalid_idempotent_request", message: "This idempotency key has been used" }, 409);
    await expect(
      resendSender({ apiKey: "re_x", fetch: f.fn }).email({
        from: "a@send.climbos.app",
        to: "b@example.com",
        subject: "s",
        text: "t",
        headers: unsubscribeHeaders("https://climbos.app/u/1"),
        idempotencyKey: "k",
      }),
    ).rejects.toThrow("resend returned 409: invalid_idempotent_request: This idempotency key has been used");
  });
});

describe("whatsappCloudSender", () => {
  it("sends a template message with body variables", async () => {
    const f = fakeFetch({ messaging_product: "whatsapp", messages: [{ id: "wamid.ABC" }] });
    const r = await whatsappCloudSender({ phoneNumberId: "1234567890", accessToken: "EAAtest", fetch: f.fn }).whatsapp({
      to: "+44 7700 900123",
      templateName: "review_request",
      variables: ["Sam", "Hill & Co"],
      idempotencyKey: "k1",
    });
    expect(r).toEqual({ id: "wamid.ABC" });
    const [call] = f.calls;
    expect(call?.url).toBe("https://graph.facebook.com/v26.0/1234567890/messages");
    expect(hdrs(call!)).toEqual({ Authorization: "Bearer EAAtest", "Content-Type": "application/json" });
    expect(JSON.parse(String(call?.init.body))).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "447700900123",
      type: "template",
      template: {
        name: "review_request",
        language: { code: "en" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "Sam" }, { type: "text", text: "Hill & Co" }] },
        ],
      },
      biz_opaque_callback_data: "k1",
    });
  });

  it("only sends templates and checks its inputs", async () => {
    const f = fakeFetch({ messages: [{ id: "x" }] });
    const s = whatsappCloudSender({ phoneNumberId: "1", accessToken: "t", languageCode: "en_GB", apiVersion: "v22.0", fetch: f.fn });
    await s.whatsapp({ to: "+15551234567", templateName: "hello_world", variables: [], idempotencyKey: "k" });
    const body = JSON.parse(String(f.calls[0]?.init.body));
    expect(f.calls[0]?.url).toBe("https://graph.facebook.com/v22.0/1/messages");
    expect(body.type).toBe("template");
    expect(body.template).toEqual({ name: "hello_world", language: { code: "en_GB" } });
    await expect(s.whatsapp({ to: "+15551234567", templateName: "Hello World!", variables: [], idempotencyKey: "k" })).rejects.toThrow();
    expect(() => whatsappCloudSender({ phoneNumberId: "abc", accessToken: "t" })).toThrow();
  });
});
