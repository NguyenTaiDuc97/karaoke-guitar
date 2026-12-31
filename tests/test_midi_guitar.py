"""Kiểm thử tự động cho bộ tạo MIDI đệm guitar Ballad 4/4 bám nhịp thật và đổi tông."""

from pathlib import Path

import mido

from karaoke_guitar.midi_guitar import MeasureChord, build_guitar_midi, generate_ballad_44_notes
from karaoke_guitar.voicings import get_guitar_voicing


def _sample_rubato_measures() -> list[MeasureChord]:
    # Nhịp thay đổi nhẹ (rubato): ô 1 chậm (0.75s/phách), ô 2 nhanh hơn (0.65s/phách)
    return [
        MeasureChord(bar_index=0, beat_times=[0.0, 0.75, 1.50, 2.25, 3.00], chord="C"),
        MeasureChord(bar_index=1, beat_times=[3.00, 3.65, 4.30, 4.95, 5.60], chord="G", chord_second_half="Am"),
    ]


def test_ballad_follows_real_rubato_beats_without_drift() -> None:
    measures = _sample_rubato_measures()
    events = generate_ballad_44_notes(measures, transpose_semitones=0, humanize=False)
    assert len(events) > 0

    # Nốt bass đầu ô 2 phải rơi đúng mốc 3.00s (không bị trôi do ô 1 dài 3.00s còn ô 2 dài 2.60s)
    bar2_events = [e for e in events if abs(e.start_sec - 3.00) < 0.02]
    assert len(bar2_events) >= 1
    assert bar2_events[0].note == get_guitar_voicing("G").bass_midi()

    # Hợp âm đổi sang Am ở phách 3 ô 2 (4.30s) -> phải có nốt bass của Am đúng 4.30s
    am_events = [e for e in events if abs(e.start_sec - 4.30) < 0.02]
    assert len(am_events) >= 1
    assert am_events[0].note == get_guitar_voicing("Am").bass_midi()


def test_humanization_varies_velocity_and_timing() -> None:
    measures = _sample_rubato_measures()
    ev_robot = generate_ballad_44_notes(measures, humanize=False)
    ev_human = generate_ballad_44_notes(measures, humanize=True, seed=123)
    assert len(ev_robot) == len(ev_human)

    # Có ít nhất một số nốt thay đổi nhẹ thời điểm (< 25ms) và lực bấm
    time_diffs = [abs(a.start_sec - b.start_sec) for a, b in zip(ev_robot, ev_human)]
    vel_diffs = [abs(a.velocity - b.velocity) for a, b in zip(ev_robot, ev_human)]
    assert any(d > 0.001 for d in time_diffs)
    assert max(time_diffs) < 0.025
    assert any(v > 0 for v in vel_diffs)


def test_transpose_regenerates_midi_with_guitar_voicings(tmp_path: Path) -> None:
    measures = [MeasureChord(bar_index=0, beat_times=[0.0, 0.7, 1.4, 2.1, 2.8], chord="C")]
    mid_c = build_guitar_midi(measures, tmp_path / "c.mid", transpose_semitones=0, humanize=False)
    mid_d = build_guitar_midi(measures, tmp_path / "d.mid", transpose_semitones=2, humanize=False)

    notes_c = {m.note for m in mido.MidiFile(str(mid_c)).tracks[0] if m.type == "note_on" and m.velocity > 0}
    notes_d = {m.note for m in mido.MidiFile(str(mid_d)).tracks[0] if m.type == "note_on" and m.velocity > 0}

    assert notes_c.issubset(set(get_guitar_voicing("C").active_midi_notes()))
    assert notes_d.issubset(set(get_guitar_voicing("D").active_midi_notes()))
    # Thế bấm D trưởng thật (x-x-0-2-3-2) khác hoàn toàn việc kéo cao độ cứng +2 từ C
    assert notes_c != notes_d
