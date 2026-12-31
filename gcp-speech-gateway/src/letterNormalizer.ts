/**
 * Blind 26-letter spelling parser & homophone normalizer for English speaking tests.
 *
 * Design principles:
 * - 100% blind to the target vocabulary word (NEVER auto-corrects or fills in missing letters).
 * - Preserves incomplete, repeated, or misspelled sequences verbatim (e.g. "S-C-H-E", "S-C-H-D-U-L-E", "S-U-B-S-U-B").
 * - Filters common Whisper short-audio / silence hallucinations (e.g. isolated "Thank you.", "You.", "[BLANK_AUDIO]")
 *   while preserving valid phonetic letter aliases ("you" -> U, "oh" -> O, "see" -> C) inside spelling sequences.
 */

export interface NormalizedSpellingResult {
  heardWord: string;
  heardLetters: string;
  rawTranscript: string;
}

/**
 * Maps spoken English letter names and common ASR homophones to a single lowercase letter a-z.
 * Note: Context-sensitive words (like "you", "are", "see", "be", "eye", "why", "tea", "pea", "oh", "ex")
 * are ONLY mapped when part of a spelling sequence (not as an isolated utterance or non-spelling phrase).
 */
export const LETTER_HOMOPHONE_MAP: Record<string, string> = {
  // A
  a: 'a',
  ay: 'a',
  aye: 'a',
  eh: 'a',
  // B
  b: 'b',
  be: 'b',
  bee: 'b',
  bea: 'b',
  // C
  c: 'c',
  see: 'c',
  sea: 'c',
  cee: 'c',
  si: 'c',
  // D
  d: 'd',
  dee: 'd',
  de: 'd',
  // E
  e: 'e',
  ee: 'e',
  // F
  f: 'f',
  ef: 'f',
  eff: 'f',
  // G
  g: 'g',
  gee: 'g',
  ji: 'g',
  // H
  h: 'h',
  aitch: 'h',
  haitch: 'h',
  ech: 'h',
  age: 'h',
  // I
  i: 'i',
  eye: 'i',
  // J
  j: 'j',
  jay: 'j',
  jae: 'j',
  // K
  k: 'k',
  kay: 'k',
  ok: 'k', // rarely emitted unless spelled; handled carefully below
  // L
  l: 'l',
  el: 'l',
  ell: 'l',
  elle: 'l',
  // M
  m: 'm',
  em: 'm',
  // N
  n: 'n',
  en: 'n',
  // O
  o: 'o',
  oh: 'o',
  owe: 'o',
  // P
  p: 'p',
  pee: 'p',
  pea: 'p',
  pi: 'p',
  // Q
  q: 'q',
  cue: 'q',
  queue: 'q',
  kyu: 'q',
  kew: 'q',
  // R
  r: 'r',
  ar: 'r',
  are: 'r',
  arr: 'r',
  // S
  s: 's',
  es: 's',
  ess: 's',
  // T
  t: 't',
  tee: 't',
  tea: 't',
  ti: 't',
  // U
  u: 'u',
  you: 'u',
  yu: 'u',
  yoo: 'u',
  ewe: 'u',
  // V
  v: 'v',
  vee: 'v',
  vi: 'v',
  // W (multi-word "double u" / "double you" handled before single-token lookup)
  w: 'w',
  doubleu: 'w',
  doubleyou: 'w',
  // X
  x: 'x',
  ex: 'x',
  eks: 'x',
  // Y
  y: 'y',
  why: 'y',
  wie: 'y',
  wye: 'y',
  // Z
  z: 'z',
  zee: 'z',
  zed: 'z',
};

/**
 * Unambiguous phonetic letter spellings (words that are almost never ordinary exam vocabulary answers
 * on their own and clearly represent a spoken alphabet letter).
 */
const UNAMBIGUOUS_LETTER_ALIASES = new Set<string>([
  'ay', 'aye', 'eh',
  'bee', 'cee', 'dee', 'ee', 'ef', 'eff', 'gee',
  'aitch', 'haitch', 'ech',
  'jay', 'kay', 'el', 'ell', 'em', 'en',
  'pee', 'cue', 'queue', 'kyu', 'kew',
  'ar', 'arr', 'es', 'ess', 'tee',
  'yu', 'yoo', 'vee', 'doubleu', 'doubleyou',
  'eks', 'wye', 'zee', 'zed',
]);

/**
 * Common Whisper hallucinations emitted on silence, breath noise, or ultra-short clips.
 * Checked against the entire normalized utterance (punctuation stripped, lowercased).
 */
const WHISPER_ISOLATED_HALLUCINATIONS = new Set<string>([
  'thank you',
  'thank you very much',
  'thank you for watching',
  'thank you for listening',
  'thanks',
  'thanks for watching',
  'thanks for listening',
  'you',
  'bye',
  'bye bye',
  'goodbye',
  'see you',
  'see you next time',
  'please subscribe',
  'like and subscribe',
  'subtitles by',
  'amara org',
  'mbc',
  'music',
  'applause',
  'silence',
  'blank audio',
  'inaudible',
  'uh',
  'um',
  'hmm',
  'hm',
  'oh',
  'ah',
  'okay',
  'ok',
  'yeah',
  'yes',
  'no',
  'so',
  'the',
]);

/**
 * Trailing hallucination phrases Whisper sometimes appends after real speech when tail silence exists.
 */
const TRAILING_HALLUCINATION_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  {
    regex: /([.!?\n])\s*(?:thank\s+you(?:\s+(?:very\s+much|for\s+watching|for\s+listening))?|thanks(?:\s+for\s+(?:watching|listening))?|please\s+subscribe|like\s+and\s+subscribe|see\s+you(?:\s+next\s+time)?|bye(?:\s*-?\s*bye)?|subtitles?\s+by\b.*)[.!?\s]*$/i,
    replacement: '$1',
  },
  {
    regex: /\s*(?:\[[^\]]*\]|\([^)]*\))\s*$/g,
    replacement: '',
  },
];

/**
 * Common short English filler/noise words that shouldn't be treated as standalone spoken vocabulary
 * if they only appear as punctuation noise, while real vocabulary words like "dog", "sun", "eye", "sea" remain valid.
 */
const NON_LETTER_MAP_EXCLUSIONS_FOR_STANDALONE = new Set<string>(['ok']);

function stripBracketedNoise(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[♪♫★☆•·…]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanPlainLower(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns true if the entire transcript is a known Whisper silence/short-audio hallucination
 * or contains no English alphabetic content.
 */
export function isWhisperHallucination(rawTranscript: string): boolean {
  const stripped = stripBracketedNoise(rawTranscript || '');
  if (!stripped) return true;

  const plain = cleanPlainLower(stripped);
  if (!plain) return true;

  if (WHISPER_ISOLATED_HALLUCINATIONS.has(plain)) {
    return true;
  }

  // Subtitles / caption attribution artifacts
  if (/^(?:subtitles?|captions?|transcribed)\s+by\b/i.test(plain)) {
    return true;
  }
  if (/\bamara\.?org\b/i.test(stripped)) {
    return true;
  }

  return false;
}

/**
 * Cleans punctuation noise, bracketed tags ([BLANK_AUDIO], (music)), and trailing Whisper
 * hallucination suffixes without altering any genuine spoken words or spelled letters.
 */
export function cleanTranscriptNoise(rawTranscript: string): string {
  let cleaned = stripBracketedNoise(rawTranscript || '');
  if (!cleaned) return '';

  // Remove repeated punctuation noise like "...", "??", ",,"
  cleaned = cleaned.replace(/[.]{2,}/g, '. ').replace(/[,;!?]+/g, '$& ');

  // Strip trailing hallucination phrases only if meaningful content remains before them
  for (const { regex, replacement } of TRAILING_HALLUCINATION_PATTERNS) {
    const candidate = cleaned.replace(regex, replacement).trim();
    if (candidate && cleanPlainLower(candidate).length > 0) {
      cleaned = candidate;
    }
  }

  return cleaned.replace(/\s+/g, ' ').trim();
}

interface ParsedToken {
  raw: string;
  lower: string;
  isAllCaps: boolean;
  isPunctSeparatedSingle: boolean;
  /** Mapped letter(s) if interpreted inside a spelling sequence, or null if not a letter token */
  asLetters: string | null;
  /** True if token is unambiguously a single letter (e.g. "S", "s.", "aitch") rather than a real word */
  isStrongLetter: boolean;
}

function isLikelyAcronymOrMergedSpelling(raw: string, lower: string): boolean {
  // All-caps 2+ letter chunks like "SCHE", "SUBSUB", "DOG" (when preceded by word), "SC", "HE"
  if (/^[A-Z]{2,}$/.test(raw)) return true;
  // Vowel-less consonant clusters (len 2-8) like "sch", "schd", "bcd"
  if (lower.length >= 2 && lower.length <= 8 && !/[aeiouy]/.test(lower)) return true;
  return false;
}

/**
 * Expands "double u" / "double you" -> "w" and "double <letter>" -> "<l> <l>" (e.g. "double o" -> "o o")
 * inside a normalized token stream.
 */
function preprocessDoubleLetters(text: string): string {
  // First normalize "double-u", "double u", "double you", "double-you" -> " w "
  let out = text.replace(/\bdouble[\s-]+(?:u|you)\b/gi, ' w ');

  // Handle "double <letter or alias>" e.g. "double o" -> "o o", "double e" -> "e e"
  out = out.replace(/\bdouble[\s-]+([a-z]{1,6})\b/gi, (match, nextTok: string) => {
    const low = nextTok.toLowerCase();
    if (NON_LETTER_MAP_EXCLUSIONS_FOR_STANDALONE.has(low)) return match;
    const mapped = LETTER_HOMOPHONE_MAP[low];
    if (mapped && (low.length === 1 || UNAMBIGUOUS_LETTER_ALIASES.has(low) || low === 'oh' || low === 'ee')) {
      return ` ${mapped} ${mapped} `;
    }
    return match;
  });

  // Normalize hyphenated single-letter chains like "D-O-G" or "S-C-H-E" into spaced single letters
  out = out.replace(/\b(?:[a-zA-Z]-){1,}[a-zA-Z]\b/g, (match) => match.split('-').join(' '));

  // Normalize dot-joined single letters like "D.O.G." or "S.C.H.E." into spaced single letters
  out = out.replace(/\b(?:[a-zA-Z]\.){2,}/g, (match) =>
    match
      .split('.')
      .filter(Boolean)
      .join(' ')
  );

  return out;
}

function tokenizeForSpelling(text: string): ParsedToken[] {
  const expanded = preprocessDoubleLetters(text);
  // Keep raw words split on whitespace & punctuation
  const rawParts = expanded.split(/[\s,.;:!?/\\|()[\]{}"'“”‘’—–-]+/).filter(Boolean);
  const tokens: ParsedToken[] = [];

  for (const raw of rawParts) {
    const lettersOnly = raw.replace(/[^a-zA-Z]/g, '');
    if (!lettersOnly) continue;
    const lower = lettersOnly.toLowerCase();
    const isAllCaps = lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase();
    const isSingle = lower.length === 1;

    let asLetters: string | null = null;
    let isStrongLetter = false;

    if (isSingle) {
      asLetters = lower;
      isStrongLetter = true;
    } else if (UNAMBIGUOUS_LETTER_ALIASES.has(lower)) {
      asLetters = LETTER_HOMOPHONE_MAP[lower];
      isStrongLetter = true;
    } else if (
      LETTER_HOMOPHONE_MAP[lower] &&
      !NON_LETTER_MAP_EXCLUSIONS_FOR_STANDALONE.has(lower)
    ) {
      // Ambiguous homophone ("you", "see", "sea", "are", "eye", "why", "bee", "be", "tea", "pea", "oh", "ex", "age", "age"...)
      // Treat as letter ONLY when inside a spelling sequence!
      asLetters = LETTER_HOMOPHONE_MAP[lower];
      isStrongLetter = false;
    } else if (isLikelyAcronymOrMergedSpelling(lettersOnly, lower)) {
      asLetters = lower;
      isStrongLetter = isAllCaps;
    }

    tokens.push({
      raw: lettersOnly,
      lower,
      isAllCaps,
      isPunctSeparatedSingle: isSingle,
      asLetters,
      isStrongLetter,
    });
  }

  return tokens;
}

/**
 * Determines the index where the letter-by-letter spelling tail begins, if any.
 * Returns -1 if the utterance appears to be spoken word(s) only (no spelling sequence).
 */
function findSpellingStartIndex(tokens: ParsedToken[]): number {
  const n = tokens.length;
  if (n === 0) return -1;

  // Special case: single token -> only ALL-CAPS acronyms (>= 2 chars) or isolated single letter count as spelling;
  // ordinary words like "bee", "jay", "cue", "queue", "tee" when spoken alone are vocabulary words!
  if (n === 1) {
    if (tokens[0].isAllCaps || tokens[0].lower.length === 1) return 0;
    return -1;
  }

  // Find the earliest index `start` where the suffix tokens[start..n-1] forms a valid spelling run:
  // Requirements for a valid spelling tail:
  // 1) At least 2 total letters in the tail.
  // 2) Must contain at least 2 strong letter tokens OR (>= 1 strong letter token and >= 2 letter-mappable tokens)
  //    OR an ALL-CAPS / merged non-word spelling chunk following a leading word.
  // 3) Every token in the tail must be either letter-mappable (asLetters !== null) OR a merged chunk after strong letters.
  for (let start = 0; start < n; start++) {
    const tail = tokens.slice(start);
    if (tail.length === 0) continue;

    let strongCount = 0;
    let mappableCount = 0;
    let totalLetters = 0;
    let hasNonSpellingWord = false;

    for (let j = 0; j < tail.length; j++) {
      const tok = tail[j];
      if (tok.asLetters !== null) {
        mappableCount += 1;
        totalLetters += tok.asLetters.length;
        if (tok.isStrongLetter) strongCount += 1;
      } else if (
        start > 0 &&
        strongCount >= 2 &&
        tok.lower.length <= 6 &&
        // Never swallow an English word that precedes a separate spelling run (e.g. "It is a dog. D. O. G.")
        !tail.slice(j + 1).some((later) => later.isStrongLetter)
      ) {
        // After >=2 strong letters already started (e.g. "S C H dule"), ASR may merge trailing letters
        totalLetters += tok.lower.length;
      } else {
        hasNonSpellingWord = true;
        break;
      }
    }

    if (hasNonSpellingWord) continue;

    // Avoid misclassifying a 2-word phrase like "see you" or "be happy" or "ice tea" as spelling
    // when there are ZERO single-letter/unambiguous-alias tokens!
    const hasEnoughEvidence =
      strongCount >= 2 ||
      (strongCount >= 1 && mappableCount >= 2 && totalLetters >= 2) ||
      (start > 0 && tail.length === 1 && tail[0].isAllCaps && tail[0].lower.length >= 2) ||
      (start > 0 && tail.every((t) => t.isAllCaps) && totalLetters >= 2);

    if (hasEnoughEvidence && totalLetters >= 2) {
      // Guard: if start === 0 and token[0] is NOT a strong letter (e.g. "sea c e a" where "sea" is the target word),
      // keep token[0] as heardWord if the remaining tail[1..] ALSO forms a valid spelling run!
      if (start === 0 && !tokens[0].isStrongLetter && n >= 3) {
        const restStrong = tokens.slice(1).filter((t) => t.isStrongLetter).length;
        if (restStrong >= 2) {
          return 1;
        }
      }
      return start;
    }
  }

  // Fallback check: Leading word followed by repeated/merged lowercase spelling chunks after a sentence boundary?
  // E.g. "Subject. Sub. Sub." or "Schedule. Sche." — check if the raw text has a clear split and second part
  // consists of short non-English/repeated fragments or starts with same prefix as token[0]
  return -1;
}

/**
 * Normalizes a raw ASR transcript into `{ heardWord, heardLetters, rawTranscript }`
 * ready to be passed directly to `LiveWordStateMachine.submitStudentSpeech()`.
 *
 * - `heardWord`: lowercase spoken English word/phrase (e.g. `"schedule"`, `"pencil case"`, or `""`)
 * - `heardLetters`: uppercase dash-separated spelled letters (e.g. `"S-C-H-E-D-U-L-E"`, `"S-U-B-S-U-B"`, or `""`)
 * - `rawTranscript`: original unmodified ASR string for auditing/debugging
 */
export function normalizeSpelledTranscript(rawTranscript: string): NormalizedSpellingResult {
  const raw = String(rawTranscript || '');

  if (isWhisperHallucination(raw)) {
    return {
      heardWord: '',
      heardLetters: '',
      rawTranscript: raw,
    };
  }

  const cleaned = cleanTranscriptNoise(raw);
  if (!cleaned || isWhisperHallucination(cleaned)) {
    return {
      heardWord: '',
      heardLetters: '',
      rawTranscript: raw,
    };
  }

  const tokens = tokenizeForSpelling(cleaned);
  if (tokens.length === 0) {
    return {
      heardWord: '',
      heardLetters: '',
      rawTranscript: raw,
    };
  }

  const spellingStart = findSpellingStartIndex(tokens);

  if (spellingStart === -1) {
    // Secondary check: what if ASR merged a spelled attempt after a spoken word into short fragments
    // like "Schedule. Sche." or "Subject. Sub. Sub." or "Schedule. Schdule."?
    // Detect sentence-like punctuation split: "<word>. <fragment>" where fragment !== word
    const sentences = cleaned
      .split(/[.!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (sentences.length >= 2) {
      const firstWordTokens = cleanPlainLower(sentences[0]).split(/\s+/).filter(Boolean);
      const restText = sentences.slice(1).join(' ');
      const restTokens = tokenizeForSpelling(restText);
      const restLetters = restTokens.map((t) => t.asLetters ?? t.lower).join('');

      // Check if restTokens look like merged spelling fragments (e.g. repeated chunks "sub sub",
      // or a prefix/near-substring of the first word like "sche" / "schdule")
      const firstWordNorm = firstWordTokens.join('');
      const isRepeatedFragment =
        restTokens.length >= 2 &&
        restTokens.every((t) => t.lower.length <= 4 && t.lower !== firstWordNorm) &&
        new Set(restTokens.map((t) => t.lower)).size < restTokens.length;
      const isPrefixOrShortenedFragment =
        firstWordNorm.length >= 4 &&
        restLetters.length >= 2 &&
        restLetters !== firstWordNorm &&
        (firstWordNorm.startsWith(restLetters) ||
          (restLetters.length >= firstWordNorm.length - 2 &&
            restLetters.length <= firstWordNorm.length + 1 &&
            restLetters.slice(0, 3) === firstWordNorm.slice(0, 3)));

      if (firstWordTokens.length >= 1 && firstWordTokens.length <= 3 && (isRepeatedFragment || isPrefixOrShortenedFragment)) {
        return {
          heardWord: firstWordTokens.join(' '),
          heardLetters: restLetters.toUpperCase().split('').join('-'),
          rawTranscript: raw,
        };
      }
    }

    // Pure spoken word(s), no spelling detected
    const wordTokens = tokens.map((t) => t.lower);
    const heardWord = wordTokens.join(' ');
    if (WHISPER_ISOLATED_HALLUCINATIONS.has(heardWord)) {
      return {
        heardWord: '',
        heardLetters: '',
        rawTranscript: raw,
      };
    }

    return {
      heardWord,
      heardLetters: '',
      rawTranscript: raw,
    };
  }

  const wordPartTokens = tokens.slice(0, spellingStart);
  const letterPartTokens = tokens.slice(spellingStart);

  let heardWord = wordPartTokens.map((t) => t.lower).join(' ');
  if (WHISPER_ISOLATED_HALLUCINATIONS.has(heardWord)) {
    heardWord = '';
  }

  const rawLetterChars: string[] = [];
  for (const tok of letterPartTokens) {
    const seq = tok.asLetters ?? tok.lower;
    for (const ch of seq) {
      if (ch >= 'a' && ch <= 'z') {
        rawLetterChars.push(ch.toUpperCase());
      }
    }
  }

  const heardLetters = rawLetterChars.join('-');

  return {
    heardWord,
    heardLetters,
    rawTranscript: raw,
  };
}
