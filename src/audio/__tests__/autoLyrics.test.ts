import { describe, expect, it } from "vitest";
import {
  assignWordConfidence,
  attachDetectedChords,
  buildTimedLines,
  findVoicedChunks,
  linesToChordPro,
  RecognizedWord,
  retimeEditedLines,
  splitWordsIntoLines,
  timeWordsFromReference,
} from "../../asr/autoLyrics";
import { recordingToVideoTime } from "../../asr/autoLyricsUi";
import { applyLineTiming, createInitialTimedLines, parseChordProLyrics } from "../chordProParser";
import { SongAnalysis } from "../analyzer";

const w = (text: string, start: number, end: number, confidence = 0.9): RecognizedWord => ({ text, start, end, confidence });
const parsed = (t: string) => createInitialTimedLines(parseChordProLyrics(t).lines);

const sample = () =>
  buildTimedLines(
    splitWordsIntoLines([
      w("Chiều", 1, 1.4),
      w("nay", 1.45, 1.8),
      w("mưa", 1.85, 2.3, 0.3),
      w("rơi", 3.2, 3.6),
      w("trên", 3.65, 4),
      w("phố", 4.05, 4.6),
    ]),
  );

describe("Tự lấy lời", () => {
  it("chia câu theo chỗ ngắt hơi và đánh dấu chữ chưa chắc", () => {
    const lines = sample();
    expect(lines.map((l) => l.plainText)).toEqual(["Chiều nay mưa", "Rơi trên phố"]);
    expect(lines[0].words.map((x) => x.uncertain)).toEqual([false, false, true]);
    expect([lines[1].startSec, lines[1].endSec]).toEqual([3.2, 4.6]);
  });

  it("chia câu theo đoạn im lặng khi mốc chữ dính liền", () => {
    const words = [w("một", 0, 1), w("hai", 1, 2), w("ba", 2, 3), w("bốn", 3, 4)];
    expect(splitWordsIntoLines(words, [{ start: 1.7, end: 2.2 }])).toHaveLength(2);
  });

  it("không để dòng chỉ có chữ 'Em' bị hiểu là dòng hợp âm", () => {
    const lines = splitWordsIntoLines([w("Em", 0, 0.5), w("đi", 2, 2.5), w("rồi", 2.6, 3)]);
    expect(lines.map((l) => l.map((x) => x.text).join(" "))).toEqual(["Em đi rồi"]);
  });

  it("bỏ qua đoạn im lặng dài và giữ mỗi khúc dưới 28 giây", () => {
    const sr = 16000;
    const audio = new Float32Array(sr * 70);
    for (const [a, b] of [[2, 5], [40, 68]]) {
      for (let i = a * sr; i < b * sr; i++) audio[i] = 0.3 * Math.sin(i / 5);
    }
    const chunks = findVoicedChunks(audio, sr);
    expect(chunks.every((c) => c.end - c.start <= 28)).toBe(true);
    expect(chunks.some((c) => c.start < 30 && c.end > 8)).toBe(false);
    expect(chunks[0].start).toBeGreaterThan(1.5);
  });

  it("lấy xác suất thấp nhất của các token tạo thành chữ, kể cả khi cắt giữa byte", () => {
    const pieces: Record<string, string> = { "1": " m\uFFFD", "1,2": " mưa", "1,2,3": " mưa rơi" };
    const conf = assignWordConfidence(
      ["mưa", "rơi"],
      [{ id: 1, prob: 0.9 }, { id: 2, prob: 0.4 }, { id: 3, prob: 0.8 }],
      (ids) => pieces[ids.join(",")],
    );
    expect(conf).toEqual([0.4, 0.8]);
  });

  it("mượn mốc thời gian của Whisper cho chữ PhoWhisper ghi", () => {
    const text = ["chiều", "nay", "mưa", "rơi", "nhẹ"].map((t) => ({ text: t, confidence: 0.9 }));
    const ref = [
      { text: "Chiều", start: 10.2, end: 10.6 },
      { text: "này", start: 10.7, end: 11 }, // nghe sai chữ vẫn lấy được mốc
      { text: "rơi", start: 12, end: 12.4 }, // thiếu chữ "mưa"
    ];
    const out = timeWordsFromReference(text, ref, { start: 10, end: 14 });
    expect(out.map((x) => x.text)).toEqual(["chiều", "nay", "mưa", "rơi", "nhẹ"]);
    expect([out[0].start, out[1].start, out[3].start]).toEqual([10.2, 10.7, 12]);
    expect(out.every((x, i) => i === 0 || x.start >= out[i - 1].start)).toBe(true);
    expect(out.every((x) => x.start >= 10 && x.end <= 14.001)).toBe(true);
    const even = timeWordsFromReference(text, [], { start: 0, end: 5 });
    expect(even.map((x) => x.start)).toEqual([0, 1, 2, 3, 4]);
    // Mốc Whisper bị dồn cục ở cuối khúc -> phải chia đều cả khúc thay vì ép cả bài vào 0.5 giây
    const clustered = timeWordsFromReference(
      text,
      [
        { text: "chiều", start: 14.3, end: 14.4 },
        { text: "nay", start: 14.4, end: 14.5 },
      ],
      { start: 0, end: 15 },
    );
    expect(clustered[0].start).toBe(0);
    expect(clustered[clustered.length - 1].end).toBe(15);
  });

  it("viết hoa chữ đầu câu", () => {
    expect(buildTimedLines([[w("đêm", 0, 1), w("nay", 1, 2)]])[0].plainText).toBe("Đêm nay");
  });

  it("sửa chữ vẫn giữ mốc thời gian, lời khác hẳn thì bỏ mốc", () => {
    const old = sample();
    const next = retimeEditedLines(old, parsed("Chiều nay nắng\nrơi trên con phố"))!;
    expect(next[0].words[2]).toMatchObject({ text: "nắng", start: 1.85, uncertain: false });
    expect(next[1].words.map((x) => x.start)[0]).toBe(3.2);
    expect(next[1].words[3].start).toBe(4.05);
    expect(retimeEditedLines(old, parsed("hoàn toàn khác bài kia rồi đó nhé"))).toBeNull();
  });

  it("đổi mốc đầu/cuối câu thì co giãn mốc đo thật, không chia đều lại", () => {
    const line = applyLineTiming(sample()[0], 11, 12.3);
    expect(line.words.map((x) => x.start)).toEqual([11, 11.45, 11.85]);
  });

  it("gắn hợp âm dò được vào đúng chữ theo mốc", () => {
    const analysis = {
      tempoBpm: 60,
      beatTimes: [0, 1, 2, 3, 4, 5],
      beatChords: ["C", "C", "C", "Am", "F", "F"],
    } as SongAnalysis;
    const lines = attachDetectedChords(sample(), analysis);
    expect(linesToChordPro(lines)).toBe("[C]Chiều nay mưa\n[Am]Rơi trên [F]phố");
  });

  it("đổi mốc bản thu sang mốc video, kể cả khi video bắt đầu trễ", () => {
    const sync = [{ rec: 0, video: 0 }, { rec: 2, video: 0 }, { rec: 3, video: 1 }, { rec: 4, video: 2 }];
    expect(recordingToVideoTime(3.5, sync)).toBeCloseTo(1.5);
    expect(recordingToVideoTime(6, sync)).toBeCloseTo(4);
    expect(recordingToVideoTime(6, [])).toBe(6);
  });
});
