import { EditEmail } from "@/screens/campaigns/edit";

export const metadata = { title: "Edit the email" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <EditEmail id={id} />; }
