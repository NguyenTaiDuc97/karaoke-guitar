/**
 * Giao diện chính Bước 1 — chạy 100% trong trình duyệt (GitHub Pages).
 * Nhận file nhạc (kéo thả, chọn file, Ctrl+V) -> tách giọng Demucs ONNX trong Web Worker
 * -> dò nhịp 4/4 & hợp âm JS -> phát tiếng guitar 6 dây thật + đo thời gian & RAM.
 */

import { clearAllCachedModels, getCachedModelsSummary } from "./ai/modelCache";
import { SongAnalysis } from "./audio/analyzer";
import { generateBallad44Notes, MeasureChord } from "./audio/balladGenerator";
import { renderGuitarTrackOffline } from "./audio/guitarSynth";
import { generateSyntheticBallad44, SYNTH_44_CHORDS } from "./audio/syntheticSong";
import { parseChordSymbol, transposeChord } from "./audio/voicings";
import { buildComparisonWav, encodeWavPcm16 } from "./audio/wavEncoder";
import {
  deleteProjectFromBrowser,
  exportProjectJsonBlob,
  listProjectsFromBrowser,
  parseImportedProjectJson,
  SavedSongProject,
  saveProjectToBrowser,
} from "./storage/projectDb";
import type { PerformanceMetrics, WorkerMessage } from "./workers/pipeline.worker";

const BLOCKED_STREAM_HOSTS = /(youtube\.com|youtu\.be|zingmp3\.vn|spotify\.com|nhaccuatui\.com)/i;

interface ActiveSessionState {
  projectId: string;
  title: string;
  analysis: SongAnalysis;
  vocalsMono: Float32Array;
  sampleRate: number;
  transposeSemitones: number;
  metrics: PerformanceMetrics & {
    decodeMs: number;
    guitarRenderMs: number;
    totalMs: number;
    mainPeakHeapMb: number | null;
    deviceMemoryGb: number | null;
  };
  guitarBlobUrl: string | null;
  compareBlobUrl: string | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const pillBackend = $<HTMLSpanElement>("pill-backend");
const pillCoi = $<HTMLSpanElement>("pill-coi");
const pillCache = $<HTMLSpanElement>("pill-cache");
const backendWarning = $<HTMLDivElement>("backend-warning");
const errorBanner = $<HTMLDivElement>("error-banner");
const infoBanner = $<HTMLDivElement>("info-banner");

const dropzone = $<HTMLDivElement>("dropzone");
const fileInput = $<HTMLInputElement>("file-input");
const fileChosen = $<HTMLDivElement>("file-chosen");
const rightsCheckbox = $<HTMLInputElement>("rights-checkbox");
const btnStart = $<HTMLButtonElement>("btn-start");
const btnSynthetic = $<HTMLButtonElement>("btn-synthetic");
const btnClearCache = $<HTMLButtonElement>("btn-clear-cache");
const importProjectInput = $<HTMLInputElement>("import-project-input");

const savedProjectsWrap = $<HTMLDivElement>("saved-projects-wrap");
const savedProjectsList = $<HTMLDivElement>("saved-projects-list");

const progressCard = $<HTMLElement>("progress-card");
const progressFill = $<HTMLDivElement>("progress-fill");
const progressText = $<HTMLParagraphElement>("progress-text");
const progressSubtext = $<HTMLParagraphElement>("progress-subtext");
const progressTimer = $<HTMLSpanElement>("progress-timer");

const resultCard = $<HTMLElement>("result-card");
const resultTitle = $<HTMLHeadingElement>("result-title");
const resultMeta = $<HTMLParagraphElement>("result-meta");
const transposeSelect = $<HTMLSelectElement>("transpose-select");
const audioGuitar = $<HTMLAudioElement>("audio-guitar");
const audioCompare = $<HTMLAudioElement>("audio-compare");
const dlGuitar = $<HTMLAnchorElement>("dl-guitar");
const dlCompare = $<HTMLAnchorElement>("dl-compare");
const chordsGrid = $<HTMLDivElement>("chords-grid");
const metricsGrid = $<HTMLDivElement>("metrics-grid");

const btnRerenderChords = $<HTMLButtonElement>("btn-rerender-chords");
const btnSaveBrowser = $<HTMLButtonElement>("btn-save-browser");
const btnExportJson = $<HTMLButtonElement>("btn-export-json");
const btnCopyMetrics = $<HTMLButtonElement>("btn-copy-metrics");

let selectedFile: File | null = null;
let isRunning = false;
let activeState: ActiveSessionState | null = null;
let workerInstance: Worker | null = null;

function readMainHeapMb(): number | null {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
  };
  if (perf.memory && typeof perf.memory.usedJSHeapSize === "number") {
    return Math.round((perf.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
  }
  return null;
}

function readDeviceMemoryGb(): number | null {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return typeof nav.deviceMemory === "number" ? nav.deviceMemory : null;
}

function showBanner(el: HTMLDivElement, msg: string | null): void {
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
  } else {
    el.classList.remove("hidden");
    el.textContent = msg;
  }
}

function updateStartButtonState(): void {
  btnStart.disabled = isRunning || !selectedFile || !rightsCheckbox.checked;
  btnSynthetic.disabled = isRunning;
}

function populateTransposeOptions(): void {
  transposeSelect.innerHTML = "";
  for (let s = -6; s <= 6; s++) {
    const opt = document.createElement("option");
    opt.value = String(s);
    opt.textContent = s === 0 ? "0 (Giữ nguyên tông gốc)" : `${s > 0 ? "+" : ""}${s} nửa cung`;
    if (s === 0) opt.selected = true;
    transposeSelect.appendChild(opt);
  }
}

async function refreshEnvironmentStatus(): Promise<void> {
  // 1. Kiểm tra WebGPU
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
    pillBackend.textContent = hasF16 ? "WebGPU: Sẵn sàng (FP16 nhanh)" : "WebGPU: Sẵn sàng (FP32)";
    pillBackend.className = "pill ok";
    showBanner(backendWarning, null);
  } else {
    pillBackend.textContent = "Chế độ: WASM CPU (chậm hơn)";
    pillBackend.className = "pill warn";
    showBanner(
      backendWarning,
      "Trình duyệt chưa hỗ trợ WebGPU nên ứng dụng sẽ chạy bằng WASM (CPU) — bước tách giọng sẽ chậm hơn. Khuyến nghị dùng Chrome hoặc Edge bản mới có bật tăng tốc phần cứng.",
    );
  }

  // 2. Kiểm tra COOP/COEP
  if (window.crossOriginIsolated) {
    pillCoi.textContent = "COOP/COEP: Đã bật (WASM đa luồng)";
    pillCoi.className = "pill ok";
  } else {
    pillCoi.textContent = "COOP/COEP: Chưa bật (WASM 1 luồng)";
    pillCoi.className = "pill warn";
  }

  // 3. Kiểm tra model AI đã lưu trong trình duyệt chưa
  const cached = await getCachedModelsSummary();
  if (cached.length > 0) {
    const desc = cached.map((c) => `${c.id} (${c.sizeMb} MB)`).join(", ");
    pillCache.textContent = `Model đã lưu: ${desc}`;
    pillCache.className = "pill ok";
    btnClearCache.classList.remove("hidden");
  } else {
    pillCache.textContent = "Model AI: Chưa tải (tải 1 lần ở lần đầu)";
    pillCache.className = "pill";
    btnClearCache.classList.add("hidden");
  }
}

async function refreshSavedProjects(): Promise<void> {
  try {
    const list = await listProjectsFromBrowser();
    if (list.length === 0) {
      savedProjectsWrap.classList.add("hidden");
      return;
    }
    savedProjectsWrap.classList.remove("hidden");
    savedProjectsList.innerHTML = "";
    for (const proj of list) {
      const chip = document.createElement("div");
      chip.className = "saved-chip";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-ghost btn-sm";
      openBtn.textContent = `Mở: ${proj.title} (${proj.analysis.key}, ${Math.round(proj.analysis.tempoBpm)} BPM)`;
      openBtn.onclick = () => loadSavedProjectIntoView(proj);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-ghost btn-sm";
      delBtn.textContent = "×";
      delBtn.title = "Xóa khỏi trình duyệt";
      delBtn.onclick = async () => {
        await deleteProjectFromBrowser(proj.id);
        await refreshSavedProjects();
      };

      chip.append(openBtn, delBtn);
      savedProjectsList.appendChild(chip);
    }
  } catch {
    savedProjectsWrap.classList.add("hidden");
  }
}

function setSelectedAudioFile(file: File): void {
  selectedFile = file;
  const mb = (file.size / (1024 * 1024)).toFixed(2);
  fileChosen.textContent = `Đã chọn: ${file.name} (${mb} MB)`;
  fileChosen.classList.remove("hidden");
  showBanner(errorBanner, null);
  showBanner(infoBanner, null);
  updateStartButtonState();
}

/** Giải mã file nhạc (MP3/WAV/M4A/OGG) về 44.1kHz stereo bằng Web Audio API ngay trên trình duyệt. */
async function decodeAudioFileTo44kStereo(file: File): Promise<{
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}> {
  const ab = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx({ sampleRate: 44100 });
  try {
    const decoded = await ctx.decodeAudioData(ab);
    const targetSr = 44100;
    let buf = decoded;
    if (decoded.sampleRate !== targetSr) {
      const length = Math.ceil(decoded.duration * targetSr);
      const off = new OfflineAudioContext(2, length, targetSr);
      const src = off.createBufferSource();
      src.buffer = decoded;
      src.connect(off.destination);
      src.start(0);
      buf = await off.startRendering();
    }
    const left = new Float32Array(buf.getChannelData(0));
    const right =
      buf.numberOfChannels > 1 ? new Float32Array(buf.getChannelData(1)) : new Float32Array(left);
    return { left, right, sampleRate: targetSr };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function getOrCreateWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL("./workers/pipeline.worker.ts", import.meta.url), {
      type: "module",
    });
  }
  return workerInstance;
}

async function renderGuitarAndBindPlayers(state: ActiveSessionState): Promise<number> {
  const t0 = performance.now();
  const notes = generateBallad44Notes(state.analysis.measures, state.transposeSemitones, {
    humanize: true,
    seed: 42,
  });
  const rendered = await renderGuitarTrackOffline(notes, state.analysis.durationSec, state.sampleRate);
  const guitarWav = encodeWavPcm16(rendered.left, rendered.right, rendered.sampleRate);
  const compareWav = buildComparisonWav(rendered.mono, state.vocalsMono, rendered.sampleRate);

  if (state.guitarBlobUrl) URL.revokeObjectURL(state.guitarBlobUrl);
  if (state.compareBlobUrl) URL.revokeObjectURL(state.compareBlobUrl);

  state.guitarBlobUrl = URL.createObjectURL(guitarWav);
  state.compareBlobUrl = URL.createObjectURL(compareWav);

  audioGuitar.src = state.guitarBlobUrl;
  audioCompare.src = state.compareBlobUrl;
  dlGuitar.href = state.guitarBlobUrl;
  dlGuitar.download = `${state.title}_guitar.wav`;
  dlCompare.href = state.compareBlobUrl;
  dlCompare.download = `${state.title}_compare.wav`;

  return Math.round(performance.now() - t0);
}

function renderChordsTable(measures: MeasureChord[], transposeSemitones: number): void {
  chordsGrid.innerHTML = "";
  measures.forEach((m, idx) => {
    const cell = document.createElement("div");
    cell.className = "chord-cell";

    const meta = document.createElement("div");
    meta.className = "chord-cell-meta";
    const t0 = m.beatTimes[0]?.toFixed(1) ?? "0.0";
    const t1 = m.beatTimes[4]?.toFixed(1) ?? "0.0";
    meta.textContent = `Ô ${idx + 1} (${t0}s–${t1}s)`;

    const inp = document.createElement("input");
    inp.type = "text";
    inp.dataset.barIndex = String(idx);
    const displayC1 = transposeChord(m.chord, transposeSemitones);
    const displayC2 = m.chordSecondHalf ? transposeChord(m.chordSecondHalf, transposeSemitones) : null;
    inp.value = displayC2 && displayC2 !== displayC1 ? `${displayC1} | ${displayC2}` : displayC1;
    inp.title = "Nhập tên hợp âm (vd Am, G, F#m) hoặc 2 hợp âm cách nhau bằng dấu | cho phách 3";

    cell.append(meta, inp);
    chordsGrid.appendChild(cell);
  });
}

function renderMetricsPanel(state: ActiveSessionState): void {
  const m = state.metrics;
  const effKey =
    state.transposeSemitones !== 0
      ? `${transposeChord(state.analysis.key, state.transposeSemitones)} (đổi ${state.transposeSemitones > 0 ? "+" : ""}${state.transposeSemitones} từ ${state.analysis.key})`
      : state.analysis.key;

  resultTitle.textContent = `Kết quả Bước 1: ${state.title}`;
  resultMeta.textContent = `Nhịp: ${state.analysis.timeSignature} • Tốc độ: ${state.analysis.tempoBpm.toFixed(1)} BPM • Tông: ${effKey} • ${state.analysis.measures.length} ô nhịp`;

  const items: Array<[string, string]> = [
    ["Chế độ chạy AI", m.backendLabel],
    ["Model tách giọng", `${m.modelLabel}`],
    ["Tải model AI", m.modelFromCache ? `Từ bộ nhớ trình duyệt (${m.modelSizeMb} MB)` : `Tải mới ${m.modelSizeMb} MB`],
    ["Thời lượng bài hát", `${m.audioDurationSec} giây (${m.segmentsProcessed} đoạn)`],
    ["Giải mã nhạc", `${(m.decodeMs / 1000).toFixed(2)} giây`],
    ["Nạp / tải model", `${(m.modelLoadMs / 1000).toFixed(2)} giây`],
    ["Tách giọng Demucs", `${(m.separationMs / 1000).toFixed(2)} giây`],
    ["Dò nhịp & hợp âm (JS)", `${m.analysisMs} ms`],
    ["Đánh lại Guitar (Web Audio)", `${m.guitarRenderMs} ms`],
    ["TỔNG THỜI GIAN", `${(m.totalMs / 1000).toFixed(2)} giây`],
    [
      "RAM JS đỉnh (Worker / Trang)",
      `${m.workerPeakHeapMb !== null ? `${m.workerPeakHeapMb} MB` : "Không đọc được"} / ${m.mainPeakHeapMb !== null ? `${m.mainPeakHeapMb} MB` : "Không đọc được"}`,
    ],
    [
      "COOP/COEP & RAM máy",
      `${m.crossOriginIsolated ? `Bật (${m.wasmThreads} luồng)` : "Tắt (1 luồng)"} • ${m.deviceMemoryGb ? `~${m.deviceMemoryGb} GB` : "Ẩn"}`,
    ],
  ];

  metricsGrid.innerHTML = "";
  for (const [label, val] of items) {
    const div = document.createElement("div");
    div.className = "metric-item";
    div.innerHTML = `<div class="metric-label"></div><div class="metric-val"></div>`;
    (div.children[0] as HTMLElement).textContent = label;
    (div.children[1] as HTMLElement).textContent = val;
    metricsGrid.appendChild(div);
  }
}

async function runPipeline(params: {
  title: string;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  decodeMs: number;
  skipDemucs?: boolean;
  prebuiltVocalsMono?: Float32Array;
}): Promise<void> {
  isRunning = true;
  updateStartButtonState();
  showBanner(errorBanner, null);
  showBanner(infoBanner, null);
  resultCard.classList.add("hidden");
  progressCard.classList.remove("hidden");
  progressFill.style.width = "3%";
  progressText.textContent = "Đang khởi động luồng xử lý (Web Worker)...";
  progressSubtext.textContent = "";

  const tStartAll = performance.now();
  let mainPeakHeap = readMainHeapMb();
  const trackMainHeap = () => {
    const h = readMainHeapMb();
    if (h !== null && (mainPeakHeap === null || h > mainPeakHeap)) mainPeakHeap = h;
    return h;
  };

  const timerId = window.setInterval(() => {
    const sec = ((performance.now() - tStartAll) / 1000).toFixed(1);
    const curHeap = trackMainHeap();
    progressTimer.textContent = curHeap !== null ? `${sec} giây • RAM trang: ${curHeap} MB` : `${sec} giây`;
  }, 250);

  try {
    const worker = getOrCreateWorker();
    const workerResult = await new Promise<{
      analysis: SongAnalysis;
      vocalsMono: Float32Array;
      sampleRate: number;
      metrics: PerformanceMetrics;
    }>((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
        const msg = ev.data;
        if (msg.type === "capabilities") {
          if (msg.capabilities.warningVi) {
            showBanner(backendWarning, msg.capabilities.warningVi);
          }
        } else if (msg.type === "progress") {
          let overallPct = 5;
          if (msg.stage === "download") overallPct = Math.round(5 + msg.percent * 0.25);
          else if (msg.stage === "load_model") overallPct = 32;
          else if (msg.stage === "separate") overallPct = Math.round(35 + msg.percent * 0.50);
          else if (msg.stage === "analyze") overallPct = 88;
          progressFill.style.width = `${overallPct}%`;
          progressText.textContent = msg.detail;
          progressSubtext.textContent =
            msg.heapMb != null ? `RAM Worker hiện tại: ${msg.heapMb} MB` : "";
        } else if (msg.type === "complete") {
          resolve({
            analysis: msg.analysis,
            vocalsMono: msg.vocalsMono,
            sampleRate: msg.sampleRate,
            metrics: msg.metrics,
          });
        } else if (msg.type === "error") {
          reject(new Error(msg.message));
        }
      };
      worker.onerror = (err) => reject(new Error(err.message || "Lỗi trong Web Worker."));

      const transfer: Transferable[] = [params.left.buffer, params.right.buffer];
      if (params.prebuiltVocalsMono) transfer.push(params.prebuiltVocalsMono.buffer);

      worker.postMessage(
        {
          type: "run_stage1",
          baseUrl: window.location.href,
          left: params.left,
          right: params.right,
          sampleRate: params.sampleRate,
          skipDemucs: params.skipDemucs,
          prebuiltVocalsMono: params.prebuiltVocalsMono,
        },
        transfer,
      );
    });

    // Bước 4: Đánh lại guitar 6 dây thật bằng Web Audio API
    progressFill.style.width = "93%";
    progressText.textContent = "Đang đánh lại đệm Guitar Ballad 4/4 (Web Audio 6 dây thật)...";

    const nextState: ActiveSessionState = {
      projectId: `proj_${Date.now()}`,
      title: params.title,
      analysis: workerResult.analysis,
      vocalsMono: workerResult.vocalsMono,
      sampleRate: workerResult.sampleRate,
      transposeSemitones: 0,
      metrics: {
        ...workerResult.metrics,
        decodeMs: params.decodeMs,
        guitarRenderMs: 0,
        totalMs: 0,
        mainPeakHeapMb: trackMainHeap(),
        deviceMemoryGb: readDeviceMemoryGb(),
      },
      guitarBlobUrl: null,
      compareBlobUrl: null,
    };

    const guitarMs = await renderGuitarAndBindPlayers(nextState);
    nextState.metrics.guitarRenderMs = guitarMs;
    nextState.metrics.totalMs = Math.round(performance.now() - tStartAll);
    nextState.metrics.mainPeakHeapMb = trackMainHeap();

    activeState = nextState;
    transposeSelect.value = "0";
    renderChordsTable(nextState.analysis.measures, 0);
    renderMetricsPanel(nextState);

    progressFill.style.width = "100%";
    progressText.textContent = "Hoàn tất Bước 1!";
    resultCard.classList.remove("hidden");
    await refreshEnvironmentStatus();
  } catch (err) {
    showBanner(errorBanner, err instanceof Error ? err.message : String(err));
  } finally {
    window.clearInterval(timerId);
    isRunning = false;
    updateStartButtonState();
  }
}

async function loadSavedProjectIntoView(proj: SavedSongProject): Promise<void> {
  showBanner(errorBanner, null);
  const sampleRate = 44100;
  const emptyVocals = new Float32Array(Math.ceil(proj.analysis.durationSec * sampleRate));
  const state: ActiveSessionState = {
    projectId: proj.id,
    title: proj.title,
    analysis: proj.analysis,
    vocalsMono: emptyVocals,
    sampleRate,
    transposeSemitones: proj.transposeSemitones,
    metrics: {
      backendLabel: "Mở từ dự án đã lưu",
      modelLabel: "Không chạy lại AI",
      modelSizeMb: 0,
      modelFromCache: true,
      modelLoadMs: 0,
      separationMs: 0,
      analysisMs: 0,
      decodeMs: 0,
      guitarRenderMs: 0,
      totalMs: 0,
      workerPeakHeapMb: null,
      mainPeakHeapMb: readMainHeapMb(),
      crossOriginIsolated: window.crossOriginIsolated,
      wasmThreads: 1,
      audioDurationSec: proj.analysis.durationSec,
      segmentsProcessed: 0,
      deviceMemoryGb: readDeviceMemoryGb(),
    },
    guitarBlobUrl: null,
    compareBlobUrl: null,
  };
  const ms = await renderGuitarAndBindPlayers(state);
  state.metrics.guitarRenderMs = ms;
  state.metrics.totalMs = ms;
  activeState = state;
  transposeSelect.value = String(state.transposeSemitones);
  renderChordsTable(state.analysis.measures, state.transposeSemitones);
  renderMetricsPanel(state);
  resultCard.classList.remove("hidden");
  showBanner(
    infoBanner,
    `Đã mở lại dự án "${proj.title}". Lưu ý: tệp đối chiếu giọng gốc không được lưu trong trình duyệt để tiết kiệm bộ nhớ.`,
  );
}

// --- Gắn sự kiện tương tác ---

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    setSelectedAudioFile(file);
    return;
  }
  const text = e.dataTransfer?.getData("text") || "";
  if (BLOCKED_STREAM_HOSTS.test(text)) {
    showBanner(
      errorBanner,
      "Ứng dụng không tải nhạc từ YouTube, Zing MP3, Spotify hay NhacCuaTui. Hãy kéo thả file nhạc bạn có quyền sử dụng vào đây.",
    );
  }
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) setSelectedAudioFile(file);
});

// Hỗ trợ Ctrl+V dán file nhạc hoặc báo nhắc nếu dán link trang nghe nhạc
window.addEventListener("paste", (e: ClipboardEvent) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of Array.from(items)) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f && (f.type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|flac)$/i.test(f.name))) {
        setSelectedAudioFile(f);
        return;
      }
    }
  }
  const pastedText = e.clipboardData?.getData("text") || "";
  if (BLOCKED_STREAM_HOSTS.test(pastedText)) {
    showBanner(
      errorBanner,
      "Ứng dụng không tải nhạc từ YouTube, Zing MP3, Spotify hay NhacCuaTui. Hãy kéo thả hoặc Ctrl+V file nhạc bạn có quyền sử dụng.",
    );
  }
});

rightsCheckbox.addEventListener("change", updateStartButtonState);

btnStart.addEventListener("click", async () => {
  if (!selectedFile || !rightsCheckbox.checked || isRunning) return;
  try {
    progressCard.classList.remove("hidden");
    progressFill.style.width = "2%";
    progressText.textContent = "Đang giải mã file nhạc trên trình duyệt...";
    const t0 = performance.now();
    const decoded = await decodeAudioFileTo44kStereo(selectedFile);
    const decodeMs = Math.round(performance.now() - t0);
    await runPipeline({
      title: selectedFile.name.replace(/\.[^.]+$/, ""),
      left: decoded.left,
      right: decoded.right,
      sampleRate: decoded.sampleRate,
      decodeMs,
    });
  } catch (err) {
    showBanner(errorBanner, `Không đọc được file nhạc: ${err instanceof Error ? err.message : String(err)}`);
  }
});

btnSynthetic.addEventListener("click", async () => {
  if (isRunning) return;
  const t0 = performance.now();
  const synth = generateSyntheticBallad44(44100);
  const decodeMs = Math.round(performance.now() - t0);
  const left = new Float32Array(synth.mix);
  const right = new Float32Array(synth.mix);
  await runPipeline({
    title: "Nhạc thử tự tạo (84 BPM • C-G-Am-Em-F-C-Dm-G)",
    left,
    right,
    sampleRate: 44100,
    decodeMs,
  });
  if (activeState) {
    const detected = activeState.analysis.measures.map((m) => m.chord).join(" - ");
    showBanner(
      infoBanner,
      `Đoạn nhạc thử chuẩn: ${SYNTH_44_CHORDS.join(" - ")} | Máy dò được: ${detected}`,
    );
  }
});

transposeSelect.addEventListener("change", async () => {
  if (!activeState) return;
  activeState.transposeSemitones = parseInt(transposeSelect.value, 10) || 0;
  const ms = await renderGuitarAndBindPlayers(activeState);
  activeState.metrics.guitarRenderMs = ms;
  renderChordsTable(activeState.analysis.measures, activeState.transposeSemitones);
  renderMetricsPanel(activeState);
  showBanner(infoBanner, `Đã đổi tông (${activeState.transposeSemitones >= 0 ? "+" : ""}${activeState.transposeSemitones}) và đánh lại guitar trong ${ms} ms (không tách nhạc lại).`);
});

btnRerenderChords.addEventListener("click", async () => {
  if (!activeState) return;
  try {
    const inputs = chordsGrid.querySelectorAll<HTMLInputElement>("input[data-bar-index]");
    const semi = activeState.transposeSemitones;
    inputs.forEach((inp) => {
      const idx = parseInt(inp.dataset.barIndex || "0", 10);
      const parts = inp.value
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) return;
      // Kiểm tra hợp lệ và quy ngược về tông gốc để lưu nhất quán
      parseChordSymbol(parts[0]);
      activeState!.analysis.measures[idx].chord = transposeChord(parts[0], -semi);
      if (parts[1]) {
        parseChordSymbol(parts[1]);
        activeState!.analysis.measures[idx].chordSecondHalf = transposeChord(parts[1], -semi);
      } else {
        activeState!.analysis.measures[idx].chordSecondHalf = null;
      }
    });
    const ms = await renderGuitarAndBindPlayers(activeState);
    activeState.metrics.guitarRenderMs = ms;
    renderMetricsPanel(activeState);
    showBanner(errorBanner, null);
    showBanner(infoBanner, `Đã áp dụng bảng hợp âm mới và đánh lại guitar trong ${ms} ms!`);
  } catch (err) {
    showBanner(errorBanner, `Hợp âm nhập chưa đúng định dạng: ${err instanceof Error ? err.message : String(err)}`);
  }
});

btnSaveBrowser.addEventListener("click", async () => {
  if (!activeState) return;
  const payload: SavedSongProject = {
    id: activeState.projectId,
    title: activeState.title,
    author: "",
    updatedAt: new Date().toISOString(),
    rightsConfirmed: true,
    transposeSemitones: activeState.transposeSemitones,
    analysis: activeState.analysis,
  };
  await saveProjectToBrowser(payload);
  await refreshSavedProjects();
  showBanner(infoBanner, `Đã lưu bài "${activeState.title}" vào trình duyệt.`);
});

btnExportJson.addEventListener("click", () => {
  if (!activeState) return;
  const payload: SavedSongProject = {
    id: activeState.projectId,
    title: activeState.title,
    author: "",
    updatedAt: new Date().toISOString(),
    rightsConfirmed: true,
    transposeSemitones: activeState.transposeSemitones,
    analysis: activeState.analysis,
  };
  const blob = exportProjectJsonBlob(payload);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${activeState.title}_du_an.json`;
  a.click();
  URL.revokeObjectURL(url);
});

importProjectInput.addEventListener("change", async () => {
  const f = importProjectInput.files?.[0];
  if (!f) return;
  try {
    const proj = await parseImportedProjectJson(f);
    await loadSavedProjectIntoView(proj);
  } catch (err) {
    showBanner(errorBanner, err instanceof Error ? err.message : String(err));
  } finally {
    importProjectInput.value = "";
  }
});

btnCopyMetrics.addEventListener("click", async () => {
  if (!activeState) return;
  const m = activeState.metrics;
  const summary = [
    `[Karaoke Guitar — Báo cáo đo Bước 1]`,
    `- Trình duyệt: ${navigator.userAgent}`,
    `- Chế độ AI: ${m.backendLabel}`,
    `- Model: ${m.modelLabel} (${m.modelFromCache ? "từ cache" : `tải ${m.modelSizeMb} MB`})`,
    `- COOP/COEP: ${m.crossOriginIsolated ? `Bật (${m.wasmThreads} luồng)` : "Tắt (1 luồng)"}`,
    `- Bài hát: ${activeState.title} (${m.audioDurationSec}s, ${activeState.analysis.tempoBpm} BPM, tông ${activeState.analysis.key})`,
    `- Nạp/tải model: ${(m.modelLoadMs / 1000).toFixed(2)}s`,
    `- Tách giọng Demucs: ${(m.separationMs / 1000).toFixed(2)}s (${m.segmentsProcessed} đoạn)`,
    `- Dò nhịp & hợp âm: ${m.analysisMs} ms`,
    `- Đánh lại guitar: ${m.guitarRenderMs} ms`,
    `- Tổng thời gian: ${(m.totalMs / 1000).toFixed(2)}s`,
    `- RAM JS đỉnh (Worker / Trang): ${m.workerPeakHeapMb ?? "N/A"} MB / ${m.mainPeakHeapMb ?? "N/A"} MB`,
  ].join("\n");
  await navigator.clipboard.writeText(summary);
  showBanner(infoBanner, "Đã copy số liệu đo vào bộ nhớ tạm! Bạn có thể dán thẳng vào khung chat.");
});

btnClearCache.addEventListener("click", async () => {
  await clearAllCachedModels();
  await refreshEnvironmentStatus();
  showBanner(infoBanner, "Đã xóa model AI khỏi bộ nhớ trình duyệt.");
});

// Khởi chạy ban đầu
populateTransposeOptions();
updateStartButtonState();
void refreshEnvironmentStatus();
void refreshSavedProjects();
