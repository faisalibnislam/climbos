import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPrivateAddress } from "./http";
import { pinnedFetch } from "./pinned-fetch";

let server: Server;
let port = 0;

beforeAll(async () => {
  server = createServer((_req, res) => res.end("hello"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("pinnedFetch (leads)", () => {
  it("refuses a connection when DNS answers with a private address", async () => {
    const f = pinnedFetch((ip) => !isPrivateAddress(ip));
    await expect(f(`http://localhost:${port}/`)).rejects.toThrow();
  });

  it("connects when the answer is allowed", async () => {
    const f = pinnedFetch(() => true);
    expect(await (await f(`http://localhost:${port}/`)).text()).toBe("hello");
  });
});
