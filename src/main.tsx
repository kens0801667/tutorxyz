import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import * as Sentry from '@sentry/react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import App from './App.tsx';
import './index.css';
import i18n, { resolveEffectiveUiLanguage } from './i18n/config';
import { initAnalytics } from './services/analytics';
import { installDebugHooks } from './services/debugLog';
import { DebugOverlay } from './components/DebugOverlay';
import { APP_VERSION_INFO } from './utils/version';

Sentry.init({
  dsn: (import.meta as any).env.VITE_SENTRY_DSN,
  release: APP_VERSION_INFO.fullVersion,
  integrations: [
    Sentry.browserTracingIntegration(),
    Sentry.replayIntegration(),
  ],
  // Tracing
  tracesSampleRate: 1.0, 
  // Session Replay
  replaysSessionSampleRate: 0.1,
  replaysOnErrorSampleRate: 1.0,
});

installDebugHooks();
initAnalytics(resolveEffectiveUiLanguage(i18n.resolvedLanguage || i18n.language));

const clientId = (import.meta as any).env.VITE_GOOGLE_CLIENT_ID || '460394973365-mcns5e5ru5tornbmofh2cb0ld12a5nco.apps.googleusercontent.com';

createRoot(document.getElementById('root')!).render(
  <GoogleOAuthProvider clientId={clientId}>
    <App />
    <DebugOverlay />
  </GoogleOAuthProvider>,
);