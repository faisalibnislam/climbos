// Outreach › Unibox in the desktop app: the Next.js page, given the current
// search (?thread=, ?label=, ?campaign=, ?mailbox=) as it changes. Opening a
// conversation or a filter only changes the search, and the desktop router
// doesn't render the page again for that (src/desktop/routes.tsx reads the
// search once), so this follows it with useSearchParams().
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { resolved } from "@/desktop/routes";
import UniboxPage from "./page";

export { metadata } from "./page";

type Props = { params: Promise<{ slug: string }> };

export default function UniboxDesktop({ params }: Props) {
  const key = useSearchParams().toString();
  const searchParams = useMemo(() => resolved(Object.fromEntries(new URLSearchParams(key))), [key]);
  return <UniboxPage params={params} searchParams={searchParams} />;
}
