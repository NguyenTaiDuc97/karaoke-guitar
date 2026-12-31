"""Giao diện dòng lệnh (CLI) cho Giai đoạn 1: kiểm tra luồng nhạc -> hợp âm -> guitar.wav."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from karaoke_guitar.config import GM_ACOUSTIC_NYLON, GM_ACOUSTIC_STEEL, detect_compute_device
from karaoke_guitar.project import render_guitar_only, run_stage1_pipeline


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="karaoke-guitar",
        description="Karaoke Guitar (Giai đoạn 1) - Tách nhạc, dò hợp âm và đánh lại đệm guitar ballad 4/4.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # Lệnh 1: phân tích & tạo guitar từ file nhạc
    p_run = sub.add_parser("analyze", help="Phân tích file nhạc và xuất guitar.wav + compare.wav + hợp âm")
    p_run.add_argument("audio", help="Đường dẫn file nhạc đầu vào (MP3/WAV/M4A)")
    p_run.add_argument("--out", default=None, help="Thư mục lưu bài hát (mặc định: projects/<tên_bài>)")
    p_run.add_argument("--transpose", type=int, default=0, help="Đổi tông từ -6 đến +6 nửa cung (mặc định: 0)")
    p_run.add_argument("--soundfont", default=None, help="Đường dẫn file SoundFont .sf2 (mặc định tự tìm FluidR3_GM)")
    p_run.add_argument("--guitar-type", choices=["steel", "nylon"], default="steel", help="Loại dây đàn: steel hoặc nylon")
    p_run.add_argument("--cpu", action="store_true", help="Ép chạy bằng CPU")
    p_run.add_argument("--force-separate", action="store_true", help="Tách giọng lại kể cả khi đã có sẵn")
    p_run.add_argument(
        "--confirm-rights",
        action="store_true",
        help="Xác nhận bắt buộc: Tôi có quyền sử dụng bài hát này",
    )

    # Lệnh 2: chỉ tạo lại guitar sau khi sửa hợp âm hoặc đổi tông (KHÔNG tách nhạc lại)
    p_re = sub.add_parser("rerender", help="Tạo lại guitar.wav từ thư mục bài đã phân tích (không tách nhạc lại)")
    p_re.add_argument("project_dir", help="Thư mục bài hát đã có song_data.json")
    p_re.add_argument("--transpose", type=int, default=None, help="Đổi tông từ -6 đến +6 nửa cung")
    p_re.add_argument("--soundfont", default=None, help="Đường dẫn file SoundFont .sf2")
    p_re.add_argument("--guitar-type", choices=["steel", "nylon"], default="steel", help="Loại dây đàn: steel hoặc nylon")

    # Lệnh 3: kiểm tra thiết bị
    sub.add_parser("check", help="Kiểm tra máy (GPU/CPU, FFmpeg, FluidSynth, SoundFont)")

    # Lệnh 4: tự tạo nhạc thử và đo độ chính xác thực tế
    p_test = sub.add_parser("selftest", help="Tạo đoạn nhạc thử biết trước nhịp & hợp âm rồi đo độ chính xác")
    p_test.add_argument("--out", default="projects/_selftest_stage1", help="Thư mục xuất kết quả thử nghiệm")
    p_test.add_argument("--skip-demucs", action="store_true", help="Bỏ qua bước chạy Demucs (chỉ test dò nhịp/hợp âm)")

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
            print(f"- File nghe đối chiếu:  {outputs['compare_wav']} (Trái = guitar, Phải = giọng gốc — chỉ kiểm tra nội bộ)")
        print(f"- Danh sách hợp âm:     {outputs['chords_txt']}")
        print(f"- Dữ liệu chỉnh sửa:    {outputs['song_data']}")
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
        print(f"- Danh sách hợp âm:     {outputs['chords_txt']}")
        return 0

    if args.command == "selftest":
        from karaoke_guitar.synthetic_test import run_synthetic_benchmark

        report = run_synthetic_benchmark(
            out_dir=Path(args.out),
            run_demucs=not args.skip_demucs,
        )
        print("\n=== KẾT QUẢ ĐO ĐỘ CHÍNH XÁC TRÊN NHẠC THỬ TỰ TẠO ===")
        for key, value in report.items():
            print(f"- {key}: {value}")
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
