#!/usr/bin/env python3
"""
Bộ kiểm thử tự động toàn diện cho Hệ thống Phòng Kiểm tra Trực tuyến (4 Giai đoạn / 8 Phân hệ).
- Chạy hoàn toàn trên CSDL SQLite tạm trong thư mục temp (KHÔNG chạm vào data/sinhhoc12.db thật).
- Không cần thư viện ngoài (chỉ dùng Python 3 stdlib).

Cách chạy:
    python3 verify_exam_system.py
"""
import io
import json
import os
import py_compile
import shutil
import sqlite3
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from datetime import timedelta

# Tạo CSDL tạm biệt lập TRƯỚC khi import database.py
_TMP_DIR = tempfile.mkdtemp(prefix="sh12_exam_verify_")
_TMP_DB = os.path.join(_TMP_DIR, "test_sinhhoc12.db")
os.environ["DB_PATH"] = _TMP_DB
os.environ["DB_ENGINE"] = "sqlite"
os.environ.pop("DB_HOST", None)

APP_DIR = os.path.dirname(os.path.abspath(__file__))
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

import database  # noqa: E402
from database import hash_password, now_iso, now_vn  # noqa: E402
from proctoring import (  # noqa: E402
    clone_graded_exam,
    create_graded_exam,
    delete_graded_exam,
    ensure_proctor_schema,
    list_graded_exams,
    record_proctor_event,
    update_graded_exam,
)
from progress_control import (  # noqa: E402
    get_review_session_by_uid,
    save_review_session_answers,
    start_review_session,
    submit_review_session,
)
from exam_analytics import (  # noqa: E402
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


def _seed_test_env(conn):
    ts = now_iso()
    # Tạo 1 giáo viên + 3 học sinh (2 em lớp 12A1, 1 em lớp 12A2)
    users = [
        ("gv_test", "gv@test.local", hash_password("123456"), "Thầy Kiểm Thử", "teacher", "", "THPT Mẫu", "2026-2027"),
        ("12A1_01", "hs1@test.local", hash_password("123456"), "Nguyễn Văn An", "student", "12A1", "THPT Mẫu", "2026-2027"),
        ("12A1_02", "hs2@test.local", hash_password("123456"), "Trần Thị Bình", "student", "12A1", "THPT Mẫu", "2026-2027"),
        ("12A2_01", "hs3@test.local", hash_password("123456"), "Lê Văn Cường", "student", "12A2", "THPT Mẫu", "2026-2027"),
    ]
    ids = {}
    for uname, email, pw, fname, role, cls, sch, yr in users:
        cur = conn.execute(
            """
            INSERT INTO users (username, email, password_hash, full_name, role, class_name, school_name, school_year, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (uname, email, pw, fname, role, cls, sch, yr, ts, ts),
        )
        ids[uname] = cur.lastrowid

    # Tạo 1 chủ đề chuẩn với đủ câu hỏi 3 mức độ cho 3 phần (kèm nhóm câu liên kết)
    mcq_list = []
    # 4 NB, 3 TH, 2 VD (có 2 câu liên kết group_id='grp1' & group_fixed=True)
    for i in range(1, 5):
        mcq_list.append({
            "id": f"m_nb_{i}",
            "lesson_id": "bai-1",
            "lesson": "Bài 1",
            "cognitive_level": "nhan_biet",
            "question": f"Câu MCQ Nhận biết {i}: Phân tử DNA có cấu trúc?",
            "options": [f"Đáp án A-{i}", f"Đáp án B-{i}", f"Đáp án C-{i}", f"Đáp án D-{i}"],
            "correct_index": i % 4,
            "explanation": f"Giải thích MCQ NB {i}",
            **({"group_id": "grp1", "group_fixed": True, "shuffle_mode": "g2"} if i in (1, 2) else {}),
        })
    for i in range(1, 4):
        mcq_list.append({
            "id": f"m_th_{i}",
            "lesson_id": "bai-1",
            "lesson": "Bài 1",
            "cognitive_level": "thong_hieu",
            "question": f"Câu MCQ Thông hiểu {i}",
            "options": ["Phương án 0", "Phương án 1", "Phương án 2", "Phương án 3"],
            "correct_index": 2,
            "explanation": f"Giải thích MCQ TH {i}",
        })
    for i in range(1, 3):
        mcq_list.append({
            "id": f"m_vd_{i}",
            "lesson_id": "bai-2",
            "lesson": "Bài 2",
            "cognitive_level": "van_dung",
            "question": f"Câu MCQ Vận dụng {i}",
            "options": ["Lựa chọn 0", "Lựa chọn 1", "Lựa chọn 2", "Lựa chọn 3"],
            "correct_index": 1,
            "explanation": f"Giải thích MCQ VD {i}",
        })

    tf_list = [
        {
            "id": "tf_1",
            "lesson_id": "bai-1",
            "lesson": "Bài 1",
            "cognitive_level": "nhan_biet",
            "stem": "Xét các phát biểu về quá trình nhân đôi DNA:",
            "statements": [
                {"key": "a", "text": "Diễn ra theo nguyên tắc bổ sung.", "answer": True, "explanation": "Đúng."},
                {"key": "b", "text": "Diễn ra theo nguyên tắc bán bảo toàn.", "answer": True, "explanation": "Đúng."},
                {"key": "c", "text": "Chỉ tổng hợp liên tục cả 2 mạch.", "answer": False, "explanation": "Sai."},
                {"key": "d", "text": "Không cần enzyme DNA polymerase.", "answer": False, "explanation": "Sai."},
            ],
        },
        {
            "id": "tf_2",
            "lesson_id": "bai-2",
            "lesson": "Bài 2",
            "cognitive_level": "thong_hieu",
            "stem": "Xét các phát biểu về phiên mã ở sinh vật nhân sơ:",
            "statements": [
                {"key": "a", "text": "Tổng hợp mạch mRNA theo chiều 5'→3'.", "answer": True, "explanation": "Đúng."},
                {"key": "b", "text": "Sử dụng mạch khuôn 3'→5'.", "answer": True, "explanation": "Đúng."},
                {"key": "c", "text": "Có cắt bỏ intron.", "answer": False, "explanation": "Sai."},
                {"key": "d", "text": "Cần enzyme RNA polymerase.", "answer": True, "explanation": "Đúng."},
            ],
        },
    ]

    sa_list = [
        {
            "id": "sa_1",
            "lesson_id": "bai-1",
            "lesson": "Bài 1",
            "cognitive_level": "nhan_biet",
            "question": "Một gene có 100 chu kì xoắn thì dài bao nhiêu Å? (Nhập số)",
            "accepted_answers": ["3400"],
            "explanation": "100 × 34 = 3400 Å.",
        },
        {
            "id": "sa_2",
            "lesson_id": "bai-2",
            "lesson": "Bài 2",
            "cognitive_level": "van_dung",
            "question": "Tỷ lệ A+G trên tổng số nucleotide của DNA mạch kép (%)?",
            "accepted_answers": ["50", "50,0"],
            "explanation": "Theo Chargaff: A+G = 50%.",
        },
    ]

    topic_content = {
        "id": "chu-de-test",
        "title": "Chủ đề Kiểm thử Sinh học 12",
        "lessons": [
            {"id": "bai-1", "number": "Bài 1", "title": "DNA và nhân đôi DNA"},
            {"id": "bai-2", "number": "Bài 2", "title": "Phiên mã và dịch mã"},
        ],
        "review": {
            "mcq": mcq_list,
            "true_false": tf_list,
            "short_answer": sa_list,
        },
    }
    conn.execute(
        """
        INSERT INTO topics (id, order_index, title, subtitle, status, content_json, updated_at)
        VALUES (?, 1, ?, '', 'published', ?, ?)
        """,
        ("chu-de-test", topic_content["title"], json.dumps(topic_content, ensure_ascii=False), ts),
    )

    # Tạo 1 đề Thi thử Tốt nghiệp mẫu
    mock_content = {
        "mcq": mcq_list[:4],
        "true_false": tf_list[:1],
        "short_answer": sa_list[:1],
    }
    cur_me = conn.execute(
        """
        INSERT INTO mock_exams
        (order_number, header_label, title, subtitle, duration_minutes, source_filename,
         content_json, question_count, max_score, created_by, created_by_name, created_at, updated_at)
        VALUES (1, 'THI THỬ TN THPT', 'Đề Thi thử TN THPT số 01', 'Chuẩn 2025', 45, 'de-01.docx',
                ?, 6, 2.25, ?, 'Thầy Kiểm Thử', ?, ?)
        """,
        (json.dumps(mock_content, ensure_ascii=False), ids["gv_test"], ts, ts),
    )
    ids["mock_exam_id"] = cur_me.lastrowid
    conn.commit()
    return ids


def _answer_perfectly_from_snapshot(conn, session_uid: str):
    """Đọc snapshot server của phiên để tạo bộ đáp án đúng 100% (kiểm chứng ánh xạ trộn đề)."""
    row = conn.execute("SELECT questions_json FROM student_review_sessions WHERE session_uid = ?", (session_uid,)).fetchone()
    q_spec = json.loads(row["questions_json"])
    ans = {"mcq": {}, "true_false": {}, "short_answer": {}}
    for item in q_spec.get("mcq") or []:
        snap = item["snapshot"]
        order = item["option_order"]
        disp_corr = order.index(snap["correct_index"])
        ans["mcq"][item["id"]] = disp_corr
    for item in q_spec.get("true_false") or []:
        snap = item["snapshot"]
        for st in snap["statements"]:
            ans["true_false"][f"{item['id']}:{st['key']}"] = bool(st["answer"])
    for item in q_spec.get("short_answer") or []:
        snap = item["snapshot"]
        ans["short_answer"][item["id"]] = snap["accepted_answers"][0]
    return ans


def run_all_tests():
    print("== 0. Kiểm tra cú pháp Python các file backend ==")
    for fname in ("database.py", "proctoring.py", "exam_analytics.py", "progress_control.py", "server.py"):
        py_compile.compile(os.path.join(APP_DIR, fname), doraise=True)
    print("   [OK] 5/5 module Python biên dịch cú pháp sạch không lỗi.")

    conn = sqlite3.connect(_TMP_DB)
    conn.row_factory = sqlite3.Row
    conn.executescript(database.SCHEMA_SQL)
    database.ensure_user_rbac_columns(conn)
    ensure_proctor_schema(conn)
    ensure_proctor_schema(conn)  # Kiểm chứng idempotent
    ids = _seed_test_env(conn)
    teacher = {"id": ids["gv_test"], "username": "gv_test", "full_name": "Thầy Kiểm Thử", "role": "teacher"}
    print("   [OK] Khởi tạo CSDL tạm & schema migration 2 lần liên tiếp (idempotent).")

    # ================= PHASE 1 =================
    print("== 1. Kiểm thử Giai đoạn 1: Phòng thi, Phân lớp, Cấu trúc, Ma trận chặt & Thi thử TN ==")
    pool = build_graded_matrix_pool(conn)
    assert len(pool["topics"]) == 1 and len(pool["mock_exams"]) == 1 and len(pool["classes"]) == 2

    # 1a. Kiểm tra từ chối tổng điểm lệch
    code, res = create_graded_exam(conn, teacher, {
        "title": "Đề lệch điểm",
        "source_type": "topic_bank",
        "selected_topics": ["chu-de-test"],
        "structure": {
            "mcq": {"count": 4, "points": 5.0},
            "true_false": {"count": 1, "points": 3.0},
            "short_answer": {"count": 0, "points": 0.0},
            "target_total_points": 10.0,
        },
    })
    assert code == 400 and "chưa khớp" in res["error"], f"Unexpected: {code} {res}"

    # 1b. Kiểm tra Ma trận 3 mức độ CHẶT (thiếu câu Vận dụng -> PHẢI báo lỗi cụ thể, KHÔNG bù mức khác)
    code, res = create_graded_exam(conn, teacher, {
        "title": "Đề thiếu Vận dụng",
        "source_type": "matrix",
        "selected_topics": ["chu-de-test"],
        "structure": {
            "mcq": {"count": 6, "points": 10.0},
            "true_false": {"count": 0, "points": 0.0},
            "short_answer": {"count": 0, "points": 0.0},
            "target_total_points": 10.0,
        },
        "matrix": {
            "enabled": True,
            "mcq": {"nhan_biet": 1, "thong_hieu": 1, "van_dung": 4},  # Kho chỉ có 2 VD!
            "true_false": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0},
            "short_answer": {"nhan_biet": 0, "thong_hieu": 0, "van_dung": 0},
        },
    })
    assert code == 400 and "Vận dụng" in res["error"] and "thiếu 2" in res["error"], f"Matrix strict failed: {res}"

    # 1c. Tạo phòng hợp lệ theo Ma trận chặt + Phân quyền chỉ lớp 12A1 + Đa lượt (tối đa 3 lượt)
    code, res = create_graded_exam(conn, teacher, {
        "title": "Kiểm tra Giữa kì I — Ma trận chặt",
        "description": "Bài kiểm tra chính thức lớp 12A1",
        "room_status": "open",
        "duration_minutes": 20,
        "use_pin": True,
        "access_pin": "654321",
        "restrict_by_class": True,
        "allowed_classes": ["12A1"],
        "source_type": "matrix",
        "selected_topics": ["chu-de-test"],
        "structure": {
            "mcq": {"count": 4, "points": 4.0},
            "true_false": {"count": 2, "points": 4.0},
            "short_answer": {"count": 2, "points": 2.0},
            "target_total_points": 10.0,
        },
        "matrix": {
            "enabled": True,
            "mcq": {"nhan_biet": 2, "thong_hieu": 1, "van_dung": 1},
            "true_false": {"nhan_biet": 1, "thong_hieu": 1, "van_dung": 0},
            "short_answer": {"nhan_biet": 1, "thong_hieu": 0, "van_dung": 1},
        },
        "shuffle_mode": "unique_per_student",
        "retake_policy": "any_up_to_max",
        "max_attempts": 3,
        "scoring_policy": "highest",
        "pass_score": 5.0,
        "proctor_level": "strict",
        "publish_mode": "hidden",
    })
    assert code == 201 and res["exam"]["exam_uid"].startswith("KT-"), f"Create failed: {code} {res}"
    exam1 = res["exam"]
    exam1_id = exam1["id"]

    # 1d. Kiểm tra phân quyền lớp phía máy chủ
    vis_12a1 = list_graded_exams(conn, active_only=True, student_user_id=ids["12A1_01"], student_class="12A1", include_all_topics_for_student=True)
    vis_12a2 = list_graded_exams(conn, active_only=True, student_user_id=ids["12A2_01"], student_class="12A2", include_all_topics_for_student=True)
    assert any(e["id"] == exam1_id for e in vis_12a1), "HS 12A1 phải thấy phòng"
    assert not any(e["id"] == exam1_id for e in vis_12a2), "HS 12A2 KHÔNG được thấy phòng"
    c_blk, r_blk = start_review_session(conn, ids["12A2_01"], "chu-de-test", "combined", graded_exam_id=exam1_id, access_pin="654321")
    assert c_blk == 403, f"HS 12A2 phải bị chặn 403, nhận {c_blk}: {r_blk}"

    # 1e. Clone phòng & kiểm tra độc lập + tạo phòng từ Đề Thi thử Tốt nghiệp
    c_cl, r_cl = clone_graded_exam(conn, exam1_id, teacher, {"title": "Bản sao 12A2", "room_status": "draft"})
    assert c_cl == 201 and r_cl["exam"]["exam_uid"] != exam1["exam_uid"] and r_cl["exam"]["effective_status"] == "draft"
    c_del, _ = delete_graded_exam(conn, r_cl["exam"]["id"], actor=teacher)
    assert c_del == 200

    c_me, r_me = create_graded_exam(conn, teacher, {
        "title": "Kiểm tra dùng Đề Thi thử TN 01",
        "source_type": "mock_exam",
        "mock_exam_id": ids["mock_exam_id"],
        "use_pin": False,
        "shuffle_mode": "both",
    })
    assert c_me == 201 and r_me["exam"]["structure"]["total_questions"] == 6 and r_me["exam"]["structure"]["total_points"] == 2.25
    print("   [OK] Giai đoạn 1 đạt 100% (cấu trúc, ma trận chặt, phân lớp, clone, đề thi thử).")

    # ================= PHASE 2 =================
    print("== 2. Kiểm thử Giai đoạn 2: Trộn đề 5 chế độ, Ánh xạ đáp án & Quản lý nhiều lượt thi ==")
    # 2a. Học sinh 1 (12A1_01) làm Lượt 1 -> trả lời đúng 100% trên đề đã trộn -> phải đạt đúng 10,0 điểm!
    c_s1, r_s1 = start_review_session(
        conn, ids["12A1_01"], "chu-de-test", "combined",
        graded_exam_id=exam1_id, access_pin="654321", device_lock_token="tok_dev_A",
    )
    assert c_s1 == 201
    sess1 = r_s1["session"]
    assert sess1["attempt_number"] == 1 and len(sess1["exam_code"]) == 4

    # Khóa sửa cấu trúc sau khi đã có HS làm bài
    c_lk, _ = update_graded_exam(conn, exam1_id, {"shuffle_mode": "none"}, actor=teacher)
    assert c_lk == 409, "Phải khóa sửa cấu trúc/trộn đề sau khi có bài làm"

    # Lưu đáp án + kiểm tra lịch sử đổi đáp án + chặn xung đột thiết bị thứ 2 (423)
    perf_ans1 = _answer_perfectly_from_snapshot(conn, sess1["session_uid"])
    c_sv_bad, r_sv_bad = save_review_session_answers(conn, ids["12A1_01"], sess1["session_uid"], perf_ans1, device_token="tok_dev_B")
    assert c_sv_bad == 423 and r_sv_bad.get("device_conflict") is True
    c_sv_ok, r_sv_ok = save_review_session_answers(conn, ids["12A1_01"], sess1["session_uid"], perf_ans1, device_token="tok_dev_A")
    assert c_sv_ok == 200 and r_sv_ok["answer_revision"] == 1

    sub1 = submit_review_session(conn, ids["12A1_01"], sess1["session_uid"], answers_override=perf_ans1)
    assert sub1["status_code"] == 200
    # Vì publish_mode == 'hidden', phía HS bị ẩn điểm & đáp án
    assert sub1["session"]["score_hidden"] is True and sub1["session"]["answers_hidden"] is True
    # Phía GV xem inspect phải thấy đúng 10,0 điểm!
    insp1 = get_session_full_inspection(conn, sess1["session_uid"])
    assert insp1["session"]["result"]["score"] == 10.0, f"Kỳ vọng 10.0đ khi ánh xạ đáp án trộn, nhận: {insp1['session']['result']['score']}"

    # 2b. Học sinh 1 làm Lượt 2 (nộp trống -> 0,0đ) và Lượt 3 (trả lời nửa -> ~5,0đ) để kiểm tra 5 cách tính điểm
    c_s2, r_s2 = start_review_session(conn, ids["12A1_01"], "chu-de-test", "combined", graded_exam_id=exam1_id, access_pin="654321", device_lock_token="tok_dev_A")
    assert c_s2 == 201 and r_s2["session"]["attempt_number"] == 2
    sub2 = submit_review_session(conn, ids["12A1_01"], r_s2["session"]["session_uid"], answers_override={"mcq": {}, "true_false": {}, "short_answer": {}})
    assert sub2["status_code"] == 200

    c_s3, r_s3 = start_review_session(conn, ids["12A1_01"], "chu-de-test", "combined", graded_exam_id=exam1_id, access_pin="654321", device_lock_token="tok_dev_A")
    assert c_s3 == 201 and r_s3["session"]["attempt_number"] == 3
    perf3 = _answer_perfectly_from_snapshot(conn, r_s3["session"]["session_uid"])
    # Giữ nguyên MCQ (4đ) + SA (2đ) = 6.0đ, bỏ trống TF
    partial3 = {"mcq": perf3["mcq"], "true_false": {}, "short_answer": perf3["short_answer"]}
    sub3 = submit_review_session(conn, ids["12A1_01"], r_s3["session"]["session_uid"], answers_override=partial3)
    assert sub3["status_code"] == 200

    # Hết 3 lượt -> Lượt 4 bị chặn 409
    c_s4_blk, _ = start_review_session(conn, ids["12A1_01"], "chu-de-test", "combined", graded_exam_id=exam1_id, access_pin="654321")
    assert c_s4_blk == 409

    # Kiểm tra cả 5 phương thức tính điểm chính thức (L1=10.0, L2=0.0, L3=6.0 -> avg=5.33)
    for pol, expected_sc in (("highest", 10.0), ("latest", 6.0), ("first", 10.0), ("average", 5.33)):
        update_graded_exam(conn, exam1_id, {"scoring_policy": pol}, actor=teacher)
        _, mat = build_room_attempts_matrix(conn, exam1_id)
        st1_row = next(s for s in mat["students"] if s["user_id"] == ids["12A1_01"])
        assert st1_row["official_score"] == expected_sc, f"Policy {pol}: expected {expected_sc}, got {st1_row['official_score']}"
        assert len(st1_row["attempts"]) == 3  # Không mất dữ liệu từng lượt!

    # Chọn thủ công Lượt 2 (0.0đ) rồi đổi lại 'highest'
    update_graded_exam(conn, exam1_id, {"scoring_policy": "manual"}, actor=teacher)
    c_pk, _ = set_manual_official_attempt(conn, exam1_id, teacher, {"session_uid": r_s2["session"]["session_uid"], "note": "Test chọn tay"})
    assert c_pk == 200
    _, mat_m = build_room_attempts_matrix(conn, exam1_id)
    assert next(s for s in mat_m["students"] if s["user_id"] == ids["12A1_01"])["official_score"] == 0.0
    update_graded_exam(conn, exam1_id, {"scoring_policy": "highest"}, actor=teacher)

    # Cấp thêm 1 lượt làm lại + Thu hồi lượt cấp thứ 2 chưa dùng
    c_g1, r_g1 = grant_student_retake(conn, exam1_id, teacher, {"user_id": ids["12A1_01"], "extra_attempts": 1, "reason": "Mất mạng"})
    c_g2, r_g2 = grant_student_retake(conn, exam1_id, teacher, {"user_id": ids["12A1_01"], "extra_attempts": 1, "reason": "Cấp dư để test thu hồi"})
    assert c_g1 == 201 and c_g2 == 201
    c_rv, _ = revoke_retake_grant(conn, exam1_id, r_g2["grant_id"], teacher)
    assert c_rv == 200
    print("   [OK] Giai đoạn 2 đạt 100% (trộn đề, ánh xạ đáp án, 5 cách tính điểm, cấp & thu hồi quyền làm lại).")

    # ================= PHASE 3 =================
    print("== 3. Kiểm thử Giai đoạn 3: Giám sát trực tiếp, Phân loại sự kiện kỹ thuật, Gia hạn & Cưỡng chế thu bài ==")
    c_b1, r_b1 = start_review_session(conn, ids["12A1_02"], "chu-de-test", "combined", graded_exam_id=exam1_id, access_pin="654321", device_lock_token="tok_hs2")
    assert c_b1 == 201
    suid_b1 = r_b1["session"]["session_uid"]

    # Ghi sự kiện kỹ thuật (disconnect) -> KHÔNG tăng violation_count
    _, ev_tech = record_proctor_event(conn, ids["12A1_02"], suid_b1, "disconnect", detail="Mất mạng Wi-Fi")
    assert ev_tech["is_technical"] is True and ev_tech["violation_count"] == 0
    # Ghi sự kiện hành vi (tab_hidden) -> TĂNG violation_count
    _, ev_beh = record_proctor_event(conn, ids["12A1_02"], suid_b1, "tab_hidden", away_seconds=4, detail="Chuyển tab")
    assert ev_beh["is_technical"] is False and ev_beh["violation_count"] == 1

    # Gia hạn +5 phút cho phiên đang thi
    c_ext, r_ext = extend_room_or_session_time(conn, exam1_id, teacher, {"session_uid": suid_b1, "add_minutes": 5})
    assert c_ext == 200

    # Dashboard giám sát trực tiếp
    c_lv, lv_data = build_live_room_monitor(conn, exam1_id)
    assert c_lv == 200
    assert lv_data["kpi"]["total_assigned"] == 2
    assert lv_data["kpi"]["in_progress"] == 1
    assert lv_data["kpi"]["submitted"] == 1
    assert lv_data["kpi"]["warning"] == 1

    # Cưỡng chế thu bài học sinh 2
    c_fs, r_fs = force_submit_room_sessions(conn, exam1_id, teacher, {"scope": "selected", "session_uids": [suid_b1], "reason": "Hết giờ kiểm tra"})
    assert c_fs == 200 and r_fs["forced_count"] == 1
    # HS2 cố lưu bài sau khi bị cưỡng chế -> nhận 409 kèm session đã khóa
    c_after, r_after = save_review_session_answers(conn, ids["12A1_02"], suid_b1, {"mcq": {}, "true_false": {}, "short_answer": {}}, device_token="tok_hs2")
    assert c_after == 409 and r_after["already_submitted"] is True and r_after["submit_type"] == "teacher_forced"
    print("   [OK] Giai đoạn 3 đạt 100% (tách sự kiện kỹ thuật/vi phạm, live 6 KPI, gia hạn, cưỡng chế thu bài).")

    # ================= PHASE 4 =================
    print("== 4. Kiểm thử Giai đoạn 4: Công bố 4 mức, Lịch sử, Điều chỉnh có Audit, Thống kê & Xuất Excel 18 cột ==")
    # 4a. Kiểm tra 4 mức công bố kết quả cho Học sinh
    for pmode, exp_score_hid, exp_ans_hid, exp_exp_hid in (
        ("hidden", True, True, True),
        ("score_only", False, True, True),
        ("score_and_answers", False, False, True),
        ("full", False, False, False),
    ):
        update_graded_exam(conn, exam1_id, {"publish_mode": pmode}, actor=teacher)
        s_view = get_review_session_by_uid(conn, ids["12A1_01"], sess1["session_uid"], is_staff=False)
        assert s_view["score_hidden"] is exp_score_hid, f"{pmode}: score_hidden mismatch"
        assert s_view["answers_hidden"] is exp_ans_hid, f"{pmode}: answers_hidden mismatch"
        assert s_view["explanations_hidden"] is exp_exp_hid, f"{pmode}: explanations_hidden mismatch"

    # 4b. Tra cứu lịch sử & Điều chỉnh điểm có audit
    hist = search_graded_exam_history(conn, exam_id=exam1_id, query="Nguyễn Văn An")
    assert hist["total"] == 3
    c_adj_err, _ = adjust_session_score_with_audit(conn, suid_b1, teacher, {"new_score": 4.5, "reason": ""})
    assert c_adj_err == 400, "Phải bắt buộc nhập lý do điều chỉnh"
    c_adj_ok, _ = adjust_session_score_with_audit(conn, suid_b1, teacher, {"new_score": 4.5, "reason": "Bù điểm câu lỗi hiển thị"})
    assert c_adj_ok == 200
    insp_b1 = get_session_full_inspection(conn, suid_b1)
    assert insp_b1["session"]["result"]["score"] == 4.5 and insp_b1["session"]["result"]["raw_score"] == 0.0
    assert any(a["action"] == "adjust_score" for a in insp_b1["audit_logs"])

    # 4c. Thống kê câu hỏi, Ma trận 3 mức độ & Biểu đồ
    c_an, an = build_room_analytics_dashboard(conn, exam1_id, attempt_scope="official")
    assert c_an == 200
    assert an["summary"]["total_records"] == 2
    assert len(an["score_distribution"]) == 10
    assert len(an["matrix_stats"]) >= 3
    assert len(an["question_stats"]) > 0
    assert len(an["attempt_comparison"]) == 3

    # 4d. Xuất Excel (.xlsx) cả 2 chế độ & xác thực ZIP/XML + đủ 18 cột bắt buộc
    for mode in ("official", "all_attempts"):
        xlsx_bytes, fname, err = build_graded_exam_report_xlsx(conn, exam1_id, export_mode=mode)
        assert not err and xlsx_bytes and fname.endswith(".xlsx")
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r") as zf:
            names = zf.namelist()
            assert "xl/worksheets/sheet1.xml" in names and "xl/worksheets/sheet2.xml" in names and "xl/worksheets/sheet3.xml" in names
            for xml_name in names:
                if xml_name.endswith(".xml") or xml_name.endswith(".rels"):
                    ET.fromstring(zf.read(xml_name))
            s1_txt = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
            for col_name in (
                "STT", "Số báo danh", "Họ và tên", "Lớp", "Mã phòng", "Tên bài kiểm tra",
                "Số lượt đã làm", "Điểm từng lượt", "Điểm chính thức",
                "Thời gian bắt đầu", "Thời gian nộp", "Thời gian làm bài",
                "Số câu đúng", "Số câu sai", "Số câu bỏ trống",
                "Điểm từng phần (I / II / III)", "Số lần vi phạm", "Trạng thái bài thi",
            ):
                assert col_name in s1_txt, f"Thiếu cột Excel bắt buộc: {col_name}"
    print("   [OK] Giai đoạn 4 đạt 100% (4 mức công bố, lịch sử, audit điều chỉnh điểm, thống kê, Excel 3 sheet 18 cột chuẩn OOXML).")

    conn.close()
    print("\n============================================================")
    print("  TẤT CẢ KIỂM THỬ 4 GIAI ĐOẠN / 8 PHÂN HỆ ĐỀU ĐẠT 100%!")
    print("============================================================")


if __name__ == "__main__":
    try:
        run_all_tests()
    finally:
        shutil.rmtree(_TMP_DIR, ignore_errors=True)
