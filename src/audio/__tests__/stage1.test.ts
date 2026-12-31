import { describe, expect, it } from "vitest";

import {
  analyzeAccompanimentPcm,
  UnsupportedTimeSignatureError,
} from "../analyzer";
import { generateBallad44Notes, MeasureChord } from "../balladGenerator";
import {
  generateSyntheticBallad44,
  generateSyntheticWaltz34,
  SYNTH_44_BPM,
  SYNTH_44_CHORDS,
  SYNTH_44_KEY,
} from "../syntheticSong";
import {
  getGuitarVoicing,
  NOTE_NAMES_SHARP,
  parseChordSymbol,
  QUALITY_INTERVALS,
  STANDARD_TUNING,
  transposeChord,
  voicingActiveMidiNotes,
  voicingBassMidi,
  voicingFretSpan,
} from "../voicings";
import { buildComparisonWav, encodeWavPcm16 } from "../wavEncoder";

describe("Thế bấm guitar thật 6 dây & đổi tông -6..+6", () => {
  it("tất cả 84 hợp âm chuẩn đều là thế bấm 6 dây hợp lệ, tay người bấm được", () => {
    const qualities = ["", "m", "7", "m7", "maj7", "sus2", "sus4"];
    for (const root of NOTE_NAMES_SHARP) {
      for (const q of qualities) {
        const sym = `${root}${q}`;
        const v = getGuitarVoicing(sym);
        expect(v).not.toBeNull();
        expect(v!.frets.length).toBe(6);
        expect(voicingFretSpan(v!)).toBeLessThanOrEqual(4);
        expect(voicingActiveMidiNotes(v!).length).toBeGreaterThanOrEqual(4);

        const parsed = parseChordSymbol(sym)!;
        expect(voicingBassMidi(v!) % 12).toBe(parsed.rootPc);

        const allowed = new Set(QUALITY_INTERVALS[parsed.quality].map((iv) => (parsed.rootPc + iv) % 12));
        v!.frets.forEach((fret, i) => {
          if (fret !== null) {
            expect(fret).toBeGreaterThanOrEqual(0);
            expect(fret).toBeLessThanOrEqual(15);
            expect(allowed.has((STANDARD_TUNING[i] + fret) % 12)).toBe(true);
          }
        });
      }
    }
  });

  it("đổi tông trong [-6..+6] chính xác và từ chối ngoài khoảng", () => {
    expect(transposeChord("C", 2)).toBe("D");
    expect(transposeChord("Am", -3)).toBe("F#m");
    expect(transposeChord("C/G", 2)).toBe("D/A");
    expect(transposeChord("N", 5)).toBe("N");
    expect(() => transposeChord("C", 7)).toThrow();
    expect(() => transposeChord("C", -7)).toThrow();
  });
});

describe("Điệu Ballad 4/4 bám phách thật & humanization", () => {
  const rubatoMeasures: MeasureChord[] = [
    { barIndex: 0, beatTimes: [0.0, 0.75, 1.5, 2.25, 3.0], chord: "C" },
    { barIndex: 1, beatTimes: [3.0, 3.65, 4.3, 4.95, 5.6], chord: "G", chordSecondHalf: "Am" },
  ];

  it("bám đúng lưới nhịp rubato và đổi hợp âm đúng phách 3", () => {
    const events = generateBallad44Notes(rubatoMeasures, 0, { humanize: false });
    const bar2Bass = events.find((e) => Math.abs(e.startSec - 3.0) < 0.02);
    expect(bar2Bass?.midiNote).toBe(voicingBassMidi(getGuitarVoicing("G")!));

    const amBass = events.find((e) => Math.abs(e.startSec - 4.3) < 0.02);
    expect(amBass?.midiNote).toBe(voicingBassMidi(getGuitarVoicing("Am")!));
  });

  it("đổi tông tạo lại nốt theo thế bấm guitar thật và có biến đổi lực/thời điểm tự nhiên", () => {
    const evRobot = generateBallad44Notes(rubatoMeasures, 0, { humanize: false });
    const evHuman = generateBallad44Notes(rubatoMeasures, 0, { humanize: true, seed: 99 });
    expect(evHuman.some((e, i) => Math.abs(e.startSec - evRobot[i].startSec) > 0.001)).toBe(true);
    expect(evHuman.some((e, i) => e.velocity !== evRobot[i].velocity)).toBe(true);

    const evD = generateBallad44Notes([rubatoMeasures[0]], 2, { humanize: false });
    const dNotes = new Set(voicingActiveMidiNotes(getGuitarVoicing("D")!));
    for (const ev of evD) expect(dNotes.has(ev.midiNote)).toBe(true);
  });
});

describe("Bộ phân tích nhịp 4/4, tông & hợp âm JS thuần", () => {
  it("dò đúng nhịp 4/4, tốc độ, tông C và >= 85% hợp âm trên bài nhạc thử tự tạo", () => {
    const synth = generateSyntheticBallad44(22050);
    const analysis = analyzeAccompanimentPcm(synth.accompaniment, 22050, { enforce44: true });

    expect(analysis.timeSignature).toBe("4/4");
    expect(Math.abs(analysis.tempoBpm - SYNTH_44_BPM)).toBeLessThanOrEqual(4.0);
    expect(analysis.key).toBe(SYNTH_44_KEY);

    // Đo tỷ lệ hợp âm đúng theo từng mẫu thời gian 0.05s
    const beatSec = 60 / SYNTH_44_BPM;
    const endSec = SYNTH_44_CHORDS.length * 4 * beatSec;
    let total = 0;
    let matches = 0;
    for (let t = 0.15; t < endSec - 0.15; t += 0.05) {
      total++;
      const gtIdx = Math.min(SYNTH_44_CHORDS.length - 1, Math.floor(t / (4 * beatSec)));
      const gtChord = SYNTH_44_CHORDS[gtIdx];
      const bar = analysis.measures.find((m) => t >= m.beatTimes[0] && t < m.beatTimes[4]);
      const predChord = bar
        ? bar.chordSecondHalf && t >= bar.beatTimes[2]
          ? bar.chordSecondHalf
          : bar.chord
        : "N";
      if (predChord === gtChord) matches++;
    }
    const accuracyPct = (100 * matches) / Math.max(1, total);
    expect(accuracyPct).toBeGreaterThanOrEqual(85);
  });

  it("từ chối rõ ràng bài nhịp 3/4 (valse), không cố đánh sai nhịp", () => {
    const waltz = generateSyntheticWaltz34(22050);
    expect(() => analyzeAccompanimentPcm(waltz, 22050, { enforce44: true })).toThrow(
      UnsupportedTimeSignatureError,
    );
  });

  it("tạo WAV PCM16 và file đối chiếu Trái=Guitar / Phải=Giọng hợp lệ", async () => {
    const sr = 8000;
    const g = new Float32Array(sr);
    const v = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      g[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / sr);
      v[i] = 0.5 * Math.sin((2 * Math.PI * 880 * i) / sr);
    }
    const wav = encodeWavPcm16(g, null, sr);
    expect(wav.size).toBe(44 + sr * 2);
    const cmp = buildComparisonWav(g, v, sr);
    expect(cmp.size).toBe(44 + sr * 4);
  });
});
