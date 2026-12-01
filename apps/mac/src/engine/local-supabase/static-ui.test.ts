import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, inlineScriptHashes } from "./static-ui";

const HTML = `<!doctype html><script>document.documentElement.dataset.theme="dark"</script><script type="module" src="/assets/index.js"></script>`;

describe("the bundle's Content Security Policy", () => {
  it("allows the bundle's own scripts and the before-paint script by its hash", () => {
    const csp = contentSecurityPolicy(HTML, "https://key@errors.example.com/1");
    const [hash] = inlineScriptHashes(HTML);
    expect(hash).toMatch(/^'sha256-/);
    expect(csp).toContain(`script-src 'self' 'wasm-unsafe-eval' ${hash}`);
    expect(csp).toContain("connect-src 'self' https://errors.example.com");
    expect(csp).not.toContain("climbos:");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("on the shell's climbos:// scheme names the scheme and lets the page reach the shell's IPC", () => {
    const csp = contentSecurityPolicy(HTML, null, { scheme: true });
    expect(csp).toContain("default-src 'self' climbos:");
    expect(csp).toMatch(/script-src 'self' climbos: 'wasm-unsafe-eval' 'sha256-/);
    expect(csp).toContain("connect-src 'self' climbos: ipc: http://ipc.localhost");
    expect(csp).not.toMatch(/connect-src[^;]*https:/);
  });
});
