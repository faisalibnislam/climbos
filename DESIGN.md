---
name: climbOS
description: A calm, light growth workspace for small businesses, where nothing goes live without the owner's yes.
colors:
  shell: "#f2f2f0"
  sidebar: "#f7f7f5"
  surface: "#ffffff"
  surface-2: "#fafaf8"
  fg: "rgb(22 24 21 / 0.92)"
  fg-2: "rgb(22 24 21 / 0.64)"
  fg-3: "rgb(22 24 21 / 0.54)"
  line: "rgb(22 24 21 / 0.07)"
  line-2: "rgb(22 24 21 / 0.10)"
  line-3: "rgb(22 24 21 / 0.16)"
  hover: "rgb(22 24 21 / 0.04)"
  press: "rgb(22 24 21 / 0.07)"
  lime: "#c3ef88"
  lime-hover: "#b3e273"
  lime-ink: "#1e2719"
  lime-soft: "#eef9dd"
  leaf: "#94c256"
  pine: "#2f3c29"
  sage: "#4d6043"
  sage-soft: "#f0f3ec"
  amber: "#725506"
  amber-soft: "#fbf0c4"
  red: "#a12f4b"
  red-soft: "#fbe1e6"
  blue: "#2f6670"
  blue-soft: "#e8f2f3"
typography:
  site-hero:
    fontFamily: "Reckless Neue, Georgia, serif"
    fontSize: "76px"
    fontWeight: 400
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  site-display:
    fontFamily: "Reckless Neue, Georgia, serif"
    fontSize: "52px"
    fontWeight: 400
    lineHeight: 1.12
    letterSpacing: "-0.02em"
  site-headline:
    fontFamily: "Reckless Neue, Georgia, serif"
    fontSize: "30px"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  site-title:
    fontFamily: "Reckless Neue, Georgia, serif"
    fontSize: "22px"
    fontWeight: 500
    lineHeight: 1.27
    letterSpacing: "-0.015em"
  site-lede:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.56
    letterSpacing: "-0.005em"
  figure:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.02em"
    fontFeature: "\"tnum\", \"cv11\", \"ss01\""
  page-title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  section-title:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.43
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.55
  ui:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  meta:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
  caption:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.3
  code:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  tiny: "4px"
  chip: "6px"
  control: "8px"
  card: "10px"
  panel: "12px"
  full: "9999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
  "16": "64px"
components:
  button-primary:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.lime-ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.lime-hover}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  button-ghost:
    textColor: "{colors.fg-2}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 10px"
  button-destructive:
    backgroundColor: "{colors.red}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
    height: "32px"
  button-large:
    rounded: "{rounded.control}"
    height: "40px"
    padding: "0 16px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    typography: "{typography.ui}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "16px"
  app-panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
  tag:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.fg-2}"
    typography: "{typography.meta}"
    rounded: "{rounded.chip}"
    height: "20px"
    padding: "0 6px"
  tag-good:
    backgroundColor: "{colors.lime-soft}"
    textColor: "{colors.sage}"
  tag-warn:
    backgroundColor: "{colors.amber-soft}"
    textColor: "{colors.amber}"
  tag-bad:
    backgroundColor: "{colors.red-soft}"
    textColor: "{colors.red}"
  tag-info:
    backgroundColor: "{colors.blue-soft}"
    textColor: "{colors.blue}"
  count-badge:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.lime-ink}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    height: "16px"
  tab:
    textColor: "{colors.fg-2}"
    typography: "{typography.ui}"
    height: "36px"
  tab-active:
    textColor: "{colors.fg}"
  segmented-track:
    backgroundColor: "{colors.surface-2}"
    rounded: "{rounded.control}"
    height: "32px"
  segmented-thumb:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.chip}"
  popover:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.control}"
  dialog:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
    padding: "20px"
  tooltip:
    backgroundColor: "{colors.fg}"
    textColor: "{colors.surface}"
    typography: "{typography.meta}"
    rounded: "{rounded.chip}"
    padding: "6px 8px"
---

# Design System: climbOS

This file is the design contract for the climbOS web app (`apps/web`): the signed-in workspace, the staff admin console and the public site with sign-in and onboarding. Tokens in the frontmatter are normative. `apps/web/src/app/globals.css` must match them, and the "Changes from today" section at the end lists every value that moves.

## Overview

**Creative North Star: "The Quiet Foreman"**

climbOS does a lot of work for a small business owner: it audits the site, finds leads, drafts emails, plans posts and spends ad money. Then it stops and asks before anything goes live. The interface should feel like a calm, competent foreman's clipboard. It is light, orderly and plainly written, and it always shows two things clearly: what is waiting for your yes, and what happened after you said it. It is not a cockpit and not a marketing toy.

The identity stays as it is: the climbOS logo, the lime call-to-action on near-white grey surfaces, sage for "good" and for links, and hairline borders instead of heavy shadows. What changes is the craft around it. There is now a real type scale where there used to be 575 arbitrary sizes, one spacing rhythm, readable secondary text, one style each for tabs, tags and segmented controls, empty and loading states that tell you what to do next, and motion that confirms what you did without slowing you down.

The surface mode of the app and admin is **Operate**: scanability, consistency and the owner's real usage scene come before expression. The brand shows in precise details: the lime primary, the sage focus ring, the calm figures. The public site is **Persuade**. Its header and hero are deep green (`.theme-dark`) fading through lime to a white page (`.theme-light`), with lime-ink text. The headline types itself, and the product is shown in four large animated examples (`components/site/demos.tsx`): hand-made HTML in the app's light theme, played by one clock each (`playhead.ts`) only while on screen, with a pause button, and still at their finished state with reduced motion.

**Key Characteristics:**
- Light and calm: three grey levels (shell, sidebar, surface), hairline borders, shadows only on things that float.
- One lime action per view. Lime means "do the next thing" and nothing else.
- Plain words. Every page explains itself in one line, and every empty state names the next step.
- Approval-first: anything that sends, publishes or spends is shown as a reviewable card before it happens.
- Dense but breathable: 13px UI text on a 4px grid, 24px page gutters, 24px between sections.
- Native browser UI never shows. Every select, date, checkbox, confirm and tooltip is a climbOS control.

## Colors

Near-monochrome warm greys with one bright lime for action and a muted sage family for success, links and focus. Status colours are soft washes with dark ink, never saturated fills.

### Primary
- **Spring Lime** (`lime`): the fill of the one primary button on a view, the unread count badge, the selected checkbox and the "on" switch. Always carries `lime-ink` text. Never used as text colour or as a large background.
- **Lime Hover** (`lime-hover`): primary button hover and pressed fill.
- **Lime Ink** (`lime-ink`): text and icons on lime (11.8:1).
- **Lime Wash** (`lime-soft`): selected choice tiles, the "good" tag background and the active plan or approval highlight.

### Secondary
- **Sage** (`sage`): links, "good" text, the **focus ring** (changed from leaf, see Accessibility), positive deltas and chart emphasis. 6.3:1 on lime-soft.
- **Leaf** (`leaf`): brand mark green for non-text marks only: progress fills, chart lines, sparklines and status dots. It is 2.1:1 on white, so never use it for text or as the only cue for state.
- **Pine** (`pine`): reserved for the brand. Use it in the dark logo lockup and on the site's dark footer band if one is added. It is not a UI colour.
- **Sage Wash** (`sage-soft`): quiet positive callouts.

### Neutral
- **Shell** (`shell`): the canvas behind the app panel and the public-site band colour.
- **Sidebar** (`sidebar`): the sidebar background and the admin console sidebar.
- **Surface** (`surface`): the app panel, cards, popovers and dialogs.
- **Surface 2** (`surface-2`): sunken areas such as table headers, segmented-control tracks, "coming soon" boxes, code and CSV examples, and calendar out-of-month days.
- **Ink** (`fg`, 92%): primary text, headings, figures and table cell values.
- **Ink 2** (`fg-2`, **64%, was 58%**): secondary text such as page descriptions, helper text, metadata and inactive tabs. It is 5.3:1 on white and 5.1:1 on shell, so it passes AA everywhere.
- **Ink 3** (`fg-3`, **54%, was 42%**): placeholders, disabled labels, icons, empty-cell dashes and separators. It is 3.9:1, so it is non-text or large text only. **Never use it for sentences people need to read.**
- **Lines** (`line` 7%, `line-2` 10%, `line-3` 16%): `line` for card borders and row dividers, `line-2` for control borders, `line-3` for hover borders and the checkbox outline.
- **Hover / Press** (`hover` 4%, `press` 7%): row and ghost-button hover and pressed washes.

### States
| Role | Text | Wash | Use |
|---|---|---|---|
| Good | `sage` | `lime-soft` | Connected, opted in, approved, up-is-good deltas |
| Warning | `amber` | `amber-soft` | Needs attention, coming soon banners, waiting |
| Bad | `red` | `red-soft` | Errors, failed, down-is-bad deltas, destructive |
| Info | `blue` | `blue-soft` | Waiting for approval, neutral system notes |
| Neutral | `fg-2` | `hover` | Draft, not verified, counts |

Deltas take their colour from meaning, not direction. A falling "average place in Google" is good, so it shows in sage.

### Data visualisation
Series 1 uses `leaf` for the line and a `lime-soft` area. The comparison period uses `fg-3` dashed. Categorical series, in order: `sage`, `blue`, `amber`, `red`, then `fg-3`. Axis labels are `meta` in `fg-2`. Gridlines are `line`.

### Named Rules
**The One Lime Rule.** At most one lime-filled control is visible per view region (page header, dialog, card). If two actions compete, one becomes secondary.

**The Readable Grey Rule.** Text a person must read is `fg` or `fg-2`. `fg-3` is for placeholders, icons, dashes and disabled states only.

**The Meaning Colour Rule.** Status colour follows meaning (good or bad for the business), never the arithmetic sign.

## Typography

**Body font:** Inter (`--font-inter`), with stylistic sets `cv11` and `ss01` and tabular figures wherever numbers line up.
**Public site titles:** Reckless Neue (`font-display`, loaded by the site layout as `--font-reckless`) for every `site-hero`, `site-display`, `site-headline` and `site-title` heading. Never in the app; numbers stay Inter.
**Code font:** JetBrains Mono, only for code, URLs, CSV examples and API keys. It is **no longer used for figures** (see Changes).

**Character:** one family, set tight and confident at the top of the scale and quiet at the bottom. Hierarchy comes from size and weight steps, never from colour accents inside a heading.

### Hierarchy
| Token | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| `site-hero` | 76/80 (46/50 under 640px) | 400 | -0.025em | Public home H1 only (Reckless) |
| `site-display` | 52/58 (34/40 under 640px) | 400 | -0.02em | Public section heads and other public H1s (Reckless) |
| `site-headline` | 30/36 (24/30 under 640px) | 400 | -0.015em | Public sub-heads (Reckless) |
| `site-title` | 22/28 | 500 | -0.015em | Public step, feature and list titles (Reckless) |
| `site-lede` | 18/28 | 400 | -0.005em | Public subtitles and paragraphs |
| `figure` | 28/31 | 600 | -0.02em, tnum | Stat tile values, health score, run totals |
| `page-title` | 22/28 | 600 | -0.02em | App and admin page titles (H1). Was 20px |
| `title` | 16/22 | 600 | -0.01em | Dialog titles, detail-page subheads, empty-state titles |
| `section-title` | 14/20 | 600 | 0 | Card and section headings. Replaces 13px medium |
| `body` | 14/22 | 400 | 0 | Page descriptions, readable paragraphs, approval previews |
| `ui` | 13/19 | 400 or 500 | 0 | Controls, tables, nav, buttons (500), labels (500) |
| `meta` | 12/17 | 400 | 0 | Helper text, timestamps, table sub-lines, tags |
| `caption` | 11/14 | 500 | 0.01em | Count badges, kbd, chart ticks. Never body copy |
| `code` | 12/18 | 400 | 0 | URLs, CSV samples, keys |

Line length: readable text stops at 72ch (`max-w-[72ch]`). Page descriptions are one line and truncate with a tooltip if the viewport is too narrow (see Page header).

### Named Rules
**The Named Sizes Rule.** Only the eleven tokens above exist. Arbitrary `text-[Npx]` classes are banned outside the landing-page blocks that render customers' own pages.

**The Single Voice Heading Rule.** No two-tone headlines and no single accented word. The home H1 is one colour.

**The Sentence Case Rule.** Labels, buttons, tabs and headings are sentence case. Never use all caps. The Puck editor's all-caps group labels ("SECTIONS") get restyled too.

## Layout

### Grid and spacing
Everything sits on a **4px grid**, using these spacing tokens: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64.

| Rhythm | Value |
|---|---|
| Page gutter (app panel inner) | 24px from 768px up, 16px below |
| Page header | 24px top, 16px bottom, divider below. Tabs sit flush on the divider |
| Between sections | 24px |
| Between cards in a grid | 12px |
| Card padding | 16px (compact lists use 12px rows with 16px side padding) |
| Field stack | 16px between fields, 6px label to control, 4px control to helper |
| Inline control gap | 8px |
| Table row | 44px default, 36px dense (admin), cells 12px x 16px |

### App shell
- **Bar:** since the Hillside redesign the signed-in app has no sidebar. A 56px bar (40px in the Mac app, clear of the window buttons) holds Websites, Problems, People, Schedules, Find, notifications, New test and the team menu. Rules in `docs/hillside/design.md`. Where this guide still says sidebar, read bar. Admin keeps its own layout.
- **Hill:** pages that open a story start with `HillScene` (`apps/web/src/ui/hill.tsx`). Its headline is Reckless; figures and tables stay Inter Variable.
- **App panel:** white `surface` with `rounded.panel` (12px), inset 8px from the shell with a hairline border. **Below 640px the panel goes full-bleed**: no inset, no radius, no border. This gives back 16px of width.
- **Content width:** data pages (tables, boards, calendars) use the full panel. Dashboards and lists cap at **1200px** and centre. Forms and settings cap at **720px**, left-aligned under the header. Readable text caps at 72ch. Today some pages cap at about 530px and others at full width. One rule replaces that.
- **Two-column pages** (main plus a rail, e.g. plan item, company, outreach): rail 320px, gap 24px. The rail stacks under the main column below 1024px.

### Breakpoints (layouts must hold at 1024, 1280, 1440 and 390)
| Width | Rules |
|---|---|
| 1440 | Content caps apply, so nothing stretches past 1200px except data views. Stat grids max 4 across |
| 1280 | The baseline design width. Every page is designed here first |
| 1024 | Sidebar at 224px. Rails stack. Tables drop priority-3 columns (see Data table). Multi-field rows wrap to 2 columns, never 4 |
| 768 | Sidebar becomes the top bar. Two-column forms become one column |
| 390 | Full-bleed panel. Tabs scroll horizontally with an edge fade. Toolbars collapse to search plus a "Filters" button. Stat tiles become a 2-up grid. Tables become stacked row cards. Hit targets are at least 44px |

### Named Rules
**The No Orphan Rule.** Grids pick a column count that divides the item count: 4 tiles are 4 or 2 across, never 3 plus 1.

**The One Line Description Rule.** Every page description fits on one line at 1280px (about 110 characters at most). Anything longer belongs in the page body or an info tooltip.

**The Fits At 1024 Rule.** No control, table cell or field is clipped at 1024px. Rows of fields reflow instead of shrinking their inputs below 160px.

## Elevation & Depth

Flat by default. Depth comes from the three grey levels (shell, then sidebar, then surface) and hairline borders. Shadows appear only on things that float above the page, or as a brief response to state.

### Shadow Vocabulary
- **xs** (`0 1px 2px rgb(0 0 0 / 0.05)`): primary and secondary buttons only.
- **sm** (`0 1px 2px rgb(0 0 0 / 0.04), 0 2px 8px rgb(0 0 0 / 0.04)`): an interactive card on hover, and the segmented thumb.
- **md** (`0 4px 12px rgb(0 0 0 / 0.08), 0 0 0 1px rgb(0 0 0 / 0.06)`): popovers, menus, selects, date pickers, tooltips and toasts.
- **lg** (`0 16px 48px rgb(0 0 0 / 0.14), 0 0 0 1px rgb(0 0 0 / 0.06)`): dialogs, the command palette and sheets.
- **Scrim:** `rgb(22 24 21 / 0.32)` behind dialogs and sheets (was `bg-black/25` and `bg-black/30`).

### Named Rules
**The Flat Card Rule.** Cards have a border and no shadow at rest. Interactive cards gain `line-3` border plus shadow `sm` on hover. They do not lift (no translate).

**The No Card In Card Rule.** A card never sits inside another card. Inside a card, group with a divider or a `surface-2` inset, not another bordered box.

## Shapes

The corner scale matches `feat/ui-controls`, and **12px is the maximum anywhere**:

| Token | Radius | For |
|---|---|---|
| `panel` | 12px | App panel, dialogs, sheets, command palette, sign-in and onboarding cards, the site mock frame |
| `card` | 10px | Cards, table frames, stat tiles, choice tiles, the approval card |
| `control` | 8px | Buttons, inputs, select triggers, popovers, menus, toasts, segmented track |
| `chip` | 6px | Tags, menu items, segmented thumb, tooltip, kbd-sized keys, inner preview boxes |
| `tiny` | 4px | Checkboxes, focus ring on links, tiny marks |
| `full` | 9999px | **Only** avatars, status dots, switches, count badges and progress-bar ends |

Tailwind's `rounded-sm/md/lg/xl/2xl+` map to 6/8/10/12/12 so old classes cannot exceed 12px. New code uses the named tokens (`rounded-card`, `rounded-control`).

### Named Rules
**The Nesting Rule.** An inner corner is never rounder than its container. A rough guide: inner radius = outer radius minus the padding between them, never below 4px. A 10px card holds 8px controls and 6px tags.

**The Pill Restraint Rule.** Pills (full radius) are for avatars, status dots, switches and count badges. Buttons, tags, chips, filter chips, suggestion chips and tabs are never pills.

**The Hairline Rule.** Borders are 1px `line` tokens. No 2px borders except the 2px focus ring and the active tab underline.

## Components

Component code lives in `apps/web/src/components/ui.tsx` plus `components/ui/*` (from `feat/ui-controls`). Every page uses these. A page that hand-rolls one of them is a defect.

### Icons
- **One set: Font Awesome 7 Sharp Regular** (family `sharp`, style `regular`, weight 400), from the owner's Font Awesome Pro+ licence. No other icon set, no hand-drawn icon SVGs and no emoji as icons. Every icon is a component from `apps/web/src/components/icons.tsx` (`IconHome`, `IconChevronDown`, ...); pages never inline an icon `<svg>`.
- **Licence:** Font Awesome Pro, licensed to the owner. Embedding it in the climbOS app and on climbos.app is allowed. The icon paths live only in this private repository: never publish the pack, `icons.tsx` or the paths anywhere public (a public repo, a gist, a package, a public CDN). If the repository ever goes public again, the icons have to come out first.
- **Not icons**, so they stay hand-drawn: the climbOS logo (`climbos-logo*.svg`, `logo.tsx`), chart marks, sparklines, effect bars, progress rings, the `Spinner`, landing-page template thumbnails, and a brand's own mark where it stands for that brand (the multicolour Google "G" on Sign in with Google).
- **No brand icons** (FA Brands or otherwise) except to represent that brand itself, such as a "Connect Google" row.
- **Sizes:** 16px is the default box (nav, `md` and `lg` buttons, icon-only buttons and table row actions, inputs, banners, menu items, the 40px empty-state tile). 14px (`size-3.5`) in dense places: `sm` buttons with a label, stat tile labels, inline status, copy buttons, the inline field error. 12px (`size-3`) only for the switcher's up-down chevrons. 20px for the assistant launcher. Size with a `size-*` class or `width`/`height`; never scale an icon with font size. Each glyph keeps its own aspect ratio, centred in a square box, and icons never shrink in a flex row, so an icon-only button stays centred.
- **Optical size:** FA glyphs fill the whole em. Where that reads heavy next to 13px text (chevrons), the mapping draws the glyph at 75% inside the same box (`"scale": 0.75`), so call sites keep one size token.
- **Colour:** always `currentColor`, set by the parent's text colour. `fg-3` for decorative icons (leading icons in fields, empty-state tiles, dropdown chevrons), `fg-2` for ghost buttons and inactive nav, `fg` when active or on hover, and a tone (`leaf`, `amber`, `red`, `blue`) only for status. On lime, `lime-ink`.
- **Accessibility:** icons are `aria-hidden`. An icon-only button has an `aria-label` and a `Tooltip` with the same words (no `title=`).
- **Adding an icon:** find the FA name by meaning in the pack's `metadata/icon-families.json` (its `search.terms` and `label`), check it has a `sharp` `regular` glyph, add `"IconName": "fa-name"` to `apps/web/scripts/fa-icons.map.json`, then run `pnpm --filter @climbos/web icons "<path to fontawesome-pro-plus_v7.3.0_desktop.zip or its metadata/icon-families.json>"` (or set `FA_METADATA`). It rewrites `icons.tsx`; commit both files. The pack is read as data only, and builds never need it. `apps/web/src/components/icons.test.tsx` checks every icon in the map renders with a viewBox and `currentColor`.

### Buttons
- **Character:** compact, solid, quick to respond.
- **Sizes:** `sm` 28px, `md` 32px (default in the app), `lg` 40px (public site, onboarding, sign-in, empty-state CTAs on first-run pages). Padding is 10px (sm), 12px (md) or 16px (lg). Icon-only buttons are square with the same height. Text is `ui` at weight 500.
- **Hierarchy:** `primary` (lime, one per region). `secondary` (surface with a `line-2` border and shadow xs) for every other action. `ghost` (fg-2 text, hover wash) for toolbar and row actions. `danger` (red text on surface) opens a confirmation. `destructive` (solid red) appears only inside that confirmation. `dark` is retired. A link styled as a button is a button.
- **States:** hover changes the fill or border in 120ms. Press is `scale(0.97)` in 120ms with the custom ease-out (replacing `translate-y-px`). Focus shows the sage ring. Disabled uses 45% opacity with no shadow and keeps its own colour (no lime-tinted disabled state that reads as active). A pending state keeps the label, adds a 14px spinner on the left and keeps the button's width.
- **Labels** say exactly what happens: "Approve and send", "Find businesses", "Add to list". Never use "Submit" or "OK", and never append an arrow to text.

### Page header
Title (`page-title`), then a one-line description (`body`, fg-2), with actions on the right (one primary at most; secondary actions grouped in a "More" menu when there are more than two). Section tabs attach directly to the header divider. A breadcrumb appears only on detail pages, above the title, as "Leads / Companies" in `meta` with links. On detail pages the header shows the object's name, its status tags and its actions. That replaces the separate "Companies /" crumbs and bare H2s used today.

### Section card
Border `line`, radius `card`, padding 16. The header row has a `section-title`, an optional `meta` description (one line) and right-aligned ghost actions. The body follows. Lists inside a card run edge to edge with dividers. One rule ends the guesswork: **a section is a card only when it holds a distinct object or form**. Plain lists on a page sit directly on the panel.

### Data table
- **Frame:** a card frame with a `surface-2` header row (`meta`, weight 500, fg-2, sentence case), 44px rows and dividers in `line`.
- **Toolbar** (above the frame, one row): search input (240px), then a "Filters" button that opens a popover with the filter fields and shows an active-filter count badge. Active filters show as removable tags under the toolbar. The sort menu goes on the right, with the page's primary action at the far right. This **replaces** today's rows of seven loose inputs and a separate "Filter" submit.
- **Selection:** a checkbox column (custom Checkbox, 24px hit area). Selecting rows slides in a **bulk action bar** that is sticky at the bottom of the panel: "3 selected", the actions, and "Clear". It is not a permanent bar with disabled buttons.
- **Cells:** primary text in `ui` weight 500 with a `meta` sub-line. Numbers are right-aligned with tabular figures. An empty value is an `fg-3` dash. Row actions sit in a trailing ghost icon button with a menu ("...") so they never push the table wider.
- **Column priority:** each column is marked P1, P2 or P3. Below 1280px P3 columns hide. Below 768px the table renders as stacked row cards (primary text, two key facts, and the action menu).
- **Counts:** the frame header shows "24 companies". Paging or "Load more" sits under the frame.

### Stat tile
A card (radius `card`, padding 16) with a label (`meta`, fg-2, optional 14px icon), the value (`figure`, Inter tabular), and an optional delta tag and sparkline (32px tall). It is clickable when it leads somewhere, using the hover rule from Elevation. **Only numbers go in stat tiles.** Text facts such as the website belong in the page header or a details list. Grids follow the No Orphan Rule. On first run with no data, hide the tiles and show the first-run empty state instead of a row of zeros.

### Details list (label/value)
A two-column `dl`. The label is `meta` fg-2 (120px column) and the value is `ui` fg. Rows are 32px, with dividers only between groups. Use it in right rails (plan item, company, admin workspace). Values are sentence case ("Medium", not "medium").

### Empty state
Three kinds, each with a 40px icon tile (radius `control`, `surface-2`), a `title`, one or two lines of `body` fg-2 (max 48ch), and an action:
1. **First run** (nothing exists yet): explains the value in one sentence and has **one primary button** that starts the job ("Check my website", "Find businesses"). There are no other CTAs on the page for the same action.
2. **No results** (filters returned nothing): "No companies match these filters", with a secondary "Clear filters" button. **Never shown before the person has searched.** Before a search, show the search prompt or a sample instead.
3. **All done** (queue cleared, e.g. Approvals): a calm confirmation ("Nothing waiting. climbOS will ask when something's ready.") with no action.
Empty states sit inside the area that will hold the content (the table frame or the list card), not floating below a form.

### Loading and skeletons
- Route loading keeps the **shell and the sidebar** in place. Only the panel content shows a skeleton. Today, switching workspace blanks the whole app.
- Skeletons copy the page's real layout (header, tabs, toolbar, rows) using `hover`-coloured blocks with the matching radii. The shimmer is a 1.6s linear gradient sweep, not `animate-pulse`. Reduced motion shows static blocks.
- Show nothing for loads under 300ms, then the skeleton. Inline async (buttons) uses the button pending state. Work that takes more than 3s uses the progress panel.

### Progress panel (jobs)
The existing `JobProgressPanel` and `PendingProgress` stay as they are, with polish. It is a card with the job title (`section-title`), the elapsed time (`meta`, tnum, right), a 6px bar (`full` radius, leaf fill, `hover` track), the current stage (`ui`) and the detail (`meta` fg-2), and the stage history as a checklist (done: sage tick; current: leaf dot with a 2s opacity breath, **not `animate-ping`**; next: an outlined dot). The bar width eases with ease-out over 600ms. Finished states hand over to the result with a short fade and a success line. Failures show the error in plain words with "Try again".

### Run screen ("Make it happen")
Built on `feat/make-it-happen`. These rules apply on top of that work:
- One column, at most 720px wide. At the top: the goal in the person's words, and the plan as numbered steps. These are numbered because they really are a sequence.
- Each step is a row: a status dot, the step name (`ui` 500), what it touched ("Found 40 companies") and a time. The current step expands to show the progress panel.
- Anything that will send, publish or spend appears inline as an **approval card** (below) with Approve or Edit. The run waits visibly at that step ("Waiting for your yes").
- The finish state shows a summary card listing the results with links (lists made, drafts waiting) and one primary next step.
- No confetti. Completion is confirmed by a single 200ms check-mark draw on the summary.

### Approval card
This is the product's signature component.
- **Header:** what will happen, in one verb-first line ("Send 2 emails to 14 opted-in people"), a type tag ("Journey"), and who asked and when (`meta`).
- **Body:** a real preview in a `surface-2` inset (radius `chip`). Emails render subject (`ui` 500) and body (`body`) with merge fields shown as tags ("First name"), not raw `[First name]`. Posts render per channel, and pages as a thumbnail. Long previews collapse after 6 lines with "Show all".
- **Footer:** "Approve" (primary, with a verb such as "Approve and send"), "Edit" (secondary) and "Reject" (ghost). Rejecting asks for an optional reason in a small popover.
- **States:** approved shows a sage tag "Approved by Faisal, 12:03" and collapses. Rejected shows a neutral tag. Each card has a link back to the source object.
- The Approvals page lists cards grouped by type, with bulk "Approve all 3" only when every item is the same low-risk type.

### Form field and inline error
Label (`ui` 500) above the control. Helper text (`meta` fg-2) sits under the control. The error replaces the helper in `red` with a 14px alert icon, and the control border turns red with a soft red ring (from `feat/ui-controls` `form-validation`). Required fields are not starred. Optional fields say "(optional)" in the label. Field rows use the grid: 2 columns at 720px and up, 1 column below. **Never 4 fields in a half-width card** (the Customer insights bug). Settings fields autosave (see Settings).

### Settings and autosave
Built on `feat/settings`. Settings pages have no Save buttons. Each field saves 600ms after the last change, or on blur or toggle. A quiet status appears at the field's right ("Saving...", then "Saved" in sage for 2s, or "Couldn't save. Try again" in red). Destructive settings stay behind a confirmation. This rule also covers workspace-level preferences found on other pages: outreach "New people a day", "Pause outreach", lead scoring and the ad cap currency.

### Tags vs badges vs dots
- **Tag** (`chip` radius, 20px, `meta`): a status or category on an object ("Draft", "Opted in", "Quick"). It uses the tones from the States table. Not clickable.
- **Filter tag** (`chip` radius, 24px, with a remove x): an active filter or picked value. It is clickable.
- **Suggestion chip** (`chip` radius, 28px, secondary button style): a quick-pick prompt such as the Ask climbOS suggestions. It is a button, so not a pill.
- **Count badge** (`full` radius, 16px, `caption`): unread or waiting counts on nav items and the bell.
- **Status dot** (`full`, 6px or 8px): live, connected, unread or health. Always paired with a text label somewhere nearby.

### Segmented control
Use it for switching a **view of the same data** (Month/Week, 30/90/365 days, What they say/What they do, Companies/People). The track is `surface-2` with radius `control` and 2px padding. The thumb is `surface` with radius `chip`, shadow sm and fg text, while inactive options are fg-2. The thumb slides on transform in 200ms with ease-in-out. At most 4 options, and it is never used for navigation. **This replaces** the dark-filled toggles (Import, Duplicates, Find sources, "All companies") and the boxed tab look on Forecast and Demo requests.

### Tabs
Use them for **navigation between sections of a page or area** (Leads tabs, admin workspace tabs, Forecast metrics). There is one style: `ui` text in fg-2, with the active tab in fg and a 2px `fg` underline flush with the header divider. The underline slides between tabs in 200ms with ease-in-out, but jumps on keyboard arrows. Under 768px the tabs scroll horizontally with a 24px fade at the overflowing edge. Hidden routes such as "Scoring" and "Duplicates" either become tabs or are reached from a page action, and the parent tab stays active while you are there.

### Toasts
From `feat/ui-controls`. They appear bottom-right on desktop and bottom-centre on mobile, stacked, 360px wide, radius `control`, shadow md. They are for **results of actions that leave the screen or happen later**: "Added 12 companies to Dentists Leeds" with an Undo action. Use the same verb as the button. They auto-dismiss after 5s, and the timer pauses on hover or when the tab is hidden. Errors that need action stay inline, not in a toast.

### Dialogs and confirmations
From `feat/ui-controls` `confirm.tsx`; this replaces all eleven `window.confirm` calls. The dialog is centred, 440px wide (560px for forms), radius `panel`, padding 20, with shadow lg and the scrim. The title is `title`. The body says what will happen and whether it can be undone. Buttons are right-aligned: Cancel (secondary), then the action. Irreversible deletes (erase person, delete company, delete workspace) use `destructive` and name the object. Erasing a person also requires typing the name.

### Menus, selects, comboboxes and date pickers
From `feat/ui-controls`. The surface is `popover` (radius `control`, shadow md, 4px inner padding). Items are 32px with radius `chip` and a `hover` highlight. The popover scales from its trigger (`transform-origin: var(--transform-origin)`). Trigger chevrons sit 10px from the right edge, which fixes the "arrow pushed too far right" complaint. Dates show as "30 Nov 2026" in the trigger, with a calendar popover and typed entry. Time uses a 15-minute list plus typed entry.

### Right-click menus and the Mac app feel
climbOS on the Mac is a Mac app, not a web page (`apps/web/src/desktop/shell/app-feel.ts`, installed by the desktop bundle's root layout; the web build on climbos.app is unchanged). The rules:
- **No web view menu** (Reload, Back, Inspect Element) in the release app. Text fields keep the native Cut / Copy / Paste menu, selected text keeps Copy and Look Up, links get climbOS's link menu ("Open" for a page in the app, "Open in browser" for anything else, through the shell's opener and never inside the window, then "Copy link"; email and phone links get "Copy email" / "Copy phone"), and everywhere else nothing. climbOS Dev keeps the web view menu with Inspect Element where climbOS has no menu of its own, and Option-right-click shows it anywhere.
- **Every row and record with actions has a right-click menu at the pointer**, with the same items as its "⋯": pass `contextMenu="row"` (or `"record"`) to the row's `DropdownMenu`. A row with no "⋯" gets a `ContextOnlyMenu` (in `DataTable` through `rowMenu`) built from the row's own links, buttons and runs. Rows are marked `data-context-row` (`DataTable` does it when there is a menu), record headers `PageHeader record`. Never write a second list of actions for the right-click: reuse the "⋯" or the row's own handlers.
- **Inside a multi-row selection** a right-click offers the bulk actions (a `ContextOnlyMenu kind="bulk"`, which `ManualRunButtons contextMenu` and the selection bars render); a row outside the selection acts on that row alone.
- **Copy items** ("Copy email", "Copy phone", "Copy LinkedIn") go in row and record menus wherever the row shows the value (`CopyMenuItem`; nothing for a blank value).
- **Keyboard:** the Menu key or Shift+F10 opens the focused row's or record's menu; arrows, type-ahead and Escape work as in every menu, and focus goes back to the row.
- **No selecting chrome:** buttons, nav, tabs, labels, table headers, chips and toolbars can't be highlighted by dragging. Content can: table cells, record fields (`dd`), paragraphs and list items (notes, messages, assistant answers), code, every `CopyValue`, and anything marked `data-selectable` or `select-text`. A new content block that isn't one of those gets `data-selectable`; a new chrome element that isn't a button, tab or label gets `data-chrome`.
- **No dragging images or links out** (icons, logos, avatars, links). A real drag feature sets `draggable="true"`, and file drop zones are unaffected.
- **Open a web page in one click:** every website, LinkedIn or other social profile, and source or evidence link shown with Copy also gets an ↗ beside it (`CopyValue open={url}`; `OpenMenuItem` in menus). It shows on hover and keyboard focus like Copy, has a Tooltip and aria-label ("Open bombardier.com in your browser"), opens only http/https (a bare domain becomes https://) in the Mac's default browser through the shell's opener (`lib/open-external.ts`, never the climbOS window; a new tab on the web), and never appears for emails. The value's own text keeps its own action (a row's name still opens the climbOS record). Any click on a link to another site also opens in the browser. A company known only by its domain shows the domain once.
- **No reload, zoom or back-swipe:** ⌘R, ⌘⇧R, F5, ⌘+ / ⌘− / ⌘0 (climbOS has no text size of its own), pinch-zoom and the two-finger back swipe do nothing. climbOS Dev keeps ⌘R and F5. The pointing-hand cursor on buttons stays (owner's choice).

### Tooltips
Use the `Tooltip` component (from `feat/ui-controls`) for icon-only buttons, truncated text and term explanations. It is dark (`fg` on `surface` text), `meta` size, radius `chip` and 240px wide at most. The first tooltip appears after a 500ms delay; adjacent ones then open instantly with no animation. **No `title=` attributes** (26 today). `InfoTip` becomes the Tooltip with a "?" trigger, and the trigger is a 16px circle (circles are fine for an icon-only glyph button).

### Command palette
Radius `panel`, 560px wide, shadow lg, opened with Cmd+K or the sidebar search. Rows are 36px. Groups take `caption` headings. **It opens with no animation** (keyboard, many times a day). The scrim fades in 100ms.

### Notifications popover
It anchors under the bell, 360px wide, radius `control`, shadow md, and scales from the bell's corner. Rows: an unread dot (leaf), the title (`ui` 500), a one-line body (`meta` fg-2) and the time. The footer has "Mark all read" and "See all".

### Workspace switcher
Covered by `feat/settings`. Each workspace row shows the **workspace logo** (24px, radius `chip`; a letter tile on `surface-2` as fallback), the name, and the role in `meta`. The trigger shows the same logo. "New workspace" and "All workspaces" sit under a separator.

### Choice tiles
Use them for picking one option with a description (onboarding business type, landing-page templates, Find sources). A tile is a card with radius `card` and padding 12. Selected: `lime-soft` fill, `leaf` border, and a check in the corner. An icon is optional, but never colour dots that are outside the palette. They act as radios with arrow-key navigation.

### Banners (inline callouts)
A banner says something about the page or object: "Email sending is coming soon", "Add your postal address before sending". It has a radius `card`, a tone wash, a 16px icon, `ui` text and an optional action button on the right. It sits **inside the content column**, never edge to edge. "Coming soon" feature notices use the neutral tone (`surface-2`) with a "Coming soon" tag, and appear once per page.

### Outreach suite (mailboxes, warm-up, Unibox, campaigns, deliverability)
The owner has committed to a full cold-outreach suite. It **sends only from the customer's own Gmail or Outlook mailboxes** (managed sending stays off until legal review). These patterns are binding for that build. It lives under Leads, in an "Outreach" area with its own sub-tabs: Campaigns, Unibox, Mailboxes and Deliverability.

**Mailbox list with health**
- It is a data table with these columns: mailbox (avatar or provider icon, address, provider), status tag ("Sending", "Warming up", "Paused", "Disconnected"), health score (0-100 figure plus a 48px bar: leaf at 80 and up, amber 50-79, red under 50), daily limit ("32 / 40 today", tnum, with a thin usage bar), warm-up progress ("Day 9 of 21"), and the last issue (`meta`, one line).
- The rotation summary card sits above the table: "4 mailboxes rotate. About 140 emails a day in total." Each mailbox has a "Pause" switch inline.
- Selecting a row opens a 480px **side sheet** (not a new page) with the health breakdown, its warm-up chart, limits as autosaving number fields, and the reconnect action.
- A disconnected mailbox shows a red tag and a single "Reconnect" secondary button in the row. No technical words: say "Gmail needs you to sign in again", never "OAuth token expired".

**Warm-up status**
- Per mailbox, a 21-day step track: 21 small 6px segments, filled leaf for days done and outlined for days to come, with today ringed. Above it, the line "Warming up: 9 of 21 days. Ready to send around 12 Dec."
- A chart pairs "Warm-up emails sent" (bars, `fg-3`) with "Landed in inbox" (leaf line, %).
- States: Warming up (info), Ready (good), Paused (neutral), Needs attention (warn, with the reason in words: "3 warm-up emails landed in spam this week").

**Unibox**
- A three-pane layout at 1280px and up: filters rail (220px: All, Interested, Meeting booked, Not now, Out of office, Unsubscribe, plus per-campaign and per-mailbox filters, each with counts), thread list (360px), and conversation (fills the rest). At 1024px the filters rail collapses into a dropdown. At 390px it shows one pane at a time with a back button.
- **Thread row:** sender name (`ui` 500, bold when unread), company, a one-line snippet (`meta` fg-2), the AI label tag, campaign name (`meta`) and time. The unread dot is leaf.
- **AI labels** are tags in the state tones: Interested (good), Meeting booked (good, with a calendar glyph), Question (info), Not now (neutral), Out of office (neutral), Wrong person (warn), Unsubscribe (bad). A label the AI set shows a small spark glyph and "Set by climbOS". Clicking the tag changes it through a menu, and a person's change removes the spark.
- **Conversation:** messages as cards on `surface`, theirs left-aligned and yours with a `sage-soft` tint. The composer is docked at the bottom. AI-drafted replies appear in the composer as a draft with "Drafted by climbOS. Edit before sending." Sending a reply follows the approval rule set in settings, and if approval is required, "Send" becomes "Send for approval".
- Keyboard: J and K move between threads, E archives, and 1 to 7 set labels. Keyboard actions do not animate.

**Campaign editor with variants (A/B)**
- Campaign detail tabs: Overview, Sequence, People, Schedule and Settings (autosave).
- **Sequence:** a vertical list of step cards ("Step 1: Email, day 0", "Step 2: Email, wait 3 days"). The wait between steps is shown as a connector line with an editable "Wait 3 days" chip.
- **Variants:** inside a step, variants appear as a segmented control "A | B | C | + Add variant" above the editor. Each variant shows its own subject and body. The split is shown as a single stacked bar under the variants ("A 50%, B 50%"), which can be edited.
- After sending starts, each variant shows its results inline (sent, opened, replied, interested, as a row of tnum figures) and the leading variant gets a sage "Leading" tag. It only says "Winner" once the significance rule from Experiments is met.
- Editor: the subject field, the body editor with merge-field tags inserted from a "Personalise" menu, a spintax-free plain editor, and a live preview pane on the right that renders with one real lead's data ("Preview as: Ada Test" select).
- Launch is one primary button, "Send for approval", which creates an approval card with the full sequence preview.

**Deliverability dashboard**
- A header stat row of 4 tiles: Inbox placement %, Bounce rate, Spam complaints and Replies. Each tile has a tone delta and a 30-day sparkline.
- **Domain checks card:** a checklist per sending domain. Each check is a row with a status dot, a plain name and one line on what it means. "Sender check (SPF): passing", "Signature check (DKIM): passing", "Domain policy (DMARC): missing. Ask your web host to add it, and we'll show you what to send them." Technical acronyms appear only in brackets after the plain name.
- A placement chart: stacked bars per day showing Inbox (leaf), Promotions (amber) and Spam (red).
- A blocklist row: "Not on any blocklists we check" (good), or the list name with "What to do".
- Every warning offers one clear next step. A health issue also creates a notification.

**Outreach analytics** (campaign Overview tab): a funnel row of tnum figures with conversion between them (Sent, Opened, Replied, Interested, Meeting), a replies-over-time chart, and a per-step and per-variant table that follows the Data table pattern.

## Do's and Don'ts

### Do:
- **Do** keep one lime primary per region, and make it the verb of the next step.
- **Do** use `fg-2` (64%) for any secondary text people read, and `fg-3` only for placeholders, icons and dashes.
- **Do** use the type tokens and the 4px spacing scale. Pick the nearest token instead of writing `text-[13px]` again.
- **Do** cap dashboards at 1200px and forms at 720px. Let tables and boards use the full width.
- **Do** put every send, publish or spend through an approval card with a real preview.
- **Do** design each empty state with its next action, and keep the sidebar alive while content loads.
- **Do** autosave settings, with a quiet "Saved" confirmation next to the field.
- **Do** check every page at 390, 1024, 1280 and 1440 before merging.

### Don't:
- **Don't** show native browser UI: no native select, date, time, file, checkbox, radio, `confirm()`, `title=` tooltip, `<details>` marker, textarea resize grip, or the web view's right-click menu outside text fields and selected text (Mac app).
- **Don't** use corners above 12px, and don't make an inner element rounder than its container.
- **Don't** make buttons, tags, suggestion chips, filter chips or tabs into pills.
- **Don't** write page descriptions longer than one line, or put legal and technical explanations in them.
- **Don't** use two-tone or single-accented-word headlines, all-caps labels, or eyebrow labels above headings.
- **Don't** put a card inside a card, or a row of zero-value stat tiles on a first-run page.
- **Don't** show customers technical setup (API keys, OAuth, DNS records, JSON, env names). That lives in the admin console.
- **Don't** animate keyboard-driven actions, and don't use `animate-ping`, `animate-pulse` page skeletons or hover lifts on cards.

## Motion

Motion confirms what the person did and shows where things came from. It is fast and never decorative inside the app.

### Tokens (add to `globals.css`)
| Token | Value | For |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | Entering popovers, dialogs, toasts and press feedback |
| `--ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | Things moving on screen: tab underline, segmented thumb, sidebar collapse |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Sheets and the mobile sidebar |
| `--ease` (kept) | `cubic-bezier(0.2, 0, 0, 1)` | Colour and border hover transitions |
| `--dur-press` | 120ms | Button and row press |
| `--dur-hover` | 120ms | Colour, background and border changes |
| `--dur-pop` | 160ms in, 120ms out | Menus, selects, tooltips (tooltips 125ms) |
| `--dur-dialog` | 200ms in, 150ms out | Dialogs, confirmations |
| `--dur-sheet` | 280ms in, 220ms out | Side sheets, mobile nav |
| `--dur-move` | 200ms | Tab underline, segmented thumb |
| `--dur-toast` | 400ms with `ease` | Toast enter, following Sonner |
| `--dur-progress` | 600ms | Progress bar width, figure count-up on the run summary only |

### What animates
- **Press:** buttons, row actions and choice tiles scale to 0.97 on `:active`.
- **Popovers** fade and scale from 0.97, with `transform-origin` set from the trigger. Exit is faster than entry.
- **Dialogs** fade and scale from 0.97 from the centre. The scrim fades.
- **Sheets** slide by their own width (`translateX(100%)`) with the drawer ease.
- **Tab underline and segmented thumb** slide with transform.
- **Toasts** slide from their edge, using CSS transitions so they stay interruptible.
- **Progress bars** ease their width. The current-step dot breathes in opacity (2s).
- **List insertions** (a new approval, a new reply in the Unibox) fade in at 160ms with an 8px rise. No stagger on page load.

### What doesn't
- Anything opened from the keyboard: the command palette, keyboard tab switching, Unibox J/K.
- Page navigation, sidebar items, table sorting and filtering.
- Card hover (border and shadow only, no translate). Hover effects are gated behind `@media (hover: hover) and (pointer: fine)`.
- Numbers in stat tiles (no count-up), except on the run summary.

### Reduced motion
Replace the current global `0ms` kill with an intentional reduction. Under `prefers-reduced-motion: reduce`, transforms are removed (no scale, slide or underline travel) but **opacity fades stay** at 120ms, so state changes are still visible. Progress sheen and dot breathing stop, and bars jump to their value. Skeleton shimmer becomes static.

### Rules
- Only animate `transform` and `opacity` (plus colour). Never animate height, width or padding, except the progress bar width, which is a single small element.
- Name the properties in every transition. Never use `transition: all` or a bare `transition`.
- No animation starts from `scale(0)`. Use 0.95 or more, together with opacity.

## Voice

- **Plain, short, friendly.** Write like a helpful colleague, not a lawyer or an engineer. "climbOS checks your site and ranks what to fix", not "Crawls and audits pages via PageSpeed".
- **"climbOS"** in prose, always lowercase "c" and capital "OS". Identifiers stay lowercase.
- **Second person, active voice.** "You approve every email", not "Emails are approved by the workspace owner". On the owner's own screens, never say "the owner".
- **Buttons are verbs that name the result.** The resulting toast repeats the verb: "Add to list", then "Added to list".
- **Page descriptions are one line.** They say what the page is for, not how it works. Rules, legal notes and caveats go in an info tooltip or the relevant field's helper text.
- **No technical setup in customer copy.** Never mention API keys, OAuth, env vars, JSON, DNS records or provider names for infrastructure. Say "Recommendations aren't available yet. We're finishing this on our side," not "AI isn't set up for this workspace yet".
- **Errors** say what happened and what to do, with no apology and no vagueness: "Couldn't reach livoform.com. Check the address and try again."
- **Empty states** invite an action. "Coming soon" appears at most once per page.
- **Numbers** use thousands separators, tabular figures and units in words where it helps ("1.4 s to load", "+0.2 to 0.8% more visits from search").
- **Dates** look like "30 Nov 2026" or "Today, 12:03". Relative times ("17h") are for notification lists only.
- No middle-dot strings of three or more facts. Use a details list or two lines instead.

## Accessibility

- **Contrast:** all readable text is 4.5:1 or better (`fg` 15:1, `fg-2` 5.3:1, tone text on its wash 5.6:1 or more). `fg-3` (3.9:1) is limited to non-text and placeholders. The public home H1's grey phrase (2.7:1) goes.
- **Focus ring:** 2px solid `sage`, 2px offset, following the element's radius. Fields show the sage border plus a 3px `sage` ring at 20% alpha. Today's leaf ring at 70% alpha is about 1.8:1 and fails the 3:1 non-text bar. Never remove the outline without a replacement.
- **Hit targets:** 32px minimum for pointer controls in dense UI (24px for checkboxes, with 24px of clear space around them), and 44px for every control below 768px. Row action menus are 32px.
- **Keyboard:** every control from `feat/ui-controls` supports keyboard use. Tabs use arrow keys. The Unibox has documented shortcuts, shown in a "?" sheet. Focus moves into dialogs and sheets and returns to the trigger when they close.
- **Semantics:** one H1 per page (the page title). Card titles are H2. Tables use real `table` markup with `scope`. Status always has text, never colour alone. Live regions announce job progress and autosave status politely.
- **Motion:** see Reduced motion above.
- **Dark mode:** the dark token set already exists (system preference, plus the override from `feat/settings`). Every new token added here needs a dark value as well, and new components must be checked in both themes.

## Changes from today

| Area | Today (`globals.css`, `ui.tsx`) | New |
|---|---|---|
| `--fg-2` | 58% alpha (4.4:1) | 64% alpha (5.3:1), in light mode. Dark keeps 0.6 but must be re-checked |
| `--fg-3` | 42% alpha (2.7:1), used on body text | 54% alpha (3.9:1), placeholders, icons and dashes only |
| Focus ring | `leaf` at 70%, `border-radius: 8px` forced | 2px `sage`, offset 2px, follows the element's radius |
| Radius scale | xs 6, sm 8, md 10, lg 14, xl 20; panel `rounded-xl` = 20px | tiny 4, chip 6, control 8, card 10, panel 12, and 2xl+ clamped to 12 (already on `feat/ui-controls`) |
| Type | Body 14px, 575 arbitrary sizes (444 `text-[13px]`), H1 20px | Eleven named tokens. H1 22px. Card titles 14/600 |
| Figures | JetBrains Mono `.figure` | Inter semibold with tabular figures. Mono kept for code and URLs only |
| Motion | One ease, `active:translate-y-px`, global 0ms reduced motion, `animate-ping` and `animate-pulse` | ease-out, ease-in-out and drawer curves, duration tokens, `scale(0.97)` press, opacity-preserving reduced motion |
| Scrim | `bg-black/25` and `bg-black/30` | `rgb(22 24 21 / 0.32)` token `--scrim` |
| Card hover | `-translate-y-px` plus shadow | Border `line-3` plus shadow sm, no movement |
| Pill | `rounded-full` | `chip` radius (already on `feat/ui-controls`) |
| Button `dark` variant | Used in places | Retired, use secondary |
| Mobile panel | Inset with 20px radius | Full-bleed below 640px |
| Icons | 1.5px outline icons drawn by hand in five files | Font Awesome 7 Sharp Regular through one generated `icons.tsx` (see Icons) |
