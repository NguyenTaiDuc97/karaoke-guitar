/**
 * Gọi Google Gemini API (Gemini Neon / Gemini Helium) trực tiếp từ trình duyệt
 * bằng link YouTube công khai (file_data.file_uri) để phân tích nhịp, tốc độ (BPM),
 * tông bài hát, hợp âm từng ô nhịp và lời kèm mốc thời gian — sau đó dựng trực tiếp
 * SongAnalysis + TimedLyricLine[] để đánh lại đệm Guitar 6 dây bám sát bài gốc.
 *
 * Lưu ý bảo mật: API key do người dùng tự nhập và chỉ lưu cục bộ trong trình duyệt
 * (localStorage), gọi thẳng tới generativelanguage.googleapis.com, không gửi qua máy chủ trung gian.
 */

import { SongAnalysis, UnsupportedTimeSignatureError } from "../audio/analyzer";
import { MeasureChord } from "../audio/balladGenerator";
import { applyLineTiming, normalizeNfc, TimedLyricLine } from "../audio/chordProParser";
import { NOTE_NAMES_SHARP, parseChordSymbol } from "../audio/voicings";
import { attachDetectedChords } from "../asr/autoLyrics";

export type GeminiModelId = "gemini-4-neon" | "gemini-helium";

export const GEMINI_MODELS: Record<
  GeminiModelId,
  { id: GeminiModelId; label: string; note: string }
> = {
  "gemini-4-neon": {
    id: "gemini-4-neon",
    label: "Gemini Neon (gemini-4-neon) — phân tích nhạc sâu nhất (cần key trả phí)",
    note: "Yêu cầu API key đã bật thanh toán tại Google AI Studio.",
  },
  "gemini-helium": {
    id: "gemini-helium",
    label: "Gemini Helium (gemini-helium) — nhanh, dùng được key Miễn phí",
    note: "Hỗ trợ gói miễn phí (tối đa 8 giờ video YouTube/ngày).",
  },
};

export interface GeminiRawMeasure {
  index?: number;
  startSec?: number;
  chord?: string;
}

export interface GeminiRawLine {
  text?: string;
  startSec?: number;
  endSec?: number;
}

export interface GeminiRawSongPayload {
  title?: string;
  author?: string;
  key?: string;
  bpm?: number;
  beatsPerMeasure?: number;
  durationSec?: number;
  measures?: GeminiRawMeasure[];
  lines?: GeminiRawLine[];
}

export interface GeminiAnalyzedSong {
  title: string;
  author: string;
  analysis: SongAnalysis;
  timedLines: TimedLyricLine[];
  modelUsed: GeminiModelId;
  elapsedMs: number;
}

const GEMINI_ENDPOINT_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export function buildGeminiMusicAnalysisPrompt(): string {
  return [
    "Bạn là nhạc sĩ hòa âm guitar chuyên nghiệp. Hãy nghe thật kỹ âm thanh của bài hát trong video YouTube này từ đầu đến cuối và trả về ĐÚNG 1 đối tượng JSON hợp lệ (không thêm chữ giải thích bên ngoài).",
    "",
    "Nhiệm vụ:",
    "1. Xác định chính xác tên bài hát (title), tác giả nếu biết (author, không rõ để chuỗi rỗng).",
    "2. Đo tốc độ thực tế của bài (bpm, số thực từ 45 đến 180) và số phách mỗi ô nhịp (beatsPerMeasure: 4 cho nhịp 4/4, 3 cho nhịp 3/4, 6 cho nhịp 6/8).",
    "3. Xác định tông chính của bài (key, ví dụ: 'C', 'Am', 'G', 'Em', 'D', 'F', 'Bb', 'F#m').",
    "4. Ghi dãy hợp âm theo từng ô nhịp (measures) từ đầu bài (kể cả đoạn nhạc dạo đầu/giang tấu/kết) tới hết bài: mỗi phần tử có startSec (giây bắt đầu ô nhịp) và chord (ký hiệu chuẩn như C, Am, F, G, G7, Dm, Em, E7, Bb, F#m, C/G). Độ dài mỗi ô nhịp phải nhất quán với bpm và beatsPerMeasure.",
    "5. Ghi toàn bộ lời bài hát (lines) chuẩn tiếng Việt có dấu, chia từng câu rõ ràng, mỗi câu có startSec và endSec (tính bằng giây, chính xác theo thời điểm ca sĩ hát trong video).",
    "",
    "Định dạng JSON bắt buộc:",
    "{",
    '  "title": "Tên bài hát",',
    '  "author": "Tên nhạc sĩ hoặc rỗng",',
    '  "key": "Am",',
    '  "bpm": 76,',
    '  "beatsPerMeasure": 4,',
    '  "durationSec": 210,',
    '  "measures": [',
    '    { "startSec": 0.0, "chord": "Am" },',
    '    { "startSec": 3.16, "chord": "Dm" }',
    "  ],",
    '  "lines": [',
    '    { "startSec": 12.6, "endSec": 16.4, "text": "Câu hát thứ nhất đúng dấu tiếng Việt" }',
    "  ]",
    "}",
  ].join("\n");
}

/** Bóc tách JSON an toàn ngay cả khi model bọc markdown fence ```json ... ```. */
export function extractJsonFromModelText(rawText: string): GeminiRawSongPayload {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    throw new Error("Gemini không trả về dữ liệu JSON hợp lệ để dựng hợp âm.");
  }
  const slice = candidate.slice(firstBrace, lastBrace + 1);
  try {
    return JSON.parse(slice) as GeminiRawSongPayload;
  } catch (err) {
    throw new Error(
      `Không đọc được kết quả JSON từ Gemini (${err instanceof Error ? err.message : String(err)}). Hãy thử bấm phân tích lại.`,
    );
  }
}

function tryParseChord(raw: string) {
  try {
    return parseChordSymbol(raw);
  } catch {
    return null;
  }
}

function formatParsedChord(p: { rootPc: number; quality: string; bassPc: number | null }): string {
  const root = NOTE_NAMES_SHARP[((p.rootPc % 12) + 12) % 12];
  const bass = p.bassPc !== null ? `/${NOTE_NAMES_SHARP[((p.bassPc % 12) + 12) % 12]}` : "";
  return `${root}${p.quality}${bass}`;
}

function normalizeValidChord(raw: string | undefined, fallback: string): string {
  const cleaned = (raw || "").trim().replace(/\s+/g, "");
  if (!cleaned) return fallback;
  const parsed = tryParseChord(cleaned);
  if (parsed) return formatParsedChord(parsed);
  // Thử lược bỏ mở rộng hiếm như add9/sus2 nếu chưa có trong từ điển 84 thế bấm
  const simplified = cleaned.replace(/(add9|maj9|sus4|sus2|dim7|aug|9|11|13)$/i, "");
  const parsedSimple = tryParseChord(simplified);
  if (parsedSimple) return formatParsedChord(parsedSimple);
  return fallback;
}

function normalizeKey(raw: string | undefined, fallbackChord: string): string {
  const cleaned = (raw || "").trim().replace(/\s+/g, "");
  const p = (cleaned ? tryParseChord(cleaned) : null) || tryParseChord(fallbackChord);
  if (p) {
    const root = NOTE_NAMES_SHARP[((p.rootPc % 12) + 12) % 12];
    const isMinor = p.quality === "m" || p.quality === "m7";
    return isMinor ? `${root}m` : root;
  }
  return "C";
}

/**
 * Chuyển JSON từ Gemini thành SongAnalysis + TimedLyricLine[] chuẩn để đánh guitar 6 dây thật.
 */
export function buildSongFromGeminiPayload(
  payload: GeminiRawSongPayload,
  opts: { fallbackTitle?: string; modelUsed: GeminiModelId; elapsedMs: number },
): GeminiAnalyzedSong {
  const beatsPerMeasure = Number.isFinite(Number(payload.beatsPerMeasure))
    ? Math.round(Number(payload.beatsPerMeasure))
    : 4;

  if (beatsPerMeasure !== 4) {
    throw new UnsupportedTimeSignatureError(
      `Gemini nhận diện bài hát này là nhịp ${beatsPerMeasure}/${beatsPerMeasure === 6 ? 8 : 4}, không phải nhịp 4/4. Bản hiện tại chỉ hỗ trợ điệu Ballad 4/4 nên dừng lại để không đánh sai nhịp.`,
    );
  }

  const rawBpm = Number(payload.bpm);
  const bpm = Number.isFinite(rawBpm) ? Math.max(45, Math.min(180, Math.round(rawBpm * 2) / 2)) : 80;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;

  const rawMeasures = Array.isArray(payload.measures) ? payload.measures : [];
  const rawLines = Array.isArray(payload.lines) ? payload.lines : [];

  const firstGoodChord = normalizeValidChord(
    rawMeasures.find((m) => m.chord && tryParseChord(m.chord.trim()))?.chord,
    normalizeKey(payload.key, "C"),
  );
  const key = normalizeKey(payload.key, firstGoodChord);

  // Tính tổng thời lượng bài
  const maxMeasureTime = rawMeasures.reduce(
    (acc, m) => Math.max(acc, Number.isFinite(Number(m.startSec)) ? Number(m.startSec) + barSec : 0),
    0,
  );
  const maxLineTime = rawLines.reduce(
    (acc, l) =>
      Math.max(
        acc,
        Number.isFinite(Number(l.endSec)) ? Number(l.endSec) : Number.isFinite(Number(l.startSec)) ? Number(l.startSec) + barSec : 0,
      ),
    0,
  );
  const rawDur = Number(payload.durationSec);
  const durationSec = Math.max(
    barSec * 4,
    Number.isFinite(rawDur) && rawDur > 5 ? rawDur : 0,
    maxMeasureTime,
    maxLineTime + barSec,
  );

  // Dựng danh sách ô nhịp 4/4 liên tục, bám sát hợp âm Gemini nghe ra
  const sortedRawMeasures = rawMeasures
    .filter((m) => m && typeof m.chord === "string" && m.chord.trim().length > 0)
    .map((m, idx) => ({
      startSec:
        Number.isFinite(Number(m.startSec)) && Number(m.startSec) >= 0
          ? Number(m.startSec)
          : idx * barSec,
      chord: normalizeValidChord(m.chord, firstGoodChord),
    }))
    .sort((a, b) => a.startSec - b.startSec);

  const totalBars = Math.max(4, Math.ceil(durationSec / barSec));
  const beatTimes: number[] = [];
  const beatChords: string[] = [];
  const measures: MeasureChord[] = [];

  for (let bar = 0; bar < totalBars; bar++) {
    const startSec = Math.round(bar * barSec * 1000) / 1000;
    const endSec = Math.round((bar + 1) * barSec * 1000) / 1000;
    const midSec = (startSec + endSec) / 2;

    // Chọn hợp âm nửa đầu & nửa sau ô nhịp (nếu Gemini đánh dấu đổi hợp âm ở phách 3)
    let chord = firstGoodChord;
    let chordSecondHalf: string | null = null;
    if (sortedRawMeasures.length > 0) {
      let chosenFirst = sortedRawMeasures[0];
      for (const rm of sortedRawMeasures) {
        if (rm.startSec <= startSec + beatSec * 0.75) chosenFirst = rm;
        else break;
      }
      chord = chosenFirst.chord;

      let chosenSecond = chosenFirst;
      for (const rm of sortedRawMeasures) {
        if (rm.startSec <= midSec + beatSec * 0.75) chosenSecond = rm;
        else break;
      }
      if (chosenSecond.chord !== chord) {
        chordSecondHalf = chosenSecond.chord;
      }
    }

    const barBeats: number[] = [];
    for (let b = 0; b < 5; b++) {
      barBeats.push(Math.round((startSec + b * beatSec) * 1000) / 1000);
    }
    for (let b = 0; b < 4; b++) {
      beatTimes.push(barBeats[b]);
      beatChords.push(b >= 2 && chordSecondHalf ? chordSecondHalf : chord);
    }
    measures.push({
      barIndex: bar,
      beatTimes: barBeats,
      chord,
      chordSecondHalf,
    });
  }

  const analysis: SongAnalysis = {
    durationSec: Math.round(totalBars * barSec * 100) / 100,
    tempoBpm: bpm,
    timeSignature: "4/4",
    beatTimes,
    downbeatOffset: 0,
    key,
    beatChords,
    measures,
    meterConfidence: 0.9,
  };

  // Dựng danh sách câu lời chuẩn Unicode NFC kèm mốc thời gian từng câu/từng từ
  const cleanRawLines = rawLines
    .map((l) => ({
      text: normalizeNfc((l.text || "").trim().replace(/\s+/g, " ")),
      startSec: Number.isFinite(Number(l.startSec)) && Number(l.startSec) >= 0 ? Number(l.startSec) : null,
      endSec: Number.isFinite(Number(l.endSec)) && Number(l.endSec) >= 0 ? Number(l.endSec) : null,
    }))
    .filter((l) => l.text.length > 0);

  let timedLines: TimedLyricLine[] = cleanRawLines.map((l, idx) => {
    const words = l.text.split(/\s+/).filter(Boolean);
    const fallbackStart = Math.round(idx * barSec * 100) / 100;
    const startSec = l.startSec ?? fallbackStart;
    const nextStart = cleanRawLines[idx + 1]?.startSec ?? null;
    const rawEnd = l.endSec ?? (nextStart !== null && nextStart > startSec ? nextStart : startSec + barSec);
    const endSec = Math.max(startSec + 0.4, rawEnd);

    const baseLine: TimedLyricLine = {
      lineIndex: idx,
      plainText: l.text,
      chords: [],
      startSec: null,
      endSec: null,
      words: words.map((w) => ({ text: w, start: startSec, end: endSec })),
    };
    return applyLineTiming(baseLine, startSec, endSec);
  });

  // Gắn hợp âm thật từ lưới ô nhịp của Gemini lên đúng chữ theo mốc thời gian
  if (timedLines.length > 0) {
    timedLines = attachDetectedChords(timedLines, analysis);
  }

  return {
    title: normalizeNfc((payload.title || opts.fallbackTitle || "Bài hát từ YouTube").trim()),
    author: normalizeNfc((payload.author || "").trim()),
    analysis,
    timedLines,
    modelUsed: opts.modelUsed,
    elapsedMs: opts.elapsedMs,
  };
}

/** Gọi trực tiếp Google Gemini API để phân tích video YouTube công khai. */
export async function analyzeYoutubeWithGemini(params: {
  youtubeVideoId: string;
  apiKey: string;
  model: GeminiModelId;
  fallbackTitle?: string;
  signal?: AbortSignal;
}): Promise<GeminiAnalyzedSong> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error("Bạn chưa nhập Gemini API Key. Hãy lấy key tại Google AI Studio rồi dán vào ô trên.");
  }

  const youtubeUrl = `https://www.youtube.com/watch?v=${params.youtubeVideoId}`;
  const endpoint = `${GEMINI_ENDPOINT_BASE}/${params.model}:generateContent`;
  const t0 = performance.now();

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    signal: params.signal,
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              file_data: {
                file_uri: youtubeUrl,
              },
            },
            {
              text: buildGeminiMusicAnalysisPrompt(),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!response.ok) {
    let detail = "";
    try {
      const errJson = (await response.json()) as { error?: { message?: string; status?: string } };
      detail = errJson.error?.message || "";
    } catch {
      detail = await response.text().catch(() => "");
    }
    const lower = detail.toLowerCase();

    if (response.status === 400 && (lower.includes("api key") || lower.includes("api_key"))) {
      throw new Error("Gemini API Key không hợp lệ. Hãy kiểm tra lại key lấy từ Google AI Studio.");
    }
    if (
      params.model === "gemini-4-neon" &&
      (response.status === 403 ||
        response.status === 404 ||
        response.status === 429 ||
        lower.includes("free tier") ||
        lower.includes("billing") ||
        lower.includes("paid"))
    ) {
      throw new Error(
        `API key này chưa dùng được Gemini Neon (${detail || `HTTP ${response.status}`}). Gemini Neon cần bật thanh toán trên Google AI Studio — bạn có thể chọn "Gemini Helium (Miễn phí)" ở ô chọn model rồi bấm lại ngay!`,
      );
    }
    if (response.status === 429) {
      throw new Error("API key đang chạm giới hạn lượt gọi tạm thời. Chờ khoảng 30–60 giây rồi thử lại.");
    }
    if (lower.includes("private") || lower.includes("unavailable") || lower.includes("youtube")) {
      throw new Error(
        `Gemini không truy cập được video YouTube này (chỉ hỗ trợ video công khai). Chi tiết: ${detail || `HTTP ${response.status}`}`,
      );
    }
    throw new Error(`Lỗi gọi Gemini API (HTTP ${response.status}): ${detail || "Không rõ nguyên nhân"}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };

  const textParts = (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("\n")
    .trim();

  if (!textParts) {
    const reason = data.candidates?.[0]?.finishReason || "EMPTY";
    throw new Error(`Gemini không trả về nội dung phân tích (lý do: ${reason}). Hãy thử lại hoặc đổi model.`);
  }

  const payload = extractJsonFromModelText(textParts);
  return buildSongFromGeminiPayload(payload, {
    fallbackTitle: params.fallbackTitle,
    modelUsed: params.model,
    elapsedMs: Math.round(performance.now() - t0),
  });
}
