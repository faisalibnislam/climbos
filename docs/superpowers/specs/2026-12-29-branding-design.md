# A team's own look in emails and shared reports

Approved by the owner on 2026-12-29 ("Yes, build it").

**Why.** Agencies send climbOS's results to their own clients. Everything a client meets has to look like the agency's work. Today a team sets one logo, one color, a company name, a website and a footer.

**Who sees it.** People outside climbOS: clients who get report emails, visitors of a team's website who ask for an audit, and anyone who opens a shared link, PDF, file or slides. Emails climbOS sends to its own users keep climbOS's design.

## What a team can set

| Part | Settings |
|---|---|
| Logos | Horizontal and square, each also for dark backgrounds. PNG, JPEG, WebP or SVG, up to 3 MB; always stored as PNG. Which one shows, height 18 to 60 px, left or center, with or without a white plate |
| Fonts | One for headings and one for text: a list of about 30 free ones that climbOS serves itself, or an own file (WOFF2, WOFF, TTF or OTF, up to 1 MB) after ticking that the team may use it |
| Colors, shape | Header, button, text, paper and page color. Corners 0, 4, 8 or 12 px. Header in color, white, or with a banner picture |
| Email wording | For each of the four emails: subject, heading, message, button text. Blanks: `{name}`, `{site}`, `{grade}`, `{score}`, `{summary}`, `{company}` |
| Email end | Sign-off (name and role), footer, postal address, up to 6 social links |
| Report | Introduction, order of the parts, a button with a link, browser icon, link preview picture |
| Link | Password, last day, and whether files can be downloaded from it |
| Sending address | An address at the team's own domain, once its DNS records are found |

The four emails: `report` (a client's new report), `start` (confirm an audit), `ready` (the audit is ready), `hear` (confirm an address for audit requests).

## Rules

- A branded email or page never names climbOS or Claude. One exception: while a team has no working address of its own, the links and fonts in its emails are on climbos.app, so that name stands in those addresses and in the browser's address bar. With its own address, reports, the audit pages, the link that stops emails and the fonts are all there.
- On a team's own address nothing else of climbOS answers, and only that team's links open.
- What a stranger types into an audit request is stripped of everything a mail app would open as a link, in any script. Only a plain website name stays, as what the audit is about.
- Always there, whatever a team sets: the line that the visitors are simulated, "Stop these emails" in client emails, and why someone got an email.
- A team that changes nothing sees what it sees today. `branding.on` off means today's behavior too.
- Words on a color are black or white, whichever reads better. The page says so when a chosen pair has less than 4.5:1.
- Gmail and Outlook ignore web fonts, so every font has a named fallback (Georgia, Arial or Courier New). Shared pages, PDFs and files carry the font inside them and fetch nothing.
- Typed words are plain text and always escaped. An unknown blank stays as typed. A blank without a value takes the space before it with it.
- A wrong password never says whether the link exists beyond that it asks for one. Ten wrong tries an hour for one visitor, and 60 for one link. Pictures of a guarded link are guarded too.
- The email about a report whose link has a password says nothing the report found: no grade, score or headline, also where a team's own words have a blank for them. It says that the page asks for a password.
- After its last day a link answers like one that was turned off.
- A team proves that a domain is its own with a TXT record before anything is made for it at Resend. Until then it is in nobody's way. Whoever proves it last gets it, unless it already works for another team.
- An email that may have gone out is tried again from the same address only, so nobody gets it twice.
- Mail goes from the team's address only while its domain is verified. If that ends, it goes from climbOS's address again and the team's admins are told once.
- Only owners and admins change branding. Members and viewers see it.

## Approaches

1. **Set choices with a live preview** (chosen). Works in every mail app, and one look serves emails, pages, PDFs and slides.
2. A drag-and-drop email builder. Freer, but free layouts break in Outlook, and reports would still need a second system.
3. Only a wide logo and a font. Quick, and not the full control that was asked for.

## The page

Settings > Branding. Choices on the left in groups (Logos, Fonts, Colors and shape, Emails, Shared reports, Links and address), a preview on the right that follows every change: Email, Shared report or PDF; computer or phone; light or dark. Under 1024 px the preview sits above and stays small. Everything saves by itself. "Send me a test" sends the email in the preview to the person's own address. The preview is made by the same code that makes the real email and page.

## Not now

Different looks for different clients, HTML of one's own, and translations of a team's own wording.
