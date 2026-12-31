"""Cấu hình hệ thống, phát hiện GPU/CPU và tìm công cụ (FFmpeg, FluidSynth, SoundFont)."""

from __future__ import annotations

import os
import platform
import shutil
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SOUNDFONT_DIR = ROOT_DIR / "soundfonts"
PROJECTS_DIR = ROOT_DIR / "projects"

# Thứ tự ưu tiên SoundFont cho phép dùng thương mại (xem LICENSES.md)
SOUNDFONT_CANDIDATES = [
    SOUNDFONT_DIR / "FluidR3_GM.sf2",
    Path("/usr/share/sounds/sf2/FluidR3_GM.sf2"),
    Path("/usr/share/soundfonts/FluidR3_GM.sf2"),
    Path("C:/soundfonts/FluidR3_GM.sf2"),
    SOUNDFONT_DIR / "default.sf2",
    Path("/usr/share/sounds/sf2/default-GM.sf2"),
]

# General MIDI Program numbers cho guitar mộc
GM_ACOUSTIC_NYLON = 24
GM_ACOUSTIC_STEEL = 25


@dataclass
class DeviceInfo:
    device: str  # "cuda" hoặc "cpu"
    gpu_name: str | None
    message_vi: str


def detect_compute_device(prefer_cpu: bool = False) -> DeviceInfo:
    """Tự kiểm tra card NVIDIA (CUDA). Nếu không có thì chạy CPU và báo trước."""
    if prefer_cpu:
        return DeviceInfo(
            device="cpu",
            gpu_name=None,
            message_vi="Đang chạy bằng CPU theo tùy chọn (tốc độ tách nhạc sẽ chậm hơn GPU).",
        )

    try:
        import torch

        if torch.cuda.is_available():
            gpu_name = torch.cuda.get_device_name(0)
            return DeviceInfo(
                device="cuda",
                gpu_name=gpu_name,
                message_vi=f"Đã phát hiện card đồ họa NVIDIA: {gpu_name}. Ứng dụng sẽ dùng GPU để chạy nhanh.",
            )
    except Exception:
        pass

    return DeviceInfo(
        device="cpu",
        gpu_name=None,
        message_vi=(
            "Không tìm thấy card đồ họa NVIDIA hỗ trợ GPU. "
            "Ứng dụng sẽ chạy bằng CPU — bước tách giọng sẽ chậm hơn (khoảng vài phút cho 1 bài)."
        ),
    )


def find_soundfont(explicit_path: str | Path | None = None) -> Path:
    """Tìm file SoundFont .sf2 hợp lệ (ưu tiên FluidR3_GM.sf2 giấy phép MIT)."""
    if explicit_path:
        p = Path(explicit_path).expanduser().resolve()
        if p.is_file():
            return p
        raise FileNotFoundError(f"Không tìm thấy file SoundFont tại: {p}")

    env_sf2 = os.environ.get("KARAOKE_SOUNDFONT")
    if env_sf2:
        p = Path(env_sf2).expanduser().resolve()
        if p.is_file():
            return p

    for candidate in SOUNDFONT_CANDIDATES:
        if candidate.is_file():
            return candidate.resolve()

    raise FileNotFoundError(
        "Chưa tìm thấy file bộ tiếng guitar (FluidR3_GM.sf2). "
        "Hãy chạy setup.bat (Windows) hoặc đặt FluidR3_GM.sf2 vào thư mục soundfonts/."
    )


def find_executable(name: str, env_var: str | None = None) -> str:
    """Tìm đường dẫn file chạy (fluidsynth, ffmpeg)."""
    if env_var and os.environ.get(env_var):
        candidate = os.environ[env_var]
        if Path(candidate).is_file():
            return candidate

    found = shutil.which(name)
    if found:
        return found

    if platform.system() == "Windows":
        local_tools = [
            ROOT_DIR / "tools" / name / f"{name}.exe",
            ROOT_DIR / "tools" / name / "bin" / f"{name}.exe",
            ROOT_DIR / "tools" / f"{name}.exe",
        ]
        for p in local_tools:
            if p.is_file():
                return str(p)

    raise FileNotFoundError(
        f"Không tìm thấy công cụ '{name}' trên máy. "
        f"Hãy chạy lại setup.bat hoặc cài đặt '{name}' và thêm vào PATH."
    )
