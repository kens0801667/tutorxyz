import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv, Plugin } from 'vite';
import fs from 'fs';
import { execSync, execFile } from 'child_process';

const packageJson = JSON.parse(fs.readFileSync('./package.json', 'utf-8'));
const version: string = packageJson.version || '0.0.0';

function safeExec(cmd: string, fallback: string): string {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || fallback;
  } catch {
    return fallback;
  }
}

const rawSha = process.env.VITE_GIT_SHA || process.env.GITHUB_SHA || safeExec('git rev-parse --short HEAD', 'local');
const gitSha = rawSha.slice(0, 7);
const buildNumber =
  process.env.VITE_BUILD_NUMBER ||
  process.env.GITHUB_RUN_NUMBER ||
  safeExec('git rev-list --count HEAD', '0');
const buildTime = new Date().toISOString();
const fullVersion = `v${version}+b${buildNumber}.${gitSha}`;

const versionPayload = {
  version,
  buildNumber,
  gitSha,
  buildTime,
  fullVersion,
};

function emitVersionJsonPlugin(): Plugin {
  return {
    name: 'emit-version-json',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(versionPayload, null, 2));
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify(versionPayload, null, 2),
      });
    },
  };
}

function devTtsPcmPlugin(): Plugin {
  return {
    name: 'dev-tts-pcm',
    configureServer(server) {
      server.middlewares.use('/__dev/tts-pcm', (req, res) => {
        const url = new URL(req.url || '/', 'http://localhost');
        const text = (url.searchParams.get('text') || '').trim().slice(0, 200);
        const rate = Math.max(-5, Math.min(3, parseInt(url.searchParams.get('rate') || '-1', 10) || -1));
        if (!text) {
          res.statusCode = 400;
          res.end('Missing text parameter');
          return;
        }

        const psScript = `
          $ErrorActionPreference = 'Stop'
          Add-Type -AssemblyName System.Speech
          $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
          $enVoice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
          if ($enVoice) { $synth.SelectVoice($enVoice.VoiceInfo.Name) }
          $synth.Rate = ${rate}
          $ms = New-Object System.IO.MemoryStream
          $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
          $synth.SetOutputToAudioStream($ms, $fmt)
          $synth.Speak($env:DEV_TTS_TEXT)
          $synth.SetOutputToNull()
          $bytes = $ms.ToArray()
          $synth.Dispose()
          $ms.Dispose()
          [Console]::Write([Convert]::ToBase64String($bytes))
        `;

        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psScript],
          { env: { ...process.env, DEV_TTS_TEXT: text }, maxBuffer: 20 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err) {
              res.statusCode = 500;
              res.end(`TTS synthesis failed: ${stderr || err.message}`);
              return;
            }
            const pcmBuffer = Buffer.from(stdout.trim(), 'base64');
            if (pcmBuffer.length === 0) {
              res.statusCode = 500;
              res.end(`TTS synthesis returned 0 bytes: ${stderr || 'empty stream'}`);
              return;
            }
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Cache-Control', 'no-store');
            res.end(pcmBuffer);
          }
        );
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss(), emitVersionJsonPlugin(), devTtsPcmPlugin()],
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(version),
      'import.meta.env.VITE_BUILD_NUMBER': JSON.stringify(buildNumber),
      'import.meta.env.VITE_GIT_SHA': JSON.stringify(gitSha),
      'import.meta.env.VITE_BUILD_TIME': JSON.stringify(buildTime),
      'import.meta.env.VITE_APP_FULL_VERSION': JSON.stringify(fullVersion),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            'vendor-genai': ['@google/genai'],
            'vendor-sentry': ['@sentry/react'],
            'vendor-motion': ['motion'],
            'vendor-i18n': ['i18next', 'react-i18next', 'i18next-browser-languagedetector'],
            'vendor-icons': ['lucide-react'],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      allowedHosts: ['.ts.net'],
      proxy: {
        '/api': 'http://127.0.0.1:8080',
        '/healthz': 'http://127.0.0.1:8080',
      },
    },
    preview: {
      allowedHosts: ['.ts.net'],
      proxy: {
        '/api': 'http://127.0.0.1:8080',
        '/healthz': 'http://127.0.0.1:8080',
      },
    },
  };
});
