// Versions a page shows reliably, read by climbOS's own rules (they win over
// webappanalyzer's version captures). Each comes with the evidence it rests
// on and how sure the reading is. Nothing is guessed: a technology without
// one of these markers has no version.
//
//   WordPress     <meta name="generator" content="WordPress 6.4.2">; core assets'
//                 ?ver= (block library stylesheet, emoji script) when it agrees
//   WP plugins    WooCommerce, Elementor, Yoast SEO, Slider Revolution and
//                 WPBakery by their own generator tags or comments; plugin
//                 assets' ?ver= under /wp-content/plugins/<slug>/ (unless it is
//                 just the WordPress version)
//   jQuery        the file name (jquery-3.6.0.min.js), CDN paths
//                 (/jquery/3.6.0/, jquery@3.6.0) and WordPress's bundled
//                 /wp-includes/js/jquery/jquery.min.js?ver=3.7.1
//   Bootstrap     CDN paths (bootstrap@5.3.2/dist, /bootstrap/4.6.2/) and the
//                 "Bootstrap v5.3.2" banner in inline CSS
//   PHP           X-Powered-By: PHP/8.1.2
//   Web servers   Server: Apache/2.4.41, nginx/1.18.0, Microsoft-IIS/10.0, openresty/1.21.4.1
//   Magento       major version only: 2 (static/versionNNN/frontend) or 1 (skin/frontend with Mage)
//   Drupal        major version from the generator meta or X-Generator header
//   Joomla        the generator meta, when it names a version
//   React         CDN paths (react@18.2.0/umd, /react/18.2.0/umd/)
//   Next.js       only when exposed: a generator meta or X-Powered-By naming the version
//
// Safe in the browser.

export type VersionReading = { name: string; version: string; evidence: string; confidence: number };

const V = String.raw`(\d+\.\d+(?:\.\d+){0,2})`;

type Parts = { html: string; scripts: string[]; links: string[]; meta: Map<string, string[]>; headers: Record<string, string> };

function partsOf(html: string, headers: Record<string, string>): Parts {
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const links = [...html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const meta = new Map<string, string[]>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = m[0].match(/\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = m[0].match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
    if (key && content !== undefined) meta.set(key, [...(meta.get(key) ?? []), content]);
  }
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v);
  return { html, scripts, links, meta, headers: lower };
}

const decode = (u: string) => u.replace(/&amp;/g, "&").replace(/&#0?38;/g, "&");
const verParam = (u: string) => decode(u).match(/[?&]ver=(\d+\.\d+(?:\.\d+){0,2})(?:&|$)/)?.[1] ?? null;

/** WordPress plugin folders and the names the detectors give the plugins. */
const WP_PLUGINS: Record<string, string> = {
  woocommerce: "WooCommerce",
  elementor: "Elementor",
  "elementor-pro": "Elementor Pro",
  "contact-form-7": "Contact Form 7",
  "wordpress-seo": "Yoast SEO",
  gravityforms: "Gravity Forms",
  "wpforms-lite": "WPForms",
  wpforms: "WPForms",
  revslider: "Slider Revolution",
  jetpack: "Jetpack",
  "complianz-gdpr": "Complianz",
  js_composer: "wpBakery",
};

/** Every version the page shows reliably, one per technology (the surest reading wins). */
export function extractVersions(html: string, headers: Record<string, string> = {}): VersionReading[] {
  const p = partsOf(html.length > 2_000_000 ? html.slice(0, 2_000_000) : html, headers);
  const out = new Map<string, VersionReading>();
  const add = (name: string, version: string | null | undefined, evidence: string, confidence: number) => {
    if (!version) return;
    const prev = out.get(name.toLowerCase());
    if (!prev || prev.confidence < confidence) out.set(name.toLowerCase(), { name, version, evidence: evidence.slice(0, 200), confidence });
  };
  const generators = p.meta.get("generator") ?? [];

  // WordPress
  let wp: string | null = null;
  for (const g of generators) {
    const m = g.match(new RegExp(`^WordPress ${V}`, "i"));
    if (m) {
      wp = m[1]!;
      add("WordPress", wp, `meta generator="${g}"`, 0.95);
    }
  }
  const core = [...p.links, ...p.scripts].find((u) => /\/wp-includes\/(?:css\/dist\/block-library\/style(?:\.min)?\.css|js\/wp-emoji-release\.min\.js)/i.test(u) && verParam(u));
  if (core && !wp) add("WordPress", verParam(core), `asset ${core}`, 0.8);
  const wpVersion = wp ?? (core ? verParam(core) : null);

  // WordPress plugins: their own tags first.
  for (const g of generators) {
    const woo = g.match(new RegExp(`^WooCommerce ${V}`, "i"));
    if (woo) add("WooCommerce", woo[1], `meta generator="${g}"`, 0.95);
    const el = g.match(new RegExp(`^Elementor ${V}`, "i"));
    if (el) add("Elementor", el[1], `meta generator="${g}"`, 0.95);
    const rev = g.match(new RegExp(`Slider Revolution ${V}`, "i"));
    if (rev) add("Slider Revolution", rev[1], `meta generator="${g}"`, 0.9);
  }
  const yoast = p.html.match(new RegExp(`optimized with the Yoast SEO(?: Premium)? plugin v${V}`, "i"));
  if (yoast) add("Yoast SEO", yoast[1], yoast[0], 0.9);
  for (const u of [...p.links, ...p.scripts]) {
    const m = u.match(/\/wp-content\/plugins\/([a-z0-9_-]+)\//i);
    const plugin = m ? WP_PLUGINS[m[1]!.toLowerCase()] : undefined;
    const ver = plugin ? verParam(u) : null;
    // A plugin asset carrying the WordPress version says nothing about the plugin.
    if (plugin && ver && ver !== wpVersion) add(plugin, ver, `asset ${u}`, 0.7);
  }

  // jQuery
  for (const u of p.scripts) {
    const d = decode(u);
    if (/jquery[-.]?(?:migrate|ui|mobile|cookie|validate|form|easing)/i.test(d)) continue;
    const file = d.match(new RegExp(`/jquery-${V}(?:\\.slim)?(?:\\.min)?\\.js`, "i"));
    const cdn = d.match(new RegExp(`/(?:ajax/libs/)?jquery/${V}/jquery(?:\\.slim)?(?:\\.min)?\\.js`, "i")) ?? d.match(new RegExp(`/jquery@${V}/`, "i"));
    const wpJq = /\/wp-includes\/js\/jquery\/jquery(?:\.min)?\.js/i.test(d) ? verParam(d) : null;
    if (file) add("jQuery", file[1], `script ${u}`, 0.9);
    else if (cdn) add("jQuery", cdn[1], `script ${u}`, 0.9);
    else if (wpJq) add("jQuery", wpJq, `script ${u}`, 0.85);
  }

  // Bootstrap
  for (const u of [...p.links, ...p.scripts]) {
    const d = decode(u);
    const m = d.match(new RegExp(`/bootstrap@${V}/dist/`, "i")) ?? d.match(new RegExp(`/(?:twitter-)?bootstrap/${V}/(?:css|js)/bootstrap`, "i"));
    if (m) add("Bootstrap", m[1], `asset ${u}`, 0.9);
  }
  const banner = p.html.match(new RegExp(`Bootstrap v${V} \\(https?://getbootstrap\\.com`, "i"));
  if (banner) add("Bootstrap", banner[1], banner[0], 0.85);

  // PHP and the web server
  const powered = p.headers["x-powered-by"] ?? "";
  const php = powered.match(new RegExp(`PHP/${V}`, "i"));
  if (php) add("PHP", php[1], `header x-powered-by: ${powered}`, 0.95);
  const server = p.headers.server ?? "";
  const servers: [RegExp, string][] = [
    [new RegExp(`^Apache/${V}`, "i"), "Apache"],
    [new RegExp(`^nginx/${V}`, "i"), "Nginx"],
    [new RegExp(`^Microsoft-IIS/${V}`, "i"), "IIS"],
    [new RegExp(`^openresty/${V}`, "i"), "OpenResty"],
  ];
  for (const [re, name] of servers) {
    const m = server.match(re);
    if (m) add(name, m[1], `header server: ${server}`, 0.95);
  }
  const serverPhp = server.match(new RegExp(`PHP/${V}`, "i"));
  if (serverPhp) add("PHP", serverPhp[1], `header server: ${server}`, 0.9);

  // Magento: the major version, from markers only one of them has.
  if (/\/static\/(?:version\d+\/)?frontend\/[^"'\s]+\/[a-z]{2}_[A-Z]{2}\//.test(p.html) || /data-mage-init=/i.test(p.html)) add("Magento", "2", "Magento 2 static files (static/…/frontend/…)", 0.8);
  else if (/\/skin\/frontend\//i.test(p.html) && /\bMage\.Cookies\b|\/js\/mage\//.test(p.html)) add("Magento", "1", "Magento 1 skin and Mage scripts (skin/frontend/, Mage.Cookies)", 0.8);

  // Drupal and Joomla
  for (const g of [...generators, p.headers["x-generator"] ?? ""]) {
    const dr = g.match(/^Drupal (\d{1,2})(?:\s|$|\()/i);
    if (dr) add("Drupal", dr[1], g === p.headers["x-generator"] ? `header x-generator: ${g}` : `meta generator="${g}"`, 0.9);
    const jo = g.match(new RegExp(`^Joomla!? ${V}`, "i"));
    if (jo) add("Joomla", jo[1], `meta generator="${g}"`, 0.9);
  }

  // React and Next.js, only when exposed.
  for (const u of p.scripts) {
    const d = decode(u);
    const m = d.match(new RegExp(`/react@${V}/umd/react`, "i")) ?? d.match(new RegExp(`/react/${V}/umd/react`, "i"));
    if (m) add("React", m[1], `script ${u}`, 0.9);
  }
  for (const g of generators) {
    const n = g.match(new RegExp(`^Next\\.js ${V}`, "i"));
    if (n) add("Next.js", n[1], `meta generator="${g}"`, 0.9);
  }
  const nextHeader = powered.match(new RegExp(`Next\\.js ${V}`, "i"));
  if (nextHeader) add("Next.js", nextHeader[1], `header x-powered-by: ${powered}`, 0.9);

  return [...out.values()];
}
