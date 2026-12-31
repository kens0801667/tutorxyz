/**
 * High-quality browser audio utilities shared across both `cloud-proxy` and `gemini` speaking paths:
 * - Anti-aliased resampling to 16kHz via OfflineAudioContext (with windowed low-pass JS fallback)
 * - Trailing silence trimming (keeps tail padding so final consonants are never clipped)
 * - Safe Peak Normalization with hard max-gain cap (boosts quiet iPad far-field voice without amplifying room noise)
 * - Standard 44-byte RIFF/WAVE 16kHz 16-bit Mono PCM encoding
 */

export const TARGET_ASR_SAMPLE_RATE = 16000;

export interface TrimSilenceOptions {
  /** Frame size in ms for energy inspection (default: 20ms) */
  frameMs?: number;
  /** RMS threshold below which trailing frames count as silence (default: 0.012) */
  silenceThresholdRms?: number;
  /** Tail padding in ms preserved after the last active speech frame (default: 180ms) */
  tailPadMs?: number;
  /** Minimum output duration in ms to preserve (default: 300ms) */
  minKeepMs?: number;
}

export interface NormalizeOptions {
  /** Target peak amplitude in [0, 1] (default: 0.85) */
  targetPeak?: number;
  /** Maximum linear gain factor to prevent amplifying background noise (default: 4.0 = +12dB) */
  maxGain?: number;
  /** Minimum peak required before applying boost (default: 0.012) */
  minSpeechPeak?: number;
}

export interface PreparedSpeechTurnAudio {
  pcm16Bytes: Uint8Array;
  wavBytes: Uint8Array;
  durationSec: number;
  peakBefore: number;
  gainApplied: number;
}

export function mergeFloat32Chunks(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Trims excess trailing silence from captured audio while keeping a short tail buffer
 * so soft final English consonants (t, k, d, p, s) are never clipped.
 */
export function trimTrailingSilence(
  samples: Float32Array,
  sampleRate: number,
  options: TrimSilenceOptions = {}
): Float32Array {
  if (samples.length === 0 || sampleRate <= 0) return samples;

  const frameSamples = Math.max(1, Math.floor((sampleRate * (options.frameMs ?? 20)) / 1000));
  const threshold = options.silenceThresholdRms ?? 0.012;
  const tailPadSamples = Math.floor((sampleRate * (options.tailPadMs ?? 180)) / 1000);
  const minKeepSamples = Math.floor((sampleRate * (options.minKeepMs ?? 300)) / 1000);

  let lastActiveSample = 0;
  for (let start = samples.length - frameSamples; start >= 0; start -= frameSamples) {
    const end = Math.min(samples.length, start + frameSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms >= threshold) {
      lastActiveSample = end;
      break;
    }
  }

  if (lastActiveSample === 0) {
    // No frame above threshold; keep at most minKeepSamples so caller can decide
    return samples.subarray(0, Math.min(samples.length, minKeepSamples));
  }

  const cutIndex = Math.min(
    samples.length,
    Math.max(minKeepSamples, lastActiveSample + tailPadSamples)
  );
  return cutIndex < samples.length ? samples.subarray(0, cutIndex) : samples;
}

/**
 * Applies peak normalization with a strict max-gain ceiling so quiet iPad far-field speech
 * becomes crisp for ASR without ever blasting pure silence/room hiss.
 */
export function safePeakNormalize(
  samples: Float32Array,
  options: NormalizeOptions = {}
): { samples: Float32Array; peakBefore: number; gainApplied: number } {
  const targetPeak = options.targetPeak ?? 0.85;
  const maxGain = options.maxGain ?? 4.0;
  const minSpeechPeak = options.minSpeechPeak ?? 0.012;

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }

  if (peak < minSpeechPeak || peak >= targetPeak * 0.95) {
    return { samples, peakBefore: peak, gainApplied: 1 };
  }

  const gain = Math.min(maxGain, targetPeak / peak);
  if (gain <= 1.05) {
    return { samples, peakBefore: peak, gainApplied: 1 };
  }

  const normalized = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * gain;
    normalized[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }

  return { samples: normalized, peakBefore: peak, gainApplied: Number(gain.toFixed(2)) };
}

/**
 * Pure-JS anti-aliased downsampler/resampler fallback (Hann-windowed sinc low-pass filter).
 * Used when OfflineAudioContext is unavailable (e.g. Node.js unit tests).
 */
export function resampleLinearLowPassFallback(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = TARGET_ASR_SAMPLE_RATE
): Float32Array {
  if (samples.length === 0 || sourceSampleRate <= 0 || targetSampleRate <= 0) {
    return new Float32Array(0);
  }
  if (Math.abs(sourceSampleRate - targetSampleRate) < 10) {
    return new Float32Array(samples);
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const targetLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(targetLength);

  if (ratio > 1) {
    // Low-pass windowed-sinc kernel centered at each target position (cutoff slightly below Nyquist)
    const cutoff = 0.45 / ratio; // normalized to sourceSampleRate
    const halfWidth = Math.min(24, Math.max(6, Math.ceil(4 * ratio)));

    for (let i = 0; i < targetLength; i++) {
      const center = i * ratio;
      const start = Math.max(0, Math.floor(center - halfWidth));
      const end = Math.min(samples.length - 1, Math.ceil(center + halfWidth));
      let acc = 0;
      let weightSum = 0;

      for (let j = start; j <= end; j++) {
        const dx = j - center;
        const x = 2 * Math.PI * cutoff * dx;
        const sinc = Math.abs(x) < 1e-6 ? 1 : Math.sin(x) / x;
        // Hann window
        const win = 0.5 * (1 + Math.cos((Math.PI * dx) / halfWidth));
        const w = sinc * win;
        acc += samples[j] * w;
        weightSum += w;
      }
      out[i] = weightSum > 1e-8 ? acc / weightSum : 0;
    }
  } else {
    // Upsampling via exact linear interpolation
    for (let i = 0; i < targetLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[Math.min(idx, samples.length - 1)];
      const s1 = samples[Math.min(idx + 1, samples.length - 1)];
      out[i] = s0 + (s1 - s0) * frac;
    }
  }

  return out;
}

/**
 * Resamples mono Float32 audio to 16kHz using browser-native OfflineAudioContext
 * (automatic high-quality anti-aliasing filter across 48kHz iPad, 44.1kHz desktop, and Bluetooth HFP),
 * gracefully falling back to windowed-sinc low-pass JS resampling when OfflineAudioContext is unavailable.
 */
export async function resampleTo16kHz(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = TARGET_ASR_SAMPLE_RATE
): Promise<Float32Array> {
  if (samples.length === 0) return new Float32Array(0);
  if (Math.abs(sourceSampleRate - targetSampleRate) < 10) {
    return new Float32Array(samples);
  }

  const OfflineCtx =
    typeof window !== 'undefined'
      ? window.OfflineAudioContext || (window as any).webkitOfflineAudioContext
      : undefined;

  if (OfflineCtx) {
    try {
      const targetLength = Math.max(1, Math.ceil((samples.length * targetSampleRate) / sourceSampleRate));
      const offlineCtx: OfflineAudioContext = new OfflineCtx(1, targetLength, targetSampleRate);
      const inputBuffer = offlineCtx.createBuffer(1, samples.length, sourceSampleRate);
      inputBuffer.getChannelData(0).set(samples);

      const src = offlineCtx.createBufferSource();
      src.buffer = inputBuffer;
      src.connect(offlineCtx.destination);
      src.start(0);

      const rendered = await offlineCtx.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    } catch {
      // Fall through to pure-JS windowed-sinc fallback
    }
  }

  return resampleLinearLowPassFallback(samples, sourceSampleRate, targetSampleRate);
}

/**
 * Converts mono Float32 samples [-1, 1] into 16-bit Signed Little-Endian PCM bytes.
 */
export function float32ToPcm16Bytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = samples[i] > 1 ? 1 : samples[i] < -1 ? -1 : samples[i];
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, int16)), true);
  }
  return bytes;
}

/**
 * Wraps raw 16-bit Signed Little-Endian Mono PCM bytes in a standard 44-byte RIFF/WAVE header.
 */
export function encodePcm16ToWavBytes(
  pcm16Bytes: Uint8Array,
  sampleRate = TARGET_ASR_SAMPLE_RATE
): Uint8Array {
  const wav = new Uint8Array(44 + pcm16Bytes.byteLength);
  const view = new DataView(wav.buffer);
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) wav[offset + i] = str.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcm16Bytes.byteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, pcm16Bytes.byteLength, true);
  wav.set(pcm16Bytes, 44);
  return wav;
}

/**
 * Full pre-submission speech pipeline shared by BOTH `cloud-proxy` and `gemini` paths:
 * 1) Merge native-rate Float32 chunks
 * 2) Trim excess trailing silence (preserving 180ms tail for final consonants)
 * 3) High-quality anti-aliased resampling to 16kHz (OfflineAudioContext)
 * 4) Safe Peak Normalization (max +12dB, skips pure silence)
 * 5) Cap to maxDurationSec (default 11.8s to stay safely within 12s/500KB gateway limit)
 * 6) Encode PCM16 + standard 44-byte WAV
 */
export async function prepareSpeechTurnAudio(
  floatChunks: readonly Float32Array[],
  sourceSampleRate: number,
  options?: {
    silenceThresholdRms?: number;
    maxDurationSec?: number;
  }
): Promise<PreparedSpeechTurnAudio> {
  const merged = mergeFloat32Chunks(floatChunks);
  const trimmed = trimTrailingSilence(merged, sourceSampleRate, {
    silenceThresholdRms: options?.silenceThresholdRms ?? 0.008,
    tailPadMs: 250,
    minKeepMs: 300,
  });

  const resampled = await resampleTo16kHz(trimmed, sourceSampleRate, TARGET_ASR_SAMPLE_RATE);

  const maxSamples = Math.floor((options?.maxDurationSec ?? 11.5) * TARGET_ASR_SAMPLE_RATE);
  const capped = resampled.length > maxSamples ? resampled.subarray(0, maxSamples) : resampled;

  const { samples: normalized, peakBefore, gainApplied } = safePeakNormalize(capped, {
    targetPeak: 0.85,
    maxGain: 4.0,
    minSpeechPeak: 0.012,
  });

  const pcm16Bytes = float32ToPcm16Bytes(normalized);
  const wavBytes = encodePcm16ToWavBytes(pcm16Bytes, TARGET_ASR_SAMPLE_RATE);
  const durationSec = Number((normalized.length / TARGET_ASR_SAMPLE_RATE).toFixed(2));

  return {
    pcm16Bytes,
    wavBytes,
    durationSec,
    peakBefore: Number(peakBefore.toFixed(4)),
    gainApplied,
  };
}

/**
 * Plays a gentle 120ms ready chime via WebAudio so the student knows the mic is open.
 * Uses the existing shared AudioContext without creating a competing context.
 */
export function playReadyChime(audioCtx: AudioContext | null, destination?: AudioNode | null): Promise<void> {
  return new Promise((resolve) => {
    if (!audioCtx || audioCtx.state !== 'running') {
      resolve();
      return;
    }
    try {
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.12, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

      osc.connect(gain);
      gain.connect(destination || audioCtx.destination);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
        resolve();
      };
      osc.start(now);
      osc.stop(now + 0.13);
    } catch {
      resolve();
    }
  });
}
