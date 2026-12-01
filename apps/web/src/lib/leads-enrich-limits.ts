// How many companies the web app enriches inline when no worker runs. Its own
// module so pages can read it without loading the enrichment code (and the
// technology rules it carries) into the desktop window.
export const INLINE_ENRICH_MAX = 5;
