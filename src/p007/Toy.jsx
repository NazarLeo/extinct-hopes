import { useCallback, useEffect, useRef, useState } from 'react';
import { boot, openFinal, openRound, openWithKey, ready, urlOf } from '../lib/p007';
import './toy.css';

// Everything shown here is opened step by step from the sealed files in /t/
// (see src/lib/p007.js). Only the keys of finished steps are kept in
// localStorage; opened content lives in memory.

const STORE = 'eh-007';
const PADS = ['red', 'yellow', 'green', 'blue'];
const FREQ = [261.63, 329.63, 392.0, 523.25];

const STATUS = {
  load: '…',
  idle: 'press any button',
  show: 'listen',
  input: 'your turn',
  wrong: 'no.',
  open: '…',
  end: '',
  done: '',
  err: 'signal lost. reload the page.',
  insecure: 'this page needs a secure (https) connection.',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (v) => parseInt(v, 16));

function loadStore() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE));
    if (v && Array.isArray(v.k)) return v;
  } catch {
    // no storage, or not ours: start clean
  }
  return { k: [], d: 0 };
}
function saveStore(keys, done) {
  try {
    localStorage.setItem(STORE, JSON.stringify({ k: keys.map(hex), d: done ? 1 : 0 }));
  } catch {
    // private mode: progress simply does not survive a reload
  }
}

async function fetchBin(n) {
  const res = await fetch(urlOf(n));
  if (!res.ok) throw new Error('missing');
  return res.arrayBuffer();
}

// A strip must reach the canvas untouched: no colour conversion, no scaling.
async function decodeStrip(png) {
  const blob = new Blob([png], { type: 'image/png' });
  try {
    return await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  } catch {
    return createImageBitmap(blob);
  }
}

export default function Toy() {
  const canvas = useRef(null);
  const video = useRef(null);
  const toy = useRef(null);
  const audio = useRef(null);
  const run = useRef(0); // bumped on reset / unmount: stale async work stops
  const g = useRef({ phase: 'load', seq: [], keys: [], input: [], total: 7, iter: 0 });

  const [epoch, setEpoch] = useState(0);
  const [phase, setPhase] = useState('load');
  const [ratio, setRatio] = useState(0.75);
  const [lines, setLines] = useState([]);
  const [last, setLast] = useState('');
  const [lit, setLit] = useState(-1);
  const [fresh, setFresh] = useState(null);
  const [still, setStill] = useState('');
  const [clip, setClip] = useState('');
  const [note, setNote] = useState('');

  const go = (p) => {
    g.current.phase = p;
    setPhase(p);
  };

  // ---- sound: Web Audio only, created on the first press ----
  const tone = (freq, ms, low) => {
    const ctx = audio.current;
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = low ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    if (low) osc.frequency.exponentialRampToValueAtTime(freq * 0.86, t + ms / 1000);
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(low ? 0.09 : 0.17, t + 0.015);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    osc.connect(amp).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + ms / 1000 + 0.03);
  };
  const wake = () => {
    if (!audio.current) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audio.current = new Ctx();
    }
    if (audio.current?.state === 'suspended') audio.current.resume();
  };

  const paint = async (r, announce) => {
    const bmp = await decodeStrip(r.png);
    const cv = canvas.current;
    if (!cv) return;
    cv.getContext('2d').drawImage(bmp, 0, r.y);
    bmp.close?.();
    if (announce) setFresh({ top: (r.y / cv.height) * 100, height: (r.h / cv.height) * 100, id: r.y });
  };

  // On a small screen the toy or the picture can be off screen: before the toy
  // plays, rest it on the bottom edge, which shows as much above it as fits.
  // (Smooth or instant is decided in CSS, which honours reduced motion.)
  const bringToy = () => {
    const el = toy.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    if (el.getBoundingClientRect().bottom > window.innerHeight || cv.getBoundingClientRect().top < 0) {
      el.scrollIntoView({ block: 'end' });
    }
  };

  // ---- the toy plays the sequence ----
  const show = async () => {
    const G = g.current;
    const tok = run.current;
    go('show');
    bringToy();
    await sleep(700);
    for (const c of G.seq) {
      if (tok !== run.current) return;
      setLit(c);
      tone(FREQ[c], 400);
      await sleep(420);
      setLit(-1);
      await sleep(170);
    }
    if (tok !== run.current) return;
    G.input = [];
    go('input');
  };

  // ---- wrong: what the player pressed, backwards, faster and lower ----
  const wrong = async () => {
    const G = g.current;
    const tok = run.current;
    go('wrong');
    await sleep(560);
    for (const c of [...G.input].reverse()) {
      if (tok !== run.current) return;
      setLit(c);
      tone(FREQ[c] * 0.5, 150, true);
      await sleep(160);
      setLit(-1);
      await sleep(60);
    }
    await sleep(520);
    if (tok === run.current) show();
  };

  const finale = async (seen) => {
    const G = g.current;
    const tok = run.current;
    go('end');
    try {
      const end = await openFinal(await fetchBin(-1), G.keys[G.total - 1]);
      if (tok !== run.current) return;
      // A plain <img> of the finished picture: it can be saved on any device.
      canvas.current?.toBlob((b) => {
        if (b && tok === run.current) setStill(URL.createObjectURL(b));
      }, 'image/png');
      if (!seen) {
        await sleep(1800);
        if (tok !== run.current) return;
        if (end.video.length) {
          const url = URL.createObjectURL(new Blob([end.video], { type: end.mime }));
          await new Promise((res) => {
            G.clipDone = res;
            setClip(url);
          });
          setClip('');
          URL.revokeObjectURL(url);
        } else if (end.note) {
          setNote(end.note);
          await sleep(2600);
          setNote('');
        }
        if (tok !== run.current) return;
        saveStore(G.keys, true);
      }
      setLast(end.line);
      go('done');
    } catch {
      if (tok === run.current) go('err');
    }
  };

  const win = async () => {
    const G = g.current;
    const tok = run.current;
    go('open');
    const n = G.keys.length + 1;
    try {
      const r = await openRound(await fetchBin(n), G.seq, G.keys[n - 2], G.iter, n);
      if (tok !== run.current) return;
      await sleep(300);
      await paint(r, true);
      if (tok !== run.current) return;
      G.keys.push(r.key);
      G.seq = r.next;
      saveStore(G.keys, false);
      setLines((l) => [...l, r.line]);
      tone(FREQ[3] * 2, 500);
      if (n === G.total) return finale(false);
      await sleep(1500);
      if (tok === run.current) show();
    } catch {
      if (tok === run.current) go('err');
    }
  };

  const press = (c) => {
    const G = g.current;
    if (G.phase === 'idle') {
      // The first press only wakes the toy (and unlocks sound).
      wake();
      show();
      return;
    }
    if (G.phase !== 'input') return;
    wake();
    setLit(c);
    tone(FREQ[c], 260);
    const tok = run.current;
    const at = (G.flash = (G.flash || 0) + 1);
    // Playback never starts sooner than 500 ms after a press, so this cannot
    // cut one of the toy's own lights short.
    setTimeout(() => tok === run.current && G.flash === at && setLit(-1), 240);
    G.input.push(c);
    if (c !== G.seq[G.input.length - 1]) return wrong();
    if (G.input.length === G.seq.length) return win();
  };
  const pressRef = useRef(press);
  pressRef.current = press;

  // ---- start, and restore finished steps from their stored keys ----
  useEffect(() => {
    const tok = ++run.current;
    const G = g.current;
    (async () => {
      try {
        if (!ready) return go('insecure');
        const start = await boot(await fetchBin(0));
        if (tok !== run.current) return;
        const cv = canvas.current;
        cv.width = start.w;
        cv.height = start.h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, start.w, start.h);
        setRatio(start.w / start.h);

        const stored = loadStore();
        const keys = [];
        const shown = [];
        let seq = start.seq;
        for (let i = 0; i < stored.k.length && i < start.rounds; i++) {
          try {
            const key = unhex(stored.k[i]);
            const r = await openWithKey(await fetchBin(i + 1), key, i + 1);
            if (tok !== run.current) return;
            await paint(r, false);
            keys.push(key);
            shown.push(r.line);
            seq = r.next;
          } catch {
            break; // keys from an older build: keep what still opens
          }
        }
        if (tok !== run.current) return;
        const intact = keys.length === stored.k.length;
        if (!intact) saveStore(keys, false);
        Object.assign(G, { keys, seq, input: [], total: start.rounds, iter: start.iter });
        setLines(shown);
        if (keys.length === start.rounds) finale(intact && Boolean(stored.d));
        else go('idle');
      } catch {
        if (tok === run.current) go('err');
      }
    })();
    return () => {
      run.current++;
      g.current.clipDone?.();
    };
  }, [epoch]);

  // ---- keyboard: 1-4 ----
  useEffect(() => {
    const onKey = (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const i = ['1', '2', '3', '4'].indexOf(e.key);
      if (i >= 0) pressRef.current(i);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      audio.current?.close?.();
      audio.current = null;
    };
  }, []);

  // ---- the clip: once, no controls; sound if the browser allows it ----
  useEffect(() => {
    const v = video.current;
    if (!clip || !v) return;
    v.play().catch(() => {
      v.muted = true;
      v.play().catch(() => g.current.clipDone?.());
    });
  }, [clip]);

  useEffect(() => () => still && URL.revokeObjectURL(still), [still]);

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(STORE);
    } catch {
      // nothing stored
    }
    run.current++;
    g.current.clipDone?.();
    setLines([]);
    setLast('');
    setStill('');
    setClip('');
    setNote('');
    setFresh(null);
    setLit(-1);
    go('load');
    setEpoch((e) => e + 1);
  }, []);

  const total = g.current.total;
  const playable = phase === 'idle' || phase === 'input';

  return (
    <section className="z7-game" data-phase={phase}>
      <div className="z7-frame" style={{ '--ar': ratio }}>
        <canvas ref={canvas} />
        {still && <img src={still} alt="" draggable="false" />}
        {fresh && (
          <i
            key={fresh.id}
            className="z7-fresh"
            style={{ top: `${fresh.top}%`, height: `${fresh.height}%` }}
          />
        )}
        {clip && (
          <video
            ref={video}
            src={clip}
            playsInline
            disablePictureInPicture
            onEnded={() => g.current.clipDone?.()}
            onError={() => g.current.clipDone?.()}
          />
        )}
        {note && <p className="z7-note">{note}</p>}
      </div>

      <ol className="z7-log" aria-live="polite">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
        {last && <li className="z7-last">{last}</li>}
      </ol>

      <div className="z7-pips" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <i key={i} className={i < lines.length ? 'on' : undefined} />
        ))}
      </div>

      <p className={phase === 'wrong' ? 'z7-status red' : 'z7-status'} role="status">
        {STATUS[phase] || ' '}
      </p>

      <div className={playable ? 'z7-toy z7-live' : 'z7-toy'} ref={toy}>
        <div className="z7-grille" aria-hidden="true" />
        <div className="z7-pads">
          {PADS.map((name, i) => (
            <button
              key={name}
              type="button"
              className={`z7-pad z7-${name}${lit === i ? ' lit' : ''}`}
              aria-label={`${name} (${i + 1})`}
              onPointerDown={(e) => {
                if (e.button) return;
                e.preventDefault();
                press(i);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                  e.preventDefault();
                  press(i);
                }
              }}
            >
              <span>{i + 1}</span>
            </button>
          ))}
        </div>
        <div className="z7-plate" aria-hidden="true">
          <i className={phase === 'show' || phase === 'wrong' ? 'on' : undefined} />
        </div>
      </div>

      {(lines.length > 0 || phase === 'err') && (
        <button type="button" className="z7-reset" onClick={reset}>
          start over
        </button>
      )}
    </section>
  );
}
