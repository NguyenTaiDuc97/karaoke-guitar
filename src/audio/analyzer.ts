/**
 * Bộ phân tích nhịp, kiểm tra nhịp 4/4, dò tông và nhận diện hợp âm (Chroma + Viterbi)
 * viết hoàn toàn bằng TypeScript để chạy 100% trong trình duyệt (Web Worker).
 */

import { MeasureChord } from "./balladGenerator";
import { NOTE_NAMES_SHARP } from "./voicings";

export class UnsupportedTimeSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedTimeSignatureError";
  }
}

export interface SongAnalysis {
  tempoBpm: number;
  timeSignature: string;
  key: string;
  durationSec: number;
  beatTimes: number[];
  downbeatOffset: number;
  beatChords: string[];
  measures: MeasureChord[];
  meterConfidence: number;
  tempoAssumed?: boolean; // BPM là giá trị tạm, không phải dò/gõ
  keyAssumed?: boolean;
}

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const DIATONIC_MAJOR: Array<[number, string]> = [
  [0, ""], [2, "m"], [4, "m"], [5, ""], [7, ""], [9, "m"],
];
const DIATONIC_MINOR: Array<[number, string]> = [
  [0, "m"], [3, ""], [5, "m"], [7, "m"], [7, ""], [8, ""], [10, ""],
];

const CHORD_LABELS: string[] = [];
const CHORD_TEMPLATES: Float64Array[] = [];

for (let root = 0; root < 12; root++) {
  const maj = new Float64Array(12);
  maj[root] = 1.0;
  maj[(root + 4) % 12] = 0.85;
  maj[(root + 7) % 12] = 0.78;
  const majNorm = Math.hypot(...maj);
  for (let i = 0; i < 12; i++) maj[i] /= majNorm;
  CHORD_LABELS.push(NOTE_NAMES_SHARP[root]);
  CHORD_TEMPLATES.push(maj);

  const min = new Float64Array(12);
  min[root] = 1.0;
  min[(root + 3) % 12] = 0.85;
  min[(root + 7) % 12] = 0.78;
  const minNorm = Math.hypot(...min);
  for (let i = 0; i < 12; i++) min[i] /= minNorm;
  CHORD_LABELS.push(`${NOTE_NAMES_SHARP[root]}m`);
  CHORD_TEMPLATES.push(min);
}
const NO_CHORD_IDX = CHORD_LABELS.length; // 24
const ALL_CHORD_LABELS = [...CHORD_LABELS, "N"];

/** Resample đơn kênh bằng nội suy tuyến tính gọn nhẹ cho phân tích nhịp/hợp âm (22050 Hz). */
export function resampleMono(input: Float32Array, origSr: number, targetSr: number): Float32Array {
  if (origSr === targetSr) return input;
  const ratio = origSr / targetSr;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(input.length - 1, idx + 1)] ?? 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/** Cooley-Tukey Radix-2 FFT thực tại chỗ. */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

interface SpectralFeatures {
  numFrames: number;
  chroma: Float32Array[]; // [12][numFrames]
  onsetEnv: Float32Array;
  bassEnv: Float32Array;
  rmsEnv: Float32Array;
}

/** Tính STFT (n_fft=4096, hop=512 ở 22050Hz -> độ phân giải tần số 5.38 Hz rất rõ ở dải trầm & trung). */
function extractSpectralFeatures(y: Float32Array, sr: number, fftSize = 4096, hop = 512): SpectralFeatures {
  const halfFft = fftSize >> 1;
  const numFrames = Math.max(1, Math.floor(y.length / hop) + 1);
  const numBins = halfFft + 1;
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
  }

  // Bảng trọng số ánh xạ bin STFT (65 Hz .. 2200 Hz) sang 12 lớp cao độ (Chroma) mượt theo bán cung
  const binPcIdx = new Int8Array(numBins).fill(-1);
  const binPcWeight = new Float32Array(numBins);
  const binFreq = sr / fftSize;
  const bassBinLo = Math.max(1, Math.floor(40 / binFreq));
  const bassBinHi = Math.min(numBins - 1, Math.ceil(250 / binFreq));

  for (let b = 1; b < numBins; b++) {
    const f = b * binFreq;
    if (f < 65 || f > 2200) continue;
    const midiFloat = 69 + 12 * Math.log2(f / 440);
    const nearestMidi = Math.round(midiFloat);
    const centsOff = Math.abs(midiFloat - nearestMidi);
    // Trọng số Gaussian quanh đúng cao độ bán cung, ưu tiên dải âm cơ bản (C2-C5) để họa âm bậc 3 không lấn tông
    const wPitch = Math.exp(-0.5 * (centsOff / 0.28) ** 2);
    const wOct = Math.exp(-0.5 * ((midiFloat - 54) / 14) ** 2);
    binPcIdx[b] = ((nearestMidi % 12) + 12) % 12;
    binPcWeight[b] = wPitch * (0.25 + 0.75 * wOct);
  }

  const chroma = Array.from({ length: 12 }, () => new Float32Array(numFrames));
  const onsetEnv = new Float32Array(numFrames);
  const bassEnv = new Float32Array(numFrames);
  const rmsEnv = new Float32Array(numFrames);

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const prevLogMag = new Float32Array(numBins);

  for (let f = 0; f < numFrames; f++) {
    // Căn giữa cửa sổ STFT quanh mốc f * hop (giống librosa center=True) để không lệch phách ~93ms
    const start = f * hop - halfFft;
    let sqSum = 0;
    for (let i = 0; i < fftSize; i++) {
      const idx = start + i;
      const sample = idx >= 0 && idx < y.length ? y[idx] : 0;
      sqSum += sample * sample;
      re[i] = sample * hann[i];
      im[i] = 0;
    }
    rmsEnv[f] = Math.sqrt(sqSum / fftSize);
    fftRadix2(re, im);

    let flux = 0;
    let bassSum = 0;
    const frameChroma = new Float64Array(12);

    for (let b = 1; b < numBins; b++) {
      const pwr = re[b] * re[b] + im[b] * im[b];
      const mag = Math.sqrt(pwr);
      const logMag = Math.log1p(10 * mag);
      const diff = logMag - prevLogMag[b];
      if (diff > 0) flux += diff;
      prevLogMag[b] = logMag;

      if (b >= bassBinLo && b <= bassBinHi) {
        bassSum += pwr;
      }
      const pc = binPcIdx[b];
      if (pc >= 0) {
        frameChroma[pc] += Math.pow(mag, 0.75) * binPcWeight[b];
      }
    }

    onsetEnv[f] = flux;
    bassEnv[f] = Math.sqrt(bassSum / Math.max(1, bassBinHi - bassBinLo + 1));

    let cNorm = 0;
    for (let p = 0; p < 12; p++) cNorm += frameChroma[p] * frameChroma[p];
    cNorm = Math.sqrt(cNorm);
    if (cNorm > 1e-8) {
      for (let p = 0; p < 12; p++) chroma[p][f] = frameChroma[p] / cNorm;
    }
  }

  // Khử đường nền chậm của onset (median/moving average) để đỉnh phách nổi rõ
  const win = 11;
  const smoothOnset = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let sum = 0;
    let cnt = 0;
    for (let k = Math.max(0, f - win); k <= Math.min(numFrames - 1, f + win); k++) {
      sum += onsetEnv[k];
      cnt++;
    }
    smoothOnset[f] = Math.max(0, onsetEnv[f] - sum / Math.max(1, cnt));
  }

  return { numFrames, chroma, onsetEnv: smoothOnset, bassEnv, rmsEnv };
}

/** Dò tốc độ (BPM) và lưới phách thật theo giải thuật quy hoạch động Ellis (giống librosa.beat.beat_track). */
function trackBeatsDP(
  onsetEnv: Float32Array,
  sr: number,
  hop: number,
  startBpm = 90.0,
): { tempoBpm: number; beatFrames: number[] } {
  const n = onsetEnv.length;
  const frameRate = sr / hop;
  const minLag = Math.max(4, Math.floor((60 / 150) * frameRate)); // max 150 BPM
  const maxLag = Math.min(n - 2, Math.ceil((60 / 55) * frameRate)); // min 55 BPM

  // 1. Ước lượng chu kỳ phách (lag) bằng tự tương quan có ưu tiên vùng ballad ~85-95 BPM
  let bestLag = Math.round((60 / startBpm) * frameRate);
  let bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < n - lag; i++) {
      sum += onsetEnv[i] * onsetEnv[i + lag];
    }
    const bpm = (60 * frameRate) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / startBpm) / 0.72) ** 2);
    const score = (sum / (n - lag)) * prior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const period = bestLag;
  const tempoBpm = (60 * frameRate) / period;

  // 2. Làm mượt nhẹ onsetEnv (Gaussian nhỏ) để đỉnh phách ổn định
  const localScore = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let d = -2; d <= 2; d++) {
      const idx = i + d;
      if (idx >= 0 && idx < n) acc += onsetEnv[idx] * Math.exp(-0.5 * (d / 1.0) ** 2);
    }
    localScore[i] = acc;
  }
  const maxLocal = Math.max(...localScore, 1e-8);
  for (let i = 0; i < n; i++) localScore[i] /= maxLocal;

  // 3. Quy hoạch động tìm chuỗi vị trí phách tối ưu bám sát nhịp thật (cho phép dao động rubato nhẹ)
  const tightness = 100.0;
  const cumScore = new Float64Array(n);
  const backlink = new Int32Array(n).fill(-1);

  const searchMin = Math.max(1, Math.round(period * 0.55));
  const searchMax = Math.round(period * 1.65);

  for (let i = 0; i < n; i++) {
    let bestPrev = -1;
    let bestVal = -1e18;
    const lo = Math.max(0, i - searchMax);
    const hi = i - searchMin;
    for (let p = lo; p <= hi; p++) {
      const dist = i - p;
      const logRatio = Math.log(dist / period);
      const val = cumScore[p] - tightness * logRatio * logRatio;
      if (val > bestVal) {
        bestVal = val;
        bestPrev = p;
      }
    }
    if (bestPrev >= 0) {
      cumScore[i] = localScore[i] + bestVal;
      backlink[i] = bestPrev;
    } else {
      cumScore[i] = localScore[i];
    }
  }

  // Chọn phách cuối tốt nhất trong khoảng 1.2 chu kỳ cuối bài
  let lastBeat = n - 1;
  let maxEnd = -1e18;
  for (let i = Math.max(0, n - Math.round(period * 1.4)); i < n; i++) {
    if (cumScore[i] > maxEnd) {
      maxEnd = cumScore[i];
      lastBeat = i;
    }
  }

  const beatsRev: number[] = [];
  let cur = lastBeat;
  while (cur >= 0) {
    beatsRev.push(cur);
    cur = backlink[cur];
  }
  beatsRev.reverse();

  // Tinh chỉnh BPM thực tế từ trung vị khoảng cách phách
  if (beatsRev.length >= 4) {
    const diffs = [];
    for (let i = 1; i < beatsRev.length; i++) diffs.push(beatsRev[i] - beatsRev[i - 1]);
    diffs.sort((a, b) => a - b);
    const medDiff = diffs[Math.floor(diffs.length / 2)];
    if (medDiff > 0) {
      return { tempoBpm: (60 * frameRate) / medDiff, beatFrames: beatsRev };
    }
  }
  return { tempoBpm, beatFrames: beatsRev };
}

function medianOfSlice(arr: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, Math.max(s + 1, end));
  const vals: number[] = [];
  for (let i = s; i < e; i++) vals.push(arr[i]);
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)] ?? 0;
}

function meanOfSlice(arr: Float32Array, start: number, end: number): number {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, Math.max(s + 1, end));
  let sum = 0;
  for (let i = s; i < e; i++) sum += arr[i];
  return sum / Math.max(1, e - s);
}

function normalizeZ(arr: Float64Array): Float64Array {
  let mean = 0;
  for (let i = 0; i < arr.length; i++) mean += arr[i];
  mean /= Math.max(1, arr.length);
  let varSum = 0;
  for (let i = 0; i < arr.length; i++) varSum += (arr[i] - mean) ** 2;
  const std = Math.sqrt(varSum / Math.max(1, arr.length));
  const out = new Float64Array(arr.length);
  if (std < 1e-8) return out;
  for (let i = 0; i < arr.length; i++) out[i] = (arr[i] - mean) / std;
  return out;
}

function pearsonCorr(a: number[] | Float64Array, b: number[] | Float64Array): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  return num / (Math.sqrt(da * db) + 1e-12);
}

const TEMPERLEY_MAJOR = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
const TEMPERLEY_MINOR = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];

function detectKey(beatChroma: Float64Array[]): { keyName: string; rootPc: number; isMinor: boolean } {
  const sums = new Float64Array(12);
  let normSq = 0;
  for (let t = 0; t < beatChroma.length; t++) {
    // Ưu tiên nhẹ 4 phách đầu bài (thường mở bằng hợp âm chủ)
    const w = t < 4 ? 1.35 : 1.0;
    const vec = beatChroma[t];
    for (let p = 0; p < 12; p++) {
      sums[p] += vec[p] * w;
    }
  }
  for (let p = 0; p < 12; p++) normSq += sums[p] * sums[p];
  if (normSq < 1e-8) return { keyName: "C", rootPc: 0, isMinor: false };

  let bestScore = -1e9;
  let bestRoot = 0;
  let bestMinor = false;

  for (let root = 0; root < 12; root++) {
    const ksMaj = Array.from({ length: 12 }, (_, i) => MAJOR_PROFILE[(i - root + 12) % 12]);
    const ksMin = Array.from({ length: 12 }, (_, i) => MINOR_PROFILE[(i - root + 12) % 12]);
    const tpMaj = Array.from({ length: 12 }, (_, i) => TEMPERLEY_MAJOR[(i - root + 12) % 12]);
    const tpMin = Array.from({ length: 12 }, (_, i) => TEMPERLEY_MINOR[(i - root + 12) % 12]);

    const cMaj = 0.5 * pearsonCorr(sums, ksMaj) + 0.5 * pearsonCorr(sums, tpMaj);
    const cMin = 0.5 * pearsonCorr(sums, ksMin) + 0.5 * pearsonCorr(sums, tpMin);
    if (cMaj > bestScore) { bestScore = cMaj; bestRoot = root; bestMinor = false; }
    if (cMin > bestScore) { bestScore = cMin; bestRoot = root; bestMinor = true; }
  }
  return {
    keyName: `${NOTE_NAMES_SHARP[bestRoot]}${bestMinor ? "m" : ""}`,
    rootPc: bestRoot,
    isMinor: bestMinor,
  };
}

function detectTimeSignatureAndDownbeat(
  beatChroma: Float64Array[], // [nBeats][12]
  beatOnset: Float64Array,
  beatBass: Float64Array,
): { numerator: number; denominator: number; downbeatOffset: number; score4: number; score3: number; confidence: number } {
  const n = beatChroma.length;
  if (n < 8) {
    return { numerator: 4, denominator: 4, downbeatOffset: 0, score4: 1, score3: 0, confidence: 0.5 };
  }

  const chordFlux = new Float64Array(n);
  chordFlux[0] = 1.0;
  for (let t = 1; t < n; t++) {
    let d2 = 0;
    for (let p = 0; p < 12; p++) {
      const diff = beatChroma[t][p] - beatChroma[t - 1][p];
      d2 += diff * diff;
    }
    chordFlux[t] = Math.sqrt(d2);
  }

  const zFlux = normalizeZ(chordFlux);
  const zBass = normalizeZ(beatBass);
  const zOnset = normalizeZ(beatOnset);
  const accent = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    accent[i] = 0.50 * zFlux[i] + 0.30 * zBass[i] + 0.20 * zOnset[i];
  }

  const periodScore = (period: number): { score: number; phase: number } => {
    const phaseMeans = new Array<number>(period).fill(0);
    for (let p = 0; p < period; p++) {
      let s = 0, c = 0;
      for (let i = p; i < n; i += period) { s += accent[i]; c++; }
      phaseMeans[p] = s / Math.max(1, c);
    }
    let bestPhase = 0;
    for (let p = 1; p < period; p++) {
      if (phaseMeans[p] > phaseMeans[bestPhase]) bestPhase = p;
    }
    const othersMean =
      phaseMeans.reduce((acc, v, idx) => (idx === bestPhase ? acc : acc + v), 0) / (period - 1);
    const contrast = phaseMeans[bestPhase] - othersMean;

    let meanA = 0;
    for (let i = 0; i < n; i++) meanA += accent[i];
    meanA /= n;
    let denom = 1e-8;
    for (let i = 0; i < n; i++) denom += (accent[i] - meanA) ** 2;

    let ac1 = 0;
    for (let i = 0; i < n - period; i++) ac1 += (accent[i] - meanA) * (accent[i + period] - meanA);
    ac1 /= denom;

    let ac2 = ac1;
    if (n > 2 * period) {
      ac2 = 0;
      for (let i = 0; i < n - 2 * period; i++) {
        ac2 += (accent[i] - meanA) * (accent[i + 2 * period] - meanA);
      }
      ac2 /= denom;
    }
    return {
      score: 0.65 * Math.max(0, contrast) + 0.35 * Math.max(0, 0.6 * ac1 + 0.4 * ac2),
      phase: bestPhase,
    };
  };

  const s4 = periodScore(4);
  const s3 = periodScore(3);

  if (s3.score > 0.28 && s3.score > s4.score * 1.25) {
    return {
      numerator: 3,
      denominator: 4,
      downbeatOffset: s3.phase,
      score4: s4.score,
      score3: s3.score,
      confidence: Math.min(1, s3.score / (s3.score + s4.score + 1e-6)),
    };
  }
  return {
    numerator: 4,
    denominator: 4,
    downbeatOffset: s4.phase,
    score4: s4.score,
    score3: s3.score,
    confidence: s4.score + s3.score > 1e-6 ? Math.min(1, s4.score / (s4.score + s3.score + 1e-6)) : 0.5,
  };
}

function decodeChordsViterbi(
  beatChroma: Float64Array[],
  beatRms: Float64Array,
  downbeatOffset: number,
  keyRoot: number,
  keyIsMinor: boolean,
): string[] {
  const nBeats = beatChroma.length;
  const nStates = ALL_CHORD_LABELS.length; // 25
  if (nBeats === 0) return [];

  const diatonicSet = new Set<string>();
  for (const [iv, qual] of keyIsMinor ? DIATONIC_MINOR : DIATONIC_MAJOR) {
    diatonicSet.add(`${NOTE_NAMES_SHARP[(keyRoot + iv) % 12]}${qual}`);
  }
  const diatonicBonus = CHORD_LABELS.map((lbl) => (diatonicSet.has(lbl) ? 0.045 : 0.0));

  const rmsSorted = Array.from(beatRms).sort((a, b) => a - b);
  const rmsRef = rmsSorted[Math.floor(rmsSorted.length * 0.9)] ?? 1.0;
  const silenceThresh = Math.max(1e-4, rmsRef * 0.08);

  const emissions = Array.from({ length: nBeats }, () => new Float64Array(nStates).fill(-4.0));
  for (let t = 0; t < nBeats; t++) {
    const vec = beatChroma[t];
    let norm = 0;
    for (let p = 0; p < 12; p++) norm += vec[p] * vec[p];
    norm = Math.sqrt(norm);
    if (beatRms[t] < silenceThresh || norm < 1e-6) {
      emissions[t][NO_CHORD_IDX] = 1.5;
      for (let s = 0; s < NO_CHORD_IDX; s++) emissions[t][s] = -2.5;
    } else {
      for (let s = 0; s < NO_CHORD_IDX; s++) {
        const tmpl = CHORD_TEMPLATES[s];
        let dot = 0;
        for (let p = 0; p < 12; p++) dot += (vec[p] / norm) * tmpl[p];
        emissions[t][s] = (dot + diatonicBonus[s]) * 4.5;
      }
      emissions[t][NO_CHORD_IDX] = 0.5;
    }
  }

  const dp = Array.from({ length: nBeats }, () => new Float64Array(nStates));
  const backptr = Array.from({ length: nBeats }, () => new Int32Array(nStates));
  dp[0].set(emissions[0]);

  for (let t = 1; t < nBeats; t++) {
    const beatInBar = (((t - downbeatOffset) % 4) + 4) % 4;
    const switchPenalty = beatInBar === 0 ? 0.95 : beatInBar === 2 ? 1.65 : 3.2;

    const prev = dp[t - 1];
    let bestPrevIdx = 0;
    let bestPrevVal = prev[0];
    for (let s = 1; s < nStates; s++) {
      if (prev[s] > bestPrevVal) {
        bestPrevVal = prev[s];
        bestPrevIdx = s;
      }
    }

    for (let s = 0; s < nStates; s++) {
      const stayVal = prev[s];
      const switchVal = bestPrevVal - switchPenalty;
      if (stayVal >= switchVal) {
        dp[t][s] = stayVal + emissions[t][s];
        backptr[t][s] = s;
      } else {
        dp[t][s] = switchVal + emissions[t][s];
        backptr[t][s] = bestPrevIdx;
      }
    }
  }

  const path = new Int32Array(nBeats);
  let lastState = 0;
  for (let s = 1; s < nStates; s++) {
    if (dp[nBeats - 1][s] > dp[nBeats - 1][lastState]) lastState = s;
  }
  path[nBeats - 1] = lastState;
  for (let t = nBeats - 2; t >= 0; t--) {
    path[t] = backptr[t + 1][path[t + 1]];
  }
  return Array.from(path, (idx) => ALL_CHORD_LABELS[idx]);
}

function majorityChord(chords: string[]): string {
  if (chords.length === 0) return "N";
  const counts = new Map<string, number>();
  for (const c of chords) counts.set(c, (counts.get(c) ?? 0) + 1);
  let best = chords[0];
  let bestCnt = 0;
  for (const [k, v] of counts) {
    if (v > bestCnt) { bestCnt = v; best = k; }
  }
  return best;
}

export function analyzeAccompanimentPcm(
  monoAudio: Float32Array,
  sampleRate: number,
  options: { enforce44?: boolean } = {},
): SongAnalysis {
  const enforce44 = options.enforce44 ?? true;
  const targetSr = 22050;
  const hop = 512;
  const y = resampleMono(monoAudio, sampleRate, targetSr);
  const durationSec = y.length / targetSr;
  if (durationSec < 3.0) {
    throw new Error("File nhạc quá ngắn (dưới 3 giây), không thể phân tích nhịp và hợp âm.");
  }

  const feat = extractSpectralFeatures(y, targetSr, 4096, hop);
  const { tempoBpm, beatFrames } = trackBeatsDP(feat.onsetEnv, targetSr, hop, 90.0);
  if (beatFrames.length < 4) {
    throw new Error("Không dò được đủ phách nhịp từ file nhạc này.");
  }

  const beatTimes = beatFrames.map((fr) => (fr * hop) / targetSr);
  const nBeats = beatFrames.length;

  // Đồng bộ chroma (trung vị), rms và năng lượng bass theo từng khoảng giữa beat[k] -> beat[k+1]
  const beatChroma: Float64Array[] = [];
  const beatRms = new Float64Array(nBeats);
  const beatBass = new Float64Array(nBeats);
  const beatOnset = new Float64Array(nBeats);

  for (let b = 0; b < nBeats; b++) {
    const f0 = beatFrames[b];
    const f1 = b + 1 < nBeats ? beatFrames[b + 1] : feat.numFrames;
    const vec = new Float64Array(12);
    let norm = 0;
    for (let p = 0; p < 12; p++) {
      vec[p] = medianOfSlice(feat.chroma[p], f0, f1);
      norm += vec[p] * vec[p];
    }
    norm = Math.sqrt(norm);
    if (norm > 1e-8) {
      for (let p = 0; p < 12; p++) vec[p] /= norm;
    }
    beatChroma.push(vec);
    beatRms[b] = meanOfSlice(feat.rmsEnv, f0, f1);
    beatBass[b] = meanOfSlice(feat.bassEnv, f0, f1);
    beatOnset[b] = feat.onsetEnv[Math.min(feat.numFrames - 1, f0)] ?? 0;
  }

  const meter = detectTimeSignatureAndDownbeat(beatChroma, beatOnset, beatBass);
  if (enforce44 && meter.numerator !== 4) {
    throw new UnsupportedTimeSignatureError(
      `Bài hát này có dấu hiệu nhịp ${meter.numerator}/${meter.denominator}, không phải nhịp 4/4 ` +
        `(chỉ số nhịp 3: ${meter.score3.toFixed(2)}, chỉ số nhịp 4: ${meter.score4.toFixed(2)}). ` +
        `Bản hiện tại chỉ hỗ trợ điệu Ballad nhịp 4/4 nên ứng dụng dừng lại, không cố đánh sai nhịp.`,
    );
  }

  const { keyName, rootPc, isMinor } = detectKey(beatChroma);
  const beatChords = decodeChordsViterbi(beatChroma, beatRms, meter.downbeatOffset, rootPc, isMinor);

  // Gom thành từng ô nhịp 4/4
  const diffs = [];
  for (let i = 1; i < beatTimes.length; i++) diffs.push(beatTimes[i] - beatTimes[i - 1]);
  diffs.sort((a, b) => a - b);
  const medBeat = diffs[Math.floor(diffs.length / 2)] ?? 60 / tempoBpm;
  const extBeats = [...beatTimes, Math.min(durationSec + medBeat, beatTimes[beatTimes.length - 1] + medBeat)];

  const measures: MeasureChord[] = [];
  let barIdx = 0;
  let pos = meter.downbeatOffset;
  while (pos + 4 <= nBeats) {
    const barBeats = [
      extBeats[pos],
      extBeats[pos + 1],
      extBeats[pos + 2],
      extBeats[pos + 3],
      extBeats[pos + 4],
    ];
    const c1 = majorityChord(beatChords.slice(pos, pos + 2));
    const c2 = majorityChord(beatChords.slice(pos + 2, pos + 4));
    measures.push({
      barIndex: barIdx,
      beatTimes: barBeats,
      chord: c1,
      chordSecondHalf: c2 !== c1 ? c2 : null,
    });
    barIdx++;
    pos += 4;
  }

  return {
    tempoBpm: Math.round(tempoBpm * 100) / 100,
    timeSignature: `${meter.numerator}/${meter.denominator}`,
    key: keyName,
    durationSec: Math.round(durationSec * 1000) / 1000,
    beatTimes: beatTimes.map((t) => Math.round(t * 10000) / 10000),
    downbeatOffset: meter.downbeatOffset,
    beatChords,
    measures,
    meterConfidence: Math.round(meter.confidence * 1000) / 1000,
  };
}
