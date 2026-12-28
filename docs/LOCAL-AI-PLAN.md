# Local AI models in the Mac app: the plan

Written December 20, 2026. Speeds and prices come from published pages, mostly the makers' own claims. We haven't run any of these models. Nothing here is built yet.

## Recommendation

Try Claude Haiku on each job before building anything local. Haiku 5.5 is now so cheap that local models save very little:

| A test with 10 visitors, plus new visitors, one question and one translation | Cost at Anthropic |
| --- | --- |
| Everything on Opus 5.5 | about $3.44 |
| Everything on Sonnet 5.5 | about $1.72 |
| Everything on Haiku 5.5 | about $0.10 |

Moving the five easy jobs from Sonnet to a local model would save about $0.25 a test. Moving the same jobs to Haiku saves about $0.24, and you can do that today under Admin, Claude and cost. These figures leave out Claude's thinking, which adds to them. Admin shows the real cost once tests have run.

Local models still make sense in two cases: a client won't allow its screens or text to go to an outside AI, or you want to work offline.

## Which models

| Mac | Model | Licence | Memory |
| --- | --- | --- | --- |
| 32 GB or more (48 GB is comfortable) | [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) | Apache 2.0 | [21 to 25 GB](https://unsloth.ai/docs/models/qwen4) |
| 16 to 24 GB | [Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B) | Apache 2.0 | 6 to 10 GB |
| Translation only | [Hy-MT3](https://huggingface.co/tencent/Hy-MT3-30B-A3B) | Apache 2.0 | Not checked |

**Kimi won't run on a Mac.** Its current model, K3, is about [1.56 TB](https://simonwillison.net/2026/Jul/27/kimi-k3/). Rented, it costs more than Sonnet 5.5.

Avoid Holo4-27B, which is good at using screens but not licensed for commercial use. Apple's built-in model is free and needs no download, but it handles only about 4,000 tokens at once, too little for most of our jobs.

## Job by job

| Job | Local? | Why |
| --- | --- | --- |
| Reasons to visit | Yes, first | One sentence each, easy to check |
| Answer as a visitor | Yes, first | Short, and a weak answer does little harm |
| Create visitors | After a test | Must stay varied and free of stereotypes |
| Read the website | After a test | Everything else is graded against it |
| Translate reports | After a test for each language | Numbers and names must survive |
| Play the visitors | Maybe, 48 GB or more | Most of the cost. Nobody has published how accurately Qwen4 clicks |
| Write the report | No, Claude | Needs the most judgement |
| Check the findings | No, Claude | It is the safety net |

On an M5 Pro, ten visits would take about 14 minutes if the model remembers earlier steps, and about 55 if it doesn't. People report that memory failing with earlier Qwen models in llama.cpp, so we must measure it.

## How it would work

- The Mac app's helper starts [llama.cpp](https://github.com/ggml-org/llama.cpp), signed with the app. It listens only on that Mac and needs a key.
- The model downloads the first time you turn it on, with its size shown, a progress bar and a check that the file is intact. You can delete it in the app.
- Admin's model menu gets one more choice, "On this Mac", for each job that passed its test. It applies only to tests played on a Mac.
- Every answer is checked for its structure. If one fails twice, the job goes to Claude and the report says so. A "never leave this Mac" switch stops the test instead, for clients who need that.
- One test uses one model for each job from start to end, and the report records which. Tests played by different models aren't compared with each other.
- The model is unloaded when idle, and doesn't start on battery without asking.

## Steps

1. **Measure Haiku.** Replay 10 saved tests with today's models and with Haiku. Compare clicks, broken answers and blind-rated quality. This uses the practice money you approved, at most $100 in all.
2. **Decide.** If Haiku passes a job, use it and stop there, unless privacy is the goal.
3. **Measure local.** Run the same tests on Qwen4 and Qwen3.5. This costs nothing, but the models are downloads of roughly 6 to 25 GB, and I'll ask first.
4. **Build** the two easy jobs, then the ones that passed.
5. **Try playing visitors** locally last, only on Macs with 48 GB or more.

## Decision for you

Is the goal lower cost, or keeping clients' data on the Mac? For cost, steps 1 and 2 are enough. For privacy, we go on to step 3.

## Research of 28 December 2026

Corrects the plan above where they differ. No model was run.

- Haiku 5.5 first: 10 visits $0.04 against $1.41 on Opus. Local saves only about $0.04 more. Haiku OSWorld 2.1 72.4 (maker) against Qwen4 17.2 (Meta); setups differ.
- First local choice Qwen4-35B-A3B (Apache 2.0, 23.7 GB at 4 bit, 36-48 GB Macs, ScreenSpot-Pro 70.0). Others: Muse Glimmer 1.5 30B, Holo4-35B-A3B (Apache; the 27B is non-commercial), Inkling 2 Mini, Qwen3.5-9B for 16-24 GB.
- Speed M5 Pro 48 GB: about 94 tokens/s (modelfit.io); 10 visits 7-25 min (estimate).
- Runtime: try Splash (Apache 2.0, new, open bugs incl. a hang on M5 Pro 48 GB, issue 1189), llama.cpp (MIT) as the safe one. LM Studio can't be bundled.
- Apple: on-device model 8K context with images on macOS 27, fine for one-sentence jobs. Private Cloud Compute free under conditions, App Store only named.
- Local now: reasons to visit, answering as a visitor. After a test: visits, creating people, website to JSON, translation. Keep on Claude: report, checking. Keep Google for sound.
- Measure: clicks on ~200 saved screens, seconds a step, valid JSON over 500 steps, blind rating of thoughts, memory and heat.
