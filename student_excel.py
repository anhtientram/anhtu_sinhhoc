"""
Xuất file Excel mẫu (.xlsx) và đọc danh sách học sinh từ file Excel (.xlsx) / CSV (.csv)
không cần thư viện ngoài (pure Python zipfile + ElementTree).

Quy ước tự động hoá tài khoản học sinh:
- ID đăng nhập: cột SBD (VD: 120101)
- Mật khẩu mặc định: lấy chữ cái đầu của Họ và Tên (viết thường, không dấu) + "@123"
  (VD: "Nguyễn Hoàng Khánh An" -> "nhka@123", "Trần Hải An" -> "tha@123", "Mai Văn Anh" -> "mva@123")
- Tự động suy ra Lớp từ SBD 6 chữ số:
  2 số đầu = khối lớp ("12"), 2 số giữa = thứ tự lớp ("01"), 2 số cuối = STT học sinh ("01")
  => "120101" -> "12A01"
"""
import csv
import io
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from typing import Dict, List, Optional, Tuple
from xml.sax.saxutils import escape as xml_escape

from database import DEFAULT_USER_PASSWORD

USERNAME_RE = re.compile(r"^[a-z0-9._-]{3,40}$")
SBD_6_RE = re.compile(r"^(\d{2})(\d{2})(\d{2})$")


def strip_vietnamese_accents(text: str) -> str:
    """Chuyển tiếng Việt có dấu thành không dấu (xử lý đầy đủ Đ/đ)."""
    s = str(text or "").replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", s)
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")


def normalize_sbd_cell(raw: str) -> str:
    """Chuẩn hoá giá trị ô SBD từ Excel (tránh lỗi số thực 120101.0)."""
    s = str(raw or "").strip()
    if re.match(r"^\d+\.0+$", s):
        s = s.split(".", 1)[0]
    return s


def generate_student_password_from_name(full_name: str, fallback: str = DEFAULT_USER_PASSWORD) -> str:
    """
    Tạo mật khẩu mặc định từ các chữ cái đầu tiên của Họ và Tên (viết thường, không dấu) + '@123'.
    VD:
      - 'Nguyễn Hoàng Khánh An' -> 'nhka@123'
      - 'Trần Hải An'           -> 'tha@123'
      - 'Mai Văn Anh'           -> 'mva@123'
      - 'Đặng Văn Đông'         -> 'dvd@123'
    """
    cleaned = strip_vietnamese_accents(full_name).strip()
    if not cleaned:
        return fallback
    tokens = re.findall(r"[A-Za-z0-9]+", cleaned)
    initials = "".join(tok[0].lower() for tok in tokens if tok)
    if not initials:
        return fallback
    return f"{initials}@123"


def parse_sbd_class_info(sbd: str) -> Optional[Dict[str, str]]:
    """
    Phân tích SBD 6 chữ số thành thông tin lớp học:
    - 2 số đầu: khối (VD: '12')
    - 2 số tiếp theo: thứ tự lớp (VD: '01')
    - 2 số cuối: STT học sinh trong lớp (VD: '01')
    => class_name = '12A01'
    """
    s = normalize_sbd_cell(sbd)
    m = SBD_6_RE.match(s)
    if not m:
        return None
    grade, class_order, student_order = m.group(1), m.group(2), m.group(3)
    return {
        "sbd": s,
        "grade": grade,
        "class_order": class_order,
        "student_order": student_order,
        "class_name": f"{grade}A{class_order}",
    }


def derive_class_from_sbd(sbd: str) -> str:
    """Suy ra tên lớp tự động từ SBD 6 chữ số (VD: '120101' -> '12A01')."""
    info = parse_sbd_class_info(sbd)
    return info["class_name"] if info else ""


def validate_username(raw: str) -> Tuple[str, str]:
    """Kiểm tra ID đăng nhập / SBD viết liền không dấu, 3-40 ký tự."""
    u = normalize_sbd_cell(raw).lower()
    if not u:
        return "", "ID đăng nhập (SBD) không được để trống."
    if " " in u:
        return "", f"ID đăng nhập '{raw}' không được chứa khoảng trắng (phải viết liền không dấu)."
    if not USERNAME_RE.match(u):
        return "", f"ID đăng nhập '{raw}' chỉ gồm chữ số (0-9), chữ cái không dấu (a-z), dấu chấm, gạch dưới hoặc gạch ngang (3–40 ký tự)."
    return u, ""


def _col_letter(idx_1based: int) -> str:
    res = ""
    n = idx_1based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def _build_sheet_xml(rows: List[List[str]], widths: List[int] = None) -> str:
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
    for r_idx, row in enumerate(rows, 1):
        lines.append(f'<row r="{r_idx}">')
        for c_idx, val in enumerate(row, 1):
            col = _col_letter(c_idx)
            sval = "" if val is None else str(val)
            style_attr = ' s="1"' if r_idx == 1 else ""
            lines.append(
                f'<c r="{col}{r_idx}" t="inlineStr"{style_attr}><is><t>{xml_escape(sval)}</t></is></c>'
            )
        lines.append("</row>")
    lines.append("</sheetData></worksheet>")
    return "".join(lines)


def build_student_import_template_xlsx() -> bytes:
    """Tạo file Excel mẫu (.xlsx) nhập danh sách học sinh theo chuẩn SBD - Họ và Tên - Mật khẩu tự động."""
    sheet1_rows = [
        ["SBD", "Họ và Tên", "Mật khẩu mặc định"],
        ["120101", "Nguyễn Hoàng Khánh An", "nhka@123"],
        ["120102", "Trần Hải An", "tha@123"],
        ["120103", "Mai Văn Anh", "mva@123"],
    ]
    sheet2_rows = [
        ["Hướng dẫn nhập danh sách học sinh"],
        ["1. Cột A (SBD): nhập Số báo danh làm ID đăng nhập gồm 6 chữ số (VD: 120101 = Khối 12, Lớp 01, STT 01 -> tự động tạo lớp 12A01)."],
        ["2. Cột B (Họ và Tên): nhập đầy đủ Họ và Tên học sinh (VD: Nguyễn Hoàng Khánh An)."],
        ["3. Cột C (Mật khẩu mặc định): có thể để trống — hệ thống tự động tạo từ các chữ cái đầu của Họ và Tên (viết thường không dấu) + @123 (VD: Nguyễn Hoàng Khánh An -> nhka@123)."],
        ["4. Xoá 3 dòng ví dụ mẫu trước khi nhập danh sách học sinh thực tế."],
        ["5. Khi học sinh đăng nhập lần đầu và đổi mật khẩu, hệ thống tự động điền sẵn Họ tên và tự động tạo Lớp theo SBD (VD: 120101 -> 12A01)."],
    ]

    sheets = [
        ("Danh sach hoc sinh", sheet1_rows, [18, 34, 24]),
        ("Huong dan", sheet2_rows, [108]),
    ]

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

    wb_sheets = "".join(
        f'<sheet name="{xml_escape(name)}" sheetId="{i}" r:id="rId{i}"/>'
        for i, (name, _, _) in enumerate(sheets, 1)
    )
    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"<sheets>{wb_sheets}</sheets></workbook>"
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
        f'<Relationship Id="rId{len(sheets)+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    )
    wb_rels.append("</Relationships>")

    styles_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>'
        "</fonts>"
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/></patternFill></fill>'
        "</fills>"
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        '<cellXfs count="2">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        "</cellXfs>"
        "</styleSheet>"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "".join(content_types))
        zf.writestr("_rels/.rels", rels_root)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", "".join(wb_rels))
        zf.writestr("xl/styles.xml", styles_xml)
        for i, (_, rows, widths) in enumerate(sheets, 1):
            zf.writestr(f"xl/worksheets/sheet{i}.xml", _build_sheet_xml(rows, widths))
    return buf.getvalue()


def _col_ref_to_idx(ref: str) -> int:
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - 64)
    return max(0, idx - 1)


def _read_xlsx_rows(file_bytes: bytes) -> List[List[str]]:
    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(file_bytes)) as zf:
        names = set(zf.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.findall("s:si", ns):
                txt = "".join(t.text or "" for t in si.findall(".//s:t", ns))
                shared.append(txt)

        sheet_name = "xl/worksheets/sheet1.xml"
        if sheet_name not in names:
            candidates = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
            if not candidates:
                raise ValueError("File Excel không có trang tính (worksheet) hợp lệ.")
            sheet_name = candidates[0]

        sroot = ET.fromstring(zf.read(sheet_name))
        rows = []
        for row_el in sroot.findall(".//s:sheetData/s:row", ns):
            cells = {}
            for c in row_el.findall("s:c", ns):
                ref = c.attrib.get("r", "")
                ctype = c.attrib.get("t", "")
                cidx = _col_ref_to_idx(ref) if ref else len(cells)
                val = ""
                if ctype == "inlineStr":
                    val = "".join(t.text or "" for t in c.findall(".//s:t", ns))
                elif ctype == "s":
                    v_el = c.find("s:v", ns)
                    if v_el is not None and (v_el.text or "").isdigit():
                        si_idx = int(v_el.text)
                        val = shared[si_idx] if si_idx < len(shared) else ""
                else:
                    v_el = c.find("s:v", ns)
                    val = v_el.text if v_el is not None and v_el.text is not None else ""
                cells[cidx] = val.strip()
            if cells:
                max_c = max(cells.keys())
                row_list = [cells.get(i, "") for i in range(max_c + 1)]
                if any(x for x in row_list):
                    rows.append(row_list)
        return rows


def _read_csv_rows(file_bytes: bytes) -> List[List[str]]:
    text = None
    for enc in ("utf-8-sig", "utf-8", "cp1258", "latin-1"):
        try:
            text = file_bytes.decode(enc)
            break
        except Exception:
            continue
    if text is None:
        raise ValueError("Không thể giải mã nội dung file CSV.")
    sample = text[:2048]
    delim = ";" if sample.count(";") > sample.count(",") else ","
    reader = csv.reader(io.StringIO(text), delimiter=delim)
    return [[c.strip() for c in r] for r in reader if any(c.strip() for c in r)]


def _norm_header(cell: str) -> str:
    s = strip_vietnamese_accents(cell).lower().strip()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _detect_columns(raw_rows: List[List[str]]) -> Tuple[int, Optional[int], Optional[int], int]:
    """
    Tự động nhận diện vị trí các cột: (id_col, name_col, pwd_col, start_row_idx).
    Hỗ trợ linh hoạt:
      - Mẫu mới chuẩn: SBD | Họ và Tên | Mật khẩu mặc định
      - File thầy gửi: STT | Họ và Tên | Mat khau mac dinh (cột A là SBD 120101...)
      - File 4 cột:    STT | SBD | Họ và Tên | Mật khẩu
      - File 2 cột:    SBD | Họ và Tên  (tự sinh mật khẩu)
      - File cũ 2 cột: Ten dang nhap | Mat khau mac dinh
    """
    first_row = raw_rows[0]
    norm0 = [_norm_header(c) for c in first_row]

    id_col = None
    name_col = None
    pwd_col = None
    stt_col = None
    has_header = False

    for idx, h in enumerate(norm0):
        if not h:
            continue
        if h in ("sbd", "so bao danh", "ma hs", "ma hoc sinh", "id", "id dang nhap", "ten dang nhap", "username", "tai khoan"):
            if id_col is None:
                id_col = idx
            has_header = True
        elif any(k in h for k in ("so bao danh", "sbd", "ten dang nhap", "username", "tai khoan", "id dang nhap")):
            if id_col is None:
                id_col = idx
            has_header = True
        elif any(k in h for k in ("ho va ten", "ho ten", "hoten", "ten hoc sinh", "full name", "fullname")):
            if name_col is None:
                name_col = idx
            has_header = True
        elif any(k in h for k in ("mat khau", "password", "pass")) or h == "mk":
            if pwd_col is None:
                pwd_col = idx
            has_header = True
        elif h in ("stt", "tt", "so thu tu"):
            if stt_col is None:
                stt_col = idx
            has_header = True

    if has_header:
        # Trường hợp file mẫu có tiêu đề: STT | Họ và Tên | Mật khẩu mặc định (cột A chính là SBD 120101...)
        if id_col is None:
            if stt_col is not None and name_col is not None:
                id_col = stt_col
            elif stt_col is not None and len(first_row) >= 2:
                # Kiểm tra dòng dữ liệu đầu tiên: nếu cột STT chứa SBD >= 3 ký tự (vd 120101) thì chính nó là SBD
                sample_val = normalize_sbd_cell(raw_rows[1][stt_col]) if len(raw_rows) > 1 and len(raw_rows[1]) > stt_col else ""
                id_col = stt_col if len(sample_val) >= 3 else (stt_col + 1)
            else:
                id_col = 0
        if name_col is None and pwd_col is None and len(first_row) >= 2:
            pwd_col = 1 if id_col == 0 else (id_col + 1)
        return id_col, name_col, pwd_col, 1

    # Không có dòng tiêu đề: suy luận theo dòng dữ liệu đầu tiên
    if len(first_row) >= 3:
        return 0, 1, 2, 0
    if len(first_row) == 2:
        c1 = first_row[1].strip()
        # Nếu cột B có dấu cách (Họ và Tên) và không có '@' thì là (SBD, Họ và Tên)
        if " " in c1 and "@" not in c1:
            return 0, 1, None, 0
        return 0, None, 1, 0
    return 0, None, None, 0


def parse_students_from_file(file_bytes: bytes, filename: str) -> List[Dict]:
    """Đọc danh sách học sinh từ file Excel .xlsx hoặc .csv và tự động sinh mật khẩu + lớp theo SBD."""
    lower = (filename or "").lower()
    if lower.endswith(".xlsx"):
        raw_rows = _read_xlsx_rows(file_bytes)
    elif lower.endswith(".csv") or lower.endswith(".txt"):
        raw_rows = _read_csv_rows(file_bytes)
    else:
        raise ValueError("Chỉ hỗ trợ định dạng file Excel (.xlsx) hoặc CSV (.csv).")

    if not raw_rows:
        raise ValueError("File không có dữ liệu.")

    id_col, name_col, pwd_col, start_idx = _detect_columns(raw_rows)
    results = []

    for r_idx in range(start_idx, len(raw_rows)):
        row = raw_rows[r_idx]
        r_num = r_idx + 1
        raw_id = normalize_sbd_cell(row[id_col]) if len(row) > id_col else ""
        if not raw_id:
            continue
        # Bỏ qua các dòng hướng dẫn nếu người dùng vô tình ghép chung sheet
        low_id = _norm_header(raw_id)
        if low_id.startswith("huong dan") or re.match(r"^\d+\.\s*(cot|xoa|sau khi|khi hoc sinh)", strip_vietnamese_accents(raw_id).lower()):
            continue

        full_name = row[name_col].strip() if (name_col is not None and len(row) > name_col) else ""
        raw_pwd = row[pwd_col].strip() if (pwd_col is not None and len(row) > pwd_col) else ""

        # Tự động hoá mật khẩu từ các chữ cái đầu của Họ và Tên + @123 (nếu cột mật khẩu trống)
        if raw_pwd:
            password = raw_pwd
        elif full_name:
            password = generate_student_password_from_name(full_name)
        else:
            password = DEFAULT_USER_PASSWORD

        class_name = derive_class_from_sbd(raw_id)
        results.append(
            {
                "row_num": r_num,
                "username": raw_id,
                "full_name": full_name,
                "password": password,
                "class_name": class_name,
            }
        )
    return results
