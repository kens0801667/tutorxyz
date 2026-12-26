import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AppMode, Word, TestResult, TeacherStyle } from './types';
import { SetupScreen } from './components/SetupScreen';
import { LearningScreen } from './components/LearningScreen';
import { SpeakingScreen } from './components/SpeakingScreen';
import { WrittenScreen } from './components/WrittenScreen';
import { MicCheckScreen } from './components/MicCheckScreen';
import { ReportScreen } from './components/ReportScreen';
import { ApiKeySetupScreen, AppConfig } from './components/ApiKeySetupScreen';
import { LoginScreen } from './components/LoginScreen';
import { BookOpen, Mic, PenTool, BarChart, LogOut, Loader2, Settings } from 'lucide-react';
import { useGoogleLogin, googleLogout } from '@react-oauth/google';
import { getOrCreateCalendar, addTestResultToCalendar } from './services/calendar';
import { getConfigFromDrive, saveConfigToDrive } from './services/drive';
import { setGeminiApiKey, setGeminiModel, setGeminiLiveModel, generateVocabulary, extractWordsFromImage, extractWordsFromText } from './services/gemini';
import { saveCustomList } from './services/history';
import {
  trackScreenView,
  trackAuthEvent,
  trackConfigSaved,
  trackLessonStart,
  trackSessionReport,
  setAnalyticsUserProperties,
} from './services/analytics';

export default function App() {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<AppMode>('setup');
  const [words, setWords] = useState<Word[]>([]);
  const [speakingResults, setSpeakingResults] = useState<Partial<TestResult>[]>([]);
  const [writtenResults, setWrittenResults] = useState<Partial<TestResult>[]>([]);
  const [sessionInfo, setSessionInfo] = useState<{topic: string, level: string} | null>(null);
  const [sessionStartTime, setSessionStartTime] = useState<Date | null>(null);
  
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [grantedScopes, setGrantedScopes] = useState<string>('');
  const [isSavingToCalendar, setIsSavingToCalendar] = useState(false);
  
  const [isCheckingKey, setIsCheckingKey] = useState(false);
  const [showApiKeySetup, setShowApiKeySetup] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  useEffect(() => {
    if (!accessToken) {
      trackScreenView('login');
    } else if (showApiKeySetup) {
      trackScreenView('api_key_setup');
    } else {
      trackScreenView(mode);
    }
  }, [accessToken, showApiKeySetup, mode]);

  const checkApiKey = async (token: string) => {
    setIsCheckingKey(true);
    try {
      const config = await getConfigFromDrive(token);
      const localVolume = localStorage.getItem('tutorxyz_volume');
      const volume = localVolume ? parseInt(localVolume) : 100;
      
      if (config && config.geminiApiKey) {
        config.volume = volume;
        setGeminiApiKey(config.geminiApiKey);
        if (config.geminiModel) setGeminiModel(config.geminiModel);
        if (config.geminiLiveModel) setGeminiLiveModel(config.geminiLiveModel);
        setAppConfig(config);
        setShowApiKeySetup(false);
        setAnalyticsUserProperties({
          teacher_style: config.teacherStyle,
          gemini_model: config.geminiModel,
          gemini_live_model: config.geminiLiveModel,
        });
      } else {
        const partialConfig: Partial<AppConfig> = config || {};
        partialConfig.volume = volume;
        setAppConfig(partialConfig as AppConfig);
        setShowApiKeySetup(true);
      }
    } catch (error: any) {
      if (error.message === 'UNAUTHORIZED') {
        handleLogout();
      } else {
        console.error("Config check failed", error);
        setShowApiKeySetup(true);
      }
    }
    setIsCheckingKey(false);
  };

  const checkScope = (requiredScope: string) => {
    if (!grantedScopes) return false;
    const scopesList = grantedScopes.split(' ');
    return scopesList.includes(requiredScope);
  };

  const login = useGoogleLogin({
    onSuccess: (response) => {
      const savedState = sessionStorage.getItem('oauth_state');
      if (response.state && response.state !== savedState) {
        console.error("OAuth state mismatch! CSRF suspected.");
        trackAuthEvent('error', { reason: 'oauth_state_mismatch' });
        alert(t('app.alerts.auth_error'));
        sessionStorage.removeItem('oauth_state');
        return;
      }
      sessionStorage.removeItem('oauth_state');

      const scopes = response.scope || '';
      trackAuthEvent('success', {
        has_calendar_scope: scopes.includes('calendar'),
        has_drive_scope: scopes.includes('drive.appdata'),
      });
      setAccessToken(response.access_token);
      localStorage.setItem('google_access_token', response.access_token);
      setGrantedScopes(scopes); 
      checkApiKey(response.access_token);
    },
    onError: () => {
      sessionStorage.removeItem('oauth_state');
      trackAuthEvent('error', { reason: 'oauth_error' });
      alert(t('app.alerts.login_failed'));
    },
    onNonOAuthError: () => {
      sessionStorage.removeItem('oauth_state');
      trackAuthEvent('error', { reason: 'non_oauth_error' });
    },
    scope: 'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.appdata',
    include_granted_scopes: true,
    state: (() => {
      const state = Math.random().toString(36).substring(2, 15);
      sessionStorage.setItem('oauth_state', state);
      return state;
    })(),
  });

  const handleLogout = () => {
    trackAuthEvent('logout');
    googleLogout();
    setAccessToken(null);
    setAppConfig(null);
    setShowApiKeySetup(false);
    handleRestart();
  };

  const handleSaveConfig = async (config: AppConfig) => {
    if (!accessToken) return;
    
    if (!checkScope('https://www.googleapis.com/auth/drive.appdata')) {
      const confirm = window.confirm(t('app.alerts.drive_auth_confirm'));
      if (confirm) login();
      return;
    }

    try {
      if (config.volume !== undefined) {
        localStorage.setItem('tutorxyz_volume', config.volume.toString());
      }
      const success = await saveConfigToDrive(accessToken, config);
      if (success) {
        setGeminiApiKey(config.geminiApiKey);
        if (config.geminiModel) setGeminiModel(config.geminiModel);
        if (config.geminiLiveModel) setGeminiLiveModel(config.geminiLiveModel);
        setAppConfig(config);
        setShowApiKeySetup(false);
        trackConfigSaved({
          teacherStyle: config.teacherStyle,
          geminiModel: config.geminiModel,
          geminiLiveModel: config.geminiLiveModel,
          volume: config.volume,
        });
      } else {
        alert(t('app.alerts.save_config_failed'));
      }
    } catch (error: any) {
      if (error.message === 'UNAUTHORIZED') {
        alert(t('app.alerts.login_expired'));
        handleLogout();
      } else {
        alert(t('app.alerts.save_config_failed'));
      }
    }
  };

  const handleStart = async (config: any) => {
    setMode('micCheck');
    setIsGenerating(true);
    
    try {
      let generatedWords: Word[] = [];
      let finalTopic = config.topic;
      let finalLevel = config.level;
      const lang = i18n.language;

      if (config.inputMode === 'topic') {
        generatedWords = await generateVocabulary(config.topic, config.level, config.count, lang);
        const savedList = saveCustomList('topic', generatedWords, `[${config.level}] ${config.topic}`.trim(), config.level, config.topic);
        finalTopic = savedList.title;
        finalLevel = t('setup.history_label');
      } else if (config.inputMode === 'image' && config.selectedImage && config.imagePreview) {
        const base64Data = config.imagePreview.split(',')[1];
        generatedWords = await extractWordsFromImage(base64Data, config.selectedImage.type, config.count, lang);
        if (generatedWords.length === 0) throw new Error('NO_WORDS_DETECTED');
        const savedList = saveCustomList('image', generatedWords, t('setup.custom_list_label'));
        finalTopic = savedList.title;
        finalLevel = t('setup.custom_list_label');
      } else if (config.inputMode === 'text' && config.customText.trim()) {
        generatedWords = await extractWordsFromText(config.customText, config.count, lang);
        if (generatedWords.length === 0) throw new Error('NO_WORDS_DETECTED');
        const savedList = saveCustomList('text', generatedWords, t('setup.custom_list_label'));
        finalTopic = savedList.title;
        finalLevel = t('setup.custom_list_label');
      }

      setWords(generatedWords);
      setSessionInfo({ topic: finalTopic, level: finalLevel });
      setSessionStartTime(new Date());
      trackLessonStart({
        inputMode: config.inputMode,
        level: config.level,
        topic: config.inputMode === 'topic' ? config.topic : config.inputMode,
        wordCount: generatedWords.length,
        uiLang: lang,
      });
    } catch (error: any) {
      console.error(error);
      const errMsg = String(error?.message || '');
      const status = error?.status;
      if (errMsg === 'NO_WORDS_DETECTED') {
        alert(t('setup.errors.image_no_words'));
      } else if (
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
      setMode('setup');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleHistoricalStart = (historicalWords: Word[], topic: string, level: string) => {
    setWords(historicalWords);
    setSessionInfo({ topic, level });
    setSessionStartTime(new Date());
    setMode('micCheck');
    setIsGenerating(false);
    trackLessonStart({
      inputMode: 'history',
      level,
      topic,
      wordCount: historicalWords.length,
      uiLang: i18n.language,
    });
  };

  const handleMicCheckComplete = () => {
    setMode('learning');
  };

  const handleLearningComplete = () => {
    setMode('speaking');
  };

  const handleSpeakingComplete = (results: Partial<TestResult>[]) => {
    setSpeakingResults(results);
    setMode('written');
  };

  const handleWrittenComplete = async (results: Partial<TestResult>[]) => {
    setWrittenResults(results);
    setMode('report');
    
    const totalWords = words.length;
    const writtenCorrectCount = results.filter(r => r.writtenCorrect).length;
    const writtenScore = Math.round((writtenCorrectCount / totalWords) * 100) || 0;
    
    const validSpeaking = speakingResults.filter(r => r.speakingScore !== undefined);
    const avgSpeakingScore = validSpeaking.length > 0 
      ? Math.round(validSpeaking.reduce((acc, curr) => acc + (curr.speakingScore || 0), 0) / validSpeaking.length)
      : 0;

    const finalScore = Math.round((writtenScore + avgSpeakingScore) / 2);
    
    const mistakes = results
      .filter(r => !r.writtenCorrect)
      .map(r => r.word);

    const endTime = new Date();
    const startTime = sessionStartTime || new Date(endTime.getTime() - 30 * 60000);
    const totalSessionSec = sessionStartTime
      ? Math.round((endTime.getTime() - sessionStartTime.getTime()) / 1000)
      : 0;

    const reportBase = {
      finalScore,
      writtenScore,
      speakingScore: avgSpeakingScore,
      totalWords,
      mistakesCount: mistakes.length,
      totalSessionSec,
      topic: sessionInfo?.topic,
      level: sessionInfo?.level,
    };

    if (accessToken && sessionInfo && appConfig) {
      setIsSavingToCalendar(true);
      try {
        if (!checkScope('https://www.googleapis.com/auth/calendar') || !checkScope('https://www.googleapis.com/auth/calendar.events')) {
          trackSessionReport({ ...reportBase, calendarSyncStatus: 'skipped' });
          const confirm = window.confirm(t('app.alerts.calendar_auth_confirm'));
          if (confirm) login();
          return;
        }

        const calendarId = await getOrCreateCalendar(accessToken, appConfig.calendarName);
        await addTestResultToCalendar(accessToken, calendarId, sessionInfo.topic, finalScore, mistakes, words.length, startTime, endTime);
        
        trackSessionReport({ ...reportBase, calendarSyncStatus: 'success' });
        alert(t('app.alerts.save_calendar_success'));
      } catch (error: any) {
        console.error("Error saving to calendar:", error);
        trackSessionReport({ ...reportBase, calendarSyncStatus: 'failed' });
        if (error.message === 'UNAUTHORIZED') {
          alert(t('app.alerts.login_expired'));
          handleLogout();
        } else if (error.message === 'FORBIDDEN') {
          alert(t('app.alerts.calendar_forbidden'));
        } else {
          alert(t('app.alerts.save_calendar_failed'));
        }
      } finally {
        setIsSavingToCalendar(false);
      }
    } else {
      trackSessionReport({ ...reportBase, calendarSyncStatus: 'skipped' });
    }
  };

  const handleRestart = () => {
    setWords([]);
    setSpeakingResults([]);
    setWrittenResults([]);
    setSessionInfo(null);
    setSessionStartTime(null);
    setMode('setup');
  };

  const steps = [
    { id: 'setup', icon: BookOpen, label: t('app.steps.setup') },
    { id: 'learning', icon: BookOpen, label: t('app.steps.learning') },
    { id: 'speaking', icon: Mic, label: t('app.steps.speaking') },
    { id: 'written', icon: PenTool, label: t('app.steps.written') },
    { id: 'report', icon: BarChart, label: t('app.steps.report') },
  ];

  if (!accessToken) {
    return (
      <LoginScreen
        onLogin={() => {
          trackAuthEvent('attempt');
          login();
        }}
      />
    );
  }

  if (isCheckingKey) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-12 h-12 text-indigo-600 animate-spin" />
          <p className="text-lg font-bold text-slate-700">{t('app.loading.checking_config')}</p>
        </div>
      </div>
    );
  }

  if (showApiKeySetup) {
    return (
      <div className="min-h-screen bg-slate-100">
        <ApiKeySetupScreen 
          onSave={handleSaveConfig} 
          initialConfig={appConfig || undefined}
          onCancel={appConfig ? () => setShowApiKeySetup(false) : undefined}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 font-sans flex flex-col">
      <header className="bg-white shadow-sm px-4 py-3 md:px-8 md:py-4 flex justify-between items-center overflow-x-auto">
        <div className="flex items-center gap-2 md:gap-12 min-w-max pr-4">
          {steps.map((step, index) => {
            const isActive = mode === step.id || (mode === 'micCheck' && step.id === 'setup');
            const currentIndex = steps.findIndex(s => s.id === (mode === 'micCheck' ? 'setup' : mode));
            const isPast = currentIndex > index;
            const Icon = step.icon;
            
            return (
              <div key={step.id} className="flex items-center gap-2 md:gap-3">
                <div className={`flex items-center justify-center w-10 h-10 md:w-12 md:h-12 rounded-full transition-colors shrink-0 ${
                  isActive ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-200' : 
                  isPast ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-100 text-slate-400'
                }`}>
                  <Icon className="w-5 h-5 md:w-6 md:h-6" />
                </div>
                <span className={`hidden md:block font-bold text-lg ${
                  isActive ? 'text-indigo-900' : 
                  isPast ? 'text-indigo-600' : 'text-slate-400'
                }`}>
                  {step.label}
                </span>
                {index < steps.length - 1 && (
                  <div className={`hidden md:block w-12 h-1 rounded-full ml-2 md:ml-4 ${
                    isPast ? 'bg-indigo-200' : 'bg-slate-200'
                  }`} />
                )}
              </div>
            );
          })}
        </div>
        
        <div className="shrink-0 ml-2">
          <div className="flex items-center gap-2 md:gap-4">
            <button
              onClick={() => setShowApiKeySetup(true)}
              className="flex items-center gap-2 px-3 py-2 md:px-4 md:py-2 text-slate-600 hover:bg-slate-100 rounded-full transition-colors"
              title={t('app.nav.settings')}
              aria-label={t('app.nav.settings')}
            >
              <Settings className="w-5 h-5" />
              <span className="hidden sm:block">{t('app.nav.settings')}</span>
            </button>
            <button 
              onClick={handleLogout}
              className="flex items-center gap-2 px-3 py-2 md:px-4 md:py-2 text-slate-600 hover:bg-slate-100 rounded-full transition-colors"
              aria-label={t('app.nav.logout')}
            >
              <LogOut className="w-5 h-5" />
              <span className="hidden sm:block">{t('app.nav.logout')}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-hidden relative">
        {isSavingToCalendar && (
          <div className="absolute inset-0 z-50 bg-white/50 backdrop-blur-sm flex items-center justify-center">
            <div className="bg-white p-6 rounded-2xl shadow-xl flex flex-col items-center gap-4">
              <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
              <p className="text-lg font-bold text-slate-700">{t('app.loading.saving_calendar')}</p>
            </div>
          </div>
        )}
        {mode === 'setup' && <SetupScreen onStart={handleStart} onHistoryStart={handleHistoricalStart} />}
        {mode === 'micCheck' && (
          <MicCheckScreen 
            onComplete={handleMicCheckComplete} 
            onSkip={handleMicCheckComplete} 
            isReady={!isGenerating}
          />
        )}
        {mode === 'learning' && <LearningScreen words={words} onComplete={handleLearningComplete} onRestart={handleRestart} teacherStyle={appConfig?.teacherStyle || 'enthusiastic'} volume={appConfig?.volume ?? 100} />}
        {mode === 'speaking' && <SpeakingScreen words={words} onComplete={handleSpeakingComplete} onRestart={handleRestart} teacherStyle={appConfig?.teacherStyle || 'enthusiastic'} volume={appConfig?.volume ?? 100} />}
        {mode === 'written' && <WrittenScreen words={words} onComplete={handleWrittenComplete} onRestart={handleRestart} />}
        {mode === 'report' && (
          <ReportScreen 
            words={words} 
            speakingResults={speakingResults} 
            writtenResults={writtenResults} 
            onRestart={handleRestart} 
          />
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 py-3 px-4 text-center">
        <div className="flex justify-center gap-4 text-xs font-medium">
          <a href="/privacy.html" className="text-slate-500 hover:text-indigo-600 transition-colors">{t('app.footer.privacy')}</a>
          <a href="/terms.html" className="text-slate-500 hover:text-indigo-600 transition-colors">{t('app.footer.terms')}</a>
          <span className="text-slate-300">|</span>
          <span className="text-slate-400">© 2026 tutorxyz</span>
        </div>
      </footer>
    </div>
  );
}
