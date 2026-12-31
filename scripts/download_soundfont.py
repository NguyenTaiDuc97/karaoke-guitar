"""Tải bộ tiếng FluidR3_GM.sf2 (giấy phép MIT) từ gói chính thức của Debian, không cần công cụ giải nén ngoài."""

from __future__ import annotations

import hashlib
import io
import lzma
import tarfile
import urllib.request
from pathlib import Path

DEB_URL = "https://deb.debian.org/debian/pool/main/f/fluid-soundfont/fluid-soundfont-gm_3.1-5.3_all.deb"
TARGET_MEMBER = "FluidR3_GM.sf2"


def extract_data_tar_from_ar(deb_bytes: bytes) -> tuple[str, bytes]:
    """Đọc định dạng gói .deb (chuẩn ar) để lấy mục data.tar.*."""
    if not deb_bytes.startswith(b"!<arch>\n"):
        raise ValueError("File tải về không đúng định dạng gói Debian (.deb).")
    pos = 8
    n = len(deb_bytes)
    while pos + 60 <= n:
        header = deb_bytes[pos : pos + 60]
        pos += 60
        name = header[0:16].decode("ascii", errors="ignore").strip().rstrip("/")
        size = int(header[48:58].decode("ascii").strip())
        data = deb_bytes[pos : pos + size]
        pos += size + (size % 2)
        if name.startswith("data.tar"):
            return name, data
    raise ValueError("Không tìm thấy data.tar trong gói .deb.")


def download_fluidr3_gm(dest_path: Path) -> Path:
    """Tải và giải nén FluidR3_GM.sf2 vào thư mục soundfonts/."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    if dest_path.is_file() and dest_path.stat().st_size > 100_000_000:
        print(f"Đã có sẵn bộ tiếng tại: {dest_path}")
        return dest_path

    print(f"Đang tải FluidR3_GM.sf2 (giấy phép MIT, ~120 MB) từ:\n  {DEB_URL}")
    req = urllib.request.Request(DEB_URL, headers={"User-Agent": "karaoke-guitar-setup/0.1"})
    with urllib.request.urlopen(req, timeout=180) as resp:
        deb_bytes = resp.read()

    sha256 = hashlib.sha256(deb_bytes).hexdigest()
    print(f"Đã tải xong ({len(deb_bytes) / (1024 * 1024):.1f} MB, SHA-256: {sha256[:16]}...). Đang giải nén...")

    tar_name, tar_bytes = extract_data_tar_from_ar(deb_bytes)
    if tar_name.endswith(".xz"):
        raw_tar = lzma.decompress(tar_bytes)
    else:
        raw_tar = tar_bytes

    with tarfile.open(fileobj=io.BytesIO(raw_tar), mode="r:") as tf:
        for member in tf.getmembers():
            if member.name.endswith(TARGET_MEMBER):
                extracted = tf.extractfile(member)
                if extracted is None:
                    continue
                dest_path.write_bytes(extracted.read())
                print(f"Đã lưu bộ tiếng guitar tại: {dest_path}")
                return dest_path

    raise RuntimeError("Không tìm thấy FluidR3_GM.sf2 trong gói đã tải.")


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    download_fluidr3_gm(root / "soundfonts" / "FluidR3_GM.sf2")
