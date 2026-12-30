import type { MetadataRoute } from "next";
const site = process.env.SITE_URL ?? "https://climbos.app";
const CLOSED = ["/app", "/api/", "/connect", "/oauth/", "/sign-in"];
/** They draw the preview of a link in a chat or a feed, and look here first. A shared link tells them itself not to list it. */
const PREVIEWS = ["Twitterbot", "LinkedInBot", "facebookexternalhit", "Slackbot", "Slackbot-LinkExpanding", "Discordbot", "WhatsApp", "TelegramBot", "Pinterestbot", "redditbot"];
export default function robots(): MetadataRoute.Robots { return { rules: [{ userAgent: "*", allow: "/", disallow: [...CLOSED, "/r/"] }, { userAgent: PREVIEWS, allow: "/", disallow: CLOSED }], sitemap: `${site}/sitemap.xml` }; }
