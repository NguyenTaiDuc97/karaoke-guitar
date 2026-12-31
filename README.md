# Karaoke Guitar

Ứng dụng tự động tạo video karaoke đệm guitar mộc từ file nhạc bạn có quyền sử dụng và lời bài hát. Phần đệm guitar được **đánh lại hoàn toàn từ đầu** theo thế bấm 6 dây thật; âm thanh gốc chỉ dùng để phân tích, không đưa vào sản phẩm cuối cùng.

> **Trạng thái hiện tại:** Đã hoàn thành **Giai đoạn 1** (chạy dòng lệnh: tách giọng bằng Demucs `htdemucs` → dò nhịp 4/4, tông, hợp âm bằng Chroma + Viterbi → đánh lại đệm guitar Ballad 4/4 ra `guitar.wav` và file nghe đối chiếu nội bộ `compare.wav`).

---

## 1. Yêu cầu hệ thống (Windows)

- **Windows 10/11** (64-bit)
- **Python 3.11** (khuyến nghị bản 3.11.9, nhớ tích **"Add python.exe to PATH"** khi cài)
- **Card đồ họa NVIDIA (tùy chọn):** nếu có card NVIDIA, bước tách nhạc chạy rất nhanh; nếu không có, ứng dụng tự chuyển sang CPU và báo trước là sẽ chậm hơn.
- **Ổ cứng trống:** tối thiểu 5 GB (cho thư viện AI, model `htdemucs` và bộ tiếng guitar).
- **FFmpeg** và **FluidSynth** (`setup.bat` sẽ kiểm tra và hướng dẫn cài).

---

## 2. Cách cài đặt (1 lần duy nhất)

1. Tải kho mã nguồn này về máy Windows.
2. Bấm đúp file **`setup.bat`**.
3. Chờ màn hình tự động:
   - Tạo môi trường ảo Python 3.11 riêng (`.venv`).
   - Tự phát hiện card NVIDIA (cài bản GPU CUDA) hoặc CPU (cài bản CPU).
   - Cài đúng các phiên bản thư viện đã ghim (`torch==2.5.1`, `torchaudio==2.5.1`, `demucs==4.0.1`, `librosa`, `mido`, ...).
   - Kiểm tra FFmpeg, FluidSynth và tải bộ tiếng guitar **`FluidR3_GM.sf2`** (giấy phép MIT, được phép dùng thương mại — xem chi tiết tại [`LICENSES.md`](LICENSES.md)).

---

## 3. Cách chạy (Giai đoạn 1)

### Cách đơn giản nhất (Windows)
Bấm đúp **`run.bat`**, kéo thả file nhạc (`MP3`, `WAV`, `M4A`) vào cửa sổ đen, gõ `CO` để xác nhận quyền sử dụng bài hát, nhập mức đổi tông (từ `-6` đến `+6`, bỏ trống = giữ nguyên `0`) và nhấn `Enter`.

### Cách chạy bằng dòng lệnh (Windows / Linux)

1. **Kiểm tra máy đã sẵn sàng chưa:**
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar check
   ```
2. **Phân tích bài hát và xuất `guitar.wav` + `compare.wav` + danh sách hợp âm:**
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar analyze "duong_dan_bai_hat.mp3" --confirm-rights
   ```
   Tùy chọn thêm:
   - `--transpose +2` (hoặc `-6` đến `+6`): đổi tông bằng cách đánh lại MIDI đúng thế bấm guitar.
   - `--guitar-type nylon` hoặc `steel` (mặc định: dây sắt `steel`).
   - `--out projects/ten_bai`: chọn thư mục lưu riêng.

3. **Sửa hợp âm hoặc đổi tông mà KHÔNG cần tách nhạc lại:**
   Mở file `projects/<ten_bai>/song_data.json`, sửa tên hợp âm trong danh sách `measures`, rồi chạy:
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar rerender projects/<ten_bai> --transpose 0
   ```

4. **Chạy bài nhạc thử tự tạo để tự đo độ chính xác:**
   ```bash
   .venv\Scripts\python.exe -m karaoke_guitar selftest
   ```

### Kết quả xuất ra trong thư mục `projects/<ten_bai>/`
- `guitar.wav`: tiếng guitar ballad 4/4 được đánh lại từ đầu.
- `compare.wav`: **chỉ để kiểm tra nội bộ** — tai trái nghe guitar đánh lại, tai phải nghe giọng gốc để bạn kiểm tra độ khớp nhịp và hợp âm.
- `chords.txt`: bảng hợp âm theo từng ô nhịp.
- `song_data.json`: file dữ liệu để sửa hợp âm và dựng lại nhanh.
- `guitar.mid`: file MIDI 6 dây thật.

---

## 4. Lỗi thường gặp và cách xử lý

| Hiện tượng | Nguyên nhân | Cách khắc phục |
|---|---|---|
| `Máy chưa cài Python 3.11` | Chưa cài Python 3.11 hoặc quên tích PATH | Tải Python 3.11 tại python.org, tích **"Add python.exe to PATH"**, cài xong mở lại `setup.bat`. |
| `Không tìm thấy công cụ 'fluidsynth'` | Chưa cài FluidSynth trên Windows | Tải bản Windows từ trang phát hành FluidSynth trên GitHub, giải nén vào `tools\fluidsynth\` sao cho có file `tools\fluidsynth\bin\fluidsynth.exe`. |
| `Không tìm thấy công cụ 'ffmpeg'` | Chưa cài FFmpeg | Chạy `winget install Gyan.FFmpeg` trong cửa sổ dòng lệnh, hoặc giải nén FFmpeg vào `tools\ffmpeg\`. |
| `Bài hát này có dấu hiệu nhịp 3/4, không phải nhịp 4/4` | Bài hát thuộc nhịp 3/4 (valse/bolero chậm 3 phách) | Bản Giai đoạn 1 chỉ hỗ trợ điệu Ballad nhịp 4/4 nên dừng lại thay vì đánh sai nhịp. |
| Bước tách giọng chạy lâu (2–5 phút) | Máy không có card NVIDIA nên đang chạy CPU | Bình thường. Sau khi tách xong 1 lần, các lần sửa hợp âm / đổi tông tiếp theo chỉ mất 1–2 giây. |
| Lần đầu chạy dừng khá lâu ở bước Demucs | Đang tải mô hình `htdemucs` (~80 MB) về máy | Chỉ tải 1 lần duy nhất; giữ kết nối mạng ổn định. |

---

## 5. Giấy phép thương mại & bản quyền

- Mọi mô hình AI, bộ tiếng và thư viện đều đã kiểm tra giấy phép thương mại và liệt kê đầy đủ trong [`LICENSES.md`](LICENSES.md).
- Chỉ sử dụng file nhạc bạn có quyền hợp pháp. Kho Git đã cấu hình `.gitignore` chặn toàn bộ file nhạc, video, lời bài hát, thư mục bài đã làm, model AI và file khóa `.env`.
