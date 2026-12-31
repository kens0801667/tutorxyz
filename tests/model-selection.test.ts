import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ThinkingLevel } from "@google/genai";
import {
  buildLocalTeacherScript,
  buildLocalTeacherScriptSegments,
  buildSafeHeardFeedback,
  classifyAndRankModels,
  classifyGeminiError,
  detectAnswerLeakInOutput,
  detectUnambiguousPartialSpellingInTranscript,
  getFastThinkingConfig,
  getVoiceConfig,
  LiveWordStateMachine,
  RawModelInfo,
  resolveBcp47Lang,
} from "../src/services/gemini";
import { formatQuestionForTts, pickBrowserVoiceForLang, resumeAudioContextSafely } from "../src/services/ttsPlayer";
import {
  cleanTranscriptNoise,
  isWhisperHallucination,
  normalizeSpelledTranscript,
} from "../src/services/letterNormalizer";
import {
  encodePcm16ToWavBytes,
  prepareSpeechTurnAudio,
  resampleLinearLowPassFallback,
  safePeakNormalize,
  trimTrailingSilence,
} from "../src/services/audioUtils";
import {
  buildSpoilerFreePronunciationLights,
  isAcousticPronunciationPass,
  resolveEffectiveSpeakingEngine,
  resolveStaticPromptAudioUrl,
} from "../src/services/speechBackend";
import { isPronunciationMatch } from "../src/services/liveGrader";
import { clearDebugLogs, debugLog, formatDebugReportJson } from "../src/services/debugLog";
import {
  localizeDefaultLevel,
  localizeDefaultTopic,
  resolveEffectiveCalendarName,
} from "../src/i18n/defaults";
import { formatLetterGuide } from "../src/components/LearningScreen";
import { normalizeAppConfig } from "../src/services/configStorage";
import { getDefaultVoiceForStyle, TEACHER_VOICES } from "../src/types";
import {
  beginApiActivity,
  getApiActivitySnapshot,
  pulseLiveActivity,
  resetApiActivityStats,
  setLiveActivityState,
} from "../src/services/apiActivity";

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

// 6h. Progressive 3-stage hints (first letter+POS -> first+last+blanked example -> first+second+last) never leak full word & keep pass score 100
const smHint = new LiveWordStateMachine(
  [
    {
      word: "schedule",
      translation: "時間表",
      partOfSpeech: "n.",
      exampleSentence: "Please check your class schedule before Monday.",
      exampleTranslation: "星期一前請確認你的課表。",
    },
  ],
  "zh-Hant"
);
const openingCue = smHint.getOpeningSpeakText();
assert.ok(openingCue.includes("時間表") && !openingCue.toLowerCase().includes("schedule"));
const hint1 = smHint.getHintInfo();
assert.equal(hint1.hint?.level, 1);
assert.equal(hint1.hint?.maskedWord, "S _ _ _ _ _ _ _");
assert.equal(hint1.hint?.partOfSpeech, "n.");
assert.equal(hint1.hint?.blankedExample, undefined);
assert.ok(hint1.speakText.includes("S") && !hint1.speakText.toLowerCase().includes("schedule"));

const hint2 = smHint.getHintInfo();
assert.equal(hint2.hint?.level, 2);
assert.equal(hint2.hint?.maskedWord, "S _ _ _ _ _ _ E");
assert.ok(hint2.hint?.blankedExample?.includes("______") && !hint2.hint?.blankedExample?.toLowerCase().includes("schedule"));
assert.ok(hint2.speakText.includes("S") && hint2.speakText.includes("E") && !hint2.speakText.toLowerCase().includes("schedule"));

const hint3 = smHint.getHintInfo();
assert.equal(hint3.hint?.level, 3);
assert.equal(hint3.hint?.maskedWord, "S C _ _ _ _ _ E");
assert.ok(hint3.speakText.includes("S-C") && hint3.speakText.includes("E") && !hint3.speakText.toLowerCase().includes("schedule"));

// Passing after using hints still awards full score (100)
const hintPass = smHint.submitStudentSpeech({ heardWord: "schedule", heardLetters: "S-C-H-E-D-U-L-E" });
assert.equal(hintPass.verdict, "passed_all_completed");
assert.equal(hintPass.recordedResult?.score, 100);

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

// Test 8: Decoupled TeacherStyle & TeacherVoice selection (6 core voices + legacy migration)
assert.equal(TEACHER_VOICES.length, 6);
assert.equal(getDefaultVoiceForStyle("enthusiastic"), "Kore");
assert.equal(getDefaultVoiceForStyle("strict"), "Fenrir");
assert.equal(getDefaultVoiceForStyle("socratic"), "Charon");
assert.equal(getDefaultVoiceForStyle("humorous"), "Puck");
assert.equal(getVoiceConfig("strict", "Aoede").voiceName, "Aoede");
assert.equal(getVoiceConfig("strict").voiceName, "Fenrir");
assert.equal(getVoiceConfig("humorous", "Zephyr").voiceName, "Zephyr");

// Test 9: Gemini API Activity LED tracker counts, live state, and recent log
resetApiActivityStats();
const doneText = beginApiActivity("text", "generateVocabulary", "gemini-2.5-flash");
assert.equal(getApiActivitySnapshot().activeCount, 1);
assert.equal(getApiActivitySnapshot().isPulsing, true);
assert.equal(getApiActivitySnapshot().counts.standard, 1);
doneText("success", "gemini-2.5-flash");
assert.equal(getApiActivitySnapshot().activeCount, 0);
assert.equal(getApiActivitySnapshot().recent[0]?.operation, "generateVocabulary");
assert.equal(getApiActivitySnapshot().recent[0]?.status, "success");

const doneTts = beginApiActivity("tts", "prefetchAudio", "gemini-2.5-flash-preview-tts", true);
doneTts("rate_limited");
assert.equal(getApiActivitySnapshot().counts.tts, 1);
assert.equal(getApiActivitySnapshot().lastErrorKind, "rate_limited");

setLiveActivityState(true, "gemini-2.5-flash-native-audio-preview-12-2025");
pulseLiveActivity();
assert.equal(getApiActivitySnapshot().liveConnected, true);
assert.equal(getApiActivitySnapshot().liveStreaming, true);
assert.equal(getApiActivitySnapshot().counts.liveSessions, 1);
setLiveActivityState(false);
assert.equal(getApiActivitySnapshot().liveConnected, false);

// Test 10: All 7 languages BCP-47 resolution, bilingual script purity, written question TTS formatting & strict voice isolation
const ALL_7_LANG_CASES: Array<{
  lang: string;
  bcp47: string;
  translation: string;
  exampleTranslation: string;
  writtenQuestion: string;
  expectedBlank: string;
}> = [
  {
    lang: "zh-Hant",
    bcp47: "zh-TW",
    translation: "教室",
    exampleTranslation: "學生在教室裡上課。",
    writtenQuestion: "學生上課的地方英文是 ___ 。",
    expectedBlank: "空格",
  },
  {
    lang: "zh-Hans",
    bcp47: "zh-CN",
    translation: "教室",
    exampleTranslation: "学生在教室里上课。",
    writtenQuestion: "学生上课的地方英文是 ___ 。",
    expectedBlank: "空格",
  },
  {
    lang: "ja",
    bcp47: "ja-JP",
    translation: "教室",
    exampleTranslation: "生徒は教室で勉強します。",
    writtenQuestion: "生徒たちが勉強する部屋を英語で ___ と言います。",
    expectedBlank: "空欄",
  },
  {
    lang: "ko",
    bcp47: "ko-KR",
    translation: "교실",
    exampleTranslation: "학생들은 교실에서 공부합니다.",
    writtenQuestion: "학생들이 공부하는 방을 영어로 ___ 라고 합니다.",
    expectedBlank: "빈칸",
  },
  {
    lang: "es",
    bcp47: "es-ES",
    translation: "aula",
    exampleTranslation: "Los estudiantes estudian en el aula.",
    writtenQuestion: "La sala donde estudian los alumnos es ___ .",
    expectedBlank: "espacio en blanco",
  },
  {
    lang: "fr",
    bcp47: "fr-FR",
    translation: "salle de classe",
    exampleTranslation: "Les élèves étudient dans la salle de classe.",
    writtenQuestion: "La pièce où les élèves étudient est ___ .",
    expectedBlank: "blanc",
  },
  {
    lang: "de",
    bcp47: "de-DE",
    translation: "Klassenzimmer",
    exampleTranslation: "Die Schüler lernen im Klassenzimmer.",
    writtenQuestion: "Der Raum, in dem Schüler lernen, heißt ___ .",
    expectedBlank: "Lücke",
  },
];

// Simulated zh-TW Windows OS voices (NO ja/ko/es/fr/de voices installed!)
const WINDOWS_ZHTW_ONLY_VOICES = [
  { lang: "zh-TW", name: "Microsoft Hanhan - Chinese (Traditional, Taiwan)" },
  { lang: "en-US", name: "Microsoft Zira - English (United States)" },
];

for (const tc of ALL_7_LANG_CASES) {
  assert.equal(resolveBcp47Lang(tc.lang), tc.bcp47);

  const wordObj = {
    word: "classroom",
    translation: tc.translation,
    partOfSpeech: "n.",
    exampleSentence: "Students study in the classroom.",
    exampleTranslation: tc.exampleTranslation,
  };

  // 1) Local teacher script must NOT contain double periods or English meta-instructions
  const script = buildLocalTeacherScript(wordObj, tc.lang);
  assert.ok(!script.includes("。。") && !script.includes(".."), `Double punctuation in ${tc.lang}: ${script}`);
  assert.ok(!script.toLowerCase().includes("read aloud"), `Meta-instruction leaked in ${tc.lang}`);
  assert.ok(script.includes(tc.exampleTranslation), `Missing example translation in ${tc.lang}`);

  // 2) Bilingual segments must tag English parts as en-US and native parts as exact BCP-47
  const segs = buildLocalTeacherScriptSegments(wordObj, tc.lang);
  assert.equal(segs[0]?.lang, "en-US");
  assert.ok(segs.some((s) => s.lang === tc.bcp47 && s.text.includes(tc.exampleTranslation)));
  assert.ok(segs.some((s) => s.lang === "en-US" && s.text.includes("Students study in the classroom.")));

  // 3) Written test question TTS formatter must use localized blank word (never English "blank" for CJK/EU)
  const formattedQ = formatQuestionForTts(tc.writtenQuestion, tc.lang);
  assert.equal(formattedQ.lang, tc.bcp47);
  assert.ok(
    formattedQ.text.includes(tc.expectedBlank),
    `Expected localized blank "${tc.expectedBlank}" for ${tc.lang}, got: ${formattedQ.text}`
  );
  assert.ok(!formattedQ.text.includes("___"), `Raw underscores remained in ${tc.lang}`);

  // 4) Strict browser voice isolation: zh-TW Windows voice MUST NEVER be chosen for ja/ko/es/fr/de
  const picked = pickBrowserVoiceForLang(WINDOWS_ZHTW_ONLY_VOICES, tc.bcp47);
  if (tc.lang === "zh-Hant" || tc.lang === "zh-Hans") {
    assert.ok(picked?.lang.startsWith("zh"), `Expected zh voice for ${tc.lang}`);
  } else {
    assert.equal(
      picked,
      undefined,
      `Cross-language voice leak! Picked "${picked?.name}" for ${tc.bcp47}`
    );
  }
}

// Pure English written question should stay en-US with "blank"
const enFormattedQ = formatQuestionForTts("Students study in the ___ every day.", "ja");
assert.equal(enFormattedQ.lang, "en-US");
assert.ok(enFormattedQ.text.includes("blank"));

// Test 11: Static codebase regression audit — ZERO UI components may bypass UnifiedTtsPlayer with raw SpeechSynthesisUtterance
const componentsDir = path.resolve(process.cwd(), "src", "components");
for (const file of fs.readdirSync(componentsDir)) {
  if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue;
  const content = fs.readFileSync(path.join(componentsDir, file), "utf8");
  assert.ok(
    !content.includes("new SpeechSynthesisUtterance"),
    `Component ${file} bypasses UnifiedTtsPlayer with raw SpeechSynthesisUtterance!`
  );
}

// Test 12: Built-in default level/topic/quick-topic & calendar name follow UI language across all 7 languages,
// while custom inputs and post-sync locked calendar names stay preserved.
assert.equal(localizeDefaultLevel("國一上學期", "ja"), "中学1年生1学期");
assert.equal(localizeDefaultLevel("中学1年生1学期", "ko"), "중학교 1학년 1학기");
assert.equal(localizeDefaultLevel("康軒國二第三課", "ja"), "康軒國二第三課");

assert.equal(localizeDefaultTopic("學校生活與文具", "ja"), "学校生活と文房具");
assert.equal(localizeDefaultTopic("動物世界", "ja"), "動物の世界");
assert.equal(localizeDefaultTopic("動物の世界", "es"), "Mundo animal");
assert.equal(localizeDefaultTopic("TOEIC 商務英文", "ja"), "TOEIC 商務英文");

// Calendar name follows UI language before sync/customization
assert.equal(resolveEffectiveCalendarName("", false, "ja"), "tutorxyz 学習履歴");
assert.equal(resolveEffectiveCalendarName("tutorxyz學習紀錄", false, "ja"), "tutorxyz 学習履歴");
assert.equal(resolveEffectiveCalendarName("tutorxyz 学習履歴", false, "es"), "Registro tutorxyz");
// Once synced (calendarNameLocked=true) or manually customized, it stays locked across language switches
assert.equal(resolveEffectiveCalendarName("tutorxyz學習紀錄", true, "ja"), "tutorxyz學習紀錄");
assert.equal(resolveEffectiveCalendarName("小明的英文日記", false, "ja"), "小明的英文日記");

// Test 13: Flashcard letter guide NEVER drops trailing consonants (e.g. backpack -> must keep final 'k')
for (const sample of ["backpack", "library", "schedule", "classroom", "notebook", "breakfast", "light", "building"]) {
  const guide = formatLetterGuide(sample);
  assert.equal(
    guide.replace(/\s*·\s*/g, ""),
    sample,
    `formatLetterGuide dropped/altered letters for "${sample}": got "${guide}"`
  );
}

// Test 14: normalizeAppConfig enforces safe defaults, clamps volume, maps legacy voices, and respects calendar lock
const normDefault = normalizeAppConfig({});
assert.equal(normDefault.apiKeyStorageMode, "local");
assert.equal(normDefault.teacherVoice, "Kore");
assert.equal(normDefault.audioEngine, "ai");
assert.equal(normDefault.volume, 100);
assert.equal(normDefault.calendarNameLocked, false);
assert.equal(normDefault.calendarName, "");

const normCustom = normalizeAppConfig({
  geminiApiKey: "  AIzaTestKey  ",
  apiKeyStorageMode: "session",
  teacherStyle: "strict",
  teacherVoice: "Aoede",
  audioEngine: "browser",
  volume: 150,
  calendarName: "My Custom Study Log",
  googleDriveSyncEnabled: true,
  googleCalendarSyncEnabled: true,
});
assert.equal(normCustom.geminiApiKey, "AIzaTestKey");
assert.equal(normCustom.apiKeyStorageMode, "session");
assert.equal(normCustom.teacherVoice, "Aoede");
assert.equal(normCustom.audioEngine, "browser");
assert.equal(normCustom.volume, 100);
assert.equal(normCustom.calendarNameLocked, true);
assert.equal(normCustom.calendarName, "My Custom Study Log");
assert.equal(normCustom.googleDriveSyncEnabled, true);
assert.equal(normCustom.googleCalendarSyncEnabled, true);

const normBuiltInCal = normalizeAppConfig({ calendarName: "tutorxyz學習紀錄" });
assert.equal(normBuiltInCal.calendarNameLocked, false);
assert.equal(normBuiltInCal.calendarName, "");

// Test 15: Live anti-leak output transcript detector blocks direct word & spelled-letter leaks without false positives
assert.equal(
  detectAnswerLeakInOutput(
    "第一題是蘋果，英文是 apple，拼法是 A-P-P-L-E。",
    "apple",
    "你好，我們開始口說測驗吧！第一題是「蘋果」，請說出它的英文發音，並把每個英文字母逐一拼出來！"
  ),
  true
);
assert.equal(
  detectAnswerLeakInOutput(
    "S C H E D U L E",
    "schedule",
    "接著第 2 題是「時間表」，請說出英文發音並逐字拼出字母！"
  ),
  true
);
assert.equal(
  detectAnswerLeakInOutput(
    "這題的答案是 pencil case",
    "pencil case",
    "第一題是「鉛筆盒」，請說出它的英文發音並逐字拼出！"
  ),
  true
);
assert.equal(
  detectAnswerLeakInOutput(
    "你好，我們開始口說測驗吧！第一題是「蘋果」，請說出它的英文發音，並把每個英文字母逐一拼出來！",
    "apple",
    "你好，我們開始口說測驗吧！第一題是「蘋果」，請說出它的英文發音，並把每個英文字母逐一拼出來！"
  ),
  false
);
// Hint Level 3 ("S-C" + "E") must NOT false-trigger leak guard
assert.equal(
  detectAnswerLeakInOutput(
    "最後提示：前兩個字母是 S-C，最後一個字母是 E，加油完整拼出來！",
    "schedule",
    "最後提示：前兩個字母是 S-C，最後一個字母是 E，加油完整拼出來！"
  ),
  false
);
// Legitimate skip/max-attempts reveal where allowedSpeakText includes the word must NOT false-trigger
assert.equal(
  detectAnswerLeakInOutput(
    "好的，我們先跳過這題！剛才的答案是 apple（A-P-P-L-E）。接著第 2 題是「圖書館」。",
    "apple",
    "好的，我們先跳過這題！剛才的答案是 apple（A-P-P-L-E）。接著第 2 題是「圖書館」。"
  ),
  false
);
// Cognate cue in Spanish/French where cue equals target word must NOT false-trigger
assert.equal(
  detectAnswerLeakInOutput(
    'La primera palabra es "animal". ¿Cómo se pronuncia y se deletrea?',
    "animal",
    'La primera palabra es "animal". ¿Cómo se pronuncia y se deletrea?'
  ),
  false
);

console.log("ALL MODEL SELECTION, SPELLING GUARDRAIL, VOICE, 7-LANG TTS, DEFAULTS, CONFIG & API LED TESTS PASSED!");

// Test 16: Debug log redacts API keys & OAuth tokens, and resumeAudioContextSafely never hangs on WebKit-like suspended contexts
clearDebugLogs();
debugLog("TestScope", "Key leak test AIzaSySecretKey1234567890abcdef and Bearer tok_secret_12345", {
  token: "ya29.a0ARrdaM_secret_oauth_token",
});
const reportJson = formatDebugReportJson("iPad airplane repro");
assert.ok(!reportJson.includes("AIzaSySecretKey"), "Debug report must redact Gemini API keys");
assert.ok(!reportJson.includes("tok_secret_12345"), "Debug report must redact Bearer tokens");
assert.ok(!reportJson.includes("ya29.a0ARrdaM"), "Debug report must redact OAuth tokens");
assert.ok(reportJson.includes("[REDACTED_API_KEY]") && reportJson.includes("iPad airplane repro"));

const hangingCtx = {
  state: "suspended",
  resume: () => new Promise<void>(() => {}),
} as unknown as AudioContext;
const tStart = Date.now();
const resumedHanging = await resumeAudioContextSafely(hangingCtx, 60);
assert.equal(resumedHanging, false);
assert.ok(Date.now() - tStart < 1000, "resumeAudioContextSafely must resolve quickly on hanging resume()");

const runningCtx = {
  state: "running",
  resume: async () => {},
} as unknown as AudioContext;
assert.equal(await resumeAudioContextSafely(runningCtx, 60), true);

// Test 17: Speaking UI heard-feedback anti-spoiler guardrails (NEVER leaks target word before completion!)
const smSpoiler = new LiveWordStateMachine([{ word: "eraser", translation: "橡皮擦" }], "zh-Hant", 4);
const outPronounced = smSpoiler.submitStudentSpeech({ heardWord: "eraser", heardLetters: "" });
const fbPronounced = buildSafeHeardFeedback(outPronounced, "eraser");
assert.equal(fbPronounced.pronouncedDone, true);
assert.equal(fbPronounced.spelledDone, false);
assert.equal(fbPronounced.safeHeardWord, "", "Must NEVER leak target word 'eraser' after pronunciation!");
assert.equal(fbPronounced.safeHeardLetters, "");

const outPartial = smSpoiler.submitStudentSpeech({ heardWord: "eraser", heardLetters: "E-R-A" });
const fbPartial = buildSafeHeardFeedback(outPartial, "eraser");
assert.equal(fbPartial.pronouncedDone, true);
assert.equal(fbPartial.safeHeardWord, "", "Must NEVER leak 'eraser' alongside partial spelling!");
assert.equal(fbPartial.safeHeardLetters, "E-R-A");

const outWrongSpell = smSpoiler.submitStudentSpeech({ heardWord: "eraser", heardLetters: "E-R-A-S-A-R" });
const fbWrongSpell = buildSafeHeardFeedback(outWrongSpell, "eraser");
assert.equal(fbWrongSpell.safeHeardWord, "", "Must NEVER leak 'eraser' on wrong spelling!");
assert.equal(fbWrongSpell.safeHeardLetters, "E-R-A-S-A-R");

const smWrongWord = new LiveWordStateMachine([{ word: "eraser", translation: "橡皮擦" }], "zh-Hant", 4);
const outUnrelated = smWrongWord.submitStudentSpeech({ heardWord: "pencil", heardLetters: "" });
const fbUnrelated = buildSafeHeardFeedback(outUnrelated, "eraser");
assert.equal(fbUnrelated.safeHeardWord, "pencil");

// Near-miss typo on wrong_word must also be suppressed to prevent leaking spelling
const fbNearMiss = buildSafeHeardFeedback(
  { verdict: "wrong_word", advancedWord: false, heardWord: "erazer", heardLetters: "" },
  "eraser"
);
assert.equal(fbNearMiss.safeHeardWord, "");

// Spelling-first completed: spelledDone=true, never leaks full letters
const smSpellFirst = new LiveWordStateMachine([{ word: "eraser", translation: "橡皮擦" }], "zh-Hant", 4);
const outSpellFirst = smSpellFirst.submitStudentSpeech({ heardWord: "", heardLetters: "E-R-A-S-E-R" });
const fbSpellFirst = buildSafeHeardFeedback(outSpellFirst, "eraser");
assert.equal(fbSpellFirst.spelledDone, true);
assert.equal(fbSpellFirst.pronouncedDone, false);
assert.equal(fbSpellFirst.safeHeardLetters, "");

console.log("ALL DEBUG REDACTION, IPADOS AUDIO RESUME & ANTI-SPOILER SPEAKING FEEDBACK TESTS PASSED!");

// Test 18: Blind 26-letter normalizer, homophones, punctuation cleanup & Whisper hallucination filtering
// 18a. Isolated Whisper hallucinations on silence/short clips must normalize to empty
for (const hallucination of [
  "",
  "   ",
  "...",
  "Thank you.",
  "Thank you very much!",
  "Thank you for watching.",
  "Thanks for watching",
  "You.",
  "you",
  "Bye.",
  "Bye-bye.",
  "[BLANK_AUDIO]",
  "(music)",
  "Subtitles by Amara.org",
  "uh",
  "um...",
]) {
  assert.equal(isWhisperHallucination(hallucination), true, `Expected hallucination for: "${hallucination}"`);
  const norm = normalizeSpelledTranscript(hallucination);
  assert.equal(norm.heardWord, "", `Expected empty heardWord for hallucination "${hallucination}"`);
  assert.equal(norm.heardLetters, "", `Expected empty heardLetters for hallucination "${hallucination}"`);
}

// 18b. Trailing Whisper hallucination suffix is stripped without harming valid word/letters
assert.equal(cleanTranscriptNoise("Dog. D. O. G. Thank you."), "Dog. D. O. G.");
const normTrailing = normalizeSpelledTranscript("Dog. D. O. G. Thank you for watching.");
assert.equal(normTrailing.heardWord, "dog");
assert.equal(normTrailing.heardLetters, "D-O-G");

// 18c. All 26 spoken letter aliases (including double-u / double-o and context homophones like you/oh/see/are/why)
const all26Homophones = normalizeSpelledTranscript(
  "ay bee see dee ee ef gee aitch eye jay kay el em en oh pee cue ar es tee you vee double you ex why zed"
);
assert.equal(all26Homophones.heardWord, "");
assert.equal(
  all26Homophones.heardLetters,
  "A-B-C-D-E-F-G-H-I-J-K-L-M-N-O-P-Q-R-S-T-U-V-W-X-Y-Z"
);

const normDoubleO = normalizeSpelledTranscript("Book. B, double o, K.");
assert.equal(normDoubleO.heardWord, "book");
assert.equal(normDoubleO.heardLetters, "B-O-O-K");

// 18d. Real Groq Whisper & Azure STT formats preserve incomplete/misspelled sequences verbatim (ZERO auto-correction)
assert.deepEqual(normalizeSpelledTranscript("Dog."), {
  heardWord: "dog",
  heardLetters: "",
  rawTranscript: "Dog.",
});
assert.deepEqual(normalizeSpelledTranscript("Dog. D. O. G."), {
  heardWord: "dog",
  heardLetters: "D-O-G",
  rawTranscript: "Dog. D. O. G.",
});
assert.deepEqual(normalizeSpelledTranscript("Sun. S.U.N."), {
  heardWord: "sun",
  heardLetters: "S-U-N",
  rawTranscript: "Sun. S.U.N.",
});
assert.deepEqual(normalizeSpelledTranscript("Schedule. S. C. H. E."), {
  heardWord: "schedule",
  heardLetters: "S-C-H-E",
  rawTranscript: "Schedule. S. C. H. E.",
});
assert.deepEqual(normalizeSpelledTranscript("Schedule. S. C. H. D. U. L. E."), {
  heardWord: "schedule",
  heardLetters: "S-C-H-D-U-L-E",
  rawTranscript: "Schedule. S. C. H. D. U. L. E.",
});
assert.deepEqual(normalizeSpelledTranscript("Subject. S.U.B.S.U.B."), {
  heardWord: "subject",
  heardLetters: "S-U-B-S-U-B",
  rawTranscript: "Subject. S.U.B.S.U.B.",
});
assert.deepEqual(normalizeSpelledTranscript("subject S U B J E C T"), {
  heardWord: "subject",
  heardLetters: "S-U-B-J-E-C-T",
  rawTranscript: "subject S U B J E C T",
});
// Repeated full word ("Dog. Dog. Dog.") must NOT be misinterpreted as spelled letters!
const normRepeatedWord = normalizeSpelledTranscript("Dog. Dog. Dog.");
assert.equal(normRepeatedWord.heardLetters, "");

// 18e. Direct integration with LiveWordStateMachine: strict guardrails preserved end-to-end
const smNorm = new LiveWordStateMachine(
  [
    { word: "dog", translation: "狗" },
    { word: "schedule", translation: "時間表" },
    { word: "subject", translation: "科目" },
  ],
  "zh-Hant",
  4
);
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Dog.")).verdict, "need_spelling");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Dog. D. O. G.")).verdict, "passed_next_word");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Schedule. S. C. H. E.")).verdict, "partial_spelling");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("S. C. H. E.")).verdict, "repeated_partial_spelling");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Schedule. S. C. H. D. U. L. E.")).verdict, "wrong_spelling");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Schedule. S. C. H. E. D. U. L. E.")).verdict, "passed_next_word");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Subject. S.U.B.S.U.B.")).verdict, "wrong_spelling");
assert.equal(smNorm.submitStudentSpeech(normalizeSpelledTranscript("Subject. S. U. B. J. E. C. T.")).verdict, "passed_all_completed");
assert.equal(smNorm.isAllCompleted(), true);

console.log("ALL LETTER NORMALIZER & WHISPER HALLUCINATION GUARD TESTS PASSED!");

// Test 19: High-quality anti-aliased resampling, trailing silence trimming, safe peak normalization & WAV encoding
// 19a. 44-byte RIFF/WAVE header verification
const samplePcm = new Uint8Array(3200); // 100ms @ 16kHz 16-bit mono
const wavBytes = encodePcm16ToWavBytes(samplePcm, 16000);
assert.equal(wavBytes.byteLength, 44 + 3200);
const wavView = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
assert.equal(String.fromCharCode(...wavBytes.subarray(0, 4)), "RIFF");
assert.equal(String.fromCharCode(...wavBytes.subarray(8, 12)), "WAVE");
assert.equal(wavView.getUint16(20, true), 1); // PCM
assert.equal(wavView.getUint16(22, true), 1); // Mono
assert.equal(wavView.getUint32(24, true), 16000); // Sample rate
assert.equal(wavView.getUint16(34, true), 16); // Bits per sample
assert.equal(wavView.getUint32(40, true), 3200); // Data byte length

// 19b. Trailing silence trim removes excess silence while preserving tail padding
const sr16k = 16000;
const speechPlusSilence = new Float32Array(sr16k * 3); // 1s speech + 2s silence
for (let i = 0; i < sr16k; i++) {
  speechPlusSilence[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr16k);
}
const trimmed = trimTrailingSilence(speechPlusSilence, sr16k, { tailPadMs: 180 });
assert.ok(trimmed.length >= sr16k && trimmed.length <= sr16k * 1.35, `Unexpected trimmed length: ${trimmed.length}`);

// 19c. Safe peak normalization boosts quiet iPad speech up to maxGain=4.0 but NEVER amplifies pure room noise
const quietVoice = new Float32Array(1600).fill(0.08);
const normQuiet = safePeakNormalize(quietVoice, { targetPeak: 0.85, maxGain: 4.0, minSpeechPeak: 0.012 });
assert.equal(normQuiet.gainApplied, 4);
assert.ok(Math.abs(normQuiet.samples[0] - 0.32) < 0.005);

const pureRoomNoise = new Float32Array(1600).fill(0.004);
const normNoise = safePeakNormalize(pureRoomNoise, { targetPeak: 0.85, maxGain: 4.0, minSpeechPeak: 0.012 });
assert.equal(normNoise.gainApplied, 1);
assert.ok(Math.abs(normNoise.samples[0] - 0.004) < 1e-6);

// 19d. Anti-aliased 48kHz -> 16kHz downsampler preserves 440Hz speech and attenuates >8kHz aliasing tone (12kHz)
const sr48k = 48000;
const tone440 = new Float32Array(sr48k * 0.2);
const tone12k = new Float32Array(sr48k * 0.2);
for (let i = 0; i < tone440.length; i++) {
  tone440[i] = Math.sin((2 * Math.PI * 440 * i) / sr48k);
  tone12k[i] = Math.sin((2 * Math.PI * 12000 * i) / sr48k);
}
const down440 = resampleLinearLowPassFallback(tone440, sr48k, 16000);
const down12k = resampleLinearLowPassFallback(tone12k, sr48k, 16000);
assert.equal(down440.length, 3200);
const rmsOf = (arr: Float32Array) => {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
  return Math.sqrt(s / arr.length);
};
assert.ok(rmsOf(down440) > 0.6, `440Hz speech should survive resampling cleanly, got rms=${rmsOf(down440)}`);
assert.ok(rmsOf(down12k) < 0.1, `12kHz Nyquist-violating tone must be strongly attenuated, got rms=${rmsOf(down12k)}`);

// 19e. Full prepareSpeechTurnAudio pipeline produces valid 16kHz WAV within 11.5s cap
const preparedTurn = await prepareSpeechTurnAudio([tone440], sr48k);
assert.equal(preparedTurn.wavBytes.byteLength, 44 + preparedTurn.pcm16Bytes.byteLength);
assert.ok(preparedTurn.durationSec > 0.15 && preparedTurn.durationSec <= 0.35);

// Test 20: Speaking engine A/B switching, iPadOS `interrupted` recovery & spoiler-free pronunciation lights
assert.equal(normalizeAppConfig({}).speakingEngine, "gemini");
assert.equal(normalizeAppConfig({ speakingEngine: "cloud-proxy" }).speakingEngine, "cloud-proxy");
assert.equal(resolveEffectiveSpeakingEngine("gemini", ""), "gemini");
assert.equal(resolveEffectiveSpeakingEngine("cloud-proxy", ""), "cloud-proxy");
assert.equal(resolveEffectiveSpeakingEngine("gemini", "?speakingEngine=cloud-proxy"), "cloud-proxy");
assert.equal(resolveEffectiveSpeakingEngine("cloud-proxy", "?engine=gemini"), "gemini");

assert.equal(resolveStaticPromptAudioUrl("need_pronunciation", "ja"), "/audio/ja/need_pronunciation.mp3");
assert.equal(resolveStaticPromptAudioUrl("need_pronunciation", "zh-Hant"), "/audio/zh-Hant/need_pronunciation.mp3");
assert.equal(resolveStaticPromptAudioUrl("partial_spelling", "zh-Hant"), null);

// iPadOS WebKit `interrupted` state recovery
let interruptedState = "interrupted";
const interruptedCtx = {
  get state() {
    return interruptedState;
  },
  resume: async () => {
    interruptedState = "running";
  },
} as unknown as AudioContext;
assert.equal(await resumeAudioContextSafely(interruptedCtx, 100), true);

// Spoiler-free pronunciation traffic lights must NEVER expose target letters/syllables
const lights = buildSpoilerFreePronunciationLights({
  overallScore: 76,
  syllables: [
    { syllable: "skɛ", grapheme: "sche", accuracyScore: 92 },
    { syllable: "dʒuːl", grapheme: "dule", accuracyScore: 54 },
  ],
  phonemes: [],
});
assert.equal(lights.overallScore, 76);
assert.equal(lights.dots.length, 2);
assert.equal(lights.dots[0].level, "good");
assert.equal(lights.dots[1].level, "needs_work");
const serializedLights = JSON.stringify(lights);
assert.ok(!serializedLights.includes("sche") && !serializedLights.includes("dule"), "Pronunciation lights must NEVER leak spelling!");

console.log("ALL AUDIO RESAMPLING, WAV ENCODING, IPADOS INTERRUPTED RECOVERY & CLOUD SPEECH TESTS PASSED!");

// Test 21: Fair phonetic/homophone pronunciation matching, normalizer edge cases & acoustic rescue thresholds
// 21a. Homophones, articles, inflections & ESL phonetic tolerance (while preserving strict contrasts)
assert.equal(isPronunciationMatch("son", "sun"), true);
assert.equal(isPronunciationMatch("right", "write"), true);
assert.equal(isPronunciationMatch("a razor", "eraser"), true);
assert.equal(isPronunciationMatch("it's a schedule", "schedule"), true);
assert.equal(isPronunciationMatch("skedule", "schedule"), true);
assert.equal(isPronunciationMatch("apples", "apple"), true);
assert.equal(isPronunciationMatch("scissor", "scissors"), true);
assert.equal(isPronunciationMatch("roller", "ruler"), true);
// Unrelated words & short minimal pairs must still be rejected
assert.equal(isPronunciationMatch("pencil", "eraser"), false);
assert.equal(isPronunciationMatch("cat", "dog"), false);
assert.equal(isPronunciationMatch("light", "right"), false);
assert.equal(isPronunciationMatch("book", "back"), false);

// 21b. letterNormalizer edge cases: isolated words ("bee") & leading sentence ("It is a dog. D. O. G.")
assert.deepEqual(normalizeSpelledTranscript("bee."), {
  heardWord: "bee",
  heardLetters: "",
  rawTranscript: "bee.",
});
assert.deepEqual(normalizeSpelledTranscript("It is a dog. D. O. G."), {
  heardWord: "it is a dog",
  heardLetters: "D-O-G",
  rawTranscript: "It is a dog. D. O. G.",
});

// 21c. Acoustic pronunciation rescue thresholds (empirically calibrated against Azure PA)
assert.equal(isAcousticPronunciationPass({ overallScore: 93, accuracyScore: 88, completenessScore: 100 }), true);
assert.equal(isAcousticPronunciationPass({ overallScore: 62, accuracyScore: 64, completenessScore: 100 }), true);
assert.equal(isAcousticPronunciationPass({ overallScore: 0, accuracyScore: 0, completenessScore: 0 }), false);
assert.equal(isAcousticPronunciationPass({ overallScore: 3, accuracyScore: 14, completenessScore: 0 }), false);
assert.equal(isAcousticPronunciationPass({ overallScore: 45, accuracyScore: 48, completenessScore: 100 }), false);

console.log("ALL PHONETIC PRONUNCIATION TOLERANCE & ACOUSTIC RESCUE TESTS PASSED!");
