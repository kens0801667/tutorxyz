import { config } from './config.js';
import { safeLog } from './security.js';

const PRONUNCIATION_TIMEOUT_MS = 10_000;

export interface SyllableScore {
  syllable: string;
  grapheme?: string;
  accuracyScore: number;
}

export interface PhonemeScore {
  phoneme: string;
  accuracyScore: number;
}

export interface PronunciationAssessmentResult {
  word: string;
  recognizedText: string;
  overallScore: number;
  accuracyScore: number;
  fluencyScore: number;
  completenessScore: number;
  syllables: SyllableScore[];
  phonemes: PhonemeScore[];
  providerUsed: 'azure:pronunciation';
  latencyMs: number;
}

interface AzurePhonemeRaw {
  Phoneme?: string;
  AccuracyScore?: number;
  PronunciationAssessment?: { AccuracyScore?: number };
}

interface AzureSyllableRaw {
  Syllable?: string;
  Grapheme?: string;
  AccuracyScore?: number;
  PronunciationAssessment?: { AccuracyScore?: number };
}

interface AzureWordRaw {
  Word?: string;
  AccuracyScore?: number;
  ErrorType?: string;
  PronunciationAssessment?: { AccuracyScore?: number; ErrorType?: string };
  Syllables?: AzureSyllableRaw[];
  Phonemes?: AzurePhonemeRaw[];
}

interface AzurePronunciationResponse {
  RecognitionStatus?: string;
  DisplayText?: string;
  NBest?: Array<{
    Display?: string;
    Lexical?: string;
    AccuracyScore?: number;
    FluencyScore?: number;
    CompletenessScore?: number;
    PronScore?: number;
    PronunciationAssessment?: {
      AccuracyScore?: number;
      FluencyScore?: number;
      CompletenessScore?: number;
      PronScore?: number;
    };
    Words?: AzureWordRaw[];
  }>;
}

function clampScore(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Assesses student pronunciation of a target English word using Azure AI Speech
 * Pronunciation Assessment REST API (16kHz 16-bit Mono WAV in memory).
 */
export async function assessPronunciation(
  wavBuffer: Buffer,
  rawWord: string
): Promise<PronunciationAssessmentResult> {
  if (!config.azureSpeechKey || !config.azureSpeechRegion) {
    throw Object.assign(new Error('Azure Speech credentials not configured'), { status: 503 });
  }

  const cleanWord = rawWord.trim().replace(/[^a-zA-Z\s'-]/g, '').slice(0, 64).trim();
  if (!cleanWord) {
    throw Object.assign(new Error('Target word must contain valid English letters'), { status: 400 });
  }

  const assessmentParams = {
    ReferenceText: cleanWord,
    GradingSystem: 'HundredMark',
    Granularity: 'Phoneme',
    Dimension: 'Comprehensive',
    EnableMiscue: false,
    PhonemeAlphabet: 'IPA',
  };
  const assessmentHeader = Buffer.from(JSON.stringify(assessmentParams), 'utf-8').toString('base64');

  const url = `https://${encodeURIComponent(config.azureSpeechRegion)}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRONUNCIATION_TIMEOUT_MS);
  const t0 = performance.now();

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': config.azureSpeechKey,
        'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
        Accept: 'application/json',
        'Pronunciation-Assessment': assessmentHeader,
      },
      body: new Uint8Array(wavBuffer),
      signal: controller.signal,
    });

    const latencyMs = Math.round(performance.now() - t0);

    if (!res.ok) {
      safeLog('warn', 'pronunciation_upstream_failed', { status: res.status, latencyMs });
      throw Object.assign(new Error(`Azure Pronunciation Assessment failed (HTTP ${res.status})`), {
        status: res.status,
      });
    }

    const data = (await res.json()) as AzurePronunciationResponse;
    const best = data.NBest?.[0];
    const pa = best?.PronunciationAssessment;

    const accuracyScore = clampScore(pa?.AccuracyScore ?? best?.AccuracyScore);
    const fluencyScore = clampScore(pa?.FluencyScore ?? best?.FluencyScore);
    const completenessScore = clampScore(pa?.CompletenessScore ?? best?.CompletenessScore);
    const overallScore = clampScore(pa?.PronScore ?? best?.PronScore ?? accuracyScore);

    const words = best?.Words || [];
    const syllables: SyllableScore[] = [];
    const phonemes: PhonemeScore[] = [];

    for (const w of words) {
      for (const syl of w.Syllables || []) {
        if (!syl.Syllable && !syl.Grapheme) continue;
        syllables.push({
          syllable: syl.Syllable || syl.Grapheme || '',
          grapheme: syl.Grapheme || undefined,
          accuracyScore: clampScore(syl.PronunciationAssessment?.AccuracyScore ?? syl.AccuracyScore),
        });
      }
      for (const ph of w.Phonemes || []) {
        if (!ph.Phoneme) continue;
        phonemes.push({
          phoneme: ph.Phoneme,
          accuracyScore: clampScore(ph.PronunciationAssessment?.AccuracyScore ?? ph.AccuracyScore),
        });
      }
    }

    safeLog('info', 'pronunciation_ok', {
      latencyMs,
      overallScore,
      syllableCount: syllables.length,
      phonemeCount: phonemes.length,
      audioBytes: wavBuffer.byteLength,
    });

    return {
      word: cleanWord,
      recognizedText: (best?.Display || best?.Lexical || data.DisplayText || '').trim(),
      overallScore,
      accuracyScore,
      fluencyScore,
      completenessScore,
      syllables,
      phonemes,
      providerUsed: 'azure:pronunciation',
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}
