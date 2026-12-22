# The new climbos.app marketing site

**Why.** The public site only describes website tests, has five pages and gives a visitor nothing to do. The owner asked for a complete, beautiful marketing site (2026-12-22) and chose open sign-up (2026-12-23).

**Goals.** Explain everything climbOS tests. Give each search topic its own page. Let people sign up once the owner switches it on.
**Not in it.** Customer logos, quotes or results we don't have. The Mac app and local MCP. Model names next to prices. A promise that simulated visitors predict sales.

## Approaches
1. Restyle the one long page. Fast, but gives Google and different readers nothing new.
2. **Chosen:** about 20 pages on one set of parts, in the same Next.js app, with content in data files.
3. A separate site with a CMS. More to run, for text that changes rarely.

## Look
- Kept: the logo, Reckless Neue headlines, Inter text, white, lime `--lime`, sage, forest `#171f13`.
- The one bold idea: *thoughts on the page*. Real screens that climbOS draws, with visitors' faces and words pinned to the spot they were looking at. Every main page opens with its own screen. Everything around it stays quiet.
- Motion: the pins arrive once, in order. The visit player runs when it is on screen. Nothing else moves by itself, and nothing moves with reduced motion.
- No labels in capitals above headings, no arrows after links, no grids of equal cards. Radius 12px at most.

## Pages
| Address | Main search topic |
|---|---|
| `/` | AI user testing |
| `/how-it-works` | simulated user testing |
| `/test` and `/test/websites`, `/emails`, `/ads-and-social`, `/documents`, `/listings-and-ai-answers` | test a newsletter before sending, ad copy testing, … |
| `/for/agencies`, `/for/online-shops`, `/for/marketing-teams` | website audit for agencies, checkout testing, … |
| `/people` | synthetic users |
| `/pricing`, `/questions`, `/about` | |
| `/guides` and four guides | why people leave a website, how to test an email, … |
| `/sample`, `/docs`, `/terms`, `/privacy` | kept, same header and footer |

Each has its own title, description, canonical address, social picture, breadcrumbs and structured data.

## Sign-up
- A switch in Admin, **off** by default. On: any address can make an account, and a new person gets a team of their own. Invitations keep working.
- The site asks the cloud for the switch. Off: "Read an example report" leads and the site says climbOS is invite only. On: "Sign up" leads.
- Prices say credit isn't on sale until Polar is connected.
- A daily cap on codes to addresses without an account protects the mail domain. The answer stays the same for every address.
- Switching it on is the owner's step, after Polar is connected and the terms are reviewed.

## Checks
Tests for the switch, the content (titles, lengths, links, no forbidden words) and structured data. WebKit on phone and desktop. Speed. The owner looks at it before it goes live.
