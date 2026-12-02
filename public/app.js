const state = {
  messages: [],
  fileContext: "",
  searchMode: false,
  agentMode: false,
  busy: false,
  activeView: "chat",
  recognition: null
};

const $ = (id) => document.getElementById(id);
const token = () => sessionStorage.getItem("hax_access_token") || "";
const authHeaders = () => token() ? { Authorization: "Bearer " + token() } : {};

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3300);
}

function setBusy(value) {
  state.busy = value;
  $("sendButton").disabled = value;
  $("sendButton").textContent = value ? "…" : "↑";
  $("typing").classList.toggle("hidden", !value);
}

function saveHistory() {
  try { localStorage.setItem("hax_chat_history", JSON.stringify(state.messages.slice(-60))); } catch {}
}

function restoreHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem("hax_chat_history") || "[]");
    if (Array.isArray(parsed)) {
      state.messages = parsed.filter((m) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string").slice(-60);
      state.messages.forEach(renderMessage);
      $("welcome").classList.toggle("hidden", state.messages.length > 0);
    }
  } catch {}
  updateRecent();
}

function updateRecent() {
  const container = $("recentList");
  container.innerHTML = "";
  if (!state.messages.length) {
    const empty = document.createElement("div");
    empty.className = "recent-empty";
    empty.textContent = "ستظهر محادثاتك هنا";
    container.append(empty);
    return;
  }
  const first = state.messages.find((m) => m.role === "user");
  const button = document.createElement("button");
  button.className = "recent-item";
  button.textContent = (first?.content || "محادثة جديدة").slice(0, 36);
  button.onclick = () => showView("chat");
  container.append(button);
}

function renderMessage(message) {
  const row = document.createElement("article");
  row.className = "message-row " + (message.role === "user" ? "user-row" : "assistant-row");
  const avatar = document.createElement("div");
  avatar.className = "message-avatar " + (message.role === "user" ? "user-avatar" : "assistant-avatar");
  avatar.textContent = message.role === "user" ? "You" : "H";
  const content = document.createElement("div");
  content.className = "message-content";
  const meta = document.createElement("div");
  meta.className = "message-meta";
  meta.textContent = message.role === "user" ? "YOU" : "HAX.AI";
  const body = document.createElement("div");
  body.className = "message-text";
  body.textContent = message.content;
  content.append(meta, body);
  if (message.role === "assistant") {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const copy = document.createElement("button");
    copy.textContent = "نسخ";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(message.content); toast("تم نسخ الرد."); }
      catch { toast("تعذر النسخ في هذا المتصفح."); }
    };
    const speak = document.createElement("button");
    speak.textContent = "استمع";
    speak.onclick = () => speakText(message.content);
    actions.append(copy, speak);
    content.append(actions);
  }
  row.append(avatar, content);
  $("messages").append(row);
  $("chatScroll").scrollTop = $("chatScroll").scrollHeight;
  return body;
}

function showView(view) {
  state.activeView = view;
  const views = {
    chat: ["chatView", "المحادثة"],
    files: ["filesView", "الملفات"],
    studio: ["studioView", "استوديو الوسائط"],
    agent: ["agentView", "وكيل البرمجة"]
  };
  Object.entries(views).forEach(([key, data]) => $(data[0]).classList.toggle("hidden", key !== view));
  $("viewName").textContent = views[view]?.[1] || "المحادثة";
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
  $("sidebar").classList.remove("mobile-open");
}

function buildContext(extraSearch = "") {
  return [state.fileContext, extraSearch].filter(Boolean).join("\n\n").slice(0, 12000);
}

async function sendMessage() {
  if (state.busy) return;
  const text = $("messageInput").value.trim();
  if (!text) return;
  $("messageInput").value = "";
  $("messageInput").style.height = "auto";
  $("welcome").classList.add("hidden");
  const userMessage = { role: "user", content: text };
  state.messages.push(userMessage);
  renderMessage(userMessage);
  updateRecent();
  saveHistory();
  setBusy(true);

  try {
    let searchContext = "";
    if (state.searchMode) {
      const result = await apiJson("/api/search", { method: "POST", body: JSON.stringify({ query: text }) });
      searchContext = "WEB SEARCH RESULTS (verify dates and sources):\n" +
        (result.answer ? result.answer + "\n" : "") +
        (result.results || []).map((item) => item.title + "\n" + item.url + "\n" + item.content).join("\n\n");
    }
    const messages = state.messages.slice(-24).map((m) => ({ role: m.role, content: m.content }));
    if (state.agentMode) {
      const result = await apiJson("/api/agent", {
        method: "POST",
        body: JSON.stringify({ messages, fileContext: buildContext(searchContext) })
      });
      const answer = result.text || "لم يرجع الوكيل نصاً.";
      const assistant = { role: "assistant", content: answer };
      state.messages.push(assistant);
      renderMessage(assistant);
      if (result.toolsUsed?.length) toast("الأدوات المستخدمة: " + result.toolsUsed.join("، "));
    } else {
      const assistant = { role: "assistant", content: "" };
      state.messages.push(assistant);
      const body = renderMessage(assistant);
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ messages, fileContext: buildContext(searchContext) })
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || "فشل الاتصال بالخادم.");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";
        for (const event of events) {
          const line = event.split("\n").find((item) => item.startsWith("data: "));
          if (!line) continue;
          const raw = line.slice(6);
          if (raw === "[DONE]") continue;
          const data = JSON.parse(raw);
          if (data.error) throw new Error(data.error);
          if (data.delta) {
            assistant.content += data.delta;
            body.textContent = assistant.content;
            $("chatScroll").scrollTop = $("chatScroll").scrollHeight;
          }
        }
      }
    }
    saveHistory();
  } catch (error) {
    const assistant = state.messages[state.messages.length - 1];
    if (assistant?.role === "assistant" && !assistant.content) {
      assistant.content = "تعذر إكمال الطلب: " + error.message;
      const row = $("messages").lastElementChild;
      const body = row?.querySelector(".message-text");
      if (body) body.textContent = assistant.content;
    } else {
      const message = { role: "assistant", content: "تعذر إكمال الطلب: " + error.message };
      state.messages.push(message);
      renderMessage(message);
    }
    toast(error.message);
    if (/access token/i.test(error.message)) openSettings();
    saveHistory();
  } finally {
    setBusy(false);
    state.fileContext = "";
    $("attachmentPreview").classList.add("hidden");
    state.searchMode = false;
    $("searchToggle").classList.remove("selected");
    state.agentMode = false;
    $("agentToggle").classList.remove("selected");
  }
}

async function apiJson(url, options = {}) {
  const isForm = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(url, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers || {}), ...(isForm ? {} : { "Content-Type": "application/json" }) }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "HTTP " + response.status);
  return result;
}

function showAttachment(name, status) {
  const box = $("attachmentPreview");
  box.textContent = "▤  " + name + (status ? " — " + status : "");
  box.classList.remove("hidden");
}

async function handleFile(file, mode = "auto") {
  if (!file) return;
  showAttachment(file.name, "جارٍ التحليل...");
  const form = new FormData();
  form.append("file", file);
  try {
    if (file.type.startsWith("image/") || mode === "image") {
      form.append("question", "حلل الصورة بالتفصيل، صف العناصر والنصوص الظاهرة، واذكر أي غموض.");
      const result = await apiJson("/api/media/image-analyze", { method: "POST", body: form });
      state.fileContext = "Image analysis for " + file.name + ":\n" + result.text;
      toast("تم تحليل الصورة. اكتب سؤالك في المحادثة.");
      showAttachment(file.name, "تم التحليل");
    } else if (file.type.startsWith("video/") || mode === "video") {
      form.append("question", "لخص محتوى الفيديو بحسب تسلسل الإطارات.");
      const result = await apiJson("/api/media/video-analyze", { method: "POST", body: form });
      state.fileContext = "Video analysis for " + file.name + ":\n" + result.text;
      toast("اكتمل تحليل إطارات الفيديو.");
      showAttachment(file.name, "تم التحليل");
    } else if (file.type.startsWith("audio/") || mode === "audio") {
      const result = await apiJson("/api/media/transcribe", { method: "POST", body: form });
      state.fileContext = "Audio transcript for " + file.name + ":\n" + result.text;
      toast("اكتمل تفريغ التسجيل الصوتي.");
      showAttachment(file.name, "تم التفريغ");
    } else {
      const result = await apiJson("/api/files/extract", { method: "POST", body: form });
      state.fileContext = "Document: " + result.filename + "\n" + result.text;
      toast("تم استخراج محتوى الملف. اكتب سؤالك عنه.");
      showAttachment(result.filename, result.truncated ? "تم الاستخراج مع اختصار النص" : "جاهز للتحليل");
    }
    showView("chat");
    $("messageInput").focus();
  } catch (error) {
    showAttachment(file.name, "فشل التحليل");
    toast(error.message);
    if (/access token/i.test(error.message)) openSettings();
  }
}

async function refreshStatus() {
  try {
    const data = await apiJson("/api/config");
    $("systemModel").textContent = data.model || "Llama 3 70B";
    $("modelLabel").textContent = "LLAMA 3 · 70B";
    $("coreStatus").textContent = data.features.chat ? "ONLINE" : "NEEDS SETUP";
    $("coreStatus").className = "status-pill " + (data.features.chat ? "online" : "offline");
    $("capChat").className = data.features.chat ? "enabled" : "";
    $("capChat").textContent = data.features.chat ? "●" : "○";
    $("capSearch").className = data.features.webSearch ? "enabled" : "";
    $("capSearch").textContent = data.features.webSearch ? "●" : "○";
    $("capVision").className = data.features.imageUnderstanding ? "enabled" : "";
    $("capVision").textContent = data.features.imageUnderstanding ? "●" : "○";
    $("capMedia").className = data.features.audio || data.features.imageGeneration || data.features.videoGeneration ? "enabled" : "";
    $("capMedia").textContent = data.features.audio || data.features.imageGeneration ? "●" : "○";
  } catch (error) {
    $("coreStatus").textContent = "LOCKED";
    $("coreStatus").className = "status-pill offline";
    if (/access token/i.test(error.message)) openSettings();
  }
}

async function speakText(text) {
  try {
    const response = await fetch("/api/media/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ text: String(text).slice(0, 4000), voice: "alloy" })
    });
    if (response.ok) {
      const audioUrl = URL.createObjectURL(await response.blob());
      const audio = new Audio(audioUrl);
      audio.onended = () => URL.revokeObjectURL(audioUrl);
      await audio.play();
      return;
    }
  } catch {}
  if (!("speechSynthesis" in window)) return toast("القراءة الصوتية غير متاحة حالياً.");
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 4500));
  utterance.lang = "ar-DZ";
  window.speechSynthesis.speak(utterance);
}
function setupVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    $("voiceButton").title = "الإملاء الصوتي غير مدعوم في هذا المتصفح";
    return;
  }
  const recognition = new SpeechRecognition();
  recognition.lang = "ar-DZ";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.onstart = () => $("voiceButton").classList.add("recording");
  recognition.onend = () => $("voiceButton").classList.remove("recording");
  recognition.onerror = () => toast("تعذر استخدام الميكروفون. تحقق من الإذن.");
  recognition.onresult = (event) => {
    let text = "";
    for (let i = event.resultIndex; i < event.results.length; i++) text += event.results[i][0].transcript;
    $("messageInput").value = text;
  };
  state.recognition = recognition;
}

function openSettings() {
  $("accessToken").value = token();
  $("settingsModal").classList.remove("hidden");
}
function closeSettings() { $("settingsModal").classList.add("hidden"); }

$("sendButton").addEventListener("click", sendMessage);
$("messageInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});
$("messageInput").addEventListener("input", (event) => {
  event.target.style.height = "auto";
  event.target.style.height = Math.min(event.target.scrollHeight, 170) + "px";
});
$("newChat").addEventListener("click", () => {
  state.messages = [];
  state.fileContext = "";
  $("messages").innerHTML = "";
  $("welcome").classList.remove("hidden");
  saveHistory();
  updateRecent();
  showView("chat");
});
document.querySelectorAll(".nav-item").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
document.querySelectorAll(".suggestion").forEach((button) => button.addEventListener("click", () => {
  $("messageInput").value = button.dataset.prompt;
  $("messageInput").focus();
}));
$("searchToggle").addEventListener("click", () => {
  state.searchMode = !state.searchMode;
  $("searchToggle").classList.toggle("selected", state.searchMode);
  toast(state.searchMode ? "سيتم البحث على الويب قبل الإجابة." : "تم إيقاف بحث الويب.");
});
$("agentToggle").addEventListener("click", () => {
  state.agentMode = !state.agentMode;
  $("agentToggle").classList.toggle("selected", state.agentMode);
  toast(state.agentMode ? "وضع الوكيل مفعّل." : "وضع الوكيل متوقف.");
});
$("attachButton").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (event) => handleFile(event.target.files[0]));
$("filesUploadButton").addEventListener("click", () => $("fileInput").click());
document.querySelectorAll("[data-pick]").forEach((button) => button.addEventListener("click", () => $(button.dataset.pick + "Input").click()));
["image", "video", "audio"].forEach((mode) => {
  $(mode + "Input").addEventListener("change", (event) => handleFile(event.target.files[0], mode));
});
$("voiceButton").addEventListener("click", () => {
  if (!state.recognition) return toast("الإملاء الصوتي غير متاح.");
  try { state.recognition.start(); } catch { toast("الميكروفون قيد الاستخدام بالفعل."); }
});
$("settingsButton").addEventListener("click", openSettings);
$("topSettings").addEventListener("click", openSettings);
$("closeSettings").addEventListener("click", closeSettings);
$("cancelSettings").addEventListener("click", closeSettings);
$("saveSettings").addEventListener("click", () => {
  const value = $("accessToken").value.trim();
  if (value) sessionStorage.setItem("hax_access_token", value);
  else sessionStorage.removeItem("hax_access_token");
  closeSettings();
  refreshStatus();
  toast("تم حفظ إعدادات الجلسة.");
});
$("refreshStatus").addEventListener("click", refreshStatus);
$("menuButton").addEventListener("click", () => $("sidebar").classList.toggle("mobile-open"));
$("sidebarClose").addEventListener("click", () => $("sidebar").classList.remove("mobile-open"));
$("agentStart").addEventListener("click", () => {
  showView("chat");
  state.agentMode = true;
  $("agentToggle").classList.add("selected");
  $("messageInput").focus();
});
$("generateImageButton").addEventListener("click", () => $("promptModal").classList.remove("hidden"));
$("closePrompt").addEventListener("click", () => $("promptModal").classList.add("hidden"));
$("cancelPrompt").addEventListener("click", () => $("promptModal").classList.add("hidden"));
$("submitImagePrompt").addEventListener("click", async () => {
  const prompt = $("imagePrompt").value.trim();
  if (!prompt) return toast("اكتب وصف الصورة أولاً.");
  const output = $("studioOutput");
  output.classList.remove("hidden");
  output.textContent = "جارٍ إنشاء الصورة...";
  try {
    const result = await apiJson("/api/media/image-generate", { method: "POST", body: JSON.stringify({ prompt }) });
    output.innerHTML = "";
    const img = document.createElement("img");
    img.alt = "Generated image";
    img.src = result.dataUrl || result.url;
    output.append(img);
    $("promptModal").classList.add("hidden");
  } catch (error) {
    output.textContent = error.message;
    if (/access token/i.test(error.message)) openSettings();
  }
});
$("dropzone").addEventListener("dragover", (event) => { event.preventDefault(); $("dropzone").classList.add("dragover"); });
$("dropzone").addEventListener("dragleave", () => $("dropzone").classList.remove("dragover"));
$("dropzone").addEventListener("drop", (event) => {
  event.preventDefault();
  $("dropzone").classList.remove("dragover");
  handleFile(event.dataTransfer.files[0]);
});

setupVoice();
restoreHistory();
refreshStatus();