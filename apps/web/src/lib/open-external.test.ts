// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openInBrowser, webHost, webUrl } from "./open-external";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("webUrl", () => {
  it("turns a bare domain into https and keeps http(s) addresses", () => {
    expect(webUrl("bombardier.com")).toBe("https://bombardier.com/");
    expect(webUrl(" www.bombardier.com/en ")).toBe("https://www.bombardier.com/en");
    expect(webUrl("http://example.org/a?b=1")).toBe("http://example.org/a?b=1");
    expect(webUrl("https://www.linkedin.com/in/jo-bloggs")).toBe("https://www.linkedin.com/in/jo-bloggs");
    expect(webUrl("linkedin.com/company/acme")).toBe("https://linkedin.com/company/acme");
    expect(webUrl("acme.test:8080/x")).toBe("https://acme.test:8080/x");
  });

  it("refuses everything that isn't a web address", () => {
    for (const bad of ["mailto:jo@acme.test", "tel:+441234", "javascript:alert(1)", "file:///etc/passwd", "climbos://localhost/app", "data:text/html,hi", "ftp://acme.test", "acme", "two words.com", "", null, undefined]) {
      expect([bad, webUrl(bad)]).toEqual([bad, null]);
    }
  });

  it("names the host without www. for labels", () => {
    expect(webHost("https://www.bombardier.com/en")).toBe("bombardier.com");
  });
});

describe("openInBrowser", () => {
  it("in the Mac app, asks the engine (the shell's opener) with the normalised address", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLIMBOS_DESKTOP", "1");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    expect(await openInBrowser("bombardier.com")).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/__climbos/open-url", expect.objectContaining({ method: "POST", body: JSON.stringify({ url: "https://bombardier.com/" }) }));
  });

  it("on the web, opens a new tab; and never opens a non-web address", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(await openInBrowser("https://acme.test")).toBe(true);
    expect(open).toHaveBeenCalledWith("https://acme.test/", "_blank", "noopener,noreferrer");
    expect(await openInBrowser("javascript:alert(1)")).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
