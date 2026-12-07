// MMX-1807: the chat bundle must stay light for sites that never use voice. Fails when gzipped
// dist/chat-embed.js grows more than BUDGET bytes over the recorded baseline. Prints both bundles.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET = 5120; // gzip, the measure the design sets
const RAW_BUDGET = 8192; // raw bytes, replaces CI's old fixed 160 KB cap
const { chatGzipBytes, chatRawBytes } = JSON.parse(readFileSync(new URL('../size-baseline.json', import.meta.url), 'utf8'));
const gz = (file) => gzipSync(readFileSync(new URL(`../dist/${file}`, import.meta.url))).length;

const raw = readFileSync(new URL('../dist/chat-embed.js', import.meta.url)).length;
const rawLimit = chatRawBytes + RAW_BUDGET;
const chat = gz('chat-embed.js');
const voice = gz('chat-embed-voice.js');
const limit = chatGzipBytes + BUDGET;
console.log(`chat-embed.js       ${chat} B gzip (baseline ${chatGzipBytes}, limit ${limit})`);
console.log(`chat-embed-voice.js ${voice} B gzip (loaded only after a call tap)`);
console.log(`chat-embed.js       ${raw} B raw  (baseline ${chatRawBytes}, limit ${rawLimit})`);
if (raw > rawLimit) {
  console.error(`chat-embed.js is ${raw - rawLimit} B raw over the limit.`);
  process.exit(1);
}
if (chat > limit) {
  console.error(`chat-embed.js is ${chat - limit} B over the limit.`);
  process.exit(1);
}
