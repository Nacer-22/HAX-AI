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
  throw new Error("Configure DATABASE_URL and JWT_SECRET for accounts, or APP_ACCESS_TOKEN for legacy access.");
}

await mkdir(config.workspaceDir, { recursive: true });

const app = express();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "محاولات كثيرة. حاول لاحقاً." } });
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

app.listen(config.port, "0.0.0.0", () => {
  console.log("HAX.ai listening on port " + config.port);
});