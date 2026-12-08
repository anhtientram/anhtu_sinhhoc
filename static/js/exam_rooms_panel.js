// Bộ điều phối Trung tâm Quản lý Phòng Kiểm tra Trực tuyến (4 Phân hệ / 5 Không gian làm việc)
// Gắn trực tiếp vào thẻ "Kiểm tra & Chống gian lận" trong Bảng điều khiển Giáo viên / Quản trị viên.

import { api } from "./api.js";
import { bindAntdPaginationEvents, createPaginationStore } from "./table_pagination.js?v=20261129-v24";
import {
  bindRoomBuilderEvents,
  buildRoomPayloadFromDraft,
  closeRoomActionMenu,
  createInitialRoomDraft,
  renderRoomBuilderAndList,
  roomToDraft,
} from "./exam_room_builder.js?v=20261206-v43";
import {
  bindAttemptsMatrixEvents,
  bindLiveMonitorEvents,
  playProctorAlertBeep,
  renderAttemptsMatrixView,
  renderLiveMonitorView,
} from "./exam_room_monitor.js?v=20261208-v45";
import {
  bindHistoryAndAnalyticsEvents,
  bindSessionInspectModalEvents,
  renderAnalyticsDashboardView,
  renderHistorySearchView,
  renderSessionInspectModal,
} from "./exam_room_analytics.js?v=20261208-v45";

let _livePollTimer = null;
let _inspectEscCleanup = null;

export function stopExamRoomsTimers() {
  closeRoomActionMenu();
  if (_inspectEscCleanup) {
    _inspectEscCleanup();
    _inspectEscCleanup = null;
  }
  if (_livePollTimer) {
    clearInterval(_livePollTimer);
    _livePollTimer = null;
  }
}

export function mountExamRoomsPanel(container, { activeTopicId, classes = [], showToast }) {
  stopExamRoomsTimers();
  if (!container) return;

  const pgStore = createPaginationStore({
    er_rooms: { pageSize: 8 },
    er_live_students: { pageSize: 15 },
    er_attempts_students: { pageSize: 12 },
    er_attempts_grants: { pageSize: 8 },
    er_history_items: { pageSize: 12 },
    er_ana_questions: { pageSize: 10 },
  });

  const st = {
    activeView: "rooms", // 'rooms' | 'live' | 'attempts' | 'history' | 'analytics'
    loading: true,
    exams: [],
    poolData: null,
    selectedExamId: null,

    // Rooms view
    showForm: false,
    saving: false,
    draft: createInitialRoomDraft(activeTopicId),
    roomSearch: "",
    roomStatusFilter: "",
    mockPreviewModal: null,

    // Live view
    liveData: null,
    liveLoading: false,
    liveClassFilter: "",
    liveAutoRefresh: true,
    liveSoundAlert: false,
    lastAlertId: 0,
    selectedSessionUids: new Set(),

    // Attempts view
    attemptsData: null,
    attemptsLoading: false,
    attClassFilter: "",
    attSearch: "",

    // History view
    historyFilters: { q: "", exam_id: "", class_name: "", date_from: "", date_to: "" },
    historyData: null,
    historyLoading: false,

    // Analytics view
    anaFilters: { class_name: "", date_from: "", date_to: "", attempt_scope: "official" },
    analyticsData: null,
    analyticsLoading: false,
    analyticsError: "",
    baseError: "",
    liveError: "",
    attemptsError: "",
    historyError: "",

    // Shared Session Inspect Modal
    inspectModal: null, // { loading, error, data, tab }
  };

  function isMounted() {
    return typeof document !== "undefined" && document.body.contains(container);
  }

  function ensurePanelShell() {
    let mainHost = container.querySelector(":scope > #er-panel-main-host");
    let modalHost = container.querySelector(":scope > #er-inspect-modal-host");
    if (!mainHost || !modalHost) {
      container.innerHTML = `<div id="er-panel-main-host"></div><div id="er-inspect-modal-host"></div>`;
      mainHost = container.querySelector(":scope > #er-panel-main-host");
      modalHost = container.querySelector(":scope > #er-inspect-modal-host");
    }
    return { mainHost, modalHost };
  }

  function syncLivePollTimer() {
    if (_livePollTimer) {
      clearInterval(_livePollTimer);
      _livePollTimer = null;
    }
    if (st.activeView === "live" && st.liveAutoRefresh && st.selectedExamId) {
      _livePollTimer = setInterval(() => {
        if (!isMounted()) {
          stopExamRoomsTimers();
          return;
        }
        if (typeof document !== "undefined" && document.hidden) return;
        if (st.inspectModal) return;
        const activeEl = typeof document !== "undefined" ? document.activeElement : null;
        if (activeEl && activeEl.tagName === "SELECT" && container.contains(activeEl)) return;
        if (st.activeView === "live" && st.selectedExamId && !st.liveLoading) {
          loadLive(true, true);
        }
      }, 4500);
    }
  }

  async function loadBaseData(force = false) {
    if (!force && st.poolData && st.exams.length) return;
    st.loading = !st.poolData;
    st.baseError = "";
    render();
    try {
      const [exSettled, poolSettled] = await Promise.allSettled([
        api.getGradedExams("", false),
        api.staffGradedMatrixPool(),
      ]);
      if (exSettled.status === "fulfilled") {
        st.exams = exSettled.value?.exams || [];
      } else {
        st.baseError = exSettled.reason?.message || "Không thể tải danh sách phòng kiểm tra.";
      }
      if (poolSettled.status === "fulfilled") {
        st.poolData = poolSettled.value || { topics: [], mock_exams: [], classes: [], school_years: [] };
      } else {
        st.poolData = st.poolData || { topics: [], mock_exams: [], classes: [], school_years: [] };
        const pErr = poolSettled.reason?.message || "Không thể tải dữ liệu ma trận ngân hàng câu hỏi.";
        st.baseError = st.baseError ? `${st.baseError} · ${pErr}` : pErr;
      }
      if (st.baseError) {
        showToast(st.baseError, "error");
      }
      if (!st.selectedExamId && st.exams.length) {
        const running = st.exams.find((e) => e.effective_status === "in_progress" || e.effective_status === "open");
        const withSub = st.exams.find((e) => Number(e.stats?.submitted || 0) > 0);
        st.selectedExamId = (running || withSub || st.exams[0]).id;
      }
      if (!st.draft.editingId && st.poolData.school_years?.length && !st.draft.school_year) {
        st.draft.school_year = st.poolData.school_years[0];
      }
    } catch (err) {
      st.baseError = err.message || "Không thể tải dữ liệu Phòng kiểm tra.";
      showToast(st.baseError, "error");
    } finally {
      st.loading = false;
      render();
    }
  }

  async function loadLive(force = false, silent = false) {
    if (!st.selectedExamId) {
      st.liveData = null;
      if (!silent) render();
      return;
    }
    if (!force && st.liveData && Number(st.liveData.exam_id) === Number(st.selectedExamId)) return;
    st.liveLoading = true;
    if (!silent) render();
    try {
      const data = await api.staffGradedExamLive(st.selectedExamId, st.liveClassFilter);
      const newAlertId = Number(data?.latest_alert_id || 0);
      if (silent && st.liveSoundAlert && st.lastAlertId > 0 && newAlertId > st.lastAlertId) {
        playProctorAlertBeep();
        const latest = data?.recent_alerts?.[0];
        if (latest) {
          showToast(`⚠️ Cảnh báo mới: ${latest.full_name} (${latest.class_name || ""}) — ${latest.event_label}`, "error");
        }
      }
      if (newAlertId > 0) st.lastAlertId = newAlertId;
      st.liveData = data;
    } catch (err) {
      if (!silent) showToast(err.message || "Không thể tải dữ liệu giám sát trực tiếp.", "error");
    } finally {
      st.liveLoading = false;
      if (isMounted()) render();
    }
  }

  async function loadAttempts(force = false) {
    if (!st.selectedExamId) {
      st.attemptsData = null;
      render();
      return;
    }
    if (!force && st.attemptsData && Number(st.attemptsData.exam_id) === Number(st.selectedExamId)) return;
    st.attemptsLoading = true;
    render();
    try {
      st.attemptsData = await api.staffGradedExamAttempts(st.selectedExamId, {
        class_name: st.attClassFilter,
        q: st.attSearch,
      });
    } catch (err) {
      showToast(err.message || "Không thể tải bảng quản lý lượt thi.", "error");
    } finally {
      st.attemptsLoading = false;
      if (isMounted()) render();
    }
  }

  async function loadHistory(force = false) {
    if (!force && st.historyData) return;
    st.historyLoading = true;
    render();
    try {
      st.historyData = await api.staffGradedExamHistory(st.historyFilters);
    } catch (err) {
      showToast(err.message || "Không thể tra cứu lịch sử làm bài.", "error");
    } finally {
      st.historyLoading = false;
      if (isMounted()) render();
    }
  }

  async function loadAnalytics(force = false) {
    if (!st.selectedExamId && st.exams.length) {
      const withSub = st.exams.find((e) => Number(e.stats?.submitted || 0) > 0);
      st.selectedExamId = (withSub || st.exams[0]).id;
    }
    if (!st.selectedExamId) {
      st.analyticsData = null;
      st.analyticsError = "";
      render();
      return;
    }
    if (!force && st.analyticsData && Number(st.analyticsData.exam_id) === Number(st.selectedExamId)) return;
    st.analyticsLoading = true;
    st.analyticsError = "";
    render();
    try {
      st.analyticsData = await api.staffGradedExamAnalytics(st.selectedExamId, st.anaFilters);
    } catch (err) {
      const statusHint =
        err?.status === 404
          ? " (Máy chủ server.py có thể chưa được khởi động lại sau khi cập nhật — hãy dừng và chạy lại lệnh: python3 server.py)"
          : "";
      st.analyticsError = `${err.message || "Không thể tải thống kê phân tích phòng thi."}${statusHint}`;
      showToast(st.analyticsError, "error");
    } finally {
      st.analyticsLoading = false;
      if (isMounted()) render();
    }
  }

  let inspectReqSeq = 0;

  function closeInspectModal() {
    inspectReqSeq += 1;
    st.inspectModal = null;
    renderInspectModal();
    if (st.activeView === "live" && st.liveAutoRefresh && st.selectedExamId && !st.liveLoading) {
      loadLive(true, true);
    }
  }

  function buildInspectModalCtx() {
    return {
      activeView: st.activeView,
      inspectModal: st.inspectModal,
      showToast,
      onReloadLive: (force, silent = false) => loadLive(force, silent),
      onReloadAttempts: (force) => loadAttempts(force),
      onReloadHistory: (force) => loadHistory(force),
      onInspectSession: openInspectSession,
      renderInspectModal,
      closeInspectModal,
    };
  }

  function renderInspectModal() {
    if (!isMounted()) return;
    if (_inspectEscCleanup) {
      _inspectEscCleanup();
      _inspectEscCleanup = null;
    }
    const { modalHost } = ensurePanelShell();
    modalHost.innerHTML = renderSessionInspectModal(st.inspectModal);
    if (st.inspectModal) {
      const onKey = (e) => {
        if (e.key === "Escape" && st.inspectModal) {
          closeInspectModal();
        }
      };
      document.addEventListener("keydown", onKey);
      _inspectEscCleanup = () => document.removeEventListener("keydown", onKey);
      bindSessionInspectModalEvents(modalHost, buildInspectModalCtx());
    }
  }

  async function openInspectSession(sessionUid, opts = {}) {
    if (!sessionUid) return;
    const reqId = ++inspectReqSeq;
    const nextTab = opts.keepTab && st.inspectModal?.tab ? st.inspectModal.tab : "paper";
    st.inspectModal = {
      reqId,
      loading: true,
      error: "",
      data: opts.keepTab ? st.inspectModal?.data || null : null,
      tab: nextTab,
      noAnim: Boolean(opts.noAnim),
    };
    renderInspectModal();
    try {
      const data = await api.staffInspectGradedSession(sessionUid);
      if (!isMounted() || !st.inspectModal || st.inspectModal.reqId !== reqId) return;
      st.inspectModal = {
        reqId,
        loading: false,
        error: "",
        data,
        tab: st.inspectModal.tab || nextTab,
        noAnim: true,
      };
    } catch (err) {
      if (!isMounted() || !st.inspectModal || st.inspectModal.reqId !== reqId) return;
      st.inspectModal = {
        reqId,
        loading: false,
        error: err.message || "Không thể tải chi tiết bài làm.",
        data: null,
        tab: st.inspectModal.tab || nextTab,
        noAnim: true,
      };
    }
    if (isMounted()) renderInspectModal();
  }

  async function openMockPreview(mockExamId) {
    st.mockPreviewModal = { loading: true, error: "", data: null };
    render();
    try {
      const res = await api.getMockExam(mockExamId, true);
      st.mockPreviewModal = { loading: false, error: "", data: res.exam || res };
    } catch (err) {
      st.mockPreviewModal = { loading: false, error: err.message || "Không thể xem trước đề thi thử.", data: null };
    }
    if (isMounted()) render();
  }

  function switchView(view, examId = null) {
    closeRoomActionMenu();
    if (st.inspectModal) {
      inspectReqSeq += 1;
      st.inspectModal = null;
      renderInspectModal();
    }
    if (examId) {
      st.selectedExamId = examId;
      st.liveData = null;
      st.attemptsData = null;
      st.analyticsData = null;
    } else if (view === "analytics" && st.exams.length) {
      const curEx = st.exams.find((e) => Number(e.id) === Number(st.selectedExamId));
      if (!curEx || Number(curEx.stats?.submitted || 0) === 0) {
        const withSub = st.exams.find((e) => Number(e.stats?.submitted || 0) > 0);
        if (withSub && Number(withSub.id) !== Number(st.selectedExamId)) {
          st.selectedExamId = withSub.id;
          st.analyticsData = null;
        }
      }
    }
    st.activeView = view;
    syncLivePollTimer();
    if (view === "live") loadLive(true);
    else if (view === "attempts") loadAttempts(true);
    else if (view === "history") loadHistory(true);
    else if (view === "analytics") loadAnalytics(true);
    else render();
  }

  function getMergedClasses() {
    const set = new Set(classes || []);
    (st.poolData?.classes || []).forEach((c) => {
      if (c.class_name) set.add(c.class_name);
    });
    return Array.from(set).sort();
  }

  function render() {
    closeRoomActionMenu();
    if (!isMounted()) return;
    const { mainHost } = ensurePanelShell();
    const allClassNames = getMergedClasses();

    if (st.loading && !st.poolData) {
      mainHost.innerHTML = `<div class="card" style="text-align:center;padding:38px;"><div class="spinner" style="margin:0 auto 12px;"></div>Đang tải Trung tâm Kiểm tra Trực tuyến...</div>`;
      return;
    }

    const activeCount = (st.exams || []).filter((e) => e.effective_status === "open" || e.effective_status === "in_progress").length;

    let subviewHtml = "";
    try {
      subviewHtml =
        st.activeView === "rooms"
          ? renderRoomBuilderAndList({
              exams: st.exams,
              poolData: st.poolData,
              draft: st.draft,
              showForm: st.showForm,
              saving: st.saving,
              roomSearch: st.roomSearch,
              roomStatusFilter: st.roomStatusFilter,
              pgStore,
              mockPreviewModal: st.mockPreviewModal,
            })
          : st.activeView === "live"
          ? renderLiveMonitorView({
              exams: st.exams,
              selectedExamId: st.selectedExamId,
              liveData: st.liveData,
              liveLoading: st.liveLoading,
              liveClassFilter: st.liveClassFilter,
              liveAutoRefresh: st.liveAutoRefresh,
              liveSoundAlert: st.liveSoundAlert,
              selectedSessionUids: st.selectedSessionUids,
              classes: allClassNames,
              pgStore,
            })
          : st.activeView === "attempts"
          ? renderAttemptsMatrixView({
              exams: st.exams,
              selectedExamId: st.selectedExamId,
              attemptsData: st.attemptsData,
              attemptsLoading: st.attemptsLoading,
              attClassFilter: st.attClassFilter,
              attSearch: st.attSearch,
              classes: allClassNames,
              pgStore,
            })
          : st.activeView === "history"
          ? renderHistorySearchView({
              exams: st.exams,
              classes: allClassNames,
              historyFilters: st.historyFilters,
              historyData: st.historyData,
              historyLoading: st.historyLoading,
              pgStore,
            })
          : renderAnalyticsDashboardView({
              exams: st.exams,
              classes: allClassNames,
              selectedExamId: st.selectedExamId,
              anaFilters: st.anaFilters,
              analyticsData: st.analyticsData,
              analyticsLoading: st.analyticsLoading,
              analyticsError: st.analyticsError,
              pgStore,
            });
    } catch (renderErr) {
      console.error("[ExamRoomsPanel render error]", renderErr);
      subviewHtml = `<div class="card" style="border-color:#fecaca;color:#b91c1c;"><strong>Lỗi hiển thị giao diện:</strong> ${String(renderErr?.message || renderErr)}</div>`;
    }

    const prevLiveTblWrap = st.activeView === "live" ? mainHost.querySelector("#er-live-table-wrap") : null;
    const prevLiveAlerts = st.activeView === "live" ? mainHost.querySelector("#er-live-alerts-scroll") : null;
    const savedLiveTableScroll = prevLiveTblWrap
      ? { left: prevLiveTblWrap.scrollLeft, top: prevLiveTblWrap.scrollTop }
      : null;
    const savedLiveAlertsTop = prevLiveAlerts ? prevLiveAlerts.scrollTop : null;

    mainHost.innerHTML = `
      <div class="er-panel-root">
        ${
          st.baseError
            ? `<div class="card" style="border:1.5px solid #fca5a5;background:#fef2f2;color:#991b1b;font-size:0.84rem;">
                 ⚠️ <strong>Cảnh báo kết nối API Phòng thi:</strong> ${st.baseError.replace(/</g, "&lt;")}
                 <div style="margin-top:4px;font-size:0.78rem;color:#7f1d1d;">Mẹo: Nếu bạn vừa cập nhật mã nguồn, hãy dừng tiến trình cũ và chạy lại <code>python3 server.py</code> rồi tải lại trang (<code>Cmd + Shift + R</code>).</div>
               </div>`
            : ""
        }
        <div class="er-subnav-bar">
          <button type="button" class="er-subnav-btn ${st.activeView === "rooms" ? "active" : ""}" data-er-tab="rooms">
            📋 Quản lý Phòng thi <span class="er-nav-pill">${st.exams.length}</span>
          </button>
          <button type="button" class="er-subnav-btn ${st.activeView === "live" ? "active" : ""}" data-er-tab="live">
            📡 Giám sát trực tiếp ${activeCount > 0 ? `<span class="er-nav-pill is-live">${activeCount} mở</span>` : ""}
          </button>
          <button type="button" class="er-subnav-btn ${st.activeView === "attempts" ? "active" : ""}" data-er-tab="attempts">
            🔁 Lượt thi &amp; Cấp quyền
          </button>
          <button type="button" class="er-subnav-btn ${st.activeView === "history" ? "active" : ""}" data-er-tab="history">
            📜 Lịch sử &amp; Tra cứu
          </button>
          <button type="button" class="er-subnav-btn ${st.activeView === "analytics" ? "active" : ""}" data-er-tab="analytics">
            📊 Thống kê, Biểu đồ &amp; Excel
          </button>
        </div>

        <div class="er-subview-body">
          ${subviewHtml}
        </div>
      </div>
    `;

    if (st.activeView === "live") {
      if (savedLiveTableScroll) {
        const nextTblWrap = mainHost.querySelector("#er-live-table-wrap");
        if (nextTblWrap) {
          nextTblWrap.scrollLeft = savedLiveTableScroll.left;
          nextTblWrap.scrollTop = savedLiveTableScroll.top;
        }
      }
      if (savedLiveAlertsTop !== null) {
        const nextAlerts = mainHost.querySelector("#er-live-alerts-scroll");
        if (nextAlerts) nextAlerts.scrollTop = savedLiveAlertsTop;
      }
    }

    // Bind subnav & pagination
    mainHost.querySelectorAll("[data-er-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.erTab));
    });
    bindAntdPaginationEvents(mainHost, pgStore, (_k, prevY) => {
      render();
      if (typeof window !== "undefined") requestAnimationFrame(() => window.scrollTo(0, prevY));
    });

    const commonCtx = {
      activeView: st.activeView,
      selectedExamId: st.selectedExamId,
      exams: st.exams,
      draft: st.draft,
      poolData: st.poolData,
      liveData: st.liveData,
      selectedSessionUids: st.selectedSessionUids,
      historyFilters: st.historyFilters,
      anaFilters: st.anaFilters,
      inspectModal: st.inspectModal,
      render,
      renderInspectModal,
      showToast,
      onReloadRooms: (force) => loadBaseData(force),
      onReloadLive: (force, silent = false) => loadLive(force, silent),
      onReloadAttempts: (force) => loadAttempts(force),
      onReloadHistory: (force) => loadHistory(force),
      onReloadAnalytics: (force) => loadAnalytics(force),
      onSwitchTab: (view, eid) => switchView(view, eid),
      onInspectSession: openInspectSession,
      closeInspectModal,
      onOpenMockPreview: openMockPreview,
      closeMockPreview: () => {
        st.mockPreviewModal = null;
        render();
      },
      toggleForm: () => {
        if (st.showForm) {
          st.showForm = false;
        } else {
          st.draft = createInitialRoomDraft(activeTopicId, st.poolData?.school_years || []);
          st.showForm = true;
        }
        render();
      },
      cancelForm: () => {
        st.showForm = false;
        st.draft = createInitialRoomDraft(activeTopicId, st.poolData?.school_years || []);
        render();
      },
      startEditRoom: (examId) => {
        const ex = st.exams.find((x) => Number(x.id) === Number(examId));
        if (!ex) return;
        st.draft = roomToDraft(ex);
        st.showForm = true;
        render();
        container.scrollIntoView({ behavior: "smooth", block: "start" });
      },
      submitRoomForm: async () => {
        if (st.saving) return;
        const payload = buildRoomPayloadFromDraft(st.draft);
        if (!payload.title) {
          return showToast("Vui lòng nhập Tên phòng kiểm tra.", "error");
        }
        if (payload.restrict_by_class && (!payload.allowed_classes || !payload.allowed_classes.length)) {
          return showToast("Vui lòng chọn ít nhất 1 lớp được phân quyền.", "error");
        }
        if (payload.source_type === "mock_exam" && !payload.mock_exam_id) {
          return showToast("Vui lòng chọn một đề từ mục Thi thử Tốt nghiệp.", "error");
        }
        st.saving = true;
        render();
        try {
          let res;
          if (st.draft.editingId) {
            res = await api.staffUpdateGradedExam(st.draft.editingId, payload);
          } else {
            res = await api.staffCreateGradedExam(payload);
          }
          showToast(res.message || "Đã lưu phòng kiểm tra thành công!", "success");
          st.showForm = false;
          st.draft = createInitialRoomDraft(activeTopicId, st.poolData?.school_years || []);
          if (res?.exam?.id) st.selectedExamId = res.exam.id;
          await loadBaseData(true);
        } catch (err) {
          showToast(err.message || "Không thể lưu phòng kiểm tra.", "error");
        } finally {
          st.saving = false;
          render();
        }
      },
      setRoomSearch: (val) => {
        st.roomSearch = val;
        pgStore.resetPage("er_rooms");
        render();
        const inp = container.querySelector("#er-room-search");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      },
      setRoomStatusFilter: (val) => {
        st.roomStatusFilter = val;
        pgStore.resetPage("er_rooms");
        render();
      },
      setSelectedExam: (eid, targetView) => {
        st.selectedExamId = eid;
        st.liveData = null;
        st.attemptsData = null;
        st.analyticsData = null;
        st.selectedSessionUids.clear();
        st.lastAlertId = 0;
        syncLivePollTimer();
        if (targetView === "live") loadLive(true);
        else if (targetView === "attempts") loadAttempts(true);
        else if (targetView === "analytics") loadAnalytics(true);
        else render();
      },
      setLiveClassFilter: (val) => {
        st.liveClassFilter = val;
        pgStore.resetPage("er_live_students");
        loadLive(true);
      },
      setLiveAutoRefresh: (val) => {
        st.liveAutoRefresh = Boolean(val);
        syncLivePollTimer();
      },
      setLiveSoundAlert: (val) => {
        st.liveSoundAlert = Boolean(val);
        if (val) playProctorAlertBeep();
      },
      setAttClassFilter: (val) => {
        st.attClassFilter = val;
        pgStore.resetPage("er_attempts_students");
        loadAttempts(true);
      },
      setAttSearch: (val) => {
        st.attSearch = val;
        pgStore.resetPage("er_attempts_students");
        loadAttempts(true);
        const inp = container.querySelector("#er-att-search");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      },
    };

    if (st.activeView === "rooms") bindRoomBuilderEvents(mainHost, commonCtx);
    else if (st.activeView === "live") bindLiveMonitorEvents(mainHost, commonCtx);
    else if (st.activeView === "attempts") bindAttemptsMatrixEvents(mainHost, commonCtx);
    bindHistoryAndAnalyticsEvents(mainHost, commonCtx);
  }

  loadBaseData(true);
}
