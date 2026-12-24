// Sandbox entrypoint for predicted-stocks-week-01 (program/v1, Node 22, standard library only).
// Copies PREDICTED.json from the repository root (/bot) to /output/PREDICTED.json.
// Live trading runs on your own infrastructure using starter/node/bot.mjs or starter/python/main.py;
// this sandbox runs with no network and env_secrets: false.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ENTRY_NAME = 'Haipi Steady Momentum';
const RECEIPT_FILE = 'PREDICTED.json';
console.log(ENTRY_NAME + ': publishing the predicted.gg binding receipt');
mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(join(BOT_DIR, RECEIPT_FILE), join(OUTPUT_DIR, RECEIPT_FILE));
  console.log(ENTRY_NAME + ': receipt copied, live bot runs from node/bot.mjs');
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
