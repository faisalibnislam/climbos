import { StudyReport } from "@/screens/study";

export const metadata = { title: "Audiences" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <StudyReport key={id} id={id} />; }
