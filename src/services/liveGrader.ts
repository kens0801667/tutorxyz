export interface LiveWordInput {
  word: string;
  translation: string;
  partOfSpeech?: string;
  exampleSentence?: string;
  exampleTranslation?: string;
}

export interface HintSnapshot {
  level: number;
  maxLevel: number;
  maskedWord: string;
  partOfSpeech?: string;
  blankedExample?: string;
  exampleTranslation?: string;
}

export interface LiveWordResult {
  word: string;
  passed: boolean;
  score: number;
  feedback: string;
}

export type StudentSpeechIntent = "answer" | "repeat" | "hint" | "skip";

export interface StudentSpeechReport {
  heardWord?: string;
  heardLetters?: string;
  studentIntent?: StudentSpeechIntent;
}

export type BlindGraderVerdict =
  | "need_spelling"
  | "need_pronunciation"
  | "partial_spelling"
  | "repeated_partial_spelling"
  | "wrong_spelling"
  | "wrong_word"
  | "passed_next_word"
  | "passed_all_completed"
  | "failed_reveal_next_word"
  | "failed_reveal_all_completed"
  | "repeat"
  | "hint"
  | "skipped_next_word"
  | "skipped_all_completed"
  | "already_completed";

export interface BlindGraderOutcome {
  verdict: BlindGraderVerdict;
  advancedWord: boolean;
  recordedResult?: LiveWordResult;
  completedCount: number;
  totalCount: number;
  currentWord: { index: number; word: string; translation: string } | null;
  allCompleted: boolean;
  passedCount: number;
  averageScore: number;
  summary: string;
  speakText: string;
  heardWord?: string;
  heardLetters?: string;
  expectedCount?: number;
  hintInfo?: HintSnapshot;
  pronouncedDone?: boolean;
  spelledDone?: boolean;
}

export interface SafeHeardFeedback {
  pronouncedDone: boolean;
  spelledDone: boolean;
  safeHeardWord: string;
  safeHeardLetters: string;
}

const SPOKEN_LETTER_ALIASES: Record<string, string> = {
  ay: "a",
  bee: "b",
  see: "c",
  sea: "c",
  dee: "d",
  ee: "e",
  ef: "f",
  eff: "f",
  gee: "g",
  aitch: "h",
  ech: "h",
  eye: "i",
  jay: "j",
  kay: "k",
  el: "l",
  ell: "l",
  em: "m",
  en: "n",
  oh: "o",
  pee: "p",
  cue: "q",
  queue: "q",
  ar: "r",
  are: "r",
  es: "s",
  ess: "s",
  tee: "t",
  tea: "t",
  you: "u",
  vee: "v",
  ex: "x",
  why: "y",
  zee: "z",
  zed: "z",
};

// Tight acoustic confusable single-letter pairs (ONLY used when letter count is 100% exact & length >= 5)
const ACOUSTIC_CONFUSABLE_PAIRS = new Set<string>([
  "bp", "pb",
  "bv", "vb",
  "dt", "td",
  "mn", "nm",
  "fs", "sf",
  "cz", "zc",
  "gj", "jg",
]);

export function normalizeEnglishLetters(raw: string): string {
  return (raw || "").toLowerCase().replace(/[^a-z]/g, "");
}

function parseSpelledLettersInput(raw: string): string {
  const cleaned = (raw || "").trim();
  if (!cleaned) return "";
  const tokens = cleaned
    .toLowerCase()
    .replace(/double\s+(u|you)/g, "w")
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (tokens.length === 0) return "";

  return tokens
    .map((tok) => (tok.length === 1 ? tok : SPOKEN_LETTER_ALIASES[tok] || tok))
    .join("");
}

function isSubsequence(needle: string, haystack: string): boolean {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

function longestCommonSubsequenceLength(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev[n];
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function isExactOrAcousticLetterMatch(candidate: string, target: string): boolean {
  if (candidate === target) return true;
  if (candidate.length !== target.length || target.length < 5) return false;

  let diffCount = 0;
  let diffPair = "";
  for (let i = 0; i < target.length; i++) {
    if (candidate[i] !== target[i]) {
      diffCount += 1;
      diffPair = `${candidate[i]}${target[i]}`;
      if (diffCount > 1) return false;
    }
  }
  return diffCount === 1 && ACOUSTIC_CONFUSABLE_PAIRS.has(diffPair);
}

const FILLER_PREFIX_WORDS = new Set<string>([
  "a", "an", "the", "it", "its", "is", "this", "that", "my",
]);

/**
 * Common English homophone groups so blind ASR transcriptions of exact homophones
 * (e.g. "son" for "sun", "see" for "sea", "right" for "write") are fairly accepted as pronunciation.
 */
const HOMOPHONE_GROUPS: readonly (readonly string[])[] = [
  ["sun", "son"],
  ["sea", "see"],
  ["write", "right", "rite"],
  ["know", "no"],
  ["blue", "blew"],
  ["red", "read"],
  ["flower", "flour"],
  ["pair", "pear", "pare"],
  ["meat", "meet"],
  ["week", "weak"],
  ["two", "to", "too"],
  ["four", "for", "fore"],
  ["one", "won"],
  ["eight", "ate"],
  ["hour", "our"],
  ["wear", "where"],
  ["bear", "bare"],
  ["dear", "deer"],
  ["buy", "by", "bye"],
  ["hair", "hare"],
  ["mail", "male"],
  ["night", "knight"],
  ["peace", "piece"],
  ["plane", "plain"],
  ["sale", "sail"],
  ["tail", "tale"],
  ["here", "hear"],
  ["there", "their", "theyre"],
  ["wood", "would"],
  ["new", "knew"],
  ["road", "rode"],
  ["role", "roll"],
  ["rain", "reign", "rein"],
  ["wait", "weight"],
  ["way", "weigh"],
  ["eye", "i"],
  ["bee", "be"],
  ["tea", "tee"],
  ["pea", "pee"],
  ["ant", "aunt"],
  ["brake", "break"],
  ["cell", "sell"],
  ["cent", "sent", "scent"],
  ["die", "dye"],
  ["fair", "fare"],
  ["heal", "heel"],
  ["hole", "whole"],
  ["made", "maid"],
  ["main", "mane"],
  ["nose", "knows"],
  ["scene", "seen"],
  ["stair", "stare"],
  ["steal", "steel"],
  ["sweet", "suite"],
  ["waste", "waist"],
  ["board", "bored"],
  ["flu", "flew"],
  ["guessed", "guest"],
  ["high", "hi"],
  ["knot", "not"],
  ["loan", "lone"],
  ["none", "nun"],
  ["root", "route"],
  ["sew", "so", "sow"],
  ["some", "sum"],
  ["threw", "through"],
  ["toe", "tow"],
  ["weather", "whether"],
  ["witch", "which"],
];

const HOMOPHONE_INDEX: Map<string, Set<string>> = (() => {
  const map = new Map<string, Set<string>>();
  for (const group of HOMOPHONE_GROUPS) {
    const set = new Set(group);
    for (const w of group) {
      const existing = map.get(w);
      if (existing) {
        for (const item of group) existing.add(item);
      } else {
        map.set(w, new Set(set));
      }
    }
  }
  return map;
})();

/**
 * Lightweight English phonetic normalizer for pronunciation tolerance (NEVER used for spelling!).
 * Preserves distinct short-word vowel contrasts while normalizing silent letters & common digraphs.
 */
function toPhoneticKey(raw: string): string {
  let w = normalizeEnglishLetters(raw);
  if (!w) return "";
  w = w
    .replace(/^kn/, "n")
    .replace(/^wr/, "r")
    .replace(/^ps/, "s")
    .replace(/^wh/, "w")
    .replace(/tion|sion/g, "shn")
    .replace(/tch/g, "ch")
    .replace(/dge?/g, "j")
    .replace(/ph/g, "f")
    .replace(/gh/g, "")
    .replace(/ck/g, "k")
    .replace(/qu/g, "kw")
    .replace(/c([eiy])/g, "s$1")
    .replace(/c/g, "k")
    .replace(/z/g, "s")
    .replace(/x/g, "ks")
    .replace(/ee|ea/g, "i")
    .replace(/oo/g, "u")
    .replace(/ou|ow/g, "o")
    .replace(/(?:er|or|ar)$/g, "er")
    .replace(/([a-z])\1+/g, "$1");
  return w;
}

function isSimpleInflectionMatch(candidate: string, target: string): boolean {
  if (candidate === `${target}s` || candidate === `${target}es` || candidate === `${target}d` || candidate === `${target}ed`) {
    return true;
  }
  if (target.endsWith("s") && target.length >= 4 && candidate === target.slice(0, -1)) {
    return true;
  }
  return false;
}

export function isPronunciationMatch(heardWord: string, targetWord: string): boolean {
  const targetNorm = normalizeEnglishLetters(targetWord);
  if (!targetNorm) return false;

  const rawLower = (heardWord || "").trim().toLowerCase();
  if (!rawLower) return false;

  const heardNorm = normalizeEnglishLetters(rawLower);
  if (heardNorm === targetNorm) return true;

  // Check if the full target word appears inside a multi-token phrase (e.g., "schedule s c h e" or "a dog")
  const escapedTarget = targetWord
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  if (new RegExp(`\\b${escapedTarget}\\b`, "i").test(rawLower)) {
    return true;
  }

  // Extract content tokens (stripping leading articles/fillers like "a", "the", "it's")
  const rawTokens = rawLower.split(/[^a-z]+/).filter(Boolean);
  const contentTokens = rawTokens.filter((tok) => !FILLER_PREFIX_WORDS.has(tok));
  const candidateTokens = Array.from(
    new Set([
      ...(contentTokens.length > 0 ? [contentTokens.join("")] : []),
      ...contentTokens,
      ...rawTokens,
      heardNorm,
    ].filter(Boolean))
  );

  const homophones = HOMOPHONE_INDEX.get(targetNorm);
  const targetPhonetic = toPhoneticKey(targetNorm);

  for (const cand of candidateTokens) {
    if (cand === targetNorm) return true;

    // 1. Exact English homophones (e.g. "son" for "sun", "right" for "write")
    if (homophones && homophones.has(cand)) return true;

    // 2. Simple plural/past inflection (e.g. "apples" for "apple", "scissor" for "scissors")
    if (targetNorm.length >= 3 && isSimpleInflectionMatch(cand, targetNorm)) return true;

    // 3. Phonetic key equality (e.g. "skedule" for "schedule", "fantom" for "phantom")
    const candPhonetic = toPhoneticKey(cand);
    if (targetNorm.length >= 4 && candPhonetic === targetPhonetic) return true;

    // 4. Tight edit-distance tolerance for longer words (blind ASR accent variance)
    // On 5-letter words, require matching initial phonetic sound (or vowel onset) so minimal pairs
    // like light/right or house/mouse are not conflated.
    const sameInitialSound =
      candPhonetic[0] === targetPhonetic[0] ||
      (/[aeiou]/.test(cand[0] || "") && /[aeiou]/.test(targetNorm[0] || ""));
    if (
      targetNorm.length >= 5 &&
      cand.length >= targetNorm.length - 1 &&
      cand.length <= targetNorm.length + 1 &&
      (targetNorm.length >= 6 || sameInitialSound)
    ) {
      if (levenshteinDistance(cand, targetNorm) <= 1) return true;
    }
    if (
      targetPhonetic.length >= 5 &&
      candPhonetic.length >= targetPhonetic.length - 1 &&
      candPhonetic.length <= targetPhonetic.length + 1 &&
      (targetPhonetic.length >= 6 || sameInitialSound)
    ) {
      if (levenshteinDistance(candPhonetic, targetPhonetic) <= 1) return true;
    }
    if (
      targetPhonetic.length >= 7 &&
      candPhonetic.length >= targetPhonetic.length - 2 &&
      candPhonetic.length <= targetPhonetic.length + 2
    ) {
      if (levenshteinDistance(candPhonetic, targetPhonetic) <= 2) return true;
    }
  }

  return false;
}

export interface PartialSpellingAnalysis {
  spelled: string;
  matchedCount: number;
  expectedCount: number;
  missingCount: number;
}

export function extractSpelledLettersFromTranscript(
  transcript: string,
  targetWord: string
): string {
  const targetLetters = normalizeEnglishLetters(targetWord);
  if (targetLetters.length < 2 || !transcript.trim()) return "";

  const escapedTarget = targetWord
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const withoutFullWord = transcript.replace(new RegExp(`\\b${escapedTarget}\\b`, "gi"), " ");

  const tokens = withoutFullWord
    .toLowerCase()
    .replace(/double\s+(u|you)/g, "w")
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (tokens.length === 0) return "";

  const spelledChunks: string[] = [];
  for (const tok of tokens) {
    if (tok.length === 1) {
      spelledChunks.push(tok);
    } else if (SPOKEN_LETTER_ALIASES[tok]) {
      spelledChunks.push(SPOKEN_LETTER_ALIASES[tok]);
    } else if (tok.length < targetLetters.length && isSubsequence(tok, targetLetters)) {
      spelledChunks.push(tok);
    } else if (tok.length >= 2 && tok.length <= targetLetters.length + 2) {
      // Also capture merged gibberish/repeated spelling chunks like "subsub" so they are never silently dropped
      spelledChunks.push(tok);
    }
  }

  return spelledChunks.join("");
}

/**
 * Inspects ASR input transcription using LCS letter coverage to detect
 * missing letters (start, middle, end, or repeated partial prefix like "schesche").
 */
export function analyzeIncompleteSpellingInTranscript(
  transcript: string,
  targetWord: string
): PartialSpellingAnalysis | null {
  const targetLetters = normalizeEnglishLetters(targetWord);
  if (targetLetters.length < 3 || !transcript.trim()) return null;

  const spelled = extractSpelledLettersFromTranscript(transcript, targetWord);
  if (spelled.length < 2) return null;

  const matchedCount = longestCommonSubsequenceLength(spelled, targetLetters);
  const missingCount = targetLetters.length - matchedCount;
  if (missingCount <= 0) return null;

  // Reject if:
  // 1) 2+ letters of the target word were NEVER spelled in order (e.g. "sche", "schesche")
  // 2) Short word (3-4 letters) is missing even 1 letter (e.g. "dodo" missing "g")
  // 3) Strictly fewer letters than target word were spoken (catches BOTH end truncation "schedul" AND middle drop "schdule"!)
  const isClearGap = missingCount >= 2;
  const isShortWordMissing = targetLetters.length <= 4 && missingCount >= 1;
  const isStrictlyShorterMissingAny = missingCount >= 1 && spelled.length < targetLetters.length;

  if (isClearGap || isShortWordMissing || isStrictlyShorterMissingAny) {
    return {
      spelled,
      matchedCount,
      expectedCount: targetLetters.length,
      missingCount,
    };
  }
  return null;
}

export function detectUnambiguousPartialSpellingInTranscript(
  transcript: string,
  targetWord: string
): string | null {
  return analyzeIncompleteSpellingInTranscript(transcript, targetWord)?.spelled ?? null;
}

function formatLettersDash(word: string): string {
  return normalizeEnglishLetters(word).toUpperCase().split("").join("-");
}

/**
 * Safely masks the target word inside an example sentence so a hint NEVER leaks the answer.
 * Returns empty string if the example sentence cannot be cleanly masked.
 */
export function buildBlankedExampleSentence(exampleSentence: string, targetWord: string): string {
  const sentence = (exampleSentence || "").trim();
  const target = (targetWord || "").trim();
  if (!sentence || !target) return "";

  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  // Match exact word or common inflections (plural/past/ing) at word boundaries
  const pattern = new RegExp(`\\b${escaped}(?:s|es|ed|ing|d)?\\b`, "gi");
  if (!pattern.test(sentence)) return "";

  const masked = sentence.replace(pattern, "______");
  // Final safety guard: ensure normalized target does not still appear as a standalone word
  if (new RegExp(`\\b${escaped}\\b`, "i").test(masked)) return "";
  return masked;
}

/**
 * Detects if the Gemini Live voice model accidentally answered the exam question
 * (by speaking the secret English target word or spelling it out aloud) when the
 * deterministic `allowedSpeakText` did NOT intend to reveal that word.
 */
export function detectAnswerLeakInOutput(
  outputText: string,
  targetWord: string,
  allowedSpeakText: string
): boolean {
  const rawOutput = (outputText || "").trim();
  const target = (targetWord || "").trim();
  if (!rawOutput || !target) return false;

  const normalizedTarget = normalizeEnglishLetters(target);
  if (normalizedTarget.length < 2) return false;

  const escapedTarget = target
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const targetWordRegex = new RegExp(`(?:^|[^a-zA-Z])${escapedTarget}(?:$|[^a-zA-Z])`, "i");

  // If allowedSpeakText intentionally includes this target word (e.g. skip/reveal or cognate cue), do not flag.
  if (targetWordRegex.test(allowedSpeakText || "")) {
    return false;
  }

  // 1. Direct target word leak in output transcription
  if (targetWordRegex.test(rawOutput)) {
    return true;
  }

  // 2. Spelled-out full-word letter leak (e.g., "A-P-P-L-E" or "a p p l e")
  if (normalizedTarget.length >= 3) {
    const spelledRegex = new RegExp(
      `(?:^|[^a-zA-Z])${normalizedTarget.split("").join("[\\s\\-.,·、]+")}(?:$|[^a-zA-Z])`,
      "i"
    );
    if (spelledRegex.test(rawOutput) && !spelledRegex.test(allowedSpeakText || "")) {
      return true;
    }
  }

  return false;
}

/**
 * Builds progressive masked letter display for speaking hints without ever revealing the full word:
 * - Level 0: all underscores ("_ _ _ _ _ _ _")
 * - Level 1: first letter ("L _ _ _ _ _ _")
 * - Level 2: first + last letter for length >= 4 ("L _ _ _ _ _ Y")
 * - Level 3: first + second + last letter for length >= 5 ("L I _ _ _ _ Y"), or first + last for length 3-4
 */
export function buildProgressiveLetterMask(word: string, hintLevel: number): string {
  const chars = (word || "").trim().split("");
  const letterIndices: number[] = [];
  chars.forEach((ch, idx) => {
    if (/[a-zA-Z]/.test(ch)) letterIndices.push(idx);
  });
  const totalLetters = letterIndices.length;
  if (totalLetters === 0) return "";

  const revealed = new Set<number>();
  if (hintLevel >= 1 && totalLetters >= 2) {
    revealed.add(letterIndices[0]);
  }
  if (hintLevel >= 2 && totalLetters >= 4) {
    revealed.add(letterIndices[totalLetters - 1]);
  }
  if (hintLevel >= 3) {
    if (totalLetters >= 5) {
      revealed.add(letterIndices[1]);
      revealed.add(letterIndices[totalLetters - 1]);
    } else if (totalLetters >= 3) {
      revealed.add(letterIndices[totalLetters - 1]);
    }
  }

  return chars
    .map((ch, idx) => {
      if (ch === " ") return "  ";
      if (!/[a-zA-Z]/.test(ch)) return ch;
      return revealed.has(idx) ? ch.toUpperCase() : "_";
    })
    .join(" ");
}

type LangBucket = "zh-Hant" | "zh-Hans" | "ja" | "ko" | "es" | "fr" | "de";

function resolveLangBucket(lang: string): LangBucket {
  const code = (lang || "").toLowerCase();
  if (code.startsWith("ko")) return "ko";
  if (code.startsWith("ja")) return "ja";
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) return "zh-Hans";
  if (code.startsWith("es")) return "es";
  if (code.startsWith("fr")) return "fr";
  if (code.startsWith("de")) return "de";
  return "zh-Hant";
}

function buildOpeningPhrase(lang: LangBucket, cue: string): string {
  switch (lang) {
    case "zh-Hans":
      return `你好，我们开始口说测验吧！第一题是「${cue}」，请说出它的英文发音，并把每个英文字母逐一拼出来！`;
    case "ja":
      return `こんにちは！テストを始めましょう！1問目は「${cue}」です。英語で発音して、アルファベットを1文字ずつスペルしてください！`;
    case "ko":
      return `안녕하세요! 말하기 테스트를 시작할게요! 첫 번째 단어는 '${cue}'입니다. 영어로 발음하고 알파벳을 하나씩 끝까지 말해 주세요!`;
    case "es":
      return `¡Hola! Empecemos la prueba oral. La primera palabra es "${cue}". ¿Cómo se pronuncia y se deletrea letra por letra en inglés?`;
    case "fr":
      return `Bonjour ! Commençons le test oral. Le premier mot est « ${cue} ». Comment se prononce-t-il et s'épelle-t-il lettre par lettre en anglais ?`;
    case "de":
      return `Hallo! Starten wir den Sprachtest. Das erste Wort ist „${cue}“. Wie spricht man es auf Englisch aus und wie buchstabiert man es Buchstabe für Buchstabe?`;
    default:
      return `你好，我們開始口說測驗吧！第一題是「${cue}」，請說出它的英文發音，並把每個英文字母逐一拼出來！`;
  }
}

function buildAskNextPhrase(lang: LangBucket, index: number, cue: string): string {
  switch (lang) {
    case "zh-Hans":
      return `接下来第 ${index} 题是「${cue}」，请说出英文发音并逐字拼出字母！`;
    case "ja":
      return `では第${index}問、「${cue}」を英語で発音して、スペルを1文字ずつ言ってください！`;
    case "ko":
      return `다음 ${index}번 단어는 '${cue}'입니다. 영어로 발음하고 철자를 하나씩 말해 주세요!`;
    case "es":
      return `La palabra número ${index} es "${cue}". ¿Cómo se pronuncia y se deletrea letra por letra en inglés?`;
    case "fr":
      return `Le mot numéro ${index} est « ${cue} ». Comment se prononce-t-il et s'épelle-t-il lettre par lettre en anglais ?`;
    case "de":
      return `Wort Nummer ${index} ist „${cue}“. Wie spricht man es auf Englisch aus und wie buchstabiert man es Buchstabe für Buchstabe?`;
    default:
      return `接著第 ${index} 題是「${cue}」，請說出英文發音並逐字拼出字母！`;
  }
}

function buildSummaryPhrase(
  lang: LangBucket,
  passedCount: number,
  totalCount: number,
  averageScore: number
): string {
  const allPassed = passedCount === totalCount;
  switch (lang) {
    case "zh-Hans":
      return allPassed
        ? `太棒了！全部 ${totalCount} 个单词都答对了，平均 ${averageScore} 分，表现超级完美！`
        : `测验完成！你答对了 ${passedCount} / ${totalCount} 个单词，平均 ${averageScore} 分，继续加油！`;
    case "ja":
      return allPassed
        ? `素晴らしいです！全${totalCount}問すべて正解で、平均${averageScore}点でした！完璧です！`
        : `テスト終了です！${totalCount}問中${passedCount}問正解、平均${averageScore}点でした。よく頑張りました！`;
    case "ko":
      return allPassed
        ? `정말 훌륭해요! ${totalCount}개 단어를 모두 완벽하게 맞혔고 평균 ${averageScore}점입니다!`
        : `테스트가 끝났어요! ${totalCount}개 중 ${passedCount}개를 맞혀 평균 ${averageScore}점이에요. 아주 잘했어요!`;
    case "es":
      return allPassed
        ? `¡Excelente trabajo! Acertaste las ${totalCount} palabras con un promedio de ${averageScore} puntos.`
        : `¡Prueba completada! Acertaste ${passedCount} de ${totalCount} palabras con un promedio de ${averageScore} puntos. ¡Sigue practicando!`;
    case "fr":
      return allPassed
        ? `Bravo ! Tu as réussi les ${totalCount} mots avec une moyenne de ${averageScore} points !`
        : `Test terminé ! Tu as réussi ${passedCount} mots sur ${totalCount}, moyenne ${averageScore} points. Continue comme ça !`;
    case "de":
      return allPassed
        ? `Super gemacht! Du hast alle ${totalCount} Wörter richtig beantwortet, Durchschnitt ${averageScore} Punkte!`
        : `Test beendet! Du hast ${passedCount} von ${totalCount} Wörtern richtig, Durchschnitt ${averageScore} Punkte. Weiter so!`;
    default:
      return allPassed
        ? `太棒了！全部 ${totalCount} 個單字都答對了，平均 ${averageScore} 分，表現超級完美！`
        : `測驗完成！你答對了 ${passedCount} / ${totalCount} 個單字，平均 ${averageScore} 分，繼續加油！`;
  }
}

function buildLocalizedSpeakText(
  lang: LangBucket,
  params: {
    verdict: BlindGraderVerdict;
    cue?: string;
    word?: string;
    nextIndex?: number;
    nextCue?: string;
    heardCount?: number;
    expectedCount?: number;
    missingCount?: number;
    firstLetter?: string;
    secondLetter?: string;
    lastLetter?: string;
    partOfSpeech?: string;
    blankedExampleSpoken?: string;
    pronouncedCorrectly?: boolean;
    hintLevel?: number;
    passedCount?: number;
    totalCount?: number;
    averageScore?: number;
  }
): string {
  const {
    verdict,
    cue = "",
    word = "",
    nextIndex = 1,
    nextCue = "",
    heardCount = 0,
    expectedCount = 0,
    missingCount = 0,
    firstLetter = "",
    secondLetter = "",
    lastLetter = "",
    partOfSpeech = "",
    blankedExampleSpoken = "",
    pronouncedCorrectly = false,
    hintLevel = 1,
    passedCount = 0,
    totalCount = 0,
    averageScore = 0,
  } = params;
  const spelled = word ? formatLettersDash(word) : "";

  switch (verdict) {
    case "need_spelling":
      switch (lang) {
        case "zh-Hans":
          return `发音很标准！现在请把全部 ${expectedCount} 个英文字母逐一拼出来！`;
        case "ja":
          return `発音バッチリです！では、全部で${expectedCount}文字のスペルを1文字ずつ教えてください！`;
        case "ko":
          return `발음이 아주 좋아요! 이제 전체 ${expectedCount}개 알파벳을 하나씩 끝까지 말해 주세요!`;
        case "es":
          return `¡Muy buena pronunciación! Ahora deletrea las ${expectedCount} letras una por una, por favor.`;
        case "fr":
          return `Très bonne prononciation ! Maintenant, épelle les ${expectedCount} lettres une par une, s'il te plaît.`;
        case "de":
          return `Super Aussprache! Buchstabiere jetzt bitte alle ${expectedCount} Buchstaben der Reihe nach.`;
        default:
          return `發音很標準！現在請把全部 ${expectedCount} 個英文字母逐一拼出來！`;
      }

    case "need_pronunciation":
      switch (lang) {
        case "zh-Hans":
          return `字母全部拼对了！现在请完整念出这个英文单词的发音！`;
        case "ja":
          return `スペルは完璧です！では、その英単語を声に出して発音してみてください！`;
        case "ko":
          return `철자를 모두 정확하게 말했어요! 이제 영어 단어를 소리 내어 발음해 볼까요?`;
        case "es":
          return `¡Deletreaste todas las letras perfectamente! Ahora pronuncia la palabra completa en inglés.`;
        case "fr":
          return `Tu as épelé toutes les lettres parfaitement ! Maintenant, prononce le mot complet en anglais.`;
        case "de":
          return `Du hast alle Buchstaben perfekt buchstabiert! Sprich das englische Wort jetzt bitte laut aus.`;
        default:
          return `字母全部拼對了！現在請完整唸出這個英文單字的發音！`;
      }

    case "partial_spelling":
      switch (lang) {
        case "zh-Hans":
          return `不错喔，你已经拼出前面 ${heardCount} 个字母了，还少了 ${missingCount} 个字母！请从头把全部 ${expectedCount} 个字母完整拼一次！`;
        case "ja":
          return `いい調子です！最初の${heardCount}文字は合っていますが、あと${missingCount}文字足りません。最初から全部で${expectedCount}文字を続けてスペルしてみてください！`;
        case "ko":
          return `잘했어요! 앞의 ${heardCount}글자는 맞았지만 ${missingCount}글자가 더 필요해요. 처음부터 전체 ${expectedCount}글자를 끝까지 다시 말해 볼까요?`;
        case "es":
          return `¡Vas muy bien! Deletreaste las primeras ${heardCount} letras, pero faltan ${missingCount}. ¡Deletrea las ${expectedCount} letras completas desde el principio!`;
        case "fr":
          return `Bien joué ! Tu as donné les ${heardCount} premières lettres, il en manque ${missingCount}. Épelle toutes les ${expectedCount} lettres depuis le début !`;
        case "de":
          return `Gut gemacht! Die ersten ${heardCount} Buchstaben stimmen, es fehlen noch ${missingCount}. Buchstabiere bitte alle ${expectedCount} Buchstaben von Anfang an!`;
        default:
          return `不錯喔，你已經拼出前面 ${heardCount} 個字母了，還少了 ${missingCount} 個字母！請從頭把全部 ${expectedCount} 個字母完整拼一次！`;
      }

    case "repeated_partial_spelling":
      switch (lang) {
        case "zh-Hans":
          return `你刚刚还是只拼了前面一样的 ${heardCount} 个字母喔！这个单词一共有 ${expectedCount} 个字母，请从头把全部 ${expectedCount} 个字母完整拼出来！`;
        case "ja":
          return `今、前の${heardCount}文字をもう一度繰り返しましたね！この単語は全部で${expectedCount}文字です。最初から最後まで全部スペルしてみてください！`;
        case "ko":
          return `방금 앞의 ${heardCount}글자만 다시 반복해서 말했어요! 이 단어는 총 ${expectedCount}글자이니 처음부터 끝까지 모두 말해 주세요!`;
        case "es":
          return `Volviste a repetir solo las primeras ${heardCount} letras. Esta palabra tiene ${expectedCount} letras: ¡deletrea todas las ${expectedCount} letras desde el inicio!`;
        case "fr":
          return `Tu as encore répété seulement les ${heardCount} premières lettres. Ce mot a ${expectedCount} lettres : épelle-le en entier depuis le début !`;
        case "de":
          return `Du hast wieder nur die ersten ${heardCount} Buchstaben wiederholt. Dieses Wort hat ${expectedCount} Buchstaben — buchstabiere es bitte vollständig von Anfang an!`;
        default:
          return `你剛剛還是只拼了前面一樣的 ${heardCount} 個字母喔！這個單字一共有 ${expectedCount} 個字母，請從頭把全部 ${expectedCount} 個字母完整拼出來！`;
      }

    case "wrong_spelling":
      switch (lang) {
        case "zh-Hans":
          return `差一点点！这个单词一共有 ${expectedCount} 个字母，刚才的拼写有漏字或拼错，请再仔细从头拼一次！`;
        case "ja":
          return `惜しいです！この単語は全部で${expectedCount}文字です。抜けている文字や間違いがあるようなので、最初からもう一度ゆっくりスペルしてみてください！`;
        case "ko":
          return `아쉬워요! 이 단어는 총 ${expectedCount}글자예요. 빠지거나 틀린 알파벳이 있으니 처음부터 다시 차근차근 말해 볼까요?`;
        case "es":
          return `¡Casi! Esta palabra tiene exactamente ${expectedCount} letras y faltó o cambió alguna letra. Intenta deletrearla completa de nuevo.`;
        case "fr":
          return `Presque ! Ce mot compte exactement ${expectedCount} lettres et une lettre manque ou est incorrecte. Essaie de l'épeler en entier à nouveau.`;
        case "de":
          return `Fast! Dieses Wort hat genau ${expectedCount} Buchstaben und ein Buchstabe fehlt oder stimmt nicht. Bitte buchstabiere es noch einmal vollständig.`;
        default:
          return `差一點點！這個單字一共有 ${expectedCount} 個字母，剛才的拼寫有漏字或拼錯，請再仔細從頭拼一次！`;
      }

    case "wrong_word":
      switch (lang) {
        case "zh-Hans":
          return `好像不太对喔！这一题是「${cue}」，一共有 ${expectedCount} 个字母，请再想想看英文怎么念、怎么拼！`;
        case "ja":
          return `ちょっと違うようです！「${cue}」は全部で${expectedCount}文字の英単語です。もう一度考えて発音とスペルを答えてみてください！`;
        case "ko":
          return `조금 다른 것 같아요! 이번 단어는 '${cue}'이고 총 ${expectedCount}글자예요. 다시 한번 생각해서 발음과 철자를 말해 볼까요?`;
        case "es":
          return `No es esa palabra. La pista es "${cue}" y tiene ${expectedCount} letras. ¡Inténtalo de nuevo!`;
        case "fr":
          return `Ce n'est pas tout à fait ça. L'indice est « ${cue} » et le mot a ${expectedCount} lettres. Essaie encore !`;
        case "de":
          return `Das stimmt noch nicht ganz. Gesucht ist „${cue}“ mit ${expectedCount} Buchstaben. Versuch es noch einmal!`;
        default:
          return `好像不太對喔！這一題是「${cue}」，一共有 ${expectedCount} 個字母，請再想想看英文怎麼唸、怎麼拼！`;
      }

    case "passed_next_word": {
      const nextAsk = buildAskNextPhrase(lang, nextIndex, nextCue);
      switch (lang) {
        case "zh-Hans":
          return `太棒了！发音和拼写都完全正确！${nextAsk}`;
        case "ja":
          return `完璧です！発音もスペルもバッチリです！${nextAsk}`;
        case "ko":
          return `완벽해요! 발음과 철자 모두 정확합니다! ${nextAsk}`;
        case "es":
          return `¡Perfecto! Pronunciación y deletreo correctos. ${nextAsk}`;
        case "fr":
          return `Parfait ! La prononciation et l'orthographe sont impeccables ! ${nextAsk}`;
        case "de":
          return `Perfekt! Aussprache und Schreibweise sind genau richtig! ${nextAsk}`;
        default:
          return `太棒了！發音跟拼字都完全正確！${nextAsk}`;
      }
    }

    case "passed_all_completed":
      return buildSummaryPhrase(lang, passedCount, totalCount, averageScore);

    case "failed_reveal_next_word": {
      const nextAsk = buildAskNextPhrase(lang, nextIndex, nextCue);
      switch (lang) {
        case "zh-Hans":
          return `没关系，这题的正确答案是 ${word}，拼法是 ${spelled}，下次一定没问题！${nextAsk}`;
        case "ja":
          return `大丈夫ですよ！正解は ${word}、スペルは ${spelled} です。次も頑張りましょう！${nextAsk}`;
        case "ko":
          return `괜찮아요! 정답은 ${word}, 철자는 ${spelled}예요. 다음 문제로 넘어가 볼까요? ${nextAsk}`;
        case "es":
          return `¡No pasa nada! La respuesta correcta es ${word}, se deletrea ${spelled}. ${nextAsk}`;
        case "fr":
          return `Ce n'est pas grave ! La bonne réponse est ${word}, épelé ${spelled}. ${nextAsk}`;
        case "de":
          return `Kein Problem! Die richtige Antwort ist ${word}, buchstabiert ${spelled}. ${nextAsk}`;
        default:
          return `沒關係，這題的正確答案是 ${word}，拼法是 ${spelled}，下次一定沒問題！${nextAsk}`;
      }
    }

    case "failed_reveal_all_completed": {
      const summaryText = buildSummaryPhrase(lang, passedCount, totalCount, averageScore);
      switch (lang) {
        case "zh-Hans":
          return `这题的正确答案是 ${word}，拼法是 ${spelled}。${summaryText}`;
        case "ja":
          return `正解は ${word}、スペルは ${spelled} でした。${summaryText}`;
        case "ko":
          return `정답은 ${word}, 철자는 ${spelled}였어요. ${summaryText}`;
        case "es":
          return `La respuesta era ${word}, deletreado ${spelled}. ${summaryText}`;
        case "fr":
          return `La réponse était ${word}, épelé ${spelled}. ${summaryText}`;
        case "de":
          return `Die Antwort war ${word}, buchstabiert ${spelled}. ${summaryText}`;
        default:
          return `這題的正確答案是 ${word}，拼法是 ${spelled}。${summaryText}`;
      }
    }

    case "skipped_next_word": {
      const nextAsk = buildAskNextPhrase(lang, nextIndex, nextCue);
      switch (lang) {
        case "zh-Hans":
          return `好的，我们先跳过这题！刚才的答案是 ${word}（${spelled}）。${nextAsk}`;
        case "ja":
          return `わかりました、スキップしますね！正解は ${word}（${spelled}）でした。${nextAsk}`;
        case "ko":
          return `네, 이 단어는 건너뛸게요! 정답은 ${word}(${spelled})였어요. ${nextAsk}`;
        case "es":
          return `De acuerdo, saltamos esta palabra. Era ${word} (${spelled}). ${nextAsk}`;
        case "fr":
          return `D'accord, on passe ce mot. La réponse était ${word} (${spelled}). ${nextAsk}`;
        case "de":
          return `Alles klar, wir überspringen dieses Wort. Es war ${word} (${spelled}). ${nextAsk}`;
        default:
          return `好的，我們先跳過這題！剛才的答案是 ${word}（${spelled}）。${nextAsk}`;
      }
    }

    case "skipped_all_completed": {
      const summaryText = buildSummaryPhrase(lang, passedCount, totalCount, averageScore);
      switch (lang) {
        case "zh-Hans":
          return `好的，已跳过最后一题，答案是 ${word}（${spelled}）。${summaryText}`;
        case "ja":
          return `最後の問題をスキップしました。正解は ${word}（${spelled}）でした。${summaryText}`;
        case "ko":
          return `마지막 문제를 건너뛰었어요. 정답은 ${word}(${spelled})였어요. ${summaryText}`;
        case "es":
          return `Saltamos la última palabra, era ${word} (${spelled}). ${summaryText}`;
        case "fr":
          return `Dernier mot passé, la réponse était ${word} (${spelled}). ${summaryText}`;
        case "de":
          return `Letztes Wort übersprungen, es war ${word} (${spelled}). ${summaryText}`;
        default:
          return `好的，已跳過最後一題，答案是 ${word}（${spelled}）。${summaryText}`;
      }
    }

    case "hint": {
      const level = Math.max(1, Math.min(3, hintLevel));
      const hasLast = Boolean(lastLetter) && expectedCount >= 4;
      const hasSecond = Boolean(secondLetter) && expectedCount >= 5;
      const posNote = partOfSpeech ? partOfSpeech.trim() : "";

      if (level === 1) {
        switch (lang) {
          case "zh-Hans":
            return pronouncedCorrectly
              ? `拼写提示：第一个字母是 ${firstLetter}，一共 ${expectedCount} 个字母，试着拼拼看！`
              : `小提示：「${cue}」${posNote ? `（词性 ${posNote}）` : ""}的第一个字母是 ${firstLetter} 喔！`;
          case "ja":
            return pronouncedCorrectly
              ? `スペルのヒントです！最初の文字は ${firstLetter} で、全部で${expectedCount}文字ですよ！`
              : `ヒントです！「${cue}」${posNote ? `（${posNote}）` : ""}の最初のアルファベットは ${firstLetter} です！`;
          case "ko":
            return pronouncedCorrectly
              ? `철자 힌트예요! 첫 글자는 ${firstLetter}이고 총 ${expectedCount}글자예요!`
              : `힌트예요! '${cue}'${posNote ? ` (${posNote})` : ""}의 첫 알파벳은 ${firstLetter}로 시작해요!`;
          case "es":
            return pronouncedCorrectly
              ? `Pista de deletreo: empieza con ${firstLetter} y tiene ${expectedCount} letras.`
              : `Pista: "${cue}"${posNote ? ` (${posNote})` : ""} empieza con la letra ${firstLetter}.`;
          case "fr":
            return pronouncedCorrectly
              ? `Indice d'orthographe : cela commence par ${firstLetter} et compte ${expectedCount} lettres.`
              : `Indice : « ${cue} »${posNote ? ` (${posNote})` : ""} commence par la lettre ${firstLetter}.`;
          case "de":
            return pronouncedCorrectly
              ? `Buchstabier-Hinweis: Es beginnt mit ${firstLetter} und hat ${expectedCount} Buchstaben.`
              : `Hinweis: „${cue}“${posNote ? ` (${posNote})` : ""} beginnt mit dem Buchstaben ${firstLetter}.`;
          default:
            return pronouncedCorrectly
              ? `拼字提示：第一個字母是 ${firstLetter}，一共 ${expectedCount} 個字母，試著拼拼看！`
              : `小提示：「${cue}」${posNote ? `（詞性 ${posNote}）` : ""}的第一個字母是 ${firstLetter} 喔！`;
        }
      }

      if (level === 2) {
        const exampleTail = blankedExampleSpoken ? ` ${blankedExampleSpoken}` : "";
        switch (lang) {
          case "zh-Hans":
            return hasLast
              ? `第二个提示：开头是 ${firstLetter}，结尾是 ${lastLetter}！${blankedExampleSpoken ? `听听例句：${blankedExampleSpoken}` : "再想想看怎么念、怎么拼！"}`
              : `第二个提示：开头是 ${firstLetter}！${blankedExampleSpoken ? `听听例句：${blankedExampleSpoken}` : "再想想看怎么拼！"}`;
          case "ja":
            return hasLast
              ? `2つ目のヒントです！最初は ${firstLetter}、最後は ${lastLetter} です！${blankedExampleSpoken ? `例文：${blankedExampleSpoken}` : "思い出してみましょう！"}`
              : `2つ目のヒントです！最初は ${firstLetter} です！${blankedExampleSpoken ? `例文：${blankedExampleSpoken}` : "もう一度考えてみましょう！"}`;
          case "ko":
            return hasLast
              ? `두 번째 힌트예요! 첫 글자는 ${firstLetter}, 마지막 글자는 ${lastLetter}예요!${blankedExampleSpoken ? ` 예문: ${blankedExampleSpoken}` : ""}`
              : `두 번째 힌트예요! 첫 글자는 ${firstLetter}예요!${blankedExampleSpoken ? ` 예문: ${blankedExampleSpoken}` : ""}`;
          case "es":
            return hasLast
              ? `Segunda pista: empieza con ${firstLetter} y termina con ${lastLetter}.${exampleTail}`
              : `Segunda pista: empieza con ${firstLetter}.${exampleTail}`;
          case "fr":
            return hasLast
              ? `Deuxième indice : commence par ${firstLetter} et se termine par ${lastLetter}.${exampleTail}`
              : `Deuxième indice : commence par ${firstLetter}.${exampleTail}`;
          case "de":
            return hasLast
              ? `Zweiter Hinweis: beginnt mit ${firstLetter} und endet mit ${lastLetter}.${exampleTail}`
              : `Zweiter Hinweis: beginnt mit ${firstLetter}.${exampleTail}`;
          default:
            return hasLast
              ? `第二個提示：開頭是 ${firstLetter}，結尾是 ${lastLetter}！${blankedExampleSpoken ? `聽聽看例句：${blankedExampleSpoken}` : "再想想看怎麼唸、怎麼拼！"}`
              : `第二個提示：開頭是 ${firstLetter}！${blankedExampleSpoken ? `聽聽看例句：${blankedExampleSpoken}` : "再想想看怎麼拼！"}`;
        }
      }

      // Level 3: deepest progressive spelling anchor without revealing the full word
      switch (lang) {
        case "zh-Hans":
          return hasSecond
            ? `最后提示：前两个字母是 ${firstLetter}-${secondLetter}，最后一个字母是 ${lastLetter}，加油完整拼出来！`
            : `最后提示：开头是 ${firstLetter}，结尾是 ${lastLetter}，中间只差一点点，加油拼出来！`;
        case "ja":
          return hasSecond
            ? `最後のヒントです！最初の2文字は ${firstLetter}-${secondLetter}、最後の文字は ${lastLetter} です。頑張ってスペルしてみましょう！`
            : `最後のヒントです！最初は ${firstLetter}、最後は ${lastLetter} です。あと少しです！`;
        case "ko":
          return hasSecond
            ? `마지막 힌트예요! 앞 두 글자는 ${firstLetter}-${secondLetter}, 마지막 글자는 ${lastLetter}예요. 끝까지 도전해 볼까요?`
            : `마지막 힌트예요! 첫 글자는 ${firstLetter}, 마지막 글자는 ${lastLetter}예요. 조금만 더 힘내요!`;
        case "es":
          return hasSecond
            ? `Última pista: las dos primeras letras son ${firstLetter}-${secondLetter} y termina con ${lastLetter}. ¡Tú puedes!`
            : `Última pista: empieza con ${firstLetter} y termina con ${lastLetter}. ¡Inténtalo!`;
        case "fr":
          return hasSecond
            ? `Dernier indice : les deux premières lettres sont ${firstLetter}-${secondLetter} et la dernière est ${lastLetter}. Tu peux y arriver !`
            : `Dernier indice : commence par ${firstLetter} et finit par ${lastLetter}. Essaie encore !`;
        case "de":
          return hasSecond
            ? `Letzter Hinweis: die ersten beiden Buchstaben sind ${firstLetter}-${secondLetter} und der letzte ist ${lastLetter}. Du schaffst das!`
            : `Letzter Hinweis: beginnt mit ${firstLetter} und endet mit ${lastLetter}. Versuch es nochmal!`;
        default:
          return hasSecond
            ? `最後提示：前兩個字母是 ${firstLetter}-${secondLetter}，最後一個字母是 ${lastLetter}，加油完整拼出來！`
            : `最後提示：開頭是 ${firstLetter}，結尾是 ${lastLetter}，中間只差一點點，加油拼出來！`;
      }
    }

    case "repeat":
      return buildAskNextPhrase(lang, nextIndex, cue);

    case "already_completed":
      return buildSummaryPhrase(lang, passedCount, totalCount, averageScore);
  }
}

/**
 * Deterministic Frontend Grading Engine for Blind-Live Speaking Tests.
 * The Gemini Live model NEVER sees the secret English target words; it only transcribes
 * what the student actually pronounced & spelled and speaks back the exact `speakText`
 * generated by this engine.
 */
export class LiveWordStateMachine {
  private readonly words: LiveWordInput[];
  private readonly langBucket: LangBucket;
  private readonly maxFailedAttempts: number;
  private currentIndex = 0;
  private readonly completedMap = new Map<string, LiveWordResult>();

  // Per-word sticky state
  private pronouncedCorrectly = false;
  private spelledCorrectly = false;
  private confirmedPrefix = "";
  private failedAttempts = 0;
  private hintLevel = 0;
  private currentWordTranscript = "";
  private currentTurnTranscript = "";

  constructor(words: LiveWordInput[], lang = "zh-Hant", maxFailedAttempts = 4) {
    this.words = [...words];
    this.langBucket = resolveLangBucket(lang);
    this.maxFailedAttempts = Math.max(2, maxFailedAttempts);
  }

  appendInputTranscript(chunk: string): void {
    if (!chunk) return;
    this.currentWordTranscript = `${this.currentWordTranscript} ${chunk}`.trim();
    this.currentTurnTranscript = `${this.currentTurnTranscript} ${chunk}`.trim();
  }

  private resetWordState(): void {
    this.pronouncedCorrectly = false;
    this.spelledCorrectly = false;
    this.confirmedPrefix = "";
    this.failedAttempts = 0;
    this.hintLevel = 0;
    this.currentWordTranscript = "";
    this.currentTurnTranscript = "";
  }

  private advanceIndex(): void {
    this.currentIndex += 1;
    this.resetWordState();
  }

  getTotalCount(): number {
    return this.words.length;
  }

  getCompletedCount(): number {
    return this.completedMap.size;
  }

  isAllCompleted(): boolean {
    return this.currentIndex >= this.words.length;
  }

  getCurrentWord(): { index: number; word: string; translation: string } | null {
    if (this.currentIndex >= this.words.length) return null;
    const w = this.words[this.currentIndex];
    return { index: this.currentIndex + 1, word: w.word, translation: w.translation };
  }

  getRemainingWords(): LiveWordInput[] {
    return this.words.slice(this.currentIndex);
  }

  getSummaryStats(): { passedCount: number; averageScore: number; summary: string } {
    const allResults = Array.from(this.completedMap.values());
    const passedCount = allResults.filter((r) => r.passed).length;
    const averageScore =
      allResults.length > 0
        ? Math.round(allResults.reduce((acc, r) => acc + r.score, 0) / allResults.length)
        : 0;
    const summary = allResults
      .map((r) => `${r.word}:${r.passed ? "passed" : "needs_practice"}(${r.score})`)
      .join(", ");
    return { passedCount, averageScore, summary };
  }

  getOpeningSpeakText(): string {
    const first = this.getCurrentWord();
    if (!first) return this.getRepeatSpeakText();
    return buildOpeningPhrase(this.langBucket, first.translation);
  }

  getRepeatSpeakText(): string {
    const active = this.getCurrentWord();
    if (!active) {
      const stats = this.getSummaryStats();
      return buildLocalizedSpeakText(this.langBucket, {
        verdict: "already_completed",
        ...stats,
        totalCount: this.words.length,
      });
    }
    return buildLocalizedSpeakText(this.langBucket, {
      verdict: "repeat",
      cue: active.translation,
      nextIndex: active.index,
    });
  }

  getHintInfo(): { speakText: string; hint: HintSnapshot | null } {
    const active = this.getCurrentWord();
    if (!active) {
      const stats = this.getSummaryStats();
      return {
        speakText: buildLocalizedSpeakText(this.langBucket, {
          verdict: "already_completed",
          ...stats,
          totalCount: this.words.length,
        }),
        hint: null,
      };
    }

    const fullWordObj = this.words[this.currentIndex];
    const targetLetters = normalizeEnglishLetters(active.word);
    const nextLevel = Math.min(3, this.hintLevel + 1);
    this.hintLevel = nextLevel;

    const blankedExample = fullWordObj?.exampleSentence
      ? buildBlankedExampleSentence(fullWordObj.exampleSentence, active.word)
      : "";
    const blankedExampleSpoken = blankedExample ? blankedExample.replace(/_{2,}/g, "blank") : "";

    const speakText = buildLocalizedSpeakText(this.langBucket, {
      verdict: "hint",
      cue: active.translation,
      expectedCount: targetLetters.length,
      firstLetter: targetLetters[0]?.toUpperCase() || "",
      secondLetter: targetLetters[1]?.toUpperCase() || "",
      lastLetter: targetLetters[targetLetters.length - 1]?.toUpperCase() || "",
      partOfSpeech: fullWordObj?.partOfSpeech,
      blankedExampleSpoken: nextLevel >= 2 ? blankedExampleSpoken : "",
      pronouncedCorrectly: this.pronouncedCorrectly,
      hintLevel: nextLevel,
    });

    const hint: HintSnapshot = {
      level: nextLevel,
      maxLevel: 3,
      maskedWord: buildProgressiveLetterMask(active.word, nextLevel),
      partOfSpeech: fullWordObj?.partOfSpeech || undefined,
      blankedExample: nextLevel >= 2 && blankedExample ? blankedExample : undefined,
      exampleTranslation:
        nextLevel >= 2 && blankedExample && fullWordObj?.exampleTranslation
          ? fullWordObj.exampleTranslation
          : undefined,
    };

    return { speakText, hint };
  }

  getHintSpeakText(): string {
    return this.getHintInfo().speakText;
  }

  private finalizeCurrentWord(
    passed: boolean,
    score: number,
    feedback: string,
    mode: "passed" | "failed" | "skipped",
    heardInfo?: { heardWord?: string; heardLetters?: string; expectedCount?: number }
  ): BlindGraderOutcome {
    const active = this.getCurrentWord()!;
    const result: LiveWordResult = {
      word: active.word,
      passed,
      score,
      feedback,
    };
    this.completedMap.set(active.word.toLowerCase(), result);
    this.advanceIndex();

    const next = this.getCurrentWord();
    const stats = this.getSummaryStats();
    const allCompleted = this.isAllCompleted();

    let verdict: BlindGraderVerdict;
    if (mode === "passed") {
      verdict = allCompleted ? "passed_all_completed" : "passed_next_word";
    } else if (mode === "skipped") {
      verdict = allCompleted ? "skipped_all_completed" : "skipped_next_word";
    } else {
      verdict = allCompleted ? "failed_reveal_all_completed" : "failed_reveal_next_word";
    }

    const speakText = buildLocalizedSpeakText(this.langBucket, {
      verdict,
      word: active.word,
      nextIndex: next?.index,
      nextCue: next?.translation,
      totalCount: this.words.length,
      ...stats,
    });

    return {
      verdict,
      advancedWord: true,
      recordedResult: result,
      completedCount: this.completedMap.size,
      totalCount: this.words.length,
      currentWord: next,
      allCompleted,
      ...stats,
      speakText,
      heardWord: heardInfo?.heardWord,
      heardLetters: heardInfo?.heardLetters,
      expectedCount: heardInfo?.expectedCount,
    };
  }

  /**
   * Main deterministic grader invoked whenever the Blind Live model reports what the student said.
   */
  submitStudentSpeech(report: StudentSpeechReport): BlindGraderOutcome {
    const active = this.getCurrentWord();
    if (!active) {
      const stats = this.getSummaryStats();
      return {
        verdict: "already_completed",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: null,
        allCompleted: true,
        ...stats,
        speakText: buildLocalizedSpeakText(this.langBucket, {
          verdict: "already_completed",
          totalCount: this.words.length,
          ...stats,
        }),
      };
    }

    const intent = report.studentIntent || "answer";
    const turnTranscriptSnapshot = this.currentTurnTranscript;
    this.currentTurnTranscript = "";

    if (intent === "repeat") {
      const stats = this.getSummaryStats();
      return {
        verdict: "repeat",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: active,
        allCompleted: false,
        pronouncedDone: this.pronouncedCorrectly,
        spelledDone: this.spelledCorrectly,
        ...stats,
        speakText: this.getRepeatSpeakText(),
      };
    }
    if (intent === "hint") {
      const stats = this.getSummaryStats();
      const { speakText, hint } = this.getHintInfo();
      return {
        verdict: "hint",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: active,
        allCompleted: false,
        pronouncedDone: this.pronouncedCorrectly,
        spelledDone: this.spelledCorrectly,
        ...stats,
        speakText,
        hintInfo: hint || undefined,
      };
    }
    if (intent === "skip") {
      return this.finalizeCurrentWord(false, 50, "Skipped", "skipped");
    }

    const targetLetters = normalizeEnglishLetters(active.word);
    const rawHeardWord = String(report.heardWord || "").trim();
    let heardLetters = parseSpelledLettersInput(String(report.heardLetters || ""));

    // Ignore empty ghost tool calls without burning a failed attempt
    if (!rawHeardWord && !heardLetters) {
      const stats = this.getSummaryStats();
      if (this.pronouncedCorrectly) {
        return {
          verdict: "need_spelling",
          advancedWord: false,
          completedCount: this.completedMap.size,
          totalCount: this.words.length,
          currentWord: active,
          allCompleted: false,
          pronouncedDone: this.pronouncedCorrectly,
          spelledDone: this.spelledCorrectly,
          ...stats,
          speakText: buildLocalizedSpeakText(this.langBucket, {
            verdict: "need_spelling",
            expectedCount: targetLetters.length,
          }),
        };
      }
      return {
        verdict: "repeat",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: active,
        allCompleted: false,
        pronouncedDone: this.pronouncedCorrectly,
        spelledDone: this.spelledCorrectly,
        ...stats,
        speakText: this.getRepeatSpeakText(),
      };
    }

    // If the model put both spoken word and spelled letters into heardWord (e.g. "dog d o g"), rescue the letters
    if (!heardLetters && rawHeardWord) {
      const escapedTarget = active.word
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+");
      const stripped = rawHeardWord.replace(new RegExp(`\\b${escapedTarget}\\b`, "gi"), " ").trim();
      if (stripped && stripped !== rawHeardWord) {
        heardLetters = parseSpelledLettersInput(stripped);
      }
    }

    // 1. Evaluate pronunciation (sticky across turns for the current word)
    if (!this.pronouncedCorrectly && isPronunciationMatch(rawHeardWord, active.word)) {
      this.pronouncedCorrectly = true;
    }

    // 2. Evaluate spelling (STRICT full-word complete spelling in a single turn — zero tolerance for missing/extra letters!)
    let spellingVerdict: "none" | "complete" | "partial" | "repeated_partial" | "wrong" = "none";
    if (heardLetters.length > 0) {
      const isFullMatch = isExactOrAcousticLetterMatch(heardLetters, targetLetters);

      // Secondary belt-and-suspenders check against THIS TURN's ASR transcript!
      // Prevents model hallucination if it filled in missing letters that were never spoken in this turn.
      let turnTranscriptViolation: PartialSpellingAnalysis | null = null;
      if (isFullMatch && turnTranscriptSnapshot.trim()) {
        const turnSpelled = extractSpelledLettersFromTranscript(turnTranscriptSnapshot, active.word);
        if (turnSpelled.length >= 2 && !isExactOrAcousticLetterMatch(turnSpelled, targetLetters)) {
          turnTranscriptViolation = analyzeIncompleteSpellingInTranscript(
            turnTranscriptSnapshot,
            active.word
          );
        }
      }

      if (isFullMatch && !turnTranscriptViolation) {
        this.spelledCorrectly = true;
        this.confirmedPrefix = targetLetters;
        spellingVerdict = "complete";
      } else if (turnTranscriptViolation) {
        // Per-turn ASR transcript proved the student only spelled part of the word (or dropped a letter)
        const transcriptSpelled = turnTranscriptViolation.spelled;
        if (
          this.confirmedPrefix.length > 0 &&
          (transcriptSpelled === this.confirmedPrefix ||
            this.confirmedPrefix.startsWith(transcriptSpelled) ||
            transcriptSpelled === `${this.confirmedPrefix}${this.confirmedPrefix}`)
        ) {
          spellingVerdict = "repeated_partial";
        } else if (targetLetters.startsWith(transcriptSpelled) && transcriptSpelled.length < targetLetters.length) {
          if (transcriptSpelled.length > this.confirmedPrefix.length) {
            this.confirmedPrefix = transcriptSpelled;
          }
          spellingVerdict = "partial";
        } else {
          spellingVerdict = "wrong";
        }
      } else if (
        this.confirmedPrefix.length > 0 &&
        (heardLetters === this.confirmedPrefix || this.confirmedPrefix.startsWith(heardLetters))
      ) {
        // Student repeated the same leading letters (e.g. "s-c-h-e" again after "s-c-h-e")
        spellingVerdict = "repeated_partial";
      } else if (targetLetters.startsWith(heardLetters) && heardLetters.length < targetLetters.length) {
        // Valid partial prefix (e.g. "s-c-h-e" for "schedule") -> prompt to spell all letters from start!
        if (heardLetters.length > this.confirmedPrefix.length) {
          this.confirmedPrefix = heardLetters;
        }
        spellingVerdict = "partial";
      } else {
        // Wrong letters, middle missing letter ("schdule"), suffix-only fragment ("dule"), extra letters, or out-of-order
        spellingVerdict = "wrong";
      }
    }

    const formattedHeardLetters = heardLetters ? heardLetters.toUpperCase().split("").join("-") : "";
    const heardInfo = {
      heardWord: rawHeardWord,
      heardLetters: formattedHeardLetters,
      expectedCount: targetLetters.length,
    };

    // 3. Determine deterministic outcome!
    if (this.pronouncedCorrectly && this.spelledCorrectly) {
      const score = this.failedAttempts === 0 ? 100 : this.failedAttempts === 1 ? 90 : 85;
      return this.finalizeCurrentWord(true, score, "Great job!", "passed", heardInfo);
    }

    // Student pronounced right, hasn't attempted spelling yet -> prompt for spelling (not a failure!)
    if (this.pronouncedCorrectly && spellingVerdict === "none") {
      const stats = this.getSummaryStats();
      return {
        verdict: "need_spelling",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: active,
        allCompleted: false,
        pronouncedDone: this.pronouncedCorrectly,
        spelledDone: this.spelledCorrectly,
        ...stats,
        ...heardInfo,
        speakText: buildLocalizedSpeakText(this.langBucket, {
          verdict: "need_spelling",
          expectedCount: targetLetters.length,
        }),
      };
    }

    // Student spelled all letters right, hasn't pronounced word yet -> prompt for pronunciation (not a failure!)
    if (this.spelledCorrectly && !this.pronouncedCorrectly) {
      const stats = this.getSummaryStats();
      return {
        verdict: "need_pronunciation",
        advancedWord: false,
        completedCount: this.completedMap.size,
        totalCount: this.words.length,
        currentWord: active,
        allCompleted: false,
        pronouncedDone: this.pronouncedCorrectly,
        spelledDone: this.spelledCorrectly,
        ...stats,
        ...heardInfo,
        speakText: buildLocalizedSpeakText(this.langBucket, {
          verdict: "need_pronunciation",
        }),
      };
    }

    // Otherwise this turn was an incomplete / wrong attempt -> increment failedAttempts
    this.failedAttempts += 1;

    if (this.failedAttempts >= this.maxFailedAttempts) {
      return this.finalizeCurrentWord(false, 50, "Keep practicing spelling!", "failed", heardInfo);
    }

    const stats = this.getSummaryStats();
    let verdict: BlindGraderVerdict;
    if (spellingVerdict === "repeated_partial") {
      verdict = "repeated_partial_spelling";
    } else if (spellingVerdict === "partial") {
      verdict = "partial_spelling";
    } else if (spellingVerdict === "wrong") {
      verdict = "wrong_spelling";
    } else {
      verdict = "wrong_word";
    }

    const heardCount = this.confirmedPrefix.length || heardLetters.length;
    const missingCount = Math.max(1, targetLetters.length - heardCount);

    return {
      verdict,
      advancedWord: false,
      completedCount: this.completedMap.size,
      totalCount: this.words.length,
      currentWord: active,
      allCompleted: false,
      pronouncedDone: this.pronouncedCorrectly,
      spelledDone: this.spelledCorrectly,
      ...stats,
      ...heardInfo,
      speakText: buildLocalizedSpeakText(this.langBucket, {
        verdict,
        cue: active.translation,
        heardCount,
        expectedCount: targetLetters.length,
        missingCount,
      }),
    };
  }

  skipCurrentWord(feedback = "Skipped"): BlindGraderOutcome | null {
    if (this.isAllCompleted()) return null;
    return this.finalizeCurrentWord(false, 50, feedback, "skipped");
  }
}

/**
 * Produces spoiler-free UI feedback for the speaking prompt card:
 * - NEVER reveals the target word (or any near-spelling of it) before the word is completed.
 * - Surfaces `pronouncedDone` / `spelledDone` checkpoint booleans instead of printing the recognized target word.
 * - Only displays `safeHeardWord` when the student pronounced an unrelated wrong word.
 * - Only displays `safeHeardLetters` on partial/wrong spelling retries (and never if equal to the full target).
 */
export function buildSafeHeardFeedback(
  outcome: Pick<
    BlindGraderOutcome,
    "verdict" | "advancedWord" | "heardWord" | "heardLetters" | "pronouncedDone" | "spelledDone"
  >,
  targetWord: string
): SafeHeardFeedback {
  const pronouncedDone = Boolean(
    outcome.pronouncedDone || outcome.verdict === "need_spelling"
  );
  const spelledDone = Boolean(
    outcome.spelledDone || outcome.verdict === "need_pronunciation"
  );

  if (outcome.advancedWord) {
    return { pronouncedDone: false, spelledDone: false, safeHeardWord: "", safeHeardLetters: "" };
  }

  const targetNorm = normalizeEnglishLetters(targetWord);

  let safeHeardWord = "";
  const rawWord = (outcome.heardWord || "").trim();
  if (outcome.verdict === "wrong_word" && rawWord && targetNorm) {
    const heardNorm = normalizeEnglishLetters(rawWord);
    const looksLikeTarget =
      !heardNorm ||
      isPronunciationMatch(rawWord, targetWord) ||
      heardNorm === targetNorm ||
      (targetNorm.length >= 3 && (heardNorm.includes(targetNorm) || targetNorm.includes(heardNorm))) ||
      (targetNorm.length >= 4 && levenshteinDistance(heardNorm, targetNorm) <= 2);
    if (!looksLikeTarget) {
      safeHeardWord = rawWord;
    }
  }

  let safeHeardLetters = "";
  const rawLetters = (outcome.heardLetters || "").trim();
  if (
    rawLetters &&
    (outcome.verdict === "partial_spelling" ||
      outcome.verdict === "repeated_partial_spelling" ||
      outcome.verdict === "wrong_spelling")
  ) {
    const lettersNorm = normalizeEnglishLetters(rawLetters);
    if (lettersNorm && lettersNorm !== targetNorm) {
      safeHeardLetters = rawLetters;
    }
  }

  return {
    pronouncedDone,
    spelledDone,
    safeHeardWord,
    safeHeardLetters,
  };
}
