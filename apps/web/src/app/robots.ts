import type { MetadataRoute } from "next";
const site = process.env.SITE_URL ?? "https://climbos.app";
export default function robots(): MetadataRoute.Robots { return { rules: { userAgent: "*", allow: "/", disallow: ["/app", "/api/", "/r/", "/connect", "/oauth/", "/sign-in"] }, sitemap: `${site}/sitemap.xml` }; }
