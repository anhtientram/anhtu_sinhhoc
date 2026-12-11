// Phân hệ 3: HỆ THỐNG ÔN TẬP KIỂM SOÁT CHẶT (Tỷ lệ 5:3:2, Đồng hồ đếm ngược, Khóa đề mới, Khôi phục phiên)
// 4 hình thức chuẩn:
// - 3.1 Trắc nghiệm 4 đáp án (theo từng bài): 20 câu / 15 phút / thang 10 | 40 câu / 30 phút / thang 10
// - 3.2 Trắc nghiệm Đúng/Sai (toàn chủ đề): 4 câu / 20 phút / thang 10
// - 3.3 Trả lời ngắn (toàn chủ đề): 10 câu / 20 phút / thang 10
// - 3.4 Đề ôn tập tổng hợp (toàn chủ đề): 18 MCQ + 4 Đ/S + 6 TLN = 28 câu / 50 phút / thang 10

import { api, clientCache, formatDateTimeVN, formatDuration, withBase } from "./api.js";
import { resolveTopicImageUrl } from "./brand.js?v=20261129-v24";
import { isDevtoolsBlocked, subscribeDevtoolsDetected } from "./content_guard.js?v=20261211-v50";
import { escapeHtml, formatBioHtml } from "./format.js";
import { renderBadgePillHtml, showBadgeCelebrationPopup } from "./honor_board.js?v=20261129-v29";

let _activeReviewTimer = null;
let _proctorCleanupFn = null;
let _examHeartbeatTimer = null;
let _examBackupSaveTimer = null;

export function stopControlledReviewTimer() {
  if (_activeReviewTimer) {
    clearInterval(_activeReviewTimer);
    _activeReviewTimer = null;
  }
  if (_examHeartbeatTimer) {
    clearInterval(_examHeartbeatTimer);
    _examHeartbeatTimer = null;
  }
  if (_examBackupSaveTimer) {
    clearInterval(_examBackupSaveTimer);
    _examBackupSaveTimer = null;
  }
  if (typeof _proctorCleanupFn === "function") {
    try {
      _proctorCleanupFn();
    } catch {}
    _proctorCleanupFn = null;
  }
}

const LOCAL_DRAFT_PREFIX = "sh12_exam_draft:";

function saveLocalExamDraft(sessionUid, answers) {
  if (!sessionUid || !answers) return;
  try {
    localStorage.setItem(LOCAL_DRAFT_PREFIX + sessionUid, JSON.stringify({ ts: Date.now(), answers }));
  } catch {}
}

function loadLocalExamDraft(sessionUid) {
  if (!sessionUid) return null;
  try {
    const raw = localStorage.getItem(LOCAL_DRAFT_PREFIX + sessionUid);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.answers || null;
  } catch {
    return null;
  }
}

function clearLocalExamDraft(sessionUid) {
  if (!sessionUid) return;
  try {
    localStorage.removeItem(LOCAL_DRAFT_PREFIX + sessionUid);
  } catch {}
}

function fmtNowClock() {
  try {
    return new Date().toLocaleTimeString("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return new Date().toLocaleTimeString();
  }
}

function isMobileOrTouchDevice() {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = String(navigator.userAgent || "");
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua)) return true;
  if (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1) return true;
  return false;
}

function buildWatermarkDataUri(labelText) {
  const safe = String(labelText || "SINH HOC 12")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="190" viewBox="0 0 320 190"><g transform="rotate(-24 160 95)"><text x="160" y="88" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="13" font-weight="700" fill="rgba(15,118,110,0.095)">${safe}</text><text x="160" y="108" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="10.5" font-weight="600" fill="rgba(15,23,42,0.075)">KIEM TRA LAY DIEM · SINH HOC 12</text></g></svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

function requestExamFullscreenSafe() {
  try {
    if (typeof document === "undefined" || isMobileOrTouchDevice()) return;
    if (!document.fullscreenEnabled || document.fullscreenElement) return;
    const p = document.documentElement.requestFullscreen?.();
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch {}
}

function exitExamFullscreenSafe() {
  try {
    if (typeof document !== "undefined" && document.fullscreenElement) {
      const p = document.exitFullscreen?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  } catch {}
}

const LEVEL_META = {
  nhan_biet: { label: "Nhận biết", cls: "pill-muted" },
  thong_hieu: { label: "Thông hiểu", cls: "pill-primary" },
  van_dung: { label: "Vận dụng", cls: "pill-amber" },
  unclassified: { label: "Chuẩn đề thi", cls: "pill-muted" },
};

const SUBMIT_TYPE_VI = {
  normal: "Đã nộp bài bình thường",
  auto_timeout: "Hết giờ · Tự động thu bài",
  auto_violation: "Tự động thu bài do vượt ngưỡng vi phạm",
  teacher_forced: "Giáo viên cưỡng chế thu bài",
};

const SCORING_POLICY_VI = {
  highest: "Điểm cao nhất",
  latest: "Điểm lần cuối",
  first: "Điểm lần đầu",
  average: "Điểm trung bình các lượt hợp lệ",
  manual: "Giáo viên chọn lượt chính thức",
};

const MODE_LABELS = {
  mcq: "3.1 Trắc nghiệm 4 đáp án",
  true_false: "3.2 Trắc nghiệm Đúng / Sai",
  short_answer: "3.3 Trả lời ngắn",
  combined: "3.4 Đề ôn tập tổng hợp",
};

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtVNScore(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "").replace(".", ",");
}

function sanitizeShortInput(raw) {
  let s = String(raw || "").replace(/\./g, ",").replace(/[^0-9,\-]/g, "");
  if (s.includes("-")) {
    const neg = s.startsWith("-");
    s = (neg ? "-" : "") + s.replace(/-/g, "");
  }
  const firstComma = s.indexOf(",");
  if (firstComma >= 0) {
    s = s.slice(0, firstComma + 1) + s.slice(firstComma + 1).replace(/,/g, "");
  }
  return s.slice(0, 6);
}

function renderMedia(q) {
  let html = "";
  if (q.images && q.images.length) {
    const sizes = Array.isArray(q.image_sizes) ? q.image_sizes : [];
    const hasCustomLayout = sizes.some((s) => s && s.width);
    html += `
      <div class="q-media-images${hasCustomLayout ? " has-custom-size" : ""}" style="display:flex;gap:12px;flex-wrap:wrap;margin:10px 0;">
        ${q.images
          .map((src, idx) => {
            const sz = sizes[idx];
            if (sz && sz.width) {
              const w = Math.max(120, Math.min(760, Number(sz.width) || 380));
              const align = sz.align === "center" || sz.align === "right" ? sz.align : "left";
              const alignStyle =
                align === "center"
                  ? "margin:0 auto;"
                  : align === "right"
                  ? "margin:0 0 0 auto;"
                  : "margin:0;";
              return `
                <div class="q-media-img-row is-align-${align}" style="width:100%;display:flex;">
                  <figure class="lesson-hero-figure q-media-fig" style="${alignStyle}width:${w}px;max-width:100%;">
                    <img src="${withBase(src)}" alt="Hình minh họa câu hỏi" loading="lazy" style="width:100%;height:auto;max-height:none;" />
                  </figure>
                </div>
              `;
            }
            return `
              <figure class="lesson-hero-figure" style="margin:0;max-width:440px;">
                <img src="${withBase(src)}" alt="Hình minh họa câu hỏi" loading="lazy" style="max-height:280px;" />
              </figure>
            `;
          })
          .join("")}
      </div>
    `;
  }
  if (q.tables && q.tables.length) {
    const mergesAll = Array.isArray(q.table_merges) ? q.table_merges : [];
    html += q.tables
      .map((rows, tIdx) => {
        if (!Array.isArray(rows) || !rows.length) return "";
        const rowCount = rows.length;
        const colCount = Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));
        const rawM = Array.isArray(mergesAll[tIdx]) ? mergesAll[tIdx] : [];
        const masterMap = new Map();
        const coveredSet = new Set();
        const cleanMerges = [];
        for (const m of rawM) {
          if (!m || typeof m !== "object") continue;
          const r = Number(m.r);
          const c = Number(m.c);
          const rs = Math.max(1, Math.min(Number(m.rs) || 1, rowCount - r));
          const cs = Math.max(1, Math.min(Number(m.cs) || 1, colCount - c));
          if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rowCount || c >= colCount) continue;
          if (rs === 1 && cs === 1) continue;
          let ov = false;
          for (let rr = r; rr < r + rs && !ov; rr++) {
            for (let cc = c; cc < c + cs; cc++) {
              if (coveredSet.has(`${rr}:${cc}`) || masterMap.has(`${rr}:${cc}`)) {
                ov = true;
                break;
              }
            }
          }
          if (ov) continue;
          const item = { r, c, rs, cs };
          cleanMerges.push(item);
          masterMap.set(`${r}:${c}`, item);
          for (let rr = r; rr < r + rs; rr++) {
            for (let cc = c; cc < c + cs; cc++) {
              if (rr !== r || cc !== c) coveredSet.add(`${rr}:${cc}`);
            }
          }
        }
        if (!cleanMerges.length) {
          const [hdr, ...body] = rows;
          return `
            <div class="data-table-wrap" style="margin:10px 0;">
              <table class="data-table">
                <thead><tr>${hdr.map((c) => `<th>${formatBioHtml(c)}</th>`).join("")}</tr></thead>
                <tbody>
                  ${body.map((r) => `<tr>${r.map((c) => `<td>${formatBioHtml(c)}</td>`).join("")}</tr>`).join("")}
                </tbody>
              </table>
            </div>
          `;
        }
        const hasHeaderRowSpan = cleanMerges.some((m) => m.r === 0 && m.rs > 1);
        const renderCells = (r, rIdx, forceTh = false) => {
          const out = [];
          for (let cIdx = 0; cIdx < colCount; cIdx++) {
            const key = `${rIdx}:${cIdx}`;
            if (coveredSet.has(key)) continue;
            const m = masterMap.get(key);
            const attrs = [];
            if (m && m.rs > 1) attrs.push(`rowspan="${m.rs}"`);
            if (m && m.cs > 1) attrs.push(`colspan="${m.cs}"`);
            const isTh = forceTh || rIdx === 0;
            const tag = isTh ? "th" : "td";
            const cls = isTh && hasHeaderRowSpan ? ` class="q-tbl-hdr-cell"` : "";
            const val = Array.isArray(r) && cIdx < r.length ? r[cIdx] : "";
            out.push(`<${tag}${cls}${attrs.length ? " " + attrs.join(" ") : ""}>${formatBioHtml(val)}</${tag}>`);
          }
          return out.join("");
        };
        if (hasHeaderRowSpan) {
          return `
            <div class="data-table-wrap" style="margin:10px 0;">
              <table class="data-table has-merged-cells">
                <tbody>
                  ${rows.map((r, rIdx) => `<tr class="${rIdx === 0 ? "q-tbl-hdr-row" : ""}">${renderCells(r, rIdx, rIdx === 0)}</tr>`).join("")}
                </tbody>
              </table>
            </div>
          `;
        }
        return `
          <div class="data-table-wrap" style="margin:10px 0;">
            <table class="data-table has-merged-cells">
              <thead><tr>${renderCells(rows[0], 0, true)}</tr></thead>
              <tbody>
                ${rows.slice(1).map((r, i) => `<tr>${renderCells(r, i + 1, false)}</tr>`).join("")}
              </tbody>
            </table>
          </div>
        `;
      })
      .join("");
  }
  return html;
}

export function mountControlledReviewSection(container, topic, user, showToast, opts = {}) {
  stopControlledReviewTimer();
  const lessons = topic.lessons || [];
  const review = topic.review || { mcq: [], true_false: [], short_answer: [] };

  const st = {
    loading: true,
    starting: false,
    submitting: false,
    selectedMode: "mcq", // 'mcq' | 'true_false' | 'short_answer' | 'combined'
    selectedLessonId: lessons[0]?.id || "",
    mcqCount: 20, // 20 | 40
    session: null, // active or just-submitted session object from server
    foreignActiveSession: null, // nếu học sinh đang có bài dở ở chủ đề khác
    remainingSeconds: 0,
    recentAttempts: [],
    gradedExams: [], // danh sách Phòng Kiểm tra lấy điểm được phân quyền cho học sinh
    myGradedHistory: [], // lịch sử làm bài kiểm tra lấy điểm của chính học sinh
    pinDrafts: {}, // { [examId]: pinString }
    saveStatus: "idle", // 'idle' | 'saving' | 'saved' | 'offline' | 'error'
    lastSavedAt: "",
    clockBarCollapsed: false,
    proctorOverlay: null, // { title, message, needFullscreen }
    proctorState: {
      violationCount: 0,
      totalAwaySeconds: 0,
      maxViolations: 3,
      maxAwaySeconds: 15,
      integrityStatus: "valid",
    },
  };

  function updateSaveStatusDom() {
    const el = container.querySelector("#rev-autosave-badge");
    if (!el) return;
    if (st.saveStatus === "saving") {
      el.className = "rev-autosave-pill is-saving";
      el.textContent = "⏳ Đang lưu...";
    } else if (st.saveStatus === "saved") {
      el.className = "rev-autosave-pill is-saved";
      el.textContent = `✓ Đã lưu lúc ${st.lastSavedAt || fmtNowClock()}`;
    } else if (st.saveStatus === "offline") {
      el.className = "rev-autosave-pill is-offline";
      el.textContent = "⚠️ Mất mạng — Đã lưu tạm trên máy";
    } else if (st.saveStatus === "error") {
      el.className = "rev-autosave-pill is-offline";
      el.textContent = "⚠️ Chưa đồng bộ — Đang thử lưu lại...";
    } else {
      el.className = "rev-autosave-pill";
      el.textContent = "💾 Tự động lưu đang bật";
    }
  }

  function handleExternalForceSubmit(serverSession, message = "") {
    if (!serverSession) return;
    stopControlledReviewTimer();
    exitExamFullscreenSafe();
    clearLocalExamDraft(serverSession.session_uid);
    st.session = serverSession;
    st.proctorOverlay = null;
    syncProctorStateFromSession(serverSession);
    clientCache.invalidateAttempts(topic.id);
    clientCache.invalidateTeacherData();
    const msg =
      message ||
      serverSession.forced_submit_reason ||
      (serverSession.submit_type === "teacher_forced"
        ? "Giáo viên đã thực hiện cưỡng chế thu bài cho phòng thi này. Toàn bộ câu trả lời đã được lưu và chấm điểm!"
        : "Bài làm đã được hệ thống tự động thu bài và khóa kết quả.");
    showToast(`⛔ ${msg}`, "error");
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  let saveTimer = null;
  let _awayStartMs = null;
  let _awayPendingType = "";
  let _lastCopyWarnMs = 0;
  let _lastSplitWarnMs = 0;
  let _isReportingViolation = false;
  const _tabUniqueId = `tab_${Math.random().toString(36).slice(2, 10)}`;

  function syncProctorStateFromSession(sess) {
    if (!sess) return;
    const pol = sess.proctor_policy || {};
    st.proctorState = {
      violationCount: Number(sess.violation_count || 0),
      totalAwaySeconds: Number(sess.total_away_seconds || 0),
      maxViolations: Number(pol.max_violations || 3),
      maxAwaySeconds: Number(pol.max_away_seconds || 15),
      integrityStatus: String(sess.integrity_status || "valid"),
    };
  }

  function updateProctorPillDom() {
    const p = st.proctorState;
    const isDanger = p.violationCount >= Math.max(1, p.maxViolations - 1) || p.totalAwaySeconds >= Math.max(3, p.maxAwaySeconds - 5);
    const isWarn = p.violationCount > 0 || p.totalAwaySeconds > 0;
    const tone = isDanger ? "is-danger" : isWarn ? "is-warn" : "is-ok";
    const pill = container.querySelector("#rev-proctor-live-pill");
    if (pill) {
      pill.className = `rev-proctor-pill ${tone}`;
      pill.innerHTML = `🛡 Giám sát: <strong>${p.violationCount}/${p.maxViolations}</strong> vi phạm · <strong>${p.totalAwaySeconds}s/${p.maxAwaySeconds}s</strong> rời trang`;
    }
    const miniPill = container.querySelector("#rev-proctor-mini-pill");
    if (miniPill) {
      miniPill.className = `exam-bar-mini-proctor ${tone}`;
      miniPill.textContent = `🛡 ${p.violationCount}/${p.maxViolations}`;
    }
  }

  function stopProctoringWatchdog() {
    if (typeof _proctorCleanupFn === "function") {
      try {
        _proctorCleanupFn();
      } catch {}
      _proctorCleanupFn = null;
    }
    _awayStartMs = null;
    _awayPendingType = "";
    st.proctorOverlay = null;
    opts.onGradedLockChange?.(null);
  }

  async function reportProctorViolation(eventType, awaySeconds = 0, detail = "", showWarningOverlay = false) {
    const sess = st.session;
    if (!sess || sess.status !== "in_progress" || sess.exam_mode !== "graded" || user?.role !== "student") return;
    if (_isReportingViolation && eventType !== "auto_submitted") return;
    _isReportingViolation = true;
    try {
      const res = await api.reportReviewProctorEvent(sess.session_uid, {
        event_type: eventType,
        away_seconds: Math.max(0, Math.round(awaySeconds || 0)),
        detail,
        client_ts: new Date().toISOString(),
        answers: sess.answers,
      });
      if (res) {
        st.proctorState.violationCount = Number(res.violation_count ?? st.proctorState.violationCount);
        st.proctorState.totalAwaySeconds = Number(res.total_away_seconds ?? st.proctorState.totalAwaySeconds);
        st.proctorState.integrityStatus = String(res.integrity_status || st.proctorState.integrityStatus);
        if (st.session) {
          st.session.violation_count = st.proctorState.violationCount;
          st.session.total_away_seconds = st.proctorState.totalAwaySeconds;
          st.session.integrity_status = st.proctorState.integrityStatus;
        }
        updateProctorPillDom();

        if (res.auto_submitted && res.session) {
          stopControlledReviewTimer();
          exitExamFullscreenSafe();
          st.session = res.session;
          st.proctorOverlay = null;
          clientCache.invalidateAttempts(topic.id);
          clientCache.invalidateTeacherData();
          showToast(
            `⛔ Hệ thống đã tự động thu bài do vi phạm quy chế kiểm tra (${res.forced_reason || "vượt ngưỡng cho phép"}).`,
            "error"
          );
          render();
          window.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }

        if (showWarningOverlay) {
          const pol = sess.proctor_policy || {};
          const limitAct = pol.proctor_rules?.limit_action || (pol.auto_submit_on_limit ? "auto_submit" : "flag");
          const policyNote =
            limitAct === "auto_submit"
              ? "Quy định phòng thi: Khi vượt ngưỡng cho phép, hệ thống sẽ TỰ ĐỘNG THU BÀI ngay lập tức!"
              : limitAct === "flag"
              ? "Quy định phòng thi: Vượt ngưỡng sẽ bị gắn cờ nghi vấn và gửi cảnh báo trực tiếp tới Giáo viên."
              : "Quy định phòng thi: Hệ thống ghi nhận lịch sử cảnh báo để Giáo viên theo dõi.";
          st.proctorOverlay = {
            title: "⚠️ CẢNH BÁO GIÁM SÁT PHÒNG KIỂM TRA",
            message: `${detail || "Hệ thống phát hiện bạn vừa rời khỏi màn hình làm bài."} Số lần cảnh báo: ${st.proctorState.violationCount}/${st.proctorState.maxViolations} lần · Tổng thời gian rời trang: ${st.proctorState.totalAwaySeconds}s/${st.proctorState.maxAwaySeconds}s. ${policyNote}`,
            needFullscreen: Boolean(pol.require_fullscreen && !isMobileOrTouchDevice() && document.fullscreenEnabled),
          };
          render();
        } else if (detail && !res.is_technical) {
          showToast(`⚠️ ${detail} (${st.proctorState.violationCount}/${st.proctorState.maxViolations} cảnh báo)`, "error");
        }
      }
    } catch {
      // Bỏ qua lỗi mạng thoáng qua
    } finally {
      _isReportingViolation = false;
    }
  }

  function startProctoringWatchdog() {
    stopProctoringWatchdog();
    const sess = st.session;
    if (!sess || sess.status !== "in_progress" || sess.exam_mode !== "graded" || user?.role !== "student") {
      return;
    }
    syncProctorStateFromSession(sess);
    const pol = sess.proctor_policy || {};
    const rules = pol.proctor_rules || {};
    const trackTab = rules.track_tab_switch !== false;
    const trackBlur = rules.track_window_blur !== false;
    const trackPageLeave = rules.track_page_leave !== false;
    const trackReload = rules.track_abnormal_reload !== false;
    const trackDisconnect = rules.track_disconnect !== false;
    const trackSplit = rules.track_split_screen !== false;
    const trackCopy = rules.track_copy !== false;
    const trackDevtools = rules.track_devtools !== false;
    let _lastDevtoolsReportMs = 0;
    let _unsubDevtools = null;
    if (trackDevtools) {
      if (isDevtoolsBlocked()) {
        _lastDevtoolsReportMs = Date.now();
        reportProctorViolation(
          "devtools_open",
          0,
          "Phát hiện công cụ nhà phát triển (F12 / DevTools) đang mở sẵn khi vào phòng kiểm tra",
          true
        );
      }
      _unsubDevtools = subscribeDevtoolsDetected(() => {
        if (!st.session || st.session.status !== "in_progress") return;
        const nowMs = Date.now();
        if (nowMs - _lastDevtoolsReportMs > 10000) {
          _lastDevtoolsReportMs = nowMs;
          reportProctorViolation(
            "devtools_open",
            0,
            "Phát hiện mở công cụ nhà phát triển (F12 / DevTools) trong khi làm bài kiểm tra",
            true
          );
        }
      });
    }

    // Ghi nhận nếu học sinh vừa tải lại trang (F5) trong lúc làm bài (sự kiện kỹ thuật, không tự kết luận gian lận)
    try {
      const reloadKey = `sh12_exam_seen:${sess.session_uid}`;
      if (trackReload && sessionStorage.getItem(reloadKey) === "1") {
        reportProctorViolation(
          "abnormal_reload",
          0,
          "Phát hiện tải lại trang (F5) và khôi phục lại phiên làm bài đang diễn ra",
          false
        );
      }
      sessionStorage.setItem(reloadKey, "1");
    } catch {}

    // Thông báo cho app.js khoá chuyển tab sang Lý thuyết / Hệ thống kiến thức / Chủ đề khác
    opts.onGradedLockChange?.({
      session_uid: sess.session_uid,
      exam_title: pol.exam_title || sess.lesson_label,
      lock_study_content: Boolean(pol.lock_study_content),
      onBlockedAttempt: (targetTab) => {
        reportProctorViolation(
          "study_blocked",
          0,
          `Cố chuyển sang mục '${targetTab}' khi đang làm bài kiểm tra lấy điểm`,
          false
        );
      },
    });

    const flushAwayReturn = (fallbackType = "tab_hidden") => {
      if (!_awayStartMs) return;
      const elapsedSec = Math.max(1, Math.round((Date.now() - _awayStartMs) / 1000));
      const evType = _awayPendingType || fallbackType;
      _awayStartMs = null;
      _awayPendingType = "";
      if (evType === "tab_hidden" && !trackTab) return;
      if (evType === "window_blur" && !trackBlur) return;
      const desc =
        evType === "window_blur"
          ? `Rời sang trình duyệt / ứng dụng khác trong ${elapsedSec} giây`
          : `Chuyển sang tab khác / ẩn màn hình trong ${elapsedSec} giây`;
      reportProctorViolation(evType, elapsedSec, desc, true);
    };

    const onVisibilityChange = () => {
      if (!st.session || st.session.status !== "in_progress" || !trackTab) return;
      if (document.hidden) {
        if (!_awayStartMs) _awayStartMs = Date.now();
        _awayPendingType = "tab_hidden";
      } else if (_awayStartMs) {
        flushAwayReturn("tab_hidden");
      }
    };

    let blurTimer = null;
    const onWindowBlur = () => {
      if (!st.session || st.session.status !== "in_progress" || !trackBlur) return;
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (!st.session || st.session.status !== "in_progress") return;
        if (!document.hasFocus() && !_awayStartMs) {
          _awayStartMs = Date.now();
          _awayPendingType = document.hidden ? "tab_hidden" : "window_blur";
        }
      }, 450);
    };

    const onWindowFocus = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
      if (_awayStartMs) {
        flushAwayReturn("window_blur");
      }
    };

    const onFullscreenChange = () => {
      if (!st.session || st.session.status !== "in_progress") return;
      if (!pol.require_fullscreen || isMobileOrTouchDevice() || !document.fullscreenEnabled) return;
      if (!document.fullscreenElement) {
        reportProctorViolation(
          "fullscreen_exit",
          0,
          "Thoát khỏi chế độ Toàn màn hình trong khi đang làm bài kiểm tra",
          true
        );
      }
    };

    const onResize = () => {
      if (!st.session || st.session.status !== "in_progress" || !trackSplit) return;
      if (isMobileOrTouchDevice()) return;
      const availW = window.screen?.availWidth || 0;
      const curW = window.innerWidth || 0;
      if (availW >= 1000 && curW > 0 && curW < availW * 0.68) {
        const nowMs = Date.now();
        if (nowMs - _lastSplitWarnMs > 6000) {
          _lastSplitWarnMs = nowMs;
          reportProctorViolation(
            "split_screen",
            0,
            `Thu nhỏ / chia đôi cửa sổ trình duyệt (${curW}px / ${availW}px)`,
            true
          );
        }
      }
    };

    const onKeyDown = (e) => {
      if (!st.session || st.session.status !== "in_progress") return;
      const k = String(e.key || "").toLowerCase();
      const isDevKey =
        trackDevtools &&
        (k === "f12" || ((e.ctrlKey || e.metaKey) && e.shiftKey && (k === "i" || k === "j" || k === "c")));
      const isCopyKey = trackCopy && (((e.ctrlKey || e.metaKey) && (k === "c" || k === "x" || k === "p")) || k === "printscreen");
      if (isDevKey || isCopyKey) {
        e.preventDefault();
        const nowMs = Date.now();
        if (nowMs - _lastCopyWarnMs > 5000) {
          _lastCopyWarnMs = nowMs;
          reportProctorViolation(
            isDevKey ? "devtools_open" : "copy_attempt",
            0,
            isDevKey ? "Nhấn phím mở DevTools (F12 / Inspect) khi đang kiểm tra" : "Cố sao chép / chụp in nội dung đề kiểm tra",
            false
          );
        }
      }
    };

    const onOffline = () => {
      if (!st.session || st.session.status !== "in_progress") return;
      st.saveStatus = "offline";
      updateSaveStatusDom();
      saveLocalExamDraft(st.session.session_uid, st.session.answers);
      showToast("⚠️ Mất kết nối Internet! Câu trả lời đang được lưu tạm trên máy và sẽ tự đồng bộ khi có mạng lại.", "error");
    };

    const onOnline = () => {
      if (!st.session || st.session.status !== "in_progress") return;
      showToast("✓ Đã khôi phục kết nối Internet! Đang đồng bộ câu trả lời lên máy chủ...", "success");
      scheduleSaveAnswers(true);
      if (trackDisconnect) {
        reportProctorViolation("reconnect", 0, "Đã kết nối lại mạng sau khi mất kết nối tạm thời", false);
      }
    };

    const onBeforeUnload = (e) => {
      if (!st.session || st.session.status !== "in_progress") return;
      saveLocalExamDraft(st.session.session_uid, st.session.answers);
      if (trackPageLeave) {
        try {
          const tk = localStorage.getItem("sinhhoc12_auth_token") || "";
          const blob = new Blob(
            [JSON.stringify({ token: tk, event_type: "page_leave", away_seconds: 0, detail: "Đóng tab / rời khỏi trang khi đang làm bài" })],
            { type: "application/json" }
          );
          navigator.sendBeacon(withBase(`/api/review/sessions/${encodeURIComponent(st.session.session_uid)}/proctor-event`), blob);
        } catch {}
      }
      e.preventDefault();
      e.returnValue = "";
    };

    // Ticker kiểm tra nếu học sinh rời màn hình quá lâu mà chưa quay lại
    const awayTicker = setInterval(() => {
      if (!st.session || st.session.status !== "in_progress" || !_awayStartMs) return;
      const liveAway = Math.floor((Date.now() - _awayStartMs) / 1000);
      if (st.proctorState.totalAwaySeconds + liveAway >= st.proctorState.maxAwaySeconds) {
        flushAwayReturn(_awayPendingType || "window_blur");
      }
    }, 1500);

    // Tầng 2: Phát hiện mở thêm tab thứ 2 cùng ứng dụng trên cùng trình duyệt (BroadcastChannel)
    let bc = null;
    if (typeof BroadcastChannel !== "undefined" && pol.lock_single_device) {
      try {
        bc = new BroadcastChannel("sh12_graded_exam_lock");
        bc.postMessage({ type: "EXAM_STARTED", session_uid: sess.session_uid, tab_id: _tabUniqueId });
        bc.onmessage = (ev) => {
          const msg = ev.data || {};
          if (msg.tab_id === _tabUniqueId) return;
          if (msg.type === "PING_TAB" || msg.type === "EXAM_STARTED") {
            bc.postMessage({ type: "EXAM_ACTIVE_ACK", session_uid: sess.session_uid, tab_id: _tabUniqueId });
            reportProctorViolation(
              "multi_device",
              0,
              "Phát hiện mở song song tab trình duyệt thứ 2 của ứng dụng trong lúc làm bài kiểm tra",
              true
            );
          }
        };
      } catch {}
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener("beforeunload", onBeforeUnload);

    _proctorCleanupFn = () => {
      if (blurTimer) clearTimeout(blurTimer);
      clearInterval(awayTicker);
      if (_unsubDevtools) {
        _unsubDevtools();
        _unsubDevtools = null;
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (bc) {
        try {
          bc.close();
        } catch {}
      }
      opts.onGradedLockChange?.(null);
    };
  }

  function scheduleSaveAnswers(immediate = false) {
    if (!st.session || st.session.status !== "in_progress") return;
    const uid = st.session.session_uid;
    const ansCopy = {
      mcq: { ...(st.session.answers.mcq || {}) },
      true_false: { ...(st.session.answers.true_false || {}) },
      short_answer: { ...(st.session.answers.short_answer || {}) },
    };
    saveLocalExamDraft(uid, ansCopy);
    st.saveStatus = navigator.onLine === false ? "offline" : "saving";
    updateSaveStatusDom();

    const run = async () => {
      if (!st.session || st.session.status !== "in_progress" || st.session.session_uid !== uid) return;
      if (navigator.onLine === false) {
        st.saveStatus = "offline";
        updateSaveStatusDom();
        return;
      }
      try {
        const res = await api.saveReviewSessionAnswers(uid, ansCopy);
        st.saveStatus = "saved";
        st.lastSavedAt = fmtNowClock();
        if (typeof res?.remaining_seconds === "number") {
          st.remainingSeconds = Math.max(0, res.remaining_seconds);
        }
        updateSaveStatusDom();
      } catch (err) {
        if (err?.status === 409 && err?.data?.session) {
          handleExternalForceSubmit(err.data.session, err.message);
          return;
        }
        if (err?.status === 423 && err?.data?.device_conflict) {
          showToast(`⛔ ${err.message}`, "error");
          st.saveStatus = "error";
          updateSaveStatusDom();
          return;
        }
        st.saveStatus = navigator.onLine === false ? "offline" : "error";
        updateSaveStatusDom();
      }
    };
    if (saveTimer) clearTimeout(saveTimer);
    if (immediate) run();
    else saveTimer = setTimeout(run, 550);
  }

  function startCountdown() {
    stopControlledReviewTimer();
    if (!st.session || st.session.status !== "in_progress") return;
    st.remainingSeconds = Math.max(0, Number(st.session.remaining_seconds || 0));
    if (st.remainingSeconds <= 0) {
      handleSubmit(true);
      return;
    }
    _activeReviewTimer = setInterval(() => {
      if (!st.session || st.session.status !== "in_progress") {
        stopControlledReviewTimer();
        return;
      }
      st.remainingSeconds = Math.max(0, st.remainingSeconds - 1);
      const clockEl = container.querySelector("#rev-countdown-val");
      const clockMiniEl = container.querySelector("#rev-countdown-val-mini");
      [clockEl, clockMiniEl].forEach((el) => {
        if (!el) return;
        el.textContent = fmtClock(st.remainingSeconds);
        el.classList.toggle("warn", st.remainingSeconds > 60 && st.remainingSeconds <= 180);
        el.classList.toggle("danger", st.remainingSeconds <= 60);
      });
      if (st.remainingSeconds <= 0) {
        stopControlledReviewTimer();
        showToast("Hết thời gian làm bài! Hệ thống đang tự động nộp bài...", "info");
        handleSubmit(true);
      }
    }, 1000);

    // Cơ chế lưu dự phòng định kỳ mỗi 20 giây (không chờ bấm Nộp bài)
    _examBackupSaveTimer = setInterval(() => {
      if (!st.session || st.session.status !== "in_progress") return;
      scheduleSaveAnswers(true);
    }, 20000);

    // Đồng bộ nhịp tim máy chủ 5 giây (đồng bộ giờ gia hạn + nhận lệnh GV cưỡng chế thu bài tức thì)
    if (st.session.exam_mode === "graded") {
      _examHeartbeatTimer = setInterval(async () => {
        if (!st.session || st.session.status !== "in_progress") return;
        if (navigator.onLine === false) return;
        const uid = st.session.session_uid;
        try {
          const hb = await api.saveReviewSessionAnswers(uid, null, { heartbeat_only: true });
          if (typeof hb?.remaining_seconds === "number") {
            const diff = hb.remaining_seconds - st.remainingSeconds;
            if (diff > 8) {
              showToast(`⏱ Giáo viên vừa gia hạn thêm thời gian làm bài!`, "success");
            }
            st.remainingSeconds = Math.max(0, hb.remaining_seconds);
          }
        } catch (err) {
          if (err?.status === 409 && err?.data?.session) {
            handleExternalForceSubmit(err.data.session, err.message);
          } else if (err?.status === 423 && err?.data?.device_conflict) {
            showToast(`⛔ ${err.message}`, "error");
          }
        }
      }, 5000);
    }
  }

  function computeAnsweredState() {
    if (!st.session) return { answered: 0, total: 0, missingIds: [], navItems: [] };
    const qs = st.session.questions || { mcq: [], true_false: [], short_answer: [] };
    const ans = st.session.answers || { mcq: {}, true_false: {}, short_answer: {} };
    const navItems = [];
    const missingIds = [];
    let answered = 0;

    (qs.mcq || []).forEach((q, idx) => {
      const done = ans.mcq[q.id] !== undefined && ans.mcq[q.id] !== null && String(ans.mcq[q.id]) !== "";
      if (done) answered++;
      else missingIds.push(`rev-q-mcq-${q.id}`);
      navItems.push({ domId: `rev-q-mcq-${q.id}`, label: `I.${idx + 1}`, done, part: "mcq" });
    });

    (qs.true_false || []).forEach((q, idx) => {
      const stmts = q.statements || [];
      let filled = 0;
      stmts.forEach((s) => {
        if (ans.true_false[`${q.id}:${s.key}`] !== undefined && ans.true_false[`${q.id}:${s.key}`] !== null) {
          filled++;
        }
      });
      const done = stmts.length > 0 && filled === stmts.length;
      if (done) answered++;
      else missingIds.push(`rev-q-tf-${q.id}`);
      navItems.push({ domId: `rev-q-tf-${q.id}`, label: `II.${idx + 1}`, done, partial: filled > 0 && !done, part: "tf" });
    });

    (qs.short_answer || []).forEach((q, idx) => {
      const done = String(ans.short_answer[q.id] || "").trim() !== "";
      if (done) answered++;
      else missingIds.push(`rev-q-sa-${q.id}`);
      navItems.push({ domId: `rev-q-sa-${q.id}`, label: `III.${idx + 1}`, done, part: "sa" });
    });

    return {
      answered,
      total: navItems.length,
      missingIds,
      navItems,
    };
  }

  function updateNavAndCountersLive() {
    const info = computeAnsweredState();
    const progTxt = container.querySelector("#rev-answered-counter");
    if (progTxt) progTxt.textContent = `${info.answered} / ${info.total} câu`;
    const progMini = container.querySelector("#rev-answered-counter-mini");
    if (progMini) progMini.textContent = `${info.answered}/${info.total} câu`;
    const progFill = container.querySelector("#rev-answered-fill");
    if (progFill) {
      const pct = info.total > 0 ? Math.round((info.answered * 100) / info.total) : 0;
      progFill.style.width = `${pct}%`;
    }
    info.navItems.forEach((it) => {
      const chip = container.querySelector(`[data-rev-jump="${CSS.escape(it.domId)}"]`);
      if (chip) {
        chip.classList.toggle("done", Boolean(it.done));
        chip.classList.toggle("partial", Boolean(it.partial));
      }
    });
  }

  async function loadInitial() {
    st.loading = true;
    render();
    try {
      const [activeRes, attemptsRes, gradedRes, gradedHistRes] = await Promise.all([
        api.getActiveReviewSession().catch(() => ({ session: null })),
        api.myQuizAttempts(topic.id).catch(() => ({ attempts: [] })),
        api.getGradedExams(topic.id, true, true).catch(() => ({ exams: [] })),
        user?.role === "student" ? api.getMyGradedHistory().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      ]);
      st.recentAttempts = attemptsRes.attempts || [];
      st.gradedExams = gradedRes.exams || [];
      st.myGradedHistory = gradedHistRes?.items || [];
      const activeSess = activeRes?.session || null;
      if (activeSess) {
        // Phiên Phòng Kiểm tra lấy điểm (có thể đa chủ đề / Thi thử TN) luôn khôi phục trực tiếp ngay tại đây!
        if (activeSess.topic_id === topic.id || activeSess.exam_mode === "graded") {
          // Ghép bản nháp lưu tạm trên máy (nếu vừa rớt mạng) lên server
          const localDraft = loadLocalExamDraft(activeSess.session_uid);
          if (localDraft && activeSess.status === "in_progress") {
            activeSess.answers = {
              mcq: { ...(activeSess.answers?.mcq || {}), ...(localDraft.mcq || {}) },
              true_false: { ...(activeSess.answers?.true_false || {}), ...(localDraft.true_false || {}) },
              short_answer: { ...(activeSess.answers?.short_answer || {}), ...(localDraft.short_answer || {}) },
            };
          }
          st.session = activeSess;
          st.selectedMode = activeSess.quiz_type || "mcq";
          st.saveStatus = "saved";
          st.lastSavedAt = fmtNowClock();
          syncProctorStateFromSession(activeSess);
          if (activeSess.status === "in_progress") {
            startCountdown();
            startProctoringWatchdog();
            if (localDraft) scheduleSaveAnswers(true);
            showToast(
              activeSess.exam_mode === "graded"
                ? `🛡 Đã khôi phục Lượt ${activeSess.attempt_number || 1} — Phòng Kiểm tra lấy điểm (giữ nguyên đáp án & đồng hồ máy chủ)!`
                : "Đã khôi phục lượt làm bài ôn tập đang dang dở của bạn!",
              "info"
            );
          }
        } else if (activeSess.status === "in_progress") {
          st.foreignActiveSession = activeSess;
        }
      }
    } finally {
      st.loading = false;
      render();
    }
  }

  async function handleStartGradedExam(examObj) {
    if (!examObj || st.starting) return;
    if (st.session && st.session.status === "in_progress") {
      showToast("Bạn cần nộp bài hiện tại trước khi bắt đầu bài kiểm tra mới!", "error");
      return;
    }
    const isResuming = examObj.my_session_status === "in_progress";
    const pinVal = String(st.pinDrafts[examObj.id] || "").trim();
    if (examObj.has_pin && !isResuming && !pinVal) {
      showToast("Vui lòng nhập Mã phòng kiểm tra (PIN 6 số) do Giáo viên cung cấp.", "error");
      const inp = container.querySelector(`[data-graded-pin="${examObj.id}"]`);
      if (inp) inp.focus();
      return;
    }
    if (examObj.require_fullscreen && user?.role === "student") {
      requestExamFullscreenSafe();
    }
    st.starting = true;
    render();
    try {
      const res = await api.startReviewSession({
        topic_id: examObj.topic_id,
        quiz_type: examObj.quiz_type,
        lesson_id: examObj.lesson_id || "",
        mcq_count: examObj.mcq_count || 20,
        graded_exam_id: examObj.id,
        access_pin: pinVal,
      });
      st.session = res.session;
      st.foreignActiveSession = null;
      st.clockBarCollapsed = false;
      st.starting = false;
      syncProctorStateFromSession(res.session);
      render();
      startCountdown();
      startProctoringWatchdog();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      st.starting = false;
      exitExamFullscreenSafe();
      showToast(err.message || "Không thể vào phòng kiểm tra lấy điểm.", "error");
      render();
    }
  }

  async function handleOpenSubmittedGradedSession(sessionUid) {
    if (!sessionUid) return;
    st.loading = true;
    render();
    try {
      const res = await api.getReviewSessionByUid(sessionUid);
      if (res?.session) {
        st.session = res.session;
        syncProctorStateFromSession(res.session);
      }
    } catch (err) {
      showToast(err.message || "Không thể tải lại bài kiểm tra đã nộp.", "error");
    } finally {
      st.loading = false;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  async function handleStartSession() {
    if (st.starting) return;
    if (st.session && st.session.status === "in_progress") {
      showToast("Bạn cần nộp bài hiện tại trước khi tạo đề mới!", "error");
      return;
    }
    st.starting = true;
    render();
    try {
      const res = await api.startReviewSession({
        topic_id: topic.id,
        quiz_type: st.selectedMode,
        lesson_id: st.selectedMode === "mcq" ? st.selectedLessonId : "",
        mcq_count: st.selectedMode === "mcq" ? st.mcqCount : 0,
      });
      st.session = res.session;
      st.foreignActiveSession = null;
      st.clockBarCollapsed = false;
      st.starting = false;
      render();
      startCountdown();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      st.starting = false;
      showToast(err.message || "Không thể tạo đề ôn tập.", "error");
      render();
    }
  }

  async function handleSubmit(autoTimeout = false) {
    if (!st.session || st.session.status !== "in_progress" || st.submitting) return;
    const isGraded = st.session.exam_mode === "graded";
    const info = computeAnsweredState();
    if (!autoTimeout && !isGraded && info.missingIds.length > 0) {
      showToast(
        `Bạn còn ${info.missingIds.length} câu hỏi chưa trả lời. Vui lòng hoàn thành đủ 100% câu hỏi bắt buộc trước khi nộp bài!`,
        "error"
      );
      const firstEl = document.getElementById(info.missingIds[0]);
      if (firstEl) {
        firstEl.scrollIntoView({ behavior: "smooth", block: "center" });
        firstEl.classList.add("mock-q-pulse");
        setTimeout(() => firstEl.classList.remove("mock-q-pulse"), 1800);
      }
      return;
    }

    if (!autoTimeout) {
      const warnMissing =
        info.missingIds.length > 0
          ? `\n⚠️ Lưu ý: Em vẫn còn ${info.missingIds.length} câu hỏi bỏ trống!`
          : "";
      const ok = window.confirm(
        `Xác nhận nộp bài (${info.answered}/${info.total} câu đã trả lời)?${warnMissing}\nSau khi nộp bài, câu trả lời sẽ bị khóa và không thể chỉnh sửa.`
      );
      if (!ok) return;
    }

    st.submitting = true;
    stopControlledReviewTimer();
    exitExamFullscreenSafe();
    render();
    try {
      const res = await api.submitReviewSession(st.session.session_uid, {
        answers: st.session.answers,
        auto_timeout: autoTimeout,
      });
      clearLocalExamDraft(st.session.session_uid);
      st.session = res.session;
      syncProctorStateFromSession(res.session);
      clientCache.invalidateAttempts(topic.id);
      clientCache.invalidateTeacherData();
      const [attRes, gradedRes, gradedHistRes] = await Promise.all([
        api.myQuizAttempts(topic.id).catch(() => ({ attempts: st.recentAttempts })),
        api.getGradedExams(topic.id, true, true).catch(() => ({ exams: st.gradedExams })),
        user?.role === "student" ? api.getMyGradedHistory().catch(() => ({ items: st.myGradedHistory })) : Promise.resolve({ items: [] }),
      ]);
      st.recentAttempts = attRes.attempts || st.recentAttempts;
      st.gradedExams = gradedRes.exams || st.gradedExams;
      st.myGradedHistory = gradedHistRes?.items || st.myGradedHistory;

      const r = st.session?.result;
      if (st.session?.score_hidden) {
        showToast("Đã nộp bài kiểm tra lấy điểm thành công! Điểm & đáp án sẽ hiển thị khi Giáo viên công bố.", "success");
      } else if (r) {
        showToast(
          `Đã nộp bài: ${fmtVNScore(r.score)}/${fmtVNScore(r.max_score || 10)} điểm (Đúng ${r.correct_count}/${r.total_units} — ${r.accuracy_pct}%)`,
          "success"
        );
      }
      if (res?.honor_checkin?.is_new_day && res.honor_checkin.message) {
        showToast(`🔥 ${res.honor_checkin.message}`, "success");
      }
      if (res?.awarded_badge && !res?.already_submitted) {
        setTimeout(() => {
          showBadgeCelebrationPopup(res.awarded_badge, {
            onOpenHonorBoard: opts.onOpenHonorBoard,
          });
        }, 200);
      }
    } catch (err) {
      showToast(err.message || "Không thể nộp bài.", "error");
      if (st.session?.status === "in_progress") startCountdown();
    } finally {
      st.submitting = false;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function getBriefingMeta() {
    const keysVisible = topic.can_view_review_keys !== false;
    const readyMcq = (review.mcq || []).filter((q) => {
      if (q.answer_key_ready === false) return false;
      return keysVisible ? (q.correct_index !== null && q.correct_index !== undefined) : true;
    });
    const readyTf = (review.true_false || []).filter((q) => {
      if (q.answer_key_ready === false) return false;
      const stmts = q.statements || [];
      if (!stmts.length) return false;
      return keysVisible ? stmts.every((s) => s.answer !== null && s.answer !== undefined) : true;
    });
    const readySa = (review.short_answer || []).filter((q) => {
      if (q.answer_key_ready === false) return false;
      return keysVisible ? ((q.accepted_answers || q.accepted || []).length > 0) : true;
    });

    if (st.selectedMode === "mcq") {
      const lsObj = lessons.find((l) => l.id === st.selectedLessonId) || lessons[0];
      const pool = lsObj
        ? readyMcq.filter((q) => q.lesson_id === lsObj.id || q.lesson === lsObj.number)
        : readyMcq;
      const req = st.mcqCount === 40 ? 40 : 20;
      const actual = Math.min(req, pool.length);
      const mins = req === 40 ? 30 : 15;
      const ratioText = req === 40 ? "20 Nhận biết · 12 Thông hiểu · 8 Vận dụng" : "10 Nhận biết · 6 Thông hiểu · 4 Vận dụng";
      return {
        scope: lsObj ? `${lsObj.number}: ${lsObj.title}` : "Toàn chủ đề",
        modeName: MODE_LABELS.mcq,
        countLabel: actual < req ? `${actual} câu (ngân hàng bài hiện có ${pool.length}/${req} câu)` : `${req} câu trắc nghiệm 4 đáp án`,
        durationLabel: `${mins} phút`,
        scaleLabel: "Thang điểm 10 (mỗi câu bằng điểm nhau)",
        ratioLabel: `Tỷ lệ chuẩn 5 : 3 : 2 (${ratioText})`,
        canStart: pool.length > 0,
      };
    }
    if (st.selectedMode === "true_false") {
      const actual = Math.min(4, readyTf.length);
      return {
        scope: "Toàn bộ các bài học trong chủ đề",
        modeName: MODE_LABELS.true_false,
        countLabel: `${actual} câu Đúng / Sai (mặc định 4 câu · mỗi câu 4 ý a, b, c, d)`,
        durationLabel: "20 phút",
        scaleLabel: "Thang điểm 10 (chấm lũy tiến chuẩn Bộ GD&ĐT quy đổi về 10)",
        ratioLabel: "Tỷ lệ chuẩn 5 : 3 : 2 (50% Nhận biết · 30% Thông hiểu · 20% Vận dụng)",
        canStart: readyTf.length > 0,
      };
    }
    if (st.selectedMode === "short_answer") {
      const actual = Math.min(10, readySa.length);
      return {
        scope: "Toàn bộ các bài học trong chủ đề",
        modeName: MODE_LABELS.short_answer,
        countLabel: `${actual} câu Trả lời ngắn (mặc định 10 câu)`,
        durationLabel: "20 phút",
        scaleLabel: "Thang điểm 10 (1,0 điểm / câu)",
        ratioLabel: "Tỷ lệ chuẩn 5 : 3 : 2 (5 Nhận biết · 3 Thông hiểu · 2 Vận dụng)",
        canStart: readySa.length > 0,
      };
    }
    const mC = Math.min(18, readyMcq.length);
    const tC = Math.min(4, readyTf.length);
    const sC = Math.min(6, readySa.length);
    return {
      scope: "Toàn bộ các bài học trong chủ đề",
      modeName: MODE_LABELS.combined,
      countLabel: `${mC + tC + sC} câu (${mC} MCQ + ${tC} Đúng/Sai + ${sC} Trả lời ngắn)`,
      durationLabel: "50 phút",
      scaleLabel: "Thang điểm 10 (4,5đ MCQ + 4,0đ Đ/S + 1,5đ TLN = 10,0đ)",
      ratioLabel: "Tỷ lệ chuẩn 5 : 3 : 2 trên toàn bộ đơn vị đánh giá của đề",
      canStart: mC + tC + sC > 0,
    };
  }

  function renderHistoryTable() {
    return `
      ${
        st.myGradedHistory.length
          ? `
        <div class="card" style="margin-top:18px;border:1px solid #bfdbfe;">
          <h3 class="card-title" style="margin-bottom:10px;color:#1e3a8a;">🛡 Lịch sử bài Kiểm tra lấy điểm của em (${st.myGradedHistory.length} lượt)</h3>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Phòng kiểm tra</th><th>Lượt &amp; Mã đề</th><th>Điểm</th><th>Trạng thái nộp</th><th>Nộp lúc</th><th>Xem lại</th></tr>
              </thead>
              <tbody>
                ${st.myGradedHistory
                  .slice(0, 15)
                  .map(
                    (h) => `
                  <tr>
                    <td><strong>${escapeHtml(h.exam_title)}</strong><br/><small style="color:var(--text-muted);">${escapeHtml(h.exam_uid)}</small></td>
                    <td>Lượt <strong>${h.attempt_number}</strong> · Mã <code>${escapeHtml(h.exam_code || "0000")}</code></td>
                    <td>${h.publish_mode === "hidden" ? `<span class="pill pill-muted">🔒 Chờ công bố</span>` : h.score !== null && h.score !== undefined ? `<span class="pill pill-primary">${fmtVNScore(h.score)} / ${fmtVNScore(h.max_score)}</span>` : "Đang làm"}</td>
                    <td><small>${escapeHtml(h.submit_type_label || h.status)}</small></td>
                    <td>${h.submitted_at ? formatDateTimeVN(h.submitted_at) : "—"}</td>
                    <td><button type="button" class="btn btn-secondary btn-sm" data-open-submitted-graded="${escapeHtml(h.session_uid)}">Xem</button></td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
      `
          : ""
      }
      <div class="card" style="margin-top:18px;">
        <h3 class="card-title" style="margin-bottom:10px;">Lịch sử các lượt làm bài ôn tập đã nộp (${st.recentAttempts.length})</h3>
        ${
          st.recentAttempts.length
            ? `
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Dạng đề</th><th>Điểm</th><th>Danh hiệu</th><th>Đúng / Tổng</th><th>Thời gian</th><th>Nộp lúc</th></tr>
              </thead>
              <tbody>
                ${st.recentAttempts
                  .slice(0, 12)
                  .map(
                    (a) => `
                  <tr>
                    <td><strong>${escapeHtml(MODE_LABELS[a.quiz_type] || a.quiz_type)}</strong></td>
                    <td><span class="pill pill-primary">${fmtVNScore(a.score)} / ${fmtVNScore(a.max_score)}</span></td>
                    <td>${a.badge_code ? renderBadgePillHtml(a.badge_code) : `<span style="font-size:0.75rem;color:var(--text-muted);">—</span>`}</td>
                    <td>${a.correct_count} / ${a.total_questions}</td>
                    <td>${formatDuration(a.duration_seconds)}</td>
                    <td>${formatDateTimeVN(a.submitted_at)}</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `
            : `<p style="margin:0;font-size:0.86rem;color:var(--text-muted);">Chưa có lượt nộp bài nào cho chủ đề này.</p>`
        }
      </div>
    `;
  }

  function renderBriefingView() {
    const br = getBriefingMeta();
    return `
      <div class="page-header bio-page-header has-banner">
        <div class="bio-header-banner-layer" aria-hidden="true"><img src="${escapeHtml(resolveTopicImageUrl(topic))}" alt="" loading="lazy" /></div>
        <div class="bio-page-header-main">
          <div class="bio-topic-kicker">
            <span class="bio-kicker-dot"></span>
            <span>HỆ THỐNG ÔN TẬP CHUẨN 5 : 3 : 2 · SINH HỌC 12</span>
          </div>
          <h1>Hệ thống ôn tập — ${formatBioHtml(topic.title)}</h1>
          <p>Kiểm soát chặt cơ cấu mức độ nhận thức (50% Nhận biết · 30% Thông hiểu · 20% Vận dụng), đồng hồ đếm ngược, tự động lưu bài và xét danh hiệu Bảng Vinh Danh.</p>
        </div>
      </div>

      ${
        st.gradedExams.length
          ? `
        <div class="card rev-graded-banner-wrap" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <div>
              <span class="pill pill-red" style="font-weight:800;">🛡 PHÒNG KIỂM TRA LẤY ĐIỂM (${st.gradedExams.length})</span>
              <h2 style="margin:6px 0 2px;font-size:1.1rem;color:#7f1d1d;">Phòng Kiểm tra Trực tuyến — Được phân quyền cho lớp em</h2>
              <p style="margin:0;font-size:0.82rem;color:#7f1d1d;">Tự động lưu từng câu trả lời · Đồng bộ đồng hồ máy chủ · Phục hồi ngay khi mất mạng · Giám sát quy chế phòng thi.</p>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${st.gradedExams
              .map((ex) => {
                const isOpen = ex.effective_status === "open" || ex.effective_status === "in_progress" || ex.window_state === "open";
                const myAtts = ex.my_attempts || [];
                const canStart = user?.role !== "student" ? isOpen : Boolean(ex.my_can_start);
                const isResuming = ex.my_session_status === "in_progress";
                const pinVal = st.pinDrafts[ex.id] || "";
                const stObj = ex.structure || {};
                const totQ = stObj.total_questions || (Number(stObj.mcq?.count || 0) + Number(stObj.true_false?.count || 0) + Number(stObj.short_answer?.count || 0));
                const pubLabel =
                  ex.publish_mode === "hidden"
                    ? "🔒 Chờ công bố điểm"
                    : ex.publish_mode === "score_only"
                    ? "📊 Công bố điểm"
                    : ex.publish_mode === "score_and_answers"
                    ? "✓ Công bố điểm & đáp án"
                    : "🔓 Công bố đầy đủ";
                return `
                  <div class="rev-graded-exam-card">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
                      <div style="flex:1;min-width:250px;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
                          <code style="font-size:0.74rem;padding:1px 6px;border-radius:4px;background:#fef2f2;color:#991b1b;font-weight:800;">${escapeHtml(ex.exam_uid || "")}</code>
                          <strong style="font-size:0.98rem;color:#0f172a;">${escapeHtml(ex.title)}</strong>
                          <span class="pill pill-primary">${totQ} câu · ${stObj.total_points || 10}đ</span>
                          <span class="pill pill-muted">⏱ ${ex.duration_minutes}${ex.extra_minutes ? `+${ex.extra_minutes}` : ""} phút</span>
                          <span class="pill pill-amber">Lượt: ${ex.my_attempts_used || 0}/${ex.my_attempts_limit || ex.max_attempts || 1}</span>
                        </div>
                        ${ex.description ? `<div style="font-size:0.8rem;color:#334155;margin-bottom:6px;">${escapeHtml(ex.description)}</div>` : ""}
                        <div style="font-size:0.79rem;color:var(--text-secondary);margin-bottom:8px;">
                          Nguồn: <strong>${escapeHtml(ex.topic_title || ex.lesson_label)}</strong>
                          ${ex.opens_at ? ` · Mở: <strong>${formatDateTimeVN(ex.opens_at)}</strong>` : ""}
                          ${ex.closes_at ? ` · Đóng: <strong>${formatDateTimeVN(ex.closes_at)}</strong>` : ""}
                          ${ex.my_official_score !== null && ex.my_official_score !== undefined ? ` · <strong style="color:#0f766e;">Điểm chính thức: ${fmtVNScore(ex.my_official_score)}đ</strong>` : ""}
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:0.74rem;">
                          ${ex.require_fullscreen ? `<span class="rev-anti-tag">⛶ Toàn màn hình</span>` : ""}
                          <span class="rev-anti-tag">🛡 Cảnh báo tối đa ${ex.max_violations} lần / ${ex.max_away_seconds}s</span>
                          ${ex.lock_single_device ? `<span class="rev-anti-tag">📱 1 thiết bị</span>` : ""}
                          ${ex.lock_study_content ? `<span class="rev-anti-tag">📚 Khóa Lý thuyết khi thi</span>` : ""}
                          <span class="rev-anti-tag">${pubLabel}</span>
                        </div>
                        ${
                          myAtts.length
                            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center;">
                                 <span style="font-size:0.75rem;color:var(--text-muted);font-weight:600;">Các lượt đã nộp:</span>
                                 ${myAtts
                                   .map(
                                     (a) =>
                                       `<button type="button" class="btn btn-secondary btn-sm" style="padding:2px 8px;font-size:0.74rem;${a.is_official ? "border-color:#0f766e;background:#f0fdfa;" : ""}" data-open-submitted-graded="${escapeHtml(a.session_uid)}">Lượt ${a.attempt_number}${a.score !== null && a.score !== undefined ? `: ${fmtVNScore(a.score)}đ` : " (Chờ công bố)"}${a.is_official ? " ★" : ""}</button>`
                                   )
                                   .join("")}
                               </div>`
                            : ""
                        }
                      </div>
                      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        ${
                          canStart
                            ? `
                              ${
                                ex.has_pin && !isResuming
                                  ? `<input type="text" class="form-control form-control-sm" data-graded-pin="${ex.id}" maxlength="10" placeholder="Nhập mã PIN..." value="${escapeHtml(pinVal)}" style="width:140px;font-weight:700;letter-spacing:0.12em;text-align:center;" />`
                                  : ""
                              }
                              <button type="button" class="btn btn-primary btn-sm" data-start-graded-exam="${ex.id}" ${st.starting || st.foreignActiveSession ? "disabled" : ""}>
                                ${st.starting ? "Đang vào phòng..." : isResuming ? "▶ TIẾP TỤC LÀM BÀI" : myAtts.length ? `↻ LÀM LƯỢT ${myAtts.length + 1}` : "🛡 BẮT ĐẦU KIỂM TRA"}
                              </button>
                            `
                            : `<span class="pill pill-amber">${escapeHtml(ex.my_block_reason || (ex.effective_status === "scheduled" ? "Chưa đến giờ mở" : "Đã hết lượt / Đã đóng"))}</span>`
                        }
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
          : ""
      }

      ${
        st.foreignActiveSession
          ? `
        <div class="card" style="margin-bottom:16px;border:1.5px solid #f59e0b;background:#fffbeb;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <strong style="color:#92400e;">⏳ Bạn đang có 1 bài ôn tập chưa nộp ở chủ đề khác (${escapeHtml(st.foreignActiveSession.lesson_label)})</strong>
              <p style="margin:4px 0 0;font-size:0.83rem;color:#78350f;">Theo quy định, học sinh phải hoàn thành và nộp bài đang làm dở trước khi mở đề mới.</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-resume-foreign-session">Quay lại làm tiếp ngay →</button>
          </div>
        </div>
      `
          : ""
      }

      <div class="quiz-mode-strip">
        <button type="button" class="quiz-mode-tab ${st.selectedMode === "mcq" ? "active" : ""}" data-rev-mode="mcq">
          <div class="pill pill-primary">Dạng 1</div>
          <div class="quiz-mode-tab-title">Trắc nghiệm 4 đáp án</div>
          <div class="quiz-mode-tab-meta">20 câu (15p) · 40 câu (30p)</div>
        </button>
        <button type="button" class="quiz-mode-tab ${st.selectedMode === "true_false" ? "active" : ""}" data-rev-mode="true_false">
          <div class="pill pill-muted">Dạng 2</div>
          <div class="quiz-mode-tab-title">Trắc nghiệm Đúng / Sai</div>
          <div class="quiz-mode-tab-meta">4 câu · 20 phút · Toàn chủ đề</div>
        </button>
        <button type="button" class="quiz-mode-tab ${st.selectedMode === "short_answer" ? "active" : ""}" data-rev-mode="short_answer">
          <div class="pill pill-muted">Dạng 3</div>
          <div class="quiz-mode-tab-title">Trả lời ngắn (TLN)</div>
          <div class="quiz-mode-tab-meta">10 câu · 20 phút · Toàn chủ đề</div>
        </button>
        <button type="button" class="quiz-mode-tab ${st.selectedMode === "combined" ? "active" : ""}" data-rev-mode="combined">
          <div class="pill pill-muted">Dạng 4</div>
          <div class="quiz-mode-tab-title">Đề ôn tập tổng hợp</div>
          <div class="quiz-mode-tab-meta">28 câu · 50 phút · Thang 10</div>
        </button>
      </div>

      ${
        st.selectedMode === "mcq"
          ? `
        <div class="card" style="margin-bottom:16px;">
          <h3 class="card-title" style="margin-bottom:12px;">Thiết lập đề Trắc nghiệm 4 đáp án (theo từng bài học)</h3>
          <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:14px;" class="rev-setup-grid">
            <div class="form-group" style="margin:0;">
              <label>Chọn bài học cần ôn tập</label>
              <select id="rev-lesson-select" class="form-control">
                ${lessons
                  .map(
                    (l) =>
                      `<option value="${escapeHtml(l.id)}" ${st.selectedLessonId === l.id ? "selected" : ""}>${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="form-group" style="margin:0;">
              <label>Chọn quy mô đề ôn tập</label>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <button type="button" class="btn ${st.mcqCount === 20 ? "btn-primary" : "btn-secondary"}" data-mcq-size="20">
                  20 câu · 15 phút
                </button>
                <button type="button" class="btn ${st.mcqCount === 40 ? "btn-primary" : "btn-secondary"}" data-mcq-size="40">
                  40 câu · 30 phút
                </button>
              </div>
            </div>
          </div>
        </div>
      `
          : ""
      }

      <div class="card rev-briefing-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:14px;">
          <div>
            <span class="pill pill-primary">Thông tin đề trước khi bắt đầu</span>
            <h2 style="margin:6px 0 2px;font-size:1.18rem;">${escapeHtml(br.modeName)}</h2>
            <div style="font-size:0.84rem;color:var(--text-muted);">${formatBioHtml(topic.title)}</div>
          </div>
          <span class="pill pill-green">Thang điểm 10</span>
        </div>

        <div class="rev-briefing-grid">
          <div class="rev-brief-item"><span>Phạm vi ôn tập</span><strong>${escapeHtml(br.scope)}</strong></div>
          <div class="rev-brief-item"><span>Số lượng câu hỏi</span><strong>${escapeHtml(br.countLabel)}</strong></div>
          <div class="rev-brief-item"><span>Thời gian làm bài</span><strong>⏱ ${escapeHtml(br.durationLabel)}</strong></div>
          <div class="rev-brief-item"><span>Thang điểm</span><strong>${escapeHtml(br.scaleLabel)}</strong></div>
          <div class="rev-brief-item" style="grid-column:1/-1;"><span>Cơ cấu mức độ nhận thức</span><strong>${escapeHtml(br.ratioLabel)}</strong></div>
        </div>

        <div class="rev-rules-note">
          <strong>Quy định làm bài bắt buộc:</strong>
          <ul>
            <li>Sau khi nhấn <strong>BẮT ĐẦU LÀM BÀI</strong>, đồng hồ đếm ngược sẽ chạy và câu trả lời được tự động lưu trên máy chủ.</li>
            <li>Phải hoàn thành <strong>100% câu hỏi bắt buộc</strong> mới được nhấn <strong>NỘP BÀI</strong>; hết giờ hệ thống tự động thu bài.</li>
            <li>Nút <strong>LÀM ĐỀ MỚI</strong> bị khóa cho đến khi bạn nộp bài hiện tại thành công.</li>
          </ul>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;">
          <button type="button" class="btn btn-primary btn-lg" id="btn-start-review-session" ${!br.canStart || st.starting || st.foreignActiveSession ? "disabled" : ""}>
            ${st.starting ? "Đang sinh đề chuẩn 5:3:2..." : "▶ BẮT ĐẦU LÀM BÀI"}
          </button>
        </div>
      </div>

      ${renderHistoryTable()}
    `;
  }

  function renderSessionView() {
    const sess = st.session;
    const isSubmitted = sess.status === "submitted";
    const isGraded = sess.exam_mode === "graded";
    const pol = sess.proctor_policy || {};
    const answersHidden = Boolean(sess.answers_hidden);
    const explanationsHidden = Boolean(sess.explanations_hidden);
    const scoreHidden = Boolean(sess.score_hidden);
    const showKeyFeedback = isSubmitted && !answersHidden;
    const showExplainFeedback = isSubmitted && !answersHidden && !explanationsHidden;
    const myExSum = sess.my_exam_summary || null;
    const qs = sess.questions || { mcq: [], true_false: [], short_answer: [] };
    const ans = sess.answers || { mcq: {}, true_false: {}, short_answer: {} };
    const info = computeAnsweredState();
    const res = sess.result || null;
    const pct = info.total > 0 ? Math.round((info.answered * 100) / info.total) : 0;
    const pState = st.proctorState;
    const pDanger = pState.violationCount >= Math.max(1, pState.maxViolations - 1) || pState.totalAwaySeconds >= Math.max(3, pState.maxAwaySeconds - 5);
    const pWarn = pState.violationCount > 0 || pState.totalAwaySeconds > 0;
    const watermarkBg =
      isGraded && pol.enable_watermark && !isSubmitted
        ? buildWatermarkDataUri(`${user?.username || "HS"} · ${user?.full_name || ""}`)
        : "";
    const saveBadgeText =
      st.saveStatus === "saving"
        ? "⏳ Đang lưu..."
        : st.saveStatus === "saved"
        ? `✓ Đã lưu lúc ${st.lastSavedAt || fmtNowClock()}`
        : st.saveStatus === "offline"
        ? "⚠️ Mất mạng — Đã lưu tạm"
        : st.saveStatus === "error"
        ? "⚠️ Đang thử lưu lại..."
        : "💾 Tự động lưu";

    return `
      <!-- THANH ĐỒNG HỒ & ĐIỀU KHIỂN DÍNH (CÓ THỂ ẨN ĐỂ XEM TOÀN MÀN HÌNH) -->
      <div class="mock-sticky-clock-bar rev-sticky-bar ${isGraded && !isSubmitted ? "is-graded-active" : ""} ${st.clockBarCollapsed ? "is-collapsed" : ""}" id="rev-sticky-clock-bar">
        <div class="exam-bar-compact-strip">
          <div class="exam-bar-mini-info">
            <span class="exam-bar-mini-pill">${isSubmitted ? "✓" : "⏱"} <strong class="exam-bar-mini-clock ${!isSubmitted && st.remainingSeconds <= 60 ? "danger" : !isSubmitted && st.remainingSeconds <= 180 ? "warn" : ""}" id="rev-countdown-val-mini">${isSubmitted ? "ĐÃ NỘP" : fmtClock(st.remainingSeconds)}</strong></span>
            <span class="exam-bar-mini-prog" id="rev-answered-counter-mini">${info.answered}/${info.total} câu</span>
            ${
              isGraded && !isSubmitted
                ? `<span id="rev-proctor-mini-pill" class="exam-bar-mini-proctor ${pDanger ? "is-danger" : pWarn ? "is-warn" : "is-ok"}">🛡 ${pState.violationCount}/${pState.maxViolations}</span>`
                : ""
            }
          </div>
          <button type="button" class="exam-bar-toggle-btn is-expand" id="btn-expand-rev-bar" aria-expanded="false" title="Hiện bảng đồng hồ &amp; tiến độ">
            ▼ Hiện bảng
          </button>
        </div>

        <div class="exam-bar-full-body">
          <div class="exam-bar-full-head">
            <span class="exam-bar-full-title">${isGraded && !isSubmitted ? "🛡 Giám sát &amp; đồng hồ kiểm tra" : "⏱ Đồng hồ &amp; tiến độ làm bài"}</span>
            <button type="button" class="exam-bar-toggle-btn" id="btn-collapse-rev-bar" aria-expanded="true" title="Ẩn khung đồng hồ để xem toàn màn hình">
              ▲ Ẩn thanh
            </button>
          </div>
          <div class="exam-bar-full-main">
            <div class="mock-clock-metrics">
              <div class="mock-clock-item highlight">
                <span class="mock-clock-lbl">${isSubmitted ? "TRẠNG THÁI" : isGraded ? "KIỂM TRA LẤY ĐIỂM" : "THỜI GIAN CÒN LẠI"}</span>
                <span class="mock-clock-val countdown ${!isSubmitted && st.remainingSeconds <= 60 ? "danger" : !isSubmitted && st.remainingSeconds <= 180 ? "warn" : ""}" id="rev-countdown-val">
                  ${isSubmitted ? "ĐÃ NỘP BÀI" : fmtClock(st.remainingSeconds)}
                </span>
              </div>
              <div class="mock-clock-item">
                <span class="mock-clock-lbl">TIẾN ĐỘ TRẢ LỜI</span>
                <span class="mock-clock-val" id="rev-answered-counter">${info.answered} / ${info.total} câu</span>
                <div class="mock-prog-track" style="margin-top:4px;"><div class="mock-prog-fill" id="rev-answered-fill" style="width:${pct}%;"></div></div>
              </div>
              <div class="mock-clock-item">
                <span class="mock-clock-lbl">${isGraded ? `LƯỢT ${sess.attempt_number || 1}${sess.exam_code ? ` · MÃ ĐỀ ${escapeHtml(sess.exam_code)}` : ""}` : "PHẠM VI"}</span>
                <span style="font-size:0.8rem;font-weight:700;color:var(--text);">${escapeHtml(isGraded && pol.exam_title ? pol.exam_title : sess.lesson_label)}</span>
                <span class="mock-clock-sub">${escapeHtml(MODE_LABELS[sess.quiz_type] || sess.quiz_type)}</span>
              </div>
            </div>

            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              ${
                !isSubmitted
                  ? `<span id="rev-autosave-badge" class="rev-autosave-pill ${st.saveStatus === "saved" ? "is-saved" : st.saveStatus === "saving" ? "is-saving" : st.saveStatus === "offline" || st.saveStatus === "error" ? "is-offline" : ""}">${saveBadgeText}</span>`
                  : ""
              }
              ${
                isGraded && !isSubmitted
                  ? `<span id="rev-proctor-live-pill" class="rev-proctor-pill ${pDanger ? "is-danger" : pWarn ? "is-warn" : "is-ok"}">
                       🛡 Giám sát: <strong>${pState.violationCount}/${pState.maxViolations}</strong> vi phạm · <strong>${pState.totalAwaySeconds}s/${pState.maxAwaySeconds}s</strong> rời trang
                     </span>`
                  : ""
              }
              ${
                !isGraded
                  ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-new-review-exam" ${!isSubmitted ? "disabled" : ""} title="${!isSubmitted ? "Phải nộp bài hiện tại mới được tạo đề mới" : "Tạo một bộ đề mới không trùng lặp"}">
                       ${!isSubmitted ? "🔒 LÀM ĐỀ MỚI" : "↻ LÀM ĐỀ MỚI"}
                     </button>`
                  : ""
              }
              ${
                !isSubmitted
                  ? `<button type="button" class="btn btn-primary btn-sm" id="btn-submit-review-session" ${st.submitting ? "disabled" : ""}>${st.submitting ? "Đang chấm bài..." : "NỘP BÀI & CHẤM ĐIỂM"}</button>`
                  : `<button type="button" class="btn btn-soft btn-sm" id="btn-back-briefing">← Quay lại Hệ thống ôn tập</button>`
              }
            </div>
          </div>
        </div>
      </div>

      ${
        st.proctorOverlay && !isSubmitted
          ? `
        <div class="rev-proctor-overlay" role="alertdialog" aria-modal="true">
          <div class="rev-proctor-modal">
            <div style="font-size:2rem;margin-bottom:6px;">🛡️⚠️</div>
            <h3 style="margin:0 0 8px;color:#b91c1c;">${escapeHtml(st.proctorOverlay.title)}</h3>
            <p style="margin:0 0 16px;font-size:0.88rem;line-height:1.55;color:#334155;">${escapeHtml(st.proctorOverlay.message)}</p>
            <button type="button" class="btn btn-primary" id="btn-resume-proctored-exam">
              ${st.proctorOverlay.needFullscreen ? "⛶ Quay lại Toàn màn hình & Tiếp tục làm bài" : "✓ Tôi đã hiểu — Tiếp tục làm bài"}
            </button>
          </div>
        </div>
      `
          : ""
      }

      ${
        isSubmitted && res
          ? `
        <div class="card rev-result-card">
          ${
            sess.forced_submit_reason || res.forced_submit_reason
              ? `<div style="padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:0.84rem;margin-bottom:12px;">
                   <strong>⛔ ${sess.submit_type === "teacher_forced" ? "Giáo viên đã cưỡng chế thu bài:" : "Tự động thu bài do quy chế chống gian lận:"}</strong> ${escapeHtml(sess.forced_submit_reason || res.forced_submit_reason)}
                 </div>`
              : ""
          }
          <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                <span class="pill ${sess.submit_type === "auto_violation" || sess.submit_type === "teacher_forced" ? "pill-red" : "pill-green"}">
                  ${escapeHtml(SUBMIT_TYPE_VI[sess.submit_type] || (res.auto_timeout ? "Hết giờ · Tự động nộp bài" : isGraded ? "🛡 Đã nộp bài Kiểm tra lấy điểm" : "Đã nộp bài & Khóa kết quả"))}
                </span>
                ${isGraded ? `<span class="pill pill-primary">Lượt ${sess.attempt_number || 1}${sess.exam_code ? ` · Mã đề ${escapeHtml(sess.exam_code)}` : ""}</span>` : ""}
                ${
                  !scoreHidden && res.awarded_badge
                    ? renderBadgePillHtml(res.awarded_badge.code)
                    : !scoreHidden && !isGraded
                    ? `<span class="hb-badge-pill tier-none">Cần ≥ 5,0đ để đạt danh hiệu</span>`
                    : ""
                }
              </div>
              ${
                scoreHidden
                  ? `<h2 style="margin:0 0 4px;font-size:1.25rem;color:#0f4c46;">🔒 Bài làm đã được ghi nhận thành công</h2>
                     <p style="margin:0;font-size:0.85rem;color:var(--text-secondary);">Điểm số và đáp án chi tiết đang được Giáo viên tạm ẩn cho đến khi công bố chung · Thời gian làm: <strong>${formatDuration(res.duration_seconds)}</strong></p>`
                  : `<h2 style="margin:0 0 4px;font-size:1.35rem;">Kết quả lượt này: <span style="color:var(--primary);">${fmtVNScore(res.score)} / ${fmtVNScore(res.max_score || sess.max_score || 10)} điểm</span></h2>
                     <p style="margin:0;font-size:0.85rem;color:var(--text-secondary);">
                       Đúng <strong>${res.correct_count}</strong> · Sai <strong>${res.wrong_count}</strong> · Bỏ trống <strong>${res.unanswered_count || 0}</strong> / ${res.total_units} đơn vị đánh giá
                       · Chính xác: <strong>${res.accuracy_pct}%</strong> · Thời gian làm: <strong>${formatDuration(res.duration_seconds)}</strong>
                     </p>
                     ${
                       res.parts
                         ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:0.79rem;">
                              ${(res.parts.mcq?.total || 0) > 0 ? `<span class="pill pill-muted">Phần I (TN): <strong>${fmtVNScore(res.parts.mcq.score)}/${fmtVNScore(res.parts.mcq.max_score)}đ</strong> (${res.parts.mcq.correct}/${res.parts.mcq.total})</span>` : ""}
                              ${(res.parts.true_false?.questions || 0) > 0 ? `<span class="pill pill-muted">Phần II (Đ/S): <strong>${fmtVNScore(res.parts.true_false.score)}/${fmtVNScore(res.parts.true_false.max_score)}đ</strong> (${res.parts.true_false.correct_statements}/${res.parts.true_false.total_statements} ý)</span>` : ""}
                              ${(res.parts.short_answer?.total || 0) > 0 ? `<span class="pill pill-muted">Phần III (TLN): <strong>${fmtVNScore(res.parts.short_answer.score)}/${fmtVNScore(res.parts.short_answer.max_score)}đ</strong> (${res.parts.short_answer.correct}/${res.parts.short_answer.total})</span>` : ""}
                            </div>`
                         : ""
                     }`
              }
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${
                answersHidden || scoreHidden
                  ? `<button type="button" class="btn btn-primary btn-sm" id="btn-check-answers-released">↻ Kiểm tra công bố kết quả</button>`
                  : !isGraded
                  ? `<button type="button" class="btn btn-primary btn-sm" id="btn-new-exam-from-res">↻ LÀM ĐỀ MỚI</button>`
                  : ""
              }
              <button type="button" class="btn btn-secondary btn-sm" id="btn-open-honor-from-res">🏆 Bảng Vinh Danh</button>
            </div>
          </div>

          ${
            isGraded && myExSum && myExSum.attempts?.length
              ? `
            <div style="padding:10px 14px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);margin-bottom:12px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                <strong style="font-size:0.84rem;color:#0f4c46;">🔁 Tổng hợp các lượt thi của em tại phòng này (${myExSum.attempts_used}/${myExSum.total_allowed_attempts} lượt · Còn lại: ${myExSum.attempts_remaining})</strong>
                ${
                  !scoreHidden && myExSum.official_score !== null && myExSum.official_score !== undefined
                    ? `<span class="pill pill-green" style="font-weight:800;">★ Điểm chính thức (${escapeHtml(SCORING_POLICY_VI[myExSum.scoring_policy] || myExSum.scoring_policy)}): ${fmtVNScore(myExSum.official_score)}đ</span>`
                    : ""
                }
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                ${myExSum.attempts
                  .map(
                    (a) =>
                      `<button type="button" class="btn btn-sm ${a.session_uid === sess.session_uid ? "btn-primary" : "btn-secondary"}" data-open-submitted-graded="${escapeHtml(a.session_uid)}">Lượt ${a.attempt_number}${!scoreHidden && a.score !== null && a.score !== undefined ? `: ${fmtVNScore(a.score)}đ` : ""}${a.is_official ? " ★" : ""}</button>`
                  )
                  .join("")}
              </div>
            </div>
          `
              : ""
          }

          ${
            answersHidden
              ? `<div style="padding:10px 14px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;font-size:0.84rem;margin-bottom:${scoreHidden ? "0" : "12px"};">
                   🔒 <strong>Quyền công bố kết quả hiện tại:</strong> ${scoreHidden ? "Điểm số và đáp án đang tạm ẩn chờ Giáo viên công bố." : "Giáo viên đang chọn <em>Chỉ công bố điểm</em> (ẩn đáp án đúng & lời giải chi tiết)."}
                 </div>`
              : explanationsHidden
              ? `<div style="padding:8px 12px;border-radius:10px;background:#f0fdfa;border:1px solid #99f6e4;color:#0f4c46;font-size:0.82rem;margin-bottom:12px;">
                   ✓ Giáo viên đang chọn <strong>Công bố điểm và đáp án đúng</strong> (lời giải chi tiết đang tạm ẩn).
                 </div>`
              : ""
          }

          ${
            !scoreHidden
              ? `
          <!-- PHÂN TÍCH KẾT QUẢ THEO 3 MỨC ĐỘ NHẬN THỨC -->
          <div class="rev-level-analysis">
            <div style="font-size:0.8rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:8px;">
              Phân tích kết quả theo mức độ nhận thức (5 : 3 : 2)
            </div>
            <div class="rev-level-bars">
              ${["nhan_biet", "thong_hieu", "van_dung"]
                .map((lk) => {
                  const lv = res.by_level?.[lk] || { label: LEVEL_META[lk].label, correct: 0, total: 0, accuracy_pct: 0 };
                  return `
                  <div class="rev-lv-box">
                    <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:700;">
                      <span>${escapeHtml(lv.label)}</span>
                      <span style="color:var(--primary);">${lv.correct}/${lv.total} (${lv.accuracy_pct}%)</span>
                    </div>
                    <div class="progress-bar-track" style="margin-top:6px;">
                      <div class="progress-bar-fill ${lk === "van_dung" ? "fill-blue" : lk === "thong_hieu" ? "fill-green" : ""}" style="width:${Math.min(100, lv.accuracy_pct)}%;"></div>
                    </div>
                  </div>
                `;
                })
                .join("")}
            </div>
          </div>
          `
              : ""
          }
        </div>
      `
          : ""
      }

      <div class="mock-exam-layout rev-exam-proctored-wrap ${isGraded ? "is-graded-sheet" : ""}" style="position:relative;">
        ${watermarkBg ? `<div class="rev-watermark-layer" aria-hidden="true" style="background-image:${watermarkBg};"></div>` : ""}
        <div class="rev-questions-col">
          ${
            qs.mcq.length
              ? `
            <div class="mock-section-banner">
              <strong>PHẦN I. Trắc nghiệm 4 đáp án (${qs.mcq.length} câu)</strong>
              <span>Chọn 1 phương án đúng nhất cho mỗi câu hỏi.</span>
            </div>
            ${qs.mcq
              .map((q, idx) => {
                const picked = ans.mcq[q.id];
                const corrIdx = q.correct_index;
                const lvMeta = LEVEL_META[q.cognitive_level] || LEVEL_META.thong_hieu;
                return `
                <div class="question-card" id="rev-q-mcq-${escapeHtml(q.id)}">
                  <div class="q-header">
                    <span class="q-num">Câu ${idx + 1}${q.lesson ? ` · ${escapeHtml(q.lesson)}` : ""}</span>
                    <span class="pill ${lvMeta.cls}">${lvMeta.label}</span>
                  </div>
                  <div class="q-stem">${formatBioHtml(q.question)}</div>
                  ${renderMedia(q)}
                  <div class="option-list">
                    ${(q.options || [])
                      .map((opt, oi) => {
                        let cls = "option-btn";
                        if (showKeyFeedback) {
                          if (oi === corrIdx) cls += " correct";
                          else if (oi === picked) cls += " wrong";
                        } else if (oi === picked) {
                          cls += " selected";
                        }
                        return `
                        <button type="button" class="${cls}" data-rev-mcq="${escapeHtml(q.id)}" data-rev-opt="${oi}" ${isSubmitted ? "disabled" : ""}>
                          <strong>${String.fromCharCode(65 + oi)}.</strong>
                          <span>${formatBioHtml(opt)}</span>
                        </button>
                      `;
                      })
                      .join("")}
                  </div>
                  ${
                    showKeyFeedback && corrIdx !== null && corrIdx !== undefined
                      ? `<div class="explanation-box"><strong>Đáp án đúng: ${String.fromCharCode(65 + corrIdx)}.</strong>${showExplainFeedback && q.explanation ? ` ${formatBioHtml(q.explanation)}` : ""}</div>`
                      : ""
                  }
                </div>
              `;
              })
              .join("")}
          `
              : ""
          }

          ${
            qs.true_false.length
              ? `
            <div class="mock-section-banner">
              <strong>PHẦN II. Trắc nghiệm Đúng / Sai (${qs.true_false.length} câu)</strong>
              <span>Trong mỗi ý a), b), c), d) ở mỗi câu, chọn Đúng hoặc Sai.</span>
            </div>
            ${qs.true_false
              .map((q, idx) => {
                const lvMeta = LEVEL_META[q.cognitive_level] || LEVEL_META.thong_hieu;
                return `
                <div class="question-card" id="rev-q-tf-${escapeHtml(q.id)}">
                  <div class="q-header">
                    <span class="q-num">Câu ${idx + 1}${q.lesson ? ` · ${escapeHtml(q.lesson)}` : ""}</span>
                    <span class="pill ${lvMeta.cls}">${lvMeta.label}</span>
                  </div>
                  <div class="q-stem">${formatBioHtml(q.stem)}</div>
                  ${renderMedia(q)}
                  ${(q.statements || [])
                    .map((s) => {
                      const k = `${q.id}:${s.key}`;
                      const uVal = ans.true_false[k];
                      const ok = showKeyFeedback && uVal === s.answer;
                      return `
                      <div class="tf-row" style="${showKeyFeedback ? `border-color:${ok ? "#16a34a" : "#dc2626"};background:${ok ? "var(--green-soft)" : "var(--red-soft)"};` : ""}">
                        <div>
                          <strong>${escapeHtml(s.display_key || s.key)})</strong> ${formatBioHtml(s.text)}
                          ${
                            showKeyFeedback
                              ? `<div style="margin-top:4px;font-size:0.82rem;color:var(--text-secondary);"><strong>Đáp án: ${s.answer ? "Đúng" : "Sai"}</strong>${showExplainFeedback && s.explanation ? ` — ${formatBioHtml(s.explanation)}` : ""}</div>`
                              : ""
                          }
                        </div>
                        <div class="tf-toggle-group">
                          <button type="button" class="tf-choice ${uVal === true ? "selected-true" : ""}" data-rev-tf="${escapeHtml(k)}" data-rev-val="true" ${isSubmitted ? "disabled" : ""}>Đúng</button>
                          <button type="button" class="tf-choice ${uVal === false ? "selected-false" : ""}" data-rev-tf="${escapeHtml(k)}" data-rev-val="false" ${isSubmitted ? "disabled" : ""}>Sai</button>
                        </div>
                      </div>
                    `;
                    })
                    .join("")}
                </div>
              `;
              })
              .join("")}
          `
              : ""
          }

          ${
            qs.short_answer.length
              ? `
            <div class="mock-section-banner">
              <strong>PHẦN III. Trắc nghiệm trả lời ngắn (${qs.short_answer.length} câu)</strong>
              <span>Nhập đáp án số (hỗ trợ dấu phẩy hoặc dấu chấm thập phân).</span>
            </div>
            ${qs.short_answer
              .map((q, idx) => {
                const uVal = ans.short_answer[q.id] || "";
                const lvMeta = LEVEL_META[q.cognitive_level] || LEVEL_META.thong_hieu;
                return `
                <div class="question-card" id="rev-q-sa-${escapeHtml(q.id)}">
                  <div class="q-header">
                    <span class="q-num">Câu ${idx + 1}${q.lesson ? ` · ${escapeHtml(q.lesson)}` : ""}</span>
                    <span class="pill ${lvMeta.cls}">${lvMeta.label}</span>
                  </div>
                  <div class="q-stem">${formatBioHtml(q.question)}</div>
                  ${renderMedia(q)}
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">
                    <input type="text" class="form-control" style="max-width:200px;font-weight:700;letter-spacing:0.1em;text-align:center;"
                           maxlength="6" inputmode="decimal" placeholder="VD: 12,5"
                           value="${escapeHtml(uVal)}" data-rev-sa="${escapeHtml(q.id)}" ${isSubmitted ? "disabled" : ""} />
                    <span style="font-size:0.78rem;color:var(--text-muted);">${isGraded ? "Nhập số hoặc bỏ trống nếu chưa làm" : "Không được để trống khi nộp bài"}</span>
                  </div>
                  ${
                    showKeyFeedback
                      ? `<div class="explanation-box"><strong>Đáp án chuẩn: ${formatBioHtml((q.accepted_answers || [])[0] || "")}</strong>${showExplainFeedback && q.explanation ? `<br/>${formatBioHtml(q.explanation)}` : ""}</div>`
                      : ""
                  }
                </div>
              `;
              })
              .join("")}
          `
              : ""
          }

          ${
            !isSubmitted
              ? `
            <div style="display:flex;justify-content:flex-end;gap:10px;margin:18px 0 24px;">
              <button type="button" class="btn btn-primary btn-lg" id="btn-submit-review-bottom" ${st.submitting ? "disabled" : ""}>
                ${st.submitting ? "Đang chấm điểm..." : "NỘP BÀI & CHẤM ĐIỂM"}
              </button>
            </div>
          `
              : ""
          }
        </div>

        <!-- BẢNG ĐIỀU HƯỚNG NHANH TỪNG CÂU -->
        <aside class="card mock-nav-palette">
          <div style="font-weight:800;font-size:0.86rem;margin-bottom:8px;">Bảng điều hướng câu hỏi</div>
          <div class="mock-nav-chips">
            ${info.navItems
              .map(
                (it) => `
              <button type="button" class="mock-nav-chip ${it.done ? "done" : it.partial ? "partial" : ""}" data-rev-jump="${escapeHtml(it.domId)}">
                ${escapeHtml(it.label)}
              </button>
            `
              )
              .join("")}
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;font-size:0.72rem;color:var(--text-muted);">
            <span><i class="mock-legend-dot done"></i> Đã làm</span>
            <span><i class="mock-legend-dot"></i> Chưa làm</span>
          </div>
        </aside>
      </div>
    `;
  }

  function render() {
    if (st.loading) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:42px;"><div class="spinner" style="margin:0 auto 12px;"></div>Đang kiểm tra trạng thái phiên ôn tập...</div>`;
      return;
    }

    container.innerHTML = st.session ? renderSessionView() : renderBriefingView();

    // Briefing listeners
    container.querySelectorAll("[data-rev-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.selectedMode = btn.dataset.revMode;
        render();
      });
    });
    container.querySelector("#rev-lesson-select")?.addEventListener("change", (e) => {
      st.selectedLessonId = e.target.value;
      render();
    });
    container.querySelectorAll("[data-mcq-size]").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.mcqCount = Number(btn.dataset.mcqSize);
        render();
      });
    });
    container.querySelector("#btn-start-review-session")?.addEventListener("click", handleStartSession);
    container.querySelectorAll("[data-graded-pin]").forEach((inp) => {
      inp.addEventListener("input", () => {
        st.pinDrafts[inp.dataset.gradedPin] = inp.value.trim();
      });
    });
    container.querySelectorAll("[data-start-graded-exam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gid = Number(btn.dataset.startGradedExam);
        const ex = st.gradedExams.find((x) => Number(x.id) === gid);
        if (ex) handleStartGradedExam(ex);
      });
    });
    container.querySelectorAll("[data-open-submitted-graded]").forEach((btn) => {
      btn.addEventListener("click", () => {
        handleOpenSubmittedGradedSession(btn.dataset.openSubmittedGraded);
      });
    });
    container.querySelector("#btn-resume-proctored-exam")?.addEventListener("click", () => {
      if (st.proctorOverlay?.needFullscreen) {
        requestExamFullscreenSafe();
      }
      st.proctorOverlay = null;
      render();
    });
    container.querySelector("#btn-check-answers-released")?.addEventListener("click", async () => {
      if (!st.session?.session_uid) return;
      await handleOpenSubmittedGradedSession(st.session.session_uid);
      const pm = st.session?.publish_mode || (st.session?.score_hidden ? "hidden" : st.session?.answers_hidden ? "score_only" : "full");
      if (pm === "hidden") {
        showToast("Giáo viên chưa công bố điểm & đáp án cho phòng kiểm tra này.", "info");
      } else if (pm === "score_only") {
        showToast("Giáo viên hiện chỉ công bố điểm số (chưa mở đáp án chi tiết).", "info");
      } else if (pm === "score_and_answers") {
        showToast("🔓 Giáo viên đã công bố điểm và đáp án đúng!", "success");
      } else {
        showToast("🔓 Giáo viên đã công bố đầy đủ điểm, đáp án và lời giải chi tiết!", "success");
      }
    });
    container.querySelector("#btn-resume-foreign-session")?.addEventListener("click", () => {
      if (st.foreignActiveSession?.topic_id && typeof opts.onSwitchToTopic === "function") {
        opts.onSwitchToTopic(st.foreignActiveSession.topic_id);
      }
    });

    // Active / Result session listeners
    container.querySelectorAll("[data-rev-mcq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!st.session || st.session.status !== "in_progress") return;
        const qid = btn.dataset.revMcq;
        const oi = Number(btn.dataset.revOpt);
        st.session.answers.mcq[qid] = oi;
        container.querySelectorAll(`[data-rev-mcq="${CSS.escape(qid)}"]`).forEach((sib) => {
          sib.classList.toggle("selected", Number(sib.dataset.revOpt) === oi);
        });
        updateNavAndCountersLive();
        scheduleSaveAnswers(true);
      });
    });

    container.querySelectorAll("[data-rev-tf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!st.session || st.session.status !== "in_progress") return;
        const k = btn.dataset.revTf;
        const val = btn.dataset.revVal === "true";
        st.session.answers.true_false[k] = val;
        container.querySelectorAll(`[data-rev-tf="${CSS.escape(k)}"]`).forEach((sib) => {
          const isT = sib.dataset.revVal === "true";
          sib.classList.toggle("selected-true", val === true && isT);
          sib.classList.toggle("selected-false", val === false && !isT);
        });
        updateNavAndCountersLive();
        scheduleSaveAnswers(true);
      });
    });

    container.querySelectorAll("[data-rev-sa]").forEach((inp) => {
      inp.addEventListener("input", () => {
        if (!st.session || st.session.status !== "in_progress") return;
        const clean = sanitizeShortInput(inp.value);
        if (inp.value !== clean) inp.value = clean;
        st.session.answers.short_answer[inp.dataset.revSa] = clean;
        updateNavAndCountersLive();
        scheduleSaveAnswers(false);
      });
    });

    container.querySelectorAll("[data-rev-jump]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const el = document.getElementById(chip.dataset.revJump);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    container.querySelector("#btn-submit-review-session")?.addEventListener("click", () => handleSubmit(false));
    container.querySelector("#btn-submit-review-bottom")?.addEventListener("click", () => handleSubmit(false));

    const toggleRevBar = (collapsed) => {
      st.clockBarCollapsed = collapsed;
      const bar = container.querySelector("#rev-sticky-clock-bar");
      if (bar) bar.classList.toggle("is-collapsed", collapsed);
    };
    container.querySelector("#btn-collapse-rev-bar")?.addEventListener("click", () => toggleRevBar(true));
    container.querySelector("#btn-expand-rev-bar")?.addEventListener("click", () => toggleRevBar(false));

    const startFresh = () => {
      if (st.session && st.session.status === "in_progress") {
        showToast("Phải nộp bài hiện tại mới được tạo đề mới!", "error");
        return;
      }
      st.session = null;
      handleStartSession();
    };
    container.querySelector("#btn-new-review-exam")?.addEventListener("click", startFresh);
    container.querySelector("#btn-new-exam-from-res")?.addEventListener("click", startFresh);

    container.querySelector("#btn-back-briefing")?.addEventListener("click", () => {
      const wasGraded = st.session?.exam_mode === "graded";
      st.session = null;
      render();
      if (wasGraded) {
        Promise.all([
          api.getGradedExams(topic.id, true, true).catch(() => null),
          user?.role === "student" ? api.getMyGradedHistory().catch(() => null) : Promise.resolve(null),
        ]).then(([gradedRes, histRes]) => {
          if (gradedRes?.exams) st.gradedExams = gradedRes.exams;
          if (histRes?.items) st.myGradedHistory = histRes.items;
          if (!st.session) render();
        });
      }
    });
    container.querySelector("#btn-open-honor-from-res")?.addEventListener("click", () => {
      opts.onOpenHonorBoard?.();
    });
    window.dispatchEvent(new CustomEvent("sh12:refresh-sticky"));
  }

  loadInitial();
}
