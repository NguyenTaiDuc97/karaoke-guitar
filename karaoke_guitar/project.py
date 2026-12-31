"""Quản lý thư mục từng bài hát: lưu mốc tiến độ từng bước, dựng lại guitar hoặc video không tách nhạc lại."""

from __future__ import annotations

import json
import re
from dataclasses import asdict
from pathlib import Path
from typing import Any

from karaoke_guitar.analyzer import SongAnalysis, analyze_accompaniment
from karaoke_guitar.config import GM_ACOUSTIC_STEEL, PROJECTS_DIR
from karaoke_guitar.lyrics import LyricsResult, extract_or_align_lyrics
from karaoke_guitar.midi_guitar import MeasureChord, build_guitar_midi
from karaoke_guitar.separator import separate_vocals
from karaoke_guitar.subtitles import build_ass_subtitles
from karaoke_guitar.synth import create_comparison_wav, render_midi_to_wav
from karaoke_guitar.video import prepare_background_image, render_karaoke_video
from karaoke_guitar.voicings import transpose_chord


def slugify_song_name(name: str) -> str:
    """Tạo tên thư mục gọn, an toàn cho từng bài hát."""
    base = re.sub(r"[^\w\-]+", "_", name.strip().lower()).strip("_")
    return base or "bai_hat"


def save_song_data(
    project_dir: Path,
    analysis: SongAnalysis,
    transpose_semitones: int = 0,
    rights_confirmed: bool = False,
    title: str = "",
    author: str = "",
    steps_completed: list[str] | None = None,
) -> Path:
    """Lưu toàn bộ dữ liệu phân tích và bảng hợp âm vào `song_data.json`."""
    payload: dict[str, Any] = {
        "title": title or project_dir.name,
        "author": author,
        "rights_confirmed": rights_confirmed,
        "tempo_bpm": analysis.tempo_bpm,
        "time_signature": analysis.time_signature,
        "key": analysis.key,
        "duration_sec": analysis.duration_sec,
        "downbeat_offset": analysis.downbeat_offset,
        "meter_confidence": analysis.meter_confidence,
        "transpose_semitones": transpose_semitones,
        "beat_times": analysis.beat_times,
        "measures": [asdict(m) for m in analysis.measures],
        "steps_completed": steps_completed or ["separate", "analyze"],
    }
    data_path = project_dir / "song_data.json"
    data_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return data_path


def load_song_data(project_dir: Path) -> dict[str, Any]:
    data_path = project_dir / "song_data.json"
    if not data_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy dữ liệu bài hát tại: {data_path}")
    return json.loads(data_path.read_text(encoding="utf-8"))


def save_lyrics_data(project_dir: Path, lyrics_result: LyricsResult) -> Path:
    """Lưu kết quả khớp lời / tự ghi lời vào `lyrics.json`."""
    path = project_dir / "lyrics.json"
    path.write_text(json.dumps(lyrics_result.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def load_lyrics_data(project_dir: Path) -> LyricsResult:
    path = project_dir / "lyrics.json"
    if not path.is_file():
        raise FileNotFoundError(f"Không tìm thấy dữ liệu lời bài hát tại: {path}")
    return LyricsResult.from_dict(json.loads(path.read_text(encoding="utf-8")))


def _mark_step_done(project_dir: Path, step_name: str) -> None:
    data = load_song_data(project_dir)
    steps = list(data.get("steps_completed", []))
    if step_name not in steps:
        steps.append(step_name)
    data["steps_completed"] = steps
    (project_dir / "song_data.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def write_chords_summary(
    project_dir: Path,
    measures: list[MeasureChord],
    tempo_bpm: float,
    key: str,
    transpose_semitones: int = 0,
) -> Path:
    """Xuất danh sách hợp âm dễ đọc theo từng ô nhịp ra `chords.txt`."""
    effective_key = transpose_chord(key, transpose_semitones) if transpose_semitones != 0 else key
    lines = [
        f"Nhịp: 4/4 | Tốc độ: {tempo_bpm:.1f} BPM | Tông gốc: {key} | Đổi tông: {transpose_semitones:+d} ({effective_key})",
        "-" * 72,
        f"{'Ô nhịp':<8} | {'Thời gian (giây)':<18} | {'Hợp âm'}",
        "-" * 72,
    ]
    for m in measures:
        c1 = transpose_chord(m.chord, transpose_semitones)
        if m.chord_second_half and m.chord_second_half != m.chord:
            c2 = transpose_chord(m.chord_second_half, transpose_semitones)
            chord_str = f"{c1}  ->  {c2} (phách 3)"
        else:
            chord_str = c1
        lines.append(f"{m.bar_index + 1:<8} | {m.start_sec:7.2f} - {m.end_sec:7.2f} | {chord_str}")

    out_path = project_dir / "chords.txt"
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out_path


def render_guitar_only(
    project_dir: str | Path,
    transpose_semitones: int | None = None,
    soundfont_path: str | Path | None = None,
    program: int = GM_ACOUSTIC_STEEL,
) -> dict[str, Path]:
    """Tạo lại MIDI -> guitar.wav -> compare.wav từ `song_data.json` mà KHÔNG tách nhạc lại."""
    proj = Path(project_dir).resolve()
    data = load_song_data(proj)

    semi = data.get("transpose_semitones", 0) if transpose_semitones is None else int(transpose_semitones)
    if semi < -6 or semi > 6:
        raise ValueError("Mức đổi tông phải từ -6 đến +6 nửa cung.")

    data["transpose_semitones"] = semi
    (proj / "song_data.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    measures = [MeasureChord(**m) for m in data["measures"]]
    midi_path = proj / "guitar.mid"
    guitar_wav = proj / "guitar.wav"
    compare_wav = proj / "compare.wav"
    vocals_wav = proj / "stems" / "vocals.wav"

    build_guitar_midi(
        measures=measures,
        output_midi_path=midi_path,
        transpose_semitones=semi,
        program=program,
    )
    render_midi_to_wav(
        midi_path=midi_path,
        output_wav=guitar_wav,
        soundfont_path=soundfont_path,
        max_duration_sec=float(data.get("duration_sec", 0.0)) or None,
    )
    chords_txt = write_chords_summary(
        project_dir=proj,
        measures=measures,
        tempo_bpm=float(data["tempo_bpm"]),
        key=str(data["key"]),
        transpose_semitones=semi,
    )
    _mark_step_done(proj, "guitar")

    outputs = {
        "project_dir": proj,
        "midi": midi_path,
        "guitar_wav": guitar_wav,
        "chords_txt": chords_txt,
        "song_data": proj / "song_data.json",
    }

    if vocals_wav.is_file():
        create_comparison_wav(guitar_wav, vocals_wav, compare_wav)
        outputs["compare_wav"] = compare_wav

    return outputs


def render_video_only(
    project_dir: str | Path,
    title: str | None = None,
    author: str | None = None,
    background_image: str | Path | None = None,
) -> dict[str, Any]:
    """Dựng lại phụ đề ASS và video karaoke MP4 từ `song_data.json`, `lyrics.json` và `guitar.wav`."""
    proj = Path(project_dir).resolve()
    data = load_song_data(proj)
    lyrics = load_lyrics_data(proj)

    guitar_wav = proj / "guitar.wav"
    if not guitar_wav.is_file():
        raise FileNotFoundError(f"Chưa có file guitar.wav tại {guitar_wav}. Hãy chạy bước tạo guitar trước.")

    final_title = title if (title is not None and title.strip()) else str(data.get("title", proj.name))
    final_author = author if author is not None else str(data.get("author", ""))
    data["title"] = final_title
    data["author"] = final_author
    (proj / "song_data.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    bg_png = proj / "background.png"
    if background_image is not None or not bg_png.is_file():
        prepare_background_image(background_image, bg_png)

    ass_path = proj / "subtitles.ass"
    build_ass_subtitles(
        lines=lyrics.lines,
        output_ass_path=ass_path,
        title=final_title,
        author=final_author,
        key=str(data.get("key", "C")),
        transpose_semitones=int(data.get("transpose_semitones", 0)),
        tempo_bpm=float(data.get("tempo_bpm", 84.0)),
        duration_sec=float(data.get("duration_sec", 60.0)),
    )

    video_mp4 = proj / "karaoke.mp4"
    video_info = render_karaoke_video(
        guitar_wav=guitar_wav,
        ass_path=ass_path,
        background_png=bg_png,
        output_mp4=video_mp4,
    )
    _mark_step_done(proj, "video")

    return {
        "project_dir": proj,
        "subtitles_ass": ass_path,
        "background_png": bg_png,
        "video_mp4": video_mp4,
        "measured_lufs": video_info["measured_lufs"],
        "resolution": video_info["resolution"],
        "fps": video_info["fps"],
    }


def run_stage1_pipeline(
    input_audio: str | Path,
    project_dir: str | Path | None = None,
    transpose_semitones: int = 0,
    rights_confirmed: bool = False,
    soundfont_path: str | Path | None = None,
    prefer_cpu: bool = False,
    force_separate: bool = False,
    program: int = GM_ACOUSTIC_STEEL,
    title: str = "",
    author: str = "",
) -> tuple[SongAnalysis, dict[str, Path]]:
    """Chạy trọn quy trình Giai đoạn 1: tách giọng -> dò nhịp/tông/hợp âm -> tạo guitar.wav & compare.wav."""
    if not rights_confirmed:
        raise PermissionError(
            "Bạn cần xác nhận quyền sử dụng bài hát (--confirm-rights) trước khi xử lý."
        )

    src = Path(input_audio).expanduser().resolve()
    if project_dir is None:
        proj = (PROJECTS_DIR / slugify_song_name(src.stem)).resolve()
    else:
        proj = Path(project_dir).expanduser().resolve()
    proj.mkdir(parents=True, exist_ok=True)

    stems_dir = proj / "stems"
    sep = separate_vocals(
        input_audio=src,
        stems_dir=stems_dir,
        prefer_cpu=prefer_cpu,
        force=force_separate,
    )

    analysis = analyze_accompaniment(sep.no_vocals_wav, enforce_44=True)
    save_song_data(
        project_dir=proj,
        analysis=analysis,
        transpose_semitones=transpose_semitones,
        rights_confirmed=rights_confirmed,
        title=title or src.stem,
        author=author,
        steps_completed=["separate", "analyze"],
    )
    outputs = render_guitar_only(
        project_dir=proj,
        transpose_semitones=transpose_semitones,
        soundfont_path=soundfont_path,
        program=program,
    )
    return analysis, outputs


def run_stage2_pipeline(
    input_audio: str | Path,
    lyrics_text: str | None = None,
    title: str = "",
    author: str = "",
    background_image: str | Path | None = None,
    project_dir: str | Path | None = None,
    transpose_semitones: int = 0,
    rights_confirmed: bool = False,
    soundfont_path: str | Path | None = None,
    whisper_model: str = "small",
    prefer_cpu: bool = False,
    force_separate: bool = False,
    program: int = GM_ACOUSTIC_STEEL,
) -> dict[str, Any]:
    """Chạy trọn quy trình Giai đoạn 1 + 2: nhạc vào -> guitar.wav -> khớp/tự ghi lời -> video karaoke MP4."""
    analysis, stage1_out = run_stage1_pipeline(
        input_audio=input_audio,
        project_dir=project_dir,
        transpose_semitones=transpose_semitones,
        rights_confirmed=rights_confirmed,
        soundfont_path=soundfont_path,
        prefer_cpu=prefer_cpu,
        force_separate=force_separate,
        program=program,
        title=title,
        author=author,
    )
    proj = stage1_out["project_dir"]
    vocals_wav = proj / "stems" / "vocals.wav"

    lyrics_res = extract_or_align_lyrics(
        vocals_wav=vocals_wav,
        audio_duration=analysis.duration_sec,
        user_lyrics_text=lyrics_text,
        model_size=whisper_model,
        prefer_cpu=prefer_cpu,
    )
    lyrics_json = save_lyrics_data(proj, lyrics_res)
    _mark_step_done(proj, "lyrics")

    video_out = render_video_only(
        project_dir=proj,
        title=title or Path(input_audio).stem,
        author=author,
        background_image=background_image,
    )

    return {
        "analysis": analysis,
        "lyrics": lyrics_res,
        "project_dir": proj,
        "guitar_wav": stage1_out["guitar_wav"],
        "compare_wav": stage1_out.get("compare_wav"),
        "chords_txt": stage1_out["chords_txt"],
        "lyrics_json": lyrics_json,
        "subtitles_ass": video_out["subtitles_ass"],
        "background_png": video_out["background_png"],
        "video_mp4": video_out["video_mp4"],
        "measured_lufs": video_out["measured_lufs"],
    }
