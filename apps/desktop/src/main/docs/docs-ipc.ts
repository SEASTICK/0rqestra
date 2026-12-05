import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { markdownToDocx } from "./docx";
import { cleanMarkdown, documentTitle, fileNameFor, IMAGE_FILE, imageRefs, imageSize, markdownToHtml, mimeOf, type DocImage } from "./document";
import { inside, projectWorkspace } from "../team/workspace";
import { safeRelativePath } from "../team/plan";

// Open a report the team wrote (or a long reply) in Word, as a PDF, or in Google Docs, or save a copy.
// The window sends only a project id and a document path (or the reply's text); files are read here, only
// inside the project's own folders, and pictures only from next to the document.

export type DocFormat = "word" | "pdf" | "google" | "save";
const FORMATS: DocFormat[] = ["word", "pdf", "google", "save"];
const MAX_TEXT = 3_000_000;
const MAX_IMAGE = 15_000_000;

interface Source { text: string; title: string; roots: { root: string; dir: string }[] }

function exportDir(): string {
  const dir = path.join(app.getPath("userData"), "exports");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Writes the file; when that name is open in Word (locked on Windows), the next free name is used.
function writeFree(dir: string, name: string, data: Buffer): string {
  const ext = path.extname(name);
  const stem = name.slice(0, -ext.length);
  for (let n = 1; n < 50; n += 1) {
    const file = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    try {
      fs.writeFileSync(file, data);
      return file;
    } catch (error) {
      if (n === 49) throw error;
    }
  }
  throw new Error("Could not write the file.");
}

function loadImages(md: string, roots: Source["roots"]): Map<string, DocImage> {
  const images = new Map<string, DocImage>();
  for (const src of imageRefs(md)) {
    for (const { root, dir } of roots) {
      const rel = safeRelativePath(path.posix.normalize(path.posix.join(dir, src)));
      if (!rel || !IMAGE_FILE.test(rel)) continue;
      try {
        const file = inside(root, rel);
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > MAX_IMAGE) continue;
        const data = fs.readFileSync(file);
        const size = imageSize(data) ?? { width: 800, height: 500 };
        images.set(src, { mime: mimeOf(file), data, ...size });
        break;
      } catch {
        /* not in this folder */
      }
    }
  }
  return images;
}

async function htmlToPdf(html: string, dir: string): Promise<Buffer> {
  const page = path.join(dir, `.page-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(page, html, "utf8");
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: "orqestra-docs" } });
  // The page is our own file with pictures inside it: nothing else may load.
  win.webContents.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !(details.url.startsWith("data:") || details.url === `file:///${page.replace(/\\/g, "/").replace(/^\//, "")}` || details.url === `file://${page}`) }));
  try {
    await win.loadFile(page);
    return await win.webContents.printToPDF({ pageSize: "A4", printBackground: true, preferCSSPageSize: true });
  } finally {
    win.destroy();
    fs.rmSync(page, { force: true });
  }
}

export function registerDocsIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null, workFolder: (projectId: string) => string | null): void {
  const source = (payload: Record<string, unknown>): Source => {
    const projectId = payload.projectId;
    if (typeof projectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) throw new Error("Unknown project.");
    const workspace = projectWorkspace(app.getPath("userData"), projectId);
    if (typeof payload.document === "string") {
      const rel = safeRelativePath(payload.document);
      if (!rel || !/\.md$/i.test(rel)) throw new Error("Not a document in the project.");
      const full = inside(workspace, rel);
      if (fs.statSync(full).size > MAX_TEXT) throw new Error("The document is too large.");
      const text = fs.readFileSync(full, "utf8");
      return { text, title: documentTitle(text, path.basename(rel, ".md")), roots: [{ root: workspace, dir: path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel) }] };
    }
    if (typeof payload.text === "string" && payload.text.trim()) {
      if (payload.text.length > MAX_TEXT) throw new Error("The text is too large.");
      const folder = workFolder(projectId);
      const roots = [...(folder ? [{ root: folder, dir: "" }] : []), { root: workspace, dir: "" }];
      const fallback = typeof payload.title === "string" && payload.title.trim() ? payload.title.trim().slice(0, 80) : "Dokument";
      return { text: payload.text, title: documentTitle(payload.text, fallback), roots };
    }
    throw new Error("Nothing to open.");
  };

  ipcMain.handle("docs:open", async (event, raw: unknown, rawFormat: unknown) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
    const format = FORMATS.find((f) => f === rawFormat);
    if (!format) throw new Error("Unknown format.");
    const doc = source((raw ?? {}) as Record<string, unknown>);
    const images = loadImages(doc.text, doc.roots);
    const dir = exportDir();
    if (format === "google") {
      // Google Docs has no way in without a Google sign-in: the formatted text goes on the clipboard and a new
      // document opens in the browser, ready for Ctrl+V.
      await clipboard.write([new ClipboardItem({ "text/html": markdownToHtml(doc.text, doc.title, images), "text/plain": cleanMarkdown(doc.text) })]);
      await shell.openExternal("https://docs.new");
      return { kind: "clipboard" };
    }
    if (format === "save") {
      const window = getWindow();
      const options = { title: "Save a copy", defaultPath: path.join(app.getPath("documents"), fileNameFor(doc.title, "docx")), filters: [{ name: "Word document", extensions: ["docx"] }, { name: "PDF", extensions: ["pdf"] }, { name: "Markdown", extensions: ["md"] }] };
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return null;
      const ext = path.extname(result.filePath).toLowerCase();
      const data = ext === ".pdf" ? await htmlToPdf(markdownToHtml(doc.text, doc.title, images, "katex"), dir)
        : ext === ".md" ? Buffer.from(cleanMarkdown(doc.text), "utf8")
        : markdownToDocx(doc.text, doc.title, new Date(), images);
      fs.writeFileSync(result.filePath, data);
      shell.showItemInFolder(result.filePath);
      return { kind: "saved", path: result.filePath };
    }
    const file = format === "pdf"
      ? writeFree(dir, fileNameFor(doc.title, "pdf"), await htmlToPdf(markdownToHtml(doc.text, doc.title, images, "katex"), dir))
      : writeFree(dir, fileNameFor(doc.title, "docx"), markdownToDocx(doc.text, doc.title, new Date(), images));
    const problem = await shell.openPath(file);
    if (problem) {
      shell.showItemInFolder(file);
      return { kind: "shown", path: file, problem };
    }
    return { kind: "opened", path: file };
  });
}
