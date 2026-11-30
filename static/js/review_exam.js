// Phân hệ 3: HỆ THỐNG ÔN TẬP KIỂM SOÁT CHẶT (Tỷ lệ 5:3:2, Đồng hồ đếm ngược, Khóa đề mới, Khôi phục phiên)
// 4 hình thức chuẩn:
// - 3.1 Trắc nghiệm 4 đáp án (theo từng bài): 20 câu / 15 phút / thang 10 | 40 câu / 30 phút / thang 10
// - 3.2 Trắc nghiệm Đúng/Sai (toàn chủ đề): 4 câu / 20 phút / thang 10
// - 3.3 Trả lời ngắn (toàn chủ đề): 10 câu / 20 phút / thang 10
// - 3.4 Đề ôn tập tổng hợp (toàn chủ đề): 18 MCQ + 4 Đ/S + 6 TLN = 28 câu / 50 phút / thang 10

import { api, clientCache, formatDateTimeVN, formatDuration, withBase } from "./api.js";
import { resolveTopicImageUrl } from "./brand.js?v=20261129-v24";
import { escapeHtml, formatBioHtml } from "./format.js";
import { renderBadgePillHtml, showBadgeCelebrationPopup } from "./honor_board.js?v=20261129-v29";

let _activeReviewTimer = null;

export function stopControlledReviewTimer() {
  if (_activeReviewTimer) {
    clearInterval(_activeReviewTimer);
    _activeReviewTimer = null;
  }
}

const LEVEL_META = {
  nhan_biet: { label: "Nhận biết", cls: "pill-muted" },
  thong_hieu: { label: "Thông hiểu", cls: "pill-primary" },
  van_dung: { label: "Vận dụng", cls: "pill-amber" },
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
    html += q.tables
      .map((rows) => {
        if (!rows || !rows.length) return "";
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
  };

  let saveTimer = null;

  function scheduleSaveAnswers(immediate = false) {
    if (!st.session || st.session.status !== "in_progress") return;
    const uid = st.session.session_uid;
    const ansCopy = {
      mcq: { ...(st.session.answers.mcq || {}) },
      true_false: { ...(st.session.answers.true_false || {}) },
      short_answer: { ...(st.session.answers.short_answer || {}) },
    };
    const run = () => {
      api.saveReviewSessionAnswers(uid, ansCopy).catch(() => {});
    };
    if (saveTimer) clearTimeout(saveTimer);
    if (immediate) run();
    else saveTimer = setTimeout(run, 650);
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
      if (clockEl) {
        clockEl.textContent = fmtClock(st.remainingSeconds);
        clockEl.classList.toggle("warn", st.remainingSeconds > 60 && st.remainingSeconds <= 180);
        clockEl.classList.toggle("danger", st.remainingSeconds <= 60);
      }
      if (st.remainingSeconds <= 0) {
        stopControlledReviewTimer();
        showToast("Hết thời gian làm bài! Hệ thống đang tự động nộp bài...", "info");
        handleSubmit(true);
      }
    }, 1000);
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
      const [activeRes, attemptsRes] = await Promise.all([
        api.getActiveReviewSession().catch(() => ({ session: null })),
        api.myQuizAttempts(topic.id).catch(() => ({ attempts: [] })),
      ]);
      st.recentAttempts = attemptsRes.attempts || [];
      const activeSess = activeRes?.session || null;
      if (activeSess) {
        if (activeSess.topic_id === topic.id) {
          st.session = activeSess;
          st.selectedMode = activeSess.quiz_type || "mcq";
          if (activeSess.status === "in_progress") {
            startCountdown();
            showToast("Đã khôi phục lượt làm bài ôn tập đang dang dở của bạn!", "info");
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
    const info = computeAnsweredState();
    if (!autoTimeout && info.missingIds.length > 0) {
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
      const ok = window.confirm(
        `Xác nhận nộp bài ôn tập (${info.answered}/${info.total} câu đã trả lời)?\nSau khi nộp bài, câu trả lời sẽ bị khóa và hệ thống sẽ chấm điểm & xét danh hiệu ngay lập tức.`
      );
      if (!ok) return;
    }

    st.submitting = true;
    stopControlledReviewTimer();
    render();
    try {
      const res = await api.submitReviewSession(st.session.session_uid, {
        answers: st.session.answers,
        auto_timeout: autoTimeout,
      });
      st.session = res.session;
      clientCache.invalidateAttempts(topic.id);
      clientCache.invalidateTeacherData();
      const attRes = await api.myQuizAttempts(topic.id).catch(() => ({ attempts: st.recentAttempts }));
      st.recentAttempts = attRes.attempts || st.recentAttempts;

      const r = st.session?.result;
      if (r) {
        showToast(
          `Đã nộp bài: ${fmtVNScore(r.score)}/10 điểm (Đúng ${r.correct_count}/${r.total_units} — ${r.accuracy_pct}%)`,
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
      <div class="card" style="margin-top:18px;">
        <h3 class="card-title" style="margin-bottom:10px;">Lịch sử các lượt làm bài đã nộp (${st.recentAttempts.length})</h3>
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
    const qs = sess.questions || { mcq: [], true_false: [], short_answer: [] };
    const ans = sess.answers || { mcq: {}, true_false: {}, short_answer: {} };
    const info = computeAnsweredState();
    const res = sess.result || null;
    const pct = info.total > 0 ? Math.round((info.answered * 100) / info.total) : 0;

    return `
      <!-- THANH ĐỒNG HỒ & ĐIỀU KHIỂN DÍNH -->
      <div class="mock-sticky-clock-bar rev-sticky-bar">
        <div class="mock-clock-metrics">
          <div class="mock-clock-item highlight">
            <span class="mock-clock-lbl">${isSubmitted ? "TRẠNG THÁI" : "THỜI GIAN CÒN LẠI"}</span>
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
            <span class="mock-clock-lbl">PHẠM VI</span>
            <span style="font-size:0.8rem;font-weight:700;color:var(--text);">${escapeHtml(sess.lesson_label)}</span>
            <span class="mock-clock-sub">${escapeHtml(MODE_LABELS[sess.quiz_type] || sess.quiz_type)}</span>
          </div>
        </div>

        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-new-review-exam" ${!isSubmitted ? "disabled" : ""} title="${!isSubmitted ? "Phải nộp bài hiện tại mới được tạo đề mới" : "Tạo một bộ đề mới không trùng lặp"}">
            ${!isSubmitted ? "🔒 LÀM ĐỀ MỚI" : "↻ LÀM ĐỀ MỚI"}
          </button>
          ${
            !isSubmitted
              ? `<button type="button" class="btn btn-primary btn-sm" id="btn-submit-review-session" ${st.submitting ? "disabled" : ""}>${st.submitting ? "Đang chấm bài..." : "NỘP BÀI & CHẤM ĐIỂM"}</button>`
              : `<button type="button" class="btn btn-soft btn-sm" id="btn-back-briefing">← Chọn dạng đề khác</button>`
          }
        </div>
      </div>

      ${
        isSubmitted && res
          ? `
        <div class="card rev-result-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:14px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                <span class="pill pill-green">${res.auto_timeout ? "Hết giờ · Tự động nộp bài" : "Đã nộp bài & Khóa kết quả"}</span>
                ${res.awarded_badge ? renderBadgePillHtml(res.awarded_badge.code) : `<span class="hb-badge-pill tier-none">Cần ≥ 5,0đ để đạt danh hiệu</span>`}
              </div>
              <h2 style="margin:0 0 4px;font-size:1.35rem;">Kết quả: <span style="color:var(--primary);">${fmtVNScore(res.score)} / 10 điểm</span></h2>
              <p style="margin:0;font-size:0.85rem;color:var(--text-secondary);">
                Đúng <strong>${res.correct_count}</strong> · Sai <strong>${res.wrong_count}</strong>${res.unanswered_count ? ` · Bỏ trống <strong>${res.unanswered_count}</strong>` : ""} / ${res.total_units} đơn vị đánh giá
                · Tỷ lệ chính xác: <strong>${res.accuracy_pct}%</strong> · Thời gian làm: <strong>${formatDuration(res.duration_seconds)}</strong>
              </p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btn-new-exam-from-res">↻ LÀM ĐỀ MỚI</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-open-honor-from-res">🏆 Bảng Vinh Danh</button>
            </div>
          </div>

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
        </div>
      `
          : ""
      }

      <div class="mock-exam-layout">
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
                        if (isSubmitted) {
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
                    isSubmitted && corrIdx !== null && corrIdx !== undefined
                      ? `<div class="explanation-box"><strong>Đáp án đúng: ${String.fromCharCode(65 + corrIdx)}.</strong> ${formatBioHtml(q.explanation || "")}</div>`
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
                      const ok = isSubmitted && uVal === s.answer;
                      return `
                      <div class="tf-row" style="${isSubmitted ? `border-color:${ok ? "#16a34a" : "#dc2626"};background:${ok ? "var(--green-soft)" : "var(--red-soft)"};` : ""}">
                        <div>
                          <strong>${escapeHtml(s.key)})</strong> ${formatBioHtml(s.text)}
                          ${
                            isSubmitted
                              ? `<div style="margin-top:4px;font-size:0.82rem;color:var(--text-secondary);"><strong>Đáp án: ${s.answer ? "Đúng" : "Sai"}</strong>${s.explanation ? ` — ${formatBioHtml(s.explanation)}` : ""}</div>`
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
                    <span style="font-size:0.78rem;color:var(--text-muted);">Không được để trống khi nộp bài</span>
                  </div>
                  ${
                    isSubmitted
                      ? `<div class="explanation-box"><strong>Đáp án chuẩn: ${formatBioHtml((q.accepted_answers || [])[0] || "")}</strong>${q.explanation ? `<br/>${formatBioHtml(q.explanation)}` : ""}</div>`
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
      st.session = null;
      render();
    });
    container.querySelector("#btn-open-honor-from-res")?.addEventListener("click", () => {
      opts.onOpenHonorBoard?.();
    });
  }

  loadInitial();
}
