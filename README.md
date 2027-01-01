# Karaoke Guitar (Chạy 100% trên trình duyệt — GitHub Pages)

Ứng dụng tạo nhạc đệm guitar mộc Ballad 4/4 và video karaoke **ngay trong trình duyệt Chrome / Edge**, **không cần cài Python, FFmpeg hay bất kỳ phần mềm nào**. Toàn bộ file nhạc và lời bài hát được xử lý tại chỗ trên máy bạn, không gửi lên máy chủ.

> **Trạng thái hiện tại:** Hoàn thành **Bước 1** với **2 chế độ song song**:
> 1. **Đưa file nhạc:** kéo thả / chọn file / `Ctrl+V` → tách giọng bằng Demucs ONNX trong Web Worker → dò nhịp 4/4, tông & hợp âm JS → đánh lại guitar 6 dây thật (`guitar.wav` + `compare.wav`) và đo thời gian + RAM thực tế.
> 2. **Làm từ link (không cần file nhạc — dùng tốt trên điện thoại):** dán link YouTube (phát qua YouTube IFrame Player API chính thức, tự điền tên bài, không tải/trích âm thanh) hoặc link tải file nhạc trực tiếp; dán lời có hợp âm `[Am]lời [F]bài hát`, bấm nút lớn **Gõ nhịp** & **Câu tiếp** (kèm **Lùi 5 giây**, **Làm lại câu vừa rồi**) rồi đánh lại đệm guitar 6 dây thật.

---

## 1. Cách sử dụng

1. Mở link GitHub Pages của ứng dụng bằng **Chrome** hoặc **Edge** trên máy tính hoặc điện thoại:
   - https://nguyentaiduc97.github.io/karaoke-guitar/
2. Chọn 1 trong 2 chế độ:
   - **Tab "Đưa file nhạc":** đưa file `MP3/WAV/M4A/OGG` bằng kéo thả, chọn file, `Ctrl+V`, hoặc bấm *"Chạy nhạc thử tự tạo"*. Tích xác nhận bản quyền và bấm **Bắt đầu**.
   - **Tab "Làm từ link (không cần file nhạc)":**
     - **⚡ Tự động từ link YouTube bằng Gemini Neon (1 chạm):** dán link YouTube công khai + nhập Gemini API key lấy tại Google AI Studio (lưu riêng trong trình duyệt máy bạn) → chọn **Gemini Neon (`gemini-4-neon`)** hoặc **Gemini Helium (`gemini-helium`, miễn phí)** → bấm **Phân tích nhịp, hợp âm & tạo ngay đệm Guitar** để app tự nghe nhịp phách (BPM), tông, hợp âm từng ô nhịp, lời bài hát và dựng luôn bản đệm guitar 6 dây bám sát bài gốc.
     - **🎤 Tự lấy lời** (mục 2), không phải gõ hay dán:
       - *Từ file nhạc* (file bạn có quyền dùng): tách giọng → PhoWhisper tiếng Việt ghi lời → dò hợp âm, tông, BPM từ file và gắn vào đúng chữ.
       - *Hát theo*: **đeo tai nghe**, app chỉ thu micro trong lúc video YouTube phát trong khung chính thức (hoặc theo đồng hồ app) rồi ghi lời. Không thu âm thanh của video.
       - Lời, chỗ ngắt câu và mốc từng chữ được điền sẵn (mục 3); chữ chưa chắc tô vàng, chạm để sửa. Không lấy lời từ web.
       - Model tải 1 lần: PhoWhisper vừa ~115 MB (mặc định trên điện thoại), lớn ~280 MB, đã gồm Whisper tiny để lấy mốc từng chữ (tách giọng thêm ~88–172 MB). Đo trên giọng đọc tiếng Việt (chưa đo trên giọng hát): bản vừa đúng khoảng 80% số chữ, bản lớn khoảng 87%.
     - Dán link YouTube (phát nhúng chính thức, không che/ẩn) hoặc link tải file trực tiếp (link Zing MP3 / Spotify / NhacCuaTui sẽ bị từ chối rõ ràng).
     - Dán lời có hợp âm dạng `[Am]lời [F]bài hát`, chọn tông/nhịp.
     - Bấm nút lớn **Gõ nhịp** theo phách để tính tốc độ BPM, bấm **Câu tiếp** mỗi khi bắt đầu câu hát (có nút **Lùi 5 giây** và **Làm lại câu vừa rồi**).
     - Tích *"Tôi có quyền sử dụng bài hát này"* rồi bấm **Đánh lại đệm Guitar**.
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
