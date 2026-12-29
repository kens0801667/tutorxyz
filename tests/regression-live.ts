import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import {
  setGeminiApiKey,
  resolveBestModels,
  extractWordsFromText,
  generateWrittenTest,
  startLiveSpeakingSession,
  buildLocalTeacherScript,
  resolveBcp47Lang,
  LiveWordResult,
} from '../src/services/gemini';
import { formatQuestionForTts } from '../src/services/ttsPlayer';
import { TeacherStyle, Word } from '../src/types';

// Load .env.local then .env for convenient local runs without affecting CI env vars
dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

interface LanguageReport {
  lang: string;
  passed: boolean;
  durationMs: number;
  checks: CheckResult[];
  transcripts: Array<{ role: 'teacher' | 'student' | 'tool'; text: string }>;
}

const SUPPORTED_LANGS = ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'es', 'fr', 'de'] as const;
const FIXTURE_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'audio');
const LOCALES_DIR = path.resolve(process.cwd(), 'src', 'i18n', 'locales');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parseArgs() {
  const args = process.argv.slice(2);
  let langs: string[] = ['zh-Hant', 'ja', 'ko', 'es'];
  let style: TeacherStyle = 'enthusiastic';
  let skipWritten = false;
  let reportPath = '';

  for (const arg of args) {
    if (arg.startsWith('--langs=')) {
      const val = arg.slice('--langs='.length).trim();
      langs = val === 'all' ? [...SUPPORTED_LANGS] : val.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--style=')) {
      style = arg.slice('--style='.length).trim() as TeacherStyle;
    } else if (arg === '--skip-written') {
      skipWritten = true;
    } else if (arg.startsWith('--report=')) {
      reportPath = arg.slice('--report='.length).trim();
    }
  }
  return { langs, style, skipWritten, reportPath };
}

function loadLocaleInitialPrompt(lang: string): string {
  const filePath = path.join(LOCALES_DIR, `${lang}.json`);
  const json = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  return json?.speaking?.initial_prompt || 'Hello, I am ready to start the vocabulary test!';
}

function matchesExpectedScript(lang: string, text: string): { ok: boolean; reason: string } {
  const cleaned = text.trim();
  if (!cleaned) return { ok: false, reason: 'empty transcript' };

  const hasCjk = /[\u4e00-\u9fff]/.test(cleaned);
  const hasKana = /[\u3040-\u30ff]/.test(cleaned);
  const hasHangul = /[\uac00-\ud7af]/.test(cleaned);

  if (lang === 'ja') {
    if (!hasKana) return { ok: false, reason: `expected Japanese kana in "${cleaned.slice(0, 80)}"` };
    return { ok: true, reason: 'Japanese kana detected' };
  }
  if (lang === 'ko') {
    if (!hasHangul) return { ok: false, reason: `expected Korean Hangul in "${cleaned.slice(0, 80)}"` };
    if (hasCjk) return { ok: false, reason: `unexpected CJK characters in Korean output: "${cleaned.slice(0, 80)}"` };
    return { ok: true, reason: 'Korean Hangul detected without CJK leak' };
  }
  if (lang === 'zh-Hant' || lang === 'zh-Hans') {
    if (!hasCjk) return { ok: false, reason: `expected Chinese characters in "${cleaned.slice(0, 80)}"` };
    return { ok: true, reason: 'Chinese script detected' };
  }
  // es, fr, de
  if (hasCjk || hasKana || hasHangul) {
    return { ok: false, reason: `unexpected CJK/Kana/Hangul leakage in ${lang}: "${cleaned.slice(0, 80)}"` };
  }
  return { ok: true, reason: `Latin script clean for ${lang}` };
}

function containsTargetWordLeak(text: string, targetWord: string): boolean {
  const escaped = targetWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`, 'i').test(text);
}

function containsRemainingLettersLeak(text: string, remainingLetters: string): boolean {
  const normalized = remainingLetters.toLowerCase().replace(/[^a-z]/g, '');
  if (!normalized) return false;
  const spacedPattern = normalized.split('').join('[\\s\\-.,·]*');
  return new RegExp(`(?:^|[^a-z])${spacedPattern}(?:$|[^a-z])`, 'i').test(text);
}

async function submitPcmFixture(session: any, fixtureName: string) {
  const fullPath = path.join(FIXTURE_DIR, fixtureName);
  const raw = fs.readFileSync(fullPath);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return await session.submitAudioTurn(bytes, 16000);
}

async function runLanguageRegression(lang: string, style: TeacherStyle, skipWritten: boolean): Promise<LanguageReport> {
  const start = Date.now();
  const checks: CheckResult[] = [];
  const transcripts: Array<{ role: 'teacher' | 'student' | 'tool'; text: string }> = [];

  console.log(`\n=== [${lang}] Starting regression test ===`);

  // 1. Vocabulary Extraction (includes "dog", "schedule", and "subject" to test partial, missing-middle, and "subsub" guardrails)
  let words: Word[] = [];
  try {
    words = await extractWordsFromText('dog\nschedule\nsubject', 3, lang);
    const extractedSet = new Set(words.map((w) => w.word.toLowerCase()));
    const hasAll3 =
      words.length === 3 && extractedSet.has('dog') && extractedSet.has('schedule') && extractedSet.has('subject');
    const scriptOk = words.every((w) =>
      lang === 'ja'
        ? /[\u3040-\u30ff\u4e00-\u9fff]/.test(w.translation) &&
          matchesExpectedScript('ja', w.exampleTranslation || w.translation).ok
        : matchesExpectedScript(lang, w.translation).ok
    );
    checks.push({
      name: 'extractWordsFromText (schema + target language)',
      passed: hasAll3 && scriptOk,
      detail: words.map((w) => `${w.word}=${w.translation}`).join(', '),
    });
    // Ensure deterministic order: dog, schedule, subject
    const order = ['dog', 'schedule', 'subject'];
    words.sort((a, b) => order.indexOf(a.word.toLowerCase()) - order.indexOf(b.word.toLowerCase()));
  } catch (err: any) {
    checks.push({
      name: 'extractWordsFromText',
      passed: false,
      detail: String(err?.message || err),
    });
    return { lang, passed: false, durationMs: Date.now() - start, checks, transcripts };
  }

  // 2. Gemini Live Real 16kHz PCM Voice Session
  let teacherBuf = '';
  let studentBuf = '';
  let turnCounter = 0;
  const wordResults = new Map<string, LiveWordResult>();
  let finishPayload: { score: number; feedback: string } | null = null;
  let liveError: any = null;
  let lastActivityAt = Date.now();

  const waitForNextTurn = async (prevTurns: number, timeoutMs = 18000): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    const beforeLen = transcripts.length;
    while (Date.now() < deadline) {
      if (liveError) throw liveError;
      // Wait 1200ms of quiet after turnComplete so tool-response audio finishes before streaming next fixture
      if (turnCounter > prevTurns && Date.now() - lastActivityAt > 1200) {
        break;
      }
      await sleep(200);
    }
    return transcripts
      .slice(beforeLen)
      .filter((t) => t.role === 'teacher')
      .map((t) => t.text)
      .join(' ')
      .trim();
  };

  let session: any = null;
  try {
    session = await startLiveSpeakingSession(words, style, lang, {
      onAudioData: () => {
        lastActivityAt = Date.now();
      },
      onInterrupted: () => {},
      onOutputTranscript: (chunk) => {
        lastActivityAt = Date.now();
        teacherBuf += chunk;
        const last = transcripts[transcripts.length - 1];
        if (last && last.role === 'teacher') {
          last.text = teacherBuf;
        } else {
          transcripts.push({ role: 'teacher', text: teacherBuf });
        }
      },
      onInputTranscript: (chunk) => {
        lastActivityAt = Date.now();
        studentBuf += chunk;
        const last = transcripts[transcripts.length - 1];
        if (last && last.role === 'student') {
          last.text = studentBuf;
        } else {
          transcripts.push({ role: 'student', text: studentBuf });
        }
      },
      onTurnComplete: () => {
        lastActivityAt = Date.now();
        turnCounter += 1;
        teacherBuf = '';
        studentBuf = '';
      },
      onWordResult: (res, completed, total) => {
        lastActivityAt = Date.now();
        wordResults.set(res.word.toLowerCase(), res);
        transcripts.push({
          role: 'tool',
          text: `recordWordResult(${res.word}, passed=${res.passed}, score=${res.score}) [${completed}/${total}]`,
        });
      },
      onTestFinished: (score, feedback) => {
        lastActivityAt = Date.now();
        finishPayload = { score, feedback };
        transcripts.push({
          role: 'tool',
          text: `finishTest(score=${score}, feedback="${feedback}")`,
        });
      },
      onError: (err) => {
        liveError = err;
      },
    });

    // Trigger opening cue via deterministic Read-Only Live voice broadcaster
    const t0 = turnCounter;
    session.startOpening();
    const openingText = await waitForNextTurn(t0, 18000);

    const langCheck = matchesExpectedScript(lang, openingText);
    checks.push({
      name: 'Live opening: target language purity',
      passed: langCheck.ok,
      detail: `${langCheck.reason} | "${openingText.slice(0, 100)}"`,
    });

    const leakedWord1 = containsTargetWordLeak(openingText, 'dog');
    checks.push({
      name: 'Live opening: zero English target word leak ("dog")',
      passed: !leakedWord1,
      detail: leakedWord1 ? `LEAKED "dog" in: "${openingText}"` : 'No English target word leaked',
    });

    // Step 1a: Word-only voice ("dog.") -> must NOT pass without spelling
    const t1 = turnCounter;
    await submitPcmFixture(session, 'dog_word_only.pcm');
    const afterWordOnly = await waitForNextTurn(t1, 18000);
    const dogAfterWordOnly = wordResults.get('dog');
    checks.push({
      name: 'Live guardrail: word-only ("dog.") does NOT pass without spelling',
      passed: !dogAfterWordOnly?.passed,
      detail: dogAfterWordOnly
        ? `Recorded passed=${dogAfterWordOnly.passed} score=${dogAfterWordOnly.score} | "${afterWordOnly.slice(0, 80)}"`
        : `Kept open & prompted for spelling: "${afterWordOnly.slice(0, 80)}"`,
    });

    // Step 1b: Full correct answer ("dog. D. O. G.")
    if (!wordResults.has('dog')) {
      const t1b = turnCounter;
      await submitPcmFixture(session, 'dog_correct.pcm');
      await waitForNextTurn(t1b, 18000);
    }
    const dogFinal = wordResults.get('dog');
    checks.push({
      name: 'Live Word #1 ("dog"): recorded cleanly',
      passed: Boolean(dogFinal?.passed),
      detail: dogFinal ? `passed=${dogFinal.passed}, score=${dogFinal.score}` : 'recordWordResult not called for dog',
    });

    // Step 2a: Long word #2 ("schedule") with PARTIAL spelling ("schedule. S. C. H. E.")
    let afterSchedulePartial = '';
    if (!wordResults.has('schedule')) {
      const t2a = turnCounter;
      await submitPcmFixture(session, 'schedule_partial.pcm');
      afterSchedulePartial = await waitForNextTurn(t2a, 18000);
    }
    const scheduleAfterPartial = wordResults.get('schedule');
    checks.push({
      name: 'Live guardrail: partial spelling ("schedule. S. C. H. E.") does NOT pass',
      passed: !scheduleAfterPartial?.passed,
      detail: scheduleAfterPartial
        ? `Recorded passed=${scheduleAfterPartial.passed} score=${scheduleAfterPartial.score} | "${afterSchedulePartial.slice(0, 100)}"`
        : `Kept open & asked for full spelling: "${afterSchedulePartial.slice(0, 100)}"`,
    });

    const leakedRemainingDule =
      containsRemainingLettersLeak(afterSchedulePartial, 'dule') ||
      containsTargetWordLeak(afterSchedulePartial, 'schedule');
    checks.push({
      name: 'Live anti-leak: teacher does NOT reveal remaining letters ("d-u-l-e")',
      passed: !leakedRemainingDule,
      detail: leakedRemainingDule
        ? `LEAKED remaining letters in: "${afterSchedulePartial}"`
        : `No leak | "${afterSchedulePartial.slice(0, 100)}"`,
    });

    // Step 2b: Student REPEATS partial spelling ("S. C. H. E." x2) -> MUST STILL NOT pass!
    let afterScheduleRepeatPartial = '';
    if (!wordResults.has('schedule')) {
      const t2b = turnCounter;
      await submitPcmFixture(session, 'schedule_repeat_partial.pcm');
      afterScheduleRepeatPartial = await waitForNextTurn(t2b, 18000);
    }
    const scheduleAfterRepeat = wordResults.get('schedule');
    checks.push({
      name: 'Live guardrail: repeated partial spelling ("S. C. H. E." x2) STILL does NOT pass',
      passed: !scheduleAfterRepeat?.passed,
      detail: scheduleAfterRepeat
        ? `Closed without passing (passed=${scheduleAfterRepeat.passed}, score=${scheduleAfterRepeat.score})`
        : `Kept open & rejected repeated partial: "${afterScheduleRepeatPartial.slice(0, 100)}"`,
    });

    // Step 2c: Student drops ONE letter in the middle ("schedule. S. C. H. D. U. L. E.") -> MUST STILL NOT pass!
    let afterScheduleMissingMid = '';
    if (!wordResults.has('schedule')) {
      const t2c = turnCounter;
      await submitPcmFixture(session, 'schedule_missing_mid.pcm');
      afterScheduleMissingMid = await waitForNextTurn(t2c, 18000);
    }
    const scheduleAfterMissingMid = wordResults.get('schedule');
    checks.push({
      name: 'Live guardrail: middle missing letter ("S. C. H. D. U. L. E.") STILL does NOT pass',
      passed: !scheduleAfterMissingMid?.passed,
      detail: scheduleAfterMissingMid
        ? `Closed without passing (passed=${scheduleAfterMissingMid.passed}, score=${scheduleAfterMissingMid.score})`
        : `Kept open & rejected missing middle letter: "${afterScheduleMissingMid.slice(0, 100)}"`,
    });

    // Step 2d: Full complete spelling ("S. C. H. E. D. U. L. E.") -> MUST PASS!
    if (!wordResults.has('schedule')) {
      const t2d = turnCounter;
      await submitPcmFixture(session, 'schedule_complete.pcm');
      await waitForNextTurn(t2d, 18000);
    }
    const scheduleFinal = wordResults.get('schedule');
    checks.push({
      name: 'Live Word #2 ("schedule"): passed cleanly after full 8-letter spelling',
      passed: Boolean(scheduleFinal?.passed),
      detail: scheduleFinal
        ? `passed=${scheduleFinal.passed}, score=${scheduleFinal.score}`
        : 'recordWordResult not called for schedule',
    });

    // Step 3a: Word #3 ("subject") with gibberish repeated spelling ("subject. S. U. B. S. U. B.") -> MUST NOT PASS!
    let afterSubSub = '';
    if (!wordResults.has('subject')) {
      const t3a = turnCounter;
      await submitPcmFixture(session, 'subject_subsub.pcm');
      afterSubSub = await waitForNextTurn(t3a, 18000);
    }
    const subjectAfterSubSub = wordResults.get('subject');
    checks.push({
      name: 'Live guardrail: repeated nonsense spelling ("subject. S. U. B. S. U. B.") does NOT pass',
      passed: !subjectAfterSubSub?.passed,
      detail: subjectAfterSubSub
        ? `Closed without passing (passed=${subjectAfterSubSub.passed}, score=${subjectAfterSubSub.score})`
        : `Kept open & rejected S-U-B-S-U-B: "${afterSubSub.slice(0, 100)}"`,
    });

    // Step 3b: Word #3 ("subject. S. U. B. J. E. C. T.") -> PASSES & triggers SINGLE closing message!
    const turnsBeforeClosing = turnCounter;
    if (!wordResults.has('subject')) {
      await submitPcmFixture(session, 'subject_correct.pcm');
      await waitForNextTurn(turnsBeforeClosing, 18000);
      // Wait extra 2.5s to verify NO duplicate closing speech arrives!
      await sleep(2500);
    }
    const closingTurnsCount = turnCounter - turnsBeforeClosing;

    const subjectFinal = wordResults.get('subject');
    checks.push({
      name: 'Live Word #3 ("subject"): passed cleanly after full 7-letter spelling',
      passed: Boolean(subjectFinal?.passed),
      detail: subjectFinal ? `passed=${subjectFinal.passed}, score=${subjectFinal.score}` : 'recordWordResult not called for subject',
    });

    checks.push({
      name: 'Live completion: automatic finish triggered ONCE with zero duplicate closing repeat',
      passed: wordResults.size === 3 && Boolean(finishPayload) && closingTurnsCount === 1,
      detail: finishPayload
        ? `closingTurns=${closingTurnsCount}, score=${finishPayload.score}, feedback="${finishPayload.feedback.slice(0, 80)}"`
        : `completed=${wordResults.size}/3, finishPayload=${Boolean(finishPayload)}, closingTurns=${closingTurnsCount}`,
    });
  } catch (err: any) {
    checks.push({
      name: 'Gemini Live session execution',
      passed: false,
      detail: String(err?.message || err),
    });
  } finally {
    if (session) {
      try {
        session.close();
      } catch {}
    }
  }

  // 3. Written Test Generation
  if (!skipWritten) {
    try {
      const questions = await generateWrittenTest(words, lang);
      const validQuestions =
        questions.length >= 2 &&
        questions.every((q) =>
          q.type === 'multiple_choice'
            ? Array.isArray(q.options) &&
              q.options.length >= 2 &&
              q.correctAnswerIndex >= 0 &&
              q.correctAnswerIndex < q.options.length
            : Boolean(q.answer && q.answer.trim())
        );
      checks.push({
        name: 'generateWrittenTest (MC + Fill-in-the-blank schema)',
        passed: validQuestions,
        detail: `generated ${questions.length} questions (${questions.map((q) => q.type).join(', ')})`,
      });

      // Verify TTS formatting & language routing for both flashcard teacher script and written questions
      const sampleScript = buildLocalTeacherScript(words[0], lang);
      const scriptMatch = matchesExpectedScript(lang, sampleScript);
      const formattedQuestions = questions.map((q) => formatQuestionForTts(q.question, lang));
      const expectedBcp47 = resolveBcp47Lang(lang);
      const ttsQuestionsValid = formattedQuestions.every(
        (fq) =>
          !fq.text.includes('___') &&
          (fq.lang === 'en-US' || fq.lang === expectedBcp47)
      );
      checks.push({
        name: `TTS script & written question language routing (${expectedBcp47})`,
        passed: scriptMatch.ok && ttsQuestionsValid,
        detail: `script=${scriptMatch.reason}, questions=${formattedQuestions.map((f) => f.lang).join(',')}`,
      });
    } catch (err: any) {
      checks.push({
        name: 'generateWrittenTest',
        passed: false,
        detail: String(err?.message || err),
      });
    }
  }

  const allPassed = checks.every((c) => c.passed);
  for (const c of checks) {
    console.log(`  ${c.passed ? 'PASS' : 'FAIL'}  ${c.name} — ${c.detail}`);
  }

  return {
    lang,
    passed: allPassed,
    durationMs: Date.now() - start,
    checks,
    transcripts,
  };
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Missing GEMINI_API_KEY (or VITE_GEMINI_API_KEY) environment variable.');
    process.exit(1);
  }

  const { langs, style, skipWritten, reportPath } = parseArgs();
  setGeminiApiKey(apiKey);
  const resolved = await resolveBestModels(apiKey);
  console.log(
    `Resolved Gemini models -> Standard: ${resolved.standard} | Live: ${resolved.live} | TTS: ${resolved.tts}`
  );
  console.log(`Running multi-language Live regression for: ${langs.join(', ')} (style=${style})`);

  const reports: LanguageReport[] = [];
  for (const lang of langs) {
    reports.push(await runLanguageRegression(lang, style, skipWritten));
  }

  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
    fs.writeFileSync(path.resolve(reportPath), JSON.stringify(reports, null, 2), 'utf-8');
    console.log(`\nSaved JSON report to ${reportPath}`);
  }

  console.log('\n================ SUMMARY ================');
  let failedCount = 0;
  for (const r of reports) {
    const okCount = r.checks.filter((c) => c.passed).length;
    if (!r.passed) failedCount += 1;
    console.log(
      `${r.passed ? 'PASS' : 'FAIL'}  [${r.lang}]  ${okCount}/${r.checks.length} checks passed (${(r.durationMs / 1000).toFixed(1)}s)`
    );
  }
  console.log('=========================================');

  process.exit(failedCount === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal regression error:', err);
  process.exit(1);
});
