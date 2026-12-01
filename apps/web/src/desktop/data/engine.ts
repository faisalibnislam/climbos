// The engine's own endpoints (/__climbos/…): work that needs secrets, the
// sign-in service, the file system or other server-only powers. On climbos://
// (window mode) the shell passes them to the engine as the person signed in on
// this Mac (apps/mac/src-tauri/src/app_scheme.rs); on 127.0.0.1 (the Node
// engine) the session cookie authenticates the call.

export class EngineError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

/** GET (no body) or POST (body) to an engine endpoint; its JSON answer, or an EngineError with the engine's message. */
export async function engineApi<T = Record<string, unknown>>(path: `/__climbos/${string}`, body?: unknown, init?: { method?: string; signal?: AbortSignal }): Promise<T> {
  const method = init?.method ?? (body === undefined ? "GET" : "POST");
  const r = await fetch(path, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    signal: init?.signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new EngineError(typeof data.message === "string" ? data.message : `climbOS couldn't do that (${r.status}).`, r.status, data);
  return data as T;
}

/** Sign out (the account menu): the engine signs out of the sign-in service and takes the window to its sign-in screen. */
export async function signOutOfDesktop(signOut: () => Promise<unknown>): Promise<void> {
  await fetch("/__climbos/session/signout", { method: "POST", credentials: "same-origin" }).catch(() => null);
  await signOut().catch(() => null);
  // The engine's own page (not a route): it waits there until the window goes back to the sign-in screen.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/__climbos/signed-out");
}
