import React from 'react';
import {
  AlertTriangle,
  AlertCircle,
  ExternalLink,
  Settings,
  RotateCcw,
  X,
  Clock,
  WifiOff,
  KeyRound,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ClassifiedGeminiError } from '../services/gemini';

interface Props {
  error: ClassifiedGeminiError;
  onRetry?: () => void;
  retryLabel?: string;
  onOpenSettings?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export function ApiErrorBanner({
  error,
  onRetry,
  retryLabel,
  onOpenSettings,
  onDismiss,
  compact = false,
}: Props) {
  const { t } = useTranslation();

  const isQuotaOrOverload =
    error.category === 'quota_exceeded' ||
    error.category === 'service_overloaded' ||
    error.category === 'timeout';
  const isKeyError = error.category === 'invalid_api_key';
  const isNetwork = error.category === 'network_error';
  const showAiStudioLink = error.category === 'quota_exceeded' || isKeyError;

  const Icon = isKeyError
    ? KeyRound
    : isNetwork
      ? WifiOff
      : error.category === 'timeout'
        ? Clock
        : isQuotaOrOverload
          ? AlertTriangle
          : AlertCircle;

  const containerStyle = isQuotaOrOverload
    ? 'bg-[#FFF4EC] border-[#FFD7B8] text-[#6E3900]'
    : 'bg-red-50 border-red-200 text-red-900';

  const badgeStyle = isQuotaOrOverload
    ? 'bg-[#FFDFC4] text-[#6E3900]'
    : 'bg-red-100 text-red-800';

  const iconColor = isQuotaOrOverload ? 'text-[#D97706]' : 'text-[#BA1A1A]';

  return (
    <div
      role="alert"
      data-testid="api-error-banner"
      className={`rounded-2xl border ${containerStyle} ${compact ? 'p-4' : 'p-5'} text-left space-y-3`}
    >
      <div className="flex items-start gap-3">
        <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${iconColor}`} />
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {error.isExternalLimit && (
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${badgeStyle}`}>
                {t('api_status.external_badge')}
              </span>
            )}
            <p className="font-bold text-sm sm:text-base">
              {t(`api_status.errors.${error.category}.title`)}
            </p>
          </div>
          <p className="text-xs sm:text-sm leading-relaxed opacity-95">
            {t(`api_status.errors.${error.category}.desc`)}
          </p>
          {error.category === 'quota_exceeded' && (
            <p className="text-xs leading-relaxed opacity-85 font-medium">
              {t('api_status.errors.quota_exceeded.tip')}
            </p>
          )}
        </div>
        {onDismiss && (
          <button
            type="button"
            data-testid="api-error-dismiss-btn"
            onClick={onDismiss}
            aria-label={t('settings.cancel')}
            className="p-1 rounded-lg hover:bg-black/5 transition-colors shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {(onRetry || onOpenSettings || showAiStudioLink) && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5 pl-8">
          {onRetry && (
            <button
              type="button"
              data-testid="api-error-retry-btn"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#3525CD] hover:bg-[#2A1CB3] text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{retryLabel || t('api_status.retry')}</span>
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              data-testid="api-error-settings-btn"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white/90 hover:bg-white border border-current/20 text-xs font-bold transition-colors cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>{t('api_status.open_settings')}</span>
            </button>
          )}
          {showAiStudioLink && (
            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/70 hover:bg-white border border-current/15 text-xs font-bold transition-colors"
            >
              <span>{t('api_status.check_ai_studio')}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
