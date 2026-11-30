"use client";

import { useParams } from "next/navigation";
import { Logo } from "@/components/logo";

/** The logo, linking to this workspace's overview (the slug comes from the URL). */
export function BrandLink() {
  const params = useParams<{ slug?: string }>();
  return <Logo href={typeof params?.slug === "string" ? `/app/${params.slug}` : "/app"} />;
}
