import type { MetadataRoute } from "next";
import { GUIDES } from "@/site/guides";
import checklists from "../../content/checklists.json";
import { COMPARE, POSTS } from "@/site/blog/posts";
import { openPages } from "@/site/coming";
import { openings } from "@/site/state";
const site = process.env.SITE_URL ?? "https://climbos.app";
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { api } = await openings();
  const at = (path: string) => `${site}${path === "/" ? "" : path}`;
  return [
    ...openPages().filter((p) => api || p.path !== "/docs").map(({ path }) => { const guide = GUIDES.find((g) => g.path === path); return { url: at(path), ...(guide ? { lastModified: guide.date } : {}) }; }),
    ...POSTS.map((p) => ({ url: at(`/blog/${p.slug}`), lastModified: p.date })), ...COMPARE.map((p) => ({ url: at(`/compare/${p.slug}`), lastModified: p.date })), ...checklists.map((c) => ({ url: at(`/checklists/${c.slug}`) })),
  ];
}
