import Link from "next/link";
import { Empty } from "@/ui/kit";
export default function NotFound() {
  return <Empty fill icon="circle-exclamation" title="This page isn’t here" text="The address may be mistyped, or the page has moved."><Link href="/app/projects" className="inline-flex h-8 items-center rounded-control border border-line-2 bg-surface px-3 text-ui font-medium shadow-xs hover:bg-surface-2">Open Projects</Link></Empty>;
}
