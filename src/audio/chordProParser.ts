/**
 * Phân tích lời có hợp âm dạng `[Am]lời [F]bài hát`, chuẩn hóa Unicode NFC,
 * tính tốc độ từ thao tác Gõ nhịp (Tap Tempo), chia đều mốc thời gian cho từng từ
 * và dựng lưới ô nhịp 4/4 để đánh guitar 6 dây thật.
 */

import { SongAnalysis, UnsupportedTimeSignatureError } from "./analyzer";
import { MeasureChord } from "./balladGenerator";
import { NOTE_NAMES_SHARP, parseChordSymbol } from "./voicings";

export interface InlineChordMark {
  chord: string;
  wordIndex: number; // Hợp âm rơi vào từ thứ mấy trong câu (0-based)
}

export interface ParsedLyricLine {
  lineIndex: number;
  rawLine: string;
  plainText: string; // Lời thuần chuẩn Unicode NFC, giữ nguyên 100% dấu tiếng Việt
  words: string[];
  chords: InlineChordMark[];
}

export interface TimedLyricWord {
  text: string;
  start: number;
  end: number;
}

export interface TimedLyricLine {
  lineIndex: number;
  plainText: string;
  chords: InlineChordMark[];
  startSec: number | null;
  endSec: number | null;
  words: TimedLyricWord[];
}

const BRACKET_CHORD_RE = /\[([^\]]+)\]/g;

export function normalizeNfc(text: string): string {
  return text.normalize("NFC");
}

/**
 * Tách lời có hợp âm dạng `[Am]Chiều nay mưa [F]rơi trên phố [G]vắng`.
 * Giữ nguyên 100% chữ và dấu tiếng Việt (chuẩn Unicode NFC).
 */
export function parseChordProLyrics(input: string): {
  lines: ParsedLyricLine[];
  suggestedKey: string;
  invalidChords: string[];
} {
  const normalized = normalizeNfc(input);
  const rawLines = normalized.split(/\r?\n/);
  const lines: ParsedLyricLine[] = [];
  const invalidChords: string[] = [];
  const validChordList: string[] = [];

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Tách theo từng thẻ [Hợp âm] để biết chính xác hợp âm đứng trước từ nào
    const chords: InlineChordMark[] = [];
    const wordList: string[] = [];

    let lastIdx = 0;
    let pendingChords: string[] = [];
    BRACKET_CHORD_RE.lastIndex = 0;

    const pushTextSegment = (segment: string) => {
      const tokens = segment.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return;
      const startWordIdx = wordList.length;
      for (const c of pendingChords) {
        chords.push({ chord: c, wordIndex: startWordIdx });
      }
      pendingChords = [];
      for (const tok of tokens) {
        wordList.push(normalizeNfc(tok));
      }
    };

    let match: RegExpExecArray | null;
    while ((match = BRACKET_CHORD_RE.exec(trimmed)) !== null) {
      if (match.index > lastIdx) {
        pushTextSegment(trimmed.slice(lastIdx, match.index));
      }
      const rawChord = match[1].trim();
      if (rawChord) {
        try {
          const parsed = parseChordSymbol(rawChord);
          if (parsed !== null) {
            pendingChords.push(rawChord);
            validChordList.push(rawChord);
          } else {
            pendingChords.push("N");
          }
        } catch {
          invalidChords.push(rawChord);
        }
      }
      lastIdx = match.index + match[0].length;
    }

    if (lastIdx < trimmed.length) {
      pushTextSegment(trimmed.slice(lastIdx));
    }

    // Nếu cuối dòng vẫn còn hợp âm đứng sau chữ cuối (ví dụ "[C]Chiều nay [G]")
    if (pendingChords.length > 0) {
      const anchorIdx = Math.max(0, wordList.length - 1);
      for (const c of pendingChords) {
        chords.push({ chord: c, wordIndex: anchorIdx });
      }
    }

    // Bỏ qua dòng hoàn toàn không có cả chữ lẫn hợp âm hợp lệ
    if (wordList.length === 0 && chords.length === 0) continue;

    lines.push({
      lineIndex: lines.length,
      rawLine: trimmed,
      plainText: wordList.join(" "),
      words: wordList,
      chords,
    });
  }

  // Gợi ý tông từ hợp âm đầu/cuối phổ biến
  let suggestedKey = "C";
  if (validChordList.length > 0) {
    const first = parseChordSymbol(validChordList[0]);
    if (first) {
      const isMin = first.quality.startsWith("m") && !first.quality.startsWith("maj");
      suggestedKey = `${NOTE_NAMES_SHARP[first.rootPc]}${isMin ? "m" : ""}`;
    }
  }

  return { lines, suggestedKey, invalidChords };
}

/** Chia đều thời gian cho từng từ trong một câu (tỷ lệ nhẹ theo độ dài từ để tự nhiên hơn). */
export function distributeWordsEvenly(
  words: string[],
  startSec: number,
  endSec: number,
): TimedLyricWord[] {
  if (words.length === 0) return [];
  const safeStart = Math.max(0, startSec);
  const safeEnd = Math.max(safeStart + Math.max(0.25, words.length * 0.12), endSec);
  const totalDur = safeEnd - safeStart;

  const step = totalDur / words.length;
  return words.map((w, idx) => ({
    text: normalizeNfc(w),
    start: Math.round((safeStart + idx * step) * 1000) / 1000,
    end: Math.round((safeStart + (idx + 1) * step) * 1000) / 1000,
  }));
}

/** Khởi tạo danh sách câu có mốc thời gian rỗng để người dùng gõ theo video. */
export function createInitialTimedLines(parsedLines: ParsedLyricLine[]): TimedLyricLine[] {
  return parsedLines.map((ln) => ({
    lineIndex: ln.lineIndex,
    plainText: ln.plainText,
    chords: ln.chords.map((c) => ({ ...c })),
    startSec: null,
    endSec: null,
    words: ln.words.map((w) => ({ text: w, start: 0, end: 0 })),
  }));
}

/** Cập nhật mốc bắt đầu/kết thúc 1 câu và tự chia đều mốc thời gian cho từng từ trong câu. */
export function applyLineTiming(
  line: TimedLyricLine,
  startSec: number | null,
  endSec: number | null,
): TimedLyricLine {
  const wordsText = line.words.length > 0 ? line.words.map((w) => w.text) : line.plainText.split(/\s+/).filter(Boolean);
  if (startSec !== null && endSec !== null && endSec > startSec) {
    return {
      ...line,
      startSec: Math.round(startSec * 1000) / 1000,
      endSec: Math.round(endSec * 1000) / 1000,
      words: distributeWordsEvenly(wordsText, startSec, endSec),
    };
  }
  return {
    ...line,
    startSec: startSec !== null ? Math.round(startSec * 1000) / 1000 : null,
    endSec: endSec !== null ? Math.round(endSec * 1000) / 1000 : null,
  };
}

/** Tính tốc độ (BPM) từ chuỗi mốc thời gian bấm nút "Gõ nhịp" (tính theo giây). */
export function computeTapTempoBpm(tapTimestampsSec: number[]): number | null {
  if (tapTimestampsSec.length < 2) return null;
  const intervals: number[] = [];
  for (let i = 1; i < tapTimestampsSec.length; i++) {
    const dt = tapTimestampsSec[i] - tapTimestampsSec[i - 1];
    // Lọc bỏ bấm đúp nhầm (<0.25s) hoặc nghỉ lâu (>2.0s)
    if (dt >= 0.25 && dt <= 2.0) {
      intervals.push(dt);
    }
  }
  if (intervals.length === 0) return null;
  intervals.sort((a, b) => a - b);
  const medianDt = intervals[Math.floor(intervals.length / 2)];
  const bpm = 60 / medianDt;
  return Math.round(Math.max(45, Math.min(180, bpm)) * 10) / 10;
}

/**
 * Dựng dữ liệu SongAnalysis + lưới ô nhịp 4/4 (`MeasureChord[]`) từ lời có hợp âm + mốc thời gian đã gõ.
 * Nếu chọn nhịp khác 4/4 sẽ báo rõ lỗi, không cố làm sai điệu.
 */
export function buildSongAnalysisFromTimedLyrics(params: {
  timedLines: TimedLyricLine[];
  bpm: number;
  key: string;
  beatsPerBar: number;
}): SongAnalysis {
  const { timedLines, bpm, key, beatsPerBar } = params;
  if (beatsPerBar !== 4) {
    throw new UnsupportedTimeSignatureError(
      `Bạn đang chọn nhịp ${beatsPerBar}/4. Bản hiện tại chỉ hỗ trợ điệu Ballad nhịp 4/4 nên không thể đánh sai nhịp.`,
    );
  }
  if (!Number.isFinite(bpm) || bpm < 45 || bpm > 180) {
    throw new Error("Tốc độ (BPM) phải nằm trong khoảng 45 đến 180.");
  }

  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;

  // Thu thập toàn bộ sự kiện hợp âm theo mốc thời gian thực tế
  const timedChords: Array<{ timeSec: number; chord: string }> = [];
  const hasAnyTiming = timedLines.some((ln) => ln.startSec !== null);

  let maxEndSec = 0;
  let anchorStartSec = 0;

  if (hasAnyTiming) {
    // Chuẩn hóa mốc kết thúc cho những câu đã gõ bắt đầu nhưng chưa chốt kết thúc
    const normalizedLines = timedLines
      .filter((ln) => ln.startSec !== null)
      .map((ln, idx, arr) => {
        const s = ln.startSec!;
        const nextStart = idx + 1 < arr.length ? arr[idx + 1].startSec! : null;
        const estDur = Math.max(barSec * 0.75, Math.min(barSec * 2, Math.max(1, ln.words.length) * beatSec * 0.55));
        const e =
          ln.endSec !== null && ln.endSec > s
            ? ln.endSec
            : nextStart !== null && nextStart > s + 0.3
              ? nextStart
              : s + estDur;
        return applyLineTiming(ln, s, e);
      });

    if (normalizedLines.length === 0) {
      throw new Error("Chưa có câu nào được gõ mốc thời gian.");
    }

    anchorStartSec = normalizedLines[0].startSec!;
    maxEndSec = normalizedLines[normalizedLines.length - 1].endSec!;

    for (const ln of normalizedLines) {
      for (const mark of ln.chords) {
        const w = ln.words[Math.min(mark.wordIndex, Math.max(0, ln.words.length - 1))];
        const t = w ? w.start : ln.startSec!;
        timedChords.push({ timeSec: t, chord: mark.chord });
      }
    }
  } else {
    // Chế độ nghe nhanh khi chưa gõ mốc video: xếp mỗi hợp âm 1 ô nhịp 4/4 (4 phách)
    let cursorSec = 0;
    for (const ln of timedLines) {
      if (ln.chords.length === 0) continue;
      for (const mark of ln.chords) {
        timedChords.push({ timeSec: cursorSec, chord: mark.chord });
        cursorSec += barSec;
      }
    }
    anchorStartSec = 0;
    maxEndSec = Math.max(barSec, cursorSec);
  }

  if (timedChords.length === 0) {
    throw new Error("Không tìm thấy hợp âm nào dạng [Am], [C], [F], [G]... trong nội dung bạn dán.");
  }

  timedChords.sort((a, b) => a.timeSec - b.timeSec);

  // Căn lưới phách 4/4 sao cho mốc bắt đầu câu đầu rơi vào phách 1 một ô nhịp
  const barsBeforeAnchor = Math.floor(anchorStartSec / barSec);
  const gridStart = Math.max(0, anchorStartSec - barsBeforeAnchor * barSec);
  const totalBars = Math.max(1, Math.ceil((maxEndSec - gridStart) / barSec));
  const durationSec = gridStart + totalBars * barSec;

  const beatTimes: number[] = [];
  for (let b = 0; b <= totalBars * 4; b++) {
    beatTimes.push(Math.round((gridStart + b * beatSec) * 10000) / 10000);
  }

  const chordAtTime = (t: number): string => {
    // Trước hợp âm đầu tiên quá nửa ô nhịp -> nghỉ ('N') hoặc giữ hợp âm mở đầu nếu gần
    if (t < timedChords[0].timeSec - beatSec * 1.5) {
      return "N";
    }
    let active = timedChords[0].chord;
    for (const tc of timedChords) {
      if (tc.timeSec <= t + beatSec * 0.65) {
        active = tc.chord;
      } else {
        break;
      }
    }
    return active;
  };

  const measures: MeasureChord[] = [];
  const beatChords: string[] = [];

  for (let bar = 0; bar < totalBars; bar++) {
    const bIdx = bar * 4;
    const barBeats = [
      beatTimes[bIdx],
      beatTimes[bIdx + 1],
      beatTimes[bIdx + 2],
      beatTimes[bIdx + 3],
      beatTimes[bIdx + 4],
    ];
    const c1 = chordAtTime(barBeats[0]);
    const c2 = chordAtTime(barBeats[2]);
    measures.push({
      barIndex: bar,
      beatTimes: barBeats,
      chord: c1,
      chordSecondHalf: c2 !== c1 ? c2 : null,
    });
    beatChords.push(c1, c1, c2, c2);
  }

  return {
    tempoBpm: Math.round(bpm * 100) / 100,
    timeSignature: "4/4",
    key,
    durationSec: Math.round(durationSec * 1000) / 1000,
    beatTimes: beatTimes.slice(0, totalBars * 4),
    downbeatOffset: 0,
    beatChords,
    measures,
    meterConfidence: 1.0,
  };
}
