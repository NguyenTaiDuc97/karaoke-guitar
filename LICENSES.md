# Giấy phép sử dụng (Kiểm tra quyền dùng thương mại)

Tất cả thư viện, mô hình AI, bộ tiếng (SoundFont) và phông chữ dùng trong **Karaoke Guitar** đều đã được kiểm tra để đảm bảo **được phép sử dụng thương mại** (bao gồm xuất video đăng tải/kinh doanh), loại bỏ hoàn toàn các thành phần chỉ cho phép phi thương mại (`NC` / `Non-Commercial`).

## 1. Mô hình AI, bộ tiếng và phông chữ

| Hạng mục | Tên chọn dùng | Giấy phép | Cho phép thương mại? | Ghi chú & nguồn |
|---|---|---|---|---|
| Tách giọng hát | **Demucs (`htdemucs`)** — Meta AI Research | MIT | **Có** | Mã nguồn và trọng số `htdemucs` phát hành dưới giấy phép MIT (`github.com/facebookresearch/demucs`). |
| Nhận diện lời & mốc thời gian (GĐ 2) | **faster-whisper** + trọng số **OpenAI Whisper** bản chuyển đổi CTranslate2 (SYSTRAN) | MIT | **Có** | Cả thư viện `faster-whisper` (SYSTRAN) lẫn mô hình gốc OpenAI Whisper đều là giấy phép MIT. |
| Bộ tiếng Guitar (SoundFont) | **FluidR3_GM.sf2** (`fluid-soundfont-gm` v3.1) | MIT | **Có** | Copyright © 2000–2002, 2008 Frank Wen; © 2008 Toby Smithe. Nhạc xuất ra từ bộ tiếng này được dùng thương mại hợp pháp; giữ lại thông báo bản quyền MIT khi phân phối. |
| Phông chữ hiển thị tiếng Việt (GĐ 2) | **Be Vietnam Pro** (Google Fonts) | SIL OFL 1.1 | **Có** | Hỗ trợ dấu tiếng Việt rất đẹp, miễn phí hoàn toàn cho cả cá nhân và thương mại (không được bán lẻ nguyên file font). |

## 2. Công cụ hệ thống và thư viện Python

| Thành phần | Công dụng | Giấy phép | Cho phép thương mại? | Ghi chú |
|---|---|---|---|---|
| **FluidSynth** | Chuyển file MIDI thành âm thanh guitar WAV | LGPL-2.1 | **Có** | Gọi qua dòng lệnh (CLI độc lập), không liên kết tĩnh vào mã nguồn. Âm thanh đầu ra hoàn toàn thuộc quyền người tạo. |
| **FFmpeg** | Xử lý âm thanh, chuẩn hóa -14 LUFS, dựng video MP4 | LGPL-2.1 / GPL-2+ (tùy bản build) | **Có** | Gọi qua dòng lệnh (CLI độc lập) cài riêng trên máy người dùng; video/âm thanh xuất ra không bị ràng buộc bản quyền. |
| **PyTorch & torchaudio** | Chạy mô hình tách nhạc Demucs (GPU/CPU) | BSD-3-Clause | **Có** | Giấy phép thoáng, dùng thương mại tự do. |
| **librosa** | Dò nhịp, phách, tông và đặc trưng chroma | ISC | **Có** | Tương đương MIT, dùng thương mại tự do. |
| **NumPy / SciPy** | Tính toán tín hiệu số, giải thuật Viterbi | BSD-3-Clause | **Có** | Dùng thương mại tự do. |
| **soundfile** | Đọc/ghi file âm thanh WAV | BSD-3-Clause | **Có** | Dùng thương mại tự do. |
| **mido** | Tạo và xử lý file MIDI | MIT | **Có** | Dùng thương mại tự do. |
| **Pillow** | Tạo ảnh nền mặc định và xử lý ảnh bìa video | MIT-CMU | **Có** | Giấy phép thoáng kiểu MIT, dùng thương mại tự do. |
| **Gradio** (GĐ 3) | Giao diện web chạy trên localhost | Apache-2.0 | **Có** | Dùng thương mại tự do. |

## 3. Các lựa chọn đã loại bỏ (không dùng vì rủi ro bản quyền/thương mại)

- **Các mô hình dò hợp âm / căn lời học thuật gắn giấy phép CC-BY-NC** (ví dụ một số checkpoint nghiên cứu như BTC/Chordino bản đóng gói thương mại hạn chế hoặc mô hình căn lời chỉ cho nghiên cứu): **Loại** để tránh vướng điều khoản phi thương mại. Thay vào đó, ứng dụng tự cài đặt thuật toán dò hợp âm dựa trên Chroma + khớp mẫu hợp âm + làm mượt Viterbi theo từng phách trên thư viện `librosa`/`numpy` (100% mã mở sạch).
- **GeneralUser GS SoundFont**: Dù tác giả cho phép dùng thương mại, tác giả có ghi chú không thể xác minh 100% nguồn gốc mọi mẫu âm thanh cũ. Vì vậy **không dùng mặc định**, ưu tiên **FluidR3_GM.sf2 (MIT)** đã được kiểm định nguồn gốc trong kho gói Debian/Ubuntu.
- **TimGM6mb.sf2**: Giấy phép GPL-2.0 (chặt hơn MIT) và chất lượng tiếng guitar thấp hơn FluidR3_GM, nên chỉ dùng làm phương án dự phòng khẩn cấp nếu máy không có FluidR3_GM.

## 4. Bản quyền nội dung đầu vào

- Người dùng chịu hoàn toàn trách nhiệm đảm bảo mình có quyền sử dụng hợp pháp đối với bài hát và lời bài hát đưa vào ứng dụng.
- Ứng dụng không đưa âm thanh gốc vào sản phẩm cuối cùng (chỉ dùng để phân tích). File `compare.wav` ở giai đoạn 1 chỉ phục vụ kiểm tra nội bộ trên máy cá nhân.
