// Which local model passed each AI feature's quality gate, with its scores,
// speed and memory on the Mac that ran the gate. Written by
// packages/plan/quality/ai-gate.ts; do not edit by hand. A feature runs
// locally only with a model listed here as approved; everything else stays
// cloud-backed until a model passes. Baselines: hand-written fixture
// references (no cloud key was configured on the gate's Mac).

import type { LocalAiFeature, MemoryTier } from "./features";

export type ModelResult = {
  /** The smallest memory tier that may load the model (the ceiling rule). */
  tier: MemoryTier;
  /** Download size, bytes. */
  bytes: number;
  /** Parameters in billions, and those active per token (mixture-of-experts models activate only some). */
  params: number;
  activeParams: number;
  examples: number;
  /** Share of examples whose answer passed every check (the feature's own and the router's), 0-1. */
  passRate: number;
  /** Rubric score against the reference answers, 0-1. */
  score: number;
  /** Medians on the gate's Mac. */
  firstTokenMs: number;
  totalMs: number;
  tokensPerSecond: number;
  /** Peak memory of the model process while answering, MB. */
  memoryMb: number;
  /** Passed the bar: checks, score and speed budget. */
  approved: boolean;
  /** One line: why it passed or failed. */
  why: string;
};

export type FeatureGate = {
  /** The reference answers' own rubric score (1 when they are hand-written references). */
  baselineScore: number;
  baseline: "cloud" | "fixture";
  models: Record<string, ModelResult>;
};

export type GateResults = {
  generatedAt: string | null;
  machine: string | null;
  bar: { passRate: number; score: number; meaningfulGain: number };
  features: Partial<Record<LocalAiFeature, FeatureGate>>;
};

export const LOCAL_AI_GATE: GateResults = {
  "generatedAt": "2026-12-01",
  "machine": "Apple M5 Pro, 48 GB",
  "bar": {
    "passRate": 0.9,
    "score": 0.8,
    "meaningfulGain": 0.05
  },
  "features": {
    "plan_explain": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 0.8,
          "score": 0.583,
          "firstTokenMs": 387,
          "totalMs": 17534,
          "tokensPerSecond": 30.5,
          "memoryMb": 1719,
          "approved": false,
          "why": "passed 80% of checks (needs 90%); scored 0.58 (needs 0.8); answer took 17534 ms (budget 8000)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 1,
          "score": 0.583,
          "firstTokenMs": 751,
          "totalMs": 24927,
          "tokensPerSecond": 17.8,
          "memoryMb": 3151,
          "approved": false,
          "why": "scored 0.58 (needs 0.8); answer took 24927 ms (budget 8000)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 1,
          "score": 0.633,
          "firstTokenMs": 1750,
          "totalMs": 47036,
          "tokensPerSecond": 11.2,
          "memoryMb": 5838,
          "approved": false,
          "why": "scored 0.63 (needs 0.8); first words after 1750 ms (budget 1000); answer took 47036 ms (budget 8000)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 1,
          "score": 0.567,
          "firstTokenMs": 1438,
          "totalMs": 34626,
          "tokensPerSecond": 14,
          "memoryMb": 14265,
          "approved": false,
          "why": "scored 0.57 (needs 0.8); first words after 1438 ms (budget 1000); answer took 34626 ms (budget 8000)"
        }
      }
    },
    "plan_howto": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 0.8,
          "score": 0.6,
          "firstTokenMs": 166,
          "totalMs": 3490,
          "tokensPerSecond": 28.4,
          "memoryMb": 1719,
          "approved": false,
          "why": "passed 80% of checks (needs 90%); scored 0.60 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 392,
          "totalMs": 4544,
          "tokensPerSecond": 18.5,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 4544 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 662,
          "totalMs": 8712,
          "tokensPerSecond": 8.7,
          "memoryMb": 5838,
          "approved": false,
          "why": "answer took 8712 ms (budget 8000)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 1,
          "score": 0.933,
          "firstTokenMs": 620,
          "totalMs": 10275,
          "tokensPerSecond": 10.1,
          "memoryMb": 14265,
          "approved": false,
          "why": "answer took 10275 ms (budget 8000)"
        }
      }
    },
    "insights_themes": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 0.6,
          "score": 0.45,
          "firstTokenMs": 155,
          "totalMs": 873,
          "tokensPerSecond": 104.7,
          "memoryMb": 1719,
          "approved": false,
          "why": "passed 60% of checks (needs 90%); scored 0.45 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 0.6,
          "score": 0.6,
          "firstTokenMs": 341,
          "totalMs": 1813,
          "tokensPerSecond": 50.7,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 60% of checks (needs 90%); scored 0.60 (needs 0.8)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 0.6,
          "score": 0.6,
          "firstTokenMs": 582,
          "totalMs": 3027,
          "tokensPerSecond": 32.1,
          "memoryMb": 5838,
          "approved": false,
          "why": "passed 60% of checks (needs 90%); scored 0.60 (needs 0.8)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 0.6,
          "score": 0.6,
          "firstTokenMs": 544,
          "totalMs": 2676,
          "tokensPerSecond": 33.3,
          "memoryMb": 14265,
          "approved": false,
          "why": "passed 60% of checks (needs 90%); scored 0.60 (needs 0.8)"
        }
      }
    },
    "strategist_brief": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 1,
          "score": 0.823,
          "firstTokenMs": 315,
          "totalMs": 4942,
          "tokensPerSecond": 26.7,
          "memoryMb": 1719,
          "approved": true,
          "why": "passed: 100% checks, score 0.82, 4942 ms"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 1,
          "score": 0.953,
          "firstTokenMs": 660,
          "totalMs": 7799,
          "tokensPerSecond": 22.2,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 0.95, 7799 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 1,
          "score": 0.953,
          "firstTokenMs": 1356,
          "totalMs": 16705,
          "tokensPerSecond": 9,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 0.95, 16705 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 1,
          "score": 0.953,
          "firstTokenMs": 1075,
          "totalMs": 11830,
          "tokensPerSecond": 11.1,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 0.95, 11830 ms"
        }
      }
    },
    "advisor_ask": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 4,
          "passRate": 1,
          "score": 0.779,
          "firstTokenMs": 1113,
          "totalMs": 26217,
          "tokensPerSecond": 27.7,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.78 (needs 0.8); first words after 1113 ms (budget 1000); answer took 26217 ms (budget 8000)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 4,
          "passRate": 0.75,
          "score": 0.75,
          "firstTokenMs": 3189,
          "totalMs": 128315,
          "tokensPerSecond": 11,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 75% of checks (needs 90%); scored 0.75 (needs 0.8); first words after 3189 ms (budget 1000); answer took 128315 ms (budget 8000)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 4,
          "passRate": 1,
          "score": 0.942,
          "firstTokenMs": 5918,
          "totalMs": 134389,
          "tokensPerSecond": 9.2,
          "memoryMb": 5838,
          "approved": false,
          "why": "first words after 5918 ms (budget 1000); answer took 134389 ms (budget 8000)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 4656,
          "totalMs": 76199,
          "tokensPerSecond": 11.6,
          "memoryMb": 14265,
          "approved": false,
          "why": "first words after 4656 ms (budget 1000); answer took 76199 ms (budget 8000)"
        }
      }
    },
    "advisor_refine": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 3,
          "passRate": 1,
          "score": 0.839,
          "firstTokenMs": 1167,
          "totalMs": 26908,
          "tokensPerSecond": 24.3,
          "memoryMb": 1719,
          "approved": false,
          "why": "first words after 1167 ms (budget 1000); answer took 26908 ms (budget 8000)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 3,
          "passRate": 0.333,
          "score": 0.333,
          "firstTokenMs": 3039,
          "totalMs": 93896,
          "tokensPerSecond": 12.9,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 33% of checks (needs 90%); scored 0.33 (needs 0.8); first words after 3039 ms (budget 1000); answer took 93896 ms (budget 8000)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 3,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 5338,
          "totalMs": 79855,
          "tokensPerSecond": 13.9,
          "memoryMb": 5838,
          "approved": false,
          "why": "first words after 5338 ms (budget 1000); answer took 79855 ms (budget 8000)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 3,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 3900,
          "totalMs": 63392,
          "tokensPerSecond": 11.4,
          "memoryMb": 14265,
          "approved": false,
          "why": "first words after 3900 ms (budget 1000); answer took 63392 ms (budget 8000)"
        }
      }
    },
    "playbook_plan": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 4,
          "passRate": 1,
          "score": 0.75,
          "firstTokenMs": 279,
          "totalMs": 2109,
          "tokensPerSecond": 27.7,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.75 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 4,
          "passRate": 1,
          "score": 0.875,
          "firstTokenMs": 704,
          "totalMs": 2958,
          "tokensPerSecond": 16.3,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 0.88, 2958 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 4,
          "passRate": 1,
          "score": 0.625,
          "firstTokenMs": 1130,
          "totalMs": 5840,
          "tokensPerSecond": 17.1,
          "memoryMb": 5838,
          "approved": false,
          "why": "scored 0.63 (needs 0.8); first words after 1130 ms (budget 1000)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 4,
          "passRate": 1,
          "score": 0.875,
          "firstTokenMs": 921,
          "totalMs": 11121,
          "tokensPerSecond": 8.8,
          "memoryMb": 14265,
          "approved": false,
          "why": "answer took 11121 ms (budget 8000)"
        }
      }
    },
    "playbook_draft": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 1,
          "score": 0.734,
          "firstTokenMs": 166,
          "totalMs": 3050,
          "tokensPerSecond": 25.4,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.73 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 0.8,
          "score": 0.534,
          "firstTokenMs": 397,
          "totalMs": 6420,
          "tokensPerSecond": 12,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 80% of checks (needs 90%); scored 0.53 (needs 0.8)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 1,
          "score": 0.8,
          "firstTokenMs": 625,
          "totalMs": 8774,
          "tokensPerSecond": 11.5,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 0.80, 8774 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 1,
          "score": 0.734,
          "firstTokenMs": 1450,
          "totalMs": 10248,
          "tokensPerSecond": 9.8,
          "memoryMb": 14265,
          "approved": false,
          "why": "scored 0.73 (needs 0.8)"
        }
      }
    },
    "playbook_titles": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 0,
          "score": 0,
          "firstTokenMs": 163,
          "totalMs": 2135,
          "tokensPerSecond": 26.1,
          "memoryMb": 1719,
          "approved": false,
          "why": "passed 0% of checks (needs 90%); scored 0.00 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 0,
          "score": 0,
          "firstTokenMs": 428,
          "totalMs": 4343,
          "tokensPerSecond": 13,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 0% of checks (needs 90%); scored 0.00 (needs 0.8)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 0,
          "score": 0,
          "firstTokenMs": 593,
          "totalMs": 6362,
          "tokensPerSecond": 9.8,
          "memoryMb": 5838,
          "approved": false,
          "why": "passed 0% of checks (needs 90%); scored 0.00 (needs 0.8)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 0.4,
          "score": 0.4,
          "firstTokenMs": 441,
          "totalMs": 4540,
          "tokensPerSecond": 12.6,
          "memoryMb": 14265,
          "approved": false,
          "why": "passed 40% of checks (needs 90%); scored 0.40 (needs 0.8)"
        }
      }
    },
    "outreach_label": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 4,
          "passRate": 1,
          "score": 0.75,
          "firstTokenMs": 112,
          "totalMs": 139,
          "tokensPerSecond": 117.6,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.75 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 239,
          "totalMs": 316,
          "tokensPerSecond": 41.7,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 316 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 375,
          "totalMs": 432,
          "tokensPerSecond": 37.5,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 432 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 453,
          "totalMs": 523,
          "tokensPerSecond": 40.8,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 523 ms"
        }
      }
    },
    "outreach_draft": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 3,
          "passRate": 1,
          "score": 0.444,
          "firstTokenMs": 120,
          "totalMs": 427,
          "tokensPerSecond": 111.1,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.44 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 3,
          "passRate": 1,
          "score": 0.833,
          "firstTokenMs": 259,
          "totalMs": 1350,
          "tokensPerSecond": 45.8,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 0.83, 1350 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 3,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 462,
          "totalMs": 1529,
          "tokensPerSecond": 35.3,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 1529 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 3,
          "passRate": 1,
          "score": 0.833,
          "firstTokenMs": 377,
          "totalMs": 1948,
          "tokensPerSecond": 34.8,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 0.83, 1948 ms"
        }
      }
    },
    "outreach_first_line": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 111,
          "totalMs": 208,
          "tokensPerSecond": 107.3,
          "memoryMb": 1719,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 208 ms"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 239,
          "totalMs": 441,
          "tokensPerSecond": 45.2,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 441 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 418,
          "totalMs": 842,
          "tokensPerSecond": 36.3,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 842 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 5,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 288,
          "totalMs": 642,
          "tokensPerSecond": 38.1,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 642 ms"
        }
      }
    },
    "intent_match": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 6,
          "passRate": 1,
          "score": 0.85,
          "firstTokenMs": 246,
          "totalMs": 3539,
          "tokensPerSecond": 31.3,
          "memoryMb": 1719,
          "approved": true,
          "why": "passed: 100% checks, score 0.85, 3539 ms"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 6,
          "passRate": 1,
          "score": 0.958,
          "firstTokenMs": 567,
          "totalMs": 4198,
          "tokensPerSecond": 14.1,
          "memoryMb": 3151,
          "approved": true,
          "why": "passed: 100% checks, score 0.96, 4198 ms"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 6,
          "passRate": 0.833,
          "score": 0.667,
          "firstTokenMs": 1099,
          "totalMs": 7803,
          "tokensPerSecond": 15.2,
          "memoryMb": 5838,
          "approved": false,
          "why": "passed 83% of checks (needs 90%); scored 0.67 (needs 0.8)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 6,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 649,
          "totalMs": 5394,
          "tokensPerSecond": 16.4,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 5394 ms"
        }
      }
    },
    "opportunity_explain": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 4,
          "passRate": 1,
          "score": 0.767,
          "firstTokenMs": 284,
          "totalMs": 10871,
          "tokensPerSecond": 33.2,
          "memoryMb": 1719,
          "approved": false,
          "why": "scored 0.77 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 4,
          "passRate": 0.5,
          "score": 0.353,
          "firstTokenMs": 722,
          "totalMs": 19098,
          "tokensPerSecond": 14.1,
          "memoryMb": 3151,
          "approved": false,
          "why": "passed 50% of checks (needs 90%); scored 0.35 (needs 0.8)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 1273,
          "totalMs": 30575,
          "tokensPerSecond": 13.3,
          "memoryMb": 5838,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 30575 ms"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 4,
          "passRate": 1,
          "score": 1,
          "firstTokenMs": 954,
          "totalMs": 21801,
          "tokensPerSecond": 17.6,
          "memoryMb": 14265,
          "approved": true,
          "why": "passed: 100% checks, score 1.00, 21801 ms"
        }
      }
    },
    "profile_suggest": {
      "baseline": "fixture",
      "baselineScore": 1,
      "models": {
        "qwen3.5-2b": {
          "tier": "16gb",
          "bytes": 1280835840,
          "params": 2,
          "activeParams": 2,
          "examples": 3,
          "passRate": 0,
          "score": 0,
          "firstTokenMs": 142,
          "totalMs": 16486,
          "tokensPerSecond": 42,
          "memoryMb": 1645,
          "approved": false,
          "why": "passed 0% of checks (needs 90%); scored 0.00 (needs 0.8)"
        },
        "qwen3.5-4b": {
          "tier": "16gb",
          "bytes": 2740937888,
          "params": 4,
          "activeParams": 4,
          "examples": 3,
          "passRate": 1,
          "score": 0.589,
          "firstTokenMs": 280,
          "totalMs": 21447,
          "tokensPerSecond": 33,
          "memoryMb": 3098,
          "approved": false,
          "why": "scored 0.59 (needs 0.8)"
        },
        "qwen3.5-9b": {
          "tier": "24gb",
          "bytes": 5680522464,
          "params": 9,
          "activeParams": 9,
          "examples": 3,
          "passRate": 1,
          "score": 0.522,
          "firstTokenMs": 462,
          "totalMs": 24658,
          "tokensPerSecond": 25.8,
          "memoryMb": 5855,
          "approved": false,
          "why": "scored 0.52 (needs 0.8)"
        },
        "qwen3.6-35b-a3b": {
          "tier": "32gb",
          "bytes": 20542732576,
          "params": 35,
          "activeParams": 3,
          "examples": 3,
          "passRate": 1,
          "score": 0.589,
          "firstTokenMs": 322,
          "totalMs": 19830,
          "tokensPerSecond": 31.9,
          "memoryMb": 19231,
          "approved": false,
          "why": "scored 0.59 (needs 0.8)"
        }
      }
    }
  }
};
