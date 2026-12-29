import React, { useState, useEffect, useRef } from 'react';
import { Mic, Activity, CheckCircle2, ArrowRight, SkipForward, AlertCircle, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { trackMicCheck } from '../services/analytics';
import { resumeAudioContextSafely } from '../services/ttsPlayer';
import { debugLog } from '../services/debugLog';

export const MIC_DEVICE_STORAGE_KEY = 'tutorxyz_mic_device_id';

interface Props {
  onComplete: () => void;
  onSkip: () => void;
  onCancel?: () => void;
  isReady?: boolean;
}

const WAVE_MULTIPLIERS = [0.35, 0.6, 0.9, 1.0, 0.85, 0.55, 0.35];

export function MicCheckScreen({ onComplete, onSkip, onCancel, isReady = true }: Props) {
  const { t } = useTranslation();
  const [micLevel, setMicLevel] = useState(0);
  const [hasDetectedSound, setHasDetectedSound] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    () => localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || ''
  );

  const micStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const detectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const hasDetectedSoundRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    const savedDeviceId = localStorage.getItem(MIC_DEVICE_STORAGE_KEY) || undefined;
    startMic(savedDeviceId);
    return () => {
      isMountedRef.current = false;
      stopMic();
      if (detectionTimerRef.current) clearTimeout(detectionTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (hasDetectedSound && isReady && !detectionTimerRef.current) {
      detectionTimerRef.current = setTimeout(() => {
        trackMicCheck({
          status: 'completed',
          hasDetectedSound: true,
          deviceCount: devices.length,
        });
        onComplete();
      }, 1000);
    }
  }, [hasDetectedSound, isReady, onComplete, devices.length]);

  const startMic = async (deviceId?: string) => {
    stopMic();
    try {
      let stream: MediaStream;
      try {
        const constraints: MediaStreamConstraints = {
          audio: deviceId ? { deviceId: { ideal: deviceId } } : true,
        };
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        // Fallback to OS default microphone if the saved device is no longer available
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      micStreamRef.current = stream;

      const activeDeviceId = stream.getTracks()[0]?.getSettings().deviceId || deviceId || '';
      if (activeDeviceId) {
        setSelectedDeviceId(activeDeviceId);
        localStorage.setItem(MIC_DEVICE_STORAGE_KEY, activeDeviceId);
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx: AudioContext = new AudioCtx();
      audioContextRef.current = audioCtx;

      if (audioCtx.state !== 'running') {
        const resumed = await resumeAudioContextSafely(audioCtx, 1200);
        debugLog('MicCheck', 'AudioContext resume result', {
          resumed,
          state: audioCtx.state,
          sampleRate: audioCtx.sampleRate,
        });
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;
      source.connect(analyser);
      analyserRef.current = analyser;

      if (devices.length === 0) {
        navigator.mediaDevices.enumerateDevices().then((allDevices) => {
          const audioInputs = allDevices.filter((d) => d.kind === 'audioinput');
          setDevices(audioInputs);
          const resolvedId = stream.getTracks()[0]?.getSettings().deviceId || '';
          if (resolvedId) {
            setSelectedDeviceId(resolvedId);
            localStorage.setItem(MIC_DEVICE_STORAGE_KEY, resolvedId);
          }
        });
      }

      setIsInitializing(false);

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      const updateLevel = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(dataArray);

        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i];
        }
        const average = sum / bufferLength;

        const normalized = average / 255;
        const sensitivityBoost = Math.sqrt(normalized) * 100;
        const currentLevel = Math.min(100, sensitivityBoost * 1.5);
        setMicLevel(currentLevel);

        if (currentLevel > 20 && !hasDetectedSoundRef.current) {
          hasDetectedSoundRef.current = true;
          setHasDetectedSound(true);
        }

        animationFrameRef.current = requestAnimationFrame(updateLevel);
      };

      updateLevel();
    } catch (err) {
      if (isMountedRef.current) {
        handleError(err);
      }
    }
  };

  const handleError = (err: any) => {
    console.error('Mic access failed', err);
    let key = 'error_generic';

    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      key = 'error_denied';
    } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      key = 'error_not_found';
    } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      key = 'error_occupied';
    }

    setErrorKey(key);
    setIsInitializing(false);
    trackMicCheck({
      status: 'error',
      errorKey: key,
      hasDetectedSound: false,
      deviceCount: devices.length,
    });
  };

  const handleRetry = () => {
    setErrorKey(null);
    setIsInitializing(true);
    startMic(selectedDeviceId || undefined);
  };

  const handleDeviceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newId = e.target.value;
    setSelectedDeviceId(newId);
    if (newId) {
      localStorage.setItem(MIC_DEVICE_STORAGE_KEY, newId);
    }
    startMic(newId);
  };

  const stopMic = () => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    analyserRef.current = null;
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {});
    }
    audioContextRef.current = null;
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-[70vh] max-w-xl mx-auto px-4 sm:px-6 py-8 text-center">
      <div className="card-edtech rounded-3xl p-6 sm:p-10 w-full space-y-7">
        {/* Status Pill & Heading */}
        <div className="space-y-3">
          {hasDetectedSound && (
            <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#BEFFDC] text-[#003825] text-xs sm:text-sm font-bold">
              <CheckCircle2 className="w-4 h-4" />
              <span>{t('mic_check.success')}</span>
            </span>
          )}
          <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1B1B24]">
            {!isReady
              ? t('mic_check.preparing_content')
              : hasDetectedSound
                ? t('mic_check.success')
                : t('mic_check.title')}
          </h2>
          <p className="text-[#464555] text-sm sm:text-base leading-relaxed">
            {!isReady
              ? t('mic_check.preparing_teacher')
              : hasDetectedSound
                ? t('mic_check.sound_detected_desc')
                : t('mic_check.instruction')}
          </p>
        </div>

        {/* Live Voice Orb & Interactive Waveform */}
        {errorKey ? (
          <div className="bg-red-50 p-5 rounded-2xl flex flex-col items-center gap-4 border border-red-200 text-center">
            <div className="flex items-start gap-3 text-left w-full">
              <AlertCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p className="text-red-900 font-bold text-sm sm:text-base">{t('mic_check.error_permissions_title')}</p>
                <p className="text-red-800 text-xs sm:text-sm leading-relaxed">{t(`mic_check.${errorKey}`)}</p>
                <p className="text-[#464555] text-xs">{t('mic_check.error_dev_tip')}</p>
              </div>
            </div>
            <button
              type="button"
              data-testid="mic-retry-btn"
              onClick={handleRetry}
              className="w-full py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Activity className="w-5 h-5" />
              <span>{t('mic_check.retry')}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-col items-center gap-4">
              <div
                className={`w-24 h-24 rounded-full flex items-center justify-center border-4 transition-all ${
                  hasDetectedSound
                    ? 'bg-[#006E4C] border-[#BEFFDC] text-white shadow-[0_0_28px_rgba(0,110,76,0.28)]'
                    : 'bg-[#3525CD] border-[#DFD8FF] text-white shadow-[0_0_28px_rgba(53,37,205,0.22)]'
                }`}
              >
                {hasDetectedSound ? <CheckCircle2 className="w-11 h-11" /> : <Mic className="w-10 h-10" />}
              </div>

              {/* 7-Bar Live Soundwave */}
              <div className="flex items-center justify-center gap-1.5 h-10" aria-hidden="true">
                {WAVE_MULTIPLIERS.map((mult, idx) => {
                  const barHeight = Math.max(18, Math.min(100, (micLevel > 5 ? micLevel : 18) * mult + 12));
                  return (
                    <div
                      key={idx}
                      className={`w-2 rounded-full transition-all duration-75 ${
                        hasDetectedSound
                          ? idx % 2 === 0
                            ? 'bg-[#006E4C]'
                            : 'bg-[#3525CD]'
                          : 'bg-[#4F46E5]'
                      }`}
                      style={{ height: `${barHeight}%` }}
                    />
                  );
                })}
              </div>

              {!hasDetectedSound && (
                <p className="text-xs sm:text-sm font-semibold text-[#464555] animate-pulse">
                  {t('mic_check.waiting_sound')}
                </p>
              )}
            </div>

            {devices.length > 0 && (
              <div className="text-left space-y-1.5">
                <label className="text-xs font-bold text-[#464555] ml-1">{t('mic_check.select_device')}</label>
                <select
                  data-testid="mic-device-select"
                  value={selectedDeviceId}
                  onChange={handleDeviceChange}
                  className="w-full p-3 bg-[#FCF8FF] border border-[#D8D4EB] rounded-xl text-[#1B1B24] text-sm font-medium outline-none focus:border-[#4F46E5] transition-all"
                >
                  {devices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Microphone ${device.deviceId.slice(0, 5)}...`}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        <div className="pt-1 space-y-2.5">
          <button
            type="button"
            data-testid="mic-continue-btn"
            onClick={() => {
              trackMicCheck({
                status: hasDetectedSound ? 'completed' : 'skipped',
                hasDetectedSound,
                deviceCount: devices.length,
              });
              if (hasDetectedSound) {
                onComplete();
              } else {
                onSkip();
              }
            }}
            disabled={(isInitializing && !errorKey) || !isReady}
            className={`w-full flex items-center justify-center gap-2 py-4 px-6 rounded-2xl font-bold text-base sm:text-lg cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              hasDetectedSound ? 'btn-tactile-emerald' : 'btn-tactile-primary'
            }`}
          >
            {!isReady ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>{t('mic_check.preparing_content')}</span>
              </>
            ) : hasDetectedSound ? (
              <>
                <CheckCircle2 className="w-5 h-5" />
                <span>{t('mic_check.start_practice')}</span>
                <ArrowRight className="w-5 h-5" />
              </>
            ) : (
              <>
                <SkipForward className="w-5 h-5" />
                <span>{t('mic_check.skip')}</span>
                <ArrowRight className="w-5 h-5 opacity-80" />
              </>
            )}
          </button>

          {!isReady && onCancel && (
            <button
              type="button"
              data-testid="mic-cancel-btn"
              onClick={onCancel}
              className="btn-tactile-outline w-full py-2.5 px-4 rounded-xl text-sm font-bold cursor-pointer"
            >
              {t('settings.cancel')}
            </button>
          )}
        </div>
      </div>

      {!hasDetectedSound && <p className="mt-5 text-[#464555] text-xs sm:text-sm font-medium">{t('mic_check.skip_note')}</p>}
    </div>
  );
}
