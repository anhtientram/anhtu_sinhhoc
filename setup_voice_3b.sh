#!/usr/bin/env bash
# ==============================================================================
# Cài đặt 1 chạm Bộ Lồng tiếng Giọng Thầy Offline trên macOS (Phương án 3B)
# Dành cho Web App Giảng dạy Sinh học 12 (CT GDPT 2018)
#
# Cách dùng:
#   bash setup_voice_3b.sh          -> Cài VieNeu-TTS (nhẹ, nhanh, khuyến nghị cho macOS)
#   bash setup_voice_3b.sh --f5     -> Cài thêm F5-TTS-Vietnamese (chất lượng phòng thu)
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

INSTALL_F5=0
if [[ "${1:-}" == "--f5" ]]; then
  INSTALL_F5=1
fi

echo "=================================================================="
echo "  CÀI ĐẶT BỘ LỒNG TIẾNG GIỌNG THẦY OFFLINE (PHƯƠNG ÁN 3B - macOS)"
echo "=================================================================="
echo "Thư mục dự án: $SCRIPT_DIR"

# 1. Sao lưu sẵn 2 bản thu âm giọng Thầy vào data/voice_samples/ (nếu có)
mkdir -p "$SCRIPT_DIR/data/voice_samples"
UPLOAD_1="/Users/bachanhtu/.gemini/antigravity/brain/e53b5d2b-8799-4c57-9d27-31a6f0c720c2/.user_uploaded/uploaded_media_0_1796528087957.m4a"
UPLOAD_2="/Users/bachanhtu/.gemini/antigravity/brain/e53b5d2b-8799-4c57-9d27-31a6f0c720c2/.user_uploaded/uploaded_media_1_1796528087957.m4a"

if [[ -f "$UPLOAD_1" && ! -f "$SCRIPT_DIR/data/voice_samples/thay_mau_1.m4a" ]]; then
  cp "$UPLOAD_1" "$SCRIPT_DIR/data/voice_samples/thay_mau_1.m4a"
  echo "✓ Đã lưu mẫu giọng 1 (17s) -> data/voice_samples/thay_mau_1.m4a"
fi
if [[ -f "$UPLOAD_2" && ! -f "$SCRIPT_DIR/data/voice_samples/thay_mau_2.m4a" ]]; then
  cp "$UPLOAD_2" "$SCRIPT_DIR/data/voice_samples/thay_mau_2.m4a"
  echo "✓ Đã lưu mẫu giọng 2 (23s) -> data/voice_samples/thay_mau_2.m4a"
fi

# 2. Kiểm tra espeak / espeak-ng (bắt buộc cho VieNeu-TTS trên macOS)
if ! command -v espeak-ng >/dev/null 2>&1 && ! command -v espeak >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "-> Đang cài espeak-ng qua Homebrew..."
    brew install espeak-ng || brew install espeak || true
  else
    echo "⚠ Lưu ý: Chưa thấy espeak-ng hoặc Homebrew. Nếu bước đọc gặp lỗi phonemizer, hãy cài: brew install espeak-ng"
  fi
else
  echo "✓ Đã có espeak/espeak-ng."
fi

# 3. Chọn phiên bản Python 3.10–3.12 phù hợp cho môi trường ảo .venv_voice
PY_BIN=""
for cand in python3.12 python3.11 python3.10 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    PY_BIN="$(command -v "$cand")"
    break
  fi
done

if [[ -z "$PY_BIN" ]]; then
  echo "❌ Không tìm thấy Python 3. Vui lòng cài Python 3.11 hoặc 3.12 trước."
  exit 1
fi

echo "-> Sử dụng Python: $PY_BIN ($($PY_BIN --version))"

if [[ ! -d "$SCRIPT_DIR/.venv_voice" ]]; then
  echo "-> Đang tạo môi trường ảo riêng .venv_voice..."
  "$PY_BIN" -m venv "$SCRIPT_DIR/.venv_voice"
fi

VENV_PY="$SCRIPT_DIR/.venv_voice/bin/python"
VENV_PIP="$SCRIPT_DIR/.venv_voice/bin/pip"

echo "-> Cập nhật pip & wheel..."
"$VENV_PIP" install --upgrade pip setuptools wheel

echo "-> Đang cài đặt VieNeu-TTS & soundfile (nhân bản giọng tiếng Việt Offline)..."
"$VENV_PIP" install --upgrade vieneu soundfile

if [[ "$INSTALL_F5" -eq 1 ]]; then
  echo "-> Đang cài đặt thêm F5-TTS-Vietnamese & huggingface_hub..."
  "$VENV_PIP" install --upgrade f5-tts huggingface_hub
fi

echo ""
echo "-> Kiểm tra trạng thái môi trường 3B..."
python3 "$SCRIPT_DIR/voice_cloner.py" --check

echo ""
echo "=================================================================="
echo "  ✓ CÀI ĐẶT HOÀN TẤT!"
echo "  Bước tiếp theo:"
echo "    1. Chạy lại máy chủ: python3 server.py"
echo "    2. Mở web -> Tab 1. Lý thuyết -> Bài giảng tương tác"
echo "       (hoặc Quản trị -> Biên soạn nội dung -> Bài giảng tương tác)"
echo "    3. Chọn file PowerPoint từ thư mục 'GIÁO ÁN ĐIỆN TỬ' và bấm"
echo "       '🎙 Lồng tiếng toàn bài (Giọng Thầy 3B)'!"
echo "=================================================================="
