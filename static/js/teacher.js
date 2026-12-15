// Bảng điều khiển Quản trị viên (Giáo viên):
// - Nhật ký Vào/Rời lớp & Lịch sử đăng nhập (đếm số lần truy cập từng học sinh)
// - Trộn đề trắc nghiệm theo Ma trận 3x3 (chọn nhiều bài trong nhiều chủ đề, xuất Word .docx & Excel .xlsx)
// - Chỉnh sửa & Thêm nội dung mới (Chủ đề, Bài học Lý thuyết, Câu hỏi mới, Video YouTube, Nhập file Word)
// - Kết quả Ôn tập & Danh sách Thành viên

import { api, clientCache, formatDateTimeVN, formatDuration, withBase } from "./api.js";
import { resolveTopicImageUrl } from "./brand.js?v=20261129-v24";
import { slimDocxFile } from "./docx_slim.js";
import { escapeHtml, formatBioHtml } from "./format.js";
import { bindAntdPaginationEvents, createPaginationStore, renderAntdPagination } from "./table_pagination.js?v=20261129-v24";
import { openTopicPreviewModal } from "./topic_preview.js";
import { mountYoutubeLibrary } from "./youtube_videos.js";
import { mountExamRoomsPanel, stopExamRoomsTimers } from "./exam_rooms_panel.js?v=20261208-v45";
import {
  mountInteractiveLectureStudio,
  stopInteractiveStudioTimers,
} from "./interactive_lecture_studio.js?v=20261206-v40";
import { mountInlineTheoryEditor, mountKnowledgeUnitEditor } from "./theory_editor.js?v=20261215-v53";
import { insertSnippetIntoField, mountBioMathToolbar } from "./bio_math_toolbar.js?v=20261215-v53";

const AVATAR_PALETTE = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"];

const ADMIN_NAV_ICONS = {
  members: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  attendance: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  exam_mixer: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`,
  content: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>`,
  scores: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
  proctoring: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  pw_alerts: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
};

function initialsOf(name = "") {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function stripVietnameseAccents(text = "") {
  return String(text || "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function generateStudentPasswordFromName(fullName = "") {
  const clean = stripVietnameseAccents(fullName).trim();
  if (!clean) return "123456@";
  const tokens = clean.match(/[A-Za-z0-9]+/g) || [];
  const init = tokens.map((t) => t[0].toLowerCase()).join("");
  return init ? `${init}@123` : "123456@";
}

function parseSbdClassInfo(sbd = "") {
  const m = String(sbd || "").trim().match(/^(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  return {
    sbd: m[0],
    grade: m[1],
    classOrder: m[2],
    studentOrder: m[3],
    className: `${m[1]}A${m[2]}`,
  };
}

function parseManualStudentLines(rawText = "") {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out = [];
  for (const line of lines) {
    let parts = [];
    if (line.includes("\t")) {
      parts = line.split("\t").map((s) => s.trim());
    } else if (/[,;|]/.test(line)) {
      parts = line.split(/[,;|]/).map((s) => s.trim());
    } else if (/\s+[-–—]\s+/.test(line)) {
      parts = line.split(/\s+[-–—]\s+/).map((s) => s.trim());
    } else {
      const m = line.match(/^([A-Za-z0-9._-]+)\s+(.+)$/);
      parts = m ? [m[1].trim(), m[2].trim()] : [line];
    }
    const username = String(parts[0] || "").trim().replace(/\.0+$/, "");
    if (!username) continue;
    const fullName = String(parts[1] || "").trim();
    const explicitPwd = String(parts[2] || "").trim();
    const schoolName = String(parts[3] || "").trim();
    const password = explicitPwd || (fullName ? generateStudentPasswordFromName(fullName) : "123456@");
    const sbdInfo = parseSbdClassInfo(username);
    out.push({
      username,
      full_name: fullName,
      password,
      class_name: sbdInfo ? sbdInfo.className : "",
      school_name: schoolName,
    });
  }
  return out;
}

function compactDateVN(iso) {
  const full = formatDateTimeVN(iso);
  if (!full || full === "—" || full === "-") return "—";
  const m = String(full).match(/(\d{2}:\d{2})(?::\d{2})?\s*[,·-]?\s*(\d{2}\/\d{2})/);
  if (m) return `${m[2]} ${m[1]}`;
  const m2 = String(full).match(/(\d{2}\/\d{2})(?:\/\d{4})?\s+(\d{2}:\d{2})/);
  if (m2) return `${m2[1]} ${m2[2]}`;
  return String(full).slice(0, 14);
}

function accBadgeClass(pct) {
  if (pct === null || pct === undefined) return "is-slate";
  if (pct >= 80) return "is-green";
  if (pct >= 65) return "is-teal";
  if (pct >= 50) return "is-amber";
  return "is-red";
}

function kebabButtonHtml(dataAttrs) {
  return `
    <button type="button" class="rt-kebab-btn" aria-haspopup="menu" aria-expanded="false" title="Thao tác" ${dataAttrs}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="5" r="1.8"></circle>
        <circle cx="12" cy="12" r="1.8"></circle>
        <circle cx="12" cy="19" r="1.8"></circle>
      </svg>
    </button>
  `;
}

let _activeMenuAnchor = null;
let _menuGlobalBound = false;

function closeRowActionMenu() {
  const portal = document.getElementById("rt-action-menu-portal");
  if (portal) portal.remove();
  if (_activeMenuAnchor) {
    _activeMenuAnchor.classList.remove("is-open");
    _activeMenuAnchor.setAttribute("aria-expanded", "false");
    _activeMenuAnchor = null;
  }
}

function _ensureMenuGlobalListeners() {
  if (_menuGlobalBound || typeof document === "undefined") return;
  _menuGlobalBound = true;
  document.addEventListener("click", (e) => {
    const portal = document.getElementById("rt-action-menu-portal");
    if (!portal) return;
    if (portal.contains(e.target)) return;
    if (_activeMenuAnchor && _activeMenuAnchor.contains(e.target)) return;
    closeRowActionMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeRowActionMenu();
  });
  window.addEventListener("scroll", closeRowActionMenu, true);
  window.addEventListener("resize", closeRowActionMenu);
}

function openRowActionMenu(anchorBtn, items = []) {
  _ensureMenuGlobalListeners();
  if (_activeMenuAnchor === anchorBtn && document.getElementById("rt-action-menu-portal")) {
    closeRowActionMenu();
    return;
  }
  closeRowActionMenu();

  const portal = document.createElement("div");
  portal.id = "rt-action-menu-portal";
  portal.className = "rt-action-menu";
  portal.setAttribute("role", "menu");

  items.forEach((item) => {
    if (!item) return;
    if (item.divider) {
      const div = document.createElement("div");
      div.className = "rt-action-divider";
      portal.appendChild(div);
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `rt-action-item${item.danger ? " is-danger" : ""}`;
    btn.setAttribute("role", "menuitem");
    btn.textContent = item.label;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeRowActionMenu();
      item.onClick?.();
    });
    portal.appendChild(btn);
  });

  document.body.appendChild(portal);
  _activeMenuAnchor = anchorBtn;
  anchorBtn.classList.add("is-open");
  anchorBtn.setAttribute("aria-expanded", "true");

  const rect = anchorBtn.getBoundingClientRect();
  const menuRect = portal.getBoundingClientRect();
  const pad = 8;
  let left = rect.right - menuRect.width;
  if (left < pad) left = pad;
  if (left + menuRect.width > window.innerWidth - pad) {
    left = Math.max(pad, window.innerWidth - menuRect.width - pad);
  }
  let top = rect.bottom + 4;
  if (top + menuRect.height > window.innerHeight - pad) {
    top = Math.max(pad, rect.top - menuRect.height - 4);
  }
  portal.style.left = `${Math.round(left)}px`;
  portal.style.top = `${Math.round(top)}px`;
}

export function mountTeacherDashboard(container, activeTopic, onTopicUpdated, showToast, opts = {}) {
  const onTopicsReload = opts.onTopicsReload || (async () => { });
  const onSelectTopic = opts.onSelectTopic || null;
  const onSubRouteChange = opts.onSubRouteChange || null;
  const topicsList = Array.isArray(opts.topicsList) ? opts.topicsList : [];
  const currentUser = opts.currentUser || { role: "teacher" };
  const isAdmin = currentUser.role === "admin";
  const cachedTeacher = clientCache.getTeacherData();

  let subtab = opts.initialSubtab || cachedTeacher.subtab || "members"; // 'members' | 'attendance' | 'exam_mixer' | 'content' | 'scores' | 'pw_alerts'
  if (!isAdmin && (subtab === "content" || subtab === "pw_alerts")) {
    subtab = "members";
  }
  let overview = cachedTeacher.overview || null;
  let classFilter = "";
  let searchFilter = "";
  let memberClassFilter = "";
  let memberSchoolFilter = "";
  let memberSearchFilter = "";
  let memberRoleFilter = "";
  let reportTopicFilter = "";
  let reportLessonFilter = "";
  let reportIncompleteOnly = false;
  let reportStudentFilter = "";
  let reportModal = null; // null | { kind: 'student'|'attempt', loading, error, data, tab, prevStudentId }
  let studentExcelPreview = null; // { filename, base64, has_school_column, summary, schools_detected, items, can_confirm_conflicts }
  let studentExcelConfirmConflicts = new Set();
  let studentExcelFilter = "all";
  let studentExcelResult = null;
  let studentExcelLoading = false;

  // Trạng thái Chế độ Kiểm tra lấy điểm & Giám sát chống gian lận 4 tầng
  let proctorExams = null;
  let proctorReport = null;
  let proctorLoading = false;
  let proctorCreating = false;
  let proctorExamFilter = "";
  let proctorClassFilter = "";
  let proctorIntegrityFilter = "";
  let proctorTimelineModal = null; // null | { loading, error, data }
  let proctorDraftTopicId = activeTopic?.id || topicsList[0]?.id || "chu-de-1";
  let proctorDraftQuizType = "mcq";
  let proctorDraftMcqCount = 20;
  let proctorTopicLessonsCache = {}; // { [topicId]: lessons[] }

  async function ensureProctorTopicLessons(tid) {
    if (!tid) return;
    if (proctorTopicLessonsCache[tid]) return;
    if (activeTopic && activeTopic.id === tid && Array.isArray(activeTopic.lessons)) {
      proctorTopicLessonsCache[tid] = activeTopic.lessons;
      return;
    }
    try {
      const res = await api.getTopic(tid);
      proctorTopicLessonsCache[tid] = res?.topic?.lessons || [];
    } catch {
      proctorTopicLessonsCache[tid] = [];
    }
  }

  async function ensureProctoringLoaded(force = false) {
    if (proctorLoading) return;
    if (!force && proctorExams !== null && proctorReport !== null) return;
    proctorLoading = true;
    render();
    try {
      const [exRes, repRes] = await Promise.all([
        api.getGradedExams("", false),
        api.staffProctorReport({
          exam_id: proctorExamFilter,
          class_name: proctorClassFilter,
          integrity: proctorIntegrityFilter,
        }),
        ensureProctorTopicLessons(proctorDraftTopicId),
      ]);
      proctorExams = exRes?.exams || [];
      proctorReport = repRes || { summary: {}, sessions: [] };
    } catch (err) {
      showToast(err.message || "Không thể tải dữ liệu Giám sát chống gian lận.", "error");
    } finally {
      proctorLoading = false;
      render();
    }
  }

  async function openProctorTimelineModal(sessionUid) {
    if (!sessionUid) return;
    proctorTimelineModal = { loading: true, error: "", data: null };
    render();
    try {
      const data = await api.staffProctorSessionTimeline(sessionUid);
      proctorTimelineModal = { loading: false, error: "", data };
    } catch (err) {
      proctorTimelineModal = { loading: false, error: err.message || "Không thể tải nhật ký vi phạm.", data: null };
    }
    render();
  }

  // Kho lưu trạng thái phân trang chuẩn Ant Design cho toàn bộ bảng Quản trị viên & Giáo viên
  const pgStore = createPaginationStore({
    members_all_users: { pageSize: 10 },
    members_teachers: { pageSize: 10 },
    members_students: { pageSize: 10 },
    members_excel_preview: { pageSize: 10 },
    members_excel_created: { pageSize: 10 },
    attendance_sessions: { pageSize: 10 },
    attendance_logins: { pageSize: 10 },
    scores_students: { pageSize: 10 },
    scores_attempts: { pageSize: 10 },
    scores_high_error: { pageSize: 10 },
    proctor_sessions: { pageSize: 10 },
    bulk_q_preview: { pageSize: 10 },
    pw_alerts: { pageSize: 10 },
    content_topics: { pageSize: 10 },
    word_mixer_preview: { pageSize: 10 },
    modal_student_exercises: { pageSize: 10 },
    modal_student_reviews: { pageSize: 10 },
    modal_student_mock: { pageSize: 10 },
    modal_attempt_items: { pageSize: 10 },
  });

  // Trạng thái Trộn đề Kiểm tra (Chế độ 1: Từ file Word .docx | Chế độ 2: Từ Ngân hàng Ma trận 3x3)
  let examMixerMode = opts.initialExamMixerMode || "word"; // 'word' | 'matrix'
  let examPool = cachedTeacher.examPool || null; // [{id, title, lessons: [{id, number, title, counts}]}]
  let selectedLessonIds = new Set();
  let matrix = {
    mcq: { nhan_biet: 8, thong_hieu: 6, van_dung: 4 },
    true_false: { nhan_biet: 1, thong_hieu: 2, van_dung: 1 },
    short_answer: { nhan_biet: 1, thong_hieu: 2, van_dung: 3 },
  };
  let examConfig = {
    school_name: "",
    exam_period: "KIỂM TRA GIỮA KÌ I",
    school_year: "2026 - 2027",
    subject: "",
    title: "KIỂM TRA GIỮA KÌ I",
    duration_minutes: 45,
    exam_count: 4,
    exam_codes: "1001, 1002, 1003, 1004",
  };
  let examGenerating = false;
  let examResult = null; // { job_id, summary }

  // Trạng thái Trộn đề trực tiếp từ file Word (.docx)
  let wordMixer = {
    file: null,
    loading: false,
    parsed: null, // { source_filename, content, stats, warnings, spelling_report }
    showPreview: false,
    generating: false,
    result: null, // { job_id, summary }
    sampleFiles: null, // null | [{filename, size_kb}]
    loadingSampleName: "",
  };

  async function ensureSampleExamsLoaded() {
    if (wordMixer.sampleFiles !== null) return;
    try {
      const res = await api.getExamMixerSamples();
      wordMixer.sampleFiles = res.files || [];
    } catch {
      wordMixer.sampleFiles = [];
    }
    if (subtab === "exam_mixer" && examMixerMode === "word") {
      render();
    }
  }

  let answerPdfApplying = false;
  let answerPdfReport = null;

  function buildDefault4DigitCodes(count, base = 1001) {
    const n = Math.max(1, Math.min(30, parseInt(count || "4", 10) || 4));
    const arr = [];
    for (let i = 0; i < n; i++) {
      arr.push(String(base + i).padStart(4, "0"));
    }
    return arr.join(", ");
  }

  function buildRandom4DigitCodes(count) {
    const n = Math.max(1, Math.min(30, parseInt(count || "4", 10) || 4));
    const set = new Set();
    while (set.size < n) {
      const code = String(1000 + Math.floor(Math.random() * 8999));
      set.add(code);
    }
    return Array.from(set).sort().join(", ");
  }

  // Trạng thái Chỉnh sửa / Thêm nội dung
  let contentSubMode = opts.initialContentSubMode || cachedTeacher.contentSubMode || "add_topic"; // 'add_topic' | 'add_question' | 'edit_lesson' | 'youtube' | 'import'
  let addQuestionMode = "file"; // 'file' (Word/PDF hàng loạt) | 'manual' (thêm từng câu thủ công)
  let newQuestionType = "mcq";
  let editLessonId = (activeTopic?.lessons || [])[0]?.id || "__new__";
  let editKsUnitIdx = (activeTopic?.knowledge_system?.units || []).length ? "0" : "__new__";
  let addQBioMathTab = "fraction";
  let unmountAdminTheoryEditor = null;
  const cleanupAdminTheoryEditor = () => {
    if (typeof unmountAdminTheoryEditor === "function") {
      try {
        unmountAdminTheoryEditor();
      } catch {}
      unmountAdminTheoryEditor = null;
    }
  };
  let bulkQDraft = {
    file: null,
    loading: false,
    saving: false,
    applyingPdf: false,
    lessonId: (activeTopic?.lessons || [])[0]?.id || "",
    defaultLevel: "thong_hieu",
    parsed: null, // { filename, questions: { mcq, true_false, short_answer }, stats, spelling_report, warnings }
    filter: "all", // 'all' | 'mcq' | 'true_false' | 'short_answer' | 'missing_key'
    selectedIds: new Set(),
    pdfReport: null,
  };

  function getBulkQFlatItems() {
    const qs = bulkQDraft.parsed?.questions;
    if (!qs) return [];
    const out = [];
    (qs.mcq || []).forEach((q, idx) => {
      const ready = q.correct_index !== null && q.correct_index !== undefined;
      out.push({ kind: "mcq", idx, q, ready });
    });
    (qs.true_false || []).forEach((q, idx) => {
      const stmts = q.statements || [];
      const ready = stmts.length > 0 && stmts.every((s) => s.answer !== null && s.answer !== undefined);
      out.push({ kind: "true_false", idx, q, ready });
    });
    (qs.short_answer || []).forEach((q, idx) => {
      const ready = Array.isArray(q.accepted_answers) && q.accepted_answers.some((a) => String(a || "").trim() !== "");
      out.push({ kind: "short_answer", idx, q, ready });
    });
    return out;
  }

  const maxTopicOrder = topicsList.length
    ? Math.max(...topicsList.map((x) => Number(x.order_index || 0)), topicsList.length) + 1
    : 5;

  // Trạng thái Tạo Chủ đề mới từ file Word (.docx) / PDF (.pdf) kèm Xem trước & Đẩy dữ liệu
  let newTopicDraft = {
    order_index: maxTopicOrder,
    title: "",
    subtitle: "",
    file: null,
    loading: false,
    publishing: false,
    preview: null, // { stats, detected_title, extracted }
  };

  let cacheInfo = cachedTeacher.cacheInfo || null;
  let cacheClearing = false;
  let deletingTopicId = "";
  let editingTopicId = "";
  let editingTopicTitle = "";
  let editingTopicSubtitle = "";
  let savingTopicMetaId = "";
  let uploadingBannerTopicId = "";
  let pendingBannerTopicId = "";

  let importState = {
    file: null,
    base64: "",
    preview: null,
    loading: false,
    sections: { theory: true, knowledge: true, review: true },
    replaceReview: true,
  };

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const idx = result.indexOf(",");
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error("Không đọc được file từ máy."));
      reader.readAsDataURL(file);
    });
  }

  async function loadOverview(force = false) {
    const cached = clientCache.getTeacherData();
    if (!force && cached.overview && Date.now() - (cached.loadedAt || 0) < 60000) {
      overview = cached.overview;
      if (cached.cacheInfo) cacheInfo = cached.cacheInfo;
      return;
    }
    try {
      const [ov, cs] = await Promise.all([
        api.teacherOverview(),
        api.cacheStatus().catch(() => null),
      ]);
      overview = ov;
      if (cs?.cache) cacheInfo = cs.cache;
      clientCache.setTeacherData({
        overview: ov,
        cacheInfo,
        loadedAt: Date.now(),
      });
      render();
    } catch (err) {
      container.innerHTML = `<div class="card"><p style="color:var(--red);">${escapeHtml(err.message)}</p></div>`;
    }
  }

  async function ensureExamPoolLoaded() {
    if (examPool) return;
    try {
      const res = await api.adminExamPool();
      examPool = res.topics || [];
      clientCache.setTeacherData({ examPool });
      // Mặc định chọn tất cả các bài trong chủ đề đang mở
      if (selectedLessonIds.size === 0 && examPool.length) {
        const activeTp = examPool.find((t) => t.id === activeTopic?.id) || examPool[0];
        (activeTp.lessons || []).forEach((l) => selectedLessonIds.add(l.id));
      }
      render();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function getUniqueClasses() {
    if (!overview) return [];
    return Array.from(new Set((overview.students || []).map((s) => s.class_name).filter(Boolean))).sort();
  }

  function computeAvailablePool() {
    const avail = {
      mcq: { nhan_biet: 0, thong_hieu: 0, van_dung: 0 },
      true_false: { nhan_biet: 0, thong_hieu: 0, van_dung: 0 },
      short_answer: { nhan_biet: 0, thong_hieu: 0, van_dung: 0 },
    };
    if (!examPool) return avail;
    examPool.forEach((tp) => {
      (tp.lessons || []).forEach((ls) => {
        if (!selectedLessonIds.has(ls.id)) return;
        ["mcq", "true_false", "short_answer"].forEach((k) => {
          ["nhan_biet", "thong_hieu", "van_dung"].forEach((lv) => {
            avail[k][lv] += ls.counts?.[k]?.[lv] || 0;
          });
        });
      });
    });
    return avail;
  }

  function render() {
    closeRowActionMenu();
    if (!overview) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:40px;"><div class="spinner" style="margin:0 auto 12px;"></div>Đang tải dữ liệu quản trị...</div>`;
      return;
    }

    const st = overview.stats || {};
    const classes = getUniqueClasses();
    const unreadPw = st.unread_password_changes || 0;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1>${isAdmin ? "Quản trị hệ thống &amp; Quản lý lớp học" : "Quản lý lớp học (Giáo viên)"}</h1>
          <p>${isAdmin
        ? "Toàn quyền quản trị: thêm/xoá giáo viên, thêm học sinh (Excel/thủ công), nhận báo cáo đổi mật khẩu, trộn đề Ma trận 3×3 và biên soạn nội dung"
        : "Quản lý lớp học: thêm học sinh (Excel/thủ công), theo dõi truy cập, xem kết quả ôn tập và trộn đề Ma trận 3×3"
      }</p>
        </div>
        <button class="btn btn-secondary btn-sm" id="teacher-refresh-btn">Làm mới dữ liệu</button>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">Học sinh</div>
          <div class="stat-value">${st.student_count || 0}</div>
          <small style="color:var(--green);font-weight:600;">${st.online_students || 0} đang học</small>
        </div>
        <div class="stat-card">
          <div class="stat-label">Tổng lượt truy cập</div>
          <div class="stat-value">${st.total_logins || 0}</div>
          <small style="color:var(--text-muted)">${st.total_sessions || 0} phiên vào lớp · ${st.total_study_minutes || 0} phút</small>
        </div>
        <div class="stat-card">
          <div class="stat-label">Bài ôn tập đã nộp</div>
          <div class="stat-value">${st.total_attempts || 0}</div>
          <small style="color:var(--text-muted)">Tự động chấm điểm</small>
        </div>
        <div class="stat-card">
          <div class="stat-label">${isAdmin ? "Giáo viên &amp; Cảnh báo MK" : "Giáo viên"}</div>
          <div class="stat-value">${st.teacher_count || 0}</div>
          <small style="color:${isAdmin && unreadPw > 0 ? "var(--red)" : "var(--text-muted)"};font-weight:${isAdmin && unreadPw > 0 ? "700" : "400"};">
            ${isAdmin ? (unreadPw > 0 ? `${unreadPw} lượt đổi mật khẩu mới` : "Không có cảnh báo mới") : "Tài khoản giảng dạy"}
          </small>
        </div>
      </div>

      <nav class="admin-nav-grid ${isAdmin ? "cols-3" : "cols-4"}" aria-label="Danh mục quản trị">
        <button type="button" class="admin-nav-tab ${subtab === "members" ? "active" : ""}" data-tsub="members">
          <span class="admin-nav-icon">${ADMIN_NAV_ICONS.members}</span>
          <span class="admin-nav-text">
            <span class="admin-nav-title">Quản lý thành viên</span>
            <span class="admin-nav-sub">Giáo viên &amp; Học sinh</span>
          </span>
        </button>
        <button type="button" class="admin-nav-tab ${subtab === "attendance" ? "active" : ""}" data-tsub="attendance">
          <span class="admin-nav-icon">${ADMIN_NAV_ICONS.attendance}</span>
          <span class="admin-nav-text">
            <span class="admin-nav-title">Nhật ký &amp; Truy cập</span>
            <span class="admin-nav-sub">Phiên vào lớp &amp; Đăng nhập</span>
          </span>
        </button>
        <button type="button" class="admin-nav-tab ${subtab === "exam_mixer" ? "active" : ""}" data-tsub="exam_mixer">
          <span class="admin-nav-icon">${ADMIN_NAV_ICONS.exam_mixer}</span>
          <span class="admin-nav-text">
            <span class="admin-nav-title">Trộn đề kiểm tra</span>
            <span class="admin-nav-sub">File Word &amp; Ma trận 3×3</span>
          </span>
        </button>
        ${isAdmin
        ? `<button type="button" class="admin-nav-tab ${subtab === "content" ? "active" : ""}" data-tsub="content">
                 <span class="admin-nav-icon">${ADMIN_NAV_ICONS.content}</span>
                 <span class="admin-nav-text">
                   <span class="admin-nav-title">Biên soạn nội dung</span>
                   <span class="admin-nav-sub">Chủ đề, Bài học &amp; Video</span>
                 </span>
               </button>`
        : ""
      }
        <button type="button" class="admin-nav-tab ${subtab === "scores" ? "active" : ""}" data-tsub="scores">
          <span class="admin-nav-icon">${ADMIN_NAV_ICONS.scores}</span>
          <span class="admin-nav-text">
            <span class="admin-nav-title">Báo cáo học tập</span>
            <span class="admin-nav-sub">Tỉ lệ % &amp; Đợt ôn tập</span>
          </span>
        </button>
        <button type="button" class="admin-nav-tab ${subtab === "proctoring" ? "active" : ""}" data-tsub="proctoring">
          <span class="admin-nav-icon">${ADMIN_NAV_ICONS.proctoring}</span>
          <span class="admin-nav-text">
            <span class="admin-nav-title">Kiểm tra &amp; Chống gian lận</span>
            <span class="admin-nav-sub">Phòng lấy điểm &amp; Nhật ký 4 tầng</span>
          </span>
        </button>
        ${isAdmin
        ? `<button type="button" class="admin-nav-tab ${unreadPw > 0 ? "has-alert" : ""} ${subtab === "pw_alerts" ? "active" : ""}" data-tsub="pw_alerts">
                 <span class="admin-nav-icon">${ADMIN_NAV_ICONS.pw_alerts}</span>
                 <span class="admin-nav-text">
                   <span class="admin-nav-title">Báo cáo đổi mật khẩu</span>
                   <span class="admin-nav-sub">${unreadPw > 0 ? `${unreadPw} thông báo mới` : "Theo dõi bảo mật"}</span>
                 </span>
                 ${unreadPw > 0 ? `<span class="admin-nav-badge">${unreadPw}</span>` : ""}
               </button>`
        : ""
      }
      </nav>

      <div id="teacher-subview">
        ${subtab === "attendance"
        ? renderAttendanceView(classes)
        : subtab === "exam_mixer"
          ? renderExamMixerView()
          : subtab === "content" && isAdmin
            ? renderContentStudio()
            : subtab === "scores"
              ? renderScoresView(classes)
              : subtab === "proctoring"
                ? `<div id="teacher-exam-rooms-mount"></div>`
                : subtab === "pw_alerts" && isAdmin
                  ? renderPasswordAlertsView()
                  : renderMembersView()
      }
      </div>
      ${renderAnalyticsModal()}
      ${renderProctorTimelineModal()}
    `;

    container.querySelectorAll("[data-tsub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (subtab === "proctoring" && btn.dataset.tsub !== "proctoring") {
          stopExamRoomsTimers();
        }
        subtab = btn.dataset.tsub;
        clientCache.setTeacherData({ subtab });
        onSubRouteChange?.({ subtab, contentSubMode, examMixerMode });
        if (subtab === "exam_mixer" && examMixerMode === "matrix" && !examPool) {
          render();
          ensureExamPoolLoaded();
        } else if (subtab === "exam_mixer" && examMixerMode === "word" && wordMixer.sampleFiles === null) {
          render();
          ensureSampleExamsLoaded();
        } else {
          render();
        }
      });
    });

    container.querySelector("#teacher-refresh-btn")?.addEventListener("click", () => {
      examPool = null;
      clientCache.invalidateTeacherData();
      loadOverview(true);
      if (subtab === "exam_mixer") ensureExamPoolLoaded();
      showToast("Đã làm mới dữ liệu.", "success");
    });

    if (subtab === "proctoring") {
      const mountEl = container.querySelector("#teacher-exam-rooms-mount");
      if (mountEl) {
        mountExamRoomsPanel(mountEl, {
          activeTopicId: activeTopic?.id || topicsList[0]?.id || "chu-de-1",
          classes,
          showToast,
        });
      }
    }

    bindSubviewEvents();
  }

  // ================== 1. NHẬT KÝ VÀO/RỜI LỚP & ĐĂNG NHẬP ==================
  function renderAttendanceView(classes) {
    const sessions = (overview.sessions || []).filter((s) => {
      if (s.role !== "student") return false;
      if (classFilter && s.class_name !== classFilter) return false;
      if (searchFilter && !`${s.full_name} ${s.username}`.toLowerCase().includes(searchFilter.toLowerCase())) return false;
      return true;
    });

    const loginLogs = (overview.login_logs || []).filter((l) => {
      if (l.role !== "student") return false;
      if (classFilter && l.class_name !== classFilter) return false;
      if (searchFilter && !`${l.full_name} ${l.username}`.toLowerCase().includes(searchFilter.toLowerCase())) return false;
      return true;
    });

    const tabNames = { theory: "Lý thuyết", knowledge: "Hệ thống kiến thức", review: "Ôn tập", profile: "Hồ sơ" };
    const sessionsPage = pgStore.paginate("attendance_sessions", sessions, 10);
    const loginsPage = pgStore.paginate("attendance_logins", loginLogs, 10);

    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
            <h3 class="card-title" style="margin:0;">Nhật ký thời gian vào học &amp; rời lớp (${sessions.length})</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <select id="att-class-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="">Tất cả các lớp</option>
                ${classes.map((c) => `<option value="${c}" ${classFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
              </select>
              <input id="att-search" class="form-control form-control-sm" style="width:190px;" placeholder="Tìm học sinh..." value="${escapeHtml(searchFilter)}" />
              <a class="btn btn-primary btn-sm" href="${api.exportSessionsUrl(classFilter)}" target="_blank">Xuất CSV</a>
            </div>
          </div>

          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Học sinh</th><th>Lớp</th><th>Vào học</th><th>Rời lớp</th><th>Thời lượng</th><th>Mục gần nhất</th><th>Trạng thái</th></tr>
              </thead>
              <tbody>
                ${sessionsPage.items.length
        ? sessionsPage.items
          .map(
            (s) => `
                          <tr>
                            <td><strong>${escapeHtml(s.full_name)}</strong><br/><small style="color:var(--text-muted)">@${escapeHtml(s.username)}</small></td>
                            <td>${escapeHtml(s.class_name || "—")}</td>
                            <td>${formatDateTimeVN(s.enter_time)}</td>
                            <td>${s.leave_time ? formatDateTimeVN(s.leave_time) : `<span style="color:var(--green);font-weight:600;">Đang trong lớp</span>`}</td>
                            <td><strong>${formatDuration(s.duration_seconds)}</strong></td>
                            <td>${tabNames[s.last_tab] || escapeHtml(s.last_tab)}</td>
                            <td>${s.status === "active" ? `<span class="pill pill-green">Đang học</span>` : `<span class="pill pill-muted">Đã rời lớp</span>`}</td>
                          </tr>
                        `
          )
          .join("")
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:22px;">Không có dữ liệu phù hợp.</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(sessionsPage, { unitLabel: "phiên học" })}
        </div>

        <div class="card">
          <h3 class="card-title">Lịch sử đăng nhập hệ thống của Học sinh (${loginLogs.length} lượt)</h3>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>Họ và tên</th><th>Tên đăng nhập</th><th>Trường</th><th>Lớp</th><th>Số điện thoại</th><th>Thời điểm đăng nhập</th></tr>
              </thead>
              <tbody>
                ${loginsPage.items.length
        ? loginsPage.items
          .map(
            (l) => `
                          <tr>
                            <td><strong>${escapeHtml(l.full_name)}</strong></td>
                            <td>@${escapeHtml(l.username)}</td>
                            <td>${escapeHtml(l.school_name || "—")}</td>
                            <td>${escapeHtml(l.class_name || "—")}</td>
                            <td>${escapeHtml(l.phone || "—")}</td>
                            <td>${formatDateTimeVN(l.login_time)}</td>
                          </tr>
                        `
          )
          .join("")
        : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">Chưa có lịch sử đăng nhập mới.</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(loginsPage, { unitLabel: "lượt đăng nhập" })}
        </div>
      </div>
    `;
  }

  // ================== 2. TRỘN ĐỀ KIỂM TRA (TỪ FILE WORD .DOCX HOẶC MA TRẬN 3x3) ==================
  function renderExamMixerView() {
    const modeSwitcher = `
      <div class="segmented" style="margin-bottom:16px;flex-wrap:wrap;">
        <button type="button" class="seg-btn ${examMixerMode === "word" ? "active" : ""}" data-em-mode="word">
          📄 Trộn đề từ file Word (.docx)
        </button>
        <button type="button" class="seg-btn ${examMixerMode === "matrix" ? "active" : ""}" data-em-mode="matrix">
          🧮 Trộn đề từ Ngân hàng (Ma trận 3×3)
        </button>
      </div>
    `;

    if (examMixerMode === "word") {
      const wp = wordMixer.parsed;
      const ws = wp?.stats;
      const wc = wp?.content || { mcq: [], true_false: [], short_answer: [] };
      const letters = ["A", "B", "C", "D"];
      const codePreviewList = (examConfig.exam_codes || "")
        .split(/[,;\s]+/)
        .map((c) => c.trim())
        .filter(Boolean);

      return `
        <div>
          ${modeSwitcher}
          <div style="display:flex;flex-direction:column;gap:18px;">
            <!-- Bước 1: Tải file Word (.docx) & Nhận diện đáp án thông minh -->
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
                <div>
                  <h3 class="card-title" style="margin:0 0 3px;">Bước 1. Tải đề kiểm tra gốc từ file Word (.docx)</h3>
                  <p style="margin:0;font-size:0.83rem;color:var(--text-secondary);">
                    Dành cho <strong>Quản trị viên</strong> và <strong>Giáo viên</strong>: hệ thống tự đọc câu hỏi, hình ảnh, công thức, kiểm tra chính tả và nhận diện đáp án thông minh trước khi trộn.
                  </p>
                </div>
              </div>

              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin-bottom:14px;">
                <!-- Hướng dẫn 1: Quy ước câu hỏi & đáp án (chuẩn Young Mix / Bộ GD&ĐT) -->
                <div style="padding:14px 16px;border-radius:12px;border:1.5px dashed #94a3b8;background:#f8fafc;font-size:0.82rem;line-height:1.58;color:var(--text);">
                  <div style="font-weight:700;color:var(--primary);margin-bottom:8px;">📋 Hướng dẫn định dạng Câu hỏi &amp; Đáp án trong file Word (.docx)</div>
                  <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:5px;">
                    <li>Câu hỏi bắt đầu bằng chữ <strong>"Câu"</strong> (VD: <code>Câu 1</code>, <code>Câu 2</code>,...) hoặc chữ <strong>"Question"</strong> (VD: <code>Question 1</code>, <code>Question 2</code>,...).</li>
                    <li>Phải <strong>xuống dòng (gõ Enter)</strong> trước khi gõ các đáp án.</li>
                    <li>Các đáp án bắt đầu bằng <strong>"A."</strong>, <strong>"B."</strong>, <strong>"C."</strong>, <strong>"D."</strong>. Nếu cần <strong>cố định đáp án</strong> nào thì đặt thêm dấu <code><strong>#</strong></code> liền trước, ví dụ: <code><strong>#A.</strong></code>, <code><strong>#D.</strong></code>.</li>
                    <li>Mỗi đáp án nên nằm trên một dòng để hệ thống nhận dạng chính xác nhất.</li>
                    <li><strong>Đáp án đúng:</strong> tô <strong style="color:#dc2626;">Đỏ</strong> (<strong style="color:#dc2626;">A.</strong> hoặc <strong style="color:#dc2626;">#A.</strong>) hoặc <u><strong>gạch chân</strong></u> (<u>A.</u> hoặc <u>#A.</u>). Với <strong>Phần II (Đúng/Sai)</strong>: gạch chân hoặc tô đỏ <u>a)</u> là <strong>Đúng</strong>, không đánh dấu là <strong>Sai</strong>. Với <strong>Phần III (Trả lời ngắn)</strong>: đáp án ghi sau <code><strong>A.</strong></code>. Gợi ý ghi sau <code><strong>Giải chi tiết</strong></code>.</li>
                    <li>Các câu hỏi và đáp án có <strong>Hình ảnh</strong> cần để ở chế độ <strong>Inline With Text</strong> để khi hoán vị hình ảnh không bị nhảy lung tung.</li>
                  </ul>
                </div>

                <!-- Hướng dẫn 2: Quy ước thẻ nhóm trộn <g0>..<#g3> & 2 dạng đề hỗ trợ -->
                <div style="display:flex;flex-direction:column;gap:10px;">
                  <div style="padding:14px 16px;border-radius:12px;border:1.5px dashed #94a3b8;background:#f8fafc;font-size:0.82rem;line-height:1.55;color:var(--text);">
                    <div style="font-weight:700;color:var(--primary);margin-bottom:8px;">🧩 Quy ước thẻ nhóm câu hỏi khi trộn (tuỳ chọn)</div>
                    <div style="display:flex;flex-direction:column;gap:5px;">
                      <div><code><strong>&lt;g0&gt;</strong></code> — Nhóm câu hỏi <strong>không cần trộn</strong> (giữ nguyên thứ tự câu hỏi và đáp án).</div>
                      <div><code><strong>&lt;g1&gt;</strong></code> — Nhóm câu hỏi <strong>chỉ cần hoán vị các câu hỏi</strong> (giữ nguyên đáp án).</div>
                      <div><code><strong>&lt;g2&gt;</strong></code> — Nhóm câu hỏi <strong>chỉ cần hoán vị các đáp án</strong> (giữ nguyên câu hỏi).</div>
                      <div><code><strong>&lt;g3&gt;</strong></code> — Nhóm câu hỏi <strong>cần hoán vị cả các câu hỏi và các đáp án</strong> (mặc định).</div>
                      <div style="margin-top:3px;padding-top:6px;border-top:1px dashed var(--border);">
                        • Khi cần <strong>cố định vị trí nhóm</strong>, thêm dấu <code><strong>#</strong></code> liền trước: <code><strong>&lt;#g0&gt;</strong></code>, <code><strong>&lt;#g1&gt;</strong></code>, <code><strong>&lt;#g2&gt;</strong></code> hoặc <code><strong>&lt;#g3&gt;</strong></code>.
                      </div>
                    </div>
                  </div>

                  <div style="padding:11px 14px;border-radius:10px;border:1px solid var(--primary-border);background:#f0fdfa;font-size:0.81rem;line-height:1.5;">
                    <div style="font-weight:700;color:var(--primary);margin-bottom:4px;">✅ Tự động nhận diện 2 dạng đề chuẩn:</div>
                    <div><strong>• Dạng 1:</strong> Đề TN gồm <strong>3 phần chuẩn 2025</strong> (Phần I: 4 đáp án · Phần II: Đúng/Sai · Phần III: Trả lời ngắn).</div>
                    <div><strong>• Dạng 2:</strong> Đề TN gồm <strong>1 phần chỉ có 40 câu trắc nghiệm 4 đáp án</strong> (thang 10 điểm).</div>
                  </div>
                </div>
              </div>

              ${Array.isArray(wordMixer.sampleFiles) && wordMixer.sampleFiles.length
          ? `
                    <div style="margin-bottom:14px;padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:#fff;">
                      <div style="font-size:0.82rem;font-weight:700;color:var(--text);margin-bottom:8px;">
                        📁 Kho tệp trong thư mục <code>FILE ĐỀ MẪU</code> (${wordMixer.sampleFiles.length} tệp — bấm Nạp thử để trộn ngay hoặc Tải về tham khảo):
                      </div>
                      <div style="display:flex;flex-wrap:wrap;gap:8px;">
                        ${wordMixer.sampleFiles
            .map((sf) => {
              const isLoadingThis = wordMixer.loadingSampleName === sf.filename;
              return `
                              <div style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface-subtle);font-size:0.8rem;">
                                <span style="font-weight:600;">📄 ${escapeHtml(sf.filename)}</span>
                                <small style="color:var(--text-muted);">(${sf.size_kb} KB)</small>
                                <button type="button" class="btn btn-primary btn-sm" style="padding:3px 8px;font-size:0.75rem;" data-load-sample-exam="${escapeHtml(sf.filename)}" ${wordMixer.loading ? "disabled" : ""}>
                                  ${isLoadingThis ? "Đang nạp..." : "⚡ Nạp thử"}
                                </button>
                                <a class="btn btn-secondary btn-sm" style="padding:3px 8px;font-size:0.75rem;" href="${api.downloadExamMixerSampleUrl(sf.filename)}" target="_blank">⬇ Tải mẫu</a>
                              </div>
                            `;
            })
            .join("")}
                      </div>
                    </div>
                  `
          : ""
        }

              <div style="padding:16px;border:1.5px dashed var(--primary-border);border-radius:12px;background:var(--surface-tint);display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <label class="btn btn-primary" style="cursor:pointer;">
                  ${wordMixer.loading ? "Đang phân tích file Word..." : "📄 Tải lên file Word (.docx)"}
                  <input type="file" id="word-mixer-file-input" accept=".docx" style="display:none;" ${wordMixer.loading ? "disabled" : ""} />
                </label>
                <span id="word-mixer-upload-text" style="font-size:0.85rem;color:var(--text-secondary);">
                  ${wordMixer.loading
          ? "Đang tải lên và nhận diện câu hỏi, hình ảnh & đáp án..."
          : wp
            ? `Đã phân tích xong: <strong>${escapeHtml(wp.source_filename || wordMixer.file?.name || "đề-gốc.docx")}</strong>`
            : "Chọn tệp Word (.docx) đề kiểm tra gốc của Thầy/Cô"
        }
                </span>
              </div>

              ${wp && ws
          ? `
                    <div style="margin-top:14px;padding:14px 16px;border-radius:12px;border:1px solid var(--primary-border);background:#fff;">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
                        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                          ${ws.exam_format_label ? `<span class="pill pill-primary">${escapeHtml(ws.exam_format_label)}</span>` : ""}
                          <span class="pill pill-green">Tổng ${ws.total_questions} câu · ${ws.max_score} điểm</span>
                          ${ws.mcq_count ? `<span class="pill pill-muted">Phần I (TN): ${ws.mcq_count} câu (${ws.mcq_keyed}/${ws.mcq_count} có ĐA)</span>` : ""}
                          ${ws.tf_count ? `<span class="pill pill-muted">Phần II (Đ/S): ${ws.tf_count} câu (${ws.tf_keyed}/${ws.tf_count} có ĐA)</span>` : ""}
                          ${ws.sa_count ? `<span class="pill pill-muted">Phần III (TLN): ${ws.sa_count} câu (${ws.sa_keyed}/${ws.sa_count} có ĐA)</span>` : ""}
                          ${ws.images_count ? `<span class="pill pill-muted">${ws.images_count} hình ảnh</span>` : ""}
                          ${ws.fixed_options_count ? `<span class="pill pill-amber">${ws.fixed_options_count} đáp án cố định (#)</span>` : ""}
                          ${ws.spelling_auto_fixed ? `<span class="pill pill-amber">Đã chuẩn hoá ${ws.spelling_auto_fixed} lỗi chính tả/thuật ngữ</span>` : ""}
                        </div>
                        <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-word-preview">
                          ${wordMixer.showPreview ? "Ẩn danh sách câu hỏi" : "👁 Xem trước câu hỏi & đáp án đã nhận diện"}
                        </button>
                      </div>
                      ${Array.isArray(ws.groups_summary) && ws.groups_summary.length > 0
            ? `
                            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;font-size:0.78rem;">
                              <strong style="color:var(--text-secondary);">Nhóm trộn đã nhận diện:</strong>
                              ${ws.groups_summary
              .map(
                (g) =>
                  `<span class="pill pill-muted">${escapeHtml(g.part)} · <code>${escapeHtml(g.tag)}</code> (${g.count} câu)</span>`
              )
              .join("")}
                            </div>
                          `
            : ""
          }

                      ${(wp.warnings || []).length
            ? `<div class="mock-warning-box" style="margin-top:0;margin-bottom:8px;">
                               ${wp.warnings.map((w) => `<div>⚠️ ${escapeHtml(w)}</div>`).join("")}
                             </div>`
            : ""
          }

                      ${wordMixer.showPreview
            ? (() => {
              const flatPreviewRows = [
                ...(wc.mcq || []).map((q, idx) => ({ _kind: "mcq", _idx: idx, q })),
                ...(wc.true_false || []).map((q, idx) => ({ _kind: "true_false", _idx: idx, q })),
                ...(wc.short_answer || []).map((q, idx) => ({ _kind: "short_answer", _idx: idx, q })),
              ];
              const wxPage = pgStore.paginate("word_mixer_preview", flatPreviewRows, 10);
              return `
                            <div class="data-table-wrap" style="margin-top:10px;">
                              <table class="data-table">
                                <thead>
                                  <tr><th style="width:90px;">Phần / Câu</th><th>Nội dung câu hỏi</th><th style="width:180px;">Đáp án đã nhận diện</th></tr>
                                </thead>
                                <tbody>
                                  ${wxPage.items
                .map(({ _kind, _idx: idx, q }) => {
                  if (_kind === "mcq") {
                    const fixedBadge = (q.fixed_options || []).length
                      ? `<span class="pill pill-amber" style="margin-left:4px;font-size:0.7rem;">Cố định ${(q.fixed_options || []).map((i) => `#${letters[i]}`).join(",")}</span>`
                      : "";
                    return `
                                        <tr>
                                          <td>
                                            <strong>${ws.exam_format === "format_1part_mcq" ? `Câu ${idx + 1}` : `Phần I · C${idx + 1}`}</strong>
                                            ${q.group_tag ? `<br/><small style="color:var(--text-muted);"><code>${escapeHtml(q.group_tag)}</code></small>` : ""}
                                          </td>
                                          <td style="font-size:0.82rem;">${formatBioHtml((q.question || "").slice(0, 180))}</td>
                                          <td>
                                            ${q.correct_index !== null && q.correct_index !== undefined
                        ? `<span class="pill pill-green">Đáp án ${letters[q.correct_index] || "?"}</span>`
                        : `<span class="pill pill-red">Chưa nhận diện</span>`
                      }${fixedBadge}
                                          </td>
                                        </tr>
                                      `;
                  }
                  if (_kind === "true_false") {
                    const stSummary = (q.statements || [])
                      .map((s) => `${s.fixed ? "#" : ""}${s.key}-${s.answer === true ? "Đ" : s.answer === false ? "S" : "?"}`)
                      .join(" · ");
                    const allReady = (q.statements || []).every((s) => s.answer !== null && s.answer !== undefined);
                    return `
                                        <tr>
                                          <td>
                                            <strong>Phần II · C${idx + 1}</strong>
                                            ${q.group_tag ? `<br/><small style="color:var(--text-muted);"><code>${escapeHtml(q.group_tag)}</code></small>` : ""}
                                          </td>
                                          <td style="font-size:0.82rem;">${formatBioHtml((q.question || q.stem || "").slice(0, 180))}</td>
                                          <td><span class="pill ${allReady ? "pill-green" : "pill-amber"}">${escapeHtml(stSummary)}</span></td>
                                        </tr>
                                      `;
                  }
                  return `
                                      <tr>
                                        <td>
                                          <strong>Phần III · C${idx + 1}</strong>
                                          ${q.group_tag ? `<br/><small style="color:var(--text-muted);"><code>${escapeHtml(q.group_tag)}</code></small>` : ""}
                                        </td>
                                        <td style="font-size:0.82rem;">${formatBioHtml((q.question || "").slice(0, 180))}</td>
                                        <td>
                                          ${(q.accepted_answers || []).length
                      ? `<span class="pill pill-green">A. ${escapeHtml(q.accepted_answers[0])}</span>`
                      : `<span class="pill pill-red">Chưa nhận diện</span>`
                    }
                                        </td>
                                      </tr>
                                    `;
                })
                .join("")}
                                </tbody>
                              </table>
                            </div>
                            ${renderAntdPagination(wxPage, { unitLabel: "câu hỏi", compact: true })}
                          `;
            })()
            : ""
          }
                    </div>
                  `
          : ""
        }
            </div>

            <!-- Bước 2: Tiêu đề đề kiểm tra + Số lượng đề + Mã đề 4 số -->
            <div class="card">
              <h3 class="card-title">Bước 2. Tiêu đề đề kiểm tra, Số lượng đề &amp; Mã đề (mặc định 4 số)</h3>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;">
                <div class="form-group">
                  <label>Trường (tuỳ chọn — để trống sẽ ẩn):</label>
                  <input class="form-control" id="wx-school" value="${escapeHtml(examConfig.school_name)}" placeholder="VD: THPT ..., TT GDNN-GDTX ... (để trống sẽ ẩn)" />
                </div>
                <div class="form-group">
                  <label>Kỳ kiểm tra: *</label>
                  <input class="form-control" id="wx-period" value="${escapeHtml(examConfig.exam_period)}" placeholder="VD: KIỂM TRA GIỮA KÌ I" />
                </div>
                <div class="form-group">
                  <label>Năm học: *</label>
                  <input class="form-control" id="wx-year" value="${escapeHtml(examConfig.school_year)}" placeholder="VD: 2026 - 2027" />
                </div>
                <div class="form-group">
                  <label>Môn (tuỳ chọn — để trống sẽ ẩn):</label>
                  <input class="form-control" id="wx-subject" value="${escapeHtml(examConfig.subject)}" placeholder="VD: Sinh học 12, Hoá học 12, Toán 12..." />
                </div>
                <div class="form-group">
                  <label>Thời gian (phút): *</label>
                  <input type="number" min="5" max="180" class="form-control" id="wx-duration" value="${examConfig.duration_minutes}" />
                </div>
                <div class="form-group">
                  <label>Số lượng đề trộn: *</label>
                  <input type="number" min="1" max="30" class="form-control" id="wx-count" value="${examConfig.exam_count}" />
                </div>
              </div>

              <div class="form-group" style="margin-top:4px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                  <label style="margin:0;">Mã đề (mặc định 4 chữ số, tự chọn/chỉnh sửa tương ứng với số lượng đề):</label>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-soft btn-sm" id="btn-wx-sync-codes">Đồng bộ mã 4 số (${examConfig.exam_count} mã)</button>
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-wx-rand-codes">🎲 Tạo mã 4 số ngẫu nhiên</button>
                  </div>
                </div>
                <input class="form-control" id="wx-codes" value="${escapeHtml(examConfig.exam_codes)}" placeholder="VD: 1001, 1002, 1003, 1004" />
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
                  <span class="pill pill-muted">Đề gốc: 0000</span>
                  ${codePreviewList
          .slice(0, examConfig.exam_count)
          .map((c) => `<span class="pill pill-primary">Mã đề ${escapeHtml(c)}</span>`)
          .join("")}
                </div>
              </div>

              <div style="margin-top:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-lg" id="btn-generate-word-exam" ${wordMixer.generating || !wp ? "disabled" : ""}>
                  ${wordMixer.generating ? "Đang tách từng mã đề & nén gói ZIP..." : "🔀 Trộn đề & Xuất gói nén (.zip)"}
                </button>
                ${!wp ? `<span style="font-size:0.82rem;color:var(--text-muted);">Hãy tải lên file Word (.docx) ở Bước 1 trước khi bấm trộn đề.</span>` : ""}
              </div>

              ${wordMixer.result
          ? (() => {
            const rs = wordMixer.result.summary || {};
            const metaParts = [
              rs.school_name || "",
              rs.exam_period || "",
              rs.school_year ? `Năm học ${rs.school_year}` : "",
              rs.subject ? `Môn ${rs.subject}` : "",
              `${rs.duration_minutes || 45} phút`,
            ].filter(Boolean);
            const filesInZip = Array.isArray(rs.files_in_zip) ? rs.files_in_zip : [];
            return `
                        <div style="margin-top:16px;padding:16px;border-radius:10px;border:1px solid var(--primary-border);background:var(--surface-tint);">
                          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;">
                            <div>
                              <span class="pill pill-green">Đã trộn xong ${rs.exam_count} mã đề + Đề gốc ${escapeHtml(rs.original_code || "0000")}</span>
                              <div style="font-weight:700;margin-top:6px;">
                                Đề gốc: ${escapeHtml(rs.original_code || "0000")} · Mã đề trộn: ${escapeHtml((rs.exam_codes || []).join(", "))}
                              </div>
                              <div style="font-size:0.83rem;color:var(--text-secondary);margin-top:3px;">
                                ${escapeHtml(metaParts.join(" · "))}
                              </div>
                              <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:2px;">
                                Phần I: ${rs.mcq_count} câu · Phần II: ${rs.true_false_count} câu · Phần III: ${rs.short_answer_count} câu · Tổng thang điểm: <strong>${rs.max_score} điểm</strong>
                              </div>
                            </div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                              <a class="btn btn-primary" id="btn-dl-word-zip" href="${api.adminExamDownloadUrl(wordMixer.result.job_id, "zip")}" target="_blank">
                                📦 Tải trọn bộ file nén (.zip)
                              </a>
                              <a class="btn btn-soft" href="${api.adminExamDownloadUrl(wordMixer.result.job_id, "xlsx")}" target="_blank">
                                📊 Tải riêng Đáp án (.xlsx)
                              </a>
                              <a class="btn btn-secondary" href="${api.adminExamDownloadUrl(wordMixer.result.job_id, "docx")}" target="_blank">
                                📄 Tải bản gộp (.docx)
                              </a>
                            </div>
                          </div>
                          ${filesInZip.length
                ? `
                                <div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--primary-border);">
                                  <div style="font-size:0.8rem;font-weight:700;color:var(--text-secondary);margin-bottom:6px;">
                                    📂 Các tệp đã tách riêng trong gói nén (${filesInZip.length} tệp — bấm vào từng tệp để tải lẻ):
                                  </div>
                                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    ${filesInZip
                  .map((fname) => {
                    const isOrig = fname === "Ma_de_0000.docx";
                    const isXlsx = fname.toLowerCase().endsWith(".xlsx");
                    const icon = isXlsx ? "📊" : "📄";
                    const tag = isOrig ? " (Đề gốc)" : "";
                    return `<a class="btn btn-secondary btn-sm" style="padding:4px 9px;font-size:0.78rem;" href="${api.adminExamIndividualFileUrl(wordMixer.result.job_id, fname)}" target="_blank">${icon} ${escapeHtml(fname)}${tag}</a>`;
                  })
                  .join("")}
                                  </div>
                                </div>
                              `
                : ""
              }
                        </div>
                      `;
          })()
          : ""
        }
            </div>
          </div>
        </div>
      `;
    }

    if (!examPool) {
      return `
        <div>
          ${modeSwitcher}
          <div class="card" style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải ngân hàng câu hỏi các chủ đề...</div>
        </div>
      `;
    }

    const avail = computeAvailablePool();
    const sumCol = (k) => (matrix[k].nhan_biet || 0) + (matrix[k].thong_hieu || 0) + (matrix[k].van_dung || 0);
    const sumRow = (lv) => (matrix.mcq[lv] || 0) + (matrix.true_false[lv] || 0) + (matrix.short_answer[lv] || 0);
    const mcqTotal = sumCol("mcq");
    const tfTotal = sumCol("true_false");
    const saTotal = sumCol("short_answer");
    const grandQ = mcqTotal + tfTotal + saTotal;
    const mcqPts = Math.round(mcqTotal * 0.25 * 100) / 100;
    const tfPts = Math.round(tfTotal * 1.0 * 100) / 100;
    const saPts = Math.round(saTotal * 0.25 * 100) / 100;
    const grandPts = Math.round((mcqPts + tfPts + saPts) * 100) / 100;

    const levels = [
      { key: "nhan_biet", label: "Nhận biết" },
      { key: "thong_hieu", label: "Hiểu" },
      { key: "van_dung", label: "Vận dụng" },
    ];

    return `
      <div>
        ${modeSwitcher}
        <div style="display:flex;flex-direction:column;gap:18px;">
        <!-- Bước 1: Chọn nhiều bài học trong từng/nhiều chủ đề -->
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">Bước 1. Chọn Chủ đề &amp; Bài học cần trộn đề</h3>
              <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">Có thể chọn cùng lúc nhiều bài trong một hoặc nhiều chủ đề (${selectedLessonIds.size} bài đang chọn).</p>
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-soft btn-sm" id="ex-select-all">Chọn tất cả bài</button>
              <button type="button" class="btn btn-secondary btn-sm" id="ex-clear-all">Bỏ chọn hết</button>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px;">
            ${examPool
        .map((tp) => {
          const tpIds = (tp.lessons || []).map((l) => l.id);
          const allChecked = tpIds.length > 0 && tpIds.every((id) => selectedLessonIds.has(id));
          return `
                  <div style="border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--surface);">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--border);">
                      <label style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:0.88rem;cursor:pointer;">
                        <input type="checkbox" data-ex-topic="${tp.id}" ${allChecked ? "checked" : ""} />
                        <span>${escapeHtml(tp.title)}</span>
                      </label>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;">
                      ${(tp.lessons || [])
              .map((ls) => {
                const cMcq = (ls.counts?.mcq?.nhan_biet || 0) + (ls.counts?.mcq?.thong_hieu || 0) + (ls.counts?.mcq?.van_dung || 0);
                const cTf = (ls.counts?.true_false?.nhan_biet || 0) + (ls.counts?.true_false?.thong_hieu || 0) + (ls.counts?.true_false?.van_dung || 0);
                const cSa = (ls.counts?.short_answer?.nhan_biet || 0) + (ls.counts?.short_answer?.thong_hieu || 0) + (ls.counts?.short_answer?.van_dung || 0);
                return `
                            <label style="display:flex;align-items:flex-start;gap:8px;font-size:0.83rem;cursor:pointer;line-height:1.35;">
                              <input type="checkbox" data-ex-lesson="${ls.id}" ${selectedLessonIds.has(ls.id) ? "checked" : ""} style="margin-top:3px;" />
                              <span>
                                <strong>${escapeHtml(ls.number)}:</strong> ${escapeHtml(ls.title)}
                                <br/><small style="color:var(--text-muted);">${cMcq} MCQ · ${cTf} Đ/S · ${cSa} TLN</small>
                              </span>
                            </label>
                          `;
              })
              .join("")}
                    </div>
                  </div>
                `;
        })
        .join("")}
          </div>
        </div>

        <!-- Bước 2: Ma trận 3 dạng x 3 mức độ -->
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">Bước 2. Nhập Ma trận đề (3 dạng câu hỏi × 3 mức độ)</h3>
              <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
                Phần I (4 đáp án): 0,25đ/câu · Phần II (Đúng/Sai): 1 ý 0,1đ / 2 ý 0,25đ / 3 ý 0,5đ / 4 ý 1,0đ · Phần III (Trả lời ngắn): 0,25đ/câu (số ≤ 4 ký tự).
              </p>
            </div>
            <button type="button" class="btn btn-soft btn-sm" id="ex-preset-10">Gợi ý ma trận 10 điểm chuẩn</button>
          </div>

          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="min-width:130px;">Mức độ \ Dạng hỏi</th>
                  <th>Trắc nghiệm 4 đáp án<br/><small style="font-weight:500;">(0,25 điểm / câu)</small></th>
                  <th>Trắc nghiệm Đúng/Sai<br/><small style="font-weight:500;">(0,1 / 0,25 / 0,5 / 1,0đ)</small></th>
                  <th>Trắc nghiệm trả lời ngắn<br/><small style="font-weight:500;">(0,25đ · số ≤ 4 ký tự)</small></th>
                  <th>Tổng số câu</th>
                </tr>
              </thead>
              <tbody>
                ${levels
        .map((lv) => {
          const cells = ["mcq", "true_false", "short_answer"]
            .map((kind) => {
              const val = matrix[kind][lv.key] || 0;
              const maxA = avail[kind][lv.key] || 0;
              const over = val > maxA;
              return `
                          <td>
                            <div style="display:flex;align-items:center;gap:6px;">
                              <input type="number" min="0" max="200"
                                     class="form-control form-control-sm"
                                     style="width:74px;font-weight:700;text-align:center;${over ? "border-color:#dc2626;color:#dc2626;" : ""}"
                                     data-mx-kind="${kind}" data-mx-lv="${lv.key}" value="${val}" />
                              <span style="font-size:0.78rem;color:${over ? "#dc2626" : "var(--text-muted)"};font-weight:${over ? "700" : "500"};">
                                / ${maxA} có sẵn
                              </span>
                            </div>
                          </td>
                        `;
            })
            .join("");
          return `
                      <tr>
                        <td><strong>${lv.label}</strong></td>
                        ${cells}
                        <td><strong>${sumRow(lv.key)}</strong></td>
                      </tr>
                    `;
        })
        .join("")}
                <tr style="background:var(--surface-tint);">
                  <td><strong>Tổng số câu</strong></td>
                  <td><strong>${mcqTotal} câu</strong></td>
                  <td><strong>${tfTotal} câu</strong></td>
                  <td><strong>${saTotal} câu</strong></td>
                  <td><strong>${grandQ} câu</strong></td>
                </tr>
                <tr style="background:var(--surface-tint);">
                  <td><strong>Tổng điểm</strong></td>
                  <td><strong>${mcqPts} điểm</strong></td>
                  <td><strong>${tfPts} điểm</strong></td>
                  <td><strong>${saPts} điểm</strong></td>
                  <td><span class="pill ${grandPts === 10 ? "pill-green" : "pill-primary"}">${grandPts} điểm</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Bước 3: Số lượng đề, Mã đề 4 số & Xuất Word/Excel -->
        <div class="card">
          <h3 class="card-title">Bước 3. Tiêu đề, Số lượng đề &amp; Mã đề (mặc định 4 số) → Xuất Word + Excel</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
            <div class="form-group">
              <label>Trường (để trống sẽ ẩn):</label>
              <input class="form-control" id="ex-school" value="${escapeHtml(examConfig.school_name)}" placeholder="VD: THPT ..., TT GDNN-GDTX ... (để trống sẽ ẩn)" />
            </div>
            <div class="form-group">
              <label>Kỳ kiểm tra:</label>
              <input class="form-control" id="ex-title" value="${escapeHtml(examConfig.exam_period || examConfig.title)}" />
            </div>
            <div class="form-group">
              <label>Năm học:</label>
              <input class="form-control" id="ex-year" value="${escapeHtml(examConfig.school_year)}" />
            </div>
            <div class="form-group">
              <label>Môn (để trống sẽ ẩn):</label>
              <input class="form-control" id="ex-subject" value="${escapeHtml(examConfig.subject)}" placeholder="VD: Sinh học 12..." />
            </div>
            <div class="form-group">
              <label>Thời gian (phút):</label>
              <input type="number" min="5" max="180" class="form-control" id="ex-duration" value="${examConfig.duration_minutes}" />
            </div>
            <div class="form-group">
              <label>Số lượng đề trộn *</label>
              <input type="number" min="1" max="30" class="form-control" id="ex-count" value="${examConfig.exam_count}" />
            </div>
          </div>
          <div class="form-group">
            <label>Mã đề (mặc định 4 số, ngăn cách bằng dấu phẩy; nếu nhập mã đầu hệ thống tự đánh tiếp)</label>
            <input class="form-control" id="ex-codes" value="${escapeHtml(examConfig.exam_codes)}" placeholder="VD: 1001, 1002, 1003, 1004" />
          </div>

          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px;">
            <button type="button" class="btn btn-primary btn-lg" id="btn-generate-exam" ${examGenerating ? "disabled" : ""}>
              ${examGenerating ? "Đang trộn đề & nén gói ZIP..." : "Tạo & Trộn đề thi (File nén .zip)"}
            </button>
          </div>

          ${examResult
        ? (() => {
          const filesInZip = Array.isArray(examResult.summary?.files_in_zip) ? examResult.summary.files_in_zip : [];
          return `
                    <div style="margin-top:16px;padding:16px;border-radius:10px;border:1px solid var(--primary-border);background:var(--surface-tint);">
                      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;">
                        <div>
                          <span class="pill pill-green">Đã trộn xong ${examResult.summary.exam_count} đề + Đề gốc ${escapeHtml(examResult.summary.original_code || "0000")}</span>
                          <div style="font-weight:700;margin-top:6px;">
                            Đề gốc: ${escapeHtml(examResult.summary.original_code || "0000")} · Mã đề: ${escapeHtml((examResult.summary.exam_codes || []).join(", "))}
                          </div>
                          <div style="font-size:0.84rem;color:var(--text-secondary);margin-top:2px;">
                            Phần I: ${examResult.summary.mcq_count} câu · Phần II: ${examResult.summary.true_false_count} câu · Phần III: ${examResult.summary.short_answer_count} câu · Tổng thang điểm: <strong>${examResult.summary.max_score} điểm</strong>
                          </div>
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                          <a class="btn btn-primary" href="${api.adminExamDownloadUrl(examResult.job_id, "zip")}" target="_blank" id="btn-dl-exam-zip">
                            📦 Tải trọn bộ file nén (.zip)
                          </a>
                          <a class="btn btn-soft" href="${api.adminExamDownloadUrl(examResult.job_id, "xlsx")}" target="_blank" id="btn-dl-exam-xlsx">
                            📊 Tải riêng Đáp án (.xlsx)
                          </a>
                          <a class="btn btn-secondary" href="${api.adminExamDownloadUrl(examResult.job_id, "docx")}" target="_blank" id="btn-dl-exam-docx">
                            📄 Tải bản gộp (.docx)
                          </a>
                        </div>
                      </div>
                      ${filesInZip.length
              ? `
                            <div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--primary-border);display:flex;gap:6px;flex-wrap:wrap;">
                              ${filesInZip
                .map((fname) => {
                  const isOrig = fname === "Ma_de_0000.docx";
                  const icon = fname.toLowerCase().endsWith(".xlsx") ? "📊" : "📄";
                  return `<a class="btn btn-secondary btn-sm" style="padding:4px 9px;font-size:0.78rem;" href="${api.adminExamIndividualFileUrl(examResult.job_id, fname)}" target="_blank">${icon} ${escapeHtml(fname)}${isOrig ? " (Đề gốc)" : ""}</a>`;
                })
                .join("")}
                            </div>
                          `
              : ""
            }
                    </div>
                  `;
        })()
        : ""
      }
        </div>
      </div>
      </div>
    `;
  }

  // ================== 3. CHỈNH SỬA & THÊM NỘI DUNG MỚI ==================
  function renderContentStudio() {
    const t = activeTopic;
    const lessons = t?.lessons || [];
    const prev = importState.preview;
    const st = prev?.stats;

    const editingLesson = lessons.find((l) => l.id === editLessonId) || null;
    const lessonPlainText = editingLesson
      ? (editingLesson.sections || [])
        .map((sec) => {
          const body = (sec.blocks || [])
            .filter((b) => b.type === "paragraph" || b.text)
            .map((b) => b.text)
            .join("\n");
          return `## ${sec.heading}\n${body}`;
        })
        .join("\n\n")
      : "";

    return `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="admin-subpills" role="tablist" aria-label="Công cụ biên soạn nội dung">
          <button type="button" class="admin-subpill ${contentSubMode === "add_topic" ? "active" : ""}" data-csub="add_topic">Thêm Chủ đề mới (Word/PDF)</button>
          <button type="button" class="admin-subpill ${contentSubMode === "add_question" ? "active" : ""}" data-csub="add_question">Thêm câu hỏi mới</button>
          <button type="button" class="admin-subpill ${contentSubMode === "edit_lesson" ? "active" : ""}" data-csub="edit_lesson">Sửa / Thêm bài Lý thuyết</button>
          <button type="button" class="admin-subpill ${contentSubMode === "edit_knowledge" ? "active" : ""}" data-csub="edit_knowledge">Sửa / Thêm Hệ thống kiến thức</button>
          <button type="button" class="admin-subpill ${contentSubMode === "interactive_ppt" ? "active" : ""}" data-csub="interactive_ppt">🎙 Bài giảng tương tác (PowerPoint)</button>
          <button type="button" class="admin-subpill ${contentSubMode === "youtube" ? "active" : ""}" data-csub="youtube">Video YouTube</button>
          <button type="button" class="admin-subpill ${contentSubMode === "import" ? "active" : ""}" data-csub="import">Cập nhật Chủ đề hiện tại</button>
        </div>

        ${cacheInfo
        ? `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:11px 16px;border-radius:10px;border:1px solid var(--border);background:var(--surface);font-size:0.82rem;">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <span class="pill ${cacheInfo.redis_connected ? "pill-green" : "pill-primary"}">Cache: ${escapeHtml(cacheInfo.backend)}</span>
                  <span style="color:var(--text-secondary);">
                    Tỉ lệ trúng cache: <strong>${cacheInfo.hit_rate_percent}%</strong> · Đang lưu: <strong>${cacheInfo.l1_entries}</strong> khoá (L1: ${cacheInfo.l1_hits} · Redis: ${cacheInfo.redis_hits})
                  </span>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-clear-cache" ${cacheClearing ? "disabled" : ""}>
                  ${cacheClearing ? "Đang làm mới..." : "Làm mới Cache"}
                </button>
              </div>
            `
        : ""
      }

        ${contentSubMode === "add_question"
        ? (() => {
          const allFlat = getBulkQFlatItems();
          const bqParsed = bulkQDraft.parsed;
          const mcqCount = (bqParsed?.questions?.mcq || []).length;
          const tfCount = (bqParsed?.questions?.true_false || []).length;
          const saCount = (bqParsed?.questions?.short_answer || []).length;
          const totalCount = allFlat.length;
          const keyedCount = allFlat.filter((x) => x.ready).length;
          const missingKeyCount = totalCount - keyedCount;
          const filteredFlat = allFlat.filter((it) => {
            if (bulkQDraft.filter === "all") return true;
            if (bulkQDraft.filter === "missing_key") return !it.ready;
            return it.kind === bulkQDraft.filter;
          });
          const selectedCount = allFlat.filter((it) => bulkQDraft.selectedIds.has(it.q.id)).length;
          const bqPage = pgStore.paginate("bulk_q_preview", filteredFlat, 10);
          const curDefLessonId = bulkQDraft.lessonId && lessons.some((l) => l.id === bulkQDraft.lessonId)
            ? bulkQDraft.lessonId
            : (lessons[0]?.id || "");
          bulkQDraft.lessonId = curDefLessonId;

          return `
              <div class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
                  <div>
                    <h3 class="card-title" style="margin:0 0 3px;">Thêm câu hỏi ôn tập mới vào ${escapeHtml(t.title)}</h3>
                    <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                      Hỗ trợ tải hàng loạt từ file <strong>Word (.docx)</strong> hoặc <strong>PDF (.pdf)</strong> với đầy đủ quy tắc nhận diện đáp án &amp; lời giải, hoặc thêm từng câu thủ công.
                    </p>
                  </div>
                  <div class="segmented">
                    <button type="button" class="seg-btn ${addQuestionMode === "file" ? "active" : ""}" data-addq-mode="file">📄 Tải file Word / PDF hàng loạt</button>
                    <button type="button" class="seg-btn ${addQuestionMode === "manual" ? "active" : ""}" data-addq-mode="manual">✍️ Thêm từng câu thủ công</button>
                  </div>
                </div>

                ${addQuestionMode === "file"
              ? `
                  <!-- CHẾ ĐỘ 1: THÊM HÀNG LOẠT TỪ FILE WORD (.DOCX) HOẶC PDF (.PDF) -->
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:12px;">
                    <div class="form-group" style="margin:0;">
                      <label>Gán vào bài học mặc định *</label>
                      <select class="form-control form-control-sm" id="bq-default-lesson">
                        ${lessons.map((l) => `<option value="${escapeHtml(l.id)}" ${curDefLessonId === l.id ? "selected" : ""}>${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`).join("")}
                      </select>
                    </div>
                    <div class="form-group" style="margin:0;">
                      <label>Mức độ nhận thức mặc định (khi file không ghi sẵn)</label>
                      <select class="form-control form-control-sm" id="bq-default-level">
                        <option value="nhan_biet" ${bulkQDraft.defaultLevel === "nhan_biet" ? "selected" : ""}>Nhận biết</option>
                        <option value="thong_hieu" ${bulkQDraft.defaultLevel === "thong_hieu" ? "selected" : ""}>Hiểu (Thông hiểu)</option>
                        <option value="van_dung" ${bulkQDraft.defaultLevel === "van_dung" ? "selected" : ""}>Vận dụng</option>
                      </select>
                    </div>
                  </div>

                  <div class="mock-upload-guide" style="margin-top:0;margin-bottom:14px;">
                    <div class="mock-upload-guide-title">📌 Quy tắc nhận diện câu hỏi &amp; gợi ý đáp án (đồng bộ 100% với hệ thống hiện tại):</div>
                    <div class="mock-upload-guide-grid">
                      <div><strong>• TN 4 đáp án &amp; Đúng/Sai:</strong> Đáp án <strong>Đúng</strong> được <u><strong>gạch chân</strong></u> (hoặc tô đỏ / dòng <code>Đáp án:</code> / bảng đáp án cuối file).</div>
                      <div><strong>• Trả lời ngắn:</strong> Ghi đáp án ngay sau <code><strong>A.</strong></code> (VD: <code>A. 12,5</code>) hoặc <code>Đáp án:</code>.</div>
                      <div><strong>• Gợi ý đáp án:</strong> Tự trích nội dung sau <code><strong>Giải chi tiết</strong></code>, <code>Hướng dẫn giải</code> hoặc <code>Lời giải</code>.</div>
                      <div><strong>• Hỗ trợ đầy đủ:</strong> Hình ảnh nhúng, bảng dữ liệu, công thức Word, chuẩn hoá chính tả SGK &amp; gắn thêm PDF Đáp án.</div>
                    </div>
                  </div>

                  <div style="padding:16px;border:1.5px dashed var(--primary-border);border-radius:12px;background:var(--surface-tint);margin-bottom:14px;">
                    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                      <label class="btn btn-primary" style="cursor:pointer;">
                        ${bulkQDraft.loading ? "Đang đọc & nhận diện câu hỏi..." : "📤 Chọn file Word (.docx) hoặc PDF (.pdf)"}
                        <input type="file" id="bulk-q-file-input" accept=".docx,.pdf" style="display:none;" ${bulkQDraft.loading ? "disabled" : ""} />
                      </label>
                      <span id="bulk-q-upload-text" style="font-size:0.85rem;color:var(--text-secondary);">
                        ${bulkQDraft.loading
                          ? "Đang chuẩn bị tải tệp câu hỏi lên..."
                          : bqParsed
                          ? `Đã phân tích xong: <strong>${escapeHtml(bqParsed.filename)}</strong> (${totalCount} câu hỏi)`
                          : "Tự động tách 3 phần: Trắc nghiệm 4 đáp án, Đúng/Sai & Trả lời ngắn — không ghi đè câu hỏi cũ"}
                      </span>
                    </div>
                    ${bulkQDraft.loading
                      ? `<div style="margin-top:10px;height:6px;border-radius:999px;background:rgba(15,118,110,0.14);overflow:hidden;">
                           <div id="bulk-q-upload-bar" style="height:100%;width:10%;background:var(--primary);transition:width 0.15s ease;"></div>
                         </div>`
                      : ""
                    }
                  </div>

                  ${bqParsed
                    ? `
                      <div style="padding:14px 16px;border-radius:12px;border:1.5px solid var(--primary-border);background:#ffffff;">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
                          <div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px;">
                              <span class="pill pill-green">✓ Nhận diện được ${totalCount} câu hỏi</span>
                              <span class="pill pill-primary">TN 4 ĐA: ${mcqCount}</span>
                              <span class="pill pill-muted">Đúng/Sai: ${tfCount}</span>
                              <span class="pill pill-muted">TL ngắn: ${saCount}</span>
                              <span class="pill ${missingKeyCount > 0 ? "pill-amber" : "pill-green"}">Đã có đáp án: ${keyedCount}/${totalCount}</span>
                              ${(bqParsed.stats?.images_count || 0) > 0 ? `<span class="pill pill-muted">🖼 ${bqParsed.stats.images_count} ảnh</span>` : ""}
                              ${(bqParsed.stats?.tables_count || 0) > 0 ? `<span class="pill pill-muted">📊 ${bqParsed.stats.tables_count} bảng</span>` : ""}
                            </div>
                            ${bqParsed.spelling_report && (bqParsed.spelling_report.auto_fixed_count || 0) > 0
                              ? `<div style="font-size:0.78rem;color:#0f766e;">✓ Chuẩn hoá chính tả SGK Sinh học 12: tự động sửa ${bqParsed.spelling_report.auto_fixed_count} mục.</div>`
                              : ""
                            }
                            ${bulkQDraft.pdfReport
                              ? `<div style="font-size:0.78rem;color:#15803d;font-weight:600;margin-top:3px;">✓ Đã đối chiếu PDF Đáp án (${escapeHtml(bulkQDraft.pdfReport.source_name || "")}): khớp thêm ${bulkQDraft.pdfReport.total_matched || 0} câu.</div>`
                              : ""
                            }
                          </div>
                          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
                              ${bulkQDraft.applyingPdf ? "Đang khớp PDF..." : "📎 Đối chiếu thêm PDF Đáp án"}
                              <input type="file" id="bulk-q-answer-pdf-input" accept=".pdf" style="display:none;" ${bulkQDraft.applyingPdf ? "disabled" : ""} />
                            </label>
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-reset-bulk-q">✕ Chọn file khác</button>
                          </div>
                        </div>

                        <!-- Bộ lọc & Chọn tất cả -->
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
                          <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="btn btn-sm ${bulkQDraft.filter === "all" ? "btn-primary" : "btn-secondary"}" data-bq-filter="all">Tất cả (${totalCount})</button>
                            ${mcqCount ? `<button type="button" class="btn btn-sm ${bulkQDraft.filter === "mcq" ? "btn-primary" : "btn-secondary"}" data-bq-filter="mcq">TN 4 ĐA (${mcqCount})</button>` : ""}
                            ${tfCount ? `<button type="button" class="btn btn-sm ${bulkQDraft.filter === "true_false" ? "btn-primary" : "btn-secondary"}" data-bq-filter="true_false">Đúng/Sai (${tfCount})</button>` : ""}
                            ${saCount ? `<button type="button" class="btn btn-sm ${bulkQDraft.filter === "short_answer" ? "btn-primary" : "btn-secondary"}" data-bq-filter="short_answer">TL ngắn (${saCount})</button>` : ""}
                            ${missingKeyCount ? `<button type="button" class="btn btn-sm ${bulkQDraft.filter === "missing_key" ? "btn-primary" : "btn-secondary"}" data-bq-filter="missing_key">⚠️ Thiếu đáp án (${missingKeyCount})</button>` : ""}
                          </div>
                          <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;cursor:pointer;margin:0;">
                            <input type="checkbox" id="chk-bq-select-all" ${selectedCount === totalCount && totalCount > 0 ? "checked" : ""} />
                            Chọn tất cả (${selectedCount}/${totalCount} câu sẽ lưu)
                          </label>
                        </div>

                        <!-- Danh sách xem trước & chỉnh nhanh từng câu -->
                        <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:12px;">
                          ${bqPage.items.length
                            ? bqPage.items
                                .map((it) => {
                                  const q = it.q;
                                  const isSel = bulkQDraft.selectedIds.has(q.id);
                                  const kLabel = it.kind === "mcq" ? "TN 4 đáp án" : it.kind === "true_false" ? "Đúng / Sai" : "Trả lời ngắn";
                                  const stemHtml = formatBioHtml(it.kind === "true_false" ? (q.stem || "") : (q.question || ""));
                                  return `
                                    <div style="padding:12px 14px;border-radius:10px;border:1px solid ${isSel ? "var(--primary-border)" : "#e2e8f0"};background:${isSel ? "#ffffff" : "#f8fafc"};opacity:${isSel ? "1" : "0.65"};">
                                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                                        <label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;margin:0;font-weight:700;font-size:0.85rem;">
                                          <input type="checkbox" data-bq-check="${escapeHtml(q.id)}" ${isSel ? "checked" : ""} />
                                          <span class="rt-num-badge is-teal">${kLabel} #${q.orig_num || it.idx + 1}</span>
                                          <span class="rt-num-badge ${it.ready ? "is-blue" : "is-amber"}">${it.ready ? "✓ Có đáp án" : "⚠️ Chưa có đáp án"}</span>
                                        </label>
                                        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                                          <select class="form-control form-control-sm" data-bq-lesson="${escapeHtml(q.id)}" style="width:auto;max-width:190px;font-size:0.76rem;">
                                            ${lessons.map((l) => `<option value="${escapeHtml(l.id)}" ${q.lesson_id === l.id ? "selected" : ""}>${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`).join("")}
                                          </select>
                                          <select class="form-control form-control-sm" data-bq-level="${escapeHtml(q.id)}" style="width:auto;font-size:0.76rem;">
                                            <option value="nhan_biet" ${q.cognitive_level === "nhan_biet" ? "selected" : ""}>Nhận biết</option>
                                            <option value="thong_hieu" ${q.cognitive_level === "thong_hieu" ? "selected" : ""}>Hiểu</option>
                                            <option value="van_dung" ${q.cognitive_level === "van_dung" ? "selected" : ""}>Vận dụng</option>
                                          </select>
                                        </div>
                                      </div>

                                      <div style="font-size:0.88rem;line-height:1.5;color:#0f172a;margin-bottom:8px;">${stemHtml}</div>

                                      ${(q.images || []).length
                                        ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                                             ${q.images.map((src) => `<img src="${escapeHtml(src.startsWith("data:") ? src : withBase(src))}" alt="Hình minh hoạ" style="max-height:110px;border-radius:8px;border:1px solid var(--border);" />`).join("")}
                                           </div>`
                                        : ""
                                      }
                                      ${(q.tables || []).length
                                        ? `<div style="font-size:0.75rem;color:#0369a1;margin-bottom:6px;">📊 Kèm ${q.tables.length} bảng dữ liệu (đã trích xuất đầy đủ).</div>`
                                        : ""
                                      }

                                      ${it.kind === "mcq"
                                        ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:6px;margin-bottom:8px;">
                                             ${(q.options || [])
                                               .map((opt, oi) => {
                                                 const isCorr = q.correct_index === oi;
                                                 return `
                                                   <button type="button" data-bq-mcq-ans="${escapeHtml(q.id)}" data-bq-opt="${oi}"
                                                     style="text-align:left;padding:7px 10px;border-radius:8px;cursor:pointer;font-size:0.82rem;border:1.5px solid ${isCorr ? "#16a34a" : "#e2e8f0"};background:${isCorr ? "#f0fdf4" : "#f8fafc"};color:#0f172a;">
                                                     <strong style="color:${isCorr ? "#15803d" : "#475569"};">${String.fromCharCode(65 + oi)}.</strong> ${formatBioHtml(opt)} ${isCorr ? `<span style="color:#15803d;font-weight:800;">✓</span>` : ""}
                                                   </button>
                                                 `;
                                               })
                                               .join("")}
                                           </div>`
                                        : it.kind === "true_false"
                                        ? `<div style="display:flex;flex-direction:column;gap:5px;margin-bottom:8px;">
                                             ${(q.statements || [])
                                               .map(
                                                 (st, si) => `
                                                 <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:0.82rem;">
                                                   <div><strong>${escapeHtml(st.key)})</strong> ${formatBioHtml(st.text)}</div>
                                                   <div style="display:flex;gap:4px;flex-shrink:0;">
                                                     <button type="button" class="btn btn-sm ${st.answer === true ? "btn-primary" : "btn-secondary"}" data-bq-tf-ans="${escapeHtml(q.id)}" data-bq-si="${si}" data-bq-val="true" style="padding:2px 8px;font-size:0.74rem;">Đúng</button>
                                                     <button type="button" class="btn btn-sm ${st.answer === false ? "btn-primary" : "btn-secondary"}" data-bq-tf-ans="${escapeHtml(q.id)}" data-bq-si="${si}" data-bq-val="false" style="padding:2px 8px;font-size:0.74rem;">Sai</button>
                                                   </div>
                                                 </div>
                                               `
                                               )
                                               .join("")}
                                           </div>`
                                        : `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                                             <span style="font-size:0.8rem;font-weight:700;color:var(--text-secondary);">Đáp án chuẩn (TLN):</span>
                                             <input type="text" class="form-control form-control-sm" data-bq-sa-ans="${escapeHtml(q.id)}" maxlength="6" placeholder="VD: 12,5"
                                               value="${escapeHtml((q.accepted_answers || [])[0] || "")}" style="width:130px;font-weight:700;text-align:center;" />
                                           </div>`
                                      }

                                      <div style="display:flex;align-items:center;gap:8px;">
                                        <span style="font-size:0.76rem;color:var(--text-muted);white-space:nowrap;">Gợi ý lời giải:</span>
                                        <input type="text" class="form-control form-control-sm" data-bq-exp="${escapeHtml(q.id)}" placeholder="Tự trích từ Giải chi tiết (có thể sửa nhanh)..."
                                          value="${escapeHtml(q.explanation || "")}" style="font-size:0.8rem;" />
                                      </div>
                                    </div>
                                  `;
                                })
                                .join("")
                            : `<div style="text-align:center;color:var(--text-muted);padding:18px;">Không có câu hỏi nào ở bộ lọc này.</div>`
                          }
                        </div>

                        ${renderAntdPagination(bqPage, { unitLabel: "câu hỏi", compact: true })}

                        <div style="display:flex;justify-content:flex-end;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
                          <span style="font-size:0.8rem;color:var(--text-muted);">
                            Các câu hỏi mới sẽ được <strong>thêm tiếp vào cuối ngân hàng</strong> — giữ nguyên 100% câu hỏi cũ.
                          </span>
                          <button type="button" class="btn btn-primary" id="btn-commit-bulk-q" ${bulkQDraft.saving || selectedCount === 0 ? "disabled" : ""}>
                            ${bulkQDraft.saving ? "Đang lưu vào ngân hàng..." : `✓ Lưu ${selectedCount} câu hỏi đã chọn vào ngân hàng`}
                          </button>
                        </div>
                      </div>
                    `
                    : ""
                  }
                `
              : `
                <!-- CHẾ ĐỘ 2: THÊM TỪNG CÂU THỦ CÔNG (GIỮ NGUYÊN 100% + CÔNG CỤ KIỂU GENE & PHÂN SỐ) -->
                <div id="admin-addq-bmt-host" style="margin-bottom:12px;"></div>
                <form id="admin-add-question-form">
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;">
                    <div class="form-group">
                      <label>Thuộc bài học *</label>
                      <select class="form-control" name="lesson_id" required>
                        ${lessons.map((l) => `<option value="${l.id}">${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`).join("")}
                      </select>
                    </div>
                    <div class="form-group">
                      <label>Dạng câu hỏi *</label>
                      <select class="form-control" name="q_type" id="admin-new-qtype">
                        <option value="mcq" ${newQuestionType === "mcq" ? "selected" : ""}>3.1 Trắc nghiệm 4 đáp án (0,25đ)</option>
                        <option value="true_false" ${newQuestionType === "true_false" ? "selected" : ""}>3.2 Trắc nghiệm Đúng/Sai (1,0đ)</option>
                        <option value="short_answer" ${newQuestionType === "short_answer" ? "selected" : ""}>3.3 Trả lời ngắn (0,25đ · số ≤ 4 ký tự)</option>
                      </select>
                    </div>
                    <div class="form-group">
                      <label>Mức độ nhận thức *</label>
                      <select class="form-control" name="cognitive_level">
                        <option value="nhan_biet">Nhận biết</option>
                        <option value="thong_hieu">Hiểu</option>
                        <option value="van_dung">Vận dụng</option>
                      </select>
                    </div>
                  </div>

                  <div class="form-group">
                    <label>Nội dung câu hỏi *</label>
                    <textarea class="form-control" name="question" id="admin-addq-question-ta" rows="3" required placeholder="Nhập nội dung câu hỏi Sinh học 12 (hỗ trợ kiểu gene & phân số \\frac{a}{b})..."></textarea>
                    <div class="q-editor-preview" id="admin-addq-preview-wrap" style="display:none;margin-top:6px;">
                      <div class="q-editor-preview-lbl">Xem trước công thức &amp; kiểu gene:</div>
                      <div id="admin-addq-preview"></div>
                    </div>
                  </div>

                  ${newQuestionType === "mcq"
          ? `
                        <div class="form-row-2">
                          <div class="form-group"><label>Phương án A *</label><input class="form-control" name="opt_a" required /></div>
                          <div class="form-group"><label>Phương án B *</label><input class="form-control" name="opt_b" required /></div>
                          <div class="form-group"><label>Phương án C *</label><input class="form-control" name="opt_c" required /></div>
                          <div class="form-group"><label>Phương án D *</label><input class="form-control" name="opt_d" required /></div>
                        </div>
                        <div class="form-group" style="max-width:240px;">
                          <label>Đáp án đúng *</label>
                          <select class="form-control" name="correct_index">
                            <option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option>
                          </select>
                        </div>
                      `
          : newQuestionType === "true_false"
            ? `
                        ${["a", "b", "c", "d"]
              .map(
                (k) => `
                            <div style="display:grid;grid-template-columns:1fr 130px;gap:10px;align-items:end;margin-bottom:8px;">
                              <div class="form-group" style="margin:0;">
                                <label>Ý ${k}) *</label>
                                <input class="form-control" name="tf_${k}" required placeholder="Nội dung phát biểu ý ${k}..." />
                              </div>
                              <div class="form-group" style="margin:0;">
                                <label>Đáp án ý ${k}</label>
                                <select class="form-control" name="tf_${k}_ans">
                                  <option value="true">Đúng</option>
                                  <option value="false">Sai</option>
                                </select>
                              </div>
                            </div>
                          `
              )
              .join("")}
                      `
            : `
                        <div class="form-group" style="max-width:300px;">
                          <label>Đáp án chuẩn (giá trị số tối đa 4 ký tự: số, -, ,) *</label>
                          <input class="form-control" name="sa_answer" maxlength="4" required placeholder="VD: 12,5 hoặc -2" />
                        </div>
                      `
        }

                  <div class="form-group">
                    <label>Giải thích (tuỳ chọn)</label>
                    <input class="form-control" name="explanation" placeholder="Gợi ý lời giải sau khi học sinh nộp bài" />
                  </div>

                  <button type="submit" class="btn btn-primary">Lưu câu hỏi vào ngân hàng</button>
                </form>
                `
                }
              </div>
            `;
        })()
        : contentSubMode === "edit_lesson"
          ? `
              <div style="display:flex;flex-direction:column;gap:14px;">
                <div class="card" style="padding:14px 18px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;">
                    <div>
                      <h3 class="card-title" style="margin:0 0 3px;">Biên soạn &amp; Sửa Lý thuyết — ${escapeHtml(t.title)}</h3>
                      <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                        Chọn bài học có sẵn để chỉnh sửa trực quan theo chuẩn Word + Notion, hoặc chọn <strong>+ Thêm bài học mới</strong>.
                      </p>
                    </div>
                    <div class="form-group" style="margin:0;min-width:280px;flex:0 1 420px;">
                      <label style="font-size:0.78rem;">Chọn bài học đang biên soạn</label>
                      <select class="form-control form-control-sm" id="admin-edit-lesson-select">
                        <option value="__new__" ${editLessonId === "__new__" ? "selected" : ""}>＋ Thêm bài học mới vào chủ đề này</option>
                        ${lessons
                .map(
                  (l) => `<option value="${l.id}" ${editLessonId === l.id ? "selected" : ""}>${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`
                )
                .join("")}
                      </select>
                    </div>
                  </div>
                </div>

                <div id="admin-theory-pro-mount"></div>
              </div>
            `
          : contentSubMode === "edit_knowledge"
            ? (() => {
              const ksUnits = Array.isArray(t.knowledge_system?.units) ? t.knowledge_system.units : [];
              return `
                <div style="display:flex;flex-direction:column;gap:14px;">
                  <div class="card" style="padding:14px 18px;">
                    <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;">
                      <div>
                        <h3 class="card-title" style="margin:0 0 3px;">Biên soạn &amp; Sửa Hệ thống kiến thức — ${escapeHtml(t.title)}</h3>
                        <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                          Sử dụng cùng trình soạn thảo Word + Notion (phân cấp 4 cấp, bảng màu, kéo thả, tự lưu, viết kiểu gene &amp; phân số toán học) và tự động bảo toàn đáp án các phiếu bài tập tương tác.
                        </p>
                      </div>
                      <div class="form-group" style="margin:0;min-width:280px;flex:0 1 420px;">
                        <label style="font-size:0.78rem;">Chọn phiếu Hệ thống kiến thức đang biên soạn</label>
                        <select class="form-control form-control-sm" id="admin-edit-ks-select">
                          <option value="__new__" ${editKsUnitIdx === "__new__" ? "selected" : ""}>＋ Thêm phiếu Hệ thống kiến thức mới</option>
                          ${ksUnits
                  .map(
                    (u, idx) => `<option value="${idx}" ${String(editKsUnitIdx) === String(idx) ? "selected" : ""}>${escapeHtml(u.lesson_number || `Phiếu ${idx + 1}`)}: ${escapeHtml(u.lesson_title || "Phiếu kiến thức")}</option>`
                  )
                  .join("")}
                        </select>
                      </div>
                    </div>
                  </div>

                  <div id="admin-ks-pro-mount"></div>
                </div>
              `;
            })()
          : contentSubMode === "add_topic"
            ? (() => {
              const dp = newTopicDraft.preview;
              const ds = dp?.stats;
              const ord = newTopicDraft.order_index || 5;
              return `
                  <div class="card">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
                      <div>
                        <h3 class="card-title" style="margin:0 0 4px;">Thêm Chủ đề mới từ file Word (.docx) hoặc PDF (.pdf)</h3>
                        <p style="margin:0;font-size:0.84rem;color:var(--text-muted);">
                          Hệ thống tự động trích xuất Lý thuyết, Hình ảnh, Hệ thống kiến thức và Câu hỏi ôn tập 3 phần, tự đánh số (${ord}.1, ${ord}.2...) và tạo thẻ màu tương phản giống hệt các Chủ đề cũ.
                        </p>
                      </div>
                      <a class="btn btn-secondary btn-sm" href="${withBase("/api/import-template")}" target="_blank">Tải file Word mẫu</a>
                    </div>

                    <!-- Bước 1: Thông tin cơ bản & Chọn file Word/PDF -->
                    <div class="form-row-2">
                      <div class="form-group">
                        <label>Số thứ tự Chủ đề</label>
                        <input type="number" min="1" max="50" class="form-control" id="new-topic-order" value="${ord}" />
                      </div>
                      <div class="form-group">
                        <label>Tên Chủ đề (tự nhận diện từ file hoặc nhập thủ công)</label>
                        <input class="form-control" id="new-topic-title" value="${escapeHtml(newTopicDraft.title)}" placeholder="VD: Chủ đề ${ord}. Di truyền học quần thể và Di truyền học người" />
                      </div>
                    </div>

                    <div class="form-group">
                      <label>Mô tả ngắn (tuỳ chọn)</label>
                      <input class="form-control" id="new-topic-subtitle" value="${escapeHtml(newTopicDraft.subtitle)}" placeholder="Tự động tổng hợp từ danh sách bài học nếu để trống" />
                    </div>

                    <div class="mock-upload-guide" style="margin-top:0;margin-bottom:14px;">
                      <div class="mock-upload-guide-title">📌 Chuẩn đầu vào thông minh khi tải lên Chủ đề mới (tự đồng bộ giao diện &amp; kiểm tra chính tả theo SGK Sinh học 12):</div>
                      <div class="mock-upload-guide-grid">
                        <div><strong>• TN 4 đáp án &amp; Đúng/Sai:</strong> Đáp án <strong>Đúng</strong> được <u><strong>gạch chân</strong></u> (không gạch chân là Sai).</div>
                        <div><strong>• Trả lời ngắn:</strong> Ghi đáp án ngay sau từ <code><strong>A.</strong></code> (VD: <code>A. 12,5</code>).</div>
                        <div><strong>• Gợi ý đáp án:</strong> Tự trích nội dung sau cụm từ <code><strong>Giải chi tiết</strong></code> (nếu có).</div>
                        <div><strong>• Đối chiếu chuẩn:</strong> Tự động rà soát chính tả theo <code>SGK_SINH HỌC</code> và hỗ trợ tải kèm PDF <code>Đáp án</code> để khớp đáp án tự động.</div>
                      </div>
                    </div>

                    <div style="padding:16px;border:1.5px dashed var(--primary-border);border-radius:12px;background:var(--surface-tint);margin-bottom:16px;">
                      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                        <label class="btn btn-primary" style="cursor:pointer;">
                          ${newTopicDraft.loading ? "Đang đọc & thiết kế Chủ đề..." : "Chọn file Word (.docx) hoặc PDF (.pdf)"}
                          <input type="file" id="new-topic-file-input" accept=".docx,.pdf,.txt,.md" style="display:none;" ${newTopicDraft.loading ? "disabled" : ""} />
                        </label>
                        <span id="new-topic-upload-text" style="font-size:0.85rem;color:var(--text-secondary);">
                          ${newTopicDraft.loading
                  ? "Đang chuẩn bị tải file lên..."
                  : newTopicDraft.file
                    ? `Đã đọc xong: <strong>${escapeHtml(newTopicDraft.file.name)}</strong>`
                    : "Hỗ trợ tệp Word (.docx) và PDF (.pdf) chuẩn cấu trúc giảng dạy"
                }
                        </span>
                      </div>
                      ${newTopicDraft.loading
                  ? `<div style="margin-top:10px;height:6px;border-radius:999px;background:rgba(15,118,110,0.14);overflow:hidden;">
                               <div id="new-topic-upload-bar" style="height:100%;width:8%;background:var(--primary);transition:width 0.15s ease;"></div>
                             </div>`
                  : ""
                }
                    </div>

                    ${dp && ds
                  ? `
                          <div style="padding:16px;border-radius:12px;border:1px solid var(--primary-border);background:#fff;margin-bottom:16px;">
                            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
                              <div>
                                <span class="pill pill-green">Đã trích xuất sẵn sàng xem trước</span>
                                <h4 style="margin:6px 0 2px;font-size:1rem;">${escapeHtml(newTopicDraft.title || dp.extracted?.title || dp.detected_title)}</h4>
                                <div style="font-size:0.83rem;color:var(--text-secondary);">
                                  <strong>${ds.lessons_count}</strong> bài học (${(dp.extracted?.lessons || []).map((l) => l.number).join(", ")}) ·
                                  <strong>${ds.images_count}</strong> hình ảnh ·
                                  <strong>${ds.tables_count}</strong> bảng ·
                                  <strong>${ds.htkt_units_count}</strong> phiếu HTKT
                                </div>
                                <div style="font-size:0.83rem;color:var(--text-secondary);margin-top:2px;">
                                  Ngân hàng ôn tập: <strong>${ds.mcq_count}</strong> câu 4 đáp án (${ds.mcq_keyed || 0} có ĐA) ·
                                  <strong>${ds.true_false_count}</strong> câu Đúng/Sai (${ds.true_false_keyed || 0} có ĐA) ·
                                  <strong>${ds.short_answer_count}</strong> câu Trả lời ngắn (${ds.short_answer_keyed || 0} có ĐA)
                                </div>
                                ${dp.spelling_report
                    ? `
                                      <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:0.8rem;">
                                        <span class="pill ${dp.spelling_report.auto_fixed_count > 0 ? "pill-amber" : "pill-green"}">
                                          ✓ Kiểm tra chính tả: đã tự chuẩn hoá ${dp.spelling_report.auto_fixed_count || 0} mục (thuật ngữ/dấu/kiểu gene)
                                        </span>
                                        ${dp.spelling_report.sgk_reference?.available
                      ? `<span class="pill pill-primary">📘 Đối chiếu SGK: ${escapeHtml(dp.spelling_report.sgk_reference.source_name)}</span>`
                      : `<span class="pill pill-muted">📘 Chuẩn SGK Sinh học 12 GDPT 2018</span>`
                    }
                                        ${(dp.spelling_report.suspect_words || []).length
                      ? `<span class="pill pill-red">⚠️ Từ cần kiểm tra lại: ${escapeHtml(dp.spelling_report.suspect_words.slice(0, 6).join(", "))}</span>`
                      : ""
                    }
                                      </div>
                                    `
                    : ""
                  }
                                ${answerPdfReport
                    ? `<div style="margin-top:6px;font-size:0.8rem;color:var(--green);font-weight:600;">
                                         ✓ Đã đối chiếu PDF Đáp án (${escapeHtml(answerPdfReport.source_name || "")}): khớp thêm ${answerPdfReport.total_matched || 0} câu (TN: ${answerPdfReport.matched_mcq || 0}, Đ/S: ${answerPdfReport.matched_tf || 0}, TLN: ${answerPdfReport.matched_sa || 0}).
                                       </div>`
                    : ""
                  }
                              </div>
                            </div>

                            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                              <button type="button" class="btn btn-soft" id="btn-preview-new-topic">
                                Xem trước nội dung &amp; giao diện
                              </button>
                              <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
                                ${answerPdfApplying ? "Đang đối chiếu PDF Đáp án..." : "📎 Đối chiếu thêm PDF Đáp án"}
                                <input type="file" id="new-topic-answer-pdf-input" accept=".pdf" style="display:none;" ${answerPdfApplying ? "disabled" : ""} />
                              </label>
                              <button type="button" class="btn btn-primary" id="btn-publish-new-topic" ${newTopicDraft.publishing ? "disabled" : ""}>
                                ${newTopicDraft.publishing ? "Đang cập nhật vào hệ thống..." : "Cập nhật & Đẩy lên dữ liệu"}
                              </button>
                              <button type="button" class="btn btn-ghost btn-sm" id="btn-reset-new-topic">Chọn lại file khác</button>
                            </div>
                          </div>
                        `
                  : `
                          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                            <button type="button" class="btn btn-secondary btn-sm" id="btn-create-empty-topic">
                              Hoặc tạo Chủ đề trống (nhập bài thủ công sau)
                            </button>
                          </div>
                        `
                }
                  </div>

                  <div class="card">
                    <div class="rt-card-head">
                      <div>
                        <h3 class="card-title" style="margin:0 0 2px;">Danh sách Chủ đề hiện có (${topicsList.length})</h3>
                        <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                          Bấm trực tiếp ô ảnh banner để tải/đổi ảnh nền (mỗi Chủ đề tối đa 1 ảnh) hoặc bấm <strong>⋯</strong> để mở xem, sửa tên, xoá ảnh/xoá chủ đề.
                        </p>
                      </div>
                    </div>
                    <input type="file" id="topic-banner-file-input" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;" />
                    <div class="rt-table-wrap">
                      <table class="rt-table">
                        <thead>
                          <tr>
                            <th>Thứ tự</th>
                            <th>Ảnh banner (1 ảnh)</th>
                            <th>Tên Chủ đề</th>
                            <th>Trạng thái</th>
                            <th class="rt-th-actions"></th>
                          </tr>
                        </thead>
                        <tbody>
                          ${(() => {
                            const topicsPage = pgStore.paginate("content_topics", topicsList, 10);
                            return topicsPage.items.length
                              ? topicsPage.items
                                .map((tp) => {
                                  const isCur = tp.id === activeTopic?.id;
                                  const isEditing = editingTopicId === tp.id;
                                  const isSavingMeta = savingTopicMetaId === tp.id;
                                  const isUploadingBanner = uploadingBannerTopicId === tp.id;
                                  return `
                                      <tr>
                                        <td class="rt-nowrap"><span class="rt-num-badge is-teal">Chủ đề ${escapeHtml(String(tp.order_index || ""))}</span></td>
                                        <td class="rt-nowrap">
                                          ${
                                            isUploadingBanner
                                              ? `<span class="rt-num-badge is-amber">Đang tải ảnh...</span>`
                                              : `<button type="button" class="rt-banner-thumb" data-pick-topic-banner="${escapeHtml(tp.id)}" title="${tp.banner_image ? "Ảnh tuỳ chỉnh — Bấm để đổi ảnh" : "Ảnh nhận diện chuẩn Sinh học 12 — Bấm để đổi ảnh riêng"}">
                                                   <img src="${escapeHtml(resolveTopicImageUrl(tp))}" alt="Ảnh ${escapeHtml(tp.title)}" loading="lazy" />
                                                 </button>`
                                          }
                                        </td>
                                        <td>
                                          ${isEditing
                          ? `
                                                <div style="display:flex;flex-direction:column;gap:6px;min-width:220px;">
                                                  <input type="text" class="form-control form-control-sm" id="edit-topic-title-input" value="${escapeHtml(editingTopicTitle)}" placeholder="Nhập tên Chủ đề mới..." />
                                                  <input type="text" class="form-control form-control-sm" id="edit-topic-subtitle-input" value="${escapeHtml(editingTopicSubtitle)}" placeholder="Mô tả ngắn (không bắt buộc)" />
                                                </div>
                                              `
                          : `
                                                <div class="rt-stack">
                                                  <button type="button" class="rt-primary-link" data-open-topic="${escapeHtml(tp.id)}" title="${escapeHtml(tp.title)}" style="max-width:360px;">${escapeHtml(tp.title)}</button>
                                                  ${tp.subtitle ? `<span class="rt-sub" title="${escapeHtml(tp.subtitle)}" style="max-width:360px;">${escapeHtml(tp.subtitle)}</span>` : ""}
                                                </div>
                                              `
                        }
                                        </td>
                                        <td class="rt-nowrap">
                                          ${isCur ? `<span class="rt-status is-online"><span class="rt-status-dot"></span>Đang mở</span>` : `<span class="rt-status is-offline"><span class="rt-status-dot"></span>Đã xuất bản</span>`}
                                        </td>
                                        <td class="rt-td-actions">
                                          ${isEditing
                          ? `
                                                <div style="display:inline-flex;gap:6px;white-space:nowrap;">
                                                  <button type="button" class="btn btn-primary btn-sm" data-save-topic-meta="${escapeHtml(tp.id)}" ${isSavingMeta ? "disabled" : ""}>
                                                    ${isSavingMeta ? "Đang lưu..." : "Lưu"}
                                                  </button>
                                                  <button type="button" class="btn btn-ghost btn-sm" data-cancel-topic-meta="1" ${isSavingMeta ? "disabled" : ""}>Huỷ</button>
                                                </div>
                                              `
                          : kebabButtonHtml(`data-topic-menu="${escapeHtml(tp.id)}"`)
                        }
                                        </td>
                                      </tr>
                                    `;
                                })
                                .join("")
                              : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">Chưa có Chủ đề nào.</td></tr>`;
                          })()}
                        </tbody>
                      </table>
                    </div>
                    ${renderAntdPagination(pgStore.paginate("content_topics", topicsList, 10), { unitLabel: "chủ đề", sizeOptions: [5, 10, 20, 50] })}
                  </div>
                `;
            })()
            : contentSubMode === "interactive_ppt"
              ? `
              <div id="teacher-interactive-ppt-mount"></div>
            `
            : contentSubMode === "youtube"
              ? `
              <div class="card">
                <h3 class="card-title">Thư viện Video YouTube — ${escapeHtml(t.title)}</h3>
                <div id="teacher-yt-mount"></div>
              </div>
            `
              : `
              <div class="card">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
                  <div>
                    <h3 class="card-title" style="margin:0 0 4px;">Cập nhật nội dung từ file Word (.docx) / PDF / TXT</h3>
                    <p style="margin:0;font-size:0.84rem;color:var(--text-muted);">
                      Chọn file tài liệu để cập nhật Lý thuyết, Phiếu hệ thống kiến thức hoặc Câu hỏi ôn tập cho chủ đề đang chọn.
                    </p>
                  </div>
                  <a class="btn btn-secondary btn-sm" href="${withBase("/api/import-template")}" target="_blank">Tải file Word mẫu</a>
                </div>

                <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
                  <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                    Chọn file tài liệu
                    <input type="file" id="doc-import-input" accept=".docx,.pdf,.txt,.md" style="display:none;" />
                  </label>
                  <span id="doc-import-upload-text" style="font-size:0.84rem;color:var(--text-secondary);">
                    ${importState.loading
                ? "Đang đọc tài liệu..."
                : importState.file
                  ? `Đã chọn: <strong>${escapeHtml(importState.file.name)}</strong>`
                  : "Hỗ trợ .docx, .pdf, .txt"
              }
                  </span>
                </div>
                ${importState.loading
                ? `<div style="margin-bottom:12px;height:6px;border-radius:999px;background:rgba(15,118,110,0.14);overflow:hidden;">
                         <div id="doc-import-upload-bar" style="height:100%;width:8%;background:var(--primary);transition:width 0.15s ease;"></div>
                       </div>`
                : ""
              }

                <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:0.84rem;color:var(--text-secondary);">
                  <label><input type="checkbox" data-imp-sec="theory" ${importState.sections.theory ? "checked" : ""}/> Lý thuyết &amp; Hình ảnh</label>
                  <label><input type="checkbox" data-imp-sec="knowledge" ${importState.sections.knowledge ? "checked" : ""}/> Hệ thống kiến thức</label>
                  <label><input type="checkbox" data-imp-sec="review" ${importState.sections.review ? "checked" : ""}/> Hệ thống ôn tập</label>
                  <label><input type="checkbox" id="imp-replace-review" ${importState.replaceReview ? "checked" : ""}/> Thay thế câu hỏi cũ</label>
                </div>

                ${prev && st
                ? `
                      <div style="margin-top:14px;padding:14px;border:1px solid var(--primary-border);background:var(--surface-tint);border-radius:10px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                        <div style="font-size:0.85rem;">
                          <strong>${escapeHtml(prev.detected_title)}</strong><br/>
                          <span style="color:var(--text-secondary);">${st.lessons_count} bài · ${st.images_count} ảnh · ${st.mcq_count} MCQ · ${st.true_false_count} Đúng/Sai · ${st.short_answer_count} Trả lời ngắn</span>
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-soft btn-sm" id="btn-preview-doc-import">Xem trước giao diện</button>
                          <button type="button" class="btn btn-primary btn-sm" id="btn-apply-doc-import" ${importState.loading ? "disabled" : ""}>Cập nhật &amp; Đẩy lên dữ liệu</button>
                        </div>
                      </div>
                    `
                : ""
              }
              </div>
            `
      }
      </div>
    `;
  }

  // ================== 4. BÁO CÁO HỌC TẬP & KẾT QUẢ TỪNG ĐỢT ÔN TẬP ==================
  function accPillClass(pct) {
    if (pct === null || pct === undefined) return "pill-muted";
    if (pct >= 80) return "pill-green";
    if (pct >= 50) return "pill-amber";
    return "pill-red";
  }

  async function openStudentReportModal(studentId) {
    pgStore.resetPages(["modal_student_exercises", "modal_student_reviews", "modal_student_mock"]);
    reportModal = { kind: "student", loading: true, error: "", data: null, tab: "theory", studentId };
    render();
    try {
      const data = await api.staffStudentLearningReport(studentId);
      reportModal = { kind: "student", loading: false, error: "", data, tab: "theory", studentId };
    } catch (err) {
      reportModal = { kind: "student", loading: false, error: err.message || "Không tải được báo cáo.", data: null, tab: "theory", studentId };
    }
    render();
  }

  async function openAttemptDetailModal(attemptId, prevStudentId = null) {
    pgStore.resetPage("modal_attempt_items");
    reportModal = { kind: "attempt", loading: true, error: "", data: null, prevStudentId };
    render();
    try {
      const data = await api.staffQuizAttemptDetail(attemptId);
      reportModal = { kind: "attempt", loading: false, error: "", data, prevStudentId };
    } catch (err) {
      reportModal = { kind: "attempt", loading: false, error: err.message || "Không tải được chi tiết đợt làm bài.", data: null, prevStudentId };
    }
    render();
  }

  function renderScoresView(classes) {
    const q = reportStudentFilter.trim().toLowerCase();
    const curSum = overview.curriculum_summary || {
      total_topics: 0,
      total_lessons: 0,
      total_sections: 0,
      total_exercise_units: 0,
      topics: [],
    };
    const filteredStudents = (overview.students || []).filter((s) => {
      if (classFilter && s.class_name !== classFilter) return false;
      if (reportIncompleteOnly && (s.theory_pct || 0) >= 100 && (s.review_rounds_count || 0) > 0) return false;
      if (q && !`${s.full_name} ${s.username} ${s.class_name || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const lessonOptionsSet = new Set();
    (overview.attempts || []).forEach((a) => {
      if (reportTopicFilter && a.topic_id !== reportTopicFilter) return;
      if (a.lesson_filter_label && a.lesson_filter_label !== "Toàn chủ đề") {
        lessonOptionsSet.add(a.lesson_filter_label);
      }
    });
    (overview.high_error_lessons || []).forEach((h) => {
      if (reportTopicFilter && h.topic_id !== reportTopicFilter) return;
      if (h.lesson) lessonOptionsSet.add(h.lesson);
    });
    const lessonOptions = Array.from(lessonOptionsSet).sort((a, b) => a.localeCompare(b, "vi"));
    if (reportLessonFilter && !lessonOptions.includes(reportLessonFilter)) {
      reportLessonFilter = "";
    }

    const filteredAttempts = (overview.attempts || []).filter((a) => {
      if (classFilter && a.class_name !== classFilter) return false;
      if (reportTopicFilter && a.topic_id !== reportTopicFilter) return false;
      if (reportLessonFilter && (a.lesson_filter_label || "") !== reportLessonFilter) return false;
      if (q && !`${a.full_name} ${a.username} ${a.topic_title || ""} ${a.lesson_filter_label || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const filteredHighError = (overview.high_error_lessons || []).filter((h) => {
      if (reportTopicFilter && h.topic_id !== reportTopicFilter) return false;
      if (reportLessonFilter && (h.lesson || "") !== reportLessonFilter) return false;
      return true;
    });

    const avgTheory = filteredStudents.length
      ? Math.round((filteredStudents.reduce((acc, s) => acc + (s.theory_pct || 0), 0) / filteredStudents.length) * 10) / 10
      : 0;
    const avgExComp = filteredStudents.length
      ? Math.round((filteredStudents.reduce((acc, s) => acc + (s.exercise_completion_pct || 0), 0) / filteredStudents.length) * 10) / 10
      : 0;
    const exAccList = filteredStudents.map((s) => s.exercise_accuracy_pct).filter((v) => v !== null && v !== undefined);
    const avgExAcc = exAccList.length
      ? Math.round((exAccList.reduce((a, b) => a + b, 0) / exAccList.length) * 10) / 10
      : null;
    const revAccList = filteredAttempts.filter((a) => (a.total_questions || 0) > 0).map((a) => a.accuracy_pct || 0);
    const avgRevAcc = revAccList.length
      ? Math.round((revAccList.reduce((a, b) => a + b, 0) / revAccList.length) * 10) / 10
      : null;
    const activeLearners = filteredStudents.filter(
      (s) => (s.studied_sections || 0) > 0 || (s.exercises_done || 0) > 0 || (s.review_rounds_count || 0) > 0
    ).length;

    const typeLabel = {
      mcq: "3.1 Trắc nghiệm 4 đáp án",
      true_false: "3.2 Đúng / Sai",
      short_answer: "3.3 Trả lời ngắn",
      combined: "Đề tổng hợp 3 phần",
    };
    const shortTypeLabel = {
      mcq: "TN 4 ĐA",
      true_false: "Đúng / Sai",
      short_answer: "TL ngắn",
      combined: "Tổng hợp 3 phần",
    };

    const scoreStudentsPage = pgStore.paginate("scores_students", filteredStudents, 10);
    const scoreAttemptsPage = pgStore.paginate("scores_attempts", filteredAttempts, 10);
    const scoreHighErrPage = pgStore.paginate("scores_high_error", filteredHighError, 10);

    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <!-- Thanh lọc & Xuất báo cáo CSV -->
        <div class="card" style="padding:14px 16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <select id="att-class-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="">Tất cả các lớp</option>
                ${classes.map((c) => `<option value="${escapeHtml(c)}" ${classFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
              </select>
              <select id="rep-topic-filter" class="form-control form-control-sm" style="width:auto;max-width:240px;">
                <option value="">Tất cả Chủ đề (${curSum.total_topics || 0})</option>
                ${(curSum.topics || [])
        .map(
          (tp) =>
            `<option value="${escapeHtml(tp.id)}" ${reportTopicFilter === tp.id ? "selected" : ""}>${escapeHtml(tp.title)}</option>`
        )
        .join("")}
              </select>
              <select id="rep-lesson-filter" class="form-control form-control-sm" style="width:auto;max-width:220px;">
                <option value="">Tất cả Bài học</option>
                ${lessonOptions
        .map(
          (ls) =>
            `<option value="${escapeHtml(ls)}" ${reportLessonFilter === ls ? "selected" : ""}>${escapeHtml(ls)}</option>`
        )
        .join("")}
              </select>
              <input id="rep-student-search" class="form-control form-control-sm" style="width:200px;" placeholder="Tìm học sinh, @tài khoản..." value="${escapeHtml(reportStudentFilter)}" />
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:600;color:var(--text-secondary);cursor:pointer;user-select:none;">
                <input type="checkbox" id="rep-incomplete-only" ${reportIncompleteOnly ? "checked" : ""} />
                Chỉ HS chưa hoàn thành
              </label>
            </div>
            <a class="btn btn-primary btn-sm" href="${api.exportLearningReportUrl(classFilter)}" target="_blank">
              📥 Xuất báo cáo học tập (CSV)
            </a>
          </div>
        </div>

        <!-- 4 Thẻ KPI tổng hợp -->
        <div class="stats-grid" style="margin-bottom:0;">
          <div class="stat-card">
            <div class="stat-label">TB % Lý thuyết đã học</div>
            <div class="stat-value" style="color:var(--primary);">${avgTheory}%</div>
            <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, avgTheory)}%;"></div></div>
            <small style="color:var(--text-muted);">Chương trình: ${curSum.total_lessons} bài · ${curSum.total_sections} mục LT</small>
          </div>
          <div class="stat-card">
            <div class="stat-label">TB Bài tập LT &amp; HTKT</div>
            <div class="stat-value" style="color:#0369a1;">${avgExComp}%</div>
            <div class="progress-bar-track"><div class="progress-bar-fill fill-blue" style="width:${Math.min(100, avgExComp)}%;"></div></div>
            <small style="color:var(--text-muted);">Tỉ lệ đúng TB: <strong>${avgExAcc !== null ? `${avgExAcc}%` : "—"}</strong> (${curSum.total_exercise_units} bài tập)</small>
          </div>
          <div class="stat-card">
            <div class="stat-label">Tỉ lệ đúng Hệ thống ôn tập</div>
            <div class="stat-value" style="color:#15803d;">${avgRevAcc !== null ? `${avgRevAcc}%` : "—"}</div>
            <div class="progress-bar-track"><div class="progress-bar-fill fill-green" style="width:${Math.min(100, avgRevAcc || 0)}%;"></div></div>
            <small style="color:var(--text-muted);">${filteredAttempts.length} đợt làm bài đã nộp</small>
          </div>
          <div class="stat-card">
            <div class="stat-label">Học sinh đã tham gia học</div>
            <div class="stat-value">${activeLearners} / ${filteredStudents.length}</div>
            <small style="color:var(--text-muted);">Có ghi nhận học LT, bài tập hoặc ôn tập</small>
          </div>
        </div>

        <!-- Bảng 1: Tiến độ & Tỉ lệ % học được / làm được theo từng Học sinh -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">1. Thống kê tỉ lệ % học được &amp; làm được theo từng Học sinh (${filteredStudents.length})</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Nhấn vào tên học sinh hoặc nút <strong>⋯</strong> để mở hồ sơ học tập chi tiết từng mục.
              </p>
            </div>
          </div>

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Lớp</th>
                  <th>Phiên học</th>
                  <th>Lý thuyết</th>
                  <th>Bài tập LT &amp; HTKT</th>
                  <th>Hệ thống ôn tập</th>
                  <th class="rt-th-actions"></th>
                </tr>
              </thead>
              <tbody>
                ${scoreStudentsPage.items.length
        ? scoreStudentsPage.items
          .map((s, idx) => {
            const avColor = s.avatar_color || AVATAR_PALETTE[(scoreStudentsPage.startIndex + idx) % AVATAR_PALETTE.length];
            const exAccStr =
              s.exercise_accuracy_pct !== null && s.exercise_accuracy_pct !== undefined
                ? `Đúng ${s.exercise_accuracy_pct}%`
                : "Chưa làm";
            const revAccStr =
              s.review_accuracy_pct !== null && s.review_accuracy_pct !== undefined
                ? `${s.review_accuracy_pct}%`
                : "Chưa nộp";
            return `
                          <tr>
                            <td>
                              <div class="rt-user-cell">
                                <span class="rt-avatar" style="background:${escapeHtml(avColor)};">${escapeHtml(initialsOf(s.full_name || s.username))}</span>
                                <div class="rt-stack">
                                  <button type="button" class="rt-primary-link" data-open-student-report="${s.id}" title="${escapeHtml(s.full_name)}">${escapeHtml(s.full_name)}</button>
                                  <span class="rt-sub">@${escapeHtml(s.username)}</span>
                                </div>
                              </div>
                            </td>
                            <td class="rt-nowrap"><span class="rt-num-badge is-slate">${escapeHtml(s.class_name || "—")}</span></td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-primary">${s.session_count || 0} phiên</span>
                                <span class="rt-sub">${formatDuration(s.total_seconds || 0)}</span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-metric">
                                <div class="rt-metric-head">
                                  <span class="rt-metric-pct">${s.theory_pct || 0}%</span>
                                  <span class="rt-metric-meta">${s.studied_lessons || 0}/${s.total_lessons || curSum.total_lessons} bài</span>
                                </div>
                                <div class="rt-bar"><div class="rt-bar-fill" style="width:${Math.min(100, s.theory_pct || 0)}%;"></div></div>
                                <span class="rt-metric-meta">${s.studied_sections || 0}/${s.total_sections || curSum.total_sections} mục đã học</span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-metric">
                                <div class="rt-metric-head">
                                  <span class="rt-metric-pct">${s.exercise_completion_pct || 0}%</span>
                                  <span class="rt-num-badge ${accBadgeClass(s.exercise_accuracy_pct)}">${exAccStr}</span>
                                </div>
                                <div class="rt-bar"><div class="rt-bar-fill is-blue" style="width:${Math.min(100, s.exercise_completion_pct || 0)}%;"></div></div>
                                <span class="rt-metric-meta">${s.exercises_done || 0}/${s.exercises_total || curSum.total_exercise_units} bài đã làm</span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-metric">
                                <div class="rt-metric-head">
                                  <span class="rt-num-badge ${accBadgeClass(s.review_accuracy_pct)}">${revAccStr}</span>
                                  <span class="rt-metric-meta">${s.review_rounds_count || 0} đợt</span>
                                </div>
                                <span class="rt-metric-meta">${s.review_questions_total ? `Đúng ${s.review_correct_total}/${s.review_questions_total} câu/ý` : "Chưa có lượt"}</span>
                                ${s.highest_badge
              ? `<span class="rt-metric-meta" style="color:${escapeHtml(s.highest_badge.color || "#0f766e")};font-weight:700;">${escapeHtml(s.highest_badge.icon || "🏅")} ${escapeHtml(s.highest_badge.name)}${s.total_badges > 1 ? ` (×${s.total_badges})` : ""}</span>`
              : ""
            }
                              </div>
                            </td>
                            <td class="rt-td-actions">
                              ${kebabButtonHtml(`data-score-student-menu="${s.id}"`)}
                            </td>
                          </tr>
                        `;
          })
          .join("")
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">Không có học sinh phù hợp bộ lọc.</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(scoreStudentsPage, { unitLabel: "học sinh" })}
        </div>

        <!-- Bảng 2: Báo cáo chi tiết từng Đợt làm bài tại Hệ thống ôn tập -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">2. Báo cáo chi tiết từng Đợt làm bài tại Hệ thống ôn tập (${filteredAttempts.length} đợt)</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Ghi nhận từng đợt làm bài (Đợt #1, Đợt #2...) theo Chủ đề/Bài. Bấm nút <strong>⋯</strong> ở cuối dòng để xem đối chiếu từng câu.
              </p>
            </div>
          </div>
          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Đợt</th>
                  <th>Học sinh</th>
                  <th>Chủ đề / Phạm vi</th>
                  <th>Dạng</th>
                  <th>Kết quả</th>
                  <th>Tỉ lệ</th>
                  <th>Thời gian</th>
                  <th class="rt-th-actions"></th>
                </tr>
              </thead>
              <tbody>
                ${scoreAttemptsPage.items.length
        ? scoreAttemptsPage.items
          .map((a) => {
            const acc = a.accuracy_pct ?? (a.total_questions > 0 ? Math.round((a.correct_count * 1000) / a.total_questions) / 10 : 0);
            return `
                            <tr>
                              <td class="rt-nowrap"><span class="rt-num-badge is-teal">#${a.round_number || 1}</span></td>
                              <td>
                                <div class="rt-stack">
                                  <span class="rt-primary" title="${escapeHtml(a.full_name)}">${escapeHtml(a.full_name)}</span>
                                  <span class="rt-sub">${escapeHtml(a.class_name || "—")} · @${escapeHtml(a.username)}</span>
                                </div>
                              </td>
                              <td>
                                <div class="rt-stack">
                                  <span class="rt-truncate" style="font-weight:600;color:#0f172a;" title="${escapeHtml(a.topic_title || a.topic_id)}">${escapeHtml(a.topic_title || a.topic_id)}</span>
                                  <span class="rt-sub" style="color:var(--primary);" title="${escapeHtml(a.lesson_filter_label || "Toàn chủ đề")}">${escapeHtml(a.lesson_filter_label || "Toàn chủ đề")}</span>
                                </div>
                              </td>
                              <td class="rt-nowrap">
                                <div class="rt-stack">
                                  <span class="rt-num-badge is-slate" title="${escapeHtml(typeLabel[a.quiz_type] || a.quiz_type)}">${escapeHtml(shortTypeLabel[a.quiz_type] || a.quiz_type)}</span>
                                  ${a.proctoring && a.proctoring.exam_mode === "graded"
                                    ? (() => {
                                      const ist = a.proctoring.integrity_status || "valid";
                                      const pCls = ist === "valid" ? "is-teal" : ist === "warning" ? "is-amber" : "is-red";
                                      const pTxt =
                                        ist === "valid"
                                          ? "🟢 Lấy điểm · Hợp lệ"
                                          : ist === "warning"
                                          ? `🟡 ${a.proctoring.violation_count || 0} vi phạm`
                                          : `🔴 ${a.proctoring.violation_count || 0} vi phạm · ${a.proctoring.total_away_seconds || 0}s`;
                                      return `<button type="button" class="rt-num-badge ${pCls}" data-open-proctor-tl="${escapeHtml(a.proctoring.session_uid || "")}" style="cursor:pointer;border:none;margin-top:3px;" title="Xem nhật ký giám sát chống gian lận">${pTxt}</button>`;
                                    })()
                                    : ""}
                                </div>
                              </td>
                              <td class="rt-nowrap">
                                <div class="rt-stack">
                                  <span class="rt-primary">${a.score} / ${a.max_score} đ</span>
                                  <span class="rt-sub">Đúng ${a.correct_count}/${a.total_questions}</span>
                                </div>
                              </td>
                              <td class="rt-nowrap"><span class="rt-num-badge ${accBadgeClass(acc)}">${acc}%</span></td>
                              <td class="rt-nowrap" title="${escapeHtml(formatDateTimeVN(a.submitted_at))}">
                                <div class="rt-stack">
                                  <span class="rt-primary">${formatDuration(a.duration_seconds)}</span>
                                  <span class="rt-sub">${compactDateVN(a.submitted_at)}</span>
                                </div>
                              </td>
                              <td class="rt-td-actions">
                                ${kebabButtonHtml(`data-attempt-menu="${a.id}" data-user-id="${a.user_id || ""}"`)}
                              </td>
                            </tr>
                          `;
          })
          .join("")
        : `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có đợt làm bài ôn tập nào phù hợp.</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(scoreAttemptsPage, { unitLabel: "đợt làm bài" })}
        </div>

        <!-- Bảng 3: Thống kê bài học có tỷ lệ trả lời sai cao -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">📉 3. Thống kê bài học có tỷ lệ trả lời sai cao (${filteredHighError.length})</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Xếp hạng các bài học/phiếu kiến thức học sinh hay trả lời sai nhất để giáo viên tập trung củng cố trên lớp.
              </p>
            </div>
          </div>
          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Chủ đề</th>
                  <th>Bài học / Phiếu kiến thức</th>
                  <th>Nguồn</th>
                  <th>Tổng lượt trả lời</th>
                  <th>Số câu sai</th>
                  <th>Tỷ lệ sai</th>
                  <th>Tỷ lệ đúng</th>
                </tr>
              </thead>
              <tbody>
                ${scoreHighErrPage.items.length
        ? scoreHighErrPage.items
          .map((item) => {
            const wCls = item.wrong_pct >= 50 ? "is-red" : item.wrong_pct >= 30 ? "is-amber" : "is-teal";
            return `
                        <tr>
                          <td><span class="rt-truncate" title="${escapeHtml(item.topic_title)}">${escapeHtml(item.topic_title)}</span></td>
                          <td><strong style="color:#0f172a;">${escapeHtml(item.lesson)}</strong></td>
                          <td class="rt-nowrap"><span class="rt-num-badge is-slate">${escapeHtml(item.source || "Ôn tập")}</span></td>
                          <td class="rt-nowrap">${item.total_answers}</td>
                          <td class="rt-nowrap" style="color:var(--red);font-weight:700;">${item.wrong_answers}</td>
                          <td class="rt-nowrap">
                            <div style="display:flex;align-items:center;gap:8px;">
                              <span class="rt-num-badge ${wCls}">${item.wrong_pct}%</span>
                              <div class="rt-bar" style="width:70px;"><div class="rt-bar-fill" style="width:${Math.min(100, item.wrong_pct)}%;background:${item.wrong_pct >= 50 ? "#dc2626" : item.wrong_pct >= 30 ? "#d97706" : "#0f766e"};"></div></div>
                            </div>
                          </td>
                          <td class="rt-nowrap"><span class="rt-num-badge ${accBadgeClass(item.accuracy_pct)}">${item.accuracy_pct}%</span></td>
                        </tr>
                      `;
          })
          .join("")
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">Chưa có dữ liệu trả lời sai để thống kê.</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(scoreHighErrPage, { unitLabel: "bài học" })}
        </div>
      </div>
    `;
  }

  function renderAnalyticsModal() {
    if (!reportModal) return "";

    if (reportModal.kind === "student") {
      const rep = reportModal.data;
      const st = rep?.student;
      const sm = rep?.summary;
      const activeTab = reportModal.tab || "theory";
      const typeLabel = {
        mcq: "3.1 Trắc nghiệm 4 đáp án",
        true_false: "3.2 Đúng / Sai",
        short_answer: "3.3 Trả lời ngắn",
        combined: "Đề tổng hợp 3 phần",
      };

      return `
        <div class="analytics-modal-backdrop" id="analytics-modal-backdrop">
          <div class="analytics-modal-box" role="dialog" aria-modal="true">
            <div class="analytics-modal-head">
              <div>
                <h3 style="margin:0 0 3px;font-size:1.1rem;">
                  📊 Hồ sơ học tập chi tiết${st ? ` — ${escapeHtml(st.full_name)}` : ""}
                </h3>
                ${st
          ? `<div style="font-size:0.82rem;color:var(--text-muted);">@${escapeHtml(st.username)} · Lớp ${escapeHtml(st.class_name || "—")} · ${escapeHtml(st.school_name || "Chưa cập nhật trường")}</div>`
          : ""
        }
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-close-analytics-modal">✕ Đóng</button>
            </div>

            <div class="analytics-modal-body">
              ${reportModal.loading
          ? `<div style="text-align:center;padding:40px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tổng hợp dữ liệu học tập chi tiết...</div>`
          : reportModal.error
            ? `<div class="card" style="border-color:#fecaca;color:var(--red);">${escapeHtml(reportModal.error)}</div>`
            : `
                    <div class="stats-grid" style="margin-bottom:16px;">
                      <div class="stat-card">
                        <div class="stat-label">Lý thuyết đã học</div>
                        <div class="stat-value" style="color:var(--primary);">${sm.theory_pct}%</div>
                        <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, sm.theory_pct)}%;"></div></div>
                        <small style="color:var(--text-muted);">${sm.studied_lessons}/${sm.total_lessons} bài · ${sm.studied_sections}/${sm.total_sections} mục</small>
                      </div>
                      <div class="stat-card">
                        <div class="stat-label">Bài tập LT &amp; HTKT</div>
                        <div class="stat-value" style="color:#0369a1;">${sm.exercise_completion_pct}%</div>
                        <div class="progress-bar-track"><div class="progress-bar-fill fill-blue" style="width:${Math.min(100, sm.exercise_completion_pct)}%;"></div></div>
                        <small style="color:var(--text-muted);">${sm.exercises_done}/${sm.exercises_total} bài · Đúng: <strong>${sm.exercise_accuracy_pct !== null ? `${sm.exercise_accuracy_pct}%` : "—"}</strong></small>
                      </div>
                      <div class="stat-card">
                        <div class="stat-label">Hệ thống ôn tập</div>
                        <div class="stat-value" style="color:#15803d;">${sm.review_accuracy_pct !== null ? `${sm.review_accuracy_pct}%` : "—"}</div>
                        <div class="progress-bar-track"><div class="progress-bar-fill fill-green" style="width:${Math.min(100, sm.review_accuracy_pct || 0)}%;"></div></div>
                        <small style="color:var(--text-muted);">${sm.review_rounds_count} đợt · Đúng ${sm.review_correct_total}/${sm.review_questions_total}</small>
                      </div>
                      <div class="stat-card">
                        <div class="stat-label">Phiên học &amp; Thi thử</div>
                        <div class="stat-value">${sm.session_count} phiên</div>
                        <small style="color:var(--text-muted);">${formatDuration(sm.total_study_seconds)} · ${sm.mock_attempts_count} lượt thi thử</small>
                      </div>
                    </div>

                    <div class="segmented" style="margin-bottom:14px;flex-wrap:wrap;">
                      <button type="button" class="seg-btn ${activeTab === "theory" ? "active" : ""}" data-modal-tab="theory">
                        Mục Lý thuyết đã học (${sm.studied_sections}/${sm.total_sections})
                      </button>
                      <button type="button" class="seg-btn ${activeTab === "exercises" ? "active" : ""}" data-modal-tab="exercises">
                        Bài tập LT &amp; HTKT (${sm.exercises_done})
                      </button>
                      <button type="button" class="seg-btn ${activeTab === "reviews" ? "active" : ""}" data-modal-tab="reviews">
                        Các đợt Hệ thống ôn tập (${sm.review_rounds_count})
                      </button>
                      <button type="button" class="seg-btn ${activeTab === "mock" ? "active" : ""}" data-modal-tab="mock">
                        Thi thử THPT (${sm.mock_attempts_count})
                      </button>
                    </div>

                    ${activeTab === "theory"
              ? `
                          <div style="display:flex;flex-direction:column;gap:12px;">
                            ${(rep.topics || [])
                .map(
                  (tp) => `
                                <div class="analytics-topic-box">
                                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
                                    <div style="font-weight:700;font-size:0.92rem;">${escapeHtml(tp.title)}</div>
                                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:0.78rem;">
                                      <span class="pill ${tp.theory_pct >= 80 ? "pill-green" : tp.theory_pct > 0 ? "pill-primary" : "pill-muted"}">
                                        Lý thuyết: ${tp.theory_pct}% (${tp.studied_sections}/${tp.total_sections} mục)
                                      </span>
                                      <span class="pill ${accPillClass(tp.exercise_accuracy_pct)}">
                                        Bài tập: ${tp.exercise_done}/${tp.exercise_total}${tp.exercise_accuracy_pct !== null ? ` (${tp.exercise_accuracy_pct}%)` : ""}
                                      </span>
                                      <span class="pill ${accPillClass(tp.review_accuracy_pct)}">
                                        Ôn tập: ${tp.review_rounds_count} đợt${tp.review_accuracy_pct !== null ? ` (${tp.review_accuracy_pct}%)` : ""}
                                      </span>
                                    </div>
                                  </div>
                                  <div class="progress-bar-track" style="margin-bottom:10px;"><div class="progress-bar-fill" style="width:${Math.min(100, tp.theory_pct)}%;"></div></div>
                                  <div style="display:flex;flex-direction:column;gap:8px;">
                                    ${(tp.lessons || [])
                      .map(
                        (ls) => `
                                        <div class="analytics-lesson-row">
                                          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                                            <div style="font-size:0.84rem;">
                                              <strong>${escapeHtml(ls.number)}:</strong> ${escapeHtml(ls.title)}
                                            </div>
                                            <span class="pill ${ls.progress_pct === 100 ? "pill-green" : ls.progress_pct > 0 ? "pill-amber" : "pill-muted"}" style="font-size:0.72rem;">
                                              ${ls.studied_sections}/${ls.total_sections} mục (${ls.progress_pct}%)
                                            </span>
                                          </div>
                                          <div class="analytics-sec-chips">
                                            ${(ls.sections || [])
                            .map(
                              (sc) => `
                                                <span class="sec-status-chip ${sc.studied ? "is-studied" : ""}" title="${sc.last_viewed_at ? `Học lúc: ${formatDateTimeVN(sc.last_viewed_at)}` : "Chưa học mục này"}">
                                                  <span>${sc.studied ? "✓" : "○"}</span>
                                                  <span>${escapeHtml(sc.heading)}</span>
                                                </span>
                                              `
                            )
                            .join("")}
                                          </div>
                                        </div>
                                      `
                      )
                      .join("")}
                                  </div>
                                </div>
                              `
                )
                .join("")}
                          </div>
                        `
              : activeTab === "exercises"
                ? (() => {
                  const exPage = pgStore.paginate("modal_student_exercises", rep.exercises || [], 10);
                  return `
                          <div class="data-table-wrap">
                            <table class="data-table">
                              <thead>
                                <tr>
                                  <th>Nguồn</th>
                                  <th>Bài học / Phiếu</th>
                                  <th>Nội dung bài tập</th>
                                  <th>Đúng / Tổng</th>
                                  <th>Tỉ lệ đúng</th>
                                  <th>Cao nhất</th>
                                  <th>Số lần</th>
                                  <th>Cập nhật</th>
                                </tr>
                              </thead>
                              <tbody>
                                ${exPage.items.length
                    ? exPage.items
                      .map(
                        (ex) => `
                                            <tr>
                                              <td><span class="pill ${ex.source_tab === "theory" ? "pill-primary" : "pill-amber"}">${ex.source_tab === "theory" ? "Lý thuyết" : "HTKT"}</span></td>
                                              <td style="font-size:0.82rem;"><strong>${escapeHtml(ex.lesson_label || ex.topic_id)}</strong></td>
                                              <td style="font-size:0.82rem;">${escapeHtml(ex.unit_title)}</td>
                                              <td><strong>${ex.correct_count} / ${ex.total_items}</strong></td>
                                              <td><span class="pill ${accPillClass(ex.accuracy_pct)}">${ex.accuracy_pct}%</span></td>
                                              <td>${ex.best_accuracy_pct}%</td>
                                              <td>${ex.attempt_count}</td>
                                              <td style="font-size:0.78rem;">${formatDateTimeVN(ex.updated_at)}</td>
                                            </tr>
                                          `
                      )
                      .join("")
                    : `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:20px;">Học sinh chưa kiểm tra bài tập vận dụng nào trong mục Lý thuyết / Hệ thống kiến thức.</td></tr>`
                  }
                              </tbody>
                            </table>
                          </div>
                          ${renderAntdPagination(exPage, { unitLabel: "bài tập", compact: true })}
                        `;
                })()
                : activeTab === "reviews"
                  ? (() => {
                    const revPage = pgStore.paginate("modal_student_reviews", rep.review_rounds || [], 10);
                    return `
                          <div class="data-table-wrap">
                            <table class="data-table">
                              <thead>
                                <tr>
                                  <th>Đợt</th>
                                  <th>Chủ đề &amp; Phạm vi</th>
                                  <th>Dạng ôn tập</th>
                                  <th>Đúng / Tổng</th>
                                  <th>Tỉ lệ đúng</th>
                                  <th>Điểm</th>
                                  <th>Theo từng bài</th>
                                  <th>Nộp lúc</th>
                                  <th></th>
                                </tr>
                              </thead>
                              <tbody>
                                ${revPage.items.length
                      ? revPage.items
                        .map(
                          (rd) => `
                                            <tr>
                                              <td><span class="pill pill-primary">Đợt #${rd.round_number}</span></td>
                                              <td>
                                                <div style="font-weight:600;font-size:0.82rem;">${escapeHtml(rd.topic_title)}</div>
                                                <small style="color:var(--primary);">${escapeHtml(rd.lesson_filter_label)}</small>
                                              </td>
                                              <td style="font-size:0.8rem;">${typeLabel[rd.quiz_type] || escapeHtml(rd.quiz_type)}</td>
                                              <td><strong>${rd.correct_count} / ${rd.total_questions}</strong></td>
                                              <td><span class="pill ${accPillClass(rd.accuracy_pct)}">${rd.accuracy_pct}%</span></td>
                                              <td><strong>${rd.score} / ${rd.max_score}</strong></td>
                                              <td style="font-size:0.76rem;">
                                                ${(rd.by_lesson || []).length
                              ? rd.by_lesson
                                .map(
                                  (bl) =>
                                    `<span class="pill pill-muted" style="margin:2px;font-size:0.72rem;">${escapeHtml(bl.lesson)}: ${bl.correct}/${bl.total} (${bl.accuracy_pct}%)</span>`
                                )
                                .join("")
                              : "—"
                            }
                                              </td>
                                              <td style="font-size:0.78rem;">${formatDateTimeVN(rd.submitted_at)}</td>
                                              <td>
                                                <button type="button" class="btn btn-secondary btn-sm" data-open-attempt-detail="${rd.id}" data-from-student="${st.id}">🔍 Xem câu</button>
                                              </td>
                                            </tr>
                                          `
                        )
                        .join("")
                      : `<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:20px;">Học sinh chưa có đợt làm bài nào tại Hệ thống ôn tập.</td></tr>`
                    }
                              </tbody>
                            </table>
                          </div>
                          ${renderAntdPagination(revPage, { unitLabel: "đợt ôn tập", compact: true })}
                        `;
                  })()
                  : (() => {
                    const mockPage = pgStore.paginate("modal_student_mock", rep.mock_attempts || [], 10);
                    return `
                          <div class="data-table-wrap">
                            <table class="data-table">
                              <thead>
                                <tr><th>Đề thi</th><th>Điểm tổng</th><th>Phần I / II / III</th><th>Đúng / Tổng</th><th>Thời gian</th><th>Nộp lúc</th></tr>
                              </thead>
                              <tbody>
                                ${mockPage.items.length
                      ? mockPage.items
                        .map(
                          (ma) => `
                                            <tr>
                                              <td><strong>Đề ${ma.order_number}: ${escapeHtml(ma.exam_title)}</strong></td>
                                              <td><span class="pill pill-primary">${ma.score} / ${ma.max_score}</span></td>
                                              <td>${ma.part1_score} · ${ma.part2_score} · ${ma.part3_score}</td>
                                              <td>${ma.correct_count} / ${ma.total_questions}</td>
                                              <td>${formatDuration(ma.duration_seconds)}</td>
                                              <td>${formatDateTimeVN(ma.submitted_at)}</td>
                                            </tr>
                                          `
                        )
                        .join("")
                      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">Học sinh chưa có lượt thi thử THPT nào.</td></tr>`
                    }
                              </tbody>
                            </table>
                          </div>
                          ${renderAntdPagination(mockPage, { unitLabel: "lượt thi thử", compact: true })}
                        `;
                  })()
            }
                  `
        }
            </div>
          </div>
        </div>
      `;
    }

    // Modal 2: Chi tiết từng câu của 1 Đợt làm bài Hệ thống ôn tập
    const payload = reportModal.data;
    const att = payload?.attempt;
    const items = payload?.items || [];
    const partNames = {
      mcq: "3.1 Trắc nghiệm 4 đáp án",
      true_false: "3.2 Đúng / Sai",
      short_answer: "3.3 Trả lời ngắn",
      combined: "Đề tổng hợp 3 phần",
    };

    return `
      <div class="analytics-modal-backdrop" id="analytics-modal-backdrop">
        <div class="analytics-modal-box" role="dialog" aria-modal="true">
          <div class="analytics-modal-head">
            <div>
              <h3 style="margin:0 0 3px;font-size:1.08rem;">
                🔍 Chi tiết bài làm${att ? ` — Đợt #${att.round_number} · ${escapeHtml(att.full_name)}` : ""}
              </h3>
              ${att
        ? `<div style="font-size:0.82rem;color:var(--text-muted);">
                       ${escapeHtml(att.topic_title)} · ${escapeHtml(att.lesson_filter_label)} · ${partNames[att.quiz_type] || escapeHtml(att.quiz_type)} · Nộp lúc ${formatDateTimeVN(att.submitted_at)}
                     </div>`
        : ""
      }
            </div>
            <div style="display:flex;gap:8px;">
              ${reportModal.prevStudentId
        ? `<button type="button" class="btn btn-soft btn-sm" id="btn-back-to-student-modal" data-student-id="${reportModal.prevStudentId}">← Về hồ sơ HS</button>`
        : ""
      }
              <button type="button" class="btn btn-secondary btn-sm" id="btn-close-analytics-modal">✕ Đóng</button>
            </div>
          </div>

          <div class="analytics-modal-body">
            ${reportModal.loading
        ? `<div style="text-align:center;padding:40px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải chi tiết từng câu hỏi...</div>`
        : reportModal.error
          ? `<div class="card" style="border-color:#fecaca;color:var(--red);">${escapeHtml(reportModal.error)}</div>`
          : `
                  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:12px 14px;border-radius:10px;background:var(--surface-tint);border:1px solid var(--primary-border);margin-bottom:14px;">
                    <span class="pill pill-primary">Điểm: ${att.score} / ${att.max_score}</span>
                    <span class="pill ${accPillClass(att.accuracy_pct)}">Tỉ lệ đúng: ${att.accuracy_pct}% (${att.correct_count}/${att.total_questions} câu/ý)</span>
                    <span class="pill pill-muted">Thời gian: ${formatDuration(att.duration_seconds)}</span>
                    <span class="pill pill-muted">Lớp: ${escapeHtml(att.class_name || "—")}</span>
                  </div>

                  ${(att.by_lesson || []).length
            ? `
                        <div style="margin-bottom:14px;">
                          <div style="font-size:0.82rem;font-weight:700;margin-bottom:6px;color:var(--text-secondary);">Kết quả chính xác theo từng bài trong đợt này:</div>
                          <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            ${att.by_lesson
              .map(
                (bl) =>
                  `<span class="pill ${accPillClass(bl.accuracy_pct)}">${escapeHtml(bl.lesson)}: đúng ${bl.correct}/${bl.total} (${bl.accuracy_pct}%)</span>`
              )
              .join("")}
                          </div>
                        </div>
                      `
            : ""
          }

                  ${items.length
            ? (() => {
              const attItemsPage = pgStore.paginate("modal_attempt_items", items, 10);
              return `
                        <div class="data-table-wrap">
                          <table class="data-table">
                            <thead>
                              <tr>
                                <th style="width:76px;">Câu</th>
                                <th>Nội dung câu hỏi</th>
                                <th>Học sinh trả lời</th>
                                <th>Đáp án chuẩn</th>
                                <th style="width:105px;">Kết quả</th>
                              </tr>
                            </thead>
                            <tbody>
                              ${attItemsPage.items
                .map((it) => {
                  const partTag = it.part === "mcq" ? "TN" : it.part === "true_false" ? "Đ/S" : "TLN";
                  return `
                                    <tr style="background:${it.is_correct ? "rgba(22,163,74,0.04)" : "rgba(220,38,38,0.04)"};">
                                      <td>
                                        <strong>${partTag} ${it.num}</strong><br/>
                                        <small style="color:var(--text-muted);">${escapeHtml(it.lesson || "")}</small>
                                      </td>
                                      <td style="font-size:0.82rem;line-height:1.45;">
                                        ${formatBioHtml(it.question || "")}
                                        ${Array.isArray(it.statements) && it.statements.length
                      ? `<div style="margin-top:6px;display:flex;flex-direction:column;gap:3px;">
                                                ${it.statements
                        .map(
                          (st) =>
                            `<div style="font-size:0.78rem;color:${st.is_correct ? "#15803d" : "#b91c1c"};">
                                                         <strong>${escapeHtml(st.key)})</strong> ${formatBioHtml(st.text)} — HS: <strong>${escapeHtml(st.user)}</strong> · ĐA: <strong>${escapeHtml(st.correct)}</strong>
                                                       </div>`
                        )
                        .join("")}
                                               </div>`
                      : ""
                    }
                                      </td>
                                      <td style="font-size:0.82rem;font-weight:600;color:${it.is_correct ? "#15803d" : "#b91c1c"};">${formatBioHtml(it.user_answer || "Bỏ trống")}</td>
                                      <td style="font-size:0.82rem;color:#0f766e;font-weight:600;">${formatBioHtml(it.correct_answer || "")}</td>
                                      <td>
                                        <span class="pill ${it.is_correct ? "pill-green" : "pill-red"}">
                                          ${it.is_correct ? "✓ Đúng" : it.part === "true_false" ? `${it.right_statements}/${it.total_statements} ý` : "✕ Sai"}
                                        </span>
                                        <div style="font-size:0.75rem;color:var(--text-muted);margin-top:3px;">+${it.points} / ${it.max_points}đ</div>
                                      </td>
                                    </tr>
                                  `;
                })
                .join("")}
                            </tbody>
                          </table>
                        </div>
                        ${renderAntdPagination(attItemsPage, { unitLabel: "câu hỏi", compact: true })}
                      `;
            })()
            : `<div class="card" style="background:var(--surface-tint);font-size:0.85rem;color:var(--text-secondary);">Đợt làm bài này được nộp trước đợt nâng cấp ghi chi tiết từng câu, nên chỉ có thống kê tổng hợp điểm và tỉ lệ đúng (${att.correct_count}/${att.total_questions} — ${att.accuracy_pct}%). Các đợt mới nộp từ bây giờ sẽ hiển thị đầy đủ đối chiếu từng câu.</div>`
          }
                `
      }
          </div>
        </div>
      </div>
    `;
  }

  // ================== 5. QUẢN LÝ THÀNH VIÊN (GV + HS) & THỐNG KÊ TRUY CẬP ==================
  function renderMembersView() {
    const students = overview.students || [];
    const teachers = overview.teachers || [];
    const admins = overview.admins || [];
    const allUsers = [...admins, ...teachers, ...students];
    const lockedCount = allUsers.filter((u) => u.is_locked).length;
    const memberClasses = getUniqueClasses();
    const mq = memberSearchFilter.trim().toLowerCase();
    const filteredAllUsers = allUsers.filter((u) => {
      if (memberRoleFilter === "locked") {
        if (!u.is_locked) return false;
      } else if (memberRoleFilter && u.role !== memberRoleFilter) {
        return false;
      }
      if (
        mq &&
        !`${u.full_name} ${u.username} ${u.class_name || ""} ${u.school_name || ""} ${u.school_year || ""}`
          .toLowerCase()
          .includes(mq)
      ) {
        return false;
      }
      return true;
    });
    const schoolCountsMap = new Map();
    let missingSchoolCount = 0;
    students.forEach((s) => {
      const sch = String(s.school_name || "").trim();
      if (sch) {
        schoolCountsMap.set(sch, (schoolCountsMap.get(sch) || 0) + 1);
      } else {
        missingSchoolCount += 1;
      }
    });
    const schoolStats = Array.from(schoolCountsMap.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "vi"));

    const filteredStudents = students.filter((s) => {
      if (memberClassFilter && s.class_name !== memberClassFilter) return false;
      const sch = String(s.school_name || "").trim();
      if (memberSchoolFilter === "__empty__" && sch) return false;
      if (memberSchoolFilter && memberSchoolFilter !== "__empty__" && sch !== memberSchoolFilter) return false;
      if (
        mq &&
        !`${s.full_name} ${s.username} ${s.class_name || ""} ${s.school_name || ""} ${s.school_year || ""}`
          .toLowerCase()
          .includes(mq)
      ) {
        return false;
      }
      return true;
    });

    const rolePillHtml = (r) => {
      if (r === "admin") return `<span class="rt-num-badge is-amber">ADMIN · Quản trị viên</span>`;
      if (r === "teacher") return `<span class="rt-num-badge is-teal">TEACHER · Giáo viên</span>`;
      return `<span class="rt-num-badge is-slate">STUDENT · Học sinh</span>`;
    };

    const allUsersPage = pgStore.paginate("members_all_users", filteredAllUsers, 10);
    const teachersPage = pgStore.paginate("members_teachers", teachers, 10);
    const studentsPage = pgStore.paginate("members_students", filteredStudents, 10);

    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        ${isAdmin
        ? `
              <!-- CHỈ QUẢN TRỊ VIÊN: TỔNG QUAN PHÂN QUYỀN 3 VAI TRÒ & SAO LƯU HỆ THỐNG -->
              <div class="card" style="border:1.5px solid var(--primary-border);background:linear-gradient(135deg,#f0fdfa 0%,#ffffff 100%);">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
                  <div>
                    <h3 class="card-title" style="margin:0 0 2px;color:#0f4c46;">🛡 Phân quyền 3 vai trò (ADMIN · TEACHER · STUDENT) &amp; Sao lưu</h3>
                    <p style="margin:0;font-size:0.82rem;color:var(--text-secondary);">
                      Toàn quyền tạo mới, chỉnh sửa thông tin, đổi vai trò, khóa/khôi phục tài khoản và sao lưu dữ liệu hệ thống.
                    </p>
                  </div>
                  <a class="btn btn-primary btn-sm" href="${api.adminBackupUrl()}" target="_blank">
                    💾 Sao lưu dữ liệu (JSON)
                  </a>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
                  <span class="pill pill-amber">ADMIN: ${admins.length}</span>
                  <span class="pill pill-primary">TEACHER: ${teachers.length}</span>
                  <span class="pill pill-green">STUDENT: ${students.length}</span>
                  <span class="pill ${lockedCount ? "pill-red" : "pill-muted"}">🔒 Đang khóa: ${lockedCount}</span>
                </div>

                <!-- Form tạo tài khoản đa vai trò -->
                <form id="admin-create-user-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;align-items:end;padding:12px;border-radius:10px;background:#ffffff;border:1px solid var(--border);">
                  <div class="form-group" style="margin:0;">
                    <label>Vai trò tài khoản *</label>
                    <select class="form-control form-control-sm" name="role" required>
                      <option value="teacher">Giáo viên (TEACHER)</option>
                      <option value="student">Học sinh (STUDENT)</option>
                      <option value="admin">Quản trị viên (ADMIN)</option>
                    </select>
                  </div>
                  <div class="form-group" style="margin:0;">
                    <label>Tên đăng nhập / SBD *</label>
                    <input class="form-control form-control-sm" name="username" required placeholder="VD: gv_an hoặc 120101" />
                  </div>
                  <div class="form-group" style="margin:0;">
                    <label>Họ và tên</label>
                    <input class="form-control form-control-sm" name="full_name" placeholder="VD: Nguyễn Văn A" />
                  </div>
                  <div class="form-group" style="margin:0;">
                    <label>Mật khẩu (trống = tự sinh)</label>
                    <input class="form-control form-control-sm" name="password" placeholder="123456@ hoặc tự sinh" />
                  </div>
                  <div class="form-group" style="margin:0;">
                    <label>Lớp / Tổ chuyên môn</label>
                    <input class="form-control form-control-sm" name="class_name" placeholder="VD: 12A01 / Tổ Sinh" />
                  </div>
                  <button type="submit" class="btn btn-primary btn-sm" style="height:34px;">+ Tạo tài khoản</button>
                </form>
              </div>

              <!-- CHỈ QUẢN TRỊ VIÊN: DANH SÁCH TOÀN BỘ TÀI KHOẢN & LỌC THEO VAI TRÒ -->
              <div class="card">
                <div class="rt-card-head">
                  <div>
                    <h3 class="card-title" style="margin:0 0 2px;">Quản lý tất cả tài khoản theo vai trò (${filteredAllUsers.length}/${allUsers.length})</h3>
                    <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                      Bấm nút <strong>⋯</strong> ở cuối mỗi dòng để <strong>Sửa &amp; Đổi vai trò</strong>, <strong>Khóa / Khôi phục</strong>, <strong>Reset MK</strong> hoặc <strong>Xoá</strong>.
                    </p>
                  </div>
                  <div class="rt-toolbar">
                    <select id="admin-role-filter" class="form-control form-control-sm" style="width:auto;">
                      <option value="" ${memberRoleFilter === "" ? "selected" : ""}>Tất cả vai trò (${allUsers.length})</option>
                      <option value="admin" ${memberRoleFilter === "admin" ? "selected" : ""}>Quản trị viên (${admins.length})</option>
                      <option value="teacher" ${memberRoleFilter === "teacher" ? "selected" : ""}>Giáo viên (${teachers.length})</option>
                      <option value="student" ${memberRoleFilter === "student" ? "selected" : ""}>Học sinh (${students.length})</option>
                      <option value="locked" ${memberRoleFilter === "locked" ? "selected" : ""}>🔒 Đang bị khóa (${lockedCount})</option>
                    </select>
                  </div>
                </div>
                <div class="rt-table-wrap">
                  <table class="rt-table">
                    <thead>
                      <tr>
                        <th>Tài khoản</th>
                        <th>Vai trò</th>
                        <th>Lớp / Trường</th>
                        <th>Trạng thái</th>
                        <th class="rt-th-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${allUsersPage.items.length
          ? allUsersPage.items
            .map((u, idx) => {
              const avColor = u.avatar_color || AVATAR_PALETTE[(allUsersPage.startIndex + idx) % AVATAR_PALETTE.length];
              return `
                              <tr style="${u.is_locked ? "opacity:0.72;background:#fef2f2;" : ""}">
                                <td>
                                  <div class="rt-user-cell">
                                    <span class="rt-avatar" style="background:${escapeHtml(avColor)};">${escapeHtml(initialsOf(u.full_name || u.username))}</span>
                                    <div class="rt-stack">
                                      <span class="rt-primary" title="${escapeHtml(u.full_name)}">${escapeHtml(u.full_name)}</span>
                                      <span class="rt-sub">@${escapeHtml(u.username)}</span>
                                    </div>
                                  </div>
                                </td>
                                <td class="rt-nowrap">${rolePillHtml(u.role)}</td>
                                <td>
                                  <div class="rt-stack">
                                    <span class="rt-primary">${escapeHtml(u.class_name || "—")}${u.school_year ? ` · <span style="color:#1d4ed8;">${escapeHtml(u.school_year)}</span>` : ""}</span>
                                    <span class="rt-sub">${escapeHtml(u.school_name || "—")}</span>
                                  </div>
                                </td>
                                <td class="rt-nowrap">
                                  ${u.is_locked
                  ? `<span class="rt-num-badge is-red">🔒 Đã khóa</span>`
                  : u.must_change_password
                  ? `<span class="rt-status is-pending"><span class="rt-status-dot"></span>Chờ đổi MK</span>`
                  : `<span class="rt-status is-online"><span class="rt-status-dot"></span>Hoạt động</span>`
                }
                                </td>
                                <td class="rt-td-actions">
                                  ${kebabButtonHtml(`data-admin-user-menu="${u.id}"`)}
                                </td>
                              </tr>
                            `;
            })
            .join("")
          : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:18px;">Không có tài khoản phù hợp bộ lọc.</td></tr>`
        }
                    </tbody>
                  </table>
                </div>
                ${renderAntdPagination(allUsersPage, { unitLabel: "tài khoản" })}
              </div>

              <!-- CHỈ QUẢN TRỊ VIÊN: RESET MẬT KHẨU NHANH VỀ MẶC ĐỊNH 123456@ -->
              <div class="card" style="border:1.5px solid #fcd34d;background:linear-gradient(135deg,#fffbeb 0%,#ffffff 100%);">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
                  <div>
                    <h3 class="card-title" style="margin:0 0 2px;color:#92400e;">🔑 Reset mật khẩu thành viên về mặc định (123456@)</h3>
                    <p style="margin:0;font-size:0.83rem;color:var(--text-secondary);">
                      Dành riêng cho Quản trị viên: chọn thành viên bên dưới hoặc bấm nút <strong>⋯</strong> ở từng dòng trong bảng để reset mật khẩu về <code>123456@</code>.
                    </p>
                  </div>
                </div>
                <form id="admin-quick-reset-form" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;">
                  <div class="form-group" style="margin:0;min-width:240px;flex:1;">
                    <label>Chọn nhanh thành viên hoặc gõ tên đăng nhập</label>
                    <input class="form-control form-control-sm" name="username" list="all-members-datalist" required placeholder="Chọn từ danh sách hoặc nhập @username (VD: gv_an, hs_binh)..." />
                    <datalist id="all-members-datalist">
                      ${[...teachers, ...students]
          .map(
            (m) =>
              `<option value="${escapeHtml(m.username)}">${escapeHtml(m.full_name)} (${m.role === "teacher" ? "Giáo viên" : `HS ${m.class_name || ""}`})</option>`
          )
          .join("")}
                    </datalist>
                  </div>
                  <div class="form-group" style="margin:0;width:155px;">
                    <label>Mật khẩu sau reset</label>
                    <input class="form-control form-control-sm" value="123456@" readonly style="font-weight:700;background:#fff;text-align:center;" />
                  </div>
                  <button type="submit" class="btn btn-primary btn-sm" id="btn-quick-reset-mk">🔑 Reset MK về mặc định</button>
                </form>
              </div>

              <!-- CHỈ QUẢN TRỊ VIÊN: THÊM, RESET MK & XOÁ GIÁO VIÊN -->
              <div class="card">
                <div class="rt-card-head">
                  <div>
                    <h3 class="card-title" style="margin:0 0 2px;">Quản lý Giáo viên sử dụng (${teachers.length})</h3>
                    <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                      Chỉ Quản trị viên có quyền thêm giáo viên hoặc thao tác qua nút <strong>⋯</strong> (Reset mật khẩu <code>123456@</code>, Xoá tài khoản).
                    </p>
                  </div>
                </div>

                <form id="admin-add-teacher-form" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;padding:12px;border-radius:10px;background:var(--surface-tint);border:1px solid var(--border);margin-bottom:14px;">
                  <div class="form-group" style="margin:0;min-width:220px;flex:1;">
                    <label>Tên đăng nhập Giáo viên (viết liền không dấu) *</label>
                    <input class="form-control form-control-sm" name="username" required placeholder="VD: gv_nguyenvana" />
                  </div>
                  <div class="form-group" style="margin:0;width:180px;">
                    <label>Mật khẩu mặc định</label>
                    <input class="form-control form-control-sm" name="password" value="123456@" readonly style="font-weight:700;background:#fff;" />
                  </div>
                  <button type="submit" class="btn btn-primary btn-sm">Thêm Giáo viên</button>
                </form>

                <div class="rt-table-wrap">
                  <table class="rt-table">
                    <thead>
                      <tr>
                        <th>Giáo viên</th>
                        <th>Trường</th>
                        <th>SĐT</th>
                        <th>Trạng thái</th>
                        <th class="rt-th-actions"></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${teachersPage.items.length
          ? teachersPage.items
            .map((t, idx) => {
              const avColor = t.avatar_color || AVATAR_PALETTE[(teachersPage.startIndex + idx + 1) % AVATAR_PALETTE.length];
              return `
                                <tr>
                                  <td>
                                    <div class="rt-user-cell">
                                      <span class="rt-avatar" style="background:${escapeHtml(avColor)};">${escapeHtml(initialsOf(t.full_name || t.username))}</span>
                                      <div class="rt-stack">
                                        <span class="rt-primary" title="${escapeHtml(t.full_name)}">${escapeHtml(t.full_name)}</span>
                                        <span class="rt-sub">@${escapeHtml(t.username)}</span>
                                      </div>
                                    </div>
                                  </td>
                                  <td><span class="rt-truncate" title="${escapeHtml(t.school_name || "Chưa cập nhật")}">${escapeHtml(t.school_name || "—")}</span></td>
                                  <td class="rt-nowrap">${escapeHtml(t.phone || "—")}</td>
                                  <td class="rt-nowrap">
                                    ${t.must_change_password
                  ? `<span class="rt-status is-pending"><span class="rt-status-dot"></span>Chờ đổi MK</span>`
                  : `<span class="rt-status is-online"><span class="rt-status-dot"></span>Đã kích hoạt</span>`
                }
                                  </td>
                                  <td class="rt-td-actions">
                                    ${kebabButtonHtml(`data-teacher-menu="${t.id}"`)}
                                  </td>
                                </tr>
                              `;
            })
            .join("")
          : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">Chưa có Giáo viên nào được thêm.</td></tr>`
        }
                    </tbody>
                  </table>
                </div>
                ${renderAntdPagination(teachersPage, { unitLabel: "giáo viên" })}
              </div>
            `
        : ""
      }

        <!-- QUẢN TRỊ VIÊN & GIÁO VIÊN: THÊM HỌC SINH (THỦ CÔNG HOẶC FILE EXCEL) -->
        <div class="card">
          <div style="margin-bottom:14px;">
            <h3 class="card-title" style="margin:0 0 4px;">Thêm tài khoản Học sinh (Tự động theo SBD &amp; Họ tên)</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);line-height:1.5;">
              <strong>ID đăng nhập:</strong> cột <code>SBD</code> (VD: <code>120101</code> → tự động tạo lớp <code>12A01</code>, STT <code>01</code>) ·
              <strong>Mật khẩu mặc định:</strong> tự động lấy các chữ cái đầu của <strong>Họ và Tên</strong> (viết thường không dấu) + <code>@123</code> (VD: <em>Nguyễn Hoàng Khánh An</em> → <code>nhka@123</code>).
            </p>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;">
            <!-- Nhập thủ công -->
            <form id="staff-add-student-form" style="padding:14px;border-radius:10px;border:1px solid var(--border);background:var(--surface);">
              <div style="font-weight:700;font-size:0.9rem;margin-bottom:8px;">Cách 1. Nhập thủ công (hoặc dán từ Excel)</div>
              <div class="form-group" style="margin-bottom:10px;">
                <label>Mỗi dòng 1 học sinh theo dạng: <code>SBD, Họ và Tên</code> (tự tạo mật khẩu &amp; lớp)</label>
                <textarea id="manual-students-input" class="form-control" name="students_text" rows="4" required placeholder="120101, Nguyễn Hoàng Khánh An&#10;120102, Trần Hải An&#10;120103, Mai Văn Anh"></textarea>
              </div>
              <div id="manual-students-preview" style="display:none;margin-bottom:10px;padding:8px 10px;border-radius:8px;background:#f0fdfa;border:1px solid var(--primary-border);font-size:0.78rem;line-height:1.5;"></div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <span style="font-size:0.76rem;color:var(--text-muted);">Hỗ trợ phân tách bằng dấu phẩy <code>,</code> hoặc Tab (dán trực tiếp 2 cột từ Excel).</span>
                <button type="submit" class="btn btn-primary btn-sm">Tạo tài khoản HS</button>
              </div>
            </form>

            <!-- Nhập từ file Excel (5 cột có Trường & Năm học + hỗ trợ mẫu 4/3 cột cũ + Xem trước đối chiếu an toàn) -->
            <div style="padding:14px;border-radius:10px;border:1px solid var(--border);background:var(--surface-tint);">
              <div style="font-weight:700;font-size:0.9rem;margin-bottom:8px;">Cách 2. Nhập / Cập nhật Trường &amp; Năm học từ File Excel (.xlsx / .csv)</div>
              <p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 10px;line-height:1.5;">
                File mẫu mới gồm <strong>5 cột</strong>: <code>SBD</code>, <code>Họ và Tên</code>, <code>Mật khẩu mặc định</code> (để trống để tự sinh), <code>Trường</code> và <code>Năm học</code> (VD: <code>2026-2027</code>; hỗ trợ cả file 4 cột &amp; 3 cột cũ).
                Tài khoản đã tồn tại theo <strong>SBD</strong> sẽ <strong>bảo toàn 100% mật khẩu, lớp, tiến độ &amp; điểm số</strong>, chỉ bổ sung thông tin Trường / Năm học sau khi xem trước và xác nhận.
              </p>
              <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                <a class="btn btn-secondary btn-sm" href="${api.studentImportTemplateUrl()}" target="_blank" id="btn-dl-student-template">
                  📥 Tải file Excel mẫu 5 cột (.xlsx)
                </a>
                <label class="btn btn-primary btn-sm" style="cursor:pointer;">
                  ${studentExcelLoading ? "Đang phân tích Excel..." : "📤 Chọn file Excel để xem trước (.xlsx/.csv)"}
                  <input type="file" id="student-excel-input" accept=".xlsx,.csv" style="display:none;" ${studentExcelLoading ? "disabled" : ""} />
                </label>
              </div>
            </div>
          </div>

          ${studentExcelPreview
        ? (() => {
          const pv = studentExcelPreview;
          const sm = pv.summary || {};
          const pvItems = (pv.items || []).filter((it) => {
            if (studentExcelFilter === "all") return true;
            if (studentExcelFilter === "update_school_year") {
              return Boolean(it.needs_school_year_update && it.status === "matched");
            }
            return it.status === studentExcelFilter;
          });
          const statusMeta = {
            new: { cls: "is-teal", lbl: "Tài khoản mới" },
            update_school: { cls: "is-blue", lbl: "Cần bổ sung Trường" },
            matched: { cls: "is-slate", lbl: "Trùng khớp / Giữ nguyên" },
            conflict_school: { cls: "is-amber", lbl: "Khác Trường — Cần xác nhận" },
            invalid: { cls: "is-red", lbl: "Không hợp lệ" },
          };
          const conflictItems = (pv.items || []).filter((it) => it.status === "conflict_school");
          const updateSchoolCount = sm.update_school_count || 0;
          const updateSchoolYearCount = sm.update_school_year_count || 0;
          const totalUpdateCount = updateSchoolCount + updateSchoolYearCount + studentExcelConfirmConflicts.size;
          const canApplyUpdate = totalUpdateCount > 0;
          const canApplyCreate = (sm.new_count || 0) > 0;
          const formatLabel = pv.has_school_year_column
            ? "5 cột (có Trường & Năm học)"
            : pv.has_school_column
            ? "4 cột cũ (có cột Trường, không ghi đè Năm học hiện có)"
            : "3 cột cũ (không ghi đè Trường & Năm học hiện có)";
          const updateBtnTitle =
            updateSchoolCount === 0 && studentExcelConfirmConflicts.size === 0 && updateSchoolYearCount > 0
              ? `✓ CẬP NHẬT NĂM HỌC (${updateSchoolYearCount} HS)`
              : updateSchoolYearCount > 0
              ? `✓ CẬP NHẬT TRƯỜNG & NĂM HỌC (${totalUpdateCount} HS)`
              : `✓ CẬP NHẬT THÔNG TIN TRƯỜNG (${totalUpdateCount} HS)`;
          const updateOnlyShortLabel =
            updateSchoolCount === 0 && studentExcelConfirmConflicts.size === 0 && updateSchoolYearCount > 0
              ? `Chỉ cập nhật Năm học (${updateSchoolYearCount} HS cũ)`
              : updateSchoolYearCount > 0
              ? `Chỉ cập nhật Trường & Năm học (${totalUpdateCount} HS cũ)`
              : `Chỉ cập nhật Trường (${totalUpdateCount} HS cũ)`;
          return `
                <div style="margin-top:16px;padding:14px 16px;border-radius:12px;background:#ffffff;border:1.5px solid var(--primary-border);">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                    <div>
                      <strong style="font-size:0.94rem;color:#0f4c46;">📋 Xem trước &amp; Đối chiếu file: ${escapeHtml(pv.filename)}</strong>
                      <div style="font-size:0.79rem;color:var(--text-muted);margin-top:2px;">
                        Định dạng: <strong>${formatLabel}</strong>
                        ${(pv.schools_detected || []).length ? ` · Trường phát hiện: <strong>${escapeHtml(pv.schools_detected.join(", "))}</strong>` : ""}
                        ${(pv.school_years_detected || []).length ? ` · Năm học phát hiện: <strong>${escapeHtml(pv.school_years_detected.join(", "))}</strong>` : ""}
                      </div>
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-excel-preview">✕ Huỷ xem trước</button>
                  </div>

                  <!-- Bảng thống kê chỉ số trước khi xác nhận -->
                  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:12px;">
                    <div style="padding:8px 10px;border-radius:8px;background:#f8fafc;border:1px solid var(--border);text-align:center;">
                      <div style="font-size:0.72rem;color:var(--text-muted);">Tổng số dòng</div>
                      <strong style="font-size:1.05rem;">${sm.total_rows || 0}</strong>
                    </div>
                    <div style="padding:8px 10px;border-radius:8px;background:#f0fdfa;border:1px solid #99f6e4;text-align:center;">
                      <div style="font-size:0.72rem;color:#0f766e;">Tài khoản mới</div>
                      <strong style="font-size:1.05rem;color:#0f766e;">${sm.new_count || 0}</strong>
                    </div>
                    <div style="padding:8px 10px;border-radius:8px;background:#f8fafc;border:1px solid var(--border);text-align:center;">
                      <div style="font-size:0.72rem;color:var(--text-muted);">Đã tồn tại</div>
                      <strong style="font-size:1.05rem;">${sm.existing_count || 0}</strong>
                    </div>
                    <div style="padding:8px 10px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;text-align:center;">
                      <div style="font-size:0.72rem;color:#1d4ed8;">Bổ sung Trường</div>
                      <strong style="font-size:1.05rem;color:#1d4ed8;">${updateSchoolCount}</strong>
                    </div>
                    ${updateSchoolYearCount > 0
              ? `<div style="padding:8px 10px;border-radius:8px;background:#eef2ff;border:1px solid #c7d2fe;text-align:center;">
                           <div style="font-size:0.72rem;color:#4338ca;">Cập nhật Năm học</div>
                           <strong style="font-size:1.05rem;color:#4338ca;">${updateSchoolYearCount}</strong>
                         </div>`
              : ""
            }
                    <div style="padding:8px 10px;border-radius:8px;background:#f0fdf4;border:1px solid #bbf7d0;text-align:center;">
                      <div style="font-size:0.72rem;color:#15803d;">Trường trùng khớp</div>
                      <strong style="font-size:1.05rem;color:#15803d;">${sm.matched_count || 0}</strong>
                    </div>
                    <div style="padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fde68a;text-align:center;">
                      <div style="font-size:0.72rem;color:#b45309;">Khác Trường / Cần kiểm tra</div>
                      <strong style="font-size:1.05rem;color:#b45309;">${(sm.conflict_school_count || 0) + (sm.invalid_count || 0) + (sm.warning_empty_school_count || 0)}</strong>
                    </div>
                  </div>

                  <!-- Bộ lọc xem trước & chọn xác nhận xung đột -->
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-sm ${studentExcelFilter === "all" ? "btn-primary" : "btn-secondary"}" data-pv-filter="all">Tất cả (${sm.total_rows || 0})</button>
                      <button type="button" class="btn btn-sm ${studentExcelFilter === "new" ? "btn-primary" : "btn-secondary"}" data-pv-filter="new">Mới (${sm.new_count || 0})</button>
                      <button type="button" class="btn btn-sm ${studentExcelFilter === "update_school" ? "btn-primary" : "btn-secondary"}" data-pv-filter="update_school">Bổ sung Trường (${updateSchoolCount})</button>
                      ${updateSchoolYearCount > 0 ? `<button type="button" class="btn btn-sm ${studentExcelFilter === "update_school_year" ? "btn-primary" : "btn-secondary"}" data-pv-filter="update_school_year">Cập nhật Năm học (${updateSchoolYearCount})</button>` : ""}
                      <button type="button" class="btn btn-sm ${studentExcelFilter === "matched" ? "btn-primary" : "btn-secondary"}" data-pv-filter="matched">Trùng khớp (${sm.matched_count || 0})</button>
                      ${(sm.conflict_school_count || 0) > 0 ? `<button type="button" class="btn btn-sm ${studentExcelFilter === "conflict_school" ? "btn-primary" : "btn-secondary"}" data-pv-filter="conflict_school">Khác Trường (${sm.conflict_school_count})</button>` : ""}
                      ${(sm.invalid_count || 0) > 0 ? `<button type="button" class="btn btn-sm ${studentExcelFilter === "invalid" ? "btn-primary" : "btn-secondary"}" data-pv-filter="invalid">Lỗi (${sm.invalid_count})</button>` : ""}
                    </div>
                    ${conflictItems.length && pv.can_confirm_conflicts
              ? `<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.8rem;font-weight:700;color:#b45309;cursor:pointer;">
                           <input type="checkbox" id="chk-confirm-all-conflicts" ${studentExcelConfirmConflicts.size === conflictItems.length ? "checked" : ""} />
                           Xác nhận đổi Trường cho cả ${conflictItems.length} HS khác Trường
                         </label>`
              : ""
            }
                  </div>

                  ${(() => {
                    const pvPage = pgStore.paginate("members_excel_preview", pvItems, 10);
                    return `
                  <div class="rt-table-wrap" style="margin-bottom:8px;">
                    <table class="rt-table">
                      <thead>
                        <tr>
                          <th>SBD</th>
                          <th>Họ và Tên</th>
                          <th>Mật khẩu mặc định</th>
                          <th>Trường</th>
                          <th>Năm học</th>
                          <th>Trạng thái trên hệ thống</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${pvPage.items.length
                      ? pvPage.items.map((it) => {
                        const baseMeta = statusMeta[it.status] || statusMeta.invalid;
                        const meta = it.status === "matched" && it.needs_school_year_update
                          ? { cls: "is-blue", lbl: "Bổ sung Năm học" }
                          : baseMeta;
                        const isConf = it.status === "conflict_school";
                        const isChecked = studentExcelConfirmConflicts.has(String(it.username).toLowerCase());
                        const syCell = it.needs_school_year_update
                          ? (it.current_school_year
                              ? `<div><span style="text-decoration:line-through;color:var(--text-muted);">${escapeHtml(it.current_school_year)}</span> → <strong style="color:#1d4ed8;">${escapeHtml(it.excel_school_year)}</strong></div>`
                              : `<span class="rt-num-badge is-blue">${escapeHtml(it.excel_school_year)}</span>`)
                          : it.school_year
                          ? `<strong>${escapeHtml(it.school_year)}</strong>`
                          : `<span style="color:var(--text-muted);">— (để trống)</span>`;
                        return `
                            <tr style="${isConf ? "background:#fffbeb;" : it.status === "invalid" ? "background:#fef2f2;" : ""}">
                              <td class="rt-nowrap"><strong>${escapeHtml(it.username)}</strong>${it.class_name ? `<div class="rt-sub">${escapeHtml(it.class_name)}</div>` : ""}</td>
                              <td>${escapeHtml(it.full_name)}</td>
                              <td class="rt-nowrap"><code>${escapeHtml(it.password)}</code></td>
                              <td>
                                ${isConf
                            ? `<div><span style="text-decoration:line-through;color:var(--text-muted);">${escapeHtml(it.current_school)}</span> → <strong style="color:#b45309;">${escapeHtml(it.excel_school)}</strong></div>`
                            : it.school_name
                            ? `<strong>${escapeHtml(it.school_name)}</strong>`
                            : `<span style="color:var(--text-muted);">— (để trống)</span>`
                          }
                                ${it.warning ? `<div style="font-size:0.74rem;color:#b45309;">⚠️ ${escapeHtml(it.warning)}</div>` : ""}
                              </td>
                              <td class="rt-nowrap">${syCell}</td>
                              <td>
                                <span class="rt-num-badge ${meta.cls}">${escapeHtml(it.status_label || meta.lbl)}</span>
                                ${isConf && pv.can_confirm_conflicts
                            ? `<label style="display:flex;align-items:center;gap:5px;margin-top:4px;font-size:0.75rem;color:#92400e;cursor:pointer;">
                                       <input type="checkbox" data-confirm-conflict="${escapeHtml(it.username)}" ${isChecked ? "checked" : ""} />
                                       Xác nhận đổi sang trường mới
                                     </label>`
                            : `<div class="rt-sub">${escapeHtml(it.note || "")}</div>`
                          }
                              </td>
                            </tr>
                          `;
                      }).join("")
                      : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:18px;">Không có dòng nào ở bộ lọc này.</td></tr>`
                    }
                      </tbody>
                    </table>
                  </div>
                  ${renderAntdPagination(pvPage, { unitLabel: "dòng", compact: true })}
                    `;
                  })()}

                  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:flex-end;">
                    ${canApplyUpdate && !canApplyCreate
              ? `<button type="button" class="btn btn-primary" id="btn-apply-update-school" ${studentExcelLoading ? "disabled" : ""}>
                           ${updateBtnTitle}
                         </button>`
              : ""
            }
                    ${canApplyUpdate && canApplyCreate
              ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-apply-update-school" ${studentExcelLoading ? "disabled" : ""}>
                           ${updateOnlyShortLabel}
                         </button>
                         <button type="button" class="btn btn-primary" id="btn-apply-full-import" ${studentExcelLoading ? "disabled" : ""}>
                           ✓ CẬP NHẬT (${totalUpdateCount} HS CŨ) &amp; TẠO ${sm.new_count} HS MỚI
                         </button>`
              : ""
            }
                    ${!canApplyUpdate && canApplyCreate
              ? `<button type="button" class="btn btn-primary" id="btn-apply-full-import" ${studentExcelLoading ? "disabled" : ""}>
                           ✓ XÁC NHẬN TẠO ${sm.new_count} TÀI KHOẢN HỌC SINH
                         </button>`
              : ""
            }
                    ${!canApplyUpdate && !canApplyCreate
              ? `<span class="pill pill-green">✓ Toàn bộ dữ liệu đã khớp sẵn trên hệ thống (không cần thay đổi).</span>`
              : ""
            }
                  </div>
                </div>
              `;
        })()
        : ""
      }

          ${studentExcelResult
        ? `
              <div style="margin-top:14px;padding:12px 14px;border-radius:10px;background:#f8fafc;border:1px solid var(--primary-border);font-size:0.82rem;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                  <strong style="color:var(--green);">${escapeHtml(studentExcelResult.message || "")}</strong>
                  <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-import-res" style="padding:2px 8px;font-size:0.74rem;">Ẩn kết quả</button>
                </div>
                ${(studentExcelResult.created_students || []).length
          ? (() => {
            const createdPage = pgStore.paginate("members_excel_created", studentExcelResult.created_students || [], 10);
            return `
                      <div class="rt-table-wrap" style="margin-top:8px;">
                        <table class="rt-table">
                          <thead>
                            <tr><th>ID (SBD)</th><th>Họ và Tên</th><th>Lớp tự động</th><th>Trường</th><th>Năm học</th><th>Mật khẩu mặc định</th></tr>
                          </thead>
                          <tbody>
                            ${createdPage.items
              .map(
                (cs) => `
                                <tr>
                                  <td><strong>${escapeHtml(cs.username)}</strong></td>
                                  <td>${escapeHtml(cs.full_name)}</td>
                                  <td>${cs.class_name ? `<span class="rt-num-badge is-teal">${escapeHtml(cs.class_name)}</span>` : "—"}</td>
                                  <td>${escapeHtml(cs.school_name || "—")}</td>
                                  <td class="rt-nowrap">${cs.school_year ? `<span class="rt-num-badge is-blue">${escapeHtml(cs.school_year)}</span>` : "—"}</td>
                                  <td><code>${escapeHtml(cs.password)}</code></td>
                                </tr>
                              `
              )
              .join("")}
                          </tbody>
                        </table>
                      </div>
                      ${renderAntdPagination(createdPage, { unitLabel: "học sinh", compact: true })}
                    `;
          })()
          : ""
        }
                ${(studentExcelResult.updated_schools || []).length
          ? `<div style="color:#1d4ed8;margin-top:6px;">✓ Đã bổ sung Trường cho <strong>${studentExcelResult.updated_schools.length}</strong> học sinh đã tồn tại (giữ nguyên 100% mật khẩu, lớp &amp; tiến độ học tập).</div>`
          : ""
        }
                ${(studentExcelResult.updated_school_years || []).length
          ? `<div style="color:#4338ca;margin-top:6px;">✓ Đã cập nhật Năm học cho <strong>${studentExcelResult.updated_school_years.length}</strong> học sinh đã tồn tại (giữ nguyên 100% mật khẩu, lớp, Trường &amp; tiến độ học tập).</div>`
          : ""
        }
                ${(studentExcelResult.overwritten_conflicts || []).length
          ? `<div style="color:#0f766e;margin-top:4px;">✓ Đã cập nhật đổi Trường cho <strong>${studentExcelResult.overwritten_conflicts.length}</strong> học sinh theo xác nhận của Quản trị viên.</div>`
          : ""
        }
                ${(studentExcelResult.skipped_conflicts || []).length
          ? `<div style="color:var(--amber);margin-top:4px;">⚠️ Giữ nguyên Trường cũ của ${studentExcelResult.skipped_conflicts.length} học sinh do chưa xác nhận ghi đè.</div>`
          : ""
        }
                ${(studentExcelResult.warnings || []).length
          ? `<div style="color:var(--amber);margin-top:4px;">⚠️ Cảnh báo: ${escapeHtml(studentExcelResult.warnings.slice(0, 5).join(" | "))}</div>`
          : ""
        }
                ${(studentExcelResult.errors || []).length
          ? `<div style="color:var(--red);margin-top:6px;">Lỗi: ${escapeHtml(studentExcelResult.errors.slice(0, 5).join(" | "))}</div>`
          : ""
        }
              </div>
            `
        : ""
      }
        </div>

        <!-- DANH SÁCH HỌC SINH, THỐNG KÊ & LỌC THEO TRƯỜNG -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">Danh sách Học sinh (${filteredStudents.length}${filteredStudents.length !== students.length ? ` / ${students.length}` : ""})</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Lọc theo Trường, Lớp hoặc tìm kiếm theo tên/SBD/Trường; bấm <strong>Xuất Excel</strong> để tải danh sách đúng theo bộ lọc.
              </p>
            </div>
            <div class="rt-toolbar" style="flex-wrap:wrap;">
              <select id="members-school-filter" class="form-control form-control-sm" style="width:auto;max-width:240px;">
                <option value="">Tất cả Trường (${schoolStats.length})</option>
                ${schoolStats.map((sc) => `<option value="${escapeHtml(sc.name)}" ${memberSchoolFilter === sc.name ? "selected" : ""}>${escapeHtml(sc.name)} (${sc.count})</option>`).join("")}
                ${missingSchoolCount > 0 ? `<option value="__empty__" ${memberSchoolFilter === "__empty__" ? "selected" : ""}>Chưa cập nhật Trường (${missingSchoolCount})</option>` : ""}
              </select>
              <select id="members-class-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="">Tất cả lớp</option>
                ${memberClasses.map((c) => `<option value="${escapeHtml(c)}" ${memberClassFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
              </select>
              <input id="members-search" class="form-control form-control-sm" style="width:210px;" placeholder="Tìm tên, SBD, Trường, Năm học..." value="${escapeHtml(memberSearchFilter)}" />
              <a class="btn btn-secondary btn-sm" href="${api.exportStudentsUrl(memberSchoolFilter, memberClassFilter)}" target="_blank">
                📥 Xuất Excel
              </a>
            </div>
          </div>

          ${schoolStats.length || missingSchoolCount
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
                 <button type="button" class="pill ${memberSchoolFilter === "" ? "pill-primary" : "pill-muted"}" data-pick-school-pill="" style="cursor:pointer;">Tất cả (${students.length})</button>
                 ${schoolStats.map((sc) => `<button type="button" class="pill ${memberSchoolFilter === sc.name ? "pill-primary" : "pill-muted"}" data-pick-school-pill="${escapeHtml(sc.name)}" style="cursor:pointer;">🏫 ${escapeHtml(sc.name)}: <strong>${sc.count}</strong></button>`).join("")}
                 ${missingSchoolCount > 0 ? `<button type="button" class="pill ${memberSchoolFilter === "__empty__" ? "pill-amber" : "pill-muted"}" data-pick-school-pill="__empty__" style="cursor:pointer;">Chưa có Trường: <strong>${missingSchoolCount}</strong></button>` : ""}
               </div>`
        : ""
      }

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Lớp</th>
                  <th>Trường</th>
                  <th>Năm học</th>
                  <th>SĐT</th>
                  <th>Truy cập</th>
                  <th>Học tập</th>
                  <th>Trạng thái</th>
                  <th class="rt-th-actions"></th>
                </tr>
              </thead>
              <tbody>
                ${studentsPage.items.length
        ? studentsPage.items
          .map((s, idx) => {
            const avColor = s.avatar_color || AVATAR_PALETTE[(studentsPage.startIndex + idx) % AVATAR_PALETTE.length];
            const lastLoginFull = formatDateTimeVN(s.last_login);
            return `
                          <tr>
                            <td>
                              <div class="rt-user-cell">
                                <span class="rt-avatar" style="background:${escapeHtml(avColor)};">${escapeHtml(initialsOf(s.full_name || s.username))}</span>
                                <div class="rt-stack">
                                  <button type="button" class="rt-primary-link" data-open-student-report="${s.id}" title="${escapeHtml(s.full_name)}">${escapeHtml(s.full_name)}</button>
                                  <span class="rt-sub">@${escapeHtml(s.username)}</span>
                                </div>
                              </div>
                            </td>
                            <td class="rt-nowrap"><span class="rt-num-badge is-teal">${escapeHtml(s.class_name || "—")}</span></td>
                            <td>
                              <span class="rt-truncate" style="max-width:220px;font-weight:500;" title="${escapeHtml(s.school_name || "Chưa cập nhật Trường")}">${escapeHtml(s.school_name || "—")}</span>
                            </td>
                            <td class="rt-nowrap">
                              ${s.school_year ? `<span class="rt-num-badge is-blue">${escapeHtml(s.school_year)}</span>` : `<span style="color:var(--text-muted);">—</span>`}
                            </td>
                            <td class="rt-nowrap">${escapeHtml(s.phone || "—")}</td>
                            <td class="rt-nowrap" title="${escapeHtml(lastLoginFull)}">
                              <div class="rt-stack">
                                <span class="rt-num-badge is-teal" style="width:fit-content;">${s.login_count || 0} lần</span>
                                <span class="rt-sub">${compactDateVN(s.last_login)}</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-primary">${formatDuration(s.total_seconds)}</span>
                                <span class="rt-sub">${s.session_count || 0} phiên · LT ${s.theory_pct || 0}%</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              ${s.is_locked
                ? `<span class="rt-num-badge is-red">🔒 Đã khóa</span>`
                : s.must_change_password
                ? `<span class="rt-status is-pending"><span class="rt-status-dot"></span>Chờ đổi MK</span>`
                : s.is_online
                  ? `<span class="rt-status is-online"><span class="rt-status-dot"></span>Đang học</span>`
                  : `<span class="rt-status is-offline"><span class="rt-status-dot"></span>Ngoại tuyến</span>`
              }
                            </td>
                            <td class="rt-td-actions">
                              ${kebabButtonHtml(`data-student-menu="${s.id}"`)}
                            </td>
                          </tr>
                        `;
          })
          .join("")
        : `<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:22px;">${students.length ? "Không có học sinh phù hợp bộ lọc." : "Chưa có tài khoản Học sinh nào. Hãy thêm bằng thủ công hoặc file Excel ở trên."}</td></tr>`
      }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(studentsPage, { unitLabel: "học sinh" })}
        </div>
      </div>
    `;
  }

  // ================== 5B. CHẾ ĐỘ KIỂM TRA LẤY ĐIỂM & GIÁM SÁT CHỐNG GIAN LẬN 4 TẦNG ==================
  function renderProctoringView(classes) {
    const exams = proctorExams || [];
    const rep = proctorReport || { summary: {}, sessions: [] };
    const sm = rep.summary || {};
    const sessions = rep.sessions || [];
    const sessPage = pgStore.paginate("proctor_sessions", sessions, 10);
    const curLessons = proctorTopicLessonsCache[proctorDraftTopicId] || [];
    const typeLabel = {
      mcq: "Trắc nghiệm 4 đáp án",
      true_false: "Trắc nghiệm Đúng / Sai",
      short_answer: "Trả lời ngắn",
      combined: "Đề tổng hợp 3 phần",
    };
    const defaultMins =
      proctorDraftQuizType === "mcq"
        ? proctorDraftMcqCount === 40
          ? 30
          : 15
        : proctorDraftQuizType === "combined"
        ? 50
        : 20;

    return `
      <div style="display:flex;flex-direction:column;gap:18px;">
        <!-- CARD 1: TẠO & MỞ PHÒNG KIỂM TRA LẤY ĐIỂM 4 TẦNG -->
        <div class="card" style="border:1.5px solid var(--primary-border);background:linear-gradient(135deg,#f0fdfa 0%,#ffffff 100%);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
            <div>
              <h3 class="card-title" style="margin:0 0 4px;color:#0f4c46;">🛡 Mở Phòng Kiểm tra lấy điểm (Chống gian lận 4 tầng)</h3>
              <p style="margin:0;font-size:0.83rem;color:var(--text-secondary);line-height:1.5;">
                Học sinh ôn tập tự do như bình thường; chỉ khi vào <strong>Phòng Kiểm tra lấy điểm</strong> mới kích hoạt đủ 4 tầng:
                <em>(1) Giám sát chuyển tab / ứng dụng / toàn màn hình · (2) Khóa 1 thiết bị &amp; khóa Lý thuyết · (3) Mã PIN + Chấm kín + Watermark SBD · (4) Nhật ký giám sát độ tin cậy</em>.
              </p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-proctor-reload" ${proctorLoading ? "disabled" : ""}>
              ${proctorLoading ? "Đang tải..." : "↻ Làm mới giám sát"}
            </button>
          </div>

          <form id="staff-create-graded-exam-form" style="padding:14px;border-radius:12px;background:#ffffff;border:1px solid var(--border);display:flex;flex-direction:column;gap:12px;">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
              <div class="form-group" style="margin:0;">
                <label>Chủ đề kiểm tra *</label>
                <select class="form-control form-control-sm" name="topic_id" id="ge-topic-select" required>
                  ${(topicsList.length ? topicsList : activeTopic ? [activeTopic] : [])
                    .map(
                      (t) =>
                        `<option value="${escapeHtml(t.id)}" ${proctorDraftTopicId === t.id ? "selected" : ""}>${escapeHtml(t.title)}</option>`
                    )
                    .join("")}
                </select>
              </div>
              <div class="form-group" style="margin:0;">
                <label>Dạng đề ôn tập *</label>
                <select class="form-control form-control-sm" name="quiz_type" id="ge-quiz-type">
                  <option value="mcq" ${proctorDraftQuizType === "mcq" ? "selected" : ""}>3.1 Trắc nghiệm 4 đáp án</option>
                  <option value="true_false" ${proctorDraftQuizType === "true_false" ? "selected" : ""}>3.2 Trắc nghiệm Đúng / Sai (4 câu)</option>
                  <option value="short_answer" ${proctorDraftQuizType === "short_answer" ? "selected" : ""}>3.3 Trả lời ngắn (10 câu)</option>
                  <option value="combined" ${proctorDraftQuizType === "combined" ? "selected" : ""}>3.4 Đề tổng hợp 3 phần (28 câu)</option>
                </select>
              </div>
              ${
                proctorDraftQuizType === "mcq"
                  ? `
                <div class="form-group" style="margin:0;">
                  <label>Phạm vi bài học (MCQ)</label>
                  <select class="form-control form-control-sm" name="lesson_id">
                    <option value="">Toàn chủ đề</option>
                    ${curLessons
                      .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`)
                      .join("")}
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label>Số câu MCQ</label>
                  <select class="form-control form-control-sm" name="mcq_count" id="ge-mcq-count">
                    <option value="20" ${proctorDraftMcqCount === 20 ? "selected" : ""}>20 câu (15 phút)</option>
                    <option value="40" ${proctorDraftMcqCount === 40 ? "selected" : ""}>40 câu (30 phút)</option>
                  </select>
                </div>
              `
                  : ""
              }
              <div class="form-group" style="margin:0;">
                <label>Tên phòng kiểm tra (để trống = tự đặt)</label>
                <input class="form-control form-control-sm" name="title" placeholder="VD: Kiểm tra 15 phút - Chủ đề 1 (Tiết 2)" />
              </div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">
              <div class="form-group" style="margin:0;">
                <label>Thời gian làm bài (phút)</label>
                <input type="number" min="3" max="180" class="form-control form-control-sm" name="duration_minutes" value="${defaultMins}" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Mã PIN 6 số (trống = tự sinh)</label>
                <input type="text" maxlength="10" class="form-control form-control-sm" name="access_pin" placeholder="Tự sinh 6 số ngẫu nhiên" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Tự động đóng phòng sau</label>
                <select class="form-control form-control-sm" name="window_minutes">
                  <option value="0">Mở cho đến khi GV đóng tay</option>
                  <option value="45">45 phút (1 tiết học)</option>
                  <option value="60">60 phút</option>
                  <option value="90">90 phút (2 tiết học)</option>
                  <option value="120">120 phút</option>
                </select>
              </div>
              <div class="form-group" style="margin:0;">
                <label>Số lần vi phạm tối đa</label>
                <input type="number" min="1" max="10" class="form-control form-control-sm" name="max_violations" value="3" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Tổng giây rời màn hình tối đa</label>
                <input type="number" min="5" max="300" class="form-control form-control-sm" name="max_away_seconds" value="15" />
              </div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);font-size:0.81rem;">
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="require_fullscreen" checked />
                <span><strong>Tầng 1:</strong> Bắt buộc Toàn màn hình (Desktop)</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="auto_submit_on_limit" checked />
                <span><strong>Tầng 1:</strong> Tự động thu bài khi vượt ngưỡng</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="lock_single_device" checked />
                <span><strong>Tầng 2:</strong> Khóa 1 thiết bị / trình duyệt duy nhất</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="lock_study_content" checked />
                <span><strong>Tầng 2:</strong> Khóa Lý thuyết &amp; HTKT khi đang thi</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="hide_answers_until_released" checked />
                <span><strong>Tầng 3:</strong> Chấm kín (Ẩn đáp án chờ GV mở)</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="enable_watermark" checked />
                <span><strong>Tầng 3:</strong> Phủ Watermark SBD &amp; Họ tên HS</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="show_score_immediately" checked />
                <span><strong>Tầng 3:</strong> Cho HS xem điểm ngay sau khi nộp</span>
              </label>
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;margin:0;">
                <input type="checkbox" name="use_pin" checked />
                <span><strong>Tầng 3:</strong> Yêu cầu nhập Mã PIN phòng thi</span>
              </label>
            </div>

            <div style="display:flex;justify-content:flex-end;">
              <button type="submit" class="btn btn-primary" ${proctorCreating ? "disabled" : ""}>
                ${proctorCreating ? "Đang tạo phòng..." : "🛡 MỞ PHÒNG KIỂM TRA LẤY ĐIỂM"}
              </button>
            </div>
          </form>
        </div>

        <!-- CARD 2: DANH SÁCH PHÒNG KIỂM TRA LẤY ĐIỂM -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">Danh sách Phòng Kiểm tra lấy điểm (${exams.length})</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Cung cấp <strong>Mã PIN 6 số</strong> cho lớp vào đúng tiết kiểm tra; bấm <strong>🔓 Công bố đáp án</strong> sau khi cả lớp nộp bài xong.
              </p>
            </div>
          </div>

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Phòng kiểm tra &amp; Phạm vi</th>
                  <th>Mã PIN</th>
                  <th>Quy chế 4 tầng</th>
                  <th>Tiến độ lớp</th>
                  <th>Trạng thái</th>
                  <th>Thao tác nhanh</th>
                </tr>
              </thead>
              <tbody>
                ${exams.length
                  ? exams
                      .map((ex) => {
                        const est = ex.stats || { in_progress: 0, submitted: 0, flagged: 0, warning: 0, valid: 0 };
                        return `
                          <tr style="${!ex.is_active ? "opacity:0.75;background:#f8fafc;" : ""}">
                            <td>
                              <div class="rt-stack">
                                <span class="rt-primary">${escapeHtml(ex.title)}</span>
                                <span class="rt-sub">${escapeHtml(ex.topic_title || ex.topic_id)} · ${escapeHtml(ex.lesson_label)} · ${escapeHtml(typeLabel[ex.quiz_type] || ex.quiz_type)} (${ex.duration_minutes}p)</span>
                                ${ex.closes_at ? `<span class="rt-sub">Đóng phòng: ${formatDateTimeVN(ex.closes_at)}</span>` : ""}
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              ${ex.access_pin
                                ? `<div style="display:flex;align-items:center;gap:6px;">
                                     <code style="font-size:0.98rem;font-weight:800;letter-spacing:0.12em;padding:4px 8px;border-radius:6px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;">${escapeHtml(ex.access_pin)}</code>
                                     <button type="button" class="btn btn-ghost btn-sm" data-copy-pin="${escapeHtml(ex.access_pin)}" title="Sao chép mã PIN" style="padding:3px 6px;">📋</button>
                                     <button type="button" class="btn btn-ghost btn-sm" data-regen-pin="${ex.id}" title="Đổi mã PIN 6 số mới" style="padding:3px 6px;">🔄</button>
                                   </div>`
                                : `<span style="color:var(--text-muted);font-size:0.78rem;">Không dùng PIN</span>`
                              }
                            </td>
                            <td style="font-size:0.75rem;line-height:1.5;">
                              <div>Tối đa <strong>${ex.max_violations}</strong> vi phạm · <strong>${ex.max_away_seconds}s</strong>${ex.auto_submit_on_limit ? " (tự thu bài)" : ""}</div>
                              <div style="color:var(--text-muted);">
                                ${[
                                  ex.require_fullscreen ? "Fullscreen" : "",
                                  ex.lock_single_device ? "1 thiết bị" : "",
                                  ex.lock_study_content ? "Khóa LT" : "",
                                  ex.enable_watermark ? "Watermark" : "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-primary">Đã nộp: <strong>${est.submitted}</strong>${est.in_progress ? ` · <span style="color:#0369a1;">Đang thi: ${est.in_progress}</span>` : ""}</span>
                                <span class="rt-sub">🟢 ${est.valid} · 🟡 ${est.warning} · 🔴 ${est.flagged}</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack" style="gap:4px;">
                                <span class="rt-num-badge ${ex.is_active ? "is-teal" : "is-slate"}">${ex.is_active ? "● Đang mở phòng" : "⏹ Đã đóng"}</span>
                                ${ex.hide_answers_until_released
                                  ? `<span class="rt-num-badge ${ex.answers_released ? "is-blue" : "is-amber"}">${ex.answers_released ? "🔓 Đã công bố đáp án" : "🔒 Đang ẩn đáp án"}</span>`
                                  : `<span class="rt-sub">Hiện đáp án ngay</span>`
                                }
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                ${ex.hide_answers_until_released
                                  ? `<button type="button" class="btn btn-sm ${ex.answers_released ? "btn-secondary" : "btn-primary"}" data-toggle-release="${ex.id}" data-next-release="${ex.answers_released ? "0" : "1"}">
                                       ${ex.answers_released ? "🔒 Ẩn lại ĐA" : "🔓 Công bố ĐA"}
                                     </button>`
                                  : ""
                                }
                                <button type="button" class="btn btn-sm btn-secondary" data-toggle-exam-active="${ex.id}" data-next-active="${ex.is_active ? "0" : "1"}">
                                  ${ex.is_active ? "⏹ Đóng phòng" : "▶ Mở lại"}
                                </button>
                                <button type="button" class="btn btn-sm btn-ghost" data-filter-by-exam="${ex.id}" title="Lọc nhật ký giám sát theo phòng này">🔍 Nhật ký</button>
                                <button type="button" class="btn btn-sm btn-ghost" data-delete-exam="${ex.id}" style="color:var(--red);" title="Xoá / Đóng phòng">🗑</button>
                              </div>
                            </td>
                          </tr>
                        `;
                      })
                      .join("")
                  : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có Phòng Kiểm tra lấy điểm nào. Hãy dùng biểu mẫu ở trên để mở phòng kiểm tra đầu tiên!</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>

        <!-- CARD 3 (TẦNG 4): NHẬT KÝ GIÁM SÁT CHỐNG GIAN LẬN & ĐỘ TIN CẬY BÀI LÀM -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">🚨 Tầng 4 — Nhật ký Giám sát Chống gian lận &amp; Độ tin cậy bài làm (${sessions.length})</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                Theo dõi trực tiếp số lần rời màn hình, chuyển trình duyệt/ứng dụng, tổng thời gian vắng mặt, đăng nhập đa thiết bị và tốc độ làm bài bất thường.
              </p>
            </div>
            <div class="rt-toolbar" style="flex-wrap:wrap;">
              <select id="proc-exam-filter" class="form-control form-control-sm" style="width:auto;max-width:230px;">
                <option value="">Tất cả phòng kiểm tra</option>
                ${exams.map((ex) => `<option value="${ex.id}" ${String(proctorExamFilter) === String(ex.id) ? "selected" : ""}>${escapeHtml(ex.title)}</option>`).join("")}
              </select>
              <select id="proc-class-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="">Tất cả lớp</option>
                ${classes.map((c) => `<option value="${escapeHtml(c)}" ${proctorClassFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
              </select>
              <select id="proc-integrity-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="" ${proctorIntegrityFilter === "" ? "selected" : ""}>Tất cả mức độ tin cậy</option>
                <option value="flagged" ${proctorIntegrityFilter === "flagged" ? "selected" : ""}>🔴 Nghi vấn / Tự thu bài</option>
                <option value="warning" ${proctorIntegrityFilter === "warning" ? "selected" : ""}>🟡 Cần lưu ý</option>
                <option value="valid" ${proctorIntegrityFilter === "valid" ? "selected" : ""}>🟢 Hợp lệ</option>
              </select>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-bottom:14px;">
            <div style="padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);text-align:center;">
              <div style="font-size:0.74rem;color:var(--text-muted);">Tổng lượt giám sát</div>
              <strong style="font-size:1.15rem;">${sm.total || 0}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;text-align:center;">
              <div style="font-size:0.74rem;color:#15803d;">🟢 Hợp lệ</div>
              <strong style="font-size:1.15rem;color:#15803d;">${sm.valid || 0}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;text-align:center;">
              <div style="font-size:0.74rem;color:#b45309;">🟡 Cần lưu ý</div>
              <strong style="font-size:1.15rem;color:#b45309;">${sm.warning || 0}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;text-align:center;">
              <div style="font-size:0.74rem;color:#b91c1c;">🔴 Nghi vấn / Tự thu bài</div>
              <strong style="font-size:1.15rem;color:#b91c1c;">${(sm.flagged || 0) + (sm.auto_submitted || 0)}</strong>
            </div>
          </div>

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Phòng kiểm tra</th>
                  <th>Điểm &amp; Thời gian</th>
                  <th>Vi phạm</th>
                  <th>Tổng rời trang</th>
                  <th>Độ tin cậy</th>
                  <th>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                ${sessPage.items.length
                  ? sessPage.items
                      .map((s) => {
                        const ist = s.integrity_status || "valid";
                        const badgeCls = ist === "valid" ? "is-teal" : ist === "warning" ? "is-amber" : "is-red";
                        const badgeIcon = ist === "valid" ? "🟢" : ist === "warning" ? "🟡" : ist === "auto_submitted" ? "⛔" : "🔴";
                        return `
                          <tr style="${ist === "flagged" || ist === "auto_submitted" ? "background:#fef2f2;" : ist === "warning" ? "background:#fffbeb;" : ""}">
                            <td>
                              <div class="rt-stack">
                                <span class="rt-primary">${escapeHtml(s.full_name)}</span>
                                <span class="rt-sub">${escapeHtml(s.class_name || "—")} · @${escapeHtml(s.username)}</span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-stack">
                                <span class="rt-truncate" style="max-width:220px;font-weight:600;" title="${escapeHtml(s.exam_title)}">${escapeHtml(s.exam_title)}</span>
                                <span class="rt-sub">${s.status === "in_progress" ? "⏳ Đang làm bài..." : formatDateTimeVN(s.submitted_at)}</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-primary">${s.status === "submitted" && s.score !== null && s.score !== undefined ? `${s.score} / ${s.max_score} đ` : "Đang thi"}</span>
                                <span class="rt-sub">${s.actual_duration_seconds ? formatDuration(s.actual_duration_seconds) : "—"}${s.speed_anomaly ? ` · <strong style="color:#b45309;">⚡ Quá nhanh</strong>` : ""}</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <span class="rt-num-badge ${s.violation_count >= s.max_violations ? "is-red" : s.violation_count > 0 ? "is-amber" : "is-slate"}">${s.violation_count} / ${s.max_violations} lần</span>
                            </td>
                            <td class="rt-nowrap">
                              <span class="rt-num-badge ${s.total_away_seconds >= s.max_away_seconds ? "is-red" : s.total_away_seconds > 0 ? "is-amber" : "is-slate"}">${s.total_away_seconds}s / ${s.max_away_seconds}s</span>
                            </td>
                            <td class="rt-nowrap">
                              <span class="rt-num-badge ${badgeCls}">${badgeIcon} ${escapeHtml(s.integrity_label || ist)}</span>
                              ${s.forced_submit_reason ? `<div class="rt-sub" style="color:#b91c1c;max-width:210px;white-space:normal;">${escapeHtml(s.forced_submit_reason)}</div>` : ""}
                            </td>
                            <td class="rt-nowrap">
                              <button type="button" class="btn btn-secondary btn-sm" data-open-proctor-tl="${escapeHtml(s.session_uid)}">🔍 Nhật ký</button>
                            </td>
                          </tr>
                        `;
                      })
                      .join("")
                  : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có dữ liệu giám sát cho bộ lọc hiện tại.</td></tr>`
                }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(sessPage, { unitLabel: "bài kiểm tra" })}
        </div>
      </div>
    `;
  }

  function renderProctorTimelineModal() {
    if (!proctorTimelineModal) return "";
    const d = proctorTimelineModal.data;
    const evs = d?.events || [];
    const ist = d?.integrity_status || "valid";
    const badgeCls = ist === "valid" ? "pill-green" : ist === "warning" ? "pill-amber" : "pill-red";
    return `
      <div class="analytics-modal-backdrop" id="proctor-tl-backdrop">
        <div class="analytics-modal-box" style="max-width:820px;" role="dialog" aria-modal="true">
          <div class="analytics-modal-head">
            <div>
              <h3 style="margin:0 0 3px;font-size:1.08rem;">🛡 Nhật ký Giám sát Chống gian lận${d ? ` — ${escapeHtml(d.full_name)}` : ""}</h3>
              ${d ? `<div style="font-size:0.82rem;color:var(--text-muted);">@${escapeHtml(d.username)} · Lớp ${escapeHtml(d.class_name || "—")} · ${escapeHtml(d.exam_title)}</div>` : ""}
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-close-proctor-tl">✕ Đóng</button>
          </div>
          <div class="analytics-modal-body">
            ${proctorTimelineModal.loading
              ? `<div style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải nhật ký sự kiện...</div>`
              : proctorTimelineModal.error
              ? `<div class="card" style="border-color:#fecaca;color:var(--red);">${escapeHtml(proctorTimelineModal.error)}</div>`
              : `
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:12px 14px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);margin-bottom:14px;">
                  <span class="pill ${badgeCls}">${escapeHtml(d.integrity_label)}</span>
                  <span class="pill pill-primary">Điểm: ${d.score !== null && d.score !== undefined ? `${d.score}/${d.max_score}` : "Đang làm"}</span>
                  <span class="pill pill-muted">Vi phạm: ${d.violation_count}/${d.max_violations} lần</span>
                  <span class="pill pill-muted">Tổng rời trang: ${d.total_away_seconds}s/${d.max_away_seconds}s</span>
                  <span class="pill pill-muted">Bắt đầu: ${formatDateTimeVN(d.started_at)}</span>
                  ${d.submitted_at ? `<span class="pill pill-muted">Nộp lúc: ${formatDateTimeVN(d.submitted_at)}</span>` : ""}
                </div>
                ${d.forced_submit_reason
                  ? `<div style="padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:0.84rem;margin-bottom:14px;">
                       <strong>⛔ Lý do hệ thống tự động thu bài:</strong> ${escapeHtml(d.forced_submit_reason)}
                     </div>`
                  : ""
                }
                ${evs.length
                  ? `
                    <div class="rt-table-wrap">
                      <table class="rt-table">
                        <thead>
                          <tr><th>STT</th><th>Mốc thời gian</th><th>Loại hành vi phát hiện</th><th>Rời trang</th><th>Chi tiết</th></tr>
                        </thead>
                        <tbody>
                          ${evs
                            .map(
                              (ev, i) => `
                              <tr>
                                <td class="rt-nowrap"><strong>#${i + 1}</strong></td>
                                <td class="rt-nowrap">${formatDateTimeVN(ev.created_at)}</td>
                                <td><span class="rt-num-badge ${ev.event_type === "multi_device" || ev.event_type === "auto_submitted" ? "is-red" : "is-amber"}">${escapeHtml(ev.event_label || ev.event_type)}</span></td>
                                <td class="rt-nowrap">${ev.away_seconds ? `<strong>${ev.away_seconds}s</strong>` : "—"}</td>
                                <td style="font-size:0.82rem;">${escapeHtml(ev.detail || "")}</td>
                              </tr>
                            `
                            )
                            .join("")}
                        </tbody>
                      </table>
                    </div>
                  `
                  : `<div style="padding:24px;text-align:center;color:#15803d;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;font-weight:600;">🟢 Không ghi nhận bất kỳ hành vi rời màn hình hay vi phạm nào trong suốt phiên làm bài này.</div>`
                }
              `
            }
          </div>
        </div>
      </div>
    `;
  }

  // ================== 6. CHỈ QUẢN TRỊ VIÊN: BÁO CÁO ĐỔI MẬT KHẨU CỦA GV & HS ==================
  function renderPasswordAlertsView() {
    const logs = overview.password_change_logs || [];
    const unreadCount = overview.stats?.unread_password_changes || 0;
    const logsPage = pgStore.paginate("pw_alerts", logs, 10);
    const reasonText = {
      first_login_setup: "Kích hoạt & đổi mật khẩu lần đầu",
      profile_change: "Đổi mật khẩu trong Hồ sơ",
      admin_reset: "Admin reset về mặc định (123456@)",
    };
    const reasonMeta = {
      first_login_setup: { label: "Kích hoạt lần đầu", cls: "is-teal" },
      profile_change: { label: "Đổi trong Hồ sơ", cls: "is-blue" },
      admin_reset: { label: "Admin reset MK", cls: "is-amber" },
    };

    return `
      <div class="card">
        <div class="rt-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 2px;">Báo cáo đổi mật khẩu từ Giáo viên &amp; Học sinh (${logs.length})</h3>
            <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
              Mọi lượt cập nhật mật khẩu mới của Giáo viên và Học sinh đều được tự động ghi nhận gửi về Quản trị viên.
            </p>
          </div>
          ${unreadCount > 0
        ? `<button type="button" class="btn btn-primary btn-sm" id="btn-mark-pw-read">✓ Đánh dấu đã xem tất cả (${unreadCount})</button>`
        : ""
      }
        </div>

        <div class="rt-table-wrap">
          <table class="rt-table">
            <thead>
              <tr>
                <th>Thành viên</th>
                <th>Vai trò</th>
                <th>Trường / Lớp</th>
                <th>SĐT</th>
                <th>Loại cập nhật</th>
                <th>Thời điểm</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              ${logsPage.items.length
        ? logsPage.items
          .map((l, idx) => {
            const avColor = AVATAR_PALETTE[(logsPage.startIndex + idx + (l.role === "teacher" ? 1 : 0)) % AVATAR_PALETTE.length];
            const rMeta = reasonMeta[l.reason] || { label: l.reason || "Cập nhật MK", cls: "is-slate" };
            const fullTime = formatDateTimeVN(l.changed_at);
            return `
                        <tr style="${!l.is_read ? "background:#fffbeb;" : ""}">
                          <td>
                            <div class="rt-user-cell">
                              <span class="rt-avatar" style="background:${avColor};">${escapeHtml(initialsOf(l.full_name || l.username))}</span>
                              <div class="rt-stack">
                                <span class="rt-primary" title="${escapeHtml(l.full_name)}">${escapeHtml(l.full_name)}</span>
                                <span class="rt-sub">@${escapeHtml(l.username)}</span>
                              </div>
                            </div>
                          </td>
                          <td class="rt-nowrap">
                            <span class="rt-num-badge ${l.role === "teacher" ? "is-teal" : "is-blue"}">
                              ${l.role === "teacher" ? "Giáo viên" : "Học sinh"}
                            </span>
                          </td>
                          <td>
                            <div class="rt-stack">
                              <span class="rt-truncate" title="${escapeHtml(l.school_name || "Chưa cập nhật")}">${escapeHtml(l.school_name || "—")}</span>
                              ${l.class_name ? `<span class="rt-sub">${escapeHtml(l.class_name)}</span>` : ""}
                            </div>
                          </td>
                          <td class="rt-nowrap">${escapeHtml(l.phone || "—")}</td>
                          <td class="rt-nowrap">
                            <span class="rt-num-badge ${rMeta.cls}" title="${escapeHtml(reasonText[l.reason] || l.reason)}">
                              ${escapeHtml(rMeta.label)}
                            </span>
                          </td>
                          <td class="rt-nowrap" title="${escapeHtml(fullTime)}">
                            <span class="rt-primary">${compactDateVN(l.changed_at)}</span>
                          </td>
                          <td class="rt-nowrap">
                            ${!l.is_read
                ? `<span class="rt-status is-pending"><span class="rt-status-dot"></span>Mới</span>`
                : `<span class="rt-status is-offline"><span class="rt-status-dot"></span>Đã xem</span>`
              }
                          </td>
                        </tr>
                      `;
          })
          .join("")
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có dữ liệu đổi mật khẩu nào.</td></tr>`
      }
            </tbody>
          </table>
        </div>
        ${renderAntdPagination(logsPage, { unitLabel: "thông báo" })}
      </div>
    `;
  }

  // ================== EVENT BINDINGS ==================
  async function resetUserById(userId, displayName, uname) {
    if (
      !window.confirm(
        `Xác nhận đặt lại mật khẩu của "${displayName}" (@${uname}) về mật khẩu mặc định 123456@?\nThành viên này sẽ cần đăng nhập lại bằng mật khẩu 123456@ và đổi mật khẩu mới.`
      )
    ) {
      return;
    }
    try {
      const res = await api.adminResetUserPassword(userId);
      showToast(res.message || "Đã đặt lại mật khẩu về 123456@.", "success");
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteUserById(userId, uname) {
    if (!window.confirm(`Xác nhận xoá tài khoản "${uname}" khỏi hệ thống?`)) return;
    try {
      const res = await api.adminDeleteUser(userId);
      showToast(res.message || "Đã xoá tài khoản.", "success");
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function toggleUserLockById(userId, uname, nextLocked) {
    const msg = nextLocked
      ? `Xác nhận KHÓA tài khoản "@${uname}"? Người dùng sẽ lập tức bị đăng xuất và không thể truy cập cho tới khi khôi phục.`
      : `Xác nhận MỞ KHÓA & KHÔI PHỤC tài khoản "@${uname}"?`;
    if (!window.confirm(msg)) return;
    try {
      const res = await api.adminSetUserLocked(userId, nextLocked);
      showToast(res.message || (nextLocked ? "Đã khóa tài khoản." : "Đã mở khóa tài khoản."), "success");
      await loadOverview(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function openEditUserRbacModal(u) {
    const modalRoot = document.getElementById("modal-root");
    if (!modalRoot || !u) return;
    const isPrimaryAdmin = String(u.username || "").toLowerCase() === "bachanhtu" || Number(u.id) === Number(currentUser?.id);
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="rbac-edit-backdrop">
        <div class="modal-dialog" style="max-width:520px;" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3 style="margin:0;font-size:1.05rem;">✏️ Chỉnh sửa &amp; Phân quyền — @${escapeHtml(u.username)}</h3>
            <button type="button" class="btn btn-ghost btn-sm" id="rbac-edit-close">✕</button>
          </div>
          <form id="rbac-edit-form" class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
            <div class="form-group" style="margin:0;">
              <label>Vai trò hệ thống (3 vai trò độc lập)</label>
              <select class="form-control" name="role" ${isPrimaryAdmin ? "disabled" : ""}>
                <option value="admin" ${u.role === "admin" ? "selected" : ""}>ADMIN — Quản trị viên</option>
                <option value="teacher" ${u.role === "teacher" ? "selected" : ""}>TEACHER — Giáo viên</option>
                <option value="student" ${u.role === "student" ? "selected" : ""}>STUDENT — Học sinh</option>
              </select>
              ${isPrimaryAdmin ? `<small style="color:var(--text-muted);">Không thể hạ quyền tài khoản quản trị đang dùng hoặc quản trị gốc.</small>` : ""}
            </div>
            <div class="form-group" style="margin:0;">
              <label>Họ và tên</label>
              <input class="form-control" name="full_name" required value="${escapeHtml(u.full_name || "")}" />
            </div>
            <div class="form-row-2">
              <div class="form-group" style="margin:0;">
                <label>Lớp / Tổ chuyên môn</label>
                <input class="form-control" name="class_name" value="${escapeHtml(u.class_name || "")}" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Số điện thoại</label>
                <input class="form-control" name="phone" value="${escapeHtml(u.phone || "")}" />
              </div>
            </div>
            <div class="form-row-2">
              <div class="form-group" style="margin:0;">
                <label>Trường</label>
                <input class="form-control" name="school_name" value="${escapeHtml(u.school_name || "")}" />
              </div>
              <div class="form-group" style="margin:0;">
                <label>Năm học (VD: 2026-2027)</label>
                <input class="form-control" name="school_year" placeholder="YYYY-YYYY" value="${escapeHtml(u.school_year || "")}" />
              </div>
            </div>
            <div class="form-group" style="margin:0;">
              <label>Email</label>
              <input type="email" class="form-control" name="email" value="${escapeHtml(u.email || "")}" />
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
              <button type="button" class="btn btn-secondary btn-sm" id="rbac-edit-cancel">Huỷ</button>
              <button type="submit" class="btn btn-primary btn-sm">Lưu thay đổi</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const close = () => { modalRoot.innerHTML = ""; };
    modalRoot.querySelector("#rbac-edit-close")?.addEventListener("click", close);
    modalRoot.querySelector("#rbac-edit-cancel")?.addEventListener("click", close);
    modalRoot.querySelector("#rbac-edit-backdrop")?.addEventListener("click", (ev) => {
      if (ev.target.id === "rbac-edit-backdrop") close();
    });
    modalRoot.querySelector("#rbac-edit-form")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        const res = await api.adminUpdateUser(u.id, {
          role: isPrimaryAdmin ? u.role : fd.get("role"),
          full_name: fd.get("full_name"),
          class_name: fd.get("class_name"),
          phone: fd.get("phone"),
          school_name: fd.get("school_name"),
          school_year: fd.get("school_year"),
          email: fd.get("email"),
        });
        showToast(res.message || "Đã cập nhật tài khoản.", "success");
        close();
        await loadOverview(true);
      } catch (err) {
        showToast(err.message || "Không thể cập nhật tài khoản.", "error");
      }
    });
  }

  function bindSubviewEvents() {
    // Khi đang ở thẻ Phòng Kiểm tra (được mount riêng trong #teacher-exam-rooms-mount),
    // không gắn bộ phân trang/sự kiện cũ lên container cha để tránh re-mount làm mất thẻ đang chọn.
    if (subtab === "proctoring") {
      container.querySelector("#btn-close-proctor-tl")?.addEventListener("click", () => {
        proctorTimelineModal = null;
        render();
      });
      container.querySelector("#proctor-tl-backdrop")?.addEventListener("click", (e) => {
        if (e.target.id === "proctor-tl-backdrop") {
          proctorTimelineModal = null;
          render();
        }
      });
      return;
    }

    // Gắn sự kiện phân trang chuẩn Ant Design cho toàn bộ các bảng đang hiển thị (kể cả trong Modal)
    bindAntdPaginationEvents(container, pgStore, (_key, prevScrollY) => {
      render();
      if (typeof window !== "undefined") {
        requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
      }
    });

    // ---- MEMBERS & PASSWORD ALERTS EVENTS ----
    if (subtab === "members") {
      container.querySelector("#admin-create-user-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await api.adminCreateUser({
            role: String(fd.get("role") || "student"),
            username: String(fd.get("username") || "").trim(),
            full_name: String(fd.get("full_name") || "").trim(),
            password: String(fd.get("password") || "").trim(),
            class_name: String(fd.get("class_name") || "").trim(),
          });
          showToast(res.message || "Đã tạo tài khoản mới!", "success");
          e.target.reset();
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      container.querySelector("#admin-role-filter")?.addEventListener("change", (e) => {
        memberRoleFilter = e.target.value;
        pgStore.resetPage("members_all_users");
        render();
      });

      container.querySelectorAll("[data-admin-user-menu]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const uid = btn.dataset.adminUserMenu;
          const allU = [...(overview.admins || []), ...(overview.teachers || []), ...(overview.students || [])];
          const u = allU.find((x) => String(x.id) === String(uid));
          if (!u) return;
          const isProtected = String(u.username || "").toLowerCase() === "bachanhtu" || Number(u.id) === Number(currentUser?.id);
          const items = [
            {
              label: "✏️ Sửa thông tin & Phân quyền",
              onClick: () => openEditUserRbacModal(u),
            },
          ];
          if (u.role === "student") {
            items.push({
              label: "📊 Xem báo cáo học tập",
              onClick: () => openStudentReportModal(u.id),
            });
          }
          if (!isProtected) {
            items.push(
              {
                label: u.is_locked ? "🔓 Mở khóa & Khôi phục" : "🔒 Khóa tài khoản",
                onClick: () => toggleUserLockById(u.id, u.username, !u.is_locked),
              },
              {
                label: "🔑 Reset mật khẩu (123456@)",
                onClick: () => resetUserById(u.id, u.full_name || u.username, u.username),
              },
              { divider: true },
              {
                label: "🗑 Xoá tài khoản",
                danger: true,
                onClick: () => deleteUserById(u.id, u.username),
              }
            );
          }
          openRowActionMenu(btn, items);
        });
      });

      container.querySelector("#admin-quick-reset-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const uname = String(fd.get("username") || "").trim().replace(/^@/, "");
        if (!uname) {
          showToast("Vui lòng nhập hoặc chọn tên đăng nhập thành viên cần reset mật khẩu.", "error");
          return;
        }
        if (
          !window.confirm(
            `Xác nhận đặt lại mật khẩu của tài khoản "@${uname}" về mật khẩu mặc định 123456@?`
          )
        ) {
          return;
        }
        try {
          const res = await api.adminResetPasswordByUsername(uname);
          showToast(res.message || "Đã đặt lại mật khẩu về 123456@.", "success");
          e.target.reset();
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      container.querySelector("#admin-add-teacher-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await api.adminAddTeacher(String(fd.get("username") || "").trim(), String(fd.get("password") || "123456@"));
          showToast(res.message || "Đã thêm Giáo viên mới!", "success");
          e.target.reset();
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      container.querySelector("#members-school-filter")?.addEventListener("change", (e) => {
        memberSchoolFilter = e.target.value;
        pgStore.resetPage("members_students");
        render();
      });

      container.querySelectorAll("[data-pick-school-pill]").forEach((btn) => {
        btn.addEventListener("click", () => {
          memberSchoolFilter = btn.dataset.pickSchoolPill || "";
          pgStore.resetPage("members_students");
          render();
        });
      });

      container.querySelector("#members-class-filter")?.addEventListener("change", (e) => {
        memberClassFilter = e.target.value;
        pgStore.resetPage("members_students");
        render();
      });

      container.querySelector("#members-search")?.addEventListener("input", (e) => {
        memberSearchFilter = e.target.value;
        pgStore.resetPages(["members_students", "members_all_users"]);
        render();
        const el = container.querySelector("#members-search");
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });

      container.querySelectorAll("[data-teacher-menu]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const tid = btn.dataset.teacherMenu;
          const t = (overview.teachers || []).find((x) => String(x.id) === String(tid));
          if (!t) return;
          openRowActionMenu(btn, [
            {
              label: "✏️ Sửa thông tin & Phân quyền",
              onClick: () => openEditUserRbacModal(t),
            },
            {
              label: t.is_locked ? "🔓 Mở khóa & Khôi phục" : "🔒 Khóa tài khoản",
              onClick: () => toggleUserLockById(t.id, t.username, !t.is_locked),
            },
            {
              label: "🔑 Reset mật khẩu (123456@)",
              onClick: () => resetUserById(t.id, t.full_name || t.username, t.username),
            },
            { divider: true },
            {
              label: "🗑 Xoá giáo viên",
              danger: true,
              onClick: () => deleteUserById(t.id, t.username),
            },
          ]);
        });
      });

      container.querySelectorAll("[data-student-menu]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const sid = btn.dataset.studentMenu;
          const s = (overview.students || []).find((x) => String(x.id) === String(sid));
          if (!s) return;
          const items = [
            {
              label: "📊 Xem báo cáo học tập",
              onClick: () => openStudentReportModal(s.id),
            },
          ];
          if (isAdmin) {
            items.push(
              {
                label: "✏️ Sửa thông tin & Phân quyền",
                onClick: () => openEditUserRbacModal(s),
              },
              {
                label: s.is_locked ? "🔓 Mở khóa & Khôi phục" : "🔒 Khóa tài khoản",
                onClick: () => toggleUserLockById(s.id, s.username, !s.is_locked),
              },
              {
                label: "🔑 Reset mật khẩu (123456@)",
                onClick: () => resetUserById(s.id, s.full_name || s.username, s.username),
              },
              { divider: true },
              {
                label: "🗑 Xoá học sinh",
                danger: true,
                onClick: () => deleteUserById(s.id, s.username),
              }
            );
          }
          openRowActionMenu(btn, items);
        });
      });

      const manualTa = container.querySelector("#manual-students-input");
      const manualPreview = container.querySelector("#manual-students-preview");
      if (manualTa && manualPreview) {
        const updateManualPreview = () => {
          const parsed = parseManualStudentLines(manualTa.value);
          if (!parsed.length) {
            manualPreview.style.display = "none";
            manualPreview.innerHTML = "";
            return;
          }
          manualPreview.style.display = "block";
          const shown = parsed.slice(0, 6);
          manualPreview.innerHTML = `
            <div style="font-weight:700;color:var(--primary);margin-bottom:4px;">Xem trước tự động (${parsed.length} học sinh):</div>
            ${shown
              .map(
                (p) =>
                  `<div>• ID: <strong>${escapeHtml(p.username)}</strong>${p.full_name ? ` · ${escapeHtml(p.full_name)}` : ""}${p.class_name ? ` · Lớp <strong>${escapeHtml(p.class_name)}</strong>` : ""} · MK: <code>${escapeHtml(p.password)}</code></div>`
              )
              .join("")}
            ${parsed.length > shown.length ? `<div style="color:var(--text-muted);margin-top:2px;">... và ${parsed.length - shown.length} học sinh khác</div>` : ""}
          `;
        };
        manualTa.addEventListener("input", updateManualPreview);
      }

      container.querySelector("#btn-clear-import-res")?.addEventListener("click", () => {
        studentExcelResult = null;
        render();
      });

      container.querySelector("#staff-add-student-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const rawText = String(fd.get("students_text") || "");
        const parsedStudents = parseManualStudentLines(rawText);
        if (!parsedStudents.length) {
          showToast("Vui lòng nhập ít nhất 1 học sinh theo dạng: SBD, Họ và Tên.", "error");
          return;
        }
        try {
          const res = await api.staffAddStudents({
            students: parsedStudents,
          });
          studentExcelResult = res;
          showToast(res.message || "Đã tạo tài khoản học sinh!", "success");
          e.target.reset();
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      const executeExcelCommit = async (updateOnly = false) => {
        if (!studentExcelPreview) return;
        studentExcelLoading = true;
        render();
        try {
          const res = await api.staffImportStudentsExcel(
            studentExcelPreview.filename,
            studentExcelPreview.base64,
            {
              update_only: updateOnly,
              confirm_overwrite_usernames: Array.from(studentExcelConfirmConflicts),
            }
          );
          studentExcelResult = res;
          studentExcelPreview = null;
          studentExcelConfirmConflicts = new Set();
          studentExcelFilter = "all";
          showToast(res.message || "Đã xử lý dữ liệu học sinh từ Excel!", "success");
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          studentExcelLoading = false;
          render();
        }
      };

      container.querySelector("#btn-cancel-excel-preview")?.addEventListener("click", () => {
        studentExcelPreview = null;
        studentExcelConfirmConflicts = new Set();
        studentExcelFilter = "all";
        render();
      });

      container.querySelectorAll("[data-pv-filter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          studentExcelFilter = btn.dataset.pvFilter || "all";
          pgStore.resetPage("members_excel_preview");
          render();
        });
      });

      container.querySelector("#chk-confirm-all-conflicts")?.addEventListener("change", (e) => {
        const checked = Boolean(e.target.checked);
        studentExcelConfirmConflicts = new Set();
        if (checked && studentExcelPreview?.items) {
          studentExcelPreview.items
            .filter((it) => it.status === "conflict_school")
            .forEach((it) => studentExcelConfirmConflicts.add(String(it.username).toLowerCase()));
        }
        render();
      });

      container.querySelectorAll("[data-confirm-conflict]").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const uname = String(chk.dataset.confirmConflict || "").toLowerCase();
          if (e.target.checked) studentExcelConfirmConflicts.add(uname);
          else studentExcelConfirmConflicts.delete(uname);
          render();
        });
      });

      container.querySelector("#btn-apply-update-school")?.addEventListener("click", () => executeExcelCommit(true));
      container.querySelector("#btn-apply-full-import")?.addEventListener("click", () => executeExcelCommit(false));

      container.querySelector("#student-excel-input")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        studentExcelLoading = true;
        studentExcelResult = null;
        studentExcelPreview = null;
        studentExcelConfirmConflicts = new Set();
        studentExcelFilter = "all";
        render();
        try {
          const b64 = await fileToBase64(file);
          const pv = await api.staffPreviewStudentsExcel(file.name, b64);
          studentExcelPreview = { ...pv, base64: b64 };
          showToast(
            `Đã đối chiếu ${pv.summary?.total_rows || 0} dòng từ '${file.name}'. Vui lòng kiểm tra bảng xem trước và xác nhận!`,
            "info"
          );
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          studentExcelLoading = false;
          render();
        }
      });
    }

    if (subtab === "pw_alerts") {
      container.querySelector("#btn-mark-pw-read")?.addEventListener("click", async () => {
        try {
          await api.adminMarkPasswordAlertsRead();
          showToast("Đã đánh dấu tất cả báo cáo là đã xem.", "success");
          await loadOverview(true);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    }

    container.querySelector("#att-class-filter")?.addEventListener("change", (e) => {
      classFilter = e.target.value;
      pgStore.resetPages(["attendance_sessions", "attendance_logins", "scores_students", "scores_attempts"]);
      render();
    });
    container.querySelector("#rep-topic-filter")?.addEventListener("change", (e) => {
      reportTopicFilter = e.target.value;
      reportLessonFilter = "";
      pgStore.resetPages(["scores_attempts", "scores_high_error"]);
      render();
    });
    container.querySelector("#rep-lesson-filter")?.addEventListener("change", (e) => {
      reportLessonFilter = e.target.value;
      pgStore.resetPages(["scores_attempts", "scores_high_error"]);
      render();
    });
    container.querySelector("#rep-incomplete-only")?.addEventListener("change", (e) => {
      reportIncompleteOnly = Boolean(e.target.checked);
      pgStore.resetPage("scores_students");
      render();
    });
    container.querySelector("#rep-student-search")?.addEventListener("input", (e) => {
      reportStudentFilter = e.target.value;
      pgStore.resetPages(["scores_students", "scores_attempts"]);
      render();
      const el = container.querySelector("#rep-student-search");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
    container.querySelector("#att-search")?.addEventListener("input", (e) => {
      searchFilter = e.target.value;
      pgStore.resetPages(["attendance_sessions", "attendance_logins"]);
      render();
      const el = container.querySelector("#att-search");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    // ---- ANALYTICS REPORT MODAL EVENTS ----
    container.querySelectorAll("[data-score-student-menu]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sid = btn.dataset.scoreStudentMenu;
        const s = (overview.students || []).find((x) => String(x.id) === String(sid));
        if (!s) return;
        const items = [
          {
            label: "📊 Xem hồ sơ học tập chi tiết",
            onClick: () => openStudentReportModal(s.id),
          },
        ];
        if (isAdmin) {
          items.push({
            label: "🔑 Reset mật khẩu (123456@)",
            onClick: () => resetUserById(s.id, s.full_name || s.username, s.username),
          });
        }
        openRowActionMenu(btn, items);
      });
    });

    container.querySelectorAll("[data-attempt-menu]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const aid = btn.dataset.attemptMenu;
        const uid = btn.dataset.userId;
        const items = [
          {
            label: "🔍 Xem chi tiết từng câu",
            onClick: () => openAttemptDetailModal(aid, null),
          },
        ];
        if (uid) {
          items.push({
            label: "📊 Xem hồ sơ học sinh",
            onClick: () => openStudentReportModal(uid),
          });
        }
        openRowActionMenu(btn, items);
      });
    });

    container.querySelectorAll("[data-open-student-report]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openStudentReportModal(btn.dataset.openStudentReport);
      });
    });
    container.querySelectorAll("[data-open-attempt-detail]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openAttemptDetailModal(btn.dataset.openAttemptDetail, btn.dataset.fromStudent || null);
      });
    });
    container.querySelector("#btn-close-analytics-modal")?.addEventListener("click", () => {
      reportModal = null;
      render();
    });
    container.querySelector("#analytics-modal-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "analytics-modal-backdrop") {
        reportModal = null;
        render();
      }
    });
    container.querySelector("#btn-back-to-student-modal")?.addEventListener("click", (e) => {
      const sid = e.currentTarget.dataset.studentId;
      if (sid) openStudentReportModal(sid);
    });
    container.querySelectorAll("[data-modal-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (reportModal) {
          reportModal.tab = btn.dataset.modalTab;
          render();
        }
      });
    });

    // ---- EXAM MIXER EVENTS (WORD .DOCX & MATRIX 3x3) ----
    if (subtab === "exam_mixer") {
      container.querySelectorAll("[data-em-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          examMixerMode = btn.dataset.emMode || "word";
          onSubRouteChange?.({ subtab, contentSubMode, examMixerMode });
          if (examMixerMode === "matrix" && !examPool) {
            render();
            ensureExamPoolLoaded();
          } else {
            render();
          }
        });
      });

      if (examMixerMode === "word") {
        const syncWordConfig = () => {
          const s = container.querySelector("#wx-school");
          const p = container.querySelector("#wx-period");
          const y = container.querySelector("#wx-year");
          const sub = container.querySelector("#wx-subject");
          const dur = container.querySelector("#wx-duration");
          const cnt = container.querySelector("#wx-count");
          const cds = container.querySelector("#wx-codes");
          if (s) examConfig.school_name = s.value.trim();
          if (p) examConfig.exam_period = p.value.trim() || examConfig.exam_period;
          if (y) examConfig.school_year = y.value.trim() || examConfig.school_year;
          if (sub) examConfig.subject = sub.value.trim();
          if (dur) examConfig.duration_minutes = Math.max(5, Math.min(180, parseInt(dur.value || "45", 10) || 45));
          if (cnt) examConfig.exam_count = Math.max(1, Math.min(30, parseInt(cnt.value || "4", 10) || 4));
          if (cds) examConfig.exam_codes = cds.value.trim();
        };

        container.querySelector("#wx-count")?.addEventListener("change", (e) => {
          syncWordConfig();
          const newCount = Math.max(1, Math.min(30, parseInt(e.target.value || "4", 10) || 4));
          examConfig.exam_count = newCount;
          examConfig.exam_codes = buildDefault4DigitCodes(newCount, 1001);
          render();
        });

        container.querySelector("#btn-wx-sync-codes")?.addEventListener("click", () => {
          syncWordConfig();
          examConfig.exam_codes = buildDefault4DigitCodes(examConfig.exam_count, 1001);
          render();
        });

        container.querySelector("#btn-wx-rand-codes")?.addEventListener("click", () => {
          syncWordConfig();
          examConfig.exam_codes = buildRandom4DigitCodes(examConfig.exam_count);
          render();
        });

        container.querySelector("#btn-toggle-word-preview")?.addEventListener("click", () => {
          syncWordConfig();
          wordMixer.showPreview = !wordMixer.showPreview;
          render();
        });

        container.querySelector("#word-mixer-file-input")?.addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          syncWordConfig();
          wordMixer.file = file;
          wordMixer.loading = true;
          wordMixer.loadingSampleName = "";
          wordMixer.parsed = null;
          wordMixer.result = null;
          render();
          try {
            const res = await api.parseWordExamForMixer(file);
            wordMixer.parsed = res;
            showToast(
              `Đã phân tích xong "${file.name}": ${res.stats?.total_questions || 0} câu (${res.stats?.exam_format_label || ""}).`,
              "success"
            );
          } catch (err) {
            wordMixer.file = null;
            showToast(err.message, "error");
          } finally {
            e.target.value = "";
            wordMixer.loading = false;
            render();
          }
        });

        container.querySelectorAll("[data-load-sample-exam]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const fname = btn.dataset.loadSampleExam;
            if (!fname) return;
            syncWordConfig();
            wordMixer.loading = true;
            wordMixer.loadingSampleName = fname;
            wordMixer.parsed = null;
            wordMixer.result = null;
            render();
            try {
              const res = await api.loadExamMixerSample(fname);
              wordMixer.parsed = res;
              showToast(
                `Đã nạp đề mẫu "${fname}": ${res.stats?.total_questions || 0} câu (${res.stats?.exam_format_label || ""}).`,
                "success"
              );
            } catch (err) {
              showToast(err.message, "error");
            } finally {
              wordMixer.loading = false;
              wordMixer.loadingSampleName = "";
              render();
            }
          });
        });

        container.querySelector("#btn-generate-word-exam")?.addEventListener("click", async () => {
          syncWordConfig();
          if (!wordMixer.parsed?.content) {
            showToast("Vui lòng tải lên file Word (.docx) đề kiểm tra gốc trước.", "error");
            return;
          }
          wordMixer.generating = true;
          wordMixer.result = null;
          render();
          try {
            const res = await api.generateShuffledFromWord({
              content: wordMixer.parsed.content,
              exam_count: examConfig.exam_count,
              exam_codes: examConfig.exam_codes,
              school_name: examConfig.school_name,
              exam_period: examConfig.exam_period,
              school_year: examConfig.school_year,
              subject: examConfig.subject,
              duration_minutes: examConfig.duration_minutes,
            });
            wordMixer.result = { job_id: res.job_id, summary: res.summary };
            showToast(`Đã trộn thành công ${res.summary.exam_count} mã đề 4 số!`, "success");
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            wordMixer.generating = false;
            render();
          }
        });
      }
    }

    if (subtab === "exam_mixer" && examMixerMode === "matrix" && examPool) {
      container.querySelector("#ex-select-all")?.addEventListener("click", () => {
        examPool.forEach((tp) => (tp.lessons || []).forEach((ls) => selectedLessonIds.add(ls.id)));
        render();
      });
      container.querySelector("#ex-clear-all")?.addEventListener("click", () => {
        selectedLessonIds.clear();
        render();
      });
      container.querySelectorAll("[data-ex-topic]").forEach((cb) => {
        cb.addEventListener("change", () => {
          const tp = examPool.find((x) => x.id === cb.dataset.exTopic);
          if (!tp) return;
          (tp.lessons || []).forEach((ls) => {
            if (cb.checked) selectedLessonIds.add(ls.id);
            else selectedLessonIds.delete(ls.id);
          });
          render();
        });
      });
      container.querySelectorAll("[data-ex-lesson]").forEach((cb) => {
        cb.addEventListener("change", () => {
          if (cb.checked) selectedLessonIds.add(cb.dataset.exLesson);
          else selectedLessonIds.delete(cb.dataset.exLesson);
          render();
        });
      });

      container.querySelectorAll("[data-mx-kind]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const val = Math.max(0, parseInt(inp.value || "0", 10) || 0);
          matrix[inp.dataset.mxKind][inp.dataset.mxLv] = val;
          render();
        });
      });

      container.querySelector("#ex-preset-10")?.addEventListener("click", () => {
        const av = computeAvailablePool();
        const distribute = (kind, targets) => {
          // Phân bổ theo tỉ lệ đích nhưng không vượt quá số câu có sẵn
          const out = { nhan_biet: 0, thong_hieu: 0, van_dung: 0 };
          let rem = targets.nhan_biet + targets.thong_hieu + targets.van_dung;
          ["nhan_biet", "thong_hieu", "van_dung"].forEach((lv) => {
            const take = Math.min(targets[lv], av[kind][lv]);
            out[lv] = take;
            rem -= take;
          });
          // Bù vào các mức còn dư nếu thiếu ở một mức
          ["thong_hieu", "nhan_biet", "van_dung"].forEach((lv) => {
            if (rem <= 0) return;
            const room = Math.max(0, av[kind][lv] - out[lv]);
            const add = Math.min(rem, room);
            out[lv] += add;
            rem -= add;
          });
          return out;
        };
        matrix = {
          mcq: distribute("mcq", { nhan_biet: 8, thong_hieu: 6, van_dung: 4 }),
          true_false: distribute("true_false", { nhan_biet: 1, thong_hieu: 2, van_dung: 1 }),
          short_answer: distribute("short_answer", { nhan_biet: 1, thong_hieu: 2, van_dung: 3 }),
        };
        render();
        showToast("Đã điền gợi ý ma trận chuẩn 10 điểm theo nguồn câu hỏi đã chọn.", "success");
      });

      const syncConfig = () => {
        examConfig.exam_period = container.querySelector("#ex-title")?.value.trim() || examConfig.exam_period;
        examConfig.title = examConfig.exam_period;
        const sEl = container.querySelector("#ex-school");
        if (sEl) examConfig.school_name = sEl.value.trim();
        examConfig.school_year = container.querySelector("#ex-year")?.value.trim() || examConfig.school_year;
        const subEl = container.querySelector("#ex-subject");
        if (subEl) examConfig.subject = subEl.value.trim();
        examConfig.duration_minutes = Math.max(5, parseInt(container.querySelector("#ex-duration")?.value || "45", 10) || 45);
        examConfig.exam_count = Math.max(1, Math.min(30, parseInt(container.querySelector("#ex-count")?.value || "4", 10) || 4));
        examConfig.exam_codes = container.querySelector("#ex-codes")?.value || "";
      };

      container.querySelector("#btn-generate-exam")?.addEventListener("click", async () => {
        syncConfig();
        if (selectedLessonIds.size === 0) {
          showToast("Vui lòng chọn ít nhất 1 bài học ở Bước 1.", "error");
          return;
        }
        examGenerating = true;
        examResult = null;
        render();
        try {
          const res = await api.adminGenerateExam({
            selected_lesson_ids: Array.from(selectedLessonIds),
            matrix,
            exam_count: examConfig.exam_count,
            exam_codes: examConfig.exam_codes,
            title: examConfig.exam_period,
            exam_period: examConfig.exam_period,
            school_name: examConfig.school_name,
            school_year: examConfig.school_year,
            subject: examConfig.subject,
            duration_minutes: examConfig.duration_minutes,
          });
          examResult = { job_id: res.job_id, summary: res.summary };
          showToast(`Đã trộn thành công ${res.summary.exam_count} mã đề!`, "success");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          examGenerating = false;
          render();
        }
      });
    }

    // ---- CONTENT STUDIO EVENTS ----
    if (subtab === "content") {
      container.querySelectorAll("[data-csub]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stopInteractiveStudioTimers();
          cleanupAdminTheoryEditor();
          contentSubMode = btn.dataset.csub;
          clientCache.setTeacherData({ contentSubMode });
          onSubRouteChange?.({ subtab, contentSubMode, examMixerMode });
          render();
        });
      });

      container.querySelectorAll("[data-addq-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          addQuestionMode = btn.dataset.addqMode === "manual" ? "manual" : "file";
          render();
        });
      });

      container.querySelector("#bq-default-lesson")?.addEventListener("change", (e) => {
        bulkQDraft.lessonId = e.target.value;
        if (bulkQDraft.parsed?.questions) {
          const lsObj = (activeTopic.lessons || []).find((l) => l.id === bulkQDraft.lessonId);
          const lnum = lsObj ? lsObj.number : "";
          getBulkQFlatItems().forEach(({ q }) => {
            q.lesson_id = bulkQDraft.lessonId;
            q.lesson = lnum;
          });
        }
        render();
      });

      container.querySelector("#bq-default-level")?.addEventListener("change", (e) => {
        bulkQDraft.defaultLevel = e.target.value || "thong_hieu";
        render();
      });

      container.querySelector("#bulk-q-file-input")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        bulkQDraft.file = file;
        bulkQDraft.loading = true;
        bulkQDraft.parsed = null;
        bulkQDraft.pdfReport = null;
        bulkQDraft.filter = "all";
        bulkQDraft.selectedIds = new Set();
        render();
        try {
          const txtEl = container.querySelector("#bulk-q-upload-text");
          const barEl = container.querySelector("#bulk-q-upload-bar");
          let uploadFile = file;
          if (/\.docx$/i.test(file.name)) {
            const slimRes = await slimDocxFile(file, (msg) => {
              if (txtEl) txtEl.textContent = msg;
              if (barEl) barEl.style.width = "12%";
            });
            uploadFile = slimRes.file || file;
          }
          const res = await api.parseReviewQuestionsFile(activeTopic.id, uploadFile, {
            lesson_id: bulkQDraft.lessonId,
            cognitive_level: bulkQDraft.defaultLevel,
            onProgress: (p) => {
              if (p.phase === "uploading") {
                if (txtEl) txtEl.textContent = `Đang tải file lên: ${p.percent}%...`;
                if (barEl) barEl.style.width = `${Math.max(12, p.percent)}%`;
              } else {
                if (txtEl) txtEl.textContent = "Đã tải lên 100% — Đang nhận diện câu hỏi, đáp án & gợi ý lời giải...";
                if (barEl) barEl.style.width = "100%";
              }
            },
          });
          bulkQDraft.parsed = res;
          const allItems = getBulkQFlatItems();
          bulkQDraft.selectedIds = new Set(allItems.map((it) => it.q.id));
          pgStore.resetPage("bulk_q_preview");
          const tot = res.stats?.total_questions || allItems.length;
          if (tot > 0) {
            showToast(
              `Đã nhận diện ${tot} câu hỏi từ "${file.name}" (${res.stats?.total_keyed || 0} câu đã có sẵn đáp án). Vui lòng xem trước & bấm Lưu!`,
              "success"
            );
          } else {
            showToast("Chưa nhận diện được câu hỏi nào trong file. Vui lòng kiểm tra định dạng Câu 1., A. B. C. D.", "error");
          }
        } catch (err) {
          bulkQDraft.file = null;
          showToast(err.message || "Không thể đọc file câu hỏi.", "error");
        } finally {
          e.target.value = "";
          bulkQDraft.loading = false;
          render();
        }
      });

      container.querySelector("#bulk-q-answer-pdf-input")?.addEventListener("change", async (e) => {
        const pdfFile = e.target.files?.[0];
        if (!pdfFile || !bulkQDraft.parsed?.questions) return;
        bulkQDraft.applyingPdf = true;
        render();
        try {
          const b64 = await fileToBase64(pdfFile);
          const res = await api.applyAnswerPdfToDraftTopic({
            topic: {
              id: activeTopic.id,
              title: activeTopic.title,
              lessons: activeTopic.lessons || [],
              review: bulkQDraft.parsed.questions,
            },
            pdf_filename: pdfFile.name,
            pdf_base64: b64,
          });
          if (res?.topic?.review) {
            bulkQDraft.parsed.questions = res.topic.review;
          }
          bulkQDraft.pdfReport = res.report || null;
          showToast(res.message || "Đã đối chiếu đáp án từ file PDF!", "success");
        } catch (err) {
          showToast(err.message || "Không thể đối chiếu PDF Đáp án.", "error");
        } finally {
          e.target.value = "";
          bulkQDraft.applyingPdf = false;
          render();
        }
      });

      container.querySelector("#btn-reset-bulk-q")?.addEventListener("click", () => {
        bulkQDraft.file = null;
        bulkQDraft.parsed = null;
        bulkQDraft.pdfReport = null;
        bulkQDraft.filter = "all";
        bulkQDraft.selectedIds = new Set();
        render();
      });

      container.querySelectorAll("[data-bq-filter]").forEach((btn) => {
        btn.addEventListener("click", () => {
          bulkQDraft.filter = btn.dataset.bqFilter || "all";
          pgStore.resetPage("bulk_q_preview");
          render();
        });
      });

      container.querySelector("#chk-bq-select-all")?.addEventListener("change", (e) => {
        const checked = Boolean(e.target.checked);
        bulkQDraft.selectedIds = checked ? new Set(getBulkQFlatItems().map((it) => it.q.id)) : new Set();
        render();
      });

      container.querySelectorAll("[data-bq-check]").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          const qid = chk.dataset.bqCheck;
          if (e.target.checked) bulkQDraft.selectedIds.add(qid);
          else bulkQDraft.selectedIds.delete(qid);
          render();
        });
      });

      const findBulkQById = (qid) => getBulkQFlatItems().find((it) => it.q.id === qid) || null;

      container.querySelectorAll("[data-bq-lesson]").forEach((sel) => {
        sel.addEventListener("change", () => {
          const hit = findBulkQById(sel.dataset.bqLesson);
          if (!hit) return;
          const lsObj = (activeTopic.lessons || []).find((l) => l.id === sel.value);
          hit.q.lesson_id = sel.value;
          hit.q.lesson = lsObj ? lsObj.number : "";
        });
      });

      container.querySelectorAll("[data-bq-level]").forEach((sel) => {
        sel.addEventListener("change", () => {
          const hit = findBulkQById(sel.dataset.bqLevel);
          if (hit) hit.q.cognitive_level = sel.value || "thong_hieu";
        });
      });

      container.querySelectorAll("[data-bq-mcq-ans]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = findBulkQById(btn.dataset.bqMcqAns);
          if (!hit) return;
          hit.q.correct_index = Number(btn.dataset.bqOpt);
          hit.q.answer_key_ready = true;
          render();
        });
      });

      container.querySelectorAll("[data-bq-tf-ans]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = findBulkQById(btn.dataset.bqTfAns);
          if (!hit) return;
          const si = Number(btn.dataset.bqSi);
          const val = btn.dataset.bqVal === "true";
          if (hit.q.statements && hit.q.statements[si]) {
            hit.q.statements[si].answer = val;
            hit.q.answer_key_ready = hit.q.statements.every((s) => s.answer !== null && s.answer !== undefined);
          }
          render();
        });
      });

      container.querySelectorAll("[data-bq-sa-ans]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const hit = findBulkQById(inp.dataset.bqSaAns);
          if (!hit) return;
          const val = String(inp.value || "").trim().replace(/\./g, ",").slice(0, 6);
          hit.q.accepted_answers = val ? [val] : [];
          hit.q.answer_key_ready = Boolean(val);
        });
      });

      container.querySelectorAll("[data-bq-exp]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const hit = findBulkQById(inp.dataset.bqExp);
          if (hit) hit.q.explanation = inp.value;
        });
      });

      container.querySelector("#btn-commit-bulk-q")?.addEventListener("click", async () => {
        if (!bulkQDraft.parsed?.questions || bulkQDraft.saving) return;
        const qs = bulkQDraft.parsed.questions;
        const bundle = {
          mcq: (qs.mcq || []).filter((q) => bulkQDraft.selectedIds.has(q.id)),
          true_false: (qs.true_false || []).filter((q) => bulkQDraft.selectedIds.has(q.id)),
          short_answer: (qs.short_answer || []).filter((q) => bulkQDraft.selectedIds.has(q.id)),
        };
        const totalSel = bundle.mcq.length + bundle.true_false.length + bundle.short_answer.length;
        if (totalSel === 0) {
          showToast("Vui lòng chọn ít nhất 1 câu hỏi để lưu vào ngân hàng.", "error");
          return;
        }
        bulkQDraft.saving = true;
        render();
        try {
          const res = await api.bulkAddReviewQuestions(activeTopic.id, {
            questions: bundle,
            lesson_id: bulkQDraft.lessonId,
          });
          activeTopic = res.topic;
          onTopicUpdated(res.topic);
          examPool = null;
          clientCache.setTeacherData({ examPool: null });
          bulkQDraft.file = null;
          bulkQDraft.parsed = null;
          bulkQDraft.pdfReport = null;
          bulkQDraft.selectedIds = new Set();
          showToast(res.message || `Đã thêm ${totalSel} câu hỏi mới vào ngân hàng!`, "success");
        } catch (err) {
          showToast(err.message || "Không thể lưu danh sách câu hỏi.", "error");
        } finally {
          bulkQDraft.saving = false;
          render();
        }
      });

      container.querySelector("#admin-new-qtype")?.addEventListener("change", (e) => {
        newQuestionType = e.target.value;
        render();
      });

      container.querySelector("#admin-add-question-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const lessonId = fd.get("lesson_id");
        const lsObj = (activeTopic.lessons || []).find((l) => l.id === lessonId);
        const qType = fd.get("q_type");
        const level = fd.get("cognitive_level") || "thong_hieu";
        const qText = String(fd.get("question") || "").trim();
        const explanation = String(fd.get("explanation") || "").trim();
        const uid = `${activeTopic.id}-${qType}-${Date.now()}`;

        activeTopic.review = activeTopic.review || { mcq: [], true_false: [], short_answer: [] };
        if (qType === "mcq") {
          activeTopic.review.mcq.unshift({
            id: uid,
            lesson_id: lessonId,
            lesson: lsObj ? lsObj.number : "",
            cognitive_level: level,
            question: qText,
            options: [fd.get("opt_a"), fd.get("opt_b"), fd.get("opt_c"), fd.get("opt_d")].map((x) => String(x || "").trim()),
            correct_index: Number(fd.get("correct_index") || 0),
            answer_key_ready: true,
            explanation,
          });
        } else if (qType === "true_false") {
          activeTopic.review.true_false.unshift({
            id: uid,
            lesson_id: lessonId,
            lesson: lsObj ? lsObj.number : "",
            cognitive_level: level,
            stem: qText,
            statements: ["a", "b", "c", "d"].map((k) => ({
              key: k,
              text: String(fd.get(`tf_${k}`) || "").trim(),
              answer: fd.get(`tf_${k}_ans`) === "true",
              explanation: "",
            })),
            answer_key_ready: true,
            explanation,
          });
        } else {
          const saAns = String(fd.get("sa_answer") || "").trim().replace(/\./g, ",").slice(0, 4);
          activeTopic.review.short_answer.unshift({
            id: uid,
            lesson_id: lessonId,
            lesson: lsObj ? lsObj.number : "",
            cognitive_level: level,
            question: qText,
            accepted_answers: [saAns],
            answer_key_ready: Boolean(saAns),
            explanation,
          });
        }

        try {
          const res = await api.updateTopic(activeTopic.id, activeTopic);
          activeTopic = res.topic;
          onTopicUpdated(res.topic);
          examPool = null; // Force refresh pool next time
          clientCache.setTeacherData({ examPool: null });
          e.target.reset();
          showToast("Đã thêm câu hỏi mới vào ngân hàng!", "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      const addQFormEl = container.querySelector("#admin-add-question-form");
      const addQBmtHost = container.querySelector("#admin-addq-bmt-host");
      if (addQFormEl && addQBmtHost) {
        let lastAddQField = addQFormEl.querySelector("#admin-addq-question-ta");
        addQFormEl.querySelectorAll("textarea, input[type='text']").forEach((el) => {
          el.addEventListener("focus", () => {
            lastAddQField = el;
          });
        });
        const qTa = addQFormEl.querySelector("#admin-addq-question-ta");
        const qPrevWrap = addQFormEl.querySelector("#admin-addq-preview-wrap");
        const qPrev = addQFormEl.querySelector("#admin-addq-preview");
        qTa?.addEventListener("input", () => {
          const val = qTa.value || "";
          if (qPrev && qPrevWrap) {
            const hasSpecial = /\\?(?:frac|sqrt)\s*\{|[\/^_×→↔]/.test(val);
            qPrevWrap.style.display = hasSpecial ? "" : "none";
            qPrev.innerHTML = formatBioHtml(val);
          }
        });
        mountBioMathToolbar(addQBmtHost, {
          initialTab: addQBioMathTab,
          compact: true,
          title: "🧬 Chèn Kiểu gene & Phân số toán học",
          onTabChange: (t) => {
            addQBioMathTab = t;
          },
          onInsert: (snippet) => {
            const target = lastAddQField && addQFormEl.contains(lastAddQField) ? lastAddQField : qTa;
            if (target) insertSnippetIntoField(target, snippet);
          },
          showToast,
        });
      }

      container.querySelector("#admin-edit-lesson-select")?.addEventListener("change", (e) => {
        cleanupAdminTheoryEditor();
        editLessonId = e.target.value;
        render();
      });

      const adminTheoryMount = container.querySelector("#admin-theory-pro-mount");
      if (adminTheoryMount && contentSubMode === "edit_lesson") {
        cleanupAdminTheoryEditor();
        const isNew = editLessonId === "__new__" || !(activeTopic.lessons || []).some((l) => l.id === editLessonId);
        unmountAdminTheoryEditor = mountInlineTheoryEditor(adminTheoryMount, {
          topic: activeTopic,
          lessonId: isNew ? "" : editLessonId,
          isNewLesson: isNew,
          embedMode: true,
          showToast,
          onAutoSaved: (savedTopic) => {
            activeTopic = savedTopic;
            onTopicUpdated(savedTopic);
            examPool = null;
            clientCache.setTeacherData({ examPool: null });
          },
          onSaved: (savedTopic, _updatedAt, savedLessonId) => {
            activeTopic = savedTopic;
            onTopicUpdated(savedTopic);
            examPool = null;
            clientCache.setTeacherData({ examPool: null });
            if (savedLessonId && isNew) {
              editLessonId = savedLessonId;
              render();
            }
          },
        });
      }

      container.querySelector("#admin-edit-ks-select")?.addEventListener("change", (e) => {
        cleanupAdminTheoryEditor();
        editKsUnitIdx = e.target.value;
        render();
      });

      const adminKsMount = container.querySelector("#admin-ks-pro-mount");
      if (adminKsMount && contentSubMode === "edit_knowledge") {
        cleanupAdminTheoryEditor();
        const ksUnits = Array.isArray(activeTopic.knowledge_system?.units) ? activeTopic.knowledge_system.units : [];
        const parsedIdx = Number(editKsUnitIdx);
        const isNewKs = editKsUnitIdx === "__new__" || Number.isNaN(parsedIdx) || !ksUnits[parsedIdx];
        unmountAdminTheoryEditor = mountKnowledgeUnitEditor(adminKsMount, {
          topic: activeTopic,
          unitIdx: isNewKs ? 0 : parsedIdx,
          isNewUnit: isNewKs,
          embedMode: true,
          showToast,
          onAutoSaved: (savedTopic) => {
            activeTopic = savedTopic;
            onTopicUpdated(savedTopic);
            examPool = null;
            clientCache.setTeacherData({ examPool: null });
          },
          onSaved: (savedTopic, _updatedAt, savedIdx) => {
            activeTopic = savedTopic;
            onTopicUpdated(savedTopic);
            examPool = null;
            clientCache.setTeacherData({ examPool: null });
            if (typeof savedIdx === "number" && savedIdx >= 0 && isNewKs) {
              editKsUnitIdx = String(savedIdx);
              render();
            }
          },
        });
      }

      container.querySelector("#btn-clear-cache")?.addEventListener("click", async () => {
        cacheClearing = true;
        render();
        try {
          const res = await api.cacheClear();
          cacheInfo = res.cache || cacheInfo;
          examPool = null;
          clientCache.invalidateTopic("");
          clientCache.setTeacherData({ cacheInfo, examPool: null });
          showToast(res.message || "Đã làm mới toàn bộ Cache!", "success");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          cacheClearing = false;
          render();
        }
      });

      const syncNewTopicMeta = () => {
        const ordVal = parseInt(container.querySelector("#new-topic-order")?.value || "", 10);
        if (!Number.isNaN(ordVal) && ordVal > 0) newTopicDraft.order_index = ordVal;
        const titleEl = container.querySelector("#new-topic-title");
        if (titleEl) newTopicDraft.title = titleEl.value.trim();
        const subEl = container.querySelector("#new-topic-subtitle");
        if (subEl) newTopicDraft.subtitle = subEl.value.trim();
      };

      const buildFinalDraftTopic = () => {
        syncNewTopicMeta();
        if (!newTopicDraft.preview?.extracted) return null;
        const cloned = JSON.parse(JSON.stringify(newTopicDraft.preview.extracted));
        cloned.order_index = newTopicDraft.order_index || cloned.order_index || 5;
        if (newTopicDraft.title) cloned.title = newTopicDraft.title;
        if (newTopicDraft.subtitle) cloned.subtitle = newTopicDraft.subtitle;
        return cloned;
      };

      const doPublishNewTopic = async (topicPayload) => {
        newTopicDraft.publishing = true;
        render();
        try {
          const res = await api.publishNewTopic({ topic: topicPayload });
          examPool = null;
          newTopicDraft.file = null;
          newTopicDraft.preview = null;
          newTopicDraft.title = "";
          newTopicDraft.subtitle = "";
          answerPdfReport = null;
          showToast(res.message || `Đã xuất bản "${res.topic.title}"!`, "success");
          await onTopicsReload(res.topic.id, { changedTopicId: res.topic.id });
        } catch (err) {
          showToast(err.message, "error");
          throw err;
        } finally {
          newTopicDraft.publishing = false;
          render();
        }
      };

      container.querySelector("#new-topic-file-input")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const prevDraftId = newTopicDraft.preview?.extracted?.id;
        if (prevDraftId) {
          api.cleanupDraftTopic(prevDraftId).catch(() => { });
        }
        syncNewTopicMeta();
        newTopicDraft.file = file;
        newTopicDraft.loading = true;
        newTopicDraft.preview = null;
        render();
        try {
          const txtEl = container.querySelector("#new-topic-upload-text");
          const barEl = container.querySelector("#new-topic-upload-bar");
          const slimRes = await slimDocxFile(file, (msg) => {
            if (txtEl) txtEl.textContent = msg;
            if (barEl) barEl.style.width = "10%";
          });
          const uploadFile = slimRes.file || file;
          const updateProgressUi = (p) => {
            if (p.phase === "uploading") {
              const mbDone = (p.loaded / (1024 * 1024)).toFixed(1);
              const mbTotal = (p.total / (1024 * 1024)).toFixed(1);
              if (txtEl) txtEl.textContent = `Đang tải file lên: ${p.percent}% (${mbDone} / ${mbTotal} MB)...`;
              if (barEl) barEl.style.width = `${Math.max(10, p.percent)}%`;
            } else {
              if (txtEl) txtEl.textContent = "Đã tải lên 100% — Máy chủ đang trích xuất bài học, hình ảnh & câu hỏi...";
              if (barEl) barEl.style.width = "100%";
            }
          };
          const res = await api.previewNewTopicFile(uploadFile, {
            order_index: newTopicDraft.order_index,
            title: newTopicDraft.title,
            subtitle: newTopicDraft.subtitle,
            onProgress: updateProgressUi,
          });
          newTopicDraft.preview = res.preview;
          answerPdfReport = res.preview?.answer_pdf_report || null;
          newTopicDraft.order_index = res.order_index || newTopicDraft.order_index;
          if (!newTopicDraft.title && res.preview?.extracted?.title) {
            newTopicDraft.title = res.preview.extracted.title;
          }
          if (!newTopicDraft.subtitle && res.preview?.extracted?.subtitle) {
            newTopicDraft.subtitle = res.preview.extracted.subtitle;
          }
          showToast(`Đã trích xuất xong "${file.name}". Bấm "Xem trước" hoặc "Cập nhật & Đẩy lên dữ liệu"!`, "success");
        } catch (err) {
          newTopicDraft.file = null;
          showToast(err.message, "error");
        } finally {
          e.target.value = "";
          newTopicDraft.loading = false;
          render();
        }
      });

      container.querySelector("#btn-preview-new-topic")?.addEventListener("click", () => {
        const topicPayload = buildFinalDraftTopic();
        if (!topicPayload) return;
        openTopicPreviewModal(topicPayload, {
          publishLabel: "Cập nhật & Đẩy lên dữ liệu",
          onPublish: doPublishNewTopic,
        });
      });

      container.querySelector("#new-topic-answer-pdf-input")?.addEventListener("change", async (e) => {
        const pdfFile = e.target.files?.[0];
        if (!pdfFile || !newTopicDraft.preview?.extracted) return;
        answerPdfApplying = true;
        render();
        try {
          const b64 = await fileToBase64(pdfFile);
          const res = await api.applyAnswerPdfToDraftTopic({
            topic: newTopicDraft.preview.extracted,
            pdf_filename: pdfFile.name,
            pdf_base64: b64,
          });
          if (res.topic) {
            newTopicDraft.preview.extracted = res.topic;
          }
          if (res.keyed_counts && newTopicDraft.preview.stats) {
            newTopicDraft.preview.stats.mcq_keyed = res.keyed_counts.mcq_keyed;
            newTopicDraft.preview.stats.true_false_keyed = res.keyed_counts.true_false_keyed;
            newTopicDraft.preview.stats.short_answer_keyed = res.keyed_counts.short_answer_keyed;
          }
          answerPdfReport = res.report || null;
          showToast(res.message || "Đã đối chiếu đáp án từ file PDF!", "success");
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          e.target.value = "";
          answerPdfApplying = false;
          render();
        }
      });

      container.querySelector("#btn-publish-new-topic")?.addEventListener("click", async () => {
        const topicPayload = buildFinalDraftTopic();
        if (!topicPayload) return;
        await doPublishNewTopic(topicPayload);
      });

      container.querySelector("#btn-reset-new-topic")?.addEventListener("click", () => {
        const draftId = newTopicDraft.preview?.extracted?.id;
        if (draftId) {
          api.cleanupDraftTopic(draftId).catch(() => { });
        }
        newTopicDraft.file = null;
        newTopicDraft.preview = null;
        newTopicDraft.title = "";
        newTopicDraft.subtitle = "";
        answerPdfReport = null;
        render();
      });

      const triggerBannerPicker = (tid) => {
        if (!tid || uploadingBannerTopicId) return;
        pendingBannerTopicId = tid;
        const inp = container.querySelector("#topic-banner-file-input");
        if (inp) {
          inp.value = "";
          inp.click();
        }
      };

      const startEditTopicMeta = (tid) => {
        const tp = topicsList.find((x) => x.id === tid);
        if (!tp) return;
        editingTopicId = tp.id;
        editingTopicTitle = tp.title || "";
        editingTopicSubtitle = tp.subtitle || "";
        render();
        const inp = container.querySelector("#edit-topic-title-input");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      };

      const deleteTopicBannerById = async (tid, title) => {
        if (!tid || uploadingBannerTopicId) return;
        if (!window.confirm(`Xoá ảnh banner của "${title || tid}"?`)) return;
        uploadingBannerTopicId = tid;
        render();
        try {
          const res = await api.deleteTopicBanner(tid);
          clientCache.invalidateTopic(tid);
          clientCache.invalidateTeacherData();
          showToast(res.message || "Đã xoá ảnh banner.", "success");
          await onTopicsReload(activeTopic?.id || tid, { changedTopicId: tid });
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          uploadingBannerTopicId = "";
          render();
        }
      };

      const deleteTopicById = async (tid, title) => {
        if (!tid || deletingTopicId) return;
        if (topicsList.length <= 1) {
          showToast("Không thể xoá Chủ đề cuối cùng của hệ thống.", "error");
          return;
        }
        if (!window.confirm(`Xác nhận xoá "${title || tid}"?\nToàn bộ bài học và câu hỏi thuộc chủ đề này sẽ bị xoá khỏi hệ thống.`)) {
          return;
        }
        deletingTopicId = tid;
        render();
        try {
          const res = await api.deleteTopic(tid);
          examPool = null;
          clientCache.invalidateTopic(tid);
          clientCache.invalidateTeacherData();
          const remaining = topicsList.filter((x) => x.id !== tid);
          const nextTopicId = tid === activeTopic?.id ? remaining[0]?.id || "" : activeTopic?.id || remaining[0]?.id || "";
          showToast(res.message || `Đã xoá "${title}".`, "success");
          await onTopicsReload(nextTopicId, { deletedTopicId: tid });
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          deletingTopicId = "";
          render();
        }
      };

      container.querySelectorAll("[data-open-topic]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const tid = btn.dataset.openTopic;
          if (!tid) return;
          if (onSelectTopic) {
            await onSelectTopic(tid);
          }
        });
      });

      container.querySelectorAll("[data-pick-topic-banner]").forEach((btn) => {
        btn.addEventListener("click", () => {
          triggerBannerPicker(btn.dataset.pickTopicBanner);
        });
      });

      container.querySelector("#topic-banner-file-input")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        const tid = pendingBannerTopicId;
        pendingBannerTopicId = "";
        if (!file || !tid) return;
        if (!/\.(png|jpe?g|webp|gif)$/i.test(file.name || "") && !(file.type || "").startsWith("image/")) {
          showToast("Vui lòng chọn tệp hình ảnh (.png, .jpg, .webp, .gif).", "error");
          return;
        }
        if (file.size > 8 * 1024 * 1024) {
          showToast("Ảnh banner tối đa 8 MB.", "error");
          return;
        }
        uploadingBannerTopicId = tid;
        render();
        try {
          const res = await api.uploadTopicBanner(tid, file);
          clientCache.invalidateTopic(tid);
          clientCache.invalidateTeacherData();
          showToast(res.message || "Đã lưu ảnh banner cho Chủ đề!", "success");
          await onTopicsReload(activeTopic?.id || tid, { changedTopicId: tid });
        } catch (err) {
          showToast(err.message, "error");
        } finally {
          uploadingBannerTopicId = "";
          render();
        }
      });

      container.querySelectorAll("[data-topic-menu]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const tid = btn.dataset.topicMenu;
          const tp = topicsList.find((x) => x.id === tid);
          if (!tp) return;
          const items = [
            {
              label: "👁 Mở xem chủ đề",
              onClick: () => onSelectTopic && onSelectTopic(tp.id),
            },
            {
              label: tp.banner_image ? "🖼 Đổi ảnh banner (1 ảnh)" : "🖼 Thêm ảnh banner",
              onClick: () => triggerBannerPicker(tp.id),
            },
            {
              label: "✏️ Sửa tên & mô tả",
              onClick: () => startEditTopicMeta(tp.id),
            },
          ];
          if (tp.banner_image) {
            items.push({
              label: "🧹 Xoá ảnh banner",
              onClick: () => deleteTopicBannerById(tp.id, tp.title),
            });
          }
          if (topicsList.length > 1) {
            items.push(
              { divider: true },
              {
                label: deletingTopicId === tp.id ? "Đang xoá..." : "🗑 Xoá chủ đề",
                danger: true,
                onClick: () => deleteTopicById(tp.id, tp.title),
              }
            );
          }
          openRowActionMenu(btn, items);
        });
      });

      container.querySelector("[data-cancel-topic-meta]")?.addEventListener("click", () => {
        editingTopicId = "";
        editingTopicTitle = "";
        editingTopicSubtitle = "";
        render();
      });

      container.querySelectorAll("[data-save-topic-meta]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const tid = btn.dataset.saveTopicMeta;
          const newTitle = (container.querySelector("#edit-topic-title-input")?.value || "").trim();
          const newSubtitle = (container.querySelector("#edit-topic-subtitle-input")?.value || "").trim();
          if (!newTitle) {
            showToast("Vui lòng nhập tên Chủ đề.", "error");
            return;
          }
          savingTopicMetaId = tid;
          render();
          try {
            const res = await api.updateTopicMeta(tid, { title: newTitle, subtitle: newSubtitle });
            clientCache.invalidateTopic(tid);
            clientCache.invalidateTeacherData();
            editingTopicId = "";
            editingTopicTitle = "";
            editingTopicSubtitle = "";
            showToast(res.message || `Đã đổi tên Chủ đề thành "${newTitle}".`, "success");
            await onTopicsReload(activeTopic?.id || tid);
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            savingTopicMetaId = "";
            render();
          }
        });
      });

      container.querySelector("#btn-create-empty-topic")?.addEventListener("click", async () => {
        syncNewTopicMeta();
        if (!newTopicDraft.title) {
          showToast("Vui lòng nhập Tên Chủ đề trước khi tạo Chủ đề trống.", "error");
          return;
        }
        try {
          const res = await api.createTopic({
            title: newTopicDraft.title,
            subtitle: newTopicDraft.subtitle,
            order_index: newTopicDraft.order_index || 5,
          });
          examPool = null;
          newTopicDraft.title = "";
          newTopicDraft.subtitle = "";
          showToast(`Đã tạo chủ đề "${res.topic.title}"!`, "success");
          await onTopicsReload(res.topic.id, { changedTopicId: res.topic.id });
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      if (contentSubMode === "interactive_ppt") {
        mountInteractiveLectureStudio(container.querySelector("#teacher-interactive-ppt-mount"), {
          activeTopic,
          topicsList,
          showToast,
        });
      }

      if (contentSubMode === "youtube") {
        mountYoutubeLibrary(container.querySelector("#teacher-yt-mount"), activeTopic, {
          canManage: true,
          onTopicUpdated,
          showToast,
        });
      }

      if (contentSubMode === "import") {
        const applyDocImport = async () => {
          if (!importState.file) return;
          importState.loading = true;
          render();
          try {
            const res = await api.importTopicFile(activeTopic.id, importState.file, {
              preview_only: false,
              sections: importState.sections,
              replace_review: importState.replaceReview,
            });
            activeTopic = res.topic;
            onTopicUpdated(res.topic);
            examPool = null;
            clientCache.invalidateTeacherData();
            showToast(res.message || "Đã cập nhật nội dung chủ đề.", "success");
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            importState.loading = false;
            render();
          }
        };

        container.querySelectorAll("[data-imp-sec]").forEach((cb) => {
          cb.addEventListener("change", () => {
            importState.sections[cb.dataset.impSec] = cb.checked;
          });
        });
        container.querySelector("#imp-replace-review")?.addEventListener("change", (e) => {
          importState.replaceReview = e.target.checked;
        });
        container.querySelector("#doc-import-input")?.addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          importState.file = file;
          importState.loading = true;
          importState.preview = null;
          render();
          try {
            const txtEl = container.querySelector("#doc-import-upload-text");
            const barEl = container.querySelector("#doc-import-upload-bar");
            const slimRes = await slimDocxFile(file, (msg) => {
              if (txtEl) txtEl.textContent = msg;
              if (barEl) barEl.style.width = "10%";
            });
            const uploadFile = slimRes.file || file;
            importState.file = uploadFile;
            const updateDocProgressUi = (p) => {
              if (p.phase === "uploading") {
                const mbDone = (p.loaded / (1024 * 1024)).toFixed(1);
                const mbTotal = (p.total / (1024 * 1024)).toFixed(1);
                if (txtEl) txtEl.textContent = `Đang tải file lên: ${p.percent}% (${mbDone} / ${mbTotal} MB)...`;
                if (barEl) barEl.style.width = `${Math.max(10, p.percent)}%`;
              } else {
                if (txtEl) txtEl.textContent = "Đã tải lên 100% — Máy chủ đang phân tích tài liệu...";
                if (barEl) barEl.style.width = "100%";
              }
            };
            const res = await api.importTopicFile(activeTopic.id, uploadFile, {
              preview_only: true,
              onProgress: updateDocProgressUi,
            });
            importState.preview = res.preview;
            showToast(`Đã đọc xong "${file.name}".`, "success");
          } catch (err) {
            importState.file = null;
            showToast(err.message, "error");
          } finally {
            e.target.value = "";
            importState.loading = false;
            render();
          }
        });
        container.querySelector("#btn-preview-doc-import")?.addEventListener("click", () => {
          if (!importState.preview?.extracted) return;
          openTopicPreviewModal(importState.preview.extracted, {
            publishLabel: "Cập nhật vào Chủ đề hiện tại",
            onPublish: applyDocImport,
          });
        });
        container.querySelector("#btn-apply-doc-import")?.addEventListener("click", applyDocImport);
      }
    }

    // ---- PROCTORING / GRADED EXAMS EVENTS (4-LAYER ANTI-CHEAT) ----
    container.querySelectorAll("[data-open-proctor-tl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openProctorTimelineModal(btn.dataset.openProctorTl);
      });
    });
    container.querySelector("#btn-close-proctor-tl")?.addEventListener("click", () => {
      proctorTimelineModal = null;
      render();
    });
    container.querySelector("#proctor-tl-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "proctor-tl-backdrop") {
        proctorTimelineModal = null;
        render();
      }
    });

    if (subtab === "proctoring") {
      container.querySelector("#btn-proctor-reload")?.addEventListener("click", () => {
        ensureProctoringLoaded(true);
      });

      container.querySelector("#ge-topic-select")?.addEventListener("change", async (e) => {
        proctorDraftTopicId = e.target.value;
        await ensureProctorTopicLessons(proctorDraftTopicId);
        render();
      });

      container.querySelector("#ge-quiz-type")?.addEventListener("change", (e) => {
        proctorDraftQuizType = e.target.value;
        render();
      });

      container.querySelector("#ge-mcq-count")?.addEventListener("change", (e) => {
        proctorDraftMcqCount = Number(e.target.value) || 20;
        render();
      });

      container.querySelector("#staff-create-graded-exam-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (proctorCreating) return;
        const fd = new FormData(e.target);
        proctorCreating = true;
        render();
        try {
          const payload = {
            topic_id: String(fd.get("topic_id") || proctorDraftTopicId),
            quiz_type: String(fd.get("quiz_type") || "mcq"),
            lesson_id: String(fd.get("lesson_id") || ""),
            mcq_count: Number(fd.get("mcq_count") || 20),
            title: String(fd.get("title") || "").trim(),
            duration_minutes: Number(fd.get("duration_minutes") || 15),
            access_pin: String(fd.get("access_pin") || "").trim(),
            window_minutes: Number(fd.get("window_minutes") || 0),
            max_violations: Number(fd.get("max_violations") || 3),
            max_away_seconds: Number(fd.get("max_away_seconds") || 15),
            require_fullscreen: fd.get("require_fullscreen") !== null,
            auto_submit_on_limit: fd.get("auto_submit_on_limit") !== null,
            lock_single_device: fd.get("lock_single_device") !== null,
            lock_study_content: fd.get("lock_study_content") !== null,
            hide_answers_until_released: fd.get("hide_answers_until_released") !== null,
            show_score_immediately: fd.get("show_score_immediately") !== null,
            enable_watermark: fd.get("enable_watermark") !== null,
            use_pin: fd.get("use_pin") !== null,
          };
          const res = await api.staffCreateGradedExam(payload);
          showToast(res.message || "Đã mở Phòng Kiểm tra lấy điểm!", "success");
          await ensureProctoringLoaded(true);
        } catch (err) {
          showToast(err.message || "Không thể tạo phòng kiểm tra.", "error");
        } finally {
          proctorCreating = false;
          render();
        }
      });

      container.querySelectorAll("[data-copy-pin]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const pin = btn.dataset.copyPin || "";
          try {
            await navigator.clipboard.writeText(pin);
            showToast(`Đã sao chép Mã PIN: ${pin}`, "success");
          } catch {
            showToast(`Mã PIN phòng thi: ${pin}`, "info");
          }
        });
      });

      container.querySelectorAll("[data-regen-pin]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const eid = btn.dataset.regenPin;
          try {
            const res = await api.staffUpdateGradedExam(eid, { regenerate_pin: true });
            showToast(`Đã đổi sang Mã PIN mới: ${res?.exam?.access_pin || ""}`, "success");
            await ensureProctoringLoaded(true);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });

      container.querySelectorAll("[data-toggle-release]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const eid = btn.dataset.toggleRelease;
          const nextRel = btn.dataset.nextRelease === "1";
          try {
            await api.staffUpdateGradedExam(eid, { answers_released: nextRel });
            showToast(
              nextRel
                ? "🔓 Đã công bố đáp án & lời giải cho học sinh!"
                : "🔒 Đã ẩn lại đáp án của phòng kiểm tra.",
              "success"
            );
            await ensureProctoringLoaded(true);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });

      container.querySelectorAll("[data-toggle-exam-active]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const eid = btn.dataset.toggleExamActive;
          const nextAct = btn.dataset.nextActive === "1";
          try {
            await api.staffUpdateGradedExam(eid, { is_active: nextAct });
            showToast(nextAct ? "▶ Đã mở lại phòng kiểm tra." : "⏹ Đã đóng phòng kiểm tra.", "success");
            await ensureProctoringLoaded(true);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });

      container.querySelectorAll("[data-filter-by-exam]").forEach((btn) => {
        btn.addEventListener("click", () => {
          proctorExamFilter = btn.dataset.filterByExam || "";
          pgStore.resetPage("proctor_sessions");
          ensureProctoringLoaded(true);
        });
      });

      container.querySelectorAll("[data-delete-exam]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const eid = btn.dataset.deleteExam;
          if (!window.confirm("Xác nhận xoá/đóng phòng kiểm tra này?\n(Nếu đã có bài làm học sinh, hệ thống sẽ chỉ đóng phòng và bảo toàn 100% điểm & nhật ký).")) {
            return;
          }
          try {
            const res = await api.staffDeleteGradedExam(eid);
            showToast(res.message || "Đã xoá phòng kiểm tra.", "success");
            await ensureProctoringLoaded(true);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });

      container.querySelector("#proc-exam-filter")?.addEventListener("change", (e) => {
        proctorExamFilter = e.target.value;
        pgStore.resetPage("proctor_sessions");
        ensureProctoringLoaded(true);
      });
      container.querySelector("#proc-class-filter")?.addEventListener("change", (e) => {
        proctorClassFilter = e.target.value;
        pgStore.resetPage("proctor_sessions");
        ensureProctoringLoaded(true);
      });
      container.querySelector("#proc-integrity-filter")?.addEventListener("change", (e) => {
        proctorIntegrityFilter = e.target.value;
        pgStore.resetPage("proctor_sessions");
        ensureProctoringLoaded(true);
      });
    }
  }

  render();
  loadOverview();
  if (subtab === "exam_mixer" && examMixerMode === "word") {
    ensureSampleExamsLoaded();
  }
}
