// Trình phát Bài giảng tương tác PowerPoint có Lồng tiếng (Phương án 3B)
// Hỗ trợ phát giọng Thầy đã nhân bản 3B / thu âm trực tiếp / Web Speech API dự phòng,
// trình chiếu từng bước đồng bộ lời giảng, phóng to sơ đồ sinh học, câu hỏi Checkpoint & lưu tiến độ học sinh.

import { api, formatDuration, withBase } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";

let _activeAudio = null;
let _activeSpeechUtterance = null;
let _revealTimer = null;
let _watchTimer = null;
let _keyHandler = null;

export function stopInteractiveLectureAudio() {
  if (_activeAudio) {
    try {
      _activeAudio.pause();
      _activeAudio.src = "";
    } catch {}
    _activeAudio = null;
  }
  if (_activeSpeechUtterance && typeof window !== "undefined" && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
    _activeSpeechUtterance = null;
  }
  if (_revealTimer) {
    clearInterval(_revealTimer);
    _revealTimer = null;
  }
  if (_watchTimer) {
    clearInterval(_watchTimer);
    _watchTimer = null;
  }
  if (_keyHandler && typeof document !== "undefined") {
    document.removeEventListener("keydown", _keyHandler);
    _keyHandler = null;
  }
}

const SLIDE_KIND_META = {
  cover: { label: "Mở đầu bài giảng", cls: "is-cover", icon: "🎓" },
  objectives: { label: "Mục tiêu & Yêu cầu cần đạt", cls: "is-objectives", icon: "🎯" },
  diagram: { label: "Sơ đồ & Hình ảnh sinh học", cls: "is-diagram", icon: "🔬" },
  table: { label: "Bảng so sánh & Tổng hợp", cls: "is-table", icon: "📊" },
  question: { label: "Câu hỏi tương tác", cls: "is-question", icon: "💡" },
  summary: { label: "Tổng kết trọng tâm", cls: "is-summary", icon: "✨" },
  content: { label: "Nội dung bài giảng", cls: "is-content", icon: "📘" },
};

function audioSourceBadge(slide) {
  const src = String(slide?.audio_source || "");
  if (slide?.audio_url) {
    if (src.startsWith("voice_3b")) {
      return `<span class="ilp-voice-badge is-cloned">🎙 Giọng Thầy (AI 3B)</span>`;
    }
    if (src === "recorded") {
      return `<span class="ilp-voice-badge is-recorded">🎤 Giọng Thầy thu trực tiếp</span>`;
    }
    if (src === "pptx_embedded") {
      return `<span class="ilp-voice-badge is-cloned">🔊 Âm thanh từ PowerPoint</span>`;
    }
    return `<span class="ilp-voice-badge is-cloned">🎙 Đã lồng tiếng</span>`;
  }
  return `<span class="ilp-voice-badge is-fallback">🤖 Đọc thử trình duyệt (chưa tạo giọng 3B)</span>`;
}

function pickVietnameseVoice() {
  if (typeof window === "undefined" || !window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  return (
    voices.find((v) => /^vi/i.test(v.lang) && /linh|an|nam|minh|google|siri/i.test(v.name)) ||
    voices.find((v) => /^vi/i.test(v.lang)) ||
    null
  );
}

export function mountInteractiveLectureView(
  container,
  topic,
  {
    user = null,
    canManage = false,
    initialLectureUid = "",
    onOpenStudio = null,
    showToast = () => {},
  } = {}
) {
  if (!container) return;
  stopInteractiveLectureAudio();

  const state = {
    loadingList: true,
    lectures: [],
    studyLocked: false,
    lockedExamTitle: "",
    activeLecture: null,
    loadingDetail: false,
    slideIdx: 0,
    revealedBullets: 0,
    isPlaying: false,
    isMuted: false,
    playbackRate: 1.0,
    autoAdvance: true,
    showSubtitles: true,
    showToc: true,
    currentTime: 0,
    duration: 0,
    completedSlides: new Set(),
    checkpointAnswers: {}, // slideId -> { selectedIdx, checked, isCorrect }
    lightboxImg: "",
    watchAccumSec: 0,
  };

  function getVisibleSlides() {
    const raw = state.activeLecture?.slides || [];
    return raw.filter((s) => !s.hidden);
  }

  function getCurrentSlide() {
    const slides = getVisibleSlides();
    if (!slides.length) return null;
    const idx = Math.max(0, Math.min(slides.length - 1, state.slideIdx));
    state.slideIdx = idx;
    return slides[idx];
  }

  async function syncProgressToServer(forceDelta = 0) {
    if (!state.activeLecture || user?.role !== "student") return;
    const delta = state.watchAccumSec + forceDelta;
    state.watchAccumSec = 0;
    const cpOut = {};
    for (const [k, v] of Object.entries(state.checkpointAnswers)) {
      if (v && v.checked) {
        cpOut[k] = { selected_index: v.selectedIdx, is_correct: Boolean(v.isCorrect) };
      }
    }
    try {
      const res = await api.saveLectureProgress(state.activeLecture.lecture_uid, {
        completed_slides: Array.from(state.completedSlides),
        checkpoint_results: cpOut,
        last_slide_index: state.slideIdx,
        watch_seconds_delta: delta,
      });
      if (res?.progress && state.activeLecture) {
        state.activeLecture.my_progress = res.progress;
      }
    } catch {
      // Im lặng để không làm gián đoạn việc học
    }
  }

  function stopPlaybackOnly() {
    if (_activeAudio) {
      try {
        _activeAudio.pause();
      } catch {}
    }
    if (typeof window !== "undefined" && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    _activeSpeechUtterance = null;
    if (_revealTimer) {
      clearInterval(_revealTimer);
      _revealTimer = null;
    }
    state.isPlaying = false;
  }

  function updateProgressBarDom() {
    const fill = container.querySelector("#ilp-seek-fill");
    const timeEl = container.querySelector("#ilp-time-display");
    const rangeEl = container.querySelector("#ilp-seek-range");
    const pct = state.duration > 0 ? Math.min(100, (state.currentTime / state.duration) * 100) : 0;
    if (fill) fill.style.width = `${pct}%`;
    if (rangeEl && !rangeEl.matches(":active")) {
      rangeEl.value = String(Math.round(pct * 10));
    }
    if (timeEl) {
      timeEl.textContent = `${formatDuration(state.currentTime)} / ${formatDuration(state.duration)}`;
    }
    // Đồng bộ hiệu ứng hiện từng ý chính theo tiến độ âm thanh
    const slide = getCurrentSlide();
    const totalB = (slide?.bullets || []).length;
    if (totalB > 0 && state.duration > 0) {
      const targetReveal = Math.min(totalB, Math.max(1, Math.ceil(((state.currentTime + 0.5) / state.duration) * totalB)));
      if (targetReveal > state.revealedBullets) {
        state.revealedBullets = targetReveal;
        container.querySelectorAll(".ilp-bullet-item").forEach((el, idx) => {
          el.classList.toggle("is-revealed", idx < state.revealedBullets);
        });
      }
    }
  }

  function handleSlideFinished() {
    const slides = getVisibleSlides();
    const cur = getCurrentSlide();
    if (cur) {
      state.completedSlides.add(cur.index ?? state.slideIdx);
      state.revealedBullets = (cur.bullets || []).length;
      syncProgressToServer(0);
    }
    state.isPlaying = false;
    // Nếu slide hiện tại có câu hỏi Checkpoint chưa làm -> tạm dừng để HS trả lời!
    const cpState = cur ? state.checkpointAnswers[cur.id] : null;
    if (cur?.checkpoint && (!cpState || !cpState.checked)) {
      render();
      const cpEl = container.querySelector(".ilp-checkpoint-card");
      cpEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      showToast("💡 Hãy trả lời câu hỏi Checkpoint trên slide này trước khi tiếp tục nhé!", "info");
      return;
    }

    if (state.autoAdvance && state.slideIdx < slides.length - 1) {
      goToSlide(state.slideIdx + 1, { autoplay: true });
    } else {
      render();
    }
  }

  function playCurrentSlide() {
    const slide = getCurrentSlide();
    if (!slide) return;
    stopPlaybackOnly();

    const totalBullets = (slide.bullets || []).length;
    if (state.revealedBullets === 0 && totalBullets > 0) {
      state.revealedBullets = 1;
    }
    state.completedSlides.add(slide.index ?? state.slideIdx);

    if (slide.audio_url) {
      const url = withBase(slide.audio_url);
      if (!_activeAudio) {
        _activeAudio = new Audio();
      }
      if (_activeAudio.src !== new URL(url, window.location.origin).href) {
        _activeAudio.src = url;
        state.currentTime = 0;
      }
      _activeAudio.playbackRate = state.playbackRate;
      _activeAudio.muted = state.isMuted;

      _activeAudio.onloadedmetadata = () => {
        state.duration = Number.isFinite(_activeAudio.duration) ? _activeAudio.duration : (slide.estimated_seconds || 10);
        updateProgressBarDom();
      };
      _activeAudio.ontimeupdate = () => {
        if (!_activeAudio) return;
        state.currentTime = _activeAudio.currentTime || 0;
        if (Number.isFinite(_activeAudio.duration) && _activeAudio.duration > 0) {
          state.duration = _activeAudio.duration;
        }
        updateProgressBarDom();
      };
      _activeAudio.onended = () => {
        handleSlideFinished();
      };
      _activeAudio.onerror = () => {
        state.isPlaying = false;
        showToast("Không phát được tệp âm thanh slide này — đang chuyển sang giọng đọc dự phòng trình duyệt.", "warning");
        playFallbackSpeech(slide);
      };

      state.isPlaying = true;
      render();
      _activeAudio.play().catch(() => {
        state.isPlaying = false;
        render();
      });
      return;
    }

    // Dự phòng: Web Speech API tiếng Việt khi slide chưa tổng hợp giọng 3B
    playFallbackSpeech(slide);
  }

  function playFallbackSpeech(slide) {
    const txt = (slide.narration_script || slide.title || "").trim();
    const est = Math.max(4, Number(slide.estimated_seconds || 10));
    state.duration = est;
    state.currentTime = 0;

    if (!txt || typeof window === "undefined" || !window.speechSynthesis) {
      state.revealedBullets = (slide.bullets || []).length;
      state.isPlaying = false;
      render();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(txt);
      utt.lang = "vi-VN";
      utt.rate = state.playbackRate;
      utt.volume = state.isMuted ? 0 : 1;
      const viVoice = pickVietnameseVoice();
      if (viVoice) utt.voice = viVoice;

      const startedAt = Date.now();
      _revealTimer = setInterval(() => {
        const elapsed = ((Date.now() - startedAt) / 1000) * state.playbackRate;
        state.currentTime = Math.min(state.duration, elapsed);
        updateProgressBarDom();
      }, 250);

      utt.onend = () => {
        if (_revealTimer) {
          clearInterval(_revealTimer);
          _revealTimer = null;
        }
        state.currentTime = state.duration;
        updateProgressBarDom();
        handleSlideFinished();
      };
      utt.onerror = () => {
        if (_revealTimer) {
          clearInterval(_revealTimer);
          _revealTimer = null;
        }
        state.isPlaying = false;
        render();
      };

      _activeSpeechUtterance = utt;
      state.isPlaying = true;
      render();
      window.speechSynthesis.speak(utt);
    } catch {
      state.isPlaying = false;
      render();
    }
  }

  function togglePlayPause() {
    const slide = getCurrentSlide();
    if (!slide) return;
    if (state.isPlaying) {
      if (_activeAudio && slide.audio_url) {
        _activeAudio.pause();
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        try {
          window.speechSynthesis.cancel();
        } catch {}
      }
      if (_revealTimer) {
        clearInterval(_revealTimer);
        _revealTimer = null;
      }
      state.isPlaying = false;
      render();
    } else {
      if (_activeAudio && slide.audio_url && _activeAudio.src && _activeAudio.currentTime > 0 && !_activeAudio.ended) {
        _activeAudio.playbackRate = state.playbackRate;
        _activeAudio.muted = state.isMuted;
        state.isPlaying = true;
        render();
        _activeAudio.play().catch(() => {
          state.isPlaying = false;
          render();
        });
      } else {
        playCurrentSlide();
      }
    }
  }

  function goToSlide(nextIdx, { autoplay = false } = {}) {
    const slides = getVisibleSlides();
    if (!slides.length) return;
    const bounded = Math.max(0, Math.min(slides.length - 1, nextIdx));
    stopPlaybackOnly();
    if (_activeAudio) {
      _activeAudio.src = "";
    }
    state.slideIdx = bounded;
    state.currentTime = 0;
    const sl = slides[bounded];
    state.duration = Number(sl?.estimated_seconds || 10);
    const totalB = (sl?.bullets || []).length;
    state.revealedBullets = autoplay ? Math.min(1, totalB) : totalB;
    state.completedSlides.add(sl?.index ?? bounded);
    syncProgressToServer(0);
    if (autoplay) {
      playCurrentSlide();
    } else {
      render();
    }
  }

  async function openLecture(lectureUid) {
    stopPlaybackOnly();
    state.loadingDetail = true;
    render();
    try {
      const res = await api.getLecture(lectureUid);
      const lec = res.lecture;
      state.activeLecture = lec;
      const prog = lec.my_progress;
      state.completedSlides = new Set(Array.isArray(prog?.completed_slides) ? prog.completed_slides : [0]);
      state.checkpointAnswers = {};
      if (prog?.checkpoint_results && typeof prog.checkpoint_results === "object") {
        for (const [k, v] of Object.entries(prog.checkpoint_results)) {
          state.checkpointAnswers[k] = {
            selectedIdx: v.selected_index,
            checked: true,
            isCorrect: Boolean(v.is_correct),
          };
        }
      }
      const vis = getVisibleSlides();
      state.slideIdx = Math.min(Math.max(0, Number(prog?.last_slide_index || 0)), Math.max(0, vis.length - 1));
      const cur = getCurrentSlide();
      state.duration = Number(cur?.estimated_seconds || 10);
      state.currentTime = 0;
      state.revealedBullets = (cur?.bullets || []).length;
      state.completedSlides.add(cur?.index ?? state.slideIdx);

      // Đếm thời gian học bài giảng (lưu mỗi 20 giây)
      if (_watchTimer) clearInterval(_watchTimer);
      _watchTimer = setInterval(() => {
        if (state.activeLecture) {
          state.watchAccumSec += 5;
          if (state.watchAccumSec >= 20) {
            syncProgressToServer(0);
          }
        }
      }, 5000);

      // Phím tắt trình chiếu
      if (_keyHandler) document.removeEventListener("keydown", _keyHandler);
      _keyHandler = (e) => {
        if (!state.activeLecture) return;
        const tag = (e.target?.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select") return;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          goToSlide(state.slideIdx + 1, { autoplay: state.isPlaying });
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          goToSlide(state.slideIdx - 1, { autoplay: false });
        } else if (e.key === " " || e.code === "Space") {
          e.preventDefault();
          togglePlayPause();
        } else if (e.key === "Escape" && state.lightboxImg) {
          state.lightboxImg = "";
          render();
        }
      };
      document.addEventListener("keydown", _keyHandler);
    } catch (err) {
      showToast(err.message || "Không thể tải bài giảng tương tác.", "error");
    } finally {
      state.loadingDetail = false;
      render();
    }
  }

  async function loadList() {
    state.loadingList = true;
    render();
    try {
      const res = await api.listLectures(topic?.id || "", canManage);
      state.studyLocked = Boolean(res.study_locked_during_exam);
      state.lockedExamTitle = res.locked_exam_title || "";
      state.lectures = res.lectures || [];
      if (initialLectureUid && state.lectures.some((l) => l.lecture_uid === initialLectureUid)) {
        const target = initialLectureUid;
        initialLectureUid = "";
        await openLecture(target);
        return;
      }
    } catch (err) {
      showToast(err.message || "Không tải được danh sách bài giảng tương tác.", "error");
    } finally {
      state.loadingList = false;
      render();
    }
  }

  function renderCatalog() {
    const items = state.lectures;
    container.innerHTML = `
      <div class="ilp-catalog-wrap">
        <div class="card ilp-hero-card">
          <div class="ilp-hero-left">
            <span class="pill pill-primary">🎓 E-Learning tương tác · Giọng giảng Thầy (3B)</span>
            <h2 class="ilp-hero-title">Bài giảng tương tác — ${formatBioHtml(topic?.title || "Sinh học 12")}</h2>
            <p class="ilp-hero-desc">
              Học trực quan theo từng slide PowerPoint kèm giọng giảng bài của Thầy, hiệu ứng hiện ý chính từng bước, phóng to sơ đồ sinh học và câu hỏi Checkpoint kiểm tra ngay trong bài.
            </p>
          </div>
          ${canManage && typeof onOpenStudio === "function"
            ? `<div class="ilp-hero-actions">
                 <button type="button" class="btn btn-primary" id="btn-ilp-open-studio">
                   📤 Tải PowerPoint / Tạo bài giảng tương tác
                 </button>
               </div>`
            : ""
          }
        </div>

        ${state.loadingList
          ? `<div class="card" style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div><p style="margin:0;color:var(--text-muted);">Đang tải thư viện bài giảng tương tác...</p></div>`
          : state.studyLocked
          ? `<div class="card" style="text-align:center;padding:30px;border:1.5px solid #fca5a5;">
               <div style="font-size:2rem;margin-bottom:8px;">🔒</div>
               <h3 style="margin:0 0 6px;color:#991b1b;">Bài giảng đang tạm khóa trong giờ kiểm tra</h3>
               <p style="margin:0;color:var(--text-secondary);">Em đang làm bài kiểm tra lấy điểm${state.lockedExamTitle ? ` (${escapeHtml(state.lockedExamTitle)})` : ""}. Hãy nộp bài trước khi xem bài giảng.</p>
             </div>`
          : !items.length
          ? `<div class="card ilp-empty-card">
               <div class="ilp-empty-icon">🎞️</div>
               <h3>Chưa có bài giảng tương tác nào trong chủ đề này</h3>
               <p>
                 ${canManage
                   ? "Thầy có thể bấm nút bên dưới để tải file PowerPoint (.pptx) từ máy tính hoặc chọn trực tiếp các giáo án có sẵn trong thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong> — hệ thống sẽ tự động dựng bài giảng tương tác & lồng giọng Thầy!"
                   : "Thầy đang cập nhật bài giảng tương tác cho chủ đề này. Em có thể xem phần Nội dung bài học hoặc Video YouTube nhé!"}
               </p>
               ${canManage && typeof onOpenStudio === "function"
                 ? `<button type="button" class="btn btn-primary" id="btn-ilp-empty-studio">📤 Mở xưởng tạo Bài giảng PowerPoint ngay</button>`
                 : ""
               }
             </div>`
          : `<div class="ilp-card-grid">
               ${items
                 .map((lec) => {
                   const pct = lec.my_progress?.completion_pct || 0;
                   const audioPct = lec.slide_count > 0 ? Math.round((lec.audio_ready_count * 100) / lec.slide_count) : 0;
                   return `
                     <article class="card ilp-lecture-card" data-open-lecture="${escapeHtml(lec.lecture_uid)}">
                       <div class="ilp-lecture-card-top">
                         <div class="ilp-card-badges">
                           <span class="pill pill-primary">${lec.slide_count} slide</span>
                           ${lec.checkpoint_count > 0 ? `<span class="pill pill-amber">💡 ${lec.checkpoint_count} câu hỏi</span>` : ""}
                           ${lec.audio_ready_count > 0
                             ? `<span class="pill pill-green">🎙 Giọng Thầy (${lec.audio_ready_count}/${lec.slide_count})</span>`
                             : `<span class="pill pill-muted">🔊 Đọc AI trình duyệt</span>`
                           }
                           ${lec.status === "draft" ? `<span class="pill pill-red">Bản nháp</span>` : ""}
                         </div>
                         <h3 class="ilp-lecture-card-title">${formatBioHtml(lec.title)}</h3>
                         ${lec.subtitle ? `<p class="ilp-lecture-card-sub">${escapeHtml(lec.subtitle)}</p>` : ""}
                       </div>

                       <div class="ilp-lecture-card-foot">
                         ${user?.role === "student"
                           ? `<div class="ilp-card-prog">
                                <div class="ilp-card-prog-row">
                                  <span>Tiến độ của em</span>
                                  <strong>${pct}%</strong>
                                </div>
                                <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, pct)}%;"></div></div>
                              </div>`
                           : `<div style="font-size:0.78rem;color:var(--text-muted);">
                                Lồng tiếng: <strong>${audioPct}%</strong> · Nguồn: ${lec.source_type === "local_folder" ? "📁 GIÁO ÁN ĐIỆN TỬ" : "📤 Tải lên"}
                              </div>`
                         }
                         <div class="ilp-card-btns">
                           <button type="button" class="btn btn-primary btn-sm" data-play-lecture="${escapeHtml(lec.lecture_uid)}">▶ Vào học bài giảng</button>
                           ${canManage && typeof onOpenStudio === "function"
                             ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-lecture="${escapeHtml(lec.lecture_uid)}">✏️ Sửa / Lồng tiếng</button>`
                             : ""
                           }
                         </div>
                       </div>
                     </article>
                   `;
                 })
                 .join("")}
             </div>`
        }
      </div>
    `;

    container.querySelector("#btn-ilp-open-studio")?.addEventListener("click", () => onOpenStudio?.(""));
    container.querySelector("#btn-ilp-empty-studio")?.addEventListener("click", () => onOpenStudio?.(""));
    container.querySelectorAll("[data-play-lecture]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openLecture(btn.dataset.playLecture);
      });
    });
    container.querySelectorAll("[data-edit-lecture]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onOpenStudio?.(btn.dataset.editLecture);
      });
    });
    container.querySelectorAll("[data-open-lecture]").forEach((card) => {
      card.addEventListener("click", () => openLecture(card.dataset.openLecture));
    });
  }

  function renderPlayer() {
    const lec = state.activeLecture;
    const slides = getVisibleSlides();
    const slide = getCurrentSlide();
    if (!lec || !slide) {
      state.activeLecture = null;
      renderCatalog();
      return;
    }

    const kindInfo = SLIDE_KIND_META[slide.kind] || SLIDE_KIND_META.content;
    const totalSlides = slides.length;
    const compPct = Math.round(Math.min(100, (state.completedSlides.size * 100) / Math.max(1, totalSlides)));
    const cp = slide.checkpoint;
    const cpAns = state.checkpointAnswers[slide.id] || { selectedIdx: null, checked: false, isCorrect: false };
    const hasImages = (slide.images || []).length > 0;
    const hasBullets = (slide.bullets || []).length > 0;
    const hasTables = (slide.tables || []).length > 0;
    const pctSeek = state.duration > 0 ? Math.min(100, (state.currentTime / state.duration) * 100) : 0;

    container.innerHTML = `
      <div class="ilp-player-shell" id="ilp-player-shell">
        <!-- Thanh đầu trình phát -->
        <div class="ilp-topbar">
          <div class="ilp-topbar-left">
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-back">← Danh sách</button>
            <div class="ilp-title-group">
              <div class="ilp-title-main">${formatBioHtml(lec.title)}</div>
              <div class="ilp-title-sub">
                <span>Slide <strong>${state.slideIdx + 1}/${totalSlides}</strong></span>
                <span>·</span>
                <span>Đã xem <strong>${compPct}%</strong></span>
                ${audioSourceBadge(slide)}
              </div>
            </div>
          </div>
          <div class="ilp-topbar-right">
            ${canManage && typeof onOpenStudio === "function"
              ? `<button type="button" class="btn btn-soft btn-sm" id="ilp-btn-edit-studio">✏️ Sửa kịch bản / Lồng tiếng</button>`
              : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-toc" title="Ẩn/hiện mục lục slide">
              ${state.showToc ? "◧ Ẩn mục lục" : "◧ Mục lục"}
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-fullscreen" title="Toàn màn hình">⛶ Toàn màn hình</button>
          </div>
        </div>

        <!-- Khu vực trình chiếu chính -->
        <div class="ilp-stage-layout ${state.showToc ? "with-toc" : ""}">
          ${state.showToc
            ? `<aside class="ilp-toc-sidebar">
                 <div class="ilp-toc-head">Mục lục bài giảng (${totalSlides} slide)</div>
                 <div class="ilp-toc-list">
                   ${slides
                     .map((s, idx) => {
                       const visited = state.completedSlides.has(s.index ?? idx);
                       const isCur = idx === state.slideIdx;
                       return `
                         <button type="button" class="ilp-toc-item ${isCur ? "active" : ""} ${visited ? "visited" : ""}" data-toc-idx="${idx}">
                           <span class="ilp-toc-num">${idx + 1}</span>
                           <span class="ilp-toc-text">${escapeHtml(s.title || `Slide ${idx + 1}`)}</span>
                           <span class="ilp-toc-icons">
                             ${s.audio_url ? `<span title="Đã lồng tiếng giọng Thầy">🎙</span>` : ""}
                             ${s.checkpoint ? `<span title="Có câu hỏi tương tác">💡</span>` : ""}
                             ${visited ? `<span class="ilp-toc-check">✓</span>` : ""}
                           </span>
                         </button>
                       `;
                     })
                     .join("")}
                 </div>
               </aside>`
            : ""
          }

          <div class="ilp-stage-main">
            <div class="ilp-slide-canvas ${kindInfo.cls}">
              <div class="ilp-slide-head">
                <span class="ilp-kind-pill ${kindInfo.cls}">${kindInfo.icon} ${kindInfo.label}</span>
                <span class="ilp-slide-counter">Slide ${state.slideIdx + 1} / ${totalSlides}</span>
              </div>

              <h2 class="ilp-slide-title">${formatBioHtml(slide.title || `Slide ${state.slideIdx + 1}`)}</h2>
              ${slide.subtitle ? `<p class="ilp-slide-subtitle">${formatBioHtml(slide.subtitle)}</p>` : ""}

              <div class="ilp-slide-grid ${hasImages && (hasBullets || hasTables) ? "two-col" : ""}">
                ${hasBullets || hasTables
                  ? `<div class="ilp-slide-content-col">
                       ${hasBullets
                         ? `<div class="ilp-bullets-header">
                              <span>Nội dung trọng tâm</span>
                              ${state.revealedBullets < slide.bullets.length
                                ? `<button type="button" class="ilp-reveal-all-btn" id="ilp-btn-reveal-all">Hiện tất cả (${slide.bullets.length} ý)</button>`
                                : ""
                              }
                            </div>
                            <ul class="ilp-bullets-list">
                              ${slide.bullets
                                .map((b, bi) => {
                                  const rev = bi < state.revealedBullets;
                                  const lvl = Math.min(3, Math.max(0, Number(b.level || 0)));
                                  return `<li class="ilp-bullet-item lvl-${lvl} ${rev ? "is-revealed" : ""}" data-reveal-idx="${bi}">${formatBioHtml(b.text || "")}</li>`;
                                })
                                .join("")}
                            </ul>`
                         : ""
                       }
                       ${hasTables
                         ? slide.tables
                             .map(
                               (tbl) => `
                                 <div class="ilp-table-wrap">
                                   <table class="ilp-table">
                                     <thead>
                                       <tr>${(tbl[0] || []).map((cell) => `<th>${formatBioHtml(cell)}</th>`).join("")}</tr>
                                     </thead>
                                     <tbody>
                                       ${tbl
                                         .slice(1)
                                         .map((row) => `<tr>${row.map((cell) => `<td>${formatBioHtml(cell)}</td>`).join("")}</tr>`)
                                         .join("")}
                                     </tbody>
                                   </table>
                                 </div>
                               `
                             )
                             .join("")
                         : ""
                       }
                     </div>`
                  : ""
                }

                ${hasImages
                  ? `<div class="ilp-slide-media-col">
                       ${slide.images
                         .map(
                           (src, imIdx) => `
                             <figure class="ilp-figure" data-zoom-img="${escapeHtml(withBase(src))}" title="Bấm để phóng to hình minh họa">
                               <img src="${escapeHtml(withBase(src))}" alt="Hình minh họa slide ${state.slideIdx + 1} - ${imIdx + 1}" loading="lazy" />
                               <figcaption>🔍 Bấm để phóng to hình</figcaption>
                             </figure>
                           `
                         )
                         .join("")}
                     </div>`
                  : ""
                }
              </div>

              <!-- Câu hỏi Checkpoint tương tác ngay trên slide -->
              ${cp
                ? `<div class="ilp-checkpoint-card ${cpAns.checked ? (cpAns.isCorrect ? "is-correct" : "is-wrong") : ""}">
                     <div class="ilp-cp-head">
                       <span class="pill pill-amber">💡 CHECKPOINT TƯƠNG TÁC</span>
                       <span class="ilp-cp-hint">Trả lời câu hỏi để củng cố kiến thức ngay tại slide này</span>
                     </div>
                     <div class="ilp-cp-question">${formatBioHtml(cp.question || "")}</div>
                     <div class="ilp-cp-options">
                       ${(cp.options || [])
                         .map((opt, oi) => {
                           const letter = String.fromCharCode(65 + oi);
                           const isPicked = cpAns.selectedIdx === oi;
                           const isCorrOpt = cpAns.checked && Number(cp.correct_index) === oi;
                           const isWrongPick = cpAns.checked && isPicked && !isCorrOpt;
                           return `
                             <button type="button" class="ilp-cp-opt ${isPicked ? "selected" : ""} ${isCorrOpt ? "correct" : ""} ${isWrongPick ? "wrong" : ""}" data-cp-opt="${oi}" ${cpAns.checked ? "disabled" : ""}>
                               <span class="ilp-cp-letter">${letter}</span>
                               <span class="ilp-cp-opt-txt">${formatBioHtml(opt)}</span>
                             </button>
                           `;
                         })
                         .join("")}
                     </div>
                     <div class="ilp-cp-actions">
                       ${!cpAns.checked
                         ? `<button type="button" class="btn btn-primary btn-sm" id="ilp-btn-check-cp" ${cpAns.selectedIdx === null ? "disabled" : ""}>✓ Kiểm tra đáp án</button>`
                         : `<div class="ilp-cp-feedback">
                              <strong>${cpAns.isCorrect ? "🎉 Chính xác! Em hiểu bài rất tốt." : `📌 Chưa chính xác — Đáp án đúng là ${String.fromCharCode(65 + Number(cp.correct_index || 0))}.`}</strong>
                              ${cp.explanation ? `<p style="margin:4px 0 0;">${formatBioHtml(cp.explanation)}</p>` : ""}
                            </div>
                            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-retry-cp">Làm lại</button>`
                       }
                     </div>
                   </div>`
                : ""
              }
            </div>

            <!-- Thanh phụ đề đồng bộ lời giảng (CC) -->
            ${state.showSubtitles
              ? `<div class="ilp-subtitle-bar">
                   <span class="ilp-cc-tag">CC Lời giảng</span>
                   <p class="ilp-cc-text">${escapeHtml(slide.narration_script || "Chưa có lời giảng cho slide này.")}</p>
                 </div>`
              : ""
            }

            <!-- Thanh điều khiển E-Learning -->
            <div class="ilp-controls-dock">
              <div class="ilp-seek-row">
                <div class="ilp-seek-track">
                  <div class="ilp-seek-fill" id="ilp-seek-fill" style="width:${pctSeek}%;"></div>
                  <input type="range" id="ilp-seek-range" min="0" max="1000" value="${Math.round(pctSeek * 10)}" aria-label="Tiến độ bài giảng" />
                </div>
                <span class="ilp-time-display" id="ilp-time-display">${formatDuration(state.currentTime)} / ${formatDuration(state.duration)}</span>
              </div>

              <div class="ilp-controls-row">
                <div class="ilp-ctrl-group">
                  <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-prev" ${state.slideIdx <= 0 ? "disabled" : ""}>⏮ Slide trước</button>
                  <button type="button" class="btn btn-primary ilp-play-btn" id="ilp-btn-play">
                    ${state.isPlaying ? "⏸ Tạm dừng giảng" : "▶ Nghe Thầy giảng"}
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-replay" title="Nghe lại slide này">↻</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-next" ${state.slideIdx >= totalSlides - 1 ? "disabled" : ""}>Slide sau ⏭</button>
                </div>

                <div class="ilp-ctrl-group">
                  <label class="ilp-inline-ctrl" title="Tốc độ giảng bài">
                    <span>Tốc độ</span>
                    <select id="ilp-speed-sel" class="form-control form-control-sm">
                      ${[0.85, 1.0, 1.15, 1.25, 1.5]
                        .map((r) => `<option value="${r}" ${Math.abs(state.playbackRate - r) < 0.01 ? "selected" : ""}>${r}x</option>`)
                        .join("")}
                    </select>
                  </label>
                  <label class="ilp-inline-chk" title="Tự động chuyển sang slide tiếp theo khi giảng xong">
                    <input type="checkbox" id="ilp-auto-adv" ${state.autoAdvance ? "checked" : ""} />
                    <span>Tự chuyển</span>
                  </label>
                  <button type="button" class="btn btn-sm ${state.showSubtitles ? "btn-soft" : "btn-secondary"}" id="ilp-btn-cc" title="Bật/tắt phụ đề lời giảng">CC</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-mute" title="Bật/tắt âm thanh">${state.isMuted ? "🔇" : "🔊"}</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        ${state.lightboxImg
          ? `<div class="ilp-lightbox" id="ilp-lightbox">
               <button type="button" class="ilp-lightbox-close" id="ilp-lightbox-close">✕ Đóng</button>
               <img src="${escapeHtml(state.lightboxImg)}" alt="Phóng to hình ảnh bài giảng" />
             </div>`
          : ""
        }
      </div>
    `;

    // Events
    container.querySelector("#ilp-btn-back")?.addEventListener("click", () => {
      syncProgressToServer(0);
      stopInteractiveLectureAudio();
      state.activeLecture = null;
      loadList();
    });
    container.querySelector("#ilp-btn-edit-studio")?.addEventListener("click", () => {
      stopInteractiveLectureAudio();
      onOpenStudio?.(lec.lecture_uid);
    });
    container.querySelector("#ilp-btn-toc")?.addEventListener("click", () => {
      state.showToc = !state.showToc;
      render();
    });
    container.querySelector("#ilp-btn-fullscreen")?.addEventListener("click", () => {
      const shell = container.querySelector("#ilp-player-shell");
      if (!shell) return;
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        shell.requestFullscreen?.().catch(() => {});
      }
    });

    container.querySelectorAll("[data-toc-idx]").forEach((btn) => {
      btn.addEventListener("click", () => goToSlide(Number(btn.dataset.tocIdx || 0), { autoplay: false }));
    });

    container.querySelector("#ilp-btn-reveal-all")?.addEventListener("click", () => {
      state.revealedBullets = (slide.bullets || []).length;
      render();
    });

    container.querySelectorAll("[data-reveal-idx]").forEach((li) => {
      li.addEventListener("click", () => {
        const idx = Number(li.dataset.revealIdx || 0);
        if (idx >= state.revealedBullets) {
          state.revealedBullets = idx + 1;
          render();
        }
      });
    });

    container.querySelectorAll("[data-zoom-img]").forEach((fig) => {
      fig.addEventListener("click", () => {
        state.lightboxImg = fig.dataset.zoomImg || "";
        render();
      });
    });
    container.querySelector("#ilp-lightbox-close")?.addEventListener("click", () => {
      state.lightboxImg = "";
      render();
    });
    container.querySelector("#ilp-lightbox")?.addEventListener("click", (e) => {
      if (e.target.id === "ilp-lightbox") {
        state.lightboxImg = "";
        render();
      }
    });

    // Checkpoint events
    container.querySelectorAll("[data-cp-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const oi = Number(btn.dataset.cpOpt);
        state.checkpointAnswers[slide.id] = { selectedIdx: oi, checked: false, isCorrect: false };
        render();
      });
    });
    container.querySelector("#ilp-btn-check-cp")?.addEventListener("click", () => {
      const curA = state.checkpointAnswers[slide.id];
      if (!curA || curA.selectedIdx === null) return;
      const isCorr = Number(curA.selectedIdx) === Number(cp?.correct_index);
      state.checkpointAnswers[slide.id] = { selectedIdx: curA.selectedIdx, checked: true, isCorrect: isCorr };
      syncProgressToServer(0);
      render();
    });
    container.querySelector("#ilp-btn-retry-cp")?.addEventListener("click", () => {
      state.checkpointAnswers[slide.id] = { selectedIdx: null, checked: false, isCorrect: false };
      render();
    });

    // Dock controls
    container.querySelector("#ilp-btn-play")?.addEventListener("click", togglePlayPause);
    container.querySelector("#ilp-btn-prev")?.addEventListener("click", () => goToSlide(state.slideIdx - 1, { autoplay: false }));
    container.querySelector("#ilp-btn-next")?.addEventListener("click", () => goToSlide(state.slideIdx + 1, { autoplay: false }));
    container.querySelector("#ilp-btn-replay")?.addEventListener("click", () => {
      state.currentTime = 0;
      if (_activeAudio) _activeAudio.currentTime = 0;
      playCurrentSlide();
    });
    container.querySelector("#ilp-speed-sel")?.addEventListener("change", (e) => {
      state.playbackRate = Number(e.target.value) || 1.0;
      if (_activeAudio) _activeAudio.playbackRate = state.playbackRate;
    });
    container.querySelector("#ilp-auto-adv")?.addEventListener("change", (e) => {
      state.autoAdvance = e.target.checked;
    });
    container.querySelector("#ilp-btn-cc")?.addEventListener("click", () => {
      state.showSubtitles = !state.showSubtitles;
      render();
    });
    container.querySelector("#ilp-btn-mute")?.addEventListener("click", () => {
      state.isMuted = !state.isMuted;
      if (_activeAudio) _activeAudio.muted = state.isMuted;
      render();
    });
    container.querySelector("#ilp-seek-range")?.addEventListener("input", (e) => {
      const frac = Number(e.target.value || 0) / 1000;
      if (_activeAudio && slide.audio_url && Number.isFinite(_activeAudio.duration) && _activeAudio.duration > 0) {
        _activeAudio.currentTime = frac * _activeAudio.duration;
        state.currentTime = _activeAudio.currentTime;
        updateProgressBarDom();
      }
    });
  }

  function render() {
    if (state.loadingDetail) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:42px;"><div class="spinner" style="margin:0 auto 12px;"></div><p style="margin:0;color:var(--text-muted);">Đang mở bài giảng tương tác...</p></div>`;
      return;
    }
    if (state.activeLecture) {
      renderPlayer();
    } else {
      renderCatalog();
    }
  }

  loadList();
}
