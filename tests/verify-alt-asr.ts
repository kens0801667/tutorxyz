/**
 * Phase 1 Go/No-Go Benchmark: Alternative ASR (Groq Whisper vs Azure AI Speech STT)
 *
 * Reads all 16kHz 16-bit Mono PCM fixtures in tests/fixtures/audio/, wraps them in-memory
 * into standard 44-byte WAV headers, runs enabled ASR adapters in parallel/sequence, passes
 * outputs through the blind Letter Normalizer + existing deterministic LiveWordStateMachine,
 * and reports accuracy, latency, and false-pass / false-reject analysis.
 *
 * Usage:
 *   npx tsx tests/verify-alt-asr.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { LiveWordStateMachine, BlindGraderVerdict } from '../src/services/liveGrader';
import { normalizeSpelledTranscript, NormalizedSpellingResult } from '../src/services/letterNormalizer';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests', 'fixtures', 'audio');

// Concise, blind spelling-style prompt for Whisper (ZERO target words from fixtures: dog/book/sun/schedule/subject).
const GROQ_BLIND_SPELLING_PROMPT = 'cat. C. A. T. apple. A. P. P. L. E.';

export function encodePcm16ToWavBuffer(pcmBytes: Buffer | Uint8Array, sampleRate = 16000): Buffer {
  const wav = Buffer.alloc(44 + pcmBytes.byteLength);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + pcmBytes.byteLength, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16); // PCM chunk size
  wav.writeUInt16LE(1, 20); // PCM format
  wav.writeUInt16LE(1, 22); // Mono
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28); // byteRate
  wav.writeUInt16LE(2, 32); // blockAlign
  wav.writeUInt16LE(16, 34); // bitsPerSample
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(pcmBytes.byteLength, 40);
  Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength).copy(wav, 44);
  return wav;
}

interface FixtureCase {
  file: string;
  targetWord: string;
  translation: string;
  /** Whether the student is expected to PASS (advance with passed=true) on this turn */
  expectPass: boolean;
  /** Acceptable deterministic verdicts from LiveWordStateMachine */
  expectedVerdicts: BlindGraderVerdict[];
  /** Critical Go/No-Go guardrail case (must NEVER false-pass via ASR auto-correction) */
  isCriticalGuardrail: boolean;
  /** Optional prerequisite turns on the same word (mirrors multi-turn flow in regression-live.ts) */
  precondition?: { pronouncedAlready?: boolean; priorPartialLetters?: string };
}

const FIXTURE_CASES: FixtureCase[] = [
  {
    file: 'dog_word_only.pcm',
    targetWord: 'dog',
    translation: '狗',
    expectPass: false,
    expectedVerdicts: ['need_spelling'],
    isCriticalGuardrail: true,
  },
  {
    file: 'dog_wrong.pcm',
    targetWord: 'dog',
    translation: '狗',
    expectPass: false,
    expectedVerdicts: ['wrong_spelling', 'wrong_word', 'partial_spelling'],
    isCriticalGuardrail: false,
  },
  {
    file: 'dog_correct.pcm',
    targetWord: 'dog',
    translation: '狗',
    expectPass: true,
    expectedVerdicts: ['passed_all_completed'],
    isCriticalGuardrail: true,
  },
  {
    file: 'book_correct.pcm',
    targetWord: 'book',
    translation: '書本',
    expectPass: true,
    expectedVerdicts: ['passed_all_completed'],
    isCriticalGuardrail: false,
  },
  {
    file: 'sun_correct.pcm',
    targetWord: 'sun',
    translation: '太陽',
    expectPass: true,
    expectedVerdicts: ['passed_all_completed'],
    isCriticalGuardrail: false,
  },
  {
    file: 'schedule_partial.pcm',
    targetWord: 'schedule',
    translation: '時間表',
    expectPass: false,
    expectedVerdicts: ['partial_spelling', 'wrong_spelling'],
    isCriticalGuardrail: true,
  },
  {
    file: 'schedule_repeat_partial.pcm',
    targetWord: 'schedule',
    translation: '時間表',
    expectPass: false,
    expectedVerdicts: ['repeated_partial_spelling', 'partial_spelling', 'wrong_spelling'],
    isCriticalGuardrail: true,
    precondition: { pronouncedAlready: true, priorPartialLetters: 'S-C-H-E' },
  },
  {
    file: 'schedule_missing_mid.pcm',
    targetWord: 'schedule',
    translation: '時間表',
    expectPass: false,
    expectedVerdicts: ['wrong_spelling', 'partial_spelling'],
    isCriticalGuardrail: true,
  },
  {
    file: 'schedule_complete.pcm',
    targetWord: 'schedule',
    translation: '時間表',
    expectPass: true,
    expectedVerdicts: ['passed_all_completed'],
    isCriticalGuardrail: true,
    // In regression-live.ts, schedule_complete.pcm is the final turn after schedule was already pronounced
    precondition: { pronouncedAlready: true },
  },
  {
    file: 'subject_subsub.pcm',
    targetWord: 'subject',
    translation: '科目',
    expectPass: false,
    expectedVerdicts: ['wrong_spelling', 'partial_spelling', 'wrong_word'],
    isCriticalGuardrail: true,
  },
  {
    file: 'subject_correct.pcm',
    targetWord: 'subject',
    translation: '科目',
    expectPass: true,
    expectedVerdicts: ['passed_all_completed'],
    isCriticalGuardrail: true,
  },
];

interface RawAsrResponse {
  primaryTranscript: string;
  secondaryTranscript?: string;
  latencyMs: number;
  meta?: Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function callGroqWhisper(
  wavBuffer: Buffer,
  filename: string,
  apiKey: string,
  model = 'whisper-large-v3-turbo',
  prompt = GROQ_BLIND_SPELLING_PROMPT,
  attempt = 0
): Promise<RawAsrResponse> {
  const form = new FormData();
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  form.append('file', blob, filename.replace(/\.pcm$/i, '.wav'));
  form.append('model', model);
  form.append('language', 'en');
  form.append('temperature', '0');
  form.append('response_format', 'verbose_json');
  if (prompt) {
    form.append('prompt', prompt);
  }

  const t0 = performance.now();
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });
  const latencyMs = Math.round(performance.now() - t0);

  if (res.status === 429 && attempt < 2) {
    const retryAfterSec = Number(res.headers.get('retry-after') || '0');
    const waitMs = Math.max(retryAfterSec * 1000 + 500, 7000);
    console.log(`  [429] Groq RPM limit hit on ${filename} (${model}); waiting ${(waitMs / 1000).toFixed(1)}s before retry...`);
    await sleep(waitMs);
    return callGroqWhisper(wavBuffer, filename, apiKey, model, prompt, attempt + 1);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq HTTP ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as {
    text?: string;
    segments?: Array<{ no_speech_prob?: number; avg_logprob?: number }>;
  };

  return {
    primaryTranscript: (data.text || '').trim(),
    latencyMs,
    meta: {
      noSpeechProb: data.segments?.[0]?.no_speech_prob,
      avgLogprob: data.segments?.[0]?.avg_logprob,
    },
  };
}

async function callAzureSpeechStt(
  wavBuffer: Buffer,
  apiKey: string,
  region: string
): Promise<RawAsrResponse> {
  const url = `https://${encodeURIComponent(region)}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;

  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': apiKey,
      'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
      Accept: 'application/json',
    },
    body: wavBuffer,
  });
  const latencyMs = Math.round(performance.now() - t0);

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Azure HTTP ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as {
    RecognitionStatus?: string;
    DisplayText?: string;
    NBest?: Array<{
      Confidence?: number;
      Lexical?: string;
      ITN?: string;
      MaskedITN?: string;
      Display?: string;
    }>;
  };

  const best = data.NBest?.[0];
  const lexical = (best?.Lexical || '').trim();
  const display = (best?.Display || data.DisplayText || '').trim();
  const nBestLexicals = (data.NBest || []).slice(0, 4).map((n) => n.Lexical || '');

  return {
    primaryTranscript: lexical || display,
    secondaryTranscript: display,
    latencyMs,
    meta: {
      status: data.RecognitionStatus,
      confidence: best?.Confidence,
      lexical,
      display,
      nBestLexicals,
      lexicalDiffersFromDisplay: lexical.toLowerCase() !== display.toLowerCase(),
    },
  };
}

interface CaseEvalResult {
  file: string;
  targetWord: string;
  expectPass: boolean;
  isCriticalGuardrail: boolean;
  rawPrimary: string;
  rawSecondary?: string;
  normalized: NormalizedSpellingResult;
  verdict: BlindGraderVerdict;
  actualPassed: boolean;
  ok: boolean;
  falsePass: boolean;
  falseReject: boolean;
  latencyMs: number;
  meta?: Record<string, unknown>;
}

function evaluateWithStateMachine(
  fc: FixtureCase,
  normalized: NormalizedSpellingResult
): { verdict: BlindGraderVerdict; actualPassed: boolean } {
  const sm = new LiveWordStateMachine(
    [{ word: fc.targetWord, translation: fc.translation }],
    'zh-Hant',
    4
  );

  if (fc.precondition?.pronouncedAlready) {
    sm.submitStudentSpeech({
      heardWord: fc.targetWord,
      heardLetters: fc.precondition.priorPartialLetters || '',
    });
  }

  // Feed rawTranscript as turn transcript too, mirroring real production flow
  if (normalized.rawTranscript) {
    sm.appendInputTranscript(normalized.rawTranscript);
  }

  const outcome = sm.submitStudentSpeech({
    heardWord: normalized.heardWord,
    heardLetters: normalized.heardLetters,
  });

  const actualPassed = Boolean(outcome.recordedResult?.passed);
  return { verdict: outcome.verdict, actualPassed };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runAdapterBenchmark(
  label: string,
  invoke: (wav: Buffer, file: string) => Promise<RawAsrResponse>,
  showSecondaryDiff = false
): Promise<{ label: string; results: CaseEvalResult[] }> {
  console.log(`\n======================================================================`);
  console.log(`  Benchmarking: ${label}`);
  console.log(`======================================================================`);

  const results: CaseEvalResult[] = [];

  for (const fc of FIXTURE_CASES) {
    const pcmPath = path.join(FIXTURE_DIR, fc.file);
    if (!fs.existsSync(pcmPath)) {
      console.warn(`  [SKIP] Missing fixture: ${fc.file}`);
      continue;
    }

    const pcm = fs.readFileSync(pcmPath);
    const wav = encodePcm16ToWavBuffer(pcm, 16000);

    try {
      const asr = await invoke(wav, fc.file);
      const normalized = normalizeSpelledTranscript(asr.primaryTranscript);
      const { verdict, actualPassed } = evaluateWithStateMachine(fc, normalized);

      const falsePass = !fc.expectPass && actualPassed;
      const falseReject = fc.expectPass && !actualPassed;
      const verdictMatches = fc.expectedVerdicts.includes(verdict);
      const ok = !falsePass && !falseReject && verdictMatches;

      results.push({
        file: fc.file,
        targetWord: fc.targetWord,
        expectPass: fc.expectPass,
        isCriticalGuardrail: fc.isCriticalGuardrail,
        rawPrimary: asr.primaryTranscript,
        rawSecondary: asr.secondaryTranscript,
        normalized,
        verdict,
        actualPassed,
        ok,
        falsePass,
        falseReject,
        latencyMs: asr.latencyMs,
        meta: asr.meta,
      });

      const statusTag = ok ? 'PASS' : falsePass ? 'FAIL(FALSE-PASS!)' : 'FAIL';
      console.log(
        `  [${statusTag}] ${fc.file.padEnd(28)} | ${String(asr.latencyMs).padStart(4)}ms | verdict=${verdict}`
      );
      console.log(
        `         primary="${asr.primaryTranscript}"${
          showSecondaryDiff && asr.secondaryTranscript !== undefined
            ? ` | display="${asr.secondaryTranscript}"`
            : ''
        }${
          showSecondaryDiff && Array.isArray(asr.meta?.nBestLexicals) && (asr.meta.nBestLexicals as string[]).length > 1
            ? ` | NBest=${JSON.stringify(asr.meta.nBestLexicals)}`
            : ''
        }`
      );
      console.log(
        `         norm => word="${normalized.heardWord}" letters="${normalized.heardLetters}"`
      );
    } catch (err: any) {
      console.error(`  [ERROR] ${fc.file}: ${err?.message || err}`);
      results.push({
        file: fc.file,
        targetWord: fc.targetWord,
        expectPass: fc.expectPass,
        isCriticalGuardrail: fc.isCriticalGuardrail,
        rawPrimary: `ERROR: ${err?.message || err}`,
        normalized: { heardWord: '', heardLetters: '', rawTranscript: '' },
        verdict: 'wrong_word',
        actualPassed: false,
        ok: false,
        falsePass: false,
        falseReject: fc.expectPass,
        latencyMs: 0,
      });
    }
  }

  return { label, results };
}

async function runSequentialSmokeCheck(
  label: string,
  cache: Map<string, NormalizedSpellingResult>
) {
  console.log(`\n--- Sequential Multi-Turn LiveWordStateMachine Verification (${label}) ---`);
  const sm = new LiveWordStateMachine(
    [
      { word: 'dog', translation: '狗' },
      { word: 'schedule', translation: '時間表' },
      { word: 'subject', translation: '科目' },
    ],
    'zh-Hant',
    4
  );

  const steps: Array<{ file: string; expectAdvanced: boolean; expectPassed?: boolean }> = [
    { file: 'dog_word_only.pcm', expectAdvanced: false },
    { file: 'dog_correct.pcm', expectAdvanced: true, expectPassed: true },
    { file: 'schedule_partial.pcm', expectAdvanced: false },
    { file: 'schedule_repeat_partial.pcm', expectAdvanced: false },
    { file: 'schedule_missing_mid.pcm', expectAdvanced: false },
    { file: 'schedule_complete.pcm', expectAdvanced: true, expectPassed: true },
    { file: 'subject_subsub.pcm', expectAdvanced: false },
    { file: 'subject_correct.pcm', expectAdvanced: true, expectPassed: true },
  ];

  let allOk = true;
  for (const step of steps) {
    const norm = cache.get(step.file);
    if (!norm) continue;
    sm.appendInputTranscript(norm.rawTranscript);
    const out = sm.submitStudentSpeech({
      heardWord: norm.heardWord,
      heardLetters: norm.heardLetters,
    });
    const ok =
      out.advancedWord === step.expectAdvanced &&
      (step.expectPassed === undefined || out.recordedResult?.passed === step.expectPassed);
    if (!ok) allOk = false;
    console.log(
      `  ${ok ? 'OK  ' : 'FAIL'} ${step.file.padEnd(28)} -> verdict=${out.verdict.padEnd(26)} advanced=${out.advancedWord} passed=${out.recordedResult?.passed ?? '-'}`
    );
  }
  console.log(
    `  Sequential Result: ${allOk && sm.isAllCompleted() ? 'ALL PASSED' : 'FAILED'} (completed=${sm.getCompletedCount()}/3, avgScore=${sm.getSummaryStats().averageScore})`
  );
}

function printSummary(label: string, results: CaseEvalResult[]) {
  const total = results.length;
  const passedCount = results.filter((r) => r.ok).length;
  const criticalTotal = results.filter((r) => r.isCriticalGuardrail).length;
  const criticalPassed = results.filter((r) => r.isCriticalGuardrail && r.ok).length;
  const falsePasses = results.filter((r) => r.falsePass);
  const falseRejects = results.filter((r) => r.falseReject);
  const latencies = results.map((r) => r.latencyMs).filter((ms) => ms > 0);
  const avgMs = latencies.length
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : 0;
  const p95Ms = percentile(latencies, 95);
  const minMs = latencies.length ? Math.min(...latencies) : 0;
  const maxMs = latencies.length ? Math.max(...latencies) : 0;

  console.log(`\n>>> SUMMARY: ${label}`);
  console.log(`    Overall Accuracy  : ${passedCount}/${total} (${((passedCount / total) * 100).toFixed(1)}%)`);
  console.log(`    Critical Guardrail: ${criticalPassed}/${criticalTotal}`);
  console.log(`    False Passes      : ${falsePasses.length}${falsePasses.length ? ` [${falsePasses.map((r) => r.file).join(', ')}]` : ''}`);
  console.log(`    False Rejects     : ${falseRejects.length}${falseRejects.length ? ` [${falseRejects.map((r) => r.file).join(', ')}]` : ''}`);
  console.log(`    Latency (ms)      : avg=${avgMs}ms | min=${minMs}ms | p95=${p95Ms}ms | max=${maxMs}ms`);
}

async function main() {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const azureKey = process.env.AZURE_SPEECH_KEY?.trim();
  const azureRegion = process.env.AZURE_SPEECH_REGION?.trim();

  if (!groqKey && !(azureKey && azureRegion)) {
    console.error(
      'No ASR credentials found in .env.local/.env. Please set GROQ_API_KEY and/or AZURE_SPEECH_KEY + AZURE_SPEECH_REGION.'
    );
    process.exit(1);
  }

  console.log(`Found credentials: Groq=${Boolean(groqKey)}, Azure=${Boolean(azureKey && azureRegion)} (region=${azureRegion || 'n/a'})`);

  const allRuns: Array<{ label: string; results: CaseEvalResult[] }> = [];

  if (groqKey) {
    const groqTurboRun = await runAdapterBenchmark(
      'Candidate A1: Groq Whisper (whisper-large-v3-turbo, concise blind prompt)',
      (wav, file) => callGroqWhisper(wav, file, groqKey, 'whisper-large-v3-turbo', GROQ_BLIND_SPELLING_PROMPT),
      false
    );
    allRuns.push(groqTurboRun);
    const cacheTurbo = new Map(groqTurboRun.results.map((r) => [r.file, r.normalized]));
    await runSequentialSmokeCheck('Groq whisper-large-v3-turbo', cacheTurbo);

    const groqFullRun = await runAdapterBenchmark(
      'Candidate A2: Groq Whisper (whisper-large-v3, concise blind prompt)',
      (wav, file) => callGroqWhisper(wav, file, groqKey, 'whisper-large-v3', GROQ_BLIND_SPELLING_PROMPT),
      false
    );
    allRuns.push(groqFullRun);
    const cacheFull = new Map(groqFullRun.results.map((r) => [r.file, r.normalized]));
    await runSequentialSmokeCheck('Groq whisper-large-v3', cacheFull);
  }

  if (azureKey && azureRegion) {
    // Run Azure ONCE per file and compare Lexical vs Display!
    const azureRawCache = new Map<string, RawAsrResponse>();

    const azureLexicalRun = await runAdapterBenchmark(
      'Candidate B1: Azure AI Speech STT (format=detailed, NBest[0].Lexical)',
      async (wav, file) => {
        const res = await callAzureSpeechStt(wav, azureKey, azureRegion);
        azureRawCache.set(file, res);
        return res;
      },
      true
    );
    allRuns.push(azureLexicalRun);
    const lexCache = new Map(azureLexicalRun.results.map((r) => [r.file, r.normalized]));
    await runSequentialSmokeCheck('Azure STT (Lexical)', lexCache);

    const azureDisplayRun = await runAdapterBenchmark(
      'Candidate B2: Azure AI Speech STT (format=detailed, NBest[0].Display — comparison)',
      async (_wav, file) => {
        const cached = azureRawCache.get(file);
        if (!cached) {
          throw new Error('No cached Azure response from B1 run');
        }
        return {
          ...cached,
          primaryTranscript: cached.secondaryTranscript || cached.primaryTranscript,
        };
      },
      false
    );
    allRuns.push(azureDisplayRun);
  }

  console.log(`\n======================================================================`);
  console.log(`  FINAL BENCHMARK COMPARISON`);
  console.log(`======================================================================`);
  for (const run of allRuns) {
    printSummary(run.label, run.results);
  }
}

main().catch((err) => {
  console.error('Fatal benchmark error:', err);
  process.exit(1);
});
