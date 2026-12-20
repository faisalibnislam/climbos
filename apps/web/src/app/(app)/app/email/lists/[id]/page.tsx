import { EmailList } from "@/screens/emails";

export const metadata = { title: "Email list" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <EmailList id={(await params).id} />; }
