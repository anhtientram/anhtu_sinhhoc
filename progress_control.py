"""
Hệ thống KIỂM SOÁT TIẾN ĐỘ HỌC TẬP & KẾT QUẢ ÔN LUYỆN (Phía máy chủ):
1. Phân hệ 1 (Lý thuyết): lưu trạng thái đánh dấu từng đề mục (checkbox độc lập, cho phép đánh dấu & bỏ đánh dấu),
   lưu nháp & kết quả bài tập lý thuyết.
2. Phân hệ 2 (Hệ thống kiến thức): tự động lưu nháp & khôi phục tiến độ câu trả lời theo tài khoản.
3. Phân hệ 3 (Hệ thống ôn tập):
   - Sinh đề theo đúng cơ cấu mức độ nhận thức 50% Nhận biết : 30% Thông hiểu : 20% Vận dụng (tỷ lệ 5 : 3 : 2)
     với phương pháp làm tròn có kiểm soát (Largest Remainder) và tránh lặp nguyên vẹn đề vừa làm.
   - 4 dạng đề chuẩn:
       * MCQ (theo từng bài): 20 câu / 15 phút / thang 10 | 40 câu / 30 phút / thang 10
       * Đúng/Sai (toàn chủ đề): 4 câu / 20 phút / thang 10 (lũy tiến quy đổi thang 10)
       * Trả lời ngắn (toàn chủ đề): 10 câu / 20 phút / thang 10
       * Tổng hợp (toàn chủ đề): 18 MCQ + 4 Đ/S + 6 TLN = 28 câu / 50 phút / thang 10
   - Quản lý phiên làm bài bền vững (`student_review_sessions`): khôi phục khi thoát & đăng nhập lại,
     khóa tạo đề mới khi chưa nộp, chặn nộp thủ công nếu còn câu bỏ trống, tự nộp khi hết giờ,
     chấm điểm & phân tích kết quả theo Nhận biết / Thông hiểu / Vận dụng, đồng bộ Bảng Vinh Danh.
4. Dashboard "TIẾN ĐỘ HỌC TẬP CỦA TÔI" & Thống kê bài học có tỷ lệ trả lời sai cao cho Giáo viên.
"""
import json
import random
import re
import secrets
from datetime import timedelta
from typing import Dict, List, Optional, Tuple

from database import (
    IS_MYSQL,
    build_curriculum_catalog,
    build_student_learning_report,
    now_iso,
    now_vn,
    parse_vn_datetime,
    upsert_lesson_progress,
    upsert_theory_read,
)
from honor_board import (
    BADGE_BY_CODE,
    award_badge_for_quiz_attempt,
    record_daily_learning_activity,
)
from proctoring import (
    compute_integrity_status,
    enforce_single_device_for_session,
    get_graded_exam_by_id,
    verify_graded_exam_entry,
)

LEVEL_KEYS = ("nhan_biet", "thong_hieu", "van_dung")
LEVEL_LABELS = {
    "nhan_biet": "Nhận biết",
    "thong_hieu": "Thông hiểu",
    "van_dung": "Vận dụng",
}


# ================== PHÂN BỔ MỨC ĐỘ 5 : 3 : 2 CÓ KIỂM SOÁT ==================
def allocate_532_counts(total: int) -> Dict[str, int]:
    """
    Phân bổ chính xác tổng số `total` theo tỷ lệ 50% Nhận biết : 30% Thông hiểu : 20% Vận dụng.
    Dùng phương pháp phần dư lớn nhất (Largest Remainder) để tổng luôn chính xác bằng `total`.
    VD:
      - 10 -> {nhan_biet: 5, thong_hieu: 3, van_dung: 2}
      - 20 -> {nhan_biet: 10, thong_hieu: 6, van_dung: 4}
      - 40 -> {nhan_biet: 20, thong_hieu: 12, van_dung: 8}
      - 4  -> {nhan_biet: 2, thong_hieu: 1, van_dung: 1}
    """
    n = max(0, int(total or 0))
    if n == 0:
        return {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0}
    raw = {
        "nhan_biet": n * 0.5,
        "thong_hieu": n * 0.3,
        "van_dung": n * 0.2,
    }
    floored = {k: int(v) for k, v in raw.items()}
    rem = n - sum(floored.values())
    order = sorted(LEVEL_KEYS, key=lambda k: (raw[k] - floored[k], raw[k]), reverse=True)
    for k in order:
        if rem <= 0:
            break
        floored[k] += 1
        rem -= 1
    return floored


def _normalize_level(raw_lv: str) -> str:
    lv = str(raw_lv or "").strip().lower()
    if lv in LEVEL_KEYS:
        return lv
    return "thong_hieu"


def _normalize_short_answer(val: str) -> str:
    s = str(val or "").strip().lower()
    s = re.sub(r"\s+", "", s).replace(",", ".")
    if s.endswith("%"):
        s = s[:-1]
    if not s:
        return ""
    if re.match(r"^-?\d+(\.\d+)?$", s):
        try:
            f = float(s)
            return str(int(f)) if f.is_integer() else str(f)
        except Exception:
            pass
    return s


def _tf_progressive_ratio(right_stmts: int, total_stmts: int) -> float:
    """Tỷ lệ điểm lũy tiến chuẩn Bộ GD&ĐT cho câu Đúng/Sai (1 ý: 10%, 2 ý: 25%, 3 ý: 50%, 4 ý: 100%)."""
    if total_stmts <= 0:
        return 0.0
    if total_stmts == 4:
        return {0: 0.0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0}.get(int(right_stmts), 0.0)
    if right_stmts >= total_stmts:
        return 1.0
    return round(float(right_stmts) / float(total_stmts), 4)


def _select_questions_by_532(
    pool: List[Dict],
    target_count: int,
    prev_ids: set,
    target_levels: Optional[Dict[str, int]] = None,
) -> List[Dict]:
    """
    Chọn `target_count` câu hỏi từ `pool` tuân thủ chặt tỷ lệ 5 : 3 : 2 (Nhận biết : Thông hiểu : Vận dụng),
    đồng thời ưu tiên các câu KHÔNG nằm trong `prev_ids` (đề vừa làm trước đó) để không lặp nguyên vẹn đề cũ.
    """
    if not pool or target_count <= 0:
        return []

    actual_n = min(target_count, len(pool))
    targets = target_levels if target_levels is not None else allocate_532_counts(actual_n)
    # Chuẩn hóa lại targets nếu actual_n < sum(targets)
    if sum(targets.values()) != actual_n:
        targets = allocate_532_counts(actual_n)

    buckets: Dict[str, List[Dict]] = {k: [] for k in LEVEL_KEYS}
    for q in pool:
        lv = _normalize_level(q.get("cognitive_level"))
        buckets[lv].append(q)

    def _prioritized_shuffle(items: List[Dict]) -> List[Dict]:
        fresh = [x for x in items if str(x.get("id")) not in prev_ids]
        reused = [x for x in items if str(x.get("id")) in prev_ids]
        random.shuffle(fresh)
        random.shuffle(reused)
        return fresh + reused

    picked: List[Dict] = []
    picked_ids = set()
    leftovers: List[Dict] = []

    for lv in LEVEL_KEYS:
        ordered = _prioritized_shuffle(buckets[lv])
        want = targets.get(lv, 0)
        take = ordered[:want]
        for q in take:
            picked.append(q)
            picked_ids.add(str(q.get("id")))
        leftovers.extend(ordered[want:])

    # Nếu một mức độ trong ngân hàng chưa đủ câu, bù có kiểm soát từ mức độ còn dư (ưu tiên câu mới)
    if len(picked) < actual_n and leftovers:
        rem_fresh = [x for x in leftovers if str(x.get("id")) not in prev_ids and str(x.get("id")) not in picked_ids]
        rem_reused = [x for x in leftovers if str(x.get("id")) in prev_ids and str(x.get("id")) not in picked_ids]
        random.shuffle(rem_fresh)
        random.shuffle(rem_reused)
        for q in (rem_fresh + rem_reused):
            if len(picked) >= actual_n:
                break
            picked.append(q)
            picked_ids.add(str(q.get("id")))

    random.shuffle(picked)
    return picked


def _prepare_mcq_option_order(q: Dict) -> List[int]:
    """Trộn thứ tự phương án A/B/C/D (giữ nguyên nếu có 'Cả A và B' / 'Tất cả đều đúng')."""
    opts = q.get("options") or []
    indices = list(range(len(opts)))
    if len(opts) < 2:
        return indices
    if any(re.search(r"(cả\s*[a-d]|tất\s*cả\s*(?:các|đều))", str(o or ""), re.IGNORECASE) for o in opts):
        return indices
    random.shuffle(indices)
    return indices


def _assign_tf_statement_levels(stmts: List[Dict], q_level: str) -> List[str]:
    """
    Gắn mức độ nhận thức cho từng ý a, b, c, d trong câu Đúng/Sai nếu ngân hàng chưa gắn riêng từng ý,
    bảo đảm 4 ý phân bổ cân đối quanh mức độ câu hỏi theo chuẩn 5 : 3 : 2 (2 NB, 1 TH, 1 VD).
    """
    out = []
    default_pattern = ["nhan_biet", "nhan_biet", "thong_hieu", "van_dung"]
    if q_level == "van_dung":
        default_pattern = ["nhan_biet", "thong_hieu", "thong_hieu", "van_dung"]
    elif q_level == "nhan_biet":
        default_pattern = ["nhan_biet", "nhan_biet", "nhan_biet", "thong_hieu"]
    for i, st in enumerate(stmts):
        st_lv = st.get("cognitive_level")
        if st_lv in LEVEL_KEYS:
            out.append(st_lv)
        else:
            out.append(default_pattern[i % len(default_pattern)])
    return out


# ================== LÝ THUYẾT: ĐÁNH DẤU ĐỀ MỤC & TIẾN ĐỘ BÀI ==================
def toggle_theory_section_status(
    conn,
    user_id: int,
    topic_id: str,
    lesson_id: str,
    section_key: str,
    section_heading: str,
    completed: bool,
    total_sections: int = 0,
    lesson_number: str = "",
    lesson_title: str = "",
) -> Dict:
    """
    Đánh dấu hoặc bỏ đánh dấu 1 đề mục lý thuyết độc lập.
    Tự động cập nhật trạng thái hoàn thành toàn bài (`lesson_progress.completed`) khi đạt 100% đề mục.
    """
    ts = now_iso()
    upsert_theory_read(
        conn,
        user_id=user_id,
        topic_id=topic_id,
        lesson_id=lesson_id,
        lesson_number=lesson_number,
        lesson_title=lesson_title,
        section_key=section_key,
        section_heading=section_heading or section_key,
        duration_delta=5 if completed else 0,
        completed=1 if completed else 0,
        ts=ts,
        explicit_toggle=True,
    )

    # Đếm lại số đề mục đã hoàn thành của bài này
    done_rows = conn.execute(
        """
        SELECT section_key FROM student_theory_reads
        WHERE user_id = ? AND topic_id = ? AND lesson_id = ? AND completed = 1
        """,
        (user_id, topic_id, lesson_id),
    ).fetchall()
    done_keys = [r["section_key"] for r in done_rows]

    # Xác định tổng số đề mục thực tế từ CSDL nếu client không gửi hoặc cần xác thực
    actual_total = max(0, int(total_sections or 0))
    tp_row = conn.execute("SELECT content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
    if tp_row:
        try:
            tp_content = json.loads(tp_row["content_json"])
            ls_obj = next((l for l in (tp_content.get("lessons") or []) if l.get("id") == lesson_id), None)
            if ls_obj:
                actual_total = len(ls_obj.get("sections") or [])
        except Exception:
            pass

    lesson_done = 1 if (actual_total > 0 and len(done_keys) >= actual_total) else 0
    upsert_lesson_progress(conn, user_id, topic_id, lesson_id, lesson_done, len(done_keys), ts)
    conn.commit()

    pct = round((len(done_keys) * 100.0) / actual_total, 1) if actual_total > 0 else 0.0
    return {
        "ok": True,
        "topic_id": topic_id,
        "lesson_id": lesson_id,
        "section_key": section_key,
        "completed": bool(completed),
        "done_section_keys": done_keys,
        "studied_sections": len(done_keys),
        "total_sections": actual_total,
        "theory_pct": pct,
        "lesson_completed": bool(lesson_done),
    }


def get_user_theory_section_states(conn, user_id: int) -> Dict:
    """Trả về toàn bộ trạng thái các đề mục lý thuyết đã đánh dấu của học sinh (để khôi phục sau khi đăng nhập lại)."""
    rows = conn.execute(
        """
        SELECT topic_id, lesson_id, section_key, completed, last_viewed_at
        FROM student_theory_reads
        WHERE user_id = ?
        """,
        (user_id,),
    ).fetchall()
    by_lesson: Dict[str, Dict[str, bool]] = {}
    for r in rows:
        by_lesson.setdefault(r["lesson_id"], {})[r["section_key"]] = bool(r["completed"])

    ex_rows = conn.execute(
        """
        SELECT topic_id, source_tab, lesson_label, unit_id, unit_title,
               correct_count, answered_count, total_items, accuracy_pct, best_accuracy_pct, updated_at
        FROM student_exercise_records
        WHERE user_id = ?
        """,
        (user_id,),
    ).fetchall()
    return {
        "sections_by_lesson": by_lesson,
        "exercise_records": [dict(r) for r in ex_rows],
    }


# ================== LƯU NHÁP & KHÔI PHỤC BÀI TẬP LÝ THUYẾT / HTKT ==================
def save_exercise_draft(
    conn,
    user_id: int,
    topic_id: str,
    source_tab: str,
    scope_key: str,
    answers: Dict,
    checked_units: List[str],
) -> Dict:
    ts = now_iso()
    ans_json = json.dumps(answers if isinstance(answers, dict) else {}, ensure_ascii=False)
    chk_json = json.dumps(checked_units if isinstance(checked_units, list) else [], ensure_ascii=False)
    tab = "knowledge" if source_tab == "knowledge" else "theory"

    if IS_MYSQL:
        conn.execute(
            """
            INSERT INTO student_exercise_drafts
            (user_id, topic_id, source_tab, scope_key, answers_json, checked_units_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                answers_json = VALUES(answers_json),
                checked_units_json = VALUES(checked_units_json),
                updated_at = VALUES(updated_at)
            """,
            (user_id, topic_id[:120], tab, scope_key[:160], ans_json, chk_json, ts),
        )
    else:
        conn.execute(
            """
            INSERT INTO student_exercise_drafts
            (user_id, topic_id, source_tab, scope_key, answers_json, checked_units_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, topic_id, source_tab, scope_key) DO UPDATE SET
                answers_json = excluded.answers_json,
                checked_units_json = excluded.checked_units_json,
                updated_at = excluded.updated_at
            """,
            (user_id, topic_id[:120], tab, scope_key[:160], ans_json, chk_json, ts),
        )
    conn.commit()
    return {"ok": True, "updated_at": ts}


def get_user_exercise_drafts(conn, user_id: int, topic_id: str = "") -> Dict:
    if topic_id:
        rows = conn.execute(
            "SELECT topic_id, source_tab, scope_key, answers_json, checked_units_json, updated_at FROM student_exercise_drafts WHERE user_id = ? AND topic_id = ?",
            (user_id, topic_id),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT topic_id, source_tab, scope_key, answers_json, checked_units_json, updated_at FROM student_exercise_drafts WHERE user_id = ?",
            (user_id,),
        ).fetchall()

    merged_answers = {}
    merged_checked = []
    drafts = []
    for r in rows:
        try:
            a = json.loads(r["answers_json"] or "{}")
        except Exception:
            a = {}
        try:
            c = json.loads(r["checked_units_json"] or "[]")
        except Exception:
            c = []
        if isinstance(a, dict):
            merged_answers.update(a)
        if isinstance(c, list):
            for u in c:
                if u not in merged_checked:
                    merged_checked.append(u)
        drafts.append(
            {
                "topic_id": r["topic_id"],
                "source_tab": r["source_tab"],
                "scope_key": r["scope_key"],
                "answers": a,
                "checked_units": c,
                "updated_at": r["updated_at"],
            }
        )
    return {
        "answers": merged_answers,
        "checked_units": merged_checked,
        "drafts": drafts,
    }


# ================== PHÂN HỆ 3: PHIÊN LÀM BÀI ÔN TẬP BỀN VỮNG (5:3:2, ĐỒNG HỒ, KHÓA ĐỀ MỚI) ==================
def _load_topic_content(conn, topic_id: str) -> Optional[Dict]:
    row = conn.execute("SELECT content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
    if not row:
        return None
    try:
        return json.loads(row["content_json"])
    except Exception:
        return None


def _build_session_client_view(
    sess_row: Dict,
    topic_content: Optional[Dict],
    conn=None,
    is_staff: bool = False,
) -> Dict:
    """
    Chuyển bản ghi `student_review_sessions` thành payload trả cho trình duyệt.
    CHỐNG GIAN LẬN:
    - Khi `status == 'in_progress'`, tuyệt đối KHÔNG gửi đáp án đúng / lời giải về trình duyệt!
    - Khi ở Chế độ Kiểm tra lấy điểm (`exam_mode == 'graded'`) có bật `hide_answers_until_released`
      và Giáo viên chưa mở công bố (`answers_released == 0`), tiếp tục ẨN đáp án & lời giải sau khi nộp!
    """
    q_spec = json.loads(sess_row["questions_json"] or "{}")
    answers = json.loads(sess_row["answers_json"] or "{}")
    result = json.loads(sess_row["result_json"] or "{}") if sess_row["status"] == "submitted" else None

    exam_mode = str(sess_row.get("exam_mode") or "practice")
    graded_exam_id = sess_row.get("graded_exam_id")
    graded_exam = get_graded_exam_by_id(conn, graded_exam_id) if (conn is not None and graded_exam_id) else None

    hide_answers = bool(
        exam_mode == "graded"
        and graded_exam
        and bool(graded_exam.get("hide_answers_until_released", 1))
        and not bool(graded_exam.get("answers_released", 0))
        and not is_staff
    )
    hide_score = bool(
        exam_mode == "graded"
        and graded_exam
        and not bool(graded_exam.get("show_score_immediately", 1))
        and not bool(graded_exam.get("answers_released", 0))
        and not is_staff
    )

    review = (topic_content or {}).get("review") or {}
    mcq_map = {str(q.get("id")): q for q in (review.get("mcq") or []) if isinstance(q, dict)}
    tf_map = {str(q.get("id")): q for q in (review.get("true_false") or []) if isinstance(q, dict)}
    sa_map = {str(q.get("id")): q for q in (review.get("short_answer") or []) if isinstance(q, dict)}

    reveal_keys = (sess_row["status"] == "submitted") and (not hide_answers)

    mcq_out = []
    for item in (q_spec.get("mcq") or []):
        qid = str(item.get("id"))
        src = mcq_map.get(qid)
        if not src:
            continue
        raw_opts = src.get("options") or []
        order = item.get("option_order") or list(range(len(raw_opts)))
        disp_opts = [raw_opts[i] for i in order if 0 <= i < len(raw_opts)]
        q_obj = {
            "id": qid,
            "lesson": src.get("lesson", ""),
            "cognitive_level": _normalize_level(src.get("cognitive_level")),
            "question": src.get("question", ""),
            "images": src.get("images") or [],
            "image_sizes": src.get("image_sizes") or [],
            "tables": src.get("tables") or [],
            "table_merges": src.get("table_merges") or [],
            "options": disp_opts,
            "points": item.get("points", 0.25),
        }
        if reveal_keys:
            orig_corr = src.get("correct_index")
            disp_corr = order.index(orig_corr) if (orig_corr in order) else None
            q_obj["correct_index"] = disp_corr
            q_obj["explanation"] = src.get("explanation", "")
        mcq_out.append(q_obj)

    tf_out = []
    for item in (q_spec.get("true_false") or []):
        qid = str(item.get("id"))
        src = tf_map.get(qid)
        if not src:
            continue
        raw_stmts = src.get("statements") or []
        st_levels = item.get("statement_levels") or _assign_tf_statement_levels(raw_stmts, _normalize_level(src.get("cognitive_level")))
        stmts_out = []
        for idx_s, st in enumerate(raw_stmts):
            so = {
                "key": st.get("key") or chr(97 + idx_s),
                "text": st.get("text", ""),
                "cognitive_level": st_levels[idx_s] if idx_s < len(st_levels) else "thong_hieu",
            }
            if reveal_keys:
                so["answer"] = st.get("answer")
                so["explanation"] = st.get("explanation", "")
            stmts_out.append(so)
        q_obj = {
            "id": qid,
            "lesson": src.get("lesson", ""),
            "cognitive_level": _normalize_level(src.get("cognitive_level")),
            "stem": src.get("stem") or src.get("question") or "",
            "images": src.get("images") or [],
            "image_sizes": src.get("image_sizes") or [],
            "tables": src.get("tables") or [],
            "table_merges": src.get("table_merges") or [],
            "statements": stmts_out,
            "points": item.get("points", 1.0),
        }
        if reveal_keys:
            q_obj["explanation"] = src.get("explanation", "")
        tf_out.append(q_obj)

    sa_out = []
    for item in (q_spec.get("short_answer") or []):
        qid = str(item.get("id"))
        src = sa_map.get(qid)
        if not src:
            continue
        q_obj = {
            "id": qid,
            "lesson": src.get("lesson", ""),
            "cognitive_level": _normalize_level(src.get("cognitive_level")),
            "question": src.get("question", ""),
            "images": src.get("images") or [],
            "image_sizes": src.get("image_sizes") or [],
            "tables": src.get("tables") or [],
            "table_merges": src.get("table_merges") or [],
            "points": item.get("points", 1.0),
        }
        if reveal_keys:
            q_obj["accepted_answers"] = src.get("accepted_answers") or src.get("accepted") or []
            q_obj["explanation"] = src.get("explanation", "")
        sa_out.append(q_obj)

    now_dt = now_vn()
    exp_dt = parse_vn_datetime(sess_row["expires_at"]) or now_dt
    remaining_sec = max(0, int((exp_dt - now_dt).total_seconds())) if sess_row["status"] == "in_progress" else 0

    client_result = result
    if isinstance(result, dict) and hide_score:
        client_result = {
            "score_hidden": True,
            "duration_seconds": result.get("duration_seconds", 0),
            "auto_timeout": bool(result.get("auto_timeout")),
            "forced_submit_reason": sess_row.get("forced_submit_reason") or result.get("forced_submit_reason") or "",
            "proctoring": result.get("proctoring") or {},
        }

    proctor_policy = None
    if exam_mode == "graded" and graded_exam:
        proctor_policy = {
            "exam_id": int(graded_exam["id"]),
            "exam_title": graded_exam["title"],
            "require_fullscreen": bool(graded_exam.get("require_fullscreen", 1)),
            "max_violations": int(graded_exam.get("max_violations") or 3),
            "max_away_seconds": int(graded_exam.get("max_away_seconds") or 15),
            "auto_submit_on_limit": bool(graded_exam.get("auto_submit_on_limit", 1)),
            "lock_single_device": bool(graded_exam.get("lock_single_device", 1)),
            "lock_study_content": bool(graded_exam.get("lock_study_content", 1)),
            "hide_answers_until_released": bool(graded_exam.get("hide_answers_until_released", 1)),
            "show_score_immediately": bool(graded_exam.get("show_score_immediately", 1)),
            "enable_watermark": bool(graded_exam.get("enable_watermark", 1)),
            "answers_released": bool(graded_exam.get("answers_released", 0)),
        }

    return {
        "session_uid": sess_row["session_uid"],
        "topic_id": sess_row["topic_id"],
        "lesson_id": sess_row["lesson_id"] or "",
        "lesson_label": sess_row["lesson_label"] or "Toàn chủ đề",
        "quiz_type": sess_row["quiz_type"],
        "question_count": sess_row["question_count"],
        "duration_seconds": sess_row["duration_seconds"],
        "remaining_seconds": remaining_sec,
        "max_score": float(sess_row["max_score"] or 10.0),
        "status": sess_row["status"],
        "exam_mode": exam_mode,
        "graded_exam_id": int(graded_exam_id) if graded_exam_id else None,
        "violation_count": int(sess_row.get("violation_count") or 0),
        "total_away_seconds": int(sess_row.get("total_away_seconds") or 0),
        "integrity_status": str(sess_row.get("integrity_status") or "valid"),
        "forced_submit_reason": str(sess_row.get("forced_submit_reason") or ""),
        "answers_hidden": hide_answers,
        "score_hidden": hide_score,
        "proctor_policy": proctor_policy,
        "level_distribution": q_spec.get("level_distribution") or {},
        "questions": {
            "mcq": mcq_out,
            "true_false": tf_out,
            "short_answer": sa_out,
        },
        "answers": {
            "mcq": answers.get("mcq") or {},
            "true_false": answers.get("true_false") or {},
            "short_answer": answers.get("short_answer") or {},
        },
        "started_at": sess_row["started_at"],
        "expires_at": sess_row["expires_at"],
        "submitted_at": sess_row["submitted_at"],
        "attempt_id": sess_row["attempt_id"],
        "result": client_result,
    }


def _extract_prev_question_ids(conn, user_id: int, topic_id: str, quiz_type: str, lesson_id: str = "") -> set:
    """Lấy tập mã câu hỏi của đề gần nhất để tránh lặp nguyên vẹn đề vừa làm."""
    row = conn.execute(
        """
        SELECT questions_json FROM student_review_sessions
        WHERE user_id = ? AND topic_id = ? AND quiz_type = ? AND lesson_id = ? AND status = 'submitted'
        ORDER BY id DESC LIMIT 1
        """,
        (user_id, topic_id, quiz_type, lesson_id or ""),
    ).fetchone()
    if not row:
        return set()
    try:
        qs = json.loads(row["questions_json"] or "{}")
    except Exception:
        return set()
    ids = set()
    for part in ("mcq", "true_false", "short_answer"):
        for it in (qs.get(part) or []):
            if isinstance(it, dict) and it.get("id"):
                ids.add(str(it["id"]))
    return ids


def get_active_review_session(conn, user_id: int, topic_id: str = "", is_staff: bool = False) -> Optional[Dict]:
    """
    Tìm phiên ôn tập đang mở (`status = 'in_progress'`) của học sinh để tự động khôi phục khi quay lại.
    Nếu phiên đã quá thời gian quy định (`now >= expires_at`), tự động chấm & nộp bài ngay lập tức!
    """
    if topic_id:
        row = conn.execute(
            """
            SELECT * FROM student_review_sessions
            WHERE user_id = ? AND topic_id = ? AND status = 'in_progress'
            ORDER BY id DESC LIMIT 1
            """,
            (user_id, topic_id),
        ).fetchone()
    else:
        row = conn.execute(
            """
            SELECT * FROM student_review_sessions
            WHERE user_id = ? AND status = 'in_progress'
            ORDER BY id DESC LIMIT 1
            """,
            (user_id,),
        ).fetchone()
    if not row:
        return None

    exp_dt = parse_vn_datetime(row["expires_at"])
    if exp_dt and now_vn() >= exp_dt:
        # Hết giờ khi học sinh thoát app -> tự động nộp bài và trả trạng thái đã nộp
        sub = submit_review_session(
            conn, user_id, row["session_uid"], answers_override=None, auto_timeout=True, is_staff=is_staff
        )
        return sub.get("session")

    tp_content = _load_topic_content(conn, row["topic_id"])
    return _build_session_client_view(dict(row), tp_content, conn=conn, is_staff=is_staff)


def get_review_session_by_uid(conn, user_id: int, session_uid: str, is_staff: bool = False) -> Optional[Dict]:
    """Lấy lại một phiên làm bài cụ thể (cho phép HS xem lại kết quả / đáp án sau khi GV công bố)."""
    if is_staff:
        row = conn.execute(
            "SELECT * FROM student_review_sessions WHERE session_uid = ?",
            (session_uid,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT * FROM student_review_sessions WHERE session_uid = ? AND user_id = ?",
            (session_uid, user_id),
        ).fetchone()
    if not row:
        return None
    tp_content = _load_topic_content(conn, row["topic_id"])
    return _build_session_client_view(dict(row), tp_content, conn=conn, is_staff=is_staff)


def start_review_session(
    conn,
    user_id: int,
    topic_id: str,
    quiz_type: str,
    lesson_id: str = "",
    mcq_count: int = 20,
    graded_exam_id: Optional[int] = None,
    access_pin: str = "",
    device_lock_token: str = "",
    is_staff: bool = False,
) -> Tuple[int, Dict]:
    """
    Tạo phiên làm bài ôn tập mới theo đúng quy định 4 dạng & cơ cấu 5 : 3 : 2.
    Hỗ trợ Chế độ Kiểm tra lấy điểm (`graded_exam_id`) tích hợp Chống gian lận 4 tầng:
    - BẮT BUỘC: Nếu học sinh đang có lượt làm bài chưa nộp (`in_progress`) cho hệ thống,
      KHÔNG cho phép mở lượt làm mới (trả mã 409 kèm `active_session` để khôi phục làm tiếp!).
    """
    graded_exam = None
    exam_mode = "practice"
    override_duration_sec = None

    if graded_exam_id:
        graded_exam, err_msg, err_code = verify_graded_exam_entry(conn, int(graded_exam_id), access_pin)
        if not graded_exam:
            return err_code, {"error": err_msg}
        # Mỗi học sinh chỉ làm 1 lần cho mỗi Phòng kiểm tra lấy điểm
        if not is_staff:
            prev_sub = conn.execute(
                """
                SELECT session_uid FROM student_review_sessions
                WHERE user_id = ? AND graded_exam_id = ? AND status = 'submitted'
                ORDER BY id DESC LIMIT 1
                """,
                (user_id, int(graded_exam["id"])),
            ).fetchone()
            if prev_sub:
                return 409, {
                    "error": "Bạn đã hoàn thành bài kiểm tra lấy điểm này rồi. Bạn có thể bấm 'Xem lại bài đã nộp' để kiểm tra kết quả.",
                    "submitted_session_uid": prev_sub["session_uid"],
                }
        exam_mode = "graded"
        topic_id = graded_exam["topic_id"]
        quiz_type = graded_exam["quiz_type"]
        lesson_id = graded_exam.get("lesson_id") or ""
        mcq_count = int(graded_exam.get("mcq_count") or 20)
        override_duration_sec = max(180, int(graded_exam.get("duration_minutes") or 15) * 60)

    qtype = str(quiz_type or "mcq").strip().lower()
    if qtype not in ("mcq", "true_false", "short_answer", "combined"):
        return 400, {"error": "Dạng đề ôn tập không hợp lệ."}

    # Kiểm tra lượt làm bài chưa nộp
    existing = conn.execute(
        """
        SELECT * FROM student_review_sessions
        WHERE user_id = ? AND status = 'in_progress'
        ORDER BY id DESC LIMIT 1
        """,
        (user_id,),
    ).fetchone()
    if existing:
        exp_dt = parse_vn_datetime(existing["expires_at"])
        if exp_dt and now_vn() >= exp_dt:
            submit_review_session(
                conn, user_id, existing["session_uid"], answers_override=None, auto_timeout=True, is_staff=is_staff
            )
        else:
            tp_ex = _load_topic_content(conn, existing["topic_id"])
            return 409, {
                "error": "Bạn đang có một bài ôn tập chưa nộp. Vui lòng hoàn thành và nộp bài hiện tại trước khi tạo đề mới.",
                "active_session": _build_session_client_view(dict(existing), tp_ex, conn=conn, is_staff=is_staff),
            }

    tp_content = _load_topic_content(conn, topic_id)
    if not tp_content:
        return 404, {"error": "Không tìm thấy chủ đề."}

    review = tp_content.get("review") or {}
    lessons = tp_content.get("lessons") or []

    # Lọc câu hỏi có đáp án sẵn sàng để chấm tự động chính xác
    def _ready_mcq(q):
        return q.get("answer_key_ready") is not False and q.get("correct_index") is not None

    def _ready_tf(q):
        stmts = q.get("statements") or []
        return q.get("answer_key_ready") is not False and len(stmts) > 0 and all(s.get("answer") is not None for s in stmts)

    def _ready_sa(q):
        acc = q.get("accepted_answers") or q.get("accepted") or []
        return q.get("answer_key_ready") is not False and len(acc) > 0

    mcq_all = [q for q in (review.get("mcq") or []) if isinstance(q, dict) and _ready_mcq(q)]
    tf_all = [q for q in (review.get("true_false") or []) if isinstance(q, dict) and _ready_tf(q)]
    sa_all = [q for q in (review.get("short_answer") or []) if isinstance(q, dict) and _ready_sa(q)]

    scope_lesson_id = ""
    scope_label = "Toàn chủ đề"
    selected_mcq: List[Dict] = []
    selected_tf: List[Dict] = []
    selected_sa: List[Dict] = []
    duration_sec = 900
    max_score = 10.0

    if qtype == "mcq":
        req_count = 40 if int(mcq_count or 20) >= 40 else 20
        duration_sec = 1800 if req_count == 40 else 900  # 30 phút / 15 phút
        if lesson_id and lesson_id != "all":
            ls_obj = next((l for l in lessons if l.get("id") == lesson_id), None)
            if not ls_obj:
                return 400, {"error": "Vui lòng chọn một bài học hợp lệ trong chủ đề."}
            scope_lesson_id = ls_obj["id"]
            scope_label = f"{ls_obj.get('number', '')}: {ls_obj.get('title', '')}".strip(": ")
            mcq_pool = [
                q for q in mcq_all
                if q.get("lesson_id") == scope_lesson_id or q.get("lesson") == ls_obj.get("number")
            ]
        else:
            mcq_pool = mcq_all
        if not mcq_pool:
            return 400, {"error": "Bài học này chưa có đủ câu hỏi trắc nghiệm có đáp án để sinh đề."}
        prev_ids = _extract_prev_question_ids(conn, user_id, topic_id, qtype, scope_lesson_id)
        selected_mcq = _select_questions_by_532(mcq_pool, req_count, prev_ids)

    elif qtype == "true_false":
        # Mặc định 4 câu, 20 phút, toàn chủ đề, thang 10
        duration_sec = 1200
        if not tf_all:
            return 400, {"error": "Chủ đề này chưa có câu hỏi Đúng/Sai có đáp án để sinh đề."}
        prev_ids = _extract_prev_question_ids(conn, user_id, topic_id, qtype, "")
        selected_tf = _select_questions_by_532(tf_all, 4, prev_ids)

    elif qtype == "short_answer":
        # Mặc định 10 câu (5 NB - 3 TH - 2 VD), 20 phút, toàn chủ đề, thang 10
        duration_sec = 1200
        if not sa_all:
            return 400, {"error": "Chủ đề này chưa có câu hỏi Trả lời ngắn có đáp án để sinh đề."}
        prev_ids = _extract_prev_question_ids(conn, user_id, topic_id, qtype, "")
        selected_sa = _select_questions_by_532(sa_all, 10, prev_ids)

    else:
        # Đề tổng hợp cố định: 18 MCQ + 4 Đ/S + 6 TLN = 28 câu, 50 phút, thang 10
        duration_sec = 3000
        prev_ids = _extract_prev_question_ids(conn, user_id, topic_id, qtype, "")
        selected_mcq = _select_questions_by_532(mcq_all, 18, prev_ids)
        selected_tf = _select_questions_by_532(tf_all, 4, prev_ids)
        selected_sa = _select_questions_by_532(sa_all, 6, prev_ids)
        if not (selected_mcq or selected_tf or selected_sa):
            return 400, {"error": "Chủ đề này chưa có đủ câu hỏi để sinh đề tổng hợp."}

    # Gắn trọng số điểm chuẩn xác từng câu để tổng điểm đạt chính xác 10,0
    mcq_specs = []
    tf_specs = []
    sa_specs = []

    if qtype == "mcq":
        per_q = round(10.0 / len(selected_mcq), 6) if selected_mcq else 0.0
        for q in selected_mcq:
            mcq_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": _normalize_level(q.get("cognitive_level")),
                "option_order": _prepare_mcq_option_order(q),
                "points": per_q,
            })
    elif qtype == "true_false":
        per_q = round(10.0 / len(selected_tf), 6) if selected_tf else 0.0
        for q in selected_tf:
            lv = _normalize_level(q.get("cognitive_level"))
            tf_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": lv,
                "statement_levels": _assign_tf_statement_levels(q.get("statements") or [], lv),
                "points": per_q,
            })
    elif qtype == "short_answer":
        per_q = round(10.0 / len(selected_sa), 6) if selected_sa else 0.0
        for q in selected_sa:
            sa_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": _normalize_level(q.get("cognitive_level")),
                "points": per_q,
            })
    else:
        # Đề tổng hợp chuẩn Bộ GD&ĐT: 18*0.25 (4.5) + 4*1.0 (4.0) + 6*0.25 (1.5) = 10.0đ
        # Nếu chủ đề có ít hơn 18/4/6 câu, tự động scale đồng đều về chính xác 10.0đ
        raw_total_pts = len(selected_mcq) * 0.25 + len(selected_tf) * 1.0 + len(selected_sa) * 0.25
        scale = (10.0 / raw_total_pts) if raw_total_pts > 0 else 1.0
        for q in selected_mcq:
            mcq_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": _normalize_level(q.get("cognitive_level")),
                "option_order": _prepare_mcq_option_order(q),
                "points": round(0.25 * scale, 6),
            })
        for q in selected_tf:
            lv = _normalize_level(q.get("cognitive_level"))
            tf_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": lv,
                "statement_levels": _assign_tf_statement_levels(q.get("statements") or [], lv),
                "points": round(1.0 * scale, 6),
            })
        for q in selected_sa:
            sa_specs.append({
                "id": str(q.get("id")),
                "cognitive_level": _normalize_level(q.get("cognitive_level")),
                "points": round(0.25 * scale, 6),
            })

    # Tính phân bổ mức độ nhận thức thực tế trên toàn bộ đơn vị đánh giá
    lv_dist = {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0}
    for s in mcq_specs:
        lv_dist[s["cognitive_level"]] += 1
    for s in tf_specs:
        for slv in (s.get("statement_levels") or []):
            lv_dist[_normalize_level(slv)] += 1
    for s in sa_specs:
        lv_dist[s["cognitive_level"]] += 1

    if override_duration_sec is not None:
        duration_sec = override_duration_sec

    total_q_count = len(mcq_specs) + len(tf_specs) + len(sa_specs)
    session_uid = f"rev_{secrets.token_hex(10)}"
    now_dt = now_vn()
    started_at = now_dt.isoformat(timespec="seconds")
    expires_at = (now_dt + timedelta(seconds=duration_sec)).isoformat(timespec="seconds")

    questions_payload = {
        "mcq": mcq_specs,
        "true_false": tf_specs,
        "short_answer": sa_specs,
        "level_distribution": lv_dist,
    }
    init_answers = {"mcq": {}, "true_false": {}, "short_answer": {}}

    # Tầng 2: Nếu bật khóa đơn thiết bị -> thu hồi ngay tất cả phiên đăng nhập ở trình duyệt/máy khác
    if exam_mode == "graded" and graded_exam and bool(graded_exam.get("lock_single_device", 1)) and device_lock_token and not is_staff:
        enforce_single_device_for_session(conn, user_id, device_lock_token)

    conn.execute(
        """
        INSERT INTO student_review_sessions
        (session_uid, user_id, topic_id, lesson_id, lesson_label, quiz_type,
         question_count, duration_seconds, max_score, status,
         questions_json, answers_json, result_json, started_at, expires_at, updated_at,
         exam_mode, graded_exam_id, device_lock_token, violation_count, total_away_seconds, integrity_status, forced_submit_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, ?, '{}', ?, ?, ?, ?, ?, ?, 0, 0, 'valid', '')
        """,
        (
            session_uid,
            user_id,
            topic_id,
            scope_lesson_id,
            scope_label,
            qtype,
            total_q_count,
            duration_sec,
            max_score,
            json.dumps(questions_payload, ensure_ascii=False),
            json.dumps(init_answers, ensure_ascii=False),
            started_at,
            expires_at,
            started_at,
            exam_mode,
            int(graded_exam["id"]) if graded_exam else None,
            str(device_lock_token or ""),
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM student_review_sessions WHERE session_uid = ?", (session_uid,)).fetchone()
    return 201, {
        "ok": True,
        "session": _build_session_client_view(dict(row), tp_content, conn=conn, is_staff=is_staff),
    }


def save_review_session_answers(conn, user_id: int, session_uid: str, answers: Dict) -> Tuple[int, Dict]:
    """Tự động lưu câu trả lời trong quá trình làm bài (chỉ khi phiên đang mở và thuộc đúng tài khoản)."""
    row = conn.execute(
        "SELECT * FROM student_review_sessions WHERE session_uid = ? AND user_id = ?",
        (session_uid, user_id),
    ).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy lượt làm bài ôn tập."}
    if row["status"] != "in_progress":
        return 409, {"error": "Bài làm đã được nộp và khóa, không thể chỉnh sửa."}

    clean_ans = {
        "mcq": answers.get("mcq") if isinstance(answers.get("mcq"), dict) else {},
        "true_false": answers.get("true_false") if isinstance(answers.get("true_false"), dict) else {},
        "short_answer": answers.get("short_answer") if isinstance(answers.get("short_answer"), dict) else {},
    }
    ts = now_iso()
    conn.execute(
        "UPDATE student_review_sessions SET answers_json = ?, updated_at = ? WHERE session_uid = ? AND user_id = ?",
        (json.dumps(clean_ans, ensure_ascii=False), ts, session_uid, user_id),
    )
    conn.commit()
    return 200, {"ok": True, "updated_at": ts}


def submit_review_session(
    conn,
    user_id: int,
    session_uid: str,
    answers_override: Optional[Dict] = None,
    auto_timeout: bool = False,
    forced_reason: str = "",
    is_staff: bool = False,
) -> Dict:
    """
    Nộp & chấm điểm lượt làm bài Ôn tập hoàn toàn phía máy chủ:
    - Chống nộp trùng (nếu đã nộp rồi -> trả kết quả cũ, KHÔNG tạo attempt hay badge mới!).
    - Nếu `auto_timeout == False` và không bị thu bài bắt buộc (`forced_reason == ""`) và còn bất kỳ câu/ý bắt buộc nào chưa trả lời -> TỪ CHỐI nộp (400).
    - Nếu `auto_timeout == True` (hoặc đồng hồ máy chủ đã hết giờ hoặc bị hệ thống chống gian lận thu bài) -> tự nộp & ghi nhận câu bỏ trống.
    - Chấm điểm chính xác thang 10, phân tích theo 3 mức độ Nhận biết / Thông hiểu / Vận dụng,
      lưu vào `quiz_attempts`, cập nhật chuỗi ngày học & xét danh hiệu Bảng Vinh Danh!
    """
    row = conn.execute(
        "SELECT * FROM student_review_sessions WHERE session_uid = ? AND user_id = ?",
        (session_uid, user_id),
    ).fetchone()
    if not row:
        return {"status_code": 404, "error": "Không tìm thấy lượt làm bài ôn tập."}

    tp_content = _load_topic_content(conn, row["topic_id"])

    # Chống nộp lặp / khóa vĩnh viễn sau khi đã nộp
    if row["status"] == "submitted":
        return {
            "status_code": 200,
            "ok": True,
            "already_submitted": True,
            "awarded_badge": None,
            "session": _build_session_client_view(dict(row), tp_content, conn=conn, is_staff=is_staff),
        }

    saved_ans = json.loads(row["answers_json"] or "{}")
    if isinstance(answers_override, dict):
        answers = {
            "mcq": answers_override.get("mcq") if isinstance(answers_override.get("mcq"), dict) else (saved_ans.get("mcq") or {}),
            "true_false": answers_override.get("true_false") if isinstance(answers_override.get("true_false"), dict) else (saved_ans.get("true_false") or {}),
            "short_answer": answers_override.get("short_answer") if isinstance(answers_override.get("short_answer"), dict) else (saved_ans.get("short_answer") or {}),
        }
    else:
        answers = {
            "mcq": saved_ans.get("mcq") or {},
            "true_false": saved_ans.get("true_false") or {},
            "short_answer": saved_ans.get("short_answer") or {},
        }

    q_spec = json.loads(row["questions_json"] or "{}")
    review = (tp_content or {}).get("review") or {}
    mcq_map = {str(q.get("id")): q for q in (review.get("mcq") or []) if isinstance(q, dict)}
    tf_map = {str(q.get("id")): q for q in (review.get("true_false") or []) if isinstance(q, dict)}
    sa_map = {str(q.get("id")): q for q in (review.get("short_answer") or []) if isinstance(q, dict)}

    now_dt = now_vn()
    exp_dt = parse_vn_datetime(row["expires_at"]) or now_dt
    is_expired = now_dt >= exp_dt
    allow_unanswered = bool(auto_timeout or is_expired or str(forced_reason or "").strip())

    # Kiểm tra các câu hỏi bắt buộc trước khi nộp thủ công
    missing_labels = []
    for idx_m, spec in enumerate(q_spec.get("mcq") or [], 1):
        qid = str(spec["id"])
        val = answers["mcq"].get(qid)
        if val is None or str(val) == "":
            missing_labels.append(f"TN Câu {idx_m}")

    for idx_t, spec in enumerate(q_spec.get("true_false") or [], 1):
        qid = str(spec["id"])
        src = tf_map.get(qid) or {}
        for idx_s, st in enumerate(src.get("statements") or []):
            skey = st.get("key") or chr(97 + idx_s)
            if answers["true_false"].get(f"{qid}:{skey}") is None:
                missing_labels.append(f"Đ/S Câu {idx_t} ({skey})")
                break

    for idx_a, spec in enumerate(q_spec.get("short_answer") or [], 1):
        qid = str(spec["id"])
        if not str(answers["short_answer"].get(qid) or "").strip():
            missing_labels.append(f"TLN Câu {idx_a}")

    if not allow_unanswered and missing_labels:
        preview = ", ".join(missing_labels[:5]) + ("..." if len(missing_labels) > 5 else "")
        return {
            "status_code": 400,
            "error": f"Bạn còn {len(missing_labels)} câu hỏi chưa trả lời ({preview}). Vui lòng hoàn thành tất cả câu hỏi bắt buộc trước khi nộp bài!",
            "missing_count": len(missing_labels),
            "missing_labels": missing_labels,
        }

    # Chấm điểm chi tiết từng câu, từng mức độ Nhận biết / Thông hiểu / Vận dụng, và từng bài
    total_score = 0.0
    total_max_score = 0.0
    correct_units = 0
    wrong_units = 0
    unanswered_units = 0
    total_units = 0

    by_level = {
        "nhan_biet": {"label": "Nhận biết", "correct": 0, "wrong": 0, "unanswered": 0, "total": 0},
        "thong_hieu": {"label": "Thông hiểu", "correct": 0, "wrong": 0, "unanswered": 0, "total": 0},
        "van_dung": {"label": "Vận dụng", "correct": 0, "wrong": 0, "unanswered": 0, "total": 0},
    }
    by_lesson_map: Dict[str, Dict] = {}
    graded_items = []
    parts_summary = {
        "mcq": {"correct": 0, "total": 0, "score": 0.0, "max_score": 0.0},
        "true_false": {"correct_statements": 0, "total_statements": 0, "questions": 0, "score": 0.0, "max_score": 0.0},
        "short_answer": {"correct": 0, "total": 0, "score": 0.0, "max_score": 0.0},
    }

    def _rec_lesson(lesson_name: str, is_ok: bool):
        key = str(lesson_name or "Chung").strip() or "Chung"
        e = by_lesson_map.setdefault(key, {"lesson": key, "correct": 0, "total": 0})
        e["total"] += 1
        if is_ok:
            e["correct"] += 1

    # 1. Chấm MCQ
    for idx_m, spec in enumerate(q_spec.get("mcq") or [], 1):
        qid = str(spec["id"])
        src = mcq_map.get(qid)
        if not src:
            continue
        pts = float(spec.get("points") or 0.25)
        order = spec.get("option_order") or list(range(len(src.get("options") or [])))
        raw_opts = src.get("options") or []
        disp_opts = [raw_opts[i] for i in order if 0 <= i < len(raw_opts)]
        orig_corr = src.get("correct_index")
        disp_corr = order.index(orig_corr) if (orig_corr in order) else None
        lv = _normalize_level(spec.get("cognitive_level") or src.get("cognitive_level"))

        picked_raw = answers["mcq"].get(qid)
        picked = int(picked_raw) if (picked_raw is not None and str(picked_raw) != "") else None

        total_max_score += pts
        total_units += 1
        by_level[lv]["total"] += 1
        parts_summary["mcq"]["total"] += 1
        parts_summary["mcq"]["max_score"] += pts

        is_ok = False
        if picked is None:
            unanswered_units += 1
            by_level[lv]["unanswered"] += 1
        elif disp_corr is not None and picked == disp_corr:
            is_ok = True
            correct_units += 1
            by_level[lv]["correct"] += 1
            total_score += pts
            parts_summary["mcq"]["correct"] += 1
            parts_summary["mcq"]["score"] += pts
        else:
            wrong_units += 1
            by_level[lv]["wrong"] += 1

        _rec_lesson(src.get("lesson", ""), is_ok)
        u_lbl = f"{chr(65 + picked)}. {disp_opts[picked]}" if (picked is not None and 0 <= picked < len(disp_opts)) else "Bỏ trống"
        c_lbl = f"{chr(65 + disp_corr)}. {disp_opts[disp_corr]}" if (disp_corr is not None and 0 <= disp_corr < len(disp_opts)) else ""
        graded_items.append({
            "part": "mcq",
            "num": idx_m,
            "id": qid,
            "lesson": src.get("lesson", ""),
            "cognitive_level": lv,
            "question": str(src.get("question") or "")[:220],
            "user_answer": u_lbl[:140],
            "correct_answer": c_lbl[:140],
            "is_correct": is_ok,
            "is_unanswered": picked is None,
            "points": round(pts if is_ok else 0.0, 3),
            "max_points": round(pts, 3),
        })

    # 2. Chấm True/False (lũy tiến chuẩn & theo từng ý)
    for idx_t, spec in enumerate(q_spec.get("true_false") or [], 1):
        qid = str(spec["id"])
        src = tf_map.get(qid)
        if not src:
            continue
        pts = float(spec.get("points") or 1.0)
        stmts = src.get("statements") or []
        st_levels = spec.get("statement_levels") or _assign_tf_statement_levels(stmts, _normalize_level(src.get("cognitive_level")))

        total_max_score += pts
        parts_summary["true_false"]["questions"] += 1
        parts_summary["true_false"]["max_score"] += pts

        right_in_q = 0
        stmt_details = []
        for idx_s, st in enumerate(stmts):
            skey = st.get("key") or chr(97 + idx_s)
            slv = _normalize_level(st_levels[idx_s] if idx_s < len(st_levels) else "thong_hieu")
            u_val = answers["true_false"].get(f"{qid}:{skey}")
            corr_val = bool(st.get("answer"))

            total_units += 1
            by_level[slv]["total"] += 1
            parts_summary["true_false"]["total_statements"] += 1

            st_ok = False
            if u_val is None:
                unanswered_units += 1
                by_level[slv]["unanswered"] += 1
            elif isinstance(u_val, bool) and u_val is corr_val:
                st_ok = True
                right_in_q += 1
                correct_units += 1
                by_level[slv]["correct"] += 1
                parts_summary["true_false"]["correct_statements"] += 1
            else:
                wrong_units += 1
                by_level[slv]["wrong"] += 1

            _rec_lesson(src.get("lesson", ""), st_ok)
            stmt_details.append({
                "key": skey,
                "text": str(st.get("text") or "")[:140],
                "cognitive_level": slv,
                "user": "Đúng" if u_val is True else ("Sai" if u_val is False else "Bỏ trống"),
                "correct": "Đúng" if corr_val else "Sai",
                "is_correct": st_ok,
            })

        earned_pts = pts * _tf_progressive_ratio(right_in_q, len(stmts))
        total_score += earned_pts
        parts_summary["true_false"]["score"] += earned_pts
        graded_items.append({
            "part": "true_false",
            "num": idx_t,
            "id": qid,
            "lesson": src.get("lesson", ""),
            "question": str(src.get("stem") or src.get("question") or "")[:220],
            "user_answer": " · ".join(f"{s['key']}) {s['user']}" for s in stmt_details),
            "correct_answer": " · ".join(f"{s['key']}) {s['correct']}" for s in stmt_details),
            "statements": stmt_details,
            "right_statements": right_in_q,
            "total_statements": len(stmts),
            "is_correct": right_in_q == len(stmts) and len(stmts) > 0,
            "points": round(earned_pts, 3),
            "max_points": round(pts, 3),
        })

    # 3. Chấm Short Answer (chuẩn hóa số, dấu phẩy/chấm, danh sách đáp án chuẩn)
    for idx_a, spec in enumerate(q_spec.get("short_answer") or [], 1):
        qid = str(spec["id"])
        src = sa_map.get(qid)
        if not src:
            continue
        pts = float(spec.get("points") or 1.0)
        lv = _normalize_level(spec.get("cognitive_level") or src.get("cognitive_level"))
        acc_raw = src.get("accepted_answers") or src.get("accepted") or []
        acc_norm = {_normalize_short_answer(x) for x in acc_raw if _normalize_short_answer(x)}

        u_raw = str(answers["short_answer"].get(qid) or "").strip()
        u_norm = _normalize_short_answer(u_raw)

        total_max_score += pts
        total_units += 1
        by_level[lv]["total"] += 1
        parts_summary["short_answer"]["total"] += 1
        parts_summary["short_answer"]["max_score"] += pts

        is_ok = False
        if not u_raw:
            unanswered_units += 1
            by_level[lv]["unanswered"] += 1
        elif u_norm in acc_norm:
            is_ok = True
            correct_units += 1
            by_level[lv]["correct"] += 1
            total_score += pts
            parts_summary["short_answer"]["correct"] += 1
            parts_summary["short_answer"]["score"] += pts
        else:
            wrong_units += 1
            by_level[lv]["wrong"] += 1

        _rec_lesson(src.get("lesson", ""), is_ok)
        graded_items.append({
            "part": "short_answer",
            "num": idx_a,
            "id": qid,
            "lesson": src.get("lesson", ""),
            "cognitive_level": lv,
            "question": str(src.get("question") or "")[:220],
            "user_answer": u_raw or "Bỏ trống",
            "correct_answer": str(acc_raw[0] if acc_raw else ""),
            "is_correct": is_ok,
            "is_unanswered": not bool(u_raw),
            "points": round(pts if is_ok else 0.0, 3),
            "max_points": round(pts, 3),
        })

    final_max = 10.0 if total_max_score > 0 else 0.0
    final_score = round(min(10.0, (total_score * 10.0 / total_max_score)), 2) if total_max_score > 0 else 0.0
    accuracy_pct = round((correct_units * 100.0) / total_units, 1) if total_units > 0 else 0.0

    for lv in LEVEL_KEYS:
        t = by_level[lv]["total"]
        by_level[lv]["accuracy_pct"] = round((by_level[lv]["correct"] * 100.0) / t, 1) if t > 0 else 0.0

    by_lesson_arr = []
    for item in by_lesson_map.values():
        t = item["total"]
        by_lesson_arr.append({
            **item,
            "accuracy_pct": round((item["correct"] * 100.0) / t, 1) if t > 0 else 0.0,
        })

    for pkey in ("mcq", "true_false", "short_answer"):
        parts_summary[pkey]["score"] = round(parts_summary[pkey]["score"], 2)
        parts_summary[pkey]["max_score"] = round(parts_summary[pkey]["max_score"], 2)

    started_dt = parse_vn_datetime(row["started_at"]) or now_dt
    dur_sec = max(1, min(int(row["duration_seconds"] or 3600), int((now_dt - started_dt).total_seconds())))
    ts = now_iso()

    row_dict = dict(row)
    exam_mode = str(row_dict.get("exam_mode") or "practice")
    graded_exam_id = row_dict.get("graded_exam_id")
    graded_exam = get_graded_exam_by_id(conn, graded_exam_id) if graded_exam_id else None
    v_cnt = int(row_dict.get("violation_count") or 0)
    away_sec = int(row_dict.get("total_away_seconds") or 0)
    final_forced_reason = str(forced_reason or row_dict.get("forced_submit_reason") or "").strip()
    final_integrity = compute_integrity_status(
        v_cnt,
        away_sec,
        int(graded_exam["max_violations"]) if graded_exam else 3,
        int(graded_exam["max_away_seconds"]) if graded_exam else 15,
        final_forced_reason,
    )
    proctoring_summary = {
        "session_uid": session_uid,
        "exam_mode": exam_mode,
        "graded_exam_id": int(graded_exam_id) if graded_exam_id else None,
        "exam_title": graded_exam["title"] if graded_exam else "",
        "violation_count": v_cnt,
        "total_away_seconds": away_sec,
        "integrity_status": final_integrity,
        "forced_submit_reason": final_forced_reason,
    }

    attempt_answers_payload = {
        "session_uid": session_uid,
        "raw_answers": answers,
        "meta": {
            "topic_title": (tp_content or {}).get("title") or row["topic_id"],
            "lesson_filter": row["lesson_id"] or "all",
            "lesson_filter_label": row["lesson_label"] or "Toàn chủ đề",
            "accuracy_pct": accuracy_pct,
            "answered_count": total_units - unanswered_units,
            "correct_count": correct_units,
            "wrong_count": wrong_units,
            "unanswered_count": unanswered_units,
            "total_questions": total_units,
            "auto_timeout": bool(auto_timeout or is_expired),
            "forced_submit_reason": final_forced_reason,
            "proctoring": proctoring_summary,
            "by_level": by_level,
            "parts": parts_summary,
            "by_lesson": by_lesson_arr,
            "items": graded_items,
        },
    }

    # Chỉ lưu vào quiz_attempts & đồng bộ Bảng Vinh Danh đối với tài khoản HỌC SINH (admin kiểm tra hệ thống KHÔNG sinh thành tích học sinh)
    u_row = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
    is_student = bool(u_row and u_row["role"] == "student")
    attempt_id = None
    honor_checkin = None
    awarded_badge = None

    if is_student:
        cur = conn.execute(
            """
            INSERT INTO quiz_attempts
            (user_id, topic_id, quiz_type, score, max_score, correct_count, total_questions, duration_seconds, answers_json, submitted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                row["topic_id"],
                row["quiz_type"],
                final_score,
                final_max,
                correct_units,
                total_units,
                dur_sec,
                json.dumps(attempt_answers_payload, ensure_ascii=False),
                ts,
            ),
        )
        attempt_id = cur.lastrowid
        try:
            honor_checkin = record_daily_learning_activity(conn, user_id, source="quiz_submit")
        except Exception:
            honor_checkin = None
        try:
            awarded_badge = award_badge_for_quiz_attempt(
                conn,
                attempt_id=attempt_id,
                user_id=user_id,
                topic_id=row["topic_id"],
                quiz_type=row["quiz_type"],
                score=final_score,
                max_score=final_max,
                correct_count=correct_units,
                total_questions=total_units,
                awarded_at=ts,
                commit=False,
            )
        except Exception:
            awarded_badge = None

    result_obj = {
        "score": final_score,
        "max_score": final_max,
        "correct_count": correct_units,
        "wrong_count": wrong_units,
        "unanswered_count": unanswered_units,
        "total_units": total_units,
        "accuracy_pct": accuracy_pct,
        "duration_seconds": dur_sec,
        "auto_timeout": bool(auto_timeout or is_expired),
        "forced_submit_reason": final_forced_reason,
        "proctoring": proctoring_summary,
        "by_level": by_level,
        "by_lesson": by_lesson_arr,
        "parts": parts_summary,
        "awarded_badge": awarded_badge,
        "attempt_id": attempt_id,
    }

    conn.execute(
        """
        UPDATE student_review_sessions
        SET status = 'submitted', answers_json = ?, result_json = ?,
            submitted_at = ?, attempt_id = ?, integrity_status = ?, forced_submit_reason = ?, updated_at = ?
        WHERE session_uid = ? AND user_id = ?
        """,
        (
            json.dumps(answers, ensure_ascii=False),
            json.dumps(result_obj, ensure_ascii=False),
            ts,
            attempt_id,
            final_integrity,
            final_forced_reason,
            ts,
            session_uid,
            user_id,
        ),
    )
    conn.commit()

    updated_row = conn.execute("SELECT * FROM student_review_sessions WHERE session_uid = ?", (session_uid,)).fetchone()
    return {
        "status_code": 200,
        "ok": True,
        "attempt_id": attempt_id,
        "awarded_badge": awarded_badge,
        "honor_checkin": honor_checkin,
        "session": _build_session_client_view(dict(updated_row), tp_content, conn=conn, is_staff=is_staff),
    }


# ================== DASHBOARD "TIẾN ĐỘ HỌC TẬP CỦA TÔI" ==================
def build_my_progress_dashboard(conn, user_id: int) -> Dict:
    """
    Tổng hợp dữ liệu toàn diện cho màn hình "TIẾN ĐỘ HỌC TẬP CỦA TÔI" và đồng bộ Bảng Vinh Danh:
    1. Tiến độ Lý thuyết (tổng bài, bài đã xong, %, đề mục đã học, các bài chưa hoàn thành).
    2. Tiến độ Hệ thống kiến thức (tổng câu hỏi, câu đã làm, câu đúng, tỷ lệ đúng %, các bài cần ôn tập lại).
    3. Kết quả Hệ thống ôn tập (tổng đề đã nộp, điểm TB, điểm cao nhất, tỷ lệ đúng TB, số danh hiệu,
       biểu đồ kết quả theo từng chủ đề, mức độ tiến bộ qua các lần làm bài).
    """
    catalog = build_curriculum_catalog(conn)
    report = build_student_learning_report(conn, user_id, catalog=catalog)
    if not report:
        return {}

    topics_list = report.get("topics") or []
    exercises = report.get("exercises") or []
    review_rounds = report.get("review_rounds") or []

    # 1. Lý thuyết: tách bài hoàn thành 100% vs bài chưa hoàn thành
    completed_lessons = 0
    incomplete_lessons = []
    for tp in topics_list:
        for ls in tp.get("lessons") or []:
            if ls.get("completed"):
                completed_lessons += 1
            else:
                incomplete_lessons.append({
                    "topic_id": tp["id"],
                    "topic_title": tp["title"],
                    "lesson_id": ls["id"],
                    "lesson_number": ls["number"],
                    "lesson_title": ls["title"],
                    "studied_sections": ls["studied_sections"],
                    "total_sections": ls["total_sections"],
                    "progress_pct": ls["progress_pct"],
                })

    total_lessons = int(catalog.get("total_lessons") or 0)
    total_sections = int(catalog.get("total_sections") or 0)
    studied_sections = int(report["summary"].get("studied_sections") or 0)
    theory_pct = round((studied_sections * 100.0) / total_sections, 1) if total_sections > 0 else 0.0

    # 2. Hệ thống kiến thức: tách riêng bản ghi source_tab == 'knowledge' (hoặc tổng hợp câu hỏi đã làm)
    ks_records = [e for e in exercises if (e.get("source_tab") or "") == "knowledge"]
    theory_ex_records = [e for e in exercises if (e.get("source_tab") or "") == "theory"]

    ks_questions_answered = sum(int(e.get("answered_count") or 0) for e in ks_records)
    ks_questions_total = sum(int(e.get("total_items") or 0) for e in ks_records)
    ks_questions_correct = sum(int(e.get("correct_count") or 0) for e in ks_records)
    ks_accuracy_pct = round((ks_questions_correct * 100.0) / ks_questions_total, 1) if ks_questions_total > 0 else None

    # Gom theo từng phiếu bài học trong HTKT để phát hiện các bài cần ôn tập lại (< 70%)
    ks_by_lesson: Dict[str, Dict] = {}
    for e in ks_records:
        k = f"{e['topic_id']}::{e.get('lesson_label') or 'Chung'}"
        entry = ks_by_lesson.setdefault(k, {
            "topic_id": e["topic_id"],
            "topic_title": catalog["topic_title_map"].get(e["topic_id"], e["topic_id"]),
            "lesson_label": e.get("lesson_label") or "Phiếu bài tập",
            "answered": 0,
            "correct": 0,
            "total": 0,
        })
        entry["answered"] += int(e.get("answered_count") or 0)
        entry["correct"] += int(e.get("correct_count") or 0)
        entry["total"] += int(e.get("total_items") or 0)

    ks_lessons_detail = []
    ks_needs_review = []
    for item in ks_by_lesson.values():
        acc = round((item["correct"] * 100.0) / item["total"], 1) if item["total"] > 0 else 0.0
        comp = round((item["answered"] * 100.0) / item["total"], 1) if item["total"] > 0 else 0.0
        obj = {**item, "accuracy_pct": acc, "completion_pct": comp}
        ks_lessons_detail.append(obj)
        if acc < 70.0:
            ks_needs_review.append(obj)
    ks_needs_review.sort(key=lambda x: x["accuracy_pct"])

    # 3. Kết quả Hệ thống ôn tập + biểu đồ theo Chủ đề + Mức độ tiến bộ
    rev_scores_10 = []
    rev_accs = []
    for a in review_rounds:
        ms = float(a.get("max_score") or 0)
        sc = float(a.get("score") or 0)
        s10 = round((sc * 10.0) / ms, 2) if ms > 0 else 0.0
        rev_scores_10.append(s10)
        if int(a.get("total_questions") or 0) > 0:
            rev_accs.append(float(a.get("accuracy_pct") or 0))

    avg_score_10 = round(sum(rev_scores_10) / len(rev_scores_10), 2) if rev_scores_10 else None
    best_score_10 = round(max(rev_scores_10), 2) if rev_scores_10 else None
    avg_acc_pct = round(sum(rev_accs) / len(rev_accs), 1) if rev_accs else None

    # Tính mức độ tiến bộ (so sánh 3 lượt gần nhất vs các lượt trước đó)
    chronological_scores = list(reversed(rev_scores_10))
    improvement_delta = None
    if len(chronological_scores) >= 2:
        half = max(1, len(chronological_scores) // 2)
        early_avg = sum(chronological_scores[:half]) / half
        recent_avg = sum(chronological_scores[half:]) / (len(chronological_scores) - half)
        improvement_delta = round(recent_avg - early_avg, 2)

    badge_rows = conn.execute(
        "SELECT badge_code, COUNT(*) AS cnt FROM student_quiz_badges WHERE user_id = ? GROUP BY badge_code",
        (user_id,),
    ).fetchall()
    badge_counts = {k: 0 for k in BADGE_BY_CODE.keys()}
    for br in badge_rows:
        if br["badge_code"] in badge_counts:
            badge_counts[br["badge_code"]] = int(br["cnt"] or 0)
    total_badges = sum(badge_counts.values())

    topic_chart = []
    for tp in topics_list:
        tp_rounds = [a for a in review_rounds if a.get("topic_id") == tp["id"]]
        tp_s10s = [
            round((float(a.get("score") or 0) * 10.0) / float(a["max_score"]), 2)
            for a in tp_rounds
            if float(a.get("max_score") or 0) > 0
        ]
        topic_chart.append({
            "topic_id": tp["id"],
            "short_label": f"CĐ {tp['order_index']}",
            "title": tp["title"],
            "attempts": len(tp_rounds),
            "avg_score_10": round(sum(tp_s10s) / len(tp_s10s), 2) if tp_s10s else 0.0,
            "best_score_10": round(max(tp_s10s), 2) if tp_s10s else 0.0,
            "theory_pct": tp["theory_pct"],
        })

    return {
        "theory": {
            "total_lessons": total_lessons,
            "completed_lessons": completed_lessons,
            "studied_lessons": int(report["summary"].get("studied_lessons") or 0),
            "total_sections": total_sections,
            "studied_sections": studied_sections,
            "completion_pct": theory_pct,
            "theory_exercises_done": len(theory_ex_records),
            "incomplete_lessons": incomplete_lessons,
            "topics": topics_list,
        },
        "knowledge": {
            "total_questions": ks_questions_total,
            "answered_questions": ks_questions_answered,
            "correct_questions": ks_questions_correct,
            "wrong_questions": max(0, ks_questions_answered - ks_questions_correct),
            "completion_pct": round((ks_questions_answered * 100.0) / ks_questions_total, 1) if ks_questions_total > 0 else 0.0,
            "accuracy_pct": ks_accuracy_pct,
            "units_completed": len(ks_records),
            "lessons_detail": ks_lessons_detail,
            "needs_review": ks_needs_review,
        },
        "review": {
            "total_submitted": len(review_rounds),
            "avg_score_10": avg_score_10,
            "best_score_10": best_score_10,
            "avg_accuracy_pct": avg_acc_pct,
            "total_badges": total_badges,
            "badge_counts": badge_counts,
            "improvement_delta": improvement_delta,
            "topic_chart": topic_chart,
            "recent_rounds": review_rounds[:12],
        },
    }


# ================== THỐNG KÊ GIÁO VIÊN: BÀI HỌC CÓ TỶ LỆ TRẢ LỜI SAI CAO ==================
def build_high_error_lessons_stats(
    conn,
    class_filter: str = "",
    topic_filter: str = "",
) -> List[Dict]:
    """
    Tổng hợp các bài học có tỷ lệ trả lời sai cao trên toàn bộ học sinh (từ Hệ thống Ôn tập & Hệ thống Kiến thức)
    để giáo viên điều chỉnh hoạt động giảng dạy.
    """
    catalog = build_curriculum_catalog(conn)
    topic_map = catalog["topic_title_map"]

    sql_qa = """
        SELECT a.topic_id, a.answers_json, u.class_name
        FROM quiz_attempts a
        JOIN users u ON u.id = a.user_id
        WHERE u.role = 'student'
    """
    params = []
    if class_filter:
        sql_qa += " AND u.class_name = ?"
        params.append(class_filter)
    if topic_filter:
        sql_qa += " AND a.topic_id = ?"
        params.append(topic_filter)

    agg: Dict[str, Dict] = {}

    for r in conn.execute(sql_qa, params).fetchall():
        tid = r["topic_id"]
        try:
            ans_obj = json.loads(r["answers_json"] or "{}")
            meta = ans_obj.get("meta") if isinstance(ans_obj, dict) else {}
            by_ls = meta.get("by_lesson") if isinstance(meta, dict) else []
        except Exception:
            by_ls = []
        for bl in (by_ls or []):
            if not isinstance(bl, dict):
                continue
            lname = str(bl.get("lesson") or "Chung").strip()
            tot = int(bl.get("total") or 0)
            corr = int(bl.get("correct") or 0)
            if tot <= 0:
                continue
            k = f"{tid}::{lname}"
            e = agg.setdefault(k, {
                "topic_id": tid,
                "topic_title": topic_map.get(tid, tid),
                "lesson": lname,
                "total_answers": 0,
                "correct_answers": 0,
                "wrong_answers": 0,
                "source": "Ôn tập",
            })
            e["total_answers"] += tot
            e["correct_answers"] += corr
            e["wrong_answers"] += max(0, tot - corr)

    # Bổ sung từ bài tập Hệ thống kiến thức
    sql_ex = """
        SELECT e.topic_id, e.lesson_label, e.correct_count, e.total_items, u.class_name
        FROM student_exercise_records e
        JOIN users u ON u.id = e.user_id
        WHERE u.role = 'student' AND e.total_items > 0
    """
    ex_params = []
    if class_filter:
        sql_ex += " AND u.class_name = ?"
        ex_params.append(class_filter)
    if topic_filter:
        sql_ex += " AND e.topic_id = ?"
        ex_params.append(topic_filter)

    for r in conn.execute(sql_ex, ex_params).fetchall():
        tid = r["topic_id"]
        lname = str(r["lesson_label"] or "Bài tập").strip()
        tot = int(r["total_items"] or 0)
        corr = int(r["correct_count"] or 0)
        k = f"{tid}::{lname}"
        e = agg.setdefault(k, {
            "topic_id": tid,
            "topic_title": topic_map.get(tid, tid),
            "lesson": lname,
            "total_answers": 0,
            "correct_answers": 0,
            "wrong_answers": 0,
            "source": "HTKT / Lý thuyết",
        })
        e["total_answers"] += tot
        e["correct_answers"] += corr
        e["wrong_answers"] += max(0, tot - corr)

    out = []
    for item in agg.values():
        tot = item["total_answers"]
        if tot <= 0:
            continue
        wrong_pct = round((item["wrong_answers"] * 100.0) / tot, 1)
        acc_pct = round((item["correct_answers"] * 100.0) / tot, 1)
        out.append({
            **item,
            "wrong_pct": wrong_pct,
            "accuracy_pct": acc_pct,
        })
    out.sort(key=lambda x: (x["wrong_pct"], x["wrong_answers"]), reverse=True)
    return out[:25]
