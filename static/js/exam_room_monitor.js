// Phân hệ 3 & 5 (UI Giáo viên / Quản trị viên):
// - Dashboard Giám sát trực tiếp (Live Proctoring): 6 KPI, bảng HS theo thời gian thực,
//   âm báo cảnh báo tùy chọn, cưỡng chế thu bài (1 HS / nhiều HS / toàn phòng) & gia hạn giờ.
// - Quản lý nhiều lượt thi độc lập (Lượt 1, Lượt 2, Lượt 3...), 5 phương thức tính điểm chính thức,
//   cấp thêm lượt làm lại có lý do & thu hồi quyền chưa sử dụng.

import { api, formatDateTimeVN, formatDuration } from "./api.js";
import { escapeHtml } from "./format.js";
import { renderAntdPagination } from "./table_pagination.js?v=20261129-v24";
import { SCORING_POLICY_LABELS } from "./exam_room_builder.js?v=20261206-v43";

function fmtClockShort(sec) {
  if (sec === null || sec === undefined) return "—";
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtVNScore(val) {
  if (val === null || val === undefined || val === "") return "—";
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);
  return n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "").replace(".", ",");
}

export function playProctorAlertBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.24);
  } catch {}
}

// ==============================================================================
// 1. DASHBOARD GIÁM SÁT TRỰC TIẾP (LIVE PROCTORING) + CƯỠNG CHẾ THU BÀI
// ==============================================================================
export function renderLiveMonitorView({
  exams,
  selectedExamId,
  liveData,
  liveLoading,
  liveClassFilter,
  liveAutoRefresh,
  liveSoundAlert,
  selectedSessionUids,
  classes,
  pgStore,
}) {
  const kpi = liveData?.kpi || {
    total_assigned: 0,
    entered: 0,
    in_progress: 0,
    submitted: 0,
    warning: 0,
    disconnected: 0,
  };
  const students = liveData?.students || [];
  const alerts = liveData?.recent_alerts || [];
  const inProgressStudents = students.filter((s) => s.live_state === "in_progress" || s.live_state === "warning" || s.live_state === "disconnected");
  const stPage = pgStore.paginate("er_live_students", students, 15);

  const stateBadge = {
    in_progress: { cls: "is-teal", icon: "🟢" },
    warning: { cls: "is-amber", icon: "⚠️" },
    disconnected: { cls: "is-red", icon: "📡" },
    flagged: { cls: "is-red", icon: "🔴" },
    submitted: { cls: "is-blue", icon: "✓" },
    not_entered: { cls: "is-slate", icon: "○" },
  };

  return `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <!-- THANH CHỌN PHÒNG & ĐIỀU KHIỂN TRỰC TIẾP -->
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex:1;">
            <select class="form-control form-control-sm" id="er-live-exam-sel" style="min-width:260px;max-width:380px;font-weight:700;">
              <option value="">— Chọn phòng kiểm tra cần giám sát —</option>
              ${(exams || [])
                .map(
                  (ex) =>
                    `<option value="${ex.id}" ${Number(selectedExamId) === Number(ex.id) ? "selected" : ""}>[${escapeHtml(ex.exam_uid)}] ${escapeHtml(ex.title)} (${escapeHtml(ex.effective_status_label || ex.effective_status)})</option>`
                )
                .join("")}
            </select>
            <select class="form-control form-control-sm" id="er-live-class-sel" style="width:auto;">
              <option value="">Tất cả lớp</option>
              ${(classes || []).map((c) => `<option value="${escapeHtml(c)}" ${liveClassFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
            </select>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-er-live-reload" ${liveLoading ? "disabled" : ""}>
              ${liveLoading ? "Đang tải..." : "↻ Cập nhật ngay"}
            </button>
          </div>
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:0.81rem;">
            <label class="er-chk-inline">
              <input type="checkbox" id="chk-er-live-auto" ${liveAutoRefresh ? "checked" : ""} />
              <span>🔴 Tự cập nhật (4s)</span>
            </label>
            <label class="er-chk-inline">
              <input type="checkbox" id="chk-er-live-sound" ${liveSoundAlert ? "checked" : ""} />
              <span>🔔 Âm báo cảnh báo</span>
            </label>
          </div>
        </div>
      </div>

      ${
        !selectedExamId
          ? `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">Vui lòng chọn một phòng kiểm tra ở trên để mở <strong>Dashboard Giám sát trực tiếp</strong>.</div>`
          : !liveData
          ? liveLoading
            ? `<div class="card" style="text-align:center;padding:34px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải trạng thái phòng thi...</div>`
            : `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">Chưa tải được trạng thái phòng thi. Hãy bấm <strong>↻ Cập nhật ngay</strong> để thử lại.</div>`
          : `
        <!-- 6 THẺ KPI PHÒNG THI TRỰC TIẾP -->
        <div class="er-kpi-grid-6">
          <div class="er-kpi-card">
            <span class="er-kpi-lbl">HS được phân quyền</span>
            <strong class="er-kpi-val">${kpi.total_assigned}</strong>
          </div>
          <div class="er-kpi-card is-blue">
            <span class="er-kpi-lbl">Đã vào phòng</span>
            <strong class="er-kpi-val">${kpi.entered}</strong>
          </div>
          <div class="er-kpi-card is-teal">
            <span class="er-kpi-lbl">Đang làm bài</span>
            <strong class="er-kpi-val">${kpi.in_progress}</strong>
          </div>
          <div class="er-kpi-card is-green">
            <span class="er-kpi-lbl">Đã nộp bài</span>
            <strong class="er-kpi-val">${kpi.submitted}</strong>
          </div>
          <div class="er-kpi-card is-amber">
            <span class="er-kpi-lbl">Có cảnh báo</span>
            <strong class="er-kpi-val">${kpi.warning}</strong>
          </div>
          <div class="er-kpi-card is-red">
            <span class="er-kpi-lbl">Mất kết nối</span>
            <strong class="er-kpi-val">${kpi.disconnected}</strong>
          </div>
        </div>

        <!-- THANH CƯỠNG CHẾ THU BÀI & GIA HẠN -->
        <div class="card" style="border:1.5px solid #fecaca;background:linear-gradient(135deg,#fff5f5 0%,#ffffff 100%);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <strong style="color:#991b1b;font-size:0.92rem;">⚡ Điều hành phòng thi trực tiếp — ${escapeHtml(liveData.exam_title)}</strong>
              <div style="font-size:0.78rem;color:var(--text-secondary);">
                Đồng hồ máy chủ: <strong>${formatDateTimeVN(liveData.server_time)}</strong> · Đang thi: <strong>${inProgressStudents.length} HS</strong> · Đã chọn: <strong>${selectedSessionUids.size} HS</strong>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-er-live-extend-room">⏱+ Gia hạn giờ toàn phòng</button>
              <button type="button" class="btn btn-sm" style="background:#dc2626;color:#fff;border-color:#dc2626;" id="btn-er-force-selected" ${selectedSessionUids.size === 0 ? "disabled" : ""}>
                ⛔ Cưỡng chế thu bài đã chọn (${selectedSessionUids.size})
              </button>
              <button type="button" class="btn btn-sm" style="background:#7f1d1d;color:#fff;border-color:#7f1d1d;" id="btn-er-force-all" ${inProgressStudents.length === 0 ? "disabled" : ""}>
                🛑 Thu bài toàn phòng (${inProgressStudents.length})
              </button>
            </div>
          </div>
        </div>

        <div class="er-live-split">
          <!-- BẢNG GIÁM SÁT HỌC SINH TRỰC TIẾP -->
          <div class="card">
            <div class="rt-card-head">
              <div>
                <h3 class="card-title" style="margin:0 0 2px;">Bảng giám sát học sinh (${students.length})</h3>
                <p style="margin:0;font-size:0.79rem;color:var(--text-muted);">Học sinh có cảnh báo hoặc mất kết nối luôn được đẩy lên đầu bảng để dễ quan sát.</p>
              </div>
            </div>
            <div class="rt-table-wrap" id="er-live-table-wrap">
              <table class="rt-table">
                <thead>
                  <tr>
                    <th style="width:32px;"><input type="checkbox" id="chk-er-live-select-all" ${inProgressStudents.length > 0 && inProgressStudents.every((s) => selectedSessionUids.has(s.session_uid)) ? "checked" : ""} /></th>
                    <th>Học sinh</th>
                    <th>Lớp</th>
                    <th>Trạng thái</th>
                    <th>Thời gian còn lại</th>
                    <th>Tiến độ</th>
                    <th>Vi phạm</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    stPage.items.length
                      ? stPage.items
                          .map((s) => {
                            const b = stateBadge[s.live_state] || stateBadge.not_entered;
                            const isRunning = s.live_state === "in_progress" || s.live_state === "warning" || s.live_state === "disconnected";
                            const checked = isRunning && selectedSessionUids.has(s.session_uid);
                            return `
                              <tr style="${s.live_state === "disconnected" || s.live_state === "flagged" ? "background:#fef2f2;" : s.live_state === "warning" ? "background:#fffbeb;" : ""}">
                                <td>
                                  ${isRunning ? `<input type="checkbox" data-er-live-chk="${escapeHtml(s.session_uid)}" ${checked ? "checked" : ""} />` : ""}
                                </td>
                                <td>
                                  <div class="rt-stack">
                                    <span class="rt-primary">${escapeHtml(s.full_name)}</span>
                                    <span class="rt-sub">@${escapeHtml(s.username)}${s.attempt_number ? ` · Lượt ${s.attempt_number}${s.exam_code ? ` · Mã ${escapeHtml(s.exam_code)}` : ""}` : ""}</span>
                                  </div>
                                </td>
                                <td class="rt-nowrap"><span class="rt-num-badge is-teal">${escapeHtml(s.class_name || "—")}</span></td>
                                <td class="rt-nowrap">
                                  <span class="rt-num-badge ${b.cls}">${b.icon} ${escapeHtml(s.live_state_label)}</span>
                                  ${s.score !== null && s.score !== undefined ? `<div class="rt-sub" style="font-weight:700;color:#0f4c46;">Điểm: ${fmtVNScore(s.score)}/${fmtVNScore(s.max_score)}</div>` : ""}
                                </td>
                                <td class="rt-nowrap">
                                  <strong style="color:${isRunning && s.remaining_seconds <= 120 ? "#dc2626" : "inherit"};">
                                    ${isRunning ? fmtClockShort(s.remaining_seconds) : "—"}
                                  </strong>
                                  ${s.live_state === "disconnected" ? `<div class="rt-sub" style="color:#dc2626;">Mất nhịp ${s.heartbeat_gap_seconds}s</div>` : ""}
                                </td>
                                <td class="rt-nowrap">${s.total_questions ? `${s.answered_count}/${s.total_questions} câu` : "—"}</td>
                                <td class="rt-nowrap">
                                  <span class="rt-num-badge ${s.violation_count >= (s.max_violations || 3) ? "is-red" : s.violation_count > 0 ? "is-amber" : "is-slate"}">${s.violation_count}${s.max_violations ? `/${s.max_violations}` : ""}</span>
                                  ${s.total_away_seconds > 0 ? `<div class="rt-sub">${s.total_away_seconds}s rời trang</div>` : ""}
                                </td>
                                <td class="rt-nowrap">
                                  <div style="display:flex;gap:4px;">
                                    ${isRunning ? `<button type="button" class="btn btn-sm" style="background:#dc2626;color:#fff;padding:3px 7px;font-size:0.74rem;" data-er-force-one="${escapeHtml(s.session_uid)}" data-st-name="${escapeHtml(s.full_name)}">Thu bài</button>` : ""}
                                    ${isRunning ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:3px 7px;font-size:0.74rem;" data-er-ext-one="${escapeHtml(s.session_uid)}" title="Gia hạn riêng">+Giờ</button>` : ""}
                                    ${s.session_uid ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:3px 7px;font-size:0.74rem;" data-er-inspect-sess="${escapeHtml(s.session_uid)}">🔍 Chi tiết</button>` : ""}
                                  </div>
                                </td>
                              </tr>
                            `;
                          })
                          .join("")
                      : `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">Chưa có học sinh nào trong danh sách giám sát.</td></tr>`
                  }
                </tbody>
              </table>
            </div>
            ${renderAntdPagination(stPage, { unitLabel: "học sinh", compact: true })}
          </div>

          <!-- LUỒNG CẢNH BÁO TRỰC TIẾP -->
          <div class="card">
            <h3 class="card-title" style="margin:0 0 8px;">🔔 Cảnh báo trực tiếp (${alerts.length})</h3>
            <div id="er-live-alerts-scroll" style="max-height:520px;overflow:auto;display:flex;flex-direction:column;gap:8px;">
              ${
                alerts.length
                  ? alerts
                      .map(
                        (a) => `
                      <div class="er-alert-feed-item ${a.is_technical ? "is-tech" : a.event_type === "multi_device" || a.event_type === "auto_submitted" ? "is-danger" : "is-warn"}">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                          <strong style="font-size:0.81rem;">${escapeHtml(a.full_name)} (${escapeHtml(a.class_name || "—")})</strong>
                          <small style="color:var(--text-muted);">${formatDateTimeVN(a.created_at)}</small>
                        </div>
                        <div style="font-size:0.77rem;margin-top:2px;">
                          <span class="rt-num-badge ${a.is_technical ? "is-blue" : "is-amber"}" style="font-size:0.7rem;">${a.is_technical ? "Kỹ thuật" : "Vi phạm"}</span>
                          <strong>${escapeHtml(a.event_label)}</strong>${a.away_seconds ? ` (${a.away_seconds}s)` : ""}
                        </div>
                        ${a.detail ? `<div style="font-size:0.74rem;color:var(--text-secondary);margin-top:2px;">${escapeHtml(a.detail)}</div>` : ""}
                      </div>
                    `
                      )
                      .join("")
                  : `<div style="padding:20px;text-align:center;color:#15803d;background:#f0fdf4;border-radius:10px;font-size:0.82rem;">🟢 Chưa ghi nhận cảnh báo nào trong phòng thi này.</div>`
              }
            </div>
          </div>
        </div>
      `
      }
    </div>
  `;
}

// ==============================================================================
// 2. QUẢN LÝ NHIỀU LƯỢT THI & CẤP / THU HỒI QUYỀN LÀM LẠI
// ==============================================================================
export function renderAttemptsMatrixView({
  exams,
  selectedExamId,
  attemptsData,
  attemptsLoading,
  attClassFilter,
  attSearch,
  classes,
  pgStore,
}) {
  const students = attemptsData?.students || [];
  const maxCols = Math.max(1, Number(attemptsData?.max_attempt_columns || 1));
  const grants = attemptsData?.grants_history || [];
  const scoringPolicy = attemptsData?.scoring_policy || "highest";
  const stPage = pgStore.paginate("er_attempts_students", students, 12);
  const grPage = pgStore.paginate("er_attempts_grants", grants, 8);

  return `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <select class="form-control form-control-sm" id="er-att-exam-sel" style="min-width:260px;max-width:360px;font-weight:700;">
              <option value="">— Chọn phòng kiểm tra —</option>
              ${(exams || [])
                .map((ex) => `<option value="${ex.id}" ${Number(selectedExamId) === Number(ex.id) ? "selected" : ""}>[${escapeHtml(ex.exam_uid)}] ${escapeHtml(ex.title)}</option>`)
                .join("")}
            </select>
            <select class="form-control form-control-sm" id="er-att-class-sel" style="width:auto;">
              <option value="">Tất cả lớp</option>
              ${(classes || []).map((c) => `<option value="${escapeHtml(c)}" ${attClassFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
            </select>
            <input type="text" class="form-control form-control-sm" id="er-att-search" style="width:200px;" placeholder="Tìm tên, SBD học sinh..." value="${escapeHtml(attSearch)}" />
          </div>
          ${
            attemptsData
              ? `
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <label style="font-size:0.79rem;font-weight:700;margin:0;">Cách tính điểm chính thức:</label>
              <select class="form-control form-control-sm" id="er-att-scoring-pol" style="width:auto;font-weight:600;">
                ${Object.entries(SCORING_POLICY_LABELS)
                  .map(([k, v]) => `<option value="${k}" ${scoringPolicy === k ? "selected" : ""}>${escapeHtml(v)}</option>`)
                  .join("")}
              </select>
            </div>
          `
              : ""
          }
        </div>
      </div>

      ${
        !selectedExamId
          ? `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">Vui lòng chọn một phòng kiểm tra để xem bảng điểm từng lượt và cấp quyền làm lại.</div>`
          : !attemptsData
          ? attemptsLoading
            ? `<div class="card" style="text-align:center;padding:34px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải bảng lượt thi...</div>`
            : `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">Chưa tải được bảng quản lý lượt thi. Hãy chọn lại phòng kiểm tra để thử lại.</div>`
          : `
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">Bảng tổng hợp từng lượt thi (${students.length} học sinh)</h3>
              <p style="margin:0;font-size:0.8rem;color:var(--text-muted);">
                Mỗi lượt thi được lưu độc lập. Khi đổi <em>Cách tính điểm chính thức</em>, hệ thống cập nhật điểm chính thức ngay mà <strong>không làm mất</strong> điểm từng lượt.
                ${scoringPolicy === "manual" ? `<strong style="color:#0f766e;"> Chế độ Chọn thủ công đang bật: bấm vào ngôi sao ★ trên từng lượt để chọn làm điểm chính thức.</strong>` : ""}
              </p>
            </div>
          </div>

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Lớp</th>
                  ${Array.from({ length: maxCols }, (_, i) => `<th>Lượt ${i + 1}</th>`).join("")}
                  <th>Điểm TB</th>
                  <th>Điểm chính thức</th>
                  <th>Đã làm / Còn lại</th>
                  <th>Cấp quyền</th>
                </tr>
              </thead>
              <tbody>
                ${
                  stPage.items.length
                    ? stPage.items
                        .map((st) => {
                          const attByNum = {};
                          (st.attempts || []).forEach((a) => {
                            attByNum[a.attempt_number] = a;
                          });
                          return `
                            <tr>
                              <td>
                                <div class="rt-stack">
                                  <span class="rt-primary">${escapeHtml(st.full_name)}</span>
                                  <span class="rt-sub">@${escapeHtml(st.username)}</span>
                                </div>
                              </td>
                              <td class="rt-nowrap"><span class="rt-num-badge is-teal">${escapeHtml(st.class_name || "—")}</span></td>
                              ${Array.from({ length: maxCols }, (_, idx) => {
                                const a = attByNum[idx + 1];
                                if (!a) {
                                  return `<td class="rt-nowrap" style="color:var(--text-muted);font-size:0.78rem;">Chưa thi</td>`;
                                }
                                if (a.status === "in_progress") {
                                  return `<td class="rt-nowrap"><span class="rt-num-badge is-blue">⏳ Đang thi</span></td>`;
                                }
                                return `
                                  <td class="rt-nowrap">
                                    <div style="display:flex;align-items:center;gap:4px;">
                                      <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 6px;font-weight:700;${a.is_official ? "background:#f0fdfa;border:1px solid #0f766e;color:#0f4c46;" : ""}" data-er-inspect-sess="${escapeHtml(a.session_uid)}" title="Xem chi tiết lượt ${a.attempt_number} (Mã đề ${escapeHtml(a.exam_code || "0000")})">
                                        ${fmtVNScore(a.score)}${a.is_official ? " ★" : ""}
                                      </button>
                                      ${
                                        scoringPolicy === "manual" && !a.is_official
                                          ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:1px 5px;font-size:0.72rem;" data-er-pick-official="${escapeHtml(a.session_uid)}" title="Chọn lượt này làm điểm chính thức">☆</button>`
                                          : ""
                                      }
                                    </div>
                                    <div class="rt-sub" style="font-size:0.7rem;">Mã ${escapeHtml(a.exam_code || "0000")}${a.violation_count ? ` · ${a.violation_count} VP` : ""}</div>
                                  </td>
                                `;
                              }).join("")}
                              <td class="rt-nowrap">${fmtVNScore(st.average_score)}</td>
                              <td class="rt-nowrap">
                                <span class="rt-num-badge ${st.official_score !== null && st.official_score >= (attemptsData?.pass_score ?? 5) ? "is-green" : st.official_score !== null ? "is-amber" : "is-slate"}">
                                  ${st.official_score !== null ? `${fmtVNScore(st.official_score)} đ` : "Chưa có"}
                                </span>
                              </td>
                              <td class="rt-nowrap">
                                <strong>${st.attempts_used}</strong> / ${st.total_allowed_attempts}
                                <span class="rt-sub"> (còn ${st.attempts_remaining})</span>
                              </td>
                              <td class="rt-nowrap">
                                <button type="button" class="btn btn-secondary btn-sm" data-er-grant-user="${st.user_id}" data-er-grant-name="${escapeHtml(st.full_name)}">＋ Cấp lượt</button>
                              </td>
                            </tr>
                          `;
                        })
                        .join("")
                    : `<tr><td colspan="${maxCols + 6}" style="text-align:center;padding:24px;color:var(--text-muted);">Không có học sinh phù hợp.</td></tr>`
                }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(stPage, { unitLabel: "học sinh", compact: true })}
        </div>

        <!-- LỊCH SỬ CẤP & THU HỒI QUYỀN LÀM LẠI -->
        <div class="card">
          <h3 class="card-title" style="margin:0 0 8px;">🔑 Lịch sử cấp quyền làm lại riêng (${grants.length})</h3>
          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Lớp</th>
                  <th>Số lượt cấp</th>
                  <th>Lý do</th>
                  <th>Người cấp &amp; Thời điểm</th>
                  <th>Trạng thái</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                ${
                  grPage.items.length
                    ? grPage.items
                        .map(
                          (g) => `
                        <tr>
                          <td><strong>${escapeHtml(g.full_name)}</strong> <span class="rt-sub">@${escapeHtml(g.username)}</span></td>
                          <td class="rt-nowrap">${escapeHtml(g.class_name || "—")}</td>
                          <td class="rt-nowrap"><strong>+${g.extra_attempts}</strong></td>
                          <td style="font-size:0.81rem;">${escapeHtml(g.reason)}</td>
                          <td class="rt-nowrap">
                            <div>${escapeHtml(g.granted_by_name)}</div>
                            <div class="rt-sub">${formatDateTimeVN(g.granted_at)}</div>
                          </td>
                          <td class="rt-nowrap">
                            ${
                              g.status === "active"
                                ? `<span class="rt-num-badge is-green">Còn hiệu lực</span>`
                                : g.status === "used"
                                ? `<span class="rt-num-badge is-blue">Đã sử dụng</span>`
                                : `<span class="rt-num-badge is-slate">Đã thu hồi</span>`
                            }
                          </td>
                          <td class="rt-nowrap">
                            ${
                              g.status === "active"
                                ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--red);" data-er-revoke-grant="${g.id}">Thu hồi</button>`
                                : `<span style="font-size:0.75rem;color:var(--text-muted);">${g.revoked_by_name ? `Thu hồi bởi ${escapeHtml(g.revoked_by_name)}` : "—"}</span>`
                            }
                          </td>
                        </tr>
                      `
                        )
                        .join("")
                    : `<tr><td colspan="7" style="text-align:center;padding:18px;color:var(--text-muted);">Chưa có lượt cấp quyền làm lại riêng nào cho phòng này.</td></tr>`
                }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(grPage, { unitLabel: "lượt cấp quyền", compact: true })}
        </div>
      `
      }
    </div>
  `;
}

export function bindLiveMonitorEvents(container, ctx) {
  const { selectedExamId, liveData, selectedSessionUids, showToast, onReloadLive, onInspectSession } = ctx;

  container.querySelector("#er-live-exam-sel")?.addEventListener("change", (e) => {
    ctx.setSelectedExam(Number(e.target.value) || null, "live");
  });
  container.querySelector("#er-live-class-sel")?.addEventListener("change", (e) => {
    ctx.setLiveClassFilter(e.target.value);
  });
  container.querySelector("#btn-er-live-reload")?.addEventListener("click", () => onReloadLive(true));
  container.querySelector("#chk-er-live-auto")?.addEventListener("change", (e) => ctx.setLiveAutoRefresh(e.target.checked));
  container.querySelector("#chk-er-live-sound")?.addEventListener("change", (e) => ctx.setLiveSoundAlert(e.target.checked));

  container.querySelector("#chk-er-live-select-all")?.addEventListener("change", (e) => {
    const students = liveData?.students || [];
    const running = students.filter((s) => s.live_state === "in_progress" || s.live_state === "warning" || s.live_state === "disconnected");
    selectedSessionUids.clear();
    if (e.target.checked) running.forEach((s) => selectedSessionUids.add(s.session_uid));
    ctx.render();
  });

  container.querySelectorAll("[data-er-live-chk]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const uid = cb.dataset.erLiveChk;
      if (cb.checked) selectedSessionUids.add(uid);
      else selectedSessionUids.delete(uid);
      ctx.render();
    });
  });

  const doForceSubmit = async (scope, sessionUids = [], label = "") => {
    const reason = window.prompt(
      `XÁC NHẬN CƯỠNG CHẾ THU BÀI (${label})\nHệ thống sẽ lưu toàn bộ câu trả lời hiện có, khóa chỉnh sửa, chấm điểm ngay và lưu nhật ký.\nNhập lý do thu bài:`,
      "Hết thời gian / Yêu cầu thu bài từ Giáo viên"
    );
    if (reason === null) return;
    try {
      const res = await api.staffForceSubmitExam(selectedExamId, {
        scope,
        session_uids: sessionUids,
        reason: reason.trim() || "Giáo viên cưỡng chế thu bài",
      });
      selectedSessionUids.clear();
      showToast(res.message || "Đã cưỡng chế thu bài thành công!", "success");
      await onReloadLive(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  container.querySelector("#btn-er-force-selected")?.addEventListener("click", () => {
    const arr = Array.from(selectedSessionUids);
    if (arr.length) doForceSubmit("selected", arr, `${arr.length} học sinh đã chọn`);
  });
  container.querySelector("#btn-er-force-all")?.addEventListener("click", () => {
    doForceSubmit("all", [], "TOÀN BỘ HỌC SINH ĐANG THI TRONG PHÒNG");
  });
  container.querySelectorAll("[data-er-force-one]").forEach((btn) => {
    btn.addEventListener("click", () => {
      doForceSubmit("selected", [btn.dataset.erForceOne], `Học sinh ${btn.dataset.stName}`);
    });
  });

  container.querySelector("#btn-er-live-extend-room")?.addEventListener("click", async () => {
    const mRaw = window.prompt("Nhập số phút gia hạn thêm cho toàn phòng (1–120 phút):", "5");
    if (!mRaw) return;
    const mins = parseInt(mRaw, 10);
    if (!Number.isFinite(mins) || mins < 1 || mins > 120) return showToast("Số phút không hợp lệ.", "error");
    try {
      const res = await api.staffExtendExamTime(selectedExamId, { add_minutes: mins });
      showToast(res.message || `Đã gia hạn +${mins} phút!`, "success");
      await onReloadLive(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelectorAll("[data-er-ext-one]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const suid = btn.dataset.erExtOne;
      const mRaw = window.prompt("Nhập số phút gia hạn riêng cho học sinh này (1–60 phút):", "5");
      if (!mRaw) return;
      const mins = parseInt(mRaw, 10);
      if (!Number.isFinite(mins) || mins < 1 || mins > 60) return showToast("Số phút không hợp lệ.", "error");
      try {
        const res = await api.staffExtendExamTime(selectedExamId, { session_uid: suid, add_minutes: mins });
        showToast(res.message || `Đã gia hạn +${mins} phút cho học sinh!`, "success");
        await onReloadLive(true);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  // Nút [data-er-inspect-sess] đã được gắn tập trung trong bindHistoryAndAnalyticsEvents
}

export function bindAttemptsMatrixEvents(container, ctx) {
  const { selectedExamId, showToast, onReloadAttempts, onReloadRooms } = ctx;

  container.querySelector("#er-att-exam-sel")?.addEventListener("change", (e) => {
    ctx.setSelectedExam(Number(e.target.value) || null, "attempts");
  });
  container.querySelector("#er-att-class-sel")?.addEventListener("change", (e) => {
    ctx.setAttClassFilter(e.target.value);
  });
  container.querySelector("#er-att-search")?.addEventListener("input", (e) => {
    ctx.setAttSearch(e.target.value);
  });

  container.querySelector("#er-att-scoring-pol")?.addEventListener("change", async (e) => {
    if (!selectedExamId) return;
    try {
      await api.staffUpdateGradedExam(selectedExamId, { scoring_policy: e.target.value });
      showToast(`Đã đổi cách tính điểm chính thức thành: ${SCORING_POLICY_LABELS[e.target.value]}`, "success");
      await onReloadRooms(false);
      await onReloadAttempts(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  container.querySelectorAll("[data-er-pick-official]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const suid = btn.dataset.erPickOfficial;
      try {
        const res = await api.staffPickOfficialAttempt(selectedExamId, { session_uid: suid });
        showToast(res.message || "Đã chọn lượt thi chính thức!", "success");
        await onReloadAttempts(true);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  container.querySelectorAll("[data-er-grant-user]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uid = Number(btn.dataset.erGrantUser);
      const name = btn.dataset.erGrantName || "";
      const reason = window.prompt(`Cấp thêm 1 lượt làm bài cho học sinh "${name}".\nVui lòng nhập lý do cấp quyền (bắt buộc lưu nhật ký):`, "Sự cố mạng / Cho phép kiểm tra cải thiện");
      if (reason === null) return;
      if (!reason.trim()) return showToast("Vui lòng nhập lý do cấp thêm lượt.", "error");
      try {
        const res = await api.staffGrantRetake(selectedExamId, {
          user_id: uid,
          extra_attempts: 1,
          reason: reason.trim(),
        });
        showToast(res.message || "Đã cấp thêm 1 lượt làm bài!", "success");
        await onReloadAttempts(true);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  container.querySelectorAll("[data-er-revoke-grant]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const gid = Number(btn.dataset.erRevokeGrant);
      if (!window.confirm("Xác nhận thu hồi quyền làm lại chưa sử dụng này?")) return;
      try {
        const res = await api.staffRevokeRetake(selectedExamId, gid);
        showToast(res.message || "Đã thu hồi quyền làm lại.", "success");
        await onReloadAttempts(true);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });

  // Nút [data-er-inspect-sess] đã được gắn tập trung trong bindHistoryAndAnalyticsEvents
}
