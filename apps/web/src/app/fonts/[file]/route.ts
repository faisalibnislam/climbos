// The fonts of a team's emails are files in public/fonts, on climbOS's address and on a team's own (see proxy.ts). This answers for one that isn't there, since Next's own page for that is climbOS's.
export const GET = () => new Response(null, { status: 404, headers: { "cache-control": "public, max-age=300" } });
