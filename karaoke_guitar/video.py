"""Dựng video karaoke MP4 1920x1080 30fps (H.264 + AAC -14 LUFS) và trích khung hình kiểm tra."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Sequence

from PIL import Image, ImageDraw, ImageFilter

from karaoke_guitar.config import ROOT_DIR, find_executable

VIDEO_WIDTH = 1920
VIDEO_HEIGHT = 1080
VIDEO_FPS = 30
DEFAULT_FONTS_DIR = ROOT_DIR / "assets" / "fonts"


def generate_default_background(
    output_png: str | Path,
    width: int = VIDEO_WIDTH,
    height: int = VIDEO_HEIGHT,
) -> Path:
    """Tạo ảnh nền mặc định 1920x1080 phong cách sân khấu guitar acoustic ấm áp, tương phản cao."""
    out_path = Path(output_png).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Nền chuyển sắc đêm ấm (nâu gỗ đậm -> xanh đêm sâu)
    img = Image.new("RGB", (width, height), (14, 16, 26))
    draw = ImageDraw.Draw(img)
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(28 * (1 - t) + 10 * t)
        g = int(20 * (1 - t) + 12 * t)
        b = int(34 * (1 - t) + 20 * t)
        draw.line([(0, y), (width, y)], fill=(r, g, b))

    # Ánh đèn sân khấu vàng hổ phách dịu ở phía trên giữa
    glow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    gdraw.ellipse(
        (int(width * 0.18), int(-height * 0.25), int(width * 0.82), int(height * 0.65)),
        fill=(185, 118, 48, 65),
    )
    gdraw.ellipse(
        (int(width * 0.30), int(height * 0.05), int(width * 0.70), int(height * 0.55)),
        fill=(220, 150, 72, 42),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(radius=95))

    base_rgba = img.convert("RGBA")
    base_rgba = Image.alpha_composite(base_rgba, glow)

    # Họa tiết 6 dây đàn guitar mảnh tinh tế + lỗ thoát âm mờ phía trên
    deco = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    ddraw = ImageDraw.Draw(deco)
    cx, cy = width // 2, int(height * 0.34)
    for radius, alpha in [(190, 26), (170, 42), (148, 22)]:
        ddraw.ellipse(
            (cx - radius, cy - radius, cx + radius, cy + radius),
            outline=(245, 200, 130, alpha),
            width=3,
        )
    # 6 đường dây đàn song song nhẹ ở vùng giữa trên
    for s_idx in range(6):
        y_line = cy - 45 + s_idx * 18
        ddraw.line([(0, y_line), (width, y_line)], fill=(255, 226, 175, 24), width=1)

    # Dải nền tối mờ ở nửa dưới giúp 2 dòng chữ karaoke nổi bật tuyệt đối khi đọc từ xa
    scrim = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(scrim)
    scrim_top = int(height * 0.55)
    for y in range(scrim_top, height):
        ratio = (y - scrim_top) / max(1, height - scrim_top)
        alpha = int(165 * (ratio**1.2))
        sdraw.line([(0, y), (width, y)], fill=(6, 7, 12, alpha))

    combined = Image.alpha_composite(base_rgba, deco)
    combined = Image.alpha_composite(combined, scrim).convert("RGB")
    combined.save(str(out_path), format="PNG")
    return out_path


def prepare_background_image(
    background_image: str | Path | None,
    output_png: str | Path,
    width: int = VIDEO_WIDTH,
    height: int = VIDEO_HEIGHT,
) -> Path:
    """Chuẩn hóa ảnh nền người dùng chọn về 1920x1080 kèm lớp phủ tối nhẹ dưới chân để dễ đọc chữ."""
    if background_image is None:
        return generate_default_background(output_png, width=width, height=height)

    src = Path(background_image).expanduser().resolve()
    if not src.is_file():
        raise FileNotFoundError(f"Không tìm thấy ảnh nền: {src}")

    img = Image.open(src).convert("RGB")
    # Phóng/cắt giữa giữ đúng tỷ lệ 16:9 không méo ảnh
    target_ratio = width / height
    src_ratio = img.width / max(1, img.height)
    if src_ratio > target_ratio:
        new_w = int(img.height * target_ratio)
        left = (img.width - new_w) // 2
        img = img.crop((left, 0, left + new_w, img.height))
    else:
        new_h = int(img.width / target_ratio)
        top = (img.height - new_h) // 2
        img = img.crop((0, top, img.width, top + new_h))
    img = img.resize((width, height), Image.Resampling.LANCZOS).convert("RGBA")

    # Phủ tối nhẹ toàn màn hình (22%) và đậm dần phía dưới (62%) để chữ karaoke luôn rõ nét
    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay)
    for y in range(height):
        t = y / max(1, height - 1)
        alpha = int(52 + 115 * (t**1.6))
        odraw.line([(0, y), (width, y)], fill=(6, 7, 12, alpha))

    out_path = Path(output_png).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.alpha_composite(img, overlay).convert("RGB").save(str(out_path), format="PNG")
    return out_path


def normalize_audio_lufs(
    input_wav: str | Path,
    output_wav: str | Path,
    target_lufs: float = -14.0,
    target_tp: float = -1.5,
    target_lra: float = 11.0,
) -> tuple[Path, float | None]:
    """Chuẩn hóa âm lượng về khoảng -14 LUFS bằng FFmpeg loudnorm 2 bước."""
    ffmpeg_bin = find_executable("ffmpeg", env_var="KARAOKE_FFMPEG")
    src = Path(input_wav).resolve()
    out = Path(output_wav).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    # Bước 1: đo mức âm lượng thực tế
    p1_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-i",
        str(src),
        "-af",
        f"loudnorm=I={target_lufs}:TP={target_tp}:LRA={target_lra}:print_format=json",
        "-f",
        "null",
        "-",
    ]
    p1 = subprocess.run(p1_cmd, capture_output=True, text=True)
    if p1.returncode != 0:
        raise RuntimeError(f"FFmpeg loudnorm bước 1 thất bại: {p1.stderr[-500:]}")

    match = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.DOTALL)
    if not match:
        # Fallback 1-pass nếu FFmpeg không trả JSON đo
        p_fallback = subprocess.run(
            [
                ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(src),
                "-af", f"loudnorm=I={target_lufs}:TP={target_tp}:LRA={target_lra}",
                "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le",
                str(out),
            ],
            capture_output=True,
            text=True,
        )
        if p_fallback.returncode != 0:
            raise RuntimeError(f"FFmpeg loudnorm thất bại: {p_fallback.stderr}")
        return out, None

    stats = json.loads(match.group(0))
    # Bước 2: chuẩn hóa tuyến tính chính xác về -14 LUFS
    loudnorm_filter = (
        f"loudnorm=I={target_lufs}:TP={target_tp}:LRA={target_lra}"
        f":measured_I={stats['input_i']}:measured_TP={stats['input_tp']}"
        f":measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}"
        f":offset={stats['target_offset']}:linear=true:print_format=json"
    )
    p2_cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-i",
        str(src),
        "-af",
        loudnorm_filter,
        "-ar",
        "44100",
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(out),
    ]
    p2 = subprocess.run(p2_cmd, capture_output=True, text=True)
    if p2.returncode != 0:
        raise RuntimeError(f"FFmpeg loudnorm bước 2 thất bại: {p2.stderr[-500:]}")

    out_lufs: float | None = None
    match2 = re.search(r"\{[^{}]*\"output_i\"[^{}]*\}", p2.stderr, re.DOTALL)
    if match2:
        try:
            out_lufs = float(json.loads(match2.group(0))["output_i"])
        except Exception:
            out_lufs = None

    return out, out_lufs


def _escape_ffmpeg_filter_path(path: Path) -> str:
    """Thoát đường dẫn cho bộ lọc `ass=` của FFmpeg (tương thích cả Windows và Linux)."""
    s = path.resolve().as_posix()
    s = s.replace("\\", "/").replace(":", r"\:").replace("'", r"\'")
    return s


def render_karaoke_video(
    guitar_wav: str | Path,
    ass_path: str | Path,
    background_png: str | Path,
    output_mp4: str | Path,
    fonts_dir: str | Path | None = None,
    target_lufs: float = -14.0,
) -> dict[str, object]:
    """Dựng video karaoke MP4 1920x1080, 30fps, H.264, AAC -14 LUFS (CHỈ dùng tiếng guitar đánh lại)."""
    ffmpeg_bin = find_executable("ffmpeg", env_var="KARAOKE_FFMPEG")
    guitar_src = Path(guitar_wav).resolve()
    ass_file = Path(ass_path).resolve()
    bg_file = Path(background_png).resolve()
    mp4_out = Path(output_mp4).resolve()
    mp4_out.parent.mkdir(parents=True, exist_ok=True)

    # Chuẩn hóa âm lượng guitar.wav về -14 LUFS
    norm_wav = mp4_out.parent / "_guitar_lufs14.wav"
    norm_wav, measured_lufs = normalize_audio_lufs(guitar_src, norm_wav, target_lufs=target_lufs)

    fdir = Path(fonts_dir).resolve() if fonts_dir else DEFAULT_FONTS_DIR
    ass_escaped = _escape_ffmpeg_filter_path(ass_file)
    if fdir.is_dir():
        fdir_escaped = _escape_ffmpeg_filter_path(fdir)
        vf = f"scale={VIDEO_WIDTH}:{VIDEO_HEIGHT},ass='{ass_escaped}':fontsdir='{fdir_escaped}'"
    else:
        vf = f"scale={VIDEO_WIDTH}:{VIDEO_HEIGHT},ass='{ass_escaped}'"

    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-loop",
        "1",
        "-framerate",
        str(VIDEO_FPS),
        "-i",
        str(bg_file),
        "-i",
        str(norm_wav),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "20",
        "-tune",
        "stillimage",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(VIDEO_FPS),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "44100",
        "-shortest",
        "-movflags",
        "+faststart",
        str(mp4_out),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    # Xóa file tạm sau khi dựng xong
    norm_wav.unlink(missing_ok=True)
    if proc.returncode != 0 or not mp4_out.is_file():
        raise RuntimeError(f"FFmpeg dựng video karaoke thất bại: {proc.stderr.strip()}")

    return {
        "video_mp4": mp4_out,
        "measured_lufs": measured_lufs,
        "resolution": f"{VIDEO_WIDTH}x{VIDEO_HEIGHT}",
        "fps": VIDEO_FPS,
    }


def extract_preview_frames(
    video_mp4: str | Path,
    timestamps_sec: Sequence[float],
    out_dir: str | Path,
) -> list[Path]:
    """Trích vài khung hình PNG từ video thành phẩm để kiểm tra font, viền, bố cục 2 dòng và thời điểm chữ."""
    ffmpeg_bin = find_executable("ffmpeg", env_var="KARAOKE_FFMPEG")
    src = Path(video_mp4).resolve()
    dest = Path(out_dir).resolve()
    dest.mkdir(parents=True, exist_ok=True)

    frames: list[Path] = []
    for idx, ts in enumerate(timestamps_sec):
        out_png = dest / f"frame_{idx + 1:02d}_{ts:05.2f}s.png"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{max(0.0, ts):.3f}",
            "-i",
            str(src),
            "-frames:v",
            "1",
            str(out_png),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode == 0 and out_png.is_file():
            frames.append(out_png)
    return frames
