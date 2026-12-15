// API Client + Session Attendance Tracker (Vào lớp / Heartbeat / Rời lớp)

const TOKEN_KEY = "sinhhoc12_auth_token";
const SESSION_KEY = "sinhhoc12_active_session_id";
const TOPIC_STORAGE_PREFIX = "sh12_topic_v1:";

const _topicMemCache = new Map();
const _attemptsMemCache = new Map();
const _honorBoardMemCache = new Map();
const _honorStudentMemCache = new Map();
const HONOR_BOARD_CACHE_MS = 45 * 1000;
const HONOR_STUDENT_CACHE_MS = 25 * 1000;
const _teacherMemState = {
  overview: null,
  cacheInfo: null,
  examPool: null,
  loadedAt: 0,
  subtab: "members",
  contentSubMode: "add_topic",
};

export const clientCache = {
  getTopic(id, expectedUpdatedAt = "") {
    if (!id) return null;
    const mem = _topicMemCache.get(id);
    if (mem && (!expectedUpdatedAt || !mem.updated_at || mem.updated_at === expectedUpdatedAt)) {
      return mem;
    }
    try {
      const raw = sessionStorage.getItem(TOPIC_STORAGE_PREFIX + id);
      if (raw) {
        const parsed = JSON.parse(raw);
        const topic = parsed?.topic;
        if (topic && (!expectedUpdatedAt || !topic.updated_at || topic.updated_at === expectedUpdatedAt)) {
          _topicMemCache.set(id, topic);
          return topic;
        }
      }
    } catch {}
    return null;
  },

  setTopic(id, topic) {
    if (!id || !topic) return;
    _topicMemCache.set(id, topic);
    const payload = JSON.stringify({ updated_at: topic.updated_at || "", topic });
    try {
      sessionStorage.setItem(TOPIC_STORAGE_PREFIX + id, payload);
    } catch {
      try {
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(TOPIC_STORAGE_PREFIX) && k !== TOPIC_STORAGE_PREFIX + id) {
            sessionStorage.removeItem(k);
            break;
          }
        }
        sessionStorage.setItem(TOPIC_STORAGE_PREFIX + id, payload);
      } catch {}
    }
  },

  invalidateTopic(id = "") {
    if (id) {
      _topicMemCache.delete(id);
      try {
        sessionStorage.removeItem(TOPIC_STORAGE_PREFIX + id);
      } catch {}
      return;
    }
    _topicMemCache.clear();
    try {
      const keys = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(TOPIC_STORAGE_PREFIX)) keys.push(k);
      }
      keys.forEach((k) => sessionStorage.removeItem(k));
    } catch {}
  },

  getAttempts(topicId = "") {
    return _attemptsMemCache.get(topicId || "__all__") || null;
  },

  setAttempts(topicId = "", attempts = []) {
    _attemptsMemCache.set(topicId || "__all__", attempts);
  },

  invalidateAttempts(topicId = "") {
    if (topicId) _attemptsMemCache.delete(topicId);
    else _attemptsMemCache.clear();
    this.invalidateHonorBoard();
  },

  getHonorBoard(userId = "", period = "all") {
    const key = `${userId || "anon"}:${period || "all"}`;
    const entry = _honorBoardMemCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > HONOR_BOARD_CACHE_MS) {
      _honorBoardMemCache.delete(key);
      return null;
    }
    return entry.data;
  },

  setHonorBoard(userId = "", period = "all", data = null) {
    if (!data) return;
    const key = `${userId || "anon"}:${period || "all"}`;
    _honorBoardMemCache.set(key, { ts: Date.now(), data });
  },

  getHonorStudent(userId) {
    if (!userId) return null;
    const entry = _honorStudentMemCache.get(String(userId));
    if (!entry) return null;
    if (Date.now() - entry.ts > HONOR_STUDENT_CACHE_MS) {
      _honorStudentMemCache.delete(String(userId));
      return null;
    }
    return entry.data;
  },

  setHonorStudent(userId, data) {
    if (!userId || !data) return;
    _honorStudentMemCache.set(String(userId), { ts: Date.now(), data });
  },

  invalidateHonorBoard() {
    _honorBoardMemCache.clear();
    _honorStudentMemCache.clear();
  },

  getTeacherData() {
    return _teacherMemState;
  },

  setTeacherData(partial) {
    Object.assign(_teacherMemState, partial || {});
  },

  invalidateTeacherData() {
    _teacherMemState.overview = null;
    _teacherMemState.cacheInfo = null;
    _teacherMemState.examPool = null;
    _teacherMemState.loadedAt = 0;
  },

  clearAll() {
    this.invalidateTopic("");
    _attemptsMemCache.clear();
    this.invalidateHonorBoard();
    this.invalidateTeacherData();
    _teacherMemState.subtab = "members";
    _teacherMemState.contentSubMode = "add_topic";
  },
};

const _locPath = typeof window !== "undefined" ? window.location.pathname : "";
export const BASE_PATH =
  _locPath === "/sinhhoc12" || _locPath.startsWith("/sinhhoc12/") ? "/sinhhoc12" : "";

export function withBase(path) {
  if (!path) return "";
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path;
  if (BASE_PATH && path.startsWith(BASE_PATH + "/")) return path;
  if (path.startsWith("/")) return `${BASE_PATH}${path}`;
  return `${BASE_PATH}/${path}`;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getStoredSessionId() {
  const val = localStorage.getItem(SESSION_KEY);
  return val ? Number(val) : null;
}

export function setStoredSessionId(id) {
  if (id) localStorage.setItem(SESSION_KEY, String(id));
  else localStorage.removeItem(SESSION_KEY);
}

let _apiRequestGuard = null;

/** Registers a synchronous guard invoked before every apiRequest fetch call. */
export function registerApiRequestGuard(fn) {
  _apiRequestGuard = typeof fn === "function" ? fn : null;
}

export async function apiRequest(path, options = {}) {
  if (typeof _apiRequestGuard === "function") {
    const blockedReason = _apiRequestGuard(path, options);
    if (blockedReason) {
      const guardErr = new Error(
        typeof blockedReason === "string"
          ? blockedReason
          : "Nội dung đang được bảo vệ — vui lòng đóng DevTools (F12)."
      );
      guardErr.code = "DEVTOOLS_BLOCKED";
      guardErr.status = 403;
      throw guardErr;
    }
  }

  const token = getToken();
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const method = (options.method || "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 2 : 1;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(withBase(path), {
        ...options,
        headers,
      });

      const text = await res.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      if (!res.ok) {
        if (attempt < maxAttempts && [500, 502, 503, 504].includes(res.status)) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        const apiErr = new Error(data.error || `Lỗi máy chủ (${res.status})`);
        apiErr.status = res.status;
        apiErr.data = data;
        throw apiErr;
      }
      return data;
    } catch (err) {
      if (err?.code === "DEVTOOLS_BLOCKED") {
        throw err;
      }
      lastErr = err;
      if (attempt < maxAttempts && (err instanceof TypeError || /50[0234]/.test(String(err.message)))) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error("Không thể kết nối máy chủ.");
}

async function apiBinaryUpload(path, file, onProgress = null) {
  const token = getToken();
  const fullUrl = withBase(path);

  if (typeof onProgress === "function" && typeof XMLHttpRequest !== "undefined") {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", fullUrl, true);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const percent = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
          onProgress({ phase: "uploading", loaded: ev.loaded, total: ev.total, percent });
        }
      };
      xhr.upload.onload = () => {
        onProgress({ phase: "processing", loaded: file.size || 0, total: file.size || 0, percent: 100 });
      };
      xhr.onload = () => {
        const text = xhr.responseText || "";
        let data = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = { raw: text };
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          reject(new Error(data.error || `Lỗi máy chủ (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error("Lỗi kết nối khi tải file lên máy chủ."));
      xhr.ontimeout = () => reject(new Error("Quá thời gian xử lý file trên máy chủ."));
      xhr.send(file);
    });
  }

  const headers = { "Content-Type": "application/octet-stream" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(fullUrl, {
    method: "POST",
    headers,
    body: file,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `Lỗi máy chủ (${res.status})`);
  }
  return data;
}

export const api = {
  login: (identifier, password, role = "") =>
    apiRequest("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password, role }),
    }),

  firstLoginSetup: (payload) =>
    apiRequest("/api/auth/first-login-setup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  register: (payload) =>
    apiRequest("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  logout: () =>
    apiRequest("/api/auth/logout", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  me: () => apiRequest("/api/auth/me"),

  updateProfile: (payload) =>
    apiRequest("/api/profile", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  listTopics: () => apiRequest("/api/topics"),
  getTopic: (id) => apiRequest(`/api/topics/${id}`),
  createTopic: (payload) =>
    apiRequest("/api/topics", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTopic: (id, content) =>
    apiRequest(`/api/topics/${id}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),
  updateReviewQuestion: (topicId, payload) =>
    apiRequest(`/api/topics/${encodeURIComponent(topicId)}/review-question`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteReviewQuestion: (topicId, payload) =>
    apiRequest(`/api/topics/${encodeURIComponent(topicId)}/review-question/delete`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  uploadReviewQuestionImage: (topicId, file, onProgress) => {
    const qs = new URLSearchParams({
      filename: (file && file.name) || "question-image.png",
    });
    return apiBinaryUpload(
      `/api/topics/${encodeURIComponent(topicId)}/review-question/upload-image?${qs.toString()}`,
      file,
      onProgress
    );
  },
  updateTopicMeta: (id, payload) =>
    apiRequest(`/api/topics/${encodeURIComponent(id)}/meta`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  importTopicFile: (id, fileOrPayload, meta = {}) => {
    if (typeof Blob !== "undefined" && fileOrPayload instanceof Blob) {
      const qs = new URLSearchParams({
        filename: fileOrPayload.name || meta.filename || "upload.docx",
        preview_only: meta.preview_only === false ? "0" : "1",
        replace_review: meta.replace_review === false ? "0" : "1",
      });
      if (meta.sections) qs.set("sections", JSON.stringify(meta.sections));
      return apiBinaryUpload(`/api/topics/${encodeURIComponent(id)}/import-file?${qs.toString()}`, fileOrPayload, meta.onProgress);
    }
    return apiRequest(`/api/topics/${encodeURIComponent(id)}/import-file`, {
      method: "POST",
      body: JSON.stringify(fileOrPayload),
    });
  },

  previewNewTopicFile: (fileOrPayload, meta = {}) => {
    if (typeof Blob !== "undefined" && fileOrPayload instanceof Blob) {
      const qs = new URLSearchParams({
        filename: fileOrPayload.name || meta.filename || "upload.docx",
        order_index: String(meta.order_index || ""),
        title: meta.title || "",
        subtitle: meta.subtitle || "",
      });
      return apiBinaryUpload(`/api/topics/preview-new-file?${qs.toString()}`, fileOrPayload, meta.onProgress);
    }
    return apiRequest("/api/topics/preview-new-file", {
      method: "POST",
      body: JSON.stringify(fileOrPayload),
    });
  },

  publishNewTopic: (payload) =>
    apiRequest("/api/topics/publish-new", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  deleteTopic: (id) =>
    apiRequest(`/api/topics/${encodeURIComponent(id)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  cleanupDraftTopic: (id) =>
    apiRequest(`/api/topics/${encodeURIComponent(id)}/cleanup-draft`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  uploadTopicBanner: (id, file, onProgress) => {
    const qs = new URLSearchParams({
      filename: (file && file.name) || "banner.png",
    });
    return apiBinaryUpload(
      `/api/topics/${encodeURIComponent(id)}/banner?${qs.toString()}`,
      file,
      onProgress
    );
  },

  deleteTopicBanner: (id) =>
    apiRequest(`/api/topics/${encodeURIComponent(id)}/banner/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  parseReviewQuestionsFile: (topicId, file, opts = {}) => {
    const q = new URLSearchParams({
      filename: (file && file.name) || "cau-hoi.docx",
      lesson_id: opts.lesson_id || "",
      cognitive_level: opts.cognitive_level || "thong_hieu",
    });
    return apiBinaryUpload(
      `/api/topics/${encodeURIComponent(topicId)}/review-questions/parse-file?${q.toString()}`,
      file,
      opts.onProgress || null
    );
  },

  bulkAddReviewQuestions: (topicId, payload) =>
    apiRequest(`/api/topics/${encodeURIComponent(topicId)}/review-questions/bulk-add`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  cacheStatus: () => apiRequest("/api/admin/cache-status"),

  cacheClear: () =>
    apiRequest("/api/admin/cache-clear", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  checkinSession: (topic_id, tab) =>
    apiRequest("/api/sessions/checkin", {
      method: "POST",
      body: JSON.stringify({ topic_id, tab }),
    }),

  heartbeatSession: (session_id, topic_id, tab) =>
    apiRequest("/api/sessions/heartbeat", {
      method: "POST",
      body: JSON.stringify({ session_id, topic_id, tab }),
    }),

  checkoutSession: (session_id, tab) =>
    apiRequest("/api/sessions/checkout", {
      method: "POST",
      body: JSON.stringify({ session_id, tab }),
    }),

  mySessions: () => apiRequest("/api/sessions/my"),

  submitQuiz: (payload) =>
    apiRequest("/api/quiz/submit", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  myQuizAttempts: (topic_id = "") =>
    apiRequest(`/api/quiz/my-attempts${topic_id ? `?topic_id=${encodeURIComponent(topic_id)}` : ""}`),

  saveProgress: (payload) =>
    apiRequest("/api/progress", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  myProgress: () => apiRequest("/api/progress/my"),

  teacherOverview: () => apiRequest("/api/teacher/overview"),

  adminExamPool: () => apiRequest("/api/admin/exam-pool"),

  adminGenerateExam: (payload) =>
    apiRequest("/api/admin/generate-exam", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminExamDownloadUrl: (jobId, fmt) => {
    const token = encodeURIComponent(getToken());
    return withBase(`/api/admin/exam-download/${encodeURIComponent(jobId)}/${encodeURIComponent(fmt)}?token=${token}`);
  },

  adminExamIndividualFileUrl: (jobId, filename) => {
    const token = encodeURIComponent(getToken());
    return withBase(`/api/admin/exam-download/${encodeURIComponent(jobId)}/file?name=${encodeURIComponent(filename)}&token=${token}`);
  },

  staffReferenceStatus: () => apiRequest("/api/staff/reference-status"),

  applyAnswerPdfToDraftTopic: (payload) =>
    apiRequest("/api/topics/apply-answer-pdf", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  parseWordExamForMixer: (file, onProgress = null) => {
    const q = new URLSearchParams({ filename: file.name || "de-kiem-tra.docx" });
    return apiBinaryUpload(`/api/staff/exam-mixer/parse-docx?${q.toString()}`, file, onProgress);
  },

  generateShuffledFromWord: (payload) =>
    apiRequest("/api/staff/exam-mixer/generate-from-docx", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getExamMixerSamples: () => apiRequest("/api/staff/exam-mixer/sample-files"),

  loadExamMixerSample: (filename) =>
    apiRequest("/api/staff/exam-mixer/load-sample", {
      method: "POST",
      body: JSON.stringify({ filename }),
    }),

  downloadExamMixerSampleUrl: (filename) => {
    const token = encodeURIComponent(getToken());
    return withBase(`/api/staff/exam-mixer/sample-files/download?filename=${encodeURIComponent(filename)}&token=${token}`);
  },

  adminAddTeacher: (username, password = "123456@") =>
    apiRequest("/api/admin/teachers", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),

  adminCreateUser: (payload) =>
    apiRequest("/api/admin/users", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  adminUpdateUser: (userId, payload) =>
    apiRequest(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  adminSetUserLocked: (userId, locked) =>
    apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/lock`, {
      method: "POST",
      body: JSON.stringify({ locked: Boolean(locked) }),
    }),

  adminBackupUrl: () => {
    const token = encodeURIComponent(getToken());
    return withBase(`/api/admin/backup?token=${token}`);
  },

  adminDeleteUser: (userId) =>
    apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  adminResetUserPassword: (userId) =>
    apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  adminResetPasswordByUsername: (username) =>
    apiRequest("/api/admin/users/reset-by-username", {
      method: "POST",
      body: JSON.stringify({ username }),
    }),

  adminMarkPasswordAlertsRead: () =>
    apiRequest("/api/admin/password-alerts/mark-read", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffAddStudents: (payload) =>
    apiRequest("/api/staff/students", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffPreviewStudentsExcel: (filename, content_base64) =>
    apiRequest("/api/staff/students/preview-excel", {
      method: "POST",
      body: JSON.stringify({ filename, content_base64 }),
    }),

  staffImportStudentsExcel: (filename, content_base64, opts = {}) =>
    apiRequest("/api/staff/students/import-excel", {
      method: "POST",
      body: JSON.stringify({
        filename,
        content_base64,
        update_only: Boolean(opts.update_only),
        confirm_overwrite_usernames: Array.isArray(opts.confirm_overwrite_usernames)
          ? opts.confirm_overwrite_usernames
          : [],
      }),
    }),

  studentImportTemplateUrl: () => {
    const token = encodeURIComponent(getToken());
    return withBase(`/api/staff/student-import-template?token=${token}`);
  },

  exportStudentsUrl: (schoolName = "", className = "") => {
    const token = encodeURIComponent(getToken());
    const q = new URLSearchParams({ token });
    if (schoolName) q.set("school_name", schoolName);
    if (className) q.set("class_name", className);
    return withBase(`/api/staff/students/export?${q.toString()}`);
  },

  exportSessionsUrl: (className = "") => {
    const token = encodeURIComponent(getToken());
    const cls = className ? `&class_name=${encodeURIComponent(className)}` : "";
    return withBase(`/api/teacher/sessions/export?token=${token}${cls}`);
  },

  // ------------------ THỐNG KÊ HỌC TẬP & BÁO CÁO CHI TIẾT ------------------
  recordTheoryReads: (payload) =>
    apiRequest("/api/analytics/theory-read", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  recordExerciseChecks: (payload) =>
    apiRequest("/api/analytics/exercise-check", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  myLearningReport: () => apiRequest("/api/my/learning-report"),

  staffStudentLearningReport: (studentId) =>
    apiRequest(`/api/staff/students/${encodeURIComponent(studentId)}/learning-report`),

  staffQuizAttemptDetail: (attemptId) =>
    apiRequest(`/api/staff/quiz-attempts/${encodeURIComponent(attemptId)}`),

  exportLearningReportUrl: (className = "") => {
    const token = encodeURIComponent(getToken());
    const cls = className ? `&class_name=${encodeURIComponent(className)}` : "";
    return withBase(`/api/staff/learning-report/export?token=${token}${cls}`);
  },

  // ------------------ THI THỬ TỐT NGHIỆP THPT ------------------
  getMockExams: () => apiRequest("/api/mock-exams"),

  getMockExam: (examId, includeKeys = false) =>
    apiRequest(`/api/mock-exams/${encodeURIComponent(examId)}${includeKeys ? "?include_keys=1" : ""}`),

  parseMockExamBinary: (file, onProgress = null, examFormat = "auto") => {
    const q = new URLSearchParams({ filename: file.name || "de-thi.docx" });
    if (examFormat && examFormat !== "auto") {
      q.set("exam_format", examFormat);
    }
    return apiBinaryUpload(`/api/mock-exams/parse?${q.toString()}`, file, onProgress);
  },

  createMockExam: (payload) =>
    apiRequest("/api/mock-exams", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateMockExam: (examId, payload) =>
    apiRequest(`/api/mock-exams/${encodeURIComponent(examId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  deleteMockExam: (examId) =>
    apiRequest(`/api/mock-exams/${encodeURIComponent(examId)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  submitMockExam: (examId, payload) =>
    apiRequest(`/api/mock-exams/${encodeURIComponent(examId)}/submit`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getMockExamAttempts: (examId) =>
    apiRequest(`/api/mock-exams/${encodeURIComponent(examId)}/attempts`),

  getMockExamAttemptDetail: (attemptId) =>
    apiRequest(`/api/mock-exams/attempts/${encodeURIComponent(attemptId)}`),

  // ------------------ BẢNG VINH DANH HỌC SINH ------------------
  getHonorBoard: ({ sort = "points", class_name = "", period = "all" } = {}) => {
    const q = new URLSearchParams();
    if (sort) q.set("sort", sort);
    if (class_name) q.set("class_name", class_name);
    if (period) q.set("period", period);
    return apiRequest(`/api/honor/board?${q.toString()}`);
  },

  getHonorMe: () => apiRequest("/api/honor/me"),

  getHonorStudent: (userId) =>
    apiRequest(`/api/honor/student/${encodeURIComponent(userId)}`),

  honorCheckin: () =>
    apiRequest("/api/honor/checkin", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  // ------------------ KIỂM SOÁT TIẾN ĐỘ & PHIÊN ÔN TẬP ------------------
  toggleTheorySection: (payload) =>
    apiRequest("/api/progress/theory-section", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getTheorySections: () => apiRequest("/api/progress/theory-sections"),

  getExerciseDrafts: (topicId = "") =>
    apiRequest(
      topicId
        ? `/api/progress/exercise-drafts?topic_id=${encodeURIComponent(topicId)}`
        : "/api/progress/exercise-drafts"
    ),

  saveExerciseDraft: (payload) =>
    apiRequest("/api/progress/exercise-draft", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  getMyProgressDashboard: () => apiRequest("/api/progress/my-dashboard"),

  getActiveReviewSession: (topicId = "") =>
    apiRequest(
      topicId
        ? `/api/review/sessions/active?topic_id=${encodeURIComponent(topicId)}`
        : "/api/review/sessions/active"
    ),

  getReviewSessionByUid: (sessionUid) =>
    apiRequest(`/api/review/sessions/${encodeURIComponent(sessionUid)}`),

  startReviewSession: (payload) =>
    apiRequest("/api/review/sessions/start", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  saveReviewSessionAnswers: (sessionUid, answers, opts = {}) =>
    apiRequest(`/api/review/sessions/${encodeURIComponent(sessionUid)}/answers`, {
      method: "PUT",
      body: JSON.stringify(
        opts.heartbeat_only
          ? { heartbeat_only: true }
          : { answers, heartbeat_only: false }
      ),
    }),

  submitReviewSession: (sessionUid, payload = {}) =>
    apiRequest(`/api/review/sessions/${encodeURIComponent(sessionUid)}/submit`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  reportReviewProctorEvent: (sessionUid, payload = {}) =>
    apiRequest(`/api/review/sessions/${encodeURIComponent(sessionUid)}/proctor-event`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getGradedExams: (topicId = "", activeOnly = false, allTopics = false) => {
    const q = new URLSearchParams();
    if (topicId) q.set("topic_id", topicId);
    if (activeOnly) q.set("active_only", "1");
    if (allTopics) q.set("all_topics", "1");
    const qs = q.toString();
    return apiRequest(`/api/review/graded-exams${qs ? `?${qs}` : ""}`);
  },

  getMyGradedHistory: () => apiRequest("/api/review/my-graded-history"),

  staffGradedMatrixPool: () => apiRequest("/api/staff/graded-exams/matrix-pool"),

  staffCreateGradedExam: (payload) =>
    apiRequest("/api/staff/graded-exams", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffUpdateGradedExam: (examId, payload) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  staffCloneGradedExam: (examId, payload = {}) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/clone`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffDeleteGradedExam: (examId) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffGradedExamAttempts: (examId, { class_name = "", q = "" } = {}) => {
    const p = new URLSearchParams();
    if (class_name) p.set("class_name", class_name);
    if (q) p.set("q", q);
    const qs = p.toString();
    return apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/attempts${qs ? `?${qs}` : ""}`);
  },

  staffGrantRetake: (examId, payload) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/retake-grants`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffRevokeRetake: (examId, grantId) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/retake-grants/${encodeURIComponent(grantId)}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffPickOfficialAttempt: (examId, payload) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/official-pick`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffGradedExamLive: (examId, className = "") => {
    const q = className ? `?class_name=${encodeURIComponent(className)}` : "";
    return apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/live${q}`);
  },

  staffForceSubmitExam: (examId, payload) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/force-submit`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffExtendExamTime: (examId, payload) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/extend-time`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffGradedExamHistory: (opts = {}) => {
    const p = new URLSearchParams();
    if (opts.exam_id) p.set("exam_id", String(opts.exam_id));
    if (opts.class_name) p.set("class_name", opts.class_name);
    if (opts.q) p.set("q", opts.q);
    if (opts.date_from) p.set("date_from", opts.date_from);
    if (opts.date_to) p.set("date_to", opts.date_to);
    if (opts.user_id) p.set("user_id", String(opts.user_id));
    const qs = p.toString();
    return apiRequest(`/api/staff/graded-exams/history${qs ? `?${qs}` : ""}`);
  },

  staffInspectGradedSession: (sessionUid) =>
    apiRequest(`/api/staff/graded-sessions/${encodeURIComponent(sessionUid)}/inspect`),

  staffAdjustSessionScore: (sessionUid, payload) =>
    apiRequest(`/api/staff/graded-sessions/${encodeURIComponent(sessionUid)}/adjust-score`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffGradedExamAnalytics: (examId, opts = {}) => {
    const p = new URLSearchParams();
    if (opts.class_name) p.set("class_name", opts.class_name);
    if (opts.date_from) p.set("date_from", opts.date_from);
    if (opts.date_to) p.set("date_to", opts.date_to);
    if (opts.attempt_scope) p.set("attempt_scope", opts.attempt_scope);
    const qs = p.toString();
    return apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/analytics${qs ? `?${qs}` : ""}`);
  },

  staffGradedExamAuditLogs: (examId) =>
    apiRequest(`/api/staff/graded-exams/${encodeURIComponent(examId)}/audit-logs`),

  staffGradedExamExportExcelUrl: (examId, { export_mode = "official", class_name = "", student_id = "" } = {}) => {
    const p = new URLSearchParams({ token: getToken(), export_mode });
    if (class_name) p.set("class_name", class_name);
    if (student_id) p.set("student_id", String(student_id));
    return withBase(`/api/staff/graded-exams/${encodeURIComponent(examId)}/export-excel?${p.toString()}`);
  },

  staffProctorReport: (opts = {}) => {
    const q = new URLSearchParams();
    if (opts.exam_id) q.set("exam_id", String(opts.exam_id));
    if (opts.class_name) q.set("class_name", opts.class_name);
    if (opts.integrity) q.set("integrity", opts.integrity);
    const qs = q.toString();
    return apiRequest(`/api/staff/proctor-report${qs ? `?${qs}` : ""}`);
  },

  staffProctorSessionTimeline: (sessionUid) =>
    apiRequest(`/api/staff/proctor-sessions/${encodeURIComponent(sessionUid)}`),

  // ---- BÀI GIẢNG TƯƠNG TÁC POWERPOINT & LỒNG TIẾNG GIỌNG THẦY (3B) ----
  listLectures: (topicId = "", includeDrafts = false) => {
    const p = new URLSearchParams();
    if (topicId) p.set("topic_id", topicId);
    if (includeDrafts) p.set("include_drafts", "1");
    const qs = p.toString();
    return apiRequest(`/api/lectures${qs ? `?${qs}` : ""}`);
  },

  getLecture: (lectureUid) =>
    apiRequest(`/api/lectures/${encodeURIComponent(lectureUid)}`),

  saveLectureProgress: (lectureUid, payload) =>
    apiRequest(`/api/lectures/${encodeURIComponent(lectureUid)}/progress`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),

  staffListLocalPptx: () => apiRequest("/api/staff/lectures/local-pptx"),

  staffVoiceStatus: ({ voicestudio_url = "", voicestudio_api_key = "" } = {}) => {
    const p = new URLSearchParams();
    if (voicestudio_url) p.set("voicestudio_url", voicestudio_url);
    if (voicestudio_api_key) p.set("voicestudio_api_key", voicestudio_api_key);
    const qs = p.toString();
    return apiRequest(`/api/staff/lectures/voice-status${qs ? `?${qs}` : ""}`);
  },

  staffUploadVoiceProfile: (file, { name = "", transcript = "", duration_seconds = 0, set_default = true } = {}, onProgress = null) => {
    const q = new URLSearchParams({
      filename: file?.name || "voice_sample.m4a",
      name: name || "",
      transcript: transcript || "",
      duration_seconds: String(duration_seconds || 0),
      set_default: set_default ? "1" : "0",
    });
    return apiBinaryUpload(`/api/staff/lectures/voice-profiles?${q.toString()}`, file, onProgress);
  },

  staffUpdateVoiceProfile: (profileUid, payload) =>
    apiRequest(`/api/staff/lectures/voice-profiles/${encodeURIComponent(profileUid)}`, {
      method: "PUT",
      body: JSON.stringify(payload || {}),
    }),

  staffSetDefaultVoiceProfile: (profileUid) =>
    apiRequest(`/api/staff/lectures/voice-profiles/${encodeURIComponent(profileUid)}/default`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffDeleteVoiceProfile: (profileUid) =>
    apiRequest(`/api/staff/lectures/voice-profiles/${encodeURIComponent(profileUid)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffImportPptxUpload: (
    file,
    {
      topic_id = "chu-de-1",
      lesson_id = "",
      title = "",
      subtitle = "",
      auto_checkpoints = true,
      auto_voice = false,
      engine = "auto",
      voice_id = "",
      voicestudio_url = "",
      voicestudio_api_key = "",
      profile_uid = "",
    } = {},
    onProgress = null
  ) => {
    const q = new URLSearchParams({
      filename: file?.name || "bai_giang.pptx",
      topic_id: topic_id || "chu-de-1",
      lesson_id: lesson_id || "",
      title: title || "",
      subtitle: subtitle || "",
      auto_checkpoints: auto_checkpoints ? "1" : "0",
      auto_voice: auto_voice ? "1" : "0",
      engine: engine || "auto",
      voice_id: voice_id || "",
      voicestudio_url: voicestudio_url || "",
      voicestudio_api_key: voicestudio_api_key || "",
      profile_uid: profile_uid || "",
    });
    return apiBinaryUpload(`/api/staff/lectures/import-upload?${q.toString()}`, file, onProgress);
  },

  staffImportLocalPptx: (payload) =>
    apiRequest("/api/staff/lectures/import-local", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),

  staffUpdateLecture: (lectureUid, payload) =>
    apiRequest(`/api/staff/lectures/${encodeURIComponent(lectureUid)}`, {
      method: "PUT",
      body: JSON.stringify(payload || {}),
    }),

  staffDeleteLecture: (lectureUid) =>
    apiRequest(`/api/staff/lectures/${encodeURIComponent(lectureUid)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  staffSynthesizeLectureVoice: (lectureUid, payload = {}) =>
    apiRequest(`/api/staff/lectures/${encodeURIComponent(lectureUid)}/synthesize-voice`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  staffLectureTtsStatus: (lectureUid) =>
    apiRequest(`/api/staff/lectures/${encodeURIComponent(lectureUid)}/tts-status`),

  staffUploadSlideAudio: (lectureUid, slideIndex, blobOrFile, filename = "slide_record.webm", audioSource = "recorded") => {
    const q = new URLSearchParams({
      filename: filename || "slide_record.webm",
      audio_source: audioSource || "recorded",
    });
    return apiBinaryUpload(
      `/api/staff/lectures/${encodeURIComponent(lectureUid)}/slides/${encodeURIComponent(slideIndex)}/audio?${q.toString()}`,
      blobOrFile
    );
  },

  staffPreviewTtsText: (text) =>
    apiRequest("/api/staff/lectures/preview-tts-text", {
      method: "POST",
      body: JSON.stringify({ text: text || "" }),
    }),
};

/**
 * Gửi tín hiệu rời lớp học đáng tin cậy khi học sinh đóng tab / thoát trình duyệt
 */
export function sendBeaconCheckout(sessionId, currentTab) {
  const token = getToken();
  if (!token || !sessionId) return;
  const payload = JSON.stringify({
    token,
    session_id: sessionId,
    tab: currentTab,
  });
  try {
    const blob = new Blob([payload], { type: "application/json" });
    navigator.sendBeacon(withBase("/api/sessions/checkout"), blob);
  } catch {
    // Fallback
  }
}

export const VN_TIMEZONE = "Asia/Ho_Chi_Minh";

export function parseServerDate(isoStr) {
  if (!isoStr) return new Date(NaN);
  const raw = String(isoStr).trim();
  if (!raw) return new Date(NaN);
  // Nếu chuỗi cũ chưa có offset múi giờ (naive ISO), hiểu mặc định là giờ Việt Nam (+07:00)
  const hasTz = /(?:Z|[+\-]\d{2}:?\d{2})$/i.test(raw);
  const normalized = hasTz ? raw : `${raw.replace(" ", "T")}+07:00`;
  return new Date(normalized);
}

export function nowVnIso() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: VN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hh = map.hour === "24" ? "00" : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hh}:${map.minute}:${map.second}+07:00`;
}

export function formatDateTimeVN(isoStr) {
  if (!isoStr) return "—";
  const d = parseServerDate(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString("vi-VN", {
    timeZone: VN_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function formatTimeShort(isoStr) {
  if (!isoStr) return "--:--";
  const d = parseServerDate(isoStr);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("vi-VN", {
    timeZone: VN_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (hrs > 0) return `${hrs}g ${pad(mins)}p ${pad(secs)}s`;
  return `${pad(mins)}:${pad(secs)}`;
}
