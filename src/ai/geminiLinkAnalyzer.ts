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

export type GeminiModelId =
  | "gemini-helium"
  | "gemini-3.8-flash"
  | "gemini-3.5-flash-lite"
  | "gemini-4-neon";

export const GEMINI_MODELS: Record<
  GeminiModelId,
  { id: GeminiModelId; label: string; note: string }
> = {
  "gemini-helium": {
    id: "gemini-helium",
    label: "Gemini Helium — Miễn phí, cân bằng tốc độ & độ chuẩn",
    note: "Dùng được ngay với API key miễn phí (tối đa 8 giờ video YouTube/ngày).",
  },
  "gemini-3.5-flash-lite": {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite — Siêu nhanh, Miễn phí",
    note: "Phản hồi nhanh nhất trên gói miễn phí (chỉ khoảng 8–20 giây).",
  },
  "gemini-3.8-flash": {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash — Miễn phí (dự phòng)",
    note: "Hỗ trợ gói miễn phí khi Helium tạm bận.",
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
  firstBarSec?: number;
  barChords?: string[];
  measures?: GeminiRawMeasure[];
  lines?: Array<GeminiRawLine | [number, number, string]>;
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
    "Nghe âm thanh bài hát trong video YouTube này và trả về DUY NHẤT 1 JSON gọn (không giải thích thêm).",
    "Yêu cầu:",
    "- title: tên bài hát; author: tác giả (hoặc rỗng).",
    "- key: tông chính (C, Am, G, Em, D, F, Bb, F#m...).",
    "- bpm: tốc độ thực tế (45..180); beatsPerMeasure: 4 (nhịp 4/4), 3 (3/4) hoặc 6 (6/8).",
    "- durationSec: tổng thời lượng bài (giây); firstBarSec: giây bắt đầu ô nhịp đầu tiên.",
    '- barChords: mảng hợp âm từng ô nhịp từ đầu đến hết bài (kể cả intro/giang tấu/outro), mỗi phần tử là 1 chuỗi chuẩn như "Am", "F", "C", "G", "G7", "Dm".',
    '- lines: mảng lời tiếng Việt có dấu chuẩn, mỗi câu là mảng 3 phần tử [startSec, endSec, "câu hát"].',
    "Mẫu JSON:",
    '{"title":"Tên bài","author":"","key":"Am","bpm":76,"beatsPerMeasure":4,"durationSec":210,"firstBarSec":0.4,"barChords":["Am","Dm","G","C"],"lines":[[12.5,16.2,"Câu hát thứ nhất"]]}',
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

  const firstBarSec =
    Number.isFinite(Number(payload.firstBarSec)) && Number(payload.firstBarSec) >= 0
      ? Number(payload.firstBarSec)
      : 0;

  const rawMeasures: GeminiRawMeasure[] =
    Array.isArray(payload.measures) && payload.measures.length > 0
      ? payload.measures
      : Array.isArray(payload.barChords)
        ? payload.barChords.map((chord, idx) => ({
            index: idx,
            startSec: Math.round((firstBarSec + idx * barSec) * 1000) / 1000,
            chord: typeof chord === "string" ? chord : "",
          }))
        : [];

  const rawLines: GeminiRawLine[] = Array.isArray(payload.lines)
    ? payload.lines.map((item) => {
        if (Array.isArray(item)) {
          return {
            startSec: Number(item[0]),
            endSec: Number(item[1]),
            text: typeof item[2] === "string" ? item[2] : "",
          };
        }
        return item || {};
      })
    : [];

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
          : firstBarSec + idx * barSec,
      chord: normalizeValidChord(m.chord, firstGoodChord),
    }))
    .sort((a, b) => a.startSec - b.startSec);

  const totalBars = Math.max(4, Math.ceil(Math.max(0, durationSec - firstBarSec) / barSec));
  const beatTimes: number[] = [];
  const beatChords: string[] = [];
  const measures: MeasureChord[] = [];

  for (let bar = 0; bar < totalBars; bar++) {
    const startSec = Math.round((firstBarSec + bar * barSec) * 1000) / 1000;
    const endSec = Math.round((firstBarSec + (bar + 1) * barSec) * 1000) / 1000;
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
    durationSec: Math.round((firstBarSec + totalBars * barSec) * 1000) / 100,
    tempoBpm: bpm,
    timeSignature: "4/4",
    beatTimes,
    downbeatOffset: firstBarSec,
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

/** Đọc toàn bộ luồng SSE từ streamGenerateContent?alt=sse và ghép lại phần text trả lời (bỏ qua thought parts). */
async function readGeminiSseStream(
  response: Response,
  onChars?: (chars: number) => void,
): Promise<string> {
  if (!response.body) {
    // Dự phòng nếu trình duyệt không hỗ trợ ReadableStream
    const raw = await response.text();
    return extractTextFromSseBuffer(raw);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullText = "";

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const jsonStr = trimmed.slice(5).trim();
    if (!jsonStr || jsonStr === "[DONE]") return;
    try {
      const obj = JSON.parse(jsonStr) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = obj.candidates?.[0]?.content?.parts || [];
      for (const p of parts) {
        if (p.thought) continue;
        if (typeof p.text === "string" && p.text.length > 0) {
          fullText += p.text;
          onChars?.(fullText.length);
        }
      }
    } catch {
      // Bỏ qua mảnh SSE chưa đầy đủ
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      processLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) {
    processLine(buffer);
  }
  return fullText.trim();
}

export function extractTextFromSseBuffer(raw: string): string {
  let out = "";
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const jsonStr = trimmed.slice(5).trim();
    if (!jsonStr || jsonStr === "[DONE]") continue;
    try {
      const obj = JSON.parse(jsonStr) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      for (const p of obj.candidates?.[0]?.content?.parts || []) {
        if (!p.thought && typeof p.text === "string") out += p.text;
      }
    } catch {
      // ignore
    }
  }
  return out.trim();
}

async function requestGeminiOnce(params: {
  youtubeUrl: string;
  apiKey: string;
  model: GeminiModelId;
  signal?: AbortSignal;
  fastHints?: boolean;
  onChars?: (chars: number) => void;
}): Promise<
  | { ok: true; text: string }
  | { ok: false; status: number; detail: string; timedOut?: boolean; networkError?: boolean }
> {
  // Dùng streamGenerateContent?alt=sse để iOS Safari nhận dữ liệu liên tục, không bị cắt kết nối 60s ("Load failed")!
  const endpoint = `${GEMINI_ENDPOINT_BASE}/${params.model}:streamGenerateContent?alt=sse`;

  // Timeout riêng 75s cho mỗi model để không bị treo vô hạn trên mạng di động
  const localAbort = new AbortController();
  let timedOut = false;
  const onParentAbort = () => localAbort.abort();
  params.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true;
    localAbort.abort();
  }, 75_000);

  const filePart: Record<string, unknown> = {
    file_data: {
      file_uri: params.youtubeUrl,
    },
  };
  const generationConfig: Record<string, unknown> = {
    temperature: 0.1,
    responseMimeType: "application/json",
  };

  if (params.fastHints) {
    // Giảm 90% hình ảnh MV thừa (chỉ lấy 1 khung hình mỗi 10 giây), giữ nguyên 100% âm thanh bài hát!
    filePart.video_metadata = { fps: 0.1 };
    if (params.model !== "gemini-3.5-flash-lite") {
      generationConfig.thinkingConfig = { thinkingLevel: "LOW" };
    }
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": params.apiKey,
      },
      signal: localAbort.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              filePart,
              {
                text: buildGeminiMusicAnalysisPrompt(),
              },
            ],
          },
        ],
        generationConfig,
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
      const lower = detail.toLowerCase();
      if (
        params.fastHints &&
        response.status === 400 &&
        !lower.includes("api key") &&
        !lower.includes("api_key") &&
        (lower.includes("thinking") ||
          lower.includes("video_metadata") ||
          lower.includes("fps") ||
          lower.includes("unknown name"))
      ) {
        globalThis.clearTimeout(timeoutId);
        params.signal?.removeEventListener("abort", onParentAbort);
        return requestGeminiOnce({ ...params, fastHints: false });
      }
      return { ok: false, status: response.status, detail };
    }

    const text = await readGeminiSseStream(response, params.onChars);
    if (!text) {
      return { ok: false, status: 500, detail: "EMPTY_STREAM_RESPONSE" };
    }
    return { ok: true, text };
  } catch (err) {
    if (timedOut) {
      return { ok: false, status: 408, detail: "TIMEOUT_75S", timedOut: true };
    }
    // Nếu người dùng tự bấm Hủy thì giữ nguyên AbortError
    if (params.signal?.aborted) {
      throw err;
    }
    // Safari iOS ném "TypeError: Load failed", Chrome ném "Failed to fetch" khi mạng ngắt hoặc server đợi lâu
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 0, detail: msg, networkError: true };
  } finally {
    globalThis.clearTimeout(timeoutId);
    params.signal?.removeEventListener("abort", onParentAbort);
  }
}

/** Gọi trực tiếp Google Gemini API để phân tích video YouTube công khai (tự đổi sang model miễn phí/nhanh hơn nếu bị giới hạn hoặc chậm). */
export async function analyzeYoutubeWithGemini(params: {
  youtubeVideoId: string;
  apiKey: string;
  model: GeminiModelId;
  fallbackTitle?: string;
  signal?: AbortSignal;
  onChars?: (chars: number, model: GeminiModelId) => void;
  onFallback?: (from: GeminiModelId, to: GeminiModelId, reason: "free_tier" | "slow") => void;
}): Promise<GeminiAnalyzedSong> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error("Bạn chưa nhập Gemini API Key. Hãy lấy key tại Google AI Studio rồi dán vào ô trên.");
  }

  const youtubeUrl = `https://www.youtube.com/watch?v=${params.youtubeVideoId}`;
  const t0 = performance.now();

  const chain: GeminiModelId[] =
    params.model === "gemini-4-neon"
      ? ["gemini-4-neon", "gemini-helium", "gemini-3.5-flash-lite", "gemini-3.8-flash"]
      : params.model === "gemini-helium"
        ? ["gemini-helium", "gemini-3.5-flash-lite", "gemini-3.8-flash"]
        : params.model === "gemini-3.5-flash-lite"
          ? ["gemini-3.5-flash-lite", "gemini-helium", "gemini-3.8-flash"]
          : ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-helium"];

  let lastStatus = 0;
  let lastDetail = "";
  let lastWasNetwork = false;

  for (let i = 0; i < chain.length; i++) {
    const currentModel = chain[i];

    const res = await requestGeminiOnce({
      youtubeUrl,
      apiKey,
      model: currentModel,
      signal: params.signal,
      fastHints: true,
      onChars: (chars) => params.onChars?.(chars, currentModel),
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
    lastWasNetwork = Boolean(res.networkError);
    const lower = lastDetail.toLowerCase();

    if (lastStatus === 400 && (lower.includes("api key") || lower.includes("api_key"))) {
      throw new Error("Gemini API Key không hợp lệ. Hãy kiểm tra lại key lấy từ Google AI Studio.");
    }

    const canFallback =
      i + 1 < chain.length &&
      (res.timedOut ||
        res.networkError ||
        lastStatus === 408 ||
        lastStatus === 429 ||
        lastStatus === 403 ||
        lastStatus === 404 ||
        lastStatus === 503 ||
        lower.includes("quota") ||
        lower.includes("free tier") ||
        lower.includes("limit: 0") ||
        lower.includes("not found"));
    if (canFallback) {
      params.onFallback?.(
        currentModel,
        chain[i + 1],
        res.timedOut || res.networkError ? "slow" : "free_tier",
      );
      continue;
    }
    break;
  }

  const lower = lastDetail.toLowerCase();
  if (lastWasNetwork || lastStatus === 408 || lower.includes("timeout") || lower.includes("load failed")) {
    throw new Error(
      'Kết nối tới Google Gemini bị ngắt vì chờ quá lâu hoặc mạng điện thoại chập chờn. Hãy chọn model "Gemini 3.5 Flash-Lite — Siêu nhanh" rồi bấm chạy lại (giữ màn hình điện thoại sáng trong lúc chạy).',
    );
  }
  if (lower.includes("limit: 0") || lower.includes("free tier") || lastStatus === 429) {
    throw new Error(
      "API key của bạn đang ở gói Miễn phí và đã hết hạn mức tạm thời hoặc chưa bật thanh toán cho model này. Hãy chờ 1 phút rồi thử lại, hoặc bật Billing (Tier 1) trong Google AI Studio.",
    );
  }
  if (lower.includes("private") || lower.includes("unavailable") || lower.includes("youtube")) {
    throw new Error("Gemini không truy cập được video YouTube này (chỉ hỗ trợ video ở chế độ Công khai).");
  }
  const shortDetail = lastDetail.replace(/\s+/g, " ").slice(0, 160);
  throw new Error(`Không gọi được Gemini API (mã ${lastStatus}): ${shortDetail || "Vui lòng thử lại sau."}`);
}
