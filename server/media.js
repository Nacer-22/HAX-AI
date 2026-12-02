import OpenAI from "openai";
import { toFile } from "openai/uploads";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import { config } from "./config.js";

function mediaClient() {
  if (!config.mediaApiKey) {
    const error = new Error("Media tools are disabled. Configure MEDIA_API_KEY.");
    error.status = 503;
    throw error;
  }
  return new OpenAI({ apiKey: config.mediaApiKey, baseURL: config.mediaBaseUrl, timeout: 120000 });
}

function visionClient() {
  if (!config.visionApiKey || !config.visionBaseUrl || !config.visionModel) {
    const error = new Error("Image and video understanding are disabled. Configure VISION_BASE_URL, VISION_API_KEY and VISION_MODEL with an image-capable model.");
    error.status = 503;
    throw error;
  }
  return new OpenAI({ apiKey: config.visionApiKey, baseURL: config.visionBaseUrl, timeout: 120000 });
}

export async function analyzeImage(buffer, mimeType, question) {
  const client = visionClient();
  const dataUrl = "data:" + mimeType + ";base64," + buffer.toString("base64");
  const result = await client.chat.completions.create({
    model: config.visionModel,
    max_tokens: 1600,
    messages: [{ role: "user", content: [
      { type: "text", text: question || "Describe and analyze this image carefully." },
      { type: "image_url", image_url: { url: dataUrl } }
    ] }]
  });
  return result.choices?.[0]?.message?.content || "No analysis was returned.";
}

export async function transcribeAudio(buffer, filename) {
  const client = mediaClient();
  const file = await toFile(buffer, filename || "recording.webm");
  const result = await client.audio.transcriptions.create({ file, model: config.transcriptionModel });
  return result.text || "";
}

export async function synthesizeSpeech(text, voice = "alloy") {
  const client = mediaClient();
  const result = await client.audio.speech.create({
    model: config.ttsModel,
    voice,
    input: String(text).slice(0, 4000),
    response_format: "mp3"
  });
  return Buffer.from(await result.arrayBuffer());
}

export async function generateImage(prompt) {
  const client = mediaClient();
  const result = await client.images.generate({
    model: config.imageModel,
    prompt: String(prompt).slice(0, 4000),
    size: "1024x1024"
  });
  const item = result.data?.[0];
  if (item?.b64_json) return { dataUrl: "data:image/png;base64," + item.b64_json };
  if (item?.url) return { url: item.url };
  throw new Error("The image provider returned no image.");
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("Video frame extraction failed: " + stderr.slice(-1200)));
    });
  });
}

export async function analyzeVideo(buffer, filename, question) {
  if (!ffmpegPath) throw new Error("FFmpeg is unavailable on this host.");
  const client = visionClient();
  const folder = await mkdtemp(path.join(os.tmpdir(), "hax-video-"));
  const input = path.join(folder, "input" + (path.extname(filename || "") || ".mp4"));
  try {
    await writeFile(input, buffer);
    await runFfmpeg([
      "-hide_banner", "-loglevel", "error", "-i", input,
      "-t", String(config.videoMaxSeconds),
      "-vf", "fps=1/8,scale=768:-1", "-frames:v", "12",
      path.join(folder, "frame-%02d.jpg")
    ]);
    const names = (await readdir(folder)).filter((name) => name.endsWith(".jpg")).sort();
    if (!names.length) throw new Error("No video frames could be extracted.");
    const content = [{ type: "text", text: (question || "Summarize this video using the frames in chronological order.") + "\nFrames are sampled every 8 seconds, with a maximum of 12 frames and a configured duration limit. This is not a full motion or audio analysis." }];
    for (const name of names) {
      const bytes = await readFile(path.join(folder, name));
      content.push({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + bytes.toString("base64") } });
    }
    const result = await client.chat.completions.create({ model: config.visionModel, max_tokens: 1800, messages: [{ role: "user", content }] });
    return result.choices?.[0]?.message?.content || "No video analysis was returned.";
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}