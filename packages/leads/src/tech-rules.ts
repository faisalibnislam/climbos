// Technology detection rules for common small-business website tools.
//
// Written for climbOS (AGPL-3.0-or-later); no rule data was copied from
// webappanalyzer or Wappalyzer. Each rule matches on public markers only:
// script URLs, HTML snippets, meta tags, response headers and cookie names.
// The webappanalyzer rules (GPL-3.0) load beside these from their own data
// file (fingerprints.ts, tools.ts; listed in NOTICE); these win on conflicts.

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
  /** The company behind it, when that isn't the product's own name (Marketo: Adobe). */
  vendor?: string;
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

  // Step 2 (docs/intelligence-plan.md, A3): more of the stack, each from a vendor-specific script host,
  // header or cookie that only that product serves (no generic words), so a match is evidence.
  // Cookie consent
  { name: "Usercentrics", category: "Cookie consent", scripts: [/(?:app|web\.cmp)\.usercentrics\.eu/i] },
  { name: "CookieYes", category: "Cookie consent", scripts: [/cdn-cookieyes\.com/i] },
  { name: "Termly", category: "Cookie consent", scripts: [/app\.termly\.io\/(?:embed|resource-blocker)/i] },
  { name: "Osano", category: "Cookie consent", scripts: [/cmp\.osano\.com/i] },
  { name: "iubenda", category: "Cookie consent", scripts: [/cdn\.iubenda\.com/i, /iubenda\.com\/cs\//i] },
  { name: "Didomi", category: "Cookie consent", html: [/sdk\.privacy-center\.org/i] },
  { name: "TrustArc", category: "Cookie consent", scripts: [/consent\.trustarc\.com/i] },
  { name: "Quantcast Choice", category: "Cookie consent", html: [/cmp\.quantcast\.com/i], vendor: "Quantcast" },
  { name: "CookieScript", category: "Cookie consent", scripts: [/cdn\.cookie-script\.com/i] },
  { name: "Complianz", category: "Cookie consent", html: [/\/wp-content\/plugins\/complianz-gdpr\//i], implies: ["WordPress"] },
  // Analytics and product analytics
  { name: "Segment", category: "Analytics", html: [/cdn\.segment\.com\/analytics\.js/i], vendor: "Twilio" },
  { name: "Mixpanel", category: "Analytics", html: [/cdn\.mxpnl\.com/i, /mixpanel-2-latest(?:\.min)?\.js/i] },
  { name: "Amplitude", category: "Analytics", html: [/cdn\.amplitude\.com/i] },
  { name: "Heap", category: "Analytics", html: [/cdn\.heapanalytics\.com/i] },
  { name: "PostHog", category: "Analytics", html: [/(?:us|eu|app)(?:-assets)?\.i\.posthog\.com/i, /app\.posthog\.com\/static\/array\.js/i] },
  { name: "Matomo", category: "Analytics", html: [/\/matomo\.js["'?]/i, /\/piwik\.js["'?]/i, /\bmatomo\.cloud\b/i] },
  { name: "Fathom", category: "Analytics", scripts: [/cdn\.usefathom\.com/i] },
  { name: "FullStory", category: "Analytics", html: [/edge\.fullstory\.com\/s\/fs\.js/i, /fullstory\.com\/s\/fs\.js/i] },
  { name: "Pendo", category: "Analytics", html: [/cdn\.pendo\.io\/agent/i] },
  { name: "Simple Analytics", category: "Analytics", scripts: [/scripts\.simpleanalyticscdn\.com/i] },
  { name: "Tealium", category: "Tag manager", html: [/tags\.tiqcdn\.com/i] },
  // Marketing automation and email
  { name: "Marketo", category: "Marketing automation", html: [/munchkin\.marketo\.net/i, /\/js\/forms2\/js\/forms2(?:\.min)?\.js/i], vendor: "Adobe" },
  { name: "Pardot", category: "Marketing automation", html: [/pi\.pardot\.com/i, /go\.pardot\.com/i], vendor: "Salesforce" },
  { name: "Customer.io", category: "Marketing automation", html: [/assets\.customer\.io\/assets\/track/i] },
  { name: "Braze", category: "Marketing automation", html: [/js\.appboycdn\.com/i] },
  { name: "Kit", category: "Email marketing", html: [/f\.convertkit\.com/i] },
  { name: "Omnisend", category: "Email marketing", html: [/omnisnippet1\.com/i, /omnisrc\.com/i] },
  { name: "Drip", category: "Email marketing", html: [/tag\.getdrip\.com/i] },
  // CRM and sales
  { name: "Pipedrive", category: "CRM", html: [/webforms\.pipedrive\.com/i, /leadbooster-chat\.pipedrive\.com/i] },
  { name: "Zoho CRM", category: "CRM", html: [/crm\.zoho\.(?:com|eu|in)\/crm\/WebToLeadForm/i], vendor: "Zoho" },
  { name: "Chili Piper", category: "Scheduling", scripts: [/js\.chilipiper\.com/i] },
  { name: "Clearbit", category: "Sales intelligence", html: [/tag\.clearbitscripts\.com/i], vendor: "HubSpot" },
  { name: "6sense", category: "Sales intelligence", html: [/j\.6sc\.co\//i] },
  { name: "Demandbase", category: "Sales intelligence", html: [/tag\.demandbase\.com/i] },
  { name: "ZoomInfo", category: "Sales intelligence", html: [/ws\.zoominfo\.com\/pixel/i, /js\.zi-scripts\.com/i] },
  { name: "Leadfeeder", category: "Sales intelligence", html: [/sc\.lfeeder\.com/i], vendor: "Dealfront" },
  // Support and chat
  { name: "Freshdesk", category: "Helpdesk", html: [/widget\.freshworks\.com\/widgets\//i], vendor: "Freshworks" },
  { name: "Freshchat", category: "Live chat", html: [/wchat\.freshchat\.com/i], vendor: "Freshworks" },
  { name: "Help Scout", category: "Helpdesk", html: [/beacon-v2\.helpscout\.net/i] },
  { name: "Gorgias", category: "Helpdesk", html: [/config\.gorgias\.chat/i] },
  { name: "Front", category: "Helpdesk", html: [/chat-assets\.frontapp\.com/i] },
  { name: "Olark", category: "Live chat", html: [/static\.olark\.com/i] },
  { name: "Smartsupp", category: "Live chat", html: [/www\.smartsuppchat\.com\/loader/i] },
  // Payments and billing
  { name: "Adyen", category: "Payments", html: [/checkoutshopper-(?:live|test)\.adyen\.com/i] },
  { name: "Braintree", category: "Payments", html: [/js\.braintreegateway\.com/i], vendor: "PayPal" },
  { name: "Klarna", category: "Payments", html: [/x\.klarnacdn\.net/i, /js\.klarna\.com/i] },
  { name: "Afterpay", category: "Payments", html: [/js\.afterpay\.com/i, /static\.afterpay\.com/i], vendor: "Block" },
  { name: "Paddle", category: "Payments", html: [/cdn\.paddle\.com\/paddle\//i] },
  { name: "Chargebee", category: "Payments", html: [/js\.chargebee\.com/i] },
  { name: "Recurly", category: "Payments", html: [/js\.recurly\.com/i] },
  { name: "Lemon Squeezy", category: "Payments", html: [/app\.lemonsqueezy\.com\/js\/lemon\.js/i], vendor: "Stripe" },
  // E-commerce
  { name: "PrestaShop", category: "Ecommerce", meta: { generator: /prestashop/i } },
  { name: "Salesforce Commerce Cloud", category: "Ecommerce", html: [/\/on\/demandware\.static\//i], vendor: "Salesforce" },
  { name: "Ecwid", category: "Ecommerce", html: [/app\.ecwid\.com\/script\.js/i], vendor: "Lightspeed" },
  // Content management
  { name: "Contentful", category: "CMS", html: [/images\.ctfassets\.net/i] },
  { name: "Sanity", category: "CMS", html: [/cdn\.sanity\.io\/images\//i] },
  { name: "Storyblok", category: "CMS", html: [/a\.storyblok\.com\//i] },
  { name: "Prismic", category: "CMS", html: [/images\.prismic\.io\//i] },
  { name: "HubSpot CMS", category: "CMS", headers: { "x-hs-hub-id": /./ }, meta: { generator: /^hubspot/i }, vendor: "HubSpot" },
  { name: "Craft CMS", category: "CMS", headers: { "x-powered-by": /craft cms/i } },
  { name: "Duda", category: "Website builder", html: [/irp\.cdn-website\.com/i] },
  { name: "Adobe Experience Manager", category: "CMS", html: [/\/etc\.clientlibs\//i], vendor: "Adobe" },
  // Frameworks and servers
  { name: "Nuxt", category: "JavaScript framework", html: [/\/_nuxt\//i, /window\.__NUXT__/] },
  { name: "Gatsby", category: "JavaScript framework", meta: { generator: /^gatsby/i }, html: [/id=["']___gatsby["']/i] },
  { name: "Astro", category: "JavaScript framework", meta: { generator: /^astro/i } },
  { name: "Express", category: "Web framework", headers: { "x-powered-by": /^express$/i } },
  { name: "ASP.NET", category: "Web framework", headers: { "x-powered-by": /asp\.net/i, "x-aspnet-version": /./ }, vendor: "Microsoft" },
  { name: "Laravel", category: "Web framework", cookies: [/^laravel_session$/] },
  // Hosting, CDN and security
  { name: "Fastly", category: "CDN", headers: { "x-fastly-request-id": /./, "fastly-debug-digest": /./ } },
  { name: "Akamai", category: "CDN", headers: { "x-akamai-transformed": /./, "akamai-grn": /./ } },
  { name: "Microsoft Azure", category: "Hosting", headers: { "x-azure-ref": /./ }, vendor: "Microsoft" },
  { name: "GitHub Pages", category: "Hosting", headers: { server: /^github\.com$/i }, vendor: "GitHub" },
  { name: "Heroku", category: "Hosting", headers: { via: /\bvegur\b/i }, vendor: "Salesforce" },
  { name: "Fly.io", category: "Hosting", headers: { server: /^fly\//i } },
  { name: "Render", category: "Hosting", headers: { "x-render-origin-server": /./ } },
  { name: "WP Engine", category: "Hosting", headers: { "x-powered-by": /wp engine/i } },
  { name: "Kinsta", category: "Hosting", headers: { "x-kinsta-cache": /./ } },
  { name: "Pantheon", category: "Hosting", headers: { "x-pantheon-styx-hostname": /./ } },
  { name: "Cloudflare Turnstile", category: "Security", html: [/challenges\.cloudflare\.com\/turnstile/i], vendor: "Cloudflare" },
  { name: "hCaptcha", category: "Security", html: [/(?:js\.)?hcaptcha\.com\/1\/api\.js/i], vendor: "Intuition Machines" },
  { name: "Sucuri", category: "Security", headers: { "x-sucuri-id": /./ }, vendor: "GoDaddy" },
  { name: "Imperva", category: "Security", headers: { "x-iinfo": /./ }, cookies: [/^incap_ses_/, /^visid_incap_/] },
  // Testing, forms, video, reviews, search, recruiting, accessibility
  { name: "Optimizely", category: "A/B testing", scripts: [/cdn\.optimizely\.com/i] },
  { name: "VWO", category: "A/B testing", html: [/dev\.visualwebsiteoptimizer\.com/i], vendor: "Wingify" },
  { name: "AB Tasty", category: "A/B testing", scripts: [/try\.abtasty\.com/i] },
  { name: "Typeform", category: "Forms", html: [/embed\.typeform\.com/i] },
  { name: "Jotform", category: "Forms", html: [/form\.jotform\.com/i] },
  { name: "Gravity Forms", category: "Forms", html: [/\/wp-content\/plugins\/gravityforms\//i], implies: ["WordPress"] },
  { name: "Wistia", category: "Video", html: [/fast\.wistia\.(?:com|net)/i] },
  { name: "Vimeo", category: "Video", html: [/player\.vimeo\.com\/(?:video|api)/i] },
  { name: "Vidyard", category: "Video", html: [/play\.vidyard\.com/i] },
  { name: "Yotpo", category: "Reviews", html: [/staticw2\.yotpo\.com/i] },
  { name: "Judge.me", category: "Reviews", html: [/cdn\.judge\.me/i] },
  { name: "Reviews.io", category: "Reviews", html: [/widget\.reviews\.io/i] },
  { name: "Algolia", category: "Search", html: [/algolianet\.com/i, /cdn\.jsdelivr\.net\/npm\/algoliasearch/i] },
  { name: "Greenhouse", category: "Recruiting", html: [/boards\.greenhouse\.io\/embed/i, /job-boards\.greenhouse\.io\/embed/i] },
  { name: "Lever", category: "Recruiting", html: [/jobs\.lever\.co\/[a-z0-9-]+/i] },
  { name: "Workable", category: "Recruiting", html: [/apply\.workable\.com\/[a-z0-9-]+/i] },
  { name: "accessiBe", category: "Accessibility", html: [/acsbapp\.com/i] },
  { name: "UserWay", category: "Accessibility", html: [/cdn\.userway\.org/i] },
];

/** The company behind a product, when it is recorded (else the product's own name stands for it). */
export const TECH_VENDOR: Record<string, string> = {
  "Google Analytics": "Google",
  "Google Tag Manager": "Google",
  "Google Ads": "Google",
  "Google Fonts": "Google",
  reCAPTCHA: "Google",
  "Meta Pixel": "Meta",
  "LinkedIn Insight Tag": "LinkedIn (Microsoft)",
  "Microsoft Clarity": "Microsoft",
  "TikTok Pixel": "TikTok",
  "Amazon CloudFront": "Amazon Web Services",
  Square: "Block",
  WooCommerce: "Automattic",
  ...Object.fromEntries(TECH_RULES.filter((r) => r.vendor).map((r) => [r.name, r.vendor!])),
};
