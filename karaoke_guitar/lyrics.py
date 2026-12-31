"""Nhận diện mốc thời gian lời bằng faster-whisper (MIT) và so khớp giữ nguyên lời người dùng."""

from __future__ import annotations

import difflib
import re
import unicodedata
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Sequence

from karaoke_guitar.config import detect_compute_device

# Ngưỡng độ tin cậy để đánh dấu tô vàng cho người dùng kiểm tra
DEFAULT_REVIEW_CONFIDENCE = 0.72
USER_MATCH_REVIEW_CONFIDENCE = 0.60


@dataclass
class AsrWord:
    """Một từ do faster-whisper nghe được từ giọng hát đã tách."""

    text: str
    start: float
    end: float
    probability: float


@dataclass
class TimedWord:
    """Một từ lời bài hát đã gắn mốc thời gian."""

    text: str  # Luôn chuẩn hóa Unicode NFC; chế độ lời người dùng giữ nguyên 100% chữ & dấu
    start: float
    end: float
    confidence: float
    interpolated: bool = False
    needs_review: bool = False


@dataclass
class LyricLine:
    """Một dòng lời bài hát."""

    line_index: int
    start: float
    end: float
    words: list[TimedWord]

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words)

    @property
    def has_uncertain_words(self) -> bool:
        return any(w.needs_review for w in self.words)


@dataclass
class LyricsResult:
    """Kết quả khớp lời hoặc tự ghi lời cho cả bài hát."""

    mode: str  # "user" (lời người dùng là chuẩn) hoặc "auto_asr" (bỏ trống -> tự nghe)
    lines: list[LyricLine]
    total_words: int
    matched_words: int
    match_rate_pct: float
    uncertain_words: int
    asr_model: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "total_words": self.total_words,
            "matched_words": self.matched_words,
            "match_rate_pct": self.match_rate_pct,
            "uncertain_words": self.uncertain_words,
            "asr_model": self.asr_model,
            "lines": [
                {
                    "line_index": ln.line_index,
                    "start": round(ln.start, 3),
                    "end": round(ln.end, 3),
                    "text": ln.text,
                    "has_uncertain_words": ln.has_uncertain_words,
                    "words": [
                        {
                            **asdict(w),
                            "start": round(w.start, 3),
                            "end": round(w.end, 3),
                            "confidence": round(w.confidence, 3),
                        }
                        for w in ln.words
                    ],
                }
                for ln in self.lines
            ],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "LyricsResult":
        lines: list[LyricLine] = []
        for ln in data.get("lines", []):
            words = [
                TimedWord(
                    text=normalize_nfc(str(w["text"])),
                    start=float(w["start"]),
                    end=float(w["end"]),
                    confidence=float(w.get("confidence", 1.0)),
                    interpolated=bool(w.get("interpolated", False)),
                    needs_review=bool(w.get("needs_review", False)),
                )
                for w in ln.get("words", [])
            ]
            if not words:
                continue
            lines.append(
                LyricLine(
                    line_index=int(ln.get("line_index", len(lines))),
                    start=float(ln.get("start", words[0].start)),
                    end=float(ln.get("end", words[-1].end)),
                    words=words,
                )
            )
        total = sum(len(ln.words) for ln in lines)
        uncertain = sum(1 for ln in lines for w in ln.words if w.needs_review)
        matched = int(data.get("matched_words", total - sum(1 for ln in lines for w in ln.words if w.interpolated)))
        match_rate = round(100.0 * matched / total, 2) if total > 0 else 0.0
        return cls(
            mode=str(data.get("mode", "user")),
            lines=lines,
            total_words=total,
            matched_words=matched,
            match_rate_pct=float(data.get("match_rate_pct", match_rate)),
            uncertain_words=uncertain,
            asr_model=str(data.get("asr_model", "faster-whisper")),
        )


def normalize_nfc(text: str) -> str:
    """Chuẩn hóa Unicode NFC để hiển thị chuẩn dấu tiếng Việt trên mọi nền tảng."""
    return unicodedata.normalize("NFC", text)


def _strip_vietnamese_diacritics(text: str) -> str:
    """Bỏ dấu tiếng Việt CHỈ để so sánh tương đồng khi so khớp (không bao giờ sửa chữ hiển thị)."""
    t = normalize_nfc(text).lower().replace("đ", "d")
    decomposed = unicodedata.normalize("NFD", t)
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-z0-9]", "", stripped)


def _clean_exact(text: str) -> str:
    t = normalize_nfc(text).lower()
    return re.sub(r"[^\w]", "", t, flags=re.UNICODE)


def _word_similarity_score(user_word: str, asr_word: str) -> float:
    """Tính điểm khớp giữa 1 từ người dùng nhập và 1 từ Whisper nghe được."""
    u_exact = _clean_exact(user_word)
    a_exact = _clean_exact(asr_word)
    if not u_exact or not a_exact:
        return -1.5
    if u_exact == a_exact:
        return 3.0

    u_ascii = _strip_vietnamese_diacritics(user_word)
    a_ascii = _strip_vietnamese_diacritics(asr_word)
    if not u_ascii or not a_ascii:
        return -1.5
    # Khác mỗi dấu thanh/dấu mũ (rất hay gặp khi Whisper nghe giọng hát tiếng Việt)
    if u_ascii == a_ascii:
        return 2.3

    ratio = difflib.SequenceMatcher(None, u_ascii, a_ascii).ratio()
    if ratio >= 0.72:
        return 1.8 * ratio
    return -1.4


def transcribe_vocals_faster_whisper(
    vocals_wav: str | Path,
    model_size: str = "small",
    prefer_cpu: bool = False,
    language: str = "vi",
) -> tuple[list[AsrWord], str]:
    """Chạy faster-whisper (MIT) lấy mốc thời gian từng từ trên file giọng đã tách."""
    from faster_whisper import WhisperModel

    wav_path = Path(vocals_wav).resolve()
    if not wav_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file giọng đã tách: {wav_path}")

    dev_info = detect_compute_device(prefer_cpu=prefer_cpu)
    if dev_info.device == "cuda":
        device = "cuda"
        compute_type = "float16"
    else:
        device = "cpu"
        compute_type = "int8"

    print(f"[Nhận diện lời] Đang chạy faster-whisper ({model_size}, {device}/{compute_type}, language='{language}')...")
    model = WhisperModel(model_size, device=device, compute_type=compute_type)
    segments, _info = model.transcribe(
        str(wav_path),
        language=language,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        beam_size=5,
        condition_on_previous_text=False,
    )

    asr_words: list[AsrWord] = []
    for seg in segments:
        if not seg.words:
            continue
        for w in seg.words:
            token = normalize_nfc((w.word or "").strip())
            if not token:
                continue
            start = max(0.0, float(w.start))
            end = max(start + 0.06, float(w.end))
            prob = float(w.probability) if w.probability is not None else 0.5
            asr_words.append(AsrWord(text=token, start=start, end=end, probability=prob))

    return asr_words, f"faster-whisper-{model_size}"


def parse_user_lyrics_lines(lyrics_text: str) -> list[list[str]]:
    """Tách lời người dùng nhập thành danh sách từng dòng và từng từ, giữ nguyên 100% chữ & dấu (NFC)."""
    normalized = normalize_nfc(lyrics_text)
    parsed_lines: list[list[str]] = []
    for raw_line in normalized.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            continue
        tokens = [tok for tok in re.split(r"\s+", stripped) if tok]
        if tokens:
            parsed_lines.append(tokens)
    return parsed_lines


def align_user_lyrics_to_asr(
    lyrics_text: str,
    asr_words: Sequence[AsrWord],
    audio_duration: float,
    asr_model: str = "faster-whisper",
    review_confidence: float = USER_MATCH_REVIEW_CONFIDENCE,
) -> LyricsResult:
    """So khớp lời người dùng nhập với mốc thời gian của Whisper bằng quy hoạch động.

    Nguyên tắc bất biến:
    - Lời người dùng nhập là chuẩn tuyệt đối: KHÔNG sửa bất kỳ chữ hay dấu nào.
    - Từ khớp được nhận mốc thời gian từ Whisper.
    - Từ không khớp được nội suy từ các từ hai bên và đánh dấu `interpolated=True, needs_review=True`.
    """
    user_lines = parse_user_lyrics_lines(lyrics_text)
    if not user_lines:
        raise ValueError("Lời bài hát không có nội dung hợp lệ.")

    # Trải phẳng để so khớp nhưng giữ lại chỉ số dòng của từng từ
    flat_words: list[tuple[int, str]] = []
    for line_idx, tokens in enumerate(user_lines):
        for tok in tokens:
            flat_words.append((line_idx, tok))

    m = len(flat_words)
    n = len(asr_words)

    matched_asr_idx: list[int | None] = [None] * m

    if n > 0:
        # Quy hoạch động Needleman-Wunsch toàn cục
        gap_user = -0.85
        gap_asr = -0.65
        dp = [[0.0] * (n + 1) for _ in range(m + 1)]
        bt = [[0] * (n + 1) for _ in range(m + 1)]  # 1=diag, 2=up(skip user), 3=left(skip asr)

        for i in range(1, m + 1):
            dp[i][0] = i * gap_user
            bt[i][0] = 2
        for j in range(1, n + 1):
            dp[0][j] = j * gap_asr
            bt[0][j] = 3

        for i in range(1, m + 1):
            u_tok = flat_words[i - 1][1]
            row_prev = dp[i - 1]
            row_curr = dp[i]
            bt_curr = bt[i]
            for j in range(1, n + 1):
                sim = _word_similarity_score(u_tok, asr_words[j - 1].text)
                s_diag = row_prev[j - 1] + sim
                s_up = row_prev[j] + gap_user
                s_left = row_curr[j - 1] + gap_asr

                if s_diag >= s_up and s_diag >= s_left:
                    row_curr[j] = s_diag
                    bt_curr[j] = 1
                elif s_up >= s_left:
                    row_curr[j] = s_up
                    bt_curr[j] = 2
                else:
                    row_curr[j] = s_left
                    bt_curr[j] = 3

        # Truy vết
        i, j = m, n
        while i > 0 and j > 0:
            move = bt[i][j]
            if move == 1:
                sim = _word_similarity_score(flat_words[i - 1][1], asr_words[j - 1].text)
                if sim >= 1.0:
                    matched_asr_idx[i - 1] = j - 1
                i -= 1
                j -= 1
            elif move == 2:
                i -= 1
            else:
                j -= 1

    # Gán mốc thời gian cho từ khớp được, và nội suy cho các đoạn từ chưa khớp
    starts: list[float | None] = [None] * m
    ends: list[float | None] = [None] * m
    confs: list[float] = [0.0] * m
    interps: list[bool] = [False] * m

    for idx, asr_i in enumerate(matched_asr_idx):
        if asr_i is not None:
            aw = asr_words[asr_i]
            starts[idx] = aw.start
            ends[idx] = aw.end
            confs[idx] = aw.probability
            interps[idx] = False
        else:
            interps[idx] = True
            confs[idx] = 0.0

    # Nội suy các đoạn None liên tiếp từ các neo hai bên (bảo toàn khoảng nhạc dạo giữa các dòng)
    avg_word_dur = 0.36
    known_durs = [ends[k] - starts[k] for k in range(m) if starts[k] is not None and ends[k] is not None]
    if known_durs:
        avg_word_dur = max(0.18, min(0.65, sum(known_durs) / len(known_durs)))

    idx = 0
    while idx < m:
        if starts[idx] is not None:
            idx += 1
            continue
        run_start = idx
        while idx < m and starts[idx] is None:
            idx += 1
        run_end = idx  # [run_start, run_end) chưa khớp
        count = run_end - run_start

        prev_idx = run_start - 1 if run_start > 0 else None
        next_idx = run_end if run_end < m else None

        prev_end = ends[prev_idx] if prev_idx is not None and ends[prev_idx] is not None else None
        next_start = starts[next_idx] if next_idx is not None and starts[next_idx] is not None else None

        # Xác định vùng thời gian nội suy hợp lý
        if prev_end is not None and next_start is not None and next_start > prev_end + 0.05:
            gap = next_start - prev_end
            same_line_prev = flat_words[prev_idx][0] == flat_words[run_start][0]
            same_line_next = flat_words[next_idx][0] == flat_words[run_end - 1][0]
            # Nếu khoảng trống lớn hơn thời lượng tự nhiên và nằm ở ranh giới 2 dòng, neo sát về phía cùng dòng
            max_natural_span = max(0.65, count * avg_word_dur * 1.65)
            if gap > max_natural_span and (same_line_prev != same_line_next):
                span = min(gap - 0.15, count * avg_word_dur)
                if same_line_prev:
                    t0, t1 = prev_end + 0.02, prev_end + 0.02 + span
                else:
                    t1 = next_start - 0.02
                    t0 = max(prev_end + 0.05, t1 - span)
            else:
                t0, t1 = prev_end, next_start
        elif prev_end is not None:
            span = min(max(0.4, audio_duration - prev_end), count * avg_word_dur)
            t0, t1 = prev_end + 0.02, prev_end + 0.02 + span
        elif next_start is not None:
            span = min(max(0.4, next_start), count * avg_word_dur)
            t1 = max(0.2, next_start - 0.02)
            t0 = max(0.0, t1 - span)
        else:
            # Trường hợp cực đoan không khớp được từ nào: trải đều giữa 10%..90% độ dài bài
            t0 = max(0.5, audio_duration * 0.10)
            t1 = max(t0 + count * 0.25, audio_duration * 0.90)

        step = max(0.08, (t1 - t0) / count)
        for k in range(count):
            ws = t0 + k * step
            we = min(t1, ws + step * 0.95)
            starts[run_start + k] = ws
            ends[run_start + k] = max(ws + 0.08, we)

    # Đảm bảo thứ tự thời gian tăng dần chặt, không chồng lấn
    for k in range(m):
        ws = max(0.0, float(starts[k] or 0.0))
        we = max(ws + 0.08, float(ends[k] or (ws + 0.2)))
        if k > 0 and ws < float(ends[k - 1] or 0.0):
            ws = float(ends[k - 1] or 0.0)
            we = max(ws + 0.08, we)
        starts[k] = ws
        ends[k] = min(audio_duration, we) if audio_duration > ws + 0.08 else we

    # Gom lại đúng theo cấu trúc dòng ban đầu của người dùng
    lines: list[LyricLine] = []
    cursor = 0
    for line_idx, tokens in enumerate(user_lines):
        line_words: list[TimedWord] = []
        for tok in tokens:
            is_interp = interps[cursor]
            conf = confs[cursor]
            needs_rev = is_interp or (conf < review_confidence)
            line_words.append(
                TimedWord(
                    text=tok,  # NGUYÊN VĂN chữ và dấu người dùng nhập
                    start=float(starts[cursor] or 0.0),
                    end=float(ends[cursor] or 0.1),
                    confidence=conf,
                    interpolated=is_interp,
                    needs_review=needs_rev,
                )
            )
            cursor += 1
        lines.append(
            LyricLine(
                line_index=line_idx,
                start=line_words[0].start,
                end=line_words[-1].end,
                words=line_words,
            )
        )

    matched_count = sum(1 for x in matched_asr_idx if x is not None)
    uncertain_count = sum(1 for ln in lines for w in ln.words if w.needs_review)
    match_rate = round(100.0 * matched_count / m, 2) if m > 0 else 0.0

    return LyricsResult(
        mode="user",
        lines=lines,
        total_words=m,
        matched_words=matched_count,
        match_rate_pct=match_rate,
        uncertain_words=uncertain_count,
        asr_model=asr_model,
    )


def build_lyrics_from_asr(
    asr_words: Sequence[AsrWord],
    asr_model: str = "faster-whisper",
    review_confidence: float = DEFAULT_REVIEW_CONFIDENCE,
    max_words_per_line: int = 9,
    max_chars_per_line: int = 44,
    pause_break_sec: float = 0.75,
) -> LyricsResult:
    """Tự ghi lời từ giọng đã tách khi người dùng bỏ trống ô lời (Mục 3 bổ sung).

    Mọi từ có độ tin cậy < review_confidence được đánh dấu `needs_review=True` để tô vàng cho người dùng sửa.
    """
    lines: list[LyricLine] = []
    buf: list[TimedWord] = []

    def _flush() -> None:
        if not buf:
            return
        lines.append(
            LyricLine(
                line_index=len(lines),
                start=buf[0].start,
                end=buf[-1].end,
                words=list(buf),
            )
        )
        buf.clear()

    for aw in asr_words:
        txt = normalize_nfc(aw.text.strip())
        if not txt:
            continue
        tw = TimedWord(
            text=txt,
            start=max(0.0, aw.start),
            end=max(aw.start + 0.08, aw.end),
            confidence=aw.probability,
            interpolated=False,
            needs_review=(aw.probability < review_confidence),
        )
        if buf:
            gap = tw.start - buf[-1].end
            cur_chars = sum(len(x.text) + 1 for x in buf)
            if (
                gap >= pause_break_sec
                or len(buf) >= max_words_per_line
                or cur_chars + len(tw.text) > max_chars_per_line
            ):
                _flush()
        buf.append(tw)
        if txt.endswith((".", "!", "?")) or (txt.endswith(",") and len(buf) >= 5):
            _flush()
    _flush()

    total = sum(len(ln.words) for ln in lines)
    uncertain = sum(1 for ln in lines for w in ln.words if w.needs_review)
    return LyricsResult(
        mode="auto_asr",
        lines=lines,
        total_words=total,
        matched_words=total,
        match_rate_pct=100.0 if total > 0 else 0.0,
        uncertain_words=uncertain,
        asr_model=asr_model,
    )


def extract_or_align_lyrics(
    vocals_wav: str | Path,
    audio_duration: float,
    user_lyrics_text: str | None = None,
    model_size: str = "small",
    prefer_cpu: bool = False,
) -> LyricsResult:
    """Chạy faster-whisper trên giọng tách, sau đó khớp với lời người dùng (nếu có) hoặc tự ghi lời (nếu trống)."""
    asr_words, asr_model = transcribe_vocals_faster_whisper(
        vocals_wav=vocals_wav,
        model_size=model_size,
        prefer_cpu=prefer_cpu,
        language="vi",
    )
    if user_lyrics_text and user_lyrics_text.strip():
        return align_user_lyrics_to_asr(
            lyrics_text=user_lyrics_text,
            asr_words=asr_words,
            audio_duration=audio_duration,
            asr_model=asr_model,
        )
    return build_lyrics_from_asr(asr_words=asr_words, asr_model=asr_model)
