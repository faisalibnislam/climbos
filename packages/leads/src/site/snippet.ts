// The snippet a team pastes into its site's <head> (Admin › Websites shows it
// with the site's key). The first line lets the site's consent tool call
// climbos.consent(true) before the script has loaded; the script (served by
// the relay, apps/relay/src/site-script.ts) picks those calls up.

/** Where the relay serves scripts and takes events (apps/mac/src/engine/sync/cloud.ts DEFAULT_RELAY). */
export const SITE_RELAY = "https://sync.climbos.app";

export function siteSnippet(siteKey: string, base: string = SITE_RELAY): string {
  return `<script>window.climbos=window.climbos||{q:[],consent:function(v){this.q.push(v)}}</script>\n<script async src="${base.replace(/\/$/, "")}/site/${siteKey}.js"></script>`;
}
