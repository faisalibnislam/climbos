import { Project } from "@/screens/projects";

export const metadata = { title: "Project" };
export default async function Page({ params }: { params: Promise<{ host: string }> }) { const host = decodeURIComponent((await params).host); return <Project key={host} host={host} />; }
