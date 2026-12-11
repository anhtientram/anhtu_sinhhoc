// Bảo vệ nội dung bài giảng, chống sao chép & khoá F12/DevTools
// (Chỉ Quản trị viên ở chế độ quản trị bình thường mới được miễn trừ)

import { registerApiRequestGuard } from "./api.js";

let _isAdmin = false;
let _isAuthenticated = false;
let _initialized = false;
let _toastFn = null;
let _lastWarnAt = 0;
let _devtoolsTimer = null;
let _devtoolsLocked = false;
let _blockedBeforeContentLoad = false;
let _consecutiveDebuggerHits = 0;
let _mutationObserver = null;
let _resizeTimer = null;
let _autoReloading = false;
const _listeners = new Set();

function isEditableTarget(el) {
  if (!el || typeof el.closest !== "function") return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(el.closest('[contenteditable="true"]'));
}

function warnBlocked(msg) {
  if (typeof _toastFn !== "function") return;
  const now = Date.now();
  if (now - _lastWarnAt < 3000) return;
  _lastWarnAt = now;
  _toastFn(msg, "info");
}

/** Detects docked DevTools panels from outer/inner window size diffs while ignoring display scaling and proportional browser zoom. */
export function detectDockedDevtoolsGeometry(metrics) {
  if (!metrics) return false;
  const outerW = Number(metrics.outerWidth) || 0;
  const innerW = Number(metrics.innerWidth) || 0;
  const outerH = Number(metrics.outerHeight) || 0;
  const innerH = Number(metrics.innerHeight) || 0;
  if (!outerW || !innerW || !outerH || !innerH) return false;

  const widthDiff = outerW - innerW;
  const heightDiff = outerH - innerH;
  const wRatio = outerW / innerW;
  const hRatio = Math.max(0, outerH - 110) / innerH;
  const isProportionalZoom = wRatio > 1.08 && hRatio > 1.08 && Math.abs(wRatio - hRatio) < 0.2;
  if (isProportionalZoom) return false;

  const dockedSide = widthDiff > 240 && heightDiff < 210 && innerW > 240;
  const dockedBottom = heightDiff > 250 && widthDiff < 140 && innerH > 240;
  return dockedSide || dockedBottom;
}

/** Detects mobile in-page web inspectors such as Eruda or vConsole. */
export function detectMobileWebInspector(
  win = typeof window !== "undefined" ? window : undefined,
  doc = typeof document !== "undefined" ? document : undefined
) {
  try {
    if (win?.eruda || win?.vConsole || win?.__ERUDA__) {
      return true;
    }
    if (doc?.getElementById?.("eruda") || doc?.getElementById?.("__vconsole")) {
      return true;
    }
  } catch {}
  return false;
}

/** Measures execution pause caused by a dynamic debugger statement when DevTools is attached. */
function probeDebuggerTrap() {
  try {
    const t0 = performance.now();
    (function () {}).constructor("debugger")();
    const dt = performance.now() - t0;
    if (dt > 180) {
      _consecutiveDebuggerHits = 2;
      return true;
    }
    if (dt > 120) {
      _consecutiveDebuggerHits += 1;
      return _consecutiveDebuggerHits >= 2;
    }
    _consecutiveDebuggerHits = 0;
    return false;
  } catch {
    return false;
  }
}

function disconnectMutationObserver() {
  if (_mutationObserver) {
    try {
      _mutationObserver.disconnect();
    } catch {}
    _mutationObserver = null;
  }
}

function ensureDevtoolsOverlay(show) {
  if (typeof document === "undefined") return;
  const existing = document.getElementById("sh12-devtools-blocker");
  if (!show || _isAdmin) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;

  const overlay = document.createElement("div");
  overlay.id = "sh12-devtools-blocker";
  overlay.className = "sh12-devtools-blocker";
  overlay.innerHTML = `
    <div class="sh12-devtools-card" role="alertdialog" aria-modal="true">
      <div class="sh12-devtools-icon">🔒</div>
      <h3>Nội dung được bảo vệ bản quyền</h3>
      <p>Hệ thống phát hiện công cụ nhà phát triển (F12 / DevTools) đang được mở (kể cả khi mở sẵn trước khi vào web). Vui lòng đóng hoàn toàn cửa sổ F12 để tiếp tục học tập. Chỉ Quản trị viên mới được phép mở kiểm tra mã nguồn.</p>
      <button type="button" class="sh12-devtools-reload-btn" id="sh12-devtools-reload-btn">Tôi đã đóng F12 — Tải lại trang</button>
      <div class="sh12-devtools-status" id="sh12-devtools-status" aria-live="polite"></div>
    </div>
  `;

  const reloadBtn = overlay.querySelector("#sh12-devtools-reload-btn");
  const statusEl = overlay.querySelector("#sh12-devtools-status");
  reloadBtn?.addEventListener("click", () => {
    const stillOpen =
      (!isMobileOrTouchDevice() && detectDockedDevtoolsGeometry(window)) ||
      detectMobileWebInspector() ||
      probeDebuggerTrap();
    if (stillOpen) {
      if (statusEl) {
        statusEl.textContent = "DevTools vẫn đang mở — vui lòng đóng hẳn cửa sổ F12 rồi thử lại.";
      }
      return;
    }
    _autoReloading = true;
    window.location.reload();
  });

  document.body.appendChild(overlay);
}

function attachLockObserver() {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.body) {
    return;
  }
  disconnectMutationObserver();

  const repairLock = () => {
    if (!_devtoolsLocked || _isAdmin) return;
    const ov = document.getElementById("sh12-devtools-blocker");
    const isHidden =
      !ov ||
      ov.hidden ||
      ov.style.display === "none" ||
      ov.style.visibility === "hidden" ||
      ov.style.opacity === "0";
    const missingClass = !document.body.classList.contains("sh12-devtools-locked");
    if (!isHidden && !missingClass) return;

    disconnectMutationObserver();
    _blockedBeforeContentLoad = true;
    const appEl = document.getElementById("app");
    if (appEl) appEl.innerHTML = "";
    document.body.classList.add("sh12-devtools-locked");
    if (ov && isHidden) {
      ov.remove();
    }
    ensureDevtoolsOverlay(true);
    attachLockObserver();
  };

  _mutationObserver = new MutationObserver(repairLock);
  _mutationObserver.observe(document.body, {
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const overlay = document.getElementById("sh12-devtools-blocker");
  if (overlay) {
    _mutationObserver.observe(overlay, {
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    });
  }
}

function notifyDevtoolsListeners(detail) {
  _listeners.forEach((cb) => {
    try {
      cb(detail);
    } catch {}
  });
}

function setDevtoolsLocked(locked, { beforeContentLoad = false, reason = "" } = {}) {
  if (typeof document === "undefined") return;
  if (locked && !_isAdmin) {
    const newlyLocked = !_devtoolsLocked;
    _devtoolsLocked = true;
    if (beforeContentLoad) {
      _blockedBeforeContentLoad = true;
    }
    disconnectMutationObserver();
    document.body.classList.add("sh12-devtools-locked");
    if (beforeContentLoad) {
      const appEl = document.getElementById("app");
      if (appEl) appEl.innerHTML = "";
    }
    ensureDevtoolsOverlay(true);
    attachLockObserver();
    if (newlyLocked || reason) {
      notifyDevtoolsListeners({ reason, beforeContentLoad: _blockedBeforeContentLoad });
    }
    return;
  }

  _devtoolsLocked = false;
  _blockedBeforeContentLoad = false;
  _consecutiveDebuggerHits = 0;
  disconnectMutationObserver();
  document.body?.classList.remove("sh12-devtools-locked");
  ensureDevtoolsOverlay(false);
}

function isMobileOrTouchDevice() {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = String(navigator.userAgent || "");
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua)) {
    return true;
  }
  // iPadOS Safari giả dạng MacIntel nhưng có cảm ứng đa điểm
  if (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1) {
    return true;
  }
  try {
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return true;
    if (window.matchMedia && window.matchMedia("(hover: none)").matches) return true;
  } catch {}
  return false;
}

function checkDevtoolsOpen({ immediate = false, beforeContentLoad = false } = {}) {
  if (_isAdmin || !_isAuthenticated || typeof window === "undefined" || typeof document === "undefined") {
    setDevtoolsLocked(false);
    return false;
  }
  // Không bao giờ chặn màn hình đăng nhập (tránh khoá chính Quản trị viên trước khi đăng nhập)
  if (document.querySelector(".login-page, .login-card, #login-form")) {
    setDevtoolsLocked(false);
    return false;
  }
  if (!immediate && document.visibilityState !== "visible") {
    return _devtoolsLocked;
  }

  // Trên điện thoại/máy tính bảng bỏ qua đo chênh lệch kích thước cửa sổ (bàn phím ảo / thanh địa chỉ Safari),
  // nhưng vẫn kiểm tra bộ inspect mobile (Eruda/vConsole) và debugger trap (bắt cả giả lập mobile & USB inspect).
  const isTouch = isMobileOrTouchDevice();
  const byGeometry = isTouch ? false : detectDockedDevtoolsGeometry(window);
  const byMobileInspector = detectMobileWebInspector();
  const byDebugger = probeDebuggerTrap();
  const opened = byGeometry || byMobileInspector || byDebugger;

  if (opened) {
    setDevtoolsLocked(true, {
      beforeContentLoad,
      reason: byDebugger ? "debugger" : byMobileInspector ? "mobile_inspector" : "geometry",
    });
    return true;
  }

  if (_devtoolsLocked && _blockedBeforeContentLoad) {
    if (!_autoReloading) {
      _autoReloading = true;
      window.location.reload();
    }
    return true;
  }

  setDevtoolsLocked(false);
  return false;
}

function syncBodyProtection() {
  if (typeof document === "undefined") return;
  if (_isAdmin) {
    document.body.classList.remove("sh12-protected");
    setDevtoolsLocked(false);
    if (_devtoolsTimer) {
      clearInterval(_devtoolsTimer);
      _devtoolsTimer = null;
    }
    return;
  }
  document.body.classList.add("sh12-protected");
  if (!_isAuthenticated) {
    setDevtoolsLocked(false);
    if (_devtoolsTimer) {
      clearInterval(_devtoolsTimer);
      _devtoolsTimer = null;
    }
    return;
  }
  if (!_devtoolsTimer && typeof window !== "undefined") {
    _devtoolsTimer = setInterval(() => checkDevtoolsOpen(), 800);
  }
  checkDevtoolsOpen();
}

export function setContentGuardAdmin(isAdminUnrestricted, options = {}) {
  _isAdmin = Boolean(isAdminUnrestricted);
  if (typeof options?.authenticated === "boolean") {
    _isAuthenticated = options.authenticated;
  }
  syncBodyProtection();
}

/** Runs an immediate DevTools check before loading protected content and clears the shell if open. */
export function enforcePreloadDevtoolsGuard() {
  if (_devtoolsLocked && !_isAdmin && _isAuthenticated) {
    setDevtoolsLocked(true, { beforeContentLoad: true });
    return true;
  }
  return checkDevtoolsOpen({ immediate: true, beforeContentLoad: true });
}

export function isDevtoolsBlocked() {
  return _devtoolsLocked;
}

export function subscribeDevtoolsDetected(fn) {
  if (typeof fn !== "function") return () => {};
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

export function initContentGuard(showToast) {
  _toastFn = showToast;
  if (_initialized || typeof document === "undefined") {
    syncBodyProtection();
    return;
  }
  _initialized = true;

  registerApiRequestGuard((path) => {
    if (_isAdmin || !_isAuthenticated) return false;
    const rawPath = String(path || "");
    if (/^\/api\/auth\/(login|me|logout|change-password|first-login-setup)\b/.test(rawPath)) {
      return false;
    }
    if (/\/proctor-event\b/.test(rawPath)) {
      return false;
    }
    if (_devtoolsLocked) {
      return "Vui lòng đóng F12 / DevTools để tải nội dung bài học.";
    }
    if (detectMobileWebInspector()) {
      setDevtoolsLocked(true, { reason: "mobile_inspector" });
      return "Vui lòng đóng công cụ Inspect / DevTools để tải nội dung bài học.";
    }
    if (!isMobileOrTouchDevice() && typeof window !== "undefined" && detectDockedDevtoolsGeometry(window)) {
      setDevtoolsLocked(true, { reason: "geometry" });
      return "Vui lòng đóng F12 / DevTools để tải nội dung bài học.";
    }
    return false;
  });

  if (typeof window !== "undefined") {
    window.addEventListener("resize", () => {
      if (_isAdmin || !_isAuthenticated) return;
      if (_resizeTimer) clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(() => {
        _resizeTimer = null;
        checkDevtoolsOpen();
      }, 150);
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (_isAdmin || !_isAuthenticated) return;
    if (document.visibilityState === "visible") {
      checkDevtoolsOpen();
    }
  });

  document.addEventListener(
    "contextmenu",
    (e) => {
      if (_isAdmin) return;
      e.preventDefault();
      warnBlocked("Chuột phải đã bị khoá để bảo vệ nội dung bài giảng.");
    },
    true
  );

  const handleClipboardBlock = (e) => {
    if (_isAdmin) return;
    e.preventDefault();
    try {
      e.clipboardData?.setData("text/plain", "");
    } catch {}
    warnBlocked("Nội dung được bảo vệ bản quyền — chỉ Quản trị viên mới được sao chép.");
  };

  document.addEventListener("copy", handleClipboardBlock, true);
  document.addEventListener("cut", handleClipboardBlock, true);

  document.addEventListener(
    "selectstart",
    (e) => {
      if (_isAdmin) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
    },
    true
  );

  document.addEventListener(
    "dragstart",
    (e) => {
      if (_isAdmin) return;
      e.preventDefault();
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (_isAdmin) return;
      const k = String(e.key || "").toLowerCase();
      const mod = Boolean(e.ctrlKey || e.metaKey);

      const isF12 = e.key === "F12" || e.keyCode === 123;
      const isDevTools =
        (mod && e.shiftKey && (k === "i" || k === "j" || k === "c" || k === "k")) ||
        (Boolean(e.metaKey && e.altKey) && (k === "i" || k === "j" || k === "c" || k === "u"));
      const isSourceSavePrint = mod && (k === "u" || k === "s" || k === "p");
      const isCopy = mod && k === "c";
      const isCutOrSelectAll = mod && (k === "a" || k === "x") && !isEditableTarget(e.target);

      if (isF12 || isDevTools || isSourceSavePrint || isCopy || isCutOrSelectAll) {
        e.preventDefault();
        e.stopPropagation();
        warnBlocked("Chỉ Quản trị viên mới được phép sử dụng phím tắt này.");
      }
    },
    true
  );

  syncBodyProtection();
}
