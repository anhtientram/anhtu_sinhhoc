// Xưởng tạo Bài giảng tương tác từ PowerPoint (.pptx) & Lồng tiếng Giọng Thầy Offline (Phương án 3B)
// Hỗ trợ:
//  1) Tải file PowerPoint (.pptx) từ máy tính (có thanh tiến độ, lên tới 250 MB)
//  2) Quét & nhập tức thì từ thư mục "GIÁO ÁN ĐIỆN TỬ" trên máy Mac (không cần upload qua mạng)
//  3) Quản lý hồ sơ giọng nói Thầy (2 bản thu sẵn + tải thêm + sửa văn bản đối chiếu)
//  4) Biên tập kịch bản từng slide, chuẩn hóa phát âm thuật ngữ Sinh học 12,
//     chạy lồng tiếng giọng Thầy 3B theo thời gian thực HOẶC thu âm trực tiếp từng slide bằng micro.

import { api, withBase } from "./api.js";
import { escapeHtml, formatBioHtml } from "./format.js";

let _ttsPollTimer = null;
let _mediaRecorder = null;
let _mediaStream = null;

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

  const state = {
    sourceTab: "local", // "local" | "upload"
    voiceStatusLoading: true,
    voiceEnv: null,
    voiceProfiles: [],
    uploadingVoice: false,
    newVoiceName: "",
    newVoiceTranscript: "",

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
    selectedProfileUid: "",
    selectedEngine: "auto",
    forceRegenerate: false,
    ttsJob: null,
    recordingSlideIdx: -1,
    uploadingSlideIdx: -1,
    editingCheckpointIdx: -1,
  };

  if (activeTopic?.id && Array.isArray(activeTopic.lessons)) {
    state.topicLessonsCache[activeTopic.id] = activeTopic.lessons;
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
      const res = await api.staffVoiceStatus();
      state.voiceEnv = res.env || null;
      state.voiceProfiles = res.profiles || [];
      if (!state.selectedProfileUid && state.voiceProfiles.length) {
        const def = state.voiceProfiles.find((p) => p.is_default) || state.voiceProfiles[0];
        state.selectedProfileUid = def.profile_uid;
      }
    } catch (err) {
      showToast(err.message || "Không kiểm tra được trạng thái giọng nói 3B.", "error");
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
    } catch (err) {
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
      if (res.lecture?.voice_profile_uid) {
        state.selectedProfileUid = res.lecture.voice_profile_uid;
      }
      // Kiểm tra xem bài này có đang chạy tiến trình lồng tiếng nền không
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
          // Bảo toàn các văn bản đang nhập nhưng cập nhật audio_url & audio_ready_count realtime!
          const freshSlides = res.lecture.slides || [];
          (state.editingLecture.slides || []).forEach((sl, i) => {
            if (freshSlides[i]?.audio_url) {
              sl.audio_url = freshSlides[i].audio_url;
              sl.audio_source = freshSlides[i].audio_source;
            }
          });
          state.editingLecture.audio_ready_count = res.lecture.audio_ready_count;
        }
        if (!state.ttsJob || ["done", "error", "idle"].includes(state.ttsJob.status)) {
          clearInterval(_ttsPollTimer);
          _ttsPollTimer = null;
          if (state.ttsJob?.status === "done") {
            showToast(state.ttsJob.message || "Hoàn tất lồng tiếng giọng Thầy!", "success");
            loadLectures();
          } else if (state.ttsJob?.status === "error") {
            showToast(state.ttsJob.message || "Lồng tiếng gặp lỗi.", "error");
          }
        }
        render();
      } catch {
        clearInterval(_ttsPollTimer);
        _ttsPollTimer = null;
      }
    }, 1800);
  }

  async function triggerSynthesis(slideIndex = null) {
    if (!state.editingLecture) return;
    const uid = state.editingLecture.lecture_uid;
    // Lưu chỉnh sửa kịch bản trước khi tổng hợp giọng
    try {
      await api.staffUpdateLecture(uid, {
        title: state.editingLecture.title,
        subtitle: state.editingLecture.subtitle,
        topic_id: state.editingLecture.topic_id,
        lesson_id: state.editingLecture.lesson_id,
        status: state.editingLecture.status,
        voice_profile_uid: state.selectedProfileUid,
        slides: state.editingLecture.slides,
      });
    } catch (err) {
      showToast(`Chưa lưu được kịch bản trước khi lồng tiếng: ${err.message}`, "error");
      return;
    }

    try {
      const res = await api.staffSynthesizeLectureVoice(uid, {
        profile_uid: state.selectedProfileUid,
        slide_index: slideIndex,
        engine: state.selectedEngine,
        force_regenerate: slideIndex !== null ? true : state.forceRegenerate,
      });
      if (res.already_done) {
        showToast(res.message, "info");
        return;
      }
      state.ttsJob = res.job || null;
      showToast(res.message || "Đang lồng tiếng giọng Thầy...", "info");
      render();
      startPollingTts(uid);
    } catch (err) {
      showToast(err.message || "Không thể bắt đầu lồng tiếng 3B.", "error");
      render();
    }
  }

  async function toggleMicRecording(slideIdx) {
    if (!state.editingLecture) return;
    // Nếu đang thu âm slide này -> Dừng & lưu
    if (state.recordingSlideIdx === slideIdx && _mediaRecorder) {
      try {
        _mediaRecorder.stop();
      } catch {}
      return;
    }
    // Dừng bản thu khác nếu có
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
      showToast(`🔴 Đang ghi âm giọng Thầy cho Slide ${slideIdx + 1}... Bấm lại nút Dừng để lưu.`, "info");
      render();
    } catch (err) {
      showToast("Không thể truy cập Micro: " + (err.message || "Vui lòng cấp quyền Microphone cho trình duyệt."), "error");
    }
  }

  function renderVoiceCard() {
    const env = state.voiceEnv;
    const profiles = state.voiceProfiles || [];
    return `
      <div class="card ils-card">
        <div class="ils-card-head">
          <div>
            <h3 class="card-title" style="margin:0 0 4px;">🎙 Bước 1: Hồ sơ Giọng nói Thầy (Phương án 3B — Offline miễn phí trên macOS)</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Nhân bản giọng nói trực tiếp trên máy Mac (VieNeu-TTS / F5-TTS-Vietnamese) từ đoạn thu âm mẫu 10–25 giây, không tốn phí API đám mây.
            </p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-recheck-3b">↻ Kiểm tra lại môi trường 3B</button>
        </div>

        ${state.voiceStatusLoading
          ? `<div style="font-size:0.84rem;color:var(--text-muted);">Đang kiểm tra môi trường lồng tiếng 3B trên máy...</div>`
          : env?.ready
          ? `<div class="ils-env-banner is-ready">
               <div>
                 <strong>✓ Bộ lồng tiếng Giọng Thầy Offline (3B) đã sẵn sàng!</strong>
                 <div style="font-size:0.81rem;margin-top:2px;">
                   Engine phát hiện: <strong>${escapeHtml((env.available_engines || []).join(", "))}</strong>
                   ${env.apple_silicon ? " · Chip Apple Silicon" : ""}
                   ${env.mps_available ? " (Tăng tốc GPU MPS ✓)" : ""}
                   ${env.has_afconvert ? " · Nén M4A tự động ✓" : ""}
                 </div>
               </div>
             </div>`
          : `<div class="ils-env-banner is-setup">
               <div style="flex:1;min-width:240px;">
                 <strong>⚙️ Cần chạy 1 lệnh cài đặt duy nhất để kích hoạt lồng tiếng Giọng Thầy Offline (3B):</strong>
                 <p style="margin:4px 0 8px;font-size:0.81rem;color:#475569;">
                   (Lưu ý: Thầy vẫn có thể tạo Bài giảng tương tác từ PowerPoint &amp; ghi âm trực tiếp từng slide ngay bây giờ — lệnh dưới đây giúp tự động hóa lồng giọng AI 3B cho cả bài!)
                 </p>
                 <div class="ils-cmd-box">
                   <code id="ils-setup-cmd">${escapeHtml(env?.setup_command || 'cd "/Users/bachanhtu/Desktop/APP-SINH HỌC 12" && bash setup_voice_3b.sh')}</code>
                   <button type="button" class="btn btn-primary btn-sm" id="ils-btn-copy-cmd">📋 Sao chép lệnh</button>
                 </div>
               </div>
             </div>`
        }

        <!-- Danh sách mẫu giọng đã lưu -->
        <div style="margin-top:14px;">
          <div style="font-size:0.84rem;font-weight:700;margin-bottom:8px;">
            Bản thu âm mẫu giọng nói của Thầy (${profiles.length} mẫu)
          </div>
          ${profiles.length
            ? `<div class="ils-voice-list">
                 ${profiles
                   .map(
                     (vp) => `
                       <div class="ils-voice-item ${vp.is_default ? "is-default" : ""}">
                         <div class="ils-voice-item-top">
                           <div>
                             <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                               <strong>${escapeHtml(vp.name)}</strong>
                               ${vp.is_default ? `<span class="pill pill-green">★ Giọng mặc định</span>` : ""}
                               ${vp.duration_seconds ? `<span class="pill pill-muted">${Math.round(vp.duration_seconds)}s</span>` : ""}
                               ${!vp.audio_available ? `<span class="pill pill-red">⚠ Thiếu tệp gốc</span>` : ""}
                             </div>
                             ${vp.audio_url
                               ? `<audio controls preload="none" src="${escapeHtml(withBase(vp.audio_url))}" style="height:32px;margin-top:6px;max-width:340px;width:100%;"></audio>`
                               : ""
                             }
                           </div>
                           <div style="display:flex;gap:6px;flex-wrap:wrap;">
                             ${!vp.is_default
                               ? `<button type="button" class="btn btn-soft btn-sm" data-vp-default="${escapeHtml(vp.profile_uid)}">★ Đặt mặc định</button>`
                               : ""
                             }
                             <button type="button" class="btn btn-ghost btn-sm" data-vp-delete="${escapeHtml(vp.profile_uid)}" style="color:#dc2626;">Xoá</button>
                           </div>
                         </div>
                         <details style="margin-top:6px;">
                           <summary style="cursor:pointer;font-size:0.78rem;color:var(--primary);font-weight:600;">Xem / sửa nội dung văn bản đối chiếu (Transcript)</summary>
                           <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                             <textarea class="form-control form-control-sm" rows="2" data-vp-tr-input="${escapeHtml(vp.profile_uid)}">${escapeHtml(vp.transcript || "")}</textarea>
                             <div>
                               <button type="button" class="btn btn-secondary btn-sm" data-vp-save-tr="${escapeHtml(vp.profile_uid)}">💾 Lưu văn bản mẫu</button>
                             </div>
                           </div>
                         </details>
                       </div>
                     `
                   )
                   .join("")}
               </div>`
            : `<div style="font-size:0.82rem;color:var(--text-muted);padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px dashed var(--border);">
                 Chưa có bản thu âm mẫu nào. Hãy tải lên 1 tệp thu âm (.m4a, .mp3, .wav) khoảng 15–25 giây giọng Thầy đọc rõ ràng bên dưới.
               </div>`
          }
        </div>

        <!-- Tải thêm mẫu giọng mới -->
        <details style="margin-top:12px;">
          <summary style="cursor:pointer;font-size:0.84rem;font-weight:700;color:var(--primary);">+ Tải thêm bản thu âm mẫu giọng nói mới (.m4a / .mp3 / .wav)</summary>
          <div style="margin-top:10px;padding:12px;border-radius:10px;border:1px solid var(--border);background:#f8fafc;">
            <div class="form-row-2">
              <div class="form-group" style="margin-bottom:8px;">
                <label>Tên mẫu giọng</label>
                <input type="text" class="form-control form-control-sm" id="ils-vp-name" value="${escapeHtml(state.newVoiceName)}" placeholder="VD: Giọng Thầy phòng yên tĩnh (20s)" />
              </div>
              <div class="form-group" style="margin-bottom:8px;">
                <label>Chọn tệp âm thanh mẫu *</label>
                <input type="file" class="form-control form-control-sm" id="ils-vp-file" accept=".m4a,.mp3,.wav,.ogg,.webm,audio/*" ${state.uploadingVoice ? "disabled" : ""} />
              </div>
            </div>
            <div class="form-group" style="margin-bottom:8px;">
              <label>Nội dung văn bản chính xác của đoạn thu âm (giúp F5-TTS &amp; VieNeu-TTS nhân bản chuẩn từng thanh điệu)</label>
              <textarea class="form-control form-control-sm" rows="2" id="ils-vp-transcript" placeholder="Nhập đúng từng chữ Thầy đọc trong tệp ghi âm mẫu...">${escapeHtml(state.newVoiceTranscript)}</textarea>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="ils-btn-upload-vp" ${state.uploadingVoice ? "disabled" : ""}>
              ${state.uploadingVoice ? "Đang tải lên mẫu giọng..." : "📤 Lưu mẫu giọng nói này"}
            </button>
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
            <h3 class="card-title" style="margin:0 0 4px;">📤 Bước 2: Chuyển đổi PowerPoint (.pptx) thành Bài giảng tương tác</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Chọn tải file từ máy tính HOẶC lấy trực tiếp từ thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong> (xử lý tức thì cả file 100–250 MB không cần chờ upload!).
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

        <!-- Cấu hình Chủ đề / Bài học đích -->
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

        <label style="display:inline-flex;align-items:center;gap:7px;font-size:0.83rem;margin:10px 0 14px;cursor:pointer;">
          <input type="checkbox" id="ils-auto-cp" ${state.autoCheckpoints ? "checked" : ""} />
          <span>Tự động chèn câu hỏi tương tác <strong>Checkpoint</strong> (từ slide câu hỏi trong PPTX &amp; ngân hàng câu hỏi của Chủ đề)</span>
        </label>

        ${state.sourceTab === "local"
          ? `
            <div class="ils-local-panel">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                <div style="font-size:0.82rem;color:var(--text-secondary);">
                  ${state.localData?.found
                    ? `📁 Đang quét thư mục: <strong>${escapeHtml(state.localData.folder_name)}</strong> (${state.localData.pptx_count} file <code>.pptx</code>${state.localData.legacy_ppt_count ? ` · ${state.localData.legacy_ppt_count} file <code>.ppt</code> cũ` : ""})`
                    : `⚠ Không tìm thấy thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong> trong dự án.`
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
                     Chưa thấy tệp <code>.pptx</code> nào khớp bộ lọc trong thư mục <strong>GIÁO ÁN ĐIỆN TỬ</strong>. Thầy có thể đặt file <code>.pptx</code> vào thư mục này rồi bấm Quét lại, hoặc chuyển sang tab <strong>Tải file PowerPoint</strong>.
                   </div>`
                : `<div class="ils-local-list">
                     ${filteredLocal
                       .map((f) => {
                         const isBusy = state.importingFile === f.filename;
                         return `
                           <div class="ils-local-row ${f.supported ? "" : "is-legacy"}">
                             <div class="ils-local-info">
                               <div class="ils-local-name">
                                 <span>${f.supported ? "📊" : "⚠️"}</span>
                                 <strong>${escapeHtml(f.basename)}</strong>
                                 <span class="pill pill-muted">${f.size_mb} MB</span>
                                 ${f.folder ? `<span class="pill pill-primary">📁 ${escapeHtml(f.folder)}</span>` : ""}
                                 ${f.imported ? `<span class="pill pill-green">✓ Đã tạo (${f.imported.slide_count} slide)</span>` : ""}
                               </div>
                               ${!f.supported
                                 ? `<div style="font-size:0.77rem;color:#b45309;margin-top:3px;">Định dạng .ppt đời cũ — mở trong PowerPoint trên máy Mac -> File -> Save As -> chọn <strong>.pptx</strong> để nhập.</div>`
                                 : ""
                               }
                             </div>
                             <div style="display:flex;gap:6px;flex-shrink:0;">
                               ${f.imported
                                 ? `<button type="button" class="btn btn-soft btn-sm" data-open-edit="${escapeHtml(f.imported.lecture_uid)}">✏️ Biên tập</button>`
                                 : ""
                               }
                               <button type="button" class="btn btn-primary btn-sm" data-import-local="${escapeHtml(f.filename)}" ${!f.supported || Boolean(state.importingFile) ? "disabled" : ""}>
                                 ${isBusy ? "Đang chuyển đổi..." : f.imported ? "⚡ Tạo bản mới" : "⚡ Tạo bài giảng tương tác"}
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
              <div style="font-size:2rem;margin-bottom:6px;">📊</div>
              <div style="font-weight:700;margin-bottom:4px;">Tải lên bài giảng điện tử PowerPoint (.pptx)</div>
              <p style="margin:0 0 12px;font-size:0.82rem;color:var(--text-muted);">
                Tự động trích xuất từng slide, hình ảnh, bảng, SmartArt, ghi chú giảng bài &amp; tạo kịch bản lồng tiếng (hỗ trợ tối đa 250 MB).
              </p>
              <label class="btn btn-primary" style="cursor:pointer;">
                ${state.uploadLoading ? "Đang tải lên & chuyển đổi PowerPoint..." : "📤 Chọn tệp PowerPoint (.pptx) từ máy tính"}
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
            <h3 class="card-title" style="margin:0 0 4px;">🎬 Bước 3: Danh sách Bài giảng tương tác đã tạo (${state.lectures.length})</h3>
            <p style="margin:0;font-size:0.83rem;color:var(--text-muted);">
              Bấm <strong>Biên tập &amp; Lồng tiếng</strong> để chỉnh kịch bản từng slide và bấm 1 nút lồng giọng Thầy (3B) cho cả bài!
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
                             🎙 Lồng tiếng: ${lec.audio_ready_count}/${lec.slide_count}
                           </span>
                           ${lec.checkpoint_count > 0 ? `<span class="pill pill-amber">💡 ${lec.checkpoint_count} Checkpoint</span>` : ""}
                         </div>
                         <div style="font-weight:700;font-size:0.95rem;">${formatBioHtml(lec.title)}</div>
                         <div style="font-size:0.78rem;color:var(--text-muted);">Nguồn: ${escapeHtml(lec.source_filename || "PowerPoint")}</div>
                       </div>
                       <div class="ils-lec-actions">
                         ${typeof onOpenPlayerLecture === "function"
                           ? `<button type="button" class="btn btn-soft btn-sm" data-preview-lec="${escapeHtml(lec.lecture_uid)}">▶ Xem thử</button>`
                           : ""
                         }
                         <button type="button" class="btn btn-primary btn-sm" data-open-edit="${escapeHtml(lec.lecture_uid)}">✏️ Biên tập &amp; Lồng tiếng</button>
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
              <h3 class="card-title" style="margin:0 0 4px;">✏️ Biên tập &amp; Lồng tiếng: ${formatBioHtml(lec.title)}</h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:0.8rem;">
                <span class="pill pill-primary">${slides.length} slide</span>
                <span class="pill ${lec.audio_ready_count >= slides.length ? "pill-green" : "pill-amber"}">🎙 Đã lồng tiếng: ${lec.audio_ready_count}/${slides.length} slide</span>
                <span class="pill pill-muted">💡 ${lec.checkpoint_count} câu hỏi Checkpoint</span>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${typeof onOpenPlayerLecture === "function"
                ? `<button type="button" class="btn btn-soft" id="ils-ed-preview">▶ Mở trình phát xem thử</button>`
                : ""
              }
              <button type="button" class="btn btn-primary" id="ils-ed-save" ${state.savingEditor ? "disabled" : ""}>
                ${state.savingEditor ? "Đang lưu..." : "💾 Lưu tất cả thay đổi"}
              </button>
            </div>
          </div>

          <!-- Thông tin chung bài giảng -->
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

          <!-- Bảng điều khiển Lồng tiếng Giọng Thầy 3B toàn bài -->
          <div class="ils-tts-console">
            <div class="ils-tts-controls">
              <div class="form-group" style="margin:0;min-width:210px;flex:1;">
                <label>Chọn mẫu giọng Thầy (3B)</label>
                <select class="form-control form-control-sm" id="ils-ed-vp">
                  ${state.voiceProfiles.length
                    ? state.voiceProfiles
                        .map((vp) => `<option value="${escapeHtml(vp.profile_uid)}" ${vp.profile_uid === state.selectedProfileUid ? "selected" : ""}>${escapeHtml(vp.name)}</option>`)
                        .join("")
                    : `<option value="">-- Chưa có bản thu âm mẫu --</option>`
                  }
                </select>
              </div>
              <div class="form-group" style="margin:0;min-width:170px;">
                <label>Engine Offline 3B</label>
                <select class="form-control form-control-sm" id="ils-ed-engine">
                  <option value="auto" ${state.selectedEngine === "auto" ? "selected" : ""}>Tự động (Khuyến nghị)</option>
                  <option value="vieneu" ${state.selectedEngine === "vieneu" ? "selected" : ""}>VieNeu-TTS (Nhanh)</option>
                  <option value="f5_tts" ${state.selectedEngine === "f5_tts" ? "selected" : ""}>F5-TTS-Vietnamese</option>
                </select>
              </div>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.81rem;cursor:pointer;padding-bottom:6px;">
                <input type="checkbox" id="ils-ed-force" ${state.forceRegenerate ? "checked" : ""} />
                <span>Tạo lại cả slide đã có giọng</span>
              </label>
              <button type="button" class="btn btn-primary" id="ils-ed-synth-all" ${jobRunning ? "disabled" : ""}>
                ${jobRunning ? "⏳ Đang lồng tiếng giọng Thầy..." : "🎙 Lồng tiếng toàn bài (Giọng Thầy 3B)"}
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

        <!-- Danh sách thẻ biên tập từng Slide -->
        <div class="ils-slides-stack">
          ${slides
            .map((sl, idx) => {
              const isRec = state.recordingSlideIdx === idx;
              const isUp = state.uploadingSlideIdx === idx;
              const cpOpen = state.editingCheckpointIdx === idx;
              const cp = sl.checkpoint;
              return `
                <div class="card ils-slide-card ${sl.hidden ? "is-hidden" : ""}">
                  <div class="ils-slide-card-head">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span class="rt-num-badge is-teal">Slide ${idx + 1}</span>
                      <input type="text" class="form-control form-control-sm ils-sl-title-inp" data-sl-title="${idx}" value="${escapeHtml(sl.title || "")}" style="min-width:220px;font-weight:700;" />
                      ${(sl.images || []).length ? `<span class="pill pill-muted">🖼 ${sl.images.length} ảnh</span>` : ""}
                      ${(sl.tables || []).length ? `<span class="pill pill-muted">📊 ${sl.tables.length} bảng</span>` : ""}
                      ${sl.audio_url ? `<span class="pill pill-green">🎙 Đã có âm thanh</span>` : `<span class="pill pill-muted">Chưa có giọng 3B</span>`}
                      ${cp ? `<span class="pill pill-amber">💡 Có Checkpoint</span>` : ""}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-soft btn-sm" data-sl-synth="${idx}" ${jobRunning ? "disabled" : ""}>🎙 Tạo giọng slide này</button>
                      <button type="button" class="btn ${isRec ? "btn-primary" : "btn-secondary"} btn-sm" data-sl-rec="${idx}" ${isUp ? "disabled" : ""} style="${isRec ? "background:#dc2626;border-color:#dc2626;" : ""}">
                        ${isRec ? "⏹ Dừng & Lưu ghi âm" : isUp ? "Đang lưu..." : "🔴 Thu âm trực tiếp"}
                      </button>
                      <button type="button" class="btn btn-secondary btn-sm" data-sl-cp-toggle="${idx}">
                        ${cp ? "💡 Sửa Checkpoint" : "+ Checkpoint"}
                      </button>
                      <button type="button" class="btn btn-ghost btn-sm" data-sl-hide="${idx}">
                        ${sl.hidden ? "👁 Hiện lại" : "Ẩn slide"}
                      </button>
                    </div>
                  </div>

                  <div class="ils-slide-card-body">
                    ${(sl.images || []).length
                      ? `<div class="ils-sl-thumbs">
                           ${sl.images
                             .slice(0, 3)
                             .map((src) => `<img src="${escapeHtml(withBase(src))}" alt="Ảnh slide ${idx + 1}" loading="lazy" />`)
                             .join("")}
                         </div>`
                      : ""
                    }

                    <div class="form-group" style="margin:0 0 8px;">
                      <label style="font-size:0.8rem;">Kịch bản lời giảng tiếng Việt (hiển thị phụ đề CC &amp; nguồn để đọc):</label>
                      <textarea class="form-control form-control-sm" rows="3" data-sl-script="${idx}">${escapeHtml(sl.narration_script || "")}</textarea>
                    </div>

                    <details>
                      <summary style="cursor:pointer;font-size:0.78rem;color:var(--text-secondary);font-weight:600;">
                        Bản chuẩn hóa phát âm Sinh học 12 cho AI 3B (DNA → đê en a, NST → nhiễm sắc thể...)
                      </summary>
                      <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                        <textarea class="form-control form-control-sm" rows="2" data-sl-tts="${idx}">${escapeHtml(sl.tts_text || "")}</textarea>
                        <div>
                          <button type="button" class="btn btn-secondary btn-sm" data-sl-norm="${idx}">⚡ Tự chuẩn hóa thuật ngữ Sinh học 12 từ lời giảng</button>
                        </div>
                      </div>
                    </details>

                    ${sl.audio_url
                      ? `<div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                           <audio controls preload="none" src="${escapeHtml(withBase(sl.audio_url))}" style="height:34px;max-width:380px;width:100%;"></audio>
                           <span style="font-size:0.76rem;color:var(--text-muted);">Nguồn: ${escapeHtml(sl.audio_source || "audio")}</span>
                         </div>`
                      : ""
                    }

                    ${cpOpen
                      ? `<div class="ils-cp-editor">
                           <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                             <strong>💡 Câu hỏi tương tác (Checkpoint) cho Slide ${idx + 1}</strong>
                             ${cp ? `<button type="button" class="btn btn-ghost btn-sm" data-sl-cp-remove="${idx}" style="color:#dc2626;">Xoá Checkpoint</button>` : ""}
                           </div>
                           <div class="form-group" style="margin-bottom:8px;">
                             <label>Câu hỏi</label>
                             <input type="text" class="form-control form-control-sm" id="ils-cp-q-${idx}" value="${escapeHtml(cp?.question || "")}" placeholder="Nhập câu hỏi kiểm tra nhanh kiến thức slide này..." />
                           </div>
                           <div class="form-row-2" style="gap:8px;margin-bottom:8px;">
                             ${[0, 1, 2, 3]
                               .map((oi) => {
                                 const letter = String.fromCharCode(65 + oi);
                                 return `
                                   <div class="form-group" style="margin:0;">
                                     <label>Đáp án ${letter}</label>
                                     <input type="text" class="form-control form-control-sm" id="ils-cp-opt-${idx}-${oi}" value="${escapeHtml((cp?.options || [])[oi] || "")}" />
                                   </div>
                                 `;
                               })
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

  function render() {
    if (state.loadingEditor) {
      container.innerHTML = `<div class="card" style="text-align:center;padding:36px;"><div class="spinner" style="margin:0 auto 10px;"></div><p style="margin:0;color:var(--text-muted);">Đang mở trình biên tập bài giảng...</p></div>`;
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
               <button type="button" class="btn btn-secondary btn-sm" id="ils-btn-back-player">← Quay lại danh sách Bài giảng tương tác</button>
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

    container.querySelector("#ils-btn-recheck-3b")?.addEventListener("click", loadVoiceStatus);
    container.querySelector("#ils-btn-copy-cmd")?.addEventListener("click", async () => {
      const cmd = container.querySelector("#ils-setup-cmd")?.textContent || "";
      try {
        await navigator.clipboard.writeText(cmd);
        showToast("Đã sao chép lệnh cài đặt 3B! Hãy dán vào Terminal trên máy Mac để chạy.", "success");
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

    container.querySelectorAll("[data-vp-save-tr]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const puid = btn.dataset.vpSaveTr;
        const ta = container.querySelector(`[data-vp-tr-input="${CSS.escape(puid)}"]`);
        try {
          const res = await api.staffUpdateVoiceProfile(puid, { transcript: ta?.value || "" });
          state.voiceProfiles = res.profiles || [];
          showToast(res.message || "Đã lưu văn bản đối chiếu.", "success");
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
      const fileInput = container.querySelector("#ils-vp-file");
      const file = fileInput?.files?.[0];
      if (!file) {
        showToast("Vui lòng chọn tệp âm thanh thu âm mẫu giọng trước.", "warning");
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
        showToast(res.message || "Đã lưu mẫu giọng Thầy!", "success");
      } catch (err) {
        showToast(err.message || "Không tải lên được mẫu giọng.", "error");
      } finally {
        state.uploadingVoice = false;
        render();
      }
    });

    // Source tab switch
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

    // 1-Click import from GIÁO ÁN ĐIỆN TỬ
    container.querySelectorAll("[data-import-local]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const fname = btn.dataset.importLocal;
        if (!fname || state.importingFile) return;
        state.importingFile = fname;
        render();
        try {
          const res = await api.staffImportLocalPptx({
            filename: fname,
            topic_id: state.targetTopicId,
            lesson_id: state.targetLessonId,
            title: state.customTitle,
            auto_checkpoints: state.autoCheckpoints,
          });
          showToast(res.message || "Đã tạo bài giảng tương tác thành công!", "success");
          state.customTitle = "";
          await Promise.all([loadLocalPptx(), loadLectures()]);
          if (res.lecture?.lecture_uid) {
            openLectureEditor(res.lecture.lecture_uid);
          }
        } catch (err) {
          showToast(err.message || "Lỗi khi nhập file PowerPoint.", "error");
        } finally {
          state.importingFile = "";
          render();
        }
      });
    });

    // Upload PPTX from browser
    container.querySelector("#ils-pptx-file-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      state.uploadLoading = true;
      state.uploadProgressPct = 5;
      state.uploadProgressText = `Đang tải lên "${file.name}"...`;
      render();
      try {
        const res = await api.staffImportPptxUpload(
          file,
          {
            topic_id: state.targetTopicId,
            lesson_id: state.targetLessonId,
            title: state.customTitle,
            auto_checkpoints: state.autoCheckpoints,
          },
          (p) => {
            state.uploadProgressPct = p.percent || 10;
            if (p.phase === "uploading") {
              const mbDone = (p.loaded / (1024 * 1024)).toFixed(1);
              const mbTot = (p.total / (1024 * 1024)).toFixed(1);
              state.uploadProgressText = `Đang tải lên: ${p.percent}% (${mbDone} / ${mbTot} MB)...`;
            } else {
              state.uploadProgressText = "Đã tải lên 100% — Hệ thống đang phân tích slide & hình ảnh PowerPoint...";
            }
            const bar = container.querySelector(".ils-upload-dropzone .progress-bar-fill");
            if (bar) bar.style.width = `${state.uploadProgressPct}%`;
          }
        );
        showToast(res.message || "Đã tạo bài giảng tương tác!", "success");
        state.customTitle = "";
        await loadLectures();
        if (res.lecture?.lecture_uid) {
          openLectureEditor(res.lecture.lecture_uid);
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
        if (!window.confirm("Xác nhận xoá bài giảng tương tác này cùng toàn bộ hình ảnh/âm thanh của nó?")) return;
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
    container.querySelector("#ils-ed-vp")?.addEventListener("change", (e) => {
      state.selectedProfileUid = e.target.value;
      lec.voice_profile_uid = e.target.value;
    });
    container.querySelector("#ils-ed-engine")?.addEventListener("change", (e) => {
      state.selectedEngine = e.target.value;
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
        });
        state.editingLecture = res.lecture;
        showToast(res.message || "Đã lưu tất cả chỉnh sửa!", "success");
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

    container.querySelectorAll("[data-sl-script]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const i = Number(ta.dataset.slScript);
        if (lec.slides[i]) lec.slides[i].narration_script = ta.value;
      });
    });

    container.querySelectorAll("[data-sl-tts]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const i = Number(ta.dataset.slTts);
        if (lec.slides[i]) lec.slides[i].tts_text = ta.value;
      });
    });

    container.querySelectorAll("[data-sl-norm]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const i = Number(btn.dataset.slNorm);
        const sl = lec.slides[i];
        if (!sl) return;
        try {
          const res = await api.staffPreviewTtsText(sl.narration_script || "");
          sl.tts_text = res.tts_text || "";
          const ta = container.querySelector(`[data-sl-tts="${i}"]`);
          if (ta) ta.value = sl.tts_text;
          showToast(`Đã chuẩn hóa thuật ngữ Sinh học 12 cho Slide ${i + 1}.`, "success");
        } catch (err) {
          showToast(err.message, "error");
        }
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

  // Khởi tạo tải song song
  ensureLessonsForTopic(state.targetTopicId);
  loadVoiceStatus();
  loadLocalPptx();
  loadLectures();
  if (initialEditUid) {
    openLectureEditor(initialEditUid);
  }
}
