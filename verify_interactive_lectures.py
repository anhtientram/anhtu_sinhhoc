#!/usr/bin/env python3
"""
Bộ kiểm thử tự động cho hệ thống Bài giảng tương tác PowerPoint & Lồng tiếng 3B
(chạy trên CSDL SQLite tạm thời độc lập, không đụng dữ liệu thật).

Chạy: python3 verify_interactive_lectures.py
"""
import io
import os
import shutil
import sqlite3
import struct
import tempfile
import zipfile
import zlib

# Dùng thư mục tạm trước khi import database / interactive_lectures
_TMP_DIR = tempfile.mkdtemp(prefix="sh12_verify_lectures_")
os.environ["DATA_DIR"] = os.path.join(_TMP_DIR, "data")
os.environ["DB_PATH"] = os.path.join(_TMP_DIR, "data", "test_lectures.db")
os.environ["UPLOADS_DIR"] = os.path.join(_TMP_DIR, "uploads")
os.environ["DB_ENGINE"] = "sqlite"

import database  # noqa: E402
import interactive_lectures as il  # noqa: E402
import voice_cloner as vc  # noqa: E402


def _make_tiny_png(width=64, height=64, rgb=(16, 124, 120)) -> bytes:
    """Tạo ảnh PNG hợp lệ > 2 KB bằng stdlib zlib."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            raw.extend([(rgb[0] + x) % 256, (rgb[1] + y) % 256, rgb[2]])
    # Thêm nhiễu nhẹ để dung lượng vượt ngưỡng lọc icon 1.8 KB
    comp = zlib.compress(bytes(raw), level=0)

    def _chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", comp) + _chunk(b"IEND", b"")


def _make_tiny_wav(seconds=0.5, sample_rate=24000) -> bytes:
    nframes = int(seconds * sample_rate)
    data = b"\x00\x00" * nframes
    buf = io.BytesIO()
    import wave

    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(data)
    return buf.getvalue()


def build_synthetic_pptx_bytes() -> bytes:
    buf = io.BytesIO()
    png_bio = _make_tiny_png(64, 64, (15, 118, 110))
    wav_sample = _make_tiny_wav(0.6)

    pres_xml = """<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
    <p:sldId id="258" r:id="rId3"/>
    <p:sldId id="259" r:id="rId4"/>
  </p:sldIdLst>
</p:presentation>"""

    pres_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/>
</Relationships>"""

    slide1 = """<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Bài 1: DNA và cơ chế tái bản DNA</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Sinh học 12 — Chương trình GDPT 2018</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>"""

    notes1 = """<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Xin chào các em lớp 12. Hôm nay thầy sẽ cùng các em tìm hiểu cấu trúc phân tử DNA và cơ chế tái bản theo chiều 5' -> 3'.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>"""

    slide1_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>"""

    slide2 = """<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F0FDFA"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="600000" y="300000"/><a:ext cx="10900000" cy="900000"/></a:xfrm></p:spPr>
        <p:txBody><a:p><a:r><a:t>Cấu trúc phân tử DNA &amp; mRNA</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="600000" y="1400000"/><a:ext cx="5800000" cy="4600000"/></a:xfrm></p:spPr>
        <p:txBody>
          <a:p><a:pPr lvl="0"/><a:r><a:t>DNA gồm 2 mạch polynucleotide xoắn kép song song ngược chiều 5' → 3'.</a:t></a:r></a:p>
          <a:p><a:pPr lvl="1"/><a:r><a:t>Các nucleotide liên kết bổ sung A-T và G-C nhờ enzyme DNA polymerase.</a:t></a:r></a:p>
          <a:p><a:pPr lvl="0"/><a:r><a:t>Quá trình phiên mã tổng hợp mRNA sử dụng năng lượng ATP trong tế bào NST.</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="4" name="Diagram 1"/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg1"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="6700000" y="1400000"/><a:ext cx="4800000" cy="4200000"/></a:xfrm></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:timing>
    <p:tnLst>
      <p:par><p:cTn id="1" nodeType="tmRoot"><p:childTnLst>
        <p:seq><p:cTn id="2" nodeType="mainSeq"><p:childTnLst>
          <p:par><p:cTn id="3" nodeType="clickEffect" presetClass="entr" presetID="2" presetSubtype="4">
            <p:childTnLst><p:set><p:cBhvr><p:tgtEl><p:spTgt spid="3"><p:txEl><p:pRg st="0" end="0"/></p:txEl></p:spTgt></p:tgtEl></p:cBhvr></p:set></p:childTnLst>
          </p:cTn></p:par>
          <p:par><p:cTn id="4" nodeType="clickEffect" presetClass="entr" presetID="22" presetSubtype="0">
            <p:childTnLst><p:set><p:cBhvr><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst>
          </p:cTn></p:par>
          <p:par><p:cTn id="5" nodeType="clickEffect" presetClass="entr" presetID="10" presetSubtype="0">
            <p:childTnLst><p:set><p:cBhvr><p:tgtEl><p:spTgt spid="3"><p:txEl><p:pRg st="1" end="2"/></p:txEl></p:spTgt></p:tgtEl></p:cBhvr></p:set></p:childTnLst>
          </p:cTn></p:par>
        </p:childTnLst></p:cTn></p:seq>
      </p:childTnLst></p:cTn></p:par>
    </p:tnLst>
  </p:timing>
</p:sld>"""

    slide2_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>"""

    slide3 = """<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Bảng so sánh DNA và RNA</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:graphicFrame><a:graphic><a:graphicData>
      <a:tbl>
        <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Tiêu chí</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>DNA</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>RNA</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Số mạch</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>2 mạch kép</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>1 mạch đơn</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      </a:tbl>
    </a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>"""

    slide3_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdAud1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/audio" Target="../media/narration3.wav"/>
</Relationships>"""

    slide4 = """<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Câu 1: Enzyme nào tổng hợp mạch DNA mới theo chiều 5' → 3'?</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr>
      <p:txBody>
        <a:p><a:r><a:t>A. RNA polymerase</a:t></a:r></a:p>
        <a:p><a:r><a:t>B. DNA polymerase</a:t></a:r></a:p>
        <a:p><a:r><a:t>C. Ligase</a:t></a:r></a:p>
        <a:p><a:r><a:t>D. Helicase</a:t></a:r></a:p>
        <a:p><a:r><a:t>Đáp án: B</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>"""

    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("ppt/presentation.xml", pres_xml)
        zf.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
        zf.writestr("ppt/slides/slide1.xml", slide1)
        zf.writestr("ppt/slides/_rels/slide1.xml.rels", slide1_rels)
        zf.writestr("ppt/notesSlides/notesSlide1.xml", notes1)
        zf.writestr("ppt/slides/slide2.xml", slide2)
        zf.writestr("ppt/slides/_rels/slide2.xml.rels", slide2_rels)
        zf.writestr("ppt/slides/slide3.xml", slide3)
        zf.writestr("ppt/slides/_rels/slide3.xml.rels", slide3_rels)
        zf.writestr("ppt/slides/slide4.xml", slide4)
        zf.writestr("ppt/media/image1.png", png_bio)
        zf.writestr("ppt/media/narration3.wav", wav_sample)

    return buf.getvalue()


def main():
    try:
        print("=== 1. Khởi tạo CSDL tạm & schema Bài giảng tương tác ===")
        database.init_db()
        conn = database.get_conn()

        print("=== 2. Kiểm tra chuẩn hóa phát âm Sinh học 12 cho TTS ===")
        norm = il.normalize_bio12_for_tts("Mạch DNA tái bản 5' → 3' tạo mRNA cần ATP và NST ở 37°C.")
        print("   Output TTS:", norm)
        assert "đê en a" in norm.lower()
        assert "năm phẩy đến ba phẩy" in norm.lower()
        assert "mờ rờ nờ a" in norm.lower()
        assert "a tê pê" in norm.lower()
        assert "nhiễm sắc thể" in norm.lower()
        assert "độ xê" in norm.lower()
        print("   ✓ Chuẩn hóa thuật ngữ Sinh học 12 đạt 100%!")

        print("=== 3. Kiểm tra phân tích file .pptx -> Bài giảng tương tác ===")
        pptx_bytes = build_synthetic_pptx_bytes()
        created = il.create_lecture_from_pptx(
            conn=conn,
            pptx_source=pptx_bytes,
            source_filename="Bai_1_DNA_va_tai_ban.pptx",
            topic_id="chu-de-1",
            auto_checkpoints=True,
            actor={"id": 1, "full_name": "Thầy Bạch Anh Tú", "role": "admin"},
        )
        lec = created["lecture"]
        st = created["stats"]
        print(f"   ✓ Tạo bài giảng [{lec['lecture_uid']}]: {lec['title']} ({st})")
        assert lec["slide_count"] == 4
        assert st["images_count"] == 1
        assert st["tables_count"] == 1
        assert st["notes_count"] == 1
        assert st["embedded_audio_count"] == 1
        assert "Xin chào các em lớp 12" in lec["slides"][0]["narration_script"]
        assert lec["slides"][1]["has_pptx_animations"] is True
        assert lec["slides"][1]["slide_bg"].get("color") == "#f0fdfa"
        assert len(lec["slides"][1]["canvas_elements"]) == 3
        assert len(lec["slides"][1]["timeline_steps"]) == 4  # Step 0 + 3 bước hiệu ứng <p:timing>!
        assert lec["slides"][1]["canvas_elements"][2]["enter_step"] == 2  # Diagram 1 hiện ở click #2 (sau đoạn 1, trước đoạn 2-3)!
        assert lec["slides"][1]["canvas_elements"][2]["enter_effect"] == "zoom"
        assert lec["slides"][2]["audio_source"] == "pptx_embedded"
        assert lec["slides"][3]["checkpoint"] is not None
        assert lec["slides"][3]["checkpoint"]["correct_index"] == 1
        print("   ✓ Phân tích bố cục 16:9 & trình tự hiệu ứng PowerPoint (<p:timing>) chính xác 100%!")

        print("=== 4. Kiểm tra cập nhật slide, thu âm slide & tiến độ học sinh ===")
        lec["slides"][1]["narration_script"] = "Thầy đã biên tập lại lời giảng cho slide số 2."
        code_u, res_u = il.update_lecture(conn, lec["lecture_uid"], {"slides": lec["slides"], "recompute_tts": True})
        assert code_u == 200
        assert "slide số 2" in res_u["lecture"]["slides"][1]["narration_script"]

        code_a, res_a = il.save_slide_audio_bytes(conn, lec["lecture_uid"], 0, _make_tiny_wav(0.5), "rec.wav", "recorded")
        assert code_a == 200 and res_a["audio_ready_count"] == 2

        code_p, res_p = il.save_student_lecture_progress(
            conn,
            user_id=999,
            lecture_uid=lec["lecture_uid"],
            payload={"completed_slides": [0, 1], "last_slide_index": 1, "watch_seconds_delta": 35, "checkpoint_results": {"slide-4": {"selected_index": 1, "is_correct": True}}},
        )
        assert code_p == 200 and res_p["progress"]["completion_pct"] == 50.0
        print("   ✓ CRUD bài giảng, lưu thu âm slide & lưu tiến độ học sinh đạt 100%!")

        print("=== 5. Kiểm tra CRUD hồ sơ giọng nói Thầy ===")
        code_v, res_v = il.create_voice_profile(
            conn,
            audio_bytes=_make_tiny_wav(1.0),
            filename="test_voice.wav",
            name="Giọng test 3B",
            transcript="Xin chào các em học sinh lớp 12.",
            duration_seconds=1.0,
            set_default=True,
        )
        assert code_v == 201 and len(res_v["profiles"]) >= 1
        code_vd, _ = il.delete_voice_profile(conn, res_v["profile_uid"])
        assert code_vd == 200
        code_dl, _ = il.delete_lecture(conn, lec["lecture_uid"])
        assert code_dl == 200
        print("   ✓ Quản lý hồ sơ giọng nói & xoá bài giảng đạt 100%!")

        print("=== 6. Kiểm tra thực tế thư mục 'GIÁO ÁN ĐIỆN TỬ' & môi trường 3B trên máy ===")
        local_scan = il.list_local_pptx_files(conn)
        print(f"   Thư mục GIÁO ÁN ĐIỆN TỬ: found={local_scan['found']} | path={local_scan['folder_path']} | .pptx={local_scan['pptx_count']} | .ppt={local_scan['legacy_ppt_count']}")
        for f in (local_scan.get("files") or [])[:10]:
            print(f"     - {f['filename']} ({f['size_mb']} MB) -> gợi ý: {f['suggested_topic_id']}")
        env = vc.check_3b_environment()
        print(
            f"   Môi trường Phương án C: ready={env['ready']} | engines={env['available_engines']} | "
            f"VoiceStudio={env['voicestudio']['online']} ({env['voicestudio']['url']}) | "
            f"Apple Silicon={env['apple_silicon']} | MPS={env['mps_available']} | afconvert={env['has_afconvert']}"
        )

        conn.close()
        print("\n✅ TẤT CẢ KIỂM THỬ BÀI GIẢNG TƯƠNG TÁC ĐỀU PASS!")
    finally:
        shutil.rmtree(_TMP_DIR, ignore_errors=True)


if __name__ == "__main__":
    main()
