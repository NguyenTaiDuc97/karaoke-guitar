"""Phân tích nhịp, kiểm tra nhịp 4/4, dò tông và nhận diện hợp âm (Chroma + Viterbi)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import librosa
import numpy as np

from karaoke_guitar.midi_guitar import MeasureChord
from karaoke_guitar.voicings import NOTE_NAMES_SHARP

# Krumhansl-Schmuckler profiles cho dò tông trưởng / thứ
_MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=np.float64,
)
_MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=np.float64,
)

# Các hợp âm tự nhiên (diatonic) của giọng Trưởng và Thứ (khoảng cách từ âm chủ + loại)
_DIATONIC_MAJOR = [(0, ""), (2, "m"), (4, "m"), (5, ""), (7, ""), (9, "m")]
_DIATONIC_MINOR = [(0, "m"), (3, ""), (5, "m"), (7, "m"), (7, ""), (8, ""), (10, "")]


class UnsupportedTimeSignatureError(ValueError):
    """Ném lỗi rõ ràng khi bài hát không phải nhịp 4/4."""


@dataclass
class MeterCheckResult:
    numerator: int
    denominator: int
    downbeat_offset: int
    score_4: float
    score_3: float
    confidence: float


@dataclass
class SongAnalysis:
    tempo_bpm: float
    time_signature: str
    key: str
    duration_sec: float
    beat_times: list[float]
    downbeat_offset: int
    beat_chords: list[str]
    measures: list[MeasureChord]
    meter_confidence: float


def _build_chord_templates() -> tuple[list[str], np.ndarray]:
    """Tạo 24 mẫu hợp âm (12 Trưởng + 12 Thứ) đã chuẩn hóa L2."""
    labels: list[str] = []
    templates: list[np.ndarray] = []

    for root in range(12):
        # Hợp âm Trưởng: bậc 1 (gốc), bậc 3 trưởng (+4), bậc 5 đúng (+7)
        maj = np.zeros(12, dtype=np.float64)
        maj[root] = 1.0
        maj[(root + 4) % 12] = 0.85
        maj[(root + 7) % 12] = 0.78
        maj /= np.linalg.norm(maj)
        labels.append(NOTE_NAMES_SHARP[root])
        templates.append(maj)

        # Hợp âm Thứ: bậc 1 (gốc), bậc 3 thứ (+3), bậc 5 đúng (+7)
        min_t = np.zeros(12, dtype=np.float64)
        min_t[root] = 1.0
        min_t[(root + 3) % 12] = 0.85
        min_t[(root + 7) % 12] = 0.78
        min_t /= np.linalg.norm(min_t)
        labels.append(f"{NOTE_NAMES_SHARP[root]}m")
        templates.append(min_t)

    return labels, np.vstack(templates)


CHORD_LABELS, CHORD_TEMPLATES = _build_chord_templates()
NO_CHORD_IDX = len(CHORD_LABELS)  # Chỉ số 24 = "N" (nghỉ)
ALL_CHORD_LABELS = CHORD_LABELS + ["N"]


def detect_key(chroma: np.ndarray) -> tuple[str, int, bool]:
    """Dò tông bài hát (vd 'C', 'Am') theo Krumhansl-Schmuckler.

    Trả về (tên_tông, root_pc, is_minor).
    """
    chroma_sum = np.sum(chroma, axis=1)
    if np.linalg.norm(chroma_sum) < 1e-8:
        return "C", 0, False

    best_score = -1e9
    best_root = 0
    best_is_minor = False

    for root in range(12):
        maj_rot = np.roll(_MAJOR_PROFILE, root)
        min_rot = np.roll(_MINOR_PROFILE, root)
        maj_corr = float(np.corrcoef(chroma_sum, maj_rot)[0, 1])
        min_corr = float(np.corrcoef(chroma_sum, min_rot)[0, 1])
        if maj_corr > best_score:
            best_score = maj_corr
            best_root = root
            best_is_minor = False
        if min_corr > best_score:
            best_score = min_corr
            best_root = root
            best_is_minor = True

    key_name = f"{NOTE_NAMES_SHARP[best_root]}{'m' if best_is_minor else ''}"
    return key_name, best_root, best_is_minor


def _normalize_signal(x: np.ndarray) -> np.ndarray:
    std = float(np.std(x))
    if std < 1e-8:
        return np.zeros_like(x)
    return (x - float(np.mean(x))) / std


def detect_time_signature_and_downbeat(
    beat_chroma: np.ndarray,
    beat_onset: np.ndarray,
    beat_bass: np.ndarray,
) -> MeterCheckResult:
    """Kiểm tra bài hát có phải nhịp 4/4 hay 3/4 và tìm phách mạnh đầu ô nhịp (downbeat).

    Kết hợp 3 tín hiệu nhạc lý theo từng phách:
    1. Độ thay đổi hòa âm (chord change flux) — hợp âm thường đổi vào phách 1.
    2. Năng lượng âm trầm (bass energy) — nốt bass gốc thường rơi vào phách 1.
    3. Độ nhấn nhịp (onset strength) — phách 1 mạnh nhất ô nhịp.
    """
    n_beats = beat_chroma.shape[1]
    if n_beats < 8:
        return MeterCheckResult(
            numerator=4, denominator=4, downbeat_offset=0, score_4=1.0, score_3=0.0, confidence=0.5
        )

    # 1. Độ biến thiên hòa âm tại mỗi phách
    chroma_norm = beat_chroma / (np.linalg.norm(beat_chroma, axis=0, keepdims=True) + 1e-8)
    chord_flux = np.zeros(n_beats, dtype=np.float64)
    chord_flux[0] = 1.0
    chord_flux[1:] = np.linalg.norm(chroma_norm[:, 1:] - chroma_norm[:, :-1], axis=0)

    # Gộp 3 đặc trưng đã chuẩn hóa
    accent = (
        0.50 * _normalize_signal(chord_flux)
        + 0.30 * _normalize_signal(beat_bass)
        + 0.20 * _normalize_signal(beat_onset)
    )

    def _period_score(period: int) -> tuple[float, int]:
        phase_means = [float(np.mean(accent[p::period])) for p in range(period)]
        best_phase = int(np.argmax(phase_means))
        # Độ tương phản giữa phách mạnh nhất và các phách còn lại
        others = [m for i, m in enumerate(phase_means) if i != best_phase]
        contrast = phase_means[best_phase] - float(np.mean(others))

        # Tự tương quan chuẩn hóa tại độ trễ period và 2*period
        a0 = accent - np.mean(accent)
        denom = float(np.dot(a0, a0)) + 1e-8
        ac_1 = float(np.dot(a0[:-period], a0[period:])) / denom if n_beats > period else 0.0
        ac_2 = float(np.dot(a0[: -2 * period], a0[2 * period :])) / denom if n_beats > 2 * period else ac_1

        total = 0.65 * max(0.0, contrast) + 0.35 * max(0.0, 0.6 * ac_1 + 0.4 * ac_2)
        return total, best_phase

    score_4, phase_4 = _period_score(4)
    score_3, phase_3 = _period_score(3)

    # Chỉ kết luận là nhịp 3/4 khi chu kỳ 3 vượt trội rõ ràng so với chu kỳ 4
    if score_3 > 0.28 and score_3 > score_4 * 1.25:
        confidence = min(1.0, score_3 / (score_3 + score_4 + 1e-6))
        return MeterCheckResult(
            numerator=3,
            denominator=4,
            downbeat_offset=phase_3,
            score_4=score_4,
            score_3=score_3,
            confidence=confidence,
        )

    confidence = min(1.0, score_4 / (score_4 + score_3 + 1e-6)) if (score_4 + score_3) > 1e-6 else 0.5
    return MeterCheckResult(
        numerator=4,
        denominator=4,
        downbeat_offset=phase_4,
        score_4=score_4,
        score_3=score_3,
        confidence=confidence,
    )


def decode_chords_viterbi(
    beat_chroma: np.ndarray,
    beat_rms: np.ndarray,
    downbeat_offset: int,
    key_root: int,
    key_is_minor: bool,
) -> list[str]:
    """Khớp mẫu hợp âm và làm mượt bằng giải thuật Viterbi bám vị trí phách trong ô nhịp 4/4."""
    n_beats = beat_chroma.shape[1]
    n_states = len(ALL_CHORD_LABELS)  # 24 hợp âm + 1 trạng thái nghỉ "N"
    if n_beats == 0:
        return []

    # Ưu tiên nhẹ cho hợp âm tự nhiên thuộc tông bài hát (giảm nhiễu khi giọng/trống lọt vào)
    diatonic_set = set()
    for interval, qual in (_DIATONIC_MINOR if key_is_minor else _DIATONIC_MAJOR):
        diatonic_set.add(f"{NOTE_NAMES_SHARP[(key_root + interval) % 12]}{qual}")
    diatonic_bonus = np.array(
        [0.045 if lbl in diatonic_set else 0.0 for lbl in CHORD_LABELS], dtype=np.float64
    )

    rms_ref = float(np.percentile(beat_rms, 90)) if n_beats > 0 else 1.0
    silence_thresh = max(1e-4, rms_ref * 0.08)

    # Điểm phát xạ (log-emission) cho từng phách
    emissions = np.full((n_beats, n_states), -4.0, dtype=np.float64)
    for t in range(n_beats):
        vec = beat_chroma[:, t]
        norm = float(np.linalg.norm(vec))
        if beat_rms[t] < silence_thresh or norm < 1e-6:
            emissions[t, NO_CHORD_IDX] = 1.5
            emissions[t, :NO_CHORD_IDX] = -2.5
        else:
            sim = CHORD_TEMPLATES @ (vec / norm) + diatonic_bonus
            # Phóng đại sự khác biệt tương đồng để Viterbi bám chặt tín hiệu rõ ràng
            emissions[t, :NO_CHORD_IDX] = sim * 4.5
            emissions[t, NO_CHORD_IDX] = 0.5

    # Giải thuật Viterbi với phạt đổi hợp âm phụ thuộc vị trí phách trong ô nhịp 4/4:
    # - Đổi đúng phách 1 (đầu ô nhịp): phạt thấp (dễ đổi hợp âm)
    # - Đổi ở phách 3 (giữa ô nhịp): phạt trung bình
    # - Đổi ở phách 2 hoặc 4 (phách yếu): phạt cao (chống nhảy hợp âm lặt vặt)
    dp = np.zeros((n_beats, n_states), dtype=np.float64)
    backptr = np.zeros((n_beats, n_states), dtype=np.int32)
    dp[0] = emissions[0]

    for t in range(1, n_beats):
        beat_in_bar = (t - downbeat_offset) % 4
        if beat_in_bar == 0:
            switch_penalty = 0.95
        elif beat_in_bar == 2:
            switch_penalty = 1.65
        else:
            switch_penalty = 3.20

        prev_scores = dp[t - 1]
        best_prev_idx = int(np.argmax(prev_scores))
        best_prev_val = prev_scores[best_prev_idx]

        for s in range(n_states):
            stay_val = prev_scores[s]
            switch_val = best_prev_val - switch_penalty
            if stay_val >= switch_val:
                dp[t, s] = stay_val + emissions[t, s]
                backptr[t, s] = s
            else:
                dp[t, s] = switch_val + emissions[t, s]
                backptr[t, s] = best_prev_idx

    # Truy vết chuỗi hợp âm tối ưu
    path = np.zeros(n_beats, dtype=np.int32)
    path[-1] = int(np.argmax(dp[-1]))
    for t in range(n_beats - 2, -1, -1):
        path[t] = backptr[t + 1, path[t + 1]]

    return [ALL_CHORD_LABELS[idx] for idx in path]


def _majority_chord(chords: Sequence[str]) -> str:
    """Chọn hợp âm xuất hiện nhiều nhất trong nửa ô nhịp (2 phách)."""
    if not chords:
        return "N"
    if len(chords) == 1:
        return chords[0]
    counts: dict[str, int] = {}
    for c in chords:
        counts[c] = counts.get(c, 0) + 1
    return max(counts.items(), key=lambda kv: kv[1])[0]


def group_beats_into_measures(
    beat_times: Sequence[float],
    beat_chords: Sequence[str],
    downbeat_offset: int,
    duration_sec: float,
) -> list[MeasureChord]:
    """Gom chuỗi phách thành từng ô nhịp 4/4 chuẩn (mỗi ô có 1 hợp âm hoặc đổi ở phách 3)."""
    n_beats = len(beat_times)
    if n_beats < 4:
        raise ValueError("File nhạc quá ngắn, không đủ 1 ô nhịp 4/4 để phân tích.")

    median_beat = float(np.median(np.diff(beat_times)))
    # Mở rộng thêm 1 mốc phách cuối để ô nhịp cuối có thời lượng đầy đủ
    ext_beats = list(beat_times) + [min(duration_sec + median_beat, beat_times[-1] + median_beat)]

    measures: list[MeasureChord] = []
    bar_idx = 0
    pos = downbeat_offset

    # Nếu có phần lấy đà đầu bài (anacrusis) >= 2 phách trước downbeat, giữ lại hợp âm đầu
    while pos + 4 <= n_beats:
        bar_beats = [float(ext_beats[pos + k]) for k in range(5)]
        first_half = _majority_chord(beat_chords[pos : pos + 2])
        second_half = _majority_chord(beat_chords[pos + 2 : pos + 4])
        measures.append(
            MeasureChord(
                bar_index=bar_idx,
                beat_times=bar_beats,
                chord=first_half,
                chord_second_half=second_half if second_half != first_half else None,
            )
        )
        bar_idx += 1
        pos += 4

    return measures


def analyze_accompaniment(
    accompaniment_wav: str | Path,
    sr: int = 22050,
    hop_length: int = 512,
    enforce_44: bool = True,
) -> SongAnalysis:
    """Phân tích toàn diện phần nhạc không lời: nhịp, kiểm tra 4/4, tông và hợp âm theo ô nhịp."""
    wav_path = Path(accompaniment_wav)
    if not wav_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file nhạc không lời: {wav_path}")

    y, sr_loaded = librosa.load(str(wav_path), sr=sr, mono=True)
    duration_sec = float(len(y) / sr_loaded)
    if duration_sec < 3.0:
        raise ValueError("File nhạc quá ngắn (dưới 3 giây), không thể phân tích nhịp và hợp âm.")

    # Tách phần giai điệu/hòa âm và phần trống gõ để dò nhịp & hợp âm chính xác hơn
    y_harm, y_perc = librosa.effects.hpss(y)

    # 1. Dò nhịp và vị trí các phách thật của bài
    onset_env = librosa.onset.onset_strength(y=y, sr=sr_loaded, hop_length=hop_length)
    tempo_raw, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env,
        sr=sr_loaded,
        hop_length=hop_length,
        start_bpm=90.0,
        trim=False,
    )
    tempo_bpm = float(np.atleast_1d(tempo_raw)[0])
    beat_frames = np.asarray(beat_frames, dtype=int)
    if len(beat_frames) < 4:
        raise ValueError("Không dò được đủ phách nhịp từ file nhạc này.")

    beat_times = librosa.frames_to_time(beat_frames, sr=sr_loaded, hop_length=hop_length)

    # 2. Tính đặc trưng hòa âm (CQT Chroma đã bù lệch chuẩn dây) trên phần harmonic
    tuning = float(librosa.estimate_tuning(y=y_harm, sr=sr_loaded))
    chroma = librosa.feature.chroma_cqt(
        y=y_harm,
        sr=sr_loaded,
        hop_length=hop_length,
        tuning=tuning,
        bins_per_octave=36,
    )

    # Năng lượng toàn dải và năng lượng trầm (bass 40-250 Hz) đồng bộ theo phách
    rms = librosa.feature.rms(y=y_harm, hop_length=hop_length)
    S_power = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop_length)) ** 2
    freqs = librosa.fft_frequencies(sr=sr_loaded, n_fft=2048)
    bass_mask = (freqs >= 40.0) & (freqs <= 250.0)
    bass_energy = np.sqrt(np.mean(S_power[bass_mask], axis=0, keepdims=True) + 1e-10)

    # Đồng bộ theo từng đoạn giữa beat[k] -> beat[k+1]
    sync_bounds = np.clip(beat_frames, 0, chroma.shape[1] - 1)
    beat_chroma = librosa.util.sync(chroma, sync_bounds, aggregate=np.median)
    beat_rms = librosa.util.sync(rms, sync_bounds, aggregate=np.mean)[0]
    beat_bass = librosa.util.sync(bass_energy, sync_bounds, aggregate=np.mean)[0]

    # librosa.util.sync thêm 1 cột trước beat đầu tiên nếu beat_frames[0] > 0; cắt cho khớp số phách
    if beat_chroma.shape[1] > len(beat_frames):
        offset_col = beat_chroma.shape[1] - len(beat_frames)
        beat_chroma = beat_chroma[:, offset_col:]
        beat_rms = beat_rms[offset_col:]
        beat_bass = beat_bass[offset_col:]

    beat_onset = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)]

    # 3. Kiểm tra nhịp 4/4 và tìm phách đầu ô nhịp (downbeat)
    meter = detect_time_signature_and_downbeat(beat_chroma, beat_onset, beat_bass)
    if enforce_44 and meter.numerator != 4:
        raise UnsupportedTimeSignatureError(
            f"Bài hát này có dấu hiệu nhịp {meter.numerator}/{meter.denominator}, không phải nhịp 4/4 "
            f"(chỉ số nhịp 3: {meter.score_3:.2f}, chỉ số nhịp 4: {meter.score_4:.2f}). "
            "Bản hiện tại chỉ hỗ trợ điệu Ballad nhịp 4/4 nên ứng dụng dừng lại, không cố đánh sai nhịp."
        )

    # 4. Dò tông bài hát
    key_name, key_root, key_is_minor = detect_key(chroma)

    # 5. Dò hợp âm theo phách bằng Viterbi và gom thành ô nhịp 4/4
    beat_chords = decode_chords_viterbi(
        beat_chroma=beat_chroma,
        beat_rms=beat_rms,
        downbeat_offset=meter.downbeat_offset,
        key_root=key_root,
        key_is_minor=key_is_minor,
    )

    measures = group_beats_into_measures(
        beat_times=beat_times.tolist(),
        beat_chords=beat_chords,
        downbeat_offset=meter.downbeat_offset,
        duration_sec=duration_sec,
    )

    return SongAnalysis(
        tempo_bpm=round(tempo_bpm, 2),
        time_signature=f"{meter.numerator}/{meter.denominator}",
        key=key_name,
        duration_sec=round(duration_sec, 3),
        beat_times=[round(float(t), 4) for t in beat_times],
        downbeat_offset=meter.downbeat_offset,
        beat_chords=beat_chords,
        measures=measures,
        meter_confidence=round(meter.confidence, 3),
    )
