import { Records } from "@/screens/crm/list";

export const metadata = { title: "People" };
export default function Page() { return <Records kind="person" />; }
