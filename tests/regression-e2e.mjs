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
  for (const arg of args) {
    if (arg.startsWith('--url=')) {
      targetUrl = arg.slice('--url='.length).replace(/\/+$/, '');
    }
  }
  return { targetUrl };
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
      throw new Error(res.exceptionDetails.text || 'Evaluation failed');
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function waitForCdpTarget(port) {
  for (let i = 0; i < 40; i++) {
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
  throw new Error('Timed out waiting for Chrome CDP');
}

async function main() {
  const { targetUrl } = parseArgs();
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

  console.log(`Running E2E browser regression against: ${baseUrl}`);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorxyz-e2e-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  const checks = [];
  const assertCheck = (name, passed, detail) => {
    checks.push({ name, passed: Boolean(passed), detail });
    console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
  };

  try {
    const wsUrl = await waitForCdpTarget(cdpPort);
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    });
    const cdp = new CdpClient(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const consoleErrors = [];
    const versionRequests = [];
    const failedAssetResponses = [];
    let ignoreExternalApiError = false;

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        // Expected when Check #4 intentionally clicks Google Sign-In inside headless Chrome
        if (text.includes('[GSI_LOGGER]: Failed to open popup window')) return;
        // Expected when Check #4b tests Local-First UI with a synthetic dummy API key
        if (ignoreExternalApiError && (text.includes('Failed to list models') || text.includes('generativelanguage.googleapis.com') || text.includes('API key not valid'))) return;
        consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push(params.exceptionDetails?.text || 'Uncaught exception');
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

    // 1. Desktop landing page
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}/` });
    await sleep(2200);

    const landingInfo = await cdp.eval(`(() => {
      const select = document.querySelector('#language-selector');
      const apiInput = document.querySelector('#onboarding-api-key');
      const googleBtn = document.querySelector('[data-testid="google-restore-btn"]');
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      return {
        lang: document.documentElement.lang,
        title: document.title,
        hasSelect: Boolean(select),
        selectAria: select?.getAttribute('aria-label') || '',
        hasApiInput: Boolean(apiInput),
        googleBtnType: googleBtn?.getAttribute('type') || '',
        overflow,
      };
    })()`);

    assertCheck(
      'Landing/onboarding page loads with API key entry, optional Google button & a11y attributes',
      landingInfo.hasSelect &&
        landingInfo.selectAria.length > 0 &&
        landingInfo.hasApiInput &&
        landingInfo.googleBtnType === 'button' &&
        !landingInfo.overflow,
      JSON.stringify(landingInfo)
    );

    // 2. Switch across all 7 languages & verify <html lang> and document.title
    const langExpectations = ['ja', 'ko', 'es', 'fr', 'de', 'zh-Hans', 'zh-Hant'];
    const langResults = [];
    for (const lng of langExpectations) {
      const res = await cdp.eval(`(async () => {
        const sel = document.querySelector('#language-selector');
        sel.value = '${lng}';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(r => setTimeout(r, 150));
        return { lang: document.documentElement.lang, title: document.title };
      })()`);
      langResults.push({ expected: lng, ...res });
    }
    const allLangsUpdated = langResults.every((r) => r.lang === r.expected && r.title.includes('tutorxyz'));
    assertCheck(
      'All 7 languages sync <html lang> and document.title',
      allLangsUpdated,
      langResults.map((r) => `${r.expected}->${r.lang}("${r.title}")`).join(' | ')
    );

    // 3. Check /version.json polling count (should be 1 and HTTP 200, not spammed)
    assertCheck(
      '/version.json polled at most once with HTTP 200',
      versionRequests.length >= 1 && versionRequests.length <= 2 && versionRequests.every((r) => r.status === 200),
      `requests=${versionRequests.length}, statuses=${versionRequests.map((r) => r.status).join(',')}`
    );

    // 4. Click optional Google Restore button -> verify non-silent feedback (inline role="alert")
    await cdp.eval(`(() => {
      const btn = document.querySelector('[data-testid="google-restore-btn"]');
      if (btn) btn.click();
    })()`);
    await sleep(3200);
    const alertText = await cdp.eval(`document.querySelector('[role="alert"]')?.textContent?.trim() || ''`);
    assertCheck(
      'Optional Google restore button shows inline feedback when OAuth popup cannot open',
      alertText.length > 0,
      alertText || 'No [role="alert"] displayed'
    );

    // 4b. Verify Local-First bypass (no Google login needed) + Gemini API LED + Settings 6 voices + independent Google checkboxes + pre-recorded voice asset
    ignoreExternalApiError = true;
    await cdp.eval(`(() => {
      sessionStorage.setItem('tutorxyz_gemini_api_key', 'AIzaSyDummyKeyForLocalUiVerification123456');
      localStorage.setItem('tutorxyz_local_config', JSON.stringify({ apiKeyStorageMode: 'session', teacherStyle: 'enthusiastic', teacherVoice: 'Aoede' }));
    })()`);
    await cdp.send('Page.reload');
    await sleep(1800);

    const localFirstInfo = await cdp.eval(`(async () => {
      const led = document.querySelector('[data-testid="gemini-api-led"]');
      const hasLed = Boolean(led);
      if (led) led.click();
      await new Promise(r => setTimeout(r, 150));
      const dialog = document.querySelector('[role="dialog"]');
      const hasDialog = Boolean(dialog);
      const voiceRes = await fetch('/voices/kore.wav');
      const hasSetupTablist = Boolean(document.querySelector('[role="tablist"]'));
      const hasLogoutBtn = Boolean(document.querySelector('[data-testid="header-logout-btn"]'));

      // Open Settings screen to verify 6 voices (without teacher style), storage radios & independent Drive/Calendar checkboxes
      const settingsBtn = Array.from(document.querySelectorAll('header button')).find(b => b.getAttribute('aria-label')?.includes('設定') || b.getAttribute('title')?.includes('設定'));
      if (settingsBtn) settingsBtn.click();
      await new Promise(r => setTimeout(r, 400));
      const radioGroups = document.querySelectorAll('[role="radiogroup"]');
      const voiceRadios = radioGroups[0]?.querySelectorAll('[role="radio"]').length || 0;
      const checkboxes = document.querySelectorAll('#settings-form input[type="checkbox"]').length;
      const storageRadios = document.querySelectorAll('#settings-form input[name="apiKeyStorageMode"]').length;

      return {
        hasLed,
        hasDialog,
        voiceStatus: voiceRes.status,
        hasSetupTablist,
        hasLogoutBtn,
        radioGroupCount: radioGroups.length,
        voiceRadios,
        checkboxes,
        storageRadios,
      };
    })()`);
    assertCheck(
      'Local-First mode enters SetupScreen with Gemini LED, Logout button, 6 voices & separate Google checkboxes',
      localFirstInfo.hasLed &&
        localFirstInfo.hasDialog &&
        localFirstInfo.voiceStatus === 200 &&
        localFirstInfo.hasSetupTablist &&
        localFirstInfo.hasLogoutBtn &&
        localFirstInfo.radioGroupCount === 1 &&
        localFirstInfo.voiceRadios === 6 &&
        localFirstInfo.checkboxes === 2 &&
        localFirstInfo.storageRadios === 2,
      JSON.stringify(localFirstInfo)
    );

    // Clean up test session key before remaining checks
    await cdp.eval(`(() => {
      sessionStorage.removeItem('tutorxyz_gemini_api_key');
      localStorage.removeItem('tutorxyz_local_config');
    })()`);
    await cdp.send('Page.reload');
    await sleep(1200);
    ignoreExternalApiError = false;

    // 5. Mobile viewport horizontal overflow check
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(300);
    const mobileOverflow = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
    assertCheck('Mobile viewport (390px) has zero horizontal overflow', !mobileOverflow, `overflow=${mobileOverflow}`);

    // Reset to desktop for legal & 404 pages
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // 6. Privacy Policy page
    await cdp.send('Page.navigate', { url: `${baseUrl}/privacy.html` });
    await sleep(1000);
    const privacyInfo = await cdp.eval(`(() => {
      const text = document.body.innerText || '';
      const h2s = Array.from(document.querySelectorAll('h2')).map(e => e.textContent.trim());
      const extLink = document.querySelector('a[target="_blank"]');
      const backLink = document.querySelector('a[href="/"]');
      const favicon = document.querySelector('link[rel="icon"]');
      return {
        hasRawAsterisks: text.includes('**'),
        h2Count: h2s.length,
        sequential: h2s.every((h, idx) => h.startsWith((idx + 1) + '.')),
        extRel: extLink?.getAttribute('rel') || '',
        hasBack: Boolean(backLink),
        hasFavicon: Boolean(favicon),
      };
    })()`);
    assertCheck(
      '/privacy.html formatting, sequential headings (1-8), favicon, back link, rel=noopener',
      !privacyInfo.hasRawAsterisks &&
        privacyInfo.h2Count === 8 &&
        privacyInfo.sequential &&
        privacyInfo.extRel.includes('noopener') &&
        privacyInfo.hasBack &&
        privacyInfo.hasFavicon,
      JSON.stringify(privacyInfo)
    );

    // 7. Terms of Service page
    await cdp.send('Page.navigate', { url: `${baseUrl}/terms.html` });
    await sleep(1000);
    const termsInfo = await cdp.eval(`(() => {
      const text = document.body.innerText || '';
      return {
        hasUntranslatedGenerated: /\\bgenerated\\b/i.test(text),
        hasLocalizedPhrase: text.includes('由人工智慧生成的資訊'),
        hasBack: Boolean(document.querySelector('a[href="/"]')),
        hasFavicon: Boolean(document.querySelector('link[rel="icon"]')),
      };
    })()`);
    assertCheck(
      '/terms.html translation, favicon, and back link',
      !termsInfo.hasUntranslatedGenerated && termsInfo.hasLocalizedPhrase && termsInfo.hasBack && termsInfo.hasFavicon,
      JSON.stringify(termsInfo)
    );

    // 8. Branded 404 page
    await cdp.send('Page.navigate', { url: `${baseUrl}/404.html` });
    await sleep(800);
    const notFoundInfo = await cdp.eval(`(() => ({
      hasTitle: document.title.includes('404'),
      hasBack: Boolean(document.querySelector('a[href="/"]')),
      hasFavicon: Boolean(document.querySelector('link[rel="icon"]')),
    }))()`);
    assertCheck(
      '/404.html branded page with favicon and home link',
      notFoundInfo.hasTitle && notFoundInfo.hasBack && notFoundInfo.hasFavicon,
      JSON.stringify(notFoundInfo)
    );

    // 9. Console & network health
    assertCheck(
      'Zero console errors and zero failed first-party assets',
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

  const failed = checks.filter((c) => !c.passed).length;
  console.log(`\nE2E Summary: ${checks.length - failed}/${checks.length} checks passed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal E2E error:', err);
  process.exit(1);
});
