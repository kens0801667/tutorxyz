import React, { useState, useRef, useEffect } from 'react';
import { BookOpen, Loader2, Camera, Upload, Image as ImageIcon, X, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word } from '../types';
import { HistoryTab } from './HistoryTab';
import { trackEvent } from '../services/analytics';

export interface SetupDraft {
  inputMode: 'topic' | 'image' | 'text' | 'history';
  topic: string;
  level: string;
  count: number;
  customText: string;
  selectedImage: File | null;
  imagePreview: string | null;
}

interface Props {
  onStart: (config: any) => void;
  onHistoryStart: (words: Word[], topic: string, level: string) => void;
  initialDraft?: SetupDraft | null;
}

export function SetupScreen({ onStart, onHistoryStart, initialDraft }: Props) {
  const { t, i18n } = useTranslation();
  const [inputMode, setInputMode] = useState<'topic' | 'image' | 'text' | 'history'>(
    initialDraft?.inputMode || 'topic'
  );
  const [topic, setTopic] = useState(() => {
    if (initialDraft?.topic !== undefined) return initialDraft.topic;
    const saved = localStorage.getItem('last_topic');
    return saved !== null ? saved : t('setup.defaults.topic');
  });
  const [level, setLevel] = useState(() => {
    if (initialDraft?.level !== undefined) return initialDraft.level;
    const saved = localStorage.getItem('last_level');
    return saved !== null ? saved : t('setup.defaults.level');
  });
  const [count, setCount] = useState(() => {
    if (initialDraft?.count !== undefined) return Math.min(20, Math.max(3, initialDraft.count));
    const saved = localStorage.getItem('last_count');
    const parsed = saved !== null ? parseInt(saved, 10) : 10;
    return Number.isNaN(parsed) ? 10 : Math.min(20, Math.max(3, parsed));
  });
  const [customText, setCustomText] = useState(initialDraft?.customText || '');

  const hasEditedTopicRef = useRef(
    initialDraft?.topic !== undefined || localStorage.getItem('last_topic') !== null
  );
  const hasEditedLevelRef = useRef(
    initialDraft?.level !== undefined || localStorage.getItem('last_level') !== null
  );

  const [selectedImage, setSelectedImage] = useState<File | null>(initialDraft?.selectedImage || null);
  const [imagePreview, setImagePreview] = useState<string | null>(initialDraft?.imagePreview || null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    if (!hasEditedTopicRef.current) {
      setTopic(t('setup.defaults.topic'));
    }
    if (!hasEditedLevelRef.current) {
      setLevel(t('setup.defaults.level'));
    }
  }, [i18n.language, t]);

  const handleResetAll = () => {
    hasEditedLevelRef.current = false;
    hasEditedTopicRef.current = false;
    setLevel(t('setup.defaults.level'));
    setTopic(t('setup.defaults.topic'));
    localStorage.removeItem('last_level');
    localStorage.removeItem('last_topic');
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, []);

  useEffect(() => {
    if (isCameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [isCameraOpen]);

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setSelectedImage(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const clearImage = () => {
    setSelectedImage(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' }
      });
      if (!isMountedRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      setIsCameraOpen(true);
    } catch (err) {
      console.error("Error accessing camera:", err);
      alert(t('setup.errors.camera_denied'));
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    setIsCameraOpen(false);
  };

  const capturePhoto = () => {
    if (videoRef.current) {
      const canvas = document.createElement('canvas');
      canvas.width = videoRef.current.videoWidth;
      canvas.height = videoRef.current.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg');
        setImagePreview(dataUrl);
        
        fetch(dataUrl)
          .then(res => res.blob())
          .then(blob => {
            const file = new File([blob], "camera-capture.jpg", { type: "image/jpeg" });
            setSelectedImage(file);
          });
          
        stopCamera();
      }
    }
  };

  const handleStart = () => {
    if (inputMode === 'topic') {
      localStorage.setItem('last_topic', topic);
      localStorage.setItem('last_level', level);
      localStorage.setItem('last_count', count.toString());
    }

    onStart({
      inputMode,
      topic,
      level,
      count,
      selectedImage,
      imagePreview,
      customText
    });
  };

  return (
    <div className="flex flex-col items-center justify-center h-full max-w-2xl mx-auto p-4 sm:p-8">
      <div className="bg-white rounded-3xl shadow-xl p-6 sm:p-10 w-full space-y-8">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-20 h-20 bg-indigo-100 rounded-full mb-4">
            <BookOpen className="w-10 h-10 text-indigo-600" />
          </div>
          <h1 className="text-4xl sm:text-5xl font-extrabold text-slate-800 tracking-tight">{t('login.title')}</h1>
          <h2 className="text-xl sm:text-2xl font-bold text-indigo-600">{t('setup.title')}</h2>
          <p className="text-slate-500 text-base sm:text-lg pt-1">{t('setup.subtitle')}</p>
        </div>

        <div className="flex p-1 bg-slate-100 rounded-xl overflow-x-auto">
          {(['topic', 'image', 'text', 'history'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              onClick={() => {
                setInputMode(mode);
                trackEvent('setup_tab_selected', { input_mode: mode });
              }}
              aria-pressed={inputMode === mode}
              className={`flex-1 py-3 px-2 text-sm sm:text-base font-medium rounded-lg transition-all whitespace-nowrap flex items-center justify-center gap-1 cursor-pointer ${
                inputMode === mode 
                  ? 'bg-white text-indigo-600 shadow-sm' 
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {mode === 'history' && <History className="w-4 h-4" />}
              {t(`setup.tabs.${mode}`)}
            </button>
          ))}
        </div>

        <div className="space-y-6">
          {inputMode === 'history' ? (
            <HistoryTab onStartTest={(words, topic, level) => onHistoryStart(words, topic, level)} />
          ) : inputMode === 'topic' ? (
            <>
              <div className="flex justify-end -mb-2">
                <button
                  type="button"
                  onClick={handleResetAll}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors border border-indigo-100"
                >
                  <History className="w-4 h-4" />
                  {t('setup.defaults.reset_all')}
                </button>
              </div>

              <div>
                <label className="block text-lg font-medium text-slate-700 mb-2">{t('setup.level_label')}</label>
                <input 
                  type="text" 
                  value={level}
                  onChange={(e) => {
                    hasEditedLevelRef.current = true;
                    setLevel(e.target.value);
                  }}
                  className="w-full text-xl p-4 border-2 border-slate-200 rounded-2xl focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 outline-none transition-all bg-white"
                  placeholder={t('setup.level_placeholder')}
                />
              </div>

              <div>
                <label className="block text-lg font-medium text-slate-700 mb-2">{t('setup.topic_label')}</label>
                <input 
                  type="text" 
                  value={topic}
                  onChange={(e) => {
                    hasEditedTopicRef.current = true;
                    setTopic(e.target.value);
                  }}
                  className="w-full text-xl p-4 border-2 border-slate-200 rounded-2xl focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 outline-none transition-all"
                  placeholder={t('setup.topic_placeholder')}
                />
              </div>
            </>
          ) : inputMode === 'image' ? (
            <div className="space-y-4">
              <label className="block text-lg font-medium text-slate-700 mb-2">{t('setup.image_label')}</label>
              
              {!imagePreview ? (
                isCameraOpen ? (
                  <div className="relative rounded-2xl overflow-hidden border-2 border-slate-200 bg-black aspect-video flex flex-col items-center justify-center">
                    <video 
                      ref={videoRef} 
                      autoPlay 
                      playsInline 
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute bottom-4 left-0 right-0 flex justify-center gap-4">
                      <button
                        onClick={stopCamera}
                        className="px-6 py-2 bg-white/20 backdrop-blur-md text-white rounded-full font-medium hover:bg-white/30 transition-colors"
                        aria-label={t('setup.camera.cancel')}
                      >
                        {t('setup.camera.cancel')}
                      </button>
                      <button
                        onClick={capturePhoto}
                        className="w-14 h-14 bg-white rounded-full border-4 border-indigo-500 shadow-lg hover:scale-105 transition-transform flex items-center justify-center"
                        aria-label={t('setup.camera.capture')}
                      >
                        <Camera className="w-6 h-6 text-indigo-600" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-4">
                    <button
                      onClick={startCamera}
                      className="flex flex-col items-center justify-center p-6 sm:p-8 border-2 border-dashed border-slate-300 rounded-2xl hover:border-indigo-500 hover:bg-indigo-50 transition-all group"
                    >
                      <div className="w-14 h-14 bg-slate-100 group-hover:bg-indigo-100 rounded-full flex items-center justify-center mb-4 transition-colors">
                        <Camera className="w-7 h-7 text-slate-500 group-hover:text-indigo-600" />
                      </div>
                      <span className="text-slate-600 font-medium">{t('setup.camera.live')}</span>
                    </button>
                    
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="flex flex-col items-center justify-center p-6 sm:p-8 border-2 border-dashed border-slate-300 rounded-2xl hover:border-indigo-500 hover:bg-indigo-50 transition-all group"
                    >
                      <div className="w-14 h-14 bg-slate-100 group-hover:bg-indigo-100 rounded-full flex items-center justify-center mb-4 transition-colors">
                        <Upload className="w-7 h-7 text-slate-500 group-hover:text-indigo-600" />
                      </div>
                      <span className="text-slate-600 font-medium">{t('setup.camera.upload')}</span>
                    </button>
                  </div>
                )
              ) : (
                <div className="relative rounded-2xl overflow-hidden border-2 border-slate-200 bg-slate-50">
                  <img 
                    src={imagePreview} 
                    alt="Selected vocabulary list" 
                    className="w-full h-48 sm:h-64 object-contain"
                  />
                  <button
                    onClick={clearImage}
                    className="absolute top-3 right-3 p-2 bg-white/90 backdrop-blur-sm text-slate-700 rounded-full shadow-sm hover:bg-red-50 hover:text-red-600 transition-colors"
                    aria-label={t('setup.camera.clear')}
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent p-4">
                    <div className="flex items-center text-white gap-2">
                      <ImageIcon className="w-4 h-4" />
                      <span className="text-sm font-medium truncate">{selectedImage?.name || t('setup.camera.selected')}</span>
                    </div>
                  </div>
                </div>
              )}
              
              <input
                type="file"
                accept="image/*"
                ref={fileInputRef}
                onChange={handleImageSelect}
                className="hidden"
              />
            </div>
          ) : (
            <div className="space-y-4">
              <label className="block text-lg font-medium text-slate-700 mb-2">{t('setup.text_label')}</label>
              <textarea
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                className="w-full h-48 text-lg p-4 border-2 border-slate-200 rounded-2xl focus:border-indigo-500 focus:ring-4 focus:ring-indigo-100 outline-none transition-all resize-none bg-white"
                placeholder={t('setup.text_placeholder')}
              />
            </div>
          )}

          {inputMode !== 'history' && (
            <div className="space-y-6">
              <div>
                <label className="block text-lg font-medium text-slate-700 mb-2">
                  {inputMode === 'topic' 
                    ? t('setup.units.word_count', { count }) 
                    : t('setup.units.word_count_max', { count })}
                </label>
                <input 
                  type="range" 
                  min="3" 
                  max="20" 
                  value={count}
                  onChange={(e) => setCount(parseInt(e.target.value))}
                  className="w-full h-3 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-indigo-600"
                />
              </div>
            </div>
          )}
        </div>

        {inputMode !== 'history' && (
          <button
            type="button"
            onClick={handleStart}
            disabled={
              (inputMode === 'topic' && !topic.trim()) ||
              (inputMode === 'image' && (!selectedImage || !imagePreview)) ||
              (inputMode === 'text' && !customText.trim())
            }
            className="w-full py-5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-2xl font-bold rounded-2xl shadow-lg shadow-indigo-200 transition-all flex items-center justify-center gap-3 active:scale-[0.98]"
          >
            {t('setup.start_button')}
          </button>
        )}
      </div>
    </div>
  );
}
