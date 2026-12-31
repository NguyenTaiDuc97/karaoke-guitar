"""Giao diện dòng lệnh (CLI) cho Giai đoạn 1 & Giai đoạn 2."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from karaoke_guitar.config import GM_ACOUSTIC_NYLON, GM_ACOUSTIC_STEEL, detect_compute_device
from karaoke_guitar.project import (
    render_guitar_only,
    render_video_only,
    run_stage1_pipeline,
    run_stage2_pipeline,
)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="karaoke-guitar",
        description="Karaoke Guitar - Tách nhạc, dò hợp âm, đánh lại guitar ballad 4/4 và dựng video karaoke MP4.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # GĐ 1: phân tích & tạo guitar từ file nhạc
    p_run = sub.add_parser("analyze", help="[GĐ 1] Phân tích file nhạc và xuất guitar.wav + compare.wav + hợp âm")
    p_run.add_argument("audio", help="Đường dẫn file nhạc đầu vào (MP3/WAV/M4A)")
    p_run.add_argument("--out", default=None, help="Thư mục lưu bài hát (mặc định: projects/<tên_bài>)")
    p_run.add_argument("--transpose", type=int, default=0, help="Đổi tông từ -6 đến +6 nửa cung (mặc định: 0)")
    p_run.add_argument("--soundfont", default=None, help="Đường dẫn file SoundFont .sf2")
    p_run.add_argument("--guitar-type", choices=["steel", "nylon"], default="steel", help="Loại dây đàn: steel hoặc nylon")
    p_run.add_argument("--cpu", action="store_true", help="Ép chạy bằng CPU")
    p_run.add_argument("--force-separate", action="store_true", help="Tách giọng lại kể cả khi đã có sẵn")
    p_run.add_argument("--confirm-rights", action="store_true", help="Xác nhận: Tôi có quyền sử dụng bài hát này")

    # GĐ 2: chạy trọn luồng ra video karaoke MP4 (ô lời không bắt buộc)
    p_build = sub.add_parser("build", help="[GĐ 2] Khớp lời (hoặc tự ghi lời nếu bỏ trống) và xuất video MP4 1080p")
    p_build.add_argument("audio", help="Đường dẫn file nhạc đầu vào (MP3/WAV/M4A)")
    p_build.add_argument("--lyrics", default=None, help="Đường dẫn file lời bài hát (.txt). Bỏ trống = app tự nghe & ghi lời")
    p_build.add_argument("--title", default="", help="Tên bài hát hiện ở màn hình đầu")
    p_build.add_argument("--author", default="", help="Tên tác giả hiện ở màn hình đầu")
    p_build.add_argument("--background", default=None, help="Đường dẫn ảnh nền tùy chọn (bỏ trống = nền mặc định)")
    p_build.add_argument("--out", default=None, help="Thư mục lưu bài hát")
    p_build.add_argument("--transpose", type=int, default=0, help="Đổi tông từ -6 đến +6 nửa cung")
    p_build.add_argument("--whisper-model", default="small", help="Model faster-whisper: base, small, medium (mặc định: small)")
    p_build.add_argument("--soundfont", default=None, help="Đường dẫn file SoundFont .sf2")
    p_build.add_argument("--guitar-type", choices=["steel", "nylon"], default="steel", help="Loại dây đàn")
    p_build.add_argument("--cpu", action="store_true", help="Ép chạy bằng CPU")
    p_build.add_argument("--force-separate", action="store_true", help="Tách giọng lại từ đầu")
    p_build.add_argument("--confirm-rights", action="store_true", help="Xác nhận: Tôi có quyền sử dụng bài hát này")

    # Dựng lại chỉ guitar
    p_re = sub.add_parser("rerender", help="Tạo lại guitar.wav từ thư mục bài đã phân tích (không tách nhạc lại)")
    p_re.add_argument("project_dir", help="Thư mục bài hát đã có song_data.json")
    p_re.add_argument("--transpose", type=int, default=None, help="Đổi tông từ -6 đến +6 nửa cung")
    p_re.add_argument("--soundfont", default=None, help="Đường dẫn file SoundFont .sf2")
    p_re.add_argument("--guitar-type", choices=["steel", "nylon"], default="steel", help="Loại dây đàn")

    # Dựng lại chỉ phụ đề & video
    p_rev = sub.add_parser("rerender-video", help="Dựng lại karaoke.mp4 sau khi sửa lời hoặc đổi ảnh nền (không tách nhạc/Whisper lại)")
    p_rev.add_argument("project_dir", help="Thư mục bài hát đã có song_data.json và lyrics.json")
    p_rev.add_argument("--title", default=None, help="Đổi tên bài hiển thị")
    p_rev.add_argument("--author", default=None, help="Đổi tên tác giả hiển thị")
    p_rev.add_argument("--background", default=None, help="Đổi ảnh nền mới")

    # Kiểm tra máy
    sub.add_parser("check", help="Kiểm tra máy (GPU/CPU, FFmpeg, FluidSynth, SoundFont)")

    # Tự kiểm thử GĐ 1
    p_test = sub.add_parser("selftest", help="[GĐ 1] Tạo đoạn nhạc thử và đo độ chính xác nhịp & hợp âm")
    p_test.add_argument("--out", default="projects/_selftest_stage1", help="Thư mục xuất kết quả")
    p_test.add_argument("--skip-demucs", action="store_true", help="Bỏ qua bước chạy Demucs")

    # Tự kiểm thử GĐ 2
    p_test2 = sub.add_parser("selftest-stage2", help="[GĐ 2] Tạo nhạc thử có giọng tiếng Việt, khớp lời, dựng MP4 và trích khung hình")
    p_test2.add_argument("--out", default="projects/_selftest_stage2", help="Thư mục xuất kết quả")
    p_test2.add_argument("--whisper-model", default="small", help="Model faster-whisper để kiểm thử")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if args.command == "check":
        from karaoke_guitar.config import find_executable, find_soundfont

        dev = detect_compute_device()
        print("Thiết bị tính toán:", dev.message_vi)
        for tool in ("ffmpeg", "fluidsynth"):
            try:
                print(f"  - {tool}: {find_executable(tool)}")
            except FileNotFoundError as exc:
                print(f"  - {tool}: THIẾU ({exc})")
        try:
            print(f"  - SoundFont: {find_soundfont()}")
        except FileNotFoundError as exc:
            print(f"  - SoundFont: THIẾU ({exc})")
        return 0

    if args.command == "analyze":
        if not args.confirm_rights:
            print("LỖI: Bạn cần thêm cờ --confirm-rights để xác nhận 'Tôi có quyền sử dụng bài hát này'.")
            return 2

        program = GM_ACOUSTIC_NYLON if args.guitar_type == "nylon" else GM_ACOUSTIC_STEEL
        analysis, outputs = run_stage1_pipeline(
            input_audio=args.audio,
            project_dir=args.out,
            transpose_semitones=args.transpose,
            rights_confirmed=True,
            soundfont_path=args.soundfont,
            prefer_cpu=args.cpu,
            force_separate=args.force_separate,
            program=program,
        )
        print("\n=== HOÀN TẤT GIAI ĐOẠN 1 ===")
        print(f"Nhịp: {analysis.time_signature} | Tốc độ: {analysis.tempo_bpm} BPM | Tông gốc: {analysis.key}")
        print(f"Số ô nhịp: {len(analysis.measures)}")
        print(f"- File guitar đệm:      {outputs['guitar_wav']}")
        if "compare_wav" in outputs:
            print(f"- File nghe đối chiếu:  {outputs['compare_wav']} (Trái = guitar, Phải = giọng gốc)")
        print(f"- Danh sách hợp âm:     {outputs['chords_txt']}")
        return 0

    if args.command == "build":
        if not args.confirm_rights:
            print("LỖI: Bạn cần thêm cờ --confirm-rights để xác nhận 'Tôi có quyền sử dụng bài hát này'.")
            return 2

        lyrics_text: str | None = None
        if args.lyrics:
            lyrics_path = Path(args.lyrics).expanduser().resolve()
            if not lyrics_path.is_file():
                print(f"LỖI: Không tìm thấy file lời bài hát tại: {lyrics_path}")
                return 2
            lyrics_text = lyrics_path.read_text(encoding="utf-8")

        program = GM_ACOUSTIC_NYLON if args.guitar_type == "nylon" else GM_ACOUSTIC_STEEL
        res = run_stage2_pipeline(
            input_audio=args.audio,
            lyrics_text=lyrics_text,
            title=args.title,
            author=args.author,
            background_image=args.background,
            project_dir=args.out,
            transpose_semitones=args.transpose,
            rights_confirmed=True,
            soundfont_path=args.soundfont,
            whisper_model=args.whisper_model,
            prefer_cpu=args.cpu,
            force_separate=args.force_separate,
            program=program,
        )
        lyr = res["lyrics"]
        print("\n=== HOÀN TẤT GIAI ĐOẠN 2 (VIDEO KARAOKE GUITAR) ===")
        print(f"- Chế độ lời:          {'Lời người dùng (chuẩn)' if lyr.mode == 'user' else 'Tự nghe từ giọng tách'}")
        print(f"- Tỷ lệ từ khớp được:  {lyr.match_rate_pct}% ({lyr.matched_words}/{lyr.total_words} từ)")
        print(f"- Số từ cần kiểm tra:  {lyr.uncertain_words} từ (đã đánh dấu trong lyrics.json)")
        print(f"- Mức âm lượng chuẩn:  {res['measured_lufs']} LUFS")
        print(f"- Video thành phẩm:    {res['video_mp4']}")
        print(f"- Phụ đề ASS:          {res['subtitles_ass']}")
        return 0

    if args.command == "rerender":
        program = GM_ACOUSTIC_NYLON if args.guitar_type == "nylon" else GM_ACOUSTIC_STEEL
        outputs = render_guitar_only(
            project_dir=args.project_dir,
            transpose_semitones=args.transpose,
            soundfont_path=args.soundfont,
            program=program,
        )
        print("\n=== ĐÃ TẠO LẠI ĐỆM GUITAR (KHÔNG TÁCH NHẠC LẠI) ===")
        print(f"- File guitar đệm:      {outputs['guitar_wav']}")
        if "compare_wav" in outputs:
            print(f"- File nghe đối chiếu:  {outputs['compare_wav']}")
        return 0

    if args.command == "rerender-video":
        out = render_video_only(
            project_dir=args.project_dir,
            title=args.title,
            author=args.author,
            background_image=args.background,
        )
        print("\n=== ĐÃ DỰNG LẠI VIDEO KARAOKE ===")
        print(f"- Video thành phẩm:    {out['video_mp4']} ({out['resolution']}, {out['fps']} fps, {out['measured_lufs']} LUFS)")
        return 0

    if args.command == "selftest":
        from karaoke_guitar.synthetic_test import run_synthetic_benchmark

        report = run_synthetic_benchmark(out_dir=Path(args.out), run_demucs=not args.skip_demucs)
        print("\n=== KẾT QUẢ ĐO ĐỘ CHÍNH XÁC GIAI ĐOẠN 1 ===")
        for key, value in report.items():
            print(f"- {key}: {value}")
        return 0

    if args.command == "selftest-stage2":
        from karaoke_guitar.synthetic_test import run_stage2_synthetic_benchmark

        report = run_stage2_synthetic_benchmark(
            out_dir=Path(args.out),
            whisper_model=args.whisper_model,
        )
        print("\n=== KẾT QUẢ KIỂM THỬ GIAI ĐOẠN 2 ===")
        for key, value in report.items():
            print(f"- {key}: {value}")
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
