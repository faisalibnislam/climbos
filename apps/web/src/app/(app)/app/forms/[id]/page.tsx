import { FormPage } from "@/screens/partners/forms";

export const metadata = { title: "Form" };
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) { return <FormPage id={decodeURIComponent((await params).id)} tab={(await searchParams).tab ?? "answers"} />; }
