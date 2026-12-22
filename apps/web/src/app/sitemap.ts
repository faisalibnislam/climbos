import type { MetadataRoute } from "next";
import { GUIDES } from "@/site/guides";
import { PAGES } from "@/site/pages";
const site = process.env.SITE_URL ?? "https://climbos.app";
export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES.map((p) => p.path), "/sample"].map((path) => { const guide = GUIDES.find((g) => g.path === path); return { url: `${site}${path === "/" ? "" : path}`, ...(guide ? { lastModified: guide.date } : {}) }; });
}
