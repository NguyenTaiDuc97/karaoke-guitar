# Giấy phép sử dụng (Kiểm tra quyền dùng thương mại — Kiến trúc Web tĩnh GitHub Pages)

Mọi mô hình AI, mẫu âm thanh guitar, phông chữ và thư viện JavaScript/TypeScript dùng trong **Karaoke Guitar** đều đã được kiểm tra để đảm bảo **được phép sử dụng thương mại**, loại bỏ hoàn toàn các thành phần phi thương mại (`NC`).

## 1. Mô hình AI, mẫu âm thanh và phông chữ

| Hạng mục | Tên chọn dùng | Giấy phép | Thương mại? | Nguồn & ghi chú |
|---|---|---|---|---|
| Tách giọng hát (ưu tiên WebGPU FP16) | **HTDemucs FP16 ONNX** (`kreiners/htdemucs-fp16-web-onnx`) chuyển từ Meta `facebookresearch/demucs` | **MIT** | **Có** | ~87,5 MB, tải trực tiếp từ Hugging Face ở lần đầu và lưu trong Cache API trình duyệt (không commit vào repo). |
| Tách giọng hát (dự phòng FP32/WASM) | **HTDemucs Embedded ONNX** (`timcsy/demucs-web-onnx`) chuyển từ Meta `facebookresearch/demucs` | **MIT** | **Có** | ~172 MB, tự dùng khi trình duyệt không hỗ trợ `shader-f16` hoặc chạy WASM. |
| Ghi lời tiếng Việt (mặc định) | **PhoWhisper base/small** của VinAI (`vinai/PhoWhisper-*`), bản ONNX `huuquyet/PhoWhisper-*` | **BSD-3-Clause** (mô hình gốc VinAI) | **Có** | Tải từ Hugging Face, ghim theo mã phiên bản. |
| Lấy mốc từng chữ, lựa chọn đa ngữ | **Whisper ONNX** (`onnx-community/whisper-{tiny,base,small}_timestamped`) qua **Transformers.js** (`@huggingface/transformers` 3.8.1) | **MIT** (trọng số Whisper) / **Apache-2.0** (Transformers.js) | **Có** | Tải trực tiếp từ Hugging Face và lưu trong trình duyệt. |
| Mẫu âm thanh Guitar mộc | 13 nốt đơn Acoustic Steel Guitar trích từ **FluidR3_GM.sf2** (`public/samples/guitar/guitar_*.ogg`, tổng ~316 KB) | **MIT** | **Có** | Copyright © 2000–2002, 2008 Frank Wen; © 2008 Toby Smithe. Giữ nguyên thông báo MIT tại `public/samples/guitar/LICENSE-FluidR3_GM.txt`. |
| Phân tích link YouTube 1 chạm (tùy chọn) | **Google Gemini API** (`gemini-4-neon` trả phí / `gemini-helium` miễn phí) | **Google Gemini API Terms** (cho phép dùng thương mại) | **Có** | Người dùng tự nhập API key từ Google AI Studio (chỉ lưu trong `localStorage` của trình duyệt, gọi thẳng tới `generativelanguage.googleapis.com`). |
| Phông chữ hiển thị tiếng Việt | **Be Vietnam Pro** (`public/fonts/BeVietnamPro-*.ttf`) | **SIL OFL 1.1** | **Có** | Hỗ trợ dấu tiếng Việt rõ nét; giữ nguyên `OFL.txt` đi kèm. |

## 2. Thư viện JavaScript / Web chạy trong trình duyệt

| Thư viện | Công dụng | Giấy phép | Thương mại? |
|---|---|---|---|
| **onnxruntime-web** (`1.21.0`) | Chạy mô hình ONNX bằng WebGPU / WASM trong Web Worker | **MIT** | **Có** |
| **demucs-web** (`1.0.2`) | Tiền xử lý STFT/iSTFT và ghép đoạn cho HTDemucs ONNX | **MIT** | **Có** |
| **coi-serviceworker** (tùy biến chế độ `credentialless`) | Bật COOP/COEP trên GitHub Pages cho WASM đa luồng mà không chặn tải model CORS | **MIT** | **Có** |
| **mp4-muxer** (dự kiến Bước 2) | Đóng gói luồng WebCodecs H.264 + âm thanh thành MP4 ngay trên trình duyệt | **MIT** | **Có** |
| **Vite / TypeScript / Vitest** | Đóng gói web tĩnh và kiểm thử tự động | **MIT / Apache-2.0** | **Có** |

## 3. Các thành phần đã loại bỏ

- Các mô hình tách giọng, dò hợp âm, căn lời học thuật gắn giấy phép **CC-BY-NC** (phi thương mại): **loại bỏ**. Thuật toán dò nhịp, kiểm tra nhịp 4/4, dò tông và dò hợp âm Viterbi được tự viết 100% bằng TypeScript (`src/audio/analyzer.ts`).
- **GeneralUser GS SoundFont**: không dùng vì tác giả không xác minh được 100% nguồn gốc mọi mẫu cũ; thay bằng mẫu trích từ **FluidR3_GM (MIT)**.

## 4. Bản quyền & quyền riêng tư nội dung người dùng

- Toàn bộ xử lý diễn ra **100% trên trình duyệt** của người dùng; file nhạc và lời bài hát **không bao giờ được gửi lên máy chủ**.
- Ứng dụng không tải nhạc từ YouTube, Zing MP3, Spotify hay NhacCuaTui. Người dùng bắt buộc xác nhận quyền sử dụng bài hát trước khi xử lý.
