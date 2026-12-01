// The desktop app has no server for this OAuth start: the shell (src/desktop/shell/root.tsx) catches
// links to it and the engine runs the one-click sign-in instead (apps/mac/src/engine/desktop-api/
// connections.ts), opening the provider in the browser with a progress panel in the window.
export { connectAccount, connectTarget } from "@/lib/connect-account";
