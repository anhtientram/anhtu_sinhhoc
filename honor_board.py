"""
Hệ thống BẢNG VINH DANH HỌC SINH (Gamification & Chống gian lận phía máy chủ):
- Tích luỹ điểm thưởng theo ngày học hợp lệ (+0,1 điểm/ngày, tối đa 1 lần/ngày theo GMT+7).
- Giữ chuỗi ngày học tập liên tục (current_streak, longest_streak) & tự reset về 0 nếu bỏ lỡ ngày.
- Hệ thống 5 cấp bậc danh hiệu trong mục Hệ thống Ôn tập:
    1. Thách đấu  (>= 9,0 hoặc >= 90%)  🏆
    2. Cao thủ    (>= 8,0 hoặc >= 80%)  🥇
    3. Tinh anh   (>= 7,0 hoặc >= 70%)  💎
    4. Kim cương  (>= 6,0 hoặc >= 60%)  🔷
    5. Bạch kim   (>= 5,0 hoặc >= 50%)  🛡️
- Xếp hạng 3 bảng (Tổng điểm thưởng / Chuỗi học tập / Thành tích danh hiệu) kèm lọc Lớp & Thời gian.
- Tương thích 100% cả SQLite (local) và MySQL 8.4 (Wasmer Edge).
"""
import json
import re
from datetime import date, timedelta
from typing import Dict, List, Optional, Tuple

from database import IS_MYSQL, now_iso, now_vn, parse_vn_datetime

DAILY_REWARD_POINTS = 0.1

BADGE_TIERS: List[Dict] = [
    {
        "code": "thach_dau",
        "name": "Thách đấu",
        "icon": "🏆",
        "rank": 5,
        "min_score": 9.0,
        "max_score": 10.0,
        "min_pct": 90.0,
        "criteria": "Điểm ≥ 9,0 hoặc tỷ lệ đúng ≥ 90%",
        "tagline": "Đỉnh cao chinh phục Sinh học 12",
        "color": "#b45309",
        "bg": "#fffbeb",
        "border": "#f59e0b",
    },
    {
        "code": "cao_thu",
        "name": "Cao thủ",
        "icon": "🥇",
        "rank": 4,
        "min_score": 8.0,
        "max_score": 9.0,
        "min_pct": 80.0,
        "criteria": "Điểm 8,0 – < 9,0 hoặc tỷ lệ đúng 80% – < 90%",
        "tagline": "Làm chủ kiến thức vững vàng",
        "color": "#0f766e",
        "bg": "#ecfdf5",
        "border": "#10b981",
    },
    {
        "code": "tinh_anh",
        "name": "Tinh anh",
        "icon": "💎",
        "rank": 3,
        "min_score": 7.0,
        "max_score": 8.0,
        "min_pct": 70.0,
        "criteria": "Điểm 7,0 – < 8,0 hoặc tỷ lệ đúng 70% – < 80%",
        "tagline": "Tư duy phân tích sắc bén",
        "color": "#1d4ed8",
        "bg": "#eff6ff",
        "border": "#3b82f6",
    },
    {
        "code": "kim_cuong",
        "name": "Kim cương",
        "icon": "🔷",
        "rank": 2,
        "min_score": 6.0,
        "max_score": 7.0,
        "min_pct": 60.0,
        "criteria": "Điểm 6,0 – < 7,0 hoặc tỷ lệ đúng 60% – < 70%",
        "tagline": "Nền tảng kiến thức ổn định",
        "color": "#6d28d9",
        "bg": "#f5f3ff",
        "border": "#8b5cf6",
    },
    {
        "code": "bach_kim",
        "name": "Bạch kim",
        "icon": "🛡️",
        "rank": 1,
        "min_score": 5.0,
        "max_score": 6.0,
        "min_pct": 50.0,
        "criteria": "Điểm 5,0 – < 6,0 hoặc tỷ lệ đúng 50% – < 60%",
        "tagline": "Bước đệm bền bỉ vươn xa",
        "color": "#334155",
        "bg": "#f1f5f9",
        "border": "#64748b",
    },
]

BADGE_BY_CODE: Dict[str, Dict] = {b["code"]: b for b in BADGE_TIERS}
BADGE_CODES_ORDERED = [b["code"] for b in BADGE_TIERS]
STREAK_MILESTONES = [1, 3, 5, 7, 10, 30]

_BACKFILL_DONE = False


def today_vn_str() -> str:
    return now_vn().strftime("%Y-%m-%d")


def _parse_ymd(s: str) -> Optional[date]:
    try:
        return date.fromisoformat(str(s or "")[:10])
    except Exception:
        return None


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


def _grade_tf_progressive(right_count: int) -> float:
    return {0: 0.0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0}.get(int(right_count), 0.0)


def verify_and_grade_review_submission(
    topic_content: Optional[Dict],
    quiz_type: str,
    answers_obj: Dict,
    client_score: float,
    client_max_score: float,
    client_correct: int,
    client_total: int,
) -> Tuple[float, float, int, int]:
    """
    Chấm điểm & xác thực bài làm Hệ thống Ôn tập phía máy chủ (chống sửa điểm trên trình duyệt).
    - Nếu payload có `question_ids` + `raw_answers` (và `orig_mcq_answers`), máy chủ chấm lại 100% từ đáp án gốc trong CSDL.
    - Nếu payload từ phiên bản cũ không gửi `question_ids`, máy chủ giới hạn biên an toàn.
    """
    if isinstance(topic_content, dict) and isinstance(answers_obj, dict):
        qids = answers_obj.get("question_ids")
        raw_ans = answers_obj.get("raw_answers")
        if isinstance(qids, dict) and isinstance(raw_ans, dict):
            review = topic_content.get("review") or {}
            mcq_map = {str(q.get("id")): q for q in (review.get("mcq") or []) if isinstance(q, dict)}
            tf_map = {str(q.get("id")): q for q in (review.get("true_false") or []) if isinstance(q, dict)}
            sa_map = {str(q.get("id")): q for q in (review.get("short_answer") or []) if isinstance(q, dict)}

            orig_mcq_ans = answers_obj.get("orig_mcq_answers")
            mcq_ans = orig_mcq_ans if isinstance(orig_mcq_ans, dict) else (raw_ans.get("mcq") or {})
            tf_ans = raw_ans.get("true_false") or {}
            sa_ans = raw_ans.get("short_answer") or {}

            score = 0.0
            max_score = 0.0
            correct = 0
            total = 0

            # 1. MCQ (0.25đ / câu)
            seen_mcq = set()
            for qid in (qids.get("mcq") or []):
                sid = str(qid)
                if sid in seen_mcq or sid not in mcq_map:
                    continue
                seen_mcq.add(sid)
                q = mcq_map[sid]
                cidx = q.get("correct_index")
                if q.get("answer_key_ready") is False or cidx is None:
                    continue
                max_score += 0.25
                total += 1
                picked = mcq_ans.get(sid)
                try:
                    if picked is not None and int(picked) == int(cidx):
                        score += 0.25
                        correct += 1
                except (TypeError, ValueError):
                    pass

            # 2. True/False (lũy tiến 0.1 / 0.25 / 0.5 / 1.0đ)
            seen_tf = set()
            for qid in (qids.get("true_false") or []):
                sid = str(qid)
                if sid in seen_tf or sid not in tf_map:
                    continue
                seen_tf.add(sid)
                q = tf_map[sid]
                stmts = q.get("statements") or []
                if q.get("answer_key_ready") is False or not stmts:
                    continue
                if not all(s.get("answer") is not None for s in stmts):
                    continue
                max_score += 1.0
                right_in_stem = 0
                for st in stmts:
                    total += 1
                    u_val = tf_ans.get(f"{sid}:{st.get('key')}")
                    if isinstance(u_val, bool) and u_val is bool(st.get("answer")):
                        right_in_stem += 1
                        correct += 1
                score += _grade_tf_progressive(right_in_stem)

            # 3. Short Answer (0.25đ / câu)
            seen_sa = set()
            for qid in (qids.get("short_answer") or []):
                sid = str(qid)
                if sid in seen_sa or sid not in sa_map:
                    continue
                seen_sa.add(sid)
                q = sa_map[sid]
                acc_list = [_normalize_short_answer(x) for x in (q.get("accepted_answers") or q.get("accepted") or [])]
                acc_list = [x for x in acc_list if x]
                if q.get("answer_key_ready") is False or not acc_list:
                    continue
                max_score += 0.25
                total += 1
                u_norm = _normalize_short_answer(sa_ans.get(sid) or "")
                if u_norm and u_norm in acc_list:
                    score += 0.25
                    correct += 1

            if total > 0 and max_score > 0:
                return round(score, 2), round(max_score, 2), int(correct), int(total)

    # Fallback an toàn nếu payload không chứa question_ids
    safe_max = max(0.0, round(float(client_max_score or 0.0), 2))
    safe_score = max(0.0, min(safe_max, round(float(client_score or 0.0), 2))) if safe_max > 0 else 0.0
    safe_total = max(0, int(client_total or 0))
    safe_correct = max(0, min(safe_total, int(client_correct or 0)))
    return safe_score, safe_max, safe_correct, safe_total


def evaluate_quiz_badge(
    score: float,
    max_score: float,
    correct_count: int = 0,
    total_questions: int = 0,
) -> Optional[Dict]:
    """
    Xét danh hiệu cao nhất duy nhất cho 1 lượt làm bài Ôn tập.
    Dùng cùng 1 kết quả quy đổi (thang 10 / phần trăm) để không cộng gộp 2 lần.
    """
    score_val = max(0.0, float(score or 0.0))
    max_val = max(0.0, float(max_score or 0.0))
    corr_val = max(0, int(correct_count or 0))
    tot_val = max(0, int(total_questions or 0))

    if max_val <= 0 and tot_val <= 0:
        return None

    if max_val > 0:
        ratio = min(1.0, score_val / max_val)
        score_scale10 = round(ratio * 10.0, 2)
        effective_pct = round(ratio * 100.0, 2)
    else:
        ratio = min(1.0, corr_val / tot_val)
        effective_pct = round(ratio * 100.0, 2)
        score_scale10 = round(ratio * 10.0, 2)

    accuracy_pct = round((corr_val / tot_val) * 100.0, 1) if tot_val > 0 else round(effective_pct, 1)

    for tier in BADGE_TIERS:
        if effective_pct >= tier["min_pct"] - 1e-6:
            return {
                "code": tier["code"],
                "name": tier["name"],
                "icon": tier["icon"],
                "rank": tier["rank"],
                "color": tier["color"],
                "bg": tier["bg"],
                "border": tier["border"],
                "score": round(score_val, 2),
                "max_score": round(max_val, 2),
                "score_scale10": score_scale10,
                "accuracy_pct": accuracy_pct,
                "effective_pct": effective_pct,
            }
    return None


def compute_streak_metrics(dates_list: List[str], today_str: Optional[str] = None) -> Dict:
    """
    Tính chuỗi ngày học tập chính xác từ danh sách các ngày hợp lệ (YYYY-MM-DD, GMT+7).
    - Nếu hôm nay đã học: chuỗi hiện tại tính liên tiếp ngược từ hôm nay.
    - Nếu hôm nay chưa học nhưng hôm qua có học: chuỗi đang duy trì chờ hôm nay nối tiếp.
    - Nếu đã bỏ lỡ ít nhất 1 ngày (ngày gần nhất < hôm qua): chuỗi hiện tại = 0.
    """
    today_s = today_str or today_vn_str()
    today_d = _parse_ymd(today_s) or now_vn().date()
    parsed = sorted({d for d in (_parse_ymd(x) for x in dates_list) if d is not None})

    if not parsed:
        return {
            "current_streak": 0,
            "longest_streak": 0,
            "total_study_days": 0,
            "total_reward_points": 0.0,
            "last_activity_date": "",
            "studied_today": False,
        }

    longest = 1
    run = 1
    for i in range(1, len(parsed)):
        if (parsed[i] - parsed[i - 1]).days == 1:
            run += 1
        else:
            if run > longest:
                longest = run
            run = 1
    if run > longest:
        longest = run

    last_d = parsed[-1]
    gap = (today_d - last_d).days
    studied_today = gap == 0

    if gap in (0, 1):
        # Đếm ngược chuỗi liên tục kết thúc tại last_d
        cur = 1
        for i in range(len(parsed) - 1, 0, -1):
            if (parsed[i] - parsed[i - 1]).days == 1:
                cur += 1
            else:
                break
    else:
        cur = 0

    return {
        "current_streak": cur,
        "longest_streak": longest,
        "total_study_days": len(parsed),
        "total_reward_points": round(len(parsed) * DAILY_REWARD_POINTS, 1),
        "last_activity_date": last_d.isoformat(),
        "studied_today": studied_today,
    }


def build_streak_encouragement(current_streak: int, is_new_day: bool = False) -> str:
    s = int(current_streak or 0)
    if s >= 30:
        return f"Xuất sắc! Bạn đã chinh phục cột mốc {s} ngày học tập liên tục ({round(s * DAILY_REWARD_POINTS, 1)} điểm chuỗi)!"
    if s == 10:
        return "Tuyệt vời! Bạn đã đạt cột mốc 10 ngày học tập liên tục (+1,0 điểm thưởng chuỗi)."
    if s == 7:
        return "Chúc mừng! Bạn đã đạt cột mốc 7 ngày học tập liên tục."
    if s == 5:
        return "Bạn đã duy trì chuỗi học tập 5 ngày liên tiếp. Tuyệt vời!"
    if s == 3:
        return "Chúc mừng! Bạn đã giữ vững chuỗi 3 ngày học tập liên tiếp!"
    if s >= 2:
        return f"Bạn đã duy trì chuỗi học tập {s} ngày liên tiếp. Tuyệt vời!"
    if s == 1:
        if is_new_day:
            return "Bạn vừa ghi nhận ngày học hôm nay (+0,1 điểm thưởng). Hãy tiếp tục duy trì thói quen học tập mỗi ngày nhé!"
        return "Hãy tiếp tục duy trì thói quen học tập mỗi ngày nhé!"
    return "Hôm nay bạn chưa ghi nhận hoạt động học tập. Hãy bắt đầu ôn luyện để tích lũy +0,1 điểm thưởng và mở chuỗi mới nhé!"


def build_badge_celebration_message(badge: Dict) -> str:
    name_upper = str(badge.get("name") or "").upper()
    s10 = badge.get("score_scale10", badge.get("score", 0))
    s10_str = f"{s10:.1f}".replace(".", ",")
    acc = badge.get("accuracy_pct", 0)
    acc_str = f"{acc:.1f}".rstrip("0").rstrip(".").replace(".", ",")
    return (
        f"Bạn đã đạt danh hiệu {name_upper} với kết quả {s10_str}/10 điểm (tỷ lệ đúng {acc_str}%). "
        "Hãy tiếp tục chinh phục những thử thách Sinh học tiếp theo!"
    )


def recompute_student_honor_profile(conn, user_id: int, today_str: Optional[str] = None) -> Dict:
    """Đồng bộ bảng student_honor_profiles từ nguồn sự thật (student_daily_checkins + student_quiz_badges)."""
    today_s = today_str or today_vn_str()
    date_rows = conn.execute(
        "SELECT activity_date FROM student_daily_checkins WHERE user_id = ? ORDER BY activity_date ASC",
        (user_id,),
    ).fetchall()
    dates = [r["activity_date"] for r in date_rows]
    st = compute_streak_metrics(dates, today_str=today_s)

    badge_rows = conn.execute(
        "SELECT badge_code, COUNT(*) AS cnt FROM student_quiz_badges WHERE user_id = ? GROUP BY badge_code",
        (user_id,),
    ).fetchall()
    counts = {code: 0 for code in BADGE_CODES_ORDERED}
    for r in badge_rows:
        code = r["badge_code"]
        if code in counts:
            counts[code] = int(r["cnt"] or 0)

    highest_code = ""
    for tier in BADGE_TIERS:
        if counts.get(tier["code"], 0) > 0:
            highest_code = tier["code"]
            break

    ts = now_iso()
    if IS_MYSQL:
        conn.execute(
            """
            INSERT INTO student_honor_profiles
            (user_id, current_streak, longest_streak, total_study_days, total_reward_points,
             last_activity_date, highest_badge_code,
             thach_dau_count, cao_thu_count, tinh_anh_count, kim_cuong_count, bach_kim_count, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                current_streak = VALUES(current_streak),
                longest_streak = VALUES(longest_streak),
                total_study_days = VALUES(total_study_days),
                total_reward_points = VALUES(total_reward_points),
                last_activity_date = VALUES(last_activity_date),
                highest_badge_code = VALUES(highest_badge_code),
                thach_dau_count = VALUES(thach_dau_count),
                cao_thu_count = VALUES(cao_thu_count),
                tinh_anh_count = VALUES(tinh_anh_count),
                kim_cuong_count = VALUES(kim_cuong_count),
                bach_kim_count = VALUES(bach_kim_count),
                updated_at = VALUES(updated_at)
            """,
            (
                user_id,
                st["current_streak"],
                st["longest_streak"],
                st["total_study_days"],
                st["total_reward_points"],
                st["last_activity_date"],
                highest_code,
                counts["thach_dau"],
                counts["cao_thu"],
                counts["tinh_anh"],
                counts["kim_cuong"],
                counts["bach_kim"],
                ts,
            ),
        )
    else:
        conn.execute(
            """
            INSERT INTO student_honor_profiles
            (user_id, current_streak, longest_streak, total_study_days, total_reward_points,
             last_activity_date, highest_badge_code,
             thach_dau_count, cao_thu_count, tinh_anh_count, kim_cuong_count, bach_kim_count, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                current_streak = excluded.current_streak,
                longest_streak = excluded.longest_streak,
                total_study_days = excluded.total_study_days,
                total_reward_points = excluded.total_reward_points,
                last_activity_date = excluded.last_activity_date,
                highest_badge_code = excluded.highest_badge_code,
                thach_dau_count = excluded.thach_dau_count,
                cao_thu_count = excluded.cao_thu_count,
                tinh_anh_count = excluded.tinh_anh_count,
                kim_cuong_count = excluded.kim_cuong_count,
                bach_kim_count = excluded.bach_kim_count,
                updated_at = excluded.updated_at
            """,
            (
                user_id,
                st["current_streak"],
                st["longest_streak"],
                st["total_study_days"],
                st["total_reward_points"],
                st["last_activity_date"],
                highest_code,
                counts["thach_dau"],
                counts["cao_thu"],
                counts["tinh_anh"],
                counts["kim_cuong"],
                counts["bach_kim"],
                ts,
            ),
        )

    return {
        **st,
        "highest_badge_code": highest_code,
        "highest_badge": BADGE_BY_CODE.get(highest_code),
        "badge_counts": counts,
        "total_badges": sum(counts.values()),
        "updated_at": ts,
    }


def record_daily_learning_activity(
    conn,
    user_id: int,
    source: str = "workspace_checkin",
    activity_date: Optional[str] = None,
) -> Dict:
    """
    Ghi nhận 1 ngày học tập hợp lệ (múi giờ Việt Nam GMT+7) và cộng +0,1 điểm thưởng.
    Chống gian lận:
    - Chỉ tính cho tài khoản học sinh (`role = 'student'`).
    - Mỗi ngày tối đa 1 lần (UNIQUE(user_id, activity_date)).
    - Không cộng trùng khi tải lại trang, đăng nhập lại hoặc mở nhiều thiết bị.
    """
    u_row = conn.execute("SELECT id, role FROM users WHERE id = ?", (user_id,)).fetchone()
    if not u_row or u_row["role"] != "student":
        return {"recorded": False, "is_new_day": False, "points_added": 0.0}

    day_str = activity_date or today_vn_str()
    ts = now_iso()

    existing = conn.execute(
        "SELECT id FROM student_daily_checkins WHERE user_id = ? AND activity_date = ?",
        (user_id, day_str),
    ).fetchone()

    is_new_day = False
    if not existing:
        # Tính chuỗi dự kiến sau khi thêm ngày này
        prev_rows = conn.execute(
            "SELECT activity_date FROM student_daily_checkins WHERE user_id = ? ORDER BY activity_date ASC",
            (user_id,),
        ).fetchall()
        prev_dates = [r["activity_date"] for r in prev_rows] + [day_str]
        expected_streak = compute_streak_metrics(prev_dates, today_str=day_str)["current_streak"]

        insert_kw = "INSERT IGNORE INTO" if IS_MYSQL else "INSERT OR IGNORE INTO"
        cur = conn.execute(
            f"""
            {insert_kw} student_daily_checkins
            (user_id, activity_date, points_awarded, streak_after, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, day_str, DAILY_REWARD_POINTS, expected_streak, source, ts),
        )
        is_new_day = (cur.rowcount or 0) > 0

    profile = recompute_student_honor_profile(conn, user_id, today_str=day_str)
    conn.commit()
    return {
        "recorded": True,
        "is_new_day": is_new_day,
        "activity_date": day_str,
        "points_added": DAILY_REWARD_POINTS if is_new_day else 0.0,
        "current_streak": profile["current_streak"],
        "longest_streak": profile["longest_streak"],
        "total_study_days": profile["total_study_days"],
        "total_reward_points": profile["total_reward_points"],
        "is_milestone": is_new_day and profile["current_streak"] in STREAK_MILESTONES,
        "message": build_streak_encouragement(profile["current_streak"], is_new_day=is_new_day),
    }


def award_badge_for_quiz_attempt(
    conn,
    attempt_id: int,
    user_id: int,
    topic_id: str,
    quiz_type: str,
    score: float,
    max_score: float,
    correct_count: int,
    total_questions: int,
    awarded_at: Optional[str] = None,
    commit: bool = True,
) -> Optional[Dict]:
    """
    Xét và lưu danh hiệu cho 1 lượt làm bài Ôn tập (tối đa 1 danh hiệu/lượt, UNIQUE(attempt_id)).
    """
    u_row = conn.execute("SELECT id, role FROM users WHERE id = ?", (user_id,)).fetchone()
    if not u_row or u_row["role"] != "student":
        return None

    badge = evaluate_quiz_badge(score, max_score, correct_count, total_questions)
    if not badge:
        return None

    ts = awarded_at or now_iso()
    insert_kw = "INSERT IGNORE INTO" if IS_MYSQL else "INSERT OR IGNORE INTO"
    cur = conn.execute(
        f"""
        {insert_kw} student_quiz_badges
        (attempt_id, user_id, topic_id, quiz_type, badge_code, badge_name,
         score, max_score, score_scale10, accuracy_pct, effective_pct, awarded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            attempt_id,
            user_id,
            topic_id,
            quiz_type,
            badge["code"],
            badge["name"],
            badge["score"],
            badge["max_score"],
            badge["score_scale10"],
            badge["accuracy_pct"],
            badge["effective_pct"],
            ts,
        ),
    )
    newly_inserted = (cur.rowcount or 0) > 0
    profile = recompute_student_honor_profile(conn, user_id)
    if commit:
        conn.commit()

    return {
        **badge,
        "attempt_id": attempt_id,
        "awarded_at": ts,
        "is_new": newly_inserted,
        "celebration_message": build_badge_celebration_message(badge),
        "highest_badge_code": profile["highest_badge_code"],
    }


def backfill_honor_data_if_needed(conn, force: bool = False):
    """
    Đồng bộ 1 lần dữ liệu lịch sử đã có (study_sessions + quiz_attempts) sang hệ thống Vinh danh
    mà không làm mất hoặc nhân đôi bất kỳ bản ghi nào.
    """
    global _BACKFILL_DONE
    if _BACKFILL_DONE and not force:
        return

    student_rows = conn.execute("SELECT id FROM users WHERE role = 'student'").fetchall()
    student_ids = [int(r["id"]) for r in student_rows]
    if not student_ids:
        _BACKFILL_DONE = True
        return

    insert_kw = "INSERT IGNORE INTO" if IS_MYSQL else "INSERT OR IGNORE INTO"

    # 1. Backfill các ngày học đã có từ study_sessions + quiz_attempts
    sess_rows = conn.execute(
        """
        SELECT s.user_id, s.enter_time
        FROM study_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE u.role = 'student'
        """
    ).fetchall()
    qa_rows = conn.execute(
        """
        SELECT a.id, a.user_id, a.topic_id, a.quiz_type, a.score, a.max_score,
               a.correct_count, a.total_questions, a.submitted_at
        FROM quiz_attempts a
        JOIN users u ON u.id = a.user_id
        WHERE u.role = 'student'
        """
    ).fetchall()

    dates_by_user: Dict[int, set] = {}
    for r in sess_rows:
        dt = parse_vn_datetime(r["enter_time"])
        if dt:
            dates_by_user.setdefault(int(r["user_id"]), set()).add(dt.strftime("%Y-%m-%d"))
    for r in qa_rows:
        dt = parse_vn_datetime(r["submitted_at"])
        if dt:
            dates_by_user.setdefault(int(r["user_id"]), set()).add(dt.strftime("%Y-%m-%d"))

    ts = now_iso()
    for uid, dset in dates_by_user.items():
        sorted_ds = sorted(dset)
        run = 0
        prev_d = None
        for ds in sorted_ds:
            cur_d = _parse_ymd(ds)
            if cur_d and prev_d and (cur_d - prev_d).days == 1:
                run += 1
            else:
                run = 1
            prev_d = cur_d
            conn.execute(
                f"""
                {insert_kw} student_daily_checkins
                (user_id, activity_date, points_awarded, streak_after, source, created_at)
                VALUES (?, ?, ?, ?, 'backfill_session', ?)
                """,
                (uid, ds, DAILY_REWARD_POINTS, run, ts),
            )

    # 2. Backfill danh hiệu cho các lượt làm bài ôn tập đã có
    existing_badge_attempts = {
        int(r["attempt_id"])
        for r in conn.execute("SELECT attempt_id FROM student_quiz_badges").fetchall()
    }
    for r in qa_rows:
        aid = int(r["id"])
        if aid in existing_badge_attempts:
            continue
        badge = evaluate_quiz_badge(r["score"], r["max_score"], r["correct_count"], r["total_questions"])
        if not badge:
            continue
        conn.execute(
            f"""
            {insert_kw} student_quiz_badges
            (attempt_id, user_id, topic_id, quiz_type, badge_code, badge_name,
             score, max_score, score_scale10, accuracy_pct, effective_pct, awarded_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                aid,
                int(r["user_id"]),
                r["topic_id"],
                r["quiz_type"],
                badge["code"],
                badge["name"],
                badge["score"],
                badge["max_score"],
                badge["score_scale10"],
                badge["accuracy_pct"],
                badge["effective_pct"],
                r["submitted_at"] or ts,
            ),
        )

    # 3. Cập nhật bảng tổng hợp student_honor_profiles cho toàn bộ học sinh
    for uid in student_ids:
        recompute_student_honor_profile(conn, uid)

    conn.commit()
    _BACKFILL_DONE = True


def _build_recent_days_calendar(dates_set: set, days: int = 14) -> List[Dict]:
    today_d = now_vn().date()
    weekday_vi = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]
    out = []
    for offset in range(days - 1, -1, -1):
        d = today_d - timedelta(days=offset)
        ds = d.isoformat()
        out.append(
            {
                "date": ds,
                "day_num": d.strftime("%d"),
                "month_num": d.strftime("%m"),
                "weekday": weekday_vi[d.weekday()],
                "active": ds in dates_set,
                "is_today": offset == 0,
            }
        )
    return out


def _period_cutoff_date(period: str) -> Optional[str]:
    p = (period or "all").strip().lower()
    today_d = now_vn().date()
    if p in ("7d", "week"):
        return (today_d - timedelta(days=6)).isoformat()
    if p in ("30d", "month"):
        return (today_d - timedelta(days=29)).isoformat()
    return None


def _badge_sort_tuple(counts: Dict[str, int]) -> Tuple[int, int, int, int, int, int]:
    total = sum(counts.values())
    return (
        counts.get("thach_dau", 0),
        counts.get("cao_thu", 0),
        counts.get("tinh_anh", 0),
        counts.get("kim_cuong", 0),
        counts.get("bach_kim", 0),
        total,
    )


def build_student_honor_detail(conn, target_user_id: int) -> Optional[Dict]:
    """Trả về toàn bộ Trang Thành tích Cá nhân của 1 học sinh."""
    backfill_honor_data_if_needed(conn)

    u = conn.execute(
        "SELECT id, username, full_name, role, class_name, school_name, avatar_color FROM users WHERE id = ?",
        (target_user_id,),
    ).fetchone()
    if not u:
        return None

    today_s = today_vn_str()
    checkin_rows = conn.execute(
        "SELECT activity_date, points_awarded, streak_after, created_at FROM student_daily_checkins WHERE user_id = ? ORDER BY activity_date ASC",
        (target_user_id,),
    ).fetchall()
    dates = [r["activity_date"] for r in checkin_rows]
    dates_set = set(dates)
    st = compute_streak_metrics(dates, today_str=today_s)

    badge_rows = conn.execute(
        """
        SELECT b.*, a.answers_json, a.duration_seconds, a.correct_count, a.total_questions, a.submitted_at
        FROM student_quiz_badges b
        LEFT JOIN quiz_attempts a ON a.id = b.attempt_id
        WHERE b.user_id = ?
        ORDER BY b.awarded_at DESC, b.id DESC
        """,
        (target_user_id,),
    ).fetchall()

    all_attempts = conn.execute(
        """
        SELECT a.*, b.badge_code, b.badge_name, b.score_scale10, b.accuracy_pct AS badge_acc_pct
        FROM quiz_attempts a
        LEFT JOIN student_quiz_badges b ON b.attempt_id = a.id
        WHERE a.user_id = ?
        ORDER BY a.submitted_at DESC, a.id DESC
        LIMIT 80
        """,
        (target_user_id,),
    ).fetchall()

    topic_map = {
        r["id"]: r["title"]
        for r in conn.execute("SELECT id, title FROM topics").fetchall()
    }

    counts = {code: 0 for code in BADGE_CODES_ORDERED}
    first_earned = {}
    for br in badge_rows:
        c = br["badge_code"]
        if c in counts:
            counts[c] += 1
            first_earned[c] = br["awarded_at"]

    highest_code = ""
    for tier in BADGE_TIERS:
        if counts.get(tier["code"], 0) > 0:
            highest_code = tier["code"]
            break

    badge_collection = [
        {
            **tier,
            "unlocked": counts[tier["code"]] > 0,
            "count": counts[tier["code"]],
            "last_awarded_at": first_earned.get(tier["code"], ""),
        }
        for tier in BADGE_TIERS
    ]

    history_items = []
    for a in all_attempts:
        lesson_scope = "Toàn chủ đề"
        try:
            ans_obj = json.loads(a["answers_json"] or "{}")
            meta = ans_obj.get("meta") if isinstance(ans_obj, dict) else None
            if isinstance(meta, dict) and meta.get("lesson_filter_label"):
                lesson_scope = meta["lesson_filter_label"]
        except Exception:
            pass
        max_sc = float(a["max_score"] or 0)
        sc = float(a["score"] or 0)
        s10 = float(a["score_scale10"]) if a["score_scale10"] is not None else (round((sc / max_sc) * 10.0, 2) if max_sc > 0 else 0.0)
        tot_q = int(a["total_questions"] or 0)
        corr_q = int(a["correct_count"] or 0)
        acc = float(a["badge_acc_pct"]) if a["badge_acc_pct"] is not None else (round((corr_q / tot_q) * 100.0, 1) if tot_q > 0 else 0.0)
        b_meta = BADGE_BY_CODE.get(a["badge_code"] or "")
        history_items.append(
            {
                "attempt_id": a["id"],
                "topic_id": a["topic_id"],
                "topic_title": topic_map.get(a["topic_id"], a["topic_id"]),
                "lesson_scope": lesson_scope,
                "quiz_type": a["quiz_type"],
                "score": round(sc, 2),
                "max_score": round(max_sc, 2),
                "score_scale10": round(s10, 2),
                "correct_count": corr_q,
                "total_questions": tot_q,
                "accuracy_pct": acc,
                "duration_seconds": int(a["duration_seconds"] or 0),
                "submitted_at": a["submitted_at"],
                "badge": (
                    {
                        "code": b_meta["code"],
                        "name": b_meta["name"],
                        "icon": b_meta["icon"],
                        "color": b_meta["color"],
                        "bg": b_meta["bg"],
                        "border": b_meta["border"],
                    }
                    if b_meta
                    else None
                ),
            }
        )

    total_attempts_cnt = conn.execute(
        "SELECT COUNT(*) AS cnt FROM quiz_attempts WHERE user_id = ?",
        (target_user_id,),
    ).fetchone()["cnt"]

    next_milestone = next((m for m in STREAK_MILESTONES if m > st["current_streak"]), 30)

    # Đồng bộ thống kê tiến độ 3 phân hệ (Lý thuyết, Hệ thống kiến thức, Hệ thống ôn tập)
    learning_progress = None
    try:
        from progress_control import build_my_progress_dashboard
        dash = build_my_progress_dashboard(conn, target_user_id)
        if dash:
            th = dash.get("theory") or {}
            kn = dash.get("knowledge") or {}
            rv = dash.get("review") or {}
            learning_progress = {
                "completed_lessons": th.get("completed_lessons", 0),
                "total_lessons": th.get("total_lessons", 0),
                "theory_completion_pct": th.get("completion_pct", 0.0),
                "studied_sections": th.get("studied_sections", 0),
                "total_sections": th.get("total_sections", 0),
                "ks_answered_questions": kn.get("answered_questions", 0),
                "ks_total_questions": kn.get("total_questions", 0),
                "ks_correct_questions": kn.get("correct_questions", 0),
                "ks_accuracy_pct": kn.get("accuracy_pct"),
                "review_total_submitted": rv.get("total_submitted", 0),
                "review_avg_score_10": rv.get("avg_score_10"),
                "review_best_score_10": rv.get("best_score_10"),
                "review_avg_accuracy_pct": rv.get("avg_accuracy_pct"),
                "review_improvement_delta": rv.get("improvement_delta"),
            }
    except Exception:
        learning_progress = None

    return {
        "student": {
            "id": u["id"],
            "username": u["username"],
            "full_name": u["full_name"],
            "role": u["role"],
            "class_name": u["class_name"] or "",
            "school_name": u["school_name"] or "",
            "avatar_color": u["avatar_color"] or "#0f766e",
        },
        "stats": {
            **st,
            "total_attempts": int(total_attempts_cnt or 0),
            "total_badges": sum(counts.values()),
            "highest_badge_code": highest_code,
            "highest_badge": BADGE_BY_CODE.get(highest_code),
            "badge_counts": counts,
            "next_milestone": next_milestone,
            "streak_message": build_streak_encouragement(st["current_streak"], is_new_day=False),
        },
        "learning_progress": learning_progress,
        "recent_calendar": _build_recent_days_calendar(dates_set, days=14),
        "badge_collection": badge_collection,
        "attempt_history": history_items,
    }


def build_honor_board_payload(
    conn,
    viewer_user: Dict,
    sort_by: str = "points",
    class_filter: str = "",
    period: str = "all",
) -> Dict:
    """Xây dựng dữ liệu đầy đủ cho trang 🏆 BẢNG VINH DANH HỌC SINH."""
    backfill_honor_data_if_needed(conn)

    today_s = today_vn_str()
    cutoff_ymd = _period_cutoff_date(period)
    sort_mode = sort_by if sort_by in ("points", "streak", "badges") else "points"
    cls_filter = (class_filter or "").strip()

    students = conn.execute(
        """
        SELECT id, username, full_name, class_name, school_name, avatar_color
        FROM users
        WHERE role = 'student'
        ORDER BY full_name ASC
        """
    ).fetchall()

    classes_set = sorted({(s["class_name"] or "").strip() for s in students if (s["class_name"] or "").strip()})

    # Đọc toàn bộ checkins & badges 1 lần (tối ưu O(N), không N+1 query!)
    all_checkins = conn.execute(
        "SELECT user_id, activity_date, points_awarded FROM student_daily_checkins ORDER BY activity_date ASC"
    ).fetchall()
    all_badges = conn.execute(
        "SELECT user_id, badge_code, awarded_at FROM student_quiz_badges"
    ).fetchall()
    attempt_counts_rows = conn.execute(
        "SELECT user_id, COUNT(*) AS cnt FROM quiz_attempts GROUP BY user_id"
    ).fetchall()
    attempt_cnt_map = {int(r["user_id"]): int(r["cnt"] or 0) for r in attempt_counts_rows}

    checkins_all_by_u: Dict[int, List[str]] = {}
    checkins_period_by_u: Dict[int, List[str]] = {}
    for r in all_checkins:
        uid = int(r["user_id"])
        d = r["activity_date"]
        checkins_all_by_u.setdefault(uid, []).append(d)
        if not cutoff_ymd or d >= cutoff_ymd:
            checkins_period_by_u.setdefault(uid, []).append(d)

    badges_by_u: Dict[int, Dict[str, int]] = {}
    for r in all_badges:
        uid = int(r["user_id"])
        if cutoff_ymd:
            dt = parse_vn_datetime(r["awarded_at"])
            if not dt or dt.strftime("%Y-%m-%d") < cutoff_ymd:
                continue
        c = r["badge_code"]
        if c not in BADGE_BY_CODE:
            continue
        bmap = badges_by_u.setdefault(uid, {code: 0 for code in BADGE_CODES_ORDERED})
        bmap[c] += 1

    rows = []
    for s in students:
        uid = int(s["id"])
        s_cls = (s["class_name"] or "").strip()
        if cls_filter and s_cls != cls_filter:
            continue

        st_all = compute_streak_metrics(checkins_all_by_u.get(uid, []), today_str=today_s)
        if cutoff_ymd:
            period_days = len(set(checkins_period_by_u.get(uid, [])))
            reward_pts = round(period_days * DAILY_REWARD_POINTS, 1)
            study_days = period_days
        else:
            reward_pts = st_all["total_reward_points"]
            study_days = st_all["total_study_days"]

        bcounts = badges_by_u.get(uid) or {code: 0 for code in BADGE_CODES_ORDERED}
        highest_code = ""
        for tier in BADGE_TIERS:
            if bcounts.get(tier["code"], 0) > 0:
                highest_code = tier["code"]
                break

        rows.append(
            {
                "user_id": uid,
                "username": s["username"],
                "full_name": s["full_name"],
                "class_name": s_cls,
                "school_name": s["school_name"] or "",
                "avatar_color": s["avatar_color"] or "#0f766e",
                "total_reward_points": reward_pts,
                "total_study_days": study_days,
                "current_streak": st_all["current_streak"],
                "longest_streak": st_all["longest_streak"],
                "studied_today": st_all["studied_today"],
                "total_attempts": attempt_cnt_map.get(uid, 0),
                "highest_badge_code": highest_code,
                "highest_badge": BADGE_BY_CODE.get(highest_code),
                "badge_counts": bcounts,
                "total_badges": sum(bcounts.values()),
                "is_me": uid == int(viewer_user.get("id") or 0),
            }
        )

    # Quy tắc xếp hạng chuẩn theo tài liệu đặc tả:
    # - points: Tổng điểm thưởng ↓ -> Chuỗi học tập ↓ -> Số bài đạt danh hiệu cao hơn ↓
    # - streak: Chuỗi học tập hiện tại ↓ -> Chuỗi dài nhất ↓ -> Tổng điểm thưởng ↓ -> Danh hiệu cao hơn ↓
    # - badges: Danh hiệu cao hơn (Thách đấu -> Cao thủ -> Tinh anh -> Kim cương -> Bạch kim) ↓ -> Tổng điểm ↓ -> Chuỗi ↓
    if sort_mode == "streak":
        rows.sort(
            key=lambda x: (
                x["current_streak"],
                x["longest_streak"],
                x["total_reward_points"],
                _badge_sort_tuple(x["badge_counts"]),
                x["total_attempts"],
            ),
            reverse=True,
        )
    elif sort_mode == "badges":
        rows.sort(
            key=lambda x: (
                _badge_sort_tuple(x["badge_counts"]),
                x["total_reward_points"],
                x["current_streak"],
                x["total_attempts"],
            ),
            reverse=True,
        )
    else:
        rows.sort(
            key=lambda x: (
                x["total_reward_points"],
                x["current_streak"],
                _badge_sort_tuple(x["badge_counts"]),
                x["longest_streak"],
                x["total_attempts"],
            ),
            reverse=True,
        )

    for idx, item in enumerate(rows, 1):
        item["rank"] = idx

    my_detail = None
    my_rank = None
    if viewer_user.get("role") == "student":
        my_detail = build_student_honor_detail(conn, int(viewer_user["id"]))
        found_me = next((r for r in rows if r["is_me"]), None)
        my_rank = found_me["rank"] if found_me else None

    total_badges_all = sum(r["total_badges"] for r in rows)
    best_streak_all = max((r["current_streak"] for r in rows), default=0)
    studied_today_cnt = sum(1 for r in rows if r["studied_today"])

    return {
        "today_vn": today_s,
        "sort_by": sort_mode,
        "class_filter": cls_filter,
        "period": period or "all",
        "classes": classes_set,
        "badge_tiers": BADGE_TIERS,
        "streak_milestones": [
            {"days": d, "points": round(d * DAILY_REWARD_POINTS, 1)} for d in STREAK_MILESTONES
        ],
        "summary": {
            "total_students": len(rows),
            "studied_today_count": studied_today_cnt,
            "total_badges_earned": total_badges_all,
            "top_current_streak": best_streak_all,
        },
        "my_rank": my_rank,
        "my_profile": my_detail,
        "leaderboard": rows[:150],
    }
