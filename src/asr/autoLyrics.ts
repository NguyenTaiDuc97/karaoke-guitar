/**
 * Phần xử lý thuần (không đụng giao diện) cho nút "Tự lấy lời":
 * cắt đoạn có tiếng hát, chia câu theo chỗ ngắt hơi, chấm độ chắc từng chữ,
 * giữ mốc thời gian khi người dùng sửa chữ và gắn hợp âm dò được vào đúng từ.
 */

import { SongAnalysis } from "../audio/analyzer";
import { TimedLyricLine, TimedLyricWord } from "../audio/chordProParser";
import { parseChordSymbol } from "../audio/voicings";

export const ASR_SAMPLE_RATE = 16000;
/** Xác suất thấp hơn ngưỡng này thì tô vàng. */
export const UNCERTAIN_BELOW = 0.4;

export interface AudioSpan {
  start: number;
  end: number;
}

export interface RecognizedWord {
  text: string;
  start: number;
  end: number;
  confidence: number;
}

/**
 * Tìm các khoảng im lặng dựa trên năng lượng (khung 30 ms).
 * Ngưỡng lấy theo độ to của chính bản thu nên dùng được cho cả micro nhỏ tiếng.
 */
export function findSilences(audio: Float32Array, sr = ASR_SAMPLE_RATE, minLenSec = 0.25): AudioSpan[] {
  const frame = Math.max(1, Math.round(sr * 0.03));
  const n = Math.ceil(audio.length / frame);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const lo = f * frame;
    const hi = Math.min(audio.length, lo + frame);
    let sq = 0;
    for (let i = lo; i < hi; i++) sq += audio[i] * audio[i];
    rms[f] = Math.sqrt(sq / Math.max(1, hi - lo));
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const threshold = Math.max(0.004, loud * 0.08);

  const out: AudioSpan[] = [];
  let runStart = -1;
  for (let f = 0; f <= n; f++) {
    const quiet = f < n && rms[f] < threshold;
    if (quiet && runStart < 0) runStart = f;
    if (!quiet && runStart >= 0) {
      const start = (runStart * frame) / sr;
      const end = Math.min(audio.length, f * frame) / sr;
      if (end - start >= minLenSec) out.push({ start, end });
      runStart = -1;
    }
  }
  return out;
}

/**
 * Gom các đoạn có tiếng thành từng khúc tối đa `maxSec` để đưa vào Whisper.
 * Đoạn im lặng dài bị bỏ qua vì Whisper hay "bịa" chữ trên chỗ không có tiếng.
 */
export function findVoicedChunks(audio: Float32Array, sr = ASR_SAMPLE_RATE, maxSec = 28): AudioSpan[] {
  const total = audio.length / sr;
  const silences = findSilences(audio, sr, 0.25);
  const voiced: AudioSpan[] = [];
  let cursor = 0;
  for (const s of silences) {
    if (s.start - cursor > 0.15) voiced.push({ start: cursor, end: s.start });
    cursor = s.end;
  }
  if (total - cursor > 0.15) voiced.push({ start: cursor, end: total });

  const pad = 0.2;
  const chunks: AudioSpan[] = [];
  for (const v of voiced) {
    // Một đoạn hát liền quá dài -> cắt cứng
    for (let s = v.start; s < v.end; s += maxSec - 2 * pad) {
      const piece = { start: s, end: Math.min(v.end, s + maxSec - 2 * pad) };
      const last = chunks[chunks.length - 1];
      if (last && piece.end - last.start <= maxSec - 2 * pad && piece.start - last.end < 3) {
        last.end = piece.end;
      } else {
        chunks.push(piece);
      }
    }
  }
  return chunks.map((c, i) => ({
    start: Math.max(i > 0 ? chunks[i - 1].end : 0, c.start - pad),
    end: Math.min(i + 1 < chunks.length ? chunks[i + 1].start : total, c.end + pad),
  }));
}

/** Những câu Whisper hay tự bịa ra khi không nghe rõ (học từ phụ đề video). */
export function isHallucinatedText(text: string): boolean {
  return /(subscribe|đăng ký (cho )?kênh|ghiền mì gõ|la la school|bỏ lỡ những video|cảm ơn các bạn đã (theo dõi|xem))/i.test(
    text.normalize("NFC"),
  );
}

/**
 * Gán độ chắc cho từng chữ: lấy xác suất thấp nhất trong các token ghép thành chữ đó.
 * Tiếng Việt thường bị cắt giữa byte nên phải giải mã cộng dồn.
 */
export function assignWordConfidence(
  words: string[],
  tokens: Array<{ id: number; prob: number }>,
  decode: (ids: number[]) => string,
): number[] {
  const squash = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
  let t = 0;
  let consumed = "";
  const ids: number[] = [];
  let target = "";
  let lastProb = 1;
  return words.map((word) => {
    target += squash(word);
    let min = Number.POSITIVE_INFINITY;
    while (t < tokens.length && consumed.length < target.length) {
      ids.push(tokens[t].id);
      min = Math.min(min, tokens[t].prob);
      t++;
      consumed = squash(decode(ids).replace(/\uFFFD+$/, ""));
    }
    if (Number.isFinite(min)) lastProb = min;
    return lastProb;
  });
}

function looksLikeChordToken(word: string): boolean {
  try {
    return parseChordSymbol(word) !== null;
  } catch {
    return false;
  }
}

/**
 * Chia câu theo chỗ ngắt hơi: khoảng trống giữa 2 chữ hoặc đoạn im lặng nằm giữa 2 chữ.
 * Câu dài hơn `maxWords` chữ bị tách ở chỗ nghỉ lớn nhất.
 */
export function splitWordsIntoLines(
  words: RecognizedWord[],
  silences: AudioSpan[] = [],
  maxWords = 12,
): RecognizedWord[][] {
  if (words.length === 0) return [];
  const pauseAfter = (i: number): number => {
    const a = words[i];
    const b = words[i + 1];
    let pause = Math.max(0, b.start - a.end);
    const midA = (a.start + a.end) / 2;
    const midB = (b.start + b.end) / 2;
    for (const s of silences) {
      const mid = (s.start + s.end) / 2;
      if (mid > midA && mid < midB) pause = Math.max(pause, s.end - s.start);
    }
    return pause;
  };

  let lines: RecognizedWord[][] = [];
  let cur: RecognizedWord[] = [];
  for (let i = 0; i < words.length; i++) {
    cur.push(words[i]);
    if (i + 1 >= words.length || pauseAfter(i) >= 0.5) {
      lines.push(cur);
      cur = [];
    }
  }

  const splitLong = (line: RecognizedWord[]): RecognizedWord[][] => {
    if (line.length <= maxWords) return [line];
    const offset = words.indexOf(line[0]);
    let best = Math.floor(line.length / 2);
    let bestScore = -1;
    for (let k = 3; k <= line.length - 3; k++) {
      const score = pauseAfter(offset + k - 1) - Math.abs(k - line.length / 2) * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = k;
      }
    }
    return [...splitLong(line.slice(0, best)), ...splitLong(line.slice(best))];
  };
  lines = lines.flatMap(splitLong);

  // Dòng chỉ gồm chữ trùng tên hợp âm ("Em", "A"...) sẽ bị hiểu nhầm là dòng hợp âm -> gộp vào câu kế
  for (let i = 0; i < lines.length; i++) {
    if (lines.length > 1 && lines[i].every((w) => looksLikeChordToken(w.text))) {
      if (i + 1 < lines.length) lines[i + 1] = [...lines[i], ...lines[i + 1]];
      else lines[i - 1] = [...lines[i - 1], ...lines[i]];
      lines.splice(i, 1);
      i--;
    }
  }
  return lines;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function buildTimedLines(lines: RecognizedWord[][]): TimedLyricLine[] {
  return lines.map((line, lineIndex) => {
    const words: TimedLyricWord[] = line.map((w) => ({
      text: w.text,
      start: round3(w.start),
      end: round3(Math.max(w.end, w.start + 0.05)),
      uncertain: w.confidence < UNCERTAIN_BELOW,
    }));
    return {
      lineIndex,
      plainText: words.map((w) => w.text).join(" "),
      chords: [],
      startSec: words[0].start,
      endSec: words[words.length - 1].end,
      words,
      measured: true,
    };
  });
}

/** Gắn hợp âm dò được từ file vào đúng chữ theo mốc thời gian. */
export function attachDetectedChords(lines: TimedLyricLine[], analysis: SongAnalysis): TimedLyricLine[] {
  const changes: Array<{ time: number; chord: string }> = [];
  let prev = "";
  analysis.beatChords.forEach((chord, i) => {
    const time = analysis.beatTimes[i];
    if (time === undefined || chord === prev) return;
    prev = chord;
    changes.push({ time, chord });
  });
  const tolerance = (60 / Math.max(45, analysis.tempoBpm)) * 0.6;

  return lines.map((line, li) => {
    if (line.startSec === null || line.words.length === 0) return { ...line, chords: [] };
    const from = line.startSec + tolerance;
    const nextStart = lines[li + 1]?.startSec;
    const until = nextStart != null ? nextStart + tolerance : (line.endSec ?? from) + tolerance;

    const byWord = new Map<number, string>();
    const atStart = [...changes].reverse().find((c) => c.time <= from);
    if (atStart && atStart.chord !== "N") byWord.set(0, atStart.chord);
    for (const c of changes) {
      if (c.chord === "N" || c.time <= from || c.time > until) continue;
      let best = 0;
      line.words.forEach((w, i) => {
        if (Math.abs(w.start - c.time) < Math.abs(line.words[best].start - c.time)) best = i;
      });
      // Đổi hợp âm sau chữ cuối (đoạn dạo) thì để câu sau lo
      if (c.time <= line.words[line.words.length - 1].end + tolerance) byWord.set(best, c.chord);
    }

    const chords: TimedLyricLine["chords"] = [];
    let last = "";
    for (const wordIndex of [...byWord.keys()].sort((a, b) => a - b)) {
      const chord = byWord.get(wordIndex)!;
      if (chord !== last) chords.push({ chord, wordIndex });
      last = chord;
    }
    return { ...line, chords };
  });
}

/** Dựng lại nội dung ô lời dạng `[Am]lời` từ các câu có mốc. */
export function linesToChordPro(lines: TimedLyricLine[]): string {
  return lines
    .map((line) =>
      line.words
        .map((w, i) => {
          const tags = line.chords
            .filter((c) => c.wordIndex === i)
            .map((c) => `[${c.chord}]`)
            .join("");
          return tags + w.text;
        })
        .join(" "),
    )
    .join("\n");
}

const matchKey = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Người dùng sửa ô lời -> ghép chữ mới với chữ cũ để giữ nguyên mốc thời gian.
 * Trả về null nếu lời mới gần như khác hẳn (khi đó mốc cũ không còn đúng).
 */
export function retimeEditedLines(
  oldLines: TimedLyricLine[],
  newLines: TimedLyricLine[],
): TimedLyricLine[] | null {
  const a = oldLines.flatMap((l) => (l.startSec !== null ? l.words : []));
  const b = newLines.flatMap((l) => l.words);
  if (a.length === 0 || b.length === 0 || a.length * b.length > 4_000_000) return null;

  // Khoảng cách sửa đổi (Levenshtein) theo từng chữ
  const w = b.length + 1;
  const dp = new Float64Array((a.length + 1) * w);
  for (let i = 0; i <= a.length; i++) dp[i * w] = i;
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  const ka = a.map((x) => matchKey(x.text));
  const kb = b.map((x) => matchKey(x.text));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const sub = dp[(i - 1) * w + j - 1] + (ka[i - 1] === kb[j - 1] ? 0 : 1.2);
      dp[i * w + j] = Math.min(sub, dp[(i - 1) * w + j] + 1, dp[i * w + j - 1] + 1);
    }
  }

  const timed: Array<TimedLyricWord | null> = new Array(b.length).fill(null);
  let matched = 0;
  let i = a.length;
  let j = b.length;
  while (i > 0 && j > 0) {
    const same = ka[i - 1] === kb[j - 1];
    if (dp[i * w + j] === dp[(i - 1) * w + j - 1] + (same ? 0 : 1.2)) {
      const unchanged = a[i - 1].text === b[j - 1].text;
      timed[j - 1] = {
        text: b[j - 1].text,
        start: a[i - 1].start,
        end: a[i - 1].end,
        uncertain: unchanged ? a[i - 1].uncertain : false,
      };
      if (same) matched++;
      i--;
      j--;
    } else if (dp[i * w + j] === dp[(i - 1) * w + j] + 1) {
      i--;
    } else {
      j--;
    }
  }
  if (matched < Math.min(a.length, b.length) * 0.4) return null;

  // Chữ mới thêm: chia đều vào khoảng trống giữa hai chữ có mốc
  for (let k = 0; k < timed.length; k++) {
    if (timed[k]) continue;
    let end = k;
    while (end < timed.length && !timed[end]) end++;
    const from = k > 0 ? timed[k - 1]!.end : Math.max(0, (timed[end]?.start ?? 0) - 0.3 * (end - k));
    const to = end < timed.length ? Math.max(from, timed[end]!.start) : from + 0.3 * (end - k);
    const step = (to - from) / (end - k);
    for (let m = k; m < end; m++) {
      timed[m] = { text: b[m].text, start: round3(from + (m - k) * step), end: round3(from + (m - k + 1) * step) };
    }
    k = end - 1;
  }

  let cursor = 0;
  return newLines.map((line) => {
    const words = timed.slice(cursor, cursor + line.words.length) as TimedLyricWord[];
    cursor += line.words.length;
    if (words.length === 0) return line;
    return { ...line, words, startSec: words[0].start, endSec: words[words.length - 1].end, measured: true };
  });
}

export function isMemoryError(message: string): boolean {
  return /out of memory|memory|allocation|allocate|OOM|RangeError|Array buffer|bad_alloc|Aborted\(\)/i.test(message);
}

export const MEMORY_HELP_VI =
  "Máy đã hết bộ nhớ nên không xử lý tiếp được. Bài đang làm vẫn còn nguyên. " +
  "Hãy đóng bớt tab/ứng dụng, chọn model nhỏ hơn, bật “Bỏ bước tách giọng”, dùng đoạn nhạc ngắn hơn hoặc làm trên máy tính.";
