"""Thư viện thế bấm guitar thật 6 dây (dây chuẩn E-A-D-G-B-E) và đổi tông -6..+6 nửa cung."""

from __future__ import annotations

import re
from dataclasses import dataclass

# 6 dây guitar chuẩn từ dây trầm nhất (dây 6 - E2) đến dây cao nhất (dây 1 - E4)
# Chỉ số: 0=dây 6 (E2=40), 1=dây 5 (A2=45), 2=dây 4 (D3=50),
#         3=dây 3 (G3=55), 4=dây 2 (B3=59), 5=dây 1 (E4=64)
STANDARD_TUNING = (40, 45, 50, 55, 59, 64)

NOTE_NAMES_SHARP = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
NOTE_NAMES_FLAT = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")

NOTE_TO_PC: dict[str, int] = {
    "C": 0, "B#": 0,
    "C#": 1, "Db": 1,
    "D": 2,
    "D#": 3, "Eb": 3,
    "E": 4, "Fb": 4,
    "F": 5, "E#": 5,
    "F#": 6, "Gb": 6,
    "G": 7,
    "G#": 8, "Ab": 8,
    "A": 9,
    "A#": 10, "Bb": 10,
    "B": 11, "Cb": 11,
}

# Khoảng cách nửa cung chuẩn cho từng loại hợp âm (dùng kiểm tra thế bấm)
QUALITY_INTERVALS: dict[str, tuple[int, ...]] = {
    "": (0, 4, 7),
    "m": (0, 3, 7),
    "7": (0, 4, 7, 10),
    "m7": (0, 3, 7, 10),
    "maj7": (0, 4, 7, 11),
    "sus2": (0, 2, 7),
    "sus4": (0, 5, 7),
    "dim": (0, 3, 6),
}

CHORD_RE = re.compile(
    r"^([A-G][#b]?)(maj7|m7|sus2|sus4|dim|m|7)?(?:/([A-G][#b]?))?$"
)


@dataclass(frozen=True)
class GuitarVoicing:
    """Thế bấm guitar thật trên 6 dây."""

    symbol: str
    # 6 phần tử ứng với dây 6..dây 1; None = không đánh (x), 0 = dây buông, >0 = ngăn bấm
    frets: tuple[int | None, int | None, int | None, int | None, int | None, int | None]
    # Chỉ số dây bass chính (0=dây 6, 1=dây 5, 2=dây 4)
    bass_string: int

    def string_midi_notes(self) -> tuple[int | None, ...]:
        """Trả về mã nốt MIDI cho từng dây 6..1 (None nếu dây bị chặn)."""
        return tuple(
            None if fret is None else STANDARD_TUNING[i] + fret
            for i, fret in enumerate(self.frets)
        )

    def active_midi_notes(self) -> list[int]:
        """Danh sách các nốt MIDI đang vang từ trầm đến cao."""
        return [n for n in self.string_midi_notes() if n is not None]

    def bass_midi(self) -> int:
        """Nốt MIDI của dây bass chính."""
        note = self.string_midi_notes()[self.bass_string]
        if note is None:
            raise ValueError(f"Dây bass {self.bass_string} bị tắt trong thế bấm {self.symbol}")
        return note

    def treble_strings(self) -> tuple[int, int, int]:
        """Ba dây rải giai điệu (mặc định dây 3, dây 2, dây 1; chỉ số 3, 4, 5)."""
        notes = self.string_midi_notes()
        if notes[3] is not None and notes[4] is not None and notes[5] is not None:
            return (3, 4, 5)
        active = [i for i, n in enumerate(notes) if n is not None and i != self.bass_string]
        while len(active) < 3:
            active.append(active[-1])
        return (active[-3], active[-2], active[-1])

    def fret_span(self) -> int:
        """Độ rộng ngăn tay bấm (bỏ qua dây buông 0 và dây tắt None)."""
        pressed = [f for f in self.frets if f is not None and f > 0]
        if not pressed:
            return 0
        return max(pressed) - min(pressed)


# Thế bấm chuẩn mở (open chords) — ưu tiên âm sắc tự nhiên nhất của guitar mộc
_OPEN_VOICINGS: dict[tuple[int, str], tuple[tuple[int | None, ...], int]] = {
    # Trưởng (Major)
    (0, ""): ((None, 3, 2, 0, 1, 0), 1),        # C:  x-3-2-0-1-0
    (2, ""): ((None, None, 0, 2, 3, 2), 2),     # D:  x-x-0-2-3-2
    (4, ""): ((0, 2, 2, 1, 0, 0), 0),           # E:  0-2-2-1-0-0
    (5, ""): ((1, 3, 3, 2, 1, 1), 0),           # F:  1-3-3-2-1-1 (chặn ngăn 1)
    (7, ""): ((3, 2, 0, 0, 0, 3), 0),           # G:  3-2-0-0-0-3
    (9, ""): ((None, 0, 2, 2, 2, 0), 1),        # A:  x-0-2-2-2-0
    (11, ""): ((None, 2, 4, 4, 4, 2), 1),       # B:  x-2-4-4-4-2 (chặn ngăn 2)
    # Thứ (Minor)
    (9, "m"): ((None, 0, 2, 2, 1, 0), 1),       # Am: x-0-2-2-1-0
    (2, "m"): ((None, None, 0, 2, 3, 1), 2),    # Dm: x-x-0-2-3-1
    (4, "m"): ((0, 2, 2, 0, 0, 0), 0),          # Em: 0-2-2-0-0-0
    (11, "m"): ((None, 2, 4, 4, 3, 2), 1),      # Bm: x-2-4-4-3-2
    # Bảy (Dominant 7)
    (0, "7"): ((None, 3, 2, 3, 1, 0), 1),       # C7
    (2, "7"): ((None, None, 0, 2, 1, 2), 2),    # D7
    (4, "7"): ((0, 2, 0, 1, 0, 0), 0),          # E7
    (7, "7"): ((3, 2, 0, 0, 0, 1), 0),          # G7
    (9, "7"): ((None, 0, 2, 0, 2, 0), 1),       # A7
    (11, "7"): ((None, 2, 1, 2, 0, 2), 1),      # B7
    # Thứ 7 (Minor 7)
    (9, "m7"): ((None, 0, 2, 0, 1, 0), 1),      # Am7
    (2, "m7"): ((None, None, 0, 2, 1, 1), 2),   # Dm7
    (4, "m7"): ((0, 2, 0, 0, 0, 0), 0),         # Em7
    # Trưởng 7 (Major 7)
    (0, "maj7"): ((None, 3, 2, 0, 0, 0), 1),    # Cmaj7
    (2, "maj7"): ((None, None, 0, 2, 2, 2), 2), # Dmaj7
    (5, "maj7"): ((None, None, 3, 2, 1, 0), 2), # Fmaj7
    (7, "maj7"): ((3, 2, 0, 0, 0, 2), 0),       # Gmaj7
    (9, "maj7"): ((None, 0, 2, 1, 2, 0), 1),    # Amaj7
    # Sus2 / Sus4
    (2, "sus2"): ((None, None, 0, 2, 3, 0), 2), # Dsus2
    (9, "sus2"): ((None, 0, 2, 2, 0, 0), 1),    # Asus2
    (2, "sus4"): ((None, None, 0, 2, 3, 3), 2), # Dsus4
    (4, "sus4"): ((0, 2, 2, 2, 0, 0), 0),       # Esus4
    (9, "sus4"): ((None, 0, 2, 2, 3, 0), 1),    # Asus4
}

# Khuôn thế chặn (barre) theo dáng dây 6 (gốc E = pc 4) và dây 5 (gốc A = pc 9)
_E_SHAPE_BARRE: dict[str, tuple[int | None, ...]] = {
    "": (0, 2, 2, 1, 0, 0),
    "m": (0, 2, 2, 0, 0, 0),
    "7": (0, 2, 0, 1, 0, 0),
    "m7": (0, 2, 0, 0, 0, 0),
    "maj7": (0, None, 1, 1, 0, None),
    "sus4": (0, 2, 2, 2, 0, 0),
}

_A_SHAPE_BARRE: dict[str, tuple[int | None, ...]] = {
    "": (None, 0, 2, 2, 2, 0),
    "m": (None, 0, 2, 2, 1, 0),
    "7": (None, 0, 2, 0, 2, 0),
    "m7": (None, 0, 2, 0, 1, 0),
    "maj7": (None, 0, 2, 1, 2, 0),
    "sus2": (None, 0, 2, 2, 0, 0),
    "sus4": (None, 0, 2, 2, 3, 0),
    "dim": (None, 0, 1, 2, 1, None),
}


def parse_chord_symbol(symbol: str) -> tuple[int, str, int | None] | None:
    """Phân tích tên hợp âm (vd 'Am', 'F#m7', 'C/G') -> (root_pc, quality, bass_pc).

    Trả về None nếu là 'N' (nghỉ / không hợp âm).
    """
    cleaned = symbol.strip()
    if not cleaned or cleaned.upper() in {"N", "NC", "NONE", "-"}:
        return None
    # Chuẩn hóa ký hiệu phổ biến
    cleaned = cleaned.replace(":maj", "").replace(":min", "m").replace("min", "m").replace("maj", "")
    match = CHORD_RE.match(cleaned)
    if not match:
        raise ValueError(f"Không nhận diện được ký hiệu hợp âm: '{symbol}'")
    root_name, quality, bass_name = match.groups()
    root_pc = NOTE_TO_PC[root_name]
    quality = quality or ""
    bass_pc = NOTE_TO_PC[bass_name] if bass_name else None
    return root_pc, quality, bass_pc


def format_chord_symbol(
    root_pc: int,
    quality: str,
    bass_pc: int | None = None,
    prefer_flat: bool = False,
) -> str:
    """Tạo tên hợp âm chuẩn từ mã cao độ (0..11) và loại hợp âm."""
    names = NOTE_NAMES_FLAT if prefer_flat else NOTE_NAMES_SHARP
    text = f"{names[root_pc % 12]}{quality}"
    if bass_pc is not None and (bass_pc % 12) != (root_pc % 12):
        text += f"/{names[bass_pc % 12]}"
    return text


def transpose_chord(symbol: str, semitones: int, prefer_flat: bool = False) -> str:
    """Đổi tông hợp âm trong khoảng -6 đến +6 nửa cung."""
    if not isinstance(semitones, int) or semitones < -6 or semitones > 6:
        raise ValueError("Mức đổi tông phải là số nguyên từ -6 đến +6 nửa cung.")
    parsed = parse_chord_symbol(symbol)
    if parsed is None:
        return "N"
    root_pc, quality, bass_pc = parsed
    new_root = (root_pc + semitones) % 12
    new_bass = (bass_pc + semitones) % 12 if bass_pc is not None else None
    return format_chord_symbol(new_root, quality, new_bass, prefer_flat=prefer_flat)


def get_guitar_voicing(symbol: str) -> GuitarVoicing | None:
    """Trả về thế bấm guitar thật 6 dây cho ký hiệu hợp âm (None nếu là 'N')."""
    parsed = parse_chord_symbol(symbol)
    if parsed is None:
        return None
    root_pc, quality, _bass_pc = parsed

    # 1. Ưu tiên thế bấm mở tự nhiên
    if (root_pc, quality) in _OPEN_VOICINGS:
        frets, bass_str = _OPEN_VOICINGS[(root_pc, quality)]
        return GuitarVoicing(symbol=symbol, frets=frets, bass_string=bass_str)

    # 2. Tính khoảng cách ngăn chặn cho dáng E (dây 6) và dáng A (dây 5)
    e_fret = (root_pc - 4) % 12
    a_fret = (root_pc - 9) % 12

    candidates: list[tuple[int, tuple[int | None, ...], int]] = []
    if quality in _E_SHAPE_BARRE and 1 <= e_fret <= 7:
        shape = _E_SHAPE_BARRE[quality]
        frets = tuple(None if f is None else f + e_fret for f in shape)
        candidates.append((e_fret, frets, 0))

    if quality in _A_SHAPE_BARRE and 1 <= a_fret <= 8:
        shape = _A_SHAPE_BARRE[quality]
        frets = tuple(None if f is None else f + a_fret for f in shape)
        candidates.append((a_fret, frets, 1))

    # Nếu không có trong tầm ngăn 1..8 (ví dụ hợp âm đặc biệt), dùng dáng A hoặc E bất kỳ ngăn 0..11
    if not candidates:
        if quality in _A_SHAPE_BARRE:
            shape = _A_SHAPE_BARRE[quality]
            frets = tuple(None if f is None else f + a_fret for f in shape)
            candidates.append((a_fret, frets, 1))
        elif quality in _E_SHAPE_BARRE:
            shape = _E_SHAPE_BARRE[quality]
            frets = tuple(None if f is None else f + e_fret for f in shape)
            candidates.append((e_fret, frets, 0))
        else:
            # Dự phòng an toàn về trưởng/thứ nếu có biến thể lạ
            fallback_q = "m" if quality.startswith("m") else ""
            return get_guitar_voicing(format_chord_symbol(root_pc, fallback_q))

    # Chọn thế chặn thấp hơn (ngăn nhỏ hơn) để âm guitar mộc ấm và dễ nghe hơn
    candidates.sort(key=lambda item: item[0])
    _, best_frets, best_bass = candidates[0]
    return GuitarVoicing(symbol=symbol, frets=best_frets, bass_string=best_bass)
