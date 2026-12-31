/**
 * Web Worker chạy Whisper (Transformers.js) ghi lời tiếng Việt kèm mốc từng chữ.
 */

import {
  env,
  LogitsProcessor,
  LogitsProcessorList,
  pipeline,
  Tensor,
} from "@huggingface/transformers";

import {
  ASR_SAMPLE_RATE,
  assignWordConfidence,
  AudioSpan,
  findSilences,
  findVoicedChunks,
  isHallucinatedText,
  RecognizedWord,
  splitWordsIntoLines,
  timeWordsFromReference,
} from "../asr/autoLyrics";

export interface AsrModel {
  id: string;
  revision: string; // Ghim phiên bản để model trên Hugging Face đổi cũng không ảnh hưởng
  dtype: Record<string, string>;
}

export interface WhisperRequest {
  baseUrl: string;
  text: AsrModel; // model ghi chữ
  timing: AsrModel | null; // model lấy mốc từng chữ (khi model ghi chữ không có mốc)
  audio: Float32Array; // đơn kênh 16 kHz
}

export type WhisperMessage =
  | { type: "download"; loadedMb: number; totalMb: number }
  | { type: "status"; detail: string; percent: number }
  | { type: "complete"; lines: RecognizedWord[][] }
  | { type: "error"; message: string };

/** Ghi lại xác suất của token được chọn ở từng bước (giải mã tham lam). */
class ConfidenceRecorder extends LogitsProcessor {
  tokens: Array<{ id: number; prob: number }> = [];

  _call(_inputIds: bigint[][], logits: Tensor): Tensor {
    // Batch = 1 nên dữ liệu chính là một hàng điểm của toàn bộ từ vựng
    const row = logits.data as Float32Array;
    let best = 0;
    for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
    let sum = 0;
    for (let i = 0; i < row.length; i++) sum += Math.exp(row[i] - row[best]);
    this.tokens.push({ id: best, prob: 1 / sum });
    return logits;
  }
}

const post = (msg: WhisperMessage) => self.postMessage(msg);

/** Tải model, báo tổng dung lượng và tiến độ. */
async function loadAsr(model: AsrModel) {
  const files = new Map<string, { loaded: number; total: number }>();
  return pipeline("automatic-speech-recognition", model.id, {
    device: "wasm",
    revision: model.revision,
    dtype: model.dtype as never,
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== "progress" || !p.file || !p.total) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      post({ type: "download", loadedMb: loaded / 1048576, totalMb: total / 1048576 });
    },
  });
}

type Asr = Awaited<ReturnType<typeof loadAsr>>;
type TimedChunk = { text: string; timestamp: [number, number | null] };

const cleanWord = (s: string) => s.normalize("NFC").replace(/[[\]]/g, "").trim();
const isWord = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** Ghi chữ một khúc, kèm độ chắc từng chữ (và mốc thời gian nếu model có). */
async function recognize(asr: Asr, audio: Float32Array, withTimestamps: boolean) {
  const recorder = new ConfidenceRecorder();
  const processors = new LogitsProcessorList();
  processors.push(recorder);
  const out = (await asr(audio, {
    language: "vietnamese",
    task: "transcribe",
    return_timestamps: withTimestamps ? "word" : false,
    max_new_tokens: 224,
    logits_processor: processors,
  } as never)) as { text: string; chunks?: TimedChunk[] };

  const tokenizer = asr.tokenizer as unknown as {
    decode(ids: number[], o: object): string;
    all_special_ids: number[];
  };
  const special = new Set(tokenizer.all_special_ids);
  const raw: Array<{ text: string; timestamp?: TimedChunk["timestamp"] }> = withTimestamps
    ? (out.chunks ?? [])
    : out.text.split(/\s+/).filter(Boolean).map((text) => ({ text }));
  const confidence = assignWordConfidence(
    raw.map((c) => c.text.trim()),
    recorder.tokens.filter((t) => !special.has(t.id)),
    (ids) => tokenizer.decode(ids, { skip_special_tokens: true }),
  );
  const words = raw
    .map((c, k) => ({ text: cleanWord(c.text), confidence: confidence[k], timestamp: c.timestamp }))
    .filter((w) => isWord(w.text));
  return { words: isHallucinatedText(out.text) ? [] : words };
}

/** Đổi mốc trong khúc thành mốc trong cả bản thu. */
function placeInSpan(t: [number, number | null], span: AudioSpan) {
  const s = Math.min(span.end, span.start + t[0]);
  const e = Math.min(span.end, span.start + (t[1] ?? t[0] + 0.3));
  return { start: s, end: Math.max(e, s + 0.05) };
}

self.onmessage = async (event: MessageEvent<WhisperRequest>) => {
  const req = event.data;
  try {
    env.allowLocalModels = false;
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmPaths = new URL("./ort-tf/", req.baseUrl).href;
    wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

    const chunks = findVoicedChunks(req.audio);
    const slice = (c: AudioSpan) =>
      req.audio.subarray(Math.floor(c.start * ASR_SAMPLE_RATE), Math.ceil(c.end * ASR_SAMPLE_RATE));
    const progress = (label: string, i: number) =>
      post({
        type: "status",
        detail: `${label}: đoạn ${i + 1}/${chunks.length}...`,
        percent: Math.round((i / chunks.length) * 100),
      });

    post({ type: "status", detail: "Đang chuẩn bị model ghi lời...", percent: 0 });
    let asr = await loadAsr(req.text);
    const heard: Array<Awaited<ReturnType<typeof recognize>>["words"]> = [];
    for (let i = 0; i < chunks.length; i++) {
      progress("Đang ghi lời", i);
      heard.push((await recognize(asr, slice(chunks[i]), !req.timing)).words);
    }

    const words: RecognizedWord[] = [];
    if (req.timing) {
      // Bỏ model ghi chữ trước khi nạp model lấy mốc để điện thoại không phải giữ cả hai
      await asr.dispose();
      post({ type: "status", detail: "Đang chuẩn bị model lấy mốc thời gian...", percent: 0 });
      asr = await loadAsr(req.timing);
      for (let i = 0; i < chunks.length; i++) {
        if (heard[i].length === 0) continue;
        progress("Đang lấy mốc thời gian", i);
        const ref = (await recognize(asr, slice(chunks[i]), true)).words.map((w) => ({
          text: w.text,
          ...placeInSpan(w.timestamp!, chunks[i]),
        }));
        words.push(...timeWordsFromReference(heard[i], ref, chunks[i]));
      }
    } else {
      heard.forEach((list, i) => {
        for (const w of list) {
          words.push({ text: w.text, confidence: w.confidence, ...placeInSpan(w.timestamp!, chunks[i]) });
        }
      });
    }
    await asr.dispose();

    post({ type: "complete", lines: splitWordsIntoLines(words, findSilences(req.audio)) });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
  }
};
