import React, { useState, useRef, useEffect } from 'react';
import { Activity, Radio, AlertTriangle, Settings, RotateCcw, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApiActivity, resetApiActivityStats, ApiActivityEntry } from '../services/apiActivity';

interface Props {
  onOpenSettings?: () => void;
}

export function ApiActivityIndicator({ onOpenSettings }: Props) {
  const { t } = useTranslation();
  const activity = useApiActivity();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const isError = activity.lastErrorKind === 'error' || activity.lastErrorKind === 'rate_limited';
  const isActive = activity.activeCount > 0 || activity.isPulsing;
  const isLive = activity.liveConnected;

  // Hardware HDD-LED style state colors
  let ledColorClass = 'bg-slate-300';
  let ledRingClass = '';
  let pillClass = 'bg-[#F5F2FF] border-[#D5CEFF] text-[#464555] hover:border-[#4F46E5]';
  let statusText = t('api_led.status_idle');

  if (isActive) {
    ledColorClass = 'bg-[#F59E0B] shadow-[0_0_8px_rgba(245,158,11,0.9)]';
    ledRingClass = 'animate-ping bg-[#F59E0B]/70';
    pillClass = 'bg-[#FFF7ED] border-[#FDBA74] text-[#9A3412]';
    statusText = activity.activeEntry
      ? t(`api_led.ops.${activity.activeEntry.operation}`, {
          defaultValue: t('api_led.status_active'),
        })
      : t('api_led.status_active');
  } else if (isLive) {
    ledColorClass = activity.liveStreaming
      ? 'bg-[#10B981] shadow-[0_0_10px_rgba(16,185,129,0.95)] scale-110'
      : 'bg-[#10B981] shadow-[0_0_6px_rgba(16,185,129,0.6)]';
    ledRingClass = activity.liveStreaming ? 'animate-ping bg-[#10B981]/75' : 'animate-pulse bg-[#10B981]/35';
    pillClass = 'bg-[#ECFDF5] border-[#6EE7B7] text-[#065F46]';
    statusText = activity.liveStreaming ? t('api_led.status_live_streaming') : t('api_led.status_live');
  } else if (isError) {
    ledColorClass = 'bg-[#EF4444] shadow-[0_0_8px_rgba(239,68,68,0.85)]';
    pillClass = 'bg-red-50 border-red-200 text-[#991B1B]';
    statusText =
      activity.lastErrorKind === 'rate_limited'
        ? t('api_led.status_rate_limited')
        : t('api_led.status_error');
  }

  const formatDuration = (ms?: number) => {
    if (ms === undefined) return '...';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  };

  const renderStatusDot = (entry: ApiActivityEntry) => {
    if (entry.status === 'running') {
      return <span className="w-2 h-2 rounded-full bg-[#F59E0B] animate-pulse shrink-0" />;
    }
    if (entry.status === 'rate_limited') {
      return <span className="w-2 h-2 rounded-full bg-[#D97706] shrink-0" />;
    }
    if (entry.status === 'error') {
      return <span className="w-2 h-2 rounded-full bg-[#DC2626] shrink-0" />;
    }
    return <span className="w-2 h-2 rounded-full bg-[#059669] shrink-0" />;
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-full border text-xs font-bold transition-all cursor-pointer select-none ${pillClass}`}
        title={`${t('api_led.tooltip_prefix')}: ${statusText}`}
        aria-label={`${t('api_led.tooltip_prefix')}: ${statusText}`}
        aria-expanded={open}
        data-testid="gemini-api-led"
        data-api-state={isActive ? 'active' : isLive ? 'live' : isError ? 'error' : 'idle'}
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
          {ledRingClass && <span className={`absolute inline-flex h-full w-full rounded-full ${ledRingClass}`} />}
          <span className={`relative inline-flex rounded-full h-2.5 w-2.5 transition-all duration-150 ${ledColorClass}`} />
        </span>
        <span className="hidden sm:inline font-code tracking-tight">Gemini</span>
        {activity.counts.total > 0 && (
          <span className="hidden xl:inline font-code text-[11px] opacity-75">
            ({activity.counts.total})
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('api_led.panel_title')}
          className="absolute right-0 mt-2 w-80 sm:w-96 max-w-[calc(100vw-24px)] rounded-2xl bg-white border border-[#DFDCF0] shadow-xl z-40 overflow-hidden text-left"
        >
          {/* Header */}
          <div className="px-4 py-3 bg-[#F8F6FF] border-b border-[#E3E0F4] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isLive ? (
                <Radio className="w-4 h-4 text-[#059669] shrink-0" />
              ) : isError ? (
                <AlertTriangle className="w-4 h-4 text-[#DC2626] shrink-0" />
              ) : (
                <Activity className="w-4 h-4 text-[#3525CD] shrink-0" />
              )}
              <span className="font-display font-bold text-sm text-[#1B1B24] truncate">
                {t('api_led.panel_title')}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {activity.counts.total > 0 && (
                <button
                  type="button"
                  data-testid="api-led-clear-btn"
                  onClick={resetApiActivityStats}
                  className="p-1.5 rounded-lg text-[#464555] hover:bg-[#EAE4FF] hover:text-[#3525CD] transition-colors cursor-pointer"
                  title={t('api_led.clear_stats')}
                  aria-label={t('api_led.clear_stats')}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                data-testid="api-led-close-btn"
                onClick={() => setOpen(false)}
                className="p-1.5 rounded-lg text-[#464555] hover:bg-[#EAE4FF] transition-colors cursor-pointer"
                aria-label={t('settings.cancel')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Current live status strip */}
          <div className="px-4 py-2.5 border-b border-[#F0ECF9] flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#464555]">{t('api_led.current_status')}</span>
            <span className="inline-flex items-center gap-1.5 font-bold text-[#1B1B24] truncate">
              <span className={`w-2 h-2 rounded-full shrink-0 ${ledColorClass}`} />
              <span className="truncate">{statusText}</span>
            </span>
          </div>

          {/* Session call counters */}
          <div className="p-3.5 grid grid-cols-4 gap-2 border-b border-[#F0ECF9] bg-[#FCF8FF]">
            <div className="rounded-xl bg-white border border-[#E3E0F4] p-2 text-center">
              <div className="font-code font-extrabold text-base text-[#3525CD]">{activity.counts.standard}</div>
              <div className="text-[10px] font-bold text-[#464555] leading-tight mt-0.5">
                {t('api_led.stat_text')}
              </div>
            </div>
            <div className="rounded-xl bg-white border border-[#E3E0F4] p-2 text-center">
              <div className="font-code font-extrabold text-base text-[#D97706]">{activity.counts.tts}</div>
              <div className="text-[10px] font-bold text-[#464555] leading-tight mt-0.5">
                {t('api_led.stat_tts')}
              </div>
            </div>
            <div className="rounded-xl bg-white border border-[#E3E0F4] p-2 text-center">
              <div className="font-code font-extrabold text-base text-[#7C3AED]">{activity.counts.asr}</div>
              <div className="text-[10px] font-bold text-[#464555] leading-tight mt-0.5">
                {t('api_led.stat_asr')}
              </div>
            </div>
            <div className="rounded-xl bg-white border border-[#E3E0F4] p-2 text-center">
              <div className="font-code font-extrabold text-base text-[#006E4C]">{activity.counts.liveSessions}</div>
              <div className="text-[10px] font-bold text-[#464555] leading-tight mt-0.5">
                {t('api_led.stat_live')}
              </div>
            </div>
          </div>

          {/* Recent operations */}
          <div className="p-3.5 space-y-2 max-h-56 overflow-y-auto">
            <div className="text-[11px] font-bold text-[#646278] uppercase tracking-wider">
              {t('api_led.recent_title')}
            </div>
            {activity.recent.length === 0 ? (
              <p className="text-xs text-[#646278] py-3 text-center">{t('api_led.recent_empty')}</p>
            ) : (
              <ul className="space-y-1.5">
                {activity.recent.slice(0, 6).map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#F8F6FF] border border-[#ECE8F8] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {renderStatusDot(item)}
                      <div className="min-w-0">
                        <div className="font-bold text-[#1B1B24] truncate">
                          {t(`api_led.ops.${item.operation}`, { defaultValue: item.operation })}
                        </div>
                        {item.model && (
                          <div className="font-code text-[10px] text-[#646278] truncate">{item.model}</div>
                        )}
                      </div>
                    </div>
                    <span className="font-code text-[11px] font-semibold text-[#464555] shrink-0">
                      {formatDuration(item.durationMs)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Footer hint */}
          <div className="px-4 py-2.5 bg-[#F8F6FF] border-t border-[#E3E0F4] flex items-center justify-between gap-2 text-[11px] text-[#464555]">
            <span className="flex items-center gap-1 leading-snug">
              <Sparkles className="w-3.5 h-3.5 text-[#3525CD] shrink-0" />
              <span>{t('api_led.led_legend')}</span>
            </span>
            {onOpenSettings && (
              <button
                type="button"
                data-testid="api-led-settings-btn"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#D5CEFF] text-[#3525CD] hover:bg-[#F2EFFF] font-bold shrink-0 cursor-pointer"
              >
                <Settings className="w-3 h-3" />
                <span>{t('app.nav.settings')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
