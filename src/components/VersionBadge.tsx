import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { APP_VERSION_INFO, AppVersionInfo, checkForNewVersion, formatBuildTime } from '../utils/version';

interface Props {
  className?: string;
  showBuildTime?: boolean;
}

export function VersionBadge({ className = '', showBuildTime = false }: Props) {
  const { t } = useTranslation();
  const [newVersion, setNewVersion] = useState<AppVersionInfo | null>(null);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const remote = await checkForNewVersion();
      if (active && remote) {
        setNewVersion(remote);
      }
    };
    check();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        check();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const formattedTime = formatBuildTime(APP_VERSION_INFO.buildTime);
  const tooltip = formattedTime
    ? `${APP_VERSION_INFO.fullVersion} (${formattedTime})`
    : APP_VERSION_INFO.fullVersion;

  const displayLabel = showBuildTime
    ? `${APP_VERSION_INFO.shortLabel}${formattedTime ? ` · ${formattedTime}` : ''}`
    : `v${APP_VERSION_INFO.version}`;

  return (
    <span className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      <span
        title={tooltip}
        className="font-code text-[11px] px-2.5 py-0.5 rounded-full bg-[#F0ECF9] text-[#464555] border border-[#DFDCF0] select-all"
      >
        {displayLabel}
      </span>

      {newVersion && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#BEFFDC] text-[#003825] hover:bg-emerald-200 transition-colors cursor-pointer"
          title={newVersion.fullVersion}
        >
          <RefreshCw className="w-3 h-3" />
          {t('app.version.new_available')} ({newVersion.shortLabel})
        </button>
      )}
    </span>
  );
}
