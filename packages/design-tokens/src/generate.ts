// Turns tokens.json into the files the app reads (run by build.ts, checked by tokens.test.ts):
// - generated/tokens.css: the CSS variables, the dark theme, Tailwind's dark variant and @theme (globals.css imports it);
// - generated/tokens.ts: the same values for TypeScript;
// - apps/mac/src-tauri/src/desktop/tokens.rs: the few values the Mac app draws natively.
// Plain TypeScript that Node runs as is (no enums, no namespaces).

export type TextStep = { size: string; "line-height": string; "font-weight"?: string; "letter-spacing"?: string };
export type Tokens = {
  brand: { green: string };
  color: { light: Record<string, string>; dark: Record<string, string> };
  shadow: { light: Record<string, string>; dark: Record<string, string> };
  layout: { "page-gutter": string; "page-gutter-768": string };
  motion: Record<string, string>;
  radius: Record<string, string>;
  font: { sans: string; mono: string; display: string };
  text: Record<string, TextStep>;
  spacing: Record<string, string>;
  container: Record<string, string>;
  ease: Record<string, string>;
  control: { heights: number[] };
  mac: { "window-buttons": { x: number; y: number; height: number }; "quick-add": { width: number; "min-height": number; "max-height": number } };
};

const HEADER = "Generated from packages/design-tokens/src/tokens.json by `pnpm --filter @climbos/design-tokens build`. Don't edit by hand.";

/** A group without its "$comment" and other "$" keys. */
export function entries<T>(group: Record<string, T>): [string, T][] {
  return Object.entries(group).filter(([k]) => !k.startsWith("$"));
}

const decls = (group: Record<string, string>, indent: string) => entries(group).map(([k, v]) => `${indent}--${k}: ${v};`);

/** The CSS: the light values on :root, the dark ones twice (system dark unless light was picked, and a picked dark). */
export function css(t: Tokens): string {
  const dark = [...decls(t.color.dark, ""), ...decls(t.shadow.dark, "")];
  const darkBlock = (indent: string) => [...dark.map((d) => indent + d), `${indent}color-scheme: dark;`];
  const theme: string[] = [];
  for (const [k] of entries(t.color.light)) theme.push(`  --color-${k}: var(--${k});`);
  for (const [k] of entries(t.shadow.light)) theme.push(k === "scrim" ? `  --color-scrim: var(--scrim);` : `  --${k}: var(--${k});`);
  for (const [k, v] of entries(t.radius)) theme.push(`  --radius-${k}: ${v};`);
  theme.push(`  --font-sans: ${t.font.sans};`, `  --font-mono: ${t.font.mono};`, `  --font-display: ${t.font.display};`);
  for (const [k, s] of entries(t.text)) {
    theme.push(`  --text-${k}: ${s.size};`, `  --text-${k}--line-height: ${s["line-height"]};`);
    if (s["font-weight"]) theme.push(`  --text-${k}--font-weight: ${s["font-weight"]};`);
    if (s["letter-spacing"]) theme.push(`  --text-${k}--letter-spacing: ${s["letter-spacing"]};`);
  }
  for (const [k, v] of entries(t.spacing)) theme.push(`  --spacing-${k}: ${v};`);
  for (const [k, v] of entries(t.container)) theme.push(`  --container-${k}: ${v};`);
  for (const [k, v] of entries(t.ease)) theme.push(`  --ease-${k}: ${v};`);
  return [
    `/* ${HEADER} */`,
    "",
    ":root {",
    ...decls(t.color.light, "  "),
    ...decls(t.shadow.light, "  "),
    `  --page-gutter: ${t.layout["page-gutter"]};`,
    ...decls(t.motion, "  "),
    "}",
    "@media (min-width: 768px) {",
    `  :root { --page-gutter: ${t.layout["page-gutter-768"]}; }`,
    "}",
    "",
    "/* Dark: follows the system unless someone picked a theme (data-theme on <html>, set before paint). The values appear",
    "   twice because a media query and a selector can't share one rule. */",
    "@media (prefers-color-scheme: dark) {",
    '  :root:not([data-theme="light"]) {',
    ...darkBlock("    "),
    "  }",
    "}",
    ':root[data-theme="dark"] {',
    ...darkBlock("  "),
    "}",
    "",
    "/* A part of a page that keeps one look whatever the theme: the public site is always dark, and the light product",
    "   cards on it are always light. */",
    ".theme-dark {",
    ...darkBlock("  "),
    "}",
    ".theme-light {",
    ...decls(t.color.light, "  "),
    ...decls(t.shadow.light, "  "),
    "  color-scheme: light;",
    "}",
    "",
    "/* Tailwind's dark: variant follows the same rule, and .theme-dark, but never inside .theme-light (the logo swaps with it). */",
    "@custom-variant dark {",
    "  @media (prefers-color-scheme: dark) {",
    '    &:where(:root:not([data-theme="light"]) *):not(:where(.theme-light *)) {',
    "      @slot;",
    "    }",
    "  }",
    '  &:where(:root[data-theme="dark"] *):not(:where(.theme-light *)) {',
    "    @slot;",
    "  }",
    "  &:where(.theme-dark *):not(:where(.theme-light *)) {",
    "    @slot;",
    "  }",
    "}",
    "",
    "@theme inline {",
    ...theme,
    "}",
    "",
  ].join("\n");
}

/** The TypeScript module: every value, typed as it is. */
export function ts(t: Tokens): string {
  const clean = (o: unknown): unknown => {
    if (Array.isArray(o)) return o;
    if (o && typeof o === "object") return Object.fromEntries(entries(o as Record<string, unknown>).map(([k, v]) => [k, clean(v)]));
    return o;
  };
  const body = JSON.stringify(clean(t), null, 2);
  return [
    `// ${HEADER}`,
    "",
    `export const tokens = ${body} as const;`,
    "",
    "export type Tokens = typeof tokens;",
    "",
    "/** A CSS variable by its token name (\"shell\" → \"var(--shell)\"). */",
    "export const cssVar = (name: string): string => `var(--${name})`;",
    "",
  ].join("\n");
}

const rust = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** Where each file goes, relative to the repository root. */
export const OUTPUTS = {
  css: "packages/design-tokens/generated/tokens.css",
  ts: "packages/design-tokens/generated/tokens.ts",
} as const;

export function render(t: Tokens): Record<keyof typeof OUTPUTS, string> {
  return { css: css(t), ts: ts(t) };
}
