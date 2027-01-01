/**
 * Giao diện chính Karaoke Guitar — chạy 100% trên trình duyệt (GitHub Pages).
 * Chế độ 1: Đưa file nhạc (kéo thả / chọn file / Ctrl+V) -> Demucs ONNX -> dò hợp âm -> guitar Web Audio.
 * Chế độ 2: Làm từ link (YouTube IFrame chính thức / link tải trực tiếp) + nhập [Hợp âm]lời + Gõ nhịp & Câu tiếp.
 */

import {
  analyzeYoutubeWithGemini,
  GEMINI_MODELS,
  GeminiModelId,
} from "./ai/geminiLinkAnalyzer";
import { clearAllCachedModels, getCachedModelsSummary } from "./ai/modelCache";
import { SongAnalysis } from "./audio/analyzer";
import { generateBallad44Notes, MeasureChord } from "./audio/balladGenerator";
import {
  applyLineTiming,
  autoSuggestChordsForPlainLyrics,
  BalladProgressionId,
  buildSongAnalysisFromTimedLyrics,
  computeTapTempoBpm,
  convertChordsAboveLyricsToInline,
  createInitialTimedLines,
  parseChordProLyrics,
  TimedLyricLine,
} from "./audio/chordProParser";
import { setupAutoLyrics } from "./asr/autoLyricsUi";
import { linesToChordPro, retimeEditedLines } from "./asr/autoLyrics";
import { renderGuitarTrackOffline } from "./audio/guitarSynth";
import { classifyInputLink } from "./audio/linkClassifier";
import { generateSyntheticBallad44, SYNTH_44_CHORDS } from "./audio/syntheticSong";
import { NOTE_NAMES_SHARP, parseChordSymbol, transposeChord } from "./audio/voicings";
import { buildComparisonWav, encodeWavPcm16 } from "./audio/wavEncoder";
import { YouTubeEmbedController } from "./media/youtubePlayer";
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

const SAMPLE_CHORDPRO = `[C]Chiều nay mưa rơi trên [G]phố vắng
[Am]Tiếng đàn êm dịu vang [Em]trong đêm
[F]Gửi theo làn gió lời [C]yêu thương
[Dm]Hát vang giai điệu giữa [G]bình yên`;

interface ActiveSessionState {
  projectId: string;
  title: string;
  author: string;
  sourceMode: "file" | "link";
  analysis: SongAnalysis;
  timedLines?: TimedLyricLine[];
  vocalsMono: Float32Array | null;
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

// Header & banners
const pillBackend = $<HTMLSpanElement>("pill-backend");
const pillCoi = $<HTMLSpanElement>("pill-coi");
const pillCache = $<HTMLSpanElement>("pill-cache");
const backendWarning = $<HTMLDivElement>("backend-warning");
const errorBanner = $<HTMLDivElement>("error-banner");
const infoBanner = $<HTMLDivElement>("info-banner");

// Mode tabs
const tabFile = $<HTMLButtonElement>("tab-file");
const tabLink = $<HTMLButtonElement>("tab-link");
const paneFile = $<HTMLDivElement>("pane-file");
const paneLink = $<HTMLDivElement>("pane-link");

// Mode 1 (File) controls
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

// Mode 2 (Link) controls
const linkUrlInput = $<HTMLInputElement>("link-url-input");
const btnLoadLink = $<HTMLButtonElement>("btn-load-link");
const ytPlayerWrap = $<HTMLDivElement>("yt-player-wrap");
const ytPlayerHost = $<HTMLDivElement>("yt-player-host");
const btnFillSampleLyrics = $<HTMLButtonElement>("btn-fill-sample-lyrics");
const linkTitleInput = $<HTMLInputElement>("link-title-input");
const linkAuthorInput = $<HTMLInputElement>("link-author-input");
const linkKeySelect = $<HTMLSelectElement>("link-key-select");
const linkBpmInput = $<HTMLInputElement>("link-bpm-input");
const linkMeterSelect = $<HTMLSelectElement>("link-meter-select");
const btnSearchChords = $<HTMLButtonElement>("btn-search-chords");
const btnPasteLyrics = $<HTMLButtonElement>("btn-paste-lyrics");
const linkProgressionSelect = $<HTMLSelectElement>("link-progression-select");
const btnAutoSuggestChords = $<HTMLButtonElement>("btn-auto-suggest-chords");
const linkChordproInput = $<HTMLTextAreaElement>("link-chordpro-input");
const linkChordWarn = $<HTMLDivElement>("link-chord-warn");
const linkParsedPreview = $<HTMLDivElement>("link-parsed-preview");
const linkParsedSummary = $<HTMLDivElement>("link-parsed-summary");
const linkParsedLines = $<HTMLDivElement>("link-parsed-lines");
const tapClockPill = $<HTMLSpanElement>("tap-clock-pill");
const btnLocalClockToggle = $<HTMLButtonElement>("btn-local-clock-toggle");
const tapCueStatus = $<HTMLDivElement>("tap-cue-status");
const tapCueCurrent = $<HTMLDivElement>("tap-cue-current");
const tapCueNext = $<HTMLDivElement>("tap-cue-next");
const btnTapTempo = $<HTMLButtonElement>("btn-tap-tempo");
const tapTempoSub = $<HTMLSpanElement>("tap-tempo-sub");
const btnTapNextLine = $<HTMLButtonElement>("btn-tap-next-line");
const tapNextLabel = $<HTMLSpanElement>("tap-next-label");
const tapNextSub = $<HTMLSpanElement>("tap-next-sub");
const btnSeekBack5 = $<HTMLButtonElement>("btn-seek-back5");
const btnUndoLine = $<HTMLButtonElement>("btn-undo-line");
const btnResetTimings = $<HTMLButtonElement>("btn-reset-timings");
const linkTimingWrap = $<HTMLDivElement>("link-timing-wrap");
const linkTimingRows = $<HTMLDivElement>("link-timing-rows");
const linkRightsCheckbox = $<HTMLInputElement>("link-rights-checkbox");
const btnLinkRenderGuitar = $<HTMLButtonElement>("btn-link-render-guitar");

// Gemini Neon 1-click YouTube analysis controls
const geminiApiKeyInput = $<HTMLInputElement>("gemini-api-key-input");
const btnToggleGeminiKey = $<HTMLButtonElement>("btn-toggle-gemini-key");
const geminiModelSelect = $<HTMLSelectElement>("gemini-model-select");
const geminiRightsCheckbox = $<HTMLInputElement>("gemini-rights-checkbox");
const btnGeminiAutoGuitar = $<HTMLButtonElement>("btn-gemini-auto-guitar");
const geminiProgress = $<HTMLDivElement>("gemini-progress");
const geminiProgressFill = $<HTMLDivElement>("gemini-progress-fill");
const geminiProgressText = $<HTMLParagraphElement>("gemini-progress-text");
const btnGeminiCancel = $<HTMLButtonElement>("btn-gemini-cancel");
const geminiError = $<HTMLDivElement>("gemini-error");
const geminiNote = $<HTMLDivElement>("gemini-note");
let geminiAbort: AbortController | null = null;

// Shared Result controls
const resultCard = $<HTMLElement>("result-card");
const resultTitle = $<HTMLHeadingElement>("result-title");
const resultMeta = $<HTMLParagraphElement>("result-meta");
const transposeSelect = $<HTMLSelectElement>("transpose-select");
const audioGuitar = $<HTMLAudioElement>("audio-guitar");
const audioCompare = $<HTMLAudioElement>("audio-compare");
const comparePlayerBox = $<HTMLDivElement>("compare-player-box");
const dlGuitar = $<HTMLAnchorElement>("dl-guitar");
const dlCompare = $<HTMLAnchorElement>("dl-compare");
const chordsGrid = $<HTMLDivElement>("chords-grid");
const metricsGrid = $<HTMLDivElement>("metrics-grid");
const btnRerenderChords = $<HTMLButtonElement>("btn-rerender-chords");
const btnSaveBrowser = $<HTMLButtonElement>("btn-save-browser");
const btnExportJson = $<HTMLButtonElement>("btn-export-json");
const btnCopyMetrics = $<HTMLButtonElement>("btn-copy-metrics");

const wordReview = $<HTMLDivElement>("word-review");
const wordReviewLines = $<HTMLDivElement>("word-review-lines");

// App state
let currentMode: "file" | "link" = "file";
let selectedFile: File | null = null;
let isRunning = false;
let activeState: ActiveSessionState | null = null;
let workerInstance: Worker | null = null;

// Link mode state
let ytController: YouTubeEmbedController | null = null;
let linkTimedLines: TimedLyricLine[] = [];
let nextLineCursor = 0; // Chỉ số câu tiếp theo sẽ được gõ mốc (0..linkTimedLines.length)
let tapTimestampsSec: number[] = [];
let localClockRunning = false;
let localClockAccumSec = 0;
let localClockLastPerf = 0;
/** Tông lấy từ đâu: chưa có | dò từ file | người dùng chọn | suy từ hợp âm đã nhập. */
let keySource: "" | "detected" | "user" | "lyrics" = "";
/** Hợp âm trong ô lời là do app gợi ý (không dùng để suy tông). */
let chordsAreSuggested = false;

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

function formatClock(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
}

function switchMode(mode: "file" | "link"): void {
  currentMode = mode;
  tabFile.classList.toggle("active", mode === "file");
  tabLink.classList.toggle("active", mode === "link");
  paneFile.classList.toggle("hidden", mode !== "file");
  paneLink.classList.toggle("hidden", mode !== "link");
  showBanner(errorBanner, null);
}

function updateStartButtonState(): void {
  btnStart.disabled = isRunning || !selectedFile || !rightsCheckbox.checked;
  btnSynthetic.disabled = isRunning;
}

function updateLinkRenderButtonState(): void {
  const hasLines = linkTimedLines.length > 0;
  btnLinkRenderGuitar.disabled = isRunning || !hasLines || !linkRightsCheckbox.checked;
}

function populateSelects(): void {
  transposeSelect.innerHTML = "";
  for (let s = -6; s <= 6; s++) {
    const opt = document.createElement("option");
    opt.value = String(s);
    opt.textContent = s === 0 ? "0 (Giữ nguyên tông gốc)" : `${s > 0 ? "+" : ""}${s} nửa cung`;
    if (s === 0) opt.selected = true;
    transposeSelect.appendChild(opt);
  }

  linkKeySelect.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = "— Chưa dò —";
  linkKeySelect.appendChild(blank);
  for (const root of NOTE_NAMES_SHARP) {
    for (const q of ["", "m"]) {
      const opt = document.createElement("option");
      opt.value = `${root}${q}`;
      opt.textContent = q === "m" ? `${root}m (Thứ)` : `${root} (Trưởng)`;
      linkKeySelect.appendChild(opt);
    }
  }
  linkKeySelect.value = "";
}

async function refreshEnvironmentStatus(): Promise<void> {
  let hasWebGpu = false;
  let hasF16 = false;
  try {
    const navGpu = (
      navigator as Navigator & {
        gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> };
      }
    ).gpu;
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
    pillBackend.textContent = hasF16 ? "WebGPU: Sẵn sàng (FP16)" : "WebGPU: Sẵn sàng (FP32)";
    pillBackend.className = "pill ok";
    showBanner(backendWarning, null);
  } else {
    pillBackend.textContent = "WASM CPU (chậm hơn)";
    pillBackend.className = "pill warn";
    showBanner(
      backendWarning,
      "Trình duyệt chưa hỗ trợ WebGPU nên chế độ Đưa file nhạc sẽ chạy bằng WASM CPU (chậm hơn). Mẹo: chế độ 'Làm từ link' không cần tách nhạc nên chạy rất nhanh trên cả điện thoại.",
    );
  }

  if (window.crossOriginIsolated) {
    pillCoi.textContent = "COOP/COEP: Bật";
    pillCoi.className = "pill ok";
  } else {
    pillCoi.textContent = "COOP/COEP: Tắt (1 luồng)";
    pillCoi.className = "pill warn";
  }

  const cached = await getCachedModelsSummary();
  if (cached.length > 0) {
    const desc = cached.map((c) => `${c.id} (${c.sizeMb} MB)`).join(", ");
    pillCache.textContent = `Model đã lưu: ${desc}`;
    pillCache.className = "pill ok";
    btnClearCache.classList.remove("hidden");
  } else {
    pillCache.textContent = "Model AI: Chưa tải";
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
  updateStartButtonState();
}

async function decodeAudioFileTo44kStereo(file: File): Promise<{
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}> {
  const ab = await file.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

  if (state.guitarBlobUrl) URL.revokeObjectURL(state.guitarBlobUrl);
  if (state.compareBlobUrl) URL.revokeObjectURL(state.compareBlobUrl);

  state.guitarBlobUrl = URL.createObjectURL(guitarWav);
  audioGuitar.src = state.guitarBlobUrl;
  dlGuitar.href = state.guitarBlobUrl;
  dlGuitar.download = `${state.title}_guitar.wav`;

  if (state.vocalsMono && state.vocalsMono.length > 0) {
    const compareWav = buildComparisonWav(rendered.mono, state.vocalsMono, rendered.sampleRate);
    state.compareBlobUrl = URL.createObjectURL(compareWav);
    audioCompare.src = state.compareBlobUrl;
    dlCompare.href = state.compareBlobUrl;
    dlCompare.download = `${state.title}_compare.wav`;
    comparePlayerBox.classList.remove("hidden");
  } else {
    state.compareBlobUrl = null;
    audioCompare.removeAttribute("src");
    comparePlayerBox.classList.add("hidden");
  }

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

  const timedCount = state.timedLines ? state.timedLines.filter((l) => l.startSec !== null).length : 0;
  resultTitle.textContent = `Kết quả đệm Guitar: ${state.title}`;
  resultMeta.textContent =
    `Nhịp: ${state.analysis.timeSignature} • Tốc độ: ${state.analysis.tempoBpm.toFixed(1)} BPM${state.analysis.tempoAssumed ? " (tạm, chưa dò)" : ""} • Tông: ${effKey}${state.analysis.keyAssumed ? " (tạm, chưa dò)" : ""} • ${state.analysis.measures.length} ô nhịp` +
    (state.sourceMode === "link" ? ` • ${timedCount}/${state.timedLines?.length ?? 0} câu đã gắn mốc` : "");

  const items: Array<[string, string]> = [
    ["Chế độ tạo bài", state.sourceMode === "link" ? "Làm từ link (không tải nhạc)" : m.backendLabel],
    ["Model tách giọng", m.modelLabel],
    ["Thời lượng đệm guitar", `${m.audioDurationSec} giây`],
    ["Tách giọng Demucs", state.sourceMode === "link" ? "Không cần (0s)" : `${(m.separationMs / 1000).toFixed(2)} giây`],
    ["Dò/dựng hợp âm (JS)", `${m.analysisMs} ms`],
    ["Đánh lại Guitar (Web Audio)", `${m.guitarRenderMs} ms`],
    ["TỔNG THỜI GIAN", `${(m.totalMs / 1000).toFixed(2)} giây`],
    [
      "RAM JS đỉnh (Worker / Trang)",
      `${m.workerPeakHeapMb !== null ? `${m.workerPeakHeapMb} MB` : "N/A"} / ${m.mainPeakHeapMb !== null ? `${m.mainPeakHeapMb} MB` : "N/A"}`,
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

async function runFilePipeline(params: {
  title: string;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  decodeMs: number;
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
    progressTimer.textContent =
      curHeap !== null ? `${sec} giây • RAM trang: ${curHeap} MB` : `${sec} giây`;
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
          if (msg.capabilities.warningVi) showBanner(backendWarning, msg.capabilities.warningVi);
        } else if (msg.type === "progress") {
          let overallPct = 5;
          if (msg.stage === "download") overallPct = Math.round(5 + msg.percent * 0.25);
          else if (msg.stage === "load_model") overallPct = 32;
          else if (msg.stage === "separate") overallPct = Math.round(35 + msg.percent * 0.5);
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

      worker.postMessage(
        {
          type: "run_stage1",
          baseUrl: window.location.href,
          left: params.left,
          right: params.right,
          sampleRate: params.sampleRate,
        },
        [params.left.buffer, params.right.buffer],
      );
    });

    progressFill.style.width = "93%";
    progressText.textContent = "Đang đánh lại đệm Guitar Ballad 4/4 (Web Audio 6 dây thật)...";

    const nextState: ActiveSessionState = {
      projectId: `proj_${Date.now()}`,
      title: params.title,
      author: "",
      sourceMode: "file",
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
  const state: ActiveSessionState = {
    projectId: proj.id,
    title: proj.title,
    author: proj.author || "",
    sourceMode: proj.sourceMode || "file",
    analysis: proj.analysis,
    timedLines: proj.timedLines,
    vocalsMono: null,
    sampleRate: 44100,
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
  showBanner(infoBanner, `Đã mở lại dự án "${proj.title}".`);
}

// ================= LOGIC CHẾ ĐỘ 2: LÀM TỪ LINK =================

function getActivePlaybackTimeSec(): number {
  if (ytController && ytController.isReady()) {
    return ytController.getCurrentTime();
  }
  if (localClockRunning) {
    return localClockAccumSec + (performance.now() - localClockLastPerf) / 1000;
  }
  return localClockAccumSec;
}

function setLocalClock(seconds: number): void {
  localClockAccumSec = Math.max(0, seconds);
  localClockLastPerf = performance.now();
}

function toggleLocalClock(forceRun?: boolean): void {
  const shouldRun = forceRun !== undefined ? forceRun : !localClockRunning;
  if (shouldRun && !localClockRunning) {
    localClockLastPerf = performance.now();
    localClockRunning = true;
    btnLocalClockToggle.textContent = "⏸ Tạm dừng đồng hồ";
  } else if (!shouldRun && localClockRunning) {
    localClockAccumSec += (performance.now() - localClockLastPerf) / 1000;
    localClockRunning = false;
    btnLocalClockToggle.textContent = "▶ Đồng hồ tự chạy";
  }
}

const SAMPLE_TITLE = "Chiều Mưa Phố Vắng (Mẫu thử)";

const isSampleLyrics = () => linkChordproInput.value.trim() === SAMPLE_CHORDPRO;

/** Bỏ bài mẫu khi người dùng mở video thật, tránh tưởng đó là lời của video. */
function clearSampleLyrics(): void {
  if (!isSampleLyrics()) return;
  linkChordproInput.value = "";
  if (linkTitleInput.value === SAMPLE_TITLE) linkTitleInput.value = "";
  syncParsedChordProFromTextarea();
}

function syncParsedChordProFromTextarea(): void {
  const raw = linkChordproInput.value;
  $<HTMLDivElement>("sample-warn").classList.toggle("hidden", !isSampleLyrics());
  if (!raw.trim()) {
    linkTimedLines = [];
    nextLineCursor = 0;
    chordsAreSuggested = false;
    if (keySource === "lyrics") {
      keySource = "";
      linkKeySelect.value = "";
    }
    wordReview.classList.add("hidden");
    saveDraft();
    linkParsedPreview.classList.add("hidden");
    linkTimingWrap.classList.add("hidden");
    showBanner(linkChordWarn, null);
    renderTapCueUI();
    updateLinkRenderButtonState();
    return;
  }

  const parsed = parseChordProLyrics(raw);
  if (parsed.invalidChords.length > 0) {
    showBanner(
      linkChordWarn,
      `Có ký hiệu hợp âm chưa nhận diện được: ${parsed.invalidChords.join(", ")}. Hãy dùng dạng chuẩn như [C], [Am], [F#m], [G7], [C/G].`,
    );
  } else {
    showBanner(linkChordWarn, null);
  }

  // Giữ lại các mốc thời gian cũ cho những dòng cùng chỉ số nếu người dùng chỉ sửa nhỏ lời
  const oldLines = linkTimedLines;
  const initial = createInitialTimedLines(parsed.lines);
  const retimed = oldLines.some((l) => l.measured) ? retimeEditedLines(oldLines, initial) : null;
  const fresh = retimed ?? initial.map((ln, idx) => {
    // Lời khác hẳn bản máy nghe -> mốc cũ không còn đúng
    if (oldLines.some((l) => l.measured)) return ln;
    const prev = oldLines[idx];
    if (prev && prev.startSec !== null) {
      return applyLineTiming(ln, prev.startSec, prev.endSec);
    }
    return ln;
  });

  linkTimedLines = fresh;
  if (retimed) nextLineCursor = linkTimedLines.length;
  else if (oldLines.some((l) => l.measured)) nextLineCursor = 0;
  if (nextLineCursor > linkTimedLines.length) nextLineCursor = linkTimedLines.length;

  // Suy tông từ hợp âm người dùng tự nhập (không đè tông đã dò/đã chọn, không suy từ hợp âm gợi ý)
  const totalChords = parsed.lines.reduce((acc, l) => acc + l.chords.length, 0);
  if ((keySource === "" || keySource === "lyrics") && !chordsAreSuggested) {
    const known = totalChords > 0 && linkKeySelect.querySelector(`option[value="${parsed.suggestedKey}"]`);
    linkKeySelect.value = known ? parsed.suggestedKey : "";
    keySource = known ? "lyrics" : "";
  }

  // Hiển thị xem trước hợp âm + lời đã tách
  linkParsedSummary.textContent = `Đã tách ${parsed.lines.length} câu • ${totalChords} hợp âm • Tông: ${linkKeySelect.value || "chưa dò"}`;
  linkParsedLines.innerHTML = "";
  for (const ln of parsed.lines) {
    const row = document.createElement("div");
    row.className = "preview-line";
    const chordBadges = ln.chords.map((c) => `<span class="chord-tag">${c.chord}</span>`).join("");
    const textSpan = document.createElement("span");
    textSpan.textContent = ln.plainText || "(Đoạn nhạc không lời)";
    row.innerHTML = chordBadges;
    row.appendChild(textSpan);
    linkParsedLines.appendChild(row);
  }
  linkParsedPreview.classList.remove("hidden");

  renderTapCueUI();
  renderLinkTimingTable();
  renderWordReview();
  updateLinkRenderButtonState();
  saveDraft();
}

/** Danh sách chữ máy nghe được: chữ chưa chắc tô vàng, chạm để sửa. */
function renderWordReview(): void {
  const show = linkTimedLines.some((l) => l.measured);
  wordReview.classList.toggle("hidden", !show);
  wordReviewLines.innerHTML = "";
  if (!show) return;

  linkTimedLines.forEach((line, li) => {
    const row = document.createElement("div");
    row.className = "review-line";
    line.words.forEach((word, wi) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `review-word${word.uncertain ? " uncertain" : ""}`;
      chip.textContent = word.text;
      chip.onclick = () => editWord(chip, li, wi);
      row.appendChild(chip);
    });
    wordReviewLines.appendChild(row);
  });
}

function editWord(chip: HTMLButtonElement, li: number, wi: number): void {
  const input = document.createElement("input");
  input.className = "review-edit";
  input.value = linkTimedLines[li].words[wi].text;
  chip.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const commit = (save: boolean) => {
    if (done) return;
    done = true;
    const text = input.value.normalize("NFC").replace(/[[\]]/g, "").trim();
    if (save && text) {
      const line = linkTimedLines[li];
      // Gõ thành 2 chữ trở lên thì chia đều khoảng thời gian của chữ cũ
      const parts = text.split(/\s+/);
      const old = line.words[wi];
      const step = (old.end - old.start) / parts.length;
      line.words.splice(
        wi,
        1,
        ...parts.map((p, k) => ({ text: p, start: old.start + k * step, end: old.start + (k + 1) * step })),
      );
      for (const c of line.chords) if (c.wordIndex > wi) c.wordIndex += parts.length - 1;
      line.plainText = line.words.map((w) => w.text).join(" ");
      linkChordproInput.value = linesToChordPro(linkTimedLines);
      syncParsedChordProFromTextarea();
    } else {
      renderWordReview();
    }
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit(true);
    if (e.key === "Escape") commit(false);
  });
  input.addEventListener("blur", () => commit(true));
}

// ----- Giữ bài đang làm dở để trang lỡ tải lại cũng không mất -----
const DRAFT_KEY = "kg_link_draft_v1";

function saveDraft(): void {
  try {
    if (!linkChordproInput.value.trim()) {
      localStorage.removeItem(DRAFT_KEY);
      return;
    }
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        text: linkChordproInput.value,
        url: linkUrlInput.value,
        title: linkTitleInput.value,
        author: linkAuthorInput.value,
        key: linkKeySelect.value,
        keySource,
        chordsAreSuggested,
        bpm: linkBpmInput.value,
        meter: linkMeterSelect.value,
        lines: linkTimedLines,
        cursor: nextLineCursor,
      }),
    );
  } catch {
    // Bộ nhớ đầy hoặc chế độ riêng tư: bỏ qua
  }
}

function restoreDraft(): boolean {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    if (!d?.text || !Array.isArray(d.lines)) return false;
    linkChordproInput.value = d.text;
    linkUrlInput.value = d.url || "";
    linkTitleInput.value = d.title || "";
    linkAuthorInput.value = d.author || "";
    linkKeySelect.value = d.key || "";
    keySource = d.keySource || "";
    chordsAreSuggested = Boolean(d.chordsAreSuggested);
    linkBpmInput.value = d.bpm || "";
    linkMeterSelect.value = d.meter || "4";
    linkTimedLines = d.lines;
    nextLineCursor = d.cursor || 0;
    syncParsedChordProFromTextarea();
    return true;
  } catch {
    return false;
  }
}

function renderTapCueUI(): void {
  const total = linkTimedLines.length;
  if (total === 0) {
    tapCueStatus.textContent = "Hãy dán lời có hợp âm ở mục 2 rồi bấm phát video ở mục 1.";
    tapCueCurrent.textContent = "—";
    tapCueNext.textContent = "";
    tapNextLabel.textContent = "Câu tiếp";
    tapNextSub.textContent = "Bấm khi câu bắt đầu hát";
    return;
  }

  if (nextLineCursor < total) {
    const cur = linkTimedLines[nextLineCursor];
    const nxt = linkTimedLines[nextLineCursor + 1];
    tapCueStatus.textContent = `Bấm "Câu tiếp" đúng lúc bắt đầu câu ${nextLineCursor + 1}/${total}:`;
    tapCueCurrent.textContent = cur.plainText || `[${cur.chords.map((c) => c.chord).join(" ")}]`;
    tapCueNext.textContent = nxt ? `Tiếp theo: ${nxt.plainText}` : "Đây là câu cuối cùng.";
    tapNextLabel.textContent = "Câu tiếp";
    tapNextSub.textContent = `Ghi mốc câu ${nextLineCursor + 1}/${total}`;
  } else {
    const last = linkTimedLines[total - 1];
    if (last.endSec === null) {
      tapCueStatus.textContent = `Đã ghi đầu câu cuối (${total}/${total}). Bấm để chốt lúc kết thúc câu cuối:`;
      tapCueCurrent.textContent = last.plainText;
      tapCueNext.textContent = "Sau khi chốt xong, bấm nút Tạo đệm Guitar bên dưới.";
      tapNextLabel.textContent = "Chốt câu cuối";
      tapNextSub.textContent = "Ghi mốc kết thúc bài";
    } else {
      tapCueStatus.textContent = `Đã lấy đủ mốc cho cả ${total}/${total} câu!`;
      tapCueCurrent.textContent = "Sẵn sàng đánh lại đệm Guitar 🎸";
      tapCueNext.textContent = "Bạn có thể chỉnh sửa lại từng mốc giây ở bảng bên dưới nếu cần.";
      tapNextLabel.textContent = "Đã xong hết câu";
      tapNextSub.textContent = "Bấm Làm lại nếu cần chỉnh";
    }
  }
}

function renderLinkTimingTable(): void {
  if (linkTimedLines.length === 0) {
    linkTimingWrap.classList.add("hidden");
    return;
  }
  linkTimingWrap.classList.remove("hidden");
  linkTimingRows.innerHTML = "";

  linkTimedLines.forEach((ln, idx) => {
    const row = document.createElement("div");
    row.className = `timing-row${idx === nextLineCursor ? " active-row" : ""}`;

    const num = document.createElement("div");
    num.className = "timing-row-num";
    num.textContent = `#${idx + 1}`;

    const startInp = document.createElement("input");
    startInp.type = "number";
    startInp.step = "0.1";
    startInp.min = "0";
    startInp.placeholder = "Bắt đầu";
    startInp.value = ln.startSec !== null ? String(ln.startSec) : "";
    startInp.title = "Mốc bắt đầu câu (giây)";
    startInp.onchange = () => {
      const s = startInp.value === "" ? null : Math.max(0, parseFloat(startInp.value));
      linkTimedLines[idx] = applyLineTiming(linkTimedLines[idx], s, linkTimedLines[idx].endSec);
      saveDraft();
    };

    const endInp = document.createElement("input");
    endInp.type = "number";
    endInp.step = "0.1";
    endInp.min = "0";
    endInp.placeholder = "Kết thúc";
    endInp.value = ln.endSec !== null ? String(ln.endSec) : "";
    endInp.title = "Mốc kết thúc câu (giây)";
    endInp.onchange = () => {
      const e = endInp.value === "" ? null : Math.max(0, parseFloat(endInp.value));
      linkTimedLines[idx] = applyLineTiming(linkTimedLines[idx], linkTimedLines[idx].startSec, e);
      saveDraft();
    };

    const textDiv = document.createElement("div");
    textDiv.className = "timing-row-text";
    const badges = ln.chords.map((c) => `<span class="chord-tag">${c.chord}</span>`).join("");
    const span = document.createElement("span");
    span.textContent = ln.plainText;
    textDiv.innerHTML = badges;
    textDiv.appendChild(span);

    row.append(num, startInp, endInp, textDiv);
    linkTimingRows.appendChild(row);
  });
  saveDraft();
}

async function handleLoadLink(): Promise<void> {
  showBanner(errorBanner, null);
  showBanner(infoBanner, null);
  const res = classifyInputLink(linkUrlInput.value);

  if (res.kind === "invalid" || res.kind === "blocked_platform") {
    showBanner(errorBanner, res.messageVi);
    return;
  }

  if (res.kind === "youtube" && res.youtubeId) {
    ytPlayerWrap.classList.remove("hidden");
    clearSampleLyrics();
    showBanner(infoBanner, res.messageVi);

    // Tự điền nhanh tên bài qua oEmbed chính thức của YouTube (nếu mạng cho phép)
    void fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(res.url)}&format=json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { title?: string; author_name?: string } | null) => {
        if (data?.title && !linkTitleInput.value.trim()) {
          linkTitleInput.value = data.title;
        }
        if (data?.author_name && !linkAuthorInput.value.trim()) {
          linkAuthorInput.value = data.author_name;
        }
      })
      .catch(() => {});

    if (!ytController) {
      ytController = new YouTubeEmbedController(ytPlayerHost, {
        onTitle: (title, author) => {
          if (title && !linkTitleInput.value.trim()) linkTitleInput.value = title;
          if (author && !linkAuthorInput.value.trim()) linkAuthorInput.value = author;
        },
        onError: (msg) => showBanner(errorBanner, msg),
      });
    }
    try {
      await ytController.loadVideo(res.youtubeId);
    } catch (err) {
      showBanner(
        errorBanner,
        `Không mở được trình phát YouTube: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return;
  }

  // Link tải file nhạc trực tiếp -> thử fetch, nếu CORS chặn thì mời tải về máy kéo vào Tab 1
  if (res.kind === "direct_audio") {
    btnLoadLink.disabled = true;
    showBanner(infoBanner, res.messageVi);
    try {
      const resp = await fetch(res.url, { mode: "cors" });
      if (!resp.ok) {
        throw new Error(`Máy chủ trả về lỗi HTTP ${resp.status}`);
      }
      const ctype = resp.headers.get("content-type") || "";
      if (ctype.includes("text/html")) {
        throw new Error("Link này trỏ tới trang web chứ không phải file nhạc trực tiếp.");
      }
      const blob = await resp.blob();
      const rawName = decodeURIComponent(new URL(res.url).pathname.split("/").pop() || "nhac_tu_link.mp3");
      const file = new File([blob], rawName, { type: blob.type || "audio/mpeg" });
      switchMode("file");
      setSelectedAudioFile(file);
      showBanner(
        infoBanner,
        `Đã tải trực tiếp "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB). Hãy tích xác nhận bản quyền rồi bấm Bắt đầu.`,
      );
    } catch (err) {
      showBanner(
        errorBanner,
        `Trình duyệt không thể tải trực tiếp link này (thường do trang nguồn chặn CORS hoặc không phải link file nhạc). Nhờ bạn tải file nhạc đó về máy rồi kéo thả vào tab "Đưa file nhạc". (${err instanceof Error ? err.message : ""})`,
      );
    } finally {
      btnLoadLink.disabled = false;
    }
  }
}

function handleTapTempo(): void {
  const nowSec = performance.now() / 1000;
  if (tapTimestampsSec.length > 0 && nowSec - tapTimestampsSec[tapTimestampsSec.length - 1] > 2.4) {
    tapTimestampsSec = [];
  }
  tapTimestampsSec.push(nowSec);
  if (tapTimestampsSec.length > 12) tapTimestampsSec.shift();

  const bpm = computeTapTempoBpm(tapTimestampsSec);
  if (bpm !== null) {
    linkBpmInput.value = String(bpm);
    saveDraft();
    tapTempoSub.textContent = `Đã đo: ${bpm} BPM (${tapTimestampsSec.length} nhịp)`;
  } else {
    tapTempoSub.textContent = "Bấm thêm vài nhịp đều tay...";
  }
}

function handleTapNextLine(): void {
  if (linkTimedLines.length === 0) {
    showBanner(errorBanner, "Hãy dán lời có hợp âm ở mục 2 trước khi bấm Câu tiếp.");
    return;
  }
  // Nếu không có video YouTube đang chạy, tự bật đồng hồ nội bộ khi bấm lần đầu
  if ((!ytController || !ytController.isReady()) && !localClockRunning) {
    toggleLocalClock(true);
  }
  const tNow = Math.round(getActivePlaybackTimeSec() * 100) / 100;

  if (nextLineCursor < linkTimedLines.length) {
    // Khép câu trước đó bằng mốc đầu câu này (nếu chưa có mốc kết thúc)
    if (nextLineCursor > 0) {
      const prev = linkTimedLines[nextLineCursor - 1];
      if (prev.startSec !== null && (prev.endSec === null || prev.endSec <= prev.startSec)) {
        const prevEnd = Math.max(prev.startSec + 0.3, tNow - 0.05);
        linkTimedLines[nextLineCursor - 1] = applyLineTiming(prev, prev.startSec, prevEnd);
      }
    }
    const cur = linkTimedLines[nextLineCursor];
    linkTimedLines[nextLineCursor] = applyLineTiming(cur, tNow, null);
    nextLineCursor++;
  } else {
    // Đang ở sau câu cuối -> chốt mốc kết thúc câu cuối
    const lastIdx = linkTimedLines.length - 1;
    const last = linkTimedLines[lastIdx];
    if (last.startSec !== null && last.endSec === null) {
      const endSec = Math.max(last.startSec + 0.4, tNow);
      linkTimedLines[lastIdx] = applyLineTiming(last, last.startSec, endSec);
    }
  }

  renderTapCueUI();
  renderLinkTimingTable();
}

function handleSeekBack5(): void {
  if (ytController && ytController.isReady()) {
    ytController.seekRelative(-5);
  } else {
    setLocalClock(getActivePlaybackTimeSec() - 5);
  }
}

function handleUndoLastLine(): void {
  if (linkTimedLines.length === 0) return;

  // Nếu vừa chốt endSec câu cuối -> mở lại endSec trước
  const lastIdx = linkTimedLines.length - 1;
  if (nextLineCursor === linkTimedLines.length && linkTimedLines[lastIdx].endSec !== null) {
    linkTimedLines[lastIdx] = applyLineTiming(
      linkTimedLines[lastIdx],
      linkTimedLines[lastIdx].startSec,
      null,
    );
    const rewindTarget = Math.max(0, (linkTimedLines[lastIdx].startSec ?? 0) - 2.0);
    if (ytController && ytController.isReady()) ytController.seekTo(rewindTarget);
    else setLocalClock(rewindTarget);
    renderTapCueUI();
    renderLinkTimingTable();
    return;
  }

  if (nextLineCursor <= 0) return;
  nextLineCursor--;
  const clearedStart = linkTimedLines[nextLineCursor].startSec;
  linkTimedLines[nextLineCursor] = applyLineTiming(linkTimedLines[nextLineCursor], null, null);
  if (nextLineCursor > 0) {
    linkTimedLines[nextLineCursor - 1] = applyLineTiming(
      linkTimedLines[nextLineCursor - 1],
      linkTimedLines[nextLineCursor - 1].startSec,
      null,
    );
  }
  const prevRef =
    nextLineCursor > 0
      ? linkTimedLines[nextLineCursor - 1].startSec ?? clearedStart ?? 0
      : Math.max(0, (clearedStart ?? 3) - 3);
  const rewindTo = Math.max(0, prevRef - 2.5);
  if (ytController && ytController.isReady()) ytController.seekTo(rewindTo);
  else setLocalClock(rewindTo);

  renderTapCueUI();
  renderLinkTimingTable();
}

function handleResetTimings(): void {
  linkTimedLines = linkTimedLines.map((ln) => ({ ...applyLineTiming(ln, null, null), measured: false }));
  renderWordReview();
  nextLineCursor = 0;
  toggleLocalClock(false);
  setLocalClock(0);
  renderTapCueUI();
  renderLinkTimingTable();
}

async function handleLinkRenderGuitar(): Promise<void> {
  if (isRunning) return;
  if (!linkRightsCheckbox.checked) {
    showBanner(errorBanner, 'Bạn cần tích xác nhận "Tôi có quyền sử dụng bài hát này" trước khi tạo đệm guitar.');
    return;
  }
  showBanner(errorBanner, null);
  showBanner(infoBanner, null);
  isRunning = true;
  updateLinkRenderButtonState();

  const t0 = performance.now();
  try {
    // Chưa dò được thì vẫn đánh đàn bằng giá trị tạm và nói rõ, không coi như đã dò
    const bpmAssumed = !parseFloat(linkBpmInput.value);
    const keyAssumed = !linkKeySelect.value;
    const bpm = parseFloat(linkBpmInput.value) || 84;
    const key = linkKeySelect.value || "C";
    const beatsPerBar = parseInt(linkMeterSelect.value, 10) || 4;

    const tAn0 = performance.now();
    const analysis = buildSongAnalysisFromTimedLyrics({
      timedLines: linkTimedLines,
      bpm,
      key,
      beatsPerBar,
    });
    analysis.tempoAssumed = bpmAssumed;
    analysis.keyAssumed = keyAssumed;
    const analysisMs = Math.round(performance.now() - tAn0);

    const title = linkTitleInput.value.trim() || "Bài hát từ link";
    const author = linkAuthorInput.value.trim();

    const nextState: ActiveSessionState = {
      projectId: `proj_link_${Date.now()}`,
      title,
      author,
      sourceMode: "link",
      analysis,
      timedLines: linkTimedLines.map((l) => ({ ...l })),
      vocalsMono: null, // Chế độ link: KHÔNG trích âm thanh YouTube, chỉ phát tiếng guitar do app tạo
      sampleRate: 44100,
      transposeSemitones: 0,
      metrics: {
        backendLabel: "Làm từ link + Hợp âm (100% Web Audio)",
        modelLabel: "Không dùng model tách nhạc",
        modelSizeMb: 0,
        modelFromCache: true,
        modelLoadMs: 0,
        separationMs: 0,
        analysisMs,
        decodeMs: 0,
        guitarRenderMs: 0,
        totalMs: 0,
        workerPeakHeapMb: null,
        mainPeakHeapMb: readMainHeapMb(),
        crossOriginIsolated: window.crossOriginIsolated,
        wasmThreads: 1,
        audioDurationSec: analysis.durationSec,
        segmentsProcessed: 0,
        deviceMemoryGb: readDeviceMemoryGb(),
      },
      guitarBlobUrl: null,
      compareBlobUrl: null,
    };

    const guitarMs = await renderGuitarAndBindPlayers(nextState);
    nextState.metrics.guitarRenderMs = guitarMs;
    nextState.metrics.totalMs = Math.round(performance.now() - t0);
    nextState.metrics.mainPeakHeapMb = readMainHeapMb();

    activeState = nextState;
    transposeSelect.value = "0";
    renderChordsTable(nextState.analysis.measures, 0);
    renderMetricsPanel(nextState);
    resultCard.classList.remove("hidden");
    resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
    showBanner(
      infoBanner,
      `Đã tạo xong đệm Guitar 6 dây thật (${analysis.measures.length} ô nhịp 4/4, ${analysis.tempoBpm} BPM) trong ${nextState.metrics.totalMs} ms!` +
        (bpmAssumed ? " Chưa có BPM nên đang đánh tạm ở 84 — hãy bấm Gõ nhịp để chỉnh." : "") +
        (keyAssumed ? " Chưa dò được tông (đang tạm ghi C)." : ""),
    );
  } catch (err) {
    showBanner(errorBanner, err instanceof Error ? err.message : String(err));
  } finally {
    isRunning = false;
    updateLinkRenderButtonState();
  }
}

async function handleGeminiAnalyzeAndRenderGuitar(): Promise<void> {
  if (isRunning) return;
  showBanner(geminiError, null);
  showBanner(geminiNote, null);
  showBanner(errorBanner, null);
  showBanner(infoBanner, null);

  const rawUrl = linkUrlInput.value.trim();
  const cls = classifyInputLink(rawUrl);
  if (cls.kind !== "youtube" || !cls.youtubeId) {
    const msg =
      cls.kind === "blocked_platform"
        ? `Gemini API chỉ phân tích được link YouTube công khai (không hỗ trợ ${cls.platformName || "trang này"}). Hãy dán link YouTube hoặc dùng tab "Đưa file nhạc".`
        : "Hãy dán một link YouTube công khai (youtube.com/watch?v=... hoặc youtu.be/...) vào ô ở trên trước.";
    showBanner(geminiError, msg);
    return;
  }

  const apiKey = geminiApiKeyInput.value.trim();
  if (!apiKey) {
    showBanner(
      geminiError,
      'Bạn chưa nhập Gemini API Key. Bấm "(Lấy key tại Google AI Studio ↗)" rồi dán key vào ô trên (chỉ dán 1 lần, lưu trên máy bạn).',
    );
    geminiApiKeyInput.focus();
    return;
  }

  if (!geminiRightsCheckbox.checked && !linkRightsCheckbox.checked) {
    showBanner(
      geminiError,
      'Vui lòng tích ô "Tôi có quyền sử dụng bài hát này" trước khi phân tích và tạo đệm Guitar.',
    );
    return;
  }
  geminiRightsCheckbox.checked = true;
  linkRightsCheckbox.checked = true;

  // Lưu API key & model vào máy người dùng để lần sau không cần nhập lại
  try {
    localStorage.setItem("kg_gemini_api_key", apiKey);
    localStorage.setItem("kg_gemini_model", geminiModelSelect.value);
  } catch {
    // Bỏ qua nếu trình duyệt chặn localStorage
  }

  // Mở sẵn khung phát YouTube chính thức (không che/ẩn) để đối chiếu nghe cùng bản guitar
  if (!ytController || !ytController.isReady()) {
    void handleLoadLink();
  }

  const model = (geminiModelSelect.value as GeminiModelId) || "gemini-helium";
  const modelMeta = GEMINI_MODELS[model] || GEMINI_MODELS["gemini-helium"];

  isRunning = true;
  btnGeminiAutoGuitar.disabled = true;
  updateLinkRenderButtonState();
  geminiProgress.classList.remove("hidden");
  geminiProgressFill.style.width = "12%";

  let activeModelLabel: string = modelMeta.id;
  let statusPrefix = `Đang gửi link YouTube cho ${activeModelLabel} nghe nhạc & đo nhịp`;
  const t0 = performance.now();
  geminiProgressText.textContent = `${statusPrefix} (0 giây)...`;

  geminiAbort = new AbortController();
  const ticker = window.setInterval(() => {
    const sec = Math.floor((performance.now() - t0) / 1000);
    // Thanh tiến độ tăng mượt theo thời gian thực tới 80%
    const pct = Math.min(80, Math.round(12 + (1 - Math.exp(-sec / 25)) * 68));
    geminiProgressFill.style.width = `${pct}%`;
    geminiProgressText.textContent = `${statusPrefix} (${sec} giây)...`;
  }, 1000);

  try {
    const analyzed = await analyzeYoutubeWithGemini({
      youtubeVideoId: cls.youtubeId,
      apiKey,
      model,
      fallbackTitle: linkTitleInput.value.trim() || undefined,
      signal: geminiAbort.signal,
      onChars: (chars, m) => {
        statusPrefix = `${m} đang trả hợp âm & lời (${chars} ký tự)`;
      },
      onFallback: (from, to, reason) => {
        activeModelLabel = to;
        statusPrefix =
          reason === "slow"
            ? `${from} chờ lâu / ngắt kết nối — đang tự chuyển sang ${to} nhanh hơn`
            : `${from} chưa mở trên gói Miễn phí — đang tự chuyển sang ${to} (miễn phí)`;
        const sec = Math.floor((performance.now() - t0) / 1000);
        geminiProgressText.textContent = `${statusPrefix} (${sec} giây)...`;
        // Lưu ngay model mới để lần sau bấm không còn tốn thời gian thử lại model cũ
        geminiModelSelect.value = to;
        try {
          localStorage.setItem("kg_gemini_model", to);
        } catch {
          // ignore
        }
      },
    });

    window.clearInterval(ticker);
    geminiProgressFill.style.width = "85%";
    geminiProgressText.textContent = `Đã dò xong (${analyzed.analysis.measures.length} ô nhịp 4/4, ${analyzed.analysis.tempoBpm} BPM, tông ${analyzed.analysis.key}). Đang đánh lại tiếng Guitar 6 dây thật...`;

    // Điền toàn bộ kết quả vào Mục 2 & Mục 3 để anh sửa dễ dàng nếu muốn
    toggleLocalClock(false);
    setLocalClock(0);
    linkTimedLines = analyzed.timedLines;
    nextLineCursor = analyzed.timedLines.length;
    chordsAreSuggested = false;
    keySource = "detected";
    linkKeySelect.value = analyzed.analysis.key;
    linkBpmInput.value = String(analyzed.analysis.tempoBpm);
    linkMeterSelect.value = "4";
    tapTempoSub.textContent = `Gemini đã đo ${analyzed.analysis.tempoBpm} BPM (có thể bấm lại để chỉnh)`;
    linkTitleInput.value = analyzed.title;
    linkAuthorInput.value = analyzed.author;
    if (analyzed.timedLines.length > 0) {
      linkChordproInput.value = linesToChordPro(analyzed.timedLines);
      syncParsedChordProFromTextarea();
    }

    // Dựng NGAY bản đệm Guitar 6 dây thật từ lưới ô nhịp bài gốc do Gemini phân tích!
    const nextState: ActiveSessionState = {
      projectId: `proj_gemini_${Date.now()}`,
      title: analyzed.title,
      author: analyzed.author,
      sourceMode: "link",
      analysis: analyzed.analysis,
      timedLines: analyzed.timedLines.map((l) => ({ ...l })),
      vocalsMono: null, // Không trích âm thanh gốc của YouTube — 100% tiếng guitar do app tạo
      sampleRate: 44100,
      transposeSemitones: 0,
      metrics: {
        backendLabel: `Gemini API (${analyzed.modelUsed}) + Guitar 6 dây Web Audio`,
        modelLabel: `${analyzed.modelUsed} (YouTube URL)`,
        modelSizeMb: 0,
        modelFromCache: true,
        modelLoadMs: 0,
        separationMs: 0,
        analysisMs: analyzed.elapsedMs,
        decodeMs: 0,
        guitarRenderMs: 0,
        totalMs: 0,
        workerPeakHeapMb: null,
        mainPeakHeapMb: readMainHeapMb(),
        crossOriginIsolated: window.crossOriginIsolated,
        wasmThreads: 1,
        audioDurationSec: analyzed.analysis.durationSec,
        segmentsProcessed: analyzed.analysis.measures.length,
        deviceMemoryGb: readDeviceMemoryGb(),
      },
      guitarBlobUrl: null,
      compareBlobUrl: null,
    };

    const guitarMs = await renderGuitarAndBindPlayers(nextState);
    nextState.metrics.guitarRenderMs = guitarMs;
    nextState.metrics.totalMs = Math.round(performance.now() - t0);
    nextState.metrics.mainPeakHeapMb = readMainHeapMb();

    activeState = nextState;
    transposeSelect.value = "0";
    renderChordsTable(nextState.analysis.measures, 0);
    renderMetricsPanel(nextState);
    resultCard.classList.remove("hidden");

    geminiProgressFill.style.width = "100%";
    geminiProgressText.textContent = "Hoàn tất! Đã tạo xong đệm Guitar 6 dây bám theo bài gốc.";
    const fbNote = analyzed.fallbackFrom
      ? ` (Key ở gói Miễn phí nên app tự chuyển từ ${analyzed.fallbackFrom} sang ${analyzed.modelUsed}).`
      : "";
    showBanner(
      geminiNote,
      `Đã phân tích bằng ${analyzed.modelUsed} và đánh xong đệm Guitar (${analyzed.analysis.measures.length} ô nhịp 4/4, ${analyzed.analysis.tempoBpm} BPM, tông ${analyzed.analysis.key}, ${analyzed.timedLines.length} câu lời) trong ${(nextState.metrics.totalMs / 1000).toFixed(1)} giây.${fbNote} Kéo xuống để nghe, sửa ô nhịp hoặc đổi tông -6..+6.`,
    );
    resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    window.clearInterval(ticker);
    geminiProgress.classList.add("hidden");
    const msg =
      err instanceof DOMException && err.name === "AbortError"
        ? "Đã hủy yêu cầu phân tích Gemini."
        : err instanceof Error
          ? err.message
          : String(err);
    showBanner(geminiError, msg);
  } finally {
    window.clearInterval(ticker);
    geminiAbort = null;
    isRunning = false;
    btnGeminiAutoGuitar.disabled = false;
    updateLinkRenderButtonState();
  }
}

// ================= GẮN SỰ KIỆN =================

tabFile.addEventListener("click", () => switchMode("file"));
tabLink.addEventListener("click", () => switchMode("link"));

// Chế độ 1 (File)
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
    const cls = classifyInputLink(text);
    if (cls.kind === "youtube") {
      switchMode("link");
      linkUrlInput.value = text.trim();
      void handleLoadLink();
    } else {
      showBanner(errorBanner, cls.messageVi);
    }
  }
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) setSelectedAudioFile(file);
});

window.addEventListener("paste", (e: ClipboardEvent) => {
  // Bỏ qua nếu đang dán chữ vào ô nhập liệu (ô link, ô lời, ô tên bài...)
  const tag = (document.activeElement?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") return;

  const items = e.clipboardData?.items;
  if (items) {
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f && (f.type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|flac)$/i.test(f.name))) {
          switchMode("file");
          setSelectedAudioFile(f);
          return;
        }
      }
    }
  }
  const pastedText = (e.clipboardData?.getData("text") || "").trim();
  if (BLOCKED_STREAM_HOSTS.test(pastedText)) {
    const cls = classifyInputLink(pastedText);
    if (cls.kind === "youtube") {
      switchMode("link");
      linkUrlInput.value = pastedText;
      void handleLoadLink();
    } else {
      showBanner(errorBanner, cls.messageVi);
    }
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
    await runFilePipeline({
      title: selectedFile.name.replace(/\.[^.]+$/, ""),
      left: decoded.left,
      right: decoded.right,
      sampleRate: decoded.sampleRate,
      decodeMs,
    });
  } catch (err) {
    showBanner(
      errorBanner,
      `Không đọc được file nhạc: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
});

btnSynthetic.addEventListener("click", async () => {
  if (isRunning) return;
  const t0 = performance.now();
  const synth = generateSyntheticBallad44(44100);
  const decodeMs = Math.round(performance.now() - t0);
  const left = new Float32Array(synth.mix);
  const right = new Float32Array(synth.mix);
  await runFilePipeline({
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

// Chế độ 2 (Link)
btnLoadLink.addEventListener("click", () => void handleLoadLink());
linkUrlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void handleLoadLink();
  }
});
btnFillSampleLyrics.addEventListener("click", () => {
  linkChordproInput.value = SAMPLE_CHORDPRO;
  if (!linkTitleInput.value.trim()) linkTitleInput.value = SAMPLE_TITLE;
  syncParsedChordProFromTextarea();
});

btnSearchChords.addEventListener("click", () => {
  const title = linkTitleInput.value.trim();
  const author = linkAuthorInput.value.trim();
  if (!title) {
    showBanner(errorBanner, "Hãy dán link YouTube hoặc nhập tên bài hát trước để tìm hợp âm.");
    return;
  }
  const q = encodeURIComponent(`${title} ${author} hợp âm lời bài hát`.trim());
  window.open(`https://www.google.com/search?q=${q}`, "_blank", "noopener,noreferrer");
  showBanner(
    infoBanner,
    `Đã mở trang tìm hợp âm cho "${title}". Bạn copy lời/hợp âm rồi quay lại bấm "📋 Dán nhanh" (hỗ trợ cả dạng [Am]lời lẫn dạng hợp âm nằm dòng trên).`,
  );
});

btnPasteLyrics.addEventListener("click", async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (!clip.trim()) {
      showBanner(errorBanner, "Bộ nhớ tạm đang trống. Hãy copy lời bài hát trước rồi bấm Dán nhanh.");
      return;
    }
    const merged = convertChordsAboveLyricsToInline(clip);
    linkChordproInput.value = merged;
    syncParsedChordProFromTextarea();
    showBanner(errorBanner, null);
    showBanner(
      infoBanner,
      merged !== clip.normalize("NFC")
        ? "Đã dán và tự động gộp hợp âm dòng trên vào đúng vị trí từng chữ!"
        : "Đã dán lời bài hát vào khung. Nếu chưa có hợp âm, bấm '✨ Tự gắn hợp âm lên lời'.",
    );
  } catch {
    showBanner(
      errorBanner,
      "Trình duyệt trên điện thoại cần bạn chạm giữ trực tiếp vào ô lời bên dưới rồi chọn Dán (Paste).",
    );
  }
});

btnAutoSuggestChords.addEventListener("click", () => {
  const raw = linkChordproInput.value.trim();
  if (!raw) {
    showBanner(errorBanner, "Hãy dán lời bài hát vào ô bên dưới trước khi bấm Tự gắn hợp âm.");
    return;
  }
  if (keySource === "detected" && /\[[^\]]+\]/.test(raw)) {
    if (!window.confirm("Ô lời đang có hợp âm dò từ file nhạc. Thay bằng hợp âm gợi ý?")) return;
  }
  chordsAreSuggested = true;
  if (keySource === "lyrics") {
    keySource = "";
    linkKeySelect.value = "";
  }
  const key = linkKeySelect.value || "C";
  const prog = (linkProgressionSelect.value as BalladProgressionId) || "sad_vi";
  linkChordproInput.value = autoSuggestChordsForPlainLyrics(raw, key, prog);
  syncParsedChordProFromTextarea();
  showBanner(errorBanner, null);
  showBanner(
    infoBanner,
    `Hợp âm gợi ý, có thể không đúng bài. ` +
      (linkKeySelect.value
        ? `Đã gắn theo tông ${key}. `
        : "Chưa dò được tông nên tạm gắn theo vòng tông C — bạn có thể chọn tông rồi bấm lại. ") +
      "Nghe video và sửa những chỗ cần chỉnh nhé!",
  );
});
linkChordproInput.addEventListener("input", syncParsedChordProFromTextarea);
linkKeySelect.addEventListener("change", () => {
  keySource = linkKeySelect.value ? "user" : "";
  saveDraft();
});
for (const el of [linkBpmInput, linkTitleInput, linkAuthorInput, linkMeterSelect]) {
  el.addEventListener("change", saveDraft);
}
linkRightsCheckbox.addEventListener("change", () => {
  geminiRightsCheckbox.checked = linkRightsCheckbox.checked;
  updateLinkRenderButtonState();
});
geminiRightsCheckbox.addEventListener("change", () => {
  linkRightsCheckbox.checked = geminiRightsCheckbox.checked;
  updateLinkRenderButtonState();
});

// Khôi phục Gemini API key & model đã lưu cục bộ trong trình duyệt máy người dùng
try {
  const savedKey = localStorage.getItem("kg_gemini_api_key");
  if (savedKey) geminiApiKeyInput.value = savedKey;
  const savedModel = localStorage.getItem("kg_gemini_model");
  if (
    savedModel === "gemini-helium" ||
    savedModel === "gemini-3.5-flash-lite" ||
    savedModel === "gemini-3.8-flash" ||
    savedModel === "gemini-4-neon"
  ) {
    geminiModelSelect.value = savedModel;
  }
} catch {
  // Bỏ qua nếu localStorage bị khóa
}

geminiApiKeyInput.addEventListener("change", () => {
  try {
    const v = geminiApiKeyInput.value.trim();
    if (v) localStorage.setItem("kg_gemini_api_key", v);
    else localStorage.removeItem("kg_gemini_api_key");
  } catch {
    // ignore
  }
});
geminiModelSelect.addEventListener("change", () => {
  try {
    localStorage.setItem("kg_gemini_model", geminiModelSelect.value);
  } catch {
    // ignore
  }
});
btnToggleGeminiKey.addEventListener("click", () => {
  const isPwd = geminiApiKeyInput.type === "password";
  geminiApiKeyInput.type = isPwd ? "text" : "password";
  btnToggleGeminiKey.textContent = isPwd ? "🙈" : "👁";
});
btnGeminiAutoGuitar.addEventListener("click", () => void handleGeminiAnalyzeAndRenderGuitar());
btnGeminiCancel.addEventListener("click", () => {
  geminiAbort?.abort();
});

// Dùng pointerdown cho 2 nút gõ nhịp & câu tiếp để không bị trễ cảm ứng trên điện thoại
btnTapTempo.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  handleTapTempo();
});
btnTapNextLine.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  handleTapNextLine();
});
btnSeekBack5.addEventListener("click", handleSeekBack5);
btnUndoLine.addEventListener("click", handleUndoLastLine);
btnResetTimings.addEventListener("click", handleResetTimings);
btnLocalClockToggle.addEventListener("click", () => toggleLocalClock());
btnLinkRenderGuitar.addEventListener("click", () => void handleLinkRenderGuitar());

// Phím tắt máy tính khi đang ở tab Làm từ link (không gõ trong ô nhập)
window.addEventListener("keydown", (e) => {
  if (currentMode !== "link") return;
  const tag = (document.activeElement?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.code === "KeyT") {
    e.preventDefault();
    handleTapTempo();
  } else if (e.code === "Space") {
    e.preventDefault();
    handleTapNextLine();
  } else if (e.code === "ArrowLeft") {
    e.preventDefault();
    handleSeekBack5();
  }
});

// Cập nhật đồng hồ video / đồng hồ nội bộ mỗi 100ms
window.setInterval(() => {
  if (currentMode === "link") {
    tapClockPill.textContent = `⏱ ${formatClock(getActivePlaybackTimeSec())}`;
  }
}, 100);

// Kết quả chung
transposeSelect.addEventListener("change", async () => {
  if (!activeState) return;
  activeState.transposeSemitones = parseInt(transposeSelect.value, 10) || 0;
  const ms = await renderGuitarAndBindPlayers(activeState);
  activeState.metrics.guitarRenderMs = ms;
  renderChordsTable(activeState.analysis.measures, activeState.transposeSemitones);
  renderMetricsPanel(activeState);
  showBanner(
    infoBanner,
    `Đã đổi tông (${activeState.transposeSemitones >= 0 ? "+" : ""}${activeState.transposeSemitones}) và đánh lại guitar trong ${ms} ms.`,
  );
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
    showBanner(
      errorBanner,
      `Hợp âm nhập chưa đúng định dạng: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
});

btnSaveBrowser.addEventListener("click", async () => {
  if (!activeState) return;
  const payload: SavedSongProject = {
    id: activeState.projectId,
    title: activeState.title,
    author: activeState.author,
    updatedAt: new Date().toISOString(),
    rightsConfirmed: true,
    transposeSemitones: activeState.transposeSemitones,
    sourceMode: activeState.sourceMode,
    analysis: activeState.analysis,
    timedLines: activeState.timedLines,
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
    author: activeState.author,
    updatedAt: new Date().toISOString(),
    rightsConfirmed: true,
    transposeSemitones: activeState.transposeSemitones,
    sourceMode: activeState.sourceMode,
    analysis: activeState.analysis,
    timedLines: activeState.timedLines,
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
    `- Chế độ: ${activeState.sourceMode === "link" ? "Làm từ link" : m.backendLabel}`,
    `- Model: ${m.modelLabel}`,
    `- COOP/COEP: ${m.crossOriginIsolated ? `Bật (${m.wasmThreads} luồng)` : "Tắt (1 luồng)"}`,
    `- Bài hát: ${activeState.title} (${m.audioDurationSec}s, ${activeState.analysis.tempoBpm} BPM, tông ${activeState.analysis.key})`,
    `- Tách giọng Demucs: ${(m.separationMs / 1000).toFixed(2)}s`,
    `- Dò/dựng hợp âm: ${m.analysisMs} ms`,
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
populateSelects();
updateStartButtonState();
updateLinkRenderButtonState();
renderTapCueUI();
void refreshEnvironmentStatus();
void refreshSavedProjects();

const restored = restoreDraft();
if (restored) {
  switchMode("link");
  showBanner(infoBanner, "Đã khôi phục bài bạn đang làm dở.");
  if (linkUrlInput.value) void handleLoadLink();
}

setupAutoLyrics({
  getPlayer: () => (ytController && ytController.isReady() ? ytController : null),
  hasText: () => Boolean(linkChordproInput.value.trim()) && !isSampleLyrics(),
  decodeFile: decodeAudioFileTo44kStereo,
  openLinkTab: () => switchMode("link"),
  applyResult: (result) => {
    toggleLocalClock(false);
    setLocalClock(0);
    linkTimedLines = result.lines;
    nextLineCursor = result.lines.length;
    chordsAreSuggested = false;
    const a = result.analysis;
    // Tông/BPM chỉ điền khi dò được thật từ file; không thì để trống
    keySource = a ? "detected" : "";
    linkKeySelect.value = a ? a.key : "";
    linkBpmInput.value = a ? String(Math.round(a.tempoBpm * 2) / 2) : "";
    tapTempoSub.textContent = "Bấm theo phách để tính BPM";
    linkMeterSelect.value = a && a.timeSignature.startsWith("3") ? "3" : "4";
    if (result.title) {
      linkTitleInput.value = result.title;
      linkAuthorInput.value = "";
    }
    linkChordproInput.value = linesToChordPro(result.lines);
    syncParsedChordProFromTextarea();
    showBanner(errorBanner, null);
  },
});
