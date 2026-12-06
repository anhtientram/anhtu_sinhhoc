// Xưởng tạo Video Bài giảng tương tác 16:9 từ PowerPoint (.pptx) — PHƯƠNG ÁN C
// - Kết nối VoiceStudio (https://github.com/debpalash/VoiceStudio · OmniVoice tại localhost:3900)
// - Tích hợp Giọng Việt chuẩn đồng nhất miễn phí (Edge Neural: Nam Minh / Hoài My)
// - Giữ nguyên Giọng Thầy Offline 3B (VieNeu-TTS / F5-TTS) & Thu âm trực tiếp từng slide bằng micro
// - Tự động đồng bộ giọng đọc theo đúng trình tự hiệu ứng <p:timing> của PowerPoint (trước → sau)

import { api, withBase } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";

let _ttsPollTimer = null;
let _mediaRecorder = null;
let _mediaStream = null;

const VS_STORAGE_KEY = "sh12_voicestudio_cfg_v1";

function loadSavedVoiceCfg() {
  try {
    const raw = localStorage.getItem(VS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveVoiceCfg(partial) {
  try {
    const cur = loadSavedVoiceCfg();
    localStorage.setItem(VS_STORAGE_KEY, JSON.stringify({ ...cur, ...partial }));
  } catch {}
}

export function stopInteractiveStudioTimers() {
  if (_ttsPollTimer) {
    clearInterval(_ttsPollTimer);
    _ttsPollTimer = null;
  }
  if (_mediaRecorder && _mediaRecorder.state !== "inactive") {
    try {
      _mediaRecorder.stop();
    } catch {}
  }
  _mediaRecorder = null;
  if (_mediaStream) {
    try {
      _mediaStream.getTracks().forEach((t) => t.stop());
    } catch {}
    _mediaStream = null;
  }
}

export function mountInteractiveLectureStudio(
  container,
  {
    activeTopic = null,
    topicsList = [],
    initialEditUid = "",
    onBackToPlayer = null,
    onOpenPlayerLecture = null,
    showToast = () => {},
  } = {}
) {
  if (!container) return;
  stopInteractiveStudioTimers();

  const savedCfg = loadSavedVoiceCfg();

  const state = {
    sourceTab: "local", // "local" | "upload"
    voiceStatusLoading: true,
    voiceEnv: null,
    voiceProfiles: [],
    uploadingVoice: false,
    newVoiceName: "",
    newVoiceTranscript: "",

    voicestudioUrl: savedCfg.voicestudioUrl || "http://127.0.0.1:3900",
    voicestudioApiKey: savedCfg.voicestudioApiKey || "",
    selectedEngine: savedCfg.selectedEngine || "auto",
    selectedVoiceId: savedCfg.selectedVoiceId || "",
    selectedProfileUid: "",
    speechRate: savedCfg.speechRate || "+0%",
    autoVoiceOnImport: true,

    localLoading: true,
    localData: null,
    localSearch: "",
    importingFile: "",

    uploadLoading: false,
    uploadProgressText: "",
    uploadProgressPct: 0,

    targetTopicId: activeTopic?.id || topicsList?.[0]?.id || "chu-de-1",
    targetLessonId: "",
    customTitle: "",
    autoCheckpoints: true,
    topicLessonsCache: {},

    lecturesLoading: true,
    lectures: [],
    filterTopicOnly: false,

    editingLecture: null,
    loadingEditor: false,
    savingEditor: false,
    forceRegenerate: false,
    ttsJob: null,
    recordingSlideIdx: -1,
    uploadingSlideIdx: -1,
    editingCheckpointIdx: -1,
  };

  if (activeTopic?.id && Array.isArray(activeTopic.lessons)) {
    state.topicLessonsCache[activeTopic.id] = activeTopic.lessons;
  }

  function resolveEffectiveEngine() {
    const avail = state.voiceEnv?.available_engines || [];
    if (state.selectedEngine !== "auto" && avail.includes(state.selectedEngine)) {
      return state.selectedEngine;
    }
    if (state.selectedEngine === "auto") {
      return state.voiceEnv?.recommended_engine || (avail[0] || "edge_tts");
    }
    return state.selectedEngine;
  }

  function getVoiceOptionsForEngine(eng) {
    if (eng === "voicestudio") {
      return state.voiceEnv?.voicestudio?.voices || [
        { id: "default", name: "Giọng mặc định VoiceStudio (OmniVoice Tiếng Việt)" },
      ];
    }
    if (eng === "edge_tts") {
      return state.voiceEnv?.edge_voices || [
        { id: "vi-VN-NamMinhNeural", name: "Nam Minh (Giọng Nam giảng bài chuẩn · Khuyến nghị)" },
        { id: "vi-VN-HoaiMyNeural", name: "Hoài My (Giọng Nữ giảng bài chuẩn · Tự nhiên)" },
      ];
    }
    return [];
  }

  function ensureValidVoiceSelection() {
    const eff = resolveEffectiveEngine();
    const opts = getVoiceOptionsForEngine(eff);
    if (opts.length && !opts.some((o) => o.id === state.selectedVoiceId)) {
      state.selectedVoiceId = opts[0].id;
    }
  }

  async function ensureLessonsForTopic(topicId) {
    if (!topicId || state.topicLessonsCache[topicId]) return;
    try {
      const res = await api.getTopic(topicId);
      state.topicLessonsCache[topicId] = res?.topic?.lessons || [];
    } catch {
      state.topicLessonsCache[topicId] = [];
    }
  }

  async function loadVoiceStatus() {
    state.voiceStatusLoading = true;
    try {
      const res = await api.staffVoiceStatus({
        voicestudio_url: state.voicestudioUrl,
        voicestudio_api_key: state.voicestudioApiKey,
      });
      state.voiceEnv = res.env || null;
      state.voiceProfiles = res.profiles || [];
      if (!state.selectedProfileUid && state.voiceProfiles.length) {
        const def = state.voiceProfiles.find((p) => p.is_default) || state.voiceProfiles[0];
        state.selectedProfileUid = def.profile_uid;
      }
      ensureValidVoiceSelection();
    } catch (err) {
      showToast(err.message || "Không kiểm tra được trạng thái hệ thống giọng nói.", "error");
    } finally {
      state.voiceStatusLoading = false;
      render();
    }
  }

  async function loadLocalPptx() {
    state.localLoading = true;
    try {
      const res = await api.staffListLocalPptx();
      state.localData = res;
      if (!res?.found || !(res.files || []).length) {
        state.sourceTab = "upload";
      }
    } catch {
      state.localData = { found: false, files: [] };
      state.sourceTab = "upload";
    } finally {
      state.localLoading = false;
      render();
    }
  }

  async function loadLectures() {
    state.lecturesLoading = true;
    try {
      const res = await api.listLectures(state.filterTopicOnly ? state.targetTopicId : "", true);
      state.lectures = res.lectures || [];
    } catch (err) {
      showToast(err.message || "Không tải được danh sách bài giảng.", "error");
    } finally {
      state.lecturesLoading = false;
      render();
    }
  }

  async function openLectureEditor(lectureUid) {
    stopInteractiveStudioTimers();
    state.loadingEditor = true;
    state.editingCheckpointIdx = -1;
    render();
    try {
      const res = await api.getLecture(lectureUid);
      state.editingLecture = res.lecture;
      const stRes = await api.staffLectureTtsStatus(lectureUid);
      state.ttsJob = stRes.job || null;
      if (state.ttsJob && (state.ttsJob.status === "starting" || state.ttsJob.status === "running")) {
        startPollingTts(lectureUid);
      }
    } catch (err) {
      showToast(err.message || "Không mở được trình biên tập bài giảng.", "error");
    } finally {
      state.loadingEditor = false;
      render();
    }
  }

  function startPollingTts(lectureUid) {
    if (_ttsPollTimer) clearInterval(_ttsPollTimer);
    _ttsPollTimer = setInterval(async () => {
      try {
        const res = await api.staffLectureTtsStatus(lectureUid);
        state.ttsJob = res.job || null;
        if (res.lecture && state.editingLecture && state.editingLecture.lecture_uid === lectureUid) {
          const freshSlides = res.lecture.slides || [];
          (state.editingLecture.slides || []).forEach((sl, i) => {
            if (freshSlides[i]?.audio_url) {
              sl.audio_url = freshSlides[i].audio_url;
              sl.audio_source = freshSlides[i].audio_source;
              sl.audio_duration_sec = freshSlides[i].audio_duration_sec;
              if (Array.isArray(freshSlides[i].step_cues) && freshSlides[i].step_cues.length) {
                sl.step_cues = freshSlides[i].step_cues;
              }
            }
          });
          state.editingLecture.audio_ready_count = res.lecture.audio_ready_count;
        }
        if (!state.ttsJob || ["done", "error", "idle"].includes(state.ttsJob.status)) {
          clearInterval(_ttsPollTimer);
          _ttsPollTimer = null;
          if (state.ttsJob?.status === "done") {
            showToast(state.ttsJob.message || "Hoàn tất tạo giọng nói đồng nhất!", "success");
            loadLectures();
          } else if (state.ttsJob?.status === "error") {
            showToast(state.ttsJob.message || "Tạo giọng nói gặp lỗi.", "error");
          }
        }
        render();
      } catch {
        clearInterval(_ttsPollTimer);
        _ttsPollTimer = null;
      }
    }, 1600);
  }

  async function triggerSynthesis(slideIndex = null) {
    if (!state.editingLecture) return;
    const uid = state.editingLecture.lecture_uid;
    try {
      await api.staffUpdateLecture(uid, {
        title: state.editingLecture.title,
        subtitle: state.editingLecture.subtitle,
        topic_id: state.editingLecture.topic_id,
        lesson_id: state.editingLecture.lesson_id,
        status: state.editingLecture.status,
        voice_profile_uid: state.selectedProfileUid,
        slides: state.editingLecture.slides,
        recompute_tts: true,
      });
    } catch (err) {
      showToast(`Chưa lưu được kịch bản trước khi tạo giọng: ${err.message}`, "error");
      return;
    }

    try {
      const eff = resolveEffectiveEngine();
      const res = await api.staffSynthesizeLectureVoice(uid, {
        profile_uid: state.selectedProfileUid,
        slide_index: slideIndex,
        engine: state.selectedEngine,
        voice_id: eff === "voicestudio" || eff === "edge_tts" ? state.selectedVoiceId : "",
        voicestudio_url: state.voicestudioUrl,
        voicestudio_api_key: state.voicestudioApiKey,
        speech_rate: state.speechRate,
        force_regenerate: slideIndex !== null ? true : state.forceRegenerate,
      });
      if (res.already_done) {
        showToast(res.message, "info");
        return;
      }
      state.ttsJob = res.job || null;
      showToast(res.message || "Đang xuất giọng đọc đồng nhất theo từng hiệu ứng slide...", "info");
      render();
      startPollingTts(uid);
    } catch (err) {
      showToast(err.message || "Không thể khởi chạy bộ tạo giọng.", "error");
      render();
    }
  }

  async function toggleMicRecording(slideIdx) {
    if (!state.editingLecture) return;
    if (state.recordingSlideIdx === slideIdx && _mediaRecorder) {
      try {
        _mediaRecorder.stop();
      } catch {}
      return;
    }
    if (_mediaRecorder && _mediaRecorder.state !== "inactive") {
      try {
        _mediaRecorder.stop();
      } catch {}
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showToast("Trình duyệt không hỗ trợ ghi âm micro trực tiếp (cần chạy qua localhost hoặc HTTPS).", "error");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      _mediaStream = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = async () => {
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        const ext = (rec.mimeType || "").includes("mp4") ? ".m4a" : ".webm";
        try {
          stream.getTracks().forEach((t) => t.stop());
        } catch {}
        _mediaStream = null;
        _mediaRecorder = null;
        state.recordingSlideIdx = -1;
        state.uploadingSlideIdx = slideIdx;
        render();
        try {
          const res = await api.staffUploadSlideAudio(
            state.editingLecture.lecture_uid,
            slideIdx,
            blob,
            `slide_${slideIdx + 1}_mic${ext}`,
            "recorded"
          );
          if (state.editingLecture.slides[slideIdx]) {
            state.editingLecture.slides[slideIdx].audio_url = res.audio_url;
            state.editingLecture.slides[slideIdx].audio_source = "recorded";
            state.editingLecture.audio_ready_count = res.audio_ready_count;
          }
          showToast(res.message || `Đã lưu bản ghi âm cho Slide ${slideIdx + 1}!`, "success");
          loadLectures();
        } catch (err) {
          showToast(err.message || "Không lưu được bản ghi âm.", "error");
        } finally {
          state.uploadingSlideIdx = -1;
          render();
        }
      };

      _mediaRecorder = rec;
      state.recordingSlideIdx = slideIdx;
      rec.start();
      showToast(`🔴 Đang ghi âm trực tiếp cho Slide ${slideIdx + 1}... Bấm lại nút Dừng để lưu.`, "info");
      render();
    } catch (err) {
      showToast("Không thể truy cập Micro: " + (err.message || "Vui lòng cấp quyền Microphone."), "error");
    }
  }

  function renderVoiceSelectorFields(prefixId) {
    const eff = resolveEffectiveEngine();
    const avail = state.voiceEnv?.available_engines || [];
    const vsOnline = Boolean(state.voiceEnv?.voicestudio?.online);
    const voiceOpts = getVoiceOptionsForEngine(eff);

    return `
      <div class="ils-tts-controls">
        <div class="form-group" style="margin:0;min-width:220px;flex:1;">
          <label>Nguồn giọng đọc đồng nhất (Phương án C)</label>
          <select class="form-control form-control-sm" id="${prefixId}-engine">
            <option value="auto" ${state.selectedEngine === "auto" ? "selected" : ""}>
              ⚡ Tự động (${vsOnline ? "VoiceStudio → Edge Việt" : avail.includes("edge_tts") ? "Giọng Việt chuẩn Edge-TTS" : "Tự chọn"})
            </option>
            <option value="voicestudio" ${state.selectedEngine === "voicestudio" ? "selected" : ""}>
              🎙 VoiceStudio (OmniVoice Tiếng Việt) ${vsOnline ? "✓ Đang bật" : "· Chưa mở app"}
            </option>
            <option value="edge_tts" ${state.selectedEngine === "edge_tts" ? "selected" : ""}>
              🇻🇳 Giọng Việt chuẩn đồng nhất (Edge Neural) ${avail.includes("edge_tts") ? "✓ Sẵn sàng" : "· Chưa cài"}
            </option>
            <option value="vieneu" ${state.selectedEngine === "vieneu" ? "selected" : ""}>
              🎤 Giọng Thầy 3B (VieNeu-TTS Offline) ${avail.includes("vieneu") ? "✓ Sẵn sàng" : "· Chưa cài"}
            </option>
            <option value="f5_tts" ${state.selectedEngine === "f5_tts" ? "selected" : ""}>
              🎤 Giọng Thầy 3B (F5-TTS-Vietnamese) ${avail.includes("f5_tts") ? "✓ Sẵn sàng" : "· Chưa cài"}
            </option>
          </select>
        </div>

        ${eff === "voicestudio" || eff === "edge_tts"
          ? `<div class="form-group" style="margin:0;min-width:230px;flex:1;">
               <label>${eff === "voicestudio" ? "Giọng Tiếng Việt trong VoiceStudio" : "Chọn giọng đọc tiếng Việt chuẩn"}</label>
               <select class="form-control form-control-sm" id="${prefixId}-voice-id">
                 ${voiceOpts
                   .map((v) => `<option value="${escapeHtml(v.id)}" ${v.id === state.selectedVoiceId ? "selected" : ""}>${escapeHtml(v.name)}</option>`)
                   .join("")}
               </select>
             </div>`
          : `<div class="form-group" style="margin:0;min-width:220px;flex:1;">
               <label>Chọn mẫu thu âm giọng Thầy (3B)</label>
               <select class="form-control form-control-sm" id="${prefixId}-vp">
                 ${state.voiceProfiles.length
                   ? state.voiceProfiles
                       .map((vp) => `<option value="${escapeHtml(vp.profile_uid)}" ${vp.profile_uid === state.selectedProfileUid ? "selected" : ""}>${escapeHtml(vp.name)}</option>`)
                       .join("")
                   : `<option value="">-- Chưa có bản thu âm mẫu --</option>`
                 }
               </select>
             </div>`
        }

        ${eff === "edge_tts"
          ? `<div class="form-group" style="margin:0;min-width:120px;">
               <label>Nhịp đọc</label>
               <select class="form-control form-control-sm" id="${prefixId}-rate">
                 <option value="-10%" ${state.speechRate === "-10%" ? "selected" : ""}>Chậm (-10%)</option>
                 <option value="+0%" ${state.speechRate === "+0%" ? "selected" : ""}>Chuẩn (0%)</option>
                 <option value="+8%" ${state.speechRate === "+8%" ? "selected" : ""}>Nhanh nhẹ (+8%)</option>
               </select>
             </div>`
          : ""
        }
      </div>
    `;
  }

  function renderVoiceCard() {
    const env = state.voiceEnv;
    const vs = env?.voicestudio || {};
    const avail = env?.available_engines || [];
    const profiles = state.voiceProfiles || [];

    return `
      <div class="card ils-card">
        <div class="ils-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 4px;">🎙 Bước 1: Hệ thống Giọng Tiếng Việt Đồng Nhất Mọi Thiết Bị (Phương án C)</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Mọi slide đều được xuất sẵn thành tệp âm thanh <code>.m4a/.mp3</code> đồng bộ từng bước hiệu ứng PowerPoint → <strong>100% học sinh trên iPhone, Android, Windows, Mac đều nghe cùng 1 giọng chuẩn duy nhất</strong>.
            </p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-recheck-3b">↻ Kiểm tra kết nối giọng nói</button>
        </div>

        <!-- 3 thẻ trạng thái Phương án C -->
        <div class="ils-engine-grid">
          <div class="ils-engine-chip ${vs.online ? "is-ok" : "is-idle"}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong>🎙 VoiceStudio (OmniVoice)</strong>
              <span class="pill ${vs.online ? "pill-green" : "pill-muted"}">${vs.online ? "✓ Đang kết nối" : "Chưa bật app"}</span>
            </div>
            <p style="margin:4px 0 6px;font-size:0.78rem;color:var(--text-secondary);">
              Tích hợp trực tiếp <a href="https://github.com/debpalash/VoiceStudio" target="_blank" rel="noopener">debpalash/VoiceStudio</a> tại <code>${escapeHtml(state.voicestudioUrl)}</code> (${(vs.voices || []).length} giọng).
            </p>
            <details>
              <summary style="cursor:pointer;font-size:0.76rem;color:var(--primary);font-weight:600;">Cấu hình địa chỉ VoiceStudio</summary>
              <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                <input type="text" class="form-control form-control-sm" id="ils-vs-url" value="${escapeHtml(state.voicestudioUrl)}" placeholder="http://127.0.0.1:3900" />
                <input type="password" class="form-control form-control-sm" id="ils-vs-key" value="${escapeHtml(state.voicestudioApiKey)}" placeholder="API Key (để trống nếu chạy cùng máy)" />
                <button type="button" class="btn btn-soft btn-sm" id="ils-btn-save-vs">Lưu &amp; kết nối lại</button>
              </div>
            </details>
          </div>

          <div class="ils-engine-chip ${avail.includes("edge_tts") ? "is-ok" : "is-idle"}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong>🇻🇳 Giọng Việt Chuẩn (Edge Neural)</strong>
              <span class="pill ${avail.includes("edge_tts") ? "pill-green" : "pill-amber"}">${avail.includes("edge_tts") ? "✓ Sẵn sàng" : "Cần cài nhanh"}</span>
            </div>
            <p style="margin:4px 0 0;font-size:0.78rem;color:var(--text-secondary);">
              Giọng <strong>Nam Minh</strong> &amp; <strong>Hoài My</strong> chuẩn phòng thu, miễn phí, chạy siêu nhanh trên cả Mac lẫn Wasmer Edge (~5 giây/bài).
            </p>
          </div>

          <div class="ils-engine-chip ${avail.includes("vieneu") || avail.includes("f5_tts") ? "is-ok" : "is-idle"}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong>🎤 Nhân bản Giọng Thầy (3B)</strong>
              <span class="pill ${avail.includes("vieneu") || avail.includes("f5_tts") ? "pill-green" : "pill-muted"}">${avail.includes("vieneu") || avail.includes("f5_tts") ? "✓ Sẵn sàng" : "Tuỳ chọn"}</span>
            </div>
            <p style="margin:4px 0 0;font-size:0.78rem;color:var(--text-secondary);">
              VieNeu-TTS / F5-TTS chạy offline trên macOS với ${profiles.length} mẫu thu âm của Thầy.
            </p>
          </div>
        </div>

        ${!state.voiceStatusLoading && !env?.ready
          ? `<div class="ils-env-banner is-setup" style="margin-top:12px;">
               <div style="flex:1;min-width:240px;">
                 <strong>⚙️ Để kích hoạt ngay Giọng Việt chuẩn (Edge-TTS) &amp; 3B Offline, chạy 1 lệnh trong Terminal (hoặc mở ứng dụng VoiceStudio):</strong>
                 <div class="ils-cmd-box" style="margin-top:6px;">
                   <code id="ils-setup-cmd">${escapeHtml(env?.setup_command || 'cd "/Users/bachanhtu/Desktop/APP-SINH HỌC 12" && bash setup_voice_3b.sh')}</code>
                   <button type="button" class="btn btn-primary btn-sm" id="ils-btn-copy-cmd">📋 Sao chép lệnh</button>
                 </div>
               </div>
             </div>`
          : ""
        }

        <!-- Bộ chọn giọng mặc định khi chuyển thể PowerPoint -->
        <div class="ils-tts-console" style="margin-top:12px;">
          ${renderVoiceSelectorFields("ils-def")}
        </div>

        <!-- Quản lý mẫu giọng Thầy (gọn gàng trong details) -->
        <details style="margin-top:12px;">
          <summary style="cursor:pointer;font-size:0.83rem;font-weight:700;color:var(--primary);">
            🎤 Quản lý bản thu âm mẫu giọng nói của Thầy (${profiles.length} mẫu sẵn có cho chế độ nhân bản 3B)
          </summary>
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:10px;">
            ${profiles
              .map(
                (vp) => `
                  <div class="ils-voice-item ${vp.is_default ? "is-default" : ""}">
                    <div class="ils-voice-item-top">
                      <div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <strong>${escapeHtml(vp.name)}</strong>
                          ${vp.is_default ? `<span class="pill pill-green">★ Mặc định</span>` : ""}
                        </div>
                        ${vp.audio_url ? `<audio controls preload="none" src="${escapeHtml(withBase(vp.audio_url))}" style="height:30px;margin-top:6px;max-width:340px;width:100%;"></audio>` : ""}
                      </div>
                      <div style="display:flex;gap:6px;">
                        ${!vp.is_default ? `<button type="button" class="btn btn-soft btn-sm" data-vp-default="${escapeHtml(vp.profile_uid)}">★ Mặc định</button>` : ""}
                        <button type="button" class="btn btn-ghost btn-sm" data-vp-delete="${escapeHtml(vp.profile_uid)}" style="color:#dc2626;">Xoá</button>
                      </div>
                    </div>
                  </div>
                `
              )
              .join("")}
            <div style="padding:12px;border-radius:10px;border:1px solid var(--border);background:#f8fafc;">
              <div class="form-row-2">
                <div class="form-group" style="margin-bottom:8px;">
                  <label>Tên mẫu giọng mới</label>
                  <input type="text" class="form-control form-control-sm" id="ils-vp-name" value="${escapeHtml(state.newVoiceName)}" placeholder="VD: Giọng Thầy phòng yên tĩnh (20s)" />
                </div>
                <div class="form-group" style="margin-bottom:8px;">
                  <label>Tệp âm thanh mẫu (.m4a/.mp3/.wav)</label>
                  <input type="file" class="form-control form-control-sm" id="ils-vp-file" accept=".m4a,.mp3,.wav,.ogg,.webm,audio/*" ${state.uploadingVoice ? "disabled" : ""} />
                </div>
              </div>
              <div class="form-group" style="margin-bottom:8px;">
                <label>Văn bản đối chiếu của đoạn thu âm</label>
                <textarea class="form-control form-control-sm" rows="2" id="ils-vp-transcript" placeholder="Nhập đúng từng chữ trong đoạn thu âm...">${escapeHtml(state.newVoiceTranscript)}</textarea>
              </div>
              <button type="button" class="btn btn-primary btn-sm" id="ils-btn-upload-vp" ${state.uploadingVoice ? "disabled" : ""}>
                ${state.uploadingVoice ? "Đang tải lên..." : "📤 Lưu mẫu giọng mới"}
              </button>
            </div>
          </div>
        </details>
      </div>
    `;
  }

  function renderImportCard() {
    const lessons = state.topicLessonsCache[state.targetTopicId] || [];
    const localFiles = state.localData?.files || [];
    const q = (state.localSearch || "").trim().toLowerCase();
    const filteredLocal = q
      ? localFiles.filter((f) => (f.filename || "").toLowerCase().includes(q))
      : localFiles;

    return `
      <div class="card ils-card">
        <div class="ils-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 4px;">📤 Bước 2: Chuyển đổi PowerPoint (.pptx) → Video 16:9 có Hiệu ứng &amp; Giọng đồng nhất</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Hệ thống tự động giữ nguyên vị trí bố cục 16:9, đọc trình tự hiệu ứng xuất hiện trước → sau trên PowerPoint (<code>&lt;p:timing&gt;</code>) và tự đồng bộ giọng đọc vào chung 1 khung video.
            </p>
          </div>
          <div class="segmented">
            <button type="button" class="seg-btn ${state.sourceTab === "local" ? "active" : ""}" data-src-tab="local">
              📁 Thư mục GIÁO ÁN ĐIỆN TỬ (${state.localData?.pptx_count ?? 0})
            </button>
            <button type="button" class="seg-btn ${state.sourceTab === "upload" ? "active" : ""}" data-src-tab="upload">
              📤 Tải file PowerPoint (.pptx)
            </button>
          </div>
        </div>

        <div class="ils-config-grid">
          <div class="form-group" style="margin:0;">
            <label>Gắn vào Chủ đề *</label>
            <select class="form-control form-control-sm" id="ils-target-topic">
              ${topicsList
                .map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === state.targetTopicId ? "selected" : ""}>Chủ đề ${t.order_index || ""}: ${escapeHtml(t.title)}</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label>Gắn vào Bài học (tuỳ chọn)</label>
            <select class="form-control form-control-sm" id="ils-target-lesson">
              <option value="">-- Áp dụng cho Chủ đề --</option>
              ${lessons
                .map((l) => `<option value="${escapeHtml(l.id)}" ${l.id === state.targetLessonId ? "selected" : ""}>${escapeHtml(l.number)}: ${escapeHtml(l.title)}</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label>Tên bài giảng (để trống = lấy từ Slide 1)</label>
            <input type="text" class="form-control form-control-sm" id="ils-custom-title" value="${escapeHtml(state.customTitle)}" placeholder="Tự động nhận diện từ PowerPoint..." />
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;margin:10px 0 14px;">
          <label style="display:inline-flex;align-items:center;gap:7px;font-size:0.83rem;cursor:pointer;">
            <input type="checkbox" id="ils-auto-voice" ${state.autoVoiceOnImport ? "checked" : ""} />
            <span><strong>⚡ Tự động tạo giọng Tiếng Việt đồng nhất theo từng bước hiệu ứng</strong> ngay sau khi chuyển thể PowerPoint</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:7px;font-size:0.83rem;cursor:pointer;">
            <input type="checkbox" id="ils-auto-cp" ${state.autoCheckpoints ? "checked" : ""} />
            <span>Tự động chèn câu hỏi tương tác <strong>Checkpoint</strong> ngay trong video</span>
          </label>
        </div>

        ${state.sourceTab === "local"
          ? `
            <div class="ils-local-panel">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                  ${state.localData?.found
                    ? `📁 Đang quét thư mục: <strong>${escapeHtml(state.localData.folder_name)}</strong> (${state.localData.pptx_count} file <code>.pptx</code>${state.localData.legacy_ppt_count ? ` · ${state.localData.legacy_ppt_count} file <code>.ppt</code> cũ` : ""})`
                    : `⚠ Không tìm thấy thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong> trên máy chủ này (hãy dùng tab Tải file PowerPoint).`
                  }
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <input type="search" class="form-control form-control-sm" id="ils-local-search" value="${escapeHtml(state.localSearch)}" placeholder="Tìm tên giáo án..." style="width:200px;" />
                  <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-refresh-local">↻ Quét lại</button>
                </div>
              </div>

              ${state.localLoading
                ? `<div style="padding:18px;text-align:center;color:var(--text-muted);">Đang quét thư mục GIÁO ÁN ĐIỆN TỬ...</div>`
                : !filteredLocal.length
                ? `<div style="padding:20px;text-align:center;color:var(--text-muted);background:#f8fafc;border-radius:10px;">
                     Chưa thấy tệp <code>.pptx</code> nào trong thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong>.
                   </div>`
                : `<div class="ils-local-list">
                     ${filteredLocal
                       .map((f) => {
                         const isBusy = state.importingFile === f.filename;
                         return `
                           <div class="ils-local-row ${f.supported ? "" : "is-legacy"}">
                             <div class="ils-local-info">
                               <div class="ils-local-name">
                                 <span>${f.supported ? "🎬" : "⚠️"}</span>
                                 <strong>${escapeHtml(f.basename)}</strong>
                                 <span class="pill pill-muted">${f.size_mb} MB</span>
                                 ${f.folder ? `<span class="pill pill-primary">📁 ${escapeHtml(f.folder)}</span>` : ""}
                                 ${f.imported ? `<span class="pill pill-green">✓ Đã tạo (${f.imported.slide_count} slide)</span>` : ""}
                               </div>
                               ${!f.supported
                                 ? `<div style="font-size:0.77rem;color:#b45309;margin-top:3px;">File .ppt cũ — mở bằng PowerPoint chọn Save As → <strong>.pptx</strong> để nhập.</div>`
                                 : ""
                               }
                             </div>
                             <div style="display:flex;gap:6px;flex-shrink:0;">
                               ${f.imported ? `<button type="button" class="btn btn-soft btn-sm" data-open-edit="${escapeHtml(f.imported.lecture_uid)}">✏️ Biên tập</button>` : ""}
                               <button type="button" class="btn btn-primary btn-sm" data-import-local="${escapeHtml(f.filename)}" ${!f.supported || Boolean(state.importingFile) ? "disabled" : ""}>
                                 ${isBusy ? "Đang chuyển đổi..." : f.imported ? "⚡ Tạo bản mới (16:9)" : "⚡ Tạo Video tương tác"}
                               </button>
                             </div>
                           </div>
                         `;
                       })
                       .join("")}
                   </div>`
              }
            </div>
          `
          : `
            <div class="ils-upload-dropzone">
              <div style="font-size:2rem;margin-bottom:6px;">🎬</div>
              <div style="font-weight:700;margin-bottom:4px;">Tải lên bài giảng PowerPoint (.pptx) → Video tương tác 16:9</div>
              <p style="margin:0 0 12px;font-size:0.82rem;color:var(--text-muted);">
                Tự đọc trình tự hiệu ứng xuất hiện, bố cục hình/chữ, bảng, SmartArt &amp; tự xuất giọng đọc đồng nhất trên mọi thiết bị (tối đa 250 MB).
              </p>
              <label class="btn btn-primary" style="cursor:pointer;">
                ${state.uploadLoading ? "Đang tải lên & dựng hiệu ứng Video..." : "📤 Chọn tệp PowerPoint (.pptx) từ máy tính"}
                <input type="file" id="ils-pptx-file-input" accept=".pptx" style="display:none;" ${state.uploadLoading ? "disabled" : ""} />
              </label>
              ${state.uploadLoading
                ? `<div style="margin-top:12px;max-width:420px;margin-inline:auto;">
                     <div style="font-size:0.82rem;color:var(--primary);font-weight:600;margin-bottom:6px;">${escapeHtml(state.uploadProgressText || "Đang xử lý...")}</div>
                     <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${state.uploadProgressPct}%;"></div></div>
                   </div>`
                : ""
              }
            </div>
          `
        }
      </div>
    `;
  }

  function renderLecturesListCard() {
    const topicMap = Object.fromEntries(topicsList.map((t) => [t.id, t.title]));
    return `
      <div class="card ils-card">
        <div class="ils-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 4px;">🎬 Bước 3: Danh sách Video Bài giảng tương tác (${state.lectures.length})</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Bấm <strong>Biên tập &amp; Tạo giọng đồng nhất</strong> để chỉnh kịch bản từng bước hiệu ứng hoặc đồng bộ lại giọng đọc cho cả bài.
            </p>
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;cursor:pointer;">
            <input type="checkbox" id="ils-filter-topic" ${state.filterTopicOnly ? "checked" : ""} />
            <span>Chỉ xem chủ đề đang chọn</span>
          </label>
        </div>

        ${state.lecturesLoading
          ? `<div style="padding:18px;text-align:center;color:var(--text-muted);">Đang tải danh sách bài giảng...</div>`
          : !state.lectures.length
          ? `<div style="padding:20px;text-align:center;color:var(--text-muted);background:#f8fafc;border-radius:10px;">
               Chưa có bài giảng tương tác nào. Hãy chọn 1 file PowerPoint ở Bước 2 để tạo ngay!
             </div>`
          : `<div class="ils-lec-table">
               ${state.lectures
                 .map(
                   (lec) => `
                     <div class="ils-lec-row">
                       <div class="ils-lec-main">
                         <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:4px;">
                           <span class="pill pill-primary">${escapeHtml(topicMap[lec.topic_id] || lec.topic_id)}</span>
                           <span class="pill pill-muted">${lec.slide_count} slide</span>
                           <span class="pill ${lec.audio_ready_count >= lec.slide_count && lec.slide_count > 0 ? "pill-green" : lec.audio_ready_count > 0 ? "pill-amber" : "pill-muted"}">
                             🎙 Giọng đồng nhất: ${lec.audio_ready_count}/${lec.slide_count}
                           </span>
                           ${lec.checkpoint_count > 0 ? `<span class="pill pill-amber">💡 ${lec.checkpoint_count} Checkpoint</span>` : ""}
                         </div>
                         <div style="font-weight:700;font-size:0.95rem;">${formatBioHtml(lec.title)}</div>
                         <div style="font-size:0.78rem;color:var(--text-muted);">Nguồn: ${escapeHtml(lec.source_filename || "PowerPoint")}</div>
                       </div>
                       <div class="ils-lec-actions">
                         ${typeof onOpenPlayerLecture === "function"
                           ? `<button type="button" class="btn btn-soft btn-sm" data-preview-lec="${escapeHtml(lec.lecture_uid)}">▶ Xem Video</button>`
                           : ""
                         }
                         <button type="button" class="btn btn-primary btn-sm" data-open-edit="${escapeHtml(lec.lecture_uid)}">✏️ Biên tập &amp; Giọng nói</button>
                         <button type="button" class="btn btn-ghost btn-sm" data-del-lec="${escapeHtml(lec.lecture_uid)}" style="color:#dc2626;">🗑</button>
                       </div>
                     </div>
                   `
                 )
                 .join("")}
             </div>`
        }
      </div>
    `;
  }

  function renderSlideEditor() {
    const lec = state.editingLecture;
    const slides = lec.slides || [];
    const job = state.ttsJob;
    const jobRunning = job && (job.status === "starting" || job.status === "running");

    return `
      <div class="ils-editor-wrap">
        <div class="card ils-card ils-editor-header">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
            <div>
              <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-close-editor" style="margin-bottom:8px;">← Quay lại Xưởng PowerPoint</button>
              <h3 class="card-title" style="margin:0 0 4px;">✏️ Biên tập Hiệu ứng &amp; Giọng nói: ${formatBioHtml(lec.title)}</h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:0.8rem;">
                <span class="pill pill-primary">${slides.length} phân cảnh</span>
                <span class="pill ${lec.audio_ready_count >= slides.length ? "pill-green" : "pill-amber"}">🎙 Giọng đồng nhất: ${lec.audio_ready_count}/${slides.length} slide</span>
                <span class="pill pill-muted">💡 ${lec.checkpoint_count} Checkpoint</span>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${typeof onOpenPlayerLecture === "function"
                ? `<button type="button" class="btn btn-soft" id="ils-ed-preview">▶ Xem khung Video 16:9</button>`
                : ""
              }
              <button type="button" class="btn btn-primary" id="ils-ed-save" ${state.savingEditor ? "disabled" : ""}>
                ${state.savingEditor ? "Đang lưu..." : "💾 Lưu tất cả thay đổi"}
              </button>
            </div>
          </div>

          <div class="form-row-2" style="margin-top:12px;">
            <div class="form-group" style="margin:0;">
              <label>Tiêu đề bài giảng</label>
              <input type="text" class="form-control form-control-sm" id="ils-ed-title" value="${escapeHtml(lec.title || "")}" />
            </div>
            <div class="form-group" style="margin:0;">
              <label>Thuộc Chủ đề</label>
              <select class="form-control form-control-sm" id="ils-ed-topic">
                ${topicsList
                  .map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === lec.topic_id ? "selected" : ""}>Chủ đề ${t.order_index || ""}: ${escapeHtml(t.title)}</option>`)
                  .join("")}
              </select>
            </div>
          </div>

          <!-- Bảng điều khiển Phương án C toàn bài -->
          <div class="ils-tts-console">
            ${renderVoiceSelectorFields("ils-ed")}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.81rem;cursor:pointer;">
                <input type="checkbox" id="ils-ed-force" ${state.forceRegenerate ? "checked" : ""} />
                <span>Ghi đè tạo lại toàn bộ các slide (kể cả slide đã có giọng)</span>
              </label>
              <button type="button" class="btn btn-primary" id="ils-ed-synth-all" ${jobRunning ? "disabled" : ""}>
                ${jobRunning ? "⏳ Đang xuất giọng & đồng bộ hiệu ứng..." : "🎙 Xuất giọng đồng nhất toàn bài (khớp hiệu ứng PPTX)"}
              </button>
            </div>

            ${job && job.status !== "idle"
              ? `<div class="ils-job-bar ${job.status === "error" ? "is-error" : job.status === "done" ? "is-done" : ""}">
                   <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:600;margin-bottom:5px;">
                     <span>${escapeHtml(job.message || "")}</span>
                     <span>${job.progress_pct || 0}%</span>
                   </div>
                   <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, job.progress_pct || 0)}%;"></div></div>
                 </div>`
              : ""
            }
          </div>
        </div>

        <!-- Danh sách thẻ biên tập từng Slide + Trình tự hiệu ứng -->
        <div class="ils-slides-stack">
          ${slides
            .map((sl, idx) => {
              const isRec = state.recordingSlideIdx === idx;
              const isUp = state.uploadingSlideIdx === idx;
              const cpOpen = state.editingCheckpointIdx === idx;
              const cp = sl.checkpoint;
              const steps = Array.isArray(sl.timeline_steps) ? sl.timeline_steps : [];
              const cues = Array.isArray(sl.step_cues) ? sl.step_cues : [];

              return `
                <div class="card ils-slide-card ${sl.hidden ? "is-hidden" : ""}">
                  <div class="ils-slide-card-head">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span class="rt-num-badge is-teal">Slide ${idx + 1}</span>
                      <input type="text" class="form-control form-control-sm ils-sl-title-inp" data-sl-title="${idx}" value="${escapeHtml(sl.title || "")}" style="min-width:220px;font-weight:700;" />
                      <span class="pill ${sl.has_pptx_animations ? "pill-primary" : "pill-muted"}">
                        ✨ ${sl.has_pptx_animations ? "Hiệu ứng gốc PPTX" : "Trình tự tự động"} (${Math.max(1, steps.length)} bước)
                      </span>
                      ${sl.audio_url ? `<span class="pill pill-green">🎙 Đã đồng bộ (${sl.audio_duration_sec ? `${sl.audio_duration_sec}s` : sl.audio_source})</span>` : `<span class="pill pill-muted">Chưa tạo giọng</span>`}
                      ${cp ? `<span class="pill pill-amber">💡 Checkpoint</span>` : ""}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-soft btn-sm" data-sl-synth="${idx}" ${jobRunning ? "disabled" : ""}>🎙 Tạo giọng slide này</button>
                      <button type="button" class="btn ${isRec ? "btn-primary" : "btn-secondary"} btn-sm" data-sl-rec="${idx}" ${isUp ? "disabled" : ""} style="${isRec ? "background:#dc2626;border-color:#dc2626;" : ""}">
                        ${isRec ? "⏹ Dừng & Lưu" : isUp ? "Đang lưu..." : "🔴 Thu âm mic"}
                      </button>
                      <button type="button" class="btn btn-secondary btn-sm" data-sl-cp-toggle="${idx}">
                        ${cp ? "💡 Sửa Checkpoint" : "+ Checkpoint"}
                      </button>
                      <button type="button" class="btn btn-ghost btn-sm" data-sl-hide="${idx}">
                        ${sl.hidden ? "👁 Hiện lại" : "Ẩn"}
                      </button>
                    </div>
                  </div>

                  <div class="ils-slide-card-body">
                    ${steps.length > 0
                      ? `<div class="ils-steps-timeline-list">
                           <div style="font-size:0.79rem;font-weight:700;color:#0f4c46;margin-bottom:6px;">
                             Trình tự hiệu ứng &amp; lời giảng đồng bộ từng bước (trước → sau):
                           </div>
                           ${steps
                             .map((st, si) => {
                               const cue = cues.find((c) => Number(c.step) === Number(st.step));
                               const cueTag = cue ? `${Number(cue.start_sec || 0).toFixed(1)}s → ${Number(cue.end_sec || 0).toFixed(1)}s` : "";
                               return `
                                 <div class="ils-step-edit-row">
                                   <div class="ils-step-edit-meta">
                                     <span class="pill pill-primary" style="font-size:0.71rem;">${escapeHtml(st.label || `Bước ${st.step}`)}</span>
                                     <span style="font-size:0.71rem;color:var(--text-muted);">${escapeHtml(st.effect || "fade_up")}</span>
                                     ${cueTag ? `<span class="pill pill-green" style="font-size:0.7rem;">⏱ ${cueTag}</span>` : ""}
                                   </div>
                                   <textarea class="form-control form-control-sm" rows="2" data-sl-step-script="${idx}" data-st-i="${si}" placeholder="Lời giảng khi hiệu ứng này xuất hiện...">${escapeHtml(st.script || "")}</textarea>
                                 </div>
                               `;
                             })
                             .join("")}
                         </div>`
                      : `<div class="form-group" style="margin:0 0 8px;">
                           <label style="font-size:0.8rem;">Kịch bản lời giảng tiếng Việt:</label>
                           <textarea class="form-control form-control-sm" rows="3" data-sl-script="${idx}">${escapeHtml(sl.narration_script || "")}</textarea>
                         </div>`
                    }

                    ${sl.audio_url
                      ? `<div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                           <audio controls preload="none" src="${escapeHtml(withBase(sl.audio_url))}" style="height:34px;max-width:380px;width:100%;"></audio>
                           <span style="font-size:0.76rem;color:var(--text-muted);">Nguồn âm thanh đồng nhất: <strong>${escapeHtml(sl.audio_source || "audio")}</strong></span>
                         </div>`
                      : ""
                    }

                    ${cpOpen
                      ? `<div class="ils-cp-editor">
                           <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                             <strong>💡 Câu hỏi tương tác (Checkpoint) cuối Slide ${idx + 1}</strong>
                             ${cp ? `<button type="button" class="btn btn-ghost btn-sm" data-sl-cp-remove="${idx}" style="color:#dc2626;">Xoá Checkpoint</button>` : ""}
                           </div>
                           <div class="form-group" style="margin-bottom:8px;">
                             <label>Câu hỏi</label>
                             <input type="text" class="form-control form-control-sm" id="ils-cp-q-${idx}" value="${escapeHtml(cp?.question || "")}" />
                           </div>
                           <div class="form-row-2" style="gap:8px;margin-bottom:8px;">
                             ${[0, 1, 2, 3]
                               .map((oi) => `
                                 <div class="form-group" style="margin:0;">
                                   <label>Đáp án ${String.fromCharCode(65 + oi)}</label>
                                   <input type="text" class="form-control form-control-sm" id="ils-cp-opt-${idx}-${oi}" value="${escapeHtml((cp?.options || [])[oi] || "")}" />
                                 </div>
                               `)
                               .join("")}
                           </div>
                           <div class="form-row-2" style="gap:8px;margin-bottom:8px;">
                             <div class="form-group" style="margin:0;">
                               <label>Đáp án đúng</label>
                               <select class="form-control form-control-sm" id="ils-cp-corr-${idx}">
                                 ${[0, 1, 2, 3]
                                   .map((oi) => `<option value="${oi}" ${Number(cp?.correct_index ?? 0) === oi ? "selected" : ""}>Phương án ${String.fromCharCode(65 + oi)}</option>`)
                                   .join("")}
                               </select>
                             </div>
                             <div class="form-group" style="margin:0;">
                               <label>Giải thích ngắn</label>
                               <input type="text" class="form-control form-control-sm" id="ils-cp-exp-${idx}" value="${escapeHtml(cp?.explanation || "")}" />
                             </div>
                           </div>
                           <button type="button" class="btn btn-primary btn-sm" data-sl-cp-save="${idx}">✓ Lưu Checkpoint vào slide</button>
                         </div>`
                      : ""
                    }
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function bindVoiceSelectorEvents(prefixId) {
    container.querySelector(`#${prefixId}-engine`)?.addEventListener("change", (e) => {
      state.selectedEngine = e.target.value;
      ensureValidVoiceSelection();
      saveVoiceCfg({ selectedEngine: state.selectedEngine, selectedVoiceId: state.selectedVoiceId });
      render();
    });
    container.querySelector(`#${prefixId}-voice-id`)?.addEventListener("change", (e) => {
      state.selectedVoiceId = e.target.value;
      saveVoiceCfg({ selectedVoiceId: state.selectedVoiceId });
    });
    container.querySelector(`#${prefixId}-vp`)?.addEventListener("change", (e) => {
      state.selectedProfileUid = e.target.value;
    });
    container.querySelector(`#${prefixId}-rate`)?.addEventListener("change", (e) => {
      state.speechRate = e.target.value;
      saveVoiceCfg({ speechRate: state.speechRate });
    });
  }

  function render() {
    if (state.loadingEditor) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div><p style="margin:0;color:var(--text-muted);">Đang mở trình biên tập Video bài giảng...</p></div>`;
      return;
    }

    if (state.editingLecture) {
      container.innerHTML = renderSlideEditor();
      bindEditorEvents();
      return;
    }

    container.innerHTML = `
      <div class="ils-studio-wrap">
        ${typeof onBackToPlayer === "function"
          ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
               <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-back-player">← Quay lại danh sách Video Bài giảng</button>
             </div>`
          : ""
        }
        ${renderVoiceCard()}
        ${renderImportCard()}
        ${renderLecturesListCard()}
      </div>
    `;
    bindMainEvents();
  }

  function bindMainEvents() {
    container.querySelector("#ils-btn-back-player")?.addEventListener("click", () => {
      stopInteractiveStudioTimers();
      onBackToPlayer?.();
    });

    bindVoiceSelectorEvents("ils-def");

    container.querySelector("#ils-btn-recheck-3b")?.addEventListener("click", loadVoiceStatus);
    container.querySelector("#ils-btn-save-vs")?.addEventListener("click", () => {
      state.voicestudioUrl = (container.querySelector("#ils-vs-url")?.value || "http://127.0.0.1:3900").trim();
      state.voicestudioApiKey = (container.querySelector("#ils-vs-key")?.value || "").trim();
      saveVoiceCfg({ voicestudioUrl: state.voicestudioUrl, voicestudioApiKey: state.voicestudioApiKey });
      loadVoiceStatus();
    });
    container.querySelector("#ils-btn-copy-cmd")?.addEventListener("click", async () => {
      const cmd = container.querySelector("#ils-setup-cmd")?.textContent || "";
      try {
        await navigator.clipboard.writeText(cmd);
        showToast("Đã sao chép lệnh cài đặt! Hãy dán vào Terminal trên máy Mac.", "success");
      } catch {
        showToast("Lệnh cài đặt: " + cmd, "info");
      }
    });

    container.querySelectorAll("[data-vp-default]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.staffSetDefaultVoiceProfile(btn.dataset.vpDefault);
          state.voiceProfiles = res.profiles || [];
          state.selectedProfileUid = btn.dataset.vpDefault;
          showToast(res.message || "Đã đổi giọng mặc định.", "success");
          render();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    container.querySelectorAll("[data-vp-delete]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!window.confirm("Xoá mẫu giọng nói này?")) return;
        try {
          const res = await api.staffDeleteVoiceProfile(btn.dataset.vpDelete);
          state.voiceProfiles = res.profiles || [];
          showToast(res.message || "Đã xoá mẫu giọng.", "success");
          render();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    container.querySelector("#ils-vp-name")?.addEventListener("input", (e) => {
      state.newVoiceName = e.target.value;
    });
    container.querySelector("#ils-vp-transcript")?.addEventListener("input", (e) => {
      state.newVoiceTranscript = e.target.value;
    });
    container.querySelector("#ils-btn-upload-vp")?.addEventListener("click", async () => {
      const file = container.querySelector("#ils-vp-file")?.files?.[0];
      if (!file) {
        showToast("Vui lòng chọn tệp âm thanh mẫu giọng.", "warning");
        return;
      }
      state.uploadingVoice = true;
      render();
      try {
        const res = await api.staffUploadVoiceProfile(file, {
          name: state.newVoiceName,
          transcript: state.newVoiceTranscript,
          set_default: true,
        });
        state.voiceProfiles = res.profiles || [];
        state.selectedProfileUid = res.profile_uid || state.selectedProfileUid;
        state.newVoiceName = "";
        state.newVoiceTranscript = "";
        showToast(res.message || "Đã lưu mẫu giọng!", "success");
      } catch (err) {
        showToast(err.message || "Không tải lên được mẫu giọng.", "error");
      } finally {
        state.uploadingVoice = false;
        render();
      }
    });

    container.querySelectorAll("[data-src-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.sourceTab = btn.dataset.srcTab;
        render();
      });
    });

    container.querySelector("#ils-target-topic")?.addEventListener("change", async (e) => {
      state.targetTopicId = e.target.value;
      state.targetLessonId = "";
      await ensureLessonsForTopic(state.targetTopicId);
      if (state.filterTopicOnly) loadLectures();
      render();
    });
    container.querySelector("#ils-target-lesson")?.addEventListener("change", (e) => {
      state.targetLessonId = e.target.value;
    });
    container.querySelector("#ils-custom-title")?.addEventListener("input", (e) => {
      state.customTitle = e.target.value;
    });
    container.querySelector("#ils-auto-cp")?.addEventListener("change", (e) => {
      state.autoCheckpoints = e.target.checked;
    });
    container.querySelector("#ils-auto-voice")?.addEventListener("change", (e) => {
      state.autoVoiceOnImport = e.target.checked;
    });

    container.querySelector("#ils-local-search")?.addEventListener("input", (e) => {
      state.localSearch = e.target.value;
      render();
      const inp = container.querySelector("#ils-local-search");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    container.querySelector("#ils-btn-refresh-local")?.addEventListener("click", loadLocalPptx);

    // 1-Click import from GIÁO ÁN ĐIỆN TỬ (kèm tự động tạo giọng đồng nhất!)
    container.querySelectorAll("[data-import-local]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const fname = btn.dataset.importLocal;
        if (!fname || state.importingFile) return;
        state.importingFile = fname;
        render();
        try {
          const eff = resolveEffectiveEngine();
          const res = await api.staffImportLocalPptx({
            filename: fname,
            topic_id: state.targetTopicId,
            lesson_id: state.targetLessonId,
            title: state.customTitle,
            auto_checkpoints: state.autoCheckpoints,
            auto_voice: state.autoVoiceOnImport,
            engine: state.selectedEngine,
            voice_id: eff === "voicestudio" || eff === "edge_tts" ? state.selectedVoiceId : "",
            voicestudio_url: state.voicestudioUrl,
            voicestudio_api_key: state.voicestudioApiKey,
            profile_uid: state.selectedProfileUid,
          });
          showToast(res.message || "Đã tạo Video bài giảng tương tác!", "success");
          state.customTitle = "";
          await Promise.all([loadLocalPptx(), loadLectures()]);
          if (res.lecture?.lecture_uid) {
            await openLectureEditor(res.lecture.lecture_uid);
          }
        } catch (err) {
          showToast(err.message || "Lỗi khi nhập file PowerPoint.", "error");
        } finally {
          state.importingFile = "";
          render();
        }
      });
    });

    // Upload PPTX from browser (kèm tự động tạo giọng đồng nhất!)
    container.querySelector("#ils-pptx-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      state.uploadLoading = true;
      state.uploadProgressPct = 5;
      state.uploadProgressText = `Đang tải lên "${file.name}"...`;
      render();
      try {
        const eff = resolveEffectiveEngine();
        const res = await api.staffImportPptxUpload(
          file,
          {
            topic_id: state.targetTopicId,
            lesson_id: state.targetLessonId,
            title: state.customTitle,
            auto_checkpoints: state.autoCheckpoints,
            auto_voice: state.autoVoiceOnImport,
            engine: state.selectedEngine,
            voice_id: eff === "voicestudio" || eff === "edge_tts" ? state.selectedVoiceId : "",
            voicestudio_url: state.voicestudioUrl,
            voicestudio_api_key: state.voicestudioApiKey,
            profile_uid: state.selectedProfileUid,
          },
          (p) => {
            state.uploadProgressPct = p.percent || 10;
            if (p.phase === "uploading") {
              const mbDone = (p.loaded / (1024 * 1024)).toFixed(1);
              const mbTot = (p.total / (1024 * 1024)).toFixed(1);
              state.uploadProgressText = `Đang tải lên: ${p.percent}% (${mbDone} / ${mbTot} MB)...`;
            } else {
              state.uploadProgressText = "Đã tải lên 100% — Đang phân tích bố cục 16:9 & hiệu ứng PowerPoint...";
            }
            const bar = container.querySelector(".ils-upload-dropzone .progress-bar-fill");
            if (bar) bar.style.width = `${state.uploadProgressPct}%`;
          }
        );
        showToast(res.message || "Đã tạo Video bài giảng tương tác!", "success");
        state.customTitle = "";
        await loadLectures();
        if (res.lecture?.lecture_uid) {
          await openLectureEditor(res.lecture.lecture_uid);
        }
      } catch (err) {
        showToast(err.message || "Lỗi tải lên tệp PowerPoint.", "error");
      } finally {
        e.target.value = "";
        state.uploadLoading = false;
        render();
      }
    });

    container.querySelector("#ils-filter-topic")?.addEventListener("change", (e) => {
      state.filterTopicOnly = e.target.checked;
      loadLectures();
    });

    container.querySelectorAll("[data-open-edit]").forEach((btn) => {
      btn.addEventListener("click", () => openLectureEditor(btn.dataset.openEdit));
    });
    container.querySelectorAll("[data-preview-lec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopInteractiveStudioTimers();
        onOpenPlayerLecture?.(btn.dataset.previewLec);
      });
    });
    container.querySelectorAll("[data-del-lec]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!window.confirm("Xác nhận xoá bài giảng tương tác này?")) return;
        try {
          const res = await api.staffDeleteLecture(btn.dataset.delLec);
          showToast(res.message || "Đã xoá bài giảng.", "success");
          await Promise.all([loadLectures(), loadLocalPptx()]);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  function bindEditorEvents() {
    const lec = state.editingLecture;
    if (!lec) return;

    bindVoiceSelectorEvents("ils-ed");

    container.querySelector("#ils-btn-close-editor")?.addEventListener("click", () => {
      stopInteractiveStudioTimers();
      state.editingLecture = null;
      loadLectures();
      render();
    });

    container.querySelector("#ils-ed-preview")?.addEventListener("click", () => {
      stopInteractiveStudioTimers();
      onOpenPlayerLecture?.(lec.lecture_uid);
    });

    container.querySelector("#ils-ed-title")?.addEventListener("input", (e) => {
      lec.title = e.target.value;
    });
    container.querySelector("#ils-ed-topic")?.addEventListener("change", (e) => {
      lec.topic_id = e.target.value;
    });
    container.querySelector("#ils-ed-force")?.addEventListener("change", (e) => {
      state.forceRegenerate = e.target.checked;
    });

    container.querySelector("#ils-ed-save")?.addEventListener("click", async () => {
      state.savingEditor = true;
      render();
      try {
        const res = await api.staffUpdateLecture(lec.lecture_uid, {
          title: lec.title,
          subtitle: lec.subtitle,
          topic_id: lec.topic_id,
          lesson_id: lec.lesson_id,
          status: lec.status,
          voice_profile_uid: state.selectedProfileUid,
          slides: lec.slides,
          recompute_tts: true,
        });
        state.editingLecture = res.lecture;
        showToast(res.message || "Đã lưu tất cả thay đổi!", "success");
        loadLectures();
      } catch (err) {
        showToast(err.message || "Không lưu được chỉnh sửa.", "error");
      } finally {
        state.savingEditor = false;
        render();
      }
    });

    container.querySelector("#ils-ed-synth-all")?.addEventListener("click", () => triggerSynthesis(null));

    container.querySelectorAll("[data-sl-title]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.slTitle);
        if (lec.slides[i]) lec.slides[i].title = inp.value;
      });
    });

    container.querySelectorAll("[data-sl-step-script]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const i = Number(ta.dataset.slStepScript);
        const si = Number(ta.dataset.stI);
        const sl = lec.slides[i];
        if (sl && Array.isArray(sl.timeline_steps) && sl.timeline_steps[si]) {
          sl.timeline_steps[si].script = ta.value;
          sl.timeline_steps[si].tts_text = "";
          sl.narration_script = sl.timeline_steps.map((x) => x.script || "").filter(Boolean).join(" ").trim();
        }
      });
    });

    container.querySelectorAll("[data-sl-script]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const i = Number(ta.dataset.slScript);
        if (lec.slides[i]) lec.slides[i].narration_script = ta.value;
      });
    });

    container.querySelectorAll("[data-sl-synth]").forEach((btn) => {
      btn.addEventListener("click", () => triggerSynthesis(Number(btn.dataset.slSynth)));
    });

    container.querySelectorAll("[data-sl-rec]").forEach((btn) => {
      btn.addEventListener("click", () => toggleMicRecording(Number(btn.dataset.slRec)));
    });

    container.querySelectorAll("[data-sl-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.slHide);
        if (lec.slides[i]) {
          lec.slides[i].hidden = !lec.slides[i].hidden;
          render();
        }
      });
    });

    container.querySelectorAll("[data-sl-cp-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.slCpToggle);
        state.editingCheckpointIdx = state.editingCheckpointIdx === i ? -1 : i;
        render();
      });
    });

    container.querySelectorAll("[data-sl-cp-save]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.slCpSave);
        const q = (container.querySelector(`#ils-cp-q-${i}`)?.value || "").trim();
        const opts = [0, 1, 2, 3].map((oi) => (container.querySelector(`#ils-cp-opt-${i}-${oi}`)?.value || "").trim());
        const corr = Number(container.querySelector(`#ils-cp-corr-${i}`)?.value || 0);
        const exp = (container.querySelector(`#ils-cp-exp-${i}`)?.value || "").trim();
        if (!q || opts.filter(Boolean).length < 2) {
          showToast("Vui lòng nhập câu hỏi và ít nhất 2 phương án trả lời.", "warning");
          return;
        }
        lec.slides[i].checkpoint = {
          type: "mcq",
          source: "manual",
          question: q,
          options: opts,
          correct_index: corr,
          explanation: exp,
        };
        lec.checkpoint_count = lec.slides.filter((s) => s.checkpoint).length;
        state.editingCheckpointIdx = -1;
        showToast(`Đã gắn Checkpoint vào Slide ${i + 1} (nhớ bấm Lưu tất cả thay đổi).`, "success");
        render();
      });
    });

    container.querySelectorAll("[data-sl-cp-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.slCpRemove);
        if (lec.slides[i]) {
          lec.slides[i].checkpoint = null;
          lec.checkpoint_count = lec.slides.filter((s) => s.checkpoint).length;
          state.editingCheckpointIdx = -1;
          render();
        }
      });
    });
  }

  ensureLessonsForTopic(state.targetTopicId);
  loadVoiceStatus();
  loadLocalPptx();
  loadLectures();
  if (initialEditUid) {
    openLectureEditor(initialEditUid);
  }
}
