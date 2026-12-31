import { describe, expect, it } from "vitest";

import { UnsupportedTimeSignatureError } from "../analyzer";
import {
  applyLineTiming,
  buildSongAnalysisFromTimedLyrics,
  computeTapTempoBpm,
  createInitialTimedLines,
  parseChordProLyrics,
} from "../chordProParser";
import { classifyInputLink, extractYouTubeVideoId } from "../linkClassifier";

describe("Phân loại đường link đầu vào", () => {
  it("nhận diện đúng mọi dạng link YouTube", () => {
    expect(extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ?t=12")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extractYouTubeVideoId("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");

    const res = classifyInputLink("https://youtu.be/dQw4w9WgXcQ");
    expect(res.kind).toBe("youtube");
    expect(res.youtubeId).toBe("dQw4w9WgXcQ");
  });

  it("chặn rõ ràng Zing MP3, Spotify, NhacCuaTui và mời đưa file hoặc nhập hợp âm", () => {
    for (const url of [
      "https://zingmp3.vn/bai-hat/test/ZW123456.html",
      "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
      "https://www.nhaccuatui.com/bai-hat/test.html",
    ]) {
      const res = classifyInputLink(url);
      expect(res.kind).toBe("blocked_platform");
      expect(res.messageVi).toContain("Không hỗ trợ");
    }
  });

  it("nhận link tải trực tiếp tới file nhạc", () => {
    const res = classifyInputLink("https://example.com/audio/my-song.mp3");
    expect(res.kind).toBe("direct_audio");
  });
});

describe("Tách hợp âm & lời dạng [Am]lời [F]bài hát + Gõ nhịp", () => {
  it("tách đúng hợp âm và giữ nguyên 100% dấu tiếng Việt chuẩn NFC", () => {
    const nfdInput = "[Am]Chiều nay mưa [F]rơi trên [C]phố [G]vắng\n[Dm]Tiếng đàn êm [E7]dịu vang trong [Am]đêm".normalize(
      "NFD",
    );
    const parsed = parseChordProLyrics(nfdInput);
    expect(parsed.invalidChords).toEqual([]);
    expect(parsed.suggestedKey).toBe("Am");
    expect(parsed.lines.length).toBe(2);
    expect(parsed.lines[0].plainText).toBe("Chiều nay mưa rơi trên phố vắng".normalize("NFC"));
    expect(parsed.lines[0].chords).toEqual([
      { chord: "Am", wordIndex: 0 },
      { chord: "F", wordIndex: 3 },
      { chord: "C", wordIndex: 5 },
      { chord: "G", wordIndex: 6 },
    ]);
    expect(parsed.lines[1].chords[1]).toEqual({ chord: "E7", wordIndex: 3 });
  });

  it("tính tốc độ BPM chuẩn từ các lần bấm Gõ nhịp (Tap Tempo)", () => {
    // 80 BPM -> mỗi phách 0.75 giây
    const taps = [1.0, 1.75, 2.5, 3.25, 4.0];
    expect(computeTapTempoBpm(taps)).toBe(80);
  });

  it("chia đều thời gian từng từ trong câu và dựng lưới ô nhịp 4/4 chính xác", () => {
    const parsed = parseChordProLyrics("[C]Chiều nay mưa rơi\n[G]Tiếng đàn êm dịu\n[Am]Gửi lời yêu thương");
    let timed = createInitialTimedLines(parsed.lines);
    timed[0] = applyLineTiming(timed[0], 0.0, 3.0);
    timed[1] = applyLineTiming(timed[1], 3.0, 6.0);
    timed[2] = applyLineTiming(timed[2], 6.0, 9.0);

    // 4 từ chia đều trong 3.0s -> mỗi từ 0.75s
    expect(timed[0].words[0]).toEqual({ text: "Chiều", start: 0, end: 0.75 });
    expect(timed[0].words[3]).toEqual({ text: "rơi", start: 2.25, end: 3.0 });

    const analysis = buildSongAnalysisFromTimedLyrics({
      timedLines: timed,
      bpm: 80, // 1 ô 4/4 = 3.0s
      key: "C",
      beatsPerBar: 4,
    });
    expect(analysis.timeSignature).toBe("4/4");
    expect(analysis.measures.map((m) => m.chord)).toEqual(["C", "G", "Am"]);
  });

  it("từ chối rõ nếu người dùng chọn số phách khác 4/4", () => {
    const parsed = parseChordProLyrics("[C]Một hai ba");
    const timed = createInitialTimedLines(parsed.lines);
    expect(() =>
      buildSongAnalysisFromTimedLyrics({
        timedLines: timed,
        bpm: 90,
        key: "C",
        beatsPerBar: 3,
      }),
    ).toThrow(UnsupportedTimeSignatureError);
  });

  it("tự gộp kiểu hợp âm nằm dòng trên, lời nằm dòng dưới (copy từ web) sang [Hợp âm]lời", async () => {
    const { convertChordsAboveLyricsToInline } = await import("../chordProParser");
    const webCopy = "Am          F       C\nChiều nay mưa rơi trên phố vắng";
    const merged = convertChordsAboveLyricsToInline(webCopy);
    expect(merged).toContain("[Am]");
    expect(merged).toContain("[F]");
    expect(merged).toContain("[C]");
    const parsed = parseChordProLyrics(webCopy);
    expect(parsed.lines[0].plainText).toBe("Chiều nay mưa rơi trên phố vắng");
    expect(parsed.lines[0].chords.map((c) => c.chord)).toEqual(["Am", "F", "C"]);
  });

  it("tự gợi ý gắn hợp âm Ballad theo tông lên lời trơn, giữ nguyên 100% dấu tiếng Việt", async () => {
    const { autoSuggestChordsForPlainLyrics } = await import("../chordProParser");
    const plain = "Sinh tử nhàn thôi giữa đất trời\nLòng người bình yên qua bão giông";
    const withChords = autoSuggestChordsForPlainLyrics(plain, "Am", "sad_vi");
    const parsed = parseChordProLyrics(withChords);
    expect(parsed.lines.length).toBe(2);
    expect(parsed.lines[0].plainText).toBe("Sinh tử nhàn thôi giữa đất trời");
    expect(parsed.lines[1].plainText).toBe("Lòng người bình yên qua bão giông");
    expect(parsed.lines[0].chords.map((c) => c.chord)).toEqual(["Am", "Dm"]);
    expect(parsed.lines[1].chords.map((c) => c.chord)).toEqual(["G", "C"]);
  });
});
