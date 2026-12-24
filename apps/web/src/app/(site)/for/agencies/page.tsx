import { Branded } from "@/site/branded";
import { big, Closing, Facets, lede, More, Questions, Top, wrap } from "@/site/parts";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { openings } from "@/site/state";

export const metadata = meta("/for/agencies");
const ASKED = [
  ["Does the client see climbOS anywhere?", "Not in the report’s pages or the PDF, which carry your name. The link starts with climbos.app until you add your own domain. The report still says that the visitors were simulated, and we ask you to leave that in."],
  ["Can I use our own domain?", "Yes. Point an address such as reports.youragency.com at climbOS and shared reports open there. Without one, the links start with climbos.app."],
  ["Can I test a site before I’ve won the client?", "You need permission to test a site, unless you only read public pages as any visitor could and the site’s terms allow it. Asking for that permission is a good first conversation."],
  ["Can everyone at the agency use one balance?", "Yes. A team shares its credits. You choose who can start tests and who can only read reports, and team members cost nothing extra."],
] as const;
export default async function Agencies() {
  const { api } = await openings();
  return (
    <>
      <Facts data={[crumbs([["Agencies", "/for/agencies"]]), asked(ASKED)]} />
      <Top title="Open the pitch with what visitors said"><p>Bring a simulated visitor to the first meeting and let the client watch it hunt for the delivery price. That’s easier to hear than “your checkout is confusing”, and the report carries your name.</p></Top>
      <section className={`${wrap} grid items-center gap-12 py-16 sm:py-24 lg:grid-cols-[1fr_1.15fr] lg:gap-16`}>
        <div><h2 className={big}>It’s your report</h2><p className={`${lede} mt-5`}>Add your logo, color and company, and share it as a PDF or a link. climbOS isn’t mentioned in the pages, nor in the link once you add your own domain.</p></div>
        <Branded />
      </section>
      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>From the first call to the monthly report</h2>
          <ol className="mt-12 border-t border-line-3">
            {([
              ["Before the pitch", "Run a quick check with the site’s owner’s permission: three visitors and one page of answers. Pick the two problems they’ll recognize at once."],
              ["At the start of the work", "Test with people like their customers, described in a sentence. The findings, worst first, become the plan."],
              ["While you design", "Show visitors a prototype, or two versions of a page, before anyone writes code."],
              ["At handover", "Run the same people again. The comparison shows which problems are gone, and which are still there."],
              ["Every month after", "Put the site on a schedule. climbOS emails you if the grade drops, so you can call before they do."],
            ] as const).map(([t, d]) => <li key={t} className="grid gap-x-12 gap-y-2 border-b border-line-3 py-7 md:grid-cols-[360px_1fr]"><h3 className="font-display text-site-headline">{t}</h3><p className="text-[17px] leading-7 text-fg-2">{d}</p></li>)}
          </ol>
        </div>
      </section>
      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <h2 className={big}>Room for all your clients</h2>
        <Facets items={[["A page per website", "Every site keeps its own tests, problems and history. Pin the ones you open most."], ["Roles for your team", "Some people start tests, some only read. Clients get a link and need no account."], api ? ["Into your own tools", "Start tests and read results over the API, or get a webhook when one finishes."] : ["News where you work", "climbOS posts to Slack or Teams when a grade drops or someone mentions you."], ["More than websites", "Test the client’s newsletter, ads, proposal or app listing from the same place."]]} />
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/test/websites", "/pricing", "/guides/simulated-users-or-real-people"]} />
      <Closing title="Bring visitors to your next pitch" />
    </>
  );
}
