// Render & xử lý tương tác cho toàn bộ bài tập vận dụng & phiếu bảng
// trong mục "1. Lý thuyết" và "2. Hệ thống kiến thức":
// - Ô nhập đáp án (input / textarea / Đúng-Sai / Đánh dấu chéo / Chọn cột phân loại)
// - Nút "Kiểm tra đáp án" & "Làm lại" cho từng bài tập / từng bảng và toàn bài
// - Hiển thị kết quả đúng KẾ BÊN ô bài làm của học sinh với định dạng chuẩn Sinh học 12

import { escapeHtml, formatBioHtml } from "./format.js";
import { api, clientCache, withBase } from "./api.js";

// Lưu trữ bài làm và trạng thái đã kiểm tra (đồng bộ tự động lên máy chủ theo tài khoản học sinh)
const answerStore = new Map(); // fieldKey -> string | boolean | number
const checkedUnits = new Set(); // groupId or tableId
const unitStatsRegistry = new Map(); // unitId -> { unit_id, unit_title, correct_count, answered_count, total_items, wrong_count, checked }
const unitFieldKeysRegistry = new Map(); // unitId -> Array<string> (field keys thuộc đơn vị bài tập)
let _draftSaveTimer = null;

export function hydrateExerciseState({ answers = {}, checked_units = [] } = {}) {
  answerStore.clear();
  checkedUnits.clear();
  if (answers && typeof answers === "object") {
    Object.entries(answers).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") {
        answerStore.set(k, v);
      }
    });
  }
  if (Array.isArray(checked_units)) {
    checked_units.forEach((uid) => {
      if (uid) checkedUnits.add(String(uid));
    });
  }
}

export function clearExerciseState() {
  answerStore.clear();
  checkedUnits.clear();
  unitStatsRegistry.clear();
  unitFieldKeysRegistry.clear();
  if (_draftSaveTimer) {
    clearTimeout(_draftSaveTimer);
    _draftSaveTimer = null;
  }
}

export function getLessonExerciseSummary(unitIds = []) {
  let totalItems = 0;
  let answeredItems = 0;
  let correctItems = 0;
  let wrongItems = 0;
  let gradedItems = 0;
  let allUnitsReady = unitIds.length > 0;

  for (const uid of unitIds || []) {
    const rec = unitStatsRegistry.get(uid);
    if (!rec) continue;
    const tot = Math.max(0, Number(rec.total_items || 0));
    const ans = Math.min(tot, Math.max(0, Number(rec.answered_count || 0)));
    totalItems += tot;
    answeredItems += ans;
    if (ans < tot) allUnitsReady = false;
    if (checkedUnits.has(uid)) {
      const corr = Math.min(tot, Math.max(0, Number(rec.correct_count || 0)));
      gradedItems += tot;
      correctItems += corr;
      wrongItems += Math.max(0, tot - corr);
    }
  }
  const unansweredItems = Math.max(0, totalItems - answeredItems);
  const completionPct = totalItems > 0 ? Math.round((answeredItems * 1000) / totalItems) / 10 : 0;
  const accuracyPct = gradedItems > 0 ? Math.round((correctItems * 1000) / gradedItems) / 10 : null;
  return {
    totalItems,
    answeredItems,
    unansweredItems,
    correctItems,
    wrongItems,
    gradedItems,
    completionPct,
    accuracyPct,
    allUnitsReady: totalItems > 0 && allUnitsReady,
  };
}

function getFieldStatusMeta(fieldKey, val, meta, isChecked) {
  const hasVal = String(val ?? "").trim() !== "";
  if (isChecked) {
    const ev = evaluateAnswer(val, meta);
    if (ev.status === "correct") return { cls: "ex-st-correct", text: "Đúng" };
    if (ev.status === "wrong") return { cls: "ex-st-wrong", text: "Sai" };
    if (ev.status === "compare") return { cls: "ex-st-correct", text: "Đã đối chiếu" };
    return { cls: "ex-st-empty", text: "Chưa làm" };
  }
  if (hasVal) return { cls: "ex-st-answered", text: "Đã làm" };
  return { cls: "ex-st-empty", text: "Chưa làm" };
}

function cleanUnitTitle(raw, fallback) {
  const txt = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!txt) return fallback;
  return txt.length > 110 ? `${txt.slice(0, 107)}...` : txt;
}

function stripDiacritics(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function normalizeForExact(val) {
  return stripDiacritics(String(val || ""))
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCompact(val) {
  return normalizeForExact(val).replace(/\s+/g, "");
}

function evaluateAnswer(studentVal, meta) {
  const raw = String(studentVal || "").trim();
  if (!raw) {
    return { status: "empty", label: "Chưa trả lời" };
  }
  if (meta.mode === "true_false") {
    const normS = normalizeForExact(raw);
    const normA = normalizeForExact(meta.answer);
    return normS === normA
      ? { status: "correct", label: "Chính xác" }
      : { status: "wrong", label: "Chưa đúng" };
  }
  if (meta.grade_type === "exact" && Array.isArray(meta.exact) && meta.exact.length) {
    const ns = normalizeForExact(raw);
    const nsc = normalizeCompact(raw);
    const ok = meta.exact.some((cand) => {
      const nc = normalizeForExact(cand);
      const ncc = normalizeCompact(cand);
      return ns === nc || nsc === ncc;
    });
    return ok
      ? { status: "correct", label: "Chính xác" }
      : { status: "wrong", label: "Chưa đúng" };
  }
  // Câu tự luận / khái niệm / sơ đồ lai: đối chiếu trực tiếp kế bên
  // Nếu khớp sát với đáp án chuẩn thì báo Chính xác, ngược lại hiện Đáp án chuẩn để tự đối chiếu
  const ns = normalizeCompact(raw);
  const na = normalizeCompact(meta.answer || "");
  if (ns && na && ns === na) {
    return { status: "correct", label: "Chính xác" };
  }
  return { status: "compare", label: "Đối chiếu đáp án" };
}

function renderSideAnswerBox(evalRes, officialAnswer) {
  const cls =
    evalRes.status === "correct"
      ? "ex-ans-correct"
      : evalRes.status === "wrong"
      ? "ex-ans-wrong"
      : evalRes.status === "empty"
      ? "ex-ans-empty"
      : "ex-ans-compare";
  const badgeIcon =
    evalRes.status === "correct"
      ? "✓"
      : evalRes.status === "wrong"
      ? "✕"
      : evalRes.status === "empty"
      ? "•"
      : "★";
  return `
    <div class="ex-answer-side ${cls}">
      <div class="ex-answer-badge"><span>${badgeIcon}</span> ${escapeHtml(evalRes.label)}</div>
      <div class="ex-answer-text"><strong>Đáp án đúng:</strong> ${formatBioHtml(officialAnswer)}</div>
    </div>
  `;
}

function renderFieldControl(fieldKey, meta, isChecked) {
  const val = answerStore.has(fieldKey) ? String(answerStore.get(fieldKey)) : "";
  const evalRes = isChecked ? evaluateAnswer(val, meta) : null;
  const fStatus = getFieldStatusMeta(fieldKey, val, meta, isChecked);
  const stateCls = isChecked
    ? evalRes.status === "correct"
      ? "ex-input-correct"
      : evalRes.status === "wrong"
      ? "ex-input-wrong"
      : evalRes.status === "empty"
      ? "ex-input-empty"
      : "ex-input-compare"
    : val.trim()
    ? "ex-input-answered"
    : "";

  const statusPill = `<span class="ex-q-state ${fStatus.cls}" data-qstate-key="${escapeHtml(fieldKey)}">${escapeHtml(fStatus.text)}</span>`;

  if (meta.mode === "true_false") {
    const isT = val === "Đúng";
    const isF = val === "Sai";
    return `
      <div class="ex-pair ${isChecked ? "is-checked" : ""}" data-field-wrap="${escapeHtml(fieldKey)}">
        <div class="ex-student-col">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div class="ex-tf-group" data-tf-key="${escapeHtml(fieldKey)}">
              <button type="button" class="ex-tf-btn ${isT ? "selected-true" : ""}" data-tf-val="Đúng">Đúng</button>
              <button type="button" class="ex-tf-btn ${isF ? "selected-false" : ""}" data-tf-val="Sai">Sai</button>
            </div>
            ${statusPill}
          </div>
        </div>
        ${isChecked ? renderSideAnswerBox(evalRes, meta.answer) : ""}
      </div>
    `;
  }

  const placeholder = meta.placeholder || (meta.mode === "textarea" ? "Nhập lời giải / sơ đồ lai của em..." : "Nhập đáp án của em...");
  const controlHtml =
    meta.mode === "textarea"
      ? `<textarea class="form-control ex-input ${stateCls}" rows="3" data-ex-key="${escapeHtml(fieldKey)}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(val)}</textarea>`
      : `<input type="text" class="form-control ex-input ${stateCls}" data-ex-key="${escapeHtml(fieldKey)}" value="${escapeHtml(val)}" placeholder="${escapeHtml(placeholder)}" />`;

  return `
    <div class="ex-pair ${isChecked ? "is-checked" : ""}" data-field-wrap="${escapeHtml(fieldKey)}">
      <div class="ex-student-col">
        <div style="display:flex;align-items:flex-start;gap:8px;">
          <div style="flex:1;min-width:0;">${controlHtml}</div>
          ${statusPill}
        </div>
      </div>
      ${isChecked ? renderSideAnswerBox(evalRes, meta.answer) : ""}
    </div>
  `;
}

function renderActionBar(unitId, isChecked, summaryText = "") {
  const rec = unitStatsRegistry.get(unitId);
  const tot = rec ? Math.max(0, Number(rec.total_items || 0)) : 0;
  const ans = rec ? Math.min(tot, Math.max(0, Number(rec.answered_count || 0))) : 0;
  const missing = Math.max(0, tot - ans);
  const isLocked = tot > 0 && missing > 0;
  return `
    <div class="ex-action-bar" data-ex-bar="${escapeHtml(unitId)}">
      <button type="button" class="btn btn-sm btn-primary" data-ex-check="${escapeHtml(unitId)}" ${isLocked ? "disabled" : ""} title="${isLocked ? `Còn ${missing} câu chưa trả lời` : "Kiểm tra đáp án"}">
        ${isLocked ? `🔒 Kiểm tra đáp án (${ans}/${tot})` : isChecked ? "Cập nhật kết quả kiểm tra" : "Kiểm tra đáp án"}
      </button>
      ${
        isChecked
          ? `<button type="button" class="btn btn-sm btn-secondary" data-ex-hide="${escapeHtml(unitId)}">Ẩn đáp án</button>`
          : ""
      }
      <button type="button" class="btn btn-sm btn-ghost" data-ex-reset="${escapeHtml(unitId)}">Làm lại</button>
      ${
        isLocked
          ? `<span class="ex-lock-hint" data-ex-lock-hint="${escapeHtml(unitId)}">Cần hoàn thành đủ ${tot} câu (còn thiếu ${missing} câu) để mở khóa kiểm tra đáp án</span>`
          : summaryText
          ? `<span class="ex-score-pill">${escapeHtml(summaryText)}</span>`
          : ""
      }
    </div>
  `;
}

function computeGroupMetrics(itemsMeta) {
  let exactTotal = 0;
  let exactRight = 0;
  let answered = 0;
  for (const { key, meta } of itemsMeta) {
    const val = answerStore.has(key) ? String(answerStore.get(key)).trim() : "";
    if (val) answered++;
    if (meta.grade_type === "exact" || meta.mode === "true_false") {
      exactTotal++;
      if (evaluateAnswer(val, meta).status === "correct") exactRight++;
    }
  }
  const totalItems = exactTotal > 0 ? exactTotal : Math.max(1, itemsMeta.length);
  const correctCount = exactTotal > 0 ? exactRight : answered;
  return {
    exactTotal,
    exactRight,
    answered,
    totalItems,
    correctCount,
    rawTotal: itemsMeta.length,
  };
}

function computeGroupSummary(unitId, itemsMeta, unitTitle = "") {
  const m = computeGroupMetrics(itemsMeta);
  unitFieldKeysRegistry.set(unitId, {
    mode: "fields",
    keys: itemsMeta.map((x) => x.key),
  });
  unitStatsRegistry.set(unitId, {
    unit_id: unitId,
    unit_title: cleanUnitTitle(unitTitle, unitId),
    correct_count: m.correctCount,
    answered_count: m.answered,
    total_items: Math.max(1, m.rawTotal),
  });
  if (!checkedUnits.has(unitId)) return "";
  if (m.exactTotal > 0) {
    return `Đúng ${m.exactRight}/${m.exactTotal} câu chấm tự động · Đã điền ${m.answered}/${m.rawTotal}`;
  }
  return `Đã mở đáp án đối chiếu · Đã điền ${m.answered}/${m.rawTotal} mục`;
}

// ================== TABLE COLUMN & HEADER HELPERS ==================
export function resolveEffectiveHeaderRow(rows, headerCount = 1) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const hc = Math.max(1, Math.min(rows.length, Number(headerCount || 1)));
  const maxC = Math.max(1, ...rows.slice(0, hc).map((r) => (Array.isArray(r) ? r.length : 1)));
  const out = [];
  for (let ci = 0; ci < maxC; ci++) {
    let val = "";
    for (let r = hc - 1; r >= 0; r--) {
      const candidate = String(rows[r]?.[ci] ?? "").trim();
      if (candidate) {
        val = candidate;
        break;
      }
    }
    out.push(val);
  }
  return out;
}

export function detectSttColIndex(headerRow, bodyRows) {
  const hdr0 = String(headerRow?.[0] ?? "").trim().toLowerCase();
  if (/^(stt|tt|số\s*tt|số|ý|câu|mục|#)$/.test(hdr0)) return 0;
  const sample = (bodyRows || [])
    .filter((r) => Array.isArray(r) && r.length > 1)
    .slice(0, 15)
    .map((r) => String(r[0] ?? "").trim())
    .filter(Boolean);
  if (sample.length >= 2) {
    const shortToken = sample.filter((v) => /^(\d{1,3}[.)]?|[a-zA-Z][.)]|[IVX]{1,4}[.)]?)$/.test(v));
    if (shortToken.length / sample.length >= 0.6) return 0;
  }
  return -1;
}

const VALID_TABLE_ALIGNS = new Set(["left", "center", "right", "justify"]);

export function resolveCellAlign(tableMeta, rIdx, cIdx, defaultAlign = "left") {
  const cellA = tableMeta?.cell_aligns?.[`${rIdx}:${cIdx}`];
  if (VALID_TABLE_ALIGNS.has(cellA)) return cellA;
  const colA = Array.isArray(tableMeta?.col_aligns) ? tableMeta.col_aligns[cIdx] : "";
  if (VALID_TABLE_ALIGNS.has(colA)) return colA;
  const tblA = tableMeta?.text_align;
  if (VALID_TABLE_ALIGNS.has(tblA)) return tblA;
  return defaultAlign;
}

function estimateVisualTextLen(raw) {
  const s = String(raw || "")
    .replace(/\\?frac\{([^}]*)\}\{([^}]*)\}/g, (_, a, b) => (a.length >= b.length ? a : b))
    .replace(/\\?sqrt\{([^}]*)\}/g, "$1")
    .trim();
  if (!s) return 0;
  return Math.max(...s.split(/\r?\n/).map((line) => line.trim().length));
}

export function computeAutoTableColLayout(rows, colCount, opts = {}) {
  const {
    sttIdx = -1,
    checkCols = [],
    fillCols = [],
    headerRows = 1,
    forEditor = false,
  } = opts;
  const checkSet = new Set(checkCols);
  const fillSet = new Set(fillCols);
  const nCols = Math.max(1, Number(colCount || 1));

  const colScores = [];
  for (let ci = 0; ci < nCols; ci++) {
    if (ci === sttIdx) {
      colScores.push({ kind: "stt", score: 0 });
      continue;
    }
    if (checkSet.has(ci)) {
      const hdrLen = Math.max(
        ...rows.slice(0, Math.max(1, headerRows)).map((r) => estimateVisualTextLen(r?.[ci])),
        4
      );
      colScores.push({ kind: "check", score: 0, hdrLen });
      continue;
    }
    const lens = [];
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      if (!Array.isArray(r)) continue;
      if (ri >= headerRows && r.length === 1 && nCols > 1) continue;
      const l = estimateVisualTextLen(r[ci]);
      if (l > 0) lens.push(l);
    }
    lens.sort((a, b) => a - b);
    const maxL = lens.length ? lens[lens.length - 1] : 8;
    const p80 = lens.length ? lens[Math.min(lens.length - 1, Math.floor(lens.length * 0.8))] : 8;
    const effLen = Math.max(6, Math.round(p80 * 0.65 + maxL * 0.35));
    const kind = fillSet.has(ci) ? "fill" : effLen <= 16 ? "short" : effLen <= 44 ? "medium" : "long";
    const weight = Math.max(1.2, Math.min(10, Math.sqrt(effLen)));
    colScores.push({ kind, score: weight, effLen });
  }

  const totalWeight = colScores.reduce((acc, c) => acc + (c.score || 0), 0);
  const fixedColsCount = colScores.filter((c) => c.kind === "stt" || c.kind === "check").length;
  const flexColsCount = nCols - fixedColsCount;

  return colScores.map((c) => {
    if (c.kind === "stt") {
      return {
        kind: "stt",
        colAttr: forEditor ? `style="width:66px;"` : `style="width:58px;"`,
        sizeClass: "col-stt",
      };
    }
    if (c.kind === "check") {
      const wPx = forEditor
        ? Math.max(84, Math.min(132, Math.round(c.hdrLen * 7.2 + 34)))
        : Math.max(76, Math.min(126, Math.round(c.hdrLen * 6.8 + 30)));
      return {
        kind: "check",
        colAttr: `style="width:${wPx}px;"`,
        sizeClass: "col-check",
      };
    }
    if (flexColsCount <= 1 || totalWeight <= 0) {
      return {
        kind: c.kind,
        colAttr: `style="width:auto;"`,
        sizeClass: c.kind === "fill" ? "col-fill" : `col-auto-${c.kind}`,
      };
    }
    const pct = Math.max(10, Math.min(72, Math.round((c.score / totalWeight) * 100)));
    return {
      kind: c.kind,
      colAttr: `style="width:${pct}%;"`,
      sizeClass: c.kind === "fill" ? "col-fill" : `col-auto-${c.kind}`,
    };
  });
}

function renderAutoColgroupHtml(layout, extraCols = []) {
  const cols = (layout || []).map((c) => `<col ${c.colAttr} />`);
  (extraCols || []).forEach((st) => cols.push(`<col style="${st}" />`));
  return `<colgroup>${cols.join("")}</colgroup>`;
}

// ================== INTERACTIVE TABLE RENDERER ==================
function renderInteractiveTable(block, fallbackTitle = "") {
  const rows = block.rows || [];
  const inter = block.interactive;
  if (!rows.length || !inter) return "";

  const tid = inter.id;
  const isChecked = checkedUnits.has(tid);
  const mode = inter.mode;
  const tableTitle = cleanUnitTitle(inter.title || fallbackTitle, `Bảng bài tập (${tid})`);
  const alignMeta = {
    text_align: block.text_align || inter.text_align || "",
    col_aligns: block.col_aligns || inter.col_aligns || null,
    cell_aligns: block.cell_aligns || inter.cell_aligns || null,
  };
  const cellAlignStyle = (rIdx, cIdx, def = "left") => {
    const al = resolveCellAlign(alignMeta, rIdx, cIdx, def);
    return al && al !== def ? `text-align:${al};` : "";
  };

  // --- Mode 1: tf_rows (VD: 1.1 Ví dụ 2 — 4 nhận định Đúng/Sai) ---
  if (mode === "tf_rows") {
    const tfAnswers = inter.tf_answers || {};
    let rightCount = 0;
    let answeredCount = 0;
    const totalCount = Object.keys(tfAnswers).length;
    const bodyHtml = rows
      .map((r, ri) => {
        const key = `${tid}::tf::${ri}`;
        const ans = tfAnswers[String(ri)] || "";
        const val = answerStore.has(key) ? String(answerStore.get(key)) : "";
        if (val) answeredCount++;
        const evalRes = evaluateAnswer(val, { mode: "true_false", answer: ans });
        if (evalRes.status === "correct") rightCount++;
        const alSt = cellAlignStyle(ri, 1, "left");
        return `
          <tr>
            <td class="col-stt"><strong>${formatBioHtml(r[0] || "")}</strong></td>
            <td class="col-auto-long" style="white-space:pre-line;${alSt}">${formatBioHtml(r[1] || "")}</td>
            <td class="ex-table-interactive-cell col-tf-ans">
              <div class="ex-cell-pair ${isChecked ? "is-checked" : ""}">
                <div class="ex-tf-group" data-tf-key="${escapeHtml(key)}">
                  <button type="button" class="ex-tf-btn ${val === "Đúng" ? "selected-true" : ""}" data-tf-val="Đúng">Đúng</button>
                  <button type="button" class="ex-tf-btn ${val === "Sai" ? "selected-false" : ""}" data-tf-val="Sai">Sai</button>
                </div>
                ${isChecked ? renderSideAnswerBox(evalRes, ans) : ""}
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    unitFieldKeysRegistry.set(tid, {
      mode: "fields",
      keys: rows.map((_, ri) => `${tid}::tf::${ri}`),
    });
    unitStatsRegistry.set(tid, {
      unit_id: tid,
      unit_title: tableTitle,
      correct_count: rightCount,
      answered_count: answeredCount,
      total_items: Math.max(1, totalCount),
    });
    const summary = isChecked ? `Đúng ${rightCount}/${totalCount} nhận định` : "";
    const tfHdrAl = cellAlignStyle(-1, 1, "left");
    return `
      <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
        <div class="data-table-wrap" style="margin:0;">
          <table class="data-table ex-interactive-table">
            <colgroup>
              <col style="width:58px;" />
              <col style="width:auto;" />
              <col style="width:${isChecked ? "280px" : "168px"};" />
            </colgroup>
            <thead>
              <tr>
                <th class="col-stt">Ý</th>
                <th class="col-auto-long"${tfHdrAl ? ` style="${tfHdrAl}"` : ""}>Nhận định</th>
                <th class="col-tf-ans">Trả lời của học sinh${isChecked ? " &amp; Đáp án đúng kế bên" : ""}</th>
              </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        ${renderActionBar(tid, isChecked, summary)}
      </div>
    `;
  }

  // --- Mode 2: check_single (VD: 1.4 Câu 2 — đánh dấu chéo vào ví dụ là đột biến) ---
  if (mode === "check_single") {
    const [header, ...body] = rows;
    const sttIdx = detectSttColIndex(header, body);
    const checkCol = inter.check_col ?? 2;
    const checkSet = new Set((inter.check_rows || []).map(Number));
    const layout = computeAutoTableColLayout(rows, header.length, {
      sttIdx,
      checkCols: isChecked ? [] : [checkCol],
      fillCols: isChecked ? [checkCol] : [],
      headerRows: 1,
    });
    let rightCount = 0;
    let markedCount = 0;
    const totalCount = body.length;

    const bodyHtml = body
      .map((r, bi) => {
        const rowIndex = bi + 1;
        const key = `${tid}::chk::${rowIndex}`;
        const studentChecked = Boolean(answerStore.get(key));
        if (studentChecked) markedCount++;
        const shouldCheck = checkSet.has(rowIndex);
        const isCorrect = studentChecked === shouldCheck;
        if (isCorrect) rightCount++;

        const rowCells = r
          .map((c, ci) => {
            if (ci === checkCol) {
              const sideCls = isCorrect ? "ex-ans-correct" : "ex-ans-wrong";
              const officialText = shouldCheck
                ? inter.checked_label || "× Đột biến"
                : inter.unchecked_label || "Không đánh dấu";
              return `
                <td class="ex-table-interactive-cell col-check${isChecked ? " is-checked-col" : ""}">
                  <div class="ex-cell-pair ${isChecked ? "is-checked" : ""}">
                    <button type="button" class="ex-check-box ${studentChecked ? "is-marked" : ""} ${
                isChecked ? (isCorrect ? "ex-input-correct" : "ex-input-wrong") : ""
              }" data-chk-key="${escapeHtml(key)}" aria-pressed="${studentChecked ? "true" : "false"}">
                      ${studentChecked ? "✕" : ""}
                    </button>
                    ${
                      isChecked
                        ? `<div class="ex-answer-side ${sideCls}"><div class="ex-answer-badge"><span>${
                            isCorrect ? "✓" : "✕"
                          }</span> ${isCorrect ? "Đúng" : "Chưa đúng"}</div><div class="ex-answer-text"><strong>Đáp án:</strong> ${escapeHtml(
                            officialText
                          )}</div></div>`
                        : ""
                    }
                  </div>
                </td>
              `;
            }
            if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
            const alSt = cellAlignStyle(rowIndex, ci, "left");
            const sCls = layout[ci]?.sizeClass || "col-auto-medium";
            return ci === 0
              ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
              : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
          })
          .join("");
        return `<tr>${rowCells}</tr>`;
      })
      .join("");

    unitFieldKeysRegistry.set(tid, {
      mode: "any_check",
      keys: body.map((_, bi) => `${tid}::chk::${bi + 1}`),
      total: Math.max(1, totalCount),
    });
    unitStatsRegistry.set(tid, {
      unit_id: tid,
      unit_title: tableTitle,
      correct_count: rightCount,
      answered_count: markedCount > 0 ? totalCount : 0,
      total_items: Math.max(1, totalCount),
    });
    const summary = isChecked ? `Đúng ${rightCount}/${totalCount} ví dụ` : "";
    return `
      <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
        <div class="data-table-wrap" style="margin:0;">
          <table class="data-table ex-interactive-table">
            ${renderAutoColgroupHtml(layout)}
            <thead><tr>${header
              .map((c, ci) => {
                const cls = ci === sttIdx ? "col-stt" : ci === checkCol ? `col-check${isChecked ? " is-checked-col" : ""}` : (layout[ci]?.sizeClass || "col-auto-medium");
                const alSt = ci !== sttIdx && ci !== checkCol ? cellAlignStyle(0, ci, "left") : "";
                return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
              })
              .join("")}</tr></thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        ${renderActionBar(tid, isChecked, summary)}
      </div>
    `;
  }

  // --- Mode 3: check_radio (VD: 4.4 Câu 2 — đánh dấu chéo chọn 1 trong N cột) ---
  if (mode === "check_radio") {
    const headerCount = inter.header_rows || 2;
    const headerRow = resolveEffectiveHeaderRow(rows, headerCount);
    const body = rows.slice(headerCount);
    const sttIdx = detectSttColIndex(headerRow, body);
    const radioCols = inter.radio_cols || [2, 3, 4];
    const radioAnswers = inter.radio_answers || {};
    const colLabels = inter.col_labels || {};
    const layout = computeAutoTableColLayout(rows, headerRow.length, {
      sttIdx,
      checkCols: radioCols,
      headerRows: headerCount,
    });
    let rightCount = 0;
    let answeredCount = 0;
    const totalCount = Object.keys(radioAnswers).length;

    const bodyHtml = body
      .map((r, bi) => {
        const rowIndex = bi + headerCount;
        if (r.length === 1 && headerRow.length > 1) {
          const spanCols = headerRow.length + (isChecked ? 1 : 0);
          return `<tr class="ex-subhead-row"><td colspan="${spanCols}"><strong>${formatBioHtml(r[0])}</strong></td></tr>`;
        }
        if (!(String(rowIndex) in radioAnswers)) {
          const spanCols = headerRow.length + (isChecked ? 1 : 0);
          const merged = r.filter((x) => (x || "").trim()).join(" ");
          return `<tr class="ex-subhead-row"><td colspan="${spanCols}"><strong>${formatBioHtml(merged)}</strong></td></tr>`;
        }
        const key = `${tid}::rad::${rowIndex}`;
        const chosenCol = answerStore.has(key) ? Number(answerStore.get(key)) : -1;
        if (chosenCol >= 0) answeredCount++;
        const correctCol = Number(radioAnswers[String(rowIndex)]);
        const isCorrect = chosenCol === correctCol;
        if (isCorrect) rightCount++;

        const cellsHtml = r
          .map((c, ci) => {
            if (radioCols.includes(ci)) {
              const selected = chosenCol === ci;
              let extraCls = "";
              if (isChecked) {
                if (selected && isCorrect) extraCls = "ex-input-correct";
                else if (selected && !isCorrect) extraCls = "ex-input-wrong";
                else if (ci === correctCol) extraCls = "ex-radio-reveal";
              }
              return `
                <td class="col-check">
                  <button type="button" class="ex-check-box ${selected ? "is-marked" : ""} ${extraCls}" data-rad-key="${escapeHtml(
                key
              )}" data-rad-col="${ci}" aria-pressed="${selected ? "true" : "false"}">
                    ${selected ? "✕" : ""}
                  </button>
                </td>
              `;
            }
            if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
            const alSt = cellAlignStyle(rowIndex, ci, "left");
            const sCls = layout[ci]?.sizeClass || "col-auto-medium";
            return ci === 0
              ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
              : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
          })
          .join("");

        const sideCell = isChecked
          ? `<td class="ex-table-interactive-cell ex-radio-answer-col col-side-ans">
               <div class="ex-answer-side ${chosenCol === -1 ? "ex-ans-empty" : isCorrect ? "ex-ans-correct" : "ex-ans-wrong"}">
                 <div class="ex-answer-badge"><span>${chosenCol === -1 ? "•" : isCorrect ? "✓" : "✕"}</span> ${
              chosenCol === -1 ? "Chưa chọn" : isCorrect ? "Chính xác" : "Chưa đúng"
            }</div>
                 <div class="ex-answer-text"><strong>Đáp án:</strong> ${escapeHtml(colLabels[String(correctCol)] || headerRow[correctCol] || "")}</div>
               </div>
             </td>`
          : "";

        return `<tr>${cellsHtml}${sideCell}</tr>`;
      })
      .join("");

    unitFieldKeysRegistry.set(tid, {
      mode: "radio_keys",
      keys: Object.keys(radioAnswers).map((rIdx) => `${tid}::rad::${rIdx}`),
    });
    unitStatsRegistry.set(tid, {
      unit_id: tid,
      unit_title: tableTitle,
      correct_count: rightCount,
      answered_count: answeredCount,
      total_items: Math.max(1, totalCount),
    });
    const summary = isChecked ? `Đúng ${rightCount}/${totalCount} ví dụ` : "";
    return `
      <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
        <div class="data-table-wrap" style="margin:0;">
          <table class="data-table ex-interactive-table">
            ${renderAutoColgroupHtml(layout, isChecked ? ["width:205px;"] : [])}
            <thead>
              <tr>
                ${headerRow
                  .map((c, ci) => {
                    const cls = ci === sttIdx ? "col-stt" : radioCols.includes(ci) ? "col-check" : (layout[ci]?.sizeClass || "col-auto-medium");
                    const alSt = ci !== sttIdx && !radioCols.includes(ci) ? cellAlignStyle(0, ci, "left") : "";
                    return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
                  })
                  .join("")}
                ${isChecked ? `<th class="col-side-ans">Đáp án đúng</th>` : ""}
              </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        ${renderActionBar(tid, isChecked, summary)}
      </div>
    `;
  }

  // --- Mode 3b: check_multi_and_fill ---
  if (mode === "check_multi_and_fill") {
    const headerCount = inter.header_rows || 2;
    const headerRow = resolveEffectiveHeaderRow(rows, headerCount);
    const body = rows.slice(headerCount);
    const sttIdx = detectSttColIndex(headerRow, body);
    const checkCols = inter.check_cols || [2, 3, 4, 5];
    const textCol = inter.text_col ?? 6;
    const colLabels = inter.col_labels || {};
    const rowAnswers = inter.row_answers || {};
    const layout = computeAutoTableColLayout(rows, headerRow.length, {
      sttIdx,
      checkCols,
      fillCols: [textCol],
      headerRows: headerCount,
    });
    let rightRows = 0;
    let answeredRows = 0;
    const totalRows = Object.keys(rowAnswers).length;

    const bodyHtml = body
      .map((r, bi) => {
        const rowIndex = bi + headerCount;
        const rowMeta = rowAnswers[String(rowIndex)] || { checks: [], text: "", exact: [] };
        const expectedSet = new Set((rowMeta.checks || []).map(Number));
        const textKey = `${tid}::mtxt::${rowIndex}`;
        const studentText = answerStore.has(textKey) ? String(answerStore.get(textKey)) : "";

        let checksAllMatch = true;
        let anyChecked = false;
        for (const ci of checkCols) {
          const cKey = `${tid}::mchk::${rowIndex}:${ci}`;
          const isMarked = Boolean(answerStore.get(cKey));
          if (isMarked) anyChecked = true;
          if (isMarked !== expectedSet.has(ci)) checksAllMatch = false;
        }
        if (anyChecked || studentText.trim()) answeredRows++;
        const textEval = evaluateAnswer(studentText, {
          mode: "input",
          answer: rowMeta.text || "",
          exact: rowMeta.exact,
          grade_type: rowMeta.exact?.length ? "exact" : "compare",
        });
        const rowAllRight = checksAllMatch && textEval?.status === "correct";
        if (rowAllRight) rightRows++;

        const cellsHtml = r
          .map((c, ci) => {
            if (checkCols.includes(ci)) {
              const cKey = `${tid}::mchk::${rowIndex}:${ci}`;
              const selected = Boolean(answerStore.get(cKey));
              const shouldMark = expectedSet.has(ci);
              let extraCls = "";
              if (isChecked) {
                if (selected && shouldMark) extraCls = "ex-input-correct";
                else if (selected && !shouldMark) extraCls = "ex-input-wrong";
                else if (!selected && shouldMark) extraCls = "ex-radio-reveal";
              }
              return `
                <td class="col-check">
                  <button type="button" class="ex-check-box ${selected ? "is-marked" : ""} ${extraCls}" data-chk-key="${escapeHtml(
                cKey
              )}" aria-pressed="${selected ? "true" : "false"}">
                    ${selected ? "✕" : ""}
                  </button>
                </td>
              `;
            }
            if (ci === textCol) {
              const tCls = isChecked
                ? textEval.status === "correct"
                  ? "ex-input-correct"
                  : textEval.status === "wrong"
                  ? "ex-input-wrong"
                  : textEval.status === "empty"
                  ? "ex-input-empty"
                  : "ex-input-compare"
                : "";
              const causeNames = (rowMeta.checks || []).map((col) => colLabels[String(col)] || headerRow[col] || "").filter(Boolean).join(" + ");
              const fullOfficial = `Nguyên nhân: ${causeNames}\nPhương pháp: ${rowMeta.text || ""}`;
              const combinedEval = isChecked
                ? rowAllRight
                  ? { status: "correct", label: "Chính xác" }
                  : { status: checksAllMatch ? textEval.status : "wrong", label: checksAllMatch ? textEval.label : "Đối chiếu đáp án" }
                : null;
              return `
                <td class="ex-table-interactive-cell col-fill">
                  <div class="ex-cell-pair ${isChecked ? "is-checked" : ""}">
                    <div class="ex-student-col">
                      <input type="text" class="form-control ex-input ex-table-input ${tCls}" data-ex-key="${escapeHtml(
                textKey
              )}" value="${escapeHtml(studentText)}" placeholder="Nhập phương pháp..." />
                    </div>
                    ${isChecked ? renderSideAnswerBox(combinedEval, fullOfficial) : ""}
                  </div>
                </td>
              `;
            }
            if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
            const alSt = cellAlignStyle(rowIndex, ci, "left");
            const sCls = layout[ci]?.sizeClass || "col-auto-medium";
            return ci === 0
              ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
              : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
          })
          .join("");
        return `<tr>${cellsHtml}</tr>`;
      })
      .join("");

    unitFieldKeysRegistry.set(tid, {
      mode: "multi_and_fill",
      rows: Object.keys(rowAnswers).map((rIdx) => ({
        textKey: `${tid}::mtxt::${rIdx}`,
        chkKeys: checkCols.map((ci) => `${tid}::mchk::${rIdx}:${ci}`),
      })),
    });
    unitStatsRegistry.set(tid, {
      unit_id: tid,
      unit_title: tableTitle,
      correct_count: rightRows,
      answered_count: answeredRows,
      total_items: Math.max(1, totalRows),
    });
    const summary = isChecked ? `Đúng trọn vẹn ${rightRows}/${totalRows} bệnh` : "";
    return `
      <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
        <div class="data-table-wrap" style="margin:0;">
          <table class="data-table ex-interactive-table">
            ${renderAutoColgroupHtml(layout)}
            <thead><tr>${headerRow
              .map((c, ci) => {
                const cls = ci === sttIdx ? "col-stt" : checkCols.includes(ci) ? "col-check" : ci === textCol ? "col-fill" : (layout[ci]?.sizeClass || "col-auto-medium");
                const alSt = ci !== sttIdx && !checkCols.includes(ci) ? cellAlignStyle(0, ci, "left") : "";
                return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
              })
              .join("")}</tr></thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        ${renderActionBar(tid, isChecked, summary)}
      </div>
    `;
  }

  // --- Mode 3c: check_multi ---
  if (mode === "check_multi") {
    const headerCount = inter.header_rows || 2;
    const headerRow = resolveEffectiveHeaderRow(rows, headerCount);
    const body = rows.slice(headerCount);
    const sttIdx = detectSttColIndex(headerRow, body);
    const checkCols = inter.check_cols || [];
    const colLabels = inter.col_labels || {};
    const rowAnswers = inter.row_answers || {};
    const layout = computeAutoTableColLayout(rows, headerRow.length, {
      sttIdx,
      checkCols,
      headerRows: headerCount,
    });
    let rightRows = 0;
    let answeredRows = 0;
    const totalRows = Object.keys(rowAnswers).length;

    const bodyHtml = body
      .map((r, bi) => {
        const rowIndex = bi + headerCount;
        const expected = rowAnswers[String(rowIndex)];
        if (!expected) {
          const spanCols = headerRow.length + (isChecked ? 1 : 0);
          const merged = r.filter((x) => (x || "").trim()).join(" ");
          return `<tr class="ex-subhead-row"><td colspan="${spanCols}"><strong>${formatBioHtml(merged)}</strong></td></tr>`;
        }
        const expectedCols = Array.isArray(expected) ? expected : expected.cols || [];
        const noteText = Array.isArray(expected) ? "" : expected.note || "";
        const expectedSet = new Set(expectedCols.map(Number));
        let allMatch = true;
        let anyPicked = false;
        for (const ci of checkCols) {
          const cKey = `${tid}::cm::${rowIndex}:${ci}`;
          const marked = Boolean(answerStore.get(cKey));
          if (marked) anyPicked = true;
          if (marked !== expectedSet.has(ci)) allMatch = false;
        }
        if (anyPicked) answeredRows++;
        if (allMatch) rightRows++;

        const cellsHtml = r
          .map((c, ci) => {
            if (checkCols.includes(ci)) {
              const cKey = `${tid}::cm::${rowIndex}:${ci}`;
              const selected = Boolean(answerStore.get(cKey));
              const shouldMark = expectedSet.has(ci);
              let extraCls = "";
              if (isChecked) {
                if (selected && shouldMark) extraCls = "ex-input-correct";
                else if (selected && !shouldMark) extraCls = "ex-input-wrong";
                else if (!selected && shouldMark) extraCls = "ex-radio-reveal";
              }
              return `
                <td class="col-check">
                  <button type="button" class="ex-check-box ${selected ? "is-marked" : ""} ${extraCls}" data-chk-key="${escapeHtml(
                cKey
              )}" aria-pressed="${selected ? "true" : "false"}">
                    ${selected ? "✕" : ""}
                  </button>
                </td>
              `;
            }
            if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
            const alSt = cellAlignStyle(rowIndex, ci, "left");
            const sCls = layout[ci]?.sizeClass || "col-auto-medium";
            return ci === 0
              ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
              : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
          })
          .join("");

        const officialLabels = expectedCols.map((col) => colLabels[String(col)] || headerRow[col] || "").filter(Boolean).join(", ");
        const fullAns = noteText ? `${officialLabels} (${noteText})` : officialLabels;
        const sideCell = isChecked
          ? `<td class="ex-table-interactive-cell ex-radio-answer-col col-side-ans">
               <div class="ex-answer-side ${!anyPicked ? "ex-ans-empty" : allMatch ? "ex-ans-correct" : "ex-ans-wrong"}">
                 <div class="ex-answer-badge"><span>${!anyPicked ? "•" : allMatch ? "✓" : "✕"}</span> ${
              !anyPicked ? "Chưa chọn" : allMatch ? "Chính xác" : "Chưa đúng"
            }</div>
                 <div class="ex-answer-text"><strong>Đáp án:</strong> ${escapeHtml(fullAns)}</div>
               </div>
             </td>`
          : "";

        return `<tr>${cellsHtml}${sideCell}</tr>`;
      })
      .join("");

    unitFieldKeysRegistry.set(tid, {
      mode: "multi_rows",
      rows: Object.keys(rowAnswers).map((rIdx) => checkCols.map((ci) => `${tid}::cm::${rIdx}:${ci}`)),
    });
    unitStatsRegistry.set(tid, {
      unit_id: tid,
      unit_title: tableTitle,
      correct_count: rightRows,
      answered_count: answeredRows,
      total_items: Math.max(1, totalRows),
    });
    const summary = isChecked ? `Đúng ${rightRows}/${totalRows} dòng` : "";
    return `
      <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
        <div class="data-table-wrap" style="margin:0;">
          <table class="data-table ex-interactive-table">
            ${renderAutoColgroupHtml(layout, isChecked ? ["width:205px;"] : [])}
            <thead>
              <tr>
                ${headerRow
                  .map((c, ci) => {
                    const cls = ci === sttIdx ? "col-stt" : checkCols.includes(ci) ? "col-check" : (layout[ci]?.sizeClass || "col-auto-medium");
                    const alSt = ci !== sttIdx && !checkCols.includes(ci) ? cellAlignStyle(0, ci, "left") : "";
                    return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
                  })
                  .join("")}
                ${isChecked ? `<th class="col-side-ans">Đáp án đúng</th>` : ""}
              </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        ${renderActionBar(tid, isChecked, summary)}
      </div>
    `;
  }

  // --- Mode 4: fill (Bảng điền khuyết / khái niệm / sơ đồ lai / tính toán) ---
  const headerCount = inter.header_rows || 1;
  const headerRow = resolveEffectiveHeaderRow(rows, headerCount);
  const body = rows.slice(headerCount);
  const sttIdx = detectSttColIndex(headerRow, body);
  const answersMap = inter.answers || {};
  const fillColSet = new Set();
  Object.keys(answersMap).forEach((coord) => {
    const ci = Number(String(coord).split(":")[1]);
    if (Number.isInteger(ci)) fillColSet.add(ci);
  });
  const layout = computeAutoTableColLayout(rows, headerRow.length, {
    sttIdx,
    fillCols: Array.from(fillColSet),
    headerRows: headerCount,
  });
  const trackedItems = [];

  const bodyHtml = body
    .map((r, bi) => {
      const rowIndex = bi + headerCount;
      if (r.length === 1 && headerRow.length > 1) {
        return `<tr class="ex-subhead-row"><td colspan="${headerRow.length}"><strong>${formatBioHtml(r[0])}</strong></td></tr>`;
      }
      const cellsHtml = r
        .map((c, ci) => {
          const coord = `${rowIndex}:${ci}`;
          const cellMeta = answersMap[coord];
          if (cellMeta) {
            const fieldKey = `${tid}::cell::${coord}`;
            const meta = {
              mode: cellMeta.multiline ? "textarea" : "input",
              answer: cellMeta.answer,
              exact: cellMeta.exact,
              grade_type: cellMeta.grade_type || "compare",
            };
            trackedItems.push({ key: fieldKey, meta });
            const val = answerStore.has(fieldKey) ? String(answerStore.get(fieldKey)) : "";
            const evalRes = isChecked ? evaluateAnswer(val, meta) : null;
            const stateCls = isChecked
              ? evalRes.status === "correct"
                ? "ex-input-correct"
                : evalRes.status === "wrong"
                ? "ex-input-wrong"
                : evalRes.status === "empty"
                ? "ex-input-empty"
                : "ex-input-compare"
              : "";
            const trimmed = String(c || "").trim();
            const hasHintPrefix = trimmed && !/^[\.\…\_\-]+$/.test(trimmed) && !/^\/[\.\s\/]+\/$/.test(trimmed);
            const placeholder = hasHintPrefix ? trimmed : "Nhập đáp án...";
            const alSt = cellAlignStyle(rowIndex, ci, "left");
            const inputEl = cellMeta.multiline
              ? `<textarea class="form-control ex-input ex-table-input ${stateCls}" rows="2" style="${alSt}" data-ex-key="${escapeHtml(
                  fieldKey
                )}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(val)}</textarea>`
              : `<input type="text" class="form-control ex-input ex-table-input ${stateCls}" style="${alSt}" data-ex-key="${escapeHtml(
                  fieldKey
                )}" value="${escapeHtml(val)}" placeholder="${escapeHtml(placeholder)}" />`;

            return `
              <td class="ex-table-interactive-cell col-fill"${alSt ? ` style="${alSt}"` : ""}>
                <div class="ex-cell-pair ${isChecked ? "is-checked" : ""}">
                  <div class="ex-student-col">${inputEl}</div>
                  ${isChecked ? renderSideAnswerBox(evalRes, cellMeta.answer) : ""}
                </div>
              </td>
            `;
          }
          if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
          const alSt = cellAlignStyle(rowIndex, ci, "left");
          const sCls = layout[ci]?.sizeClass || "col-auto-medium";
          return ci === 0
            ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
            : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
        })
        .join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("");

  const summary = computeGroupSummary(tid, trackedItems, tableTitle);
  return `
    <div class="ex-block-card" data-ex-unit="${escapeHtml(tid)}">
      <div class="data-table-wrap" style="margin:0;">
        <table class="data-table ex-interactive-table">
          ${renderAutoColgroupHtml(layout)}
          <thead><tr>${headerRow
            .map((c, ci) => {
              const cls = ci === sttIdx ? "col-stt" : (layout[ci]?.sizeClass || "col-auto-medium");
              const alSt = ci !== sttIdx ? cellAlignStyle(0, ci, "left") : "";
              return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
            })
            .join("")}</tr></thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>
      ${renderActionBar(tid, isChecked, summary)}
    </div>
  `;
}

// ================== PLAIN TABLE RENDERER (không có interactive metadata) ==================
export function buildTableMergeLookup(rows, merges) {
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

function renderPlainTable(rows, editableEmptyCells = false, merges = null, tableMeta = null) {
  if (!rows || !rows.length) return "";
  const { colCount, masterMap, coveredSet, cleanMerges } = buildTableMergeLookup(rows, merges);
  const sttIdx = detectSttColIndex(rows[0], rows.slice(1));
  const layout = computeAutoTableColLayout(rows, colCount, { sttIdx, headerRows: 1 });
  const cellAlignStyle = (rIdx, cIdx, def = "left") => {
    const al = resolveCellAlign(tableMeta, rIdx, cIdx, def);
    return al && al !== def ? `text-align:${al};` : "";
  };

  if (!cleanMerges.length) {
    const [header, ...body] = rows;
    return `
      <div class="data-table-wrap" style="margin:12px 0;">
        <table class="data-table">
          ${renderAutoColgroupHtml(layout)}
          <thead>
            <tr>${header
              .map((c, ci) => {
                const cls = ci === sttIdx ? "col-stt" : (layout[ci]?.sizeClass || "col-auto-medium");
                const alSt = ci !== sttIdx ? cellAlignStyle(0, ci, "left") : "";
                return `<th class="${cls}"${alSt ? ` style="${alSt}"` : ""}>${formatBioHtml(c)}</th>`;
              })
              .join("")}</tr>
          </thead>
          <tbody>
            ${body
              .map(
                (r, bi) => `
                <tr>
                  ${r
                    .map((c, ci) => {
                      const rowIdx = bi + 1;
                      const trimmed = (c || "").trim();
                      const alSt = ci === sttIdx ? "" : cellAlignStyle(rowIdx, ci, "left");
                      const sCls = layout[ci]?.sizeClass || "col-auto-medium";
                      if (editableEmptyCells && (!trimmed || /^[\.\…\_\-]+$/.test(trimmed))) {
                        return `<td class="col-fill"${alSt ? ` style="${alSt}"` : ""}><input type="text" class="form-control form-control-sm" style="min-width:100px;${alSt}" placeholder="Nhập nội dung..." /></td>`;
                      }
                      if (ci === sttIdx) return `<td class="col-stt"><strong>${formatBioHtml(c)}</strong></td>`;
                      return ci === 0
                        ? `<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}><strong>${formatBioHtml(c)}</strong></td>`
                        : `<td class="${sCls}" style="white-space:pre-line;${alSt}">${formatBioHtml(c)}</td>`;
                    })
                    .join("")}
                </tr>
              `
              )
              .join("")}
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
      const val = Array.isArray(r) && cIdx < r.length ? r[cIdx] : "";
      const trimmed = String(val || "").trim();
      const sttCls = cIdx === sttIdx && (!m || m.cs === 1) ? "col-stt" : "";
      const alSt = sttCls ? "" : cellAlignStyle(rIdx, cIdx, "left");
      const sCls = sttCls || layout[cIdx]?.sizeClass || "col-auto-medium";
      if (isTh) {
        const clsList = [hasHeaderRowSpan ? "q-tbl-hdr-cell" : "", sCls].filter(Boolean).join(" ");
        const clsAttr = clsList ? ` class="${clsList}"` : "";
        cells.push(`<th${clsAttr}${alSt ? ` style="${alSt}"` : ""}${attrs.length ? " " + attrs.join(" ") : ""}>${formatBioHtml(val)}</th>`);
      } else if (editableEmptyCells && (!trimmed || /^[\.\…\_\-]+$/.test(trimmed))) {
        cells.push(`<td class="col-fill"${alSt ? ` style="${alSt}"` : ""}${attrs.length ? " " + attrs.join(" ") : ""}><input type="text" class="form-control form-control-sm" style="min-width:100px;${alSt}" placeholder="Nhập nội dung..." /></td>`);
      } else if (sttCls) {
        cells.push(`<td class="col-stt"${attrs.length ? " " + attrs.join(" ") : ""}><strong>${formatBioHtml(val)}</strong></td>`);
      } else if (cIdx === 0) {
        cells.push(`<td class="col-label ${sCls}"${alSt ? ` style="${alSt}"` : ""}${attrs.length ? " " + attrs.join(" ") : ""}><strong>${formatBioHtml(val)}</strong></td>`);
      } else {
        cells.push(`<td class="${sCls}" style="white-space:pre-line;${alSt}"${attrs.length ? " " + attrs.join(" ") : ""}>${formatBioHtml(val)}</td>`);
      }
    }
    return cells.join("");
  };

  if (hasHeaderRowSpan) {
    return `
      <div class="data-table-wrap" style="margin:12px 0;">
        <table class="data-table has-merged-cells">
          ${renderAutoColgroupHtml(layout)}
          <tbody>
            ${rows.map((r, rIdx) => `<tr class="${rIdx === 0 ? "q-tbl-hdr-row" : ""}">${renderRowCells(r, rIdx, rIdx === 0)}</tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  return `
    <div class="data-table-wrap" style="margin:12px 0;">
      <table class="data-table has-merged-cells">
        ${renderAutoColgroupHtml(layout)}
        <thead>
          <tr>${renderRowCells(rows[0], 0, true)}</tr>
        </thead>
        <tbody>
          ${rows.slice(1).map((r, i) => `<tr>${renderRowCells(r, i + 1, false)}</tr>`).join("")}
        </tbody>
      </table>
    </div>
  `;
}

// ================== RICH THEORY STYLING HELPERS (100% backward-compatible) ==================
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FONT_FAMILY_CSS = {
  sans: "'Inter', 'Be Vietnam Pro', -apple-system, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
};

function safeHexColor(val) {
  const s = String(val || "").trim();
  return SAFE_HEX_COLOR_RE.test(s) ? s : "";
}

function toRomanNumeral(num) {
  const n = Math.max(1, Math.min(50, Number(num) || 1));
  const map = [
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let rem = n;
  let out = "";
  for (const [v, sym] of map) {
    while (rem >= v) {
      out += sym;
      rem -= v;
    }
  }
  return out;
}

export function computeSectionAutoNumbers(sections = []) {
  let majorCount = 0;
  let subCount = 0;
  let minorCount = 0;
  return (sections || []).map((sec) => {
    const st = sec?.sec_style;
    if (!st || !st.auto_number) return "";
    const lvl = st.level || "h2";
    if (lvl === "major") {
      majorCount += 1;
      subCount = 0;
      minorCount = 0;
      return `${toRomanNumeral(majorCount)}. `;
    }
    if (lvl === "h1" || lvl === "h2") {
      subCount += 1;
      minorCount = 0;
      return `${subCount}. `;
    }
    minorCount += 1;
    return `${Math.max(1, subCount)}.${minorCount}. `;
  });
}

export function getSectionRenderMeta(sec, autoPrefix = "") {
  const st = sec?.sec_style;
  const headingText = String(sec?.heading || "");
  if (!st || typeof st !== "object" || !Object.keys(st).length) {
    return {
      sectionClass: "",
      sectionInlineStyle: "",
      headingClass: "",
      headingInlineStyle: "",
      displayHeadingHtml: formatBioHtml(headingText),
    };
  }
  const lvl = ["major", "h1", "h2", "h3"].includes(st.level) ? st.level : "h2";
  const secCls = [`theory-sec-lvl-${lvl}`];
  const secStyleParts = [];
  if (st.space_before !== undefined && st.space_before !== null && Number(st.space_before) >= 0) {
    secStyleParts.push(`margin-top:${Math.min(72, Math.round(Number(st.space_before)))}px`);
  }
  if (st.space_after !== undefined && st.space_after !== null && Number(st.space_after) >= 0) {
    secStyleParts.push(`margin-bottom:${Math.min(72, Math.round(Number(st.space_after)))}px`);
  }

  const hCls = [`theory-h-lvl-${lvl}`];
  if (st.border && ["none", "left", "bottom", "box"].includes(st.border)) {
    hCls.push(`theory-h-border-${st.border}`);
  }
  const hStyleParts = [];
  const col = safeHexColor(st.color);
  const bg = safeHexColor(st.bg);
  if (col) hStyleParts.push(`color:${col}`);
  if (bg) {
    hStyleParts.push(`background:${bg}`);
    hCls.push("theory-h-has-bg");
  }
  if (st.font_size && Number(st.font_size) >= 12 && Number(st.font_size) <= 36) {
    hStyleParts.push(`font-size:${Math.round(Number(st.font_size))}px`);
  }
  if (st.font_family && FONT_FAMILY_CSS[st.font_family]) {
    hStyleParts.push(`font-family:${FONT_FAMILY_CSS[st.font_family]}`);
  }
  if (st.bold === false) hStyleParts.push("font-weight:500");
  else if (st.bold === true) hStyleParts.push("font-weight:800");
  if (st.align && ["left", "center", "right", "justify"].includes(st.align)) {
    hStyleParts.push(`text-align:${st.align}`);
    if (st.align !== "left") hCls.push(`theory-h-align-${st.align}`);
  }

  const hasExistingPrefix =
    autoPrefix &&
    /^(?:[IVXLCDM]+|\d+(?:\.\d+)*)\.\s*/i.test(headingText.trim());
  const prefixHtml = autoPrefix && !hasExistingPrefix ? `<span class="theory-sec-autonum">${escapeHtml(autoPrefix)}</span>` : "";

  return {
    sectionClass: secCls.join(" "),
    sectionInlineStyle: secStyleParts.join(";"),
    headingClass: hCls.join(" "),
    headingInlineStyle: hStyleParts.join(";"),
    displayHeadingHtml: `${prefixHtml}${formatBioHtml(headingText)}`,
  };
}

function buildRichBlockInlineStyle(b) {
  const st = b?.style;
  if (!st || typeof st !== "object") return "";
  const parts = [];
  if (st.italic) parts.push("font-style:italic");
  const decs = [];
  if (st.underline) decs.push("underline");
  if (st.strike) decs.push("line-through");
  if (decs.length) parts.push(`text-decoration:${decs.join(" ")}`);
  if (st.font_size && Number(st.font_size) >= 11 && Number(st.font_size) <= 36) {
    parts.push(`font-size:${Math.round(Number(st.font_size))}px`);
  }
  if (st.font_family && FONT_FAMILY_CSS[st.font_family]) {
    parts.push(`font-family:${FONT_FAMILY_CSS[st.font_family]}`);
  }
  const col = safeHexColor(st.color);
  const bg = safeHexColor(st.bg);
  if (col) parts.push(`color:${col}`);
  if (bg) parts.push(`background:${bg}`);
  if (st.align && ["left", "center", "right", "justify"].includes(st.align)) {
    parts.push(`text-align:${st.align}`);
  }
  return parts.join(";");
}

// ================== MAIN BLOCKS RENDERER ==================
export function collectInteractiveUnitIds(blocks) {
  const ids = new Set();
  for (const b of blocks || []) {
    if (b.interactive?.id) ids.add(b.interactive.id);
    if (b.exercise?.group) ids.add(b.exercise.group);
    if (b.exercise_group?.id) ids.add(b.exercise_group.id);
  }
  return Array.from(ids);
}

export function renderInteractiveToolbar(allUnitIds, label = "bài học này") {
  if (!allUnitIds.length) return "";
  const allChecked = allUnitIds.every((id) => checkedUnits.has(id));
  const summary = getLessonExerciseSummary(allUnitIds);
  const lockAll = summary.totalItems > 0 && summary.unansweredItems > 0;
  return `
    <div class="ex-master-toolbar" data-ex-master-bar>
      <div class="ex-master-info">
        <strong>Bài tập tương tác trong ${escapeHtml(label)}:</strong>
        <span data-ex-master-meta>Đã trả lời <strong>${summary.answeredItems}/${summary.totalItems}</strong> câu (${summary.completionPct}%)${summary.accuracyPct !== null ? ` · Tỷ lệ đúng: <strong>${summary.accuracyPct}%</strong>` : " · Hoàn thành đủ tất cả câu để mở khóa kiểm tra đáp án"}</span>
      </div>
      <div class="ex-master-actions">
        <button type="button" class="btn btn-sm btn-primary" data-ex-check-all="1" ${lockAll ? "disabled" : ""} title="${lockAll ? `Còn ${summary.unansweredItems} câu chưa trả lời` : "Kiểm tra tất cả đáp án"}">
          ${lockAll ? `🔒 Kiểm tra tất cả (${summary.answeredItems}/${summary.totalItems})` : allChecked ? "Cập nhật kiểm tra tất cả" : "Kiểm tra tất cả đáp án"}
        </button>
        ${
          allChecked
            ? `<button type="button" class="btn btn-sm btn-secondary" data-ex-hide-all="1">Ẩn tất cả đáp án</button>`
            : ""
        }
        <button type="button" class="btn btn-sm btn-ghost" data-ex-reset-all="1">Làm lại tất cả</button>
      </div>
    </div>
  `;
}

export function renderDocumentBlocksInteractive(blocks, editableEmptyCells = false) {
  if (!blocks || !blocks.length) return "";

  // Xác định block cuối cùng của mỗi group exercise để đặt thanh nút "Kiểm tra đáp án" ngay sau nhóm đó
  const lastIndexByGroup = new Map();
  const itemsByGroup = new Map();
  const titleByGroup = new Map();
  let lastPromptTitle = "";

  blocks.forEach((b, idx) => {
    if (b.type === "paragraph" && (b.text || "").trim()) {
      const txt = b.text.trim();
      if (b.is_bold || /^(Câu|Ví dụ|Bài|Hoạt động|Phiếu|Bảng)\s*\d*/i.test(txt)) {
        lastPromptTitle = txt;
      }
    }
    if (b.exercise?.group) {
      const g = b.exercise.group;
      lastIndexByGroup.set(g, idx);
      if (!itemsByGroup.has(g)) itemsByGroup.set(g, []);
      if (!titleByGroup.has(g)) titleByGroup.set(g, b.exercise.title || lastPromptTitle || b.text || g);
      itemsByGroup.get(g).push({ key: b.exercise.id, meta: b.exercise });
    }
  });

  let rollingHeading = "";
  let numberedCounter = 0;
  let prevNumberedIndent = -1;
  return blocks
    .map((b, idx) => {
      if (b.hidden_by_group) return "";

      if ((b.type === "paragraph" || b.type === "text") && (b.text || "").trim()) {
        const txt = b.text.trim();
        if (b.is_bold || /^(Câu|Ví dụ|Bài|Hoạt động|Phiếu|Bảng)\s*\d*/i.test(txt)) {
          rollingHeading = txt;
        }
      }

      const indentLvl = Math.max(0, Math.min(3, Number(b.indent || 0)));
      const indentCls = indentLvl > 0 ? ` prose-indent-${indentLvl}` : "";
      if (b.block_kind !== "numbered" || indentLvl !== prevNumberedIndent) {
        numberedCounter = 0;
        prevNumberedIndent = -1;
      }

      let html = "";
      if (b.type === "image") {
        const hasCustomW = b.width !== undefined && b.width !== null && Number(b.width) > 0;
        const hasCustomAlign = b.align === "left" || b.align === "center" || b.align === "right";
        if (!hasCustomW && !hasCustomAlign) {
          html = `
            <figure class="lesson-hero-figure${indentCls}">
              <img src="${withBase(b.src)}" alt="${escapeHtml(b.caption || "Hình minh họa Sinh học 12")}" loading="lazy" />
              ${b.caption ? `<figcaption>${formatBioHtml(b.caption)}</figcaption>` : ""}
            </figure>
          `;
        } else {
          const align = hasCustomAlign ? b.align : "center";
          const w = hasCustomW ? Math.max(140, Math.min(900, Number(b.width))) : null;
          html = `
            <div class="theory-img-row is-align-${align}${indentCls}">
              <figure class="lesson-hero-figure theory-img-fig"${w ? ` style="width:${w}px;max-width:100%;"` : ""}>
                <img src="${withBase(b.src)}" alt="${escapeHtml(b.caption || "Hình minh họa Sinh học 12")}" loading="lazy"${w ? ` style="width:100%;height:auto;max-height:none;"` : ""} />
                ${b.caption ? `<figcaption>${formatBioHtml(b.caption)}</figcaption>` : ""}
              </figure>
            </div>
          `;
        }
      } else if (b.type === "table") {
        const extraImgs = (b.images || [])
          .map(
            (src) => `
            <figure class="lesson-hero-figure" style="margin:10px 0;">
              <img src="${withBase(src)}" alt="Hình minh họa" loading="lazy" />
            </figure>
          `
          )
          .join("");
        const tblHtml =
          (b.interactive ? renderInteractiveTable(b, rollingHeading) : renderPlainTable(b.rows, editableEmptyCells, b.merges, b)) +
          extraImgs;
        html = indentCls ? `<div class="${indentCls.trim()}">${tblHtml}</div>` : tblHtml;
      } else {
        const rawText = String(b.text || "");
        const kind = b.block_kind || "";
        const st = b.style || null;
        const hasRichMeta = Boolean(kind || indentLvl > 0 || (st && Object.keys(st).length > 0));

        if (!hasRichMeta) {
          const textHtml = formatBioHtml(rawText);
          const isBullet = /^[-–+•]\s*/.test(rawText);
          if (b.is_bold) html = `<p class="prose-p-bold">${textHtml}</p>`;
          else if (isBullet) html = `<p class="prose-bullet">${textHtml}</p>`;
          else html = `<p class="prose-p">${textHtml}</p>`;
        } else {
          const inlineStyle = buildRichBlockInlineStyle(b);
          const bgCls = st && safeHexColor(st.bg) ? " prose-has-bg" : "";
          const borderCls = st?.border && st.border !== "none" ? ` prose-border-${st.border}` : "";
          const styleAttr = inlineStyle ? ` style="${inlineStyle}"` : "";
          const boldCls = b.is_bold ? " is-bold" : "";

          if (kind === "h1" || kind === "h2" || kind === "h3") {
            const tag = kind === "h1" ? "h4" : kind === "h2" ? "h5" : "h6";
            html = `<${tag} class="prose-subhead prose-sub-${kind}${boldCls}${indentCls}${bgCls}${borderCls}"${styleAttr}>${formatBioHtml(rawText)}</${tag}>`;
          } else if (kind === "numbered") {
            numberedCounter += 1;
            prevNumberedIndent = indentLvl;
            const stripped = rawText.replace(/^\d+[.)]\s*/, "");
            html = `<p class="prose-numbered${boldCls}${indentCls}${bgCls}${borderCls}"${styleAttr}><span class="prose-num-marker">${numberedCounter}.</span><span class="prose-num-body">${formatBioHtml(stripped)}</span></p>`;
          } else if (kind === "note") {
            const tone = ["teal", "amber", "blue", "rose"].includes(st?.note_tone) ? st.note_tone : "teal";
            html = `<div class="prose-callout prose-note is-tone-${tone}${boldCls}${indentCls}${borderCls}"${styleAttr}><span class="prose-callout-ico" aria-hidden="true">📝</span><div class="prose-callout-body">${formatBioHtml(rawText)}</div></div>`;
          } else if (kind === "highlight") {
            const tone = ["teal", "amber", "blue", "rose"].includes(st?.note_tone) ? st.note_tone : "amber";
            html = `<div class="prose-callout prose-highlight is-tone-${tone}${boldCls}${indentCls}${borderCls}"${styleAttr}><span class="prose-callout-ico" aria-hidden="true">★</span><div class="prose-callout-body">${formatBioHtml(rawText)}</div></div>`;
          } else if (kind === "formula") {
            html = `<div class="prose-formula-box${boldCls}${indentCls}${borderCls}"${styleAttr}>${formatBioHtml(rawText)}</div>`;
          } else {
            const isBullet = kind === "bullet" || /^[-–+•]\s*/.test(rawText);
            const baseCls = b.is_bold ? "prose-p-bold" : isBullet ? "prose-bullet" : "prose-p";
            const outText = kind === "bullet" && !/^[-–+•]\s*/.test(rawText) && rawText.trim() ? `- ${rawText}` : rawText;
            html = `<p class="${baseCls}${indentCls}${bgCls}${borderCls}"${styleAttr}>${formatBioHtml(outText)}</p>`;
          }
        }
      }

      // Gắn ô nhập đơn lẻ cho câu hỏi dạng paragraph
      if (b.exercise) {
        const ex = b.exercise;
        const isChecked = checkedUnits.has(ex.group);
        const isLastInGroup = lastIndexByGroup.get(ex.group) === idx;
        const summary = isLastInGroup
          ? computeGroupSummary(ex.group, itemsByGroup.get(ex.group) || [], titleByGroup.get(ex.group) || "")
          : "";
        html = `
          <div class="ex-prompt-item ${isChecked ? "is-checked" : ""}" data-ex-unit="${escapeHtml(ex.group)}">
            ${html}
            ${renderFieldControl(ex.id, ex, isChecked)}
          </div>
          ${isLastInGroup ? renderActionBar(ex.group, isChecked, summary) : ""}
        `;
      }

      // Gắn nhóm nhiều ô nhập (VD: chú thích số 1..17 trên hình, danh sách 12 câu viết giao tử...)
      if (b.exercise_group) {
        const eg = b.exercise_group;
        const isChecked = checkedUnits.has(eg.id);
        const cols = eg.columns || 1;
        const tracked = (eg.items || []).map((it) => ({ key: it.id, meta: it }));
        const summary = computeGroupSummary(eg.id, tracked, eg.title || rollingHeading || eg.id);
        const gridCls = !isChecked && cols === 3 ? "ex-grid-3" : !isChecked && cols === 2 ? "ex-grid-2" : "ex-grid-1";
        html += `
          <div class="ex-block-card ex-group-card" data-ex-unit="${escapeHtml(eg.id)}">
            ${eg.title ? `<div class="ex-group-title">${formatBioHtml(eg.title)}</div>` : ""}
            <div class="ex-items-grid ${gridCls}">
              ${(eg.items || [])
                .map(
                  (it) => `
                  <div class="ex-subitem">
                    <label class="ex-subitem-label">${formatBioHtml(it.label)}</label>
                    ${renderFieldControl(it.id, it, isChecked)}
                  </div>
                `
                )
                .join("")}
            </div>
            ${renderActionBar(eg.id, isChecked, summary)}
          </div>
        `;
      }

      return html;
    })
    .join("");
}

// ================== EVENT BINDING (delegated on container) ==================
function recomputeUnitAnsweredCount(uid) {
  const reg = unitFieldKeysRegistry.get(uid);
  const rec = unitStatsRegistry.get(uid);
  if (!reg || !rec) return rec;
  let ans = 0;
  if (reg.mode === "fields") {
    for (const k of reg.keys) {
      if (String(answerStore.get(k) ?? "").trim() !== "") ans++;
    }
    rec.total_items = Math.max(1, reg.keys.length);
    rec.answered_count = ans;
  } else if (reg.mode === "any_check") {
    const anyMarked = reg.keys.some((k) => Boolean(answerStore.get(k)));
    rec.total_items = Math.max(1, reg.total || reg.keys.length);
    rec.answered_count = anyMarked ? rec.total_items : 0;
  } else if (reg.mode === "radio_keys") {
    for (const k of reg.keys) {
      if (answerStore.has(k) && Number(answerStore.get(k)) >= 0) ans++;
    }
    rec.total_items = Math.max(1, reg.keys.length);
    rec.answered_count = ans;
  } else if (reg.mode === "multi_and_fill") {
    for (const r of reg.rows) {
      const hasTxt = String(answerStore.get(r.textKey) ?? "").trim() !== "";
      const hasChk = r.chkKeys.some((k) => Boolean(answerStore.get(k)));
      if (hasTxt || hasChk) ans++;
    }
    rec.total_items = Math.max(1, reg.rows.length);
    rec.answered_count = ans;
  } else if (reg.mode === "multi_rows") {
    for (const rowKeys of reg.rows) {
      if (rowKeys.some((k) => Boolean(answerStore.get(k)))) ans++;
    }
    rec.total_items = Math.max(1, reg.rows.length);
    rec.answered_count = ans;
  }
  return rec;
}

export function bindInteractiveExerciseEvents(container, allUnitIds, rerender, trackCtx = null) {
  if (!container) return;

  const collectScopeDraftPayload = () => {
    const scopeAnswers = {};
    const scopeChecked = [];
    for (const uid of allUnitIds || []) {
      if (checkedUnits.has(uid)) scopeChecked.push(uid);
      const reg = unitFieldKeysRegistry.get(uid);
      if (reg) {
        if (reg.keys) {
          reg.keys.forEach((k) => {
            if (answerStore.has(k)) scopeAnswers[k] = answerStore.get(k);
          });
        } else if (reg.rows) {
          reg.rows.forEach((r) => {
            if (Array.isArray(r)) {
              r.forEach((k) => {
                if (answerStore.has(k)) scopeAnswers[k] = answerStore.get(k);
              });
            } else if (r && typeof r === "object") {
              if (answerStore.has(r.textKey)) scopeAnswers[r.textKey] = answerStore.get(r.textKey);
              (r.chkKeys || []).forEach((k) => {
                if (answerStore.has(k)) scopeAnswers[k] = answerStore.get(k);
              });
            }
          });
        }
      }
    }
    return { answers: scopeAnswers, checked_units: scopeChecked };
  };

  const scheduleDraftSave = (immediate = false) => {
    if (!trackCtx || !trackCtx.topicId || !trackCtx.scopeKey) return;
    const doSave = () => {
      const payload = collectScopeDraftPayload();
      api
        .saveExerciseDraft({
          topic_id: trackCtx.topicId,
          source_tab: trackCtx.sourceTab || "theory",
          scope_key: trackCtx.scopeKey,
          answers: payload.answers,
          checked_units: payload.checked_units,
        })
        .catch(() => {});
    };
    if (_draftSaveTimer) clearTimeout(_draftSaveTimer);
    if (immediate) doSave();
    else _draftSaveTimer = setTimeout(doSave, 700);
  };

  const updateLockStateLive = () => {
    for (const uid of allUnitIds || []) {
      const rec = recomputeUnitAnsweredCount(uid);
      if (!rec) continue;
      const tot = rec.total_items;
      const ans = rec.answered_count;
      const missing = Math.max(0, tot - ans);
      const btn = container.querySelector(`[data-ex-check="${CSS.escape(uid)}"]`);
      if (btn) {
        btn.disabled = missing > 0;
        btn.textContent =
          missing > 0
            ? `🔒 Kiểm tra đáp án (${ans}/${tot})`
            : checkedUnits.has(uid)
            ? "Cập nhật kết quả kiểm tra"
            : "Kiểm tra đáp án";
      }
      const hint = container.querySelector(`[data-ex-lock-hint="${CSS.escape(uid)}"]`);
      if (hint) {
        if (missing > 0) {
          hint.style.display = "";
          hint.textContent = `Cần hoàn thành đủ ${tot} câu (còn thiếu ${missing} câu) để mở khóa kiểm tra đáp án`;
        } else {
          hint.style.display = "none";
        }
      }
    }
    const summary = getLessonExerciseSummary(allUnitIds);
    const masterBtn = container.querySelector("[data-ex-check-all]");
    if (masterBtn) {
      const lockAll = summary.totalItems > 0 && summary.unansweredItems > 0;
      masterBtn.disabled = lockAll;
      const allChecked = allUnitIds.every((id) => checkedUnits.has(id));
      masterBtn.textContent = lockAll
        ? `🔒 Kiểm tra tất cả (${summary.answeredItems}/${summary.totalItems})`
        : allChecked
        ? "Cập nhật kiểm tra tất cả"
        : "Kiểm tra tất cả đáp án";
    }
    const masterMeta = container.querySelector("[data-ex-master-meta]");
    if (masterMeta) {
      masterMeta.innerHTML = `Đã trả lời <strong>${summary.answeredItems}/${summary.totalItems}</strong> câu (${summary.completionPct}%)${
        summary.accuracyPct !== null
          ? ` · Tỷ lệ đúng: <strong>${summary.accuracyPct}%</strong>`
          : summary.unansweredItems > 0
          ? ` · Còn thiếu ${summary.unansweredItems} câu`
          : " · Đã sẵn sàng kiểm tra đáp án!"
      }`;
    }
    trackCtx?.onStatsChanged?.(summary);
  };

  const persistExerciseUnits = async (unitIds) => {
    if (!trackCtx || !trackCtx.topicId || !unitIds.length) return { ok: true };
    const records = unitIds
      .map((uid) => recomputeUnitAnsweredCount(uid))
      .filter(Boolean);
    if (!records.length) return { ok: true };
    const res = await api.recordExerciseChecks({
      topic_id: trackCtx.topicId,
      source_tab: trackCtx.sourceTab || "theory",
      lesson_label: trackCtx.lessonLabel || "",
      records,
    });
    clientCache.invalidateTeacherData();
    if (res?.honor_checkin?.is_new_day && res.honor_checkin.message) {
      trackCtx?.showToast?.(`🔥 ${res.honor_checkin.message}`, "success");
    }
    return res;
  };

  // Lưu giá trị input/textarea ngay khi học sinh gõ (không rerender để không mất focus)
  container.querySelectorAll("[data-ex-key]").forEach((el) => {
    el.addEventListener("input", () => {
      const k = el.dataset.exKey;
      answerStore.set(k, el.value);
      const hasVal = el.value.trim() !== "";
      el.classList.toggle("ex-input-answered", hasVal && !el.classList.contains("ex-input-correct") && !el.classList.contains("ex-input-wrong"));
      const badge = container.querySelector(`[data-qstate-key="${CSS.escape(k)}"]`);
      if (badge && !badge.classList.contains("ex-st-correct") && !badge.classList.contains("ex-st-wrong")) {
        badge.className = `ex-q-state ${hasVal ? "ex-st-answered" : "ex-st-empty"}`;
        badge.textContent = hasVal ? "Đã làm" : "Chưa làm";
      }
      updateLockStateLive();
      scheduleDraftSave(false);
    });
  });

  // Nút Đúng / Sai
  container.querySelectorAll("[data-tf-key]").forEach((grp) => {
    const key = grp.dataset.tfKey;
    grp.querySelectorAll("[data-tf-val]").forEach((btn) => {
      btn.addEventListener("click", () => {
        answerStore.set(key, btn.dataset.tfVal);
        grp.querySelectorAll("[data-tf-val]").forEach((b) => {
          b.classList.remove("selected-true", "selected-false");
        });
        btn.classList.add(btn.dataset.tfVal === "Đúng" ? "selected-true" : "selected-false");
        const badge = container.querySelector(`[data-qstate-key="${CSS.escape(key)}"]`);
        if (badge) {
          badge.className = "ex-q-state ex-st-answered";
          badge.textContent = "Đã làm";
        }
        updateLockStateLive();
        scheduleDraftSave(false);
      });
    });
  });

  // Ô đánh dấu chéo (single checkbox — VD 1.4 Câu 2)
  container.querySelectorAll("[data-chk-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.chkKey;
      const next = !Boolean(answerStore.get(key));
      answerStore.set(key, next);
      btn.classList.toggle("is-marked", next);
      btn.setAttribute("aria-pressed", next ? "true" : "false");
      btn.textContent = next ? "✕" : "";
      updateLockStateLive();
      scheduleDraftSave(false);
    });
  });

  // Ô đánh dấu chéo chọn 1 trong nhiều cột (radio — VD 4.4 Câu 2)
  container.querySelectorAll("[data-rad-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.radKey;
      const col = Number(btn.dataset.radCol);
      answerStore.set(key, col);
      container.querySelectorAll(`[data-rad-key="${CSS.escape(key)}"]`).forEach((sib) => {
        const isMe = Number(sib.dataset.radCol) === col;
        sib.classList.toggle("is-marked", isMe);
        sib.setAttribute("aria-pressed", isMe ? "true" : "false");
        sib.textContent = isMe ? "✕" : "";
      });
      updateLockStateLive();
      scheduleDraftSave(false);
    });
  });

  const keepScrollRerender = () => {
    const y = window.scrollY;
    rerender();
    requestAnimationFrame(() => window.scrollTo(0, y));
  };

  // Kiểm tra đáp án từng nhóm / bảng (khóa nếu chưa làm đủ)
  container.querySelectorAll("[data-ex-check]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.exCheck;
      const rec = recomputeUnitAnsweredCount(uid);
      if (rec && rec.answered_count < rec.total_items) {
        trackCtx?.showToast?.(
          `Vui lòng hoàn thành đủ ${rec.total_items} câu (còn thiếu ${rec.total_items - rec.answered_count} câu) trước khi kiểm tra đáp án!`,
          "error"
        );
        return;
      }
      checkedUnits.add(uid);
      keepScrollRerender();
      scheduleDraftSave(true);
      try {
        await persistExerciseUnits([uid]);
      } catch (err) {
        trackCtx?.showToast?.(err.message || "Không thể lưu kết quả kiểm tra.", "error");
      }
    });
  });

  // Ẩn đáp án từng nhóm / bảng
  container.querySelectorAll("[data-ex-hide]").forEach((btn) => {
    btn.addEventListener("click", () => {
      checkedUnits.delete(btn.dataset.exHide);
      keepScrollRerender();
      scheduleDraftSave(true);
    });
  });

  // Làm lại từng nhóm / bảng
  container.querySelectorAll("[data-ex-reset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const uid = btn.dataset.exReset;
      checkedUnits.delete(uid);
      for (const k of Array.from(answerStore.keys())) {
        if (k === uid || k.startsWith(`${uid}-`) || k.startsWith(`${uid}::`)) {
          answerStore.delete(k);
        }
      }
      keepScrollRerender();
      scheduleDraftSave(true);
    });
  });

  // Thanh điều khiển tổng của cả bài học / phiếu (khóa nếu chưa làm hết tất cả câu)
  container.querySelector("[data-ex-check-all]")?.addEventListener("click", async () => {
    const summary = getLessonExerciseSummary(allUnitIds);
    if (summary.totalItems > 0 && summary.unansweredItems > 0) {
      trackCtx?.showToast?.(
        `Bạn còn ${summary.unansweredItems} câu chưa trả lời. Vui lòng hoàn thành toàn bộ bài trước khi kiểm tra đáp án!`,
        "error"
      );
      return;
    }
    allUnitIds.forEach((id) => checkedUnits.add(id));
    keepScrollRerender();
    scheduleDraftSave(true);
    try {
      await persistExerciseUnits(allUnitIds);
    } catch (err) {
      trackCtx?.showToast?.(err.message || "Không thể lưu kết quả kiểm tra.", "error");
    }
  });

  container.querySelector("[data-ex-hide-all]")?.addEventListener("click", () => {
    allUnitIds.forEach((id) => checkedUnits.delete(id));
    keepScrollRerender();
    scheduleDraftSave(true);
  });

  container.querySelector("[data-ex-reset-all]")?.addEventListener("click", () => {
    allUnitIds.forEach((uid) => {
      checkedUnits.delete(uid);
      for (const k of Array.from(answerStore.keys())) {
        if (k === uid || k.startsWith(`${uid}-`) || k.startsWith(`${uid}::`)) {
          answerStore.delete(k);
        }
      }
    });
    keepScrollRerender();
    scheduleDraftSave(true);
  });

  updateLockStateLive();
}
