#!/usr/bin/env python3
"""
Bộ tổng hợp lồng tiếng giọng Thầy Offline miễn phí trên macOS (Phương án 3B)
cho Hệ thống Bài giảng tương tác Sinh học 12.

Hỗ trợ 2 engine tiếng Việt mã nguồn mở chạy cục bộ (không tốn phí API):
  1) VieNeu-TTS (`vieneu` — nhẹ, nhanh trên macOS Apple Silicon & CPU, nhân bản giọng chuẩn từ mẫu 3–17s).
  2) F5-TTS-Vietnamese (`f5-tts` + `hynt/F5-TTS-Vietnamese-ViVoice` — chất lượng phòng thu bằng ref_audio + ref_text).

Kiến trúc an toàn:
- `server.py` chỉ dùng Python stdlib để gọi `voice_cloner.py` trong tiến trình con (.venv_voice/bin/python)
  trên luồng nền -> KHÔNG bao giờ làm lỗi khởi động server ngay cả khi chưa cài gói AI 3B.
- Model AI chỉ nạp 1 LẦN duy nhất cho cả bài giảng và xuất tiến độ realtime từng slide (JSON lines).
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
import wave

from database import BASE_DIR, DATA_DIR, DB_LOCK, get_conn, now_iso
from interactive_lectures import (
    get_lecture_assets_dir,
    normalize_bio12_for_tts,
    resolve_upload_url_to_local_path,
)

VENV_VOICE_DIR = os.path.join(BASE_DIR, ".venv_voice")
VOICE_MODELS_DIR = os.path.join(DATA_DIR, "voice_models")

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
    """Kiểm tra nhanh trong subprocess xem vieneu / f5_tts / espeakng_loader / torch(mps) đã cài chưa."""
    probe_code = (
        "import importlib.util, json\n"
        "res = {\n"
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
        "vieneu": False,
        "f5_tts": False,
        "soundfile": False,
        "espeakng_loader": False,
        "torch": False,
        "mps": False,
    }


def check_3b_environment() -> dict:
    """Kiểm tra mức độ sẵn sàng của Phương án 3B trên máy Mac hiện tại."""
    py_bin = _find_voice_python()
    using_venv = py_bin.startswith(VENV_VOICE_DIR)
    pkgs = _probe_python_packages(py_bin)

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
            # Tách tiếp theo dấu phẩy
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


def convert_audio_to_wav_24k(src_path: str, dst_wav_path: str, max_seconds: float = 0.0) -> str:
    """Chuyển file mẫu (.m4a/.mp3/.webm) sang WAV 24kHz mono 16-bit bằng afconvert (macOS) hoặc ffmpeg."""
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
        "Không tìm thấy công cụ chuyển đổi âm thanh (afconvert/ffmpeg). Vui lòng cài ffmpeg (`brew install ffmpeg`) hoặc tải lên tệp .wav."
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
    """Nén file .wav đầu ra sang .m4a (AAC 64kbps bằng afconvert macOS) hoặc .mp3 (ffmpeg) cho web siêu nhẹ."""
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


def _concat_wav_files(wav_paths: list, out_wav: str, silence_sec: float = 0.25):
    """Ghép nhiều đoạn WAV cùng định dạng kèm khoảng nghỉ tự nhiên 0.25s giữa các câu."""
    valid = [p for p in wav_paths if p and os.path.isfile(p) and os.path.getsize(p) > 44]
    if not valid:
        raise RuntimeError("Không có đoạn âm thanh hợp lệ nào được tổng hợp.")
    if len(valid) == 1:
        shutil.copy2(valid[0], out_wav)
        return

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
                # Nếu khác sample rate do engine trả về, chỉ ghép phần frame trực tiếp nếu khớp
                if wi.getnchannels() == nch and wi.getsampwidth() == sw and wi.getframerate() == fr:
                    wout.writeframes(wi.readframes(wi.getnframes()))
                    if i < len(valid) - 1:
                        wout.writeframes(silence_frames)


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
            "message": "",
            "errors": [],
        }


def start_lecture_voice_synthesis(
    lecture_uid: str,
    profile_uid: str = "",
    slide_index=None,
    engine: str = "auto",
    force_regenerate: bool = False,
) -> tuple:
    """Khởi chạy tiến trình lồng tiếng giọng Thầy (3B) chạy nền, cập nhật tiến độ từng slide."""
    env = check_3b_environment()
    if not env["ready"]:
        return 400, {
            "error": (
                "Máy chưa cài bộ tổng hợp giọng nói Offline (Phương án 3B: VieNeu-TTS hoặc F5-TTS-Vietnamese). "
                "Vui lòng chạy 1 lệnh cài đặt tự động trong Terminal: bash setup_voice_3b.sh"
            ),
            "needs_setup": True,
            "setup_command": env["setup_command"],
            "env": env,
        }

    chosen_engine = engine if engine in env["available_engines"] else env["recommended_engine"]

    with _JOBS_LOCK:
        cur = _SYNTH_JOBS.get(lecture_uid)
        if cur and cur.get("status") in ("starting", "running"):
            return 409, {
                "error": "Bài giảng này đang trong quá trình lồng tiếng. Vui lòng đợi hoàn tất.",
                "job": dict(cur),
            }

    # Đọc dữ liệu bài giảng & hồ sơ giọng nói từ DB
    conn = get_conn()
    try:
        lrow = conn.execute(
            "SELECT lecture_uid, title, slides_json, voice_profile_uid FROM interactive_lectures WHERE lecture_uid = ?",
            (lecture_uid,),
        ).fetchone()
        if not lrow:
            return 404, {"error": "Không tìm thấy bài giảng tương tác."}
        slides = json.loads(lrow["slides_json"] or "[]")

        target_vp_uid = (profile_uid or lrow["voice_profile_uid"] or "").strip()
        if target_vp_uid:
            vrow = conn.execute(
                "SELECT * FROM teacher_voice_profiles WHERE profile_uid = ?",
                (target_vp_uid,),
            ).fetchone()
        else:
            vrow = None
        if not vrow:
            vrow = conn.execute(
                "SELECT * FROM teacher_voice_profiles ORDER BY is_default DESC, id ASC LIMIT 1"
            ).fetchone()
        if not vrow:
            return 400, {
                "error": "Chưa có bản thu âm mẫu giọng nói của Thầy. Vui lòng tải lên 1 đoạn ghi âm mẫu (10–25 giây) trước khi lồng tiếng."
            }
        ref_audio_path = vrow["local_path"] or resolve_upload_url_to_local_path(vrow["audio_url"])
        if not ref_audio_path or not os.path.isfile(ref_audio_path):
            return 400, {
                "error": f"Không tìm thấy tệp âm thanh gốc của mẫu giọng '{vrow['name']}' trên ổ đĩa. Vui lòng tải lên lại mẫu giọng."
            }
        ref_transcript = str(vrow["transcript"] or "").strip()
        vp_name = str(vrow["name"] or "Giọng Thầy")
        vp_uid_final = str(vrow["profile_uid"])
    finally:
        conn.close()

    # Lọc danh sách slide cần tổng hợp giọng
    tasks = []
    for idx, sl in enumerate(slides):
        if sl.get("hidden"):
            continue
        if slide_index is not None and idx != int(slide_index):
            continue
        if slide_index is None and not force_regenerate and sl.get("audio_url"):
            continue
        tts_txt = str(sl.get("tts_text") or "").strip() or normalize_bio12_for_tts(sl.get("narration_script") or "")
        if not tts_txt:
            continue
        tasks.append({"slide_index": idx, "tts_text": tts_txt})

    if not tasks:
        return 200, {
            "ok": True,
            "already_done": True,
            "message": "Tất cả các slide được chọn đều đã có lồng tiếng sẵn (bật tuỳ chọn 'Tạo lại toàn bộ' nếu muốn ghi đè).",
            "job": get_synthesis_job_status(lecture_uid),
        }

    job_state = {
        "lecture_uid": lecture_uid,
        "status": "starting",
        "progress_pct": 2,
        "completed_count": 0,
        "total_count": len(tasks),
        "current_slide": tasks[0]["slide_index"] + 1,
        "engine": chosen_engine,
        "voice_name": vp_name,
        "started_at": now_iso(),
        "updated_at": now_iso(),
        "message": f"Đang khởi động mô hình {chosen_engine} với giọng '{vp_name}'...",
        "errors": [],
    }
    with _JOBS_LOCK:
        _SYNTH_JOBS[lecture_uid] = job_state

    assets_dir = get_lecture_assets_dir(lecture_uid)
    job_payload = {
        "lecture_uid": lecture_uid,
        "engine": chosen_engine,
        "ref_audio": ref_audio_path,
        "ref_text": ref_transcript,
        "assets_dir": assets_dir,
        "tasks": tasks,
    }

    def _bg_runner():
        tmp_manifest = ""
        try:
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
                json.dump(job_payload, tf, ensure_ascii=False)
                tmp_manifest = tf.name

            py_bin = env["python_bin"]
            script_path = os.path.abspath(__file__)
            cmd = [py_bin, "-u", script_path, "--worker-manifest", tmp_manifest]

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
                            j["message"] = f"Đang tổng hợp giọng Thầy cho Slide {s_idx + 1} ({completed + 1}/{len(tasks)})..."
                            j["updated_at"] = now_iso()
                elif etype == "slide_done":
                    s_idx = int(ev.get("slide_index", 0))
                    aud_url = str(ev.get("audio_url") or "")
                    completed += 1
                    # Cập nhật DB ngay cho từng slide hoàn tất!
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
                                        s_list[s_idx]["audio_source"] = f"voice_3b_{chosen_engine}"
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
                                                vp_uid_final,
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
                            j["message"] = f"Đã hoàn tất Slide {s_idx + 1} ({completed}/{len(tasks)} slide)"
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
                            f"Hoàn tất lồng tiếng giọng Thầy cho {completed}/{len(tasks)} slide!"
                            + (f" ({len(errors)} slide gặp lỗi)" if errors else "")
                        )
                    else:
                        j["status"] = "error"
                        tail = " | ".join(stderr_lines[-4:]) if stderr_lines else ""
                        if tail and tail not in errors:
                            errors.append(tail)
                        j["errors"] = list(errors)
                        j["message"] = errors[-1] if errors else "Quá trình tổng hợp giọng nói gặp lỗi."
                    j["updated_at"] = now_iso()
        except Exception as exc:
            with _JOBS_LOCK:
                j = _SYNTH_JOBS.get(lecture_uid)
                if j:
                    j["status"] = "error"
                    j["errors"] = list(j.get("errors") or []) + [str(exc)]
                    j["message"] = f"Lỗi khởi chạy bộ lồng tiếng 3B: {exc}"
                    j["updated_at"] = now_iso()
        finally:
            if tmp_manifest and os.path.isfile(tmp_manifest):
                try:
                    os.remove(tmp_manifest)
                except OSError:
                    pass

    threading.Thread(target=_bg_runner, name=f"tts3b-{lecture_uid}", daemon=True).start()
    return 202, {
        "ok": True,
        "job": dict(job_state),
        "message": f"Đã bắt đầu lồng tiếng giọng Thầy ({len(tasks)} slide) bằng {chosen_engine}.",
    }


# ---------------------- WORKER PROCESS (RUNS INSIDE .venv_voice) ----------------------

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


class _VieNeuSynthesizer:
    def __init__(self, ref_wav_path: str, ref_text: str):
        _bootstrap_bundled_espeak()
        import soundfile as sf
        from vieneu import Vieneu

        self._sf = sf
        self.ref_wav_path = ref_wav_path
        self.ref_text = ref_text

        _emit_event({"event": "status", "message": "Đang nạp mô hình VieNeu-TTS tiếng Việt..."})
        # Tự chọn thiết bị tốt nhất (MPS trên Apple Silicon nếu hỗ trợ, hoặc CPU)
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

            self.vocab_path = hf_hub_download(
                repo_id=repo_id, filename="config.json", local_dir=os.path.join(VOICE_MODELS_DIR, "f5_vi")
            )
            # Một số repo đặt vocab ở vocab.txt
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
    ref_audio = cfg["ref_audio"]
    ref_text = cfg.get("ref_text") or ""
    assets_dir = cfg["assets_dir"]
    tasks = cfg.get("tasks") or []

    os.makedirs(assets_dir, exist_ok=True)
    work_tmp = tempfile.mkdtemp(prefix="sh12_voice_")
    try:
        _emit_event({"event": "status", "message": "Đang chuẩn hoá bản thu âm giọng Thầy (24kHz mono WAV)..."})
        ref_wav = os.path.join(work_tmp, "ref_24k.wav")
        # VieNeu-TTS hoạt động tốt nhất với mẫu 12–15 giây; F5-TTS dùng đến 18 giây
        max_ref_sec = 14.5 if engine == "vieneu" else 17.5
        convert_audio_to_wav_24k(ref_audio, ref_wav, max_seconds=max_ref_sec)

        if engine == "vieneu":
            synth = _VieNeuSynthesizer(ref_wav, ref_text)
        elif engine == "f5_tts":
            synth = _F5ViSynthesizer(ref_wav, ref_text)
        else:
            raise RuntimeError(f"Engine không được hỗ trợ: {engine}")

        ok_cnt = 0
        for t in tasks:
            s_idx = int(t["slide_index"])
            tts_text = str(t["tts_text"] or "").strip()
            _emit_event({"event": "slide_start", "slide_index": s_idx})
            try:
                chunks = split_vietnamese_for_tts(tts_text, max_chars=200)
                if not chunks:
                    continue
                chunk_wavs = []
                for ci, ch in enumerate(chunks):
                    c_wav = os.path.join(work_tmp, f"s{s_idx}_c{ci}.wav")
                    synth.synth_chunk(ch, c_wav)
                    chunk_wavs.append(c_wav)

                merged_wav = os.path.join(work_tmp, f"s{s_idx}_merged.wav")
                _concat_wav_files(chunk_wavs, merged_wav, silence_sec=0.25)

                stamp = secrets.token_hex(4)
                out_base = os.path.join(assets_dir, f"slide_{s_idx + 1}_3b_{stamp}")
                final_file = compress_wav_for_web(merged_wav, out_base)
                web_url = f"/uploads/lectures/{lecture_uid}/{os.path.basename(final_file)}"
                ok_cnt += 1
                _emit_event({"event": "slide_done", "slide_index": s_idx, "audio_url": web_url})
            except Exception as exc:
                _emit_event({"event": "slide_error", "slide_index": s_idx, "error": str(exc)})

        return 0 if ok_cnt > 0 else 1
    finally:
        try:
            shutil.rmtree(work_tmp)
        except Exception:
            pass


def main():
    parser = argparse.ArgumentParser(description="SinhHoc12 Method 3B Offline Voice Cloner")
    parser.add_argument("--check", action="store_true", help="Kiểm tra môi trường 3B")
    parser.add_argument("--worker-manifest", help="Chạy worker tổng hợp giọng theo manifest JSON")
    parser.add_argument("--lecture", help="Chạy tổng hợp trực tiếp từ CLI cho 1 lecture_uid")
    parser.add_argument("--engine", default="auto", choices=["auto", "vieneu", "f5_tts"])
    parser.add_argument("--force", action="store_true", help="Ghi đè lại các slide đã có âm thanh")
    args = parser.parse_args()

    if args.check:
        print(json.dumps(check_3b_environment(), ensure_ascii=False, indent=2))
        return

    if args.worker_manifest:
        sys.exit(_run_worker_manifest(args.worker_manifest))

    if args.lecture:
        code, res = start_lecture_voice_synthesis(
            args.lecture, engine=args.engine, force_regenerate=args.force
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
