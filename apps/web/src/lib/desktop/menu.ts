// The menu bar's page commands (apps/mac/src-tauri/src/desktop/menu.rs sends them as Menu.command {id}) and what the
// page tells the menu bar (Menu.setState). menu.rs's tests read this file: every command it sends must be named here,
// and the Go pages must have the same paths.

/** Go › page: the path under /app/<workspace>, in the sidebar's order (menu.rs's GO_PAGES has the same order). */
export const GO_PATHS = {
  "go.overview": "",
  "go.ask": "/ask",
  "go.leads": "/leads",
  "go.outreach": "/outreach",
  "go.plan": "/plan",
  "go.partners": "/partners",
  "go.ads": "/ads",
  "go.journeys": "/journeys",
  "go.content": "/calendar",
  "go.pages": "/pages",
  "go.measure": "/measure",
  "go.money": "/money",
  "go.forecast": "/forecast",
  "go.insights": "/insights",
  "go.experiments": "/experiments",
  "go.tasks": "/tasks",
  "go.approvals": "/approvals",
  "go.notifications": "/notifications",
  "go.trash": "/trash",
} as const;

export type GoCommand = keyof typeof GO_PATHS;

/** The first page of each sidebar group after the first (Grow, Engage, Understand, Workspace): the Go menu puts a separator before each. */
export const GO_GROUP_STARTS = ["go.leads", "go.journeys", "go.measure", "go.tasks"] as const satisfies readonly GoCommand[];

export const PAGE_COMMANDS = [
  "app.settings",
  "file.new-company",
  "file.new-note",
  "file.import",
  "file.export",
  "file.share",
  "edit.find",
  "edit.search",
  "view.sidebar",
  "view.appearance-light",
  "view.appearance-dark",
  "view.appearance-system",
  "view.sync",
  "go.back",
  "go.forward",
  "help.ask",
  ...(Object.keys(GO_PATHS) as GoCommand[]),
] as const;

export type PageCommand = (typeof PAGE_COMMANDS)[number];

export const isPageCommand = (id: unknown): id is PageCommand => typeof id === "string" && (PAGE_COMMANDS as readonly string[]).includes(id);

/** Where a page command goes, when it's a page of the workspace (null for the others). */
export function pathFor(command: PageCommand, slug: string): string | null {
  if (!slug) return null;
  const base = `/app/${slug}`;
  if (command in GO_PATHS) return base + GO_PATHS[command as GoCommand];
  switch (command) {
    case "app.settings":
      return `${base}/settings/profile`;
    case "help.ask":
      return `${base}/ask`;
    case "file.import":
      return `${base}/leads/import`;
    case "file.export":
      return `${base}/leads/export`;
    default:
      return null;
  }
}

/** The Go item of the page at `path` (the deepest match), or null outside a workspace. */
export function routeOf(path: string): { slug: string; route: GoCommand | null } | null {
  const m = /^\/app\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]!);
  const rest = m[2] ?? "";
  let best: GoCommand | null = null;
  let bestLen = -1;
  for (const [id, sub] of Object.entries(GO_PATHS) as [GoCommand, string][]) {
    const hit = sub === "" ? rest === "" || rest === "/" : rest === sub || rest.startsWith(`${sub}/`);
    if (hit && sub.length > bestLen) {
      best = id;
      bestLen = sub.length;
    }
  }
  return { slug, route: best };
}

export type Theme = "light" | "dark" | "system";

export type MenuState = { disabled: string[]; checked: string[]; sidebar: boolean | null; route: string | null; workspace: string | null };

/** What the menu bar can do on the page at `path` (pure). */
export function menuStateFor(path: string, opts: { sidebar: boolean | null; theme: Theme }): MenuState {
  const at = routeOf(path);
  const disabled: string[] = [];
  // Outside a workspace (Admin, the account pages) there is nothing to go to, add or export.
  if (!at) disabled.push(...Object.keys(GO_PATHS), "file.new-company", "file.new-note", "file.import", "file.export", "help.ask", "view.sync");
  // Share needs something on screen that can be shared: a record or a list (the page's Share button says so).
  if (typeof document !== "undefined" && !document.querySelector("[data-share-target]")) disabled.push("file.share");
  if (opts.sidebar === null) disabled.push("view.sidebar");
  return { disabled, checked: [`view.appearance-${opts.theme}`], sidebar: opts.sidebar, route: at?.route ?? null, workspace: at?.slug ?? null };
}
