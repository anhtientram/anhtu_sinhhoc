import {
  api,
  clientCache,
  formatDateTimeVN,
  formatDuration,
  formatTimeShort,
  getStoredSessionId,
  getToken,
  parseServerDate,
  sendBeaconCheckout,
  setStoredSessionId,
  setToken,
  withBase,
} from "./api.js";
import {
  BRAND_INFO,
  getTopicVisualMeta,
  resolveTopicImageUrl,
} from "./brand.js?v=20261129-v24";
import { mountInteractiveDiagram } from "./diagrams.js";
import { enforcePreloadDevtoolsGuard, initContentGuard, setContentGuardAdmin } from "./content_guard.js?v=20261211-v50";
import { escapeHtml, formatBioHtml } from "./format.js";
import {
  bindInteractiveExerciseEvents,
  clearExerciseState,
  collectInteractiveUnitIds,
  computeSectionAutoNumbers,
  getLessonExerciseSummary,
  getSectionRenderMeta,
  hydrateExerciseState,
  renderDocumentBlocksInteractive,
  renderInteractiveToolbar,
} from "./interactive_blocks.js?v=20261215-v56";
import { mountInlineTheoryEditor, mountKnowledgeUnitEditor } from "./theory_editor.js?v=20261215-v56";
import { mountHonorBoardSection, openStudentAchievementModal } from "./honor_board.js?v=20261129-v29";
import { mountMockExamSection, stopMockExamTimers } from "./mock_exam.js?v=20261215-v54";
import { mountProgressDashboard } from "./progress_dashboard.js?v=20261129-v24";
import { mountQuizSection } from "./quiz.js?v=20261215-v54";
import { mountControlledReviewSection, stopControlledReviewTimer } from "./review_exam.js?v=20261211-v50";
import { parseRoute, resetUrlToHome, syncBrowserUrl } from "./router.js?v=20261206-v39";
import { mountTeacherDashboard } from "./teacher.js?v=20261215-v56";
import { stopExamRoomsTimers } from "./exam_rooms_panel.js?v=20261208-v45";
import {
  mountInteractiveLectureView,
  stopInteractiveLectureAudio,
} from "./interactive_lecture_player.js?v=20261206-v40";
import {
  mountInteractiveLectureStudio,
  stopInteractiveStudioTimers,
} from "./interactive_lecture_studio.js?v=20261206-v40";
import { mountYoutubeLibrary } from "./youtube_videos.js";

const appEl = document.getElementById("app");
const toastContainer = document.getElementById("toast-container");

const ICONS = {
  dna: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 15c6.667-6 13.333 0 20-6"/><path d="M9 22c1.798-1.998 2.518-3.995 2.807-5.993"/><path d="M15 2c-1.798 1.998-2.518 3.995-2.807 5.993"/><path d="M17 6l-2.5-2.5"/><path d="M14 8l-1-1"/><path d="M7 18l2.5 2.5"/><path d="M6.5 12.5l1 1"/><path d="M16.5 10.5l1 1"/></svg>`,
  shield: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  teacherRole: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/><path d="M7 8h10"/><path d="M7 12h6"/></svg>`,
  studentRole: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>`,
  eye: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>`,
  layers: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
  checkSquare: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  award: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>`,
  trophy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`,
  barChart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
  user: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  menu: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`,
  panelLeft: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/></svg>`,
  chevronLeft: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
  chevronRight: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
  feather: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg>`,
  helixBg: `<svg class="bio-helix-watermark" viewBox="0 0 180 120" fill="none" aria-hidden="true"><path d="M12 18 C46 18, 52 102, 88 102 C124 102, 130 18, 168 18" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/><path d="M12 102 C46 102, 52 18, 88 18 C124 18, 130 102, 168 102" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="4 4"/><line x1="34" y1="32" x2="34" y2="88" stroke="currentColor" stroke-width="2"/><line x1="56" y1="54" x2="56" y2="66" stroke="currentColor" stroke-width="2"/><line x1="88" y1="22" x2="88" y2="98" stroke="currentColor" stroke-width="2"/><line x1="120" y1="54" x2="120" y2="66" stroke="currentColor" stroke-width="2"/><line x1="142" y1="32" x2="142" y2="88" stroke="currentColor" stroke-width="2"/><circle cx="34" cy="32" r="3.5" fill="currentColor"/><circle cx="88" cy="22" r="3.5" fill="currentColor"/><circle cx="142" cy="88" r="3.5" fill="currentColor"/></svg>`,
};

function readStoredRailCollapsed() {
  try {
    const stored = localStorage.getItem("sh12_rail_collapsed");
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch { }
  return typeof window !== "undefined" && window.innerWidth <= 980;
}

function saveStoredRailCollapsed(val) {
  try {
    localStorage.setItem("sh12_rail_collapsed", val ? "1" : "0");
  } catch { }
}

const state = {
  user: null,
  topicsList: [],
  topicCache: {},
  topicLoading: false,
  loadingTopicId: "",
  activeTopicId: "chu-de-1",
  activeTopic: null,
  activeTab: "theory", // 'theory' | 'knowledge' | 'review' | 'mock_exam' | 'teacher' | 'profile'
  theoryMode: "lessons", // 'lessons' | 'interactive' | 'youtube'
  theoryEditing: false,
  theoryEditSectionIdx: null,
  theoryEditDirty: false,
  interactiveStudioOpen: false,
  interactiveEditUid: "",
  interactivePlayUid: "",
  activeLessonId: "",
  knowledgeMode: "source", // 'source' | 'mindmap'
  knowledgeUnitIdx: 0,
  knowledgeEditing: false,
  knowledgeEditDirty: false,
  teacherSubtab: "members",
  teacherContentSubMode: "add_topic",
  teacherExamMixerMode: "word",
  pendingInitialRoute: parseRoute(),
  teacherPreviewAsStudent: false,
  presentationMode: false,
  mobileMenuOpen: false,
  topicsRailCollapsed: readStoredRailCollapsed(),
  railScrollTop: 0,

  activeSession: null,
  sessionElapsedSeconds: 0,
  sessionTickTimer: null,
  heartbeatTimer: null,
  lastHeartbeatTs: 0,

  completedLessonIds: new Set(),
  theorySectionsByLesson: {}, // { lesson_id: Set<section_key> }
  reviewStaffMode: "edit", // 'edit' (Admin/GV sửa câu hỏi) | 'exam' (Phòng ôn tập chuẩn 5:3:2)
  mySessions: [],
  activeGradedExamLock: null, // Tầng 2: Khóa chuyển tab/chủ đề trong lúc HS làm bài Kiểm tra lấy điểm

  loginRole: "admin", // 'admin' | 'teacher' | 'student'
};

function isBlockedByGradedExam(targetLabel = "") {
  const lk = state.activeGradedExamLock;
  if (!lk || !lk.lock_study_content || state.user?.role !== "student") return false;
  showToast(
    `🔒 Đang trong phòng Kiểm tra lấy điểm (${lk.exam_title || "Hệ thống ôn tập"}). Vui lòng nộp bài trước khi rời sang mục khác!`,
    "error"
  );
  lk.onBlockedAttempt?.(targetLabel || "navigation");
  return true;
}

function isStaffRole(role) {
  return role === "admin" || role === "teacher";
}

function applyRouteGuardForUser(route, user) {
  if (!route) return route;
  const guarded = { ...route };
  const role = user?.role || "";
  if (!isStaffRole(role) && guarded.activeTab === "teacher") {
    guarded.activeTab = "theory";
  }
  if (role === "teacher" && guarded.activeTab === "my_progress") {
    guarded.activeTab = "teacher";
  }
  if (role === "admin" && guarded.activeTab === "my_progress") {
    guarded.activeTab = "theory";
  }
  if (
    role !== "admin" &&
    guarded.activeTab === "teacher" &&
    (guarded.teacherSubtab === "content" || guarded.teacherSubtab === "pw_alerts")
  ) {
    guarded.teacherSubtab = "members";
  }
  return guarded;
}

function syncCurrentUrl(replace = false) {
  if (!state.user || state.user.must_change_password) return;
  syncBrowserUrl(
    {
      activeTab: state.activeTab,
      topicId: state.activeTopicId,
      lessonId: state.activeLessonId,
      theoryMode: state.theoryMode,
      knowledgeMode: state.knowledgeMode,
      knowledgeUnitIdx: state.knowledgeUnitIdx,
      teacherSubtab: state.teacherSubtab,
      teacherContentSubMode: state.teacherContentSubMode,
      teacherExamMixerMode: state.teacherExamMixerMode,
    },
    { replace }
  );
}

function roleDisplayName(role) {
  if (role === "admin") return "Quản trị viên";
  if (role === "teacher") return "Giáo viên";
  return "Học sinh";
}

function showToast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function getInitials(name = "") {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ================== SESSION ATTENDANCE LIFECYCLE ==================
function stopSessionTimers() {
  if (state.sessionTickTimer) {
    clearInterval(state.sessionTickTimer);
    state.sessionTickTimer = null;
  }
  if (state.heartbeatTimer) {
    clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }
}

function startSessionTimers() {
  stopSessionTimers();
  if (!state.activeSession) return;

  const enterMs = parseServerDate(state.activeSession.enter_time).getTime();
  state.sessionElapsedSeconds = Number.isNaN(enterMs)
    ? state.activeSession.duration_seconds || 0
    : Math.max(0, Math.floor((Date.now() - enterMs) / 1000));

  state.sessionTickTimer = setInterval(() => {
    state.sessionElapsedSeconds += 1;
    const clockEl = document.getElementById("live-session-clock");
    if (clockEl) {
      clockEl.textContent = formatDuration(state.sessionElapsedSeconds);
    }
  }, 1000);

  state.heartbeatTimer = setInterval(async () => {
    if (!state.activeSession) return;
    try {
      state.lastHeartbeatTs = Date.now();
      await api.heartbeatSession(state.activeSession.id, state.activeTopicId, state.activeTab);
    } catch { }
  }, 45000);
}

function sendThrottledHeartbeat(topicId, tab) {
  if (!state.activeSession) return;
  const nowMs = Date.now();
  if (nowMs - (state.lastHeartbeatTs || 0) < 20000) return;
  state.lastHeartbeatTs = nowMs;
  api.heartbeatSession(state.activeSession.id, topicId, tab).catch(() => { });
}

async function ensureStudentCheckedIn() {
  if (!state.user || state.user.role !== "student") return;
  if (state.activeSession && state.activeSession.status === "active") {
    startSessionTimers();
    api
      .honorCheckin()
      .then((res) => {
        if (res?.checkin?.is_new_day && res.checkin.message) {
          showToast(`🔥 ${res.checkin.message}`, "success");
        }
      })
      .catch(() => { });
    return;
  }
  try {
    const res = await api.checkinSession(state.activeTopicId, state.activeTab);
    state.activeSession = res.session;
    setStoredSessionId(res.session.id);
    startSessionTimers();
    showToast(`Đã ghi nhận vào lớp lúc ${formatTimeShort(res.session.enter_time)}`, "success");
    if (res?.honor_checkin?.is_new_day && res.honor_checkin.message) {
      setTimeout(() => showToast(`🔥 ${res.honor_checkin.message}`, "success"), 900);
    }
  } catch (err) {
    console.error("Check-in error:", err);
  }
}

async function handleLeaveClass(shouldLogout = false) {
  if (state.activeSession) {
    try {
      const res = await api.checkoutSession(state.activeSession.id, state.activeTab);
      const dur = res.session?.duration_seconds ?? state.sessionElapsedSeconds;
      showToast(`Đã ghi nhận rời lớp học (${formatDuration(dur)})`, "success");
    } catch { }
    state.activeSession = null;
    setStoredSessionId(null);
    stopSessionTimers();
  }

  if (shouldLogout) {
    stopMockExamTimers();
    stopControlledReviewTimer();
    stopExamRoomsTimers();
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    clearExerciseState();
    try {
      await api.logout();
    } catch { }
    setToken("");
    clientCache.clearAll();
    state.user = null;
    state.topicsList = [];
    state.topicCache = {};
    state.activeTopic = null;
    state.completedLessonIds = new Set();
    state.theorySectionsByLesson = {};
    state.activeTab = "theory";
    state.theoryMode = "lessons";
    state.knowledgeMode = "source";
    state.knowledgeUnitIdx = 0;
    state.teacherSubtab = "members";
    state.teacherContentSubMode = "add_topic";
    state.teacherExamMixerMode = "word";
    state.teacherPreviewAsStudent = false;
    state.activeGradedExamLock = null;
    document.body.classList.remove("presentation-mode");
    resetUrlToHome();
    render();
  } else {
    render();
  }
}

window.addEventListener("pagehide", () => {
  if (state.user?.role === "student" && state.activeSession?.id) {
    sendBeaconCheckout(state.activeSession.id, state.activeTab);
  }
});

// ================== DATA LOADERS ==================
async function loadTopicsAndActive(
  topicId = state.activeTopicId,
  forceRefresh = false,
  preferredLessonId = ""
) {
  if (!state.topicsList.length || forceRefresh) {
    const listRes = await api.listTopics();
    state.topicsList = listRes.topics || [];
  }
  const chosenId =
    (topicId && state.topicsList.some((t) => t.id === topicId) ? topicId : state.topicsList[0]?.id) ||
    "chu-de-1";
  state.activeTopicId = chosenId;
  const topicMeta = state.topicsList.find((t) => t.id === chosenId);
  const cached =
    !forceRefresh && !state.activeGradedExamLock
      ? state.topicCache[chosenId] || clientCache.getTopic(chosenId, topicMeta?.updated_at)
      : null;

  if (cached && !cached.study_locked_during_exam) {
    state.activeTopic = cached;
    state.topicCache[chosenId] = cached;
  } else {
    const detailRes = await api.getTopic(chosenId);
    state.activeTopic = detailRes.topic;
    if (!detailRes.topic?.study_locked_during_exam) {
      state.topicCache[chosenId] = detailRes.topic;
      clientCache.setTopic(chosenId, detailRes.topic);
    }
  }

  const lessons = state.activeTopic?.lessons || [];
  if (lessons.length) {
    if (preferredLessonId && lessons.some((l) => l.id === preferredLessonId)) {
      state.activeLessonId = preferredLessonId;
    } else {
      state.activeLessonId = lessons[0].id;
    }
  } else {
    state.activeLessonId = "";
  }
}

async function switchTopicSmoothly(targetId, preferredLessonId = "", skipUrlSync = false) {
  if (!targetId) return;
  if (
    targetId === state.activeTopicId &&
    state.activeTopic &&
    !state.topicLoading &&
    !preferredLessonId
  ) {
    if (!skipUrlSync) syncCurrentUrl(false);
    return;
  }

  state.theoryEditing = false;
  state.theoryEditSectionIdx = null;
  state.theoryEditDirty = false;
  state.mobileMenuOpen = false;
  const topicMeta = state.topicsList.find((t) => t.id === targetId);
  const cached = state.topicCache[targetId] || clientCache.getTopic(targetId, topicMeta?.updated_at);

  // Cache hit: đổi chủ đề tức thì, 0 request GET /api/topics/<id>
  if (cached) {
    state.topicCache[targetId] = cached;
    state.activeTopicId = targetId;
    state.activeTopic = cached;
    state.topicLoading = false;
    state.loadingTopicId = "";
    const lessons = cached?.lessons || [];
    state.activeLessonId =
      preferredLessonId && lessons.some((l) => l.id === preferredLessonId)
        ? preferredLessonId
        : lessons[0]?.id || "";
    state.knowledgeUnitIdx = 0;
    sendThrottledHeartbeat(targetId, state.activeTab);
    if (!skipUrlSync) syncCurrentUrl(false);
    renderMainShell();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  state.activeTopicId = targetId;
  state.loadingTopicId = targetId;
  state.topicLoading = true;
  if (!skipUrlSync) syncCurrentUrl(false);
  renderMainShell();

  try {
    const detailRes = await api.getTopic(targetId);

    // Tránh race-condition nếu người dùng bấm đổi sang chủ đề khác trong lúc đang tải
    if (state.activeTopicId !== targetId) return;

    state.activeTopic = detailRes.topic;
    state.topicCache[targetId] = detailRes.topic;
    clientCache.setTopic(targetId, detailRes.topic);
    const lessons = detailRes.topic?.lessons || [];
    state.activeLessonId =
      preferredLessonId && lessons.some((l) => l.id === preferredLessonId)
        ? preferredLessonId
        : lessons[0]?.id || "";
    state.knowledgeUnitIdx = 0;
    sendThrottledHeartbeat(targetId, state.activeTab);
    if (!skipUrlSync) syncCurrentUrl(true);
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    if (state.activeTopicId === targetId) {
      state.topicLoading = false;
      state.loadingTopicId = "";
      renderMainShell();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }
}

async function loadMyProgressAndSessions() {
  if (state.user?.role !== "student") {
    state.completedLessonIds = new Set();
    state.theorySectionsByLesson = {};
    state.mySessions = [];
    clearExerciseState();
    return;
  }
  try {
    const [progRes, sessRes, draftsRes] = await Promise.all([
      api.myProgress(),
      api.mySessions(),
      api.getExerciseDrafts().catch(() => ({ answers: {}, checked_units: [] })),
    ]);
    state.completedLessonIds = new Set(
      (progRes.progress || []).filter((p) => p.completed).map((p) => p.lesson_id)
    );
    const secMap = {};
    const rawSecByLesson = progRes.sections_by_lesson || {};
    Object.entries(rawSecByLesson).forEach(([lid, secObj]) => {
      const doneSet = new Set();
      if (secObj && typeof secObj === "object") {
        Object.entries(secObj).forEach(([skey, isDone]) => {
          if (isDone) doneSet.add(skey);
        });
      }
      secMap[lid] = doneSet;
    });
    state.theorySectionsByLesson = secMap;
    hydrateExerciseState({
      answers: draftsRes?.answers || {},
      checked_units: draftsRes?.checked_units || [],
    });
    state.mySessions = sessRes.sessions || [];
  } catch { }
}

// ================== AUTH VIEW (PREMIUM SCIENTIFIC BRANDING · 3 VAI TRÒ) ==================
function renderAuthView() {
  const roleMeta = {
    admin: {
      label: "QUẢN TRỊ VIÊN",
      short: "Toàn quyền",
      icon: ICONS.shield,
      title: "Đăng nhập Quản trị viên",
      desc: "Toàn quyền quản trị hệ thống, quản lý tài khoản Giáo viên & Học sinh, phân quyền, sao lưu dữ liệu và biên soạn nội dung.",
      placeholder: "bachanhtu",
      guide: "Tài khoản <strong>Quản trị viên</strong> nắm toàn quyền điều hành hệ thống, quản lý tài khoản và bảo mật.",
    },
    teacher: {
      label: "GIÁO VIÊN",
      short: "Quản lý lớp",
      icon: ICONS.teacherRole,
      title: "Đăng nhập Giáo viên",
      desc: "Quản lý lớp học, nhập danh sách học sinh từ Excel, quản lý ngân hàng câu hỏi, trộn đề và theo dõi kết quả học tập.",
      placeholder: "Tên đăng nhập do Quản trị viên cấp",
      guide: "Tài khoản <strong>Giáo viên</strong> do Quản trị viên cấp phát. Lần đầu đăng nhập, hệ thống yêu cầu cập nhật thông tin và đổi mật khẩu mới.",
    },
    student: {
      label: "HỌC SINH",
      short: "Học & Ôn tập",
      icon: ICONS.studentRole,
      title: "Đăng nhập Học sinh",
      desc: "Học lý thuyết theo 7 chủ đề, làm phiếu hệ thống kiến thức, ôn tập 3 phần theo ma trận 5:3:2 và tích luỹ huy hiệu vinh danh.",
      placeholder: "Nhập SBD (VD: 120101) hoặc tên đăng nhập",
      guide: "Đăng nhập bằng <strong>SBD</strong> (VD: <code>120101</code>) với mật khẩu mặc định là <strong>chữ cái đầu Họ Tên viết thường không dấu + <code>@123</code></strong> (VD: <code>nhka@123</code>). Hệ thống tự động nhận lớp theo SBD.",
    },
  };
  const cur = roleMeta[state.loginRole] || roleMeta.student;
  const isSubmitting = Boolean(state.loginSubmitting);
  const errMsg = state.loginError || "";

  appEl.innerHTML = `
    <div class="auth-page">
      <section class="auth-hero" aria-label="Giới thiệu thương hiệu Sinh học 12">
        <div class="auth-hero-bg" aria-hidden="true">
          <img src="${BRAND_INFO.loginHeroBgUrl()}" alt="" />
          <div class="auth-hero-scrim"></div>
        </div>

        <header class="auth-brand">
          <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo ${BRAND_INFO.name}" class="auth-logo-mark" width="48" height="48" />
          <div class="auth-brand-meta">
            <div class="auth-brand-title">${BRAND_INFO.name}</div>
            <div class="auth-brand-sub">${BRAND_INFO.subtitle}</div>
            <div class="auth-brand-curr">${BRAND_INFO.curriculumShort}</div>
          </div>
        </header>

        <div class="auth-hero-main">
          <div class="auth-kicker-badge">
            <span class="auth-kicker-dot"></span>
            <span>NỀN TẢNG GIÁO DỤC KHOA HỌC HIỆN ĐẠI</span>
          </div>

          <h1 class="auth-hero-headline">
            Khám phá sự sống.<br/>
            <span class="auth-headline-accent">Chinh phục tri thức.</span>
          </h1>

          <p class="auth-hero-lead">
            Nền tảng học tập và ôn tập Sinh học 12, hỗ trợ học sinh hệ thống hóa kiến thức, phát triển tư duy khoa học và chinh phục các kỳ kiểm tra.
          </p>

          <div class="hero-pillars">
            <div class="hero-pillar">
              <span class="hero-pillar-num">01</span>
              <div class="hero-pillar-body">
                <strong>HỌC TẬP HỆ THỐNG</strong>
                <span>Tiếp cận kiến thức Sinh học theo chủ đề, bài học và nội dung trọng tâm.</span>
              </div>
            </div>
            <div class="hero-pillar">
              <span class="hero-pillar-num">02</span>
              <div class="hero-pillar-body">
                <strong>LUYỆN TẬP KHOA HỌC</strong>
                <span>Rèn luyện câu hỏi trắc nghiệm, Đúng/Sai, trả lời ngắn và đề ôn tập tổng hợp.</span>
              </div>
            </div>
            <div class="hero-pillar">
              <span class="hero-pillar-num">03</span>
              <div class="hero-pillar-body">
                <strong>PHÁT TRIỂN NĂNG LỰC</strong>
                <span>Theo dõi kết quả, tiến độ học tập và thành tích cá nhân.</span>
              </div>
            </div>
          </div>
        </div>

        <footer class="auth-author-bar">
          <div class="auth-copyright-main">${BRAND_INFO.copyrightLine1.replace(" – HỆ THỐNG GIẢNG DẠY & ÔN TẬP", "")}</div>
          <div class="auth-copyright-owner">${BRAND_INFO.copyrightLine2}</div>
        </footer>
      </section>

      <section class="auth-panel-wrap">
        <div class="auth-card">
          <div class="auth-mobile-brand">
            <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo Sinh học 12" width="38" height="38" />
            <div>
              <strong>${BRAND_INFO.name}</strong>
              <span>${BRAND_INFO.subtitle}</span>
            </div>
          </div>

          <div class="auth-role-kicker">CHỌN VAI TRÒ ĐĂNG NHẬP</div>

          <div class="auth-role-grid" role="tablist" aria-label="Chọn vai trò đăng nhập">
            ${["admin", "teacher", "student"]
              .map((rk) => {
                const rm = roleMeta[rk];
                const isSel = state.loginRole === rk;
                return `
                  <button type="button" class="auth-role-card ${isSel ? "selected" : ""}" data-login-role="${rk}" role="tab" aria-selected="${isSel ? "true" : "false"}">
                    <span class="auth-role-ic">${rm.icon}</span>
                    <strong>${rm.label}</strong>
                    <small>${rm.short}</small>
                  </button>
                `;
              })
              .join("")}
          </div>

          <div class="auth-card-head">
            <h2>${cur.title}</h2>
            <p>${cur.desc}</p>
          </div>

          ${errMsg ? `<div class="auth-err-banner" role="alert">${escapeHtml(errMsg)}</div>` : ""}

          <form id="login-form" class="auth-form">
            <div class="form-group">
              <label for="login-identifier">Tên đăng nhập</label>
              <input id="login-identifier" class="form-control auth-input" name="identifier" required autocomplete="username" value="${escapeHtml(state.loginIdentifierDraft || "")}" placeholder="${cur.placeholder}" ${isSubmitting ? "disabled" : ""} />
            </div>
            <div class="form-group">
              <label for="login-password">Mật khẩu</label>
              <div class="auth-pwd-wrap">
                <input id="login-password" type="password" class="form-control auth-input" name="password" required autocomplete="current-password" placeholder="Nhập mật khẩu" ${isSubmitting ? "disabled" : ""} />
                <button type="button" class="auth-pwd-toggle" id="btn-toggle-pwd" aria-label="Hiện hoặc ẩn mật khẩu" title="Hiện / ẩn mật khẩu">
                  ${ICONS.eye}
                </button>
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-lg auth-submit-btn" id="btn-login-submit" ${isSubmitting ? "disabled" : ""}>
              ${isSubmitting ? `<span class="auth-btn-spinner" aria-hidden="true"></span> Đang đăng nhập...` : `Đăng nhập (${roleDisplayName(state.loginRole)})`}
            </button>
          </form>

          <div class="auth-guide-box">
            <p>${cur.guide}</p>
          </div>

          <div class="auth-card-owner-foot">
            ${BRAND_INFO.copyrightLine1} · ${BRAND_INFO.copyrightLine2}
          </div>
        </div>
      </section>
    </div>
  `;

  const idInput = document.getElementById("login-identifier");
  const pwdInput = document.getElementById("login-password");
  const togglePwdBtn = document.getElementById("btn-toggle-pwd");

  idInput?.addEventListener("input", () => {
    state.loginIdentifierDraft = idInput.value;
    if (state.loginError) state.loginError = "";
  });

  togglePwdBtn?.addEventListener("click", () => {
    if (!pwdInput) return;
    const isHidden = pwdInput.type === "password";
    pwdInput.type = isHidden ? "text" : "password";
    togglePwdBtn.innerHTML = isHidden ? ICONS.eyeOff : ICONS.eye;
    togglePwdBtn.setAttribute("aria-pressed", isHidden ? "true" : "false");
    pwdInput.focus();
  });

  document.querySelectorAll("[data-login-role]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.loginSubmitting) return;
      state.loginRole = btn.dataset.loginRole;
      state.loginError = "";
      render();
    });
  });

  document.getElementById("login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.loginSubmitting) return;
    const fd = new FormData(e.target);
    const identifier = String(fd.get("identifier") || "").trim();
    const password = String(fd.get("password") || "");
    state.loginIdentifierDraft = identifier;
    await performLogin(identifier, password, state.loginRole);
  });
}

// ================== TỰ ĐỘNG SUY RA LỚP TỪ SBD 6 CHỮ SỐ ==================
function parseSbdClassInfo(username = "") {
  const m = String(username || "").trim().match(/^(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  return {
    sbd: m[0],
    grade: m[1],
    classOrder: m[2],
    studentOrder: m[3],
    className: `${m[1]}A${m[2]}`,
  };
}

// ================== BẮT BUỘC CẬP NHẬT THÔNG TIN & ĐỔI MẬT KHẨU LẦN ĐẦU ==================
function renderFirstLoginSetupView() {
  const user = state.user;
  const isTeacher = user.role === "teacher";
  const sbdInfo = !isTeacher ? parseSbdClassInfo(user.username) : null;
  const autoClassName = sbdInfo ? sbdInfo.className : (user.class_name || "");

  appEl.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);">
      <div class="card" style="width:100%;max-width:540px;padding:28px;border-radius:var(--radius-xl);box-shadow:var(--shadow-lg);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo Sinh học 12" width="34" height="34" />
            <div>
              <div style="font-weight:800;font-size:0.88rem;color:var(--brand-navy);letter-spacing:0.03em;">${BRAND_INFO.name}</div>
              <div style="font-size:0.7rem;color:var(--brand-teal);font-weight:700;">${BRAND_INFO.author}</div>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-first-logout">Đăng xuất</button>
        </div>
        <div style="margin-bottom:10px;">
          <span class="pill pill-amber">Yêu cầu kích hoạt tài khoản lần đầu</span>
        </div>

        <h2 style="margin:0 0 6px;font-size:1.28rem;">
          Cập nhật thông tin ${isTeacher ? "Giáo viên" : "Học sinh"} &amp; Đổi mật khẩu mới
        </h2>
        <p style="margin:0 0 18px;font-size:0.86rem;color:var(--text-secondary);line-height:1.5;">
          Xin chào <strong>@${escapeHtml(user.username)}</strong>. Để bắt đầu sử dụng hệ thống, vui lòng kiểm tra thông tin cá nhân và thiết lập mật khẩu mới (khác mật khẩu mặc định ban đầu). Dữ liệu đổi mật khẩu sẽ được báo về cho Quản trị viên.
        </p>

        <form id="first-login-form">
          <div class="form-group">
            <label>${isTeacher ? "Họ, tên GV *" : "Họ, tên HS *"}</label>
            <input class="form-control" name="full_name" required value="${escapeHtml(/^(?:GV|HS)\s*\(/i.test(user.full_name || "") ? "" : user.full_name || "")}" placeholder="${isTeacher ? "VD: Nguyễn Thị Minh" : "VD: Nguyễn Hoàng Khánh An"}" />
          </div>

          ${isTeacher
      ? `
                <div class="form-row-2">
                  <div class="form-group">
                    <label>Trường *</label>
                    <input class="form-control" name="school_name" required value="${escapeHtml(user.school_name || "")}" placeholder="VD: Trường THPT Lê Hồng Phong" />
                  </div>
                  <div class="form-group">
                    <label>Số điện thoại *</label>
                    <input type="tel" class="form-control" name="phone" required value="${escapeHtml(user.phone || "")}" placeholder="09xx xxx xxx" />
                  </div>
                </div>
              `
      : `
                <div class="form-row-2">
                  <div class="form-group">
                    <label>SBD (ID đăng nhập)</label>
                    <input class="form-control" value="${escapeHtml(user.username || "")}" readonly style="font-weight:700;background:#f8fafc;color:var(--text-secondary);" />
                  </div>
                  <div class="form-group">
                    <label>Lớp * ${sbdInfo ? `<span style="color:var(--primary);font-weight:700;">🔒 Tự động từ SBD</span>` : ""}</label>
                    <input class="form-control" name="class_name" required value="${escapeHtml(autoClassName)}" ${autoClassName ? "readonly" : ""} placeholder="VD: 12A01" style="${autoClassName ? "font-weight:700;background:#f0fdfa;border-color:var(--primary-border);" : ""}" />
                    ${sbdInfo
          ? `<small style="display:block;margin-top:4px;font-size:0.75rem;color:var(--primary);">
                           SBD <strong>${escapeHtml(sbdInfo.sbd)}</strong> → Khối ${escapeHtml(sbdInfo.grade)}, Lớp ${escapeHtml(sbdInfo.classOrder)}, STT ${escapeHtml(sbdInfo.studentOrder)} ⇒ <strong>${escapeHtml(sbdInfo.className)}</strong>
                         </small>`
          : ""
        }
                  </div>
                </div>
                <div class="form-row-2">
                  <div class="form-group">
                    <label>Trường * ${user.school_name ? `<span style="color:var(--primary);font-weight:700;">🔒 Theo hồ sơ quản trị</span>` : ""}</label>
                    <input class="form-control" name="school_name" required value="${escapeHtml(user.school_name || "")}" ${user.school_name ? "readonly" : ""} placeholder="VD: TT. GDNN-GDTX Trung Mỹ Tây" style="${user.school_name ? "font-weight:600;background:#f0fdfa;border-color:var(--primary-border);" : ""}" />
                  </div>
                  <div class="form-group">
                    <label>Số điện thoại *</label>
                    <input type="tel" class="form-control" name="phone" required value="${escapeHtml(user.phone || "")}" placeholder="09xx xxx xxx" />
                  </div>
                </div>
              `
    }

          <div class="form-row-2">
            <div class="form-group">
              <label>Mật khẩu mới *</label>
              <input type="password" class="form-control" name="new_password" required minlength="6" placeholder="Tối thiểu 6 ký tự" />
            </div>
            <div class="form-group">
              <label>Xác nhận mật khẩu mới *</label>
              <input type="password" class="form-control" name="confirm_password" required minlength="6" placeholder="Nhập lại mật khẩu mới" />
            </div>
          </div>

          <button type="submit" class="btn btn-primary btn-lg" style="width:100%;margin-top:6px;">
            Lưu thông tin &amp; Vào hệ thống
          </button>
        </form>
      </div>
    </div>
  `;

  document.getElementById("btn-first-logout")?.addEventListener("click", () => handleLeaveClass(true));

  document.getElementById("first-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const newPwd = String(fd.get("new_password") || "");
    const confirmPwd = String(fd.get("confirm_password") || "");
    if (newPwd !== confirmPwd) {
      showToast("Mật khẩu xác nhận không khớp.", "error");
      return;
    }
    if (newPwd === "123456@") {
      showToast("Mật khẩu mới phải khác mật khẩu mặc định ban đầu.", "error");
      return;
    }
    try {
      const res = await api.firstLoginSetup({
        full_name: fd.get("full_name"),
        class_name: fd.get("class_name") || autoClassName || "",
        school_name: fd.get("school_name"),
        phone: fd.get("phone"),
        new_password: newPwd,
      });
      state.user = res.user;
      showToast(res.message || "Cập nhật thông tin thành công!", "success");
      await enterAuthenticatedApp();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

async function performLogin(identifier, password, role = "") {
  state.loginSubmitting = true;
  state.loginError = "";
  render();
  try {
    const res = await api.login(identifier, password, role);
    setToken(res.token);
    state.user = res.user;
    state.loginSubmitting = false;
    state.loginError = "";
    state.loginIdentifierDraft = "";
    if (state.user.must_change_password) {
      showToast("Vui lòng cập nhật thông tin và mật khẩu mới để kích hoạt tài khoản.", "info");
      render();
      return;
    }
    showToast(`Xin chào ${res.user.full_name}`, "success");
    await enterAuthenticatedApp();
  } catch (err) {
    state.loginSubmitting = false;
    state.loginError = err.message || "Đăng nhập không thành công. Vui lòng kiểm tra lại thông tin.";
    showToast(state.loginError, "error");
    render();
  }
}

async function enterAuthenticatedApp() {
  if (state.user?.must_change_password) {
    render();
    return;
  }
  setContentGuardAdmin(
    Boolean(state.user && state.user.role === "admin" && !state.teacherPreviewAsStudent),
    { authenticated: true }
  );
  if (enforcePreloadDevtoolsGuard()) {
    return;
  }
  const initialRoute = applyRouteGuardForUser(
    state.pendingInitialRoute || parseRoute(),
    state.user
  );
  state.pendingInitialRoute = null;

  if (initialRoute?.hasExplicitRoute) {
    state.activeTab = initialRoute.activeTab;
    state.theoryMode = initialRoute.theoryMode || "lessons";
    state.knowledgeMode = initialRoute.knowledgeMode || "source";
    state.knowledgeUnitIdx = initialRoute.knowledgeUnitIdx || 0;
    state.teacherSubtab = initialRoute.teacherSubtab || "members";
    state.teacherContentSubMode = initialRoute.teacherContentSubMode || "add_topic";
    state.teacherExamMixerMode = initialRoute.teacherExamMixerMode || "word";
    clientCache.setTeacherData({
      subtab: state.teacherSubtab,
      contentSubMode: state.teacherContentSubMode,
    });
  } else if (state.user.role === "teacher") {
    // Giáo viên sau khi đăng nhập tự động mở giao diện Quản lý dành riêng cho Giáo viên
    state.activeTab = "teacher";
    state.teacherSubtab = "members";
  }

  await loadTopicsAndActive(
    initialRoute?.topicId || state.activeTopicId,
    false,
    initialRoute?.lessonId || ""
  );
  await loadMyProgressAndSessions();
  if (state.user.role === "student") {
    await ensureStudentCheckedIn();
  }
  syncCurrentUrl(true);
  render();
}

// ================== STICKY SCROLL NAVIGATION LIFECYCLE ==================
const _stickyObservers = [];
let _stickyResizeObserver = null;
let _stickyRefreshBound = false;

function cleanupStickyObservers() {
  while (_stickyObservers.length) {
    try {
      _stickyObservers.pop().disconnect();
    } catch { }
  }
  if (_stickyResizeObserver) {
    try {
      _stickyResizeObserver.disconnect();
    } catch { }
    _stickyResizeObserver = null;
  }
}

function renderQuickTabsMiniHtml(activeTab) {
  const isStudent = state.user?.role === "student";
  return `
    <div class="sticky-subnav-quick" aria-label="Chuyển nhanh mục học">
      <button type="button" class="sticky-qtab ${activeTab === "theory" ? "active" : ""}" data-quick-tab="theory" title="1. Lý thuyết">LT</button>
      <button type="button" class="sticky-qtab ${activeTab === "knowledge" ? "active" : ""}" data-quick-tab="knowledge" title="2. Hệ thống kiến thức">KT</button>
      <button type="button" class="sticky-qtab ${activeTab === "review" ? "active" : ""}" data-quick-tab="review" title="3. Hệ thống ôn tập">${state.user?.role === "teacher" ? "Ngân hàng" : "Ôn tập"}</button>
      <button type="button" class="sticky-qtab ${activeTab === "mock_exam" ? "active" : ""}" data-quick-tab="mock_exam" title="Thi thử TN THPT">Thi thử</button>
      <button type="button" class="sticky-qtab ${activeTab === "honor_board" ? "active" : ""}" data-quick-tab="honor_board" title="Bảng Vinh Danh Học Sinh">🏆 Vinh danh</button>
      ${isStudent ? `<button type="button" class="sticky-qtab ${activeTab === "my_progress" ? "active" : ""}" data-quick-tab="my_progress" title="Tiến độ học tập của tôi">📊 Tiến độ</button>` : ""}
      <button type="button" class="sticky-qtab sticky-qtab-top" data-scroll-top title="Lên đầu trang">↑</button>
    </div>
  `;
}

let _delegatedQuickNavBound = false;

function ensureQuickNavDelegated() {
  if (_delegatedQuickNavBound || !appEl) return;
  _delegatedQuickNavBound = true;
  appEl.addEventListener("click", (e) => {
    const topBtn = e.target.closest("[data-scroll-top]");
    if (topBtn) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const qBtn = e.target.closest("[data-quick-tab]");
    if (qBtn) {
      const nextTab = qBtn.dataset.quickTab;
      if (!nextTab) return;
      if (state.activeTab === "mock_exam" && nextTab !== "mock_exam") {
        stopMockExamTimers();
      }
      if (state.activeTab === "review" && nextTab !== "review") {
        stopControlledReviewTimer();
      }
      if (state.activeTab === "theory" && nextTab !== "theory") {
        cleanupTheoryObserver();
      }
      state.mobileMenuOpen = false;
      state.activeTab = nextTab;
      sendThrottledHeartbeat(state.activeTopicId, state.activeTab);
      syncCurrentUrl(false);
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
}

function setupStickyNavigation() {
  cleanupStickyObservers();
  if (typeof window === "undefined") return;

  if (!_stickyRefreshBound) {
    _stickyRefreshBound = true;
    window.addEventListener("sh12:refresh-sticky", () => setupStickyNavigation());
  }

  const workspace = document.getElementById("workspace-body");
  const tabsBar = document.getElementById("center-tabs-bar");
  const hasSubnav = Boolean(document.querySelector(".sticky-subnav, .mock-sticky-clock-bar"));

  if (tabsBar) {
    tabsBar.classList.toggle("no-sticky", hasSubnav);
    if (hasSubnav) tabsBar.classList.remove("is-stuck");
  }

  const updateOffsets = () => {
    const barH = tabsBar ? Math.ceil(tabsBar.getBoundingClientRect().height) : 48;
    const subTop = hasSubnav ? 64 : 64 + barH + 6;
    if (workspace) {
      workspace.style.setProperty("--sticky-sub-top", `${subTop}px`);
      workspace.style.setProperty("--mock-palette-top", `${subTop + 120}px`);
    }
    return subTop;
  };

  const subTop = updateOffsets();
  if (tabsBar && !hasSubnav && typeof ResizeObserver !== "undefined") {
    _stickyResizeObserver = new ResizeObserver(() => updateOffsets());
    _stickyResizeObserver.observe(tabsBar);
  }

  if (typeof IntersectionObserver === "undefined") return;

  const mainSentinel = document.querySelector('[data-sticky-sentinel="center-tabs"]');
  if (mainSentinel && tabsBar && !hasSubnav) {
    const obsMain = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          tabsBar.classList.toggle("is-stuck", !entry.isIntersecting && entry.boundingClientRect.top < 70);
          updateOffsets();
        });
      },
      { threshold: 0, rootMargin: "-64px 0px 0px 0px" }
    );
    obsMain.observe(mainSentinel);
    _stickyObservers.push(obsMain);
  }

  document.querySelectorAll("[data-sticky-sub-sentinel]").forEach((sentinel) => {
    const subnav = sentinel.nextElementSibling;
    if (!subnav || !subnav.classList.contains("sticky-subnav")) return;
    const obsSub = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          subnav.classList.toggle(
            "is-stuck",
            !entry.isIntersecting && entry.boundingClientRect.top < subTop + 12
          );
        });
      },
      { threshold: 0, rootMargin: `-${subTop}px 0px 0px 0px` }
    );
    obsSub.observe(sentinel);
    _stickyObservers.push(obsSub);
  });
}

// ================== MAIN WORKSPACE SHELL (LEFT CONTRASTING TOPICS + HIDDEN MENU DRAWER + CENTERED TABS) ==================
function renderMainShell() {
  ensureQuickNavDelegated();
  const user = state.user;
  const isStaff = isStaffRole(user.role);
  const isAdmin = user.role === "admin";
  const effectiveStudentView = !isStaff || state.teacherPreviewAsStudent;
  const isAdminView = !effectiveStudentView && state.activeTab === "teacher";
  const isTopicTab =
    state.activeTab === "theory" || state.activeTab === "knowledge" || state.activeTab === "review";
  const topic = state.activeTopic;
  const lessons = topic?.lessons || [];
  const topbarBadgeText = isAdminView
    ? isAdmin
      ? "Quản trị hệ thống"
      : "Quản lý lớp học"
    : state.activeTab === "mock_exam"
    ? "Thi thử Tốt nghiệp THPT"
    : state.activeTab === "honor_board"
    ? "🏆 Bảng Vinh Danh Học Sinh"
    : state.activeTab === "my_progress"
    ? "📊 Tiến độ học tập của tôi"
    : state.activeTab === "profile"
    ? "Hồ sơ cá nhân"
    : topic?.title || "";

  // Ghi nhớ vị trí cuộn của thanh Chủ đề trước khi re-render
  const prevRailScroll = document.getElementById("topics-rail-scroll");
  if (prevRailScroll) {
    state.railScrollTop = prevRailScroll.scrollTop;
  }

  appEl.innerHTML = `
    <div class="app-root">
      ${state.topicLoading ? `<div class="topic-progress-bar" aria-hidden="true"></div>` : ""}
      <!-- Top Header with Menu & Collapsible Topics Rail Toggle -->
      <header class="app-topbar">
        <div class="topbar-left-group">
          <div class="topbar-nav-group">
            <button class="menu-trigger-btn" id="btn-toggle-menu" aria-label="Mở thanh công cụ Menu">
              ${ICONS.menu}
              <span>Menu</span>
            </button>

            <button class="rail-toggle-btn ${state.topicsRailCollapsed ? "is-collapsed" : "is-open"}" id="btn-toggle-rail" aria-expanded="${!state.topicsRailCollapsed}" aria-controls="topics-rail" title="${state.topicsRailCollapsed ? "Hiện thanh Chủ đề Sinh học 12" : "Ẩn thanh Chủ đề Sinh học 12"}">
              ${ICONS.panelLeft}
              <span>${state.topicsRailCollapsed ? "Chủ đề" : "Ẩn chủ đề"}</span>
            </button>
          </div>

          <div class="topbar-brand-inline" id="btn-brand-home" title="SINH HỌC 12 — Hệ thống Giảng dạy &amp; Ôn tập">
            <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo Sinh học 12" class="topbar-brand-logo" width="34" height="34" />
            <div class="topbar-brand-text">
              <span class="topbar-brand-name">${BRAND_INFO.name}</span>
              <span class="topbar-brand-sub">${BRAND_INFO.subtitle}</span>
            </div>
          </div>

          ${
            topbarBadgeText
              ? `<span class="topbar-current-topic" title="${escapeHtml(topbarBadgeText)}">${escapeHtml(topbarBadgeText)}</span>`
              : ""
          }
        </div>

        <div class="topbar-actions">
          <div class="topbar-cluster-actions">
            <span class="topbar-author-badge" title="${BRAND_INFO.copyrightLine2}">
              ${ICONS.feather}
              <span><strong>${BRAND_INFO.author}</strong></span>
            </span>
            ${!isStaff
      ? state.activeSession
        ? `
                    <div class="attendance-pill" title="Tự động ghi nhận thời gian học tập">
                      <span class="pulse-dot"></span>
                      <span>Vào ${formatTimeShort(state.activeSession.enter_time)} · <span id="live-session-clock">${formatDuration(state.sessionElapsedSeconds)}</span></span>
                    </div>
                    <button class="btn btn-sm btn-danger" id="btn-leave-class">Rời lớp</button>
                  `
        : `
                    <div class="attendance-pill paused"><span>Đã rời lớp</span></div>
                    <button class="btn btn-sm btn-primary" id="btn-reenter-class">Vào học lại</button>
                  `
      : `
                  ${
                    isAdminView
                      ? `<button type="button" class="topbar-back-study-btn" data-tab="theory" title="Quay lại giao diện bài học">← Về bài học</button>`
                      : ""
                  }
                  <button
                    type="button"
                    class="topbar-admin-btn ${state.activeTab === "teacher" ? "active" : ""}"
                    data-tab="teacher"
                    title="${isAdmin ? "Mở bảng Quản trị hệ thống" : "Mở bảng Quản lý lớp học"}"
                  >
                    ${ICONS.barChart}
                    <span>${isAdmin ? "Quản trị" : "Quản lý lớp"}</span>
                  </button>
                `
    }
          </div>

          <span class="topbar-vsep" aria-hidden="true"></span>

          <button type="button" class="topbar-user-chip" data-tab="profile" title="Hồ sơ cá nhân — ${escapeHtml(user.full_name)} (${state.teacherPreviewAsStudent ? "Xem như Học sinh" : roleDisplayName(user.role)})">
            <span class="topbar-user-avatar" style="background:${escapeHtml(user.avatar_color || "#107C78")}">${getInitials(user.full_name)}</span>
            <span class="topbar-user-meta">
              <span class="topbar-user-name">${escapeHtml(user.full_name)}</span>
              <span class="topbar-user-role">${state.teacherPreviewAsStudent ? "Xem như Học sinh" : isStaff ? roleDisplayName(user.role) : escapeHtml(user.class_name || "Học sinh")}</span>
            </span>
          </button>
        </div>
      </header>

      <!-- Hidden Toolbar Drawer (Opens when clicking Menu) -->
      <div class="drawer-backdrop ${state.mobileMenuOpen ? "open" : ""}" id="drawer-backdrop"></div>
      <aside class="menu-drawer ${state.mobileMenuOpen ? "open" : ""}" id="menu-drawer" aria-label="Thanh công cụ đầy đủ">
        <div class="drawer-header">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo Sinh học 12" width="34" height="34" />
            <div>
              <div style="font-weight:800;font-size:0.9rem;color:#FFFFFF;letter-spacing:0.03em;">${BRAND_INFO.name}</div>
              <div style="font-size:0.7rem;color:#35C9B0;">${BRAND_INFO.author}</div>
            </div>
          </div>
          <button class="btn btn-ghost btn-sm drawer-close-btn" id="btn-close-menu">Đóng ✕</button>
        </div>

        <div class="drawer-section">
          <div class="drawer-section-title">Các thẻ nội dung</div>
          <nav class="drawer-nav">
            <button class="drawer-item ${state.activeTab === "theory" ? "active" : ""}" data-drawer-tab="theory">${ICONS.book}<span>1. Lý thuyết &amp; Bài giảng tương tác</span></button>
            <button class="drawer-item ${state.activeTab === "knowledge" ? "active" : ""}" data-drawer-tab="knowledge">${ICONS.layers}<span>2. Hệ thống kiến thức</span></button>
            <button class="drawer-item ${state.activeTab === "review" ? "active" : ""}" data-drawer-tab="review">${ICONS.checkSquare}<span>${user.role === "teacher" ? "3. Ngân hàng câu hỏi & Sửa ĐA" : "3. Hệ thống ôn tập (3 phần)"}</span></button>
            <button class="drawer-item ${state.activeTab === "mock_exam" ? "active" : ""}" data-drawer-tab="mock_exam">${ICONS.award}<span>${user.role === "teacher" ? "Quản lý Đề thi thử THPT" : "Thi thử Tốt nghiệp THPT"}</span></button>
            <button class="drawer-item ${state.activeTab === "honor_board" ? "active" : ""}" data-drawer-tab="honor_board">${ICONS.trophy}<span>🏆 Bảng Vinh Danh Học Sinh</span></button>
            ${user.role === "student" ? `<button class="drawer-item ${state.activeTab === "my_progress" ? "active" : ""}" data-drawer-tab="my_progress">${ICONS.barChart}<span>📊 Tiến độ học tập của tôi</span></button>` : ""}
            ${!effectiveStudentView
      ? `<button class="drawer-item ${state.activeTab === "teacher" ? "active" : ""}" data-drawer-tab="teacher">${ICONS.barChart}<span>${isAdmin ? "Quản trị &amp; Quản lý lớp" : "Quản lý lớp học"}</span></button>`
      : ""
    }
            <button class="drawer-item ${state.activeTab === "profile" ? "active" : ""}" data-drawer-tab="profile">${ICONS.user}<span>Hồ sơ &amp; Đổi mật khẩu</span></button>
          </nav>
        </div>

        <div class="drawer-section">
          <div class="drawer-section-title">Tất cả Chủ đề (${state.topicsList.length})</div>
          <div class="drawer-nav">
            ${state.topicsList
      .map(
        (t, idx) => `
                <button class="drawer-item ${t.id === state.activeTopicId && isTopicTab ? "active" : ""}" data-select-topic="${t.id}">
                  <span style="font-weight:700;min-width:20px;">${t.order_index || idx + 1}.</span>
                  <span style="line-height:1.35;">${escapeHtml((t.title || "").replace(/^Chủ đề\s*\d+[\.\:]?\s*/i, ""))}</span>
                </button>
              `
      )
      .join("")}
          </div>
        </div>

        ${lessons.length
      ? `
              <div class="drawer-section">
                <div class="drawer-section-title">Bài học trong Chủ đề đang chọn</div>
                <div class="drawer-nav">
                  ${lessons
        .map(
          (l) => `
                      <button class="drawer-item ${l.id === state.activeLessonId && state.activeTab === "theory" ? "active" : ""}" data-drawer-lesson="${l.id}">
                        <span style="font-size:0.8rem;line-height:1.35;">${escapeHtml(l.number)}: ${escapeHtml(l.title)}</span>
                      </button>
                    `
        )
        .join("")}
                </div>
              </div>
            `
      : ""
    }

        ${isStaff
      ? `
              <div class="drawer-section">
                <div class="drawer-section-title">Công cụ ${roleDisplayName(user.role)}</div>
                <div style="display:flex;flex-direction:column;gap:6px;padding:0 6px;">
                  ${isAdmin
        ? `<button class="btn btn-sm ${state.teacherPreviewAsStudent ? "btn-primary" : "btn-secondary"}" id="btn-preview-student" style="width:100%;">
                       ${state.teacherPreviewAsStudent ? "Thoát chế độ Xem như Học sinh" : "Xem giao diện như Học sinh"}
                     </button>`
        : ""
      }
                  <button class="btn btn-sm ${state.presentationMode ? "btn-primary" : "btn-secondary"}" id="btn-presentation" style="width:100%;">
                    ${state.presentationMode ? "Tắt chế độ trình chiếu" : "Bật chế độ trình chiếu lớp"}
                  </button>
                </div>
              </div>
            `
      : ""
    }

        <div class="drawer-footer">
          <div style="display:flex;align-items:center;gap:10px;padding:4px 6px;cursor:pointer;" id="btn-open-profile">
            <span class="avatar-circle" style="background:${user.avatar_color || "#0f766e"}">${getInitials(user.full_name)}</span>
            <div style="min-width:0;flex:1;">
              <div style="font-size:0.84rem;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(user.full_name)}</div>
              <div style="font-size:0.74rem;color:var(--text-muted);">${isStaff ? roleDisplayName(user.role) : `Học sinh · ${escapeHtml(user.class_name || "")}`}</div>
            </div>
          </div>
          <button class="btn btn-secondary btn-sm" id="btn-logout" style="width:100%;">Đăng xuất</button>
        </div>
      </aside>

      <!-- Floating Left Edge Reopen Button when Topics Rail is Collapsed -->
      <button class="rail-reopen-fab ${state.topicsRailCollapsed ? "visible" : ""}" id="btn-expand-rail-float" type="button" title="Mở thanh Chủ đề Sinh học 12" aria-label="Mở thanh Chủ đề Sinh học 12">
        ${ICONS.chevronRight}
        <span>Chủ đề</span>
      </button>

      <!-- Main 2-Column Body: Independently Scrollable Collapsible Topics Rail + Balanced Biology Content Workspace -->
      <div class="workspace-body ${state.topicsRailCollapsed ? "rail-collapsed" : ""}" id="workspace-body">
        <aside class="topics-rail ${state.topicsRailCollapsed ? "collapsed" : ""}" id="topics-rail" aria-label="Danh sách Chủ đề Sinh học 12">
          <div class="topics-rail-header">
            <div class="topics-rail-header-title">
              <img src="${BRAND_INFO.logoMarkUrl()}" alt="" class="topics-rail-brand-img" width="30" height="30" />
              <div>
                <div class="topics-rail-heading">THƯ VIỆN CHỦ ĐỀ</div>
                <div class="topics-rail-sub">${state.topicsList.length} chủ đề · ${BRAND_INFO.curriculumShort}</div>
              </div>
            </div>
            <button type="button" class="rail-collapse-icon-btn" id="btn-collapse-rail" title="Ẩn thanh Chủ đề" aria-label="Ẩn thanh Chủ đề">
              ${ICONS.chevronLeft}
            </button>
          </div>

          <div class="topics-rail-scroll" id="topics-rail-scroll">
            ${state.topicsList
      .map((t, i) => {
        const num = t.order_index || i + 1;
        const visMeta = getTopicVisualMeta(t, i);
        const imgUrl = resolveTopicImageUrl(t, i);
        const shortTitle = (t.title || "").replace(/^Chủ đề\s*\d+[\.\:]?\s*/i, "");
        const isLoadingThis = state.topicLoading && state.loadingTopicId === t.id;
        const isActiveCard = t.id === state.activeTopicId && isTopicTab;
        return `
                  <button class="topic-visual-card ${isActiveCard ? "active" : ""} ${isLoadingThis ? "is-loading" : ""}" data-select-topic="${t.id}">
                    <span class="topic-vis-thumb" aria-hidden="true">
                      <img src="${escapeHtml(imgUrl)}" alt="" loading="lazy" />
                      <span class="topic-vis-num">${num}</span>
                    </span>
                    <span class="topic-vis-body">
                      <span class="topic-vis-kicker">Chủ đề ${num}${isLoadingThis ? `<span class="topic-card-spinner" aria-hidden="true"></span>` : ""}</span>
                      <span class="topic-vis-title">${escapeHtml(shortTitle || t.title)}</span>
                      <span class="topic-vis-tag">${escapeHtml(visMeta.tag)}</span>
                    </span>
                  </button>
                `;
      })
      .join("")}

            <div class="topics-rail-divider">Kỳ thi &amp; Luyện đề</div>
            <button class="topic-utility-card ${state.activeTab === "mock_exam" ? "active" : ""}" data-tab="mock_exam">
              <span class="topic-util-ic">${ICONS.award}</span>
              <span class="topic-vis-body">
                <span class="topic-vis-kicker">PHÒNG LUYỆN TẬP · 2 DẠNG ĐỀ</span>
                <span class="topic-vis-title">Thi thử Tốt nghiệp THPT</span>
              </span>
            </button>

            <div class="topics-rail-divider">Vinh danh &amp; Tiến độ</div>
            <button class="topic-utility-card ${state.activeTab === "honor_board" ? "active" : ""}" data-tab="honor_board">
              <span class="topic-util-ic is-gold">${ICONS.trophy}</span>
              <span class="topic-vis-body">
                <span class="topic-vis-kicker">XẾP HẠNG · HUY HIỆU</span>
                <span class="topic-vis-title">Bảng Vinh Danh Học Sinh</span>
              </span>
            </button>
            ${user.role === "student"
        ? `<button class="topic-utility-card ${state.activeTab === "my_progress" ? "active" : ""}" data-tab="my_progress">
                   <span class="topic-util-ic is-mint">${ICONS.barChart}</span>
                   <span class="topic-vis-body">
                     <span class="topic-vis-kicker">3 PHÂN HỆ · BIỂU ĐỒ</span>
                     <span class="topic-vis-title">Tiến độ học tập của tôi</span>
                   </span>
                 </button>`
        : ""
      }
          </div>

          <div class="topics-rail-footer">
            <div class="rail-author-card">
              <span class="rail-author-icon">${ICONS.feather}</span>
              <div class="rail-author-info">
                <span class="rail-author-label">Phát triển và sở hữu bởi</span>
                <strong class="rail-author-name">${BRAND_INFO.author}</strong>
              </div>
            </div>
          </div>
        </aside>

        <section class="center-stage">
          ${
            !isAdminView
              ? `
                <!-- Balanced Scientific Navigation Tabs Bar (Sticky when no subnav is present) -->
                <div class="sticky-sentinel" data-sticky-sentinel="center-tabs" aria-hidden="true"></div>
                <nav class="center-tabs-bar" id="center-tabs-bar" aria-label="Các thẻ nội dung">
                  <button class="center-tab-card ctab-theory ${state.activeTab === "theory" ? "active" : ""}" data-tab="theory">
                    ${ICONS.book}<span>1. Lý thuyết</span>
                  </button>
                  <button class="center-tab-card ctab-knowledge ${state.activeTab === "knowledge" ? "active" : ""}" data-tab="knowledge">
                    ${ICONS.layers}<span>2. Hệ thống kiến thức</span>
                  </button>
                  <button class="center-tab-card ctab-review ${state.activeTab === "review" ? "active" : ""}" data-tab="review">
                    ${ICONS.checkSquare}<span>${user.role === "teacher" ? "3. Ngân hàng câu hỏi" : "3. Hệ thống ôn tập"}</span>
                  </button>
                  <button class="center-tab-card ctab-mock ${state.activeTab === "mock_exam" ? "active" : ""}" data-tab="mock_exam">
                    ${ICONS.award}<span>${user.role === "teacher" ? "Đề thi thử THPT" : "Thi thử TN THPT"}</span>
                  </button>
                  <button class="center-tab-card ctab-honor ${state.activeTab === "honor_board" ? "active" : ""}" data-tab="honor_board">
                    ${ICONS.trophy}<span>Bảng Vinh Danh</span>
                  </button>
                  ${user.role === "student"
        ? `<button class="center-tab-card ctab-progress ${state.activeTab === "my_progress" ? "active" : ""}" data-tab="my_progress">
                       ${ICONS.barChart}<span>Tiến độ của tôi</span>
                     </button>`
        : ""
      }
                </nav>
              `
              : ""
          }

          <div class="center-content-wrap" id="tab-view"></div>

          <footer class="bio-workspace-footer" aria-label="Thông tin bản quyền và tác giả">
            <div class="bio-footer-left">
              <img src="${BRAND_INFO.logoMarkUrl()}" alt="Logo Sinh học 12" class="bio-footer-logo" width="34" height="34" />
              <div>
                <div class="bio-footer-title">${BRAND_INFO.copyrightLine1}</div>
                <div class="bio-footer-sub">${BRAND_INFO.copyrightLine2}</div>
              </div>
            </div>
            <div class="bio-footer-curr">${BRAND_INFO.curriculum}</div>
          </footer>
        </section>
      </div>
    </div>
  `;

  // Khôi phục vị trí cuộn độc lập của thanh Chủ đề
  const railScrollEl = document.getElementById("topics-rail-scroll");
  if (railScrollEl) {
    railScrollEl.scrollTop = state.railScrollTop || 0;
    railScrollEl.addEventListener("scroll", () => {
      state.railScrollTop = railScrollEl.scrollTop;
    }, { passive: true });
  }

  const setRailCollapsed = (collapsed, { persist = true } = {}) => {
    state.topicsRailCollapsed = Boolean(collapsed);
    if (persist) {
      saveStoredRailCollapsed(state.topicsRailCollapsed);
    }
    document.getElementById("workspace-body")?.classList.toggle("rail-collapsed", state.topicsRailCollapsed);
    document.getElementById("topics-rail")?.classList.toggle("collapsed", state.topicsRailCollapsed);
    document.getElementById("btn-expand-rail-float")?.classList.toggle("visible", state.topicsRailCollapsed);
    const topBtn = document.getElementById("btn-toggle-rail");
    if (topBtn) {
      topBtn.classList.toggle("is-collapsed", state.topicsRailCollapsed);
      topBtn.classList.toggle("is-open", !state.topicsRailCollapsed);
      topBtn.setAttribute("aria-expanded", String(!state.topicsRailCollapsed));
      topBtn.title = state.topicsRailCollapsed ? "Hiện thanh Chủ đề Sinh học 12" : "Ẩn thanh Chủ đề Sinh học 12";
      const sp = topBtn.querySelector("span");
      if (sp) sp.textContent = state.topicsRailCollapsed ? "Hiện Chủ đề" : "Ẩn Chủ đề";
    }
  };

  document.getElementById("btn-toggle-rail")?.addEventListener("click", () => setRailCollapsed(!state.topicsRailCollapsed));
  document.getElementById("btn-collapse-rail")?.addEventListener("click", () => setRailCollapsed(true));
  document.getElementById("btn-expand-rail-float")?.addEventListener("click", () => {
    setRailCollapsed(false);
    if (window.innerWidth <= 980) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  const setDrawer = (open) => {
    state.mobileMenuOpen = open;
    document.getElementById("menu-drawer")?.classList.toggle("open", open);
    document.getElementById("drawer-backdrop")?.classList.toggle("open", open);
  };

  document.getElementById("btn-toggle-menu")?.addEventListener("click", () => setDrawer(!state.mobileMenuOpen));
  document.getElementById("btn-close-menu")?.addEventListener("click", () => setDrawer(false));
  document.getElementById("drawer-backdrop")?.addEventListener("click", () => setDrawer(false));

  document.getElementById("btn-brand-home")?.addEventListener("click", () => {
    if (isBlockedByGradedExam("theory")) return;
    stopMockExamTimers();
    stopControlledReviewTimer();
    stopExamRoomsTimers();
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    state.activeTab = "theory";
    syncCurrentUrl(false);
    render();
  });

  document.querySelectorAll("[data-select-topic]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (isBlockedByGradedExam("topic:" + (btn.dataset.selectTopic || ""))) return;
      if (
        state.activeTab === "theory" &&
        state.theoryEditing &&
        state.theoryEditDirty &&
        !window.confirm("Bạn có thay đổi Lý thuyết chưa lưu. Chuyển chủ đề sẽ bỏ qua các chỉnh sửa chưa lưu?")
      ) {
        return;
      }
      stopMockExamTimers();
      stopControlledReviewTimer();
      stopExamRoomsTimers();
      stopInteractiveLectureAudio();
      stopInteractiveStudioTimers();
      state.interactiveStudioOpen = false;
      state.interactiveEditUid = "";
      state.interactivePlayUid = "";
      if (
        state.activeTab === "mock_exam" ||
        state.activeTab === "honor_board" ||
        state.activeTab === "my_progress" ||
        state.activeTab === "teacher" ||
        state.activeTab === "profile"
      ) {
        state.activeTab = "theory";
      }
      if (window.innerWidth <= 980) {
        setRailCollapsed(true, { persist: false });
      }
      switchTopicSmoothly(btn.dataset.selectTopic);
    });
  });

  document.querySelectorAll("[data-drawer-lesson]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (isBlockedByGradedExam("theory_lesson")) return;
      if (
        state.activeTab === "theory" &&
        state.theoryEditing &&
        state.theoryEditDirty &&
        !window.confirm("Bạn có thay đổi Lý thuyết chưa lưu. Chuyển bài sẽ bỏ qua các chỉnh sửa chưa lưu?")
      ) {
        return;
      }
      stopMockExamTimers();
      stopControlledReviewTimer();
      stopExamRoomsTimers();
      stopInteractiveLectureAudio();
      stopInteractiveStudioTimers();
      state.mobileMenuOpen = false;
      state.activeTab = "theory";
      state.theoryMode = "lessons";
      state.theoryEditing = false;
      state.theoryEditSectionIdx = null;
      state.theoryEditDirty = false;
      state.interactiveStudioOpen = false;
      state.activeLessonId = btn.dataset.drawerLesson;
      syncCurrentUrl(false);
      render();
    });
  });

  document.querySelectorAll("[data-tab], [data-drawer-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.dataset.tab || btn.dataset.drawerTab;
      if (nextTab !== "review" && isBlockedByGradedExam(nextTab)) return;
      if (
        state.activeTab === "theory" &&
        nextTab !== "theory" &&
        state.theoryEditing &&
        state.theoryEditDirty &&
        !window.confirm("Bạn có thay đổi Lý thuyết chưa lưu. Chuyển mục sẽ bỏ qua các chỉnh sửa chưa lưu?")
      ) {
        return;
      }
      if (state.activeTab === "mock_exam" && nextTab !== "mock_exam") {
        stopMockExamTimers();
      }
      if (state.activeTab === "review" && nextTab !== "review") {
        stopControlledReviewTimer();
      }
      if (state.activeTab === "teacher" && nextTab !== "teacher") {
        stopExamRoomsTimers();
        stopInteractiveStudioTimers();
      }
      if (state.activeTab === "theory" && nextTab !== "theory") {
        cleanupTheoryObserver();
        stopInteractiveLectureAudio();
        stopInteractiveStudioTimers();
        state.theoryEditing = false;
        state.theoryEditSectionIdx = null;
        state.theoryEditDirty = false;
      }
      if (btn.closest("#topics-rail") && window.innerWidth <= 980) {
        setRailCollapsed(true, { persist: false });
      }
      state.mobileMenuOpen = false;
      state.activeTab = nextTab;
      sendThrottledHeartbeat(state.activeTopicId, state.activeTab);
      syncCurrentUrl(false);
      render();
    });
  });

  document.getElementById("btn-open-profile")?.addEventListener("click", () => {
    if (isBlockedByGradedExam("profile")) return;
    stopExamRoomsTimers();
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    state.mobileMenuOpen = false;
    state.activeTab = "profile";
    syncCurrentUrl(false);
    render();
  });

  document.getElementById("btn-leave-class")?.addEventListener("click", () => handleLeaveClass(false));
  document.getElementById("btn-reenter-class")?.addEventListener("click", async () => {
    await ensureStudentCheckedIn();
    render();
  });
  document.getElementById("btn-logout")?.addEventListener("click", () => handleLeaveClass(true));

  document.getElementById("btn-preview-student")?.addEventListener("click", () => {
    state.mobileMenuOpen = false;
    state.teacherPreviewAsStudent = !state.teacherPreviewAsStudent;
    if (state.teacherPreviewAsStudent && state.activeTab === "teacher") {
      stopExamRoomsTimers();
      state.activeTab = "theory";
      syncCurrentUrl(false);
    }
    render();
  });

  document.getElementById("btn-presentation")?.addEventListener("click", () => {
    state.mobileMenuOpen = false;
    state.presentationMode = !state.presentationMode;
    document.body.classList.toggle("presentation-mode", state.presentationMode);
    render();
  });

  const tabView = document.getElementById("tab-view");
  if (state.topicLoading) {
    const targetMeta = state.topicsList.find((t) => t.id === state.loadingTopicId);
    tabView.innerHTML = `
      <div class="topic-loading-card" role="status" aria-live="polite">
        <div class="topic-loading-spinner"></div>
        <div>Đang tải ${escapeHtml(targetMeta?.title || "chủ đề mới")}...</div>
      </div>
    `;
    return;
  }

  tabView.classList.add("center-stage-fade");
  if (state.activeTab === "theory") renderTheoryTab(tabView);
  else if (state.activeTab === "knowledge") renderKnowledgeTab(tabView);
  else if (state.activeTab === "review") renderReviewTab(tabView);
  else if (state.activeTab === "mock_exam") {
    mountMockExamSection(tabView, {
      currentUser: state.user,
      effectiveStudentView,
      showToast,
    });
  } else if (state.activeTab === "honor_board") {
    mountHonorBoardSection(tabView, {
      currentUser: state.user,
      showToast,
      onNavigateTab: (nextTab) => {
        state.activeTab = nextTab;
        syncCurrentUrl(false);
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
      },
    });
  } else if (state.activeTab === "my_progress") {
    mountProgressDashboard(tabView, {
      currentUser: state.user,
      showToast,
      onNavigateTab: (nextTab) => {
        state.activeTab = nextTab;
        syncCurrentUrl(false);
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
      },
      onOpenHonorProfile: () => {
        if (state.user?.id) {
          openStudentAchievementModal(state.user.id, { currentUser: state.user, showToast });
        }
      },
      onJumpToLesson: async (topicId, lessonId, targetTab = "theory") => {
        stopControlledReviewTimer();
        state.activeTab = targetTab || "theory";
        state.theoryMode = "lessons";
        state.knowledgeMode = "source";
        if (topicId && topicId !== state.activeTopicId) {
          await switchTopicSmoothly(topicId, lessonId || "");
        } else {
          if (lessonId) state.activeLessonId = lessonId;
          syncCurrentUrl(false);
          render();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      },
    });
  } else if (state.activeTab === "teacher") {
    mountTeacherDashboard(
      tabView,
      state.activeTopic,
      (updatedTopic) => {
        state.activeTopic = updatedTopic;
        if (updatedTopic?.id) {
          state.topicCache[updatedTopic.id] = updatedTopic;
          clientCache.setTopic(updatedTopic.id, updatedTopic);
        }
      },
      showToast,
      {
        currentUser: state.user,
        topicsList: state.topicsList,
        initialSubtab: state.teacherSubtab,
        initialContentSubMode: state.teacherContentSubMode,
        initialExamMixerMode: state.teacherExamMixerMode,
        onSubRouteChange: (patch, replace = false) => {
          if (patch?.subtab) state.teacherSubtab = patch.subtab;
          if (patch?.contentSubMode) state.teacherContentSubMode = patch.contentSubMode;
          if (patch?.examMixerMode) state.teacherExamMixerMode = patch.examMixerMode;
          syncCurrentUrl(replace);
        },
        onSelectTopic: async (tid) => {
          stopExamRoomsTimers();
          state.activeTab = "theory";
          await switchTopicSmoothly(tid);
        },
        onTopicsReload: async (newTopicId, reloadOpts = {}) => {
          if (reloadOpts.deletedTopicId) {
            delete state.topicCache[reloadOpts.deletedTopicId];
            clientCache.invalidateTopic(reloadOpts.deletedTopicId);
          } else if (reloadOpts.changedTopicId) {
            delete state.topicCache[reloadOpts.changedTopicId];
            clientCache.invalidateTopic(reloadOpts.changedTopicId);
          }
          clientCache.invalidateTeacherData();
          await loadTopicsAndActive(newTopicId || state.activeTopicId, true);
          syncCurrentUrl(true);
          render();
        },
      }
    );
  } else if (state.activeTab === "profile") {
    renderProfileTab(tabView);
  }

  setupStickyNavigation();
}

// ================== SHARED RICH CONTENT RENDERERS (với bài tập tương tác & đối chiếu đáp án) ==================
function renderDocumentBlocks(blocks, editableEmptyCells = false) {
  return renderDocumentBlocksInteractive(blocks, editableEmptyCells);
}

function renderTopicBannerLayer(topic) {
  const imgUrl = resolveTopicImageUrl(topic);
  return `<div class="bio-header-banner-layer" aria-hidden="true"><img src="${escapeHtml(imgUrl)}" alt="" loading="lazy" /></div>`;
}

function renderStudyLockedCard(container, topic, areaLabel = "Lý thuyết") {
  container.innerHTML = `
    <div class="card" style="max-width:640px;margin:28px auto;text-align:center;padding:30px 24px;border:1.5px solid #fca5a5;background:linear-gradient(135deg,#fff5f5 0%,#ffffff 100%);">
      <div style="font-size:2.2rem;margin-bottom:8px;">🛡️🔒</div>
      <h2 style="margin:0 0 8px;color:#991b1b;">Nội dung ${escapeHtml(areaLabel)} đang tạm khóa</h2>
      <p style="margin:0 0 18px;font-size:0.9rem;color:#475569;line-height:1.55;">
        Em đang có một bài <strong>Kiểm tra lấy điểm</strong> chưa nộp${topic?.locked_exam_title ? ` (<em>${escapeHtml(topic.locked_exam_title)}</em>)` : ""}.
        Theo quy chế chống gian lận, nội dung Lý thuyết &amp; Hệ thống kiến thức được khóa cho đến khi em hoàn thành và nộp bài kiểm tra.
      </p>
      <button type="button" class="btn btn-primary" id="btn-return-locked-exam">🛡 Quay lại Phòng Kiểm tra lấy điểm →</button>
    </div>
  `;
  container.querySelector("#btn-return-locked-exam")?.addEventListener("click", () => {
    state.activeTab = "review";
    syncCurrentUrl(false);
    render();
  });
}

// ================== TAB 1: LÝ THUYẾT & THƯ VIỆN VIDEO YOUTUBE ==================
function renderTheoryTab(container) {
  const topic = state.activeTopic;
  if (topic?.study_locked_during_exam) {
    renderStudyLockedCard(container, topic, "Lý thuyết");
    return;
  }
  if (!topic || !(topic.lessons || []).length) {
    container.innerHTML = `<div class="empty-state"><div class="empty-state-title">Chủ đề chưa có nội dung bài học</div></div>`;
    return;
  }

  const lessons = topic.lessons;
  const activeLesson = lessons.find((l) => l.id === state.activeLessonId) || lessons[0];
  state.activeLessonId = activeLesson.id;
  const ytCount = (topic.youtube_videos || []).length;
  const canManageYt = state.user?.role === "admin" && !state.teacherPreviewAsStudent;
  const canEditTheory = state.user?.role === "admin" && !state.teacherPreviewAsStudent;
  const isTeacherPreview = state.user?.role === "teacher";

  const doneCount = lessons.filter((l) => {
    const lSecs = l.sections || [];
    const lSet = state.theorySectionsByLesson[l.id] || new Set();
    return lSecs.length > 0 ? lSecs.every((_, i) => lSet.has(`sec-${i}`)) : state.completedLessonIds.has(l.id);
  }).length;

  container.innerHTML = `
    <div class="page-header bio-page-header has-banner">
      ${renderTopicBannerLayer(topic)}
      <div class="bio-page-header-main">
        <div class="bio-topic-kicker">
          <span class="bio-kicker-dot"></span>
          <span>SINH HỌC 12 · CHƯƠNG TRÌNH GDPT 2018</span>
        </div>
        <h1>${formatBioHtml(topic.title)}</h1>
        <div class="bio-header-meta">
          <span class="pill pill-primary">${lessons.length} bài lý thuyết</span>
          <span class="pill pill-muted">${ytCount} video YouTube</span>
          ${isTeacherPreview
      ? `<span class="pill pill-amber">👁 Chế độ Xem trước bài giảng (Giáo viên)</span>`
      : `<span class="pill pill-green">Hoàn thành ${doneCount}/${lessons.length} bài</span>`
    }
        </div>
      </div>
      <div class="segmented bio-mode-segmented">
        <button class="seg-btn ${state.theoryMode === "lessons" ? "active" : ""}" id="mode-lessons">Nội dung bài học</button>
        <button class="seg-btn ${state.theoryMode === "interactive" ? "active" : ""}" id="mode-interactive">🎙 Bài giảng tương tác</button>
        <button class="seg-btn ${state.theoryMode === "youtube" ? "active" : ""}" id="mode-youtube">Video bài giảng YouTube (${ytCount})</button>
      </div>
    </div>

    <div id="theory-body"></div>
  `;

  const confirmLeaveTheoryEdit = () => {
    if (!state.theoryEditing || !state.theoryEditDirty) return true;
    return window.confirm("Bạn có thay đổi Lý thuyết chưa lưu. Chuyển chế độ sẽ bỏ qua chỉnh sửa chưa lưu?");
  };

  container.querySelector("#mode-lessons")?.addEventListener("click", () => {
    if (!confirmLeaveTheoryEdit()) return;
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    state.theoryMode = "lessons";
    state.theoryEditing = false;
    state.theoryEditSectionIdx = null;
    state.theoryEditDirty = false;
    state.interactiveStudioOpen = false;
    syncCurrentUrl(false);
    renderTheoryTab(container);
  });
  container.querySelector("#mode-interactive")?.addEventListener("click", () => {
    if (!confirmLeaveTheoryEdit()) return;
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    state.theoryMode = "interactive";
    state.theoryEditing = false;
    state.theoryEditSectionIdx = null;
    state.theoryEditDirty = false;
    state.interactiveStudioOpen = false;
    state.interactivePlayUid = "";
    syncCurrentUrl(false);
    renderTheoryTab(container);
  });
  container.querySelector("#mode-youtube")?.addEventListener("click", () => {
    if (!confirmLeaveTheoryEdit()) return;
    stopInteractiveLectureAudio();
    stopInteractiveStudioTimers();
    state.theoryMode = "youtube";
    state.theoryEditing = false;
    state.theoryEditSectionIdx = null;
    state.theoryEditDirty = false;
    state.interactiveStudioOpen = false;
    syncCurrentUrl(false);
    renderTheoryTab(container);
  });

  const bodyEl = container.querySelector("#theory-body");

  if (state.theoryMode === "interactive") {
    const canManageInteractive =
      (state.user?.role === "admin" || state.user?.role === "teacher") && !state.teacherPreviewAsStudent;
    if (state.interactiveStudioOpen && canManageInteractive) {
      mountInteractiveLectureStudio(bodyEl, {
        activeTopic: topic,
        topicsList: state.topicsList || [],
        initialEditUid: state.interactiveEditUid || "",
        onBackToPlayer: () => {
          state.interactiveStudioOpen = false;
          state.interactiveEditUid = "";
          renderTheoryTab(container);
        },
        onOpenPlayerLecture: (luid) => {
          state.interactiveStudioOpen = false;
          state.interactiveEditUid = "";
          state.interactivePlayUid = luid || "";
          renderTheoryTab(container);
        },
        showToast,
      });
    } else {
      const initPlay = state.interactivePlayUid || "";
      state.interactivePlayUid = "";
      mountInteractiveLectureView(bodyEl, topic, {
        user: state.user,
        canManage: canManageInteractive,
        initialLectureUid: initPlay,
        onOpenStudio: (editUid = "") => {
          state.interactiveStudioOpen = true;
          state.interactiveEditUid = editUid || "";
          renderTheoryTab(container);
        },
        showToast,
      });
    }
    return;
  }

  if (state.theoryMode === "youtube") {
    mountYoutubeLibrary(bodyEl, topic, {
      canManage: canManageYt,
      onTopicUpdated: (updated) => {
        state.activeTopic = updated;
        if (updated?.id) state.topicCache[updated.id] = updated;
      },
      showToast,
    });
    return;
  }

  if (state.theoryEditing && canEditTheory) {
    bodyEl.innerHTML = `
      <div class="sticky-sentinel" data-sticky-sub-sentinel aria-hidden="true"></div>
      <div class="lesson-tabs-bar sticky-subnav">
        <div class="sticky-lessons-list">
          ${lessons
            .map((l) => {
              const lSecs = l.sections || [];
              const lSet = state.theorySectionsByLesson[l.id] || new Set();
              const lDone = lSecs.length > 0 ? lSecs.every((_, i) => lSet.has(`sec-${i}`)) : state.completedLessonIds.has(l.id);
              return `
                <button class="lesson-pill-tab ${l.id === activeLesson.id ? "active" : ""}" data-lesson-id="${l.id}" title="${escapeHtml(l.number)}: ${escapeHtml(l.title)}">
                  <span class="lesson-pill-short">${escapeHtml(l.number)}${lDone ? " ✓" : ""}</span>
                  <span class="lesson-pill-full">${escapeHtml(l.number)}: ${escapeHtml(l.title)}${lDone ? " ✓" : ""}</span>
                </button>
              `;
            })
            .join("")}
        </div>
        ${renderQuickTabsMiniHtml("theory")}
      </div>
      <div id="theory-inline-editor-mount"></div>
    `;

    bodyEl.querySelectorAll("[data-lesson-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextLid = btn.dataset.lessonId;
        if (nextLid === state.activeLessonId) return;
        if (
          state.theoryEditDirty &&
          !window.confirm("Bạn có thay đổi chưa lưu ở bài hiện tại. Chuyển sang bài khác và bỏ thay đổi chưa lưu?")
        ) {
          return;
        }
        state.activeLessonId = nextLid;
        state.theoryEditSectionIdx = null;
        state.theoryEditDirty = false;
        syncCurrentUrl(false);
        renderTheoryTab(container);
      });
    });

    mountInlineTheoryEditor(bodyEl.querySelector("#theory-inline-editor-mount"), {
      topic,
      lessonId: activeLesson.id,
      initialSectionIdx: state.theoryEditSectionIdx,
      showToast,
      onDirtyChange: (d) => {
        state.theoryEditDirty = Boolean(d);
      },
      onAutoSaved: (updatedTopic, updatedAt) => {
        state.activeTopic = updatedTopic;
        if (updatedTopic?.id) {
          state.topicCache[updatedTopic.id] = updatedTopic;
          const metaItem = (state.topicsList || []).find((t) => t.id === updatedTopic.id);
          if (metaItem && updatedAt) metaItem.updated_at = updatedAt;
        }
      },
      onSaved: (updatedTopic, updatedAt) => {
        state.activeTopic = updatedTopic;
        if (updatedTopic?.id) {
          state.topicCache[updatedTopic.id] = updatedTopic;
          const metaItem = (state.topicsList || []).find((t) => t.id === updatedTopic.id);
          if (metaItem && updatedAt) metaItem.updated_at = updatedAt;
        }
        state.theoryEditing = false;
        state.theoryEditSectionIdx = null;
        state.theoryEditDirty = false;
        renderTheoryTab(container);
      },
      onCancel: () => {
        state.theoryEditing = false;
        state.theoryEditSectionIdx = null;
        state.theoryEditDirty = false;
        renderTheoryTab(container);
      },
    });
    setupStickyNavigation();
    return;
  }

  const lessonSections = activeLesson.sections || [];
  const totalSections = lessonSections.length;
  if (!state.theorySectionsByLesson[activeLesson.id]) {
    state.theorySectionsByLesson[activeLesson.id] = new Set();
  }
  const checkedSet = state.theorySectionsByLesson[activeLesson.id];
  const checkedSectionsCount = lessonSections.filter((_, idx) => checkedSet.has(`sec-${idx}`)).length;
  const isDone = totalSections > 0 ? checkedSectionsCount >= totalSections : state.completedLessonIds.has(activeLesson.id);
  const theoryPct = totalSections > 0 ? Math.round((checkedSectionsCount * 1000) / totalSections) / 10 : 0;
  const lessonStatusBadge =
    checkedSectionsCount === 0
      ? `<span class="pill pill-muted">Chưa học</span>`
      : checkedSectionsCount < totalSections
      ? `<span class="pill pill-amber">Đang học (${theoryPct}%)</span>`
      : `<span class="pill pill-green">✓ Hoàn thành bài</span>`;

  const allLessonBlocks = lessonSections.flatMap((sec) => sec.blocks || []);
  const lessonInteractiveIds = collectInteractiveUnitIds(allLessonBlocks);

  // Render trước các khối bài học để cập nhật bộ đếm câu hỏi bài tập trong unitStatsRegistry
  const secAutoNums = computeSectionAutoNumbers(lessonSections);
  const sectionsHtml = lessonSections
    .map((sec, sIdx) => {
      const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
      const secKey = `sec-${sIdx}`;
      const secHeading = (sec.heading || `Mục ${sIdx + 1}`).trim();
      const isSecChecked = checkedSet.has(secKey);
      const secMeta = getSectionRenderMeta(sec, secAutoNums[sIdx] || "");
      const secBlocksHtml = (sec.blocks || []).length
        ? renderDocumentBlocks(sec.blocks, false)
        : `<ul style="margin:0;padding-left:20px;color:var(--text-secondary);">${(sec.points || []).map((pt) => `<li>${formatBioHtml(pt)}</li>`).join("")}</ul>`;
      return `
        <section class="theory-section ${isYccd ? "yccd-box" : ""} ${!isTeacherPreview && isSecChecked ? "is-sec-done" : ""} ${secMeta.sectionClass}"${secMeta.sectionInlineStyle ? ` style="${secMeta.sectionInlineStyle}"` : ""} data-section-key="${secKey}" data-section-heading="${escapeHtml(secHeading)}">
          <div class="theory-sec-head">
            <h3${secMeta.headingClass ? ` class="${secMeta.headingClass}"` : ""}${secMeta.headingInlineStyle ? ` style="${secMeta.headingInlineStyle}"` : ""}>${secMeta.displayHeadingHtml}</h3>
            <div class="theory-sec-head-actions">
              ${canEditTheory
          ? `<button type="button" class="q-edit-btn" data-edit-theory-sec="${sIdx}" title="Chỉnh sửa nhanh đề mục này">✏️ Sửa mục</button>`
          : ""
        }
              ${!isTeacherPreview
          ? `<button type="button" class="theory-chk-btn ${isSecChecked ? "is-checked" : ""}" data-toggle-theory-sec="${secKey}" data-sec-heading="${escapeHtml(secHeading)}" aria-pressed="${isSecChecked}" title="${isSecChecked ? "Nhấn để bỏ đánh dấu đã học đề mục này" : "Nhấn để đánh dấu đã hoàn thành đề mục này"}">
                     <span class="theory-chk-box">${isSecChecked ? "✓" : ""}</span>
                     <span>${isSecChecked ? "Đã học" : "Đánh dấu đã học"}</span>
                   </button>`
          : ""
        }
            </div>
          </div>
          ${secBlocksHtml}
        </section>
      `;
    })
    .join("");

  const exSum = getLessonExerciseSummary(lessonInteractiveIds);

  bodyEl.innerHTML = `
    <div class="sticky-sentinel" data-sticky-sub-sentinel aria-hidden="true"></div>
    <div class="lesson-tabs-bar sticky-subnav">
      <div class="sticky-lessons-list">
        ${lessons
      .map((l) => {
        const lSecs = l.sections || [];
        const lSet = state.theorySectionsByLesson[l.id] || new Set();
        const lDone = lSecs.length > 0 ? lSecs.every((_, i) => lSet.has(`sec-${i}`)) : state.completedLessonIds.has(l.id);
        return `
            <button class="lesson-pill-tab ${l.id === activeLesson.id ? "active" : ""}" data-lesson-id="${l.id}" title="${escapeHtml(l.number)}: ${escapeHtml(l.title)}">
              <span class="lesson-pill-short">${escapeHtml(l.number)}${lDone ? " ✓" : ""}</span>
              <span class="lesson-pill-full">${escapeHtml(l.number)}: ${escapeHtml(l.title)}${lDone ? " ✓" : ""}</span>
            </button>
          `;
      })
      .join("")}
      </div>
      ${renderQuickTabsMiniHtml("theory")}
    </div>

    <article class="card prose-article ${isTeacherPreview ? "is-teacher-preview" : ""}">
      <div class="lesson-article-head">
        <div class="lesson-article-title-col">
          <div class="lesson-article-badges">
            <span class="pill pill-primary">${escapeHtml(activeLesson.number)}</span>
            ${isTeacherPreview ? `<span class="pill pill-amber">👁 Xem trước bài giảng (Giáo viên)</span>` : `<span id="theory-lesson-status-pill">${lessonStatusBadge}</span>`}
          </div>
          <h2 class="lesson-article-title">${formatBioHtml(activeLesson.title)}</h2>
        </div>
        <div class="lesson-head-actions">
          ${canEditTheory
      ? `<button type="button" class="btn btn-sm btn-secondary te-enter-btn" id="btn-edit-theory-lesson" title="Chỉnh sửa trực tiếp nội dung, ký tự Sinh học, bảng và hình ảnh của bài này">
                 ✏️ Sửa lý thuyết
               </button>`
      : ""
    }
          ${!isTeacherPreview
      ? `<button class="btn btn-sm lesson-mark-all-btn ${isDone ? "is-done" : "btn-primary"}" id="btn-mark-lesson">
                 ${isDone ? "✓ Đã hoàn thành cả bài (Nhấn để bỏ)" : "☑ Đánh dấu hoàn thành cả bài"}
               </button>`
      : ""
    }
        </div>
      </div>

      ${!isTeacherPreview
      ? `
            <!-- Thẻ Tiến độ riêng biệt: Lý thuyết vs Bài tập vận dụng trong bài -->
            <div class="lesson-prog-card" id="theory-lesson-prog-card">
              <div class="lesson-prog-item">
                <div class="lesson-prog-head">
                  <span class="lesson-prog-lbl">📘 Tiến độ Lý thuyết (đánh dấu từng đề mục)</span>
                  <strong id="theory-sec-progress-text">${checkedSectionsCount}/${totalSections} đề mục (${theoryPct}%)</strong>
                </div>
                <div class="progress-bar-track"><div class="progress-bar-fill" id="theory-sec-progress-bar" style="width:${Math.min(100, theoryPct)}%;"></div></div>
              </div>
              ${exSum.totalItems > 0
        ? `
                <div class="lesson-prog-item">
                  <div class="lesson-prog-head">
                    <span class="lesson-prog-lbl">✍️ Tiến độ Bài tập trong bài</span>
                    <strong id="theory-ex-progress-text">${exSum.answeredItems}/${exSum.totalItems} câu (${exSum.completionPct}%) · Tỉ lệ đúng: ${exSum.accuracyPct !== null ? `${exSum.accuracyPct}%` : "Chưa chấm"}</strong>
                  </div>
                  <div class="progress-bar-track"><div class="progress-bar-fill fill-blue" id="theory-ex-progress-bar" style="width:${Math.min(100, exSum.completionPct)}%;"></div></div>
                </div>
              `
        : ""
      }
            </div>

            ${renderInteractiveToolbar(lessonInteractiveIds, `bài ${activeLesson.number}`)}
          `
      : ""
    }

      ${sectionsHtml}

      <div id="lesson-interactive-sim"></div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:24px;padding-top:16px;border-top:1px solid var(--border);flex-wrap:wrap;gap:10px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-soft btn-sm" id="btn-open-interactive-from-lesson">🎙 Xem Bài giảng tương tác</button>
          <button class="btn btn-secondary btn-sm" id="btn-open-yt-from-lesson">Xem Video YouTube của chủ đề</button>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-goto-review-from-lesson">${isTeacherPreview ? "Mở Ngân hàng câu hỏi →" : "Chuyển sang Hệ thống ôn tập →"}</button>
      </div>
    </article>
  `;

  const updateTheoryExerciseStatsDom = (sum) => {
    const txtEl = bodyEl.querySelector("#theory-ex-progress-text");
    const barEl = bodyEl.querySelector("#theory-ex-progress-bar");
    if (txtEl && sum) {
      txtEl.textContent = `${sum.answeredItems}/${sum.totalItems} câu (${sum.completionPct}%) · Tỉ lệ đúng: ${sum.accuracyPct !== null ? `${sum.accuracyPct}%` : "Chưa chấm"}`;
    }
    if (barEl && sum) {
      barEl.style.width = `${Math.min(100, sum.completionPct || 0)}%`;
    }
  };

  if (!isTeacherPreview) {
    bindInteractiveExerciseEvents(bodyEl, lessonInteractiveIds, () => renderTheoryTab(container), {
      topicId: topic.id,
      sourceTab: "theory",
      scopeKey: activeLesson.id,
      lessonLabel: `${activeLesson.number}: ${activeLesson.title}`,
      showToast,
      onStatsChanged: updateTheoryExerciseStatsDom,
    });
  }

  // Đánh dấu / bỏ đánh dấu từng đề mục lý thuyết độc lập (lưu ngay về máy chủ)
  bodyEl.querySelectorAll("[data-toggle-theory-sec]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const secKey = btn.dataset.toggleTheorySec;
      const secHeading = btn.dataset.secHeading || secKey;
      const curSet = state.theorySectionsByLesson[activeLesson.id] || new Set();
      const nextCompleted = !curSet.has(secKey);
      btn.disabled = true;
      try {
        const res = await api.toggleTheorySection({
          topic_id: topic.id,
          lesson_id: activeLesson.id,
          lesson_number: activeLesson.number || "",
          lesson_title: activeLesson.title || "",
          section_key: secKey,
          section_heading: secHeading,
          completed: nextCompleted,
          total_sections: totalSections,
        });
        const nextSet = new Set(res.done_section_keys || []);
        state.theorySectionsByLesson[activeLesson.id] = nextSet;
        if (res.lesson_completed) {
          state.completedLessonIds.add(activeLesson.id);
        } else {
          state.completedLessonIds.delete(activeLesson.id);
        }
        clientCache.invalidateTeacherData();

        // Cập nhật UI tức thì mà không làm mất vị trí cuộn
        btn.classList.toggle("is-checked", nextCompleted);
        btn.setAttribute("aria-pressed", String(nextCompleted));
        btn.innerHTML = `<span class="theory-chk-box">${nextCompleted ? "✓" : ""}</span><span>${nextCompleted ? "Đã học" : "Đánh dấu đã học"}</span>`;
        btn.closest("section.theory-section")?.classList.toggle("is-sec-done", nextCompleted);

        const cnt = res.studied_sections ?? nextSet.size;
        const pct = res.theory_pct ?? (totalSections > 0 ? Math.round((cnt * 1000) / totalSections) / 10 : 0);
        const secTxt = bodyEl.querySelector("#theory-sec-progress-text");
        const secBar = bodyEl.querySelector("#theory-sec-progress-bar");
        const statusHost = bodyEl.querySelector("#theory-lesson-status-pill");
        if (secTxt) secTxt.textContent = `${cnt}/${totalSections} đề mục (${pct}%)`;
        if (secBar) secBar.style.width = `${Math.min(100, pct)}%`;
        if (statusHost) {
          statusHost.innerHTML =
            cnt === 0
              ? `<span class="pill pill-muted">Chưa học</span>`
              : cnt < totalSections
              ? `<span class="pill pill-amber">Đang học (${pct}%)</span>`
              : `<span class="pill pill-green">✓ Hoàn thành bài</span>`;
        }
        const markBtn = bodyEl.querySelector("#btn-mark-lesson");
        if (markBtn) {
          const allDone = Boolean(res.lesson_completed);
          markBtn.className = `btn btn-sm lesson-mark-all-btn ${allDone ? "is-done" : "btn-primary"}`;
          markBtn.textContent = allDone ? "✓ Đã hoàn thành cả bài (Nhấn để bỏ)" : "☑ Đánh dấu hoàn thành cả bài";
        }
        if (nextCompleted && res.lesson_completed) {
          showToast(`🎉 Bạn đã hoàn thành 100% đề mục Lý thuyết của ${activeLesson.number}!`, "success");
        }
      } catch (err) {
        showToast(err.message || "Không thể lưu trạng thái đề mục.", "error");
      } finally {
        btn.disabled = false;
      }
    });
  });

  if (canEditTheory) {
    bodyEl.querySelector("#btn-edit-theory-lesson")?.addEventListener("click", () => {
      state.theoryEditing = true;
      state.theoryEditSectionIdx = null;
      state.theoryEditDirty = false;
      renderTheoryTab(container);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    bodyEl.querySelectorAll("[data-edit-theory-sec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.theoryEditing = true;
        state.theoryEditSectionIdx = Number(btn.dataset.editTheorySec);
        state.theoryEditDirty = false;
        renderTheoryTab(container);
      });
    });
  }

  if (activeLesson.interactive_diagram) {
    mountInteractiveDiagram(bodyEl.querySelector("#lesson-interactive-sim"), activeLesson.interactive_diagram);
  }

  bodyEl.querySelectorAll("[data-lesson-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeLessonId = btn.dataset.lessonId;
      syncCurrentUrl(false);
      renderTheoryTab(container);
      const activePill = container.querySelector(`[data-lesson-id="${CSS.escape(state.activeLessonId)}"]`);
      activePill?.scrollIntoView({ inline: "nearest", block: "nearest" });
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  bodyEl.querySelector("#btn-mark-lesson")?.addEventListener("click", async () => {
    const curSet = state.theorySectionsByLesson[activeLesson.id] || new Set();
    const currentlyAllDone = totalSections > 0 ? lessonSections.every((_, i) => curSet.has(`sec-${i}`)) : state.completedLessonIds.has(activeLesson.id);
    const targetCompleted = !currentlyAllDone;
    try {
      for (let sIdx = 0; sIdx < lessonSections.length; sIdx += 1) {
        const sec = lessonSections[sIdx];
        const secKey = `sec-${sIdx}`;
        const secHeading = (sec.heading || `Mục ${sIdx + 1}`).trim();
        await api.toggleTheorySection({
          topic_id: topic.id,
          lesson_id: activeLesson.id,
          lesson_number: activeLesson.number || "",
          lesson_title: activeLesson.title || "",
          section_key: secKey,
          section_heading: secHeading,
          completed: targetCompleted,
          total_sections: totalSections,
        });
      }
      if (targetCompleted) {
        state.completedLessonIds.add(activeLesson.id);
        state.theorySectionsByLesson[activeLesson.id] = new Set(lessonSections.map((_, i) => `sec-${i}`));
        showToast(`Đã đánh dấu hoàn thành tất cả ${totalSections} đề mục của ${activeLesson.number}.`, "success");
      } else {
        state.completedLessonIds.delete(activeLesson.id);
        state.theorySectionsByLesson[activeLesson.id] = new Set();
        showToast(`Đã bỏ đánh dấu hoàn thành của ${activeLesson.number}.`, "info");
      }
      clientCache.invalidateTeacherData();
      renderTheoryTab(container);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  bodyEl.querySelector("#btn-open-interactive-from-lesson")?.addEventListener("click", () => {
    state.theoryMode = "interactive";
    state.interactiveStudioOpen = false;
    syncCurrentUrl(false);
    renderTheoryTab(container);
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  bodyEl.querySelector("#btn-open-yt-from-lesson")?.addEventListener("click", () => {
    state.theoryMode = "youtube";
    syncCurrentUrl(false);
    renderTheoryTab(container);
  });

  bodyEl.querySelector("#btn-goto-review-from-lesson")?.addEventListener("click", () => {
    state.activeTab = "review";
    syncCurrentUrl(false);
    render();
  });

  setupStickyNavigation();
}

// ================== TAB 2: HỆ THỐNG KIẾN THỨC ==================
function renderKnowledgeTab(container) {
  let topic = state.activeTopic;
  if (topic?.study_locked_during_exam) {
    renderStudyLockedCard(container, topic, "Hệ thống kiến thức");
    return;
  }
  const canEditKnowledge = state.user?.role === "admin" && !state.teacherPreviewAsStudent;
  if (!canEditKnowledge) {
    state.knowledgeEditing = false;
    state.knowledgeEditDirty = false;
  }

  let unmountKsEditor = null;
  const cleanupKsEditor = () => {
    if (typeof unmountKsEditor === "function") {
      try {
        unmountKsEditor();
      } catch {}
      unmountKsEditor = null;
    }
  };

  const confirmLeaveKsEdit = () => {
    if (!state.knowledgeEditing || !state.knowledgeEditDirty) return true;
    return window.confirm("Bạn có thay đổi chưa lưu ở Hệ thống kiến thức. Bạn chắc chắn muốn rời đi và bỏ thay đổi chưa lưu?");
  };

  const draw = () => {
    cleanupKsEditor();
    topic = state.activeTopic;
    const ks = topic?.knowledge_system || {};
    const units = Array.isArray(ks.units) ? ks.units : [];
    if (!units.length && !(ks.mindmap?.branches || []).length && !canEditKnowledge) {
      container.innerHTML = `<div class="empty-state"><div class="empty-state-title">Chưa có dữ liệu Hệ thống kiến thức</div></div>`;
      return;
    }

    let ksMode = units.length || state.knowledgeEditing
      ? state.knowledgeMode === "mindmap"
        ? "mindmap"
        : "source"
      : "mindmap";
    let activeUnitIdx = Math.min(Math.max(0, Number(state.knowledgeUnitIdx || 0)), Math.max(0, units.length - 1));
    state.knowledgeMode = ksMode;
    state.knowledgeUnitIdx = activeUnitIdx;

    container.innerHTML = `
      <div class="page-header bio-page-header has-banner">
        ${renderTopicBannerLayer(topic)}
        <div class="bio-page-header-main">
          <div class="bio-topic-kicker">
            <span class="bio-kicker-dot"></span>
            <span>HỆ THỐNG HOÁ KIẾN THỨC SINH HỌC 12</span>
          </div>
          <h1>${formatBioHtml(topic.title)}</h1>
          <div class="bio-header-meta">
            <span class="pill pill-primary">${units.length} phiếu bài học</span>
            <span class="pill pill-muted">${(ks.flashcards || []).length} thẻ ghi nhớ</span>
          </div>
        </div>
        <div class="segmented bio-mode-segmented">
          ${units.length || canEditKnowledge ? `<button class="seg-btn ${ksMode === "source" ? "active" : ""}" id="ks-mode-source">Phiếu hệ thống kiến thức</button>` : ""}
          <button class="seg-btn ${ksMode === "mindmap" ? "active" : ""}" id="ks-mode-mindmap">Sơ đồ &amp; Thẻ ghi nhớ</button>
        </div>
      </div>

      <div id="ks-body"></div>
    `;

    container.querySelector("#ks-mode-source")?.addEventListener("click", () => {
      if (!confirmLeaveKsEdit()) return;
      state.knowledgeMode = "source";
      state.knowledgeEditing = false;
      state.knowledgeEditDirty = false;
      syncCurrentUrl(false);
      draw();
    });
    container.querySelector("#ks-mode-mindmap")?.addEventListener("click", () => {
      if (!confirmLeaveKsEdit()) return;
      state.knowledgeMode = "mindmap";
      state.knowledgeEditing = false;
      state.knowledgeEditDirty = false;
      syncCurrentUrl(false);
      draw();
    });

    const bodyEl = container.querySelector("#ks-body");

    if (ksMode === "source" && state.knowledgeEditing && canEditKnowledge) {
      bodyEl.innerHTML = `
        <div class="sticky-sentinel" data-sticky-sub-sentinel aria-hidden="true"></div>
        <div class="lesson-tabs-bar sticky-subnav">
          <div class="sticky-lessons-list">
            ${units
              .map(
                (u, i) => `
              <button class="lesson-pill-tab ${i === activeUnitIdx ? "active" : ""}" data-ks-unit="${i}" title="${escapeHtml(u.lesson_number)}: ${escapeHtml(u.lesson_title)}">
                <span class="lesson-pill-short">${escapeHtml(u.lesson_number)}</span>
                <span class="lesson-pill-full">${escapeHtml(u.lesson_number)}: ${escapeHtml(u.lesson_title)}</span>
              </button>
            `
              )
              .join("")}
          </div>
          ${renderQuickTabsMiniHtml("knowledge")}
        </div>
        <div id="ks-inline-editor-mount"></div>
      `;

      bodyEl.querySelectorAll("[data-ks-unit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextIdx = Number(btn.dataset.ksUnit);
          if (nextIdx === activeUnitIdx) return;
          if (!confirmLeaveKsEdit()) return;
          state.knowledgeUnitIdx = nextIdx;
          state.knowledgeEditDirty = false;
          syncCurrentUrl(false);
          draw();
        });
      });

      unmountKsEditor = mountKnowledgeUnitEditor(bodyEl.querySelector("#ks-inline-editor-mount"), {
        topic,
        unitIdx: activeUnitIdx,
        isNewUnit: units.length === 0,
        showToast,
        onDirtyChange: (d) => {
          state.knowledgeEditDirty = Boolean(d);
        },
        onAutoSaved: (updatedTopic, updatedAt) => {
          state.activeTopic = updatedTopic;
          if (updatedTopic?.id) {
            state.topicCache[updatedTopic.id] = updatedTopic;
            const metaItem = (state.topicsList || []).find((t) => t.id === updatedTopic.id);
            if (metaItem && updatedAt) metaItem.updated_at = updatedAt;
          }
        },
        onSaved: (updatedTopic, updatedAt, savedIdx) => {
          state.activeTopic = updatedTopic;
          if (updatedTopic?.id) {
            state.topicCache[updatedTopic.id] = updatedTopic;
            const metaItem = (state.topicsList || []).find((t) => t.id === updatedTopic.id);
            if (metaItem && updatedAt) metaItem.updated_at = updatedAt;
          }
          if (typeof savedIdx === "number" && savedIdx >= 0) {
            state.knowledgeUnitIdx = savedIdx;
          }
          state.knowledgeEditing = false;
          state.knowledgeEditDirty = false;
          draw();
        },
        onCancel: () => {
          state.knowledgeEditing = false;
          state.knowledgeEditDirty = false;
          draw();
        },
      });
      setupStickyNavigation();
      return;
    }

    if (ksMode === "source" && (units.length || canEditKnowledge)) {
      if (!units.length) {
        bodyEl.innerHTML = `
          <div class="card" style="text-align:center;padding:32px;">
            <p style="margin:0 0 12px;color:var(--text-secondary);">Chủ đề này chưa có phiếu Hệ thống kiến thức nào.</p>
            <button type="button" class="btn btn-primary" id="btn-edit-ks-unit">＋ Tạo phiếu Hệ thống kiến thức</button>
          </div>
        `;
        bodyEl.querySelector("#btn-edit-ks-unit")?.addEventListener("click", () => {
          state.knowledgeEditing = true;
          state.knowledgeEditDirty = false;
          draw();
        });
        return;
      }

      const unit = units[activeUnitIdx] || units[0];
      const hasStyledSections = Array.isArray(unit.sections) && unit.sections.length > 0;
      const allUnitBlocks = hasStyledSections
        ? unit.sections.flatMap((s) => s.blocks || [])
        : unit.blocks || [];
      const unitInteractiveIds = collectInteractiveUnitIds(allUnitBlocks);
      const isTeacherKsPreview = state.user?.role === "teacher";

      let renderedBlocksHtml = "";
      if (hasStyledSections) {
        const autoNums = computeSectionAutoNumbers(unit.sections);
        renderedBlocksHtml = unit.sections
          .map((sec, sIdx) => {
            const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
            const meta = getSectionRenderMeta(sec, autoNums[sIdx] || "");
            const hideDefaultWrap =
              unit.sections.length === 1 &&
              String(sec.heading || "").trim() === "Nội dung phiếu hệ thống kiến thức" &&
              (!sec.sec_style || !Object.keys(sec.sec_style).length);
            return `
              <section class="theory-section ${isYccd ? "yccd-box" : ""} ${meta.sectionClass}"${meta.sectionInlineStyle ? ` style="${meta.sectionInlineStyle}"` : ""}>
                ${hideDefaultWrap
                  ? ""
                  : `
                    <div class="theory-sec-head">
                      <h3${meta.headingClass ? ` class="${meta.headingClass}"` : ""}${meta.headingInlineStyle ? ` style="${meta.headingInlineStyle}"` : ""}>${meta.displayHeadingHtml}</h3>
                    </div>
                  `
                }
                ${renderDocumentBlocks(sec.blocks || [], !isTeacherKsPreview)}
              </section>
            `;
          })
          .join("");
      } else {
        renderedBlocksHtml = renderDocumentBlocks(unit.blocks, !isTeacherKsPreview);
      }

      const ksSum = getLessonExerciseSummary(unitInteractiveIds);

      const renderKsStatsHtml = (sum) => `
        <div class="ks-stats-grid">
          <div class="ks-stat-box"><span>Tổng số câu</span><strong>${sum.totalItems}</strong></div>
          <div class="ks-stat-box is-blue"><span>Đã làm</span><strong>${sum.answeredItems}</strong></div>
          <div class="ks-stat-box is-gray"><span>Chưa làm</span><strong>${sum.unansweredItems}</strong></div>
          <div class="ks-stat-box is-green"><span>Đúng</span><strong>${sum.gradedItems > 0 ? sum.correctItems : "—"}</strong></div>
          <div class="ks-stat-box is-red"><span>Sai</span><strong>${sum.gradedItems > 0 ? sum.wrongItems : "—"}</strong></div>
          <div class="ks-stat-box"><span>Hoàn thành</span><strong>${sum.completionPct}%</strong></div>
          <div class="ks-stat-box is-teal"><span>Tỉ lệ đúng</span><strong>${sum.accuracyPct !== null ? `${sum.accuracyPct}%` : "Chưa chấm"}</strong></div>
        </div>
        <div class="ks-legend-bar">
          <span class="ex-q-state ex-st-empty">Chưa làm</span>
          <span class="ex-q-state ex-st-answered">Đã làm</span>
          <span class="ex-q-state ex-st-correct">Đúng</span>
          <span class="ex-q-state ex-st-wrong">Sai</span>
          <span class="ks-legend-note">Hoàn thành đủ 100% câu hỏi trong phiếu để mở khóa nút <strong>Kiểm tra đáp án</strong> (bài làm tự lưu lên máy chủ).</span>
        </div>
      `;

      bodyEl.innerHTML = `
        <div class="sticky-sentinel" data-sticky-sub-sentinel aria-hidden="true"></div>
        <div class="lesson-tabs-bar sticky-subnav">
          <div class="sticky-lessons-list">
            ${units
          .map(
            (u, i) => `
              <button class="lesson-pill-tab ${i === activeUnitIdx ? "active" : ""}" data-ks-unit="${i}" title="${escapeHtml(u.lesson_number)}: ${escapeHtml(u.lesson_title)}">
                <span class="lesson-pill-short">${escapeHtml(u.lesson_number)}</span>
                <span class="lesson-pill-full">${escapeHtml(u.lesson_number)}: ${escapeHtml(u.lesson_title)}</span>
              </button>
            `
          )
          .join("")}
          </div>
          ${renderQuickTabsMiniHtml("knowledge")}
        </div>

        <article class="card prose-article prose-article-wide ${isTeacherKsPreview ? "is-teacher-preview" : ""}">
          <div style="margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div style="flex:1 1 280px;min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="pill pill-primary">${escapeHtml(unit.lesson_number)}</span>
                ${isTeacherKsPreview ? `<span class="pill pill-amber">👁 Chế độ Xem trước Phiếu kiến thức (Giáo viên)</span>` : ""}
              </div>
              <h2 style="margin:6px 0 4px;font-size:1.2rem;">${formatBioHtml(unit.lesson_title)}</h2>
              <p style="margin:0;font-size:0.84rem;color:var(--text-muted);">${isTeacherKsPreview ? "Giáo viên xem trước cấu trúc phiếu học tập để phục vụ giảng dạy trên lớp (không làm bài với vai trò học sinh)." : "Học sinh hoàn thành tất cả các ô trả lời để mở khóa <strong>Kiểm tra đáp án</strong> và xem kết quả đúng ngay kế bên."}</p>
            </div>
            ${canEditKnowledge
              ? `<button type="button" class="btn btn-sm btn-secondary te-enter-btn" id="btn-edit-ks-unit" title="Chỉnh sửa trực tiếp phiếu Hệ thống kiến thức bằng trình soạn thảo Word + Notion">
                   ✏️ Sửa HTKT
                 </button>`
              : ""
            }
          </div>
          ${!isTeacherKsPreview ? `<div class="ks-stats-card" id="ks-stats-card">${renderKsStatsHtml(ksSum)}</div>${renderInteractiveToolbar(unitInteractiveIds, `phiếu ${unit.lesson_number}`)}` : ""}
          ${renderedBlocksHtml}
        </article>
      `;

      if (canEditKnowledge) {
        bodyEl.querySelector("#btn-edit-ks-unit")?.addEventListener("click", () => {
          state.knowledgeEditing = true;
          state.knowledgeEditDirty = false;
          draw();
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      }

      if (!isTeacherKsPreview) {
        bindInteractiveExerciseEvents(bodyEl, unitInteractiveIds, draw, {
          topicId: topic.id,
          sourceTab: "knowledge",
          scopeKey: `ks-${activeUnitIdx}`,
          lessonLabel: `${unit.lesson_number || ""}: ${unit.lesson_title || ""}`.replace(/^:\s*/, ""),
          showToast,
          onStatsChanged: (sum) => {
            const cardEl = bodyEl.querySelector("#ks-stats-card");
            if (cardEl && sum) cardEl.innerHTML = renderKsStatsHtml(sum);
          },
        });
      }

      bodyEl.querySelectorAll("[data-ks-unit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeUnitIdx = Number(btn.dataset.ksUnit);
          state.knowledgeUnitIdx = activeUnitIdx;
          syncCurrentUrl(false);
          draw();
          const activePill = container.querySelector(`[data-ks-unit="${activeUnitIdx}"]`);
          activePill?.scrollIntoView({ inline: "nearest", block: "nearest" });
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      });
      setupStickyNavigation();
      return;
    }

    bodyEl.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:20px;">
        <section class="card">
          <h3 class="card-title">Sơ đồ tổng hợp theo bài</h3>
          <div class="mindmap-grid">
            ${(ks.mindmap?.branches || [])
        .map(
          (br) => `
                <div class="mindmap-branch">
                  <div class="mindmap-branch-head" data-toggle-branch="${br.id}">
                    <span>${formatBioHtml(br.title)}</span>
                    <span style="color:var(--text-muted);">▾</span>
                  </div>
                  <div class="mindmap-branch-body" id="branch-body-${br.id}">
                    <ul>
                      ${(br.nodes || []).map((n) => `<li>${formatBioHtml(n)}</li>`).join("")}
                    </ul>
                  </div>
                </div>
              `
        )
        .join("")}
          </div>
        </section>

        ${(ks.formulas || []).length
        ? `
              <section class="card">
                <h3 class="card-title">Công thức &amp; Quy tắc trọng tâm</h3>
                <div class="formula-grid">
                  ${ks.formulas
          .map(
            (f) => `
                      <div class="formula-card">
                        <strong style="font-size:0.86rem;">${formatBioHtml(f.name)}</strong>
                        <div class="formula-expr">${formatBioHtml(f.expression)}</div>
                      </div>
                    `
          )
          .join("")}
                </div>
              </section>
            `
        : ""
      }

        ${(ks.flashcards || []).length
        ? `
              <section class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                  <h3 class="card-title" style="margin:0;">Thẻ ghi nhớ nhanh</h3>
                  <span class="pill pill-muted">Nhấn vào thẻ để lật</span>
                </div>
                <div class="flashcard-grid">
                  ${ks.flashcards
          .map(
            (fc, i) => `
                      <div class="flashcard" data-fc-idx="${i}">
                        <span class="pill pill-primary" data-fc-tag>Thẻ ${i + 1}</span>
                        <div style="font-weight:600;margin:10px 0;font-size:0.9rem;" data-fc-text>${formatBioHtml(fc.front)}</div>
                        <small style="color:var(--text-muted);" data-fc-hint>Xem nội dung</small>
                      </div>
                    `
          )
          .join("")}
                </div>
              </section>
            `
        : ""
      }
      </div>
    `;

    bodyEl.querySelectorAll("[data-toggle-branch]").forEach((head) => {
      head.addEventListener("click", () => {
        const body = bodyEl.querySelector(`#branch-body-${head.dataset.toggleBranch}`);
        if (body) body.style.display = body.style.display === "none" ? "block" : "none";
      });
    });

    bodyEl.querySelectorAll("[data-fc-idx]").forEach((card) => {
      const fc = ks.flashcards[Number(card.dataset.fcIdx)];
      let flipped = false;
      card.addEventListener("click", () => {
        flipped = !flipped;
        card.classList.toggle("flipped", flipped);
        card.querySelector("[data-fc-tag]").textContent = flipped ? "Trọng tâm" : `Thẻ ${Number(card.dataset.fcIdx) + 1}`;
        card.querySelector("[data-fc-text]").innerHTML = formatBioHtml(flipped ? fc.back : fc.front);
        card.querySelector("[data-fc-hint]").textContent = flipped ? "Lật lại" : "Xem nội dung";
      });
    });

    setupStickyNavigation();
  };

  draw();
}

// ================== TAB 3: HỆ THỐNG ÔN TẬP ==================
function renderReviewTab(container) {
  stopControlledReviewTimer();
  const topic = state.activeTopic;
  if (!topic || !topic.review) {
    container.innerHTML = `<div class="empty-state"><div class="empty-state-title">Chưa có câu hỏi ôn tập</div></div>`;
    return;
  }
  const canEditKeys = isStaffRole(state.user?.role) && !state.teacherPreviewAsStudent;
  const openHonorBoard = () => {
    stopControlledReviewTimer();
    state.activeTab = "honor_board";
    syncCurrentUrl(false);
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const switchToTopic = async (tid) => {
    stopControlledReviewTimer();
    if (tid && tid !== state.activeTopicId) {
      await switchTopicSmoothly(tid);
    }
  };
  const onTopicUpdated = (updated) => {
    if (!updated) return;
    state.activeTopic = updated;
    if (updated.id) {
      state.topicCache[updated.id] = updated;
      clientCache.setTopic(updated.id, updated);
    }
  };

  // Giáo viên: CHỈ dùng Ngân hàng câu hỏi & Chỉnh sửa đáp án (KHÔNG tham gia làm bài như Học sinh)
  if (state.user?.role === "teacher") {
    mountQuizSection(container, topic, state.user, showToast, {
      canEditKeys: true,
      teacherBankOnly: true,
      onOpenHonorBoard: openHonorBoard,
      onTopicUpdated,
    });
    return;
  }

  if (canEditKeys) {
    container.innerHTML = `
      <div class="staff-review-switcher">
        <span style="font-size:0.82rem;font-weight:700;color:var(--text-secondary);">Chế độ Quản trị viên (không phát sinh thành tích học sinh):</span>
        <div class="segmented">
          <button type="button" class="seg-btn ${state.reviewStaffMode === "edit" ? "active" : ""}" id="btn-staff-rev-edit">🛠 Ngân hàng câu hỏi &amp; Sửa đáp án</button>
          <button type="button" class="seg-btn ${state.reviewStaffMode === "exam" ? "active" : ""}" id="btn-staff-rev-exam">🎓 Kiểm tra Phòng Ôn tập 5:3:2</button>
        </div>
      </div>
      <div id="review-mode-mount"></div>
    `;
    container.querySelector("#btn-staff-rev-edit")?.addEventListener("click", () => {
      state.reviewStaffMode = "edit";
      renderReviewTab(container);
    });
    container.querySelector("#btn-staff-rev-exam")?.addEventListener("click", () => {
      state.reviewStaffMode = "exam";
      renderReviewTab(container);
    });
    const mountEl = container.querySelector("#review-mode-mount");
    if (state.reviewStaffMode === "exam") {
      mountControlledReviewSection(mountEl, topic, state.user, showToast, {
        onOpenHonorBoard: openHonorBoard,
        onSwitchToTopic: switchToTopic,
      });
    } else {
      mountQuizSection(mountEl, topic, state.user, showToast, {
        canEditKeys: true,
        onOpenHonorBoard: openHonorBoard,
        onTopicUpdated,
      });
    }
    return;
  }

  // Học sinh (hoặc GV đang xem như Học sinh): luôn dùng Phòng Ôn tập có kiểm soát chuẩn 5:3:2
  mountControlledReviewSection(container, topic, state.user, showToast, {
    onOpenHonorBoard: openHonorBoard,
    onSwitchToTopic: switchToTopic,
    onGradedLockChange: (lockObj) => {
      state.activeGradedExamLock = lockObj || null;
    },
  });
}

// ================== THEO DÕI TỰ ĐỘNG CÁC MỤC LÝ THUYẾT ĐÃ HỌC ==================
let _activeTheoryObserver = null;
const _theorySectionTimers = new Map();
const recordedTheorySectionKeys = new Set();

function cleanupTheoryObserver() {
  if (_activeTheoryObserver) {
    try {
      _activeTheoryObserver.disconnect();
    } catch { }
    _activeTheoryObserver = null;
  }
  _theorySectionTimers.forEach((t) => clearTimeout(t));
  _theorySectionTimers.clear();
}

function setupTheorySectionObserver(bodyEl, topic, activeLesson) {
  cleanupTheoryObserver();
  if (!state.user || !bodyEl || !topic?.id || !activeLesson?.id) return;

  const pendingBatch = new Map();
  let flushTimer = null;

  const flushBatch = () => {
    if (!pendingBatch.size) return;
    const sections = Array.from(pendingBatch.values());
    pendingBatch.clear();
    api
      .recordTheoryReads({
        topic_id: topic.id,
        lesson_id: activeLesson.id,
        lesson_number: activeLesson.number || "",
        lesson_title: activeLesson.title || "",
        sections,
      })
      .then(() => clientCache.invalidateTeacherData())
      .catch(() => { });
  };

  const queueSection = (secKey, secHeading, durSec = 5) => {
    const uniq = `${activeLesson.id}::${secKey}`;
    if (recordedTheorySectionKeys.has(uniq)) return;
    recordedTheorySectionKeys.add(uniq);
    pendingBatch.set(secKey, {
      key: secKey,
      heading: secHeading,
      duration_delta: durSec,
      completed: 1,
    });
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flushBatch, 600);
  };

  const secEls = Array.from(bodyEl.querySelectorAll("section.theory-section[data-section-key]"));
  if (!secEls.length) return;

  if (typeof IntersectionObserver === "undefined") {
    const first = secEls[0];
    queueSection(first.dataset.sectionKey, first.dataset.sectionHeading || "", 5);
    return;
  }

  _activeTheoryObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        const el = entry.target;
        const secKey = el.dataset.sectionKey;
        const secHeading = el.dataset.sectionHeading || secKey;
        const uniq = `${activeLesson.id}::${secKey}`;
        if (recordedTheorySectionKeys.has(uniq)) return;

        if (entry.isIntersecting) {
          if (!_theorySectionTimers.has(uniq)) {
            const tm = setTimeout(() => {
              _theorySectionTimers.delete(uniq);
              queueSection(secKey, secHeading, 5);
            }, 1200);
            _theorySectionTimers.set(uniq, tm);
          }
        } else if (_theorySectionTimers.has(uniq)) {
          clearTimeout(_theorySectionTimers.get(uniq));
          _theorySectionTimers.delete(uniq);
        }
      });
    },
    { threshold: 0.1 }
  );

  secEls.forEach((el) => _activeTheoryObserver.observe(el));
}

// ================== TAB 5: HỒ SƠ CÁ NHÂN ==================
async function renderProfileTab(container) {
  const user = state.user;
  const isStudent = user?.role === "student";
  let myReport = null;
  if (isStudent) {
    const [, rep] = await Promise.all([
      loadMyProgressAndSessions(),
      api.myLearningReport().catch(() => null),
    ]);
    myReport = rep;
  }
  const totalSec = isStudent ? state.mySessions.reduce((acc, s) => acc + (s.duration_seconds || 0), 0) : 0;
  const colors = ["#0f766e", "#0369a1", "#4f46e5", "#b45309", "#be123c", "#15803d"];
  const sm = isStudent ? (myReport?.summary || null) : null;

  const progressSummaryHtml = sm
    ? `
      <div class="card" style="margin-bottom:20px;border-color:var(--primary-border);background:linear-gradient(135deg,#f0fdfa 0%,#ffffff 100%);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
          <div>
            <h3 class="card-title" style="margin:0 0 2px;">Tiến độ học tập &amp; Tỉ lệ làm bài của bạn</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-secondary);">Thống kê tự động các mục Lý thuyết đã học, Bài tập vận dụng đã làm và Kết quả từng đợt Hệ thống ôn tập.</p>
          </div>
          <span class="pill pill-primary">${sm.session_count || 0} phiên học · ${formatDuration(sm.total_study_seconds || totalSec)}</span>
        </div>
        <div class="stats-grid" style="margin-bottom:14px;">
          <div class="stat-card" style="background:#fff;">
            <div class="stat-label">Lý thuyết đã học</div>
            <div class="stat-value" style="color:var(--primary);">${sm.theory_pct}%</div>
            <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, sm.theory_pct)}%;"></div></div>
            <small style="color:var(--text-muted);">${sm.studied_lessons}/${sm.total_lessons} bài · ${sm.studied_sections}/${sm.total_sections} mục</small>
          </div>
          <div class="stat-card" style="background:#fff;">
            <div class="stat-label">Bài tập LT &amp; HTKT</div>
            <div class="stat-value" style="color:#0369a1;">${sm.exercise_completion_pct}%</div>
            <div class="progress-bar-track"><div class="progress-bar-fill fill-blue" style="width:${Math.min(100, sm.exercise_completion_pct)}%;"></div></div>
            <small style="color:var(--text-muted);">${sm.exercises_done}/${sm.exercises_total} bài · Đúng: <strong>${sm.exercise_accuracy_pct !== null ? `${sm.exercise_accuracy_pct}%` : "—"}</strong></small>
          </div>
          <div class="stat-card" style="background:#fff;">
            <div class="stat-label">Hệ thống ôn tập</div>
            <div class="stat-value" style="color:#15803d;">${sm.review_accuracy_pct !== null ? `${sm.review_accuracy_pct}%` : "—"}</div>
            <div class="progress-bar-track"><div class="progress-bar-fill fill-green" style="width:${Math.min(100, sm.review_accuracy_pct || 0)}%;"></div></div>
            <small style="color:var(--text-muted);">${sm.review_rounds_count} đợt · Đúng ${sm.review_correct_total}/${sm.review_questions_total} câu/ý</small>
          </div>
        </div>
        ${(myReport.topics || []).length
      ? `
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;">
                ${myReport.topics
        .map(
          (tp) => `
                    <div style="padding:10px 12px;border-radius:10px;background:#fff;border:1px solid var(--border);font-size:0.82rem;">
                      <div style="font-weight:700;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(tp.title)}">${escapeHtml(tp.title)}</div>
                      <div class="progress-bar-track" style="margin-bottom:6px;"><div class="progress-bar-fill" style="width:${Math.min(100, tp.theory_pct)}%;"></div></div>
                      <div style="display:flex;justify-content:space-between;color:var(--text-secondary);gap:6px;">
                        <span>LT: <strong>${tp.theory_pct}%</strong> (${tp.studied_sections}/${tp.total_sections} mục)</span>
                        <span>Ôn tập: <strong>${tp.review_accuracy_pct !== null ? `${tp.review_accuracy_pct}%` : "—"}</strong></span>
                      </div>
                    </div>
                  `
        )
        .join("")}
              </div>
            `
      : ""
    }
      </div>
    `
    : "";

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Hồ sơ cá nhân</h1>
        <p>Quản lý thông tin tài khoản, tiến độ học tập và nhật ký tham gia lớp học</p>
      </div>
      ${user.role === "student"
      ? `<button type="button" class="btn btn-primary btn-sm" id="btn-profile-open-honor">🏆 Xem thành tích &amp; huy hiệu</button>`
      : ""
    }
    </div>

    ${progressSummaryHtml}

    <div style="display:grid;grid-template-columns:${isStudent ? "1.1fr 1fr" : "minmax(0, 680px)"};gap:20px;align-items:start;">
      <div class="card">
        <div style="display:flex;align-items:center;gap:14px;margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border);">
          <span class="avatar-circle" style="width:48px;height:48px;font-size:1.05rem;background:${user.avatar_color};">${getInitials(user.full_name)}</span>
          <div>
            <div style="font-weight:700;font-size:1.05rem;">${escapeHtml(user.full_name)}</div>
            <div style="font-size:0.82rem;color:var(--text-muted);">${roleDisplayName(user.role)} · @${escapeHtml(user.username)}</div>
          </div>
        </div>

        <form id="profile-update-form">
          <div class="form-row-2">
            <div class="form-group">
              <label>Họ và tên</label>
              <input class="form-control" name="full_name" required value="${escapeHtml(user.full_name || "")}" />
            </div>
            <div class="form-group">
              <label>${user.role === "teacher" ? "Tổ chuyên môn" : "Lớp học"}${isStudent && (parseSbdClassInfo(user.username) || user.class_name) ? ` <span style="font-size:0.72rem;color:var(--primary);">🔒 Cố định theo SBD</span>` : ""}</label>
              <input class="form-control" name="class_name" value="${escapeHtml((isStudent && parseSbdClassInfo(user.username)?.className) || user.class_name || "")}" ${isStudent && (parseSbdClassInfo(user.username) || user.class_name) ? 'readonly style="background:#f8fafc;font-weight:700;"' : ""} />
            </div>
          </div>

          <div class="form-row-2">
            <div class="form-group">
              <label>Email</label>
              <input type="email" class="form-control" name="email" required value="${escapeHtml(user.email || "")}" />
            </div>
            <div class="form-group">
              <label>Số điện thoại</label>
              <input class="form-control" name="phone" value="${escapeHtml(user.phone || "")}" />
            </div>
          </div>

          <div class="form-group">
            <label>Trường${isStudent && user.school_name ? ` <span style="font-size:0.72rem;color:var(--primary);">🔒 Thiết lập bởi Quản trị viên</span>` : ""}</label>
            <input class="form-control" name="school_name" value="${escapeHtml(user.school_name || "")}" ${isStudent && user.school_name ? 'readonly style="background:#f8fafc;font-weight:600;"' : ""} />
          </div>

          <div class="form-group">
            <label>Giới thiệu / Ghi chú</label>
            <textarea class="form-control" name="bio" rows="2">${escapeHtml(user.bio || "")}</textarea>
          </div>

          <div class="form-group">
            <label>Màu ảnh đại diện</label>
            <div style="display:flex;gap:8px;">
              ${colors
      .map(
        (c) => `
                  <label style="cursor:pointer;">
                    <input type="radio" name="avatar_color" value="${c}" ${user.avatar_color === c ? "checked" : ""} style="display:none;" />
                    <span style="display:inline-block;width:24px;height:24px;border-radius:50%;background:${c};border:2.5px solid ${user.avatar_color === c ? "#0f172a" : "transparent"};"></span>
                  </label>
                `
      )
      .join("")}
            </div>
          </div>

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0;" />
          <p style="margin:0 0 10px;font-size:0.82rem;color:var(--text-muted);font-weight:600;">
            Đổi mật khẩu (bỏ trống nếu giữ nguyên${user.role !== "admin" ? " · dữ liệu đổi mật khẩu sẽ được báo về Quản trị viên" : ""})
          </p>
          <div class="form-row-2">
            <div class="form-group">
              <label>Mật khẩu hiện tại</label>
              <input type="password" class="form-control" name="current_password" />
            </div>
            <div class="form-group">
              <label>Mật khẩu mới</label>
              <input type="password" class="form-control" name="new_password" />
            </div>
          </div>

          <button type="submit" class="btn btn-primary">Lưu thay đổi</button>
        </form>
      </div>

      ${isStudent
      ? `<div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
          <h3 class="card-title" style="margin:0;">Lịch sử vào &amp; rời lớp</h3>
          <span class="pill pill-primary">${state.mySessions.length} buổi · ${formatDuration(totalSec)}</span>
        </div>

        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Vào lớp</th><th>Rời lớp</th><th>Thời lượng</th><th>Trạng thái</th></tr>
            </thead>
            <tbody>
              ${state.mySessions.length
        ? state.mySessions
          .slice(0, 12)
          .map(
            (s) => `
                          <tr>
                            <td>${formatDateTimeVN(s.enter_time)}</td>
                            <td>${s.leave_time ? formatDateTimeVN(s.leave_time) : "Đang học"}</td>
                            <td><strong>${formatDuration(s.duration_seconds)}</strong></td>
                            <td>${s.status === "active" ? `<span class="pill pill-green">Đang học</span>` : `<span class="pill pill-muted">Hoàn thành</span>`}</td>
                          </tr>
                        `
          )
          .join("")
        : `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:18px;">Chưa có phiên học.</td></tr>`
      }
            </tbody>
          </table>
        </div>
      </div>`
      : ""
    }
    </div>
  `;

  container.querySelector("#btn-profile-open-honor")?.addEventListener("click", () => {
    openStudentAchievementModal(user.id, { currentUser: user, showToast });
  });

  container.querySelectorAll('input[name="avatar_color"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      state.user.avatar_color = radio.value;
      renderProfileTab(container);
    });
  });

  container.querySelector("#profile-update-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api.updateProfile({
        full_name: fd.get("full_name"),
        class_name: fd.get("class_name"),
        email: fd.get("email"),
        phone: fd.get("phone"),
        school_name: fd.get("school_name"),
        bio: fd.get("bio"),
        avatar_color: fd.get("avatar_color") || user.avatar_color,
        current_password: fd.get("current_password") || "",
        new_password: fd.get("new_password") || "",
      });
      state.user = res.user;
      showToast(res.message || "Đã cập nhật hồ sơ.", "success");
      render();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

// ================== ROOT RENDER & BOOTSTRAP ==================
window.addEventListener("popstate", async () => {
  if (!state.user || state.user.must_change_password) return;
  const route = applyRouteGuardForUser(parseRoute(), state.user);
  if (state.activeTab === "mock_exam" && route.activeTab !== "mock_exam") {
    stopMockExamTimers();
  }
  if (state.activeTab === "review" && route.activeTab !== "review") {
    stopControlledReviewTimer();
  }
  if (state.activeTab === "teacher" && route.activeTab !== "teacher") {
    stopExamRoomsTimers();
  }
  if (state.activeTab === "theory" && route.activeTab !== "theory") {
    cleanupTheoryObserver();
  }
  state.mobileMenuOpen = false;
  state.activeTab = route.activeTab;
  state.theoryMode = route.theoryMode || "lessons";
  state.knowledgeMode = route.knowledgeMode || "source";
  state.knowledgeUnitIdx = route.knowledgeUnitIdx || 0;
  state.teacherSubtab = route.teacherSubtab || "members";
  state.teacherContentSubMode = route.teacherContentSubMode || "add_topic";
  state.teacherExamMixerMode = route.teacherExamMixerMode || "word";
  clientCache.setTeacherData({
    subtab: state.teacherSubtab,
    contentSubMode: state.teacherContentSubMode,
  });

  if (
    route.topicId &&
    route.topicId !== state.activeTopicId &&
    state.topicsList.some((t) => t.id === route.topicId)
  ) {
    await switchTopicSmoothly(route.topicId, route.lessonId || "", true);
    return;
  }

  if (route.lessonId && (state.activeTopic?.lessons || []).some((l) => l.id === route.lessonId)) {
    state.activeLessonId = route.lessonId;
  }
  sendThrottledHeartbeat(state.activeTopicId, state.activeTab);
  render();
});

function render() {
  setContentGuardAdmin(
    Boolean(state.user && state.user.role === "admin" && !state.teacherPreviewAsStudent),
    { authenticated: Boolean(state.user) }
  );
  if (!state.user) renderAuthView();
  else if (state.user.must_change_password) renderFirstLoginSetupView();
  else renderMainShell();
}

async function boot() {
  initContentGuard(showToast);
  const token = getToken();
  if (token) {
    try {
      const meRes = await api.me();
      state.user = meRes.user;
      if (meRes.active_session) {
        state.activeSession = meRes.active_session;
        setStoredSessionId(meRes.active_session.id);
      } else {
        if (getStoredSessionId()) setStoredSessionId(null);
      }
      await enterAuthenticatedApp();
      return;
    } catch {
      setToken("");
    }
  }
  render();
}

boot();
