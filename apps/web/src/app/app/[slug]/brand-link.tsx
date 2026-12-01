"use client";

import { useParams } from "next/navigation";
import { Logo, LogoMark } from "@/components/logo";

/** The logo (or, with `mark`, just the logo mark), linking to this workspace's overview (the slug comes from the URL). */
export function BrandLink({ mark = false }: { mark?: boolean }) {
  const params = useParams<{ slug?: string }>();
  const href = typeof params?.slug === "string" ? `/app/${params.slug}` : "/app";
  return mark ? <LogoMark href={href} /> : <Logo href={href} />;
}
