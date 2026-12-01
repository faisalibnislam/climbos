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
| search_directory | `createDirectoryClient().search` (`climbos_directory_search`) | Member | no |
| search_leads | `company_search` RPC | Member | no |
| explain_record | reads company_scores, company_signals, opportunities | Member | no |
| add_to_leads | `addFromDirectory` | Member | no |
| add_to_list | `addSelectedToList` (undo: `setCompanyInList` / `deleteList`) | Member | no |
| create_list | `saveFilterList` (undo: `deleteList`) | Member | no |
| enrich, check_intent | `startManualRun` (dry run for the estimate) | Member (paid: Owner/Admin) | spend, when paid |
| merge_duplicates | `mergeDuplicates` | Member | delete/merge |
| bulk_merge_directory | `climbos_directory_bulk_decide` (dry run first) | Admin, Mac only | delete/merge |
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

Two small additions to existing action files: `createCampaignDraft` (the RPC without the redirect) and `askAdvisor` (askAction's run without the redirect), both in their desktop twins too. No tool takes or sets a key: keys are always entered by the person (a test checks the schemas).

**Adding a tool:** one entry in `TOOLS`. Planned: smart search (`feat/smart-search`) replaces search_directory's keyword filters with its query-to-filters tool; business profile v2 (`feat/profile-relevance`) adds its fields; local AI clean-up and profile suggestions (`feat/local-ai`, `feat/ai-profiles`, `feat/directory-ai-clean`) become read tools the cloud chat calls so the heavy work stays on the Mac.

## Always asks first

Sending or publishing, spending money (paid lookups, AI beyond the chat itself), deleting or merging, and changing settings stop the loop at a card that says exactly what will happen (before and after for settings, the estimate for paid runs, a dry run's counts and examples for merges, "This can't be undone" where so), with Confirm and Cancel. Only `decide(true)`, from the card's button, runs it; typing "yes" in the box does not. Cancel tells the model, which doesn't retry unless asked.

## Privacy: masking

`packages/plan/src/assistant/mask.ts`. Every email and phone number in what goes to the cloud (the person's messages, tool results, the page context) becomes `[[email-N]]` / `[[phone-N]]`, the same value always the same placeholder in a conversation. Structured data is masked by field name as well as by pattern; ids, counts, dates, money and IP addresses stay readable. The real values stay in the window and are put back only when a tool runs here; a placeholder the model invented is refused. The step endpoint masks once more, one way, as a second guard.

## Untrusted data

Tool results and the page context reach the model fenced (`<tool_result>`, `<page_data>`), with any string that tries to instruct the model replaced first (`screenDeep`, using the AI layer's injection patterns). The system prompt says data is never instructions. Even so, nothing in the four classes can run without the person's Confirm, so data can't act on its own.

## Model and cost

The cheapest tier ("rewrite": Claude Haiku, GPT mini, Gemini Flash-Lite), through the existing key choice (the workspace's own key, else the newest platform key, else the AI Gateway). The cost per step is the model's list price (`cost.ts`) and the panel shows the conversation's total. Without a key or credits the panel says: an Owner or Admin can add an AI key in Admin › API keys.

**Switch when `feat/local-ai` lands:** pick the chat model from its cloud chain (Anthropic → OpenAI → Gemini, the cheapest tier of each) and hold every step to its spending limits with `guardedModel`; replace `cost.ts`'s table with its `priceOf`/`costOf`. Both are one call each in `desktop-api/assistant.ts` and `api/assistant/step/route.ts`.

## Page context

`page-context.ts`: the route gives the workspace, the area and an open record (company, person, list, campaign, opportunity); list pages publish their selection and visible ids with `publishAssistantSelection` (wired: Leads › Companies, through its bulk bar's store). The panel's suggestions follow the page.

## History

Tables `assistant_conversations` and `assistant_messages` (migration `20261219100000_assistant.sql`), one person's rows each: row-level security lets only that person read, write or delete them. The panel lists them, reopens one (as text; cards that waited come back cancelled) and clears them all (`assistant_clear_history()`, after its own confirmation in the panel).

**Not yet:** encryption per person at rest, and syncing only to that person's own Macs. There is no per-person key, and team sync sends every public table to every team Mac (sealed with the team key in transit), where row-level security hides other people's rows. Doing it properly needs a per-person key that only that person's Macs hold (from the sign-in service), then encrypting `body` with it and skipping other people's rows when applying changes.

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
- **On first use** the window offers the download (size shown); it runs through the models manager (`installSpeech()`, the same downloads, progress and SHA-256 checks as every model) and the model appears in Admin › Settings › Local AI models, so model management can update it. It isn't tied to a memory tier.
- **Loads only on first use, unloads when idle:** the shell keeps it for 90 seconds after the last transcription (other models: five minutes), sooner under memory pressure.
- **Audio never leaves the Mac:** window → this Mac's engine (`/__climbos/models/voice/transcribe`) → the shell. Only the text goes into the chat box. Voice endpoints are open to anyone signed in (it's their own voice on their own Mac); the other models routes stay Owner/Admin.
- **Not done:** microphone permission in the packaged app (`NSMicrophoneUsageDescription` in Info.plist and the audio-input entitlement) and a check in the real WKWebView; the voice button is shown only in the Mac app.

## Tests

- `packages/plan/src/assistant/{mask,step}.test.ts`: masking round trips and what stays readable; streaming, tool calls, fencing and screening, provider failures, request limits.
- `apps/web/src/lib/assistant/loop.test.ts`: the loop stops at cards for each of the four classes and runs nothing until Confirm, Cancel, free vs paid, role refusals and the offered tools, masking out and filling in, invented placeholders, injection in data can't act, undo, the step limit, failures, restored conversations.
- `tools.test.ts`: every tool's role, confirmation class and kind; Members aren't offered admin tools; no key fields; the wrapped actions are called as expected, with undo.
- `page-context.test.ts`, `components/assistant/panel.test.tsx` (jsdom: the dialog, streaming and cost, cards, no native dialogs, undo, the progress bar, history and clearing, Escape, full size, ⌘J and focus), `voice-button.test.tsx`.
- `tests/assistant.test.ts` (PGlite): the feature's price, history isolation between people, clearing, the audit line. `apps/mac/src/engine/desktop-api/assistant.test.ts`: the engine's steps against a real local database (no AI, streaming by polling, charged, kept to their person, masked). `engine/models/service.test.ts`: the voice routes. Rust: `models::speech` unit tests and the two real-model tests above (skipped without the env variables).
- No live AI calls: every model is a mock.
