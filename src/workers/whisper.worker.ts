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
  findSilences,
  findVoicedChunks,
  isHallucinatedText,
  RecognizedWord,
  splitWordsIntoLines,
} from "../asr/autoLyrics";

export interface WhisperRequest {
  baseUrl: string;
  modelId: string;
  dtype: Record<string, string>;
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

self.onmessage = async (event: MessageEvent<WhisperRequest>) => {
  const req = event.data;
  try {
    env.allowLocalModels = false;
    const wasm = env.backends.onnx.wasm!;
    wasm.wasmPaths = new URL("./ort-tf/", req.baseUrl).href;
    wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

    const files = new Map<string, { loaded: number; total: number }>();
    post({ type: "status", detail: "Đang chuẩn bị Whisper...", percent: 0 });
    const asr = await pipeline("automatic-speech-recognition", req.modelId, {
      device: "wasm",
      dtype: req.dtype as never,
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

    const chunks = findVoicedChunks(req.audio);
    const words: RecognizedWord[] = [];
    for (let i = 0; i < chunks.length; i++) {
      post({
        type: "status",
        detail: `Đang ghi lời: đoạn ${i + 1}/${chunks.length}...`,
        percent: Math.round((i / chunks.length) * 100),
      });
      const { start, end } = chunks[i];
      const audio = req.audio.subarray(Math.floor(start * ASR_SAMPLE_RATE), Math.ceil(end * ASR_SAMPLE_RATE));
      const recorder = new ConfidenceRecorder();
      const processors = new LogitsProcessorList();
      processors.push(recorder);
      const out = (await asr(audio, {
        language: "vietnamese",
        task: "transcribe",
        return_timestamps: "word",
        max_new_tokens: 224,
        logits_processor: processors,
      } as never)) as { text: string; chunks?: Array<{ text: string; timestamp: [number, number | null] }> };

      if (isHallucinatedText(out.text)) continue;
      const raw = (out.chunks ?? []).map((c) => ({ ...c, text: c.text.normalize("NFC").trim() }));
      const tokenizer = asr.tokenizer as unknown as {
        decode(ids: number[], o: object): string;
        all_special_ids: number[];
      };
      const special = new Set(tokenizer.all_special_ids);
      const confidence = assignWordConfidence(
        raw.map((c) => c.text),
        recorder.tokens.filter((t) => !special.has(t.id)),
        (ids) => tokenizer.decode(ids, { skip_special_tokens: true }),
      );

      raw.forEach((c, k) => {
        const text = c.text.replace(/[[\]]/g, "").trim();
        if (!/[\p{L}\p{N}]/u.test(text)) return;
        const s = start + c.timestamp[0];
        const e = Math.min(end, start + (c.timestamp[1] ?? c.timestamp[0] + 0.3));
        words.push({ text, start: Math.min(s, end), end: Math.max(e, s + 0.05), confidence: confidence[k] });
      });
    }

    post({ type: "complete", lines: splitWordsIntoLines(words, findSilences(req.audio)) });
  } catch (err) {
    post({ type: "error", message: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
  }
};
