import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  Camera,
  Upload,
  Image as ImageIcon,
  X,
  History,
  FileText,
  Clock,
  RotateCcw,
  ArrowRight,
  Info,
  Loader2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word } from '../types';
import { localizeDefaultLevel, localizeDefaultTopic } from '../i18n/defaults';
import { HistoryTab } from './HistoryTab';
import { ApiErrorBanner } from './ApiErrorBanner';
import { ClassifiedGeminiError } from '../services/gemini';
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
  apiError?: ClassifiedGeminiError | null;
  isGenerating?: boolean;
  onCancelGeneration?: () => void;
  onClearApiError?: () => void;
  onOpenSettings?: () => void;
}

export function SetupScreen({
  onStart,
  onHistoryStart,
  initialDraft,
  apiError = null,
  isGenerating = false,
  onCancelGeneration,
  onClearApiError,
  onOpenSettings,
}: Props) {
  const { t, i18n } = useTranslation();
  const [inputMode, setInputMode] = useState<'topic' | 'image' | 'text' | 'history'>(
    initialDraft?.inputMode || 'topic'
  );
  const [topic, setTopic] = useState(() => {
    const raw = initialDraft?.topic ?? localStorage.getItem('last_topic') ?? '';
    return localizeDefaultTopic(raw, i18n.language);
  });
  const [level, setLevel] = useState(() => {
    const raw = initialDraft?.level ?? localStorage.getItem('last_level') ?? '';
    return localizeDefaultLevel(raw, i18n.language);
  });
  const [count, setCount] = useState(() => {
    if (initialDraft?.count !== undefined) return Math.min(20, Math.max(3, initialDraft.count));
    const saved = localStorage.getItem('last_count');
    const parsed = saved !== null ? parseInt(saved, 10) : 10;
    return Number.isNaN(parsed) ? 10 : Math.min(20, Math.max(3, parsed));
  });
  const [customText, setCustomText] = useState(initialDraft?.customText || '');

  const [selectedImage, setSelectedImage] = useState<File | null>(initialDraft?.selectedImage || null);
  const [imagePreview, setImagePreview] = useState<string | null>(initialDraft?.imagePreview || null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const errorBannerRef = useRef<HTMLDivElement>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    if (apiError && errorBannerRef.current) {
      errorBannerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [apiError]);

  useEffect(() => {
    setTopic((prev) => localizeDefaultTopic(prev, i18n.language));
    setLevel((prev) => localizeDefaultLevel(prev, i18n.language));
  }, [i18n.language]);

  const handleResetAll = () => {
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
        video: { facingMode: 'environment' },
      });
      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setIsCameraOpen(true);
    } catch (err) {
      console.error('Error accessing camera:', err);
      alert(t('setup.errors.camera_denied'));
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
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
          .then((res) => res.blob())
          .then((blob) => {
            const file = new File([blob], 'camera-capture.jpg', { type: 'image/jpeg' });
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
      customText,
    });
  };

  const modeOptions = [
    { id: 'topic' as const, icon: Sparkles },
    { id: 'image' as const, icon: Camera },
    { id: 'text' as const, icon: FileText },
    { id: 'history' as const, icon: History },
  ];

  const rawQuickTopics = t('setup.quick_topics', { returnObjects: true });
  const quickTopics: string[] = Array.isArray(rawQuickTopics)
    ? (rawQuickTopics as string[])
    : [t('setup.defaults.topic')];

  const estimatedMinutes = Math.max(2, Math.round(count * 0.5));
  const isStartDisabled =
    (inputMode === 'topic' && !topic.trim()) ||
    (inputMode === 'image' && (!selectedImage || !imagePreview)) ||
    (inputMode === 'text' && !customText.trim());

  return (
    <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
      <div className="card-edtech rounded-3xl p-5 sm:p-8 space-y-6">
        {/* Compact Welcoming Header (no redundant giant hero) */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-1">
          <div className="space-y-1">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1B1B24] tracking-tight">
              {t('setup.greeting')}
            </h1>
            <p className="text-sm sm:text-base text-[#464555]">{t('setup.subtitle')}</p>
          </div>
          {inputMode === 'topic' && (
            <button
              type="button"
              data-testid="setup-reset-all-btn"
              onClick={handleResetAll}
              className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-bold text-[#3525CD] bg-[#F5F2FF] hover:bg-[#EAE4FF] rounded-xl border border-[#DFD8FF] transition-colors shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('setup.defaults.reset_all')}</span>
            </button>
          )}
        </div>

        {/* Inline API Error / Quota Attribution Banner */}
        {apiError && (
          <div ref={errorBannerRef}>
            <ApiErrorBanner
              error={apiError}
              onDismiss={onClearApiError}
              onOpenSettings={onOpenSettings}
            />
          </div>
        )}

        {/* 7-Language Safe 4-Mode Selector (2x2 on mobile, 4-col on desktop) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5" role="tablist">
          {modeOptions.map(({ id, icon: Icon }) => {
            const active = inputMode === id;
            return (
              <button
                type="button"
                role="tab"
                data-testid={`setup-tab-${id}`}
                aria-selected={active}
                aria-pressed={active}
                disabled={isGenerating}
                key={id}
                onClick={() => {
                  setInputMode(id);
                  trackEvent('setup_tab_selected', { input_mode: id });
                }}
                className={`p-3 sm:px-3.5 sm:py-3 rounded-2xl border-2 font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 text-center leading-snug min-h-[48px] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  active
                    ? 'border-[#4F46E5] bg-[#F2EFFF] text-[#3525CD] shadow-sm'
                    : 'border-[#E3E0F4] bg-[#FCF8FF] text-[#464555] hover:border-[#C7C4D8] hover:bg-white'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#3525CD]' : 'text-[#646278]'}`} />
                <span>{t(`setup.tabs.${id}`)}</span>
              </button>
            );
          })}
        </div>

        {/* Mode Content */}
        <div className="space-y-5">
          {inputMode === 'history' ? (
            <HistoryTab onStartTest={(words, histTopic, histLevel) => onHistoryStart(words, histTopic, histLevel)} />
          ) : inputMode === 'topic' ? (
            <>
              {/* Quick-pick Topic Chips */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-[#464555] uppercase tracking-wider">
                  {t('setup.quick_picks_label')}
                </p>
                <div className="flex flex-wrap gap-2">
                  {quickTopics.map((chip) => {
                    const isSelected = topic.trim() === chip;
                    return (
                      <button
                        type="button"
                        key={chip}
                        onClick={() => {
                          setTopic(chip);
                        }}
                        className={`px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[#3525CD] text-white border-[#3525CD] shadow-xs'
                            : 'bg-[#F5F2FF] text-[#3525CD] border-[#DFD8FF] hover:bg-[#EAE4FF]'
                        }`}
                      >
                        {chip}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-sm font-bold text-[#1B1B24]">{t('setup.level_label')}</label>
                  <input
                    type="text"
                    data-testid="setup-level-input"
                    value={level}
                    onChange={(e) => {
                      setLevel(e.target.value);
                    }}
                    className="w-full text-base p-3.5 border-2 border-[#D8D4EB] rounded-2xl focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 outline-none transition-all bg-white text-[#1B1B24]"
                    placeholder={t('setup.level_placeholder')}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-sm font-bold text-[#1B1B24]">{t('setup.topic_label')}</label>
                  <input
                    type="text"
                    data-testid="setup-topic-input"
                    value={topic}
                    onChange={(e) => {
                      setTopic(e.target.value);
                    }}
                    className="w-full text-base p-3.5 border-2 border-[#D8D4EB] rounded-2xl focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 outline-none transition-all bg-white text-[#1B1B24]"
                    placeholder={t('setup.topic_placeholder')}
                  />
                </div>
              </div>
            </>
          ) : inputMode === 'image' ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="block text-sm sm:text-base font-bold text-[#1B1B24]">{t('setup.image_label')}</label>
                <p className="text-xs sm:text-sm text-[#464555]">{t('setup.photo_hint')}</p>
              </div>

              {!imagePreview ? (
                isCameraOpen ? (
                  <div className="relative rounded-2xl overflow-hidden border-2 border-[#D8D4EB] bg-black aspect-video flex flex-col items-center justify-center">
                    <video ref={videoRef} autoPlay playsInline className="w-full h-full object-cover" />
                    <div className="absolute bottom-4 left-0 right-0 flex justify-center gap-4">
                      <button
                        type="button"
                        data-testid="setup-camera-cancel-btn"
                        onClick={stopCamera}
                        className="px-5 py-2 bg-white/20 backdrop-blur-md text-white rounded-full font-bold hover:bg-white/30 transition-colors cursor-pointer"
                        aria-label={t('setup.camera.cancel')}
                      >
                        {t('setup.camera.cancel')}
                      </button>
                      <button
                        type="button"
                        data-testid="setup-camera-capture-btn"
                        onClick={capturePhoto}
                        className="w-14 h-14 bg-white rounded-full border-4 border-[#4F46E5] shadow-lg hover:scale-105 transition-transform flex items-center justify-center cursor-pointer"
                        aria-label={t('setup.camera.capture')}
                      >
                        <Camera className="w-6 h-6 text-[#3525CD]" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <button
                      type="button"
                      data-testid="setup-camera-open-btn"
                      onClick={startCamera}
                      className="flex flex-col items-center justify-center p-6 sm:p-7 border-2 border-dashed border-[#C7C4D8] bg-[#FCF8FF] rounded-2xl hover:border-[#4F46E5] hover:bg-[#F5F2FF] transition-all group cursor-pointer"
                    >
                      <div className="w-12 h-12 bg-[#F0ECF9] group-hover:bg-[#E2DAFF] rounded-2xl flex items-center justify-center mb-3 transition-colors">
                        <Camera className="w-6 h-6 text-[#3525CD]" />
                      </div>
                      <span className="text-[#1B1B24] font-bold text-sm sm:text-base">{t('setup.camera.live')}</span>
                    </button>

                    <button
                      type="button"
                      data-testid="setup-image-upload-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex flex-col items-center justify-center p-6 sm:p-7 border-2 border-dashed border-[#C7C4D8] bg-[#FCF8FF] rounded-2xl hover:border-[#4F46E5] hover:bg-[#F5F2FF] transition-all group cursor-pointer"
                    >
                      <div className="w-12 h-12 bg-[#F0ECF9] group-hover:bg-[#E2DAFF] rounded-2xl flex items-center justify-center mb-3 transition-colors">
                        <Upload className="w-6 h-6 text-[#3525CD]" />
                      </div>
                      <span className="text-[#1B1B24] font-bold text-sm sm:text-base">{t('setup.camera.upload')}</span>
                    </button>
                  </div>
                )
              ) : (
                <div className="relative rounded-2xl overflow-hidden border-2 border-[#D8D4EB] bg-[#F5F2FF]">
                  <img src={imagePreview} alt="Selected vocabulary list" className="w-full h-48 sm:h-64 object-contain" />
                  <button
                    type="button"
                    data-testid="setup-image-clear-btn"
                    onClick={clearImage}
                    className="absolute top-3 right-3 p-2 bg-white/95 text-[#1B1B24] rounded-full shadow-sm hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                    aria-label={t('setup.camera.clear')}
                  >
                    <X className="w-5 h-5" />
                  </button>
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/65 to-transparent p-3.5">
                    <div className="flex items-center text-white gap-2">
                      <ImageIcon className="w-4 h-4 shrink-0" />
                      <span className="text-xs sm:text-sm font-semibold truncate">
                        {selectedImage?.name || t('setup.camera.selected')}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageSelect} className="hidden" />
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-sm sm:text-base font-bold text-[#1B1B24]">{t('setup.text_label')}</label>
              <p className="text-xs sm:text-sm text-[#464555]">{t('setup.text_hint')}</p>
              <textarea
                data-testid="setup-text-input"
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                className="w-full h-44 text-base p-4 border-2 border-[#D8D4EB] rounded-2xl focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 outline-none transition-all resize-none bg-white text-[#1B1B24]"
                placeholder={t('setup.text_placeholder')}
              />
            </div>
          )}

          {/* Word Count Slider with Min/Max Scale & Estimated Duration */}
          {inputMode !== 'history' && (
            <div className="bg-[#F5F2FF] rounded-2xl p-4 sm:p-5 border border-[#E3E0F4] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-sm sm:text-base font-bold text-[#1B1B24]">
                  {inputMode === 'topic'
                    ? t('setup.units.word_count', { count })
                    : t('setup.units.word_count_max', { count })}
                </label>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold border border-[#FFD7B8]">
                  <Clock className="w-3.5 h-3.5 text-[#FE932C]" />
                  <span>{t('setup.est_minutes', { minutes: estimatedMinutes })}</span>
                </span>
              </div>

              <input
                type="range"
                data-testid="setup-count-slider"
                min="3"
                max="20"
                value={count}
                onChange={(e) => setCount(parseInt(e.target.value, 10))}
                className="w-full h-2.5 bg-[#DFDCF0] rounded-full appearance-none cursor-pointer accent-[#3525CD]"
              />
              <div className="flex justify-between text-xs font-code font-semibold text-[#464555]">
                <span>3</span>
                <span>10</span>
                <span>20</span>
              </div>
            </div>
          )}
        </div>

        {/* Action CTA + Clear Disabled Explanation */}
        {inputMode !== 'history' && (
          <div className="space-y-2.5 pt-1">
            {inputMode === 'image' && isStartDisabled && (
              <p className="flex items-center justify-center gap-1.5 text-xs sm:text-sm font-medium text-[#464555]">
                <Info className="w-4 h-4 text-[#3525CD] shrink-0" />
                <span>{t('setup.image_required_hint')}</span>
              </p>
            )}
            <button
              type="button"
              data-testid="setup-start-btn"
              onClick={handleStart}
              disabled={isStartDisabled || isGenerating}
              className="btn-tactile-primary w-full py-4 px-6 rounded-2xl text-lg sm:text-xl font-bold disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2.5 cursor-pointer"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>{t(`setup.loading.${inputMode}`)}</span>
                </>
              ) : (
                <>
                  <span>{t('setup.start_button')}</span>
                  <ArrowRight className="w-5 h-5" />
                </>
              )}
            </button>
            {isGenerating && onCancelGeneration && (
              <button
                type="button"
                data-testid="setup-cancel-generation-btn"
                onClick={onCancelGeneration}
                className="btn-tactile-outline w-full py-2.5 px-4 rounded-xl text-sm font-bold cursor-pointer"
              >
                {t('settings.cancel')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
