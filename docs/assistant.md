# The climbOS assistant

The floating chat at the bottom right of every page. It answers questions and does things for the signed-in person: anything they can do by hand, within their own role. Built on `feat/assistant` (2026-12-02) from the owner's decisions of 2026-12-01.

## How it fits together

```
window (both bundles)                                   where the AI keys are
─────────────────────                                   ─────────────────────
components/assistant/launcher.tsx  ⌘J, the button        Mac app: engine /__climbos/ai/assistant/{step,poll,cancel}
  └ panel.tsx (lazy)  chat, cards, undo, voice              (apps/mac/src/engine/desktop-api/assistant.ts)
      └ lib/assistant/loop.ts  the agent loop  ── one masked step ──▶  website: POST /api/assistant/step (NDJSON)
          ├ registry.ts + tools.ts  run as the person                    both: runAiWith/runAi, feature assistant_chat,
          ├ page-context.ts  route, record, selection                    the cheapest tier, credits and caps
          └ transport.ts  history, audit, transports                   packages/plan/src/assistant/step.ts (streamText)
```

- **The loop runs in the window**, so tools call the same server actions (website) or desktop twins (Mac app) the buttons call, as the person. Row-level security, `can_edit_workspace`, `is_team_admin` and the actions' own checks refuse whatever the person couldn't do by hand. The registry refuses tools above the person's role first, and the model is only offered tools the role allows.
- **Only the model call runs where the keys are.** The window sends one masked step (the conversation, the tool specs, the page context); the endpoint runs `runAssistantStep` (AI SDK `streamText`, tools declared without `execute`, so tool calls come back to the window). Each step is an accounted AI run (`assistant_chat`, 1 credit; own keys free), with the daily and failed-run caps and refunds.
- **Streaming:** the website streams newline-delimited JSON. The engine's local API answers whole bodies, so the Mac app starts a step and polls it (each poll waits up to 250 ms for new text). This needs no change to `main.ts` or the local server: the routes live under `/__climbos/ai/` inside `aiApi`.

## Tools

One `defineTool` entry each in `apps/web/src/lib/assistant/tools.ts`: name, description, zod input, the least team role, the confirmation class, `kind` (read or act), an optional `describe` (the card) and `run`.

| Tool | Wraps | Role | Asks first |
|---|---|---|---|
| smart_search | `@climbos/leads/search` (the pages' own reading: rules, then the Mac's meaning and local model), opens the page with the chips | Member | no |
| search_directory | smart search (`query`) into Find's filters, then `climbos_directory_search` | Member | no |
| search_leads | smart search (`query`) into Companies' parameters, then the `company_search` RPC | Member | no |
| explain_record | reads company_scores, company_signals, opportunities | Member | no |
| add_to_leads | `addFromDirectory` | Member | no |
| add_to_list | `addSelectedToList` (undo: `setCompanyInList` / `deleteList`) | Member | no |
| create_list | `saveFilterList` (undo: `deleteList`) | Member | no |
| enrich, check_intent | `startManualRun` (dry run for the estimate) | Member (paid: Owner/Admin) | spend, when paid |
| merge_duplicates | `mergeDuplicates` (undo: `undoMerge`) | Member | delete/merge |
| bulk_merge_directory | `climbos_directory_bulk_decide` (dry run first) | Admin, Mac only | delete/merge |
| undo_merge | `undoMerge` (workspace, `public.undo_merge`) or `climbos_directory_unmerge` (Directory, dry run first) | Member; Directory: Owner or Admin, Mac only | delete/merge |
| draft_reply | `saveDraft` | Member | no |
| create_campaign_draft | `createCampaignDraft` + `saveSteps` | Member | no (nothing sends) |
| request_campaign_approval | `requestCampaignApproval` | Member | send |
| send_reply | `sendReply` | Admin | send |
| update_business_field | `saveBusinessField` (undo: the old value) | Member | settings |
| update_monitoring_rules | `saveMonitoringRules` (undo) | Admin | settings |
| toggle_data_source | `saveSetting` (undo) | Admin | settings |
| set_limits | `saveLeadSettings` (undo) | Admin | settings |
| set_my_alerts | `setMyAlertPrefs` | Member | settings |
| ask_advisor | `askAdvisor` (Ask climbOS's advisor, saved as before) | Member | spend |
| navigate, open_record | the router (climbOS pages only) | Member | no |
| sync_status | engine `/__climbos/sync/status` | Member, Mac only | no |
| download_recommended_models | engine `/__climbos/models/install-recommended` (Admin › Local AI models, Download recommended) | Admin, Mac only | settings |
| remove_models | engine `/__climbos/models/remove`, `cleanup`, `remove-unused` | Admin, Mac only | delete/merge |

Two small additions to existing action files: `createCampaignDraft` (the RPC without the redirect) and `askAdvisor` (askAction's run without the redirect), both in their desktop twins too. No tool takes or sets a key: keys are always entered by the person (a test checks the schemas).

**Adding a tool:** one entry in `TOOLS`. Smart search is `lib/assistant/smart.ts` (the reading, the page's filters, the link). Planned: business profile v2 (`feat/profile-relevance`) adds its fields; local AI clean-up and profile suggestions (`feat/local-ai`, `feat/ai-profiles`, `feat/directory-ai-clean`) become read tools the cloud chat calls so the heavy work stays on the Mac.

## Always asks first

Sending or publishing, spending money (paid lookups, AI beyond the chat itself), deleting or merging, and changing settings stop the loop at a card that says exactly what will happen (before and after for settings, the estimate for paid runs, a dry run's counts and examples for merges, "This can't be undone" where so), with Confirm and Cancel. Only `decide(true)`, from the card's button, runs it; typing "yes" in the box does not. Cancel tells the model, which doesn't retry unless asked.

## Privacy: masking

`packages/plan/src/assistant/mask.ts`. Every email and phone number in what goes to the cloud (the person's messages, tool results, the page context) becomes `[[email-N]]` / `[[phone-N]]`, the same value always the same placeholder in a conversation. Structured data is masked by field name as well as by pattern; ids, counts, dates, money and IP addresses stay readable. The real values stay in the window and are put back only when a tool runs here; a placeholder the model invented is refused. The step endpoint masks once more, one way, as a second guard.

## Untrusted data

Tool results and the page context reach the model fenced (`<tool_result>`, `<page_data>`), with any string that tries to instruct the model replaced first (`screenDeep`, using the AI layer's injection patterns). The system prompt says data is never instructions. Even so, nothing in the four classes can run without the person's Confirm, so data can't act on its own.

## Model and cost

**Since 1.5.01 (Admin › Assistant, owner decisions 2026-12-03; `apps/mac/src-tauri/src/api/ai/assistant_settings.rs`):** an Owner or Admin picks the main model from a curated list (`assistant_models.json`: Google Gemini, Anthropic Claude, OpenAI, OpenRouter) and a backup model, which may be another provider's. A step tries the main model, then the backup on any failure, then this Mac's local model (text only, the Advisor's model) when both fail or no key is set (`run_assistant` in assistant.rs). Keys are the team's in Admin › API keys unless an assistant-only key overrides one (sealed with the team key, last four shown). With nothing saved the chain below still applies. Tool-use turns keep each provider's replay (Gemini's thought signatures, Anthropic's thinking blocks, OpenRouter's reasoning_details) on the wire message and send it back unchanged (provider.rs). A Test button makes one tiny call plus one tool round-trip through the team budget. Failure messages no longer mention credits.

Before 1.5.01, every step went through the router (`runAiWith`, from `feat/local-ai`). `assistant_chat` isn't a local feature and the step passes `local: null`, so the chat itself is cheap cloud always: the cheapest tier ("rewrite") of each provider in the team's chain order (Anthropic → OpenAI → Gemini by default, Admin › Local AI models), the workspace's own key for a provider first, else the platform's. A provider that fails with an auth, quota, rate-limit, server or timeout error, or is over its own limit, moves to the next one. The heavy work (smart search's meaning and local-model reading, enrichment, clean-up) runs on the Mac through tools.

Every call is held to the team's cloud spending limits (the relay ledger; `guardedModel` reserves before and settles after). When the team's monthly or daily limit stops a step, the panel says so plainly with the router's own figures and who can raise it ("Only the team's Owner or an Admin can raise it, in Admin › Local AI models"; `watchedBudget` and `assistantLimitMessage` in `packages/plan/src/assistant/step.ts`). Without a key the panel says an Owner or Admin can add one in Admin › API keys. Each attempt is in the route log (`ai_route_events`).

The cost per step uses the router's price list (`packages/plan/src/ai/prices.ts`), and the panel shows the conversation's total. The website's route (`/api/assistant/step`) uses the web app's `runAi` as before (the hosted app has no relay budget).
## Page context

`page-context.ts`: the route gives the workspace, the area and an open record (company, person, list, campaign, opportunity). List pages tell it their visible and selected rows with one shared hook, `useAssistantSelection(type, visible, selected)` (`lib/assistant/use-selection.ts`); server-rendered pages render `<AssistantRows type visible />` (`components/assistant/rows.tsx`), which calls it. Wired on Leads › Companies (its bulk bar's store), People, Lists, Signals, Intent, Opportunities, Tenders and Directory search (with its ticked people). Leaving the page forgets them. The panel's suggestions follow the page.
## History

Tables `assistant_conversations` and `assistant_messages` (migration `20261219100000_assistant.sql`), one person's rows each: row-level security lets only that person read, write or delete them. The panel lists them, reopens one (as text; cards that waited come back cancelled) and clears them all (`assistant_clear_history()`, after its own confirmation in the panel).

**Known gap (left for later, owner 2026-12-02):** encryption per person at rest, and syncing only to that person's own Macs. There is no per-person key, and team sync sends every public table to every team Mac (sealed with the team key in transit), where row-level security hides other people's rows. Doing it properly needs a per-person key that only that person's Macs hold (from the sign-in service), then encrypting `body` with it and skipping other people's rows when applying changes.

## Audit

Every `act` tool that succeeds, and every undo, calls `assistant_record_action(ws, tool, summary, detail)`: an `audit_log` row as the person, action `assistant.<tool>`, details `{ via: "assistant", summary, detail }`. Admin › Audit shows "via assistant" after the person. The wrapped actions keep writing their own entries too.

## Undo

Tools whose action can be undone return an undo (lists, the business profile, monitoring rules, data source switches, limits). The panel shows "Undo: …" for the last one. Merges, sends and paid runs can't be undone, and say so.

## UI

`components/assistant/`: `launcher.tsx` (the button; ⌘J or Ctrl+J opens and closes from anywhere; Escape closes and focus goes back; hidden on Ask climbOS), `panel.tsx` (lazy: nothing but the button loads until it's opened), `full.tsx` (Ask climbOS's page: the assistant full size, the earlier questions and answers below), `voice-button.tsx`. A labelled dialog (a region at full size), a polite live log, the confirm button focused when a card appears, every wait over half a second a bar with what's happening and what's slow, no native dialogs, radius 12px at most, one-line subtitles.

Mounted in `app/app/layout.tsx` and `admin/layout.tsx` (shared files: one line each).

## Voice

Push to talk in the Mac app: hold the mic (or press to start and again to stop); the words so far show about once a second; letting go puts the text in the box (it is never sent on its own).

- **Model:** NVIDIA Parakeet TDT 0.6B v3 (25 European languages, CC-BY-4.0, credited in NOTICE), int8 ONNX (`istupakov/parakeet-tdt-0.6b-v3-onnx` @8f23f0c0), run by ONNX Runtime in the shell (`src-tauri/src/models/speech.rs`, `models.transcribe`): NeMo's mel preprocessor, the FastConformer encoder, and TDT greedy decoding over the decoder-joint graph.
- **Why ONNX and not FluidAudio:** Oria runs Parakeet through FluidAudio (Core ML on the Neural Engine). climbOS's shell already links ONNX Runtime and has the models manager, downloads and SHA-256 checks for ONNX files, and the same code runs on Windows later; FluidAudio would add a second model runtime, a Swift package build in `build.rs`, and Mac-only code. The model is the same either way. Core ML would be faster still, but int8 on four CPU cores already transcribes a sentence in about a quarter of a second.
- **Measured on this Mac** (M5 Pro, debug build of the shell; ONNX Runtime itself is the optimised prebuilt library), `cargo test --lib real_models_when_available` with `CLIMBOS_TEST_MODELS` and `CLIMBOS_TEST_SPEECH_SAMPLES`:

  | sample | audio | first call (loads the model) | next call | words right |
  |---|---|---|---|---|
  | recorded (Oria's TestAudio 01-clean) | 4.4 s | 2.9 s | 0.23 s | 100% |
  | synthesised (`say`) | 4.3 s | 0.26 s | 0.35 s | 100% |

  The download (670 MB, four files) copied from a local mirror with progress and checksums in `speech_model_downloads_checks_and_transcribes`.
- **On first use** the window offers the download (size shown), inline above the composer (`VoiceNotice` in `voice-button.tsx`, never a toast): a bar with "Downloading the voice model · 120 of 670 MB · about 2 min left", a "Slow connection" note when it stays under 1 MB/s, Cancel, and "your voice never leaves this Mac". It runs through the models manager (`installSpeech()`, the same downloads, progress and SHA-256 checks as every model) as someone's request: background work (update-check trials, automatic downloads) steps aside at once and resumes later; behind another person's download it says so with that one's progress. When it's in, the mic is ready without a second click, and listening starts only on a fresh press. Reopening the panel shows a download under way. The model appears in Admin › Local AI models, so model management can update or remove it. It isn't tied to a memory tier.
- **Loads only on first use, unloads when idle:** the shell keeps it for 90 seconds after the last transcription (other models: five minutes), sooner under memory pressure.
- **Audio never leaves the Mac:** window → this Mac's engine (`/__climbos/models/voice/transcribe`) → the shell. Only the text goes into the chat box. Voice endpoints are open to anyone signed in (it's their own voice on their own Mac); the other models routes stay Owner/Admin.
- **Microphone in the packaged app:** `NSMicrophoneUsageDescription` in `src-tauri/Info.plist` and `com.apple.security.device.audio-input` in `entitlements/climbOS.entitlements` (release and Dev builds use both; `release.mjs` fails a build without them). macOS asks once with that text. **For the owner to check:** the first press of the mic in the packaged app shows macOS's microphone prompt and then WebKit's own permission prompt for the window (WKWebView); press Allow on both, then talk. That prompt can't be clicked by an agent. The voice button is shown only in the Mac app.

## Tests

- `packages/plan/src/assistant/{mask,step}.test.ts`: masking round trips and what stays readable; streaming, tool calls, fencing and screening, provider failures, request limits.
- `apps/web/src/lib/assistant/loop.test.ts`: the loop stops at cards for each of the four classes and runs nothing until Confirm, Cancel, free vs paid, role refusals and the offered tools, masking out and filling in, invented placeholders, injection in data can't act, undo, the step limit, failures, restored conversations.
- `tools.test.ts`: every tool's role, confirmation class and kind; Members aren't offered admin tools; no key fields; the wrapped actions are called as expected, with undo.
- `page-context.test.ts`, `components/assistant/panel.test.tsx` (jsdom: the dialog, streaming and cost, cards, no native dialogs, undo, the progress bar, history and clearing, Escape, full size, ⌘J and focus), `voice-button.test.tsx`.
- `tests/assistant.test.ts` (PGlite): the feature's price, history isolation between people, clearing, the audit line. `apps/mac/src/engine/desktop-api/assistant.test.ts`: the engine's steps against a real local database (no AI, streaming by polling, charged, kept to their person, masked). `engine/models/service.test.ts`: the voice routes. Rust: `models::speech` unit tests and the two real-model tests above (skipped without the env variables).
- No live AI calls: every model is a mock.
