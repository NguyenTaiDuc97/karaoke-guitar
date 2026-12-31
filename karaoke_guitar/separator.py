"""Tách giọng hát và nhạc nền bằng Demucs (model htdemucs, giấy phép MIT)."""

from __future__ import annotations

import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from karaoke_guitar.config import detect_compute_device, find_executable


@dataclass
class SeparationResult:
    vocals_wav: Path
    no_vocals_wav: Path
    device_used: str
    skipped_cached: bool


def convert_to_standard_wav(input_audio: Path, output_wav: Path, sample_rate: int = 44100) -> Path:
    """Chuyển đổi MP3/WAV/M4A đầu vào sang WAV 44.1kHz stereo chuẩn bằng FFmpeg."""
    ffmpeg_bin = find_executable("ffmpeg", env_var="KARAOKE_FFMPEG")
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(input_audio),
        "-ac",
        "2",
        "-ar",
        str(sample_rate),
        "-c:a",
        "pcm_s16le",
        str(output_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg không đọc được file nhạc '{input_audio}': {proc.stderr.strip()}")
    return output_wav


def separate_vocals(
    input_audio: str | Path,
    stems_dir: str | Path,
    model_name: str = "htdemucs",
    prefer_cpu: bool = False,
    force: bool = False,
) -> SeparationResult:
    """Tách giọng hát (`vocals.wav`) và phần nhạc không lời (`no_vocals.wav`) bằng Demucs.

    Nếu đã tách sẵn trong thư mục bài hát và `force=False`, dùng lại ngay không tách lại.
    """
    src_path = Path(input_audio).expanduser().resolve()
    if not src_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file nhạc đầu vào: {src_path}")

    stems_path = Path(stems_dir).resolve()
    stems_path.mkdir(parents=True, exist_ok=True)

    vocals_out = stems_path / "vocals.wav"
    no_vocals_out = stems_path / "no_vocals.wav"

    device_info = detect_compute_device(prefer_cpu=prefer_cpu)

    if not force and vocals_out.is_file() and no_vocals_out.is_file():
        return SeparationResult(
            vocals_wav=vocals_out,
            no_vocals_wav=no_vocals_out,
            device_used=device_info.device,
            skipped_cached=True,
        )

    print(f"[Tách nhạc] {device_info.message_vi}")

    # Chuẩn hóa đầu vào sang WAV 44.1kHz bằng FFmpeg để hỗ trợ ổn định MP3/WAV/M4A trên Windows
    work_dir = stems_path / "_demucs_tmp"
    if work_dir.exists():
        shutil.rmtree(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    normalized_wav = work_dir / "input_44k.wav"
    convert_to_standard_wav(src_path, normalized_wav, sample_rate=44100)

    demucs_out = work_dir / "out"
    cmd = [
        sys.executable,
        "-m",
        "demucs.separate",
        "-n",
        model_name,
        "--two-stems=vocals",
        "-d",
        device_info.device,
        "-o",
        str(demucs_out),
        str(normalized_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        err_tail = (proc.stderr or proc.stdout or "").strip()[-800:]
        raise RuntimeError(f"Demucs tách giọng thất bại (mã lỗi {proc.returncode}):\n{err_tail}")

    raw_folder = demucs_out / model_name / "input_44k"
    raw_vocals = raw_folder / "vocals.wav"
    raw_no_vocals = raw_folder / "no_vocals.wav"
    if not raw_vocals.is_file() or not raw_no_vocals.is_file():
        raise RuntimeError(f"Không tìm thấy kết quả tách giọng tại {raw_folder}")

    shutil.move(str(raw_vocals), str(vocals_out))
    shutil.move(str(raw_no_vocals), str(no_vocals_out))
    shutil.rmtree(work_dir, ignore_errors=True)

    return SeparationResult(
        vocals_wav=vocals_out,
        no_vocals_wav=no_vocals_out,
        device_used=device_info.device,
        skipped_cached=False,
    )
