import type { LocalPg } from "../local-supabase/pg";

// Shared types for the desktop bundle's engine endpoints (/__climbos/admin/…,
// /__climbos/account/…, /__climbos/connections/…). See ./index.ts.

export type Caller = { role: string; claims: { sub?: string; email?: string; [k: string]: unknown } };
export type Answer = { status: number; body: unknown };

export type DesktopApiDeps = {
  pg: Pick<LocalPg, "as" | "db">;
  /** Removes files from the engine's storage (account deletion takes the person's photos). */
  removeFiles: (bucket: string, paths: string[]) => void;
  /** Lists a storage folder (names only). */
  listFiles: (bucket: string, prefix: string) => { name: string }[] | Promise<{ name: string }[]>;
  /** What the web app and the worker read from their environment on this computer: CONNECTIONS_KEY, provider clients… Never sent to the window. */
  env: () => Record<string, string | undefined>;
  /** Signs this Mac out (the window goes to the sign-in screen). */
  signOut: () => void;
  /** Opens a web address in the person's browser (the Tauri opener, or open/xdg-open). */
  openUrl: (url: string) => void;
  fetch?: typeof fetch;
};
