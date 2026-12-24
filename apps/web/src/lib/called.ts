/** What a project is called: a website by its address, any other by its name. Its key is never shown. */
export const called = (x: { host: string; project?: string | null }) => x.project ?? x.host;
