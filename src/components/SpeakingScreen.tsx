import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion } from 'motion/react';
import { Mic, Loader2, CheckCircle2, Volume2, ArrowRight, AlertCircle, RotateCcw, RotateCw, Lightbulb, SkipForward } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TestResult, TeacherStyle } from '../types';
import { startLiveSpeakingSession, LiveWordResult } from '../services/gemini';
import { trackSpeakingResult } from '../services/analytics';

interface Props {
  words: Word[];
  onComplete: (results: Partial<TestResult>[]) => void;
  onRestart: () => void;
  teacherStyle: TeacherStyle;
  volume: number;
}

export function SpeakingScreen({ words, onComplete, onRestart, teacherStyle, volume }: Props) {
  const { t, i18n } = useTranslation();
  const [isConnecting, setIsConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [testFinished, setTestFinished] = useState(false);
  const [allWordsDone, setAllWordsDone] = useState(false);
  const [finalFeedback, setFinalFeedback] = useState('');
  const [finalScore, setFinalScore] = useState(0);
  const [wordResults, setWordResults] = useState<Record<string, LiveWordResult>>({});
  const [helperNotice, setHelperNotice] = useState<string | null>(null);
  const [isSendingHelper, setIsSendingHelper] = useState(false);

  // DEV-only 16kHz PCM audio simulator & live transcript inspector
  const [isSimulatingVoice, setIsSimulatingVoice] = useState(false);
  const [mutePhysicalMicInDev, setMutePhysicalMicInDev] = useState(false);
  const [simCustomText, setSimCustomText] = useState('');
  const [devLogs, setDevLogs] = useState<Array<{ role: 'teacher' | 'student' | 'tool'; text: string }>>([]);

  const sessionRef = useRef<any>(null);
  const helperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const isSimulatingAudioRef = useRef<boolean>(false);
  const mutePhysicalMicRef = useRef<boolean>(false);
  const teacherTurnBufRef = useRef<string>('');
  const studentTurnBufRef = useRef<string>('');

  useEffect(() => {
    mutePhysicalMicRef.current = mutePhysicalMicInDev;
  }, [mutePhysicalMicInDev]);

  const nextPlayTimeRef = useRef<number>(0);
  const sourceNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainNodeRef = useRef<GainNode | null>(null);

  const wordResultsRef = useRef<Map<string, LiveWordResult>>(new Map());
  const isFinishedRef = useRef<boolean>(false);
  const allWordsDoneRef = useRef<boolean>(false);
  const autoFinishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume / 100;
    }
  }, [volume]);

  const stopMicAndSession = useCallback((closeSessionImmediately = false) => {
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

  const finalizeTest = useCallback(
    (score?: number, feedback?: string) => {
      if (isFinishedRef.current) return;
      isFinishedRef.current = true;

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

      // Stop capturing mic immediately so no further input keeps the session alive
      stopMicAndSession(false);

      // Close session gracefully after letting any goodbye audio finish (max 3s)
      setTimeout(() => {
        if (sessionRef.current) {
          try {
            sessionRef.current.close();
          } catch {
            // ignore
          }
          sessionRef.current = null;
        }
      }, 3000);

      trackSpeakingResult({
        action: 'completed',
        score: computedScore,
        totalWords: words.length,
        teacherStyle,
      });
    },
    [computeAggregatedScore, stopMicAndSession, t, teacherStyle, words.length]
  );

  // If all words are marked done and AI stops speaking, auto-finalize shortly after in case AI skipped finishTest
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
    setIsConnecting(true);
    setDevLogs([]);
    teacherTurnBufRef.current = '';
    studentTurnBufRef.current = '';

    const interruptAudioPlayback = () => {
      sourceNodesRef.current.forEach((source) => {
        try {
          source.stop();
        } catch {
          // ignore
        }
      });
      sourceNodesRef.current = [];
      if (audioContextRef.current) {
        nextPlayTimeRef.current = audioContextRef.current.currentTime;
      }
      setIsSpeaking(false);
    };

    const playAudioChunk = (base64Audio: string) => {
      const audioCtx = audioContextRef.current;
      if (!audioCtx || audioCtx.state === 'closed') return;

      setIsSpeaking(true);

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

      source.start(startTime);
      nextPlayTimeRef.current = startTime + audioBuffer.duration;

      sourceNodesRef.current.push(source);

      source.onended = () => {
        sourceNodesRef.current = sourceNodesRef.current.filter((n) => n !== source);
        if (sourceNodesRef.current.length === 0) {
          setIsSpeaking(false);
        }
      };
    };

    const initLiveSession = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!isActive) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        mediaStreamRef.current = stream;

        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
          sampleRate: 16000,
        });
        const audioCtx = audioContextRef.current;

        const mainGainNode = audioCtx.createGain();
        mainGainNode.gain.value = volume / 100;
        mainGainNode.connect(audioCtx.destination);
        gainNodeRef.current = mainGainNode;

        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }

        const workletCode = `
          class PCMProcessor extends AudioWorkletProcessor {
            process(inputs) {
              const input = inputs[0];
              if (input && input.length > 0) {
                const channelData = input[0];
                const pcm16 = new Int16Array(channelData.length);
                for (let i = 0; i < channelData.length; i++) {
                  pcm16[i] = Math.max(-1, Math.min(1, channelData[i])) * 32767;
                }
                this.port.postMessage(pcm16.buffer, [pcm16.buffer]);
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
        const workletNode = new AudioWorkletNode(audioCtx, 'pcm-processor');
        workletNodeRef.current = workletNode;

        const sessionPromise = startLiveSpeakingSession(words, teacherStyle, i18n.language, {
          onAudioData: (base64Audio) => {
            if (!isActive) return;
            playAudioChunk(base64Audio);
          },
          onInterrupted: () => {
            if (!isActive) return;
            interruptAudioPlayback();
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

            // Explicit deterministic completion condition: all words tested!
            if (completedCount >= totalCount && !allWordsDoneRef.current) {
              allWordsDoneRef.current = true;
              setAllWordsDone(true);
              // Hard safety deadline in case AI never calls finishTest or audio never idles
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
            if (!isActive || !import.meta.env.DEV) return;
            teacherTurnBufRef.current = '';
            studentTurnBufRef.current = '';
          },
          onTestFinished: (score, feedback) => {
            if (!isActive) return;
            // Extra client-side safety check: only accept finish if all words were tested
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
            setConnectionError(t('speaking.connection_error'));
            setIsConnecting(false);
          },
          onClose: () => {
            if (!isActive || isFinishedRef.current) return;
            // If all words were already completed when the server closed the socket, finalize cleanly
            if (allWordsDoneRef.current || wordResultsRef.current.size >= words.length) {
              finalizeTest();
            } else {
              // Socket closed unexpectedly mid-test: inform user so they can reconnect or proceed
              setConnectionError(t('speaking.connection_error'));
              setIsConnecting(false);
            }
          },
        });

        workletNode.port.onmessage = (e) => {
          if (!isActive || isFinishedRef.current || isSimulatingAudioRef.current || mutePhysicalMicRef.current) return;
          const pcm16 = new Int16Array(e.data);
          let binary = '';
          const bytes = new Uint8Array(pcm16.buffer);
          const len = bytes.byteLength;
          for (let i = 0; i < len; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = window.btoa(binary);
          sessionPromise
            .then((session) => {
              if (!isActive || isFinishedRef.current) return;
              session.sendRealtimeInput({ media: { data: base64, mimeType: 'audio/pcm;rate=16000' } });
            })
            .catch(() => {});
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

        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: t('speaking.initial_prompt') }] }],
          turnComplete: true,
        });
      } catch (error) {
        console.error('Failed to initialize live session:', error);
        if (isActive) {
          setConnectionError(t('speaking.connection_error'));
          setIsConnecting(false);
          trackSpeakingResult({
            action: 'error',
            totalWords: words.length,
            teacherStyle,
          });
        }
      }
    };

    initLiveSession();

    return () => {
      isActive = false;
      if (autoFinishTimerRef.current) {
        clearTimeout(autoFinishTimerRef.current);
        autoFinishTimerRef.current = null;
      }
      if (helperTimerRef.current) {
        clearTimeout(helperTimerRef.current);
        helperTimerRef.current = null;
      }
      stopMicAndSession(true);
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
      interruptAudioPlayback();
    };
  }, [words, teacherStyle, i18n.language, retryCount, finalizeTest, stopMicAndSession, t]);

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

    const currentWord = words.find((w) => !wordResultsRef.current.has(w.word.toLowerCase()));
    let promptText = '';
    let noticeKey = '';

    if (action === 'repeat') {
      promptText = currentWord
        ? `Please repeat the meaning clue "${currentWord.translation}" clearly in the student's language, and ask me to pronounce and spell the English word. DO NOT say the English word aloud!`
        : "Please repeat the current word's meaning clue clearly without saying the English word.";
      noticeKey = 'speaking.helpers.sent_repeat';
    } else if (action === 'hint') {
      promptText = currentWord
        ? `Please give me a small hint (such as the first letter or how many letters it has) for the word "${currentWord.translation}" without revealing the full English word or full spelling yet.`
        : 'Please give me a small spelling hint without saying the full English word.';
      noticeKey = 'speaking.helpers.sent_hint';
    } else {
      promptText = currentWord
        ? `I want to skip the current word ("${currentWord.translation}"). FIRST call recordWordResult for "${currentWord.word}" with passed=false and score=50 BEFORE speaking; then after the tool responds, briefly reveal "${currentWord.word}" and its spelling and ask ONLY the next word's meaning cue (or call finishTest if it was the last word).`
        : 'Please skip this word: first call recordWordResult with passed=false and score=50, then move to the next word.';
      noticeKey = 'speaking.helpers.sent_skip';
    }

    try {
      setIsSendingHelper(true);
      setHelperNotice(t(noticeKey));
      session.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: promptText }] }],
        turnComplete: true,
      });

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

  // DEV-only: synthesizes real 16kHz English PCM audio on the Vite dev server and streams it
  // directly into Gemini Live's sendRealtimeInput audio channel, identical to real microphone speech.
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

      // 16kHz * 2 bytes/sample = 32000 bytes/sec => 3200 bytes per 100ms chunk
      const chunkBytes = 3200;
      const sendPcmChunk = (bytes: Uint8Array) => {
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        session.sendRealtimeInput({
          media: { data: window.btoa(binary), mimeType: 'audio/pcm;rate=16000' },
        });
      };

      for (let offset = 0; offset < rawBytes.byteLength; offset += chunkBytes) {
        if (isFinishedRef.current || !sessionRef.current) break;
        const slice = rawBytes.subarray(offset, Math.min(offset + chunkBytes, rawBytes.byteLength));
        sendPcmChunk(slice);
        await new Promise((r) => setTimeout(r, 95));
      }

      // Send brief trailing silence + explicit audioStreamEnd so Gemini Live VAD closes the turn immediately
      const silenceChunk = new Uint8Array(chunkBytes);
      for (let i = 0; i < 6; i++) {
        if (isFinishedRef.current || !sessionRef.current) break;
        sendPcmChunk(silenceChunk);
        await new Promise((r) => setTimeout(r, 80));
      }
      if (!isFinishedRef.current && sessionRef.current) {
        session.sendRealtimeInput({ audioStreamEnd: true });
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

  return (
    <div className="flex flex-col h-full max-w-4xl mx-auto p-4 sm:p-6 overflow-y-auto">
      <div className="flex flex-wrap justify-between items-center gap-2 mb-6 sm:mb-8">
        <h2 className="text-xl sm:text-2xl font-bold text-slate-700">{t('speaking.title')}</h2>
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            onClick={() => {
              trackSpeakingResult({
                action: 'abandoned',
                totalWords: words.length,
                teacherStyle,
              });
              onRestart();
            }}
            className="px-3 py-2 sm:px-4 sm:py-2 text-xs sm:text-sm font-bold text-slate-500 hover:text-slate-700 hover:bg-slate-200 bg-slate-100 rounded-full transition-colors"
          >
            {t('speaking.cancel')}
          </button>
          <div className="bg-emerald-100 text-emerald-700 px-3 py-2 sm:px-4 sm:py-2 rounded-full font-bold text-xs sm:text-sm flex items-center gap-1 sm:gap-2">
            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
            {t('speaking.live_status')} · {completedCount}/{words.length}
          </div>
        </div>
      </div>

      {/* Per-word live progress bar (hides spelling until each word is tested) */}
      {!isConnecting && !connectionError && (
        <div className="mb-6 bg-white rounded-2xl p-3 sm:p-4 border border-slate-100 shadow-sm">
          <div className="flex justify-between items-center text-xs sm:text-sm font-bold text-slate-500 mb-2">
            <span>{t('speaking.progress_label')}</span>
            <span className="text-indigo-600">
              {completedCount} / {words.length}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {words.map((w, idx) => {
              const res = wordResults[w.word.toLowerCase()];
              const isCurrent = !res && idx === completedCount && !testFinished;
              return (
                <div
                  key={`${w.word}-${idx}`}
                  className={`px-3 py-1 rounded-full text-xs sm:text-sm font-bold flex items-center gap-1.5 transition-all ${
                    res
                      ? res.passed
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-amber-100 text-amber-700'
                      : isCurrent
                        ? 'bg-indigo-100 text-indigo-700 ring-2 ring-indigo-300'
                        : 'bg-slate-100 text-slate-400'
                  }`}
                >
                  {res ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{w.word}</span>
                      <span className="opacity-75">({res.score})</span>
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
      )}

      <div className="flex-1 flex flex-col items-center justify-center">
        {isConnecting ? (
          <div className="flex flex-col items-center gap-4 text-slate-500">
            <div className="relative">
              <Loader2 className="w-12 h-12 animate-spin text-indigo-500" />
            </div>
            <p className="text-lg">{t('speaking.connecting')}</p>
          </div>
        ) : connectionError ? (
          <div className="bg-white p-6 sm:p-8 rounded-3xl shadow-sm border border-red-100 text-center max-w-md w-full space-y-5">
            <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center mx-auto">
              <AlertCircle className="w-8 h-8 text-red-500" />
            </div>
            <p className="text-slate-700 font-medium">{connectionError}</p>
            <div className="flex flex-col gap-3">
              <button
                onClick={() => setRetryCount((c) => c + 1)}
                className="w-full py-3 bg-indigo-600 text-white rounded-2xl font-bold hover:bg-indigo-700 transition-colors flex items-center justify-center gap-2"
              >
                <RotateCcw className="w-4 h-4" />
                {t('speaking.retry_connect')}
              </button>
              <button
                onClick={handleManualFinish}
                className="w-full py-3 bg-slate-100 text-slate-700 rounded-2xl font-bold hover:bg-slate-200 transition-colors flex items-center justify-center gap-2"
              >
                {t('speaking.finish_early_button')}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : testFinished ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-white p-6 sm:p-8 rounded-3xl shadow-sm border border-slate-100 text-center max-w-md w-full"
          >
            <div className="w-16 h-16 sm:w-20 sm:h-20 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 className="w-8 h-8 sm:w-10 sm:h-10 text-emerald-600" />
            </div>
            <h3 className="text-xl sm:text-2xl font-bold text-slate-800 mb-2">{t('speaking.finished_title')}</h3>
            <p className="text-sm sm:text-base text-slate-600 mb-6">{finalFeedback}</p>
            <div className="text-3xl sm:text-4xl font-black text-indigo-600 mb-8">
              {finalScore} {t('speaking.score_unit')}
            </div>

            <button
              onClick={handleFinish}
              className="w-full py-3 sm:py-4 bg-indigo-600 text-white rounded-2xl font-bold text-base sm:text-lg hover:bg-indigo-700 transition-colors"
            >
              {t('speaking.next_button')}
            </button>
          </motion.div>
        ) : (
          <div className="flex flex-col items-center gap-6 sm:gap-8 w-full max-w-md">
            <div className="relative">
              <motion.div
                animate={{
                  scale: isSpeaking ? [1, 1.1, 1] : 1,
                  boxShadow: isSpeaking
                    ? '0 0 40px rgba(99, 102, 241, 0.4)'
                    : '0 0 0px rgba(99, 102, 241, 0)',
                }}
                transition={{ repeat: Infinity, duration: 1.5 }}
                className="w-32 h-32 sm:w-40 sm:h-40 bg-gradient-to-br from-indigo-500 to-violet-600 rounded-full flex items-center justify-center shadow-xl z-10 relative"
              >
                <Volume2 className={`w-12 h-12 sm:w-16 sm:h-16 text-white ${isSpeaking ? 'animate-pulse' : ''}`} />
              </motion.div>

              {isSpeaking && (
                <>
                  <motion.div
                    animate={{ scale: [1, 1.5], opacity: [0.5, 0] }}
                    transition={{ repeat: Infinity, duration: 1.5 }}
                    className="absolute inset-0 bg-indigo-400 rounded-full -z-10"
                  />
                  <motion.div
                    animate={{ scale: [1, 1.8], opacity: [0.3, 0] }}
                    transition={{ repeat: Infinity, duration: 1.5, delay: 0.3 }}
                    className="absolute inset-0 bg-indigo-300 rounded-full -z-10"
                  />
                </>
              )}
            </div>

            <div className="text-center">
              <h3 className="text-xl sm:text-2xl font-bold text-slate-800 mb-2">Teacher Gemini</h3>
              <p className="text-sm sm:text-base text-slate-500">
                {allWordsDone
                  ? t('speaking.wrapping_up')
                  : isSpeaking
                    ? t('speaking.ai_speaking')
                    : t('speaking.ai_listening')}
              </p>
            </div>

            <div className="bg-white p-4 sm:p-6 rounded-3xl shadow-sm border border-slate-100 w-full flex items-center gap-4">
              <div
                className={`w-10 h-10 sm:w-12 sm:h-12 rounded-full flex items-center justify-center ${
                  isSpeaking ? 'bg-slate-100 text-slate-400' : 'bg-emerald-100 text-emerald-600'
                }`}
              >
                <Mic className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div className="flex-1">
                <p className="text-sm sm:text-base font-medium text-slate-700">{t('speaking.mic_label')}</p>
                <p className="text-xs sm:text-sm text-slate-500">
                  {isSpeaking ? t('speaking.mic_wait') : t('speaking.mic_active')}
                </p>
              </div>
              {!isSpeaking && (
                <div className="flex gap-0.5 sm:gap-1 h-5 sm:h-6 items-center">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <motion.div
                      key={i}
                      animate={{ height: ['20%', '100%', '20%'] }}
                      transition={{ repeat: Infinity, duration: 0.5 + i * 0.1 }}
                      className="w-1 sm:w-1.5 bg-emerald-500 rounded-full"
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Quick helper buttons for learners: Repeat / Hint / Skip */}
            <div className="w-full space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => sendTeacherHelper('repeat')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-white border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 shadow-xs"
                >
                  <RotateCw className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('speaking.helpers.repeat')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendTeacherHelper('hint')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-white border border-slate-200 hover:border-amber-300 hover:bg-amber-50 text-slate-700 hover:text-amber-700 rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 shadow-xs"
                >
                  <Lightbulb className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('speaking.helpers.hint')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendTeacherHelper('skip')}
                  disabled={allWordsDone || isSendingHelper}
                  className="py-2.5 px-3 bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-100 text-slate-600 rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 shadow-xs"
                >
                  <SkipForward className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t('speaking.helpers.skip')}</span>
                </button>
              </div>
              {helperNotice && (
                <p className="text-xs text-center font-medium text-indigo-600 animate-pulse">{helperNotice}</p>
              )}
            </div>

            <p className="text-xs sm:text-sm text-slate-400 text-center whitespace-pre-line">
              {t('speaking.instruction_en_only')}
            </p>

            {/* Escape hatch so the user is never stuck even if they want to finish and proceed to written test */}
            <button
              type="button"
              onClick={handleManualFinish}
              className={`w-full py-3 rounded-2xl font-bold text-sm sm:text-base transition-colors flex items-center justify-center gap-2 ${
                allWordsDone || completedCount >= words.length
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-md'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {t('speaking.finish_early_button')}
              <ArrowRight className="w-4 h-4" />
            </button>

            {/* DEV-only real 16kHz PCM voice simulator & Live transcript debugger */}
            {import.meta.env.DEV && (
              <div className="w-full bg-slate-900 text-slate-100 rounded-2xl p-4 space-y-3 text-left border border-slate-700">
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
                          {log.role === 'teacher' ? '🤖 Teacher: ' : log.role === 'student' ? '🧑 Heard: ' : '🔧 Tool: '}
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
