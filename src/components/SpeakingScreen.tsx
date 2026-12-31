import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion } from 'motion/react';
import {
  Mic,
  Loader2,
  CheckCircle2,
  Volume2,
  ArrowRight,
  AlertCircle,
  RotateCcw,
  RotateCw,
  Lightbulb,
  SkipForward,
  Trophy,
  Zap,
  X,
  Activity,
  Turtle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TestResult, TeacherStyle, TeacherVoice, SpeakingEngineMode } from '../types';
import {
  startLiveSpeakingSession,
  LiveWordStateMachine,
  LiveWordResult,
  LiveSpeakingSessionHandle,
  BlindGraderOutcome,
  HintSnapshot,
  buildSafeHeardFeedback,
  isPronunciationMatch,
  classifyGeminiError,
  ClassifiedGeminiError,
} from '../services/gemini';
import {
  prepareSpeechTurnAudio,
  encodePcm16ToWavBytes,
  playReadyChime,
} from '../services/audioUtils';
import {
  evaluateSpeechTurn,
  assessWordPronunciation,
  isAcousticPronunciationPass,
  resolveStaticPromptAudioUrl,
  buildSpoilerFreePronunciationLights,
  SpoilerFreeSyllableDot,
  PronunciationDiagnosticResult,
} from '../services/speechBackend';
import { trackSpeakingResult } from '../services/analytics';
import { UnifiedTtsPlayer, resumeAudioContextSafely } from '../services/ttsPlayer';
import { debugLog } from '../services/debugLog';
import { MIC_DEVICE_STORAGE_KEY } from './MicCheckScreen';
import { ApiErrorBanner } from './ApiErrorBanner';

const LIVE_WAVE_MULTIPLIERS = [0.35, 0.6, 0.9, 1.0, 0.85, 0.55, 0.35];
const TEACHER_AUDIO_WATCHDOG_MS = 6500;

// VAD tuning optimized for iPad far-field kids' spelling turns (100ms frames):
// - 2.3s trailing silence allows unhurried thinking between letters on long words (e.g. schedule)
// - 11.5s turn cap stays safely within gateway 12s / 500KB hard cap
const VAD_START_FLOOR_RMS = 0.016;
const VAD_STOP_FLOOR_RMS = 0.011;
const VAD_PRE_ROLL_FRAMES = 5; // 500ms pre-roll prevents clipping opening consonant (S/F/H)
const VAD_ONSET_FRAMES = 2; // 200ms onset confirmation
const VAD_MIN_SPEECH_FRAMES = 5; // 500ms minimum utterance before silence end triggers
const VAD_SILENCE_END_FRAMES = 23; // 2.3s silence cutoff
const VAD_MAX_TURN_FRAMES = 115; // 11.5s hard cap

/**
 * Native-rate Float32 AudioWorklet processor:
 * Captures raw device-rate samples (e.g. 48kHz on iPadOS, 44.1kHz on desktop, 16/24kHz Bluetooth)
 * in 100ms frames without aliased linear downsampling. Resampling to 16kHz happens off-thread via
 * OfflineAudioContext (high-quality anti-aliasing filter) before ASR submission.
 */
const FLOAT32_WORKLET_CODE = `
  class Float32CaptureProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.chunkSize = Math.max(256, Math.round(sampleRate * 0.1));
      this.buffer = new Float32Array(this.chunkSize);
      this.bufferOffset = 0;
      this.sumSquares = 0;
    }

    process(inputs) {
      const input = inputs[0];
      if (!input || input.length === 0) return true;
      const channelData = input[0];
      if (!channelData || channelData.length === 0) return true;

      for (let i = 0; i < channelData.length; i++) {
        const s = channelData[i];
        this.sumSquares += s * s;
        this.buffer[this.bufferOffset++] = s;
        if (this.bufferOffset >= this.chunkSize) {
          const rms = Math.sqrt(this.sumSquares / this.chunkSize);
          const out = this.buffer;
          this.buffer = new Float32Array(this.chunkSize);
          this.bufferOffset = 0;
          this.sumSquares = 0;
          this.port.postMessage({ samples: out.buffer, rms, sampleRate }, [out.buffer]);
        }
      }
      return true;
    }
  }
  registerProcessor('float32-capture-processor', Float32CaptureProcessor);
`;

function shouldReleaseMicBetweenTurns(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const params = new URLSearchParams(window.location.search);
    const flag = (params.get('micRelease') || '').trim().toLowerCase();
    if (flag === '0' || flag === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

interface Props {
  words: Word[];
  onComplete: (results: Partial<TestResult>[]) => void;
  onRestart: () => void;
  onOpenSettings?: () => void;
  teacherStyle: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume: number;
  speakingEngine?: SpeakingEngineMode;
}

interface PronunciationUiState {
  overallScore: number;
  dots: SpoilerFreeSyllableDot[];
}

export function SpeakingScreen({
  words,
  onComplete,
  onRestart,
  onOpenSettings,
  teacherStyle,
  teacherVoice,
  volume,
  speakingEngine = 'gemini',
}: Props) {
  const { t, i18n } = useTranslation();
  const isCloudProxy = speakingEngine === 'cloud-proxy';

  const [isConnecting, setIsConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState<ClassifiedGeminiError | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isWaitingForTeacher, setIsWaitingForTeacher] = useState(true);
  const [isGrading, setIsGrading] = useState(false);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [isAudioBlocked, setIsAudioBlocked] = useState(false);
  const [voiceFallbackNotice, setVoiceFallbackNotice] = useState<string | null>(null);
  const [wordCheckpoints, setWordCheckpoints] = useState<{
    pronounced: boolean;
    spelled: boolean;
  }>({ pronounced: false, spelled: false });
  const [lastHeardInfo, setLastHeardInfo] = useState<{
    word: string;
    letters: string;
  } | null>(null);
  const [activeHint, setActiveHint] = useState<HintSnapshot | null>(null);
  const [turnError, setTurnError] = useState<ClassifiedGeminiError | null>(null);
  const [testFinished, setTestFinished] = useState(false);
  const [allWordsDone, setAllWordsDone] = useState(false);
  const [finalFeedback, setFinalFeedback] = useState('');
  const [finalScore, setFinalScore] = useState(0);
  const [wordResults, setWordResults] = useState<Record<string, LiveWordResult>>({});
  const [helperNotice, setHelperNotice] = useState<string | null>(null);
  const [isSendingHelper, setIsSendingHelper] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    () => localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || ''
  );

  // On-demand spoiler-free pronunciation diagnostics (cloud-proxy mode)
  const [pronunciationUi, setPronunciationUi] = useState<PronunciationUiState | null>(null);
  const [isDiagnosingPronunciation, setIsDiagnosingPronunciation] = useState(false);
  const [isPlayingSlowDemo, setIsPlayingSlowDemo] = useState(false);
  const [hasRecentTurnAudio, setHasRecentTurnAudio] = useState(false);

  // DEV-only 16kHz PCM audio simulator & live transcript inspector
  const [isSimulatingVoice, setIsSimulatingVoice] = useState(false);
  const [mutePhysicalMicInDev, setMutePhysicalMicInDev] = useState(false);
  const [simCustomText, setSimCustomText] = useState('');
  const [devLogs, setDevLogs] = useState<Array<{ role: 'teacher' | 'student' | 'tool'; text: string }>>([]);

  // Session & Audio graph refs
  const sessionRef = useRef<LiveSpeakingSessionHandle | null>(null);
  const cloudStateMachineRef = useRef<LiveWordStateMachine | null>(null);
  const helperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaSourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const silentGainNodeRef = useRef<GainNode | null>(null);
  const isSimulatingAudioRef = useRef<boolean>(false);
  const mutePhysicalMicRef = useRef<boolean>(false);
  const teacherTurnBufRef = useRef<string>('');
  const studentTurnBufRef = useRef<string>('');

  // Local VAD & half-duplex refs (native-rate Float32 chunks)
  const isSpeakingRef = useRef<boolean>(false);
  const isGradingRef = useRef<boolean>(false);
  const waitingForTeacherAudioRef = useRef<boolean>(true);
  const micUnlockAtRef = useRef<number>(0);
  const ambientCooldownUntilRef = useRef<number>(0);
  const preRollChunksRef = useRef<Float32Array[]>([]);
  const recordedChunksRef = useRef<Float32Array[]>([]);
  const capturedSampleRateRef = useRef<number>(16000);
  const isRecordingVoiceRef = useRef<boolean>(false);
  const speechOnsetFramesRef = useRef<number>(0);
  const silenceFramesRef = useRef<number>(0);
  const ambientRmsRef = useRef<number>(0.008);

  // Pronunciation diagnostic & checkpoint tracking refs (in-memory only, cleared on word advance/unmount)
  const pronFailStreakRef = useRef<number>(0);
  const pronouncedDoneRef = useRef<boolean>(false);
  const spelledDoneRef = useRef<boolean>(false);
  const lastTurnWavRef = useRef<{ word: string; wavBytes: Uint8Array } | null>(null);
  const pendingCloudSpeakRef = useRef<{ text: string; staticUrl?: string | null } | null>(null);

  useEffect(() => {
    mutePhysicalMicRef.current = mutePhysicalMicInDev;
  }, [mutePhysicalMicInDev]);

  const nextPlayTimeRef = useRef<number>(0);
  const sourceNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainNodeRef = useRef<GainNode | null>(null);
  const ttsPlayerRef = useRef<UnifiedTtsPlayer | null>(null);
  const volumeRef = useRef<number>(volume);
  const teacherAudioWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playbackEndSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const workletHealthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWorkletFrameAtRef = useRef<number>(0);
  const receivedAudioThisTurnRef = useRef<boolean>(false);
  const expectedTeacherTextRef = useRef<string>('');
  const fallbackTriggeredThisTurnRef = useRef<boolean>(false);

  const wordResultsRef = useRef<Map<string, LiveWordResult>>(new Map());
  const isFinishedRef = useRef<boolean>(false);
  const allWordsDoneRef = useRef<boolean>(false);
  const autoFinishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingTurnCompleteRef = useRef<boolean>(false);

  useEffect(() => {
    volumeRef.current = volume;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume / 100;
    }
    ttsPlayerRef.current?.setVolume(volume);
  }, [volume]);

  const releaseMicTracks = useCallback(() => {
    if (mediaSourceNodeRef.current) {
      try {
        mediaSourceNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      mediaSourceNodeRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const stopMicAndSession = useCallback(
    (closeSessionImmediately = false) => {
      releaseMicTracks();
      if (workletNodeRef.current) {
        try {
          workletNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        workletNodeRef.current = null;
      }
      if (silentGainNodeRef.current) {
        try {
          silentGainNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        silentGainNodeRef.current = null;
      }
      if (closeSessionImmediately && sessionRef.current) {
        try {
          sessionRef.current.close();
        } catch {
          // ignore
        }
        sessionRef.current = null;
      }
    },
    [releaseMicTracks]
  );

  const computeAggregatedScore = useCallback(() => {
    const recorded: LiveWordResult[] = Array.from(wordResultsRef.current.values());
    if (recorded.length === 0) return 0;
    const sum = recorded.reduce((acc, r) => acc + r.score, 0);
    return Math.round(sum / recorded.length);
  }, []);

  const closeSessionGracefullyAfterAudio = useCallback(() => {
    if (!isFinishedRef.current || !sessionRef.current) return;
    if (sourceNodesRef.current.length > 0) return;

    if (closingCloseTimerRef.current) {
      clearTimeout(closingCloseTimerRef.current);
    }
    closingCloseTimerRef.current = setTimeout(() => {
      if (sourceNodesRef.current.length > 0) return;
      if (closingSafetyTimerRef.current) {
        clearTimeout(closingSafetyTimerRef.current);
        closingSafetyTimerRef.current = null;
      }
      if (sessionRef.current) {
        try {
          sessionRef.current.close();
        } catch {
          // ignore
        }
        sessionRef.current = null;
      }
    }, 600);
  }, []);

  const resetLocalRecordingBuffers = useCallback(() => {
    preRollChunksRef.current = [];
    recordedChunksRef.current = [];
    isRecordingVoiceRef.current = false;
    speechOnsetFramesRef.current = 0;
    silenceFramesRef.current = 0;
    setIsRecordingVoice(false);
  }, []);

  const submitCapturedAudioRef = useRef<() => void>(() => {});
  const cloudSpeakAndListenRef = useRef<(text: string, staticUrl?: string | null) => Promise<void>>(
    async () => {}
  );
  const cloudSubmitWavRef = useRef<(wavBytes: Uint8Array) => Promise<void>>(async () => {});
  const cloudPauseMicForDemoRef = useRef<() => void>(() => {});
  const cloudResumeMicAfterDemoRef = useRef<() => Promise<void>>(async () => {});

  const finalizeTest = useCallback(
    (score?: number, feedback?: string) => {
      if (isFinishedRef.current) return;
      isFinishedRef.current = true;
      closingTurnCompleteRef.current = false;
      lastTurnWavRef.current = null;

      if (autoFinishTimerRef.current) {
        clearTimeout(autoFinishTimerRef.current);
        autoFinishTimerRef.current = null;
      }

      const hasRecordedWords = wordResultsRef.current.size > 0;
      const computedScore = hasRecordedWords
        ? computeAggregatedScore()
        : typeof score === 'number' && !Number.isNaN(score)
          ? Math.max(0, Math.min(100, Math.round(score)))
          : 0;
      const computedFeedback =
        feedback && feedback.trim() ? feedback.trim() : t('speaking.auto_finished_feedback');

      setFinalScore(computedScore);
      setFinalFeedback(computedFeedback);
      setTestFinished(true);

      // Stop mic capture immediately, keep Live WebSocket open until closing sentence finishes
      stopMicAndSession(false);

      if (closingSafetyTimerRef.current) {
        clearTimeout(closingSafetyTimerRef.current);
      }
      closingSafetyTimerRef.current = setTimeout(() => {
        if (sessionRef.current) {
          try {
            sessionRef.current.close();
          } catch {
            // ignore
          }
          sessionRef.current = null;
        }
      }, 15000);

      trackSpeakingResult({
        action: 'completed',
        score: computedScore,
        totalWords: words.length,
        teacherStyle,
      });
    },
    [computeAggregatedScore, stopMicAndSession, t, teacherStyle, words.length]
  );

  useEffect(() => {
    if (allWordsDone && !isSpeaking && !testFinished) {
      const timer = setTimeout(() => {
        finalizeTest();
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [allWordsDone, isSpeaking, testFinished, finalizeTest]);

  // Run on-demand spoiler-free pronunciation diagnosis (cloud-proxy mode)
  const runPronunciationDiagnosis = useCallback(async (word: string, wavBytes: Uint8Array) => {
    if (!word || wavBytes.byteLength < 44) return;
    setIsDiagnosingPronunciation(true);
    try {
      const diag = await assessWordPronunciation(wavBytes, word);
      const safeLights = buildSpoilerFreePronunciationLights(diag);
      setPronunciationUi(safeLights);
    } catch (err) {
      debugLog('CloudSpeech', 'Pronunciation diagnosis skipped/failed', {
        error: err instanceof Error ? err.message : String(err),
      }, 'warn');
    } finally {
      setIsDiagnosingPronunciation(false);
    }
  }, []);

  useEffect(() => {
    let isActive = true;
    const releaseMicPerTurn = shouldReleaseMicBetweenTurns();
    isFinishedRef.current = false;
    allWordsDoneRef.current = false;
    wordResultsRef.current = new Map();
    pronFailStreakRef.current = 0;
    pronouncedDoneRef.current = false;
    spelledDoneRef.current = false;
    lastTurnWavRef.current = null;
    pendingCloudSpeakRef.current = null;

    setWordResults({});
    setAllWordsDone(false);
    setTestFinished(false);
    setConnectionError(null);
    setTurnError(null);
    setWordCheckpoints({ pronounced: false, spelled: false });
    setLastHeardInfo(null);
    setActiveHint(null);
    setPronunciationUi(null);
    setHasRecentTurnAudio(false);
    setIsGrading(false);
    setIsWaitingForTeacher(true);
    setIsAudioBlocked(false);
    setVoiceFallbackNotice(null);
    setIsConnecting(true);
    setDevLogs([]);
    teacherTurnBufRef.current = '';
    studentTurnBufRef.current = '';
    isSpeakingRef.current = false;
    isGradingRef.current = false;
    waitingForTeacherAudioRef.current = true;
    receivedAudioThisTurnRef.current = false;
    expectedTeacherTextRef.current = '';
    fallbackTriggeredThisTurnRef.current = false;
    micUnlockAtRef.current = 0;
    ambientCooldownUntilRef.current = 0;
    ambientRmsRef.current = 0.008;
    resetLocalRecordingBuffers();

    const clearTeacherAudioWatchdog = () => {
      if (teacherAudioWatchdogRef.current) {
        clearTimeout(teacherAudioWatchdogRef.current);
        teacherAudioWatchdogRef.current = null;
      }
    };

    const clearPlaybackEndSafetyTimer = () => {
      if (playbackEndSafetyTimerRef.current) {
        clearTimeout(playbackEndSafetyTimerRef.current);
        playbackEndSafetyTimerRef.current = null;
      }
    };

    const clearWorkletHealthTimer = () => {
      if (workletHealthTimerRef.current) {
        clearTimeout(workletHealthTimerRef.current);
        workletHealthTimerRef.current = null;
      }
    };

    const scheduleWorkletHealthCheck = () => {
      clearWorkletHealthTimer();
      workletHealthTimerRef.current = setTimeout(() => {
        if (
          !isActive ||
          isFinishedRef.current ||
          isSpeakingRef.current ||
          waitingForTeacherAudioRef.current ||
          isGradingRef.current ||
          allWordsDoneRef.current
        ) {
          return;
        }
        const elapsedSinceFrame = Date.now() - lastWorkletFrameAtRef.current;
        const ctx = audioContextRef.current;
        if (elapsedSinceFrame > 1800) {
          debugLog('Live', 'AudioWorklet frame stall detected while listening', {
            elapsedSinceFrame,
            ctxState: ctx?.state || 'none',
            sampleRate: ctx?.sampleRate,
          }, 'warn');
          if (ctx && (ctx.state as string) !== 'running' && (ctx.state as string) !== 'closed') {
            ctx.resume().catch(() => {});
          }
        }
      }, 2200);
    };

    const applyGradedOutcomeToUi = (outcome: BlindGraderOutcome) => {
      debugLog('Live', 'Student speech graded', {
        engine: speakingEngine,
        verdict: outcome.verdict,
        heardWord: outcome.heardWord,
        heardLetters: outcome.heardLetters,
        advanced: outcome.advancedWord,
      });

      if (outcome.advancedWord) {
        pronFailStreakRef.current = 0;
        pronouncedDoneRef.current = false;
        spelledDoneRef.current = false;
        lastTurnWavRef.current = null;
        setHasRecentTurnAudio(false);
        setPronunciationUi(null);
        setWordCheckpoints({ pronounced: false, spelled: false });
        setLastHeardInfo(null);
        setActiveHint(null);
      } else {
        if (outcome.hintInfo) {
          setActiveHint(outcome.hintInfo);
        }
        const targetWord = outcome.currentWord?.word || '';
        const safe = buildSafeHeardFeedback(outcome, targetWord);
        pronouncedDoneRef.current = safe.pronouncedDone;
        spelledDoneRef.current = safe.spelledDone;
        setWordCheckpoints({
          pronounced: safe.pronouncedDone,
          spelled: safe.spelledDone,
        });
        if (safe.safeHeardWord || safe.safeHeardLetters) {
          setLastHeardInfo({
            word: safe.safeHeardWord,
            letters: safe.safeHeardLetters,
          });
        } else {
          setLastHeardInfo(null);
        }

        // Track consecutive pronunciation misses for on-demand Azure Pronunciation Assessment
        if (safe.pronouncedDone) {
          pronFailStreakRef.current = 0;
        } else if (outcome.verdict === 'wrong_word' || outcome.verdict === 'need_pronunciation') {
          pronFailStreakRef.current += 1;
        }
      }
    };

    const recordCompletedWord = (result: LiveWordResult, completedCount: number, totalCount: number) => {
      if (!isActive || isFinishedRef.current) return;
      wordResultsRef.current.set(result.word.toLowerCase(), result);
      setWordResults((prev) => ({
        ...prev,
        [result.word.toLowerCase()]: result,
      }));
      if (import.meta.env.DEV) {
        setDevLogs((prev) => [
          ...prev.slice(-24),
          {
            role: 'tool',
            text: `recordWordResult(${result.word}, passed=${result.passed}, score=${result.score}, feedback="${result.feedback}") [${completedCount}/${totalCount}]`,
          },
        ]);
      }

      if (completedCount >= totalCount && !allWordsDoneRef.current) {
        allWordsDoneRef.current = true;
        setAllWordsDone(true);
        autoFinishTimerRef.current = setTimeout(() => {
          if (isActive && !isFinishedRef.current) {
            finalizeTest();
          }
        }, 8000);
      }
    };

    const acquireMicStream = async (preferredDeviceId?: string): Promise<MediaStream> => {
      const savedDeviceId = preferredDeviceId ?? (localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || '');
      const baseAudioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      };
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: savedDeviceId
            ? { ...baseAudioConstraints, deviceId: { ideal: savedDeviceId } }
            : baseAudioConstraints,
        });
      } catch {
        return await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    };

    const attachMicStreamToWorklet = (stream: MediaStream, audioCtx: AudioContext, workletNode: AudioWorkletNode) => {
      if (mediaSourceNodeRef.current) {
        try {
          mediaSourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = stream;
      const source = audioCtx.createMediaStreamSource(stream);
      mediaSourceNodeRef.current = source;
      source.connect(workletNode);
      capturedSampleRateRef.current = audioCtx.sampleRate || 48000;
      lastWorkletFrameAtRef.current = Date.now();
    };

    const setupSharedAudioGraph = async (): Promise<{
      audioCtx: AudioContext;
      mainGainNode: GainNode;
      workletNode: AudioWorkletNode;
      ttsPlayer: UnifiedTtsPlayer;
    }> => {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx: AudioContext = new AudioCtx();
      audioContextRef.current = audioCtx;
      capturedSampleRateRef.current = audioCtx.sampleRate || 48000;

      audioCtx.onstatechange = () => {
        const state = audioCtx.state as string;
        debugLog('Live', 'AudioContext statechange', { state, engine: speakingEngine });
        if (isActive && state !== 'running' && state !== 'closed') {
          audioCtx.resume().catch(() => {});
        }
      };

      const mainGainNode = audioCtx.createGain();
      mainGainNode.gain.value = volumeRef.current / 100;
      mainGainNode.connect(audioCtx.destination);
      gainNodeRef.current = mainGainNode;

      // Single shared UnifiedTtsPlayer bound to this exact AudioContext (zero competing AudioContexts on iPad!)
      const ttsPlayer = new UnifiedTtsPlayer({ audioContext: audioCtx, gainNode: mainGainNode });
      ttsPlayer.setVolume(volumeRef.current);
      ttsPlayerRef.current = ttsPlayer;

      if ((audioCtx.state as string) !== 'running') {
        const resumed = await resumeAudioContextSafely(audioCtx, 1200);
        debugLog('Live', 'AudioContext initial resume', {
          resumed,
          state: audioCtx.state,
          sampleRate: audioCtx.sampleRate,
          engine: speakingEngine,
        });
        if (!resumed && isActive) {
          setIsAudioBlocked(true);
        }
      } else {
        debugLog('Live', 'AudioContext running', { sampleRate: audioCtx.sampleRate, engine: speakingEngine });
      }

      const blob = new Blob([FLOAT32_WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);

      const workletNode = new AudioWorkletNode(audioCtx, 'float32-capture-processor');
      workletNodeRef.current = workletNode;
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      silentGainNodeRef.current = silentGain;
      workletNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      return { audioCtx, mainGainNode, workletNode, ttsPlayer };
    };

    const bindWorkletVadHandler = (workletNode: AudioWorkletNode, onFlush: () => Promise<void>) => {
      workletNode.port.onmessage = (e) => {
        if (!isActive || isFinishedRef.current) return;
        lastWorkletFrameAtRef.current = Date.now();
        const payload = e.data as { samples: ArrayBuffer; rms: number; sampleRate?: number };
        const rms = payload.rms || 0;
        if (payload.sampleRate && payload.sampleRate > 0) {
          capturedSampleRateRef.current = payload.sampleRate;
        }

        const now = Date.now();
        const micGated =
          isSpeakingRef.current ||
          isGradingRef.current ||
          waitingForTeacherAudioRef.current ||
          allWordsDoneRef.current ||
          isSimulatingAudioRef.current ||
          mutePhysicalMicRef.current ||
          now < micUnlockAtRef.current;

        if (micGated) {
          setMicLevel(0);
          if (isRecordingVoiceRef.current) {
            resetLocalRecordingBuffers();
          }
          return;
        }

        const nextLevel = Math.min(100, Math.round(Math.sqrt(rms) * 180));
        setMicLevel(nextLevel);

        const frame = new Float32Array(payload.samples);
        const startThreshold = Math.max(VAD_START_FLOOR_RMS, ambientRmsRef.current * 2.2);
        const stopThreshold = Math.max(VAD_STOP_FLOOR_RMS, ambientRmsRef.current * 1.45);

        if (!isRecordingVoiceRef.current) {
          // Only update ambient floor AFTER post-playback acoustic decay cooldown expires
          if (now >= ambientCooldownUntilRef.current && rms < startThreshold) {
            ambientRmsRef.current = Math.min(
              0.028,
              Math.max(0.005, ambientRmsRef.current * 0.92 + rms * 0.08)
            );
          }

          // Keep 500ms pre-roll so the first syllable / letter (S/F/H) is never clipped
          preRollChunksRef.current.push(frame);
          if (preRollChunksRef.current.length > VAD_PRE_ROLL_FRAMES) {
            preRollChunksRef.current.shift();
          }

          if (rms >= startThreshold) {
            speechOnsetFramesRef.current += 1;
            if (speechOnsetFramesRef.current >= VAD_ONSET_FRAMES) {
              isRecordingVoiceRef.current = true;
              silenceFramesRef.current = 0;
              recordedChunksRef.current = [...preRollChunksRef.current];
              preRollChunksRef.current = [];
              setIsRecordingVoice(true);
              debugLog('Live', 'VAD speech onset detected', {
                rms: Number(rms.toFixed(4)),
                ambientRms: Number(ambientRmsRef.current.toFixed(4)),
                startThreshold: Number(startThreshold.toFixed(4)),
              });
            }
          } else {
            speechOnsetFramesRef.current = 0;
          }
        } else {
          recordedChunksRef.current.push(frame);
          if (rms < stopThreshold) {
            silenceFramesRef.current += 1;
          } else {
            silenceFramesRef.current = 0;
          }

          // Auto-submit after 2.3s silence (allows kids unhurried spelling pauses) or 11.5s cap
          const enoughSpeech = recordedChunksRef.current.length >= VAD_MIN_SPEECH_FRAMES;
          const reachedSilenceEnd = enoughSpeech && silenceFramesRef.current >= VAD_SILENCE_END_FRAMES;
          const reachedMaxTurn = recordedChunksRef.current.length >= VAD_MAX_TURN_FRAMES;
          if (reachedSilenceEnd || reachedMaxTurn) {
            void onFlush();
          }
        }
      };
    };

    const handleVisibilityChange = () => {
      if (!isActive || document.visibilityState !== 'visible') return;
      const ctx = audioContextRef.current;
      if (ctx && (ctx.state as string) !== 'running' && (ctx.state as string) !== 'closed') {
        ctx.resume().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // =========================================================================
    // PATH A: CLOUD SPEECH GATEWAY (True Half-Duplex MP3 + Groq ASR + Azure PA)
    // =========================================================================
    const initCloudProxySession = async () => {
      try {
        debugLog('CloudSpeech', 'initCloudProxySession start', {
          wordCount: words.length,
          lang: i18n.language,
          releaseMicPerTurn,
        });

        // 1. Verify mic permission upfront & enumerate devices (then release immediately in half-duplex mode)
        const initialStream = await acquireMicStream();
        if (!isActive) {
          initialStream.getTracks().forEach((track) => track.stop());
          return;
        }
        const activeDeviceId = initialStream.getTracks()[0]?.getSettings().deviceId || '';
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
          localStorage.setItem(MIC_DEVICE_STORAGE_KEY, activeDeviceId);
        }
        navigator.mediaDevices
          .enumerateDevices()
          .then((allDevices) => {
            if (!isActive) return;
            setDevices(allDevices.filter((d) => d.kind === 'audioinput'));
          })
          .catch(() => {});

        const { audioCtx, mainGainNode, workletNode, ttsPlayer } = await setupSharedAudioGraph();
        if (!isActive) {
          initialStream.getTracks().forEach((track) => track.stop());
          return;
        }

        if (releaseMicPerTurn) {
          // Immediately release mic tracks while Teacher plays opening prompt so iPad exits PlayAndRecord!
          initialStream.getTracks().forEach((track) => track.stop());
        } else {
          attachMicStreamToWorklet(initialStream, audioCtx, workletNode);
        }

        const stateMachine = new LiveWordStateMachine(words, i18n.language);
        cloudStateMachineRef.current = stateMachine;

        const openStudentMicForTurn = async () => {
          if (!isActive || isFinishedRef.current || allWordsDoneRef.current) return;
          try {
            await playReadyChime(audioCtx, mainGainNode);
            if (!isActive || isFinishedRef.current || allWordsDoneRef.current) return;

            if (releaseMicPerTurn || !mediaStreamRef.current) {
              const stream = await acquireMicStream();
              if (!isActive || isFinishedRef.current || isSpeakingRef.current || isGradingRef.current) {
                stream.getTracks().forEach((track) => track.stop());
                return;
              }
              attachMicStreamToWorklet(stream, audioCtx, workletNode);
            }
            if ((audioCtx.state as string) !== 'running' && (audioCtx.state as string) !== 'closed') {
              await resumeAudioContextSafely(audioCtx, 800);
            }

            waitingForTeacherAudioRef.current = false;
            setIsWaitingForTeacher(false);
            isSpeakingRef.current = false;
            setIsSpeaking(false);
            resetLocalRecordingBuffers();
            // Short 150ms hardware warm-up gate (prevents click transient) + 950ms ambient noise cooldown
            micUnlockAtRef.current = Date.now() + (releaseMicPerTurn ? 150 : 350);
            ambientCooldownUntilRef.current = Date.now() + 950;
            scheduleWorkletHealthCheck();
          } catch (err) {
            if (!isActive) return;
            debugLog('CloudSpeech', 'Failed to re-acquire mic for student turn', {
              error: err instanceof Error ? err.message : String(err),
            }, 'error');
            setTurnError(classifyGeminiError(err));
            waitingForTeacherAudioRef.current = false;
            setIsWaitingForTeacher(false);
          }
        };

        const speakTeacherAndOpenMic = async (text: string, staticUrl?: string | null) => {
          if (!isActive) return;
          clearWorkletHealthTimer();
          resetLocalRecordingBuffers();
          pendingCloudSpeakRef.current = { text, staticUrl };

          // Strictly close mic tracks before playback in half-duplex mode
          if (releaseMicPerTurn) {
            releaseMicTracks();
          }

          waitingForTeacherAudioRef.current = true;
          setIsWaitingForTeacher(true);
          setVoiceFallbackNotice(null);

          if (import.meta.env.DEV) {
            setDevLogs((prev) => [...prev.slice(-24), { role: 'teacher', text }]);
          }

          let wasBlocked = false;
          const played = await ttsPlayer.playCloudTts({
            text,
            lang: i18n.language,
            teacherStyle,
            volume: volumeRef.current,
            staticUrl,
            onLoadingChange: (loading) => {
              if (!isActive) return;
              if (loading) setIsWaitingForTeacher(true);
            },
            onPlayingChange: (playing) => {
              if (!isActive) return;
              isSpeakingRef.current = playing;
              setIsSpeaking(playing);
              if (playing) {
                setIsWaitingForTeacher(false);
                setIsAudioBlocked(false);
              }
            },
            onAudioBlocked: () => {
              wasBlocked = true;
              if (isActive) {
                setIsAudioBlocked(true);
                setIsWaitingForTeacher(false);
              }
            },
          });

          if (!isActive) return;

          if (wasBlocked) {
            // Wait for user to tap "Enable teacher audio" button so WebKit unlocks synchronously
            return;
          }

          if (!played && !isFinishedRef.current) {
            setVoiceFallbackNotice(t('speaking.voice_fallback_notice'));
          }

          if (!isFinishedRef.current && !allWordsDoneRef.current) {
            await openStudentMicForTurn();
          } else {
            waitingForTeacherAudioRef.current = false;
            setIsWaitingForTeacher(false);
            isSpeakingRef.current = false;
            setIsSpeaking(false);
          }
        };

        const submitWavToCloudGateway = async (wavBytes: Uint8Array) => {
          if (!isActive || isFinishedRef.current || allWordsDoneRef.current || isGradingRef.current) {
            return;
          }
          const activeWordBefore = stateMachine.getCurrentWord();
          if (!activeWordBefore) return;

          if (releaseMicPerTurn) {
            releaseMicTracks();
          }

          isGradingRef.current = true;
          setIsGrading(true);
          waitingForTeacherAudioRef.current = true;
          setIsWaitingForTeacher(true);
          setTurnError(null);

          try {
            lastTurnWavRef.current = { word: activeWordBefore.word, wavBytes };
            setHasRecentTurnAudio(true);

            const asr = await evaluateSpeechTurn(wavBytes);
            if (!isActive || isFinishedRef.current) return;

            // Acoustic Pronunciation Rescue (cloud-proxy mode):
            // Blind Whisper has zero target-word bias, so slight child/ESL accents on isolated words
            // (e.g. "ruler"->"roller", "book"->"vogue") can miss exact text match.
            // When pronunciation hasn't passed yet and the student attempted speech, verify acoustically
            // with Azure Pronunciation Assessment while keeping spelling 100% blind and strict!
            let effectiveHeardWord = asr.heardWord;
            let inlinePronDiag: PronunciationDiagnosticResult | null = null;
            const shouldCheckAcousticPron =
              !pronouncedDoneRef.current &&
              !isPronunciationMatch(asr.heardWord, activeWordBefore.word) &&
              (Boolean(asr.heardWord) || (spelledDoneRef.current && !asr.heardLetters));

            if (shouldCheckAcousticPron) {
              try {
                inlinePronDiag = await assessWordPronunciation(wavBytes, activeWordBefore.word);
                if (!isActive || isFinishedRef.current) return;
                if (isAcousticPronunciationPass(inlinePronDiag)) {
                  effectiveHeardWord = activeWordBefore.word;
                  debugLog('CloudSpeech', 'Acoustic pronunciation rescue passed', {
                    overallScore: inlinePronDiag.overallScore,
                    accuracyScore: inlinePronDiag.accuracyScore,
                    completenessScore: inlinePronDiag.completenessScore,
                  });
                }
              } catch (diagErr) {
                debugLog('CloudSpeech', 'Acoustic pronunciation rescue unavailable', {
                  error: diagErr instanceof Error ? diagErr.message : String(diagErr),
                }, 'warn');
              }
            }

            if (asr.rawTranscript) {
              stateMachine.appendInputTranscript(asr.rawTranscript);
              if (import.meta.env.DEV) {
                setDevLogs((prev) => [
                  ...prev.slice(-24),
                  {
                    role: 'student',
                    text: `${asr.rawTranscript} => [${effectiveHeardWord || '-'} | ${asr.heardLetters || '-'}] (${asr.providerUsed}, ${asr.latencyMs}ms${inlinePronDiag ? `, pron=${inlinePronDiag.overallScore}` : ''})`,
                  },
                ]);
              }
            }

            const outcome = stateMachine.submitStudentSpeech({
              heardWord: effectiveHeardWord,
              heardLetters: asr.heardLetters,
            });

            applyGradedOutcomeToUi(outcome);

            if (outcome.advancedWord && outcome.recordedResult) {
              recordCompletedWord(outcome.recordedResult, outcome.completedCount, outcome.totalCount);
            }

            // Surface spoiler-free syllable traffic lights immediately if acoustic check showed low score,
            // or trigger on-demand after 2 consecutive pronunciation misses
            if (!outcome.advancedWord) {
              if (inlinePronDiag && !isAcousticPronunciationPass(inlinePronDiag)) {
                setPronunciationUi(buildSpoilerFreePronunciationLights(inlinePronDiag));
              } else if (pronFailStreakRef.current >= 2 && activeWordBefore.word && !inlinePronDiag) {
                void runPronunciationDiagnosis(activeWordBefore.word, wavBytes);
              }
            }

            isGradingRef.current = false;
            setIsGrading(false);

            const staticUrl = resolveStaticPromptAudioUrl(outcome.verdict, i18n.language);
            if (outcome.allCompleted) {
              finalizeTest(outcome.averageScore, outcome.speakText);
            }
            await speakTeacherAndOpenMic(outcome.speakText, staticUrl);
          } catch (err) {
            if (!isActive || isFinishedRef.current) return;
            debugLog('CloudSpeech', 'submitWavToCloudGateway failed', {
              error: err instanceof Error ? err.message : String(err),
            }, 'error');
            setTurnError(classifyGeminiError(err));
            isGradingRef.current = false;
            setIsGrading(false);
            await openStudentMicForTurn();
          } finally {
            if (isActive && isGradingRef.current) {
              isGradingRef.current = false;
              setIsGrading(false);
            }
          }
        };

        const flushCloudRecording = async () => {
          if (
            !isActive ||
            isFinishedRef.current ||
            allWordsDoneRef.current ||
            isGradingRef.current
          ) {
            resetLocalRecordingBuffers();
            return;
          }
          const chunks = recordedChunksRef.current;
          resetLocalRecordingBuffers();
          if (chunks.length < 3) return; // < 300ms blip

          const prepared = await prepareSpeechTurnAudio(chunks, capturedSampleRateRef.current);
          debugLog('CloudSpeech', 'Prepared student WAV turn', {
            durationSec: prepared.durationSec,
            wavBytes: prepared.wavBytes.byteLength,
            peakBefore: prepared.peakBefore,
            gainApplied: prepared.gainApplied,
            sourceRate: capturedSampleRateRef.current,
          });
          await submitWavToCloudGateway(prepared.wavBytes);
        };

        submitCapturedAudioRef.current = () => {
          void flushCloudRecording();
        };
        cloudSpeakAndListenRef.current = speakTeacherAndOpenMic;
        cloudSubmitWavRef.current = submitWavToCloudGateway;
        cloudPauseMicForDemoRef.current = () => {
          clearWorkletHealthTimer();
          resetLocalRecordingBuffers();
          waitingForTeacherAudioRef.current = true;
          if (releaseMicPerTurn) releaseMicTracks();
        };
        cloudResumeMicAfterDemoRef.current = async () => {
          if (!isActive || isFinishedRef.current || allWordsDoneRef.current) return;
          await openStudentMicForTurn();
        };

        bindWorkletVadHandler(workletNode, flushCloudRecording);

        setIsConnecting(false);
        trackSpeakingResult({
          action: 'connected',
          totalWords: words.length,
          teacherStyle,
        });

        await speakTeacherAndOpenMic(stateMachine.getOpeningSpeakText());
      } catch (error) {
        if (!isActive) return;
        console.error('Failed to initialize cloud speech session:', error);
        setConnectionError(classifyGeminiError(error));
        setIsConnecting(false);
        trackSpeakingResult({
          action: 'error',
          totalWords: words.length,
          teacherStyle,
        });
      }
    };

    // =========================================================================
    // PATH B: GEMINI LIVE (Original Architecture + Upgraded Resampling & VAD)
    // =========================================================================
    const initGeminiLiveSession = async () => {
      try {
        debugLog('Live', 'initLiveSession start', { wordCount: words.length, lang: i18n.language });
        const stream = await acquireMicStream();
        if (!isActive) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        const activeDeviceId = stream.getTracks()[0]?.getSettings().deviceId || '';
        debugLog('Live', 'Mic acquired', {
          trackSettings: stream.getTracks()[0]?.getSettings?.(),
        });
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
          localStorage.setItem(MIC_DEVICE_STORAGE_KEY, activeDeviceId);
        }
        navigator.mediaDevices
          .enumerateDevices()
          .then((allDevices) => {
            if (!isActive) return;
            setDevices(allDevices.filter((d) => d.kind === 'audioinput'));
          })
          .catch(() => {});

        const { audioCtx, workletNode, ttsPlayer } = await setupSharedAudioGraph();
        if (!isActive) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        attachMicStreamToWorklet(stream, audioCtx, workletNode);

        const schedulePlaybackEndSafetyTimer = () => {
          clearPlaybackEndSafetyTimer();
          if (!audioCtx || (audioCtx.state as string) === 'closed') return;
          const remainingMs = Math.max(0, (nextPlayTimeRef.current - audioCtx.currentTime) * 1000);
          const graceMs = waitingForTeacherAudioRef.current ? 3000 : 1200;
          playbackEndSafetyTimerRef.current = setTimeout(() => {
            if (!isActive) return;
            const stillBlocked =
              sourceNodesRef.current.length > 0 ||
              isSpeakingRef.current ||
              waitingForTeacherAudioRef.current;
            if (stillBlocked) {
              debugLog('Live', 'Playback safety timer forced mic unlock (onended or turnComplete missed)', {
                staleNodes: sourceNodesRef.current.length,
                wasWaitingTurnComplete: waitingForTeacherAudioRef.current,
                ctxState: audioCtx.state,
                currentTime: Number(audioCtx.currentTime.toFixed(2)),
                nextPlayTime: Number(nextPlayTimeRef.current.toFixed(2)),
              }, 'warn');
              sourceNodesRef.current.forEach((node) => {
                try {
                  node.onended = null;
                  node.stop();
                } catch {
                  // ignore
                }
              });
              sourceNodesRef.current = [];
              waitingForTeacherAudioRef.current = false;
              setIsWaitingForTeacher(false);
              isSpeakingRef.current = false;
              setIsSpeaking(false);
              micUnlockAtRef.current = Date.now() + 400;
              ambientCooldownUntilRef.current = Date.now() + 1200;
              if (isFinishedRef.current && closingTurnCompleteRef.current) {
                closeSessionGracefullyAfterAudio();
              } else {
                scheduleWorkletHealthCheck();
              }
            }
          }, Math.ceil(remainingMs) + graceMs);
        };

        const unlockMicAfterTeacher = () => {
          clearPlaybackEndSafetyTimer();
          waitingForTeacherAudioRef.current = false;
          setIsWaitingForTeacher(false);
          isSpeakingRef.current = false;
          setIsSpeaking(false);
          micUnlockAtRef.current = Date.now() + 400;
          ambientCooldownUntilRef.current = Date.now() + 1200;
          debugLog('Live', 'Mic unlocked for student turn', {
            ctxState: audioContextRef.current?.state || 'none',
          });
          if (isFinishedRef.current) {
            closingTurnCompleteRef.current = true;
            if (sourceNodesRef.current.length === 0) {
              closeSessionGracefullyAfterAudio();
            }
          } else {
            scheduleWorkletHealthCheck();
          }
        };

        const playFallbackTeacherVoice = (text: string, reason: 'silence' | 'leak') => {
          if (!isActive || !text.trim() || fallbackTriggeredThisTurnRef.current) return;
          fallbackTriggeredThisTurnRef.current = true;
          clearTeacherAudioWatchdog();
          setVoiceFallbackNotice(
            reason === 'leak' ? t('speaking.leak_guard_notice') : t('speaking.voice_fallback_notice')
          );

          let startedPlaying = false;
          void ttsPlayer
            .play({
              text,
              lang: i18n.language,
              audioEngine: 'browser',
              teacherStyle,
              teacherVoice,
              volume: volumeRef.current,
              onPlayingChange: (playing) => {
                if (!isActive) return;
                if (playing) {
                  startedPlaying = true;
                  isSpeakingRef.current = true;
                  setIsSpeaking(true);
                  setIsWaitingForTeacher(false);
                } else if (startedPlaying) {
                  unlockMicAfterTeacher();
                }
              },
              onNoBrowserVoice: () => {
                if (!isActive) return;
                unlockMicAfterTeacher();
              },
            })
            .then(() => {
              if (!isActive) return;
              if (!startedPlaying) {
                unlockMicAfterTeacher();
              }
            })
            .catch(() => {
              if (!isActive) return;
              unlockMicAfterTeacher();
            });
        };

        const interruptAudioPlayback = () => {
          clearPlaybackEndSafetyTimer();
          ttsPlayerRef.current?.stop();
          sourceNodesRef.current.forEach((source) => {
            try {
              source.onended = null;
              source.stop();
            } catch {
              // ignore
            }
          });
          sourceNodesRef.current = [];
          if (audioContextRef.current) {
            nextPlayTimeRef.current = audioContextRef.current.currentTime;
          }
          isSpeakingRef.current = false;
          setIsSpeaking(false);
        };

        const playAudioChunk = (base64Audio: string) => {
          if (!audioCtx || (audioCtx.state as string) === 'closed') return;

          if ((audioCtx.state as string) !== 'running') {
            audioCtx
              .resume()
              .then(() => {
                if (isActive && (audioCtx.state as string) === 'running') {
                  setIsAudioBlocked(false);
                }
              })
              .catch(() => {
                if (isActive) setIsAudioBlocked(true);
              });
          }

          const contextRunning = (audioCtx.state as string) === 'running';
          if (contextRunning) {
            setIsAudioBlocked(false);
            isSpeakingRef.current = true;
            setIsSpeaking(true);
            setIsWaitingForTeacher(false);
          } else {
            setIsAudioBlocked(true);
            // Do not queue AudioBufferSourceNodes into a frozen/suspended AudioContext
            return;
          }

          if (isRecordingVoiceRef.current || recordedChunksRef.current.length > 0) {
            resetLocalRecordingBuffers();
          }

          const binaryString = window.atob(base64Audio);
          const len = binaryString.length;
          const bytes = new Uint8Array(len);
          for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }
          const int16Array = new Int16Array(bytes.buffer);
          const float32Array = new Float32Array(int16Array.length);
          for (let i = 0; i < int16Array.length; i++) {
            float32Array[i] = int16Array[i] / 32768.0;
          }

          const audioBuffer = audioCtx.createBuffer(1, float32Array.length, 24000);
          audioBuffer.getChannelData(0).set(float32Array);

          const source = audioCtx.createBufferSource();
          source.buffer = audioBuffer;

          if (gainNodeRef.current) {
            source.connect(gainNodeRef.current);
          } else {
            source.connect(audioCtx.destination);
          }

          const currentTime = audioCtx.currentTime;
          const startTime = Math.max(currentTime, nextPlayTimeRef.current);

          source.onended = () => {
            sourceNodesRef.current = sourceNodesRef.current.filter((n) => n !== source);
            if (sourceNodesRef.current.length === 0) {
              isSpeakingRef.current = false;
              setIsSpeaking(false);
              micUnlockAtRef.current = Date.now() + 400;
              ambientCooldownUntilRef.current = Date.now() + 1200;
              debugLog('Live', 'Teacher audio playback ended cleanly', {
                waitingForTeacher: waitingForTeacherAudioRef.current,
                ctxState: audioCtx.state,
              });
              if (isFinishedRef.current && closingTurnCompleteRef.current) {
                clearPlaybackEndSafetyTimer();
                closeSessionGracefullyAfterAudio();
              } else if (waitingForTeacherAudioRef.current) {
                setIsWaitingForTeacher(true);
                schedulePlaybackEndSafetyTimer();
              } else {
                clearPlaybackEndSafetyTimer();
                scheduleWorkletHealthCheck();
              }
            }
          };

          sourceNodesRef.current.push(source);
          source.start(startTime);
          nextPlayTimeRef.current = startTime + audioBuffer.duration;
          schedulePlaybackEndSafetyTimer();
        };

        const flushGeminiRecording = async () => {
          const activeSession = sessionRef.current;
          if (
            !activeSession ||
            !isActive ||
            isFinishedRef.current ||
            allWordsDoneRef.current ||
            isGradingRef.current
          ) {
            resetLocalRecordingBuffers();
            return;
          }
          const chunks = recordedChunksRef.current;
          resetLocalRecordingBuffers();
          if (chunks.length < 3) return;

          const prepared = await prepareSpeechTurnAudio(chunks, capturedSampleRateRef.current);
          debugLog('Live', 'Submitting anti-aliased student audio turn', {
            chunks: chunks.length,
            durationSec: prepared.durationSec,
            bytes: prepared.pcm16Bytes.byteLength,
            peakBefore: prepared.peakBefore,
            gainApplied: prepared.gainApplied,
            ctxState: audioContextRef.current?.state || 'none',
          });
          setTurnError(null);
          try {
            await activeSession.submitAudioTurn(prepared.pcm16Bytes, 16000);
          } catch (err) {
            if (!isActive || isFinishedRef.current) return;
            console.error('Failed to grade student audio turn:', err);
            debugLog('Live', 'submitAudioTurn failed', {
              error: err instanceof Error ? err.message : String(err),
            }, 'error');
            setTurnError(classifyGeminiError(err));
            clearTeacherAudioWatchdog();
            clearPlaybackEndSafetyTimer();
            waitingForTeacherAudioRef.current = false;
            setIsWaitingForTeacher(false);
          }
        };

        submitCapturedAudioRef.current = () => {
          void flushGeminiRecording();
        };

        bindWorkletVadHandler(workletNode, flushGeminiRecording);

        const sessionPromise = startLiveSpeakingSession(
          words,
          teacherStyle,
          i18n.language,
          {
            onTeacherPromptSent: ({ text }) => {
              if (!isActive) return;
              clearTeacherAudioWatchdog();
              clearPlaybackEndSafetyTimer();
              clearWorkletHealthTimer();
              ttsPlayerRef.current?.stop();
              receivedAudioThisTurnRef.current = false;
              fallbackTriggeredThisTurnRef.current = false;
              expectedTeacherTextRef.current = text;
              waitingForTeacherAudioRef.current = true;
              setIsWaitingForTeacher(true);
              debugLog('Live', 'Teacher prompt sent', { textLen: text.length });
              teacherAudioWatchdogRef.current = setTimeout(() => {
                if (!isActive || receivedAudioThisTurnRef.current) return;
                if (waitingForTeacherAudioRef.current && expectedTeacherTextRef.current) {
                  console.warn('Gemini Live audio stalled; falling back to local TTS voice.');
                  playFallbackTeacherVoice(expectedTeacherTextRef.current, 'silence');
                }
              }, TEACHER_AUDIO_WATCHDOG_MS);
            },
            onAnswerLeakBlocked: ({ expectedText, targetWord }) => {
              if (!isActive) return;
              debugLog('Live', 'Blocked Live answer leak', { targetWord }, 'warn');
              clearTeacherAudioWatchdog();
              interruptAudioPlayback();
              playFallbackTeacherVoice(expectedText, 'leak');
            },
            onAudioData: (base64Audio) => {
              if (!isActive) return;
              if (!receivedAudioThisTurnRef.current) {
                debugLog('Live', 'First Live audio chunk received', {
                  ctxState: audioContextRef.current?.state || 'none',
                  chunkBytes: base64Audio.length,
                });
              }
              receivedAudioThisTurnRef.current = true;
              clearTeacherAudioWatchdog();
              setVoiceFallbackNotice(null);
              playAudioChunk(base64Audio);
            },
            onInterrupted: () => {
              if (!isActive) return;
              interruptAudioPlayback();
            },
            onGradingStateChange: (grading) => {
              if (!isActive) return;
              isGradingRef.current = grading;
              setIsGrading(grading);
              if (grading) {
                waitingForTeacherAudioRef.current = true;
                setIsWaitingForTeacher(true);
                resetLocalRecordingBuffers();
              }
            },
            onSpeechGraded: (outcome: BlindGraderOutcome) => {
              if (!isActive) return;
              waitingForTeacherAudioRef.current = true;
              setIsWaitingForTeacher(true);
              applyGradedOutcomeToUi(outcome);
            },
            onWordResult: (result, completedCount, totalCount) => {
              recordCompletedWord(result, completedCount, totalCount);
            },
            onOutputTranscript: (chunk) => {
              if (!isActive || !import.meta.env.DEV) return;
              teacherTurnBufRef.current += chunk;
              const snapshot = teacherTurnBufRef.current;
              setDevLogs((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'teacher') {
                  return [...prev.slice(0, -1), { role: 'teacher', text: snapshot }];
                }
                return [...prev.slice(-24), { role: 'teacher', text: snapshot }];
              });
            },
            onInputTranscript: (chunk) => {
              if (!isActive || !import.meta.env.DEV) return;
              studentTurnBufRef.current += chunk;
              const snapshot = studentTurnBufRef.current;
              setDevLogs((prev) => {
                const last = prev[prev.length - 1];
                if (last && last.role === 'student') {
                  return [...prev.slice(0, -1), { role: 'student', text: snapshot }];
                }
                return [...prev.slice(-24), { role: 'student', text: snapshot }];
              });
            },
            onTurnComplete: () => {
              if (!isActive) return;
              clearTeacherAudioWatchdog();
              debugLog('Live', 'Server turnComplete', {
                receivedAudio: receivedAudioThisTurnRef.current,
                pendingSources: sourceNodesRef.current.length,
                isSpeaking: isSpeakingRef.current,
                ctxState: audioContextRef.current?.state || 'none',
              });
              if (
                !receivedAudioThisTurnRef.current &&
                !fallbackTriggeredThisTurnRef.current &&
                expectedTeacherTextRef.current &&
                !isFinishedRef.current
              ) {
                playFallbackTeacherVoice(expectedTeacherTextRef.current, 'silence');
              } else {
                waitingForTeacherAudioRef.current = false;
                setIsWaitingForTeacher(false);
                if (sourceNodesRef.current.length === 0) {
                  isSpeakingRef.current = false;
                  setIsSpeaking(false);
                  micUnlockAtRef.current = Date.now() + 400;
                  ambientCooldownUntilRef.current = Date.now() + 1200;
                  if (!isFinishedRef.current) {
                    scheduleWorkletHealthCheck();
                  }
                } else {
                  schedulePlaybackEndSafetyTimer();
                }
                if (isFinishedRef.current) {
                  closingTurnCompleteRef.current = true;
                  if (sourceNodesRef.current.length === 0) {
                    closeSessionGracefullyAfterAudio();
                  }
                }
              }
              if (!import.meta.env.DEV) return;
              teacherTurnBufRef.current = '';
              studentTurnBufRef.current = '';
            },
            onTestFinished: (score, feedback) => {
              if (!isActive) return;
              if (wordResultsRef.current.size < words.length) {
                console.warn('Ignored premature onTestFinished before all words completed.');
                return;
              }
              if (import.meta.env.DEV) {
                setDevLogs((prev) => [
                  ...prev.slice(-24),
                  { role: 'tool', text: `finishTest(score=${score}, feedback="${feedback}")` },
                ]);
              }
              finalizeTest(score, feedback);
            },
            onError: (err) => {
              if (!isActive || isFinishedRef.current) return;
              console.error('Live session error callback:', err);
              setConnectionError(classifyGeminiError(err));
              setIsConnecting(false);
            },
            onClose: (event) => {
              if (!isActive || isFinishedRef.current) return;
              if (allWordsDoneRef.current || wordResultsRef.current.size >= words.length) {
                finalizeTest();
              } else {
                const classified = classifyGeminiError({
                  code: event?.code,
                  reason: event?.reason,
                  message: event?.reason || (event?.code ? `WebSocket closed (${event.code})` : ''),
                });
                setConnectionError(classified);
                setIsConnecting(false);
              }
            },
          },
          teacherVoice
        );

        const session = await sessionPromise;
        if (!isActive) {
          session.close();
          return;
        }
        sessionRef.current = session;
        setIsConnecting(false);
        trackSpeakingResult({
          action: 'connected',
          totalWords: words.length,
          teacherStyle,
        });

        waitingForTeacherAudioRef.current = true;
        setIsWaitingForTeacher(true);
        session.startOpening();
      } catch (error) {
        if (!isActive) return;
        console.error('Failed to initialize live session:', error);
        setConnectionError(classifyGeminiError(error));
        setIsConnecting(false);
        trackSpeakingResult({
          action: 'error',
          totalWords: words.length,
          teacherStyle,
        });
      }
    };

    if (isCloudProxy) {
      void initCloudProxySession();
    } else {
      void initGeminiLiveSession();
    }

    return () => {
      isActive = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (autoFinishTimerRef.current) {
        clearTimeout(autoFinishTimerRef.current);
        autoFinishTimerRef.current = null;
      }
      if (closingCloseTimerRef.current) {
        clearTimeout(closingCloseTimerRef.current);
        closingCloseTimerRef.current = null;
      }
      if (closingSafetyTimerRef.current) {
        clearTimeout(closingSafetyTimerRef.current);
        closingSafetyTimerRef.current = null;
      }
      if (helperTimerRef.current) {
        clearTimeout(helperTimerRef.current);
        helperTimerRef.current = null;
      }
      clearTeacherAudioWatchdog();
      clearPlaybackEndSafetyTimer();
      clearWorkletHealthTimer();
      ttsPlayerRef.current?.dispose();
      ttsPlayerRef.current = null;
      cloudStateMachineRef.current = null;
      lastTurnWavRef.current = null;
      stopMicAndSession(true);
      sourceNodesRef.current.forEach((source) => {
        try {
          source.onended = null;
          source.stop();
        } catch {
          // ignore
        }
      });
      sourceNodesRef.current = [];
      if (audioContextRef.current && (audioContextRef.current.state as string) !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
      audioContextRef.current = null;
    };
  }, [
    words,
    teacherStyle,
    teacherVoice,
    i18n.language,
    retryCount,
    isCloudProxy,
    speakingEngine,
    finalizeTest,
    stopMicAndSession,
    releaseMicTracks,
    closeSessionGracefullyAfterAudio,
    resetLocalRecordingBuffers,
    runPronunciationDiagnosis,
    t,
  ]);

  const handleFinish = () => {
    const generatedResults: Partial<TestResult>[] = words.map((w) => {
      const perWord = wordResultsRef.current.get(w.word.toLowerCase());
      return {
        word: w.word,
        speakingScore: perWord ? perWord.score : finalScore,
        speakingFeedback: perWord ? perWord.feedback : finalFeedback,
      };
    });
    onComplete(generatedResults);
  };

  const handleManualFinish = () => {
    if (wordResultsRef.current.size > 0) {
      finalizeTest();
    } else {
      finalizeTest(0, t('speaking.manual_finished_feedback'));
    }
  };

  const sendTeacherHelper = (action: 'repeat' | 'hint' | 'skip') => {
    if (isFinishedRef.current || allWordsDoneRef.current || isSendingHelper) return;

    // Synchronously unlock WebAudio on helper button click (helps iPadOS!)
    ttsPlayerRef.current?.unlockInUserGesture();

    if (isCloudProxy) {
      const sm = cloudStateMachineRef.current;
      if (!sm) return;

      setIsSendingHelper(true);
      setTurnError(null);
      resetLocalRecordingBuffers();

      if (action === 'skip') {
        setHelperNotice(t('speaking.helpers.sent_skip'));
        const outcome = sm.skipCurrentWord(t('speaking.word_needs_practice'));
        if (outcome) {
          pronFailStreakRef.current = 0;
          pronouncedDoneRef.current = false;
          spelledDoneRef.current = false;
          lastTurnWavRef.current = null;
          setHasRecentTurnAudio(false);
          setPronunciationUi(null);
          setWordCheckpoints({ pronounced: false, spelled: false });
          setLastHeardInfo(null);
          setActiveHint(null);
          if (outcome.recordedResult) {
            wordResultsRef.current.set(outcome.recordedResult.word.toLowerCase(), outcome.recordedResult);
            setWordResults((prev) => ({
              ...prev,
              [outcome.recordedResult!.word.toLowerCase()]: outcome.recordedResult!,
            }));
          }
          if (outcome.allCompleted) {
            allWordsDoneRef.current = true;
            setAllWordsDone(true);
            finalizeTest(outcome.averageScore, outcome.speakText);
          }
          void cloudSpeakAndListenRef.current(outcome.speakText);
        }
      } else if (action === 'repeat') {
        setHelperNotice(t('speaking.helpers.sent_repeat'));
        void cloudSpeakAndListenRef.current(sm.getRepeatSpeakText());
      } else {
        setHelperNotice(t('speaking.helpers.sent_hint'));
        const { speakText, hint } = sm.getHintInfo();
        if (hint) setActiveHint(hint);
        void cloudSpeakAndListenRef.current(speakText);
      }

      if (helperTimerRef.current) clearTimeout(helperTimerRef.current);
      helperTimerRef.current = setTimeout(() => {
        setIsSendingHelper(false);
        setHelperNotice(null);
      }, 2200);
      return;
    }

    const session = sessionRef.current;
    if (!session) return;

    try {
      setIsSendingHelper(true);
      setTurnError(null);
      resetLocalRecordingBuffers();
      waitingForTeacherAudioRef.current = true;
      setIsWaitingForTeacher(true);
      if (action === 'skip') {
        setHelperNotice(t('speaking.helpers.sent_skip'));
        session.skipCurrentWord(t('speaking.word_needs_practice'));
      } else if (action === 'repeat') {
        setHelperNotice(t('speaking.helpers.sent_repeat'));
        session.requestRepeat();
      } else {
        setHelperNotice(t('speaking.helpers.sent_hint'));
        const nextHint = session.requestHint();
        if (nextHint) {
          setActiveHint(nextHint);
        }
      }

      if (helperTimerRef.current) clearTimeout(helperTimerRef.current);
      helperTimerRef.current = setTimeout(() => {
        setIsSendingHelper(false);
        setHelperNotice(null);
      }, 2200);
    } catch (err) {
      console.error('Failed to send helper prompt:', err);
      setIsSendingHelper(false);
      setHelperNotice(null);
    }
  };

  const handleUnblockAudioClick = async () => {
    const ctx = audioContextRef.current;
    if (ctx && (ctx.state as string) !== 'running' && (ctx.state as string) !== 'closed') {
      // Synchronously invoke resume() inside tap gesture (handles both `suspended` & iPadOS `interrupted`)
      await resumeAudioContextSafely(ctx, 1500);
    }
    ttsPlayerRef.current?.unlockInUserGesture();
    setIsAudioBlocked(false);

    if (isCloudProxy) {
      const pending = pendingCloudSpeakRef.current;
      const sm = cloudStateMachineRef.current;
      const textToReplay = pending?.text || sm?.getRepeatSpeakText();
      if (textToReplay) {
        void cloudSpeakAndListenRef.current(textToReplay, pending?.staticUrl);
      }
    } else if (!isSpeakingRef.current && sessionRef.current) {
      sessionRef.current.requestRepeat();
    }
  };

  const handleManualDiagnoseClick = () => {
    const cached = lastTurnWavRef.current;
    const current = cloudStateMachineRef.current?.getCurrentWord();
    if (!cached || !current || cached.word.toLowerCase() !== current.word.toLowerCase()) return;
    if (isDiagnosingPronunciation) return;
    void runPronunciationDiagnosis(current.word, cached.wavBytes);
  };

  const handlePlaySlowDemoClick = async () => {
    const current = cloudStateMachineRef.current?.getCurrentWord();
    const player = ttsPlayerRef.current;
    if (!current || !player || isPlayingSlowDemo || isSpeaking || isGrading) return;

    player.unlockInUserGesture();
    setIsPlayingSlowDemo(true);
    cloudPauseMicForDemoRef.current();
    try {
      await player.playCloudTts({
        text: current.word,
        lang: 'en-US',
        teacherStyle: 'socratic',
        volume: volumeRef.current,
        playbackRate: 0.72,
      });
    } finally {
      setIsPlayingSlowDemo(false);
      await cloudResumeMicAfterDemoRef.current();
    }
  };

  const handleMicDeviceChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newDeviceId = e.target.value;
    setSelectedDeviceId(newDeviceId);
    if (newDeviceId) {
      localStorage.setItem(MIC_DEVICE_STORAGE_KEY, newDeviceId);
    }

    const audioCtx = audioContextRef.current;
    const workletNode = workletNodeRef.current;
    if (!audioCtx || !workletNode || (audioCtx.state as string) === 'closed') return;

    // If cloud-proxy currently has mic closed during teacher speech, next turn will automatically pick up newDeviceId
    if (isCloudProxy && !mediaStreamRef.current) return;

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: newDeviceId ? { exact: newDeviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (mediaSourceNodeRef.current) {
        try {
          mediaSourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      mediaStreamRef.current = nextStream;
      const nextSource = audioCtx.createMediaStreamSource(nextStream);
      mediaSourceNodeRef.current = nextSource;
      nextSource.connect(workletNode);
    } catch (err) {
      console.error('Failed to switch microphone device during live session:', err);
    }
  };

  // DEV-only 16kHz PCM simulator (supports both Gemini Live and Cloud Proxy)
  const injectRealPcmVoice = async (spokenText: string) => {
    if (!import.meta.env.DEV) return;
    if (isFinishedRef.current || isSimulatingVoice || !spokenText.trim()) return;
    if (!isCloudProxy && !sessionRef.current) return;

    setIsSimulatingVoice(true);
    setMutePhysicalMicInDev(true);
    mutePhysicalMicRef.current = true;
    isSimulatingAudioRef.current = true;
    studentTurnBufRef.current = '';
    setHelperNotice(`🎙️ DEV 正在串流 16kHz 真實語音：「${spokenText}」`);

    try {
      const res = await fetch(`/__dev/tts-pcm?text=${encodeURIComponent(spokenText)}&rate=-1`);
      if (!res.ok) throw new Error(await res.text());
      const arrayBuffer = await res.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuffer);
      if (rawBytes.byteLength === 0) {
        throw new Error('Synthesized PCM audio is empty (0 bytes)');
      }

      if (isCloudProxy) {
        const wavBytes = encodePcm16ToWavBytes(rawBytes, 16000);
        await cloudSubmitWavRef.current(wavBytes);
      } else {
        await sessionRef.current!.submitAudioTurn(rawBytes, 16000);
      }
    } catch (err) {
      console.error('DEV PCM voice injection failed:', err);
      setHelperNotice(`DEV 語音注入失敗：${String((err as Error)?.message || err)}`);
    } finally {
      isSimulatingAudioRef.current = false;
      setIsSimulatingVoice(false);
      setTimeout(() => setHelperNotice(null), 1500);
    }
  };

  const currentUntestedWord = words.find((w) => !wordResults[w.word.toLowerCase()]);
  const completedCount = Object.keys(wordResults).length;
  const currentLetterMask = activeHint?.maskedWord
    ? activeHint.maskedWord
    : currentUntestedWord
      ? currentUntestedWord.word
          .split('')
          .map((ch) => (ch === ' ' ? '  ' : '_'))
          .join(' ')
      : '';

  return (
    <div className="flex flex-col h-full max-w-3xl mx-auto px-4 sm:px-6 py-5 sm:py-7 overflow-y-auto gap-4 sm:gap-5">
      {/* Compact Header & Live Pill */}
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h2 className="font-display text-lg sm:text-2xl font-extrabold text-[#1B1B24]">{t('speaking.title')}</h2>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#BEFFDC] text-[#003825] font-bold text-xs">
            <span className="w-2 h-2 rounded-full bg-[#006E4C] animate-pulse" />
            <span>
              {t('speaking.live_status')} · {completedCount}/{words.length}
            </span>
          </span>
          {isCloudProxy && (
            <span
              data-testid="speaking-engine-badge"
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F2EFFF] text-[#3525CD] border border-[#DFD8FF] font-bold text-[11px]"
            >
              Cloud Speech
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="speaking-exit-btn"
          onClick={() => {
            trackSpeakingResult({
              action: 'abandoned',
              totalWords: words.length,
              teacherStyle,
            });
            onRestart();
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-bold text-[#464555] hover:text-[#BA1A1A] hover:bg-red-50 bg-white border border-[#DFDCF0] rounded-full transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>{t('speaking.cancel')}</span>
        </button>
      </div>

      {/* Single-Row Horizontally Scrollable Word Progress Strip */}
      {!isConnecting && !connectionError && !testFinished && (
        <div className="bg-white rounded-2xl px-3.5 py-2.5 border border-[#E3E0F4] shadow-xs flex items-center gap-3">
          <div className="flex-1 min-w-0 overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max py-0.5">
              {words.map((w, idx) => {
                const res = wordResults[w.word.toLowerCase()];
                const isCurrent = !res && currentUntestedWord?.word === w.word;
                return (
                  <div
                    key={`${w.word}-${idx}`}
                    className={`px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                      res
                        ? res.passed
                          ? 'bg-[#BEFFDC] text-[#003825]'
                          : 'bg-[#FFEDE3] text-[#6E3900]'
                        : isCurrent
                          ? 'bg-[#3525CD] text-white shadow-xs'
                          : 'bg-[#F0ECF9] text-[#646278]'
                    }`}
                  >
                    {res ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{w.word}</span>
                        <span className="font-code opacity-85">{res.score}</span>
                      </>
                    ) : (
                      <span>
                        #{idx + 1} {isCurrent ? t('speaking.testing_now') : ''}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <span className="font-code text-xs font-bold text-[#3525CD] bg-[#F2EFFF] px-2.5 py-1 rounded-full shrink-0">
            {completedCount} / {words.length}
          </span>
        </div>
      )}

      {/* Main Stage */}
      <div className="flex-1 flex flex-col items-center justify-center">
        {isConnecting ? (
          <div className="card-edtech rounded-3xl p-10 flex flex-col items-center gap-4 text-[#464555] max-w-md w-full text-center">
            <Loader2 className="w-12 h-12 animate-spin text-[#3525CD]" />
            <p className="text-base sm:text-lg font-bold text-[#1B1B24]">{t('speaking.connecting')}</p>
          </div>
        ) : connectionError ? (
          <div className="card-edtech p-6 sm:p-8 rounded-3xl text-center max-w-lg w-full space-y-5">
            <div className="w-14 h-14 bg-[#FFF4EC] border border-[#FFD7B8] rounded-full flex items-center justify-center mx-auto">
              <AlertCircle className="w-7 h-7 text-[#D97706]" />
            </div>
            <p className="text-[#1B1B24] font-bold text-base sm:text-lg">{t('speaking.connection_error')}</p>
            <ApiErrorBanner
              error={connectionError}
              onOpenSettings={onOpenSettings}
              compact
            />
            <div className="flex flex-col gap-3">
              <button
                type="button"
                data-testid="speaking-retry-connect-btn"
                onClick={() => setRetryCount((c) => c + 1)}
                className="btn-tactile-primary w-full py-3 rounded-2xl font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{t('speaking.retry_connect')}</span>
              </button>
              <button
                type="button"
                data-testid="speaking-error-finish-btn"
                onClick={handleManualFinish}
                className="btn-tactile-outline w-full py-3 rounded-2xl font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{t('speaking.finish_early_button')}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : testFinished ? (
          /* Celebratory Milestone Card */
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            className="card-edtech p-6 sm:p-10 rounded-3xl text-center max-w-lg w-full space-y-6"
          >
            <div className="w-16 h-16 bg-[#FFEDE3] border border-[#FFD7B8] rounded-2xl flex items-center justify-center mx-auto shadow-xs">
              <Trophy className="w-8 h-8 text-[#D97706]" />
            </div>

            <div className="space-y-1">
              <h3 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1B1B24]">
                {t('speaking.finished_title')}
              </h3>
              <div className="font-display text-4xl sm:text-5xl font-extrabold text-[#3525CD] pt-1">
                {finalScore} <span className="text-xl sm:text-2xl font-bold">{t('speaking.score_unit')}</span>
              </div>
            </div>

            {/* Per-word mastery pills */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {words.map((w, idx) => {
                const res = wordResults[w.word.toLowerCase()];
                const score = res?.score ?? finalScore;
                const isStrong = score >= 80;
                return (
                  <span
                    key={`${w.word}-${idx}`}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-bold ${
                      isStrong ? 'bg-[#BEFFDC] text-[#003825]' : 'bg-[#FFEDE3] text-[#6E3900]'
                    }`}
                  >
                    {isStrong ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Zap className="w-3.5 h-3.5" />}
                    <span>{w.word}</span>
                    <span className="font-code">{score}</span>
                    {!isStrong && <span className="opacity-85">· {t('speaking.word_needs_practice')}</span>}
                  </span>
                );
              })}
            </div>

            {/* Teacher encouragement box */}
            <div className="bg-[#F5F2FF] border border-[#E3E0F4] rounded-2xl p-4 text-left flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] text-white flex items-center justify-center shrink-0">
                <Mic className="w-4 h-4" />
              </div>
              <p className="text-sm text-[#1B1B24] leading-relaxed">
                <span className="font-bold text-[#3525CD]">Teacher Gemini：</span>
                {finalFeedback || t('speaking.finished_encouragement')}
              </p>
            </div>

            <button
              type="button"
              data-testid="speaking-next-written-btn"
              onClick={handleFinish}
              className="btn-tactile-primary w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{t('speaking.next_button')}</span>
              <ArrowRight className="w-5 h-5" />
            </button>
          </motion.div>
        ) : (
          /* Active Turn-Taking Stage */
          <div className="card-edtech rounded-3xl p-5 sm:p-8 w-full flex flex-col items-center gap-5 sm:gap-6 text-center">
            {/* Multi-State Status Pill */}
            <div
              className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold transition-colors ${
                isGrading
                  ? 'bg-[#FFF4EC] text-[#9A3412] border border-[#FFD7B8]'
                  : isSpeaking || isWaitingForTeacher
                    ? 'bg-[#F2EFFF] text-[#3525CD] border border-[#DFD8FF]'
                    : 'bg-[#BEFFDC] text-[#003825] border border-[#8AEBB8]'
              }`}
            >
              {isGrading || (isWaitingForTeacher && !isSpeaking) ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isSpeaking ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
              <span>
                {allWordsDone
                  ? t('speaking.wrapping_up')
                  : isGrading
                    ? t('speaking.analyzing_speech')
                    : isSpeaking
                      ? t('speaking.ai_speaking')
                      : isWaitingForTeacher
                        ? t('speaking.teacher_preparing')
                        : isRecordingVoice
                          ? t('speaking.recording_speech')
                          : t('speaking.ai_listening')}
              </span>
            </div>

            {turnError && (
              <div className="w-full max-w-lg text-left">
                <ApiErrorBanner
                  error={turnError}
                  onOpenSettings={onOpenSettings}
                  onDismiss={() => setTurnError(null)}
                  compact
                />
              </div>
            )}

            {isAudioBlocked && (
              <button
                type="button"
                data-testid="speaking-unblock-audio-btn"
                onClick={handleUnblockAudioClick}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#3525CD] hover:bg-[#2A1CB3] text-white text-xs sm:text-sm font-bold shadow-sm transition-colors cursor-pointer"
              >
                <Volume2 className="w-4 h-4" />
                <span>{t('speaking.audio_blocked_btn')}</span>
              </button>
            )}

            {voiceFallbackNotice && (
              <div
                role="status"
                data-testid="speaking-voice-fallback-notice"
                className="w-full max-w-lg px-3.5 py-2 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs font-semibold text-center"
              >
                {voiceFallbackNotice}
              </div>
            )}

            {/* Turn-Taking Center Orb */}
            <div className="relative flex flex-col items-center gap-3">
              <div className="relative">
                <motion.div
                  animate={{
                    scale: isSpeaking || isWaitingForTeacher ? [1, 1.07, 1] : [1, 1.05, 1],
                  }}
                  transition={{ repeat: Infinity, duration: isSpeaking || isWaitingForTeacher ? 1.4 : 1.8 }}
                  className={`w-28 h-28 sm:w-32 sm:h-32 rounded-full flex items-center justify-center border-4 z-10 relative transition-colors ${
                    isSpeaking || isWaitingForTeacher
                      ? 'bg-gradient-to-br from-[#4F46E5] to-[#3525CD] border-[#DFD8FF] shadow-[0_0_32px_rgba(53,37,205,0.28)]'
                      : 'bg-gradient-to-br from-[#059669] to-[#006E4C] border-[#BEFFDC] shadow-[0_0_32px_rgba(0,110,76,0.28)]'
                  }`}
                >
                  {isSpeaking || isWaitingForTeacher ? (
                    <Volume2 className="w-12 h-12 sm:w-14 sm:h-14 text-white" />
                  ) : (
                    <Mic className="w-12 h-12 sm:w-14 sm:h-14 text-white" />
                  )}
                </motion.div>

                <motion.div
                  animate={{ scale: [1, 1.45], opacity: [0.4, 0] }}
                  transition={{ repeat: Infinity, duration: 1.6 }}
                  className={`absolute inset-0 rounded-full -z-10 ${isSpeaking || isWaitingForTeacher ? 'bg-[#4F46E5]' : 'bg-[#059669]'}`}
                />
              </div>

              {/* Waveform */}
              <div className="flex gap-1.5 h-7 items-center" aria-hidden="true">
                {LIVE_WAVE_MULTIPLIERS.map((mult, idx) =>
                  isSpeaking || isWaitingForTeacher ? (
                    <motion.div
                      key={idx}
                      animate={{ height: ['25%', '100%', '25%'] }}
                      transition={{ repeat: Infinity, duration: 0.45 + (idx % 4) * 0.12 }}
                      className="w-1.5 rounded-full bg-[#4F46E5]"
                    />
                  ) : (
                    <div
                      key={idx}
                      className="w-1.5 rounded-full bg-[#006E4C] transition-all duration-75"
                      style={{
                        height: `${Math.max(20, Math.min(100, (micLevel > 5 ? micLevel : 14) * mult + 12))}%`,
                      }}
                    />
                  )
                )}
              </div>

              <h3
                className={`font-display text-xl sm:text-2xl font-extrabold ${
                  isGrading
                    ? 'text-[#B45309]'
                    : isSpeaking || isWaitingForTeacher
                      ? 'text-[#3525CD]'
                      : 'text-[#006E4C]'
                }`}
              >
                {allWordsDone
                  ? t('speaking.wrapping_up')
                  : isGrading
                    ? t('speaking.analyzing_speech')
                    : isSpeaking
                      ? t('speaking.teacher_turn')
                      : isWaitingForTeacher
                        ? t('speaking.teacher_preparing')
                        : t('speaking.your_turn')}
              </h3>

              {/* Optional manual instant-submit button while actively recording */}
              {isRecordingVoice && !isSpeaking && !isWaitingForTeacher && !isGrading && !allWordsDone && (
                <button
                  type="button"
                  onClick={() => submitCapturedAudioRef.current()}
                  className="px-4 py-2 rounded-full bg-[#006E4C] hover:bg-[#00553A] text-white text-xs sm:text-sm font-bold shadow-xs transition-all cursor-pointer"
                >
                  {t('speaking.done_speaking_btn')}
                </button>
              )}
            </div>

            {/* Scannable In-Stage Prompt Helper Card */}
            {currentUntestedWord && !allWordsDone && (
              <div className="w-full max-w-lg bg-[#F5F2FF] border border-[#E3E0F4] rounded-2xl p-4 sm:p-5 space-y-3">
                <p className="font-display font-bold text-base sm:text-lg text-[#1B1B24]">
                  {t('speaking.prompt_title', { meaning: currentUntestedWord.translation })}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <div className="bg-white border border-[#D8D4EB] rounded-xl px-4 py-2 font-code text-base sm:text-lg font-bold tracking-widest text-[#1B1B24]">
                    {currentLetterMask}
                  </div>
                  <span className="px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold border border-[#DFD8FF]">
                    {t('speaking.letters_count', { count: currentUntestedWord.word.replace(/\s+/g, '').length })}
                  </span>
                  {activeHint?.partOfSpeech && (
                    <span className="px-2.5 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold border border-[#FFD7B8]">
                      {activeHint.partOfSpeech}
                    </span>
                  )}
                </div>
                {activeHint?.blankedExample && (
                  <div className="bg-white/90 border border-[#FFD7B8] rounded-xl px-3.5 py-2.5 text-left space-y-1">
                    <div className="text-[11px] font-bold text-[#9A3412] flex items-center gap-1">
                      <Lightbulb className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                      <span>{t('speaking.hint_example_label')}</span>
                    </div>
                    <p className="text-xs sm:text-sm font-semibold text-[#1B1B24] leading-snug">
                      {activeHint.blankedExample}
                    </p>
                    {activeHint.exampleTranslation && (
                      <p className="text-xs text-[#464555]">{activeHint.exampleTranslation}</p>
                    )}
                  </div>
                )}

                {/* Dual-checkpoint status pills (Pronunciation / Spelling) — zero spoiler feedback */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border transition-colors ${
                      wordCheckpoints.pronounced
                        ? 'bg-[#BEFFDC] text-[#003825] border-[#8AEBB8]'
                        : 'bg-white text-[#646278] border-[#DFDCF0]'
                    }`}
                  >
                    {wordCheckpoints.pronounced ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#006E4C] shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-[#C7C4D8] shrink-0" />
                    )}
                    <span>{t('speaking.checkpoint_pronunciation')}</span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border transition-colors ${
                      wordCheckpoints.spelled
                        ? 'bg-[#BEFFDC] text-[#003825] border-[#8AEBB8]'
                        : 'bg-white text-[#646278] border-[#DFDCF0]'
                    }`}
                  >
                    {wordCheckpoints.spelled ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#006E4C] shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-[#C7C4D8] shrink-0" />
                    )}
                    <span>{t('speaking.checkpoint_spelling')}</span>
                  </span>

                  {/* On-demand pronunciation diagnostic trigger (cloud-proxy mode, after first turn) */}
                  {isCloudProxy && hasRecentTurnAudio && !wordCheckpoints.pronounced && (
                    <button
                      type="button"
                      data-testid="speaking-diagnose-btn"
                      onClick={handleManualDiagnoseClick}
                      disabled={isDiagnosingPronunciation || isGrading}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF] text-xs font-bold transition-colors disabled:opacity-45 cursor-pointer"
                    >
                      {isDiagnosingPronunciation ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Activity className="w-3.5 h-3.5" />
                      )}
                      <span>{t('speaking.pronunciation_diagnose_btn', '發音診斷')}</span>
                    </button>
                  )}
                </div>

                {/* Spoiler-free Pronunciation Traffic-Light Diagnostics (NEVER prints target word letters!) */}
                {isCloudProxy && pronunciationUi && (
                  <div
                    data-testid="speaking-pronunciation-lights"
                    className="bg-white/95 border border-[#DFD8FF] rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-left"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-[#3525CD]">
                        {t('speaking.pronunciation_score_label', '發音診斷')} {pronunciationUi.overallScore}
                      </span>
                      <div className="flex items-center gap-1.5" aria-label="Syllable pronunciation lights">
                        {pronunciationUi.dots.map((dot) => (
                          <span
                            key={dot.index}
                            title={`#${dot.index}: ${dot.score}`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                              dot.level === 'good'
                                ? 'bg-[#BEFFDC] text-[#003825]'
                                : dot.level === 'fair'
                                  ? 'bg-[#FEF3C7] text-[#92400E]'
                                  : 'bg-[#FEE2E2] text-[#991B1B]'
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full ${
                                dot.level === 'good'
                                  ? 'bg-[#059669]'
                                  : dot.level === 'fair'
                                    ? 'bg-[#D97706]'
                                    : 'bg-[#DC2626]'
                              }`}
                            />
                            <span>#{dot.index}</span>
                          </span>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid="speaking-slow-demo-btn"
                      onClick={handlePlaySlowDemoClick}
                      disabled={isPlayingSlowDemo || isSpeaking || isGrading}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F2EFFF] hover:bg-[#E4DDFF] text-[#3525CD] text-xs font-bold transition-colors disabled:opacity-45 cursor-pointer shrink-0"
                    >
                      {isPlayingSlowDemo ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Turtle className="w-3.5 h-3.5" />
                      )}
                      <span>{t('speaking.slow_demo_btn', '慢速示範')}</span>
                    </button>
                  </div>
                )}

                {/* Spoiler-free heard feedback: only unrelated wrong word OR attempted spelling letters */}
                {lastHeardInfo && (lastHeardInfo.word || lastHeardInfo.letters) && (
                  <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#9A3412] text-xs font-bold">
                    {lastHeardInfo.letters ? (
                      <>
                        <span>{t('speaking.heard_letters_prefix')}</span>
                        <span className="font-code tracking-wider">{lastHeardInfo.letters}</span>
                      </>
                    ) : (
                      <>
                        <span>{t('speaking.heard_prefix')}</span>
                        <span className="font-code">{lastHeardInfo.word}</span>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Helper Controls: Repeat / Hint / Skip */}
            <div className="w-full max-w-lg space-y-2">
              <div className="grid grid-cols-3 gap-2.5">
                <button
                  type="button"
                  data-testid="speaking-repeat-btn"
                  onClick={() => sendTeacherHelper('repeat')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-white border border-[#D8D4EB] hover:border-[#4F46E5] hover:bg-[#F5F2FF] text-[#1B1B24] hover:text-[#3525CD] rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('speaking.helpers.repeat')}</span>
                </button>
                <button
                  type="button"
                  data-testid="speaking-hint-btn"
                  onClick={() => sendTeacherHelper('hint')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-[#FFF4EC] border border-[#FFD7B8] hover:bg-[#FFEDE0] text-[#6E3900] rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <Lightbulb className="w-4 h-4 text-[#D97706] shrink-0" />
                  <span className="truncate">
                    {activeHint
                      ? `${t('speaking.helpers.hint')} (${activeHint.level}/${activeHint.maxLevel})`
                      : t('speaking.helpers.hint')}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="speaking-skip-btn"
                  onClick={() => sendTeacherHelper('skip')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-white border border-[#D8D4EB] hover:bg-[#F0ECF9] text-[#464555] rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <SkipForward className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('speaking.helpers.skip')}</span>
                </button>
              </div>
              {helperNotice && (
                <p className="text-xs text-center font-bold text-[#3525CD] animate-pulse">{helperNotice}</p>
              )}
            </div>

            {/* Compact Mic Input Selector + Bottom Escape Hatch */}
            <div className="w-full flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-1">
              {devices.length > 0 ? (
                <div className="flex items-center gap-2 min-w-0 flex-1 max-w-xs">
                  <Mic className="w-4 h-4 text-[#006E4C] shrink-0" />
                  <select
                    data-testid="speaking-device-select"
                    value={selectedDeviceId}
                    onChange={handleMicDeviceChange}
                    aria-label={t('mic_check.select_device')}
                    className="w-full min-w-0 px-2.5 py-1.5 bg-[#FCF8FF] border border-[#D8D4EB] rounded-xl text-[#1B1B24] text-xs font-medium outline-none focus:border-[#4F46E5] truncate cursor-pointer"
                  >
                    {devices.map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label || `Microphone ${device.deviceId.slice(0, 5)}...`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div />
              )}
              <button
                type="button"
                data-testid="speaking-finish-early-btn"
                onClick={handleManualFinish}
                className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl font-bold text-xs sm:text-sm transition-colors cursor-pointer shrink-0 ${
                  allWordsDone || completedCount >= words.length
                    ? 'btn-tactile-emerald'
                    : 'text-[#464555] hover:text-[#3525CD] hover:bg-[#F5F2FF]'
                }`}
              >
                <span>{t('speaking.finish_early_button')}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {/* DEV-only real 16kHz PCM voice simulator & Live transcript debugger */}
            {import.meta.env.DEV && (
              <div className="w-full bg-slate-900 text-slate-100 rounded-2xl p-4 space-y-3 text-left border border-slate-700 mt-2">
                <div className="flex items-center justify-between gap-2 text-xs font-mono flex-wrap">
                  <span className="font-bold text-emerald-400">
                    🎙️ DEV 16kHz PCM 真實語音模擬器 ({isCloudProxy ? 'Cloud Proxy' : 'Gemini Live'})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMutePhysicalMicInDev((v) => !v)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold cursor-pointer ${
                        mutePhysicalMicInDev
                          ? 'bg-amber-600/30 text-amber-300 border border-amber-500/40'
                          : 'bg-slate-800 text-slate-400 border border-slate-700'
                      }`}
                    >
                      {mutePhysicalMicInDev ? '🔇 實體麥克風已靜音' : '🎤 實體麥克風開啟'}
                    </button>
                    <span className="text-slate-400">
                      {currentUntestedWord ? `目標: ${currentUntestedWord.word}` : '全部完成'}
                    </span>
                  </div>
                </div>
                {currentUntestedWord && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      data-testid="dev-sim-correct"
                      disabled={isSimulatingVoice || allWordsDone}
                      onClick={() => {
                        const letters = currentUntestedWord.word.split('').join('. ');
                        injectRealPcmVoice(`${currentUntestedWord.word}. ${letters}.`);
                      }}
                      className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
                    >
                      ✅ 唸對＋拼對
                    </button>
                    <button
                      type="button"
                      data-testid="dev-sim-wrong"
                      disabled={isSimulatingVoice || allWordsDone}
                      onClick={() => {
                        const wrong =
                          currentUntestedWord.word.length > 2
                            ? currentUntestedWord.word.slice(0, -1)
                            : `${currentUntestedWord.word}z`;
                        const letters = wrong.split('').join('. ');
                        injectRealPcmVoice(`${currentUntestedWord.word}. ${letters}.`);
                      }}
                      className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
                    >
                      ❌ 故意拼錯
                    </button>
                    <button
                      type="button"
                      data-testid="dev-sim-word-only"
                      disabled={isSimulatingVoice || allWordsDone}
                      onClick={() => injectRealPcmVoice(`${currentUntestedWord.word}.`)}
                      className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
                    >
                      🗣️ 只唸不拼
                    </button>
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={simCustomText}
                    onChange={(e) => setSimCustomText(e.target.value)}
                    placeholder="自訂英文語音內容..."
                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white outline-none focus:border-indigo-400"
                  />
                  <button
                    type="button"
                    disabled={isSimulatingVoice || !simCustomText.trim()}
                    onClick={() => injectRealPcmVoice(simCustomText)}
                    className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
                  >
                    送出語音
                  </button>
                </div>
                <div
                  data-testid="dev-live-transcript"
                  className="bg-slate-950 rounded-xl p-2.5 max-h-40 overflow-y-auto font-mono text-[11px] space-y-1 border border-slate-800"
                >
                  {devLogs.length === 0 ? (
                    <div className="text-slate-500">等待語音與轉錄...</div>
                  ) : (
                    devLogs.map((log, i) => (
                      <div
                        key={i}
                        className={
                          log.role === 'teacher'
                            ? 'text-indigo-300'
                            : log.role === 'student'
                              ? 'text-emerald-300'
                              : 'text-amber-300'
                        }
                      >
                        <span className="font-bold">
                          {log.role === 'teacher'
                            ? '🤖 Teacher: '
                            : log.role === 'student'
                              ? '🧑 Heard: '
                              : '🔧 Tool: '}
                        </span>
                        <span>{log.text}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
