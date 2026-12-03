// Owner-only export of a workspace's data as a ZIP of CSV files (lib/workspace-export.ts).
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { buildWorkspaceExport } from "@/lib/workspace-export";
import { workspaceBySlug } from "@/lib/workspaces";

export async function GET(_: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role !== "owner") return NextResponse.json({ error: "Only an Owner or Admin can export." }, { status: 403 });
  const body = await buildWorkspaceExport(await createClient(), ws);
  return new NextResponse(body as unknown as BodyInit, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="climbos-${slug}-export.zip"`,
      "cache-control": "no-store",
    },
  });
}
