import type { MetadataRoute } from "next";
const site = process.env.SITE_URL ?? "https://climbos.app";
export default function sitemap(): MetadataRoute.Sitemap { return ["", "/sample", "/docs", "/terms", "/privacy"].map((p) => ({ url: `${site}${p}` })); }
