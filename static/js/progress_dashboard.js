// Màn hình "TIẾN ĐỘ HỌC TẬP CỦA TÔI" — Tổng hợp 3 phân hệ:
// 1. Tiến độ Lý thuyết (đề mục, bài hoàn thành, danh sách bài chưa hoàn thành)
// 2. Tiến độ Hệ thống kiến thức (câu đã làm, đúng/sai, bài cần ôn tập lại < 70%)
// 3. Kết quả Hệ thống ôn tập (điểm TB/cao nhất thang 10, danh hiệu, tiến bộ, biểu đồ theo chủ đề)

import { api, formatDateTimeVN, formatDuration } from "./api.js";
import { getTopicVisualMeta, resolveTopicImageUrl } from "./brand.js?v=20261129-v24";
import { escapeHtml } from "./format.js";

function fmtNum(val, digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  return Number(val).toFixed(digits).replace(".", ",");
}

const QUIZ_TYPE_SHORT = {
  mcq: "TN 4 ĐA",
  true_false: "Đúng / Sai",
  short_answer: "Trả lời ngắn",
  combined: "Tổng hợp",
};

export function mountProgressDashboard(
  container,
  { currentUser, showToast, onJumpToLesson, onNavigateTab, onOpenHonorProfile } = {}
) {
  let loading = true;
  let errorMsg = "";
  let data = null;
  let showAllIncomplete = false;

  async function load() {
    loading = true;
    errorMsg = "";
    render();
    try {
      const res = await api.getMyProgressDashboard();
      data = res?.theory ? res : (res?.dashboard || null);
      if (!data) {
        errorMsg = "Không có dữ liệu tiến độ học tập.";
      }
    } catch (err) {
      errorMsg = err?.message || "Không tải được dữ liệu tiến độ học tập.";
    } finally {
      loading = false;
      render();
    }
  }

  function render() {
    if (loading) {
      container.innerHTML = `
        <div class="card" style="text-align:center;padding:42px 20px;">
          <div class="topic-loading-spinner" style="margin:0 auto 12px;"></div>
          <div style="color:var(--text-secondary);font-weight:600;">Đang tổng hợp tiến độ học tập 3 phân hệ của bạn...</div>
        </div>
      `;
      return;
    }

    if (errorMsg || !data) {
      container.innerHTML = `
        <div class="card" style="padding:24px;text-align:center;">
          <p style="color:var(--red);font-weight:600;margin:0 0 12px;">${escapeHtml(errorMsg || "Lỗi tải dữ liệu.")}</p>
          <button type="button" class="btn btn-primary btn-sm" id="pd-btn-retry">Thử tải lại</button>
        </div>
      `;
      container.querySelector("#pd-btn-retry")?.addEventListener("click", load);
      return;
    }

    const th = data.theory || {};
    const ks = data.knowledge || {};
    const rv = data.review || {};
    const incomplete = th.incomplete_lessons || [];
    const shownIncomplete = showAllIncomplete ? incomplete : incomplete.slice(0, 8);
    const needsReview = ks.needs_review || [];
    const topicChart = rv.topic_chart || [];
    const recentRounds = rv.recent_rounds || [];
    const delta = rv.improvement_delta;

    const deltaHtml =
      delta === null || delta === undefined
        ? `<span class="pill pill-muted">Cần ≥ 2 lượt để so sánh</span>`
        : delta > 0
        ? `<span class="pill pill-green">↗ Tiến bộ +${fmtNum(delta, 2)} đ</span>`
        : delta < 0
        ? `<span class="pill pill-amber">↘ Giảm ${fmtNum(Math.abs(delta), 2)} đ — Cần ôn thêm</span>`
        : `<span class="pill pill-primary">→ Ổn định (${fmtNum(delta, 2)} đ)</span>`;

    container.innerHTML = `
      <div class="pd-root">
        <div class="page-header bio-page-header">
          <div class="bio-page-header-main">
            <div class="bio-topic-kicker">
              <span class="bio-kicker-dot"></span>
              <span>HỒ SƠ KIỂM SOÁT HỌC TẬP CÁ NHÂN · SINH HỌC 12</span>
            </div>
            <h1>📊 Tiến độ học tập của tôi</h1>
            <div class="bio-header-meta">
              <span class="pill pill-primary">${escapeHtml(currentUser?.full_name || "")}</span>
              ${currentUser?.class_name ? `<span class="pill pill-muted">Lớp ${escapeHtml(currentUser.class_name)}</span>` : ""}
              <span class="pill pill-green">Đồng bộ 3 phân hệ &amp; Bảng Vinh Danh</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            ${currentUser?.role === "student"
        ? `<button type="button" class="btn btn-soft btn-sm" id="pd-open-honor-profile">🏅 Huy hiệu &amp; Điểm thưởng</button>`
        : ""
      }
            <button type="button" class="btn btn-primary btn-sm" id="pd-goto-honor-board">🏆 Bảng Vinh Danh</button>
            <button type="button" class="btn btn-secondary btn-sm" id="pd-btn-refresh">↻ Làm mới</button>
          </div>
        </div>

        <!-- 3 KHU VỰC TỔNG QUAN -->
        <div class="pd-summary-grid">
          <!-- 1. LÝ THUYẾT -->
          <div class="pd-kpi-card is-theory">
            <div class="pd-kpi-head">
              <span class="pd-kpi-badge">1. LÝ THUYẾT</span>
              <span class="pd-kpi-pct">${fmtNum(th.completion_pct || 0, 1)}%</span>
            </div>
            <div class="progress-bar-track" style="margin:8px 0 10px;">
              <div class="progress-bar-fill" style="width:${Math.min(100, th.completion_pct || 0)}%;"></div>
            </div>
            <div class="pd-kpi-lines">
              <div><span>Bài đã hoàn thành 100%:</span><strong>${th.completed_lessons || 0} / ${th.total_lessons || 0} bài</strong></div>
              <div><span>Đề mục đã tích hoàn thành:</span><strong>${th.studied_sections || 0} / ${th.total_sections || 0} mục</strong></div>
              <div><span>Bài chưa hoàn thành:</span><strong style="color:${incomplete.length ? "var(--amber)" : "var(--green)"};">${incomplete.length} bài</strong></div>
            </div>
          </div>

          <!-- 2. HỆ THỐNG KIẾN THỨC -->
          <div class="pd-kpi-card is-knowledge">
            <div class="pd-kpi-head">
              <span class="pd-kpi-badge">2. HỆ THỐNG KIẾN THỨC</span>
              <span class="pd-kpi-pct">${ks.accuracy_pct !== null && ks.accuracy_pct !== undefined ? `${fmtNum(ks.accuracy_pct, 1)}% đúng` : "Chưa chấm"}</span>
            </div>
            <div class="progress-bar-track" style="margin:8px 0 10px;">
              <div class="progress-bar-fill fill-blue" style="width:${Math.min(100, ks.accuracy_pct || 0)}%;"></div>
            </div>
            <div class="pd-kpi-lines">
              <div><span>Tổng câu đã hoàn thành:</span><strong>${ks.answered_questions || 0} / ${ks.total_questions || 0} câu</strong></div>
              <div><span>Đúng / Sai:</span><strong><span style="color:var(--green);">${ks.correct_questions || 0} đúng</span> · <span style="color:var(--red);">${ks.wrong_questions || 0} sai</span></strong></div>
              <div><span>Phiếu cần ôn lại (&lt;70%):</span><strong style="color:${needsReview.length ? "var(--red)" : "var(--green)"};">${needsReview.length} phiếu</strong></div>
            </div>
          </div>

          <!-- 3. HỆ THỐNG ÔN TẬP -->
          <div class="pd-kpi-card is-review">
            <div class="pd-kpi-head">
              <span class="pd-kpi-badge">3. HỆ THỐNG ÔN TẬP</span>
              <span class="pd-kpi-pct">${rv.avg_score_10 !== null && rv.avg_score_10 !== undefined ? `${fmtNum(rv.avg_score_10, 2)}/10` : "Chưa nộp"}</span>
            </div>
            <div class="progress-bar-track" style="margin:8px 0 10px;">
              <div class="progress-bar-fill fill-green" style="width:${Math.min(100, (Number(rv.avg_score_10 || 0) / 10) * 100)}%;"></div>
            </div>
            <div class="pd-kpi-lines">
              <div><span>Số đề đã nộp:</span><strong>${rv.total_submitted || 0} đề · ${rv.total_badges || 0} danh hiệu 🏅</strong></div>
              <div><span>Điểm cao nhất / Tỉ lệ đúng TB:</span><strong>${rv.best_score_10 !== null && rv.best_score_10 !== undefined ? `${fmtNum(rv.best_score_10, 2)}/10` : "—"} · ${rv.avg_accuracy_pct !== null && rv.avg_accuracy_pct !== undefined ? `${fmtNum(rv.avg_accuracy_pct, 1)}%` : "—"}</strong></div>
              <div style="margin-top:4px;">${deltaHtml}</div>
            </div>
          </div>
        </div>

        <!-- THƯ VIỆN 7 CHỦ ĐỀ SINH HỌC 12 (HÌNH ẢNH KHOA HỌC TRỰC QUAN) -->
        ${topicChart.length
        ? `
          <div class="card pd-section-card">
            <div class="pd-sec-head">
              <div>
                <h3 class="card-title" style="margin:0 0 2px;">🧬 Thư viện Chủ đề Sinh học 12</h3>
                <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                  Chọn nhanh từng chủ đề để tiếp tục học Lý thuyết hoặc luyện đề Ôn tập 5:3:2.
                </p>
              </div>
            </div>
            <div class="topic-library-grid">
              ${topicChart
                .map((tc, idx) => {
                  const vis = getTopicVisualMeta({ id: tc.topic_id, title: tc.title, order_index: idx + 1 }, idx);
                  const imgUrl = resolveTopicImageUrl({ id: tc.topic_id, title: tc.title, order_index: idx + 1 }, idx);
                  const thPct = Math.min(100, Math.max(0, Number(tc.theory_pct || 0)));
                  return `
                    <article class="topic-lib-card">
                      <div class="topic-lib-media">
                        <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(tc.title)}" loading="lazy" />
                        <span class="topic-lib-badge">Chủ đề ${idx + 1}</span>
                        <span class="topic-lib-tag">${escapeHtml(vis.tag)}</span>
                      </div>
                      <div class="topic-lib-body">
                        <h4 class="topic-lib-title" title="${escapeHtml(tc.title)}">${escapeHtml((tc.title || "").replace(/^Chủ đề\s*\d+[\.\:]?\s*/i, "") || tc.title)}</h4>
                        <div class="topic-lib-metrics">
                          <span>Lý thuyết: <strong>${Math.round(thPct)}%</strong></span>
                          <span>Ôn tập: <strong>${tc.attempts ? `${fmtNum(tc.avg_score_10, 1)}/10` : "Chưa làm"}</strong></span>
                        </div>
                        <div class="progress-bar-track" style="height:5px;margin:6px 0 10px;">
                          <div class="progress-bar-fill" style="width:${thPct}%;"></div>
                        </div>
                        <div class="topic-lib-actions">
                          <button type="button" class="btn btn-soft btn-sm" data-jump-theory-topic="${escapeHtml(tc.topic_id)}">Học lý thuyết</button>
                          <button type="button" class="btn btn-primary btn-sm" data-pd-topic="${escapeHtml(tc.topic_id)}">Ôn tập →</button>
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
        : ""
      }

        <!-- BIỂU ĐỒ KẾT QUẢ ÔN TẬP & TIẾN ĐỘ LÝ THUYẾT THEO TỪNG CHỦ ĐỀ -->
        <div class="card pd-section-card">
          <div class="pd-sec-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">📈 Biểu đồ kết quả theo từng Chủ đề</h3>
              <p style="margin:0;font-size:0.82rem;color:var(--text-muted);">
                So sánh điểm trung bình Hệ thống ôn tập (thang 10) và tỷ lệ hoàn thành Lý thuyết qua từng chủ đề.
              </p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="pd-goto-review">Vào Hệ thống ôn tập →</button>
          </div>

          ${topicChart.length
        ? `
              <div class="pd-chart-grid">
                ${topicChart
            .map((tc) => {
              const scorePct = Math.min(100, Math.max(0, (Number(tc.avg_score_10 || 0) / 10) * 100));
              const thPct = Math.min(100, Math.max(0, Number(tc.theory_pct || 0)));
              return `
                      <div class="pd-chart-col" data-pd-topic="${escapeHtml(tc.topic_id)}" title="${escapeHtml(tc.title)}">
                        <div class="pd-chart-bars">
                          <div class="pd-bar-wrap">
                            <span class="pd-bar-val">${tc.attempts ? fmtNum(tc.avg_score_10, 1) : "—"}</span>
                            <div class="pd-bar-track">
                              <div class="pd-bar-fill is-score" style="height:${tc.attempts ? Math.max(6, scorePct) : 0}%;"></div>
                            </div>
                          </div>
                          <div class="pd-bar-wrap">
                            <span class="pd-bar-val">${Math.round(thPct)}%</span>
                            <div class="pd-bar-track">
                              <div class="pd-bar-fill is-theory" style="height:${thPct > 0 ? Math.max(6, thPct) : 0}%;"></div>
                            </div>
                          </div>
                        </div>
                        <div class="pd-chart-lbl">${escapeHtml(tc.short_label)}</div>
                        <div class="pd-chart-sub">${tc.attempts} đề</div>
                      </div>
                    `;
            })
            .join("")}
              </div>
              <div class="pd-chart-legend">
                <span><i class="pd-leg-dot is-score"></i> Điểm TB ôn tập (thang 10)</span>
                <span><i class="pd-leg-dot is-theory"></i> % Đề mục Lý thuyết đã hoàn thành</span>
              </div>
            `
        : `<div class="empty-state" style="padding:20px;">Chưa có dữ liệu chủ đề.</div>`
      }
        </div>

        <!-- 2 CỘT CHI TIẾT: BÀI LÝ THUYẾT CHƯA HOÀN THÀNH + BÀI HTKT CẦN ÔN LẠI -->
        <div class="pd-two-col">
          <!-- Danh sách bài Lý thuyết chưa hoàn thành -->
          <div class="card pd-section-card">
            <div class="pd-sec-head">
              <div>
                <h3 class="card-title" style="margin:0 0 2px;">📘 Bài Lý thuyết chưa hoàn thành (${incomplete.length})</h3>
                <p style="margin:0;font-size:0.81rem;color:var(--text-muted);">
                  Bấm <strong>Học ngay</strong> để mở đúng bài và đánh dấu các đề mục còn thiếu.
                </p>
              </div>
            </div>

            ${incomplete.length
        ? `
                <div class="pd-list">
                  ${shownIncomplete
            .map(
              (ls) => `
                        <div class="pd-list-item">
                          <div style="min-width:0;flex:1;">
                            <div class="pd-item-title">${escapeHtml(ls.lesson_number)}: ${escapeHtml(ls.lesson_title)}</div>
                            <div class="pd-item-sub">
                              ${escapeHtml(ls.topic_title)} · Đã học <strong>${ls.studied_sections}/${ls.total_sections}</strong> mục (${ls.progress_pct}%)
                            </div>
                            <div class="progress-bar-track" style="margin-top:5px;height:5px;">
                              <div class="progress-bar-fill" style="width:${Math.min(100, ls.progress_pct || 0)}%;"></div>
                            </div>
                          </div>
                          <button type="button" class="btn btn-soft btn-sm" data-jump-theory-topic="${escapeHtml(ls.topic_id)}" data-jump-theory-lesson="${escapeHtml(ls.lesson_id)}">
                            Học ngay →
                          </button>
                        </div>
                      `
            )
            .join("")}
                </div>
                ${incomplete.length > 8
            ? `<div style="margin-top:10px;text-align:center;">
                       <button type="button" class="btn btn-ghost btn-sm" id="pd-toggle-incomplete">
                         ${showAllIncomplete ? "Thu gọn danh sách" : `Xem tất cả ${incomplete.length} bài chưa hoàn thành`}
                       </button>
                     </div>`
            : ""
          }
              `
        : `<div class="pd-done-banner">🎉 Xuất sắc! Bạn đã hoàn thành 100% tất cả bài học Lý thuyết.</div>`
      }
          </div>

          <!-- Danh sách phiếu Hệ thống kiến thức cần ôn tập lại -->
          <div class="card pd-section-card">
            <div class="pd-sec-head">
              <div>
                <h3 class="card-title" style="margin:0 0 2px;">🧩 Phiếu Hệ thống kiến thức cần ôn lại (${needsReview.length})</h3>
                <p style="margin:0;font-size:0.81rem;color:var(--text-muted);">
                  Tự động gợi ý các phiếu bài tập có tỷ lệ trả lời đúng dưới 70% để củng cố kiến thức.
                </p>
              </div>
            </div>

            ${needsReview.length
        ? `
                <div class="pd-list">
                  ${needsReview
            .map(
              (item) => `
                        <div class="pd-list-item">
                          <div style="min-width:0;flex:1;">
                            <div class="pd-item-title">${escapeHtml(item.lesson_label)}</div>
                            <div class="pd-item-sub">
                              ${escapeHtml(item.topic_title)} · Đúng <strong>${item.correct}/${item.total}</strong> câu
                              (<span style="color:var(--red);font-weight:700;">${fmtNum(item.accuracy_pct, 1)}%</span>)
                            </div>
                          </div>
                          <button type="button" class="btn btn-secondary btn-sm" data-jump-ks-topic="${escapeHtml(item.topic_id)}">
                            Luyện lại →
                          </button>
                        </div>
                      `
            )
            .join("")}
                </div>
              `
        : ks.units_completed > 0
        ? `<div class="pd-done-banner">✨ Tuyệt vời! Tất cả phiếu Hệ thống kiến thức bạn đã làm đều đạt từ 70% trở lên.</div>`
        : `<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:0.86rem;">
             Bạn chưa chấm phiếu Hệ thống kiến thức nào.
             <div style="margin-top:10px;">
               <button type="button" class="btn btn-soft btn-sm" id="pd-goto-knowledge">Mở Hệ thống kiến thức →</button>
             </div>
           </div>`
      }
          </div>
        </div>

        <!-- LỊCH SỬ CÁC ĐỀ ÔN TẬP GẦN NHẤT -->
        <div class="card pd-section-card">
          <div class="pd-sec-head">
            <div>
              <h3 class="card-title" style="margin:0 0 2px;">📝 Lịch sử các bài Hệ thống ôn tập gần nhất (${recentRounds.length})</h3>
              <p style="margin:0;font-size:0.81rem;color:var(--text-muted);">
                Mọi bài đã nộp đều được chấm thang 10 và xét danh hiệu Bảng Vinh Danh tự động.
              </p>
            </div>
          </div>

          <div class="rt-table-wrap">
            <table class="rt-table">
              <thead>
                <tr>
                  <th>Chủ đề / Phạm vi</th>
                  <th>Dạng đề</th>
                  <th>Điểm (thang 10)</th>
                  <th>Tỷ lệ đúng</th>
                  <th>Thời gian làm</th>
                  <th>Nộp lúc</th>
                </tr>
              </thead>
              <tbody>
                ${recentRounds.length
        ? recentRounds
            .map((r) => {
              const s10 = r.max_score > 0 ? Math.round(((r.score * 10) / r.max_score) * 100) / 100 : 0;
              const acc = r.accuracy_pct ?? 0;
              const pillCls = acc >= 80 ? "pill-green" : acc >= 50 ? "pill-amber" : "pill-red";
              return `
                        <tr>
                          <td>
                            <div class="rt-stack">
                              <span class="rt-primary">${escapeHtml(r.topic_title || r.topic_id)}</span>
                              <span class="rt-sub">${escapeHtml(r.lesson_filter_label || "Toàn chủ đề")}</span>
                            </div>
                          </td>
                          <td class="rt-nowrap"><span class="pill pill-muted">${escapeHtml(QUIZ_TYPE_SHORT[r.quiz_type] || r.quiz_type)}</span></td>
                          <td class="rt-nowrap"><strong>${fmtNum(s10, 2)} / 10</strong></td>
                          <td class="rt-nowrap"><span class="pill ${pillCls}">${fmtNum(acc, 1)}% (${r.correct_count}/${r.total_questions})</span></td>
                          <td class="rt-nowrap">${formatDuration(r.duration_seconds || 0)}</td>
                          <td class="rt-nowrap">${formatDateTimeVN(r.submitted_at)}</td>
                        </tr>
                      `;
            })
            .join("")
        : `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">Bạn chưa nộp đề ôn tập nào. Hãy vào mục <strong>3. Hệ thống ôn tập</strong> để bắt đầu!</td></tr>`
      }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    container.querySelector("#pd-btn-refresh")?.addEventListener("click", load);
    container.querySelector("#pd-goto-honor-board")?.addEventListener("click", () => {
      onNavigateTab?.("honor_board");
    });
    container.querySelector("#pd-open-honor-profile")?.addEventListener("click", () => {
      onOpenHonorProfile?.();
    });
    container.querySelector("#pd-goto-review")?.addEventListener("click", () => {
      onNavigateTab?.("review");
    });
    container.querySelector("#pd-goto-knowledge")?.addEventListener("click", () => {
      onNavigateTab?.("knowledge");
    });
    container.querySelector("#pd-toggle-incomplete")?.addEventListener("click", () => {
      showAllIncomplete = !showAllIncomplete;
      render();
    });
    container.querySelectorAll("[data-jump-theory-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        onJumpToLesson?.(btn.dataset.jumpTheoryTopic, btn.dataset.jumpTheoryLesson || "", "theory");
      });
    });
    container.querySelectorAll("[data-jump-ks-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        onJumpToLesson?.(btn.dataset.jumpKsTopic, "", "knowledge");
      });
    });
    container.querySelectorAll("[data-pd-topic]").forEach((col) => {
      col.addEventListener("click", () => {
        onJumpToLesson?.(col.dataset.pdTopic, "", "review");
      });
    });
  }

  load();
}
