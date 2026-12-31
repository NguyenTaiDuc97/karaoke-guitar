/**
 * Tổng hợp tiếng guitar mộc bằng Web Audio API (OfflineAudioContext)
 * sử dụng 13 mẫu nốt đơn Acoustic Steel Guitar từ FluidR3_GM (giấy phép MIT).
 */

import { GuitarNoteEvent } from "./balladGenerator";

export const SAMPLE_MIDI_NOTES = [40, 43, 46, 49, 52, 55, 58, 61, 64, 67, 70, 73, 76] as const;

let cachedSamplesPromise: Promise<Map<number, AudioBuffer>> | null = null;

function findNearestSampleMidi(targetMidi: number): number {
  let best: number = SAMPLE_MIDI_NOTES[0];
  let bestDist = Math.abs(targetMidi - best);
  for (const m of SAMPLE_MIDI_NOTES) {
    const d = Math.abs(targetMidi - m);
    if (d < bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return best;
}

/** Tải 13 mẫu nốt guitar (tổng ~316 KB, MIT) và giải mã vào bộ nhớ trình duyệt. */
export async function loadGuitarSamples(): Promise<Map<number, AudioBuffer>> {
  if (cachedSamplesPromise) return cachedSamplesPromise;

  cachedSamplesPromise = (async () => {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const decodeCtx = new AudioCtx({ sampleRate: 44100 });
    try {
      const map = new Map<number, AudioBuffer>();
      await Promise.all(
        SAMPLE_MIDI_NOTES.map(async (midi) => {
          const url = new URL(`./samples/guitar/guitar_${midi}.ogg`, window.location.href).href;
          const resp = await fetch(url);
          if (!resp.ok) {
            throw new Error(`Không tải được mẫu âm thanh guitar_${midi}.ogg (HTTP ${resp.status})`);
          }
          const ab = await resp.arrayBuffer();
          const decoded = await decodeCtx.decodeAudioData(ab);
          map.set(midi, decoded);
        }),
      );
      return map;
    } finally {
      await decodeCtx.close().catch(() => {});
    }
  })();

  return cachedSamplesPromise;
}

/** Tạo xung phản xạ phòng mộc nhẹ bằng toán học (không cần file IR ngoài). */
function createAcousticRoomIR(ctx: BaseAudioContext, seconds = 1.1): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const ir = ctx.createBuffer(2, len, sr);
  let seed = 2026;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const decay = Math.exp(-t * 4.8);
      lp = lp * 0.72 + rand() * 0.28;
      data[i] = lp * decay * 0.28;
    }
  }
  return ir;
}

export interface RenderedGuitarAudio {
  left: Float32Array;
  right: Float32Array;
  mono: Float32Array;
  sampleRate: number;
  durationSec: number;
}

/** Dựng trọn track guitar 44.1kHz stereo ngoài luồng phát bằng OfflineAudioContext. */
export async function renderGuitarTrackOffline(
  events: GuitarNoteEvent[],
  totalDurationSec: number,
  sampleRate = 44100,
): Promise<RenderedGuitarAudio> {
  const samples = await loadGuitarSamples();
  const outDuration = Math.max(totalDurationSec + 1.4, 2.0);
  const totalFrames = Math.ceil(outDuration * sampleRate);

  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

  // Nhánh chính (dry) + nhánh vang phòng mộc nhẹ (wet 18%)
  const dryBus = offline.createGain();
  dryBus.gain.value = 0.88;

  const convolver = offline.createConvolver();
  convolver.buffer = createAcousticRoomIR(offline, 1.0);
  const wetGain = offline.createGain();
  wetGain.gain.value = 0.22;

  const compressor = offline.createDynamicsCompressor();
  compressor.threshold.value = -10;
  compressor.knee.value = 12;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.15;

  dryBus.connect(compressor);
  dryBus.connect(convolver);
  convolver.connect(wetGain);
  wetGain.connect(compressor);
  compressor.connect(offline.destination);

  // Đặt từng nốt guitar đúng mốc thời gian, đúng dây (pan nhẹ theo dây trầm/cao cho tự nhiên)
  for (const ev of events) {
    const sampleMidi = findNearestSampleMidi(ev.midiNote);
    const buffer = samples.get(sampleMidi);
    if (!buffer) continue;

    const src = offline.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = Math.pow(2, (ev.midiNote - sampleMidi) / 12);

    const gainNode = offline.createGain();
    const velGain = Math.pow(ev.velocity / 127, 1.35) * 0.52;
    const startT = Math.max(0, ev.startSec);
    const releaseStart = Math.max(startT + 0.06, ev.endSec);
    const releaseEnd = releaseStart + 0.12;

    gainNode.gain.setValueAtTime(0.0001, startT);
    gainNode.gain.linearRampToValueAtTime(velGain, startT + 0.004);
    gainNode.gain.setValueAtTime(velGain, releaseStart);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    const panner = offline.createStereoPanner();
    // Dây trầm hơi lệch trái nhẹ, dây cao hơi lệch phải nhẹ như nghe đàn trước mặt
    panner.pan.value = -0.14 + (ev.stringIdx / 5) * 0.28;

    src.connect(gainNode);
    gainNode.connect(panner);
    panner.connect(dryBus);

    src.start(startT);
    src.stop(Math.min(outDuration, releaseEnd + 0.03));
  }

  const rendered = await offline.startRendering();
  const left = new Float32Array(rendered.getChannelData(0));
  const right = new Float32Array(rendered.getChannelData(1));

  // Chuẩn hóa đỉnh an toàn (-1.5 dBFS) và fade-out 0.6s cuối bài
  let peak = 0;
  for (let i = 0; i < left.length; i++) {
    const a = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-6 ? 0.84 / peak : 1.0;
  const fadeSamples = Math.min(Math.floor(0.6 * sampleRate), left.length);
  const fadeStart = left.length - fadeSamples;

  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) {
    let f = 1.0;
    if (i >= fadeStart) {
      f = (left.length - i) / fadeSamples;
    }
    left[i] = left[i] * scale * f;
    right[i] = right[i] * scale * f;
    mono[i] = 0.5 * (left[i] + right[i]);
  }

  return {
    left,
    right,
    mono,
    sampleRate,
    durationSec: rendered.duration,
  };
}
