"""Sinh file MIDI đệm guitar điệu Ballad 4/4 rải dây bám nhịp thật của bài."""

from __future__ import annotations

import random
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import mido

from karaoke_guitar.config import GM_ACOUSTIC_STEEL
from karaoke_guitar.voicings import GuitarVoicing, get_guitar_voicing, transpose_chord

# Dùng 120 BPM (500_000 us/beat) và 960 ticks/beat -> 1920 ticks/giây (~0.52ms/tick)
# Nhờ đó mọi nốt MIDI bám chính xác từng mili-giây theo lưới phách thật của bài hát.
MIDI_TEMPO_US = 500_000
TICKS_PER_BEAT = 960
TICKS_PER_SECOND = TICKS_PER_BEAT * (1_000_000 / MIDI_TEMPO_US)  # 1920.0


@dataclass
class MeasureChord:
    """Thông tin hợp âm của một ô nhịp 4/4 (có thể 1 hợp âm cả ô hoặc đổi ở phách 3)."""

    bar_index: int
    beat_times: list[float]  # 5 mốc thời gian: phách 1, 2, 3, 4 và phách 1 ô sau
    chord: str  # Hợp âm nửa đầu (hoặc cả ô nhịp)
    chord_second_half: str | None = None  # Hợp âm từ phách 3 (nếu đổi giữa ô)

    @property
    def start_sec(self) -> float:
        return self.beat_times[0]

    @property
    def end_sec(self) -> float:
        return self.beat_times[-1]


@dataclass
class _NoteEvent:
    start_sec: float
    end_sec: float
    note: int
    velocity: int
    string_idx: int


def _interpolate_slot_time(beat_times: Sequence[float], slot_8th: int) -> float:
    """Tính thời điểm của nốt móc đơn thứ slot_8th (0..7) dựa trên 5 mốc phách thật."""
    beat_idx = slot_8th // 2
    is_offbeat = (slot_8th % 2) == 1
    t0 = beat_times[beat_idx]
    t1 = beat_times[beat_idx + 1]
    if not is_offbeat:
        return t0
    return 0.5 * (t0 + t1)


def _clamp(val: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, val))


def _pick_alternate_bass(voicing: GuitarVoicing) -> int:
    """Chọn dây trầm phụ cho phách 3 nếu muốn tạo cảm giác tự nhiên."""
    notes = voicing.string_midi_notes()
    bass_idx = voicing.bass_string
    for candidate in (bass_idx + 1, bass_idx - 1):
        if 0 <= candidate <= 3 and notes[candidate] is not None:
            return candidate
    return bass_idx


def generate_ballad_44_notes(
    measures: Sequence[MeasureChord],
    transpose_semitones: int = 0,
    seed: int = 42,
    humanize: bool = True,
) -> list[_NoteEvent]:
    """Sinh danh sách sự kiện nốt guitar rải dây ballad 4/4 bám theo lưới phách thật."""
    if transpose_semitones < -6 or transpose_semitones > 6:
        raise ValueError("Mức đổi tông phải nằm trong khoảng -6 đến +6 nửa cung.")

    rng = random.Random(seed)
    raw_events: list[_NoteEvent] = []

    for bar in measures:
        if len(bar.beat_times) < 5:
            raise ValueError(
                f"Ô nhịp {bar.bar_index} phải có đủ 5 mốc phách (4 phách + mốc kết thúc)."
            )

        chord_1 = transpose_chord(bar.chord, transpose_semitones)
        chord_2 = (
            transpose_chord(bar.chord_second_half, transpose_semitones)
            if bar.chord_second_half and bar.chord_second_half != bar.chord
            else None
        )

        # Kiểm tra nếu 1 hợp âm cả ô nhịp hay 2 hợp âm (đổi ở phách 3)
        segments: list[tuple[str, int, int]]
        if chord_2 is None:
            segments = [(chord_1, 0, 8)]
        else:
            segments = [(chord_1, 0, 4), (chord_2, 4, 8)]

        for chord_sym, start_slot, end_slot in segments:
            voicing = get_guitar_voicing(chord_sym)
            if voicing is None:
                continue  # 'N' = nghỉ

            notes_by_string = voicing.string_midi_notes()
            bass_idx = voicing.bass_string
            s3, s2, s1 = voicing.treble_strings()
            seg_end_sec = _interpolate_slot_time(bar.beat_times, end_slot) if end_slot < 8 else bar.beat_times[4]

            # Kiểu rải dây Ballad 4/4 chuẩn guitar mộc:
            # Cả ô (8 móc đơn):  Bass(+s1 nhẹ) - 3 - 2 - 3 - 1 - 3 - 2 - 3
            # Nửa ô (4 móc đơn): Bass - 3 - 2 - 1
            if end_slot - start_slot == 8:
                pattern: list[tuple[int, list[int], int]] = [
                    (0, [bass_idx], 86),
                    (1, [s3], 60),
                    (2, [s2], 68),
                    (3, [s3], 58),
                    (4, [s1], 76),
                    (5, [s3], 59),
                    (6, [s2], 67),
                    (7, [s3], 57),
                ]
                # Ở đầu câu nhạc (ô chẵn), thêm nhẹ dây 1 cùng bass tạo độ ngân ấm
                if bar.bar_index % 4 == 0 and s1 != bass_idx:
                    pattern[0] = (0, [bass_idx, s1], 84)
            else:
                pattern = [
                    (start_slot + 0, [bass_idx], 85),
                    (start_slot + 1, [s3], 61),
                    (start_slot + 2, [s2], 69),
                    (start_slot + 3, [s1], 74),
                ]

            for slot, string_indices, base_vel in pattern:
                base_t = _interpolate_slot_time(bar.beat_times, slot)
                for order_i, s_idx in enumerate(string_indices):
                    midi_note = notes_by_string[s_idx]
                    if midi_note is None:
                        continue
                    if humanize:
                        # Biến đổi nhẹ thời điểm (±8ms) + độ trễ rải nhẹ giữa 2 ngón (14ms)
                        jitter_t = rng.uniform(-0.008, 0.008) + order_i * rng.uniform(0.012, 0.018)
                        vel = _clamp(base_vel + rng.randint(-6, 6) - order_i * 8, 38, 112)
                    else:
                        jitter_t = order_i * 0.014
                        vel = base_vel

                    start_t = max(0.0, base_t + jitter_t)
                    # Cho dây ngân tự nhiên đến hết hợp âm (trừ khoảng nhả tay 20ms)
                    end_t = max(start_t + 0.08, seg_end_sec - 0.020)
                    raw_events.append(
                        _NoteEvent(
                            start_sec=start_t,
                            end_sec=end_t,
                            note=midi_note,
                            velocity=vel,
                            string_idx=s_idx,
                        )
                    )

    # Tránh trùng tiếng trên cùng 1 dây (dây đàn thật khi gảy lại sẽ ngắt tiếng cũ của chính dây đó)
    raw_events.sort(key=lambda e: (e.start_sec, e.string_idx))
    last_on_string: dict[int, _NoteEvent] = {}
    for ev in raw_events:
        prev = last_on_string.get(ev.string_idx)
        if prev is not None and prev.end_sec > ev.start_sec - 0.012:
            prev.end_sec = max(prev.start_sec + 0.05, ev.start_sec - 0.012)
        last_on_string[ev.string_idx] = ev

    # Cũng tránh trùng cùng mã nốt MIDI đang vang (FluidSynth sẽ ngắt sớm nếu note_off chồng nhau)
    last_on_pitch: dict[int, _NoteEvent] = {}
    for ev in raw_events:
        prev = last_on_pitch.get(ev.note)
        if prev is not None and prev.end_sec > ev.start_sec - 0.010:
            prev.end_sec = max(prev.start_sec + 0.05, ev.start_sec - 0.010)
        last_on_pitch[ev.note] = ev

    return raw_events


def build_guitar_midi(
    measures: Sequence[MeasureChord],
    output_midi_path: str | Path,
    transpose_semitones: int = 0,
    program: int = GM_ACOUSTIC_STEEL,
    seed: int = 42,
    humanize: bool = True,
) -> Path:
    """Tạo file MIDI đệm guitar ballad 4/4 từ danh sách ô nhịp hợp âm."""
    events = generate_ballad_44_notes(
        measures=measures,
        transpose_semitones=transpose_semitones,
        seed=seed,
        humanize=humanize,
    )

    mid = mido.MidiFile(type=1, ticks_per_beat=TICKS_PER_BEAT)
    track = mido.MidiTrack()
    mid.tracks.append(track)

    track.append(mido.MetaMessage("set_tempo", tempo=MIDI_TEMPO_US, time=0))
    track.append(mido.MetaMessage("time_signature", numerator=4, denominator=4, time=0))
    track.append(mido.MetaMessage("track_name", name="Acoustic Guitar Ballad", time=0))
    # Chọn tiếng guitar mộc (Program 25 = Steel, 24 = Nylon), âm lượng và độ vang nhẹ
    track.append(mido.Message("program_change", channel=0, program=program, time=0))
    track.append(mido.Message("control_change", channel=0, control=7, value=112, time=0))
    track.append(mido.Message("control_change", channel=0, control=91, value=38, time=0))

    # Gộp tất cả note_on / note_off theo mốc tick tuyệt đối
    timeline: list[tuple[int, int, mido.Message]] = []
    for ev in events:
        on_tick = max(0, int(round(ev.start_sec * TICKS_PER_SECOND)))
        off_tick = max(on_tick + 20, int(round(ev.end_sec * TICKS_PER_SECOND)))
        # Ưu tiên note_off (priority 0) trước note_on (priority 1) nếu trùng tick
        timeline.append(
            (on_tick, 1, mido.Message("note_on", channel=0, note=ev.note, velocity=ev.velocity, time=0))
        )
        timeline.append(
            (off_tick, 0, mido.Message("note_off", channel=0, note=ev.note, velocity=0, time=0))
        )

    timeline.sort(key=lambda item: (item[0], item[1]))

    current_tick = 0
    for abs_tick, _prio, msg in timeline:
        delta = max(0, abs_tick - current_tick)
        msg.time = delta
        track.append(msg)
        current_tick = abs_tick

    track.append(mido.MetaMessage("end_of_track", time=TICKS_PER_BEAT))

    out_path = Path(output_midi_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    mid.save(str(out_path))
    return out_path
