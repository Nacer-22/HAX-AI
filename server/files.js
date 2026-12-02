import path from "node:path";
import pdfParse from "pdf-parse";
import mammoth from "mammoth";
import XLSX from "xlsx";
import AdmZip from "adm-zip";

const allowed = new Set([".txt", ".md", ".csv", ".json", ".html", ".htm", ".xml", ".log", ".pdf", ".docx", ".pptx", ".xlsx", ".xls"]);

function cleanText(value) {
  return String(value || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export async function extractUploadedFile(file) {
  if (!file?.buffer || !file.originalname) {
    const error = new Error("No file was uploaded.");
    error.status = 400;
    throw error;
  }

  const ext = path.extname(file.originalname).toLowerCase();
  if (!allowed.has(ext)) {
    const error = new Error("Unsupported file type. Supported: PDF, DOCX, PPTX, XLSX, XLS, TXT, MD, CSV, JSON, HTML, XML and LOG.");
    error.status = 415;
    throw error;
  }

  let text = "";
  if (ext === ".pdf") {
    const parsed = await pdfParse(file.buffer);
    text = parsed.text;
  } else if (ext === ".docx") {
    const parsed = await mammoth.extractRawText({ buffer: file.buffer });
    text = parsed.value;
  } else if (ext === ".pptx") {
    const archive = new AdmZip(file.buffer);
    const slides = archive.getEntries()
      .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.entryName))
      .sort((a, b) => Number(a.entryName.match(/slide(\d+)/)?.[1] || 0) - Number(b.entryName.match(/slide(\d+)/)?.[1] || 0));
    text = slides.map((entry, index) => {
      const xml = entry.getData().toString("utf8");
      const plain = xml.replace(/<a:br\b[^>]*\/?>(?=)/g, "\n")
        .replace(/<\/a:p>/g, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      return "Slide " + (index + 1) + "\n" + plain;
    }).join("\n\n");
  } else if (ext === ".xlsx" || ext === ".xls") {
    const workbook = XLSX.read(file.buffer, { type: "buffer" });
    text = workbook.SheetNames.map((name) => {
      const sheet = workbook.Sheets[name];
      return "Sheet: " + name + "\n" + XLSX.utils.sheet_to_csv(sheet);
    }).join("\n\n");
  } else {
    text = file.buffer.toString("utf8");
    if (ext === ".html" || ext === ".htm") {
      text = text.replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ");
    }
  }

  text = cleanText(text);
  if (!text) {
    const error = new Error("The file was read, but no extractable text was found.");
    error.status = 422;
    throw error;
  }

  const limit = 60000;
  return {
    filename: path.basename(file.originalname).slice(0, 180),
    text: text.slice(0, limit),
    truncated: text.length > limit,
    characters: text.length
  };
}