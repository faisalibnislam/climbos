import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.mts";

// The outreach tests again, with mail read and written as the Mac app's background window does
// (@climbos/platform/mail's browser build: postal-mime and its own writer) instead of mailparser and nodemailer.
// SMTP and IMAP on the wire are the shell's there (src-tauri/src/mail.rs, its own cargo tests), so the tests that
// talk to a local SMTP server through nodemailer are skipped (CLIMBOS_TEST_WINDOW_MAIL).
// `pnpm test:window-mail`; part of the stage 5 checks (docs/mac-architecture-plan.md).
export default defineConfig({
  ...base,
  resolve: { alias: { ...(base.resolve?.alias as Record<string, string>), "@climbos/platform/mail": fileURLToPath(new URL("./packages/platform/src/mail.ts", import.meta.url)) } },
  test: {
    ...base.test,
    include: ["tests/outreach*.test.ts", "apps/worker/src/outreach/**/*.test.ts", "apps/worker/src/tasks/own-mailbox.test.ts", "packages/platform/src/mail.test.ts"],
    env: { CLIMBOS_TEST_WINDOW_MAIL: "1" },
  },
});
