/**
 * Trình bọc chính thức cho YouTube IFrame Player API.
 * Chỉ phát nhúng công khai theo điều khoản YouTube: KHÔNG tải, KHÔNG thu, KHÔNG trích âm thanh, KHÔNG che hay ẩn trình phát.
 */

interface YTPlayerInstance {
  loadVideoById(videoId: string): void;
  cueVideoById(videoId: string): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getVideoData(): { video_id?: string; title?: string; author?: string };
  destroy(): void;
}

interface YTGlobal {
  Player: new (
    element: HTMLElement | string,
    config: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (ev: { target: YTPlayerInstance }) => void;
        onStateChange?: (ev: { target: YTPlayerInstance; data: number }) => void;
        onError?: (ev: { data: number }) => void;
      };
    },
  ) => YTPlayerInstance;
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiLoadPromise: Promise<YTGlobal> | null = null;

function loadYouTubeIframeApi(): Promise<YTGlobal> {
  if (window.YT && typeof window.YT.Player === "function") {
    return Promise.resolve(window.YT);
  }
  if (apiLoadPromise) return apiLoadPromise;

  apiLoadPromise = new Promise<YTGlobal>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error("Không tải được YouTube IFrame Player API (quá thời gian chờ hoặc bị mạng chặn)."));
    }, 15000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout);
      if (prevReady) prevReady();
      if (window.YT) resolve(window.YT);
      else reject(new Error("YouTube IFrame API không khởi tạo được."));
    };

    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Không thể kết nối tới YouTube IFrame Player API."));
    };
    document.head.appendChild(script);
  });

  return apiLoadPromise;
}

export interface YouTubeControllerCallbacks {
  onTitle?: (title: string, author: string) => void;
  onReady?: () => void;
  onError?: (messageVi: string) => void;
}

export class YouTubeEmbedController {
  private player: YTPlayerInstance | null = null;
  private ready = false;
  private hostEl: HTMLElement;
  private callbacks: YouTubeControllerCallbacks;

  constructor(hostEl: HTMLElement, callbacks: YouTubeControllerCallbacks = {}) {
    this.hostEl = hostEl;
    this.callbacks = callbacks;
  }

  async loadVideo(videoId: string): Promise<void> {
    const YT = await loadYouTubeIframeApi();

    if (this.player && this.ready) {
      this.player.cueVideoById(videoId);
      // Đọc tiêu đề sau khi video được nạp
      window.setTimeout(() => this.emitVideoMeta(), 600);
      return;
    }

    if (this.player) {
      try {
        this.player.destroy();
      } catch {
        // ignore
      }
      this.player = null;
      this.ready = false;
    }

    this.hostEl.innerHTML = "";
    const iframeId = `yt-embed-${Date.now()}`;
    const iframe = document.createElement("iframe");
    iframe.id = iframeId;
    iframe.title = "YouTube video player";
    // Quan trọng: thuộc tính credentialless cho phép nhúng YouTube hợp lệ trong trang đã bật COOP/COEP trên GitHub Pages
    iframe.setAttribute("credentialless", "");
    iframe.setAttribute(
      "allow",
      "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share",
    );
    iframe.setAttribute("allowfullscreen", "true");
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    const params = new URLSearchParams({
      enablejsapi: "1",
      playsinline: "1",
      rel: "0",
      modestbranding: "1",
      origin: window.location.origin,
    });
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
    this.hostEl.appendChild(iframe);

    await new Promise<void>((resolve, reject) => {
      this.player = new YT.Player(iframeId, {
        videoId,
        events: {
          onReady: () => {
            this.ready = true;
            this.emitVideoMeta();
            this.callbacks.onReady?.();
            resolve();
          },
          onStateChange: () => {
            this.emitVideoMeta();
          },
          onError: (ev) => {
            const code = ev.data;
            let msg = `Trình phát YouTube báo lỗi (mã ${code}).`;
            if (code === 101 || code === 150) {
              msg =
                "Chủ kênh YouTube tắt chế độ phát nhúng cho video này. Bạn vẫn có thể gõ nhịp bằng đồng hồ bấm giờ hoặc dùng link khác.";
            } else if (code === 100) {
              msg = "Không tìm thấy video YouTube này hoặc video đang ở chế độ riêng tư.";
            }
            this.callbacks.onError?.(msg);
          },
        },
      });
      window.setTimeout(() => {
        if (!this.ready) reject(new Error("Trình phát YouTube phản hồi quá chậm."));
      }, 15000);
    });
  }

  private emitVideoMeta(): void {
    if (!this.player) return;
    try {
      const data = this.player.getVideoData?.();
      if (data?.title) {
        this.callbacks.onTitle?.(data.title, data.author || "");
      }
    } catch {
      // ignore
    }
  }

  isReady(): boolean {
    return this.ready && this.player !== null;
  }

  getCurrentTime(): number {
    if (!this.player || !this.ready) return 0;
    try {
      return Math.max(0, Number(this.player.getCurrentTime()) || 0);
    } catch {
      return 0;
    }
  }

  seekTo(seconds: number): void {
    if (!this.player || !this.ready) return;
    try {
      this.player.seekTo(Math.max(0, seconds), true);
    } catch {
      // ignore
    }
  }

  seekRelative(deltaSeconds: number): number {
    const target = Math.max(0, this.getCurrentTime() + deltaSeconds);
    this.seekTo(target);
    return target;
  }

  play(): void {
    try {
      this.player?.playVideo();
    } catch {
      // ignore
    }
  }

  pause(): void {
    try {
      this.player?.pauseVideo();
    } catch {
      // ignore
    }
  }
}
