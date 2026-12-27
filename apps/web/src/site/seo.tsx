import type { Metadata } from "next";
import { now } from "./coming";
import { page, picture, type Path } from "./pages";

const home = process.env.SITE_URL ?? "https://climbos.app";
export const COMPANY = "Space Cherries LLC";

/** What search engines and shared links show for one page. */
export function meta(path: Path): Metadata { return metaOf(now(path), picture(path), path.startsWith("/guides/")); }
/** The same for a page that isn't in the list, such as a post. */
export function metaOf(p: { path: string; title: string; description: string }, art: string, article = false): Metadata {
  const { path } = p, whole = path === "/", title = whole ? p.title : `${p.title} · climbOS`, image = { url: art, width: 1200, height: 630, alt: p.title };
  return {
    title: { absolute: title }, description: p.description, alternates: { canonical: path },
    openGraph: { type: article ? "article" : "website", siteName: "climbOS", title: p.title, description: p.description, url: path, images: [image] },
    twitter: { card: "summary_large_image", title: p.title, description: p.description, images: [image.url] },
  };
}
/** Facts about the page for search engines. `<` is written as a code, so no text can end the script. */
export function Facts({ data }: { data: Record<string, unknown>[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@graph": data }).replaceAll("<", "\\u003c") }} />;
}
export const absolute = (path: string) => new URL(path, home).href;
export const organization = { "@type": "Organization", "@id": `${home}/#company`, name: "climbOS", legalName: COMPANY, url: home, logo: absolute("/icon.png"), address: { "@type": "PostalAddress", streetAddress: "5242 Elbetee Lane", addressLocality: "Alexandria", addressRegion: "VA", postalCode: "22312", addressCountry: "US" } };
export const software = { "@type": "SoftwareApplication", name: "climbOS", url: home, applicationCategory: "BusinessApplication", operatingSystem: "Web", description: page("/").description, publisher: { "@id": `${home}/#company` } };
export const crumbs = (trail: [string, string][]) => ({ "@type": "BreadcrumbList", itemListElement: [["Home", "/"], ...trail].map(([name, path], n) => ({ "@type": "ListItem", position: n + 1, name, item: absolute(path!) })) });
export const asked = (list: readonly (readonly [string, string])[]) => ({ "@type": "FAQPage", mainEntity: list.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
