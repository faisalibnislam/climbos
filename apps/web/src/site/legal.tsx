export function Legal({ title, date, children }: { title: string; date: string; children: React.ReactNode }) {
  return <article className="legal mx-auto w-full max-w-[44rem] px-5 pb-28 pt-12 sm:px-8"><h1 className="font-display text-site-display">{title}</h1><p>Last updated {date}</p>{children}</article>;
}
