/**
 * Phân loại link người dùng dán vào:
 * - YouTube (phát qua YouTube IFrame Player API chính thức, không tải/trích âm thanh)
 * - Zing MP3, Spotify, NhacCuaTui (không hỗ trợ -> mời đưa file hoặc nhập hợp âm)
 * - Link tải trực tiếp file nhạc (thử fetch, nếu bị CORS thì nhờ tải về rồi kéo vào)
 */

export type LinkKind = "youtube" | "blocked_platform" | "direct_audio" | "invalid";

export interface ClassifiedLink {
  kind: LinkKind;
  url: string;
  youtubeId?: string;
  platformName?: string;
  messageVi: string;
}

const BLOCKED_PLATFORMS: Array<{ name: string; pattern: RegExp }> = [
  { name: "Zing MP3", pattern: /(^|\.)zingmp3\.vn$/i },
  { name: "Spotify", pattern: /(^|\.)spotify\.com$/i },
  { name: "NhacCuaTui", pattern: /(^|\.)nhaccuatui\.com$/i },
];

export function extractYouTubeVideoId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be") {
    const id = parsed.pathname.split("/").filter(Boolean)[0] || "";
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host === "youtube.com" || host === "music.youtube.com" || host === "youtube-nocookie.com") {
    const v = parsed.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length >= 2 && ["embed", "shorts", "live", "v"].includes(parts[0])) {
      return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
    }
  }
  return null;
}

export function classifyInputLink(rawUrl: string): ClassifiedLink {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      kind: "invalid",
      url: "",
      messageVi: "Bạn chưa dán đường link nào.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      kind: "invalid",
      url: trimmed,
      messageVi: "Đường link chưa đúng định dạng (cần bắt đầu bằng https:// hoặc http://).",
    };
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return {
      kind: "invalid",
      url: trimmed,
      messageVi: "Chỉ hỗ trợ đường link http:// hoặc https://.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  for (const bp of BLOCKED_PLATFORMS) {
    if (bp.pattern.test(host)) {
      return {
        kind: "blocked_platform",
        url: trimmed,
        platformName: bp.name,
        messageVi: `Không hỗ trợ link ${bp.name}. Mời bạn chuyển sang mục "Đưa file nhạc" (dùng file có bản quyền) hoặc nhập trực tiếp hợp âm và lời bên dưới.`,
      };
    }
  }

  const ytId = extractYouTubeVideoId(trimmed);
  if (ytId) {
    return {
      kind: "youtube",
      url: trimmed,
      youtubeId: ytId,
      messageVi:
        "Đã nhận link YouTube. Video sẽ phát bằng trình phát nhúng chính thức của YouTube để bạn gõ nhịp & lấy mốc câu (không tải hay trích âm thanh từ video).",
    };
  }

  if (/(^|\.)(youtube\.com|youtu\.be)$/i.test(host)) {
    return {
      kind: "invalid",
      url: trimmed,
      messageVi: "Link YouTube này không phải đường dẫn tới một video cụ thể (cần dạng youtube.com/watch?v=... hoặc youtu.be/...).",
    };
  }

  return {
    kind: "direct_audio",
    url: trimmed,
    messageVi: "Đang thử tải file nhạc trực tiếp từ đường link bạn cung cấp...",
  };
}
