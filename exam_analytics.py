"""
Bộ xử lý nghiệp vụ nâng cao cho Hệ thống Kiểm tra Trực tuyến (Sinh học 12):
- Ma trận ngân hàng câu hỏi 3 mức độ chặt (không tự bù mức độ khác).
- Trộn đề 5 chế độ (không trộn, trộn câu, đảo phương án, trộn cả hai, mã đề riêng từng HS) + lưu snapshot đề đã giao.
- Quản lý đa lượt thi độc lập, 5 phương thức tính điểm chính thức, cấp & thu hồi quyền làm lại có nhật ký.
- Dashboard giám sát trực tiếp (Live Proctoring), cưỡng chế thu bài (1 HS / nhiều HS / toàn phòng) & gia hạn thời gian.
- Lịch sử làm bài chuyên sâu, thống kê câu hỏi, phân tích ma trận 3 mức độ, dữ liệu biểu đồ & xuất Excel (.xlsx) 18 cột.
"""
import io
import json
import random
import re
import zipfile
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple
from xml.sax.saxutils import escape as xml_escape

from database import IS_MYSQL, format_vn_display, now_iso, now_vn, parse_vn_datetime
from proctoring import (
    INTEGRITY_META,
    ROOM_STATUS_META,
    TECHNICAL_EVENT_TYPES,
    VALID_EVENT_TYPES,
    _safe_json_loads,
    build_default_structure,
    compute_room_effective_status,
    get_graded_exam_by_id,
    is_student_allowed_in_exam,
    log_exam_audit,
    resolve_publish_mode,
)

LEVEL_KEYS = ("nhan_biet", "thong_hieu", "van_dung")
LEVEL_LABELS = {
    "nhan_biet": "Nhận biết",
    "thong_hieu": "Thông hiểu",
    "van_dung": "Vận dụng",
    "unclassified": "Chưa phân mức",
}

SUBMIT_TYPE_LABELS = {
    "normal": "Học sinh nộp bình thường",
    "auto_timeout": "Tự động thu bài (Hết giờ)",
    "auto_violation": "Tự động thu bài (Vượt vi phạm)",
    "teacher_forced": "Giáo viên cưỡng chế thu bài",
    "": "Đang làm bài",
}


def _norm_level_strict(raw_lv: Any, default_fallback: str = "thong_hieu") -> str:
    lv = str(raw_lv or "").strip().lower()
    if lv in LEVEL_KEYS:
        return lv
    return default_fallback


def _is_ready_mcq(q: Dict) -> bool:
    return (
        isinstance(q, dict)
        and q.get("answer_key_ready") is not False
        and q.get("correct_index") is not None
        and len(q.get("options") or []) >= 2
    )


def _is_ready_tf(q: Dict) -> bool:
    if not isinstance(q, dict) or q.get("answer_key_ready") is False:
        return False
    stmts = q.get("statements") or []
    return len(stmts) > 0 and all(isinstance(s, dict) and s.get("answer") is not None for s in stmts)


def _is_ready_sa(q: Dict) -> bool:
    if not isinstance(q, dict) or q.get("answer_key_ready") is False:
        return False
    acc = q.get("accepted_answers") or q.get("accepted") or []
    return len(acc) > 0


# ==============================================================================
# 1. NGÂN HÀNG CÂU HỎI & MA TRẬN 3 MỨC ĐỘ CHẶT (GIAI ĐOẠN 1)
# ==============================================================================
def build_graded_matrix_pool(conn) -> Dict[str, Any]:
    """Trả về cây Chủ đề → Bài học và số lượng câu hỏi ĐÃ CÓ ĐÁP ÁN theo 3 phần × 3 mức độ."""
    rows = conn.execute(
        "SELECT id, order_index, title, content_json FROM topics ORDER BY order_index ASC"
    ).fetchall()
    topics_out = []
    for r in rows:
        try:
            content = json.loads(r["content_json"] or "{}")
        except Exception:
            content = {}
        lessons = content.get("lessons") or []
        rev = content.get("review") or {}

        def _empty_counts():
            return {
                "mcq": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
                "true_false": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
                "short_answer": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
            }

        topic_counts = _empty_counts()
        lesson_map: Dict[str, Dict] = {}
        num_to_id: Dict[str, str] = {}
        lessons_out = []
        for ls in lessons:
            if not isinstance(ls, dict):
                continue
            lid = str(ls.get("id") or "").strip()
            if not lid:
                continue
            lnum = str(ls.get("number") or "").strip()
            entry = {
                "id": lid,
                "number": lnum,
                "title": str(ls.get("title") or "").strip(),
                "counts": _empty_counts(),
            }
            lesson_map[lid] = entry
            if lnum:
                num_to_id[lnum] = lid
            lessons_out.append(entry)

        unassigned_counts = _empty_counts()

        for part, checker in (
            ("mcq", _is_ready_mcq),
            ("true_false", _is_ready_tf),
            ("short_answer", _is_ready_sa),
        ):
            for q in (rev.get(part) or []):
                if not checker(q):
                    continue
                lv = _norm_level_strict(q.get("cognitive_level"))
                topic_counts[part][lv] += 1
                topic_counts[part]["total"] += 1
                qlid = str(q.get("lesson_id") or "").strip()
                if not qlid:
                    qlid = num_to_id.get(str(q.get("lesson") or "").strip(), "")
                if qlid and qlid in lesson_map:
                    lesson_map[qlid]["counts"][part][lv] += 1
                    lesson_map[qlid]["counts"][part]["total"] += 1
                else:
                    unassigned_counts[part][lv] += 1
                    unassigned_counts[part]["total"] += 1

        topics_out.append(
            {
                "id": r["id"],
                "order_index": r["order_index"],
                "title": r["title"],
                "counts": topic_counts,
                "unassigned_counts": unassigned_counts,
                "lessons": lessons_out,
            }
        )

    # Danh sách đề Thi thử Tốt nghiệp THPT có sẵn
    me_rows = conn.execute(
        """
        SELECT id, order_number, title, subtitle, duration_minutes, source_filename,
               question_count, max_score, created_by_name, created_at, content_json
        FROM mock_exams
        ORDER BY order_number ASC, id DESC
        """
    ).fetchall()
    mock_exams_out = []
    for mr in me_rows:
        try:
            mc = json.loads(mr["content_json"] or "{}")
        except Exception:
            mc = {}
        mock_exams_out.append(
            {
                "id": int(mr["id"]),
                "order_number": int(mr["order_number"] or 0),
                "code": f"TT-{int(mr['order_number'] or mr['id']):02d}",
                "title": mr["title"],
                "subtitle": mr["subtitle"] or "",
                "duration_minutes": int(mr["duration_minutes"] or 45),
                "source_filename": mr["source_filename"] or "",
                "question_count": int(mr["question_count"] or 0),
                "max_score": float(mr["max_score"] or 10.0),
                "mcq_count": len(mc.get("mcq") or []),
                "tf_count": len(mc.get("true_false") or []),
                "sa_count": len(mc.get("short_answer") or []),
                "created_by_name": mr["created_by_name"] or "",
                "created_at": mr["created_at"] or "",
            }
        )

    # Danh sách lớp hiện có trong hệ thống + sĩ số từng lớp
    cls_rows = conn.execute(
        """
        SELECT class_name, school_name, school_year, COUNT(*) AS cnt
        FROM users
        WHERE role = 'student' AND class_name IS NOT NULL AND trim(class_name) != ''
        GROUP BY class_name, school_name, school_year
        ORDER BY class_name ASC
        """
    ).fetchall()
    cls_agg: Dict[str, Dict] = {}
    school_years = set()
    for cr in cls_rows:
        cn = str(cr["class_name"]).strip()
        sy = str(cr["school_year"] or "").strip()
        if sy:
            school_years.add(sy)
        e = cls_agg.setdefault(
            cn,
            {"class_name": cn, "student_count": 0, "schools": set(), "school_years": set()},
        )
        e["student_count"] += int(cr["cnt"] or 0)
        if cr["school_name"]:
            e["schools"].add(str(cr["school_name"]).strip())
        if sy:
            e["school_years"].add(sy)

    classes_out = [
        {
            "class_name": v["class_name"],
            "student_count": v["student_count"],
            "schools": sorted(v["schools"]),
            "school_years": sorted(v["school_years"]),
        }
        for v in sorted(cls_agg.values(), key=lambda x: x["class_name"])
    ]

    return {
        "topics": topics_out,
        "mock_exams": mock_exams_out,
        "classes": classes_out,
        "school_years": sorted(school_years, reverse=True),
    }


def _collect_bank_questions(
    conn,
    topic_ids: List[str],
    lesson_ids: List[str],
) -> Dict[str, List[Dict]]:
    """Thu thập toàn bộ câu hỏi đã có đáp án từ các chủ đề / bài học đã chọn."""
    tids = [str(t).strip() for t in (topic_ids or []) if str(t).strip()]
    lids = {str(l).strip() for l in (lesson_ids or []) if str(l).strip()}

    if tids:
        ph = ",".join("?" for _ in tids)
        rows = conn.execute(
            f"SELECT id, title, content_json FROM topics WHERE id IN ({ph}) ORDER BY order_index ASC",
            tids,
        ).fetchall()
    else:
        rows = conn.execute("SELECT id, title, content_json FROM topics ORDER BY order_index ASC").fetchall()

    out: Dict[str, List[Dict]] = {"mcq": [], "true_false": [], "short_answer": []}
    for r in rows:
        try:
            content = json.loads(r["content_json"] or "{}")
        except Exception:
            continue
        lessons = content.get("lessons") or []
        lesson_num_by_id = {str(l.get("id") or ""): str(l.get("number") or "") for l in lessons if isinstance(l, dict)}
        lesson_id_by_num = {str(l.get("number") or ""): str(l.get("id") or "") for l in lessons if isinstance(l, dict) and l.get("number")}
        allowed_nums = {lesson_num_by_id[lid] for lid in lids if lid in lesson_num_by_id and lesson_num_by_id[lid]}

        rev = content.get("review") or {}
        for part, checker in (
            ("mcq", _is_ready_mcq),
            ("true_false", _is_ready_tf),
            ("short_answer", _is_ready_sa),
        ):
            for q in (rev.get(part) or []):
                if not checker(q):
                    continue
                qlid = str(q.get("lesson_id") or "").strip() or lesson_id_by_num.get(str(q.get("lesson") or "").strip(), "")
                qlnum = str(q.get("lesson") or "").strip()
                if lids:
                    if (qlid not in lids) and (qlnum not in allowed_nums):
                        continue
                qc = dict(q)
                qc["_topic_id"] = r["id"]
                qc["_topic_title"] = r["title"]
                qc["_resolved_lesson_id"] = qlid
                out[part].append(qc)
    return out


def compute_bank_pool_counts(
    conn,
    topic_ids: List[str],
    lesson_ids: List[str],
) -> Dict[str, Any]:
    bank = _collect_bank_questions(conn, topic_ids, lesson_ids)
    counts = {
        "mcq": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
        "true_false": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
        "short_answer": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "total": 0},
    }
    for part in ("mcq", "true_false", "short_answer"):
        for q in bank[part]:
            lv = _norm_level_strict(q.get("cognitive_level"))
            counts[part][lv] += 1
            counts[part]["total"] += 1
    return {"counts": counts, "pool": bank}


# ==============================================================================
# 2. TRỘN ĐỀ 5 CHẾ ĐỘ & SNAPSHOT ĐỀ GIAO CHO TỪNG HỌC SINH (GIAI ĐOẠN 2)
# ==============================================================================
def _group_order_items(items: List[Dict], should_shuffle: bool, rng: random.Random) -> List[Dict]:
    """Trộn thứ tự câu hỏi nhưng luôn giữ đúng cấu trúc các câu cùng nhóm / liên kết (`group_id`, `group_fixed`)."""
    if not items:
        return []
    if not should_shuffle:
        return list(items)

    groups: List[Dict] = []
    for q in items:
        gid = q.get("group_id") or f"__solo_{q.get('id', id(q))}"
        mode = str(q.get("shuffle_mode") or "g3").lower()
        fixed = bool(q.get("group_fixed"))
        if not groups or groups[-1]["id"] != gid:
            groups.append({"id": gid, "mode": mode, "fixed": fixed, "items": []})
        groups[-1]["items"].append(q)

    unfixed_idx = [i for i, g in enumerate(groups) if not g["fixed"]]
    if len(unfixed_idx) >= 2:
        unfixed_objs = [groups[i] for i in unfixed_idx]
        rng.shuffle(unfixed_objs)
        for slot_i, gobj in zip(unfixed_idx, unfixed_objs):
            groups[slot_i] = gobj

    ordered: List[Dict] = []
    for g in groups:
        chunk = list(g["items"])
        if g["mode"] in ("g1", "g3") and len(chunk) >= 2:
            rng.shuffle(chunk)
        ordered.extend(chunk)
    return ordered


def _shuffle_indices_respecting_fixed(length: int, fixed_indices: List[int], rng: random.Random) -> List[int]:
    order = list(range(length))
    if length < 2:
        return order
    fixed_set = {int(i) for i in (fixed_indices or []) if isinstance(i, int) and 0 <= i < length}
    movable = [i for i in range(length) if i not in fixed_set]
    if len(movable) < 2:
        return order
    vals = [order[i] for i in movable]
    rng.shuffle(vals)
    for slot, v in zip(movable, vals):
        order[slot] = v
    return order


def _make_mcq_option_order(q: Dict, should_shuffle_opts: bool, rng: random.Random) -> List[int]:
    opts = q.get("options") or []
    n = len(opts)
    base = list(range(n))
    if not should_shuffle_opts or n < 2:
        return base
    mode = str(q.get("shuffle_mode") or "g3").lower()
    if mode in ("g0", "g1"):
        return base
    if any(re.search(r"(cả\s*[a-d]|tất\s*cả\s*(?:các|đều))", str(o or ""), re.IGNORECASE) for o in opts):
        return base
    fixed_opts = q.get("fixed_options") or []
    return _shuffle_indices_respecting_fixed(n, fixed_opts, rng)


def _make_tf_statement_order(q: Dict, should_shuffle_opts: bool, rng: random.Random) -> List[int]:
    stmts = q.get("statements") or []
    n = len(stmts)
    base = list(range(n))
    if not should_shuffle_opts or n < 2:
        return base
    mode = str(q.get("shuffle_mode") or "g3").lower()
    if mode in ("g0", "g1"):
        return base
    # Không đảo ý nếu phát biểu có tham chiếu lẫn nhau ("từ ý a", "như ý trên", "kết hợp a và b"...)
    if any(
        re.search(r"(ý\s*[a-d]|phát\s*biểu\s*[a-d]|như\s*trên|câu\s*trên)", str(s.get("text") or ""), re.IGNORECASE)
        for s in stmts
        if isinstance(s, dict)
    ):
        return base
    fixed_stmts = q.get("fixed_statements") or []
    return _shuffle_indices_respecting_fixed(n, fixed_stmts, rng)


def _generate_exam_code_for_session(conn, exam_id: int, shuffle_mode: str, rng: random.Random) -> str:
    if shuffle_mode == "none":
        return "0000"
    used_rows = conn.execute(
        "SELECT exam_code FROM student_review_sessions WHERE graded_exam_id = ? AND exam_code != ''",
        (int(exam_id),),
    ).fetchall()
    used_codes = {str(r["exam_code"]) for r in used_rows}
    if shuffle_mode == "unique_per_student":
        for _ in range(40):
            cand = str(rng.randint(1001, 9999))
            if cand not in used_codes:
                return cand
        return str(1001 + len(used_codes))
    # Với các chế độ trộn khác vẫn cấp mã đề 4 số duy nhất dễ đối chiếu
    for _ in range(25):
        cand = str(rng.randint(1001, 9999))
        if cand not in used_codes:
            return cand
    return f"{1001 + len(used_codes):04d}"


def _select_strict_from_pool(
    pool: List[Dict],
    level_targets: Dict[str, int],
    prev_ids: set,
    rng: random.Random,
    part_label: str,
) -> Tuple[List[Dict], str]:
    """
    Chọn câu hỏi ĐÚNG MỨC ĐỘ theo ma trận chặt; TUYỆT ĐỐI không tự lấy câu mức độ khác thay thế.
    """
    buckets: Dict[str, List[Dict]] = {k: [] for k in LEVEL_KEYS}
    for q in pool:
        lv = _norm_level_strict(q.get("cognitive_level"))
        buckets[lv].append(q)

    picked: List[Dict] = []
    for lv in LEVEL_KEYS:
        want = max(0, int(level_targets.get(lv) or 0))
        if want == 0:
            continue
        avail = buckets[lv]
        if len(avail) < want:
            return [], f"Không đủ câu hỏi phần {part_label} mức {LEVEL_LABELS[lv]} (cần {want}, hiện có {len(avail)})."
        fresh = [x for x in avail if str(x.get("id")) not in prev_ids]
        reused = [x for x in avail if str(x.get("id")) in prev_ids]
        rng.shuffle(fresh)
        rng.shuffle(reused)
        ordered = fresh + reused
        picked.extend(ordered[:want])
    return picked, ""


def _select_flexible_532(
    pool: List[Dict],
    count: int,
    prev_ids: set,
    rng: random.Random,
) -> List[Dict]:
    """Chọn `count` câu khi giáo viên không bật ma trận cứng (ưu tiên tỷ lệ 5:3:2 & tránh trùng lượt cũ)."""
    if not pool or count <= 0:
        return []
    actual_n = min(count, len(pool))
    # Tỷ lệ 5:3:2
    raw = {"nhan_biet": actual_n * 0.5, "thong_hieu": actual_n * 0.3, "van_dung": actual_n * 0.2}
    targets = {k: int(v) for k, v in raw.items()}
    rem = actual_n - sum(targets.values())
    for k in sorted(LEVEL_KEYS, key=lambda x: (raw[x] - targets[x], raw[x]), reverse=True):
        if rem <= 0:
            break
        targets[k] += 1
        rem -= 1

    buckets: Dict[str, List[Dict]] = {k: [] for k in LEVEL_KEYS}
    for q in pool:
        buckets[_norm_level_strict(q.get("cognitive_level"))].append(q)

    picked: List[Dict] = []
    picked_ids = set()
    leftovers: List[Dict] = []
    for lv in LEVEL_KEYS:
        fresh = [x for x in buckets[lv] if str(x.get("id")) not in prev_ids]
        reused = [x for x in buckets[lv] if str(x.get("id")) in prev_ids]
        rng.shuffle(fresh)
        rng.shuffle(reused)
        ordered = fresh + reused
        want = targets[lv]
        for q in ordered[:want]:
            picked.append(q)
            picked_ids.add(str(q.get("id")))
        leftovers.extend(ordered[want:])

    if len(picked) < actual_n and leftovers:
        rf = [x for x in leftovers if str(x.get("id")) not in prev_ids and str(x.get("id")) not in picked_ids]
        rr = [x for x in leftovers if str(x.get("id")) in prev_ids and str(x.get("id")) not in picked_ids]
        rng.shuffle(rf)
        rng.shuffle(rr)
        for q in (rf + rr):
            if len(picked) >= actual_n:
                break
            picked.append(q)
            picked_ids.add(str(q.get("id")))
    return picked


def _build_question_snapshot(part: str, q: Dict, has_explicit_level: bool = True) -> Dict[str, Any]:
    """Lưu bản chụp hoàn chỉnh câu hỏi (gồm đáp án chuẩn) trong questions_json phía máy chủ (chỉ gửi phần an toàn về client)."""
    lv = str(q.get("cognitive_level") or "").strip().lower()
    if lv not in LEVEL_KEYS:
        lv = "thong_hieu" if has_explicit_level else "unclassified"
    base = {
        "id": str(q.get("id") or ""),
        "topic_id": str(q.get("_topic_id") or ""),
        "lesson": str(q.get("lesson") or ""),
        "cognitive_level": lv,
        "images": q.get("images") or [],
        "image_sizes": q.get("image_sizes") or [],
        "tables": q.get("tables") or [],
        "table_merges": q.get("table_merges") or [],
        "explanation": str(q.get("explanation") or ""),
    }
    if part == "mcq":
        base["question"] = str(q.get("question") or "")
        base["options"] = list(q.get("options") or [])
        base["correct_index"] = q.get("correct_index")
    elif part == "true_false":
        base["stem"] = str(q.get("stem") or q.get("question") or "")
        base["statements"] = [
            {
                "key": str(s.get("key") or chr(97 + idx)),
                "text": str(s.get("text") or ""),
                "answer": s.get("answer"),
                "explanation": str(s.get("explanation") or ""),
                "cognitive_level": str(s.get("cognitive_level") or ""),
            }
            for idx, s in enumerate(q.get("statements") or [])
            if isinstance(s, dict)
        ]
    else:
        base["question"] = str(q.get("question") or "")
        acc = q.get("accepted_answers") or q.get("accepted") or []
        base["accepted_answers"] = [str(x).strip() for x in acc if str(x).strip()]
    return base


def build_graded_questions_spec(
    conn,
    exam: Dict,
    user_id: int,
    attempt_number: int = 1,
) -> Tuple[Optional[Dict], str, float, str]:
    """
    Sinh cấu trúc đề thực tế cho 1 lượt thi trong Phòng Kiểm tra lấy điểm:
    - Hỗ trợ 3 nguồn: `topic_bank`, `matrix` (chặt 3 mức độ), `mock_exam` (đề Thi thử Tốt nghiệp).
    - Hỗ trợ 5 chế độ trộn đề: `none`, `questions_only`, `options_only`, `both`, `unique_per_student`.
    - Ánh xạ chính xác đáp án MCQ & ý Đúng/Sai; bảo toàn cấu trúc câu liên kết & thang điểm.
    - Trả về: `(questions_payload, exam_code, max_score, error_message)`.
    """
    source_type = str(exam.get("source_type") or "topic_bank").strip().lower()
    shuffle_mode = str(exam.get("shuffle_mode") or "options_only").strip().lower()
    structure = _safe_json_loads(exam.get("structure_json"), {})
    if not structure:
        structure = build_default_structure(exam.get("quiz_type") or "mcq", int(exam.get("mcq_count") or 20))
    matrix = _safe_json_loads(exam.get("matrix_json"), {"enabled": False, "strict": False})

    rng = random.Random()
    if shuffle_mode == "none":
        should_shuffle_q = False
        should_shuffle_opt = False
    elif shuffle_mode == "questions_only":
        should_shuffle_q = True
        should_shuffle_opt = False
    elif shuffle_mode == "options_only":
        should_shuffle_q = False
        should_shuffle_opt = True
    else:  # 'both' or 'unique_per_student'
        should_shuffle_q = True
        should_shuffle_opt = True

    exam_code = _generate_exam_code_for_session(conn, int(exam["id"]), shuffle_mode, rng)

    # Lấy các ID câu đã gặp ở lượt gần nhất của cùng phòng để ưu tiên tránh lặp (nếu có nhiều lượt)
    prev_ids = set()
    prev_row = conn.execute(
        """
        SELECT questions_json FROM student_review_sessions
        WHERE user_id = ? AND graded_exam_id = ? AND status = 'submitted'
        ORDER BY id DESC LIMIT 1
        """,
        (int(user_id), int(exam["id"])),
    ).fetchone()
    if prev_row:
        pq = _safe_json_loads(prev_row["questions_json"], {})
        for part in ("mcq", "true_false", "short_answer"):
            for it in (pq.get(part) or []):
                if isinstance(it, dict) and it.get("id"):
                    prev_ids.add(str(it["id"]))

    sel_mcq: List[Dict] = []
    sel_tf: List[Dict] = []
    sel_sa: List[Dict] = []
    has_explicit_levels = True

    if source_type == "mock_exam":
        me_id = exam.get("mock_exam_id")
        if not me_id:
            return None, "", 0.0, "Phòng kiểm tra chưa gắn đề Thi thử Tốt nghiệp hợp lệ."
        me_row = conn.execute("SELECT * FROM mock_exams WHERE id = ?", (int(me_id),)).fetchone()
        if not me_row:
            return None, "", 0.0, "Không tìm thấy đề Thi thử Tốt nghiệp gốc."
        mc = _safe_json_loads(me_row["content_json"], {})
        sel_mcq = list(mc.get("mcq") or [])
        sel_tf = list(mc.get("true_false") or [])
        sel_sa = list(mc.get("short_answer") or [])
        has_explicit_levels = False
        if not (sel_mcq or sel_tf or sel_sa):
            return None, "", 0.0, "Đề Thi thử Tốt nghiệp không có câu hỏi."
    else:
        sel_topics = _safe_json_loads(exam.get("selected_topics_json"), [])
        if not sel_topics and exam.get("topic_id"):
            sel_topics = [exam["topic_id"]]
        sel_lessons = _safe_json_loads(exam.get("selected_lessons_json"), [])
        if not sel_lessons and exam.get("lesson_id") and exam.get("lesson_id") != "all":
            sel_lessons = [exam["lesson_id"]]

        bank = _collect_bank_questions(conn, sel_topics, sel_lessons)
        want_mcq = int((structure.get("mcq") or {}).get("count") or 0)
        want_tf = int((structure.get("true_false") or {}).get("count") or 0)
        want_sa = int((structure.get("short_answer") or {}).get("count") or 0)

        matrix_on = bool(matrix.get("enabled"))
        if matrix_on:
            if want_mcq > 0:
                sel_mcq, err = _select_strict_from_pool(bank["mcq"], matrix.get("mcq") or {}, prev_ids, rng, "Trắc nghiệm 4 đáp án")
                if err:
                    return None, "", 0.0, err
            if want_tf > 0:
                sel_tf, err = _select_strict_from_pool(bank["true_false"], matrix.get("true_false") or {}, prev_ids, rng, "Đúng/Sai")
                if err:
                    return None, "", 0.0, err
            if want_sa > 0:
                sel_sa, err = _select_strict_from_pool(bank["short_answer"], matrix.get("short_answer") or {}, prev_ids, rng, "Trả lời ngắn")
                if err:
                    return None, "", 0.0, err
        else:
            if want_mcq > 0:
                if len(bank["mcq"]) < want_mcq:
                    return None, "", 0.0, f"Ngân hàng không đủ câu Trắc nghiệm 4 đáp án (cần {want_mcq}, hiện có {len(bank['mcq'])})."
                sel_mcq = _select_flexible_532(bank["mcq"], want_mcq, prev_ids, rng)
            if want_tf > 0:
                if len(bank["true_false"]) < want_tf:
                    return None, "", 0.0, f"Ngân hàng không đủ câu Đúng/Sai (cần {want_tf}, hiện có {len(bank['true_false'])})."
                sel_tf = _select_flexible_532(bank["true_false"], want_tf, prev_ids, rng)
            if want_sa > 0:
                if len(bank["short_answer"]) < want_sa:
                    return None, "", 0.0, f"Ngân hàng không đủ câu Trả lời ngắn (cần {want_sa}, hiện có {len(bank['short_answer'])})."
                sel_sa = _select_flexible_532(bank["short_answer"], want_sa, prev_ids, rng)

    # Sắp xếp / trộn thứ tự câu theo chế độ trộn (bảo toàn nhóm liên kết)
    sel_mcq = _group_order_items(sel_mcq, should_shuffle_q, rng)
    sel_tf = _group_order_items(sel_tf, should_shuffle_q, rng)
    sel_sa = _group_order_items(sel_sa, should_shuffle_q, rng)

    # Tính điểm từng câu theo đúng thang điểm cấu trúc đã xác nhận (không tự ý đổi)
    if source_type == "mock_exam":
        pts_mcq = 0.25
        pts_tf = 1.0
        pts_sa = 0.25
        max_score = round(len(sel_mcq) * pts_mcq + len(sel_tf) * pts_tf + len(sel_sa) * pts_sa, 2)
    else:
        p_mcq_total = float((structure.get("mcq") or {}).get("points") or 0.0)
        p_tf_total = float((structure.get("true_false") or {}).get("points") or 0.0)
        p_sa_total = float((structure.get("short_answer") or {}).get("points") or 0.0)
        pts_mcq = round(p_mcq_total / len(sel_mcq), 6) if sel_mcq else 0.0
        pts_tf = round(p_tf_total / len(sel_tf), 6) if sel_tf else 0.0
        pts_sa = round(p_sa_total / len(sel_sa), 6) if sel_sa else 0.0
        max_score = round(
            (p_mcq_total if sel_mcq else 0.0)
            + (p_tf_total if sel_tf else 0.0)
            + (p_sa_total if sel_sa else 0.0),
            2,
        )
        if max_score <= 0:
            max_score = 10.0

    mcq_specs = []
    for q in sel_mcq:
        snap = _build_question_snapshot("mcq", q, has_explicit_level=has_explicit_levels)
        opt_order = _make_mcq_option_order(q, should_shuffle_opt, rng)
        mcq_specs.append(
            {
                "id": snap["id"],
                "cognitive_level": snap["cognitive_level"],
                "option_order": opt_order,
                "points": pts_mcq,
                "snapshot": snap,
            }
        )

    tf_specs = []
    for q in sel_tf:
        snap = _build_question_snapshot("true_false", q, has_explicit_level=has_explicit_levels)
        stmt_order = _make_tf_statement_order(q, should_shuffle_opt, rng)
        # Gắn mức độ từng ý theo đúng câu hỏi
        stmts = snap.get("statements") or []
        qlv = snap["cognitive_level"]
        st_levels = []
        for idx_s in stmt_order:
            st = stmts[idx_s] if idx_s < len(stmts) else {}
            slv = str(st.get("cognitive_level") or "").strip().lower()
            if slv in LEVEL_KEYS:
                st_levels.append(slv)
            else:
                st_levels.append(qlv)
        tf_specs.append(
            {
                "id": snap["id"],
                "cognitive_level": qlv,
                "statement_order": stmt_order,
                "statement_levels": st_levels,
                "points": pts_tf,
                "snapshot": snap,
            }
        )

    sa_specs = []
    for q in sel_sa:
        snap = _build_question_snapshot("short_answer", q, has_explicit_level=has_explicit_levels)
        sa_specs.append(
            {
                "id": snap["id"],
                "cognitive_level": snap["cognitive_level"],
                "points": pts_sa,
                "snapshot": snap,
            }
        )

    lv_dist = {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0, "unclassified": 0}
    for s in mcq_specs:
        lv_dist[s["cognitive_level"] if s["cognitive_level"] in lv_dist else "unclassified"] += 1
    for s in tf_specs:
        lv_dist[s["cognitive_level"] if s["cognitive_level"] in lv_dist else "unclassified"] += 1
    for s in sa_specs:
        lv_dist[s["cognitive_level"] if s["cognitive_level"] in lv_dist else "unclassified"] += 1

    payload = {
        "mcq": mcq_specs,
        "true_false": tf_specs,
        "short_answer": sa_specs,
        "level_distribution": lv_dist,
        "exam_code": exam_code,
        "shuffle_mode": shuffle_mode,
        "source_type": source_type,
        "mock_exam_id": exam.get("mock_exam_id"),
        "structure": structure,
        "attempt_number": int(attempt_number),
    }
    return payload, exam_code, max_score, ""


# ==============================================================================
# 3. QUẢN LÝ LƯỢT THI, TÍNH ĐIỂM CHÍNH THỨC & CẤP QUYỀN LÀM LẠI (GIAI ĐOẠN 2)
# ==============================================================================
def _session_effective_score(sess_row: Dict) -> Optional[float]:
    if sess_row.get("manual_score_override") is not None:
        return round(float(sess_row["manual_score_override"]), 2)
    res = _safe_json_loads(sess_row.get("result_json"), {})
    if res.get("score") is not None:
        return round(float(res["score"]), 2)
    return None


def compute_official_score_for_sessions(
    exam: Dict,
    submitted_sessions: List[Dict],
    manual_pick_uid: str = "",
) -> Dict[str, Any]:
    """
    Tính điểm chính thức theo 5 phương thức của phòng thi:
    - highest: Điểm cao nhất
    - latest: Điểm lần cuối
    - first: Điểm lần đầu
    - average: Trung bình các lượt hợp lệ (nếu tất cả đều bị gắn cờ thì tính trung bình tất cả lượt đã nộp)
    - manual: Giáo viên chọn thủ công 1 lượt (fallback về highest nếu chưa chọn)
    """
    policy = str(exam.get("scoring_policy") or "highest").strip().lower()
    if not submitted_sessions:
        return {
            "official_score": None,
            "official_session_uid": "",
            "average_score": None,
            "scoring_policy": policy,
        }

    scored = []
    for s in submitted_sessions:
        sc = _session_effective_score(s)
        if sc is not None:
            scored.append((s, sc))
    if not scored:
        return {
            "official_score": None,
            "official_session_uid": "",
            "average_score": None,
            "scoring_policy": policy,
        }

    avg_all = round(sum(sc for _, sc in scored) / len(scored), 2)

    if policy == "manual" and manual_pick_uid:
        match = next(((s, sc) for s, sc in scored if s["session_uid"] == manual_pick_uid), None)
        if match:
            return {
                "official_score": match[1],
                "official_session_uid": match[0]["session_uid"],
                "average_score": avg_all,
                "scoring_policy": policy,
            }

    if policy == "first":
        first_s, first_sc = scored[0]
        return {
            "official_score": first_sc,
            "official_session_uid": first_s["session_uid"],
            "average_score": avg_all,
            "scoring_policy": policy,
        }
    if policy == "latest":
        last_s, last_sc = scored[-1]
        return {
            "official_score": last_sc,
            "official_session_uid": last_s["session_uid"],
            "average_score": avg_all,
            "scoring_policy": policy,
        }
    if policy == "average":
        valid_scored = [
            (s, sc)
            for s, sc in scored
            if str(s.get("integrity_status") or "valid") in ("valid", "warning")
        ]
        target_list = valid_scored if valid_scored else scored
        avg_valid = round(sum(sc for _, sc in target_list) / len(target_list), 2)
        return {
            "official_score": avg_valid,
            "official_session_uid": target_list[-1][0]["session_uid"],
            "average_score": avg_all,
            "scoring_policy": policy,
        }

    # Mặc định: highest
    best_s, best_sc = max(scored, key=lambda pair: (pair[1], pair[0].get("id", 0)))
    return {
        "official_score": best_sc,
        "official_session_uid": best_s["session_uid"],
        "average_score": avg_all,
        "scoring_policy": policy,
    }


def evaluate_student_exam_eligibility(
    conn,
    exam: Dict,
    user_id: int,
    student_class: str = "",
) -> Dict[str, Any]:
    """
    Kiểm tra toàn bộ quyền & số lượt còn lại của học sinh tại 1 phòng thi ở phía máy chủ.
    """
    exam_id = int(exam["id"])
    sess_rows = conn.execute(
        """
        SELECT id, session_uid, attempt_number, status, started_at, submitted_at,
               integrity_status, result_json, submit_type, manual_score_override, exam_code
        FROM student_review_sessions
        WHERE user_id = ? AND graded_exam_id = ?
        ORDER BY id ASC
        """,
        (int(user_id), exam_id),
    ).fetchall()
    sessions = [dict(r) for r in sess_rows]
    submitted = [s for s in sessions if s["status"] == "submitted"]
    in_progress = next((s for s in reversed(sessions) if s["status"] == "in_progress"), None)

    grant_rows = conn.execute(
        """
        SELECT id, extra_attempts, reason, status, granted_by_name, granted_at
        FROM graded_exam_retake_grants
        WHERE exam_id = ? AND user_id = ? AND status = 'active'
        ORDER BY id ASC
        """,
        (exam_id, int(user_id)),
    ).fetchall()
    active_grants = [dict(g) for g in grant_rows]
    extra_from_grants = sum(max(1, int(g.get("extra_attempts") or 1)) for g in active_grants)

    pick_row = conn.execute(
        "SELECT session_uid FROM graded_exam_official_picks WHERE exam_id = ? AND user_id = ?",
        (exam_id, int(user_id)),
    ).fetchone()
    manual_pick_uid = pick_row["session_uid"] if pick_row else ""

    score_info = compute_official_score_for_sessions(exam, submitted, manual_pick_uid=manual_pick_uid)
    base_max = max(1, int(exam.get("max_attempts") or 1))
    retake_policy = str(exam.get("retake_policy") or "single").strip().lower()
    if retake_policy == "single":
        base_max = 1
    elif retake_policy == "teacher_granted_only":
        base_max = 1

    attempts_used = len(submitted)
    total_allowed = base_max + extra_from_grants
    attempts_remaining = max(0, total_allowed - attempts_used)

    eff_status, _ = compute_room_effective_status(exam)
    pub_mode = resolve_publish_mode(exam)

    attempts_brief = []
    for idx, s in enumerate(submitted, 1):
        sc = _session_effective_score(s)
        attempts_brief.append(
            {
                "attempt_number": int(s.get("attempt_number") or idx),
                "session_uid": s["session_uid"],
                "exam_code": s.get("exam_code") or "",
                "score": sc if pub_mode != "hidden" else None,
                "submitted_at": s.get("submitted_at") or "",
                "integrity_status": s.get("integrity_status") or "valid",
                "submit_type": s.get("submit_type") or "normal",
                "is_official": s["session_uid"] == score_info["official_session_uid"],
            }
        )

    can_start = False
    reason = ""
    consume_grant_id: Optional[int] = None

    if not is_student_allowed_in_exam(exam, student_class):
        reason = "Lớp của bạn chưa được phân quyền tham gia phòng kiểm tra này."
    elif in_progress is not None:
        can_start = True
        reason = "Đang có lượt thi chưa nộp — có thể tiếp tục làm bài."
    elif eff_status not in ("open", "in_progress"):
        reason = f"Phòng kiểm tra hiện đang ở trạng thái '{ROOM_STATUS_META.get(eff_status, {}).get('label', eff_status)}'."
    elif attempts_used == 0:
        can_start = True
    else:
        # Đã hoàn thành ít nhất 1 lượt -> kiểm tra chính sách làm lại & quyền cấp riêng
        if extra_from_grants > 0:
            can_start = True
            consume_grant_id = int(active_grants[0]["id"])
        elif attempts_used >= base_max:
            reason = f"Bạn đã sử dụng hết {attempts_used}/{base_max} lượt làm bài của phòng thi này."
        elif retake_policy == "single":
            reason = "Phòng kiểm tra này chỉ cho phép làm 1 lượt duy nhất."
        elif retake_policy == "teacher_granted_only":
            reason = "Cần Giáo viên cấp quyền làm lại riêng để thực hiện lượt tiếp theo."
        elif retake_policy == "below_pass_score":
            pass_sc = float(exam.get("pass_score") if exam.get("pass_score") is not None else 5.0)
            best_sc = max((_session_effective_score(s) or 0.0) for s in submitted)
            if best_sc >= pass_sc:
                reason = f"Bạn đã đạt điểm yêu cầu ({best_sc} ≥ {pass_sc}đ) nên không cần làm lại."
            else:
                can_start = True
        elif retake_policy == "scheduled":
            now_dt = now_vn()
            ro = parse_vn_datetime(exam.get("retake_opens_at")) if exam.get("retake_opens_at") else None
            rc = parse_vn_datetime(exam.get("retake_closes_at")) if exam.get("retake_closes_at") else None
            if ro and now_dt < ro:
                reason = f"Chưa đến lịch làm lại ({format_vn_display(exam.get('retake_opens_at'))})."
            elif rc and now_dt > rc:
                reason = "Đã hết khung giờ làm lại do Giáo viên quy định."
            else:
                can_start = True
        else:  # any_up_to_max
            can_start = True

    return {
        "can_start": can_start,
        "reason": reason,
        "in_progress_session_uid": in_progress["session_uid"] if in_progress else "",
        "next_attempt_number": attempts_used + 1,
        "attempts_used": attempts_used,
        "base_max_attempts": base_max,
        "extra_grant_attempts": extra_from_grants,
        "total_allowed_attempts": total_allowed,
        "attempts_remaining": attempts_remaining,
        "consume_grant_id": consume_grant_id,
        "official_score": score_info["official_score"],
        "official_session_uid": score_info["official_session_uid"],
        "average_score": score_info["average_score"],
        "scoring_policy": score_info["scoring_policy"],
        "attempts_brief": attempts_brief,
    }


def consume_retake_grant(conn, grant_id: int, session_uid: str):
    if not grant_id:
        return
    row = conn.execute("SELECT extra_attempts FROM graded_exam_retake_grants WHERE id = ?", (int(grant_id),)).fetchone()
    if not row:
        return
    rem = max(0, int(row["extra_attempts"] or 1) - 1)
    if rem == 0:
        conn.execute(
            "UPDATE graded_exam_retake_grants SET status = 'used', extra_attempts = 0, used_session_uid = ? WHERE id = ?",
            (session_uid, int(grant_id)),
        )
    else:
        conn.execute(
            "UPDATE graded_exam_retake_grants SET extra_attempts = ?, used_session_uid = ? WHERE id = ?",
            (rem, session_uid, int(grant_id)),
        )


def build_room_attempts_matrix(conn, exam_id: int, class_filter: str = "", search: str = "") -> Tuple[int, Dict]:
    """Trả về bảng ma trận nhiều lượt thi (Lượt 1, Lượt 2, Lượt 3...) & quyền làm lại của từng học sinh trong phòng."""
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}

    # Lấy tập học sinh mục tiêu (theo lớp phân quyền nếu bật, + mọi HS đã có lượt làm bài)
    allowed_classes = _safe_json_loads(exam.get("allowed_classes_json"), [])
    restrict = bool(exam.get("restrict_by_class", 0))

    sess_rows = conn.execute(
        """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.graded_exam_id = ? AND u.role = 'student'
        ORDER BY s.id ASC
        """,
        (int(exam_id),),
    ).fetchall()

    sessions_by_uid: Dict[int, List[Dict]] = {}
    student_map: Dict[int, Dict] = {}
    for r in sess_rows:
        d = dict(r)
        uid = int(d["user_id"])
        sessions_by_uid.setdefault(uid, []).append(d)
        if uid not in student_map:
            student_map[uid] = {
                "id": uid,
                "username": d["username"],
                "full_name": d["full_name"],
                "class_name": d.get("class_name") or "",
                "school_name": d.get("school_name") or "",
            }

    if restrict and allowed_classes:
        ph = ",".join("?" for _ in allowed_classes)
        st_rows = conn.execute(
            f"SELECT id, username, full_name, class_name, school_name FROM users WHERE role = 'student' AND class_name IN ({ph}) ORDER BY class_name ASC, username ASC",
            allowed_classes,
        ).fetchall()
    else:
        st_rows = conn.execute(
            "SELECT id, username, full_name, class_name, school_name FROM users WHERE role = 'student' ORDER BY class_name ASC, username ASC"
        ).fetchall()

    for sr in st_rows:
        uid = int(sr["id"])
        if uid not in student_map:
            student_map[uid] = {
                "id": uid,
                "username": sr["username"],
                "full_name": sr["full_name"],
                "class_name": sr["class_name"] or "",
                "school_name": sr["school_name"] or "",
            }

    # Lấy danh sách manual picks & retake grants
    picks_map = {
        int(r["user_id"]): r["session_uid"]
        for r in conn.execute(
            "SELECT user_id, session_uid FROM graded_exam_official_picks WHERE exam_id = ?",
            (int(exam_id),),
        ).fetchall()
    }
    grants_rows = conn.execute(
        """
        SELECT g.*, u.username, u.full_name, u.class_name
        FROM graded_exam_retake_grants g
        JOIN users u ON u.id = g.user_id
        WHERE g.exam_id = ?
        ORDER BY g.id DESC
        """,
        (int(exam_id),),
    ).fetchall()
    grants_list = [dict(g) for g in grants_rows]
    active_grants_by_user: Dict[int, List[Dict]] = {}
    for g in grants_list:
        if g["status"] == "active":
            active_grants_by_user.setdefault(int(g["user_id"]), []).append(g)

    base_max = max(1, int(exam.get("max_attempts") or 1))
    if str(exam.get("retake_policy") or "single") in ("single", "teacher_granted_only"):
        base_max = 1

    q_search = str(search or "").strip().lower()
    rows_out = []
    max_attempt_col = base_max

    for st in sorted(student_map.values(), key=lambda x: (x["class_name"], x["username"])):
        if class_filter and st["class_name"] != class_filter:
            continue
        if q_search and q_search not in f"{st['full_name']} {st['username']} {st['class_name']}".lower():
            continue
        uid = st["id"]
        st_sess = sessions_by_uid.get(uid, [])
        submitted = [s for s in st_sess if s["status"] == "submitted"]
        in_prog = next((s for s in reversed(st_sess) if s["status"] == "in_progress"), None)
        u_grants = active_grants_by_user.get(uid, [])
        extra_g = sum(max(1, int(g.get("extra_attempts") or 1)) for g in u_grants)
        total_allowed = base_max + extra_g
        max_attempt_col = max(max_attempt_col, len(st_sess), total_allowed)

        score_info = compute_official_score_for_sessions(exam, submitted, manual_pick_uid=picks_map.get(uid, ""))
        attempts_detail = []
        for idx, s in enumerate(st_sess, 1):
            res = _safe_json_loads(s.get("result_json"), {})
            sc = _session_effective_score(s)
            attempts_detail.append(
                {
                    "attempt_number": int(s.get("attempt_number") or idx),
                    "session_uid": s["session_uid"],
                    "exam_code": s.get("exam_code") or "",
                    "status": s["status"],
                    "score": sc,
                    "raw_score": res.get("score"),
                    "manual_score_override": s.get("manual_score_override"),
                    "max_score": float(s.get("max_score") or 10.0),
                    "started_at": s.get("started_at") or "",
                    "submitted_at": s.get("submitted_at") or "",
                    "duration_seconds": res.get("duration_seconds") or 0,
                    "violation_count": int(s.get("violation_count") or 0),
                    "integrity_status": s.get("integrity_status") or "valid",
                    "submit_type": s.get("submit_type") or ("normal" if s["status"] == "submitted" else ""),
                    "is_official": s["session_uid"] == score_info["official_session_uid"],
                }
            )

        rows_out.append(
            {
                "user_id": uid,
                "username": st["username"],
                "full_name": st["full_name"],
                "class_name": st["class_name"],
                "school_name": st["school_name"],
                "attempts": attempts_detail,
                "attempts_used": len(submitted),
                "in_progress": bool(in_prog),
                "total_allowed_attempts": total_allowed,
                "attempts_remaining": max(0, total_allowed - len(submitted)),
                "official_score": score_info["official_score"],
                "official_session_uid": score_info["official_session_uid"],
                "average_score": score_info["average_score"],
                "active_grants": u_grants,
            }
        )

    return 200, {
        "exam_id": int(exam_id),
        "exam_uid": exam["exam_uid"],
        "exam_title": exam["title"],
        "scoring_policy": str(exam.get("scoring_policy") or "highest"),
        "max_attempts": int(exam.get("max_attempts") or 1),
        "retake_policy": str(exam.get("retake_policy") or "single"),
        "pass_score": float(exam.get("pass_score") if exam.get("pass_score") is not None else 5.0),
        "max_attempt_columns": min(10, max(1, max_attempt_col)),
        "students": rows_out,
        "grants_history": grants_list[:150],
    }


def grant_student_retake(conn, exam_id: int, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}
    raw_uid = body.get("user_id")
    if not raw_uid or not str(raw_uid).isdigit():
        return 400, {"error": "Vui lòng chọn học sinh cần cấp thêm lượt làm bài."}
    target_uid = int(raw_uid)
    st = conn.execute("SELECT id, username, full_name, class_name FROM users WHERE id = ? AND role = 'student'", (target_uid,)).fetchone()
    if not st:
        return 404, {"error": "Không tìm thấy tài khoản học sinh."}
    extra_attempts = max(1, min(5, int(body.get("extra_attempts") or 1)))
    reason = str(body.get("reason") or "").strip()[:480]
    if not reason:
        return 400, {"error": "Vui lòng nhập lý do cấp thêm lượt làm bài."}
    ts = now_iso()
    cur = conn.execute(
        """
        INSERT INTO graded_exam_retake_grants
        (exam_id, user_id, extra_attempts, reason, status, granted_by, granted_by_name, granted_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
        """,
        (
            int(exam_id),
            target_uid,
            extra_attempts,
            reason,
            int(staff_user["id"]),
            str(staff_user.get("full_name") or staff_user.get("username") or ""),
            ts,
        ),
    )
    gid = cur.lastrowid
    log_exam_audit(
        conn,
        action="grant_retake",
        actor=staff_user,
        exam_id=int(exam_id),
        target_user_id=target_uid,
        detail={"grant_id": gid, "extra_attempts": extra_attempts, "reason": reason},
        commit=False,
    )
    conn.commit()
    return 201, {
        "ok": True,
        "grant_id": gid,
        "message": f"Đã cấp thêm {extra_attempts} lượt làm bài cho học sinh {st['full_name']} (@{st['username']}).",
    }


def revoke_retake_grant(conn, exam_id: int, grant_id: int, staff_user: Dict) -> Tuple[int, Dict]:
    row = conn.execute(
        "SELECT * FROM graded_exam_retake_grants WHERE id = ? AND exam_id = ?",
        (int(grant_id), int(exam_id)),
    ).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy quyền làm lại cần thu hồi."}
    if row["status"] != "active":
        return 400, {"error": "Quyền làm lại này đã được sử dụng hoặc đã thu hồi trước đó."}
    ts = now_iso()
    conn.execute(
        """
        UPDATE graded_exam_retake_grants
        SET status = 'revoked', revoked_by = ?, revoked_by_name = ?, revoked_at = ?
        WHERE id = ?
        """,
        (
            int(staff_user["id"]),
            str(staff_user.get("full_name") or staff_user.get("username") or ""),
            ts,
            int(grant_id),
        ),
    )
    log_exam_audit(
        conn,
        action="revoke_retake",
        actor=staff_user,
        exam_id=int(exam_id),
        target_user_id=int(row["user_id"]),
        detail={"grant_id": int(grant_id)},
        commit=False,
    )
    conn.commit()
    return 200, {"ok": True, "message": "Đã thu hồi quyền làm lại chưa sử dụng."}


def set_manual_official_attempt(conn, exam_id: int, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}
    session_uid = str(body.get("session_uid") or "").strip()
    if not session_uid:
        return 400, {"error": "Thiếu session_uid của lượt thi được chọn."}
    srow = conn.execute(
        "SELECT * FROM student_review_sessions WHERE session_uid = ? AND graded_exam_id = ? AND status = 'submitted'",
        (session_uid, int(exam_id)),
    ).fetchone()
    if not srow:
        return 404, {"error": "Không tìm thấy lượt thi đã nộp tương ứng trong phòng này."}
    uid = int(srow["user_id"])
    note = str(body.get("note") or "").strip()[:480]
    ts = now_iso()
    actor_name = str(staff_user.get("full_name") or staff_user.get("username") or "")
    if IS_MYSQL:
        conn.execute(
            """
            INSERT INTO graded_exam_official_picks (exam_id, user_id, session_uid, picked_by, picked_by_name, picked_at, note)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                session_uid = VALUES(session_uid),
                picked_by = VALUES(picked_by),
                picked_by_name = VALUES(picked_by_name),
                picked_at = VALUES(picked_at),
                note = VALUES(note)
            """,
            (int(exam_id), uid, session_uid, int(staff_user["id"]), actor_name, ts, note),
        )
    else:
        conn.execute(
            """
            INSERT INTO graded_exam_official_picks (exam_id, user_id, session_uid, picked_by, picked_by_name, picked_at, note)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(exam_id, user_id) DO UPDATE SET
                session_uid = excluded.session_uid,
                picked_by = excluded.picked_by,
                picked_by_name = excluded.picked_by_name,
                picked_at = excluded.picked_at,
                note = excluded.note
            """,
            (int(exam_id), uid, session_uid, int(staff_user["id"]), actor_name, ts, note),
        )
    log_exam_audit(
        conn,
        action="pick_official_attempt",
        actor=staff_user,
        exam_id=int(exam_id),
        session_uid=session_uid,
        target_user_id=uid,
        detail={"attempt_number": int(srow["attempt_number"] or 1), "note": note},
        commit=False,
    )
    conn.commit()
    return 200, {"ok": True, "message": f"Đã ghi nhận Lượt {srow['attempt_number'] or 1} làm kết quả chính thức."}


# ==============================================================================
# 4. DASHBOARD GIÁM SÁT TRỰC TIẾP, CƯỠNG CHẾ THU BÀI & GIA HẠN (GIAI ĐOẠN 3)
# ==============================================================================
def build_live_room_monitor(conn, exam_id: int, class_filter: str = "") -> Tuple[int, Dict]:
    """
    Dashboard giám sát trực tiếp phòng kiểm tra:
    - 6 KPI: tổng HS phân quyền, đã vào phòng, đang làm bài, đã nộp, có cảnh báo, mất kết nối.
    - Bảng trực tiếp từng HS (thời gian còn lại theo đồng hồ máy chủ, tiến độ, vi phạm, trạng thái).
    - Luồng cảnh báo mới nhất (để GV nhận cảnh báo tức thì & bật âm báo).
    """
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}

    allowed_classes = _safe_json_loads(exam.get("allowed_classes_json"), [])
    restrict = bool(exam.get("restrict_by_class", 0))

    if restrict and allowed_classes:
        ph = ",".join("?" for _ in allowed_classes)
        roster_rows = conn.execute(
            f"SELECT id, username, full_name, class_name, school_name FROM users WHERE role = 'student' AND class_name IN ({ph}) ORDER BY class_name ASC, username ASC",
            allowed_classes,
        ).fetchall()
    else:
        roster_rows = conn.execute(
            "SELECT id, username, full_name, class_name, school_name FROM users WHERE role = 'student' ORDER BY class_name ASC, username ASC"
        ).fetchall()

    roster_map: Dict[int, Dict] = {}
    for r in roster_rows:
        roster_map[int(r["id"])] = dict(r)

    sess_rows = conn.execute(
        """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.graded_exam_id = ? AND u.role = 'student'
        ORDER BY s.id ASC
        """,
        (int(exam_id),),
    ).fetchall()

    # Đảm bảo học sinh đã vào thi luôn hiện trong bảng
    sessions_by_user: Dict[int, List[Dict]] = {}
    for r in sess_rows:
        d = dict(r)
        uid = int(d["user_id"])
        sessions_by_user.setdefault(uid, []).append(d)
        if uid not in roster_map:
            roster_map[uid] = {
                "id": uid,
                "username": d["username"],
                "full_name": d["full_name"],
                "class_name": d.get("class_name") or "",
                "school_name": d.get("school_name") or "",
            }

    # Tự động thu các bài đã hết giờ quá 5 giây theo đồng hồ máy chủ
    now_dt = now_vn()
    from progress_control import submit_review_session

    auto_closed = 0
    for uid, s_list in sessions_by_user.items():
        for idx, s in enumerate(s_list):
            if s["status"] == "in_progress":
                exp_dt = parse_vn_datetime(s.get("expires_at"))
                if exp_dt and (now_dt - exp_dt).total_seconds() >= 5:
                    sub_res = submit_review_session(
                        conn,
                        user_id=uid,
                        session_uid=s["session_uid"],
                        answers_override=None,
                        auto_timeout=True,
                        submit_type="auto_timeout",
                    )
                    if sub_res.get("ok"):
                        refreshed = conn.execute(
                            "SELECT * FROM student_review_sessions WHERE session_uid = ?",
                            (s["session_uid"],),
                        ).fetchone()
                        if refreshed:
                            s_list[idx] = {**s, **dict(refreshed)}
                            auto_closed += 1

    # Luồng sự kiện cảnh báo trực tiếp mới nhất trong phòng
    ev_rows = conn.execute(
        """
        SELECT ev.id, ev.session_uid, ev.user_id, ev.event_type, ev.away_seconds, ev.detail, ev.created_at,
               u.username, u.full_name, u.class_name
        FROM exam_proctor_events ev
        JOIN users u ON u.id = ev.user_id
        WHERE ev.exam_id = ?
        ORDER BY ev.id DESC
        LIMIT 60
        """,
        (int(exam_id),),
    ).fetchall()
    recent_alerts = []
    latest_event_by_session: Dict[str, Dict] = {}
    for er in ev_rows:
        ed = dict(er)
        if class_filter and (ed.get("class_name") or "") != class_filter:
            continue
        ed["event_label"] = VALID_EVENT_TYPES.get(ed["event_type"], ed["event_type"])
        ed["is_technical"] = ed["event_type"] in TECHNICAL_EVENT_TYPES
        recent_alerts.append(ed)
        if ed["session_uid"] not in latest_event_by_session:
            latest_event_by_session[ed["session_uid"]] = ed

    kpi = {
        "total_assigned": 0,
        "entered": 0,
        "in_progress": 0,
        "submitted": 0,
        "warning": 0,
        "disconnected": 0,
        "not_entered": 0,
    }
    rows_out = []
    for st in sorted(roster_map.values(), key=lambda x: (x["class_name"], x["username"])):
        if class_filter and st["class_name"] != class_filter:
            continue
        uid = int(st["id"])
        kpi["total_assigned"] += 1
        st_sess = sessions_by_user.get(uid, [])
        if not st_sess:
            kpi["not_entered"] += 1
            rows_out.append(
                {
                    "user_id": uid,
                    "username": st["username"],
                    "full_name": st["full_name"],
                    "class_name": st["class_name"],
                    "live_state": "not_entered",
                    "live_state_label": "Chưa vào phòng",
                    "session_uid": "",
                    "attempt_number": 0,
                    "exam_code": "",
                    "remaining_seconds": None,
                    "answered_count": 0,
                    "total_questions": 0,
                    "violation_count": 0,
                    "total_away_seconds": 0,
                    "integrity_status": "valid",
                    "score": None,
                    "submit_type": "",
                    "last_heartbeat_at": "",
                    "latest_event": None,
                }
            )
            continue

        kpi["entered"] += 1
        cur_s = next((s for s in reversed(st_sess) if s["status"] == "in_progress"), st_sess[-1])
        ans_obj = _safe_json_loads(cur_s.get("answers_json"), {})
        q_spec = _safe_json_loads(cur_s.get("questions_json"), {})
        ans_mcq = ans_obj.get("mcq") or {}
        ans_tf = ans_obj.get("true_false") or {}
        ans_sa = ans_obj.get("short_answer") or {}
        answered_cnt = (
            sum(1 for q in (q_spec.get("mcq") or []) if ans_mcq.get(str(q.get("id"))) is not None and str(ans_mcq.get(str(q.get("id")))) != "")
            + sum(
                1
                for q in (q_spec.get("true_false") or [])
                if any(ans_tf.get(f"{q.get('id')}:{k}") is not None for k in ("a", "b", "c", "d"))
            )
            + sum(1 for q in (q_spec.get("short_answer") or []) if str(ans_sa.get(str(q.get("id"))) or "").strip() != "")
        )
        tot_q = int(cur_s.get("question_count") or 0)
        vc = int(cur_s.get("violation_count") or 0)
        aw = int(cur_s.get("total_away_seconds") or 0)
        ist = str(cur_s.get("integrity_status") or "valid")
        hb_ts = cur_s.get("last_heartbeat_at") or cur_s.get("updated_at") or cur_s.get("started_at") or ""
        hb_dt = parse_vn_datetime(hb_ts) if hb_ts else None
        hb_gap = (now_dt - hb_dt).total_seconds() if hb_dt else 0

        if cur_s["status"] == "in_progress":
            exp_dt = parse_vn_datetime(cur_s.get("expires_at")) or now_dt
            rem_sec = max(0, int((exp_dt - now_dt).total_seconds()))
            is_disc = hb_gap > 35
            kpi["in_progress"] += 1
            if is_disc:
                kpi["disconnected"] += 1
            if vc > 0 or ist in ("warning", "flagged"):
                kpi["warning"] += 1
            if is_disc:
                live_state, live_label = "disconnected", "Mất kết nối"
            elif vc > 0 or ist in ("warning", "flagged"):
                live_state, live_label = "warning", "Cảnh báo"
            else:
                live_state, live_label = "in_progress", "Đang thi"
        else:
            rem_sec = 0
            kpi["submitted"] += 1
            if vc > 0 or ist in ("warning", "flagged", "auto_submitted"):
                kpi["warning"] += 1
            st_type = str(cur_s.get("submit_type") or "normal")
            if st_type == "teacher_forced":
                live_state, live_label = "submitted", "GV thu bài"
            elif st_type == "auto_violation":
                live_state, live_label = "flagged", "Tự thu (vi phạm)"
            elif st_type == "auto_timeout":
                live_state, live_label = "submitted", "Hết giờ nộp"
            else:
                live_state, live_label = "submitted", "Đã nộp"

        rows_out.append(
            {
                "user_id": uid,
                "username": st["username"],
                "full_name": st["full_name"],
                "class_name": st["class_name"],
                "live_state": live_state,
                "live_state_label": live_label,
                "session_uid": cur_s["session_uid"],
                "attempt_number": int(cur_s.get("attempt_number") or 1),
                "attempts_total": len(st_sess),
                "exam_code": cur_s.get("exam_code") or "",
                "remaining_seconds": rem_sec,
                "answered_count": answered_cnt,
                "total_questions": tot_q,
                "violation_count": vc,
                "total_away_seconds": aw,
                "max_violations": int(exam.get("max_violations") or 3),
                "integrity_status": ist,
                "score": _session_effective_score(cur_s) if cur_s["status"] == "submitted" else None,
                "max_score": float(cur_s.get("max_score") or 10.0),
                "submit_type": cur_s.get("submit_type") or "",
                "last_heartbeat_at": hb_ts,
                "heartbeat_gap_seconds": int(max(0, hb_gap)),
                "latest_event": latest_event_by_session.get(cur_s["session_uid"]),
            }
        )

    # Sắp xếp ưu tiên: Cảnh báo / Mất kết nối / Đang thi lên trên cùng
    priority = {"warning": 0, "disconnected": 1, "in_progress": 2, "flagged": 3, "submitted": 4, "not_entered": 5}
    rows_out.sort(key=lambda x: (priority.get(x["live_state"], 9), x["class_name"], x["username"]))

    eff_status, _ = compute_room_effective_status(exam, in_progress_count=kpi["in_progress"])
    return 200, {
        "server_time": now_iso(),
        "exam_id": int(exam_id),
        "exam_uid": exam["exam_uid"],
        "exam_title": exam["title"],
        "effective_status": eff_status,
        "effective_status_label": ROOM_STATUS_META.get(eff_status, ROOM_STATUS_META["open"])["label"],
        "kpi": kpi,
        "students": rows_out,
        "recent_alerts": recent_alerts,
        "latest_alert_id": int(recent_alerts[0]["id"]) if recent_alerts else 0,
        "auto_closed_count": auto_closed,
    }


def force_submit_room_sessions(
    conn,
    exam_id: int,
    staff_user: Dict,
    body: Dict,
) -> Tuple[int, Dict]:
    """
    Cưỡng chế thu bài:
    - scope = 'selected' (session_uids: [...]) -> thu bài 1 hoặc nhiều học sinh
    - scope = 'all' -> thu bài toàn bộ học sinh đang làm bài trong phòng
    """
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}

    scope = str(body.get("scope") or "selected").strip().lower()
    reason = str(body.get("reason") or "Giáo viên cưỡng chế thu bài").strip()[:240]
    raw_uids = body.get("session_uids") or []
    if isinstance(raw_uids, str):
        raw_uids = [raw_uids]
    target_uids = [str(x).strip() for x in raw_uids if str(x).strip()]

    if scope == "all":
        rows = conn.execute(
            "SELECT session_uid, user_id FROM student_review_sessions WHERE graded_exam_id = ? AND status = 'in_progress'",
            (int(exam_id),),
        ).fetchall()
    else:
        if not target_uids:
            return 400, {"error": "Vui lòng chọn ít nhất một học sinh đang làm bài để cưỡng chế thu bài."}
        ph = ",".join("?" for _ in target_uids)
        rows = conn.execute(
            f"SELECT session_uid, user_id FROM student_review_sessions WHERE graded_exam_id = ? AND status = 'in_progress' AND session_uid IN ({ph})",
            [int(exam_id)] + target_uids,
        ).fetchall()

    if not rows:
        return 400, {"error": "Không có học sinh nào đang trong trạng thái làm bài để thu bài."}

    from progress_control import submit_review_session

    actor_id = int(staff_user["id"])
    actor_name = str(staff_user.get("full_name") or staff_user.get("username") or "Giáo viên")
    forced_results = []
    ts = now_iso()

    for r in rows:
        suid = r["session_uid"]
        uid = int(r["user_id"])
        # Ghi sự kiện cưỡng chế thu bài
        conn.execute(
            """
            INSERT INTO exam_proctor_events
            (session_uid, user_id, exam_id, event_type, away_seconds, detail, client_ts, created_at)
            VALUES (?, ?, ?, 'teacher_forced_submit', 0, ?, '', ?)
            """,
            (suid, uid, int(exam_id), f"{actor_name}: {reason}", ts),
        )
        sub = submit_review_session(
            conn,
            user_id=uid,
            session_uid=suid,
            answers_override=None,
            auto_timeout=True,
            forced_reason=f"Giáo viên ({actor_name}) cưỡng chế thu bài: {reason}",
            submit_type="teacher_forced",
            forced_by=actor_id,
            forced_by_name=actor_name,
        )
        forced_results.append(
            {
                "session_uid": suid,
                "user_id": uid,
                "ok": bool(sub.get("ok")),
                "score": (sub.get("session") or {}).get("result", {}).get("score"),
            }
        )

    log_exam_audit(
        conn,
        action="force_submit",
        actor=staff_user,
        exam_id=int(exam_id),
        detail={
            "scope": scope,
            "reason": reason,
            "count": len(forced_results),
            "session_uids": [x["session_uid"] for x in forced_results],
        },
        commit=True,
    )

    return 200, {
        "ok": True,
        "forced_count": len(forced_results),
        "results": forced_results,
        "message": f"Đã cưỡng chế thu bài & chấm điểm ngay cho {len(forced_results)} học sinh.",
    }


def extend_room_or_session_time(conn, exam_id: int, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    """Gia hạn thêm thời gian làm bài cho toàn phòng (kèm đóng phòng nếu có) hoặc cho từng phiên đang thi."""
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}
    add_minutes = int(body.get("add_minutes") or 0)
    if add_minutes < 1 or add_minutes > 120:
        return 400, {"error": "Thời gian gia hạn phải từ 1 đến 120 phút."}
    session_uid = str(body.get("session_uid") or "").strip()
    reason = str(body.get("reason") or f"Gia hạn thêm {add_minutes} phút").strip()[:240]
    add_sec = add_minutes * 60
    ts = now_iso()

    if session_uid:
        srow = conn.execute(
            "SELECT * FROM student_review_sessions WHERE session_uid = ? AND graded_exam_id = ? AND status = 'in_progress'",
            (session_uid, int(exam_id)),
        ).fetchone()
        if not srow:
            return 404, {"error": "Không tìm thấy phiên đang thi cần gia hạn."}
        base_exp = parse_vn_datetime(srow["expires_at"]) or now_vn()
        new_exp = (max(base_exp, now_vn()) + timedelta(seconds=add_sec)).isoformat(timespec="seconds")
        new_dur = int(srow["duration_seconds"] or 900) + add_sec
        new_extra = int(srow["extra_seconds"] or 0) + add_sec
        conn.execute(
            "UPDATE student_review_sessions SET expires_at = ?, duration_seconds = ?, extra_seconds = ?, updated_at = ? WHERE session_uid = ?",
            (new_exp, new_dur, new_extra, ts, session_uid),
        )
        log_exam_audit(
            conn,
            action="extend_session_time",
            actor=staff_user,
            exam_id=int(exam_id),
            session_uid=session_uid,
            target_user_id=int(srow["user_id"]),
            detail={"add_minutes": add_minutes, "new_expires_at": new_exp, "reason": reason},
            commit=True,
        )
        return 200, {
            "ok": True,
            "new_expires_at": new_exp,
            "message": f"Đã gia hạn thêm {add_minutes} phút cho phiên làm bài.",
        }

    # Gia hạn toàn phòng: cập nhật extra_minutes, kéo dài closes_at (nếu có) và toàn bộ phiên đang thi
    new_room_extra = int(exam.get("extra_minutes") or 0) + add_minutes
    new_closes = exam.get("closes_at") or ""
    if new_closes:
        cl_dt = parse_vn_datetime(new_closes)
        if cl_dt:
            new_closes = (max(cl_dt, now_vn()) + timedelta(minutes=add_minutes)).isoformat(timespec="seconds")
    conn.execute(
        "UPDATE graded_review_exams SET extra_minutes = ?, closes_at = ?, updated_at = ? WHERE id = ?",
        (new_room_extra, new_closes, ts, int(exam_id)),
    )
    active_rows = conn.execute(
        "SELECT session_uid, expires_at, duration_seconds, extra_seconds FROM student_review_sessions WHERE graded_exam_id = ? AND status = 'in_progress'",
        (int(exam_id),),
    ).fetchall()
    for ar in active_rows:
        base_exp = parse_vn_datetime(ar["expires_at"]) or now_vn()
        nexp = (max(base_exp, now_vn()) + timedelta(seconds=add_sec)).isoformat(timespec="seconds")
        conn.execute(
            "UPDATE student_review_sessions SET expires_at = ?, duration_seconds = ?, extra_seconds = ?, updated_at = ? WHERE session_uid = ?",
            (nexp, int(ar["duration_seconds"] or 900) + add_sec, int(ar["extra_seconds"] or 0) + add_sec, ts, ar["session_uid"]),
        )
    log_exam_audit(
        conn,
        action="extend_room_time",
        actor=staff_user,
        exam_id=int(exam_id),
        detail={"add_minutes": add_minutes, "active_sessions_extended": len(active_rows), "reason": reason},
        commit=True,
    )
    return 200, {
        "ok": True,
        "extended_sessions": len(active_rows),
        "new_extra_minutes": new_room_extra,
        "new_closes_at": new_closes,
        "message": f"Đã gia hạn thêm {add_minutes} phút cho phòng kiểm tra ({len(active_rows)} học sinh đang thi được cộng giờ ngay).",
    }


# ==============================================================================
# 5. LỊCH SỬ LÀM BÀI, TRA CỨU CHI TIẾT & ĐIỀU CHỈNH CÓ NHẬT KÝ (GIAI ĐOẠN 4)
# ==============================================================================
def search_graded_exam_history(
    conn,
    exam_id: Optional[int] = None,
    class_name: str = "",
    query: str = "",
    date_from: str = "",
    date_to: str = "",
    user_id: Optional[int] = None,
    limit: int = 300,
) -> Dict[str, Any]:
    """Tra cứu lịch sử làm bài toàn diện theo Họ tên, SBD, Lớp, Tên phòng, Ngày kiểm tra."""
    sql = """
        SELECT s.id, s.session_uid, s.user_id, s.graded_exam_id, s.attempt_number, s.exam_code,
               s.topic_id, s.quiz_type, s.question_count, s.duration_seconds, s.max_score,
               s.status, s.submit_type, s.forced_by_name, s.forced_submit_reason,
               s.result_json, s.started_at, s.submitted_at, s.violation_count,
               s.total_away_seconds, s.integrity_status, s.manual_score_override,
               u.username, u.full_name, u.class_name, u.school_name,
               e.exam_uid, e.title AS exam_title, e.scoring_policy, e.pass_score
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        JOIN graded_review_exams e ON e.id = s.graded_exam_id
        WHERE u.role = 'student' AND s.exam_mode = 'graded'
    """
    params: List = []
    if exam_id:
        sql += " AND s.graded_exam_id = ?"
        params.append(int(exam_id))
    if class_name:
        sql += " AND u.class_name = ?"
        params.append(class_name)
    if user_id:
        sql += " AND s.user_id = ?"
        params.append(int(user_id))
    sql += " ORDER BY s.id DESC LIMIT ?"
    params.append(max(50, min(1000, int(limit or 300))))

    rows = conn.execute(sql, params).fetchall()
    q_low = str(query or "").strip().lower()
    df_str = str(date_from or "").strip()[:10]
    dt_str = str(date_to or "").strip()[:10]

    items = []
    for r in rows:
        d = dict(r)
        if q_low:
            hay = f"{d['full_name']} {d['username']} {d.get('class_name') or ''} {d.get('exam_title') or ''} {d.get('exam_uid') or ''} {d.get('exam_code') or ''}".lower()
            if q_low not in hay:
                continue
        started_date = str(d.get("started_at") or "")[:10]
        if df_str and started_date and started_date < df_str:
            continue
        if dt_str and started_date and started_date > dt_str:
            continue

        res = _safe_json_loads(d.get("result_json"), {})
        eff_score = _session_effective_score(d)
        parts = res.get("parts") or {}
        st_type = str(d.get("submit_type") or ("normal" if d["status"] == "submitted" else ""))
        items.append(
            {
                "session_uid": d["session_uid"],
                "user_id": int(d["user_id"]),
                "username": d["username"],
                "full_name": d["full_name"],
                "class_name": d.get("class_name") or "",
                "school_name": d.get("school_name") or "",
                "exam_id": int(d["graded_exam_id"]),
                "exam_uid": d.get("exam_uid") or "",
                "exam_title": d.get("exam_title") or "",
                "attempt_number": int(d.get("attempt_number") or 1),
                "exam_code": d.get("exam_code") or "",
                "status": d["status"],
                "submit_type": st_type,
                "submit_type_label": SUBMIT_TYPE_LABELS.get(st_type, st_type),
                "forced_by_name": d.get("forced_by_name") or "",
                "forced_submit_reason": d.get("forced_submit_reason") or "",
                "score": eff_score,
                "raw_score": res.get("score"),
                "manual_score_override": d.get("manual_score_override"),
                "max_score": float(d.get("max_score") or 10.0),
                "correct_count": res.get("correct_count", 0),
                "wrong_count": res.get("wrong_count", 0),
                "unanswered_count": res.get("unanswered_count", 0),
                "total_units": res.get("total_units", d.get("question_count") or 0),
                "accuracy_pct": res.get("accuracy_pct"),
                "duration_seconds": res.get("duration_seconds") if d["status"] == "submitted" else 0,
                "parts": parts,
                "violation_count": int(d.get("violation_count") or 0),
                "total_away_seconds": int(d.get("total_away_seconds") or 0),
                "integrity_status": d.get("integrity_status") or "valid",
                "integrity_label": INTEGRITY_META.get(d.get("integrity_status") or "valid", INTEGRITY_META["valid"])["label"],
                "started_at": d.get("started_at") or "",
                "submitted_at": d.get("submitted_at") or "",
            }
        )
    return {"total": len(items), "items": items}


def get_session_full_inspection(conn, session_uid: str) -> Optional[Dict[str, Any]]:
    """
    Xem chi tiết toàn diện 1 lượt làm bài cho Giáo viên/Quản trị viên:
    - Đề thi thực tế đã giao (đúng thứ tự trộn, mã đề, phương án/ý đã đảo).
    - Câu trả lời từng câu + đáp án chuẩn + điểm từng câu.
    - Lịch sử thay đổi đáp án trong quá trình làm bài.
    - Nhật ký sự kiện vi phạm / kỹ thuật + Nhật ký audit (nếu có điều chỉnh).
    """
    from progress_control import _build_session_client_view, _load_topic_content

    row = conn.execute(
        """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name,
               e.exam_uid, e.title AS exam_title, e.shuffle_mode, e.scoring_policy, e.publish_mode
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
    tp_content = _load_topic_content(conn, d["topic_id"])
    # is_staff=True -> luôn hiển thị đầy đủ câu hỏi, đáp án chuẩn, lời giải và thứ tự trộn thực tế
    view = _build_session_client_view(d, tp_content, conn=conn, is_staff=True)

    ev_rows = conn.execute(
        "SELECT id, event_type, away_seconds, detail, client_ts, created_at FROM exam_proctor_events WHERE session_uid = ? ORDER BY id ASC",
        (session_uid,),
    ).fetchall()
    events = [
        {
            **dict(e),
            "event_label": VALID_EVENT_TYPES.get(e["event_type"], e["event_type"]),
            "is_technical": e["event_type"] in TECHNICAL_EVENT_TYPES,
        }
        for e in ev_rows
    ]

    audit_rows = conn.execute(
        "SELECT * FROM graded_exam_audit_logs WHERE session_uid = ? ORDER BY id DESC LIMIT 50",
        (session_uid,),
    ).fetchall()
    audits = [{**dict(a), "detail": _safe_json_loads(a["detail_json"], {})} for a in audit_rows]

    ans_history = _safe_json_loads(d.get("answer_history_json"), [])
    return {
        "student": {
            "user_id": int(d["user_id"]),
            "username": d["username"],
            "full_name": d["full_name"],
            "class_name": d.get("class_name") or "",
            "school_name": d.get("school_name") or "",
        },
        "exam": {
            "id": d.get("graded_exam_id"),
            "exam_uid": d.get("exam_uid") or "",
            "title": d.get("exam_title") or d.get("lesson_label") or "",
            "shuffle_mode": d.get("shuffle_mode") or "",
            "scoring_policy": d.get("scoring_policy") or "highest",
        },
        "session": view,
        "answer_history": ans_history if isinstance(ans_history, list) else [],
        "events": events,
        "audit_logs": audits,
    }


def adjust_session_score_with_audit(conn, session_uid: str, staff_user: Dict, body: Dict) -> Tuple[int, Dict]:
    """Điều chỉnh kết quả đặc biệt (không sửa bài làm gốc) và bắt buộc ghi nhật ký audit."""
    row = conn.execute(
        "SELECT * FROM student_review_sessions WHERE session_uid = ? AND status = 'submitted'",
        (session_uid,),
    ).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy bài thi đã nộp để điều chỉnh."}
    raw_score = body.get("new_score")
    reason = str(body.get("reason") or "").strip()[:480]
    if not reason:
        return 400, {"error": "Bắt buộc nhập lý do điều chỉnh kết quả để lưu nhật ký kiểm toán."}
    try:
        new_score = round(float(raw_score), 2)
    except Exception:
        return 400, {"error": "Điểm điều chỉnh không hợp lệ."}
    max_sc = float(row["max_score"] or 10.0)
    if new_score < 0 or new_score > max_sc:
        return 400, {"error": f"Điểm điều chỉnh phải nằm trong khoảng 0 đến {max_sc}."}

    old_res = _safe_json_loads(row["result_json"], {})
    old_effective = row["manual_score_override"] if row["manual_score_override"] is not None else old_res.get("score")
    ts = now_iso()
    conn.execute(
        "UPDATE student_review_sessions SET manual_score_override = ?, updated_at = ? WHERE session_uid = ?",
        (new_score, ts, session_uid),
    )
    log_exam_audit(
        conn,
        action="adjust_score",
        actor=staff_user,
        exam_id=row["graded_exam_id"],
        session_uid=session_uid,
        target_user_id=int(row["user_id"]),
        detail={"old_score": old_effective, "raw_score": old_res.get("score"), "new_score": new_score, "reason": reason},
        commit=True,
    )
    return 200, {
        "ok": True,
        "new_score": new_score,
        "message": f"Đã điều chỉnh điểm bài làm thành {new_score}/{max_sc} và ghi nhận vào nhật ký kiểm toán.",
    }


# ==============================================================================
# 6. THỐNG KÊ CÂU HỎI, MA TRẬN 3 MỨC ĐỘ & DASHBOARD BIỂU ĐỒ (GIAI ĐOẠN 4)
# ==============================================================================
def build_room_analytics_dashboard(
    conn,
    exam_id: int,
    class_filter: str = "",
    date_from: str = "",
    date_to: str = "",
    attempt_scope: str = "official",  # 'official' | 'all' | '1' | '2' | '3'...
) -> Tuple[int, Dict]:
    """
    Tổng hợp toàn bộ phân tích thống kê & biểu đồ thực tế cho Phòng Kiểm tra lấy điểm:
    1. Thống kê tổng quan & phân bố điểm (10 khoảng 0-1 ... 9-10), tỷ lệ Đạt/Chưa đạt.
    2. Tỷ lệ Đúng / Sai / Bỏ trống tổng thể.
    3. Điểm trung bình từng lớp & so sánh giữa các lớp.
    4. So sánh kết quả giữa các lượt thi (Lượt 1, Lượt 2, Lượt 3...).
    5. Thống kê từng câu hỏi (đúng, sai, bỏ trống, tỷ lệ đúng/sai, top câu hỏi sai cao).
    6. Thống kê theo Ma trận 3 mức độ (Nhận biết / Thông hiểu / Vận dụng / Chưa phân mức): tỷ lệ đúng/sai, điểm TB từng mức độ & nội dung yếu.
    """
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return 404, {"error": "Không tìm thấy phòng kiểm tra."}

    sql = """
        SELECT s.*, u.username, u.full_name, u.class_name, u.school_name
        FROM student_review_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.graded_exam_id = ? AND u.role = 'student' AND s.status = 'submitted'
        ORDER BY s.id ASC
    """
    all_rows = [dict(r) for r in conn.execute(sql, (int(exam_id),)).fetchall()]

    df_str = str(date_from or "").strip()[:10]
    dt_str = str(date_to or "").strip()[:10]
    filtered_all: List[Dict] = []
    for s in all_rows:
        if class_filter and (s.get("class_name") or "") != class_filter:
            continue
        sub_d = str(s.get("submitted_at") or s.get("started_at") or "")[:10]
        if df_str and sub_d and sub_d < df_str:
            continue
        if dt_str and sub_d and sub_d > dt_str:
            continue
        filtered_all.append(s)

    # Nhóm theo học sinh để tìm kết quả chính thức và so sánh giữa các lượt
    by_user: Dict[int, List[Dict]] = {}
    for s in filtered_all:
        by_user.setdefault(int(s["user_id"]), []).append(s)

    picks_map = {
        int(r["user_id"]): r["session_uid"]
        for r in conn.execute(
            "SELECT user_id, session_uid FROM graded_exam_official_picks WHERE exam_id = ?",
            (int(exam_id),),
        ).fetchall()
    }

    # So sánh kết quả theo từng lượt (luôn tính trên tất cả lượt phù hợp bộ lọc lớp/ngày)
    attempt_buckets: Dict[int, List[float]] = {}
    for uid, slist in by_user.items():
        for idx, s in enumerate(slist, 1):
            anum = int(s.get("attempt_number") or idx)
            sc = _session_effective_score(s)
            if sc is not None:
                attempt_buckets.setdefault(anum, []).append(sc)
    attempt_comparison = [
        {
            "attempt_number": anum,
            "label": f"Lượt {anum}",
            "count": len(vals),
            "avg_score": round(sum(vals) / len(vals), 2),
            "max_score": round(max(vals), 2),
            "min_score": round(min(vals), 2),
        }
        for anum, vals in sorted(attempt_buckets.items())
    ]

    # Xác định tập bài làm phân tích theo `attempt_scope`
    scope = str(attempt_scope or "official").strip().lower()
    target_records: List[Tuple[Dict, float]] = []  # (representative_session, score_value)
    if scope == "official":
        for uid, slist in by_user.items():
            info = compute_official_score_for_sessions(exam, slist, manual_pick_uid=picks_map.get(uid, ""))
            if info["official_score"] is None:
                continue
            rep_s = next((x for x in slist if x["session_uid"] == info["official_session_uid"]), slist[-1])
            target_records.append((rep_s, float(info["official_score"])))
    elif scope.isdigit():
        want_num = int(scope)
        for uid, slist in by_user.items():
            for idx, s in enumerate(slist, 1):
                if int(s.get("attempt_number") or idx) == want_num:
                    sc = _session_effective_score(s)
                    if sc is not None:
                        target_records.append((s, sc))
    else:  # 'all'
        for s in filtered_all:
            sc = _session_effective_score(s)
            if sc is not None:
                target_records.append((s, sc))

    pass_score = float(exam.get("pass_score") if exam.get("pass_score") is not None else 5.0)
    structure = _safe_json_loads(exam.get("structure_json"), {})
    max_possible = float(structure.get("total_points") or 10.0)

    # Phân bố điểm 10 khoảng theo tỷ lệ % thang 10
    bins = [
        {"label": "0–1", "min": 0.0, "max": 1.0, "count": 0},
        {"label": "1–2", "min": 1.0, "max": 2.0, "count": 0},
        {"label": "2–3", "min": 2.0, "max": 3.0, "count": 0},
        {"label": "3–4", "min": 3.0, "max": 4.0, "count": 0},
        {"label": "4–5", "min": 4.0, "max": 5.0, "count": 0},
        {"label": "5–6", "min": 5.0, "max": 6.0, "count": 0},
        {"label": "6–7", "min": 6.0, "max": 7.0, "count": 0},
        {"label": "7–8", "min": 7.0, "max": 8.0, "count": 0},
        {"label": "8–9", "min": 8.0, "max": 9.0, "count": 0},
        {"label": "9–10", "min": 9.0, "max": 10.01, "count": 0},
    ]

    passed_cnt = 0
    failed_cnt = 0
    scores_list = []
    class_map: Dict[str, Dict] = {}
    tot_correct_units = 0
    tot_wrong_units = 0
    tot_unanswered_units = 0

    # Thống kê từng câu hỏi & ma trận 3 mức độ
    q_agg: Dict[str, Dict] = {}
    lv_agg: Dict[str, Dict] = {
        k: {"level": k, "label": LEVEL_LABELS[k], "correct": 0, "wrong": 0, "unanswered": 0, "total": 0, "earned_pts": 0.0, "max_pts": 0.0}
        for k in ("nhan_biet", "thong_hieu", "van_dung", "unclassified")
    }
    lesson_weak_agg: Dict[str, Dict] = {}

    for sess, sc in target_records:
        scores_list.append(sc)
        if sc >= pass_score:
            passed_cnt += 1
        else:
            failed_cnt += 1

        norm10 = (sc * 10.0 / max_possible) if max_possible > 0 else sc
        b_idx = min(9, max(0, int(norm10)))
        bins[b_idx]["count"] += 1

        cn = sess.get("class_name") or "Chưa phân lớp"
        ce = class_map.setdefault(
            cn,
            {"class_name": cn, "count": 0, "sum_score": 0.0, "passed": 0, "max_score": sc, "min_score": sc},
        )
        ce["count"] += 1
        ce["sum_score"] += sc
        if sc >= pass_score:
            ce["passed"] += 1
        ce["max_score"] = max(ce["max_score"], sc)
        ce["min_score"] = min(ce["min_score"], sc)

        res = _safe_json_loads(sess.get("result_json"), {})
        tot_correct_units += int(res.get("correct_count") or 0)
        tot_wrong_units += int(res.get("wrong_count") or 0)
        tot_unanswered_units += int(res.get("unanswered_count") or 0)

        # Lấy graded_items (từ result_json hoặc quiz_attempts.answers_json.meta.items)
        g_items = res.get("items") or []
        if not g_items and sess.get("attempt_id"):
            qa_row = conn.execute("SELECT answers_json FROM quiz_attempts WHERE id = ?", (int(sess["attempt_id"]),)).fetchone()
            if qa_row:
                qa_ans = _safe_json_loads(qa_row["answers_json"], {})
                g_items = (qa_ans.get("meta") or {}).get("items") or []

        for it in g_items:
            if not isinstance(it, dict):
                continue
            part = str(it.get("part") or "mcq")
            qid = str(it.get("id") or "")
            if not qid:
                continue
            qkey = f"{part}:{qid}"
            lv = str(it.get("cognitive_level") or "unclassified").strip().lower()
            if lv not in lv_agg:
                lv = "unclassified"

            qe = q_agg.setdefault(
                qkey,
                {
                    "key": qkey,
                    "part": part,
                    "question_id": qid,
                    "lesson": str(it.get("lesson") or ""),
                    "cognitive_level": lv,
                    "cognitive_label": LEVEL_LABELS.get(lv, lv),
                    "question_preview": str(it.get("question") or "")[:180],
                    "correct_count": 0,
                    "wrong_count": 0,
                    "unanswered_count": 0,
                    "total_count": 0,
                    "earned_pts": 0.0,
                    "max_pts": 0.0,
                },
            )
            qe["total_count"] += 1
            pts_got = float(it.get("points") or 0.0)
            pts_mx = float(it.get("max_points") or 0.0)
            qe["earned_pts"] += pts_got
            qe["max_pts"] += pts_mx

            is_unans = bool(it.get("is_unanswered"))
            if part == "true_false" and not is_unans:
                stmts = it.get("statements") or []
                is_unans = bool(stmts) and all(s.get("user") == "Bỏ trống" for s in stmts if isinstance(s, dict))

            if is_unans:
                qe["unanswered_count"] += 1
            elif bool(it.get("is_correct")):
                qe["correct_count"] += 1
            else:
                qe["wrong_count"] += 1

            # Cập nhật theo ma trận 3 mức độ
            if part == "true_false" and isinstance(it.get("statements"), list) and it["statements"]:
                st_list = it["statements"]
                per_st_max = pts_mx / len(st_list) if st_list else 0.0
                right_cnt = sum(1 for x in st_list if isinstance(x, dict) and x.get("is_correct"))
                per_st_got = (pts_got / right_cnt) if right_cnt > 0 else 0.0
                for st_d in st_list:
                    if not isinstance(st_d, dict):
                        continue
                    slv = str(st_d.get("cognitive_level") or lv).strip().lower()
                    if slv not in lv_agg:
                        slv = "unclassified"
                    lv_agg[slv]["total"] += 1
                    lv_agg[slv]["max_pts"] += per_st_max
                    lv_agg[slv]["earned_pts"] += per_st_got if st_d.get("is_correct") else 0.0
                    if st_d.get("user") == "Bỏ trống":
                        lv_agg[slv]["unanswered"] += 1
                    elif st_d.get("is_correct"):
                        lv_agg[slv]["correct"] += 1
                    else:
                        lv_agg[slv]["wrong"] += 1
            else:
                lv_agg[lv]["total"] += 1
                lv_agg[lv]["max_pts"] += pts_mx
                lv_agg[lv]["earned_pts"] += pts_got
                if is_unans:
                    lv_agg[lv]["unanswered"] += 1
                elif it.get("is_correct"):
                    lv_agg[lv]["correct"] += 1
                else:
                    lv_agg[lv]["wrong"] += 1

            # Gom theo bài học để tìm nội dung còn hạn chế
            lname = str(it.get("lesson") or "Chung").strip() or "Chung"
            le = lesson_weak_agg.setdefault(lname, {"lesson": lname, "correct": 0, "wrong": 0, "unanswered": 0, "total": 0})
            le["total"] += 1
            if is_unans:
                le["unanswered"] += 1
            elif it.get("is_correct"):
                le["correct"] += 1
            else:
                le["wrong"] += 1

    # Hoàn thiện thống kê câu hỏi (sắp xếp theo tỷ lệ sai cao nhất)
    question_stats = []
    for qe in q_agg.values():
        t = qe["total_count"]
        correct_rate = round((qe["correct_count"] * 100.0) / t, 1) if t else 0.0
        wrong_rate = round((qe["wrong_count"] * 100.0) / t, 1) if t else 0.0
        unans_rate = round((qe["unanswered_count"] * 100.0) / t, 1) if t else 0.0
        question_stats.append(
            {
                **qe,
                "correct_rate": correct_rate,
                "wrong_rate": wrong_rate,
                "unanswered_rate": unans_rate,
                "avg_points": round(qe["earned_pts"] / t, 3) if t else 0.0,
            }
        )
    question_stats.sort(key=lambda x: (x["wrong_rate"] + x["unanswered_rate"], x["wrong_count"]), reverse=True)

    # Hoàn thiện thống kê ma trận 3 mức độ
    matrix_stats = []
    rec_cnt = max(1, len(target_records))
    for k in ("nhan_biet", "thong_hieu", "van_dung", "unclassified"):
        m = lv_agg[k]
        if k == "unclassified" and m["total"] == 0:
            continue
        t = m["total"]
        matrix_stats.append(
            {
                "level": k,
                "label": m["label"],
                "correct": m["correct"],
                "wrong": m["wrong"],
                "unanswered": m["unanswered"],
                "total": t,
                "correct_rate": round((m["correct"] * 100.0) / t, 1) if t else 0.0,
                "wrong_rate": round((m["wrong"] * 100.0) / t, 1) if t else 0.0,
                "unanswered_rate": round((m["unanswered"] * 100.0) / t, 1) if t else 0.0,
                "avg_score": round(m["earned_pts"] / rec_cnt, 2) if target_records else 0.0,
                "max_avg_score": round(m["max_pts"] / rec_cnt, 2) if target_records else 0.0,
            }
        )

    weak_contents = []
    for le in lesson_weak_agg.values():
        t = le["total"]
        if t <= 0:
            continue
        wrong_pct = round(((le["wrong"] + le["unanswered"]) * 100.0) / t, 1)
        weak_contents.append(
            {
                **le,
                "correct_rate": round((le["correct"] * 100.0) / t, 1),
                "weak_rate": wrong_pct,
            }
        )
    weak_contents.sort(key=lambda x: (x["weak_rate"], x["wrong"]), reverse=True)

    class_comparison = []
    for ce in sorted(class_map.values(), key=lambda x: x["class_name"]):
        c = ce["count"]
        class_comparison.append(
            {
                "class_name": ce["class_name"],
                "count": c,
                "avg_score": round(ce["sum_score"] / c, 2) if c else 0.0,
                "pass_rate": round((ce["passed"] * 100.0) / c, 1) if c else 0.0,
                "passed": ce["passed"],
                "failed": c - ce["passed"],
                "max_score": round(ce["max_score"], 2),
                "min_score": round(ce["min_score"], 2),
            }
        )

    total_n = len(scores_list)
    total_units_all = tot_correct_units + tot_wrong_units + tot_unanswered_units
    in_prog_cnt = int(
        conn.execute(
            """
            SELECT COUNT(*) FROM student_review_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.graded_exam_id = ? AND u.role = 'student' AND s.status = 'in_progress'
            """,
            (int(exam_id),),
        ).fetchone()[0]
    )
    admin_test_cnt = int(
        conn.execute(
            """
            SELECT COUNT(*) FROM student_review_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.graded_exam_id = ? AND u.role != 'student' AND s.status = 'submitted'
            """,
            (int(exam_id),),
        ).fetchone()[0]
    )
    return 200, {
        "exam_id": int(exam_id),
        "exam_uid": exam["exam_uid"],
        "exam_title": exam["title"],
        "pass_score": pass_score,
        "max_possible_score": max_possible,
        "attempt_scope": scope,
        "in_progress_count": in_prog_cnt,
        "admin_test_count": admin_test_cnt,
        "summary": {
            "total_records": total_n,
            "unique_students": len(by_user),
            "avg_score": round(sum(scores_list) / total_n, 2) if total_n else 0.0,
            "max_score": round(max(scores_list), 2) if total_n else 0.0,
            "min_score": round(min(scores_list), 2) if total_n else 0.0,
            "passed_count": passed_cnt,
            "failed_count": failed_cnt,
            "pass_rate": round((passed_cnt * 100.0) / total_n, 1) if total_n else 0.0,
            "fail_rate": round((failed_cnt * 100.0) / total_n, 1) if total_n else 0.0,
        },
        "answer_breakdown": {
            "correct": tot_correct_units,
            "wrong": tot_wrong_units,
            "unanswered": tot_unanswered_units,
            "total": total_units_all,
            "correct_rate": round((tot_correct_units * 100.0) / total_units_all, 1) if total_units_all else 0.0,
            "wrong_rate": round((tot_wrong_units * 100.0) / total_units_all, 1) if total_units_all else 0.0,
            "unanswered_rate": round((tot_unanswered_units * 100.0) / total_units_all, 1) if total_units_all else 0.0,
        },
        "score_distribution": bins,
        "class_comparison": class_comparison,
        "attempt_comparison": attempt_comparison,
        "question_stats": question_stats,
        "high_error_questions": [q for q in question_stats if (q["wrong_rate"] + q["unanswered_rate"]) >= 35.0][:15],
        "matrix_stats": matrix_stats,
        "weak_contents": weak_contents[:10],
    }


# ==============================================================================
# 7. XUẤT BÁO CÁO EXCEL (.XLSX) CHUYÊN NGHIỆP ĐỦ 18 CỘT + THỐNG KÊ (GIAI ĐOẠN 4)
# ==============================================================================
def _col_letter(idx_1based: int) -> str:
    res = ""
    n = idx_1based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def _fmt_dur_vi(sec: Any) -> str:
    s = max(0, int(sec or 0))
    m, r = divmod(s, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h}g {m:02d}p {r:02d}s"
    return f"{m:02d}p {r:02d}s"


def _fmt_score_vi(val: Any) -> str:
    if val is None or val == "":
        return ""
    try:
        return f"{float(val):.2f}".rstrip("0").rstrip(".").replace(".", ",")
    except Exception:
        return str(val)


_XML_INVALID_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _clean_xml_text(val: Any) -> str:
    return xml_escape(_XML_INVALID_RE.sub("", "" if val is None else str(val)))


def _build_styled_sheet_xml(
    title_rows: List[str],
    headers: List[str],
    data_rows: List[List[Any]],
    widths: List[int],
    summary_row: Optional[List[Any]] = None,
    enable_autofilter: bool = True,
) -> str:
    """
    Style index quy ước trong styles.xml:
      0 = thường (căn trái, viền mảnh)
      1 = tiêu đề chính (in đậm 13pt, màu xanh teal đậm)
      2 = phụ đề / thông tin phòng (nghiêng 10pt, màu xám đậm)
      3 = tiêu đề cột bảng (nền #0F766E, chữ trắng đậm, căn giữa, viền)
      4 = ô dữ liệu số / căn giữa (viền mảnh)
      5 = ô dòng tổng hợp (nền #F0FDFA, in đậm, viền)
    """
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    ]
    if widths:
        lines.append("<cols>")
        for i, w in enumerate(widths, 1):
            lines.append(f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>')
        lines.append("</cols>")

    lines.append("<sheetData>")
    cur_r = 1
    num_cols = max(1, len(headers))

    for idx_t, t_txt in enumerate(title_rows):
        st_idx = 1 if idx_t == 0 else 2
        lines.append(f'<row r="{cur_r}" ht="{24 if idx_t == 0 else 18}" customHeight="1">')
        lines.append(f'<c r="A{cur_r}" t="inlineStr" s="{st_idx}"><is><t>{_clean_xml_text(t_txt)}</t></is></c>')
        lines.append("</row>")
        cur_r += 1

    if title_rows:
        cur_r += 1  # 1 dòng trống phân tách

    header_row_idx = cur_r
    lines.append(f'<row r="{header_row_idx}" ht="26" customHeight="1">')
    for c_idx, h_val in enumerate(headers, 1):
        col = _col_letter(c_idx)
        lines.append(f'<c r="{col}{header_row_idx}" t="inlineStr" s="3"><is><t>{_clean_xml_text(h_val)}</t></is></c>')
    lines.append("</row>")
    cur_r += 1

    for row in data_rows:
        lines.append(f'<row r="{cur_r}" ht="20" customHeight="1">')
        for c_idx, val in enumerate(row, 1):
            col = _col_letter(c_idx)
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                lines.append(f'<c r="{col}{cur_r}" s="4"><v>{val}</v></c>')
            else:
                lines.append(f'<c r="{col}{cur_r}" t="inlineStr" s="0"><is><t>{_clean_xml_text(val)}</t></is></c>')
        lines.append("</row>")
        cur_r += 1

    last_data_row = max(header_row_idx, cur_r - 1)

    if summary_row:
        lines.append(f'<row r="{cur_r}" ht="22" customHeight="1">')
        for c_idx, val in enumerate(summary_row, 1):
            col = _col_letter(c_idx)
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                lines.append(f'<c r="{col}{cur_r}" s="5"><v>{val}</v></c>')
            else:
                lines.append(f'<c r="{col}{cur_r}" t="inlineStr" s="5"><is><t>{_clean_xml_text(val)}</t></is></c>')
        lines.append("</row>")

    lines.append("</sheetData>")
    if enable_autofilter and headers:
        end_col = _col_letter(num_cols)
        lines.append(f'<autoFilter ref="A{header_row_idx}:{end_col}{last_data_row}"/>')
    if title_rows and num_cols > 1:
        end_col = _col_letter(num_cols)
        lines.append(f'<mergeCells count="{len(title_rows)}">')
        for idx_t in range(1, len(title_rows) + 1):
            lines.append(f'<mergeCell ref="A{idx_t}:{end_col}{idx_t}"/>')
        lines.append("</mergeCells>")
    lines.append("</worksheet>")
    return "".join(lines)


def _pack_xlsx_sheets(sheets: List[Tuple[str, str]]) -> bytes:
    """Đóng gói nhiều worksheet XML thành file .xlsx hợp chuẩn OOXML (không cần thư viện ngoài)."""
    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="5">'
        '<font><sz val="10"/><name val="Calibri"/></font>'
        '<font><b/><sz val="13"/><color rgb="FF0F4C46"/><name val="Calibri"/></font>'
        '<font><i/><sz val="10"/><color rgb="FF475569"/><name val="Calibri"/></font>'
        '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
        '<font><b/><sz val="10"/><color rgb="FF0F4C46"/><name val="Calibri"/></font>'
        '</fonts>'
        '<fills count="4">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/><bgColor indexed="64"/></patternFill></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFF0FDFA"/><bgColor indexed="64"/></patternFill></fill>'
        '</fills>'
        '<borders count="2">'
        '<border><left/><right/><top/><bottom/><diagonal/></border>'
        '<border>'
        '<left style="thin"><color rgb="FFCBD5E1"/></left>'
        '<right style="thin"><color rgb="FFCBD5E1"/></right>'
        '<top style="thin"><color rgb="FFCBD5E1"/></top>'
        '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>'
        '<diagonal/>'
        '</border>'
        '</borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="6">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
        '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>'
        '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>'
        '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
        '<xf numFmtId="0" fontId="4" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
        '</cellXfs>'
        '</styleSheet>'
    )

    content_types = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ]
    for i in range(1, len(sheets) + 1):
        content_types.append(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
    content_types.append("</Types>")

    rels_root = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    wb_sheets_xml = "".join(
        f'<sheet name="{xml_escape(name[:31])}" sheetId="{i}" r:id="rId{i}"/>'
        for i, (name, _) in enumerate(sheets, 1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{wb_sheets_xml}</sheets></workbook>"
    )

    wb_rels = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ]
    for i in range(1, len(sheets) + 1):
        wb_rels.append(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
        )
    wb_rels.append(
        f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    )
    wb_rels.append("</Relationships>")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "".join(content_types))
        zf.writestr("_rels/.rels", rels_root)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", "".join(wb_rels))
        zf.writestr("xl/styles.xml", styles_xml)
        for i, (_, xml_str) in enumerate(sheets, 1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", xml_str)
    return buf.getvalue()


def build_graded_exam_report_xlsx(
    conn,
    exam_id: int,
    export_mode: str = "official",  # 'official' | 'all_attempts'
    class_filter: str = "",
    student_id: Optional[int] = None,
) -> Tuple[Optional[bytes], str, str]:
    """
    Xuất file Excel (.xlsx) chuyên nghiệp đầy đủ 18 cột bắt buộc + Sheet Thống kê Ma trận + Sheet Thống kê Câu hỏi.
    Hỗ trợ xuất: Toàn phòng / Theo từng lớp / Từng học sinh / Lịch sử các lượt thi / Kết quả chính thức.
    """
    exam = get_graded_exam_by_id(conn, exam_id)
    if not exam:
        return None, "", "Không tìm thấy phòng kiểm tra."

    _, matrix_res = build_room_attempts_matrix(conn, exam_id, class_filter=class_filter)
    students_mat = matrix_res.get("students") or []
    if student_id:
        students_mat = [s for s in students_mat if int(s["user_id"]) == int(student_id)]

    # Nạp đầy đủ các phiên để lấy thông số chi tiết đúng/sai/bỏ trống/điểm từng phần
    sess_rows = conn.execute(
        "SELECT * FROM student_review_sessions WHERE graded_exam_id = ? ORDER BY id ASC",
        (int(exam_id),),
    ).fetchall()
    sess_by_uid = {r["session_uid"]: dict(r) for r in sess_rows}

    headers_18 = [
        "STT",
        "Số báo danh",
        "Họ và tên",
        "Lớp",
        "Mã phòng",
        "Tên bài kiểm tra",
        "Số lượt đã làm",
        "Điểm từng lượt",
        "Điểm chính thức",
        "Thời gian bắt đầu",
        "Thời gian nộp",
        "Thời gian làm bài",
        "Số câu đúng",
        "Số câu sai",
        "Số câu bỏ trống",
        "Điểm từng phần (I / II / III)",
        "Số lần vi phạm",
        "Trạng thái bài thi",
    ]
    widths_18 = [6, 14, 26, 10, 12, 30, 14, 22, 15, 20, 20, 16, 12, 12, 14, 26, 14, 24]

    def _extract_session_metrics(sdict: Optional[Dict]):
        if not sdict:
            return "", "", "", 0, 0, 0, "", 0, "Chưa thi"
        res = _safe_json_loads(sdict.get("result_json"), {})
        parts = res.get("parts") or {}
        p_txt = (
            f"I: {_fmt_score_vi((parts.get('mcq') or {}).get('score', 0))} | "
            f"II: {_fmt_score_vi((parts.get('true_false') or {}).get('score', 0))} | "
            f"III: {_fmt_score_vi((parts.get('short_answer') or {}).get('score', 0))}"
            if sdict.get("status") == "submitted"
            else ""
        )
        st_type = str(sdict.get("submit_type") or ("normal" if sdict.get("status") == "submitted" else ""))
        st_lbl = SUBMIT_TYPE_LABELS.get(st_type, st_type)
        if sdict.get("status") == "in_progress":
            st_lbl = "Đang làm bài"
        return (
            format_vn_display(sdict.get("started_at") or ""),
            format_vn_display(sdict.get("submitted_at") or "") if sdict.get("submitted_at") else "",
            _fmt_dur_vi(res.get("duration_seconds") or 0) if sdict.get("status") == "submitted" else "",
            int(res.get("correct_count") or 0),
            int(res.get("wrong_count") or 0),
            int(res.get("unanswered_count") or 0),
            p_txt,
            int(sdict.get("violation_count") or 0),
            st_lbl,
        )

    main_rows: List[List[Any]] = []
    official_scores_for_avg = []
    stt = 0
    for st in students_mat:
        att_list = st.get("attempts") or []
        per_attempt_str = (
            " | ".join(
                f"L{a['attempt_number']}: {_fmt_score_vi(a['score']) if a['score'] is not None else 'Đang thi'}"
                for a in att_list
            )
            if att_list
            else "Chưa thi"
        )

        if export_mode == "all_attempts":
            if not att_list:
                stt += 1
                main_rows.append(
                    [
                        stt, st["username"], st["full_name"], st["class_name"],
                        exam["exam_uid"], exam["title"], 0, "Chưa thi", "",
                        "", "", "", 0, 0, 0, "", 0, "Chưa thi",
                    ]
                )
            else:
                for a in att_list:
                    stt += 1
                    sd = sess_by_uid.get(a["session_uid"])
                    st_t, sub_t, dur_t, c_cnt, w_cnt, u_cnt, p_txt, v_cnt, st_lbl = _extract_session_metrics(sd)
                    if a["score"] is not None:
                        official_scores_for_avg.append(float(a["score"]))
                    main_rows.append(
                        [
                            stt,
                            st["username"],
                            st["full_name"],
                            st["class_name"],
                            exam["exam_uid"],
                            exam["title"],
                            f"Lượt {a['attempt_number']}/{st['attempts_used']}",
                            f"Mã đề {a['exam_code'] or '0000'}: {_fmt_score_vi(a['score'])}",
                            a["score"] if a["score"] is not None else "",
                            st_t,
                            sub_t,
                            dur_t,
                            c_cnt,
                            w_cnt,
                            u_cnt,
                            p_txt,
                            v_cnt,
                            st_lbl,
                        ]
                    )
        else:
            stt += 1
            off_uid = st.get("official_session_uid") or (att_list[-1]["session_uid"] if att_list else "")
            sd = sess_by_uid.get(off_uid) if off_uid else None
            st_t, sub_t, dur_t, c_cnt, w_cnt, u_cnt, p_txt, v_cnt, st_lbl = _extract_session_metrics(sd)
            off_sc = st.get("official_score")
            if off_sc is not None:
                official_scores_for_avg.append(float(off_sc))
            main_rows.append(
                [
                    stt,
                    st["username"],
                    st["full_name"],
                    st["class_name"],
                    exam["exam_uid"],
                    exam["title"],
                    st["attempts_used"],
                    per_attempt_str,
                    off_sc if off_sc is not None else "",
                    st_t,
                    sub_t,
                    dur_t,
                    c_cnt,
                    w_cnt,
                    u_cnt,
                    p_txt,
                    v_cnt,
                    st_lbl,
                ]
            )

    avg_sc = round(sum(official_scores_for_avg) / len(official_scores_for_avg), 2) if official_scores_for_avg else 0.0
    summary_row = [
        "",
        "TỔNG HỢP",
        f"{len(main_rows)} dòng",
        class_filter or "Tất cả lớp",
        exam["exam_uid"],
        f"Đã chấm: {len(official_scores_for_avg)}",
        "",
        "Điểm trung bình:",
        avg_sc if official_scores_for_avg else "",
        "", "", "", "", "", "", "", "", "",
    ]

    scope_desc = (
        f"Lớp {class_filter}" if class_filter else "Toàn bộ phòng kiểm tra"
    ) + (f" · Chế độ: {'Tất cả lượt thi' if export_mode == 'all_attempts' else 'Kết quả chính thức'}")

    title_rows = [
        f"BÁO CÁO KẾT QUẢ PHÒNG KIỂM TRA: {exam['title'].upper()} ({exam['exam_uid']})",
        f"Môn: {exam.get('subject') or 'Sinh học 12'} · Khối {exam.get('grade_level') or '12'} · Phạm vi xuất: {scope_desc} · Xuất lúc: {format_vn_display(now_iso())}",
    ]
    sheet1_xml = _build_styled_sheet_xml(title_rows, headers_18, main_rows, widths_18, summary_row=summary_row)

    # Sheet 2: Thống kê tổng hợp & Ma trận 3 mức độ
    _, analytics = build_room_analytics_dashboard(
        conn,
        exam_id=exam_id,
        class_filter=class_filter,
        attempt_scope="all" if export_mode == "all_attempts" else "official",
    )
    sm = analytics.get("summary") or {}
    m_rows = []
    for ms in (analytics.get("matrix_stats") or []):
        m_rows.append(
            [
                ms["label"],
                ms["total"],
                ms["correct"],
                ms["wrong"],
                ms["unanswered"],
                f"{ms['correct_rate']}%",
                f"{ms['wrong_rate']}%",
                ms["avg_score"],
                ms["max_avg_score"],
            ]
        )
    sheet2_xml = _build_styled_sheet_xml(
        [
            f"THỐNG KÊ TỔNG HỢP & PHÂN TÍCH MA TRẬN 3 MỨC ĐỘ — {exam['title']}",
            f"Tổng bài phân tích: {sm.get('total_records', 0)} · Điểm TB: {sm.get('avg_score', 0)} · Đạt (>= {analytics.get('pass_score', 5)}đ): {sm.get('passed_count', 0)} ({sm.get('pass_rate', 0)}%) · Chưa đạt: {sm.get('failed_count', 0)} ({sm.get('fail_rate', 0)}%)",
        ],
        ["Mức độ nhận thức", "Tổng lượt trả lời", "Số đúng", "Số sai", "Bỏ trống", "Tỷ lệ đúng", "Tỷ lệ sai", "Điểm TB đạt", "Điểm tối đa"],
        m_rows,
        [22, 16, 12, 12, 12, 14, 14, 14, 14],
    )

    # Sheet 3: Thống kê chi tiết từng câu hỏi
    q_rows = []
    part_vi = {"mcq": "Phần I (TN 4 đáp án)", "true_false": "Phần II (Đúng/Sai)", "short_answer": "Phần III (TLN)"}
    for idx_q, qs_item in enumerate(analytics.get("question_stats") or [], 1):
        q_rows.append(
            [
                idx_q,
                part_vi.get(qs_item["part"], qs_item["part"]),
                qs_item["cognitive_label"],
                qs_item["lesson"] or "—",
                qs_item["question_preview"],
                qs_item["total_count"],
                qs_item["correct_count"],
                qs_item["wrong_count"],
                qs_item["unanswered_count"],
                f"{qs_item['correct_rate']}%",
                f"{qs_item['wrong_rate']}%",
            ]
        )
    sheet3_xml = _build_styled_sheet_xml(
        [
            f"THỐNG KÊ TỪNG CÂU HỎI (XẾP THEO TỶ LỆ SAI CAO NHẤT) — {exam['title']}",
            "Giúp giáo viên nhận diện nhanh các câu hỏi & kiến thức học sinh còn chưa nắm vững.",
        ],
        ["STT", "Phần thi", "Mức độ", "Bài học", "Nội dung câu hỏi", "Tổng HS làm", "Đúng", "Sai", "Bỏ trống", "Tỷ lệ đúng", "Tỷ lệ sai"],
        q_rows,
        [6, 20, 14, 16, 48, 12, 10, 10, 10, 12, 12],
    )

    xlsx_bytes = _pack_xlsx_sheets(
        [
            ("Ket qua kiem tra", sheet1_xml),
            ("Thong ke ma tran", sheet2_xml),
            ("Thong ke cau hoi", sheet3_xml),
        ]
    )
    safe_uid = re.sub(r"[^A-Za-z0-9_-]+", "_", exam["exam_uid"])
    suffix = f"-{re.sub(r'[^A-Za-z0-9_-]+', '_', class_filter)}" if class_filter else ""
    mode_tag = "-tat-ca-luot" if export_mode == "all_attempts" else "-chinh-thuc"
    filename = f"bao-cao-phong-{safe_uid}{suffix}{mode_tag}.xlsx"
    return xlsx_bytes, filename, ""
