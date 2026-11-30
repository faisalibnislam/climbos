import { headers } from "next/headers";
import { Suspense } from "react";
import { PATH_HEADER, slugFromPath } from "@/lib/request-path";
import { SidebarData, SidebarDataSkeleton } from "../[slug]/sidebar";

/**
 * The sidebar's workspace parts on every workspace page except the overview
 * (which @sidebar/[slug]/page matches). Next renders a slot's default
 * without its params, so the slug comes from the path the proxy passes on.
 */
export default function SidebarFromPath() {
  return (
    <Suspense fallback={<SidebarDataSkeleton />}>
      <FromPath />
    </Suspense>
  );
}

async function FromPath() {
  const slug = slugFromPath((await headers()).get(PATH_HEADER));
  return slug ? <SidebarData slug={slug} /> : null;
}
