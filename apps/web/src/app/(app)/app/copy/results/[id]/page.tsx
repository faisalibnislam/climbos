import { CopyPage } from "@/screens/copy";

export const metadata = { title: "Result" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <CopyPage key={id} id={id} />; }
