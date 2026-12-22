// Class names shared by the site's server and browser parts. A server component can't call anything exported from a "use client" file.
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
/** A job inside a sentence: "Software engineer" loses its capital, "HR consultant" keeps it. */
export const job = (s: string) => (/^[A-Z][A-Z]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
export const wrap = "mx-auto w-full max-w-[72rem] px-5 sm:px-8";
