/**
 * Mã hóa PCM 16-bit WAV thuần JavaScript và trộn file đối chiếu nội bộ
 * (Tai trái = Guitar đánh lại, Tai phải = Giọng gốc).
 */

export function encodeWavPcm16(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
): Blob {
  const numChannels = right ? 2 : 1;
  const numSamples = right ? Math.max(left.length, right.length) : left.length;
  const bytesPerSample = 2;
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (right) {
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i] ?? 0));
      const r = Math.max(-1, Math.min(1, right[i] ?? 0));
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 4;
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i] ?? 0));
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function matchRms(signal: Float32Array, targetRms = 0.14): Float32Array {
  let sq = 0;
  for (let i = 0; i < signal.length; i++) sq += signal[i] * signal[i];
  const rms = Math.sqrt(sq / Math.max(1, signal.length));
  if (rms < 1e-6) return new Float32Array(signal);

  let gain = targetRms / rms;
  let peak = 0;
  for (let i = 0; i < signal.length; i++) {
    const a = Math.abs(signal[i] * gain);
    if (a > peak) peak = a;
  }
  if (peak > 0.92) gain *= 0.92 / peak;

  const out = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i++) out[i] = signal[i] * gain;
  return out;
}

/** Tạo file đối chiếu nội bộ: Trái = guitar đánh lại, Phải = giọng gốc (đồng mức RMS). */
export function buildComparisonWav(
  guitarMono: Float32Array,
  vocalsMono: Float32Array,
  sampleRate: number,
): Blob {
  const len = Math.max(guitarMono.length, vocalsMono.length);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  left.set(matchRms(guitarMono, 0.14));
  right.set(matchRms(vocalsMono, 0.14));
  return encodeWavPcm16(left, right, sampleRate);
}
