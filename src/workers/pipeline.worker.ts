/**
 * Web Worker chạy toàn bộ phần nặng (tải model Demucs ONNX, tách giọng, dò nhịp 4/4 & hợp âm)
 * để giao diện trình duyệt luôn mượt, không bị đơ.
 */

import * as ort from "onnxruntime-web";
import { CONSTANTS, DemucsProcessor } from "demucs-web";

import { DEMUCS_MODELS, fetchOrLoadCachedModel, ModelSpec } from "../ai/modelCache";
import { analyzeAccompanimentPcm, SongAnalysis } from "../audio/analyzer";

export interface WorkerRequest {
  type: "run_stage1";
  baseUrl: string;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  skipDemucs?: boolean;
  prebuiltVocalsMono?: Float32Array;
  /** "Tự lấy lời": tách từng khúc 60s cho nhẹ RAM, không dừng khi bài không phải 4/4. */
  lyricsMode?: boolean;
}

export interface BackendCapabilities {
  provider: "webgpu" | "wasm";
  shaderF16: boolean;
  crossOriginIsolated: boolean;
  wasmThreads: number;
  modelSpec: ModelSpec;
  backendLabelVi: string;
  warningVi: string | null;
}

export interface PerformanceMetrics {
  backendLabel: string;
  modelLabel: string;
  modelSizeMb: number;
  modelFromCache: boolean;
  modelLoadMs: number;
  separationMs: number;
  analysisMs: number;
  workerPeakHeapMb: number | null;
  crossOriginIsolated: boolean;
  wasmThreads: number;
  audioDurationSec: number;
  segmentsProcessed: number;
}

export type WorkerMessage =
  | {
      type: "capabilities";
      capabilities: BackendCapabilities;
    }
  | {
      type: "progress";
      stage: "download" | "load_model" | "separate" | "analyze";
      percent: number;
      detail: string;
      loadedMb?: number;
      totalMb?: number;
      heapMb?: number | null;
    }
  | {
      type: "complete";
      analysis: SongAnalysis;
      vocalsMono: Float32Array;
      sampleRate: number;
      metrics: PerformanceMetrics;
    }
  | {
      type: "lyrics_complete";
      analysis: SongAnalysis | null;
      vocalsMono: Float32Array;
      sampleRate: number;
    }
  | {
      type: "error";
      message: string;
      stage: string;
    };

let cachedProcessor: DemucsProcessor | null = null;
let cachedModelId: string | null = null;
let cachedCapabilities: BackendCapabilities | null = null;
// Khi tách theo khúc, quy tiến độ của từng khúc về tiến độ cả bài
let chunkIndex = 0;
let chunkCount = 1;

function readHeapMb(): number | null {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  };
  if (perf.memory && typeof perf.memory.usedJSHeapSize === "number") {
    return Math.round((perf.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
  }
  return null;
}

async function detectCapabilities(): Promise<BackendCapabilities> {
  if (cachedCapabilities) return cachedCapabilities;

  const isolated = Boolean(self.crossOriginIsolated);
  const hwThreads = typeof navigator !== "undefined" && navigator.hardwareConcurrency
    ? navigator.hardwareConcurrency
    : 2;
  const wasmThreads = isolated ? Math.max(1, Math.min(4, hwThreads)) : 1;

  let hasWebGpu = false;
  let hasF16 = false;
  try {
    const navGpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    if (navGpu) {
      const adapter = await navGpu.requestAdapter();
      if (adapter) {
        hasWebGpu = true;
        hasF16 = adapter.features?.has("shader-f16") ?? false;
      }
    }
  } catch {
    hasWebGpu = false;
  }

  if (hasWebGpu) {
    const modelSpec = hasF16 ? DEMUCS_MODELS["htdemucs-fp16"] : DEMUCS_MODELS["htdemucs-fp32"];
    cachedCapabilities = {
      provider: "webgpu",
      shaderF16: hasF16,
      crossOriginIsolated: isolated,
      wasmThreads,
      modelSpec,
      backendLabelVi: hasF16 ? "WebGPU (FP16 tăng tốc GPU)" : "WebGPU (FP32 GPU)",
      warningVi: null,
    };
  } else {
    cachedCapabilities = {
      provider: "wasm",
      shaderF16: false,
      crossOriginIsolated: isolated,
      wasmThreads,
      modelSpec: DEMUCS_MODELS["htdemucs-fp32"],
      backendLabelVi: isolated
        ? `WASM CPU (${wasmThreads} luồng)`
        : "WASM CPU (1 luồng — không có COOP/COEP)",
      warningVi:
        "Trình duyệt không hỗ trợ WebGPU nên đang chạy bằng WASM CPU — bước tách giọng sẽ chậm đáng kể (có thể mất vài phút). Hãy dùng Chrome hoặc Edge bản mới có bật tăng tốc phần cứng để chạy nhanh hơn.",
    };
  }

  return cachedCapabilities;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (req.type !== "run_stage1") return;

  let currentStage = "init";
  let peakHeap = readHeapMb();
  const trackHeap = () => {
    const cur = readHeapMb();
    if (cur !== null && (peakHeap === null || cur > peakHeap)) peakHeap = cur;
    return cur;
  };

  try {
    const caps = await detectCapabilities();
    self.postMessage({ type: "capabilities", capabilities: caps } satisfies WorkerMessage);

    // Cấu hình đường dẫn WASM cùng nguồn (./ort/) để chạy ổn định trên GitHub Pages kể cả khi có COEP
    ort.env.wasm.wasmPaths = new URL("./ort/", req.baseUrl).href;
    ort.env.wasm.numThreads = caps.wasmThreads;
    ort.env.wasm.simd = true;

    const totalSamples = req.left.length;
    const audioDurationSec = totalSamples / req.sampleRate;

    let modelLoadMs = 0;
    let separationMs = 0;
    let modelSizeMb = 0;
    let modelFromCache = true;
    let segmentsProcessed = 0;
    let vocalsMono: Float32Array;
    let accMono: Float32Array;

    if (req.skipDemucs) {
      // Chế độ thử nhanh không chạy Demucs (chỉ dùng khi người dùng chọn kiểm thử nhanh phần phân tích)
      accMono = new Float32Array(totalSamples);
      for (let i = 0; i < totalSamples; i++) {
        accMono[i] = 0.5 * (req.left[i] + req.right[i]);
      }
      vocalsMono = req.prebuiltVocalsMono ?? new Float32Array(totalSamples);
    } else {
      // 1. Tải (hoặc lấy từ Cache trình duyệt) và khởi tạo session Demucs ONNX
      currentStage = "download";
      const tModelStart = performance.now();

      if (!cachedProcessor || cachedModelId !== caps.modelSpec.id) {
        const fetched = await fetchOrLoadCachedModel(caps.modelSpec, (p) => {
          const loadedMb = Math.round((p.loadedBytes / (1024 * 1024)) * 10) / 10;
          const totalMb = Math.round((p.totalBytes / (1024 * 1024)) * 10) / 10;
          self.postMessage({
            type: "progress",
            stage: "download",
            percent: p.percent,
            detail: p.fromCache
              ? `Đã nạp model từ bộ nhớ trình duyệt (${totalMb} MB)`
              : `Đang tải model tách giọng: ${loadedMb} / ${totalMb} MB (${p.percent}%)`,
            loadedMb,
            totalMb,
            heapMb: trackHeap(),
          } satisfies WorkerMessage);
        });
        modelFromCache = fetched.fromCache;
        modelSizeMb = Math.round((fetched.sizeBytes / (1024 * 1024)) * 10) / 10;

        currentStage = "load_model";
        self.postMessage({
          type: "progress",
          stage: "load_model",
          percent: 100,
          detail: `Đang nạp model AI vào ${caps.backendLabelVi}...`,
          heapMb: trackHeap(),
        } satisfies WorkerMessage);

        let activeProvider: "webgpu" | "wasm" = caps.provider;
        const makeProcessor = (providers: string[]) =>
          new DemucsProcessor({
            ort,
            sessionOptions: {
              executionProviders: providers,
              graphOptimizationLevel: "basic",
            },
            onProgress: (info: { progress: number; currentSegment: number; totalSegments: number }) => {
              segmentsProcessed = info.currentSegment;
              const pct = Math.min(99, Math.max(1, Math.round(((chunkIndex + info.progress) / chunkCount) * 100)));
              self.postMessage({
                type: "progress",
                stage: "separate",
                percent: pct,
                detail:
                  chunkCount > 1
                    ? `Đang tách giọng hát (${activeProvider.toUpperCase()}): khúc ${chunkIndex + 1}/${chunkCount} (${pct}%)`
                    : `Đang tách giọng hát (${activeProvider.toUpperCase()}): đoạn ${info.currentSegment}/${Math.max(1, info.totalSegments)} (${pct}%)`,
                heapMb: trackHeap(),
              } satisfies WorkerMessage);
            },
          });

        let proc = makeProcessor(caps.provider === "webgpu" ? ["webgpu", "wasm"] : ["wasm"]);
        try {
          await proc.loadModel(fetched.buffer);
        } catch (webgpuErr) {
          // Nếu WebGPU FP16 lỗi driver trên máy người dùng -> tự lùi sang FP32 WASM rõ ràng
          if (caps.provider === "webgpu") {
            activeProvider = "wasm";
            caps.provider = "wasm";
            caps.backendLabelVi = `WASM CPU (${caps.wasmThreads} luồng — dự phòng sau lỗi WebGPU)`;
            caps.warningVi = `WebGPU gặp lỗi trên trình duyệt này (${String(webgpuErr).slice(0, 120)}). Đã tự chuyển sang WASM CPU (sẽ chậm hơn).`;
            self.postMessage({ type: "capabilities", capabilities: caps } satisfies WorkerMessage);

            const fp32 = await fetchOrLoadCachedModel(DEMUCS_MODELS["htdemucs-fp32"], (p) => {
              const loadedMb = Math.round((p.loadedBytes / (1024 * 1024)) * 10) / 10;
              const totalMb = Math.round((p.totalBytes / (1024 * 1024)) * 10) / 10;
              self.postMessage({
                type: "progress",
                stage: "download",
                percent: p.percent,
                detail: `Đang tải bản dự phòng FP32: ${loadedMb} / ${totalMb} MB (${p.percent}%)`,
                loadedMb,
                totalMb,
                heapMb: trackHeap(),
              } satisfies WorkerMessage);
            });
            modelSizeMb = Math.round((fp32.sizeBytes / (1024 * 1024)) * 10) / 10;
            proc = makeProcessor(["wasm"]);
            await proc.loadModel(fp32.buffer);
            caps.modelSpec = DEMUCS_MODELS["htdemucs-fp32"];
          } else {
            throw webgpuErr;
          }
        }
        cachedProcessor = proc;
        cachedModelId = caps.modelSpec.id;
      } else {
        modelSizeMb = caps.modelSpec.approxMb;
        modelFromCache = true;
      }
      modelLoadMs = Math.round(performance.now() - tModelStart);

      // 2. Tách giọng bằng Demucs ONNX (đệm an toàn nếu clip ngắn hơn 1 segment 7.8s)
      currentStage = "separate";
      const tSepStart = performance.now();
      const minSamples = CONSTANTS.TRAINING_SAMPLES;

      // Gom phần nhạc không lời = drums + bass + other, và giọng = vocals (cắt đúng độ dài gốc)
      vocalsMono = new Float32Array(totalSamples);
      accMono = new Float32Array(totalSamples);
      const step = req.lyricsMode ? 60 * req.sampleRate : totalSamples;
      const overlap = req.lyricsMode ? req.sampleRate : 0;
      chunkCount = Math.max(1, Math.ceil(totalSamples / step));

      for (chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++) {
        const keepFrom = chunkIndex * step;
        const keepTo = Math.min(totalSamples, keepFrom + step);
        const from = Math.max(0, keepFrom - overlap);
        const to = Math.min(totalSamples, keepTo + overlap);
        let inLeft = req.left.subarray(from, to);
        let inRight = req.right.subarray(from, to);
        if (inLeft.length < minSamples) {
          const l = new Float32Array(minSamples);
          const r = new Float32Array(minSamples);
          l.set(inLeft);
          r.set(inRight);
          inLeft = l;
          inRight = r;
        }

        const stems = await cachedProcessor.separate(inLeft, inRight);
        trackHeap();
        for (let i = keepFrom; i < keepTo; i++) {
          const k = i - from;
          vocalsMono[i] = 0.5 * (stems.vocals.left[k] + stems.vocals.right[k]);
          const d = 0.5 * (stems.drums.left[k] + stems.drums.right[k]);
          const b = 0.5 * (stems.bass.left[k] + stems.bass.right[k]);
          const o = 0.5 * (stems.other.left[k] + stems.other.right[k]);
          accMono[i] = d + b + o;
        }
      }
      chunkIndex = 0;
      chunkCount = 1;
      separationMs = Math.round(performance.now() - tSepStart);
    }

    // 3. Phân tích nhịp, kiểm tra nhịp 4/4, dò tông và hợp âm bằng JavaScript thuần
    currentStage = "analyze";
    self.postMessage({
      type: "progress",
      stage: "analyze",
      percent: 50,
      detail: "Đang dò nhịp 4/4, tông bài hát và nhận diện hợp âm (Chroma + Viterbi)...",
      heapMb: trackHeap(),
    } satisfies WorkerMessage);

    if (req.lyricsMode) {
      let detected: SongAnalysis | null = null;
      // Sau khi tách mà gần như không còn nhạc đệm (hát chay) thì không có hợp âm/tông/BPM để dò
      let accPower = 0;
      let vocalPower = 0;
      for (let i = 0; i < totalSamples; i++) {
        accPower += accMono[i] * accMono[i];
        vocalPower += vocalsMono[i] * vocalsMono[i];
      }
      const hasAccompaniment = req.skipDemucs || accPower > vocalPower * 0.01;
      try {
        if (hasAccompaniment) detected = analyzeAccompanimentPcm(accMono, req.sampleRate, { enforce44: false });
      } catch {
        detected = null; // Đoạn quá ngắn/không có phách: vẫn trả giọng để ghi lời
      }
      self.postMessage(
        { type: "lyrics_complete", analysis: detected, vocalsMono, sampleRate: req.sampleRate } satisfies WorkerMessage,
        [vocalsMono.buffer],
      );
      return;
    }

    const tAnStart = performance.now();
    const analysis = analyzeAccompanimentPcm(accMono, req.sampleRate, { enforce44: true });
    const analysisMs = Math.round(performance.now() - tAnStart);
    trackHeap();

    const metrics: PerformanceMetrics = {
      backendLabel: req.skipDemucs ? "Bỏ qua Demucs (chỉ test phân tích)" : caps.backendLabelVi,
      modelLabel: req.skipDemucs ? "Không dùng" : caps.modelSpec.label,
      modelSizeMb,
      modelFromCache,
      modelLoadMs,
      separationMs,
      analysisMs,
      workerPeakHeapMb: peakHeap,
      crossOriginIsolated: caps.crossOriginIsolated,
      wasmThreads: caps.wasmThreads,
      audioDurationSec: Math.round(audioDurationSec * 100) / 100,
      segmentsProcessed: Math.max(1, segmentsProcessed),
    };

    self.postMessage(
      {
        type: "complete",
        analysis,
        vocalsMono,
        sampleRate: req.sampleRate,
        metrics,
      } satisfies WorkerMessage,
      [vocalsMono.buffer],
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    self.postMessage({
      type: "error",
      message: msg,
      stage: currentStage,
    } satisfies WorkerMessage);
  }
};
