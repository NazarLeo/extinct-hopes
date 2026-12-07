// Reader for the sealed files in /t/ (written by scripts/build-teaser.mjs).
// Web Crypto only. The build script imports this same file to check its own
// output, so the two can never disagree about the format.
//
//   c.bin   start-up data: size of the picture, work factor, first sequence
//   aN.bin  step N: [salt 16][iv 12][AES-256-GCM]
//   b.bin   the ending: [iv 12][AES-256-GCM], sealed with the last step's key
//
// The key of step N comes from PBKDF2 over (sequence N + key N-1), so a step
// opens only for someone who already opened every step before it.

const subtle = globalThis.crypto ? globalThis.crypto.subtle : undefined;

// crypto.subtle exists only on https:// and localhost.
export const ready = Boolean(subtle);

export const MASK = [
  23, 81, 166, 108, 185, 6, 114, 225, 151, 245, 181, 200, 158, 185, 237, 54, 1, 217, 153, 108, 198,
  179, 231, 192, 127, 208, 67, 195, 191, 210, 137, 170,
];

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const text = (b) => new TextDecoder().decode(b);

// n > 0: a step, 0: start-up data, n < 0: the ending.
export const urlOf = (n) => `/t/${n > 0 ? `a${n}` : n < 0 ? 'b' : 'c'}.bin`;

export async function boot(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 1 || b.length < 27) throw new Error('bad start-up data');
  const src = new Uint8Array(16 + MASK.length);
  src.set(b.subarray(10, 26));
  src.set(MASK, 16);
  const m = new Uint8Array(await subtle.digest('SHA-256', src));
  return {
    rounds: b[1],
    iter: ((b[2] << 24) | (b[3] << 16) | (b[4] << 8) | b[5]) >>> 0,
    w: u16(b, 6),
    h: u16(b, 8),
    seq: Array.from(b.subarray(26), (v, i) => (v ^ m[i]) & 3),
  };
}

export async function derive(seq, prev, salt, iter) {
  const pw = new Uint8Array(seq.length + (prev ? prev.length : 0));
  pw.set(seq);
  if (prev) pw.set(prev, seq.length);
  const k = await subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(
    await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, k, 256)
  );
}

async function unseal(key, iv, data, label) {
  const k = await subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: Uint8Array.of(label) }, k, data)
  );
}

// Opens step n with a key that is already known (a finished step, on reload).
export async function openWithKey(buf, key, n) {
  const b = new Uint8Array(buf);
  const p = await unseal(key, b.subarray(16, 28), b.subarray(28), n);
  const nextLen = p[4];
  let o = 5 + nextLen;
  const lineLen = u16(p, o);
  o += 2;
  return {
    key,
    y: u16(p, 0),
    h: u16(p, 2),
    next: Array.from(p.subarray(5, 5 + nextLen)),
    line: text(p.subarray(o, o + lineLen)),
    png: p.subarray(o + lineLen),
  };
}

// Opens step n from the sequence the player has just repeated.
export async function openRound(buf, seq, prev, iter, n) {
  const key = await derive(seq, prev, new Uint8Array(buf).subarray(0, 16), iter);
  return openWithKey(buf, key, n);
}

export async function openFinal(buf, key) {
  const b = new Uint8Array(buf);
  const p = await unseal(key, b.subarray(0, 12), b.subarray(12), 0);
  let o = 0;
  const field = (size) => {
    const len = size === 2 ? u16(p, o) : p[o];
    o += size;
    const out = text(p.subarray(o, o + len));
    o += len;
    return out;
  };
  const line = field(2);
  const note = field(2);
  const mime = field(1);
  return { line, note, mime, video: p.subarray(o) };
}
