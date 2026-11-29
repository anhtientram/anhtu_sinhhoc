// Component phân trang chuẩn Ant Design (React antd Table Pagination)
// Hỗ trợ:
// - Hiển thị tổng số mục (VD: "Hiển thị 1–10 / 128 mục")
// - Nút Trang trước / Trang sau, đánh số trang thông minh kèm nút nhảy nhanh ••• (±5 trang)
// - Bộ chọn số mục / trang (10 / 20 / 50 / 100 / trang)
// - Ô nhảy nhanh tới số trang (showQuickJumper) khi có > 1 trang

export const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

export function createPaginationStore(defaults = {}) {
  const state = new Map();

  function getState(key, defaultPageSize = 10) {
    if (!state.has(key)) {
      const initSize = Number(defaults[key]?.pageSize || defaultPageSize) || 10;
      state.set(key, { page: 1, pageSize: initSize });
    }
    return state.get(key);
  }

  return {
    get(key, defaultPageSize = 10) {
      return getState(key, defaultPageSize);
    },
    setPage(key, page, defaultPageSize = 10) {
      const st = getState(key, defaultPageSize);
      const next = Math.max(1, parseInt(String(page || 1), 10) || 1);
      st.page = next;
    },
    setPageSize(key, pageSize) {
      const st = getState(key, pageSize);
      const nextSize = Math.max(1, parseInt(String(pageSize || 10), 10) || 10);
      st.pageSize = nextSize;
      st.page = 1;
    },
    resetPage(key) {
      if (state.has(key)) {
        state.get(key).page = 1;
      }
    },
    resetPages(keys = []) {
      keys.forEach((k) => {
        if (state.has(k)) state.get(k).page = 1;
      });
    },
    paginate(key, list = [], defaultPageSize = 10) {
      const arr = Array.isArray(list) ? list : [];
      const st = getState(key, defaultPageSize);
      const total = arr.length;
      const pageSize = Math.max(1, Number(st.pageSize) || defaultPageSize || 10);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(Math.max(1, Number(st.page) || 1), totalPages);
      st.page = page;
      st.pageSize = pageSize;
      const startIndex = (page - 1) * pageSize;
      const items = arr.slice(startIndex, startIndex + pageSize);
      const start = total === 0 ? 0 : startIndex + 1;
      const end = total === 0 ? 0 : Math.min(total, startIndex + items.length);
      return {
        key,
        items,
        page,
        pageSize,
        total,
        totalPages,
        startIndex,
        start,
        end,
      };
    },
  };
}

function buildAntdPageTokens(current, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const tokens = [1];
  let left = Math.max(2, current - 1);
  let right = Math.min(totalPages - 1, current + 1);

  if (current <= 4) {
    left = 2;
    right = 5;
  } else if (current >= totalPages - 3) {
    left = totalPages - 4;
    right = totalPages - 1;
  }

  if (left > 2) tokens.push("prev5");
  for (let p = left; p <= right; p += 1) tokens.push(p);
  if (right < totalPages - 1) tokens.push("next5");
  tokens.push(totalPages);
  return tokens;
}

export function renderAntdPagination(
  pageInfo,
  {
    unitLabel = "mục",
    sizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
    showQuickJumper = true,
    compact = false,
  } = {}
) {
  const { key, page, pageSize, total, totalPages, start, end } = pageInfo;
  if (total === 0) return "";

  const opts = Array.from(new Set([...sizeOptions, pageSize])).sort((a, b) => a - b);
  const tokens = buildAntdPageTokens(page, totalPages);

  return `
    <div class="antd-pagination${compact ? " is-compact" : ""}" data-pg-bar="${key}" role="navigation" aria-label="Phân trang bảng">
      <div class="antd-pg-total">
        Hiển thị <strong>${start}–${end}</strong> / <strong>${total}</strong> ${unitLabel}
      </div>

      <div class="antd-pg-controls">
        <ul class="antd-pg-list">
          <li>
            <button type="button"
                    class="antd-pg-btn antd-pg-nav"
                    data-pg-key="${key}"
                    data-pg-goto="${Math.max(1, page - 1)}"
                    ${page <= 1 ? "disabled" : ""}
                    title="Trang trước"
                    aria-label="Trang trước">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
          </li>
          ${tokens
            .map((tok) => {
              if (tok === "prev5") {
                const target = Math.max(1, page - 5);
                return `
                  <li>
                    <button type="button"
                            class="antd-pg-btn antd-pg-ellipsis"
                            data-pg-key="${key}"
                            data-pg-goto="${target}"
                            title="Lùi 5 trang (tới trang ${target})"
                            aria-label="Lùi 5 trang">
                      <span class="antd-pg-dots">•••</span>
                      <span class="antd-pg-jump-arrow">«</span>
                    </button>
                  </li>
                `;
              }
              if (tok === "next5") {
                const target = Math.min(totalPages, page + 5);
                return `
                  <li>
                    <button type="button"
                            class="antd-pg-btn antd-pg-ellipsis"
                            data-pg-key="${key}"
                            data-pg-goto="${target}"
                            title="Tiến 5 trang (tới trang ${target})"
                            aria-label="Tiến 5 trang">
                      <span class="antd-pg-dots">•••</span>
                      <span class="antd-pg-jump-arrow">»</span>
                    </button>
                  </li>
                `;
              }
              const isAct = tok === page;
              return `
                <li>
                  <button type="button"
                          class="antd-pg-btn${isAct ? " is-active" : ""}"
                          data-pg-key="${key}"
                          data-pg-goto="${tok}"
                          ${isAct ? 'aria-current="page"' : ""}>
                    ${tok}
                  </button>
                </li>
              `;
            })
            .join("")}
          <li>
            <button type="button"
                    class="antd-pg-btn antd-pg-nav"
                    data-pg-key="${key}"
                    data-pg-goto="${Math.min(totalPages, page + 1)}"
                    ${page >= totalPages ? "disabled" : ""}
                    title="Trang sau"
                    aria-label="Trang sau">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </button>
          </li>
        </ul>

        <label class="antd-pg-sizer" title="Số mục hiển thị trên mỗi trang">
          <select class="antd-pg-size-select" data-pg-size-key="${key}" aria-label="Số mục mỗi trang">
            ${opts
              .map((sz) => `<option value="${sz}" ${sz === pageSize ? "selected" : ""}>${sz} / trang</option>`)
              .join("")}
          </select>
        </label>

        ${showQuickJumper && totalPages > 1
          ? `
            <label class="antd-pg-jumper" title="Nhập số trang rồi nhấn Enter">
              <span>Đến trang</span>
              <input type="number"
                     min="1"
                     max="${totalPages}"
                     class="antd-pg-jump-input"
                     data-pg-jump-key="${key}"
                     data-pg-max="${totalPages}"
                     placeholder="${page}"
                     aria-label="Chuyển nhanh đến trang" />
            </label>
          `
          : ""
        }
      </div>
    </div>
  `;
}

export function bindAntdPaginationEvents(rootEl, store, onChange) {
  if (!rootEl || !store) return;

  rootEl.querySelectorAll("[data-pg-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      const key = btn.dataset.pgKey;
      const target = parseInt(btn.dataset.pgGoto || "1", 10) || 1;
      const cur = store.get(key);
      if (cur.page === target) return;
      const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
      store.setPage(key, target);
      onChange?.(key, prevScrollY);
    });
  });

  rootEl.querySelectorAll("[data-pg-size-key]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const key = sel.dataset.pgSizeKey;
      const nextSize = parseInt(sel.value || "10", 10) || 10;
      const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
      store.setPageSize(key, nextSize);
      onChange?.(key, prevScrollY);
    });
  });

  rootEl.querySelectorAll("[data-pg-jump-key]").forEach((inp) => {
    const commit = () => {
      const raw = String(inp.value || "").trim();
      if (!raw) return;
      const key = inp.dataset.pgJumpKey;
      const maxP = parseInt(inp.dataset.pgMax || "1", 10) || 1;
      const parsed = Math.min(maxP, Math.max(1, parseInt(raw, 10) || 1));
      inp.value = "";
      const prevScrollY = typeof window !== "undefined" ? window.scrollY : 0;
      store.setPage(key, parsed);
      onChange?.(key, prevScrollY);
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      }
    });
    inp.addEventListener("blur", commit);
  });
}
