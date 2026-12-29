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
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TestResult, TeacherStyle, TeacherVoice } from '../types';
import {
  startLiveSpeakingSession,
  LiveWordResult,
  LiveSpeakingSessionHandle,
  BlindGraderOutcome,
  HintSnapshot,
  buildSafeHeardFeedback,
  classifyGeminiError,
  ClassifiedGeminiError,
} from '../services/gemini';
import { trackSpeakingResult } from '../services/analytics';
import { UnifiedTtsPlayer, resumeAudioContextSafely } from '../services/ttsPlayer';
import { debugLog } from '../services/debugLog';
import { MIC_DEVICE_STORAGE_KEY } from './MicCheckScreen';
import { ApiErrorBanner } from './ApiErrorBanner';

const LIVE_WAVE_MULTIPLIERS = [0.35, 0.6, 0.9, 1.0, 0.85, 0.55, 0.35];
const TEACHER_AUDIO_WATCHDOG_MS = 6500;

interface Props {
  words: Word[];
  onComplete: (results: Partial<TestResult>[]) => void;
  onRestart: () => void;
  onOpenSettings?: () => void;
  teacherStyle: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume: number;
}

export function SpeakingScreen({
  words,
  onComplete,
  onRestart,
  onOpenSettings,
  teacherStyle,
  teacherVoice,
  volume,
}: Props) {
  const { t, i18n } = useTranslation();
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

  // DEV-only 16kHz PCM audio simulator & live transcript inspector
  const [isSimulatingVoice, setIsSimulatingVoice] = useState(false);
  const [mutePhysicalMicInDev, setMutePhysicalMicInDev] = useState(false);
  const [simCustomText, setSimCustomText] = useState('');
  const [devLogs, setDevLogs] = useState<Array<{ role: 'teacher' | 'student' | 'tool'; text: string }>>([]);

  const sessionRef = useRef<LiveSpeakingSessionHandle | null>(null);
  const helperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaSourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const isSimulatingAudioRef = useRef<boolean>(false);
  const mutePhysicalMicRef = useRef<boolean>(false);
  const teacherTurnBufRef = useRef<string>('');
  const studentTurnBufRef = useRef<string>('');

  // Local VAD & echo-safe mic gate refs (100ms PCM16 frames @ 16kHz)
  const isSpeakingRef = useRef<boolean>(false);
  const isGradingRef = useRef<boolean>(false);
  const waitingForTeacherAudioRef = useRef<boolean>(true);
  const micUnlockAtRef = useRef<number>(0);
  const preRollChunksRef = useRef<Uint8Array[]>([]);
  const recordedChunksRef = useRef<Uint8Array[]>([]);
  const isRecordingVoiceRef = useRef<boolean>(false);
  const speechOnsetFramesRef = useRef<number>(0);
  const silenceFramesRef = useRef<number>(0);
  const ambientRmsRef = useRef<number>(0.01);

  useEffect(() => {
    mutePhysicalMicRef.current = mutePhysicalMicInDev;
  }, [mutePhysicalMicInDev]);

  const nextPlayTimeRef = useRef<number>(0);
  const sourceNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainNodeRef = useRef<GainNode | null>(null);
  const fallbackTtsPlayerRef = useRef<UnifiedTtsPlayer | null>(null);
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
    fallbackTtsPlayerRef.current?.setVolume(volume);
  }, [volume]);

  const stopMicAndSession = useCallback((closeSessionImmediately = false) => {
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
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      workletNodeRef.current = null;
    }
    if (closeSessionImmediately && sessionRef.current) {
      try {
        sessionRef.current.close();
      } catch {
        // ignore
      }
      sessionRef.current = null;
    }
  }, []);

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
    // Wait a short tail buffer after the final audio chunk ends so the closing sentence never gets clipped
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

  const finalizeTest = useCallback(
    (score?: number, feedback?: string) => {
      if (isFinishedRef.current) return;
      isFinishedRef.current = true;
      closingTurnCompleteRef.current = false;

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

      // Stop mic capture immediately, but keep the Live WebSocket open until the teacher finishes
      // streaming and playing the entire closing congratulation!
      stopMicAndSession(false);

      if (closingSafetyTimerRef.current) {
        clearTimeout(closingSafetyTimerRef.current);
      }
      // Generous 15s upper bound so a normal 4-8s closing sentence is NEVER cut off mid-word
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

  useEffect(() => {
    let isActive = true;
    isFinishedRef.current = false;
    allWordsDoneRef.current = false;
    wordResultsRef.current = new Map();
    setWordResults({});
    setAllWordsDone(false);
    setTestFinished(false);
    setConnectionError(null);
    setTurnError(null);
    setWordCheckpoints({ pronounced: false, spelled: false });
    setLastHeardInfo(null);
    setActiveHint(null);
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
    resetLocalRecordingBuffers();

    const fallbackPlayer = new UnifiedTtsPlayer();
    fallbackPlayer.setVolume(volumeRef.current);
    fallbackTtsPlayerRef.current = fallbackPlayer;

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
          if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
            ctx.resume().catch(() => {});
          }
        }
      }, 2200);
    };

    const schedulePlaybackEndSafetyTimer = () => {
      clearPlaybackEndSafetyTimer();
      const ctx = audioContextRef.current;
      if (!ctx || ctx.state === 'closed') return;
      const remainingMs = Math.max(0, (nextPlayTimeRef.current - ctx.currentTime) * 1000);
      // Grace period: 1.2s once turnComplete arrived, or 3.0s if turnComplete itself was missed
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
            ctxState: ctx.state,
            currentTime: Number(ctx.currentTime.toFixed(2)),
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
          micUnlockAtRef.current = Date.now() + 350;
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
      micUnlockAtRef.current = Date.now() + 350;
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
      void fallbackPlayer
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

    const mergeChunks = (chunks: Uint8Array[]): Uint8Array => {
      const totalBytes = chunks.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return merged;
    };

    const flushAndSubmitRecording = async () => {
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
      if (chunks.length < 3) return; // < 300ms noise blip

      const merged = mergeChunks(chunks);
      debugLog('Live', 'Submitting captured student audio turn', {
        chunks: chunks.length,
        bytes: merged.byteLength,
        ctxState: audioContextRef.current?.state || 'none',
      });
      setTurnError(null);
      try {
        await activeSession.submitAudioTurn(merged, 16000);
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
      void flushAndSubmitRecording();
    };

    const interruptAudioPlayback = () => {
      clearPlaybackEndSafetyTimer();
      fallbackTtsPlayerRef.current?.stop();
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
      const audioCtx = audioContextRef.current;
      if (!audioCtx || audioCtx.state === 'closed') return;

      if (audioCtx.state !== 'running') {
        audioCtx
          .resume()
          .then(() => {
            if (isActive && audioCtx.state === 'running') {
              setIsAudioBlocked(false);
            }
          })
          .catch(() => {
            if (isActive) {
              setIsAudioBlocked(true);
            }
          });
      }

      const contextRunning = audioCtx.state === 'running';
      if (contextRunning) {
        setIsAudioBlocked(false);
        isSpeakingRef.current = true;
        setIsSpeaking(true);
        setIsWaitingForTeacher(false);
      } else {
        setIsAudioBlocked(true);
      }
      // Immediately clear any partial mic capture when teacher starts speaking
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

      // Attach onended BEFORE start() to prevent iPadOS WebKit from dropping short-chunk callbacks
      source.onended = () => {
        sourceNodesRef.current = sourceNodesRef.current.filter((n) => n !== source);
        if (sourceNodesRef.current.length === 0) {
          isSpeakingRef.current = false;
          setIsSpeaking(false);
          // 350ms post-playback acoustic decay tail prevents room echo from triggering VAD
          micUnlockAtRef.current = Date.now() + 350;
          debugLog('Live', 'Teacher audio playback ended cleanly', {
            waitingForTeacher: waitingForTeacherAudioRef.current,
            ctxState: audioCtx.state,
          });
          if (isFinishedRef.current && closingTurnCompleteRef.current) {
            clearPlaybackEndSafetyTimer();
            closeSessionGracefullyAfterAudio();
          } else if (waitingForTeacherAudioRef.current) {
            // Audio finished before server sent turnComplete: reflect waiting state & keep safety timer armed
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

    const initLiveSession = async () => {
      try {
        debugLog('Live', 'initLiveSession start', { wordCount: words.length, lang: i18n.language });
        const savedDeviceId = localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || '';
        const baseAudioConstraints: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        };
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: savedDeviceId
              ? { ...baseAudioConstraints, deviceId: { ideal: savedDeviceId } }
              : baseAudioConstraints,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
        if (!isActive) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        mediaStreamRef.current = stream;

        const activeDeviceId = stream.getTracks()[0]?.getSettings().deviceId || savedDeviceId;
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

        // Use device native sampleRate (e.g. 48kHz on iPadOS) so simultaneous mic + playback stays stable;
        // PCMProcessor AudioWorklet handles resampling to 16kHz cleanly.
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const audioCtx: AudioContext = new AudioCtx();
        audioContextRef.current = audioCtx;
        audioCtx.onstatechange = () => {
          debugLog('Live', 'AudioContext statechange', { state: audioCtx.state });
          if (isActive && audioCtx.state !== 'running' && audioCtx.state !== 'closed') {
            audioCtx.resume().catch(() => {});
          }
        };

        const mainGainNode = audioCtx.createGain();
        mainGainNode.gain.value = volumeRef.current / 100;
        mainGainNode.connect(audioCtx.destination);
        gainNodeRef.current = mainGainNode;

        if (audioCtx.state !== 'running') {
          const resumed = await resumeAudioContextSafely(audioCtx, 1200);
          debugLog('Live', 'AudioContext initial resume', {
            resumed,
            state: audioCtx.state,
            sampleRate: audioCtx.sampleRate,
          });
          if (!resumed && isActive) {
            setIsAudioBlocked(true);
          }
        } else {
          debugLog('Live', 'AudioContext running', { sampleRate: audioCtx.sampleRate });
        }

        // Resample to 16kHz PCM16 and chunk into 100ms (1600-sample) frames (~10 msgs/sec)
        // while reporting real RMS mic volume for visual feedback.
        const workletCode = `
          class PCMProcessor extends AudioWorkletProcessor {
            constructor() {
              super();
              this.targetRate = 16000;
              this.chunkSize = 1600;
              this.buffer = new Int16Array(this.chunkSize);
              this.bufferOffset = 0;
              this.resampleRatio = sampleRate / this.targetRate;
              this.resamplePos = 0;
              this.sumSquares = 0;
            }

            pushSample(sample) {
              const clamped = Math.max(-1, Math.min(1, sample));
              this.sumSquares += clamped * clamped;
              this.buffer[this.bufferOffset++] = clamped < 0 ? clamped * 32768 : clamped * 32767;
              if (this.bufferOffset >= this.chunkSize) {
                const rms = Math.sqrt(this.sumSquares / this.chunkSize);
                const out = this.buffer;
                this.buffer = new Int16Array(this.chunkSize);
                this.bufferOffset = 0;
                this.sumSquares = 0;
                this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
              }
            }

            process(inputs) {
              const input = inputs[0];
              if (!input || input.length === 0) return true;
              const channelData = input[0];
              if (!channelData || channelData.length === 0) return true;

              if (Math.abs(this.resampleRatio - 1) < 0.001) {
                for (let i = 0; i < channelData.length; i++) {
                  this.pushSample(channelData[i]);
                }
              } else {
                const len = channelData.length;
                while (this.resamplePos < len) {
                  const idx = Math.floor(this.resamplePos);
                  const frac = this.resamplePos - idx;
                  const s0 = channelData[idx];
                  const s1 = idx + 1 < len ? channelData[idx + 1] : s0;
                  this.pushSample(s0 + (s1 - s0) * frac);
                  this.resamplePos += this.resampleRatio;
                }
                this.resamplePos -= len;
              }
              return true;
            }
          }
          registerProcessor('pcm-processor', PCMProcessor);
        `;
        const blob = new Blob([workletCode], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        await audioCtx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);

        const source = audioCtx.createMediaStreamSource(stream);
        mediaSourceNodeRef.current = source;
        const workletNode = new AudioWorkletNode(audioCtx, 'pcm-processor');
        workletNodeRef.current = workletNode;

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
            fallbackTtsPlayerRef.current?.stop();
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
            debugLog('Live', 'Student speech graded', {
              verdict: outcome.verdict,
              heardWord: outcome.heardWord,
              heardLetters: outcome.heardLetters,
              advanced: outcome.advancedWord,
            });
            waitingForTeacherAudioRef.current = true;
            setIsWaitingForTeacher(true);
            if (outcome.advancedWord) {
              setWordCheckpoints({ pronounced: false, spelled: false });
              setLastHeardInfo(null);
              setActiveHint(null);
            } else {
              if (outcome.hintInfo) {
                setActiveHint(outcome.hintInfo);
              }
              const targetWord = outcome.currentWord?.word || '';
              const safe = buildSafeHeardFeedback(outcome, targetWord);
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
            }
          },
          onWordResult: (result, completedCount, totalCount) => {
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
                micUnlockAtRef.current = Date.now() + 350;
                if (!isFinishedRef.current) {
                  scheduleWorkletHealthCheck();
                }
              } else {
                // Ensure mic still unlocks cleanly even if iPadOS WebKit drops source.onended!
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
        }, teacherVoice);

        workletNode.port.onmessage = (e) => {
          if (!isActive || isFinishedRef.current) return;
          lastWorkletFrameAtRef.current = Date.now();
          const payload = e.data as { pcm: ArrayBuffer; rms: number };
          const rms = payload.rms || 0;

          // Strictly mute/gate mic while Teacher is speaking, grading, or during post-playback echo decay!
          const micGated =
            isSpeakingRef.current ||
            isGradingRef.current ||
            waitingForTeacherAudioRef.current ||
            allWordsDoneRef.current ||
            isSimulatingAudioRef.current ||
            mutePhysicalMicRef.current ||
            Date.now() < micUnlockAtRef.current;

          if (micGated) {
            setMicLevel(0);
            if (isRecordingVoiceRef.current) {
              resetLocalRecordingBuffers();
            }
            return;
          }

          const nextLevel = Math.min(100, Math.round(Math.sqrt(rms) * 180));
          setMicLevel(nextLevel);

          const chunk = new Uint8Array(payload.pcm);
          const startThreshold = Math.max(0.022, ambientRmsRef.current * 2.4);
          const stopThreshold = Math.max(0.015, ambientRmsRef.current * 1.6);

          if (!isRecordingVoiceRef.current) {
            // Track gentle ambient noise floor while idle
            if (rms < startThreshold) {
              ambientRmsRef.current = Math.min(
                0.035,
                Math.max(0.006, ambientRmsRef.current * 0.92 + rms * 0.08)
              );
            }

            // Keep 400ms (4 x 100ms) pre-roll so the first syllable is never clipped
            preRollChunksRef.current.push(chunk);
            if (preRollChunksRef.current.length > 4) {
              preRollChunksRef.current.shift();
            }

            if (rms >= startThreshold) {
              speechOnsetFramesRef.current += 1;
              if (speechOnsetFramesRef.current >= 2) {
                isRecordingVoiceRef.current = true;
                silenceFramesRef.current = 0;
                recordedChunksRef.current = [...preRollChunksRef.current];
                preRollChunksRef.current = [];
                setIsRecordingVoice(true);
                debugLog('Live', 'VAD speech onset detected', {
                  rms: Number(rms.toFixed(4)),
                  ambientRms: Number(ambientRmsRef.current.toFixed(4)),
                });
              }
            } else {
              speechOnsetFramesRef.current = 0;
            }
          } else {
            recordedChunksRef.current.push(chunk);
            if (rms < stopThreshold) {
              silenceFramesRef.current += 1;
            } else {
              silenceFramesRef.current = 0;
            }

            // Auto-submit after 1.6s of silence (allows unhurried letter-by-letter spelling) or 15s cap
            const enoughSpeech = recordedChunksRef.current.length >= 6;
            const reachedSilenceEnd = enoughSpeech && silenceFramesRef.current >= 16;
            const reachedMaxTurn = recordedChunksRef.current.length >= 150;
            if (reachedSilenceEnd || reachedMaxTurn) {
              void flushAndSubmitRecording();
            }
          }
        };

        source.connect(workletNode);
        const silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;
        workletNode.connect(silentGain);
        silentGain.connect(audioCtx.destination);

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

    initLiveSession();

    return () => {
      isActive = false;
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
      fallbackTtsPlayerRef.current?.dispose();
      fallbackTtsPlayerRef.current = null;
      stopMicAndSession(true);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
      interruptAudioPlayback();
    };
  }, [words, teacherStyle, teacherVoice, i18n.language, retryCount, finalizeTest, stopMicAndSession, closeSessionGracefullyAfterAudio, resetLocalRecordingBuffers, t]);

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
    const session = sessionRef.current;
    if (!session || isFinishedRef.current || allWordsDoneRef.current || isSendingHelper) return;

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

  const handleMicDeviceChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newDeviceId = e.target.value;
    setSelectedDeviceId(newDeviceId);
    if (newDeviceId) {
      localStorage.setItem(MIC_DEVICE_STORAGE_KEY, newDeviceId);
    }

    const audioCtx = audioContextRef.current;
    const workletNode = workletNodeRef.current;
    if (!audioCtx || !workletNode || audioCtx.state === 'closed') return;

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

  // DEV-only 16kHz PCM simulator
  const injectRealPcmVoice = async (spokenText: string) => {
    if (!import.meta.env.DEV) return;
    const session = sessionRef.current;
    if (!session || isFinishedRef.current || isSimulatingVoice || !spokenText.trim()) return;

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

      await session.submitAudioTurn(rawBytes, 16000);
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
        <div className="flex items-center gap-2.5">
          <h2 className="font-display text-lg sm:text-2xl font-extrabold text-[#1B1B24]">{t('speaking.title')}</h2>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#BEFFDC] text-[#003825] font-bold text-xs">
            <span className="w-2 h-2 rounded-full bg-[#006E4C] animate-pulse" />
            <span>
              {t('speaking.live_status')} · {completedCount}/{words.length}
            </span>
          </span>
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

      {/* Single-Row Horizontally Scrollable Word Progress Strip (scales cleanly to 20 words!) */}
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

            {/* Teacher Gemini encouragement box */}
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
          /* Active Live Turn-Taking Stage */
          <div className="card-edtech rounded-3xl p-5 sm:p-8 w-full flex flex-col items-center gap-5 sm:gap-6 text-center">
            {/* Explicit Multi-State Status Pill: Teacher Speaking / Preparing / Analyzing / Student Listening */}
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
                onClick={async () => {
                  const ctx = audioContextRef.current;
                  if (ctx && ctx.state === 'suspended') {
                    await ctx.resume().catch(() => {});
                  }
                  setIsAudioBlocked(false);
                  if (!isSpeakingRef.current && sessionRef.current) {
                    sessionRef.current.requestRepeat();
                  }
                }}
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

            {/* Turn-Taking Center Orb: Indigo Speaker when Teacher speaks/prepares, Emerald Mic when Student speaks */}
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

              {/* Waveform: animated when Teacher speaks, live real-time mic meter when Student speaks */}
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
                </div>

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
                  <span className="font-bold text-emerald-400">🎙️ DEV 16kHz PCM 真實語音模擬器</span>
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
                    <div className="text-slate-500">等待 Gemini Live 語音與轉錄...</div>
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
