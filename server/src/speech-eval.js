// Runs the staff-reviewed speech test set through the same audio checks and Sarvam client as the
// app, and writes a results CSV for review. Costs Sarvam credits; no database is used.
//
//   npm run speech-eval -w server -- <folder> [--keyterms <file>] [--compare] [--dry-run]
//
// <folder>/samples.csv has columns: file, language (ta-IN | en-IN | unknown | mixed), expected, notes.
// See speech-samples/README.md. Recordings must have the speakers' consent and no patient details.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { ConfigError, loadConfig, loadEnvFile } from '@vts/shared/config';
import { toCsv } from './csv.js';
import { HttpError } from './http.js';
import { inspectAudio } from './speech/audio.js';
import { errorRates } from './speech/metrics.js';
import { createSarvamClient } from './speech/sarvam.js';
import { cleanKeyterms } from './speech/service.js';

const CHOICES = {
  'ta-IN': { languageCode: 'ta-IN', mode: 'transcribe' },
  'en-IN': { languageCode: 'en-IN', mode: 'transcribe' },
  unknown: { languageCode: 'unknown', mode: 'transcribe' },
  mixed: { languageCode: 'ta-IN', mode: 'codemix' },
};

function parseArgs(argv) {
  const args = { folder: null, keyterms: null, compare: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--keyterms') args.keyterms = argv[++i];
    else if (argv[i] === '--compare') args.compare = true;
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else args.folder = argv[i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.folder) {
    console.error(
      'Usage: npm run speech-eval -w server -- <folder> [--keyterms <file>] [--compare] [--dry-run]',
    );
    process.exit(2);
  }
  loadEnvFile();
  const config = loadConfig(process.env);
  if (!config.sarvam.apiKey && !args.dryRun) {
    console.error('SARVAM_API_KEY is not set (use --dry-run to check the recordings only)');
    process.exit(1);
  }

  const samples = parse(readFileSync(path.join(args.folder, 'samples.csv')), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    trim: true,
  });
  const keyterms = args.keyterms
    ? cleanKeyterms(readFileSync(args.keyterms, 'utf8').split(/\r?\n/))
    : [];
  // --compare runs every sample without and then with the keyterms.
  const variants = args.compare ? [[], keyterms] : [keyterms];
  const client = createSarvamClient(config.sarvam);

  const rows = [
    [
      'file',
      'language',
      'mode',
      'keyterms',
      'seconds',
      'detected',
      'probability',
      'latency_ms',
      'cer',
      'wer',
      'transcript',
      'expected',
      'notes',
      'error',
    ],
  ];
  let totalSeconds = 0;
  for (const sample of samples) {
    const choice = CHOICES[sample.language] ?? CHOICES.unknown;
    let audio;
    let buffer;
    try {
      buffer = readFileSync(path.join(args.folder, sample.file));
      audio = await inspectAudio(buffer);
      totalSeconds += audio.durationSeconds;
    } catch (err) {
      const problem = err instanceof HttpError ? err.code : 'file missing or unreadable';
      rows.push([
        sample.file,
        sample.language,
        choice.mode,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        sample.expected,
        sample.notes,
        problem,
      ]);
      console.log(`${sample.file}: ${problem}`);
      continue;
    }
    for (const terms of variants) {
      const base = [
        sample.file,
        sample.language,
        choice.mode,
        terms.length,
        audio.durationSeconds.toFixed(1),
      ];
      if (args.dryRun) {
        rows.push([...base, '', '', '', '', '', '', sample.expected, sample.notes, 'dry run']);
        continue;
      }
      const started = Date.now();
      try {
        const result = await client.transcribe({
          audio: buffer,
          ...audio,
          ...choice,
          keyterms: terms,
        });
        const { cer, wer } = errorRates(sample.expected, result.transcript);
        rows.push([
          ...base,
          result.languageCode ?? '',
          result.languageProbability ?? '',
          Date.now() - started,
          cer ?? '',
          wer ?? '',
          result.transcript,
          sample.expected,
          sample.notes,
          '',
        ]);
        console.log(
          `${sample.file} (${terms.length} keyterms): CER ${cer ?? '—'}, WER ${wer ?? '—'}`,
        );
      } catch (err) {
        rows.push([
          ...base,
          '',
          '',
          Date.now() - started,
          '',
          '',
          '',
          sample.expected,
          sample.notes,
          `${err.kind ?? 'ERROR'} ${err.status ?? ''} ${err.code ?? ''}`.trim(),
        ]);
        console.log(`${sample.file}: ${err.kind ?? err.message}`);
      }
    }
  }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  const output = path.join(args.folder, `results-${stamp}.csv`);
  writeFileSync(output, toCsv(rows));
  const minutes = (totalSeconds * variants.length) / 60;
  console.log(
    `\n${samples.length} sample(s), ${minutes.toFixed(1)} min of audio${args.dryRun ? ' (not sent)' : ''}. Results: ${output}`,
  );
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
});
