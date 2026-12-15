#!/usr/bin/env python3
"""
Web App Giảng dạy Sinh học 12 (CT GDPT 2018)
Backend Server (Python 3 stdlib + SQLite) — Không cần cài đặt thư viện ngoài.
Chạy lệnh: python3 server.py
"""
import base64
import errno
import gzip
import hashlib
import json
import mimetypes
import os
import re
import secrets
import sys
import threading
import traceback
import unicodedata
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from database import (
    ADMIN_USERNAME,
    DB_BACKEND,
    DB_LOCK,
    DEFAULT_USER_PASSWORD,
    TEACHER_INVITE_CODE,
    build_curriculum_catalog,
    build_student_learning_report,
    build_system_backup_payload,
    create_token,
    describe_db,
    export_learning_analytics_csv,
    export_sessions_csv,
    get_conn,
    get_user_by_token,
    hash_password,
    init_db,
    invalidate_token_cache,
    now_iso,
    now_vn,
    parse_quiz_attempt_enriched,
    parse_vn_datetime,
    record_login,
    record_password_change,
    sanitize_user,
    to_vn_iso,
    upsert_exercise_record,
    upsert_lesson_progress,
    upsert_theory_read,
    upsert_topic,
    verify_password,
)
from cache_layer import app_cache
from content_standardizer import apply_answer_pdf_to_topic, discover_reference_pdfs, standardize_topic_content
from exam_generator import (
    build_exam_pool_summary,
    generate_shuffled_exam_from_content,
    generate_shuffled_exam_package,
    normalize_exam_codes,
)
from importer import build_sample_docx_template, cleanup_topic_uploads, parse_document_to_topic
from mock_exam_parser import (
    EXAM_FORMAT_MCQ40,
    compute_exam_max_score,
    get_exam_format_label,
    grade_mock_exam_submission,
    parse_mock_exam_document,
    resolve_exam_format,
)
from student_excel import (
    analyze_student_import_rows,
    build_student_import_template_xlsx,
    build_students_export_xlsx,
    derive_class_from_sbd,
    generate_student_password_from_name,
    normalize_school_year_cell,
    parse_students_from_file,
    validate_username,
)
from honor_board import (
    BADGE_BY_CODE,
    award_badge_for_quiz_attempt,
    build_honor_board_payload,
    build_student_honor_detail,
    invalidate_honor_cache,
    record_daily_learning_activity,
    verify_and_grade_review_submission,
)
from progress_control import (
    build_high_error_lessons_stats,
    build_my_progress_dashboard,
    get_active_review_session,
    get_review_session_by_uid,
    get_user_exercise_drafts,
    get_user_theory_section_states,
    save_exercise_draft,
    save_review_session_answers,
    start_review_session,
    submit_review_session,
    toggle_theory_section_status,
)
from proctoring import (
    clone_graded_exam,
    create_graded_exam,
    delete_graded_exam,
    get_graded_exam_by_id,
    get_proctor_report,
    get_session_proctor_timeline,
    get_student_active_graded_lock,
    handle_student_login_during_graded_exam,
    list_graded_exams,
    record_proctor_event,
    update_graded_exam,
)
from exam_analytics import (
    adjust_session_score_with_audit,
    build_graded_exam_report_xlsx,
    build_graded_matrix_pool,
    build_live_room_monitor,
    build_room_analytics_dashboard,
    build_room_attempts_matrix,
    extend_room_or_session_time,
    force_submit_room_sessions,
    get_session_full_inspection,
    grant_student_retake,
    revoke_retake_grant,
    search_graded_exam_history,
    set_manual_official_attempt,
)
from interactive_lectures import (
    create_lecture_from_pptx,
    create_voice_profile,
    delete_lecture,
    delete_voice_profile,
    get_lecture_detail,
    list_lectures,
    list_local_pptx_files,
    list_voice_profiles,
    normalize_bio12_for_tts,
    resolve_local_pptx_path,
    save_slide_audio_bytes,
    save_student_lecture_progress,
    seed_preloaded_voice_profiles,
    set_default_voice_profile,
    update_lecture,
    update_voice_profile_transcript,
)
from voice_cloner import (
    check_3b_environment,
    get_synthesis_job_status,
    start_lecture_voice_synthesis,
)

# Đảm bảo MIME chuẩn cho tệp âm thanh bài giảng tương tác trên mọi trình duyệt (đặc biệt Safari macOS/iOS)
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/mpeg", ".mp3")
mimetypes.add_type("audio/wav", ".wav")
mimetypes.add_type("audio/webm", ".webm")
mimetypes.add_type("audio/ogg", ".ogg")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
PORT = int(os.environ.get("PORT", "8080"))
_raw_base = os.environ.get("BASE_PATH", "sinhhoc12").strip("/")
BASE_PATH = f"/{_raw_base}" if _raw_base else "/"
PUBLIC_HOST = os.environ.get("PUBLIC_HOST", "lms.bachanhtu")
EXTRA_UPLOADS_DIR = os.environ.get("UPLOADS_DIR", "").strip()
MAX_BODY_BYTES = int(os.environ.get("MAX_BODY_BYTES", str(250 * 1024 * 1024)))


class _PayloadTooLargeError(Exception):
    pass


class _IncompleteUploadError(Exception):
    pass

# Bộ nhớ tạm lưu các gói đề trộn (.docx + .xlsx) vừa tạo để tải xuống nhanh
EXAM_EXPORTS = {}

# Chống gửi trùng lượt nộp bài ôn tập khi bấm đúp / mạng chập chờn
_QUIZ_SUBMISSION_UIDS = OrderedDict()
_QUIZ_SUBMISSION_MAX = 2048

_BANNER_PREFIX = "banner_"
_MAX_BANNER_BYTES = 8 * 1024 * 1024


def _detect_banner_ext(file_bytes: bytes, filename: str = "") -> str:
    """Kiểm tra magic bytes của ảnh banner hợp lệ (.png, .jpg, .webp, .gif)."""
    if not file_bytes or len(file_bytes) < 12:
        return ""
    if file_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if file_bytes.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if file_bytes[:4] == b"RIFF" and file_bytes[8:12] == b"WEBP":
        return ".webp"
    if file_bytes.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    return ""


def _topic_uploads_dirs(topic_id: str) -> list[str]:
    dirs = []
    if EXTRA_UPLOADS_DIR:
        dirs.append(os.path.join(EXTRA_UPLOADS_DIR, topic_id))
    static_dir = os.path.join(STATIC_DIR, "uploads", topic_id)
    if static_dir not in dirs:
        dirs.append(static_dir)
    return dirs


def _remove_topic_banner_files(topic_id: str) -> int:
    """Xoá mọi file banner cũ của chủ đề để mỗi chủ đề chỉ lưu duy nhất 1 ảnh banner."""
    removed = 0
    for d in _topic_uploads_dirs(topic_id):
        if not os.path.isdir(d):
            continue
        try:
            for fn in os.listdir(d):
                if fn.startswith(_BANNER_PREFIX):
                    try:
                        os.remove(os.path.join(d, fn))
                        removed += 1
                    except OSError:
                        pass
        except OSError:
            pass
    return removed


def _save_topic_banner_file(topic_id: str, file_bytes: bytes, filename: str = "") -> str:
    """Lưu duy nhất 1 ảnh banner cho chủ đề (tự xoá ảnh banner cũ trước khi ghi)."""
    if not file_bytes:
        raise ValueError("Tệp ảnh banner trống.")
    if len(file_bytes) > _MAX_BANNER_BYTES:
        raise ValueError("Ảnh banner vượt quá giới hạn 8 MB.")
    ext = _detect_banner_ext(file_bytes, filename)
    if not ext:
        raise ValueError("Định dạng ảnh không hợp lệ (chỉ hỗ trợ PNG, JPG, WebP, GIF).")
    _remove_topic_banner_files(topic_id)
    root_dir = EXTRA_UPLOADS_DIR or os.path.join(STATIC_DIR, "uploads")
    target_dir = os.path.join(root_dir, topic_id)
    os.makedirs(target_dir, exist_ok=True)
    digest = hashlib.sha1(file_bytes).hexdigest()[:10]
    fname = f"{_BANNER_PREFIX}{digest}{ext}"
    with open(os.path.join(target_dir, fname), "wb") as f:
        f.write(file_bytes)
    return f"/uploads/{topic_id}/{fname}"


def _save_review_question_image(topic_id: str, file_bytes: bytes, filename: str = "") -> str:
    """Lưu ảnh minh họa cho câu hỏi Hệ thống ôn tập (không xoá ảnh cũ của các câu hỏi khác)."""
    if not file_bytes:
        raise ValueError("Tệp ảnh tải lên đang trống.")
    if len(file_bytes) > _MAX_BANNER_BYTES:
        raise ValueError("Ảnh vượt quá giới hạn 8 MB.")
    ext = _detect_banner_ext(file_bytes, filename)
    if not ext:
        raise ValueError("Định dạng ảnh không hợp lệ (chỉ hỗ trợ PNG, JPG, WebP, GIF).")
    root_dir = EXTRA_UPLOADS_DIR or os.path.join(STATIC_DIR, "uploads")
    target_dir = os.path.join(root_dir, topic_id)
    os.makedirs(target_dir, exist_ok=True)
    digest = hashlib.sha1(file_bytes).hexdigest()[:12]
    fname = f"qimg_{digest}{ext}"
    with open(os.path.join(target_dir, fname), "wb") as f:
        f.write(file_bytes)
    return f"/uploads/{topic_id}/{fname}"


def _extract_banner_from_json(content_json: str) -> str:
    if not content_json:
        return ""
    try:
        obj = json.loads(content_json)
        val = obj.get("banner_image") if isinstance(obj, dict) else ""
        return str(val or "").strip()
    except Exception:
        return ""


def _find_sample_exams_dir() -> str:
    """Tìm thư mục 'FILE ĐỀ MẪU' (hỗ trợ cả Unicode NFC/NFD, chữ đ/Đ, dấu cách thừa, hoặc nằm trong data/)."""
    candidates = [BASE_DIR, os.path.join(BASE_DIR, "data")]
    for root in candidates:
        if not os.path.isdir(root):
            continue
        try:
            for entry in os.listdir(root):
                full = os.path.join(root, entry)
                if os.path.isdir(full):
                    norm = unicodedata.normalize("NFC", entry).strip().lower()
                    no_d = norm.replace("đ", "d")
                    ascii_norm = re.sub(
                        r"\s+",
                        " ",
                        unicodedata.normalize("NFKD", no_d).encode("ascii", "ignore").decode("ascii"),
                    ).strip()
                    if "đề mẫu" in norm or "de mau" in ascii_norm or "de_mau" in ascii_norm or "mau" in ascii_norm and "de" in ascii_norm:
                        return full
        except Exception:
            continue
    return ""


def _list_sample_exam_files() -> list:
    sdir = _find_sample_exams_dir()
    if not sdir:
        return []
    out = []
    abs_sdir = os.path.abspath(sdir)
    try:
        for dirpath, dirnames, filenames in os.walk(abs_sdir):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d != "__MACOSX")
            for fn in sorted(filenames):
                if fn.startswith(".") or fn.startswith("~$"):
                    continue
                if not fn.lower().endswith(".docx"):
                    continue
                fpath = os.path.join(dirpath, fn)
                if not os.path.isfile(fpath):
                    continue
                rel = os.path.relpath(fpath, abs_sdir).replace("\\", "/")
                rel_nfc = unicodedata.normalize("NFC", rel)
                sz_kb = round(os.path.getsize(fpath) / 1024.0, 1)
                out.append({"filename": rel_nfc, "raw_name": rel, "size_kb": sz_kb})
    except Exception:
        return []
    return out


def _resolve_sample_exam_path(requested_name: str) -> str:
    sdir = _find_sample_exams_dir()
    if not sdir or not requested_name:
        return ""
    abs_sdir = os.path.abspath(sdir)
    req_norm = unicodedata.normalize("NFC", requested_name.replace("\\", "/")).strip().lstrip("/")
    if ".." in req_norm.split("/"):
        return ""
    for item in _list_sample_exam_files():
        if item["filename"] == req_norm or os.path.basename(item["filename"]) == os.path.basename(req_norm):
            fpath = os.path.abspath(os.path.join(abs_sdir, item["raw_name"]))
            if os.path.commonpath([fpath, abs_sdir]) == abs_sdir and os.path.isfile(fpath):
                return fpath
    return ""

# Bộ nhớ đệm tĩnh trong RAM cho CSS/JS/HTML/ảnh nhỏ (tránh đọc ổ đĩa liên tục khi lớp đông học sinh)
_STATIC_CACHE_LOCK = threading.Lock()
_STATIC_CACHE = OrderedDict()  # path -> (mtime, size, raw_bytes, gz_bytes, etag, mime)
_STATIC_CACHE_MAX_BYTES = 24 * 1024 * 1024
_STATIC_CACHE_TOTAL = 0


def _get_cached_static(safe_path: str, mime: str):
    global _STATIC_CACHE_TOTAL
    st = os.stat(safe_path)
    mtime, size = st.st_mtime, st.st_size
    with _STATIC_CACHE_LOCK:
        entry = _STATIC_CACHE.get(safe_path)
        if entry and entry[0] == mtime and entry[1] == size:
            _STATIC_CACHE.move_to_end(safe_path)
            return entry[2], entry[3], entry[4], entry[5]

    with open(safe_path, "rb") as f:
        raw = f.read()
    etag = f'W/"{hashlib.sha1(f"{mtime}:{size}".encode()).hexdigest()[:14]}"'
    compressible = (
        mime.startswith("text/")
        or "javascript" in mime
        or "json" in mime
        or "svg" in mime
    )
    gz = gzip.compress(raw, compresslevel=6) if (compressible and len(raw) >= 512) else b""

    if size <= 1024 * 1024:
        with _STATIC_CACHE_LOCK:
            old = _STATIC_CACHE.pop(safe_path, None)
            if old:
                _STATIC_CACHE_TOTAL -= len(old[2]) + len(old[3])
            _STATIC_CACHE[safe_path] = (mtime, size, raw, gz, etag, mime)
            _STATIC_CACHE_TOTAL += len(raw) + len(gz)
            while _STATIC_CACHE_TOTAL > _STATIC_CACHE_MAX_BYTES and _STATIC_CACHE:
                _, evicted = _STATIC_CACHE.popitem(last=False)
                _STATIC_CACHE_TOTAL -= len(evicted[2]) + len(evicted[3])

    return raw, gz, etag, mime


def strip_base_path(path: str) -> str:
    """Hỗ trợ truy cập cả ở /sinhhoc12/... lẫn /..."""
    if BASE_PATH and BASE_PATH != "/":
        if path == BASE_PATH:
            return "/"
        if path.startswith(BASE_PATH + "/"):
            return path[len(BASE_PATH) :]
    return path


def parse_iso_seconds(ts: str):
    return parse_vn_datetime(ts)


def calc_duration_seconds(enter_time: str, end_time: str) -> int:
    t1 = parse_iso_seconds(enter_time)
    t2 = parse_iso_seconds(end_time)
    if not t1 or not t2:
        return 0
    return max(0, int((t2 - t1).total_seconds()))


class Bio12Handler(BaseHTTPRequestHandler):
    server_version = "SinhHoc12WebApp/1.0"

    def setup(self):
        super().setup()
        try:
            self.request.settimeout(60.0)
        except Exception:
            pass

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except OSError as exc:
            if getattr(exc, "errno", None) in (
                errno.EBADF,
                errno.ECONNRESET,
                errno.EPIPE,
                errno.ENOTCONN,
            ):
                self.close_connection = True
                return
            raise

    def log_message(self, fmt, *args):
        sys.stdout.write(f"[{now_vn().strftime('%H:%M:%S')}] {self.address_string()} - {fmt % args}\n")
        sys.stdout.flush()

    def _client_accepts_gzip(self) -> bool:
        ae = (self.headers.get("Accept-Encoding") or "").lower()
        return "gzip" in ae

    def _safe_write(self, data: bytes):
        if not data:
            return
        mv = memoryview(data)
        chunk_size = 65536
        try:
            for offset in range(0, len(mv), chunk_size):
                self.wfile.write(mv[offset : offset + chunk_size])
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass

    def send_json(self, status: int, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        use_gz = self._client_accepts_gzip() and len(payload) >= 1024
        body = gzip.compress(payload, compresslevel=5) if use_gz else payload
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if use_gz:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, If-None-Match")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD")
        self.end_headers()
        if self.command != "HEAD":
            self._safe_write(body)

    def send_cached_json(self, cache_key: str, builder_fn, ttl: int = 300):
        """Phục vụ JSON qua bộ nhớ đệm đa tầng L1 + Redis kèm Gzip dựng sẵn & HTTP ETag (304)."""
        payload, gz_payload, etag, source = app_cache.get_payload_with_gzip(cache_key)
        if payload is None:
            data = builder_fn()
            if data is None:
                return False
            payload, gz_payload, etag = app_cache.set_json_with_gzip(cache_key, data, ttl=ttl)
            source = "MISS"

        req_etag = (self.headers.get("If-None-Match") or "").strip()
        if req_etag and etag and req_etag == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("X-Cache", source)
            self.send_header("Cache-Control", "private, max-age=0, must-revalidate")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            return True

        use_gz = self._client_accepts_gzip() and bool(gz_payload)
        body = gz_payload if use_gz else payload
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if use_gz:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("X-Cache", source)
        self.send_header("Cache-Control", "private, max-age=0, must-revalidate")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, If-None-Match")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD")
        self.end_headers()
        if self.command != "HEAD":
            self._safe_write(body)
        return True

    def send_text(self, status: int, content: str, content_type="text/plain; charset=utf-8", extra_headers=None):
        payload = content.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Access-Control-Allow-Origin", "*")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self._safe_write(payload)

    def read_raw_body(self) -> bytes:
        chunk_size = 65536
        te = (self.headers.get("Transfer-Encoding") or "").lower()
        if "chunked" in te:
            buf = bytearray()
            while True:
                line = self.rfile.readline(256)
                if not line:
                    break
                size_hex = line.split(b";", 1)[0].strip()
                if not size_hex:
                    continue
                sz = int(size_hex, 16)
                if sz == 0:
                    while True:
                        tr = self.rfile.readline(256)
                        if not tr or tr in (b"\r\n", b"\n"):
                            break
                    break
                if len(buf) + sz > MAX_BODY_BYTES:
                    raise _PayloadTooLargeError()
                rem = sz
                while rem > 0:
                    piece = self.rfile.read(min(rem, chunk_size))
                    if not piece:
                        break
                    buf.extend(piece)
                    rem -= len(piece)
                # Tiêu thụ CRLF kết thúc chunk
                self.rfile.readline(4)
            return bytes(buf)

        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return b""
        if length > MAX_BODY_BYTES:
            raise _PayloadTooLargeError()
        buf = bytearray()
        remaining = length
        while remaining > 0:
            piece = self.rfile.read(min(remaining, chunk_size))
            if not piece:
                break
            buf.extend(piece)
            remaining -= len(piece)
        if remaining > 0:
            raise _IncompleteUploadError(
                f"Tải file bị gián đoạn giữa chừng (thiếu {remaining} bytes). Vui lòng thử lại."
            )
        return bytes(buf)

    def read_json_body(self):
        raw = self.read_raw_body()
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def get_auth_token(self, query_params=None, body=None):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        if query_params and "token" in query_params:
            return query_params["token"][0]
        if body and isinstance(body, dict) and body.get("token"):
            return str(body.get("token"))
        return None

    def require_user(self, conn, query_params=None, body=None):
        token = self.get_auth_token(query_params, body)
        user = get_user_by_token(conn, token)
        if not user:
            self.send_json(401, {"error": "Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại."})
            return None
        role_val = str(user.get("role") or "").lower()
        if role_val not in ("admin", "teacher", "student"):
            self.send_json(403, {"error": "Tài khoản chưa được phân quyền hợp lệ và đang chờ Quản trị viên xác minh."})
            return None
        if bool(user.get("is_locked")) or str(user.get("account_status") or "").lower() in ("locked", "pending_verify"):
            try:
                conn.execute("DELETE FROM auth_tokens WHERE user_id = ?", (user["id"],))
                conn.commit()
                invalidate_token_cache(user_id=user["id"])
            except Exception:
                pass
            self.send_json(403, {"error": "Tài khoản của bạn đang bị khóa. Vui lòng liên hệ Quản trị viên để khôi phục."})
            return None
        return user

    def require_student(self, conn, query_params=None, body=None):
        """Chỉ cho phép Học sinh (student) — dùng cho ghi nhận điểm danh, điểm thưởng, chuỗi học tập & hồ sơ thành tích cá nhân."""
        user = self.require_user(conn, query_params, body)
        if not user:
            return None
        if user["role"] != "student":
            self.send_json(403, {"error": "Chức năng học tập và ghi nhận thành tích này chỉ dành cho tài khoản Học sinh."})
            return None
        return user

    def require_learner_or_admin_test(self, conn, query_params=None, body=None):
        """
        Cho phép Học sinh (student) học/làm bài bình thường và Quản trị viên (admin) kiểm tra hệ thống (không phát sinh thành tích học sinh).
        CHẶN TUYỆT ĐỐI tài khoản Giáo viên (teacher) — trả HTTP 403.
        """
        user = self.require_user(conn, query_params, body)
        if not user:
            return None
        if user["role"] == "teacher":
            self.send_json(
                403,
                {
                    "error": "Tài khoản Giáo viên không được sử dụng chức năng học tập hoặc làm bài của Học sinh. Vui lòng sử dụng giao diện Quản lý & Xem trước bài giảng."
                },
            )
            return None
        return user

    def require_teacher(self, conn, query_params=None, body=None):
        """Cho phép cả Quản trị viên (admin) và Giáo viên (teacher) truy cập quản lý lớp học."""
        user = self.require_user(conn, query_params, body)
        if not user:
            return None
        if user["role"] not in ("admin", "teacher"):
            self.send_json(403, {"error": "Chức năng này chỉ dành cho Quản trị viên hoặc Giáo viên."})
            return None
        return user

    def require_admin(self, conn, query_params=None, body=None):
        """Chỉ cho phép Quản trị viên (admin)."""
        user = self.require_user(conn, query_params, body)
        if not user:
            return None
        if user["role"] != "admin":
            self.send_json(403, {"error": "Chức năng này chỉ dành riêng cho Quản trị viên."})
            return None
        return user

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.end_headers()

    def do_HEAD(self):
        return self.do_GET()

    # ---------------------- GET ROUTES ----------------------
    def do_GET(self):
        try:
            parsed = urlparse(self.path)
            raw_path = parsed.path
            qs = parse_qs(parsed.query)

            # Chuyển hướng gọn /sinhhoc12 -> /sinhhoc12/ để các tệp tĩnh tương đối hoạt động chuẩn
            if BASE_PATH != "/" and raw_path == BASE_PATH:
                self.send_response(302)
                self.send_header("Location", BASE_PATH + "/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            path = strip_base_path(raw_path)

            if path.startswith("/api/"):
                return self.handle_api_get(path, qs)
            return self.serve_static(path, raw_path=raw_path)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except Exception as e:
            traceback.print_exc()
            try:
                self.send_json(500, {"error": f"Hệ thống đang bận, vui lòng thử lại ({type(e).__name__})."})
            except Exception:
                pass

    def handle_api_get(self, path, qs):
        # 1. Các route KHÔNG cần mở SQLite khi đã có sẵn trong L1 RAM Cache (tốc độ < 1ms, không khóa DB)
        if path == "/api/health":
            return self.send_json(
                200,
                {"ok": True, "time": now_iso(), "app": "Sinh học 12", "db": DB_BACKEND},
            )

        if path == "/api/topics":
            def _load_topics_list():
                c = get_conn()
                try:
                    rows = c.execute(
                        "SELECT id, order_index, title, subtitle, status, content_json, updated_at FROM topics ORDER BY order_index ASC"
                    ).fetchall()
                    return {
                        "topics": [
                            {
                                "id": r["id"],
                                "order_index": r["order_index"],
                                "title": r["title"],
                                "subtitle": r["subtitle"],
                                "status": r["status"],
                                "updated_at": r["updated_at"],
                                "banner_image": _extract_banner_from_json(r["content_json"]),
                            }
                            for r in rows
                        ]
                    }
                finally:
                    c.close()

            self.send_cached_json("topics:list", _load_topics_list, ttl=600)
            return

        m_topic = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)$", path)
        if m_topic:
            tid = m_topic.group(1)

            # Kiểm soát quyền xem đáp án Ôn tập & Tầng 2 khóa nội dung Lý thuyết khi HS đang làm bài Kiểm tra lấy điểm:
            # CHỈ ADMIN & GIÁO VIÊN được nhận đáp án đúng trong topic.review; Học sinh bị ẩn hoàn toàn ở API!
            token = self.get_auth_token(qs)
            can_view_keys = False
            active_study_lock = None
            if token:
                c_auth = get_conn()
                try:
                    u_auth = get_user_by_token(c_auth, token)
                    if (
                        u_auth
                        and u_auth.get("role") in ("admin", "teacher")
                        and not bool(u_auth.get("is_locked"))
                    ):
                        can_view_keys = True
                    elif u_auth and u_auth.get("role") == "student" and not bool(u_auth.get("is_locked")):
                        lock_info = get_student_active_graded_lock(c_auth, int(u_auth["id"]))
                        if lock_info and lock_info.get("lock_study_content"):
                            active_study_lock = lock_info
                finally:
                    c_auth.close()

            def _strip_review_keys_for_student(raw_content: dict) -> dict:
                out = dict(raw_content)
                rev = raw_content.get("review")
                if isinstance(rev, dict):
                    clean_mcq = []
                    for q in (rev.get("mcq") or []):
                        if not isinstance(q, dict):
                            continue
                        is_ready = (q.get("answer_key_ready") is not False) and (q.get("correct_index") is not None)
                        qc = {k: v for k, v in q.items() if k not in ("correct_index", "explanation")}
                        qc["answer_key_ready"] = bool(is_ready)
                        clean_mcq.append(qc)
                    clean_tf = []
                    for q in (rev.get("true_false") or []):
                        if not isinstance(q, dict):
                            continue
                        raw_stmts = [st for st in (q.get("statements") or []) if isinstance(st, dict)]
                        is_ready = (
                            (q.get("answer_key_ready") is not False)
                            and len(raw_stmts) > 0
                            and all(st.get("answer") is not None for st in raw_stmts)
                        )
                        qc = {k: v for k, v in q.items() if k != "explanation"}
                        qc["statements"] = [
                            {sk: sv for sk, sv in st.items() if sk not in ("answer", "explanation")}
                            for st in raw_stmts
                        ]
                        qc["answer_key_ready"] = bool(is_ready)
                        clean_tf.append(qc)
                    clean_sa = []
                    for q in (rev.get("short_answer") or []):
                        if not isinstance(q, dict):
                            continue
                        acc = q.get("accepted_answers") or q.get("accepted") or []
                        is_ready = (q.get("answer_key_ready") is not False) and len(acc) > 0
                        qc = {
                            k: v
                            for k, v in q.items()
                            if k not in ("accepted_answers", "accepted", "explanation")
                        }
                        qc["answer_key_ready"] = bool(is_ready)
                        clean_sa.append(qc)
                    out["review"] = {
                        "mcq": clean_mcq,
                        "true_false": clean_tf,
                        "short_answer": clean_sa,
                    }
                out["can_view_review_keys"] = False
                return out

            def _load_topic_detail():
                c = get_conn()
                try:
                    row = c.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                    if not row:
                        return None
                    content = json.loads(row["content_json"])
                    content["updated_at"] = row["updated_at"]
                    if can_view_keys:
                        content["can_view_review_keys"] = True
                        return {"topic": content}
                    return {"topic": _strip_review_keys_for_student(content)}
                finally:
                    c.close()

            if active_study_lock is not None:
                c_lk = get_conn()
                try:
                    row = c_lk.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                    if not row:
                        return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                    content = json.loads(row["content_json"])
                    content["updated_at"] = row["updated_at"]
                    stripped = _strip_review_keys_for_student(content)
                    # Tầng 2: Khóa nội dung Lý thuyết & Hệ thống kiến thức khi HS đang làm bài Kiểm tra lấy điểm
                    stripped["lessons"] = [
                        {
                            "id": ls.get("id", ""),
                            "number": ls.get("number", ""),
                            "title": ls.get("title", ""),
                            "sections": [],
                        }
                        for ls in (stripped.get("lessons") or [])
                        if isinstance(ls, dict)
                    ]
                    stripped["knowledge_system"] = {
                        "mindmap": {"title": "", "branches": []},
                        "comparison_tables": [],
                        "flashcards": [],
                        "units": [],
                    }
                    stripped["study_locked_during_exam"] = True
                    stripped["locked_exam_title"] = active_study_lock.get("exam_title") or ""
                    return self.send_json(200, {"topic": stripped})
                finally:
                    c_lk.close()

            cache_key = f"topic:{tid}" if can_view_keys else f"topic_student:{tid}"
            found = self.send_cached_json(cache_key, _load_topic_detail, ttl=900)
            if not found:
                return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
            return

        conn = get_conn()
        try:
            if path == "/api/auth/me":
                user = self.require_user(conn, qs)
                if not user:
                    return
                active_session = conn.execute(
                    "SELECT * FROM study_sessions WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
                    (user["id"],),
                ).fetchone()
                return self.send_json(
                    200,
                    {
                        "user": sanitize_user(user),
                        "active_session": dict(active_session) if active_session else None,
                    },
                )

            if path == "/api/sessions/my":
                user = self.require_student(conn, qs)
                if not user:
                    return
                rows = conn.execute(
                    "SELECT * FROM study_sessions WHERE user_id = ? ORDER BY enter_time DESC LIMIT 30",
                    (user["id"],),
                ).fetchall()
                total_seconds = sum((r["duration_seconds"] or 0) for r in rows)
                return self.send_json(
                    200,
                    {
                        "sessions": [dict(r) for r in rows],
                        "total_seconds": total_seconds,
                    },
                )

            if path == "/api/quiz/my-attempts":
                user = self.require_learner_or_admin_test(conn, qs)
                if not user:
                    return
                topic_id = qs.get("topic_id", [""])[0]
                if topic_id:
                    rows = conn.execute(
                        """
                        SELECT a.*, b.badge_code, b.badge_name, b.score_scale10
                        FROM quiz_attempts a
                        LEFT JOIN student_quiz_badges b ON b.attempt_id = a.id
                        WHERE a.user_id = ? AND a.topic_id = ?
                        ORDER BY a.submitted_at DESC LIMIT 50
                        """,
                        (user["id"], topic_id),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT a.*, b.badge_code, b.badge_name, b.score_scale10
                        FROM quiz_attempts a
                        LEFT JOIN student_quiz_badges b ON b.attempt_id = a.id
                        WHERE a.user_id = ?
                        ORDER BY a.submitted_at DESC LIMIT 50
                        """,
                        (user["id"],),
                    ).fetchall()
                return self.send_json(200, {"attempts": [dict(r) for r in rows]})

            # ------------------ BẢNG VINH DANH HỌC SINH (GET) ------------------
            if path == "/api/honor/board":
                user = self.require_user(conn, qs)
                if not user:
                    return
                sort_by = (qs.get("sort", ["points"])[0] or "points").strip().lower()
                class_filter = (qs.get("class_name", [""])[0] or "").strip()
                period = (qs.get("period", ["all"])[0] or "all").strip().lower()
                data = build_honor_board_payload(
                    conn,
                    user,
                    sort_by=sort_by,
                    class_filter=class_filter,
                    period=period,
                )
                return self.send_json(200, data)

            if path == "/api/honor/me":
                user = self.require_student(conn, qs)
                if not user:
                    return
                detail = build_student_honor_detail(conn, int(user["id"]))
                return self.send_json(200, detail or {})

            m_honor_st = re.match(r"^/api/honor/student/(\d+)$", path)
            if m_honor_st:
                user = self.require_user(conn, qs)
                if not user:
                    return
                target_uid = int(m_honor_st.group(1))
                # Chống IDOR: Học sinh chỉ được xem hồ sơ chi tiết của chính mình (GV/Admin được xem toàn bộ HS)
                if user["role"] == "student" and target_uid != int(user["id"]):
                    return self.send_json(403, {"error": "Học sinh chỉ được xem hồ sơ thành tích chi tiết của chính mình."})
                target_role_row = conn.execute("SELECT role FROM users WHERE id = ?", (target_uid,)).fetchone()
                if not target_role_row or target_role_row["role"] != "student":
                    return self.send_json(404, {"error": "Không tìm thấy hồ sơ thành tích học sinh này."})
                detail = build_student_honor_detail(conn, target_uid)
                if not detail:
                    return self.send_json(404, {"error": "Không tìm thấy hồ sơ thành tích của học sinh này."})
                return self.send_json(200, detail)

            if path == "/api/progress/my":
                user = self.require_learner_or_admin_test(conn, qs)
                if not user:
                    return
                rows = conn.execute(
                    "SELECT * FROM lesson_progress WHERE user_id = ?",
                    (user["id"],),
                ).fetchall()
                sec_states = get_user_theory_section_states(conn, int(user["id"]))
                return self.send_json(
                    200,
                    {
                        "progress": [dict(r) for r in rows],
                        "sections_by_lesson": sec_states["sections_by_lesson"],
                        "exercise_records": sec_states["exercise_records"],
                    },
                )

            if path == "/api/progress/theory-sections":
                user = self.require_learner_or_admin_test(conn, qs)
                if not user:
                    return
                return self.send_json(200, get_user_theory_section_states(conn, int(user["id"])))

            if path == "/api/progress/exercise-drafts":
                user = self.require_learner_or_admin_test(conn, qs)
                if not user:
                    return
                topic_id = (qs.get("topic_id", [""])[0] or "").strip()
                return self.send_json(200, get_user_exercise_drafts(conn, int(user["id"]), topic_id))

            if path == "/api/progress/my-dashboard":
                user = self.require_student(conn, qs)
                if not user:
                    return
                return self.send_json(200, build_my_progress_dashboard(conn, int(user["id"])))

            if path == "/api/review/sessions/active":
                user = self.require_learner_or_admin_test(conn, qs)
                if not user:
                    return
                topic_id = (qs.get("topic_id", [""])[0] or "").strip()
                active_sess = get_active_review_session(
                    conn, int(user["id"]), topic_id, is_staff=(user["role"] != "student")
                )
                return self.send_json(200, {"session": active_sess})

            m_rev_one = re.match(r"^/api/review/sessions/([a-zA-Z0-9_-]+)$", path)
            if m_rev_one:
                user = self.require_user(conn, qs)
                if not user:
                    return
                sess = get_review_session_by_uid(
                    conn, int(user["id"]), m_rev_one.group(1), is_staff=(user["role"] != "student")
                )
                if not sess:
                    return self.send_json(404, {"error": "Không tìm thấy phiên làm bài ôn tập."})
                return self.send_json(200, {"session": sess})

            # Chế độ Kiểm tra lấy điểm: danh sách phòng kiểm tra (có kiểm tra phân quyền lớp phía máy chủ)
            if path == "/api/review/graded-exams":
                user = self.require_user(conn, qs)
                if not user:
                    return
                topic_id = (qs.get("topic_id", [""])[0] or "").strip()
                all_topics = (qs.get("all_topics", [""])[0] == "1")
                is_staff_req = user["role"] in ("admin", "teacher")
                active_only = (qs.get("active_only", [""])[0] == "1") or (not is_staff_req)
                exams = list_graded_exams(
                    conn,
                    topic_id=topic_id,
                    active_only=active_only,
                    include_pin=is_staff_req,
                    student_user_id=int(user["id"]) if user["role"] == "student" else None,
                    student_class=str(user.get("class_name") or "").strip(),
                    include_all_topics_for_student=all_topics,
                )
                return self.send_json(200, {"exams": exams, "server_time": now_iso()})

            # Học sinh: Lịch sử làm bài kiểm tra lấy điểm của CHÍNH MÌNH (theo đúng quyền công bố của từng phòng)
            if path == "/api/review/my-graded-history":
                user = self.require_student(conn, qs)
                if not user:
                    return
                res_hist = search_graded_exam_history(conn, user_id=int(user["id"]), limit=120)
                # Ẩn điểm với các phòng đang ở chế độ publish_mode == 'hidden'
                exam_pub_cache = {}
                for it in res_hist.get("items") or []:
                    eid = it.get("exam_id")
                    if eid not in exam_pub_cache:
                        ex_d = get_graded_exam_by_id(conn, eid)
                        from proctoring import resolve_publish_mode as _rpm
                        exam_pub_cache[eid] = _rpm(ex_d) if ex_d else "score_only"
                    pm = exam_pub_cache[eid]
                    it["publish_mode"] = pm
                    if pm == "hidden":
                        it["score"] = None
                        it["raw_score"] = None
                        it["parts"] = {}
                        it["accuracy_pct"] = None
                return self.send_json(200, res_hist)

            # Giáo viên & Quản trị viên: Nguồn ma trận câu hỏi 3 mức độ + danh sách Đề Thi thử TN + danh sách Lớp
            if path == "/api/staff/graded-exams/matrix-pool":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                return self.send_json(200, build_graded_matrix_pool(conn))

            # Giáo viên & Quản trị viên: Lịch sử làm bài kiểm tra lấy điểm & Tra cứu đa tiêu chí
            if path == "/api/staff/graded-exams/history":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                eid_raw = (qs.get("exam_id", [""])[0] or "").strip()
                eid_val = int(eid_raw) if eid_raw.isdigit() else None
                uid_raw = (qs.get("user_id", [""])[0] or "").strip()
                uid_val = int(uid_raw) if uid_raw.isdigit() else None
                res_h = search_graded_exam_history(
                    conn,
                    exam_id=eid_val,
                    class_name=(qs.get("class_name", [""])[0] or "").strip(),
                    query=(qs.get("q", [""])[0] or "").strip(),
                    date_from=(qs.get("date_from", [""])[0] or "").strip(),
                    date_to=(qs.get("date_to", [""])[0] or "").strip(),
                    user_id=uid_val,
                )
                return self.send_json(200, res_h)

            # Giáo viên & Quản trị viên: Ma trận nhiều lượt thi & quyền làm lại theo phòng
            m_ge_att = re.match(r"^/api/staff/graded-exams/(\d+)/attempts$", path)
            if m_ge_att:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                code, res_att = build_room_attempts_matrix(
                    conn,
                    int(m_ge_att.group(1)),
                    class_filter=(qs.get("class_name", [""])[0] or "").strip(),
                    search=(qs.get("q", [""])[0] or "").strip(),
                )
                return self.send_json(code, res_att)

            # Giáo viên & Quản trị viên: Dashboard giám sát trực tiếp phòng thi (Live Proctoring)
            m_ge_live = re.match(r"^/api/staff/graded-exams/(\d+)/live$", path)
            if m_ge_live:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                code, res_live = build_live_room_monitor(
                    conn,
                    int(m_ge_live.group(1)),
                    class_filter=(qs.get("class_name", [""])[0] or "").strip(),
                )
                return self.send_json(code, res_live)

            # Giáo viên & Quản trị viên: Thống kê câu hỏi, ma trận 3 mức độ & Dashboard biểu đồ phòng thi
            m_ge_ana = re.match(r"^/api/staff/graded-exams/(\d+)/analytics$", path)
            if m_ge_ana:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                code, res_ana = build_room_analytics_dashboard(
                    conn,
                    int(m_ge_ana.group(1)),
                    class_filter=(qs.get("class_name", [""])[0] or "").strip(),
                    date_from=(qs.get("date_from", [""])[0] or "").strip(),
                    date_to=(qs.get("date_to", [""])[0] or "").strip(),
                    attempt_scope=(qs.get("attempt_scope", ["official"])[0] or "official").strip(),
                )
                return self.send_json(code, res_ana)

            # Giáo viên & Quản trị viên: Xuất báo cáo Excel (.xlsx) chuyên nghiệp 18 cột + thống kê
            m_ge_xlsx = re.match(r"^/api/staff/graded-exams/(\d+)/export-excel$", path)
            if m_ge_xlsx:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                export_mode = (qs.get("export_mode", ["official"])[0] or "official").strip()
                class_filter = (qs.get("class_name", [""])[0] or "").strip()
                st_raw = (qs.get("student_id", [""])[0] or "").strip()
                st_id = int(st_raw) if st_raw.isdigit() else None
                xlsx_bytes, fname, err = build_graded_exam_report_xlsx(
                    conn,
                    int(m_ge_xlsx.group(1)),
                    export_mode=export_mode,
                    class_filter=class_filter,
                    student_id=st_id,
                )
                if err or not xlsx_bytes:
                    return self.send_json(404, {"error": err or "Không thể xuất báo cáo Excel."})
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
                self.send_header("Content-Length", str(len(xlsx_bytes)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.end_headers()
                self._safe_write(xlsx_bytes)
                return

            # Giáo viên & Quản trị viên: Nhật ký kiểm toán (Audit logs) của phòng kiểm tra
            m_ge_aud = re.match(r"^/api/staff/graded-exams/(\d+)/audit-logs$", path)
            if m_ge_aud:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                arows = conn.execute(
                    "SELECT * FROM graded_exam_audit_logs WHERE exam_id = ? ORDER BY id DESC LIMIT 120",
                    (int(m_ge_aud.group(1)),),
                ).fetchall()
                logs_out = []
                for ar in arows:
                    ad = dict(ar)
                    try:
                        ad["detail"] = json.loads(ad.get("detail_json") or "{}")
                    except Exception:
                        ad["detail"] = {}
                    logs_out.append(ad)
                return self.send_json(200, {"logs": logs_out})

            # Giáo viên & Quản trị viên: Xem toàn bộ bài làm, mã đề, lịch sử đổi đáp án & vi phạm của 1 phiên
            m_ge_insp = re.match(r"^/api/staff/graded-sessions/([a-zA-Z0-9_-]+)/inspect$", path)
            if m_ge_insp:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                insp = get_session_full_inspection(conn, m_ge_insp.group(1))
                if not insp:
                    return self.send_json(404, {"error": "Không tìm thấy phiên làm bài cần tra cứu."})
                return self.send_json(200, insp)

            # Tầng 4: Báo cáo giám sát chống gian lận & Nhật ký vi phạm cho Giáo viên / Quản trị viên
            if path == "/api/staff/proctor-report":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                exam_id_raw = (qs.get("exam_id", [""])[0] or "").strip()
                exam_id = int(exam_id_raw) if exam_id_raw.isdigit() else None
                class_filter = (qs.get("class_name", [""])[0] or "").strip()
                integrity_filter = (qs.get("integrity", [""])[0] or "").strip()
                rep = get_proctor_report(
                    conn,
                    exam_id=exam_id,
                    class_name=class_filter,
                    integrity_filter=integrity_filter,
                )
                return self.send_json(200, rep)

            m_proc_sess = re.match(r"^/api/staff/proctor-sessions/([a-zA-Z0-9_-]+)$", path)
            if m_proc_sess:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                tl = get_session_proctor_timeline(conn, m_proc_sess.group(1))
                if not tl:
                    return self.send_json(404, {"error": "Không tìm thấy nhật ký giám sát của phiên làm bài này."})
                return self.send_json(200, tl)

            # Admin ONLY: Sao lưu toàn bộ dữ liệu hệ thống dạng JSON (không gồm mật khẩu băm)
            if path == "/api/admin/backup":
                admin = self.require_admin(conn, qs)
                if not admin:
                    return
                backup_obj = build_system_backup_payload(conn)
                stamp = now_vn().strftime("%Y%m%d-%H%M")
                payload_txt = json.dumps(backup_obj, ensure_ascii=False, indent=2)
                return self.send_text(
                    200,
                    payload_txt,
                    content_type="application/json; charset=utf-8",
                    extra_headers={
                        "Content-Disposition": f'attachment; filename="backup-sinhhoc12-{stamp}.json"'
                    },
                )

            # Teacher-only endpoints
            if path == "/api/teacher/overview":
                teacher = self.require_teacher(conn, qs)
                if not teacher:
                    return

                # Auto-close stale sessions whose last heartbeat was > 10 minutes ago (múi giờ Việt Nam +07:00)
                cutoff = now_vn().timestamp() - 600
                active_rows = conn.execute("SELECT * FROM study_sessions WHERE status = 'active'").fetchall()
                stale_updates = []
                for ar in active_rows:
                    hb = parse_iso_seconds(ar["last_heartbeat"])
                    if hb and hb.timestamp() < cutoff:
                        dur = calc_duration_seconds(ar["enter_time"], ar["last_heartbeat"])
                        stale_updates.append((ar["last_heartbeat"], dur, ar["id"]))
                if stale_updates:
                    with DB_LOCK:
                        for hb_ts, dur, sid in stale_updates:
                            conn.execute(
                                "UPDATE study_sessions SET status = 'completed', leave_time = ?, duration_seconds = ? WHERE id = ?",
                                (hb_ts, dur, sid),
                            )
                        conn.commit()

                students = conn.execute(
                    "SELECT * FROM users WHERE role = 'student' ORDER BY class_name, full_name"
                ).fetchall()
                teachers = conn.execute(
                    "SELECT * FROM users WHERE role = 'teacher' ORDER BY full_name"
                ).fetchall()

                sessions = conn.execute(
                    """
                    SELECT s.*, u.full_name, u.username, u.class_name, u.avatar_color, u.role
                    FROM study_sessions s
                    JOIN users u ON u.id = s.user_id
                    ORDER BY s.enter_time DESC
                    LIMIT 150
                    """
                ).fetchall()

                attempts_asc = conn.execute(
                    """
                    SELECT a.*, u.full_name, u.username, u.class_name
                    FROM quiz_attempts a
                    JOIN users u ON u.id = a.user_id
                    ORDER BY a.submitted_at ASC, a.id ASC
                    """
                ).fetchall()

                catalog = build_curriculum_catalog(conn)
                topic_title_map = catalog["topic_title_map"]

                # Đánh số đợt làm bài (Đợt #1, Đợt #2...) chính xác theo từng học sinh
                round_counter = {}
                enriched_attempts_asc = []
                attempts_by_user = {}
                for ar in attempts_asc:
                    uid = ar["user_id"]
                    round_counter[uid] = round_counter.get(uid, 0) + 1
                    item = parse_quiz_attempt_enriched(dict(ar), topic_title_map, round_number=round_counter[uid])
                    enriched_attempts_asc.append(item)
                    attempts_by_user.setdefault(uid, []).append(item)
                enriched_attempts_desc = list(reversed(enriched_attempts_asc))

                # Tải tiến độ đọc mục lý thuyết & bài tập vận dụng (không N+1)
                lp_rows = conn.execute(
                    "SELECT user_id, lesson_id, completed FROM lesson_progress WHERE completed = 1"
                ).fetchall()
                lp_done_by_user = {}
                for r in lp_rows:
                    lp_done_by_user.setdefault(r["user_id"], set()).add(r["lesson_id"])

                tr_rows = conn.execute(
                    "SELECT user_id, lesson_id, section_key FROM student_theory_reads WHERE completed = 1"
                ).fetchall()
                reads_by_user = {}
                for r in tr_rows:
                    reads_by_user.setdefault(r["user_id"], {}).setdefault(r["lesson_id"], set()).add(r["section_key"])

                ex_rows = conn.execute(
                    "SELECT user_id, correct_count, total_items, accuracy_pct FROM student_exercise_records"
                ).fetchall()
                ex_by_user = {}
                for r in ex_rows:
                    ex_by_user.setdefault(r["user_id"], []).append(dict(r))

                login_counts_rows = conn.execute(
                    """
                    SELECT user_id, COUNT(*) AS cnt, MAX(login_time) AS last_login
                    FROM login_logs
                    GROUP BY user_id
                    """
                ).fetchall()
                login_count_map = {
                    r["user_id"]: {"count": r["cnt"], "last_login": r["last_login"]}
                    for r in login_counts_rows
                }

                login_logs = conn.execute(
                    """
                    SELECT l.*, u.full_name, u.username, u.class_name, u.school_name, u.phone, u.role
                    FROM login_logs l
                    JOIN users u ON u.id = l.user_id
                    ORDER BY l.login_time DESC
                    LIMIT 200
                    """
                ).fetchall()

                # Aggregate per-student stats (tiến độ lý thuyết, bài tập LT/HTKT, và từng đợt Hệ thống ôn tập)
                student_list = []
                total_catalog_lessons = catalog["total_lessons"]
                total_catalog_sections = catalog["total_sections"]
                total_catalog_ex = catalog["total_exercise_units"]

                for st in students:
                    uid = st["id"]
                    st_sessions = [s for s in sessions if s["user_id"] == uid]
                    st_attempts = attempts_by_user.get(uid, [])
                    total_sec = sum((s["duration_seconds"] or 0) for s in st_sessions)
                    is_online = any(s["status"] == "active" for s in st_sessions)

                    # Tính chính xác % Lý thuyết đã học (đồng nhất 100% với build_student_learning_report)
                    done_ls_set = lp_done_by_user.get(uid, set())
                    u_reads = reads_by_user.get(uid, {})
                    studied_lessons = 0
                    studied_sections = 0
                    for tp in catalog["topics"]:
                        for ls in tp["lessons"]:
                            lid = ls["id"]
                            secs = ls["sections"]
                            if lid in done_ls_set:
                                studied_lessons += 1
                                studied_sections += len(secs)
                            else:
                                rset = u_reads.get(lid, set())
                                c_sec = sum(1 for sc in secs if sc["key"] in rset)
                                studied_sections += c_sec
                                if c_sec > 0:
                                    studied_lessons += 1
                    theory_pct = round(studied_sections * 100.0 / total_catalog_sections, 1) if total_catalog_sections > 0 else 0.0

                    # Tính chính xác % Bài tập vận dụng LT & HTKT
                    u_ex = ex_by_user.get(uid, [])
                    ex_done = len(u_ex)
                    ex_completion_pct = round(ex_done * 100.0 / total_catalog_ex, 1) if total_catalog_ex > 0 else 0.0
                    ex_corr = sum(int(e["correct_count"] or 0) for e in u_ex)
                    ex_tot = sum(int(e["total_items"] or 0) for e in u_ex)
                    ex_accuracy_pct = round(ex_corr * 100.0 / ex_tot, 1) if ex_tot > 0 else None

                    # Tính chính xác kết quả Hệ thống ôn tập qua các đợt
                    rev_corr = sum(int(a["correct_count"] or 0) for a in st_attempts)
                    rev_tot = sum(int(a["total_questions"] or 0) for a in st_attempts)
                    rev_accuracy_pct = round(rev_corr * 100.0 / rev_tot, 1) if rev_tot > 0 else None
                    avg_pct = 0.0
                    if st_attempts:
                        avg_pct = round(
                            sum(a["score_pct"] for a in st_attempts) / len(st_attempts),
                            1,
                        )

                    lg = login_count_map.get(uid, {"count": 0, "last_login": None})
                    item = sanitize_user(st)
                    item.update(
                        {
                            "session_count": len(st_sessions),
                            "login_count": lg["count"],
                            "last_login": lg["last_login"],
                            "total_seconds": total_sec,
                            "is_online": is_online,
                            "attempt_count": len(st_attempts),
                            "avg_percent": avg_pct,
                            "studied_lessons": studied_lessons,
                            "total_lessons": total_catalog_lessons,
                            "studied_sections": studied_sections,
                            "total_sections": total_catalog_sections,
                            "theory_pct": theory_pct,
                            "exercises_done": ex_done,
                            "exercises_total": total_catalog_ex,
                            "exercise_completion_pct": ex_completion_pct,
                            "exercise_correct": ex_corr,
                            "exercise_items_total": ex_tot,
                            "exercise_accuracy_pct": ex_accuracy_pct,
                            "review_rounds_count": len(st_attempts),
                            "review_correct_total": rev_corr,
                            "review_questions_total": rev_tot,
                            "review_accuracy_pct": rev_accuracy_pct,
                            "last_enter": st_sessions[0]["enter_time"] if st_sessions else None,
                            "last_leave": st_sessions[0]["leave_time"] if st_sessions else None,
                        }
                    )
                    student_list.append(item)

                online_count = sum(1 for s in student_list if s["is_online"])
                total_study_minutes = round(sum(s["total_seconds"] for s in student_list) / 60.0, 1)
                total_student_logins = sum(s["login_count"] for s in student_list)
                avg_theory_pct = round(sum(s["theory_pct"] for s in student_list) / len(student_list), 1) if student_list else 0.0
                avg_ex_comp_pct = round(sum(s["exercise_completion_pct"] for s in student_list) / len(student_list), 1) if student_list else 0.0
                ex_accs = [s["exercise_accuracy_pct"] for s in student_list if s["exercise_accuracy_pct"] is not None]
                avg_ex_acc_pct = round(sum(ex_accs) / len(ex_accs), 1) if ex_accs else None
                rev_accs = [a["accuracy_pct"] for a in enriched_attempts_asc if a.get("total_questions", 0) > 0]
                avg_rev_acc_pct = round(sum(rev_accs) / len(rev_accs), 1) if rev_accs else None

                # Báo cáo đổi mật khẩu & danh sách Quản trị viên chỉ gửi về cho Quản trị viên (admin)
                pw_logs = []
                unread_pw = 0
                admins_list = []
                if teacher["role"] == "admin":
                    pw_rows = conn.execute(
                        "SELECT * FROM password_change_logs ORDER BY changed_at DESC LIMIT 150"
                    ).fetchall()
                    pw_logs = [dict(r) for r in pw_rows]
                    unread_pw = conn.execute(
                        "SELECT COUNT(*) FROM password_change_logs WHERE is_read = 0"
                    ).fetchone()[0]
                    admin_rows = conn.execute(
                        "SELECT * FROM users WHERE role = 'admin' ORDER BY id ASC"
                    ).fetchall()
                    admins_list = [sanitize_user(a) for a in admin_rows]

                # Gắn danh hiệu cao nhất & tổng danh hiệu vào từng học sinh + thống kê bài sai nhiều
                badge_summary_rows = conn.execute(
                    "SELECT user_id, badge_code, COUNT(*) AS cnt FROM student_quiz_badges GROUP BY user_id, badge_code"
                ).fetchall()
                b_by_user = {}
                for br in badge_summary_rows:
                    b_by_user.setdefault(int(br["user_id"]), {})[br["badge_code"]] = int(br["cnt"] or 0)
                for st_item in student_list:
                    bc = b_by_user.get(int(st_item["id"]), {})
                    highest_code = ""
                    for code in ("thach_dau", "cao_thu", "tinh_anh", "kim_cuong", "bach_kim"):
                        if bc.get(code, 0) > 0:
                            highest_code = code
                            break
                    st_item["highest_badge_code"] = highest_code
                    st_item["highest_badge"] = BADGE_BY_CODE.get(highest_code)
                    st_item["total_badges"] = sum(bc.values())
                    st_item["badge_counts"] = bc

                high_error_lessons = build_high_error_lessons_stats(conn)

                return self.send_json(
                    200,
                    {
                        "stats": {
                            "student_count": len(student_list),
                            "teacher_count": len(teachers),
                            "online_students": online_count,
                            "total_sessions": len([s for s in sessions if s["role"] == "student"]),
                            "total_logins": total_student_logins,
                            "total_attempts": len(enriched_attempts_desc),
                            "total_study_minutes": total_study_minutes,
                            "unread_password_changes": unread_pw,
                            "avg_theory_pct": avg_theory_pct,
                            "avg_exercise_completion_pct": avg_ex_comp_pct,
                            "avg_exercise_accuracy_pct": avg_ex_acc_pct,
                            "avg_review_accuracy_pct": avg_rev_acc_pct,
                        },
                        "curriculum_summary": {
                            "total_topics": catalog["total_topics"],
                            "total_lessons": catalog["total_lessons"],
                            "total_sections": catalog["total_sections"],
                            "total_exercise_units": catalog["total_exercise_units"],
                            "topics": [
                                {"id": t["id"], "title": t["title"], "order_index": t["order_index"]}
                                for t in catalog["topics"]
                            ],
                        },
                        "students": student_list,
                        "teachers": [sanitize_user(t) for t in teachers],
                        "admins": admins_list,
                        "sessions": [dict(s) for s in sessions],
                        "login_logs": [dict(l) for l in login_logs],
                        "attempts": enriched_attempts_desc[:200],
                        "password_change_logs": pw_logs,
                        "high_error_lessons": high_error_lessons,
                    },
                )

            if path == "/api/staff/student-import-template":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                try:
                    xlsx_bytes = build_student_import_template_xlsx()
                    self.send_response(200)
                    self.send_header(
                        "Content-Type",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                    self.send_header("Content-Length", str(len(xlsx_bytes)))
                    self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.send_header(
                        "Content-Disposition",
                        'attachment; filename="mau-nhap-hoc-sinh-sinhhoc12.xlsx"',
                    )
                    self.end_headers()
                    self._safe_write(xlsx_bytes)
                    return
                except Exception as e:
                    return self.send_json(500, {"error": f"Không thể tạo file Excel mẫu: {e}"})

            # Admin & Teacher: Xuất danh sách Học sinh ra Excel (.xlsx) theo Trường / Lớp
            if path == "/api/staff/students/export":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                school_filter = (qs.get("school_name", [""])[0] or "").strip()
                class_filter = (qs.get("class_name", [""])[0] or "").strip()
                sql_st = "SELECT * FROM users WHERE role = 'student'"
                params_st = []
                if school_filter == "__empty__":
                    sql_st += " AND (school_name IS NULL OR trim(school_name) = '')"
                elif school_filter:
                    sql_st += " AND school_name = ?"
                    params_st.append(school_filter)
                if class_filter:
                    sql_st += " AND class_name = ?"
                    params_st.append(class_filter)
                sql_st += " ORDER BY school_name ASC, class_name ASC, username ASC"
                st_rows = [sanitize_user(r) for r in conn.execute(sql_st, params_st).fetchall()]
                try:
                    xlsx_bytes = build_students_export_xlsx(st_rows)
                    self.send_response(200)
                    self.send_header(
                        "Content-Type",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                    self.send_header("Content-Length", str(len(xlsx_bytes)))
                    self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.send_header(
                        "Content-Disposition",
                        'attachment; filename="danh-sach-hoc-sinh-sinhhoc12.xlsx"',
                    )
                    self.end_headers()
                    self._safe_write(xlsx_bytes)
                    return
                except Exception as e:
                    return self.send_json(500, {"error": f"Không thể xuất file Excel học sinh: {e}"})

            if path == "/api/admin/exam-pool":
                teacher = self.require_teacher(conn, qs)
                if not teacher:
                    return

                def _load_exam_pool():
                    rows = conn.execute("SELECT content_json FROM topics ORDER BY order_index ASC").fetchall()
                    topics_data = [json.loads(r["content_json"]) for r in rows]
                    return {"topics": build_exam_pool_summary(topics_data)}

                self.send_cached_json("admin:exam_pool", _load_exam_pool, ttl=300)
                return

            if path == "/api/admin/cache-status":
                teacher = self.require_teacher(conn, qs)
                if not teacher:
                    return
                return self.send_json(200, {"ok": True, "cache": app_cache.stats()})

            if path == "/api/staff/reference-status":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                refs = discover_reference_pdfs()
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "sgk_pdfs": [os.path.basename(p) for p in refs["sgk_pdfs"]],
                        "answer_pdfs": [os.path.basename(p) for p in refs["answer_pdfs"]],
                    },
                )

            if path == "/api/staff/exam-mixer/sample-files":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                sdir = _find_sample_exams_dir()
                files = [{"filename": f["filename"], "size_kb": f["size_kb"]} for f in _list_sample_exam_files()]
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "dir_found": bool(sdir),
                        "dir_name": unicodedata.normalize("NFC", os.path.basename(sdir)) if sdir else "",
                        "files": files,
                    },
                )

            if path == "/api/staff/exam-mixer/sample-files/download":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                fname = (qs.get("filename", [""])[0] or "").strip()
                fpath = _resolve_sample_exam_path(fname)
                if not fpath:
                    return self.send_json(404, {"error": "Không tìm thấy tệp đề mẫu trong thư mục FILE ĐỀ MẪU."})
                with open(fpath, "rb") as f:
                    raw_bytes = f.read()
                safe_dl = re.sub(r"[^a-zA-Z0-9._-]+", "_", unicodedata.normalize("NFKD", os.path.basename(fpath)).encode("ascii", "ignore").decode("ascii")) or "de-mau.docx"
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Disposition", f'attachment; filename="{safe_dl}"')
                self.end_headers()
                self._safe_write(raw_bytes)
                return

            m_ex_dl = re.match(r"^/api/admin/exam-download/([a-zA-Z0-9_-]+)/(zip|docx|xlsx|file)$", path)
            if m_ex_dl:
                teacher = self.require_teacher(conn, qs)
                if not teacher:
                    return
                job_id, fmt = m_ex_dl.group(1), m_ex_dl.group(2)
                pkg = EXAM_EXPORTS.get(job_id)
                if not pkg:
                    return self.send_json(404, {"error": "File đề trộn đã hết hạn, vui lòng nhấn Tạo & Trộn đề lại."})
                if fmt == "zip":
                    raw_bytes = pkg.get("zip")
                    if not raw_bytes:
                        return self.send_json(404, {"error": "Không tìm thấy gói nén (.zip), vui lòng trộn lại đề."})
                    ctype = "application/zip"
                    fname = f"{pkg['filename_base']}-tron-bo.zip"
                elif fmt == "file":
                    req_name = (qs.get("name", [""])[0] or "").strip()
                    indiv = pkg.get("individual_files") or {}
                    if not req_name or req_name not in indiv:
                        return self.send_json(404, {"error": "Không tìm thấy tệp đề yêu cầu."})
                    raw_bytes = indiv[req_name]
                    if req_name.lower().endswith(".xlsx"):
                        ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    else:
                        ctype = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    fname = req_name
                elif fmt == "docx":
                    raw_bytes = pkg["docx"]
                    ctype = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    fname = f"{pkg['filename_base']}-de-tron.docx"
                else:
                    raw_bytes = pkg["xlsx"]
                    ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    fname = f"{pkg['filename_base']}-dap-an.xlsx"
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Disposition", f'attachment; filename="{fname}"')
                self.end_headers()
                self._safe_write(raw_bytes)
                return

            if path == "/api/teacher/sessions/export":
                teacher = self.require_teacher(conn, qs)
                if not teacher:
                    return
                class_filter = qs.get("class_name", [""])[0]
                csv_data = export_sessions_csv(conn, class_filter)
                return self.send_text(
                    200,
                    csv_data,
                    content_type="text/csv; charset=utf-8",
                    extra_headers={
                        "Content-Disposition": 'attachment; filename="nhat-ky-hoc-tap-sinh12.csv"'
                    },
                )

            if path == "/api/my/learning-report":
                user = self.require_student(conn, qs)
                if not user:
                    return
                rep = build_student_learning_report(conn, user["id"])
                return self.send_json(200, rep)

            m_st_rep = re.match(r"^/api/staff/students/(\d+)/learning-report$", path)
            if m_st_rep:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                uid = int(m_st_rep.group(1))
                rep = build_student_learning_report(conn, uid)
                if not rep:
                    return self.send_json(404, {"error": "Không tìm thấy học sinh."})
                return self.send_json(200, rep)

            m_qa_one = re.match(r"^/api/staff/quiz-attempts/(\d+)$", path)
            if m_qa_one:
                user = self.require_user(conn, qs)
                if not user:
                    return
                att_id = int(m_qa_one.group(1))
                row = conn.execute(
                    """
                    SELECT a.*, u.full_name, u.username, u.class_name, u.school_name
                    FROM quiz_attempts a
                    JOIN users u ON u.id = a.user_id
                    WHERE a.id = ?
                    """,
                    (att_id,),
                ).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy đợt làm bài này."})
                if row["user_id"] != user["id"] and user["role"] not in ("admin", "teacher"):
                    return self.send_json(403, {"error": "Bạn không có quyền xem chi tiết đợt làm bài này."})
                round_row = conn.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM quiz_attempts
                    WHERE user_id = ? AND (submitted_at < ? OR (submitted_at = ? AND id <= ?))
                    """,
                    (row["user_id"], row["submitted_at"], row["submitted_at"], row["id"]),
                ).fetchone()
                round_num = int(round_row["cnt"] if round_row else 1)
                t_rows = conn.execute("SELECT id, title FROM topics").fetchall()
                t_map = {r["id"]: r["title"] for r in t_rows}
                enriched = parse_quiz_attempt_enriched(dict(row), t_map, round_number=round_num)
                raw_ans = {}
                try:
                    raw_ans = json.loads(row["answers_json"] or "{}")
                except Exception:
                    raw_ans = {}
                meta = raw_ans.get("meta") if isinstance(raw_ans, dict) and isinstance(raw_ans.get("meta"), dict) else {}
                items_out = meta.get("items") or []
                answers_hidden = False
                if user["role"] == "student":
                    proc = meta.get("proctoring") if isinstance(meta.get("proctoring"), dict) else {}
                    gid = proc.get("graded_exam_id")
                    if gid:
                        gex = get_graded_exam_by_id(conn, gid)
                        if gex:
                            from proctoring import resolve_publish_mode as _rpm_att
                            pm_att = _rpm_att(gex)
                            if pm_att in ("hidden", "score_only"):
                                items_out = []
                                answers_hidden = True
                            if pm_att == "hidden":
                                enriched["score"] = None
                                enriched["score_pct"] = None
                return self.send_json(
                    200,
                    {
                        "attempt": enriched,
                        "meta": meta if not answers_hidden else {"proctoring": meta.get("proctoring") or {}},
                        "items": items_out,
                        "answers_hidden": answers_hidden,
                    },
                )

            if path == "/api/staff/learning-report/export":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                class_filter = qs.get("class_name", [""])[0]
                csv_data = export_learning_analytics_csv(conn, class_filter)
                return self.send_text(
                    200,
                    csv_data,
                    content_type="text/csv; charset=utf-8",
                    extra_headers={
                        "Content-Disposition": 'attachment; filename="bao-cao-hoc-tap-sinh12.csv"'
                    },
                )

            if path == "/api/import-template":
                try:
                    docx_bytes = build_sample_docx_template()
                    self.send_response(200)
                    self.send_header(
                        "Content-Type",
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    )
                    self.send_header("Content-Length", str(len(docx_bytes)))
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.send_header(
                        "Content-Disposition",
                        'attachment; filename="mau-tai-lieu-chu-de-sinh12.docx"',
                    )
                    self.end_headers()
                    self._safe_write(docx_bytes)
                    return
                except Exception as e:
                    return self.send_json(500, {"error": f"Không thể tạo file mẫu: {e}"})

            # ------------------ THI THỬ TỐT NGHIỆP THPT (GET) ------------------
            if path == "/api/mock-exams":
                user = self.require_user(conn, qs)
                if not user:
                    return
                rows = conn.execute(
                    """
                    SELECT id, order_number, header_label, title, subtitle, duration_minutes,
                           source_filename, content_json, question_count, max_score,
                           created_by, created_by_name, created_at, updated_at
                    FROM mock_exams
                    ORDER BY order_number ASC, id ASC
                    """
                ).fetchall()
                my_stats_rows = conn.execute(
                    """
                    SELECT exam_id, COUNT(*) AS cnt, MAX(score) AS best_score, MAX(id) AS last_id
                    FROM mock_exam_attempts
                    WHERE user_id = ?
                    GROUP BY exam_id
                    """,
                    (user["id"],),
                ).fetchall()
                my_map = {r["exam_id"]: r for r in my_stats_rows}

                all_cnt_map = {}
                if user["role"] in ("admin", "teacher"):
                    all_rows = conn.execute(
                        "SELECT exam_id, COUNT(*) AS cnt FROM mock_exam_attempts GROUP BY exam_id"
                    ).fetchall()
                    all_cnt_map = {r["exam_id"]: r["cnt"] for r in all_rows}

                exams = []
                for r in rows:
                    try:
                        c = json.loads(r["content_json"])
                    except Exception:
                        c = {"mcq": [], "true_false": [], "short_answer": []}
                    mcq_cnt = len(c.get("mcq") or [])
                    tf_cnt = len(c.get("true_false") or [])
                    sa_cnt = len(c.get("short_answer") or [])
                    exam_fmt = resolve_exam_format(c)
                    ms = my_map.get(r["id"])
                    exams.append({
                        "id": r["id"],
                        "order_number": r["order_number"],
                        "header_label": r["header_label"] or "PHÒNG LUYỆN TẬP",
                        "title": r["title"] or f"Đề số {r['order_number']}",
                        "subtitle": r["subtitle"] or "",
                        "duration_minutes": r["duration_minutes"] or (50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45),
                        "exam_format": exam_fmt,
                        "exam_format_label": get_exam_format_label(exam_fmt, mcq_cnt),
                        "source_filename": r["source_filename"] or "",
                        "question_count": r["question_count"],
                        "mcq_count": mcq_cnt,
                        "tf_count": tf_cnt,
                        "sa_count": sa_cnt,
                        "max_score": r["max_score"],
                        "created_by": r["created_by"],
                        "created_by_name": r["created_by_name"] or "",
                        "created_at": r["created_at"],
                        "updated_at": r["updated_at"],
                        "my_attempt_count": int(ms["cnt"]) if ms else 0,
                        "my_best_score": float(ms["best_score"]) if (ms and ms["best_score"] is not None) else None,
                        "my_last_attempt_id": int(ms["last_id"]) if (ms and ms["last_id"] is not None) else None,
                        "total_attempts": int(all_cnt_map.get(r["id"], 0)),
                    })
                return self.send_json(200, {"exams": exams})

            m_me_att_one = re.match(r"^/api/mock-exams/attempts/(\d+)$", path)
            if m_me_att_one:
                user = self.require_user(conn, qs)
                if not user:
                    return
                att_id = int(m_me_att_one.group(1))
                att = conn.execute(
                    """
                    SELECT a.*, u.full_name, u.username, u.class_name, u.role AS user_role
                    FROM mock_exam_attempts a
                    JOIN users u ON u.id = a.user_id
                    WHERE a.id = ?
                    """,
                    (att_id,),
                ).fetchone()
                if not att:
                    return self.send_json(404, {"error": "Không tìm thấy bài làm."})
                if att["user_id"] != user["id"] and user["role"] not in ("admin", "teacher"):
                    return self.send_json(403, {"error": "Bạn không có quyền xem bài làm này."})
                exam_row = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (att["exam_id"],)).fetchone()
                if not exam_row:
                    return self.send_json(404, {"error": "Đề thi không còn tồn tại."})
                content = json.loads(exam_row["content_json"])
                exam_fmt = resolve_exam_format(content)
                content["exam_format"] = exam_fmt
                answers = json.loads(att["answers_json"] or "{}")
                result = grade_mock_exam_submission(content, answers)
                return self.send_json(
                    200,
                    {
                        "attempt": {
                            "id": att["id"],
                            "exam_id": att["exam_id"],
                            "user_id": att["user_id"],
                            "full_name": att["full_name"],
                            "username": att["username"],
                            "class_name": att["class_name"],
                            "started_at": att["started_at"],
                            "submitted_at": att["submitted_at"],
                            "duration_seconds": att["duration_seconds"],
                            "score": att["score"],
                            "max_score": att["max_score"],
                            "part1_score": att["part1_score"],
                            "part2_score": att["part2_score"],
                            "part3_score": att["part3_score"],
                            "correct_count": att["correct_count"],
                            "total_questions": att["total_questions"],
                            "answers": answers,
                        },
                        "exam": {
                            "id": exam_row["id"],
                            "order_number": exam_row["order_number"],
                            "header_label": exam_row["header_label"] or "PHÒNG LUYỆN TẬP",
                            "title": exam_row["title"],
                            "subtitle": exam_row["subtitle"] or "",
                            "duration_minutes": exam_row["duration_minutes"] or (50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45),
                            "exam_format": exam_fmt,
                            "exam_format_label": get_exam_format_label(exam_fmt, len(content.get("mcq") or [])),
                            "content": content,
                        },
                        "result": result,
                    },
                )

            m_me_atts = re.match(r"^/api/mock-exams/(\d+)/attempts$", path)
            if m_me_atts:
                user = self.require_user(conn, qs)
                if not user:
                    return
                exam_id = int(m_me_atts.group(1))
                if user["role"] in ("admin", "teacher"):
                    rows = conn.execute(
                        """
                        SELECT a.id, a.exam_id, a.user_id, a.started_at, a.submitted_at,
                               a.duration_seconds, a.score, a.max_score, a.part1_score,
                               a.part2_score, a.part3_score, a.correct_count, a.total_questions,
                               u.full_name, u.username, u.class_name, u.role AS user_role
                        FROM mock_exam_attempts a
                        JOIN users u ON u.id = a.user_id
                        WHERE a.exam_id = ?
                        ORDER BY a.submitted_at DESC
                        """,
                        (exam_id,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT a.id, a.exam_id, a.user_id, a.started_at, a.submitted_at,
                               a.duration_seconds, a.score, a.max_score, a.part1_score,
                               a.part2_score, a.part3_score, a.correct_count, a.total_questions,
                               u.full_name, u.username, u.class_name, u.role AS user_role
                        FROM mock_exam_attempts a
                        JOIN users u ON u.id = a.user_id
                        WHERE a.exam_id = ? AND a.user_id = ?
                        ORDER BY a.submitted_at DESC
                        """,
                        (exam_id, user["id"]),
                    ).fetchall()
                return self.send_json(200, {"attempts": [dict(r) for r in rows]})

            m_me_one = re.match(r"^/api/mock-exams/(\d+)$", path)
            if m_me_one:
                user = self.require_user(conn, qs)
                if not user:
                    return
                exam_id = int(m_me_one.group(1))
                row = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (exam_id,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy đề thi thử."})
                content = json.loads(row["content_json"])
                exam_fmt = resolve_exam_format(content)
                include_keys = (qs.get("include_keys", ["0"])[0] == "1") and user["role"] in ("admin", "teacher")
                if not include_keys:
                    # Ẩn hoàn toàn đáp án & lời giải khi học sinh đang làm bài
                    sanitized = {
                        "exam_format": exam_fmt,
                        "mcq": [
                            {
                                "id": q.get("id"),
                                "orig_num": q.get("orig_num"),
                                "question": q.get("question", ""),
                                "images": q.get("images") or [],
                                "tables": q.get("tables") or [],
                                "options": q.get("options") or [],
                            }
                            for q in (content.get("mcq") or [])
                        ],
                        "true_false": [
                            {
                                "id": q.get("id"),
                                "orig_num": q.get("orig_num"),
                                "question": q.get("question", ""),
                                "images": q.get("images") or [],
                                "tables": q.get("tables") or [],
                                "statements": [
                                    {"key": st.get("key"), "text": st.get("text", "")}
                                    for st in (q.get("statements") or [])
                                ],
                            }
                            for q in (content.get("true_false") or [])
                        ],
                        "short_answer": [
                            {
                                "id": q.get("id"),
                                "orig_num": q.get("orig_num"),
                                "question": q.get("question", ""),
                                "images": q.get("images") or [],
                                "tables": q.get("tables") or [],
                            }
                            for q in (content.get("short_answer") or [])
                        ],
                    }
                    content_out = sanitized
                else:
                    content_out = dict(content)
                    content_out["exam_format"] = exam_fmt

                return self.send_json(
                    200,
                    {
                        "exam": {
                            "id": row["id"],
                            "order_number": row["order_number"],
                            "header_label": row["header_label"] or "PHÒNG LUYỆN TẬP",
                            "title": row["title"] or f"Đề số {row['order_number']}",
                            "subtitle": row["subtitle"] or "",
                            "duration_minutes": row["duration_minutes"] or (50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45),
                            "exam_format": exam_fmt,
                            "exam_format_label": get_exam_format_label(exam_fmt, len(content.get("mcq") or [])),
                            "source_filename": row["source_filename"] or "",
                            "question_count": row["question_count"],
                            "max_score": row["max_score"],
                            "created_by_name": row["created_by_name"] or "",
                            "created_at": row["created_at"],
                            "content": content_out,
                        }
                    },
                )

            # ------------------ BÀI GIẢNG TƯƠNG TÁC POWERPOINT & LỒNG TIẾNG 3B (GET) ------------------
            if path == "/api/lectures":
                user = self.require_user(conn, qs)
                if not user:
                    return
                if user["role"] == "student":
                    lock_st = get_student_active_graded_lock(conn, int(user["id"]))
                    if lock_st and lock_st.get("lock_study_content"):
                        return self.send_json(
                            200,
                            {
                                "lectures": [],
                                "study_locked_during_exam": True,
                                "locked_exam_title": lock_st.get("exam_title") or "",
                            },
                        )
                topic_id = (qs.get("topic_id", [""])[0] or "").strip()
                include_drafts = (qs.get("include_drafts", ["0"])[0] == "1") and user["role"] in ("admin", "teacher")
                items = list_lectures(conn, topic_id=topic_id, user=user, include_drafts=include_drafts)
                return self.send_json(200, {"lectures": items})

            if path == "/api/staff/lectures/local-pptx":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                return self.send_json(200, list_local_pptx_files(conn))

            if path == "/api/staff/lectures/voice-status":
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                try:
                    seed_preloaded_voice_profiles(conn)
                except Exception:
                    pass
                vs_url = (qs.get("voicestudio_url", [""])[0] or "").strip()
                vs_key = (qs.get("voicestudio_api_key", [""])[0] or "").strip()
                return self.send_json(
                    200,
                    {
                        "env": check_3b_environment(voicestudio_url=vs_url, voicestudio_api_key=vs_key),
                        "profiles": list_voice_profiles(conn),
                    },
                )

            m_lec_tts = re.match(r"^/api/staff/lectures/([a-zA-Z0-9_-]+)/tts-status$", path)
            if m_lec_tts:
                staff = self.require_teacher(conn, qs)
                if not staff:
                    return
                luid = m_lec_tts.group(1)
                job = get_synthesis_job_status(luid)
                detail = get_lecture_detail(conn, luid, user=staff)
                return self.send_json(
                    200,
                    {
                        "job": job,
                        "lecture": detail,
                    },
                )

            m_lec_one = re.match(r"^/api/lectures/([a-zA-Z0-9_-]+)$", path)
            if m_lec_one:
                user = self.require_user(conn, qs)
                if not user:
                    return
                if user["role"] == "student":
                    lock_st = get_student_active_graded_lock(conn, int(user["id"]))
                    if lock_st and lock_st.get("lock_study_content"):
                        return self.send_json(
                            423,
                            {"error": "Nội dung bài giảng đang tạm khóa trong khi em làm bài Kiểm tra lấy điểm."},
                        )
                detail = get_lecture_detail(conn, m_lec_one.group(1), user=user)
                if not detail:
                    return self.send_json(404, {"error": "Không tìm thấy bài giảng tương tác."})
                return self.send_json(200, {"lecture": detail})

            return self.send_json(404, {"error": "API endpoint không tồn tại."})
        finally:
            conn.close()

    # ---------------------- POST ROUTES ----------------------
    def do_POST(self):
        try:
            self._handle_post()
        except _PayloadTooLargeError:
            max_mb = int(MAX_BODY_BYTES // (1024 * 1024))
            self.send_json(
                413,
                {
                    "error": f"File vượt quá giới hạn dung lượng tải qua web ({max_mb} MB). Với file PowerPoint rất nặng, hãy đặt vào thư mục 'GIÁO ÁN ĐIỆN TỬ' và chọn Nhập trực tiếp!"
                },
            )
        except _IncompleteUploadError as e:
            self.send_json(400, {"error": str(e)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except Exception as e:
            traceback.print_exc()
            try:
                self.send_json(500, {"error": f"Hệ thống đang bận, vui lòng thử lại ({type(e).__name__})."})
            except Exception:
                pass

    def _parse_upload_request(self, qs):
        ctype = (self.headers.get("Content-Type") or "").lower()
        if "application/octet-stream" in ctype:
            file_bytes = self.read_raw_body()
            filename = (qs.get("filename", [""])[0] or "").strip()
            meta = {
                "filename": filename,
                "order_index": qs.get("order_index", [""])[0],
                "title": (qs.get("title", [""])[0] or "").strip(),
                "subtitle": (qs.get("subtitle", [""])[0] or "").strip(),
                "id": (qs.get("id", [""])[0] or "").strip(),
                "exam_format": (qs.get("exam_format", [""])[0] or "").strip(),
                "preview_only": qs.get("preview_only", ["1"])[0] not in ("0", "false", "False"),
                "replace_review": qs.get("replace_review", ["1"])[0] not in ("0", "false", "False"),
            }
            sec_raw = qs.get("sections", [""])[0]
            if sec_raw:
                try:
                    meta["sections"] = json.loads(sec_raw)
                except Exception:
                    pass
            return meta, file_bytes

        body = self.read_json_body()
        content_b64 = body.get("content_base64") or ""
        file_bytes = base64.b64decode(content_b64) if content_b64 else b""
        return body, file_bytes

    def _handle_post(self):
        parsed = urlparse(self.path)
        path = strip_base_path(parsed.path)
        qs = parse_qs(parsed.query)

        # Xử lý đọc & phân tích file Word/PDF NGOÀI DB_LOCK để không làm nghẽn request của học sinh
        if path == "/api/topics/preview-new-file":
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_preview_new_topic_file(meta, file_bytes, qs)

        if path == "/api/mock-exams/parse":
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_parse_mock_exam_file(meta, file_bytes, qs)

        if path == "/api/staff/exam-mixer/parse-docx":
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_parse_word_exam_for_mixer(meta, file_bytes, qs)

        if path == "/api/staff/exam-mixer/load-sample":
            body = self.read_json_body()
            return self._handle_load_sample_exam_for_mixer(body, qs)

        m_imp = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/import-file$", path)
        if m_imp:
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_import_topic_file(m_imp.group(1), meta, file_bytes, qs)

        m_banner = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/banner$", path)
        if m_banner:
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_upload_topic_banner(m_banner.group(1), meta, file_bytes, qs)

        m_qimg = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/review-question/upload-image$", path)
        if m_qimg:
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_upload_review_question_image(m_qimg.group(1), meta, file_bytes, qs)

        m_qparse = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/review-questions/parse-file$", path)
        if m_qparse:
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_parse_review_questions_file(m_qparse.group(1), meta, file_bytes, qs)

        # ---- BÀI GIẢNG TƯƠNG TÁC: UPLOAD PPTX / NHẬP TỪ GIÁO ÁN ĐIỆN TỬ / VOICE PROFILE / THU ÂM SLIDE ----
        if path == "/api/staff/lectures/import-upload":
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_import_pptx_upload(meta, file_bytes, qs)

        if path == "/api/staff/lectures/import-local":
            body = self.read_json_body()
            return self._handle_import_pptx_local(body, qs)

        if path == "/api/staff/lectures/voice-profiles":
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_upload_voice_profile(meta, file_bytes, qs)

        m_slide_aud = re.match(r"^/api/staff/lectures/([a-zA-Z0-9_-]+)/slides/(\d+)/audio$", path)
        if m_slide_aud:
            meta, file_bytes = self._parse_upload_request(qs)
            return self._handle_upload_slide_audio(m_slide_aud.group(1), int(m_slide_aud.group(2)), meta, file_bytes, qs)

        m_lec_synth = re.match(r"^/api/staff/lectures/([a-zA-Z0-9_-]+)/synthesize-voice$", path)
        if m_lec_synth:
            body = self.read_json_body()
            return self._handle_synthesize_lecture_voice(m_lec_synth.group(1), body, qs)

        body = self.read_json_body()

        with DB_LOCK:
            conn = get_conn()
            try:
                self._dispatch_post(conn, path, qs, body)
            finally:
                conn.close()

    def _handle_import_pptx_upload(self, meta, file_bytes: bytes, qs):
        """Admin & Giáo viên: Tải lên tệp PowerPoint (.pptx) để tạo Bài giảng tương tác (hiệu ứng + tự động lồng tiếng đồng nhất)."""
        filename = (meta.get("filename") or qs.get("filename", [""])[0] or "bai_giang.pptx").strip()
        topic_id = (meta.get("topic_id") or qs.get("topic_id", [""])[0] or "chu-de-1").strip()
        lesson_id = (meta.get("lesson_id") or qs.get("lesson_id", [""])[0] or "").strip()
        title_ov = (meta.get("title") or qs.get("title", [""])[0] or "").strip()
        subtitle_ov = (meta.get("subtitle") or qs.get("subtitle", [""])[0] or "").strip()
        auto_cp = (qs.get("auto_checkpoints", ["1"])[0] not in ("0", "false", "False")) if "auto_checkpoints" not in meta else bool(meta.get("auto_checkpoints", True))
        auto_voice = (qs.get("auto_voice", ["0"])[0] in ("1", "true", "True")) if "auto_voice" not in meta else bool(meta.get("auto_voice"))
        req_engine = (meta.get("engine") or qs.get("engine", ["auto"])[0] or "auto").strip()
        req_voice_id = (meta.get("voice_id") or qs.get("voice_id", [""])[0] or "").strip()
        vs_url = (meta.get("voicestudio_url") or qs.get("voicestudio_url", [""])[0] or "").strip()
        vs_key = (meta.get("voicestudio_api_key") or qs.get("voicestudio_api_key", [""])[0] or "").strip()
        req_profile = (meta.get("profile_uid") or qs.get("profile_uid", [""])[0] or "").strip()

        if not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn tệp PowerPoint (.pptx)."})
        if filename.lower().endswith(".ppt") and not filename.lower().endswith(".pptx"):
            return self.send_json(
                400,
                {
                    "error": "Tệp đang ở định dạng .ppt đời cũ. Vui lòng mở bằng PowerPoint -> Save As -> chọn .pptx rồi tải lại."
                },
            )

        res = None
        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_teacher(conn, qs, meta)
                if not staff:
                    return
                try:
                    res = create_lecture_from_pptx(
                        conn=conn,
                        pptx_source=file_bytes,
                        source_filename=filename,
                        topic_id=topic_id,
                        lesson_id=lesson_id,
                        title_override=title_ov,
                        subtitle_override=subtitle_ov,
                        source_type="upload",
                        auto_checkpoints=auto_cp,
                        actor=staff,
                    )
                except ValueError as ve:
                    return self.send_json(400, {"error": str(ve)})
                except Exception as exc:
                    return self.send_json(400, {"error": f"Không thể phân tích file PowerPoint: {exc}"})
            finally:
                conn.close()

        voice_job = None
        voice_msg = ""
        if auto_voice and res and res.get("lecture", {}).get("lecture_uid"):
            v_code, v_res = start_lecture_voice_synthesis(
                lecture_uid=res["lecture"]["lecture_uid"],
                profile_uid=req_profile,
                engine=req_engine,
                voice_id=req_voice_id,
                voicestudio_url=vs_url,
                voicestudio_api_key=vs_key,
            )
            if v_code == 202:
                voice_job = v_res.get("job")
                voice_msg = " Đang tự động tạo giọng đọc đồng nhất cho toàn bộ slide!"

        return self.send_json(
            201,
            {
                "ok": True,
                **res,
                "voice_job": voice_job,
                "message": f"Đã tạo bài giảng tương tác '{res['lecture']['title']}' ({res['stats']['slides_count']} slide · {res['stats'].get('total_animation_steps', 0)} bước hiệu ứng)!{voice_msg}",
            },
        )

    def _handle_import_pptx_local(self, body, qs):
        """Admin & Giáo viên: Nhập trực tiếp tệp PowerPoint (.pptx) từ thư mục 'GIÁO ÁN ĐIỆN TỬ' (không cần upload qua mạng)."""
        filename = (body.get("filename") or "").strip()
        topic_id = (body.get("topic_id") or "chu-de-1").strip()
        lesson_id = (body.get("lesson_id") or "").strip()
        title_ov = (body.get("title") or "").strip()
        subtitle_ov = (body.get("subtitle") or "").strip()
        auto_cp = bool(body.get("auto_checkpoints", True))
        auto_voice = bool(body.get("auto_voice", False))
        req_engine = str(body.get("engine") or "auto").strip()
        req_voice_id = str(body.get("voice_id") or "").strip()
        vs_url = str(body.get("voicestudio_url") or "").strip()
        vs_key = str(body.get("voicestudio_api_key") or "").strip()
        req_profile = str(body.get("profile_uid") or "").strip()

        if not filename:
            return self.send_json(400, {"error": "Vui lòng chọn tệp PowerPoint trong thư mục 'GIÁO ÁN ĐIỆN TỬ'."})
        fpath = resolve_local_pptx_path(filename)
        if not fpath:
            return self.send_json(404, {"error": f"Không tìm thấy tệp '{filename}' trong thư mục 'GIÁO ÁN ĐIỆN TỬ'."})
        if fpath.lower().endswith(".ppt") and not fpath.lower().endswith(".pptx"):
            return self.send_json(
                400,
                {
                    "error": "Tệp này ở định dạng .ppt đời cũ. Hãy mở bằng PowerPoint trên máy Mac -> File -> Save As -> .pptx."
                },
            )

        res = None
        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                try:
                    res = create_lecture_from_pptx(
                        conn=conn,
                        pptx_source=fpath,
                        source_filename=filename,
                        topic_id=topic_id,
                        lesson_id=lesson_id,
                        title_override=title_ov,
                        subtitle_override=subtitle_ov,
                        source_type="local_folder",
                        auto_checkpoints=auto_cp,
                        actor=staff,
                    )
                except ValueError as ve:
                    return self.send_json(400, {"error": str(ve)})
                except Exception as exc:
                    return self.send_json(400, {"error": f"Lỗi khi chuyển đổi PowerPoint: {exc}"})
            finally:
                conn.close()

        voice_job = None
        voice_msg = ""
        if auto_voice and res and res.get("lecture", {}).get("lecture_uid"):
            v_code, v_res = start_lecture_voice_synthesis(
                lecture_uid=res["lecture"]["lecture_uid"],
                profile_uid=req_profile,
                engine=req_engine,
                voice_id=req_voice_id,
                voicestudio_url=vs_url,
                voicestudio_api_key=vs_key,
            )
            if v_code == 202:
                voice_job = v_res.get("job")
                voice_msg = " Đang tự động tạo giọng đọc đồng nhất theo từng hiệu ứng slide!"

        return self.send_json(
            201,
            {
                "ok": True,
                **res,
                "voice_job": voice_job,
                "message": f"Đã tạo tức thì bài giảng '{res['lecture']['title']}' ({res['stats']['slides_count']} slide · {res['stats'].get('total_animation_steps', 0)} bước hiệu ứng)!{voice_msg}",
            },
        )

    def _handle_upload_voice_profile(self, meta, file_bytes: bytes, qs):
        """Admin & Giáo viên: Tải lên bản thu âm mẫu giọng Thầy cho Phương án 3B."""
        filename = (meta.get("filename") or qs.get("filename", [""])[0] or "voice_sample.m4a").strip()
        name = (meta.get("name") or qs.get("name", [""])[0] or "").strip()
        transcript = (meta.get("transcript") or qs.get("transcript", [""])[0] or "").strip()
        try:
            dur = float(meta.get("duration_seconds") or qs.get("duration_seconds", ["0"])[0] or 0)
        except Exception:
            dur = 0.0
        set_def = (qs.get("set_default", ["1"])[0] not in ("0", "false", "False")) if "set_default" not in meta else bool(meta.get("set_default", True))

        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_teacher(conn, qs, meta)
                if not staff:
                    return
                code, res = create_voice_profile(
                    conn=conn,
                    audio_bytes=file_bytes,
                    filename=filename,
                    name=name,
                    transcript=transcript,
                    duration_seconds=dur,
                    set_default=set_def,
                    actor=staff,
                )
                return self.send_json(code, res)
            finally:
                conn.close()

    def _handle_upload_slide_audio(self, lecture_uid: str, slide_index: int, meta, file_bytes: bytes, qs):
        """Admin & Giáo viên: Lưu bản ghi âm trực tiếp bằng micro hoặc tải file âm thanh riêng cho 1 slide."""
        filename = (meta.get("filename") or qs.get("filename", [""])[0] or "slide_record.webm").strip()
        source = (meta.get("audio_source") or qs.get("audio_source", ["recorded"])[0] or "recorded").strip()
        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_teacher(conn, qs, meta)
                if not staff:
                    return
                code, res = save_slide_audio_bytes(
                    conn=conn,
                    lecture_uid=lecture_uid,
                    slide_index=slide_index,
                    audio_bytes=file_bytes,
                    filename=filename,
                    audio_source=source,
                )
                return self.send_json(code, res)
            finally:
                conn.close()

    def _handle_synthesize_lecture_voice(self, lecture_uid: str, body, qs):
        """Admin & Giáo viên: Kích hoạt tiến trình lồng tiếng đồng nhất theo từng hiệu ứng slide (Phương án C) ngoài DB_LOCK."""
        conn = get_conn()
        try:
            staff = self.require_teacher(conn, qs, body)
            if not staff:
                return
        finally:
            conn.close()

        raw_sidx = body.get("slide_index")
        sidx = int(raw_sidx) if raw_sidx is not None and str(raw_sidx) != "" else None
        code, res_s = start_lecture_voice_synthesis(
            lecture_uid=lecture_uid,
            profile_uid=str(body.get("profile_uid") or "").strip(),
            slide_index=sidx,
            engine=str(body.get("engine") or "auto").strip(),
            voice_id=str(body.get("voice_id") or "").strip(),
            voicestudio_url=str(body.get("voicestudio_url") or "").strip(),
            voicestudio_api_key=str(body.get("voicestudio_api_key") or "").strip(),
            speech_rate=str(body.get("speech_rate") or "+0%").strip(),
            force_regenerate=bool(body.get("force_regenerate")),
        )
        return self.send_json(code, res_s)

    def _handle_upload_topic_banner(self, tid: str, body, file_bytes: bytes, qs):
        filename = (body.get("filename") or "banner.png").strip()
        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_admin(conn, qs, body)
                if not staff:
                    return
                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                try:
                    banner_url = _save_topic_banner_file(tid, file_bytes, filename)
                except ValueError as ve:
                    return self.send_json(400, {"error": str(ve)})
                content = json.loads(row["content_json"])
                content["id"] = tid
                content["banner_image"] = banner_url
                ts = now_iso()
                conn.execute(
                    "UPDATE topics SET content_json = ?, updated_by = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(content, ensure_ascii=False), staff["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic_id": tid,
                        "banner_image": banner_url,
                        "updated_at": ts,
                        "message": f"Đã cập nhật ảnh banner cho '{row['title']}'!",
                    },
                )
            finally:
                conn.close()

    def _handle_upload_review_question_image(self, tid: str, body, file_bytes: bytes, qs):
        """Admin & Teacher: Tải lên ảnh minh họa cho câu hỏi trong Hệ thống ôn tập."""
        filename = (body.get("filename") or "question-image.png").strip()
        with DB_LOCK:
            conn = get_conn()
            try:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                row = conn.execute("SELECT id FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                try:
                    image_url = _save_review_question_image(tid, file_bytes, filename)
                except ValueError as ve:
                    return self.send_json(400, {"error": str(ve)})
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic_id": tid,
                        "image_url": image_url,
                        "message": "Đã tải ảnh minh họa thành công!",
                    },
                )
            finally:
                conn.close()

    def _handle_parse_mock_exam_file(self, body, file_bytes: bytes, qs):
        filename = (body.get("filename") or "").strip()
        if not filename or not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn tệp đề thi Word (.docx) hoặc PDF (.pdf)."})

        conn = get_conn()
        try:
            staff = self.require_teacher(conn, qs, body)
            if not staff:
                return
            row = conn.execute("SELECT COALESCE(MAX(order_number), 0) AS mx FROM mock_exams").fetchone()
            next_order = int((row["mx"] if row else 0) or 0) + 1
        finally:
            conn.close()

        req_fmt = (body.get("exam_format") or qs.get("exam_format", ["auto"])[0] or "auto").strip()
        try:
            parsed = parse_mock_exam_document(
                file_bytes,
                filename,
                next_order_number=next_order,
                requested_format=req_fmt,
            )
        except Exception as e:
            return self.send_json(400, {"error": f"Lỗi khi phân tích đề thi: {e}"})

        return self.send_json(200, {"ok": True, **parsed})

    def _handle_parse_review_questions_file(self, tid: str, body, file_bytes: bytes, qs):
        """
        Admin & Teacher: Phân tích file Word (.docx) hoặc PDF (.pdf) thành danh sách câu hỏi ôn tập 3 phần
        áp dụng ĐÚNG quy tắc nhận diện câu hỏi, gạch chân / A. / Giải chi tiết / bảng đáp án & chuẩn hoá SGK hiện tại.
        """
        filename = (body.get("filename") or "").strip()
        if not filename or not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn tệp Word (.docx) hoặc PDF (.pdf) chứa câu hỏi."})
        ext = os.path.splitext(filename)[1].lower()
        if ext not in (".docx", ".pdf"):
            return self.send_json(400, {"error": "Chỉ hỗ trợ định dạng file Word (.docx) hoặc PDF (.pdf)."})

        req_lesson_id = (body.get("lesson_id") or qs.get("lesson_id", [""])[0] or "").strip()
        req_level = (body.get("cognitive_level") or qs.get("cognitive_level", ["thong_hieu"])[0] or "thong_hieu").strip().lower()
        if req_level not in ("nhan_biet", "thong_hieu", "van_dung"):
            req_level = "thong_hieu"

        conn = get_conn()
        try:
            staff = self.require_teacher(conn, qs, body)
            if not staff:
                return
            row = conn.execute("SELECT id, title, content_json FROM topics WHERE id = ?", (tid,)).fetchone()
            if not row:
                return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
            topic_obj = json.loads(row["content_json"] or "{}")
            lessons = topic_obj.get("lessons") or []
        finally:
            conn.close()

        ls_obj = next((l for l in lessons if l.get("id") == req_lesson_id), None) if req_lesson_id else (lessons[0] if lessons else None)
        lesson_id = ls_obj.get("id", "") if ls_obj else ""
        lesson_num = ls_obj.get("number", "") if ls_obj else ""

        try:
            parsed = parse_mock_exam_document(file_bytes, filename, next_order_number=1)
        except Exception as e:
            return self.send_json(400, {"error": f"Không thể đọc & phân tích file câu hỏi: {e}"})

        def _detect_level(text: str, fallback: str) -> str:
            t = str(text or "")
            if re.search(r"(?:\[\s*NB\s*\]|\(\s*Nhận\s+biết\s*\)|Mức\s+độ\s*:\s*Nhận\s+biết)", t, re.IGNORECASE):
                return "nhan_biet"
            if re.search(r"(?:\[\s*VDC?\s*\]|\(\s*Vận\s+dụng(?:\s+cao)?\s*\)|Mức\s+độ\s*:\s*Vận\s+dụng)", t, re.IGNORECASE):
                return "van_dung"
            if re.search(r"(?:\[\s*TH\s*\]|\(\s*(?:Thông\s+)?hiểu\s*\)|Mức\s+độ\s*:\s*(?:Thông\s+)?hiểu)", t, re.IGNORECASE):
                return "thong_hieu"
            return fallback

        raw_content = (parsed.get("draft") or {}).get("content") or {}
        batch_tag = secrets.token_hex(3)

        mcq_out = []
        for idx, q in enumerate(raw_content.get("mcq") or [], 1):
            opts = [str(o or "").strip() for o in (q.get("options") or [])]
            if len(opts) < 2:
                continue
            corr = q.get("correct_index")
            if corr is not None:
                try:
                    corr = int(corr)
                    if corr < 0 or corr >= len(opts):
                        corr = None
                except Exception:
                    corr = None
            q_txt = str(q.get("question") or "").strip()
            exp_txt = str(q.get("explanation") or "").strip()
            mcq_out.append(
                {
                    "id": f"{tid}-mcq-{batch_tag}-{idx}",
                    "orig_num": int(q.get("orig_num") or idx),
                    "lesson_id": lesson_id,
                    "lesson": lesson_num,
                    "cognitive_level": _detect_level(f"{q_txt}\n{exp_txt}", req_level),
                    "question": q_txt,
                    "images": q.get("images") or [],
                    "tables": q.get("tables") or [],
                    "options": opts[:4],
                    "correct_index": corr,
                    "answer_key_ready": corr is not None,
                    "explanation": exp_txt,
                }
            )

        tf_out = []
        for idx, q in enumerate(raw_content.get("true_false") or [], 1):
            raw_stmts = q.get("statements") or []
            stmts = []
            for si, st in enumerate(raw_stmts[:4]):
                if not isinstance(st, dict):
                    continue
                ans_v = st.get("answer")
                if ans_v is not None:
                    ans_v = bool(ans_v)
                stmts.append(
                    {
                        "key": str(st.get("key") or chr(97 + si)).strip().lower()[:1] or chr(97 + si),
                        "text": str(st.get("text") or "").strip(),
                        "answer": ans_v,
                        "explanation": str(st.get("explanation") or "").strip(),
                    }
                )
            if not stmts:
                continue
            stem_txt = str(q.get("stem") or q.get("question") or "").strip()
            exp_txt = str(q.get("explanation") or "").strip()
            tf_out.append(
                {
                    "id": f"{tid}-tf-{batch_tag}-{idx}",
                    "orig_num": int(q.get("orig_num") or idx),
                    "lesson_id": lesson_id,
                    "lesson": lesson_num,
                    "cognitive_level": _detect_level(f"{stem_txt}\n{exp_txt}", req_level),
                    "stem": stem_txt,
                    "images": q.get("images") or [],
                    "tables": q.get("tables") or [],
                    "statements": stmts,
                    "answer_key_ready": all(s["answer"] is not None for s in stmts),
                    "explanation": exp_txt,
                }
            )

        sa_out = []
        for idx, q in enumerate(raw_content.get("short_answer") or [], 1):
            acc = [str(x).strip() for x in (q.get("accepted_answers") or []) if str(x).strip()]
            q_txt = str(q.get("question") or "").strip()
            exp_txt = str(q.get("explanation") or "").strip()
            if not q_txt:
                continue
            sa_out.append(
                {
                    "id": f"{tid}-sa-{batch_tag}-{idx}",
                    "orig_num": int(q.get("orig_num") or idx),
                    "lesson_id": lesson_id,
                    "lesson": lesson_num,
                    "cognitive_level": _detect_level(f"{q_txt}\n{exp_txt}", req_level),
                    "question": q_txt,
                    "images": q.get("images") or [],
                    "tables": q.get("tables") or [],
                    "accepted_answers": acc,
                    "answer_key_ready": len(acc) > 0,
                    "explanation": exp_txt,
                }
            )

        mcq_keyed = sum(1 for q in mcq_out if q["answer_key_ready"])
        tf_keyed = sum(1 for q in tf_out if q["answer_key_ready"])
        sa_keyed = sum(1 for q in sa_out if q["answer_key_ready"])
        total_q = len(mcq_out) + len(tf_out) + len(sa_out)
        total_imgs = sum(len(q.get("images") or []) for q in (mcq_out + tf_out + sa_out))
        total_tbls = sum(len(q.get("tables") or []) for q in (mcq_out + tf_out + sa_out))

        return self.send_json(
            200,
            {
                "ok": True,
                "filename": filename,
                "topic_id": tid,
                "questions": {
                    "mcq": mcq_out,
                    "true_false": tf_out,
                    "short_answer": sa_out,
                },
                "stats": {
                    "total_questions": total_q,
                    "mcq_count": len(mcq_out),
                    "tf_count": len(tf_out),
                    "sa_count": len(sa_out),
                    "mcq_keyed": mcq_keyed,
                    "tf_keyed": tf_keyed,
                    "sa_keyed": sa_keyed,
                    "total_keyed": mcq_keyed + tf_keyed + sa_keyed,
                    "images_count": total_imgs,
                    "tables_count": total_tbls,
                },
                "spelling_report": parsed.get("spelling_report") or {},
                "warnings": parsed.get("warnings") or [],
            },
        )

    def _handle_parse_word_exam_for_mixer(self, body, file_bytes: bytes, qs):
        """Phân tích file Word (.docx) đề kiểm tra để Quản trị viên / Giáo viên trộn đề (nhận diện gạch chân, A., Giải chi tiết)."""
        filename = (body.get("filename") or "").strip()
        if not filename or not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn tệp đề kiểm tra Word (.docx)."})
        ext = os.path.splitext(filename)[1].lower()
        if ext != ".docx":
            return self.send_json(400, {"error": "Tính năng trộn đề kiểm tra hỗ trợ tệp định dạng Word (.docx)."})

        conn = get_conn()
        try:
            staff = self.require_teacher(conn, qs, body)
            if not staff:
                return
        finally:
            conn.close()

        try:
            parsed = parse_mock_exam_document(file_bytes, filename, next_order_number=1)
        except Exception as e:
            return self.send_json(400, {"error": f"Lỗi khi đọc & phân tích file Word: {e}"})

        return self.send_json(
            200,
            {
                "ok": True,
                "source_filename": filename,
                "content": parsed["draft"]["content"],
                "stats": parsed["stats"],
                "warnings": parsed.get("warnings") or [],
                "spelling_report": parsed.get("spelling_report") or {},
            },
        )

    def _handle_load_sample_exam_for_mixer(self, body, qs):
        """Nạp trực tiếp 1 tệp đề mẫu từ thư mục FILE ĐỀ MẪU để Quản trị viên / Giáo viên kiểm tra & trộn thử."""
        conn = get_conn()
        try:
            staff = self.require_teacher(conn, qs, body)
            if not staff:
                return
        finally:
            conn.close()

        fname = (body.get("filename") or "").strip()
        fpath = _resolve_sample_exam_path(fname)
        if not fpath:
            return self.send_json(404, {"error": "Không tìm thấy tệp đề mẫu trong thư mục FILE ĐỀ MẪU."})

        try:
            with open(fpath, "rb") as f:
                file_bytes = f.read()
            parsed = parse_mock_exam_document(file_bytes, os.path.basename(fpath), next_order_number=1)
        except Exception as e:
            return self.send_json(400, {"error": f"Lỗi khi phân tích file đề mẫu: {e}"})

        return self.send_json(
            200,
            {
                "ok": True,
                "source_filename": unicodedata.normalize("NFC", os.path.basename(fpath)),
                "content": parsed["draft"]["content"],
                "stats": parsed["stats"],
                "warnings": parsed.get("warnings") or [],
                "spelling_report": parsed.get("spelling_report") or {},
            },
        )

    def _handle_preview_new_topic_file(self, body, file_bytes: bytes, qs):
        filename = (body.get("filename") or "").strip()
        if not filename or not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn file Word (.docx) hoặc PDF (.pdf)."})

        ext = os.path.splitext(filename)[1].lower()
        if ext not in (".docx", ".pdf", ".txt", ".md"):
            return self.send_json(400, {"error": "Chỉ hỗ trợ file Word (.docx), PDF (.pdf) hoặc văn bản (.txt)."})

        conn = get_conn()
        try:
            teacher = self.require_admin(conn, qs, body)
            if not teacher:
                return
            max_ord = conn.execute("SELECT COALESCE(MAX(order_index), 0) FROM topics").fetchone()[0]
            order_index = int(body.get("order_index") or (max_ord + 1))
            tid = (body.get("id") or "").strip()
            if not tid:
                base_tid = f"chu-de-{order_index}"
                if conn.execute("SELECT id FROM topics WHERE id = ?", (base_tid,)).fetchone():
                    tid = f"{base_tid}-{secrets.token_hex(2)}"
                else:
                    tid = base_tid
        finally:
            conn.close()

        custom_title = (body.get("title") or "").strip()
        custom_subtitle = (body.get("subtitle") or "").strip()

        try:
            parsed = parse_document_to_topic(
                file_bytes,
                filename,
                tid,
                {"id": tid, "order_index": order_index, "title": custom_title},
            )
        except Exception as e:
            return self.send_json(400, {"error": f"Lỗi khi đọc & trích xuất file: {e}"})

        extracted = parsed["extracted"]
        extracted["id"] = tid
        extracted["order_index"] = order_index
        if custom_title:
            extracted["title"] = custom_title
        elif not re.match(r"^Chủ đề\s*\d+", extracted["title"], re.IGNORECASE):
            extracted["title"] = f"Chủ đề {order_index}. {extracted['title']}"
        if custom_subtitle:
            extracted["subtitle"] = custom_subtitle

        return self.send_json(
            200,
            {
                "ok": True,
                "topic_id": tid,
                "order_index": order_index,
                "preview": parsed,
            },
        )

    def _handle_import_topic_file(self, tid: str, body, file_bytes: bytes, qs):
        filename = (body.get("filename") or "").strip()
        preview_only = bool(body.get("preview_only", True))
        sections = body.get("sections") or {
            "theory": True,
            "knowledge": True,
            "video": True,
            "review": True,
        }
        replace_review = bool(body.get("replace_review", True))

        if not filename or not file_bytes:
            return self.send_json(400, {"error": "Vui lòng chọn file tài liệu (.docx, .pdf hoặc .txt)."})

        conn = get_conn()
        try:
            teacher = self.require_admin(conn, qs, body)
            if not teacher:
                return
            row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
            if not row:
                return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
            existing = json.loads(row["content_json"])
            teacher_id = teacher["id"]
        finally:
            conn.close()

        try:
            parsed = parse_document_to_topic(file_bytes, filename, tid, existing)
        except Exception as e:
            return self.send_json(400, {"error": f"Lỗi khi đọc & trích xuất file: {e}"})

        if preview_only:
            return self.send_json(200, {"ok": True, "preview": parsed})

        ext_data = parsed["extracted"]
        with DB_LOCK:
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                merged = json.loads(row["content_json"])
                merged["status"] = "published"
                merged["source_note"] = ext_data["source_note"]

                if sections.get("theory") and ext_data["lessons"]:
                    merged["title"] = ext_data["title"] or merged["title"]
                    merged["lessons"] = ext_data["lessons"]
                if sections.get("knowledge"):
                    ks = ext_data["knowledge_system"]
                    if ks.get("mindmap", {}).get("branches") or ks.get("comparison_tables") or ks.get("units"):
                        merged["knowledge_system"] = ks
                if sections.get("video") and (ext_data.get("interactive_video") or {}).get("scenes"):
                    merged["interactive_video"] = ext_data["interactive_video"]
                if sections.get("review"):
                    rev = ext_data["review"]
                    if replace_review:
                        if rev["mcq"] or rev["true_false"] or rev["short_answer"]:
                            merged["review"] = rev
                    else:
                        merged.setdefault("review", {"mcq": [], "true_false": [], "short_answer": []})
                        merged["review"]["mcq"].extend(rev["mcq"])
                        merged["review"]["true_false"].extend(rev["true_false"])
                        merged["review"]["short_answer"].extend(rev["short_answer"])

                ts = now_iso()
                conn.execute(
                    """
                    UPDATE topics
                    SET title = ?, status = 'published', content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (merged["title"], json.dumps(merged, ensure_ascii=False), teacher_id, ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic": merged,
                        "stats": parsed["stats"],
                        "message": f"Đã trích xuất và cập nhật 100% dữ liệu từ file '{filename}'!",
                    },
                )
            finally:
                conn.close()

    def _dispatch_post(self, conn, path, qs, body):
        if True:
            if path == "/api/auth/register":
                return self.send_json(
                    403,
                    {
                        "error": "Hệ thống không mở tự đăng ký. Tài khoản Giáo viên do Quản trị viên cấp; tài khoản Học sinh do Quản trị viên hoặc Giáo viên cấp."
                    },
                )

            if path == "/api/auth/login":
                identifier = (body.get("identifier") or body.get("username") or "").strip().lower()
                password = body.get("password") or ""
                expected_role = (body.get("role") or "").strip().lower()
                if not identifier or not password:
                    return self.send_json(400, {"error": "Vui lòng nhập tên đăng nhập và mật khẩu."})

                user_row = conn.execute(
                    "SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?",
                    (identifier, identifier),
                ).fetchone()
                if not user_row or not verify_password(password, user_row["password_hash"]):
                    return self.send_json(401, {"error": "Tên đăng nhập hoặc mật khẩu chưa chính xác."})

                u_keys = user_row.keys()
                u_locked = bool(user_row["is_locked"]) if "is_locked" in u_keys else False
                u_status = str(user_row["account_status"] if "account_status" in u_keys else "active").lower()
                if u_locked or u_status in ("locked", "pending_verify"):
                    return self.send_json(
                        403,
                        {
                            "error": "Tài khoản này đang bị khóa hoặc chờ xác minh phân quyền. Vui lòng liên hệ Quản trị viên để khôi phục."
                        },
                    )

                role_names = {"admin": "Quản trị viên", "teacher": "Giáo viên", "student": "Học sinh"}
                if str(user_row["role"] or "").lower() not in role_names:
                    return self.send_json(403, {"error": "Tài khoản chưa được phân quyền hợp lệ."})
                if expected_role in role_names and user_row["role"] != expected_role:
                    return self.send_json(
                        403,
                        {
                            "error": f"Tài khoản '{user_row['username']}' thuộc quyền {role_names[user_row['role']]}. Vui lòng chọn đúng mục {role_names[user_row['role']]} để đăng nhập."
                        },
                    )

                token = create_token(conn, user_row["id"])
                record_login(conn, user_row["id"], self.client_address[0], self.headers.get("User-Agent", ""))
                multi_device_warning = None
                if user_row["role"] == "student":
                    md = handle_student_login_during_graded_exam(
                        conn,
                        int(user_row["id"]),
                        token,
                        ip_addr=self.client_address[0],
                        ua=self.headers.get("User-Agent", ""),
                    )
                    if md:
                        if md.get("blocked_new_login"):
                            return self.send_json(
                                403,
                                {
                                    "error": "Tài khoản của bạn đang làm bài kiểm tra lấy điểm trên một thiết bị khác. Quy chế phòng thi không cho phép đăng nhập thiết bị thứ 2 cùng lúc!"
                                },
                            )
                        multi_device_warning = "Phát hiện đăng nhập từ thiết bị/trình duyệt thứ 2 khi đang kiểm tra lấy điểm. Phiên cũ đã bị đăng xuất và hệ thống đã ghi nhận vi phạm!"
                        if md.get("event", {}).get("should_auto_submit"):
                            submit_review_session(
                                conn,
                                user_id=int(user_row["id"]),
                                session_uid=md["session_uid"],
                                answers_override=None,
                                auto_timeout=True,
                                forced_reason=md["event"].get("forced_reason") or "Đăng nhập đa thiết bị khi đang kiểm tra",
                                submit_type="auto_violation",
                            )
                return self.send_json(
                    200,
                    {
                        "token": token,
                        "user": sanitize_user(user_row),
                        "multi_device_warning": multi_device_warning,
                    },
                )

            if path == "/api/auth/first-login-setup":
                user = self.require_user(conn, qs, body)
                if not user:
                    return
                full_name = (body.get("full_name") or "").strip()
                school_name = (body.get("school_name") or "").strip()
                class_name = (body.get("class_name") or "").strip()
                phone = (body.get("phone") or "").strip()
                new_password = body.get("new_password") or ""

                if user["role"] == "teacher":
                    if not full_name or not school_name or not phone or not new_password:
                        return self.send_json(
                            400,
                            {"error": "Giáo viên vui lòng nhập đầy đủ: Họ tên GV, Trường, Số điện thoại và Mật khẩu mới."},
                        )
                    if not class_name:
                        class_name = "Tổ Sinh học"
                elif user["role"] == "student":
                    # Khóa SBD -> Lớp và Trường đã được Quản trị viên / Excel thiết lập (học sinh không được tự sửa!)
                    locked_class = derive_class_from_sbd(user["username"]) or (user["class_name"] or "").strip()
                    if locked_class:
                        class_name = locked_class
                    locked_school = (user["school_name"] or "").strip()
                    if locked_school:
                        school_name = locked_school
                    if not full_name or not class_name or not school_name or not phone or not new_password:
                        return self.send_json(
                            400,
                            {"error": "Học sinh vui lòng nhập đầy đủ: Họ tên HS, Lớp, Trường, Số điện thoại và Mật khẩu mới."},
                        )
                else:
                    if not full_name or not new_password:
                        return self.send_json(400, {"error": "Vui lòng nhập đầy đủ thông tin và mật khẩu mới."})

                if len(new_password) < 6:
                    return self.send_json(400, {"error": "Mật khẩu mới cần tối thiểu 6 ký tự."})
                if new_password == DEFAULT_USER_PASSWORD or verify_password(new_password, user["password_hash"]):
                    return self.send_json(
                        400,
                        {"error": "Mật khẩu mới phải khác mật khẩu mặc định ban đầu."},
                    )

                ts = now_iso()
                conn.execute(
                    """
                    UPDATE users
                    SET full_name = ?, class_name = ?, school_name = ?, phone = ?,
                        password_hash = ?, must_change_password = 0, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        full_name,
                        class_name,
                        school_name,
                        phone,
                        hash_password(new_password),
                        ts,
                        user["id"],
                    ),
                )
                conn.commit()
                invalidate_token_cache(user_id=user["id"])
                if user["role"] == "student":
                    invalidate_honor_cache()
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                if updated["role"] in ("teacher", "student"):
                    record_password_change(conn, updated, reason="first_login_setup")
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "user": sanitize_user(updated),
                        "message": "Đã cập nhật thông tin cá nhân và mật khẩu mới thành công!",
                    },
                )

            if path == "/api/auth/logout":
                token = self.get_auth_token(qs, body)
                if token:
                    user = get_user_by_token(conn, token)
                    if user:
                        # Automatically close active study sessions when logging out
                        ts = now_iso()
                        actives = conn.execute(
                            "SELECT * FROM study_sessions WHERE user_id = ? AND status = 'active'",
                            (user["id"],),
                        ).fetchall()
                        for s in actives:
                            dur = calc_duration_seconds(s["enter_time"], ts)
                            conn.execute(
                                "UPDATE study_sessions SET status = 'completed', leave_time = ?, last_heartbeat = ?, duration_seconds = ? WHERE id = ?",
                                (ts, ts, dur, s["id"]),
                            )
                    conn.execute("DELETE FROM auth_tokens WHERE token = ?", (token,))
                    conn.commit()
                    invalidate_token_cache(token=token)
                return self.send_json(200, {"ok": True})

            # Session Attendance: Check-in (Vào lớp — CHỈ dành cho Học sinh)
            if path == "/api/sessions/checkin":
                user = self.require_student(conn, qs, body)
                if not user:
                    return
                topic_id = body.get("topic_id") or "chu-de-1"
                tab = body.get("tab") or "theory"
                ts = now_iso()

                # Close any lingering open session for this user first
                prev_actives = conn.execute(
                    "SELECT * FROM study_sessions WHERE user_id = ? AND status = 'active'",
                    (user["id"],),
                ).fetchall()
                for prev in prev_actives:
                    end_t = prev["last_heartbeat"] or ts
                    dur = calc_duration_seconds(prev["enter_time"], end_t)
                    conn.execute(
                        "UPDATE study_sessions SET status = 'completed', leave_time = ?, duration_seconds = ? WHERE id = ?",
                        (end_t, dur, prev["id"]),
                    )

                cur = conn.execute(
                    """
                    INSERT INTO study_sessions (user_id, topic_id, enter_time, last_heartbeat, duration_seconds, last_tab, status)
                    VALUES (?, ?, ?, ?, 0, ?, 'active')
                    """,
                    (user["id"], topic_id, ts, ts, tab),
                )
                conn.commit()
                sess = conn.execute("SELECT * FROM study_sessions WHERE id = ?", (cur.lastrowid,)).fetchone()
                honor_checkin = None
                try:
                    honor_checkin = record_daily_learning_activity(conn, int(user["id"]), source="session_checkin")
                except Exception:
                    honor_checkin = None
                return self.send_json(201, {"session": dict(sess), "honor_checkin": honor_checkin})

            # Bảng Vinh danh: Ghi nhận hoạt động học tập trong ngày (CHỈ dành cho Học sinh, tối đa 1 lần/ngày theo GMT+7)
            if path == "/api/honor/checkin":
                user = self.require_student(conn, qs, body)
                if not user:
                    return
                res_chk = record_daily_learning_activity(conn, int(user["id"]), source="workspace_checkin")
                return self.send_json(200, {"ok": True, "checkin": res_chk})

            # Session Attendance: Heartbeat (CHỈ Học sinh)
            if path == "/api/sessions/heartbeat":
                user = self.require_student(conn, qs, body)
                if not user:
                    return
                session_id = body.get("session_id")
                tab = body.get("tab")
                topic_id = body.get("topic_id")
                ts = now_iso()

                sess = conn.execute(
                    "SELECT * FROM study_sessions WHERE id = ? AND user_id = ?",
                    (session_id, user["id"]),
                ).fetchone()
                if not sess:
                    return self.send_json(404, {"error": "Không tìm thấy phiên học."})

                dur = calc_duration_seconds(sess["enter_time"], ts)
                conn.execute(
                    """
                    UPDATE study_sessions
                    SET last_heartbeat = ?, duration_seconds = ?,
                        last_tab = COALESCE(?, last_tab),
                        topic_id = COALESCE(?, topic_id)
                    WHERE id = ?
                    """,
                    (ts, dur, tab, topic_id, session_id),
                )
                conn.commit()
                return self.send_json(200, {"ok": True, "duration_seconds": dur, "last_heartbeat": ts})

            # Session Attendance: Check-out (CHỈ Học sinh — hỗ trợ cả navigator.sendBeacon)
            if path == "/api/sessions/checkout":
                user = self.require_student(conn, qs, body)
                if not user:
                    return
                session_id = body.get("session_id")
                tab = body.get("tab")
                ts = now_iso()

                if session_id:
                    sess = conn.execute(
                        "SELECT * FROM study_sessions WHERE id = ? AND user_id = ?",
                        (session_id, user["id"]),
                    ).fetchone()
                else:
                    sess = conn.execute(
                        "SELECT * FROM study_sessions WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
                        (user["id"],),
                    ).fetchone()

                if not sess:
                    return self.send_json(200, {"ok": True, "message": "Không có phiên đang mở."})

                dur = calc_duration_seconds(sess["enter_time"], ts)
                conn.execute(
                    """
                    UPDATE study_sessions
                    SET status = 'completed', leave_time = ?, last_heartbeat = ?, duration_seconds = ?,
                        last_tab = COALESCE(?, last_tab)
                    WHERE id = ?
                    """,
                    (ts, ts, dur, tab, sess["id"]),
                )
                conn.commit()
                updated = conn.execute("SELECT * FROM study_sessions WHERE id = ?", (sess["id"],)).fetchone()
                return self.send_json(200, {"ok": True, "session": dict(updated)})

            # Submit Quiz Attempt (CHỈ Học sinh hoặc Admin kiểm tra hệ thống — CHẶN Giáo viên 403; Admin không ghi thành tích học sinh)
            if path == "/api/quiz/submit":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                topic_id = str(body.get("topic_id") or "chu-de-1").strip()
                quiz_type = str(body.get("quiz_type") or "mcq").strip()
                submission_uid = str(body.get("submission_uid") or "").strip()

                if submission_uid and user["role"] == "student":
                    dedup_key = f"{user['id']}:{submission_uid}"
                    cached_att_id = _QUIZ_SUBMISSION_UIDS.get(dedup_key)
                    if cached_att_id:
                        existing_row = conn.execute("SELECT * FROM quiz_attempts WHERE id = ?", (cached_att_id,)).fetchone()
                        if existing_row:
                            return self.send_json(
                                200,
                                {
                                    "attempt": dict(existing_row),
                                    "awarded_badge": None,
                                    "deduplicated": True,
                                },
                            )

                answers_obj = body.get("answers") if isinstance(body.get("answers"), dict) else {}
                topic_content = None
                tp_row = conn.execute("SELECT content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
                if tp_row:
                    try:
                        topic_content = json.loads(tp_row["content_json"])
                    except Exception:
                        topic_content = None

                score, max_score, correct_count, total_questions = verify_and_grade_review_submission(
                    topic_content=topic_content,
                    quiz_type=quiz_type,
                    answers_obj=answers_obj,
                    client_score=float(body.get("score") or 0),
                    client_max_score=float(body.get("max_score") or 0),
                    client_correct=int(body.get("correct_count") or 0),
                    client_total=int(body.get("total_questions") or 0),
                )
                duration_seconds = max(1, int(body.get("duration_seconds") or 1))
                answers_json = json.dumps(answers_obj, ensure_ascii=False)
                ts = now_iso()

                if user["role"] != "student":
                    # Admin kiểm tra hệ thống: trả kết quả chấm nhưng KHÔNG tạo thành tích học sinh
                    return self.send_json(
                        200,
                        {
                            "admin_test_mode": True,
                            "attempt": {
                                "id": None,
                                "user_id": user["id"],
                                "topic_id": topic_id,
                                "quiz_type": quiz_type,
                                "score": score,
                                "max_score": max_score,
                                "correct_count": correct_count,
                                "total_questions": total_questions,
                                "duration_seconds": duration_seconds,
                                "submitted_at": ts,
                            },
                            "awarded_badge": None,
                            "honor_checkin": None,
                            "verified_result": {
                                "score": score,
                                "max_score": max_score,
                                "correct_count": correct_count,
                                "total_questions": total_questions,
                            },
                        },
                    )

                cur = conn.execute(
                    """
                    INSERT INTO quiz_attempts
                    (user_id, topic_id, quiz_type, score, max_score, correct_count, total_questions, duration_seconds, answers_json, submitted_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user["id"],
                        topic_id,
                        quiz_type,
                        score,
                        max_score,
                        correct_count,
                        total_questions,
                        duration_seconds,
                        answers_json,
                        ts,
                    ),
                )
                conn.commit()
                attempt_id = cur.lastrowid
                if submission_uid:
                    dedup_key = f"{user['id']}:{submission_uid}"
                    _QUIZ_SUBMISSION_UIDS[dedup_key] = attempt_id
                    while len(_QUIZ_SUBMISSION_UIDS) > _QUIZ_SUBMISSION_MAX:
                        _QUIZ_SUBMISSION_UIDS.popitem(last=False)

                row = conn.execute("SELECT * FROM quiz_attempts WHERE id = ?", (attempt_id,)).fetchone()
                honor_checkin = None
                awarded_badge = None
                try:
                    honor_checkin = record_daily_learning_activity(conn, int(user["id"]), source="quiz_submit")
                except Exception:
                    honor_checkin = None
                try:
                    awarded_badge = award_badge_for_quiz_attempt(
                        conn,
                        attempt_id=attempt_id,
                        user_id=int(user["id"]),
                        topic_id=topic_id,
                        quiz_type=quiz_type,
                        score=score,
                        max_score=max_score,
                        correct_count=correct_count,
                        total_questions=total_questions,
                        awarded_at=ts,
                    )
                except Exception:
                    awarded_badge = None

                return self.send_json(
                    201,
                    {
                        "attempt": dict(row),
                        "awarded_badge": awarded_badge,
                        "honor_checkin": honor_checkin,
                        "verified_result": {
                            "score": score,
                            "max_score": max_score,
                            "correct_count": correct_count,
                            "total_questions": total_questions,
                        },
                    },
                )

            # Save lesson progress / checkpoint (CHẶN Giáo viên 403; Admin không ghi thành tích học sinh)
            if path == "/api/progress":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                topic_id = body.get("topic_id") or "chu-de-1"
                lesson_id = body.get("lesson_id") or ""
                completed = 1 if body.get("completed", True) else 0
                checkpoint_score = int(body.get("checkpoint_score") or 0)
                ts = now_iso()
                if not lesson_id:
                    return self.send_json(400, {"error": "Thiếu lesson_id."})
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "admin_test_mode": True})

                upsert_lesson_progress(conn, user["id"], topic_id, lesson_id, completed, checkpoint_score, ts)
                conn.commit()
                return self.send_json(200, {"ok": True})

            # Phân hệ 1 (Lý thuyết): Đánh dấu / Bỏ đánh dấu từng đề mục lý thuyết độc lập (CHẶN Giáo viên 403)
            if path == "/api/progress/theory-section":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                if user["role"] == "student":
                    lock_st = get_student_active_graded_lock(conn, int(user["id"]))
                    if lock_st and lock_st.get("lock_study_content"):
                        return self.send_json(423, {"error": "Nội dung Lý thuyết đang tạm khóa trong suốt thời gian làm bài kiểm tra lấy điểm."})
                topic_id = str(body.get("topic_id") or "").strip()
                lesson_id = str(body.get("lesson_id") or "").strip()
                section_key = str(body.get("section_key") or "").strip()
                if not topic_id or not lesson_id or not section_key:
                    return self.send_json(400, {"error": "Thiếu thông tin đề mục lý thuyết."})
                if user["role"] != "student":
                    return self.send_json(
                        200,
                        {
                            "ok": True,
                            "admin_test_mode": True,
                            "topic_id": topic_id,
                            "lesson_id": lesson_id,
                            "section_key": section_key,
                            "completed": bool(body.get("completed", True)),
                            "done_section_keys": [section_key] if body.get("completed", True) else [],
                            "studied_sections": 1 if body.get("completed", True) else 0,
                            "total_sections": int(body.get("total_sections") or 1),
                            "theory_pct": 0.0,
                            "lesson_completed": False,
                            "honor_checkin": None,
                        },
                    )
                res_sec = toggle_theory_section_status(
                    conn,
                    user_id=int(user["id"]),
                    topic_id=topic_id,
                    lesson_id=lesson_id,
                    section_key=section_key,
                    section_heading=str(body.get("section_heading") or section_key).strip(),
                    completed=bool(body.get("completed", True)),
                    total_sections=int(body.get("total_sections") or 0),
                    lesson_number=str(body.get("lesson_number") or "").strip(),
                    lesson_title=str(body.get("lesson_title") or "").strip(),
                )
                honor_chk = None
                if res_sec["completed"]:
                    try:
                        honor_chk = record_daily_learning_activity(conn, int(user["id"]), source="theory_section")
                    except Exception:
                        honor_chk = None
                res_sec["honor_checkin"] = honor_chk
                return self.send_json(200, res_sec)

            # Phân hệ 3 (Hệ thống ôn tập): Bắt đầu lượt làm bài kiểm soát chặt (hỗ trợ Chế độ Kiểm tra lấy điểm 4 tầng)
            if path == "/api/review/sessions/start":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                gid_raw = body.get("graded_exam_id")
                graded_exam_id = int(gid_raw) if (gid_raw is not None and str(gid_raw).strip().isdigit()) else None
                code, res_start = start_review_session(
                    conn,
                    user_id=int(user["id"]),
                    topic_id=str(body.get("topic_id") or "chu-de-1").strip(),
                    quiz_type=str(body.get("quiz_type") or "mcq").strip(),
                    lesson_id=str(body.get("lesson_id") or "").strip(),
                    mcq_count=int(body.get("mcq_count") or 20),
                    graded_exam_id=graded_exam_id,
                    access_pin=str(body.get("access_pin") or "").strip(),
                    device_lock_token=self.get_auth_token(qs, body) or "",
                    is_staff=(user["role"] != "student"),
                )
                return self.send_json(code, res_start)

            # Tầng 1 & 2: Ghi nhận sự kiện giám sát chống gian lận trong lúc làm bài kiểm tra (tự thu bài khi vượt ngưỡng)
            m_rev_proc = re.match(r"^/api/review/sessions/([a-zA-Z0-9_-]+)/proctor-event$", path)
            if m_rev_proc:
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                suid = m_rev_proc.group(1)
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "admin_test_mode": True, "should_auto_submit": False})
                code, res_ev = record_proctor_event(
                    conn,
                    user_id=int(user["id"]),
                    session_uid=suid,
                    event_type=str(body.get("event_type") or "").strip(),
                    away_seconds=int(body.get("away_seconds") or 0),
                    detail=str(body.get("detail") or "").strip(),
                    client_ts=str(body.get("client_ts") or "").strip(),
                )
                if code != 200:
                    return self.send_json(code, res_ev)
                if res_ev.get("should_auto_submit"):
                    sub = submit_review_session(
                        conn,
                        user_id=int(user["id"]),
                        session_uid=suid,
                        answers_override=body.get("answers") if isinstance(body.get("answers"), dict) else None,
                        auto_timeout=True,
                        forced_reason=res_ev.get("forced_reason") or "Vượt ngưỡng vi phạm chống gian lận",
                        submit_type="auto_violation",
                    )
                    res_ev["auto_submitted"] = True
                    res_ev["session"] = sub.get("session")
                    res_ev["attempt_id"] = sub.get("attempt_id")
                else:
                    res_ev["auto_submitted"] = False
                return self.send_json(200, res_ev)

            # Phân hệ 3 (Hệ thống ôn tập): Nộp bài & chấm điểm máy chủ (CHẶN Giáo viên 403)
            m_rev_sub = re.match(r"^/api/review/sessions/([a-zA-Z0-9_-]+)/submit$", path)
            if m_rev_sub:
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                res_sub = submit_review_session(
                    conn,
                    user_id=int(user["id"]),
                    session_uid=m_rev_sub.group(1),
                    answers_override=body.get("answers") if isinstance(body.get("answers"), dict) else None,
                    auto_timeout=bool(body.get("auto_timeout")),
                    forced_reason=str(body.get("forced_reason") or "").strip(),
                    is_staff=(user["role"] != "student"),
                )
                status_code = res_sub.pop("status_code", 200)
                return self.send_json(status_code, res_sub)

            # Giáo viên & Quản trị viên: Tạo phòng Kiểm tra lấy điểm
            if path == "/api/staff/graded-exams":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_ge = create_graded_exam(conn, staff, body)
                return self.send_json(code, res_ge)

            m_ge_clone = re.match(r"^/api/staff/graded-exams/(\d+)/clone$", path)
            if m_ge_clone:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_cl = clone_graded_exam(conn, int(m_ge_clone.group(1)), staff, body)
                return self.send_json(code, res_cl)

            m_ge_grant = re.match(r"^/api/staff/graded-exams/(\d+)/retake-grants$", path)
            if m_ge_grant:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_gr = grant_student_retake(conn, int(m_ge_grant.group(1)), staff, body)
                return self.send_json(code, res_gr)

            m_ge_revoke = re.match(r"^/api/staff/graded-exams/(\d+)/retake-grants/(\d+)/revoke$", path)
            if m_ge_revoke:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_rv = revoke_retake_grant(conn, int(m_ge_revoke.group(1)), int(m_ge_revoke.group(2)), staff)
                return self.send_json(code, res_rv)

            m_ge_pick = re.match(r"^/api/staff/graded-exams/(\d+)/official-pick$", path)
            if m_ge_pick:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_pk = set_manual_official_attempt(conn, int(m_ge_pick.group(1)), staff, body)
                return self.send_json(code, res_pk)

            m_ge_force = re.match(r"^/api/staff/graded-exams/(\d+)/force-submit$", path)
            if m_ge_force:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_fs = force_submit_room_sessions(conn, int(m_ge_force.group(1)), staff, body)
                return self.send_json(code, res_fs)

            m_ge_ext = re.match(r"^/api/staff/graded-exams/(\d+)/extend-time$", path)
            if m_ge_ext:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_ex = extend_room_or_session_time(conn, int(m_ge_ext.group(1)), staff, body)
                return self.send_json(code, res_ex)

            m_ge_adj = re.match(r"^/api/staff/graded-sessions/([a-zA-Z0-9_-]+)/adjust-score$", path)
            if m_ge_adj:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_adj = adjust_session_score_with_audit(conn, m_ge_adj.group(1), staff, body)
                return self.send_json(code, res_adj)

            m_ge_del = re.match(r"^/api/staff/graded-exams/(\d+)/delete$", path)
            if m_ge_del:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_gd = delete_graded_exam(conn, int(m_ge_del.group(1)), actor=staff)
                return self.send_json(code, res_gd)

            # Ghi nhận tự động các mục Lý thuyết học sinh đã đọc trong phiên học (CHẶN Giáo viên 403)
            if path == "/api/analytics/theory-read":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                if user["role"] == "student":
                    lock_st = get_student_active_graded_lock(conn, int(user["id"]))
                    if lock_st and lock_st.get("lock_study_content"):
                        return self.send_json(423, {"error": "Nội dung Lý thuyết đang tạm khóa trong suốt thời gian làm bài kiểm tra lấy điểm."})
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "saved": 0, "admin_test_mode": True})
                topic_id = (body.get("topic_id") or "").strip()
                lesson_id = (body.get("lesson_id") or "").strip()
                lesson_number = (body.get("lesson_number") or "").strip()
                lesson_title = (body.get("lesson_title") or "").strip()
                sections = body.get("sections") or []
                mark_lesson_done = bool(body.get("mark_lesson_done"))
                if not topic_id or not lesson_id:
                    return self.send_json(400, {"error": "Thiếu topic_id hoặc lesson_id."})
                ts = now_iso()
                saved = 0
                for sec in sections:
                    if not isinstance(sec, dict):
                        continue
                    skey = str(sec.get("key") or "").strip()
                    if not skey:
                        continue
                    shead = str(sec.get("heading") or skey).strip()
                    dur_d = int(sec.get("duration_delta") or 0)
                    comp = 1 if sec.get("completed", True) else 0
                    upsert_theory_read(
                        conn,
                        user["id"],
                        topic_id,
                        lesson_id,
                        lesson_number,
                        lesson_title,
                        skey,
                        shead,
                        duration_delta=dur_d,
                        completed=comp,
                        ts=ts,
                    )
                    saved += 1
                if mark_lesson_done:
                    upsert_lesson_progress(conn, user["id"], topic_id, lesson_id, 1, 1, ts)
                conn.commit()
                return self.send_json(200, {"ok": True, "saved": saved})

            # Ghi nhận tự động kết quả làm Bài tập vận dụng trong Lý thuyết & Hệ thống kiến thức (CHẶN Giáo viên 403)
            if path == "/api/analytics/exercise-check":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "saved": 0, "admin_test_mode": True, "honor_checkin": None})
                topic_id = (body.get("topic_id") or "").strip()
                source_tab = (body.get("source_tab") or "theory").strip()
                lesson_label = (body.get("lesson_label") or "").strip()
                records = body.get("records") or []
                if not topic_id or not isinstance(records, list):
                    return self.send_json(400, {"error": "Thiếu topic_id hoặc danh sách kết quả bài tập."})
                ts = now_iso()
                saved = 0
                for rec in records:
                    if not isinstance(rec, dict):
                        continue
                    uid_key = str(rec.get("unit_id") or "").strip()
                    if not uid_key:
                        continue
                    ans_cnt = int(rec.get("answered_count") or 0)
                    tot_it = max(1, int(rec.get("total_items") or 1))
                    if ans_cnt < tot_it:
                        return self.send_json(
                            400,
                            {
                                "error": f"Vui lòng hoàn thành tất cả {tot_it} câu hỏi trong phần bài tập này trước khi kiểm tra đáp án (hiện mới trả lời {ans_cnt}/{tot_it})."
                            },
                        )
                    upsert_exercise_record(
                        conn,
                        user["id"],
                        topic_id,
                        source_tab,
                        str(rec.get("lesson_label") or lesson_label),
                        uid_key,
                        str(rec.get("unit_title") or uid_key),
                        min(tot_it, max(0, int(rec.get("correct_count") or 0))),
                        min(tot_it, max(0, ans_cnt)),
                        tot_it,
                        ts=ts,
                    )
                    saved += 1
                conn.commit()
                honor_chk = None
                if saved > 0:
                    try:
                        honor_chk = record_daily_learning_activity(conn, int(user["id"]), source=f"exercise_{source_tab}")
                    except Exception:
                        honor_chk = None
                return self.send_json(200, {"ok": True, "saved": saved, "honor_checkin": honor_chk})

            # Admin: Create new topic
            if path == "/api/topics":
                teacher = self.require_admin(conn, qs, body)
                if not teacher:
                    return
                title = (body.get("title") or "").strip()
                if not title:
                    return self.send_json(400, {"error": "Vui lòng nhập tên chủ đề."})
                tid = (body.get("id") or "").strip()
                if not tid:
                    cnt = conn.execute("SELECT COUNT(*) FROM topics").fetchone()[0] + 1
                    tid = f"chu-de-{cnt}"
                subtitle = (body.get("subtitle") or "").strip()
                order_index = int(body.get("order_index") or 5)
                content = body.get("content") or {
                    "id": tid,
                    "order_index": order_index,
                    "title": title,
                    "subtitle": subtitle,
                    "status": "published",
                    "source_note": f"Được tạo bởi {teacher['full_name']}.",
                    "interactive_video": {"title": f"Video tương tác — {title}", "description": "", "external_video_url": "", "external_checkpoints": [], "scenes": []},
                    "lessons": [],
                    "knowledge_system": {"overview": "", "mindmap": {"root": title, "branches": []}, "comparison_tables": [], "formulas": [], "flashcards": []},
                    "review": {"mcq": [], "true_false": [], "short_answer": []},
                }
                content["id"] = tid
                content["title"] = title
                content["subtitle"] = subtitle
                ts = now_iso()
                upsert_topic(
                    conn,
                    tid,
                    order_index,
                    title,
                    subtitle,
                    content.get("status", "published"),
                    json.dumps(content, ensure_ascii=False),
                    teacher["id"],
                    ts,
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(201, {"topic": content})

            # Admin: Cập nhật & Lưu Chủ đề MỚI đã xem trước vào SQLite + xoá cache
            if path == "/api/topics/publish-new":
                teacher = self.require_admin(conn, qs, body)
                if not teacher:
                    return
                topic_obj = body.get("topic")
                if not isinstance(topic_obj, dict):
                    return self.send_json(400, {"error": "Thiếu dữ liệu Chủ đề cần lưu."})

                title = (topic_obj.get("title") or "").strip()
                if not title:
                    return self.send_json(400, {"error": "Vui lòng nhập tên Chủ đề."})

                max_ord = conn.execute("SELECT COALESCE(MAX(order_index), 0) FROM topics").fetchone()[0]
                order_index = int(topic_obj.get("order_index") or (max_ord + 1))
                tid = (topic_obj.get("id") or "").strip()
                if not tid:
                    tid = f"chu-de-{order_index}"
                    if conn.execute("SELECT id FROM topics WHERE id = ?", (tid,)).fetchone():
                        tid = f"{tid}-{secrets.token_hex(2)}"

                subtitle = (topic_obj.get("subtitle") or "").strip()
                topic_obj["id"] = tid
                topic_obj["order_index"] = order_index
                topic_obj["title"] = title
                topic_obj["subtitle"] = subtitle
                topic_obj["status"] = "published"
                topic_obj["source_note"] = ""
                topic_obj.setdefault("lessons", [])
                topic_obj.setdefault(
                    "knowledge_system",
                    {"overview": "", "units": [], "mindmap": {"root": title.upper(), "branches": []}, "comparison_tables": [], "formulas": [], "flashcards": []},
                )
                topic_obj.setdefault("youtube_videos", [])
                topic_obj.setdefault("review", {"mcq": [], "true_false": [], "short_answer": []})

                # Chuẩn hoá lại chính tả & công thức trước khi xuất bản
                try:
                    standardize_topic_content(topic_obj)
                except Exception:
                    pass

                ts = now_iso()
                upsert_topic(
                    conn,
                    tid,
                    order_index,
                    title,
                    subtitle,
                    "published",
                    json.dumps(topic_obj, ensure_ascii=False),
                    teacher["id"],
                    ts,
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "topic": topic_obj,
                        "message": f"Đã lưu và xuất bản '{title}' lên hệ thống!",
                    },
                )

            # Admin: Xoá Chủ đề (giữ lại ít nhất 1 chủ đề)
            m_del_tp = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/delete$", path)
            if m_del_tp:
                staff = self.require_admin(conn, qs, body)
                if not staff:
                    return
                tid = m_del_tp.group(1)
                row = conn.execute("SELECT id, title FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                total_cnt = conn.execute("SELECT COUNT(*) FROM topics").fetchone()[0]
                if total_cnt <= 1:
                    return self.send_json(400, {"error": "Không thể xoá chủ đề cuối cùng của hệ thống."})
                conn.execute("DELETE FROM topics WHERE id = ?", (tid,))
                conn.commit()
                app_cache.invalidate_topics(tid)
                cleanup_topic_uploads(tid)
                return self.send_json(200, {"ok": True, "message": f"Đã xoá '{row['title']}'."})

            # Admin: Dọn ảnh nháp nếu huỷ/đổi file xem trước chưa xuất bản
            m_clean_draft = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/cleanup-draft$", path)
            if m_clean_draft:
                staff = self.require_admin(conn, qs, body)
                if not staff:
                    return
                tid = m_clean_draft.group(1)
                exists = conn.execute("SELECT id FROM topics WHERE id = ?", (tid,)).fetchone()
                if exists:
                    return self.send_json(200, {"ok": True, "cleaned": False})
                cleaned = cleanup_topic_uploads(tid)
                return self.send_json(200, {"ok": True, "cleaned": cleaned})

            # Admin: Xoá ảnh banner của Chủ đề
            m_del_banner = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/banner/delete$", path)
            if m_del_banner:
                staff = self.require_admin(conn, qs, body)
                if not staff:
                    return
                tid = m_del_banner.group(1)
                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})
                _remove_topic_banner_files(tid)
                content = json.loads(row["content_json"])
                content.pop("banner_image", None)
                ts = now_iso()
                conn.execute(
                    "UPDATE topics SET content_json = ?, updated_by = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(content, ensure_ascii=False), staff["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic_id": tid,
                        "banner_image": "",
                        "updated_at": ts,
                        "message": f"Đã xoá ảnh banner của '{row['title']}'.",
                    },
                )

            # Staff: Xoá toàn bộ cache Redis + L1 Memory thủ công
            if path == "/api/admin/cache-clear":
                teacher = self.require_teacher(conn, qs, body)
                if not teacher:
                    return
                app_cache.clear_all()
                return self.send_json(
                    200,
                    {"ok": True, "cache": app_cache.stats(), "message": "Đã làm mới toàn bộ bộ nhớ đệm (Cache)!"},
                )

            # Admin: Đối chiếu & khớp đáp án từ file PDF "Đáp án" vào bản nháp Chủ đề mới
            if path == "/api/topics/apply-answer-pdf":
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                topic_obj = body.get("topic")
                pdf_b64 = body.get("pdf_base64") or ""
                pdf_name = (body.get("pdf_filename") or "dap-an.pdf").strip()
                if not isinstance(topic_obj, dict) or not pdf_b64:
                    return self.send_json(400, {"error": "Thiếu dữ liệu Chủ đề hoặc tệp PDF Đáp án."})
                try:
                    pdf_bytes = base64.b64decode(pdf_b64)
                    overwrite = bool(body.get("overwrite", True))
                    report = apply_answer_pdf_to_topic(topic_obj, pdf_bytes, pdf_name, overwrite=overwrite)
                except Exception as e:
                    return self.send_json(400, {"error": f"Không thể đọc file PDF Đáp án: {e}"})
                rev = topic_obj.get("review") or {}
                if report.get("is_scanned_pdf") and report["total_matched"] == 0 and not report.get("ocr_used"):
                    msg_txt = (
                        f"File '{pdf_name}' là bản PDF scan/ảnh chụp (không có lớp văn bản) nên máy chủ trực tuyến không đọc chữ trực tiếp được. "
                        "Thầy vui lòng xuất PDF có văn bản từ Word hoặc chạy đối chiếu trên máy cục bộ (có OCR tiếng Việt tích hợp)."
                    )
                else:
                    ocr_note = " (tự động OCR bản scan)" if report.get("ocr_used") else ""
                    msg_txt = (
                        f"Đã đối chiếu '{pdf_name}'{ocr_note}: khớp {report['total_matched']} đáp án "
                        f"(TN: {report['matched_mcq']}, Đ/S: {report['matched_tf']}, TLN: {report['matched_sa']})."
                    )
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic": topic_obj,
                        "report": report,
                        "keyed_counts": {
                            "mcq_keyed": sum(1 for q in (rev.get("mcq") or []) if q.get("answer_key_ready")),
                            "true_false_keyed": sum(1 for q in (rev.get("true_false") or []) if q.get("answer_key_ready")),
                            "short_answer_keyed": sum(1 for q in (rev.get("short_answer") or []) if q.get("answer_key_ready")),
                        },
                        "message": msg_txt,
                    },
                )

            # Admin & Teacher: Trộn đề kiểm tra từ file Word (.docx) & xuất Word (.docx) + Excel (.xlsx)
            if path == "/api/staff/exam-mixer/generate-from-docx":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                content = body.get("content")
                if not isinstance(content, dict):
                    return self.send_json(400, {"error": "Thiếu nội dung câu hỏi từ file Word để trộn đề."})
                exam_count = max(1, min(30, int(body.get("exam_count") or 4)))
                codes = normalize_exam_codes(body.get("exam_codes") or [], exam_count, default_start=1001)

                meta = {
                    "school_name": (body.get("school_name") or "").strip(),
                    "exam_period": (body.get("exam_period") or body.get("title") or "KIỂM TRA ĐỊNH KÌ").strip(),
                    "school_year": (body.get("school_year") or "2026 - 2027").strip(),
                    "subject": (body.get("subject") or "").strip(),
                    "duration_minutes": max(5, min(180, int(body.get("duration_minutes") or 45))),
                }
                meta["title"] = meta["exam_period"]

                try:
                    pkg = generate_shuffled_exam_from_content(content, codes, meta)
                except Exception as e:
                    return self.send_json(400, {"error": str(e)})

                job_id = secrets.token_urlsafe(12)
                stamp = now_vn().strftime("%Y%m%d-%H%M")
                EXAM_EXPORTS[job_id] = {
                    "zip": pkg["zip_bytes"],
                    "docx": pkg["docx_bytes"],
                    "xlsx": pkg["xlsx_bytes"],
                    "individual_files": pkg.get("individual_files") or {},
                    "filename_base": f"de-tron-sinhhoc12-{stamp}",
                    "created_at": now_iso(),
                }
                if len(EXAM_EXPORTS) > 20:
                    oldest_key = next(iter(EXAM_EXPORTS.keys()))
                    EXAM_EXPORTS.pop(oldest_key, None)

                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "job_id": job_id,
                        "summary": pkg["summary"],
                    },
                )

            # Admin & Teacher: Trộn đề trắc nghiệm theo Ma trận 3x3 & xuất Word (.docx) + Excel (.xlsx)
            if path == "/api/admin/generate-exam":
                teacher = self.require_teacher(conn, qs, body)
                if not teacher:
                    return
                selected_lesson_ids = body.get("selected_lesson_ids") or []
                matrix = body.get("matrix") or {}
                exam_count = max(1, min(30, int(body.get("exam_count") or 4)))
                codes = normalize_exam_codes(body.get("exam_codes") or [], exam_count, default_start=1001)

                meta = {
                    "title": (body.get("exam_period") or body.get("title") or "KIỂM TRA ĐỊNH KÌ").strip(),
                    "exam_period": (body.get("exam_period") or body.get("title") or "KIỂM TRA ĐỊNH KÌ").strip(),
                    "school_name": (body.get("school_name") or "").strip(),
                    "school_year": (body.get("school_year") or "2026 - 2027").strip(),
                    "subject": (body.get("subject") or "").strip(),
                    "duration_minutes": max(5, min(180, int(body.get("duration_minutes") or 45))),
                }

                rows = conn.execute("SELECT content_json FROM topics ORDER BY order_index ASC").fetchall()
                topics_data = [json.loads(r["content_json"]) for r in rows]

                try:
                    pkg = generate_shuffled_exam_package(
                        topics_data,
                        selected_lesson_ids,
                        matrix,
                        codes,
                        meta,
                    )
                except Exception as e:
                    return self.send_json(400, {"error": str(e)})

                job_id = secrets.token_urlsafe(12)
                stamp = now_vn().strftime("%Y%m%d-%H%M")
                EXAM_EXPORTS[job_id] = {
                    "zip": pkg["zip_bytes"],
                    "docx": pkg["docx_bytes"],
                    "xlsx": pkg["xlsx_bytes"],
                    "individual_files": pkg.get("individual_files") or {},
                    "filename_base": f"sinhhoc12-{stamp}",
                    "created_at": now_iso(),
                }
                # Giữ tối đa 20 gói đề gần nhất trong bộ nhớ
                if len(EXAM_EXPORTS) > 20:
                    oldest_key = next(iter(EXAM_EXPORTS.keys()))
                    EXAM_EXPORTS.pop(oldest_key, None)

                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "job_id": job_id,
                        "summary": pkg["summary"],
                    },
                )

            # Admin ONLY: Thêm Giáo viên mới (tên đăng nhập + mật khẩu mặc định 123456@)
            if path == "/api/admin/teachers":
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uname, err = validate_username(body.get("username") or "")
                if err:
                    return self.send_json(400, {"error": err})
                password = (body.get("password") or DEFAULT_USER_PASSWORD).strip() or DEFAULT_USER_PASSWORD
                exists = conn.execute("SELECT id FROM users WHERE lower(username) = ?", (uname,)).fetchone()
                if exists:
                    return self.send_json(409, {"error": f"Tên đăng nhập '{uname}' đã tồn tại trong hệ thống."})

                ts = now_iso()
                colors = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"]
                avatar_color = colors[sum(ord(c) for c in uname) % len(colors)]
                cur = conn.execute(
                    """
                    INSERT INTO users
                    (username, email, password_hash, full_name, role, class_name, school_name, phone, bio, avatar_color, must_change_password, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'teacher', 'Tổ Sinh học', '', '', '', ?, 1, ?, ?, ?)
                    """,
                    (
                        uname,
                        f"{uname}@giaovien.sinhhoc12.local",
                        hash_password(password),
                        f"GV ({uname})",
                        avatar_color,
                        admin["id"],
                        ts,
                        ts,
                    ),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "user": sanitize_user(row),
                        "message": f"Đã tạo tài khoản Giáo viên '{uname}' (mật khẩu mặc định: {password}).",
                    },
                )

            # Admin ONLY: Đặt lại mật khẩu thành viên theo tên đăng nhập về mặc định 123456@
            if path == "/api/admin/users/reset-by-username":
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uname = (body.get("username") or "").strip().lstrip("@").lower()
                if not uname:
                    return self.send_json(400, {"error": "Vui lòng nhập hoặc chọn tên đăng nhập thành viên cần reset mật khẩu."})
                target = conn.execute("SELECT * FROM users WHERE lower(username) = ?", (uname,)).fetchone()
                if not target:
                    return self.send_json(404, {"error": f"Không tìm thấy thành viên có tên đăng nhập '@{uname}'."})
                if target["role"] == "admin" or target["username"].lower() == ADMIN_USERNAME:
                    return self.send_json(403, {"error": "Không thể reset mật khẩu tài khoản Quản trị viên tại đây."})
                ts = now_iso()
                conn.execute(
                    "UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
                    (hash_password(DEFAULT_USER_PASSWORD), ts, target["id"]),
                )
                conn.execute("DELETE FROM auth_tokens WHERE user_id = ?", (target["id"],))
                conn.commit()
                invalidate_token_cache(user_id=target["id"])
                updated_target = conn.execute("SELECT * FROM users WHERE id = ?", (target["id"],)).fetchone()
                record_password_change(conn, updated_target, reason="admin_reset")
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "default_password": DEFAULT_USER_PASSWORD,
                        "message": f"Đã đặt lại mật khẩu của '{target['full_name']}' (@{target['username']}) về mật khẩu mặc định {DEFAULT_USER_PASSWORD}.",
                    },
                )

            # Admin ONLY: Đặt lại mật khẩu thành viên (Giáo viên / Học sinh) về mật khẩu mặc định 123456@
            m_reset = re.match(r"^/api/admin/users/(\d+)/reset-password$", path)
            if m_reset:
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uid = int(m_reset.group(1))
                target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not target:
                    return self.send_json(404, {"error": "Không tìm thấy thành viên."})
                if target["role"] == "admin" or target["username"].lower() == ADMIN_USERNAME:
                    return self.send_json(403, {"error": "Không thể reset mật khẩu tài khoản Quản trị viên tại đây."})
                ts = now_iso()
                conn.execute(
                    """
                    UPDATE users
                    SET password_hash = ?, must_change_password = 1, updated_at = ?
                    WHERE id = ?
                    """,
                    (hash_password(DEFAULT_USER_PASSWORD), ts, uid),
                )
                conn.execute("DELETE FROM auth_tokens WHERE user_id = ?", (uid,))
                conn.commit()
                invalidate_token_cache(user_id=uid)
                updated_target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                record_password_change(conn, updated_target, reason="admin_reset")
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "default_password": DEFAULT_USER_PASSWORD,
                        "message": f"Đã đặt lại mật khẩu của '{target['full_name']}' (@{target['username']}) về mật khẩu mặc định {DEFAULT_USER_PASSWORD}.",
                    },
                )

            # Admin ONLY: Tạo tài khoản mới với 1 trong 3 vai trò (admin / teacher / student)
            if path == "/api/admin/users":
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uname, err = validate_username(body.get("username") or "")
                if err:
                    return self.send_json(400, {"error": err})
                role_in = str(body.get("role") or "student").strip().lower()
                if role_in not in ("admin", "teacher", "student"):
                    return self.send_json(400, {"error": "Vai trò không hợp lệ (chỉ chấp nhận admin, teacher, student)."})
                exists = conn.execute("SELECT id FROM users WHERE lower(username) = ?", (uname,)).fetchone()
                if exists:
                    return self.send_json(409, {"error": f"Tên đăng nhập '{uname}' đã tồn tại."})
                full_name = (body.get("full_name") or "").strip()
                raw_pwd = (body.get("password") or "").strip()
                if raw_pwd:
                    pwd = raw_pwd
                elif role_in == "student" and full_name:
                    pwd = generate_student_password_from_name(full_name)
                else:
                    pwd = DEFAULT_USER_PASSWORD
                class_name = (body.get("class_name") or "").strip()
                if role_in == "student" and not class_name:
                    class_name = derive_class_from_sbd(uname)
                elif role_in == "teacher" and not class_name:
                    class_name = "Tổ Sinh học"
                elif role_in == "admin" and not class_name:
                    class_name = "Quản trị hệ thống"
                school_name = (body.get("school_name") or "").strip()
                phone = (body.get("phone") or "").strip()
                email_in = (body.get("email") or "").strip().lower()
                domain_map = {"admin": "admin", "teacher": "giaovien", "student": "hocsinh"}
                email = email_in or f"{uname}@{domain_map[role_in]}.sinhhoc12.local"
                dup_email = conn.execute("SELECT id FROM users WHERE lower(email) = ?", (email,)).fetchone()
                if dup_email:
                    email = f"{uname}.{secrets.token_hex(2)}@{domain_map[role_in]}.sinhhoc12.local"
                display_name = full_name or (
                    f"QTV ({uname})" if role_in == "admin" else f"GV ({uname})" if role_in == "teacher" else f"HS ({uname})"
                )
                ts = now_iso()
                colors = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"]
                avatar_color = colors[sum(ord(c) for c in uname) % len(colors)]
                must_change = 0 if role_in == "admin" else 1
                cur = conn.execute(
                    """
                    INSERT INTO users
                    (username, email, password_hash, full_name, role, class_name, school_name, phone, bio, avatar_color,
                     must_change_password, is_locked, account_status, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, 'active', ?, ?, ?)
                    """,
                    (uname, email, hash_password(pwd), display_name, role_in, class_name, school_name, phone, avatar_color, must_change, admin["id"], ts, ts),
                )
                conn.commit()
                if role_in == "student":
                    invalidate_honor_cache()
                row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "user": sanitize_user(row),
                        "default_password": pwd,
                        "message": f"Đã tạo tài khoản '{uname}' với vai trò {role_in.upper()} (mật khẩu: {pwd}).",
                    },
                )

            # Admin ONLY: Khóa / Mở khóa (Khôi phục) tài khoản người dùng
            m_lock = re.match(r"^/api/admin/users/(\d+)/lock$", path)
            if m_lock:
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uid = int(m_lock.group(1))
                target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not target:
                    return self.send_json(404, {"error": "Không tìm thấy tài khoản."})
                locked = bool(body.get("locked", True))
                if locked and (uid == int(admin["id"]) or target["username"].lower() == ADMIN_USERNAME):
                    return self.send_json(403, {"error": "Không thể khóa chính tài khoản Quản trị viên đang dùng hoặc tài khoản Quản trị gốc."})
                ts = now_iso()
                new_status = "locked" if locked else "active"
                conn.execute(
                    "UPDATE users SET is_locked = ?, account_status = ?, updated_at = ? WHERE id = ?",
                    (1 if locked else 0, new_status, ts, uid),
                )
                if locked:
                    conn.execute("DELETE FROM auth_tokens WHERE user_id = ?", (uid,))
                conn.commit()
                invalidate_token_cache(user_id=uid)
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "user": sanitize_user(updated),
                        "message": f"Đã {'khóa' if locked else 'mở khóa & khôi phục'} tài khoản '@{target['username']}'.",
                    },
                )

            # Admin ONLY: Xoá thành viên (Giáo viên hoặc Học sinh; không được xoá tài khoản Quản trị viên)
            m_del = re.match(r"^/api/admin/users/(\d+)/delete$", path)
            if m_del:
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uid = int(m_del.group(1))
                target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not target:
                    return self.send_json(404, {"error": "Không tìm thấy thành viên."})
                if target["role"] == "admin" or target["username"].lower() == ADMIN_USERNAME:
                    return self.send_json(403, {"error": "Không thể xoá tài khoản Quản trị viên."})
                conn.execute("DELETE FROM users WHERE id = ?", (uid,))
                conn.commit()
                if target["role"] == "student":
                    invalidate_honor_cache()
                return self.send_json(
                    200,
                    {"ok": True, "message": f"Đã xoá tài khoản '{target['username']}' khỏi hệ thống."},
                )

            # Admin ONLY: Đánh dấu đã đọc thông báo đổi mật khẩu
            if path == "/api/admin/password-alerts/mark-read":
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                conn.execute("UPDATE password_change_logs SET is_read = 1 WHERE is_read = 0")
                conn.commit()
                return self.send_json(200, {"ok": True})

            # Admin & Teacher: Thêm Học sinh thủ công (hỗ trợ SBD + Họ và Tên -> tự sinh mật khẩu chữ cái đầu + @123 và tự động tạo lớp từ SBD)
            if path == "/api/staff/students":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                items = body.get("students")
                if not isinstance(items, list):
                    items = [
                        {
                            "username": body.get("username") or "",
                            "full_name": body.get("full_name") or "",
                            "password": body.get("password") or "",
                            "class_name": body.get("class_name") or "",
                        }
                    ]

                created = []
                created_students = []
                skipped = []
                errors = []
                ts = now_iso()
                colors = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"]

                for idx, it in enumerate(items, 1):
                    if isinstance(it, dict):
                        raw_u = it.get("username") or it.get("sbd") or ""
                        raw_name = str(it.get("full_name") or "").strip()
                        raw_p = str(it.get("password") or "").strip()
                        raw_cls = str(it.get("class_name") or "").strip()
                        raw_school = str(it.get("school_name") or "").strip()
                    else:
                        raw_u = str(it or "")
                        raw_name = ""
                        raw_p = ""
                        raw_cls = ""
                        raw_school = ""

                    uname, err = validate_username(raw_u)
                    if err:
                        errors.append(f"Dòng {idx}: {err}")
                        continue
                    exists = conn.execute("SELECT id FROM users WHERE lower(username) = ?", (uname,)).fetchone()
                    if exists:
                        skipped.append(uname)
                        continue
                    if raw_p:
                        pwd = raw_p
                    elif raw_name:
                        pwd = generate_student_password_from_name(raw_name)
                    else:
                        pwd = DEFAULT_USER_PASSWORD
                    class_name = raw_cls or derive_class_from_sbd(uname)
                    display_name = raw_name or f"HS ({uname})"
                    avatar_color = colors[sum(ord(c) for c in uname) % len(colors)]
                    conn.execute(
                        """
                        INSERT INTO users
                        (username, email, password_hash, full_name, role, class_name, school_name, phone, bio, avatar_color, must_change_password, created_by, created_at, updated_at)
                        VALUES (?, ?, ?, ?, 'student', ?, ?, '', '', ?, 1, ?, ?, ?)
                        """,
                        (
                            uname,
                            f"{uname}@hocsinh.sinhhoc12.local",
                            hash_password(pwd),
                            display_name,
                            class_name,
                            raw_school,
                            avatar_color,
                            staff["id"],
                            ts,
                            ts,
                        ),
                    )
                    created.append(uname)
                    created_students.append(
                        {
                            "username": uname,
                            "full_name": display_name,
                            "class_name": class_name,
                            "school_name": raw_school,
                            "password": pwd,
                        }
                    )

                conn.commit()
                if created:
                    invalidate_honor_cache()
                if not created and errors:
                    return self.send_json(400, {"error": errors[0], "errors": errors, "skipped": skipped})
                if not created and skipped:
                    return self.send_json(409, {"error": f"Tài khoản đã tồn tại: {', '.join(skipped)}", "skipped": skipped})
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "created_count": len(created),
                        "created_usernames": created,
                        "created_students": created_students,
                        "skipped": skipped,
                        "errors": errors,
                        "message": f"Đã tạo thành công {len(created)} tài khoản học sinh (tự động mật khẩu theo họ tên & lớp theo SBD).",
                    },
                )

            # Admin & Teacher: Xem trước & Đối chiếu file Excel (.xlsx/.csv) 3 cột hoặc 4 cột (có Trường) — KHÔNG sửa CSDL
            if path == "/api/staff/students/preview-excel":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                filename = (body.get("filename") or "").strip()
                content_b64 = body.get("content_base64") or ""
                if not filename or not content_b64:
                    return self.send_json(400, {"error": "Vui lòng chọn file Excel (.xlsx) hoặc CSV."})
                try:
                    raw_bytes = base64.b64decode(content_b64)
                    rows = parse_students_from_file(raw_bytes, filename)
                except Exception as e:
                    return self.send_json(400, {"error": f"Không thể đọc file Excel: {e}"})
                if not rows:
                    return self.send_json(400, {"error": "Không tìm thấy dòng học sinh nào trong file."})

                analysis = analyze_student_import_rows(conn, rows)
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "filename": filename,
                        "can_confirm_conflicts": staff["role"] == "admin",
                        **analysis,
                    },
                )

            # Admin & Teacher: Nhập danh sách Học sinh từ file Excel (.xlsx) hoặc CSV (.csv)
            # Quy tắc bảo toàn tuyệt đối tài khoản cũ theo SBD:
            # - SBD mới -> tạo tài khoản mới (kèm Trường nếu có, để trống nếu cột Trường trống)
            # - SBD đã có & chưa có Trường -> CHỈ bổ sung school_name, KHÔNG đổi mật khẩu/họ tên/lớp/tiến độ/điểm số
            # - SBD đã có & Trường trùng khớp (hoặc cột Trường trống / file cũ 3 cột) -> giữ nguyên
            # - SBD đã có & Trường khác dữ liệu đang lưu -> CHỈ ghi đè nếu Admin xác nhận rõ trong confirm_overwrite_usernames
            if path == "/api/staff/students/import-excel":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                filename = (body.get("filename") or "").strip()
                content_b64 = body.get("content_base64") or ""
                if not filename or not content_b64:
                    return self.send_json(400, {"error": "Vui lòng chọn file Excel (.xlsx) hoặc CSV."})
                try:
                    raw_bytes = base64.b64decode(content_b64)
                    rows = parse_students_from_file(raw_bytes, filename)
                except Exception as e:
                    return self.send_json(400, {"error": f"Không thể đọc file Excel: {e}"})

                if not rows:
                    return self.send_json(400, {"error": "Không tìm thấy dòng học sinh nào trong file."})

                update_only = bool(body.get("update_only"))
                raw_confirm = body.get("confirm_overwrite_usernames") or []
                confirmed_overwrites = (
                    {str(u).strip().lower() for u in raw_confirm if str(u).strip()}
                    if (isinstance(raw_confirm, list) and staff["role"] == "admin")
                    else set()
                )

                analysis = analyze_student_import_rows(conn, rows)
                created = []
                created_students = []
                updated_schools = []
                updated_school_years = []
                overwritten_conflicts = []
                skipped_matched = []
                skipped_conflicts = []
                warnings = []
                errors = []
                ts = now_iso()
                colors = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"]

                for it in analysis["items"]:
                    st_type = it["status"]
                    uname = str(it["username"] or "").strip().lower()

                    if st_type == "invalid":
                        errors.append(f"Dòng {it.get('row_num')}: {it.get('note') or it.get('status_label')}")
                        continue

                    if st_type == "new":
                        if update_only:
                            continue
                        pwd = it["password"]
                        class_name = it["class_name"]
                        display_name = it["full_name"]
                        school_name = it["school_name"]
                        school_year = it.get("excel_school_year") or ""
                        avatar_color = colors[sum(ord(c) for c in uname) % len(colors)]
                        conn.execute(
                            """
                            INSERT INTO users
                            (username, email, password_hash, full_name, role, class_name, school_name, school_year, phone, bio, avatar_color, must_change_password, created_by, created_at, updated_at)
                            VALUES (?, ?, ?, ?, 'student', ?, ?, ?, '', '', ?, 1, ?, ?, ?)
                            """,
                            (
                                uname,
                                f"{uname}@hocsinh.sinhhoc12.local",
                                hash_password(pwd),
                                display_name,
                                class_name,
                                school_name,
                                school_year,
                                avatar_color,
                                staff["id"],
                                ts,
                                ts,
                            ),
                        )
                        created.append(uname)
                        created_students.append(
                            {
                                "username": uname,
                                "full_name": display_name,
                                "class_name": class_name,
                                "school_name": school_name,
                                "school_year": school_year,
                                "password": pwd,
                            }
                        )
                        if it.get("warning"):
                            warnings.append(f"{uname}: {it['warning']}")
                        continue

                    if st_type == "update_school":
                        uid_target = int(it["user_id"])
                        new_school = it["excel_school"]
                        new_school_year = it.get("excel_school_year") or ""
                        if new_school_year:
                            conn.execute(
                                "UPDATE users SET school_name = ?, school_year = ?, updated_at = ? WHERE id = ? AND role = 'student'",
                                (new_school, new_school_year, ts, uid_target),
                            )
                        else:
                            conn.execute(
                                "UPDATE users SET school_name = ?, updated_at = ? WHERE id = ? AND role = 'student'",
                                (new_school, ts, uid_target),
                            )
                        invalidate_token_cache(user_id=uid_target)
                        updated_schools.append(
                            {
                                "username": uname,
                                "full_name": it["full_name"],
                                "class_name": it["class_name"],
                                "school_name": new_school,
                                "school_year": new_school_year or (it.get("current_school_year") or ""),
                                "previous_school": "",
                            }
                        )
                        continue

                    if st_type == "conflict_school":
                        if uname in confirmed_overwrites:
                            uid_target = int(it["user_id"])
                            new_school = it["excel_school"]
                            new_school_year = it.get("excel_school_year") or ""
                            if new_school_year:
                                conn.execute(
                                    "UPDATE users SET school_name = ?, school_year = ?, updated_at = ? WHERE id = ? AND role = 'student'",
                                    (new_school, new_school_year, ts, uid_target),
                                )
                            else:
                                conn.execute(
                                    "UPDATE users SET school_name = ?, updated_at = ? WHERE id = ? AND role = 'student'",
                                    (new_school, ts, uid_target),
                                )
                            invalidate_token_cache(user_id=uid_target)
                            overwritten_conflicts.append(
                                {
                                    "username": uname,
                                    "full_name": it["full_name"],
                                    "class_name": it["class_name"],
                                    "previous_school": it["current_school"],
                                    "school_name": new_school,
                                    "school_year": new_school_year or (it.get("current_school_year") or ""),
                                }
                            )
                        else:
                            skipped_conflicts.append(
                                {
                                    "username": uname,
                                    "full_name": it["full_name"],
                                    "current_school": it["current_school"],
                                    "excel_school": it["excel_school"],
                                }
                            )
                        continue

                    # status == 'matched': nếu file nhập có cung cấp Năm học mới thì lưu bổ sung riêng trường school_year (không đổi dữ liệu cũ khác)
                    excel_sy = it.get("excel_school_year") or ""
                    cur_sy = it.get("current_school_year") or ""
                    if excel_sy and excel_sy != cur_sy and it.get("user_id"):
                        uid_target = int(it["user_id"])
                        conn.execute(
                            "UPDATE users SET school_year = ?, updated_at = ? WHERE id = ? AND role = 'student'",
                            (excel_sy, ts, uid_target),
                        )
                        invalidate_token_cache(user_id=uid_target)
                        updated_school_years.append(
                            {
                                "username": uname,
                                "full_name": it["full_name"],
                                "class_name": it["class_name"],
                                "school_name": it.get("current_school") or "",
                                "previous_school_year": cur_sy,
                                "school_year": excel_sy,
                            }
                        )
                    else:
                        skipped_matched.append(uname)

                conn.commit()
                if created or updated_schools or overwritten_conflicts:
                    invalidate_honor_cache()
                parts_msg = []
                if created:
                    parts_msg.append(f"tạo mới {len(created)} HS")
                if updated_schools:
                    parts_msg.append(f"bổ sung Trường cho {len(updated_schools)} HS đã tồn tại")
                if updated_school_years:
                    parts_msg.append(f"cập nhật Năm học cho {len(updated_school_years)} HS đã tồn tại")
                if overwritten_conflicts:
                    parts_msg.append(f"cập nhật đổi Trường cho {len(overwritten_conflicts)} HS đã xác nhận")
                if skipped_matched:
                    parts_msg.append(f"giữ nguyên {len(skipped_matched)} HS trùng khớp")
                if skipped_conflicts:
                    parts_msg.append(f"chờ xác nhận {len(skipped_conflicts)} HS khác Trường")
                summary_msg = f"Xử lý xong '{filename}': " + (", ".join(parts_msg) if parts_msg else "không có thay đổi nào.")

                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "created_count": len(created),
                        "updated_school_count": len(updated_schools),
                        "updated_school_year_count": len(updated_school_years),
                        "overwritten_conflict_count": len(overwritten_conflicts),
                        "matched_count": len(skipped_matched),
                        "pending_conflict_count": len(skipped_conflicts),
                        "created_usernames": created,
                        "created_students": created_students,
                        "updated_schools": updated_schools,
                        "updated_school_years": updated_school_years,
                        "overwritten_conflicts": overwritten_conflicts,
                        "skipped": skipped_matched,
                        "skipped_conflicts": skipped_conflicts,
                        "warnings": warnings,
                        "errors": errors,
                        "message": summary_msg,
                    },
                )

            # ------------------ THI THỬ TỐT NGHIỆP THPT (POST) ------------------
            if path == "/api/mock-exams":
                # Cả Quản trị viên (admin) và Giáo viên (teacher) đều được quyền thêm đề thi mới
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                content = body.get("content")
                if not isinstance(content, dict):
                    return self.send_json(400, {"error": "Nội dung đề thi không hợp lệ."})
                exam_fmt = resolve_exam_format(content, body.get("exam_format"))
                content = dict(content)
                content["exam_format"] = exam_fmt
                if exam_fmt == EXAM_FORMAT_MCQ40:
                    content["true_false"] = []
                    content["short_answer"] = []
                total_q, max_score = compute_exam_max_score(content)
                if total_q <= 0:
                    return self.send_json(400, {"error": "Đề thi phải có ít nhất 1 câu hỏi."})

                row_mx = conn.execute("SELECT COALESCE(MAX(order_number), 0) AS mx FROM mock_exams").fetchone()
                order_num = int((row_mx["mx"] if row_mx else 0) or 0) + 1
                header_label = "PHÒNG LUYỆN TẬP"
                title = (body.get("title") or "").strip() or f"Đề số {order_num}"
                subtitle = (body.get("subtitle") or "").strip()
                default_dur = 50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45
                duration_minutes = int(body.get("duration_minutes") or default_dur)
                if duration_minutes < 5 or duration_minutes > 180:
                    duration_minutes = default_dur
                source_filename = (body.get("source_filename") or "").strip()
                exam_fmt_label = get_exam_format_label(exam_fmt, len(content.get("mcq") or []))
                ts = now_iso()

                cur = conn.execute(
                    """
                    INSERT INTO mock_exams
                    (order_number, header_label, title, subtitle, duration_minutes, source_filename,
                     content_json, question_count, max_score, created_by, created_by_name, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        order_num,
                        header_label,
                        title,
                        subtitle,
                        duration_minutes,
                        source_filename,
                        json.dumps(content, ensure_ascii=False),
                        total_q,
                        max_score,
                        staff["id"],
                        staff["full_name"],
                        ts,
                        ts,
                    ),
                )
                conn.commit()
                new_id = cur.lastrowid
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "exam": {
                            "id": new_id,
                            "order_number": order_num,
                            "header_label": header_label,
                            "title": title,
                            "subtitle": subtitle,
                            "duration_minutes": duration_minutes,
                            "exam_format": exam_fmt,
                            "exam_format_label": exam_fmt_label,
                            "question_count": total_q,
                            "max_score": max_score,
                            "created_by_name": staff["full_name"],
                            "created_at": ts,
                        },
                        "message": f"Đã tạo thành công {header_label} — Đề số {order_num} ({exam_fmt_label}, {total_q} câu, {duration_minutes} phút)!",
                    },
                )

            m_me_sub = re.match(r"^/api/mock-exams/(\d+)/submit$", path)
            if m_me_sub:
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                exam_id = int(m_me_sub.group(1))
                row = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (exam_id,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy đề thi thử."})
                content = json.loads(row["content_json"])
                exam_fmt = resolve_exam_format(content)
                content["exam_format"] = exam_fmt
                answers = body.get("answers") or {}
                auto_timeout = bool(body.get("auto_submitted_timeout"))

                # Kiểm tra bắt buộc làm hết 100% câu hỏi mới được bấm Nộp bài (trừ khi hết giờ tự nộp)
                if not auto_timeout:
                    ans_mcq = answers.get("mcq") or {}
                    ans_tf = answers.get("true_false") or {}
                    ans_sa = answers.get("short_answer") or {}
                    missing = []
                    for i, q in enumerate(content.get("mcq") or [], start=1):
                        v = ans_mcq.get(q.get("id"))
                        if v is None or str(v) == "":
                            missing.append(f"Câu {i}" if exam_fmt == EXAM_FORMAT_MCQ40 else f"Phần I - Câu {i}")
                    for i, q in enumerate(content.get("true_false") or [], start=1):
                        for st in (q.get("statements") or []):
                            if ans_tf.get(f"{q.get('id')}:{st.get('key')}") is None:
                                missing.append(f"Phần II - Câu {i} ({st.get('key')})")
                                break
                    for i, q in enumerate(content.get("short_answer") or [], start=1):
                        if not str(ans_sa.get(q.get("id")) or "").strip():
                            missing.append(f"Phần III - Câu {i}")
                    if missing:
                        return self.send_json(
                            400,
                            {
                                "error": f"Bạn cần hoàn thành tất cả các câu hỏi trước khi nộp bài (còn thiếu {len(missing)} câu: {', '.join(missing[:5])}{'...' if len(missing) > 5 else ''})."
                            },
                        )

                result = grade_mock_exam_submission(content, answers)
                ts_now = now_iso()
                started_at = to_vn_iso(body.get("started_at") or "") or ts_now
                duration_seconds = max(0, int(body.get("duration_seconds") or 0))

                attempt_id = None
                if user["role"] == "student":
                    cur = conn.execute(
                        """
                        INSERT INTO mock_exam_attempts
                        (exam_id, user_id, started_at, submitted_at, duration_seconds,
                         score, max_score, part1_score, part2_score, part3_score,
                         correct_count, total_questions, answers_json)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            exam_id,
                            user["id"],
                            started_at,
                            ts_now,
                            duration_seconds,
                            result["score"],
                            result["max_score"],
                            result["part1_score"],
                            result["part2_score"],
                            result["part3_score"],
                            result["correct_count"],
                            result["total_questions"],
                            json.dumps(answers, ensure_ascii=False),
                        ),
                    )
                    conn.commit()
                    attempt_id = cur.lastrowid
                return self.send_json(
                    201 if user["role"] == "student" else 200,
                    {
                        "ok": True,
                        "admin_test_mode": user["role"] != "student",
                        "attempt_id": attempt_id,
                        "started_at": started_at,
                        "submitted_at": ts_now,
                        "duration_seconds": duration_seconds,
                        "result": result,
                        "exam": {
                            "id": row["id"],
                            "order_number": row["order_number"],
                            "header_label": row["header_label"] or "PHÒNG LUYỆN TẬP",
                            "title": row["title"],
                            "subtitle": row["subtitle"] or "",
                            "duration_minutes": row["duration_minutes"] or (50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45),
                            "exam_format": exam_fmt,
                            "exam_format_label": get_exam_format_label(exam_fmt, len(content.get("mcq") or [])),
                            "content": content,
                        },
                    },
                )

            m_me_del = re.match(r"^/api/mock-exams/(\d+)/delete$", path)
            if m_me_del:
                # CHỈ Quản trị viên (admin) mới được quyền xoá đề thi đã upload; Giáo viên bị chặn 403!
                user = self.require_user(conn, qs, body)
                if not user:
                    return
                if user["role"] != "admin":
                    return self.send_json(
                        403,
                        {
                            "error": "Giáo viên chỉ được quyền thêm đề thi, không được quyền xoá đề đã tải lên. Chỉ Quản trị viên mới có quyền xoá."
                        },
                    )
                exam_id = int(m_me_del.group(1))
                row = conn.execute("SELECT id, order_number, title FROM mock_exams WHERE id = ?", (exam_id,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy đề thi cần xoá."})
                conn.execute("DELETE FROM mock_exam_attempts WHERE exam_id = ?", (exam_id,))
                conn.execute("DELETE FROM mock_exams WHERE id = ?", (exam_id,))
                conn.commit()
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "deleted_id": exam_id,
                        "message": f"Đã xoá Đề số {row['order_number']} khỏi Phòng luyện tập.",
                    },
                )

            # Admin & Teacher: Thêm hàng loạt câu hỏi ôn tập (từ file Word/PDF sau khi xem trước) mà KHÔNG thay đổi câu hỏi cũ
            m_rev_bulk = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/review-questions/bulk-add$", path)
            if m_rev_bulk:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                tid = m_rev_bulk.group(1)
                q_bundle = body.get("questions")
                if not isinstance(q_bundle, dict):
                    return self.send_json(400, {"error": "Danh sách câu hỏi cần thêm không hợp lệ."})

                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})

                try:
                    content = json.loads(row["content_json"]) or {}
                except Exception:
                    return self.send_json(500, {"error": "Dữ liệu chủ đề trong CSDL bị lỗi."})

                lessons = content.get("lessons") or []
                lesson_map = {str(l.get("id") or ""): l for l in lessons if isinstance(l, dict)}
                def_lesson_id = str(body.get("lesson_id") or "").strip()
                def_ls = lesson_map.get(def_lesson_id) or (lessons[0] if lessons else None)

                review = content.setdefault("review", {"mcq": [], "true_false": [], "short_answer": []})
                review.setdefault("mcq", [])
                review.setdefault("true_false", [])
                review.setdefault("short_answer", [])

                def _norm_lvl(v: str) -> str:
                    s = str(v or "").strip().lower()
                    return s if s in ("nhan_biet", "thong_hieu", "van_dung") else "thong_hieu"

                def _resolve_lesson(q_dict: dict):
                    lid = str(q_dict.get("lesson_id") or "").strip()
                    lobj = lesson_map.get(lid) or def_ls
                    return (
                        str(lobj.get("id") or "") if lobj else lid,
                        str(lobj.get("number") or "") if lobj else str(q_dict.get("lesson") or ""),
                    )

                batch_id = secrets.token_hex(4)
                added_mcq = 0
                added_tf = 0
                added_sa = 0

                for idx, raw_q in enumerate(q_bundle.get("mcq") or [], 1):
                    if not isinstance(raw_q, dict):
                        continue
                    q_txt = str(raw_q.get("question") or "").strip()
                    opts = [str(o or "").strip() for o in (raw_q.get("options") or []) if str(o or "").strip()]
                    if not q_txt or len(opts) < 2:
                        continue
                    corr = raw_q.get("correct_index")
                    if corr is not None and str(corr) != "":
                        try:
                            corr = int(corr)
                            if corr < 0 or corr >= len(opts):
                                corr = None
                        except Exception:
                            corr = None
                    else:
                        corr = None
                    lid, lnum = _resolve_lesson(raw_q)
                    review["mcq"].append(
                        {
                            "id": f"{tid}-mcq-{batch_id}-{idx}",
                            "lesson_id": lid,
                            "lesson": lnum,
                            "cognitive_level": _norm_lvl(raw_q.get("cognitive_level")),
                            "question": q_txt,
                            "images": raw_q.get("images") if isinstance(raw_q.get("images"), list) else [],
                            "tables": raw_q.get("tables") if isinstance(raw_q.get("tables"), list) else [],
                            "options": opts[:4],
                            "correct_index": corr,
                            "answer_key_ready": corr is not None,
                            "explanation": str(raw_q.get("explanation") or "").strip(),
                        }
                    )
                    added_mcq += 1

                for idx, raw_q in enumerate(q_bundle.get("true_false") or [], 1):
                    if not isinstance(raw_q, dict):
                        continue
                    stem_txt = str(raw_q.get("stem") or raw_q.get("question") or "").strip()
                    raw_stmts = raw_q.get("statements") or []
                    stmts = []
                    for si, st in enumerate(raw_stmts[:4]):
                        if not isinstance(st, dict):
                            continue
                        st_txt = str(st.get("text") or "").strip()
                        if not st_txt:
                            continue
                        ans_v = st.get("answer")
                        if isinstance(ans_v, str):
                            ans_v = True if ans_v.lower() in ("true", "1", "đ", "đúng") else (False if ans_v.lower() in ("false", "0", "s", "sai") else None)
                        elif ans_v is not None:
                            ans_v = bool(ans_v)
                        stmts.append(
                            {
                                "key": str(st.get("key") or chr(97 + si)).strip().lower()[:1] or chr(97 + si),
                                "text": st_txt,
                                "answer": ans_v,
                                "explanation": str(st.get("explanation") or "").strip(),
                            }
                        )
                    if not stem_txt or not stmts:
                        continue
                    lid, lnum = _resolve_lesson(raw_q)
                    review["true_false"].append(
                        {
                            "id": f"{tid}-tf-{batch_id}-{idx}",
                            "lesson_id": lid,
                            "lesson": lnum,
                            "cognitive_level": _norm_lvl(raw_q.get("cognitive_level")),
                            "stem": stem_txt,
                            "images": raw_q.get("images") if isinstance(raw_q.get("images"), list) else [],
                            "tables": raw_q.get("tables") if isinstance(raw_q.get("tables"), list) else [],
                            "statements": stmts,
                            "answer_key_ready": all(s["answer"] is not None for s in stmts),
                            "explanation": str(raw_q.get("explanation") or "").strip(),
                        }
                    )
                    added_tf += 1

                for idx, raw_q in enumerate(q_bundle.get("short_answer") or [], 1):
                    if not isinstance(raw_q, dict):
                        continue
                    q_txt = str(raw_q.get("question") or "").strip()
                    if not q_txt:
                        continue
                    raw_acc = raw_q.get("accepted_answers") or []
                    if isinstance(raw_acc, str):
                        raw_acc = [x.strip() for x in raw_acc.split("|") if x.strip()]
                    acc = [str(x).strip().replace(".", ",")[:6] for x in raw_acc if str(x).strip()]
                    lid, lnum = _resolve_lesson(raw_q)
                    review["short_answer"].append(
                        {
                            "id": f"{tid}-sa-{batch_id}-{idx}",
                            "lesson_id": lid,
                            "lesson": lnum,
                            "cognitive_level": _norm_lvl(raw_q.get("cognitive_level")),
                            "question": q_txt,
                            "images": raw_q.get("images") if isinstance(raw_q.get("images"), list) else [],
                            "tables": raw_q.get("tables") if isinstance(raw_q.get("tables"), list) else [],
                            "accepted_answers": acc,
                            "answer_key_ready": len(acc) > 0,
                            "explanation": str(raw_q.get("explanation") or "").strip(),
                        }
                    )
                    added_sa += 1

                total_added = added_mcq + added_tf + added_sa
                if total_added == 0:
                    return self.send_json(400, {"error": "Không có câu hỏi hợp lệ nào được chọn để thêm vào ngân hàng."})

                ts = now_iso()
                conn.execute(
                    """
                    UPDATE topics
                    SET content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (json.dumps(content, ensure_ascii=False), staff["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                content["updated_at"] = ts
                content["can_view_review_keys"] = True
                return self.send_json(
                    201,
                    {
                        "ok": True,
                        "added_counts": {
                            "mcq": added_mcq,
                            "true_false": added_tf,
                            "short_answer": added_sa,
                            "total": total_added,
                        },
                        "topic": content,
                        "updated_at": ts,
                        "message": f"Đã thêm {total_added} câu hỏi mới (TN: {added_mcq} · Đ/S: {added_tf} · TLN: {added_sa}) vào ngân hàng ôn tập!",
                    },
                )

            m_rev_q_del = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/review-question/delete$", path)
            if m_rev_q_del:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                tid = m_rev_q_del.group(1)
                kind = str(body.get("kind") or "").strip()
                qid = str(body.get("question_id") or "").strip()
                if kind not in ("mcq", "true_false", "short_answer") or not qid:
                    return self.send_json(400, {"error": "Dữ liệu câu hỏi cần xoá không hợp lệ."})

                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})

                try:
                    content = json.loads(row["content_json"]) or {}
                except Exception:
                    return self.send_json(500, {"error": "Dữ liệu chủ đề trong CSDL bị lỗi."})

                review = content.setdefault("review", {"mcq": [], "true_false": [], "short_answer": []})
                q_list = review.get(kind)
                if not isinstance(q_list, list):
                    return self.send_json(404, {"error": "Không tìm thấy danh sách câu hỏi tương ứng."})

                before_len = len(q_list)
                new_list = [x for x in q_list if not (isinstance(x, dict) and str(x.get("id") or "") == qid)]
                if len(new_list) == before_len:
                    return self.send_json(404, {"error": "Không tìm thấy câu hỏi cần xoá trong ngân hàng ôn tập."})

                review[kind] = new_list
                ts = now_iso()
                conn.execute(
                    """
                    UPDATE topics
                    SET content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (json.dumps(content, ensure_ascii=False), staff["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                content["updated_at"] = ts
                content["can_view_review_keys"] = True
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "deleted_kind": kind,
                        "deleted_id": qid,
                        "topic": content,
                        "updated_at": ts,
                        "message": "Đã xoá câu hỏi khỏi ngân hàng ôn tập!",
                    },
                )

            # ------------------ BÀI GIẢNG TƯƠNG TÁC & LỒNG TIẾNG 3B (POST) ------------------
            m_lec_prog = re.match(r"^/api/lectures/([a-zA-Z0-9_-]+)/progress$", path)
            if m_lec_prog:
                user = self.require_user(conn, qs, body)
                if not user:
                    return
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "preview_mode": True})
                code, res_p = save_student_lecture_progress(conn, int(user["id"]), m_lec_prog.group(1), body)
                return self.send_json(code, res_p)

            m_lec_del = re.match(r"^/api/staff/lectures/([a-zA-Z0-9_-]+)/delete$", path)
            if m_lec_del:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_d = delete_lecture(conn, m_lec_del.group(1))
                return self.send_json(code, res_d)

            m_vp_def = re.match(r"^/api/staff/lectures/voice-profiles/([a-zA-Z0-9_-]+)/default$", path)
            if m_vp_def:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_vd = set_default_voice_profile(conn, m_vp_def.group(1))
                return self.send_json(code, res_vd)

            m_vp_del = re.match(r"^/api/staff/lectures/voice-profiles/([a-zA-Z0-9_-]+)/delete$", path)
            if m_vp_del:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_vx = delete_voice_profile(conn, m_vp_del.group(1))
                return self.send_json(code, res_vx)

            if path == "/api/staff/lectures/preview-tts-text":
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                raw_txt = str(body.get("text") or "")
                return self.send_json(200, {"ok": True, "tts_text": normalize_bio12_for_tts(raw_txt)})

            return self.send_json(404, {"error": "API endpoint không tồn tại."})

    # ---------------------- PUT ROUTES ----------------------
    def do_PUT(self):
        try:
            self._handle_put()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except Exception as e:
            traceback.print_exc()
            try:
                self.send_json(500, {"error": f"Hệ thống đang bận, vui lòng thử lại ({type(e).__name__})."})
            except Exception:
                pass

    def _handle_put(self):
        parsed = urlparse(self.path)
        path = strip_base_path(parsed.path)
        qs = parse_qs(parsed.query)
        body = self.read_json_body()

        with DB_LOCK:
            conn = get_conn()
            try:
                self._dispatch_put(conn, path, qs, body)
            finally:
                conn.close()

    def _dispatch_put(self, conn, path, qs, body):
        if True:
            # Giáo viên & Quản trị viên: Cập nhật phòng Kiểm tra lấy điểm (Mở/Đóng, Công bố 4 mức, Đổi PIN, Cấu trúc, Lượt...)
            m_ge_put = re.match(r"^/api/staff/graded-exams/(\d+)$", path)
            if m_ge_put:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_gu = update_graded_exam(conn, int(m_ge_put.group(1)), body, actor=staff)
                return self.send_json(code, res_gu)

            # Giáo viên & Quản trị viên: Lưu chỉnh sửa Bài giảng tương tác & Hồ sơ giọng nói
            m_vp_put = re.match(r"^/api/staff/lectures/voice-profiles/([a-zA-Z0-9_-]+)$", path)
            if m_vp_put:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_vpu = update_voice_profile_transcript(
                    conn,
                    m_vp_put.group(1),
                    name=body.get("name"),
                    transcript=body.get("transcript"),
                )
                return self.send_json(code, res_vpu)

            m_lec_put = re.match(r"^/api/staff/lectures/([a-zA-Z0-9_-]+)$", path)
            if m_lec_put:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                code, res_lu = update_lecture(conn, m_lec_put.group(1), body, actor=staff)
                return self.send_json(code, res_lu)

            # Lưu nháp bài tập Lý thuyết / Hệ thống kiến thức (CHẶN Giáo viên 403)
            if path == "/api/progress/exercise-draft":
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                if user["role"] == "student":
                    lock_st = get_student_active_graded_lock(conn, int(user["id"]))
                    if lock_st and lock_st.get("lock_study_content"):
                        return self.send_json(423, {"error": "Nội dung Lý thuyết & Hệ thống kiến thức đang tạm khóa trong suốt thời gian làm bài kiểm tra lấy điểm."})
                if user["role"] != "student":
                    return self.send_json(200, {"ok": True, "admin_test_mode": True})
                topic_id = str(body.get("topic_id") or "").strip()
                source_tab = str(body.get("source_tab") or "theory").strip()
                scope_key = str(body.get("scope_key") or "").strip()
                if not topic_id or not scope_key:
                    return self.send_json(400, {"error": "Thiếu topic_id hoặc scope_key."})
                res_d = save_exercise_draft(
                    conn,
                    user_id=int(user["id"]),
                    topic_id=topic_id,
                    source_tab=source_tab,
                    scope_key=scope_key,
                    answers=body.get("answers") or {},
                    checked_units=body.get("checked_units") or [],
                )
                return self.send_json(200, res_d)

            # Tự động lưu câu trả lời trong lượt làm bài Ôn tập đang mở (CHẶN Giáo viên 403)
            m_rev_ans = re.match(r"^/api/review/sessions/([a-zA-Z0-9_-]+)/answers$", path)
            if m_rev_ans:
                user = self.require_learner_or_admin_test(conn, qs, body)
                if not user:
                    return
                code, res_a = save_review_session_answers(
                    conn,
                    user_id=int(user["id"]),
                    session_uid=m_rev_ans.group(1),
                    answers=body.get("answers"),
                    device_token=self.get_auth_token(qs, body) or "",
                    heartbeat_only=bool(body.get("heartbeat_only")),
                    is_staff=(user["role"] != "student"),
                )
                return self.send_json(code, res_a)

            # Admin ONLY: Chỉnh sửa thông tin tài khoản & Thay đổi vai trò (admin / teacher / student)
            m_adm_u = re.match(r"^/api/admin/users/(\d+)$", path)
            if m_adm_u:
                admin = self.require_admin(conn, qs, body)
                if not admin:
                    return
                uid = int(m_adm_u.group(1))
                target = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not target:
                    return self.send_json(404, {"error": "Không tìm thấy tài khoản."})
                new_role = str(body.get("role") or target["role"]).strip().lower()
                if new_role not in ("admin", "teacher", "student"):
                    return self.send_json(400, {"error": "Vai trò không hợp lệ (chỉ chấp nhận admin, teacher, student)."})
                if new_role != "admin" and (uid == int(admin["id"]) or target["username"].lower() == ADMIN_USERNAME):
                    return self.send_json(403, {"error": "Không thể hạ quyền tài khoản Quản trị gốc hoặc tài khoản đang đăng nhập."})
                full_name = (body.get("full_name") if "full_name" in body else target["full_name"] or "").strip() or target["full_name"]
                email = (body.get("email") if "email" in body else target["email"] or "").strip().lower() or target["email"]
                dup_em = conn.execute("SELECT id FROM users WHERE lower(email) = ? AND id != ?", (email, uid)).fetchone()
                if dup_em:
                    return self.send_json(409, {"error": "Email này đã được sử dụng bởi tài khoản khác."})
                class_name = (body.get("class_name") if "class_name" in body else target["class_name"] or "").strip()
                school_name = (body.get("school_name") if "school_name" in body else target["school_name"] or "").strip()
                school_year = (
                    normalize_school_year_cell(body.get("school_year"))
                    if "school_year" in body
                    else (target["school_year"] if "school_year" in target.keys() else "") or ""
                )
                phone = (body.get("phone") if "phone" in body else target["phone"] or "").strip()
                role_changed = new_role != target["role"]
                ts = now_iso()
                conn.execute(
                    """
                    UPDATE users
                    SET full_name = ?, email = ?, role = ?, class_name = ?, school_name = ?, school_year = ?, phone = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (full_name, email, new_role, class_name, school_name, school_year, phone, ts, uid),
                )
                if role_changed:
                    # Thu hồi phiên cũ khi đổi vai trò để đảm bảo không còn quyền cũ trong cache/token
                    conn.execute("DELETE FROM auth_tokens WHERE user_id = ?", (uid,))
                conn.commit()
                invalidate_token_cache(user_id=uid)
                if new_role == "student" or target["role"] == "student":
                    invalidate_honor_cache()
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "user": sanitize_user(updated),
                        "message": f"Đã cập nhật tài khoản '@{target['username']}' (vai trò: {new_role.upper()}).",
                    },
                )

            # Update user profile (Student or Teacher)
            if path == "/api/profile":
                user = self.require_user(conn, qs, body)
                if not user:
                    return

                full_name = (body.get("full_name") or user["full_name"]).strip()
                email = (body.get("email") or user["email"]).strip().lower()
                class_name = (body.get("class_name") if "class_name" in body else user["class_name"]).strip()
                school_name = (body.get("school_name") if "school_name" in body else user["school_name"]).strip()
                # Bảo vệ quy tắc Mục V: Học sinh không được tự thay đổi Lớp (từ SBD) & Trường đã được Quản trị viên thiết lập
                if user["role"] == "student":
                    locked_cls = derive_class_from_sbd(user["username"]) or (user["class_name"] or "").strip()
                    if locked_cls:
                        class_name = locked_cls
                    locked_sch = (user["school_name"] or "").strip()
                    if locked_sch:
                        school_name = locked_sch
                phone = (body.get("phone") if "phone" in body else user["phone"]).strip()
                bio = (body.get("bio") if "bio" in body else user["bio"]).strip()
                avatar_color = (body.get("avatar_color") or user["avatar_color"]).strip()

                # Check email uniqueness
                dup = conn.execute(
                    "SELECT id FROM users WHERE lower(email) = ? AND id != ?", (email, user["id"])
                ).fetchone()
                if dup:
                    return self.send_json(409, {"error": "Email này đã được sử dụng bởi tài khoản khác."})

                # Optional password update
                new_password = body.get("new_password") or ""
                current_password = body.get("current_password") or ""
                password_hash = user["password_hash"]
                if new_password:
                    if len(new_password) < 4:
                        return self.send_json(400, {"error": "Mật khẩu mới cần tối thiểu 4 ký tự."})
                    if not verify_password(current_password, user["password_hash"]):
                        return self.send_json(400, {"error": "Mật khẩu hiện tại không đúng."})
                    password_hash = hash_password(new_password)

                ts = now_iso()
                conn.execute(
                    """
                    UPDATE users
                    SET full_name = ?, email = ?, class_name = ?, school_name = ?,
                        phone = ?, bio = ?, avatar_color = ?, password_hash = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        full_name,
                        email,
                        class_name,
                        school_name,
                        phone,
                        bio,
                        avatar_color,
                        password_hash,
                        ts,
                        user["id"],
                    ),
                )
                conn.commit()
                invalidate_token_cache(user_id=user["id"])
                if user["role"] == "student":
                    invalidate_honor_cache()
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                if new_password and updated["role"] in ("teacher", "student"):
                    record_password_change(conn, updated, reason="profile_change")
                return self.send_json(200, {"user": sanitize_user(updated), "message": "Đã cập nhật hồ sơ thành công!"})

            # Admin: Chỉnh sửa nhanh tên / mô tả / thứ tự Chủ đề tại mục Quản trị hệ thống
            m_meta = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/meta$", path)
            if m_meta:
                teacher = self.require_admin(conn, qs, body)
                if not teacher:
                    return
                tid = m_meta.group(1)
                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})

                new_title = (body.get("title") or "").strip()
                if not new_title:
                    return self.send_json(400, {"error": "Tên Chủ đề không được để trống."})
                new_subtitle = (body.get("subtitle") if "subtitle" in body else (row["subtitle"] or "")).strip()
                new_order = int(body.get("order_index") or row["order_index"] or 1)
                ts = now_iso()

                content = json.loads(row["content_json"])
                content["title"] = new_title
                content["subtitle"] = new_subtitle
                content["order_index"] = new_order

                conn.execute(
                    """
                    UPDATE topics
                    SET order_index = ?, title = ?, subtitle = ?, content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (new_order, new_title, new_subtitle, json.dumps(content, ensure_ascii=False), teacher["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "topic": {
                            "id": tid,
                            "order_index": new_order,
                            "title": new_title,
                            "subtitle": new_subtitle,
                            "status": row["status"],
                            "updated_at": ts,
                        },
                        "message": f"Đã cập nhật tên Chủ đề thành '{new_title}'.",
                    },
                )

            # Admin & Teacher: Cập nhật đề thi thử Tốt nghiệp THPT đã tải lên (sửa lệnh hỏi, nội dung, đáp án)
            m_me_put = re.match(r"^/api/mock-exams/(\d+)$", path)
            if m_me_put:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                exam_id = int(m_me_put.group(1))
                row = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (exam_id,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy đề thi thử."})
                content = body.get("content")
                if not isinstance(content, dict):
                    return self.send_json(400, {"error": "Nội dung đề thi không hợp lệ."})
                exam_fmt = resolve_exam_format(content, body.get("exam_format"))
                content = dict(content)
                content["exam_format"] = exam_fmt
                if exam_fmt == EXAM_FORMAT_MCQ40:
                    content["true_false"] = []
                    content["short_answer"] = []
                total_q, max_score = compute_exam_max_score(content)
                if total_q <= 0:
                    return self.send_json(400, {"error": "Đề thi phải có ít nhất 1 câu hỏi."})
                title = (body.get("title") or row["title"]).strip()
                subtitle = (body.get("subtitle") if "subtitle" in body else (row["subtitle"] or "")).strip()
                default_dur = 50 if exam_fmt == EXAM_FORMAT_MCQ40 else 45
                duration_minutes = int(body.get("duration_minutes") or row["duration_minutes"] or default_dur)
                if duration_minutes < 5 or duration_minutes > 180:
                    duration_minutes = default_dur
                exam_fmt_label = get_exam_format_label(exam_fmt, len(content.get("mcq") or []))
                ts = now_iso()
                conn.execute(
                    """
                    UPDATE mock_exams
                    SET title = ?, subtitle = ?, duration_minutes = ?, content_json = ?,
                        question_count = ?, max_score = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        title,
                        subtitle,
                        duration_minutes,
                        json.dumps(content, ensure_ascii=False),
                        total_q,
                        max_score,
                        ts,
                        exam_id,
                    ),
                )
                conn.commit()
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "exam_format": exam_fmt,
                        "exam_format_label": exam_fmt_label,
                        "message": f"Đã cập nhật Đề số {row['order_number']} ({exam_fmt_label}, {total_q} câu).",
                    },
                )

            # Admin & Teacher: Sửa trực tiếp nội dung (lệnh hỏi, phương án/phát biểu, đáp án, giải thích, mức độ) của 1 câu hỏi Ôn tập
            m_rev_q = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)/review-question$", path)
            if m_rev_q:
                staff = self.require_teacher(conn, qs, body)
                if not staff:
                    return
                tid = m_rev_q.group(1)
                kind = str(body.get("kind") or "").strip()
                qid = str(body.get("question_id") or "").strip()
                patch = body.get("patch")
                if kind not in ("mcq", "true_false", "short_answer") or not qid or not isinstance(patch, dict):
                    return self.send_json(400, {"error": "Dữ liệu câu hỏi cần chỉnh sửa không hợp lệ."})

                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})

                try:
                    content = json.loads(row["content_json"]) or {}
                except Exception:
                    return self.send_json(500, {"error": "Dữ liệu chủ đề trong CSDL bị lỗi."})

                review = content.setdefault("review", {"mcq": [], "true_false": [], "short_answer": []})
                q_list = review.get(kind)
                if not isinstance(q_list, list):
                    return self.send_json(404, {"error": "Không tìm thấy danh sách câu hỏi tương ứng."})

                target_q = next((x for x in q_list if isinstance(x, dict) and str(x.get("id") or "") == qid), None)
                if not target_q:
                    return self.send_json(404, {"error": "Không tìm thấy câu hỏi cần chỉnh sửa."})

                if "cognitive_level" in patch:
                    raw_lvl = str(patch.get("cognitive_level") or "").strip().lower()
                    lvl_alias = {
                        "nhan_biet": "nhan_biet",
                        "nb": "nhan_biet",
                        "thong_hieu": "thong_hieu",
                        "hieu": "thong_hieu",
                        "th": "thong_hieu",
                        "van_dung": "van_dung",
                        "vd": "van_dung",
                    }
                    norm_lvl = lvl_alias.get(raw_lvl)
                    if not norm_lvl:
                        return self.send_json(
                            400,
                            {"error": "Mức độ nhận thức không hợp lệ (chỉ chấp nhận NHAN_BIET, THONG_HIEU, VAN_DUNG)."},
                        )
                    target_q["cognitive_level"] = norm_lvl

                if "explanation" in patch:
                    target_q["explanation"] = str(patch.get("explanation") or "").strip()

                if "images" in patch:
                    raw_imgs = patch.get("images")
                    if not isinstance(raw_imgs, list):
                        return self.send_json(400, {"error": "Danh sách hình ảnh câu hỏi không hợp lệ."})
                    clean_imgs = []
                    for item in raw_imgs[:12]:
                        u = str(item or "").strip()
                        if not u:
                            continue
                        low = u.lower()
                        if not (
                            low.startswith("/uploads/")
                            or low.startswith("uploads/")
                            or low.startswith("/assets/")
                            or low.startswith("assets/")
                            or low.startswith("/brand/")
                            or low.startswith("brand/")
                            or low.startswith("https://")
                            or low.startswith("http://")
                            or low.startswith("data:image/")
                        ):
                            return self.send_json(400, {"error": "Đường dẫn hình ảnh không hợp lệ."})
                        clean_imgs.append(u)
                    target_q["images"] = clean_imgs

                if "image_sizes" in patch:
                    raw_sizes = patch.get("image_sizes")
                    if not isinstance(raw_sizes, list):
                        return self.send_json(400, {"error": "Kích thước hình ảnh không hợp lệ."})
                    img_count = len(target_q.get("images") or [])
                    clean_sizes = []
                    clean_widths_in = []
                    for idx_sz in range(img_count):
                        item_sz = raw_sizes[idx_sz] if idx_sz < len(raw_sizes) else None
                        if isinstance(item_sz, dict) and item_sz.get("width") is not None:
                            try:
                                w_px = int(float(item_sz.get("width")))
                            except (TypeError, ValueError):
                                w_px = 380
                            w_px = max(120, min(760, w_px))
                            align = str(item_sz.get("align") or "left").strip().lower()
                            if align not in ("left", "center", "right"):
                                align = "left"
                            clean_sizes.append({"width": w_px, "align": align})
                            clean_widths_in.append(round(w_px / 96.0, 2))
                        else:
                            clean_sizes.append(None)
                            clean_widths_in.append(None)
                    if any(x is not None for x in clean_sizes):
                        target_q["image_sizes"] = clean_sizes
                        target_q["image_widths"] = clean_widths_in
                    else:
                        target_q.pop("image_sizes", None)

                kept_table_orig_indices = None
                if "tables" in patch:
                    raw_tbls = patch.get("tables")
                    if not isinstance(raw_tbls, list):
                        return self.send_json(400, {"error": "Danh sách bảng dữ liệu không hợp lệ."})
                    clean_tbls = []
                    kept_table_orig_indices = []
                    for orig_ti, tbl in enumerate(raw_tbls[:8]):
                        if not isinstance(tbl, list) or not tbl:
                            continue
                        norm_rows = []
                        max_cols = 0
                        for r in tbl[:30]:
                            if not isinstance(r, list):
                                continue
                            cells = [str(c if c is not None else "").strip() for c in r[:12]]
                            max_cols = max(max_cols, len(cells))
                            norm_rows.append(cells)
                        if max_cols < 1 or not norm_rows:
                            continue
                        padded = [r + [""] * (max_cols - len(r)) for r in norm_rows]
                        if any(any(c for c in r) for r in padded):
                            clean_tbls.append(padded)
                            kept_table_orig_indices.append(orig_ti)
                    target_q["tables"] = clean_tbls
                    if not clean_tbls:
                        target_q.pop("table_merges", None)

                if "table_merges" in patch:
                    raw_tm = patch.get("table_merges")
                    if not isinstance(raw_tm, list):
                        return self.send_json(400, {"error": "Dữ liệu gộp ô (table_merges) không hợp lệ."})
                    tbls_now = target_q.get("tables") or []
                    clean_tm = []
                    any_merge = False
                    for ti, tbl in enumerate(tbls_now):
                        t_rows = len(tbl)
                        t_cols = max((len(r) for r in tbl), default=0)
                        src_ti = kept_table_orig_indices[ti] if kept_table_orig_indices is not None else ti
                        raw_list = raw_tm[src_ti] if (src_ti < len(raw_tm) and isinstance(raw_tm[src_ti], list)) else []
                        occupied = set()
                        valid_merges = []
                        for m in raw_list[:60]:
                            if not isinstance(m, dict):
                                continue
                            try:
                                mr = int(m.get("r"))
                                mc = int(m.get("c"))
                                mrs = int(m.get("rs", 1))
                                mcs = int(m.get("cs", 1))
                            except (TypeError, ValueError):
                                continue
                            if mr < 0 or mc < 0 or mr >= t_rows or mc >= t_cols:
                                continue
                            mrs = max(1, min(mrs, t_rows - mr))
                            mcs = max(1, min(mcs, t_cols - mc))
                            if mrs == 1 and mcs == 1:
                                continue
                            cells_rect = {(rr, cc) for rr in range(mr, mr + mrs) for cc in range(mc, mc + mcs)}
                            if cells_rect & occupied:
                                continue
                            occupied |= cells_rect
                            valid_merges.append({"r": mr, "c": mc, "rs": mrs, "cs": mcs})
                            any_merge = True
                        clean_tm.append(valid_merges)
                    if any_merge:
                        target_q["table_merges"] = clean_tm
                    else:
                        target_q.pop("table_merges", None)

                if kind == "mcq":
                    if "question" in patch:
                        q_txt = str(patch.get("question") or "").strip()
                        if not q_txt:
                            return self.send_json(400, {"error": "Nội dung lệnh hỏi không được để trống."})
                        target_q["question"] = q_txt
                    if "options" in patch:
                        raw_opts = patch.get("options")
                        if not isinstance(raw_opts, list):
                            return self.send_json(400, {"error": "Danh sách phương án không hợp lệ."})
                        clean_opts = [str(o or "").strip() for o in raw_opts if str(o or "").strip()]
                        if len(clean_opts) < 2:
                            return self.send_json(400, {"error": "Câu trắc nghiệm cần ít nhất 2 phương án trả lời."})
                        target_q["options"] = clean_opts
                    if "correct_index" in patch:
                        cidx = patch.get("correct_index")
                        cur_opts = target_q.get("options") or []
                        if cidx is None or cidx == "":
                            target_q["correct_index"] = None
                            target_q["answer_key_ready"] = False
                        else:
                            try:
                                cidx_int = int(cidx)
                            except (TypeError, ValueError):
                                return self.send_json(400, {"error": "Chỉ số đáp án đúng không hợp lệ."})
                            if cidx_int < 0 or cidx_int >= len(cur_opts):
                                return self.send_json(400, {"error": "Đáp án đúng nằm ngoài danh sách phương án."})
                            target_q["correct_index"] = cidx_int
                            target_q["answer_key_ready"] = True

                elif kind == "true_false":
                    if "stem" in patch or "question" in patch:
                        stem_txt = str(patch.get("stem") if "stem" in patch else patch.get("question") or "").strip()
                        if not stem_txt:
                            return self.send_json(400, {"error": "Nội dung lệnh hỏi Đúng/Sai không được để trống."})
                        target_q["stem"] = stem_txt
                    if "statements" in patch:
                        raw_stmts = patch.get("statements")
                        if not isinstance(raw_stmts, list) or not raw_stmts:
                            return self.send_json(400, {"error": "Câu Đúng/Sai cần ít nhất 1 phát biểu."})
                        letters = "abcdefgh"
                        new_stmts = []
                        for idx_s, st_in in enumerate(raw_stmts):
                            if not isinstance(st_in, dict):
                                continue
                            st_txt = str(st_in.get("text") or "").strip()
                            if not st_txt:
                                continue
                            st_key = str(st_in.get("key") or letters[min(len(new_stmts), len(letters) - 1)]).strip().lower()
                            raw_ans = st_in.get("answer")
                            ans_val = True if raw_ans is True else False if raw_ans is False else None
                            new_stmts.append(
                                {
                                    "key": st_key,
                                    "text": st_txt,
                                    "answer": ans_val,
                                    "explanation": str(st_in.get("explanation") or "").strip(),
                                }
                            )
                        if not new_stmts:
                            return self.send_json(400, {"error": "Nội dung các phát biểu Đúng/Sai không được để trống."})
                        target_q["statements"] = new_stmts
                        target_q["answer_key_ready"] = all(s.get("answer") is not None for s in new_stmts)

                else:  # short_answer
                    if "question" in patch:
                        q_txt = str(patch.get("question") or "").strip()
                        if not q_txt:
                            return self.send_json(400, {"error": "Nội dung câu hỏi trả lời ngắn không được để trống."})
                        target_q["question"] = q_txt
                    if "accepted_answers" in patch:
                        raw_acc = patch.get("accepted_answers")
                        if isinstance(raw_acc, str):
                            raw_list = [x.strip() for x in re.split(r"[;|]", raw_acc) if x.strip()]
                        elif isinstance(raw_acc, list):
                            raw_list = [str(x or "").strip() for x in raw_acc if str(x or "").strip()]
                        else:
                            raw_list = []
                        norm_acc = []
                        seen_acc = set()
                        for v in raw_list:
                            for cand in (v, v.replace(",", ".") if "," in v else (v.replace(".", ",") if "." in v else v)):
                                if cand and cand not in seen_acc:
                                    seen_acc.add(cand)
                                    norm_acc.append(cand)
                        target_q["accepted_answers"] = norm_acc
                        target_q["accepted"] = list(norm_acc)
                        target_q["answer_key_ready"] = len(norm_acc) > 0

                ts = now_iso()
                conn.execute(
                    """
                    UPDATE topics
                    SET content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (json.dumps(content, ensure_ascii=False), staff["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                content["updated_at"] = ts
                content["can_view_review_keys"] = True
                return self.send_json(
                    200,
                    {
                        "ok": True,
                        "question": target_q,
                        "topic": content,
                        "updated_at": ts,
                        "message": "Đã lưu chỉnh sửa câu hỏi thành công!",
                    },
                )

            # Admin: Update topic content (lessons, interactive video, knowledge system, quiz bank)
            m = re.match(r"^/api/topics/([a-zA-Z0-9_-]+)$", path)
            if m:
                teacher = self.require_admin(conn, qs, body)
                if not teacher:
                    return
                tid = m.group(1)
                row = conn.execute("SELECT * FROM topics WHERE id = ?", (tid,)).fetchone()
                if not row:
                    return self.send_json(404, {"error": "Không tìm thấy chủ đề."})

                content = body.get("content")
                if not isinstance(content, dict):
                    return self.send_json(400, {"error": "Dữ liệu chủ đề không hợp lệ."})

                old_content = {}
                try:
                    old_content = json.loads(row["content_json"]) or {}
                except Exception:
                    old_content = {}
                if "banner_image" not in content and old_content.get("banner_image"):
                    content["banner_image"] = old_content["banner_image"]

                content["id"] = tid
                title = (content.get("title") or row["title"]).strip()
                subtitle = (content.get("subtitle") or row["subtitle"]).strip()
                status = content.get("status") or row["status"]
                ts = now_iso()

                conn.execute(
                    """
                    UPDATE topics
                    SET title = ?, subtitle = ?, status = ?, content_json = ?, updated_by = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (title, subtitle, status, json.dumps(content, ensure_ascii=False), teacher["id"], ts, tid),
                )
                conn.commit()
                app_cache.invalidate_topics(tid)
                return self.send_json(200, {"ok": True, "topic": content, "updated_at": ts})

            return self.send_json(404, {"error": "API endpoint không tồn tại."})

    # ---------------------- STATIC FILE SERVING ----------------------
    def serve_static(self, path, raw_path: str = ""):
        if path == "/" or path == "":
            rel = "index.html"
        else:
            rel = path.lstrip("/")

        if rel == "uploads/chu-de-7/img_217a1f6879.png":
            override_p = os.path.normpath(os.path.join(STATIC_DIR, "assets", "cd7_img_217a1f6879.jpg"))
            if os.path.isfile(override_p):
                safe_path = override_p
            else:
                safe_path = os.path.normpath(os.path.join(STATIC_DIR, rel))
        elif rel.startswith("uploads/") and EXTRA_UPLOADS_DIR:
            static_cand = os.path.normpath(os.path.join(STATIC_DIR, rel))
            if os.path.isfile(static_cand):
                # Ưu tiên bản ảnh chuẩn hoá trong gói phát hành (static/uploads/) để bản sửa từ Git
                # luôn thắng mọi bản cũ/lỗi (.emf) từng lưu trên volume bền vững /data/uploads/
                safe_path = static_cand
            else:
                abs_extra = os.path.abspath(EXTRA_UPLOADS_DIR)
                candidate = os.path.abspath(
                    os.path.normpath(os.path.join(abs_extra, rel[len("uploads/") :]))
                )
                try:
                    in_extra = os.path.commonpath([candidate, abs_extra]) == abs_extra
                except ValueError:
                    in_extra = False
                if in_extra and os.path.isfile(candidate):
                    safe_path = candidate
                else:
                    safe_path = static_cand
        else:
            safe_path = os.path.normpath(os.path.join(STATIC_DIR, rel))

        abs_static = os.path.abspath(STATIC_DIR)
        abs_safe = os.path.abspath(safe_path)
        try:
            in_static = os.path.commonpath([abs_safe, abs_static]) == abs_static
        except ValueError:
            in_static = False
        in_extra_ok = bool(
            EXTRA_UPLOADS_DIR
            and os.path.commonpath([abs_safe, os.path.abspath(EXTRA_UPLOADS_DIR)])
            == os.path.abspath(EXTRA_UPLOADS_DIR)
        )
        if not in_static and not in_extra_ok:
            self.send_error(403, "Forbidden")
            return

        if not os.path.isfile(safe_path):
            # SPA fallback to index.html for non-asset paths
            if "." not in os.path.basename(rel):
                safe_path = os.path.join(STATIC_DIR, "index.html")
                rel = "index.html"
            elif rel in (
                "favicon.ico",
                "apple-touch-icon.png",
                "apple-touch-icon-precomposed.png",
            ):
                self.send_response(204)
                self.send_header("Cache-Control", "public, max-age=86400")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            else:
                self.send_error(404, "Not Found")
                return

        mime, _ = mimetypes.guess_type(safe_path)
        if not mime:
            mime = "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json", "image/svg+xml"):
            mime = f"{mime}; charset=utf-8"

        try:
            raw, gz, etag, mime_out = _get_cached_static(safe_path, mime)
            if rel == "index.html":
                if BASE_PATH != "/" and (
                    raw_path == BASE_PATH or raw_path.startswith(BASE_PATH + "/")
                ):
                    base_href = BASE_PATH.rstrip("/") + "/"
                else:
                    base_href = "/"
                html_str = raw.decode("utf-8", errors="replace")
                if "<base " not in html_str.lower():
                    html_str = html_str.replace(
                        "<head>", f'<head>\n  <base href="{base_href}" />', 1
                    )
                    raw = html_str.encode("utf-8")
                    gz = gzip.compress(raw, compresslevel=6) if len(raw) >= 512 else b""
                    etag = f'W/"{hashlib.sha1(raw).hexdigest()[:14]}"'
            is_upload_img = rel.startswith("uploads/")
            if is_upload_img and raw:
                # Chốt chặn an toàn: nếu lỡ đọc phải file .emf cũ trên volume, tự trích ảnh JPEG/PNG nhúng bên trong
                if len(raw) > 128 and raw[:4] == b"\x01\x00\x00\x00" and b" EMF" in raw[:64]:
                    j_start = raw.find(b"\xff\xd8\xff")
                    j_end = raw.rfind(b"\xff\xd9")
                    if j_start >= 0 and j_end > j_start + 200:
                        raw = raw[j_start : j_end + 2]
                        gz = b""
                        etag = f'W/"{hashlib.sha1(raw).hexdigest()[:14]}"'
                # Khớp đúng Content-Type theo magic bytes thực tế (tránh lỗi ảnh .png chứa dữ liệu JPEG trên mobile/Chrome)
                if raw[:3] == b"\xff\xd8\xff":
                    mime_out = "image/jpeg"
                elif raw[:8] == b"\x89PNG\r\n\x1a\n":
                    mime_out = "image/png"
                elif raw[:4] == b"GIF8":
                    mime_out = "image/gif"
                elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
                    mime_out = "image/webp"
            if is_upload_img:
                cache_hdr = "public, max-age=3600, must-revalidate"
            elif rel == "index.html" or rel.endswith(".js") or rel.endswith(".css"):
                cache_hdr = "no-store, no-cache, must-revalidate"
            else:
                cache_hdr = "public, max-age=60, must-revalidate"

            req_etag = (self.headers.get("If-None-Match") or "").strip()
            if req_etag and req_etag == etag and not self.headers.get("Range"):
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_hdr)
                self.end_headers()
                return

            # Hỗ trợ HTTP Range (206 Partial Content) cho âm thanh/video để Safari macOS & iOS tua mượt mà
            range_hdr = (self.headers.get("Range") or "").strip()
            is_media = mime_out.startswith("audio/") or mime_out.startswith("video/")
            if is_media and range_hdr.startswith("bytes="):
                total_len = len(raw)
                m_rng = re.match(r"^bytes=(\d*)-(\d*)$", range_hdr)
                if m_rng and total_len > 0:
                    start_s, end_s = m_rng.group(1), m_rng.group(2)
                    if start_s == "" and end_s != "":
                        suffix_len = int(end_s)
                        start = max(0, total_len - suffix_len)
                        end = total_len - 1
                    else:
                        start = int(start_s) if start_s else 0
                        end = int(end_s) if end_s else total_len - 1
                    end = min(end, total_len - 1)
                    if 0 <= start <= end:
                        part = raw[start : end + 1]
                        self.send_response(206)
                        self.send_header("Content-Type", mime_out)
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Range", f"bytes {start}-{end}/{total_len}")
                        self.send_header("Content-Length", str(len(part)))
                        self.send_header("ETag", etag)
                        self.send_header("Cache-Control", cache_hdr)
                        self.end_headers()
                        if self.command != "HEAD":
                            self._safe_write(part)
                        return

            use_gz = (not is_media) and self._client_accepts_gzip() and bool(gz)
            body = gz if use_gz else raw
            self.send_response(200)
            self.send_header("Content-Type", mime_out)
            if is_media:
                self.send_header("Accept-Ranges", "bytes")
            if use_gz:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_hdr)
            self.end_headers()
            if self.command != "HEAD":
                self._safe_write(body)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except Exception as e:
            traceback.print_exc()
            self.send_error(500, str(e))


class PooledHTTPServer(ThreadingHTTPServer):
    """
    Máy chủ HTTP đa luồng có giới hạn số luồng đồng thời & hàng đợi lớn (128),
    chống tràn RAM / lỗi 500 khi hàng chục học sinh truy cập cùng lúc.
    """

    request_queue_size = 128
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, RequestHandlerClass, max_workers: int = 24):
        super().__init__(server_address, RequestHandlerClass)
        self._pool = ThreadPoolExecutor(max_workers=max_workers)

    def process_request(self, request, client_address):
        self._pool.submit(self.process_request_thread, request, client_address)

    def server_close(self):
        try:
            self._pool.shutdown(wait=False)
        except Exception:
            pass
        super().server_close()


def prewarm_caches():
    """Nạp sẵn danh sách Chủ đề + nội dung các Chủ đề (đã nén Gzip) vào L1 RAM ngay khi khởi động."""
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT id, order_index, title, subtitle, status, content_json, updated_at FROM topics ORDER BY order_index ASC"
        ).fetchall()
        list_items = [
            {
                "id": r["id"],
                "order_index": r["order_index"],
                "title": r["title"],
                "subtitle": r["subtitle"],
                "status": r["status"],
                "updated_at": r["updated_at"],
                "banner_image": _extract_banner_from_json(r["content_json"]),
            }
            for r in rows
        ]
        app_cache.set_json_with_gzip("topics:list", {"topics": list_items}, ttl=600)
        for r in rows:
            try:
                content = json.loads(r["content_json"])
                content["updated_at"] = r["updated_at"]
                content["can_view_review_keys"] = True
                app_cache.set_json_with_gzip(f"topic:{r['id']}", {"topic": content}, ttl=900)
            except Exception:
                pass
    finally:
        conn.close()


def main():
    init_db()
    max_workers = int(os.environ.get("MAX_WORKERS", "24"))
    server = PooledHTTPServer(("0.0.0.0", PORT), Bio12Handler, max_workers=max_workers)

    def _bg_prewarm():
        try:
            prewarm_caches()
        except Exception as exc:
            sys.stderr.write(f"[prewarm_caches] Bỏ qua lỗi tạm thời khi nạp cache lúc khởi động: {exc}\n")
            sys.stderr.flush()

    threading.Thread(target=_bg_prewarm, name="prewarm-caches", daemon=True).start()

    port_suffix = "" if PORT == 80 else f":{PORT}"
    base_display = "" if BASE_PATH == "/" else BASE_PATH
    print(f"============================================================")
    print(f"  WEB APP GIẢNG DẠY SINH HỌC 12 (CT GDPT 2018)")
    print(f"  Địa chỉ nội bộ:   http://localhost{port_suffix}{base_display or '/'}")
    print(f"  Địa chỉ tên miền: http://{PUBLIC_HOST}{port_suffix}{base_display or '/'}")
    print(f"  Cơ sở dữ liệu:    {describe_db()}")
    print(f"  Mã đăng ký Giáo viên mặc định: {TEACHER_INVITE_CODE}")
    print(f"  Tối ưu tải cao:   ThreadPool({max_workers}) + Gzip + L1 Prewarm")
    print(f"============================================================")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nĐã dừng máy chủ.")
        server.server_close()


if __name__ == "__main__":
    main()
