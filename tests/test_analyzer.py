"""Kiểm thử tự động cho bộ dò nhịp 4/4, từ chối nhịp 3/4, dò hợp âm Viterbi và trộn đối chiếu."""

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from karaoke_guitar.analyzer import UnsupportedTimeSignatureError, analyze_accompaniment
from karaoke_guitar.synthetic_test import (
    GROUND_TRUTH_BPM,
    GROUND_TRUTH_CHORDS,
    evaluate_accuracy,
    synthesize_test_song_44,
    synthesize_waltz_34_wav,
)
from karaoke_guitar.synth import create_comparison_wav


def test_analyzer_accepts_44_and_detects_chords_accurately(tmp_path: Path) -> None:
    gt = synthesize_test_song_44(tmp_path / "ballad44")
    analysis = analyze_accompaniment(gt["accompaniment_wav"], enforce_44=True)

    assert analysis.time_signature == "4/4"
    assert abs(analysis.tempo_bpm - GROUND_TRUTH_BPM) <= 3.0
    assert analysis.key == "C"

    metrics = evaluate_accuracy(
        gt_segments=gt["segments"],
        gt_beat_times=gt["beat_times"],
        pred_measures=analysis.measures,
        pred_beat_times=analysis.beat_times,
    )
    assert metrics["chord_accuracy_pct"] >= 85.0, f"Độ chính xác hợp âm thấp: {metrics}"
    assert metrics["median_beat_offset_ms"] <= 60.0, f"Sai lệch phách cao: {metrics}"


def test_analyzer_rejects_34_waltz_clearly(tmp_path: Path) -> None:
    waltz_wav = synthesize_waltz_34_wav(tmp_path / "waltz34.wav")
    with pytest.raises(UnsupportedTimeSignatureError) as exc_info:
        analyze_accompaniment(waltz_wav, enforce_44=True)
    assert "3/4" in str(exc_info.value)
    assert "4/4" in str(exc_info.value)


def test_comparison_wav_puts_guitar_left_and_vocals_right(tmp_path: Path) -> None:
    sr = 44100
    t = np.linspace(0, 1.0, sr, endpoint=False, dtype=np.float32)
    # Kênh guitar = sóng 220Hz, kênh giọng = sóng 880Hz (khác tần số rõ rệt)
    guitar_sig = 0.5 * np.sin(2 * np.pi * 220.0 * t)
    vocal_sig = 0.5 * np.sin(2 * np.pi * 880.0 * t)

    g_path = tmp_path / "guitar.wav"
    v_path = tmp_path / "vocals.wav"
    c_path = tmp_path / "compare.wav"
    sf.write(str(g_path), guitar_sig, sr)
    sf.write(str(v_path), vocal_sig, sr)

    create_comparison_wav(g_path, v_path, c_path)
    stereo, sr_out = sf.read(str(c_path), dtype="float32")
    assert sr_out == sr
    assert stereo.ndim == 2 and stereo.shape[1] == 2

    # Kênh trái tương quan ~1 với guitar, kênh phải tương quan ~1 với vocals
    corr_left = float(np.corrcoef(stereo[:, 0], guitar_sig)[0, 1])
    corr_right = float(np.corrcoef(stereo[:, 1], vocal_sig)[0, 1])
    assert corr_left > 0.99
    assert corr_right > 0.99
