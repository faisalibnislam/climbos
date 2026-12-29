import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isOpen } from "@/site/coming";
import { KINDS } from "@/site/kinds";
import { MadePage } from "@/site/made/page";
import { MADE } from "@/site/made/words";
import { page } from "@/site/pages";
import { big, Closing, Facets, lede, MadeUp, More, Questions, Top, wrap } from "@/site/parts";
import { Player } from "@/site/player";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { Thoughts } from "@/site/thoughts";

type Props = { params: Promise<{ kind: string }> };
export const dynamicParams = false;
/** The pages there are now. One about a type that can't be started yet isn't among them, so its address leads nowhere. */
const made = () => MADE.filter((m) => isOpen(page(m.path)));
export const generateStaticParams = () => [...KINDS, ...made()].map((k) => ({ kind: k.path.split("/").pop()! }));
const find = async ({ params }: Props) => { const { kind } = await params; return [...KINDS, ...made()].find((k) => k.path === `/test/${kind}`) ?? notFound(); };
export const generateMetadata = async (p: Props): Promise<Metadata> => meta((await find(p)).path);

export default async function KindPage(p: Props) {
  const k = await find(p), name = page(k.path).name;
  if (!("scene" in k)) return <MadePage of={k} />;
  return (
    <>
      <Facts data={[crumbs([["What you can test", "/test"], [name, k.path]]), asked(k.asked)]} />
      <div className="overflow-x-clip"><Top title={k.h1} picture={<><Thoughts id={k.scene} first /><MadeUp className="mt-6" /></>}><p>{k.lede}</p></Top></div>

      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>What happens in a test</h2>
          <ol className="mt-12 grid gap-x-12 gap-y-10 md:grid-cols-3">{k.story.map((s, n) => <li key={s.title} className="border-t border-line-3 pt-5"><h3 className="font-display text-site-title">{n + 1}. {s.title}</h3><p className="mt-3 text-[16px] leading-[26px] text-fg-2">{s.text}</p></li>)}</ol>
        </div>
      </section>

      {k.path === "/test/websites" && <section className={`${wrap} pt-20 sm:pt-28`}><h2 className={`${big} mb-11 max-w-[20ch]`}>Six people went looking for tea</h2><Player /></section>}
      {k.second && <section className="overflow-x-clip pt-20 sm:pt-28"><div className={wrap}><div className="mb-11 grid gap-x-16 gap-y-5 lg:grid-cols-2 lg:items-end"><h2 className={big}>{k.second.title}</h2><p className={lede}>{k.second.text}</p></div><Thoughts id={k.second.scene} /></div></section>}

      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}><h2 className={big}>{k.kinds.title}</h2><Facets items={k.kinds.list} /></section>

      <section className="grain bg-lime-soft py-20 sm:py-28">
        <div className={wrap}>
          <div className="grid gap-x-16 gap-y-5 lg:grid-cols-2 lg:items-end"><h2 className={big}>{k.learn.title}</h2><p className={lede}>{k.learn.lede}</p></div>
          <dl className="mt-11 border-t border-line-3">{k.learn.list.map(([t, d]) => <div key={t} className="grid gap-x-12 gap-y-1.5 border-b border-line-3 py-6 md:grid-cols-[360px_1fr]"><dt className="font-display text-site-title">{t}</dt><dd className="text-[17px] leading-7 text-fg-2">{d}</dd></div>)}</dl>
        </div>
      </section>

      <section className="theme-dark grain bg-ink py-20 text-fg"><div className={`${wrap} grid gap-x-16 gap-y-5 lg:grid-cols-2`}><h2 className={big}>{k.limit.title}</h2><p className={lede}>{k.limit.text}</p></div></section>

      <Questions list={k.asked} />
      <More title="Read next" paths={[...(k.guide ? [k.guide] : []), ...k.next].filter((p) => isOpen(page(p)))} />
      <Closing />
    </>
  );
}
