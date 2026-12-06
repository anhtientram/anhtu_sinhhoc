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
        for pt in root.iter():
            if pt.tag.endswith("}t") and pt.text:
                pass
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
        # 1. Xác định thứ tự slide chuẩn từ ppt/presentation.xml
        pres_rels = _parse_rels_xml(zf, "ppt/_rels/presentation.xml.rels")
        slide_parts = []
        if "ppt/presentation.xml" in zf.namelist():
            try:
                pres_root = ET.fromstring(zf.read("ppt/presentation.xml"))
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

        # 2. Đọc từng slide
        for s_idx, slide_part in enumerate(slide_parts):
            slide_xml_bytes = zf.read(slide_part)
            slide_root = ET.fromstring(slide_xml_bytes)
            rels_part = posixpath.join(
                posixpath.dirname(slide_part), "_rels", posixpath.basename(slide_part) + ".rels"
            )
            slide_rels = _parse_rels_xml(zf, rels_part)

            title = ""
            subtitle = ""
            bullets = []
            tables = []
            slide_img_entries = []  # [(sha1, web_url)]
            embedded_audio_url = ""

            # Thu thập tất cả shape (đệ quy qua cả p:grpSp — nhóm hình khối)
            def _walk_sp_tree(parent_el):
                nonlocal title, subtitle
                if parent_el is None:
                    return
                for child in parent_el:
                    local = child.tag.split("}")[-1]
                    if local == "sp":
                        nv = child.find("p:nvSpPr", NS)
                        ph_type = ""
                        if nv is not None:
                            ph = nv.find(".//p:ph", NS)
                            if ph is not None:
                                ph_type = (ph.attrib.get("type") or "").lower()
                        # Bỏ qua số trang, chân trang, ngày tháng lặp
                        if ph_type in ("sldnum", "ftr", "dt", "hdr"):
                            continue
                        tx_body = child.find("p:txBody", NS)
                        paras = _extract_paragraphs_from_txbody(tx_body)
                        if not paras:
                            continue
                        if ph_type in ("title", "ctrtitle") and not title:
                            title = " ".join(p["text"] for p in paras).strip()
                        elif ph_type == "subtitle" and not subtitle:
                            subtitle = " ".join(p["text"] for p in paras).strip()
                        else:
                            for p in paras:
                                # Lọc số thứ tự slide đơn lẻ ("1", "2", "12")
                                if re.fullmatch(r"\d{1,3}", p["text"]):
                                    continue
                                bullets.append(p)
                    elif local == "grpSp":
                        _walk_sp_tree(child)
                    elif local == "graphicFrame":
                        # Bảng (<a:tbl>)
                        for tbl in child.findall(".//a:tbl", NS):
                            parsed_tbl = _extract_table_from_tbl(tbl)
                            if parsed_tbl:
                                tables.append(parsed_tbl)
                        # SmartArt (<dgm:relIds r:dm="..."/>)
                        for rel_ids in child.findall(".//dgm:relIds", NS):
                            dm_rid = rel_ids.attrib.get(f"{{{NS['r']}}}dm") or ""
                            rel = slide_rels.get(dm_rid)
                            if rel:
                                dm_part = _resolve_zip_target(slide_part, rel["target"])
                                for stxt in _extract_smartart_texts(zf, dm_part):
                                    bullets.append({"text": stxt, "level": 0})
                    elif local == "pic":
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
                                            if all(x[0] != sha for x in slide_img_entries):
                                                slide_img_entries.append((sha, saved_media_cache[sha]))

            sp_tree = slide_root.find(".//p:cSld/p:spTree", NS)
            _walk_sp_tree(sp_tree)

            # Nếu không có placeholder title rõ ràng, chọn dòng đầu ngắn gọn nhất làm tiêu đề
            if not title and bullets:
                first_txt = bullets[0]["text"]
                if len(first_txt) <= 130:
                    title = first_txt
                    bullets = bullets[1:]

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

    # 4. Lắp ráp từng slide hoàn chỉnh + sinh kịch bản giảng bài + phân bước hiệu ứng
    slides_out = []
    audio_ready_count = 0
    existing_cp_count = 0

    for s_idx, rs in enumerate(raw_slides):
        images = [url for sha, url in rs["img_entries"] if sha not in bg_hashes][:6]
        checkpoint = _parse_question_from_slide(rs["title"], rs["bullets"])
        if checkpoint:
            existing_cp_count += 1
        kind = _classify_slide_kind(
            s_idx, total_slides, rs["title"], rs["bullets"], rs["tables"], images, checkpoint
        )

        # Tạo kịch bản lời giảng
        narration = generate_slide_narration_script(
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
        tts_text = normalize_bio12_for_tts(narration)
        est_sec = max(5, min(90, int(round(len(narration.split()) / 2.3)) + 2))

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
                "speaker_notes": rs["speaker_notes"],
                "narration_script": narration,
                "tts_text": tts_text,
                "estimated_seconds": est_sec,
                "audio_url": aud_url,
                "audio_source": aud_src,  # "" | "pptx_embedded" | "voice_3b" | "recorded"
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
        new_slides = []
        for idx, s in enumerate(payload["slides"]):
            if not isinstance(s, dict):
                continue
            nar = str(s.get("narration_script") or "").strip()
            tts = str(s.get("tts_text") or "").strip() or normalize_bio12_for_tts(nar)
            if payload.get("recompute_tts"):
                tts = normalize_bio12_for_tts(nar)
            est_sec = max(4, min(120, int(round(len(nar.split()) / 2.3)) + 2)) if nar else int(s.get("estimated_seconds") or 8)
            new_slides.append(
                {
                    "id": str(s.get("id") or f"slide-{idx + 1}"),
                    "index": idx,
                    "slide_number": idx + 1,
                    "kind": str(s.get("kind") or "content"),
                    "title": str(s.get("title") or f"Slide {idx + 1}").strip(),
                    "subtitle": str(s.get("subtitle") or "").strip(),
                    "bullets": s.get("bullets") if isinstance(s.get("bullets"), list) else [],
                    "tables": s.get("tables") if isinstance(s.get("tables"), list) else [],
                    "images": s.get("images") if isinstance(s.get("images"), list) else [],
                    "speaker_notes": str(s.get("speaker_notes") or "").strip(),
                    "narration_script": nar,
                    "tts_text": tts,
                    "estimated_seconds": est_sec,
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
