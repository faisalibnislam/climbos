import Link from "next/link";
import { Closing, link, Top, wrap } from "@/site/parts";
import { absolute, crumbs, Facts, meta } from "@/site/seo";
import made from "../../../../content/glossary.json";

type Term = { id: string; term: string; text: string; link?: string; linkName?: string; source?: string };
const TERMS = made as Term[];
export const metadata = meta("/glossary");
export default function Glossary() {
  const of = [...Map.groupBy(TERMS, (t) => t.term[0]!.toUpperCase())];
  return (
    <>
      <Facts data={[crumbs([["Glossary", "/glossary"]]), { "@type": "DefinedTermSet", name: "climbOS glossary", url: absolute("/glossary"), hasDefinedTerm: TERMS.map((t) => ({ "@type": "DefinedTerm", name: t.term, description: t.text, url: absolute(`/glossary#${t.id}`) })) }]} />
      <Top title="What the words mean" start={false}><p>{TERMS.length} terms from testing websites, shops, emails and ads, in a few plain sentences each.</p></Top>
      <section className={`${wrap} grid gap-x-16 gap-y-10 py-16 sm:py-24 lg:grid-cols-[180px_minmax(0,1fr)]`}>
        <nav aria-label="Letters" className="self-start lg:sticky lg:top-24"><ul className="flex flex-wrap gap-1.5">{of.map(([l]) => <li key={l}><a href={`#letter-${l}`} className="grid size-10 place-items-center rounded-control border border-line-2 bg-surface font-display text-[19px] hover:border-line-3 hover:bg-lime-soft">{l}</a></li>)}</ul></nav>
        <div className="space-y-14">{of.map(([l, all]) => (
          <section key={l} id={`letter-${l}`} className="scroll-mt-24"><h2 className="font-display text-[44px] leading-none tracking-[-0.03em]">{l}</h2>
            <dl className="mt-5 divide-y divide-line-2 rounded-panel border border-line-2 bg-surface">{all.map((t) => (
              <div key={t.id} id={t.id} className="scroll-mt-24 gap-8 p-6 target:bg-lime-soft sm:grid sm:grid-cols-[13rem_minmax(0,1fr)] sm:px-8"><dt className="font-display text-[23px] leading-7 tracking-[-0.015em]">{t.term}</dt><dd className="max-sm:mt-2"><p className="max-w-[60ch] text-[16px] leading-[26px]">{t.text}</p>{(t.link || t.source) && <p className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[15px]">{t.link && <Link href={t.link} className={link}>{t.linkName ?? "Read more"}</Link>}{t.source && <a href={t.source} rel="noopener" className="rounded-tiny text-fg-2 underline underline-offset-3 hover:text-fg">Source</a>}</p>}</dd></div>
            ))}</dl></section>
        ))}</div>
      </section>
      <Closing />
    </>
  );
}
