// Trình biên soạn Lý thuyết trực tiếp tại giao diện Lý thuyết (dành cho Quản trị viên)
// Tích hợp:
// - Thanh công cụ chèn ký tự đặc biệt & kiểu gene môn Sinh (tương đồng Thi thử Tốt nghiệp)
// - Trình tạo & chỉnh sửa Bảng dữ liệu + Gộp/Tách ô + Dán từ Excel/Word (tương đồng Hệ thống ôn tập)
// - Chèn hình ảnh (tải từ máy / Ctrl+V / URL), chỉnh kích thước, căn lề (trái/giữa/phải) & chú thích ảnh
// - Thêm / sửa / sắp xếp đề mục và nội dung với kiểu chữ & màu sắc đồng bộ hoàn toàn giao diện Lý thuyết
// - Bảo toàn 100% các khối bài tập/bảng tương tác sẵn có và dữ liệu các bài học khác

import { api, clientCache, withBase } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";
import {
  buildTableMergeLookup,
  renderDocumentBlocksInteractive,
} from "./interactive_blocks.js?v=20261208-v46";
import { standardizeGenotypeText } from "./mock_exam.js?v=20261211-v48";

const GENOTYPE_GROUPS = {
  linked: {
    label: "Liên kết & Hoán vị gene",
    chips: [
      "AB/ab",
      "Ab/aB",
      "AB/AB",
      "ab/ab",
      "BV/bv",
      "Bv/bV",
      "ABD/abd",
      "De/dE",
      "AB/ab × ab/ab",
      "Ab/aB × ab/ab",
      "f = 20%",
    ],
  },
  sex: {
    label: "Liên kết giới tính (X, Y)",
    chips: [
      "X^AX^A",
      "X^AX^a",
      "X^aX^a",
      "X^AY",
      "X^aY",
      "X^AY^a",
      "X^aY^a",
      "X^{DE}X^{de}",
      "X^{De}X^{dE}",
      "X^{DE}Y",
      "X^{de}Y",
      "X^AX^a × X^AY",
    ],
  },
  multi: {
    label: "Gene đa allele (ABO...)",
    chips: [
      "I^AI^A",
      "I^AI^O",
      "I^BI^B",
      "I^BI^O",
      "I^AI^B",
      "I^OI^O",
      "A_1 > A_2 > A_3 > A_4",
      "A_1A_2",
      "A_2A_3",
      "C^RC^W",
      "C^h",
    ],
  },
  symbols: {
    label: "Phép lai & Ký hiệu",
    chips: [
      "P:",
      "F_1:",
      "F_2:",
      "G_P:",
      "×",
      "→",
      "↔",
      "A-B-",
      "A-bb",
      "aaB-",
      "aabb",
      "2n",
      "2n + 1",
      "2n - 1",
      "3n",
      "4n",
      "5' → 3'",
      "3' → 5'",
    ],
  },
  biochem: {
    label: "Hóa sinh & Công thức",
    chips: [
      "-PO4",
      "C5H10O4",
      "C5H10O5",
      "C6H12O6",
      "H2O",
      "CO2",
      "O2",
      "NH3",
      "ATP",
      "15N",
      "14N",
      "32P",
      "35S",
      "°C",
      "μm",
      "Å",
      "±",
      "≤",
      "≥",
      "≠",
      "α",
      "β",
      "γ",
      "Δ",
    ],
  },
};

const IMG_SIZE_PRESETS = [
  { label: "Nhỏ (260px)", w: 260 },
  { label: "Vừa (420px)", w: 420 },
  { label: "Lớn (600px)", w: 600 },
  { label: "Rộng (760px)", w: 760 },
  { label: "Mặc định", w: null },
];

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
  if (b.interactive || b.exercise || b.exercise_group || b.hidden_by_group) return true;
  const t = String(b.type || "paragraph").toLowerCase();
  if (t === "image" || t === "table" || isTextBlock(b)) return false;
  return true;
}

function getParagraphStyleKind(blk) {
  if (blk.is_bold) return "bold";
  if (/^[-–+•]\s*/.test(blk.text || "")) return "bullet";
  return "normal";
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
            type: "paragraph",
            text: /^[-–+•]\s*/.test(t) ? t : t ? `- ${t}` : "",
            is_bold: false,
          };
        });

    const blocks = rawBlocks.map((b) => {
      if (isLockedTheoryBlock(b)) {
        return {
          _uid: nextUid("blk"),
          _locked: true,
          _raw: JSON.parse(JSON.stringify(b)),
        };
      }
      const bType = String(b.type || "paragraph").toLowerCase();
      if (bType === "image") {
        return {
          _uid: nextUid("img"),
          _locked: false,
          type: "image",
          src: String(b.src || ""),
          caption: String(b.caption || ""),
          width: b.width !== undefined && b.width !== null && Number(b.width) > 0 ? Number(b.width) : null,
          align: b.align === "left" || b.align === "center" || b.align === "right" ? b.align : null,
          _urlOpen: false,
        };
      }
      if (bType === "table") {
        const rows = Array.isArray(b.rows) && b.rows.length
          ? b.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]))
          : [["Cột 1", "Cột 2"], ["", ""]];
        const maxCols = Math.max(1, ...rows.map((r) => r.length));
        const normRows = rows.map((r) => {
          const pad = [...r];
          while (pad.length < maxCols) pad.push("");
          return pad;
        });
        return {
          _uid: nextUid("tbl"),
          _locked: false,
          type: "table",
          rows: normRows,
          merges: Array.isArray(b.merges) ? b.merges.map((m) => ({ ...m })) : [],
          _origImages: Array.isArray(b.images) ? [...b.images] : null,
          _previewOpen: false,
          _pasteOpen: false,
        };
      }
      const blkExtra = {};
      Object.keys(b).forEach((k) => {
        if (k !== "type" && k !== "text" && k !== "is_bold") {
          blkExtra[k] = b[k];
        }
      });
      return {
        _uid: nextUid("p"),
        _locked: false,
        _origType: b.type || "text",
        _extra: blkExtra,
        type: "paragraph",
        text: String(b.text || ""),
        is_bold: Boolean(b.is_bold),
      };
    });

    const secExtra = {};
    Object.keys(sec).forEach((k) => {
      if (k !== "heading" && k !== "blocks" && k !== "points") {
        secExtra[k] = sec[k];
      }
    });

    return {
      _uid: nextUid("sec"),
      _extra: secExtra,
      heading: String(sec.heading || `Mục ${sIdx + 1}`),
      blocks,
      _tblCreatorOpen: false,
      _tblRows: 3,
      _tblCols: 3,
      _tblPasteOpen: false,
    };
  });

  const lessonExtra = {};
  Object.keys(cloned).forEach((k) => {
    if (k !== "id" && k !== "number" && k !== "title" && k !== "sections") {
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
  const sections = draftLesson.sections.map((sec) => {
    const blocks = [];
    for (const blk of sec.blocks) {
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
        blocks.push(outImg);
      } else if (blk.type === "table") {
        const rows = Array.isArray(blk.rows) ? blk.rows : [];
        if (!rows.length) continue;
        const maxC = Math.max(1, ...rows.map((r) => r.length));
        const normRows = rows.map((r) => {
          const pad = r.map((c) => String(c ?? "").trim());
          while (pad.length < maxC) pad.push("");
          return pad;
        });
        const { cleanMerges } = buildTableMergeLookup(normRows, blk.merges || []);
        const outTbl = { type: "table", rows: normRows };
        if (cleanMerges.length) outTbl.merges = cleanMerges;
        if (blk._origImages && blk._origImages.length) outTbl.images = [...blk._origImages];
        blocks.push(outTbl);
      } else {
        const txt = String(blk.text || "").trim();
        if (!txt) continue;
        blocks.push({
          ...(blk._extra || {}),
          type: blk._origType || "text",
          text: txt,
          is_bold: Boolean(blk.is_bold),
        });
      }
    }
    const points = blocks
      .filter((b) => !b.hidden_by_group && isTextBlock(b) && String(b.text || "").trim())
      .map((b) => String(b.text || "").trim());
    return {
      ...(sec._extra || {}),
      heading: String(sec.heading || "").trim() || "Đề mục mới",
      blocks,
      points,
    };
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
    return `Câu hỏi bài tập vận dụng (${String(raw.text || "").slice(0, 80)}${String(raw.text || "").length > 80 ? "..." : ""})`;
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
  return /[\/^_×→↔≤≥≠±°μÅαβγΔ]|(H2O|CO2|PO4|NH3|NH4|C5H|C6H|F[1-4]|I[ABO]|X[ABDEHMRW])/i.test(str || "");
}

export function mountInlineTheoryEditor(
  container,
  {
    topic,
    lessonId,
    initialSectionIdx = null,
    onSaved = () => {},
    onCancel = () => {},
    showToast = () => {},
    onDirtyChange = () => {},
  }
) {
  if (!container || !topic) return;

  const lessons = Array.isArray(topic.lessons) ? topic.lessons : [];
  const lessonIdx = Math.max(
    0,
    lessons.findIndex((l) => l.id === lessonId)
  );
  const origLesson = lessons[lessonIdx] || lessons[0];
  if (!origLesson) return;

  const draft = cloneLessonToDraft(origLesson);
  let dirty = false;
  let saving = false;
  let previewMode = false;
  let showGenoTool = true;
  let genoTab = "linked";
  let uploadingBlockUid = "";
  let uploadProgressText = "";
  let activeSectionUid =
    initialSectionIdx !== null && draft.sections[initialSectionIdx]
      ? draft.sections[initialSectionIdx]._uid
      : draft.sections[0]?._uid || "";
  let lastFocusedEl = null;

  // Trạng thái thao tác bảng (gộp/tách ô) theo blk._uid
  const tblSelections = {};
  const tblPickMode = {};
  const tblPickAnchor = {};
  let dragSelState = null;

  const abortCtrl = new AbortController();
  const { signal } = abortCtrl;

  const markDirty = (val = true) => {
    dirty = Boolean(val);
    onDirtyChange(dirty);
    const pill = container.querySelector("#te-dirty-pill");
    if (pill) {
      pill.className = `pill ${dirty ? "pill-amber" : "pill-muted"}`;
      pill.textContent = dirty ? "● Có thay đổi chưa lưu" : "✓ Chưa có thay đổi";
    }
  };

  const findSectionAndBlock = (blkUid) => {
    for (const sec of draft.sections) {
      const bi = sec.blocks.findIndex((b) => b._uid === blkUid);
      if (bi >= 0) return { sec, blk: sec.blocks[bi], bi };
    }
    return { sec: null, blk: null, bi: -1 };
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

  const insertAtFocusedField = (snippet) => {
    if (!snippet) return;
    let target =
      lastFocusedEl && container.contains(lastFocusedEl)
        ? lastFocusedEl
        : container.querySelector(".te-sections-list textarea, .te-sections-list input[type='text']");
    if (!target) {
      showToast("Hãy đặt con trỏ vào một ô nội dung (tiêu đề, đoạn văn, chú thích ảnh hoặc ô bảng) trước khi chèn.", "info");
      return;
    }
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    const before = target.value.slice(0, start);
    const after = target.value.slice(end);
    const sepL = before && !/[\s(\[:\-]$/.test(before) && !/^[\s,.;:\)]/.test(snippet) ? " " : "";
    const sepR = after && !/^[\s,.;:\)]/.test(after) ? " " : "";
    const ins = `${sepL}${snippet}${sepR}`;
    target.value = before + ins + after;
    const pos = start + ins.length;
    target.focus();
    try {
      target.setSelectionRange(pos, pos);
    } catch {}
    target.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const autoSizeTextarea = (ta) => {
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.max(44, ta.scrollHeight)}px`;
  };

  // Upload 1 file ảnh từ máy hoặc clipboard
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

    let tgt = targetBlkUid ? findSectionAndBlock(targetBlkUid).blk : null;
    if (!tgt || tgt.type !== "image") {
      // Chèn vào đề mục đang active
      const sec = draft.sections.find((s) => s._uid === activeSectionUid) || draft.sections[0];
      if (!sec) return;
      tgt = {
        _uid: nextUid("img"),
        _locked: false,
        type: "image",
        src: "",
        caption: "",
        width: 520,
        align: "center",
        _urlOpen: false,
      };
      sec.blocks.push(tgt);
    }

    uploadingBlockUid = tgt._uid;
    uploadProgressText = "Đang tải ảnh lên...";
    renderAll();

    try {
      const res = await api.uploadReviewQuestionImage(topic.id, file, (p) => {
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
      markDirty(true);
      showToast("Đã tải hình ảnh lên thành công!", "success");
    } catch (err) {
      // Nếu vừa tạo khối rỗng mà upload lỗi thì xoá khối rỗng đi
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

  // Render riêng thanh công cụ ký tự Sinh học để không làm mất focus / cuộn khi đổi tab ký tự
  const renderGenoToolbarOnly = () => {
    const host = container.querySelector("#te-geno-toolbar-host");
    if (!host) return;
    if (!showGenoTool || previewMode) {
      host.innerHTML = "";
      return;
    }

    host.innerHTML = `
      <div class="card mock-geno-toolbar te-geno-toolbar" id="te-geno-toolbar">
        <div class="mock-geno-head">
          <div>
            <strong style="font-size:0.88rem;color:var(--primary);">🧬 Công cụ chèn Ký tự đặc biệt &amp; Kiểu gene Sinh học 12</strong>
            <span style="font-size:0.77rem;color:var(--text-muted);margin-left:8px;">
              Đặt con trỏ vào bất kỳ ô chữ, tiêu đề, chú thích ảnh hoặc ô bảng nào rồi bấm chèn!
            </span>
          </div>
          <div class="mock-geno-tabs">
            ${Object.entries(GENOTYPE_GROUPS)
              .map(
                ([k, g]) => `
                  <button type="button" class="btn btn-sm ${genoTab === k ? "btn-primary" : "btn-secondary"}" data-te-geno-tab="${k}">
                    ${g.label}
                  </button>
                `
              )
              .join("")}
          </div>
        </div>

        ${genoTab === "linked"
          ? `
              <div class="mock-geno-builder">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);">Tạo phân số liên kết / hoán vị:</span>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-num" value="AB" placeholder="Tử (AB)" />
                <span style="font-weight:800;">/</span>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-den" value="ab" placeholder="Mẫu (ab)" />
                <span class="mock-geno-live-preview" id="te-geno-linked-preview">${formatBioHtml("AB/ab")}</span>
                <button type="button" class="btn btn-sm btn-primary" id="te-btn-insert-linked">Chèn vào ô đang nhập</button>
              </div>
            `
          : genoTab === "sex"
          ? `
              <div class="mock-geno-builder">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);">Tạo kiểu gene liên kết giới tính:</span>
                <select class="form-control mock-geno-mini-sel" id="te-geno-chr1"><option value="X">X</option><option value="Y">Y</option></select>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-sup1" value="A" placeholder="Mũ (A, DE)" />
                <select class="form-control mock-geno-mini-sel" id="te-geno-chr2"><option value="X">X</option><option value="Y">Y</option><option value="">(Đơn)</option></select>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-sup2" value="a" placeholder="Mũ (a, de)" />
                <span class="mock-geno-live-preview" id="te-geno-sex-preview">${formatBioHtml("X^AX^a")}</span>
                <button type="button" class="btn btn-sm btn-primary" id="te-btn-insert-sex">Chèn vào ô đang nhập</button>
              </div>
            `
          : genoTab === "multi"
          ? `
              <div class="mock-geno-builder">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);">Tạo kiểu gene đa allele:</span>
                <select class="form-control mock-geno-mini-sel" id="te-geno-ma-base"><option value="I">Nhóm máu I</option><option value="A">Allele A</option><option value="C">Màu lông C</option></select>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-ma-1" value="A" placeholder="Allele 1" />
                <input type="text" class="form-control mock-geno-mini-inp" id="te-geno-ma-2" value="B" placeholder="Allele 2" />
                <span class="mock-geno-live-preview" id="te-geno-multi-preview">${formatBioHtml("I^AI^B")}</span>
                <button type="button" class="btn btn-sm btn-primary" id="te-btn-insert-multi">Chèn vào ô đang nhập</button>
              </div>
            `
          : genoTab === "biochem"
          ? `
              <div class="mock-geno-builder">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-secondary);">Ghép chỉ số trên / dưới:</span>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-bio-base" value="C" placeholder="Cơ số" />
                <select class="form-control mock-geno-mini-sel" id="te-bio-pos">
                  <option value="_">Chỉ số dưới (_{...})</option>
                  <option value="^">Chỉ số trên (^{...})</option>
                </select>
                <input type="text" class="form-control mock-geno-mini-inp" id="te-bio-idx" value="5" placeholder="Chỉ số" />
                <span class="mock-geno-live-preview" id="te-bio-idx-preview">${formatBioHtml("C_{5}")}</span>
                <button type="button" class="btn btn-sm btn-primary" id="te-btn-insert-bio-idx">Chèn vào ô đang nhập</button>
              </div>
            `
          : ""
        }

        <div class="mock-geno-chips">
          ${(GENOTYPE_GROUPS[genoTab]?.chips || [])
            .map(
              (tok) => `
                <button type="button" class="mock-geno-chip" data-te-insert-geno="${escapeHtml(tok)}" title="Chèn ${escapeHtml(tok)}">
                  ${formatBioHtml(tok)}
                </button>
              `
            )
            .join("")}
        </div>
      </div>
    `;

    host.querySelectorAll("[data-te-geno-tab]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => {
        genoTab = btn.dataset.teGenoTab;
        renderGenoToolbarOnly();
      });
    });

    host.querySelectorAll("[data-te-insert-geno]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => insertAtFocusedField(btn.dataset.teInsertGeno));
    });

    const syncLinked = () => {
      const n = (host.querySelector("#te-geno-num")?.value || "").trim();
      const d = (host.querySelector("#te-geno-den")?.value || "").trim();
      const pv = host.querySelector("#te-geno-linked-preview");
      if (pv) pv.innerHTML = formatBioHtml(n && d ? `${n}/${d}` : n || d || "AB/ab");
    };
    host.querySelector("#te-geno-num")?.addEventListener("input", syncLinked);
    host.querySelector("#te-geno-den")?.addEventListener("input", syncLinked);
    host.querySelector("#te-btn-insert-linked")?.addEventListener("mousedown", (e) => e.preventDefault());
    host.querySelector("#te-btn-insert-linked")?.addEventListener("click", () => {
      const n = (host.querySelector("#te-geno-num")?.value || "").trim();
      const d = (host.querySelector("#te-geno-den")?.value || "").trim();
      if (!n || !d) return showToast("Nhập đủ tử số và mẫu số (VD: AB và ab).", "error");
      insertAtFocusedField(`${n}/${d}`);
    });

    const buildSex = () => {
      const c1 = host.querySelector("#te-geno-chr1")?.value || "X";
      const s1 = (host.querySelector("#te-geno-sup1")?.value || "").trim();
      const c2 = host.querySelector("#te-geno-chr2")?.value || "";
      const s2 = (host.querySelector("#te-geno-sup2")?.value || "").trim();
      const fmt = (s) => (!s ? "" : s.length > 1 ? `^{${s}}` : `^${s}`);
      return `${c1}${fmt(s1)}${c2 ? c2 + fmt(s2) : ""}`;
    };
    const syncSex = () => {
      const pv = host.querySelector("#te-geno-sex-preview");
      if (pv) pv.innerHTML = formatBioHtml(buildSex());
    };
    ["#te-geno-chr1", "#te-geno-sup1", "#te-geno-chr2", "#te-geno-sup2"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", syncSex);
      host.querySelector(sel)?.addEventListener("change", syncSex);
    });
    host.querySelector("#te-btn-insert-sex")?.addEventListener("mousedown", (e) => e.preventDefault());
    host.querySelector("#te-btn-insert-sex")?.addEventListener("click", () => insertAtFocusedField(buildSex()));

    const buildMulti = () => {
      const base = host.querySelector("#te-geno-ma-base")?.value || "I";
      const a1 = (host.querySelector("#te-geno-ma-1")?.value || "").trim();
      const a2 = (host.querySelector("#te-geno-ma-2")?.value || "").trim();
      const sep = base === "A" ? "_" : "^";
      return (a1 ? `${base}${sep}${a1}` : "") + (a2 ? `${base}${sep}${a2}` : "") || "I^AI^B";
    };
    const syncMulti = () => {
      const pv = host.querySelector("#te-geno-multi-preview");
      if (pv) pv.innerHTML = formatBioHtml(buildMulti());
    };
    ["#te-geno-ma-base", "#te-geno-ma-1", "#te-geno-ma-2"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", syncMulti);
      host.querySelector(sel)?.addEventListener("change", syncMulti);
    });
    host.querySelector("#te-btn-insert-multi")?.addEventListener("mousedown", (e) => e.preventDefault());
    host.querySelector("#te-btn-insert-multi")?.addEventListener("click", () => insertAtFocusedField(buildMulti()));

    const buildBioIdx = () => {
      const base = (host.querySelector("#te-bio-base")?.value || "").trim() || "C";
      const pos = host.querySelector("#te-bio-pos")?.value || "_";
      const idx = (host.querySelector("#te-bio-idx")?.value || "").trim();
      if (!idx) return base;
      return `${base}${pos}{${idx}}`;
    };
    const syncBioIdx = () => {
      const pv = host.querySelector("#te-bio-idx-preview");
      if (pv) pv.innerHTML = formatBioHtml(buildBioIdx());
    };
    ["#te-bio-base", "#te-bio-pos", "#te-bio-idx"].forEach((sel) => {
      host.querySelector(sel)?.addEventListener("input", syncBioIdx);
      host.querySelector(sel)?.addEventListener("change", syncBioIdx);
    });
    host.querySelector("#te-btn-insert-bio-idx")?.addEventListener("mousedown", (e) => e.preventDefault());
    host.querySelector("#te-btn-insert-bio-idx")?.addEventListener("click", () => insertAtFocusedField(buildBioIdx()));
  };

  const renderImageBlockHtml = (blk, bi, totalBlocks) => {
    const isUploading = uploadingBlockUid === blk._uid;
    const hasSrc = Boolean(String(blk.src || "").trim());
    const hasCustomW = blk.width !== null && blk.width !== undefined && Number(blk.width) > 0;
    const wPx = hasCustomW ? Math.max(140, Math.min(840, Number(blk.width))) : null;
    const align = blk.align === "left" || blk.align === "center" || blk.align === "right" ? blk.align : "center";
    const alignFlex = align === "center" ? "justify-content:center;" : align === "right" ? "justify-content:flex-end;" : "justify-content:flex-start;";

    return `
      <div class="qe-img-card te-block-card" data-te-blk="${blk._uid}">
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
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Chuyển lên">↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Chuyển xuống">↓</button>
            <button type="button" class="btn btn-sm btn-ghost" style="color:var(--red);" data-te-blk-del="${blk._uid}" title="Xoá hình">🗑</button>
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
            <span>Kéo chỉnh độ rộng ảnh:</span>
            <input type="range" min="140" max="840" step="10" value="${wPx || 520}" data-te-img-slider="${blk._uid}" />
            <strong data-te-img-readout="${blk._uid}">${wPx ? `${wPx} px` : "Mặc định"}</strong>
          </label>
        </div>

        <div class="form-group" style="margin:0;">
          <label style="font-size:0.78rem;">Chú thích hình ảnh (hỗ trợ công thức Sinh học · hiển thị dưới hình):</label>
          <input type="text" class="form-control form-control-sm" data-te-img-caption="${blk._uid}" value="${escapeHtml(blk.caption || "")}" placeholder="VD: Hình 1.1: Cấu trúc đơn phân nucleotide và 4 loại nitrogenous base" />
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
          : `<div class="qe-media-empty">Chưa có hình ảnh. Bấm <strong>Tải ảnh từ máy</strong>, dán <strong>URL</strong>, hoặc nhấn <strong>Ctrl/Cmd + V</strong> ảnh đã chụp vào đây.</div>`
        }
      </div>
    `;
  };

  const renderTableBlockHtml = (blk, bi, totalBlocks) => {
    const rows = blk.rows || [];
    const cols = rows.length ? Math.max(1, ...rows.map((r) => r.length)) : 1;
    const merges = Array.isArray(blk.merges) ? blk.merges : [];
    const { masterMap, coveredSet, cleanMerges } = buildTableMergeLookup(rows, merges);
    const rect = getNormalizedRect(blk._uid, rows);
    const pickActive = Boolean(tblPickMode[blk._uid]);
    const pickAnc = tblPickAnchor[blk._uid];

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
        ? `Đang chọn điểm đầu: Dòng ${pickAnc.r + 1}, Cột ${pickAnc.c + 1} — Hãy bấm vào ô góc đối diện để chọn vùng gộp.`
        : "Chế độ chọn vùng gộp: Bấm ô bắt đầu, rồi bấm ô kết thúc (không cần giữ Shift)."
      : rect
      ? `Đang chọn: Dòng ${rect.r1 + 1}${rect.r2 > rect.r1 ? `–${rect.r2 + 1}` : ""}, Cột ${rect.c1 + 1}${rect.c2 > rect.c1 ? `–${rect.c2 + 1}` : ""} (${rect.cellCount} ô)`
      : "Mẹo gộp ô: Kéo chuột qua nhiều ô, giữ Shift + Click ô đích, hoặc bấm 'Chọn vùng gộp'.";

    const cleanPreviewTbl = {
      type: "table",
      rows,
      merges: cleanMerges,
    };

    return `
      <div class="qe-tbl-card te-block-card" data-te-blk="${blk._uid}">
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
            <button type="button" class="btn btn-sm ${blk._previewOpen ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="toggle-preview" data-te-tbl="${blk._uid}">👁 Xem trước bảng</button>
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Chuyển lên">↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Chuyển xuống">↓</button>
            <button type="button" class="btn btn-sm btn-ghost" style="color:var(--red);" data-te-blk-del="${blk._uid}" title="Xoá bảng">🗑</button>
          </div>
        </div>

        ${blk._pasteOpen
          ? `
            <div class="qe-paste-tbl-box">
              <div style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:6px;">
                Dán trực tiếp bảng copy từ Excel, Word hoặc Google Sheets (ngăn cách cột bằng Tab hoặc <code>|</code>) để thay thế bảng này:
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
          <div class="qe-tbl-merge-btns">
            <button type="button" class="btn btn-sm ${pickActive ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="toggle-pick" data-te-tbl="${blk._uid}">
              ${pickActive ? "✓ Đang chọn vùng..." : "🎯 Chọn vùng gộp"}
            </button>
            <button type="button" class="btn btn-sm ${canMerge ? "btn-primary" : "btn-secondary"}" data-te-tbl-act="merge-cells" data-te-tbl="${blk._uid}" ${canMerge ? "" : "disabled"}>
              ⊞ Gộp ô đã chọn
            </button>
            <button type="button" class="btn btn-sm btn-secondary" data-te-tbl-act="unmerge-cells" data-te-tbl="${blk._uid}" ${canUnmerge ? "" : "disabled"}>
              ⊟ Tách ô
            </button>
          </div>
        </div>

        <div class="qe-tbl-scroll">
          <table class="qe-tbl-grid${pickActive ? " is-pick-mode" : ""}" data-te-grid="${blk._uid}">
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
                    const spanAttrs = `${rs > 1 ? ` rowspan="${rs}"` : ""}${cs > 1 ? ` colspan="${cs}"` : ""}`;
                    const tdCls = [isMerged ? "is-merged-cell" : "", isSel ? "is-merge-sel" : ""].filter(Boolean).join(" ");
                    const val = r[ci] ?? "";
                    tds.push(`
                      <td${tdCls ? ` class="${tdCls}"` : ""}${spanAttrs} data-te-td="1" data-te-tbl="${blk._uid}" data-te-r="${ri}" data-te-c="${ci}">
                        <div class="qe-tbl-cell-wrap">
                          <input type="text" class="qe-tbl-cell-inp ${ri === 0 ? "is-hdr" : ""}" data-te-cell="${blk._uid}:${ri}:${ci}" value="${escapeHtml(val)}" placeholder="${ri === 0 ? `Tiêu đề ${ci + 1}` : "..."}" />
                          ${isMerged ? `<span class="qe-merge-badge" title="Ô gộp ${rs} dòng × ${cs} cột">${rs}×${cs}</span>` : ""}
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
              <div class="q-editor-preview-lbl">Xem trước bảng trên giao diện Lý thuyết</div>
              ${renderDocumentBlocksInteractive([cleanPreviewTbl], false)}
            </div>
          `
          : ""
        }
      </div>
    `;
  };

  const renderBlockHtml = (blk, bi, totalBlocks) => {
    if (blk._locked) {
      return `
        <div class="te-locked-block" data-te-blk="${blk._uid}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="pill pill-green">🔒 Khối tương tác được bảo toàn nguyên vẹn</span>
              <span style="font-size:0.84rem;color:var(--text-secondary);font-weight:600;">${escapeHtml(summarizeLockedBlock(blk._raw))}</span>
            </div>
            <div style="display:flex;gap:4px;">
              <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Chuyển lên">↑</button>
              <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Chuyển xuống">↓</button>
            </div>
          </div>
          <div style="font-size:0.75rem;color:var(--text-muted);margin-top:4px;">
            Khối bài tập/bảng tương tác có sẵn giữ nguyên 100% logic chấm điểm và đáp án khi bạn sửa các phần lý thuyết xung quanh.
          </div>
        </div>
      `;
    }

    if (blk.type === "image") return renderImageBlockHtml(blk, bi, totalBlocks);
    if (blk.type === "table") return renderTableBlockHtml(blk, bi, totalBlocks);

    // Đoạn văn / Gạch đầu dòng / In đậm
    const kind = getParagraphStyleKind(blk);
    const taStyleCls = kind === "bold" ? "is-bold" : kind === "bullet" ? "is-bullet" : "";
    const previewCls = kind === "bold" ? "prose-p-bold" : kind === "bullet" ? "prose-bullet" : "prose-p";
    const showPreview = Boolean(blk.text && (hasFormulaSyntax(blk.text) || kind === "bold"));

    return `
      <div class="te-block-card" data-te-blk="${blk._uid}">
        <div class="te-block-head">
          <div class="te-style-pills" role="group" aria-label="Kiểu đoạn văn">
            <button type="button" class="qe-preset-btn ${kind === "normal" ? "active" : ""}" data-te-pstyle="${blk._uid}" data-style="normal">Đoạn thường</button>
            <button type="button" class="qe-preset-btn ${kind === "bullet" ? "active" : ""}" data-te-pstyle="${blk._uid}" data-style="bullet">• Gạch đầu dòng</button>
            <button type="button" class="qe-preset-btn ${kind === "bold" ? "active" : ""}" data-te-pstyle="${blk._uid}" data-style="bold"><strong>B</strong> In đậm / Tiểu mục</button>
          </div>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="-1" ${bi === 0 ? "disabled" : ""} title="Chuyển lên">↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-te-blk-move="${blk._uid}" data-dir="1" ${bi >= totalBlocks - 1 ? "disabled" : ""} title="Chuyển xuống">↓</button>
            <button type="button" class="btn btn-sm btn-ghost" style="color:var(--red);" data-te-blk-del="${blk._uid}" title="Xoá đoạn">🗑</button>
          </div>
        </div>
        <textarea class="form-control te-ta ${taStyleCls}" rows="2" data-te-ptext="${blk._uid}" placeholder="Nhập nội dung kiến thức... (hỗ trợ X^AX^a, AB/ab, I^AI^O, H2O, CO2, →, ×)">${escapeHtml(blk.text || "")}</textarea>
        <div class="te-live-preview" data-te-pprev-wrap="${blk._uid}" style="${showPreview ? "" : "display:none;"}">
          <div class="q-editor-preview-lbl">Hiển thị chuẩn trên bài học</div>
          <p class="${previewCls}" style="margin:0;" data-te-pprev="${blk._uid}">${formatBioHtml(blk.text || "")}</p>
        </div>
      </div>
    `;
  };

  const renderSectionHtml = (sec, sIdx, totalSecs) => {
    const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
    const blocks = sec.blocks || [];
    return `
      <section class="te-sec-card ${isYccd ? "is-yccd" : ""} ${activeSectionUid === sec._uid ? "is-active-sec" : ""}" data-te-sec="${sec._uid}" data-te-sec-idx="${sIdx}">
        <div class="te-sec-head">
          <div class="te-sec-title-bar">
            <span class="te-sec-accent" aria-hidden="true"></span>
            <input type="text" class="form-control te-sec-heading-input" data-te-sec-heading="${sec._uid}" value="${escapeHtml(sec.heading || "")}" placeholder="Nhập tên đề mục (VD: 1.1. Cấu trúc của DNA)" />
          </div>
          <div class="te-sec-actions">
            <button type="button" class="btn btn-sm btn-ghost" data-te-sec-move="${sec._uid}" data-dir="-1" ${sIdx === 0 ? "disabled" : ""} title="Đưa mục lên">↑</button>
            <button type="button" class="btn btn-sm btn-ghost" data-te-sec-move="${sec._uid}" data-dir="1" ${sIdx >= totalSecs - 1 ? "disabled" : ""} title="Đưa mục xuống">↓</button>
            <button type="button" class="btn btn-sm btn-secondary" data-te-sec-add-after="${sec._uid}" title="Thêm đề mục mới ngay dưới mục này">+ Mục dưới</button>
            <button type="button" class="btn btn-sm btn-ghost" style="color:var(--red);" data-te-sec-del="${sec._uid}" title="Xoá đề mục">🗑 Xoá mục</button>
          </div>
        </div>

        <div class="te-sec-blocks">
          ${blocks.length
            ? blocks.map((blk, bi) => renderBlockHtml(blk, bi, blocks.length)).join("")
            : `<div class="qe-media-empty">Đề mục này chưa có nội dung. Dùng thanh công cụ ngay bên dưới để thêm đoạn văn, hình ảnh hoặc bảng.</div>`
          }
        </div>

        <div class="te-add-block-bar">
          <span class="te-add-lbl">Thêm vào mục này:</span>
          <button type="button" class="btn btn-sm btn-secondary" data-te-add-blk="${sec._uid}" data-type="normal">+ Đoạn văn</button>
          <button type="button" class="btn btn-sm btn-secondary" data-te-add-blk="${sec._uid}" data-type="bullet">+ Gạch đầu dòng</button>
          <button type="button" class="btn btn-sm btn-secondary" data-te-add-blk="${sec._uid}" data-type="bold">+ Dòng in đậm</button>
          <button type="button" class="btn btn-sm btn-secondary" data-te-add-blk="${sec._uid}" data-type="image">+ Hình ảnh</button>
          <button type="button" class="btn btn-sm btn-secondary" data-te-toggle-tbl-creator="${sec._uid}">+ Tạo Bảng</button>
        </div>

        ${sec._tblCreatorOpen
          ? `
            <div class="te-tbl-creator">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:0.82rem;color:var(--primary);">Tạo bảng mới:</strong>
                  <label class="qe-dim-pick">Số dòng: <input type="number" class="form-control form-control-sm" min="2" max="30" value="${sec._tblRows || 3}" data-te-new-tbl-rows="${sec._uid}" /></label>
                  <label class="qe-dim-pick">Số cột: <input type="number" class="form-control form-control-sm" min="2" max="12" value="${sec._tblCols || 3}" data-te-new-tbl-cols="${sec._uid}" /></label>
                  <button type="button" class="btn btn-sm btn-primary" data-te-create-tbl="${sec._uid}">Tạo bảng trống</button>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-sm btn-secondary" data-te-toggle-new-tbl-paste="${sec._uid}">📋 Dán bảng từ Excel/Word</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-te-toggle-tbl-creator="${sec._uid}">Đóng</button>
                </div>
              </div>
              ${sec._tblPasteOpen
                ? `
                  <div style="margin-top:8px;">
                    <textarea class="form-control" rows="4" data-te-new-tbl-paste-ta="${sec._uid}" placeholder="Dán dữ liệu bảng copy từ Excel, Word hoặc Google Sheets vào đây..."></textarea>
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
      </section>
    `;
  };

  const renderPreviewArticle = () => {
    const cleanLesson = serializeDraftLesson(draft);
    const secsHtml = (cleanLesson.sections || [])
      .map((sec) => {
        const isYccd = /yêu cầu cần đạt/i.test(sec.heading || "");
        return `
          <section class="theory-section ${isYccd ? "yccd-box" : ""}">
            <div class="theory-sec-head">
              <h3>${formatBioHtml(sec.heading)}</h3>
            </div>
            ${renderDocumentBlocksInteractive(sec.blocks || [], false)}
          </section>
        `;
      })
      .join("");

    return `
      <article class="card prose-article">
        <div class="lesson-article-head">
          <div class="lesson-article-title-col">
            <div class="lesson-article-badges">
              <span class="pill pill-primary">${escapeHtml(cleanLesson.number)}</span>
              <span class="pill pill-amber">👁 Đang xem trước bản sửa</span>
            </div>
            <h2 class="lesson-article-title">${formatBioHtml(cleanLesson.title)}</h2>
          </div>
        </div>
        ${secsHtml}
      </article>
    `;
  };

  const renderAll = () => {
    const prevScrollY = window.scrollY;
    container.innerHTML = `
      <div class="te-shell">
        <div class="card te-topbar">
          <div class="te-topbar-row">
            <div>
              <div class="bio-topic-kicker" style="margin-bottom:4px;">
                <span class="bio-kicker-dot"></span>
                <span>CHỈNH SỬA TRỰC TIẾP NỘI DUNG LÝ THUYẾT · ${escapeHtml(topic.title || "")}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <h2 style="margin:0;font-size:1.14rem;color:var(--brand-navy);">✏️ Đang sửa: ${escapeHtml(draft.number)} — ${escapeHtml(draft.title)}</h2>
                <span id="te-dirty-pill" class="pill ${dirty ? "pill-amber" : "pill-muted"}">${dirty ? "● Có thay đổi chưa lưu" : "✓ Chưa có thay đổi"}</span>
              </div>
            </div>
            <div class="te-topbar-actions">
              ${!previewMode
                ? `
                  <button type="button" class="btn btn-secondary btn-sm" id="te-toggle-geno-btn">
                    ${showGenoTool ? "🧬 Ẩn thanh ký tự Sinh học" : "🧬 Hiện thanh ký tự Sinh học"}
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" id="te-std-geno-btn" title="Chuẩn hóa AB/ab, X^AX^a, I^AI^O, DNA/RNA toàn bài này">
                    🧬 Chuẩn hoá kiểu gene bài này
                  </button>
                `
                : ""
              }
              <button type="button" class="btn btn-secondary btn-sm" id="te-toggle-preview-btn">
                ${previewMode ? "✏️ Quay lại soạn thảo" : "👁 Xem trước hiển thị"}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" data-te-cancel="1" ${saving ? "disabled" : ""}>Huỷ</button>
              <button type="button" class="btn btn-primary btn-sm" data-te-save="1" ${saving ? "disabled" : ""}>
                ${saving ? "Đang lưu..." : "💾 Lưu thay đổi"}
              </button>
            </div>
          </div>
        </div>

        <div id="te-geno-toolbar-host"></div>

        ${previewMode
          ? renderPreviewArticle()
          : `
            <div class="card prose-article te-editor-article">
              <div class="te-lesson-meta">
                <div class="form-group" style="margin:0;width:150px;">
                  <label>Số hiệu bài</label>
                  <input type="text" class="form-control" id="te-lesson-number" value="${escapeHtml(draft.number)}" placeholder="VD: Bài 1" />
                </div>
                <div class="form-group" style="margin:0;flex:1 1 300px;">
                  <label>Tên bài học</label>
                  <input type="text" class="form-control te-lesson-title-inp" id="te-lesson-title" value="${escapeHtml(draft.title)}" placeholder="Nhập tên bài học..." />
                </div>
              </div>

              <div class="te-sections-list">
                ${draft.sections.map((sec, sIdx) => renderSectionHtml(sec, sIdx, draft.sections.length)).join("")}
              </div>

              <div class="te-footer-bar">
                <button type="button" class="btn btn-secondary" id="te-add-sec-bottom">+ Thêm đề mục mới</button>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-ghost" data-te-cancel="1" ${saving ? "disabled" : ""}>Huỷ bỏ</button>
                  <button type="button" class="btn btn-primary" data-te-save="1" ${saving ? "disabled" : ""}>
                    ${saving ? "Đang lưu..." : "💾 Lưu toàn bộ thay đổi"}
                  </button>
                </div>
              </div>
            </div>
          `
        }
      </div>
      <input type="file" accept="image/*" id="te-hidden-img-picker" style="display:none;" />
    `;

    renderGenoToolbarOnly();
    bindAllEvents();
    container.querySelectorAll("textarea.te-ta").forEach((ta) => autoSizeTextarea(ta));
    requestAnimationFrame(() => window.scrollTo(0, prevScrollY));
  };

  const handleSave = async () => {
    if (saving) return;
    if (!String(draft.number || "").trim() || !String(draft.title || "").trim()) {
      showToast("Vui lòng nhập đầy đủ Số hiệu bài và Tên bài học.", "error");
      return;
    }
    saving = true;
    renderAll();
    try {
      const updatedTopic = JSON.parse(JSON.stringify(topic));
      updatedTopic.lessons = Array.isArray(updatedTopic.lessons) ? updatedTopic.lessons : [];
      const serializedLesson = serializeDraftLesson(draft);
      if (lessonIdx >= 0 && lessonIdx < updatedTopic.lessons.length) {
        updatedTopic.lessons[lessonIdx] = serializedLesson;
      } else {
        updatedTopic.lessons.push(serializedLesson);
      }

      const res = await api.updateTopic(topic.id, updatedTopic);
      const savedTopic = res?.topic || updatedTopic;
      clientCache.setTopic(topic.id, savedTopic);
      clientCache.invalidateTeacherData();
      markDirty(false);
      showToast("Đã lưu nội dung Lý thuyết thành công!", "success");
      onSaved(savedTopic, res?.updated_at);
    } catch (err) {
      showToast(err.message || "Không thể lưu thay đổi lý thuyết.", "error");
      saving = false;
      renderAll();
    }
  };

  const handleCancel = () => {
    if (saving) return;
    if (dirty && !window.confirm("Bạn có thay đổi chưa lưu. Bạn chắc chắn muốn huỷ chỉnh sửa?")) {
      return;
    }
    markDirty(false);
    onCancel();
  };

  const bindAllEvents = () => {
    // Theo dõi focus để biết ô đang nhập cho thanh ký tự Sinh học
    container.querySelectorAll("textarea, input[type='text']").forEach((el) => {
      el.addEventListener("focus", () => {
        if (!el.closest("#te-geno-toolbar")) {
          lastFocusedEl = el;
          const secEl = el.closest("[data-te-sec]");
          if (secEl) activeSectionUid = secEl.dataset.teSec;
        }
      });
    });

    container.querySelector("#te-toggle-geno-btn")?.addEventListener("click", () => {
      showGenoTool = !showGenoTool;
      renderAll();
    });

    container.querySelector("#te-toggle-preview-btn")?.addEventListener("click", () => {
      previewMode = !previewMode;
      renderAll();
    });

    container.querySelector("#te-std-geno-btn")?.addEventListener("click", () => {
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
          if (blk.type === "paragraph") blk.text = fix(blk.text);
          else if (blk.type === "image") blk.caption = fix(blk.caption);
          else if (blk.type === "table") {
            blk.rows = blk.rows.map((r) => r.map((c) => fix(c)));
          }
        });
      });
      if (changed > 0) markDirty(true);
      showToast(
        changed > 0
          ? `Đã chuẩn hoá ${changed} vị trí kiểu gene & thuật ngữ chuẩn SGK trong bài!`
          : "Toàn bộ kiểu gene trong bài đã chuẩn SGK!",
        "success"
      );
      renderAll();
    });

    container.querySelectorAll("[data-te-cancel]").forEach((b) => {
      b.addEventListener("click", handleCancel);
    });
    container.querySelectorAll("[data-te-save]").forEach((b) => {
      b.addEventListener("click", handleSave);
    });

    container.querySelector("#te-lesson-number")?.addEventListener("input", (e) => {
      draft.number = e.target.value;
      markDirty(true);
    });
    container.querySelector("#te-lesson-title")?.addEventListener("input", (e) => {
      draft.title = e.target.value;
      markDirty(true);
    });

    // Tiêu đề đề mục & nút thao tác đề mục
    container.querySelectorAll("[data-te-sec-heading]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const sec = draft.sections.find((s) => s._uid === inp.dataset.teSecHeading);
        if (sec) {
          sec.heading = inp.value;
          markDirty(true);
        }
      });
    });

    container.querySelectorAll("[data-te-sec-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecMove);
        const target = idx + Number(btn.dataset.dir);
        if (idx < 0 || target < 0 || target >= draft.sections.length) return;
        const [item] = draft.sections.splice(idx, 1);
        draft.sections.splice(target, 0, item);
        activeSectionUid = item._uid;
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-sec-add-after]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecAddAfter);
        const nextNum = draft.sections.length + 1;
        const newSec = {
          _uid: nextUid("sec"),
          _extra: {},
          heading: `Mục ${nextNum}: Đề mục mới`,
          blocks: [{ _uid: nextUid("p"), _locked: false, type: "paragraph", text: "", is_bold: false }],
          _tblCreatorOpen: false,
          _tblRows: 3,
          _tblCols: 3,
          _tblPasteOpen: false,
        };
        draft.sections.splice(idx >= 0 ? idx + 1 : draft.sections.length, 0, newSec);
        activeSectionUid = newSec._uid;
        markDirty(true);
        renderAll();
      });
    });

    container.querySelector("#te-add-sec-bottom")?.addEventListener("click", () => {
      const nextNum = draft.sections.length + 1;
      const newSec = {
        _uid: nextUid("sec"),
        _extra: {},
        heading: `Mục ${nextNum}: Đề mục mới`,
        blocks: [{ _uid: nextUid("p"), _locked: false, type: "paragraph", text: "", is_bold: false }],
        _tblCreatorOpen: false,
        _tblRows: 3,
        _tblCols: 3,
        _tblPasteOpen: false,
      };
      draft.sections.push(newSec);
      activeSectionUid = newSec._uid;
      markDirty(true);
      renderAll();
    });

    container.querySelectorAll("[data-te-sec-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = draft.sections.findIndex((s) => s._uid === btn.dataset.teSecDel);
        if (idx < 0) return;
        const sec = draft.sections[idx];
        const hasLocked = (sec.blocks || []).some((b) => b._locked);
        const msg = hasLocked
          ? `Cảnh báo: Đề mục "${sec.heading}" đang chứa bài tập/bảng tương tác có sẵn!\nBạn có chắc chắn muốn xoá toàn bộ đề mục này?`
          : `Xác nhận xoá đề mục "${sec.heading}"?`;
        if (!window.confirm(msg)) return;
        draft.sections.splice(idx, 1);
        markDirty(true);
        renderAll();
      });
    });

    // Thêm block mới vào đề mục
    container.querySelectorAll("[data-te-add-blk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = draft.sections.find((s) => s._uid === btn.dataset.teAddBlk);
        if (!sec) return;
        activeSectionUid = sec._uid;
        const t = btn.dataset.type;
        if (t === "image") {
          sec.blocks.push({
            _uid: nextUid("img"),
            _locked: false,
            type: "image",
            src: "",
            caption: "",
            width: 520,
            align: "center",
            _urlOpen: true,
          });
        } else {
          sec.blocks.push({
            _uid: nextUid("p"),
            _locked: false,
            type: "paragraph",
            text: t === "bullet" ? "- " : "",
            is_bold: t === "bold",
          });
        }
        markDirty(true);
        renderAll();
      });
    });

    // Tạo bảng mới trong đề mục
    container.querySelectorAll("[data-te-toggle-tbl-creator]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = draft.sections.find((s) => s._uid === btn.dataset.teToggleTblCreator);
        if (!sec) return;
        sec._tblCreatorOpen = !sec._tblCreatorOpen;
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-new-tbl-rows]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const sec = draft.sections.find((s) => s._uid === inp.dataset.teNewTblRows);
        if (sec) sec._tblRows = Math.max(2, Math.min(30, Number(inp.value) || 3));
      });
    });
    container.querySelectorAll("[data-te-new-tbl-cols]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const sec = draft.sections.find((s) => s._uid === inp.dataset.teNewTblCols);
        if (sec) sec._tblCols = Math.max(2, Math.min(12, Number(inp.value) || 3));
      });
    });
    container.querySelectorAll("[data-te-create-tbl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = draft.sections.find((s) => s._uid === btn.dataset.teCreateTbl);
        if (!sec) return;
        const rCnt = Math.max(2, Math.min(30, Number(sec._tblRows) || 3));
        const cCnt = Math.max(2, Math.min(12, Number(sec._tblCols) || 3));
        const rows = [];
        for (let r = 0; r < rCnt; r++) {
          const row = [];
          for (let c = 0; c < cCnt; c++) row.push(r === 0 ? `Cột ${c + 1}` : "");
          rows.push(row);
        }
        sec.blocks.push({
          _uid: nextUid("tbl"),
          _locked: false,
          type: "table",
          rows,
          merges: [],
          _origImages: null,
          _previewOpen: false,
          _pasteOpen: false,
        });
        sec._tblCreatorOpen = false;
        sec._tblPasteOpen = false;
        markDirty(true);
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-toggle-new-tbl-paste]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = draft.sections.find((s) => s._uid === btn.dataset.teToggleNewTblPaste);
        if (!sec) return;
        sec._tblPasteOpen = !sec._tblPasteOpen;
        renderAll();
      });
    });
    container.querySelectorAll("[data-te-apply-new-tbl-paste]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = draft.sections.find((s) => s._uid === btn.dataset.teApplyNewTblPaste);
        if (!sec) return;
        const raw = container.querySelector(`[data-te-new-tbl-paste-ta="${sec._uid}"]`)?.value || "";
        const norm = parsePastedTableText(raw);
        if (!norm) {
          showToast("Không nhận diện được dữ liệu bảng hợp lệ (copy từ Excel/Word hoặc ngăn bằng |).", "error");
          return;
        }
        sec.blocks.push({
          _uid: nextUid("tbl"),
          _locked: false,
          type: "table",
          rows: norm,
          merges: [],
          _origImages: null,
          _previewOpen: false,
          _pasteOpen: false,
        });
        sec._tblCreatorOpen = false;
        sec._tblPasteOpen = false;
        markDirty(true);
        showToast(`Đã tạo bảng ${norm.length} dòng × ${norm[0].length} cột!`, "success");
        renderAll();
      });
    });

    // Di chuyển / Xoá block
    container.querySelectorAll("[data-te-blk-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { sec, bi } = findSectionAndBlock(btn.dataset.teBlkMove);
        if (!sec || bi < 0) return;
        const target = bi + Number(btn.dataset.dir);
        if (target < 0 || target >= sec.blocks.length) return;
        const [item] = sec.blocks.splice(bi, 1);
        sec.blocks.splice(target, 0, item);
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-blk-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { sec, blk, bi } = findSectionAndBlock(btn.dataset.teBlkDel);
        if (!sec || bi < 0 || blk?._locked) return;
        sec.blocks.splice(bi, 1);
        markDirty(true);
        renderAll();
      });
    });

    // Đoạn văn (kiểu & live preview)
    container.querySelectorAll("[data-te-pstyle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const { blk } = findSectionAndBlock(btn.dataset.tePstyle);
        if (!blk) return;
        const nextStyle = btn.dataset.style;
        if (nextStyle === "bold") {
          blk.is_bold = true;
          blk.text = String(blk.text || "").replace(/^[-–+•]\s*/, "");
        } else if (nextStyle === "bullet") {
          blk.is_bold = false;
          const clean = String(blk.text || "").replace(/^[-–+•]\s*/, "");
          blk.text = `- ${clean}`;
        } else {
          blk.is_bold = false;
          blk.text = String(blk.text || "").replace(/^[-–+•]\s*/, "");
        }
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-ptext]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const uid = ta.dataset.tePtext;
        const { blk } = findSectionAndBlock(uid);
        if (!blk) return;
        blk.text = ta.value;
        autoSizeTextarea(ta);
        markDirty(true);
        const wrap = container.querySelector(`[data-te-pprev-wrap="${uid}"]`);
        const pv = container.querySelector(`[data-te-pprev="${uid}"]`);
        if (pv && wrap) {
          const kind = getParagraphStyleKind(blk);
          pv.className = kind === "bold" ? "prose-p-bold" : kind === "bullet" ? "prose-bullet" : "prose-p";
          pv.innerHTML = formatBioHtml(blk.text || "");
          const show = Boolean(blk.text && (hasFormulaSyntax(blk.text) || kind === "bold"));
          wrap.style.display = show ? "" : "none";
        }
      });
    });

    // Hình ảnh: Upload / URL / Kích thước / Căn lề / Chú thích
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
      inp.addEventListener("change", () => {
        const { blk } = findSectionAndBlock(inp.dataset.teImgUrl);
        if (!blk) return;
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
        blk.align = btn.dataset.align || "center";
        if (!blk.width) blk.width = 480;
        markDirty(true);
        renderAll();
      });
    });

    container.querySelectorAll("[data-te-img-caption]").forEach((inp) => {
      inp.addEventListener("input", () => {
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

    // Bảng: cell text input + nút thao tác + Gộp/Tách ô
    container.querySelectorAll("[data-te-cell]").forEach((inp) => {
      inp.addEventListener("input", () => {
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
          tblSelections[uid] = {
            r1: tblSelections[uid].r1,
            c1: tblSelections[uid].c1,
            r2: ri,
            c2: ci,
          };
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
        tblSelections[uid] = {
          r1: dragSelState.anchorR,
          c1: dragSelState.anchorC,
          r2: ri,
          c2: ci,
        };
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
        if (act === "apply-paste") {
          const raw = container.querySelector(`[data-te-tbl-paste-ta="${uid}"]`)?.value || "";
          const norm = parsePastedTableText(raw);
          if (!norm) {
            showToast("Không nhận diện được dữ liệu bảng hợp lệ.", "error");
            return;
          }
          blk.rows = norm;
          blk.merges = [];
          blk._pasteOpen = false;
          sanitizeMergesAfterResize(blk);
          markDirty(true);
          showToast(`Đã cập nhật bảng (${norm.length} dòng × ${norm[0].length} cột)!`, "success");
          renderAll();
          return;
        }
        if (act === "merge-cells") {
          const rect = getNormalizedRect(uid, rows);
          if (!rect || rect.cellCount < 2) {
            showToast("Hãy chọn ít nhất 2 ô liền kề để gộp (kéo chuột, Shift+Click hoặc bấm 'Chọn vùng gộp').", "info");
            return;
          }
          const parts = [];
          for (let rr = rect.r1; rr <= rect.r2; rr++) {
            for (let cc = rect.c1; cc <= rect.c2; cc++) {
              const v = String(rows[rr]?.[cc] ?? "").trim();
              if (v) parts.push(v);
              if ((rr !== rect.r1 || cc !== rect.c1) && rows[rr]) {
                rows[rr][cc] = "";
              }
            }
          }
          rows[rect.r1][rect.c1] = parts.join(" ");
          blk.merges = blk.merges.filter(
            (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
          );
          blk.merges.push({
            r: rect.r1,
            c: rect.c1,
            rs: rect.r2 - rect.r1 + 1,
            cs: rect.c2 - rect.c1 + 1,
          });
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
          const before = blk.merges.length;
          blk.merges = blk.merges.filter(
            (m) => m.r + m.rs - 1 < rect.r1 || m.r > rect.r2 || m.c + m.cs - 1 < rect.c1 || m.c > rect.c2
          );
          if (blk.merges.length < before) {
            delete tblSelections[uid];
            markDirty(true);
            showToast("Đã tách ô về các ô riêng lẻ!", "success");
            renderAll();
          }
          return;
        }
        if (act === "add-row") {
          if (rows.length >= 30) {
            showToast("Mỗi bảng hỗ trợ tối đa 30 dòng.", "error");
            return;
          }
          rows.push(Array(cols).fill(""));
        } else if (act === "del-row" && rows.length > 2) {
          rows.pop();
          sanitizeMergesAfterResize(blk);
        } else if (act === "add-col") {
          if (cols >= 12) {
            showToast("Mỗi bảng hỗ trợ tối đa 12 cột.", "error");
            return;
          }
          rows.forEach((r, ri) => r.push(ri === 0 ? `Cột ${cols + 1}` : ""));
        } else if (act === "del-col" && cols > 2) {
          rows.forEach((r) => r.pop());
          sanitizeMergesAfterResize(blk);
        }
        markDirty(true);
        renderAll();
      });
    });
  };

  // Document-level mouseup cho chọn vùng bảng & paste ảnh (tự abort khi container unmount)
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
          ? lastFocusedEl.closest(".qe-img-card")?.dataset?.teBlk || ""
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

  return () => abortCtrl.abort();
}
