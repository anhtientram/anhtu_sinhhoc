"""
Hệ thống Bài giảng tương tác từ PowerPoint (.pptx) có lồng tiếng (Phương án 3B — Offline macOS)
cho Web App Giảng dạy Sinh học 12 (CT GDPT 2018).

- Thuần Python 3 stdlib (zipfile + xml.etree.ElementTree), không đòi hỏi thư viện ngoài khi chạy server.py.
- Hỗ trợ cả 2 nguồn:
  1) Nút tải lên file PowerPoint (.pptx) từ trình duyệt (hỗ trợ file lớn đến 250 MB).
  2) Quét & nhập trực tiếp từ thư mục cục bộ "GIÁO ÁN ĐIỆN TỬ" (tức thì, không cần upload).
- Tự động trích xuất slide, tiêu đề, gạch đầu dòng phân cấp, bảng, SmartArt, hình ảnh (lọc bỏ ảnh nền lặp),
  ghi chú diễn giả (Speaker Notes), âm thanh nhúng trong PowerPoint (nếu có), sinh kịch bản giảng bài
  tiếng Việt chuẩn hóa phát âm thuật ngữ Sinh học 12 và chèn câu hỏi tương tác (Checkpoint).
- Hỗ trợ song song cả SQLite (local) và MySQL (Wasmer Edge).
"""

import hashlib
import io
import json
import os
import posixpath
import re
import secrets
import shutil
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

from database import BASE_DIR, DATA_DIR, IS_MYSQL, now_iso

STATIC_DIR = os.path.join(BASE_DIR, "static")
EXTRA_UPLOADS_DIR = os.environ.get("UPLOADS_DIR", "").strip()

# 2 bản thu âm giọng chuẩn mà Thầy đã gửi — tự động nạp sẵn nếu tồn tại trên máy
PRELOADED_VOICE_SAMPLES = [
    {
        "profile_uid": "teacher-voice-clip-1",
        "name": "Giọng Thầy — Mẫu 1 (17 giây · Rõ nét)",
        "duration_seconds": 17.0,
        "is_default": 1,
        "transcript": (
            "Với phương châm xây dựng nền giáo dục mở, linh hoạt, bình đẳng trong tiếp cận cơ hội học tập, "
            "lĩnh vực giáo dục thường xuyên tiếp tục khẳng định vai trò quan trọng trong việc tạo điều kiện "
            "học tập suốt đời cho mọi người dân, đồng thời góp phần đào tạo nguồn nhân lực, thực hiện phân luồng "
            "học sinh và xây dựng xã hội học tập trên địa bàn thành phố."
        ),
        "candidate_paths": [
            os.path.join(DATA_DIR, "voice_samples", "thay_mau_1.m4a"),
            os.path.join(DATA_DIR, "voice_samples", "thay_mau_1.wav"),
            "/Users/bachanhtu/.gemini/antigravity/brain/e53b5d2b-8799-4c57-9d27-31a6f0c720c2/.user_uploaded/uploaded_media_0_1796528087957.m4a",
        ],
    },
    {
        "profile_uid": "teacher-voice-clip-2",
        "name": "Giọng Thầy — Mẫu 2 (23 giây · Giảng bài)",
        "duration_seconds": 23.0,
        "is_default": 0,
        "transcript": (
            "Năm học 2025 - 2026, với sự quan tâm chỉ đạo của Bộ Giáo dục và Đào tạo, Thành ủy, Ủy ban nhân dân "
            "thành phố, cùng sự nỗ lực của đội ngũ cán bộ quản lý, giáo viên và người học, lĩnh vực giáo dục "
            "thường xuyên Thành phố Hồ Chí Minh đã đạt được nhiều kết quả tích cực, từng bước nâng cao chất lượng "
            "giáo dục, thúc đẩy chuyển đổi số và khẳng định vai trò là một bộ phận quan trọng của hệ thống giáo dục quốc dân."
        ),
        "candidate_paths": [
            os.path.join(DATA_DIR, "voice_samples", "thay_mau_2.m4a"),
            os.path.join(DATA_DIR, "voice_samples", "thay_mau_2.wav"),
            "/Users/bachanhtu/.gemini/antigravity/brain/e53b5d2b-8799-4c57-9d27-31a6f0c720c2/.user_uploaded/uploaded_media_1_1796528087957.m4a",
        ],
    },
]

# OOXML namespaces
NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "dgm": "http://schemas.openxmlformats.org/drawingml/2006/diagram",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}

ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"}
ALLOWED_AUDIO_EXTS = {".m4a", ".mp3", ".wav", ".ogg", ".webm", ".aac"}

# ---------------------- DATABASE SCHEMA (SQLITE + MYSQL) ----------------------

SQLITE_LECTURES_SCHEMA = """
CREATE TABLE IF NOT EXISTS interactive_lectures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lecture_uid TEXT UNIQUE NOT NULL,
    topic_id TEXT NOT NULL,
    lesson_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    source_filename TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT 'upload',
    slides_json TEXT NOT NULL,
    slide_count INTEGER NOT NULL DEFAULT 0,
    checkpoint_count INTEGER NOT NULL DEFAULT 0,
    audio_ready_count INTEGER NOT NULL DEFAULT 0,
    voice_profile_uid TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'published',
    created_by INTEGER,
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lectures_topic ON interactive_lectures(topic_id, status, updated_at);

CREATE TABLE IF NOT EXISTS teacher_voice_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_uid TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    audio_url TEXT NOT NULL,
    local_path TEXT NOT NULL DEFAULT '',
    transcript TEXT NOT NULL DEFAULT '',
    duration_seconds REAL NOT NULL DEFAULT 0.0,
    engine TEXT NOT NULL DEFAULT 'auto',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS student_lecture_progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    lecture_uid TEXT NOT NULL,
    completed_slides_json TEXT NOT NULL DEFAULT '[]',
    checkpoint_results_json TEXT NOT NULL DEFAULT '{}',
    last_slide_index INTEGER NOT NULL DEFAULT 0,
    completion_pct REAL NOT NULL DEFAULT 0.0,
    total_watch_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, lecture_uid)
);

CREATE INDEX IF NOT EXISTS idx_lecture_prog_user ON student_lecture_progress(user_id, lecture_uid);
"""

MYSQL_LECTURES_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS interactive_lectures (
        id INT AUTO_INCREMENT PRIMARY KEY,
        lecture_uid VARCHAR(80) UNIQUE NOT NULL,
        topic_id VARCHAR(120) NOT NULL,
        lesson_id VARCHAR(120) NOT NULL DEFAULT '',
        title VARCHAR(300) NOT NULL,
        subtitle VARCHAR(500) NOT NULL DEFAULT '',
        source_filename VARCHAR(300) NOT NULL DEFAULT '',
        source_type VARCHAR(32) NOT NULL DEFAULT 'upload',
        slides_json LONGTEXT NOT NULL,
        slide_count INT NOT NULL DEFAULT 0,
        checkpoint_count INT NOT NULL DEFAULT 0,
        audio_ready_count INT NOT NULL DEFAULT 0,
        voice_profile_uid VARCHAR(80) NOT NULL DEFAULT '',
        status VARCHAR(24) NOT NULL DEFAULT 'published',
        created_by INT NULL,
        created_by_name VARCHAR(255) NOT NULL DEFAULT '',
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_lectures_topic (topic_id, status, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS teacher_voice_profiles (
        id INT AUTO_INCREMENT PRIMARY KEY,
        profile_uid VARCHAR(80) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        audio_url VARCHAR(500) NOT NULL,
        local_path VARCHAR(500) NOT NULL DEFAULT '',
        transcript TEXT NOT NULL,
        duration_seconds DOUBLE NOT NULL DEFAULT 0.0,
        engine VARCHAR(32) NOT NULL DEFAULT 'auto',
        is_default TINYINT(1) NOT NULL DEFAULT 0,
        created_by INT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS student_lecture_progress (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        lecture_uid VARCHAR(80) NOT NULL,
        completed_slides_json LONGTEXT NOT NULL,
        checkpoint_results_json LONGTEXT NOT NULL,
        last_slide_index INT NOT NULL DEFAULT 0,
        completion_pct DOUBLE NOT NULL DEFAULT 0.0,
        total_watch_seconds INT NOT NULL DEFAULT 0,
        updated_at VARCHAR(40) NOT NULL,
        UNIQUE KEY uq_student_lecture_prog (user_id, lecture_uid),
        INDEX idx_lecture_prog_user (user_id, lecture_uid)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
]


def _uploads_root() -> str:
    return EXTRA_UPLOADS_DIR or os.path.join(STATIC_DIR, "uploads")


def get_lecture_assets_dir(lecture_uid: str) -> str:
    d = os.path.join(_uploads_root(), "lectures", lecture_uid)
    os.makedirs(d, exist_ok=True)
    return d


def get_voice_profiles_dir() -> str:
    d = os.path.join(_uploads_root(), "voice_profiles")
    os.makedirs(d, exist_ok=True)
    return d


def resolve_upload_url_to_local_path(url_path: str) -> str:
    """Đổi đường dẫn web `/uploads/...` sang đường dẫn tệp cục bộ thật."""
    raw = str(url_path or "").strip()
    if not raw:
        return ""
    if os.path.isfile(raw):
        return raw
    rel = raw.lstrip("/")
    if rel.startswith("sinhhoc12/"):
        rel = rel[len("sinhhoc12/"):]
    if rel.startswith("uploads/"):
        sub = rel[len("uploads/"):]
        if EXTRA_UPLOADS_DIR:
            cand = os.path.normpath(os.path.join(EXTRA_UPLOADS_DIR, sub))
            if os.path.isfile(cand):
                return cand
        cand2 = os.path.normpath(os.path.join(STATIC_DIR, "uploads", sub))
        if os.path.isfile(cand2):
            return cand2
    return ""


def ensure_interactive_lectures_schema(conn, existing_tables=None):
    """Tạo bảng cho Bài giảng tương tác & Hồ sơ giọng nói (an toàn cho cả SQLite lẫn MySQL)."""
    cur = conn.cursor()
    if not IS_MYSQL:
        cur.executescript(SQLITE_LECTURES_SCHEMA)
        conn.commit()
    else:
        existing = set(existing_tables or ())
        created_any = False
        for stmt in MYSQL_LECTURES_STATEMENTS:
            m = re.search(r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)", stmt, re.IGNORECASE)
            tbl = m.group(1).lower() if m else ""
            if tbl and tbl in existing:
                continue
            cur.execute(stmt)
            created_any = True
        if created_any:
            conn.commit()

    # Tự động nạp sẵn 2 mẫu giọng Thầy đã gửi nếu tìm thấy trên ổ đĩa máy Mac
    try:
        seed_preloaded_voice_profiles(conn)
    except Exception:
        pass


def seed_preloaded_voice_profiles(conn) -> int:
    """Sao chép & đăng ký 2 mẫu thu âm giọng Thầy vào hệ thống nếu có sẵn trên máy."""
    seeded = 0
    ts = now_iso()
    vdir = get_voice_profiles_dir()
    has_any_default = bool(
        conn.execute("SELECT id FROM teacher_voice_profiles WHERE is_default = 1 LIMIT 1").fetchone()
    )

    for sample in PRELOADED_VOICE_SAMPLES:
        puid = sample["profile_uid"]
        existing = conn.execute(
            "SELECT id, local_path, audio_url FROM teacher_voice_profiles WHERE profile_uid = ?",
            (puid,),
        ).fetchone()
        if existing:
            lp = existing["local_path"] or resolve_upload_url_to_local_path(existing["audio_url"])
            if lp and os.path.isfile(lp):
                continue

        src_file = ""
        for cand in sample["candidate_paths"]:
            if cand and os.path.isfile(cand):
                src_file = cand
                break
        if not src_file:
            continue

        ext = os.path.splitext(src_file)[1].lower() or ".m4a"
        dest_name = f"{puid}{ext}"
        dest_path = os.path.join(vdir, dest_name)
        try:
            shutil.copy2(src_file, dest_path)
        except Exception:
            continue

        audio_url = f"/uploads/voice_profiles/{dest_name}"
        is_def = 1 if (sample.get("is_default") and not has_any_default) else 0
        if is_def:
            has_any_default = True

        if existing:
            conn.execute(
                """
                UPDATE teacher_voice_profiles
                SET audio_url = ?, local_path = ?, updated_at = ?
                WHERE profile_uid = ?
                """,
                (audio_url, dest_path, ts, puid),
            )
        else:
            conn.execute(
                """
                INSERT INTO teacher_voice_profiles
                (profile_uid, name, audio_url, local_path, transcript, duration_seconds, engine, is_default, created_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 'auto', ?, NULL, ?, ?)
                """,
                (
                    puid,
                    sample["name"],
                    audio_url,
                    dest_path,
                    sample["transcript"],
                    float(sample["duration_seconds"]),
                    is_def,
                    ts,
                    ts,
                ),
            )
        seeded += 1

    if seeded:
        conn.commit()
    return seeded


# ---------------------- LOCAL "GIÁO ÁN ĐIỆN TỬ" SCANNER ----------------------

def _normalize_ascii_name(text: str) -> str:
    norm = unicodedata.normalize("NFC", str(text or "")).strip().lower()
    no_d = norm.replace("đ", "d")
    ascii_str = unicodedata.normalize("NFKD", no_d).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[\s_\-]+", " ", ascii_str).strip()


def find_pptx_library_dir() -> str:
    """Tìm thư mục 'GIÁO ÁN ĐIỆN TỬ' (hỗ trợ Unicode NFC/NFD, chữ đ/Đ, trong BASE_DIR hoặc data/)."""
    env_dir = (os.environ.get("PPTX_LIBRARY_DIR") or "").strip()
    if env_dir and os.path.isdir(env_dir):
        return env_dir

    candidates = [BASE_DIR, os.path.join(BASE_DIR, "data"), DATA_DIR]
    seen = set()
    for root in candidates:
        if not root or root in seen or not os.path.isdir(root):
            continue
        seen.add(root)
        try:
            for entry in os.listdir(root):
                full = os.path.join(root, entry)
                if not os.path.isdir(full):
                    continue
                asc = _normalize_ascii_name(entry)
                if (
                    "giao an dien tu" in asc
                    or ("giao an" in asc and "dien tu" in asc)
                    or ("bai giang" in asc and ("dien tu" in asc or "ppt" in asc or "powerpoint" in asc))
                ):
                    return full
        except Exception:
            continue
    return ""


def _guess_topic_id_from_path(rel_path: str, topics_list: list) -> str:
    """Gợi ý Chủ đề tương ứng dựa vào tên thư mục/tên file (VD: Chủ đề 1, CĐ 2, Bài 3...)."""
    asc = _normalize_ascii_name(rel_path)
    m_cd = re.search(r"(?:chu de|cd|chuong)\s*(\d+)", asc)
    if m_cd:
        num = int(m_cd.group(1))
        for t in topics_list:
            if int(t.get("order_index") or 0) == num or t.get("id") == f"chu-de-{num}":
                return t["id"]
    # So khớp từ khóa tên bài học nếu có
    for t in topics_list:
        t_asc = _normalize_ascii_name(t.get("title") or "")
        t_short = re.sub(r"^chu de\s*\d+\s*", "", t_asc).strip()
        words = [w for w in t_short.split() if len(w) >= 4]
        if len(words) >= 2:
            hits = sum(1 for w in words[:5] if w in asc)
            if hits >= 2:
                return t["id"]
    return topics_list[0]["id"] if topics_list else "chu-de-1"


def list_local_pptx_files(conn=None) -> dict:
    """Quét toàn bộ thư mục 'GIÁO ÁN ĐIỆN TỬ' trả về danh sách .pptx (và cảnh báo file .ppt cũ)."""
    pdir = find_pptx_library_dir()
    if not pdir:
        return {
            "found": False,
            "folder_path": "",
            "folder_name": "GIÁO ÁN ĐIỆN TỬ",
            "files": [],
            "pptx_count": 0,
            "legacy_ppt_count": 0,
        }

    topics_list = []
    imported_map = {}
    if conn is not None:
        try:
            trows = conn.execute("SELECT id, order_index, title FROM topics ORDER BY order_index ASC").fetchall()
            topics_list = [dict(r) for r in trows]
        except Exception:
            topics_list = []
        try:
            lrows = conn.execute(
                "SELECT lecture_uid, source_filename, topic_id, title, slide_count, audio_ready_count FROM interactive_lectures"
            ).fetchall()
            for r in lrows:
                fn_key = unicodedata.normalize("NFC", str(r["source_filename"] or "")).strip().lower()
                if fn_key:
                    imported_map[fn_key] = {
                        "lecture_uid": r["lecture_uid"],
                        "topic_id": r["topic_id"],
                        "title": r["title"],
                        "slide_count": r["slide_count"],
                        "audio_ready_count": r["audio_ready_count"],
                    }
        except Exception:
            imported_map = {}

    abs_pdir = os.path.abspath(pdir)
    files = []
    pptx_count = 0
    legacy_ppt_count = 0

    try:
        for dirpath, dirnames, filenames in os.walk(abs_pdir):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d != "__MACOSX")
            for fn in sorted(filenames):
                if fn.startswith(".") or fn.startswith("~$"):
                    continue
                ext = os.path.splitext(fn)[1].lower()
                if ext not in (".pptx", ".ppt"):
                    continue
                fpath = os.path.join(dirpath, fn)
                if not os.path.isfile(fpath):
                    continue
                rel = os.path.relpath(fpath, abs_pdir).replace("\\", "/")
                rel_nfc = unicodedata.normalize("NFC", rel)
                folder_rel = os.path.dirname(rel_nfc)
                base_nfc = os.path.basename(rel_nfc)
                size_bytes = os.path.getsize(fpath)
                size_mb = round(size_bytes / (1024.0 * 1024.0), 2)
                supported = ext == ".pptx"
                if supported:
                    pptx_count += 1
                else:
                    legacy_ppt_count += 1

                imp_info = imported_map.get(rel_nfc.lower()) or imported_map.get(base_nfc.lower())
                files.append(
                    {
                        "filename": rel_nfc,
                        "raw_name": rel,
                        "basename": base_nfc,
                        "folder": folder_rel,
                        "ext": ext,
                        "supported": supported,
                        "needs_conversion": not supported,
                        "size_bytes": size_bytes,
                        "size_mb": size_mb,
                        "suggested_topic_id": _guess_topic_id_from_path(rel_nfc, topics_list),
                        "imported": imp_info,
                    }
                )
    except Exception:
        pass

    return {
        "found": True,
        "folder_path": abs_pdir,
        "folder_name": unicodedata.normalize("NFC", os.path.basename(abs_pdir)),
        "files": files,
        "pptx_count": pptx_count,
        "legacy_ppt_count": legacy_ppt_count,
    }


def resolve_local_pptx_path(requested_name: str) -> str:
    """Giải mã tên file trong 'GIÁO ÁN ĐIỆN TỬ' an toàn (chống path traversal)."""
    pdir = find_pptx_library_dir()
    if not pdir or not requested_name:
        return ""
    abs_pdir = os.path.abspath(pdir)
    req_norm = unicodedata.normalize("NFC", str(requested_name).replace("\\", "/")).strip().lstrip("/")
    if ".." in req_norm.split("/"):
        return ""
    listing = list_local_pptx_files(conn=None)
    for item in listing.get("files") or []:
        if item["filename"] == req_norm or item["basename"] == os.path.basename(req_norm):
            fpath = os.path.abspath(os.path.join(abs_pdir, item["raw_name"]))
            try:
                if os.path.commonpath([fpath, abs_pdir]) == abs_pdir and os.path.isfile(fpath):
                    return fpath
            except ValueError:
                continue
    return ""


# ---------------------- BIOLOGY 12 TTS PRONUNCIATION NORMALIZER ----------------------

_BIO12_TTS_RULES = [
    # Chiều mạch polynucleotide
    (r"5['’′]\s*(?:->|→|–|-)\s*3['’′]", "năm phẩy đến ba phẩy"),
    (r"3['’′]\s*(?:->|→|–|-)\s*5['’′]", "ba phẩy đến năm phẩy"),
    (r"\b5['’′](?!\w)", "đầu năm phẩy"),
    (r"\b3['’′](?!\w)", "đầu ba phẩy"),
    # Các phân tử axit nucleic & năng lượng
    (r"\bmRNA\b", "mờ rờ nờ a"),
    (r"\btRNA\b", "tê rờ nờ a"),
    (r"\brRNA\b", "rờ rờ nờ a"),
    (r"\bmARN\b", "mờ a rờ nờ"),
    (r"\btARN\b", "tê a rờ nờ"),
    (r"\brARN\b", "rờ a rờ nờ"),
    (r"\bDNA\b", "đê en a"),
    (r"\bADN\b", "a đê en"),
    (r"\bRNA\b", "rờ nờ a"),
    (r"\bARN\b", "a rờ nờ"),
    (r"\bATP\b", "a tê pê"),
    (r"\bADP\b", "a đê pê"),
    (r"\bAMP\b", "a mờ pê"),
    (r"\bNADPH\b", "en a đê pê hát"),
    (r"\bNADP\+?", "en a đê pê"),
    (r"\bNADH\b", "en a đê hát"),
    (r"\bFADH2\b", "ép a đê hát hai"),
    # Nhiễm sắc thể & di truyền học
    (r"\bNST\b", "nhiễm sắc thể"),
    (r"\bKG\b", "kiểu gen"),
    (r"\bKH\b", "kiểu hình"),
    (r"\bBDTH\b", "biến dị tổ hợp"),
    (r"\bĐB\b", "đột biến"),
    (r"\bSV\b", "sinh vật"),
    (r"\bTB\b", "tế bào"),
    (r"\bMT\b", "môi trường"),
    (r"\bCLTN\b", "chọn lọc tự nhiên"),
    (r"\bTH\b", "tổng hợp"),
    (r"\bQT\b", "quần thể"),
    (r"\bQX\b", "quần xã"),
    (r"\bHST\b", "hệ sinh thái"),
    (r"\bP\s*:\s*", "thế hệ bố mẹ P: "),
    (r"\bF1\b", "ép một"),
    (r"\bF2\b", "ép hai"),
    (r"\bF3\b", "ép ba"),
    (r"\bFn\b", "ép nờ"),
    (r"\b2n\b", "hai nờ"),
    (r"\b3n\b", "ba nờ"),
    (r"\b4n\b", "bốn nờ"),
    # Thuật ngữ tiếng Anh phổ biến trong SGK Sinh học 12 GDPT 2018
    (r"\boperon\s+Lac\b", "ô-pê-rôn lắc"),
    (r"\boperon\b", "ô-pê-rôn"),
    (r"\ballele\b", "a-len"),
    (r"\bnucleotide\b", "nu-clê-ô-tít"),
    (r"\bpolynucleotide\b", "pô-li-nu-clê-ô-tít"),
    (r"\bpolypeptide\b", "pô-li-pép-tít"),
    (r"\bamino\s+acid\b", "a-mi-nô a-xít"),
    (r"\bribosome\b", "ri-bô-xôm"),
    (r"\bcodon\b", "cô-đôn"),
    (r"\banticodon\b", "an-ti-cô-đôn"),
    (r"\bpromoter\b", "vùng khởi động prô-mô-tơ"),
    (r"\boperator\b", "vùng vận hành ô-pê-ra-tơ"),
    (r"\bpolymerase\b", "pô-li-mê-ra-zơ"),
    (r"\bligase\b", "li-ga-zơ"),
    (r"\bhelicase\b", "hê-li-ca-zơ"),
    (r"\bplasmid\b", "plát-mít"),
    (r"\bvector\b", "véc-tơ"),
    (r"\bgene\b", "gen"),
    (r"\bprotein\b", "prô-tê-in"),
    (r"\benzyme\b", "en-zim"),
    (r"\bchromosome\b", "nhiễm sắc thể"),
    (r"\bchromatin\b", "chất nhiễm sắc"),
    (r"\bchromatid\b", "crô-ma-tít"),
    (r"\bnucleosome\b", "nu-clê-ô-xôm"),
    (r"\bhistone\b", "hít-tôn"),
    (r"\blocus\b", "lô-cút"),
    (r"\blactose\b", "lắc-tô-zơ"),
    (r"\bglucose\b", "glu-cô-zơ"),
    # Công thức hóa học & ký hiệu
    (r"\bCO2\b", "xê ô hai"),
    (r"\bO2\b", "ô hai"),
    (r"\bH2O\b", "hát hai ô"),
    (r"\bN2\b", "ni tơ"),
    (r"\bNH3\b", "en hát ba"),
    (r"\bNH4\+", "i-ông a-mô-ni"),
    (r"\bNO3-", "i-ông ni-trát"),
    (r"\bC6H12O6\b", "glu-cô-zơ"),
    (r"\bUV\b", "tia tử ngoại u vê"),
    (r"\bSGK\b", "sách giáo khoa"),
    (r"\bGDPT\b", "giáo dục phổ thông"),
    (r"°\s*C\b", " độ xê"),
    (r"%", " phần trăm"),
    (r"→|-->|->", " dẫn đến "),
    (r"↔|<->|<=>", " tương tác hai chiều với "),
    (r"≥|>=", " lớn hơn hoặc bằng "),
    (r"≤|<=", " nhỏ hơn hoặc bằng "),
    (r"≠|!=", " khác "),
    (r"±", " cộng trừ "),
    (r"×", " nhân "),
]


def normalize_bio12_for_tts(text: str) -> str:
    """
    Chuyển đổi thuật ngữ & ký hiệu Sinh học 12 sang dạng đọc tiếng Việt tự nhiên
    dành cho bộ tổng hợp giọng nói (VieNeu-TTS / F5-TTS-Vietnamese).
    """
    s = str(text or "").strip()
    if not s:
        return ""
    # Chuẩn hóa chữ số chỉ số dưới/trên Unicode về ASCII để khớp rule
    sub_map = str.maketrans("₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "01234567890123456789+-")
    s = s.translate(sub_map)
    s = re.sub(r"[•▪▫●○◆◇▶►➤➢]+\s*", "", s)
    s = re.sub(r"\s+", " ", s)

    for pattern, repl in _BIO12_TTS_RULES:
        s = re.sub(pattern, repl, s, flags=re.IGNORECASE if pattern.startswith(r"\boperon") or pattern.startswith(r"\ballele") or pattern.startswith(r"\bnucleotide") or pattern.startswith(r"\bpoly") or pattern.startswith(r"\bamino") or pattern.startswith(r"\bribo") or pattern.startswith(r"\bcodon") or pattern.startswith(r"\banti") or pattern.startswith(r"\bprom") or pattern.startswith(r"\boper") or pattern.startswith(r"\bligase") or pattern.startswith(r"\bheli") or pattern.startswith(r"\bplasmid") or pattern.startswith(r"\bvector") or pattern.startswith(r"\bgene") or pattern.startswith(r"\bprotein") or pattern.startswith(r"\benzyme") or pattern.startswith(r"\bchrom") or pattern.startswith(r"\bnucleo") or pattern.startswith(r"\bhistone") or pattern.startswith(r"\blocus") or pattern.startswith(r"\blactose") or pattern.startswith(r"\bglucose") else 0)

    # Làm sạch dấu ngoặc / khoảng trắng thừa để giọng đọc mượt
    s = re.sub(r"\s*([,;:.!?])\s*", r"\1 ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if s and s[-1] not in ".!?":
        s += "."
    return s


# ---------------------- PURE-PYTHON .PPTX PARSER ----------------------

def _clean_slide_text(txt: str) -> str:
    if not txt:
        return ""
    txt = txt.replace("\x0b", "\n").replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in txt.split("\n")]
    return "\n".join(ln for ln in lines if ln).strip()


def _parse_rels_xml(zf: zipfile.ZipFile, rels_path: str) -> dict:
    """Đọc file .rels -> {rId: {'target': ..., 'type': ...}}."""
    if rels_path not in zf.namelist():
        return {}
    out = {}
    try:
        root = ET.fromstring(zf.read(rels_path))
        for rel in root.findall("rel:Relationship", NS):
            rid = rel.attrib.get("Id") or ""
            target = rel.attrib.get("Target") or ""
            rtype = rel.attrib.get("Type") or ""
            tmode = (rel.attrib.get("TargetMode") or "").lower()
            if rid and tmode != "external":
                out[rid] = {"target": target, "type": rtype}
    except Exception:
        pass
    return out


def _resolve_zip_target(base_part: str, target: str) -> str:
    if not target:
        return ""
    if target.startswith("/"):
        return target.lstrip("/")
    base_dir = posixpath.dirname(base_part)
    return posixpath.normpath(posixpath.join(base_dir, target)).lstrip("/")


def _extract_paragraphs_from_txbody(tx_body) -> list:
    """Trích danh sách đoạn văn [{text, level}] từ <p:txBody> hoặc <a:txBody>."""
    out = []
    if tx_body is None:
        return out
    for p_el in tx_body.findall("a:p", NS):
        ppr = p_el.find("a:pPr", NS)
        lvl = 0
        if ppr is not None and "lvl" in ppr.attrib:
            try:
                lvl = max(0, min(4, int(ppr.attrib["lvl"])))
            except Exception:
                lvl = 0
        parts = []
        for child in p_el:
            tag = child.tag.split("}")[-1]
            if tag == "r":
                t_el = child.find("a:t", NS)
                if t_el is not None and t_el.text:
                    parts.append(t_el.text)
            elif tag == "fld":
                t_el = child.find("a:t", NS)
                if t_el is not None and t_el.text:
                    parts.append(t_el.text)
            elif tag == "br":
                parts.append("\n")
        raw = "".join(parts)
        cleaned = _clean_slide_text(raw)
        if cleaned:
            # Nếu đoạn có xuống dòng mềm, tách gọn từng dòng
            for sub_ln in cleaned.split("\n"):
                sub_ln = sub_ln.strip()
                if sub_ln:
                    out.append({"text": sub_ln, "level": lvl})
    return out


def _extract_table_from_tbl(tbl_el) -> list:
    rows_out = []
    for tr in tbl_el.findall("a:tr", NS):
        row_cells = []
        for tc in tr.findall("a:tc", NS):
            tx = tc.find("a:txBody", NS)
            paras = _extract_paragraphs_from_txbody(tx)
            cell_txt = " ".join(p["text"] for p in paras).strip()
            row_cells.append(cell_txt)
        if any(c for c in row_cells):
            rows_out.append(row_cells)
    if not rows_out:
        return []
    max_cols = max(len(r) for r in rows_out)
    return [r + [""] * (max_cols - len(r)) for r in rows_out]


def _extract_smartart_texts(zf: zipfile.ZipFile, diagram_data_part: str) -> list:
    """Trích toàn bộ nội dung chữ bên trong SmartArt (ppt/diagrams/data*.xml)."""
    if not diagram_data_part or diagram_data_part not in zf.namelist():
        return []
    out = []
    try:
        root = ET.fromstring(zf.read(diagram_data_part))
        # Lấy theo từng node <dgm:pt> để gom đúng từng ô SmartArt
        for pt in root.findall(".//dgm:pt", NS):
            t_node = pt.find("dgm:t", NS)
            if t_node is None:
                continue
            paras = _extract_paragraphs_from_txbody(t_node)
            joined = " — ".join(p["text"] for p in paras if p["text"]).strip()
            if joined and joined not in out:
                out.append(joined)
    except Exception:
        pass
    return out


# ---------------------- LAYOUT & POWERPOINT ANIMATION (<p:timing>) PARSER ----------------------

_SCHEME_COLOR_FALLBACK = {
    "lt1": "#ffffff",
    "bg1": "#ffffff",
    "lt2": "#f1f5f9",
    "bg2": "#f8fafc",
    "dk1": "#0f172a",
    "tx1": "#0f172a",
    "dk2": "#1e293b",
    "tx2": "#334155",
    "accent1": "#0f766e",
    "accent2": "#0369a1",
    "accent3": "#15803d",
    "accent4": "#b45309",
    "accent5": "#4f46e5",
    "accent6": "#be123c",
}


def _extract_color_hex(parent_el) -> str:
    """Trích mã màu #RRGGBB từ <a:solidFill> bên trong 1 element OOXML."""
    if parent_el is None:
        return ""
    sf = parent_el.find("a:solidFill", NS)
    if sf is None:
        return ""
    srgb = sf.find("a:srgbClr", NS)
    if srgb is not None and srgb.attrib.get("val"):
        val = srgb.attrib["val"].strip()
        if re.fullmatch(r"[0-9a-fA-F]{6}", val):
            return f"#{val.lower()}"
    sch = sf.find("a:schemeClr", NS)
    if sch is not None and sch.attrib.get("val"):
        key = sch.attrib["val"].strip().lower()
        return _SCHEME_COLOR_FALLBACK.get(key, "")
    return ""


def _parse_slide_size(pres_root) -> tuple:
    """Đọc kích thước slide <p:sldSz cx cy> (mặc định widescreen 16:9: 12192000 x 6858000 EMUs)."""
    cx, cy = 12192000, 6858000
    if pres_root is not None:
        sz = pres_root.find("p:sldSz", NS)
        if sz is not None:
            try:
                cx_v = int(sz.attrib.get("cx") or 0)
                cy_v = int(sz.attrib.get("cy") or 0)
                if cx_v > 0 and cy_v > 0:
                    cx, cy = cx_v, cy_v
            except Exception:
                pass
    ratio = round(cx / float(cy), 4)
    return cx, cy, ratio


def _extract_slide_background(
    zf: zipfile.ZipFile,
    slide_root,
    slide_part: str,
    slide_rels: dict,
    assets_dir: str,
    lecture_uid: str,
    saved_media_cache: dict,
) -> dict:
    """Trích màu nền / gradient / ảnh nền của slide (kể cả kế thừa từ slideLayout)."""
    def _parse_bg_node(bg_el, part_path, rels_map):
        if bg_el is None:
            return None
        bg_pr = bg_el.find("p:bgPr", NS)
        if bg_pr is None:
            return None
        solid = _extract_color_hex(bg_pr)
        if solid:
            return {"type": "color", "color": solid}
        grad = bg_pr.find("a:gradFill", NS)
        if grad is not None:
            stops = []
            for gs in grad.findall(".//a:gs", NS):
                srgb = gs.find("a:srgbClr", NS)
                if srgb is not None and srgb.attrib.get("val"):
                    stops.append("#" + srgb.attrib["val"].strip().lower())
                else:
                    sch = gs.find("a:schemeClr", NS)
                    if sch is not None and sch.attrib.get("val"):
                        c = _SCHEME_COLOR_FALLBACK.get(sch.attrib["val"].strip().lower(), "")
                        if c:
                            stops.append(c)
            if len(stops) >= 2:
                return {"type": "gradient", "from": stops[0], "to": stops[-1]}
            if len(stops) == 1:
                return {"type": "color", "color": stops[0]}
        blip_fill = bg_pr.find("a:blipFill", NS)
        if blip_fill is not None:
            blip = blip_fill.find(".//a:blip", NS)
            if blip is not None:
                rid = blip.attrib.get(f"{{{NS['r']}}}embed") or ""
                rel = rels_map.get(rid)
                if rel:
                    mp = _resolve_zip_target(part_path, rel["target"])
                    if mp in zf.namelist():
                        raw_b = zf.read(mp)
                        img_b, img_ext = _detect_media_image_bytes(raw_b, posixpath.splitext(mp)[1])
                        if img_b and img_ext:
                            sha = hashlib.sha1(img_b).hexdigest()[:14]
                            if sha not in saved_media_cache:
                                fname = f"bg_{sha}{img_ext}"
                                with open(os.path.join(assets_dir, fname), "wb") as fb:
                                    fb.write(img_b)
                                saved_media_cache[sha] = f"/uploads/lectures/{lecture_uid}/{fname}"
                            return {"type": "image", "url": saved_media_cache[sha]}
        return None

    csld = slide_root.find("p:cSld", NS)
    if csld is not None:
        res = _parse_bg_node(csld.find("p:bg", NS), slide_part, slide_rels)
        if res:
            return res

    # Kế thừa từ slideLayout nếu slide không tự đặt nền
    for rel in slide_rels.values():
        if "slidelayout" in (rel.get("type") or "").lower():
            ly_part = _resolve_zip_target(slide_part, rel["target"])
            if ly_part in zf.namelist():
                try:
                    ly_root = ET.fromstring(zf.read(ly_part))
                    ly_rels = _parse_rels_xml(
                        zf,
                        posixpath.join(posixpath.dirname(ly_part), "_rels", posixpath.basename(ly_part) + ".rels"),
                    )
                    ly_csld = ly_root.find("p:cSld", NS)
                    if ly_csld is not None:
                        res = _parse_bg_node(ly_csld.find("p:bg", NS), ly_part, ly_rels)
                        if res:
                            return res
                except Exception:
                    pass
    return {"type": "default"}


def _extract_xfrm_emu(el):
    """Lấy (x, y, cx, cy) theo đơn vị EMU từ <p:spPr>/<a:xfrm> hoặc <p:xfrm>."""
    xfrm = None
    sp_pr = el.find("p:spPr", NS)
    if sp_pr is not None:
        xfrm = sp_pr.find("a:xfrm", NS)
    if xfrm is None:
        xfrm = el.find("p:xfrm", NS)
    if xfrm is None:
        grp_pr = el.find("p:grpSpPr", NS)
        if grp_pr is not None:
            xfrm = grp_pr.find("a:xfrm", NS)
    if xfrm is None:
        return None
    off = xfrm.find("a:off", NS)
    ext = xfrm.find("a:ext", NS)
    if off is None or ext is None:
        return None
    try:
        return (
            float(off.attrib.get("x") or 0),
            float(off.attrib.get("y") or 0),
            float(ext.attrib.get("cx") or 0),
            float(ext.attrib.get("cy") or 0),
        )
    except Exception:
        return None


def _map_emu_box_to_pct(emu_box, slide_cx: float, slide_cy: float, grp_ctx=None):
    """Quy đổi tọa độ EMU (kể cả bên trong p:grpSp lồng nhau) sang phần trăm 0..100 trên khung hình 16:9."""
    if emu_box is None:
        return None
    x, y, cx, cy = emu_box
    if grp_ctx is not None:
        gx, gy, gcx, gcy, ch_x, ch_y, ch_cx, ch_cy = grp_ctx
        if ch_cx > 0 and ch_cy > 0:
            x = gx + ((x - ch_x) / ch_cx) * gcx
            y = gy + ((y - ch_y) / ch_cy) * gcy
            cx = (cx / ch_cx) * gcx
            cy = (cy / ch_cy) * gcy
    if cx <= 0 or cy <= 0:
        return None
    x_pct = round(max(0.0, min(96.0, (x / slide_cx) * 100.0)), 2)
    y_pct = round(max(0.0, min(94.0, (y / slide_cy) * 100.0)), 2)
    w_pct = round(max(4.0, min(100.0 - x_pct, (cx / slide_cx) * 100.0)), 2)
    h_pct = round(max(4.0, min(100.0 - y_pct, (cy / slide_cy) * 100.0)), 2)
    return {"x": x_pct, "y": y_pct, "w": w_pct, "h": h_pct}


def _extract_rich_paragraphs(tx_body, slide_cx: float, is_title: bool = False) -> list:
    """Trích từng đoạn văn kèm p_idx gốc trong XML (để khớp <p:pRg>), cỡ chữ cqw, in đậm, màu chữ, căn lề."""
    out = []
    if tx_body is None:
        return out
    slide_width_pt = max(600.0, slide_cx / 12700.0)
    align_map = {"l": "left", "ctr": "center", "r": "right", "just": "justify"}

    for xml_p_idx, p_el in enumerate(tx_body.findall("a:p", NS)):
        ppr = p_el.find("a:pPr", NS)
        lvl = 0
        align = "left"
        if ppr is not None:
            if "lvl" in ppr.attrib:
                try:
                    lvl = max(0, min(4, int(ppr.attrib["lvl"])))
                except Exception:
                    lvl = 0
            if "algn" in ppr.attrib:
                align = align_map.get(ppr.attrib["algn"], "left")

        parts = []
        font_pt = 0.0
        bold = is_title
        italic = False
        color = ""

        for child in p_el:
            tag = child.tag.split("}")[-1]
            if tag in ("r", "fld"):
                rpr = child.find("a:rPr", NS)
                if rpr is not None:
                    if not font_pt and rpr.attrib.get("sz"):
                        try:
                            font_pt = int(rpr.attrib["sz"]) / 100.0
                        except Exception:
                            pass
                    if rpr.attrib.get("b") in ("1", "true"):
                        bold = True
                    if rpr.attrib.get("i") in ("1", "true"):
                        italic = True
                    if not color:
                        color = _extract_color_hex(rpr)
                t_el = child.find("a:t", NS)
                if t_el is not None and t_el.text:
                    parts.append(t_el.text)
            elif tag == "br":
                parts.append("\n")

        cleaned = _clean_slide_text("".join(parts))
        if not cleaned:
            continue
        if font_pt <= 0:
            font_pt = 32.0 if is_title else (20.0 if lvl == 0 else 17.5)
        font_cqw = round(max(1.35, min(4.6, (font_pt / slide_width_pt) * 100.0)), 2)
        out.append(
            {
                "p_idx": xml_p_idx,
                "text": cleaned,
                "level": lvl,
                "align": align,
                "font_cqw": font_cqw,
                "bold": bold,
                "italic": italic,
                "color": color,
                "enter_step": 0,
                "enter_effect": "appear",
            }
        )
    return out


def _map_pptx_preset_effect(preset_cls: str, preset_id: str, preset_sub: str) -> str:
    """Chuyển presetClass/presetID/presetSubtype chuẩn OOXML sang tên hiệu ứng CSS mượt mà."""
    cls = (preset_cls or "").lower()
    pid = str(preset_id or "")
    sub = str(preset_sub or "")
    if cls == "exit":
        return "exit_fade"
    if cls == "emph":
        return "pulse"
    # Entrance presets chuẩn Microsoft PowerPoint
    if pid == "1":
        return "appear"
    if pid == "10":
        return "fade"
    if pid == "2":  # Fly In
        if sub == "8":
            return "fly_left"
        if sub == "2":
            return "fly_right"
        if sub == "1":
            return "fly_down"
        return "fly_up"
    if pid in ("22", "53", "23", "18"):  # Zoom / Float / Bounce
        return "zoom"
    if pid in ("21", "16", "4"):  # Wipe / Split / Blinds
        return "wipe"
    return "fade_up"


def _parse_pptx_timing_animations(slide_root) -> dict:
    """
    Đọc chính xác cây hiệu ứng <p:timing> của PowerPoint theo trình tự trước → sau:
    - Nhận diện clickEffect (bước click mới), afterEffect (chạy nối tiếp sau hiệu ứng trước),
      withEffect (chạy đồng thời cùng bước hiện tại).
    - Nhận diện cả hiệu ứng trên toàn hình/hộp chữ (spid) LẪN hiệu ứng từng gạch đầu dòng (<p:pRg st end>).
    """
    timing = slide_root.find("p:timing", NS)
    if timing is None:
        return {"has_pptx_animations": False, "actions": []}

    # Tìm chuỗi mainSeq chính (trình tự bấm chuột trên slide)
    seq_root = None
    for seq in timing.findall(".//p:seq", NS):
        ctn = seq.find("p:cTn", NS)
        if ctn is not None and (ctn.attrib.get("nodeType") or "") == "mainSeq":
            seq_root = seq
            break
    if seq_root is None:
        seq_root = timing.find(".//p:seq", NS)
    if seq_root is None:
        return {"has_pptx_animations": False, "actions": []}

    actions = []
    seen_keys = set()
    step_counter = 0

    def _extract_targets(node):
        tgts = []
        for sp_tgt in node.findall(".//p:spTgt", NS):
            spid = sp_tgt.attrib.get("spid") or ""
            if not spid:
                continue
            p_start = None
            p_end = None
            prg = sp_tgt.find(".//p:pRg", NS)
            if prg is not None:
                try:
                    p_start = int(prg.attrib.get("st"))
                    p_end = int(prg.attrib.get("end"))
                except Exception:
                    p_start, p_end = None, None
            tgts.append((spid, p_start, p_end))
        return tgts

    def _walk_ctn(el):
        nonlocal step_counter
        for child in el:
            tag = child.tag.split("}")[-1]
            if tag in ("par", "seq", "excl"):
                ctn = child.find("p:cTn", NS)
                if ctn is not None:
                    ntype = ctn.attrib.get("nodeType") or ""
                    pcls = ctn.attrib.get("presetClass") or ""
                    pid = ctn.attrib.get("presetID") or ""
                    psub = ctn.attrib.get("presetSubtype") or ""

                    if ntype in ("clickEffect", "afterEffect"):
                        step_counter += 1
                    elif ntype == "withEffect" and step_counter == 0:
                        step_counter = 1

                    if pcls in ("entr", "emph", "exit"):
                        if step_counter == 0:
                            step_counter = 1
                        eff = _map_pptx_preset_effect(pcls, pid, psub)
                        cur_step = step_counter
                        for spid, pst, pend in _extract_targets(ctn):
                            key = (cur_step, spid, pst, pend, pcls)
                            if key not in seen_keys:
                                seen_keys.add(key)
                                actions.append(
                                    {
                                        "step": cur_step,
                                        "spid": spid,
                                        "p_start": pst,
                                        "p_end": pend,
                                        "cls": pcls,
                                        "effect": eff,
                                    }
                                )
                        continue

                    child_lst = ctn.find("p:childTnLst", NS)
                    if child_lst is not None:
                        # Hỗ trợ cả file xuất từ Google Slides / Keynote không ghi presetClass
                        has_nested_preset = any(
                            (sub_c.attrib.get("presetClass") or "") in ("entr", "emph", "exit")
                            for sub_c in child_lst.findall(".//p:cTn", NS)
                        )
                        if not has_nested_preset and ntype in ("clickEffect", "withEffect", "afterEffect"):
                            tgts = _extract_targets(child_lst)
                            if tgts:
                                cur_step = max(1, step_counter)
                                for spid, pst, pend in tgts:
                                    key = (cur_step, spid, pst, pend, "entr")
                                    if key not in seen_keys:
                                        seen_keys.add(key)
                                        actions.append(
                                            {
                                                "step": cur_step,
                                                "spid": spid,
                                                "p_start": pst,
                                                "p_end": pend,
                                                "cls": "entr",
                                                "effect": "fade_up",
                                            }
                                        )
                                continue
                        _walk_ctn(child_lst)
            elif tag == "childTnLst":
                _walk_ctn(child)

    top_ctn = seq_root.find("p:cTn", NS)
    if top_ctn is not None:
        top_lst = top_ctn.find("p:childTnLst", NS)
        if top_lst is not None:
            _walk_ctn(top_lst)

    return {
        "has_pptx_animations": len(actions) > 0,
        "actions": actions,
    }


def _split_notes_across_steps(notes: str, num_steps: int) -> list:
    """Chia đều câu trong Speaker Notes theo đúng số bước hiệu ứng của slide."""
    if num_steps <= 1:
        return [notes.strip()]
    sents = [s.strip() for s in re.split(r"(?<=[\.\!\?])\s+", notes.strip()) if s.strip()]
    if not sents:
        return [""] * num_steps
    if len(sents) <= num_steps:
        out = sents + [""] * (num_steps - len(sents))
        return out
    out = []
    per = len(sents) / float(num_steps)
    for i in range(num_steps):
        st = int(round(i * per))
        ed = int(round((i + 1) * per)) if i < num_steps - 1 else len(sents)
        out.append(" ".join(sents[st:ed]).strip())
    return out


def _build_slide_animation_timeline(
    slide_idx: int,
    total_slides: int,
    slide_kind: str,
    title: str,
    subtitle: str,
    canvas_elements: list,
    timing_info: dict,
    speaker_notes: str = "",
    lecture_title: str = "",
) -> tuple:
    """
    Gán bước xuất hiện (enter_step) + hiệu ứng cho từng phần tử trên khung 16:9
    và tạo danh sách `timeline_steps` đồng bộ lời giảng theo đúng trình tự trước-sau.
    Trả về: (timeline_steps, step_cues_est, full_narration, has_pptx_animations).
    """
    has_anim = bool(timing_info.get("has_pptx_animations"))
    actions = timing_info.get("actions") or []

    # Map spid -> element list
    by_spid = {}
    for el in canvas_elements:
        sid = str(el.get("spid") or "")
        if sid:
            by_spid.setdefault(sid, []).append(el)

    max_step = 0
    if has_anim and actions:
        for act in actions:
            stp = int(act["step"])
            spid = str(act["spid"])
            p_st = act.get("p_start")
            p_ed = act.get("p_end")
            cls = act.get("cls")
            eff = act.get("effect") or "fade_up"
            targets = by_spid.get(spid) or []
            for el in targets:
                if cls == "entr":
                    if p_st is not None and el.get("kind") == "text":
                        matched_p = False
                        for para in el.get("paragraphs") or []:
                            pi = int(para.get("p_idx", -1))
                            if p_st <= pi <= (p_ed if p_ed is not None else p_st):
                                if para.get("enter_step", 0) == 0:
                                    para["enter_step"] = stp
                                    para["enter_effect"] = eff
                                matched_p = True
                        if matched_p:
                            max_step = max(max_step, stp)
                        elif el.get("enter_step", 0) == 0:
                            el["enter_step"] = stp
                            el["enter_effect"] = eff
                            max_step = max(max_step, stp)
                    else:
                        if el.get("enter_step", 0) == 0:
                            el["enter_step"] = stp
                            el["enter_effect"] = eff
                            max_step = max(max_step, stp)
                elif cls == "emph":
                    el.setdefault("emph_steps", []).append(stp)
                    max_step = max(max_step, stp)
                elif cls == "exit":
                    el["exit_step"] = stp
                    max_step = max(max_step, stp)

        # Nén số bước liên tục 0, 1, 2, ... (loại bước rỗng do shape ẩn/trang trí)
        used_steps = set()
        for el in canvas_elements:
            if el.get("enter_step", 0) > 0:
                used_steps.add(el["enter_step"])
            if el.get("exit_step"):
                used_steps.add(el["exit_step"])
            for es in el.get("emph_steps") or []:
                used_steps.add(es)
            for para in el.get("paragraphs") or []:
                if para.get("enter_step", 0) > 0:
                    used_steps.add(para["enter_step"])
        if used_steps:
            sorted_used = sorted(used_steps)
            remap = {old: i + 1 for i, old in enumerate(sorted_used)}
            for el in canvas_elements:
                if el.get("enter_step", 0) in remap:
                    el["enter_step"] = remap[el["enter_step"]]
                if el.get("exit_step") in remap:
                    el["exit_step"] = remap[el["exit_step"]]
                if el.get("emph_steps"):
                    el["emph_steps"] = [remap[s] for s in el["emph_steps"] if s in remap]
                for para in el.get("paragraphs") or []:
                    if para.get("enter_step", 0) in remap:
                        para["enter_step"] = remap[para["enter_step"]]
            max_step = len(sorted_used)
        else:
            has_anim = False

    # Nếu slide chưa gắn hiệu ứng <p:timing> trong PowerPoint -> tự dựng trình tự xuất hiện điện ảnh trước → sau!
    if not has_anim:
        # Tiêu đề / bìa hiện ngay ở Bước 0; các hộp nội dung, hình ảnh, bảng xuất hiện lần lượt từ trên xuống dưới
        anim_candidates = [el for el in canvas_elements if el.get("role") not in ("title", "subtitle")]
        anim_candidates.sort(key=lambda e: (round((e.get("y") or 0) / 8.0), e.get("x") or 0))

        cur_s = 0
        # Nếu chỉ có 1 khối text chính nhiều đoạn văn -> tách xuất hiện từng đoạn chính cho sinh động!
        if len(anim_candidates) == 1 and anim_candidates[0].get("kind") == "text":
            paras = anim_candidates[0].get("paragraphs") or []
            if len(paras) >= 2:
                for p in paras[:8]:
                    cur_s += 1
                    p["enter_step"] = cur_s
                    p["enter_effect"] = "fade_up"
                for p in paras[8:]:
                    p["enter_step"] = cur_s
                    p["enter_effect"] = "fade_up"
            else:
                cur_s = 1
                anim_candidates[0]["enter_step"] = 1
                anim_candidates[0]["enter_effect"] = "fade_up"
        else:
            for el in anim_candidates:
                cur_s += 1
                el["enter_step"] = cur_s
                if el.get("kind") == "image":
                    el["enter_effect"] = "zoom"
                elif el.get("kind") == "table":
                    el["enter_effect"] = "fade_up"
                else:
                    el["enter_effect"] = "fly_up"
        max_step = cur_s

    # Gom nội dung xuất hiện ở từng bước 0..max_step để tạo kịch bản lời giảng khớp từng hiệu ứng!
    step_texts = {s: [] for s in range(max_step + 1)}
    step_has_img = {s: False for s in range(max_step + 1)}
    step_has_tbl = {s: False for s in range(max_step + 1)}
    step_effects = {s: "fade" for s in range(max_step + 1)}

    for el in canvas_elements:
        el_stp = int(el.get("enter_step") or 0)
        if el.get("kind") == "image":
            step_has_img[el_stp] = True
            step_effects[el_stp] = el.get("enter_effect") or "zoom"
        elif el.get("kind") == "table":
            step_has_tbl[el_stp] = True
            step_effects[el_stp] = el.get("enter_effect") or "fade_up"
            rows = el.get("rows") or []
            if rows and rows[0]:
                hdrs = [h for h in rows[0] if h][:4]
                if hdrs:
                    step_texts[el_stp].append("Bảng tổng hợp gồm các tiêu chí: " + ", ".join(hdrs))
        elif el.get("kind") == "text":
            for para in el.get("paragraphs") or []:
                p_stp = int(para.get("enter_step") or 0) or el_stp
                txt = (para.get("text") or "").strip()
                if txt and txt.lower() != (title or "").strip().lower():
                    step_texts[p_stp].append(txt)
                if p_stp > 0:
                    step_effects[p_stp] = para.get("enter_effect") or el.get("enter_effect") or "fade_up"

    notes_clean = _clean_slide_text(speaker_notes)
    notes_slices = _split_notes_across_steps(notes_clean, max_step + 1) if len(notes_clean) >= 18 else None

    timeline_steps = []
    for s in range(max_step + 1):
        if notes_slices is not None and notes_slices[s]:
            sc = notes_slices[s]
        elif s == 0:
            if slide_kind == "cover":
                heading = title or lecture_title or "bài học Sinh học 12"
                sc = f"Chào mừng các em học sinh đến với bài giảng tương tác: {heading}."
                if subtitle:
                    sc += f" {subtitle}."
            elif slide_kind == "objectives":
                sc = f"Đầu tiên, chúng ta cùng xem {title or 'mục tiêu bài học'}."
            elif slide_kind == "summary":
                sc = f"Bây giờ, chúng ta cùng tổng kết lại: {title or 'kiến thức trọng tâm'}."
            elif slide_kind == "question":
                sc = "Chúng ta cùng dừng lại để trả lời câu hỏi kiểm tra nhanh trên màn hình nhé."
            else:
                sc = f"Tiếp theo, mời các em tìm hiểu về {title}." if title else f"Mời các em theo dõi slide số {slide_idx + 1}."
            if step_texts[0]:
                sc += " " + ". ".join(step_texts[0][:3]) + "."
        else:
            txts = step_texts[s]
            if txts:
                sc = ". ".join(txts[:4]) + "."
                if step_has_img[s]:
                    sc = "Các em quan sát hình minh họa. " + sc
            elif step_has_img[s]:
                sc = "Các em hãy quan sát kỹ hình ảnh và sơ đồ vừa xuất hiện trên màn hình."
            elif step_has_tbl[s]:
                sc = "Các em theo dõi bảng dữ liệu so sánh trên màn hình."
            else:
                sc = ""

        sc = re.sub(r"\.\.+", ".", re.sub(r"\s+", " ", sc)).strip()
        if not sc and s == 0:
            sc = f"Mời các em quan sát nội dung slide số {slide_idx + 1}."
        label = "Mở đầu slide" if s == 0 else f"Hiệu ứng #{s}"
        timeline_steps.append(
            {
                "step": s,
                "label": label,
                "effect": step_effects.get(s, "fade"),
                "script": sc,
                "tts_text": normalize_bio12_for_tts(sc) if sc else "",
            }
        )

    # Tính mốc thời gian ước lượng ban đầu (sẽ được thay bằng thời lượng audio thật khi tổng hợp giọng!)
    step_cues = []
    cursor = 0.0
    for ts_item in timeline_steps:
        words = len((ts_item["script"] or "").split())
        dur = round(max(1.8, (words / 2.3) + 0.8), 2) if words > 0 else 1.5
        step_cues.append(
            {
                "step": ts_item["step"],
                "start_sec": round(cursor, 2),
                "end_sec": round(cursor + dur, 2),
                "text": ts_item["script"],
            }
        )
        cursor += dur

    full_nar = " ".join(x["script"] for x in timeline_steps if x["script"]).strip()
    return timeline_steps, step_cues, full_nar, has_anim


def _detect_media_image_bytes(raw: bytes, orig_ext: str) -> tuple:
    """Kiểm tra & chuẩn hóa ảnh trích từ ppt/media/. Tự trích JPEG/PNG bên trong EMF nếu có."""
    if not raw or len(raw) < 64:
        return b"", ""
    ext = (orig_ext or "").lower()
    # Kiểm tra EMF chứa JPEG/PNG nhúng
    if len(raw) > 128 and raw[:4] == b"\x01\x00\x00\x00" and b" EMF" in raw[:64]:
        j_start = raw.find(b"\xff\xd8\xff")
        j_end = raw.rfind(b"\xff\xd9")
        if j_start >= 0 and j_end > j_start + 500:
            return raw[j_start : j_end + 2], ".jpg"
        p_start = raw.find(b"\x89PNG\r\n\x1a\n")
        p_end = raw.rfind(b"IEND\xaeB`\x82")
        if p_start >= 0 and p_end > p_start + 500:
            return raw[p_start : p_end + 8], ".png"
        return b"", ""

    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return raw, ".png"
    if raw[:3] == b"\xff\xd8\xff":
        return raw, ".jpg"
    if raw[:4] == b"GIF8":
        return raw, ".gif"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return raw, ".webp"
    if ext == ".svg" and b"<svg" in raw[:512].lower():
        return raw, ".svg"
    if ext in ALLOWED_IMAGE_EXTS:
        return raw, ext
    return b"", ""


def _parse_question_from_slide(title: str, bullets: list):
    """Nếu slide là slide câu hỏi trắc nghiệm (có A., B., C., D.), tự tách thành Checkpoint tương tác!"""
    lines = []
    if title:
        lines.append(title)
    for b in bullets:
        lines.append(b["text"])
    full = "\n".join(lines).strip()
    if not full:
        return None

    # Tìm 4 phương án A. B. C. D.
    opt_matches = list(re.finditer(r"(?:^|\n)\s*([A-D])[\.\)\:]\s*(.+)", full))
    if len(opt_matches) < 4:
        return None
    # Lấy nhóm 4 phương án đầu có đủ A, B, C, D
    letters = [m.group(1).upper() for m in opt_matches[:4]]
    if letters != ["A", "B", "C", "D"]:
        return None

    stem = full[: opt_matches[0].start()].strip()
    stem = re.sub(r"^(?:câu\s*\d+[\.\:\-]?\s*)", "", stem, flags=re.IGNORECASE).strip()
    if len(stem) < 10:
        return None

    options = []
    for i in range(4):
        start_val = opt_matches[i].start(2)
        end_val = opt_matches[i + 1].start() if i + 1 < 4 else len(full)
        opt_txt = re.sub(r"\s+", " ", full[start_val:end_val]).strip()
        # Tách nếu cuối D. có ghi "Đáp án: ..."
        if i == 3:
            m_ans_tail = re.search(r"(?:Đáp án|ĐA)\s*[:\-]?\s*([A-D])\b(.*)$", opt_txt, re.IGNORECASE)
            if m_ans_tail:
                opt_txt = opt_txt[: m_ans_tail.start()].strip()
        options.append(opt_txt)

    corr_idx = 0
    m_ans = re.search(r"(?:Đáp án(?:\s+đúng)?|ĐA)\s*[:\-]?\s*([A-D])\b", full, re.IGNORECASE)
    if m_ans:
        corr_idx = ord(m_ans.group(1).upper()) - ord("A")

    return {
        "type": "mcq",
        "source": "pptx_slide",
        "question": stem,
        "options": options,
        "correct_index": corr_idx,
        "explanation": "Câu hỏi tương tác được trích xuất trực tiếp từ giáo án PowerPoint.",
    }


def _classify_slide_kind(slide_idx: int, total_slides: int, title: str, bullets: list, tables: list, images: list, checkpoint) -> str:
    if checkpoint:
        return "question"
    t_low = _normalize_ascii_name(title)
    if slide_idx == 0:
        return "cover"
    if any(k in t_low for k in ("muc tieu", "yeu cau can dat", "khoi dong")):
        return "objectives"
    if any(k in t_low for k in ("tong ket", "ghi nho", "luyen tap", "van dung", "ket luan", "cung co")):
        return "summary"
    if slide_idx == total_slides - 1 and len(bullets) <= 3:
        return "summary"
    if tables:
        return "table"
    if images and len(bullets) <= 3:
        return "diagram"
    return "content"


def generate_slide_narration_script(
    slide_idx: int,
    total_slides: int,
    slide_kind: str,
    title: str,
    subtitle: str,
    bullets: list,
    tables: list,
    images: list,
    speaker_notes: str = "",
    lecture_title: str = "",
) -> str:
    """
    Sinh kịch bản lời giảng tiếng Việt tự nhiên cho từng slide:
    - Ưu tiên Speaker Notes nếu Thầy đã viết sẵn trong PowerPoint.
    - Nếu không có Notes, biên tập tự nhiên từ tiêu đề + các ý chính + bảng + hình ảnh.
    """
    notes_clean = _clean_slide_text(speaker_notes)
    if len(notes_clean) >= 18:
        return notes_clean

    t = (title or "").strip()
    sub = (subtitle or "").strip()
    bullet_texts = [b["text"].strip() for b in (bullets or []) if b.get("text", "").strip()]

    # Giới hạn độ dài bullet để lời giảng mạch lạc, không bị rời rạc
    spoken_points = []
    for bt in bullet_texts[:8]:
        bt_clean = re.sub(r"^[•\-–—\*\+\d]+[\.\)\s]+", "", bt).strip()
        if not bt_clean or bt_clean.lower() == t.lower():
            continue
        if len(bt_clean) > 220:
            bt_clean = bt_clean[:217].rsplit(" ", 1)[0] + "..."
        spoken_points.append(bt_clean)

    parts = []
    if slide_kind == "cover":
        heading = t or lecture_title or "bài học Sinh học 12"
        parts.append(f"Chào mừng các em học sinh đến với bài giảng tương tác: {heading}.")
        if sub:
            parts.append(sub + ".")
        elif spoken_points:
            parts.append("Trong tiết học này, chúng ta sẽ cùng tìm hiểu: " + "; ".join(spoken_points[:3]) + ".")
        else:
            parts.append("Các em hãy chú ý theo dõi từng slide và hoàn thành các câu hỏi tương tác nhé.")
    elif slide_kind == "objectives":
        parts.append(f"Đầu tiên, về {t or 'mục tiêu bài học'}.")
        if spoken_points:
            parts.append("Sau bài học này, các em cần nắm vững: " + ". ".join(spoken_points[:5]) + ".")
    elif slide_kind == "question":
        parts.append(
            f"Bây giờ, chúng ta cùng dừng lại một chút để kiểm tra nhanh kiến thức với câu hỏi trên màn hình. "
            f"Các em hãy suy nghĩ và chọn đáp án đúng trước khi chuyển sang phần tiếp theo nhé."
        )
    elif slide_kind == "summary":
        parts.append(f"Chuyển sang phần {t or 'tổng kết trọng tâm'}.")
        if spoken_points:
            parts.append("Các em cần ghi nhớ những ý cốt lõi sau đây: " + ". ".join(spoken_points[:5]) + ".")
        else:
            parts.append("Các em hãy xem lại các nội dung chính vừa học và làm bài luyện tập để củng cố kiến thức.")
    elif slide_kind == "diagram":
        if t:
            parts.append(f"Tiếp theo, chúng ta cùng tìm hiểu về {t}.")
        parts.append("Các em hãy quan sát kỹ sơ đồ và hình ảnh minh họa trên màn hình.")
        if spoken_points:
            parts.append(". ".join(spoken_points[:5]) + ".")
    elif slide_kind == "table":
        if t:
            parts.append(f"Các em hãy theo dõi bảng tổng hợp về {t}.")
        if spoken_points:
            parts.append(". ".join(spoken_points[:4]) + ".")
        if tables:
            first_tbl = tables[0]
            if len(first_tbl) >= 2:
                headers = [h for h in first_tbl[0] if h][:4]
                if headers:
                    parts.append("Bảng so sánh gồm các tiêu chí: " + ", ".join(headers) + ".")
    else:
        if t:
            parts.append(f"Mục tiếp theo: {t}.")
        if spoken_points:
            parts.append(". ".join(spoken_points[:6]) + ".")
        elif images:
            parts.append("Các em hãy quan sát hình ảnh minh họa trên màn hình để nắm rõ cơ chế sinh học này.")
        else:
            parts.append(f"Đây là nội dung slide số {slide_idx + 1} trên tổng số {total_slides} slide của bài giảng.")

    script = " ".join(p.strip() for p in parts if p and p.strip())
    script = re.sub(r"\.\.+", ".", script)
    script = re.sub(r"\s+", " ", script).strip()
    return script


def _collect_topic_checkpoint_questions(conn, topic_id: str, lesson_id: str = "", limit: int = 5) -> list:
    """Lấy sẵn các câu trắc nghiệm 4 đáp án chất lượng từ Ngân hàng câu hỏi của Chủ đề để chèn Checkpoint."""
    if conn is None or not topic_id:
        return []
    try:
        row = conn.execute("SELECT content_json FROM topics WHERE id = ?", (topic_id,)).fetchone()
        if not row:
            return []
        content = json.loads(row["content_json"] or "{}")
        mcqs = (content.get("review") or {}).get("mcq") or []
    except Exception:
        return []

    filtered = []
    for q in mcqs:
        if not isinstance(q, dict):
            continue
        opts = q.get("options") or []
        cidx = q.get("correct_index")
        if len(opts) < 2 or cidx is None:
            continue
        if lesson_id and q.get("lesson_id") and q.get("lesson_id") != lesson_id:
            continue
        filtered.append(q)

    # Nếu lọc theo lesson_id quá ít câu, lấy rộng ra toàn chủ đề
    if len(filtered) < limit and lesson_id:
        for q in mcqs:
            if not isinstance(q, dict) or q in filtered:
                continue
            opts = q.get("options") or []
            if len(opts) >= 2 and q.get("correct_index") is not None:
                filtered.append(q)

    out = []
    for q in filtered[:limit]:
        out.append(
            {
                "type": "mcq",
                "source": "topic_bank",
                "question_id": q.get("id") or "",
                "question": str(q.get("question") or "").strip(),
                "options": [str(o or "").strip() for o in (q.get("options") or [])[:4]],
                "correct_index": int(q.get("correct_index") or 0),
                "explanation": str(q.get("explanation") or "").strip(),
            }
        )
    return out


def parse_pptx_to_interactive_lecture(
    pptx_source,
    source_filename: str,
    lecture_uid: str,
    title_override: str = "",
    subtitle_override: str = "",
    auto_checkpoints: bool = True,
    bank_questions: list = None,
) -> dict:
    """
    Phân tích file .pptx (đường dẫn tệp trên ổ đĩa HOẶC bytes) thành cấu trúc Bài giảng tương tác.
    Trích xuất ảnh & âm thanh nhúng vào static/uploads/lectures/<lecture_uid>/.
    """
    if isinstance(pptx_source, (bytes, bytearray)):
        zf_input = io.BytesIO(pptx_source)
    else:
        zf_input = str(pptx_source)

    if not zipfile.is_zipfile(zf_input):
        raise ValueError(
            "Tệp không phải định dạng PowerPoint chuẩn (.pptx). "
            "Nếu đây là file .ppt đời cũ (Office 97-2003), vui lòng mở trong PowerPoint và chọn Save As -> .pptx."
        )
    if isinstance(zf_input, io.BytesIO):
        zf_input.seek(0)

    assets_dir = get_lecture_assets_dir(lecture_uid)
    base_name_title = os.path.splitext(os.path.basename(unicodedata.normalize("NFC", source_filename or "Bai_giang")))[0]
    base_name_title = re.sub(r"[_\-]+", " ", base_name_title).strip()

    raw_slides = []
    image_hash_slide_hits = {}  # sha1 -> set(slide_idx)
    saved_media_cache = {}      # sha1 -> web_url

    with zipfile.ZipFile(zf_input, "r") as zf:
        # 1. Xác định thứ tự slide chuẩn & kích thước khung hình (16:9 / 4:3) từ ppt/presentation.xml
        pres_rels = _parse_rels_xml(zf, "ppt/_rels/presentation.xml.rels")
        slide_parts = []
        slide_cx, slide_cy, aspect_ratio = 12192000, 6858000, 1.7778
        if "ppt/presentation.xml" in zf.namelist():
            try:
                pres_root = ET.fromstring(zf.read("ppt/presentation.xml"))
                slide_cx, slide_cy, aspect_ratio = _parse_slide_size(pres_root)
                for sld_id in pres_root.findall(".//p:sldIdLst/p:sldId", NS):
                    rid = sld_id.attrib.get(f"{{{NS['r']}}}id") or ""
                    rel = pres_rels.get(rid)
                    if rel:
                        sp = _resolve_zip_target("ppt/presentation.xml", rel["target"])
                        if sp in zf.namelist():
                            slide_parts.append(sp)
            except Exception:
                slide_parts = []

        if not slide_parts:
            # Fallback: sắp xếp theo số slideN.xml
            cand = [n for n in zf.namelist() if re.match(r"^ppt/slides/slide\d+\.xml$", n)]
            cand.sort(key=lambda x: int(re.search(r"slide(\d+)\.xml$", x).group(1)))
            slide_parts = cand

        if not slide_parts:
            raise ValueError("Không tìm thấy slide nào trong tệp PowerPoint (.pptx).")

        # 2. Đọc từng slide (bố cục khung hình + nội dung + cây hiệu ứng <p:timing>)
        for s_idx, slide_part in enumerate(slide_parts):
            slide_xml_bytes = zf.read(slide_part)
            slide_root = ET.fromstring(slide_xml_bytes)
            rels_part = posixpath.join(
                posixpath.dirname(slide_part), "_rels", posixpath.basename(slide_part) + ".rels"
            )
            slide_rels = _parse_rels_xml(zf, rels_part)
            slide_bg = _extract_slide_background(
                zf, slide_root, slide_part, slide_rels, assets_dir, lecture_uid, saved_media_cache
            )
            timing_info = _parse_pptx_timing_animations(slide_root)

            title = ""
            subtitle = ""
            bullets = []
            tables = []
            slide_img_entries = []  # [(sha1, web_url)]
            canvas_elements = []
            z_counter = 1
            embedded_audio_url = ""

            # Thu thập tất cả shape (đệ quy qua cả p:grpSp — nhóm hình khối + bảo toàn tọa độ)
            def _walk_sp_tree(parent_el, grp_ctx=None):
                nonlocal title, subtitle, z_counter
                if parent_el is None:
                    return
                for child in parent_el:
                    local = child.tag.split("}")[-1]
                    if local == "sp":
                        nv = child.find("p:nvSpPr", NS)
                        ph_type = ""
                        spid = ""
                        if nv is not None:
                            cnv = nv.find("p:cNvPr", NS)
                            if cnv is not None:
                                spid = cnv.attrib.get("id") or ""
                            ph = nv.find(".//p:ph", NS)
                            if ph is not None:
                                ph_type = (ph.attrib.get("type") or "").lower()
                        # Bỏ qua số trang, chân trang, ngày tháng lặp
                        if ph_type in ("sldnum", "ftr", "dt", "hdr"):
                            continue
                        tx_body = child.find("p:txBody", NS)
                        is_title_ph = ph_type in ("title", "ctrtitle")
                        rich_paras = _extract_rich_paragraphs(tx_body, float(slide_cx), is_title=is_title_ph)
                        if not rich_paras:
                            continue

                        # Lọc shape chỉ chứa số trang đứng 1 mình
                        if len(rich_paras) == 1 and re.fullmatch(r"\d{1,3}", rich_paras[0]["text"]):
                            continue

                        box = _map_emu_box_to_pct(_extract_xfrm_emu(child), float(slide_cx), float(slide_cy), grp_ctx)
                        if box is None:
                            if ph_type == "ctrtitle":
                                box = {"x": 8.0, "y": 24.0, "w": 84.0, "h": 24.0}
                            elif ph_type == "title":
                                box = {"x": 5.0, "y": 4.0, "w": 90.0, "h": 14.0}
                            elif ph_type == "subtitle":
                                box = {"x": 10.0, "y": 50.0, "w": 80.0, "h": 18.0}
                            else:
                                box = {"x": 6.0, "y": 21.0, "w": 88.0, "h": 70.0}

                        sp_pr = child.find("p:spPr", NS)
                        bg_color = _extract_color_hex(sp_pr)
                        role = "body"
                        if is_title_ph and not title:
                            title = " ".join(p["text"] for p in rich_paras).strip()
                            role = "title"
                        elif ph_type == "subtitle" and not subtitle:
                            subtitle = " ".join(p["text"] for p in rich_paras).strip()
                            role = "subtitle"
                        else:
                            for p in rich_paras:
                                for sub_ln in p["text"].split("\n"):
                                    sub_ln = sub_ln.strip()
                                    if sub_ln and not re.fullmatch(r"\d{1,3}", sub_ln):
                                        bullets.append({"text": sub_ln, "level": p["level"]})

                        z_counter += 1
                        canvas_elements.append(
                            {
                                "id": f"el-{z_counter}",
                                "spid": spid,
                                "kind": "text",
                                "role": role,
                                "x": box["x"],
                                "y": box["y"],
                                "w": box["w"],
                                "h": box["h"],
                                "z": z_counter,
                                "bg_color": bg_color,
                                "paragraphs": rich_paras,
                                "enter_step": 0,
                                "enter_effect": "appear",
                                "emph_steps": [],
                                "exit_step": None,
                            }
                        )

                    elif local == "grpSp":
                        # Chuyển hệ tọa độ nhóm cha -> con
                        grp_emu = _extract_xfrm_emu(child)
                        next_ctx = grp_ctx
                        grp_pr = child.find("p:grpSpPr", NS)
                        if grp_emu is not None and grp_pr is not None:
                            gxf = grp_pr.find("a:xfrm", NS)
                            if gxf is not None:
                                choff = gxf.find("a:chOff", NS)
                                chext = gxf.find("a:chExt", NS)
                                if choff is not None and chext is not None:
                                    try:
                                        gx, gy, gcx, gcy = grp_emu
                                        if grp_ctx is not None:
                                            pgx, pgy, pgcx, pgcy, pchx, pchy, pchcx, pchcy = grp_ctx
                                            if pchcx > 0 and pchcy > 0:
                                                gx = pgx + ((gx - pchx) / pchcx) * pgcx
                                                gy = pgy + ((gy - pchy) / pchcy) * pgcy
                                                gcx = (gcx / pchcx) * pgcx
                                                gcy = (gcy / pchcy) * pgcy
                                        next_ctx = (
                                            gx,
                                            gy,
                                            gcx,
                                            gcy,
                                            float(choff.attrib.get("x") or 0),
                                            float(choff.attrib.get("y") or 0),
                                            float(chext.attrib.get("cx") or 1),
                                            float(chext.attrib.get("cy") or 1),
                                        )
                                    except Exception:
                                        next_ctx = grp_ctx
                        _walk_sp_tree(child, next_ctx)

                    elif local == "graphicFrame":
                        nv_gf = child.find("p:nvGraphicFramePr", NS)
                        spid = ""
                        if nv_gf is not None:
                            cnv = nv_gf.find("p:cNvPr", NS)
                            if cnv is not None:
                                spid = cnv.attrib.get("id") or ""
                        box = _map_emu_box_to_pct(_extract_xfrm_emu(child), float(slide_cx), float(slide_cy), grp_ctx)
                        if box is None:
                            box = {"x": 6.0, "y": 22.0, "w": 88.0, "h": 64.0}
                        # Bảng (<a:tbl>)
                        for tbl in child.findall(".//a:tbl", NS):
                            parsed_tbl = _extract_table_from_tbl(tbl)
                            if parsed_tbl:
                                tables.append(parsed_tbl)
                                z_counter += 1
                                canvas_elements.append(
                                    {
                                        "id": f"el-{z_counter}",
                                        "spid": spid,
                                        "kind": "table",
                                        "role": "table",
                                        "x": box["x"],
                                        "y": box["y"],
                                        "w": box["w"],
                                        "h": box["h"],
                                        "z": z_counter,
                                        "rows": parsed_tbl,
                                        "enter_step": 0,
                                        "enter_effect": "fade_up",
                                        "emph_steps": [],
                                        "exit_step": None,
                                    }
                                )
                        # SmartArt (<dgm:relIds r:dm="..."/>)
                        for rel_ids in child.findall(".//dgm:relIds", NS):
                            dm_rid = rel_ids.attrib.get(f"{{{NS['r']}}}dm") or ""
                            rel = slide_rels.get(dm_rid)
                            if rel:
                                dm_part = _resolve_zip_target(slide_part, rel["target"])
                                stxts = _extract_smartart_texts(zf, dm_part)
                                if stxts:
                                    for stxt in stxts:
                                        bullets.append({"text": stxt, "level": 0})
                                    z_counter += 1
                                    canvas_elements.append(
                                        {
                                            "id": f"el-{z_counter}",
                                            "spid": spid,
                                            "kind": "text",
                                            "role": "smartart",
                                            "x": box["x"],
                                            "y": box["y"],
                                            "w": box["w"],
                                            "h": box["h"],
                                            "z": z_counter,
                                            "bg_color": "#f0fdfa",
                                            "paragraphs": [
                                                {
                                                    "p_idx": pi,
                                                    "text": t_item,
                                                    "level": 0,
                                                    "align": "left",
                                                    "font_cqw": 1.75,
                                                    "bold": pi == 0,
                                                    "italic": False,
                                                    "color": "#0f4c46",
                                                    "enter_step": 0,
                                                    "enter_effect": "fade_up",
                                                }
                                                for pi, t_item in enumerate(stxts[:10])
                                            ],
                                            "enter_step": 0,
                                            "enter_effect": "fade_up",
                                            "emph_steps": [],
                                            "exit_step": None,
                                        }
                                    )

                    elif local == "pic":
                        nv_pic = child.find("p:nvPicPr", NS)
                        spid = ""
                        if nv_pic is not None:
                            cnv = nv_pic.find("p:cNvPr", NS)
                            if cnv is not None:
                                spid = cnv.attrib.get("id") or ""
                        blip = child.find(".//a:blip", NS)
                        if blip is not None:
                            rid = blip.attrib.get(f"{{{NS['r']}}}embed") or ""
                            rel = slide_rels.get(rid)
                            if rel:
                                media_part = _resolve_zip_target(slide_part, rel["target"])
                                if media_part in zf.namelist():
                                    raw_img = zf.read(media_part)
                                    # Bỏ qua icon siêu nhỏ (< 1.8 KB) thường là dấu chấm tròn/viền trang trí
                                    if len(raw_img) >= 1800:
                                        img_bytes, img_ext = _detect_media_image_bytes(
                                            raw_img, posixpath.splitext(media_part)[1]
                                        )
                                        if img_bytes and img_ext:
                                            sha = hashlib.sha1(img_bytes).hexdigest()[:14]
                                            if sha not in saved_media_cache:
                                                fname = f"img_{sha}{img_ext}"
                                                with open(os.path.join(assets_dir, fname), "wb") as f_out:
                                                    f_out.write(img_bytes)
                                                saved_media_cache[sha] = f"/uploads/lectures/{lecture_uid}/{fname}"
                                            image_hash_slide_hits.setdefault(sha, set()).add(s_idx)
                                            web_u = saved_media_cache[sha]
                                            if all(x[0] != sha for x in slide_img_entries):
                                                slide_img_entries.append((sha, web_u))
                                            box = _map_emu_box_to_pct(
                                                _extract_xfrm_emu(child), float(slide_cx), float(slide_cy), grp_ctx
                                            )
                                            if box is None:
                                                box = {"x": 52.0, "y": 20.0, "w": 42.0, "h": 64.0}
                                            z_counter += 1
                                            canvas_elements.append(
                                                {
                                                    "id": f"el-{z_counter}",
                                                    "spid": spid,
                                                    "kind": "image",
                                                    "role": "image",
                                                    "sha": sha,
                                                    "url": web_u,
                                                    "x": box["x"],
                                                    "y": box["y"],
                                                    "w": box["w"],
                                                    "h": box["h"],
                                                    "z": z_counter,
                                                    "enter_step": 0,
                                                    "enter_effect": "zoom",
                                                    "emph_steps": [],
                                                    "exit_step": None,
                                                }
                                            )

            sp_tree = slide_root.find(".//p:cSld/p:spTree", NS)
            _walk_sp_tree(sp_tree)

            # Nếu không có placeholder title rõ ràng, chọn dòng đầu ngắn gọn nhất làm tiêu đề
            if not title and bullets:
                first_txt = bullets[0]["text"]
                if len(first_txt) <= 130:
                    title = first_txt
                    bullets = bullets[1:]
                    for el in canvas_elements:
                        if el.get("kind") == "text" and el.get("role") == "body":
                            el["role"] = "title"
                            break

            # Khử trùng lặp bullet giống hệt tiêu đề hoặc lặp nhau
            dedup_bullets = []
            seen_b = set()
            for b in bullets:
                bt = b["text"].strip()
                if not bt or bt == title:
                    continue
                key = bt.lower()
                if key in seen_b:
                    continue
                seen_b.add(key)
                dedup_bullets.append({"text": bt, "level": int(b.get("level") or 0)})

            # Đọc Speaker Notes nếu có
            speaker_notes = ""
            for rel in slide_rels.values():
                if "notesslide" in (rel.get("type") or "").lower():
                    note_part = _resolve_zip_target(slide_part, rel["target"])
                    if note_part in zf.namelist():
                        try:
                            nroot = ET.fromstring(zf.read(note_part))
                            note_paras = []
                            for sp in nroot.findall(".//p:sp", NS):
                                ph = sp.find(".//p:ph", NS)
                                ph_t = (ph.attrib.get("type") or "").lower() if ph is not None else ""
                                if ph_t in ("sldimg", "sldnum", "hdr", "ftr", "dt"):
                                    continue
                                for p in _extract_paragraphs_from_txbody(sp.find("p:txBody", NS)):
                                    if not re.fullmatch(r"\d{1,3}", p["text"]):
                                        note_paras.append(p["text"])
                            speaker_notes = "\n".join(note_paras).strip()
                        except Exception:
                            pass
                # Trích âm thanh đã thu sẵn trong PowerPoint nếu có
                elif not embedded_audio_url and (
                    "audio" in (rel.get("type") or "").lower()
                    or "media" in (rel.get("type") or "").lower()
                ):
                    media_part = _resolve_zip_target(slide_part, rel["target"])
                    m_ext = posixpath.splitext(media_part)[1].lower()
                    if m_ext in ALLOWED_AUDIO_EXTS and media_part in zf.namelist():
                        aud_bytes = zf.read(media_part)
                        if len(aud_bytes) >= 1024:
                            aud_name = f"audio_slide_{s_idx + 1}{m_ext}"
                            with open(os.path.join(assets_dir, aud_name), "wb") as fa:
                                fa.write(aud_bytes)
                            embedded_audio_url = f"/uploads/lectures/{lecture_uid}/{aud_name}"

            raw_slides.append(
                {
                    "index": s_idx,
                    "title": title,
                    "subtitle": subtitle,
                    "bullets": dedup_bullets,
                    "tables": tables,
                    "img_entries": slide_img_entries,
                    "canvas_elements": canvas_elements,
                    "slide_bg": slide_bg,
                    "aspect_ratio": aspect_ratio,
                    "timing_info": timing_info,
                    "speaker_notes": speaker_notes,
                    "embedded_audio_url": embedded_audio_url,
                }
            )

    # 3. Lọc ảnh nền/logo mẫu lặp lại trên >45% số slide (khi bài giảng >= 5 slide)
    total_slides = len(raw_slides)
    bg_hashes = set()
    if total_slides >= 5:
        for sha, hit_set in image_hash_slide_hits.items():
            if len(hit_set) >= max(4, int(total_slides * 0.45)):
                bg_hashes.add(sha)

    # Xác định tiêu đề tổng của bài giảng
    first_title = raw_slides[0]["title"] if raw_slides else ""
    lecture_title = (title_override or "").strip() or first_title or base_name_title or "Bài giảng tương tác Sinh học 12"
    lecture_subtitle = (subtitle_override or "").strip() or (raw_slides[0]["subtitle"] if raw_slides else "") or f"Chuyển đổi từ {os.path.basename(source_filename)}"

    # 4. Lắp ráp từng slide hoàn chỉnh + sinh trình tự hiệu ứng <p:timing> + kịch bản từng bước
    slides_out = []
    audio_ready_count = 0
    existing_cp_count = 0
    animated_slides_count = 0

    for s_idx, rs in enumerate(raw_slides):
        images = [url for sha, url in rs["img_entries"] if sha not in bg_hashes][:6]
        # Nếu ảnh lặp phủ kín slide (>80% diện tích) thì chuyển nó làm nền slide thay vì phần tử động!
        filtered_canvas = []
        slide_bg = dict(rs["slide_bg"] or {"type": "default"})
        for el in rs["canvas_elements"]:
            if el.get("kind") == "image" and el.get("sha") in bg_hashes:
                if (el.get("w", 0) * el.get("h", 0)) >= 5500 and slide_bg.get("type") == "default":
                    slide_bg = {"type": "image", "url": el["url"]}
                continue
            el_clean = {k: v for k, v in el.items() if k != "sha"}
            filtered_canvas.append(el_clean)

        checkpoint = _parse_question_from_slide(rs["title"], rs["bullets"])
        if checkpoint:
            existing_cp_count += 1
        kind = _classify_slide_kind(
            s_idx, total_slides, rs["title"], rs["bullets"], rs["tables"], images, checkpoint
        )

        # Xây dựng timeline hiệu ứng chuẩn PowerPoint + lời giảng theo đúng trình tự trước-sau
        timeline_steps, step_cues, step_narration, has_pptx_anim = _build_slide_animation_timeline(
            slide_idx=s_idx,
            total_slides=total_slides,
            slide_kind=kind,
            title=rs["title"],
            subtitle=rs["subtitle"],
            canvas_elements=filtered_canvas,
            timing_info=rs["timing_info"],
            speaker_notes=rs["speaker_notes"],
            lecture_title=lecture_title,
        )
        if has_pptx_anim:
            animated_slides_count += 1

        fallback_nar = generate_slide_narration_script(
            slide_idx=s_idx,
            total_slides=total_slides,
            slide_kind=kind,
            title=rs["title"],
            subtitle=rs["subtitle"],
            bullets=rs["bullets"],
            tables=rs["tables"],
            images=images,
            speaker_notes=rs["speaker_notes"],
            lecture_title=lecture_title,
        )
        narration = step_narration if len(step_narration) >= 15 else fallback_nar
        tts_text = normalize_bio12_for_tts(narration)
        est_from_cues = step_cues[-1]["end_sec"] if step_cues else 0
        est_sec = max(5, min(120, int(round(max(est_from_cues, len(narration.split()) / 2.3 + 2)))))

        aud_url = rs["embedded_audio_url"]
        aud_src = "pptx_embedded" if aud_url else ""
        if aud_url:
            audio_ready_count += 1

        slides_out.append(
            {
                "id": f"slide-{s_idx + 1}",
                "index": s_idx,
                "slide_number": s_idx + 1,
                "kind": kind,
                "title": rs["title"] or f"Slide {s_idx + 1}",
                "subtitle": rs["subtitle"],
                "bullets": rs["bullets"],
                "tables": rs["tables"],
                "images": images,
                "aspect_ratio": rs["aspect_ratio"],
                "slide_bg": slide_bg,
                "canvas_elements": filtered_canvas,
                "has_pptx_animations": has_pptx_anim,
                "timeline_steps": timeline_steps,
                "step_cues": step_cues,
                "speaker_notes": rs["speaker_notes"],
                "narration_script": narration,
                "tts_text": tts_text,
                "estimated_seconds": est_sec,
                "audio_duration_sec": 0.0,
                "audio_url": aud_url,
                "audio_source": aud_src,  # "" | "pptx_embedded" | "voicestudio" | "edge_tts" | "voice_3b_*" | "recorded"
                "checkpoint": checkpoint,
                "hidden": False,
            }
        )

    # 5. Tự động gắn câu hỏi Checkpoint từ ngân hàng câu hỏi của Chủ đề (cách mỗi ~4 slide nội dung)
    if auto_checkpoints and bank_questions and existing_cp_count < 3:
        content_indices = [
            i for i, sl in enumerate(slides_out)
            if i > 0 and sl["kind"] in ("content", "diagram", "table") and not sl.get("checkpoint")
        ]
        # Chọn các điểm dừng đều đặn (cách 3–4 slide)
        step = max(3, len(content_indices) // min(4, len(bank_questions) + 1) or 3)
        q_ptr = 0
        for pos in range(step - 1, len(content_indices), step):
            if q_ptr >= len(bank_questions) or (existing_cp_count + q_ptr) >= 4:
                break
            target_slide_idx = content_indices[pos]
            slides_out[target_slide_idx]["checkpoint"] = bank_questions[q_ptr]
            q_ptr += 1

    checkpoint_count = sum(1 for sl in slides_out if sl.get("checkpoint"))

    return {
        "lecture_uid": lecture_uid,
        "title": lecture_title,
        "subtitle": lecture_subtitle,
        "source_filename": unicodedata.normalize("NFC", source_filename or ""),
        "slides": slides_out,
        "slide_count": len(slides_out),
        "checkpoint_count": checkpoint_count,
        "audio_ready_count": audio_ready_count,
        "stats": {
            "slides_count": len(slides_out),
            "images_count": sum(len(s["images"]) for s in slides_out),
            "tables_count": sum(len(s["tables"]) for s in slides_out),
            "notes_count": sum(1 for s in slides_out if s["speaker_notes"]),
            "embedded_audio_count": audio_ready_count,
            "checkpoint_count": checkpoint_count,
            "animated_slides_count": animated_slides_count,
            "total_animation_steps": sum(len(s.get("timeline_steps") or []) for s in slides_out),
            "filtered_bg_images": len(bg_hashes),
        },
    }


# ---------------------- DATABASE CRUD & BUSINESS LOGIC ----------------------

def _summarize_lecture_row(row, prog_map=None) -> dict:
    uid = row["lecture_uid"]
    prog = (prog_map or {}).get(uid)
    return {
        "id": row["id"],
        "lecture_uid": uid,
        "topic_id": row["topic_id"],
        "lesson_id": row["lesson_id"] or "",
        "title": row["title"],
        "subtitle": row["subtitle"] or "",
        "source_filename": row["source_filename"] or "",
        "source_type": row["source_type"] or "upload",
        "slide_count": int(row["slide_count"] or 0),
        "checkpoint_count": int(row["checkpoint_count"] or 0),
        "audio_ready_count": int(row["audio_ready_count"] or 0),
        "voice_profile_uid": row["voice_profile_uid"] or "",
        "status": row["status"] or "published",
        "created_by_name": row["created_by_name"] or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "my_progress": prog,
    }


def list_lectures(conn, topic_id: str = "", user=None, include_drafts: bool = False) -> list:
    clauses = []
    params = []
    if topic_id:
        clauses.append("topic_id = ?")
        params.append(topic_id)
    if not include_drafts:
        clauses.append("status = 'published'")
    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""

    rows = conn.execute(
        f"""
        SELECT id, lecture_uid, topic_id, lesson_id, title, subtitle, source_filename,
               source_type, slide_count, checkpoint_count, audio_ready_count,
               voice_profile_uid, status, created_by_name, created_at, updated_at
        FROM interactive_lectures
        {where_sql}
        ORDER BY updated_at DESC, id DESC
        """,
        tuple(params),
    ).fetchall()

    prog_map = {}
    if user and rows:
        prows = conn.execute(
            """
            SELECT lecture_uid, last_slide_index, completion_pct, total_watch_seconds,
                   completed_slides_json, checkpoint_results_json, updated_at
            FROM student_lecture_progress
            WHERE user_id = ?
            """,
            (int(user["id"]),),
        ).fetchall()
        for pr in prows:
            try:
                comp = json.loads(pr["completed_slides_json"] or "[]")
            except Exception:
                comp = []
            try:
                cp_res = json.loads(pr["checkpoint_results_json"] or "{}")
            except Exception:
                cp_res = {}
            prog_map[pr["lecture_uid"]] = {
                "last_slide_index": int(pr["last_slide_index"] or 0),
                "completion_pct": round(float(pr["completion_pct"] or 0.0), 1),
                "total_watch_seconds": int(pr["total_watch_seconds"] or 0),
                "completed_slides": comp,
                "checkpoint_results": cp_res,
                "updated_at": pr["updated_at"],
            }

    return [_summarize_lecture_row(r, prog_map) for r in rows]


def get_lecture_detail(conn, lecture_uid: str, user=None):
    row = conn.execute(
        "SELECT * FROM interactive_lectures WHERE lecture_uid = ?",
        (lecture_uid,),
    ).fetchone()
    if not row:
        return None
    if row["status"] != "published" and (not user or user.get("role") not in ("admin", "teacher")):
        return None

    try:
        slides = json.loads(row["slides_json"] or "[]")
    except Exception:
        slides = []

    my_prog = None
    if user:
        pr = conn.execute(
            """
            SELECT last_slide_index, completion_pct, total_watch_seconds,
                   completed_slides_json, checkpoint_results_json, updated_at
            FROM student_lecture_progress
            WHERE user_id = ? AND lecture_uid = ?
            """,
            (int(user["id"]), lecture_uid),
        ).fetchone()
        if pr:
            try:
                comp = json.loads(pr["completed_slides_json"] or "[]")
            except Exception:
                comp = []
            try:
                cp_res = json.loads(pr["checkpoint_results_json"] or "{}")
            except Exception:
                cp_res = {}
            my_prog = {
                "last_slide_index": int(pr["last_slide_index"] or 0),
                "completion_pct": round(float(pr["completion_pct"] or 0.0), 1),
                "total_watch_seconds": int(pr["total_watch_seconds"] or 0),
                "completed_slides": comp,
                "checkpoint_results": cp_res,
                "updated_at": pr["updated_at"],
            }

    summary = _summarize_lecture_row(row, {lecture_uid: my_prog} if my_prog else None)
    summary["slides"] = slides
    return summary


def create_lecture_from_pptx(
    conn,
    pptx_source,
    source_filename: str,
    topic_id: str,
    lesson_id: str = "",
    title_override: str = "",
    subtitle_override: str = "",
    source_type: str = "upload",
    auto_checkpoints: bool = True,
    actor: dict = None,
) -> dict:
    """Phân tích .pptx và lưu bài giảng tương tác mới vào CSDL."""
    if not topic_id:
        raise ValueError("Vui lòng chọn Chủ đề gắn với bài giảng.")

    lecture_uid = f"lec-{secrets.token_hex(6)}"
    bank_qs = _collect_topic_checkpoint_questions(conn, topic_id, lesson_id, limit=5) if auto_checkpoints else []

    parsed = parse_pptx_to_interactive_lecture(
        pptx_source=pptx_source,
        source_filename=source_filename,
        lecture_uid=lecture_uid,
        title_override=title_override,
        subtitle_override=subtitle_override,
        auto_checkpoints=auto_checkpoints,
        bank_questions=bank_qs,
    )

    # Gắn voice profile mặc định nếu đã có
    def_vp = conn.execute(
        "SELECT profile_uid FROM teacher_voice_profiles ORDER BY is_default DESC, id ASC LIMIT 1"
    ).fetchone()
    vp_uid = def_vp["profile_uid"] if def_vp else ""

    ts = now_iso()
    created_by = int(actor["id"]) if actor and actor.get("id") else None
    created_by_name = str(actor.get("full_name") or "Giáo viên") if actor else "Hệ thống"

    conn.execute(
        """
        INSERT INTO interactive_lectures
        (lecture_uid, topic_id, lesson_id, title, subtitle, source_filename, source_type,
         slides_json, slide_count, checkpoint_count, audio_ready_count, voice_profile_uid,
         status, created_by, created_by_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)
        """,
        (
            lecture_uid,
            topic_id,
            lesson_id or "",
            parsed["title"],
            parsed["subtitle"],
            parsed["source_filename"],
            source_type,
            json.dumps(parsed["slides"], ensure_ascii=False),
            parsed["slide_count"],
            parsed["checkpoint_count"],
            parsed["audio_ready_count"],
            vp_uid,
            created_by,
            created_by_name,
            ts,
            ts,
        ),
    )
    conn.commit()
    detail = get_lecture_detail(conn, lecture_uid, user=actor)
    return {"lecture": detail, "stats": parsed["stats"]}


def update_lecture(conn, lecture_uid: str, payload: dict, actor: dict = None) -> tuple:
    row = conn.execute("SELECT * FROM interactive_lectures WHERE lecture_uid = ?", (lecture_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy bài giảng tương tác."}

    title = str(payload.get("title") if "title" in payload else row["title"]).strip() or row["title"]
    subtitle = str(payload.get("subtitle") if "subtitle" in payload else row["subtitle"]).strip()
    topic_id = str(payload.get("topic_id") if "topic_id" in payload else row["topic_id"]).strip() or row["topic_id"]
    lesson_id = str(payload.get("lesson_id") if "lesson_id" in payload else row["lesson_id"]).strip()
    status = str(payload.get("status") if "status" in payload else row["status"]).strip()
    if status not in ("published", "draft"):
        status = row["status"]
    vp_uid = str(payload.get("voice_profile_uid") if "voice_profile_uid" in payload else row["voice_profile_uid"]).strip()

    try:
        slides = json.loads(row["slides_json"] or "[]")
    except Exception:
        slides = []

    if isinstance(payload.get("slides"), list):
        old_by_id = {str(sl.get("id") or i): sl for i, sl in enumerate(slides)}
        new_slides = []
        for idx, s in enumerate(payload["slides"]):
            if not isinstance(s, dict):
                continue
            sid = str(s.get("id") or f"slide-{idx + 1}")
            prev_s = old_by_id.get(sid) or {}

            raw_steps = s.get("timeline_steps") if isinstance(s.get("timeline_steps"), list) else prev_s.get("timeline_steps")
            clean_steps = []
            if isinstance(raw_steps, list) and raw_steps:
                for st_i, st_obj in enumerate(raw_steps):
                    if not isinstance(st_obj, dict):
                        continue
                    sc_txt = str(st_obj.get("script") or "").strip()
                    clean_steps.append(
                        {
                            "step": int(st_obj.get("step", st_i)),
                            "label": str(st_obj.get("label") or ("Mở đầu slide" if st_i == 0 else f"Hiệu ứng #{st_i}")),
                            "effect": str(st_obj.get("effect") or "fade_up"),
                            "script": sc_txt,
                            "tts_text": normalize_bio12_for_tts(sc_txt) if (payload.get("recompute_tts") or not st_obj.get("tts_text")) else str(st_obj.get("tts_text")),
                        }
                    )

            nar = str(s.get("narration_script") or "").strip()
            if not nar and clean_steps:
                nar = " ".join(x["script"] for x in clean_steps if x.get("script")).strip()
            tts = str(s.get("tts_text") or "").strip() or normalize_bio12_for_tts(nar)
            if payload.get("recompute_tts"):
                tts = normalize_bio12_for_tts(nar)
            est_sec = max(4, min(120, int(round(len(nar.split()) / 2.3)) + 2)) if nar else int(s.get("estimated_seconds") or 8)
            new_slides.append(
                {
                    "id": sid,
                    "index": idx,
                    "slide_number": idx + 1,
                    "kind": str(s.get("kind") or "content"),
                    "title": str(s.get("title") or f"Slide {idx + 1}").strip(),
                    "subtitle": str(s.get("subtitle") or "").strip(),
                    "bullets": s.get("bullets") if isinstance(s.get("bullets"), list) else [],
                    "tables": s.get("tables") if isinstance(s.get("tables"), list) else [],
                    "images": s.get("images") if isinstance(s.get("images"), list) else [],
                    "aspect_ratio": float(s.get("aspect_ratio") or prev_s.get("aspect_ratio") or 1.7778),
                    "slide_bg": s.get("slide_bg") if isinstance(s.get("slide_bg"), dict) else (prev_s.get("slide_bg") or {"type": "default"}),
                    "canvas_elements": s.get("canvas_elements") if isinstance(s.get("canvas_elements"), list) else (prev_s.get("canvas_elements") or []),
                    "has_pptx_animations": bool(s.get("has_pptx_animations") if "has_pptx_animations" in s else prev_s.get("has_pptx_animations")),
                    "timeline_steps": clean_steps,
                    "step_cues": s.get("step_cues") if isinstance(s.get("step_cues"), list) else (prev_s.get("step_cues") or []),
                    "speaker_notes": str(s.get("speaker_notes") or "").strip(),
                    "narration_script": nar,
                    "tts_text": tts,
                    "estimated_seconds": est_sec,
                    "audio_duration_sec": float(s.get("audio_duration_sec") or prev_s.get("audio_duration_sec") or 0.0),
                    "audio_url": str(s.get("audio_url") or "").strip(),
                    "audio_source": str(s.get("audio_source") or "").strip(),
                    "checkpoint": s.get("checkpoint") if isinstance(s.get("checkpoint"), dict) else None,
                    "hidden": bool(s.get("hidden")),
                }
            )
        slides = new_slides

    slide_count = len(slides)
    checkpoint_count = sum(1 for sl in slides if sl.get("checkpoint"))
    audio_ready_count = sum(1 for sl in slides if sl.get("audio_url"))
    ts = now_iso()

    conn.execute(
        """
        UPDATE interactive_lectures
        SET topic_id = ?, lesson_id = ?, title = ?, subtitle = ?, slides_json = ?,
            slide_count = ?, checkpoint_count = ?, audio_ready_count = ?,
            voice_profile_uid = ?, status = ?, updated_at = ?
        WHERE lecture_uid = ?
        """,
        (
            topic_id,
            lesson_id,
            title,
            subtitle,
            json.dumps(slides, ensure_ascii=False),
            slide_count,
            checkpoint_count,
            audio_ready_count,
            vp_uid,
            status,
            ts,
            lecture_uid,
        ),
    )
    conn.commit()
    return 200, {
        "ok": True,
        "lecture": get_lecture_detail(conn, lecture_uid, user=actor),
        "message": "Đã lưu chỉnh sửa bài giảng tương tác!",
    }


def save_slide_audio_bytes(
    conn,
    lecture_uid: str,
    slide_index: int,
    audio_bytes: bytes,
    filename: str = "recording.webm",
    audio_source: str = "recorded",
) -> tuple:
    """Lưu file âm thanh (thu mic trực tiếp hoặc tải lên / lồng tiếng 3B) cho 1 slide cụ thể."""
    if not audio_bytes or len(audio_bytes) < 256:
        return 400, {"error": "Tệp âm thanh trống hoặc quá ngắn."}
    row = conn.execute("SELECT * FROM interactive_lectures WHERE lecture_uid = ?", (lecture_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy bài giảng tương tác."}

    slides = json.loads(row["slides_json"] or "[]")
    if slide_index < 0 or slide_index >= len(slides):
        return 400, {"error": "Chỉ số slide không hợp lệ."}

    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        # Nhận diện theo magic bytes
        if audio_bytes[:4] == b"RIFF":
            ext = ".wav"
        elif audio_bytes[:3] == b"ID3" or audio_bytes[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
            ext = ".mp3"
        elif b"ftyp" in audio_bytes[:16]:
            ext = ".m4a"
        elif audio_bytes[:4] == b"OggS":
            ext = ".ogg"
        else:
            ext = ".webm"

    assets_dir = get_lecture_assets_dir(lecture_uid)
    stamp = secrets.token_hex(4)
    out_name = f"slide_{slide_index + 1}_{audio_source}_{stamp}{ext}"
    out_path = os.path.join(assets_dir, out_name)
    with open(out_path, "wb") as f:
        f.write(audio_bytes)

    web_url = f"/uploads/lectures/{lecture_uid}/{out_name}"
    slides[slide_index]["audio_url"] = web_url
    slides[slide_index]["audio_source"] = audio_source
    audio_ready_count = sum(1 for sl in slides if sl.get("audio_url"))
    ts = now_iso()

    conn.execute(
        """
        UPDATE interactive_lectures
        SET slides_json = ?, audio_ready_count = ?, updated_at = ?
        WHERE lecture_uid = ?
        """,
        (json.dumps(slides, ensure_ascii=False), audio_ready_count, ts, lecture_uid),
    )
    conn.commit()
    return 200, {
        "ok": True,
        "slide_index": slide_index,
        "audio_url": web_url,
        "audio_source": audio_source,
        "audio_ready_count": audio_ready_count,
        "message": f"Đã lưu âm thanh cho Slide {slide_index + 1}!",
    }


def delete_lecture(conn, lecture_uid: str) -> tuple:
    row = conn.execute("SELECT id, title FROM interactive_lectures WHERE lecture_uid = ?", (lecture_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy bài giảng tương tác."}
    conn.execute("DELETE FROM student_lecture_progress WHERE lecture_uid = ?", (lecture_uid,))
    conn.execute("DELETE FROM interactive_lectures WHERE lecture_uid = ?", (lecture_uid,))
    conn.commit()

    # Dọn dẹp thư mục tài nguyên ảnh/âm thanh của bài giảng
    for root_d in filter(None, [EXTRA_UPLOADS_DIR, os.path.join(STATIC_DIR, "uploads")]):
        target = os.path.join(root_d, "lectures", lecture_uid)
        if os.path.isdir(target):
            try:
                shutil.rmtree(target)
            except Exception:
                pass

    return 200, {"ok": True, "deleted_uid": lecture_uid, "message": f"Đã xoá bài giảng '{row['title']}'."}


def save_student_lecture_progress(conn, user_id: int, lecture_uid: str, payload: dict) -> tuple:
    row = conn.execute(
        "SELECT topic_id, lesson_id, slide_count FROM interactive_lectures WHERE lecture_uid = ?",
        (lecture_uid,),
    ).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy bài giảng tương tác."}

    total_slides = max(1, int(row["slide_count"] or 1))
    completed_slides = payload.get("completed_slides")
    if not isinstance(completed_slides, list):
        completed_slides = []
    clean_completed = sorted({int(x) for x in completed_slides if isinstance(x, (int, float)) and 0 <= int(x) < total_slides})
    cp_results = payload.get("checkpoint_results")
    if not isinstance(cp_results, dict):
        cp_results = {}
    last_idx = max(0, min(total_slides - 1, int(payload.get("last_slide_index") or 0)))
    add_sec = max(0, min(3600, int(payload.get("watch_seconds_delta") or 0)))

    existing = conn.execute(
        "SELECT * FROM student_lecture_progress WHERE user_id = ? AND lecture_uid = ?",
        (user_id, lecture_uid),
    ).fetchone()

    if existing:
        try:
            old_comp = json.loads(existing["completed_slides_json"] or "[]")
        except Exception:
            old_comp = []
        try:
            old_cp = json.loads(existing["checkpoint_results_json"] or "{}")
        except Exception:
            old_cp = {}
        merged_comp = sorted(set(old_comp) | set(clean_completed))
        merged_cp = {**old_cp, **cp_results}
        total_watch = int(existing["total_watch_seconds"] or 0) + add_sec
    else:
        merged_comp = clean_completed
        merged_cp = cp_results
        total_watch = add_sec

    pct = round(min(100.0, (len(merged_comp) * 100.0) / total_slides), 1)
    ts = now_iso()

    if existing:
        conn.execute(
            """
            UPDATE student_lecture_progress
            SET completed_slides_json = ?, checkpoint_results_json = ?,
                last_slide_index = ?, completion_pct = ?, total_watch_seconds = ?, updated_at = ?
            WHERE user_id = ? AND lecture_uid = ?
            """,
            (
                json.dumps(merged_comp),
                json.dumps(merged_cp, ensure_ascii=False),
                last_idx,
                pct,
                total_watch,
                ts,
                user_id,
                lecture_uid,
            ),
        )
    else:
        conn.execute(
            """
            INSERT INTO student_lecture_progress
            (user_id, lecture_uid, completed_slides_json, checkpoint_results_json,
             last_slide_index, completion_pct, total_watch_seconds, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                lecture_uid,
                json.dumps(merged_comp),
                json.dumps(merged_cp, ensure_ascii=False),
                last_idx,
                pct,
                total_watch,
                ts,
            ),
        )
    conn.commit()
    return 200, {
        "ok": True,
        "progress": {
            "completed_slides": merged_comp,
            "checkpoint_results": merged_cp,
            "last_slide_index": last_idx,
            "completion_pct": pct,
            "total_watch_seconds": total_watch,
            "updated_at": ts,
        },
    }


# ---------------------- TEACHER VOICE PROFILES CRUD ----------------------

def list_voice_profiles(conn) -> list:
    rows = conn.execute(
        """
        SELECT id, profile_uid, name, audio_url, local_path, transcript,
               duration_seconds, engine, is_default, created_at, updated_at
        FROM teacher_voice_profiles
        ORDER BY is_default DESC, id ASC
        """
    ).fetchall()
    out = []
    for r in rows:
        lp = r["local_path"] or resolve_upload_url_to_local_path(r["audio_url"])
        out.append(
            {
                "id": r["id"],
                "profile_uid": r["profile_uid"],
                "name": r["name"],
                "audio_url": r["audio_url"],
                "audio_available": bool(lp and os.path.isfile(lp)),
                "transcript": r["transcript"] or "",
                "duration_seconds": float(r["duration_seconds"] or 0.0),
                "engine": r["engine"] or "auto",
                "is_default": bool(r["is_default"]),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
        )
    return out


def create_voice_profile(
    conn,
    audio_bytes: bytes,
    filename: str,
    name: str,
    transcript: str,
    duration_seconds: float = 0.0,
    set_default: bool = True,
    actor: dict = None,
) -> tuple:
    if not audio_bytes or len(audio_bytes) < 512:
        return 400, {"error": "Tệp âm thanh mẫu giọng trống hoặc quá ngắn."}
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        ext = ".m4a" if b"ftyp" in audio_bytes[:16] else (".wav" if audio_bytes[:4] == b"RIFF" else ".mp3")

    puid = f"vp-{secrets.token_hex(5)}"
    vdir = get_voice_profiles_dir()
    out_name = f"{puid}{ext}"
    out_path = os.path.join(vdir, out_name)
    with open(out_path, "wb") as f:
        f.write(audio_bytes)

    audio_url = f"/uploads/voice_profiles/{out_name}"
    clean_name = (name or "").strip() or f"Giọng Thầy ({os.path.splitext(os.path.basename(filename or 'mau'))[0]})"
    clean_tr = (transcript or "").strip()
    ts = now_iso()
    created_by = int(actor["id"]) if actor and actor.get("id") else None

    if set_default:
        conn.execute("UPDATE teacher_voice_profiles SET is_default = 0")

    conn.execute(
        """
        INSERT INTO teacher_voice_profiles
        (profile_uid, name, audio_url, local_path, transcript, duration_seconds, engine, is_default, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?, ?)
        """,
        (puid, clean_name, audio_url, out_path, clean_tr, float(duration_seconds or 0.0), 1 if set_default else 0, created_by, ts, ts),
    )
    conn.commit()
    return 201, {
        "ok": True,
        "profile_uid": puid,
        "profiles": list_voice_profiles(conn),
        "message": f"Đã lưu mẫu giọng '{clean_name}' thành công!",
    }


def set_default_voice_profile(conn, profile_uid: str) -> tuple:
    row = conn.execute("SELECT id, name FROM teacher_voice_profiles WHERE profile_uid = ?", (profile_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy hồ sơ giọng nói."}
    conn.execute("UPDATE teacher_voice_profiles SET is_default = 0")
    conn.execute(
        "UPDATE teacher_voice_profiles SET is_default = 1, updated_at = ? WHERE profile_uid = ?",
        (now_iso(), profile_uid),
    )
    conn.commit()
    return 200, {
        "ok": True,
        "profiles": list_voice_profiles(conn),
        "message": f"Đã đặt '{row['name']}' làm giọng lồng tiếng mặc định!",
    }


def update_voice_profile_transcript(conn, profile_uid: str, name: str = None, transcript: str = None) -> tuple:
    row = conn.execute("SELECT * FROM teacher_voice_profiles WHERE profile_uid = ?", (profile_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy hồ sơ giọng nói."}
    new_name = str(name).strip() if name is not None and str(name).strip() else row["name"]
    new_tr = str(transcript).strip() if transcript is not None else row["transcript"]
    conn.execute(
        "UPDATE teacher_voice_profiles SET name = ?, transcript = ?, updated_at = ? WHERE profile_uid = ?",
        (new_name, new_tr, now_iso(), profile_uid),
    )
    conn.commit()
    return 200, {
        "ok": True,
        "profiles": list_voice_profiles(conn),
        "message": "Đã cập nhật hồ sơ giọng nói!",
    }


def delete_voice_profile(conn, profile_uid: str) -> tuple:
    row = conn.execute("SELECT * FROM teacher_voice_profiles WHERE profile_uid = ?", (profile_uid,)).fetchone()
    if not row:
        return 404, {"error": "Không tìm thấy hồ sơ giọng nói."}
    lp = row["local_path"] or resolve_upload_url_to_local_path(row["audio_url"])
    conn.execute("DELETE FROM teacher_voice_profiles WHERE profile_uid = ?", (profile_uid,))
    # Nếu vừa xóa giọng mặc định, chuyển mặc định sang mẫu còn lại đầu tiên
    if row["is_default"]:
        nxt = conn.execute("SELECT profile_uid FROM teacher_voice_profiles ORDER BY id ASC LIMIT 1").fetchone()
        if nxt:
            conn.execute("UPDATE teacher_voice_profiles SET is_default = 1 WHERE profile_uid = ?", (nxt["profile_uid"],))
    conn.commit()
    if lp and os.path.isfile(lp) and "voice_profiles" in lp:
        try:
            os.remove(lp)
        except OSError:
            pass
    return 200, {"ok": True, "profiles": list_voice_profiles(conn), "message": "Đã xoá mẫu giọng nói."}
