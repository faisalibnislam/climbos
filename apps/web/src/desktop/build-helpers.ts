// Source-level helpers for the desktop build's plugins (vite.desktop.config.ts). No Node or Vite imports.

/** Names a module exports, read from its source (enough for "use server" files, which may only export async functions). */
export function exportedNames(code: string): string[] {
  const names = new Set<string>();
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of code.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && !name.startsWith("type ")) names.add(name);
    }
  }
  return [...names];
}

/** Does the module start with the "use server" directive (after comments)? */
export function isUseServer(code: string): boolean {
  return /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/.test(code);
}

/** Names a twin lists in `export const DESKTOP_AS_IS = ["a", "b"]`: run the original "use server" code in the window as is. */
export function asIsNames(twinCode: string): string[] {
  const m = /export\s+const\s+DESKTOP_AS_IS\s*=\s*\[([^\]]*)\]/.exec(twinCode);
  return m ? [...m[1]!.matchAll(/["']([\w$]+)["']/g)].map((x) => x[1]!) : [];
}

/** What replaces a "use server" module in the desktop bundle: twin exports, as-is originals, else not-converted stubs. */
export function actionsModule(opts: { file: string; rel: string; code: string; twin: string; twinCode: string }): string {
  const twinExports = exportedNames(opts.twinCode).filter((n) => n !== "DESKTOP_AS_IS");
  const asIs = asIsNames(opts.twinCode);
  // Moved actions go through desktopAction(), which turns a redirect() into a quiet navigation.
  const lines = [`import { desktopAction, notConverted } from "@/desktop/data/actions";`];
  for (const name of exportedNames(opts.code)) {
    if (twinExports.includes(name)) lines.push(`import { ${name} as __twin_${name} } from ${JSON.stringify(opts.twin)};`, `export const ${name} = desktopAction(__twin_${name});`);
    else if (asIs.includes(name)) lines.push(`import { ${name} as __orig_${name} } from ${JSON.stringify(`${opts.file}?climbos-original`)};`, `export const ${name} = desktopAction(__orig_${name});`);
    else lines.push(`export const ${name} = notConverted(${JSON.stringify(opts.rel)}, ${JSON.stringify(name)});`);
  }
  return lines.join("\n");
}

/** Swap `cache` in a `import { …, cache, … } from "react"` for the desktop cache; null when the file doesn't import it. */
export function swapReactCache(code: string): string | null {
  const re = /import\s*\{([^}]*)\}\s*from\s*["']react["'];?/;
  const m = re.exec(code);
  if (!m || !/(^|[\s,])cache([\s,]|$)/.test(m[1]!)) return null;
  const rest = m[1]!
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "cache");
  const replacement = `${rest.length ? `import { ${rest.join(", ")} } from "react";` : ""}import { cache } from "@/desktop/data/cache";`;
  return code.replace(re, replacement);
}
