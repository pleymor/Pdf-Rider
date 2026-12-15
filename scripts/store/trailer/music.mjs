#!/usr/bin/env node
// The trailer's music, written by this script: an original, light pop loop
// (112 BPM, F major, I–V–vi–IV) synthesized sample by sample, with no sample
// or third-party recording. Dedicated to the public domain (CC0 1.0, see
// LICENSE-music.md next to this file), so it can be used anywhere.
//
//   node scripts/store/trailer/music.mjs <out.wav> [seconds=46]
//
// 48 kHz, stereo, 16-bit WAV. The level is set later by encode.mjs (−16 LUFS).
// The same input always gives the same file (the noise is seeded).
import { writeFileSync } from "node:fs";

const [out, secArg] = process.argv.slice(2);
if (!out) { console.error("usage: music.mjs <out.wav> [seconds]"); process.exit(2); }
const SR = 48000;
const LEN = Number(secArg || 46);
const N = Math.round(SR * LEN);
const L = new Float32Array(N), R = new Float32Array(N);

const BPM = 112, BEAT = 60 / BPM, BAR = 4 * BEAT;
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** Adds a mono signal at time t (seconds) with a pan (−1 left … 1 right). */
function add(t, buf, gain, pan = 0) {
  const s0 = Math.round(t * SR);
  const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
  for (let i = 0; i < buf.length; i++) { const j = s0 + i; if (j < 0 || j >= N) continue; L[j] += buf[i] * gl; R[j] += buf[i] * gr; }
}
/** One-pole low-pass, in place. */
function lowpass(buf, cutoff) {
  const a = 1 - Math.exp(-2 * Math.PI * cutoff / SR);
  let y = 0;
  for (let i = 0; i < buf.length; i++) { y += a * (buf[i] - y); buf[i] = y; }
  return buf;
}

// Instruments
function kick() {
  const n = Math.round(0.35 * SR), b = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / SR; const f = 48 + 110 * Math.exp(-t * 30); ph += 2 * Math.PI * f / SR; b[i] = Math.sin(ph) * Math.exp(-t * 9); }
  return b;
}
function clap() {
  const n = Math.round(0.25 * SR), b = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; const env = Math.exp(-t * 22) + 0.5 * Math.exp(-((t - 0.012) ** 2) * 4e5); b[i] = rnd() * env; }
  // remove lows: noise minus its low-pass
  const lp = lowpass(Float32Array.from(b), 900);
  for (let i = 0; i < n; i++) b[i] -= lp[i];
  return b;
}
function hat(open = false) {
  const n = Math.round((open ? 0.18 : 0.05) * SR), b = new Float32Array(n);
  for (let i = 0; i < n; i++) b[i] = rnd() * Math.exp(-(i / SR) * (open ? 18 : 70));
  const lp = lowpass(Float32Array.from(b), 6000);
  for (let i = 0; i < n; i++) b[i] -= lp[i];
  return b;
}
function pluck(midi, dur = 0.32) {
  const n = Math.round(dur * SR), b = new Float32Array(n), f = hz(midi);
  for (let i = 0; i < n; i++) {
    const t = i / SR, p = (f * t) % 1;
    const tri = 1 - 4 * Math.abs(p - 0.5);
    const sq = p < 0.5 ? 1 : -1;
    b[i] = (0.75 * tri + 0.25 * sq) * Math.exp(-t * 11) * Math.min(1, t * 400);
  }
  return lowpass(b, 3200);
}
function bass(midi, dur) {
  const n = Math.round(dur * SR), b = new Float32Array(n), f = hz(midi);
  for (let i = 0; i < n; i++) {
    const t = i / SR, p = (f * t) % 1;
    const env = Math.min(1, t * 200) * Math.min(1, (dur - t) * 40) * (0.65 + 0.35 * Math.exp(-t * 6));
    b[i] = (Math.sin(2 * Math.PI * p) + 0.35 * (2 * p - 1)) * env;
  }
  return lowpass(b, 700);
}
function pad(midis, dur) {
  const n = Math.round(dur * SR), b = new Float32Array(n);
  for (const m of midis) for (const d of [-0.07, 0.07]) {
    const f = hz(m) * 2 ** (d / 12);
    for (let i = 0; i < n; i++) { const p = (f * i / SR) % 1; b[i] += (2 * p - 1) / midis.length; }
  }
  for (let i = 0; i < n; i++) { const t = i / SR; b[i] *= Math.min(1, t / 0.4) * Math.min(1, (dur - t) / 0.5); }
  return lowpass(lowpass(b, 1400), 1400);
}

// Song: F – C – Dm – Bb, one chord per bar
const CHORDS = [[53, 57, 60], [48, 52, 55], [50, 53, 57], [46, 50, 53]];
const ROOTS = [41, 36, 38, 34];
const bars = Math.ceil(LEN / BAR);
const K = kick(), C = clap(), H = hat(), HO = hat(true);
const ENDBAR = bars - 2; // the last two bars: one held chord, then silence
for (let bar = 0; bar < bars; bar++) {
  const t0 = bar * BAR, ci = bar % 4, ch = CHORDS[ci];
  if (bar >= ENDBAR) {
    if (bar === ENDBAR) {
      add(t0, pad(CHORDS[0].map((m) => m + 12), BAR * 1.6), 0.16);
      add(t0, bass(ROOTS[0], BAR * 1.2), 0.32);
      add(t0, K, 0.75);
      for (const [k, m] of [CHORDS[0][0] + 24, CHORDS[0][1] + 24, CHORDS[0][2] + 24, 77].entries()) add(t0 + k * BEAT / 2, pluck(m, 0.9), 0.22, k % 2 ? 0.3 : -0.3);
    }
    continue;
  }
  const full = bar >= 2;           // drums and bass from bar 3
  const lift = bar >= 10 && bar < 14; // a busier middle part
  add(t0, pad(ch.map((m) => m + 12), BAR), bar < 2 ? 0.2 : 0.13);
  for (let b8 = 0; b8 < 8; b8++) {
    const t = t0 + b8 * BEAT / 2;
    // the arpeggio: up the chord, two octaves, with a passing note
    const seq = [0, 1, 2, 1, 0, 2, 1, 2];
    const m = ch[seq[b8]] + 24 + (b8 === 7 && lift ? 2 : 0);
    add(t, pluck(m), bar < 2 ? 0.17 : 0.2, b8 % 2 ? 0.35 : -0.35);
    if (lift && b8 % 2 === 1) add(t + BEAT / 4, pluck(ch[2] + 36, 0.18), 0.07, 0.6);
    if (full) {
      add(t, b8 === 7 && bar % 4 === 3 ? HO : H, b8 % 2 ? 0.09 : 0.06, 0.25);
      if (b8 % 4 === 0) add(t, K, 0.85);
      if (b8 % 4 === 2) add(t, C, 0.32, -0.1);
      if (b8 === 7 && bar % 2 === 1) add(t + BEAT / 4, K, 0.45);
      // bass: root on the beat, octave on the off-beat
      add(t, bass(ROOTS[ci] + (b8 % 2 ? 12 : 0), BEAT / 2 * 0.9), 0.3);
    }
  }
}

// A soft fade out over the last 2.5 s, then normalize the peak to −1 dBFS
for (let i = 0; i < N; i++) { const left = (N - i) / SR; if (left < 2.5) { const g = left / 2.5; L[i] *= g; R[i] *= g; } }
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 10 ** (-1 / 20) / (peak || 1);
const pcm = Buffer.alloc(44 + N * 4);
pcm.write("RIFF", 0); pcm.writeUInt32LE(36 + N * 4, 4); pcm.write("WAVE", 8);
pcm.write("fmt ", 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22);
pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 4, 28); pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34);
pcm.write("data", 36); pcm.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * g)) * 32767), 44 + i * 4);
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * g)) * 32767), 46 + i * 4);
}
writeFileSync(out, pcm);
console.log(`${out}: ${LEN} s, ${BPM} BPM, ${bars} bars`);
