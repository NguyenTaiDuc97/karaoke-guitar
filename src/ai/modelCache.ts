/**
 * Tải model ONNX từ nguồn chính thức kèm tiến độ MB/% và lưu bền vững trong Cache API của trình duyệt.
 */

export const MODEL_CACHE_NAME = "karaoke-guitar-models-v1";

export interface ModelSpec {
  id: "htdemucs-fp16" | "htdemucs-fp32";
  label: string;
  url: string;
  approxMb: number;
  license: string;
}

export const DEMUCS_MODELS: Record<ModelSpec["id"], ModelSpec> = {
  "htdemucs-fp16": {
    id: "htdemucs-fp16",
    label: "HTDemucs FP16 (WebGPU nhanh, ~88 MB)",
    url: "https://huggingface.co/kreiners/htdemucs-fp16-web-onnx/resolve/main/htdemucs_fp16.onnx",
    approxMb: 87.5,
    license: "MIT",
  },
  "htdemucs-fp32": {
    id: "htdemucs-fp32",
    label: "HTDemucs FP32 (Tương thích rộng, ~172 MB)",
    url: "https://huggingface.co/timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx",
    approxMb: 172.2,
    license: "MIT",
  },
};

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  fromCache: boolean;
}

export async function fetchOrLoadCachedModel(
  spec: ModelSpec,
  onProgress: (p: DownloadProgress) => void,
): Promise<{ buffer: ArrayBuffer; fromCache: boolean; sizeBytes: number }> {
  const canCache = typeof caches !== "undefined";

  if (canCache) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(spec.url);
      if (cached && cached.ok) {
        const buffer = await cached.arrayBuffer();
        onProgress({
          loadedBytes: buffer.byteLength,
          totalBytes: buffer.byteLength,
          percent: 100,
          fromCache: true,
        });
        return { buffer, fromCache: true, sizeBytes: buffer.byteLength };
      }
    } catch {
      // Cache API có thể bị hạn chế ở tab ẩn danh — vẫn tải trực tiếp bình thường
    }
  }

  const response = await fetch(spec.url, { mode: "cors", credentials: "omit" });
  if (!response.ok) {
    throw new Error(`Không tải được model AI (${spec.label}): HTTP ${response.status}`);
  }

  const totalBytes =
    parseInt(response.headers.get("Content-Length") || "0", 10) ||
    Math.round(spec.approxMb * 1024 * 1024);

  let combined: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loadedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;
        onProgress({
          loadedBytes,
          totalBytes: Math.max(totalBytes, loadedBytes),
          percent: Math.min(99, Math.round((loadedBytes / Math.max(1, totalBytes)) * 100)),
          fromCache: false,
        });
      }
    }

    combined = new Uint8Array(loadedBytes);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    const ab = await response.arrayBuffer();
    combined = new Uint8Array(ab);
  }

  onProgress({
    loadedBytes: combined.byteLength,
    totalBytes: combined.byteLength,
    percent: 100,
    fromCache: false,
  });

  // Lưu vào Cache API của trình duyệt để lần sau mở link không phải tải lại
  if (canCache) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cacheResp = new Response(combined.slice().buffer, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(combined.byteLength),
        },
      });
      await cache.put(spec.url, cacheResp);
    } catch {
      // Bỏ qua nếu vượt hạn mức lưu trữ trình duyệt
    }
  }

  return { buffer: combined.buffer, fromCache: false, sizeBytes: combined.byteLength };
}

export async function getCachedModelsSummary(): Promise<Array<{ id: string; sizeMb: number }>> {
  if (typeof caches === "undefined") return [];
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const out: Array<{ id: string; sizeMb: number }> = [];
    for (const spec of Object.values(DEMUCS_MODELS)) {
      const hit = await cache.match(spec.url);
      if (hit) {
        const len = parseInt(hit.headers.get("Content-Length") || "0", 10);
        out.push({ id: spec.id, sizeMb: len > 0 ? Math.round((len / (1024 * 1024)) * 10) / 10 : spec.approxMb });
      }
    }
    if (await caches.has("transformers-cache")) {
      const whisper = await caches.open("transformers-cache");
      let bytes = 0;
      for (const key of await whisper.keys()) {
        bytes += parseInt((await whisper.match(key))?.headers.get("Content-Length") || "0", 10);
      }
      if (bytes > 0) out.push({ id: "whisper", sizeMb: Math.round(bytes / (1024 * 1024)) });
    }
    return out;
  } catch {
    return [];
  }
}

export async function clearAllCachedModels(): Promise<void> {
  if (typeof caches !== "undefined") {
    await caches.delete(MODEL_CACHE_NAME);
    await caches.delete("transformers-cache"); // Whisper
  }
}
