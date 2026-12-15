// Công cụ dùng chung cho TẤT CẢ các mục chỉnh sửa trong hệ thống:
// - Phân số toán học (\frac{tử}{mẫu}), căn bậc hai (\sqrt{...}), lũy thừa & ký hiệu toán
// - Trình tạo Kiểu gene chuẩn SGK GDPT 2018 (Độc lập, Liên kết/Hoán vị, Giới tính X/Y, Đa allele ABO, Phép lai)
// - Công thức Hóa sinh & Chỉ số trên/dưới
// Tự động xem trước trực tiếp bằng formatBioHtml() và chèn tại vị trí con trỏ của mọi ô input/textarea.

import { escapeHtml, formatBioHtml } from "./format.js";

export const BIO_MATH_GROUPS = {
  fraction: {
    label: "➗ Phân số & Toán",
    shortLabel: "Phân số",
    chips: [
      "\\frac{1}{2}",
      "\\frac{1}{4}",
      "\\frac{3}{4}",
      "\\frac{1}{8}",
      "\\frac{1}{16}",
      "\\frac{9}{16}",
      "\\frac{3}{16}",
      "\\frac{f}{2}",
      "\\frac{1 - f}{2}",
      "\\frac{A + T}{G + C}",
      "\\frac{N}{2}",
      "\\frac{2L}{3,4}",
      "\\frac{1}{2^n}",
      "\\sqrt{x}",
      "C_n^k",
      "2^n",
      "×",
      "÷",
      "±",
      "≈",
      "≤",
      "≥",
      "≠",
      "%",
    ],
  },
  genotype: {
    label: "🧬 Kiểu gene & Phép lai",
    shortLabel: "Kiểu gene",
    chips: [
      "AA",
      "Aa",
      "aa",
      "AaBb",
      "AaBbDd",
      "AABB",
      "aabb",
      "A-B-",
      "A-bb",
      "aaB-",
      "P:",
      "G_P:",
      "F_1:",
      "F_2:",
      "×",
      "→",
      "↔",
      "2n",
      "2n + 1",
      "2n - 1",
      "3n",
      "4n",
    ],
  },
  linked: {
    label: "⛓ Liên kết & Hoán vị",
    shortLabel: "Liên kết",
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
    label: "⚤ Giới tính (X, Y)",
    shortLabel: "X, Y",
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
    label: "🩸 Đa allele (ABO)",
    shortLabel: "Đa allele",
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
  biochem: {
    label: "⚗️ Hóa sinh & Chỉ số",
    shortLabel: "Hóa sinh",
    chips: [
      "5' → 3'",
      "3' → 5'",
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
      "α",
      "β",
      "γ",
      "Δ",
    ],
  },
};

export function insertSnippetIntoField(target, snippet, { smartSpace = true } = {}) {
  if (!target || !snippet) return false;
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? target.value.length;
  const before = target.value.slice(0, start);
  const after = target.value.slice(end);
  let ins = snippet;
  if (smartSpace) {
    const sepL = before && !/[\s(\[:\-+=]$/.test(before) && !/^[\s,.;:\)]/.test(snippet) ? " " : "";
    const sepR = after && !/^[\s,.;:\)]/.test(after) ? " " : "";
    ins = `${sepL}${snippet}${sepR}`;
  }
  target.value = before + ins + after;
  const pos = start + ins.length;
  target.focus();
  try {
    target.setSelectionRange(pos, pos);
  } catch {}
  target.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

export function mountBioMathToolbar(
  hostEl,
  {
    initialTab = "fraction",
    compact = false,
    title = "🧬 Công cụ chèn Kiểu gene & Phân số toán học",
    hint = "Đặt con trỏ vào bất kỳ ô nội dung, tiêu đề, đáp án, chú thích ảnh hoặc ô bảng nào rồi bấm chèn.",
    onInsert = () => {},
    onClose = null,
    onTabChange = null,
    showToast = () => {},
  } = {}
) {
  if (!hostEl) return { getTab: () => initialTab, setTab: () => {} };

  let activeTab = BIO_MATH_GROUPS[initialTab] ? initialTab : "fraction";

  const render = () => {
    const grp = BIO_MATH_GROUPS[activeTab] || BIO_MATH_GROUPS.fraction;
    hostEl.innerHTML = `
      <div class="card mock-geno-toolbar bmt-panel${compact ? " is-compact" : ""}" data-bmt-root="1">
        <div class="mock-geno-head">
          <div class="bmt-head-title">
            <strong style="font-size:${compact ? "0.82rem" : "0.86rem"};color:var(--primary);">${escapeHtml(title)}</strong>
            ${!compact && hint ? `<span style="font-size:0.75rem;color:var(--text-muted);margin-left:8px;">${escapeHtml(hint)}</span>` : ""}
          </div>
          <div class="mock-geno-tabs">
            ${Object.entries(BIO_MATH_GROUPS)
              .map(
                ([k, g]) => `
                  <button type="button" class="btn btn-sm ${activeTab === k ? "btn-primary" : "btn-secondary"}" data-bmt-tab="${k}">
                    ${compact ? g.shortLabel : g.label}
                  </button>
                `
              )
              .join("")}
            ${onClose ? `<button type="button" class="btn btn-sm btn-ghost" data-bmt-close="1" title="Ẩn thanh công cụ">✕</button>` : ""}
          </div>
        </div>

        ${activeTab === "fraction"
          ? `
              <div class="mock-geno-builder bmt-frac-builder">
                <span class="bmt-builder-lbl">Tạo phân số toán học:</span>
                <input type="text" class="form-control mock-geno-mini-inp bmt-wide-inp" data-bmt-fnum="1" value="1" placeholder="Tử số (VD: 3, A+T, 1-f)" />
                <span style="font-weight:900;color:var(--primary);">/</span>
                <input type="text" class="form-control mock-geno-mini-inp bmt-wide-inp" data-bmt-fden="1" value="4" placeholder="Mẫu số (VD: 4, G+C, 2^n)" />
                <span class="mock-geno-live-preview bmt-frac-preview" data-bmt-fprev="1">${formatBioHtml("\\frac{1}{4}")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-frac="1">Chèn phân số</button>
                <span class="bmt-vsep" aria-hidden="true"></span>
                <span class="bmt-builder-lbl">Căn bậc hai:</span>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-sqrt-in="1" value="q^2" placeholder="VD: 0,16" />
                <span class="mock-geno-live-preview" data-bmt-sqrt-prev="1">${formatBioHtml("\\sqrt{q^2}")}</span>
                <button type="button" class="btn btn-sm btn-secondary" data-bmt-ins-sqrt="1">Chèn √</button>
              </div>
            `
          : activeTab === "genotype"
          ? `
              <div class="mock-geno-builder">
                <span class="bmt-builder-lbl">Ghép kiểu gene / phép lai:</span>
                <select class="form-control mock-geno-mini-sel" data-bmt-gp1="1">
                  <option value="AA">AA</option><option value="Aa" selected>Aa</option><option value="aa">aa</option>
                </select>
                <select class="form-control mock-geno-mini-sel" data-bmt-gp2="1">
                  <option value="">(1 cặp)</option><option value="BB">BB</option><option value="Bb" selected>Bb</option><option value="bb">bb</option>
                </select>
                <select class="form-control mock-geno-mini-sel" data-bmt-gp3="1">
                  <option value="" selected>(2 cặp)</option><option value="DD">DD</option><option value="Dd">Dd</option><option value="dd">dd</option>
                </select>
                <span class="mock-geno-live-preview" data-bmt-gprev="1">${formatBioHtml("AaBb")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-geno="1">Chèn kiểu gene</button>
                <button type="button" class="btn btn-sm btn-secondary" data-bmt-ins-cross="1" title="Chèn phép lai tự thụ / lai hai cơ thể giống nhau">Chèn phép lai (×)</button>
              </div>
            `
          : activeTab === "linked"
          ? `
              <div class="mock-geno-builder">
                <span class="bmt-builder-lbl">Kiểu gene liên kết / hoán vị (2 gạch):</span>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-lnum="1" value="AB" placeholder="Tử (AB)" />
                <span style="font-weight:800;">/</span>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-lden="1" value="ab" placeholder="Mẫu (ab)" />
                <span class="mock-geno-live-preview" data-bmt-lprev="1">${formatBioHtml("AB/ab")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-linked="1">Chèn</button>
              </div>
            `
          : activeTab === "sex"
          ? `
              <div class="mock-geno-builder">
                <span class="bmt-builder-lbl">Kiểu gene liên kết giới tính:</span>
                <select class="form-control mock-geno-mini-sel" data-bmt-chr1="1"><option value="X">X</option><option value="Y">Y</option></select>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-sup1="1" value="A" placeholder="Mũ (A, DE)" />
                <select class="form-control mock-geno-mini-sel" data-bmt-chr2="1"><option value="X">X</option><option value="Y">Y</option><option value="">(Đơn)</option></select>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-sup2="1" value="a" placeholder="Mũ (a, de)" />
                <span class="mock-geno-live-preview" data-bmt-sprev="1">${formatBioHtml("X^AX^a")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-sex="1">Chèn</button>
              </div>
            `
          : activeTab === "multi"
          ? `
              <div class="mock-geno-builder">
                <span class="bmt-builder-lbl">Kiểu gene đa allele:</span>
                <select class="form-control mock-geno-mini-sel" data-bmt-mbase="1">
                  <option value="I">Nhóm máu I</option>
                  <option value="A">Allele A</option>
                  <option value="C">Màu lông C</option>
                </select>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-m1="1" value="A" placeholder="Allele 1" />
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-m2="1" value="B" placeholder="Allele 2" />
                <span class="mock-geno-live-preview" data-bmt-mprev="1">${formatBioHtml("I^AI^B")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-multi="1">Chèn</button>
              </div>
            `
          : `
              <div class="mock-geno-builder">
                <span class="bmt-builder-lbl">Ghép chỉ số trên / dưới:</span>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-ibase="1" value="C" placeholder="Cơ số" />
                <select class="form-control mock-geno-mini-sel" data-bmt-ipos="1">
                  <option value="_">Chỉ số dưới (_{...})</option>
                  <option value="^">Chỉ số trên (^{...})</option>
                </select>
                <input type="text" class="form-control mock-geno-mini-inp" data-bmt-iidx="1" value="5" placeholder="Chỉ số" />
                <span class="mock-geno-live-preview" data-bmt-iprev="1">${formatBioHtml("C_{5}")}</span>
                <button type="button" class="btn btn-sm btn-primary" data-bmt-ins-idx="1">Chèn</button>
              </div>
            `
        }

        <div class="mock-geno-chips">
          ${(grp.chips || [])
            .map(
              (tok) => `
                <button type="button" class="mock-geno-chip" data-bmt-chip="${escapeHtml(tok)}" title="Chèn ${escapeHtml(tok)}">
                  ${formatBioHtml(tok)}
                </button>
              `
            )
            .join("")}
        </div>
      </div>
    `;

    // Prevent stealing focus from active input on button click
    hostEl.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
    });

    hostEl.querySelector("[data-bmt-close]")?.addEventListener("click", () => onClose?.());

    hostEl.querySelectorAll("[data-bmt-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.bmtTab;
        onTabChange?.(activeTab);
        render();
      });
    });

    hostEl.querySelectorAll("[data-bmt-chip]").forEach((btn) => {
      btn.addEventListener("click", () => onInsert(btn.dataset.bmtChip));
    });

    // 1. Fraction & Sqrt builder
    const fnum = hostEl.querySelector("[data-bmt-fnum]");
    const fden = hostEl.querySelector("[data-bmt-fden]");
    const fprev = hostEl.querySelector("[data-bmt-fprev]");
    const syncFrac = () => {
      const n = (fnum?.value || "").trim() || "1";
      const d = (fden?.value || "").trim() || "2";
      if (fprev) fprev.innerHTML = formatBioHtml(`\\frac{${n}}{${d}}`);
    };
    fnum?.addEventListener("input", syncFrac);
    fden?.addEventListener("input", syncFrac);
    hostEl.querySelector("[data-bmt-ins-frac]")?.addEventListener("click", () => {
      const n = (fnum?.value || "").trim();
      const d = (fden?.value || "").trim();
      if (!n || !d) return showToast("Vui lòng nhập đầy đủ Tử số và Mẫu số (VD: 3 và 4).", "error");
      onInsert(`\\frac{${n}}{${d}}`);
    });

    const sqIn = hostEl.querySelector("[data-bmt-sqrt-in]");
    const sqPrev = hostEl.querySelector("[data-bmt-sqrt-prev]");
    const syncSqrt = () => {
      const v = (sqIn?.value || "").trim() || "x";
      if (sqPrev) sqPrev.innerHTML = formatBioHtml(`\\sqrt{${v}}`);
    };
    sqIn?.addEventListener("input", syncSqrt);
    hostEl.querySelector("[data-bmt-ins-sqrt]")?.addEventListener("click", () => {
      const v = (sqIn?.value || "").trim();
      if (!v) return showToast("Nhập biểu thức dưới dấu căn (VD: 0,16 hoặc q^2).", "error");
      onInsert(`\\sqrt{${v}}`);
    });

    // 2. Mendelian Genotype builder
    const gp1 = hostEl.querySelector("[data-bmt-gp1]");
    const gp2 = hostEl.querySelector("[data-bmt-gp2]");
    const gp3 = hostEl.querySelector("[data-bmt-gp3]");
    const gprev = hostEl.querySelector("[data-bmt-gprev]");
    const buildGeno = () => `${gp1?.value || "Aa"}${gp2?.value || ""}${gp3?.value || ""}`;
    const syncGeno = () => {
      if (gprev) gprev.innerHTML = formatBioHtml(buildGeno());
    };
    [gp1, gp2, gp3].forEach((el) => el?.addEventListener("change", syncGeno));
    hostEl.querySelector("[data-bmt-ins-geno]")?.addEventListener("click", () => onInsert(buildGeno()));
    hostEl.querySelector("[data-bmt-ins-cross]")?.addEventListener("click", () => {
      const g = buildGeno();
      onInsert(`${g} × ${g}`);
    });

    // 3. Linked genotype builder
    const lnum = hostEl.querySelector("[data-bmt-lnum]");
    const lden = hostEl.querySelector("[data-bmt-lden]");
    const lprev = hostEl.querySelector("[data-bmt-lprev]");
    const syncLinked = () => {
      const n = (lnum?.value || "").trim();
      const d = (lden?.value || "").trim();
      if (lprev) lprev.innerHTML = formatBioHtml(n && d ? `${n}/${d}` : n || d || "AB/ab");
    };
    lnum?.addEventListener("input", syncLinked);
    lden?.addEventListener("input", syncLinked);
    hostEl.querySelector("[data-bmt-ins-linked]")?.addEventListener("click", () => {
      const n = (lnum?.value || "").trim();
      const d = (lden?.value || "").trim();
      if (!n || !d) return showToast("Nhập đủ tử số và mẫu số kiểu gene (VD: AB và ab).", "error");
      onInsert(`${n}/${d}`);
    });

    // 4. Sex-linked builder
    const chr1 = hostEl.querySelector("[data-bmt-chr1]");
    const sup1 = hostEl.querySelector("[data-bmt-sup1]");
    const chr2 = hostEl.querySelector("[data-bmt-chr2]");
    const sup2 = hostEl.querySelector("[data-bmt-sup2]");
    const sprev = hostEl.querySelector("[data-bmt-sprev]");
    const buildSex = () => {
      const c1 = chr1?.value || "X";
      const s1 = (sup1?.value || "").trim();
      const c2 = chr2?.value || "";
      const s2 = (sup2?.value || "").trim();
      const fmt = (s) => (!s ? "" : s.length > 1 ? `^{${s}}` : `^${s}`);
      return `${c1}${fmt(s1)}${c2 ? c2 + fmt(s2) : ""}`;
    };
    const syncSex = () => {
      if (sprev) sprev.innerHTML = formatBioHtml(buildSex());
    };
    [chr1, sup1, chr2, sup2].forEach((el) => {
      el?.addEventListener("input", syncSex);
      el?.addEventListener("change", syncSex);
    });
    hostEl.querySelector("[data-bmt-ins-sex]")?.addEventListener("click", () => onInsert(buildSex()));

    // 5. Multi-allele builder
    const mbase = hostEl.querySelector("[data-bmt-mbase]");
    const m1 = hostEl.querySelector("[data-bmt-m1]");
    const m2 = hostEl.querySelector("[data-bmt-m2]");
    const mprev = hostEl.querySelector("[data-bmt-mprev]");
    const buildMulti = () => {
      const b = mbase?.value || "I";
      const a1 = (m1?.value || "").trim();
      const a2 = (m2?.value || "").trim();
      const sep = b === "A" ? "_" : "^";
      return (a1 ? `${b}${sep}${a1}` : "") + (a2 ? `${b}${sep}${a2}` : "") || "I^AI^B";
    };
    const syncMulti = () => {
      if (mprev) mprev.innerHTML = formatBioHtml(buildMulti());
    };
    [mbase, m1, m2].forEach((el) => {
      el?.addEventListener("input", syncMulti);
      el?.addEventListener("change", syncMulti);
    });
    hostEl.querySelector("[data-bmt-ins-multi]")?.addEventListener("click", () => onInsert(buildMulti()));

    // 6. Subscript / Superscript builder
    const ibase = hostEl.querySelector("[data-bmt-ibase]");
    const ipos = hostEl.querySelector("[data-bmt-ipos]");
    const iidx = hostEl.querySelector("[data-bmt-iidx]");
    const iprev = hostEl.querySelector("[data-bmt-iprev]");
    const buildIdx = () => {
      const b = (ibase?.value || "").trim() || "C";
      const p = ipos?.value || "_";
      const idx = (iidx?.value || "").trim();
      return idx ? `${b}${p}{${idx}}` : b;
    };
    const syncIdx = () => {
      if (iprev) iprev.innerHTML = formatBioHtml(buildIdx());
    };
    [ibase, ipos, iidx].forEach((el) => {
      el?.addEventListener("input", syncIdx);
      el?.addEventListener("change", syncIdx);
    });
    hostEl.querySelector("[data-bmt-ins-idx]")?.addEventListener("click", () => onInsert(buildIdx()));
  };

  render();
  return {
    getTab: () => activeTab,
    setTab: (next) => {
      if (BIO_MATH_GROUPS[next]) {
        activeTab = next;
        render();
      }
    },
  };
}
