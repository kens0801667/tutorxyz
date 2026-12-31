# tutorxyz Speech Gateway (`gcp-speech-gateway`)

Lightweight Node.js + TypeScript Cloud Run proxy (Scale-to-Zero, zero FFmpeg) powering tutorxyz's non-Gemini speaking architecture:

- **`POST /api/asr/evaluate`**: Blind English word + letter-by-letter ASR via **Groq `whisper-large-v3`** + `letterNormalizer` (with optional 429/5xx fallback chain: `whisper-large-v3-turbo` → `Azure STT NBest[0].Lexical`).
- **`POST /api/asr/pronunciation`**: On-demand pronunciation diagnostics via **Azure AI Speech Pronunciation Assessment** (0–100 overall + syllable & IPA phoneme scores).
- **`POST /api/tts`**: 7-language Neural TTS via **Azure AI Speech** with automatic mixed-language SSML (`<lang xml:lang="en-US">` for embedded English words/letters), SHA-256 in-memory LRU cache (+ optional GCS bucket cache), and HTTP `Cache-Control`.
- **`GET /healthz`**: Health & provider readiness check (exposes zero secrets).

---

## Privacy & Cost Guardrails

1. **Zero Disk Writes / Zero Audio Logging**: Student WAV uploads are validated and forwarded strictly in memory, then immediately released. No audio bytes, raw transcripts, or API keys are ever logged or saved.
2. **Origin / CORS Whitelist**: Strictly allows `http://localhost:3000`, `https://tutorxyz.ken7.me`, and optional `*.ts.net` (when `ALLOW_TAILSCALE_ORIGINS=true` during local iPad testing). Non-whitelisted origins receive `403`.
3. **Hard Caps & IP Rate Limiting**:
   - Audio upload: `<= 500 KB` and `<= 12 seconds` (standard 16kHz 16-bit Mono PCM WAV).
   - TTS input: `<= 300 characters`.
   - Per-IP sliding-window rate limit (`RATE_LIMIT_MAX_REQUESTS`, default `60 req/min`).
4. **Azure Free Tier Cost Protection**: Bind your Azure Speech resource to the **F0 (Free) pricing tier** in Azure Portal so it hard-caps at the free monthly allowance instead of billing overages.

---

## Local Development

```bash
cd gcp-speech-gateway
npm install
cp .env.example .env.local
# Fill GROQ_API_KEY, AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (or reuse repo root ../.env.local)
npm run dev
```

The server listens on `http://localhost:8080`. To test on an iPad via Tailscale, uncomment the `proxy: { '/api': 'http://localhost:8080' }` block in the root `vite.config.ts` and expose Vite with `tailscale serve`.

### Offline Pre-Synthesis of Fixed Prompts

```bash
cd gcp-speech-gateway
npx tsx scripts/presynthesize-prompts.ts --dry-run
npx tsx scripts/presynthesize-prompts.ts --langs=all
```

Outputs static MP3 files and `manifest.json` into `../public/audio/`.

---

## Deploy to GCP Cloud Run (Scale-to-Zero)

```bash
gcloud run deploy tutorxyz-speech-gateway \
  --source ./gcp-speech-gateway \
  --region asia-east1 \
  --platform managed \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 5 \
  --memory 256Mi \
  --cpu 1 \
  --timeout 30 \
  --set-env-vars "NODE_ENV=production,GROQ_ASR_MODEL=whisper-large-v3,GROQ_ASR_FALLBACK_MODEL=whisper-large-v3-turbo,ENABLE_ASR_FALLBACK=true,ALLOW_TAILSCALE_ORIGINS=false,ALLOWED_ORIGINS=https://tutorxyz.ken7.me,AZURE_SPEECH_REGION=southeastasia" \
  --set-secrets "GROQ_API_KEY=groq-api-key:latest,AZURE_SPEECH_KEY=azure-speech-key:latest"
```

> Tip: For GCS persistent TTS caching across Cloud Run cold starts, add `,GCS_CACHE_BUCKET=your-bucket-name` to `--set-env-vars` and grant `Storage Object User` to the Cloud Run service account.
