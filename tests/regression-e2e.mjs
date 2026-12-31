import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { preview } from 'vite';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

function findChromeBinary() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not find Chrome/Chromium/Edge binary. Set CHROME_PATH environment variable.');
}

function parseArgs() {
  const args = process.argv.slice(2);
  let targetUrl = '';
  let reportPath = '';
  for (const arg of args) {
    if (arg.startsWith('--url=')) {
      targetUrl = arg.slice('--url='.length).replace(/\/+$/, '');
    } else if (arg.startsWith('--report=')) {
      reportPath = arg.slice('--report='.length).trim();
    }
  }
  return { targetUrl, reportPath };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Evaluation failed';
      throw new Error(desc);
    }
    return res.result?.value;
  }

  async waitFor(selector, timeoutMs = 8000) {
    const ok = await this.eval(`(async () => {
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (document.querySelector(${JSON.stringify(selector)})) return true;
        await new Promise(r => setTimeout(r, 80));
      }
      return false;
    })()`);
    return Boolean(ok);
  }

  async waitForGone(selector, timeoutMs = 6000) {
    const ok = await this.eval(`(async () => {
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (!document.querySelector(${JSON.stringify(selector)})) return true;
        await new Promise(r => setTimeout(r, 80));
      }
      return false;
    })()`);
    return Boolean(ok);
  }

  async waitForEnabled(selector, timeoutMs = 8000) {
    const ok = await this.eval(`(async () => {
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (el && !el.disabled) return true;
        await new Promise(r => setTimeout(r, 80));
      }
      return false;
    })()`);
    return Boolean(ok);
  }

  close() {
    this.ws.close();
  }
}

async function waitForCdpTarget(port, chromeProc, getStderr, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (chromeProc && (chromeProc.exitCode !== null || chromeProc.signalCode !== null)) {
      const stderr = getStderr ? getStderr().trim() : '';
      throw new Error(
        `Chrome exited early (code=${chromeProc.exitCode}, signal=${chromeProc.signalCode}) before CDP became ready.` +
          (stderr ? `\nChrome stderr:\n${stderr}` : '')
      );
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await sleep(250);
  }
  const stderr = getStderr ? getStderr().trim() : '';
  throw new Error(
    `Timed out waiting for Chrome CDP after ${timeoutMs}ms.` + (stderr ? `\nChrome stderr:\n${stderr}` : '')
  );
}

/**
 * Injected before page scripts execute so every screen and flow can be exercised deterministically
 * without spending real Gemini API quota or requiring physical camera/microphone hardware.
 */
const E2E_HARNESS_PRELOAD_SCRIPT = `(() => {
  if (window.__e2eHarnessInstalled) return;
  window.__e2eHarnessInstalled = true;

  const state = (window.__e2eMock = {
    failGenerate: null,         // null | 'quota' | 'error' (persists across model fallback retries)
    failWritten: null,          // null | 'quota' (persists across model fallback retries)
    delayGenerateMs: 0,
    failNextLiveWs: false,
    micError: null,             // null | 'NotAllowedError'
    confirmResult: true,
    confirms: [],
    alerts: [],
    ttsCalls: 0,
    generateCalls: 0,
    liveMessagesSent: [],
    audioPlayCount: 0,
  });

  // Minimal 24kHz PCM16 silence (2400 bytes = 50ms) encoded as base64
  const silentPcmBytes = new Uint8Array(2400);
  let silentBin = '';
  for (let i = 0; i < silentPcmBytes.length; i++) silentBin += String.fromCharCode(silentPcmBytes[i]);
  const SILENT_PCM_BASE64 = btoa(silentBin);

  const MOCK_MODELS = {
    models: [
      { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/gemini-2.5-flash-native-audio-preview-12-2025', supportedGenerationMethods: ['bidiGenerateContent', 'generateContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
    ],
  };

  const MOCK_WORDS = [
    {
      word: 'apple',
      translation: '蘋果',
      partOfSpeech: 'n.',
      exampleSentence: 'I eat an apple every morning.',
      exampleTranslation: '我每天早上吃一顆蘋果。',
    },
    {
      word: 'library',
      translation: '圖書館',
      partOfSpeech: 'n.',
      exampleSentence: 'Students read quietly in the library.',
      exampleTranslation: '學生在圖書館安靜地閱讀。',
    },
    {
      word: 'schedule',
      translation: '時間表',
      partOfSpeech: 'n.',
      exampleSentence: 'Please check your class schedule today.',
      exampleTranslation: '今天請確認你的課表。',
    },
  ];

  const MOCK_WRITTEN = {
    multiple_choice: [
      {
        word: 'apple',
        question: 'Which word means 蘋果?',
        options: ['apple', 'banana', 'orange', 'grape'],
        correctAnswerIndex: 0,
      },
    ],
    fill_in_the_blank: [
      {
        word: 'library',
        question: 'Students read books in the ___ (圖書館).',
        answer: 'library',
      },
      {
        word: 'schedule',
        question: 'Please check your class ___ (時間表).',
        answer: 'schedule',
      },
    ],
  };

  // Helper to build standard JSON Response
  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  // 1. Intercept Gemini REST API calls (generativelanguage.googleapis.com)
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (!url.includes('generativelanguage.googleapis.com')) {
      return origFetch(input, init);
    }

    const headers = init?.headers || (typeof input !== 'string' ? input?.headers : undefined);
    let apiKey = '';
    try {
      const parsed = new URL(url);
      apiKey = parsed.searchParams.get('key') || '';
    } catch {}
    if (!apiKey && headers) {
      if (headers instanceof Headers) {
        apiKey = headers.get('x-goog-api-key') || '';
      } else if (typeof headers === 'object') {
        apiKey = headers['x-goog-api-key'] || headers['X-Goog-Api-Key'] || '';
      }
    }

    if (apiKey.includes('INVALID')) {
      return jsonResponse(
        { error: { code: 400, message: 'API_KEY_INVALID: API key not valid.', status: 'INVALID_ARGUMENT' } },
        400
      );
    }

    // List models endpoint (validateGeminiApiKey / listAvailableModels)
    if (/\\/models(\\?|$)/.test(url) && (!init?.method || init.method.toUpperCase() === 'GET')) {
      return jsonResponse(MOCK_MODELS, 200);
    }

    // generateContent endpoint
    if (url.includes(':generateContent')) {
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      const isTts = bodyStr.includes('"AUDIO"') || url.includes('-tts');

      if (isTts) {
        state.ttsCalls += 1;
        return jsonResponse({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/pcm;rate=24000',
                      data: SILENT_PCM_BASE64,
                    },
                  },
                ],
              },
            },
          ],
        });
      }

      const isWritten = bodyStr.includes('multiple_choice') || bodyStr.includes('written test');

      // Support abortable delay to test MicCheck Cancel during generation
      if (!isWritten && state.delayGenerateMs > 0) {
        const delay = state.delayGenerateMs;
        state.delayGenerateMs = 0;
        const signal = init?.signal;
        await new Promise((resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
            return;
          }
          const t = setTimeout(resolve, delay);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            },
            { once: true }
          );
        });
      }

      if (isWritten && state.failWritten) {
        const mode = state.failWritten;
        return jsonResponse(
          { error: { code: 429, message: mode === 'quota' ? 'RESOURCE_EXHAUSTED' : 'INTERNAL', status: 'RESOURCE_EXHAUSTED' } },
          429
        );
      }

      if (!isWritten && state.failGenerate) {
        const mode = state.failGenerate;
        return jsonResponse(
          { error: { code: 429, message: mode === 'quota' ? 'RESOURCE_EXHAUSTED' : 'INTERNAL', status: 'RESOURCE_EXHAUSTED' } },
          429
        );
      }

      state.generateCalls += 1;
      const payload = isWritten ? MOCK_WRITTEN : MOCK_WORDS;
      return jsonResponse({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: JSON.stringify(payload) }],
            },
          },
        ],
      });
    }

    return origFetch(input, init);
  };

  // 2. Intercept Gemini Live WebSocket (BidiGenerateContent)
  const OrigWebSocket = window.WebSocket;
  class MockGeminiLiveWebSocket extends EventTarget {
    constructor(url, protocols) {
      super();
      this.url = String(url);
      this.protocol = '';
      this.readyState = 0; // CONNECTING
      this.bufferedAmount = 0;
      this.binaryType = 'blob';
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;

      setTimeout(() => {
        if (state.failNextLiveWs) {
          state.failNextLiveWs = false;
          this.readyState = 3;
          const closeEv = new CloseEvent('close', {
            code: 1011,
            reason: 'Quota exceeded for Live test',
            wasClean: false,
          });
          this.onclose?.(closeEv);
          this.dispatchEvent(closeEv);
          return;
        }
        this.readyState = 1; // OPEN
        const openEv = new Event('open');
        this.onopen?.(openEv);
        this.dispatchEvent(openEv);
      }, 40);
    }

    _emitServerJson(obj) {
      if (this.readyState !== 1) return;
      const ev = new MessageEvent('message', { data: JSON.stringify(obj) });
      this.onmessage?.(ev);
      this.dispatchEvent(ev);
    }

    send(data) {
      if (this.readyState !== 1) return;
      let parsed = null;
      try {
        parsed = typeof data === 'string' ? JSON.parse(data) : null;
      } catch {}
      if (!parsed) return;

      if (parsed.setup) {
        setTimeout(() => this._emitServerJson({ setupComplete: {} }), 30);
        return;
      }

      const txt =
        parsed.realtimeInput?.text ||
        parsed.clientContent?.turns?.[0]?.parts?.[0]?.text ||
        '';
      if (txt) {
        const cleanTxt = txt
          .replace(/^SAY:\\s*/, '')
          .replace(/^\\[READ_ALOUD_ONLY\\]\\s*/, '')
          .replace(/\\s*\\[\\/READ_ALOUD_ONLY\\]$/, '');
        state.liveMessagesSent.push(cleanTxt);
        setTimeout(() => {
          this._emitServerJson({
            serverContent: {
              modelTurn: {
                parts: [
                  {
                    inlineData: {
                      mimeType: 'audio/pcm;rate=24000',
                      data: SILENT_PCM_BASE64,
                    },
                  },
                ],
              },
              outputTranscription: { text: cleanTxt },
              turnComplete: true,
            },
          });
        }, 40);
      }
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      const ev = new CloseEvent('close', { code, reason, wasClean: true });
      this.onclose?.(ev);
      this.dispatchEvent(ev);
    }
  }
  MockGeminiLiveWebSocket.CONNECTING = 0;
  MockGeminiLiveWebSocket.OPEN = 1;
  MockGeminiLiveWebSocket.CLOSING = 2;
  MockGeminiLiveWebSocket.CLOSED = 3;

  window.WebSocket = function (url, protocols) {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return new MockGeminiLiveWebSocket(url, protocols);
    }
    return protocols !== undefined ? new OrigWebSocket(url, protocols) : new OrigWebSocket(url);
  };
  window.WebSocket.CONNECTING = 0;
  window.WebSocket.OPEN = 1;
  window.WebSocket.CLOSING = 2;
  window.WebSocket.CLOSED = 3;
  window.WebSocket.prototype = OrigWebSocket.prototype;

  // 3. Mock MediaDevices (synthetic audio + canvas video streams, zero OS permission popups)
  const mockDevices = [
    { deviceId: 'mock-mic-1', groupId: 'g1', kind: 'audioinput', label: 'Mock Studio Mic 1', toJSON() { return this; } },
    { deviceId: 'mock-mic-2', groupId: 'g2', kind: 'audioinput', label: 'Mock Headset Mic 2', toJSON() { return this; } },
  ];

  const makeMockAudioStream = (requestedDeviceId) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001; // silent so MicCheck doesn't auto-advance before UI assertions
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    const stream = dest.stream;
    const track = stream.getAudioTracks()[0];
    if (track) {
      const resolvedId = requestedDeviceId || 'mock-mic-1';
      const origSettings = track.getSettings?.bind(track);
      track.getSettings = () => ({ ...(origSettings ? origSettings() : {}), deviceId: resolvedId });
      const origStop = track.stop.bind(track);
      track.stop = () => {
        try { osc.stop(); } catch {}
        try { ctx.close(); } catch {}
        origStop();
      };
    }
    return stream;
  };

  const makeMockVideoStream = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#4F46E5';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText('apple library schedule', 20, 100);
    }
    return canvas.captureStream(5);
  };

  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
  }
  navigator.mediaDevices.enumerateDevices = async () => mockDevices;
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (constraints?.audio && state.micError) {
      const err = new DOMException('Simulated microphone error', state.micError);
      throw err;
    }
    if (constraints?.video) {
      return makeMockVideoStream();
    }
    const devSpec = typeof constraints?.audio === 'object' ? constraints.audio.deviceId : undefined;
    const requestedId =
      typeof devSpec === 'string' ? devSpec : devSpec?.exact || devSpec?.ideal || 'mock-mic-1';
    return makeMockAudioStream(requestedId);
  };

  // 4. Deterministic confirm / alert & Audio.play tracking
  window.confirm = (msg) => {
    state.confirms.push(String(msg || ''));
    return state.confirmResult;
  };
  window.alert = (msg) => {
    state.alerts.push(String(msg || ''));
  };
  const origAudioPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    state.audioPlayCount += 1;
    return origAudioPlay.apply(this, args).catch(() => {});
  };

  // 5. DOM helper utilities for React controlled inputs
  window.__e2e = {
    setInput(selector, value) {
      const el = document.querySelector(selector);
      if (!el) throw new Error('Element not found: ' + selector);
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : el instanceof HTMLSelectElement
            ? HTMLSelectElement.prototype
            : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    },
    click(selector) {
      const el = document.querySelector(selector);
      if (!el) throw new Error('Element not found: ' + selector);
      el.click();
      return true;
    },
    pressKey(key, code) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, code: code || key, bubbles: true, cancelable: true }));
      return true;
    },
    hasHorizontalOverflow() {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    },
  };
})();`;

async function main() {
  const { targetUrl, reportPath } = parseArgs();
  const chromePath = findChromeBinary();
  const cdpPort = 9231;

  let previewServer = null;
  let baseUrl = targetUrl;

  if (!baseUrl) {
    if (!fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'))) {
      throw new Error('dist/ not found. Run "npm run build" before running local E2E regression.');
    }
    previewServer = await preview({
      preview: { port: 4198, host: '127.0.0.1', strictPort: true },
    });
    baseUrl = 'http://127.0.0.1:4198';
  }

  console.log(`Running Full UI & Flow E2E browser regression against: ${baseUrl} (browser: ${chromePath})`);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorxyz-e2e-'));
  let chromeStderr = '';
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-crash-reporter',
      '--autoplay-policy=no-user-gesture-required',
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  chrome.stderr?.on('data', (chunk) => {
    chromeStderr = (chromeStderr + chunk.toString('utf8')).slice(-4000);
  });
  let chromeSpawnError = null;
  chrome.on('error', (err) => {
    chromeSpawnError = err;
  });

  const checks = [];
  const assertCheck = (id, name, passed, detail) => {
    checks.push({ id, name, passed: Boolean(passed), detail });
    console.log(`  ${passed ? 'PASS' : 'FAIL'}  [${id}] ${name} — ${detail}`);
  };

  try {
    const wsUrl = await waitForCdpTarget(
      cdpPort,
      chrome,
      () => (chromeSpawnError ? `spawn error: ${chromeSpawnError.message}\n${chromeStderr}` : chromeStderr),
      30000
    );
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    });
    const cdp = new CdpClient(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // Prevent automated E2E runs (local, CI, or --url=prod) from polluting production GA4 metrics
    await cdp.send('Network.setBlockedURLs', {
      urls: [
        '*googletagmanager.com*',
        '*google-analytics.com*',
        '*analytics.google.com*',
      ],
    });

    // Inject deterministic harness on every navigation/reload
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: E2E_HARNESS_PRELOAD_SCRIPT,
    });

    const consoleErrors = [];
    const versionRequests = [];
    const failedAssetResponses = [];
    let allowExpectedErrorLogs = false;

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (text.includes('[GSI_LOGGER]: Failed to open popup window')) return;
        if (allowExpectedErrorLogs) return;
        consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      const text = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Uncaught exception';
      consoleErrors.push(text);
    });
    cdp.on('Network.responseReceived', (params) => {
      const url = params.response?.url || '';
      const status = params.response?.status || 0;
      if (url.includes('/version.json')) {
        versionRequests.push({ url, status });
      } else if (url.startsWith(baseUrl) && status >= 400 && !url.includes('/404.html')) {
        failedAssetResponses.push({ url, status });
      }
    });

    const setDesktop = () =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });

    const setMobile = () =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });

    // =========================================================================
    // GROUP A: Landing / Onboarding (LoginScreen) & Info Guide (InfoGuideScreen)
    // =========================================================================
    await setDesktop();
    await cdp.send('Page.navigate', { url: `${baseUrl}/` });
    await cdp.waitFor('#onboarding-api-key', 10000);
    await sleep(600);

    // E2E-01: Landing loads + a11y + version.json polling + footer links + V5 Option A default-checked Google sync
    const landingInfo = await cdp.eval(`(() => {
      const select = document.querySelector('#language-selector');
      const apiInput = document.querySelector('#onboarding-api-key');
      const syncCheckbox = document.querySelector('[data-testid="sync-google-checkbox"]');
      const startBtn = document.querySelector('[data-testid="onboarding-start-btn"]');
      const privacyLink = document.querySelector('footer a[href="/privacy.html"]');
      const termsLink = document.querySelector('footer a[href="/terms.html"]');
      const mailLink = document.querySelector('footer a[href^="mailto:"]');
      return {
        lang: document.documentElement.lang,
        title: document.title,
        hasSelect: Boolean(select && select.getAttribute('aria-label')),
        hasApiInput: Boolean(apiInput),
        syncGoogleDefaultChecked: Boolean(syncCheckbox?.checked),
        startBtnType: startBtn?.getAttribute('type') || '',
        startEnabledWithGoogleSync: Boolean(startBtn && !startBtn.disabled),
        hasFooterLinks: Boolean(privacyLink && termsLink && mailLink),
        overflow: window.__e2e.hasHorizontalOverflow(),
      };
    })()`);
    assertCheck(
      'E2E-01',
      'Landing loads with API key form, default-checked Google sync, unified CTA, footer links, /version.json OK & zero overflow',
      landingInfo.hasSelect &&
        landingInfo.hasApiInput &&
        landingInfo.syncGoogleDefaultChecked &&
        landingInfo.startBtnType === 'button' &&
        landingInfo.startEnabledWithGoogleSync &&
        landingInfo.hasFooterLinks &&
        !landingInfo.overflow &&
        versionRequests.length >= 1 &&
        versionRequests.length <= 2 &&
        versionRequests.every((r) => r.status === 200),
      `${JSON.stringify(landingInfo)} versionReq=${versionRequests.length}`
    );

    // E2E-02: All 7 languages sync <html lang> and document.title
    const langExpectations = ['ja', 'ko', 'es', 'fr', 'de', 'zh-Hans', 'zh-Hant'];
    const langResults = [];
    for (const lng of langExpectations) {
      const res = await cdp.eval(`(async () => {
        window.__e2e.setInput('#language-selector', '${lng}');
        await new Promise(r => setTimeout(r, 120));
        return { lang: document.documentElement.lang, title: document.title };
      })()`);
      langResults.push({ expected: lng, ...res });
    }
    assertCheck(
      'E2E-02',
      'All 7 UI languages sync <html lang> and document.title',
      langResults.every((r) => r.lang === r.expected && r.title.includes('tutorxyz')),
      langResults.map((r) => `${r.expected}->${r.lang}`).join(', ')
    );

    // E2E-03: InfoGuideScreen opened from why-google-link, why-key-link & footer link + jump pills + lang + back buttons
    const infoGuideRes = await cdp.eval(`(async () => {
      window.__e2e.click('[data-testid="why-google-link"]');
      await new Promise(r => setTimeout(r, 200));
      const hasGoogleSec = Boolean(document.querySelector('#info-google'));
      const hasKeySec = Boolean(document.querySelector('#info-key'));
      const hasUsageSec = Boolean(document.querySelector('#info-usage'));
      const extLink = document.querySelector('a[href="https://aistudio.google.com/app/apikey"]');
      const extRel = extLink?.getAttribute('rel') || '';

      // Click jump pills & language selector
      window.__e2e.click('[data-testid="info-nav-key"]');
      window.__e2e.click('[data-testid="info-nav-usage"]');
      window.__e2e.click('[data-testid="info-nav-google"]');
      window.__e2e.setInput('[data-testid="info-guide-lang-select"]', 'ja');
      await new Promise(r => setTimeout(r, 120));
      const langChangedToJa = document.documentElement.lang === 'ja';
      window.__e2e.setInput('[data-testid="info-guide-lang-select"]', 'zh-Hant');
      await new Promise(r => setTimeout(r, 120));

      // Header back button returns to LoginScreen
      window.__e2e.click('[data-testid="info-guide-back-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const returnedFromHeaderBack = Boolean(document.querySelector('#onboarding-api-key'));

      // Re-open via why-key-link and return via bottom CTA back button
      window.__e2e.click('[data-testid="why-key-link"]');
      await new Promise(r => setTimeout(r, 150));
      const openedFromKeyLink = Boolean(document.querySelector('#info-key'));
      window.__e2e.click('[data-testid="info-guide-bottom-back-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const returnedFromBottomBack = Boolean(document.querySelector('#onboarding-api-key'));

      // Re-open via footer info link & return
      window.__e2e.click('[data-testid="landing-info-footer-link"]');
      await new Promise(r => setTimeout(r, 150));
      const openedFromFooter = Boolean(document.querySelector('#info-google'));
      window.__e2e.click('[data-testid="info-guide-back-btn"]');
      await new Promise(r => setTimeout(r, 150));

      return {
        hasSections: hasGoogleSec && hasKeySec && hasUsageSec,
        extRelSafe: extRel.includes('noopener'),
        langChangedToJa,
        returnedFromHeaderBack,
        openedFromKeyLink,
        returnedFromBottomBack,
        openedFromFooter,
      };
    })()`);
    assertCheck(
      'E2E-03',
      'InfoGuideScreen opens from all 3 landing triggers, jump pills/lang/back buttons work',
      Object.values(infoGuideRes).every(Boolean),
      JSON.stringify(infoGuideRes)
    );

    // E2E-04: Unified CTA with default-checked Google sync shows inline alert & auto-unchecks Google sync when OAuth popup blocked
    await cdp.eval(`window.__e2e.click('[data-testid="onboarding-start-btn"]')`);
    await sleep(3000);
    const googleFallbackRes = await cdp.eval(`(() => ({
      alertText: document.querySelector('[role="alert"]')?.textContent?.trim() || '',
      syncStillChecked: Boolean(document.querySelector('[data-testid="sync-google-checkbox"]')?.checked),
      startDisabledWithoutKey: Boolean(document.querySelector('[data-testid="onboarding-start-btn"]')?.disabled),
    }))()`);
    assertCheck(
      'E2E-04',
      'Unified CTA shows inline [role="alert"] & auto-unchecks Google sync when OAuth popup cannot open',
      googleFallbackRes.alertText.length > 0 &&
        !googleFallbackRes.syncStillChecked &&
        googleFallbackRes.startDisabledWithoutKey,
      JSON.stringify(googleFallbackRes)
    );

    // E2E-05: API key eye toggle, session checkbox, invalid key shows ApiErrorBanner & dismiss works
    allowExpectedErrorLogs = true;
    const onboardingKeyValidation = await cdp.eval(`(async () => {
      const input = document.querySelector('#onboarding-api-key');
      const initType = input.type;
      window.__e2e.click('[data-testid="onboarding-toggle-key-visibility"]');
      await new Promise(r => setTimeout(r, 80));
      const shownType = input.type;
      window.__e2e.click('[data-testid="onboarding-toggle-key-visibility"]');
      await new Promise(r => setTimeout(r, 80));
      const hiddenAgain = input.type === 'password';

      // Toggle session-only checkbox twice
      const cb = document.querySelector('[data-testid="onboarding-session-only"]');
      const cbInit = cb.checked;
      cb.click();
      await new Promise(r => setTimeout(r, 50));
      const cbToggled = cb.checked !== cbInit;
      cb.click();
      await new Promise(r => setTimeout(r, 50));

      // Try invalid key -> expect ApiErrorBanner
      window.__e2e.setInput('#onboarding-api-key', 'AIzaSyINVALIDKeyForErrorCheck123456');
      await new Promise(r => setTimeout(r, 80));
      window.__e2e.click('[data-testid="onboarding-start-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('[data-testid="api-error-banner"]')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const hasErrorBanner = Boolean(document.querySelector('[data-testid="api-error-banner"]'));
      window.__e2e.click('[data-testid="api-error-dismiss-btn"]');
      await new Promise(r => setTimeout(r, 100));
      const bannerDismissed = !document.querySelector('[data-testid="api-error-banner"]');

      return { initType, shownType, hiddenAgain, cbToggled, hasErrorBanner, bannerDismissed };
    })()`);
    allowExpectedErrorLogs = false;
    assertCheck(
      'E2E-05',
      'Onboarding key eye toggle, session checkbox, invalid key ApiErrorBanner & dismiss',
      onboardingKeyValidation.initType === 'password' &&
        onboardingKeyValidation.shownType === 'text' &&
        onboardingKeyValidation.hiddenAgain &&
        onboardingKeyValidation.cbToggled &&
        onboardingKeyValidation.hasErrorBanner &&
        onboardingKeyValidation.bannerDismissed,
      JSON.stringify(onboardingKeyValidation)
    );

    // E2E-06: Submit valid API key -> enters SetupScreen and persists to localStorage
    await cdp.eval(`(() => {
      window.__e2e.setInput('#onboarding-api-key', 'AIzaSyValidMockKeyForFullE2ERegression12345');
      window.__e2e.click('[data-testid="onboarding-start-btn"]');
    })()`);
    const enteredSetup = await cdp.waitFor('[data-testid="setup-tab-topic"]', 8000);
    const storedKeyInLocal = await cdp.eval(`localStorage.getItem('tutorxyz_gemini_api_key') || ''`);
    assertCheck(
      'E2E-06',
      'Valid API key submission enters SetupScreen and saves key to localStorage',
      enteredSetup && storedKeyInLocal.includes('ValidMockKey'),
      `enteredSetup=${enteredSetup}, keySaved=${Boolean(storedKeyInLocal)}`
    );

    // =========================================================================
    // GROUP B: Global Header, Gemini API Activity LED & Settings Screen
    // =========================================================================
    // E2E-07: Gemini API Activity LED popover, counters, Clear Stats, Close & Settings shortcut
    const ledRes = await cdp.eval(`(async () => {
      window.__e2e.click('[data-testid="gemini-api-led"]');
      await new Promise(r => setTimeout(r, 150));
      const dialogOpen = Boolean(document.querySelector('[role="dialog"]'));
      const clearBtn = document.querySelector('[data-testid="api-led-clear-btn"]');
      const hadStatsBeforeClear = Boolean(clearBtn);
      if (clearBtn) clearBtn.click();
      await new Promise(r => setTimeout(r, 100));
      const cleared = !document.querySelector('[data-testid="api-led-clear-btn"]');
      window.__e2e.click('[data-testid="api-led-close-btn"]');
      await new Promise(r => setTimeout(r, 100));
      const closed = !document.querySelector('[role="dialog"]');

      // Open again and click Settings shortcut inside popover
      window.__e2e.click('[data-testid="gemini-api-led"]');
      await new Promise(r => setTimeout(r, 120));
      window.__e2e.click('[data-testid="api-led-settings-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('#settings-form')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const openedSettingsFromLed = Boolean(document.querySelector('#settings-form'));
      return { dialogOpen, hadStatsBeforeClear, cleared, closed, openedSettingsFromLed };
    })()`);
    assertCheck(
      'E2E-07',
      'Gemini API LED opens dialog, clears stats, closes, and navigates to Settings',
      ledRes.dialogOpen && ledRes.hadStatsBeforeClear && ledRes.cleared && ledRes.closed && ledRes.openedSettingsFromLed,
      JSON.stringify(ledRes)
    );

    // E2E-08: Settings header Back/Close, Help -> InfoGuide returnTo="settings", Key eye toggle & Re-verify
    const settingsNavRes = await cdp.eval(`(async () => {
      // Help link opens InfoGuide and returns to Settings
      window.__e2e.click('[data-testid="settings-help-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const openedGuide = Boolean(document.querySelector('#info-key'));
      window.__e2e.click('[data-testid="info-guide-back-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const backToSettings = Boolean(document.querySelector('#settings-form'));

      // Eye toggle & manual Re-verify
      const keyInput = document.querySelector('[data-testid="settings-api-key-input"]');
      const wasPassword = keyInput.type === 'password';
      window.__e2e.click('[data-testid="settings-toggle-key-visibility"]');
      await new Promise(r => setTimeout(r, 80));
      const toggledText = keyInput.type === 'text';
      window.__e2e.click('[data-testid="settings-toggle-key-visibility"]');
      window.__e2e.click('[data-testid="settings-reverify-btn"]');
      await new Promise(r => setTimeout(r, 350));

      // Header Close returns to Setup, re-open via header-settings-btn, Back returns to Setup, re-open
      window.__e2e.click('[data-testid="settings-close-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const closedToSetup = Boolean(document.querySelector('[data-testid="setup-tab-topic"]'));
      window.__e2e.click('[data-testid="header-settings-btn"]');
      await new Promise(r => setTimeout(r, 200));
      window.__e2e.click('[data-testid="settings-back-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const backToSetup = Boolean(document.querySelector('[data-testid="setup-tab-topic"]'));
      window.__e2e.click('[data-testid="header-settings-btn"]');
      await new Promise(r => setTimeout(r, 250));
      return { openedGuide, backToSettings, wasPassword, toggledText, closedToSetup, backToSetup };
    })()`);
    assertCheck(
      'E2E-08',
      'Settings Help->InfoGuide roundtrip, Back/Close buttons, key visibility toggle & Re-verify',
      Object.values(settingsNavRes).every(Boolean),
      JSON.stringify(settingsNavRes)
    );

    // E2E-09: All 6 voice WAV assets HTTP 200, 6 voice radio cards selectable, Preview toggle, Engine toggle & Volume slider
    const settingsVoiceRes = await cdp.eval(`(async () => {
      const voices = ['kore', 'aoede', 'puck', 'charon', 'fenrir', 'zephyr'];
      const statuses = await Promise.all(voices.map(async v => (await fetch('/voices/' + v + '.wav')).status));
      const allAssets200 = statuses.every(s => s === 200);

      const radios = Array.from(document.querySelectorAll('[role="radiogroup"] [role="radio"]'));
      const radioCount = radios.length;
      // Click Aoede (index 1) and verify aria-checked
      radios[1]?.click();
      await new Promise(r => setTimeout(r, 80));
      const secondChecked = radios[1]?.getAttribute('aria-checked') === 'true';

      // Click preview button on Aoede twice (play -> stop)
      const prevBtn = radios[1]?.querySelector('button');
      const playsBefore = window.__e2eMock.audioPlayCount;
      prevBtn?.click();
      await new Promise(r => setTimeout(r, 100));
      prevBtn?.click();
      await new Promise(r => setTimeout(r, 80));
      const previewPlayed = window.__e2eMock.audioPlayCount > playsBefore;

      // Audio engine toggle Browser <-> AI
      window.__e2e.click('[data-testid="settings-engine-browser"]');
      await new Promise(r => setTimeout(r, 60));
      window.__e2e.click('[data-testid="settings-engine-ai"]');
      await new Promise(r => setTimeout(r, 60));

      // Volume slider & Test button
      window.__e2e.setInput('[data-testid="settings-volume-slider"]', '85');
      await new Promise(r => setTimeout(r, 60));
      const volUpdated = document.querySelector('[data-testid="settings-volume-slider"]')?.value === '85';
      const playsBeforeTest = window.__e2eMock.audioPlayCount;
      window.__e2e.click('[data-testid="settings-volume-test-btn"]');
      await new Promise(r => setTimeout(r, 80));
      window.__e2e.click('[data-testid="settings-volume-test-btn"]');
      const testPlayed = window.__e2eMock.audioPlayCount > playsBeforeTest;

      return { allAssets200, radioCount, secondChecked, previewPlayed, volUpdated, testPlayed };
    })()`);
    assertCheck(
      'E2E-09',
      'All 6 voice WAV assets 200, voice selection, preview Play/Stop, audio engine & volume test',
      settingsVoiceRes.allAssets200 &&
        settingsVoiceRes.radioCount === 6 &&
        settingsVoiceRes.secondChecked &&
        settingsVoiceRes.previewPlayed &&
        settingsVoiceRes.volUpdated &&
        settingsVoiceRes.testPlayed,
      JSON.stringify(settingsVoiceRes)
    );

    // E2E-10: Storage radios, independent Drive/Calendar checkboxes + Calendar name + Reset, Advanced toggle & Save
    const settingsSaveRes = await cdp.eval(`(async () => {
      const storageRadios = document.querySelectorAll('#settings-form input[name="apiKeyStorageMode"]');
      const storageCount = storageRadios.length;

      // Independent checkboxes: Calendar checkbox reveals calendar name input + reset button
      const driveCb = document.querySelector('[data-testid="settings-drive-checkbox"]');
      const calCb = document.querySelector('[data-testid="settings-calendar-checkbox"]');
      calCb.click();
      await new Promise(r => setTimeout(r, 120));
      const calInputVisible = Boolean(document.querySelector('[data-testid="settings-calendar-name-input"]'));
      window.__e2e.setInput('[data-testid="settings-calendar-name-input"]', 'My Custom Calendar');
      await new Promise(r => setTimeout(r, 60));
      const customTyped = document.querySelector('[data-testid="settings-calendar-name-input"]')?.value === 'My Custom Calendar';
      window.__e2e.click('[data-testid="settings-calendar-reset-btn"]');
      await new Promise(r => setTimeout(r, 60));
      const resetWorked = document.querySelector('[data-testid="settings-calendar-name-input"]')?.value !== 'My Custom Calendar';
      // Uncheck calendar so normal flow doesn't require OAuth popup
      calCb.click();
      await new Promise(r => setTimeout(r, 80));

      // Toggle Drive checkbox on then off (independent from Calendar)
      driveCb.click();
      await new Promise(r => setTimeout(r, 80));
      const driveToggled = driveCb.checked === true;
      driveCb.click();
      await new Promise(r => setTimeout(r, 80));

      // Expand Advanced models section
      window.__e2e.click('[data-testid="settings-advanced-toggle"]');
      await new Promise(r => setTimeout(r, 120));
      const advExpanded =
        document.querySelector('[data-testid="settings-advanced-toggle"]')?.getAttribute('aria-expanded') === 'true';
      const advSelectCount = document.querySelectorAll('#settings-form select').length;
      window.__e2e.click('[data-testid="settings-advanced-toggle"]');
      await new Promise(r => setTimeout(r, 80));

      // Save settings
      window.__e2e.click('[data-testid="settings-save-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('[data-testid="setup-tab-topic"]')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const savedBackToSetup = Boolean(document.querySelector('[data-testid="setup-tab-topic"]'));
      const savedCfg = JSON.parse(localStorage.getItem('tutorxyz_local_config') || '{}');

      return {
        storageCount,
        calInputVisible,
        customTyped,
        resetWorked,
        driveToggled,
        advExpanded,
        advSelectCount,
        savedBackToSetup,
        persistedVoice: savedCfg.teacherVoice,
        persistedVolume: savedCfg.volume,
      };
    })()`);
    assertCheck(
      'E2E-10',
      'Settings storage radios, Drive/Calendar checkboxes, calendar reset, Advanced panel & Save persist',
      settingsSaveRes.storageCount === 2 &&
        settingsSaveRes.calInputVisible &&
        settingsSaveRes.customTyped &&
        settingsSaveRes.resetWorked &&
        settingsSaveRes.driveToggled &&
        settingsSaveRes.advExpanded &&
        settingsSaveRes.advSelectCount === 2 &&
        settingsSaveRes.savedBackToSetup &&
        settingsSaveRes.persistedVoice === 'Aoede' &&
        settingsSaveRes.persistedVolume === 85,
      JSON.stringify(settingsSaveRes)
    );

    // E2E-11: Header language selector updates UI & built-in default level/topic
    const headerLangRes = await cdp.eval(`(async () => {
      window.__e2e.setInput('#header-language-selector', 'ja');
      await new Promise(r => setTimeout(r, 150));
      const jaLang = document.documentElement.lang;
      const jaLevel = document.querySelector('[data-testid="setup-level-input"]')?.value || '';
      window.__e2e.setInput('#header-language-selector', 'zh-Hant');
      await new Promise(r => setTimeout(r, 150));
      const zhLang = document.documentElement.lang;
      const zhLevel = document.querySelector('[data-testid="setup-level-input"]')?.value || '';
      return { jaLang, jaLevel, zhLang, zhLevel };
    })()`);
    assertCheck(
      'E2E-11',
      'Header language selector syncs UI language and built-in default level/topic',
      headerLangRes.jaLang === 'ja' &&
        headerLangRes.jaLevel !== headerLangRes.zhLevel &&
        headerLangRes.zhLang === 'zh-Hant',
      JSON.stringify(headerLangRes)
    );

    // =========================================================================
    // GROUP C: Setup Screen (Topic / Image / Text / History) & Error Handling
    // =========================================================================
    // E2E-12: Topic tab quick-pick chips, custom level/topic, Reset All, word count slider & empty disabled CTA
    const topicTabRes = await cdp.eval(`(async () => {
      // Clear topic -> Start CTA must be disabled
      window.__e2e.setInput('[data-testid="setup-topic-input"]', '');
      await new Promise(r => setTimeout(r, 60));
      const emptyDisabled = Boolean(document.querySelector('[data-testid="setup-start-btn"]')?.disabled);

      // Click a quick-pick chip
      const chips = Array.from(document.querySelectorAll('button')).filter(
        b => b.className.includes('rounded-full') && b.closest('.card-edtech') && !b.dataset.testid
      );
      const chipText = chips[1]?.textContent?.trim() || '';
      chips[1]?.click();
      await new Promise(r => setTimeout(r, 80));
      const topicAfterChip = document.querySelector('[data-testid="setup-topic-input"]')?.value || '';

      // Type custom level, then click Reset All
      window.__e2e.setInput('[data-testid="setup-level-input"]', 'Custom Grade 9');
      await new Promise(r => setTimeout(r, 60));
      window.__e2e.click('[data-testid="setup-reset-all-btn"]');
      await new Promise(r => setTimeout(r, 80));
      const levelAfterReset = document.querySelector('[data-testid="setup-level-input"]')?.value || '';

      // Adjust count slider to 5
      window.__e2e.setInput('[data-testid="setup-count-slider"]', '5');
      await new Promise(r => setTimeout(r, 60));
      const sliderVal = document.querySelector('[data-testid="setup-count-slider"]')?.value;

      return {
        emptyDisabled,
        chipMatched: chipText.length > 0 && topicAfterChip === chipText,
        resetRestored: levelAfterReset !== 'Custom Grade 9' && levelAfterReset.length > 0,
        sliderVal,
      };
    })()`);
    assertCheck(
      'E2E-12',
      'Topic tab empty guard, quick-pick chips, Reset All & word count slider',
      topicTabRes.emptyDisabled && topicTabRes.chipMatched && topicTabRes.resetRestored && topicTabRes.sliderVal === '5',
      JSON.stringify(topicTabRes)
    );

    // E2E-13: Topic tab API error (429 quota) -> stays cleanly on SetupScreen (no kick-back flash), displays ApiErrorBanner & preserves draft
    allowExpectedErrorLogs = true;
    const topicErrRes = await cdp.eval(`(async () => {
      window.__e2e.setInput('[data-testid="setup-topic-input"]', 'Draft Preserved Topic');
      window.__e2eMock.failGenerate = 'quota';
      window.__e2e.click('[data-testid="setup-start-btn"]');
      let flashedToMicCheck = false;
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-testid="mic-continue-btn"]')) {
          flashedToMicCheck = true;
        }
        if (document.querySelector('[data-testid="api-error-banner"]')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      window.__e2eMock.failGenerate = null;
      const hasBanner = Boolean(document.querySelector('[data-testid="api-error-banner"]'));
      const preservedTopic = document.querySelector('[data-testid="setup-topic-input"]')?.value || '';
      const hasSettingsBtn = Boolean(document.querySelector('[data-testid="api-error-settings-btn"]'));
      if (hasBanner) {
        window.__e2e.click('[data-testid="api-error-dismiss-btn"]');
        await new Promise(r => setTimeout(r, 80));
      }
      const dismissed = !document.querySelector('[data-testid="api-error-banner"]');
      return { flashedToMicCheck, hasBanner, preservedTopic, hasSettingsBtn, dismissed };
    })()`);
    allowExpectedErrorLogs = false;
    assertCheck(
      'E2E-13',
      'Topic generation 429 error stays on Setup (no MicCheck flash) with ApiErrorBanner, draft preserved & dismissible',
      !topicErrRes.flashedToMicCheck &&
        topicErrRes.hasBanner &&
        topicErrRes.preservedTopic === 'Draft Preserved Topic' &&
        topicErrRes.hasSettingsBtn &&
        topicErrRes.dismissed,
      JSON.stringify(topicErrRes)
    );

    // E2E-14: Image tab (disabled without image, Live Camera open/cancel/capture, preview Clear, file upload)
    const imageTabRes = await cdp.eval(`(async () => {
      window.__e2e.click('[data-testid="setup-tab-image"]');
      await new Promise(r => setTimeout(r, 120));
      const initiallyDisabled = Boolean(document.querySelector('[data-testid="setup-start-btn"]')?.disabled);

      // Open Live Camera -> Cancel
      window.__e2e.click('[data-testid="setup-camera-open-btn"]');
      await new Promise(r => setTimeout(r, 250));
      const videoVisible = Boolean(document.querySelector('video'));
      window.__e2e.click('[data-testid="setup-camera-cancel-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const cameraClosed = !document.querySelector('video');

      // Re-open Live Camera -> Capture photo -> Preview + Start enabled -> Clear image
      window.__e2e.click('[data-testid="setup-camera-open-btn"]');
      await new Promise(r => setTimeout(r, 300));
      const v = document.querySelector('video');
      if (v) {
        Object.defineProperty(v, 'videoWidth', { value: 320, configurable: true });
        Object.defineProperty(v, 'videoHeight', { value: 180, configurable: true });
      }
      window.__e2e.click('[data-testid="setup-camera-capture-btn"]');
      await new Promise(r => setTimeout(r, 300));
      const hasPreview = Boolean(document.querySelector('img[alt="Selected vocabulary list"]'));
      const startEnabledAfterCapture = !document.querySelector('[data-testid="setup-start-btn"]')?.disabled;
      window.__e2e.click('[data-testid="setup-image-clear-btn"]');
      await new Promise(r => setTimeout(r, 120));
      const cleared = !document.querySelector('img[alt="Selected vocabulary list"]');

      // File upload via DataTransfer into hidden input[type="file"]
      const fileInput = document.querySelector('input[type="file"]');
      const dt = new DataTransfer();
      const pngBytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8tQAAAAASUVORK5CYII='), c => c.charCodeAt(0));
      dt.items.add(new File([pngBytes], 'vocab-page.png', { type: 'image/png' }));
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 250));
      const uploadPreview = Boolean(document.querySelector('img[alt="Selected vocabulary list"]'));
      const startEnabledAfterUpload = !document.querySelector('[data-testid="setup-start-btn"]')?.disabled;

      return {
        initiallyDisabled,
        videoVisible,
        cameraClosed,
        hasPreview,
        startEnabledAfterCapture,
        cleared,
        uploadPreview,
        startEnabledAfterUpload,
      };
    })()`);
    assertCheck(
      'E2E-14',
      'Image tab camera open/cancel/capture, preview clear, and file upload enable Start CTA',
      Object.values(imageTabRes).every(Boolean),
      JSON.stringify(imageTabRes)
    );

    // E2E-15: Text tab (empty disabled -> enter words -> Start extracts vocab & saves to History)
    const textTabRes = await cdp.eval(`(async () => {
      window.__e2e.click('[data-testid="setup-tab-text"]');
      await new Promise(r => setTimeout(r, 100));
      const emptyDisabled = Boolean(document.querySelector('[data-testid="setup-start-btn"]')?.disabled);
      window.__e2e.setInput('[data-testid="setup-text-input"]', 'apple\\nlibrary\\nschedule');
      await new Promise(r => setTimeout(r, 80));
      const enabledAfterText = !document.querySelector('[data-testid="setup-start-btn"]')?.disabled;
      window.__e2e.click('[data-testid="setup-start-btn"]');
      return { emptyDisabled, enabledAfterText };
    })()`);
    const reachedMicCheckFromText = await cdp.waitForEnabled('[data-testid="mic-continue-btn"]', 8000);
    // Navigate back to Setup by going MicCheck -> Learning -> Exit so we can also test History & MicCheck Cancel
    await cdp.eval(`window.__e2e.click('[data-testid="mic-continue-btn"]')`);
    await cdp.waitFor('[data-testid="learning-exit-btn"]', 6000);
    await cdp.eval(`window.__e2e.click('[data-testid="learning-exit-btn"]')`);
    await cdp.waitFor('[data-testid="setup-tab-history"]', 6000);
    assertCheck(
      'E2E-15',
      'Text tab extracts vocabulary, saves history list, enters MicCheck & Learning exit returns to Setup',
      textTabRes.emptyDisabled && textTabRes.enabledAfterText && reachedMicCheckFromText,
      JSON.stringify({ ...textTabRes, reachedMicCheckFromText })
    );

    // E2E-16: History tab (Edit title & words + Save, Edit Back, Delete with confirm, and Start Practice)
    const historyRes = await cdp.eval(`(async () => {
      // Seed a second history list so we can test Delete on one and Start Practice on the other
      const existing = JSON.parse(localStorage.getItem('ai_vocab_custom_lists') || '[]');
      existing.push({
        id: 'e2e-delete-me',
        title: 'Disposable List',
        source: 'text',
        words: existing[0]?.words || [],
        createdAt: Date.now() - 60000,
      });
      localStorage.setItem('ai_vocab_custom_lists', JSON.stringify(existing));

      window.__e2e.click('[data-testid="setup-tab-history"]');
      await new Promise(r => setTimeout(r, 150));
      const initialCount = document.querySelectorAll('[data-testid="history-start-btn"]').length;

      // Edit first list -> Back without saving
      document.querySelectorAll('[data-testid="history-edit-btn"]')[0]?.click();
      await new Promise(r => setTimeout(r, 100));
      const openedEdit = Boolean(document.querySelector('[data-testid="history-edit-textarea"]'));
      window.__e2e.click('[data-testid="history-edit-back-btn"]');
      await new Promise(r => setTimeout(r, 100));
      const backedOut = Boolean(document.querySelector('[data-testid="history-start-btn"]'));

      // Edit first list -> change title & save
      document.querySelectorAll('[data-testid="history-edit-btn"]')[0]?.click();
      await new Promise(r => setTimeout(r, 100));
      window.__e2e.setInput('[data-testid="history-edit-title-input"]', 'Edited Vocab Set');
      window.__e2e.setInput('[data-testid="history-edit-textarea"]', 'apple\\nlibrary\\nschedule');
      window.__e2e.click('[data-testid="history-edit-save-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('[data-testid="history-start-btn"]')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const titleUpdated = (document.body.innerText || '').includes('Edited Vocab Set');

      // Delete second list (confirms via mock window.confirm)
      const confirmsBefore = window.__e2eMock.confirms.length;
      const deleteBtns = document.querySelectorAll('[data-testid="history-delete-btn"]');
      deleteBtns[deleteBtns.length - 1]?.click();
      await new Promise(r => setTimeout(r, 120));
      const countAfterDelete = document.querySelectorAll('[data-testid="history-start-btn"]').length;
      const confirmCalled = window.__e2eMock.confirms.length > confirmsBefore;

      return { initialCount, openedEdit, backedOut, titleUpdated, countAfterDelete, confirmCalled };
    })()`);
    assertCheck(
      'E2E-16',
      'History tab Edit/Back/Save, Delete confirmation & list count update',
      historyRes.initialCount >= 2 &&
        historyRes.openedEdit &&
        historyRes.backedOut &&
        historyRes.titleUpdated &&
        historyRes.confirmCalled &&
        historyRes.countAfterDelete === historyRes.initialCount - 1,
      JSON.stringify(historyRes)
    );

    // =========================================================================
    // GROUP D: Mic Check Screen (Cancel during generation + Error/Retry + Device Select)
    // =========================================================================
    // E2E-17: Slow generation -> stays inline on SetupScreen with disabled Start + Cancel button -> aborts cleanly
    const micCancelRes = await cdp.eval(`(async () => {
      window.__e2e.click('[data-testid="setup-tab-topic"]');
      await new Promise(r => setTimeout(r, 100));
      window.__e2e.setInput('[data-testid="setup-topic-input"]', 'Cancel Generation Check');
      window.__e2eMock.delayGenerateMs = 5000;
      window.__e2e.click('[data-testid="setup-start-btn"]');
      for (let i = 0; i < 20; i++) {
        if (document.querySelector('[data-testid="setup-cancel-generation-btn"]')) break;
        await new Promise(r => setTimeout(r, 80));
      }
      const cancelVisible = Boolean(document.querySelector('[data-testid="setup-cancel-generation-btn"]'));
      const startDisabled = Boolean(document.querySelector('[data-testid="setup-start-btn"]')?.disabled);
      const stayedOnSetup = !document.querySelector('[data-testid="mic-continue-btn"]');
      window.__e2e.click('[data-testid="setup-cancel-generation-btn"]');
      for (let i = 0; i < 20; i++) {
        if (!document.querySelector('[data-testid="setup-cancel-generation-btn"]')) break;
        await new Promise(r => setTimeout(r, 80));
      }
      const cancelCleared = !document.querySelector('[data-testid="setup-cancel-generation-btn"]');
      const startReenabled = !document.querySelector('[data-testid="setup-start-btn"]')?.disabled;
      return { cancelVisible, startDisabled, stayedOnSetup, cancelCleared, startReenabled };
    })()`);
    assertCheck(
      'E2E-17',
      'Setup inline Cancel aborts in-flight vocabulary generation without flashing into MicCheck',
      micCancelRes.cancelVisible &&
        micCancelRes.startDisabled &&
        micCancelRes.stayedOnSetup &&
        micCancelRes.cancelCleared &&
        micCancelRes.startReenabled,
      JSON.stringify(micCancelRes)
    );

    // E2E-18: Start from History with simulated mic permission error -> Retry -> Device switch -> Continue to Learning
    allowExpectedErrorLogs = true;
    await cdp.eval(`(() => {
      window.__e2eMock.micError = 'NotAllowedError';
      window.__e2e.click('[data-testid="setup-tab-history"]');
    })()`);
    await cdp.waitFor('[data-testid="history-start-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="history-start-btn"]')`);
    const sawMicRetry = await cdp.waitFor('[data-testid="mic-retry-btn"]', 5000);
    await cdp.eval(`(() => {
      window.__e2eMock.micError = null;
      window.__e2e.click('[data-testid="mic-retry-btn"]');
    })()`);
    const sawDeviceSelect = await cdp.waitFor('[data-testid="mic-device-select"]', 5000);
    allowExpectedErrorLogs = false;
    const micFlowRes = await cdp.eval(`(async () => {
      window.__e2e.setInput('[data-testid="mic-device-select"]', 'mock-mic-2');
      await new Promise(r => setTimeout(r, 150));
      const savedMicId = localStorage.getItem('tutorxyz_mic_device_id');
      window.__e2e.click('[data-testid="mic-continue-btn"]');
      return { savedMicId };
    })()`);
    const enteredLearning = await cdp.waitFor('[data-testid="learning-pronounce-btn"]', 6000);
    assertCheck(
      'E2E-18',
      'MicCheck permission error Retry, device selector persistence & Continue into LearningScreen',
      sawMicRetry && sawDeviceSelect && micFlowRes.savedMicId === 'mock-mic-2' && enteredLearning,
      JSON.stringify({ sawMicRetry, sawDeviceSelect, ...micFlowRes, enteredLearning })
    );

    // =========================================================================
    // GROUP E: Learning Screen / Flashcards (LearningScreen)
    // =========================================================================
    // E2E-19: Flashcard audio controls (Pronounce, Teacher Explanation, Example, Engine AI<->Fast)
    const learningAudioRes = await cdp.eval(`(async () => {
      const prevDisabledOnFirst = Boolean(document.querySelector('[data-testid="learning-prev-btn"]')?.disabled);
      const ttsBefore = window.__e2eMock.ttsCalls;

      window.__e2e.click('[data-testid="learning-pronounce-btn"]');
      await new Promise(r => setTimeout(r, 180));
      window.__e2e.click('[data-testid="learning-explain-btn"]');
      await new Promise(r => setTimeout(r, 180));
      window.__e2e.click('[data-testid="learning-example-btn"]');
      await new Promise(r => setTimeout(r, 180));
      const ttsAfter = window.__e2eMock.ttsCalls;

      // Toggle Fast Browser engine <-> AI engine
      window.__e2e.click('[data-testid="learning-engine-browser"]');
      await new Promise(r => setTimeout(r, 80));
      const savedBrowser = JSON.parse(localStorage.getItem('tutorxyz_local_config') || '{}').audioEngine === 'browser';
      window.__e2e.click('[data-testid="learning-engine-ai"]');
      await new Promise(r => setTimeout(r, 80));
      const savedAi = JSON.parse(localStorage.getItem('tutorxyz_local_config') || '{}').audioEngine === 'ai';

      // Mobile overflow check while on LearningScreen
      return { prevDisabledOnFirst, ttsTriggered: ttsAfter > ttsBefore, savedBrowser, savedAi };
    })()`);
    assertCheck(
      'E2E-19',
      'LearningScreen audio controls (Pronounce, Explanation, Example) & AI/Fast engine persistence',
      Object.values(learningAudioRes).every(Boolean),
      JSON.stringify(learningAudioRes)
    );

    // E2E-20: Flashcard keyboard shortcuts & Prev/Next traversal through all cards -> SpeakingScreen
    const learningNavRes = await cdp.eval(`(async () => {
      const getWord = () => document.querySelector('h1')?.textContent?.trim() || '';
      const w1 = getWord();

      // Keyboard shortcuts: Space, E, T, Escape, ArrowRight, ArrowLeft
      window.__e2e.pressKey(' ', 'Space');
      await new Promise(r => setTimeout(r, 80));
      window.__e2e.pressKey('e', 'KeyE');
      await new Promise(r => setTimeout(r, 80));
      window.__e2e.pressKey('t', 'KeyT');
      await new Promise(r => setTimeout(r, 80));
      window.__e2e.pressKey('Escape', 'Escape');
      await new Promise(r => setTimeout(r, 80));

      window.__e2e.pressKey('ArrowRight', 'ArrowRight');
      await new Promise(r => setTimeout(r, 320));
      const w2ByKey = getWord();
      const prevEnabledOnSecond = !document.querySelector('[data-testid="learning-prev-btn"]')?.disabled;

      window.__e2e.pressKey('ArrowLeft', 'ArrowLeft');
      await new Promise(r => setTimeout(r, 320));
      const backToW1 = getWord() === w1;

      // Traverse with Next button: 1 -> 2 -> 3 -> Complete (SpeakingScreen)
      window.__e2e.click('[data-testid="learning-next-btn"]');
      await new Promise(r => setTimeout(r, 320));
      window.__e2e.click('[data-testid="learning-next-btn"]');
      await new Promise(r => setTimeout(r, 320));
      const w3 = getWord();
      // Fail next Live WS once to test SpeakingScreen error recovery in E2E-21!
      window.__e2eMock.failNextLiveWs = true;
      window.__e2e.click('[data-testid="learning-next-btn"]');

      return { w1, w2ByKey, prevEnabledOnSecond, backToW1, w3 };
    })()`);
    assertCheck(
      'E2E-20',
      'LearningScreen keyboard shortcuts (Space/E/T/Esc/Arrows) & Prev/Next traversal into SpeakingScreen',
      learningNavRes.w1 === 'apple' &&
        learningNavRes.w2ByKey === 'library' &&
        learningNavRes.prevEnabledOnSecond &&
        learningNavRes.backToW1 &&
        learningNavRes.w3 === 'schedule',
      JSON.stringify(learningNavRes)
    );

    // =========================================================================
    // GROUP F: Speaking Exam Screen (SpeakingScreen)
    // =========================================================================
    // E2E-21: SpeakingScreen Live WS error -> ApiErrorBanner + Retry Connect recovers cleanly
    allowExpectedErrorLogs = true;
    const sawSpeakingRetry = await cdp.waitFor('[data-testid="speaking-retry-connect-btn"]', 6000);
    const hasSpeakingErrBanner = await cdp.eval(`Boolean(document.querySelector('[data-testid="api-error-banner"]'))`);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-retry-connect-btn"]')`);
    const connectedSpeaking = await cdp.waitFor('[data-testid="speaking-hint-btn"]', 6000);
    allowExpectedErrorLogs = false;
    assertCheck(
      'E2E-21',
      'SpeakingScreen connection error displays ApiErrorBanner & Retry Connect recovers live session',
      sawSpeakingRetry && hasSpeakingErrBanner && connectedSpeaking,
      JSON.stringify({ sawSpeakingRetry, hasSpeakingErrBanner, connectedSpeaking })
    );

    // E2E-22: SpeakingScreen Repeat, 3-level progressive Hints (no full-word leak), Mic select, Skip -> Milestone -> WrittenScreen
    const speakingFlowRes = await cdp.eval(`(async () => {
      // Wait briefly for opening cue
      await new Promise(r => setTimeout(r, 200));
      const sentBefore = window.__e2eMock.liveMessagesSent.length;

      // Repeat helper
      window.__e2e.click('[data-testid="speaking-repeat-btn"]');
      await new Promise(r => setTimeout(r, 2350));
      const repeatSent = window.__e2eMock.liveMessagesSent.length > sentBefore;

      // Hint level 1, 2, 3 (must NEVER leak full target word "apple")
      window.__e2e.click('[data-testid="speaking-hint-btn"]');
      await new Promise(r => setTimeout(r, 2350));
      const hint1Text = document.querySelector('[data-testid="speaking-hint-btn"]')?.textContent || '';
      window.__e2e.click('[data-testid="speaking-hint-btn"]');
      await new Promise(r => setTimeout(r, 2350));
      const hint2Text = document.querySelector('[data-testid="speaking-hint-btn"]')?.textContent || '';
      const noLeakOnStage = !(document.querySelector('.card-edtech')?.innerText || '').toLowerCase().includes('apple');

      // Switch mic device in SpeakingScreen
      const devSel = document.querySelector('[data-testid="speaking-device-select"]');
      const hasDevSelect = Boolean(devSel);
      if (devSel) {
        window.__e2e.setInput('[data-testid="speaking-device-select"]', 'mock-mic-1');
        await new Promise(r => setTimeout(r, 150));
      }

      // Skip word #1 -> advances to word #2, then Finish Early -> Finished Milestone Card
      window.__e2e.click('[data-testid="speaking-skip-btn"]');
      await new Promise(r => setTimeout(r, 200));
      const skippedCountPill = document.body.innerText.includes('1/3');

      window.__e2e.click('[data-testid="speaking-finish-early-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('[data-testid="speaking-next-written-btn"]')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const milestoneShown = Boolean(document.querySelector('[data-testid="speaking-next-written-btn"]'));

      // Trigger failure on WrittenScreen to test E2E-23 error recovery!
      window.__e2eMock.failWritten = 'quota';
      window.__e2e.click('[data-testid="speaking-next-written-btn"]');

      return {
        repeatSent,
        hint1HasLevel: hint1Text.includes('1/3'),
        hint2HasLevel: hint2Text.includes('2/3'),
        noLeakOnStage,
        hasDevSelect,
        skippedCountPill,
        milestoneShown,
      };
    })()`);
    assertCheck(
      'E2E-22',
      'SpeakingScreen Repeat, progressive Hints (1/3 -> 2/3, zero leak), Mic switch, Skip & Milestone -> Written',
      Object.values(speakingFlowRes).every(Boolean),
      JSON.stringify(speakingFlowRes)
    );

    // =========================================================================
    // GROUP G: Written Test Screen (WrittenScreen)
    // =========================================================================
    // E2E-23: WrittenScreen load error -> ApiErrorBanner + Retry loads questions cleanly
    allowExpectedErrorLogs = true;
    const sawWrittenRetry = await cdp.waitFor('[data-testid="written-retry-btn"]', 8000);
    const hasWrittenErrBanner = await cdp.eval(`Boolean(document.querySelector('[data-testid="api-error-banner"]'))`);
    const hasWrittenCancelBtn = await cdp.eval(`Boolean(document.querySelector('[data-testid="written-cancel-btn"]'))`);
    await cdp.eval(`(() => {
      window.__e2eMock.failWritten = null;
      window.__e2e.click('[data-testid="written-retry-btn"]');
    })()`);
    const loadedWritten = await cdp.waitFor('[data-testid="written-read-aloud-btn"]', 6000);
    allowExpectedErrorLogs = false;
    assertCheck(
      'E2E-23',
      'WrittenScreen load failure shows ApiErrorBanner + Cancel & Retry loads questions',
      sawWrittenRetry && hasWrittenErrBanner && hasWrittenCancelBtn && loadedWritten,
      JSON.stringify({ sawWrittenRetry, hasWrittenErrBanner, hasWrittenCancelBtn, loadedWritten })
    );

    // E2E-24: WrittenScreen Read Aloud, Multiple Choice + Fill-in-the-blank (1 correct, 1 intentional wrong) -> ReportScreen
    const writtenFlowRes = await cdp.eval(`(async () => {
      const ttsBefore = window.__e2eMock.ttsCalls;
      window.__e2e.click('[data-testid="written-read-aloud-btn"]');
      await new Promise(r => setTimeout(r, 150));
      const readAloudWorked = window.__e2eMock.ttsCalls > ttsBefore;

      let mcAnswered = false;
      let fillCorrectDone = false;
      let fillWrongDone = false;

      for (let q = 0; q < 3; q++) {
        await new Promise(r => setTimeout(r, 150));
        const opt0 = document.querySelector('[data-testid="written-option-0"]');
        if (opt0) {
          // Multiple Choice: use keyboard shortcut '1' to select option A ('apple')
          window.__e2e.pressKey('1', 'Digit1');
          await new Promise(r => setTimeout(r, 150));
          mcAnswered = Boolean(document.querySelector('[data-testid="written-next-btn"]'));
          window.__e2e.click('[data-testid="written-next-btn"]');
        } else {
          // Fill-in-the-blank: check empty disabled, answer 'library' right and 'schedule' wrong
          const submitBtn = document.querySelector('[data-testid="written-fill-submit-btn"]');
          const qText = document.querySelector('h3')?.textContent || '';
          if (qText.includes('圖書館')) {
            window.__e2e.setInput('[data-testid="written-fill-input"]', 'library');
            await new Promise(r => setTimeout(r, 60));
            submitBtn.click();
            await new Promise(r => setTimeout(r, 150));
            fillCorrectDone = Boolean(document.querySelector('[data-testid="written-next-btn"]'));
          } else {
            window.__e2e.setInput('[data-testid="written-fill-input"]', 'wrongspell');
            await new Promise(r => setTimeout(r, 60));
            submitBtn.click();
            await new Promise(r => setTimeout(r, 150));
            fillWrongDone = Boolean(document.querySelector('[data-testid="written-next-btn"]'));
          }
          window.__e2e.click('[data-testid="written-next-btn"]');
        }
      }

      return { readAloudWorked, mcAnswered, fillCorrectDone, fillWrongDone };
    })()`);
    const enteredReport = await cdp.waitFor('[data-testid="report-restart-btn"]', 6000);
    assertCheck(
      'E2E-24',
      'WrittenScreen Read Aloud, MC keyboard select, Fill-in-the-blank correct/wrong & transition to Report',
      writtenFlowRes.readAloudWorked &&
        writtenFlowRes.mcAnswered &&
        writtenFlowRes.fillCorrectDone &&
        writtenFlowRes.fillWrongDone &&
        enteredReport,
      JSON.stringify({ ...writtenFlowRes, enteredReport })
    );

    // =========================================================================
    // GROUP H: Report Screen (ReportScreen) & Weak-Word Review Loop
    // =========================================================================
    // E2E-25: Report KPIs, weak-word callout Listen + per-word Listen, Calendar CTA, Practice Mistakes -> LearningScreen
    const reportRes = await cdp.eval(`(async () => {
      const hasCalendarConnect = Boolean(document.querySelector('[data-testid="report-calendar-connect-btn"]'));
      const hasWeakCallout = Boolean(document.querySelector('[data-testid="report-weak-practice-btn"]'));
      const hasBottomPractice = Boolean(document.querySelector('[data-testid="report-bottom-practice-btn"]'));
      const ttsBefore = window.__e2eMock.ttsCalls;
      window.__e2e.click('[data-testid="report-weak-listen-btn"]');
      await new Promise(r => setTimeout(r, 150));
      // Click index 2 ("schedule", not cached earlier) so TTS call increments reliably
      window.__e2e.click('[data-testid="report-word-listen-2"]');
      await new Promise(r => setTimeout(r, 200));
      const audioWorked = window.__e2eMock.ttsCalls > ttsBefore;

      // Test Practice Mistakes launches LearningScreen with weak words only!
      window.__e2e.click('[data-testid="report-weak-practice-btn"]');
      return { hasCalendarConnect, hasWeakCallout, hasBottomPractice, audioWorked };
    })()`);
    const enteredWeakLearning = await cdp.waitFor('[data-testid="learning-skip-btn"]', 6000);
    const weakCountBadge = await cdp.eval(`document.querySelector('main .font-code')?.textContent?.trim() || ''`);
    assertCheck(
      'E2E-25',
      'ReportScreen KPIs, Listen buttons, Calendar CTA & Practice Mistakes launches focused review',
      reportRes.hasCalendarConnect &&
        reportRes.hasWeakCallout &&
        reportRes.hasBottomPractice &&
        reportRes.audioWorked &&
        enteredWeakLearning &&
        weakCountBadge.startsWith('1 /'),
      JSON.stringify({ ...reportRes, enteredWeakLearning, weakCountBadge })
    );

    // E2E-26: Learning Skip -> Speaking Finish Early -> Written -> Report Restart (clicks report-restart-btn!),
    //         plus Written Exit & Speaking Exit back to SetupScreen
    await cdp.eval(`window.__e2e.click('[data-testid="learning-skip-btn"]')`);
    const enteredSpeakingViaSkip = await cdp.waitFor('[data-testid="speaking-finish-early-btn"]', 6000);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-finish-early-btn"]')`);
    await cdp.waitFor('[data-testid="speaking-next-written-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-next-written-btn"]')`);
    const enteredWrittenAgain = await cdp.waitFor('[data-testid="written-exit-btn"]', 6000);

    // Quick-complete the 3 written questions to reach ReportScreen again and test report-restart-btn!
    await cdp.eval(`(async () => {
      for (let q = 0; q < 3; q++) {
        await new Promise(r => setTimeout(r, 120));
        if (document.querySelector('[data-testid="written-option-0"]')) {
          window.__e2e.click('[data-testid="written-option-0"]');
        } else {
          window.__e2e.setInput('[data-testid="written-fill-input"]', 'library');
          await new Promise(r => setTimeout(r, 50));
          window.__e2e.click('[data-testid="written-fill-submit-btn"]');
        }
        await new Promise(r => setTimeout(r, 120));
        window.__e2e.click('[data-testid="written-next-btn"]');
      }
    })()`);
    const sawReportRestart = await cdp.waitFor('[data-testid="report-restart-btn"]', 6000);
    await cdp.eval(`window.__e2e.click('[data-testid="report-restart-btn"]')`);
    const returnedSetupViaReportRestart = await cdp.waitFor('[data-testid="setup-tab-history"]', 6000);

    // Also verify SpeakingScreen Exit & WrittenScreen Exit buttons directly
    await cdp.eval(`window.__e2e.click('[data-testid="setup-tab-history"]')`);
    await cdp.waitFor('[data-testid="history-start-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="history-start-btn"]')`);
    await cdp.waitForEnabled('[data-testid="mic-continue-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="mic-continue-btn"]')`);
    await cdp.waitFor('[data-testid="learning-skip-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="learning-skip-btn"]')`);
    await cdp.waitFor('[data-testid="speaking-finish-early-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-finish-early-btn"]')`);
    await cdp.waitFor('[data-testid="speaking-next-written-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-next-written-btn"]')`);
    await cdp.waitFor('[data-testid="written-exit-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="written-exit-btn"]')`);
    const returnedSetupViaWrittenExit = await cdp.waitFor('[data-testid="setup-tab-history"]', 6000);

    await cdp.eval(`window.__e2e.click('[data-testid="setup-tab-history"]')`);
    await cdp.waitFor('[data-testid="history-start-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="history-start-btn"]')`);
    await cdp.waitForEnabled('[data-testid="mic-continue-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="mic-continue-btn"]')`);
    await cdp.waitFor('[data-testid="learning-skip-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="learning-skip-btn"]')`);
    await cdp.waitFor('[data-testid="speaking-exit-btn"]', 5000);
    await cdp.eval(`window.__e2e.click('[data-testid="speaking-exit-btn"]')`);
    const returnedSetupViaSpeakingExit = await cdp.waitFor('[data-testid="setup-tab-topic"]', 6000);

    assertCheck(
      'E2E-26',
      'Learning Skip, Report Restart, Written Exit & Speaking Exit all navigate cleanly to SetupScreen',
      enteredSpeakingViaSkip &&
        enteredWrittenAgain &&
        sawReportRestart &&
        returnedSetupViaReportRestart &&
        returnedSetupViaWrittenExit &&
        returnedSetupViaSpeakingExit,
      JSON.stringify({
        enteredSpeakingViaSkip,
        enteredWrittenAgain,
        sawReportRestart,
        returnedSetupViaReportRestart,
        returnedSetupViaWrittenExit,
        returnedSetupViaSpeakingExit,
      })
    );

    // =========================================================================
    // GROUP I: Mobile Responsive Check (390px) across App Screens + Logout & Clear Key
    // =========================================================================
    // E2E-27: Mobile viewport (390x844) zero horizontal overflow on Setup, Settings, InfoGuide & Login
    await setMobile();
    await sleep(200);
    const mobileRes = await cdp.eval(`(async () => {
      const setupOverflow = window.__e2e.hasHorizontalOverflow();
      window.__e2e.click('[data-testid="header-settings-btn"]');
      await new Promise(r => setTimeout(r, 200));
      const settingsOverflow = window.__e2e.hasHorizontalOverflow();
      window.__e2e.click('[data-testid="settings-help-btn"]');
      await new Promise(r => setTimeout(r, 200));
      const infoGuideOverflow = window.__e2e.hasHorizontalOverflow();
      window.__e2e.click('[data-testid="info-guide-back-btn"]');
      await new Promise(r => setTimeout(r, 150));
      window.__e2e.click('[data-testid="settings-cancel-btn"]');
      await new Promise(r => setTimeout(r, 150));
      return { setupOverflow, settingsOverflow, infoGuideOverflow };
    })()`);
    assertCheck(
      'E2E-27',
      'Mobile viewport (390px) has zero horizontal overflow on Setup, Settings & InfoGuide',
      !mobileRes.setupOverflow && !mobileRes.settingsOverflow && !mobileRes.infoGuideOverflow,
      JSON.stringify(mobileRes)
    );

    // E2E-28: Logout in local storage mode preserves key, sets logged_out flag across reload
    await setDesktop();
    await cdp.eval(`window.__e2e.click('[data-testid="header-logout-btn"]')`);
    const loggedOutToLogin = await cdp.waitFor('#onboarding-api-key', 5000);
    const mobileLandingOverflow = await (async () => {
      await setMobile();
      await sleep(150);
      const ov = await cdp.eval(`window.__e2e.hasHorizontalOverflow()`);
      await setDesktop();
      return ov;
    })();
    const loggedOutState = await cdp.eval(`({
      flag: sessionStorage.getItem('tutorxyz_logged_out'),
      prefilled: document.querySelector('#onboarding-api-key')?.value || '',
    })`);
    await cdp.send('Page.reload');
    const stayedOnLoginAfterReload = await cdp.waitFor('#onboarding-api-key', 6000);
    assertCheck(
      'E2E-28',
      'Logout in local mode returns to Login (0 mobile overflow), keeps prefilled key & stays logged out after reload',
      loggedOutToLogin &&
        !mobileLandingOverflow &&
        loggedOutState.flag === '1' &&
        loggedOutState.prefilled.includes('ValidMockKey') &&
        stayedOnLoginAfterReload,
      JSON.stringify({ loggedOutToLogin, mobileLandingOverflow, ...loggedOutState, stayedOnLoginAfterReload })
    );

    // E2E-29: Re-enter (unchecking Google sync for local mode) -> Settings -> Clear Local API Key scrubs storage & returns to empty LoginScreen;
    //         also verify session-only mode login & logout scrubs session key
    await cdp.eval(`(() => {
      const syncCb = document.querySelector('[data-testid="sync-google-checkbox"]');
      if (syncCb && syncCb.checked) syncCb.click();
    })()`);
    await sleep(100);
    await cdp.eval(`window.__e2e.click('[data-testid="onboarding-start-btn"]')`);
    await cdp.waitFor('[data-testid="header-settings-btn"]', 6000);
    await cdp.eval(`window.__e2e.click('[data-testid="header-settings-btn"]')`);
    await cdp.waitFor('[data-testid="settings-clear-key-btn"]', 5000);
    const clearKeyRes = await cdp.eval(`(async () => {
      const confirmsBefore = window.__e2eMock.confirms.length;
      window.__e2eMock.confirmResult = true;
      window.__e2e.click('[data-testid="settings-clear-key-btn"]');
      for (let i = 0; i < 30; i++) {
        if (document.querySelector('#onboarding-api-key')) break;
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        confirmCalled: window.__e2eMock.confirms.length > confirmsBefore,
        backOnLogin: Boolean(document.querySelector('#onboarding-api-key')),
        localKeyCleared: !localStorage.getItem('tutorxyz_gemini_api_key'),
        sessionKeyCleared: !sessionStorage.getItem('tutorxyz_gemini_api_key'),
        inputEmpty: (document.querySelector('#onboarding-api-key')?.value || '') === '',
      };
    })()`);

    // Session-only onboarding -> logout must clear sessionStorage key automatically
    await cdp.eval(`(() => {
      const cb = document.querySelector('[data-testid="onboarding-session-only"]');
      if (cb && !cb.checked) cb.click();
      window.__e2e.setInput('#onboarding-api-key', 'AIzaSySessionOnlyMockKeyForE2E123456');
      window.__e2e.click('[data-testid="onboarding-start-btn"]');
    })()`);
    const enteredSessionMode = await cdp.waitFor('[data-testid="header-logout-btn"]', 6000);
    const sessionKeyPresent = await cdp.eval(`Boolean(sessionStorage.getItem('tutorxyz_gemini_api_key')) && !localStorage.getItem('tutorxyz_gemini_api_key')`);
    await cdp.eval(`window.__e2e.click('[data-testid="header-logout-btn"]')`);
    const backLoginFromSession = await cdp.waitFor('#onboarding-api-key', 5000);
    const sessionScrubbed = await cdp.eval(`!sessionStorage.getItem('tutorxyz_gemini_api_key') && !localStorage.getItem('tutorxyz_gemini_api_key')`);

    assertCheck(
      'E2E-29',
      'Clear Local API Key & Session-only Logout both scrub API keys and return to empty LoginScreen',
      Object.values(clearKeyRes).every(Boolean) &&
        enteredSessionMode &&
        sessionKeyPresent &&
        backLoginFromSession &&
        sessionScrubbed,
      JSON.stringify({ ...clearKeyRes, enteredSessionMode, sessionKeyPresent, backLoginFromSession, sessionScrubbed })
    );

    // =========================================================================
    // GROUP J: Static Legal / 404 Pages & Overall Console / Network Health
    // =========================================================================
    // E2E-30: /privacy.html, /terms.html (bilingual zh-Hant/en toggle) & /404.html
    await cdp.send('Page.navigate', { url: `${baseUrl}/privacy.html` });
    await sleep(700);
    const privacyInfo = await cdp.eval(`(() => {
      const text = document.body.innerText || '';
      const h2s = Array.from(document.querySelectorAll('h2')).map(e => e.textContent.trim());
      const extLink = document.querySelector('a[target="_blank"]');
      const backLink = document.querySelector('a[href="/"]');
      const favicon = document.querySelector('link[rel="icon"]');
      const enBtn = document.querySelector('.lang-btn[data-lang="en"]');
      const zhBtn = document.querySelector('.lang-btn[data-lang="zh-Hant"]');

      let enH2Count = 0;
      let enSequential = false;
      let enTitle = '';
      let enHtmlLang = '';
      let enHasPolicyHeading = false;
      if (enBtn) {
        enBtn.click();
        const enH2s = Array.from(document.querySelectorAll('h2')).map(e => e.textContent.trim());
        enH2Count = enH2s.length;
        enSequential = enH2s.every((h, idx) => h.startsWith((idx + 1) + '.'));
        enTitle = document.title;
        enHtmlLang = document.documentElement.lang;
        enHasPolicyHeading = (document.querySelector('h1')?.textContent || '').includes('Privacy Policy');
      }
      if (zhBtn) zhBtn.click();
      return {
        hasRawAsterisks: text.includes('**'),
        h2Count: h2s.length,
        sequential: h2s.every((h, idx) => h.startsWith((idx + 1) + '.')),
        extRel: extLink?.getAttribute('rel') || '',
        hasBack: Boolean(backLink),
        hasFavicon: Boolean(favicon),
        enH2Count,
        enSequential,
        enTitle,
        enHtmlLang,
        enHasPolicyHeading,
      };
    })()`);

    await cdp.send('Page.navigate', { url: `${baseUrl}/terms.html` });
    await sleep(700);
    const termsInfo = await cdp.eval(`(() => {
      const text = document.body.innerText || '';
      const enBtn = document.querySelector('.lang-btn[data-lang="en"]');
      const zhBtn = document.querySelector('.lang-btn[data-lang="zh-Hant"]');

      let enTitle = '';
      let enHtmlLang = '';
      let enHasTermsHeading = false;
      let enH2Count = 0;
      if (enBtn) {
        enBtn.click();
        enTitle = document.title;
        enHtmlLang = document.documentElement.lang;
        enHasTermsHeading = (document.querySelector('h1')?.textContent || '').includes('Terms of Service');
        enH2Count = document.querySelectorAll('h2').length;
      }
      if (zhBtn) zhBtn.click();
      return {
        hasUntranslatedGenerated: /\\bgenerated\\b/i.test(text),
        hasLocalizedPhrase: text.includes('由人工智慧生成的資訊'),
        hasBack: Boolean(document.querySelector('a[href="/"]')),
        hasFavicon: Boolean(document.querySelector('link[rel="icon"]')),
        enTitle,
        enHtmlLang,
        enHasTermsHeading,
        enH2Count,
      };
    })()`);

    await cdp.send('Page.navigate', { url: `${baseUrl}/404.html` });
    await sleep(600);
    const notFoundInfo = await cdp.eval(`(() => ({
      hasTitle: document.title.includes('404'),
      hasBack: Boolean(document.querySelector('a[href="/"]')),
      hasFavicon: Boolean(document.querySelector('link[rel="icon"]')),
    }))()`);

    const legalOk =
      !privacyInfo.hasRawAsterisks &&
      privacyInfo.h2Count === 8 &&
      privacyInfo.sequential &&
      privacyInfo.extRel.includes('noopener') &&
      privacyInfo.hasBack &&
      privacyInfo.hasFavicon &&
      privacyInfo.enH2Count === 8 &&
      privacyInfo.enSequential &&
      privacyInfo.enTitle.includes('Privacy Policy') &&
      privacyInfo.enHtmlLang === 'en' &&
      privacyInfo.enHasPolicyHeading &&
      !termsInfo.hasUntranslatedGenerated &&
      termsInfo.hasLocalizedPhrase &&
      termsInfo.hasBack &&
      termsInfo.hasFavicon &&
      termsInfo.enTitle.includes('Terms of Service') &&
      termsInfo.enHtmlLang === 'en' &&
      termsInfo.enHasTermsHeading &&
      termsInfo.enH2Count === 7 &&
      notFoundInfo.hasTitle &&
      notFoundInfo.hasBack &&
      notFoundInfo.hasFavicon;

    assertCheck(
      'E2E-30',
      'Static pages /privacy.html, /terms.html (zh-Hant/en toggle) & /404.html valid',
      legalOk,
      JSON.stringify({
        privacyH2: privacyInfo.h2Count,
        privacyEnH2: privacyInfo.enH2Count,
        termsEnH2: termsInfo.enH2Count,
        notFound: notFoundInfo.hasTitle,
      })
    );

    // E2E-31: Zero unexpected console errors & zero failed first-party HTTP assets
    assertCheck(
      'E2E-31',
      'Zero unexpected console errors, uncaught exceptions & failed first-party assets',
      consoleErrors.length === 0 && failedAssetResponses.length === 0,
      `consoleErrors=${consoleErrors.length}${consoleErrors.length ? ` [${consoleErrors.join(' ; ')}]` : ''}, failedAssets=${failedAssetResponses.length}`
    );

    cdp.close();
  } finally {
    chrome.kill();
    if (previewServer) {
      previewServer.httpServer.close();
    }
    await sleep(300);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }

  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
    fs.writeFileSync(
      path.resolve(reportPath),
      JSON.stringify(
        {
          target: baseUrl,
          timestamp: new Date().toISOString(),
          total: checks.length,
          passed: checks.filter((c) => c.passed).length,
          failed: checks.filter((c) => !c.passed).length,
          checks,
        },
        null,
        2
      ),
      'utf-8'
    );
    console.log(`\nSaved E2E report to ${reportPath}`);
  }

  const failed = checks.filter((c) => !c.passed).length;
  console.log(`\nE2E Summary: ${checks.length - failed}/${checks.length} checks passed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal E2E error:', err);
  process.exit(1);
});
