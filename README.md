# Karaoke Guitar

Ứng dụng tự động tạo video karaoke đệm guitar mộc từ file nhạc bạn có quyền sử dụng và lời bài hát. Phần đệm guitar được **đánh lại hoàn toàn từ đầu** theo thế bấm 6 dây thật; âm thanh gốc chỉ dùng để phân tích, không đưa vào sản phẩm cuối cùng.

> **Trạng thái hiện tại:** Đã hoàn thành **Giai đoạn 1** (tách giọng, dò nhịp 4/4, hợp âm Viterbi, đánh lại đệm guitar Ballad 4/4) và **Giai đoạn 2** (khớp lời giữ nguyên dấu hoặc bỏ trống để tự nghe & đánh dấu chữ chưa chắc, tạo phụ đề ASS `\kf` 2 dòng có đếm ngược 3-2-1 và dựng video MP4 1920×1080 chuẩn `-14 LUFS`).

---

## 1. Yêu cầu hệ thống (Windows)

- **Windows 10/11** (64-bit)
- **Python 3.11** (khuyến nghị bản 3.11.9, nhớ tích **"Add python.exe to PATH"** khi cài)
- **Card đồ họa NVIDIA (tùy chọn):** có card NVIDIA chạy rất nhanh; không có sẽ tự chuyển sang CPU và báo trước là chậm hơn.
- **Ổ cứng trống:** tối thiểu 6 GB (cho thư viện AI, model `htdemucs`, `faster-whisper` và bộ tiếng guitar).
- **FFmpeg** và **FluidSynth** (`setup.bat` sẽ kiểm tra và hướng dẫn cài).

---

## 2. Cách cài đặt (1 lần duy nhất)

1. Tải kho mã nguồn này về máy Windows.
2. Bấm đúp file **`setup.bat`**.
3. Chờ màn hình tự động tạo môi trường ảo Python 3.11 (`.venv`), nhận diện GPU NVIDIA hoặc CPU, cài thư viện đã ghim phiên bản trong `requirements.txt` và tải bộ tiếng guitar **`FluidR3_GM.sf2`** (giấy phép MIT, dùng thương mại sạch — xem [`LICENSES.md`](LICENSES.md)).

---

## 3. Cách chạy (Giai đoạn 1 & 2)

### Cách đơn giản nhất trên Windows
Bấm đúp **`run.bat`**, kéo thả file nhạc (`MP3`, `WAV`, `M4A`), gõ `CO` xác nhận quyền dùng, kéo thả file lời `.txt` (**hoặc để trống** để app tự nghe từ giọng đã tách), nhập tên bài/tác giả/đổi tông rồi chờ ra `karaoke.mp4`.

### Chạy bằng dòng lệnh (Windows / Linux)

1. **Tạo video karaoke hoàn chỉnh (Giai đoạn 2):**
   - Có sẵn file lời bài hát (lời của bạn là chuẩn, không bị AI sửa chữ/dấu):
     ```bash
     .venv\Scripts\python.exe -m karaoke_guitar build "bai_hat.mp3" --lyrics "loi.txt" --title "Tên Bài" --author "Tác Giả" --confirm-rights
     ```
   - Bỏ trống lời (app tự nghe giọng đã tách rồi ghi lời và đánh dấu các chữ chưa chắc trong `lyrics.json`):
     ```bash
     .venv\Scripts\python.exe -m karaoke_guitar build "bai_hat.mp3" --title "Tên Bài" --confirm-rights
     ```
   - Tùy chọn thêm: `--background "anh_nen.jpg"`, `--transpose +2` (từ `-6` đến `+6`), `--guitar-type nylon`, `--whisper-model small`.

2. **Chỉ kiểm tra phần guitar & hợp âm (Giai đoạn 1):**
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar analyze "bai_hat.mp3" --confirm-rights
   ```

3. **Dựng lại nhanh sau khi sửa (KHÔNG tách nhạc / chạy AI lại):**
   - Sửa hợp âm hoặc đổi tông:
     ```bash
     .venv\Scripts\python.exe -m karaoke_guitar rerender projects/<ten_bai> --transpose +2
     ```
   - Sửa lời, mốc thời gian hoặc đổi ảnh nền:
     ```bash
     .venv\Scripts\python.exe -m karaoke_guitar rerender-video projects/<ten_bai> --background "anh_moi.jpg"
     ```

4. **Chạy tự kiểm thử trên nhạc thử tự tạo:**
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar selftest
   .venv\Scripts\python.exe -m karaoke_guitar selftest-stage2
   ```

### Các file xuất ra trong thư mục `projects/<ten_bai>/`
- `karaoke.mp4`: video thành phẩm `1920×1080`, `30 fps`, H.264, âm thanh AAC chỉ có tiếng guitar đã chuẩn hóa `-14 LUFS`.
- `subtitles.ass`: phụ đề chữ chạy từng từ (`\kf`), 2 dòng luân phiên, đếm ngược `3-2-1`, phông `Be Vietnam Pro` (SIL OFL 1.1).
- `lyrics.json`: bảng lời từng câu/từng từ, ghi rõ tỷ lệ khớp và đánh dấu `needs_review: true` cho các từ cần kiểm tra.
- `guitar.wav`: tiếng guitar ballad 4/4 đánh lại từ đầu.
- `compare.wav`: file nghe đối chiếu nội bộ (trái = guitar, phải = giọng gốc).
- `chords.txt` & `song_data.json`: bảng hợp âm theo ô nhịp và dữ liệu dự án.

---

## 4. Lỗi thường gặp và cách xử lý

| Hiện tượng | Nguyên nhân | Cách khắc phục |
|---|---|---|
| `Máy chưa cài Python 3.11` | Chưa cài Python 3.11 hoặc quên tích PATH | Tải Python 3.11 tại python.org, tích **"Add python.exe to PATH"**, rồi chạy lại `setup.bat`. |
| `Không tìm thấy công cụ 'fluidsynth'` | Chưa cài FluidSynth trên Windows | Tải FluidSynth cho Windows tại GitHub Releases, giải nén vào `tools\fluidsynth\` sao cho có `tools\fluidsynth\bin\fluidsynth.exe`. |
| `Không tìm thấy công cụ 'ffmpeg'` | Chưa cài FFmpeg | Chạy `winget install Gyan.FFmpeg` hoặc giải nén FFmpeg vào `tools\ffmpeg\`. |
| `Bài hát này có dấu hiệu nhịp 3/4, không phải nhịp 4/4` | Bài không thuộc nhịp 4/4 | Bản hiện tại chỉ hỗ trợ điệu Ballad 4/4 nên dừng lại thay vì đánh sai nhịp. |
| Lần đầu chạy chậm ở bước Demucs / Whisper | Máy đang tải model AI (~80 MB Demucs + ~480 MB Whisper) hoặc chạy CPU | Chỉ tải 1 lần đầu; các lần sửa hợp âm/lời dựng lại chỉ mất vài giây. |

---

## 5. Giấy phép thương mại & bản quyền

- Chi tiết giấy phép thương mại của toàn bộ mô hình, bộ tiếng, phông chữ và thư viện được ghi rõ tại [`LICENSES.md`](LICENSES.md).
- Chỉ sử dụng file nhạc bạn có quyền hợp pháp. `.gitignore` chặn toàn bộ file nhạc, video, lời bài hát, thư mục bài đã làm, model AI và file khóa `.env`.
