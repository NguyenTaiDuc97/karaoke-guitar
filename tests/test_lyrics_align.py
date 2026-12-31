"""Kiểm thử tự động cho so khớp lời người dùng, nội suy từ chưa khớp, Unicode NFC và chế độ bỏ trống tự ghi lời."""

import unicodedata

from karaoke_guitar.lyrics import (
    AsrWord,
    align_user_lyrics_to_asr,
    build_lyrics_from_asr,
    normalize_nfc,
)


def test_user_lyrics_text_and_diacritics_are_never_modified_and_nfc() -> None:
    # Cố tình đưa chuỗi NFD (dấu tách rời) để kiểm tra chuẩn hóa sang NFC
    raw_nfd = unicodedata.normalize("NFD", "Chiều nay mưa rơi\nTiếng đàn êm dịu")
    asr = [
        # Whisper nghe nhầm dấu ("chiêu", "mua", "tiêng", "dan") và thiếu từ "rơi"
        AsrWord("chiêu", 4.0, 4.4, 0.92),
        AsrWord("nay", 4.45, 4.8, 0.95),
        AsrWord("mua", 4.85, 5.2, 0.88),
        AsrWord("tiêng", 7.0, 7.4, 0.90),
        AsrWord("dan", 7.45, 7.8, 0.85),
        AsrWord("êm", 7.85, 8.2, 0.91),
        AsrWord("dịu", 8.25, 8.7, 0.93),
    ]

    res = align_user_lyrics_to_asr(raw_nfd, asr, audio_duration=15.0)
    assert res.mode == "user"
    assert len(res.lines) == 2

    # Lời hiển thị phải 100% là lời chuẩn của người dùng, dạng NFC
    assert res.lines[0].text == normalize_nfc("Chiều nay mưa rơi")
    assert res.lines[1].text == normalize_nfc("Tiếng đàn êm dịu")
    for ln in res.lines:
        for w in ln.words:
            assert unicodedata.is_normalized("NFC", w.text)

    # 7/8 từ khớp (khớp cả các từ lệch dấu nhờ so khớp tương đồng tiếng Việt), 1 từ "rơi" được nội suy & đánh dấu
    assert res.total_words == 8
    assert res.matched_words == 7
    assert res.match_rate_pct == 87.5

    roi_word = res.lines[0].words[3]
    assert roi_word.text == "rơi"
    assert roi_word.interpolated is True
    assert roi_word.needs_review is True
    # Thời điểm từ nội suy phải nằm gọn sau "mưa" và trước dòng 2 (không kéo dài phá khoảng lặng)
    assert roi_word.start >= 5.2
    assert roi_word.end < 6.8


def test_interpolated_word_preserves_long_interlude_gap() -> None:
    user_lyrics = "Câu đầu kết thúc\nCâu sau nhạc dạo"
    asr = [
        AsrWord("Câu", 2.0, 2.3, 0.95),
        AsrWord("đầu", 2.35, 2.6, 0.95),
        AsrWord("kết", 2.65, 2.9, 0.95),
        # Thiếu "thúc" trước đoạn nhạc dạo dài 8 giây!
        AsrWord("Câu", 11.0, 11.3, 0.95),
        AsrWord("sau", 11.35, 11.6, 0.95),
        AsrWord("nhạc", 11.65, 11.9, 0.95),
        AsrWord("dạo", 11.95, 12.3, 0.95),
    ]
    res = align_user_lyrics_to_asr(user_lyrics, asr, audio_duration=20.0)
    # Khoảng lặng giữa câu 1 và câu 2 vẫn phải > 5 giây để đếm ngược 3-2-1 kích hoạt!
    gap = res.lines[1].start - res.lines[0].end
    assert gap > 5.0, f"Từ nội suy đã kéo giãn làm mất đoạn nhạc dạo (gap={gap:.2f}s)"


def test_blank_lyrics_auto_asr_flags_uncertain_words_for_yellow_highlight() -> None:
    asr = [
        AsrWord("Chiều", 3.0, 3.4, 0.94),
        AsrWord("nay", 3.45, 3.8, 0.52),   # Không chắc -> phải tô vàng (needs_review=True)
        AsrWord("mưa", 3.85, 4.2, 0.88),
        AsrWord("rơi", 4.25, 4.6, 0.41),   # Không chắc -> phải tô vàng
        # Ngắt câu > 0.75s -> tự xuống dòng 2
        AsrWord("Tiếng", 6.0, 6.4, 0.91),
        AsrWord("đàn", 6.45, 6.8, 0.89),
    ]
    res = build_lyrics_from_asr(asr, review_confidence=0.72)
    assert res.mode == "auto_asr"
    assert len(res.lines) == 2
    assert res.uncertain_words == 2
    assert res.lines[0].has_uncertain_words is True
    assert res.lines[1].has_uncertain_words is False
    flagged = [w.text for ln in res.lines for w in ln.words if w.needs_review]
    assert flagged == ["nay", "rơi"]
