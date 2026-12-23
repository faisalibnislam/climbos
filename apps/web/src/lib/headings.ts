/** Figures from the engine open with their own h1, for a report saved as a file. Inside the app the page already has one, so theirs counts as the level under it and looks the same. */
export const underPage = (html: string) => html.replace(/<h1(?=[ >])/g, '<h1 aria-level="2"');
