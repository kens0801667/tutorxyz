/**
 * Offline Pre-Synthesis Script for Fixed LiveWordStateMachine Teacher Prompts
 *
 * Synthesizes static, parameter-free teacher feedback phrases across the 7 UI languages
 * into `public/audio/<lang>/<promptKey>.mp3` plus `public/audio/manifest.json`.
 *
 * Usage (from gcp-speech-gateway/):
 *   npx tsx scripts/presynthesize-prompts.ts --dry-run
 *   npx tsx scripts/presynthesize-prompts.ts --langs=zh-Hant,en
 *   npx tsx scripts/presynthesize-prompts.ts --langs=all
 */

import fs from 'node:fs';
import path from 'node:path';
import { synthesizeTts } from '../src/ttsService.js';

type LangBucket = 'zh-Hant' | 'zh-Hans' | 'ko' | 'ja' | 'es' | 'fr' | 'de';

const ALL_LANGS: LangBucket[] = ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'es', 'fr', 'de'];

/**
 * Fixed parameter-free prompts used frequently in LiveWordStateMachine / SpeakingScreen.
 * Pre-synthesizing these cuts TTS latency to 0ms and saves Azure F0 quota.
 */
const FIXED_PROMPTS: Record<LangBucket, Record<string, string>> = {
  'zh-Hant': {
    need_pronunciation: '字母全部拼對了！現在請完整唸出這個英文單字的發音！',
    praise_pass: '太棒了！發音跟拼字都完全正確！',
    try_again_gentle: '沒關係，再試一次看看喔！',
  },
  'zh-Hans': {
    need_pronunciation: '字母全部拼对了！现在请完整念出这个英文单词的发音！',
    praise_pass: '太棒了！发音和拼写都完全正确！',
    try_again_gentle: '没关系，再试一次看看哦！',
  },
  ko: {
    need_pronunciation: '철자를 모두 정확하게 말했어요! 이제 영어 단어를 소리 내어 발음해 볼까요?',
    praise_pass: '완벽해요! 발음과 철자 모두 정확합니다!',
    try_again_gentle: '괜찮아요, 다시 한번 도전해 볼까요?',
  },
  ja: {
    need_pronunciation: 'スペルは完璧です！では、その英単語を声に出して発音してみてください！',
    praise_pass: '完璧です！発音もスペルもバッチリです！',
    try_again_gentle: '大丈夫ですよ、もう一度やってみましょう！',
  },
  es: {
    need_pronunciation: '¡Deletreaste todas las letras perfectamente! Ahora pronuncia la palabra completa en inglés.',
    praise_pass: '¡Perfecto! Pronunciación y deletreo correctos.',
    try_again_gentle: '¡No pasa nada! Inténtalo una vez más.',
  },
  fr: {
    need_pronunciation: "Tu as épelé toutes les lettres parfaitement ! Maintenant, prononce le mot complet en anglais.",
    praise_pass: "Parfait ! La prononciation et l'orthographe sont impeccables !",
    try_again_gentle: 'Ce n’est pas grave, essaie encore une fois !',
  },
  de: {
    need_pronunciation: 'Du hast alle Buchstaben perfekt buchstabiert! Sprich das englische Wort jetzt bitte laut aus.',
    praise_pass: 'Perfekt! Aussprache und Schreibweise sind genau richtig!',
    try_again_gentle: 'Kein Problem, versuch es noch einmal!',
  },
};

function parseArgs() {
  const args = process.argv.slice(2);
  let langs: LangBucket[] = [...ALL_LANGS];
  let dryRun = false;
  let force = false;

  for (const arg of args) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg.startsWith('--langs=')) {
      const val = arg.slice('--langs='.length).trim();
      if (val !== 'all') {
        langs = val
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is LangBucket => (ALL_LANGS as string[]).includes(s));
      }
    }
  }
  return { langs, dryRun, force };
}

async function main() {
  const { langs, dryRun, force } = parseArgs();
  const outputRoot = path.resolve(process.cwd(), '..', 'public', 'audio');
  const manifestPath = path.join(outputRoot, 'manifest.json');

  const manifest: Record<string, Record<string, { file: string; text: string }>> = {};
  if (fs.existsSync(manifestPath)) {
    try {
      Object.assign(manifest, JSON.parse(fs.readFileSync(manifestPath, 'utf-8')));
    } catch {
      // start fresh
    }
  }

  let synthesizedCount = 0;
  let skippedCount = 0;

  for (const lang of langs) {
    const prompts = FIXED_PROMPTS[lang];
    const langDir = path.join(outputRoot, lang);
    if (!dryRun) {
      fs.mkdirSync(langDir, { recursive: true });
    }
    manifest[lang] = manifest[lang] || {};

    for (const [key, text] of Object.entries(prompts)) {
      const fileName = `${key}.mp3`;
      const absFile = path.join(langDir, fileName);
      const webPath = `/audio/${lang}/${fileName}`;

      if (!force && fs.existsSync(absFile)) {
        skippedCount += 1;
        manifest[lang][key] = { file: webPath, text };
        console.log(`  [SKIP] ${webPath} (already exists)`);
        continue;
      }

      if (dryRun) {
        console.log(`  [DRY-RUN] Would synthesize ${webPath} (${text.length} chars)`);
        continue;
      }

      const result = await synthesizeTts({
        text,
        lang,
        teacherStyle: 'enthusiastic',
      });
      fs.writeFileSync(absFile, result.audioBuffer);
      manifest[lang][key] = { file: webPath, text };
      synthesizedCount += 1;
      console.log(`  [OK] ${webPath} (${result.audioBuffer.byteLength} bytes, ${result.latencyMs}ms)`);
    }
  }

  if (!dryRun) {
    fs.mkdirSync(outputRoot, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    console.log(`\nManifest written to ${manifestPath}`);
  }

  console.log(`Done! synthesized=${synthesizedCount}, skipped=${skippedCount}, dryRun=${dryRun}`);
}

main().catch((err) => {
  console.error('Presynthesis failed:', err);
  process.exit(1);
});
