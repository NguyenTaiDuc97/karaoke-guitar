/**
 * Bộ sinh nốt đệm guitar điệu Ballad 4/4 rải dây bám đúng mốc phách thật của bài hát.
 * Đổi tông bằng cách sinh lại nốt theo thế bấm guitar thật, không kéo giãn âm thanh.
 */

import {
  getGuitarVoicing,
  transposeChord,
  voicingMidiNotes,
  voicingTrebleStrings,
} from "./voicings";

export interface MeasureChord {
  barIndex: number;
  beatTimes: number[]; // 5 mốc: phách 1, 2, 3, 4 và đầu ô tiếp theo
  chord: string;
  chordSecondHalf?: string | null;
}

export interface GuitarNoteEvent {
  startSec: number;
  endSec: number;
  midiNote: number;
  velocity: number; // 0..127
  stringIdx: number; // 0..5 (dây 6..1)
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function interpolateSlotTime(beatTimes: number[], slot8th: number): number {
  const beatIdx = Math.floor(slot8th / 2);
  const isOffbeat = slot8th % 2 === 1;
  const t0 = beatTimes[beatIdx];
  const t1 = beatTimes[beatIdx + 1];
  return isOffbeat ? 0.5 * (t0 + t1) : t0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function generateBallad44Notes(
  measures: MeasureChord[],
  transposeSemitones = 0,
  options: { seed?: number; humanize?: boolean } = {},
): GuitarNoteEvent[] {
  if (!Number.isInteger(transposeSemitones) || transposeSemitones < -6 || transposeSemitones > 6) {
    throw new Error("Mức đổi tông phải là số nguyên từ -6 đến +6 nửa cung.");
  }
  const humanize = options.humanize ?? true;
  const rng = mulberry32(options.seed ?? 42);
  const rawEvents: GuitarNoteEvent[] = [];

  for (const bar of measures) {
    if (bar.beatTimes.length < 5) {
      throw new Error(`Ô nhịp ${bar.barIndex + 1} cần đủ 5 mốc phách.`);
    }

    const chord1 = transposeChord(bar.chord, transposeSemitones);
    const chord2 =
      bar.chordSecondHalf && bar.chordSecondHalf !== bar.chord
        ? transposeChord(bar.chordSecondHalf, transposeSemitones)
        : null;

    const segments: Array<{ sym: string; startSlot: number; endSlot: number }> =
      chord2 === null
        ? [{ sym: chord1, startSlot: 0, endSlot: 8 }]
        : [
            { sym: chord1, startSlot: 0, endSlot: 4 },
            { sym: chord2, startSlot: 4, endSlot: 8 },
          ];

    for (const seg of segments) {
      const voicing = getGuitarVoicing(seg.sym);
      if (!voicing) continue;

      const notesByString = voicingMidiNotes(voicing);
      const bassIdx = voicing.bassString;
      const [s3, s2, s1] = voicingTrebleStrings(voicing);
      const segEndSec =
        seg.endSlot < 8 ? interpolateSlotTime(bar.beatTimes, seg.endSlot) : bar.beatTimes[4];

      // Rải dây Ballad 4/4 chuẩn guitar mộc:
      // Cả ô:  Bass(+s1 nhẹ ở ô mở câu) - 3 - 2 - 3 - 1 - 3 - 2 - 3
      // Nửa ô: Bass - 3 - 2 - 1
      let pattern: Array<{ slot: number; strings: number[]; vel: number }>;
      if (seg.endSlot - seg.startSlot === 8) {
        pattern = [
          { slot: 0, strings: bar.barIndex % 4 === 0 && s1 !== bassIdx ? [bassIdx, s1] : [bassIdx], vel: 86 },
          { slot: 1, strings: [s3], vel: 60 },
          { slot: 2, strings: [s2], vel: 68 },
          { slot: 3, strings: [s3], vel: 58 },
          { slot: 4, strings: [s1], vel: 76 },
          { slot: 5, strings: [s3], vel: 59 },
          { slot: 6, strings: [s2], vel: 67 },
          { slot: 7, strings: [s3], vel: 57 },
        ];
      } else {
        pattern = [
          { slot: seg.startSlot + 0, strings: [bassIdx], vel: 85 },
          { slot: seg.startSlot + 1, strings: [s3], vel: 61 },
          { slot: seg.startSlot + 2, strings: [s2], vel: 69 },
          { slot: seg.startSlot + 3, strings: [s1], vel: 74 },
        ];
      }

      for (const step of pattern) {
        const baseT = interpolateSlotTime(bar.beatTimes, step.slot);
        step.strings.forEach((sIdx, orderI) => {
          const midiNote = notesByString[sIdx];
          if (midiNote === null) return;

          const jitterT = humanize
            ? (rng() * 0.016 - 0.008) + orderI * (0.012 + rng() * 0.006)
            : orderI * 0.014;
          const velDelta = humanize ? Math.round(rng() * 12 - 6) : 0;
          const velocity = clamp(step.vel + velDelta - orderI * 8, 38, 112);

          const startSec = Math.max(0, baseT + jitterT);
          const endSec = Math.max(startSec + 0.08, segEndSec - 0.02);

          rawEvents.push({
            startSec,
            endSec,
            midiNote,
            velocity,
            stringIdx: sIdx,
          });
        });
      }
    }
  }

  // Ngắt tiếng cũ trên cùng 1 dây khi dây đó được gảy lại (như đàn guitar thật)
  rawEvents.sort((a, b) => a.startSec - b.startSec || a.stringIdx - b.stringIdx);
  const lastOnString = new Map<number, GuitarNoteEvent>();
  for (const ev of rawEvents) {
    const prev = lastOnString.get(ev.stringIdx);
    if (prev && prev.endSec > ev.startSec - 0.012) {
      prev.endSec = Math.max(prev.startSec + 0.05, ev.startSec - 0.012);
    }
    lastOnString.set(ev.stringIdx, ev);
  }

  return rawEvents;
}
