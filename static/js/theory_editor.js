// Trình biên soạn Lý thuyết nâng cấp theo phong cách Microsoft Word + Notion (v52)
// - Phân cấp 4 cấp rõ ràng: Đề mục lớn (Cấp 1) → Đề mục H1/H2/H3 (Cấp 2) → Nội dung (Cấp 3) → Nội dung con thụt lề (Cấp 4)
// - Thanh công cụ định dạng 4 nhóm: Cấu trúc, Định dạng chữ (B/I/U/S, cỡ, kiểu, màu, nền), Căn chỉnh 4 chiều, Màu sắc giáo dục & Sao chép định dạng
// - Nút "+ Thêm nội dung" tập trung (10 loại khối), thanh điều khiển nổi khi rê chuột/chọn, Kéo thả (Drag & Drop)
// - Auto-Save (Đang lưu / Đã lưu / Lỗi lưu), Undo/Redo, Xem trước như Học sinh, Phím tắt, Nhân bản đề mục, Thu gọn toàn bộ
// - Giữ nguyên 100% thanh công cụ ký tự Sinh học, trình sửa Bảng gộp/tách ô, chỉnh Hình ảnh và bảo toàn 100% dữ liệu & bài tập tương tác cũ

import { api, clientCache, withBase } from "./api.js";
import {
  closeFloatingBioMathPalette,
  isFloatingBioMathOpen,
  openFloatingBioMathPalette,
} from "./bio_math_toolbar.js?v=20261215-v54";
import { escapeHtml, formatBioHtml } from "./format.js";
import {
  buildTableMergeLookup,
  computeAutoTableColLayout,
  computeSectionAutoNumbers,
  detectSttColIndex,
  getSectionRenderMeta,
  renderDocumentBlocksInteractive,
  resolveCellAlign,
} from "./interactive_blocks.js?v=20261215-v57";
import {
  bindInteractiveTableEditorEvents,
  bindParagraphExerciseEditorEvents,
  renderInteractiveTableEditorHtml,
  renderParagraphExerciseEditorHtml,
} from "./interactive_editor_panel.js?v=20261215-v57";
import { standardizeGenotypeText } from "./mock_exam.js?v=20261215-v54";

const IMG_SIZE_PRESETS = [
  { label: "Nhỏ (260px)", w: 260 },
  { label: "Vừa (420px)", w: 420 },
  { label: "Lớn (600px)", w: 600 },
  { label: "Rộng (760px)", w: 760 },
  { label: "Mặc định", w: null },
];

const QUICK_TEXT_COLORS = [
  "#0B252B", "#0F766E", "#0E7490", "#1D4ED8", "#4338CA", "#7E22CE",
  "#BE123C", "#B91C1C", "#B45309", "#15803D", "#334155", "#64748B",
];

const QUICK_BG_COLORS = [
  "#F0FDFA", "#CCFBF1", "#E0F2FE", "#EFF6FF", "#EEF2FF", "#F3E8FF",
  "#FFF1F2", "#FEF2F2", "#FFFBEB", "#FEF3C7", "#F0FDF4", "#F1F5F9",
];

const EDU_COLOR_THEMES = [
  { name: "Xanh ngọc Sinh học", color: "#0F5C55", bg: "#E6F7F4" },
  { name: "Xanh Navy học thuật", color: "#0B252B", bg: "#EDF2F7" },
  { name: "Vàng ghi nhớ", color: "#92400E", bg: "#FEF3C7" },
  { name: "Xanh lam công thức", color: "#1E40AF", bg: "#DBEAFE" },
  { name: "Đỏ lưu ý quan trọng", color: "#9F1239", bg: "#FFE4E6" },
  { name: "Xanh lá trọng tâm", color: "#166534", bg: "#DCFCE7" },
];

const FONT_SIZE_OPTIONS = [13, 14, 15, 16, 18, 20, 22, 24, 28];

const FONT_FAMILY_OPTIONS = [
  { val: "", label: "Mặc định (Be Vietnam Pro)" },
  { val: "sans", label: "Không chân (Inter)" },
  { val: "serif", label: "Có chân (Georgia)" },
  { val: "mono", label: "Đơn cách (Mono)" },
];

const BLOCK_KIND_OPTIONS = [
  { val: "paragraph", label: "Văn bản thường", short: "Văn bản" },
  { val: "h1", label: "Tiêu đề lớn (H1)", short: "Tiêu đề lớn" },
  { val: "h2", label: "Tiêu đề vừa (H2)", short: "Tiêu đề vừa" },
  { val: "h3", label: "Tiêu đề nhỏ (H3)", short: "Tiêu đề nhỏ" },
  { val: "bullet", label: "Gạch đầu dòng", short: "• Danh sách" },
  { val: "numbered", label: "Danh sách đánh số", short: "1. Đánh số" },
  { val: "note", label: "Khối ghi chú", short: "📝 Ghi chú" },
  { val: "highlight", label: "Nội dung nhấn mạnh", short: "★ Nhấn mạnh" },
  { val: "formula", label: "Công thức / Ký hiệu", short: "🧬 Công thức" },
];

const ADD_MENU_ITEMS = [
  { group: "Đề mục (Cấp 1 & 2)", items: [
    { act: "major_sec", ico: "📑", title: "Thêm đề mục lớn", desc: "Cấp 1 · Chương / Phần lớn có nền & viền nổi bật" },
    { act: "sub_sec", ico: "📌", title: "Thêm đề mục nhỏ", desc: "Cấp 2 · Mục H1 / H2 / H3, hỗ trợ tự đánh số" },
  ]},
  { group: "Nội dung văn bản (Cấp 3 & 4)", items: [
    { act: "paragraph", ico: "¶", title: "Thêm đoạn văn", desc: "Văn bản thường, định dạng & căn lề độc lập" },
    { act: "bullet", ico: "•", title: "Thêm danh sách gạch đầu dòng", desc: "Liệt kê ý chính, hỗ trợ thụt lề nhiều cấp" },
    { act: "numbered", ico: "1.", title: "Thêm danh sách đánh số", desc: "Tự động đánh số 1., 2., 3. liên tiếp" },
    { act: "h3", ico: "H3", title: "Thêm tiểu mục con (Cấp 4)", desc: "Tiêu đề nhỏ thụt lề nằm bên trong đề mục" },
  ]},
  { group: "Khối nổi bật & Học thuật", items: [
    { act: "note", ico: "📝", title: "Thêm khối ghi chú", desc: "Hộp lưu ý / kiến thức mở rộng" },
    { act: "highlight", ico: "★", title: "Thêm nội dung nhấn mạnh", desc: "Khối trọng tâm thi Tốt nghiệp" },
    { act: "formula", ico: "🧬", title: "Thêm công thức", desc: "Khối công thức Sinh học, sơ đồ lai, ký hiệu" },
  ]},
  { group: "Hình ảnh & Bảng biểu", items: [
    { act: "image", ico: "🖼", title: "Thêm hình ảnh", desc: "Tải từ máy, dán Ctrl+V hoặc URL, căn lề & chú thích" },
    { act: "table", ico: "📊", title: "Thêm bảng", desc: "Tạo lưới, dán Excel/Word, gộp/tách ô" },
  ]},
];

const SAVED_COLORS_STORAGE_KEY = "sh12_te_saved_colors_v1";

function loadSavedColors() {
  try {
    const raw = localStorage.getItem(SAVED_COLORS_STORAGE_KEY);
    const arr = JSON.parse(raw || "[]");
    if (Array.isArray(arr)) {
      return arr.filter((c) => /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(c || ""))).slice(0, 12);
    }
  } catch {}
  return ["#0F766E", "#0B252B", "#FEF3C7", "#E6F7F4"];
}

function persistSavedColors(colors) {
  try {
    localStorage.setItem(SAVED_COLORS_STORAGE_KEY, JSON.stringify((colors || []).slice(0, 12)));
  } catch {}
}

let _uidSeq = 1;
function nextUid(prefix = "te") {
  _uidSeq += 1;
  return `${prefix}-${_uidSeq}-${Date.now().toString(36).slice(-4)}`;
}

function isTextBlock(b) {
  if (!b || typeof b !== "object") return false;
  const t = String(b.type || "paragraph").toLowerCase();
  if (t === "paragraph" || t === "text") return true;
  if (t !== "image" && t !== "table" && typeof b.text === "string") return true;
  return false;
}

function isLockedTheoryBlock(b) {
  if (!b || typeof b !== "object") return false;
  // Các khối hidden_by_group là phần tử phụ ẩn đã gộp vào exercise_group -> giữ ẩn & bảo toàn nguyên vẹn
  if (b.hidden_by_group) return true;
  // Toàn bộ bảng thường, bảng tương tác (interactive), hình ảnh và văn bản (kể cả có exercise / exercise_group) đều mở chỉnh sửa trực tiếp!
  const t = String(b.type || "paragraph").toLowerCase();
  if (t === "image" || t === "table" || isTextBlock(b)) return false;
  return true;
}

function inferBlockKind(blk) {
  if (blk.block_kind) return blk.block_kind;
  if (/^[-–+•]\s*/.test(blk.text || "")) return "bullet";
  return "paragraph";
}

function cleanStyleObj(st) {
  if (!st || typeof st !== "object") return null;
  const out = {};
  if (st.italic) out.italic = true;
  if (st.underline) out.underline = true;
  if (st.strike) out.strike = true;
  if (st.font_size && Number(st.font_size) >= 11 && Number(st.font_size) <= 36) out.font_size = Math.round(Number(st.font_size));
  if (st.font_family && ["sans", "serif", "mono"].includes(st.font_family)) out.font_family = st.font_family;
  if (st.color && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(st.color)) out.color = st.color;
  if (st.bg && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(st.bg)) out.bg = st.bg;
  if (st.align && ["left", "center", "right", "justify"].includes(st.align) && st.align !== "left") out.align = st.align;
  if (st.border && ["left", "box"].includes(st.border)) out.border = st.border;
  if (st.note_tone && ["teal", "amber", "blue", "rose"].includes(st.note_tone)) out.note_tone = st.note_tone;
  return Object.keys(out).length ? out : null;
}

function cleanSecStyleObj(st) {
  if (!st || typeof st !== "object") return null;
  const out = {};
  if (st.level && ["major", "h1", "h2", "h3"].includes(st.level) && st.level !== "h2") out.level = st.level;
  if (st.auto_number) out.auto_number = true;
  if (st.color && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(st.color)) out.color = st.color;
  if (st.bg && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(st.bg)) out.bg = st.bg;
  if (st.font_size && Number(st.font_size) >= 12 && Number(st.font_size) <= 36) out.font_size = Math.round(Number(st.font_size));
  if (st.font_family && ["sans", "serif", "mono"].includes(st.font_family)) out.font_family = st.font_family;
  if (st.bold === false) out.bold = false;
  else if (st.bold === true && Object.keys(out).length > 0) out.bold = true;
  if (st.align && ["left", "center", "right", "justify"].includes(st.align) && st.align !== "left") out.align = st.align;
  if (st.border && ["none", "left", "bottom", "box"].includes(st.border)) out.border = st.border;
  if (st.space_before !== undefined && st.space_before !== null && st.space_before !== "" && Number(st.space_before) >= 0) {
    out.space_before = Math.min(72, Math.round(Number(st.space_before)));
  }
  if (st.space_after !== undefined && st.space_after !== null && st.space_after !== "" && Number(st.space_after) >= 0) {
    out.space_after = Math.min(72, Math.round(Number(st.space_after)));
  }
  return Object.keys(out).length ? out : null;
}

function cloneLessonToDraft(origLesson) {
  const cloned = JSON.parse(JSON.stringify(origLesson || {}));
  const origSections = Array.isArray(cloned.sections) ? cloned.sections : [];
  const sections = origSections.map((sec, sIdx) => {
    const rawBlocks = Array.isArray(sec.blocks) && sec.blocks.length
      ? sec.blocks
      : (Array.isArray(sec.points) ? sec.points : []).map((pt) => {
          const t = String(pt || "").trim();
          return {
            type: "text",
            text: /^[-–+•]\s*/.test(t) ? t : t ? `- ${t}` : "",
            is_bold: false,
          };
        });

    const blocks = rawBlocks.map((b) => {
      if (isLockedTheoryBlock(b)) {
        return {
          _uid: nextUid("blk"),
          _locked: true,
          _collapsed: false,
          _raw: JSON.parse(JSON.stringify(b)),
        };
      }
      const bType = String(b.type || "paragraph").toLowerCase();
      if (bType === "image") {
        return {
          _uid: nextUid("img"),
          _locked: false,
          _collapsed: false,
          type: "image",
          indent: Math.max(0, Math.min(3, Number(b.indent || 0))),
          src: String(b.src || ""),
          caption: String(b.caption || ""),
          width: b.width !== undefined && b.width !== null && Number(b.width) > 0 ? Number(b.width) : null,
          align: b.align === "left" || b.align === "center" || b.align === "right" ? b.align : null,
          _urlOpen: false,
        };
      }
      if (bType === "table") {
        const hasInter = Boolean(b.interactive && typeof b.interactive === "object");
        const rawRows = Array.isArray(b.rows) && b.rows.length
          ? b.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]))
          : [["Cột 1", "Cột 2"], ["", ""]];
        const maxCols = Math.max(1, ...rawRows.map((r) => r.length));
        const normRows = rawRows.map((r) => {
          // Bảng tương tác: giữ nguyên dòng tiêu đề nhóm 1 phần tử (r.length === 1) để hiển thị colspan chuẩn
          if (hasInter && r.length === 1 && maxCols > 1) return [r[0]];
          const pad = [...r];
          while (pad.length < maxCols) pad.push("");
          return pad;
        });
        return {
          _uid: nextUid("tbl"),
          _locked: false,
          _collapsed: false,
          type: "table",
          indent: Math.max(0, Math.min(3, Number(b.indent || 0))),
          rows: normRows,
          merges: Array.isArray(b.merges) ? b.merges.map((m) => ({ ...m })) : [],
          interactive: hasInter ? JSON.parse(JSON.stringify(b.interactive)) : null,
          text_align: b.text_align || b.interactive?.text_align || "",
          col_aligns: Array.isArray(b.col_aligns)
            ? [...b.col_aligns]
            : Array.isArray(b.interactive?.col_aligns)
            ? [...b.interactive.col_aligns]
            : [],
          cell_aligns:
            b.cell_aligns && typeof b.cell_aligns === "object"
              ? { ...b.cell_aligns }
              : b.interactive?.cell_aligns && typeof b.interactive.cell_aligns === "object"
              ? { ...b.interactive.cell_aligns }
              : {},
          _origImages: Array.isArray(b.images) ? [...b.images] : null,
          _previewOpen: false,
          _pasteOpen: false,
          _itblSearch: "",
        };
      }
      const blkExtra = {};
      Object.keys(b).forEach((k) => {
        if (!["type", "text", "is_bold", "block_kind", "indent", "style"].includes(k)) {
          blkExtra[k] = b[k];
        }
      });
      return {
        _uid: nextUid("p"),
        _locked: false,
        _collapsed: false,
        _exEditorOpen: false,
        _origType: b.type || "text",
        _extra: blkExtra,
        type: "paragraph",
        block_kind: b.block_kind || "",
        indent: Math.max(0, Math.min(3, Number(b.indent || 0))),
        text: String(b.text || ""),
        is_bold: Boolean(b.is_bold),
        style: b.style && typeof b.style === "object" ? { ...b.style } : {},
      };
    });

    const secExtra = {};
    Object.keys(sec).forEach((k) => {
      if (!["heading", "blocks", "points", "sec_style"].includes(k)) {
        secExtra[k] = sec[k];
      }
    });

    return {
      _uid: nextUid("sec"),
      _extra: secExtra,
      _collapsed: false,
      heading: String(sec.heading || `Mục ${sIdx + 1}`),
      sec_style: sec.sec_style && typeof sec.sec_style === "object" ? { ...sec.sec_style } : {},
      blocks,
      _tblCreatorOpen: false,
      _tblRows: 3,
      _tblCols: 3,
      _tblPasteOpen: false,
    };
  });

  const lessonExtra = {};
  Object.keys(cloned).forEach((k) => {
    if (!["id", "number", "title", "sections"].includes(k)) {
      lessonExtra[k] = cloned[k];
    }
  });

  return {
    id: cloned.id || "",
    number: String(cloned.number || ""),
    title: String(cloned.title || ""),
    _extra: lessonExtra,
    sections,
  };
}

function serializeDraftLesson(draftLesson) {
  const sections = (draftLesson.sections || []).map((sec) => {
    const blocks = [];
    for (const blk of sec.blocks || []) {
      if (blk._locked && blk._raw) {
        blocks.push(JSON.parse(JSON.stringify(blk._raw)));
        continue;
      }
      if (blk.type === "image") {
        const src = String(blk.src || "").trim();
        if (!src) continue;
        const outImg = {
          type: "image",
          src,
          caption: String(blk.caption || "").trim(),
        };
        if (blk.width !== null && blk.width !== undefined && Number(blk.width) > 0) {
          outImg.width = Math.max(140, Math.min(900, Math.round(Number(blk.width))));
        }
        if (blk.align === "left" || blk.align === "center" || blk.align === "right") {
          outImg.align = blk.align;
        }
        if (Number(blk.indent || 0) > 0) outImg.indent = Math.min(3, Math.round(Number(blk.indent)));
        blocks.push(outImg);
      } else if (blk.type === "table") {
        const rows = Array.isArray(blk.rows) ? blk.rows : [];
        if (!rows.length) continue;
        const hasInter = Boolean(blk.interactive && typeof blk.interactive === "object");
        const maxC = Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 1)));
        const normRows = rows.map((r) => {
          const arr = Array.isArray(r) ? r.map((c) => String(c ?? "").trim()) : [String(r ?? "").trim()];
          if (hasInter && arr.length === 1 && maxC > 1) return [arr[0]];
          const pad = [...arr];
          while (pad.length < maxC) pad.push("");
          return pad;
        });
        const outTbl = { type: "table", rows: normRows };
        if (hasInter) {
          outTbl.interactive = JSON.parse(JSON.stringify(blk.interactive));
        } else {
          const { cleanMerges } = buildTableMergeLookup(normRows, blk.merges || []);
          if (cleanMerges.length) outTbl.merges = cleanMerges;
        }
        if (blk.text_align && ["left", "center", "right", "justify"].includes(blk.text_align) && blk.text_align !== "left") {
          outTbl.text_align = blk.text_align;
        }
        if (Array.isArray(blk.col_aligns) && blk.col_aligns.some((a) => ["left", "center", "right", "justify"].includes(a))) {
          outTbl.col_aligns = blk.col_aligns.slice(0, maxC).map((a) => (["left", "center", "right", "justify"].includes(a) ? a : ""));
        }
        if (blk.cell_aligns && typeof blk.cell_aligns === "object") {
          const cleanCa = {};
          Object.entries(blk.cell_aligns).forEach(([k, v]) => {
            if (["left", "center", "right", "justify"].includes(v)) cleanCa[k] = v;
          });
          if (Object.keys(cleanCa).length) outTbl.cell_aligns = cleanCa;
        }
        if (blk._origImages && blk._origImages.length) outTbl.images = [...blk._origImages];
        if (Number(blk.indent || 0) > 0) outTbl.indent = Math.min(3, Math.round(Number(blk.indent)));
        blocks.push(outTbl);
      } else {
        const txt = String(blk.text || "").trim();
        if (!txt) continue;
        const outBlk = {
          ...(blk._extra || {}),
          type: blk._origType || "text",
          text: txt,
          is_bold: Boolean(blk.is_bold),
        };
        const kind = blk.block_kind || "";
        if (kind && kind !== "paragraph") outBlk.block_kind = kind;
        if (Number(blk.indent || 0) > 0) outBlk.indent = Math.min(3, Math.round(Number(blk.indent)));
        const cleanSt = cleanStyleObj(blk.style);
        if (cleanSt) outBlk.style = cleanSt;
        blocks.push(outBlk);
      }
    }
    const points = blocks
      .filter((b) => !b.hidden_by_group && isTextBlock(b) && String(b.text || "").trim())
      .map((b) => String(b.text || "").trim());
    const outSec = {
      ...(sec._extra || {}),
      heading: String(sec.heading || "").trim() || "Đề mục mới",
      blocks,
      points,
    };
    const cleanSst = cleanSecStyleObj(sec.sec_style);
    if (cleanSst) outSec.sec_style = cleanSst;
    return outSec;
  });

  return {
    id: draftLesson.id,
    number: String(draftLesson.number || "").trim() || "Bài",
    title: String(draftLesson.title || "").trim() || "Bài học mới",
    sections,
    ...(draftLesson._extra || {}),
  };
}

function summarizeLockedBlock(raw) {
  if (!raw || typeof raw !== "object") return "Khối nội dung đặc biệt";
  if (raw.interactive) {
    const title = (raw.interactive.title || "").trim();
    const rowCnt = Array.isArray(raw.rows) ? raw.rows.length : 0;
    return `Bảng tương tác (${rowCnt} dòng${title ? ` · ${title}` : ""})`;
  }
  if (raw.exercise_group) {
    const cnt = (raw.exercise_group.items || []).length;
    return `Nhóm bài tập điền khuyết (${cnt} câu${raw.exercise_group.title ? ` · ${raw.exercise_group.title}` : ""})`;
  }
  if (raw.exercise) {
    const txt = String(raw.text || "");
    return `Câu hỏi bài tập vận dụng (${txt.slice(0, 80)}${txt.length > 80 ? "..." : ""})`;
  }
  return `Khối được bảo toàn (${raw.type || "khác"})`;
}

function parsePastedTableText(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (!lines.length) return null;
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
  if (parsed.length < 1 || maxCols < 1) return null;
  return parsed.slice(0, 30).map((r) => {
    const slice = r.slice(0, maxCols);
    while (slice.length < maxCols) slice.push("");
    return slice;
  });
}

function hasFormulaSyntax(str) {
  return /\\?(?:frac|sqrt)\s*\{|\\(?:times|div|pm|approx|le|ge|ne|cdot)|[\/^_×→↔≤≥≠±°μÅαβγΔ]|(H2O|CO2|PO4|NH3|NH4|C5H|C6H|F[1-4]|I[ABO]|X[ABDEHMRW])/i.test(str || "");
}

function fmtClockHHMM() {
  try {
    return new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function buildEditorBlockInlineCss(blk) {
  const st = blk.style || {};
  const parts = [];
  if (blk.is_bold) parts.push("font-weight:700");
  if (st.italic) parts.push("font-style:italic");
  const decs = [];
  if (st.underline) decs.push("underline");
  if (st.strike) decs.push("line-through");
  if (decs.length) parts.push(`text-decoration:${decs.join(" ")}`);
  if (st.font_size) parts.push(`font-size:${Number(st.font_size)}px`);
  if (st.font_family === "sans") parts.push("font-family:'Inter','Be Vietnam Pro',sans-serif");
  else if (st.font_family === "serif") parts.push("font-family:Georgia,'Times New Roman',serif");
  else if (st.font_family === "mono") parts.push("font-family:ui-monospace,Menlo,Consolas,monospace");
  if (st.color) parts.push(`color:${st.color}`);
  if (st.bg) parts.push(`background:${st.bg}`);
  if (st.align) parts.push(`text-align:${st.align}`);
  return parts.join(";");
}

function buildEditorSectionHeadingCss(sec) {
  const st = sec.sec_style || {};
  const parts = [];
  if (st.color) parts.push(`color:${st.color}`);
  if (st.bg) parts.push(`background:${st.bg}`);
  if (st.font_size) parts.push(`font-size:${Number(st.font_size)}px`);
  if (st.font_family === "sans") parts.push("font-family:'Inter','Be Vietnam Pro',sans-serif");
  else if (st.font_family === "serif") parts.push("font-family:Georgia,'Times New Roman',serif");
  else if (st.font_family === "mono") parts.push("font-family:ui-monospace,Menlo,Consolas,monospace");
  if (st.bold === false) parts.push("font-weight:500");
  else if (st.bold === true) parts.push("font-weight:800");
  if (st.align) parts.push(`text-align:${st.align}`);
  return parts.join(";");
}

const DEFAULT_KS_WRAPPER_HEADING = "Nội dung phiếu hệ thống kiến thức";

function convertKnowledgeUnitToLessonLike(unit, fallbackNumber = "") {
  const u = JSON.parse(JSON.stringify(unit || {}));
  const extra = {};
  Object.keys(u).forEach((k) => {
    if (!["lesson_id", "lesson_number", "lesson_title", "blocks", "sections"].includes(k)) {
      extra[k] = u[k];
    }
  });
  const sections =
    Array.isArray(u.sections) && u.sections.length
      ? u.sections
      : [
          {
            heading: DEFAULT_KS_WRAPPER_HEADING,
            blocks: Array.isArray(u.blocks) && u.blocks.length ? u.blocks : [{ type: "text", text: "", is_bold: false }],
          },
        ];
  return {
    id: u.lesson_id || `ks-${Date.now().toString(36).slice(-4)}`,
    number: String(u.lesson_number || fallbackNumber || "Phiếu"),
    title: String(u.lesson_title || ""),
    sections,
    ...extra,
  };
}

function serializeDraftToKnowledgeUnit(draftLesson) {
  const serialized = serializeDraftLesson(draftLesson);
  const secs = serialized.sections || [];
  const flatBlocks = secs.flatMap((s) => s.blocks || []);
  const keepSections =
    secs.length > 1 ||
    secs.some(
      (s) =>
        (s.sec_style && Object.keys(s.sec_style).length > 0) ||
        (String(s.heading || "").trim() && String(s.heading || "").trim() !== DEFAULT_KS_WRAPPER_HEADING)
    );
  const extra = {};
  Object.keys(serialized).forEach((k) => {
    if (!["id", "number", "title", "sections"].includes(k)) {
      extra[k] = serialized[k];
    }
  });
  const outUnit = {
    ...extra,
    lesson_id: serialized.id,
    lesson_number: serialized.number,
    lesson_title: serialized.title,
    blocks: flatBlocks,
  };
  if (keepSections) {
    outUnit.sections = secs;
  }
  return outUnit;
}

export function mountInlineTheoryEditor(
  container,
  {
    topic,
    mode = "theory", // "theory" | "knowledge"
    lessonId = "",
    isNewLesson = false,
    unitIdx = 0,
    isNewUnit = false,
    embedMode = false,
    initialSectionIdx = null,
    onSaved = () => {},
    onAutoSaved = null,
    onCancel = () => {},
    showToast = () => {},
    onDirtyChange = () => {},
  }
) {
  if (!container || !topic) return;

  const isKnowledgeMode = mode === "knowledge";
  let currentTopic = JSON.parse(JSON.stringify(topic));
  const lessons = Array.isArray(currentTopic.lessons) ? currentTopic.lessons : [];
  currentTopic.knowledge_system = currentTopic.knowledge_system || { units: [] };
  const ksUnits = Array.isArray(currentTopic.knowledge_system.units) ? currentTopic.knowledge_system.units : [];

  let lessonIdx = -1;
  let activeUnitIdx = -1;
  let creatingNew = isKnowledgeMode ? Boolean(isNewUnit) : Boolean(isNewLesson);
  let origLesson = null;

  if (isKnowledgeMode) {
    activeUnitIdx = creatingNew ? -1 : Math.min(Math.max(0, Number(unitIdx || 0)), Math.max(0, ksUnits.length - 1));
    if (!creatingNew && !ksUnits[activeUnitIdx]) creatingNew = true;
    origLesson = creatingNew
      ? convertKnowledgeUnitToLessonLike(
          {
            lesson_id: `${currentTopic.id}-ks-${ksUnits.length + 1}-${Date.now().toString(36).slice(-3)}`,
            lesson_number: `Phiếu ${ksUnits.length + 1}`,
            lesson_title: "",
            blocks: [{ type: "text", text: "", is_bold: false }],
          },
          `Phiếu ${ksUnits.length + 1}`
        )
      : convertKnowledgeUnitToLessonLike(ksUnits[activeUnitIdx], `Phiếu ${activeUnitIdx + 1}`);
  } else {
    lessonIdx = creatingNew ? -1 : lessons.findIndex((l) => l.id === lessonId);
    if (!creatingNew && lessonIdx < 0 && lessons.length) lessonIdx = 0;
    origLesson =
      creatingNew || !lessons[lessonIdx]
        ? {
            id: `${currentTopic.id}-bai-${lessons.length + 1}-${Date.now().toString(36).slice(-3)}`,
            number: `Bài ${lessons.length + 1}`,
            title: "",
            sections: [
              {
                heading: "Yêu cầu cần đạt",
                blocks: [{ type: "paragraph", text: "", is_bold: false }],
              },
              {
                heading: "1. Nội dung trọng tâm",
                blocks: [{ type: "text", text: "", is_bold: false }],
              },
            ],
          }
        : lessons[lessonIdx];
  }

  let draft = cloneLessonToDraft(origLesson);
  let dirty = false;
  let saving = false;
  let saveState = "idle"; // 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
  let lastSavedTimeStr = "";
  let lastSaveError = "";
  let autoSaveEnabled = !creatingNew;
  let autoSaveTimer = null;

  let previewMode = false;
  let showGenoTool = false;
  let genoTab = "fraction";
  let uploadingBlockUid = "";
  let uploadProgressText = "";

  // Đối tượng đang được chọn để thanh định dạng (Word Ribbon) tác động trực tiếp
  // { type: 'section', secUid } | { type: 'block', secUid, blkUid }
  let activeSectionUid =
    initialSectionIdx !== null && draft.sections[initialSectionIdx]
      ? draft.sections[initialSectionIdx]._uid
      : draft.sections[0]?._uid || "";
  let selectedTarget = activeSectionUid ? { type: "section", secUid: activeSectionUid } : null;
  let lastFocusedEl = null;

  // Popover đang mở: null | { kind: 'color_text' | 'color_bg' | 'add_menu', secUid?: string, afterBlkUid?: string }
  let openPopover = null;
  let savedColors = loadSavedColors();

  // Sao chép định dạng (Format Painter)
  let copiedFormat = null; // null | { targetType: 'block'|'section', payload: object }

  // Lịch sử Undo / Redo (tối đa 50 bước)
  const MAX_HISTORY = 50;
  let undoStack = [];
  let redoStack = [];
  let typingHistoryTimer = null;
  let pendingBeforeTypingSnap = null;

  // Trạng thái thao tác bảng (gộp/tách ô) & kéo thả (Drag & Drop)
  const tblSelections = {};
  const tblPickMode = {};
  const tblPickAnchor = {};
  let dragSelState = null;
  let dndPayload = null; // { kind: 'block'|'section', secUid, blkUid? }

  const abortCtrl = new AbortController();
  const { signal } = abortCtrl;

  const snapshotDraft = () => JSON.stringify(draft);

  const pushHistorySnapshot = (snapStr = null) => {
    const snap = snapStr || snapshotDraft();
    if (undoStack.length && undoStack[undoStack.length - 1] === snap) return;
    undoStack.push(snap);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
    updateHistoryButtonsDom();
  };

  const captureBeforeDiscreteAction = () => {
    if (pendingBeforeTypingSnap) {
      pushHistorySnapshot(pendingBeforeTypingSnap);
      pendingBeforeTypingSnap = null;
      if (typingHistoryTimer) {
        clearTimeout(typingHistoryTimer);
        typingHistoryTimer = null;
      }
    }
    pushHistorySnapshot();
  };

  const captureTypingChange = () => {
    if (!pendingBeforeTypingSnap) {
      pendingBeforeTypingSnap = snapshotDraft();
    }
    if (typingHistoryTimer) clearTimeout(typingHistoryTimer);
    typingHistoryTimer = setTimeout(() => {
      if (pendingBeforeTypingSnap) {
        pushHistorySnapshot(pendingBeforeTypingSnap);
        pendingBeforeTypingSnap = null;
      }
    }, 900);
  };

  const performUndo = () => {
    if (pendingBeforeTypingSnap) {
      pushHistorySnapshot(pendingBeforeTypingSnap);
      pendingBeforeTypingSnap = null;
    }
    if (!undoStack.length) return;
    const prev = undoStack.pop();
    redoStack.push(snapshotDraft());
    draft = JSON.parse(prev);
    markDirty(true, true);
    renderAll();
    showToast("↩ Đã hoàn tác thao tác gần nhất.", "info");
  };

  const performRedo = () => {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push(snapshotDraft());
    draft = JSON.parse(next);
    markDirty(true, true);
    renderAll();
    showToast("↪ Đã làm lại thao tác.", "info");
  };

  const updateHistoryButtonsDom = () => {
    const uBtn = container.querySelector("#te-btn-undo");
    const rBtn = container.querySelector("#te-btn-redo");
    if (uBtn) uBtn.disabled = undoStack.length === 0 && !pendingBeforeTypingSnap;
    if (rBtn) rBtn.disabled = redoStack.length === 0;
  };

  const updateSaveStatusDom = () => {
    const el = container.querySelector("#te-save-status-badge");
    if (!el) return;
    if (saveState === "saving") {
      el.className = "te-save-badge is-saving";
      el.innerHTML = `<span class="te-save-dot"></span>Đang lưu...`;
    } else if (saveState === "saved") {
      el.className = "te-save-badge is-saved";
      el.innerHTML = `<span class="te-save-dot"></span>Đã lưu${lastSavedTimeStr ? ` lúc ${lastSavedTimeStr}` : ""}`;
    } else if (saveState === "error") {
      el.className = "te-save-badge is-error";
      el.innerHTML = `<span class="te-save-dot"></span>Lỗi lưu · <button type="button" class="te-retry-link" id="te-retry-save-btn">Thử lại</button>`;
      el.querySelector("#te-retry-save-btn")?.addEventListener("click", () => performSave(false));
    } else if (dirty) {
      el.className = "te-save-badge is-dirty";
      el.innerHTML = `<span class="te-save-dot"></span>Chưa lưu${autoSaveEnabled ? " (tự lưu sau giây lát)" : ""}`;
    } else {
      el.className = "te-save-badge is-idle";
      el.innerHTML = `<span class="te-save-dot"></span>Sẵn sàng`;
    }
  };

  const scheduleAutoSave = () => {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    if (!autoSaveEnabled || saving) return;
    if (!String(draft.number || "").trim() || !String(draft.title || "").trim()) return;
    autoSaveTimer = setTimeout(() => {
      if (dirty && !saving && container.isConnected) {
        performSave(true);
      }
    }, 2400);
  };

  const markDirty = (val = true, triggerAuto = true) => {
    dirty = Boolean(val);
    onDirtyChange(dirty);
    if (dirty) {
      saveState = "dirty";
      if (triggerAuto) scheduleAutoSave();
    } else if (saveState === "dirty") {
      saveState = "idle";
    }
    updateSaveStatusDom();
    updateHistoryButtonsDom();
  };

  const findSectionByUid = (secUid) => draft.sections.find((s) => s._uid === secUid) || null;

  const findSectionAndBlock = (blkUid) => {
    for (const sec of draft.sections) {
      const bi = sec.blocks.findIndex((b) => b._uid === blkUid);
      if (bi >= 0) return { sec, blk: sec.blocks[bi], bi };
    }
    return { sec: null, blk: null, bi: -1 };
  };

  const getSelectedObjects = () => {
    if (selectedTarget?.type === "block" && selectedTarget.blkUid) {
      const found = findSectionAndBlock(selectedTarget.blkUid);
      if (found.blk && !found.blk._locked) return { kind: "block", sec: found.sec, blk: found.blk, bi: found.bi };
    }
    const secUid = selectedTarget?.secUid || activeSectionUid || draft.sections[0]?._uid;
    const sec = findSectionByUid(secUid) || draft.sections[0] || null;
    if (sec) return { kind: "section", sec, blk: null, bi: -1 };
    return { kind: "none", sec: null, blk: null, bi: -1 };
  };

  const getNormalizedRect = (blkUid, rows) => {
    const raw = tblSelections[blkUid];
    if (!raw || !rows.length) return null;
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const r1 = Math.max(0, Math.min(rows.length - 1, Math.min(raw.r1, raw.r2)));
    const r2 = Math.max(0, Math.min(rows.length - 1, Math.max(raw.r1, raw.r2)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.min(raw.c1, raw.c2)));
    const c2 = Math.max(0, Math.min(cols - 1, Math.max(raw.c1, raw.c2)));
    return { r1, c1, r2, c2, cellCount: (r2 - r1 + 1) * (c2 - c1 + 1) };
  };

  const sanitizeMergesAfterResize = (blk) => {
    const rows = blk.rows || [];
    const { cleanMerges } = buildTableMergeLookup(rows, blk.merges || []);
    blk.merges = cleanMerges;
    delete tblSelections[blk._uid];
    delete tblPickMode[blk._uid];
    delete tblPickAnchor[blk._uid];
  };

  const resolveActiveTargetField = () => {
    if (lastFocusedEl && container.contains(lastFocusedEl)) return lastFocusedEl;
    if (selectedTarget?.type === "block" && selectedTarget.blkUid) {
      const byBlk = container.querySelector(
        `[data-te-ptext="${selectedTarget.blkUid}"], [data-te-img-caption="${selectedTarget.blkUid}"], [data-te-blk="${selectedTarget.blkUid}"] textarea, [data-te-blk="${selectedTarget.blkUid}"] input[type="text"]`
      );
      if (byBlk) return byBlk;
    }
    if (selectedTarget?.type === "section" && selectedTarget.secUid) {
      const bySec = container.querySelector(`[data-te-sec-heading="${selectedTarget.secUid}"]`);
      if (bySec) return bySec;
    }
    return container.querySelector(".te-sections-list textarea, .te-sections-list input[type='text']");
  };

  const syncGenoBtnState = () => {
    const btn = container.querySelector("#te-toggle-geno-btn");
    if (btn) btn.classList.toggle("is-on", showGenoTool && isFloatingBioMathOpen());
  };

  const openBioMathNear = (anchorEl = null) => {
    if (previewMode) return;
    showGenoTool = true;
    const targetEl = anchorEl || resolveActiveTargetField();
    openFloatingBioMathPalette({
      anchorEl: targetEl || container.querySelector("#te-toggle-geno-btn"),
      getTargetField: () => resolveActiveTargetField(),
      initialTab: genoTab,
      title: "🧬 Kiểu gene, Phân số & Ký tự Sinh học 12",
      onTabChange: (t) => {
        genoTab = t;
      },
      onClose: () => {
        showGenoTool = false;
        syncGenoBtnState();
      },
      showToast,
    });
    syncGenoBtnState();
  };

  const autoSizeTextarea = (ta) => {
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(38, ta.scrollHeight)}px`;
  };

  const focusFieldBySelector = (selector) => {
    requestAnimationFrame(() => {
      const el = container.querySelector(selector);
      if (el) {
        el.focus();
        lastFocusedEl = el;
        try {
          const len = el.value?.length || 0;
          el.setSelectionRange(len, len);
        } catch {}
      }
    });
  };

  // Áp dụng định dạng từ Thanh công cụ 4 nhóm lên Khối hoặc Đề mục đang chọn
  const applyRibbonMutation = (mutatorFn) => {
    const sel = getSelectedObjects();
    if (sel.kind === "none") {
      showToast("Hãy chọn một đề mục hoặc khối nội dung để định dạng.", "info");
      return;
    }
    captureBeforeDiscreteAction();
    mutatorFn(sel);
    markDirty(true);
    renderAll();
  };

  const applyFormatPainterToTarget = (targetObj) => {
    if (!copiedFormat || !targetObj) return false;
    captureBeforeDiscreteAction();
    if (targetObj.kind === "block" && targetObj.blk && targetObj.blk.type === "paragraph") {
      const p = copiedFormat.payload;
      targetObj.blk.is_bold = Boolean(p.is_bold);
      targetObj.blk.style = { ...(p.style || {}) };
      if (p.indent !== undefined) targetObj.blk.indent = p.indent;
      if (p.block_kind) targetObj.blk.block_kind = p.block_kind;
    } else if (targetObj.kind === "section" && targetObj.sec) {
      const p = copiedFormat.payload;
      const st = p.sec_style ? { ...p.sec_style } : {};
      if (!p.sec_style && p.style) {
        if (p.style.color) st.color = p.style.color;
        if (p.style.bg) st.bg = p.style.bg;
        if (p.style.font_size) st.font_size = p.style.font_size;
        if (p.style.font_family) st.font_family = p.style.font_family;
        if (p.style.align) st.align = p.style.align;
      }
      targetObj.sec.sec_style = { ...(targetObj.sec.sec_style || {}), ...st };
    }
    copiedFormat = null;
    markDirty(true);
    renderAll();
    showToast("🖌 Đã sao chép định dạng thành công!", "success");
    return true;
  };

  // Tạo khối / đề mục mới từ menu "+ Thêm nội dung"
  const createFromAddMenu = (act, secUid, afterBlkUid = "") => {
    captureBeforeDiscreteAction();
    openPopover = null;
    const secIdx = draft.sections.findIndex((s) => s._uid === secUid);
    const sec = secIdx >= 0 ? draft.sections[secIdx] : draft.sections[draft.sections.length - 1];

    if (act === "major_sec" || act === "sub_sec") {
      const isMajor = act === "major_sec";
      const nextNum = draft.sections.length + 1;
      const newSec = {
        _uid: nextUid("sec"),
        _extra: {},
        _collapsed: false,
        heading: isMajor ? `CHƯƠNG ${nextNum}. ĐỀ MỤC LỚN MỚI` : `${nextNum}. Đề mục mới`,
        sec_style: isMajor
          ? { level: "major", color: "#0B252B", bg: "#E6F7F4", border: "left", bold: true, font_size: 20, space_before: 16, space_after: 12 }
          : { level: "h2", color: "#0F5C55", border: "left", bold: true },
        blocks: [
          {
            _uid: nextUid("p"),
            _locked: false,
            _collapsed: false,
            _origType: "text",
            _extra: {},
            type: "paragraph",
            block_kind: "paragraph",
            indent: 0,
            text: "",
            is_bold: false,
            style: {},
          },
        ],
        _tblCreatorOpen: false,
        _tblRows: 3,
        _tblCols: 3,
        _tblPasteOpen: false,
      };
      const insertAt = secIdx >= 0 ? secIdx + 1 : draft.sections.length;
      draft.sections.splice(insertAt, 0, newSec);
      activeSectionUid = newSec._uid;
      selectedTarget = { type: "section", secUid: newSec._uid };
      markDirty(true);
      renderAll();
      focusFieldBySelector(`[data-te-sec-heading="${newSec._uid}"]`);
      return;
    }

    if (!sec) return;
    sec._collapsed = false;
    activeSectionUid = sec._uid;

    if (act === "table") {
      sec._tblCreatorOpen = true;
      renderAll();
      return;
    }

    let newBlk = null;
    if (act === "image") {
      newBlk = {
        _uid: nextUid("img"),
        _locked: false,
        _collapsed: false,
        type: "image",
        indent: 0,
        src: "",
        caption: "",
        width: 520,
        align: "center",
        _urlOpen: true,
      };
    } else {
      const baseStyle = {};
      let indent = 0;
      let isBold = false;
      let initText = "";
      if (act === "h3") {
        indent = 1;
        isBold = true;
        baseStyle.color = "#0F766E";
      } else if (act === "bullet") {
        initText = "- ";
      } else if (act === "note") {
        baseStyle.note_tone = "teal";
      } else if (act === "highlight") {
        baseStyle.note_tone = "amber";
        isBold = true;
      }
      newBlk = {
        _uid: nextUid("p"),
        _locked: false,
        _collapsed: false,
        _origType: "text",
        _extra: {},
        type: "paragraph",
        block_kind: act,
        indent,
        text: initText,
        is_bold: isBold,
        style: baseStyle,
      };
    }

    const afterIdx = afterBlkUid ? sec.blocks.findIndex((b) => b._uid === afterBlkUid) : -1;
    if (afterIdx >= 0) sec.blocks.splice(afterIdx + 1, 0, newBlk);
    else sec.blocks.push(newBlk);

    selectedTarget = { type: "block", secUid: sec._uid, blkUid: newBlk._uid };
    markDirty(true);
    renderAll();
    if (newBlk.type === "paragraph") {
      focusFieldBySelector(`[data-te-ptext="${newBlk._uid}"]`);
      if (act === "formula") {
        requestAnimationFrame(() => {
          const el = container.querySelector(`[data-te-ptext="${newBlk._uid}"]`);
          openBioMathNear(el);
        });
      }
    }
  };

  // Upload ảnh
  const uploadAndAttachImage = async (file, targetBlkUid = "") => {
    if (!file) return;
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "") && !(file.type || "").startsWith("image/")) {
      showToast("Vui lòng chọn tệp hình ảnh (.png, .jpg, .webp, .gif).", "error");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      showToast("Ảnh minh họa tối đa 10 MB.", "error");
      return;
    }

    captureBeforeDiscreteAction();
    let tgt = targetBlkUid ? findSectionAndBlock(targetBlkUid).blk : null;
    if (!tgt || tgt.type !== "image") {
      const sec = findSectionByUid(activeSectionUid) || draft.sections[0];
      if (!sec) return;
      sec._collapsed = false;
      tgt = {
        _uid: nextUid("img"),
        _locked: false,
        _collapsed: false,
        type: "image",
        indent: 0,
        src: "",
        caption: "",
        width: 520,
        align: "center",
        _urlOpen: false,
      };
      sec.blocks.push(tgt);
      selectedTarget = { type: "block", secUid: sec._uid, blkUid: tgt._uid };
    }

    uploadingBlockUid = tgt._uid;
    uploadProgressText = "Đang tải ảnh lên...";
    renderAll();

    try {
      const res = await api.uploadReviewQuestionImage(currentTopic.id, file, (p) => {
        if (p?.phase === "uploading") {
          uploadProgressText = `Đang tải ảnh (${p.percent}%)...`;
          const stEl = container.querySelector("#te-upload-status");
          if (stEl) stEl.textContent = uploadProgressText;
        }
      });
      if (!res?.image_url) throw new Error("Máy chủ không trả về đường dẫn ảnh.");
      tgt.src = res.image_url;
      if (!tgt.width) tgt.width = 520;
      if (!tgt.align) tgt.align = "center";
      tgt._urlOpen = false;
      markDirty(true);
      showToast("Đã tải hình ảnh lên thành công!", "success");
    } catch (err) {
      if (!tgt.src) {
        const found = findSectionAndBlock(tgt._uid);
        if (found.sec && found.bi >= 0) found.sec.blocks.splice(found.bi, 1);
      }
      showToast(err.message || "Không thể tải hình ảnh.", "error");
    } finally {
      uploadingBlockUid = "";
      uploadProgressText = "";
      renderAll();
    }
  };

  // Lưu thủ công hoặc Auto-Save
  const performSave = async (isAuto = false) => {
    if (saving) return;
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (!String(draft.number || "").trim() || !String(draft.title || "").trim()) {
      if (!isAuto) showToast("Vui lòng nhập đầy đủ Số hiệu bài và Tên bài học.", "error");
      return;
    }
    saving = true;
    saveState = "saving";
    updateSaveStatusDom();
    if (!isAuto) {
      const saveBtns = container.querySelectorAll("[data-te-save]");
      saveBtns.forEach((b) => {
        b.disabled = true;
        b.textContent = "Đang lưu...";
      });
    }

    try {
      const updatedTopic = JSON.parse(JSON.stringify(currentTopic));
      let savedTargetId = draft.id;

      if (isKnowledgeMode) {
        updatedTopic.knowledge_system = updatedTopic.knowledge_system || {};
        updatedTopic.knowledge_system.units = Array.isArray(updatedTopic.knowledge_system.units)
          ? updatedTopic.knowledge_system.units
          : [];
        const serializedUnit = serializeDraftToKnowledgeUnit(draft);
        savedTargetId = serializedUnit.lesson_id;
        if (activeUnitIdx >= 0 && activeUnitIdx < updatedTopic.knowledge_system.units.length) {
          updatedTopic.knowledge_system.units[activeUnitIdx] = serializedUnit;
        } else {
          updatedTopic.knowledge_system.units.push(serializedUnit);
          activeUnitIdx = updatedTopic.knowledge_system.units.length - 1;
          creatingNew = false;
        }
      } else {
        updatedTopic.lessons = Array.isArray(updatedTopic.lessons) ? updatedTopic.lessons : [];
        const serializedLesson = serializeDraftLesson(draft);
        savedTargetId = serializedLesson.id;
        if (lessonIdx >= 0 && lessonIdx < updatedTopic.lessons.length) {
          updatedTopic.lessons[lessonIdx] = serializedLesson;
        } else {
          updatedTopic.lessons.push(serializedLesson);
          lessonIdx = updatedTopic.lessons.length - 1;
          creatingNew = false;
        }
      }

      const res = await api.updateTopic(currentTopic.id, updatedTopic);
      const savedTopic = res?.topic || updatedTopic;
      currentTopic = JSON.parse(JSON.stringify(savedTopic));
      clientCache.setTopic(currentTopic.id, savedTopic);
      clientCache.invalidateTeacherData();

      dirty = false;
      onDirtyChange(false);
      saveState = "saved";
      lastSavedTimeStr = fmtClockHHMM();
      lastSaveError = "";
      saving = false;
      updateSaveStatusDom();

      if (isAuto) {
        onAutoSaved?.(savedTopic, res?.updated_at, isKnowledgeMode ? activeUnitIdx : savedTargetId);
      } else {
        showToast(
          isKnowledgeMode ? "Đã lưu nội dung Hệ thống kiến thức thành công!" : "Đã lưu nội dung Lý thuyết thành công!",
          "success"
        );
        onSaved(savedTopic, res?.updated_at, isKnowledgeMode ? activeUnitIdx : savedTargetId);
      }
    } catch (err) {
      saving = false;
      saveState = "error";
      lastSaveError = err?.message || "Lỗi kết nối máy chủ";
      updateSaveStatusDom();
      const saveBtns = container.querySelectorAll("[data-te-save]");
      saveBtns.forEach((b) => {
        b.disabled = false;
        b.textContent = "💾 Lưu thay đổi";
      });
      if (!isAuto) showToast(err.message || "Không thể lưu thay đổi lý thuyết.", "error");
    }
  };

  const handleCancel = () => {
    if (saving) return;
    if (dirty && !window.confirm("Bạn có thay đổi chưa lưu. Bạn chắc chắn muốn đóng trình soạn thảo?")) {
      return;
    }
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    closeFloatingBioMathPalette(true);
    markDirty(false, false);
    onCancel();
  };

  // ================== RENDER RIBBON ĐỊNH DẠNG 4 NHÓM (WORD + NOTION) ==================
  const renderColorPopoverHtml = (mode) => {
    const isBg = mode === "color_bg";
    const sel = getSelectedObjects();
    const curVal =
      sel.kind === "block"
        ? (isBg ? sel.blk?.style?.bg : sel.blk?.style?.color) || (isBg ? "#F0FDFA" : "#0B252B")
        : sel.kind === "section"
        ? (isBg ? sel.sec?.sec_style?.bg : sel.sec?.sec_style?.color) || (isBg ? "#E6F7F4" : "#0F5C55")
        : "#0F766E";
    const quickPalette = isBg ? QUICK_BG_COLORS : QUICK_TEXT_COLORS;

    return `
      <div class="te-popover te-color-popover" id="te-active-popover">
        <div class="te-pop-head">
          <strong>${isBg ? "🎨 Màu nền (Tô sáng)" : "🎨 Màu chữ"} · ${sel.kind === "section" ? "Đề mục đang chọn" : "Đoạn đang chọn"}</strong>
          <button type="button" class="te-pop-close" data-te-close-pop="1">✕</button>
        </div>

        <div class="te-pop-sec">
          <div class="te-pop-lbl">Chọn nhanh</div>
          <div class="te-swatch-grid">
            ${quickPalette
              .map(
                (hex) => `
                <button type="button" class="te-swatch ${curVal.toLowerCase() === hex.toLowerCase() ? "is-cur" : ""}" style="background:${hex};" data-te-pick-color="${hex}" data-te-color-mode="${mode}" title="${hex}"></button>
              `
              )
              .join("")}
          </div>
        </div>

        <div class="te-pop-sec">
          <div class="te-pop-lbl">Bảng màu gợi ý cho tài liệu giáo dục (chữ + nền hài hoà)</div>
          <div class="te-theme-grid">
            ${EDU_COLOR_THEMES.map(
              (th, idx) => `
                <button type="button" class="te-theme-chip" data-te-pick-theme="${idx}" style="color:${th.color};background:${th.bg};border-color:${th.color}33;">
                  <span>Aa</span> ${escapeHtml(th.name)}
                </button>
              `
            ).join("")}
          </div>
        </div>

        <div class="te-pop-sec">
          <div class="te-pop-lbl">Tự chọn màu (Color Picker) &amp; Lưu màu thường dùng</div>
          <div class="te-custom-color-row">
            <input type="color" id="te-custom-color-input" value="${escapeHtml(curVal)}" />
            <code id="te-custom-color-hex">${escapeHtml(curVal.toUpperCase())}</code>
            <button type="button" class="btn btn-sm btn-primary" data-te-apply-custom-color="${mode}">Áp dụng</button>
            <button type="button" class="btn btn-sm btn-secondary" id="te-btn-save-custom-color" title="Lưu vào danh sách màu thường dùng">+ Lưu màu</button>
          </div>
        </div>

        ${savedColors.length
          ? `
            <div class="te-pop-sec">
              <div class="te-pop-lbl">Màu thường dùng đã lưu</div>
              <div class="te-saved-colors-row">
                ${savedColors
                  .map(
                    (hex) => `
                    <span class="te-saved-swatch-wrap">
                      <button type="button" class="te-swatch" style="background:${hex};" data-te-pick-color="${hex}" data-te-color-mode="${mode}" title="Dùng màu ${hex}"></button>
                      <button type="button" class="te-swatch-del" data-te-del-saved-color="${hex}" title="Bỏ lưu">×</button>
                    </span>
                  `
                  )
                  .join("")}
              </div>
            </div>
          `
          : ""
        }

        <div class="te-pop-foot">
          <button type="button" class="btn btn-sm btn-ghost" data-te-clear-color="${mode}">↺ Đặt lại màu mặc định</button>
        </div>
      </div>
    `;
  };

  const renderFormatRibbonHtml = () => {
    if (previewMode) return "";
    const sel = getSelectedObjects();
    const isSec = sel.kind === "section";
    const isTxtBlk = sel.kind === "block" && sel.blk?.type === "paragraph";
    const blk = isTxtBlk ? sel.blk : null;
    const sec = sel.sec;

    const curKind = isTxtBlk ? inferBlockKind(blk) : isSec ? (sec.sec_style?.level || "h2") : "paragraph";
    const curBold = isTxtBlk ? Boolean(blk.is_bold) : isSec ? sec.sec_style?.bold !== false : false;
    const curItalic = isTxtBlk ? Boolean(blk.style?.italic) : false;
    const curUnderline = isTxtBlk ? Boolean(blk.style?.underline) : false;
    const curStrike = isTxtBlk ? Boolean(blk.style?.strike) : false;
    const curSize = isTxtBlk ? blk.style?.font_size || "" : isSec ? sec.sec_style?.font_size || "" : "";
    const curFont = isTxtBlk ? blk.style?.font_family || "" : isSec ? sec.sec_style?.font_family || "" : "";
    const curAlign = isTxtBlk ? blk.style?.align || "left" : isSec ? sec.sec_style?.align || "left" : "left";
    const curColor = isTxtBlk ? blk.style?.color || "#0B252B" : isSec ? sec.sec_style?.color || "#0F5C55" : "#0B252B";
    const curBg = isTxtBlk ? blk.style?.bg || "#F0FDFA" : isSec ? sec.sec_style?.bg || "#E6F7F4" : "#F0FDFA";
    const curIndent = isTxtBlk || (sel.kind === "block" && sel.blk) ? Number(sel.blk.indent || 0) : 0;

    const targetBadge = isSec
      ? `📌 Đang chọn: Đề mục "${String(sec.heading || "").slice(0, 26)}${String(sec.heading || "").length > 26 ? "…" : ""}"`
      : isTxtBlk
      ? `¶ Đang chọn: ${BLOCK_KIND_OPTIONS.find((x) => x.val === curKind)?.short || "Đoạn văn"}${curIndent ? ` · Cấp con ${curIndent}` : ""}`
      : sel.kind === "block"
      ? `🧩 Đang chọn: ${sel.blk.type === "image" ? "Hình ảnh" : "Bảng dữ liệu"}`
      : "Chọn 1 đề mục hoặc đoạn văn để định dạng";

    return `
      <div class="te-ribbon-sticky" id="te-format-ribbon">
        <div class="te-ribbon-main">
          <!-- NHÓM 1: CẤU TRÚC NỘI DUNG -->
          <div class="te-rib-group" title="Nhóm 1 · Cấu trúc nội dung">
            <span class="te-rib-grp-lbl">Cấu trúc</span>
            ${isSec
              ? `
                <select class="te-rib-select" id="te-rib-sec-level" title="Cấp độ đề mục">
                  <option value="major" ${curKind === "major" ? "selected" : ""}>Cấp 1 · Đề mục lớn</option>
                  <option value="h1" ${curKind === "h1" ? "selected" : ""}>Cấp 2 · Heading 1</option>
                  <option value="h2" ${curKind === "h2" ? "selected" : ""}>Cấp 2 · Heading 2</option>
                  <option value="h3" ${curKind === "h3" ? "selected" : ""}>Cấp 2 · Heading 3</option>
                </select>
                <button type="button" class="te-rib-btn ${sec.sec_style?.auto_number ? "is-on" : ""}" id="te-rib-sec-autonum" title="Bật/tắt tự động đánh số đề mục">1.2.</button>
              `
              : `
                <select class="te-rib-select" id="te-rib-blk-kind" ${isTxtBlk ? "" : "disabled"} title="Loại khối nội dung">
                  ${BLOCK_KIND_OPTIONS.map((o) => `<option value="${o.val}" ${curKind === o.val ? "selected" : ""}>${o.label}</option>`).join("")}
                </select>
                <button type="button" class="te-rib-btn" id="te-rib-outdent" ${sel.kind === "block" && curIndent > 0 ? "" : "disabled"} title="Lùi lề ra (Shift+Tab)">⇤</button>
                <button type="button" class="te-rib-btn" id="te-rib-indent" ${sel.kind === "block" && curIndent < 3 ? "" : "disabled"} title="Thụt lề thành nội dung con (Tab)">⇥</button>
              `
            }
          </div>

          <span class="te-rib-sep" aria-hidden="true"></span>

          <!-- NHÓM 2: ĐỊNH DẠNG CHỮ -->
          <div class="te-rib-group" title="Nhóm 2 · Định dạng chữ">
            <span class="te-rib-grp-lbl">Chữ</span>
            <select class="te-rib-select te-rib-font" id="te-rib-font-family" ${isSec || isTxtBlk ? "" : "disabled"} title="Kiểu chữ">
              ${FONT_FAMILY_OPTIONS.map((f) => `<option value="${f.val}" ${curFont === f.val ? "selected" : ""}>${f.label}</option>`).join("")}
            </select>
            <select class="te-rib-select te-rib-size" id="te-rib-font-size" ${isSec || isTxtBlk ? "" : "disabled"} title="Kích thước chữ">
              <option value="" ${!curSize ? "selected" : ""}>Cỡ mặc định</option>
              ${FONT_SIZE_OPTIONS.map((sz) => `<option value="${sz}" ${Number(curSize) === sz ? "selected" : ""}>${sz} px</option>`).join("")}
            </select>
            <button type="button" class="te-rib-btn ${curBold ? "is-on" : ""}" id="te-rib-bold" ${isSec || isTxtBlk ? "" : "disabled"} title="In đậm (Ctrl/Cmd + B)"><strong>B</strong></button>
            <button type="button" class="te-rib-btn ${curItalic ? "is-on" : ""}" id="te-rib-italic" ${isTxtBlk ? "" : "disabled"} title="In nghiêng (Ctrl/Cmd + I)"><em>I</em></button>
            <button type="button" class="te-rib-btn ${curUnderline ? "is-on" : ""}" id="te-rib-underline" ${isTxtBlk ? "" : "disabled"} title="Gạch chân (Ctrl/Cmd + U)"><u>U</u></button>
            <button type="button" class="te-rib-btn ${curStrike ? "is-on" : ""}" id="te-rib-strike" ${isTxtBlk ? "" : "disabled"} title="Gạch ngang"><s>S</s></button>
          </div>

          <span class="te-rib-sep" aria-hidden="true"></span>

          <!-- NHÓM 3: CĂN CHỈNH 4 CHẾ ĐỘ -->
          <div class="te-rib-group" title="Nhóm 3 · Căn chỉnh đoạn/đề mục đang chọn">
            <span class="te-rib-grp-lbl">Căn lề</span>
            <button type="button" class="te-rib-btn ${curAlign === "left" ? "is-on" : ""}" data-te-align="left" ${isSec || isTxtBlk ? "" : "disabled"} title="Căn trái">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.8" rx="0.7"/><rect x="1" y="6" width="9" height="1.8" rx="0.7"/><rect x="1" y="10" width="13" height="1.8" rx="0.7"/><rect x="1" y="14" width="8" height="1.8" rx="0.7"/></svg>
            </button>
            <button type="button" class="te-rib-btn ${curAlign === "center" ? "is-on" : ""}" data-te-align="center" ${isSec || isTxtBlk ? "" : "disabled"} title="Căn giữa">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.8" rx="0.7"/><rect x="3.5" y="6" width="9" height="1.8" rx="0.7"/><rect x="1.5" y="10" width="13" height="1.8" rx="0.7"/><rect x="4" y="14" width="8" height="1.8" rx="0.7"/></svg>
            </button>
            <button type="button" class="te-rib-btn ${curAlign === "right" ? "is-on" : ""}" data-te-align="right" ${isSec || isTxtBlk ? "" : "disabled"} title="Căn phải">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.8" rx="0.7"/><rect x="6" y="6" width="9" height="1.8" rx="0.7"/><rect x="2" y="10" width="13" height="1.8" rx="0.7"/><rect x="7" y="14" width="8" height="1.8" rx="0.7"/></svg>
            </button>
            <button type="button" class="te-rib-btn ${curAlign === "justify" ? "is-on" : ""}" data-te-align="justify" ${isSec || isTxtBlk ? "" : "disabled"} title="Căn đều hai bên (Justify)">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.8" rx="0.7"/><rect x="1" y="6" width="14" height="1.8" rx="0.7"/><rect x="1" y="10" width="14" height="1.8" rx="0.7"/><rect x="1" y="14" width="14" height="1.8" rx="0.7"/></svg>
            </button>
          </div>

          <span class="te-rib-sep" aria-hidden="true"></span>

          <!-- NHÓM 4: MÀU SẮC, SAO CHÉP ĐỊNH DẠNG & CÔNG CỤ SINH HỌC -->
          <div class="te-rib-group" title="Nhóm 4 · Màu sắc & Giao diện">
            <span class="te-rib-grp-lbl">Màu &amp; Công cụ</span>
            <div class="te-pop-anchor">
              <button type="button" class="te-rib-btn te-rib-color-btn ${openPopover?.kind === "color_text" ? "is-on" : ""}" data-te-open-color="color_text" ${isSec || isTxtBlk ? "" : "disabled"} title="Đổi màu chữ">
                <span style="font-weight:800;">A</span>
                <span class="te-color-underline" style="background:${curColor};"></span>
              </button>
              ${openPopover?.kind === "color_text" ? renderColorPopoverHtml("color_text") : ""}
            </div>
            <div class="te-pop-anchor">
              <button type="button" class="te-rib-btn te-rib-color-btn ${openPopover?.kind === "color_bg" ? "is-on" : ""}" data-te-open-color="color_bg" ${isSec || isTxtBlk ? "" : "disabled"} title="Tô màu nền chữ / đề mục">
                <span>🖍</span>
                <span class="te-color-underline" style="background:${curBg};"></span>
              </button>
              ${openPopover?.kind === "color_bg" ? renderColorPopoverHtml("color_bg") : ""}
            </div>
            <button type="button" class="te-rib-btn ${copiedFormat ? "is-painter-on" : ""}" id="te-rib-format-painter" ${isSec || isTxtBlk ? "" : "disabled"} title="${copiedFormat ? "Đang bật Sao chép định dạng — bấm vào đoạn/đề mục đích để dán (Esc để huỷ)" : "Sao chép định dạng từ đoạn/đề mục đang chọn"}">
              🖌 ${copiedFormat ? "Chọn đoạn đích..." : "Chép định dạng"}
            </button>
            <button type="button" class="te-rib-btn ${showGenoTool && isFloatingBioMathOpen() ? "is-on" : ""}" id="te-toggle-geno-btn" title="Mở/đóng bảng nổi Kiểu gene & Phân số ngay cạnh ô đang gõ (Alt + G)">
              🧬 Kiểu gene &amp; Phân số
            </button>
            <button type="button" class="te-rib-btn" id="te-std-geno-btn" title="Tự động chuẩn hoá AB/ab, X^AX^a, I^AI^O, DNA/RNA toàn bài này">
              ✨ Chuẩn SGK
            </button>
          </div>
        </div>

        <!-- Thanh phụ ngữ cảnh gọn gàng -->
        <div class="te-ribbon-sub">
          <span class="te-target-indicator">${escapeHtml(targetBadge)}</span>
          ${isSec
            ? `
              <div class="te-sec-extra-controls">
                <label class="te-mini-ctrl">
                  <span>Viền:</span>
                  <select id="te-sec-border-sel">
                    <option value="" ${!sec.sec_style?.border ? "selected" : ""}>Mặc định</option>
                    <option value="none" ${sec.sec_style?.border === "none" ? "selected" : ""}>Không viền</option>
                    <option value="left" ${sec.sec_style?.border === "left" ? "selected" : ""}>Viền trái</option>
                    <option value="bottom" ${sec.sec_style?.border === "bottom" ? "selected" : ""}>Gạch dưới</option>
                    <option value="box" ${sec.sec_style?.border === "box" ? "selected" : ""}>Khung viền</option>
                  </select>
                </label>
                <label class="te-mini-ctrl">
                  <span>Cách trên:</span>
                  <select id="te-sec-sp-before">
                    <option value="" ${sec.sec_style?.space_before === undefined ? "selected" : ""}>Mặc định</option>
                    <option value="0" ${sec.sec_style?.space_before === 0 ? "selected" : ""}>0 px</option>
                    <option value="12" ${sec.sec_style?.space_before === 12 ? "selected" : ""}>12 px</option>
                    <option value="20" ${sec.sec_style?.space_before === 20 ? "selected" : ""}>20 px</option>
                    <option value="32" ${sec.sec_style?.space_before === 32 ? "selected" : ""}>32 px</option>
                  </select>
                </label>
                <label class="te-mini-ctrl">
                  <span>Cách dưới:</span>
                  <select id="te-sec-sp-after">
                    <option value="" ${sec.sec_style?.space_after === undefined ? "selected" : ""}>Mặc định</option>
                    <option value="0" ${sec.sec_style?.space_after === 0 ? "selected" : ""}>0 px</option>
                    <option value="8" ${sec.sec_style?.space_after === 8 ? "selected" : ""}>8 px</option>
                    <option value="16" ${sec.sec_style?.space_after === 16 ? "selected" : ""}>16 px</option>
                    <option value="24" ${sec.sec_style?.space_after === 24 ? "selected" : ""}>24 px</option>
                  </select>
                </label>
              </div>
            `
            : isTxtBlk && (curKind === "note" || curKind === "highlight")
            ? `
              <div class="te-sec-extra-controls">
                <span style="font-size:0.75rem;color:var(--text-muted);font-weight:700;">Tông màu hộp:</span>
                ${[
                  { k: "teal", lbl: "Xanh ngọc" },
                  { k: "amber", lbl: "Vàng ghi nhớ" },
                  { k: "blue", lbl: "Xanh lam" },
                  { k: "rose", lbl: "Đỏ lưu ý" },
                ]
                  .map(
                    (tn) => `
                    <button type="button" class="te-tone-pill ${(blk.style?.note_tone || (curKind === "note" ? "teal" : "amber")) === tn.k ? "is-on" : ""}" data-te-note-tone="${tn.k}">
                      ${tn.lbl}
                    </button>
                  `
                  )
                  .join("")}
              </div>
            `
            : `<span class="te-shortcut-hint">Phím tắt: <code>Ctrl+S</code> Lưu · <code>Ctrl+Z</code> Hoàn tác · <code>Alt+G</code> Kiểu gene &amp; Phân số · Kéo <code>⋮⋮</code> sắp xếp</span>`
          }
        </div>
      </div>
    `;
  };

  // ================== MENU "+ THÊM NỘI DUNG" (10 LOẠI KHỐI) ==================
  const renderAddMenuPopoverHtml = (secUid, afterBlkUid = "") => `
    <div class="te-popover te-add-menu-popover" id="te-active-popover">
      <div class="te-pop-head">
        <strong>+ Thêm nội dung mới</strong>
        <button type="button" class="te-pop-close" data-te-close-pop="1">✕</button>
      </div>
      <div class="te-add-menu-scroll">
        ${ADD_MENU_ITEMS.map(
          (grp) => `
            <div class="te-add-menu-grp">
              <div class="te-add-menu-grp-lbl">${escapeHtml(grp.group)}</div>
              <div class="te-add-menu-grid">
                ${grp.items
                  .map(
                    (it) => `
                    <button type="button" class="te-add-menu-item" data-te-add-menu-act="${it.act}" data-te-add-sec="${secUid}" data-te-add-after="${afterBlkUid}">
                      <span class="te-add-menu-ico">${it.ico}</span>
                      <span class="te-add-menu-txt">
                        <strong>${escapeHtml(it.title)}</strong>
                        <small>${escapeHtml(it.desc)}</small>
                      </span>
                    </button>
                  `
                  )
                  .join("")}
              </div>
            </div>
          `
        ).join("")}
      </div>
    </div>
  `;

  // ================== THANH ĐIỀU KHIỂN NỔI CHO TỪNG KHỐI (HOVER / SELECTED) ==================
  const renderBlockFloatingBar = (sec, blk, bi, totalBlocks) => {
    const isTxt = blk.type === "paragraph";
    const kind = isTxt ? inferBlockKind(blk) : blk.type;
    const indent = Number(blk.indent || 0);
    return `
      <div class="te-blk-ctrl-bar">
        <button type="button" class="te-drag-handle" draggable="true" data-te-drag-blk="${blk._uid}" data-te-drag-sec="${sec._uid}" title="Kéo thả để thay đổi vị trí khối">⋮⋮</button>
        ${isTxt
          ? `
            <select class="te-blk-kind-mini" data-te-blk-convert="${blk._uid}" title="Chuyển đổi loại khối">
              ${BLOCK_KIND_OPTIONS.map((o) => `<option value="${o.val}" ${kind === o.val ? "selected" : ""}>${o.short}</option>`).join("")}
            </select>
          `
          : `<span class="te-blk-type-tag">${blk.type === "image" ? "🖼 Hình ảnh" : blk.interactive ? "🎯 Bảng tương tác" : "📊 Bảng"}</span>`
        }
        <button type="button" class="te-ctrl-ico te-ctrl-biomath" data-te-blk-biomath="${blk._uid}" title="Chèn Kiểu gene & Phân số ngay tại khối này (Alt + G)">🧬</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-collapse="${blk._uid}" title="${blk._collapsed ? "Mở rộng khối" : "Thu gọn khối"}">${blk._collapsed ? "▸" : "▾"}</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-indent="${blk._uid}" data-delta="-1" ${indent <= 0 ? "disabled" : ""} title="Lùi cấp (giảm thụt lề)">⇤</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-indent="${blk._uid}" data-delta="1" ${indent >= 3 ? "disabled" : ""} title="Tạo nội dung con (thụt lề)">⇥</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Di chuyển lên">↑</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Di chuyển xuống">↓</button>
        <button type="button" class="te-ctrl-ico" data-te-blk-dup="${blk._uid}" title="Sao chép khối này">⧉</button>
        <button type="button" class="te-ctrl-ico is-danger" data-te-blk-del="${blk._uid}" title="Xoá khối">🗑</button>
      </div>
    `;
  };

  // ================== RENDER TỪNG LOẠI KHỐI ==================
  const renderImageBlockHtml = (sec, blk, bi, totalBlocks, isSelected) => {
    const isUploading = uploadingBlockUid === blk._uid;
    const hasSrc = Boolean(String(blk.src || "").trim());
    const hasCustomW = blk.width !== null && blk.width !== undefined && Number(blk.width) > 0;
    const wPx = hasCustomW ? Math.max(140, Math.min(840, Number(blk.width))) : null;
    const align = blk.align === "left" || blk.align === "center" || blk.align === "right" ? blk.align : "center";
    const alignFlex = align === "center" ? "justify-content:center;" : align === "right" ? "justify-content:flex-end;" : "justify-content:flex-start;";
    const indentCls = blk.indent ? ` te-indent-${blk.indent}` : "";

    if (blk._collapsed) {
      return `
        <div class="te-notion-blk te-blk-collapsed ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
          ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
          <div class="te-collapsed-summary" data-te-blk-collapse="${blk._uid}">
            <span>▸ 🖼 Hình minh họa${blk.caption ? `: ${escapeHtml(blk.caption.slice(0, 80))}` : hasSrc ? " (đã tải ảnh)" : " (chưa có ảnh)"}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="te-notion-blk te-media-blk ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
        ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
        <div class="qe-img-card te-inner-media-card">
          <div class="qe-img-card-top">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pill pill-primary">🖼 Hình minh họa</span>
              ${isUploading ? `<span class="pill pill-amber" id="te-upload-status">${escapeHtml(uploadProgressText)}</span>` : ""}
            </div>
            <div class="qe-img-card-ops">
              <label class="btn btn-sm btn-primary" style="cursor:pointer;margin:0;" title="Chọn ảnh từ máy tính">
                📤 ${hasSrc ? "Đổi ảnh" : "Tải ảnh từ máy"}
                <input type="file" accept="image/*" style="display:none;" data-te-img-file="${blk._uid}" />
              </label>
              <button type="button" class="btn btn-sm btn-secondary" data-te-img-url-toggle="${blk._uid}">🔗 ${blk._urlOpen ? "Ẩn URL" : "Dán URL"}</button>
            </div>
          </div>

          ${blk._urlOpen || !hasSrc
            ? `
              <div class="qe-inline-bar">
                <input type="text" class="form-control form-control-sm" data-te-img-url="${blk._uid}" value="${escapeHtml(blk.src || "")}" placeholder="Dán đường dẫn ảnh https://... hoặc /uploads/... (hoặc nhấn Ctrl/Cmd+V ảnh trực tiếp)" />
              </div>
            `
            : ""
          }

          <div class="qe-img-controls-row">
            <div class="qe-size-presets">
              <span style="font-size:0.75rem;font-weight:700;color:var(--text-muted);margin-right:2px;">Kích thước:</span>
              ${IMG_SIZE_PRESETS.map(
                (pr) => `
                  <button type="button" class="qe-preset-btn ${(pr.w === null && !hasCustomW) || (pr.w !== null && wPx === pr.w) ? "active" : ""}" data-te-img-preset="${blk._uid}" data-w="${pr.w === null ? "" : pr.w}">
                    ${pr.label}
                  </button>
                `
              ).join("")}
            </div>
            <div class="qe-align-group">
              <span style="font-size:0.75rem;font-weight:700;color:var(--text-muted);margin-right:2px;">Căn lề:</span>
              <button type="button" class="qe-align-btn ${blk.align === "left" ? "active" : ""}" data-te-img-align="${blk._uid}" data-align="left">⬅ Trái</button>
              <button type="button" class="qe-align-btn ${blk.align === "center" ? "active" : ""}" data-te-img-align="${blk._uid}" data-align="center">⬌ Giữa</button>
              <button type="button" class="qe-align-btn ${blk.align === "right" ? "active" : ""}" data-te-img-align="${blk._uid}" data-align="right">➡ Phải</button>
            </div>
          </div>

          <div class="qe-img-controls-row">
            <label class="qe-slider-wrap">
              <span>Độ rộng ảnh:</span>
              <input type="range" min="140" max="840" step="10" value="${wPx || 520}" data-te-img-slider="${blk._uid}" />
              <strong data-te-img-readout="${blk._uid}">${wPx ? `${wPx} px` : "Mặc định"}</strong>
            </label>
          </div>

          <div class="form-group" style="margin:0;">
            <label style="font-size:0.76rem;">Chú thích hình ảnh (hiển thị dưới hình):</label>
            <input type="text" class="form-control form-control-sm" data-te-img-caption="${blk._uid}" value="${escapeHtml(blk.caption || "")}" placeholder="VD: Hình 1.1: Cấu trúc đơn phân nucleotide..." />
          </div>

          ${hasSrc
            ? `
              <div class="qe-img-preview-stage" style="${alignFlex}">
                <figure class="lesson-hero-figure qe-img-preview-fig" data-te-img-fig="${blk._uid}" style="margin:0;${wPx ? `width:${wPx}px;` : "width:100%;"}max-width:100%;">
                  <img src="${withBase(blk.src)}" alt="${escapeHtml(blk.caption || "Xem trước hình")}" style="width:100%;height:auto;${wPx ? "max-height:none;" : "max-height:360px;"}" />
                  <figcaption data-te-img-cap-prev="${blk._uid}" style="${blk.caption ? "" : "display:none;"}">${formatBioHtml(blk.caption || "")}</figcaption>
                </figure>
              </div>
            `
            : `<div class="qe-media-empty">Chưa có hình ảnh. Bấm <strong>Tải ảnh từ máy</strong>, dán <strong>URL</strong>, hoặc nhấn <strong>Ctrl/Cmd + V</strong> ảnh đã chụp.</div>`
          }
        </div>
      </div>
    `;
  };

  const renderTableBlockHtml = (sec, blk, bi, totalBlocks, isSelected) => {
    if (blk.interactive && typeof blk.interactive === "object") {
      return renderInteractiveTableEditorHtml(sec, blk, bi, totalBlocks, isSelected, renderBlockFloatingBar);
    }
    const rows = blk.rows || [];
    const cols = rows.length ? Math.max(1, ...rows.map((r) => r.length)) : 1;
    const merges = Array.isArray(blk.merges) ? blk.merges : [];
    const { masterMap, coveredSet, cleanMerges } = buildTableMergeLookup(rows, merges);
    const rect = getNormalizedRect(blk._uid, rows);
    const pickActive = Boolean(tblPickMode[blk._uid]);
    const pickAnc = tblPickAnchor[blk._uid];
    const indentCls = blk.indent ? ` te-indent-${blk.indent}` : "";

    if (blk._collapsed) {
      return `
        <div class="te-notion-blk te-blk-collapsed ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
          ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
          <div class="te-collapsed-summary" data-te-blk-collapse="${blk._uid}">
            <span>▸ 📊 Bảng dữ liệu (${rows.length} dòng × ${cols} cột${cleanMerges.length ? ` · ${cleanMerges.length} vùng gộp` : ""})</span>
          </div>
        </div>
      `;
    }

    let canMerge = false;
    let canUnmerge = false;
    if (rect) {
      canUnmerge = cleanMerges.some(
        (m) => !(m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2)
      );
      if (rect.cellCount >= 2) {
        const coveredMaster = masterMap.get(`${rect.r1}:${rect.c1}`);
        const exactSameMerge =
          coveredMaster &&
          coveredMaster.r === rect.r1 &&
          coveredMaster.c === rect.c1 &&
          coveredMaster.rs === rect.r2 - rect.r1 + 1 &&
          coveredMaster.cs === rect.c2 - rect.c1 + 1;
        canMerge = !exactSameMerge;
      }
    }

    const selHint = pickActive
      ? pickAnc
        ? `Đang chọn điểm đầu: Dòng ${pickAnc.r + 1}, Cột ${pickAnc.c + 1} — Bấm ô góc đối diện để gộp.`
        : "Chế độ chọn vùng gộp: Bấm ô bắt đầu, rồi bấm ô kết thúc."
      : rect
      ? `Đang chọn: Dòng ${rect.r1 + 1}${rect.r2 > rect.r1 ? `–${rect.r2 + 1}` : ""}, Cột ${rect.c1 + 1}${rect.c2 > rect.c1 ? `–${rect.c2 + 1}` : ""} (${rect.cellCount} ô)`
      : "Mẹo gộp ô: Kéo chuột qua nhiều ô, giữ Shift + Click, hoặc bấm 'Chọn vùng gộp'.";

    const plainSttIdx = detectSttColIndex(rows[0], rows.slice(1));
    const plainColLayout = computeAutoTableColLayout(rows, cols, {
      sttIdx: plainSttIdx,
      headerRows: 1,
      forEditor: true,
    });
    const cleanPreviewTbl = {
      type: "table",
      rows,
      merges: cleanMerges,
      ...(blk.text_align ? { text_align: blk.text_align } : {}),
      ...(Array.isArray(blk.col_aligns) && blk.col_aligns.some(Boolean) ? { col_aligns: blk.col_aligns } : {}),
      ...(blk.cell_aligns && Object.keys(blk.cell_aligns).length ? { cell_aligns: blk.cell_aligns } : {}),
    };
    const activeAlignTarget = rect
      ? resolveCellAlign(blk, rect.r1, rect.c1, rect.c1 === plainSttIdx ? "center" : "left")
      : blk.text_align || "left";
    const tblAlignBtns = [
      { v: "left", ico: "⬅", lbl: "Trái" },
      { v: "center", ico: "⬌", lbl: "Giữa" },
      { v: "right", ico: "➡", lbl: "Phải" },
      { v: "justify", ico: "☰", lbl: "Đều" },
    ];
    const colAlignMetaMap = {
      left: { ico: "⬅", lbl: "Trái" },
      center: { ico: "⬌", lbl: "Giữa" },
      right: { ico: "➡", lbl: "Phải" },
      justify: { ico: "☰", lbl: "Đều" },
    };

    return `
      <div class="te-notion-blk te-media-blk ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
        ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
        <div class="qe-tbl-card te-inner-media-card">
          <div class="qe-tbl-card-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pill pill-primary">📊 Bảng dữ liệu (${rows.length} dòng × ${cols} cột)</span>
              ${cleanMerges.length ? `<span class="pill pill-muted">${cleanMerges.length} vùng gộp</span>` : ""}
            </div>
            <div class="qe-tbl-ops">
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="add-row" data-te-tbl="${blk._uid}">+ Dòng</button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="del-row" data-te-tbl="${blk._uid}" ${rows.length <= 2 ? "disabled" : ""}>− Dòng</button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="add-col" data-te-tbl="${blk._uid}">+ Cột</button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="del-col" data-te-tbl="${blk._uid}" ${cols <= 2 ? "disabled" : ""}>− Cột</button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="toggle-paste" data-te-tbl="${blk._uid}">📋 Dán Excel/Word</button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="enable-interactive" data-te-tbl="${blk._uid}" title="Chuyển bảng này sang chế độ Bảng điền khuyết có đáp án để học sinh làm trực tiếp">🎯 Bật ô đáp án</button>
              <button type="button" class="btn btn-sm ${blk._previewOpen ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="toggle-preview" data-te-tbl="${blk._uid}">👁 Xem trước</button>
            </div>
          </div>

          ${blk._pasteOpen
            ? `
              <div class="qe-paste-tbl-box">
                <div style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:6px;">
                  Dán bảng copy từ Excel, Word hoặc Google Sheets (ngăn cột bằng Tab hoặc <code>|</code>):
                </div>
                <textarea class="form-control" rows="4" data-te-tbl-paste-ta="${blk._uid}" placeholder="Đặc điểm\tDNA\tRNA&#10;Số mạch\t2 mạch\t1 mạch"></textarea>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
                  <button type="button" class="btn btn-sm btn-ghost" data-te-tbl-act="toggle-paste" data-te-tbl="${blk._uid}">Đóng</button>
                  <button type="button" class="btn btn-sm btn-primary" data-te-tbl-act="apply-paste" data-te-tbl="${blk._uid}">Áp dụng vào bảng</button>
                </div>
              </div>
            `
            : ""
          }

          <div class="qe-tbl-merge-bar">
            <span class="qe-tbl-merge-hint">${escapeHtml(selHint)}</span>
            <div class="qe-tbl-merge-btns" style="flex-wrap:wrap;">
              <div class="te-tbl-align-bar" role="group" aria-label="Căn lề nội dung bảng">
                <span class="te-tbl-align-lbl">${rect ? `Căn lề (${rect.cellCount} ô):` : "Căn lề bảng:"}</span>
                ${tblAlignBtns
                  .map(
                    (b) => `
                    <button type="button" class="te-tbl-al-btn ${activeAlignTarget === b.v ? "is-on" : ""}" data-te-tbl-align="${blk._uid}:${b.v}" title="Căn ${b.lbl.toLowerCase()} cho ${rect ? "các ô đang chọn" : "toàn bảng"}">${b.ico} ${b.lbl}</button>
                  `
                  )
                  .join("")}
              </div>
              <button type="button" class="btn btn-sm ${pickActive ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="toggle-pick" data-te-tbl="${blk._uid}">
                ${pickActive ? "✓ Đang chọn vùng..." : "🎯 Chọn vùng gộp"}
              </button>
              <button type="button" class="btn btn-sm ${canMerge ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="merge-cells" data-te-tbl="${blk._uid}" ${canMerge ? "" : "disabled"}>
                ⊞ Gộp ô
              </button>
              <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="unmerge-cells" data-te-tbl="${blk._uid}" ${canUnmerge ? "" : "disabled"}>
                ⊟ Tách ô
              </button>
            </div>
          </div>

          <div class="qe-tbl-scroll">
            <table class="qe-tbl-grid${pickActive ? " is-pick-mode" : ""}" data-te-grid="${blk._uid}">
              <colgroup>${plainColLayout.map((c) => `<col ${c.colAttr} />`).join("")}</colgroup>
              <tbody>
                ${rows
                  .map((r, ri) => {
                    const tds = [];
                    for (let ci = 0; ci < cols; ci++) {
                      const key = `${ri}:${ci}`;
                      if (coveredSet.has(key)) continue;
                      const m = masterMap.get(key);
                      const rs = m ? m.rs : 1;
                      const cs = m ? m.cs : 1;
                      const isMerged = Boolean(m && (rs > 1 || cs > 1));
                      const isSel = Boolean(
                        rect && !(ri + rs - 1 < rect.r1 || ri > rect.r2 || ci + cs - 1 < rect.c1 || ci > rect.c2)
                      );
                      const isSttCell = ci === plainSttIdx && cs === 1;
                      const spanAttrs = `${rs > 1 ? ` rowspan="${rs}"` : ""}${cs > 1 ? ` colspan="${cs}"` : ""}`;
                      const tdCls = [
                        isMerged ? "is-merged-cell" : "",
                        isSel ? "is-merge-sel" : "",
                        isSttCell ? "is-stt-td" : "",
                      ].filter(Boolean).join(" ");
                      const val = r[ci] ?? "";
                      const cellAl = resolveCellAlign(blk, ri, ci, isSttCell ? "center" : "left");
                      const colAlInfo = colAlignMetaMap[resolveCellAlign(blk, -1, ci, isSttCell ? "center" : "left")] || colAlignMetaMap.left;
                      tds.push(`
                        <td${tdCls ? ` class="${tdCls}"` : ""}${spanAttrs} data-te-td="1" data-te-tbl="${blk._uid}" data-te-r="${ri}" data-te-c="${ci}">
                          <div class="qe-tbl-cell-wrap">
                            ${isSttCell
                              ? `<input type="text" class="qe-tbl-cell-inp ${ri === 0 ? "is-hdr" : ""} is-stt" data-te-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(val)}" placeholder="${ri === 0 ? "STT" : `${ri}`}" />`
                              : `<textarea class="qe-tbl-cell-ta ${ri === 0 ? "is-hdr" : ""}" rows="1" style="text-align:${cellAl};" data-te-cell="${blk._uid}:${ri}:${ci}" placeholder="${ri === 0 ? `Tiêu đề ${ci + 1}` : "..."}">${escapeHtml(val)}</textarea>`
                            }
                            ${ri === 0 && !isSttCell && cs === 1
                              ? `<button type="button" class="te-itbl-col-al-btn" data-te-tbl-col-align="${blk._uid}:${ci}" title="Đổi căn lề toàn cột này (hiện tại: ${colAlInfo.lbl})">${colAlInfo.ico} ${colAlInfo.lbl}</button>`
                              : ""
                            }
                            ${isMerged ? `<span class="qe-merge-badge" title="Ô gộp ${rs}×${cs}">${rs}×${cs}</span>` : ""}
                          </div>
                        </td>
                      `);
                    }
                    return `<tr class="${ri === 0 ? "is-header-row" : ""}">${tds.join("")}</tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>

          ${blk._previewOpen
            ? `
              <div class="te-live-preview">
                <div class="q-editor-preview-lbl">Xem trước bảng như giao diện Học sinh</div>
                ${renderDocumentBlocksInteractive([cleanPreviewTbl], false)}
              </div>
            `
            : ""
          }
        </div>
      </div>
    `;
  };

  const renderBlockHtml = (sec, blk, bi, totalBlocks, numberedIdx = 0) => {
    if (blk._locked) {
      // Các khối hidden_by_group đã gộp vào exercise_group phía trên -> giữ ẩn sạch sẽ, vẫn bảo toàn 100% khi lưu
      if (blk._raw?.hidden_by_group) return "";
      return `
        <div class="te-locked-block" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pill pill-green">🔒 Bài tập / Bảng tương tác được bảo toàn</span>
              <span style="font-size:0.83rem;color:var(--text-secondary);font-weight:600;">${escapeHtml(summarizeLockedBlock(blk._raw))}</span>
            </div>
            <div style="display:flex;gap:4px;">
              <button type="button" class="te-ctrl-ico" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Chuyển lên">↑</button>
              <button type="button" class="te-ctrl-ico" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Chuyển xuống">↓</button>
            </div>
          </div>
          <div style="font-size:0.74rem;color:var(--text-muted);margin-top:3px;">
            Giữ nguyên 100% đáp án và cơ chế chấm điểm tự động khi bạn biên soạn lý thuyết xung quanh.
          </div>
        </div>
      `;
    }

    const isSelected = selectedTarget?.type === "block" && selectedTarget.blkUid === blk._uid;
    if (blk.type === "image") return renderImageBlockHtml(sec, blk, bi, totalBlocks, isSelected);
    if (blk.type === "table") return renderTableBlockHtml(sec, blk, bi, totalBlocks, isSelected);

    const kind = inferBlockKind(blk);
    const indentCls = blk.indent ? ` te-indent-${blk.indent}` : "";
    const inlineCss = buildEditorBlockInlineCss(blk);
    const tone = blk.style?.note_tone || (kind === "highlight" ? "amber" : "teal");
    const kindCls = `te-kind-${kind}${kind === "note" || kind === "highlight" ? ` is-tone-${tone}` : ""}`;
    const showPreview = Boolean(blk.text && (hasFormulaSyntax(blk.text) || kind === "formula"));

    if (blk._collapsed) {
      const previewTxt = String(blk.text || "").trim().slice(0, 90) || "(Khối trống)";
      return `
        <div class="te-notion-blk te-blk-collapsed ${isSelected ? "is-selected" : ""}${indentCls}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
          ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
          <div class="te-collapsed-summary" data-te-blk-collapse="${blk._uid}">
            <span>▸ <strong>${escapeHtml(BLOCK_KIND_OPTIONS.find((x) => x.val === kind)?.short || "Đoạn")}:</strong> ${escapeHtml(previewTxt)}</span>
          </div>
        </div>
      `;
    }

    const gutterMarker =
      kind === "numbered"
        ? `<span class="te-blk-gutter is-num">${numberedIdx}.</span>`
        : kind === "note"
        ? `<span class="te-blk-gutter is-ico">📝</span>`
        : kind === "highlight"
        ? `<span class="te-blk-gutter is-ico">★</span>`
        : kind === "formula"
        ? `<span class="te-blk-gutter is-ico">🧬</span>`
        : kind === "h1" || kind === "h2" || kind === "h3"
        ? `<span class="te-blk-gutter is-h">${kind.toUpperCase()}</span>`
        : "";

    const placeholderMap = {
      h1: "Nhập tiêu đề lớn...",
      h2: "Nhập tiêu đề vừa...",
      h3: "Nhập tên tiểu mục con...",
      bullet: "- Nhập ý gạch đầu dòng...",
      numbered: "Nhập nội dung mục đánh số...",
      note: "Nhập ghi chú / lưu ý kiến thức...",
      highlight: "Nhập nội dung trọng tâm cần nhấn mạnh...",
      formula: "Nhập công thức Sinh học (VD: 2n, AB/ab × ab/ab, H2O, CO2, 5' → 3')...",
      paragraph: "Nhập nội dung đoạn văn... (chọn khối để dùng thanh định dạng phía trên)",
    };

    const hasInteractiveExercise = Boolean(blk._extra?.exercise || blk._extra?.exercise_group);

    return `
      <div class="te-notion-blk ${kindCls} ${isSelected ? "is-selected" : ""}${indentCls}${hasInteractiveExercise ? " has-ex-meta" : ""}" data-te-blk="${blk._uid}" data-te-blk-sec="${sec._uid}">
        ${renderBlockFloatingBar(sec, blk, bi, totalBlocks)}
        <div class="te-blk-body-row">
          ${gutterMarker}
          <div class="te-blk-input-col">
            <textarea class="te-clean-ta" rows="1" data-te-ptext="${blk._uid}" data-te-psec="${sec._uid}" style="${escapeHtml(inlineCss)}" placeholder="${escapeHtml(placeholderMap[kind] || placeholderMap.paragraph)}">${escapeHtml(blk.text || "")}</textarea>
            <div class="te-live-preview" data-te-pprev-wrap="${blk._uid}" style="${showPreview ? "" : "display:none;"}">
              <div class="q-editor-preview-lbl">Hiển thị công thức / ký hiệu Sinh học</div>
              <div class="te-formula-prev-body" style="${escapeHtml(inlineCss)}" data-te-pprev="${blk._uid}">${formatBioHtml(blk.text || "")}</div>
            </div>
            ${hasInteractiveExercise ? renderParagraphExerciseEditorHtml(blk) : ""}
          </div>
        </div>
      </div>
    `;
  };

  // ================== RENDER ĐỀ MỤC (CẤP 1 & CẤP 2) ==================
  const renderSectionHtml = (sec, sIdx, totalSecs, autoPrefix = "") => {
    const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
    const lvl = sec.sec_style?.level || "h2";
    const isMajor = lvl === "major";
    const isSelected = selectedTarget?.type === "section" && selectedTarget.secUid === sec._uid;
    const blocks = sec.blocks || [];
    const hCss = buildEditorSectionHeadingCss(sec);
    const borderCls = sec.sec_style?.border ? ` te-sec-bdr-${sec.sec_style.border}` : "";

    let numRun = 0;
    let prevIndent = -1;
    let hiddenUnderCollapsedHeading = false;
    let collapsedHeadingIndent = -1;
    const blocksHtml = blocks
      .map((blk, bi) => {
        const k = blk.type === "paragraph" ? inferBlockKind(blk) : blk.type;
        const ind = Number(blk.indent || 0);
        if (k === "numbered" && ind === prevIndent) numRun += 1;
        else if (k === "numbered") {
          numRun = 1;
          prevIndent = ind;
        } else {
          numRun = 0;
          prevIndent = -1;
        }
        // Nếu 1 tiểu mục con (h3/h2) đang thu gọn thì ẩn các khối con thụt lề sâu hơn ngay bên dưới nó
        if (hiddenUnderCollapsedHeading) {
          if (ind > collapsedHeadingIndent) return "";
          hiddenUnderCollapsedHeading = false;
        }
        const rendered = renderBlockHtml(sec, blk, bi, blocks.length, numRun);
        if ((k === "h1" || k === "h2" || k === "h3") && blk._collapsed) {
          hiddenUnderCollapsedHeading = true;
          collapsedHeadingIndent = ind;
        }
        return rendered;
      })
      .join("");

    const addMenuOpenHere = openPopover?.kind === "add_menu" && openPopover.secUid === sec._uid;

    return `
      <section class="te-doc-sec te-sec-lvl-${lvl}${isYccd ? " is-yccd" : ""}${isMajor ? " is-major" : ""}${isSelected ? " is-selected-sec" : ""}${sec._collapsed ? " is-collapsed" : ""}${borderCls}" data-te-sec="${sec._uid}" data-te-sec-idx="${sIdx}">
        <div class="te-doc-sec-head">
          <div class="te-doc-sec-left">
            <button type="button" class="te-drag-handle" draggable="true" data-te-drag-sec-only="${sec._uid}" title="Kéo thả để đổi vị trí đề mục">⋮⋮</button>
            <button type="button" class="te-sec-collapse-btn" data-te-sec-collapse="${sec._uid}" title="${sec._collapsed ? "Mở rộng nội dung đề mục" : "Thu gọn nội dung đề mục"}">
              ${sec._collapsed ? "▸" : "▾"}
            </button>
            ${isMajor ? `<span class="te-lvl-badge is-major">Cấp 1</span>` : `<span class="te-lvl-badge">${lvl.toUpperCase()}</span>`}
            ${autoPrefix ? `<span class="te-sec-autonum-chip">${escapeHtml(autoPrefix)}</span>` : ""}
            <input type="text" class="te-sec-title-inp" data-te-sec-heading="${sec._uid}" style="${escapeHtml(hCss)}" value="${escapeHtml(sec.heading || "")}" placeholder="${isMajor ? "CHƯƠNG I. TÊN ĐỀ MỤC LỚN..." : "Nhập tên đề mục..."}" />
          </div>

          <div class="te-sec-hover-ops">
            <span class="te-sec-blk-count" title="Số khối nội dung trong mục">${blocks.length} khối</span>
            <button type="button" class="te-ctrl-ico" data-te-sec-move="${sec._uid}" data-dir="-1" ${sIdx === 0 ? "disabled" : ""} title="Chuyển đề mục lên">↑</button>
            <button type="button" class="te-ctrl-ico" data-te-sec-move="${sec._uid}" data-dir="1" ${sIdx >= totalSecs - 1 ? "disabled" : ""} title="Chuyển đề mục xuống">↓</button>
            <button type="button" class="te-ctrl-ico" data-te-sec-dup="${sec._uid}" title="Nhân bản đề mục & toàn bộ nội dung con">⧉</button>
            <button type="button" class="te-ctrl-ico is-danger" data-te-sec-del="${sec._uid}" title="Xoá đề mục">🗑</button>
          </div>
        </div>

        ${sec._collapsed
          ? `<div class="te-sec-collapsed-note" data-te-sec-collapse="${sec._uid}">Đang thu gọn ${blocks.length} khối nội dung — Bấm để mở rộng</div>`
          : `
            <div class="te-doc-sec-body" data-te-dropzone-sec="${sec._uid}">
              ${blocks.length
                ? blocksHtml
                : `<div class="te-empty-sec-hint">Mục này chưa có nội dung. Bấm <strong>+ Thêm nội dung</strong> bên dưới để bắt đầu biên soạn.</div>`
              }
            </div>

            ${sec._tblCreatorOpen
              ? `
                <div class="te-tbl-creator">
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong style="font-size:0.82rem;color:var(--primary);">📊 Tạo bảng mới:</strong>
                      <label class="qe-dim-pick">Dòng: <input type="number" class="form-control form-control-sm" min="2" max="30" value="${sec._tblRows || 3}" data-te-new-tbl-rows="${sec._uid}" /></label>
                      <label class="qe-dim-pick">Cột: <input type="number" class="form-control form-control-sm" min="2" max="12" value="${sec._tblCols || 3}" data-te-new-tbl-cols="${sec._uid}" /></label>
                      <button type="button" class="btn btn-sm btn-primary" data-te-create-tbl="${sec._uid}">Tạo bảng</button>
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn btn-sm btn-secondary" data-te-toggle-new-tbl-paste="${sec._uid}">📋 Dán Excel/Word</button>
                      <button type="button" class="btn btn-sm btn-ghost" data-te-toggle-tbl-creator="${sec._uid}">Đóng</button>
                    </div>
                  </div>
                  ${sec._tblPasteOpen
                    ? `
                      <div style="margin-top:8px;">
                        <textarea class="form-control" rows="4" data-te-new-tbl-paste-ta="${sec._uid}" placeholder="Dán dữ liệu copy từ Excel, Word hoặc Google Sheets vào đây..."></textarea>
                        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
                          <button type="button" class="btn btn-sm btn-primary" data-te-apply-new-tbl-paste="${sec._uid}">Tạo bảng từ dữ liệu dán</button>
                        </div>
                      </div>
                    `
                    : ""
                  }
                </div>
              `
              : ""
            }

            <div class="te-sec-add-row">
              <div class="te-pop-anchor">
                <button type="button" class="te-add-content-btn ${addMenuOpenHere ? "is-open" : ""}" data-te-open-add-menu="${sec._uid}">
                  <span>＋</span> Thêm nội dung
                </button>
                ${addMenuOpenHere ? renderAddMenuPopoverHtml(sec._uid) : ""}
              </div>
            </div>
          `
        }
      </section>
    `;
  };

  // ================== CHẾ ĐỘ XEM TRƯỚC ĐÚNG NHƯ HỌC SINH ==================
  const renderPreviewArticle = () => {
    const cleanLesson = serializeDraftLesson(draft);
    const secs = cleanLesson.sections || [];
    const autoNums = computeSectionAutoNumbers(secs);
    const secsHtml = secs
      .map((sec, idx) => {
        const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
        const hideWrapperHeading =
          isKnowledgeMode &&
          secs.length === 1 &&
          String(sec.heading || "").trim() === DEFAULT_KS_WRAPPER_HEADING &&
          (!sec.sec_style || !Object.keys(sec.sec_style).length);
        const meta = getSectionRenderMeta(sec, autoNums[idx] || "");
        return `
          <section class="theory-section ${isYccd ? "yccd-box" : ""} ${meta.sectionClass}"${meta.sectionInlineStyle ? ` style="${meta.sectionInlineStyle}"` : ""}>
            ${hideWrapperHeading
              ? ""
              : `
                <div class="theory-sec-head">
                  <h3${meta.headingClass ? ` class="${meta.headingClass}"` : ""}${meta.headingInlineStyle ? ` style="${meta.headingInlineStyle}"` : ""}>${meta.displayHeadingHtml}</h3>
                </div>
              `
            }
            ${renderDocumentBlocksInteractive(sec.blocks || [], isKnowledgeMode)}
          </section>
        `;
      })
      .join("");

    return `
      <article class="card prose-article ${isKnowledgeMode ? "prose-article-wide" : ""} te-preview-paper">
        <div class="lesson-article-head">
          <div class="lesson-article-title-col">
            <div class="lesson-article-badges">
              <span class="pill pill-primary">${escapeHtml(cleanLesson.number)}</span>
              <span class="pill pill-amber">👁 Chế độ Xem trước — Đúng như giao diện Học sinh (${isKnowledgeMode ? "Hệ thống kiến thức" : "Lý thuyết"})</span>
            </div>
            <h2 class="lesson-article-title">${formatBioHtml(cleanLesson.title)}</h2>
          </div>
        </div>
        ${secsHtml}
      </article>
    `;
  };

  // ================== RENDER CHÍNH ==================
  const renderAll = () => {
    const prevScrollY = window.scrollY;
    const allCollapsed = draft.sections.length > 0 && draft.sections.every((s) => s._collapsed);
    const autoNums = computeSectionAutoNumbers(draft.sections);
    const kickerTitle = isKnowledgeMode ? "TRÌNH SOẠN THẢO HỆ THỐNG KIẾN THỨC" : "TRÌNH SOẠN THẢO LÝ THUYẾT";
    const newTitleTxt = isKnowledgeMode ? "✨ Tạo phiếu Hệ thống kiến thức mới" : "✨ Tạo bài Lý thuyết mới";
    const numLabelTxt = isKnowledgeMode ? "Số hiệu phiếu" : "Số hiệu bài";
    const titleLabelTxt = isKnowledgeMode ? "Tên phiếu kiến thức" : "Tên bài học";
    const titlePlaceholder = isKnowledgeMode ? "Nhập tên phiếu Hệ thống kiến thức..." : "Nhập tên bài học Lý thuyết...";

    container.innerHTML = `
      <div class="te-shell te-pro-shell${copiedFormat ? " is-painter-cursor" : ""}${embedMode ? " is-embedded" : ""}">
        <!-- THANH TIÊU ĐỀ TRÌNH SOẠN THẢO -->
        <div class="te-doc-header">
          <div class="te-doc-header-left">
            <div class="te-doc-kicker">
              <span class="bio-kicker-dot"></span>
              <span>${kickerTitle} · ${escapeHtml(currentTopic.title || "")}</span>
            </div>
            <div class="te-doc-title-line">
              <h2>${creatingNew ? newTitleTxt : `✏️ ${escapeHtml(draft.number)} — ${escapeHtml(draft.title)}`}</h2>
              <span id="te-save-status-badge" class="te-save-badge"></span>
            </div>
          </div>

          <div class="te-doc-header-actions">
            <div class="te-hdr-cluster">
              <button type="button" class="te-hdr-ico-btn" id="te-btn-undo" ${undoStack.length === 0 && !pendingBeforeTypingSnap ? "disabled" : ""} title="Hoàn tác (Ctrl/Cmd + Z)">↩</button>
              <button type="button" class="te-hdr-ico-btn" id="te-btn-redo" ${redoStack.length === 0 ? "disabled" : ""} title="Làm lại (Ctrl/Cmd + Shift + Z)">↪</button>
              <button type="button" class="te-hdr-ico-btn" id="te-btn-collapse-all" title="${allCollapsed ? "Mở rộng tất cả đề mục" : "Thu gọn tất cả đề mục để xem tổng quan"}">
                ${allCollapsed ? "⊞ Mở hết" : "⊟ Thu gọn"}
              </button>
            </div>

            <label class="te-autosave-toggle" title="Tự động lưu nội dung sau khi bạn ngừng gõ 2,5 giây">
              <input type="checkbox" id="te-autosave-chk" ${autoSaveEnabled ? "checked" : ""} />
              <span>Tự lưu</span>
            </label>

            <button type="button" class="btn btn-secondary btn-sm" id="te-toggle-preview-btn">
              ${previewMode ? "✏️ Quay lại soạn thảo" : "👁 Xem trước"}
            </button>
            ${!embedMode ? `<button type="button" class="btn btn-ghost btn-sm" data-te-cancel="1" ${saving ? "disabled" : ""}>Đóng</button>` : ""}
            <button type="button" class="btn btn-primary btn-sm" data-te-save="1" ${saving ? "disabled" : ""}>
              ${saving ? "Đang lưu..." : "💾 Lưu thay đổi"}
            </button>
          </div>
        </div>

        <!-- THANH CÔNG CỤ ĐỊNH DẠNG 4 NHÓM -->
        ${renderFormatRibbonHtml()}

        <!-- VÙNG BIÊN TẬP HOẶC XEM TRƯỚC -->
        ${previewMode
          ? renderPreviewArticle()
          : `
            <div class="te-paper-canvas">
              <div class="te-lesson-meta-clean">
                <div class="te-meta-num-col">
                  <label>${numLabelTxt}</label>
                  <input type="text" class="form-control form-control-sm" id="te-lesson-number" value="${escapeHtml(draft.number)}" placeholder="VD: 1.1" />
                </div>
                <div class="te-meta-title-col">
                  <label>${titleLabelTxt}</label>
                  <input type="text" class="form-control te-lesson-title-inp" id="te-lesson-title" value="${escapeHtml(draft.title)}" placeholder="${titlePlaceholder}" />
                </div>
              </div>

              <div class="te-sections-list" id="te-sections-list">
                ${draft.sections.map((sec, sIdx) => renderSectionHtml(sec, sIdx, draft.sections.length, autoNums[sIdx] || "")).join("")}
              </div>

              <div class="te-canvas-bottom-bar">
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-secondary btn-sm" id="te-add-major-bottom">＋ Thêm đề mục lớn (Cấp 1)</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="te-add-sub-bottom">＋ Thêm đề mục (Cấp 2)</button>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                  ${!embedMode ? `<button type="button" class="btn btn-ghost btn-sm" data-te-cancel="1" ${saving ? "disabled" : ""}>Đóng</button>` : ""}
                  <button type="button" class="btn btn-primary btn-sm" data-te-save="1" ${saving ? "disabled" : ""}>
                    ${saving ? "Đang lưu..." : "💾 Lưu toàn bộ thay đổi"}
                  </button>
                </div>
              </div>
            </div>
          `
        }
      </div>
    `;

    updateSaveStatusDom();
    syncGenoBtnState();
    bindAllEvents();
    container.querySelectorAll("textarea.te-clean-ta, textarea.qe-tbl-cell-ta").forEach((ta) => autoSizeTextarea(ta));
    requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
  };

  // ================== BIND TOÀN BỘ SỰ KIỆN ==================
  const bindAllEvents = () => {
    // Undo / Redo / Collapse All / Auto-Save / Preview / Save / Cancel
    container.querySelector("#te-btn-undo")?.addEventListener("click", performUndo);
    container.querySelector("#te-btn-redo")?.addEventListener("click", performRedo);
    container.querySelector("#te-btn-collapse-all")?.addEventListener("click", () => {
      const allCollapsed = draft.sections.every((s) => s._collapsed);
      draft.sections.forEach((s) => {
        s._collapsed = !allCollapsed;
      });
      renderAll();
    });
    container.querySelector("#te-autosave-chk")?.addEventListener("change", (e) => {
      autoSaveEnabled = Boolean(e.target.checked);
      updateSaveStatusDom();
      if (autoSaveEnabled && dirty) scheduleAutoSave();
      showToast(autoSaveEnabled ? "Đã bật Tự động lưu (Auto-Save)." : "Đã tắt Tự động lưu — nhớ bấm Lưu thay đổi.", "info");
    });
    container.querySelector("#te-toggle-preview-btn")?.addEventListener("click", () => {
      openPopover = null;
      previewMode = !previewMode;
      if (previewMode) {
        showGenoTool = false;
        closeFloatingBioMathPalette(true);
      }
      renderAll();
    });
    container.querySelectorAll("[data-te-cancel]").forEach((b) => b.addEventListener("click", handleCancel));
    container.querySelectorAll("[data-te-save]").forEach((b) => b.addEventListener("click", () => performSave(false)));

    // Lesson number & title
    container.querySelector("#te-lesson-number")?.addEventListener("input", (e) => {
      captureTypingChange();
      draft.number = e.target.value;
      markDirty(true);
    });
    container.querySelector("#te-lesson-title")?.addEventListener("input", (e) => {
      captureTypingChange();
      draft.title = e.target.value;
      markDirty(true);
    });

    // ---- RIBBON CONTROLS ----
    const genoBtn = container.querySelector("#te-toggle-geno-btn");
    genoBtn?.addEventListener("mousedown", (e) => e.preventDefault());
    genoBtn?.addEventListener("click", () => {
      openPopover = null;
      if (showGenoTool && isFloatingBioMathOpen()) {
        closeFloatingBioMathPalette();
      } else {
        openBioMathNear(resolveActiveTargetField() || genoBtn);
      }
    });

    container.querySelector("#te-std-geno-btn")?.addEventListener("click", () => {
      captureBeforeDiscreteAction();
      let changed = 0;
      const fix = (s) => {
        const out = standardizeGenotypeText(s || "");
        if (out !== (s || "")) changed += 1;
        return out;
      };
      draft.title = fix(draft.title);
      draft.sections.forEach((sec) => {
        sec.heading = fix(sec.heading);
        sec.blocks.forEach((blk) => {
          if (blk._locked) return;
          if (blk.type === "paragraph") {
            blk.text = fix(blk.text);
            if (blk._extra?.exercise?.answer) blk._extra.exercise.answer = fix(blk._extra.exercise.answer);
            if (Array.isArray(blk._extra?.exercise_group?.items)) {
              blk._extra.exercise_group.items.forEach((it) => {
                if (it.label) it.label = fix(it.label);
                if (it.answer) it.answer = fix(it.answer);
              });
            }
          } else if (blk.type === "image") {
            blk.caption = fix(blk.caption);
          } else if (blk.type === "table") {
            blk.rows = blk.rows.map((r) => r.map((c) => fix(c)));
            if (blk.interactive?.answers) {
              Object.values(blk.interactive.answers).forEach((cm) => {
                if (cm?.answer) cm.answer = fix(cm.answer);
              });
            }
          }
        });
      });
      if (changed > 0) markDirty(true);
      showToast(
        changed > 0 ? `✨ Đã chuẩn hoá ${changed} vị trí kiểu gene & thuật ngữ chuẩn SGK!` : "Toàn bộ kiểu gene đã chuẩn SGK!",
        "success"
      );
      renderAll();
    });

    // Nhóm 1: Cấp đề mục / Loại khối / Tự đánh số / Thụt lề
    container.querySelector("#te-rib-sec-level")?.addEventListener("change", (e) => {
      const val = e.target.value;
      applyRibbonMutation(({ sec }) => {
        if (!sec) return;
        sec.sec_style = sec.sec_style || {};
        sec.sec_style.level = val;
        if (val === "major" && !sec.sec_style.bg) {
          sec.sec_style.bg = "#E6F7F4";
          sec.sec_style.border = "left";
          sec.sec_style.font_size = 20;
        }
      });
    });

    container.querySelector("#te-rib-sec-autonum")?.addEventListener("click", () => {
      applyRibbonMutation(({ sec }) => {
        if (!sec) return;
        sec.sec_style = sec.sec_style || {};
        sec.sec_style.auto_number = !sec.sec_style.auto_number;
      });
    });

    container.querySelector("#te-rib-blk-kind")?.addEventListener("change", (e) => {
      const nextKind = e.target.value;
      applyRibbonMutation(({ blk }) => {
        if (!blk || blk.type !== "paragraph") return;
        blk.block_kind = nextKind;
        if (nextKind === "bullet" && !/^[-–+•]\s*/.test(blk.text || "")) {
          blk.text = `- ${String(blk.text || "").replace(/^\d+[.)]\s*/, "")}`;
        } else if (nextKind !== "bullet" && /^[-–+•]\s*/.test(blk.text || "")) {
          blk.text = String(blk.text || "").replace(/^[-–+•]\s*/, "");
        }
        if (nextKind === "h1" || nextKind === "h2" || nextKind === "h3") blk.is_bold = true;
      });
    });

    container.querySelector("#te-rib-indent")?.addEventListener("click", () => {
      applyRibbonMutation(({ blk }) => {
        if (blk) blk.indent = Math.min(3, Number(blk.indent || 0) + 1);
      });
    });
    container.querySelector("#te-rib-outdent")?.addEventListener("click", () => {
      applyRibbonMutation(({ blk }) => {
        if (blk) blk.indent = Math.max(0, Number(blk.indent || 0) - 1);
      });
    });

    // Nhóm 2: Font family, Font size, B / I / U / S
    container.querySelector("#te-rib-font-family")?.addEventListener("change", (e) => {
      const v = e.target.value;
      applyRibbonMutation(({ kind, sec, blk }) => {
        if (kind === "section" && sec) {
          sec.sec_style = sec.sec_style || {};
          if (v) sec.sec_style.font_family = v;
          else delete sec.sec_style.font_family;
        } else if (kind === "block" && blk) {
          blk.style = blk.style || {};
          if (v) blk.style.font_family = v;
          else delete blk.style.font_family;
        }
      });
    });

    container.querySelector("#te-rib-font-size")?.addEventListener("change", (e) => {
      const v = e.target.value ? Number(e.target.value) : null;
      applyRibbonMutation(({ kind, sec, blk }) => {
        if (kind === "section" && sec) {
          sec.sec_style = sec.sec_style || {};
          if (v) sec.sec_style.font_size = v;
          else delete sec.sec_style.font_size;
        } else if (kind === "block" && blk) {
          blk.style = blk.style || {};
          if (v) blk.style.font_size = v;
          else delete blk.style.font_size;
        }
      });
    });

    container.querySelector("#te-rib-bold")?.addEventListener("click", () => {
      applyRibbonMutation(({ kind, sec, blk }) => {
        if (kind === "section" && sec) {
          sec.sec_style = sec.sec_style || {};
          sec.sec_style.bold = sec.sec_style.bold === false ? true : false;
        } else if (kind === "block" && blk) {
          blk.is_bold = !blk.is_bold;
        }
      });
    });
    container.querySelector("#te-rib-italic")?.addEventListener("click", () => {
      applyRibbonMutation(({ blk }) => {
        if (!blk) return;
        blk.style = blk.style || {};
        blk.style.italic = !blk.style.italic;
      });
    });
    container.querySelector("#te-rib-underline")?.addEventListener("click", () => {
      applyRibbonMutation(({ blk }) => {
        if (!blk) return;
        blk.style = blk.style || {};
        blk.style.underline = !blk.style.underline;
      });
    });
    container.querySelector("#te-rib-strike")?.addEventListener("click", () => {
      applyRibbonMutation(({ blk }) => {
        if (!blk) return;
        blk.style = blk.style || {};
        blk.style.strike = !blk.style.strike;
      });
    });

    // Nhóm 3: Căn chỉnh 4 chế độ (Left / Center / Right / Justify)
    container.querySelectorAll("[data-te-align]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const al = btn.dataset.teAlign;
        applyRibbonMutation(({ kind, sec, blk }) => {
          if (kind === "section" && sec) {
            sec.sec_style = sec.sec_style || {};
            sec.sec_style.align = al;
          } else if (kind === "block" && blk) {
            blk.style = blk.style || {};
            blk.style.align = al;
          }
        });
      });
    });

    // Nhóm 4: Bảng màu & Sao chép định dạng
    container.querySelectorAll("[data-te-open-color]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const k = btn.dataset.teOpenColor;
        openPopover = openPopover?.kind === k ? null : { kind: k };
        renderAll();
      });
    });

    container.querySelector("#te-rib-format-painter")?.addEventListener("click", () => {
      if (copiedFormat) {
        copiedFormat = null;
        renderAll();
        return;
      }
      const sel = getSelectedObjects();
      if (sel.kind === "block" && sel.blk?.type === "paragraph") {
        copiedFormat = {
          targetType: "block",
          payload: {
            is_bold: Boolean(sel.blk.is_bold),
            block_kind: sel.blk.block_kind || "",
            indent: Number(sel.blk.indent || 0),
            style: { ...(sel.blk.style || {}) },
          },
        };
      } else if (sel.kind === "section" && sel.sec) {
        copiedFormat = {
          targetType: "section",
          payload: {
            sec_style: { ...(sel.sec.sec_style || {}) },
          },
        };
      } else {
        showToast("Hãy chọn 1 đoạn văn hoặc đề mục để sao chép định dạng.", "info");
        return;
      }
      renderAll();
      showToast("🖌 Đã chép định dạng! Bấm vào bất kỳ đoạn văn hoặc đề mục nào khác để áp dụng (nhấn Esc để huỷ).", "info");
    });

    // Tùy chọn phụ của Đề mục (Viền, Khoảng cách trên/dưới) & Tông màu hộp ghi chú
    container.querySelector("#te-sec-border-sel")?.addEventListener("change", (e) => {
      const v = e.target.value;
      applyRibbonMutation(({ sec }) => {
        if (!sec) return;
        sec.sec_style = sec.sec_style || {};
        if (v) sec.sec_style.border = v;
        else delete sec.sec_style.border;
      });
    });
    container.querySelector("#te-sec-sp-before")?.addEventListener("change", (e) => {
      const v = e.target.value;
      applyRibbonMutation(({ sec }) => {
        if (!sec) return;
        sec.sec_style = sec.sec_style || {};
        if (v !== "") sec.sec_style.space_before = Number(v);
        else delete sec.sec_style.space_before;
      });
    });
    container.querySelector("#te-sec-sp-after")?.addEventListener("change", (e) => {
      const v = e.target.value;
      applyRibbonMutation(({ sec }) => {
        if (!sec) return;
        sec.sec_style = sec.sec_style || {};
        if (v !== "") sec.sec_style.space_after = Number(v);
        else delete sec.sec_style.space_after;
      });
    });
    container.querySelectorAll("[data-te-note-tone]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tone = btn.dataset.teNoteTone;
        applyRibbonMutation(({ blk }) => {
          if (!blk) return;
          blk.style = blk.style || {};
          blk.style.note_tone = tone;
        });
      });
    });

    // ---- POPOVER EVENTS (COLOR PICKER & ADD MENU) ----
    container.querySelectorAll("[data-te-close-pop]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openPopover = null;
        renderAll();
      });
    });

    const applyColorHex = (mode, hex) => {
      const isBg = mode === "color_bg";
      applyRibbonMutation(({ kind, sec, blk }) => {
        if (kind === "section" && sec) {
          sec.sec_style = sec.sec_style || {};
          if (hex) sec.sec_style[isBg ? "bg" : "color"] = hex;
          else delete sec.sec_style[isBg ? "bg" : "color"];
        } else if (kind === "block" && blk) {
          blk.style = blk.style || {};
          if (hex) blk.style[isBg ? "bg" : "color"] = hex;
          else delete blk.style[isBg ? "bg" : "color"];
        }
      });
      openPopover = null;
      renderAll();
    };

    container.querySelectorAll("[data-te-pick-color]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyColorHex(btn.dataset.teColorMode, btn.dataset.tePickColor);
      });
    });

    container.querySelectorAll("[data-te-clear-color]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyColorHex(btn.dataset.teClearColor, "");
      });
    });

    container.querySelectorAll("[data-te-pick-theme]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const th = EDU_COLOR_THEMES[Number(btn.dataset.tePickTheme)];
        if (!th) return;
        applyRibbonMutation(({ kind, sec, blk }) => {
          if (kind === "section" && sec) {
            sec.sec_style = sec.sec_style || {};
            sec.sec_style.color = th.color;
            sec.sec_style.bg = th.bg;
          } else if (kind === "block" && blk) {
            blk.style = blk.style || {};
            blk.style.color = th.color;
            blk.style.bg = th.bg;
          }
        });
        openPopover = null;
        renderAll();
      });
    });

    const pickerEl = container.querySelector("#te-custom-color-input");
    const hexLbl = container.querySelector("#te-custom-color-hex");
    pickerEl?.addEventListener("input", () => {
      if (hexLbl) hexLbl.textContent = String(pickerEl.value || "").toUpperCase();
    });
    container.querySelector("[data-te-apply-custom-color]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const mode = e.currentTarget.dataset.teApplyCustomColor;
      if (pickerEl?.value) applyColorHex(mode, pickerEl.value);
    });
    container.querySelector("#te-btn-save-custom-color")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const hex = String(pickerEl?.value || "").toUpperCase();
      if (!hex) return;
      savedColors = [hex, ...savedColors.filter((c) => c.toUpperCase() !== hex)].slice(0, 12);
      persistSavedColors(savedColors);
      showToast(`Đã lưu màu ${hex} vào bảng màu thường dùng!`, "success");
      renderAll();
    });
    container.querySelectorAll("[data-te-del-saved-color]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const hex = btn.dataset.teDelSavedColor;
        savedColors = savedColors.filter((c) => c !== hex);
        persistSavedColors(savedColors);
        renderAll();
      });
    });

    // Menu "+ Thêm nội dung"
    container.querySelectorAll("[data-te-open-add-menu]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const su = btn.dataset.teOpenAddMenu;
        openPopover = openPopover?.kind === "add_menu" && openPopover.secUid === su ? null : { kind: "add_menu", secUid: su };
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-add-menu-act]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        createFromAddMenu(btn.dataset.teAddMenuAct, btn.dataset.teAddSec, btn.dataset.teAddAfter || "");
      });
    });

    container.querySelector("#te-add-major-bottom")?.addEventListener("click", () => {
      createFromAddMenu("major_sec", draft.sections[draft.sections.length - 1]?._uid || "");
    });
    container.querySelector("#te-add-sub-bottom")?.addEventListener("click", () => {
      createFromAddMenu("sub_sec", draft.sections[draft.sections.length - 1]?._uid || "");
    });

    // ---- SECTION EVENTS ----
    container.querySelectorAll("[data-te-sec-heading]").forEach((inp) => {
      const su = inp.dataset.teSecHeading;
      inp.addEventListener("focus", () => {
        lastFocusedEl = inp;
        activeSectionUid = su;
        const already = selectedTarget?.type === "section" && selectedTarget.secUid === su;
        selectedTarget = { type: "section", secUid: su };
        if (copiedFormat) {
          const sec = findSectionByUid(su);
          if (sec) applyFormatPainterToTarget({ kind: "section", sec });
          return;
        }
        if (!already) {
          renderAll();
          focusFieldBySelector(`[data-te-sec-heading="${su}"]`);
        }
      });
      inp.addEventListener("input", () => {
        captureTypingChange();
        const sec = findSectionByUid(su);
        if (sec) {
          sec.heading = inp.value;
          markDirty(true);
        }
      });
    });

    container.querySelectorAll("[data-te-sec-collapse]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = findSectionByUid(btn.dataset.teSecCollapse);
        if (!sec) return;
        sec._collapsed = !sec._collapsed;
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-sec-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecMove);
        const target = idx + Number(btn.dataset.dir);
        if (idx < 0 || target < 0 || target >= draft.sections.length) return;
        captureBeforeDiscreteAction();
        const [item] = draft.sections.splice(idx, 1);
        draft.sections.splice(target, 0, item);
        activeSectionUid = item._uid;
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-sec-dup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecDup);
        if (idx < 0) return;
        captureBeforeDiscreteAction();
        const orig = draft.sections[idx];
        const copy = JSON.parse(JSON.stringify(orig));
        copy._uid = nextUid("sec");
        copy.heading = `${copy.heading} (Bản sao)`;
        copy.blocks = (copy.blocks || [])
          .filter((b) => !b._locked)
          .map((b) => ({ ...b, _uid: nextUid(b.type === "image" ? "img" : b.type === "table" ? "tbl" : "p") }));
        draft.sections.splice(idx + 1, 0, copy);
        activeSectionUid = copy._uid;
        selectedTarget = { type: "section", secUid: copy._uid };
        markDirty(true);
        showToast("⧉ Đã nhân bản đề mục và toàn bộ nội dung con!", "success");
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-sec-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecDel);
        if (idx < 0) return;
        const sec = draft.sections[idx];
        const hasLocked = (sec.blocks || []).some((b) => b._locked);
        const msg = hasLocked
          ? `Cảnh báo: Đề mục "${sec.heading}" đang chứa bài tập/bảng tương tác có sẵn!\nBạn có chắc chắn muốn xoá?`
          : `Xác nhận xoá đề mục "${sec.heading}"?`;
        if (!window.confirm(msg)) return;
        captureBeforeDiscreteAction();
        draft.sections.splice(idx, 1);
        if (selectedTarget?.secUid === sec._uid) selectedTarget = null;
        markDirty(true);
        renderAll();
      });
    });

    // ---- BLOCK SELECTION, TEXT INPUT & FLOATING BAR ----
    container.querySelectorAll("[data-te-blk]").forEach((blkEl) => {
      blkEl.addEventListener("click", (e) => {
        if (e.target.closest("button, select, input, textarea, label")) return;
        const bu = blkEl.dataset.teBlk;
        const su = blkEl.dataset.teBlkSec;
        const found = findSectionAndBlock(bu);
        if (!found.blk || found.blk._locked) return;
        if (copiedFormat) {
          applyFormatPainterToTarget({ kind: "block", sec: found.sec, blk: found.blk });
          return;
        }
        if (selectedTarget?.blkUid !== bu) {
          activeSectionUid = su;
          selectedTarget = { type: "block", secUid: su, blkUid: bu };
          renderAll();
        }
      });
    });

    container.querySelectorAll("[data-te-ptext]").forEach((ta) => {
      const bu = ta.dataset.tePtext;
      const su = ta.dataset.tePsec;
      ta.addEventListener("focus", () => {
        lastFocusedEl = ta;
        activeSectionUid = su;
        const found = findSectionAndBlock(bu);
        if (copiedFormat && found.blk) {
          applyFormatPainterToTarget({ kind: "block", sec: found.sec, blk: found.blk });
          return;
        }
        if (selectedTarget?.type !== "block" || selectedTarget.blkUid !== bu) {
          selectedTarget = { type: "block", secUid: su, blkUid: bu };
          const pos = ta.selectionStart;
          renderAll();
          requestAnimationFrame(() => {
            const nextTa = container.querySelector(`[data-te-ptext="${bu}"]`);
            if (nextTa) {
              nextTa.focus();
              lastFocusedEl = nextTa;
              try {
                nextTa.setSelectionRange(pos, pos);
              } catch {}
            }
          });
        }
      });

      ta.addEventListener("keydown", (e) => {
        if (e.key === "Tab" && (ta.selectionStart === 0 || e.shiftKey)) {
          e.preventDefault();
          const { blk } = findSectionAndBlock(bu);
          if (!blk) return;
          captureBeforeDiscreteAction();
          blk.indent = e.shiftKey ? Math.max(0, Number(blk.indent || 0) - 1) : Math.min(3, Number(blk.indent || 0) + 1);
          markDirty(true);
          renderAll();
          focusFieldBySelector(`[data-te-ptext="${bu}"]`);
        }
      });

      ta.addEventListener("input", () => {
        captureTypingChange();
        const { blk } = findSectionAndBlock(bu);
        if (!blk) return;
        blk.text = ta.value;
        autoSizeTextarea(ta);
        markDirty(true);
        const wrap = container.querySelector(`[data-te-pprev-wrap="${bu}"]`);
        const pv = container.querySelector(`[data-te-pprev="${bu}"]`);
        if (pv && wrap) {
          pv.innerHTML = formatBioHtml(blk.text || "");
          const kind = inferBlockKind(blk);
          const show = Boolean(blk.text && (hasFormulaSyntax(blk.text) || kind === "formula"));
          wrap.style.display = show ? "" : "none";
        }
      });
    });

    // Block floating toolbar actions
    container.querySelectorAll("[data-te-blk-convert]").forEach((selEl) => {
      selEl.addEventListener("change", () => {
        const bu = selEl.dataset.teBlkConvert;
        const { blk } = findSectionAndBlock(bu);
        if (!blk || blk.type !== "paragraph") return;
        captureBeforeDiscreteAction();
        const nk = selEl.value;
        blk.block_kind = nk;
        if (nk === "bullet" && !/^[-–+•]\s*/.test(blk.text || "")) blk.text = `- ${blk.text || ""}`;
        else if (nk !== "bullet" && /^[-–+•]\s*/.test(blk.text || "")) blk.text = String(blk.text || "").replace(/^[-–+•]\s*/, "");
        if (nk === "h1" || nk === "h2" || nk === "h3") blk.is_bold = true;
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-biomath]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const bu = btn.dataset.teBlkBiomath;
        const blkEl = container.querySelector(`[data-te-blk="${bu}"]`);
        let field =
          lastFocusedEl && blkEl && blkEl.contains(lastFocusedEl)
            ? lastFocusedEl
            : blkEl?.querySelector(
                `[data-te-ptext="${bu}"], [data-te-img-caption="${bu}"], textarea, input[type="text"]`
              );
        if (field) {
          lastFocusedEl = field;
          if (document.activeElement !== field) field.focus();
        }
        openBioMathNear(field || btn);
      });
    });

    container.querySelectorAll("[data-te-blk-collapse]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.teBlkCollapse);
        if (!blk) return;
        blk._collapsed = !blk._collapsed;
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-indent]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.teBlkIndent);
        if (!blk) return;
        captureBeforeDiscreteAction();
        const delta = Number(btn.dataset.delta || 0);
        blk.indent = Math.max(0, Math.min(3, Number(blk.indent || 0) + delta));
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { sec, bi } = findSectionAndBlock(btn.dataset.teBlkMove);
        if (!sec || bi < 0) return;
        const target = bi + Number(btn.dataset.dir);
        if (target < 0 || target >= sec.blocks.length) return;
        captureBeforeDiscreteAction();
        const [item] = sec.blocks.splice(bi, 1);
        sec.blocks.splice(target, 0, item);
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-dup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { sec, blk, bi } = findSectionAndBlock(btn.dataset.teBlkDup);
        if (!sec || !blk || blk._locked) return;
        captureBeforeDiscreteAction();
        const copy = JSON.parse(JSON.stringify(blk));
        copy._uid = nextUid(blk.type === "image" ? "img" : blk.type === "table" ? "tbl" : "p");
        if (copy.interactive?.id) {
          copy.interactive.id = `${copy.interactive.id}-${Date.now().toString(36).slice(-4)}`;
        }
        sec.blocks.splice(bi + 1, 0, copy);
        selectedTarget = { type: "block", secUid: sec._uid, blkUid: copy._uid };
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { sec, blk, bi } = findSectionAndBlock(btn.dataset.teBlkDel);
        if (!sec || bi < 0 || blk?._locked) return;
        const hasInteractiveData = Boolean(blk.interactive || blk._extra?.exercise || blk._extra?.exercise_group);
        if (hasInteractiveData && !window.confirm("Khối này đang chứa bài tập / bảng tương tác có đáp án chấm điểm tự động. Bạn có chắc chắn muốn xoá không?")) {
          return;
        }
        captureBeforeDiscreteAction();
        sec.blocks.splice(bi, 1);
        if (selectedTarget?.blkUid === blk._uid) selectedTarget = { type: "section", secUid: sec._uid };
        markDirty(true);
        renderAll();
      });
    });

    // ---- DRAG & DROP (KÉO THẢ KHỐI & ĐỀ MỤC) ----
    const clearDropMarkers = () => {
      container.querySelectorAll(".is-drop-before, .is-drop-after, .is-dragging").forEach((el) => {
        el.classList.remove("is-drop-before", "is-drop-after", "is-dragging");
      });
    };

    container.querySelectorAll("[data-te-drag-blk]").forEach((handle) => {
      handle.addEventListener("dragstart", (e) => {
        dndPayload = { kind: "block", secUid: handle.dataset.teDragSec, blkUid: handle.dataset.teDragBlk };
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData("text/plain", dndPayload.blkUid);
        } catch {}
        handle.closest("[data-te-blk]")?.classList.add("is-dragging");
      });
      handle.addEventListener("dragend", () => {
        dndPayload = null;
        clearDropMarkers();
      });
    });

    container.querySelectorAll("[data-te-drag-sec-only]").forEach((handle) => {
      handle.addEventListener("dragstart", (e) => {
        dndPayload = { kind: "section", secUid: handle.dataset.teDragSecOnly };
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData("text/plain", dndPayload.secUid);
        } catch {}
        handle.closest("[data-te-sec]")?.classList.add("is-dragging");
      });
      handle.addEventListener("dragend", () => {
        dndPayload = null;
        clearDropMarkers();
      });
    });

    container.querySelectorAll("[data-te-blk]").forEach((blkEl) => {
      blkEl.addEventListener("dragover", (e) => {
        if (!dndPayload || dndPayload.kind !== "block") return;
        if (dndPayload.blkUid === blkEl.dataset.teBlk) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const rect = blkEl.getBoundingClientRect();
        const isTop = e.clientY < rect.top + rect.height / 2;
        blkEl.classList.toggle("is-drop-before", isTop);
        blkEl.classList.toggle("is-drop-after", !isTop);
      });
      blkEl.addEventListener("dragleave", () => {
        blkEl.classList.remove("is-drop-before", "is-drop-after");
      });
      blkEl.addEventListener("drop", (e) => {
        if (!dndPayload || dndPayload.kind !== "block") return;
        e.preventDefault();
        e.stopPropagation();
        const targetBlkUid = blkEl.dataset.teBlk;
        if (dndPayload.blkUid === targetBlkUid) return;
        const rect = blkEl.getBoundingClientRect();
        const putBefore = e.clientY < rect.top + rect.height / 2;
        const srcFound = findSectionAndBlock(dndPayload.blkUid);
        const dstFound = findSectionAndBlock(targetBlkUid);
        if (!srcFound.sec || !dstFound.sec) return;
        captureBeforeDiscreteAction();
        const [moved] = srcFound.sec.blocks.splice(srcFound.bi, 1);
        let dstIdx = dstFound.sec.blocks.findIndex((b) => b._uid === targetBlkUid);
        if (dstIdx < 0) dstIdx = dstFound.sec.blocks.length;
        else if (!putBefore) dstIdx += 1;
        dstFound.sec.blocks.splice(dstIdx, 0, moved);
        selectedTarget = { type: "block", secUid: dstFound.sec._uid, blkUid: moved._uid };
        activeSectionUid = dstFound.sec._uid;
        dndPayload = null;
        clearDropMarkers();
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-dropzone-sec]").forEach((dz) => {
      dz.addEventListener("dragover", (e) => {
        if (!dndPayload || dndPayload.kind !== "block") return;
        e.preventDefault();
      });
      dz.addEventListener("drop", (e) => {
        if (!dndPayload || dndPayload.kind !== "block") return;
        e.preventDefault();
        const dstSec = findSectionByUid(dz.dataset.teDropzoneSec);
        const srcFound = findSectionAndBlock(dndPayload.blkUid);
        if (!dstSec || !srcFound.sec) return;
        captureBeforeDiscreteAction();
        const [moved] = srcFound.sec.blocks.splice(srcFound.bi, 1);
        dstSec.blocks.push(moved);
        selectedTarget = { type: "block", secUid: dstSec._uid, blkUid: moved._uid };
        activeSectionUid = dstSec._uid;
        dndPayload = null;
        clearDropMarkers();
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-sec]").forEach((secEl) => {
      secEl.addEventListener("dragover", (e) => {
        if (!dndPayload || dndPayload.kind !== "section") return;
        if (dndPayload.secUid === secEl.dataset.teSec) return;
        e.preventDefault();
        const rect = secEl.getBoundingClientRect();
        const isTop = e.clientY < rect.top + rect.height / 2;
        secEl.classList.toggle("is-drop-before", isTop);
        secEl.classList.toggle("is-drop-after", !isTop);
      });
      secEl.addEventListener("dragleave", () => {
        secEl.classList.remove("is-drop-before", "is-drop-after");
      });
      secEl.addEventListener("drop", (e) => {
        if (!dndPayload || dndPayload.kind !== "section") return;
        e.preventDefault();
        const dstUid = secEl.dataset.teSec;
        if (dndPayload.secUid === dstUid) return;
        const rect = secEl.getBoundingClientRect();
        const putBefore = e.clientY < rect.top + rect.height / 2;
        const srcIdx = draft.sections.findIndex((s) => s._uid === dndPayload.secUid);
        if (srcIdx < 0) return;
        captureBeforeDiscreteAction();
        const [moved] = draft.sections.splice(srcIdx, 1);
        let dstIdx = draft.sections.findIndex((s) => s._uid === dstUid);
        if (dstIdx < 0) dstIdx = draft.sections.length;
        else if (!putBefore) dstIdx += 1;
        draft.sections.splice(dstIdx, 0, moved);
        activeSectionUid = moved._uid;
        dndPayload = null;
        clearDropMarkers();
        markDirty(true);
        renderAll();
      });
    });

    // ---- TABLE CREATOR ----
    container.querySelectorAll("[data-te-toggle-tbl-creator]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = findSectionByUid(btn.dataset.teToggleTblCreator);
        if (!sec) return;
        sec._tblCreatorOpen = !sec._tblCreatorOpen;
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-new-tbl-rows]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const sec = findSectionByUid(inp.dataset.teNewTblRows);
        if (sec) sec._tblRows = Math.max(2, Math.min(30, Number(inp.value) || 3));
      });
    });
    container.querySelectorAll("[data-te-new-tbl-cols]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const sec = findSectionByUid(inp.dataset.teNewTblCols);
        if (sec) sec._tblCols = Math.max(2, Math.min(12, Number(inp.value) || 3));
      });
    });
    container.querySelectorAll("[data-te-create-tbl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = findSectionByUid(btn.dataset.teCreateTbl);
        if (!sec) return;
        captureBeforeDiscreteAction();
        const rCnt = Math.max(2, Math.min(30, Number(sec._tblRows) || 3));
        const cCnt = Math.max(2, Math.min(12, Number(sec._tblCols) || 3));
        const rows = [];
        for (let r = 0; r < rCnt; r++) {
          const row = [];
          for (let c = 0; c < cCnt; c++) row.push(r === 0 ? `Cột ${c + 1}` : "");
          rows.push(row);
        }
        const tbl = {
          _uid: nextUid("tbl"),
          _locked: false,
          _collapsed: false,
          type: "table",
          indent: 0,
          rows,
          merges: [],
          _origImages: null,
          _previewOpen: false,
          _pasteOpen: false,
        };
        sec.blocks.push(tbl);
        sec._tblCreatorOpen = false;
        sec._tblPasteOpen = false;
        selectedTarget = { type: "block", secUid: sec._uid, blkUid: tbl._uid };
        markDirty(true);
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-toggle-new-tbl-paste]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = findSectionByUid(btn.dataset.teToggleNewTblPaste);
        if (!sec) return;
        sec._tblPasteOpen = !sec._tblPasteOpen;
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-apply-new-tbl-paste]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = findSectionByUid(btn.dataset.teApplyNewTblPaste);
        if (!sec) return;
        const raw = container.querySelector(`[data-te-new-tbl-paste-ta="${sec._uid}"]`)?.value || "";
        const norm = parsePastedTableText(raw);
        if (!norm) {
          showToast("Không nhận diện được dữ liệu bảng hợp lệ.", "error");
          return;
        }
        captureBeforeDiscreteAction();
        const tbl = {
          _uid: nextUid("tbl"),
          _locked: false,
          _collapsed: false,
          type: "table",
          indent: 0,
          rows: norm,
          merges: [],
          _origImages: null,
          _previewOpen: false,
          _pasteOpen: false,
        };
        sec.blocks.push(tbl);
        sec._tblCreatorOpen = false;
        sec._tblPasteOpen = false;
        selectedTarget = { type: "block", secUid: sec._uid, blkUid: tbl._uid };
        markDirty(true);
        showToast(`Đã tạo bảng ${norm.length} dòng × ${norm[0].length} cột!`, "success");
        renderAll();
      });
    });

    // ---- IMAGE CONTROLS ----
    container.querySelectorAll("[data-te-img-file]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (file) uploadAndAttachImage(file, inp.dataset.teImgFile);
        e.target.value = "";
      });
    });
    container.querySelectorAll("[data-te-img-url-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.teImgUrlToggle);
        if (!blk) return;
        blk._urlOpen = !blk._urlOpen;
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-img-url]").forEach((inp) => {
      inp.addEventListener("focus", () => { lastFocusedEl = inp; });
      inp.addEventListener("change", () => {
        const { blk } = findSectionAndBlock(inp.dataset.teImgUrl);
        if (!blk) return;
        captureBeforeDiscreteAction();
        blk.src = inp.value.trim();
        markDirty(true);
        renderAll();
      });
      inp.addEventListener("input", () => {
        const { blk } = findSectionAndBlock(inp.dataset.teImgUrl);
        if (blk) {
          blk.src = inp.value.trim();
          markDirty(true);
        }
      });
    });
    container.querySelectorAll("[data-te-img-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.teImgPreset);
        if (!blk) return;
        captureBeforeDiscreteAction();
        const rawW = btn.dataset.w;
        blk.width = rawW === "" ? null : Math.max(140, Math.min(840, Number(rawW) || 420));
        if (blk.width === null) blk.align = null;
        markDirty(true);
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-img-slider]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const uid = slider.dataset.teImgSlider;
        const { blk } = findSectionAndBlock(uid);
        if (!blk) return;
        const w = Math.max(140, Math.min(840, Number(slider.value) || 420));
        blk.width = w;
        if (!blk.align) blk.align = "center";
        markDirty(true);
        const readout = container.querySelector(`[data-te-img-readout="${uid}"]`);
        if (readout) readout.textContent = `${w} px`;
        const fig = container.querySelector(`[data-te-img-fig="${uid}"]`);
        if (fig) {
          fig.style.width = `${w}px`;
          const im = fig.querySelector("img");
          if (im) im.style.maxHeight = "none";
        }
        container.querySelectorAll(`[data-te-img-preset="${uid}"]`).forEach((pb) => {
          pb.classList.toggle("active", pb.dataset.w !== "" && Number(pb.dataset.w) === w);
        });
      });
    });
    container.querySelectorAll("[data-te-img-align]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.teImgAlign);
        if (!blk) return;
        captureBeforeDiscreteAction();
        blk.align = btn.dataset.align || "center";
        if (!blk.width) blk.width = 480;
        markDirty(true);
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-img-caption]").forEach((inp) => {
      inp.addEventListener("focus", () => { lastFocusedEl = inp; });
      inp.addEventListener("input", () => {
        captureTypingChange();
        const uid = inp.dataset.teImgCaption;
        const { blk } = findSectionAndBlock(uid);
        if (!blk) return;
        blk.caption = inp.value;
        markDirty(true);
        const capPrev = container.querySelector(`[data-te-img-cap-prev="${uid}"]`);
        if (capPrev) {
          capPrev.style.display = blk.caption.trim() ? "" : "none";
          capPrev.innerHTML = formatBioHtml(blk.caption || "");
        }
      });
    });

    // ---- TABLE CELL & MERGE CONTROLS ----
    container.querySelectorAll("[data-te-cell]").forEach((inp) => {
      inp.addEventListener("focus", () => { lastFocusedEl = inp; });
      inp.addEventListener("input", () => {
        captureTypingChange();
        if (inp.tagName === "TEXTAREA") autoSizeTextarea(inp);
        const parts = inp.dataset.teCell.split(":");
        const cIdx = Number(parts.pop());
        const rIdx = Number(parts.pop());
        const uid = parts.join(":");
        const { blk } = findSectionAndBlock(uid);
        if (blk && blk.rows?.[rIdx]) {
          blk.rows[rIdx][cIdx] = inp.value;
          markDirty(true);
        }
      });
    });

    // Căn lề nội dung bảng thường (cho các ô đang chọn hoặc toàn bảng)
    container.querySelectorAll("[data-te-tbl-align]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [uid, alignVal] = btn.dataset.teTblAlign.split(":");
        const { blk } = findSectionAndBlock(uid);
        if (!blk || blk.type !== "table") return;
        captureBeforeDiscreteAction();
        const rect = getNormalizedRect(uid, blk.rows || []);
        if (rect) {
          blk.cell_aligns = blk.cell_aligns && typeof blk.cell_aligns === "object" ? blk.cell_aligns : {};
          for (let rr = rect.r1; rr <= rect.r2; rr++) {
            for (let cc = rect.c1; cc <= rect.c2; cc++) {
              blk.cell_aligns[`${rr}:${cc}`] = alignVal;
            }
          }
        } else {
          blk.text_align = alignVal === "left" ? "" : alignVal;
          blk.col_aligns = [];
          blk.cell_aligns = {};
        }
        markDirty(true);
        renderAll();
      });
    });

    // Căn lề riêng từng cột cho bảng thường (xoay vòng Trái -> Giữa -> Phải -> Đều)
    container.querySelectorAll("[data-te-tbl-col-align]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const [uid, ciS] = btn.dataset.teTblColAlign.split(":");
        const ci = Number(ciS);
        const { blk } = findSectionAndBlock(uid);
        if (!blk || blk.type !== "table") return;
        captureBeforeDiscreteAction();
        const order = ["left", "center", "right", "justify"];
        const cur = resolveCellAlign(blk, -1, ci, "left");
        const next = order[(order.indexOf(cur) + 1) % order.length];
        if (!Array.isArray(blk.col_aligns)) blk.col_aligns = [];
        while (blk.col_aligns.length <= ci) blk.col_aligns.push("");
        blk.col_aligns[ci] = next;
        // Gỡ cell_aligns cũ của cột này để căn lề cột mới có hiệu lực đồng nhất
        if (blk.cell_aligns && typeof blk.cell_aligns === "object") {
          Object.keys(blk.cell_aligns).forEach((k) => {
            if (Number(k.split(":")[1]) === ci) delete blk.cell_aligns[k];
          });
        }
        markDirty(true);
        renderAll();
      });
    });

    const paintSelectionLive = (uid) => {
      const { blk } = findSectionAndBlock(uid);
      if (!blk) return;
      const gridEl = container.querySelector(`[data-te-grid="${CSS.escape(uid)}"]`);
      if (!gridEl) return;
      const rect = getNormalizedRect(uid, blk.rows || []);
      const { masterMap } = buildTableMergeLookup(blk.rows || [], blk.merges || []);
      gridEl.querySelectorAll("[data-te-td]").forEach((td) => {
        const r = Number(td.dataset.teR);
        const c = Number(td.dataset.teC);
        const m = masterMap.get(`${r}:${c}`);
        const rs = m ? m.rs : 1;
        const cs = m ? m.cs : 1;
        const isSel = Boolean(
          rect && !(r + rs - 1 < rect.r1 || r > rect.r2 || c + cs - 1 < rect.c1 || c > rect.c2)
        );
        td.classList.toggle("is-merge-sel", isSel);
      });
    };

    container.querySelectorAll("[data-te-td]").forEach((td) => {
      const uid = td.dataset.teTbl;
      const ri = Number(td.dataset.teR);
      const ci = Number(td.dataset.teC);
      td.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        if (tblPickMode[uid]) {
          ev.preventDefault();
          const anc = tblPickAnchor[uid];
          if (!anc) {
            tblPickAnchor[uid] = { r: ri, c: ci };
            tblSelections[uid] = { r1: ri, c1: ci, r2: ri, c2: ci };
          } else {
            tblSelections[uid] = { r1: anc.r, c1: anc.c, r2: ri, c2: ci };
            tblPickAnchor[uid] = null;
            tblPickMode[uid] = false;
          }
          renderAll();
          return;
        }
        if (ev.shiftKey && tblSelections[uid]) {
          ev.preventDefault();
          tblSelections[uid] = { r1: tblSelections[uid].r1, c1: tblSelections[uid].c1, r2: ri, c2: ci };
          renderAll();
          return;
        }
        dragSelState = { uid, anchorR: ri, anchorC: ci, moved: false };
        tblSelections[uid] = { r1: ri, c1: ci, r2: ri, c2: ci };
        paintSelectionLive(uid);
      });
      td.addEventListener("mouseenter", () => {
        if (!dragSelState || dragSelState.uid !== uid) return;
        if (ri !== dragSelState.anchorR || ci !== dragSelState.anchorC) {
          dragSelState.moved = true;
          try {
            window.getSelection?.()?.removeAllRanges?.();
          } catch {}
        }
        tblSelections[uid] = { r1: dragSelState.anchorR, c1: dragSelState.anchorC, r2: ri, c2: ci };
        paintSelectionLive(uid);
      });
    });

    container.querySelectorAll("[data-te-tbl-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.teTblAct;
        const uid = btn.dataset.teTbl;
        const { blk } = findSectionAndBlock(uid);
        if (!blk || blk.type !== "table") return;
        if (!Array.isArray(blk.merges)) blk.merges = [];
        const rows = blk.rows;
        const cols = Math.max(1, ...rows.map((r) => r.length));

        if (act === "toggle-pick") {
          tblPickMode[uid] = !tblPickMode[uid];
          tblPickAnchor[uid] = null;
          if (!tblPickMode[uid]) delete tblSelections[uid];
          renderAll();
          return;
        }
        if (act === "toggle-preview") {
          blk._previewOpen = !blk._previewOpen;
          renderAll();
          return;
        }
        if (act === "toggle-paste") {
          blk._pasteOpen = !blk._pasteOpen;
          renderAll();
          return;
        }
        if (act === "enable-interactive") {
          captureBeforeDiscreteAction();
          blk.interactive = {
            id: `itbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            mode: "fill",
            header_rows: 1,
            title: "",
            answers: {},
          };
          blk._itblSearch = "";
          markDirty(true);
          showToast("🎯 Đã bật chế độ Bảng tương tác có đáp án! Bấm '+ Đặt ô đáp án' ở ô muốn học sinh điền.", "success");
          renderAll();
          return;
        }
        if (act === "apply-paste") {
          const raw = container.querySelector(`[data-te-tbl-paste-ta="${uid}"]`)?.value || "";
          const norm = parsePastedTableText(raw);
          if (!norm) {
            showToast("Không nhận diện được dữ liệu bảng hợp lệ.", "error");
            return;
          }
          captureBeforeDiscreteAction();
          blk.rows = norm;
          blk.merges = [];
          blk._pasteOpen = false;
          sanitizeMergesAfterResize(blk);
          markDirty(true);
          showToast(`Đã cập nhật bảng (${norm.length}×${norm[0].length})!`, "success");
          renderAll();
          return;
        }
        if (act === "merge-cells") {
          const rect = getNormalizedRect(uid, rows);
          if (!rect || rect.cellCount < 2) {
            showToast("Hãy chọn ít nhất 2 ô liền kề để gộp.", "info");
            return;
          }
          captureBeforeDiscreteAction();
          const parts = [];
          for (let rr = rect.r1; rr <= rect.r2; rr++) {
            for (let cc = rect.c1; cc <= rect.c2; cc++) {
              const v = String(rows[rr]?.[cc] ?? "").trim();
              if (v) parts.push(v);
              if ((rr !== rect.r1 || cc !== rect.c1) && rows[rr]) rows[rr][cc] = "";
            }
          }
          rows[rect.r1][rect.c1] = parts.join(" ");
          blk.merges = blk.merges.filter(
            (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
          );
          blk.merges.push({ r: rect.r1, c: rect.c1, rs: rect.r2 - rect.r1 + 1, cs: rect.c2 - rect.c1 + 1 });
          tblPickMode[uid] = false;
          tblPickAnchor[uid] = null;
          markDirty(true);
          showToast(`Đã gộp ${rect.cellCount} ô!`, "success");
          renderAll();
          return;
        }
        if (act === "unmerge-cells") {
          const rect = getNormalizedRect(uid, rows);
          if (!rect) return;
          captureBeforeDiscreteAction();
          const before = blk.merges.length;
          blk.merges = blk.merges.filter(
            (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
          );
          if (blk.merges.length < before) {
            delete tblSelections[uid];
            markDirty(true);
            showToast("Đã tách ô!", "success");
            renderAll();
          }
          return;
        }
        captureBeforeDiscreteAction();
        if (act === "add-row") {
          if (rows.length >= 30) return showToast("Mỗi bảng hỗ trợ tối đa 30 dòng.", "error");
          rows.push(Array(cols).fill(""));
        } else if (act === "del-row" && rows.length > 2) {
          rows.pop();
          sanitizeMergesAfterResize(blk);
        } else if (act === "add-col") {
          if (cols >= 12) return showToast("Mỗi bảng hỗ trợ tối đa 12 cột.", "error");
          rows.forEach((r, ri) => r.push(ri === 0 ? `Cột ${cols + 1}` : ""));
        } else if (act === "del-col" && cols > 2) {
          rows.forEach((r) => r.pop());
          sanitizeMergesAfterResize(blk);
        }
        markDirty(true);
        renderAll();
      });
    });

    // ---- SỰ KIỆN TRÌNH CHỈNH SỬA BẢNG TƯƠNG TÁC & ĐÁP ÁN BÀI TẬP ----
    const interactiveEditorCtx = {
      findSectionAndBlock,
      captureBeforeDiscreteAction,
      captureTypingChange,
      markDirty,
      renderAll,
      setLastFocusedEl: (el) => {
        lastFocusedEl = el;
      },
      showToast,
    };
    bindInteractiveTableEditorEvents(container, interactiveEditorCtx);
    bindParagraphExerciseEditorEvents(container, interactiveEditorCtx);
  };

  // ================== GLOBAL LISTENERS (PHÍM TẮT, CLICK NGOÀI POPOVER, PASTE ẢNH, MOUSEUP) ==================
  document.addEventListener(
    "click",
    (e) => {
      if (!container.isConnected) {
        abortCtrl.abort();
        return;
      }
      if (openPopover && !e.target.closest("#te-active-popover") && !e.target.closest("[data-te-open-color]") && !e.target.closest("[data-te-open-add-menu]")) {
        openPopover = null;
        renderAll();
      }
    },
    { signal }
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (!container.isConnected) {
        abortCtrl.abort();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (e.altKey && !mod && e.key.toLowerCase() === "g" && !previewMode) {
        e.preventDefault();
        if (showGenoTool && isFloatingBioMathOpen()) {
          closeFloatingBioMathPalette();
        } else {
          openBioMathNear(resolveActiveTargetField());
        }
        return;
      }
      if (e.key === "Escape") {
        if (openPopover || copiedFormat) {
          openPopover = null;
          copiedFormat = null;
          renderAll();
        }
        return;
      }
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        performSave(false);
      } else if (k === "z" && !e.shiftKey) {
        const inEditor = container.contains(document.activeElement) || document.activeElement === document.body;
        if (inEditor && (undoStack.length > 0 || pendingBeforeTypingSnap)) {
          e.preventDefault();
          performUndo();
        }
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        const inEditor = container.contains(document.activeElement) || document.activeElement === document.body;
        if (inEditor && redoStack.length > 0) {
          e.preventDefault();
          performRedo();
        }
      } else if (k === "b" && container.contains(document.activeElement)) {
        e.preventDefault();
        applyRibbonMutation(({ kind, sec, blk }) => {
          if (kind === "section" && sec) {
            sec.sec_style = sec.sec_style || {};
            sec.sec_style.bold = sec.sec_style.bold === false ? true : false;
          } else if (kind === "block" && blk) {
            blk.is_bold = !blk.is_bold;
          }
        });
      } else if (k === "i" && container.contains(document.activeElement)) {
        e.preventDefault();
        applyRibbonMutation(({ blk }) => {
          if (!blk) return;
          blk.style = blk.style || {};
          blk.style.italic = !blk.style.italic;
        });
      } else if (k === "u" && container.contains(document.activeElement)) {
        e.preventDefault();
        applyRibbonMutation(({ blk }) => {
          if (!blk) return;
          blk.style = blk.style || {};
          blk.style.underline = !blk.style.underline;
        });
      }
    },
    { signal }
  );

  document.addEventListener(
    "mouseup",
    () => {
      if (!container.isConnected) {
        abortCtrl.abort();
        return;
      }
      if (!dragSelState) return;
      const stDrag = dragSelState;
      dragSelState = null;
      if (stDrag.moved) {
        renderAll();
      } else {
        const uid = stDrag.uid;
        const { blk } = findSectionAndBlock(uid);
        if (!blk) return;
        const rect = getNormalizedRect(uid, blk.rows || []);
        const merges = blk.merges || [];
        const hitMerged =
          rect &&
          merges.some((m) => !(m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2));
        const cardEl = container.querySelector(`[data-te-grid="${CSS.escape(uid)}"]`)?.closest(".qe-tbl-card");
        const unmergeBtn = cardEl?.querySelector(`[data-te-tbl-act="unmerge-cells"]`);
        const mergeBtn = cardEl?.querySelector(`[data-te-tbl-act="merge-cells"]`);
        if (unmergeBtn) unmergeBtn.disabled = !hitMerged;
        if (mergeBtn) {
          mergeBtn.disabled = true;
          mergeBtn.classList.remove("btn-primary");
          mergeBtn.classList.add("btn-secondary");
        }
        const hintEl = cardEl?.querySelector(".qe-tbl-merge-hint");
        if (hintEl && rect) {
          hintEl.textContent = `Đang chọn: Dòng ${rect.r1 + 1}${rect.r2 > rect.r1 ? `–${rect.r2 + 1}` : ""}, Cột ${rect.c1 + 1}${rect.c2 > rect.c1 ? `–${rect.c2 + 1}` : ""} (${rect.cellCount} ô)`;
        }
      }
    },
    { signal }
  );

  document.addEventListener(
    "paste",
    (e) => {
      if (!container.isConnected) {
        abortCtrl.abort();
        return;
      }
      if (previewMode || uploadingBlockUid) return;
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find((it) => it.type && it.type.startsWith("image/"));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      e.preventDefault();
      const targetImgCard =
        lastFocusedEl && container.contains(lastFocusedEl)
          ? lastFocusedEl.closest("[data-te-blk]")?.dataset?.teBlk || ""
          : "";
      uploadAndAttachImage(file, targetImgCard);
    },
    { signal }
  );

  renderAll();

  if (initialSectionIdx !== null && draft.sections[initialSectionIdx]) {
    requestAnimationFrame(() => {
      const secEl = container.querySelector(`[data-te-sec-idx="${initialSectionIdx}"]`);
      if (secEl) {
        secEl.scrollIntoView({ behavior: "smooth", block: "start" });
        const headingInp = secEl.querySelector("[data-te-sec-heading]");
        if (headingInp) lastFocusedEl = headingInp;
      }
    });
  }

  return () => {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    if (typingHistoryTimer) clearTimeout(typingHistoryTimer);
    closeFloatingBioMathPalette(true);
    abortCtrl.abort();
  };
}

export function mountKnowledgeUnitEditor(container, opts = {}) {
  return mountInlineTheoryEditor(container, { ...opts, mode: "knowledge" });
}
