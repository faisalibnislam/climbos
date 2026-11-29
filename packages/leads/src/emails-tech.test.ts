import { describe, expect, it } from "vitest";
import { detectTech, guessEmails } from "./index";
import { classifyEmail } from "./emails";

describe("guessEmails", () => {
  it("returns common patterns, lowercased with accents and punctuation stripped", () => {
    const guesses = guessEmails({ firstName: "José-María", lastName: "O'Brien Núñez" }, "https://www.Acme.co.uk/");
    expect(guesses[0]).toEqual({ address: "josemaria.obriennunez@acme.co.uk", pattern: "first.last", confidence: "medium" });
    const byPattern = Object.fromEntries(guesses.map((g) => [g.pattern, g.address]));
    expect(byPattern).toMatchObject({
      first: "josemaria@acme.co.uk",
      flast: "jobriennunez@acme.co.uk",
      firstl: "josemariao@acme.co.uk",
      first_last: "josemaria_obriennunez@acme.co.uk",
      "last.first": "obriennunez.josemaria@acme.co.uk",
      "f.last": "j.obriennunez@acme.co.uk",
    });
    expect(guesses.every((g) => g.address === g.address.toLowerCase())).toBe(true);
  });

  it("ranks the company's known pattern first with high confidence", () => {
    const flast = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["jsmith@acme.com", "info@acme.com", "bob@other.com"]);
    // "jsmith" has no common first name prefix -> flast/last tie, so not high
    expect(flast[0]!.pattern).toBe("flast");

    const dotted = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["john.smith@acme.com", "sarah.jones@acme.com"]);
    expect(dotted[0]).toEqual({ address: "jane.doe@acme.com", pattern: "first.last", confidence: "high" });
    expect(dotted.slice(1).every((g) => g.confidence === "low")).toBe(true);

    const first = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["tom@acme.com", "sarah@acme.com"]);
    expect(first[0]).toEqual({ address: "jane@acme.com", pattern: "first", confidence: "high" });

    const fdot = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["t.baker@acme.com"]);
    expect(fdot[0]).toEqual({ address: "j.doe@acme.com", pattern: "f.last", confidence: "high" });

    const lastFirst = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["smith.john@acme.com"]);
    expect(lastFirst[0]!.pattern).toBe("last.first");

    const firstl = guessEmails({ firstName: "Jane", lastName: "Doe" }, "acme.com", ["michaels@acme.com"]);
    expect(firstl[0]).toMatchObject({ pattern: "firstl", confidence: "high" });
  });

  it("puts an already-known address for the person first", () => {
    const g = guessEmails({ firstName: "Priya", lastName: "Shah" }, "brightsmile.co.uk", ["pshah@brightsmile.co.uk"]);
    expect(g[0]).toMatchObject({ address: "pshah@brightsmile.co.uk", confidence: "high" });
  });

  it("returns nothing for unusable input", () => {
    expect(guessEmails({ firstName: "", lastName: "Doe" }, "acme.com")).toEqual([]);
    expect(guessEmails({ firstName: "Jane", lastName: "Doe" }, "localhost")).toEqual([]);
  });

  it("classifies generic and personal addresses", () => {
    for (const e of ["info@a.com", "hello@a.com", "contact@a.com", "sales@a.com", "office@a.com", "admin@a.com", "support@a.com", "enquiries@a.com", "info.london@a.com", "sales-uk@a.com", "bookings@a.com"]) {
      expect(classifyEmail(e), e).toBe("generic");
    }
    for (const e of ["jane.doe@a.com", "jdoe@a.com", "priya@a.com"]) expect(classifyEmail(e), e).toBe("personal");
  });
});

describe("detectTech", () => {
  const names = (html: string, headers?: Record<string, string>) => detectTech(html, headers).map((t) => t.name);

  it("detects a Shopify store with Klaviyo, Hotjar and GTM", () => {
    const html = `<html><head>
      <script src="https://cdn.shopify.com/s/files/1/0000/theme.js"></script>
      <script>Shopify.theme = {"name":"Dawn"};</script>
      <script async src="https://static.klaviyo.com/onsite/js/klaviyo.js?company_id=AbC"></script>
      <script src="https://www.googletagmanager.com/gtm.js?id=GTM-ABCD12"></script>
      <script>(function(h,o,t,j,a,r){h._hjSettings={hjid:1};})(window,document,'https://static.hotjar.com/c/hotjar-','.js?sv=');</script>
      </head><body></body></html>`;
    const found = detectTech(html, { "X-ShopId": "123", "Set-Cookie": "_shopify_y=abc; Path=/, _shopify_s=def; Path=/" });
    expect(found).toEqual(expect.arrayContaining([{ name: "Shopify", category: "Ecommerce" }, { name: "Klaviyo", category: "Email marketing" }]));
    expect(found.map((t) => t.name)).toEqual(expect.arrayContaining(["Google Tag Manager", "Hotjar"]));
    expect(found.map((t) => t.name)).not.toContain("WordPress");
  });

  it("detects Wix, Squarespace and Webflow from meta and markup", () => {
    expect(names('<meta name="generator" content="Wix.com Website Builder"><img src="https://static.wixstatic.com/media/a.jpg">')).toContain("Wix");
    expect(names('<script>Static.SQUARESPACE_CONTEXT = {};</script>')).toContain("Squarespace");
    expect(names('<html data-wf-site="abc" data-wf-page="def"><meta content="Webflow" name="generator">')).toContain("Webflow");
  });

  it("detects support, booking and payment tools", () => {
    const html = `
      <script>window.intercomSettings = { app_id: "x" };</script><script src="https://widget.intercom.io/widget/x"></script>
      <script id="ze-snippet" src="https://static.zdassets.com/ekr/snippet.js?key=x"></script>
      <script src="https://assets.calendly.com/assets/external/widget.js"></script>
      <script src="https://js.stripe.com/v3/"></script>
      <script src="https://www.paypal.com/sdk/js?client-id=x"></script>
      <script src="https://chimpstatic.com/mcjs-connected/js/users/x.js"></script>
      <script src="//js.hs-scripts.com/123.js"></script>`;
    expect(names(html)).toEqual(expect.arrayContaining(["Intercom", "Zendesk", "Calendly", "Stripe", "PayPal", "Mailchimp", "HubSpot"]));
  });

  it("uses headers: Cloudflare, Nginx, PHP; implies WordPress from WooCommerce", () => {
    expect(names("<p>hi</p>", { Server: "cloudflare", "CF-RAY": "1" })).toContain("Cloudflare");
    expect(names("<p>hi</p>", { server: "nginx/1.25", "x-powered-by": "PHP/8.2" })).toEqual(expect.arrayContaining(["Nginx", "PHP"]));
    expect(names('<body class="home woocommerce-page woocommerce">')).toEqual(expect.arrayContaining(["WooCommerce", "WordPress"]));
  });

  it("separates Universal Analytics/GA4 from Google Ads tags", () => {
    expect(names("<script>gtag('config', 'G-XYZ123');</script>")).toEqual(["Google Analytics"]);
    expect(names("<script>gtag('config', 'AW-123456');</script>")).toEqual(["Google Ads"]);
  });

  it("finds nothing on a bare page", () => {
    expect(detectTech("<html><body><h1>Hello</h1></body></html>")).toEqual([]);
  });
});
