// Trình phát Video Bài giảng tương tác 16:9 đồng bộ Hiệu ứng PowerPoint & Giọng nói đồng nhất (Phương án C)
// - Gom toàn bộ slide vào 1 khung Video 16:9 liền mạch với 1 thanh timeline liên tục toàn bài giảng.
// - Hiệu ứng xuất hiện trên khung video chạy đúng trình tự trước → sau của file PowerPoint (<p:timing>),
//   khớp chính xác từng mốc thời gian (`step_cues`) của file giọng nói đồng nhất (.m4a/.mp3).
// - CHẤM DỨT lỗi mỗi thiết bị đọc 1 kiểu: KHÔNG tự động dùng Web Speech API lệch giọng giữa các máy.

import { api, formatDuration, withBase } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";

let _activeAudio = null;
let _silentTimer = null;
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
  if (_silentTimer) {
    clearInterval(_silentTimer);
    _silentTimer = null;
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

function audioSourceBadge(slide) {
  const src = String(slide?.audio_source || "");
  if (slide?.audio_url) {
    if (src === "voicestudio") {
      return `<span class="ilp-voice-badge is-cloned">🎙 VoiceStudio (Đồng nhất mọi máy)</span>`;
    }
    if (src === "edge_tts") {
      return `<span class="ilp-voice-badge is-cloned">🎙 Giọng Việt chuẩn (Đồng nhất mọi máy)</span>`;
    }
    if (src.startsWith("voice_3b")) {
      return `<span class="ilp-voice-badge is-cloned">🎙 Giọng Thầy 3B (Đồng nhất mọi máy)</span>`;
    }
    if (src === "recorded") {
      return `<span class="ilp-voice-badge is-recorded">🎤 Giọng Thầy thu trực tiếp</span>`;
    }
    if (src === "pptx_embedded") {
      return `<span class="ilp-voice-badge is-cloned">🔊 Âm thanh gốc PowerPoint</span>`;
    }
    return `<span class="ilp-voice-badge is-cloned">🎙 Âm thanh đồng nhất</span>`;
  }
  return `<span class="ilp-voice-badge is-fallback">🔇 Chưa tạo giọng đồng nhất (chạy hiệu ứng tự động)</span>`;
}

function computeSlideDuration(slide) {
  if (!slide) return 8;
  const audDur = Number(slide.audio_duration_sec || 0);
  if (audDur > 0.5) return audDur;
  const cues = Array.isArray(slide.step_cues) ? slide.step_cues : [];
  if (cues.length) {
    const lastEnd = Number(cues[cues.length - 1]?.end_sec || 0);
    if (lastEnd > 0.5) return lastEnd;
  }
  return Math.max(4, Number(slide.estimated_seconds || 10));
}

function buildLectureTimeline(slides) {
  let cursor = 0;
  const segments = slides.map((sl, idx) => {
    const dur = computeSlideDuration(sl);
    const seg = {
      slideIdx: idx,
      slideId: sl.id,
      title: sl.title || `Slide ${idx + 1}`,
      startSec: cursor,
      endSec: cursor + dur,
      durSec: dur,
      hasCheckpoint: Boolean(sl.checkpoint),
      hasAudio: Boolean(sl.audio_url),
    };
    cursor += dur;
    return seg;
  });
  return { segments, totalSec: Math.max(1, cursor) };
}

function getSlideCues(slide, durSec) {
  const rawCues = Array.isArray(slide?.step_cues) ? slide.step_cues : [];
  if (rawCues.length) return rawCues;
  const steps = Array.isArray(slide?.timeline_steps) ? slide.timeline_steps : [];
  if (steps.length) {
    const per = durSec / steps.length;
    return steps.map((st, i) => ({
      step: Number(st.step ?? i),
      start_sec: i * per,
      end_sec: (i + 1) * per,
      text: st.script || "",
    }));
  }
  return [{ step: 0, start_sec: 0, end_sec: durSec, text: slide?.narration_script || "" }];
}

function resolveCueForTime(cues, localSec) {
  if (!cues || !cues.length) return { step: 0, text: "", cueIdx: 0 };
  let picked = cues[0];
  let pickedIdx = 0;
  for (let i = 0; i < cues.length; i++) {
    if (localSec + 0.08 >= Number(cues[i].start_sec || 0)) {
      picked = cues[i];
      pickedIdx = i;
    } else {
      break;
    }
  }
  return { step: Number(picked.step ?? pickedIdx), text: picked.text || "", cueIdx: pickedIdx };
}

function buildSlideBgStyle(slide) {
  const bg = slide?.slide_bg || {};
  if (bg.type === "color" && bg.color) {
    return `background:${bg.color};`;
  }
  if (bg.type === "gradient" && bg.from && bg.to) {
    return `background:linear-gradient(135deg, ${bg.from} 0%, ${bg.to} 100%);`;
  }
  if (bg.type === "image" && bg.url) {
    return `background:url('${escapeHtml(withBase(bg.url))}') center/cover no-repeat;`;
  }
  if (slide?.kind === "cover") {
    return `background:linear-gradient(135deg, #0b252b 0%, #0f4c46 58%, #107c78 100%);color:#ffffff;`;
  }
  return `background:linear-gradient(180deg, #ffffff 0%, #f7fbfb 100%);`;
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
    viewMode: "video", // "video" (1 khung video 16:9 hiệu ứng PPTX) | "reading"
    slideIdx: 0,
    localTime: 0,
    slideDuration: 10,
    activeStep: 0,
    activeSubtitle: "",
    isPlaying: false,
    isMuted: false,
    playbackRate: 1.0,
    showSubtitles: true,
    showToc: false,
    checkpointModalOpen: false,
    completedSlides: new Set(),
    checkpointAnswers: {},
    lightboxImg: "",
    watchAccumSec: 0,
    transitionClass: "",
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

  function getTimeline() {
    return buildLectureTimeline(getVisibleSlides());
  }

  function getGlobalTime() {
    const tl = getTimeline();
    const seg = tl.segments[state.slideIdx];
    if (!seg) return 0;
    return Math.min(tl.totalSec, seg.startSec + Math.min(seg.durSec, state.localTime));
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
    } catch {}
  }

  function stopPlaybackOnly() {
    if (_activeAudio) {
      try {
        _activeAudio.pause();
      } catch {}
    }
    if (_silentTimer) {
      clearInterval(_silentTimer);
      _silentTimer = null;
    }
    state.isPlaying = false;
  }

  // Cập nhật mượt 60fps hiệu ứng PowerPoint + phụ đề + thanh timeline KHÔNG cần render lại toàn bộ DOM!
  function syncVisualStateToDom() {
    const slide = getCurrentSlide();
    if (!slide) return;
    const cues = getSlideCues(slide, state.slideDuration);
    const { step, text } = resolveCueForTime(cues, state.localTime);
    state.activeStep = step;
    if (text) state.activeSubtitle = text;

    // 1. Kích hoạt hiệu ứng xuất hiện / nhấn mạnh / biến mất trên từng phần tử trong khung 16:9
    container.querySelectorAll("[data-v-enter-step]").forEach((el) => {
      const enterStep = Number(el.dataset.vEnterStep || 0);
      const exitStepRaw = el.dataset.vExitStep;
      const exitStep = exitStepRaw !== undefined && exitStepRaw !== "" ? Number(exitStepRaw) : null;
      const emphRaw = el.dataset.vEmphSteps || "";
      const emphList = emphRaw ? emphRaw.split(",").map(Number) : [];

      const visible = step >= enterStep && (exitStep === null || step < exitStep);
      const exited = exitStep !== null && step >= exitStep;
      const isEmph = emphList.includes(step);
      const isFresh = enterStep > 0 && step === enterStep;

      el.classList.toggle("is-v-visible", visible);
      el.classList.toggle("is-v-exited", exited);
      el.classList.toggle("is-v-emph", isEmph);
      el.classList.toggle("is-v-active-step", isFresh);
    });

    // 2. Hiệu ứng từng gạch đầu dòng (<p:pRg>) bên trong hộp chữ
    container.querySelectorAll("[data-p-enter-step]").forEach((pEl) => {
      const pEnter = Number(pEl.dataset.pEnterStep || 0);
      pEl.classList.toggle("is-v-visible", step >= pEnter);
      pEl.classList.toggle("is-v-active-step", pEnter > 0 && step === pEnter);
    });

    // 3. Fallback cho slide cũ (không có canvas_elements)
    const fallbackItems = container.querySelectorAll(".ilp-legacy-step-item");
    if (fallbackItems.length) {
      const revealCnt = Math.min(
        fallbackItems.length,
        Math.max(1, Math.ceil(((state.localTime + 0.4) / Math.max(1, state.slideDuration)) * fallbackItems.length))
      );
      fallbackItems.forEach((it, idx) => {
        it.classList.toggle("is-v-visible", idx < revealCnt);
      });
    }

    // 4. Cập nhật thanh phụ đề CC & chỉ báo bước hiệu ứng
    const ccEl = container.querySelector("#ilp-video-cc-text");
    if (ccEl) {
      ccEl.textContent = state.activeSubtitle || slide.narration_script || "";
    }
    const stepBadge = container.querySelector("#ilp-step-pill");
    if (stepBadge) {
      const totalSteps = Math.max(1, cues.length);
      const curNum = Math.min(totalSteps, cues.findIndex((c) => Number(c.step) === step) + 1 || 1);
      stepBadge.textContent = `Slide ${state.slideIdx + 1}/${getVisibleSlides().length} · Bước ${curNum}/${totalSteps}`;
    }

    // 5. Cập nhật thanh timeline Video toàn bài giảng (00:00 → Tổng thời lượng)
    const tl = getTimeline();
    const gTime = getGlobalTime();
    const gPct = tl.totalSec > 0 ? Math.min(100, (gTime / tl.totalSec) * 100) : 0;
    const fillEl = container.querySelector("#ilp-seek-fill");
    const rangeEl = container.querySelector("#ilp-seek-range");
    const timeEl = container.querySelector("#ilp-time-display");
    if (fillEl) fillEl.style.width = `${gPct}%`;
    if (rangeEl && !rangeEl.matches(":active")) {
      rangeEl.value = String(Math.round(gPct * 10));
    }
    if (timeEl) {
      timeEl.textContent = `${formatDuration(gTime)} / ${formatDuration(tl.totalSec)}`;
    }
  }

  function handleSlideFinished() {
    const slides = getVisibleSlides();
    const cur = getCurrentSlide();
    if (cur) {
      state.completedSlides.add(cur.index ?? state.slideIdx);
      syncProgressToServer(0);
    }
    stopPlaybackOnly();

    // Nếu slide có Checkpoint chưa làm -> mở Overlay Checkpoint ngay trong khung Video!
    const cpState = cur ? state.checkpointAnswers[cur.id] : null;
    if (cur?.checkpoint && (!cpState || !cpState.checked)) {
      state.checkpointModalOpen = true;
      render();
      return;
    }

    // Tự động chuyển mượt sang slide tiếp theo như 1 video liên tục!
    if (state.slideIdx < slides.length - 1) {
      goToSlide(state.slideIdx + 1, { autoplay: true, startSec: 0, transition: true });
    } else {
      showToast("🎉 Em đã xem hoàn thành toàn bộ Video bài giảng tương tác!", "success");
      render();
    }
  }

  function playCurrentSlide(startAtSec = null) {
    const slide = getCurrentSlide();
    if (!slide) return;
    stopPlaybackOnly();
    state.checkpointModalOpen = false;
    state.completedSlides.add(slide.index ?? state.slideIdx);
    if (startAtSec !== null && Number.isFinite(startAtSec)) {
      state.localTime = Math.max(0, startAtSec);
    }

    if (slide.audio_url) {
      const url = withBase(slide.audio_url);
      if (!_activeAudio) {
        _activeAudio = new Audio();
      }
      const absUrl = new URL(url, window.location.origin).href;
      if (_activeAudio.src !== absUrl) {
        _activeAudio.src = url;
      }
      _activeAudio.playbackRate = state.playbackRate;
      _activeAudio.muted = state.isMuted;

      const seekIfNeeded = () => {
        if (!_activeAudio) return;
        if (Number.isFinite(_activeAudio.duration) && _activeAudio.duration > 0.2) {
          state.slideDuration = _activeAudio.duration;
          slide.audio_duration_sec = _activeAudio.duration;
        }
        if (state.localTime > 0.05 && state.localTime < state.slideDuration - 0.15) {
          try {
            _activeAudio.currentTime = state.localTime;
          } catch {}
        }
        syncVisualStateToDom();
      };

      _activeAudio.onloadedmetadata = seekIfNeeded;
      _activeAudio.ontimeupdate = () => {
        if (!_activeAudio) return;
        state.localTime = _activeAudio.currentTime || 0;
        if (Number.isFinite(_activeAudio.duration) && _activeAudio.duration > 0.2) {
          state.slideDuration = _activeAudio.duration;
        }
        syncVisualStateToDom();
      };
      _activeAudio.onended = () => {
        handleSlideFinished();
      };
      _activeAudio.onerror = () => {
        stopPlaybackOnly();
        showToast("Không tải được tệp âm thanh slide này — đang chạy hiệu ứng trình chiếu tự động.", "warning");
        playSilentAnimationTimer();
      };

      state.isPlaying = true;
      render();
      syncVisualStateToDom();
      if (_activeAudio.readyState >= 1) {
        seekIfNeeded();
      }
      _activeAudio.play().catch(() => {
        state.isPlaying = false;
        render();
      });
      return;
    }

    // Không dùng Web Speech API lệch giọng giữa các thiết bị -> chạy đồng hồ hiệu ứng PowerPoint mượt mà!
    playSilentAnimationTimer();
  }

  function playSilentAnimationTimer() {
    const slide = getCurrentSlide();
    if (!slide) return;
    state.slideDuration = computeSlideDuration(slide);
    state.isPlaying = true;
    render();
    syncVisualStateToDom();

    let lastTick = performance.now();
    _silentTimer = setInterval(() => {
      const now = performance.now();
      const dt = ((now - lastTick) / 1000) * state.playbackRate;
      lastTick = now;
      state.localTime += dt;
      if (state.localTime >= state.slideDuration) {
        state.localTime = state.slideDuration;
        syncVisualStateToDom();
        handleSlideFinished();
      } else {
        syncVisualStateToDom();
      }
    }, 80);
  }

  function togglePlayPause() {
    const slide = getCurrentSlide();
    if (!slide) return;
    if (state.isPlaying) {
      stopPlaybackOnly();
      render();
      syncVisualStateToDom();
    } else {
      playCurrentSlide(state.localTime >= state.slideDuration - 0.2 ? 0 : state.localTime);
    }
  }

  function goToSlide(nextIdx, { autoplay = false, startSec = 0, transition = false } = {}) {
    const slides = getVisibleSlides();
    if (!slides.length) return;
    const bounded = Math.max(0, Math.min(slides.length - 1, nextIdx));
    stopPlaybackOnly();
    if (_activeAudio) {
      _activeAudio.src = "";
    }
    state.slideIdx = bounded;
    state.checkpointModalOpen = false;
    const sl = slides[bounded];
    state.slideDuration = computeSlideDuration(sl);
    state.localTime = Math.max(0, Math.min(state.slideDuration - 0.1, startSec));
    const cues = getSlideCues(sl, state.slideDuration);
    const curCue = resolveCueForTime(cues, state.localTime);
    state.activeStep = autoplay ? curCue.step : (startSec > 0 ? curCue.step : cues[cues.length - 1]?.step ?? 0);
    state.activeSubtitle = curCue.text || sl.narration_script || "";
    state.transitionClass = transition ? "is-slide-entering" : "";
    state.completedSlides.add(sl?.index ?? bounded);
    syncProgressToServer(0);

    if (autoplay) {
      playCurrentSlide(state.localTime);
    } else {
      render();
      syncVisualStateToDom();
    }
  }

  function seekToGlobalSeconds(targetGlobalSec) {
    const tl = getTimeline();
    const clamped = Math.max(0, Math.min(tl.totalSec - 0.05, targetGlobalSec));
    const seg = tl.segments.find((s) => clamped >= s.startSec && clamped <= s.endSec) || tl.segments[tl.segments.length - 1];
    if (!seg) return;
    const localOffset = Math.max(0, clamped - seg.startSec);
    const wasPlaying = state.isPlaying;
    if (seg.slideIdx === state.slideIdx) {
      state.localTime = localOffset;
      if (_activeAudio && getCurrentSlide()?.audio_url && Number.isFinite(_activeAudio.duration)) {
        try {
          _activeAudio.currentTime = Math.min(_activeAudio.duration - 0.05, localOffset);
        } catch {}
      }
      syncVisualStateToDom();
    } else {
      goToSlide(seg.slideIdx, { autoplay: wasPlaying, startSec: localOffset, transition: false });
    }
  }

  function stepAnimation(delta) {
    const slide = getCurrentSlide();
    if (!slide) return;
    const cues = getSlideCues(slide, state.slideDuration);
    if (!cues.length) return;
    const curIdx = cues.findIndex((c) => Number(c.step) === state.activeStep);
    const nextIdx = (curIdx < 0 ? 0 : curIdx) + delta;
    if (nextIdx < 0) {
      if (state.slideIdx > 0) goToSlide(state.slideIdx - 1, { autoplay: state.isPlaying });
      return;
    }
    if (nextIdx >= cues.length) {
      if (state.slideIdx < getVisibleSlides().length - 1) {
        goToSlide(state.slideIdx + 1, { autoplay: state.isPlaying, transition: true });
      }
      return;
    }
    const targetSec = Number(cues[nextIdx].start_sec || 0);
    state.localTime = targetSec;
    if (_activeAudio && slide.audio_url && Number.isFinite(_activeAudio.duration)) {
      try {
        _activeAudio.currentTime = Math.min(_activeAudio.duration - 0.05, targetSec);
      } catch {}
    }
    syncVisualStateToDom();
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
      state.slideDuration = computeSlideDuration(cur);
      state.localTime = 0;
      state.activeStep = 0;
      state.activeSubtitle = cur?.narration_script || "";
      state.checkpointModalOpen = false;
      state.completedSlides.add(cur?.index ?? state.slideIdx);

      if (_watchTimer) clearInterval(_watchTimer);
      _watchTimer = setInterval(() => {
        if (state.activeLecture && state.isPlaying) {
          state.watchAccumSec += 5;
          if (state.watchAccumSec >= 20) {
            syncProgressToServer(0);
          }
        }
      }, 5000);

      if (_keyHandler) document.removeEventListener("keydown", _keyHandler);
      _keyHandler = (e) => {
        if (!state.activeLecture) return;
        const tag = (e.target?.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select") return;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          stepAnimation(1);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          stepAnimation(-1);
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
      syncVisualStateToDom();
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
            <span class="pill pill-primary">🎬 Video Bài giảng tương tác 16:9 · Hiệu ứng PowerPoint &amp; Giọng đồng nhất</span>
            <h2 class="ilp-hero-title">Bài giảng tương tác — ${formatBioHtml(topic?.title || "Sinh học 12")}</h2>
            <p class="ilp-hero-desc">
              Trình chiếu liền mạch trong 1 khung Video 16:9 duy nhất theo đúng trình tự hiệu ứng trên PowerPoint, lồng giọng tiếng Việt đồng nhất trên mọi thiết bị và tích hợp câu hỏi Checkpoint ngay trong video.
            </p>
          </div>
          ${canManage && typeof onOpenStudio === "function"
            ? `<div class="ilp-hero-actions">
                 <button type="button" class="btn btn-primary" id="btn-ilp-open-studio">
                   📤 Tải PowerPoint / Tạo Video bài giảng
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
               <div class="ilp-empty-icon">🎬</div>
               <h3>Chưa có video bài giảng tương tác nào trong chủ đề này</h3>
               <p>
                 ${canManage
                   ? "Thầy có thể bấm nút bên dưới để tải file PowerPoint (.pptx) hoặc lấy trực tiếp từ thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong> — hệ thống tự đọc trình tự hiệu ứng &amp; tạo giọng đọc đồng nhất trên mọi thiết bị!"
                   : "Thầy đang cập nhật video bài giảng tương tác cho chủ đề này. Em có thể xem phần Nội dung bài học hoặc Video YouTube nhé!"}
               </p>
               ${canManage && typeof onOpenStudio === "function"
                 ? `<button type="button" class="btn btn-primary" id="btn-ilp-empty-studio">📤 Mở xưởng tạo Video PowerPoint ngay</button>`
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
                           <span class="pill pill-primary">🎬 ${lec.slide_count} phân cảnh</span>
                           ${lec.checkpoint_count > 0 ? `<span class="pill pill-amber">💡 ${lec.checkpoint_count} Checkpoint</span>` : ""}
                           ${lec.audio_ready_count > 0
                             ? `<span class="pill pill-green">🎙 Giọng đồng nhất (${lec.audio_ready_count}/${lec.slide_count})</span>`
                             : `<span class="pill pill-muted">🔇 Chưa tạo giọng</span>`
                           }
                         </div>
                         <h3 class="ilp-lecture-card-title">${formatBioHtml(lec.title)}</h3>
                         ${lec.subtitle ? `<p class="ilp-lecture-card-sub">${escapeHtml(lec.subtitle)}</p>` : ""}
                       </div>

                       <div class="ilp-lecture-card-foot">
                         ${user?.role === "student"
                           ? `<div class="ilp-card-prog">
                                <div class="ilp-card-prog-row">
                                  <span>Tiến độ xem video</span>
                                  <strong>${pct}%</strong>
                                </div>
                                <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, pct)}%;"></div></div>
                              </div>`
                           : `<div style="font-size:0.78rem;color:var(--text-muted);">
                                Giọng đồng nhất: <strong>${audioPct}%</strong> · Nguồn: ${lec.source_type === "local_folder" ? "📁 GIÁO ÁN ĐIỆN TỬ" : "📤 Tải lên"}
                              </div>`
                         }
                         <div class="ilp-card-btns">
                           <button type="button" class="btn btn-primary btn-sm" data-play-lecture="${escapeHtml(lec.lecture_uid)}">▶ Xem Video bài giảng</button>
                           ${canManage && typeof onOpenStudio === "function"
                             ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-lecture="${escapeHtml(lec.lecture_uid)}">✏️ Sửa / Tạo giọng</button>`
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

  function renderVideoStageHtml(slide) {
    const els = Array.isArray(slide.canvas_elements) ? slide.canvas_elements : [];
    const bgStyle = buildSlideBgStyle(slide);
    const isCover = slide.kind === "cover" && (!slide.slide_bg || slide.slide_bg.type === "default");

    // Chế độ 1: Slide có tọa độ PowerPoint + cây hiệu ứng <p:timing> -> dựng nguyên khung trình chiếu 16:9!
    if (els.length > 0) {
      return `
        <div class="ilp-video-slide-surface ${state.transitionClass}" style="${bgStyle}">
          ${els
            .map((el) => {
              const enterStep = Number(el.enter_step || 0);
              const enterEff = escapeHtml(el.enter_effect || "fade_up");
              const exitAttr = el.exit_step !== null && el.exit_step !== undefined ? `data-v-exit-step="${el.exit_step}"` : "";
              const emphAttr = (el.emph_steps || []).length ? `data-v-emph-steps="${el.emph_steps.join(",")}"` : "";
              const stylePos = `left:${el.x}%;top:${el.y}%;width:${el.w}%;min-height:${Math.min(el.h, 92)}%;max-height:${Math.min(98 - el.y, Math.max(el.h + 6, 22))}%;z-index:${el.z || 1};`;

              if (el.kind === "image") {
                return `
                  <div class="ilp-v-el ilp-v-img-el eff-${enterEff}" data-v-enter-step="${enterStep}" ${exitAttr} ${emphAttr} style="${stylePos}" data-zoom-img="${escapeHtml(withBase(el.url))}">
                    <img src="${escapeHtml(withBase(el.url))}" alt="Hình minh họa PowerPoint" />
                  </div>
                `;
              }

              if (el.kind === "table") {
                const rows = el.rows || [];
                return `
                  <div class="ilp-v-el ilp-v-table-el eff-${enterEff}" data-v-enter-step="${enterStep}" ${exitAttr} ${emphAttr} style="${stylePos}">
                    <table class="ilp-v-table">
                      <thead><tr>${(rows[0] || []).map((c) => `<th>${formatBioHtml(c)}</th>`).join("")}</tr></thead>
                      <tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${formatBioHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
                    </table>
                  </div>
                `;
              }

              // Hộp văn bản (hỗ trợ cả hiệu ứng cả hộp LẪN hiệu ứng từng đoạn <p:pRg>!)
              const bgPill = el.bg_color ? `background:${escapeHtml(el.bg_color)};padding:1.2cqw 1.6cqw;border-radius:1cqw;` : "";
              const paras = el.paragraphs || [];
              const hasParaAnim = paras.some((p) => Number(p.enter_step || 0) > 0);
              const roleCls = el.role === "title" ? "is-role-title" : el.role === "subtitle" ? "is-role-sub" : "";

              return `
                <div class="ilp-v-el ilp-v-text-el ${roleCls} eff-${enterEff}" data-v-enter-step="${hasParaAnim ? 0 : enterStep}" ${exitAttr} ${emphAttr} style="${stylePos}${bgPill}">
                  ${paras
                    .map((p) => {
                      const pEnter = Number(p.enter_step || 0);
                      const pEff = escapeHtml(p.enter_effect || "fade_up");
                      const fz = Number(p.font_cqw || (el.role === "title" ? 2.8 : 1.75));
                      const pColor = p.color && !(isCover && p.color === "#0f172a") ? `color:${escapeHtml(p.color)};` : "";
                      const pWeight = p.bold ? "font-weight:700;" : "";
                      const pItalic = p.italic ? "font-style:italic;" : "";
                      const pAlign = p.align ? `text-align:${escapeHtml(p.align)};` : "";
                      const pIndent = p.level > 0 ? `padding-left:${p.level * 2}cqw;` : "";
                      const pAnimAttrs = hasParaAnim
                        ? `class="ilp-v-para eff-${pEff}" data-p-enter-step="${pEnter}"`
                        : `class="ilp-v-para is-v-visible"`;
                      return `<div ${pAnimAttrs} style="font-size:${fz}cqw;${pColor}${pWeight}${pItalic}${pAlign}${pIndent}">${formatBioHtml(p.text || "")}</div>`;
                    })
                    .join("")}
                </div>
              `;
            })
            .join("")}
        </div>
      `;
    }

    // Chế độ dự phòng cho bài giảng cũ chưa lưu tọa độ PowerPoint -> vẫn trình chiếu gọn trong 1 khung 16:9!
    return `
      <div class="ilp-video-slide-surface ilp-v-legacy-layout ${state.transitionClass}" style="${bgStyle}">
        <div class="ilp-v-legacy-title">${formatBioHtml(slide.title || `Slide ${state.slideIdx + 1}`)}</div>
        ${slide.subtitle ? `<div class="ilp-v-legacy-sub">${formatBioHtml(slide.subtitle)}</div>` : ""}
        <div class="ilp-v-legacy-body ${(slide.images || []).length ? "has-media" : ""}">
          <div class="ilp-v-legacy-points">
            ${(slide.bullets || [])
              .slice(0, 7)
              .map((b) => `<div class="ilp-legacy-step-item eff-fade_up">${formatBioHtml(b.text || "")}</div>`)
              .join("")}
          </div>
          ${(slide.images || []).length
            ? `<div class="ilp-v-legacy-media">
                 <img src="${escapeHtml(withBase(slide.images[0]))}" alt="Minh họa" data-zoom-img="${escapeHtml(withBase(slide.images[0]))}" />
               </div>`
            : ""
          }
        </div>
      </div>
    `;
  }

  function renderCheckpointOverlayHtml(slide) {
    const cp = slide?.checkpoint;
    if (!cp || !state.checkpointModalOpen) return "";
    const cpAns = state.checkpointAnswers[slide.id] || { selectedIdx: null, checked: false, isCorrect: false };
    return `
      <div class="ilp-video-cp-overlay">
        <div class="ilp-video-cp-box ${cpAns.checked ? (cpAns.isCorrect ? "is-correct" : "is-wrong") : ""}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
            <span class="pill pill-amber">💡 CHECKPOINT TƯƠNG TÁC TRONG VIDEO</span>
            <button type="button" class="btn btn-ghost btn-sm" id="ilp-cp-skip" style="font-size:0.76rem;">Bỏ qua ✕</button>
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
                   <strong>${cpAns.isCorrect ? "🎉 Chính xác! Em hiểu bài rất tốt." : `📌 Đáp án đúng là ${String.fromCharCode(65 + Number(cp.correct_index || 0))}.`}</strong>
                   ${cp.explanation ? `<p style="margin:3px 0 0;">${formatBioHtml(cp.explanation)}</p>` : ""}
                 </div>
                 <div style="display:flex;gap:8px;">
                   <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-retry-cp">Làm lại</button>
                   <button type="button" class="btn btn-primary btn-sm" id="ilp-btn-continue-video">▶ Tiếp tục xem video →</button>
                 </div>`
            }
          </div>
        </div>
      </div>
    `;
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

    const tl = getTimeline();
    const gTime = getGlobalTime();
    const gPct = tl.totalSec > 0 ? Math.min(100, (gTime / tl.totalSec) * 100) : 0;
    const compPct = Math.round(Math.min(100, (state.completedSlides.size * 100) / Math.max(1, slides.length)));

    container.innerHTML = `
      <div class="ilp-player-shell is-cinema" id="ilp-player-shell">
        <!-- Thanh tiêu đề trình phát Video -->
        <div class="ilp-topbar">
          <div class="ilp-topbar-left">
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-back">← Danh sách</button>
            <div class="ilp-title-group">
              <div class="ilp-title-main">${formatBioHtml(lec.title)}</div>
              <div class="ilp-title-sub">
                <span>${slides.length} phân cảnh · Thời lượng ${formatDuration(tl.totalSec)}</span>
                <span>·</span>
                <span>Tiến độ <strong>${compPct}%</strong></span>
                ${audioSourceBadge(slide)}
              </div>
            </div>
          </div>
          <div class="ilp-topbar-right">
            <div class="segmented" style="padding:2px;">
              <button type="button" class="seg-btn ${state.viewMode === "video" ? "active" : ""}" id="ilp-mode-video" style="padding:4px 10px;font-size:0.76rem;">🎬 Khung Video 16:9</button>
              <button type="button" class="seg-btn ${state.viewMode === "reading" ? "active" : ""}" id="ilp-mode-reading" style="padding:4px 10px;font-size:0.76rem;">📖 Chế độ Đọc</button>
            </div>
            ${canManage && typeof onOpenStudio === "function"
              ? `<button type="button" class="btn btn-soft btn-sm" id="ilp-btn-edit-studio">✏️ Sửa kịch bản / Giọng nói</button>`
              : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-toc">◧ Mục lục</button>
            <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-fullscreen">⛶ Toàn màn hình</button>
          </div>
        </div>

        <div class="ilp-stage-layout ${state.showToc ? "with-toc" : ""}">
          ${state.showToc
            ? `<aside class="ilp-toc-sidebar">
                 <div class="ilp-toc-head">Phân cảnh Video (${slides.length} slide)</div>
                 <div class="ilp-toc-list">
                   ${tl.segments
                     .map((seg, idx) => {
                       const visited = state.completedSlides.has(slides[idx]?.index ?? idx);
                       const isCur = idx === state.slideIdx;
                       return `
                         <button type="button" class="ilp-toc-item ${isCur ? "active" : ""} ${visited ? "visited" : ""}" data-toc-idx="${idx}">
                           <span class="ilp-toc-num">${idx + 1}</span>
                           <span class="ilp-toc-text">${escapeHtml(seg.title)}</span>
                           <span class="ilp-toc-icons">
                             <span style="font-size:0.68rem;color:var(--text-muted);">${formatDuration(seg.startSec)}</span>
                             ${seg.hasCheckpoint ? `<span title="Có Checkpoint">💡</span>` : ""}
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
            ${state.viewMode === "video"
              ? `
                <!-- KHUNG VIDEO 16:9 DUY NHẤT (CHẠY HIỆU ỨNG POWERPOINT THEO TRÌNH TỰ TRƯỚC-SAU) -->
                <div class="ilp-video-cinema-box" id="ilp-video-cinema-box">
                  <div class="ilp-video-frame" id="ilp-video-frame">
                    ${renderVideoStageHtml(slide)}

                    <!-- Huy hiệu bước hiệu ứng góc trên -->
                    <div class="ilp-video-hud-top">
                      <span class="ilp-video-step-pill" id="ilp-step-pill">Slide ${state.slideIdx + 1}/${slides.length}</span>
                      ${slide.has_pptx_animations ? `<span class="ilp-video-anim-pill">✨ Hiệu ứng gốc PPTX</span>` : ""}
                    </div>

                    <!-- Nút Play lớn giữa màn hình khi đang tạm dừng -->
                    ${!state.isPlaying && !state.checkpointModalOpen
                      ? `<button type="button" class="ilp-big-play-overlay" id="ilp-big-play" aria-label="Phát video bài giảng">
                           <span class="ilp-big-play-circle">▶</span>
                         </button>`
                      : ""
                    }

                    <!-- Phụ đề CC nổi dưới đáy khung video -->
                    ${state.showSubtitles
                      ? `<div class="ilp-video-cc-overlay">
                           <span id="ilp-video-cc-text">${escapeHtml(state.activeSubtitle || slide.narration_script || "")}</span>
                         </div>`
                      : ""
                    }

                    <!-- Overlay câu hỏi Checkpoint ngay trong khung video -->
                    ${renderCheckpointOverlayHtml(slide)}
                  </div>

                  <!-- THANH ĐIỀU KHIỂN VIDEO THỐNG NHẤT TOÀN BÀI GIẢNG -->
                  <div class="ilp-video-dock">
                    <div class="ilp-seek-row">
                      <div class="ilp-seek-track is-video-track">
                        <div class="ilp-seek-fill" id="ilp-seek-fill" style="width:${gPct}%;"></div>
                        ${tl.segments
                          .slice(1)
                          .map((seg) => {
                            const leftPct = (seg.startSec / tl.totalSec) * 100;
                            return `<span class="ilp-chapter-tick" style="left:${leftPct}%;" title="Slide ${seg.slideIdx + 1}: ${escapeHtml(seg.title)}"></span>`;
                          })
                          .join("")}
                        ${tl.segments
                          .filter((seg) => seg.hasCheckpoint)
                          .map((seg) => {
                            const leftPct = (seg.endSec / tl.totalSec) * 100;
                            return `<span class="ilp-cp-marker" style="left:${Math.min(99, leftPct)}%;" title="Câu hỏi Checkpoint tại cuối Slide ${seg.slideIdx + 1}"></span>`;
                          })
                          .join("")}
                        <input type="range" id="ilp-seek-range" min="0" max="1000" value="${Math.round(gPct * 10)}" aria-label="Tua video bài giảng" />
                      </div>
                      <span class="ilp-time-display is-dark" id="ilp-time-display">${formatDuration(gTime)} / ${formatDuration(tl.totalSec)}</span>
                    </div>

                    <div class="ilp-controls-row">
                      <div class="ilp-ctrl-group">
                        <button type="button" class="ilp-vbtn" id="ilp-btn-prev" title="Slide trước" ${state.slideIdx <= 0 ? "disabled" : ""}>⏮</button>
                        <button type="button" class="ilp-vbtn" id="ilp-btn-step-prev" title="Hiệu ứng trước (←)">◂ Bước</button>
                        <button type="button" class="ilp-vbtn is-primary" id="ilp-btn-play">
                          ${state.isPlaying ? "⏸ Tạm dừng" : "▶ Phát Video"}
                        </button>
                        <button type="button" class="ilp-vbtn" id="ilp-btn-step-next" title="Hiệu ứng tiếp theo (→)">Bước ▸</button>
                        <button type="button" class="ilp-vbtn" id="ilp-btn-next" title="Slide sau" ${state.slideIdx >= slides.length - 1 ? "disabled" : ""}>⏭</button>
                      </div>

                      <div class="ilp-ctrl-group">
                        <select id="ilp-speed-sel" class="ilp-vselect" title="Tốc độ phát video">
                          ${[0.85, 1.0, 1.15, 1.25, 1.5]
                            .map((r) => `<option value="${r}" ${Math.abs(state.playbackRate - r) < 0.01 ? "selected" : ""}>${r}x</option>`)
                            .join("")}
                        </select>
                        <button type="button" class="ilp-vbtn ${state.showSubtitles ? "is-on" : ""}" id="ilp-btn-cc" title="Bật/tắt phụ đề">CC</button>
                        <button type="button" class="ilp-vbtn" id="ilp-btn-mute" title="Bật/tắt âm thanh">${state.isMuted ? "🔇" : "🔊"}</button>
                        ${slide.checkpoint
                          ? `<button type="button" class="ilp-vbtn is-amber" id="ilp-btn-open-cp" title="Mở câu hỏi Checkpoint slide này">💡 Checkpoint</button>`
                          : ""
                        }
                      </div>
                    </div>
                  </div>
                </div>
              `
              : `
                <!-- CHẾ ĐỘ ĐỌC CHI TIẾT & PHÓNG TO SƠ ĐỒ -->
                <div class="ilp-slide-canvas">
                  <div class="ilp-slide-head">
                    <span class="ilp-kind-pill">📖 Slide ${state.slideIdx + 1} / ${slides.length}</span>
                    <div style="display:flex;gap:6px;">
                      <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-prev" ${state.slideIdx <= 0 ? "disabled" : ""}>← Trước</button>
                      <button type="button" class="btn btn-primary btn-sm" id="ilp-btn-play">${state.isPlaying ? "⏸ Tạm dừng" : "▶ Nghe giảng"}</button>
                      <button type="button" class="btn btn-secondary btn-sm" id="ilp-btn-next" ${state.slideIdx >= slides.length - 1 ? "disabled" : ""}>Sau →</button>
                    </div>
                  </div>
                  <h2 class="ilp-slide-title">${formatBioHtml(slide.title || `Slide ${state.slideIdx + 1}`)}</h2>
                  ${slide.subtitle ? `<p class="ilp-slide-subtitle">${formatBioHtml(slide.subtitle)}</p>` : ""}
                  <div class="ilp-slide-grid ${(slide.images || []).length && ((slide.bullets || []).length || (slide.tables || []).length) ? "two-col" : ""}">
                    <div>
                      ${(slide.bullets || []).length
                        ? `<ul class="ilp-bullets-list">${slide.bullets.map((b) => `<li class="ilp-bullet-item is-revealed lvl-${Math.min(3, b.level || 0)}">${formatBioHtml(b.text || "")}</li>`).join("")}</ul>`
                        : ""
                      }
                      ${(slide.tables || [])
                        .map(
                          (tbl) => `<div class="ilp-table-wrap"><table class="ilp-table"><thead><tr>${(tbl[0] || []).map((c) => `<th>${formatBioHtml(c)}</th>`).join("")}</tr></thead><tbody>${tbl.slice(1).map((r) => `<tr>${r.map((c) => `<td>${formatBioHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
                        )
                        .join("")}
                    </div>
                    ${(slide.images || []).length
                      ? `<div class="ilp-slide-media-col">
                           ${slide.images.map((src) => `<figure class="ilp-figure" data-zoom-img="${escapeHtml(withBase(src))}"><img src="${escapeHtml(withBase(src))}" alt="Hình minh họa" /><figcaption>🔍 Bấm để phóng to</figcaption></figure>`).join("")}
                         </div>`
                      : ""
                    }
                  </div>
                  <div class="ilp-subtitle-bar" style="margin-top:14px;">
                    <span class="ilp-cc-tag">Lời giảng</span>
                    <p class="ilp-cc-text">${escapeHtml(slide.narration_script || "")}</p>
                  </div>
                </div>
              `
            }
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
    container.querySelector("#ilp-mode-video")?.addEventListener("click", () => {
      state.viewMode = "video";
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-mode-reading")?.addEventListener("click", () => {
      state.viewMode = "reading";
      render();
    });
    container.querySelector("#ilp-btn-toc")?.addEventListener("click", () => {
      state.showToc = !state.showToc;
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-btn-fullscreen")?.addEventListener("click", () => {
      const box = container.querySelector("#ilp-video-cinema-box") || container.querySelector("#ilp-player-shell");
      if (!box) return;
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        box.requestFullscreen?.().catch(() => {});
      }
    });

    container.querySelectorAll("[data-toc-idx]").forEach((btn) => {
      btn.addEventListener("click", () =>
        goToSlide(Number(btn.dataset.tocIdx || 0), { autoplay: state.isPlaying, startSec: 0, transition: true })
      );
    });

    container.querySelector("#ilp-big-play")?.addEventListener("click", togglePlayPause);
    container.querySelector("#ilp-btn-play")?.addEventListener("click", togglePlayPause);
    container.querySelector("#ilp-btn-prev")?.addEventListener("click", () =>
      goToSlide(state.slideIdx - 1, { autoplay: state.isPlaying, startSec: 0, transition: true })
    );
    container.querySelector("#ilp-btn-next")?.addEventListener("click", () =>
      goToSlide(state.slideIdx + 1, { autoplay: state.isPlaying, startSec: 0, transition: true })
    );
    container.querySelector("#ilp-btn-step-prev")?.addEventListener("click", () => stepAnimation(-1));
    container.querySelector("#ilp-btn-step-next")?.addEventListener("click", () => stepAnimation(1));

    container.querySelector("#ilp-speed-sel")?.addEventListener("change", (e) => {
      state.playbackRate = Number(e.target.value) || 1.0;
      if (_activeAudio) _activeAudio.playbackRate = state.playbackRate;
    });
    container.querySelector("#ilp-btn-cc")?.addEventListener("click", () => {
      state.showSubtitles = !state.showSubtitles;
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-btn-mute")?.addEventListener("click", () => {
      state.isMuted = !state.isMuted;
      if (_activeAudio) _activeAudio.muted = state.isMuted;
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-btn-open-cp")?.addEventListener("click", () => {
      stopPlaybackOnly();
      state.checkpointModalOpen = !state.checkpointModalOpen;
      render();
      syncVisualStateToDom();
    });

    // Tua liên tục trên thanh thời gian toàn Video!
    container.querySelector("#ilp-seek-range")?.addEventListener("input", (e) => {
      const frac = Number(e.target.value || 0) / 1000;
      seekToGlobalSeconds(frac * getTimeline().totalSec);
    });

    // Zoom hình ảnh
    container.querySelectorAll("[data-zoom-img]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        state.lightboxImg = el.dataset.zoomImg || "";
        render();
        syncVisualStateToDom();
      });
    });
    container.querySelector("#ilp-lightbox-close")?.addEventListener("click", () => {
      state.lightboxImg = "";
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-lightbox")?.addEventListener("click", (e) => {
      if (e.target.id === "ilp-lightbox") {
        state.lightboxImg = "";
        render();
        syncVisualStateToDom();
      }
    });

    // Checkpoint overlay events
    container.querySelector("#ilp-cp-skip")?.addEventListener("click", () => {
      state.checkpointModalOpen = false;
      if (state.slideIdx < slides.length - 1) {
        goToSlide(state.slideIdx + 1, { autoplay: true, transition: true });
      } else {
        render();
        syncVisualStateToDom();
      }
    });
    container.querySelectorAll("[data-cp-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.checkpointAnswers[slide.id] = {
          selectedIdx: Number(btn.dataset.cpOpt),
          checked: false,
          isCorrect: false,
        };
        render();
        syncVisualStateToDom();
      });
    });
    container.querySelector("#ilp-btn-check-cp")?.addEventListener("click", () => {
      const curA = state.checkpointAnswers[slide.id];
      if (!curA || curA.selectedIdx === null) return;
      const isCorr = Number(curA.selectedIdx) === Number(slide.checkpoint?.correct_index);
      state.checkpointAnswers[slide.id] = { selectedIdx: curA.selectedIdx, checked: true, isCorrect: isCorr };
      syncProgressToServer(0);
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-btn-retry-cp")?.addEventListener("click", () => {
      state.checkpointAnswers[slide.id] = { selectedIdx: null, checked: false, isCorrect: false };
      render();
      syncVisualStateToDom();
    });
    container.querySelector("#ilp-btn-continue-video")?.addEventListener("click", () => {
      state.checkpointModalOpen = false;
      if (state.slideIdx < slides.length - 1) {
        goToSlide(state.slideIdx + 1, { autoplay: true, transition: true });
      } else {
        render();
        syncVisualStateToDom();
      }
    });
  }

  function render() {
    if (state.loadingDetail) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:42px;"><div class="spinner" style="margin:0 auto 12px;"></div><p style="margin:0;color:var(--text-muted);">Đang mở Video bài giảng tương tác...</p></div>`;
      return;
    }
    if (state.activeLecture) {
      renderPlayer();
      if (state.viewMode === "video") {
        syncVisualStateToDom();
      }
    } else {
      renderCatalog();
    }
  }

  loadList();
}
