import "dotenv/config";
import path from "node:path";

const numberFromEnv = (name, fallback, min, max) => {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

export const config = {
  port: numberFromEnv("PORT", 3000, 1, 65535),
  nodeEnv: process.env.NODE_ENV || "development",
  appAccessToken: process.env.APP_ACCESS_TOKEN || "",
  allowGuestChat: process.env.ALLOW_GUEST_CHAT === "true",
  assistantPersona: String(process.env.HAX_PERSONA || "").trim(),
  llmBaseUrl: process.env.LLM_BASE_URL || "",
  llmApiKey: process.env.LLM_API_KEY || "",
  llmModel: process.env.LLM_MODEL || "meta-llama/Meta-Llama-3-70B-Instruct",
  llmMaxTokens: numberFromEnv("LLM_MAX_TOKENS", 1536, 64, 4096),
  llmTemperature: numberFromEnv("LLM_TEMPERATURE", 0.65, 0, 2),
  tavilyApiKey: process.env.TAVILY_API_KEY || "",
  falApiKey: process.env.FAL_KEY || "",
  videoModel: process.env.VIDEO_MODEL || "fal-ai/wan/v2.7/text-to-video",
  visionBaseUrl: process.env.VISION_BASE_URL || "",
  visionApiKey: process.env.VISION_API_KEY || "",
  visionModel: process.env.VISION_MODEL || "",
  mediaBaseUrl: process.env.MEDIA_BASE_URL || "https://api.openai.com/v1",
  mediaApiKey: process.env.MEDIA_API_KEY || "",
  transcriptionModel: process.env.TRANSCRIPTION_MODEL || "gpt-transcribe",
  ttsModel: process.env.TTS_MODEL || "tts-1",
  imageModel: process.env.IMAGE_MODEL || "gpt-image-1",
  videoMaxSeconds: numberFromEnv("VIDEO_MAX_SECONDS", 120, 5, 600),
  maxUploadBytes: numberFromEnv("MAX_UPLOAD_MB", 25, 1, 100) * 1024 * 1024,
  workspaceDir: path.resolve(process.env.WORKSPACE_DIR || "./workspace")
};

export function assertCoreConfig() {
  if (!config.llmApiKey || !config.llmBaseUrl) {
    const error = new Error("LLM is not configured. Set LLM_BASE_URL and LLM_API_KEY in your server environment.");
    error.status = 503;
    throw error;
  }
  try {
    new URL(config.llmBaseUrl);
  } catch {
    const error = new Error("LLM_BASE_URL must be a valid URL.");
    error.status = 500;
    throw error;
  }
}