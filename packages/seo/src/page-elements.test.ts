// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
import { describe, expect, it } from "vitest";
import { extractPageElements, readPageElements } from "./page-elements";

const HTML = `<!doctype html><html><head><title>Bright Smile | Contact</title><script>var x = "$999";</script></head>
<body>
<nav><a href="/">Home</a><a class="btn" href="/book">Book now</a></nav>
<h1>Get in <em>touch</em></h1>
<p>Check-ups from $80. Whitening £250 &amp; more.</p>
<a class="button primary" href="/book">Book a visit</a>
<a href="/blog">Read our blog</a>
<a href="tel:+15125550100">Call us today</a>
<blockquote>Lovely team.</blockquote>
<div class="testimonials"><p>Great</p></div>
<form action="/send">
  <label for="n">First name *</label><input id="n" name="first_name" required>
  <label>Email <input type="email" name="email" required></label>
  <input type="tel" name="phone" placeholder="Phone">
  <select name="hear" aria-label="How did you hear about us?"><option>Google</option></select>
  <textarea name="message"></textarea>
  <input type="hidden" name="token" value="x">
  <button type="submit">Send enquiry</button>
</form>
<button>Get a quote</button>
<footer><a class="btn" href="/privacy">Privacy</a></footer>
</body></html>`;

describe("page elements", () => {
  it("finds forms with labelled fields, calls to action, prices and quotes", () => {
    const e = extractPageElements(HTML, "https://brightsmile.example/contact");
    expect(e.title).toBe("Bright Smile | Contact");
    expect(e.h1).toBe("Get in touch");
    expect(e.forms).toEqual([
      {
        submit: "Send enquiry",
        fields: [
          { name: "first_name", label: "First name", type: "text", required: true },
          { name: "email", label: "Email", type: "email", required: true },
          { name: "phone", label: "Phone", type: "tel", required: false },
          { name: "hear", label: "How did you hear about us?", type: "select", required: false },
          { name: "message", label: "", type: "textarea", required: false },
        ],
      },
    ]);
    // Navigation and footer links don't count; "Read our blog" isn't an action.
    expect(e.actions).toEqual([{ text: "Book a visit", href: "/book" }, { text: "Call us today", href: "tel:+15125550100" }, { text: "Get a quote", href: null }]);
    expect(e.prices).toEqual(["from $80", "£250"]);
    expect(e.quotes).toBe(2);
  });

  it("reads a page through the guarded fetch and says why it couldn't", async () => {
    const ok = await readPageElements("https://brightsmile.example/contact", { fetch: (async () => new Response(HTML, { headers: { "content-type": "text/html" } })) as typeof fetch });
    expect(ok.ok).toBe(true);
    expect(ok.forms).toHaveLength(1);
    const missing = await readPageElements("https://brightsmile.example/gone", { fetch: (async () => new Response("no", { status: 404 })) as typeof fetch });
    expect(missing).toMatchObject({ ok: false, problem: "it answered with error 404" });
    expect((await readPageElements("http://127.0.0.1/admin")).ok).toBe(false);
  });
});
