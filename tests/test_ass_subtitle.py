"""Kiểm thử tự động cho bộ tạo phụ đề ASS (thẻ \\kf, 2 dòng luân phiên, đếm ngược 3-2-1, màn hình đầu)."""

from pathlib import Path

from karaoke_guitar.lyrics import LyricLine, TimedWord
from karaoke_guitar.subtitles import build_ass_subtitles, compute_countdown_events


def _sample_lines() -> list[LyricLine]:
    return [
        LyricLine(
            line_index=0,
            start=4.5,
            end=6.8,
            words=[
                TimedWord("Chiều", 4.5, 5.0, 0.95),
                TimedWord("nay", 5.0, 5.5, 0.95),
                TimedWord("mưa", 5.5, 6.1, 0.95),
                TimedWord("rơi", 6.1, 6.8, 0.95),
            ],
        ),
        # Khoảng nghỉ ngắn 1.2s (<= 5s) -> KHÔNG đếm ngược
        LyricLine(
            line_index=1,
            start=8.0,
            end=10.2,
            words=[
                TimedWord("Tiếng", 8.0, 8.6, 0.95),
                TimedWord("đàn", 8.6, 9.3, 0.95),
                TimedWord("êm", 9.3, 10.2, 0.95),
            ],
        ),
        # Đoạn nhạc dạo dài 6.8s (> 5s) -> PHẢI có đếm ngược 3-2-1
        LyricLine(
            line_index=2,
            start=17.0,
            end=19.5,
            words=[
                TimedWord("Gửi", 17.0, 17.6, 0.95),
                TimedWord("lời", 17.6, 18.4, 0.95),
                TimedWord("yêu", 18.4, 19.5, 0.95),
            ],
        ),
    ]


def test_countdown_appears_before_first_line_and_after_5s_interlude_only() -> None:
    lines = _sample_lines()
    cds = compute_countdown_events(lines, beat_sec=0.72)
    # 2 đợt đếm ngược: trước câu 1 (3,2,1) và sau đoạn nhạc dạo 6.8s trước câu 3 (3,2,1)
    assert len(cds) == 6
    assert [d for _, _, d in cds] == ["3", "2", "1", "3", "2", "1"]
    # Đợt 1 kết thúc ngay trước câu 1 (4.5s)
    assert cds[2][1] <= 4.55
    # Đợt 2 kết thúc ngay trước câu 3 (17.0s)
    assert cds[5][0] > 14.0
    assert cds[5][1] <= 17.05


def test_ass_file_contains_kf_tags_intro_two_lines_and_vietnamese(tmp_path: Path) -> None:
    lines = _sample_lines()
    out_ass = build_ass_subtitles(
        lines=lines,
        output_ass_path=tmp_path / "subtitles.ass",
        title="Khúc Thu Mưa",
        author="Nhạc Sĩ Thử Nghiệm",
        key="Am",
        transpose_semitones=2,
        tempo_bpm=84.0,
        duration_sec=25.0,
    )
    content = out_ass.read_text(encoding="utf-8-sig")

    # Kiểm tra độ phân giải 1920x1080 và phông Be Vietnam Pro
    assert "PlayResX: 1920" in content
    assert "PlayResY: 1080" in content
    assert "Be Vietnam Pro" in content

    # Kiểm tra màn hình đầu có tên bài, tác giả, tông đã đổi (+2 từ Am -> Bm)
    assert "IntroTitle" in content
    assert "Khúc Thu Mưa" in content
    assert "Nhạc Sĩ Thử Nghiệm" in content
    assert "Tông: Bm" in content

    # Kiểm tra thẻ \kf cho từng từ tiếng Việt đủ dấu
    assert r"{\kf50}Chiều" in content
    assert r"{\kf60}mưa" in content
    assert r"{\kf70}rơi" in content

    # Kiểm tra 2 dòng luân phiên LineTop và LineBottom
    assert ",LineTop," in content
    assert ",LineBottom," in content

    # Kiểm tra đếm ngược Countdown và nhãn Nhạc dạo
    assert content.count(",Countdown,") == 6
    assert "Nhạc dạo" in content


def test_long_line_scales_font_down_to_prevent_overflow(tmp_path: Path) -> None:
    long_words = [
        TimedWord(w, 5.0 + i * 0.25, 5.25 + i * 0.25, 0.95)
        for i, w in enumerate(
            "Đây là một câu hát tiếng Việt cực kỳ dài để kiểm tra tự động thu nhỏ cỡ chữ chống tràn".split()
        )
    ]
    long_line = LyricLine(line_index=0, start=5.0, end=long_words[-1].end, words=long_words)
    out_ass = build_ass_subtitles([long_line], tmp_path / "long.ass", title="Bài Thử", duration_sec=15.0)
    content = out_ass.read_text(encoding="utf-8-sig")
    # Phải có thẻ \fs nhỏ hơn cỡ mặc định 74 để không tràn lề 1920px
    assert r"{\fs" in content
