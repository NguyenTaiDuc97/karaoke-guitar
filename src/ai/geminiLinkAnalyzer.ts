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

export type GeminiModelId = "gemini-helium" | "gemini-3.8-flash" | "gemini-4-neon";

export const GEMINI_MODELS: Record<
  GeminiModelId,
  { id: GeminiModelId; label: string; note: string }
> = {
  "gemini-helium": {
    id: "gemini-helium",
    label: "Gemini Helium — Miễn phí, nhanh (khuyên dùng)",
    note: "Dùng được ngay với API key miễn phí (tối đa 8 giờ video YouTube/ngày).",
  },
  "gemini-3.8-flash": {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash — Miễn phí (dự phòng)",
    note: "Hỗ trợ gói miễn phí khi Helium tạm quá tải.",
  },
  "gemini-4-neon": {
    id: "gemini-4-neon",
    label: "Gemini Neon — Phân tích sâu nhất (cần key trả phí)",
    note: "Yêu cầu API key đã bật thanh toán tại Google AI Studio.",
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
  fallbackFrom?: GeminiModelId;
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

async function requestGeminiOnce(params: {
  youtubeUrl: string;
  apiKey: string;
  model: GeminiModelId;
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; status: number; detail: string }> {
  const endpoint = `${GEMINI_ENDPOINT_BASE}/${params.model}:generateContent`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": params.apiKey,
    },
    signal: params.signal,
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              file_data: {
                file_uri: params.youtubeUrl,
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
      const errJson = (await response.json()) as { error?: { message?: string } };
      detail = errJson.error?.message || "";
    } catch {
      detail = await response.text().catch(() => "");
    }
    return { ok: false, status: response.status, detail };
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };
  const text = (data.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("\n")
    .trim();
  if (!text) {
    const reason = data.candidates?.[0]?.finishReason || "EMPTY";
    return { ok: false, status: 500, detail: `EMPTY_RESPONSE (${reason})` };
  }
  return { ok: true, text };
}

/** Gọi trực tiếp Google Gemini API để phân tích video YouTube công khai (tự đổi sang model miễn phí nếu key ở Free Tier). */
export async function analyzeYoutubeWithGemini(params: {
  youtubeVideoId: string;
  apiKey: string;
  model: GeminiModelId;
  fallbackTitle?: string;
  signal?: AbortSignal;
  onFallback?: (from: GeminiModelId, to: GeminiModelId) => void;
}): Promise<GeminiAnalyzedSong> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error("Bạn chưa nhập Gemini API Key. Hãy lấy key tại Google AI Studio rồi dán vào ô trên.");
  }

  const youtubeUrl = `https://www.youtube.com/watch?v=${params.youtubeVideoId}`;
  const t0 = performance.now();

  // Chuỗi dự phòng tự động: nếu chọn Neon nhưng key ở gói Miễn phí (limit: 0) -> tự sang Helium -> 3.8 Flash
  const chain: GeminiModelId[] =
    params.model === "gemini-4-neon"
      ? ["gemini-4-neon", "gemini-helium", "gemini-3.8-flash"]
      : params.model === "gemini-helium"
        ? ["gemini-helium", "gemini-3.8-flash"]
        : ["gemini-3.8-flash", "gemini-helium"];

  let lastStatus = 0;
  let lastDetail = "";

  for (let i = 0; i < chain.length; i++) {
    const currentModel = chain[i];
    if (i > 0) {
      params.onFallback?.(chain[i - 1], currentModel);
    }

    const res = await requestGeminiOnce({
      youtubeUrl,
      apiKey,
      model: currentModel,
      signal: params.signal,
    });

    if (res.ok) {
      const payload = extractJsonFromModelText(res.text);
      const built = buildSongFromGeminiPayload(payload, {
        fallbackTitle: params.fallbackTitle,
        modelUsed: currentModel,
        elapsedMs: Math.round(performance.now() - t0),
      });
      if (currentModel !== params.model) {
        built.fallbackFrom = params.model;
      }
      return built;
    }

    lastStatus = res.status;
    lastDetail = res.detail;
    const lower = lastDetail.toLowerCase();

    // Key sai thì dừng ngay, không cần thử model khác
    if (lastStatus === 400 && (lower.includes("api key") || lower.includes("api_key"))) {
      throw new Error("Gemini API Key không hợp lệ. Hãy kiểm tra lại key lấy từ Google AI Studio.");
    }

    // Hết hạn mức / chưa hỗ trợ trên Free Tier / quá tải -> tự động thử model tiếp theo trong chuỗi
    const canFallback =
      i + 1 < chain.length &&
      (lastStatus === 429 ||
        lastStatus === 403 ||
        lastStatus === 404 ||
        lastStatus === 503 ||
        lower.includes("quota") ||
        lower.includes("free tier") ||
        lower.includes("limit: 0") ||
        lower.includes("not found"));
    if (canFallback) {
      continue;
    }
    break;
  }

  const lower = lastDetail.toLowerCase();
  if (lower.includes("limit: 0") || lower.includes("free tier") || lastStatus === 429) {
    throw new Error(
      "API key của bạn đang ở gói Miễn phí và đã hết hạn mức tạm thời hoặc chưa bật thanh toán cho model này. Hãy chờ 1 phút rồi thử lại, hoặc bật Billing (Tier 1) trong Google AI Studio để dùng Gemini Neon không giới hạn.",
    );
  }
  if (lower.includes("private") || lower.includes("unavailable") || lower.includes("youtube")) {
    throw new Error("Gemini không truy cập được video YouTube này (chỉ hỗ trợ video ở chế độ Công khai).");
  }
  const shortDetail = lastDetail.replace(/\s+/g, " ").slice(0, 160);
  throw new Error(`Không gọi được Gemini API (mã ${lastStatus}): ${shortDetail || "Vui lòng thử lại sau."}`);
}
