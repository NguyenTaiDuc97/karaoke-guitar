# Karaoke Guitar (Chạy 100% trên trình duyệt — GitHub Pages)

Ứng dụng tạo nhạc đệm guitar mộc Ballad 4/4 và video karaoke **ngay trong trình duyệt Chrome / Edge**, **không cần cài Python, FFmpeg hay bất kỳ phần mềm nào**. Toàn bộ file nhạc và lời bài hát được xử lý tại chỗ trên máy bạn, không gửi lên máy chủ.

> **Trạng thái hiện tại:** Hoàn thành **Bước 1** (nhận file nhạc bằng kéo thả / chọn file / `Ctrl+V` → tách giọng bằng Demucs ONNX trong Web Worker → dò nhịp 4/4, tông & hợp âm bằng JavaScript thuần → đánh lại guitar 6 dây thật bằng Web Audio → nghe `guitar.wav`, `compare.wav` và đo thời gian + RAM thực tế).

---

## 1. Cách sử dụng

1. Mở link GitHub Pages của ứng dụng bằng **Chrome** hoặc **Edge** bản mới (khuyến nghị bật tăng tốc phần cứng để dùng **WebGPU** cho nhanh).
2. Đưa file nhạc (`MP3`, `WAV`, `M4A`, `OGG`) bằng cách **kéo thả**, **bấm chọn file**, hoặc copy file rồi nhấn **`Ctrl+V`** (hoặc bấm nút **"Chạy nhạc thử tự tạo"** để thử ngay mà không cần file nhạc).
3. Tích ô xác nhận **"Tôi có quyền sử dụng bài hát này"** và bấm **Bắt đầu**.
4. **Lần đầu tiên** trình duyệt sẽ tự tải model tách giọng **HTDemucs ONNX** từ Hugging Face (~88 MB nếu có WebGPU FP16, hoặc ~172 MB nếu dùng FP32/WASM) kèm thanh tiến độ dung lượng, rồi lưu sẵn trong bộ nhớ trình duyệt để những lần sau không phải tải lại.
5. Sau khi xong:
   - Nghe trực tiếp hoặc tải về **`guitar.wav`** (đệm guitar 6 dây thật) và **`compare.wav`** (tai trái = guitar, tai phải = giọng gốc, chỉ để kiểm tra nội bộ).
   - Thử **đổi tông (`-6` đến `+6` nửa cung)** hoặc **sửa trực tiếp hợp âm từng ô nhịp** — ứng dụng dựng lại tiếng đàn trong chưa tới 1 giây mà không tách nhạc lại.
   - Xem **bảng đo thời gian xử lý & RAM thực tế** trên máy bạn và bấm **"Copy số liệu đo"** nếu muốn gửi báo cáo.

---

## 2. Lỗi thường gặp & cách xử lý

| Hiện tượng | Nguyên nhân | Cách khắc phục |
|---|---|---|
| Báo *"Đang chạy bằng WASM CPU — sẽ chậm hơn"* | Trình duyệt hoặc máy chưa bật WebGPU | Dùng Chrome / Edge bản mới, kiểm tra *Cài đặt → Hệ thống → Dùng tăng tốc đồ họa khi khả dụng*. |
| Lần đầu tải trang tự nạp lại 1 lần | `coi-serviceworker.js` kích hoạt COOP/COEP trên GitHub Pages cho WASM đa luồng | Bình thường, chỉ tự tải lại đúng 1 lần khi mở trang lần đầu. |
| Báo *"Bài hát có dấu hiệu nhịp 3/4, không phải nhịp 4/4"* | Bài không thuộc nhịp 4/4 | Bản hiện tại chỉ hỗ trợ điệu Ballad 4/4 nên dừng lại thay vì đánh sai nhịp. |
| Dán link YouTube / Zing MP3 / Spotify / NhacCuaTui bị chặn | App không hỗ trợ tải nhạc từ các trang nghe nhạc | Hãy dùng file nhạc lưu trên máy mà bạn có quyền sử dụng hợp pháp. |
| Báo lỗi hết bộ nhớ hoặc quá chậm trên máy yếu | Bài nhạc dài hoặc chạy WASM CPU | Bấm nút **"Copy số liệu đo"** và gửi lại để tối ưu hoặc đổi phương án. |

---

## 3. Phát triển cục bộ (dành cho kỹ thuật)

```bash
npm ci
npm test      # Chạy kiểm thử tự động (Vitest)
npm run dev   # Chạy thử trên localhost
npm run build # Đóng gói web tĩnh vào dist/
```

Chi tiết giấy phép thương mại xem tại [`LICENSES.md`](LICENSES.md).
