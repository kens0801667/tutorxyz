import assert from "node:assert/strict";
import { ThinkingLevel } from "@google/genai";
import {
  classifyAndRankModels,
  classifyGeminiError,
  detectUnambiguousPartialSpellingInTranscript,
  getFastThinkingConfig,
  LiveWordStateMachine,
  RawModelInfo,
} from "../src/services/gemini";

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
  thinkingLevel: ThinkingLevel.LOW,
});
assert.deepEqual(getFastThinkingConfig("gemini-3.1-flash-lite-preview"), {
  thinkingLevel: ThinkingLevel.LOW,
});
assert.deepEqual(getFastThinkingConfig("gemini-3.8-flash"), {
  thinkingLevel: ThinkingLevel.LOW,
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

// Test 5: LiveWordStateMachine Just-In-Time single-word sync & duplicate-call protection
const sm = new LiveWordStateMachine([
  { word: "pencil case", translation: "鉛筆盒" },
  { word: "library", translation: "圖書館" },
  { word: "notebook", translation: "筆記本" },
]);

assert.deepEqual(sm.getCurrentWord(), { index: 1, word: "pencil case", translation: "鉛筆盒" });

// 5a. Skip Word #1 from UI -> immediately advances to Word #2
const skip1 = sm.skipCurrentWord("可再加強");
assert.ok(skip1);
assert.equal(skip1.skipped.word, "pencil case");
assert.equal(skip1.result.score, 50);
assert.deepEqual(skip1.nextWord, { index: 2, word: "library", translation: "圖書館" });
assert.equal(skip1.allCompleted, false);

// 5b. Late duplicate recordWordResult for Word #1 must NOT skip Word #2!
const lateDup = sm.recordFromTool({ word: "pencil case", passed: false, score: 50 });
assert.equal(lateDup.kind, "duplicate_already_recorded");
assert.deepEqual(sm.getCurrentWord(), { index: 2, word: "library", translation: "圖書館" });

// 5c. Model completes Word #2 (even with slight casing/spacing variance) -> reveals Word #3
const rec2 = sm.recordFromTool({
  word: "Library",
  spelledLetters: "L-I-B-R-A-R-Y",
  passed: true,
  score: 95,
  feedback: "很棒！",
});
assert.equal(rec2.kind, "recorded");
if (rec2.kind === "recorded") {
  assert.equal(rec2.result.word, "library");
  assert.equal(rec2.completedCount, 2);
  assert.deepEqual(rec2.nextWord, { index: 3, word: "notebook", translation: "筆記本" });
  assert.equal(rec2.allCompleted, false);
}

// 5d. Model completes Word #3 -> allCompleted = true, average = round((50 + 95 + 100) / 3) = 82
const rec3 = sm.recordFromTool({
  word: "notebook",
  spelledLetters: "N-O-T-E-B-O-O-K",
  passed: true,
  score: 100,
  feedback: "滿分！",
});
assert.equal(rec3.kind, "recorded");
if (rec3.kind === "recorded") {
  assert.equal(rec3.allCompleted, true);
  assert.equal(rec3.nextWord, null);
  assert.equal(rec3.passedCount, 2);
  assert.equal(rec3.averageScore, 82);
}

// 5e. Extra tool call after completion returns already_completed cleanly
const extra = sm.recordFromTool({ word: "notebook", spelledLetters: "N-O-T-E-B-O-O-K", passed: true, score: 100 });
assert.equal(extra.kind, "already_completed");

// 5f. Contradictory model payload (passed=true with low score=50) is normalized to passed=false
const sm2 = new LiveWordStateMachine([{ word: "dog", translation: "狗" }]);
const partial = sm2.recordFromTool({ word: "dog", spelledLetters: "", passed: true, score: 50 });
assert.equal(partial.kind, "recorded");
if (partial.kind === "recorded") {
  assert.equal(partial.result.score, 50);
  assert.equal(partial.result.passed, false);
}

// Test 6: Strict spelling verification catches partial spelling (e.g. "s-c-h-e" for "schedule")
const smSchedule = new LiveWordStateMachine([
  { word: "schedule", translation: "時間表" },
  { word: "library", translation: "圖書館" },
]);

// 6a. Model reports spelledLetters="S-C-H-E" and tries to pass -> MUST REJECT & keep on Word #1
const partialModelAttempt = smSchedule.recordFromTool({
  word: "schedule",
  spelledLetters: "S-C-H-E",
  passed: true,
  score: 100,
});
assert.equal(partialModelAttempt.kind, "rejected_incomplete_spelling");
if (partialModelAttempt.kind === "rejected_incomplete_spelling") {
  assert.equal(partialModelAttempt.heardLetters, "sche");
  assert.equal(partialModelAttempt.missingCount, 4);
}
assert.deepEqual(smSchedule.getCurrentWord(), { index: 1, word: "schedule", translation: "時間表" });

// 6b. Even if model cheats and writes full "S-C-H-E-D-U-L-E", transcript showing only "schedule s c h e" catches it!
smSchedule.appendInputTranscript("schedule s c h e");
const cheatedAttempt = smSchedule.recordFromTool({
  word: "schedule",
  spelledLetters: "S-C-H-E-D-U-L-E",
  passed: true,
  score: 100,
});
assert.equal(cheatedAttempt.kind, "rejected_incomplete_spelling");
assert.deepEqual(smSchedule.getCurrentWord(), { index: 1, word: "schedule", translation: "時間表" });

// 6c. Student finishes spelling remaining letters "d u l e" -> now PASSES and advances to Word #2!
smSchedule.appendInputTranscript("d u l e");
const completeAttempt = smSchedule.recordFromTool({
  word: "schedule",
  spelledLetters: "S-C-H-E-D-U-L-E",
  passed: true,
  score: 100,
});
assert.equal(completeAttempt.kind, "recorded");
if (completeAttempt.kind === "recorded") {
  assert.equal(completeAttempt.result.passed, true);
  assert.deepEqual(completeAttempt.nextWord, { index: 2, word: "library", translation: "圖書館" });
}

// 6d. ASR merged partial tokens ("schedule sche" / "schedule sc he" / "schedule es see aitch ee") are ALSO caught!
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule sche", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule sc he", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule. S. C. H. E.", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule es see aitch ee", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e d u l e", "schedule"), null);
assert.equal(detectUnambiguousPartialSpellingInTranscript("book", "book"), null);

// 6e. REPEATED partial spelling ("s-c-h-e" then "s-c-h-e" again = "schesche") MUST STILL BE REJECTED!
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e s c h e", "schedule"), "schesche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("dog d o d o", "dog"), "dodo");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e t u l e", "schedule"), null); // 1-letter ASR slip allowed

const smRepeat = new LiveWordStateMachine([
  { word: "schedule", translation: "時間表" },
  { word: "book", translation: "書本" },
]);
smRepeat.appendInputTranscript("schedule s c h e");
assert.equal(
  smRepeat.recordFromTool({ word: "schedule", spelledLetters: "S-C-H-E-D-U-L-E", passed: true, score: 100 }).kind,
  "rejected_incomplete_spelling"
);
// Student repeats s-c-h-e a 2nd AND 3rd time -> MUST NEVER PASS even after 2+ rejections!
smRepeat.appendInputTranscript("s c h e");
assert.equal(
  smRepeat.recordFromTool({ word: "schedule", spelledLetters: "S-C-H-E-D-U-L-E", passed: true, score: 100 }).kind,
  "rejected_incomplete_spelling"
);
smRepeat.appendInputTranscript("s c h e");
assert.equal(
  smRepeat.recordFromTool({ word: "schedule", spelledLetters: "S-C-H-E-S-C-H-E", passed: true, score: 100 }).kind,
  "rejected_incomplete_spelling"
);
assert.deepEqual(smRepeat.getCurrentWord(), { index: 1, word: "schedule", translation: "時間表" });

// Teacher can still properly close the word with passed=false after failed attempts, OR pass once d-u-l-e is spoken!
smRepeat.appendInputTranscript("d u l e");
const nowComplete = smRepeat.recordFromTool({
  word: "schedule",
  spelledLetters: "S-C-H-E-D-U-L-E",
  passed: true,
  score: 90,
});
assert.equal(nowComplete.kind, "recorded");
if (nowComplete.kind === "recorded") {
  assert.equal(nowComplete.result.passed, true);
  assert.deepEqual(nowComplete.nextWord, { index: 2, word: "book", translation: "書本" });
}

// Test 7: classifyGeminiError distinguishes Google API quota / external limits cleanly
assert.equal(classifyGeminiError({ status: 429, message: "RESOURCE_EXHAUSTED" }).category, "quota_exceeded");
assert.equal(classifyGeminiError({ status: 429, message: "RESOURCE_EXHAUSTED" }).isExternalLimit, true);
assert.equal(classifyGeminiError({ code: 1011, reason: "Quota exceeded for project" }).category, "quota_exceeded");
assert.equal(classifyGeminiError({ status: 401, message: "API_KEY_INVALID" }).category, "invalid_api_key");
assert.equal(classifyGeminiError({ status: 503, message: "Model overloaded" }).category, "service_overloaded");
assert.equal(classifyGeminiError(new Error("REQUEST_TIMEOUT")).category, "timeout");
assert.equal(classifyGeminiError(new Error("NO_WORDS_DETECTED")).category, "no_words_detected");
assert.equal(classifyGeminiError(new Error("NO_WORDS_DETECTED")).isExternalLimit, false);

console.log("ALL MODEL SELECTION, SPELLING GUARDRAIL & ERROR CLASSIFICATION TESTS PASSED!");
