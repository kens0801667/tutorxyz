/**
 * End-to-end local verification script for gcp-speech-gateway endpoints:
 * - GET  /healthz
 * - POST /api/asr/evaluate (real PCM->WAV fixtures + provider header check)
 * - POST /api/asr/pronunciation (Azure Pronunciation Assessment)
 * - POST /api/tts (Mixed zh-Hant + English SSML -> MP3 magic bytes + LRU Cache HIT)
 * - Security guardrails (CORS 403, WAV >500KB 413, TTS >300 chars 400)
 *
 * Usage:
 *   npx tsx scripts/verify-endpoints.ts [baseUrl]
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.argv[2] || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const FIXTURE_DIR = path.resolve(process.cwd(), '..', 'tests', 'fixtures', 'audio');

function encodePcm16ToWav(pcm: Buffer, sampleRate = 16000): Buffer {
  const wav = Buffer.alloc(44 + pcm.byteLength);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + pcm.byteLength, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(pcm.byteLength, 40);
  pcm.copy(wav, 44);
  return wav;
}

function loadWavFixture(name: string): Buffer {
  return encodePcm16ToWav(fs.readFileSync(path.join(FIXTURE_DIR, name)), 16000);
}

async function main() {
  console.log(`Verifying gcp-speech-gateway at ${BASE_URL}...\n`);

  // 1. GET /healthz
  const healthRes = await fetch(`${BASE_URL}/healthz`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as any;
  assert.equal(health.ok, true);
  assert.equal(health.providers.groq, true);
  assert.equal(health.providers.azure, true);
  console.log(`1. GET /healthz -> PASS`, JSON.stringify(health));

  // 2. Security guardrails
  const badOriginRes = await fetch(`${BASE_URL}/healthz`, {
    headers: { Origin: 'https://evil-attacker.example.com' },
  });
  assert.equal(badOriginRes.status, 403);

  const goodTsOriginRes = await fetch(`${BASE_URL}/healthz`, {
    headers: { Origin: 'https://my-mac.tail1234.ts.net' },
  });
  assert.equal(goodTsOriginRes.status, 200);
  assert.equal(goodTsOriginRes.headers.get('access-control-allow-origin'), 'https://my-mac.tail1234.ts.net');

  const oversizedWav = encodePcm16ToWav(Buffer.alloc(520 * 1024), 16000);
  const oversizedRes = await fetch(`${BASE_URL}/api/asr/evaluate`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: new Uint8Array(oversizedWav),
  });
  assert.equal(oversizedRes.status, 413);

  const oversizedTtsRes = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'a'.repeat(305), lang: 'zh-Hant' }),
  });
  assert.equal(oversizedTtsRes.status, 400);
  console.log(`2. Security guardrails (CORS 403, .ts.net 200, WAV >500KB 413, TTS >300 chars 400) -> PASS`);

  // 3. POST /api/asr/evaluate
  const asrFixtures = [
    { file: 'dog_word_only.pcm', expectWord: 'dog', expectLetters: '' },
    { file: 'dog_correct.pcm', expectWord: 'dog', expectLetters: 'D-O-G' },
    { file: 'schedule_missing_mid.pcm', expectWord: 'schedule', expectLetters: 'S-C-H-D-U-L-E' },
    { file: 'subject_subsub.pcm', expectWord: 'subject', expectLetters: 'S-U-B-S-U-B' },
    { file: 'subject_correct.pcm', expectWord: 'subject', expectLetters: 'S-U-B-J-E-C-T' },
  ];

  console.log(`3. POST /api/asr/evaluate:`);
  for (const fx of asrFixtures) {
    const wav = loadWavFixture(fx.file);
    const res = await fetch(`${BASE_URL}/api/asr/evaluate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        Origin: 'http://localhost:3000',
      },
      body: new Uint8Array(wav),
    });
    assert.equal(res.status, 200, `ASR failed on ${fx.file}: HTTP ${res.status}`);
    const providerHeader = res.headers.get('x-speech-provider');
    const data = (await res.json()) as any;
    assert.ok(providerHeader && data.providerUsed === providerHeader);
    assert.equal(data.heardWord, fx.expectWord, `${fx.file} heardWord mismatch: ${JSON.stringify(data)}`);
    assert.equal(data.heardLetters, fx.expectLetters, `${fx.file} heardLetters mismatch: ${JSON.stringify(data)}`);
    console.log(
      `   [PASS] ${fx.file.padEnd(25)} -> word="${data.heardWord}" letters="${data.heardLetters}" provider=${data.providerUsed} (${data.latencyMs}ms)`
    );
  }

  // 4. POST /api/asr/pronunciation
  console.log(`4. POST /api/asr/pronunciation:`);
  const pronWav = loadWavFixture('dog_word_only.pcm');
  const pronRes = await fetch(`${BASE_URL}/api/asr/pronunciation?word=dog`, {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/wav',
      Origin: 'http://localhost:3000',
    },
    body: new Uint8Array(pronWav),
  });
  assert.equal(pronRes.status, 200, `Pronunciation failed: HTTP ${pronRes.status}`);
  const pronData = (await pronRes.json()) as any;
  assert.equal(pronData.word, 'dog');
  assert.ok(pronData.overallScore >= 0 && pronData.overallScore <= 100);
  assert.ok(Array.isArray(pronData.phonemes) && pronData.phonemes.length > 0);
  console.log(
    `   [PASS] word="${pronData.word}" overall=${pronData.overallScore} accuracy=${pronData.accuracyScore} syllables=${JSON.stringify(pronData.syllables)} phonemes=${JSON.stringify(pronData.phonemes)} (${pronData.latencyMs}ms)`
  );

  // 5. POST /api/tts (Mixed zh-Hant + English SSML + Cache MISS -> HIT)
  console.log(`5. POST /api/tts:`);
  const ttsPayload = {
    text: '最後提示：前兩個字母是 S-C，最後一個字母是 E，加油把 schedule 拼出來！',
    lang: 'zh-Hant',
    teacherStyle: 'enthusiastic',
  };

  const ttsRes1 = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify(ttsPayload),
  });
  assert.equal(ttsRes1.status, 200, `TTS #1 failed: HTTP ${ttsRes1.status}`);
  assert.equal(ttsRes1.headers.get('content-type'), 'audio/mpeg');
  assert.equal(ttsRes1.headers.get('x-tts-cache'), 'MISS');
  assert.ok((ttsRes1.headers.get('cache-control') || '').includes('max-age=86400'));
  const mp3Buf1 = Buffer.from(await ttsRes1.arrayBuffer());
  assert.ok(mp3Buf1.byteLength > 2000, `MP3 too small: ${mp3Buf1.byteLength}`);
  // Check MP3 header (ID3 or MPEG frame sync 0xFF 0xE0+)
  const isMp3 =
    mp3Buf1.toString('ascii', 0, 3) === 'ID3' ||
    (mp3Buf1[0] === 0xff && (mp3Buf1[1] & 0xe0) === 0xe0);
  assert.equal(isMp3, true, 'Response buffer does not have valid MP3 magic bytes');
  console.log(
    `   [PASS] TTS #1 (MISS) -> ${mp3Buf1.byteLength} bytes MP3, voice=${ttsRes1.headers.get('x-speech-provider')}`
  );

  const tHit0 = performance.now();
  const ttsRes2 = await fetch(`${BASE_URL}/api/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify(ttsPayload),
  });
  const hitMs = Math.round(performance.now() - tHit0);
  assert.equal(ttsRes2.status, 200);
  assert.equal(ttsRes2.headers.get('x-tts-cache'), 'HIT');
  const mp3Buf2 = Buffer.from(await ttsRes2.arrayBuffer());
  assert.equal(mp3Buf2.byteLength, mp3Buf1.byteLength);
  console.log(`   [PASS] TTS #2 (HIT)  -> ${mp3Buf2.byteLength} bytes MP3 in ${hitMs}ms`);

  console.log('\nALL GCP-SPEECH-GATEWAY ENDPOINT VERIFICATIONS PASSED!');
}

main().catch((err) => {
  console.error('\nEndpoint verification FAILED:', err);
  process.exit(1);
});
