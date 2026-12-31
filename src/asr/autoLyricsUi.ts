/**
 * Giao diện nút "Tự lấy lời":
 *  a) Từ file nhạc: tách giọng (Demucs) -> Whisper -> gắn hợp âm dò từ file.
 *  b) Hát theo: chỉ thu micro trong lúc video YouTube phát (hoặc theo đồng hồ app) -> Whisper.
 * Không lấy lời từ web, không thu/trích âm thanh của video.
 */

import { SongAnalysis } from "../audio/analyzer";
import { TimedLyricLine } from "../audio/chordProParser";
import type { YouTubeEmbedController } from "../media/youtubePlayer";
import type { WorkerMessage } from "../workers/pipeline.worker";
import type { WhisperMessage, WhisperRequest } from "../workers/whisper.worker";
import {
  ASR_SAMPLE_RATE,
  attachDetectedChords,
  buildTimedLines,
  isMemoryError,
  MEMORY_HELP_VI,
  RecognizedWord,
} from "./autoLyrics";
import { loadRecording, saveRecording, StoredRecording, VideoSyncPoint } from "./recordingStore";

export interface AutoLyricsResult {
  lines: TimedLyricLine[];
  analysis: SongAnalysis | null;
  title: string | null;
}

export interface AutoLyricsHost {
  getPlayer(): YouTubeEmbedController | null;
  hasText(): boolean;
  openLinkTab(): void;
  decodeFile(file: File): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }>;
  applyResult(result: AutoLyricsResult): void;
}

const Q8 = { encoder_model: "q8", decoder_model_merged: "q8" };
/** Whisper tiny chỉ dùng để lấy mốc từng chữ cho PhoWhisper (~39 MB). */
const TIMING_MODEL = {
  id: "onnx-community/whisper-tiny_timestamped",
  revision: "517244293732ee2d58139af5814231b7e6830a0d",
  dtype: Q8,
};
const ASR_MODELS = {
  base: {
    label: "PhoWhisper vừa — cho điện thoại",
    mb: 115,
    uncertainBelow: 0.7, // ngưỡng tô vàng, chỉnh theo số đo của từng model
    text: { id: "huuquyet/PhoWhisper-base", revision: "7623a803636be73f54c30dfa4ce1c42cdc9bbbcf", dtype: Q8 },
    timing: TIMING_MODEL,
  },
  small: {
    label: "PhoWhisper lớn — đúng nhất, máy khỏe",
    mb: 280,
    uncertainBelow: 0.7,
    text: { id: "huuquyet/PhoWhisper-small", revision: "515c6b55639f2944aa8b64f2b0268b41c944353c", dtype: Q8 },
    timing: TIMING_MODEL,
  },
  whisper: {
    label: "Whisper đa ngữ — thử khi PhoWhisper nghe sai",
    mb: 242,
    uncertainBelow: 0.4,
    text: {
      id: "onnx-community/whisper-small_timestamped",
      revision: "65caa70f294b46e1c33ff820aae6b16d048ab818",
      dtype: Q8,
    },
    timing: null,
  },
} as const;
type ModelKey = keyof typeof ASR_MODELS;

const JOB_KEY = "kg_auto_job";
const MAX_FILE_MINUTES = 12;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (el: HTMLElement, visible: boolean) => el.classList.toggle("hidden", !visible);

function isPhone(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && window.innerWidth < 1100);
}

async function resampleTo16kMono(channel: Float32Array, sr: number): Promise<Float32Array> {
  if (sr === ASR_SAMPLE_RATE) return channel;
  const length = Math.max(1, Math.ceil((channel.length / sr) * ASR_SAMPLE_RATE));
  const off = new OfflineAudioContext(1, length, ASR_SAMPLE_RATE);
  const buf = off.createBuffer(1, channel.length, sr);
  buf.getChannelData(0).set(channel);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start(0);
  return new Float32Array((await off.startRendering()).getChannelData(0));
}

/** Đổi mốc "giây trong bản thu" sang "giây trong video" theo các điểm đã ghi lúc thu. */
export function recordingToVideoTime(t: number, sync: VideoSyncPoint[]): number {
  if (sync.length === 0) return t;
  let lo = sync[0];
  for (const p of sync) {
    if (p.rec > t) break;
    lo = p;
  }
  const hi = sync.find((p) => p.rec > t);
  // Video đang chạy đều giữa 2 điểm thì nội suy; đang dừng hoặc tua thì bám điểm trước
  if (hi && hi.video >= lo.video && hi.video - lo.video <= hi.rec - lo.rec + 0.5) {
    const k = (t - lo.rec) / Math.max(0.001, hi.rec - lo.rec);
    return Math.max(0, lo.video + k * (hi.video - lo.video));
  }
  return Math.max(0, lo.video + (hi ? 0 : t - lo.rec));
}

export function setupAutoLyrics(host: AutoLyricsHost): void {
  const btnOpen = $<HTMLButtonElement>("btn-auto-lyrics");
  const panel = $<HTMLDivElement>("auto-panel");
  const modelSelect = $<HTMLSelectElement>("auto-model-select");
  const fileBox = $<HTMLDivElement>("auto-file-box");
  const fileRights = $<HTMLInputElement>("auto-file-rights");
  const skipSeparate = $<HTMLInputElement>("auto-skip-separate");
  const fileSize = $<HTMLParagraphElement>("auto-file-size");
  const fileInput = $<HTMLInputElement>("auto-file-input");
  const btnPickFile = $<HTMLButtonElement>("btn-auto-pick-file");
  const singBox = $<HTMLDivElement>("auto-sing-box");
  const headphones = $<HTMLInputElement>("auto-headphones");
  const btnSingVideo = $<HTMLButtonElement>("btn-sing-video");
  const btnSingClock = $<HTMLButtonElement>("btn-sing-clock");
  const recordingBox = $<HTMLDivElement>("auto-recording-box");
  const recTime = $<HTMLSpanElement>("rec-time");
  const recHint = $<HTMLParagraphElement>("rec-hint");
  const btnStop = $<HTMLButtonElement>("btn-sing-stop");
  const btnToClock = $<HTMLButtonElement>("btn-sing-to-clock");
  const btnRecCancel = $<HTMLButtonElement>("btn-sing-cancel");
  const btnRetry = $<HTMLButtonElement>("btn-retry-recording");
  const progressBox = $<HTMLDivElement>("auto-progress");
  const progressFill = $<HTMLDivElement>("auto-progress-fill");
  const progressText = $<HTMLParagraphElement>("auto-progress-text");
  const btnCancel = $<HTMLButtonElement>("btn-auto-cancel");
  const errorBox = $<HTMLDivElement>("auto-error");
  const noteBox = $<HTMLDivElement>("auto-note");
  const overwriteBox = $<HTMLDivElement>("auto-overwrite");
  const btnOverwriteYes = $<HTMLButtonElement>("btn-overwrite-yes");
  const btnOverwriteNo = $<HTMLButtonElement>("btn-overwrite-no");
  const btnApplyPending = $<HTMLButtonElement>("btn-apply-pending");

  let busy = false;
  let worker: Worker | null = null;
  let abortWorker: ((reason: Error) => void) | null = null;
  let pending: AutoLyricsResult | null = null;
  let recorder: {
    media: MediaRecorder;
    stream: MediaStream;
    timer: number;
    chunks: Blob[];
    sync: VideoSyncPoint[];
    startedAt: number;
    useVideo: boolean;
  } | null = null;

  for (const [key, m] of Object.entries(ASR_MODELS)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = `${m.label} — tải ~${m.mb} MB`;
    modelSelect.appendChild(opt);
  }
  modelSelect.value = isPhone() ? "base" : "small";
  const selectedModel = () => ASR_MODELS[modelSelect.value as ModelKey];

  const updateSizeHint = () => {
    const separate = skipSeparate.checked ? 0 : 172;
    fileSize.textContent =
      `Lần đầu tải tối đa khoảng ${separate + selectedModel().mb} MB (nên dùng Wi-Fi), lần sau dùng lại.` +
      (isPhone() && !skipSeparate.checked
        ? " Tách giọng rất tốn bộ nhớ trên điện thoại; nếu bị đóng trang, hãy bật “Bỏ bước tách giọng”."
        : "");
  };
  updateSizeHint();

  const setError = (msg: string | null) => {
    errorBox.textContent = msg ?? "";
    show(errorBox, Boolean(msg));
  };
  const setNote = (msg: string | null) => {
    noteBox.textContent = msg ?? "";
    show(noteBox, Boolean(msg));
  };
  const setProgress = (percent: number, text: string) => {
    progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    progressText.textContent = text;
  };

  // Trang bị đóng giữa chừng (thường do hết bộ nhớ) -> nói rõ, không tự chạy lại
  const leftover = localStorage.getItem(JOB_KEY);
  if (leftover) {
    localStorage.removeItem(JOB_KEY);
    host.openLinkTab();
    setError(
      `Lần trước trang bị đóng hoặc tải lại khi đang ${leftover} — rất có thể do hết bộ nhớ. ` +
        "Bài đang làm vẫn còn. Hãy chọn model nhỏ hơn hoặc bật “Bỏ bước tách giọng” rồi thử lại.",
    );
  }
  void loadRecording().then((rec) => show(btnRetry, Boolean(rec)));

  window.addEventListener("beforeunload", (e) => {
    if (busy || recorder) e.preventDefault();
  });
  window.addEventListener("pagehide", () => {
    // Người dùng tự đóng/tải lại trang (có sự kiện này) thì không báo hết bộ nhớ
    localStorage.removeItem(JOB_KEY);
  });

  const setBusy = (value: boolean, job = "") => {
    busy = value;
    btnOpen.disabled = value;
    modelSelect.disabled = value;
    show(progressBox, value);
    if (value) {
      show(panel, false);
      localStorage.setItem(JOB_KEY, job);
    } else {
      localStorage.removeItem(JOB_KEY);
    }
  };

  btnOpen.addEventListener("click", () => {
    const open = panel.classList.contains("hidden");
    show(panel, open);
    btnOpen.setAttribute("aria-expanded", String(open));
  });
  $<HTMLButtonElement>("btn-auto-from-file").addEventListener("click", () => {
    show(fileBox, true);
    show(singBox, false);
  });
  $<HTMLButtonElement>("btn-auto-sing").addEventListener("click", () => {
    show(singBox, true);
    show(fileBox, false);
    updateSingButtons();
  });
  modelSelect.addEventListener("change", updateSizeHint);
  skipSeparate.addEventListener("change", updateSizeHint);

  // ---------- Áp dụng kết quả ----------
  const apply = (result: AutoLyricsResult) => {
    host.applyResult(result);
    pending = null;
    show(btnApplyPending, false);
    show(overwriteBox, false);
    const all = result.lines.flatMap((l) => l.words);
    const unsure = all.filter((w) => w.uncertain).length;
    setNote(
      `Đã điền ${result.lines.length} câu, ${all.length} chữ; ${unsure} chữ tô vàng cần kiểm tra. Mốc thời gian đã điền sẵn ở mục 3. ` +
        (result.analysis
          ? "Hợp âm, tông và BPM được máy dò từ file (vẫn nên nghe lại)."
          : "Chưa có hợp âm: bấm “Tự gắn hợp âm” để lấy gợi ý."),
    );
  };

  const offer = (result: AutoLyricsResult) => {
    if (!host.hasText()) {
      apply(result);
      return;
    }
    pending = result;
    show(overwriteBox, true);
    overwriteBox.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  btnOverwriteYes.addEventListener("click", () => pending && apply(pending));
  btnApplyPending.addEventListener("click", () => pending && apply(pending));
  btnOverwriteNo.addEventListener("click", () => {
    show(overwriteBox, false);
    show(btnApplyPending, true);
  });

  // ---------- Chạy worker ----------
  function runWorker<T>(w: Worker, message: unknown, transfer: Transferable[], onMessage: (data: any) => T | undefined) {
    worker = w;
    return new Promise<T>((resolve, reject) => {
      abortWorker = reject;
      w.onmessage = (ev) => {
        try {
          const done = onMessage(ev.data);
          if (done !== undefined) resolve(done);
        } catch (err) {
          reject(err);
        }
      };
      // Worker chết đột ngột không kèm thông báo gần như luôn là hết bộ nhớ
      w.onerror = (err) => reject(new Error(err.message || "out of memory"));
      w.postMessage(message, transfer);
    }).finally(() => {
      w.terminate(); // Trả lại bộ nhớ ngay trước bước tiếp theo
      worker = null;
      abortWorker = null;
    });
  }

  async function transcribe(audio: Float32Array): Promise<RecognizedWord[][]> {
    const model = selectedModel();
    const req: WhisperRequest = { baseUrl: window.location.href, text: model.text, timing: model.timing, audio };
    const w = new Worker(new URL("../workers/whisper.worker.ts", import.meta.url), { type: "module" });
    return runWorker(w, req, [audio.buffer], (msg: WhisperMessage) => {
      if (msg.type === "download") {
        setProgress(
          (msg.loadedMb / Math.max(1, msg.totalMb)) * 100,
          `Đang tải/nạp model: ${msg.loadedMb.toFixed(1)} / ${msg.totalMb.toFixed(1)} MB`,
        );
      } else if (msg.type === "status") {
        setProgress(msg.percent, msg.detail);
      } else if (msg.type === "error") {
        throw new Error(msg.message);
      } else {
        return msg.lines;
      }
      return undefined;
    });
  }

  async function runJob(job: string, work: () => Promise<AutoLyricsResult>): Promise<void> {
    setError(null);
    setNote(null);
    show(overwriteBox, false);
    setBusy(true, job);
    setProgress(2, "Đang chuẩn bị...");
    try {
      const result = await work();
      if (result.lines.length === 0) {
        throw new Error("Không nghe được chữ nào. Hãy kiểm tra file/micro có tiếng hát rõ rồi thử lại.");
      }
      offer(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "cancelled") setNote("Đã hủy. Bài đang làm giữ nguyên.");
      else if (isMemoryError(msg)) setError(`${MEMORY_HELP_VI} (${msg.slice(0, 120)})`);
      else if (/fetch|network|HTTP|Failed to load|Could not locate/i.test(msg)) {
        setError(`Không tải được model. Kiểm tra mạng rồi thử lại. (${msg.slice(0, 160)})`);
      } else setError(msg);
    } finally {
      setBusy(false);
    }
  }

  btnCancel.addEventListener("click", () => {
    worker?.terminate();
    abortWorker?.(new Error("cancelled"));
  });

  // ---------- a) Từ file nhạc ----------
  btnPickFile.addEventListener("click", () => {
    if (!fileRights.checked) {
      setError("Hãy tích “Tôi có quyền dùng file nhạc này” trước khi chọn file.");
      return;
    }
    setError(null);
    fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file || !fileRights.checked || busy) return;
    void runJob("lấy lời từ file nhạc", async () => {
      setProgress(3, "Đang giải mã file nhạc...");
      const decoded = await host.decodeFile(file).catch((err) => {
        throw new Error(`Không đọc được file nhạc này. (${err instanceof Error ? err.message : err})`);
      });
      if (decoded.left.length / decoded.sampleRate > MAX_FILE_MINUTES * 60) {
        throw new Error(`File dài quá ${MAX_FILE_MINUTES} phút. Hãy chọn từng bài.`);
      }

      const pipe = new Worker(new URL("../workers/pipeline.worker.ts", import.meta.url), { type: "module" });
      const { vocals, analysis, sampleRate } = await runWorker(
        pipe,
        {
          type: "run_stage1",
          lyricsMode: true,
          skipDemucs: skipSeparate.checked,
          // Không tách giọng thì đưa cả bản nhạc cho Whisper
          prebuiltVocalsMono: skipSeparate.checked
            ? decoded.left.map((v, i) => 0.5 * (v + decoded.right[i]))
            : undefined,
          baseUrl: window.location.href,
          left: decoded.left,
          right: decoded.right,
          sampleRate: decoded.sampleRate,
        },
        [decoded.left.buffer, decoded.right.buffer],
        (msg: WorkerMessage) => {
          if (msg.type === "progress") setProgress(msg.percent, msg.detail);
          else if (msg.type === "error") throw new Error(msg.message);
          else if (msg.type === "lyrics_complete") {
            return { vocals: msg.vocalsMono, analysis: msg.analysis, sampleRate: msg.sampleRate };
          }
          return undefined;
        },
      );

      const lines = buildTimedLines(
        await transcribe(await resampleTo16kMono(vocals, sampleRate)),
        selectedModel().uncertainBelow,
      );
      return {
        lines: analysis ? attachDetectedChords(lines, analysis) : lines,
        analysis,
        title: file.name.replace(/\.[^.]+$/, ""),
      };
    });
  });

  // ---------- b) Hát theo ----------
  function updateSingButtons(): void {
    btnSingVideo.disabled = !headphones.checked || !host.getPlayer();
    btnSingClock.disabled = !headphones.checked;
  }
  headphones.addEventListener("change", updateSingButtons);
  window.setInterval(() => {
    if (!singBox.classList.contains("hidden") && !panel.classList.contains("hidden")) updateSingButtons();
  }, 500);

  async function startRecording(useVideo: boolean): Promise<void> {
    if (recorder || busy) return;
    setError(null);
    setNote(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Trình duyệt này không thu được micro. Hãy dùng Safari hoặc Chrome bản mới.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
    } catch {
      setError("Chưa được phép dùng micro. Hãy cho phép micro trong cài đặt trình duyệt rồi thử lại.");
      return;
    }

    const player = useVideo ? host.getPlayer() : null;
    const media = new MediaRecorder(stream);
    const state = {
      media,
      stream,
      timer: 0,
      chunks: [] as Blob[],
      sync: [] as VideoSyncPoint[],
      startedAt: performance.now(),
      useVideo: Boolean(player),
    };
    recorder = state;
    media.ondataavailable = (e) => e.data.size > 0 && state.chunks.push(e.data);
    media.onstart = () => (state.startedAt = performance.now());
    media.start(1000);

    if (player) {
      player.seekTo(0);
      player.play();
    }
    show(panel, true);
    show(singBox, false);
    show(recordingBox, true);
    show(btnToClock, false);
    btnOpen.disabled = true;
    recHint.textContent = player
      ? "Hát theo video. Nếu video chưa chạy, hãy chạm ▶ trên video."
      : "Hát theo nhịp của bạn; mốc thời gian tính từ lúc bắt đầu thu.";

    let moved = false;
    let firstVideo: number | null = null;
    state.timer = window.setInterval(() => {
      const rec = (performance.now() - state.startedAt) / 1000;
      recTime.textContent = `Đang thu ${Math.floor(rec / 60)}:${(rec % 60).toFixed(1).padStart(4, "0")}`;
      if (player) {
        const video = player.getCurrentTime();
        state.sync.push({ rec, video });
        firstVideo ??= video;
        if (video > 0.3 && Math.abs(video - firstVideo) > 0.3) moved = true;
        if (!moved && rec > 5) {
          show(btnToClock, true);
          recHint.textContent =
            "Video chưa chạy. Chạm ▶ trên video; nếu iPhone không cho vừa phát vừa thu, bấm “Thu lại theo đồng hồ app”.";
        } else if (moved) show(btnToClock, false);
      }
      if (rec > MAX_FILE_MINUTES * 60) void stopRecording(true);
    }, 200);
  }

  function endRecorder(): Promise<{ blob: Blob; sync: VideoSyncPoint[]; useVideo: boolean }> {
    const state = recorder!;
    recorder = null;
    window.clearInterval(state.timer);
    host.getPlayer()?.pause();
    show(recordingBox, false);
    btnOpen.disabled = false;
    return new Promise((resolve) => {
      state.media.onstop = () => {
        state.stream.getTracks().forEach((t) => t.stop());
        resolve({
          blob: new Blob(state.chunks, { type: state.media.mimeType }),
          sync: state.sync,
          useVideo: state.useVideo,
        });
      };
      if (state.media.state === "inactive") state.media.onstop(new Event("stop"));
      else state.media.stop();
    });
  }

  async function stopRecording(recognize: boolean): Promise<void> {
    if (!recorder) return;
    const { blob, sync, useVideo } = await endRecorder();
    if (!recognize) return;
    const moved = sync.some((p) => Math.abs(p.video - sync[0].video) > 0.3);
    if (useVideo && !moved) setNote("Video không chạy lúc thu nên mốc thời gian tính theo đồng hồ app.");
    const stored: StoredRecording = { blob, sync: useVideo && moved ? sync : [] };
    // Cất bản thu trước khi chạy AI: trang có bị đóng cũng không phải hát lại
    await saveRecording(stored);
    show(btnRetry, true);
    await recognizeRecording(stored);
  }

  function recognizeRecording(rec: StoredRecording): Promise<void> {
    return runJob("ghi lời từ bản thu giọng", async () => {
      const ctx = new AudioContext();
      let audio: Float32Array;
      try {
        const decoded = await ctx.decodeAudioData(await rec.blob.arrayBuffer());
        audio = await resampleTo16kMono(new Float32Array(decoded.getChannelData(0)), decoded.sampleRate);
      } finally {
        await ctx.close().catch(() => {});
      }
      const words = (await transcribe(audio)).map((line) =>
        line.map((w) => ({
          ...w,
          start: recordingToVideoTime(w.start, rec.sync),
          end: recordingToVideoTime(w.end, rec.sync),
        })),
      );
      return { lines: buildTimedLines(words, selectedModel().uncertainBelow), analysis: null, title: null };
    });
  }

  btnSingVideo.addEventListener("click", () => void startRecording(true));
  btnSingClock.addEventListener("click", () => void startRecording(false));
  btnStop.addEventListener("click", () => void stopRecording(true));
  btnRecCancel.addEventListener("click", () => void stopRecording(false));
  btnToClock.addEventListener("click", () => {
    void stopRecording(false).then(() => startRecording(false));
  });
  btnRetry.addEventListener("click", () => {
    if (busy) return;
    void loadRecording().then((rec) => rec && recognizeRecording(rec));
  });
}
