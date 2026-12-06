#!/usr/bin/env python3
"""
Bộ tổng hợp giọng nói đồng nhất cho Bài giảng tương tác Sinh học 12 — PHƯƠNG ÁN C:
  1) VoiceStudio (https://github.com/debpalash/VoiceStudio · OmniVoice) qua API cục bộ
     `http://localhost:3900/v1/audio/speech` — dùng giọng tiếng Việt có sẵn hoặc giọng nhân bản trong VoiceStudio.
  2) Edge-TTS Neural tiếng Việt chuẩn đồng nhất (`vi-VN-NamMinhNeural` / `vi-VN-HoaiMyNeural`)
     — miễn phí, cực nhanh, chạy được trên cả macOS lẫn Wasmer Edge, 100% đồng nhất âm thanh mọi thiết bị.
  3) VieNeu-TTS / F5-TTS-Vietnamese (Offline 3B nhân bản trực tiếp từ mẫu thu âm giọng Thầy).

Điểm nổi bật:
- Tổng hợp giọng nói theo TỪNG BƯỚC HIỆU ỨNG PowerPoint (`timeline_steps`), đo chính xác thời lượng
  từng đoạn đến 0,01 giây và ghép thành 1 track âm thanh mượt mà kèm mốc `step_cues` (`start_sec`, `end_sec`)
  để hiệu ứng trên khung Video 16:9 xuất hiện khớp tuyệt đối với giọng giảng bài!
- `server.py` chỉ dùng Python stdlib gọi worker subprocess hoặc HTTP API -> không bao giờ lỗi khởi động.
"""

import argparse
import inspect
import json
import os
import platform
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import wave

from database import BASE_DIR, DATA_DIR, DB_LOCK, get_conn, now_iso
from interactive_lectures import (
    get_lecture_assets_dir,
    normalize_bio12_for_tts,
    resolve_upload_url_to_local_path,
)

VENV_VOICE_DIR = os.path.join(BASE_DIR, ".venv_voice")
VOICE_MODELS_DIR = os.path.join(DATA_DIR, "voice_models")
DEFAULT_VOICESTUDIO_URL = (os.environ.get("VOICESTUDIO_URL") or "http://127.0.0.1:3900").rstrip("/")
DEFAULT_VOICESTUDIO_KEY = (os.environ.get("VOICESTUDIO_API_KEY") or "").strip()

EDGE_VI_VOICES = [
    {
        "id": "vi-VN-NamMinhNeural",
        "name": "Nam Minh (Giọng Nam giảng bài chuẩn · Khuyến nghị)",
        "gender": "male",
        "engine": "edge_tts",
    },
    {
        "id": "vi-VN-HoaiMyNeural",
        "name": "Hoài My (Giọng Nữ giảng bài chuẩn · Tự nhiên)",
        "gender": "female",
        "engine": "edge_tts",
    },
]

# Trạng thái job chạy nền (lưu trong RAM để UI poll mỗi 1.5s)
_JOBS_LOCK = threading.Lock()
_SYNTH_JOBS = {}  # lecture_uid -> job_dict


def _find_voice_python() -> str:
    """Ưu tiên Python trong .venv_voice (tạo bởi setup_voice_3b.sh), fallback về sys.executable."""
    cand_unix = os.path.join(VENV_VOICE_DIR, "bin", "python3")
    cand_unix2 = os.path.join(VENV_VOICE_DIR, "bin", "python")
    for c in (cand_unix, cand_unix2):
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return sys.executable


def _probe_python_packages(py_bin: str) -> dict:
    """Kiểm tra nhanh trong subprocess xem edge_tts / vieneu / f5_tts / espeakng_loader / torch(mps) đã cài chưa."""
    probe_code = (
        "import importlib.util, json\n"
        "res = {\n"
        "  'edge_tts': bool(importlib.util.find_spec('edge_tts')),\n"
        "  'vieneu': bool(importlib.util.find_spec('vieneu')),\n"
        "  'f5_tts': bool(importlib.util.find_spec('f5_tts')),\n"
        "  'soundfile': bool(importlib.util.find_spec('soundfile')),\n"
        "  'espeakng_loader': bool(importlib.util.find_spec('espeakng_loader')),\n"
        "  'torch': bool(importlib.util.find_spec('torch')),\n"
        "  'mps': False,\n"
        "}\n"
        "if res['torch']:\n"
        "  try:\n"
        "    import torch\n"
        "    res['mps'] = bool(getattr(torch.backends, 'mps', None) and torch.backends.mps.is_available())\n"
        "  except Exception:\n"
        "    pass\n"
        "print(json.dumps(res))\n"
    )
    try:
        proc = subprocess.run(
            [py_bin, "-c", probe_code],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            last_line = proc.stdout.strip().splitlines()[-1]
            return json.loads(last_line)
    except Exception:
        pass
    return {
        "edge_tts": False,
        "vieneu": False,
        "f5_tts": False,
        "soundfile": False,
        "espeakng_loader": False,
        "torch": False,
        "mps": False,
    }


def probe_voicestudio_server(base_url: str = "", api_key: str = "") -> dict:
    """Kiểm tra ứng dụng debpalash/VoiceStudio (OmniVoice) đang chạy tại localhost:3900 hay không và lấy danh sách giọng."""
    url = (base_url or DEFAULT_VOICESTUDIO_URL).strip().rstrip("/")
    key = (api_key or DEFAULT_VOICESTUDIO_KEY).strip()
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"

    online = False
    voices = []

    # 1. Thử lấy danh sách giọng nói từ các endpoint phổ biến của VoiceStudio
    for ep in ("/v1/voices", "/voices", "/api/voices", "/v1/audio/voices"):
        try:
            req = urllib.request.Request(f"{url}{ep}", headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=2.0) as resp:
                if resp.status == 200:
                    online = True
                    raw = resp.read().decode("utf-8", errors="replace")
                    data = json.loads(raw)
                    items = (
                        data
                        if isinstance(data, list)
                        else (data.get("voices") or data.get("data") or data.get("items") or [])
                    )
                    if isinstance(items, list):
                        for item in items:
                            if isinstance(item, str) and item.strip():
                                voices.append({"id": item.strip(), "name": item.strip(), "language": "multi"})
                            elif isinstance(item, dict):
                                vid = str(item.get("id") or item.get("voice_id") or item.get("name") or "").strip()
                                vname = str(item.get("name") or item.get("display_name") or vid).strip()
                                vlang = str(item.get("language") or item.get("lang") or "multi").strip()
                                if vid:
                                    voices.append({"id": vid, "name": vname, "language": vlang})
                    break
        except Exception:
            continue

    # 2. Nếu chưa thấy endpoint voices, ping /openapi.json hoặc /health
    if not online:
        for ep in ("/openapi.json", "/health", "/system/health", "/v1/models"):
            try:
                req = urllib.request.Request(f"{url}{ep}", headers=headers, method="GET")
                with urllib.request.urlopen(req, timeout=1.8) as resp:
                    if 200 <= resp.status < 400:
                        online = True
                        break
            except Exception:
                continue

    if online and not voices:
        voices = [
            {"id": "default", "name": "Giọng mặc định VoiceStudio (OmniVoice Tiếng Việt)", "language": "vi"},
            {"id": "vietnamese", "name": "OmniVoice — Giọng Tiếng Việt chuẩn", "language": "vi"},
        ]

    return {
        "online": online,
        "url": url,
        "voices": voices,
        "repo_url": "https://github.com/debpalash/VoiceStudio",
    }


def check_3b_environment(voicestudio_url: str = "", voicestudio_api_key: str = "") -> dict:
    """Kiểm tra toàn bộ engine giọng nói Phương án C (VoiceStudio + Edge-TTS + VieNeu-TTS + F5-TTS)."""
    py_bin = _find_voice_python()
    using_venv = py_bin.startswith(VENV_VOICE_DIR)
    pkgs = _probe_python_packages(py_bin)

    # Cũng kiểm tra xem system Python hiện tại đã cài edge_tts chưa (tiện chạy trên Wasmer Edge / macOS!)
    edge_in_sys = False
    if not pkgs.get("edge_tts") and py_bin != sys.executable:
        sys_pkgs = _probe_python_packages(sys.executable)
        edge_in_sys = bool(sys_pkgs.get("edge_tts"))

    vs_info = probe_voicestudio_server(voicestudio_url, voicestudio_api_key)

    has_afconvert = bool(shutil.which("afconvert"))
    has_ffmpeg = bool(shutil.which("ffmpeg"))
    has_espeak = bool(
        shutil.which("espeak-ng") or shutil.which("espeak") or pkgs.get("espeakng_loader")
    )
    has_f5_cli = bool(
        shutil.which("f5-tts_infer-cli")
        or os.path.isfile(os.path.join(VENV_VOICE_DIR, "bin", "f5-tts_infer-cli"))
    )

    available_engines = []
    if vs_info["online"]:
        available_engines.append("voicestudio")
    if pkgs.get("edge_tts") or edge_in_sys:
        available_engines.append("edge_tts")
    if pkgs.get("vieneu"):
        available_engines.append("vieneu")
    if pkgs.get("f5_tts") or has_f5_cli:
        available_engines.append("f5_tts")

    recommended = available_engines[0] if available_engines else ""
    ready = len(available_engines) > 0

    return {
        "ready": ready,
        "available_engines": available_engines,
        "recommended_engine": recommended,
        "voicestudio": vs_info,
        "edge_voices": EDGE_VI_VOICES,
        "edge_python_bin": py_bin if pkgs.get("edge_tts") else (sys.executable if edge_in_sys else py_bin),
        "python_bin": py_bin,
        "using_venv": using_venv,
        "platform": platform.system(),
        "machine": platform.machine(),
        "apple_silicon": platform.system() == "Darwin" and platform.machine() == "arm64",
        "mps_available": bool(pkgs.get("mps")),
        "has_afconvert": has_afconvert,
        "has_ffmpeg": has_ffmpeg,
        "has_espeak": has_espeak,
        "setup_command": "cd \"/Users/bachanhtu/Desktop/APP-SINH HỌC 12\" && bash setup_voice_3b.sh",
    }


def split_vietnamese_for_tts(text: str, max_chars: int = 210) -> list:
    """Tách đoạn lời giảng dài thành từng câu ngắn (<= 210 ký tự) để TTS đọc tròn tiếng, không ngắt hụt."""
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    if not cleaned:
        return []
    raw_sentences = re.split(r"(?<=[\.\!\?\;\:])\s+", cleaned)
    chunks = []
    buf = ""
    for sent in raw_sentences:
        sent = sent.strip()
        if not sent:
            continue
        if len(sent) > max_chars:
            sub_parts = re.split(r"(?<=,)\s+", sent)
            for sp in sub_parts:
                sp = sp.strip()
                if not sp:
                    continue
                if len(buf) + len(sp) + 1 <= max_chars:
                    buf = (buf + " " + sp).strip()
                else:
                    if buf:
                        chunks.append(buf)
                    buf = sp
        else:
            if len(buf) + len(sent) + 1 <= max_chars:
                buf = (buf + " " + sent).strip()
            else:
                if buf:
                    chunks.append(buf)
                buf = sent
    if buf:
        chunks.append(buf)
    return chunks


# ---------------------- AUDIO DURATION, CONVERSION & STITCHING ----------------------

def get_wav_duration_sec(wav_path: str) -> float:
    try:
        with wave.open(wav_path, "rb") as wr:
            fr = wr.getframerate() or 24000
            return round(wr.getnframes() / float(fr), 3)
    except Exception:
        return 0.0


def _strip_id3_tags(mp3_bytes: bytes) -> bytes:
    """Loại bỏ ID3v2 header / ID3v1 tail để ghép khung MP3 liền mạch không tiếng lạch cạch."""
    data = mp3_bytes
    if len(data) > 10 and data[:3] == b"ID3":
        sz = (
            ((data[6] & 0x7F) << 21)
            | ((data[7] & 0x7F) << 14)
            | ((data[8] & 0x7F) << 7)
            | (data[9] & 0x7F)
        )
        data = data[10 + sz :]
    if len(data) > 128 and data[-128:-125] == b"TAG":
        data = data[:-128]
    return data


def get_mp3_duration_sec(mp3_path: str) -> float:
    """Đo chính xác thời lượng file MP3 thuần Python (MPEG-1 / MPEG-2 / MPEG-2.5 Layer III)."""
    try:
        with open(mp3_path, "rb") as f:
            raw = _strip_id3_tags(f.read())
    except Exception:
        return 0.0

    bitrates_m1_l3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
    bitrates_m2_l3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
    sr_table = {
        3: [44100, 48000, 32000],  # MPEG 1
        2: [22050, 24000, 16000],  # MPEG 2
        0: [11025, 12000, 8000],   # MPEG 2.5
    }

    total_sec = 0.0
    pos = 0
    n = len(raw)
    while pos + 4 <= n:
        if raw[pos] == 0xFF and (raw[pos + 1] & 0xE0) == 0xE0:
            ver = (raw[pos + 1] >> 3) & 0x03
            layer = (raw[pos + 1] >> 1) & 0x03
            br_idx = (raw[pos + 2] >> 4) & 0x0F
            sr_idx = (raw[pos + 2] >> 2) & 0x03
            pad = (raw[pos + 2] >> 1) & 0x01
            if ver in sr_table and layer == 1 and 0 < br_idx < 15 and sr_idx < 3:
                sr = sr_table[ver][sr_idx]
                br_kbps = bitrates_m1_l3[br_idx] if ver == 3 else bitrates_m2_l3[br_idx]
                if br_kbps > 0 and sr > 0:
                    samples = 1152 if ver == 3 else 576
                    frame_len = int((samples // 8) * (br_kbps * 1000) / sr) + pad
                    if frame_len >= 4 and pos + frame_len <= n:
                        total_sec += samples / float(sr)
                        pos += frame_len
                        continue
        pos += 1
    return round(total_sec, 3)


def convert_audio_to_wav_24k(src_path: str, dst_wav_path: str, max_seconds: float = 0.0) -> str:
    """Chuyển tệp âm thanh sang WAV 24kHz mono 16-bit bằng afconvert (macOS) hoặc ffmpeg."""
    if shutil.which("ffmpeg"):
        cmd = ["ffmpeg", "-y", "-i", src_path, "-ac", "1", "-ar", "24000", "-sample_fmt", "s16"]
        if max_seconds and max_seconds > 0:
            cmd.extend(["-t", str(max_seconds)])
        cmd.append(dst_wav_path)
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0 and os.path.isfile(dst_wav_path):
            return dst_wav_path

    if shutil.which("afconvert"):
        cmd = ["afconvert", "-f", "WAVE", "-d", "LEI16@24000", "-c", "1", src_path, dst_wav_path]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0 and os.path.isfile(dst_wav_path):
            if max_seconds and max_seconds > 0:
                _trim_wav_in_place(dst_wav_path, max_seconds)
            return dst_wav_path

    if src_path.lower().endswith(".wav"):
        shutil.copy2(src_path, dst_wav_path)
        if max_seconds and max_seconds > 0:
            _trim_wav_in_place(dst_wav_path, max_seconds)
        return dst_wav_path

    raise RuntimeError(
        "Không tìm thấy công cụ chuyển đổi âm thanh (afconvert/ffmpeg). Vui lòng cài ffmpeg hoặc dùng tệp .wav."
    )


def _trim_wav_in_place(wav_path: str, max_seconds: float):
    try:
        with wave.open(wav_path, "rb") as wr:
            params = wr.getparams()
            max_frames = int(params.framerate * max_seconds)
            if params.nframes <= max_frames:
                return
            frames = wr.readframes(max_frames)
        tmp = wav_path + ".trim.wav"
        with wave.open(tmp, "wb") as ww:
            ww.setparams(params)
            ww.writeframes(frames)
        os.replace(tmp, wav_path)
    except Exception:
        pass


def compress_wav_for_web(src_wav_path: str, out_base_no_ext: str) -> str:
    """Nén WAV sang .m4a (AAC 64kbps qua afconvert macOS) hoặc .mp3 (ffmpeg) cho web siêu nhẹ."""
    if shutil.which("afconvert"):
        m4a_path = out_base_no_ext + ".m4a"
        proc = subprocess.run(
            ["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", src_wav_path, m4a_path],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and os.path.isfile(m4a_path) and os.path.getsize(m4a_path) > 512:
            return m4a_path

    if shutil.which("ffmpeg"):
        mp3_path = out_base_no_ext + ".mp3"
        proc = subprocess.run(
            ["ffmpeg", "-y", "-i", src_wav_path, "-codec:a", "libmp3lame", "-b:a", "64k", mp3_path],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and os.path.isfile(mp3_path) and os.path.getsize(mp3_path) > 512:
            return mp3_path

    wav_out = out_base_no_ext + ".wav"
    shutil.copy2(src_wav_path, wav_out)
    return wav_out


def _concat_wav_files(wav_paths: list, out_wav: str, silence_sec: float = 0.25) -> float:
    """Ghép nhiều đoạn WAV cùng định dạng kèm khoảng nghỉ tự nhiên; trả về tổng thời lượng giây."""
    valid = [p for p in wav_paths if p and os.path.isfile(p) and os.path.getsize(p) > 44]
    if not valid:
        raise RuntimeError("Không có đoạn âm thanh hợp lệ nào được tổng hợp.")
    if len(valid) == 1:
        shutil.copy2(valid[0], out_wav)
        return get_wav_duration_sec(out_wav)

    with wave.open(valid[0], "rb") as w0:
        nch = w0.getnchannels()
        sw = w0.getsampwidth()
        fr = w0.getframerate()

    silence_frames = b"\x00" * (int(fr * silence_sec) * nch * sw)
    with wave.open(out_wav, "wb") as wout:
        wout.setnchannels(nch)
        wout.setsampwidth(sw)
        wout.setframerate(fr)
        for i, vp in enumerate(valid):
            with wave.open(vp, "rb") as wi:
                if wi.getnchannels() == nch and wi.getsampwidth() == sw and wi.getframerate() == fr:
                    wout.writeframes(wi.readframes(wi.getnframes()))
                    if i < len(valid) - 1 and silence_frames:
                        wout.writeframes(silence_frames)
    return get_wav_duration_sec(out_wav)


def _concat_mp3_files(mp3_paths: list, out_mp3: str) -> float:
    """Ghép các tệp MP3 cùng chuẩn (Edge-TTS) không cần ffmpeg; trả về tổng thời lượng giây."""
    buf = bytearray()
    for p in mp3_paths:
        if p and os.path.isfile(p):
            with open(p, "rb") as f:
                buf.extend(_strip_id3_tags(f.read()))
    if not buf:
        raise RuntimeError("Không có tệp MP3 hợp lệ để ghép.")
    with open(out_mp3, "wb") as fw:
        fw.write(bytes(buf))
    return get_mp3_duration_sec(out_mp3)


# ---------------------- BACKGROUND JOB ORCHESTRATOR (IN SERVER.PY) ----------------------

def get_synthesis_job_status(lecture_uid: str) -> dict:
    with _JOBS_LOCK:
        job = _SYNTH_JOBS.get(lecture_uid)
        return dict(job) if job else {
            "lecture_uid": lecture_uid,
            "status": "idle",
            "progress_pct": 0,
            "completed_count": 0,
            "total_count": 0,
            "current_slide": 0,
            "engine": "",
            "voice_name": "",
            "message": "",
            "errors": [],
        }


def _engine_display_name(engine: str, voice_id: str = "", vp_name: str = "") -> str:
    if engine == "voicestudio":
        return f"VoiceStudio ({voice_id or 'OmniVoice'})"
    if engine == "edge_tts":
        v = next((x["name"] for x in EDGE_VI_VOICES if x["id"] == voice_id), voice_id or "Nam Minh")
        return f"Giọng Việt chuẩn ({v})"
    if engine == "vieneu":
        return f"VieNeu-TTS ({vp_name or 'Giọng Thầy'})"
    if engine == "f5_tts":
        return f"F5-TTS ({vp_name or 'Giọng Thầy'})"
    return engine


def start_lecture_voice_synthesis(
    lecture_uid: str,
    profile_uid: str = "",
    slide_index=None,
    engine: str = "auto",
    voice_id: str = "",
    voicestudio_url: str = "",
    voicestudio_api_key: str = "",
    speech_rate: str = "+0%",
    force_regenerate: bool = False,
) -> tuple:
    """Khởi chạy tiến trình lồng tiếng đồng nhất theo từng hiệu ứng PowerPoint (Phương án C)."""
    env = check_3b_environment(voicestudio_url, voicestudio_api_key)
    if not env["ready"]:
        return 400, {
            "error": (
                "Chưa có công cụ tạo giọng nói nào sẵn sàng. Thầy hãy mở ứng dụng VoiceStudio (localhost:3900) "
                "HOẶC chạy lệnh cài nhanh trong Terminal: bash setup_voice_3b.sh (cài sẵn Edge-TTS tiếng Việt chuẩn + VieNeu-TTS)."
            ),
            "needs_setup": True,
            "setup_command": env["setup_command"],
            "env": env,
        }

    req_eng = (engine or "auto").strip().lower()
    if req_eng in env["available_engines"]:
        chosen_engine = req_eng
    elif req_eng == "auto":
        chosen_engine = env["recommended_engine"]
    else:
        return 400, {
            "error": (
                f"Engine '{req_eng}' hiện chưa sẵn sàng trên máy "
                f"(các engine đang sẵn sàng: {', '.join(env['available_engines'])})."
            ),
            "env": env,
        }

    with _JOBS_LOCK:
        cur = _SYNTH_JOBS.get(lecture_uid)
        if cur and cur.get("status") in ("starting", "running"):
            return 409, {
                "error": "Bài giảng này đang trong quá trình tạo giọng nói. Vui lòng đợi hoàn tất.",
                "job": dict(cur),
            }

    # Đọc dữ liệu bài giảng & hồ sơ giọng nói (nếu dùng engine nhân bản giọng)
    conn = get_conn()
    ref_audio_path = ""
    ref_transcript = ""
    vp_name = ""
    vp_uid_final = ""
    try:
        lrow = conn.execute(
            "SELECT lecture_uid, title, slides_json, voice_profile_uid FROM interactive_lectures WHERE lecture_uid = ?",
            (lecture_uid,),
        ).fetchone()
        if not lrow:
            return 404, {"error": "Không tìm thấy bài giảng tương tác."}
        slides = json.loads(lrow["slides_json"] or "[]")

        if chosen_engine in ("vieneu", "f5_tts"):
            target_vp_uid = (profile_uid or lrow["voice_profile_uid"] or "").strip()
            vrow = (
                conn.execute("SELECT * FROM teacher_voice_profiles WHERE profile_uid = ?", (target_vp_uid,)).fetchone()
                if target_vp_uid
                else None
            )
            if not vrow:
                vrow = conn.execute(
                    "SELECT * FROM teacher_voice_profiles ORDER BY is_default DESC, id ASC LIMIT 1"
                ).fetchone()
            if not vrow:
                return 400, {
                    "error": "Engine nhân bản giọng 3B cần có 1 bản thu âm mẫu giọng nói của Thầy. Hoặc Thầy hãy chọn VoiceStudio / Giọng Việt chuẩn (Edge-TTS)."
                }
            ref_audio_path = vrow["local_path"] or resolve_upload_url_to_local_path(vrow["audio_url"])
            if not ref_audio_path or not os.path.isfile(ref_audio_path):
                return 400, {
                    "error": f"Không tìm thấy tệp âm thanh gốc của mẫu giọng '{vrow['name']}' trên ổ đĩa."
                }
            ref_transcript = str(vrow["transcript"] or "").strip()
            vp_name = str(vrow["name"] or "Giọng Thầy")
            vp_uid_final = str(vrow["profile_uid"])
    finally:
        conn.close()

    # Chuẩn bị danh sách slide + các bước hiệu ứng (timeline_steps) cần tổng hợp giọng
    tasks = []
    for idx, sl in enumerate(slides):
        if sl.get("hidden"):
            continue
        if slide_index is not None and idx != int(slide_index):
            continue
        if slide_index is None and not force_regenerate and sl.get("audio_url"):
            continue

        raw_steps = sl.get("timeline_steps") if isinstance(sl.get("timeline_steps"), list) else []
        step_items = []
        for st_obj in raw_steps:
            if not isinstance(st_obj, dict):
                continue
            sc = str(st_obj.get("script") or "").strip()
            tt = str(st_obj.get("tts_text") or "").strip() or normalize_bio12_for_tts(sc)
            step_items.append(
                {
                    "step": int(st_obj.get("step", len(step_items))),
                    "script": sc,
                    "tts_text": tt,
                }
            )

        if not step_items:
            nar = str(sl.get("narration_script") or "").strip()
            tt = str(sl.get("tts_text") or "").strip() or normalize_bio12_for_tts(nar)
            if tt:
                step_items.append({"step": 0, "script": nar, "tts_text": tt})

        if not any(it.get("tts_text") for it in step_items):
            continue
        tasks.append({"slide_index": idx, "steps": step_items})

    if not tasks:
        return 200, {
            "ok": True,
            "already_done": True,
            "message": "Tất cả các slide đều đã có giọng đọc đồng nhất (bật tuỳ chọn 'Tạo lại toàn bộ' nếu muốn ghi đè giọng mới).",
            "job": get_synthesis_job_status(lecture_uid),
        }

    chosen_voice_id = (voice_id or "").strip()
    if chosen_engine == "edge_tts" and not chosen_voice_id:
        chosen_voice_id = EDGE_VI_VOICES[0]["id"]
    elif chosen_engine == "voicestudio" and not chosen_voice_id:
        vs_voices = (env.get("voicestudio") or {}).get("voices") or []
        chosen_voice_id = vs_voices[0]["id"] if vs_voices else "default"

    voice_display = _engine_display_name(chosen_engine, chosen_voice_id, vp_name)
    job_state = {
        "lecture_uid": lecture_uid,
        "status": "starting",
        "progress_pct": 2,
        "completed_count": 0,
        "total_count": len(tasks),
        "current_slide": tasks[0]["slide_index"] + 1,
        "engine": chosen_engine,
        "voice_name": voice_display,
        "started_at": now_iso(),
        "updated_at": now_iso(),
        "message": f"Đang khởi chạy {voice_display} cho {len(tasks)} slide...",
        "errors": [],
    }
    with _JOBS_LOCK:
        _SYNTH_JOBS[lecture_uid] = job_state

    assets_dir = get_lecture_assets_dir(lecture_uid)
    job_payload = {
        "lecture_uid": lecture_uid,
        "engine": chosen_engine,
        "voice_id": chosen_voice_id,
        "voicestudio_url": (voicestudio_url or DEFAULT_VOICESTUDIO_URL).strip().rstrip("/"),
        "voicestudio_api_key": (voicestudio_api_key or DEFAULT_VOICESTUDIO_KEY).strip(),
        "speech_rate": speech_rate or "+0%",
        "ref_audio": ref_audio_path,
        "ref_text": ref_transcript,
        "assets_dir": assets_dir,
        "tasks": tasks,
    }

    worker_py = (
        env["edge_python_bin"]
        if chosen_engine == "edge_tts"
        else (sys.executable if chosen_engine == "voicestudio" else env["python_bin"])
    )

    def _bg_runner():
        tmp_manifest = ""
        try:
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
                json.dump(job_payload, tf, ensure_ascii=False)
                tmp_manifest = tf.name

            script_path = os.path.abspath(__file__)
            cmd = [worker_py, "-u", script_path, "--worker-manifest", tmp_manifest]

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )

            stderr_lines = []

            def _drain_stderr():
                try:
                    for ln in proc.stderr:
                        stderr_lines.append(ln.rstrip())
                        if len(stderr_lines) > 80:
                            stderr_lines.pop(0)
                except Exception:
                    pass

            t_err = threading.Thread(target=_drain_stderr, daemon=True)
            t_err.start()

            completed = 0
            errors = []

            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue

                etype = ev.get("event")
                if etype == "status":
                    with _JOBS_LOCK:
                        j = _SYNTH_JOBS.get(lecture_uid)
                        if j:
                            j["status"] = "running"
                            j["message"] = ev.get("message") or j["message"]
                            j["updated_at"] = now_iso()
                elif etype == "slide_start":
                    s_idx = int(ev.get("slide_index", 0))
                    with _JOBS_LOCK:
                        j = _SYNTH_JOBS.get(lecture_uid)
                        if j:
                            j["status"] = "running"
                            j["current_slide"] = s_idx + 1
                            j["message"] = f"Đang xuất giọng & đồng bộ hiệu ứng Slide {s_idx + 1} ({completed + 1}/{len(tasks)})..."
                            j["updated_at"] = now_iso()
                elif etype == "slide_done":
                    s_idx = int(ev.get("slide_index", 0))
                    aud_url = str(ev.get("audio_url") or "")
                    aud_dur = float(ev.get("audio_duration_sec") or 0.0)
                    cues = ev.get("step_cues") if isinstance(ev.get("step_cues"), list) else None
                    completed += 1
                    if aud_url:
                        with DB_LOCK:
                            c2 = get_conn()
                            try:
                                r2 = c2.execute(
                                    "SELECT slides_json FROM interactive_lectures WHERE lecture_uid = ?",
                                    (lecture_uid,),
                                ).fetchone()
                                if r2:
                                    s_list = json.loads(r2["slides_json"] or "[]")
                                    if 0 <= s_idx < len(s_list):
                                        s_list[s_idx]["audio_url"] = aud_url
                                        s_list[s_idx]["audio_source"] = (
                                            chosen_engine
                                            if chosen_engine in ("voicestudio", "edge_tts")
                                            else f"voice_3b_{chosen_engine}"
                                        )
                                        if aud_dur > 0:
                                            s_list[s_idx]["audio_duration_sec"] = round(aud_dur, 2)
                                            s_list[s_idx]["estimated_seconds"] = max(3, int(round(aud_dur)))
                                        if cues:
                                            s_list[s_idx]["step_cues"] = cues
                                        ready_cnt = sum(1 for x in s_list if x.get("audio_url"))
                                        c2.execute(
                                            """
                                            UPDATE interactive_lectures
                                            SET slides_json = ?, audio_ready_count = ?, voice_profile_uid = ?, updated_at = ?
                                            WHERE lecture_uid = ?
                                            """,
                                            (
                                                json.dumps(s_list, ensure_ascii=False),
                                                ready_cnt,
                                                vp_uid_final or chosen_voice_id,
                                                now_iso(),
                                                lecture_uid,
                                            ),
                                        )
                                        c2.commit()
                            finally:
                                c2.close()

                    pct = min(99, int(round((completed * 100.0) / max(1, len(tasks)))))
                    with _JOBS_LOCK:
                        j = _SYNTH_JOBS.get(lecture_uid)
                        if j:
                            j["completed_count"] = completed
                            j["progress_pct"] = pct
                            j["message"] = f"Đã đồng bộ giọng & hiệu ứng Slide {s_idx + 1} ({completed}/{len(tasks)} slide)"
                            j["updated_at"] = now_iso()
                elif etype == "slide_error":
                    s_idx = int(ev.get("slide_index", 0))
                    err_msg = str(ev.get("error") or "Lỗi tổng hợp slide")
                    errors.append(f"Slide {s_idx + 1}: {err_msg}")
                    with _JOBS_LOCK:
                        j = _SYNTH_JOBS.get(lecture_uid)
                        if j:
                            j["errors"] = list(errors)
                            j["updated_at"] = now_iso()

            rc = proc.wait()
            t_err.join(timeout=2.0)

            with _JOBS_LOCK:
                j = _SYNTH_JOBS.get(lecture_uid)
                if j:
                    if rc == 0 and completed > 0:
                        j["status"] = "done"
                        j["progress_pct"] = 100
                        j["completed_count"] = completed
                        j["message"] = (
                            f"✓ Hoàn tất lồng tiếng đồng nhất ({voice_display}) cho {completed}/{len(tasks)} slide!"
                            + (f" ({len(errors)} slide gặp lỗi)" if errors else "")
                        )
                    else:
                        j["status"] = "error"
                        tail = " | ".join(stderr_lines[-4:]) if stderr_lines else ""
                        if tail and tail not in errors:
                            errors.append(tail)
                        j["errors"] = list(errors)
                        j["message"] = errors[-1] if errors else "Quá trình tạo giọng nói gặp lỗi."
                    j["updated_at"] = now_iso()
        except Exception as exc:
            with _JOBS_LOCK:
                j = _SYNTH_JOBS.get(lecture_uid)
                if j:
                    j["status"] = "error"
                    j["errors"] = list(j.get("errors") or []) + [str(exc)]
                    j["message"] = f"Lỗi khởi chạy bộ tạo giọng: {exc}"
                    j["updated_at"] = now_iso()
        finally:
            if tmp_manifest and os.path.isfile(tmp_manifest):
                try:
                    os.remove(tmp_manifest)
                except OSError:
                    pass

    threading.Thread(target=_bg_runner, name=f"tts-{lecture_uid}", daemon=True).start()
    return 202, {
        "ok": True,
        "job": dict(job_state),
        "message": f"Đã bắt đầu tạo giọng đồng nhất ({voice_display}) cho {len(tasks)} slide!",
    }


# ---------------------- WORKER PROCESS (RUNS SUBPROCESS) ----------------------

def _emit_event(obj: dict):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _bootstrap_bundled_espeak():
    """Tự động nạp thư viện espeak-ng đi kèm gói espeakng-loader (chạy mượt trên macOS không cần Homebrew)."""
    try:
        import espeakng_loader

        lib_p = espeakng_loader.get_library_path() if hasattr(espeakng_loader, "get_library_path") else ""
        data_p = espeakng_loader.get_data_path() if hasattr(espeakng_loader, "get_data_path") else ""
        if lib_p and os.path.isfile(lib_p):
            os.environ.setdefault("PHONEMIZER_ESPEAK_LIBRARY", lib_p)
        if data_p and os.path.isdir(data_p):
            os.environ.setdefault("ESPEAK_DATA_PATH", data_p)
        if hasattr(espeakng_loader, "make_library_available"):
            try:
                espeakng_loader.make_library_available()
            except Exception:
                pass
        try:
            from phonemizer.backend.espeak.wrapper import EspeakWrapper

            if lib_p and hasattr(EspeakWrapper, "set_library"):
                EspeakWrapper.set_library(lib_p)
            if data_p and hasattr(EspeakWrapper, "set_data_path"):
                EspeakWrapper.set_data_path(data_p)
        except Exception:
            pass
    except Exception:
        pass


class _VoiceStudioSynthesizer:
    """Gọi trực tiếp API cục bộ của debpalash/VoiceStudio (OmniVoice) tại http://localhost:3900/v1/audio/speech."""

    output_format = "wav"

    def __init__(self, base_url: str, api_key: str, voice_id: str):
        self.base_url = (base_url or DEFAULT_VOICESTUDIO_URL).rstrip("/")
        self.api_key = (api_key or "").strip()
        self.voice_id = (voice_id or "default").strip()
        _emit_event({"event": "status", "message": f"Đang kết nối VoiceStudio ({self.base_url}) · Giọng: {self.voice_id}..."})

    def synth_chunk(self, text: str, out_wav: str):
        endpoint = f"{self.base_url}/v1/audio/speech"
        payload = json.dumps(
            {
                "model": "omnivoice",
                "voice": self.voice_id,
                "input": text,
                "language": "vi",
                "response_format": "wav",
            },
            ensure_ascii=False,
        ).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                audio_bytes = resp.read()
        except urllib.error.HTTPError as he:
            err_body = he.read().decode("utf-8", errors="replace")[:260]
            raise RuntimeError(f"VoiceStudio HTTP {he.code}: {err_body}")
        except Exception as exc:
            raise RuntimeError(f"Không kết nối được VoiceStudio tại {endpoint}: {exc}")

        if not audio_bytes or len(audio_bytes) < 256:
            raise RuntimeError("VoiceStudio trả về dữ liệu âm thanh trống.")

        tmp_raw = out_wav + ".vs_raw"
        with open(tmp_raw, "wb") as fw:
            fw.write(audio_bytes)
        if audio_bytes[:4] == b"RIFF":
            try:
                convert_audio_to_wav_24k(tmp_raw, out_wav)
            except Exception:
                shutil.copy2(tmp_raw, out_wav)
        else:
            convert_audio_to_wav_24k(tmp_raw, out_wav)
        try:
            os.remove(tmp_raw)
        except OSError:
            pass


class _EdgeViSynthesizer:
    """Giọng tiếng Việt chuẩn đồng nhất miễn phí (Microsoft Neural via edge-tts) cho mọi thiết bị."""

    def __init__(self, voice_id: str, speech_rate: str = "+0%"):
        import asyncio
        import edge_tts

        self._asyncio = asyncio
        self._edge_tts = edge_tts
        self.voice_id = voice_id or "vi-VN-NamMinhNeural"
        self.speech_rate = speech_rate or "+0%"
        self.can_convert_wav = bool(shutil.which("afconvert") or shutil.which("ffmpeg"))
        self.output_format = "wav" if self.can_convert_wav else "mp3"
        _emit_event({"event": "status", "message": f"Đang tạo giọng tiếng Việt chuẩn ({self.voice_id})..."})

    def synth_chunk(self, text: str, out_path: str):
        mp3_tmp = out_path if self.output_format == "mp3" else (out_path + ".edge.mp3")

        async def _run():
            comm = self._edge_tts.Communicate(text, self.voice_id, rate=self.speech_rate)
            await comm.save(mp3_tmp)

        self._asyncio.run(_run())
        if not os.path.isfile(mp3_tmp) or os.path.getsize(mp3_tmp) < 128:
            raise RuntimeError("Edge-TTS không tạo được âm thanh cho đoạn văn bản này.")
        if self.output_format == "wav":
            convert_audio_to_wav_24k(mp3_tmp, out_path)
            try:
                os.remove(mp3_tmp)
            except OSError:
                pass


class _VieNeuSynthesizer:
    output_format = "wav"

    def __init__(self, ref_wav_path: str, ref_text: str):
        _bootstrap_bundled_espeak()
        import soundfile as sf
        from vieneu import Vieneu

        self._sf = sf
        self.ref_wav_path = ref_wav_path
        self.ref_text = ref_text

        _emit_event({"event": "status", "message": "Đang nạp mô hình VieNeu-TTS tiếng Việt..."})
        init_sig = inspect.signature(Vieneu.__init__)
        init_kwargs = {}
        if "backbone_device" in init_sig.parameters:
            try:
                import torch
                dev = "mps" if (getattr(torch.backends, "mps", None) and torch.backends.mps.is_available()) else "cpu"
            except Exception:
                dev = "cpu"
            init_kwargs["backbone_device"] = dev
            if "codec_device" in init_sig.parameters:
                init_kwargs["codec_device"] = "cpu"

        self.tts = Vieneu(**init_kwargs)
        self.infer_sig = inspect.signature(self.tts.infer)
        self.encoded_ref = None
        if hasattr(self.tts, "encode_reference"):
            try:
                self.encoded_ref = self.tts.encode_reference(ref_wav_path)
            except Exception:
                self.encoded_ref = None

    def synth_chunk(self, text: str, out_wav: str):
        params = self.infer_sig.parameters
        kwargs = {"text": text}
        if self.encoded_ref is not None and "ref_codes" in params:
            kwargs["ref_codes"] = self.encoded_ref
            if "ref_text" in params and self.ref_text:
                kwargs["ref_text"] = self.ref_text
        elif "ref_audio" in params:
            kwargs["ref_audio"] = self.ref_wav_path
            if "ref_text" in params and self.ref_text:
                kwargs["ref_text"] = self.ref_text
        elif "voice" in params:
            kwargs["voice"] = self.ref_wav_path

        audio = self.tts.infer(**kwargs)
        sr = getattr(self.tts, "sample_rate", 24000) or 24000
        if isinstance(audio, tuple) and len(audio) >= 2:
            audio, sr = audio[0], int(audio[1])
        if hasattr(self.tts, "save"):
            self.tts.save(audio, out_wav)
        else:
            self._sf.write(out_wav, audio, sr)


class _F5ViSynthesizer:
    output_format = "wav"

    def __init__(self, ref_wav_path: str, ref_text: str):
        self.ref_wav_path = ref_wav_path
        self.ref_text = ref_text or ""
        self.api_model = None
        self.cli_bin = shutil.which("f5-tts_infer-cli") or os.path.join(VENV_VOICE_DIR, "bin", "f5-tts_infer-cli")
        self.ckpt_path = ""
        self.vocab_path = ""

        os.makedirs(VOICE_MODELS_DIR, exist_ok=True)
        repo_id = os.environ.get("F5_VI_MODEL_REPO", "hynt/F5-TTS-Vietnamese-ViVoice")
        _emit_event({"event": "status", "message": f"Đang kiểm tra / tải trọng số F5-TTS-Vietnamese ({repo_id})..."})

        try:
            from huggingface_hub import hf_hub_download

            for vname in ("vocab.txt", "config.json"):
                try:
                    vp = hf_hub_download(
                        repo_id=repo_id, filename=vname, local_dir=os.path.join(VOICE_MODELS_DIR, "f5_vi")
                    )
                    if vname == "vocab.txt":
                        self.vocab_path = vp
                        break
                except Exception:
                    continue
            for cname in ("model_last.pt", "model_1200000.pt", "model_1000000.pt", "model.safetensors"):
                try:
                    self.ckpt_path = hf_hub_download(
                        repo_id=repo_id, filename=cname, local_dir=os.path.join(VOICE_MODELS_DIR, "f5_vi")
                    )
                    break
                except Exception:
                    continue
        except Exception:
            pass

        try:
            from f5_tts.api import F5TTS

            kw = {}
            if self.ckpt_path:
                kw["ckpt_file"] = self.ckpt_path
            if self.vocab_path and self.vocab_path.endswith(".txt"):
                kw["vocab_file"] = self.vocab_path
            self.api_model = F5TTS(**kw)
        except Exception:
            self.api_model = None

    def synth_chunk(self, text: str, out_wav: str):
        if self.api_model is not None:
            self.api_model.infer(
                ref_file=self.ref_wav_path,
                ref_text=self.ref_text,
                gen_text=text,
                file_wave=out_wav,
            )
            return
        if self.cli_bin and os.path.isfile(self.cli_bin):
            out_dir = os.path.dirname(out_wav)
            out_name = os.path.basename(out_wav)
            cmd = [
                self.cli_bin,
                "--model",
                "F5TTS_Base",
                "--ref_audio",
                self.ref_wav_path,
                "--ref_text",
                self.ref_text,
                "--gen_text",
                text,
                "--output_dir",
                out_dir,
                "--output_file",
                out_name,
            ]
            if self.ckpt_path:
                cmd.extend(["--ckpt_file", self.ckpt_path])
            if self.vocab_path and self.vocab_path.endswith(".txt"):
                cmd.extend(["--vocab_file", self.vocab_path])
            proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
            if proc.returncode != 0 or not os.path.isfile(out_wav):
                raise RuntimeError(proc.stderr.strip()[-300:] or "f5-tts_infer-cli thất bại.")
            return
        raise RuntimeError("Chưa cài đặt f5-tts trong môi trường .venv_voice.")


def _run_worker_manifest(manifest_path: str) -> int:
    with open(manifest_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    lecture_uid = cfg["lecture_uid"]
    engine = cfg["engine"]
    voice_id = cfg.get("voice_id") or ""
    vs_url = cfg.get("voicestudio_url") or DEFAULT_VOICESTUDIO_URL
    vs_key = cfg.get("voicestudio_api_key") or ""
    speech_rate = cfg.get("speech_rate") or "+0%"
    ref_audio = cfg.get("ref_audio") or ""
    ref_text = cfg.get("ref_text") or ""
    assets_dir = cfg["assets_dir"]
    tasks = cfg.get("tasks") or []

    os.makedirs(assets_dir, exist_ok=True)
    work_tmp = tempfile.mkdtemp(prefix="sh12_voice_")
    try:
        if engine == "voicestudio":
            synth = _VoiceStudioSynthesizer(vs_url, vs_key, voice_id)
        elif engine == "edge_tts":
            synth = _EdgeViSynthesizer(voice_id, speech_rate)
        elif engine == "vieneu":
            _emit_event({"event": "status", "message": "Đang chuẩn hoá bản thu âm giọng Thầy (24kHz mono WAV)..."})
            ref_wav = os.path.join(work_tmp, "ref_24k.wav")
            convert_audio_to_wav_24k(ref_audio, ref_wav, max_seconds=14.5)
            synth = _VieNeuSynthesizer(ref_wav, ref_text)
        elif engine == "f5_tts":
            _emit_event({"event": "status", "message": "Đang chuẩn hoá bản thu âm giọng Thầy (24kHz mono WAV)..."})
            ref_wav = os.path.join(work_tmp, "ref_24k.wav")
            convert_audio_to_wav_24k(ref_audio, ref_wav, max_seconds=17.5)
            synth = _F5ViSynthesizer(ref_wav, ref_text)
        else:
            raise RuntimeError(f"Engine không được hỗ trợ: {engine}")

        is_mp3_mode = getattr(synth, "output_format", "wav") == "mp3"
        step_pause_sec = 0.0 if is_mp3_mode else 0.35
        chunk_max = 380 if engine in ("edge_tts", "voicestudio") else 200

        ok_cnt = 0
        for t in tasks:
            s_idx = int(t["slide_index"])
            steps = t.get("steps") or []
            _emit_event({"event": "slide_start", "slide_index": s_idx})
            try:
                step_audio_files = []
                step_cues = []
                cursor_sec = 0.0

                for st_obj in steps:
                    st_num = int(st_obj.get("step", 0))
                    sc_txt = str(st_obj.get("script") or "").strip()
                    tts_txt = str(st_obj.get("tts_text") or "").strip()
                    if not tts_txt:
                        # Hiệu ứng không có chữ (VD chỉ hiện ảnh trang trí) -> vẫn giữ mốc thời gian mượt
                        step_cues.append(
                            {
                                "step": st_num,
                                "start_sec": round(cursor_sec, 3),
                                "end_sec": round(cursor_sec + 0.5, 3),
                                "text": sc_txt,
                            }
                        )
                        continue

                    chunks = split_vietnamese_for_tts(tts_txt, max_chars=chunk_max)
                    if not chunks:
                        continue

                    ext = ".mp3" if is_mp3_mode else ".wav"
                    chunk_files = []
                    for ci, ch in enumerate(chunks):
                        c_path = os.path.join(work_tmp, f"s{s_idx}_st{st_num}_c{ci}{ext}")
                        synth.synth_chunk(ch, c_path)
                        chunk_files.append(c_path)

                    st_merged = os.path.join(work_tmp, f"s{s_idx}_st{st_num}_merged{ext}")
                    if is_mp3_mode:
                        st_dur = _concat_mp3_files(chunk_files, st_merged)
                    else:
                        st_dur = _concat_wav_files(chunk_files, st_merged, silence_sec=0.18)

                    step_audio_files.append(st_merged)
                    step_cues.append(
                        {
                            "step": st_num,
                            "start_sec": round(cursor_sec, 3),
                            "end_sec": round(cursor_sec + st_dur, 3),
                            "text": sc_txt,
                        }
                    )
                    cursor_sec += st_dur + step_pause_sec

                if not step_audio_files:
                    continue

                stamp = secrets.token_hex(4)
                out_base = os.path.join(assets_dir, f"slide_{s_idx + 1}_{engine}_{stamp}")
                if is_mp3_mode:
                    final_file = out_base + ".mp3"
                    total_dur = _concat_mp3_files(step_audio_files, final_file)
                else:
                    slide_merged_wav = os.path.join(work_tmp, f"s{s_idx}_full.wav")
                    total_dur = _concat_wav_files(step_audio_files, slide_merged_wav, silence_sec=step_pause_sec)
                    final_file = compress_wav_for_web(slide_merged_wav, out_base)

                web_url = f"/uploads/lectures/{lecture_uid}/{os.path.basename(final_file)}"
                ok_cnt += 1
                _emit_event(
                    {
                        "event": "slide_done",
                        "slide_index": s_idx,
                        "audio_url": web_url,
                        "audio_duration_sec": round(total_dur, 3),
                        "step_cues": step_cues,
                    }
                )
            except Exception as exc:
                _emit_event({"event": "slide_error", "slide_index": s_idx, "error": str(exc)})

        return 0 if ok_cnt > 0 else 1
    finally:
        try:
            shutil.rmtree(work_tmp)
        except Exception:
            pass


def main():
    parser = argparse.ArgumentParser(description="SinhHoc12 Method C Unified Voice Engine")
    parser.add_argument("--check", action="store_true", help="Kiểm tra tất cả engine giọng nói (Phương án C)")
    parser.add_argument("--worker-manifest", help="Chạy worker tổng hợp giọng theo manifest JSON")
    parser.add_argument("--lecture", help="Chạy tổng hợp trực tiếp từ CLI cho 1 lecture_uid")
    parser.add_argument("--engine", default="auto", choices=["auto", "voicestudio", "edge_tts", "vieneu", "f5_tts"])
    parser.add_argument("--voice", default="", help="ID giọng nói (VD: vi-VN-NamMinhNeural hoặc voice ID trong VoiceStudio)")
    parser.add_argument("--force", action="store_true", help="Ghi đè lại các slide đã có âm thanh")
    args = parser.parse_args()

    if args.check:
        print(json.dumps(check_3b_environment(), ensure_ascii=False, indent=2))
        return

    if args.worker_manifest:
        sys.exit(_run_worker_manifest(args.worker_manifest))

    if args.lecture:
        code, res = start_lecture_voice_synthesis(
            args.lecture, engine=args.engine, voice_id=args.voice, force_regenerate=args.force
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        if code == 202:
            while True:
                st = get_synthesis_job_status(args.lecture)
                print(f"[{st['progress_pct']:3d}%] {st['message']}")
                if st["status"] in ("done", "error", "idle"):
                    break
                time.sleep(2.0)


if __name__ == "__main__":
    main()
