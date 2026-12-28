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

// Test 5: Blind-Live deterministic LiveWordStateMachine (word-only, skip, sequential sync, completion)
const sm = new LiveWordStateMachine(
  [
    { word: "pencil case", translation: "鉛筆盒" },
    { word: "library", translation: "圖書館" },
    { word: "notebook", translation: "筆記本" },
  ],
  "zh-Hant"
);

assert.deepEqual(sm.getCurrentWord(), { index: 1, word: "pencil case", translation: "鉛筆盒" });

// 5a. Skip Word #1 from UI -> immediately advances to Word #2 and returns reveal + next cue speakText
const skip1 = sm.skipCurrentWord("可再加強");
assert.ok(skip1);
assert.equal(skip1.verdict, "skipped_next_word");
assert.equal(skip1.recordedResult?.word, "pencil case");
assert.equal(skip1.recordedResult?.score, 50);
assert.deepEqual(skip1.currentWord, { index: 2, word: "library", translation: "圖書館" });
assert.equal(skip1.allCompleted, false);
assert.ok(skip1.speakText.includes("圖書館"));

// 5b. Word-only attempt on Word #2 -> need_spelling (does NOT pass!)
const wordOnly2 = sm.submitStudentSpeech({ heardWord: "library", heardLetters: "" });
assert.equal(wordOnly2.verdict, "need_spelling");
assert.equal(wordOnly2.advancedWord, false);
assert.deepEqual(sm.getCurrentWord(), { index: 2, word: "library", translation: "圖書館" });

// 5c. Student spells all letters of Word #2 -> passes and advances to Word #3
const rec2 = sm.submitStudentSpeech({ heardWord: "", heardLetters: "L-I-B-R-A-R-Y" });
assert.equal(rec2.verdict, "passed_next_word");
assert.equal(rec2.advancedWord, true);
assert.equal(rec2.recordedResult?.word, "library");
assert.equal(rec2.recordedResult?.score, 100);
assert.deepEqual(rec2.currentWord, { index: 3, word: "notebook", translation: "筆記本" });

// 5d. Student pronounces & spells Word #3 -> allCompleted = true, average = round((50 + 100 + 100) / 3) = 83
const rec3 = sm.submitStudentSpeech({ heardWord: "notebook", heardLetters: "N-O-T-E-B-O-O-K" });
assert.equal(rec3.verdict, "passed_all_completed");
assert.equal(rec3.allCompleted, true);
assert.equal(rec3.currentWord, null);
assert.equal(rec3.passedCount, 2);
assert.equal(rec3.averageScore, 83);

// 5e. Extra speech after completion returns already_completed cleanly
const extra = sm.submitStudentSpeech({ heardWord: "notebook", heardLetters: "N-O-T-E-B-O-O-K" });
assert.equal(extra.verdict, "already_completed");

// Test 6: Blind-Live strict spelling verification on "schedule" (partial, repeated partial, middle-missing, incremental, acoustic, max attempts)
const smSchedule = new LiveWordStateMachine(
  [
    { word: "schedule", translation: "時間表" },
    { word: "book", translation: "書本" },
  ],
  "zh-Hant",
  4
);

// 6a. Partial spelling ("schedule", "S-C-H-E") -> MUST NOT pass, MUST NOT leak "dule"
const partialAttempt = smSchedule.submitStudentSpeech({
  heardWord: "schedule",
  heardLetters: "S-C-H-E",
});
assert.equal(partialAttempt.verdict, "partial_spelling");
assert.equal(partialAttempt.advancedWord, false);
assert.ok(!/d[\s-]*u[\s-]*l[\s-]*e/i.test(partialAttempt.speakText));
assert.deepEqual(smSchedule.getCurrentWord(), { index: 1, word: "schedule", translation: "時間表" });

// 6b. Student REPEATS "S-C-H-E" a second time -> repeated_partial_spelling, MUST NOT pass!
const repeatPartial = smSchedule.submitStudentSpeech({
  heardWord: "",
  heardLetters: "S-C-H-E",
});
assert.equal(repeatPartial.verdict, "repeated_partial_spelling");
assert.equal(repeatPartial.advancedWord, false);
assert.ok(!/d[\s-]*u[\s-]*l[\s-]*e/i.test(repeatPartial.speakText));

// 6c. Student drops ONE letter in the middle ("S-C-H-D-U-L-E", missing 'e') -> wrong_spelling, MUST NOT pass!
const missingMid = smSchedule.submitStudentSpeech({
  heardWord: "schedule",
  heardLetters: "S-C-H-D-U-L-E",
});
assert.equal(missingMid.verdict, "wrong_spelling");
assert.equal(missingMid.advancedWord, false);
assert.deepEqual(smSchedule.getCurrentWord(), { index: 1, word: "schedule", translation: "時間表" });

// 6d. Bare fragment ("D-U-L-E") MUST NOT pass (prevents ASR 4-letter hallucination from sneaking a pass);
// full spelling from start ("S-C-H-E-D-U-L-E") PASSES!
const fragmentOnly = smSchedule.submitStudentSpeech({
  heardWord: "",
  heardLetters: "D-U-L-E",
});
assert.equal(fragmentOnly.verdict, "failed_reveal_next_word"); // 4th failed attempt closes without passing
assert.equal(fragmentOnly.recordedResult?.passed, false);

const smScheduleFull = new LiveWordStateMachine(
  [
    { word: "schedule", translation: "時間表" },
    { word: "book", translation: "書本" },
  ],
  "zh-Hant",
  4
);
smScheduleFull.submitStudentSpeech({ heardWord: "schedule", heardLetters: "S-C-H-E" });
smScheduleFull.submitStudentSpeech({ heardWord: "", heardLetters: "S-C-H-E" });
smScheduleFull.submitStudentSpeech({ heardWord: "schedule", heardLetters: "S-C-H-D-U-L-E" });
const fullFinish = smScheduleFull.submitStudentSpeech({
  heardWord: "",
  heardLetters: "S-C-H-E-D-U-L-E",
});
assert.equal(fullFinish.verdict, "passed_next_word");
assert.equal(fullFinish.advancedWord, true);
assert.equal(fullFinish.recordedResult?.passed, true);
assert.deepEqual(smScheduleFull.getCurrentWord(), { index: 2, word: "book", translation: "書本" });

// 6e. Even if model hallucinates full letters while ASR transcript clearly shows middle-missing "schdule", per-turn check catches it!
const smCheat = new LiveWordStateMachine([{ word: "schedule", translation: "時間表" }], "zh-Hant", 4);
smCheat.appendInputTranscript("schedule s c h d u l e");
const cheatedMid = smCheat.submitStudentSpeech({
  heardWord: "schedule",
  heardLetters: "S-C-H-E-D-U-L-E",
});
assert.equal(cheatedMid.advancedWord, false);
assert.equal(cheatedMid.verdict, "wrong_spelling");

// 6e-2. Multi-turn regression: Turn 1 ("schedule s c h e") -> Turn 2 ("s c h e") -> Turn 3 ("schedule s c h d u l e")
// Even if model cheats with heardLetters="S-C-H-E-D-U-L-E" on Turn 3, per-turn transcript MUST NOT glue Turn 1's "e" onto Turn 3's "dule"!
const smMultiTurn = new LiveWordStateMachine([{ word: "schedule", translation: "時間表" }], "zh-Hant", 4);
smMultiTurn.appendInputTranscript("Schedule. S C H E");
const mt1 = smMultiTurn.submitStudentSpeech({ heardWord: "schedule", heardLetters: "S-C-H-E" });
assert.equal(mt1.verdict, "partial_spelling");
assert.equal(mt1.advancedWord, false);

smMultiTurn.appendInputTranscript("S C H E");
const mt2 = smMultiTurn.submitStudentSpeech({ heardWord: "", heardLetters: "S-C-H-E" });
assert.equal(mt2.verdict, "repeated_partial_spelling");
assert.equal(mt2.advancedWord, false);

// Empty ghost call must NOT burn a failed attempt
const ghost = smMultiTurn.submitStudentSpeech({ heardWord: "", heardLetters: "" });
assert.equal(ghost.verdict, "need_spelling");
assert.equal(ghost.advancedWord, false);

smMultiTurn.appendInputTranscript("Schedule. S C H D U L E");
const mt3 = smMultiTurn.submitStudentSpeech({ heardWord: "schedule", heardLetters: "S-C-H-E-D-U-L-E" });
assert.equal(mt3.verdict, "wrong_spelling");
assert.equal(mt3.advancedWord, false);

// Full spelling "S C H E D U L E" on Turn 4 MUST pass
smMultiTurn.appendInputTranscript("S C H E D U L E");
const mt4 = smMultiTurn.submitStudentSpeech({ heardWord: "", heardLetters: "S-C-H-E-D-U-L-E" });
assert.equal(mt4.verdict, "passed_all_completed");
assert.equal(mt4.advancedWord, true);
assert.equal(mt4.recordedResult?.passed, true);

// 6f. Acoustic 1-letter confusable at exact length (d->t: S-C-H-E-T-U-L-E) is accepted without false-reject
const smAcoustic = new LiveWordStateMachine([{ word: "schedule", translation: "時間表" }], "zh-Hant");
const acousticPass = smAcoustic.submitStudentSpeech({
  heardWord: "schedule",
  heardLetters: "S-C-H-E-T-U-L-E",
});
assert.equal(acousticPass.verdict, "passed_all_completed");
assert.equal(acousticPass.recordedResult?.passed, true);

// 6g. Transcript helper catches middle-missing ("schedule s c h d u l e"), partial ("sche"), and repeated ("schesche")
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule sche", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule sc he", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule. S. C. H. E.", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule es see aitch ee", "schedule"), "sche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e s c h e", "schedule"), "schesche");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h d u l e", "schedule"), "schdule");
assert.equal(detectUnambiguousPartialSpellingInTranscript("dog d o d o", "dog"), "dodo");
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e d u l e", "schedule"), null);
assert.equal(detectUnambiguousPartialSpellingInTranscript("schedule s c h e t u l e", "schedule"), null);
assert.equal(detectUnambiguousPartialSpellingInTranscript("book", "book"), null);

// 6h. Safe hints & opening cue never leak the full word
const smHint = new LiveWordStateMachine([{ word: "schedule", translation: "時間表" }], "zh-Hant");
const openingCue = smHint.getOpeningSpeakText();
assert.ok(openingCue.includes("時間表") && !openingCue.toLowerCase().includes("schedule"));
const hint1 = smHint.getHintSpeakText();
const hint2 = smHint.getHintSpeakText();
assert.ok(hint1.includes("8") && !hint1.toLowerCase().includes("schedule"));
assert.ok(hint2.includes("S") && !hint2.toLowerCase().includes("schedule"));

// 6i. Nonsense / repeated middle spelling ("subject" -> "S-U-B-S-U-B") MUST be rejected and surface heardLetters
const smSubject = new LiveWordStateMachine([{ word: "subject", translation: "科目" }], "zh-Hant", 4);
const subsubAttempt = smSubject.submitStudentSpeech({
  heardWord: "subject",
  heardLetters: "S-U-B-S-U-B",
});
assert.equal(subsubAttempt.verdict, "wrong_spelling");
assert.equal(subsubAttempt.advancedWord, false);
assert.equal(subsubAttempt.heardLetters, "S-U-B-S-U-B");
assert.equal(detectUnambiguousPartialSpellingInTranscript("subject subsub", "subject"), "subsub");
const subjectPass = smSubject.submitStudentSpeech({
  heardWord: "subject",
  heardLetters: "S-U-B-J-E-C-T",
});
assert.equal(subjectPass.verdict, "passed_all_completed");
assert.equal(subjectPass.recordedResult?.passed, true);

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
