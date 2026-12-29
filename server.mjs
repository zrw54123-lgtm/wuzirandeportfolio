#!/usr/bin/env node
/**
 * 千禧前夜 · 本地 / 小型部署后端
 * ---------------------------------------------------------------
 * 只用 Node.js 内置模块：静态站点 + 管理员密码认证 + 内容持久化 + 私有留言簿。
 *
 *   node server.mjs                 默认 127.0.0.1:5173（只监听本机）
 *   PORT=8080 HOST=0.0.0.0 node server.mjs
 *
 * 环境变量：
 *   PORT                       端口，默认 5173
 *   HOST                       监听地址，默认 127.0.0.1
 *   ROOM_DATA_DIR              数据目录，默认 <项目>/data
 *   COOKIE_SECURE=1            经 HTTPS 反向代理对外时设置，给会话 cookie 加 Secure
 *   ALLOW_FIRST_RUN_SETUP=1    仅用于特殊情况：允许非本机完成管理员首次设密（默认禁止）
 *
 * 数据目录包含 admin.json（scrypt 密码哈希，不保存密码明文）、content.json、
 * messages.json 与 .session-secret；它永远不会被静态文件处理器暴露。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.ROOM_DATA_DIR || path.join(ROOT, "data"));
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || process.argv[2] || 5173);
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_JSON_BYTES = Number(process.env.MAX_JSON_MB || 12) * 1024 * 1024;
const MAX_ASSET_BYTES = Number(process.env.MAX_ASSET_MB || 200) * 1024 * 1024;
const MAX_MESSAGE_LENGTH = 1000;
const COOKIE_NAME = "mr_admin";

const CONTENT_FILE = path.join(DATA_DIR, "content.json");
const ADMIN_FILE = path.join(DATA_DIR, "admin.json");
const MESSAGES_FILE = path.join(DATA_DIR, "messages.json");
const SECRET_FILE = path.join(DATA_DIR, ".session-secret");
const ASSETS_FILE = path.join(DATA_DIR, "assets.json");

const ASSET_TYPES = {
  image: { label: "图片", exts: ["jpg", "jpeg", "png", "webp"] },
  audio: { label: "音频", exts: ["mp3", "wav", "ogg"] },
  video: { label: "视频", exts: ["mp4", "webm"] },
};
const DEFAULT_ASSET_DEFS = [
  { id: "audio-bgm", type: "audio", path: "assets/audio/bgm.wav", title: "背景音乐 BGM", originalName: "bgm.wav", defaults: { volume: 0.32, loop: true, enabled: true, interval: 0 } },
  { id: "audio-white-noise", type: "audio", path: "assets/audio/ambience.wav", title: "白噪音", originalName: "ambience.wav", defaults: { volume: 0.28, loop: true, enabled: true, interval: 0 } },
  { id: "audio-tv", type: "audio", path: "assets/audio/television.wav", title: "电视声音", originalName: "television.wav", defaults: { volume: 0.58, loop: false, enabled: true, interval: 30 } },
  { id: "audio-window", type: "audio", path: "assets/audio/window.wav", title: "窗户音效", originalName: "window.wav", defaults: { volume: 0.5, loop: false, enabled: true, interval: 0 } },
  { id: "audio-computer", type: "audio", path: "assets/audio/computer.wav", title: "电脑音效", originalName: "computer.wav", defaults: { volume: 0.45, loop: false, enabled: true, interval: 0 } },
  { id: "image-mural", type: "image", path: "assets/murals/millennium-mural.jpg", title: "壁画 · 山河入梦", originalName: "millennium-mural.jpg", defaults: { volume: 0, loop: false, enabled: true, interval: 0 } },
];
const nowIso = () => new Date().toISOString();

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".map": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

// Only expose the files the browser application actually needs. Never serve data/, scripts/,
// docs/, node_modules/, _sources/, blender/, package.json or server.mjs.
const STATIC_FILES = new Set(["/index.html", "/admin.html", "/styles.css", "/favicon.svg"]);
const STATIC_DIRS = new Set(["src", "assets", "vendor", "models", "video", "audio", "preview"]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: data: https: http:",
    "connect-src 'self' https: http:",
    "frame-src https: http:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

// ---------- bootstrap data ----------
fs.mkdirSync(DATA_DIR, { recursive: true });

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") console.warn(`[data] 忽略损坏的 JSON：${path.basename(file)} (${error.message})`);
    return fallback;
  }
}
function writeJsonFile(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

const { DEFAULT_CONTENT } = await import(pathToFileURL(path.join(ROOT, "src/content/defaultContent.js")).href);

let content = readJsonFile(CONTENT_FILE, null);
if (!content) {
  content = structuredClone(DEFAULT_CONTENT);
  writeJsonFile(CONTENT_FILE, content);
}
let admin = readJsonFile(ADMIN_FILE, null);
if (!admin) {
  admin = { version: 1, salt: null, hash: null, authVersion: 0, createdAt: null, updatedAt: null };
  writeJsonFile(ADMIN_FILE, admin);
}
let messagesStore = readJsonFile(MESSAGES_FILE, null);
if (!messagesStore || !Array.isArray(messagesStore.items)) {
  messagesStore = { version: 1, items: [] };
  writeJsonFile(MESSAGES_FILE, messagesStore);
}
let sessionSecret;
try { sessionSecret = fs.readFileSync(SECRET_FILE); } catch { sessionSecret = null; }
if (!sessionSecret || sessionSecret.length < 32) {
  sessionSecret = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_FILE, sessionSecret, { mode: 0o600 });
}

function defaultAssetsList() {
  return DEFAULT_ASSET_DEFS.map((def, i) => {
    let size = 0;
    try { size = fs.statSync(path.join(ROOT, def.path)).size; } catch { /* file generated later; still registered */ }
    const stamp = nowIso();
    return {
      ...def, mime: MIME[path.extname(def.path).toLowerCase()] || "application/octet-stream",
      size, order: i + 1, createdAt: stamp, updatedAt: stamp,
    };
  });
}
let assetsStore = readJsonFile(ASSETS_FILE, null);
if (!assetsStore || !Array.isArray(assetsStore.items)) {
  assetsStore = { version: 1, items: defaultAssetsList() };
  writeJsonFile(ASSETS_FILE, assetsStore);
}
fs.mkdirSync(path.join(ROOT, "assets", "uploads", "image"), { recursive: true });
fs.mkdirSync(path.join(ROOT, "assets", "uploads", "audio"), { recursive: true });
fs.mkdirSync(path.join(ROOT, "assets", "uploads", "video"), { recursive: true });

let contentSerialized = JSON.stringify(content);
const sseClients = new Set();

// ---------- small utilities ----------
const jsonHeaders = () => ({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS });
function sendJson(res, status, payload, extra = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, { ...jsonHeaders(), "Content-Length": body.length, ...extra });
  res.end(body);
}
function sendError(res, status, message, extra = {}) { sendJson(res, status, { error: message }, extra); }
function apiError(status, message) { const e = new Error(message); e.status = status; return e; }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    try { out[key] = decodeURIComponent(part.slice(at + 1).trim()); } catch { /* ignore malformed cookie */ }
  }
  return out;
}
function clientIp(req) {
  return (req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
}
function isLoopbackAddress(addr) {
  return ["127.0.0.1", "::1", "localhost"].includes(String(addr || "").replace(/^::ffff:/, "").toLowerCase());
}
function isLocalHostname(hostHeader) {
  const h = String(hostHeader || "").split(":")[0].replace(/^\[|\]$/g, "").toLowerCase();
  return ["127.0.0.1", "localhost", "::1"].includes(h);
}
function setupIsAllowed(req) {
  if (admin.hash) return false;
  if (process.env.ALLOW_FIRST_RUN_SETUP === "1") return true;
  // Requiring BOTH a loopback socket and a loopback Host defeats public reverse-proxy exposure.
  if (req.headers["x-forwarded-for"] || req.headers["x-forwarded-host"] || req.headers.forwarded) return false;
  return isLoopbackAddress(clientIp(req)) && isLocalHostname(req.headers.host);
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try { parsed = new URL(origin); } catch { return false; }
    const host = req.headers.host || "";
    if (parsed.host !== host) return false;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  }
  const site = req.headers["sec-fetch-site"];
  if (site && !["same-origin", "none"].includes(site)) return false;
  return true;
}
function sameOriginJson(req) {
  return sameOrigin(req) && /^application\/json\b/i.test(String(req.headers["content-type"] || ""));
}
async function readJsonBody(req, limit = MAX_JSON_BYTES) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw apiError(413, "请求内容过大");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let parsed;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw apiError(400, "JSON 格式不正确"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw apiError(400, "请求体必须是 JSON 对象");
  return parsed;
}

function assetExtension(filename) {
  return path.extname(String(filename || "")).slice(1).toLowerCase();
}
function assetTypeForExt(ext) {
  for (const [type, info] of Object.entries(ASSET_TYPES)) if (info.exts.includes(ext)) return type;
  return "";
}
function sameExtFamily(a, b) {
  const norm = (x) => (x === "jpeg" ? "jpg" : x);
  return norm(String(a).toLowerCase()) === norm(String(b).toLowerCase());
}
function safeAssetFile(asset) {
  const full = path.resolve(ROOT, asset.path);
  const assetsRoot = path.join(ROOT, "assets");
  if (!full.startsWith(assetsRoot + path.sep)) throw apiError(400, "素材路径不合法");
  return full;
}
function countPathUses(value, target, depth = 0) {
  if (depth > 30) return 0;
  if (typeof value === "string") return value === target ? 1 : 0;
  if (Array.isArray(value)) return value.reduce((n, v) => n + countPathUses(v, target, depth + 1), 0);
  if (value && typeof value === "object") return Object.values(value).reduce((n, v) => n + countPathUses(v, target, depth + 1), 0);
  return 0;
}
function assetsResponse() {
  const items = [...assetsStore.items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((asset) => ({
    ...asset, usage: countPathUses(content, asset.path),
  }));
  return { items, limits: { MB: Math.round(MAX_ASSET_BYTES / 1048576), types: ASSET_TYPES } };
}
async function receiveAssetBody(req, tempPath, limit) {
  let size = 0;
  const out = fs.createWriteStream(tempPath, { flags: "w", mode: 0o600 });
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw apiError(413, `素材超过 ${Math.round(limit / 1048576)}MB 上限`);
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
  } catch (error) {
    out.destroy();
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw error;
  }
  if (!size) { try { fs.unlinkSync(tempPath); } catch { /* ignore */ } throw apiError(400, "文件是空的"); }
  return size;
}
function assetTitleFromFile(filename) {
  return path.basename(String(filename || "素材"), path.extname(String(filename || ""))).replace(/[_-]+/g, " ").trim().slice(0, 80) || "未命名素材";
}

/** in-memory counters; enough for one small site, reset automatically */
const rateBuckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    const fresh = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, fresh);
    return { allowed: true, record: fresh };
  }
  return { allowed: bucket.count < limit, record: bucket };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) if (bucket.resetAt <= now) rateBuckets.delete(key);
}, 10 * 60 * 1000).unref();

// ---------- password + sessions ----------
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, SCRYPT, (error, key) => error ? reject(error) : resolve(key));
  });
}
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt);
  return { salt: salt.toString("hex"), hash: key.toString("hex") };
}
async function verifyPassword(password) {
  if (!admin.hash || !admin.salt || typeof password !== "string" || password.length > 1024) return false;
  try {
    const key = await scryptAsync(password, Buffer.from(admin.salt, "hex"));
    const stored = Buffer.from(admin.hash, "hex");
    return stored.length === key.length && crypto.timingSafeEqual(stored, key);
  } catch { return false; }
}
function passwordProblem(password) {
  if (typeof password !== "string") return "请输入密码";
  if (password.length < 8) return "密码至少需要 8 位";
  if (password.length > 200) return "密码不能超过 200 位";
  return "";
}
function sessionCookie(token, maxAgeSec) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${COOKIE_SECURE ? "; Secure" : ""}`;
}
function issueSession(res) {
  const payload = Buffer.from(JSON.stringify({
    exp: Date.now() + SESSION_TTL_MS, v: admin.authVersion, n: crypto.randomBytes(10).toString("hex"),
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  res.setHeader("Set-Cookie", sessionCookie(`${payload}.${sig}`, Math.floor(SESSION_TTL_MS / 1000)));
}
function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? "; Secure" : ""}`);
}
function isAuthenticated(req) {
  if (!admin.hash) return false;
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return false;
  const at = token.lastIndexOf(".");
  if (at < 1) return false;
  const payload = token.slice(0, at);
  const sig = token.slice(at + 1);
  const expected = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
  if (!safeEqual(sig, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return Number(data.exp) > Date.now() && Number(data.v) === Number(admin.authVersion);
  } catch { return false; }
}
function broadcastContentUpdated() {
  const version = crypto.createHash("sha256").update(contentSerialized).digest("hex").slice(0, 16);
  const packet = `event: content-updated\ndata: ${JSON.stringify({ version, at: nowIso() })}\n\n`;
  for (const client of [...sseClients]) {
    try { client.write(packet); } catch { sseClients.delete(client); }
  }
}

function validateContent(body) {
  if (!body.profile || typeof body.profile !== "object") throw apiError(400, "内容缺少 profile");
  if (!Array.isArray(body.galleries)) throw apiError(400, "内容缺少 galleries 数组");
  if (!body.objects || typeof body.objects !== "object") throw apiError(400, "内容缺少 objects");
  if (!body.tv || typeof body.tv !== "object") throw apiError(400, "内容缺少 tv");
  if (!body.essays || typeof body.essays !== "object") throw apiError(400, "内容缺少 essays");
  if (!body.audio || typeof body.audio !== "object") throw apiError(400, "内容缺少 audio");
  return JSON.parse(JSON.stringify(body));
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const method = req.method || "GET";
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]
  const route = parts.slice(1).join("/");

  if (route === "events" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...SECURITY_HEADERS,
    });
    res.write(`: connected ${nowIso()}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (route === "auth/status" && method === "GET") {
    sendJson(res, 200, {
      authenticated: isAuthenticated(req), initialized: !!admin.hash, setupAllowed: setupIsAllowed(req),
    });
    return;
  }

  if (route === "auth/setup" && method === "POST") {
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, 16 * 1024);
    if (admin.hash) return sendError(res, 409, "管理员密码已经设置");
    if (!setupIsAllowed(req)) return sendError(res, 403, "首次设置只允许在服务器本机的浏览器完成");
    const problem = passwordProblem(body.password);
    if (problem) return sendError(res, 400, problem);
    const made = await hashPassword(body.password);
    admin.salt = made.salt; admin.hash = made.hash; admin.authVersion = 1;
    admin.createdAt = nowIso(); admin.updatedAt = nowIso();
    writeJsonFile(ADMIN_FILE, admin);
    issueSession(res);
    sendJson(res, 200, { ok: true, authenticated: true, initialized: true });
    return;
  }

  if (route === "auth/login" && method === "POST") {
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, 16 * 1024);
    const ip = clientIp(req);
    const limit = rateLimit(`login:${ip}`, 8, 15 * 60 * 1000);
    if (!limit.allowed) {
      return sendError(res, 429, "尝试次数过多，请过一会儿再试", { "Retry-After": String(Math.ceil((limit.record.resetAt - Date.now()) / 1000)) });
    }
    if (!admin.hash) return sendError(res, 409, "管理员尚未设置密码");
    const ok = await verifyPassword(body.password);
    if (!ok) {
      limit.record.count += 1;
      await sleep(180); // small throttle against rapid guessing
      return sendError(res, 401, "密码不正确");
    }
    rateBuckets.delete(`login:${ip}`);
    issueSession(res);
    sendJson(res, 200, { ok: true, authenticated: true });
    return;
  }

  if (route === "auth/logout" && method === "POST") {
    clearSessionCookie(res);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (route === "auth/change-password" && method === "POST") {
    if (!isAuthenticated(req)) return sendError(res, 401, "请先登录");
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, 16 * 1024);
    const currentOk = await verifyPassword(body.currentPassword);
    if (!currentOk) await sleep(180);
    if (!currentOk) return sendError(res, 400, "当前密码不正确");
    const problem = passwordProblem(body.newPassword);
    if (problem) return sendError(res, 400, problem);
    if (await verifyPassword(body.newPassword)) return sendError(res, 400, "新密码不能和当前密码相同");
    const made = await hashPassword(body.newPassword);
    admin.salt = made.salt; admin.hash = made.hash; admin.authVersion = Number(admin.authVersion || 0) + 1;
    admin.updatedAt = nowIso();
    writeJsonFile(ADMIN_FILE, admin);
    issueSession(res); // old sessions are invalid immediately; this tab stays logged in
    sendJson(res, 200, { ok: true });
    return;
  }

  if (route === "content" && method === "GET") {
    const body = Buffer.from(contentSerialized);
    const etag = `"${crypto.createHash("sha256").update(body).digest("hex").slice(0, 24)}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { ETag: etag, ...SECURITY_HEADERS, "Cache-Control": "no-store" }); res.end(); return;
    }
    res.writeHead(200, { ...jsonHeaders(), "Content-Length": body.length, ETag: etag });
    res.end(body);
    return;
  }

  if (route === "content" && method === "PUT") {
    if (!isAuthenticated(req)) return sendError(res, 401, "请先登录");
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, MAX_JSON_BYTES);
    const clean = validateContent(body);
    writeJsonFile(CONTENT_FILE, clean);
    content = clean;
    contentSerialized = JSON.stringify(content);
    broadcastContentUpdated();
    sendJson(res, 200, { ok: true, updatedAt: nowIso() });
    return;
  }

  // Publicly submitted messages. There is intentionally NO public read endpoint.
  if (route === "messages" && method === "POST") {
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, 64 * 1024);
    const ip = clientIp(req);
    const limit = rateLimit(`message:${ip}`, 6, 10 * 60 * 1000);
    if (!limit.allowed) {
      return sendError(res, 429, "留言太频繁了，请稍后再来", { "Retry-After": String(Math.ceil((limit.record.resetAt - Date.now()) / 1000)) });
    }
    // Honeypot: bots that fill this hidden field get a normal-looking success without a stored message.
    if (typeof body.website === "string" && body.website.trim()) {
      limit.record.count += 1;
      return sendJson(res, 201, { ok: true });
    }
    const clean = (value, max) => (typeof value === "string" ? value.trim().replace(/\r\n/g, "\n").slice(0, max) : "");
    const message = clean(body.message, MAX_MESSAGE_LENGTH + 1);
    if (!message) return sendError(res, 400, "请写下留言内容");
    if (message.length > MAX_MESSAGE_LENGTH) return sendError(res, 400, `留言不能超过 ${MAX_MESSAGE_LENGTH} 字`);
    const name = clean(body.name, 41).replace(/\s+/g, " ");
    if (name.length > 40) return sendError(res, 400, "称呼请控制在 40 字以内");
    const contact = clean(body.contact, 101);
    if (contact.length > 100) return sendError(res, 400, "联系方式请控制在 100 字以内");
    limit.record.count += 1;
    messagesStore.items.push({
      id: crypto.randomUUID(), name, contact, message, createdAt: nowIso(), read: false,
    });
    writeJsonFile(MESSAGES_FILE, messagesStore);
    sendJson(res, 201, { ok: true });
    return;
  }

  if (!isAuthenticated(req)) return sendError(res, 401, "请先登录");

  // ---------- asset library (owner only) ----------
  if (route === "assets" && method === "GET") {
    sendJson(res, 200, assetsResponse());
    return;
  }
  if (route === "assets" && method === "POST") {
    if (!sameOrigin(req)) return sendError(res, 403, "仅允许本站提交");
    let filename = "upload";
    try { filename = decodeURIComponent(String(req.headers["x-file-name"] || "upload")); } catch { /* keep fallback */ }
    const base = path.basename(filename) || "upload";
    const ext = assetExtension(base);
    const type = assetTypeForExt(ext);
    if (!type) return sendError(res, 415, "只支持 JPG / PNG / WebP 图片、MP3 / WAV / OGG 音频、MP4 / WebM 视频");
    const declared = Number(req.headers["content-length"] || 0);
    if (declared && declared > MAX_ASSET_BYTES) { req.resume(); return sendError(res, 413, `素材超过 ${Math.round(MAX_ASSET_BYTES / 1048576)}MB 上限`); }
    const id = `${type}-${crypto.randomBytes(6).toString("hex")}`;
    const slug = path.basename(base, path.extname(base)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "asset";
    const rel = `assets/uploads/${type}/${id}-${slug}.${ext}`;
    const finalPath = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    const tempPath = finalPath + ".uploading-" + crypto.randomBytes(3).toString("hex");
    const size = await receiveAssetBody(req, tempPath, MAX_ASSET_BYTES);
    try { fs.renameSync(tempPath, finalPath); }
    catch (error) { try { fs.unlinkSync(tempPath); } catch { /* ignore */ } throw error; }
    const stamp = nowIso();
    const asset = {
      id, type, path: rel, title: assetTitleFromFile(base), originalName: base.slice(0, 160),
      mime: MIME[path.extname(finalPath).toLowerCase()] || "application/octet-stream", size,
      order: Math.max(0, ...assetsStore.items.map((a) => a.order || 0)) + 1,
      createdAt: stamp, updatedAt: stamp,
      defaults: { volume: type === "video" ? 0.8 : 0.85, loop: false, enabled: true, interval: 0 },
    };
    assetsStore.items.push(asset);
    writeJsonFile(ASSETS_FILE, assetsStore);
    sendJson(res, 201, { ok: true, asset, assets: assetsResponse().items });
    return;
  }
  if (route === "assets/reorder" && method === "PATCH") {
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    const body = await readJsonBody(req, 256 * 1024);
    if (!Array.isArray(body.ids)) return sendError(res, 400, "缺少 ids 数组");
    const order = new Map(body.ids.map((id, i) => [String(id), i + 1]));
    for (const asset of assetsStore.items) {
      if (order.has(asset.id)) { asset.order = order.get(asset.id); asset.updatedAt = nowIso(); }
    }
    writeJsonFile(ASSETS_FILE, assetsStore);
    sendJson(res, 200, { ok: true, items: assetsResponse().items });
    return;
  }
  const assetMatch = /^assets\/([A-Za-z0-9-]+)$/.exec(route);
  if (assetMatch) {
    const asset = assetsStore.items.find((a) => a.id === assetMatch[1]);
    if (!asset) return sendError(res, 404, "素材不存在");
    if (method === "PUT") {
      if (!sameOrigin(req)) return sendError(res, 403, "仅允许本站提交");
      let filename = asset.originalName || asset.path;
      try { if (req.headers["x-file-name"]) filename = decodeURIComponent(String(req.headers["x-file-name"])); } catch { /* keep */ }
      const ext = assetExtension(filename);
      if (assetTypeForExt(ext) !== asset.type) return sendError(res, 400, "替换文件的类型需要与原素材一致");
      if (!sameExtFamily(ext, assetExtension(asset.path))) return sendError(res, 400, "替换文件需保持相同扩展名（jpg/jpeg 可互换）；如需改格式，请删除后重新上传");
      const declared = Number(req.headers["content-length"] || 0);
      if (declared && declared > MAX_ASSET_BYTES) { req.resume(); return sendError(res, 413, `素材超过 ${Math.round(MAX_ASSET_BYTES / 1048576)}MB 上限`); }
      const full = safeAssetFile(asset);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const temp = full + ".replacing-" + crypto.randomBytes(3).toString("hex");
      const size = await receiveAssetBody(req, temp, MAX_ASSET_BYTES);
      fs.renameSync(temp, full);
      asset.size = size;
      asset.mime = MIME[path.extname(full).toLowerCase()] || "application/octet-stream";
      asset.originalName = path.basename(filename).slice(0, 160);
      asset.updatedAt = nowIso();
      writeJsonFile(ASSETS_FILE, assetsStore);
      sendJson(res, 200, { ok: true, asset, assets: assetsResponse().items });
      return;
    }
    if (method === "PATCH") {
      if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
      const body = await readJsonBody(req, 128 * 1024);
      if (typeof body.title === "string") {
        const title = body.title.trim().slice(0, 100);
        if (title) asset.title = title;
      }
      if (body.defaults && typeof body.defaults === "object") {
        const d = asset.defaults || (asset.defaults = {});
        if (body.defaults.volume !== undefined) d.volume = Math.max(0, Math.min(1, Number(body.defaults.volume) || 0));
        if (body.defaults.loop !== undefined) d.loop = !!body.defaults.loop;
        if (body.defaults.enabled !== undefined) d.enabled = !!body.defaults.enabled;
        if (body.defaults.interval !== undefined) d.interval = Math.max(0, Math.min(3600, Number(body.defaults.interval) || 0));
      }
      asset.updatedAt = nowIso();
      writeJsonFile(ASSETS_FILE, assetsStore);
      sendJson(res, 200, { ok: true, asset, assets: assetsResponse().items });
      return;
    }
    if (method === "DELETE") {
      if (!sameOrigin(req)) return sendError(res, 403, "仅允许本站提交");
      const full = safeAssetFile(asset);
      try { fs.rmSync(full, { force: true }); } catch { /* metadata still goes */ }
      assetsStore.items = assetsStore.items.filter((a) => a.id !== asset.id);
      writeJsonFile(ASSETS_FILE, assetsStore);
      sendJson(res, 200, { ok: true, assets: assetsResponse().items });
      return;
    }
    return sendError(res, 405, "Method Not Allowed");
  }

  if (route === "messages" && method === "GET") {
    const items = [...messagesStore.items].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    sendJson(res, 200, {
      items, total: items.length, unread: items.reduce((n, m) => n + (m.read ? 0 : 1), 0),
    });
    return;
  }

  if (route === "messages/read-all" && method === "POST") {
    if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
    let changed = 0;
    for (const item of messagesStore.items) if (!item.read) { item.read = true; changed += 1; }
    if (changed) writeJsonFile(MESSAGES_FILE, messagesStore);
    sendJson(res, 200, { ok: true, changed, unread: 0 });
    return;
  }

  const messageMatch = /^messages\/([A-Za-z0-9-]+)$/.exec(route);
  if (messageMatch) {
    const id = messageMatch[1];
    const item = messagesStore.items.find((m) => m.id === id);
    if (method === "PATCH") {
      if (!sameOriginJson(req)) return sendError(res, 403, "仅允许本站提交");
      const body = await readJsonBody(req, 16 * 1024);
      if (!item) return sendError(res, 404, "留言不存在");
      item.read = !!body.read;
      writeJsonFile(MESSAGES_FILE, messagesStore);
      sendJson(res, 200, { ok: true, item });
      return;
    }
    if (method === "DELETE") {
      if (!item) return sendError(res, 404, "留言不存在");
      messagesStore.items = messagesStore.items.filter((m) => m.id !== id);
      writeJsonFile(MESSAGES_FILE, messagesStore);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  return sendError(res, 404, "API 不存在");
}

// ---------- static ----------
function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return sendText(res, 405, "Method Not Allowed");
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return sendText(res, 400, "Bad Request"); }
  if (pathname === "/") pathname = "/index.html";
  if (pathname.includes("\0")) return sendText(res, 400, "Bad Request");
  const isAllowedFile = STATIC_FILES.has(pathname);
  const first = pathname.split("/")[1] || "";
  if (!isAllowedFile && !STATIC_DIRS.has(first)) return sendText(res, 404, "Not found");
  const target = path.resolve(ROOT, `.${pathname}`);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return sendText(res, 403, "Forbidden");
  let stat;
  try { stat = fs.statSync(target); } catch { return sendText(res, 404, "Not found"); }
  if (!stat.isFile()) return sendText(res, 404, "Not found");
  const type = MIME[path.extname(target).toLowerCase()] || "application/octet-stream";
  const headers = {
    ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "no-cache", "Accept-Ranges": "bytes",
  };
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      let start = match[1] ? Number(match[1]) : 0;
      let end = match[2] ? Number(match[2]) : stat.size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
        res.writeHead(416, { ...SECURITY_HEADERS, "Content-Range": `bytes */${stat.size}` }); res.end(); return;
      }
      end = Math.min(end, stat.size - 1);
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(target, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(target).pipe(res);
}
function sendText(res, status, text) {
  const body = Buffer.from(text);
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Content-Length": body.length });
  res.end(body);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`); }
  catch { return sendText(res, 400, "Bad Request"); }
  try {
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (error) {
    if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
    if (error?.status) return sendError(res, error.status, error.message);
    console.error("[server] 未处理错误：", error?.message || error);
    sendError(res, 500, "服务器内部错误");
  }
});
server.requestTimeout = 60_000;
server.headersTimeout = 65_000;
server.listen(PORT, HOST, () => {
  const shownHost = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
  console.log(`千禧前夜 · 客厅： http://${shownHost}:${PORT}/`);
  console.log(`管理后台：       http://${shownHost}:${PORT}/admin.html`);
  console.log(`私有留言簿、登录密码与内容数据保存在：${DATA_DIR}`);
  if (!admin.hash) console.log("管理员密码尚未设置：请在本机浏览器打开管理后台，按页面提示首次设密。");
  else console.log("管理员密码已设置；访客无法读取留言或管理内容。");
  if (HOST === "127.0.0.1") console.log("当前只监听本机。要公开给其他设备访问，请设置 HOST=0.0.0.0 并阅读 docs/使用与部署.md 的安全说明。");
});

const heartbeat = setInterval(() => {
  for (const client of [...sseClients]) {
    try { client.write(": ping\n\n"); } catch { sseClients.delete(client); }
  }
}, 25_000);
heartbeat.unref();

function shutdown() {
  try { server.close(); } catch { /* ignore */ }
  for (const client of sseClients) { try { client.end(); } catch { /* ignore */ } }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
