#!/usr/bin/env python3
"""
Công cụ nhập hàng loạt toàn bộ file PowerPoint (.pptx) trong thư mục 'GIÁO ÁN ĐIỆN TỬ'
thành Bài giảng tương tác Sinh học 12.

Cách dùng:
  python3 batch_import_pptx.py               # Nhập tất cả file .pptx chưa có trong DB
  python3 batch_import_pptx.py --voice       # Nhập + tự động lồng tiếng giọng Thầy (Phương án 3B)
  python3 batch_import_pptx.py --topic chu-de-1
"""

import argparse
import sys
import time

from database import get_conn, init_db
from interactive_lectures import (
    create_lecture_from_pptx,
    list_local_pptx_files,
    resolve_local_pptx_path,
)
from voice_cloner import (
    check_3b_environment,
    get_synthesis_job_status,
    start_lecture_voice_synthesis,
)


def main():
    parser = argparse.ArgumentParser(description="Nhập hàng loạt PowerPoint từ 'GIÁO ÁN ĐIỆN TỬ'")
    parser.add_argument("--topic", default="", help="Ép tất cả file vào 1 topic_id cụ thể (mặc định tự nhận diện)")
    parser.add_argument("--voice", action="store_true", help="Tự động chạy lồng tiếng đồng nhất (Phương án C) sau khi nhập")
    parser.add_argument("--engine", default="auto", choices=["auto", "voicestudio", "edge_tts", "vieneu", "f5_tts"], help="Engine giọng nói")
    parser.add_argument("--voice-id", default="", help="ID giọng nói (VD: vi-VN-NamMinhNeural hoặc voice trong VoiceStudio)")
    parser.add_argument("--reimport", action="store_true", help="Nhập lại cả file đã từng nhập trước đó")
    args = parser.parse_args()

    init_db()
    conn = get_conn()
    try:
        listing = list_local_pptx_files(conn)
        if not listing.get("found"):
            print("❌ Không tìm thấy thư mục 'GIÁO ÁN ĐIỆN TỬ' trong dự án.")
            sys.exit(1)

        files = listing.get("files") or []
        print(f"📁 Thư mục: {listing['folder_path']}")
        print(f"   Tìm thấy {listing['pptx_count']} file .pptx và {listing['legacy_ppt_count']} file .ppt cũ.")

        imported_uids = []
        for item in files:
            if not item["supported"]:
                print(f"⚠ Bỏ qua file .ppt cũ (cần Save As sang .pptx): {item['filename']}")
                continue
            if item.get("imported") and not args.reimport:
                print(f"⏭ Đã tồn tại ({item['imported']['lecture_uid']}): {item['filename']}")
                imported_uids.append(item["imported"]["lecture_uid"])
                continue

            fpath = resolve_local_pptx_path(item["filename"])
            topic_id = args.topic or item.get("suggested_topic_id") or "chu-de-1"
            print(f"⚡ Đang chuyển đổi ({item['size_mb']} MB) -> {topic_id}: {item['filename']} ...")
            try:
                res = create_lecture_from_pptx(
                    conn=conn,
                    pptx_source=fpath,
                    source_filename=item["filename"],
                    topic_id=topic_id,
                    source_type="local_folder",
                    auto_checkpoints=True,
                )
                lec = res["lecture"]
                st = res["stats"]
                print(
                    f"   ✓ Xong [{lec['lecture_uid']}]: {lec['title']} "
                    f"({st['slides_count']} slide · {st['images_count']} ảnh · {st['checkpoint_count']} checkpoint)"
                )
                imported_uids.append(lec["lecture_uid"])
            except Exception as exc:
                print(f"   ❌ Lỗi với {item['filename']}: {exc}")
    finally:
        conn.close()

    if args.voice and imported_uids:
        env = check_3b_environment()
        if not env["ready"]:
            print("\n⚠ Chưa cài bộ lồng tiếng 3B. Hãy chạy: bash setup_voice_3b.sh")
            return
        print(f"\n🎙 Bắt đầu lồng tiếng đồng nhất ({args.engine if args.engine != 'auto' else env['recommended_engine']}) cho {len(imported_uids)} bài giảng...")
        for uid in imported_uids:
            code, res = start_lecture_voice_synthesis(uid, engine=args.engine, voice_id=args.voice_id)
            if code != 202:
                print(f"   • {uid}: {res.get('message') or res.get('error')}")
                continue
            while True:
                st = get_synthesis_job_status(uid)
                print(f"   [{uid}] {st['progress_pct']:3d}% - {st['message']}")
                if st["status"] in ("done", "error", "idle"):
                    break
                time.sleep(2.5)


if __name__ == "__main__":
    main()
