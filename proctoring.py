"""
Hệ thống Quản lý Phòng Kiểm tra Trực tuyến & Chống gian lận 4 tầng (Sinh học 12):
- Quản lý phòng kiểm tra 6 trạng thái (Bản nháp, Đã lên lịch, Đang mở, Đang diễn ra, Đã đóng, Đã kết thúc),
  phân quyền theo lớp, cấu trúc đề linh hoạt, ma trận 3 mức độ chặt, tích hợp Đề Thi thử Tốt nghiệp, lịch mở/đóng & gia hạn.
- Chế độ trộn đề 5 kiểu & quản lý nhiều lượt thi độc lập, 5 cách tính điểm chính thức, cấp/thu hồi quyền làm lại có nhật ký.
- Giám sát chống gian lận 3 chế độ (Cơ bản / Tăng cường / Nghiêm ngặt) + tùy chỉnh từng quy tắc, phân biệt sự kiện kỹ thuật vs vi phạm,
  khóa đơn thiết bị, khóa nội dung Lý thuyết / Hệ thống kiến thức, cưỡng chế thu bài & nhật ký kiểm toán.
- Công bố kết quả 4 mức (Ẩn / Chỉ điểm / Điểm + Đáp án / Điểm + Đáp án + Lời giải) & báo cáo độ tin cậy.
"""
import json
import random
import secrets
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple

from database import IS_MYSQL, invalidate_token_cache, now_iso, now_vn, parse_vn_datetime

VALID_EVENT_TYPES = {
    "tab_hidden": "Chuyển sang tab khác / ẩn trình duyệt",
    "window_blur": "Chuyển sang trình duyệt / ứng dụng khác",
    "fullscreen_exit": "Thoát chế độ toàn màn hình",
    "split_screen": "Thu nhỏ / chia đôi màn hình bất thường",
    "multi_device": "Đăng nhập hoặc mở trình duyệt/thiết bị thứ 2",
    "study_blocked": "Cố truy cập Lý thuyết / Hệ thống kiến thức khi đang thi",
    "copy_attempt": "Cố sao chép / mở menu chuột phải",
    "devtools_open": "Mở công cụ nhà phát triển (F12 / DevTools)",
    "page_leave": "Rời khỏi trang thi / đóng cửa sổ",
    "abnormal_reload": "Tải lại trang (F5) trong lúc làm bài",
    "disconnect": "Mất kết nối mạng tạm thời (sự kiện kỹ thuật)",
    "reconnect": "Khôi phục kết nối mạng (sự kiện kỹ thuật)",
    "auto_submitted": "Hệ thống tự động thu bài do vượt ngưỡng vi phạm",
    "teacher_forced_submit": "Giáo viên cưỡng chế thu bài",
}

# Các sự kiện kỹ thuật KHÔNG tự động kết luận gian lận hay cộng dồn làm tự thu bài
TECHNICAL_EVENT_TYPES = {
    "disconnect",
    "reconnect",
    "abnormal_reload",
    "page_leave",
}

# Các sự kiện hành vi tính vào bộ đếm vi phạm chính
COUNTED_VIOLATION_TYPES = {
    "tab_hidden",
    "window_blur",
    "fullscreen_exit",
    "split_screen",
    "multi_device",
    "devtools_open",
}

INTEGRITY_META = {
    "valid": {"label": "Hợp lệ", "level": "ok"},
    "warning": {"label": "Cần lưu ý", "level": "warn"},
    "flagged": {"label": "Nghi vấn gian lận", "level": "danger"},
    "auto_submitted": {"label": "Tự động thu bài (vi phạm)", "level": "danger"},
    "teacher_forced": {"label": "GV cưỡng chế thu bài", "level": "warn"},
}

ROOM_STATUS_META = {
    "draft": {"label": "Bản nháp", "color": "slate"},
    "scheduled": {"label": "Đã lên lịch", "color": "blue"},
    "open": {"label": "Đang mở", "color": "green"},
    "in_progress": {"label": "Đang diễn ra", "color": "teal"},
    "closed": {"label": "Đã đóng", "color": "amber"},
    "ended": {"label": "Đã kết thúc", "color": "red"},
}

PUBLISH_MODES = ("hidden", "score_only", "score_and_answers", "full")
SHUFFLE_MODES = ("none", "questions_only", "options_only", "both", "unique_per_student")
RETAKE_POLICIES = ("single", "any_up_to_max", "below_pass_score", "scheduled", "teacher_granted_only")
SCORING_POLICIES = ("highest", "latest", "first", "average", "manual")
PROCTOR_LEVELS = ("basic", "enhanced", "strict")

PROCTOR_PRESETS: Dict[str, Dict[str, Any]] = {
    "basic": {
        "require_fullscreen": False,
        "max_violations": 5,
        "max_away_seconds": 60,
        "auto_submit_on_limit": False,
        "lock_single_device": False,
        "lock_study_content": True,
        "enable_watermark": True,
        "rules": {
            "track_tab_switch": True,
            "track_window_blur": False,
            "track_page_leave": True,
            "track_abnormal_reload": True,
            "track_disconnect": True,
            "track_fullscreen": False,
            "track_split_screen": False,
            "track_copy": False,
            "track_devtools": False,
            "limit_action": "warn_only",
            "multi_device_policy": "flag_only",
        },
    },
    "enhanced": {
        "require_fullscreen": True,
        "max_violations": 3,
        "max_away_seconds": 15,
        "auto_submit_on_limit": True,
        "lock_single_device": True,
        "lock_study_content": True,
        "enable_watermark": True,
        "rules": {
            "track_tab_switch": True,
            "track_window_blur": True,
            "track_page_leave": True,
            "track_abnormal_reload": True,
            "track_disconnect": True,
            "track_fullscreen": True,
            "track_split_screen": True,
            "track_copy": True,
            "track_devtools": True,
            "limit_action": "auto_submit",
            "multi_device_policy": "kick_old",
        },
    },
    "strict": {
        "require_fullscreen": True,
        "max_violations": 2,
        "max_away_seconds": 10,
        "auto_submit_on_limit": True,
        "lock_single_device": True,
        "lock_study_content": True,
        "enable_watermark": True,
        "rules": {
            "track_tab_switch": True,
            "track_window_blur": True,
            "track_page_leave": True,
            "track_abnormal_reload": True,
            "track_disconnect": True,
            "track_fullscreen": True,
            "track_split_screen": True,
            "track_copy": True,
            "track_devtools": True,
            "limit_action": "auto_submit",
            "multi_device_policy": "kick_old",
        },
    },
}


def generate_access_pin() -> str:
    """Sinh mã PIN phòng kiểm tra 6 chữ số ngẫu nhiên."""
    return f"{random.SystemRandom().randint(100000, 999999)}"


def generate_room_uid() -> str:
    """Sinh mã định danh phòng kiểm tra duy nhất."""
    return f"PT-{secrets.token_hex(3).upper()}"


def _safe_json_loads(raw: Any, fallback: Any):
    if isinstance(raw, (dict, list)):
        return raw
    if not raw:
        return fallback
    try:
        parsed = json.loads(raw)
        if type(parsed) is type(fallback):
            return parsed
        return fallback
    except Exception:
        return fallback


def normalize_proctor_rules(level: str, raw_rules: Any = None) -> Dict[str, Any]:
    lv = str(level or "enhanced").strip().lower()
    if lv not in PROCTOR_PRESETS:
        lv = "enhanced"
    base = dict(PROCTOR_PRESETS[lv]["rules"])
    incoming = _safe_json_loads(raw_rules, {})
    if isinstance(incoming, dict):
        for k in (
            "track_tab_switch",
            "track_window_blur",
            "track_page_leave",
            "track_abnormal_reload",
            "track_disconnect",
            "track_fullscreen",
            "track_split_screen",
            "track_copy",
            "track_devtools",
        ):
            if k in incoming:
                base[k] = bool(incoming[k])
        if incoming.get("limit_action") in ("warn_only", "flag", "auto_submit"):
            base["limit_action"] = str(incoming["limit_action"])
        if incoming.get("multi_device_policy") in ("kick_old", "block_new", "flag_only"):
            base["multi_device_policy"] = str(incoming["multi_device_policy"])
    return base


def resolve_publish_mode(d: Dict[str, Any]) -> str:
    pm = str(d.get("publish_mode") or "").strip().lower()
    if pm in PUBLISH_MODES:
        return pm
    # Suy diễn tương thích ngược từ dữ liệu phòng cũ
    released = bool(d.get("answers_released", 0))
    hide_ans = bool(d.get("hide_answers_until_released", 1))
    show_sc = bool(d.get("show_score_immediately", 1))
    if released or not hide_ans:
        return "full"
    if show_sc:
        return "score_only"
    return "hidden"


def sync_legacy_publish_flags(publish_mode: str) -> Tuple[int, int, int]:
    """Trả về (hide_answers_until_released, show_score_immediately, answers_released)."""
    pm = publish_mode if publish_mode in PUBLISH_MODES else "score_only"
    if pm == "hidden":
        return 1, 0, 0
    if pm == "score_only":
        return 1, 1, 0
    if pm == "score_and_answers":
        return 0, 1, 1
    return 0, 1, 1


def _safe_add_columns_mysql(cur, table_name: str, columns: List[Tuple[str, str]]) -> bool:
    cur.execute(f"SHOW COLUMNS FROM {table_name}")
    existing = {str(r[0]).lower() for r in cur.fetchall()}
    changed = False
    for cname, cdef in columns:
        if cname.lower() not in existing:
            cur.execute(f"ALTER TABLE {table_name} ADD COLUMN {cname} {cdef}")
            changed = True
    return changed


def _safe_add_columns_sqlite(cur, table_name: str, columns: List[Tuple[str, str]]) -> bool:
    rows = cur.execute(f"PRAGMA table_info({table_name})").fetchall()
    existing = {str(r["name"] if hasattr(r, "keys") else r[1]).lower() for r in rows}
    changed = False
    for cname, cdef in columns:
        if cname.lower() not in existing:
            cur.execute(f"ALTER TABLE {table_name} ADD COLUMN {cname} {cdef}")
            changed = True
    return changed


def ensure_proctor_schema(conn, existing_tables=None):
    """
    Tạo an toàn các bảng & cột quản lý phòng thi + chống gian lận + lượt thi + nhật ký
    cho cả SQLite và MySQL mà KHÔNG làm mất hay thay đổi dữ liệu hiện có.
    """
    cur = conn.cursor()
    if IS_MYSQL:
        if existing_tables is None:
            cur.execute("SHOW TABLES")
            existing_set = {str(r[0]).lower() for r in cur.fetchall()}
        else:
            existing_set = {str(t).lower() for t in existing_tables}
        changed = False
        if "graded_review_exams" not in existing_set:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS graded_review_exams (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    exam_uid VARCHAR(64) UNIQUE NOT NULL,
                    title VARCHAR(255) NOT NULL,
                    topic_id VARCHAR(120) NOT NULL,
                    lesson_id VARCHAR(120) NOT NULL DEFAULT '',
                    lesson_label VARCHAR(255) NOT NULL DEFAULT 'Toàn chủ đề',
                    quiz_type VARCHAR(32) NOT NULL DEFAULT 'mcq',
                    mcq_count INT NOT NULL DEFAULT 20,
                    duration_minutes INT NOT NULL DEFAULT 15,
                    access_pin VARCHAR(16) NOT NULL DEFAULT '',
                    opens_at VARCHAR(40) NOT NULL DEFAULT '',
                    closes_at VARCHAR(40) NOT NULL DEFAULT '',
                    require_fullscreen TINYINT(1) NOT NULL DEFAULT 1,
                    max_violations INT NOT NULL DEFAULT 3,
                    max_away_seconds INT NOT NULL DEFAULT 15,
                    auto_submit_on_limit TINYINT(1) NOT NULL DEFAULT 1,
                    lock_single_device TINYINT(1) NOT NULL DEFAULT 1,
                    lock_study_content TINYINT(1) NOT NULL DEFAULT 1,
                    hide_answers_until_released TINYINT(1) NOT NULL DEFAULT 1,
                    show_score_immediately TINYINT(1) NOT NULL DEFAULT 1,
                    enable_watermark TINYINT(1) NOT NULL DEFAULT 1,
                    answers_released TINYINT(1) NOT NULL DEFAULT 0,
                    is_active TINYINT(1) NOT NULL DEFAULT 1,
                    created_by INT NULL,
                    created_by_name VARCHAR(255) NOT NULL DEFAULT '',
                    created_at VARCHAR(40) NOT NULL,
                    updated_at VARCHAR(40) NOT NULL,
                    INDEX idx_graded_exams_topic (topic_id, is_active),
                    CONSTRAINT fk_graded_exams_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            changed = True
        if "exam_proctor_events" not in existing_set:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS exam_proctor_events (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    session_uid VARCHAR(80) NOT NULL,
                    user_id INT NOT NULL,
                    exam_id INT NULL,
                    event_type VARCHAR(48) NOT NULL,
                    away_seconds INT NOT NULL DEFAULT 0,
                    detail VARCHAR(500) NOT NULL DEFAULT '',
                    client_ts VARCHAR(40) NOT NULL DEFAULT '',
                    created_at VARCHAR(40) NOT NULL,
                    INDEX idx_proctor_session (session_uid, created_at),
                    INDEX idx_proctor_user (user_id, created_at),
                    CONSTRAINT fk_proctor_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            changed = True
        if "graded_exam_retake_grants" not in existing_set:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS graded_exam_retake_grants (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    exam_id INT NOT NULL,
                    user_id INT NOT NULL,
                    extra_attempts INT NOT NULL DEFAULT 1,
                    reason VARCHAR(500) NOT NULL DEFAULT '',
                    status VARCHAR(24) NOT NULL DEFAULT 'active',
                    granted_by INT NULL,
                    granted_by_name VARCHAR(255) NOT NULL DEFAULT '',
                    granted_at VARCHAR(40) NOT NULL,
                    revoked_by INT NULL,
                    revoked_by_name VARCHAR(255) NOT NULL DEFAULT '',
                    revoked_at VARCHAR(40) NOT NULL DEFAULT '',
                    used_session_uid VARCHAR(80) NOT NULL DEFAULT '',
                    INDEX idx_retake_exam_user (exam_id, user_id, status),
                    CONSTRAINT fk_retake_exam FOREIGN KEY (exam_id) REFERENCES graded_review_exams(id) ON DELETE CASCADE,
                    CONSTRAINT fk_retake_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            changed = True
        if "graded_exam_official_picks" not in existing_set:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS graded_exam_official_picks (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    exam_id INT NOT NULL,
                    user_id INT NOT NULL,
                    session_uid VARCHAR(80) NOT NULL,
                    picked_by INT NULL,
                    picked_by_name VARCHAR(255) NOT NULL DEFAULT '',
                    picked_at VARCHAR(40) NOT NULL,
                    note VARCHAR(500) NOT NULL DEFAULT '',
                    UNIQUE KEY uq_official_pick (exam_id, user_id),
                    CONSTRAINT fk_official_exam FOREIGN KEY (exam_id) REFERENCES graded_review_exams(id) ON DELETE CASCADE,
                    CONSTRAINT fk_official_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            changed = True
        if "graded_exam_audit_logs" not in existing_set:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS graded_exam_audit_logs (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    exam_id INT NULL,
                    session_uid VARCHAR(80) NOT NULL DEFAULT '',
                    target_user_id INT NULL,
                    actor_id INT NULL,
                    actor_name VARCHAR(255) NOT NULL DEFAULT '',
                    actor_role VARCHAR(32) NOT NULL DEFAULT '',
                    action VARCHAR(64) NOT NULL,
                    detail_json LONGTEXT NOT NULL,
                    created_at VARCHAR(40) NOT NULL,
                    INDEX idx_audit_exam (exam_id, created_at),
                    INDEX idx_audit_session (session_uid, created_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
                """
            )
            changed = True

        exam_alters_mysql = [
            ("description", "VARCHAR(1000) NOT NULL DEFAULT ''"),
            ("subject", "VARCHAR(120) NOT NULL DEFAULT 'Sinh học 12'"),
            ("grade_level", "VARCHAR(32) NOT NULL DEFAULT '12'"),
            ("school_year", "VARCHAR(32) NOT NULL DEFAULT ''"),
            ("room_status", "VARCHAR(32) NOT NULL DEFAULT 'open'"),
            ("restrict_by_class", "TINYINT(1) NOT NULL DEFAULT 0"),
            ("allowed_classes_json", "LONGTEXT"),
            ("source_type", "VARCHAR(32) NOT NULL DEFAULT 'topic_bank'"),
            ("mock_exam_id", "INT NULL"),
            ("selected_topics_json", "LONGTEXT"),
            ("selected_lessons_json", "LONGTEXT"),
            ("structure_json", "LONGTEXT"),
            ("matrix_json", "LONGTEXT"),
            ("shuffle_mode", "VARCHAR(32) NOT NULL DEFAULT 'options_only'"),
            ("max_attempts", "INT NOT NULL DEFAULT 1"),
            ("retake_policy", "VARCHAR(32) NOT NULL DEFAULT 'single'"),
            ("pass_score", "DOUBLE NOT NULL DEFAULT 5.0"),
            ("retake_opens_at", "VARCHAR(40) NOT NULL DEFAULT ''"),
            ("retake_closes_at", "VARCHAR(40) NOT NULL DEFAULT ''"),
            ("scoring_policy", "VARCHAR(32) NOT NULL DEFAULT 'highest'"),
            ("proctor_level", "VARCHAR(24) NOT NULL DEFAULT 'enhanced'"),
            ("proctor_rules_json", "LONGTEXT"),
            ("publish_mode", "VARCHAR(32) NOT NULL DEFAULT ''"),
            ("extra_minutes", "INT NOT NULL DEFAULT 0"),
        ]
        if _safe_add_columns_mysql(cur, "graded_review_exams", exam_alters_mysql):
            changed = True

        sess_alters_mysql = [
            ("exam_mode", "VARCHAR(24) NOT NULL DEFAULT 'practice'"),
            ("graded_exam_id", "INT NULL"),
            ("device_lock_token", "VARCHAR(191) NOT NULL DEFAULT ''"),
            ("violation_count", "INT NOT NULL DEFAULT 0"),
            ("total_away_seconds", "INT NOT NULL DEFAULT 0"),
            ("integrity_status", "VARCHAR(24) NOT NULL DEFAULT 'valid'"),
            ("forced_submit_reason", "VARCHAR(255) NOT NULL DEFAULT ''"),
            ("attempt_number", "INT NOT NULL DEFAULT 1"),
            ("exam_code", "VARCHAR(32) NOT NULL DEFAULT ''"),
            ("source_type", "VARCHAR(32) NOT NULL DEFAULT 'topic_bank'"),
            ("mock_exam_id", "INT NULL"),
            ("submit_type", "VARCHAR(32) NOT NULL DEFAULT ''"),
            ("forced_by", "INT NULL"),
            ("forced_by_name", "VARCHAR(255) NOT NULL DEFAULT ''"),
            ("last_heartbeat_at", "VARCHAR(40) NOT NULL DEFAULT ''"),
            ("extra_seconds", "INT NOT NULL DEFAULT 0"),
            ("answer_revision", "INT NOT NULL DEFAULT 0"),
            ("answer_history_json", "LONGTEXT"),
            ("manual_score_override", "DOUBLE NULL"),
        ]
        if _safe_add_columns_mysql(cur, "student_review_sessions", sess_alters_mysql):
            changed = True

        if changed:
            conn.commit()
    else:
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS graded_review_exams (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                exam_uid TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                topic_id TEXT NOT NULL,
                lesson_id TEXT NOT NULL DEFAULT '',
                lesson_label TEXT NOT NULL DEFAULT 'Toàn chủ đề',
                quiz_type TEXT NOT NULL DEFAULT 'mcq',
                mcq_count INTEGER NOT NULL DEFAULT 20,
                duration_minutes INTEGER NOT NULL DEFAULT 15,
                access_pin TEXT NOT NULL DEFAULT '',
                opens_at TEXT NOT NULL DEFAULT '',
                closes_at TEXT NOT NULL DEFAULT '',
                require_fullscreen INTEGER NOT NULL DEFAULT 1,
                max_violations INTEGER NOT NULL DEFAULT 3,
                max_away_seconds INTEGER NOT NULL DEFAULT 15,
                auto_submit_on_limit INTEGER NOT NULL DEFAULT 1,
                lock_single_device INTEGER NOT NULL DEFAULT 1,
                lock_study_content INTEGER NOT NULL DEFAULT 1,
                hide_answers_until_released INTEGER NOT NULL DEFAULT 1,
                show_score_immediately INTEGER NOT NULL DEFAULT 1,
                enable_watermark INTEGER NOT NULL DEFAULT 1,
                answers_released INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_by INTEGER,
                created_by_name TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
            );
            CREATE INDEX IF NOT EXISTS idx_graded_exams_topic ON graded_review_exams(topic_id, is_active);

            CREATE TABLE IF NOT EXISTS exam_proctor_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_uid TEXT NOT NULL,
                user_id INTEGER NOT NULL,
                exam_id INTEGER,
                event_type TEXT NOT NULL,
                away_seconds INTEGER NOT NULL DEFAULT 0,
                detail TEXT NOT NULL DEFAULT '',
                client_ts TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_proctor_session ON exam_proctor_events(session_uid, created_at);
            CREATE INDEX IF NOT EXISTS idx_proctor_user ON exam_proctor_events(user_id, created_at);

            CREATE TABLE IF NOT EXISTS graded_exam_retake_grants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                exam_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                extra_attempts INTEGER NOT NULL DEFAULT 1,
                reason TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'active',
                granted_by INTEGER,
                granted_by_name TEXT NOT NULL DEFAULT '',
                granted_at TEXT NOT NULL,
                revoked_by INTEGER,
                revoked_by_name TEXT NOT NULL DEFAULT '',
                revoked_at TEXT NOT NULL DEFAULT '',
                used_session_uid TEXT NOT NULL DEFAULT '',
                FOREIGN KEY(exam_id) REFERENCES graded_review_exams(id) ON DELETE CASCADE,
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_retake_exam_user ON graded_exam_retake_grants(exam_id, user_id, status);

            CREATE TABLE IF NOT EXISTS graded_exam_official_picks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                exam_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                session_uid TEXT NOT NULL,
                picked_by INTEGER,
                picked_by_name TEXT NOT NULL DEFAULT '',
                picked_at TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                UNIQUE(exam_id, user_id),
                FOREIGN KEY(exam_id) REFERENCES graded_review_exams(id) ON DELETE CASCADE,
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS graded_exam_audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                exam_id INTEGER,
                session_uid TEXT NOT NULL DEFAULT '',
                target_user_id INTEGER,
                actor_id INTEGER,
                actor_name TEXT NOT NULL DEFAULT '',
                actor_role TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL,
                detail_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_exam ON graded_exam_audit_logs(exam_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_audit_session ON graded_exam_audit_logs(session_uid, created_at);
            """
        )

        exam_alters_sqlite = [
            ("description", "TEXT NOT NULL DEFAULT ''"),
            ("subject", "TEXT NOT NULL DEFAULT 'Sinh học 12'"),
            ("grade_level", "TEXT NOT NULL DEFAULT '12'"),
            ("school_year", "TEXT NOT NULL DEFAULT ''"),
            ("room_status", "TEXT NOT NULL DEFAULT 'open'"),
            ("restrict_by_class", "INTEGER NOT NULL DEFAULT 0"),
            ("allowed_classes_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("source_type", "TEXT NOT NULL DEFAULT 'topic_bank'"),
            ("mock_exam_id", "INTEGER"),
            ("selected_topics_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("selected_lessons_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("structure_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("matrix_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("shuffle_mode", "TEXT NOT NULL DEFAULT 'options_only'"),
            ("max_attempts", "INTEGER NOT NULL DEFAULT 1"),
            ("retake_policy", "TEXT NOT NULL DEFAULT 'single'"),
            ("pass_score", "REAL NOT NULL DEFAULT 5.0"),
            ("retake_opens_at", "TEXT NOT NULL DEFAULT ''"),
            ("retake_closes_at", "TEXT NOT NULL DEFAULT ''"),
            ("scoring_policy", "TEXT NOT NULL DEFAULT 'highest'"),
            ("proctor_level", "TEXT NOT NULL DEFAULT 'enhanced'"),
            ("proctor_rules_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("publish_mode", "TEXT NOT NULL DEFAULT ''"),
            ("extra_minutes", "INTEGER NOT NULL DEFAULT 0"),
        ]
        _safe_add_columns_sqlite(cur, "graded_review_exams", exam_alters_sqlite)

        sess_alters_sqlite = [
            ("exam_mode", "TEXT NOT NULL DEFAULT 'practice'"),
            ("graded_exam_id", "INTEGER"),
            ("device_lock_token", "TEXT NOT NULL DEFAULT ''"),
            ("violation_count", "INTEGER NOT NULL DEFAULT 0"),
            ("total_away_seconds", "INTEGER NOT NULL DEFAULT 0"),
            ("integrity_status", "TEXT NOT NULL DEFAULT 'valid'"),
            ("forced_submit_reason", "TEXT NOT NULL DEFAULT ''"),
            ("attempt_number", "INTEGER NOT NULL DEFAULT 1"),
            ("exam_code", "TEXT NOT NULL DEFAULT ''"),
            ("source_type", "TEXT NOT NULL DEFAULT 'topic_bank'"),
            ("mock_exam_id", "INTEGER"),
            ("submit_type", "TEXT NOT NULL DEFAULT ''"),
            ("forced_by", "INTEGER"),
            ("forced_by_name", "TEXT NOT NULL DEFAULT ''"),
            ("last_heartbeat_at", "TEXT NOT NULL DEFAULT ''"),
            ("extra_seconds", "INTEGER NOT NULL DEFAULT 0"),
            ("answer_revision", "INTEGER NOT NULL DEFAULT 0"),
            ("answer_history_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("manual_score_override", "REAL"),
        ]
        _safe_add_columns_sqlite(cur, "student_review_sessions", sess_alters_sqlite)
        conn.commit()


def log_exam_audit(
    conn,
    action: str,
    actor: Optional[Dict] = None,
    exam_id: Optional[int] = None,
    session_uid: str = "",
    target_user_id: Optional[int] = None,
    detail: Optional[Dict] = None,
    commit: bool = False,
):
    """Ghi nhật ký kiểm toán cho mọi thao tác quan trọng trên phòng kiểm tra và bài làm."""
    try:
        conn.execute(
            """
            INSERT INTO graded_exam_audit_logs
            (exam_id, session_uid, target_user_id, actor_id, actor_name, actor_role, action, detail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(exam_id) if exam_id else None,
                str(session_uid or "")[:80],
                int(target_user_id) if target_user_id else None,
                int(actor["id"]) if (actor and actor.get("id")) else None,
                str((actor or {}).get("full_name") or (actor or {}).get("username") or "Hệ thống")[:250],
                str((actor or {}).get("role") or "system")[:32],
                str(action or "")[:64],
                json.dumps(detail or {}, ensure_ascii=False),
                now_iso(),
            ),
        )
        if commit:
            conn.commit()
    except Exception:
        pass


def compute_integrity_status(
    violation_count: int,
    total_away_seconds: int,
    max_violations: int = 3,
    max_away_seconds: int = 15,
    forced_reason: str = "",
    submit_type: str = "",
) -> str:
    """Phân loại độ tin cậy bài làm dựa trên số lần vi phạm hành vi và tổng thời gian rời màn hình."""
    if str(submit_type or "").strip() == "teacher_forced":
        return "teacher_forced"
    if str(forced_reason or "").strip() or str(submit_type or "").strip() == "auto_violation":
        return "auto_submitted"
    mv = max(1, int(max_violations or 3))
    ma = max(3, int(max_away_seconds or 15))
    vc = max(0, int(violation_count or 0))
    aw = max(0, int(total_away_seconds or 0))
    if vc >= mv or aw >= ma:
        return "flagged"
    if vc > 0 or aw >= 3:
        return "warning"
    return "valid"


def compute_room_effective_status(d: Dict[str, Any], in_progress_count: int = 0) -> Tuple[str, str]:
    """
    Tính trạng thái thực tế trong 6 trạng thái chuẩn:
    - draft (Bản nháp)
    - scheduled (Đã lên lịch)
    - open (Đang mở)
    - in_progress (Đang diễn ra)
    - closed (Đã đóng)
    - ended (Đã kết thúc)
    Đồng thời trả về `window_state` tương thích ngược ('open' | 'upcoming' | 'expired' | 'closed').
    """
    raw_status = str(d.get("room_status") or "").strip().lower()
    is_active = bool(d.get("is_active", 1))
    now_dt = now_vn()
    opens_dt = parse_vn_datetime(d.get("opens_at")) if d.get("opens_at") else None
    closes_dt = parse_vn_datetime(d.get("closes_at")) if d.get("closes_at") else None

    if raw_status == "ended":
        return "ended", "closed"
    if raw_status == "draft":
        return "draft", "closed"
    if raw_status == "closed" or not is_active:
        return "closed", "closed"
    if opens_dt and now_dt < opens_dt:
        return "scheduled", "upcoming"
    if closes_dt and now_dt > closes_dt:
        return "closed", "expired"
    if int(in_progress_count or 0) > 0:
        return "in_progress", "open"
    return "open", "open"


def build_default_structure(quiz_type: str, mcq_count: int = 20) -> Dict[str, Any]:
    qt = str(quiz_type or "mcq").strip().lower()
    if qt == "mcq":
        c = max(1, int(mcq_count or 20))
        return {
            "mode": "mcq_preset",
            "mcq": {"count": c, "points": 10.0},
            "true_false": {"count": 0, "points": 0.0},
            "short_answer": {"count": 0, "points": 0.0},
            "total_questions": c,
            "total_points": 10.0,
        }
    if qt == "true_false":
        return {
            "mode": "tf_preset",
            "mcq": {"count": 0, "points": 0.0},
            "true_false": {"count": 4, "points": 10.0},
            "short_answer": {"count": 0, "points": 0.0},
            "total_questions": 4,
            "total_points": 10.0,
        }
    if qt == "short_answer":
        return {
            "mode": "sa_preset",
            "mcq": {"count": 0, "points": 0.0},
            "true_false": {"count": 0, "points": 0.0},
            "short_answer": {"count": 10, "points": 10.0},
            "total_questions": 10,
            "total_points": 10.0,
        }
    return {
        "mode": "combined_preset",
        "mcq": {"count": 18, "points": 4.5},
        "true_false": {"count": 4, "points": 4.0},
        "short_answer": {"count": 6, "points": 1.5},
        "total_questions": 28,
        "total_points": 10.0,
    }


def parse_and_validate_structure_and_matrix(
    conn,
    source_type: str,
    quiz_type: str,
    mcq_count: int,
    raw_structure: Any,
    raw_matrix: Any,
    topic_ids: List[str],
    lesson_ids: List[str],
    mock_exam_row: Optional[Dict] = None,
) -> Tuple[Optional[Dict], Optional[Dict], str]:
    """
    Kiểm tra tính hợp lệ của Cấu trúc đề (số câu từng phần, điểm từng phần, tổng điểm)
    và Ma trận 3 mức độ chặt (báo cụ thể từng ô còn thiếu, KHÔNG tự lấy mức khác thay thế).
    """
    if source_type == "mock_exam":
        if not mock_exam_row:
            return None, None, "Vui lòng chọn một đề thi hợp lệ từ mục Thi thử Tốt nghiệp."
        try:
            mc = json.loads(mock_exam_row["content_json"] or "{}")
        except Exception:
            mc = {}
        c_mcq = len(mc.get("mcq") or [])
        c_tf = len(mc.get("true_false") or [])
        c_sa = len(mc.get("short_answer") or [])
        p_mcq = round(c_mcq * 0.25, 2)
        p_tf = round(c_tf * 1.0, 2)
        p_sa = round(c_sa * 0.25, 2)
        tot_q = c_mcq + c_tf + c_sa
        tot_p = round(p_mcq + p_tf + p_sa, 2)
        if tot_q <= 0:
            return None, None, "Đề thi thử đã chọn không có câu hỏi nào."
        struct = {
            "mode": "mock_exam",
            "mcq": {"count": c_mcq, "points": p_mcq},
            "true_false": {"count": c_tf, "points": p_tf},
            "short_answer": {"count": c_sa, "points": p_sa},
            "total_questions": tot_q,
            "total_points": tot_p,
        }
        return struct, {"enabled": False, "strict": False}, ""

    inc_s = _safe_json_loads(raw_structure, {})
    inc_m = _safe_json_loads(raw_matrix, {})
    use_custom_struct = isinstance(inc_s, dict) and any(k in inc_s for k in ("mcq", "true_false", "short_answer"))

    if use_custom_struct:
        struct = {"mode": str(inc_s.get("mode") or "custom")}
        tot_q = 0
        tot_pts = 0.0
        for part in ("mcq", "true_false", "short_answer"):
            pobj = inc_s.get(part) if isinstance(inc_s.get(part), dict) else {}
            cnt = max(0, int(pobj.get("count") or 0))
            pts = round(max(0.0, float(pobj.get("points") or 0.0)), 4)
            if cnt == 0:
                pts = 0.0
            elif pts <= 0:
                return None, None, f"Phần '{part}' có {cnt} câu nhưng điểm phần đang bằng 0. Vui lòng thiết lập điểm hợp lệ."
            struct[part] = {"count": cnt, "points": round(pts, 3)}
            tot_q += cnt
            tot_pts += pts
        tot_pts = round(tot_pts, 2)
        if tot_q <= 0:
            return None, None, "Cấu trúc đề phải có ít nhất 1 câu hỏi (tổng số câu > 0)."
        target_total = inc_s.get("target_total_points")
        if target_total is not None and str(target_total) != "":
            tgt = round(float(target_total), 2)
            if abs(tot_pts - tgt) > 0.05:
                return None, None, f"Tổng điểm các phần ({tot_pts}đ) chưa khớp với tổng điểm quy định ({tgt}đ)."
        if tot_pts <= 0 or tot_pts > 100:
            return None, None, f"Tổng điểm đề thi ({tot_pts}đ) không hợp lệ (cần > 0 và ≤ 100)."
        struct["total_questions"] = tot_q
        struct["total_points"] = tot_pts
    else:
        struct = build_default_structure(quiz_type, mcq_count)

    # Kiểm tra Ma trận 3 mức độ (nếu bật hoặc source_type == 'matrix')
    matrix_enabled = bool((isinstance(inc_m, dict) and inc_m.get("enabled")) or source_type == "matrix")
    if not matrix_enabled:
        return struct, {"enabled": False, "strict": False}, ""

    clean_matrix: Dict[str, Any] = {"enabled": True, "strict": True}
    part_names_vi = {
        "mcq": "Trắc nghiệm 4 đáp án",
        "true_false": "Trắc nghiệm Đúng/Sai",
        "short_answer": "Trả lời ngắn",
    }
    level_names_vi = {
        "nhan_biet": "Nhận biết",
        "thong_hieu": "Thông hiểu",
        "van_dung": "Vận dụng",
    }

    for part in ("mcq", "true_false", "short_answer"):
        p_in = inc_m.get(part) if (isinstance(inc_m, dict) and isinstance(inc_m.get(part), dict)) else {}
        nb = max(0, int(p_in.get("nhan_biet") or 0))
        th = max(0, int(p_in.get("thong_hieu") or 0))
        vd = max(0, int(p_in.get("van_dung") or 0))
        clean_matrix[part] = {"nhan_biet": nb, "thong_hieu": th, "van_dung": vd}
        sum_lv = nb + th + vd
        expected_cnt = int(struct[part]["count"])
        if sum_lv != expected_cnt:
            return (
                None,
                None,
                f"Ma trận phần {part_names_vi[part]} có tổng {sum_lv} câu (NB:{nb} + TH:{th} + VD:{vd}), chưa khớp với cấu trúc đề ({expected_cnt} câu).",
            )

    # Kiểm tra kho câu hỏi thực tế theo đúng mức độ (TUYỆT ĐỐI không tự lấy mức khác thay thế!)
    from exam_analytics import compute_bank_pool_counts

    pool_info = compute_bank_pool_counts(conn, topic_ids=topic_ids, lesson_ids=lesson_ids)
    avail = pool_info["counts"]
    shortfalls = []
    for part in ("mcq", "true_false", "short_answer"):
        for lv in ("nhan_biet", "thong_hieu", "van_dung"):
            want = clean_matrix[part][lv]
            have = int(avail[part][lv])
            if want > have:
                shortfalls.append(
                    f"{part_names_vi[part]} - {level_names_vi[lv]}: cần {want}, hiện có {have} (thiếu {want - have})"
                )
    if shortfalls:
        return (
            None,
            None,
            "Ngân hàng câu hỏi không đủ theo ma trận đã thiết lập (hệ thống không tự lấy mức độ khác thay thế): "
            + "; ".join(shortfalls)
            + ".",
        )

    return struct, clean_matrix, ""


def _row_to_exam_dict(
    row: Dict,
    include_pin: bool = False,
    stats: Optional[Dict] = None,
    mock_exam_title: str = "",
) -> Dict:
    d = dict(row)
    pin = str(d.get("access_pin") or "").strip()
    in_prog_cnt = int((stats or {}).get("in_progress") or 0)
    eff_status, window_state = compute_room_effective_status(d, in_progress_count=in_prog_cnt)
    eff_meta = ROOM_STATUS_META.get(eff_status, ROOM_STATUS_META["open"])

    allowed_classes = _safe_json_loads(d.get("allowed_classes_json"), [])
    selected_topics = _safe_json_loads(d.get("selected_topics_json"), [])
    selected_lessons = _safe_json_loads(d.get("selected_lessons_json"), [])
    structure = _safe_json_loads(d.get("structure_json"), {})
    if not structure:
        structure = build_default_structure(d.get("quiz_type") or "mcq", int(d.get("mcq_count") or 20))
    matrix = _safe_json_loads(d.get("matrix_json"), {"enabled": False, "strict": False})
    proctor_level = str(d.get("proctor_level") or "enhanced").strip().lower()
    if proctor_level not in PROCTOR_LEVELS:
        proctor_level = "enhanced"
    proctor_rules = normalize_proctor_rules(proctor_level, d.get("proctor_rules_json"))
    pub_mode = resolve_publish_mode(d)

    out = {
        "id": int(d["id"]),
        "exam_uid": d["exam_uid"],
        "title": d["title"],
        "description": d.get("description") or "",
        "subject": d.get("subject") or "Sinh học 12",
        "grade_level": d.get("grade_level") or "12",
        "school_year": d.get("school_year") or "",
        "topic_id": d["topic_id"],
        "lesson_id": d.get("lesson_id") or "",
        "lesson_label": d.get("lesson_label") or "Toàn chủ đề",
        "quiz_type": d.get("quiz_type") or "mcq",
        "mcq_count": int(d.get("mcq_count") or 20),
        "duration_minutes": int(d.get("duration_minutes") or 15),
        "extra_minutes": int(d.get("extra_minutes") or 0),
        "has_pin": bool(pin),
        "opens_at": d.get("opens_at") or "",
        "closes_at": d.get("closes_at") or "",
        "room_status": str(d.get("room_status") or ("open" if bool(d.get("is_active", 1)) else "closed")),
        "effective_status": eff_status,
        "effective_status_label": eff_meta["label"],
        "effective_status_color": eff_meta["color"],
        "window_state": window_state,
        "restrict_by_class": bool(d.get("restrict_by_class", 0)),
        "allowed_classes": allowed_classes if isinstance(allowed_classes, list) else [],
        "source_type": str(d.get("source_type") or "topic_bank"),
        "mock_exam_id": int(d["mock_exam_id"]) if d.get("mock_exam_id") else None,
        "mock_exam_title": mock_exam_title,
        "selected_topics": selected_topics if isinstance(selected_topics, list) else [],
        "selected_lessons": selected_lessons if isinstance(selected_lessons, list) else [],
        "structure": structure,
        "matrix": matrix,
        "shuffle_mode": str(d.get("shuffle_mode") or "options_only"),
        "max_attempts": max(1, int(d.get("max_attempts") or 1)),
        "retake_policy": str(d.get("retake_policy") or "single"),
        "pass_score": float(d.get("pass_score") if d.get("pass_score") is not None else 5.0),
        "retake_opens_at": d.get("retake_opens_at") or "",
        "retake_closes_at": d.get("retake_closes_at") or "",
        "scoring_policy": str(d.get("scoring_policy") or "highest"),
        "proctor_level": proctor_level,
        "proctor_rules": proctor_rules,
        "publish_mode": pub_mode,
        "require_fullscreen": bool(d.get("require_fullscreen", 1)),
        "max_violations": int(d.get("max_violations") or 3),
        "max_away_seconds": int(d.get("max_away_seconds") or 15),
        "auto_submit_on_limit": bool(d.get("auto_submit_on_limit", 1)),
        "lock_single_device": bool(d.get("lock_single_device", 1)),
        "lock_study_content": bool(d.get("lock_study_content", 1)),
        "hide_answers_until_released": bool(d.get("hide_answers_until_released", 1)),
        "show_score_immediately": bool(d.get("show_score_immediately", 1)),
        "enable_watermark": bool(d.get("enable_watermark", 1)),
        "answers_released": bool(d.get("answers_released", 0)),
        "is_active": bool(d.get("is_active", 1)),
        "created_by_name": d.get("created_by_name") or "",
        "created_at": d.get("created_at") or "",
        "updated_at": d.get("updated_at") or "",
    }
    if include_pin:
        out["access_pin"] = pin
    if stats is not None:
        out["stats"] = stats
    return out


def get_graded_exam_by_id(conn, exam_id: int) -> Optional[Dict]:
    if not exam_id:
        return None
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    return dict(row) if row else None


def is_student_allowed_in_exam(exam: Dict, student_class: str) -> bool:
    """Kiểm tra phân quyền học sinh theo lớp ở phía máy chủ."""
    if not bool(exam.get("restrict_by_class", 0)):
        return True
    allowed = _safe_json_loads(exam.get("allowed_classes_json"), [])
    if not isinstance(allowed, list) or len(allowed) == 0:
        return False
    norm_cls = str(student_class or "").strip().lower()
    if not norm_cls:
        return False
    return norm_cls in {str(c or "").strip().lower() for c in allowed if str(c or "").strip()}


def list_graded_exams(
    conn,
    topic_id: str = "",
    active_only: bool = False,
    include_pin: bool = False,
    student_user_id: Optional[int] = None,
    student_class: str = "",
    include_all_topics_for_student: bool = False,
) -> List[Dict]:
    sql = "SELECT * FROM graded_review_exams WHERE 1=1"
    params: List = []
    if topic_id and not include_all_topics_for_student:
        sql += " AND (topic_id = ? OR source_type = 'mock_exam' OR selected_topics_json LIKE ?)"
        params.append(topic_id)
        params.append(f'%"{topic_id}"%')
    if active_only:
        sql += " AND is_active = 1 AND (room_status IS NULL OR room_status NOT IN ('draft', 'closed', 'ended'))"
    sql += " ORDER BY is_active DESC, id DESC"
    rows = conn.execute(sql, params).fetchall()

    # Lấy lớp học sinh nếu chưa truyền vào
    st_cls = str(student_class or "").strip()
    if student_user_id and not st_cls:
        u_row = conn.execute("SELECT class_name FROM users WHERE id = ?", (int(student_user_id),)).fetchone()
        if u_row:
            st_cls = str(u_row["class_name"] or "").strip()

    # Thống kê số lượt nộp & cảnh báo theo từng phòng kiểm tra
    stats_map: Dict[int, Dict] = {}
    if rows:
        sess_rows = conn.execute(
            """
            SELECT graded_exam_id, user_id, status, integrity_status
            FROM student_review_sessions
            WHERE graded_exam_id IS NOT NULL
            """
        ).fetchall()
        unique_students_map: Dict[int, set] = {}
        for sr in sess_rows:
            gid = int(sr["graded_exam_id"])
            st = stats_map.setdefault(
                gid,
                {"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0, "unique_students": 0},
            )
            unique_students_map.setdefault(gid, set()).add(int(sr["user_id"]))
            if sr["status"] == "in_progress":
                st["in_progress"] += 1
            elif sr["status"] == "submitted":
                st["submitted"] += 1
                ist = str(sr["integrity_status"] or "valid")
                if ist in ("flagged", "auto_submitted"):
                    st["flagged"] += 1
                elif ist in ("warning", "teacher_forced"):
                    st["warning"] += 1
                else:
                    st["valid"] += 1
        for gid, uset in unique_students_map.items():
            stats_map[gid]["unique_students"] = len(uset)

    # Trạng thái các lượt thi của học sinh hiện tại (nếu có)
    student_sessions_by_exam: Dict[int, List[Dict]] = {}
    if student_user_id and rows:
        my_rows = conn.execute(
            """
            SELECT graded_exam_id, session_uid, attempt_number, status, started_at, submitted_at,
                   integrity_status, result_json, submit_type, manual_score_override, exam_code
            FROM student_review_sessions
            WHERE user_id = ? AND graded_exam_id IS NOT NULL
            ORDER BY id ASC
            """,
            (int(student_user_id),),
        ).fetchall()
        for mr in my_rows:
            gid = int(mr["graded_exam_id"])
            student_sessions_by_exam.setdefault(gid, []).append(dict(mr))

    t_rows = conn.execute("SELECT id, title FROM topics").fetchall()
    t_map = {r["id"]: r["title"] for r in t_rows}

    me_rows = conn.execute("SELECT id, order_number, title FROM mock_exams").fetchall()
    me_map = {int(r["id"]): f"Đề số {r['order_number']} — {r['title']}" for r in me_rows}

    from exam_analytics import evaluate_student_exam_eligibility

    out = []
    for r in rows:
        rd = dict(r)
        # Kiểm tra phân quyền lớp chặt cho học sinh
        if student_user_id and not is_student_allowed_in_exam(rd, st_cls):
            continue

        gid = int(rd["id"])
        st_info = stats_map.get(
            gid,
            {"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0, "unique_students": 0},
        )
        me_title = me_map.get(int(rd["mock_exam_id"]), "") if rd.get("mock_exam_id") else ""
        item = _row_to_exam_dict(
            rd,
            include_pin=include_pin,
            stats=st_info if include_pin else None,
            mock_exam_title=me_title,
        )
        # Vẫn cập nhật effective_status chính xác dựa trên in_progress kể cả với HS
        eff_st, win_st = compute_room_effective_status(rd, in_progress_count=st_info["in_progress"])
        item["effective_status"] = eff_st
        item["effective_status_label"] = ROOM_STATUS_META.get(eff_st, ROOM_STATUS_META["open"])["label"]
        item["effective_status_color"] = ROOM_STATUS_META.get(eff_st, ROOM_STATUS_META["open"])["color"]
        item["window_state"] = win_st
        item["topic_title"] = (
            me_title
            if item["source_type"] == "mock_exam" and me_title
            else t_map.get(item["topic_id"], item["topic_id"])
        )

        if student_user_id:
            elig = evaluate_student_exam_eligibility(conn, rd, int(student_user_id), st_cls)
            my_sess = student_sessions_by_exam.get(gid, [])
            last_s = my_sess[-1] if my_sess else None
            item["my_session_status"] = last_s["status"] if last_s else ""
            item["my_session_uid"] = last_s["session_uid"] if last_s else ""
            item["my_submitted_at"] = last_s["submitted_at"] if last_s else ""
            item["my_attempts_used"] = elig["attempts_used"]
            item["my_attempts_limit"] = elig["total_allowed_attempts"]
            item["my_attempts_remaining"] = elig["attempts_remaining"]
            item["my_can_start"] = elig["can_start"]
            item["my_block_reason"] = elig["reason"]
            item["my_official_score"] = elig["official_score"] if item["publish_mode"] != "hidden" else None
            item["my_attempts"] = elig["attempts_brief"]
        out.append(item)
    return out


def create_graded_exam(conn, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    source_type = str(body.get("source_type") or "topic_bank").strip().lower()
    if source_type not in ("topic_bank", "matrix", "mock_exam"):
        return 400, {"error": "Nguồn đề thi không hợp lệ."}

    mock_exam_id = None
    mock_exam_row = None
    topic_id = str(body.get("topic_id") or "").strip()
    t_row = None

    if source_type == "mock_exam":
        raw_me = body.get("mock_exam_id")
        if not raw_me or not str(raw_me).strip().isdigit():
            return 400, {"error": "Vui lòng chọn một đề từ mục Thi thử Tốt nghiệp."}
        mock_exam_id = int(raw_me)
        me_fetch = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (mock_exam_id,)).fetchone()
        if not me_fetch:
            return 404, {"error": "Không tìm thấy đề thi thử đã chọn."}
        mock_exam_row = dict(me_fetch)
        if not topic_id:
            first_tp = conn.execute("SELECT id, title FROM topics ORDER BY order_index ASC LIMIT 1").fetchone()
            topic_id = first_tp["id"] if first_tp else "chu-de-1"
    else:
        raw_topics = body.get("selected_topics")
        if isinstance(raw_topics, list) and raw_topics and not topic_id:
            topic_id = str(raw_topics[0]).strip()
        if not topic_id:
            return 400, {"error": "Vui lòng chọn ít nhất một Chủ đề cho phòng kiểm tra."}
        t_row = conn.execute("SELECT id, title, content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
        if not t_row:
            return 404, {"error": "Không tìm thấy chủ đề đã chọn."}

    quiz_type = str(body.get("quiz_type") or ("combined" if source_type in ("mock_exam", "matrix") else "mcq")).strip().lower()
    if quiz_type not in ("mcq", "true_false", "short_answer", "combined", "custom"):
        return 400, {"error": "Dạng đề kiểm tra không hợp lệ."}

    selected_topics = body.get("selected_topics") if isinstance(body.get("selected_topics"), list) else []
    selected_topics = [str(x).strip() for x in selected_topics if str(x).strip()]
    if not selected_topics and topic_id:
        selected_topics = [topic_id]

    selected_lessons = body.get("selected_lessons") if isinstance(body.get("selected_lessons"), list) else []
    selected_lessons = [str(x).strip() for x in selected_lessons if str(x).strip()]

    lesson_id = str(body.get("lesson_id") or "").strip()
    lesson_label = "Toàn chủ đề"
    if source_type == "mock_exam" and mock_exam_row:
        lesson_id = ""
        lesson_label = f"Thi thử TN THPT — Đề số {mock_exam_row['order_number']}"
    elif selected_lessons:
        lesson_id = selected_lessons[0] if len(selected_lessons) == 1 else ""
        lesson_label = f"{len(selected_lessons)} bài học ({len(selected_topics)} chủ đề)"
    elif quiz_type == "mcq" and lesson_id and lesson_id != "all" and t_row:
        try:
            content = json.loads(t_row["content_json"] or "{}")
            ls = next((l for l in (content.get("lessons") or []) if l.get("id") == lesson_id), None)
            if ls:
                lesson_label = f"{ls.get('number', '')}: {ls.get('title', '')}".strip(": ")
                selected_lessons = [lesson_id]
            else:
                lesson_id = ""
        except Exception:
            lesson_id = ""
    else:
        lesson_id = ""
        if len(selected_topics) > 1:
            lesson_label = f"{len(selected_topics)} chủ đề"

    raw_mcq_cnt = int(body.get("mcq_count") or 20)
    mcq_count = max(0, min(200, raw_mcq_cnt))

    # Kiểm tra cấu trúc đề linh hoạt & ma trận 3 mức độ chặt
    structure, matrix, err_sm = parse_and_validate_structure_and_matrix(
        conn,
        source_type=source_type,
        quiz_type="combined" if quiz_type == "custom" else quiz_type,
        mcq_count=mcq_count,
        raw_structure=body.get("structure"),
        raw_matrix=body.get("matrix"),
        topic_ids=selected_topics,
        lesson_ids=selected_lessons,
        mock_exam_row=mock_exam_row,
    )
    if err_sm or not structure:
        return 400, {"error": err_sm or "Cấu trúc đề hoặc ma trận câu hỏi không hợp lệ."}

    # Chuẩn hóa lại quiz_type & mcq_count tương thích với schema cũ
    c_m = int(structure["mcq"]["count"])
    c_t = int(structure["true_false"]["count"])
    c_s = int(structure["short_answer"]["count"])
    if quiz_type == "custom" or source_type in ("matrix", "mock_exam"):
        active_parts = [p for p, c in (("mcq", c_m), ("true_false", c_t), ("short_answer", c_s)) if c > 0]
        quiz_type = active_parts[0] if len(active_parts) == 1 else "combined"
    mcq_count = c_m

    default_mins = (
        int(mock_exam_row.get("duration_minutes") or 45)
        if mock_exam_row
        else (30 if (quiz_type == "mcq" and mcq_count >= 40) else (15 if quiz_type == "mcq" else (50 if quiz_type == "combined" else 20)))
    )
    try:
        duration_minutes = max(3, min(240, int(body.get("duration_minutes") or default_mins)))
    except Exception:
        duration_minutes = default_mins

    type_titles = {
        "mcq": f"Kiểm tra Trắc nghiệm ({mcq_count} câu)",
        "true_false": f"Kiểm tra Đúng / Sai ({c_t} câu)",
        "short_answer": f"Kiểm tra Trả lời ngắn ({c_s} câu)",
        "combined": f"Kiểm tra Tổng hợp ({structure['total_questions']} câu)",
    }
    title = str(body.get("title") or "").strip() or (
        f"Kiểm tra {mock_exam_row['title']}" if mock_exam_row else f"{type_titles.get(quiz_type, 'Kiểm tra')} — {lesson_label}"
    )
    description = str(body.get("description") or "").strip()[:950]
    subject = str(body.get("subject") or "Sinh học 12").strip()[:115] or "Sinh học 12"
    grade_level = str(body.get("grade_level") or "12").strip()[:30] or "12"
    school_year = str(body.get("school_year") or "").strip()[:30]

    # Trạng thái phòng khởi tạo: draft / open (nếu opens_at trong tương lai sẽ tự hiển thị scheduled)
    req_status = str(body.get("room_status") or "open").strip().lower()
    if req_status not in ("draft", "scheduled", "open", "closed", "ended"):
        req_status = "open"
    is_active = 0 if req_status in ("draft", "closed", "ended") else 1

    # Phân quyền lớp
    raw_classes = body.get("allowed_classes")
    allowed_classes = []
    if isinstance(raw_classes, list):
        seen_c = set()
        for c in raw_classes:
            cs = str(c or "").strip()
            if cs and cs.lower() not in seen_c:
                seen_c.add(cs.lower())
                allowed_classes.append(cs)
    restrict_by_class = 1 if body.get("restrict_by_class", len(allowed_classes) > 0) else 0
    if restrict_by_class and not allowed_classes:
        return 400, {"error": "Bạn đang bật giới hạn theo lớp nhưng chưa chọn lớp nào được phép tham gia."}

    # Mã PIN
    use_pin = bool(body.get("use_pin", True))
    raw_pin = str(body.get("access_pin") or "").strip()
    access_pin = (raw_pin if raw_pin else generate_access_pin()) if use_pin else ""

    # Lịch mở/đóng (theo đồng hồ máy chủ múi giờ VN +07:00)
    opens_at = str(body.get("opens_at") or "").strip()
    closes_at = str(body.get("closes_at") or "").strip()
    window_minutes = int(body.get("window_minutes") or 0)
    if window_minutes > 0 and not closes_at:
        now_dt = now_vn()
        opens_at = opens_at or now_dt.isoformat(timespec="seconds")
        closes_at = (now_dt + timedelta(minutes=window_minutes)).isoformat(timespec="seconds")
    if opens_at and closes_at:
        od = parse_vn_datetime(opens_at)
        cd = parse_vn_datetime(closes_at)
        if od and cd and cd <= od:
            return 400, {"error": "Thời điểm đóng phòng phải sau thời điểm mở phòng."}

    extra_minutes = max(0, min(180, int(body.get("extra_minutes") or 0)))

    # Chế độ trộn đề
    shuffle_mode = str(body.get("shuffle_mode") or "options_only").strip().lower()
    if shuffle_mode not in SHUFFLE_MODES:
        shuffle_mode = "options_only"

    # Quản lý nhiều lượt & cách tính điểm
    max_attempts = max(1, min(20, int(body.get("max_attempts") or 1)))
    retake_policy = str(body.get("retake_policy") or ("single" if max_attempts == 1 else "any_up_to_max")).strip().lower()
    if retake_policy not in RETAKE_POLICIES:
        retake_policy = "single"
    if retake_policy == "single":
        max_attempts = 1
    try:
        pass_score = round(max(0.0, min(float(structure["total_points"]), float(body.get("pass_score") if body.get("pass_score") is not None else 5.0))), 2)
    except Exception:
        pass_score = 5.0
    retake_opens_at = str(body.get("retake_opens_at") or "").strip()
    retake_closes_at = str(body.get("retake_closes_at") or "").strip()
    scoring_policy = str(body.get("scoring_policy") or "highest").strip().lower()
    if scoring_policy not in SCORING_POLICIES:
        scoring_policy = "highest"

    # Quy chế chống gian lận 3 chế độ + tùy chỉnh quy tắc
    proctor_level = str(body.get("proctor_level") or "enhanced").strip().lower()
    if proctor_level not in PROCTOR_LEVELS:
        proctor_level = "enhanced"
    preset = PROCTOR_PRESETS[proctor_level]
    proctor_rules = normalize_proctor_rules(proctor_level, body.get("proctor_rules"))
    max_violations = max(1, min(20, int(body.get("max_violations") or preset["max_violations"])))
    max_away_seconds = max(5, min(600, int(body.get("max_away_seconds") or preset["max_away_seconds"])))
    require_fullscreen = 1 if body.get("require_fullscreen", preset["require_fullscreen"]) else 0
    auto_submit_on_limit = 1 if body.get("auto_submit_on_limit", proctor_rules.get("limit_action") == "auto_submit") else 0
    if auto_submit_on_limit:
        proctor_rules["limit_action"] = "auto_submit"
    lock_single_device = 1 if body.get("lock_single_device", preset["lock_single_device"]) else 0
    lock_study_content = 1 if body.get("lock_study_content", preset["lock_study_content"]) else 0
    enable_watermark = 1 if body.get("enable_watermark", preset["enable_watermark"]) else 0

    # Công bố kết quả 4 mức
    raw_pub = str(body.get("publish_mode") or "").strip().lower()
    if raw_pub in PUBLISH_MODES:
        publish_mode = raw_pub
        hide_answers_until_released, show_score_immediately, answers_released = sync_legacy_publish_flags(publish_mode)
    else:
        hide_answers_until_released = 1 if body.get("hide_answers_until_released", True) else 0
        show_score_immediately = 1 if body.get("show_score_immediately", True) else 0
        answers_released = 0
        publish_mode = resolve_publish_mode(
            {
                "hide_answers_until_released": hide_answers_until_released,
                "show_score_immediately": show_score_immediately,
                "answers_released": answers_released,
            }
        )

    exam_uid = generate_room_uid()
    ts = now_iso()

    cur = conn.execute(
        """
        INSERT INTO graded_review_exams
        (exam_uid, title, description, subject, grade_level, school_year, room_status,
         topic_id, lesson_id, lesson_label, quiz_type, mcq_count, duration_minutes, extra_minutes,
         access_pin, opens_at, closes_at,
         restrict_by_class, allowed_classes_json,
         source_type, mock_exam_id, selected_topics_json, selected_lessons_json,
         structure_json, matrix_json, shuffle_mode,
         max_attempts, retake_policy, pass_score, retake_opens_at, retake_closes_at, scoring_policy,
         proctor_level, proctor_rules_json, publish_mode,
         require_fullscreen, max_violations, max_away_seconds,
         auto_submit_on_limit, lock_single_device, lock_study_content,
         hide_answers_until_released, show_score_immediately, enable_watermark,
         answers_released, is_active, created_by, created_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?, ?, ?, ?)
        """,
        (
            exam_uid,
            title,
            description,
            subject,
            grade_level,
            school_year,
            req_status,
            topic_id,
            lesson_id,
            lesson_label,
            quiz_type,
            mcq_count,
            duration_minutes,
            extra_minutes,
            access_pin,
            opens_at,
            closes_at,
            restrict_by_class,
            json.dumps(allowed_classes, ensure_ascii=False),
            source_type,
            mock_exam_id,
            json.dumps(selected_topics, ensure_ascii=False),
            json.dumps(selected_lessons, ensure_ascii=False),
            json.dumps(structure, ensure_ascii=False),
            json.dumps(matrix, ensure_ascii=False),
            shuffle_mode,
            max_attempts,
            retake_policy,
            pass_score,
            retake_opens_at,
            retake_closes_at,
            scoring_policy,
            proctor_level,
            json.dumps(proctor_rules, ensure_ascii=False),
            publish_mode,
            require_fullscreen,
            max_violations,
            max_away_seconds,
            auto_submit_on_limit,
            lock_single_device,
            lock_study_content,
            hide_answers_until_released,
            show_score_immediately,
            enable_watermark,
            answers_released,
            is_active,
            int(staff_user["id"]),
            str(staff_user.get("full_name") or staff_user.get("username") or ""),
            ts,
            ts,
        ),
    )
    new_id = cur.lastrowid
    log_exam_audit(
        conn,
        action="create_room",
        actor=staff_user,
        exam_id=new_id,
        detail={
            "exam_uid": exam_uid,
            "title": title,
            "source_type": source_type,
            "room_status": req_status,
            "allowed_classes": allowed_classes,
            "max_attempts": max_attempts,
            "shuffle_mode": shuffle_mode,
        },
        commit=False,
    )
    conn.commit()
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (new_id,)).fetchone()
    me_title = f"Đề số {mock_exam_row['order_number']} — {mock_exam_row['title']}" if mock_exam_row else ""
    exam_out = _row_to_exam_dict(
        dict(row),
        include_pin=True,
        stats={"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0, "unique_students": 0},
        mock_exam_title=me_title,
    )
    exam_out["topic_title"] = me_title if me_title else (t_row["title"] if t_row else topic_id)
    return 201, {
        "ok": True,
        "exam": exam_out,
        "message": f"Đã tạo phòng kiểm tra '{title}' (Mã phòng: {exam_uid}" + (f" · PIN: {access_pin})." if access_pin else ")."),
    }


def update_graded_exam(conn, exam_id: int, body: Dict, actor: Optional[Dict] = None) -> Tuple[int, Dict]:
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phòng kiểm tra lấy điểm."}

    d = dict(row)
    sess_count = conn.execute(
        "SELECT COUNT(*) FROM student_review_sessions WHERE graded_exam_id = ?",
        (int(exam_id),),
    ).fetchone()[0]
    has_started = sess_count > 0

    title = str(body.get("title") if "title" in body else d["title"]).strip() or d["title"]
    description = str(body.get("description") if "description" in body else (d.get("description") or "")).strip()[:950]
    subject = str(body.get("subject") if "subject" in body else (d.get("subject") or "Sinh học 12")).strip()[:115]
    grade_level = str(body.get("grade_level") if "grade_level" in body else (d.get("grade_level") or "12")).strip()[:30]
    school_year = str(body.get("school_year") if "school_year" in body else (d.get("school_year") or "")).strip()[:30]

    # Trạng thái phòng
    room_status = str(d.get("room_status") or ("open" if bool(d.get("is_active", 1)) else "closed"))
    is_active = 1 if bool(d.get("is_active", 1)) else 0
    if "room_status" in body:
        req_st = str(body.get("room_status") or "").strip().lower()
        if req_st in ("draft", "scheduled", "open", "closed", "ended"):
            room_status = req_st
            is_active = 0 if req_st in ("draft", "closed", "ended") else 1
    elif "is_active" in body:
        is_active = 1 if body.get("is_active") else 0
        if is_active:
            if room_status in ("draft", "closed", "ended"):
                room_status = "open"
        else:
            if room_status not in ("draft", "ended"):
                room_status = "closed"

    # Công bố kết quả 4 mức (tương thích ngược với answers_released / hide_answers_until_released / show_score_immediately)
    cur_pub = resolve_publish_mode(d)
    if "publish_mode" in body and str(body.get("publish_mode") or "").strip().lower() in PUBLISH_MODES:
        publish_mode = str(body.get("publish_mode")).strip().lower()
        hide_answers_until_released, show_score_immediately, answers_released = sync_legacy_publish_flags(publish_mode)
    else:
        answers_released = 1 if (body.get("answers_released") if "answers_released" in body else d["answers_released"]) else 0
        hide_answers_until_released = 1 if (body.get("hide_answers_until_released") if "hide_answers_until_released" in body else d["hide_answers_until_released"]) else 0
        show_score_immediately = 1 if (body.get("show_score_immediately") if "show_score_immediately" in body else d["show_score_immediately"]) else 0
        if "answers_released" in body:
            publish_mode = "full" if answers_released else ("score_only" if show_score_immediately else "hidden")
        else:
            publish_mode = cur_pub

    # Mã PIN
    access_pin = d["access_pin"] or ""
    if body.get("regenerate_pin"):
        access_pin = generate_access_pin()
    elif "access_pin" in body:
        access_pin = str(body.get("access_pin") or "").strip()

    # Thời gian & gia hạn
    duration_minutes = max(3, min(240, int(body.get("duration_minutes") or d["duration_minutes"] or 15)))
    extra_minutes = max(0, min(180, int(body.get("extra_minutes") if "extra_minutes" in body else (d.get("extra_minutes") or 0))))
    opens_at = str(body.get("opens_at") if "opens_at" in body else (d["opens_at"] or "")).strip()
    closes_at = str(body.get("closes_at") if "closes_at" in body else (d["closes_at"] or "")).strip()
    if opens_at and closes_at:
        od = parse_vn_datetime(opens_at)
        cd = parse_vn_datetime(closes_at)
        if od and cd and cd <= od:
            return 400, {"error": "Thời điểm đóng phòng phải sau thời điểm mở phòng."}

    # Phân quyền lớp (cho bổ sung/thu hồi trước khi phòng bắt đầu; nếu đã có HS làm bài thì chỉ cho phép bổ sung thêm lớp, không xóa lớp đang có bài làm)
    allowed_classes = _safe_json_loads(d.get("allowed_classes_json"), [])
    restrict_by_class = 1 if bool(d.get("restrict_by_class", 0)) else 0
    if "allowed_classes" in body or "restrict_by_class" in body:
        if "allowed_classes" in body and isinstance(body.get("allowed_classes"), list):
            new_cls = []
            seen = set()
            for c in body.get("allowed_classes"):
                cs = str(c or "").strip()
                if cs and cs.lower() not in seen:
                    seen.add(cs.lower())
                    new_cls.append(cs)
            allowed_classes = new_cls
        if "restrict_by_class" in body:
            restrict_by_class = 1 if body.get("restrict_by_class") else 0
        if restrict_by_class and not allowed_classes:
            return 400, {"error": "Cần chọn ít nhất 1 lớp khi bật giới hạn phân quyền theo lớp."}

    # Nguồn đề, cấu trúc đề & ma trận (chỉ cho sửa khi CHƯA có học sinh làm bài)
    source_type = str(d.get("source_type") or "topic_bank")
    mock_exam_id = d.get("mock_exam_id")
    topic_id = d["topic_id"]
    lesson_id = d.get("lesson_id") or ""
    lesson_label = d.get("lesson_label") or "Toàn chủ đề"
    quiz_type = d.get("quiz_type") or "mcq"
    mcq_count = int(d.get("mcq_count") or 20)
    selected_topics_json = d.get("selected_topics_json") or json.dumps([topic_id], ensure_ascii=False)
    selected_lessons_json = d.get("selected_lessons_json") or "[]"
    structure_json = d.get("structure_json") or "{}"
    matrix_json = d.get("matrix_json") or "{}"
    shuffle_mode = str(d.get("shuffle_mode") or "options_only")

    structural_keys = ("source_type", "mock_exam_id", "topic_id", "selected_topics", "selected_lessons", "structure", "matrix", "shuffle_mode")
    wants_structural_edit = any(k in body for k in structural_keys)
    if wants_structural_edit:
        if has_started:
            return 409, {
                "error": f"Phòng kiểm tra đã có {sess_count} lượt làm bài nên hệ thống khóa chỉnh sửa cấu trúc đề / ma trận / nguồn đề để đảm bảo công bằng."
            }
        source_type = str(body.get("source_type") or source_type).strip().lower()
        if source_type not in ("topic_bank", "matrix", "mock_exam"):
            return 400, {"error": "Nguồn đề không hợp lệ."}
        mock_exam_row = None
        if source_type == "mock_exam":
            raw_me = body.get("mock_exam_id") if "mock_exam_id" in body else mock_exam_id
            if not raw_me or not str(raw_me).strip().isdigit():
                return 400, {"error": "Vui lòng chọn đề Thi thử Tốt nghiệp hợp lệ."}
            mock_exam_id = int(raw_me)
            mf = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (mock_exam_id,)).fetchone()
            if not mf:
                return 404, {"error": "Không tìm thấy đề Thi thử Tốt nghiệp đã chọn."}
            mock_exam_row = dict(mf)
            lesson_label = f"Thi thử TN THPT — Đề số {mock_exam_row['order_number']}"
        else:
            mock_exam_id = None
            if body.get("topic_id"):
                topic_id = str(body.get("topic_id")).strip()
        sel_topics = body.get("selected_topics") if isinstance(body.get("selected_topics"), list) else _safe_json_loads(selected_topics_json, [topic_id])
        sel_topics = [str(x).strip() for x in sel_topics if str(x).strip()] or [topic_id]
        sel_lessons = body.get("selected_lessons") if isinstance(body.get("selected_lessons"), list) else _safe_json_loads(selected_lessons_json, [])
        sel_lessons = [str(x).strip() for x in sel_lessons if str(x).strip()]
        if "quiz_type" in body and body.get("quiz_type"):
            quiz_type = str(body.get("quiz_type")).strip().lower()
        if "mcq_count" in body:
            mcq_count = max(0, int(body.get("mcq_count") or 0))
        struct_new, matrix_new, err_sm = parse_and_validate_structure_and_matrix(
            conn,
            source_type=source_type,
            quiz_type="combined" if quiz_type == "custom" else quiz_type,
            mcq_count=mcq_count,
            raw_structure=body.get("structure") if "structure" in body else _safe_json_loads(structure_json, {}),
            raw_matrix=body.get("matrix") if "matrix" in body else _safe_json_loads(matrix_json, {}),
            topic_ids=sel_topics,
            lesson_ids=sel_lessons,
            mock_exam_row=mock_exam_row,
        )
        if err_sm or not struct_new:
            return 400, {"error": err_sm or "Cấu trúc đề / ma trận không hợp lệ."}
        c_m = int(struct_new["mcq"]["count"])
        c_t = int(struct_new["true_false"]["count"])
        c_s = int(struct_new["short_answer"]["count"])
        active_parts = [p for p, c in (("mcq", c_m), ("true_false", c_t), ("short_answer", c_s)) if c > 0]
        quiz_type = active_parts[0] if len(active_parts) == 1 else "combined"
        mcq_count = c_m
        selected_topics_json = json.dumps(sel_topics, ensure_ascii=False)
        selected_lessons_json = json.dumps(sel_lessons, ensure_ascii=False)
        structure_json = json.dumps(struct_new, ensure_ascii=False)
        matrix_json = json.dumps(matrix_new, ensure_ascii=False)
        if "shuffle_mode" in body and str(body.get("shuffle_mode")).strip().lower() in SHUFFLE_MODES:
            shuffle_mode = str(body.get("shuffle_mode")).strip().lower()
        if source_type != "mock_exam":
            if sel_lessons:
                lesson_id = sel_lessons[0] if len(sel_lessons) == 1 else ""
                lesson_label = f"{len(sel_lessons)} bài học ({len(sel_topics)} chủ đề)"
            elif len(sel_topics) > 1:
                lesson_id = ""
                lesson_label = f"{len(sel_topics)} chủ đề"

    # Lượt thi & cách tính điểm (luôn cho phép đổi cách tính điểm mà KHÔNG làm mất điểm từng lượt)
    max_attempts = max(1, min(20, int(body.get("max_attempts") if "max_attempts" in body else (d.get("max_attempts") or 1))))
    retake_policy = str(body.get("retake_policy") if "retake_policy" in body else (d.get("retake_policy") or "single")).strip().lower()
    if retake_policy not in RETAKE_POLICIES:
        retake_policy = "single"
    if retake_policy == "single":
        max_attempts = 1
    pass_score = round(max(0.0, float(body.get("pass_score") if "pass_score" in body else (d.get("pass_score") if d.get("pass_score") is not None else 5.0))), 2)
    retake_opens_at = str(body.get("retake_opens_at") if "retake_opens_at" in body else (d.get("retake_opens_at") or "")).strip()
    retake_closes_at = str(body.get("retake_closes_at") if "retake_closes_at" in body else (d.get("retake_closes_at") or "")).strip()
    scoring_policy = str(body.get("scoring_policy") if "scoring_policy" in body else (d.get("scoring_policy") or "highest")).strip().lower()
    if scoring_policy not in SCORING_POLICIES:
        scoring_policy = "highest"

    # Chống gian lận
    proctor_level = str(body.get("proctor_level") if "proctor_level" in body else (d.get("proctor_level") or "enhanced")).strip().lower()
    if proctor_level not in PROCTOR_LEVELS:
        proctor_level = "enhanced"
    proctor_rules = normalize_proctor_rules(
        proctor_level,
        body.get("proctor_rules") if "proctor_rules" in body else d.get("proctor_rules_json"),
    )
    max_violations = max(1, min(20, int(body.get("max_violations") or d["max_violations"] or 3)))
    max_away_seconds = max(5, min(600, int(body.get("max_away_seconds") or d["max_away_seconds"] or 15)))
    require_fullscreen = 1 if (body.get("require_fullscreen") if "require_fullscreen" in body else d["require_fullscreen"]) else 0
    auto_submit_on_limit = 1 if (body.get("auto_submit_on_limit") if "auto_submit_on_limit" in body else d["auto_submit_on_limit"]) else 0
    lock_single_device = 1 if (body.get("lock_single_device") if "lock_single_device" in body else d["lock_single_device"]) else 0
    lock_study_content = 1 if (body.get("lock_study_content") if "lock_study_content" in body else d["lock_study_content"]) else 0
    enable_watermark = 1 if (body.get("enable_watermark") if "enable_watermark" in body else d["enable_watermark"]) else 0

    ts = now_iso()
    conn.execute(
        """
        UPDATE graded_review_exams
        SET title = ?, description = ?, subject = ?, grade_level = ?, school_year = ?, room_status = ?,
            topic_id = ?, lesson_id = ?, lesson_label = ?, quiz_type = ?, mcq_count = ?,
            duration_minutes = ?, extra_minutes = ?, is_active = ?, answers_released = ?, access_pin = ?,
            opens_at = ?, closes_at = ?, restrict_by_class = ?, allowed_classes_json = ?,
            source_type = ?, mock_exam_id = ?, selected_topics_json = ?, selected_lessons_json = ?,
            structure_json = ?, matrix_json = ?, shuffle_mode = ?,
            max_attempts = ?, retake_policy = ?, pass_score = ?, retake_opens_at = ?, retake_closes_at = ?, scoring_policy = ?,
            proctor_level = ?, proctor_rules_json = ?, publish_mode = ?,
            require_fullscreen = ?, max_violations = ?, max_away_seconds = ?, auto_submit_on_limit = ?,
            lock_single_device = ?, lock_study_content = ?, hide_answers_until_released = ?,
            show_score_immediately = ?, enable_watermark = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            title,
            description,
            subject,
            grade_level,
            school_year,
            room_status,
            topic_id,
            lesson_id,
            lesson_label,
            quiz_type,
            mcq_count,
            duration_minutes,
            extra_minutes,
            is_active,
            answers_released,
            access_pin,
            opens_at,
            closes_at,
            restrict_by_class,
            json.dumps(allowed_classes, ensure_ascii=False),
            source_type,
            mock_exam_id,
            selected_topics_json,
            selected_lessons_json,
            structure_json,
            matrix_json,
            shuffle_mode,
            max_attempts,
            retake_policy,
            pass_score,
            retake_opens_at,
            retake_closes_at,
            scoring_policy,
            proctor_level,
            json.dumps(proctor_rules, ensure_ascii=False),
            publish_mode,
            require_fullscreen,
            max_violations,
            max_away_seconds,
            auto_submit_on_limit,
            lock_single_device,
            lock_study_content,
            hide_answers_until_released,
            show_score_immediately,
            enable_watermark,
            ts,
            int(exam_id),
        ),
    )
    log_exam_audit(
        conn,
        action="update_room",
        actor=actor,
        exam_id=int(exam_id),
        detail={
            "fields": sorted(list(body.keys())),
            "room_status": room_status,
            "publish_mode": publish_mode,
            "scoring_policy": scoring_policy,
        },
        commit=False,
    )
    conn.commit()
    updated = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    return 200, {
        "ok": True,
        "exam": _row_to_exam_dict(dict(updated), include_pin=True),
        "message": "Đã cập nhật cấu hình phòng kiểm tra lấy điểm.",
    }


def clone_graded_exam(conn, exam_id: int, staff_user: Dict, body: Optional[Dict] = None) -> Tuple[int, Dict]:
    """Sao chép cấu hình phòng kiểm tra sang một phòng mới (Bản nháp hoặc Đang mở, mã phòng & PIN mới)."""
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phòng kiểm tra cần sao chép."}
    d = dict(row)
    b = body or {}
    new_title = str(b.get("title") or f"{d['title']} (Bản sao)").strip()
    new_uid = generate_room_uid()
    new_pin = generate_access_pin() if bool(d.get("access_pin")) else ""
    req_status = str(b.get("room_status") or "draft").strip().lower()
    if req_status not in ("draft", "open"):
        req_status = "draft"
    is_active = 1 if req_status == "open" else 0
    cloned_pub = resolve_publish_mode(d)
    h_ans, s_scr, a_rel = sync_legacy_publish_flags(cloned_pub)
    ts = now_iso()

    cur = conn.execute(
        """
        INSERT INTO graded_review_exams
        (exam_uid, title, description, subject, grade_level, school_year, room_status,
         topic_id, lesson_id, lesson_label, quiz_type, mcq_count, duration_minutes, extra_minutes,
         access_pin, opens_at, closes_at,
         restrict_by_class, allowed_classes_json,
         source_type, mock_exam_id, selected_topics_json, selected_lessons_json,
         structure_json, matrix_json, shuffle_mode,
         max_attempts, retake_policy, pass_score, retake_opens_at, retake_closes_at, scoring_policy,
         proctor_level, proctor_rules_json, publish_mode,
         require_fullscreen, max_violations, max_away_seconds,
         auto_submit_on_limit, lock_single_device, lock_study_content,
         hide_answers_until_released, show_score_immediately, enable_watermark,
         answers_released, is_active, created_by, created_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, 0,
                ?, '', '',
                ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?, '', '', ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?,
                ?, ?, ?, ?, ?, ?)
        """,
        (
            new_uid,
            new_title,
            d.get("description") or "",
            d.get("subject") or "Sinh học 12",
            d.get("grade_level") or "12",
            d.get("school_year") or "",
            req_status,
            d["topic_id"],
            d.get("lesson_id") or "",
            d.get("lesson_label") or "Toàn chủ đề",
            d.get("quiz_type") or "mcq",
            int(d.get("mcq_count") or 20),
            int(d.get("duration_minutes") or 15),
            new_pin,
            int(d.get("restrict_by_class") or 0),
            d.get("allowed_classes_json") or "[]",
            d.get("source_type") or "topic_bank",
            d.get("mock_exam_id"),
            d.get("selected_topics_json") or "[]",
            d.get("selected_lessons_json") or "[]",
            d.get("structure_json") or "{}",
            d.get("matrix_json") or "{}",
            d.get("shuffle_mode") or "options_only",
            int(d.get("max_attempts") or 1),
            d.get("retake_policy") or "single",
            float(d.get("pass_score") if d.get("pass_score") is not None else 5.0),
            d.get("scoring_policy") or "highest",
            d.get("proctor_level") or "enhanced",
            d.get("proctor_rules_json") or "{}",
            cloned_pub,
            int(d.get("require_fullscreen", 1)),
            int(d.get("max_violations") or 3),
            int(d.get("max_away_seconds") or 15),
            int(d.get("auto_submit_on_limit", 1)),
            int(d.get("lock_single_device", 1)),
            int(d.get("lock_study_content", 1)),
            h_ans,
            s_scr,
            int(d.get("enable_watermark", 1)),
            a_rel,
            is_active,
            int(staff_user["id"]),
            str(staff_user.get("full_name") or staff_user.get("username") or ""),
            ts,
            ts,
        ),
    )
    new_id = cur.lastrowid
    log_exam_audit(
        conn,
        action="clone_room",
        actor=staff_user,
        exam_id=new_id,
        detail={"source_exam_id": int(exam_id), "new_exam_uid": new_uid},
        commit=False,
    )
    conn.commit()
    new_row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (new_id,)).fetchone()
    return 201, {
        "ok": True,
        "exam": _row_to_exam_dict(
            dict(new_row),
            include_pin=True,
            stats={"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0, "unique_students": 0},
        ),
        "message": f"Đã sao chép cấu hình sang phòng mới '{new_title}' (Mã: {new_uid}).",
    }


def delete_graded_exam(conn, exam_id: int, actor: Optional[Dict] = None) -> Tuple[int, Dict]:
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phòng kiểm tra lấy điểm."}
    used = conn.execute(
        "SELECT COUNT(*) AS cnt FROM student_review_sessions WHERE graded_exam_id = ?",
        (int(exam_id),),
    ).fetchone()[0]
    if used > 0:
        conn.execute(
            "UPDATE graded_review_exams SET is_active = 0, room_status = 'ended', updated_at = ? WHERE id = ?",
            (now_iso(), int(exam_id)),
        )
        log_exam_audit(
            conn,
            action="archive_room",
            actor=actor,
            exam_id=int(exam_id),
            detail={"sessions_preserved": int(used)},
            commit=False,
        )
        conn.commit()
        return 200, {
            "ok": True,
            "archived": True,
            "message": f"Phòng kiểm tra đã có {used} bài làm của học sinh nên hệ thống đã KẾT THÚC phòng và bảo toàn 100% điểm & nhật ký.",
        }
    conn.execute("DELETE FROM graded_review_exams WHERE id = ?", (int(exam_id),))
    log_exam_audit(
        conn,
        action="delete_room",
        actor=actor,
        exam_id=int(exam_id),
        detail={"title": row["title"], "exam_uid": row["exam_uid"]},
        commit=False,
    )
    conn.commit()
    return 200, {"ok": True, "deleted": True, "message": "Đã xoá phòng kiểm tra lấy điểm."}


def verify_graded_exam_entry(
    conn,
    exam_id: int,
    access_pin: str = "",
    student_class: str = "",
    is_staff: bool = False,
) -> Tuple[Optional[Dict], str, int]:
    """Kiểm tra điều kiện vào phòng kiểm tra ở phía máy chủ: trạng thái, khung giờ, phân lớp, mã PIN."""
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return None, "Không tìm thấy phòng kiểm tra lấy điểm.", 404

    eff_status, _ = compute_room_effective_status(exam)
    if eff_status == "draft":
        return None, "Phòng kiểm tra đang ở trạng thái Bản nháp, chưa mở cho học sinh.", 403
    if eff_status == "ended":
        return None, "Phòng kiểm tra đã kết thúc.", 403
    if eff_status == "closed":
        closes_at = exam.get("closes_at") or ""
        if closes_at:
            cl_dt = parse_vn_datetime(closes_at)
            if cl_dt and now_vn() > cl_dt:
                return None, "Phòng kiểm tra đã hết khung giờ cho phép vào thi.", 403
        return None, "Phòng kiểm tra lấy điểm hiện đã đóng.", 403
    if eff_status == "scheduled":
        return None, f"Phòng kiểm tra chưa đến giờ mở ({exam.get('opens_at')}).", 403

    if not is_staff and not is_student_allowed_in_exam(exam, student_class):
        return None, "Lớp của bạn không nằm trong danh sách lớp được phân quyền tham gia phòng kiểm tra này.", 403

    req_pin = str(exam.get("access_pin") or "").strip()
    if req_pin and str(access_pin or "").strip() != req_pin:
        return None, "Mã phòng kiểm tra (PIN) chưa chính xác. Vui lòng kiểm tra lại với Giáo viên.", 403

    return exam, "", 200


def get_student_active_graded_lock(conn, user_id: int) -> Optional[Dict]:
    """Tầng 2: Kiểm tra học sinh có đang ở trong phiên Kiểm tra lấy điểm (`in_progress`) cần khóa nội dung/thiết bị không."""
    row = conn.execute(
        """
        SELECT s.session_uid, s.topic_id, s.expires_at, s.graded_exam_id, s.device_lock_token,
               s.violation_count, s.total_away_seconds,
               e.title AS exam_title, e.lock_single_device, e.lock_study_content,
               e.max_violations, e.max_away_seconds, e.auto_submit_on_limit, e.proctor_rules_json, e.proctor_level
        FROM student_review_sessions s
        JOIN graded_review_exams e ON e.id = s.graded_exam_id
        WHERE s.user_id = ? AND s.status = 'in_progress' AND s.exam_mode = 'graded'
        ORDER BY s.id DESC LIMIT 1
        """,
        (int(user_id),),
    ).fetchone()
    if not row:
        return None
    exp_dt = parse_vn_datetime(row["expires_at"])
    if exp_dt and now_vn() >= exp_dt:
        return None
    d = dict(row)
    rules = normalize_proctor_rules(d.get("proctor_level") or "enhanced", d.get("proctor_rules_json"))
    return {
        "session_uid": d["session_uid"],
        "topic_id": d["topic_id"],
        "graded_exam_id": int(d["graded_exam_id"]),
        "exam_title": d["exam_title"],
        "device_lock_token": d.get("device_lock_token") or "",
        "lock_single_device": bool(d.get("lock_single_device", 1)),
        "lock_study_content": bool(d.get("lock_study_content", 1)),
        "max_violations": int(d.get("max_violations") or 3),
        "max_away_seconds": int(d.get("max_away_seconds") or 15),
        "auto_submit_on_limit": bool(d.get("auto_submit_on_limit", 1)),
        "violation_count": int(d.get("violation_count") or 0),
        "total_away_seconds": int(d.get("total_away_seconds") or 0),
        "multi_device_policy": rules.get("multi_device_policy", "kick_old"),
    }


def enforce_single_device_for_session(conn, user_id: int, keep_token: str) -> int:
    """Tầng 2: Thu hồi toàn bộ token đăng nhập ở trình duyệt/thiết bị khác khi bắt đầu thi."""
    if not keep_token:
        return 0
    cur = conn.execute(
        "DELETE FROM auth_tokens WHERE user_id = ? AND token != ?",
        (int(user_id), keep_token),
    )
    removed = cur.rowcount or 0
    if removed > 0:
        conn.commit()
        invalidate_token_cache(user_id=int(user_id))
    return removed


def record_proctor_event(
    conn,
    user_id: int,
    session_uid: str,
    event_type: str,
    away_seconds: int = 0,
    detail: str = "",
    client_ts: str = "",
) -> Tuple[int, Dict]:
    """
    Ghi nhận sự kiện giám sát vào CSDL.
    - Sự kiện kỹ thuật (`disconnect`, `reconnect`, `abnormal_reload`, `page_leave`) được ghi nhận đầy đủ
      nhưng KHÔNG tự động kết luận là gian lận hay cộng dồn làm tự thu bài.
    - Sự kiện hành vi (`tab_hidden`, `window_blur`, `fullscreen_exit`, `split_screen`, `multi_device`, `devtools_open`)
      cập nhật bộ đếm vi phạm theo quy chế phòng thi.
    """
    ev = str(event_type or "").strip().lower()
    if ev not in VALID_EVENT_TYPES:
        return 400, {"error": "Loại sự kiện giám sát không hợp lệ."}

    row = conn.execute(
        "SELECT * FROM student_review_sessions WHERE session_uid = ? AND user_id = ?",
        (session_uid, int(user_id)),
    ).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phiên làm bài."}
    if row["status"] != "in_progress":
        return 200, {
            "ok": True,
            "already_submitted": True,
            "violation_count": int(row["violation_count"] or 0),
            "total_away_seconds": int(row["total_away_seconds"] or 0),
            "integrity_status": row["integrity_status"] or "valid",
            "should_auto_submit": False,
        }

    exam = get_graded_exam_by_id(conn, row["graded_exam_id"]) if row["graded_exam_id"] else None
    max_v = int(exam["max_violations"] if exam else 3)
    max_away = int(exam["max_away_seconds"] if exam else 15)
    rules = normalize_proctor_rules(
        exam.get("proctor_level") if exam else "enhanced",
        exam.get("proctor_rules_json") if exam else None,
    )
    auto_limit = bool(exam["auto_submit_on_limit"]) and (rules.get("limit_action") == "auto_submit") if exam else False

    is_technical = ev in TECHNICAL_EVENT_TYPES
    away_inc = 0 if is_technical else max(0, min(3600, int(away_seconds or 0)))
    v_inc = 1 if (ev in COUNTED_VIOLATION_TYPES) else 0
    new_v = int(row["violation_count"] or 0) + v_inc
    new_away = int(row["total_away_seconds"] or 0) + away_inc
    clean_detail = str(detail or VALID_EVENT_TYPES[ev]).strip()[:480]
    ts = now_iso()

    conn.execute(
        """
        INSERT INTO exam_proctor_events
        (session_uid, user_id, exam_id, event_type, away_seconds, detail, client_ts, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            session_uid,
            int(user_id),
            row["graded_exam_id"],
            ev,
            away_inc,
            clean_detail,
            str(client_ts or "")[:40],
            ts,
        ),
    )

    exceeded_count = (not is_technical) and (new_v >= max_v)
    exceeded_away = (not is_technical) and (new_away >= max_away)
    should_auto_submit = bool(
        (row["exam_mode"] == "graded") and auto_limit and (exceeded_count or exceeded_away)
    )
    forced_reason = ""
    if should_auto_submit:
        if exceeded_count and exceeded_away:
            forced_reason = f"Vượt ngưỡng vi phạm ({new_v}/{max_v} lần) và rời màn hình {new_away}s/{max_away}s"
        elif exceeded_count:
            forced_reason = f"Vượt quá số lần rời màn hình / vi phạm cho phép ({new_v}/{max_v} lần)"
        else:
            forced_reason = f"Tổng thời gian rời màn hình vượt ngưỡng ({new_away}s/{max_away}s)"

    integrity = compute_integrity_status(new_v, new_away, max_v, max_away, forced_reason)

    conn.execute(
        """
        UPDATE student_review_sessions
        SET violation_count = ?, total_away_seconds = ?, integrity_status = ?, last_heartbeat_at = ?, updated_at = ?
        WHERE session_uid = ? AND user_id = ?
        """,
        (new_v, new_away, integrity, ts, ts, session_uid, int(user_id)),
    )
    conn.commit()

    return 200, {
        "ok": True,
        "event_type": ev,
        "is_technical": is_technical,
        "violation_count": new_v,
        "total_away_seconds": new_away,
        "max_violations": max_v,
        "max_away_seconds": max_away,
        "integrity_status": integrity,
        "limit_action": rules.get("limit_action", "auto_submit" if auto_limit else "flag"),
        "should_auto_submit": should_auto_submit,
        "forced_reason": forced_reason,
    }


def handle_student_login_during_graded_exam(
    conn, user_id: int, new_token: str, ip_addr: str = "", ua: str = ""
) -> Optional[Dict]:
    """
    Tầng 2: Xử lý khi học sinh đăng nhập thêm từ trình duyệt / thiết bị thứ 2 lúc đang thi.
    """
    lock = get_student_active_graded_lock(conn, user_id)
    if not lock or not lock.get("lock_single_device"):
        return None

    old_tok = lock.get("device_lock_token") or ""
    if old_tok and old_tok == new_token:
        return None

    policy = str(lock.get("multi_device_policy") or "kick_old")
    detail = f"Phát hiện đăng nhập từ trình duyệt/thiết bị khác khi đang làm bài kiểm tra (IP: {ip_addr or 'N/A'})"
    _, res_ev = record_proctor_event(
        conn,
        user_id=int(user_id),
        session_uid=lock["session_uid"],
        event_type="multi_device",
        away_seconds=0,
        detail=detail,
    )
    if policy == "block_new" and old_tok:
        # Giữ thiết bị cũ, thu hồi token mới vừa tạo
        conn.execute("DELETE FROM auth_tokens WHERE token = ?", (new_token,))
        conn.commit()
        invalidate_token_cache(token=new_token)
        return {
            "session_uid": lock["session_uid"],
            "event": res_ev,
            "blocked_new_login": True,
        }

    # Mặc định (kick_old): Thu hồi toàn bộ phiên cũ để 2 thiết bị không bao giờ ghi đè đáp án nhau
    enforce_single_device_for_session(conn, user_id=int(user_id), keep_token=new_token)
    conn.execute(
        "UPDATE student_review_sessions SET device_lock_token = ?, updated_at = ? WHERE session_uid = ?",
        (new_token, now_iso(), lock["session_uid"]),
    )
    conn.commit()
    return {
        "session_uid": lock["session_uid"],
        "event": res_ev,
        "blocked_new_login": False,
    }


def get_session_proctor_timeline(conn, session_uid: str) -> Optional[Dict]:
    row = conn.execute(
        """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name,
               e.title AS exam_title, e.exam_uid, e.max_violations, e.max_away_seconds, e.access_pin
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        LEFT JOIN graded_review_exams e ON e.id = s.graded_exam_id
        WHERE s.session_uid = ?
        """,
        (session_uid,),
    ).fetchone()
    if not row:
        return None
    d = dict(row)
    ev_rows = conn.execute(
        """
        SELECT id, event_type, away_seconds, detail, client_ts, created_at
        FROM exam_proctor_events
        WHERE session_uid = ?
        ORDER BY id ASC
        """,
        (session_uid,),
    ).fetchall()
    events = []
    for er in ev_rows:
        ed = dict(er)
        ed["event_label"] = VALID_EVENT_TYPES.get(ed["event_type"], ed["event_type"])
        ed["is_technical"] = ed["event_type"] in TECHNICAL_EVENT_TYPES
        events.append(ed)

    res_obj = _safe_json_loads(d.get("result_json"), {})
    ist = str(d.get("integrity_status") or "valid")
    eff_score = d.get("manual_score_override") if d.get("manual_score_override") is not None else res_obj.get("score")
    return {
        "session_uid": d["session_uid"],
        "exam_mode": d.get("exam_mode") or "practice",
        "graded_exam_id": d.get("graded_exam_id"),
        "exam_uid": d.get("exam_uid") or "",
        "exam_title": d.get("exam_title") or d.get("lesson_label") or "Hệ thống ôn tập",
        "exam_code": d.get("exam_code") or "",
        "attempt_number": int(d.get("attempt_number") or 1),
        "username": d["username"],
        "full_name": d["full_name"],
        "class_name": d.get("class_name") or "",
        "school_name": d.get("school_name") or "",
        "topic_id": d["topic_id"],
        "quiz_type": d["quiz_type"],
        "status": d["status"],
        "submit_type": d.get("submit_type") or "",
        "forced_by_name": d.get("forced_by_name") or "",
        "question_count": int(d.get("question_count") or 0),
        "score": eff_score,
        "raw_score": res_obj.get("score"),
        "manual_score_override": d.get("manual_score_override"),
        "max_score": float(d.get("max_score") or 10.0),
        "duration_seconds": res_obj.get("duration_seconds") if d["status"] == "submitted" else d.get("duration_seconds"),
        "started_at": d.get("started_at"),
        "submitted_at": d.get("submitted_at"),
        "violation_count": int(d.get("violation_count") or 0),
        "total_away_seconds": int(d.get("total_away_seconds") or 0),
        "max_violations": int(d.get("max_violations") or 3),
        "max_away_seconds": int(d.get("max_away_seconds") or 15),
        "integrity_status": ist,
        "integrity_label": INTEGRITY_META.get(ist, INTEGRITY_META["valid"])["label"],
        "forced_submit_reason": d.get("forced_submit_reason") or "",
        "attempt_id": d.get("attempt_id"),
        "events": events,
    }


def get_proctor_report(
    conn,
    exam_id: Optional[int] = None,
    class_name: str = "",
    integrity_filter: str = "",
) -> Dict:
    """Báo cáo tổng hợp chống gian lận cho Giáo viên / Quản trị viên."""
    sql = """
        SELECT s.session_uid, s.user_id, s.topic_id, s.lesson_label, s.quiz_type,
               s.question_count, s.duration_seconds, s.max_score, s.status,
               s.result_json, s.started_at, s.submitted_at, s.attempt_id,
               s.exam_mode, s.graded_exam_id, s.violation_count, s.total_away_seconds,
               s.integrity_status, s.forced_submit_reason, s.attempt_number,
               s.exam_code, s.submit_type, s.forced_by_name, s.manual_score_override,
               u.username, u.full_name, u.class_name, u.school_name,
               e.title AS exam_title, e.exam_uid, e.max_violations, e.max_away_seconds
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        LEFT JOIN graded_review_exams e ON e.id = s.graded_exam_id
        WHERE u.role = 'student' AND (s.exam_mode = 'graded' OR s.violation_count > 0)
    """
    params: List = []
    if exam_id:
        sql += " AND s.graded_exam_id = ?"
        params.append(int(exam_id))
    if class_name:
        sql += " AND u.class_name = ?"
        params.append(class_name)
    sql += " ORDER BY s.id DESC LIMIT 400"

    rows = conn.execute(sql, params).fetchall()

    uids = [r["session_uid"] for r in rows]
    ev_counts: Dict[str, Dict[str, int]] = {}
    if uids:
        placeholders = ",".join("?" for _ in uids)
        ev_rows = conn.execute(
            f"""
            SELECT session_uid, event_type, COUNT(*) AS cnt
            FROM exam_proctor_events
            WHERE session_uid IN ({placeholders})
            GROUP BY session_uid, event_type
            """,
            uids,
        ).fetchall()
        for er in ev_rows:
            ev_counts.setdefault(er["session_uid"], {})[er["event_type"]] = int(er["cnt"] or 0)

    t_rows = conn.execute("SELECT id, title FROM topics").fetchall()
    t_map = {r["id"]: r["title"] for r in t_rows}

    summary = {"total": 0, "valid": 0, "warning": 0, "flagged": 0, "auto_submitted": 0, "teacher_forced": 0, "in_progress": 0}
    sessions_out = []
    for r in rows:
        d = dict(r)
        res_obj = _safe_json_loads(d.get("result_json"), {})
        ist = str(d.get("integrity_status") or "valid")
        q_cnt = max(1, int(d.get("question_count") or 1))
        actual_dur = int(res_obj.get("duration_seconds") or 0) if d["status"] == "submitted" else 0
        eff_score = d.get("manual_score_override") if d.get("manual_score_override") is not None else res_obj.get("score")
        speed_anomaly = bool(
            d["status"] == "submitted"
            and actual_dur > 0
            and (actual_dur / q_cnt) < 2.0
            and float(eff_score or 0) >= 8.0
        )
        if speed_anomaly and ist == "valid":
            ist = "warning"

        summary["total"] += 1
        if d["status"] == "in_progress":
            summary["in_progress"] += 1
        if ist in summary:
            summary[ist] += 1

        if integrity_filter:
            if integrity_filter == "flagged" and ist not in ("flagged", "auto_submitted"):
                continue
            elif integrity_filter != "flagged" and ist != integrity_filter:
                continue

        sessions_out.append(
            {
                "session_uid": d["session_uid"],
                "user_id": int(d["user_id"]),
                "username": d["username"],
                "full_name": d["full_name"],
                "class_name": d.get("class_name") or "",
                "school_name": d.get("school_name") or "",
                "topic_id": d["topic_id"],
                "topic_title": t_map.get(d["topic_id"], d["topic_id"]),
                "exam_mode": d.get("exam_mode") or "practice",
                "graded_exam_id": d.get("graded_exam_id"),
                "exam_uid": d.get("exam_uid") or "",
                "exam_title": d.get("exam_title") or d.get("lesson_label") or "Ôn tập",
                "exam_code": d.get("exam_code") or "",
                "attempt_number": int(d.get("attempt_number") or 1),
                "quiz_type": d["quiz_type"],
                "status": d["status"],
                "submit_type": d.get("submit_type") or "",
                "forced_by_name": d.get("forced_by_name") or "",
                "score": eff_score,
                "raw_score": res_obj.get("score"),
                "manual_score_override": d.get("manual_score_override"),
                "max_score": float(d.get("max_score") or 10.0),
                "accuracy_pct": res_obj.get("accuracy_pct"),
                "actual_duration_seconds": actual_dur,
                "question_count": int(d.get("question_count") or 0),
                "violation_count": int(d.get("violation_count") or 0),
                "total_away_seconds": int(d.get("total_away_seconds") or 0),
                "max_violations": int(d.get("max_violations") or 3),
                "max_away_seconds": int(d.get("max_away_seconds") or 15),
                "integrity_status": ist,
                "integrity_label": INTEGRITY_META.get(ist, INTEGRITY_META["valid"])["label"],
                "forced_submit_reason": d.get("forced_submit_reason") or "",
                "speed_anomaly": speed_anomaly,
                "event_breakdown": ev_counts.get(d["session_uid"], {}),
                "started_at": d.get("started_at"),
                "submitted_at": d.get("submitted_at"),
                "attempt_id": d.get("attempt_id"),
            }
        )

    return {
        "summary": summary,
        "sessions": sessions_out,
    }
