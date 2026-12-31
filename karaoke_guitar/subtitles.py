"""Tạo file phụ đề ASS (1920x1080) với thẻ \\kf đổi màu từng từ, 2 dòng luân phiên, đếm ngược 3-2-1 và màn hình đầu."""

from __future__ import annotations

from pathlib import Path
from typing import Sequence

from karaoke_guitar.lyrics import LyricLine, normalize_nfc
from karaoke_guitar.voicings import transpose_chord

PLAY_RES_X = 1920
PLAY_RES_Y = 1080
DEFAULT_FONT_NAME = "Be Vietnam Pro"
INTERLUDE_COUNTDOWN_GAP_SEC = 5.0


def format_ass_time(seconds: float) -> str:
    """Định dạng giây -> H:MM:SS.cc chuẩn ASS."""
    sec = max(0.0, float(seconds))
    total_cs = int(round(sec * 100))
    cs = total_cs % 100
    total_s = total_cs // 100
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    """Thoát ký tự đặc biệt trong ASS và chuẩn hóa Unicode NFC."""
    t = normalize_nfc(text)
    return t.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")


def _compute_safe_font_size(line_text: str, base_size: int = 74, max_width_px: int = 1660) -> int:
    """Tự giảm nhẹ cỡ chữ nếu câu quá dài để không bao giờ bị tràn khung hình 1920px."""
    char_count = max(1, len(line_text))
    est_width = char_count * base_size * 0.54
    if est_width <= max_width_px:
        return base_size
    scaled = int(base_size * (max_width_px / est_width))
    return max(44, min(base_size, scaled))


def _build_kf_line_text(line: LyricLine, display_start: float, base_font_size: int = 74) -> str:
    """Tạo chuỗi phụ đề ASS dùng thẻ \\kf cho từng từ trong dòng."""
    safe_fs = _compute_safe_font_size(line.text, base_size=base_font_size)
    parts: list[str] = []
    if safe_fs < base_font_size:
        parts.append(f"{{\\fs{safe_fs}}}")

    # Thời gian chờ từ lúc dòng hiện sẵn (màu trắng) đến khi bắt đầu hát từ đầu tiên
    lead_cs = max(0, int(round((line.words[0].start - display_start) * 100)))
    if lead_cs > 0:
        parts.append(f"{{\\k{lead_cs}}}")

    prev_end = line.words[0].start
    for idx, word in enumerate(line.words):
        # Khoảng ngắt nhỏ giữa 2 từ trong cùng câu
        gap_cs = max(0, int(round((word.start - prev_end) * 100)))
        if idx > 0 and gap_cs > 0:
            parts.append(f"{{\\k{gap_cs}}}")
        dur_cs = max(8, int(round((word.end - word.start) * 100)))
        escaped = escape_ass_text(word.text)
        prefix_space = " " if idx > 0 else ""
        parts.append(f"{prefix_space}{{\\kf{dur_cs}}}{escaped}")
        prev_end = word.end

    return "".join(parts)


def compute_countdown_events(
    lines: Sequence[LyricLine],
    beat_sec: float = 0.72,
    interlude_threshold_sec: float = INTERLUDE_COUNTDOWN_GAP_SEC,
) -> list[tuple[float, float, str]]:
    """Tính danh sách đếm ngược 3 - 2 - 1 trước câu đầu và sau mỗi đoạn nhạc dạo > 5 giây."""
    if not lines:
        return []

    step = max(0.55, min(0.90, beat_sec))
    events: list[tuple[float, float, str]] = []

    def _add_321(target_start: float, earliest_allowed: float) -> None:
        avail = target_start - earliest_allowed
        if avail < 0.9:
            return
        local_step = min(step, avail / 3.15)
        if local_step < 0.28:
            return
        for idx, digit in enumerate(("3", "2", "1")):
            t_start = target_start - (3 - idx) * local_step
            t_end = t_start + local_step * 0.92
            if t_start >= earliest_allowed - 0.01:
                events.append((t_start, t_end, digit))

    # 1. Đếm ngược 3-2-1 trước câu hát đầu tiên
    first_start = lines[0].start
    _add_321(target_start=first_start, earliest_allowed=0.1)

    # 2. Đếm ngược 3-2-1 sau mọi đoạn nhạc dạo dài hơn 5 giây
    for i in range(1, len(lines)):
        gap = lines[i].start - lines[i - 1].end
        if gap > interlude_threshold_sec:
            _add_321(target_start=lines[i].start, earliest_allowed=lines[i - 1].end + 0.5)

    return events


def build_ass_subtitles(
    lines: Sequence[LyricLine],
    output_ass_path: str | Path,
    title: str,
    author: str = "",
    key: str = "C",
    transpose_semitones: int = 0,
    tempo_bpm: float = 84.0,
    duration_sec: float = 60.0,
    font_name: str = DEFAULT_FONT_NAME,
    style_label: str = "Guitar Ballad 4/4",
) -> Path:
    """Xuất file phụ đề ASS đầy đủ: màn hình đầu, 2 dòng karaoke \\kf và đếm ngược 3-2-1."""
    effective_key = transpose_chord(key, transpose_semitones) if transpose_semitones != 0 else key
    key_display = (
        f"Tông: {effective_key} (đổi {transpose_semitones:+d} từ {key})"
        if transpose_semitones != 0
        else f"Tông: {effective_key}"
    )

    header = f"""[Script Info]
ScriptType: v4.00+
Title: {escape_ass_text(title)}
PlayResX: {PLAY_RES_X}
PlayResY: {PLAY_RES_Y}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: IntroTitle,{font_name},92,&H0038D9FF,&H00FFFFFF,&H000E0A06,&H80000000,-1,0,0,0,100,100,1,0,1,5,3,5,120,120,0,1
Style: IntroMeta,{font_name},46,&H00F2F2F2,&H00F2F2F2,&H000E0A06,&H80000000,0,0,0,0,100,100,0.5,0,1,3,2,5,120,120,0,1
Style: LineTop,{font_name},74,&H0026D4FF,&H00FFFFFF,&H000B0805,&H90000000,-1,0,0,0,100,100,0.5,0,1,4.8,2.5,2,110,110,225,1
Style: LineBottom,{font_name},74,&H0026D4FF,&H00FFFFFF,&H000B0805,&H90000000,-1,0,0,0,100,100,0.5,0,1,4.8,2.5,2,110,110,115,1
Style: Countdown,{font_name},136,&H0038D9FF,&H0038D9FF,&H000B0805,&H90000000,-1,0,0,0,100,100,0,0,1,6,3,2,110,110,365,1
Style: Interlude,{font_name},44,&H00D0E4FF,&H00D0E4FF,&H000B0805,&H80000000,0,1,0,0,100,100,1,0,1,3,2,2,110,110,375,1
Style: Watermark,{font_name},28,&H55E8EEF5,&H55E8EEF5,&H660B0805,&H80000000,0,0,0,0,100,100,0.5,0,1,2,1,9,60,60,36,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    dialogues: list[str] = []

    # Góc trên phải: tên bài & tông nhỏ gọn suốt bài
    top_badge = escape_ass_text(f"{title}  •  {key_display}")
    dialogues.append(
        f"Dialogue: 0,{format_ass_time(0.0)},{format_ass_time(duration_sec)},Watermark,,0,0,0,,{top_badge}"
    )

    beat_sec = 60.0 / max(45.0, min(180.0, tempo_bpm))
    countdowns = compute_countdown_events(lines, beat_sec=beat_sec)

    # 1. Màn hình đầu (tên bài, tác giả, tông) — luôn tắt hẳn trước khi số 3 đếm ngược hiện ra
    first_lyric_t = lines[0].start if lines else min(5.0, duration_sec)
    first_cd_t = countdowns[0][0] if countdowns else first_lyric_t
    intro_end = min(first_cd_t - 0.12, 5.5)
    if intro_end >= 0.9:
        safe_title = escape_ass_text(title)
        title_fs = _compute_safe_font_size(title, base_size=92, max_width_px=1620)
        title_prefix = f"{{\\fs{title_fs}\\an5\\pos(960,430)\\fad(300,350)}}"
        dialogues.append(
            f"Dialogue: 2,{format_ass_time(0.15)},{format_ass_time(intro_end)},IntroTitle,,0,0,0,,{title_prefix}{safe_title}"
        )

        meta_parts = []
        if author.strip():
            meta_parts.append(f"Sáng tác: {escape_ass_text(author.strip())}")
        meta_parts.append(escape_ass_text(f"{key_display}  •  {style_label}  •  {round(tempo_bpm)} BPM"))
        meta_text = r"\N".join(meta_parts)
        meta_prefix = "{\\an5\\pos(960,565)\\fad(350,350)}"
        dialogues.append(
            f"Dialogue: 2,{format_ass_time(0.25)},{format_ass_time(intro_end)},IntroMeta,,0,0,0,,{meta_prefix}{meta_text}"
        )

    # 2. Nhãn "Nhạc dạo" dịu nhẹ cho các đoạn nghỉ dài > 6.5 giây
    for i in range(1, len(lines)):
        gap = lines[i].start - lines[i - 1].end
        if gap > INTERLUDE_COUNTDOWN_GAP_SEC + 1.5:
            cd_starts = [t0 for t0, _t1, d in countdowns if d == "3" and lines[i - 1].end < t0 < lines[i].start]
            inter_end = (cd_starts[0] - 0.2) if cd_starts else (lines[i].start - 2.2)
            inter_start = lines[i - 1].end + 0.8
            if inter_end - inter_start >= 1.0:
                dialogues.append(
                    f"Dialogue: 1,{format_ass_time(inter_start)},{format_ass_time(inter_end)},Interlude,,0,0,0,,{{\\fad(350,350)}}♪  Nhạc dạo  ♪"
                )

    # 3. Đếm ngược 3 - 2 - 1
    for t0, t1, digit in countdowns:
        anim = "{\\fscx122\\fscy122\\t(0,220,\\fscx100\\fscy100)\\fad(60,90)}"
        dialogues.append(
            f"Dialogue: 3,{format_ass_time(t0)},{format_ass_time(t1)},Countdown,,0,0,0,,{anim}{digit}"
        )

    # 4. Hai dòng lời karaoke luân phiên (hàng chẵn trên LineTop, hàng lẻ trên LineBottom)
    # Luôn hiện sẵn dòng tiếp theo ngay khi đang hát dòng trước đó (mỗi lần hiện 2 dòng rõ ràng)
    prev_slot_end = [0.0, 0.0]
    line_disp_starts: list[float] = []
    for i, line in enumerate(lines):
        if not line.words:
            line_disp_starts.append(line.start)
            continue
        slot = i % 2
        style_name = "LineTop" if slot == 0 else "LineBottom"

        # Xác định xem câu i có đứng ngay sau đoạn nhạc dạo dài > 5s không
        after_long_gap = i > 0 and (line.start - lines[i - 1].end) > INTERLUDE_COUNTDOWN_GAP_SEC

        if i == 0 or after_long_gap:
            # Câu đầu bài hoặc câu đầu sau nhạc dạo: hiện sẵn ~1.8s trước lúc vào hát (trong lúc đếm 3-2-1)
            desired_start = line.start - 1.8
        else:
            # Hiện sẵn ngay khi câu trước nó bắt đầu hát (để luôn thấy đủ 2 dòng cùng lúc!)
            desired_start = min(lines[i - 1].start, line.start - 2.0)

        # Không che màn hình đầu và không đè lên câu cũ cùng vị trí
        min_start = prev_slot_end[slot] + 0.08
        if i < 2 and intro_end >= 0.9:
            min_start = max(min_start, intro_end + 0.12)
        if after_long_gap:
            min_start = max(min_start, lines[i - 1].end + 0.6)

        disp_start = max(min_start, desired_start)
        if disp_start > line.start:
            disp_start = line.start

        # Giữ dòng thêm 0.45s sau khi hát xong (không đè lên dòng kế tiếp cùng vị trí)
        next_same_slot_start = lines[i + 2].start - 1.2 if (i + 2) < len(lines) else duration_sec
        disp_end = min(duration_sec, line.end + 0.45, max(line.end + 0.08, next_same_slot_start))
        prev_slot_end[slot] = disp_end
        line_disp_starts.append(disp_start)

        kf_text = _build_kf_line_text(line, display_start=disp_start, base_font_size=74)
        dialogues.append(
            f"Dialogue: 2,{format_ass_time(disp_start)},{format_ass_time(disp_end)},{style_name},,0,0,0,,{kf_text}"
        )

    out_path = Path(output_ass_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    # Ghi UTF-8 with BOM để libass / Windows đọc tiếng Việt 100% ổn định
    out_path.write_text(header + "\n".join(dialogues) + "\n", encoding="utf-8-sig")
    return out_path
