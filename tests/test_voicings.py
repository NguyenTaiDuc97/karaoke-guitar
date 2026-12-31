"""Kiểm thử tự động cho thế bấm guitar thật 6 dây và đổi tông -6..+6 nửa cung."""

import pytest

from karaoke_guitar.voicings import (
    NOTE_NAMES_SHARP,
    QUALITY_INTERVALS,
    STANDARD_TUNING,
    get_guitar_voicing,
    parse_chord_symbol,
    transpose_chord,
)


@pytest.mark.parametrize("root", NOTE_NAMES_SHARP)
@pytest.mark.parametrize("quality", ["", "m", "7", "m7", "maj7", "sus2", "sus4"])
def test_all_voicings_are_valid_6_string_guitar_chords(root: str, quality: str) -> None:
    symbol = f"{root}{quality}"
    voicing = get_guitar_voicing(symbol)
    assert voicing is not None
    # Phải đủ 6 dây guitar thật
    assert len(voicing.frets) == 6
    # Tay người thật bấm được: khoảng cách các ngăn bấm <= 4 ngăn
    assert voicing.fret_span() <= 4, f"{symbol} có độ rộng ngăn quá lớn: {voicing.frets}"
    # Ít nhất 4 dây kêu để rải ballad đầy đặn
    active = voicing.active_midi_notes()
    assert len(active) >= 4, f"{symbol} có quá ít dây kêu: {voicing.frets}"

    # Nốt bass phải đúng âm chủ của hợp âm
    parsed = parse_chord_symbol(symbol)
    assert parsed is not None
    root_pc, qual, _ = parsed
    assert voicing.bass_midi() % 12 == root_pc, f"{symbol} sai nốt bass: {voicing.frets}"

    # Mọi nốt trên 6 dây đều phải thuộc các bậc hợp lệ của hợp âm (không có nốt lạc kiểu piano)
    allowed_pcs = {(root_pc + iv) % 12 for iv in QUALITY_INTERVALS[qual]}
    for idx, fret in enumerate(voicing.frets):
        if fret is not None:
            assert 0 <= fret <= 15
            midi_note = STANDARD_TUNING[idx] + fret
            assert midi_note % 12 in allowed_pcs, f"{symbol} dây {6 - idx} nốt lạc: {voicing.frets}"


def test_open_chord_shapes_are_authentic_guitar() -> None:
    # C trưởng chuẩn: x-3-2-0-1-0
    assert get_guitar_voicing("C").frets == (None, 3, 2, 0, 1, 0)
    # G trưởng chuẩn: 3-2-0-0-0-3
    assert get_guitar_voicing("G").frets == (3, 2, 0, 0, 0, 3)
    # Am chuẩn: x-0-2-2-1-0
    assert get_guitar_voicing("Am").frets == (None, 0, 2, 2, 1, 0)
    # Em chuẩn: 0-2-2-0-0-0
    assert get_guitar_voicing("Em").frets == (0, 2, 2, 0, 0, 0)
    # Dm chuẩn: x-x-0-2-3-1
    assert get_guitar_voicing("Dm").frets == (None, None, 0, 2, 3, 1)


def test_transpose_within_range() -> None:
    assert transpose_chord("C", 2) == "D"
    assert transpose_chord("Am", -3) == "F#m"
    assert transpose_chord("G7", 5) == "C7"
    assert transpose_chord("C/G", 2) == "D/A"
    assert transpose_chord("N", 4) == "N"
    assert transpose_chord("F#m7", -6) == "Cm7"
    assert transpose_chord("C", 6) == "F#"


@pytest.mark.parametrize("bad_semi", [-7, 7, 12, -12])
def test_transpose_out_of_range_raises(bad_semi: int) -> None:
    with pytest.raises(ValueError):
        transpose_chord("C", bad_semi)
