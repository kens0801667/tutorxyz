export interface Word {
  word: string;
  translation: string;
  partOfSpeech: string;
  exampleSentence: string;
  exampleTranslation: string;
}

export interface MultipleChoiceQuestion {
  type: 'multiple_choice';
  word: string;
  question: string;
  options: string[];
  correctAnswerIndex: number;
}

export interface FillInTheBlankQuestion {
  type: 'fill_in_the_blank';
  word: string;
  question: string;
  answer: string;
}

export type TestQuestion = MultipleChoiceQuestion | FillInTheBlankQuestion;

export interface TestResult {
  word: string;
  speakingScore?: number;
  speakingFeedback?: string;
  writtenCorrect?: boolean;
}

export type AppMode = 'setup' | 'micCheck' | 'learning' | 'speaking' | 'written' | 'report';

export type TeacherStyle = 'enthusiastic' | 'strict' | 'socratic' | 'humorous';

export const TEACHER_VOICES = ['Kore', 'Aoede', 'Zephyr', 'Puck', 'Charon', 'Fenrir'] as const;
export type TeacherVoice = (typeof TEACHER_VOICES)[number];

export type ApiKeyStorageMode = 'local' | 'session';

export type AudioEngineMode = 'ai' | 'browser';

export type SpeakingEngineMode = 'cloud-proxy' | 'gemini';

export interface AppConfig {
  geminiApiKey: string;
  apiKeyStorageMode?: ApiKeyStorageMode;
  calendarName: string;
  calendarNameLocked?: boolean;
  configFileName: string;
  teacherStyle: TeacherStyle;
  teacherVoice?: TeacherVoice;
  geminiModel?: string;
  geminiLiveModel?: string;
  volume?: number;
  audioEngine?: AudioEngineMode;
  speakingEngine?: SpeakingEngineMode;
  googleDriveSyncEnabled?: boolean;
  googleCalendarSyncEnabled?: boolean;
}

export function getDefaultVoiceForStyle(style: TeacherStyle): TeacherVoice {
  switch (style) {
    case 'strict':
      return 'Fenrir';
    case 'socratic':
      return 'Charon';
    case 'humorous':
      return 'Puck';
    case 'enthusiastic':
    default:
      return 'Kore';
  }
}

export function isTeacherVoice(value: unknown): value is TeacherVoice {
  return typeof value === 'string' && (TEACHER_VOICES as readonly string[]).includes(value);
}

export interface CustomList {
  id: string;
  title: string;
  source: 'topic' | 'image' | 'text';
  level?: string;
  topic?: string;
  words: Word[];
  createdAt: number;
}
