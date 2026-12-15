// Trình chỉnh sửa thông minh cho Bảng tương tác (6 chế độ) & Đáp án Bài tập vận dụng (v55)
// Bảo toàn 100% schema JSON của interactive_blocks.js (interactive.id, mode, rows, đáp án, chấm tự động).

import { escapeHtml, formatBioHtml } from "./format.js";
import {
  computeAutoTableColLayout,
  detectSttColIndex,
  renderDocumentBlocksInteractive,
  resolveCellAlign,
  resolveEffectiveHeaderRow,
} from "./interactive_blocks.js?v=20261215-v57";

const ALIGN_CYCLE = ["left", "center", "right", "justify"];
const ALIGN_META = {
  left: { ico: "⬅", label: "Trái", title: "Căn trái" },
  center: { ico: "⬌", label: "Giữa", title: "Căn giữa" },
  right: { ico: "➡", label: "Phải", title: "Căn phải" },
  justify: { ico: "☰", label: "Đều", title: "Căn đều hai bên" },
};

const MODE_LABELS = {
  tf_rows: { badge: "✅ Bảng Đúng / Sai", hint: "Chỉnh nội dung nhận định và bấm Đúng / Sai cho từng dòng." },
  check_single: { badge: "☑️ Bảng Đánh dấu chéo (1 cột)", hint: "Bấm vào ô cột đánh dấu để chọn/bỏ chọn dòng là đáp án đúng." },
  check_radio: { badge: "🔘 Bảng Chọn 1 cột đáp án", hint: "Chỉnh nội dung từng dòng và bấm chọn đúng 1 cột làm đáp án." },
  check_multi: { badge: "☑️ Bảng Chọn nhiều cột đáp án", hint: "Bấm bật/tắt 1 hoặc nhiều cột làm đáp án cho từng dòng." },
  check_multi_and_fill: { badge: "☑️✍️ Bảng Chọn cột + Điền đáp án", hint: "Bấm chọn các cột đúng và nhập đáp án chữ ở cột cuối." },
  fill: { badge: "✍️ Bảng Điền khuyết có Đáp án", hint: "Sửa trực tiếp ô chữ, ô đáp án chuẩn, hoặc bật/tắt ô đáp án tại bất kỳ ô nào." },
};

function getModeKey(inter) {
  const m = String(inter?.mode || "fill").trim();
  return MODE_LABELS[m] ? m : "fill";
}

function hasFormulaSyntax(text) {
  return /\\?(?:frac|sqrt)\s*\{|[\/^_×→↔]/.test(String(text || ""));
}

function parseExactVariants(rawStr) {
  return String(rawStr || "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

// ============================================================================
// ĐỒNG BỘ CHỈ SỐ DÒNG KHI THÊM / XOÁ / DI CHUYỂN DÒNG TRONG BẢNG TƯƠNG TÁC
// Đảm bảo đáp án không bao giờ bị lệch dòng!
// ============================================================================
function remapRowKeyedObject(obj, mapIndexFn) {
  if (!obj || typeof obj !== "object") return {};
  const next = {};
  Object.entries(obj).forEach(([k, v]) => {
    const oldIdx = Number(k);
    if (!Number.isInteger(oldIdx)) {
      next[k] = v;
      return;
    }
    const newIdx = mapIndexFn(oldIdx);
    if (newIdx !== null && newIdx !== undefined && newIdx >= 0) {
      next[String(newIdx)] = v;
    }
  });
  return next;
}

function remapCoordKeyedObject(obj, mapIndexFn) {
  if (!obj || typeof obj !== "object") return {};
  const next = {};
  Object.entries(obj).forEach(([k, v]) => {
    const parts = String(k).split(":");
    if (parts.length !== 2) {
      next[k] = v;
      return;
    }
    const oldR = Number(parts[0]);
    const c = parts[1];
    if (!Number.isInteger(oldR)) {
      next[k] = v;
      return;
    }
    const newR = mapIndexFn(oldR);
    if (newR !== null && newR !== undefined && newR >= 0) {
      next[`${newR}:${c}`] = v;
    }
  });
  return next;
}

function remapRowIndexArray(arr, mapIndexFn) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const x of arr) {
    const oldIdx = Number(x);
    if (!Number.isInteger(oldIdx)) continue;
    const newIdx = mapIndexFn(oldIdx);
    if (newIdx !== null && newIdx !== undefined && newIdx >= 0 && !out.includes(newIdx)) {
      out.push(newIdx);
    }
  }
  return out.sort((a, b) => a - b);
}

export function applyInteractiveRowRemap(inter, mapIndexFn) {
  if (!inter || typeof inter !== "object") return;
  if (inter.tf_answers) inter.tf_answers = remapRowKeyedObject(inter.tf_answers, mapIndexFn);
  if (inter.check_rows) inter.check_rows = remapRowIndexArray(inter.check_rows, mapIndexFn);
  if (inter.radio_answers) inter.radio_answers = remapRowKeyedObject(inter.radio_answers, mapIndexFn);
  if (inter.row_answers) inter.row_answers = remapRowKeyedObject(inter.row_answers, mapIndexFn);
  if (inter.answers) inter.answers = remapCoordKeyedObject(inter.answers, mapIndexFn);
}

export function getInteractiveTableColCount(blk) {
  const rows = Array.isArray(blk?.rows) ? blk.rows : [];
  const inter = blk?.interactive || {};
  let maxC = 1;
  rows.forEach((r) => {
    if (Array.isArray(r) && r.length > maxC) maxC = r.length;
  });
  const colIndices = [
    ...(Array.isArray(inter.radio_cols) ? inter.radio_cols : []),
    ...(Array.isArray(inter.check_cols) ? inter.check_cols : []),
  ];
  if (Number.isInteger(inter.check_col)) colIndices.push(inter.check_col);
  if (Number.isInteger(inter.text_col)) colIndices.push(inter.text_col);
  colIndices.forEach((ci) => {
    if (ci + 1 > maxC) maxC = ci + 1;
  });
  return maxC;
}

function countInteractiveAnswerItems(blk) {
  const inter = blk?.interactive;
  if (!inter) return 0;
  const mode = getModeKey(inter);
  if (mode === "tf_rows") return Object.keys(inter.tf_answers || {}).length;
  if (mode === "check_single") return Math.max(0, (blk.rows || []).length - 1);
  if (mode === "check_radio") return Object.keys(inter.radio_answers || {}).length;
  if (mode === "check_multi" || mode === "check_multi_and_fill") return Object.keys(inter.row_answers || {}).length;
  return Object.keys(inter.answers || {}).length;
}

function getHeaderRowCount(inter, mode) {
  if (mode === "tf_rows") return 0;
  if (mode === "check_single") return 1;
  if (mode === "check_radio" || mode === "check_multi" || mode === "check_multi_and_fill") {
    return Math.max(1, Number(inter.header_rows || 2));
  }
  return Math.max(1, Number(inter.header_rows || 1));
}

function isRowSubheader(r, ri, headerCount, mode, inter, colCount) {
  if (ri < headerCount) return false;
  if (Array.isArray(r) && r.length === 1 && colCount > 1) return true;
  if (mode === "check_radio" && !(String(ri) in (inter.radio_answers || {}))) return true;
  if (mode === "check_multi" && !(String(ri) in (inter.row_answers || {}))) return true;
  return false;
}

// ============================================================================
// RENDER TRÌNH CHỈNH SỬA BẢNG TƯƠNG TÁC THÔNG MINH (6 CHẾ ĐỘ)
// ============================================================================
export function renderInteractiveTableEditorHtml(sec, blk, bi, totalBlocks, isSelected, renderBlockFloatingBar) {
  const inter = blk.interactive || { id: `itbl-${blk._uid}`, mode: "fill", answers: {} };
  const mode = getModeKey(inter);
  const modeInfo = MODE_LABELS[mode];
  const rows = Array.isArray(blk.rows) ? blk.rows : [];
  const colCount = getInteractiveTableColCount(blk);
  const headerCount = getHeaderRowCount(inter, mode);
  const answerCount = countInteractiveAnswerItems(blk);
  const indentCls = blk.indent ? ` te-indent-${blk.indent}` : "";
  const searchQuery = String(blk._itblSearch || "").trim().toLowerCase();

  if (blk._collapsed) {
    return `
      <div class="te-notion-blk te-blk-collapsed te-itbl-blk ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
        ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
        <div class="te-collapsed-summary" data-te-blk-collapse="${blk._uid}">
          <span>▸ ${modeInfo.badge} (${rows.length} dòng · ${answerCount} mục có đáp án${inter.title ? ` · ${escapeHtml(inter.title)}` : ""}) — Bấm để mở chỉnh sửa</span>
        </div>
      </div>
    `;
  }

  const radioCols = Array.isArray(inter.radio_cols) ? inter.radio_cols : [];
  const checkCols = Array.isArray(inter.check_cols) ? inter.check_cols : [];
  const checkCol = inter.check_col ?? 2;
  const textCol = inter.text_col ?? Math.max(0, colCount - 1);
  const checkRowSet = new Set((inter.check_rows || []).map(Number));
  const colLabels = inter.col_labels || {};
  const effHeaderRow = resolveEffectiveHeaderRow(rows, headerCount);
  const sttIdx = mode === "tf_rows" ? 0 : detectSttColIndex(effHeaderRow, rows.slice(headerCount));

  // Xác định danh sách hàng hiển thị theo bộ lọc tìm kiếm (luôn giữ các hàng tiêu đề)
  const visibleRowIndices = [];
  for (let ri = 0; ri < rows.length; ri++) {
    if (ri < headerCount || !searchQuery) {
      visibleRowIndices.push(ri);
      continue;
    }
    const r = rows[ri] || [];
    const rowText = r.join(" ").toLowerCase();
    let ansText = "";
    if (mode === "fill") {
      for (let ci = 0; ci < colCount; ci++) {
        const cm = inter.answers?.[`${ri}:${ci}`];
        if (cm?.answer) ansText += " " + String(cm.answer).toLowerCase();
      }
    } else if (mode === "check_multi_and_fill") {
      ansText = String(inter.row_answers?.[String(ri)]?.text || "").toLowerCase();
    }
    if (rowText.includes(searchQuery) || ansText.includes(searchQuery)) {
      visibleRowIndices.push(ri);
    }
  }

  // Nhãn tiêu đề cho từng cột hiển thị ở thead gợi ý
  const getColDisplayLabel = (ci) => {
    if (colLabels[String(ci)]) return colLabels[String(ci)];
    if (effHeaderRow[ci]) return effHeaderRow[ci];
    return `Cột ${ci + 1}`;
  };

  // Xây dựng <colgroup> tự động theo độ dài nội dung thực tế của từng cột
  const alignMeta = {
    text_align: blk.text_align || inter.text_align || "",
    col_aligns: blk.col_aligns || inter.col_aligns || null,
    cell_aligns: blk.cell_aligns || inter.cell_aligns || null,
  };
  const cellAlignCss = (ri, ci, def = "left") => {
    const al = resolveCellAlign(alignMeta, ri, ci, def);
    return `text-align:${al};`;
  };
  const activeTblAlign = alignMeta.text_align || "left";

  const fillColList = [];
  if (mode === "fill") {
    Object.keys(inter.answers || {}).forEach((coord) => {
      const ci = Number(String(coord).split(":")[1]);
      if (Number.isInteger(ci) && !fillColList.includes(ci)) fillColList.push(ci);
    });
  } else if (mode === "check_multi_and_fill") {
    fillColList.push(textCol);
  }
  const autoColLayout = computeAutoTableColLayout(rows, colCount, {
    sttIdx,
    checkCols:
      mode === "check_single"
        ? [checkCol]
        : mode === "check_radio"
        ? radioCols
        : mode === "check_multi" || mode === "check_multi_and_fill"
        ? checkCols
        : [],
    fillCols: fillColList,
    headerRows: headerCount,
    forEditor: true,
  });

  const renderColgroupHtml = () => {
    const colsHtml = [];
    if (mode === "tf_rows") {
      colsHtml.push(`<col class="te-itbl-col-stt" />`);
      colsHtml.push(`<col class="te-itbl-col-main" />`);
      colsHtml.push(`<col class="te-itbl-col-tf" />`);
      colsHtml.push(`<col class="te-itbl-col-ops" />`);
      return `<colgroup>${colsHtml.join("")}</colgroup>`;
    }
    for (let ci = 0; ci < colCount; ci++) {
      if (ci === sttIdx) {
        colsHtml.push(`<col class="te-itbl-col-stt" />`);
      } else if (mode === "check_single" && ci === checkCol) {
        colsHtml.push(`<col class="te-itbl-col-chk-single" />`);
      } else if (
        (mode === "check_radio" && radioCols.includes(ci)) ||
        ((mode === "check_multi" || mode === "check_multi_and_fill") && checkCols.includes(ci))
      ) {
        colsHtml.push(`<col ${autoColLayout[ci]?.colAttr || `class="te-itbl-col-ans"`} />`);
      } else if (mode === "check_multi_and_fill" && ci === textCol) {
        colsHtml.push(`<col class="te-itbl-col-fill" />`);
      } else {
        colsHtml.push(`<col ${autoColLayout[ci]?.colAttr || `class="te-itbl-col-main"`} />`);
      }
    }
    colsHtml.push(`<col class="te-itbl-col-ops" />`);
    return `<colgroup>${colsHtml.join("")}</colgroup>`;
  };

  // Render phần thân bảng
  const renderTableRowsHtml = () => {
    const out = [];

    // Với tf_rows: vẽ 1 dòng tiêu đề cột cố định cho dễ nhìn
    if (mode === "tf_rows") {
      const tfColAl = resolveCellAlign(alignMeta, -1, 1, "left");
      const tfAlInfo = ALIGN_META[tfColAl] || ALIGN_META.left;
      out.push(`
        <tr class="te-itbl-hdr-row is-sticky-hdr">
          <th class="is-stt-th">Ý</th>
          <th>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span>Nội dung nhận định</span>
              <button type="button" class="te-itbl-col-al-btn" data-itbl-col-align="${blk._uid}:1" title="Đổi căn lề cột Nhận định (hiện tại: ${tfAlInfo.title})">${tfAlInfo.ico} ${tfAlInfo.label}</button>
            </div>
          </th>
          <th class="is-ans-col-hdr" style="text-align:center;">🎯 Đáp án đúng</th>
          <th class="te-itbl-ops-td">Thao tác</th>
        </tr>
      `);
    }

    for (const ri of visibleRowIndices) {
      const r = Array.isArray(rows[ri]) ? rows[ri] : [String(rows[ri] ?? "")];
      const isHdr = ri < headerCount;
      const isSub = isRowSubheader(r, ri, headerCount, mode, inter, colCount);
      const canMoveUp = ri > headerCount;
      const canMoveDown = ri >= headerCount && ri < rows.length - 1;
      const canDelete = rows.length > headerCount + 1;

      const rowOpsTd = isHdr
        ? `<td class="te-itbl-ops-td"><span class="te-itbl-hdr-tag">${ri === headerCount - 1 ? "Thao tác" : "Tiêu đề"}</span></td>`
        : `
          <td class="te-itbl-ops-td">
            <div class="te-itbl-row-ops">
              ${(mode === "check_radio" || mode === "check_multi" || mode === "fill")
                ? `<button type="button" class="te-itbl-mini-btn" data-itbl-toggle-sub="${blk._uid}:${ri}" title="${isSub ? "Chuyển thành dòng câu hỏi có đáp án" : "Chuyển thành dòng tiêu đề nhóm"}">${isSub ? "📌→Câu" : "📌"}</button>`
                : ""
              }
              <button type="button" class="te-itbl-mini-btn" data-itbl-row-move="${blk._uid}:${ri}:-1" ${canMoveUp ? "" : "disabled"} title="Đưa dòng lên">↑</button>
              <button type="button" class="te-itbl-mini-btn" data-itbl-row-move="${blk._uid}:${ri}:1" ${canMoveDown ? "" : "disabled"} title="Đưa dòng xuống">↓</button>
              <button type="button" class="te-itbl-mini-btn" data-itbl-row-ins="${blk._uid}:${ri}" title="Chèn dòng câu hỏi ngay bên dưới">＋</button>
              <button type="button" class="te-itbl-mini-btn is-danger" data-itbl-row-del="${blk._uid}:${ri}" ${canDelete ? "" : "disabled"} title="Xoá dòng này">🗑</button>
            </div>
          </td>
        `;

      // 1. HÀNG TIÊU ĐỀ NHÓM (Subheader)
      if (isSub) {
        const subText = r.filter((x) => String(x || "").trim()).join(" ");
        const totalSpan = mode === "tf_rows" ? 3 : colCount;
        out.push(`
          <tr class="te-itbl-subhead-row">
            <td colspan="${totalSpan}">
              <div class="te-itbl-subhead-wrap">
                <span class="te-itbl-subhead-pill">📌 Tiêu đề nhóm</span>
                <input type="text" class="te-itbl-cell-inp is-subhead" data-itbl-subcell="${blk._uid}:${ri}" value="${escapeHtml(subText)}" placeholder="Nhập tiêu đề nhóm..." />
              </div>
            </td>
            ${rowOpsTd}
          </tr>
        `);
        continue;
      }

      // 2. HÀNG TIÊU ĐỀ CỘT (Header rows) — Chỉ ghim dòng tiêu đề cuối để tránh chồng lớp khi cuộn
      if (isHdr) {
        const isLastHdr = ri === headerCount - 1;
        const tds = [];
        for (let ci = 0; ci < colCount; ci++) {
          const val = r[ci] ?? "";
          const isSttCol = ci === sttIdx;
          const isAnsCol =
            (mode === "check_single" && ci === checkCol) ||
            (mode === "check_radio" && radioCols.includes(ci)) ||
            ((mode === "check_multi" || mode === "check_multi_and_fill") && checkCols.includes(ci)) ||
            (mode === "check_multi_and_fill" && ci === textCol);
          const thCls = [isSttCol ? "is-stt-th" : "", isAnsCol ? "is-ans-col-hdr" : ""].filter(Boolean).join(" ");
          const ph = isLastHdr && !val && effHeaderRow[ci] ? effHeaderRow[ci] : isSttCol ? "STT" : `Cột ${ci + 1}`;
          const colAl = resolveCellAlign(alignMeta, -1, ci, "left");
          const colAlInfo = ALIGN_META[colAl] || ALIGN_META.left;
          const showColAlign = isLastHdr && !isSttCol && !isAnsCol;
          tds.push(`
            <th${thCls ? ` class="${thCls}"` : ""}>
              <input type="text" class="te-itbl-cell-inp is-hdr${isSttCol ? " is-stt" : ""}" style="${!isSttCol && !isAnsCol ? `text-align:${colAl};` : ""}" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(val)}" placeholder="${escapeHtml(ph)}" />
              ${isAnsCol && isLastHdr ? `<div class="te-itbl-col-badge">🎯 Đáp án</div>` : ""}
              ${showColAlign ? `<button type="button" class="te-itbl-col-al-btn" data-itbl-col-align="${blk._uid}:${ci}" title="Bấm đổi căn lề cột này (hiện tại: ${colAlInfo.title})">${colAlInfo.ico} ${colAlInfo.label}</button>` : ""}
            </th>
          `);
        }
        out.push(`<tr class="te-itbl-hdr-row${isLastHdr ? " is-sticky-hdr" : " is-top-hdr"}">${tds.join("")}${rowOpsTd}</tr>`);
        continue;
      }

      // 3. HÀNG CÂU HỎI THEO TỪNG CHẾ ĐỘ
      if (mode === "tf_rows") {
        const ans = String(inter.tf_answers?.[String(ri)] || "");
        const isTrue = ans.toLowerCase() === "đúng" || ans.toLowerCase() === "dung";
        const isFalse = ans.toLowerCase() === "sai";
        out.push(`
          <tr class="te-itbl-data-row">
            <td class="is-stt-td">
              <input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:0" value="${escapeHtml(r[0] ?? "")}" placeholder="${ri + 1}." />
            </td>
            <td>
              <textarea class="te-itbl-cell-ta" rows="1" style="${cellAlignCss(ri, 1)}" data-itbl-cell="${blk._uid}:${ri}:1" placeholder="Nhập nội dung nhận định...">${escapeHtml(r[1] ?? "")}</textarea>
            </td>
            <td class="te-itbl-ans-cell">
              <div class="te-itbl-tf-pick">
                <button type="button" class="te-itbl-ans-btn ${isTrue ? "is-true-on" : ""}" data-itbl-tf="${blk._uid}:${ri}:Đúng">✓ Đúng</button>
                <button type="button" class="te-itbl-ans-btn ${isFalse ? "is-false-on" : ""}" data-itbl-tf="${blk._uid}:${ri}:Sai">✕ Sai</button>
              </div>
            </td>
            ${rowOpsTd}
          </tr>
        `);
        continue;
      }

      if (mode === "check_single") {
        const isMarked = checkRowSet.has(ri);
        const tds = [];
        for (let ci = 0; ci < colCount; ci++) {
          if (ci === checkCol) {
            tds.push(`
              <td class="te-itbl-ans-cell">
                <button type="button" class="te-itbl-chk-toggle ${isMarked ? "is-on" : ""}" data-itbl-chk-single="${blk._uid}:${ri}" title="Bấm để đánh dấu / bỏ đánh dấu đáp án">
                  <span class="te-itbl-chk-box">${isMarked ? "✕" : ""}</span>
                  <span>${isMarked ? escapeHtml(inter.checked_label || "Đánh dấu ×") : escapeHtml(inter.unchecked_label || "Trống")}</span>
                </button>
              </td>
            `);
          } else if (ci === sttIdx) {
            tds.push(`<td class="is-stt-td"><input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(r[ci] ?? "")}" /></td>`);
          } else {
            tds.push(`<td><textarea class="te-itbl-cell-ta" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-cell="${blk._uid}:${ri}:${ci}" placeholder="Nhập nội dung...">${escapeHtml(r[ci] ?? "")}</textarea></td>`);
          }
        }
        out.push(`<tr class="te-itbl-data-row">${tds.join("")}${rowOpsTd}</tr>`);
        continue;
      }

      if (mode === "check_radio") {
        const chosenCol = Number(inter.radio_answers?.[String(ri)]);
        const tds = [];
        for (let ci = 0; ci < colCount; ci++) {
          if (radioCols.includes(ci)) {
            const isCorrectCol = chosenCol === ci;
            const colLbl = getColDisplayLabel(ci);
            tds.push(`
              <td class="te-itbl-ans-cell is-compact">
                <button type="button" class="te-itbl-rad-btn ${isCorrectCol ? "is-on" : ""}" data-itbl-rad="${blk._uid}:${ri}:${ci}" title="Đặt cột '${escapeHtml(colLbl)}' là đáp án đúng cho dòng này">
                  <span class="te-itbl-rad-mark">${isCorrectCol ? "✓" : ""}</span>
                  <span class="te-itbl-rad-lbl">${isCorrectCol ? "Đáp án" : escapeHtml(colLbl.slice(0, 12))}</span>
                </button>
              </td>
            `);
          } else if (ci === sttIdx) {
            tds.push(`<td class="is-stt-td"><input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(r[ci] ?? "")}" /></td>`);
          } else {
            tds.push(`<td><textarea class="te-itbl-cell-ta" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-cell="${blk._uid}:${ri}:${ci}" placeholder="Nhập nội dung câu...">${escapeHtml(r[ci] ?? "")}</textarea></td>`);
          }
        }
        out.push(`<tr class="te-itbl-data-row">${tds.join("")}${rowOpsTd}</tr>`);
        continue;
      }

      if (mode === "check_multi") {
        const rawExp = inter.row_answers?.[String(ri)];
        const expCols = Array.isArray(rawExp) ? rawExp.map(Number) : Array.isArray(rawExp?.cols) ? rawExp.cols.map(Number) : [];
        const noteText = !Array.isArray(rawExp) && rawExp?.note ? String(rawExp.note) : "";
        const tds = [];
        for (let ci = 0; ci < colCount; ci++) {
          if (checkCols.includes(ci)) {
            const on = expCols.includes(ci);
            tds.push(`
              <td class="te-itbl-ans-cell is-compact">
                <button type="button" class="te-itbl-rad-btn is-multi ${on ? "is-on" : ""}" data-itbl-cm="${blk._uid}:${ri}:${ci}" title="Bật/tắt cột đáp án này">
                  <span class="te-itbl-rad-mark">${on ? "✕" : ""}</span>
                  <span class="te-itbl-rad-lbl">${on ? "Chọn" : "—"}</span>
                </button>
              </td>
            `);
          } else if (ci === sttIdx) {
            tds.push(`<td class="is-stt-td"><input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(r[ci] ?? "")}" /></td>`);
          } else {
            tds.push(`
              <td>
                <textarea class="te-itbl-cell-ta" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-cell="${blk._uid}:${ri}:${ci}" placeholder="Nhập nội dung...">${escapeHtml(r[ci] ?? "")}</textarea>
                ${ci === (sttIdx === 0 ? 1 : 0)
                  ? `<input type="text" class="te-itbl-note-inp" data-itbl-cm-note="${blk._uid}:${ri}" value="${escapeHtml(noteText)}" placeholder="Ghi chú đáp án (không bắt buộc)..." />`
                  : ""
                }
              </td>
            `);
          }
        }
        out.push(`<tr class="te-itbl-data-row">${tds.join("")}${rowOpsTd}</tr>`);
        continue;
      }

      if (mode === "check_multi_and_fill") {
        const rowMeta = inter.row_answers?.[String(ri)] || { checks: [], text: "", exact: [] };
        const expSet = new Set((rowMeta.checks || []).map(Number));
        const tds = [];
        for (let ci = 0; ci < colCount; ci++) {
          if (checkCols.includes(ci)) {
            const on = expSet.has(ci);
            tds.push(`
              <td class="te-itbl-ans-cell is-compact">
                <button type="button" class="te-itbl-rad-btn is-multi ${on ? "is-on" : ""}" data-itbl-mchk="${blk._uid}:${ri}:${ci}" title="Bật/tắt cột đáp án này">
                  <span class="te-itbl-rad-mark">${on ? "✕" : ""}</span>
                </button>
              </td>
            `);
          } else if (ci === textCol) {
            const exactStr = Array.isArray(rowMeta.exact) ? rowMeta.exact.join("; ") : "";
            tds.push(`
              <td class="te-itbl-fill-ans-td">
                <div class="te-itbl-fill-box">
                  <span class="te-itbl-ans-tag">🎯 Đáp án chữ</span>
                  <input type="text" class="te-itbl-cell-inp is-ans-val" style="${cellAlignCss(ri, ci)}" data-itbl-mtxt="${blk._uid}:${ri}" value="${escapeHtml(rowMeta.text || "")}" placeholder="Nhập đáp án chuẩn..." />
                  <input type="text" class="te-itbl-note-inp" data-itbl-mexact="${blk._uid}:${ri}" value="${escapeHtml(exactStr)}" placeholder="Chấm chính xác (ngăn bằng ;)..." />
                </div>
              </td>
            `);
          } else if (ci === sttIdx) {
            tds.push(`<td class="is-stt-td"><input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(r[ci] ?? "")}" /></td>`);
          } else {
            tds.push(`<td><textarea class="te-itbl-cell-ta" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-cell="${blk._uid}:${ri}:${ci}" placeholder="Nhập nội dung...">${escapeHtml(r[ci] ?? "")}</textarea></td>`);
          }
        }
        out.push(`<tr class="te-itbl-data-row">${tds.join("")}${rowOpsTd}</tr>`);
        continue;
      }

      // 4. MODE MẶC ĐỊNH: "fill" (Bảng điền khuyết có đáp án từng ô)
      const tds = [];
      for (let ci = 0; ci < colCount; ci++) {
        const coord = `${ri}:${ci}`;
        const cellMeta = inter.answers?.[coord];
        const cellVal = r[ci] ?? "";
        if (cellMeta) {
          const isExact = cellMeta.grade_type === "exact";
          const exactStr = Array.isArray(cellMeta.exact) ? cellMeta.exact.join("; ") : "";
          const showBioPrev = hasFormulaSyntax(cellMeta.answer || "");
          tds.push(`
            <td class="te-itbl-fill-ans-td">
              <div class="te-itbl-fill-box">
                <div class="te-itbl-fill-box-head">
                  <span class="te-itbl-ans-tag">🎯 Ô đáp án</span>
                  <div style="display:flex;gap:4px;align-items:center;">
                    <button type="button" class="te-itbl-pill-toggle ${isExact ? "is-on" : ""}" data-itbl-fill-grade="${blk._uid}:${coord}" title="Chuyển giữa Chấm chính xác tự động và Đối chiếu đáp án">
                      ${isExact ? "Chấm chính xác" : "Đối chiếu"}
                    </button>
                    <button type="button" class="te-itbl-pill-toggle ${cellMeta.multiline ? "is-on" : ""}" data-itbl-fill-multi="${blk._uid}:${coord}" title="Cho phép học sinh nhập nhiều dòng">
                      ${cellMeta.multiline ? "Nhiều dòng" : "1 dòng"}
                    </button>
                    <button type="button" class="te-itbl-mini-btn is-danger" data-itbl-fill-remove="${blk._uid}:${coord}" title="Chuyển lại thành ô chữ thường (bỏ đáp án)">✕</button>
                  </div>
                </div>
                ${cellMeta.multiline
                  ? `<textarea class="te-itbl-cell-ta is-ans-val" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-fill-ans="${blk._uid}:${coord}" placeholder="Nhập đáp án đúng chuẩn...">${escapeHtml(cellMeta.answer || "")}</textarea>`
                  : `<input type="text" class="te-itbl-cell-inp is-ans-val" style="${cellAlignCss(ri, ci)}" data-itbl-fill-ans="${blk._uid}:${coord}" value="${escapeHtml(cellMeta.answer || "")}" placeholder="Nhập đáp án đúng chuẩn..." />`
                }
                <div class="te-itbl-mini-prev" data-itbl-fill-prev="${blk._uid}:${coord}" style="${showBioPrev ? "" : "display:none;"}">${formatBioHtml(cellMeta.answer || "")}</div>
                <div class="te-itbl-fill-subrow">
                  <input type="text" class="te-itbl-note-inp" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(cellVal)}" placeholder="Gợi ý ô HS (VD: ...)" title="Gợi ý hiển thị mờ trong ô nhập của học sinh" />
                  ${isExact
                    ? `<input type="text" class="te-itbl-note-inp" data-itbl-fill-exact="${blk._uid}:${coord}" value="${escapeHtml(exactStr)}" placeholder="Các đáp án đúng (ngăn bởi ;)..." title="Các cách viết được hệ thống chấm Đúng tự động, phân tách bằng dấu ;" />`
                    : ""
                  }
                </div>
              </div>
            </td>
          `);
        } else if (ci === sttIdx) {
          tds.push(`
            <td class="is-stt-td">
              <input type="text" class="te-itbl-cell-inp is-stt" data-itbl-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(cellVal)}" placeholder="${ri - headerCount + 1}" />
            </td>
          `);
        } else {
          tds.push(`
            <td class="te-itbl-plain-td">
              <div class="te-itbl-plain-wrap">
                <textarea class="te-itbl-cell-ta${ci === 0 ? " is-col0" : ""}" rows="1" style="${cellAlignCss(ri, ci)}" data-itbl-cell="${blk._uid}:${ri}:${ci}" placeholder="Nhập nội dung...">${escapeHtml(cellVal)}</textarea>
                <button type="button" class="te-itbl-make-ans-btn" data-itbl-fill-add="${blk._uid}:${coord}" title="Biến ô này thành ô học sinh điền đáp án">＋ Đặt ô đáp án</button>
              </div>
            </td>
          `);
        }
      }
      out.push(`<tr class="te-itbl-data-row">${tds.join("")}${rowOpsTd}</tr>`);
    }

    return out.join("");
  };

  const cleanPreviewBlk = {
    type: "table",
    rows,
    interactive: inter,
    ...(blk.text_align ? { text_align: blk.text_align } : {}),
    ...(Array.isArray(blk.col_aligns) && blk.col_aligns.some(Boolean) ? { col_aligns: blk.col_aligns } : {}),
    ...(blk.cell_aligns && Object.keys(blk.cell_aligns).length ? { cell_aligns: blk.cell_aligns } : {}),
    ...(blk.merges?.length ? { merges: blk.merges } : {}),
  };

  return `
    <div class="te-notion-blk te-media-blk te-itbl-blk ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
      ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
      <div class="qe-tbl-card te-inner-media-card te-itbl-card">
        <div class="qe-tbl-card-head te-itbl-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="pill pill-emerald">${modeInfo.badge}</span>
            <span class="pill pill-muted">${rows.length} dòng · ${answerCount} mục đáp án</span>
            <span class="te-itbl-hint-inline">${modeInfo.hint}</span>
          </div>
          <div class="qe-tbl-ops">
            <button type="button" class="btn btn-sm btn-primary" data-itbl-add-row="${blk._uid}">＋ Thêm dòng câu hỏi</button>
            ${(mode === "check_radio" || mode === "check_multi" || mode === "fill")
              ? `<button type="button" class="btn btn-sm btn-secondary" data-itbl-add-sub="${blk._uid}">＋ Tiêu đề nhóm</button>`
              : ""
            }
            ${sttIdx === 0
              ? `<button type="button" class="btn btn-sm btn-secondary" data-itbl-renumber="${blk._uid}" title="Tự động đánh lại số thứ tự 1, 2, 3... liên tiếp cho các dòng câu hỏi">🔢 Đánh lại STT</button>`
              : ""
            }
            <button type="button" class="btn btn-sm ${blk._previewOpen ? "btn-primary" : "btn-secondary"}" data-itbl-toggle-preview="${blk._uid}">
              👁 ${blk._previewOpen ? "Ẩn xem trước" : "Xem trước như HS"}
            </button>
          </div>
        </div>

        <!-- Thanh cấu hình gọn + Căn lề nội dung + Tìm nhanh -->
        <div class="te-itbl-meta-bar">
          <label class="te-itbl-meta-field">
            <span>Tên bảng:</span>
            <input type="text" class="form-control form-control-sm" data-itbl-title="${blk._uid}" value="${escapeHtml(inter.title || "")}" placeholder="Tiêu đề hiển thị trong thống kê bài tập (không bắt buộc)..." />
          </label>
          <div class="te-tbl-align-bar" role="group" aria-label="Căn lề nội dung toàn bảng">
            <span class="te-tbl-align-lbl">Căn lề nội dung:</span>
            ${ALIGN_CYCLE.map((al) => {
              const m = ALIGN_META[al];
              return `<button type="button" class="te-tbl-al-btn ${activeTblAlign === al ? "is-on" : ""}" data-itbl-tbl-align="${blk._uid}:${al}" title="${m.title} toàn bộ cột nội dung">${m.ico} ${m.label}</button>`;
            }).join("")}
          </div>
          ${mode === "check_single"
            ? `
              <label class="te-itbl-meta-field is-short">
                <span>Nhãn đánh dấu:</span>
                <input type="text" class="form-control form-control-sm" data-itbl-lbl-checked="${blk._uid}" value="${escapeHtml(inter.checked_label || "× Đánh dấu")}" />
              </label>
              <label class="te-itbl-meta-field is-short">
                <span>Nhãn bỏ trống:</span>
                <input type="text" class="form-control form-control-sm" data-itbl-lbl-unchecked="${blk._uid}" value="${escapeHtml(inter.unchecked_label || "Không đánh dấu")}" />
              </label>
            `
            : ""
          }
          ${rows.length > 8
            ? `
              <label class="te-itbl-meta-field is-search">
                <span>🔍 Tìm dòng:</span>
                <input type="text" class="form-control form-control-sm" data-itbl-search="${blk._uid}" value="${escapeHtml(blk._itblSearch || "")}" placeholder="Gõ từ khóa lọc nhanh (${rows.length} dòng)..." />
              </label>
            `
            : ""
          }
        </div>

        <div class="te-itbl-scroll">
          <table class="te-itbl-grid" data-te-itbl="${blk._uid}">
            ${renderColgroupHtml()}
            <tbody>
              ${renderTableRowsHtml()}
              ${visibleRowIndices.length <= headerCount && searchQuery
                ? `<tr><td colspan="${(mode === "tf_rows" ? 3 : colCount) + 1}" style="text-align:center;padding:18px;color:var(--text-muted);">Không tìm thấy dòng nào khớp với "${escapeHtml(blk._itblSearch)}".</td></tr>`
                : ""
              }
            </tbody>
          </table>
        </div>

        ${blk._previewOpen
          ? `
            <div class="te-live-preview" style="margin-top:10px;">
              <div class="q-editor-preview-lbl">Xem trước Bảng tương tác đúng như giao diện Học sinh</div>
              ${renderDocumentBlocksInteractive([cleanPreviewBlk], false)}
            </div>
          `
          : ""
        }
      </div>
    </div>
  `;
}

// ============================================================================
// BIND SỰ KIỆN CHO BẢNG TƯƠNG TÁC
// ============================================================================
export function bindInteractiveTableEditorEvents(container, ctx) {
  const {
    findSectionAndBlock,
    captureBeforeDiscreteAction,
    captureTypingChange,
    markDirty,
    renderAll,
    setLastFocusedEl,
    showToast,
  } = ctx;

  // Tự giãn chiều cao textarea trong bảng tương tác vừa khít nội dung chữ
  const autoSizeTa = (ta) => {
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(32, ta.scrollHeight)}px`;
  };
  container.querySelectorAll("[data-te-itbl] textarea.te-itbl-cell-ta").forEach((ta) => {
    autoSizeTa(ta);
    ta.addEventListener("input", () => autoSizeTa(ta));
  });

  // Focus tracking cho bảng nổi Kiểu gene & Phân số
  container.querySelectorAll("[data-te-itbl] input, [data-te-itbl] textarea, [data-itbl-title]").forEach((el) => {
    el.addEventListener("focus", () => setLastFocusedEl(el));
  });

  // Căn lề nội dung toàn bảng tương tác
  container.querySelectorAll("[data-itbl-tbl-align]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, alignVal] = btn.dataset.itblTblAlign.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk) return;
      captureBeforeDiscreteAction();
      blk.text_align = alignVal === "left" ? "" : alignVal;
      blk.col_aligns = [];
      blk.cell_aligns = {};
      if (blk.interactive) {
        delete blk.interactive.text_align;
        delete blk.interactive.col_aligns;
        delete blk.interactive.cell_aligns;
      }
      markDirty(true);
      renderAll();
    });
  });

  // Căn lề từng cột độc lập (bấm xoay vòng Trái -> Giữa -> Phải -> Đều)
  container.querySelectorAll("[data-itbl-col-align]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, ciS] = btn.dataset.itblColAlign.split(":");
      const ci = Number(ciS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk) return;
      captureBeforeDiscreteAction();
      const cur = resolveCellAlign(blk, -1, ci, "left");
      const next = ALIGN_CYCLE[(ALIGN_CYCLE.indexOf(cur) + 1) % ALIGN_CYCLE.length];
      if (!Array.isArray(blk.col_aligns)) blk.col_aligns = [];
      while (blk.col_aligns.length <= ci) blk.col_aligns.push("");
      blk.col_aligns[ci] = next;
      markDirty(true);
      renderAll();
    });
  });

  // Nút 1 chạm: Đánh lại STT 1, 2, 3... (hoặc a), b), c)... với tf_rows)
  container.querySelectorAll("[data-itbl-renumber]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.itblRenumber);
      if (!blk?.interactive || !Array.isArray(blk.rows)) return;
      const inter = blk.interactive;
      const mode = getModeKey(inter);
      const headerCount = getHeaderRowCount(inter, mode);
      const colCount = getInteractiveTableColCount(blk);
      captureBeforeDiscreteAction();
      let seq = 0;
      for (let ri = headerCount; ri < blk.rows.length; ri++) {
        const r = blk.rows[ri];
        if (!Array.isArray(r) || isRowSubheader(r, ri, headerCount, mode, inter, colCount)) continue;
        seq += 1;
        r[0] = mode === "tf_rows" ? `${String.fromCharCode(97 + ((seq - 1) % 26))})` : String(seq);
      }
      markDirty(true);
      showToast(`🔢 Đã tự động đánh lại STT cho ${seq} dòng câu hỏi!`, "success");
      renderAll();
    });
  });

  // Sửa tiêu đề bảng / nhãn check_single / ô tìm kiếm
  container.querySelectorAll("[data-itbl-title]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const { blk } = findSectionAndBlock(inp.dataset.itblTitle);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.title = inp.value;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-itbl-lbl-checked]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const { blk } = findSectionAndBlock(inp.dataset.itblLblChecked);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.checked_label = inp.value;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-itbl-lbl-unchecked]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const { blk } = findSectionAndBlock(inp.dataset.itblLblUnchecked);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.unchecked_label = inp.value;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-itbl-search]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const uid = inp.dataset.itblSearch;
      const { blk } = findSectionAndBlock(uid);
      if (!blk) return;
      const pos = inp.selectionStart;
      blk._itblSearch = inp.value;
      renderAll();
      requestAnimationFrame(() => {
        const nextInp = container.querySelector(`[data-itbl-search="${uid}"]`);
        if (nextInp) {
          nextInp.focus();
          try {
            nextInp.setSelectionRange(pos, pos);
          } catch {}
        }
      });
    });
  });

  // Xem trước như Học sinh
  container.querySelectorAll("[data-itbl-toggle-preview]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.itblTogglePreview);
      if (!blk) return;
      blk._previewOpen = !blk._previewOpen;
      renderAll();
    });
  });

  // Sửa tiêu đề nhóm (subheader)
  container.querySelectorAll("[data-itbl-subcell]").forEach((el) => {
    el.addEventListener("input", () => {
      const [uid, riS] = el.dataset.itblSubcell.split(":");
      const ri = Number(riS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk || !Array.isArray(blk.rows) || !blk.rows[ri]) return;
      captureTypingChange();
      blk.rows[ri] = [el.value];
      markDirty(true);
    });
  });

  // Sửa nội dung từng ô chữ trong bảng
  container.querySelectorAll("[data-itbl-cell]").forEach((el) => {
    el.addEventListener("input", () => {
      const [uid, riS, ciS] = el.dataset.itblCell.split(":");
      const ri = Number(riS);
      const ci = Number(ciS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk || !Array.isArray(blk.rows) || !blk.rows[ri]) return;
      captureTypingChange();
      while (blk.rows[ri].length <= ci) blk.rows[ri].push("");
      const prevVal = blk.rows[ri][ci];
      blk.rows[ri][ci] = el.value;
      // Nếu đang sửa ô header cuối của cột đáp án -> đồng bộ luôn col_labels nếu khớp nhãn cũ
      const inter = blk.interactive;
      if (inter?.col_labels && String(ci) in inter.col_labels) {
        const mode = getModeKey(inter);
        const hCnt = getHeaderRowCount(inter, mode);
        if (ri === hCnt - 1 && (!inter.col_labels[String(ci)] || inter.col_labels[String(ci)] === prevVal)) {
          inter.col_labels[String(ci)] = el.value.trim() || inter.col_labels[String(ci)];
        }
      }
      markDirty(true);
    });
  });

  // Helper tạo dòng câu hỏi mới tại vị trí insertIdx
  const insertQuestionRow = (blk, insertIdx, asSubheader = false) => {
    const inter = blk.interactive;
    const mode = getModeKey(inter);
    const colCount = getInteractiveTableColCount(blk);
    const headerCount = getHeaderRowCount(inter, mode);
    const targetIdx = Math.max(headerCount, Math.min(blk.rows.length, insertIdx));

    captureBeforeDiscreteAction();
    // Dịch các đáp án phía dưới xuống 1 bậc
    applyInteractiveRowRemap(inter, (oldIdx) => (oldIdx >= targetIdx ? oldIdx + 1 : oldIdx));

    if (asSubheader) {
      blk.rows.splice(targetIdx, 0, ["Tiêu đề nhóm mới"]);
    } else {
      const newRow = Array(colCount).fill("");
      const qNumber = targetIdx - headerCount + 1;
      if (mode === "tf_rows") {
        newRow[0] = `${String.fromCharCode(97 + ((qNumber - 1) % 26))})`;
        inter.tf_answers = inter.tf_answers || {};
        inter.tf_answers[String(targetIdx)] = "Đúng";
      } else if (mode === "check_radio") {
        newRow[0] = String(qNumber);
        const firstRad = Array.isArray(inter.radio_cols) && inter.radio_cols.length ? inter.radio_cols[0] : 2;
        inter.radio_answers = inter.radio_answers || {};
        inter.radio_answers[String(targetIdx)] = firstRad;
      } else if (mode === "check_multi") {
        newRow[0] = String(qNumber);
        inter.row_answers = inter.row_answers || {};
        inter.row_answers[String(targetIdx)] = [];
      } else if (mode === "check_multi_and_fill") {
        newRow[0] = String(qNumber);
        inter.row_answers = inter.row_answers || {};
        inter.row_answers[String(targetIdx)] = { checks: [], text: "", exact: [] };
      } else {
        newRow[0] = String(qNumber);
      }
      blk.rows.splice(targetIdx, 0, newRow);
    }

    blk._itblSearch = "";
    markDirty(true);
    renderAll();
  };

  container.querySelectorAll("[data-itbl-add-row]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.itblAddRow);
      if (!blk?.interactive) return;
      insertQuestionRow(blk, blk.rows.length, false);
    });
  });

  container.querySelectorAll("[data-itbl-add-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.itblAddSub);
      if (!blk?.interactive) return;
      insertQuestionRow(blk, blk.rows.length, true);
    });
  });

  container.querySelectorAll("[data-itbl-row-ins]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS] = btn.dataset.itblRowIns.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      insertQuestionRow(blk, Number(riS) + 1, false);
    });
  });

  container.querySelectorAll("[data-itbl-row-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS] = btn.dataset.itblRowDel.split(":");
      const ri = Number(riS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      const mode = getModeKey(blk.interactive);
      const headerCount = getHeaderRowCount(blk.interactive, mode);
      if (ri < headerCount || blk.rows.length <= headerCount + 1) return;
      captureBeforeDiscreteAction();
      blk.rows.splice(ri, 1);
      applyInteractiveRowRemap(blk.interactive, (oldIdx) => {
        if (oldIdx === ri) return null;
        return oldIdx > ri ? oldIdx - 1 : oldIdx;
      });
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-row-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, dirS] = btn.dataset.itblRowMove.split(":");
      const ri = Number(riS);
      const dir = Number(dirS);
      const target = ri + dir;
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      const mode = getModeKey(blk.interactive);
      const headerCount = getHeaderRowCount(blk.interactive, mode);
      if (ri < headerCount || target < headerCount || target >= blk.rows.length) return;
      captureBeforeDiscreteAction();
      const tmp = blk.rows[ri];
      blk.rows[ri] = blk.rows[target];
      blk.rows[target] = tmp;
      applyInteractiveRowRemap(blk.interactive, (oldIdx) => {
        if (oldIdx === ri) return target;
        if (oldIdx === target) return ri;
        return oldIdx;
      });
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-toggle-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS] = btn.dataset.itblToggleSub.split(":");
      const ri = Number(riS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive || !blk.rows[ri]) return;
      const inter = blk.interactive;
      const mode = getModeKey(inter);
      const colCount = getInteractiveTableColCount(blk);
      const headerCount = getHeaderRowCount(inter, mode);
      const currentlySub = isRowSubheader(blk.rows[ri], ri, headerCount, mode, inter, colCount);

      captureBeforeDiscreteAction();
      if (currentlySub) {
        const txt = blk.rows[ri].filter((x) => String(x || "").trim()).join(" ");
        const expanded = Array(colCount).fill("");
        expanded[0] = String(ri - headerCount + 1);
        expanded[1] = txt;
        blk.rows[ri] = expanded;
        if (mode === "check_radio") {
          inter.radio_answers = inter.radio_answers || {};
          inter.radio_answers[String(ri)] = inter.radio_cols?.[0] ?? 2;
        } else if (mode === "check_multi") {
          inter.row_answers = inter.row_answers || {};
          inter.row_answers[String(ri)] = [];
        }
      } else {
        const mergedTxt = blk.rows[ri].filter((x) => String(x || "").trim()).join(" ");
        blk.rows[ri] = [mergedTxt || "Tiêu đề nhóm"];
        if (mode === "check_radio" && inter.radio_answers) delete inter.radio_answers[String(ri)];
        if (mode === "check_multi" && inter.row_answers) delete inter.row_answers[String(ri)];
        if (mode === "fill" && inter.answers) {
          for (let ci = 0; ci < colCount; ci++) delete inter.answers[`${ri}:${ci}`];
        }
      }
      markDirty(true);
      renderAll();
    });
  });

  // Đáp án chế độ tf_rows
  container.querySelectorAll("[data-itbl-tf]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, val] = btn.dataset.itblTf.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      blk.interactive.tf_answers = blk.interactive.tf_answers || {};
      blk.interactive.tf_answers[String(riS)] = val;
      markDirty(true);
      renderAll();
    });
  });

  // Đáp án chế độ check_single
  container.querySelectorAll("[data-itbl-chk-single]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS] = btn.dataset.itblChkSingle.split(":");
      const ri = Number(riS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      const set = new Set((blk.interactive.check_rows || []).map(Number));
      if (set.has(ri)) set.delete(ri);
      else set.add(ri);
      blk.interactive.check_rows = Array.from(set).sort((a, b) => a - b);
      markDirty(true);
      renderAll();
    });
  });

  // Đáp án chế độ check_radio
  container.querySelectorAll("[data-itbl-rad]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblRad.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      blk.interactive.radio_answers = blk.interactive.radio_answers || {};
      blk.interactive.radio_answers[String(riS)] = Number(ciS);
      markDirty(true);
      renderAll();
    });
  });

  // Đáp án chế độ check_multi
  container.querySelectorAll("[data-itbl-cm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblCm.split(":");
      const ci = Number(ciS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      blk.interactive.row_answers = blk.interactive.row_answers || {};
      const cur = blk.interactive.row_answers[String(riS)];
      const arr = Array.isArray(cur) ? [...cur.map(Number)] : Array.isArray(cur?.cols) ? [...cur.cols.map(Number)] : [];
      const idx = arr.indexOf(ci);
      if (idx >= 0) arr.splice(idx, 1);
      else arr.push(ci);
      arr.sort((a, b) => a - b);
      if (!Array.isArray(cur) && cur && typeof cur === "object") {
        blk.interactive.row_answers[String(riS)] = { ...cur, cols: arr };
      } else {
        blk.interactive.row_answers[String(riS)] = arr;
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-cm-note]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, riS] = inp.dataset.itblCmNote.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.row_answers = blk.interactive.row_answers || {};
      const cur = blk.interactive.row_answers[String(riS)];
      const cols = Array.isArray(cur) ? cur : Array.isArray(cur?.cols) ? cur.cols : [];
      const note = inp.value;
      blk.interactive.row_answers[String(riS)] = note.trim() ? { cols, note } : cols;
      markDirty(true);
    });
  });

  // Đáp án chế độ check_multi_and_fill
  container.querySelectorAll("[data-itbl-mchk]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblMchk.split(":");
      const ci = Number(ciS);
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      blk.interactive.row_answers = blk.interactive.row_answers || {};
      const cur = blk.interactive.row_answers[String(riS)] || { checks: [], text: "", exact: [] };
      const set = new Set((cur.checks || []).map(Number));
      if (set.has(ci)) set.delete(ci);
      else set.add(ci);
      cur.checks = Array.from(set).sort((a, b) => a - b);
      blk.interactive.row_answers[String(riS)] = cur;
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-mtxt]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, riS] = inp.dataset.itblMtxt.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.row_answers = blk.interactive.row_answers || {};
      const cur = blk.interactive.row_answers[String(riS)] || { checks: [], text: "", exact: [] };
      cur.text = inp.value;
      blk.interactive.row_answers[String(riS)] = cur;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-itbl-mexact]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, riS] = inp.dataset.itblMexact.split(":");
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureTypingChange();
      blk.interactive.row_answers = blk.interactive.row_answers || {};
      const cur = blk.interactive.row_answers[String(riS)] || { checks: [], text: "", exact: [] };
      cur.exact = parseExactVariants(inp.value);
      blk.interactive.row_answers[String(riS)] = cur;
      markDirty(true);
    });
  });

  // Đáp án chế độ fill (từng ô ri:ci)
  container.querySelectorAll("[data-itbl-fill-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblFillAdd.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive) return;
      captureBeforeDiscreteAction();
      blk.interactive.answers = blk.interactive.answers || {};
      const existingTxt = String(blk.rows?.[Number(riS)]?.[Number(ciS)] || "").trim();
      blk.interactive.answers[coord] = {
        answer: existingTxt && !/^[\.\…\_\-]+$/.test(existingTxt) ? existingTxt : "",
        grade_type: "compare",
      };
      if (blk.rows?.[Number(riS)]) blk.rows[Number(riS)][Number(ciS)] = "...";
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-fill-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblFillRemove.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      if (!blk?.interactive?.answers) return;
      captureBeforeDiscreteAction();
      const prevAns = blk.interactive.answers[coord]?.answer || "";
      delete blk.interactive.answers[coord];
      if (blk.rows?.[Number(riS)] && (!blk.rows[Number(riS)][Number(ciS)] || /^[\.\…\_\-]+$/.test(blk.rows[Number(riS)][Number(ciS)]))) {
        blk.rows[Number(riS)][Number(ciS)] = prevAns;
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-fill-grade]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblFillGrade.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      const cellMeta = blk?.interactive?.answers?.[coord];
      if (!cellMeta) return;
      captureBeforeDiscreteAction();
      if (cellMeta.grade_type === "exact") {
        cellMeta.grade_type = "compare";
      } else {
        cellMeta.grade_type = "exact";
        if (!Array.isArray(cellMeta.exact) || !cellMeta.exact.length) {
          cellMeta.exact = cellMeta.answer ? [cellMeta.answer] : [];
        }
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-fill-multi]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, riS, ciS] = btn.dataset.itblFillMulti.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      const cellMeta = blk?.interactive?.answers?.[coord];
      if (!cellMeta) return;
      captureBeforeDiscreteAction();
      cellMeta.multiline = !cellMeta.multiline;
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-itbl-fill-ans]").forEach((el) => {
    el.addEventListener("input", () => {
      const [uid, riS, ciS] = el.dataset.itblFillAns.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      const cellMeta = blk?.interactive?.answers?.[coord];
      if (!cellMeta) return;
      captureTypingChange();
      cellMeta.answer = el.value;
      markDirty(true);
      const pv = container.querySelector(`[data-itbl-fill-prev="${uid}:${coord}"]`);
      if (pv) {
        pv.innerHTML = formatBioHtml(el.value || "");
        pv.style.display = hasFormulaSyntax(el.value) ? "" : "none";
      }
    });
  });

  container.querySelectorAll("[data-itbl-fill-exact]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, riS, ciS] = inp.dataset.itblFillExact.split(":");
      const coord = `${riS}:${ciS}`;
      const { blk } = findSectionAndBlock(uid);
      const cellMeta = blk?.interactive?.answers?.[coord];
      if (!cellMeta) return;
      captureTypingChange();
      cellMeta.exact = parseExactVariants(inp.value);
      markDirty(true);
    });
  });
}

// ============================================================================
// RENDER & BIND TRÌNH SỬA ĐÁP ÁN CHO BÀI TẬP GẮN TRÊN ĐOẠN VĂN (exercise / exercise_group)
// ============================================================================
export function renderParagraphExerciseEditorHtml(blk) {
  const ex = blk._extra?.exercise || null;
  const eg = blk._extra?.exercise_group || null;
  if (!ex && !eg) return "";

  const isOpen = Boolean(blk._exEditorOpen);
  const summaryTxt = ex
    ? `Đáp án: ${String(ex.answer || "(chưa nhập)").slice(0, 64)}${String(ex.answer || "").length > 64 ? "..." : ""}`
    : `Nhóm ${(eg.items || []).length} ô điền đáp án${eg.title ? ` · ${eg.title}` : ""}`;

  const renderSingleExBody = () => {
    const mode = ex.mode || "input";
    const isTf = mode === "true_false";
    const isExact = ex.grade_type === "exact";
    const exactStr = Array.isArray(ex.exact) ? ex.exact.join("; ") : "";
    const ans = String(ex.answer || "");
    const isTrue = ans.toLowerCase() === "đúng" || ans.toLowerCase() === "dung";
    const isFalse = ans.toLowerCase() === "sai";

    return `
      <div class="te-ex-panel-body">
        <div class="te-ex-ctrl-row">
          <label class="te-ex-mini-lbl">
            <span>Kiểu câu trả lời:</span>
            <select class="form-control form-control-sm" data-ex-single-mode="${blk._uid}">
              <option value="input" ${mode === "input" ? "selected" : ""}>Ô điền ngắn (1 dòng)</option>
              <option value="textarea" ${mode === "textarea" ? "selected" : ""}>Đoạn tự luận / Sơ đồ lai (nhiều dòng)</option>
              <option value="true_false" ${mode === "true_false" ? "selected" : ""}>Chọn Đúng / Sai</option>
            </select>
          </label>
          ${!isTf
            ? `
              <label class="te-ex-mini-lbl">
                <span>Cách chấm:</span>
                <select class="form-control form-control-sm" data-ex-single-grade="${blk._uid}">
                  <option value="compare" ${!isExact ? "selected" : ""}>Đối chiếu đáp án kế bên</option>
                  <option value="exact" ${isExact ? "selected" : ""}>Chấm chính xác tự động</option>
                </select>
              </label>
            `
            : ""
          }
        </div>

        ${isTf
          ? `
            <div class="te-itbl-tf-pick" style="justify-content:flex-start;">
              <span style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);">Đáp án đúng:</span>
              <button type="button" class="te-itbl-ans-btn ${isTrue ? "is-true-on" : ""}" data-ex-single-tf="${blk._uid}:Đúng">✓ Đúng</button>
              <button type="button" class="te-itbl-ans-btn ${isFalse ? "is-false-on" : ""}" data-ex-single-tf="${blk._uid}:Sai">✕ Sai</button>
            </div>
          `
          : `
            <div class="te-ex-field-group">
              <label>🎯 Đáp án đúng chuẩn (hỗ trợ kiểu gene &amp; phân số):</label>
              ${mode === "textarea"
                ? `<textarea class="form-control form-control-sm" rows="3" data-ex-single-ans="${blk._uid}" placeholder="Nhập đáp án đúng chuẩn...">${escapeHtml(ans)}</textarea>`
                : `<input type="text" class="form-control form-control-sm" data-ex-single-ans="${blk._uid}" value="${escapeHtml(ans)}" placeholder="Nhập đáp án đúng chuẩn..." />`
              }
              <div class="te-itbl-mini-prev" data-ex-single-prev="${blk._uid}" style="${hasFormulaSyntax(ans) ? "" : "display:none;"}">${formatBioHtml(ans)}</div>
            </div>
            ${isExact
              ? `
                <div class="te-ex-field-group">
                  <label>Các cách viết chấp nhận chấm Đúng (phân tách bằng dấu <code>;</code>):</label>
                  <input type="text" class="form-control form-control-sm" data-ex-single-exact="${blk._uid}" value="${escapeHtml(exactStr)}" placeholder="VD: 1/4; 25%; 0,25" />
                </div>
              `
              : ""
            }
          `
        }
      </div>
    `;
  };

  const renderGroupExBody = () => {
    const items = Array.isArray(eg.items) ? eg.items : [];
    const cols = Number(eg.columns || 1);
    return `
      <div class="te-ex-panel-body">
        <div class="te-ex-ctrl-row">
          <label class="te-ex-mini-lbl" style="flex:1;min-width:220px;">
            <span>Tiêu đề nhóm:</span>
            <input type="text" class="form-control form-control-sm" data-ex-grp-title="${blk._uid}" value="${escapeHtml(eg.title || "")}" placeholder="VD: Điền chú thích tương ứng..." />
          </label>
          <label class="te-ex-mini-lbl">
            <span>Bố cục:</span>
            <select class="form-control form-control-sm" data-ex-grp-cols="${blk._uid}">
              <option value="1" ${cols === 1 ? "selected" : ""}>1 cột</option>
              <option value="2" ${cols === 2 ? "selected" : ""}>2 cột</option>
              <option value="3" ${cols === 3 ? "selected" : ""}>3 cột</option>
            </select>
          </label>
          <button type="button" class="btn btn-sm btn-primary" data-ex-grp-add="${blk._uid}">＋ Thêm ý đáp án</button>
        </div>

        <div class="te-ex-grp-list">
          ${items
            .map((it, idx) => {
              const mode = it.mode || "input";
              const isTf = mode === "true_false";
              const isExact = it.grade_type === "exact";
              const exactStr = Array.isArray(it.exact) ? it.exact.join("; ") : "";
              const ans = String(it.answer || "");
              const isTrue = ans.toLowerCase() === "đúng" || ans.toLowerCase() === "dung";
              const isFalse = ans.toLowerCase() === "sai";
              return `
                <div class="te-ex-grp-item">
                  <div class="te-ex-grp-item-top">
                    <input type="text" class="form-control form-control-sm te-ex-grp-lbl-inp" data-ex-gi-label="${blk._uid}:${idx}" value="${escapeHtml(it.label || "")}" placeholder="Nhãn ý (VD: 1., a)...)..." />
                    <select class="form-control form-control-sm" style="width:auto;" data-ex-gi-mode="${blk._uid}:${idx}">
                      <option value="input" ${mode === "input" ? "selected" : ""}>Ô ngắn</option>
                      <option value="textarea" ${mode === "textarea" ? "selected" : ""}>Nhiều dòng</option>
                      <option value="true_false" ${mode === "true_false" ? "selected" : ""}>Đúng/Sai</option>
                    </select>
                    ${!isTf
                      ? `<button type="button" class="te-itbl-pill-toggle ${isExact ? "is-on" : ""}" data-ex-gi-grade="${blk._uid}:${idx}">${isExact ? "Chấm chính xác" : "Đối chiếu"}</button>`
                      : ""
                    }
                    <button type="button" class="te-itbl-mini-btn is-danger" data-ex-gi-del="${blk._uid}:${idx}" ${items.length <= 1 ? "disabled" : ""} title="Xoá ý này">🗑</button>
                  </div>
                  ${isTf
                    ? `
                      <div class="te-itbl-tf-pick" style="justify-content:flex-start;margin-top:6px;">
                        <button type="button" class="te-itbl-ans-btn ${isTrue ? "is-true-on" : ""}" data-ex-gi-tf="${blk._uid}:${idx}:Đúng">✓ Đúng</button>
                        <button type="button" class="te-itbl-ans-btn ${isFalse ? "is-false-on" : ""}" data-ex-gi-tf="${blk._uid}:${idx}:Sai">✕ Sai</button>
                      </div>
                    `
                    : `
                      <div class="te-ex-grp-item-ans">
                        ${mode === "textarea"
                          ? `<textarea class="form-control form-control-sm" rows="2" data-ex-gi-ans="${blk._uid}:${idx}" placeholder="Nhập đáp án đúng chuẩn...">${escapeHtml(ans)}</textarea>`
                          : `<input type="text" class="form-control form-control-sm" data-ex-gi-ans="${blk._uid}:${idx}" value="${escapeHtml(ans)}" placeholder="Nhập đáp án đúng chuẩn..." />`
                        }
                        <div class="te-itbl-mini-prev" data-ex-gi-prev="${blk._uid}:${idx}" style="${hasFormulaSyntax(ans) ? "" : "display:none;"}">${formatBioHtml(ans)}</div>
                        ${isExact
                          ? `<input type="text" class="te-itbl-note-inp" data-ex-gi-exact="${blk._uid}:${idx}" value="${escapeHtml(exactStr)}" placeholder="Các đáp án chấm Đúng (ngăn bằng ;)..." />`
                          : ""
                        }
                      </div>
                    `
                  }
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  };

  return `
    <div class="te-ex-editor-box ${isOpen ? "is-open" : ""}">
      <div class="te-ex-editor-head">
        <div class="te-ex-head-left">
          <span class="te-ex-badge-pill">🎯 Bài tập tương tác</span>
          <span class="te-ex-summary-txt">${escapeHtml(summaryTxt)}</span>
        </div>
        <button type="button" class="btn btn-sm ${isOpen ? "btn-primary" : "btn-secondary"}" data-ex-toggle-editor="${blk._uid}">
          ${isOpen ? "▾ Thu gọn đáp án" : "✏️ Sửa đáp án"}
        </button>
      </div>
      ${isOpen ? (ex ? renderSingleExBody() : renderGroupExBody()) : ""}
    </div>
  `;
}

export function bindParagraphExerciseEditorEvents(container, ctx) {
  const {
    findSectionAndBlock,
    captureBeforeDiscreteAction,
    captureTypingChange,
    markDirty,
    renderAll,
    setLastFocusedEl,
  } = ctx;

  container.querySelectorAll(".te-ex-editor-box input, .te-ex-editor-box textarea").forEach((el) => {
    el.addEventListener("focus", () => setLastFocusedEl(el));
  });

  container.querySelectorAll("[data-ex-toggle-editor]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.exToggleEditor);
      if (!blk) return;
      blk._exEditorOpen = !blk._exEditorOpen;
      renderAll();
    });
  });

  // Single exercise
  container.querySelectorAll("[data-ex-single-mode]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const { blk } = findSectionAndBlock(sel.dataset.exSingleMode);
      const ex = blk?._extra?.exercise;
      if (!ex) return;
      captureBeforeDiscreteAction();
      ex.mode = sel.value;
      if (ex.mode === "true_false" && !/^(đúng|sai)$/i.test(String(ex.answer || "").trim())) {
        ex.answer = "Đúng";
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-single-grade]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const { blk } = findSectionAndBlock(sel.dataset.exSingleGrade);
      const ex = blk?._extra?.exercise;
      if (!ex) return;
      captureBeforeDiscreteAction();
      ex.grade_type = sel.value;
      if (ex.grade_type === "exact" && (!Array.isArray(ex.exact) || !ex.exact.length)) {
        ex.exact = ex.answer ? [ex.answer] : [];
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-single-tf]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, val] = btn.dataset.exSingleTf.split(":");
      const { blk } = findSectionAndBlock(uid);
      const ex = blk?._extra?.exercise;
      if (!ex) return;
      captureBeforeDiscreteAction();
      ex.answer = val;
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-single-ans]").forEach((el) => {
    el.addEventListener("input", () => {
      const uid = el.dataset.exSingleAns;
      const { blk } = findSectionAndBlock(uid);
      const ex = blk?._extra?.exercise;
      if (!ex) return;
      captureTypingChange();
      ex.answer = el.value;
      markDirty(true);
      const pv = container.querySelector(`[data-ex-single-prev="${uid}"]`);
      if (pv) {
        pv.innerHTML = formatBioHtml(el.value || "");
        pv.style.display = hasFormulaSyntax(el.value) ? "" : "none";
      }
    });
  });

  container.querySelectorAll("[data-ex-single-exact]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const { blk } = findSectionAndBlock(inp.dataset.exSingleExact);
      const ex = blk?._extra?.exercise;
      if (!ex) return;
      captureTypingChange();
      ex.exact = parseExactVariants(inp.value);
      markDirty(true);
    });
  });

  // Exercise group
  container.querySelectorAll("[data-ex-grp-title]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const { blk } = findSectionAndBlock(inp.dataset.exGrpTitle);
      const eg = blk?._extra?.exercise_group;
      if (!eg) return;
      captureTypingChange();
      eg.title = inp.value;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-ex-grp-cols]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const { blk } = findSectionAndBlock(sel.dataset.exGrpCols);
      const eg = blk?._extra?.exercise_group;
      if (!eg) return;
      captureBeforeDiscreteAction();
      eg.columns = Number(sel.value) || 1;
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-grp-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const { blk } = findSectionAndBlock(btn.dataset.exGrpAdd);
      const eg = blk?._extra?.exercise_group;
      if (!eg) return;
      captureBeforeDiscreteAction();
      eg.items = Array.isArray(eg.items) ? eg.items : [];
      const n = eg.items.length + 1;
      eg.items.push({
        id: `${eg.id || "eg"}-item-${Date.now().toString(36)}-${n}`,
        label: `Ý ${n}:`,
        mode: "input",
        answer: "",
        grade_type: "compare",
      });
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-gi-label]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, idxS] = inp.dataset.exGiLabel.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureTypingChange();
      it.label = inp.value;
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-ex-gi-mode]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const [uid, idxS] = sel.dataset.exGiMode.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureBeforeDiscreteAction();
      it.mode = sel.value;
      if (it.mode === "true_false" && !/^(đúng|sai)$/i.test(String(it.answer || "").trim())) {
        it.answer = "Đúng";
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-gi-grade]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, idxS] = btn.dataset.exGiGrade.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureBeforeDiscreteAction();
      if (it.grade_type === "exact") {
        it.grade_type = "compare";
      } else {
        it.grade_type = "exact";
        if (!Array.isArray(it.exact) || !it.exact.length) {
          it.exact = it.answer ? [it.answer] : [];
        }
      }
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-gi-tf]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, idxS, val] = btn.dataset.exGiTf.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureBeforeDiscreteAction();
      it.answer = val;
      markDirty(true);
      renderAll();
    });
  });

  container.querySelectorAll("[data-ex-gi-ans]").forEach((el) => {
    el.addEventListener("input", () => {
      const [uid, idxS] = el.dataset.exGiAns.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureTypingChange();
      it.answer = el.value;
      markDirty(true);
      const pv = container.querySelector(`[data-ex-gi-prev="${uid}:${idxS}"]`);
      if (pv) {
        pv.innerHTML = formatBioHtml(el.value || "");
        pv.style.display = hasFormulaSyntax(el.value) ? "" : "none";
      }
    });
  });

  container.querySelectorAll("[data-ex-gi-exact]").forEach((inp) => {
    inp.addEventListener("input", () => {
      const [uid, idxS] = inp.dataset.exGiExact.split(":");
      const { blk } = findSectionAndBlock(uid);
      const it = blk?._extra?.exercise_group?.items?.[Number(idxS)];
      if (!it) return;
      captureTypingChange();
      it.exact = parseExactVariants(inp.value);
      markDirty(true);
    });
  });

  container.querySelectorAll("[data-ex-gi-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [uid, idxS] = btn.dataset.exGiDel.split(":");
      const { blk } = findSectionAndBlock(uid);
      const items = blk?._extra?.exercise_group?.items;
      if (!Array.isArray(items) || items.length <= 1) return;
      captureBeforeDiscreteAction();
      items.splice(Number(idxS), 1);
      markDirty(true);
      renderAll();
    });
  });
}
