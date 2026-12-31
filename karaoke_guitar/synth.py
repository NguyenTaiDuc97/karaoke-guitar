"""Tổng hợp âm thanh guitar từ MIDI bằng FluidSynth và xuất file đối chiếu nội bộ."""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

from karaoke_guitar.config import find_executable, find_soundfont


def render_midi_to_wav(
    midi_path: str | Path,
    output_wav: str | Path,
    soundfont_path: str | Path | None = None,
    sample_rate: int = 44100,
    gain: float = 0.85,
    max_duration_sec: float | None = None,
) -> Path:
    """Phát file MIDI qua FluidSynth với SoundFont guitar và xuất `guitar.wav`."""
    midi_file = Path(midi_path).resolve()
    if not midi_file.is_file():
        raise FileNotFoundError(f"Không tìm thấy file MIDI: {midi_file}")

    sf2_path = find_soundfont(soundfont_path)
    fluidsynth_bin = find_executable("fluidsynth", env_var="KARAOKE_FLUIDSYNTH")

    out_path = Path(output_wav).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    cmd = [
        fluidsynth_bin,
        "-ni",
        "-g",
        str(gain),
        "-R",
        "1",
        "-C",
        "0",
        "-r",
        str(sample_rate),
        "-F",
        str(out_path),
        str(sf2_path),
        str(midi_file),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0 or not out_path.is_file():
        err_msg = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"FluidSynth không tạo được âm thanh guitar: {err_msg}")

    # Chuẩn hóa đỉnh biên độ an toàn (-1.5 dBFS) và cắt đuôi vang lặng thừa nếu có
    audio, sr = sf.read(str(out_path), dtype="float32")
    if max_duration_sec is not None and max_duration_sec > 0:
        limit_samples = int(round((max_duration_sec + 1.5) * sr))
        if len(audio) > limit_samples:
            audio = audio[:limit_samples]
            fade_len = min(int(0.8 * sr), len(audio))
            fade = np.linspace(1.0, 0.0, fade_len, dtype=np.float32)
            if audio.ndim == 2:
                audio[-fade_len:] *= fade[:, None]
            else:
                audio[-fade_len:] *= fade

    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 1e-6:
        target_peak = 0.84  # ~ -1.5 dBFS
        audio = audio * (target_peak / peak)
    sf.write(str(out_path), audio, sr, subtype="PCM_16")

    return out_path


def _to_mono(audio: np.ndarray) -> np.ndarray:
    if audio.ndim == 1:
        return audio.astype(np.float32)
    return np.mean(audio, axis=1).astype(np.float32)


def _match_rms(signal: np.ndarray, target_rms: float = 0.14) -> np.ndarray:
    rms = float(np.sqrt(np.mean(signal**2))) if signal.size else 0.0
    if rms < 1e-6:
        return signal
    scaled = signal * (target_rms / rms)
    peak = float(np.max(np.abs(scaled)))
    if peak > 0.92:
        scaled = scaled * (0.92 / peak)
    return scaled


def create_comparison_wav(
    guitar_wav: str | Path,
    vocals_wav: str | Path,
    output_compare_wav: str | Path,
) -> Path:
    """Tạo file đối chiếu nội bộ: Kênh TRÁI = guitar đánh lại, Kênh PHẢI = giọng gốc.

    Chỉ dùng để kiểm tra độ khớp nhịp/tông trên máy cá nhân, KHÔNG đưa vào video thành phẩm.
    """
    guitar_audio, sr_g = sf.read(str(guitar_wav), dtype="float32")
    vocals_audio, sr_v = sf.read(str(vocals_wav), dtype="float32")

    left = _to_mono(guitar_audio)
    right = _to_mono(vocals_audio)

    # Nếu tần số mẫu khác nhau thì quy về tần số mẫu của guitar (44.1kHz)
    if sr_v != sr_g:
        import librosa

        right = librosa.resample(right, orig_sr=sr_v, target_sr=sr_g).astype(np.float32)

    max_len = max(len(left), len(right))
    if len(left) < max_len:
        left = np.pad(left, (0, max_len - len(left)))
    if len(right) < max_len:
        right = np.pad(right, (0, max_len - len(right)))

    left = _match_rms(left, target_rms=0.14)
    right = _match_rms(right, target_rms=0.14)

    stereo = np.stack([left, right], axis=1)
    out_path = Path(output_compare_wav).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_path), stereo, sr_g, subtype="PCM_16")
    return out_path
