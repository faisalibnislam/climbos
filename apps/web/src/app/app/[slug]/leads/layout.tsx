import { LeadsHeader } from "./header";

export default function LeadsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <LeadsHeader />
      {children}
    </>
  );
}
