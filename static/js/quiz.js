// Hệ thống Ôn tập Sinh học 12 (3.1 Trắc nghiệm 4 đáp án · 3.2 Đúng/Sai · 3.3 Trả lời ngắn)
// Thang điểm chuẩn:
// - 3.1 Trắc nghiệm 4 đáp án: 0,25 điểm / câu đúng
// - 3.2 Trắc nghiệm Đúng/Sai: 1 ý = 0,1đ · 2 ý = 0,25đ · 3 ý = 0,5đ · 4 ý = 1,0đ
// - 3.3 Trắc nghiệm trả lời ngắn: 0,25 điểm / câu đúng (giá trị số tối đa 4 ký tự: số, dấu âm -, dấu phẩy ,)

import { api, clientCache, formatDateTimeVN, formatDuration, withBase } from "./api.js";
import { resolveTopicImageUrl } from "./brand.js?v=20261129-v24";
import { escapeHtml, formatBioHtml } from "./format.js";
import { renderBadgePillHtml, showBadgeCelebrationPopup } from "./honor_board.js?v=20261129-v29";

const LEVEL_MAP = {
  nhan_biet: { label: "Nhận biết", shortLabel: "Nhận biết", fullLabel: "Nhận biết", cls: "pill-muted" },
  thong_hieu: { label: "Hiểu", shortLabel: "Hiểu", fullLabel: "Thông hiểu", cls: "pill-primary" },
  van_dung: { label: "Vận dụng", shortLabel: "Vận dụng", fullLabel: "Vận dụng", cls: "pill-amber" },
};

const LEVEL_ORDER = [
  { key: "nhan_biet", label: "Nhận biết", title: "Nhận biết", tone: "is-nb" },
  { key: "thong_hieu", label: "Hiểu", title: "Thông hiểu", tone: "is-th" },
  { key: "van_dung", label: "Vận dụng", title: "Vận dụng", tone: "is-vd" },
];

function normalizeLevelCode(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "nhan_biet" || s === "nb") return "nhan_biet";
  if (s === "van_dung" || s === "vd") return "van_dung";
  return "thong_hieu";
}

function sanitizeShortAnswerInput(raw) {
  let s = String(raw || "").replace(/\./g, ",").replace(/[^0-9,\-]/g, "");
  // Dấu âm chỉ được đứng ở đầu
  if (s.includes("-")) {
    const neg = s.startsWith("-");
    s = (neg ? "-" : "") + s.replace(/-/g, "");
  }
  // Chỉ giữ tối đa 1 dấu phẩy
  const firstComma = s.indexOf(",");
  if (firstComma >= 0) {
    s = s.slice(0, firstComma + 1) + s.slice(firstComma + 1).replace(/,/g, "");
  }
  return s.slice(0, 4);
}

function normalizeShortAnswer(str) {
  const s = String(str || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/,/g, ".")
    .replace(/%$/g, "");
  if (!s) return "";
  // Chuẩn hóa số thập phân (vd: 0.50 -> 0.5, -2.0 -> -2)
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isNaN(n)) return String(n);
  }
  return s;
}

function gradeTrueFalseProgressive(correctStatementsCount) {
  const map = { 0: 0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 };
  return map[correctStatementsCount] ?? 0;
}

function fisherYatesShuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function prepareMcqForDisplay(q, shuffleOptions = false) {
  const opts = [...(q.options || [])];
  const origIndices = opts.map((_, i) => i);
  if (!shuffleOptions || opts.length < 2) {
    return { ...q, _displayOptions: opts, _displayCorrectIdx: q.correct_index, _displayOrigIndices: origIndices };
  }
  // Không trộn nếu đáp án chứa "Cả A và B" / "Tất cả đều đúng"
  const hasRef = opts.some((o) => /(cả\s*[a-d]|tất\s*cả\s*(?:các|đều))/i.test(o));
  if (hasRef) {
    return { ...q, _displayOptions: opts, _displayCorrectIdx: q.correct_index, _displayOrigIndices: origIndices };
  }
  const indexed = fisherYatesShuffle(opts.map((text, oldIdx) => ({ text, oldIdx })));
  let newCorrect = q.correct_index;
  if (q.correct_index !== null && q.correct_index !== undefined) {
    newCorrect = indexed.findIndex((x) => x.oldIdx === q.correct_index);
  }
  return {
    ...q,
    _displayOptions: indexed.map((x) => x.text),
    _displayCorrectIdx: newCorrect,
    _displayOrigIndices: indexed.map((x) => x.oldIdx),
  };
}

function buildTableMergeLookup(rows, merges) {
  const rowCount = Array.isArray(rows) ? rows.length : 0;
  const colCount = rowCount ? Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 0))) : 0;
  const masterMap = new Map();
  const coveredSet = new Set();
  const cleanMerges = [];
  if (Array.isArray(merges)) {
    for (const m of merges) {
      if (!m || typeof m !== "object") continue;
      const r = Number(m.r);
      const c = Number(m.c);
      const rs = Math.max(1, Math.min(Number(m.rs) || 1, rowCount - r));
      const cs = Math.max(1, Math.min(Number(m.cs) || 1, colCount - c));
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rowCount || c >= colCount) continue;
      if (rs === 1 && cs === 1) continue;
      let overlaps = false;
      for (let rr = r; rr < r + rs && !overlaps; rr++) {
        for (let cc = c; cc < c + cs; cc++) {
          if (coveredSet.has(`${rr}:${cc}`) || masterMap.has(`${rr}:${cc}`)) {
            overlaps = true;
            break;
          }
        }
      }
      if (overlaps) continue;
      const item = { r, c, rs, cs };
      cleanMerges.push(item);
      masterMap.set(`${r}:${c}`, item);
      for (let rr = r; rr < r + rs; rr++) {
        for (let cc = c; cc < c + cs; cc++) {
          if (rr !== r || cc !== c) coveredSet.add(`${rr}:${cc}`);
        }
      }
    }
  }
  return { rowCount, colCount, masterMap, coveredSet, cleanMerges };
}

function renderDataTableWithMerges(rows, merges) {
  if (!Array.isArray(rows) || !rows.length) return "";
  const { colCount, masterMap, coveredSet, cleanMerges } = buildTableMergeLookup(rows, merges);
  if (!cleanMerges.length) {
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
  }
  const hasHeaderRowSpan = cleanMerges.some((m) => m.r === 0 && m.rs > 1);
  const renderRowCells = (r, rIdx, forceTh = false) => {
    const cells = [];
    for (let cIdx = 0; cIdx < colCount; cIdx++) {
      const key = `${rIdx}:${cIdx}`;
      if (coveredSet.has(key)) continue;
      const m = masterMap.get(key);
      const attrs = [];
      if (m && m.rs > 1) attrs.push(`rowspan="${m.rs}"`);
      if (m && m.cs > 1) attrs.push(`colspan="${m.cs}"`);
      const isTh = forceTh || rIdx === 0;
      const tag = isTh ? "th" : "td";
      const clsAttr = isTh && hasHeaderRowSpan ? ` class="q-tbl-hdr-cell"` : "";
      const val = Array.isArray(r) && cIdx < r.length ? r[cIdx] : "";
      cells.push(`<${tag}${clsAttr}${attrs.length ? " " + attrs.join(" ") : ""}>${formatBioHtml(val)}</${tag}>`);
    }
    return cells.join("");
  };

  if (hasHeaderRowSpan) {
    return `
      <div class="data-table-wrap" style="margin:10px 0;">
        <table class="data-table has-merged-cells">
          <tbody>
            ${rows.map((r, rIdx) => `<tr class="${rIdx === 0 ? "q-tbl-hdr-row" : ""}">${renderRowCells(r, rIdx, rIdx === 0)}</tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  return `
    <div class="data-table-wrap" style="margin:10px 0;">
      <table class="data-table has-merged-cells">
        <thead><tr>${renderRowCells(rows[0], 0, true)}</tr></thead>
        <tbody>
          ${rows.slice(1).map((r, i) => `<tr>${renderRowCells(r, i + 1, false)}</tr>`).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderQuestionMedia(q) {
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
    const mergesAll = Array.isArray(q.table_merges) ? q.table_merges : [];
    html += q.tables
      .map((rows, tIdx) => renderDataTableWithMerges(rows, mergesAll[tIdx]))
      .join("");
  }
  return html;
}

export function mountQuizSection(container, topic, user, showToast, opts = {}) {
  const canEditKeys = Boolean(opts.canEditKeys);
  const teacherBankOnly = Boolean(opts.teacherBankOnly);
  const showAdminKeys = canEditKeys && topic.can_view_review_keys !== false;
  const onTopicUpdated = opts.onTopicUpdated || (() => { });
  const review = topic.review || { mcq: [], true_false: [], short_answer: [] };
  const lessons = topic.lessons || [];

  let activeMode = "mcq";
  let lessonFilter = "all";
  let levelFilter = "all";
  let batchLimit = canEditKeys ? 50 : 20;
  let answers = { mcq: {}, true_false: {}, short_answer: {} };
  let submitted = false;
  let resultSummary = null;
  let startTime = Date.now();
  let recentAttempts = [];
  let keyEditMode = false;
  let shuffleCount = 0;
  let submittingQuiz = false;
  let filterBarCollapsed = false;
  let currentSubmissionUid = `qsub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Bộ câu hỏi đang hiển thị (được giữ cố định trong phiên làm bài và trộn mới hoàn toàn khi bấm "Làm mới câu hỏi")
  let activeLists = { mcq: [], true_false: [], short_answer: [] };

  function filterByLesson(list) {
    return lessonFilter === "all"
      ? list || []
      : (list || []).filter((q) => q.lesson_id === lessonFilter || q.lesson === lessonFilter);
  }

  function filterByLessonAndLevel(list) {
    const byLesson = filterByLesson(list);
    if (levelFilter === "all") return byLesson;
    return byLesson.filter((q) => normalizeLevelCode(q.cognitive_level) === levelFilter);
  }

  function computeLevelStatsForActiveMode() {
    let pool = [];
    if (activeMode === "mcq") pool = filterByLesson(review.mcq);
    else if (activeMode === "true_false") pool = filterByLesson(review.true_false);
    else if (activeMode === "short_answer") pool = filterByLesson(review.short_answer);
    else {
      pool = [
        ...filterByLesson(review.mcq),
        ...filterByLesson(review.true_false),
        ...filterByLesson(review.short_answer),
      ];
    }
    const counts = { nhan_biet: 0, thong_hieu: 0, van_dung: 0, total: pool.length };
    pool.forEach((q) => {
      const lv = normalizeLevelCode(q.cognitive_level);
      counts[lv] = (counts[lv] || 0) + 1;
    });
    return counts;
  }

  function buildActiveLists(shouldShuffle = false) {
    let mcqPool = filterByLessonAndLevel(review.mcq);
    let tfPool = filterByLessonAndLevel(review.true_false);
    let saPool = filterByLessonAndLevel(review.short_answer);

    if (shouldShuffle) {
      mcqPool = fisherYatesShuffle(mcqPool);
      tfPool = fisherYatesShuffle(tfPool);
      saPool = fisherYatesShuffle(saPool);
    }

    if (activeMode === "combined") {
      const mcqPick = batchLimit > 0 ? mcqPool.slice(0, Math.min(18, batchLimit)) : mcqPool;
      const tfPick = batchLimit > 0 ? tfPool.slice(0, 4) : tfPool;
      const saPick = batchLimit > 0 ? saPool.slice(0, 6) : saPool;
      activeLists = {
        mcq: mcqPick.map((q) => prepareMcqForDisplay(q, shouldShuffle && !canEditKeys)),
        true_false: tfPick,
        short_answer: saPick,
      };
    } else {
      const lim = (arr) => (batchLimit > 0 ? arr.slice(0, batchLimit) : arr);
      activeLists = {
        mcq: activeMode === "mcq" ? lim(mcqPool).map((q) => prepareMcqForDisplay(q, shouldShuffle && !canEditKeys)) : [],
        true_false: activeMode === "true_false" ? lim(tfPool) : [],
        short_answer: activeMode === "short_answer" ? lim(saPool) : [],
      };
    }
  }

  async function loadAttempts(force = false) {
    if (teacherBankOnly || user?.role === "teacher") return;
    if (!force) {
      const cached = clientCache.getAttempts(topic.id);
      if (cached) {
        recentAttempts = cached;
        renderHistoryBlock();
        return;
      }
    }
    try {
      const res = await api.myQuizAttempts(topic.id);
      recentAttempts = res.attempts || [];
      clientCache.setAttempts(topic.id, recentAttempts);
      renderHistoryBlock();
    } catch { }
  }

  function resetAttempt(newMode = activeMode, shouldShuffle = false) {
    activeMode = newMode;
    answers = { mcq: {}, true_false: {}, short_answer: {} };
    submitted = false;
    submittingQuiz = false;
    currentSubmissionUid = `qsub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    resultSummary = null;
    startTime = Date.now();
    if (shouldShuffle) shuffleCount += 1;
    buildActiveLists(shouldShuffle);
    render();
    if (shouldShuffle) {
      const count = activeLists.mcq.length + activeLists.true_false.length + activeLists.short_answer.length;
      showToast(`Đã làm mới và trộn ngẫu nhiên ${count} câu hỏi!`, "success");
    }
  }

  async function saveSingleQuestionToServer(kind, qId, patch, msg) {
    const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
    const res = await api.updateReviewQuestion(topic.id, {
      kind,
      question_id: qId,
      patch,
    });
    const updatedQ = res.question;
    if (updatedQ && Array.isArray(review[kind])) {
      const idxInRev = review[kind].findIndex((x) => String(x.id) === String(qId));
      if (idxInRev >= 0) review[kind][idxInRev] = updatedQ;
      if (levelFilter !== "all") {
        buildActiveLists(false);
      } else if (Array.isArray(activeLists[kind])) {
        const idxInAct = activeLists[kind].findIndex((x) => String(x.id) === String(qId));
        if (idxInAct >= 0) {
          activeLists[kind][idxInAct] = kind === "mcq" ? prepareMcqForDisplay(updatedQ, false) : updatedQ;
        }
      }
    }
    if (res.topic) {
      onTopicUpdated(res.topic);
    }
    clientCache.invalidateTeacherData();
    showToast(msg || res.message || "Đã lưu chỉnh sửa câu hỏi.", "success");
    render();
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
    }
    return res;
  }

  function formatShortAnswersForInput(list) {
    const raw = Array.isArray(list) ? list.filter(Boolean) : [];
    const seen = new Set();
    const out = [];
    for (const v of raw) {
      const norm = String(v).trim().replace(/\./g, ",");
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(String(v).trim());
      }
    }
    return out.join("; ");
  }

  function openQuestionEditorModal(kind, qId) {
    const q = (review[kind] || []).find((x) => String(x.id) === String(qId));
    if (!q) {
      showToast("Không tìm thấy dữ liệu câu hỏi để chỉnh sửa.", "error");
      return;
    }
    const modalRoot = document.getElementById("modal-root");
    if (!modalRoot) return;

    const kindMeta = {
      mcq: { title: "Trắc nghiệm 4 đáp án", badge: "3.1 TN" },
      true_false: { title: "Trắc nghiệm Đúng / Sai", badge: "3.2 Đ/S" },
      short_answer: { title: "Trắc nghiệm Trả lời ngắn", badge: "3.3 TLN" },
    }[kind] || { title: "Câu hỏi ôn tập", badge: "Câu hỏi" };

    const origSizes = Array.isArray(q.image_sizes) ? q.image_sizes : [];
    const draft = {
      prompt: kind === "true_false" ? String(q.stem || q.question || "") : String(q.question || ""),
      options: kind === "mcq" ? [...(q.options || ["", "", "", ""])] : [],
      correct_index: kind === "mcq" ? (q.correct_index ?? null) : null,
      statements:
        kind === "true_false"
          ? (q.statements || []).map((s, i) => ({
            key: s.key || String.fromCharCode(97 + i),
            text: String(s.text || ""),
            answer: s.answer === true ? true : s.answer === false ? false : null,
            explanation: String(s.explanation || ""),
          }))
          : [],
      acceptedText: kind === "short_answer" ? formatShortAnswersForInput(q.accepted_answers || q.accepted || []) : "",
      explanation: String(q.explanation || ""),
      cognitive_level: q.cognitive_level || "thong_hieu",
      images: (q.images || []).map((src, idx) => {
        const sz = origSizes[idx];
        return {
          src: String(src || ""),
          width: sz && sz.width ? Math.max(120, Math.min(760, Number(sz.width) || 380)) : null,
          align: sz && (sz.align === "center" || sz.align === "right") ? sz.align : "left",
        };
      }),
      tables: (q.tables || [])
        .filter((t) => Array.isArray(t) && t.length > 0)
        .map((rows) => rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : []))),
      tableMerges: (q.tables || [])
        .map((t, ti) => {
          if (!Array.isArray(t) || !t.length) return null;
          const rawM = Array.isArray(q.table_merges) && Array.isArray(q.table_merges[ti]) ? q.table_merges[ti] : [];
          return rawM
            .filter((m) => m && typeof m === "object")
            .map((m) => ({
              r: Number(m.r) || 0,
              c: Number(m.c) || 0,
              rs: Math.max(1, Number(m.rs) || 1),
              cs: Math.max(1, Number(m.cs) || 1),
            }));
        })
        .filter((x) => x !== null),
    };

    if (kind === "mcq" && draft.options.length < 2) {
      while (draft.options.length < 4) draft.options.push("");
    }
    if (kind === "true_false" && draft.statements.length === 0) {
      ["a", "b", "c", "d"].forEach((k) => draft.statements.push({ key: k, text: "", answer: null, explanation: "" }));
    }

    const BIO_SYMBOLS = ["→", "×", "°C", "5' → 3'", "3' → 5'", "≡", "μm", "Å", "±", "≥", "≤"];
    const IMG_PRESETS = [
      { label: "Mặc định", width: null },
      { label: "Nhỏ (240px)", width: 240 },
      { label: "Vừa (380px)", width: 380 },
      { label: "Lớn (520px)", width: 520 },
      { label: "Rộng (660px)", width: 660 },
    ];
    let lastFocusedEl = null;
    let saving = false;
    let uploadingImage = false;
    let imagesDirty = false;
    let tablesDirty = false;
    let showUrlBox = false;
    let showPasteTableBox = false;
    let newTblRows = 3;
    let newTblCols = 3;
    // Trạng thái chọn vùng ô để Merge / Tách ô theo từng bảng
    const tblSelections = {}; // { [tIdx]: { r1, c1, r2, c2 } }
    const tblRangePickMode = {}; // { [tIdx]: boolean }
    const tblPickAnchor = {}; // { [tIdx]: { r, c } | null }
    let dragSelState = null; // { ti, anchorR, anchorC }

    const getNormalizedRect = (ti) => {
      const sel = tblSelections[ti];
      const rows = draft.tables[ti];
      if (!sel || !rows || !rows.length) return null;
      const maxR = rows.length - 1;
      const maxC = Math.max(1, ...rows.map((r) => r.length)) - 1;
      let r1 = Math.max(0, Math.min(maxR, Math.min(sel.r1, sel.r2)));
      let r2 = Math.max(0, Math.min(maxR, Math.max(sel.r1, sel.r2)));
      let c1 = Math.max(0, Math.min(maxC, Math.min(sel.c1, sel.c2)));
      let c2 = Math.max(0, Math.min(maxC, Math.max(sel.c1, sel.c2)));
      // Tự động mở rộng vùng chọn để ôm trọn mọi ô đã gộp có giao cắt (chuẩn Excel/Word)
      const merges = draft.tableMerges[ti] || [];
      let expanded = true;
      let guard = 0;
      while (expanded && guard < 20) {
        expanded = false;
        guard += 1;
        for (const m of merges) {
          const mr2 = m.r + m.rs - 1;
          const mc2 = m.c + m.cs - 1;
          if (!(mr2 < r1 || m.r > r2 || mc2 < c1 || m.c > c2)) {
            if (m.r < r1) { r1 = m.r; expanded = true; }
            if (mr2 > r2) { r2 = mr2; expanded = true; }
            if (m.c < c1) { c1 = m.c; expanded = true; }
            if (mc2 > c2) { c2 = mc2; expanded = true; }
          }
        }
      }
      return { r1, c1, r2, c2, cellCount: (r2 - r1 + 1) * (c2 - c1 + 1) };
    };

    const sanitizeMergesAfterResize = (ti) => {
      const rows = draft.tables[ti] || [];
      const rowCount = rows.length;
      const colCount = rowCount ? Math.max(1, ...rows.map((r) => r.length)) : 0;
      const cur = draft.tableMerges[ti] || [];
      draft.tableMerges[ti] = cur
        .map((m) => {
          if (m.r >= rowCount || m.c >= colCount) return null;
          const rs = Math.max(1, Math.min(m.rs, rowCount - m.r));
          const cs = Math.max(1, Math.min(m.cs, colCount - m.c));
          if (rs === 1 && cs === 1) return null;
          return { r: m.r, c: m.c, rs, cs };
        })
        .filter(Boolean);
      delete tblSelections[ti];
      delete tblPickAnchor[ti];
    };

    const prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeModal = () => {
      document.removeEventListener("keydown", onEsc);
      document.removeEventListener("paste", onModalPaste);
      document.body.style.overflow = prevBodyOverflow;
      modalRoot.innerHTML = "";
    };
    const onEsc = (e) => {
      if (e.key === "Escape" && !saving) closeModal();
    };
    document.addEventListener("keydown", onEsc);

    const uploadImageFiles = async (fileList) => {
      const files = Array.from(fileList || []).filter((f) => f && /^image\//i.test(f.type || ""));
      if (!files.length) {
        showToast("Vui lòng chọn tệp ảnh hợp lệ (PNG, JPG, WebP, GIF).", "error");
        return;
      }
      if (draft.images.length >= 12) {
        showToast("Mỗi câu hỏi chỉ hỗ trợ tối đa 12 hình minh họa.", "error");
        return;
      }
      syncDomToDraft();
      uploadingImage = true;
      drawModal();
      let added = 0;
      try {
        for (const f of files) {
          if (draft.images.length >= 12) break;
          const upRes = await api.uploadReviewQuestionImage(topic.id, f);
          if (upRes && upRes.image_url) {
            draft.images.push({ src: upRes.image_url, width: 380, align: "center" });
            imagesDirty = true;
            added += 1;
          }
        }
        if (added > 0) {
          showToast(`Đã chèn ${added} hình minh họa. Kéo thanh kích thước để căn chỉnh phù hợp!`, "success");
        }
      } catch (err) {
        showToast(err.message || "Không thể tải ảnh lên máy chủ.", "error");
      } finally {
        uploadingImage = false;
        drawModal();
      }
    };

    const onModalPaste = (e) => {
      if (saving || uploadingImage) return;
      const activeEl = document.activeElement;
      if (activeEl && activeEl.id === "qe-paste-tbl-ta") return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const hasPlainText = Array.from(e.clipboardData?.types || []).includes("text/plain");
      const isTextField = activeEl && (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT");
      if (hasPlainText && isTextField) return;
      const imgFiles = [];
      for (const it of items) {
        if (it.kind === "file" && /^image\//i.test(it.type || "")) {
          const f = it.getAsFile();
          if (f) imgFiles.push(f);
        }
      }
      if (imgFiles.length) {
        e.preventDefault();
        uploadImageFiles(imgFiles);
      }
    };
    document.addEventListener("paste", onModalPaste);

    const syncDomToDraft = () => {
      const promptEl = modalRoot.querySelector("#qe-prompt");
      if (promptEl) draft.prompt = promptEl.value;
      const expEl = modalRoot.querySelector("#qe-explanation");
      if (expEl) draft.explanation = expEl.value;
      const lvlEl = modalRoot.querySelector("#qe-level");
      if (lvlEl) draft.cognitive_level = lvlEl.value;
      const rSel = modalRoot.querySelector("#qe-new-tbl-rows");
      if (rSel) newTblRows = Math.max(2, Math.min(12, Number(rSel.value) || 3));
      const cSel = modalRoot.querySelector("#qe-new-tbl-cols");
      if (cSel) newTblCols = Math.max(2, Math.min(8, Number(cSel.value) || 3));

      if (kind === "mcq") {
        modalRoot.querySelectorAll("[data-qe-opt-idx]").forEach((ta) => {
          draft.options[Number(ta.dataset.qeOptIdx)] = ta.value;
        });
      } else if (kind === "true_false") {
        modalRoot.querySelectorAll("[data-qe-tf-idx]").forEach((ta) => {
          const i = Number(ta.dataset.qeTfIdx);
          if (draft.statements[i]) draft.statements[i].text = ta.value;
        });
        modalRoot.querySelectorAll("[data-qe-tf-exp-idx]").forEach((inp) => {
          const i = Number(inp.dataset.qeTfExpIdx);
          if (draft.statements[i]) draft.statements[i].explanation = inp.value;
        });
      } else if (kind === "short_answer") {
        const saEl = modalRoot.querySelector("#qe-sa-input");
        if (saEl) draft.acceptedText = saEl.value;
      }

      modalRoot.querySelectorAll("[data-qe-tbl-cell]").forEach((inp) => {
        const ti = Number(inp.dataset.qeTbl);
        const ri = Number(inp.dataset.qeR);
        const ci = Number(inp.dataset.qeC);
        if (draft.tables[ti] && draft.tables[ti][ri] && ci < draft.tables[ti][ri].length) {
          if (draft.tables[ti][ri][ci] !== inp.value) {
            draft.tables[ti][ri][ci] = inp.value;
            tablesDirty = true;
          }
        }
      });
    };

    const renderMediaEditorsSection = () => `
      <!-- CHÈN HÌNH MINH HỌA & CHỈNH KÍCH THƯỚC -->
      <div class="qe-media-box">
        <div class="qe-media-head">
          <div>
            <strong class="qe-media-title">🖼 Hình minh họa câu hỏi (${draft.images.length})</strong>
            <span class="qe-media-hint">Tải ảnh từ máy, dán trực tiếp bằng <code>Ctrl/Cmd + V</code> hoặc chèn link ảnh</span>
          </div>
          <div class="qe-media-actions">
            <input type="file" id="qe-img-file-input" accept="image/png,image/jpeg,image/webp,image/gif" multiple style="display:none;" />
            <button type="button" class="btn btn-soft btn-sm" id="qe-img-upload-btn" ${uploadingImage ? "disabled" : ""}>
              ${uploadingImage ? "Đang tải ảnh..." : "+ Tải ảnh từ máy"}
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="qe-img-url-toggle">
              ${showUrlBox ? "Đóng nhập URL" : "+ Chèn từ URL"}
            </button>
          </div>
        </div>

        ${showUrlBox
          ? `
            <div class="qe-inline-bar">
              <input type="text" id="qe-img-url-input" class="form-control form-control-sm" placeholder="Dán đường dẫn ảnh (https://... hoặc /uploads/...)" />
              <button type="button" class="btn btn-primary btn-sm" id="qe-img-url-add">Thêm ảnh</button>
            </div>
          `
          : ""
        }

        ${draft.images.length
          ? `
            <div class="qe-img-list">
              ${draft.images
                .map((img, idx) => {
                  const sliderVal = img.width || 380;
                  const alignStyle =
                    img.align === "center"
                      ? "margin:0 auto;"
                      : img.align === "right"
                      ? "margin:0 0 0 auto;"
                      : "margin:0;";
                  return `
                    <div class="qe-img-card" data-qe-img-card="${idx}">
                      <div class="qe-img-card-top">
                        <span class="pill pill-muted">Hình ${idx + 1}</span>
                        <div class="qe-size-presets" role="group" aria-label="Chọn nhanh kích thước ảnh">
                          ${IMG_PRESETS.map((p) => {
                            const active = (p.width === null && img.width === null) || (p.width !== null && img.width === p.width);
                            return `<button type="button" class="qe-preset-btn ${active ? "active" : ""}" data-qe-img-preset="${idx}" data-qe-w="${p.width === null ? "" : p.width}">${p.label}</button>`;
                          }).join("")}
                        </div>
                        <div class="qe-img-card-ops">
                          ${draft.images.length > 1 && idx > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-qe-img-move="${idx}" data-qe-dir="-1" title="Đưa lên">↑</button>` : ""}
                          ${draft.images.length > 1 && idx < draft.images.length - 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-qe-img-move="${idx}" data-qe-dir="1" title="Đưa xuống">↓</button>` : ""}
                          <button type="button" class="q-delete-btn" data-qe-img-del="${idx}" title="Xoá hình này">✕ Xoá ảnh</button>
                        </div>
                      </div>

                      <div class="qe-img-controls-row">
                        <label class="qe-slider-wrap">
                          <span>Chiều rộng:</span>
                          <input type="range" min="140" max="720" step="10" value="${sliderVal}" data-qe-img-slider="${idx}" />
                          <strong data-qe-img-readout="${idx}">${img.width ? `${img.width} px` : "Mặc định"}</strong>
                        </label>
                        <div class="qe-align-group" role="group" aria-label="Căn lề hình ảnh">
                          <button type="button" class="qe-align-btn ${img.align === "left" ? "active" : ""}" data-qe-img-align="${idx}" data-qe-align="left">Căn trái</button>
                          <button type="button" class="qe-align-btn ${img.align === "center" ? "active" : ""}" data-qe-img-align="${idx}" data-qe-align="center">Căn giữa</button>
                          <button type="button" class="qe-align-btn ${img.align === "right" ? "active" : ""}" data-qe-img-align="${idx}" data-qe-align="right">Căn phải</button>
                        </div>
                      </div>

                      <div class="qe-img-preview-stage">
                        <figure class="lesson-hero-figure qe-img-preview-fig" data-qe-img-fig="${idx}" style="${alignStyle}${img.width ? `width:${img.width}px;max-width:100%;` : "max-width:440px;"}">
                          <img src="${withBase(img.src)}" alt="Xem trước hình ${idx + 1}" style="width:100%;height:auto;${img.width ? "max-height:none;" : "max-height:280px;"}" />
                        </figure>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          `
          : `<div class="qe-media-empty">Câu hỏi này hiện chưa có hình minh họa. Nhấn <strong>+ Tải ảnh từ máy</strong> hoặc dán ảnh trực tiếp bằng <strong>Ctrl/Cmd + V</strong>.</div>`
        }
      </div>

      <!-- CHÈN & CHỈNH SỬA BẢNG (TABLE) -->
      <div class="qe-media-box">
        <div class="qe-media-head">
          <div>
            <strong class="qe-media-title">⊞ Bảng số liệu / Bảng so sánh (${draft.tables.length})</strong>
            <span class="qe-media-hint">Hàng đầu tiên là hàng tiêu đề; hỗ trợ dán bảng trực tiếp từ Excel / Word</span>
          </div>
          <div class="qe-media-actions">
            <label class="qe-dim-pick">
              <span>Dòng</span>
              <input type="number" id="qe-new-tbl-rows" class="form-control form-control-sm" min="2" max="12" value="${newTblRows}" />
            </label>
            <label class="qe-dim-pick">
              <span>Cột</span>
              <input type="number" id="qe-new-tbl-cols" class="form-control form-control-sm" min="2" max="8" value="${newTblCols}" />
            </label>
            <button type="button" class="btn btn-soft btn-sm" id="qe-add-table-btn">+ Chèn bảng mới</button>
            <button type="button" class="btn btn-secondary btn-sm" id="qe-paste-tbl-toggle">
              ${showPasteTableBox ? "Đóng dán bảng" : "📋 Dán từ Excel/Word"}
            </button>
          </div>
        </div>

        ${showPasteTableBox
          ? `
            <div class="qe-paste-tbl-box">
              <textarea id="qe-paste-tbl-ta" class="form-control q-editor-ta" rows="4" placeholder="Copy bảng từ Excel hoặc Word rồi dán (Ctrl/Cmd+V) vào đây — mỗi dòng là 1 hàng, các cột cách nhau bằng Tab hoặc dấu | ..."></textarea>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
                <button type="button" class="btn btn-secondary btn-sm" id="qe-paste-tbl-cancel">Huỷ</button>
                <button type="button" class="btn btn-primary btn-sm" id="qe-paste-tbl-apply">Tạo bảng từ dữ liệu dán</button>
              </div>
            </div>
          `
          : ""
        }

        ${draft.tables.length
          ? `
            <div class="qe-tbl-list">
              ${draft.tables
                .map((rows, tIdx) => {
                  const colCount = Math.max(1, ...rows.map((r) => r.length));
                  const merges = draft.tableMerges[tIdx] || [];
                  const { masterMap, coveredSet, cleanMerges } = buildTableMergeLookup(rows, merges);
                  const rect = getNormalizedRect(tIdx);
                  const hasIntersectingMerge = rect
                    ? cleanMerges.some((m) => !(m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2))
                    : false;
                  const isExactSingleMerged =
                    rect &&
                    cleanMerges.some(
                      (m) => m.r === rect.r1 && m.c === rect.c1 && m.r + m.rs - 1 === rect.r2 && m.c + m.cs - 1 === rect.c2
                    );
                  const canMerge = Boolean(rect && rect.cellCount >= 2 && !isExactSingleMerged);
                  const canUnmerge = Boolean(hasIntersectingMerge);
                  const pickOn = Boolean(tblRangePickMode[tIdx]);
                  const selSummary = rect
                    ? `Đang chọn: Dòng ${rect.r1 + 1}${rect.r2 > rect.r1 ? `–${rect.r2 + 1}` : ""}, Cột ${rect.c1 + 1}${rect.c2 > rect.c1 ? `–${rect.c2 + 1}` : ""} (${rect.cellCount} ô)`
                    : pickOn
                    ? "Bấm ô đầu rồi bấm ô cuối để khoanh vùng cần gộp"
                    : "Kéo chuột qua các ô, giữ Shift + Click, hoặc bật 'Chọn vùng gộp'";

                  return `
                    <div class="qe-tbl-card">
                      <div class="qe-tbl-card-head">
                        <span class="pill pill-primary">Bảng ${tIdx + 1} · ${rows.length} dòng × ${colCount} cột${cleanMerges.length ? ` · ${cleanMerges.length} vùng gộp` : ""}</span>
                        <div class="qe-tbl-ops">
                          <button type="button" class="btn btn-secondary btn-sm" data-qe-tbl-act="add-row" data-qe-tbl="${tIdx}">+ Dòng</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-qe-tbl-act="add-col" data-qe-tbl="${tIdx}">+ Cột</button>
                          ${rows.length > 2 ? `<button type="button" class="btn btn-ghost btn-sm" data-qe-tbl-act="del-row" data-qe-tbl="${tIdx}">− Dòng</button>` : ""}
                          ${colCount > 2 ? `<button type="button" class="btn btn-ghost btn-sm" data-qe-tbl-act="del-col" data-qe-tbl="${tIdx}">− Cột</button>` : ""}
                          <button type="button" class="q-delete-btn" data-qe-tbl-act="del-tbl" data-qe-tbl="${tIdx}">✕ Xoá bảng</button>
                        </div>
                      </div>
                      <div class="qe-tbl-merge-bar">
                        <span class="qe-tbl-merge-hint">${escapeHtml(selSummary)}</span>
                        <div class="qe-tbl-merge-btns">
                          <button type="button" class="btn btn-sm ${pickOn ? "btn-primary" : "btn-secondary"}" data-qe-tbl-act="toggle-pick" data-qe-tbl="${tIdx}" title="Bật chế độ bấm ô đầu và ô cuối để chọn vùng gộp">
                            ${pickOn ? "✓ Đang chọn vùng..." : "⬚ Chọn vùng gộp"}
                          </button>
                          <button type="button" class="btn btn-sm ${canMerge ? "btn-primary" : "btn-secondary"}" data-qe-tbl-act="merge-cells" data-qe-tbl="${tIdx}" ${canMerge ? "" : "disabled"} title="Gộp các ô đang chọn thành 1 ô (ngang / dọc / khối)">
                            ⊞ Gộp ô (Merge)
                          </button>
                          <button type="button" class="btn btn-sm btn-secondary" data-qe-tbl-act="unmerge-cells" data-qe-tbl="${tIdx}" ${canUnmerge ? "" : "disabled"} title="Tách ô đã gộp về các ô riêng lẻ">
                            ⊟ Tách ô
                          </button>
                        </div>
                      </div>
                      <div class="qe-tbl-scroll">
                        <table class="qe-tbl-grid ${pickOn ? "is-pick-mode" : ""}" data-qe-grid="${tIdx}">
                          <tbody>
                            ${rows
                              .map((r, rIdx) => {
                                const tds = [];
                                for (let cIdx = 0; cIdx < colCount; cIdx++) {
                                  const key = `${rIdx}:${cIdx}`;
                                  if (coveredSet.has(key)) continue;
                                  const m = masterMap.get(key);
                                  const rs = m ? m.rs : 1;
                                  const cs = m ? m.cs : 1;
                                  const isSel = Boolean(
                                    rect &&
                                      !(rIdx + rs - 1 < rect.r1 || rIdx > rect.r2 || cIdx + cs - 1 < rect.c1 || cIdx > rect.c2)
                                  );
                                  const val = r[cIdx] ?? "";
                                  const spanAttrs = `${rs > 1 ? ` rowspan="${rs}"` : ""}${cs > 1 ? ` colspan="${cs}"` : ""}`;
                                  tds.push(`
                                    <td${spanAttrs}
                                        class="${m ? "is-merged-cell" : ""}${isSel ? " is-merge-sel" : ""}"
                                        data-qe-td="1"
                                        data-qe-tbl="${tIdx}"
                                        data-qe-r="${rIdx}"
                                        data-qe-c="${cIdx}">
                                      <div class="qe-tbl-cell-wrap">
                                        <input type="text"
                                               class="qe-tbl-cell-inp ${rIdx === 0 ? "is-hdr" : ""}"
                                               data-qe-tbl-cell="1"
                                               data-qe-tbl="${tIdx}"
                                               data-qe-r="${rIdx}"
                                               data-qe-c="${cIdx}"
                                               value="${escapeHtml(val)}"
                                               placeholder="${rIdx === 0 ? `Tiêu đề ${cIdx + 1}` : "..."}" />
                                        ${m ? `<span class="qe-merge-badge" title="Ô đã gộp ${rs} dòng × ${cs} cột">${rs}×${cs}</span>` : ""}
                                      </div>
                                    </td>
                                  `);
                                }
                                return `<tr class="${rIdx === 0 ? "is-header-row" : ""}">${tds.join("")}</tr>`;
                              })
                              .join("")}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          `
          : `<div class="qe-media-empty">Câu hỏi này hiện chưa có bảng dữ liệu. Chọn số dòng × cột rồi nhấn <strong>+ Chèn bảng mới</strong>.</div>`
        }
      </div>
    `;

    const renderAnswerSection = () => {
      if (kind === "mcq") {
        return `
          <div class="form-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
              <label style="margin:0;">Các phương án trả lời &amp; Chọn đáp án đúng</label>
              ${draft.options.length < 6
            ? `<button type="button" class="btn btn-soft btn-sm" id="qe-add-opt">+ Thêm phương án</button>`
            : ""
          }
            </div>
            <div class="q-editor-list">
              ${draft.options
            .map((optTxt, i) => {
              const letter = String.fromCharCode(65 + i);
              const isCorr = draft.correct_index === i;
              return `
                    <div class="q-editor-opt-row ${isCorr ? "is-correct" : ""}">
                      <button type="button" class="q-editor-key-pick ${isCorr ? "active" : ""}" data-qe-pick-corr="${i}" title="Đặt phương án ${letter} là đáp án đúng">
                        <span>${letter}</span>
                        <small>${isCorr ? "Đúng" : "Chọn"}</small>
                      </button>
                      <textarea class="form-control q-editor-ta" rows="2" data-qe-opt-idx="${i}" placeholder="Nhập nội dung phương án ${letter}...">${escapeHtml(optTxt)}</textarea>
                      ${draft.options.length > 2
                  ? `<button type="button" class="btn btn-ghost btn-sm q-editor-del" data-qe-del-opt="${i}" title="Xoá phương án ${letter}">✕</button>`
                  : ""
                }
                    </div>
                  `;
            })
            .join("")}
            </div>
          </div>
        `;
      }

      if (kind === "true_false") {
        return `
          <div class="form-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
              <label style="margin:0;">Các phát biểu (a, b, c, d) &amp; Đáp án Đúng/Sai</label>
              ${draft.statements.length < 6
            ? `<button type="button" class="btn btn-soft btn-sm" id="qe-add-tf">+ Thêm phát biểu</button>`
            : ""
          }
            </div>
            <div class="q-editor-list">
              ${draft.statements
            .map(
              (st, i) => `
                  <div class="q-editor-tf-row">
                    <div class="q-editor-tf-top">
                      <span class="q-editor-tf-letter">${escapeHtml(st.key)})</span>
                      <div class="q-editor-tf-btns">
                        <button type="button" class="btn btn-sm ${st.answer === true ? "btn-primary" : "btn-secondary"}" data-qe-tf-ans="${i}" data-qe-tf-val="true">Đúng</button>
                        <button type="button" class="btn btn-sm ${st.answer === false ? "btn-danger" : "btn-secondary"}" data-qe-tf-ans="${i}" data-qe-tf-val="false">Sai</button>
                      </div>
                      ${draft.statements.length > 1
                  ? `<button type="button" class="btn btn-ghost btn-sm q-editor-del" data-qe-del-tf="${i}" title="Xoá ý ${escapeHtml(st.key)}">✕</button>`
                  : ""
                }
                    </div>
                    <textarea class="form-control q-editor-ta" rows="2" data-qe-tf-idx="${i}" placeholder="Nhập nội dung phát biểu ${escapeHtml(st.key)})...">${escapeHtml(st.text)}</textarea>
                    <input type="text" class="form-control form-control-sm" data-qe-tf-exp-idx="${i}" value="${escapeHtml(st.explanation)}" placeholder="Giải thích ngắn cho ý ${escapeHtml(st.key)}) (không bắt buộc)..." />
                  </div>
                `
            )
            .join("")}
            </div>
          </div>
        `;
      }

      return `
        <div class="form-group">
          <label for="qe-sa-input">Đáp án chuẩn (Trả lời ngắn)</label>
          <input type="text" id="qe-sa-input" class="form-control" style="font-weight:700;font-size:1rem;"
                 value="${escapeHtml(draft.acceptedText)}" placeholder="VD: 12,5 hoặc 4 (nhiều đáp án cách nhau bằng dấu ;)" />
          <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
            Hệ thống tự động chấp nhận cả dấu phẩy (<code>,</code>) và dấu chấm (<code>.</code>) cho số thập phân.
          </div>
        </div>
      `;
    };

    const drawModal = () => {
      modalRoot.innerHTML = `
        <div class="modal-backdrop open" id="qe-backdrop" style="z-index:2100;">
          <div class="modal-dialog q-editor-modal" role="dialog" aria-modal="true" aria-labelledby="qe-title">
            <div class="modal-header">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="pill pill-primary">${kindMeta.badge}</span>
                  ${q.lesson ? `<span class="pill pill-muted">Bài ${escapeHtml(q.lesson)}</span>` : ""}
                  <span style="font-size:0.78rem;color:var(--text-muted);">ID: ${escapeHtml(q.id)}</span>
                </div>
                <h3 id="qe-title" style="margin:6px 0 0;font-size:1.06rem;">Chỉnh sửa nội dung &amp; đáp án — ${kindMeta.title}</h3>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="qe-close-btn">Đóng ✕</button>
            </div>

            <div class="modal-body" style="display:flex;flex-direction:column;gap:14px;">
              <div class="q-editor-symbol-bar">
                <span style="font-size:0.76rem;font-weight:700;color:var(--text-muted);">Chèn nhanh ký hiệu:</span>
                ${BIO_SYMBOLS.map((sym) => `<button type="button" class="q-sym-chip" data-qe-sym="${escapeHtml(sym)}">${escapeHtml(sym)}</button>`).join("")}
              </div>

              <div class="form-group" style="margin:0;">
                <label for="qe-prompt">Lệnh hỏi / Nội dung câu hỏi</label>
                <textarea id="qe-prompt" class="form-control q-editor-ta" rows="4" placeholder="Nhập nội dung lệnh hỏi câu hỏi...">${escapeHtml(draft.prompt)}</textarea>
                <div class="q-editor-preview">
                  <div class="q-editor-preview-lbl">Xem trước hiển thị:</div>
                  <div id="qe-prompt-preview">${formatBioHtml(draft.prompt)}</div>
                </div>
              </div>

              ${renderMediaEditorsSection()}

              ${renderAnswerSection()}

              <div style="display:grid;grid-template-columns:minmax(180px, 240px) 1fr;gap:12px;align-items:start;" class="q-editor-meta-grid">
                <div class="form-group" style="margin:0;">
                  <label for="qe-level">Mức độ nhận thức</label>
                  <select id="qe-level" class="form-control">
                    <option value="nhan_biet" ${draft.cognitive_level === "nhan_biet" ? "selected" : ""}>Nhận biết</option>
                    <option value="thong_hieu" ${draft.cognitive_level === "thong_hieu" ? "selected" : ""}>Hiểu</option>
                    <option value="van_dung" ${draft.cognitive_level === "van_dung" ? "selected" : ""}>Vận dụng</option>
                  </select>
                </div>
                <div class="form-group" style="margin:0;">
                  <label for="qe-explanation">Lời giải / giải thích chi tiết (hiện sau khi nộp bài)</label>
                  <textarea id="qe-explanation" class="form-control q-editor-ta" rows="2" placeholder="Nhập hướng dẫn giải hoặc ghi chú đáp án (không bắt buộc)...">${escapeHtml(draft.explanation)}</textarea>
                </div>
              </div>
            </div>

            <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:10px;padding:14px 20px;border-top:1px solid var(--border);background:var(--surface-muted,#f8fafc);">
              <button type="button" class="btn btn-secondary" id="qe-cancel-btn">Huỷ</button>
              <button type="button" class="btn btn-primary" id="qe-save-btn">${saving ? "Đang lưu..." : "Lưu thay đổi"}</button>
            </div>
          </div>
        </div>
      `;

      modalRoot.querySelectorAll("textarea, input[type='text']").forEach((el) => {
        el.addEventListener("focus", () => {
          lastFocusedEl = el;
        });
      });

      const promptTa = modalRoot.querySelector("#qe-prompt");
      const previewBox = modalRoot.querySelector("#qe-prompt-preview");
      if (promptTa) {
        lastFocusedEl = promptTa;
        promptTa.addEventListener("input", () => {
          draft.prompt = promptTa.value;
          if (previewBox) previewBox.innerHTML = formatBioHtml(draft.prompt);
        });
      }

      modalRoot.querySelectorAll("[data-qe-sym]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sym = btn.dataset.qeSym || "";
          const target = lastFocusedEl && modalRoot.contains(lastFocusedEl) ? lastFocusedEl : modalRoot.querySelector("#qe-prompt");
          if (!target) return;
          const start = target.selectionStart ?? target.value.length;
          const end = target.selectionEnd ?? target.value.length;
          target.value = target.value.slice(0, start) + sym + target.value.slice(end);
          target.focus();
          const pos = start + sym.length;
          try {
            target.setSelectionRange(pos, pos);
          } catch {}
          target.dispatchEvent(new Event("input", { bubbles: true }));
        });
      });

      modalRoot.querySelector("#qe-close-btn")?.addEventListener("click", () => !saving && closeModal());
      modalRoot.querySelector("#qe-cancel-btn")?.addEventListener("click", () => !saving && closeModal());
      modalRoot.querySelector("#qe-backdrop")?.addEventListener("click", (e) => {
        if (e.target.id === "qe-backdrop" && !saving) closeModal();
      });

      // --- Sự kiện chèn hình & chỉnh kích thước ---
      modalRoot.querySelector("#qe-img-upload-btn")?.addEventListener("click", () => {
        modalRoot.querySelector("#qe-img-file-input")?.click();
      });
      modalRoot.querySelector("#qe-img-file-input")?.addEventListener("change", (e) => {
        if (e.target.files && e.target.files.length) {
          uploadImageFiles(e.target.files);
        }
      });
      modalRoot.querySelector("#qe-img-url-toggle")?.addEventListener("click", () => {
        syncDomToDraft();
        showUrlBox = !showUrlBox;
        drawModal();
        if (showUrlBox) modalRoot.querySelector("#qe-img-url-input")?.focus();
      });
      modalRoot.querySelector("#qe-img-url-add")?.addEventListener("click", () => {
        const urlInp = modalRoot.querySelector("#qe-img-url-input");
        const val = String(urlInp?.value || "").trim();
        if (!val) {
          showToast("Vui lòng nhập đường dẫn hình ảnh.", "error");
          return;
        }
        if (!/^(https?:\/\/|\/uploads\/|uploads\/|\/assets\/|assets\/|\/brand\/|brand\/|data:image\/)/i.test(val)) {
          showToast("Đường dẫn ảnh phải bắt đầu bằng https://, http:// hoặc /uploads/...", "error");
          return;
        }
        if (draft.images.length >= 12) {
          showToast("Mỗi câu hỏi chỉ hỗ trợ tối đa 12 hình minh họa.", "error");
          return;
        }
        syncDomToDraft();
        draft.images.push({ src: val, width: 380, align: "center" });
        imagesDirty = true;
        showUrlBox = false;
        drawModal();
        showToast("Đã thêm hình từ URL!", "success");
      });

      modalRoot.querySelectorAll("[data-qe-img-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDomToDraft();
          const idx = Number(btn.dataset.qeImgPreset);
          const rawW = btn.dataset.qeW;
          if (!draft.images[idx]) return;
          draft.images[idx].width = rawW === "" ? null : Math.max(120, Math.min(760, Number(rawW) || 380));
          imagesDirty = true;
          drawModal();
        });
      });

      modalRoot.querySelectorAll("[data-qe-img-slider]").forEach((slider) => {
        slider.addEventListener("input", () => {
          const idx = Number(slider.dataset.qeImgSlider);
          const w = Math.max(120, Math.min(760, Number(slider.value) || 380));
          if (!draft.images[idx]) return;
          draft.images[idx].width = w;
          imagesDirty = true;
          const readout = modalRoot.querySelector(`[data-qe-img-readout="${idx}"]`);
          if (readout) readout.textContent = `${w} px`;
          const fig = modalRoot.querySelector(`[data-qe-img-fig="${idx}"]`);
          if (fig) {
            fig.style.width = `${w}px`;
            fig.style.maxWidth = "100%";
            const im = fig.querySelector("img");
            if (im) im.style.maxHeight = "none";
          }
          modalRoot.querySelectorAll(`[data-qe-img-preset="${idx}"]`).forEach((pb) => {
            pb.classList.toggle("active", pb.dataset.qeW !== "" && Number(pb.dataset.qeW) === w);
          });
        });
      });

      modalRoot.querySelectorAll("[data-qe-img-align]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDomToDraft();
          const idx = Number(btn.dataset.qeImgAlign);
          const align = btn.dataset.qeAlign || "left";
          if (!draft.images[idx]) return;
          draft.images[idx].align = align;
          if (!draft.images[idx].width) draft.images[idx].width = 380;
          imagesDirty = true;
          drawModal();
        });
      });

      modalRoot.querySelectorAll("[data-qe-img-move]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDomToDraft();
          const idx = Number(btn.dataset.qeImgMove);
          const dir = Number(btn.dataset.qeDir);
          const target = idx + dir;
          if (target < 0 || target >= draft.images.length) return;
          const tmp = draft.images[idx];
          draft.images[idx] = draft.images[target];
          draft.images[target] = tmp;
          imagesDirty = true;
          drawModal();
        });
      });

      modalRoot.querySelectorAll("[data-qe-img-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDomToDraft();
          const idx = Number(btn.dataset.qeImgDel);
          draft.images.splice(idx, 1);
          imagesDirty = true;
          drawModal();
        });
      });

      // --- Sự kiện chèn & chỉnh sửa bảng (Table) ---
      modalRoot.querySelector("#qe-add-table-btn")?.addEventListener("click", () => {
        if (draft.tables.length >= 8) {
          showToast("Mỗi câu hỏi hỗ trợ tối đa 8 bảng dữ liệu.", "error");
          return;
        }
        syncDomToDraft();
        const rows = [];
        for (let r = 0; r < newTblRows; r++) {
          const row = [];
          for (let c = 0; c < newTblCols; c++) {
            row.push(r === 0 ? `Cột ${c + 1}` : "");
          }
          rows.push(row);
        }
        draft.tables.push(rows);
        draft.tableMerges.push([]);
        tablesDirty = true;
        drawModal();
      });

      modalRoot.querySelector("#qe-paste-tbl-toggle")?.addEventListener("click", () => {
        syncDomToDraft();
        showPasteTableBox = !showPasteTableBox;
        drawModal();
        if (showPasteTableBox) modalRoot.querySelector("#qe-paste-tbl-ta")?.focus();
      });
      modalRoot.querySelector("#qe-paste-tbl-cancel")?.addEventListener("click", () => {
        syncDomToDraft();
        showPasteTableBox = false;
        drawModal();
      });
      modalRoot.querySelector("#qe-paste-tbl-apply")?.addEventListener("click", () => {
        const raw = String(modalRoot.querySelector("#qe-paste-tbl-ta")?.value || "").trim();
        if (!raw) {
          showToast("Vui lòng dán dữ liệu bảng từ Excel hoặc Word trước.", "error");
          return;
        }
        if (draft.tables.length >= 8) {
          showToast("Mỗi câu hỏi hỗ trợ tối đa 8 bảng dữ liệu.", "error");
          return;
        }
        const lines = raw.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
        const parsed = lines.map((line) => {
          if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
          if (line.includes("|")) {
            return line
              .replace(/^\|/, "")
              .replace(/\|$/, "")
              .split("|")
              .map((c) => c.trim());
          }
          return line.split(/\s{2,}/).map((c) => c.trim());
        });
        const maxCols = Math.min(12, Math.max(1, ...parsed.map((r) => r.length)));
        if (parsed.length < 1 || maxCols < 1) {
          showToast("Không nhận diện được cột/dòng hợp lệ từ dữ liệu dán.", "error");
          return;
        }
        const normalized = parsed.slice(0, 30).map((r) => {
          const slice = r.slice(0, maxCols);
          while (slice.length < maxCols) slice.push("");
          return slice;
        });
        syncDomToDraft();
        draft.tables.push(normalized);
        draft.tableMerges.push([]);
        tablesDirty = true;
        showPasteTableBox = false;
        drawModal();
        showToast(`Đã tạo bảng ${normalized.length} dòng × ${maxCols} cột!`, "success");
      });

      // --- Chọn vùng ô (Shift+Click, Kéo chuột, hoặc Chế độ 'Chọn vùng gộp') ---
      const paintSelectionLive = (ti) => {
        const gridEl = modalRoot.querySelector(`[data-qe-grid="${ti}"]`);
        if (!gridEl) return;
        const rect = getNormalizedRect(ti);
        const rows = draft.tables[ti] || [];
        const { masterMap } = buildTableMergeLookup(rows, draft.tableMerges[ti] || []);
        gridEl.querySelectorAll("[data-qe-td]").forEach((td) => {
          const r = Number(td.dataset.qeR);
          const c = Number(td.dataset.qeC);
          const m = masterMap.get(`${r}:${c}`);
          const rs = m ? m.rs : 1;
          const cs = m ? m.cs : 1;
          const isSel = Boolean(
            rect && !(r + rs - 1 < rect.r1 || r > rect.r2 || c + cs - 1 < rect.c1 || c > rect.c2)
          );
          td.classList.toggle("is-merge-sel", isSel);
        });
      };

      modalRoot.querySelectorAll("[data-qe-td]").forEach((td) => {
        const ti = Number(td.dataset.qeTbl);
        const ri = Number(td.dataset.qeR);
        const ci = Number(td.dataset.qeC);

        td.addEventListener("mousedown", (ev) => {
          if (ev.button !== 0) return;
          if (tblRangePickMode[ti]) {
            ev.preventDefault();
            syncDomToDraft();
            const anc = tblPickAnchor[ti];
            if (!anc) {
              tblPickAnchor[ti] = { r: ri, c: ci };
              tblSelections[ti] = { r1: ri, c1: ci, r2: ri, c2: ci };
            } else {
              tblSelections[ti] = { r1: anc.r, c1: anc.c, r2: ri, c2: ci };
              tblPickAnchor[ti] = null;
              tblRangePickMode[ti] = false;
            }
            drawModal();
            return;
          }
          if (ev.shiftKey && tblSelections[ti]) {
            ev.preventDefault();
            syncDomToDraft();
            tblSelections[ti] = {
              r1: tblSelections[ti].r1,
              c1: tblSelections[ti].c1,
              r2: ri,
              c2: ci,
            };
            drawModal();
            return;
          }
          dragSelState = { ti, anchorR: ri, anchorC: ci, moved: false };
          tblSelections[ti] = { r1: ri, c1: ci, r2: ri, c2: ci };
          paintSelectionLive(ti);
        });

        td.addEventListener("mouseenter", () => {
          if (!dragSelState || dragSelState.ti !== ti) return;
          if (ri !== dragSelState.anchorR || ci !== dragSelState.anchorC) {
            dragSelState.moved = true;
            try {
              window.getSelection?.()?.removeAllRanges?.();
            } catch {}
          }
          tblSelections[ti] = {
            r1: dragSelState.anchorR,
            c1: dragSelState.anchorC,
            r2: ri,
            c2: ci,
          };
          paintSelectionLive(ti);
        });
      });

      const onDocMouseUp = () => {
        if (!dragSelState) return;
        const stDrag = dragSelState;
        dragSelState = null;
        if (stDrag.moved) {
          syncDomToDraft();
          drawModal();
        } else {
          // Cập nhật nút Gộp/Tách & dòng trạng thái nếu người dùng chỉ bấm chọn 1 ô
          const ti = stDrag.ti;
          const rect = getNormalizedRect(ti);
          const merges = draft.tableMerges[ti] || [];
          const hitMerged =
            rect &&
            merges.some((m) => !(m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2));
          const unmergeBtn = modalRoot.querySelector(`[data-qe-tbl-act="unmerge-cells"][data-qe-tbl="${ti}"]`);
          const mergeBtn = modalRoot.querySelector(`[data-qe-tbl-act="merge-cells"][data-qe-tbl="${ti}"]`);
          if (unmergeBtn) unmergeBtn.disabled = !hitMerged;
          if (mergeBtn) {
            mergeBtn.disabled = true;
            mergeBtn.classList.remove("btn-primary");
            mergeBtn.classList.add("btn-secondary");
          }
          const cardEl = modalRoot.querySelector(`[data-qe-grid="${ti}"]`)?.closest(".qe-tbl-card");
          const hintEl = cardEl?.querySelector(".qe-tbl-merge-hint");
          if (hintEl && rect) {
            hintEl.textContent = `Đang chọn: Dòng ${rect.r1 + 1}${rect.r2 > rect.r1 ? `–${rect.r2 + 1}` : ""}, Cột ${rect.c1 + 1}${rect.c2 > rect.c1 ? `–${rect.c2 + 1}` : ""} (${rect.cellCount} ô)`;
          }
        }
      };
      modalRoot.querySelector("#qe-backdrop")?.addEventListener("mouseup", onDocMouseUp);

      modalRoot.querySelectorAll("[data-qe-tbl-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDomToDraft();
          const act = btn.dataset.qeTblAct;
          const ti = Number(btn.dataset.qeTbl);
          const tbl = draft.tables[ti];
          if (!tbl) return;
          if (!Array.isArray(draft.tableMerges[ti])) draft.tableMerges[ti] = [];
          const cols = Math.max(1, ...tbl.map((r) => r.length));
          if (act === "toggle-pick") {
            tblRangePickMode[ti] = !tblRangePickMode[ti];
            tblPickAnchor[ti] = null;
            if (!tblRangePickMode[ti]) delete tblSelections[ti];
            drawModal();
            return;
          } else if (act === "merge-cells") {
            const rect = getNormalizedRect(ti);
            if (!rect || rect.cellCount < 2) {
              showToast("Hãy chọn ít nhất 2 ô liền kề để gộp (kéo chuột, giữ Shift+Click, hoặc bấm 'Chọn vùng gộp').", "info");
              return;
            }
            // Gộp nội dung không trống của các ô trong vùng vào ô đầu tiên (trên cùng bên trái)
            const parts = [];
            for (let rr = rect.r1; rr <= rect.r2; rr++) {
              for (let cc = rect.c1; cc <= rect.c2; cc++) {
                const v = String(tbl[rr]?.[cc] ?? "").trim();
                if (v) parts.push(v);
                if (rr !== rect.r1 || cc !== rect.c1) {
                  if (tbl[rr]) tbl[rr][cc] = "";
                }
              }
            }
            tbl[rect.r1][rect.c1] = parts.join(" ");
            // Loại bỏ các vùng gộp cũ nằm trong vùng mới và thêm vùng gộp mới
            draft.tableMerges[ti] = (draft.tableMerges[ti] || []).filter(
              (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
            );
            draft.tableMerges[ti].push({
              r: rect.r1,
              c: rect.c1,
              rs: rect.r2 - rect.r1 + 1,
              cs: rect.c2 - rect.c1 + 1,
            });
            tblRangePickMode[ti] = false;
            tblPickAnchor[ti] = null;
            tablesDirty = true;
            drawModal();
            showToast(`Đã gộp ${rect.cellCount} ô (${rect.r2 - rect.r1 + 1} dòng × ${rect.c2 - rect.c1 + 1} cột)!`, "success");
            return;
          } else if (act === "unmerge-cells") {
            const rect = getNormalizedRect(ti);
            if (!rect) return;
            const beforeLen = (draft.tableMerges[ti] || []).length;
            draft.tableMerges[ti] = (draft.tableMerges[ti] || []).filter(
              (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
            );
            if (draft.tableMerges[ti].length < beforeLen) {
              tablesDirty = true;
              delete tblSelections[ti];
              drawModal();
              showToast("Đã tách ô về các ô riêng lẻ!", "success");
            }
            return;
          } else if (act === "add-row") {
            if (tbl.length >= 30) {
              showToast("Mỗi bảng hỗ trợ tối đa 30 dòng.", "error");
              return;
            }
            tbl.push(Array(cols).fill(""));
          } else if (act === "add-col") {
            if (cols >= 12) {
              showToast("Mỗi bảng hỗ trợ tối đa 12 cột.", "error");
              return;
            }
            tbl.forEach((r, ri) => r.push(ri === 0 ? `Cột ${cols + 1}` : ""));
          } else if (act === "del-row" && tbl.length > 2) {
            tbl.pop();
            sanitizeMergesAfterResize(ti);
          } else if (act === "del-col" && cols > 2) {
            tbl.forEach((r) => r.pop());
            sanitizeMergesAfterResize(ti);
          } else if (act === "del-tbl") {
            draft.tables.splice(ti, 1);
            draft.tableMerges.splice(ti, 1);
            Object.keys(tblSelections).forEach((k) => delete tblSelections[k]);
            Object.keys(tblRangePickMode).forEach((k) => delete tblRangePickMode[k]);
            Object.keys(tblPickAnchor).forEach((k) => delete tblPickAnchor[k]);
          }
          tablesDirty = true;
          drawModal();
        });
      });

      if (kind === "mcq") {
        modalRoot.querySelectorAll("[data-qe-pick-corr]").forEach((btn) => {
          btn.addEventListener("click", () => {
            syncDomToDraft();
            draft.correct_index = Number(btn.dataset.qePickCorr);
            drawModal();
          });
        });
        modalRoot.querySelectorAll("[data-qe-del-opt]").forEach((btn) => {
          btn.addEventListener("click", () => {
            syncDomToDraft();
            const delIdx = Number(btn.dataset.qeDelOpt);
            draft.options.splice(delIdx, 1);
            if (draft.correct_index === delIdx) draft.correct_index = null;
            else if (draft.correct_index !== null && draft.correct_index > delIdx) draft.correct_index -= 1;
            drawModal();
          });
        });
        modalRoot.querySelector("#qe-add-opt")?.addEventListener("click", () => {
          syncDomToDraft();
          draft.options.push("");
          drawModal();
        });
      } else if (kind === "true_false") {
        modalRoot.querySelectorAll("[data-qe-tf-ans]").forEach((btn) => {
          btn.addEventListener("click", () => {
            syncDomToDraft();
            const i = Number(btn.dataset.qeTfAns);
            if (draft.statements[i]) draft.statements[i].answer = btn.dataset.qeTfVal === "true";
            drawModal();
          });
        });
        modalRoot.querySelectorAll("[data-qe-del-tf]").forEach((btn) => {
          btn.addEventListener("click", () => {
            syncDomToDraft();
            draft.statements.splice(Number(btn.dataset.qeDelTf), 1);
            draft.statements.forEach((s, idx) => {
              s.key = String.fromCharCode(97 + idx);
            });
            drawModal();
          });
        });
        modalRoot.querySelector("#qe-add-tf")?.addEventListener("click", () => {
          syncDomToDraft();
          const nextKey = String.fromCharCode(97 + draft.statements.length);
          draft.statements.push({ key: nextKey, text: "", answer: null, explanation: "" });
          drawModal();
        });
      }

      modalRoot.querySelector("#qe-save-btn")?.addEventListener("click", async () => {
        if (saving) return;
        syncDomToDraft();

        const promptClean = draft.prompt.trim();
        if (!promptClean) {
          showToast("Vui lòng nhập nội dung lệnh hỏi câu hỏi.", "error");
          return;
        }

        const patch = {
          cognitive_level: draft.cognitive_level,
          explanation: draft.explanation.trim(),
        };

        if (imagesDirty) {
          patch.images = draft.images.map((it) => it.src).filter(Boolean);
          patch.image_sizes = draft.images.map((it) =>
            it.width ? { width: it.width, align: it.align || "left" } : null
          );
        }

        if (tablesDirty) {
          const keptTables = [];
          const keptMerges = [];
          draft.tables.forEach((rows, ti) => {
            const maxC = Math.max(1, ...rows.map((r) => r.length));
            const norm = rows.map((r) => {
              const padded = r.map((c) => String(c ?? "").trim());
              while (padded.length < maxC) padded.push("");
              return padded;
            });
            if (norm.some((r) => r.some((c) => c.length > 0))) {
              keptTables.push(norm);
              keptMerges.push(Array.isArray(draft.tableMerges[ti]) ? draft.tableMerges[ti] : []);
            }
          });
          patch.tables = keptTables;
          patch.table_merges = keptMerges;
        }

        if (kind === "mcq") {
          const cleanOpts = draft.options.map((o) => String(o || "").trim());
          if (cleanOpts.some((o) => !o)) {
            showToast("Vui lòng nhập đầy đủ nội dung các phương án (hoặc xoá phương án trống).", "error");
            return;
          }
          if (cleanOpts.length < 2) {
            showToast("Câu trắc nghiệm cần ít nhất 2 phương án.", "error");
            return;
          }
          patch.question = promptClean;
          patch.options = cleanOpts;
          patch.correct_index =
            draft.correct_index !== null && draft.correct_index >= 0 && draft.correct_index < cleanOpts.length
              ? draft.correct_index
              : null;
        } else if (kind === "true_false") {
          const cleanStmts = draft.statements
            .filter((s) => String(s.text || "").trim())
            .map((s, idx) => ({
              key: String.fromCharCode(97 + idx),
              text: String(s.text || "").trim(),
              answer: s.answer === true ? true : s.answer === false ? false : null,
              explanation: String(s.explanation || "").trim(),
            }));
          if (!cleanStmts.length) {
            showToast("Câu Đúng/Sai cần ít nhất 1 phát biểu có nội dung.", "error");
            return;
          }
          patch.stem = promptClean;
          patch.statements = cleanStmts;
        } else {
          const acc = draft.acceptedText
            .split(/[;|]/)
            .map((s) => s.trim())
            .filter(Boolean);
          patch.question = promptClean;
          patch.accepted_answers = acc;
        }

        saving = true;
        const saveBtn = modalRoot.querySelector("#qe-save-btn");
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = "Đang lưu...";
        }
        try {
          await saveSingleQuestionToServer(kind, q.id, patch, "Đã lưu chỉnh sửa nội dung & đáp án câu hỏi!");
          closeModal();
        } catch (err) {
          saving = false;
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = "Lưu thay đổi";
          }
          showToast(err.message || "Không thể lưu câu hỏi.", "error");
        }
      });
    };

    drawModal();
  }

  async function handleSubmit() {
    const durationSeconds = Math.max(1, Math.round((Date.now() - startTime) / 1000));
    const lists = activeLists;

    let score = 0;
    let maxScore = 0;
    let correctCount = 0;
    let totalGradable = 0;
    let answeredGradable = 0;
    let answeredPendingCount = 0;

    const previewText = (s, maxLen = 220) => {
      const clean = String(s || "").replace(/\s+/g, " ").trim();
      return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
    };

    const partsSummary = {
      mcq: { correct: 0, total: 0, score: 0, max_score: 0 },
      true_false: { correct_statements: 0, total_statements: 0, questions: 0, score: 0, max_score: 0 },
      short_answer: { correct: 0, total: 0, score: 0, max_score: 0 },
    };
    const byLessonMap = new Map();
    const recordLessonStat = (lessonName, isRight, weight = 1) => {
      const key = String(lessonName || "Chung").trim() || "Chung";
      if (!byLessonMap.has(key)) byLessonMap.set(key, { lesson: key, correct: 0, total: 0 });
      const entry = byLessonMap.get(key);
      entry.total += weight;
      if (isRight) entry.correct += weight;
    };
    const gradedItems = [];

    // Phần 1: Trắc nghiệm 4 đáp án — 0,25 điểm / câu
    lists.mcq.forEach((q, idx) => {
      const opts = q._displayOptions || q.options || [];
      const corrIdx = q._displayCorrectIdx !== undefined ? q._displayCorrectIdx : q.correct_index;
      const hasKey = q.answer_key_ready !== false && corrIdx !== null && corrIdx !== undefined && corrIdx >= 0;
      const picked = answers.mcq[q.id];
      if (hasKey) {
        maxScore += 0.25;
        totalGradable += 1;
        partsSummary.mcq.total += 1;
        partsSummary.mcq.max_score = Math.round((partsSummary.mcq.max_score + 0.25) * 100) / 100;
        if (picked !== undefined && picked !== null) answeredGradable += 1;
        const ok = picked === corrIdx;
        if (ok) {
          score += 0.25;
          correctCount += 1;
          partsSummary.mcq.correct += 1;
          partsSummary.mcq.score = Math.round((partsSummary.mcq.score + 0.25) * 100) / 100;
        }
        recordLessonStat(q.lesson, ok, 1);
        const userLetter = picked !== undefined && picked !== null ? String.fromCharCode(65 + picked) : "";
        const corrLetter = String.fromCharCode(65 + corrIdx);
        gradedItems.push({
          part: "mcq",
          num: idx + 1,
          id: q.id,
          lesson: q.lesson || "",
          question: previewText(q.question),
          user_answer: userLetter ? `${userLetter}. ${previewText(opts[picked] || "", 120)}` : "Bỏ trống",
          correct_answer: `${corrLetter}. ${previewText(opts[corrIdx] || "", 120)}`,
          is_correct: ok,
          points: ok ? 0.25 : 0,
          max_points: 0.25,
        });
      } else if (picked !== undefined) {
        answeredPendingCount += 1;
      }
    });

    // Phần 2: Trắc nghiệm Đúng/Sai — 1 ý: 0,1đ; 2 ý: 0,25đ; 3 ý: 0,5đ; 4 ý: 1,0đ
    lists.true_false.forEach((q, idx) => {
      const stmts = q.statements || [];
      const hasKey =
        q.answer_key_ready !== false &&
        stmts.length > 0 &&
        stmts.every((s) => s.answer !== null && s.answer !== undefined);
      if (hasKey) {
        maxScore += 1.0;
        partsSummary.true_false.questions += 1;
        partsSummary.true_false.max_score = Math.round((partsSummary.true_false.max_score + 1.0) * 100) / 100;
        let rightInStem = 0;
        const stmtDetails = [];
        stmts.forEach((st) => {
          totalGradable += 1;
          partsSummary.true_false.total_statements += 1;
          const uVal = answers.true_false[`${q.id}:${st.key}`];
          if (uVal !== undefined && uVal !== null) answeredGradable += 1;
          const stOk = uVal === st.answer;
          if (stOk) {
            rightInStem += 1;
            correctCount += 1;
            partsSummary.true_false.correct_statements += 1;
          }
          recordLessonStat(q.lesson, stOk, 1);
          stmtDetails.push({
            key: st.key,
            text: previewText(st.text, 140),
            user: uVal === true ? "Đúng" : uVal === false ? "Sai" : "Trống",
            correct: st.answer ? "Đúng" : "Sai",
            is_correct: stOk,
          });
        });
        const tfPts = gradeTrueFalseProgressive(rightInStem);
        score += tfPts;
        partsSummary.true_false.score = Math.round((partsSummary.true_false.score + tfPts) * 100) / 100;
        gradedItems.push({
          part: "true_false",
          num: idx + 1,
          id: q.id,
          lesson: q.lesson || "",
          question: previewText(q.stem),
          user_answer: stmtDetails.map((s) => `${s.key}) ${s.user}`).join(" · "),
          correct_answer: stmtDetails.map((s) => `${s.key}) ${s.correct}`).join(" · "),
          statements: stmtDetails,
          right_statements: rightInStem,
          total_statements: stmts.length,
          is_correct: rightInStem === stmts.length,
          points: tfPts,
          max_points: 1.0,
        });
      } else {
        const anyFilled = stmts.some((st) => answers.true_false[`${q.id}:${st.key}`] !== undefined);
        if (anyFilled) answeredPendingCount += 1;
      }
    });

    // Phần 3: Trắc nghiệm trả lời ngắn — 0,25 điểm / câu
    lists.short_answer.forEach((q, idx) => {
      const accepted = (q.accepted_answers || []).map(normalizeShortAnswer).filter(Boolean);
      const hasKey = q.answer_key_ready !== false && accepted.length > 0;
      const rawUserVal = String(answers.short_answer[q.id] || "").trim();
      const userNorm = normalizeShortAnswer(rawUserVal);
      if (hasKey) {
        maxScore += 0.25;
        totalGradable += 1;
        partsSummary.short_answer.total += 1;
        partsSummary.short_answer.max_score = Math.round((partsSummary.short_answer.max_score + 0.25) * 100) / 100;
        if (rawUserVal) answeredGradable += 1;
        const ok = Boolean(userNorm && accepted.includes(userNorm));
        if (ok) {
          score += 0.25;
          correctCount += 1;
          partsSummary.short_answer.correct += 1;
          partsSummary.short_answer.score = Math.round((partsSummary.short_answer.score + 0.25) * 100) / 100;
        }
        recordLessonStat(q.lesson, ok, 1);
        gradedItems.push({
          part: "short_answer",
          num: idx + 1,
          id: q.id,
          lesson: q.lesson || "",
          question: previewText(q.question),
          user_answer: rawUserVal || "Bỏ trống",
          correct_answer: (q.accepted_answers || [])[0] || "",
          is_correct: ok,
          points: ok ? 0.25 : 0,
          max_points: 0.25,
        });
      } else if (userNorm) {
        answeredPendingCount += 1;
      }
    });

    score = Math.round(score * 100) / 100;
    maxScore = Math.round(maxScore * 100) / 100;
    const accuracyPct = totalGradable > 0 ? Math.round((correctCount * 1000) / totalGradable) / 10 : 0;
    const selectedLessonObj = lessonFilter === "all" ? null : lessons.find((l) => l.id === lessonFilter);
    const lessonFilterLabel = selectedLessonObj
      ? `${selectedLessonObj.number}: ${selectedLessonObj.title}`
      : "Toàn chủ đề";
    const byLessonArr = Array.from(byLessonMap.values()).map((x) => ({
      ...x,
      accuracy_pct: x.total > 0 ? Math.round((x.correct * 1000) / x.total) / 10 : 0,
    }));

    submitted = true;
    resultSummary = {
      score,
      maxScore,
      correctCount,
      totalGradable,
      accuracyPct,
      answeredPendingCount,
      durationSeconds,
      lessonFilterLabel,
    };

    if (submittingQuiz) return;
    submittingQuiz = true;

    const origMcqAnswers = {};
    lists.mcq.forEach((q) => {
      const picked = answers.mcq[q.id];
      if (picked !== undefined && picked !== null) {
        const origMap = q._displayOrigIndices;
        origMcqAnswers[q.id] = Array.isArray(origMap) && origMap[picked] !== undefined ? origMap[picked] : picked;
      }
    });
    const questionIdsPayload = {
      mcq: lists.mcq.map((q) => q.id),
      true_false: lists.true_false.map((q) => q.id),
      short_answer: lists.short_answer.map((q) => q.id),
    };

    try {
      const submitRes = await api.submitQuiz({
        topic_id: topic.id,
        quiz_type: activeMode,
        submission_uid: currentSubmissionUid,
        score,
        max_score: maxScore || Math.max(1, answeredPendingCount),
        correct_count: correctCount,
        total_questions: totalGradable || answeredPendingCount,
        duration_seconds: durationSeconds,
        answers: {
          raw_answers: answers,
          orig_mcq_answers: origMcqAnswers,
          question_ids: questionIdsPayload,
          meta: {
            topic_title: topic.title || topic.id,
            lesson_filter: lessonFilter,
            lesson_filter_label: lessonFilterLabel,
            accuracy_pct: accuracyPct,
            answered_count: answeredGradable,
            correct_count: correctCount,
            total_questions: totalGradable,
            parts: partsSummary,
            by_lesson: byLessonArr,
            items: gradedItems,
          },
        },
      });
      if (submitRes?.verified_result && submitRes.verified_result.max_score > 0) {
        const vr = submitRes.verified_result;
        resultSummary.score = vr.score;
        resultSummary.maxScore = vr.max_score;
        resultSummary.correctCount = vr.correct_count;
        resultSummary.totalGradable = vr.total_questions;
        resultSummary.accuracyPct =
          vr.total_questions > 0 ? Math.round((vr.correct_count * 1000) / vr.total_questions) / 10 : 0;
      }
      if (submitRes?.awarded_badge) {
        resultSummary.awardedBadge = submitRes.awarded_badge;
      }
      showToast(
        resultSummary.maxScore > 0
          ? `Đã nộp bài: ${resultSummary.score}/${resultSummary.maxScore} điểm (Đúng ${resultSummary.accuracyPct}%)`
          : `Đã lưu bài làm (${answeredPendingCount} câu)`,
        "success"
      );
      if (submitRes?.honor_checkin?.is_new_day && submitRes.honor_checkin.message) {
        showToast(`🔥 ${submitRes.honor_checkin.message}`, "success");
      }
      clientCache.invalidateAttempts(topic.id);
      clientCache.invalidateTeacherData();
      loadAttempts(true);
      if (submitRes?.awarded_badge && !submitRes?.deduplicated) {
        setTimeout(() => {
          showBadgeCelebrationPopup(submitRes.awarded_badge, {
            onOpenHonorBoard: opts.onOpenHonorBoard,
          });
        }, 180);
      }
    } catch (err) {
      submittingQuiz = false;
      showToast(err.message, "error");
    }

    render();
    container.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderLevelBadge(q) {
    const lv = LEVEL_MAP[normalizeLevelCode(q.cognitive_level)] || LEVEL_MAP.thong_hieu;
    return `<span class="pill ${lv.cls}">${lv.label}</span>`;
  }

  function renderAdminLevelToolbar(kind, q, extraHtml = "") {
    if (!canEditKeys) {
      return `
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${renderLevelBadge(q)}
          ${extraHtml}
        </div>
      `;
    }
    const cur = normalizeLevelCode(q.cognitive_level);
    const editTitle =
      kind === "true_false"
        ? "Sửa lệnh hỏi, các phát biểu & đáp án Đúng/Sai"
        : kind === "short_answer"
        ? "Sửa lệnh hỏi & đáp án Trả lời ngắn"
        : "Sửa lệnh hỏi, các phương án & đáp án";
    return `
      <div class="q-admin-header-right">
        ${extraHtml}
        <div class="q-level-toolbar" data-lvl-toolbar="${kind}:${escapeHtml(q.id)}" role="group" aria-label="Phân loại mức độ câu hỏi">
          ${LEVEL_ORDER.map((item) => {
            const isAct = cur === item.key;
            return `
              <button type="button"
                      class="q-lvl-btn ${item.tone}${isAct ? " is-active" : ""}"
                      data-quick-lvl-kind="${kind}"
                      data-quick-lvl-id="${escapeHtml(q.id)}"
                      data-quick-lvl="${item.key}"
                      aria-pressed="${isAct ? "true" : "false"}"
                      title="Đặt mức độ: ${item.title}">
                ${isAct ? `<span class="q-lvl-check" aria-hidden="true">✓</span>` : ""}${item.label}
              </button>
            `;
          }).join("")}
          <button type="button" class="q-edit-btn" data-open-q-editor="${kind}" data-edit-q-id="${escapeHtml(q.id)}" title="${editTitle}">✎ Sửa câu hỏi</button>
          <button type="button" class="q-delete-btn" data-delete-q-kind="${kind}" data-delete-q-id="${escapeHtml(q.id)}" title="Xoá câu hỏi này khỏi ngân hàng ôn tập">✕ Xoá câu hỏi</button>
        </div>
      </div>
    `;
  }

  function renderLevelStatsBarHtml() {
    if (!canEditKeys) return "";
    const st = computeLevelStatsForActiveMode();
    const pct = (n) => (st.total > 0 ? Math.round((n * 1000) / st.total) / 10 : 0);
    return `
      <div class="quiz-level-stats-bar" id="quiz-level-stats-bar" aria-label="Thống kê phân bổ mức độ nhận thức">
        <span class="qls-label">Phân bổ mức độ:</span>
        <button type="button" class="qls-chip ${levelFilter === "all" ? "is-active" : ""}" data-filter-lvl="all">
          Tất cả <strong>${st.total}</strong>
        </button>
        <button type="button" class="qls-chip is-nb ${levelFilter === "nhan_biet" ? "is-active" : ""}" data-filter-lvl="nhan_biet">
          Nhận biết <strong>${st.nhan_biet}</strong> <span>(${pct(st.nhan_biet)}%)</span>
        </button>
        <button type="button" class="qls-chip is-th ${levelFilter === "thong_hieu" ? "is-active" : ""}" data-filter-lvl="thong_hieu">
          Hiểu <strong>${st.thong_hieu}</strong> <span>(${pct(st.thong_hieu)}%)</span>
        </button>
        <button type="button" class="qls-chip is-vd ${levelFilter === "van_dung" ? "is-active" : ""}" data-filter-lvl="van_dung">
          Vận dụng <strong>${st.van_dung}</strong> <span>(${pct(st.van_dung)}%)</span>
        </button>
        ${showAdminKeys ? `<span class="qls-key-hint">✓ Đáp án đúng đang hiển thị trực tiếp (chế độ quản trị)</span>` : ""}
      </div>
    `;
  }

  function renderMcqList(list) {
    if (!list.length) return `<div class="empty-state"><div class="empty-state-title">Không có câu hỏi ở bộ lọc này</div></div>`;
    return `
      <div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <h3 style="margin:0;font-size:1rem;">3.1. Trắc nghiệm 4 đáp án (${list.length} câu)</h3>
        <span class="pill pill-muted">0,25 điểm / câu đúng</span>
      </div>
      ${list
        .map((q, idx) => {
          const picked = answers.mcq[q.id];
          const opts = q._displayOptions || q.options || [];
          const corrIdx = q._displayCorrectIdx !== undefined ? q._displayCorrectIdx : q.correct_index;
          const hasKey = q.answer_key_ready !== false && corrIdx !== null && corrIdx !== undefined && corrIdx >= 0;
          const statusPill = !hasKey ? `<span class="pill pill-muted">Chưa có đáp án</span>` : "";
          return `
            <div class="question-card" data-q-card="mcq:${escapeHtml(q.id)}">
              <div class="q-header">
                <span class="q-num">Câu ${idx + 1} · ${escapeHtml(q.lesson || "")}</span>
                ${renderAdminLevelToolbar("mcq", q, statusPill)}
              </div>
              <div class="q-stem">${formatBioHtml(q.question)}</div>
              ${renderQuestionMedia(q)}
              <div class="option-list">
                ${opts
              .map((opt, optIdx) => {
                let cls = "option-btn";
                const isAdminKeyOpt = showAdminKeys && hasKey && optIdx === corrIdx;
                if (submitted && hasKey) {
                  if (optIdx === corrIdx) cls += " correct";
                  else if (optIdx === picked) cls += " wrong";
                } else {
                  if (isAdminKeyOpt) cls += " admin-key-correct";
                  if (optIdx === picked) cls += " selected";
                }
                return `
                      <button class="${cls}" data-mcq="${q.id}" data-opt="${optIdx}" ${submitted ? "disabled" : ""}>
                        <strong>${String.fromCharCode(65 + optIdx)}.</strong>
                        <span class="opt-text">${formatBioHtml(opt)}</span>
                        ${isAdminKeyOpt ? `<span class="admin-key-tag">✓ ĐÁP ÁN ĐÚNG</span>` : ""}
                      </button>
                    `;
              })
              .join("")}
              </div>

              ${showAdminKeys && !submitted && hasKey && q.explanation
              ? `<div class="admin-expl-box"><strong>💡 Giải thích (đáp án ${String.fromCharCode(65 + corrIdx)}):</strong> ${formatBioHtml(q.explanation)}</div>`
              : ""
            }

              ${canEditKeys && keyEditMode
              ? `
                    <div style="margin-top:10px;padding:8px 12px;border-radius:6px;background:var(--amber-soft);border:1px solid var(--amber-border);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span style="font-size:0.8rem;font-weight:600;color:var(--amber);">Đổi nhanh đáp án chuẩn:</span>
                      ${(q.options || [])
                .map(
                  (_, optIdx) => `
                          <button type="button" class="btn btn-sm ${q.correct_index === optIdx ? "btn-primary" : "btn-secondary"}"
                                  data-set-mcq-key="${q.id}" data-key-idx="${optIdx}">
                            ${String.fromCharCode(65 + optIdx)}
                          </button>
                        `
                )
                .join("")}
                    </div>
                  `
              : ""
            }

              ${submitted && hasKey
              ? `<div class="explanation-box"><strong>Đáp án đúng: ${String.fromCharCode(65 + corrIdx)} (+${picked === corrIdx ? "0,25" : "0"}đ).</strong> ${formatBioHtml(q.explanation || "")}</div>`
              : ""
            }
            </div>
          `;
        })
        .join("")}
    `;
  }

  function renderTrueFalseList(list) {
    if (!list.length) return `<div class="empty-state"><div class="empty-state-title">Không có câu hỏi Đúng/Sai ở bộ lọc này</div></div>`;
    return `
      <div style="margin:18px 0 12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <h3 style="margin:0;font-size:1rem;">3.2. Trắc nghiệm Đúng / Sai (${list.length} câu)</h3>
        <span class="pill pill-muted">1 ý: 0,1đ · 2 ý: 0,25đ · 3 ý: 0,5đ · 4 ý: 1,0đ</span>
      </div>
      ${list
        .map((q, idx) => {
          const stmts = q.statements || [];
          const hasKey =
            q.answer_key_ready !== false &&
            stmts.length > 0 &&
            stmts.every((s) => s.answer !== null && s.answer !== undefined);
          let rightCount = 0;
          if (submitted && hasKey) {
            stmts.forEach((st) => {
              if (answers.true_false[`${q.id}:${st.key}`] === st.answer) rightCount += 1;
            });
          }
          const statusPill =
            submitted && hasKey
              ? `<span class="pill ${rightCount === stmts.length ? "pill-green" : "pill-amber"}">Đúng ${rightCount}/${stmts.length} ý (+${gradeTrueFalseProgressive(rightCount)}đ)</span>`
              : !hasKey
              ? `<span class="pill pill-muted">Chưa có đáp án</span>`
              : "";
          return `
            <div class="question-card" data-q-card="true_false:${escapeHtml(q.id)}">
              <div class="q-header">
                <span class="q-num">Câu ${idx + 1} · ${escapeHtml(q.lesson || "")}</span>
                ${renderAdminLevelToolbar("true_false", q, statusPill)}
              </div>
              <div class="q-stem">${formatBioHtml(q.stem)}</div>
              ${renderQuestionMedia(q)}
              ${stmts
              .map((st) => {
                const key = `${q.id}:${st.key}`;
                const val = answers.true_false[key];
                const isCorrect = submitted && hasKey && val === st.answer;
                const stHasKey = st.answer === true || st.answer === false;
                return `
                    <div class="tf-row" style="${submitted && hasKey ? `border-color:${isCorrect ? "#16a34a" : "#dc2626"};background:${isCorrect ? "var(--green-soft)" : "var(--red-soft)"};` : ""}">
                      <div>
                        <strong>${escapeHtml(st.key)})</strong> ${formatBioHtml(st.text)}
                        ${showAdminKeys && !submitted && stHasKey
                    ? `<div class="tf-admin-key-row"><span class="tf-admin-key-pill ${st.answer ? "is-true" : "is-false"}">${st.answer ? "✓ Đáp án: ĐÚNG" : "✕ Đáp án: SAI"}</span>${st.explanation ? `<span class="tf-admin-expl">${formatBioHtml(st.explanation)}</span>` : ""}</div>`
                    : ""
                  }
                        ${submitted && hasKey
                    ? `<div style="margin-top:4px;font-size:0.82rem;color:var(--text-secondary);"><strong>Đáp án: ${st.answer ? "Đúng" : "Sai"}</strong>${st.explanation ? ` — ${formatBioHtml(st.explanation)}` : ""}</div>`
                    : ""
                  }
                        ${canEditKeys && keyEditMode
                    ? `
                              <div style="margin-top:6px;display:flex;gap:6px;align-items:center;">
                                <small style="color:var(--amber);font-weight:600;">Đổi nhanh đáp án:</small>
                                <button type="button" class="btn btn-sm ${st.answer === true ? "btn-primary" : "btn-secondary"}" data-set-tf-key="${q.id}" data-stmt-key="${st.key}" data-tf-val="true">Đúng</button>
                                <button type="button" class="btn btn-sm ${st.answer === false ? "btn-danger" : "btn-secondary"}" data-set-tf-key="${q.id}" data-stmt-key="${st.key}" data-tf-val="false">Sai</button>
                              </div>
                            `
                    : ""
                  }
                      </div>
                      <div class="tf-toggle-group">
                        <button class="tf-choice ${val === true ? "selected-true" : ""}" data-tf="${key}" data-val="true" ${submitted ? "disabled" : ""}>Đúng</button>
                        <button class="tf-choice ${val === false ? "selected-false" : ""}" data-tf="${key}" data-val="false" ${submitted ? "disabled" : ""}>Sai</button>
                      </div>
                    </div>
                  `;
              })
              .join("")}
            </div>
          `;
        })
        .join("")}
    `;
  }

  function renderShortAnswerList(list) {
    if (!list.length) return `<div class="empty-state"><div class="empty-state-title">Không có câu hỏi Trả lời ngắn ở bộ lọc này</div></div>`;
    return `
      <div style="margin:18px 0 12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <h3 style="margin:0;font-size:1rem;">3.3. Trắc nghiệm trả lời ngắn (${list.length} câu)</h3>
        <span class="pill pill-muted">0,25 điểm / câu · Giá trị số tối đa 4 ký tự (số, -, ,)</span>
      </div>
      ${list
        .map((q, idx) => {
          const val = answers.short_answer[q.id] || "";
          const accepted = (q.accepted_answers || []).map(normalizeShortAnswer).filter(Boolean);
          const hasKey = q.answer_key_ready !== false && accepted.length > 0;
          const isCorrect = submitted && hasKey && accepted.includes(normalizeShortAnswer(val));
          const statusPill =
            submitted && hasKey
              ? `<span class="pill ${isCorrect ? "pill-green" : "pill-red"}">${isCorrect ? "Đúng (+0,25đ)" : "Chưa đúng"}</span>`
              : !hasKey
              ? `<span class="pill pill-muted">Chưa có đáp án</span>`
              : "";
          return `
            <div class="question-card" data-q-card="short_answer:${escapeHtml(q.id)}" style="${submitted && hasKey ? `border-color:${isCorrect ? "#16a34a" : "#dc2626"};` : ""}">
              <div class="q-header">
                <span class="q-num">Câu ${idx + 1} · ${escapeHtml(q.lesson || "")}</span>
                ${renderAdminLevelToolbar("short_answer", q, statusPill)}
              </div>
              <div class="q-stem">${formatBioHtml(q.question)}</div>
              ${renderQuestionMedia(q)}
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">
                <input type="text" class="form-control" style="max-width:190px;font-weight:700;letter-spacing:0.12em;text-align:center;"
                       maxlength="4" inputmode="decimal"
                       placeholder="VD: 12,5"
                       value="${escapeHtml(val)}"
                       data-sa="${q.id}" ${submitted ? "disabled" : ""} />
                <span style="font-size:0.78rem;color:var(--text-muted);">Tối đa 4 ký tự gồm chữ số, dấu âm (-) và dấu phẩy (,)</span>
              </div>

              ${showAdminKeys && !submitted && hasKey
              ? `<div class="sa-admin-key-box"><strong>✓ Đáp án chuẩn:</strong> <code>${escapeHtml((q.accepted_answers || []).join(" ; "))}</code>${q.explanation ? `<span class="sa-admin-expl"> — ${formatBioHtml(q.explanation)}</span>` : ""}</div>`
              : ""
            }

              ${canEditKeys && keyEditMode
              ? `
                    <div style="margin-top:10px;padding:8px 12px;border-radius:6px;background:var(--amber-soft);border:1px solid var(--amber-border);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span style="font-size:0.8rem;font-weight:600;color:var(--amber);">Đổi nhanh đáp án chuẩn:</span>
                      <input type="text" class="form-control form-control-sm" style="max-width:140px;"
                             data-sa-key-input="${q.id}" value="${escapeHtml((q.accepted_answers || []).join("; "))}" />
                      <button type="button" class="btn btn-sm btn-primary" data-save-sa-key="${q.id}">Lưu</button>
                    </div>
                  `
              : ""
            }

              ${submitted && hasKey
              ? `<div class="explanation-box"><strong>Đáp án chuẩn: ${formatBioHtml((q.accepted_answers || [])[0] || "")}</strong>${q.explanation ? `<br/>${formatBioHtml(q.explanation)}` : ""}</div>`
              : ""
            }
            </div>
          `;
        })
        .join("")}
    `;
  }

  function renderHistoryBlock() {
    const el = container.querySelector("#quiz-history-box");
    if (!el) return;
    if (!recentAttempts.length) {
      el.innerHTML = `<p style="color:var(--text-muted);margin:0;font-size:0.86rem;">Chưa có lượt nộp bài nào cho chủ đề này.</p>`;
      return;
    }
    const typeLabel = {
      mcq: "3.1 Trắc nghiệm 4 đáp án",
      true_false: "3.2 Đúng / Sai",
      short_answer: "3.3 Trả lời ngắn",
      combined: "Đề tổng hợp 3 phần",
    };
    el.innerHTML = `
      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Phần ôn tập</th><th>Điểm số</th><th>Danh hiệu</th><th>Số câu/ý đúng</th><th>Thời gian làm</th><th>Thời điểm nộp</th></tr>
          </thead>
          <tbody>
            ${recentAttempts
        .slice(0, 8)
        .map(
          (a) => `
                <tr>
                  <td><strong>${typeLabel[a.quiz_type] || a.quiz_type}</strong></td>
                  <td><span class="pill pill-primary">${a.score} / ${a.max_score}</span></td>
                  <td>${a.badge_code ? renderBadgePillHtml(a.badge_code) : `<span style="font-size:0.76rem;color:var(--text-muted);">—</span>`}</td>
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
    `;
  }

  function render() {
    const mcqTotal = (review.mcq || []).length;
    const tfTotal = (review.true_false || []).length;
    const saTotal = (review.short_answer || []).length;
    const mcqKeyed = (review.mcq || []).filter((q) => q.answer_key_ready).length;
    const tfKeyed = (review.true_false || []).filter((q) => q.answer_key_ready).length;
    const saKeyed = (review.short_answer || []).filter((q) => q.answer_key_ready).length;
    const lists = activeLists;

    container.innerHTML = `
      <div class="page-header bio-page-header has-banner">
        <div class="bio-header-banner-layer" aria-hidden="true"><img src="${escapeHtml(resolveTopicImageUrl(topic))}" alt="" loading="lazy" /></div>
        <div class="bio-page-header-main">
          <div class="bio-topic-kicker">
            <span class="bio-kicker-dot"></span>
            <span>HỆ THỐNG ÔN TẬP · SINH HỌC 12</span>
          </div>
          <h1>Hệ thống ôn tập — ${formatBioHtml(topic.title)}</h1>
          <p>${mcqTotal + tfTotal + saTotal} câu hỏi · ${mcqKeyed + tfKeyed + saKeyed} câu có sẵn đáp án chấm tự động${shuffleCount > 0 ? ` · Đã trộn bộ đề #${shuffleCount}` : ""}</p>
        </div>
        ${canEditKeys
        ? `
              <button class="btn btn-sm ${keyEditMode ? "btn-primary" : "btn-secondary"}" id="toggle-key-edit" style="position:relative;z-index:1;">
                ${keyEditMode ? "Hoàn tất sửa nhanh đáp án" : "Sửa nhanh đáp án"}
              </button>
            `
        : ""
      }
      </div>

      <div class="quiz-mode-strip">
        <button class="quiz-mode-tab ${activeMode === "mcq" ? "active" : ""}" data-qmode="mcq">
          <div class="pill pill-primary">3.1</div>
          <div class="quiz-mode-tab-title">Trắc nghiệm 4 đáp án</div>
          <div class="quiz-mode-tab-meta">${mcqTotal} câu · 0,25đ/câu</div>
        </button>

        <button class="quiz-mode-tab ${activeMode === "true_false" ? "active" : ""}" data-qmode="true_false">
          <div class="pill pill-muted">3.2</div>
          <div class="quiz-mode-tab-title">Trắc nghiệm Đúng / Sai</div>
          <div class="quiz-mode-tab-meta">${tfTotal} câu · tối đa 1,0đ/câu</div>
        </button>

        <button class="quiz-mode-tab ${activeMode === "short_answer" ? "active" : ""}" data-qmode="short_answer">
          <div class="pill pill-muted">3.3</div>
          <div class="quiz-mode-tab-title">Trả lời ngắn</div>
          <div class="quiz-mode-tab-meta">${saTotal} câu · 0,25đ/câu</div>
        </button>

        <button class="quiz-mode-tab ${activeMode === "combined" ? "active" : ""}" data-qmode="combined">
          <div class="pill pill-muted">Tổng hợp</div>
          <div class="quiz-mode-tab-title">Đề thi đủ 3 phần</div>
          <div class="quiz-mode-tab-meta">18 MCQ + 4 Đ/S + 6 TLN (10đ)</div>
        </button>
      </div>

      <div class="sticky-sentinel" data-sticky-sub-sentinel aria-hidden="true"></div>
      <div class="filter-bar sticky-subnav quiz-sticky-bar ${filterBarCollapsed ? "is-collapsed" : ""}" id="quiz-sticky-bar">
        <div class="exam-bar-compact-strip">
          <div class="exam-bar-mini-info">
            <span class="exam-bar-mini-pill">📝 <strong>${activeMode === "mcq" ? "3.1 TN" : activeMode === "true_false" ? "3.2 Đ/S" : activeMode === "short_answer" ? "3.3 TLN" : "Tổng hợp"}</strong></span>
            <span class="exam-bar-mini-prog">${lists.mcq.length + lists.true_false.length + lists.short_answer.length} câu</span>
          </div>
          <button type="button" class="exam-bar-toggle-btn is-expand" id="btn-expand-quiz-bar" aria-expanded="false" title="Hiện thanh lọc ôn tập">
            ▼ Hiện thanh lọc
          </button>
        </div>
        <div class="exam-bar-full-body">
          <div class="exam-bar-full-head">
            <span class="exam-bar-full-title">Bộ lọc &amp; điều hướng ôn tập</span>
            <button type="button" class="exam-bar-toggle-btn" id="btn-collapse-quiz-bar" aria-expanded="true" title="Ẩn thanh lọc để xem toàn màn hình">
              ▲ Ẩn thanh
            </button>
          </div>
          <div class="exam-bar-full-main">
            <div class="quiz-sticky-modes" aria-label="Chuyển nhanh phần ôn tập">
              <button type="button" class="quiz-mini-mode ${activeMode === "mcq" ? "active" : ""}" data-qmode="mcq">3.1 TN</button>
              <button type="button" class="quiz-mini-mode ${activeMode === "true_false" ? "active" : ""}" data-qmode="true_false">3.2 Đ/S</button>
              <button type="button" class="quiz-mini-mode ${activeMode === "short_answer" ? "active" : ""}" data-qmode="short_answer">3.3 TLN</button>
              <button type="button" class="quiz-mini-mode ${activeMode === "combined" ? "active" : ""}" data-qmode="combined">Tổng hợp</button>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted);">Bài học:</label>
              <select id="quiz-lesson-filter" class="form-control form-control-sm" style="width:auto;min-width:200px;">
                <option value="all" ${lessonFilter === "all" ? "selected" : ""}>Tất cả các bài</option>
                ${lessons
        .map(
          (ls) =>
            `<option value="${ls.id}" ${lessonFilter === ls.id ? "selected" : ""}>${escapeHtml(ls.number)}: ${escapeHtml(ls.title)}</option>`
        )
        .join("")}
              </select>

              <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted);">Mức độ:</label>
              <select id="quiz-level-filter" class="form-control form-control-sm" style="width:auto;">
                <option value="all" ${levelFilter === "all" ? "selected" : ""}>Tất cả mức độ</option>
                <option value="nhan_biet" ${levelFilter === "nhan_biet" ? "selected" : ""}>Nhận biết</option>
                <option value="thong_hieu" ${levelFilter === "thong_hieu" ? "selected" : ""}>Thông hiểu (Hiểu)</option>
                <option value="van_dung" ${levelFilter === "van_dung" ? "selected" : ""}>Vận dụng</option>
              </select>

              <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted);">Hiển thị:</label>
              <select id="quiz-batch-limit" class="form-control form-control-sm" style="width:auto;">
                <option value="10" ${batchLimit === 10 ? "selected" : ""}>10 câu</option>
                <option value="20" ${batchLimit === 20 ? "selected" : ""}>20 câu</option>
                <option value="50" ${batchLimit === 50 ? "selected" : ""}>50 câu</option>
                <option value="0" ${batchLimit === 0 ? "selected" : ""}>Tất cả</option>
              </select>
            </div>
            ${!teacherBankOnly ? `<button type="button" class="btn btn-soft btn-sm" id="quiz-reset-btn">Làm mới câu hỏi</button>` : `<span class="pill pill-primary">🛠 Quản lý ngân hàng câu hỏi (Giáo viên)</span>`}
            <div class="sticky-subnav-quick" aria-label="Chuyển nhanh mục học">
              <button type="button" class="sticky-qtab" data-quick-tab="theory" title="1. Lý thuyết">LT</button>
              <button type="button" class="sticky-qtab" data-quick-tab="knowledge" title="2. Hệ thống kiến thức">KT</button>
              <button type="button" class="sticky-qtab active" data-quick-tab="review" title="3. Hệ thống ôn tập">Ôn tập</button>
              <button type="button" class="sticky-qtab" data-quick-tab="mock_exam" title="Thi thử TN THPT">Thi thử</button>
              <button type="button" class="sticky-qtab" data-quick-tab="honor_board" title="Bảng Vinh Danh Học Sinh">🏆</button>
              <button type="button" class="sticky-qtab sticky-qtab-top" data-scroll-top title="Lên đầu trang">↑</button>
            </div>
          </div>
        </div>
      </div>

      <div id="quiz-level-stats-host">${renderLevelStatsBarHtml()}</div>

      ${submitted && resultSummary
        ? `
            <div class="card" style="margin-bottom:18px;border-color:var(--primary-border);background:var(--surface-tint);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;">
                <div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="pill pill-green">Đã lưu kết quả</span>
                    ${resultSummary.awardedBadge ? renderBadgePillHtml(resultSummary.awardedBadge.code) : ""}
                  </div>
                  <h2 style="margin:6px 0 4px;font-size:1.18rem;">
                    ${resultSummary.maxScore > 0
          ? `Điểm số: ${resultSummary.score} / ${resultSummary.maxScore} điểm`
          : `Đã ghi nhận ${resultSummary.answeredPendingCount} câu trả lời`
        }
                  </h2>
                  <p style="margin:0;color:var(--text-secondary);font-size:0.86rem;">
                    ${resultSummary.maxScore > 0
          ? `Đúng <strong>${resultSummary.correctCount}/${resultSummary.totalGradable}</strong> câu/ý (Tỉ lệ đúng: <strong>${resultSummary.accuracyPct}%</strong>) · Phạm vi: ${escapeHtml(resultSummary.lessonFilterLabel || "Toàn chủ đề")} · `
          : ""
        }
                    Thời gian làm bài: ${formatDuration(resultSummary.durationSeconds)}
                  </p>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-secondary btn-sm" id="quiz-retry-same-btn">Làm lại đề này</button>
                  <button type="button" class="btn btn-primary btn-sm" id="quiz-retry-btn">Làm mới câu hỏi</button>
                </div>
              </div>
            </div>
          `
        : ""
      }

      <div>
        ${activeMode === "mcq" || activeMode === "combined" ? renderMcqList(lists.mcq) : ""}
        ${activeMode === "true_false" || activeMode === "combined" ? renderTrueFalseList(lists.true_false) : ""}
        ${activeMode === "short_answer" || activeMode === "combined" ? renderShortAnswerList(lists.short_answer) : ""}
      </div>

      ${!submitted && !teacherBankOnly
        ? `
            <div style="display:flex;justify-content:flex-end;gap:10px;margin:20px 0 28px;">
              <button type="button" class="btn btn-primary btn-lg" id="quiz-submit-btn">Nộp bài &amp; Chấm điểm</button>
            </div>
          `
        : ""
      }

      ${!teacherBankOnly
        ? `
            <div class="card" style="margin-top:20px;">
              <h3 class="card-title">Lịch sử làm bài</h3>
              <div id="quiz-history-box">Đang tải...</div>
            </div>
          `
        : ""
      }
    `;

    const bindStatsBarClicks = () => {
      container.querySelectorAll("[data-filter-lvl]").forEach((chip) => {
        chip.addEventListener("click", () => {
          const next = chip.dataset.filterLvl || "all";
          if (next === levelFilter) return;
          levelFilter = next;
          resetAttempt(activeMode, false);
        });
      });
    };

    const refreshLevelStatsBarDom = () => {
      const host = container.querySelector("#quiz-level-stats-host");
      if (!host) return;
      host.innerHTML = renderLevelStatsBarHtml();
      bindStatsBarClicks();
    };

    const paintToolbarButtons = (toolbarEl, activeLvl, busy = false) => {
      if (!toolbarEl) return;
      toolbarEl.querySelectorAll("[data-quick-lvl]").forEach((b) => {
        const key = b.dataset.quickLvl;
        const meta = LEVEL_ORDER.find((x) => x.key === key);
        const isAct = key === activeLvl;
        b.classList.toggle("is-active", isAct);
        b.classList.toggle("is-saving", busy && isAct);
        b.setAttribute("aria-pressed", isAct ? "true" : "false");
        b.disabled = busy;
        b.innerHTML = `${isAct ? `<span class="q-lvl-check" aria-hidden="true">✓</span>` : ""}${meta ? meta.label : key}`;
      });
    };

    bindStatsBarClicks();

    container.querySelectorAll("[data-qmode]").forEach((card) => {
      card.addEventListener("click", () => {
        resetAttempt(card.dataset.qmode, false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
    container.querySelector("#quiz-lesson-filter")?.addEventListener("change", (e) => {
      lessonFilter = e.target.value;
      resetAttempt(activeMode, false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    container.querySelector("#quiz-level-filter")?.addEventListener("change", (e) => {
      levelFilter = e.target.value;
      resetAttempt(activeMode, false);
    });
    container.querySelector("#quiz-batch-limit")?.addEventListener("change", (e) => {
      batchLimit = Number(e.target.value);
      resetAttempt(activeMode, false);
    });
    container.querySelector("#toggle-key-edit")?.addEventListener("click", () => {
      keyEditMode = !keyEditMode;
      buildActiveLists(false);
      render();
    });

    container.querySelectorAll("[data-mcq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        answers.mcq[btn.dataset.mcq] = Number(btn.dataset.opt);
        render();
      });
    });

    container.querySelectorAll("[data-tf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        answers.true_false[btn.dataset.tf] = btn.dataset.val === "true";
        render();
      });
    });

    container.querySelectorAll("[data-sa]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const clean = sanitizeShortAnswerInput(inp.value);
        if (inp.value !== clean) inp.value = clean;
        answers.short_answer[inp.dataset.sa] = clean;
      });
    });

    container.querySelectorAll("[data-open-q-editor]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openQuestionEditorModal(btn.dataset.openQEditor, btn.dataset.editQId);
      });
    });

    container.querySelectorAll("[data-delete-q-kind]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const kind = btn.dataset.deleteQKind;
        const qId = btn.dataset.deleteQId;
        const q = (review[kind] || []).find((x) => String(x.id) === String(qId));
        if (!q) return;

        const kindLabel =
          kind === "true_false"
            ? "Đúng / Sai"
            : kind === "short_answer"
            ? "Trả lời ngắn"
            : "Trắc nghiệm 4 đáp án";
        const rawText = String(kind === "true_false" ? (q.stem || q.question || "") : (q.question || ""))
          .replace(/\s+/g, " ")
          .trim();
        const snippet = rawText.length > 110 ? `${rawText.slice(0, 110)}...` : rawText;
        const confirmed = window.confirm(
          `Xác nhận xoá câu hỏi ${kindLabel} này khỏi ngân hàng ôn tập?\n\n"${snippet}"\n\nThao tác này sẽ xoá vĩnh viễn câu hỏi khỏi cơ sở dữ liệu.`
        );
        if (!confirmed) return;

        const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
        btn.disabled = true;
        btn.textContent = "Đang xoá...";
        try {
          const res = await api.deleteReviewQuestion(topic.id, {
            kind,
            question_id: q.id,
          });
          if (Array.isArray(review[kind])) {
            review[kind] = review[kind].filter((x) => String(x.id) !== String(qId));
          }
          if (Array.isArray(activeLists[kind])) {
            activeLists[kind] = activeLists[kind].filter((x) => String(x.id) !== String(qId));
          }
          if (kind === "mcq") delete answers.mcq[qId];
          else if (kind === "short_answer") delete answers.short_answer[qId];
          else if (kind === "true_false") {
            Object.keys(answers.true_false).forEach((k) => {
              if (k.startsWith(`${qId}:`)) delete answers.true_false[k];
            });
          }
          if (res.topic) {
            onTopicUpdated(res.topic);
          }
          clientCache.invalidateTeacherData();
          showToast(res.message || "Đã xoá câu hỏi khỏi ngân hàng ôn tập!", "success");
          render();
          if (typeof window !== "undefined") {
            requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
          }
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "✕ Xoá câu hỏi";
          showToast(err.message || "Không thể xoá câu hỏi. Vui lòng thử lại.", "error");
        }
      });
    });

    // Đổi mức độ nhận thức 1-click trực tiếp trên từng câu hỏi (không mở modal, không reload trang, giữ nguyên vị trí cuộn)
    container.querySelectorAll("[data-quick-lvl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const kind = btn.dataset.quickLvlKind;
        const qId = btn.dataset.quickLvlId;
        const nextLvl = btn.dataset.quickLvl;
        const q = (review[kind] || []).find((x) => String(x.id) === String(qId));
        if (!q) return;
        const prevLvl = normalizeLevelCode(q.cognitive_level);
        if (nextLvl === prevLvl) return;

        const toolbarEl = btn.closest(".q-level-toolbar");
        const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
        paintToolbarButtons(toolbarEl, nextLvl, true);

        try {
          const res = await api.updateReviewQuestion(topic.id, {
            kind,
            question_id: q.id,
            patch: { cognitive_level: nextLvl },
          });
          const updatedQ = res.question || { ...q, cognitive_level: nextLvl };
          const idxInRev = (review[kind] || []).findIndex((x) => String(x.id) === String(qId));
          if (idxInRev >= 0) review[kind][idxInRev] = updatedQ;
          const idxInAct = (activeLists[kind] || []).findIndex((x) => String(x.id) === String(qId));
          if (idxInAct >= 0) {
            activeLists[kind][idxInAct] = { ...activeLists[kind][idxInAct], cognitive_level: updatedQ.cognitive_level };
          }
          if (res.topic) {
            onTopicUpdated(res.topic);
          }
          clientCache.invalidateTeacherData();
          showToast("Đã cập nhật mức độ câu hỏi thành công", "success");

          if (levelFilter !== "all" && normalizeLevelCode(updatedQ.cognitive_level) !== levelFilter) {
            buildActiveLists(false);
            render();
            if (typeof window !== "undefined") {
              requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
            }
          } else {
            paintToolbarButtons(toolbarEl, normalizeLevelCode(updatedQ.cognitive_level), false);
            refreshLevelStatsBarDom();
          }
        } catch (err) {
          paintToolbarButtons(toolbarEl, prevLvl, false);
          showToast("Cập nhật mức độ thất bại. Vui lòng thử lại", "error");
        }
      });
    });

    container.querySelectorAll("[data-set-mcq-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const q = (review.mcq || []).find((x) => String(x.id) === String(btn.dataset.setMcqKey));
        if (!q) return;
        const nextIdx = Number(btn.dataset.keyIdx);
        try {
          await saveSingleQuestionToServer(
            "mcq",
            q.id,
            { correct_index: nextIdx },
            `Đã lưu đáp án ${String.fromCharCode(65 + nextIdx)}`
          );
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    container.querySelectorAll("[data-set-tf-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const q = (review.true_false || []).find((x) => String(x.id) === String(btn.dataset.setTfKey));
        if (!q) return;
        const nextStmts = (q.statements || []).map((s) =>
          s.key === btn.dataset.stmtKey ? { ...s, answer: btn.dataset.tfVal === "true" } : { ...s }
        );
        try {
          await saveSingleQuestionToServer(
            "true_false",
            q.id,
            { statements: nextStmts },
            `Đã lưu đáp án ý ${btn.dataset.stmtKey})`
          );
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    container.querySelectorAll("[data-save-sa-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const q = (review.short_answer || []).find((x) => String(x.id) === String(btn.dataset.saveSaKey));
        const inp = container.querySelector(`[data-sa-key-input="${btn.dataset.saveSaKey}"]`);
        if (!q || !inp) return;
        const parts = inp.value
          .split(/[;|]/)
          .map((s) => s.trim())
          .filter(Boolean);
        try {
          await saveSingleQuestionToServer(
            "short_answer",
            q.id,
            { accepted_answers: parts },
            "Đã lưu đáp án trả lời ngắn"
          );
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    container.querySelector("#quiz-submit-btn")?.addEventListener("click", handleSubmit);
    // Nút Làm mới câu hỏi: trộn bộ câu hỏi mới hoàn toàn!
    container.querySelector("#quiz-reset-btn")?.addEventListener("click", () => resetAttempt(activeMode, true));
    container.querySelector("#quiz-retry-btn")?.addEventListener("click", () => resetAttempt(activeMode, true));
    container.querySelector("#quiz-retry-same-btn")?.addEventListener("click", () => resetAttempt(activeMode, false));

    const toggleQuizBar = (collapsed) => {
      filterBarCollapsed = collapsed;
      const bar = container.querySelector("#quiz-sticky-bar");
      if (bar) bar.classList.toggle("is-collapsed", collapsed);
    };
    container.querySelector("#btn-collapse-quiz-bar")?.addEventListener("click", () => toggleQuizBar(true));
    container.querySelector("#btn-expand-quiz-bar")?.addEventListener("click", () => toggleQuizBar(false));

    if (!teacherBankOnly) renderHistoryBlock();
    window.dispatchEvent(new CustomEvent("sh12:refresh-sticky"));
  }

  buildActiveLists(false);
  render();
  loadAttempts();
}
