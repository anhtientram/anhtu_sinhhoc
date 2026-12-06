#!/usr/bin/env bash
# ==============================================================================
# Cài đặt 1 chạm Bộ Lồng tiếng Giọng Thầy Offline trên macOS (Phương án 3B)
# Dành cho Web App Giảng dạy Sinh học 12 (CT GDPT 2018)
#
# - Tự động tải Python 3.12 độc lập bằng `uv` nếu máy chỉ có Python 3.9 mặc định
#   của macOS (KHÔNG cần sudo, KHÔNG cần Xcode, KHÔNG cần Homebrew!).
# - Tự cài kèm `espeakng-loader` (tích hợp sẵn espeak-ng cho macOS Intel & Apple Silicon).
#
# Cách dùng:
#   bash setup_voice_3b.sh          -> Cài VieNeu-TTS (nhẹ, nhanh, khuyến nghị cho macOS)
#   bash setup_voice_3b.sh --f5     -> Cài thêm F5-TTS-Vietnamese (chất lượng phòng thu)
# ==============================================================================
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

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

# 2. Kiểm tra Python >= 3.10 (VieNeu-TTS yêu cầu Python >= 3.10, khuyến nghị 3.12)
is_py310_plus() {
  local py="$1"
  [[ -x "$py" ]] || return 1
  "$py" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1
}

PY_BIN=""
for cand in \
  python3.12 python3.11 python3.10 \
  /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3.10 \
  /usr/local/bin/python3.12 /usr/local/bin/python3.11 /usr/local/bin/python3.10 \
  /Library/Frameworks/Python.framework/Versions/3.12/bin/python3 \
  /Library/Frameworks/Python.framework/Versions/3.11/bin/python3 \
  /Library/Frameworks/Python.framework/Versions/3.10/bin/python3 \
  python3; do
  resolved="$(command -v "$cand" 2>/dev/null || echo "$cand")"
  if is_py310_plus "$resolved"; then
    PY_BIN="$resolved"
    break
  fi
done

USE_UV=0
if command -v uv >/dev/null 2>&1; then
  USE_UV=1
fi

# Nếu máy chưa có Python >= 3.10 (ví dụ macOS chỉ có sẵn /usr/bin/python3 = 3.9.6)
# -> Tự động cài `uv` (không cần sudo/Homebrew) để tải sẵn Python 3.12 độc lập!
if [[ -z "$PY_BIN" ]]; then
  echo "-> Máy hiện chỉ có Python 3.9 mặc định của macOS (VieNeu-TTS cần Python >= 3.10)."
  if [[ "$USE_UV" -eq 0 ]]; then
    echo "-> Đang tự động cài công cụ 'uv' để tải Python 3.12 độc lập (chỉ ~5 giây, không cần mật khẩu/Homebrew)..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    if command -v uv >/dev/null 2>&1; then
      USE_UV=1
    else
      echo "❌ Không tải được 'uv'. Thầy có thể tải Python 3.12 tại https://www.python.org/downloads/macos/ rồi chạy lại lệnh này."
      exit 1
    fi
  fi
fi

# 3. Nếu .venv_voice cũ dùng Python < 3.10 thì xoá tạo mới sạch sẽ bằng Python 3.12
if [[ -d "$SCRIPT_DIR/.venv_voice" ]]; then
  if ! is_py310_plus "$SCRIPT_DIR/.venv_voice/bin/python"; then
    echo "-> Phát hiện .venv_voice cũ dùng Python < 3.10, đang tạo mới bằng Python 3.12..."
    rm -rf "$SCRIPT_DIR/.venv_voice"
  fi
fi

if [[ "$USE_UV" -eq 1 ]]; then
  echo "-> Tạo môi trường .venv_voice chuẩn Python 3.12 bằng uv..."
  if [[ ! -d "$SCRIPT_DIR/.venv_voice" ]]; then
    uv venv --python 3.12 --seed "$SCRIPT_DIR/.venv_voice"
  fi
  VENV_PY="$SCRIPT_DIR/.venv_voice/bin/python"
  echo "✓ Python trong .venv_voice: $($VENV_PY --version)"
  echo "-> Đang cài đặt Edge-TTS (giọng Việt chuẩn đồng nhất), VieNeu-TTS, soundfile & espeakng-loader..."
  uv pip install --python "$VENV_PY" --upgrade edge-tts vieneu soundfile espeakng-loader
  if [[ "$INSTALL_F5" -eq 1 ]]; then
    echo "-> Đang cài đặt thêm F5-TTS-Vietnamese & huggingface_hub..."
    uv pip install --python "$VENV_PY" --upgrade f5-tts huggingface_hub
  fi
else
  echo "-> Sử dụng Python hệ thống: $PY_BIN ($($PY_BIN --version))"
  if [[ ! -d "$SCRIPT_DIR/.venv_voice" ]]; then
    "$PY_BIN" -m venv "$SCRIPT_DIR/.venv_voice"
  fi
  VENV_PY="$SCRIPT_DIR/.venv_voice/bin/python"
  VENV_PIP="$SCRIPT_DIR/.venv_voice/bin/pip"
  echo "-> Cập nhật pip & wheel..."
  "$VENV_PIP" install --upgrade pip setuptools wheel
  echo "-> Đang cài đặt Edge-TTS (giọng Việt chuẩn đồng nhất), VieNeu-TTS, soundfile & espeakng-loader..."
  "$VENV_PIP" install --upgrade edge-tts vieneu soundfile espeakng-loader
  if [[ "$INSTALL_F5" -eq 1 ]]; then
    echo "-> Đang cài đặt thêm F5-TTS-Vietnamese & huggingface_hub..."
    "$VENV_PIP" install --upgrade f5-tts huggingface_hub
  fi
fi

# 4. Nếu có sẵn Homebrew và chưa có espeak-ng hệ thống, cài bổ sung (không bắt buộc vì đã có espeakng-loader)
if ! command -v espeak-ng >/dev/null 2>&1 && ! command -v espeak >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "-> Cài thêm espeak-ng qua Homebrew (tăng độ ổn định)..."
    brew install espeak-ng >/dev/null 2>&1 || true
  fi
fi

echo ""
echo "-> Kiểm tra trạng thái môi trường 3B..."
python3 "$SCRIPT_DIR/voice_cloner.py" --check

echo ""
echo "=================================================================="
echo "  ✓ CÀI ĐẶT PHƯƠNG ÁN 3B HOÀN TẤT!"
echo "  Bước tiếp theo:"
echo "    1. Chạy lại máy chủ: python3 server.py"
echo "    2. Mở web (Cmd+Shift+R) -> Tab 1. Lý thuyết -> Bài giảng tương tác"
echo "    3. Chọn file PowerPoint từ thư mục 'GIÁO ÁN ĐIỆN TỬ' và bấm"
echo "       '🎙 Lồng tiếng toàn bài (Giọng Thầy 3B)'!"
echo "=================================================================="
