import React, { useState } from 'react';
import {
  Bug,
  Upload,
  Copy,
  Download,
  Trash2,
  X,
  Check,
  Loader2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  useDebugState,
  clearDebugLogs,
  setDebugModeEnabled,
  formatDebugReportJson,
  uploadDebugLogToSentry,
} from '../services/debugLog';
import { APP_VERSION_INFO } from '../utils/version';

export function DebugOverlay() {
  const { enabled, logs } = useDebugState();
  const [isOpen, setIsOpen] = useState(false);
  const [userNote, setUserNote] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{
    type: 'success' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  if (!enabled) return null;

  const handleUpload = async () => {
    if (isUploading) return;
    setIsUploading(true);
    setUploadStatus(null);
    try {
      const res = await uploadDebugLogToSentry(userNote);
      if (res.uploaded) {
        setUploadStatus({
          type: 'success',
          text: `已上傳至 Sentry！Event ID: ${res.eventId || 'OK'}`,
        });
      } else if (res.reason === 'no_dsn') {
        setUploadStatus({
          type: 'warn',
          text: '此環境未設定 Sentry DSN，請改用「複製 Log」或「下載 JSON」。',
        });
      } else {
        setUploadStatus({
          type: 'error',
          text: `上傳失敗：${res.errorMessage || '請改用複製或下載'}`,
        });
      }
    } finally {
      setIsUploading(false);
    }
  };

  const handleCopy = async () => {
    const text = formatDebugReportJson(userNote);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for older iPadOS WebKit clipboard restrictions
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        setUploadStatus({
          type: 'warn',
          text: '無法自動複製，請改點「下載 JSON」。',
        });
      }
      document.body.removeChild(ta);
    }
  };

  const handleDownload = () => {
    const json = formatDebugReportJson(userNote);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tutorxyz-debug-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const errorCount = logs.filter((l) => l.level === 'error').length;

  return (
    <div className="fixed bottom-3 right-3 z-50 max-w-[calc(100vw-24px)] font-sans">
      {!isOpen ? (
        <button
          type="button"
          data-testid="debug-overlay-toggle"
          onClick={() => setIsOpen(true)}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-slate-900/95 text-white border border-slate-700 shadow-lg text-xs font-bold hover:bg-slate-800 cursor-pointer"
        >
          <Bug className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Debug ({logs.length})</span>
          {errorCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px]">
              {errorCount} err
            </span>
          )}
          <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
        </button>
      ) : (
        <div
          role="dialog"
          aria-label="Debug diagnostics panel"
          className="w-[min(520px,calc(100vw-24px))] max-h-[75vh] bg-slate-950 text-slate-100 rounded-2xl border border-slate-700 shadow-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bug className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="text-xs font-bold truncate">
                Debug Mode · {APP_VERSION_INFO.shortLabel} ({logs.length} logs)
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                title="收合"
                aria-label="Collapse debug panel"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setDebugModeEnabled(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800 cursor-pointer"
                title="關閉 Debug 模式"
                aria-label="Disable debug mode"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Note & Action Bar */}
          <div className="p-3 bg-slate-900/60 border-b border-slate-800 space-y-2">
            <input
              type="text"
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
              placeholder="備註目前卡住的步驟（例如：iPad airplane 講解轉圈 / Live 拼字卡住）"
              className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500 outline-none focus:border-indigo-400"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="debug-upload-btn"
                onClick={handleUpload}
                disabled={isUploading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {isUploading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>上傳 Log (Sentry)</span>
              </button>

              <button
                type="button"
                data-testid="debug-copy-btn"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? '已複製' : '複製 Log'}</span>
              </button>

              <button
                type="button"
                data-testid="debug-download-btn"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>下載 JSON</span>
              </button>

              <button
                type="button"
                onClick={clearDebugLogs}
                className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            </div>

            {uploadStatus && (
              <div
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium select-all ${
                  uploadStatus.type === 'success'
                    ? 'bg-emerald-950/80 border border-emerald-700 text-emerald-200'
                    : uploadStatus.type === 'warn'
                      ? 'bg-amber-950/80 border border-amber-700 text-amber-200'
                      : 'bg-red-950/80 border border-red-700 text-red-200'
                }`}
              >
                {uploadStatus.text}
              </div>
            )}
          </div>

          {/* Scrollable Log List (newest first so latest freeze event is immediately visible on iPad!) */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1 font-mono text-[11px] bg-slate-950">
            {logs.length === 0 ? (
              <p className="text-slate-500 text-center py-4">尚無紀錄</p>
            ) : (
              [...logs].reverse().map((entry) => (
                <div
                  key={entry.id}
                  className={`px-2 py-1 rounded border-l-2 leading-snug break-words ${
                    entry.level === 'error'
                      ? 'border-red-500 bg-red-950/30 text-red-200'
                      : entry.level === 'warn'
                        ? 'border-amber-400 bg-amber-950/25 text-amber-200'
                        : 'border-indigo-400/60 bg-slate-900/50 text-slate-200'
                  }`}
                >
                  <span className="text-slate-500 mr-1.5">{entry.ts}</span>
                  <span className="text-emerald-400 font-bold mr-1.5">[{entry.scope}]</span>
                  <span>{entry.message}</span>
                  {entry.data && (
                    <div className="text-slate-400 text-[10px] mt-0.5 break-all">{entry.data}</div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
