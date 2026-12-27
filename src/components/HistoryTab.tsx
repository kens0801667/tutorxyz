import React, { useState, useEffect } from 'react';
import { Trash2, Edit2, Play, ChevronLeft, Save, Loader2, BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CustomList, Word } from '../types';
import { getCustomLists, deleteCustomList, updateCustomList } from '../services/history';
import { fillWordDetails } from '../services/gemini';

interface Props {
  onStartTest: (words: Word[], topic: string, level: string) => void;
}

export function HistoryTab({ onStartTest }: Props) {
  const { t, i18n } = useTranslation();
  const [lists, setLists] = useState<CustomList[]>([]);
  const [editingList, setEditingList] = useState<CustomList | null>(null);
  const [editText, setEditText] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setLists(getCustomLists());
  }, []);

  const handleDelete = (id: string) => {
    if (confirm(t('setup.history.delete_confirm'))) {
      deleteCustomList(id);
      setLists(getCustomLists());
    }
  };

  const handleEdit = (list: CustomList) => {
    setEditingList(list);
    setEditText(list.words.map((w) => w.word).join('\n'));
  };

  const handleSaveEdit = async () => {
    if (!editingList) return;

    const newWordsList = editText
      .split('\n')
      .map((w) => w.trim())
      .filter((w) => w);
    if (newWordsList.length === 0) {
      alert(t('setup.errors.text_no_words'));
      return;
    }

    setIsSaving(true);
    try {
      const filledWords = await fillWordDetails(newWordsList, i18n.language);
      updateCustomList(editingList.id, { words: filledWords, title: editingList.title });
      setLists(getCustomLists());
      setEditingList(null);
    } catch (error: any) {
      console.error('Failed to save edited list:', error);
      const errMsg = String(error?.message || '');
      const status = error?.status;
      if (
        status === 402 ||
        status === 429 ||
        errMsg.includes('RESOURCE_EXHAUSTED') ||
        errMsg.includes('credits are depleted') ||
        errMsg.toLowerCase().includes('quota')
      ) {
        alert(t('setup.errors.quota_exceeded'));
      } else if (
        errMsg.includes('API_KEY_INVALID') ||
        errMsg.includes('API key not valid') ||
        errMsg.includes('API Key is missing')
      ) {
        alert(t('setup.errors.invalid_api_key'));
      } else {
        alert(t('setup.errors.failed'));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleTitleChange = (value: string) => {
    if (editingList) {
      setEditingList({ ...editingList, title: value });
    }
  };

  const formatDate = (timestamp: number) => {
    try {
      return new Intl.DateTimeFormat(i18n.language === 'zh-Hant' ? 'zh-TW' : i18n.language, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(timestamp));
    } catch {
      return new Date(timestamp).toLocaleDateString();
    }
  };

  if (editingList) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3 mb-4">
          <button
            type="button"
            onClick={() => setEditingList(null)}
            disabled={isSaving}
            className="w-10 h-10 bg-[#F5F2FF] hover:bg-[#E7E1FF] rounded-full flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer shrink-0"
            aria-label={t('setup.history.back')}
          >
            <ChevronLeft className="w-5 h-5 text-[#3525CD]" />
          </button>
          <input
            type="text"
            value={
              editingList.source === 'topic' &&
              editingList.level &&
              editingList.topic &&
              (editingList.title === `[${editingList.level}] ${editingList.topic}` ||
                editingList.title.startsWith(`[${editingList.level}] ${editingList.topic}`))
                ? `[${
                    editingList.level === '國一上學期' ||
                    editingList.level === '중학교 1학년 1학기' ||
                    editingList.level === 'Grade 7 Semester 1' ||
                    editingList.level === '중학교 1학년 1學期'
                      ? t('setup.defaults.level')
                      : editingList.level
                  }] ${
                    editingList.topic === '學校生活與文具' ||
                    editingList.topic === 'School Life & Stationery' ||
                    editingList.topic === '학교 生活과 文具類' ||
                    editingList.topic === '학교 생활과 문구류'
                      ? t('setup.defaults.topic')
                      : editingList.topic
                  }`
                : editingList.title
            }
            onChange={(e) => handleTitleChange(e.target.value)}
            disabled={isSaving}
            className="flex-1 min-w-0 text-lg font-bold bg-transparent border-b-2 border-[#D5CEFF] focus:border-[#4F46E5] outline-none px-2 py-1 disabled:opacity-50 text-[#1B1B24]"
          />
          <button
            type="button"
            onClick={handleSaveEdit}
            disabled={isSaving}
            className="btn-tactile-primary flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold disabled:opacity-50 shrink-0 cursor-pointer"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{isSaving ? t('setup.history.saving') : t('setup.history.save')}</span>
          </button>
        </div>

        <div className="space-y-2">
          <label className="block text-sm font-bold text-[#1B1B24]">{t('setup.history.edit_title')}</label>
          <textarea
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            disabled={isSaving}
            className="w-full h-56 text-base p-4 border-2 border-[#D8D4EB] rounded-2xl focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 outline-none transition-all resize-none bg-white font-code disabled:opacity-50"
            placeholder={t('setup.text_placeholder')}
          />
          <p className="text-xs sm:text-sm text-[#464555]">{t('setup.history.edit_ai_hint')}</p>
        </div>
      </div>
    );
  }

  if (lists.length === 0) {
    return (
      <div className="text-center py-10 px-4 bg-[#FCF8FF] rounded-2xl border border-dashed border-[#D8D4EB] space-y-2">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-[#F2EFFF] text-[#3525CD] flex items-center justify-center">
          <BookOpen className="w-6 h-6" />
        </div>
        <p className="font-bold text-[#1B1B24]">{t('setup.history.empty')}</p>
        <p className="text-xs sm:text-sm text-[#464555] max-w-md mx-auto">{t('setup.history.empty_hint')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3.5 max-h-[55vh] overflow-y-auto pr-1">
      {lists.map((list) => {
        const displayTitle =
          list.source === 'topic' &&
          list.level &&
          list.topic &&
          (list.title === `[${list.level}] ${list.topic}` ||
            list.title.startsWith(`[${list.level}] ${list.topic}`))
            ? `[${
                list.level === '國一上學期' ||
                list.level === '중학교 1학년 1學期' ||
                list.level === '중학교 1학년 1학기' ||
                list.level === 'Grade 7 Semester 1'
                  ? t('setup.defaults.level')
                  : list.level
              }] ${
                list.topic === '學校生活與文具' ||
                list.topic === 'School Life & Stationery' ||
                list.topic === '학교 생활과 문구류'
                  ? t('setup.defaults.topic')
                  : list.topic
              }`
            : list.title;

        return (
          <div
            key={list.id}
            className="bg-[#FCF8FF] border border-[#E3E0F4] rounded-2xl p-4 sm:p-5 hover:border-[#C2B8FF] transition-colors space-y-3.5"
          >
            <div className="flex justify-between items-start gap-3">
              <div className="min-w-0 space-y-1">
                <h3 className="font-display text-base sm:text-lg font-bold text-[#1B1B24] truncate">{displayTitle}</h3>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#464555] font-medium">
                  <span>{formatDate(list.createdAt)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#F2EFFF] text-[#3525CD] font-bold">
                    {t('setup.units.word_count_only', { count: list.words.length })}
                  </span>
                </div>
              </div>
              <div className="flex gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleEdit(list)}
                  className="w-9 h-9 text-[#464555] hover:text-[#3525CD] hover:bg-[#F2EFFF] rounded-xl flex items-center justify-center transition-colors cursor-pointer"
                  title={t('setup.history.edit_label')}
                  aria-label={t('setup.history.edit_label')}
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(list.id)}
                  className="w-9 h-9 text-[#464555] hover:text-[#BA1A1A] hover:bg-red-50 rounded-xl flex items-center justify-center transition-colors cursor-pointer"
                  title={t('setup.history.delete_label')}
                  aria-label={t('setup.history.delete_label')}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onStartTest(list.words, list.title, t('setup.history_label'))}
              className="btn-tactile-soft-indigo w-full py-2.5 px-4 font-bold text-sm rounded-xl flex items-center justify-center gap-2 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{t('setup.start_button')}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
