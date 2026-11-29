// Technology detection rules for common small-business website tools.
//
// Written for Climbos (AGPL-3.0-or-later); no rule data was copied from
// webappanalyzer or Wappalyzer. Each rule matches on public markers only:
// script URLs, HTML snippets, meta tags, response headers and cookie names.
// A larger rule set (webappanalyzer, GPL-3.0) can be loaded later in its own
// file and listed in NOTICE.

export type TechRule = {
  name: string;
  category: string;
  /** Matched against each <script src> URL. */
  scripts?: RegExp[];
  /** Matched against the raw HTML. */
  html?: RegExp[];
  /** Matched against <meta name|property="..." content="...">; keys are lowercase. */
  meta?: Record<string, RegExp>;
  /** Matched against response headers; keys are lowercase. */
  headers?: Record<string, RegExp>;
  /** Matched against cookie names in Set-Cookie. */
  cookies?: RegExp[];
  /** Other technologies this one implies. */
  implies?: string[];
};

export const TECH_RULES: TechRule[] = [
  // Website builders and CMS
  {
    name: "WordPress",
    category: "CMS",
    meta: { generator: /^wordpress/i },
    html: [/\/wp-content\//i, /\/wp-includes\//i, /<link[^>]+rel=["']https:\/\/api\.w\.org\//i],
    headers: { link: /rel="https:\/\/api\.w\.org\/"/i },
  },
  {
    name: "WooCommerce",
    category: "Ecommerce",
    html: [/\/wp-content\/plugins\/woocommerce\//i, /class=["'][^"']*\bwoocommerce\b/i],
    meta: { generator: /woocommerce/i },
    implies: ["WordPress"],
  },
  {
    name: "Shopify",
    category: "Ecommerce",
    scripts: [/cdn\.shopify\.com/i],
    html: [/Shopify\.theme\b/, /cdn\.shopify\.com/i, /myshopify\.com/i],
    headers: { "x-shopid": /./, "x-shopify-stage": /./, "powered-by": /shopify/i },
    cookies: [/^_shopify_/],
  },
  {
    name: "Wix",
    category: "Website builder",
    meta: { generator: /wix\.com/i },
    html: [/static\.wixstatic\.com/i, /static\.parastorage\.com/i],
    headers: { "x-wix-request-id": /./ },
  },
  {
    name: "Squarespace",
    category: "Website builder",
    html: [/static1?\.squarespace\.com/i, /Static\.SQUARESPACE_CONTEXT/],
    meta: { generator: /squarespace/i },
    headers: { server: /squarespace/i },
  },
  {
    name: "Webflow",
    category: "Website builder",
    meta: { generator: /webflow/i },
    html: [/<html[^>]+data-wf-(?:site|page)=/i, /assets(?:-global)?\.website-files\.com/i],
  },
  {
    name: "Magento",
    category: "Ecommerce",
    html: [/Mage\.Cookies/, /\/static\/version\d+\/frontend\//i, /data-mage-init=/i],
    cookies: [/^mage-/i],
    headers: { "x-magento-tags": /./, "x-magento-cache-debug": /./ },
  },
  {
    name: "BigCommerce",
    category: "Ecommerce",
    scripts: [/cdn\d*\.bigcommerce\.com/i],
    html: [/cdn\d*\.bigcommerce\.com/i, /bigcommerce\.com\/s-/i],
    headers: { "x-bc-storefront": /./ },
  },
  { name: "Joomla", category: "CMS", meta: { generator: /joomla/i }, html: [/\/media\/jui\/js\//i] },
  { name: "Drupal", category: "CMS", meta: { generator: /drupal/i }, headers: { "x-generator": /drupal/i, "x-drupal-cache": /./ }, html: [/\/sites\/default\/files\//i] },
  { name: "GoDaddy Website Builder", category: "Website builder", meta: { generator: /go daddy|godaddy/i }, html: [/img1\.wsimg\.com/i] },
  { name: "Weebly", category: "Website builder", html: [/editmysite\.com/i], meta: { generator: /weebly/i } },
  { name: "Ghost", category: "CMS", meta: { generator: /^ghost/i } },
  { name: "Framer", category: "Website builder", html: [/framerusercontent\.com/i], meta: { generator: /framer/i } },
  { name: "Elementor", category: "Page builder", html: [/\/wp-content\/plugins\/elementor\//i, /class=["'][^"']*\belementor-/i], implies: ["WordPress"] },
  { name: "Next.js", category: "JavaScript framework", html: [/<script[^>]+id=["']__NEXT_DATA__["']/i, /\/_next\/static\//i], headers: { "x-powered-by": /next\.js/i } },

  // Analytics and tags
  {
    name: "Google Analytics",
    category: "Analytics",
    scripts: [/google-analytics\.com\/(?:ga|analytics)\.js/i, /googletagmanager\.com\/gtag\/js\?id=(?:UA|G)-/i],
    html: [/\bgtag\(\s*['"]config['"]\s*,\s*['"](?:G|UA)-/i, /google-analytics\.com\/analytics\.js/i],
  },
  {
    name: "Google Tag Manager",
    category: "Tag manager",
    scripts: [/googletagmanager\.com\/gtm\.js/i],
    html: [/googletagmanager\.com\/(?:gtm\.js|ns\.html)\?id=GTM-/i],
  },
  { name: "Google Ads", category: "Advertising", scripts: [/googleadservices\.com/i, /googletagmanager\.com\/gtag\/js\?id=AW-/i], html: [/\bgtag\(\s*['"]config['"]\s*,\s*['"]AW-/i] },
  { name: "Meta Pixel", category: "Advertising", scripts: [/connect\.facebook\.net\/[^"']*\/fbevents\.js/i], html: [/connect\.facebook\.net\/[^"']*\/fbevents\.js/i, /\bfbq\(\s*['"]init['"]/] },
  { name: "LinkedIn Insight Tag", category: "Advertising", scripts: [/snap\.licdn\.com\/li\.lms-analytics/i], html: [/_linkedin_partner_id/] },
  { name: "TikTok Pixel", category: "Advertising", html: [/analytics\.tiktok\.com\/i18n\/pixel/i] },
  { name: "Hotjar", category: "Analytics", scripts: [/static\.hotjar\.com/i], html: [/static\.hotjar\.com/i, /\bhjSiteSettings\b|_hjSettings/] },
  { name: "Microsoft Clarity", category: "Analytics", html: [/clarity\.ms\/tag\//i] },
  { name: "Plausible", category: "Analytics", scripts: [/plausible\.io\/js\//i] },

  // Marketing, CRM and email
  { name: "HubSpot", category: "Marketing automation", scripts: [/js\.hs-scripts\.com/i, /js\.hsforms\.net/i, /js\.hs-analytics\.net/i], html: [/js\.hs-scripts\.com/i, /hbspt\.forms\.create/], cookies: [/^hubspotutk$/, /^__hstc$/] },
  { name: "Mailchimp", category: "Email marketing", scripts: [/chimpstatic\.com/i, /list-manage\.com/i], html: [/list-manage\.com\/subscribe/i, /mc\.us\d+\.list-manage\.com/i, /chimpstatic\.com/i] },
  { name: "Klaviyo", category: "Email marketing", scripts: [/static\.klaviyo\.com/i, /klaviyo\.com\/onsite/i], html: [/static\.klaviyo\.com/i, /_learnq/] },
  { name: "ActiveCampaign", category: "Email marketing", html: [/trackcmp\.net/i, /activehosted\.com/i] },
  { name: "Brevo", category: "Email marketing", html: [/sibforms\.com/i, /sendinblue\.com/i, /brevo\.com\/js/i] },
  { name: "Salesforce", category: "CRM", html: [/webto\.salesforce\.com/i, /force\.com\/servlet\/servlet\.WebToLead/i] },

  // Support and chat
  { name: "Intercom", category: "Live chat", scripts: [/widget\.intercom\.io/i, /js\.intercomcdn\.com/i], html: [/widget\.intercom\.io/i, /window\.intercomSettings/] },
  { name: "Zendesk", category: "Helpdesk", scripts: [/static\.zdassets\.com/i], html: [/static\.zdassets\.com/i, /\.zendesk\.com/i] },
  { name: "Tidio", category: "Live chat", scripts: [/code\.tidio\.co/i] },
  { name: "Drift", category: "Live chat", scripts: [/js\.driftt\.com/i] },
  { name: "Crisp", category: "Live chat", html: [/client\.crisp\.chat/i] },
  { name: "LiveChat", category: "Live chat", html: [/cdn\.livechatinc\.com/i] },
  { name: "Tawk.to", category: "Live chat", html: [/embed\.tawk\.to/i] },

  // Booking and payments
  { name: "Calendly", category: "Scheduling", scripts: [/assets\.calendly\.com/i], html: [/calendly\.com\/[a-z0-9_-]+/i] },
  { name: "Acuity Scheduling", category: "Scheduling", html: [/acuityscheduling\.com/i, /as\.me\//i] },
  { name: "Fresha", category: "Scheduling", html: [/fresha\.com\//i] },
  { name: "OpenTable", category: "Reservations", html: [/opentable\.(?:com|co\.uk)\/widget/i, /opentable\.(?:com|co\.uk)\/r\//i] },
  { name: "Stripe", category: "Payments", scripts: [/js\.stripe\.com/i], html: [/js\.stripe\.com/i, /buy\.stripe\.com/i, /checkout\.stripe\.com/i] },
  { name: "PayPal", category: "Payments", scripts: [/paypal\.com\/sdk\/js/i, /paypalobjects\.com/i], html: [/paypal\.com\/sdk\/js/i, /paypalobjects\.com/i, /paypal\.com\/cgi-bin\/webscr/i] },
  { name: "Square", category: "Payments", html: [/squareup\.com/i, /square\.site/i, /web\.squarecdn\.com/i] },

  // Hosting, CDN and infrastructure
  { name: "Cloudflare", category: "CDN", headers: { server: /cloudflare/i, "cf-ray": /./ }, cookies: [/^__cf_bm$/, /^__cflb$/], html: [/cdnjs\.cloudflare\.com/i, /\/cdn-cgi\//i] },
  { name: "Vercel", category: "Hosting", headers: { server: /vercel/i, "x-vercel-id": /./ } },
  { name: "Netlify", category: "Hosting", headers: { server: /netlify/i, "x-nf-request-id": /./ } },
  { name: "Amazon CloudFront", category: "CDN", headers: { "x-amz-cf-id": /./, via: /cloudfront/i } },
  { name: "Nginx", category: "Web server", headers: { server: /nginx/i } },
  { name: "Apache", category: "Web server", headers: { server: /^apache/i } },
  { name: "PHP", category: "Programming language", headers: { "x-powered-by": /php/i } },

  // Reviews, consent and fonts
  { name: "Trustpilot", category: "Reviews", scripts: [/widget\.trustpilot\.com/i], html: [/widget\.trustpilot\.com/i] },
  { name: "Cookiebot", category: "Cookie consent", scripts: [/consent\.cookiebot\.com/i] },
  { name: "OneTrust", category: "Cookie consent", html: [/cdn\.cookielaw\.org/i, /optanon/i] },
  { name: "Google Fonts", category: "Fonts", html: [/fonts\.googleapis\.com/i] },
  { name: "reCAPTCHA", category: "Security", html: [/google\.com\/recaptcha\//i, /recaptcha\/api\.js/i] },
  { name: "jQuery", category: "JavaScript library", scripts: [/jquery(?:[.-]\d[\d.]*)?(?:\.min)?\.js/i] },
];
