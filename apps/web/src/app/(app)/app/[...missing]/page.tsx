import { notFound } from "next/navigation";
/** Any address under /app that nothing else answers, so the app says so itself and people don't land on the public website. */
export default function Missing() { notFound(); }
