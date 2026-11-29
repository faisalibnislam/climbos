import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guardedLookup, pinnedFetch } from "./pinned-fetch";
import { isPublicAddress } from "./url-policy";

let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((_req, res) => res.end("hello"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("pinnedFetch", () => {
  it("refuses to connect when the name resolves to a private address", async () => {
    // "localhost" resolves from the hosts file, so this needs no network. Even if an
    // earlier check had passed, the connection itself is refused.
    const f = pinnedFetch(isPublicAddress);
    await expect(f(`http://localhost:${port}/`)).rejects.toThrow();
  });

  it("connects to the address the lookup approved", async () => {
    const f = pinnedFetch(() => true);
    const res = await f(`http://localhost:${port}/`);
    expect(await res.text()).toBe("hello");
  });
});

describe("guardedLookup", () => {
  const run = (allowed: (ip: string) => boolean, host: string, all: boolean) =>
    new Promise<{ err: Error | null; address: unknown }>((resolve) => {
      (guardedLookup(allowed) as unknown as (h: string, o: object, cb: (e: Error | null, a?: unknown) => void) => void)(host, { all }, (err, address) =>
        resolve({ err, address }),
      );
    });

  it("blocks private answers and fails closed on DNS errors", async () => {
    expect((await run(isPublicAddress, "localhost", false)).err?.name).toBe("BlockedAddressError");
    expect((await run(isPublicAddress, "localhost", true)).err?.name).toBe("BlockedAddressError");
    expect((await run(() => true, "no-such-host.invalid", false)).err).toBeTruthy();
  });

  it("returns the checked addresses in either shape", async () => {
    const one = await run(() => true, "localhost", false);
    expect(one.err).toBeNull();
    expect(typeof one.address).toBe("string");
    const all = await run(() => true, "localhost", true);
    expect(Array.isArray(all.address)).toBe(true);
  });
});
