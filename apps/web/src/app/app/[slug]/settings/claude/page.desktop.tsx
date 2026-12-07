// /app/[slug]/settings/claude in the desktop app only: Settings › This Mac › Connect Claude. The MCP server runs in
// this Mac's climbOS (apps/mac/src-tauri/src/mcp), so the web app has no such page.
import { SettingsHeader } from "../section";
import { ConnectClaudeHere } from "./connect-claude-here";

export const metadata = { title: "Connect Claude" };

export default function ConnectClaudePage() {
  return (
    <>
      <SettingsHeader title="Connect Claude" subtitle="Use climbOS from Claude Desktop or Claude Code on this Mac." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <ConnectClaudeHere />
      </div>
    </>
  );
}
