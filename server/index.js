import express from "express";
import helmet from "helmet";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { config } from "./config.js";
import { getLlmClient, normalizeMessages } from "./llm.js";
import { extractUploadedFile } from "./files.js";
import { analyzeImage, analyzeVideo, generateImage, synthesizeSpeech, transcribeAudio } from "./media.js";
import { runAgent } from "./tools.js";
import { initAccountStore, accountsEnabled, registerAccount, loginAccount, verifyAccountToken, findAccount, listUserConversations, saveUserConversation, deleteUserConversation, isAdminEmail, getAdminOverview } from "./accounts.js";

await initAccountStore();

if (config.nodeEnv === "production" && !config.appAccessToken && !accountsEnabled()) {
  console.warn("HAX account APIs are not ready yet. Set DATABASE_URL and JWT_SECRET in the hosting environment.");
}

await mkdir(config.workspaceDir, { recursive: true });

const app = express();
// Render terminates TLS and forwards the client IP through X-Forwarded-For.
// Trust exactly one proxy hop so express-rate-limit can safely identify clients.
app.set("trust proxy", 1);
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "محاولات كثيرة. حاول لاحقاً." } });
const videoLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 3, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "تم بلوغ حد طلبات الفيديو مؤقتاً. حاول لاحقاً." } });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 }
});

app.disable("x-powered-by");
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      mediaSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: "2mb" }));
app.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 40,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again shortly." }
}));

function isAuthorized(req) {
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const account = verifyAccountToken(supplied);
  if (account) { req.account = account; return true; }
  if (!config.appAccessToken) return config.nodeEnv !== "production";
  const left = Buffer.from(supplied);
  const right = Buffer.from(config.appAccessToken);
  return left.length === right.length && timingSafeEqual(left, right);
}

app.post("/api/auth/register", authLimiter, async (req, res, next) => {
  try { res.status(201).json(await registerAccount({ email: req.body?.email, password: req.body?.password, name: req.body?.name })); }
  catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});
app.post("/api/auth/login", authLimiter, async (req, res, next) => {
  try { res.json(await loginAccount({ email: req.body?.email, password: req.body?.password })); }
  catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});

const providerHealthLimiter = rateLimit({ windowMs: 60 * 1000, limit: 3, standardHeaders: "draft-7", legacyHeaders: false });
app.get("/api/health/provider", providerHealthLimiter, async (_req, res) => {
  if (!config.llmBaseUrl || !config.llmApiKey) {
    return res.status(503).json({ ok: false, providerConfigured: false, model: config.llmModel });
  }
  try {
    const catalog = await getLlmClient().models.list();
    const ids = (catalog.data || []).map((entry) => String(entry.id || ""));
    const available = ids.some((id) => id === config.llmModel || id.toLowerCase() === config.llmModel.toLowerCase());
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      providerConfigured: true,
      providerReachable: true,
      model: config.llmModel,
      modelAvailable: available,
      availableModelCount: ids.length
    });
  } catch (error) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({
      ok: false,
      providerConfigured: true,
      providerReachable: false,
      model: config.llmModel,
      error: error.status === 401 || error.status === 403 ? "Ollama rejected the API key." : "Could not query the Ollama model catalogue.",
      providerStatus: Number(error.status) || null
    });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    app: "HAX.ai",
    modelConfigured: Boolean(config.llmBaseUrl && config.llmApiKey),
    optional: {
      webSearch: Boolean(config.tavilyApiKey),
      vision: Boolean(config.visionBaseUrl && config.visionApiKey && config.visionModel),
      media: Boolean(config.mediaApiKey)
    }
  });
});

app.use("/api", (req, res, next) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: "Enter the HAX.ai access token in Settings." });
  next();
});

app.get("/api/admin/overview", async (req, res, next) => {
  try {
    if (!req.account) return res.status(401).json({ error: "سجّل الدخول بحساب الإدارة." });
    if (!isAdminEmail(req.account.email)) return res.status(403).json({ error: "هذا الحساب غير مخوّل لفتح لوحة الإدارة." });
    res.setHeader("Cache-Control", "no-store");
    res.json(await getAdminOverview());
  } catch (error) { next(error); }
});

app.get("/api/auth/me", async (req, res, next) => {
  try {
    if (!req.account) return res.status(401).json({ error: "هذه الجلسة ليست مرتبطة بحساب مستخدم." });
    const user = await findAccount(req.account.id);
    if (!user) return res.status(404).json({ error: "الحساب غير موجود." });
    res.json({ user });
  } catch (error) { next(error); }
});
app.get("/api/conversations", async (req, res, next) => {
  try {
    if (!req.account) return res.status(401).json({ error: "سجل الدخول أولاً." });
    res.json({ conversations: await listUserConversations(req.account.id) });
  } catch (error) { next(error); }
});
app.put("/api/conversations/:id", async (req, res, next) => {
  try {
    if (!req.account) return res.status(401).json({ error: "سجل الدخول أولاً." });
    res.json({ conversation: await saveUserConversation(req.account.id, { id: req.params.id, title: req.body?.title, messages: req.body?.messages }) });
  } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
});
app.delete("/api/conversations/:id", async (req, res, next) => {
  try {
    if (!req.account) return res.status(401).json({ error: "سجل الدخول أولاً." });
    res.json({ deleted: await deleteUserConversation(req.account.id, req.params.id) });
  } catch (error) { next(error); }
});

app.get("/api/config", (_req, res) => {
  res.json({
    app: "HAX.ai",
    model: config.llmModel,
    features: {
      chat: Boolean(config.llmBaseUrl && config.llmApiKey),
      webSearch: Boolean(config.tavilyApiKey),
      imageUnderstanding: Boolean(config.visionBaseUrl && config.visionApiKey && config.visionModel),
      audio: Boolean(config.mediaApiKey),
      video: Boolean(config.visionBaseUrl && config.visionApiKey && config.visionModel),
      imageGeneration: Boolean(config.mediaApiKey),
      videoGeneration: Boolean(config.falApiKey),
      codingWorkspace: true
    }
  });
});

app.post("/api/chat", async (req, res, next) => {
  try {
    const messages = normalizeMessages(req.body?.messages, req.body?.fileContext || "");
    const client = getLlmClient();
    const stream = await client.chat.completions.create({
      model: config.llmModel,
      messages,
      temperature: ({ quick: 0.35, balanced: config.llmTemperature, extended: 0.5 }[req.body?.responseMode] ?? config.llmTemperature),
      max_tokens: ({ quick: 700, balanced: config.llmMaxTokens, extended: Math.min(3072, config.llmMaxTokens * 2) }[req.body?.responseMode] ?? config.llmMaxTokens),
      stream: true
    });
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    try {
      for await (const part of stream) {
        const delta = part.choices?.[0]?.delta?.content;
        if (delta) res.write("data: " + JSON.stringify({ delta }) + "\n\n");
      }
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (error) {
      res.write("data: " + JSON.stringify({ error: error.message || "Generation failed." }) + "\n\n");
      res.end();
    }
  } catch (error) { next(error); }
});

app.post("/api/agent", async (req, res, next) => {
  try {
    const messages = normalizeMessages(req.body?.messages, req.body?.fileContext || "");
    const result = await runAgent(getLlmClient(), config.llmModel, messages);
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (/tool|function|not support|unsupported/i.test(error.message || "")) {
      return res.status(501).json({ error: "This Llama 3 endpoint does not expose tool calling. Standard chat still works; use an endpoint that supports OpenAI-compatible function tools to enable agent tools." });
    }
    next(error);
  }
});

app.post("/api/search", async (req, res, next) => {
  try {
    if (!config.tavilyApiKey) return res.status(503).json({ error: "Web search is disabled. Configure TAVILY_API_KEY." });
    const query = String(req.body?.query || "").trim().slice(0, 400);
    if (!query) return res.status(400).json({ error: "Enter a search query." });
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: config.tavilyApiKey, query, search_depth: "advanced", max_results: 6, include_answer: true }),
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error("Search provider returned HTTP " + response.status);
    const data = await response.json();
    res.json({
      answer: data.answer || "",
      results: (data.results || []).map((item) => ({
        title: item.title || "Source",
        url: item.url,
        content: String(item.content || "").slice(0, 1800)
      }))
    });
  } catch (error) { next(error); }
});

app.post("/api/files/extract", upload.single("file"), async (req, res, next) => {
  try { res.json(await extractUploadedFile(req.file)); } catch (error) { next(error); }
});
app.post("/api/media/image-analyze", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file?.mimetype?.startsWith("image/")) return res.status(400).json({ error: "Upload an image file." });
    res.json({ text: await analyzeImage(req.file.buffer, req.file.mimetype, req.body?.question) });
  } catch (error) { next(error); }
});
app.post("/api/media/video-analyze", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file?.mimetype?.startsWith("video/")) return res.status(400).json({ error: "Upload a video file." });
    res.json({ text: await analyzeVideo(req.file.buffer, req.file.originalname, req.body?.question), method: "sampled frames; audio track is not transcribed" });
  } catch (error) { next(error); }
});
app.post("/api/media/transcribe", upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Upload an audio file." });
    res.json({ text: await transcribeAudio(req.file.buffer, req.file.originalname) });
  } catch (error) { next(error); }
});
app.post("/api/media/speech", async (req, res, next) => {
  try {
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ error: "Enter text to speak." });
    const audio = await synthesizeSpeech(text, req.body?.voice || "alloy");
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(audio);
  } catch (error) { next(error); }
});
function getFalVideoQueueBase() {
  const parts = String(config.videoModel || "").split("/").filter(Boolean);
  if (parts.length < 3) {
    const error = new Error("VIDEO_MODEL must use owner/app/endpoint format.");
    error.status = 500;
    throw error;
  }
  return "https://queue.fal.run/" + parts.map(encodeURIComponent).join("/");
}

app.post("/api/media/video-generate", videoLimiter, async (req, res, next) => {
  try {
    if (!config.falApiKey) return res.status(503).json({ error: "توليد الفيديو غير مفعّل بعد. أضف FAL_KEY إلى إعدادات الخادم." });
    const prompt = String(req.body?.prompt || "").trim().slice(0, 5000);
    const duration = Number(req.body?.duration ?? 5);
    const aspectRatio = String(req.body?.aspectRatio || "16:9");
    const resolution = String(req.body?.resolution || "720p");
    const allowedRatios = new Set(["16:9", "9:16", "1:1", "4:3", "3:4"]);
    if (!prompt) return res.status(400).json({ error: "اكتب وصف الفيديو أولاً." });
    if (!Number.isInteger(duration) || duration < 2 || duration > 15) return res.status(400).json({ error: "مدة الفيديو يجب أن تكون بين 2 و15 ثانية." });
    if (!allowedRatios.has(aspectRatio)) return res.status(400).json({ error: "نسبة أبعاد الفيديو غير مدعومة." });
    if (!["720p", "1080p"].includes(resolution)) return res.status(400).json({ error: "الدقة المطلوبة غير مدعومة." });
    const response = await fetch(getFalVideoQueueBase(), {
      method: "POST",
      headers: { Authorization: "Key " + config.falApiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        duration: String(duration),
        aspect_ratio: aspectRatio,
        resolution,
        enable_prompt_expansion: true,
        enable_safety_checker: true
      }),
      signal: AbortSignal.timeout(30000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.detail || data.error || "فشل إرسال مهمة الفيديو إلى المزود.");
      error.status = response.status === 401 ? 502 : 502;
      throw error;
    }
    if (!data.request_id) throw new Error("لم يرجع مزود الفيديو رقم المهمة.");
    res.status(202).json({
      requestId: data.request_id,
      status: data.status || "IN_QUEUE",
      queuePosition: data.queue_position ?? null
    });
  } catch (error) { next(error); }
});

app.get("/api/media/video-generate/:requestId", async (req, res, next) => {
  try {
    if (!config.falApiKey) return res.status(503).json({ error: "توليد الفيديو غير مفعّل." });
    const requestId = String(req.params.requestId || "");
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return res.status(400).json({ error: "رقم مهمة الفيديو غير صالح." });
    const base = getFalVideoQueueBase();
    const auth = { Authorization: "Key " + config.falApiKey };
    const statusResponse = await fetch(base + "/requests/" + requestId + "/status", {
      headers: auth,
      signal: AbortSignal.timeout(15000)
    });
    const statusData = await statusResponse.json().catch(() => ({}));
    if (!statusResponse.ok) return res.status(502).json({ error: statusData.detail || "تعذر قراءة حالة الفيديو." });
    if (statusData.status !== "COMPLETED") {
      return res.json({ status: statusData.status || "IN_PROGRESS", queuePosition: statusData.queue_position ?? null });
    }
    if (statusData.error) return res.json({ status: "FAILED", error: statusData.error });
    const resultResponse = await fetch(base + "/requests/" + requestId, {
      headers: auth,
      signal: AbortSignal.timeout(20000)
    });
    const resultData = await resultResponse.json().catch(() => ({}));
    if (!resultResponse.ok) return res.status(502).json({ error: resultData.detail || "اكتمل الطلب لكن تعذر جلب ملف الفيديو." });
    const videoUrl = resultData.video?.url;
    if (!videoUrl) return res.json({ status: "FAILED", error: "لم يرجع النموذج رابط ملف الفيديو." });
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "COMPLETED", videoUrl, duration: resultData.video?.duration ?? null, width: resultData.video?.width ?? null, height: resultData.video?.height ?? null });
  } catch (error) { next(error); }
});

app.post("/api/media/image-generate", async (req, res, next) => {
  try {
    const prompt = String(req.body?.prompt || "").trim();
    if (!prompt) return res.status(400).json({ error: "Describe the image you want." });
    res.json(await generateImage(prompt));
  } catch (error) { next(error); }
});

app.use(express.static("public", { extensions: ["html"] }));
app.get("/admin", (_req, res) => res.sendFile("admin.html", { root: "public" }));
app.get("/", (_req, res) => res.sendFile("index.html", { root: "public" }));
app.use((error, _req, res, _next) => {
  const status = Number(error.status || (error instanceof multer.MulterError ? 413 : 500));
  const safeStatus = status >= 400 && status < 600 ? status : 500;
  const message = safeStatus >= 500
    ? (config.nodeEnv === "development" ? error.message : "The request could not be completed. Check server configuration and logs.")
    : error.message;
  if (res.headersSent) return res.end();
  res.status(safeStatus).json({ error: message || "Unexpected server error." });
});

async function diagnoseOllamaProvider() {
  if (!config.llmApiKey || !config.llmBaseUrl) {
    console.log("HAX provider diagnostic: credentials are not configured.");
    return;
  }
  try {
    const response = await fetch("https://ollama.com/api/tags", {
      headers: { Authorization: "Bearer " + config.llmApiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      console.log("HAX provider diagnostic: Ollama rejected the credential or request (HTTP " + response.status + ").");
      return;
    }
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models : [];
    const names = models.map((item) => String(item.name || item.model || ""));
    const configured = names.some((name) => name.toLowerCase() === config.llmModel.toLowerCase());
    const llamaModels = names.filter((name) => name.toLowerCase().includes("llama3")).slice(0, 12);
    console.log("HAX provider diagnostic: Ollama authentication succeeded; " + models.length + " cloud models listed; configured model available: " + configured + ".");
    if (!configured) console.log("HAX provider diagnostic: listed Llama 3 IDs: " + (llamaModels.join(", ") || "none listed") + ".");
    console.log("HAX provider diagnostic: available cloud model IDs: " + names.join(", ") + ".");
  } catch (error) {
    console.log("HAX provider diagnostic: request failed (" + (error.name || "network error") + ").");
  }
}

app.listen(config.port, "0.0.0.0", () => {
  console.log("HAX.ai listening on port " + config.port);
  void diagnoseOllamaProvider();
});