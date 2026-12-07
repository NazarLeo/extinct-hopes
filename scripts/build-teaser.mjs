// Seals the content of the hidden page (/007). Runs before `vite build`.
//
// Reads the plain files from teaser-src/ (git-ignored):
//   eye.png      the picture. Cut into strips without any loss.
//   blink.mp4    optional: a clip played once at the end. Leave it out for no clip.
//   teaser.json  { "order": [..7 strip numbers, 1 = top], "hints": [..7], "final": ".." }
// and writes ONLY encrypted files to public/t/ (c.bin, a1.bin … a7.bin, b.bin).
// Nothing plain is ever written to disk: the strips exist in memory only.
//
// A missing file is replaced by a clearly marked placeholder, so the page can
// be built first and the real file dropped in later.
//
// If teaser-src/ does not exist at all (a fresh clone, a Vercel build from
// git) and public/t/ is already there, the committed files are kept as is.
//
// Sequences, salts and IVs come from teaser-src/.seed (created on first run),
// so a rebuild with the same content gives the same files and players keep
// their progress. Delete .seed to get new sequences.
//
// File format and the key chain: src/lib/p007.js. This script reads its own
// output back through that module and fails if the chain does not open or the
// strips do not add up to the source picture, pixel for pixel.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { MASK, boot, openFinal, openRound, urlOf } from '../src/lib/p007.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'teaser-src');
const OUT = path.join(ROOT, 'public', 't');

const ROUNDS = 7;
const LENGTHS = [3, 4, 5, 6, 7, 8, 9];
const ITERATIONS = 320000;

const log = (msg) => console.log(`[007] ${msg}`);
const warn = (msg) => console.warn(`[007] !! ${msg}`);

// ---------------------------------------------------------------------------
// Sources

if (!fs.existsSync(SRC) && fs.existsSync(path.join(OUT, 'c.bin'))) {
  log('teaser-src/ not found: keeping the sealed files already in public/t/');
  process.exit(0);
}

const read = (name) => {
  const file = path.join(SRC, name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
};

const placeholders = [];

// 5x7 letters, just enough to write the marker on the stand-in picture.
const FONT = {
  P: '11110,10001,10001,11110,10000,10000,10000',
  L: '10000,10000,10000,10000,10000,10000,11111',
  A: '01110,10001,10001,11111,10001,10001,10001',
  C: '01111,10000,10000,10000,10000,10000,01111',
  E: '11111,10000,10000,11110,10000,10000,11111',
  H: '10001,10001,10001,11111,10001,10001,10001',
  O: '01110,10001,10001,10001,10001,10001,01110',
  D: '11110,10001,10001,10001,10001,10001,11110',
  R: '11110,10001,10001,11110,10100,10010,10001',
  1: '00100,01100,00100,00100,00100,00100,01110',
  2: '01110,10001,00001,00110,01000,10000,11111',
  3: '11110,00001,00001,01110,00001,00001,11110',
  4: '00010,00110,01010,10010,11111,00010,00010',
  5: '11111,10000,11110,00001,00001,10001,01110',
  6: '01110,10000,11110,10001,10001,10001,01110',
  7: '11111,00001,00010,00100,01000,01000,01000',
};

function placeholderPicture() {
  const w = 600;
  const h = 840;
  const png = new PNG({ width: w, height: h });
  const band = h / ROUNDS;
  const put = (x, y, r, g, b) => {
    const o = (y * w + x) * 4;
    png.data[o] = r;
    png.data[o + 1] = g;
    png.data[o + 2] = b;
  };
  for (let y = 0; y < h; y++) {
    const strip = Math.floor(y / band);
    for (let x = 0; x < w; x++) {
      const stripe = Math.floor((x + y) / 28) % 2;
      const base = 26 + strip * 9 + stripe * 14;
      const noise = (x * 7 + y * 13 + ((x * y) % 5)) % 4; // low bits must survive too
      put(x, y, base + noise + 18, base + noise, base + noise + strip * 4);
      png.data[(y * w + x) * 4 + 3] = 255;
    }
  }
  const write = (str, x0, y0, s, [r, g, b]) => {
    [...str].forEach((ch, i) => {
      const rows = FONT[ch]?.split(',');
      if (!rows) return;
      rows.forEach((row, ry) =>
        [...row].forEach((bit, rx) => {
          if (bit !== '1') return;
          for (let dy = 0; dy < s; dy++)
            for (let dx = 0; dx < s; dx++) put(x0 + (i * 6 + rx) * s + dx, y0 + ry * s + dy, r, g, b);
        })
      );
    });
  };
  for (let i = 0; i < ROUNDS; i++) write(String(i + 1), 18, i * band + 22, 10, [200, 200, 200]);
  write('PLACEHOLDER', 105, 392, 8, [255, 70, 60]);
  return png;
}

function loadPicture() {
  const file = read('eye.png');
  if (!file) {
    placeholders.push('eye.png');
    return placeholderPicture();
  }
  const png = PNG.sync.read(file);
  if (png.depth === 16) {
    warn('eye.png is 16 bits per channel; browsers show 8, so the strips are stored as 8.');
  }
  return png;
}

function loadText() {
  const file = read('teaser.json');
  if (!file) {
    placeholders.push('teaser.json');
    return {
      order: LENGTHS.map((_, i) => i + 1),
      hints: LENGTHS.map((_, i) => `[ PLACEHOLDER: line ${i + 1} ]`),
      final: '[ PLACEHOLDER: last line ]',
    };
  }
  const data = JSON.parse(file.toString('utf8'));
  const sorted = [...(data.order || [])].sort((a, b) => a - b).join();
  if (sorted !== LENGTHS.map((_, i) => i + 1).join()) {
    throw new Error(`teaser.json "order" must list each strip 1-${ROUNDS} exactly once.`);
  }
  if (!Array.isArray(data.hints) || data.hints.length !== ROUNDS || typeof data.final !== 'string') {
    throw new Error(`teaser.json needs ${ROUNDS} "hints" and a "final" line.`);
  }
  return data;
}

const picture = loadPicture();
const content = loadText();
// The clip is optional: without it the ending goes from the full picture
// straight to the last line.
const video = read('blink.mp4') || Buffer.alloc(0);
const note = '';

// ---------------------------------------------------------------------------
// Repeatable randomness

function loadSeed() {
  const file = path.join(SRC, '.seed');
  if (fs.existsSync(file)) return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  const seed = crypto.randomBytes(32);
  if (fs.existsSync(SRC)) fs.writeFileSync(file, `${seed.toString('hex')}\n`);
  return seed;
}
const seed = loadSeed();
const rnd = (label, size) => Buffer.from(crypto.hkdfSync('sha256', seed, Buffer.alloc(0), label, size));
const sha = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts)).digest();

// Four colours, never the same one three times in a row.
function sequence(round, length) {
  const pool = rnd(`seq:${round}`, 256);
  const seq = [];
  for (let i = 0; seq.length < length; i++) {
    const c = pool[i] & 3;
    const n = seq.length;
    if (n >= 2 && seq[n - 1] === c && seq[n - 2] === c) continue;
    seq.push(c);
  }
  return seq;
}
const sequences = LENGTHS.map((length, i) => sequence(i + 1, length));

// ---------------------------------------------------------------------------
// Strips (in memory only)

const { width: W, height: H } = picture;
let opaque = true;
for (let i = 3; i < picture.data.length; i += 4) {
  if (picture.data[i] !== 255) {
    opaque = false;
    break;
  }
}
if (!opaque) warn('eye.png has transparency: a browser canvas may round those pixels.');

const edge = (i) => Math.round((i * H) / ROUNDS);
function strip(index) {
  const y = edge(index);
  const h = edge(index + 1) - y;
  const part = new PNG({ width: W, height: h });
  picture.data.copy(part.data, 0, y * W * 4, (y + h) * W * 4);
  const png = PNG.sync.write(part, {
    colorType: opaque ? 2 : 6,
    inputColorType: 6,
    inputHasAlpha: true,
    deflateLevel: 9,
  });
  return { y, h, png };
}

// ---------------------------------------------------------------------------
// Sealing

const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255]);
const sized = (str) => {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([u16(b.length), b]);
};

function seal(key, plain, label, tag) {
  // The IV depends on the content, so one key never meets the same IV with
  // two different plaintexts across rebuilds.
  const iv = sha(rnd(`iv:${tag}`, 32), sha(plain)).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from([label]));
  const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return { iv, body };
}

const files = {};
let key = Buffer.alloc(0);
for (let n = 1; n <= ROUNDS; n++) {
  const { y, h, png } = strip(content.order[n - 1] - 1);
  const next = sequences[n] || [];
  const plain = Buffer.concat([
    u16(y),
    u16(h),
    Buffer.from([next.length, ...next]),
    sized(content.hints[n - 1]),
    png,
  ]);
  const salt = rnd(`salt:${n}`, 16);
  key = crypto.pbkdf2Sync(Buffer.concat([Buffer.from(sequences[n - 1]), key]), salt, ITERATIONS, 32, 'sha256');
  const { iv, body } = seal(key, plain, n, `a${n}`);
  files[`a${n}.bin`] = Buffer.concat([salt, iv, body]);
}

{
  const mime = Buffer.from('video/mp4');
  const plain = Buffer.concat([sized(content.final), sized(note), Buffer.from([mime.length]), mime, video]);
  const { iv, body } = seal(key, plain, 0, 'b');
  files['b.bin'] = Buffer.concat([iv, body]);
}

{
  // The first sequence, hidden under a mask the page rebuilds at run time.
  const nonce = rnd('nonce', 16);
  const mask = sha(nonce, Buffer.from(MASK));
  const fill = rnd('fill', sequences[0].length);
  const hidden = sequences[0].map((c, i) => ((fill[i] & 0xfc) | c) ^ mask[i]);
  const iter = Buffer.alloc(4);
  iter.writeUInt32BE(ITERATIONS);
  files['c.bin'] = Buffer.concat([Buffer.from([1, ROUNDS]), iter, u16(W), u16(H), nonce, Buffer.from(hidden)]);
}

// ---------------------------------------------------------------------------
// Check: open everything again the way the browser will.

{
  const file = (n) => files[path.basename(urlOf(n))];
  const start = await boot(file(0));
  if (start.w !== W || start.h !== H || start.rounds !== ROUNDS) throw new Error('check: start-up data');
  const out = Buffer.alloc(W * H * 4);
  const seen = [];
  let seq = start.seq;
  let prev;
  for (let n = 1; n <= ROUNDS; n++) {
    const r = await openRound(file(n), seq, prev, start.iter, n);
    if (r.line !== content.hints[n - 1]) throw new Error(`check: line ${n}`);
    const part = PNG.sync.read(Buffer.from(r.png));
    part.data.copy(out, r.y * W * 4);
    seen.push(Math.round((r.y * ROUNDS) / H) + 1);
    seq = r.next;
    prev = r.key;
  }
  if (seen.join() !== content.order.join()) throw new Error('check: strip order');
  if (!out.equals(picture.data)) throw new Error('check: the strips do not add up to the source picture');
  const end = await openFinal(file(-1), prev);
  if (end.line !== content.final || !Buffer.from(end.video).equals(video)) throw new Error('check: ending');
}

// ---------------------------------------------------------------------------
// Write

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
let total = 0;
for (const [name, data] of Object.entries(files)) {
  fs.writeFileSync(path.join(OUT, name), data);
  total += data.length;
}
log(`sealed ${Object.keys(files).length} files into public/t/ (${(total / 1024).toFixed(0)} KB), ${W}x${H}, chain verified`);
if (placeholders.length) {
  warn(`PLACEHOLDER used for: ${placeholders.join(', ')}. Put the real file(s) in teaser-src/ and rebuild.`);
}
