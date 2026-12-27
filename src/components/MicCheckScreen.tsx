import React, { useState, useEffect, useRef } from 'react';
import { Mic, Activity, CheckCircle2, ArrowRight, SkipForward, AlertCircle, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { trackMicCheck } from '../services/analytics';

interface Props {
  onComplete: () => void;
  onSkip: () => void;
  isReady?: boolean;
}

export function MicCheckScreen({ onComplete, onSkip, isReady = true }: Props) {
  const { t } = useTranslation();
  const [micLevel, setMicLevel] = useState(0);
  const [hasDetectedSound, setHasDetectedSound] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  const micStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const detectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const hasDetectedSoundRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    startMic();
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
      const constraints = { 
        audio: deviceId ? { deviceId: { exact: deviceId } } : true 
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!isMountedRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      micStreamRef.current = stream;
      
      let audioCtx: AudioContext;
      try {
        audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      } catch (e) {
        audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      audioContextRef.current = audioCtx;
      
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;
      source.connect(analyser);
      analyserRef.current = analyser;

      if (devices.length === 0) {
        navigator.mediaDevices.enumerateDevices().then(allDevices => {
          const audioInputs = allDevices.filter(d => d.kind === 'audioinput');
          setDevices(audioInputs);
          if (!deviceId) {
            setSelectedDeviceId(stream.getTracks()[0].getSettings().deviceId || '');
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
        const sensitvityBoost = Math.sqrt(normalized) * 100;
        const currentLevel = Math.min(100, sensitvityBoost * 1.5);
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
    console.error("Mic access failed", err);
    let key = 'error_generic';
    
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      key = "error_denied";
    } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      key = "error_not_found";
    } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      key = "error_occupied";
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
    startMic(newId);
  };

  const stopMic = () => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    analyserRef.current = null;
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(track => track.stop());
      micStreamRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {});
    }
    audioContextRef.current = null;
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] max-w-xl mx-auto p-6 md:p-12 text-center">
      <div className="bg-white rounded-3xl shadow-xl p-8 md:p-12 w-full space-y-8 border border-slate-100">
        <div className="space-y-4">
          <div className={`inline-flex items-center justify-center w-20 h-20 rounded-full mb-2 transition-colors ${
            hasDetectedSound ? 'bg-emerald-100' : 'bg-indigo-100'
          }`}>
            {hasDetectedSound ? (
              <CheckCircle2 className="w-10 h-10 text-emerald-600" />
            ) : (
              <Mic className="w-10 h-10 text-indigo-600" />
            )}
          </div>
          <h2 className="text-3xl font-bold text-slate-800">
            {!isReady ? t('mic_check.preparing_content') : (hasDetectedSound ? t('mic_check.success') : t('mic_check.title'))}
          </h2>
          <p className="text-slate-500 text-lg">
            {!isReady 
              ? t('mic_check.preparing_teacher')
              : (hasDetectedSound 
                  ? t('mic_check.sound_detected_desc') 
                  : t('mic_check.instruction'))}
          </p>
        </div>

        {errorKey ? (
          <div className="bg-red-50 p-6 rounded-2xl flex flex-col items-center gap-4 border border-red-100 text-center">
            <div className="flex items-start gap-3 text-left w-full">
              <AlertCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-2">
                <p className="text-red-800 font-bold">{t('mic_check.error_permissions_title')}</p>
                <p className="text-red-700 text-sm leading-relaxed">{t(`mic_check.${errorKey}`)}</p>
                <p className="text-slate-500 text-xs italic">
                  {t('mic_check.error_dev_tip')}
                </p>
              </div>
            </div>
            <button
              onClick={handleRetry}
              className="w-full py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold transition-colors shadow-lg shadow-red-100 flex items-center justify-center gap-2"
            >
              <Activity className="w-5 h-5" />
              {t('mic_check.retry')}
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {devices.length > 1 && (
              <div className="text-left space-y-2">
                <label className="text-xs font-bold text-slate-400 uppercase tracking-wider ml-1">{t('mic_check.select_device')}</label>
                <select 
                  value={selectedDeviceId}
                  onChange={handleDeviceChange}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-700 text-sm outline-none focus:ring-2 focus:ring-indigo-100 transition-all"
                >
                  {devices.map(device => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Microphone ${device.deviceId.slice(0, 5)}...`}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="relative h-6 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
              <div 
                className={`absolute inset-y-0 left-0 transition-all duration-75 shadow-lg ${
                  hasDetectedSound ? 'bg-emerald-500' : 'bg-indigo-500'
                }`}
                style={{ width: `${micLevel}%` }}
              ></div>
              {micLevel > 10 && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Activity className="w-4 h-4 text-white/50 animate-pulse" />
                </div>
              )}
            </div>
            
            {!hasDetectedSound && (
              <p className="text-sm text-slate-400 animate-pulse">
                {t('mic_check.waiting_sound')}
              </p>
            )}
          </div>
        )}

        <div className="pt-4">
          <button
            type="button"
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
            className={`w-full flex items-center justify-center gap-2 py-5 px-6 rounded-2xl font-bold text-white transition-all shadow-lg text-xl ${
              !isReady
                ? 'bg-slate-300 shadow-none cursor-not-allowed'
                : hasDetectedSound 
                  ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100' 
                  : 'bg-indigo-600 hover:bg-indigo-700 shadow-indigo-100'
            }`}
          >
            {!isReady ? (
              <>
                <Loader2 className="w-6 h-6 animate-spin" />
                {t('mic_check.preparing_content')}
              </>
            ) : hasDetectedSound ? (
              <>
                <CheckCircle2 className="w-6 h-6" />
                {t('mic_check.start_practice')}
              </>
            ) : (
              <>
                <SkipForward className="w-6 h-6" />
                {t('mic_check.skip')}
              </>
            )}
            {isReady && !hasDetectedSound && <ArrowRight className="w-5 h-5 ml-1 opacity-50" />}
          </button>
        </div>
      </div>
      
      {!hasDetectedSound && (
        <p className="mt-8 text-slate-400 text-sm">
          {t('mic_check.skip_note')}
        </p>
      )}
    </div>
  );
}
