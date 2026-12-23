// Class names shared by the site's server and browser parts. A server component can't call anything exported from a "use client" file.
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
/** A job inside a sentence: "Software engineer" loses its capital, "HR consultant" keeps it. */
export const job = (s: string) => (/^[A-Z][A-Z]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
/** Every button with words on the public site has this shape and this type. Add colours to it, never another size. */
export const btn = "inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control px-5 text-[15px] font-medium leading-5 shadow-xs active:scale-[0.97]";
export const wrap = "mx-auto w-full max-w-[84rem] px-5 sm:px-8";
