import { describe, expect, it } from "vitest";
import {
  buildSongFromGeminiPayload,
  extractJsonFromModelText,
  extractTextFromSseBuffer,
} from "../../ai/geminiLinkAnalyzer";
import { UnsupportedTimeSignatureError } from "../analyzer";
import { generateBallad44Notes } from "../balladGenerator";
import { linesToChordPro } from "../../asr/autoLyrics";

describe("Phân tích bài hát từ link YouTube bằng Gemini Neon", () => {
  it("bóc tách JSON ngay cả khi bọc markdown fence và dựng đủ ô nhịp + hợp âm + lời tiếng Việt", () => {
    const raw = [
      "```json",
      JSON.stringify({
        title: "Chiều Mưa Phố Nhỏ",
        author: "Tác giả thử",
        key: "C",
        bpm: 80,
        beatsPerMeasure: 4,
        durationSec: 18,
        measures: [
          { startSec: 0, chord: "C" },
          { startSec: 3, chord: "Am" },
          { startSec: 6, chord: "F" },
          { startSec: 9, chord: "G" },
          { startSec: 12, chord: "C" },
          { startSec: 15, chord: "G7" },
        ],
        lines: [
          { startSec: 0.2, endSec: 5.8, text: "Chiều nay mưa rơi trên phố nhỏ" },
          { startSec: 6.2, endSec: 11.8, text: "Dòng sông lặng trôi về bến vắng" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = extractJsonFromModelText(raw);
    const result = buildSongFromGeminiPayload(parsed, {
      modelUsed: "gemini-4-neon",
      elapsedMs: 1200,
    });

    expect(result.title).toBe("Chiều Mưa Phố Nhỏ");
    expect(result.analysis.key).toBe("C");
    expect(result.analysis.tempoBpm).toBe(80);
    expect(result.analysis.measures.map((m) => m.chord)).toEqual(["C", "Am", "F", "G", "C", "G7"]);
    expect(result.timedLines).toHaveLength(2);
    expect(linesToChordPro(result.timedLines)).toContain("[C]");
    expect(linesToChordPro(result.timedLines)).toContain("[Am]");
    expect(linesToChordPro(result.timedLines)).toContain("[F]");
    expect(linesToChordPro(result.timedLines)).toContain("[G]");

    // Kiểm tra luôn sinh nốt guitar 6 dây thật từ SongAnalysis của Gemini
    const notes = generateBallad44Notes(result.analysis.measures, 0);
    expect(notes.length).toBeGreaterThan(20);
  });

  it("báo lỗi rõ ràng khi Gemini nhận diện bài hát nhịp 3/4 không phải 4/4", () => {
    expect(() =>
      buildSongFromGeminiPayload(
        {
          title: "Bài Valse",
          key: "G",
          bpm: 96,
          beatsPerMeasure: 3,
          measures: [{ startSec: 0, chord: "G" }],
        },
        { modelUsed: "gemini-4-neon", elapsedMs: 500 },
      ),
    ).toThrow(UnsupportedTimeSignatureError);
  });

  it("hỗ trợ định dạng JSON gọn (barChords + lines dạng mảng 3 phần tử) để tăng tốc phản hồi", () => {
    const result = buildSongFromGeminiPayload(
      {
        title: "Bài Thử Gọn",
        key: "Am",
        bpm: 75,
        beatsPerMeasure: 4,
        durationSec: 16,
        firstBarSec: 0.5,
        barChords: ["Am", "Dm", "G", "C"],
        lines: [
          [0.6, 6.5, "Đêm nay trăng sáng bên hiên nhà"],
          [7.0, 13.0, "Tiếng đàn vang nhẹ giữa màn đêm"],
        ],
      },
      { modelUsed: "gemini-helium", elapsedMs: 800 },
    );

    expect(result.analysis.key).toBe("Am");
    expect(result.analysis.downbeatOffset).toBe(0.5);
    expect(result.analysis.measures.slice(0, 4).map((m) => m.chord)).toEqual(["Am", "Dm", "G", "C"]);
    expect(result.timedLines).toHaveLength(2);
    expect(generateBallad44Notes(result.analysis.measures, 0).length).toBeGreaterThan(20);
  });

  it("ghép luồng SSE streamGenerateContent đúng và bỏ qua các phần suy nghĩ nội bộ (thought)", () => {
    const sse = [
      'data: {"candidates":[{"content":{"parts":[{"text":"suy nghi...","thought":true}]}}]}',
      "",
      'data: {"candidates":[{"content":{"parts":[{"text":"{\\"title\\":\\"Test\\","}]}}]}',
      "",
      'data: {"candidates":[{"content":{"parts":[{"text":"\\"bpm\\":80}"}]}}]}',
      "",
      "data: [DONE]",
    ].join("\n");
    expect(extractTextFromSseBuffer(sse)).toBe('{"title":"Test","bpm":80}');
  });
});
