import assert from "node:assert/strict";
import { ThinkingLevel } from "@google/genai";
import { classifyAndRankModels, getFastThinkingConfig, RawModelInfo } from "../src/services/gemini";

const REALISTIC_2026_MODELS: RawModelInfo[] = [
  { name: "models/gemini-3.1-flash-image-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3.1-flash-image", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-flash-image", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-flash-image-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3-pro-image-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.0-flash-exp-image-generation", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3.1-pro-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3.1-pro-preview-customtools", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3.1-flash-lite-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3-flash-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-3-pro-preview", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-flash", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-flash-lite", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-pro", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.0-flash", supportedActions: ["generateContent", "countTokens"] },
  { name: "models/gemini-2.5-flash-native-audio-preview-12-2025", supportedActions: ["bidiGenerateContent", "generateContent"] },
  { name: "models/gemini-2.5-flash-preview-tts", supportedActions: ["generateContent"] },
  { name: "models/gemini-2.5-pro-preview-tts", supportedActions: ["generateContent"] },
  { name: "models/gemini-robotics-er-1.5-preview", supportedActions: ["generateContent"] },
  { name: "models/gemini-2.5-computer-use-preview-10-2025", supportedActions: ["generateContent"] },
  { name: "models/gemini-embedding-001", supportedActions: ["embedContent"] },
  { name: "models/gemma-3-27b-it", supportedActions: ["generateContent"] },
];

// Test 1: Image models and specialized models must NEVER enter standard list or be recommended
const res = classifyAndRankModels(REALISTIC_2026_MODELS);
console.log("Standard ranked:", res.standard);
console.log("Recommended:", res.recommended);

for (const bad of [
  "gemini-3.1-flash-image-preview",
  "gemini-3.1-flash-image",
  "gemini-2.5-flash-image",
  "gemini-2.5-flash-image-preview",
  "gemini-3-pro-image-preview",
  "gemini-2.0-flash-exp-image-generation",
  "gemini-3.1-pro-preview-customtools",
  "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.5-flash-preview-tts",
  "gemini-robotics-er-1.5-preview",
  "gemini-2.5-computer-use-preview-10-2025",
  "gemini-embedding-001",
  "gemma-3-27b-it",
]) {
  assert.ok(!res.standard.includes(bad), `Unexpected model in standard list: ${bad}`);
}

assert.equal(res.recommended.standard, "gemini-3-flash-preview");
assert.equal(res.standard[1], "gemini-3.1-flash-lite-preview");
assert.equal(res.recommended.live, "gemini-2.5-flash-native-audio-preview-12-2025");
assert.equal(res.recommended.tts, "gemini-2.5-flash-preview-tts");

// Test 2: When 2.5-flash + 2.5-flash-image only, 2.5-flash wins cleanly
const res25 = classifyAndRankModels([
  { name: "models/gemini-2.5-flash-image", supportedActions: ["generateContent"] },
  { name: "models/gemini-2.5-flash", supportedActions: ["generateContent"] },
  { name: "models/gemini-2.5-pro", supportedActions: ["generateContent"] },
]);
assert.equal(res25.recommended.standard, "gemini-2.5-flash");
assert.ok(!res25.standard.includes("gemini-2.5-flash-image"));

// Test 3: When a future 3.1-flash GA launches, it outranks 3-flash-preview
const resFuture = classifyAndRankModels([
  ...REALISTIC_2026_MODELS,
  { name: "models/gemini-3.1-flash", supportedActions: ["generateContent"] },
]);
assert.equal(resFuture.recommended.standard, "gemini-3.1-flash");

// Test 4: Fast thinkingConfig avoids 20-60s+ default HIGH/dynamic thinking latency
assert.deepEqual(getFastThinkingConfig("gemini-3-flash-preview"), {
  thinkingLevel: ThinkingLevel.MINIMAL,
});
assert.deepEqual(getFastThinkingConfig("gemini-3.1-flash-lite-preview"), {
  thinkingLevel: ThinkingLevel.MINIMAL,
});
assert.deepEqual(getFastThinkingConfig("gemini-3.1-pro-preview"), {
  thinkingLevel: ThinkingLevel.LOW,
});
assert.deepEqual(getFastThinkingConfig("gemini-2.5-flash"), {
  thinkingBudget: 0,
});
assert.deepEqual(getFastThinkingConfig("gemini-2.5-flash-lite"), {
  thinkingBudget: 0,
});
assert.deepEqual(getFastThinkingConfig("gemini-2.5-pro"), {
  thinkingBudget: 128,
});
assert.equal(getFastThinkingConfig("gemini-2.0-flash"), undefined);

console.log("ALL MODEL SELECTION TESTS PASSED!");
