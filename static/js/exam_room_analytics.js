// Phân hệ 6, 7 & 8 (UI Giáo viên / Quản trị viên):
// - Lịch sử làm bài & Tra cứu đa tiêu chí (Họ tên, SBD, Lớp, Tên phòng, Từ ngày - Đến ngày)
// - Modal Chi tiết bài làm: Mã đề trộn thực tế, câu trả lời từng câu, lịch sử đổi đáp án, sự kiện vi phạm, điều chỉnh đặc biệt có nhật ký audit.
// - Dashboard Biểu đồ kết quả: Phân bố điểm, Tỷ lệ Đạt/Chưa đạt, Đúng/Sai/Bỏ trống, So sánh các lớp, So sánh giữa các lượt thi, 3 mức độ nhận thức.
// - Thống kê từng câu hỏi (tỷ lệ sai cao) + Thống kê Ma trận 3 mức độ + Xuất Excel (.xlsx) chuyên nghiệp 18 cột (5 chế độ).

import { api, formatDateTimeVN, formatDuration } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";
import { renderAntdPagination } from "./table_pagination.js?v=20261129-v24";

function fmtVNScore(val) {
  if (val === null || val === undefined || val === "") return "—";
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);
  return n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "").replace(".", ",");
}

// ==============================================================================
// 1. LỊCH SỬ LÀM BÀI & TRA CỨU ĐA TIÊU CHÍ
// ==============================================================================
export function renderHistorySearchView({
  exams,
  classes,
  historyFilters,
  historyData,
  historyLoading,
  pgStore,
}) {
  const items = historyData?.items || [];
  const page = pgStore.paginate("er_history_items", items, 12);

  return `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 class="card-title" style="margin:0 0 2px;">📜 Lịch sử làm bài &amp; Tra cứu chi tiết (${items.length})</h3>
            <p style="margin:0;font-size:0.8rem;color:var(--text-muted);">
              Tìm kiếm theo Họ tên, Số báo danh, Lớp, Phòng kiểm tra hoặc Khoảng ngày kiểm tra. Bấm <strong>Xem bài</strong> để xem đúng đề trộn, từng câu trả lời, lịch sử đổi đáp án &amp; vi phạm.
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-er-hist-search" ${historyLoading ? "disabled" : ""}>
            ${historyLoading ? "Đang tra cứu..." : "🔍 Tra cứu"}
          </button>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:8px;">
          <input type="text" class="form-control form-control-sm" id="er-h-q" placeholder="Họ tên, SBD, tên phòng, mã đề..." value="${escapeHtml(historyFilters.q || "")}" />
          <select class="form-control form-control-sm" id="er-h-exam">
            <option value="">Tất cả phòng kiểm tra</option>
            ${(exams || [])
              .map((ex) => `<option value="${ex.id}" ${String(historyFilters.exam_id || "") === String(ex.id) ? "selected" : ""}>[${escapeHtml(ex.exam_uid)}] ${escapeHtml(ex.title)}</option>`)
              .join("")}
          </select>
          <select class="form-control form-control-sm" id="er-h-class">
            <option value="">Tất cả lớp</option>
            ${(classes || []).map((c) => `<option value="${escapeHtml(c)}" ${historyFilters.class_name === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
          </select>
          <input type="date" class="form-control form-control-sm" id="er-h-from" value="${escapeHtml(historyFilters.date_from || "")}" title="Từ ngày" />
          <input type="date" class="form-control form-control-sm" id="er-h-to" value="${escapeHtml(historyFilters.date_to || "")}" title="Đến ngày" />
        </div>
      </div>

      <div class="card">
        <div class="rt-table-wrap">
          <table class="rt-table">
            <thead>
              <tr>
                <th>Học sinh</th>
                <th>Phòng &amp; Lượt</th>
                <th>Điểm &amp; Đúng/Sai/Trống</th>
                <th>Thời gian</th>
                <th>Vi phạm &amp; Trạng thái nộp</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              ${
                historyLoading && !historyData
                  ? `<tr><td colspan="6" style="text-align:center;padding:28px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tra cứu lịch sử làm bài...</td></tr>`
                  : page.items.length
                  ? page.items
                      .map((it) => {
                        const ist = it.integrity_status || "valid";
                        const cls = ist === "valid" ? "is-teal" : ist === "warning" || ist === "teacher_forced" ? "is-amber" : "is-red";
                        return `
                          <tr>
                            <td>
                              <div class="rt-stack">
                                <span class="rt-primary">${escapeHtml(it.full_name)}</span>
                                <span class="rt-sub">@${escapeHtml(it.username)} · Lớp ${escapeHtml(it.class_name || "—")}</span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-stack">
                                <span class="rt-truncate" style="max-width:220px;font-weight:600;" title="${escapeHtml(it.exam_title)}">${escapeHtml(it.exam_title)}</span>
                                <span class="rt-sub"><code>${escapeHtml(it.exam_uid)}</code> · Lượt <strong>${it.attempt_number}</strong> · Mã đề <strong>${escapeHtml(it.exam_code || "0000")}</strong></span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-primary">${it.status === "submitted" ? `${fmtVNScore(it.score)} / ${fmtVNScore(it.max_score)} đ${it.manual_score_override !== null && it.manual_score_override !== undefined ? ` <small style="color:#b45309;">(điều chỉnh)</small>` : ""}` : "Đang làm"}</span>
                                <span class="rt-sub">Đúng ${it.correct_count || 0} · Sai ${it.wrong_count || 0} · Trống ${it.unanswered_count || 0}</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div class="rt-stack">
                                <span class="rt-sub">BĐ: ${formatDateTimeVN(it.started_at)}</span>
                                <span class="rt-sub">Nộp: ${it.submitted_at ? formatDateTimeVN(it.submitted_at) : "—"}</span>
                                <span class="rt-sub">Làm bài: <strong>${it.duration_seconds ? formatDuration(it.duration_seconds) : "—"}</strong></span>
                              </div>
                            </td>
                            <td>
                              <div class="rt-stack">
                                <span class="rt-num-badge ${cls}" style="width:fit-content;">${escapeHtml(it.submit_type_label || it.status)}</span>
                                <span class="rt-sub">Vi phạm: <strong>${it.violation_count}</strong> · Rời trang: ${it.total_away_seconds}s</span>
                              </div>
                            </td>
                            <td class="rt-nowrap">
                              <div style="display:flex;gap:4px;">
                                <button type="button" class="btn btn-primary btn-sm" data-er-inspect-sess="${escapeHtml(it.session_uid)}">🔍 Xem bài</button>
                                <a class="btn btn-secondary btn-sm" href="${api.staffGradedExamExportExcelUrl(it.exam_id, { export_mode: "all_attempts", student_id: it.user_id })}" target="_blank" title="Xuất Excel học sinh này">📥</a>
                              </div>
                            </td>
                          </tr>
                        `;
                      })
                      .join("")
                  : `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted);">Không có dữ liệu lịch sử làm bài phù hợp bộ lọc.</td></tr>`
              }
            </tbody>
          </table>
        </div>
        ${renderAntdPagination(page, { unitLabel: "lượt làm bài", compact: true })}
      </div>
    </div>
  `;
}

// ==============================================================================
// 2. DASHBOARD KẾT QUẢ, BIỂU ĐỒ, THỐNG KÊ CÂU HỎI, MA TRẬN & XUẤT EXCEL
// ==============================================================================
function renderBarChartHtml(items, { valueKey, labelKey, subKey = "", maxVal = null, colorFn = null }) {
  if (!items || !items.length) {
    return `<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:0.82rem;">Chưa có dữ liệu biểu đồ.</div>`;
  }
  const peak = maxVal || Math.max(1, ...items.map((x) => Number(x[valueKey] || 0)));
  return `
    <div class="er-bar-chart">
      ${items
        .map((it) => {
          const val = Number(it[valueKey] || 0);
          const pct = Math.max(2, Math.min(100, Math.round((val * 100) / peak)));
          const color = colorFn ? colorFn(it) : "#0f766e";
          return `
            <div class="er-bar-col">
              <div class="er-bar-val">${fmtVNScore(val)}</div>
              <div class="er-bar-track">
                <div class="er-bar-fill" style="height:${pct}%;background:${color};"></div>
              </div>
              <div class="er-bar-lbl" title="${escapeHtml(String(it[labelKey]))}">${escapeHtml(String(it[labelKey]))}</div>
              ${subKey ? `<div class="er-bar-sub">${escapeHtml(String(it[subKey] || ""))}</div>` : ""}
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

export function renderAnalyticsDashboardView({
  exams,
  classes,
  selectedExamId,
  anaFilters,
  analyticsData,
  analyticsLoading,
  analyticsError = "",
  pgStore,
}) {
  const sm = analyticsData?.summary || {};
  const ab = analyticsData?.answer_breakdown || {};
  const dist = analyticsData?.score_distribution || [];
  const clsComp = analyticsData?.class_comparison || [];
  const attComp = analyticsData?.attempt_comparison || [];
  const qStats = analyticsData?.question_stats || [];
  const mStats = analyticsData?.matrix_stats || [];
  const weakContents = analyticsData?.weak_contents || [];
  const qPage = pgStore.paginate("er_ana_questions", qStats, 10);

  const partVi = { mcq: "Phần I (TN)", true_false: "Phần II (Đ/S)", short_answer: "Phần III (TLN)" };
  const passPct = Number(sm.pass_rate || 0);
  const failPct = Number(sm.fail_rate || 0);

  return `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <!-- BỘ LỌC & THANH XUẤT EXCEL 5 CHẾ ĐỘ -->
      <div class="card">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:12px;">
          <select class="form-control form-control-sm" id="er-ana-exam" style="font-weight:700;">
            <option value="">— Chọn phòng kiểm tra —</option>
            ${(exams || [])
              .map((ex) => {
                const subC = Number(ex.stats?.submitted || 0);
                return `<option value="${ex.id}" ${Number(selectedExamId) === Number(ex.id) ? "selected" : ""}>[${escapeHtml(ex.exam_uid)}] ${escapeHtml(ex.title)} (${subC} bài nộp)</option>`;
              })
              .join("")}
          </select>
          <select class="form-control form-control-sm" id="er-ana-class">
            <option value="">Tất cả lớp</option>
            ${(classes || []).map((c) => `<option value="${escapeHtml(c)}" ${anaFilters.class_name === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`).join("")}
          </select>
          <select class="form-control form-control-sm" id="er-ana-scope">
            <option value="official" ${anaFilters.attempt_scope === "official" ? "selected" : ""}>Kết quả chính thức</option>
            <option value="all" ${anaFilters.attempt_scope === "all" ? "selected" : ""}>Tất cả các lượt thi</option>
            <option value="1" ${anaFilters.attempt_scope === "1" ? "selected" : ""}>Chỉ Lượt 1</option>
            <option value="2" ${anaFilters.attempt_scope === "2" ? "selected" : ""}>Chỉ Lượt 2</option>
            <option value="3" ${anaFilters.attempt_scope === "3" ? "selected" : ""}>Chỉ Lượt 3</option>
          </select>
          <input type="date" class="form-control form-control-sm" id="er-ana-from" value="${escapeHtml(anaFilters.date_from || "")}" title="Từ ngày" />
          <input type="date" class="form-control form-control-sm" id="er-ana-to" value="${escapeHtml(anaFilters.date_to || "")}" title="Đến ngày" />
          <button type="button" class="btn btn-primary btn-sm" id="btn-er-ana-reload" ${analyticsLoading ? "disabled" : ""}>
            ${analyticsLoading ? "Đang phân tích..." : "↻ Lọc & Phân tích"}
          </button>
        </div>

        ${
          selectedExamId
            ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding-top:10px;border-top:1px solid var(--border);">
            <strong style="font-size:0.81rem;color:#0f4c46;">📥 Xuất báo cáo Excel (.xlsx — chuẩn 18 cột + 3 sheet thống kê):</strong>
            <a class="btn btn-primary btn-sm" href="${api.staffGradedExamExportExcelUrl(selectedExamId, { export_mode: "official" })}" target="_blank">Toàn phòng (Chính thức)</a>
            <a class="btn btn-secondary btn-sm" href="${api.staffGradedExamExportExcelUrl(selectedExamId, { export_mode: "all_attempts" })}" target="_blank">Lịch sử tất cả lượt thi</a>
            ${
              anaFilters.class_name
                ? `<a class="btn btn-secondary btn-sm" href="${api.staffGradedExamExportExcelUrl(selectedExamId, { export_mode: "official", class_name: anaFilters.class_name })}" target="_blank">Riêng lớp ${escapeHtml(anaFilters.class_name)} (Chính thức)</a>
                   <a class="btn btn-secondary btn-sm" href="${api.staffGradedExamExportExcelUrl(selectedExamId, { export_mode: "all_attempts", class_name: anaFilters.class_name })}" target="_blank">Riêng lớp ${escapeHtml(anaFilters.class_name)} (Các lượt)</a>`
                : `<span style="font-size:0.76rem;color:var(--text-muted);">(Chọn 1 lớp ở bộ lọc trên để xuất riêng theo lớp)</span>`
            }
          </div>
        `
            : ""
        }
      </div>

      ${
        !selectedExamId
          ? `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">
               ${(exams || []).length === 0
                 ? `Hiện chưa có phòng kiểm tra nào được tạo. Hãy sang thẻ <strong>📋 Quản lý Phòng thi</strong> để tạo phòng mới.`
                 : `Chọn một phòng kiểm tra ở ô trên để xem Dashboard biểu đồ, thống kê câu hỏi, phân tích ma trận 3 mức độ và xuất Excel.`}
             </div>`
          : analyticsError
          ? `<div class="card" style="border:1.5px solid #fca5a5;background:#fef2f2;color:#991b1b;padding:20px;">
               <strong>⚠️ Không thể tải dữ liệu thống kê:</strong> ${escapeHtml(analyticsError)}
             </div>`
          : !analyticsData
          ? analyticsLoading
            ? `<div class="card" style="text-align:center;padding:34px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tổng hợp thống kê &amp; biểu đồ...</div>`
            : `<div class="card" style="text-align:center;padding:34px;color:var(--text-muted);">Chưa tải được dữ liệu thống kê cho phòng kiểm tra này. Hãy bấm <strong>↻ Lọc &amp; Phân tích</strong> để thử lại.</div>`
          : `
        ${
          Number(sm.total_records || 0) === 0
            ? `<div class="card" style="border:1px solid #fde68a;background:#fffbeb;color:#92400e;font-size:0.84rem;">
                 ℹ️ Phòng kiểm tra <strong>${escapeHtml(analyticsData.exam_title || "")}</strong> hiện chưa có học sinh nào nộp bài phù hợp bộ lọc này${analyticsData.in_progress_count ? ` (đang có <strong>${analyticsData.in_progress_count}</strong> học sinh đang làm bài)` : ""}.
                 ${analyticsData.admin_test_count ? ` <em>(Có ${analyticsData.admin_test_count} lượt làm thử từ tài khoản Quản trị viên — không tính vào phổ điểm học sinh.)</em>` : ""}
                 Hãy chọn phòng khác có bài nộp ở danh sách trên hoặc chờ học sinh nộp bài để biểu đồ tự động cập nhật.
               </div>`
            : ""
        }
        <!-- KPI TỔNG QUAN -->
        <div class="er-kpi-grid-6">
          <div class="er-kpi-card"><span class="er-kpi-lbl">Bài phân tích</span><strong class="er-kpi-val">${sm.total_records || 0}</strong></div>
          <div class="er-kpi-card is-blue"><span class="er-kpi-lbl">Học sinh tham gia</span><strong class="er-kpi-val">${sm.unique_students || 0}</strong></div>
          <div class="er-kpi-card is-teal"><span class="er-kpi-lbl">Điểm trung bình</span><strong class="er-kpi-val">${fmtVNScore(sm.avg_score)}</strong></div>
          <div class="er-kpi-card is-green"><span class="er-kpi-lbl">Cao nhất / Thấp nhất</span><strong class="er-kpi-val" style="font-size:1rem;">${fmtVNScore(sm.max_score)} / ${fmtVNScore(sm.min_score)}</strong></div>
          <div class="er-kpi-card is-green"><span class="er-kpi-lbl">Tỷ lệ Đạt (≥${fmtVNScore(analyticsData?.pass_score ?? 5)}đ)</span><strong class="er-kpi-val">${passPct}%</strong></div>
          <div class="er-kpi-card is-red"><span class="er-kpi-lbl">Chưa đạt</span><strong class="er-kpi-val">${failPct}%</strong></div>
        </div>

        <!-- HÀNG BIỂU ĐỒ 1: PHÂN BỐ ĐIỂM + ĐẠT/CHƯA ĐẠT + ĐÚNG/SAI/BỎ TRỐNG -->
        <div class="er-charts-grid-2">
          <div class="card">
            <h3 class="card-title" style="margin:0 0 10px;">📊 Phân bố phổ điểm (10 khoảng)</h3>
            ${renderBarChartHtml(dist, {
              valueKey: "count",
              labelKey: "label",
              colorFn: (it) => (it.min >= 8 ? "#15803d" : it.min >= 5 ? "#0f766e" : "#dc2626"),
            })}
          </div>
          <div class="card">
            <h3 class="card-title" style="margin:0 0 10px;">🎯 Tỷ lệ Đạt / Chưa đạt &amp; Cơ cấu trả lời</h3>
            <div style="margin-bottom:14px;">
              <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:700;margin-bottom:4px;">
                <span style="color:#15803d;">Đạt: ${sm.passed_count || 0} (${passPct}%)</span>
                <span style="color:#dc2626;">Chưa đạt: ${sm.failed_count || 0} (${failPct}%)</span>
              </div>
              <div class="er-stacked-bar">
                <div style="width:${passPct}%;background:#16a34a;"></div>
                <div style="width:${failPct}%;background:#dc2626;"></div>
              </div>
            </div>
            <div>
              <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:700;margin-bottom:4px;flex-wrap:wrap;gap:6px;">
                <span style="color:#0f766e;">✓ Đúng: ${ab.correct || 0} (${ab.correct_rate || 0}%)</span>
                <span style="color:#dc2626;">✕ Sai: ${ab.wrong || 0} (${ab.wrong_rate || 0}%)</span>
                <span style="color:#64748b;">○ Bỏ trống: ${ab.unanswered || 0} (${ab.unanswered_rate || 0}%)</span>
              </div>
              <div class="er-stacked-bar">
                <div style="width:${ab.correct_rate || 0}%;background:#0f766e;"></div>
                <div style="width:${ab.wrong_rate || 0}%;background:#ef4444;"></div>
                <div style="width:${ab.unanswered_rate || 0}%;background:#94a3b8;"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- HÀNG BIỂU ĐỒ 2: SO SÁNH CÁC LỚP + SO SÁNH GIỮA CÁC LƯỢT THI -->
        <div class="er-charts-grid-2">
          <div class="card">
            <h3 class="card-title" style="margin:0 0 10px;">🏫 Điểm trung bình &amp; So sánh giữa các lớp</h3>
            ${renderBarChartHtml(
              clsComp.map((c) => ({ ...c, sub: `${c.count} HS · ${c.pass_rate}% đạt` })),
              { valueKey: "avg_score", labelKey: "class_name", subKey: "sub", maxVal: analyticsData?.max_possible_score || 10, colorFn: () => "#0369a1" }
            )}
          </div>
          <div class="card">
            <h3 class="card-title" style="margin:0 0 10px;">🔁 So sánh kết quả giữa các lượt thi</h3>
            ${renderBarChartHtml(
              attComp.map((a) => ({ ...a, sub: `${a.count} bài` })),
              { valueKey: "avg_score", labelKey: "label", subKey: "sub", maxVal: analyticsData?.max_possible_score || 10, colorFn: () => "#4f46e5" }
            )}
          </div>
        </div>

        <!-- PHÂN TÍCH THEO MA TRẬN 3 MỨC ĐỘ NHẬN THỨC & NỘI DUNG YẾU -->
        <div class="card">
          <h3 class="card-title" style="margin:0 0 10px;">📐 Phân tích kết quả theo Ma trận 3 mức độ nhận thức</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:14px;">
            ${mStats
              .map(
                (ms) => `
              <div style="padding:12px 14px;border-radius:10px;border:1px solid var(--border);background:#f8fafc;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <strong style="color:#0f4c46;">${escapeHtml(ms.label)}</strong>
                  <span class="rt-num-badge ${ms.correct_rate >= 70 ? "is-green" : ms.correct_rate >= 50 ? "is-amber" : "is-red"}">${ms.correct_rate}% đúng</span>
                </div>
                <div class="progress-bar-track" style="margin-bottom:6px;"><div class="progress-bar-fill" style="width:${ms.correct_rate}%;"></div></div>
                <div style="font-size:0.78rem;color:var(--text-secondary);">
                  Đúng: <strong>${ms.correct}</strong> · Sai: <strong>${ms.wrong}</strong> (${ms.wrong_rate}%) · Trống: <strong>${ms.unanswered}</strong>
                </div>
                <div style="font-size:0.78rem;color:#0f4c46;margin-top:3px;">
                  Điểm TB đạt: <strong>${fmtVNScore(ms.avg_score)}</strong> / ${fmtVNScore(ms.max_avg_score)} đ
                </div>
              </div>
            `
              )
              .join("")}
          </div>
          ${
            weakContents.length
              ? `
            <div style="font-size:0.82rem;font-weight:700;color:#b45309;margin-bottom:6px;">⚠️ Nội dung / Bài học học sinh còn hạn chế (tỷ lệ sai cao):</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${weakContents
                .slice(0, 6)
                .map(
                  (w) =>
                    `<span class="pill ${w.weak_rate >= 50 ? "pill-red" : "pill-amber"}">${escapeHtml(w.lesson)}: sai/trống ${w.weak_rate}% (${w.wrong + w.unanswered}/${w.total})</span>`
                )
                .join("")}
            </div>
          `
              : ""
          }
        </div>

        <!-- THỐNG KÊ TỪNG CÂU HỎI (XẾP THEO TỶ LỆ SAI CAO NHẤT) -->
        <div class="card">
          <div class="rt-card-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">🔎 Thống kê chi tiết từng câu hỏi (${qStats.length} câu — xếp câu sai cao nhất lên đầu)</h3>
              <p style="margin:0;font-size:0.79rem;color:var(--text-muted);">Giúp giáo viên xác định chính xác câu hỏi và kiến thức cần ôn tập bổ sung cho lớp.</p>
            </div>
          </div>
          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Phần &amp; Mức độ</th>
                  <th>Nội dung câu hỏi</th>
                  <th>Đúng</th>
                  <th>Sai</th>
                  <th>Bỏ trống</th>
                  <th>Tỷ lệ đúng</th>
                  <th>Tỷ lệ sai</th>
                </tr>
              </thead>
              <tbody>
                ${
                  qPage.items.length
                    ? qPage.items
                        .map(
                          (q) => `
                        <tr style="${q.wrong_rate >= 50 ? "background:#fef2f2;" : ""}">
                          <td class="rt-nowrap">
                            <div class="rt-stack">
                              <span class="rt-num-badge is-blue" style="width:fit-content;">${partVi[q.part] || q.part}</span>
                              <span class="rt-sub">${escapeHtml(q.cognitive_label)}${q.lesson ? ` · ${escapeHtml(q.lesson)}` : ""}</span>
                            </div>
                          </td>
                          <td style="font-size:0.81rem;max-width:340px;">${formatBioHtml(q.question_preview || "")}</td>
                          <td class="rt-nowrap"><strong style="color:#15803d;">${q.correct_count}</strong></td>
                          <td class="rt-nowrap"><strong style="color:#dc2626;">${q.wrong_count}</strong></td>
                          <td class="rt-nowrap">${q.unanswered_count}</td>
                          <td class="rt-nowrap"><span class="rt-num-badge is-teal">${q.correct_rate}%</span></td>
                          <td class="rt-nowrap"><span class="rt-num-badge ${q.wrong_rate >= 50 ? "is-red" : q.wrong_rate >= 30 ? "is-amber" : "is-slate"}">${q.wrong_rate}%</span></td>
                        </tr>
                      `
                        )
                        .join("")
                    : `<tr><td colspan="7" style="text-align:center;padding:22px;color:var(--text-muted);">Chưa có bài nộp nào để thống kê câu hỏi.</td></tr>`
                }
              </tbody>
            </table>
          </div>
          ${renderAntdPagination(qPage, { unitLabel: "câu hỏi", compact: true })}
        </div>
      `
      }
    </div>
  `;
}

// ==============================================================================
// 3. MODAL XEM CHI TIẾT BÀI LÀM, MÃ ĐỀ TRỘN, ĐỔI ĐÁP ÁN, VI PHẠM & ĐIỀU CHỈNH
// ==============================================================================
export function renderSessionInspectModal(modal) {
  if (!modal) return "";
  const d = modal.data;
  const sess = d?.session;
  const st = d?.student;
  const ex = d?.exam;
  const qs = sess?.questions || { mcq: [], true_false: [], short_answer: [] };
  const ans = sess?.answers || { mcq: {}, true_false: {}, short_answer: {} };
  const evs = d?.events || [];
  const hist = d?.answer_history || [];
  const audits = d?.audit_logs || [];
  const tab = modal.tab || "paper"; // 'paper' | 'changes' | 'events' | 'audit'

  return `
    <div class="analytics-modal-backdrop" id="er-inspect-backdrop">
      <div class="analytics-modal-box" style="max-width:960px;${modal.noAnim ? "animation:none;" : ""}" role="dialog" aria-modal="true">
        <div class="analytics-modal-head">
          <div>
            <h3 style="margin:0 0 3px;font-size:1.06rem;">🔍 Chi tiết bài làm${st ? ` — ${escapeHtml(st.full_name)} (@${escapeHtml(st.username)})` : ""}</h3>
            ${
              sess && ex
                ? `<div style="font-size:0.8rem;color:var(--text-muted);">
                     Phòng: <strong>${escapeHtml(ex.title)}</strong> (${escapeHtml(ex.exam_uid)}) · Lượt <strong>${sess.attempt_number}</strong> · Mã đề: <strong>${escapeHtml(sess.exam_code || "0000")}</strong> · Lớp ${escapeHtml(st?.class_name || "—")}
                   </div>`
                : ""
            }
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-er-close-inspect">✕ Đóng</button>
        </div>

        <div class="analytics-modal-body" style="max-height:76vh;overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;">
          ${
            modal.loading
              ? `<div style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div>Đang tải chi tiết bài làm &amp; đề trộn thực tế...</div>`
              : modal.error || !sess
              ? `<div class="card" style="border-color:#fecaca;color:var(--red);">${escapeHtml(modal.error || "Không có dữ liệu chi tiết phiên làm bài.")}</div>`
              : `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);margin-bottom:12px;">
                  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <span class="pill pill-primary">Điểm: ${sess.status === "submitted" ? `${fmtVNScore(sess.result?.score)} / ${fmtVNScore(sess.max_score)}` : "Đang làm"}</span>
                    <span class="pill pill-muted">Trạng thái nộp: ${escapeHtml(sess.submit_type || sess.status)}</span>
                    <span class="pill ${sess.violation_count > 0 ? "pill-red" : "pill-green"}">Vi phạm: ${sess.violation_count} (${sess.total_away_seconds}s)</span>
                    <span class="pill pill-muted">Bắt đầu: ${formatDateTimeVN(sess.started_at)}</span>
                    ${sess.submitted_at ? `<span class="pill pill-muted">Nộp: ${formatDateTimeVN(sess.submitted_at)}</span>` : ""}
                  </div>
                  ${
                    sess.status === "submitted"
                      ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-er-adjust-score" data-suid="${escapeHtml(sess.session_uid)}" data-max="${sess.max_score}">⚖️ Điều chỉnh điểm (có nhật ký)</button>`
                      : ""
                  }
                </div>

                <div class="segmented" style="margin-bottom:12px;flex-wrap:wrap;">
                  <button type="button" class="seg-btn ${tab === "paper" ? "active" : ""}" data-er-insp-tab="paper">📄 Đề đã giao &amp; Đáp án (${qs.mcq.length + qs.true_false.length + qs.short_answer.length})</button>
                  <button type="button" class="seg-btn ${tab === "changes" ? "active" : ""}" data-er-insp-tab="changes">✏️ Lịch sử đổi đáp án (${hist.length})</button>
                  <button type="button" class="seg-btn ${tab === "events" ? "active" : ""}" data-er-insp-tab="events">🛡 Sự kiện giám sát (${evs.length})</button>
                  <button type="button" class="seg-btn ${tab === "audit" ? "active" : ""}" data-er-insp-tab="audit">🧾 Nhật ký thao tác (${audits.length})</button>
                </div>

                ${
                  tab === "paper"
                    ? `
                      ${qs.mcq.length ? `<h4 style="margin:8px 0;color:#0f4c46;">PHẦN I. Trắc nghiệm 4 đáp án (${qs.mcq.length} câu — theo đúng thứ tự đề trộn)</h4>` : ""}
                      ${qs.mcq
                        .map((q, idx) => {
                          const picked = ans.mcq?.[q.id];
                          const ok = picked !== undefined && picked !== null && Number(picked) === Number(q.correct_index);
                          return `
                            <div style="padding:10px 12px;border-radius:8px;border:1px solid ${ok ? "#86efac" : "#fecaca"};background:${ok ? "#f0fdf4" : "#fff"};margin-bottom:8px;font-size:0.83rem;">
                              <div><strong>Câu ${idx + 1}:</strong> ${formatBioHtml(q.question || "")}</div>
                              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:6px;">
                                ${(q.options || [])
                                  .map((o, oi) => {
                                    const isC = oi === q.correct_index;
                                    const isP = picked !== undefined && picked !== null && Number(picked) === oi;
                                    return `<div style="padding:3px 6px;border-radius:6px;${isC ? "background:#dcfce7;color:#15803d;font-weight:700;" : isP ? "background:#fee2e2;color:#b91c1c;font-weight:700;" : ""}">${String.fromCharCode(65 + oi)}. ${formatBioHtml(o)} ${isP ? "← HS chọn" : ""}</div>`;
                                  })
                                  .join("")}
                              </div>
                            </div>
                          `;
                        })
                        .join("")}

                      ${qs.true_false.length ? `<h4 style="margin:12px 0 8px;color:#0f4c46;">PHẦN II. Trắc nghiệm Đúng / Sai (${qs.true_false.length} câu)</h4>` : ""}
                      ${qs.true_false
                        .map(
                          (q, idx) => `
                        <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border);margin-bottom:8px;font-size:0.83rem;">
                          <div><strong>Câu ${idx + 1}:</strong> ${formatBioHtml(q.stem || "")}</div>
                          ${(q.statements || [])
                            .map((s) => {
                              const uVal = ans.true_false?.[`${q.id}:${s.key}`];
                              const ok = uVal === s.answer;
                              return `<div style="margin-top:4px;padding:4px 8px;border-radius:6px;background:${ok ? "#f0fdf4" : "#fef2f2"};">
                                <strong>${escapeHtml(s.display_key || s.key)})</strong> ${formatBioHtml(s.text || "")}
                                — HS: <strong>${uVal === true ? "Đúng" : uVal === false ? "Sai" : "Bỏ trống"}</strong> · Chuẩn: <strong>${s.answer ? "Đúng" : "Sai"}</strong>
                              </div>`;
                            })
                            .join("")}
                        </div>
                      `
                        )
                        .join("")}

                      ${qs.short_answer.length ? `<h4 style="margin:12px 0 8px;color:#0f4c46;">PHẦN III. Trả lời ngắn (${qs.short_answer.length} câu)</h4>` : ""}
                      ${qs.short_answer
                        .map((q, idx) => {
                          const uVal = ans.short_answer?.[q.id] || "";
                          return `
                            <div style="padding:10px 12px;border-radius:8px;border:1px solid var(--border);margin-bottom:8px;font-size:0.83rem;">
                              <div><strong>Câu ${idx + 1}:</strong> ${formatBioHtml(q.question || "")}</div>
                              <div style="margin-top:4px;">HS trả lời: <strong>${escapeHtml(uVal || "Bỏ trống")}</strong> · Đáp án chuẩn: <strong style="color:#15803d;">${escapeHtml((q.accepted_answers || []).join(" | "))}</strong></div>
                            </div>
                          `;
                        })
                        .join("")}
                    `
                    : tab === "changes"
                    ? hist.length
                      ? `
                        <div class="rt-table-wrap">
                          <table class="rt-table">
                            <thead><tr><th>STT</th><th>Thời điểm</th><th>Phần</th><th>Mã câu</th><th>Từ giá trị</th><th>Đổi sang</th></tr></thead>
                            <tbody>
                              ${hist
                                .map(
                                  (h, i) => `
                                <tr>
                                  <td>${i + 1}</td>
                                  <td class="rt-nowrap">${formatDateTimeVN(h.t)}</td>
                                  <td>${escapeHtml(h.part)}</td>
                                  <td><code>${escapeHtml(h.key)}</code></td>
                                  <td>${escapeHtml(String(h.from ?? "Trống"))}</td>
                                  <td><strong>${escapeHtml(String(h.to ?? "Trống"))}</strong></td>
                                </tr>
                              `
                                )
                                .join("")}
                            </tbody>
                          </table>
                        </div>
                      `
                      : `<div style="padding:20px;text-align:center;color:var(--text-muted);">Chưa ghi nhận thay đổi đáp án nào.</div>`
                    : tab === "events"
                    ? evs.length
                      ? `
                        <div class="rt-table-wrap">
                          <table class="rt-table">
                            <thead><tr><th>STT</th><th>Thời điểm</th><th>Phân loại</th><th>Sự kiện</th><th>Rời trang</th><th>Chi tiết</th></tr></thead>
                            <tbody>
                              ${evs
                                .map(
                                  (ev, i) => `
                                <tr>
                                  <td>#${i + 1}</td>
                                  <td class="rt-nowrap">${formatDateTimeVN(ev.created_at)}</td>
                                  <td><span class="rt-num-badge ${ev.is_technical ? "is-blue" : "is-amber"}">${ev.is_technical ? "Kỹ thuật" : "Vi phạm"}</span></td>
                                  <td><strong>${escapeHtml(ev.event_label)}</strong></td>
                                  <td>${ev.away_seconds ? `${ev.away_seconds}s` : "—"}</td>
                                  <td style="font-size:0.8rem;">${escapeHtml(ev.detail || "")}</td>
                                </tr>
                              `
                                )
                                .join("")}
                            </tbody>
                          </table>
                        </div>
                      `
                      : `<div style="padding:20px;text-align:center;color:#15803d;background:#f0fdf4;border-radius:10px;">🟢 Không có sự kiện vi phạm nào trong lượt làm bài này.</div>`
                    : audits.length
                    ? `
                      <div class="rt-table-wrap">
                        <table class="rt-table">
                          <thead><tr><th>Thời điểm</th><th>Người thực hiện</th><th>Hành động</th><th>Chi tiết</th></tr></thead>
                          <tbody>
                            ${audits
                              .map(
                                (a) => `
                              <tr>
                                <td class="rt-nowrap">${formatDateTimeVN(a.created_at)}</td>
                                <td><strong>${escapeHtml(a.actor_name)}</strong> (${escapeHtml(a.actor_role)})</td>
                                <td><code>${escapeHtml(a.action)}</code></td>
                                <td style="font-size:0.78rem;">${escapeHtml(JSON.stringify(a.detail || {}))}</td>
                              </tr>
                            `
                              )
                              .join("")}
                          </tbody>
                        </table>
                      </div>
                    `
                    : `<div style="padding:20px;text-align:center;color:var(--text-muted);">Chưa có thao tác điều chỉnh đặc biệt nào trên bài thi này.</div>`
                }
              `
          }
        </div>
      </div>
    </div>
  `;
}

export function bindHistoryAndAnalyticsEvents(container, ctx) {
  const { historyFilters, anaFilters, showToast, onReloadHistory, onReloadAnalytics, onInspectSession, inspectModal } = ctx;

  // History filters
  container.querySelector("#er-h-q")?.addEventListener("input", (e) => (historyFilters.q = e.target.value));
  container.querySelector("#er-h-exam")?.addEventListener("change", (e) => {
    historyFilters.exam_id = e.target.value;
    onReloadHistory(true);
  });
  container.querySelector("#er-h-class")?.addEventListener("change", (e) => {
    historyFilters.class_name = e.target.value;
    onReloadHistory(true);
  });
  container.querySelector("#er-h-from")?.addEventListener("change", (e) => {
    historyFilters.date_from = e.target.value;
    onReloadHistory(true);
  });
  container.querySelector("#er-h-to")?.addEventListener("change", (e) => {
    historyFilters.date_to = e.target.value;
    onReloadHistory(true);
  });
  container.querySelector("#btn-er-hist-search")?.addEventListener("click", () => onReloadHistory(true));

  // Analytics filters
  container.querySelector("#er-ana-exam")?.addEventListener("change", (e) => {
    ctx.setSelectedExam(Number(e.target.value) || null, "analytics");
  });
  container.querySelector("#er-ana-class")?.addEventListener("change", (e) => {
    anaFilters.class_name = e.target.value;
    onReloadAnalytics(true);
  });
  container.querySelector("#er-ana-scope")?.addEventListener("change", (e) => {
    anaFilters.attempt_scope = e.target.value;
    onReloadAnalytics(true);
  });
  container.querySelector("#er-ana-from")?.addEventListener("change", (e) => {
    anaFilters.date_from = e.target.value;
    onReloadAnalytics(true);
  });
  container.querySelector("#er-ana-to")?.addEventListener("change", (e) => {
    anaFilters.date_to = e.target.value;
    onReloadAnalytics(true);
  });
  container.querySelector("#btn-er-ana-reload")?.addEventListener("click", () => onReloadAnalytics(true));

  // Open inspect modal (buttons inside main views)
  container.querySelectorAll("[data-er-inspect-sess]").forEach((btn) => {
    btn.addEventListener("click", () => onInspectSession(btn.dataset.erInspectSess));
  });
}

export function bindSessionInspectModalEvents(modalContainer, ctx) {
  const { showToast, onReloadHistory, onInspectSession, inspectModal } = ctx;
  if (!modalContainer) return;

  modalContainer.querySelector("#btn-er-close-inspect")?.addEventListener("click", () => ctx.closeInspectModal());
  modalContainer.querySelector("#er-inspect-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "er-inspect-backdrop") ctx.closeInspectModal();
  });
  modalContainer.querySelectorAll("[data-er-insp-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (inspectModal) {
        inspectModal.tab = btn.dataset.erInspTab;
        inspectModal.noAnim = true;
        ctx.renderInspectModal();
      }
    });
  });
  modalContainer.querySelector("#btn-er-adjust-score")?.addEventListener("click", async (e) => {
    const suid = e.currentTarget.dataset.suid;
    const maxSc = Number(e.currentTarget.dataset.max || 10);
    const valRaw = window.prompt(`Nhập điểm điều chỉnh mới (0 – ${maxSc}):`, "");
    if (valRaw === null) return;
    const newScore = parseFloat(String(valRaw).replace(",", "."));
    if (!Number.isFinite(newScore) || newScore < 0 || newScore > maxSc) {
      return showToast(`Điểm phải là số hợp lệ trong khoảng 0 đến ${maxSc}.`, "error");
    }
    const reason = window.prompt("Nhập lý do điều chỉnh kết quả đặc biệt (bắt buộc lưu nhật ký kiểm toán):", "");
    if (!reason || !reason.trim()) return showToast("Bắt buộc nhập lý do điều chỉnh.", "error");
    try {
      const res = await api.staffAdjustSessionScore(suid, { new_score: newScore, reason: reason.trim() });
      showToast(res.message || "Đã điều chỉnh điểm & ghi nhật ký!", "success");
      await onInspectSession(suid, { keepTab: true, noAnim: true });
      if (ctx.activeView === "live") await ctx.onReloadLive(true, true);
      if (ctx.activeView === "history") await onReloadHistory(true);
      if (ctx.activeView === "attempts") await ctx.onReloadAttempts(true);
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}
