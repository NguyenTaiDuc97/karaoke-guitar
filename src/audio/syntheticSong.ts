/**
 * Tạo đoạn nhạc thử bằng code (biết trước nhịp, phách và hợp âm)
 * để đo độ chính xác tự động và cho phép người dùng test ngay trên web mà không cần file nhạc.
 */

import { parseChordSymbol } from "./voicings";

export const SYNTH_44_BPM = 84;
export const SYNTH_44_CHORDS = ["C", "G", "Am", "Em", "F", "C", "Dm", "G"];
export const SYNTH_44_KEY = "C";

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function addPluckedTone(
  buf: Float32Array,
  sr: number,
  startSec: number,
  durSec: number,
  freqHz: number,
  amp: number,
): void {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const len = Math.floor(durSec * sr);
  const end = Math.min(buf.length, s0 + len);
  for (let i = s0; i < end; i++) {
    const t = (i - s0) / sr;
    const env = Math.min(1, t / 0.008) * Math.exp(-t * 2.4);
    // Tạo âm sắc giàu họa âm gần với đàn/piano thật
    const wave =
      Math.sin(2 * Math.PI * freqHz * t) +
      0.42 * Math.sin(4 * Math.PI * freqHz * t) +
      0.18 * Math.sin(6 * Math.PI * freqHz * t);
    buf[i] += amp * env * wave;
  }
}

function addKick(buf: Float32Array, sr: number, startSec: number, amp: number): void {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const len = Math.floor(0.16 * sr);
  const end = Math.min(buf.length, s0 + len);
  for (let i = s0; i < end; i++) {
    const t = (i - s0) / sr;
    const f = 52 + 95 * Math.exp(-t * 28);
    const env = Math.exp(-t * 18);
    buf[i] += amp * env * Math.sin(2 * Math.PI * f * t);
  }
}

function addSnare(buf: Float32Array, sr: number, startSec: number, amp: number): void {
  const s0 = Math.max(0, Math.floor(startSec * sr));
  const len = Math.floor(0.11 * sr);
  const end = Math.min(buf.length, s0 + len);
  let seed = 1337;
  for (let i = s0; i < end; i++) {
    const t = (i - s0) / sr;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff) * 2 - 1;
    const env = Math.exp(-t * 32);
    buf[i] += amp * env * (0.7 * noise + 0.3 * Math.sin(2 * Math.PI * 190 * t));
  }
}

export function generateSyntheticBallad44(sampleRate = 44100): {
  accompaniment: Float32Array;
  vocals: Float32Array;
  mix: Float32Array;
  bpm: number;
  chords: string[];
  beatTimes: number[];
} {
  const bpm = SYNTH_44_BPM;
  const beatSec = 60 / bpm;
  const totalBeats = SYNTH_44_CHORDS.length * 4;
  const totalSamples = Math.ceil((totalBeats * beatSec + 1.0) * sampleRate);

  const acc = new Float32Array(totalSamples);
  const voc = new Float32Array(totalSamples);
  const beatTimes: number[] = [];

  const melody = [
    76, 76, 77, 79, 79, 77, 76, 74,
    72, 72, 74, 76, 76, 74, 71, 71,
    72, 74, 76, 77, 76, 74, 72, 67,
    69, 71, 72, 74, 74, 72, 71, 67,
  ];

  for (let bar = 0; bar < SYNTH_44_CHORDS.length; bar++) {
    const parsed = parseChordSymbol(SYNTH_44_CHORDS[bar])!;
    const rootMidi = 48 + parsed.rootPc;
    const bassMidi = 36 + parsed.rootPc;
    const third = parsed.quality === "m" ? 3 : 4;
    const triad = [rootMidi, rootMidi + third, rootMidi + 7];

    for (let b = 0; b < 4; b++) {
      const idx = bar * 4 + b;
      const t = idx * beatSec;
      beatTimes.push(t);

      if (b === 0) {
        addKick(acc, sampleRate, t, 0.42);
        addPluckedTone(acc, sampleRate, t, beatSec * 2.1, midiToHz(bassMidi), 0.30);
        for (const n of triad) addPluckedTone(acc, sampleRate, t, beatSec * 2.0, midiToHz(n), 0.16);
      } else if (b === 2) {
        addKick(acc, sampleRate, t, 0.28);
        addPluckedTone(acc, sampleRate, t, beatSec * 1.9, midiToHz(bassMidi), 0.22);
        for (const n of triad) addPluckedTone(acc, sampleRate, t, beatSec * 1.9, midiToHz(n), 0.13);
      } else {
        addSnare(acc, sampleRate, t, 0.16);
      }

      // Giai điệu giả lập giọng hát (vibrato nhẹ)
      const mNote = melody[idx % melody.length];
      addPluckedTone(voc, sampleRate, t, beatSec * 0.85, midiToHz(mNote), 0.20);
    }
  }

  const mix = new Float32Array(totalSamples);
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    mix[i] = 0.72 * acc[i] + 0.45 * voc[i];
    const a = Math.abs(mix[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.9) {
    const scale = 0.9 / peak;
    for (let i = 0; i < totalSamples; i++) mix[i] *= scale;
  }

  return { accompaniment: acc, vocals: voc, mix, bpm, chords: [...SYNTH_44_CHORDS], beatTimes };
}

export function generateSyntheticWaltz34(sampleRate = 22050): Float32Array {
  const bpm = 96;
  const beatSec = 60 / bpm;
  const chords = ["C", "G", "Am", "F", "C", "G", "F", "C"];
  const totalSamples = Math.ceil((chords.length * 3 * beatSec + 0.8) * sampleRate);
  const buf = new Float32Array(totalSamples);

  for (let bar = 0; bar < chords.length; bar++) {
    const parsed = parseChordSymbol(chords[bar])!;
    const bassMidi = 36 + parsed.rootPc;
    const rootMidi = 48 + parsed.rootPc;
    const third = parsed.quality === "m" ? 3 : 4;
    const triad = [rootMidi, rootMidi + third, rootMidi + 7];

    const t0 = bar * 3 * beatSec;
    addKick(buf, sampleRate, t0, 0.48);
    addPluckedTone(buf, sampleRate, t0, beatSec * 1.1, midiToHz(bassMidi), 0.34);

    for (const b of [1, 2]) {
      const tb = (bar * 3 + b) * beatSec;
      addSnare(buf, sampleRate, tb, 0.14);
      for (const n of triad) addPluckedTone(buf, sampleRate, tb, beatSec * 0.8, midiToHz(n), 0.15);
    }
  }
  return buf;
}
