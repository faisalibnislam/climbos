import type { Sender } from "./types";

type Fetch = typeof fetch;

/** Error from a provider. Carries the HTTP status; never the credentials. */
export class ProviderError extends Error {
  override readonly name = "ProviderError";
  constructor(
    readonly provider: "resend" | "twilio" | "whatsapp",
    readonly status: number,
    message: string,
  ) {
    super(`${provider} returned ${status}: ${message}`);
  }
}

/** The one-click unsubscribe headers (RFC 8058) Gmail and Yahoo require for bulk mail. */
export function unsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  if (!/^https:\/\//i.test(unsubscribeUrl)) throw new Error("One-click unsubscribe needs an https URL.");
  return { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

function requireKey(key: string): void {
  if (!key || key.length > 256) throw new Error("idempotencyKey is required (at most 256 characters).");
}

/**
 * Error bodies: Resend { statusCode, name, message } (name like
 * rate_limit_exceeded or invalid_idempotent_request), Twilio { code, message,
 * more_info, status }, Meta Graph { error: { message, type, code, error_subcode,
 * fbtrace_id } }.
 */
async function failure(provider: ProviderError["provider"], res: Response): Promise<ProviderError> {
  let detail = res.statusText || "request failed";
  try {
    const body = (await res.json()) as Record<string, unknown>;
    const msg = body.message ?? (body.error as Record<string, unknown> | undefined)?.message ?? body.error;
    if (typeof msg === "string") detail = typeof body.name === "string" && provider === "resend" ? `${body.name}: ${msg}` : msg;
  } catch {
    // keep statusText
  }
  return new ProviderError(provider, res.status, detail.slice(0, 300));
}

/**
 * Resend email sender (POST https://api.resend.com/emails).
 * Every message must carry a List-Unsubscribe header (use `unsubscribeHeaders`);
 * List-Unsubscribe-Post is always set. The idempotency key goes in the
 * Idempotency-Key header (at most 256 characters, kept 24 hours; the same key
 * with a different body answers 409 invalid_idempotent_request).
 * checked 2026-11-29 against https://github.com/resend/resend-openapi (resend.yaml:
 * /emails, SendEmailRequest.reply_to) and https://resend.com/docs/api-reference/errors
 */
export function resendSender(opts: { apiKey: string; fetch?: Fetch }): Pick<Sender, "email"> {
  const doFetch = opts.fetch ?? fetch;
  if (!opts.apiKey) throw new Error("A Resend API key is required.");
  return {
    async email(m) {
      requireKey(m.idempotencyKey);
      const headers: Record<string, string> = { ...(m.headers ?? {}) };
      const listUnsub = Object.entries(headers).find(([k]) => k.toLowerCase() === "list-unsubscribe")?.[1];
      if (!listUnsub) throw new Error("Marketing email needs a List-Unsubscribe header.");
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === "list-unsubscribe" || k.toLowerCase() === "list-unsubscribe-post") delete headers[k];
      }
      headers["List-Unsubscribe"] = listUnsub;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";

      const body: Record<string, unknown> = {
        from: m.from,
        to: [m.to],
        subject: m.subject,
        text: m.text,
        headers,
      };
      if (m.html !== undefined) body.html = m.html;
      if (m.replyTo !== undefined) body.reply_to = m.replyTo;

      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": m.idempotencyKey,
        },
        body: JSON.stringify(body),
        // A hung call can't hold the journey tick; the idempotency key makes the retry safe.
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw await failure("resend", res);
      const json = (await res.json()) as { id?: unknown };
      if (typeof json.id !== "string") throw new ProviderError("resend", res.status, "response had no id");
      return { id: json.id };
    },
  };
}

/**
 * Twilio SMS sender (POST /2010-04-01/Accounts/{sid}/Messages.json, form-encoded
 * To, From or MessagingServiceSid, Body; HTTP Basic auth; answers { sid: "SM…" }).
 * `from` is an E.164 number or a Messaging Service SID (MG...).
 * Twilio's Messages API has no idempotency key, so the caller's receipt
 * (written before the call) is what stops a double send; the key is still required.
 * checked 2026-11-29 against https://www.twilio.com/docs/messaging/api/message-resource
 */
export function twilioSender(opts: {
  accountSid: string;
  authToken: string;
  from: string;
  fetch?: Fetch;
}): Pick<Sender, "sms"> {
  const doFetch = opts.fetch ?? fetch;
  if (!/^AC[0-9a-fA-F]{32}$/.test(opts.accountSid)) throw new Error("accountSid should look like AC followed by 32 hex characters.");
  if (!opts.authToken) throw new Error("A Twilio auth token is required.");
  return {
    async sms(m) {
      requireKey(m.idempotencyKey);
      const form = new URLSearchParams();
      form.set("To", m.to);
      if (/^MG[0-9a-fA-F]{32}$/.test(opts.from)) form.set("MessagingServiceSid", opts.from);
      else form.set("From", opts.from);
      form.set("Body", m.body);

      const auth = Buffer.from(`${opts.accountSid}:${opts.authToken}`).toString("base64");
      const res = await doFetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(opts.accountSid)}/Messages.json`,
        {
          method: "POST",
          headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        },
      );
      if (!res.ok) throw await failure("twilio", res);
      const json = (await res.json()) as { sid?: unknown };
      if (typeof json.sid !== "string") throw new ProviderError("twilio", res.status, "response had no sid");
      return { id: json.sid };
    },
  };
}

/**
 * Meta WhatsApp Cloud API sender. Sends approved template messages only
 * (free-form text is allowed by Meta only inside a 24-hour customer service window,
 * which marketing never is). Body variables fill {{1}}, {{2}}... in order.
 * The idempotency key rides along as biz_opaque_callback_data (at most 512
 * characters), which Meta echoes on each entry of the status webhook's
 * `statuses`, so deliveries can be matched to the receipt.
 * checked 2026-11-29 against
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/custom-marketing-templates/
 * (request body), https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status
 * (biz_opaque_callback_data), https://developers.facebook.com/documentation/business-messaging/whatsapp/changelog/
 * (512-character maximum) and https://developers.facebook.com/docs/graph-api/changelog (versions).
 */
export function whatsappCloudSender(opts: {
  phoneNumberId: string;
  accessToken: string;
  /** Template language code, for example "en" or "en_GB". Default "en". */
  languageCode?: string;
  /** Graph API version. Default "v26.0" (July 2026; v23.0 expires 2027-10-08, v27.0 came out 2026-11-04). */
  apiVersion?: string;
  fetch?: Fetch;
}): Pick<Sender, "whatsapp"> {
  const doFetch = opts.fetch ?? fetch;
  if (!/^\d+$/.test(opts.phoneNumberId)) throw new Error("phoneNumberId should be the numeric id from WhatsApp Manager.");
  if (!opts.accessToken) throw new Error("A WhatsApp access token is required.");
  const version = opts.apiVersion ?? "v26.0";
  if (!/^v\d+\.\d+$/.test(version)) throw new Error('apiVersion should look like "v26.0".');
  return {
    async whatsapp(m) {
      requireKey(m.idempotencyKey);
      if (!/^[a-z0-9_]+$/.test(m.templateName)) throw new Error("templateName should be lowercase letters, digits and underscores.");
      const to = m.to.replace(/[^\d]/g, "");
      if (to.length < 7 || to.length > 15) throw new Error("WhatsApp recipient must be a full international number.");

      const template: Record<string, unknown> = {
        name: m.templateName,
        language: { code: opts.languageCode ?? "en" },
      };
      if (m.variables.length > 0) {
        template.components = [
          { type: "body", parameters: m.variables.map((text) => ({ type: "text", text })) },
        ];
      }

      const res = await doFetch(`https://graph.facebook.com/${version}/${opts.phoneNumberId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          type: "template",
          template,
          biz_opaque_callback_data: m.idempotencyKey,
        }),
      });
      if (!res.ok) throw await failure("whatsapp", res);
      const json = (await res.json()) as { messages?: { id?: unknown }[] };
      const id = json.messages?.[0]?.id;
      if (typeof id !== "string") throw new ProviderError("whatsapp", res.status, "response had no message id");
      return { id };
    },
  };
}
