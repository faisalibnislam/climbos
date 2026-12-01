// The desktop app has no server for this OAuth callback: the engine takes the provider's answer on a
// loopback address, seals the tokens with the team key and saves them as the person
// (apps/mac/src/engine/desktop-api/connections.ts). Nothing runs in the window.
export {};
