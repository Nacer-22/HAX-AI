import { mkdir, readFile, readdir, realpath, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { evaluate } from "mathjs";
import { config } from "./config.js";

const toolDefinitions = [
  { type: "function", function: { name: "calculator", description: "Evaluate a basic arithmetic expression. No variables, code, or file access.", parameters: { type: "object", properties: { expression: { type: "string", description: "Arithmetic expression such as (12*8)/3" } }, required: ["expression"], additionalProperties: false } } },
  { type: "function", function: { name: "search_web", description: "Search the web for current information. Requires TAVILY_API_KEY.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } } },
  { type: "function", function: { name: "workspace_list", description: "List files in the configured coding workspace directory.", parameters: { type: "object", properties: { directory: { type: "string", description: "Relative workspace directory; use . for the root." } }, required: ["directory"], additionalProperties: false } } },
  { type: "function", function: { name: "workspace_read", description: "Read a UTF-8 text file from the configured coding workspace.", parameters: { type: "object", properties: { file: { type: "string" } }, required: ["file"], additionalProperties: false } } },
  { type: "function", function: { name: "workspace_write", description: "Create or replace a UTF-8 text file inside the configured coding workspace. Never write secrets or files outside the workspace.", parameters: { type: "object", properties: { file: { type: "string" }, content: { type: "string" } }, required: ["file", "content"], additionalProperties: false } } }
];

function safeWorkspacePath(relativePath) {
  const value = String(relativePath || "").trim();
  if (!value || path.isAbsolute(value) || value.includes("\\") ||
      (value !== "." && value.split("/").some((part) => part === "." || part === ".." || part === ".git"))) {
    throw new Error("Invalid workspace path.");
  }
  if (/(^|\/)\.env($|\.)|(^|\/)secrets?($|\/)|id_rsa|\.pem$/i.test(value)) {
    throw new Error("Access to secret-like files is blocked.");
  }
  const root = path.resolve(config.workspaceDir);
  const target = value === "." ? root : path.resolve(root, value);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error("Path is outside the workspace.");
  return target;
}

function assertInside(root, target) {
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Resolved path is outside the workspace.");
  }
}

async function verifiedReadPath(relativePath) {
  const root = await realpath(config.workspaceDir);
  const target = await realpath(safeWorkspacePath(relativePath));
  assertInside(root, target);
  return target;
}

async function verifiedWritePath(relativePath) {
  const lexicalRoot = path.resolve(config.workspaceDir);
  const lexical = safeWorkspacePath(relativePath);
  const root = await realpath(lexicalRoot);
  const relativeDirectory = path.relative(lexicalRoot, path.dirname(lexical));
  if (relativeDirectory.startsWith("..") || path.isAbsolute(relativeDirectory)) {
    throw new Error("Directory is outside the workspace.");
  }

  let current = root;
  for (const part of relativeDirectory.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error("Symbolic links and non-directory path components are blocked.");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await mkdir(current);
    }
    const resolved = await realpath(current);
    assertInside(root, resolved);
    current = resolved;
  }

  const target = path.join(current, path.basename(lexical));
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error("Writing through symbolic links is blocked.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return target;
}

async function searchWeb(query) {
  if (!config.tavilyApiKey) throw new Error("Web search is disabled. Configure TAVILY_API_KEY.");
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: config.tavilyApiKey, query: String(query).slice(0, 400), search_depth: "basic", max_results: 5, include_answer: true }),
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("Web search provider returned HTTP " + response.status);
  const data = await response.json();
  return { answer: data.answer || "", results: (data.results || []).map((item) => ({ title: item.title, url: item.url, content: String(item.content || "").slice(0, 1500) })) };
}

async function executeTool(name, args) {
  if (name === "calculator") {
    const expression = String(args.expression || "");
    if (expression.length > 120 || !/^[0-9+\-*/^().,%\s]+$/.test(expression)) throw new Error("Only basic arithmetic characters are accepted.");
    return { result: evaluate(expression) };
  }
  if (name === "search_web") return searchWeb(args.query);
  if (name === "workspace_list") {
    const target = safeWorkspacePath(args.directory || ".");
    const verified = await verifiedReadPath(args.directory || ".");
    const entries = await readdir(verified, { withFileTypes: true });
    return { directory: args.directory || ".", entries: entries.slice(0, 150).map((entry) => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" })) };
  }
  if (name === "workspace_read") {
    const target = await verifiedReadPath(args.file);
    const content = await readFile(target, "utf8");
    return { file: args.file, content: content.slice(0, 30000), truncated: content.length > 30000 };
  }
  if (name === "workspace_write") {
    const target = await verifiedWritePath(args.file);
    const content = String(args.content ?? "");
    if (content.length > 200000) throw new Error("Workspace files are limited to 200 KB.");
    await writeFile(target, content, { encoding: "utf8", mode: 0o600 });
    return { saved: true, file: args.file, characters: content.length };
  }
  throw new Error("Unknown tool.");
}

export async function runAgent(client, model, messages) {
  const response = await client.chat.completions.create({ model, messages, tools: toolDefinitions, tool_choice: "auto", temperature: 0.2, max_tokens: 3000 });
  const assistant = response.choices?.[0]?.message;
  if (!assistant) throw new Error("The model returned an empty response.");
  if (!assistant.tool_calls?.length) return { text: assistant.content || "", toolsUsed: [] };

  const history = [...messages, assistant];
  const toolsUsed = [];
  for (const call of assistant.tool_calls.slice(0, 4)) {
    let args = {};
    try { args = JSON.parse(call.function.arguments || "{}"); } catch { args = {}; }
    let result;
    try {
      result = await executeTool(call.function.name, args);
      toolsUsed.push(call.function.name);
    } catch (error) {
      result = { error: error.message };
    }
    history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 10000) });
  }
  const final = await client.chat.completions.create({ model, messages: history, temperature: 0.35, max_tokens: 3000 });
  return { text: final.choices?.[0]?.message?.content || "", toolsUsed };
}