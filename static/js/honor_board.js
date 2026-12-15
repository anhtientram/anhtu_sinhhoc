// 🏆 BẢNG VINH DANH HỌC SINH — Sinh học 12 (Gamification)
// 4 khu vực chính:
// 1. Thành tích cá nhân (nhấn tên/avatar mở Trang thành tích cá nhân chi tiết)
// 2. Chuỗi ngày học tập liên tục (múi giờ Việt Nam GMT+7, +0,1 điểm/ngày)
// 3. Hệ thống 5 cấp bậc danh hiệu & Bộ sưu tập huy hiệu (Hệ thống ôn tập)
// 4. Bảng xếp hạng học sinh (3 bảng: Tổng điểm / Chuỗi học tập / Thành tích + Top 3 Vàng-Bạc-Đồng + lọc Lớp & Thời gian)

import { api, clientCache, formatDateTimeVN, formatDuration } from "./api.js";
import { escapeHtml } from "./format.js";
import { bindAntdPaginationEvents, createPaginationStore, renderAntdPagination } from "./table_pagination.js?v=20261129-v24";

export const BADGE_META_MAP = {
  thach_dau: { code: "thach_dau", name: "Thách đấu", icon: "🏆", cls: "tier-thach-dau" },
  cao_thu: { code: "cao_thu", name: "Cao thủ", icon: "🥇", cls: "tier-cao-thu" },
  tinh_anh: { code: "tinh_anh", name: "Tinh anh", icon: "💎", cls: "tier-tinh-anh" },
  kim_cuong: { code: "kim_cuong", name: "Kim cương", icon: "🔷", cls: "tier-kim-cuong" },
  bach_kim: { code: "bach_kim", name: "Bạch kim", icon: "🛡️", cls: "tier-bach-kim" },
};

const QUIZ_TYPE_LABELS = {
  mcq: "3.1 TN 4 đáp án",
  true_false: "3.2 Đúng / Sai",
  short_answer: "3.3 Trả lời ngắn",
  combined: "Đề tổng hợp 3 phần",
};

function fmtVNNum(val, decimals = 1) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(decimals).replace(".", ",");
}

function fmtVNScore(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n)) return "0";
  const s = n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return s.replace(".", ",");
}

function initialsOf(name = "") {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "HS";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function normalizeSearchText(str = "") {
  return String(str || "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function badgeTupleOf(counts = {}) {
  const td = Number(counts?.thach_dau || 0);
  const ct = Number(counts?.cao_thu || 0);
  const ta = Number(counts?.tinh_anh || 0);
  const kc = Number(counts?.kim_cuong || 0);
  const bk = Number(counts?.bach_kim || 0);
  return [td, ct, ta, kc, bk, td + ct + ta + kc + bk];
}

function compareTuplesDesc(ta, tb) {
  for (let i = 0; i < ta.length; i += 1) {
    if (tb[i] !== ta[i]) return tb[i] - ta[i];
  }
  return 0;
}

function compareHonorRows(a, b, sortBy = "points") {
  const bCmp = () => compareTuplesDesc(badgeTupleOf(a.badge_counts), badgeTupleOf(b.badge_counts));
  if (sortBy === "streak") {
    if (b.current_streak !== a.current_streak) return b.current_streak - a.current_streak;
    if (b.longest_streak !== a.longest_streak) return b.longest_streak - a.longest_streak;
    if (b.total_reward_points !== a.total_reward_points) return b.total_reward_points - a.total_reward_points;
    const bc = bCmp();
    if (bc !== 0) return bc;
    if (b.total_attempts !== a.total_attempts) return b.total_attempts - a.total_attempts;
    return String(a.full_name || "").localeCompare(String(b.full_name || ""), "vi");
  }
  if (sortBy === "badges") {
    const bc = bCmp();
    if (bc !== 0) return bc;
    if (b.total_reward_points !== a.total_reward_points) return b.total_reward_points - a.total_reward_points;
    if (b.current_streak !== a.current_streak) return b.current_streak - a.current_streak;
    if (b.total_attempts !== a.total_attempts) return b.total_attempts - a.total_attempts;
    return String(a.full_name || "").localeCompare(String(b.full_name || ""), "vi");
  }
  if (b.total_reward_points !== a.total_reward_points) return b.total_reward_points - a.total_reward_points;
  if (b.current_streak !== a.current_streak) return b.current_streak - a.current_streak;
  const bc = bCmp();
  if (bc !== 0) return bc;
  if (b.longest_streak !== a.longest_streak) return b.longest_streak - a.longest_streak;
  if (b.total_attempts !== a.total_attempts) return b.total_attempts - a.total_attempts;
  return String(a.full_name || "").localeCompare(String(b.full_name || ""), "vi");
}

function computeBoardView(rawData, { sortBy = "points", classFilter = "", searchQuery = "" } = {}) {
  const baseRows = Array.isArray(rawData?.leaderboard) ? rawData.leaderboard : [];
  const cls = String(classFilter || "").trim();
  const scoped = cls ? baseRows.filter((r) => String(r.class_name || "").trim() === cls) : baseRows.slice();
  scoped.sort((a, b) => compareHonorRows(a, b, sortBy));

  let studiedToday = 0;
  let totalBadges = 0;
  let topStreak = 0;
  let myRow = null;

  const ranked = scoped.map((r, idx) => {
    const item = { ...r, rank: idx + 1 };
    if (item.studied_today) studiedToday += 1;
    totalBadges += Number(item.total_badges || 0);
    if (Number(item.current_streak || 0) > topStreak) topStreak = Number(item.current_streak || 0);
    if (item.is_me) myRow = item;
    return item;
  });

  const qNorm = normalizeSearchText(searchQuery);
  const tableRows = qNorm
    ? ranked.filter((r) => {
      const hay = normalizeSearchText(`${r.full_name || ""} ${r.username || ""} ${r.class_name || ""}`);
      return hay.includes(qNorm);
    })
    : ranked;

  const serverTotal = !cls && rawData?.leaderboard_total ? Number(rawData.leaderboard_total) : ranked.length;

  return {
    ranked,
    tableRows,
    top3: ranked.slice(0, 3),
    myRow,
    myRank: myRow ? myRow.rank : null,
    summary: {
      total_students: Math.max(ranked.length, serverTotal),
      studied_today_count: studiedToday,
      total_badges_earned: totalBadges,
      top_current_streak: topStreak,
    },
  };
}

export function renderBadgePillHtml(badgeCode, customText = "") {
  const meta = BADGE_META_MAP[badgeCode];
  if (!meta) return `<span class="hb-badge-pill tier-none">Chưa có danh hiệu</span>`;
  return `
    <span class="hb-badge-pill ${meta.cls}">
      <span class="hb-badge-ic">${meta.icon}</span>
      <span>${escapeHtml(customText || meta.name)}</span>
    </span>
  `;
}

// ================== POPUP CHÚC MỪNG KHI ĐẠT DANH HIỆU MỚI ==================
export function showBadgeCelebrationPopup(badge, { onOpenHonorBoard } = {}) {
  if (!badge || !badge.code) return;
  const attKey = badge.attempt_id ? `sh12_celebrated_att_${badge.attempt_id}` : "";
  if (attKey) {
    try {
      if (sessionStorage.getItem(attKey)) return;
      sessionStorage.setItem(attKey, "1");
    } catch { }
  }

  const modalRoot = document.getElementById("modal-root");
  if (!modalRoot) return;
  const meta = BADGE_META_MAP[badge.code] || {
    code: badge.code,
    name: badge.name || "Danh hiệu",
    icon: badge.icon || "🏆",
    cls: "tier-thach-dau",
  };
  const s10 = fmtVNNum(badge.score_scale10 ?? badge.score ?? 0, 1);
  const acc = fmtVNScore(badge.accuracy_pct ?? badge.effective_pct ?? 0);
  const msg =
    badge.celebration_message ||
    `Bạn đã đạt danh hiệu ${String(meta.name).toUpperCase()} với kết quả ${s10}/10 điểm. Hãy tiếp tục chinh phục những thử thách Sinh học tiếp theo!`;

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  const close = () => {
    document.removeEventListener("keydown", onEsc);
    document.body.style.overflow = prevOverflow;
    modalRoot.innerHTML = "";
  };
  const onEsc = (e) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onEsc);

  modalRoot.innerHTML = `
    <div class="modal-backdrop open hb-celeb-backdrop" id="hb-celeb-backdrop" style="z-index:2300;">
      <div class="modal-dialog hb-celeb-modal ${meta.cls}" role="dialog" aria-modal="true" aria-labelledby="hb-celeb-title">
        <div class="hb-celeb-confetti" aria-hidden="true">
          <span></span><span></span><span></span><span></span><span></span><span></span>
          <span></span><span></span><span></span><span></span><span></span><span></span>
        </div>
        <div class="hb-celeb-body">
          <div class="hb-celeb-kicker">✨ VINH DANH THÀNH TÍCH MỚI ✨</div>
          <div class="hb-celeb-emblem ${meta.cls}">
            <span class="hb-celeb-icon">${meta.icon}</span>
          </div>
          <h2 id="hb-celeb-title" class="hb-celeb-heading">CHÚC MỪNG BẠN!</h2>
          <div class="hb-celeb-tier-tag ${meta.cls}">
            DANH HIỆU ${escapeHtml(String(meta.name).toUpperCase())}
          </div>
          <div class="hb-celeb-metrics">
            <div class="hb-celeb-metric">
              <span>Điểm quy đổi</span>
              <strong>${s10} / 10</strong>
            </div>
            <div class="hb-celeb-metric">
              <span>Tỷ lệ chính xác</span>
              <strong>${acc}%</strong>
            </div>
          </div>
          <p class="hb-celeb-msg">${escapeHtml(msg)}</p>
          <div class="hb-celeb-actions">
            ${typeof onOpenHonorBoard === "function"
      ? `<button type="button" class="btn btn-primary" id="hb-celeb-go-board">🏆 Xem Bảng Vinh Danh</button>`
      : ""
    }
            <button type="button" class="btn btn-secondary" id="hb-celeb-close">Tiếp tục ôn tập</button>
          </div>
        </div>
      </div>
    </div>
  `;

  modalRoot.querySelector("#hb-celeb-close")?.addEventListener("click", close);
  modalRoot.querySelector("#hb-celeb-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "hb-celeb-backdrop") close();
  });
  modalRoot.querySelector("#hb-celeb-go-board")?.addEventListener("click", () => {
    close();
    onOpenHonorBoard?.();
  });
}

// ================== TRANG THÀNH TÍCH CÁ NHÂN (MODAL CHI TIẾT) ==================
export async function openStudentAchievementModal(userId, { currentUser, showToast } = {}) {
  const modalRoot = document.getElementById("modal-root");
  if (!modalRoot) return;

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  const close = () => {
    document.removeEventListener("keydown", onEsc);
    document.body.style.overflow = prevOverflow;
    modalRoot.innerHTML = "";
  };
  const onEsc = (e) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onEsc);

  const drawLoading = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop open" id="hb-profile-backdrop" style="z-index:2200;">
        <div class="modal-dialog hb-profile-modal" role="dialog" aria-modal="true">
          <div class="modal-header">
            <div>
              <h3 style="margin:0;font-size:1.08rem;">🏅 Thành tích cá nhân học sinh</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="hb-prof-close">Đóng ✕</button>
          </div>
          <div class="modal-body" style="text-align:center;padding:42px 20px;">
            <div class="spinner" style="margin:0 auto 12px;"></div>
            <div style="color:var(--text-muted);font-size:0.88rem;">Đang tải hồ sơ thành tích...</div>
          </div>
        </div>
      </div>
    `;
    modalRoot.querySelector("#hb-prof-close")?.addEventListener("click", close);
    modalRoot.querySelector("#hb-profile-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "hb-profile-backdrop") close();
    });
  };

  const isSelf = currentUser && Number(currentUser.id) === Number(userId);
  if (currentUser?.role === "student" && !isSelf) {
    showToast?.("Học sinh chỉ có thể xem hồ sơ thành tích chi tiết của chính mình.", "info");
    return;
  }

  const cachedDetail = clientCache.getHonorStudent(userId);
  if (!cachedDetail) {
    drawLoading();
  }

  try {
    const data = cachedDetail || (isSelf ? await api.getHonorMe() : await api.getHonorStudent(userId));
    if (!cachedDetail && data?.student) {
      clientCache.setHonorStudent(userId, data);
    }
    const stu = data?.student;
    const st = data?.stats;
    if (!stu || !st) throw new Error("Không tìm thấy dữ liệu thành tích.");

    const highest = st.highest_badge;
    const highestMeta = highest ? BADGE_META_MAP[highest.code] : null;
    const cal = data.recent_calendar || [];
    const collection = data.badge_collection || [];
    const history = data.attempt_history || [];

    modalRoot.innerHTML = `
      <div class="modal-backdrop open" id="hb-profile-backdrop" style="z-index:2200;">
        <div class="modal-dialog hb-profile-modal" role="dialog" aria-modal="true" aria-labelledby="hb-prof-title">
          <div class="modal-header hb-prof-header">
            <div style="display:flex;align-items:center;gap:14px;min-width:0;">
              <span class="hb-avatar-lg" style="background:${escapeHtml(stu.avatar_color || "#0f766e")};">
                ${escapeHtml(initialsOf(stu.full_name || stu.username))}
              </span>
              <div style="min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <h3 id="hb-prof-title" style="margin:0;font-size:1.15rem;">${escapeHtml(stu.full_name)}</h3>
                  ${highestMeta ? renderBadgePillHtml(highestMeta.code) : `<span class="hb-badge-pill tier-none">Chưa có danh hiệu</span>`}
                </div>
                <div style="font-size:0.82rem;color:var(--text-muted);margin-top:3px;">
                  @${escapeHtml(stu.username)}${stu.class_name ? ` · Lớp <strong>${escapeHtml(stu.class_name)}</strong>` : ""}${stu.school_name ? ` · ${escapeHtml(stu.school_name)}` : ""}
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="hb-prof-close">Đóng ✕</button>
          </div>

          <div class="modal-body" style="display:flex;flex-direction:column;gap:18px;">
            <!-- 5 chỉ số thành tích cá nhân -->
            <div class="hb-prof-kpis">
              <div class="hb-kpi-tile is-gold">
                <span class="hb-kpi-ic">⭐</span>
                <div class="hb-kpi-val">${fmtVNNum(st.total_reward_points, 1)}</div>
                <div class="hb-kpi-lbl">Tổng điểm thưởng</div>
              </div>
              <div class="hb-kpi-tile is-fire">
                <span class="hb-kpi-ic">🔥</span>
                <div class="hb-kpi-val">${st.current_streak} ngày</div>
                <div class="hb-kpi-lbl">Chuỗi hiện tại</div>
              </div>
              <div class="hb-kpi-tile is-teal">
                <span class="hb-kpi-ic">🏆</span>
                <div class="hb-kpi-val">${st.longest_streak} ngày</div>
                <div class="hb-kpi-lbl">Chuỗi dài nhất</div>
              </div>
              <div class="hb-kpi-tile is-blue">
                <span class="hb-kpi-ic">📅</span>
                <div class="hb-kpi-val">${st.total_study_days}</div>
                <div class="hb-kpi-lbl">Số ngày đã học</div>
              </div>
              <div class="hb-kpi-tile is-violet">
                <span class="hb-kpi-ic">📝</span>
                <div class="hb-kpi-val">${st.total_attempts}</div>
                <div class="hb-kpi-lbl">Bài ôn tập xong</div>
              </div>
            </div>

            ${data.learning_progress
        ? (() => {
          const lp = data.learning_progress;
          const deltaVal = lp.review_improvement_delta;
          const deltaTag =
            deltaVal !== null && deltaVal !== undefined
              ? ` · ${deltaVal > 0 ? `↗ +${fmtVNNum(deltaVal, 2)}đ` : deltaVal < 0 ? `↘ ${fmtVNNum(deltaVal, 2)}đ` : "→ ổn định"}`
              : "";
          return `
                  <div class="hb-progress-sync">
                    <div class="hb-progress-sync-title">📊 Tiến độ học tập đồng bộ 3 phân hệ</div>
                    <div class="hb-progress-sync-grid">
                      <div class="hb-ps-cell">
                        <span class="hb-ps-lbl">1. Lý thuyết hoàn thành</span>
                        <strong>${lp.completed_lessons ?? 0}/${lp.total_lessons ?? 0} bài (${fmtVNNum(lp.theory_completion_pct ?? 0, 1)}%)</strong>
                      </div>
                      <div class="hb-ps-cell">
                        <span class="hb-ps-lbl">2. Hệ thống kiến thức</span>
                        <strong>${lp.ks_answered_questions ?? 0}/${lp.ks_total_questions ?? 0} câu · Đúng ${lp.ks_accuracy_pct !== null && lp.ks_accuracy_pct !== undefined ? `${fmtVNNum(lp.ks_accuracy_pct, 1)}%` : "Chưa chấm"}</strong>
                      </div>
                      <div class="hb-ps-cell">
                        <span class="hb-ps-lbl">3. Hệ thống ôn tập</span>
                        <strong>${lp.review_total_submitted ?? 0} đề · TB ${lp.review_avg_score_10 !== null && lp.review_avg_score_10 !== undefined ? `${fmtVNNum(lp.review_avg_score_10, 2)}/10` : "—"} · Cao nhất ${lp.review_best_score_10 !== null && lp.review_best_score_10 !== undefined ? `${fmtVNNum(lp.review_best_score_10, 2)}/10` : "—"}${deltaTag}</strong>
                      </div>
                    </div>
                  </div>
                `;
        })()
        : ""
      }

            <!-- Khích lệ & Lịch 14 ngày gần nhất -->
            <div class="hb-streak-banner">
              <div style="font-size:0.86rem;font-weight:600;color:#0f4c46;">
                🔥 ${escapeHtml(st.streak_message || "")}
              </div>
              <div class="hb-cal-strip">
                ${cal
        .map(
          (d) => `
                    <div class="hb-cal-day ${d.active ? "is-active" : ""} ${d.is_today ? "is-today" : ""}" title="${escapeHtml(d.date)}${d.active ? " — Đã học (+0,1đ)" : " — Chưa ghi nhận"}">
                      <span class="hb-cal-wd">${escapeHtml(d.weekday)}</span>
                      <span class="hb-cal-dot">${d.active ? "🔥" : d.day_num}</span>
                    </div>
                  `
        )
        .join("")}
              </div>
            </div>

            <!-- Bộ sưu tập huy hiệu của tôi -->
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                <h4 style="margin:0;font-size:0.96rem;">🏅 Bộ sưu tập huy hiệu của ${isSelf ? "tôi" : escapeHtml(stu.full_name)}</h4>
                <span class="pill pill-primary">Đã đạt ${st.total_badges} huy hiệu</span>
              </div>
              <div class="hb-collection-grid">
                ${collection
        .map((b) => {
          const meta = BADGE_META_MAP[b.code] || { cls: "tier-none" };
          return `
                      <div class="hb-badge-card ${meta.cls} ${b.unlocked ? "is-unlocked" : "is-locked"}">
                        <div class="hb-badge-emblem">${b.icon}</div>
                        <div class="hb-badge-name">${escapeHtml(b.name)}</div>
                        <div class="hb-badge-crit">${escapeHtml(b.criteria)}</div>
                        <div class="hb-badge-status">
                          ${b.unlocked
              ? `<span class="hb-unlock-pill">✓ Đã đạt ×${b.count} bài</span>`
              : `<span class="hb-lock-pill">🔒 Chưa mở khóa</span>`
            }
                        </div>
                      </div>
                    `;
        })
        .join("")}
              </div>
            </div>

            <!-- Lịch sử bài kiểm tra & huy hiệu tương ứng -->
            <div>
              <h4 style="margin:0 0 10px;font-size:0.96rem;">📋 Lịch sử bài ôn tập &amp; Huy hiệu từng bài (${history.length})</h4>
              <div id="hb-prof-history-host"></div>
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-primary" id="hb-prof-done">Đóng</button>
          </div>
        </div>
      </div>
    `;

    const histPgStore = createPaginationStore({ honor_student_history: { pageSize: 10 } });
    const renderHistorySection = () => {
      const host = modalRoot.querySelector("#hb-prof-history-host");
      if (!host) return;
      const histPage = histPgStore.paginate("honor_student_history", history, 10);
      host.innerHTML = `
        <div class="rt-table-wrap">
          <table class="rt-table">
            <thead>
              <tr>
                <th>Chủ đề / Phạm vi</th>
                <th>Phần ôn tập</th>
                <th>Điểm / Tỷ lệ</th>
                <th>Danh hiệu bài làm</th>
                <th>Thời gian</th>
              </tr>
            </thead>
            <tbody>
              ${histPage.items.length
          ? histPage.items
            .map(
              (h) => `
                    <tr>
                      <td>
                        <div class="rt-stack">
                          <span class="rt-primary" title="${escapeHtml(h.topic_title)}">${escapeHtml(h.topic_title)}</span>
                          <span class="rt-sub">${escapeHtml(h.lesson_scope || "Toàn chủ đề")}</span>
                        </div>
                      </td>
                      <td class="rt-nowrap"><span class="rt-num-badge is-slate">${escapeHtml(QUIZ_TYPE_LABELS[h.quiz_type] || h.quiz_type)}</span></td>
                      <td class="rt-nowrap">
                        <div class="rt-stack">
                          <span class="rt-primary">${fmtVNScore(h.score)} / ${fmtVNScore(h.max_score)} đ (${fmtVNNum(h.score_scale10, 1)}/10)</span>
                          <span class="rt-sub">Đúng ${h.correct_count}/${h.total_questions} (${fmtVNScore(h.accuracy_pct)}%)</span>
                        </div>
                      </td>
                      <td class="rt-nowrap">
                        ${h.badge ? renderBadgePillHtml(h.badge.code) : `<span style="font-size:0.76rem;color:var(--text-muted);">Chưa đạt mức Bạch kim</span>`}
                      </td>
                      <td class="rt-nowrap">
                        <div class="rt-stack">
                          <span class="rt-primary">${formatDuration(h.duration_seconds)}</span>
                          <span class="rt-sub">${formatDateTimeVN(h.submitted_at)}</span>
                        </div>
                      </td>
                    </tr>
                  `
            )
            .join("")
          : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">Chưa có lượt làm bài ôn tập nào.</td></tr>`
        }
            </tbody>
          </table>
        </div>
        ${renderAntdPagination(histPage, { unitLabel: "bài ôn tập", compact: true })}
      `;
      bindAntdPaginationEvents(host, histPgStore, () => renderHistorySection());
    };
    renderHistorySection();

    modalRoot.querySelector("#hb-prof-close")?.addEventListener("click", close);
    modalRoot.querySelector("#hb-prof-done")?.addEventListener("click", close);
    modalRoot.querySelector("#hb-profile-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "hb-profile-backdrop") close();
    });
  } catch (err) {
    close();
    showToast?.(err.message || "Không thể tải hồ sơ thành tích.", "error");
  }
}

// ================== TRANG CHÍNH: 🏆 BẢNG VINH DANH HỌC SINH ==================
export function mountHonorBoardSection(container, { currentUser, showToast, onNavigateTab } = {}) {
  const isStudent = currentUser?.role === "student";
  const viewerUid = currentUser?.id ? String(currentUser.id) : "anon";

  const st = {
    loading: true,
    refreshing: false,
    error: "",
    sortBy: "points", // 'points' | 'streak' | 'badges'
    classFilter: "",
    period: "all", // 'all' | '30d' | '7d'
    searchQuery: "",
    data: null,
  };
  let reqSeq = 0;
  const pgStore = createPaginationStore({ honor_leaderboard: { pageSize: 10 } });

  async function maybeAutoCheckinToday(boardRes) {
    if (!isStudent || !boardRes?.my_profile?.stats) return;
    if (boardRes.my_profile.stats.studied_today) return;
    const todayKey = `sh12_hb_autochk_${viewerUid}_${boardRes.today_vn || ""}`;
    try {
      if (sessionStorage.getItem(todayKey)) return;
      sessionStorage.setItem(todayKey, "1");
    } catch { }
    try {
      const chk = await api.honorCheckin();
      if (!container.isConnected) return;
      if (chk?.checkin?.is_new_day) {
        showToast?.("✨ Đã ghi nhận ngày học hôm nay (+0,1 điểm thưởng)!", "success");
      }
      if (chk?.checkin?.recorded) {
        clientCache.invalidateHonorBoard();
        await loadBoard({ forceRefresh: true, silent: true });
      }
    } catch { }
  }

  async function loadBoard({ forceRefresh = false, silent = false } = {}) {
    const mySeq = ++reqSeq;
    const cached = !forceRefresh ? clientCache.getHonorBoard(viewerUid, st.period) : null;
    if (cached) {
      st.data = cached;
      st.loading = false;
      st.refreshing = false;
      st.error = "";
      renderFull();
      maybeAutoCheckinToday(cached);
      return;
    }

    if (!st.data && !silent) {
      st.loading = true;
      st.refreshing = false;
      st.error = "";
      renderFull();
    } else {
      st.refreshing = true;
      updateRefreshButtonState();
    }

    try {
      const res = await api.getHonorBoard({
        sort: "points",
        class_name: "",
        period: st.period,
      });
      if (mySeq !== reqSeq || !container.isConnected) return;
      clientCache.setHonorBoard(viewerUid, st.period, res);
      st.data = res;
      st.error = "";
      st.loading = false;
      st.refreshing = false;
      renderFull();
      maybeAutoCheckinToday(res);
    } catch (err) {
      if (mySeq !== reqSeq || !container.isConnected) return;
      st.loading = false;
      st.refreshing = false;
      if (!st.data) {
        st.error = err.message || "Không thể tải Bảng Vinh Danh.";
        renderFull();
      } else {
        updateRefreshButtonState();
        showToast?.(err.message || "Không thể làm mới Bảng Vinh Danh.", "error");
      }
    }
  }

  function updateRefreshButtonState() {
    const btn = container.querySelector("#hb-refresh-btn");
    if (!btn) return;
    btn.disabled = st.refreshing || st.loading;
    btn.textContent = st.refreshing || st.loading ? "Đang đồng bộ..." : "↻ Làm mới";
    const periodSel = container.querySelector("#hb-period-filter");
    if (periodSel) periodSel.disabled = st.refreshing || st.loading;
  }

  function renderPodiumMedalSvg(pos) {
    if (pos === 1) {
      return `
        <svg class="hb-podium-medal-svg" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <linearGradient id="hbGoldMedalGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#FFF5B8"/>
              <stop offset="45%" stop-color="#EAB32E"/>
              <stop offset="100%" stop-color="#9A6208"/>
            </linearGradient>
          </defs>
          <path d="M8 2h3.2l1.6 4.4H9.6L8 2zm8 0h-3.2l-1.6 4.4h3.2L16 2z" fill="#B45309" opacity="0.88"/>
          <circle cx="12" cy="14" r="7.5" fill="url(#hbGoldMedalGrad)" stroke="#78350F" stroke-width="1"/>
          <circle cx="12" cy="14" r="5.3" fill="none" stroke="#FFFBEB" stroke-width="0.9" opacity="0.85"/>
          <path d="M12 10.3l1.05 2.15 2.38.34-1.72 1.67.41 2.37L12 15.7l-2.12 1.13.41-2.37-1.72-1.67 2.38-.34z" fill="#78350F"/>
        </svg>
      `;
    }
    if (pos === 2) {
      return `
        <svg class="hb-podium-medal-svg" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <linearGradient id="hbSilverMedalGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#FFFFFF"/>
              <stop offset="48%" stop-color="#CBD7E6"/>
              <stop offset="100%" stop-color="#5B708B"/>
            </linearGradient>
          </defs>
          <path d="M8 2h3.2l1.6 4.4H9.6L8 2zm8 0h-3.2l-1.6 4.4h3.2L16 2z" fill="#475569" opacity="0.85"/>
          <circle cx="12" cy="14" r="7.5" fill="url(#hbSilverMedalGrad)" stroke="#475569" stroke-width="1"/>
          <circle cx="12" cy="14" r="5.3" fill="none" stroke="#FFFFFF" stroke-width="0.95" opacity="0.9"/>
          <path d="M12 10.5l1 2.05 2.25.33-1.62 1.58.38 2.24L12 15.65l-2.01 1.05.38-2.24-1.62-1.58 2.25-.33z" fill="#334155"/>
        </svg>
      `;
    }
    return `
      <svg class="hb-podium-medal-svg" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id="hbBronzeMedalGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#FDE4CC"/>
            <stop offset="48%" stop-color="#D98245"/>
            <stop offset="100%" stop-color="#8A3E16"/>
          </linearGradient>
        </defs>
        <path d="M8 2h3.2l1.6 4.4H9.6L8 2zm8 0h-3.2l-1.6 4.4h3.2L16 2z" fill="#9A3412" opacity="0.85"/>
        <circle cx="12" cy="14" r="7.5" fill="url(#hbBronzeMedalGrad)" stroke="#7C2D12" stroke-width="1"/>
        <circle cx="12" cy="14" r="5.3" fill="none" stroke="#FFF7ED" stroke-width="0.9" opacity="0.85"/>
        <path d="M12 10.5l1 2.05 2.25.33-1.62 1.58.38 2.24L12 15.65l-2.01 1.05.38-2.24-1.62-1.58 2.25-.33z" fill="#7C2D12"/>
      </svg>
    `;
  }

  function renderTop1CrownSvg() {
    return `
      <svg class="hb-podium-top-crown" width="32" height="22" viewBox="0 0 36 24" aria-hidden="true">
        <defs>
          <linearGradient id="hbCrownGold" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#FFF4B0"/>
            <stop offset="50%" stop-color="#E6AE2B"/>
            <stop offset="100%" stop-color="#A66A0B"/>
          </linearGradient>
        </defs>
        <path d="M4 19L2 7l8.5 5.5L18 3l7.5 9.5L34 7l-2 12H4z" fill="url(#hbCrownGold)" stroke="#925B06" stroke-width="1.3" stroke-linejoin="round"/>
        <rect x="4" y="19.5" width="28" height="2.8" rx="1.4" fill="#B4760E"/>
        <circle cx="18" cy="2.6" r="1.8" fill="#FEF08A" stroke="#925B06" stroke-width="0.9"/>
        <circle cx="2.5" cy="6.6" r="1.4" fill="#FEF08A" stroke="#925B06" stroke-width="0.8"/>
        <circle cx="33.5" cy="6.6" r="1.4" fill="#FEF08A" stroke="#925B06" stroke-width="0.8"/>
      </svg>
    `;
  }

  function renderTop1LaurelSvg(side) {
    return `
      <svg class="hb-podium-laurel is-${side}" width="26" height="58" viewBox="0 0 28 64" fill="none" aria-hidden="true">
        <path d="M22 58C11 49 7 37 9 22C10 15 13 9 18 5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity="0.65"/>
        <path d="M10 18C6 16 4 12 6 9C9 10 11 13 10 18Z" fill="currentColor" opacity="0.78"/>
        <path d="M8 29C3.5 27.5 2 23.5 4 20.5C7.5 21.5 9.5 24.5 8 29Z" fill="currentColor" opacity="0.72"/>
        <path d="M10 40C5.5 39.5 3.5 36 5 32.5C8.5 33 10.5 36 10 40Z" fill="currentColor" opacity="0.68"/>
        <path d="M15 50C10.5 50.5 8 47.5 9.5 44C13 44 15.5 46.5 15 50Z" fill="currentColor" opacity="0.62"/>
      </svg>
    `;
  }

  function renderPodiumCard(item, pos) {
    const cls = pos === 1 ? "podium-1" : pos === 2 ? "podium-2" : "podium-3";
    const rankLabel = pos === 1 ? "HẠNG NHẤT" : pos === 2 ? "HẠNG NHÌ" : "HẠNG BA";
    const metricLabel =
      st.sortBy === "streak"
        ? "Chuỗi học tập"
        : st.sortBy === "badges"
          ? "Tổng thành tích"
          : "Tổng điểm thưởng";
    const mainMetric =
      st.sortBy === "streak"
        ? `🔥 ${item.current_streak} ngày`
        : st.sortBy === "badges"
          ? `🏆 ${item.total_badges} huy hiệu`
          : `⭐ ${fmtVNNum(item.total_reward_points, 1)} điểm`;
    const canOpenDetail = !isStudent || Boolean(item.is_me);
    const innerHtml = `
      <span class="hb-podium-sheen" aria-hidden="true"></span>
      <div class="hb-podium-rank-badge">
        ${renderPodiumMedalSvg(pos)}
        <span class="hb-podium-rank-code">TOP ${pos}</span>
        <span class="hb-podium-rank-sep" aria-hidden="true">·</span>
        <span class="hb-podium-rank-text">${rankLabel}</span>
      </div>
      <div class="hb-podium-avatar-stage">
        ${pos === 1 ? renderTop1CrownSvg() : ""}
        ${pos === 1 ? renderTop1LaurelSvg("left") : ""}
        <span class="hb-podium-halo">
          <span class="hb-podium-avatar" style="background:${escapeHtml(item.avatar_color || "#0f766e")};">
            ${escapeHtml(initialsOf(item.full_name || item.username))}
          </span>
          <span class="hb-podium-rank-pin" aria-hidden="true">${pos}</span>
        </span>
        ${pos === 1 ? renderTop1LaurelSvg("right") : ""}
      </div>
      <div class="hb-podium-identity">
        <div class="hb-podium-name">${escapeHtml(item.full_name)}${item.is_me ? ` <span class="hb-you-tag">Bạn</span>` : ""}</div>
        <div class="hb-podium-class">${item.class_name ? `Lớp ${escapeHtml(item.class_name)}` : `@${escapeHtml(item.username)}`}</div>
      </div>
      <div class="hb-podium-score-box">
        <span class="hb-podium-score-label">${metricLabel}</span>
        <strong class="hb-podium-score">${mainMetric}</strong>
      </div>
      <div class="hb-podium-sub">
        ${item.highest_badge ? renderBadgePillHtml(item.highest_badge.code) : `<span class="hb-badge-pill tier-none">Đang nỗ lực</span>`}
      </div>
      <span class="hb-podium-pedestal-bar" aria-hidden="true"></span>
    `;
    if (canOpenDetail) {
      return `
        <button type="button" class="hb-podium-card ${cls} ${item.is_me ? "is-me" : ""}" data-open-honor-student="${item.user_id}" data-rank-pos="${pos}" title="Nhấn để xem hồ sơ thành tích của ${escapeHtml(item.full_name)}">
          ${innerHtml}
        </button>
      `;
    }
    return `
      <div class="hb-podium-card ${cls} is-readonly" data-rank-pos="${pos}" title="Top ${pos} — ${escapeHtml(item.full_name)}">
        ${innerHtml}
      </div>
    `;
  }

  function renderBadgeCountsInline(counts = {}) {
    const tiers = [
      ["thach_dau", "🏆"],
      ["cao_thu", "🥇"],
      ["tinh_anh", "💎"],
      ["kim_cuong", "🔷"],
      ["bach_kim", "🛡️"],
    ];
    const active = tiers.filter(([code]) => Number(counts[code] || 0) > 0);
    if (!active.length) {
      return `<span style="font-size:0.75rem;color:var(--text-muted);">—</span>`;
    }
    return `
      <div class="hb-mini-counts">
        ${active
        .map(
          ([code, icon]) =>
            `<span class="hb-mini-count ${BADGE_META_MAP[code].cls}" title="${escapeHtml(BADGE_META_MAP[code].name)}: ${counts[code]} bài">${icon} ${counts[code]}</span>`
        )
        .join("")}
      </div>
    `;
  }

  function renderHeroStatsHtml(summary) {
    return `
      <div class="hb-hero-stat">
        <strong>${summary.total_students || 0}</strong>
        <span>Học sinh</span>
      </div>
      <div class="hb-hero-stat">
        <strong>${summary.studied_today_count || 0}</strong>
        <span>Học hôm nay</span>
      </div>
      <div class="hb-hero-stat">
        <strong>${summary.total_badges_earned || 0}</strong>
        <span>Huy hiệu đạt</span>
      </div>
      <div class="hb-hero-stat">
        <strong>${summary.top_current_streak || 0} 🔥</strong>
        <span>Chuỗi cao nhất</span>
      </div>
    `;
  }

  function bindOpenProfileClicks(rootEl) {
    rootEl.querySelectorAll("[data-open-honor-student]").forEach((el) => {
      const openFn = () => {
        const uid = Number(el.dataset.openHonorStudent);
        if (uid) openStudentAchievementModal(uid, { currentUser, showToast });
      };
      el.addEventListener("click", openFn);
      if (el.getAttribute("role") === "button") {
        el.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openFn();
          }
        });
      }
    });
  }

  function jumpToMyRow() {
    if (!st.data) return;
    const view = computeBoardView(st.data, {
      sortBy: st.sortBy,
      classFilter: st.classFilter,
      searchQuery: "",
    });
    if (!view.myRow) return;
    if (st.searchQuery) {
      st.searchQuery = "";
      const inp = container.querySelector("#hb-search-input");
      if (inp) inp.value = "";
      const clr = container.querySelector("#hb-search-clear");
      if (clr) clr.style.display = "none";
    }
    const pgState = pgStore.get("honor_leaderboard", 10);
    const pageSize = Math.max(1, Number(pgState.pageSize) || 10);
    const targetPage = Math.floor((view.myRow.rank - 1) / pageSize) + 1;
    pgStore.setPage("honor_leaderboard", targetPage, pageSize);
    renderLeaderboardZone();
    requestAnimationFrame(() => {
      const rowEl = container.querySelector("tr.hb-row-me");
      if (rowEl) {
        rowEl.scrollIntoView({ behavior: "smooth", block: "center" });
        rowEl.classList.remove("is-jump-highlight");
        void rowEl.offsetWidth;
        rowEl.classList.add("is-jump-highlight");
      }
    });
  }

  function renderLeaderboardZone() {
    const dynHost = container.querySelector("#hb-lb-dynamic-zone");
    if (!dynHost || !st.data) return;

    const view = computeBoardView(st.data, {
      sortBy: st.sortBy,
      classFilter: st.classFilter,
      searchQuery: st.searchQuery,
    });
    const { ranked, tableRows, top3, myRow, myRank, summary } = view;

    // Cập nhật đồng bộ số lượng ở tiêu đề, Hero stats, hạng cá nhân & nút nhảy nhanh
    const countLbl = container.querySelector("#hb-lb-count-label");
    if (countLbl) {
      countLbl.textContent = st.searchQuery
        ? `(${tableRows.length}/${ranked.length})`
        : `(${ranked.length})`;
    }
    const heroStatsHost = container.querySelector("#hb-hero-stats-host");
    if (heroStatsHost) heroStatsHost.innerHTML = renderHeroStatsHtml(summary);

    const meRankChip = container.querySelector("#hb-me-rank-chip");
    if (meRankChip) {
      meRankChip.innerHTML = myRank ? ` · Hạng <strong>#${myRank}</strong>` : "";
    }

    const jumpBtn = container.querySelector("#hb-jump-me-btn");
    if (jumpBtn) {
      if (isStudent && myRow) {
        jumpBtn.style.display = "";
        jumpBtn.textContent = `🎯 Hạng của tôi (#${myRow.rank})`;
      } else {
        jumpBtn.style.display = "none";
      }
    }

    // Cập nhật trạng thái active cho 3 tab sắp xếp
    container.querySelectorAll("[data-hb-sort]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.hbSort === st.sortBy);
    });

    const lbPage = pgStore.paginate("honor_leaderboard", tableRows, 10);
    const isMeOnCurrentPage = Boolean(myRow && lbPage.items.some((r) => r.is_me));

    // Sắp xếp bục vinh quang: [Hạng 2, Hạng 1, Hạng 3] khi đủ 3 người
    const podiumOrdered =
      top3.length === 3
        ? [
          { item: top3[1], pos: 2 },
          { item: top3[0], pos: 1 },
          { item: top3[2], pos: 3 },
        ]
        : top3.map((item, idx) => ({ item, pos: idx + 1 }));

    const myPinnedStripHtml =
      isStudent && myRow && !isMeOnCurrentPage
        ? `
          <div class="hb-my-rank-strip">
            <div class="hb-my-rank-strip-main">
              <span class="hb-my-rank-pill">#${myRow.rank}</span>
              <span class="rt-avatar" style="background:${escapeHtml(myRow.avatar_color || "#0f766e")};">${escapeHtml(initialsOf(myRow.full_name || myRow.username))}</span>
              <div class="hb-my-rank-info">
                <strong>${escapeHtml(myRow.full_name)} <span class="hb-you-tag">Bạn</span></strong>
                <span>⭐ ${fmtVNNum(myRow.total_reward_points, 1)} điểm · 🔥 ${myRow.current_streak} ngày · ${myRow.highest_badge ? `${myRow.highest_badge.icon} ${escapeHtml(myRow.highest_badge.name)}` : "Chưa có danh hiệu"}</span>
              </div>
            </div>
            <div class="hb-my-rank-strip-actions">
              <button type="button" class="btn btn-soft btn-xs" id="hb-strip-jump-me">Đi tới dòng của tôi</button>
              <button type="button" class="btn btn-secondary btn-xs" data-open-honor-student="${myRow.user_id}">Xem hồ sơ</button>
            </div>
          </div>
        `
        : "";

    dynHost.innerHTML = `
      <!-- TOP 3 BỤC VINH QUANG (PREMIUM AWARD: GOLD - SILVER - BRONZE) -->
      ${podiumOrdered.length && !st.searchQuery
        ? `
          <div class="hb-podium-stage" data-sort-mode="${escapeHtml(st.sortBy)}">
            <div class="hb-podium-grid" data-sort-mode="${escapeHtml(st.sortBy)}">
              ${podiumOrdered.map(({ item, pos }) => renderPodiumCard(item, pos)).join("")}
            </div>
          </div>
        `
        : ""
      }

      ${myPinnedStripHtml}

      <!-- BẢNG XẾP HẠNG CHI TIẾT -->
      <div class="rt-table-wrap">
        <table class="rt-table hb-lb-table">
          <thead>
            <tr>
              <th style="width:68px;">Hạng</th>
              <th>Học sinh</th>
              <th>Lớp</th>
              <th>Tổng điểm</th>
              <th>Chuỗi học</th>
              <th>Danh hiệu cao nhất</th>
              <th>Số bài đạt từng danh hiệu</th>
            </tr>
          </thead>
          <tbody>
            ${lbPage.items.length
        ? lbPage.items
          .map((r) => {
            const rankBadge =
              r.rank === 1
                ? `<span class="hb-rank-medal rank-1">🥇 1</span>`
                : r.rank === 2
                  ? `<span class="hb-rank-medal rank-2">🥈 2</span>`
                  : r.rank === 3
                    ? `<span class="hb-rank-medal rank-3">🥉 3</span>`
                    : `<span class="hb-rank-num">#${r.rank}</span>`;
            return `
                  <tr class="${r.is_me ? "hb-row-me" : ""}">
                    <td class="rt-nowrap">${rankBadge}</td>
                    <td>
                      <div class="rt-user-cell">
                        <span class="rt-avatar" style="background:${escapeHtml(r.avatar_color || "#0f766e")};">${escapeHtml(initialsOf(r.full_name || r.username))}</span>
                        <div class="rt-stack">
                          ${!isStudent || r.is_me
                ? `<button type="button" class="rt-primary-link" data-open-honor-student="${r.user_id}" title="Xem trang thành tích cá nhân">
                               ${escapeHtml(r.full_name)} ${r.is_me ? `<span class="hb-you-tag">Bạn</span>` : ""}
                             </button>`
                : `<span class="rt-primary" title="${escapeHtml(r.full_name)}">${escapeHtml(r.full_name)}</span>`
              }
                          <span class="rt-sub">@${escapeHtml(r.username)} · ${r.total_study_days} ngày học</span>
                        </div>
                      </div>
                    </td>
                    <td class="rt-nowrap"><span class="rt-num-badge is-slate">${escapeHtml(r.class_name || "—")}</span></td>
                    <td class="rt-nowrap">
                      <strong style="color:#b45309;">⭐ ${fmtVNNum(r.total_reward_points, 1)}</strong>
                    </td>
                    <td class="rt-nowrap">
                      <span class="rt-num-badge ${r.current_streak > 0 ? "is-amber" : "is-slate"}">🔥 ${r.current_streak} ngày</span>
                      <div class="rt-sub">Kỷ lục: ${r.longest_streak} ngày</div>
                    </td>
                    <td class="rt-nowrap">
                      ${r.highest_badge ? renderBadgePillHtml(r.highest_badge.code) : `<span style="font-size:0.76rem;color:var(--text-muted);">Chưa có</span>`}
                    </td>
                    <td>${renderBadgeCountsInline(r.badge_counts)}</td>
                  </tr>
                `;
          })
          .join("")
        : `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:26px;">${st.searchQuery ? `Không tìm thấy học sinh phù hợp với "${escapeHtml(st.searchQuery)}".` : "Chưa có học sinh nào trong bộ lọc này."}</td></tr>`
      }
          </tbody>
        </table>
      </div>
      ${renderAntdPagination(lbPage, { unitLabel: "học sinh" })}
    `;

    bindAntdPaginationEvents(dynHost, pgStore, (_key, prevScrollY) => {
      renderLeaderboardZone();
      if (typeof window !== "undefined") {
        requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
      }
    });
    bindOpenProfileClicks(dynHost);
    dynHost.querySelector("#hb-strip-jump-me")?.addEventListener("click", jumpToMyRow);
  }

  function renderFull() {
    if (st.loading && !st.data) {
      container.innerHTML = `
        <div class="card" style="text-align:center;padding:48px 20px;">
          <div class="spinner" style="margin:0 auto 12px;"></div>
          <div style="color:var(--text-secondary);">Đang tổng hợp Bảng Vinh Danh Học Sinh...</div>
        </div>
      `;
      return;
    }

    if (st.error && !st.data) {
      container.innerHTML = `
        <div class="card" style="text-align:center;padding:36px 20px;">
          <p style="color:var(--red);margin:0 0 12px;">${escapeHtml(st.error)}</p>
          <button type="button" class="btn btn-primary btn-sm" id="hb-retry-btn">Thử lại</button>
        </div>
      `;
      container.querySelector("#hb-retry-btn")?.addEventListener("click", () => loadBoard({ forceRefresh: true }));
      return;
    }

    const d = st.data || {};
    const myProf = d.my_profile;
    const myStats = myProf?.stats;
    const myStudent = myProf?.student;
    const myCal = myProf?.recent_calendar || [];
    const myCollection = myProf?.badge_collection || [];
    const tiers = d.badge_tiers || [];
    const milestones = d.streak_milestones || [
      { days: 1, points: 0.1 },
      { days: 3, points: 0.3 },
      { days: 5, points: 0.5 },
      { days: 7, points: 0.7 },
      { days: 10, points: 1.0 },
      { days: 30, points: 3.0 },
    ];
    const classes = d.classes || [];
    if (st.classFilter && !classes.includes(st.classFilter)) {
      st.classFilter = "";
    }

    const initView = computeBoardView(d, {
      sortBy: st.sortBy,
      classFilter: st.classFilter,
      searchQuery: st.searchQuery,
    });

    const curStreak = myStats?.current_streak || 0;
    const streakPct = Math.min(100, Math.round((curStreak / 30) * 100));

    container.innerHTML = `
      <div class="hb-wrap">
        <!-- HERO BANNER -->
        <section class="hb-hero">
          <div class="hb-hero-main">
            <div class="hb-hero-kicker">✨ VINH DANH &amp; ĐỘNG LỰC HỌC TẬP · SINH HỌC 12</div>
            <h1 class="hb-hero-title">🏆 BẢNG VINH DANH HỌC SINH</h1>
            <p class="hb-hero-sub">
              Ghi nhận nỗ lực học tập bền bỉ mỗi ngày (+0,1 điểm thưởng/ngày theo giờ Việt Nam GMT+7) và vinh danh thành tích xuất sắc trong Hệ thống Ôn tập.
            </p>
          </div>
          <div class="hb-hero-stats" id="hb-hero-stats-host">
            ${renderHeroStatsHtml(initView.summary)}
          </div>
        </section>

        <!-- KHU VỰC 1 & 2: THÀNH TÍCH CÁ NHÂN + CHUỖI NGÀY HỌC TẬP LIÊN TỤC -->
        ${isStudent && myStats && myStudent
        ? `
              <section class="hb-personal-grid">
                <!-- 1. THÀNH TÍCH CÁ NHÂN -->
                <div class="card hb-personal-card">
                  <div class="hb-section-head">
                    <div>
                      <span class="hb-sec-num">1</span>
                      <h2 class="hb-sec-title">Thành tích cá nhân</h2>
                    </div>
                    <button type="button" class="btn btn-soft btn-sm" data-open-honor-student="${myStudent.id}">
                      Xem chi tiết →
                    </button>
                  </div>

                  <div class="hb-me-identity" data-open-honor-student="${myStudent.id}" role="button" tabindex="0" title="Nhấn để mở Trang thành tích cá nhân">
                    <span class="hb-avatar-lg" style="background:${escapeHtml(myStudent.avatar_color || "#0f766e")};">
                      ${escapeHtml(initialsOf(myStudent.full_name || myStudent.username))}
                    </span>
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:800;font-size:1.06rem;color:var(--text);">${escapeHtml(myStudent.full_name)}</div>
                      <div style="font-size:0.8rem;color:var(--text-muted);margin:2px 0 6px;">
                        @${escapeHtml(myStudent.username)}${myStudent.class_name ? ` · Lớp ${escapeHtml(myStudent.class_name)}` : ""}<span id="hb-me-rank-chip">${initView.myRank ? ` · Hạng <strong>#${initView.myRank}</strong>` : ""}</span>
                      </div>
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        ${myStats.highest_badge ? renderBadgePillHtml(myStats.highest_badge.code) : `<span class="hb-badge-pill tier-none">Chưa có danh hiệu</span>`}
                        ${myStats.studied_today ? `<span class="pill pill-green">✓ Đã điểm danh hôm nay (+0,1đ)</span>` : ""}
                      </div>
                    </div>
                  </div>

                  <div class="hb-me-kpis">
                    <div class="hb-kpi-tile is-gold">
                      <span class="hb-kpi-ic">⭐</span>
                      <div class="hb-kpi-val">${fmtVNNum(myStats.total_reward_points, 1)}</div>
                      <div class="hb-kpi-lbl">Tổng điểm thưởng</div>
                    </div>
                    <div class="hb-kpi-tile is-fire">
                      <span class="hb-kpi-ic">🔥</span>
                      <div class="hb-kpi-val">${myStats.current_streak} ngày</div>
                      <div class="hb-kpi-lbl">Chuỗi hiện tại</div>
                    </div>
                    <div class="hb-kpi-tile is-teal">
                      <span class="hb-kpi-ic">🏆</span>
                      <div class="hb-kpi-val">${myStats.longest_streak} ngày</div>
                      <div class="hb-kpi-lbl">Chuỗi dài nhất</div>
                    </div>
                    <div class="hb-kpi-tile is-blue">
                      <span class="hb-kpi-ic">📅</span>
                      <div class="hb-kpi-val">${myStats.total_study_days} ngày</div>
                      <div class="hb-kpi-lbl">Số ngày đã học</div>
                    </div>
                  </div>
                </div>

                <!-- 2. CHUỖI NGÀY HỌC TẬP LIÊN TỤC -->
                <div class="card hb-streak-card">
                  <div class="hb-section-head">
                    <div>
                      <span class="hb-sec-num">2</span>
                      <h2 class="hb-sec-title">Chuỗi ngày học tập liên tục</h2>
                    </div>
                    <span class="pill pill-primary">+0,1 điểm / ngày (GMT+7)</span>
                  </div>

                  <div class="hb-streak-encourage">
                    <span class="hb-flame-big" aria-hidden="true">🔥</span>
                    <div>
                      <div style="font-weight:700;font-size:0.92rem;color:#0f4c46;">${escapeHtml(myStats.streak_message)}</div>
                      <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                        Mỗi ngày học hợp lệ được cộng tối đa 1 lần (+0,1 điểm). Bỏ lỡ 1 ngày chuỗi liên tục sẽ đặt lại về 0 (chuỗi dài nhất vẫn được lưu giữ).
                      </div>
                    </div>
                  </div>

                  <!-- Cột mốc tích luỹ điểm thưởng -->
                  <div class="hb-milestones-wrap">
                    <div class="hb-ms-track"><div class="hb-ms-fill" style="width:${streakPct}%;"></div></div>
                    <div class="hb-ms-grid">
                      ${milestones
            .map((m) => {
              const reached = curStreak >= m.days;
              return `
                            <div class="hb-ms-node ${reached ? "is-reached" : ""}">
                              <div class="hb-ms-dot">${reached ? "✓" : m.days}</div>
                              <div class="hb-ms-days">${m.days} ngày</div>
                              <div class="hb-ms-pts">${fmtVNNum(m.points, 1)}đ</div>
                            </div>
                          `;
            })
            .join("")}
                    </div>
                  </div>

                  <!-- Lịch 14 ngày học tập gần nhất -->
                  <div style="margin-top:10px;">
                    <div style="font-size:0.75rem;font-weight:700;color:var(--text-muted);margin-bottom:6px;text-transform:uppercase;letter-spacing:0.04em;">
                      Nhật ký 14 ngày gần nhất (giờ Việt Nam GMT+7)
                    </div>
                    <div class="hb-cal-strip">
                      ${myCal
            .map(
              (day) => `
                          <div class="hb-cal-day ${day.active ? "is-active" : ""} ${day.is_today ? "is-today" : ""}" title="${escapeHtml(day.date)}${day.active ? " — Đã học (+0,1đ)" : " — Chưa học"}">
                            <span class="hb-cal-wd">${escapeHtml(day.weekday)}</span>
                            <span class="hb-cal-dot">${day.active ? "🔥" : day.day_num}</span>
                          </div>
                        `
            )
            .join("")}
                    </div>
                  </div>
                </div>
              </section>
            `
        : `
              <section class="card hb-staff-note">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                  <div>
                    <div style="font-weight:700;font-size:0.98rem;color:#0f4c46;">
                      Bảng Vinh Danh trực tiếp của toàn bộ học sinh
                    </div>
                    <p style="margin:4px 0 0;font-size:0.84rem;color:var(--text-secondary);">
                      Thầy/Cô có thể nhấn vào tên bất kỳ học sinh nào trong bảng xếp hạng bên dưới để xem chi tiết chuỗi học tập, bộ sưu tập huy hiệu và lịch sử bài làm.
                    </p>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <span class="pill pill-primary">+0,1đ / ngày học (GMT+7)</span>
                    <span class="pill pill-amber">5 cấp bậc danh hiệu Ôn tập</span>
                  </div>
                </div>
              </section>
            `
      }

        <!-- KHU VỰC 3: HỆ THỐNG DANH HIỆU & BỘ SƯU TẬP HUY HIỆU -->
        <section class="card">
          <div class="hb-section-head">
            <div>
              <span class="hb-sec-num">3</span>
              <h2 class="hb-sec-title">Hệ thống danh hiệu &amp; Bộ sưu tập huy hiệu (Hệ thống Ôn tập)</h2>
            </div>
            ${isStudent && typeof onNavigateTab === "function"
        ? `<button type="button" class="btn btn-primary btn-sm" id="hb-go-review-btn">Làm bài Ôn tập ngay →</button>`
        : ""
      }
          </div>
          <p style="margin:0 0 14px;font-size:0.84rem;color:var(--text-secondary);">
            Mỗi bài kiểm tra hoàn thành trong mục <strong>Hệ thống Ôn tập</strong> được xét tự động <strong>1 danh hiệu cao nhất tương ứng</strong>. Học sinh giữ nguyên toàn bộ lịch sử huy hiệu đã đạt và hiển thị <strong>Danh hiệu tổng thể cao nhất</strong>.
          </p>

          <div class="hb-collection-grid">
            ${(isStudent && myCollection.length ? myCollection : tiers.map((t) => ({ ...t, unlocked: false, count: 0 })))
        .map((b) => {
          const meta = BADGE_META_MAP[b.code] || { cls: "tier-none" };
          const unlockedCls = isStudent ? (b.unlocked ? "is-unlocked" : "is-locked") : "is-unlocked";
          return `
                  <div class="hb-badge-card ${meta.cls} ${unlockedCls}">
                    <div class="hb-badge-emblem">${b.icon}</div>
                    <div class="hb-badge-name">${escapeHtml(b.name)}</div>
                    <div class="hb-badge-crit">${escapeHtml(b.criteria)}</div>
                    <div class="hb-badge-tagline">${escapeHtml(b.tagline || "")}</div>
                    ${isStudent
              ? `<div class="hb-badge-status">
                             ${b.unlocked
                ? `<span class="hb-unlock-pill">✓ Đã đạt ×${b.count} bài</span>`
                : `<span class="hb-lock-pill">🔒 Chưa mở khóa</span>`
              }
                           </div>`
              : ""
            }
                  </div>
                `;
        })
        .join("")}
          </div>
        </section>

        <!-- KHU VỰC 4: BẢNG XẾP HẠNG HỌC SINH -->
        <section class="card">
          <div class="hb-section-head">
            <div>
              <span class="hb-sec-num">4</span>
              <h2 class="hb-sec-title">Bảng xếp hạng học sinh <span id="hb-lb-count-label">(${initView.ranked.length})</span></h2>
            </div>
            <div class="hb-head-actions">
              <button type="button" class="btn btn-soft btn-sm" id="hb-jump-me-btn" style="${isStudent && initView.myRow ? "" : "display:none;"}">
                ${initView.myRow ? `🎯 Hạng của tôi (#${initView.myRow.rank})` : ""}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="hb-refresh-btn" ${st.refreshing ? "disabled" : ""}>
                ${st.refreshing ? "Đang đồng bộ..." : "↻ Làm mới"}
              </button>
            </div>
          </div>

          <div class="hb-lb-controls">
            <div class="hb-sort-tabs" role="tablist">
              <button type="button" class="hb-sort-tab ${st.sortBy === "points" ? "active" : ""}" data-hb-sort="points">
                ⭐ Xếp hạng tổng điểm
              </button>
              <button type="button" class="hb-sort-tab ${st.sortBy === "streak" ? "active" : ""}" data-hb-sort="streak">
                🔥 Xếp hạng chuỗi học tập
              </button>
              <button type="button" class="hb-sort-tab ${st.sortBy === "badges" ? "active" : ""}" data-hb-sort="badges">
                🏆 Xếp hạng thành tích
              </button>
            </div>

            <div class="hb-lb-filters">
              <div class="hb-search-box">
                <span class="hb-search-ico" aria-hidden="true">🔍</span>
                <input
                  type="text"
                  id="hb-search-input"
                  class="form-control form-control-sm hb-search-input"
                  placeholder="Tìm tên học sinh, @SBD..."
                  value="${escapeHtml(st.searchQuery)}"
                  autocomplete="off"
                />
                <button type="button" id="hb-search-clear" class="hb-search-clear" title="Xoá từ khoá" style="${st.searchQuery ? "" : "display:none;"}">✕</button>
              </div>
              <select id="hb-class-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="">Tất cả các lớp</option>
                ${classes
        .map(
          (c) => `<option value="${escapeHtml(c)}" ${st.classFilter === c ? "selected" : ""}>Lớp ${escapeHtml(c)}</option>`
        )
        .join("")}
              </select>
              <select id="hb-period-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="all" ${st.period === "all" ? "selected" : ""}>Tất cả thời gian</option>
                <option value="30d" ${st.period === "30d" ? "selected" : ""}>30 ngày gần đây</option>
                <option value="7d" ${st.period === "7d" ? "selected" : ""}>7 ngày gần đây</option>
              </select>
            </div>
          </div>

          <div id="hb-lb-dynamic-zone"></div>
        </section>
      </div>
    `;

    bindOpenProfileClicks(container);

    container.querySelectorAll("[data-hb-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (st.sortBy === btn.dataset.hbSort) return;
        st.sortBy = btn.dataset.hbSort;
        pgStore.resetPage("honor_leaderboard");
        renderLeaderboardZone();
      });
    });

    container.querySelector("#hb-class-filter")?.addEventListener("change", (e) => {
      st.classFilter = e.target.value;
      pgStore.resetPage("honor_leaderboard");
      renderLeaderboardZone();
    });

    const searchInput = container.querySelector("#hb-search-input");
    const searchClear = container.querySelector("#hb-search-clear");
    searchInput?.addEventListener("input", (e) => {
      st.searchQuery = e.target.value || "";
      if (searchClear) searchClear.style.display = st.searchQuery ? "" : "none";
      pgStore.resetPage("honor_leaderboard");
      renderLeaderboardZone();
    });
    searchClear?.addEventListener("click", () => {
      st.searchQuery = "";
      if (searchInput) {
        searchInput.value = "";
        searchInput.focus();
      }
      searchClear.style.display = "none";
      pgStore.resetPage("honor_leaderboard");
      renderLeaderboardZone();
    });

    container.querySelector("#hb-period-filter")?.addEventListener("change", (e) => {
      const nextP = e.target.value || "all";
      if (nextP === st.period) return;
      st.period = nextP;
      pgStore.resetPage("honor_leaderboard");
      loadBoard({ forceRefresh: false, silent: true });
    });

    container.querySelector("#hb-jump-me-btn")?.addEventListener("click", jumpToMyRow);

    container.querySelector("#hb-refresh-btn")?.addEventListener("click", () => {
      clientCache.invalidateHonorBoard();
      loadBoard({ forceRefresh: true, silent: true });
    });

    container.querySelector("#hb-go-review-btn")?.addEventListener("click", () => {
      onNavigateTab?.("review");
    });

    renderLeaderboardZone();
  }

  loadBoard();
}
