"""Tạo đoạn nhạc thử bằng code (biết trước nhịp, phách và hợp âm) để đo độ chính xác thực tế."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import mido
import numpy as np
import soundfile as sf

from karaoke_guitar.analyzer import UnsupportedTimeSignatureError, analyze_accompaniment
from karaoke_guitar.project import render_guitar_only, run_stage1_pipeline
from karaoke_guitar.synth import render_midi_to_wav
from karaoke_guitar.voicings import parse_chord_symbol

# Chuỗi hợp âm ballad 4/4 kinh điển (tông Đô trưởng - C)
GROUND_TRUTH_BPM = 84.0
GROUND_TRUTH_CHORDS = ["C", "G", "Am", "Em", "F", "C", "Dm", "G"]
GROUND_TRUTH_KEY = "C"

# Giai điệu hát mẫu (nốt MIDI theo từng phách) để giả lập giọng hát trên nền nhạc
_MELODY_NOTES = [
    # Bar 1 (C): E5, E5, F5, G5
    76, 76, 77, 79,
    # Bar 2 (G): G5, F5, E5, D5
    79, 77, 76, 74,
    # Bar 3 (Am): C5, C5, D5, E5
    72, 72, 74, 76,
    # Bar 4 (Em): E5, D5, B4, B4
    76, 74, 71, 71,
    # Bar 5 (F): C5, D5, E5, F5
    72, 74, 76, 77,
    # Bar 6 (C): E5, D5, C5, G4
    76, 74, 72, 67,
    # Bar 7 (Dm): A4, B4, C5, D5
    69, 71, 72, 74,
    # Bar 8 (G): D5, C5, B4, G4
    74, 72, 71, 67,
]


def _triad_notes(chord_symbol: str, octave_root: int = 48) -> tuple[int, list[int]]:
    parsed = parse_chord_symbol(chord_symbol)
    assert parsed is not None
    root_pc, quality, _ = parsed
    bass = 36 + root_pc  # C2..B2
    third = 3 if quality == "m" else 4
    triad = [octave_root + root_pc, octave_root + root_pc + third, octave_root + root_pc + 7]
    return bass, triad


def synthesize_test_song_44(
    out_dir: Path,
    bpm: float = GROUND_TRUTH_BPM,
    chords: list[str] | None = None,
    soundfont_path: Path | None = None,
) -> dict[str, Any]:
    """Tạo bài nhạc thử 4/4 gồm phần đệm (piano + bass + trống nhẹ) + giọng hát giả lập."""
    chords = chords or list(GROUND_TRUTH_CHORDS)
    out_dir.mkdir(parents=True, exist_ok=True)

    beat_sec = 60.0 / bpm
    ticks_per_beat = 480
    tempo_us = int(round(60_000_000 / bpm))

    # --- 1. Tạo MIDI phần nhạc đệm (Piano + Acoustic Bass + Drums nhẹ 4/4) ---
    acc_mid = mido.MidiFile(type=1, ticks_per_beat=ticks_per_beat)
    t_piano = mido.MidiTrack()
    t_bass = mido.MidiTrack()
    t_drums = mido.MidiTrack()
    acc_mid.tracks.extend([t_piano, t_bass, t_drums])

    t_piano.append(mido.MetaMessage("set_tempo", tempo=tempo_us, time=0))
    t_piano.append(mido.MetaMessage("time_signature", numerator=4, denominator=4, time=0))
    t_piano.append(mido.Message("program_change", channel=0, program=0, time=0))   # Acoustic Grand Piano
    t_bass.append(mido.Message("program_change", channel=1, program=32, time=0))   # Acoustic Bass

    # Ghi nốt theo mốc tick tuyệt đối cho từng track
    piano_ev: list[tuple[int, int, mido.Message]] = []
    bass_ev: list[tuple[int, int, mido.Message]] = []
    drum_ev: list[tuple[int, int, mido.Message]] = []

    for bar_i, chord in enumerate(chords):
        bass_note, triad = _triad_notes(chord)
        bar_start_tick = bar_i * 4 * ticks_per_beat

        # Bass đánh rõ vào phách 1 và phách 3
        for b_off, dur_beats, vel in [(0, 2.0, 96), (2, 1.8, 78)]:
            st = bar_start_tick + int(b_off * ticks_per_beat)
            en = st + int(dur_beats * ticks_per_beat) - 10
            bass_ev.append((st, 1, mido.Message("note_on", channel=1, note=bass_note, velocity=vel, time=0)))
            bass_ev.append((en, 0, mido.Message("note_off", channel=1, note=bass_note, velocity=0, time=0)))

        # Piano giữ hợp âm rõ phách 1 và nhắc nhẹ phách 3
        for b_off, dur_beats, vel in [(0, 2.0, 82), (2, 1.9, 68)]:
            st = bar_start_tick + int(b_off * ticks_per_beat)
            en = st + int(dur_beats * ticks_per_beat) - 15
            for n in triad:
                piano_ev.append((st, 1, mido.Message("note_on", channel=0, note=n, velocity=vel, time=0)))
                piano_ev.append((en, 0, mido.Message("note_off", channel=0, note=n, velocity=0, time=0)))

        # Trống ballad 4/4 rõ phách: Kick (36) ở 1 & 3, Snare (38) ở 2 & 4, Hi-hat (42) mỗi phách
        for beat in range(4):
            st = bar_start_tick + beat * ticks_per_beat
            en = st + 120
            # Hi-hat
            drum_ev.append((st, 1, mido.Message("note_on", channel=9, note=42, velocity=56, time=0)))
            drum_ev.append((en, 0, mido.Message("note_off", channel=9, note=42, velocity=0, time=0)))
            if beat == 0:
                drum_ev.append((st, 1, mido.Message("note_on", channel=9, note=36, velocity=98, time=0)))
                drum_ev.append((en, 0, mido.Message("note_off", channel=9, note=36, velocity=0, time=0)))
            elif beat == 2:
                drum_ev.append((st, 1, mido.Message("note_on", channel=9, note=36, velocity=78, time=0)))
                drum_ev.append((en, 0, mido.Message("note_off", channel=9, note=36, velocity=0, time=0)))
            else:
                drum_ev.append((st, 1, mido.Message("note_on", channel=9, note=38, velocity=72, time=0)))
                drum_ev.append((en, 0, mido.Message("note_off", channel=9, note=38, velocity=0, time=0)))

    def _flush(track: mido.MidiTrack, events: list[tuple[int, int, mido.Message]]) -> None:
        events.sort(key=lambda item: (item[0], item[1]))
        cur = 0
        for tick, _p, msg in events:
            msg.time = max(0, tick - cur)
            track.append(msg)
            cur = tick
        track.append(mido.MetaMessage("end_of_track", time=ticks_per_beat))

    _flush(t_piano, piano_ev)
    _flush(t_bass, bass_ev)
    _flush(t_drums, drum_ev)

    acc_midi = out_dir / "_synth_accompaniment.mid"
    acc_wav = out_dir / "_synth_accompaniment.wav"
    acc_mid.save(str(acc_midi))
    render_midi_to_wav(acc_midi, acc_wav, soundfont_path=soundfont_path, sample_rate=44100)

    # --- 2. Tạo phần giọng hát giả lập (Choir/Voice Oohs - GM program 53) ---
    voc_mid = mido.MidiFile(type=1, ticks_per_beat=ticks_per_beat)
    t_voc = mido.MidiTrack()
    voc_mid.tracks.append(t_voc)
    t_voc.append(mido.MetaMessage("set_tempo", tempo=tempo_us, time=0))
    t_voc.append(mido.Message("program_change", channel=0, program=53, time=0))  # Voice Oohs

    voc_ev: list[tuple[int, int, mido.Message]] = []
    n_beats = len(chords) * 4
    for b_idx in range(n_beats):
        note = _MELODY_NOTES[b_idx % len(_MELODY_NOTES)]
        st = b_idx * ticks_per_beat
        en = st + int(ticks_per_beat * 0.85)
        voc_ev.append((st, 1, mido.Message("note_on", channel=0, note=note, velocity=86, time=0)))
        voc_ev.append((en, 0, mido.Message("note_off", channel=0, note=note, velocity=0, time=0)))
    _flush(t_voc, voc_ev)

    voc_midi = out_dir / "_synth_vocal.mid"
    voc_wav = out_dir / "_synth_vocal.wav"
    voc_mid.save(str(voc_midi))
    render_midi_to_wav(voc_midi, voc_wav, soundfont_path=soundfont_path, sample_rate=44100)

    # --- 3. Trộn nhạc đệm + giọng giả lập thành file đầu vào hoàn chỉnh ---
    a_audio, sr = sf.read(str(acc_wav), dtype="float32")
    v_audio, _ = sf.read(str(voc_wav), dtype="float32")
    max_len = max(len(a_audio), len(v_audio))
    if len(a_audio) < max_len:
        a_audio = np.pad(a_audio, ((0, max_len - len(a_audio)), (0, 0)))
    if len(v_audio) < max_len:
        v_audio = np.pad(v_audio, ((0, max_len - len(v_audio)), (0, 0)))

    mix = 0.68 * a_audio + 0.45 * v_audio
    peak = float(np.max(np.abs(mix)))
    if peak > 0.92:
        mix = mix * (0.92 / peak)

    mix_wav = out_dir / "synthetic_ballad_mix.wav"
    sf.write(str(mix_wav), mix, sr, subtype="PCM_16")

    gt_beat_times = [round(i * beat_sec, 4) for i in range(n_beats)]
    gt_segments = [
        {
            "bar_index": i,
            "start_sec": round(i * 4 * beat_sec, 4),
            "end_sec": round((i + 1) * 4 * beat_sec, 4),
            "chord": chord,
        }
        for i, chord in enumerate(chords)
    ]
    return {
        "mix_wav": mix_wav,
        "accompaniment_wav": acc_wav,
        "vocal_wav": voc_wav,
        "bpm": bpm,
        "key": GROUND_TRUTH_KEY,
        "beat_times": gt_beat_times,
        "segments": gt_segments,
    }


def synthesize_waltz_34_wav(out_wav: Path, bpm: float = 96.0, soundfont_path: Path | None = None) -> Path:
    """Tạo đoạn nhạc nhịp 3/4 (valse: Bùm - Chát - Chát) để kiểm tra bộ từ chối sai nhịp."""
    chords = ["C", "G", "Am", "F", "C", "G", "F", "C"]
    ticks_per_beat = 480
    tempo_us = int(round(60_000_000 / bpm))

    mid = mido.MidiFile(type=1, ticks_per_beat=ticks_per_beat)
    t_piano = mido.MidiTrack()
    t_drums = mido.MidiTrack()
    mid.tracks.extend([t_piano, t_drums])

    t_piano.append(mido.MetaMessage("set_tempo", tempo=tempo_us, time=0))
    t_piano.append(mido.MetaMessage("time_signature", numerator=3, denominator=4, time=0))
    t_piano.append(mido.Message("program_change", channel=0, program=0, time=0))

    p_ev: list[tuple[int, int, mido.Message]] = []
    d_ev: list[tuple[int, int, mido.Message]] = []

    for bar_i, chord in enumerate(chords):
        bass, triad = _triad_notes(chord)
        bar_start = bar_i * 3 * ticks_per_beat
        # Phách 1: Bass mạnh + Kick
        p_ev.append((bar_start, 1, mido.Message("note_on", channel=0, note=bass, velocity=105, time=0)))
        p_ev.append((bar_start + ticks_per_beat - 20, 0, mido.Message("note_off", channel=0, note=bass, velocity=0, time=0)))
        d_ev.append((bar_start, 1, mido.Message("note_on", channel=9, note=36, velocity=108, time=0)))
        d_ev.append((bar_start + 120, 0, mido.Message("note_off", channel=9, note=36, velocity=0, time=0)))
        # Phách 2 & 3: Hợp âm nhẹ + Snare nhẹ
        for b in (1, 2):
            st = bar_start + b * ticks_per_beat
            en = st + int(ticks_per_beat * 0.75)
            for n in triad:
                p_ev.append((st, 1, mido.Message("note_on", channel=0, note=n, velocity=70, time=0)))
                p_ev.append((en, 0, mido.Message("note_off", channel=0, note=n, velocity=0, time=0)))
            d_ev.append((st, 1, mido.Message("note_on", channel=9, note=42, velocity=55, time=0)))
            d_ev.append((st + 120, 0, mido.Message("note_off", channel=9, note=42, velocity=0, time=0)))

    for track, events in [(t_piano, p_ev), (t_drums, d_ev)]:
        events.sort(key=lambda item: (item[0], item[1]))
        cur = 0
        for tick, _p, msg in events:
            msg.time = max(0, tick - cur)
            track.append(msg)
            cur = tick
        track.append(mido.MetaMessage("end_of_track", time=ticks_per_beat))

    tmp_mid = out_wav.with_suffix(".mid")
    tmp_mid.parent.mkdir(parents=True, exist_ok=True)
    mid.save(str(tmp_mid))
    render_midi_to_wav(tmp_mid, out_wav, soundfont_path=soundfont_path, sample_rate=22050)
    return out_wav


def evaluate_accuracy(
    gt_segments: list[dict[str, Any]],
    gt_beat_times: list[float],
    pred_measures: list[Any],
    pred_beat_times: list[float],
) -> dict[str, Any]:
    """Đo tỷ lệ hợp âm đúng theo thời gian (lấy mẫu mỗi 0.05s) và sai lệch phách (ms)."""
    total_end = gt_segments[-1]["end_sec"]
    sample_times = np.arange(0.1, total_end - 0.1, 0.05)

    def _gt_at(t: float) -> str:
        for seg in gt_segments:
            if seg["start_sec"] <= t < seg["end_sec"]:
                return seg["chord"]
        return "N"

    def _pred_at(t: float) -> str:
        for m in pred_measures:
            if m.start_sec <= t < m.end_sec:
                mid_t = m.beat_times[2]
                if m.chord_second_half and t >= mid_t:
                    return m.chord_second_half
                return m.chord
        return "N"

    matches = 0
    for t in sample_times:
        if _gt_at(float(t)) == _pred_at(float(t)):
            matches += 1
    chord_acc_pct = 100.0 * matches / max(1, len(sample_times))

    # Sai lệch phách: khoảng cách gần nhất từ mỗi phách chuẩn tới phách dự đoán (ms)
    pred_arr = np.array(pred_beat_times, dtype=np.float64)
    offsets_ms: list[float] = []
    for gt_t in gt_beat_times:
        if pred_arr.size:
            nearest = float(np.min(np.abs(pred_arr - gt_t))) * 1000.0
            offsets_ms.append(nearest)

    mean_beat_offset_ms = float(np.mean(offsets_ms)) if offsets_ms else -1.0
    median_beat_offset_ms = float(np.median(offsets_ms)) if offsets_ms else -1.0

    return {
        "chord_accuracy_pct": round(chord_acc_pct, 2),
        "mean_beat_offset_ms": round(mean_beat_offset_ms, 2),
        "median_beat_offset_ms": round(median_beat_offset_ms, 2),
    }


def run_synthetic_benchmark(out_dir: Path, run_demucs: bool = True) -> dict[str, Any]:
    """Chạy kiểm thử đầy đủ Giai đoạn 1 trên đoạn nhạc thử tự tạo và trả về số liệu thật."""
    t0 = time.perf_counter()
    synth_dir = out_dir / "_synth_inputs"
    gt = synthesize_test_song_44(synth_dir)

    if run_demucs:
        analysis, outputs = run_stage1_pipeline(
            input_audio=gt["mix_wav"],
            project_dir=out_dir,
            transpose_semitones=0,
            rights_confirmed=True,
            force_separate=True,
        )
        # Thử luôn tính năng đổi tông +2 không tách nhạc lại
        t_re = time.perf_counter()
        render_guitar_only(out_dir, transpose_semitones=2)
        rerender_sec = round(time.perf_counter() - t_re, 2)
        # Trả về tông gốc 0 cho file cuối
        outputs = render_guitar_only(out_dir, transpose_semitones=0)
    else:
        analysis = analyze_accompaniment(gt["accompaniment_wav"], enforce_44=True)
        outputs = {}
        rerender_sec = 0.0

    metrics = evaluate_accuracy(
        gt_segments=gt["segments"],
        gt_beat_times=gt["beat_times"],
        pred_measures=analysis.measures,
        pred_beat_times=analysis.beat_times,
    )

    # Kiểm tra bài nhịp 3/4 bị từ chối đúng yêu cầu
    waltz_wav = synthesize_waltz_34_wav(synth_dir / "synthetic_waltz_34.wav")
    waltz_rejected = False
    waltz_message = ""
    try:
        analyze_accompaniment(waltz_wav, enforce_44=True)
    except UnsupportedTimeSignatureError as exc:
        waltz_rejected = True
        waltz_message = str(exc)

    elapsed = round(time.perf_counter() - t0, 2)
    report = {
        "chay_demucs_that": run_demucs,
        "bpm_chuan": gt["bpm"],
        "bpm_do_duoc": analysis.tempo_bpm,
        "sai_lech_bpm": round(abs(analysis.tempo_bpm - gt["bpm"]), 2),
        "tong_chuan": gt["key"],
        "tong_do_duoc": analysis.key,
        "ty_le_hop_am_dung_pct": metrics["chord_accuracy_pct"],
        "sai_lech_phach_trung_binh_ms": metrics["mean_beat_offset_ms"],
        "sai_lech_phach_trung_vi_ms": metrics["median_beat_offset_ms"],
        "hop_am_chuan": GROUND_TRUTH_CHORDS,
        "hop_am_do_duoc": [m.chord for m in analysis.measures],
        "tu_choi_nhip_3_4_dung": waltz_rejected,
        "thong_bao_nhip_3_4": waltz_message,
        "thoi_gian_tao_lai_khi_doi_tong_giay": rerender_sec,
        "tong_thoi_gian_chay_giay": elapsed,
        "guitar_wav": str(outputs.get("guitar_wav", "")),
        "compare_wav": str(outputs.get("compare_wav", "")),
        "chords_txt": str(outputs.get("chords_txt", "")),
    }

    report_path = out_dir / "benchmark_report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


STAGE2_SAMPLE_LINES = [
    (4.3, "Chiều nay mưa rơi trên phố vắng"),
    (7.4, "Tiếng đàn êm dịu vang trong đêm"),
    # Khoảng nhạc dạo > 5.5 giây để kiểm tra đếm ngược 3-2-1 giữa bài
    (16.6, "Gửi theo làn gió lời yêu thương"),
    (19.8, "Hát vang giai điệu giữa bình yên"),
]


def synthesize_vietnamese_test_song_stage2(
    out_dir: Path,
    bpm: float = GROUND_TRUTH_BPM,
) -> dict[str, Any]:
    """Tạo bài nhạc thử 4/4 (10 ô nhịp, ~28.6s) có giọng đọc tiếng Việt thật bằng espeak-ng."""
    import shutil
    import subprocess

    chords = ["C", "G", "Am", "Em", "F", "C", "Dm", "G", "C", "G"]
    base = synthesize_test_song_44(out_dir / "_base", bpm=bpm, chords=chords)
    acc_audio, sr = sf.read(str(base["accompaniment_wav"]), dtype="float32")
    if acc_audio.ndim == 1:
        acc_audio = np.stack([acc_audio, acc_audio], axis=1)

    vocal_track = np.zeros_like(acc_audio)
    espeak = shutil.which("espeak-ng")
    if not espeak:
        raise FileNotFoundError("Cần espeak-ng để tạo giọng tiếng Việt cho bài kiểm thử Giai đoạn 2.")

    for idx, (start_sec, phrase) in enumerate(STAGE2_SAMPLE_LINES):
        line_wav = out_dir / f"_vi_line_{idx}.wav"
        subprocess.run(
            [espeak, "-v", "vi", "-s", "125", "-p", "52", "-w", str(line_wav), phrase],
            check=True,
            capture_output=True,
        )
        raw, sr_v = sf.read(str(line_wav), dtype="float32")
        if raw.ndim > 1:
            raw = np.mean(raw, axis=1)
        if sr_v != sr:
            import librosa

            raw = librosa.resample(raw, orig_sr=sr_v, target_sr=sr).astype(np.float32)
        peak = float(np.max(np.abs(raw))) if raw.size else 1.0
        if peak > 1e-6:
            raw = raw * (0.72 / peak)

        s_idx = int(round(start_sec * sr))
        e_idx = min(len(vocal_track), s_idx + len(raw))
        if e_idx > s_idx:
            seg = raw[: e_idx - s_idx]
            vocal_track[s_idx:e_idx, 0] += seg
            vocal_track[s_idx:e_idx, 1] += seg

    mix = 0.52 * acc_audio + 0.65 * vocal_track
    peak = float(np.max(np.abs(mix)))
    if peak > 0.92:
        mix = mix * (0.92 / peak)

    mix_wav = out_dir / "synthetic_stage2_vi_mix.wav"
    sf.write(str(mix_wav), mix, sr, subtype="PCM_16")
    lyrics_text = "\n".join(phrase for _, phrase in STAGE2_SAMPLE_LINES)
    return {
        "mix_wav": mix_wav,
        "lyrics_text": lyrics_text,
        "bpm": bpm,
        "chords": chords,
    }


def _probe_mp4(mp4_path: Path) -> dict[str, Any]:
    import shutil
    import subprocess

    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return {}
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(mp4_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(proc.stdout)
    res: dict[str, Any] = {"duration_sec": round(float(info.get("format", {}).get("duration", 0.0)), 2)}
    for st in info.get("streams", []):
        if st.get("codec_type") == "video":
            res["video_codec"] = st.get("codec_name")
            res["width"] = st.get("width")
            res["height"] = st.get("height")
            res["fps"] = st.get("r_frame_rate")
        elif st.get("codec_type") == "audio":
            res["audio_codec"] = st.get("codec_name")
            res["audio_sample_rate"] = st.get("sample_rate")
            res["audio_channels"] = st.get("channels")
    return res


def run_stage2_synthetic_benchmark(
    out_dir: Path,
    whisper_model: str = "small",
) -> dict[str, Any]:
    """Chạy kiểm thử đầy đủ Giai đoạn 2: nhạc thử tiếng Việt -> khớp lời + tự ghi lời -> MP4 -> trích khung hình."""
    from karaoke_guitar.lyrics import build_lyrics_from_asr, transcribe_vocals_faster_whisper
    from karaoke_guitar.project import run_stage2_pipeline
    from karaoke_guitar.subtitles import compute_countdown_events
    from karaoke_guitar.video import extract_preview_frames

    t0 = time.perf_counter()
    synth = synthesize_vietnamese_test_song_stage2(out_dir / "_synth_inputs")

    # 1. Chạy trọn luồng Giai đoạn 2 với LỜI NGƯỜI DÙNG NHẬP
    res = run_stage2_pipeline(
        input_audio=synth["mix_wav"],
        lyrics_text=synth["lyrics_text"],
        title="Chiều Mưa Phố Vắng (Bản Thử)",
        author="Nhạc Thử Tự Tạo",
        project_dir=out_dir,
        transpose_semitones=0,
        rights_confirmed=True,
        whisper_model=whisper_model,
        force_separate=True,
    )
    lyr = res["lyrics"]
    analysis = res["analysis"]

    # 2. Kiểm tra luôn chế độ BỎ TRỐNG LỜI (Mục 3 bổ sung) trên cùng file giọng tách
    asr_words, asr_name = transcribe_vocals_faster_whisper(
        vocals_wav=out_dir / "stems" / "vocals.wav",
        model_size=whisper_model,
    )
    auto_lyr = build_lyrics_from_asr(asr_words, asr_model=asr_name)

    # 3. Kiểm tra thông số MP4 thật bằng ffprobe
    mp4_probe = _probe_mp4(res["video_mp4"])

    # 4. Chọn 4 mốc khung hình đại diện để trích PNG tự kiểm tra trực quan:
    #    (a) Màn hình đầu, (b) Đếm ngược 3-2-1 câu 1, (c) Đang đổi màu chữ \kf câu 1, (d) Đếm ngược sau nhạc dạo >5s
    beat_sec = 60.0 / max(50.0, analysis.tempo_bpm)
    cds = compute_countdown_events(lyr.lines, beat_sec=beat_sec)
    t_intro = 1.0
    t_cd1 = cds[1][0] + 0.15 if len(cds) >= 2 else 2.8
    t_line1 = (lyr.lines[0].start + lyr.lines[0].end) * 0.5 if lyr.lines else 5.5
    t_cd2 = cds[5][0] + 0.15 if len(cds) >= 6 else (lyr.lines[2].start - 0.5 if len(lyr.lines) >= 3 else 15.5)

    frames = extract_preview_frames(
        video_mp4=res["video_mp4"],
        timestamps_sec=[t_intro, t_cd1, t_line1, t_cd2],
        out_dir=out_dir / "preview_frames",
    )

    elapsed = round(time.perf_counter() - t0, 2)
    report = {
        "che_do_co_loi_ty_le_khop_pct": lyr.match_rate_pct,
        "che_do_co_loi_so_tu_khop": f"{lyr.matched_words}/{lyr.total_words}",
        "che_do_co_loi_so_tu_noi_suy_can_kiem_tra": lyr.uncertain_words,
        "giu_nguyen_100_loi_nguoi_dung": ("\n".join(ln.text for ln in lyr.lines) == synth["lyrics_text"]),
        "che_do_bo_trong_so_tu_tu_nghe": auto_lyr.total_words,
        "che_do_bo_trong_so_tu_to_vang_chua_chac": auto_lyr.uncertain_words,
        "so_luot_dem_nguoc_321": len(cds) // 3,
        "measured_lufs": res["measured_lufs"],
        "mp4_probe": mp4_probe,
        "video_mp4": str(res["video_mp4"]),
        "preview_frames": [str(p) for p in frames],
        "tong_thoi_gian_chay_giay": elapsed,
    }
    (out_dir / "benchmark_stage2_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return report

