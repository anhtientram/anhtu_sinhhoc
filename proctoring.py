"""
Hệ thống Chống gian lận 4 tầng cho Chế độ Kiểm tra lấy điểm (Hệ thống ôn tập - Sinh học 12):
- Tầng 1: Giám sát rời màn hình, chuyển tab, chuyển trình duyệt/ứng dụng (window.blur), thoát Fullscreen, chia đôi màn hình; tự động thu bài khi vượt ngưỡng.
- Tầng 2: Khóa phiên đơn thiết bị (Single-Device Lock) & khóa truy cập Lý thuyết / Hệ thống kiến thức phía máy chủ khi đang kiểm tra.
- Tầng 3: Chấm điểm kín (hoãn công bố đáp án & lời giải cho đến khi GV mở), Watermark động mang SBD & Họ tên, Mã PIN phòng kiểm tra 6 số + khung giờ mở/đóng.
- Tầng 4: Nhật ký giám sát vi phạm chi tiết & phân loại độ tin cậy bài làm cho Giáo viên / Quản trị viên.
"""
import json
import random
import secrets
from datetime import timedelta
from typing import Dict, List, Optional, Tuple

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
    "auto_submitted": "Hệ thống tự động thu bài do vượt ngưỡng vi phạm",
}

# Các loại sự kiện tính vào bộ đếm vi phạm chính (rời màn hình / thiết bị thứ 2 / thoát fullscreen / chia đôi màn hình)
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
}


def generate_access_pin() -> str:
    """Sinh mã PIN phòng kiểm tra 6 chữ số ngẫu nhiên."""
    return f"{random.SystemRandom().randint(100000, 999999)}"


def ensure_proctor_schema(conn, existing_tables=None):
    """
    Tạo an toàn các bảng & cột chống gian lận 4 tầng cho cả SQLite và MySQL
    mà KHÔNG làm mất hay thay đổi dữ liệu hiện có.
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
        cur.execute("SHOW COLUMNS FROM student_review_sessions")
        cols = {str(r[0]).lower() for r in cur.fetchall()}
        alters = [
            ("exam_mode", "VARCHAR(24) NOT NULL DEFAULT 'practice'"),
            ("graded_exam_id", "INT NULL"),
            ("device_lock_token", "VARCHAR(191) NOT NULL DEFAULT ''"),
            ("violation_count", "INT NOT NULL DEFAULT 0"),
            ("total_away_seconds", "INT NOT NULL DEFAULT 0"),
            ("integrity_status", "VARCHAR(24) NOT NULL DEFAULT 'valid'"),
            ("forced_submit_reason", "VARCHAR(255) NOT NULL DEFAULT ''"),
        ]
        for cname, cdef in alters:
            if cname not in cols:
                cur.execute(f"ALTER TABLE student_review_sessions ADD COLUMN {cname} {cdef}")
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
            """
        )
        rows = cur.execute("PRAGMA table_info(student_review_sessions)").fetchall()
        cols = {str(r["name"] if hasattr(r, "keys") else r[1]).lower() for r in rows}
        alters = [
            ("exam_mode", "TEXT NOT NULL DEFAULT 'practice'"),
            ("graded_exam_id", "INTEGER"),
            ("device_lock_token", "TEXT NOT NULL DEFAULT ''"),
            ("violation_count", "INTEGER NOT NULL DEFAULT 0"),
            ("total_away_seconds", "INTEGER NOT NULL DEFAULT 0"),
            ("integrity_status", "TEXT NOT NULL DEFAULT 'valid'"),
            ("forced_submit_reason", "TEXT NOT NULL DEFAULT ''"),
        ]
        for cname, cdef in alters:
            if cname not in cols:
                cur.execute(f"ALTER TABLE student_review_sessions ADD COLUMN {cname} {cdef}")
        conn.commit()


def compute_integrity_status(
    violation_count: int,
    total_away_seconds: int,
    max_violations: int = 3,
    max_away_seconds: int = 15,
    forced_reason: str = "",
) -> str:
    """Phân loại độ tin cậy bài làm dựa trên số lần vi phạm và tổng thời gian rời màn hình."""
    if str(forced_reason or "").strip():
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


def _row_to_exam_dict(row: Dict, include_pin: bool = False, stats: Optional[Dict] = None) -> Dict:
    d = dict(row)
    pin = str(d.get("access_pin") or "").strip()
    now_dt = now_vn()
    opens_dt = parse_vn_datetime(d.get("opens_at")) if d.get("opens_at") else None
    closes_dt = parse_vn_datetime(d.get("closes_at")) if d.get("closes_at") else None

    window_state = "open"
    if not bool(d.get("is_active")):
        window_state = "closed"
    elif opens_dt and now_dt < opens_dt:
        window_state = "upcoming"
    elif closes_dt and now_dt > closes_dt:
        window_state = "expired"

    out = {
        "id": int(d["id"]),
        "exam_uid": d["exam_uid"],
        "title": d["title"],
        "topic_id": d["topic_id"],
        "lesson_id": d.get("lesson_id") or "",
        "lesson_label": d.get("lesson_label") or "Toàn chủ đề",
        "quiz_type": d.get("quiz_type") or "mcq",
        "mcq_count": int(d.get("mcq_count") or 20),
        "duration_minutes": int(d.get("duration_minutes") or 15),
        "has_pin": bool(pin),
        "opens_at": d.get("opens_at") or "",
        "closes_at": d.get("closes_at") or "",
        "window_state": window_state,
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


def list_graded_exams(
    conn,
    topic_id: str = "",
    active_only: bool = False,
    include_pin: bool = False,
    student_user_id: Optional[int] = None,
) -> List[Dict]:
    sql = "SELECT * FROM graded_review_exams WHERE 1=1"
    params: List = []
    if topic_id:
        sql += " AND topic_id = ?"
        params.append(topic_id)
    if active_only:
        sql += " AND is_active = 1"
    sql += " ORDER BY is_active DESC, id DESC"
    rows = conn.execute(sql, params).fetchall()

    # Thống kê số lượt nộp & cảnh báo theo từng phòng kiểm tra (chỉ cho GV/QTV)
    stats_map: Dict[int, Dict] = {}
    if include_pin and rows:
        sess_rows = conn.execute(
            """
            SELECT graded_exam_id, status, integrity_status
            FROM student_review_sessions
            WHERE graded_exam_id IS NOT NULL
            """
        ).fetchall()
        for sr in sess_rows:
            gid = int(sr["graded_exam_id"])
            st = stats_map.setdefault(
                gid, {"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0}
            )
            if sr["status"] == "in_progress":
                st["in_progress"] += 1
            elif sr["status"] == "submitted":
                st["submitted"] += 1
                ist = str(sr["integrity_status"] or "valid")
                if ist in ("flagged", "auto_submitted"):
                    st["flagged"] += 1
                elif ist == "warning":
                    st["warning"] += 1
                else:
                    st["valid"] += 1

    # Kiểm tra trạng thái đã nộp của học sinh hiện tại (nếu có)
    student_done_map: Dict[int, Dict] = {}
    if student_user_id and rows:
        my_rows = conn.execute(
            """
            SELECT graded_exam_id, session_uid, status, submitted_at, integrity_status
            FROM student_review_sessions
            WHERE user_id = ? AND graded_exam_id IS NOT NULL
            ORDER BY id DESC
            """,
            (int(student_user_id),),
        ).fetchall()
        for mr in my_rows:
            gid = int(mr["graded_exam_id"])
            if gid not in student_done_map:
                student_done_map[gid] = dict(mr)

    # Bổ sung tên chủ đề
    t_rows = conn.execute("SELECT id, title FROM topics").fetchall()
    t_map = {r["id"]: r["title"] for r in t_rows}

    out = []
    for r in rows:
        gid = int(r["id"])
        item = _row_to_exam_dict(dict(r), include_pin=include_pin, stats=stats_map.get(gid, {"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0}) if include_pin else None)
        item["topic_title"] = t_map.get(item["topic_id"], item["topic_id"])
        if student_user_id:
            my_info = student_done_map.get(gid)
            item["my_session_status"] = my_info["status"] if my_info else ""
            item["my_session_uid"] = my_info["session_uid"] if my_info else ""
            item["my_submitted_at"] = my_info["submitted_at"] if my_info else ""
        out.append(item)
    return out


def create_graded_exam(conn, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    topic_id = str(body.get("topic_id") or "").strip()
    if not topic_id:
        return 400, {"error": "Vui lòng chọn Chủ đề cho phòng kiểm tra lấy điểm."}

    t_row = conn.execute("SELECT id, title, content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
    if not t_row:
        return 404, {"error": "Không tìm thấy chủ đề đã chọn."}

    quiz_type = str(body.get("quiz_type") or "mcq").strip().lower()
    if quiz_type not in ("mcq", "true_false", "short_answer", "combined"):
        return 400, {"error": "Dạng đề kiểm tra không hợp lệ."}

    lesson_id = str(body.get("lesson_id") or "").strip() if quiz_type == "mcq" else ""
    lesson_label = "Toàn chủ đề"
    if quiz_type == "mcq" and lesson_id and lesson_id != "all":
        try:
            content = json.loads(t_row["content_json"] or "{}")
            ls = next((l for l in (content.get("lessons") or []) if l.get("id") == lesson_id), None)
            if ls:
                lesson_label = f"{ls.get('number', '')}: {ls.get('title', '')}".strip(": ")
            else:
                lesson_id = ""
        except Exception:
            lesson_id = ""
    else:
        lesson_id = ""

    mcq_count = 40 if (quiz_type == "mcq" and int(body.get("mcq_count") or 20) >= 40) else 20
    default_mins = 30 if (quiz_type == "mcq" and mcq_count == 40) else (15 if quiz_type == "mcq" else (50 if quiz_type == "combined" else 20))
    try:
        duration_minutes = max(3, min(180, int(body.get("duration_minutes") or default_mins)))
    except Exception:
        duration_minutes = default_mins

    type_titles = {
        "mcq": f"Kiểm tra Trắc nghiệm ({mcq_count} câu)",
        "true_false": "Kiểm tra Đúng / Sai",
        "short_answer": "Kiểm tra Trả lời ngắn",
        "combined": "Kiểm tra Tổng hợp 3 phần",
    }
    title = str(body.get("title") or "").strip() or f"{type_titles[quiz_type]} — {lesson_label}"

    use_pin = bool(body.get("use_pin", True))
    raw_pin = str(body.get("access_pin") or "").strip()
    if use_pin:
        access_pin = raw_pin if raw_pin else generate_access_pin()
    else:
        access_pin = ""

    opens_at = str(body.get("opens_at") or "").strip()
    closes_at = str(body.get("closes_at") or "").strip()
    window_minutes = int(body.get("window_minutes") or 0)
    if window_minutes > 0 and not closes_at:
        now_dt = now_vn()
        opens_at = opens_at or now_dt.isoformat(timespec="seconds")
        closes_at = (now_dt + timedelta(minutes=window_minutes)).isoformat(timespec="seconds")

    max_violations = max(1, min(10, int(body.get("max_violations") or 3)))
    max_away_seconds = max(5, min(300, int(body.get("max_away_seconds") or 15)))
    require_fullscreen = 1 if body.get("require_fullscreen", True) else 0
    auto_submit_on_limit = 1 if body.get("auto_submit_on_limit", True) else 0
    lock_single_device = 1 if body.get("lock_single_device", True) else 0
    lock_study_content = 1 if body.get("lock_study_content", True) else 0
    hide_answers_until_released = 1 if body.get("hide_answers_until_released", True) else 0
    show_score_immediately = 1 if body.get("show_score_immediately", True) else 0
    enable_watermark = 1 if body.get("enable_watermark", True) else 0

    exam_uid = f"gex_{secrets.token_hex(6)}"
    ts = now_iso()

    cur = conn.execute(
        """
        INSERT INTO graded_review_exams
        (exam_uid, title, topic_id, lesson_id, lesson_label, quiz_type, mcq_count, duration_minutes,
         access_pin, opens_at, closes_at, require_fullscreen, max_violations, max_away_seconds,
         auto_submit_on_limit, lock_single_device, lock_study_content,
         hide_answers_until_released, show_score_immediately, enable_watermark,
         answers_released, is_active, created_by, created_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)
        """,
        (
            exam_uid,
            title,
            topic_id,
            lesson_id,
            lesson_label,
            quiz_type,
            mcq_count,
            duration_minutes,
            access_pin,
            opens_at,
            closes_at,
            require_fullscreen,
            max_violations,
            max_away_seconds,
            auto_submit_on_limit,
            lock_single_device,
            lock_study_content,
            hide_answers_until_released,
            show_score_immediately,
            enable_watermark,
            int(staff_user["id"]),
            str(staff_user.get("full_name") or staff_user.get("username") or ""),
            ts,
            ts,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (cur.lastrowid,)).fetchone()
    exam_out = _row_to_exam_dict(dict(row), include_pin=True, stats={"in_progress": 0, "submitted": 0, "flagged": 0, "warning": 0, "valid": 0})
    exam_out["topic_title"] = t_row["title"]
    return 201, {
        "ok": True,
        "exam": exam_out,
        "message": f"Đã mở phòng kiểm tra lấy điểm '{title}'" + (f" (Mã PIN: {access_pin})." if access_pin else "."),
    }


def update_graded_exam(conn, exam_id: int, body: Dict) -> Tuple[int, Dict]:
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phòng kiểm tra lấy điểm."}

    d = dict(row)
    title = str(body.get("title") if "title" in body else d["title"]).strip() or d["title"]
    is_active = 1 if (body.get("is_active") if "is_active" in body else d["is_active"]) else 0
    answers_released = 1 if (body.get("answers_released") if "answers_released" in body else d["answers_released"]) else 0
    access_pin = d["access_pin"] or ""
    if body.get("regenerate_pin"):
        access_pin = generate_access_pin()
    elif "access_pin" in body:
        access_pin = str(body.get("access_pin") or "").strip()

    opens_at = str(body.get("opens_at") if "opens_at" in body else (d["opens_at"] or "")).strip()
    closes_at = str(body.get("closes_at") if "closes_at" in body else (d["closes_at"] or "")).strip()
    max_violations = max(1, min(10, int(body.get("max_violations") or d["max_violations"] or 3)))
    max_away_seconds = max(5, min(300, int(body.get("max_away_seconds") or d["max_away_seconds"] or 15)))
    require_fullscreen = 1 if (body.get("require_fullscreen") if "require_fullscreen" in body else d["require_fullscreen"]) else 0
    auto_submit_on_limit = 1 if (body.get("auto_submit_on_limit") if "auto_submit_on_limit" in body else d["auto_submit_on_limit"]) else 0
    lock_single_device = 1 if (body.get("lock_single_device") if "lock_single_device" in body else d["lock_single_device"]) else 0
    lock_study_content = 1 if (body.get("lock_study_content") if "lock_study_content" in body else d["lock_study_content"]) else 0
    hide_answers_until_released = 1 if (body.get("hide_answers_until_released") if "hide_answers_until_released" in body else d["hide_answers_until_released"]) else 0
    show_score_immediately = 1 if (body.get("show_score_immediately") if "show_score_immediately" in body else d["show_score_immediately"]) else 0
    enable_watermark = 1 if (body.get("enable_watermark") if "enable_watermark" in body else d["enable_watermark"]) else 0
    ts = now_iso()

    conn.execute(
        """
        UPDATE graded_review_exams
        SET title = ?, is_active = ?, answers_released = ?, access_pin = ?,
            opens_at = ?, closes_at = ?, require_fullscreen = ?, max_violations = ?,
            max_away_seconds = ?, auto_submit_on_limit = ?, lock_single_device = ?,
            lock_study_content = ?, hide_answers_until_released = ?,
            show_score_immediately = ?, enable_watermark = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            title,
            is_active,
            answers_released,
            access_pin,
            opens_at,
            closes_at,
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
    conn.commit()
    updated = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    return 200, {
        "ok": True,
        "exam": _row_to_exam_dict(dict(updated), include_pin=True),
        "message": "Đã cập nhật cài đặt phòng kiểm tra lấy điểm.",
    }


def delete_graded_exam(conn, exam_id: int) -> Tuple[int, Dict]:
    row = conn.execute("SELECT * FROM graded_review_exams WHERE id = ?", (int(exam_id),)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy phòng kiểm tra lấy điểm."}
    used = conn.execute(
        "SELECT COUNT(*) AS cnt FROM student_review_sessions WHERE graded_exam_id = ?",
        (int(exam_id),),
    ).fetchone()[0]
    if used > 0:
        conn.execute(
            "UPDATE graded_review_exams SET is_active = 0, updated_at = ? WHERE id = ?",
            (now_iso(), int(exam_id)),
        )
        conn.commit()
        return 200, {
            "ok": True,
            "archived": True,
            "message": f"Phòng kiểm tra đã có {used} bài làm của học sinh nên hệ thống đã ĐÓNG phòng và giữ nguyên dữ liệu điểm/nhật ký.",
        }
    conn.execute("DELETE FROM graded_review_exams WHERE id = ?", (int(exam_id),))
    conn.commit()
    return 200, {"ok": True, "deleted": True, "message": "Đã xoá phòng kiểm tra lấy điểm."}


def verify_graded_exam_entry(conn, exam_id: int, access_pin: str = "") -> Tuple[Optional[Dict], str, int]:
    """Kiểm tra điều kiện vào phòng kiểm tra (đang mở, đúng khung giờ, đúng mã PIN 6 số)."""
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return None, "Không tìm thấy phòng kiểm tra lấy điểm.", 404
    if not bool(exam.get("is_active")):
        return None, "Phòng kiểm tra lấy điểm hiện đã đóng.", 403

    now_dt = now_vn()
    if exam.get("opens_at"):
        op_dt = parse_vn_datetime(exam["opens_at"])
        if op_dt and now_dt < op_dt:
            return None, f"Phòng kiểm tra chưa đến giờ mở ({exam['opens_at']}).", 403
    if exam.get("closes_at"):
        cl_dt = parse_vn_datetime(exam["closes_at"])
        if cl_dt and now_dt > cl_dt:
            return None, "Phòng kiểm tra đã hết khung giờ cho phép vào thi.", 403

    req_pin = str(exam.get("access_pin") or "").strip()
    if req_pin and str(access_pin or "").strip() != req_pin:
        return None, "Mã phòng kiểm tra (PIN) chưa chính xác. Vui lòng kiểm tra lại với Giáo viên.", 403

    return exam, "", 200


def get_student_active_graded_lock(conn, user_id: int) -> Optional[Dict]:
    """
    Tầng 2: Kiểm tra học sinh có đang ở trong phiên Kiểm tra lấy điểm (`in_progress`) cần khóa nội dung/thiết bị không.
    """
    row = conn.execute(
        """
        SELECT s.session_uid, s.topic_id, s.expires_at, s.graded_exam_id, s.device_lock_token,
               s.violation_count, s.total_away_seconds,
               e.title AS exam_title, e.lock_single_device, e.lock_study_content,
               e.max_violations, e.max_away_seconds, e.auto_submit_on_limit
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
    Tầng 1 & 2: Ghi nhận sự kiện giám sát vào CSDL, cập nhật tổng số lần vi phạm & thời gian rời trang.
    Trả về cờ `should_auto_submit` nếu phiên kiểm tra vượt ngưỡng cấu hình.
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
    auto_limit = bool(exam["auto_submit_on_limit"]) if exam else False

    away_inc = max(0, min(3600, int(away_seconds or 0)))
    v_inc = 1 if ev in COUNTED_VIOLATION_TYPES else 0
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

    exceeded_count = new_v >= max_v
    exceeded_away = new_away >= max_away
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
        SET violation_count = ?, total_away_seconds = ?, integrity_status = ?, updated_at = ?
        WHERE session_uid = ? AND user_id = ?
        """,
        (new_v, new_away, integrity, ts, session_uid, int(user_id)),
    )
    conn.commit()

    return 200, {
        "ok": True,
        "event_type": ev,
        "violation_count": new_v,
        "total_away_seconds": new_away,
        "max_violations": max_v,
        "max_away_seconds": max_away,
        "integrity_status": integrity,
        "should_auto_submit": should_auto_submit,
        "forced_reason": forced_reason,
    }


def handle_student_login_during_graded_exam(
    conn, user_id: int, new_token: str, ip_addr: str = "", ua: str = ""
) -> Optional[Dict]:
    """
    Tầng 2: Khi học sinh đang trong phiên kiểm tra lấy điểm (lock_single_device=1) mà đăng nhập thêm
    từ trình duyệt hoặc thiết bị thứ 2:
    1. Ghi nhận ngay vi phạm 'multi_device' vào nhật ký giám sát.
    2. Thu hồi toàn bộ phiên đăng nhập cũ (chỉ giữ 1 phiên duy nhất — không cho 2 thiết bị chạy song song).
    3. Cập nhật device_lock_token sang phiên mới để thiết bị cũ bị đăng xuất tức thì.
    """
    lock = get_student_active_graded_lock(conn, user_id)
    if not lock or not lock.get("lock_single_device"):
        return None

    old_tok = lock.get("device_lock_token") or ""
    if old_tok and old_tok == new_token:
        return None

    detail = f"Phát hiện đăng nhập từ trình duyệt/thiết bị khác khi đang làm bài kiểm tra (IP: {ip_addr or 'N/A'})"
    _, res_ev = record_proctor_event(
        conn,
        user_id=int(user_id),
        session_uid=lock["session_uid"],
        event_type="multi_device",
        away_seconds=0,
        detail=detail,
    )
    # Thu hồi tất cả token cũ khác để 2 trình duyệt không bao giờ chạy song song
    enforce_single_device_for_session(conn, user_id=int(user_id), keep_token=new_token)
    conn.execute(
        "UPDATE student_review_sessions SET device_lock_token = ?, updated_at = ? WHERE session_uid = ?",
        (new_token, now_iso(), lock["session_uid"]),
    )
    conn.commit()
    return {
        "session_uid": lock["session_uid"],
        "event": res_ev,
    }


def get_session_proctor_timeline(conn, session_uid: str) -> Optional[Dict]:
    row = conn.execute(
        """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name,
               e.title AS exam_title, e.max_violations, e.max_away_seconds, e.access_pin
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
        events.append(ed)

    res_obj = {}
    try:
        res_obj = json.loads(d.get("result_json") or "{}")
    except Exception:
        res_obj = {}

    ist = str(d.get("integrity_status") or "valid")
    return {
        "session_uid": d["session_uid"],
        "exam_mode": d.get("exam_mode") or "practice",
        "graded_exam_id": d.get("graded_exam_id"),
        "exam_title": d.get("exam_title") or d.get("lesson_label") or "Hệ thống ôn tập",
        "username": d["username"],
        "full_name": d["full_name"],
        "class_name": d.get("class_name") or "",
        "school_name": d.get("school_name") or "",
        "topic_id": d["topic_id"],
        "quiz_type": d["quiz_type"],
        "status": d["status"],
        "question_count": int(d.get("question_count") or 0),
        "score": res_obj.get("score"),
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
    """
    Tầng 4: Báo cáo tổng hợp chống gian lận cho Giáo viên / Quản trị viên.
    Hiển thị toàn bộ bài làm thuộc Phòng kiểm tra lấy điểm (và mọi phiên có phát sinh vi phạm).
    """
    sql = """
        SELECT s.session_uid, s.user_id, s.topic_id, s.lesson_label, s.quiz_type,
               s.question_count, s.duration_seconds, s.max_score, s.status,
               s.result_json, s.started_at, s.submitted_at, s.attempt_id,
               s.exam_mode, s.graded_exam_id, s.violation_count, s.total_away_seconds,
               s.integrity_status, s.forced_submit_reason,
               u.username, u.full_name, u.class_name, u.school_name,
               e.title AS exam_title, e.max_violations, e.max_away_seconds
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
    sql += " ORDER BY s.id DESC LIMIT 300"

    rows = conn.execute(sql, params).fetchall()

    # Đếm số sự kiện chi tiết theo session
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

    summary = {"total": 0, "valid": 0, "warning": 0, "flagged": 0, "auto_submitted": 0, "in_progress": 0}
    sessions_out = []
    for r in rows:
        d = dict(r)
        res_obj = {}
        try:
            res_obj = json.loads(d.get("result_json") or "{}")
        except Exception:
            res_obj = {}

        ist = str(d.get("integrity_status") or "valid")
        q_cnt = max(1, int(d.get("question_count") or 1))
        actual_dur = int(res_obj.get("duration_seconds") or 0) if d["status"] == "submitted" else 0
        # Cảnh báo tốc độ bất thường: trung bình < 2 giây/câu nhưng đạt >= 8.0 điểm
        speed_anomaly = bool(
            d["status"] == "submitted"
            and actual_dur > 0
            and (actual_dur / q_cnt) < 2.0
            and float(res_obj.get("score") or 0) >= 8.0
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

        sessions_out.append({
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
            "exam_title": d.get("exam_title") or d.get("lesson_label") or "Ôn tập",
            "quiz_type": d["quiz_type"],
            "status": d["status"],
            "score": res_obj.get("score"),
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
        })

    return {
        "summary": summary,
        "sessions": sessions_out,
    }
