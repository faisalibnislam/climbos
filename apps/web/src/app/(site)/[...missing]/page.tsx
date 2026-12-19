import { notFound } from "next/navigation";
/** Any address nothing else answers, so it gets the site's own page instead of a bare one. */
export default function Missing() { notFound(); }
