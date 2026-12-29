import { VoicePage } from "@/screens/voice";

export const metadata = { title: "Result" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <VoicePage key={id} id={id} />; }
