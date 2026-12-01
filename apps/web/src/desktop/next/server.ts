// next/server in the desktop bundle: what pages and actions use from it.
// Route handlers (route.ts) are not part of the bundle.

/** Server-only "this runs per request" marker: always true in the window. */
export async function connection(): Promise<void> {}

/** Work after the response: in the window, soon after. */
export function after(task: Promise<unknown> | (() => unknown)): void {
  setTimeout(() => void (typeof task === "function" ? Promise.resolve().then(task) : task).catch(() => {}), 0);
}

export class NextResponse extends Response {
  static json(body: unknown, init?: ResponseInit) {
    return new NextResponse(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...(init?.headers as Record<string, string> | undefined) } });
  }
  static redirect(url: string | URL, status = 307) {
    return new NextResponse(null, { status, headers: { location: String(url) } });
  }
  static next() {
    return new NextResponse(null);
  }
}

export type NextRequest = Request & { nextUrl: URL };
