// Phân hệ 1 & 2 (UI Giáo viên / Quản trị viên):
// Quản lý phòng kiểm tra 6 trạng thái, Phân quyền theo lớp, Cấu trúc đề linh hoạt,
// Ma trận 3 mức độ chặt, Tích hợp Đề Thi thử Tốt nghiệp (tìm kiếm + xem trước),
// Lịch mở/đóng, 5 chế độ trộn đề, Quản lý lượt thi & Quy chế chống gian lận 3 mức.

import { api, formatDateTimeVN } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";
import { renderAntdPagination } from "./table_pagination.js?v=20261129-v24";

export const ROOM_STATUS_BADGE = {
  draft: { label: "Bản nháp", cls: "is-slate", dot: "#64748b" },
  scheduled: { label: "Đã lên lịch", cls: "is-blue", dot: "#2563eb" },
  open: { label: "Đang mở", cls: "is-green", dot: "#16a34a" },
  in_progress: { label: "Đang diễn ra", cls: "is-teal", dot: "#0f766e" },
  closed: { label: "Đã đóng", cls: "is-amber", dot: "#d97706" },
  ended: { label: "Đã kết thúc", cls: "is-red", dot: "#dc2626" },
};

export const PUBLISH_MODE_LABELS = {
  hidden: "🔒 Chưa công bố (ẩn điểm & đáp án)",
  score_only: "📊 Chỉ công bố điểm",
  score_and_answers: "✓ Công bố điểm & đáp án",
  full: "🔓 Công bố điểm, đáp án & lời giải",
};

const PUBLISH_MODE_SHORT = {
  hidden: { text: "🔒 Ẩn ĐA", cls: "is-hidden" },
  score_only: { text: "📊 Chỉ điểm", cls: "is-score" },
  score_and_answers: { text: "✓ Điểm & ĐA", cls: "is-ans" },
  full: { text: "🔓 Full ĐA", cls: "is-full" },
};

function compactDateVN(iso) {
  if (!iso) return "";
  const s = formatDateTimeVN(iso);
  if (!s || s === "—") return "";
  const parts = s.split(",").map((x) => x.trim());
  if (parts.length < 2) return s;
  const time = parts[0].slice(0, 5);
  const date = parts[1].replace(/\/\d{4}$/, "");
  return `${date} ${time}`;
}

function kebabButtonHtml(dataAttrs, label = "Thao tác phòng kiểm tra") {
  return `<button type="button" class="rt-kebab-btn" aria-haspopup="menu" aria-expanded="false" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" ${dataAttrs}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="8" cy="3.2" r="1.35"></circle>
      <circle cx="8" cy="8" r="1.35"></circle>
      <circle cx="8" cy="12.8" r="1.35"></circle>
    </svg>
  </button>`;
}

let _activeRoomMenuEl = null;
let _activeRoomMenuAnchor = null;
let _roomMenuCleanupListeners = null;

export function closeRoomActionMenu() {
  if (_activeRoomMenuEl) {
    _activeRoomMenuEl.remove();
    _activeRoomMenuEl = null;
  }
  if (_activeRoomMenuAnchor) {
    _activeRoomMenuAnchor.setAttribute("aria-expanded", "false");
    _activeRoomMenuAnchor = null;
  }
  if (_roomMenuCleanupListeners) {
    _roomMenuCleanupListeners();
    _roomMenuCleanupListeners = null;
  }
}

function openRoomActionMenu(anchorBtn, items) {
  if (_activeRoomMenuAnchor === anchorBtn && _activeRoomMenuEl) {
    closeRoomActionMenu();
    return;
  }
  closeRoomActionMenu();

  const menu = document.createElement("div");
  menu.id = "rt-action-menu-portal";
  menu.className = "rt-action-menu";
  menu.setAttribute("role", "menu");

  menu.innerHTML = items
    .map((it, idx) => {
      if (it.type === "divider") return `<div class="rt-action-divider"></div>`;
      if (it.type === "label") return `<div class="rt-action-group-lbl">${escapeHtml(it.text)}</div>`;
      return `<button type="button" class="rt-action-item${it.danger ? " is-danger" : ""}${it.active ? " is-active" : ""}" role="menuitem" data-er-menu-idx="${idx}" ${it.disabled ? "disabled" : ""}>${escapeHtml(it.label)}</button>`;
    })
    .join("");

  menu.style.visibility = "hidden";
  document.body.appendChild(menu);

  const rect = anchorBtn.getBoundingClientRect();
  const mRect = menu.getBoundingClientRect();
  let top = rect.bottom + 6;
  if (top + mRect.height > window.innerHeight - 10) {
    top = rect.top - mRect.height - 6;
  }
  top = Math.max(10, Math.min(top, window.innerHeight - mRect.height - 10));
  let left = rect.right - mRect.width;
  if (left < 10) left = Math.max(10, rect.left);
  if (left + mRect.width > window.innerWidth - 10) {
    left = Math.max(10, window.innerWidth - mRect.width - 10);
  }
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.visibility = "visible";

  anchorBtn.setAttribute("aria-expanded", "true");
  _activeRoomMenuEl = menu;
  _activeRoomMenuAnchor = anchorBtn;

  menu.querySelectorAll("[data-er-menu-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.erMenuIdx);
      const item = items[idx];
      closeRoomActionMenu();
      if (item && typeof item.onClick === "function" && !item.disabled) {
        item.onClick();
      }
    });
  });

  const onDocClick = (e) => {
    if (!menu.contains(e.target) && !anchorBtn.contains(e.target)) closeRoomActionMenu();
  };
  const onKey = (e) => {
    if (e.key === "Escape") closeRoomActionMenu();
  };
  const onScroll = (e) => {
    if (e && e.target && menu.contains(e.target)) return;
    closeRoomActionMenu();
  };
  const onResize = () => closeRoomActionMenu();

  setTimeout(() => {
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
  }, 0);

  _roomMenuCleanupListeners = () => {
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
  };
}

export const SHUFFLE_MODE_LABELS = {
  none: "Không trộn đề (giữ nguyên thứ tự)",
  questions_only: "Chỉ trộn thứ tự câu hỏi",
  options_only: "Chỉ đảo thứ tự phương án trả lời",
  both: "Trộn cả câu hỏi và phương án trả lời",
  unique_per_student: "Tạo mã đề trộn riêng cho từng học sinh",
};

export const SCORING_POLICY_LABELS = {
  highest: "Lấy điểm cao nhất",
  latest: "Lấy điểm lần cuối",
  first: "Lấy điểm lần đầu",
  average: "Điểm trung bình các lượt hợp lệ",
  manual: "Giáo viên tự chọn 1 lượt ghi nhận",
};

export const RETAKE_POLICY_LABELS = {
  single: "Chỉ được làm 1 lần duy nhất",
  any_up_to_max: "Được làm lại tối đa N lượt",
  below_pass_score: "Được làm lại khi chưa đạt điểm yêu cầu",
  scheduled: "Được làm lại theo khung lịch GV quy định",
  teacher_granted_only: "Chỉ được làm lại khi GV cấp quyền riêng",
};

const PROCTOR_LEVEL_DEFAULTS = {
  basic: {
    require_fullscreen: false,
    max_violations: 5,
    max_away_seconds: 60,
    auto_submit_on_limit: false,
    lock_single_device: false,
    lock_study_content: true,
    enable_watermark: true,
    proctor_rules: {
      track_tab_switch: true,
      track_window_blur: false,
      track_page_leave: true,
      track_abnormal_reload: true,
      track_disconnect: true,
      track_fullscreen: false,
      track_split_screen: false,
      track_copy: false,
      track_devtools: false,
      limit_action: "warn_only",
      multi_device_policy: "flag_only",
    },
  },
  enhanced: {
    require_fullscreen: true,
    max_violations: 3,
    max_away_seconds: 15,
    auto_submit_on_limit: true,
    lock_single_device: true,
    lock_study_content: true,
    enable_watermark: true,
    proctor_rules: {
      track_tab_switch: true,
      track_window_blur: true,
      track_page_leave: true,
      track_abnormal_reload: true,
      track_disconnect: true,
      track_fullscreen: true,
      track_split_screen: true,
      track_copy: true,
      track_devtools: true,
      limit_action: "auto_submit",
      multi_device_policy: "kick_old",
    },
  },
  strict: {
    require_fullscreen: true,
    max_violations: 2,
    max_away_seconds: 10,
    auto_submit_on_limit: true,
    lock_single_device: true,
    lock_study_content: true,
    enable_watermark: true,
    proctor_rules: {
      track_tab_switch: true,
      track_window_blur: true,
      track_page_leave: true,
      track_abnormal_reload: true,
      track_disconnect: true,
      track_fullscreen: true,
      track_split_screen: true,
      track_copy: true,
      track_devtools: true,
      limit_action: "auto_submit",
      multi_device_policy: "kick_old",
    },
  },
};

export function toDatetimeLocalValue(isoStr) {
  if (!isoStr) return "";
  const s = String(isoStr).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : "";
}

export function fromDatetimeLocalToVnIso(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (s.length === 16) return `${s}:00+07:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return `${s}+07:00`;
  return s;
}

export function createInitialRoomDraft(activeTopicId = "chu-de-1", schoolYears = []) {
  return {
    editingId: null,
    hasStartedSessions: false,
    title: "",
    description: "",
    subject: "Sinh học 12",
    grade_level: "12",
    school_year: schoolYears[0] || "2026-2027",
    room_status: "open",
    duration_minutes: 45,
    extra_minutes: 0,
    opens_at: "",
    closes_at: "",
    use_pin: true,
    access_pin: "",
    restrict_by_class: false,
    allowed_classes: [],
    classSearch: "",

    source_type: "matrix", // 'topic_bank' | 'matrix' | 'mock_exam'
    topic_id: activeTopicId || "chu-de-1",
    selected_topics: activeTopicId ? [activeTopicId] : [],
    selected_lessons: [],
    mock_exam_id: null,
    mockSearch: "",

    structure: {
      mode: "combined_preset",
      mcq: { count: 18, points: 4.5 },
      true_false: { count: 4, points: 4.0 },
      short_answer: { count: 6, points: 1.5 },
      target_total_points: 10.0,
    },
    matrix: {
      enabled: true,
      strict: true,
      mcq: { nhan_biet: 8, thong_hieu: 6, van_dung: 4 },
      true_false: { nhan_biet: 2, thong_hieu: 1, van_dung: 1 },
      short_answer: { nhan_biet: 2, thong_hieu: 2, van_dung: 2 },
    },

    shuffle_mode: "unique_per_student",
    max_attempts: 1,
    retake_policy: "single",
    pass_score: 5.0,
    retake_opens_at: "",
    retake_closes_at: "",
    scoring_policy: "highest",

    proctor_level: "enhanced",
    ...JSON.parse(JSON.stringify(PROCTOR_LEVEL_DEFAULTS.enhanced)),
    publish_mode: "score_only",
  };
}

export function roomToDraft(exam) {
  const st = exam.structure || {};
  const mx = exam.matrix || {};
  const defLevel = PROCTOR_LEVEL_DEFAULTS[exam.proctor_level || "enhanced"] || PROCTOR_LEVEL_DEFAULTS.enhanced;
  return {
    editingId: exam.id,
    hasStartedSessions: ((exam.stats?.in_progress || 0) + (exam.stats?.submitted || 0)) > 0,
    title: exam.title || "",
    description: exam.description || "",
    subject: exam.subject || "Sinh học 12",
    grade_level: exam.grade_level || "12",
    school_year: exam.school_year || "",
    room_status: exam.room_status || (exam.is_active ? "open" : "closed"),
    duration_minutes: Number(exam.duration_minutes || 15),
    extra_minutes: Number(exam.extra_minutes || 0),
    opens_at: toDatetimeLocalValue(exam.opens_at),
    closes_at: toDatetimeLocalValue(exam.closes_at),
    use_pin: Boolean(exam.has_pin),
    access_pin: exam.access_pin || "",
    restrict_by_class: Boolean(exam.restrict_by_class),
    allowed_classes: Array.isArray(exam.allowed_classes) ? [...exam.allowed_classes] : [],
    classSearch: "",

    source_type: exam.source_type || "topic_bank",
    topic_id: exam.topic_id || "chu-de-1",
    selected_topics: Array.isArray(exam.selected_topics) && exam.selected_topics.length ? [...exam.selected_topics] : [exam.topic_id || "chu-de-1"],
    selected_lessons: Array.isArray(exam.selected_lessons) ? [...exam.selected_lessons] : [],
    mock_exam_id: exam.mock_exam_id || null,
    mockSearch: "",

    structure: {
      mode: st.mode || "custom",
      mcq: { count: Number(st.mcq?.count ?? exam.mcq_count ?? 0), points: Number(st.mcq?.points ?? 0) },
      true_false: { count: Number(st.true_false?.count ?? 0), points: Number(st.true_false?.points ?? 0) },
      short_answer: { count: Number(st.short_answer?.count ?? 0), points: Number(st.short_answer?.points ?? 0) },
      target_total_points: Number(st.total_points || 10.0),
    },
    matrix: {
      enabled: Boolean(mx.enabled),
      strict: true,
      mcq: { nhan_biet: Number(mx.mcq?.nhan_biet || 0), thong_hieu: Number(mx.mcq?.thong_hieu || 0), van_dung: Number(mx.mcq?.van_dung || 0) },
      true_false: { nhan_biet: Number(mx.true_false?.nhan_biet || 0), thong_hieu: Number(mx.true_false?.thong_hieu || 0), van_dung: Number(mx.true_false?.van_dung || 0) },
      short_answer: { nhan_biet: Number(mx.short_answer?.nhan_biet || 0), thong_hieu: Number(mx.short_answer?.thong_hieu || 0), van_dung: Number(mx.short_answer?.van_dung || 0) },
    },

    shuffle_mode: exam.shuffle_mode || "options_only",
    max_attempts: Number(exam.max_attempts || 1),
    retake_policy: exam.retake_policy || "single",
    pass_score: Number(exam.pass_score ?? 5.0),
    retake_opens_at: toDatetimeLocalValue(exam.retake_opens_at),
    retake_closes_at: toDatetimeLocalValue(exam.retake_closes_at),
    scoring_policy: exam.scoring_policy || "highest",

    proctor_level: exam.proctor_level || "enhanced",
    require_fullscreen: Boolean(exam.require_fullscreen),
    max_violations: Number(exam.max_violations || 3),
    max_away_seconds: Number(exam.max_away_seconds || 15),
    auto_submit_on_limit: Boolean(exam.auto_submit_on_limit),
    lock_single_device: Boolean(exam.lock_single_device),
    lock_study_content: Boolean(exam.lock_study_content),
    enable_watermark: Boolean(exam.enable_watermark),
    proctor_rules: { ...defLevel.proctor_rules, ...(exam.proctor_rules || {}) },
    publish_mode: exam.publish_mode || "score_only",
  };
}

export function computeSelectedPoolAvailability(poolData, draft) {
  const avail = {
    mcq: { nhan_biet: 0, thong_hieu: 0, van_dung: 0, total: 0 },
    true_false: { nhan_biet: 0, thong_hieu: 0, van_dung: 0, total: 0 },
    short_answer: { nhan_biet: 0, thong_hieu: 0, van_dung: 0, total: 0 },
  };
  const topics = poolData?.topics || [];
  const selTopics = new Set(draft.selected_topics || []);
  const selLessons = new Set(draft.selected_lessons || []);

  topics.forEach((tp) => {
    if (selTopics.size > 0 && !selTopics.has(tp.id)) return;
    if (selLessons.size > 0) {
      (tp.lessons || []).forEach((ls) => {
        if (!selLessons.has(ls.id)) return;
        ["mcq", "true_false", "short_answer"].forEach((part) => {
          ["nhan_biet", "thong_hieu", "van_dung", "total"].forEach((k) => {
            avail[part][k] += Number(ls.counts?.[part]?.[k] || 0);
          });
        });
      });
    } else {
      ["mcq", "true_false", "short_answer"].forEach((part) => {
        ["nhan_biet", "thong_hieu", "van_dung", "total"].forEach((k) => {
          avail[part][k] += Number(tp.counts?.[part]?.[k] || 0);
        });
      });
    }
  });
  return avail;
}

export function renderRoomBuilderAndList({
  exams,
  poolData,
  draft,
  showForm,
  saving,
  roomSearch,
  roomStatusFilter,
  pgStore,
  mockPreviewModal,
}) {
  const allClasses = poolData?.classes || [];
  const allTopics = poolData?.topics || [];
  const allMocks = poolData?.mock_exams || [];

  const filteredRooms = (exams || []).filter((ex) => {
    if (roomStatusFilter && ex.effective_status !== roomStatusFilter) return false;
    if (roomSearch) {
      const q = roomSearch.toLowerCase();
      const hay = `${ex.title} ${ex.exam_uid} ${ex.topic_title || ""} ${ex.lesson_label || ""} ${(ex.allowed_classes || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const roomsPage = pgStore.paginate("er_rooms", filteredRooms, 8);

  const avail = computeSelectedPoolAvailability(poolData, draft);
  const st = draft.structure;
  const totQ = Number(st.mcq.count || 0) + Number(st.true_false.count || 0) + Number(st.short_answer.count || 0);
  const totPts = Number((Number(st.mcq.points || 0) + Number(st.true_false.points || 0) + Number(st.short_answer.points || 0)).toFixed(2));
  const targetPts = Number(st.target_total_points || 10);
  const ptsMismatch = draft.source_type !== "mock_exam" && Math.abs(totPts - targetPts) > 0.05;

  // Kiểm tra lệch ma trận & thiếu câu trong ngân hàng
  const matrixIssues = [];
  if (draft.source_type === "matrix" || (draft.source_type === "topic_bank" && draft.matrix.enabled)) {
    const partVi = { mcq: "Trắc nghiệm 4 đáp án", true_false: "Đúng / Sai", short_answer: "Trả lời ngắn" };
    const lvVi = { nhan_biet: "Nhận biết", thong_hieu: "Thông hiểu", van_dung: "Vận dụng" };
    ["mcq", "true_false", "short_answer"].forEach((part) => {
      const wantSum = Number(draft.matrix[part].nhan_biet || 0) + Number(draft.matrix[part].thong_hieu || 0) + Number(draft.matrix[part].van_dung || 0);
      const structCnt = Number(st[part].count || 0);
      if (wantSum !== structCnt) {
        matrixIssues.push(`${partVi[part]}: Ma trận (${wantSum} câu) chưa khớp Cấu trúc (${structCnt} câu).`);
      }
      ["nhan_biet", "thong_hieu", "van_dung"].forEach((lv) => {
        const w = Number(draft.matrix[part][lv] || 0);
        const h = Number(avail[part][lv] || 0);
        if (w > h) {
          matrixIssues.push(`Thiếu ${w - h} câu ${partVi[part]} mức ${lvVi[lv]} (cần ${w}, có ${h}).`);
        }
      });
    });
  } else if (draft.source_type === "topic_bank") {
    const partVi = { mcq: "Trắc nghiệm 4 đáp án", true_false: "Đúng / Sai", short_answer: "Trả lời ngắn" };
    ["mcq", "true_false", "short_answer"].forEach((part) => {
      const w = Number(st[part].count || 0);
      const h = Number(avail[part].total || 0);
      if (w > h) matrixIssues.push(`Thiếu ${w - h} câu ${partVi[part]} trong ngân hàng (cần ${w}, có ${h}).`);
    });
  }

  const filteredClasses = allClasses.filter((c) => {
    if (!draft.classSearch) return true;
    const q = draft.classSearch.toLowerCase();
    return `${c.class_name} ${(c.schools || []).join(" ")}`.toLowerCase().includes(q);
  });

  const filteredMocks = allMocks.filter((m) => {
    if (!draft.mockSearch) return true;
    const q = draft.mockSearch.toLowerCase();
    return `${m.title} ${m.code} ${m.subtitle} ${m.source_filename} ${m.created_at}`.toLowerCase().includes(q);
  });

  const lockedStruct = Boolean(draft.editingId && draft.hasStartedSessions);

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <!-- THANH HÀNH ĐỘNG ĐẦU MỤC -->
      <div class="card er-hero-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div>
            <h3 class="card-title" style="margin:0 0 4px;color:#0f4c46;">🛡 Trung tâm Quản lý Phòng Kiểm tra Trực tuyến</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-secondary);">
              Thiết lập phòng thi 6 trạng thái · Phân quyền lớp · Cấu trúc đề &amp; Ma trận 3 mức độ chặt · Chọn Đề Thi thử Tốt nghiệp · Trộn đề 5 chế độ · Quản lý đa lượt thi.
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn ${showForm ? "btn-secondary" : "btn-primary"} btn-sm" id="btn-er-toggle-form">
              ${showForm ? "✕ Đóng biểu mẫu" : "＋ Tạo phòng kiểm tra mới"}
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-er-refresh-rooms">↻ Làm mới</button>
          </div>
        </div>
      </div>

      ${
        showForm
          ? `
        <div class="card er-builder-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--border);">
            <div>
              <strong style="font-size:1.02rem;color:#0f4c46;">
                ${draft.editingId ? `✏️ Chỉnh sửa Phòng kiểm tra #${draft.editingId}` : "✨ Thiết lập Phòng kiểm tra mới"}
              </strong>
              ${lockedStruct ? `<div style="font-size:0.78rem;color:#b45309;margin-top:2px;">🔒 Phòng đã có học sinh làm bài: hệ thống khóa chỉnh sửa cấu trúc đề/ma trận để bảo toàn tính công bằng (vẫn cho sửa lịch đóng, gia hạn, PIN, công bố &amp; cách tính điểm).</div>` : ""}
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-er-cancel-edit">Huỷ</button>
          </div>

          <form id="er-room-form" style="display:flex;flex-direction:column;gap:16px;">
            <!-- BƯỚC 1: THÔNG TIN CHUNG & LỊCH MỞ/ĐÓNG -->
            <div class="er-section-box">
              <div class="er-section-title">1. Thông tin phòng kiểm tra &amp; Lịch mở / đóng (theo đồng hồ máy chủ)</div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
                <div class="form-group" style="margin:0;grid-column:span 2;">
                  <label>Tên phòng kiểm tra *</label>
                  <input class="form-control form-control-sm" id="er-f-title" value="${escapeHtml(draft.title)}" placeholder="VD: Kiểm tra giữa kì I — Sinh học 12 (Khối 12)" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Môn học</label>
                  <input class="form-control form-control-sm" id="er-f-subject" value="${escapeHtml(draft.subject)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Khối lớp</label>
                  <select class="form-control form-control-sm" id="er-f-grade">
                    ${["10", "11", "12"].map((g) => `<option value="${g}" ${draft.grade_level === g ? "selected" : ""}>Khối ${g}</option>`).join("")}
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Năm học</label>
                  <input class="form-control form-control-sm" id="er-f-year" value="${escapeHtml(draft.school_year)}" placeholder="2026-2027" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Trạng thái khởi tạo</label>
                  <select class="form-control form-control-sm" id="er-f-status">
                    <option value="draft" ${draft.room_status === "draft" ? "selected" : ""}>📝 Bản nháp (chưa hiện với HS)</option>
                    <option value="open" ${draft.room_status === "open" || draft.room_status === "scheduled" ? "selected" : ""}>▶ Kích hoạt / Mở phòng (hoặc Đã lên lịch)</option>
                    <option value="closed" ${draft.room_status === "closed" ? "selected" : ""}>⏹ Đóng phòng</option>
                    ${draft.editingId ? `<option value="ended" ${draft.room_status === "ended" ? "selected" : ""}>🏁 Kết thúc phòng</option>` : ""}
                  </select>
                </div>
              </div>
              <div class="form-group" style="margin:10px 0 0;">
                <label>Mô tả / Hướng dẫn cho học sinh</label>
                <textarea class="form-control form-control-sm" id="er-f-desc" rows="2" placeholder="Ghi chú phạm vi kiến thức, yêu cầu phòng thi...">${escapeHtml(draft.description)}</textarea>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-top:10px;">
                <div class="form-group" style="margin:0;">
                  <label>Ngày giờ mở phòng</label>
                  <input type="datetime-local" class="form-control form-control-sm" id="er-f-opens" value="${escapeHtml(draft.opens_at)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Ngày giờ đóng phòng</label>
                  <input type="datetime-local" class="form-control form-control-sm" id="er-f-closes" value="${escapeHtml(draft.closes_at)}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Thời gian làm bài (phút) *</label>
                  <input type="number" min="3" max="240" class="form-control form-control-sm" id="er-f-dur" value="${draft.duration_minutes}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Thời gian gia hạn (phút)</label>
                  <input type="number" min="0" max="180" class="form-control form-control-sm" id="er-f-extra" value="${draft.extra_minutes}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>
                    <input type="checkbox" id="er-f-use-pin" ${draft.use_pin ? "checked" : ""} /> Yêu cầu Mã PIN
                  </label>
                  <input type="text" maxlength="10" class="form-control form-control-sm" id="er-f-pin" value="${escapeHtml(draft.access_pin)}" placeholder="Để trống = tự sinh 6 số" ${!draft.use_pin ? "disabled" : ""} />
                </div>
              </div>
            </div>

            <!-- BƯỚC 2: PHÂN QUYỀN HỌC SINH THEO LỚP -->
            <div class="er-section-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <div class="er-section-title" style="margin:0;">2. Phân quyền học sinh theo lớp (kiểm tra chặt phía máy chủ)</div>
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;cursor:pointer;margin:0;">
                  <input type="checkbox" id="er-f-restrict-cls" ${draft.restrict_by_class ? "checked" : ""} />
                  Chỉ cho phép các lớp được chọn tham gia
                </label>
              </div>
              ${
                draft.restrict_by_class
                  ? `
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
                  <input type="text" class="form-control form-control-sm" id="er-cls-search" style="max-width:240px;" placeholder="Tìm nhanh tên lớp..." value="${escapeHtml(draft.classSearch)}" />
                  <button type="button" class="btn btn-secondary btn-sm" id="btn-er-cls-all">Chọn tất cả (${allClasses.length})</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="btn-er-cls-none">Bỏ chọn tất cả</button>
                  <span class="pill pill-primary">Đã chọn: ${draft.allowed_classes.length} lớp</span>
                </div>
                <div class="er-class-grid">
                  ${
                    filteredClasses.length
                      ? filteredClasses
                          .map((c) => {
                            const chk = draft.allowed_classes.includes(c.class_name);
                            return `
                              <label class="er-class-chip ${chk ? "is-checked" : ""}">
                                <input type="checkbox" data-er-cls="${escapeHtml(c.class_name)}" ${chk ? "checked" : ""} />
                                <span><strong>${escapeHtml(c.class_name)}</strong> <small>(${c.student_count} HS)</small></span>
                              </label>
                            `;
                          })
                          .join("")
                      : `<span style="font-size:0.82rem;color:var(--text-muted);">Không tìm thấy lớp phù hợp.</span>`
                  }
                </div>
              `
                  : `<div style="font-size:0.81rem;color:var(--text-muted);">Đang mở cho <strong>tất cả các lớp</strong> trong hệ thống. Bật tùy chọn trên để giới hạn chỉ 1 hoặc nhiều lớp cụ thể.</div>`
              }
            </div>

            <!-- BƯỚC 3: NGUỒN ĐỀ, CẤU TRÚC LINH HOẠT & MA TRẬN 3 MỨC ĐỘ CHẶT -->
            <div class="er-section-box" style="${lockedStruct ? "opacity:0.75;pointer-events:none;" : ""}">
              <div class="er-section-title">3. Nguồn đề thi, Cấu trúc câu hỏi &amp; Ma trận 3 mức độ</div>
              <div class="segmented" style="margin-bottom:12px;flex-wrap:wrap;">
                <button type="button" class="seg-btn ${draft.source_type === "matrix" ? "active" : ""}" data-er-source="matrix">📐 Tạo đề theo Ma trận 3 mức độ chặt</button>
                <button type="button" class="seg-btn ${draft.source_type === "topic_bank" ? "active" : ""}" data-er-source="topic_bank">📚 Ngân hàng câu hỏi (Cấu trúc linh hoạt)</button>
                <button type="button" class="seg-btn ${draft.source_type === "mock_exam" ? "active" : ""}" data-er-source="mock_exam">🎓 Chọn từ mục Thi thử Tốt nghiệp (${allMocks.length})</button>
              </div>

              ${
                draft.source_type === "mock_exam"
                  ? `
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;">
                  <input type="text" class="form-control form-control-sm" id="er-mock-search" style="max-width:320px;" placeholder="Tìm đề theo tên, mã đề (TT-01), chủ đề, năm học..." value="${escapeHtml(draft.mockSearch)}" />
                  <span style="font-size:0.79rem;color:var(--text-muted);">Giữ nguyên nội dung, đáp án và thang điểm đề gốc — không ghi đè đề gốc.</span>
                </div>
                <div class="er-mock-list">
                  ${
                    filteredMocks.length
                      ? filteredMocks
                          .map((m) => {
                            const sel = Number(draft.mock_exam_id) === Number(m.id);
                            return `
                              <div class="er-mock-item ${sel ? "is-selected" : ""}">
                                <div style="flex:1;min-width:220px;">
                                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                    <span class="rt-num-badge is-teal">${escapeHtml(m.code)}</span>
                                    <strong>${escapeHtml(m.title)}</strong>
                                    <span class="pill pill-muted">${m.question_count} câu · ${m.max_score}đ · ${m.duration_minutes}p</span>
                                  </div>
                                  <div style="font-size:0.78rem;color:var(--text-muted);margin-top:3px;">
                                    I. TN: ${m.mcq_count} câu · II. Đ/S: ${m.tf_count} câu · III. TLN: ${m.sa_count} câu${m.subtitle ? ` · ${escapeHtml(m.subtitle)}` : ""}
                                  </div>
                                </div>
                                <div style="display:flex;gap:6px;">
                                  <button type="button" class="btn btn-secondary btn-sm" data-er-preview-mock="${m.id}">👁 Xem trước</button>
                                  <button type="button" class="btn ${sel ? "btn-primary" : "btn-soft"} btn-sm" data-er-pick-mock="${m.id}">${sel ? "✓ Đã chọn" : "Chọn đề này"}</button>
                                </div>
                              </div>
                            `;
                          })
                          .join("")
                      : `<div style="padding:18px;text-align:center;color:var(--text-muted);">Chưa có đề nào trong mục Thi thử Tốt nghiệp phù hợp tìm kiếm.</div>`
                  }
                </div>
              `
                  : `
                <!-- Chọn Chủ đề & Bài học nguồn -->
                <div style="margin-bottom:12px;">
                  <div style="font-size:0.8rem;font-weight:700;margin-bottom:6px;color:#0f4c46;">Chọn Chủ đề &amp; Bài học nguồn câu hỏi (có sẵn đáp án):</div>
                  <div class="er-topics-picker">
                    ${allTopics
                      .map((tp) => {
                        const tpChecked = draft.selected_topics.includes(tp.id);
                        return `
                          <div class="er-topic-box ${tpChecked ? "is-active" : ""}">
                            <label style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:0.82rem;cursor:pointer;margin:0;">
                              <input type="checkbox" data-er-topic="${escapeHtml(tp.id)}" ${tpChecked ? "checked" : ""} />
                              <span>${escapeHtml(tp.title)}</span>
                              <small style="color:var(--text-muted);font-weight:500;">(TN:${tp.counts.mcq.total} · ĐS:${tp.counts.true_false.total} · TLN:${tp.counts.short_answer.total})</small>
                            </label>
                            ${
                              tpChecked && (tp.lessons || []).length
                                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;padding-left:20px;">
                                     ${tp.lessons
                                       .map((ls) => {
                                         const lChk = draft.selected_lessons.includes(ls.id);
                                         return `
                                           <label class="er-lesson-tag ${lChk ? "is-checked" : ""}">
                                             <input type="checkbox" data-er-lesson="${escapeHtml(ls.id)}" ${lChk ? "checked" : ""} />
                                             <span>${escapeHtml(ls.number || ls.title)} <small>(${ls.counts.mcq.total}/${ls.counts.true_false.total}/${ls.counts.short_answer.total})</small></span>
                                           </label>
                                         `;
                                       })
                                       .join("")}
                                   </div>`
                                : ""
                            }
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                  <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px;">Mẹo: Nếu chỉ chọn Chủ đề mà không tick riêng từng bài, hệ thống lấy toàn bộ câu hỏi của các Chủ đề đã chọn.</div>
                </div>

                <!-- Cấu trúc đề thi linh hoạt + Preset nhanh -->
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                  <strong style="font-size:0.84rem;">Cấu trúc số câu &amp; điểm từng phần (đặt 0 để bỏ qua phần):</strong>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-secondary btn-sm" data-er-preset="combined">Preset Tổng hợp (18-4-6 = 10đ)</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-er-preset="mcq20">TN 20 câu (10đ)</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-er-preset="mcq40">TN 40 câu (10đ)</button>
                    <button type="button" class="btn btn-soft btn-sm" id="btn-er-autofill-matrix">↻ Khớp ma trận từ kho</button>
                  </div>
                </div>

                <div class="rt-table-wrap" style="margin-bottom:10px;">
                  <table class="rt-table">
                    <thead>
                      <tr>
                        <th>Phần câu hỏi</th>
                        <th>Số câu yêu cầu</th>
                        <th>Điểm phần</th>
                        ${
                          draft.source_type === "matrix"
                            ? `<th>Nhận biết <small>(Có sẵn)</small></th><th>Thông hiểu <small>(Có sẵn)</small></th><th>Vận dụng <small>(Có sẵn)</small></th><th>Tổng ma trận</th>`
                            : `<th>Sẵn có trong kho</th>`
                        }
                      </tr>
                    </thead>
                    <tbody>
                      ${[
                        { k: "mcq", label: "Phần I. Trắc nghiệm 4 đáp án" },
                        { k: "true_false", label: "Phần II. Trắc nghiệm Đúng / Sai" },
                        { k: "short_answer", label: "Phần III. Trả lời ngắn" },
                      ]
                        .map((p) => {
                          const cnt = Number(st[p.k].count || 0);
                          const pts = Number(st[p.k].points || 0);
                          const avP = avail[p.k];
                          const mxP = draft.matrix[p.k];
                          const mxSum = Number(mxP.nhan_biet || 0) + Number(mxP.thong_hieu || 0) + Number(mxP.van_dung || 0);
                          const mxMatch = mxSum === cnt;
                          return `
                            <tr>
                              <td><strong>${p.label}</strong></td>
                              <td><input type="number" min="0" max="200" class="form-control form-control-sm" style="width:82px;" data-er-st-cnt="${p.k}" value="${cnt}" /></td>
                              <td><input type="number" min="0" max="100" step="0.25" class="form-control form-control-sm" style="width:88px;" data-er-st-pts="${p.k}" value="${pts}" ${cnt === 0 ? "disabled" : ""} /></td>
                              ${
                                draft.source_type === "matrix"
                                  ? ["nhan_biet", "thong_hieu", "van_dung"]
                                      .map((lv) => {
                                        const w = Number(mxP[lv] || 0);
                                        const h = Number(avP[lv] || 0);
                                        const short = w > h;
                                        return `
                                          <td>
                                            <div style="display:flex;align-items:center;gap:6px;">
                                              <input type="number" min="0" max="200" class="form-control form-control-sm" style="width:66px;${short ? "border-color:#dc2626;background:#fef2f2;" : ""}" data-er-mx="${p.k}:${lv}" value="${w}" />
                                              <small style="color:${short ? "#dc2626;font-weight:700" : "var(--text-muted)"};">/ ${h}${short ? ` (thiếu ${w - h})` : ""}</small>
                                            </div>
                                          </td>
                                        `;
                                      })
                                      .join("") +
                                    `<td><span class="rt-num-badge ${mxMatch ? "is-teal" : "is-red"}">${mxSum} / ${cnt}</span></td>`
                                  : `<td><span class="rt-num-badge ${cnt > avP.total ? "is-red" : "is-teal"}">${avP.total} câu sẵn có${cnt > avP.total ? ` (thiếu ${cnt - avP.total})` : ""}</span></td>`
                              }
                            </tr>
                          `;
                        })
                        .join("")}
                      <tr style="background:#f8fafc;font-weight:700;">
                        <td>TỔNG CỘNG ĐỀ THI</td>
                        <td><span class="rt-num-badge ${totQ > 0 ? "is-teal" : "is-red"}">${totQ} câu</span></td>
                        <td>
                          <div style="display:flex;align-items:center;gap:6px;">
                            <span class="rt-num-badge ${ptsMismatch ? "is-red" : "is-green"}">${totPts} đ</span>
                            <small style="font-weight:500;">/ Thang:</small>
                            <input type="number" min="1" max="100" step="0.5" class="form-control form-control-sm" style="width:66px;" id="er-f-target-pts" value="${targetPts}" />
                          </div>
                        </td>
                        <td colspan="${draft.source_type === "matrix" ? 4 : 1}" style="font-size:0.78rem;color:${ptsMismatch || matrixIssues.length ? "#b91c1c" : "#15803d"};">
                          ${
                            ptsMismatch
                              ? `⚠️ Tổng điểm các phần (${totPts}đ) chưa bằng thang điểm (${targetPts}đ).`
                              : matrixIssues.length
                              ? `⚠️ ${escapeHtml(matrixIssues[0])}${matrixIssues.length > 1 ? ` (+${matrixIssues.length - 1} cảnh báo khác)` : ""}`
                              : "✓ Cấu trúc đề & nguồn câu hỏi hoàn toàn hợp lệ!"
                          }
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              `
              }
            </div>

            <!-- BƯỚC 4: TRỘN ĐỀ & QUẢN LÝ SỐ LƯỢT THI -->
            <div class="er-section-box">
              <div class="er-section-title">4. Chế độ trộn đề &amp; Quản lý nhiều lượt thi</div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;">
                <div class="form-group" style="margin:0;">
                  <label>Chế độ trộn đề</label>
                  <select class="form-control form-control-sm" id="er-f-shuffle" ${lockedStruct ? "disabled" : ""}>
                    ${Object.entries(SHUFFLE_MODE_LABELS)
                      .map(([k, v]) => `<option value="${k}" ${draft.shuffle_mode === k ? "selected" : ""}>${escapeHtml(v)}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Chính sách lượt làm bài</label>
                  <select class="form-control form-control-sm" id="er-f-retake-pol">
                    ${Object.entries(RETAKE_POLICY_LABELS)
                      .map(([k, v]) => `<option value="${k}" ${draft.retake_policy === k ? "selected" : ""}>${escapeHtml(v)}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Số lượt tối đa</label>
                  <input type="number" min="1" max="20" class="form-control form-control-sm" id="er-f-max-att" value="${draft.retake_policy === "single" ? 1 : draft.max_attempts}" ${draft.retake_policy === "single" ? "disabled" : ""} />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Cách tính điểm chính thức</label>
                  <select class="form-control form-control-sm" id="er-f-scoring">
                    ${Object.entries(SCORING_POLICY_LABELS)
                      .map(([k, v]) => `<option value="${k}" ${draft.scoring_policy === k ? "selected" : ""}>${escapeHtml(v)}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Điểm đạt yêu cầu</label>
                  <input type="number" min="0" max="100" step="0.25" class="form-control form-control-sm" id="er-f-pass" value="${draft.pass_score}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Chế độ công bố kết quả (4 mức)</label>
                  <select class="form-control form-control-sm" id="er-f-publish">
                    ${Object.entries(PUBLISH_MODE_LABELS)
                      .map(([k, v]) => `<option value="${k}" ${draft.publish_mode === k ? "selected" : ""}>${escapeHtml(v)}</option>`)
                      .join("")}
                  </select>
                </div>
              </div>
              ${
                draft.retake_policy === "scheduled"
                  ? `
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;">
                  <div class="form-group" style="margin:0;">
                    <label>Lịch mở làm lại từ</label>
                    <input type="datetime-local" class="form-control form-control-sm" id="er-f-rt-open" value="${escapeHtml(draft.retake_opens_at)}" />
                  </div>
                  <div class="form-group" style="margin:0;">
                    <label>Lịch đóng làm lại đến</label>
                    <input type="datetime-local" class="form-control form-control-sm" id="er-f-rt-close" value="${escapeHtml(draft.retake_closes_at)}" />
                  </div>
                </div>
              `
                  : ""
              }
            </div>

            <!-- BƯỚC 5: QUY CHẾ CHỐNG GIAN LẬN 3 MỨC & TÙY CHỈNH QUY TẮC -->
            <div class="er-section-box">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                <div class="er-section-title" style="margin:0;">5. Quy chế chống gian lận &amp; Giám sát trực tiếp</div>
                <div style="display:flex;gap:6px;">
                  ${[
                    { k: "basic", l: "🟢 Cơ bản" },
                    { k: "enhanced", l: "🟡 Tăng cường" },
                    { k: "strict", l: "🔴 Nghiêm ngặt" },
                  ]
                    .map(
                      (lv) =>
                        `<button type="button" class="btn btn-sm ${draft.proctor_level === lv.k ? "btn-primary" : "btn-secondary"}" data-er-plevel="${lv.k}">${lv.l}</button>`
                    )
                    .join("")}
                </div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:10px;">
                <div class="form-group" style="margin:0;">
                  <label>Ngưỡng cảnh báo vi phạm</label>
                  <input type="number" min="1" max="20" class="form-control form-control-sm" id="er-f-maxv" value="${draft.max_violations}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Tổng giây rời màn hình tối đa</label>
                  <input type="number" min="5" max="600" class="form-control form-control-sm" id="er-f-maxa" value="${draft.max_away_seconds}" />
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Hành động khi vượt ngưỡng</label>
                  <select class="form-control form-control-sm" id="er-f-limit-act">
                    <option value="warn_only" ${draft.proctor_rules.limit_action === "warn_only" ? "selected" : ""}>Chỉ cảnh báo &amp; lưu nhật ký</option>
                    <option value="flag" ${draft.proctor_rules.limit_action === "flag" ? "selected" : ""}>Gắn cờ nghi vấn cho GV</option>
                    <option value="auto_submit" ${draft.proctor_rules.limit_action === "auto_submit" ? "selected" : ""}>Tự động thu bài ngay</option>
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Xử lý đa thiết bị đồng thời</label>
                  <select class="form-control form-control-sm" id="er-f-md-pol">
                    <option value="kick_old" ${draft.proctor_rules.multi_device_policy === "kick_old" ? "selected" : ""}>Đăng xuất thiết bị cũ &amp; báo GV</option>
                    <option value="block_new" ${draft.proctor_rules.multi_device_policy === "block_new" ? "selected" : ""}>Chặn thiết bị thứ 2 đăng nhập</option>
                    <option value="flag_only" ${draft.proctor_rules.multi_device_policy === "flag_only" ? "selected" : ""}>Chỉ ghi nhận &amp; cảnh báo</option>
                  </select>
                </div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:6px;font-size:0.8rem;padding:10px;border-radius:8px;background:#f8fafc;border:1px solid var(--border);">
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_tab_switch" ${draft.proctor_rules.track_tab_switch ? "checked" : ""} /> Ghi nhận chuyển tab</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_window_blur" ${draft.proctor_rules.track_window_blur ? "checked" : ""} /> Ghi nhận rời cửa sổ thi</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_page_leave" ${draft.proctor_rules.track_page_leave ? "checked" : ""} /> Ghi nhận thoát trang (kỹ thuật)</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_abnormal_reload" ${draft.proctor_rules.track_abnormal_reload ? "checked" : ""} /> Ghi nhận tải lại trang bất thường</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_disconnect" ${draft.proctor_rules.track_disconnect ? "checked" : ""} /> Ghi nhận mất kết nối mạng</label>
                <label class="er-chk-inline"><input type="checkbox" id="er-f-fs" ${draft.require_fullscreen ? "checked" : ""} /> Bắt buộc Toàn màn hình (Desktop)</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_split_screen" ${draft.proctor_rules.track_split_screen ? "checked" : ""} /> Phát hiện chia đôi màn hình</label>
                <label class="er-chk-inline"><input type="checkbox" id="er-f-lock-dev" ${draft.lock_single_device ? "checked" : ""} /> Khóa 1 thiết bị duy nhất</label>
                <label class="er-chk-inline"><input type="checkbox" id="er-f-lock-study" ${draft.lock_study_content ? "checked" : ""} /> Khóa Lý thuyết &amp; HTKT khi thi</label>
                <label class="er-chk-inline"><input type="checkbox" id="er-f-wm" ${draft.enable_watermark ? "checked" : ""} /> Watermark SBD &amp; Họ tên</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_copy" ${draft.proctor_rules.track_copy ? "checked" : ""} /> Chặn sao chép / in đề</label>
                <label class="er-chk-inline"><input type="checkbox" data-er-rule="track_devtools" ${draft.proctor_rules.track_devtools ? "checked" : ""} /> Phát hiện F12 / DevTools</label>
              </div>
              <div style="font-size:0.75rem;color:var(--text-muted);margin-top:6px;">
                ℹ️ Lưu ý: Các sự kiện kỹ thuật (mất kết nối mạng, tải lại trang...) được ghi nhận phục vụ theo dõi và khôi phục bài làm, <strong>không</strong> tự động kết luận gian lận.
              </div>
            </div>

            <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary" id="btn-er-cancel-edit-bottom">Huỷ</button>
              <button type="submit" class="btn btn-primary" ${saving || ptsMismatch || matrixIssues.length > 0 ? "disabled" : ""}>
                ${saving ? "Đang lưu phòng..." : draft.editingId ? "💾 LƯU CẬP NHẬT PHÒNG THI" : "🛡 XÁC NHẬN TẠO PHÒNG KIỂM TRA"}
              </button>
            </div>
          </form>
        </div>
      `
          : ""
      }

      <!-- DANH SÁCH PHÒNG KIỂM TRA -->
      <div class="card">
        <div class="rt-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 2px;">Danh sách Phòng kiểm tra (${filteredRooms.length})</h3>
            <p style="margin:0;font-size:0.81rem;color:var(--text-muted);">
              Theo dõi 6 trạng thái phòng, chuyển nhanh sang Giám sát trực tiếp, Quản lý lượt thi hoặc Báo cáo Excel.
            </p>
          </div>
          <div class="rt-toolbar" style="flex-wrap:wrap;">
            <input type="text" class="form-control form-control-sm" id="er-room-search" style="width:210px;" placeholder="Tìm tên phòng, mã phòng, lớp..." value="${escapeHtml(roomSearch)}" />
            <select class="form-control form-control-sm" id="er-room-status-filter" style="width:auto;">
              <option value="">Tất cả trạng thái</option>
              ${Object.entries(ROOM_STATUS_BADGE)
                .map(([k, v]) => `<option value="${k}" ${roomStatusFilter === k ? "selected" : ""}>${v.label}</option>`)
                .join("")}
            </select>
          </div>
        </div>

        <div class="rt-table-wrap">
          <table class="rt-table er-rooms-table">
            <thead>
              <tr>
                <th>Phòng kiểm tra</th>
                <th>Đề &amp; Phân lớp</th>
                <th>Lịch &amp; Bài làm</th>
                <th>Trạng thái</th>
                <th style="width:44px;text-align:right;"></th>
              </tr>
            </thead>
            <tbody>
              ${
                roomsPage.items.length
                  ? roomsPage.items
                      .map((ex) => {
                        const badge = ROOM_STATUS_BADGE[ex.effective_status] || ROOM_STATUS_BADGE.open;
                        const est = ex.stats || { in_progress: 0, submitted: 0, flagged: 0, unique_students: 0 };
                        const stObj = ex.structure || {};
                        const totQRoom = stObj.total_questions || (Number(stObj.mcq?.count || 0) + Number(stObj.true_false?.count || 0) + Number(stObj.short_answer?.count || 0));
                        const srcShort =
                          ex.source_type === "mock_exam"
                            ? "🎓 Thi thử TN"
                            : ex.source_type === "matrix"
                            ? "📐 Ma trận"
                            : "📚 Ngân hàng";
                        const classSummary = ex.restrict_by_class
                          ? `${(ex.allowed_classes || []).slice(0, 2).map(escapeHtml).join(", ")}${(ex.allowed_classes || []).length > 2 ? ` +${ex.allowed_classes.length - 2}` : ""}`
                          : "Tất cả lớp";
                        const openText = compactDateVN(ex.opens_at) || "Ngay lập tức";
                        const closeText = compactDateVN(ex.closes_at) || "Đóng thủ công";
                        const pubShort = PUBLISH_MODE_SHORT[ex.publish_mode] || PUBLISH_MODE_SHORT.hidden;
                        return `
                          <tr>
                            <td>
                              <div class="rt-stack">
                                <button type="button" class="rt-primary-link" data-er-open-live="${ex.id}" title="Mở Giám sát trực tiếp">${escapeHtml(ex.title)}</button>
                                <span class="rt-sub">
                                  <code class="er-uid-code">${escapeHtml(ex.exam_uid)}</code>
                                  · ${escapeHtml(ex.subject || "Sinh học 12")} · Khối ${escapeHtml(ex.grade_level || "12")}${ex.school_year ? ` · ${escapeHtml(ex.school_year)}` : ""}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-stack">
                                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                  <span class="rt-num-badge is-blue" style="width:fit-content;">${srcShort}</span>
                                  <span style="font-size:0.78rem;color:var(--text-main);font-weight:600;">${totQRoom} câu · ${ex.duration_minutes}${ex.extra_minutes ? `+${ex.extra_minutes}` : ""}p · ${stObj.total_points || 10}đ</span>
                                </div>
                                <span class="rt-sub">
                                  ${classSummary}${ex.access_pin ? ` · <button type="button" class="er-pin-chip" data-er-copy-pin="${escapeHtml(ex.access_pin)}" title="Nhấn để sao chép Mã PIN">PIN: ${escapeHtml(ex.access_pin)} 📋</button>` : ""}
                                </span>
                              </div>
                            </td>
                            <td class="er-sched-cell">
                              <div class="rt-stack" style="gap:2px;">
                                <span class="er-sched-line"><span class="er-sched-k">Mở:</span> <strong>${openText}</strong></span>
                                <span class="er-sched-line"><span class="er-sched-k">Đóng:</span> <strong>${closeText}</strong></span>
                                <span class="er-sched-stats">Đang thi <strong>${est.in_progress}</strong> · Đã nộp <strong>${est.submitted}</strong> · Tối đa <strong>${ex.max_attempts || 1} lượt</strong></span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack" style="gap:4px;">
                                <span class="rt-num-badge ${badge.cls}" style="width:fit-content;">● ${badge.label}</span>
                                <button type="button" class="er-pub-chip ${pubShort.cls}" data-er-pub-menu="${ex.id}" aria-haspopup="menu" aria-expanded="false" title="Đổi chế độ công bố điểm & đáp án">${pubShort.text} ▾</button>
                                ${est.flagged > 0 ? `<span class="rt-sub" style="color:#b91c1c;font-weight:700;">🔴 ${est.flagged} nghi vấn</span>` : ""}
                              </div>
                            </td>
                            <td style="text-align:right;white-space:nowrap;">
                              ${kebabButtonHtml(`data-er-room-menu="${ex.id}"`)}
                            </td>
                          </tr>
                        `;
                      })
                      .join("")
                  : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:26px;">Chưa có phòng kiểm tra nào. Nhấn <strong>＋ Tạo phòng kiểm tra mới</strong> để bắt đầu.</td></tr>`
              }
            </tbody>
          </table>
        </div>
        ${renderAntdPagination(roomsPage, { unitLabel: "phòng kiểm tra", sizeOptions: [8, 10, 20, 50] })}
      </div>

      ${mockPreviewModal ? renderMockPreviewModal(mockPreviewModal) : ""}
    </div>
  `;
}

function renderMockPreviewModal(modal) {
  const ex = modal.data;
  const content = ex?.content || {};
  const mcqs = content.mcq || [];
  const tfs = content.true_false || [];
  const sas = content.short_answer || [];
  return `
    <div class="analytics-modal-backdrop" id="er-mock-preview-backdrop">
      <div class="analytics-modal-box" style="max-width:860px;" role="dialog" aria-modal="true">
        <div class="analytics-modal-head">
          <div>
            <h3 style="margin:0 0 2px;">🎓 Xem trước Đề Thi thử Tốt nghiệp${ex ? ` — ${escapeHtml(ex.title)}` : ""}</h3>
            ${ex ? `<div style="font-size:0.8rem;color:var(--text-muted);">Phần I: ${mcqs.length} câu · Phần II: ${tfs.length} câu · Phần III: ${sas.length} câu · Thời lượng gốc: ${ex.duration_minutes} phút</div>` : ""}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-er-close-mock-pv">✕ Đóng</button>
        </div>
        <div class="analytics-modal-body" style="max-height:70vh;overflow:auto;">
          ${
            modal.loading
              ? `<div style="text-align:center;padding:30px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải đề thi...</div>`
              : modal.error
              ? `<div style="color:var(--red);">${escapeHtml(modal.error)}</div>`
              : `
                ${mcqs.length ? `<h4 style="margin:0 0 8px;color:#0f4c46;">PHẦN I. Trắc nghiệm 4 đáp án (${mcqs.length} câu)</h4>` : ""}
                ${mcqs
                  .slice(0, 12)
                  .map(
                    (q, i) => `
                  <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;font-size:0.84rem;">
                    <div><strong>Câu ${i + 1}:</strong> ${formatBioHtml(q.question || "")}</div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:4px;">
                      ${(q.options || [])
                        .map(
                          (o, oi) =>
                            `<div style="${oi === q.correct_index ? "color:#15803d;font-weight:700;" : ""}">${String.fromCharCode(65 + oi)}. ${formatBioHtml(o)}</div>`
                        )
                        .join("")}
                    </div>
                  </div>
                `
                  )
                  .join("")}
                ${mcqs.length > 12 ? `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">... và ${mcqs.length - 12} câu Phần I khác.</div>` : ""}
                ${tfs.length ? `<h4 style="margin:12px 0 8px;color:#0f4c46;">PHẦN II. Trắc nghiệm Đúng / Sai (${tfs.length} câu)</h4>` : ""}
                ${tfs
                  .map(
                    (q, i) => `
                  <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;font-size:0.84rem;">
                    <div><strong>Câu ${i + 1}:</strong> ${formatBioHtml(q.stem || q.question || "")}</div>
                    ${(q.statements || [])
                      .map(
                        (s) =>
                          `<div style="margin-top:3px;"><strong>${escapeHtml(s.key)})</strong> ${formatBioHtml(s.text || "")} — <strong style="color:${s.answer ? "#15803d" : "#b91c1c"};">${s.answer ? "Đúng" : "Sai"}</strong></div>`
                      )
                      .join("")}
                  </div>
                `
                  )
                  .join("")}
                ${sas.length ? `<h4 style="margin:12px 0 8px;color:#0f4c46;">PHẦN III. Trả lời ngắn (${sas.length} câu)</h4>` : ""}
                ${sas
                  .map(
                    (q, i) => `
                  <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;font-size:0.84rem;">
                    <div><strong>Câu ${i + 1}:</strong> ${formatBioHtml(q.question || "")}</div>
                    <div style="color:#15803d;font-weight:700;margin-top:3px;">Đáp án: ${escapeHtml((q.accepted_answers || []).join(" | "))}</div>
                  </div>
                `
                  )
                  .join("")}
              `
          }
        </div>
      </div>
    </div>
  `;
}

export function applyProctorLevelPreset(draft, level) {
  const lv = PROCTOR_LEVEL_DEFAULTS[level] ? level : "enhanced";
  const p = JSON.parse(JSON.stringify(PROCTOR_LEVEL_DEFAULTS[lv]));
  draft.proctor_level = lv;
  draft.require_fullscreen = p.require_fullscreen;
  draft.max_violations = p.max_violations;
  draft.max_away_seconds = p.max_away_seconds;
  draft.auto_submit_on_limit = p.auto_submit_on_limit;
  draft.lock_single_device = p.lock_single_device;
  draft.lock_study_content = p.lock_study_content;
  draft.enable_watermark = p.enable_watermark;
  draft.proctor_rules = p.proctor_rules;
}

export function buildRoomPayloadFromDraft(draft) {
  const st = draft.structure;
  const payload = {
    title: String(draft.title || "").trim(),
    description: String(draft.description || "").trim(),
    subject: String(draft.subject || "Sinh học 12").trim(),
    grade_level: String(draft.grade_level || "12").trim(),
    school_year: String(draft.school_year || "").trim(),
    room_status: draft.room_status || "open",
    duration_minutes: Math.max(3, Number(draft.duration_minutes || 15)),
    extra_minutes: Math.max(0, Number(draft.extra_minutes || 0)),
    opens_at: fromDatetimeLocalToVnIso(draft.opens_at),
    closes_at: fromDatetimeLocalToVnIso(draft.closes_at),
    use_pin: Boolean(draft.use_pin),
    access_pin: draft.use_pin ? String(draft.access_pin || "").trim() : "",
    restrict_by_class: Boolean(draft.restrict_by_class),
    allowed_classes: draft.restrict_by_class ? [...(draft.allowed_classes || [])] : [],

    max_attempts: draft.retake_policy === "single" ? 1 : Math.max(1, Number(draft.max_attempts || 1)),
    retake_policy: draft.retake_policy || "single",
    pass_score: Number(draft.pass_score ?? 5.0),
    retake_opens_at: fromDatetimeLocalToVnIso(draft.retake_opens_at),
    retake_closes_at: fromDatetimeLocalToVnIso(draft.retake_closes_at),
    scoring_policy: draft.scoring_policy || "highest",

    proctor_level: draft.proctor_level || "enhanced",
    proctor_rules: { ...(draft.proctor_rules || {}) },
    require_fullscreen: Boolean(draft.require_fullscreen),
    max_violations: Math.max(1, Number(draft.max_violations || 3)),
    max_away_seconds: Math.max(5, Number(draft.max_away_seconds || 15)),
    auto_submit_on_limit: draft.proctor_rules?.limit_action === "auto_submit",
    lock_single_device: Boolean(draft.lock_single_device),
    lock_study_content: Boolean(draft.lock_study_content),
    enable_watermark: Boolean(draft.enable_watermark),
    publish_mode: draft.publish_mode || "score_only",
  };

  // Chỉ gửi trường cấu trúc khi tạo mới hoặc chưa có bài làm
  if (!draft.editingId || !draft.hasStartedSessions) {
    payload.source_type = draft.source_type;
    payload.topic_id = draft.selected_topics?.[0] || draft.topic_id || "chu-de-1";
    payload.selected_topics = [...(draft.selected_topics || [])];
    payload.selected_lessons = [...(draft.selected_lessons || [])];
    payload.mock_exam_id = draft.source_type === "mock_exam" ? draft.mock_exam_id : null;
    payload.quiz_type = "custom";
    payload.mcq_count = Number(st.mcq.count || 0);
    payload.shuffle_mode = draft.shuffle_mode || "options_only";
    payload.structure = {
      mode: st.mode || "custom",
      mcq: { count: Number(st.mcq.count || 0), points: Number(st.mcq.count || 0) > 0 ? Number(st.mcq.points || 0) : 0 },
      true_false: { count: Number(st.true_false.count || 0), points: Number(st.true_false.count || 0) > 0 ? Number(st.true_false.points || 0) : 0 },
      short_answer: { count: Number(st.short_answer.count || 0), points: Number(st.short_answer.count || 0) > 0 ? Number(st.short_answer.points || 0) : 0 },
      target_total_points: Number(st.target_total_points || 10),
    };
    payload.matrix = {
      enabled: draft.source_type === "matrix",
      strict: true,
      mcq: { ...draft.matrix.mcq },
      true_false: { ...draft.matrix.true_false },
      short_answer: { ...draft.matrix.short_answer },
    };
  }
  return payload;
}

export function bindRoomBuilderEvents(container, ctx) {
  const { draft, poolData, render, showToast, onReloadRooms, onSwitchTab, onOpenMockPreview } = ctx;

  container.querySelector("#btn-er-toggle-form")?.addEventListener("click", () => {
    ctx.toggleForm();
  });
  container.querySelector("#btn-er-refresh-rooms")?.addEventListener("click", () => onReloadRooms(true));
  container.querySelector("#btn-er-cancel-edit")?.addEventListener("click", () => ctx.cancelForm());
  container.querySelector("#btn-er-cancel-edit-bottom")?.addEventListener("click", () => ctx.cancelForm());

  container.querySelector("#er-room-search")?.addEventListener("input", (e) => {
    ctx.setRoomSearch(e.target.value);
  });
  container.querySelector("#er-room-status-filter")?.addEventListener("change", (e) => {
    ctx.setRoomStatusFilter(e.target.value);
  });

  // Sync text/number inputs cleanly without losing focus unnecessarily
  const bindVal = (sel, fn) => {
    const el = container.querySelector(sel);
    if (el) el.addEventListener("input", () => fn(el.value));
  };
  const bindChg = (sel, fn) => {
    const el = container.querySelector(sel);
    if (el) el.addEventListener("change", () => fn(el));
  };

  bindVal("#er-f-title", (v) => (draft.title = v));
  bindVal("#er-f-desc", (v) => (draft.description = v));
  bindVal("#er-f-subject", (v) => (draft.subject = v));
  bindChg("#er-f-grade", (el) => (draft.grade_level = el.value));
  bindVal("#er-f-year", (v) => (draft.school_year = v));
  bindChg("#er-f-status", (el) => (draft.room_status = el.value));
  bindChg("#er-f-opens", (el) => (draft.opens_at = el.value));
  bindChg("#er-f-closes", (el) => (draft.closes_at = el.value));
  bindVal("#er-f-dur", (v) => (draft.duration_minutes = Math.max(3, parseInt(v || "15", 10) || 15)));
  bindVal("#er-f-extra", (v) => (draft.extra_minutes = Math.max(0, parseInt(v || "0", 10) || 0)));
  bindChg("#er-f-use-pin", (el) => {
    draft.use_pin = el.checked;
    render();
  });
  bindVal("#er-f-pin", (v) => (draft.access_pin = v));

  bindChg("#er-f-restrict-cls", (el) => {
    draft.restrict_by_class = el.checked;
    render();
  });
  container.querySelector("#er-cls-search")?.addEventListener("input", (e) => {
    draft.classSearch = e.target.value;
    render();
    const inp = container.querySelector("#er-cls-search");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  container.querySelector("#btn-er-cls-all")?.addEventListener("click", () => {
    draft.allowed_classes = (poolData?.classes || []).map((c) => c.class_name);
    render();
  });
  container.querySelector("#btn-er-cls-none")?.addEventListener("click", () => {
    draft.allowed_classes = [];
    render();
  });
  container.querySelectorAll("[data-er-cls]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const cn = cb.dataset.erCls;
      if (cb.checked) {
        if (!draft.allowed_classes.includes(cn)) draft.allowed_classes.push(cn);
      } else {
        draft.allowed_classes = draft.allowed_classes.filter((x) => x !== cn);
      }
      render();
    });
  });

  // Source selector
  container.querySelectorAll("[data-er-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draft.source_type = btn.dataset.erSource;
      draft.matrix.enabled = draft.source_type === "matrix";
      render();
    });
  });

  // Mock exam search & select & preview
  container.querySelector("#er-mock-search")?.addEventListener("input", (e) => {
    draft.mockSearch = e.target.value;
    render();
    const inp = container.querySelector("#er-mock-search");
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  container.querySelectorAll("[data-er-pick-mock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mid = Number(btn.dataset.erPickMock);
      draft.mock_exam_id = mid;
      const mObj = (poolData?.mock_exams || []).find((x) => Number(x.id) === mid);
      if (mObj) {
        if (!draft.title) draft.title = `Kiểm tra — ${mObj.title}`;
        draft.duration_minutes = Number(mObj.duration_minutes || 45);
      }
      render();
    });
  });
  container.querySelectorAll("[data-er-preview-mock]").forEach((btn) => {
    btn.addEventListener("click", () => onOpenMockPreview(Number(btn.dataset.erPreviewMock)));
  });
  container.querySelector("#btn-er-close-mock-pv")?.addEventListener("click", () => ctx.closeMockPreview());
  container.querySelector("#er-mock-preview-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "er-mock-preview-backdrop") ctx.closeMockPreview();
  });

  // Topics & Lessons picker
  container.querySelectorAll("[data-er-topic]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const tid = cb.dataset.erTopic;
      if (cb.checked) {
        if (!draft.selected_topics.includes(tid)) draft.selected_topics.push(tid);
      } else {
        draft.selected_topics = draft.selected_topics.filter((x) => x !== tid);
        const tp = (poolData?.topics || []).find((x) => x.id === tid);
        const tpLids = new Set((tp?.lessons || []).map((l) => l.id));
        draft.selected_lessons = draft.selected_lessons.filter((l) => !tpLids.has(l));
      }
      render();
    });
  });
  container.querySelectorAll("[data-er-lesson]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const lid = cb.dataset.erLesson;
      if (cb.checked) {
        if (!draft.selected_lessons.includes(lid)) draft.selected_lessons.push(lid);
      } else {
        draft.selected_lessons = draft.selected_lessons.filter((x) => x !== lid);
      }
      render();
    });
  });

  // Presets & Structure & Matrix inputs
  container.querySelectorAll("[data-er-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.erPreset;
      if (p === "combined") {
        draft.structure = {
          mode: "combined_preset",
          mcq: { count: 18, points: 4.5 },
          true_false: { count: 4, points: 4.0 },
          short_answer: { count: 6, points: 1.5 },
          target_total_points: 10.0,
        };
        draft.duration_minutes = 50;
      } else if (p === "mcq20") {
        draft.structure = {
          mode: "mcq_preset",
          mcq: { count: 20, points: 10.0 },
          true_false: { count: 0, points: 0 },
          short_answer: { count: 0, points: 0 },
          target_total_points: 10.0,
        };
        draft.duration_minutes = 15;
      } else if (p === "mcq40") {
        draft.structure = {
          mode: "mcq_preset",
          mcq: { count: 40, points: 10.0 },
          true_false: { count: 0, points: 0 },
          short_answer: { count: 0, points: 0 },
          target_total_points: 10.0,
        };
        draft.duration_minutes = 30;
      }
      // Tự khớp ma trận vào số câu mới (không vượt kho)
      const av = computeSelectedPoolAvailability(poolData, draft);
      ["mcq", "true_false", "short_answer"].forEach((part) => {
        let want = Number(draft.structure[part].count || 0);
        const nb = Math.min(Math.round(want * 0.5), av[part].nhan_biet);
        const th = Math.min(Math.round(want * 0.3), av[part].thong_hieu);
        const vd = Math.min(Math.max(0, want - nb - th), av[part].van_dung);
        draft.matrix[part] = { nhan_biet: nb, thong_hieu: th, van_dung: vd };
      });
      render();
    });
  });

  container.querySelector("#btn-er-autofill-matrix")?.addEventListener("click", () => {
    const av = computeSelectedPoolAvailability(poolData, draft);
    ["mcq", "true_false", "short_answer"].forEach((part) => {
      const want = Number(draft.structure[part].count || 0);
      if (want === 0) {
        draft.matrix[part] = { nhan_biet: 0, thong_hieu: 0, van_dung: 0 };
        return;
      }
      const rawNb = Math.round(want * 0.5);
      const rawTh = Math.round(want * 0.3);
      let nb = Math.min(rawNb, av[part].nhan_biet);
      let th = Math.min(rawTh, av[part].thong_hieu);
      let vd = Math.min(Math.max(0, want - nb - th), av[part].van_dung);
      let rem = want - (nb + th + vd);
      if (rem > 0) {
        const addNb = Math.min(rem, Math.max(0, av[part].nhan_biet - nb));
        nb += addNb;
        rem -= addNb;
      }
      if (rem > 0) {
        const addTh = Math.min(rem, Math.max(0, av[part].thong_hieu - th));
        th += addTh;
        rem -= addTh;
      }
      if (rem > 0) {
        const addVd = Math.min(rem, Math.max(0, av[part].van_dung - vd));
        vd += addVd;
      }
      draft.matrix[part] = { nhan_biet: nb, thong_hieu: th, van_dung: vd };
    });
    render();
    showToast("Đã phân bổ gợi ý ma trận dựa trên số câu thực tế có trong kho.", "success");
  });

  container.querySelectorAll("[data-er-st-cnt]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const k = inp.dataset.erStCnt;
      const v = Math.max(0, parseInt(inp.value || "0", 10) || 0);
      draft.structure[k].count = v;
      draft.structure.mode = "custom";
      if (v === 0) {
        draft.structure[k].points = 0;
        draft.matrix[k] = { nhan_biet: 0, thong_hieu: 0, van_dung: 0 };
      }
      render();
    });
  });
  container.querySelectorAll("[data-er-st-pts]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const k = inp.dataset.erStPts;
      draft.structure[k].points = Math.max(0, parseFloat(inp.value || "0") || 0);
      draft.structure.mode = "custom";
      render();
    });
  });
  container.querySelector("#er-f-target-pts")?.addEventListener("change", (e) => {
    draft.structure.target_total_points = Math.max(1, parseFloat(e.target.value || "10") || 10);
    render();
  });
  container.querySelectorAll("[data-er-mx]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const [part, lv] = inp.dataset.erMx.split(":");
      draft.matrix[part][lv] = Math.max(0, parseInt(inp.value || "0", 10) || 0);
      render();
    });
  });

  // Shuffle, Retake, Scoring, Publish
  bindChg("#er-f-shuffle", (el) => (draft.shuffle_mode = el.value));
  bindChg("#er-f-retake-pol", (el) => {
    draft.retake_policy = el.value;
    if (draft.retake_policy === "single") draft.max_attempts = 1;
    else if (draft.max_attempts < 2) draft.max_attempts = 2;
    render();
  });
  bindVal("#er-f-max-att", (v) => (draft.max_attempts = Math.max(1, parseInt(v || "1", 10) || 1)));
  bindChg("#er-f-scoring", (el) => (draft.scoring_policy = el.value));
  bindVal("#er-f-pass", (v) => (draft.pass_score = Math.max(0, parseFloat(v || "5") || 0)));
  bindChg("#er-f-publish", (el) => (draft.publish_mode = el.value));
  bindChg("#er-f-rt-open", (el) => (draft.retake_opens_at = el.value));
  bindChg("#er-f-rt-close", (el) => (draft.retake_closes_at = el.value));

  // Proctoring preset & rules
  container.querySelectorAll("[data-er-plevel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyProctorLevelPreset(draft, btn.dataset.erPlevel);
      render();
    });
  });
  bindVal("#er-f-maxv", (v) => (draft.max_violations = Math.max(1, parseInt(v || "3", 10) || 3)));
  bindVal("#er-f-maxa", (v) => (draft.max_away_seconds = Math.max(5, parseInt(v || "15", 10) || 15)));
  bindChg("#er-f-limit-act", (el) => {
    draft.proctor_rules.limit_action = el.value;
    draft.auto_submit_on_limit = el.value === "auto_submit";
  });
  bindChg("#er-f-md-pol", (el) => (draft.proctor_rules.multi_device_policy = el.value));
  bindChg("#er-f-fs", (el) => {
    draft.require_fullscreen = el.checked;
    draft.proctor_rules.track_fullscreen = el.checked;
  });
  bindChg("#er-f-lock-dev", (el) => (draft.lock_single_device = el.checked));
  bindChg("#er-f-lock-study", (el) => (draft.lock_study_content = el.checked));
  bindChg("#er-f-wm", (el) => (draft.enable_watermark = el.checked));
  container.querySelectorAll("[data-er-rule]").forEach((cb) => {
    cb.addEventListener("change", () => {
      draft.proctor_rules[cb.dataset.erRule] = cb.checked;
    });
  });

  // Submit Create/Update
  container.querySelector("#er-room-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    await ctx.submitRoomForm();
  });

  // Room list actions
  container.querySelectorAll("[data-er-copy-pin]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const pin = btn.dataset.erCopyPin || "";
      try {
        await navigator.clipboard.writeText(pin);
        showToast(`Đã sao chép Mã PIN: ${pin}`, "success");
      } catch {
        showToast(`Mã PIN: ${pin}`, "info");
      }
    });
  });

  container.querySelectorAll("[data-er-open-live]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeRoomActionMenu();
      onSwitchTab("live", Number(btn.dataset.erOpenLive));
    });
  });

  container.querySelectorAll("[data-er-pub-menu]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const eid = Number(btn.dataset.erPubMenu);
      const ex = (ctx.exams || []).find((item) => Number(item.id) === eid);
      const curMode = ex?.publish_mode || "hidden";
      openRoomActionMenu(
        btn,
        Object.entries(PUBLISH_MODE_LABELS).map(([mode, label]) => ({
          label,
          active: curMode === mode,
          onClick: async () => {
            if (curMode === mode) return;
            try {
              await api.staffUpdateGradedExam(eid, { publish_mode: mode });
              showToast(`Đã đổi chế độ công bố: ${label}`, "success");
              await onReloadRooms(true);
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        }))
      );
    });
  });

  container.querySelectorAll("[data-er-room-menu]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const eid = Number(btn.dataset.erRoomMenu);
      const ex = (ctx.exams || []).find((item) => Number(item.id) === eid);
      const curStatus = ex?.effective_status || "open";
      const isRunning = curStatus === "open" || curStatus === "in_progress";

      const items = [
        { type: "label", text: "Theo dõi & Báo cáo" },
        {
          label: "📡 Giám sát trực tiếp",
          onClick: () => onSwitchTab("live", eid),
        },
        {
          label: "🔁 Quản lý lượt thi & cấp quyền",
          onClick: () => onSwitchTab("attempts", eid),
        },
        {
          label: "📊 Thống kê, Biểu đồ & Excel",
          onClick: () => onSwitchTab("analytics", eid),
        },
        { type: "divider" },
        { type: "label", text: "Cấu hình phòng" },
        {
          label: "✏️ Chỉnh sửa phòng",
          onClick: () => ctx.startEditRoom(eid),
        },
        {
          label: "📑 Sao chép cấu hình phòng",
          onClick: async () => {
            try {
              const res = await api.staffCloneGradedExam(eid, { room_status: "draft" });
              showToast(res.message || "Đã sao chép cấu hình phòng thi!", "success");
              await onReloadRooms(true);
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        },
        {
          label: "⏱ Gia hạn thời gian",
          onClick: async () => {
            const minsRaw = window.prompt("Nhập số phút muốn gia hạn thêm cho phòng kiểm tra (1–120 phút):", "10");
            if (!minsRaw) return;
            const mins = parseInt(minsRaw, 10);
            if (!Number.isFinite(mins) || mins < 1 || mins > 120) {
              showToast("Số phút gia hạn phải từ 1 đến 120.", "error");
              return;
            }
            try {
              const res = await api.staffExtendExamTime(eid, { add_minutes: mins, reason: `Gia hạn thêm ${mins} phút` });
              showToast(res.message || `Đã gia hạn thêm ${mins} phút!`, "success");
              await onReloadRooms(true);
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        },
      ];

      if (ex?.access_pin) {
        items.push({
          label: `📋 Sao chép PIN (${ex.access_pin})`,
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(ex.access_pin);
              showToast(`Đã sao chép Mã PIN: ${ex.access_pin}`, "success");
            } catch {
              showToast(`Mã PIN: ${ex.access_pin}`, "info");
            }
          },
        });
      }

      items.push(
        { type: "divider" },
        { type: "label", text: "Trạng thái phòng" },
        {
          label: isRunning ? "⏹ Đóng phòng" : "▶ Mở phòng",
          onClick: async () => {
            const nextSt = isRunning ? "closed" : "open";
            try {
              await api.staffUpdateGradedExam(eid, { room_status: nextSt, is_active: nextSt === "open" });
              showToast(nextSt === "open" ? "▶ Đã mở phòng kiểm tra." : "⏹ Đã đóng phòng kiểm tra.", "success");
              await onReloadRooms(true);
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        }
      );

      if (curStatus !== "ended") {
        items.push({
          label: "🏁 Kết thúc phòng",
          danger: true,
          onClick: async () => {
            if (!window.confirm("Xác nhận KẾT THÚC phòng kiểm tra này?\nHọc sinh sẽ không thể vào thêm lượt mới (dữ liệu điểm và lịch sử được giữ nguyên 100%).")) return;
            try {
              await api.staffUpdateGradedExam(eid, { room_status: "ended", is_active: false });
              showToast("🏁 Đã chuyển phòng sang trạng thái Đã kết thúc.", "success");
              await onReloadRooms(true);
            } catch (err) {
              showToast(err.message, "error");
            }
          },
        });
      }

      items.push({
        label: "🗑 Xoá / Lưu trữ phòng",
        danger: true,
        onClick: async () => {
          if (!window.confirm("Xác nhận xoá/lưu trữ phòng kiểm tra này?\nNếu phòng đã có bài làm, hệ thống sẽ chỉ Kết thúc phòng và bảo toàn 100% điểm & nhật ký.")) return;
          try {
            const res = await api.staffDeleteGradedExam(eid);
            showToast(res.message || "Đã xoá phòng kiểm tra.", "success");
            await onReloadRooms(true);
          } catch (err) {
            showToast(err.message, "error");
          }
        },
      });

      openRoomActionMenu(btn, items);
    });
  });
}
