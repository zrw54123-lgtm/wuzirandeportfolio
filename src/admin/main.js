import {
  fetchRemoteContent, saveRemoteContent, exportContent, clone, mergeDeep, mergeWithDefaults,
} from "../content/store.js";
import { DEFAULT_CONTENT } from "../content/defaultContent.js";
import { ACTION_TYPES, OBJECT_DEFINITIONS, CAMERA } from "../config/scene.js";
import { listGalleryStyles } from "../ui/gallery/registry.js";
import "../ui/gallery/styles/index.js";
import {
  esc, safeUrl, downloadText, readFileAsDataURL, pickFile, pad2,
} from "../ui/dom.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

function getPath(obj, path) {
  return path.replace(/\[(\d+)\]/g, ".$1").split(".").reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
}
function setPath(obj, path, value) {
  const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (cur[k] == null) cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
}
const uid = (prefix) => `${prefix}-${Date.now().toString(36)}`;

function arrayJoin(value, arrayType) {
  if (!Array.isArray(value)) return value ?? "";
  return value.join(arrayType === "paragraphs" ? "\n\n" : "\n");
}
function arraysFrom(text, arrayType) {
  if (arrayType === "paragraphs") return text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Browser-side resize keeps uploaded photos small enough for the server content JSON. */
async function compressImage(file, maxSide = 1600, quality = 0.82) {
  if (!file) throw new Error("没有选择文件");
  if (file.size > 25 * 1024 * 1024) throw new Error("图片超过 25MB，请先压缩。");
  if (file.type === "image/svg+xml") {
    return { dataUrl: await readFileAsDataURL(file), width: 0, height: 0 };
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
  if (typeof bitmap.close === "function") bitmap.close();
  return { dataUrl: canvas.toDataURL("image/jpeg", quality), width: w, height: h };
}

function dataUrlToBlob(dataUrl) {
  const [meta, body] = String(dataUrl).split(",");
  const mime = /^data:([^;]+)/.exec(meta)?.[1] || "image/jpeg";
  if (/;base64/i.test(meta)) {
    const binary = atob(body || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(body || "")], { type: mime });
}

const state = {
  draft: null,
  savedJson: "",
  dirty: false,
  tab: sessionStorage.getItem("millennium-room.admin.tab") || "overview",
  selectedGallery: null,
  selectedGalleryId: "",
  toastTimer: 0,
  unlocked: false,
  messages: [],
  messagesTotal: 0,
  unread: 0,
  messagesError: "",
  messagesLoading: false,
  messagePoll: 0,
  authSetupAllowed: false,
  authInitialized: false,
  assets: [],
  assetsLoading: false,
  assetsError: "",
  assetFilter: "all",
  assetBusy: false,
};

async function api(path, { method = "GET", body, handleAuth = true } = {}) {
  const init = { method, credentials: "same-origin", cache: "no-store", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  try { response = await fetch(path, init); }
  catch { throw new Error("没有连上后端。请用 启动客厅.bat 或 node server.mjs 启动服务器。"); }
  let data = null;
  try { data = await response.json(); } catch { /* non-JSON */ }
  if (!response.ok) {
    if (response.status === 401 && handleAuth && state.unlocked) sessionExpired();
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function isDirty() {
  return JSON.stringify(state.draft) !== state.savedJson;
}

function updateSaveState(text, tone = "") {
  const el = $("#save-state");
  if (!el) return;
  el.textContent = text || (state.dirty ? "有未保存的更改" : "已保存 · 同步中");
  el.classList.toggle("is-dirty", state.dirty);
  el.dataset.tone = tone;
  $("#btn-discard").disabled = !state.dirty;
  $("#btn-save").disabled = false;
}

function markDirty() {
  const nextDirty = isDirty();
  if (nextDirty !== state.dirty) state.dirty = nextDirty;
  updateSaveState(state.dirty ? "有未保存的更改" : "已保存 · 可同步", state.dirty ? "dirty" : "");
  updateOverviewStatus();
}

function updateOverviewStatus() {
  const el = $("#overview-status");
  if (el) {
    el.textContent = state.dirty ? "有修改尚未保存。保存后，客厅页面会自动刷新。" : "内容与客厅同步。你可以打开客厅查看，或继续修改。";
    el.classList.toggle("is-dirty", state.dirty);
  }
}

function toast(message, ms = 2600) {
  const el = $("#admin-toast");
  if (!el) return;
  clearTimeout(state.toastTimer);
  el.textContent = message;
  el.classList.add("is-visible");
  state.toastTimer = setTimeout(() => el.classList.remove("is-visible"), ms);
}

function hideAuthPanels() {
  ["login-form", "setup-form", "auth-blocked", "auth-network-error", "auth-loading"].forEach((id) => {
    const el = $(id); if (el) el.hidden = true;
  });
}
function showLogin(error = "") {
  hideAuthPanels();
  $("#login-view").hidden = false;
  $("#admin-app").hidden = true;
  $("#login-form").hidden = false;
  $("#auth-copy").textContent = "只有客厅主人可以进入这里，管理内容并阅读留言。";
  const err = $("#login-error"); if (err) err.textContent = error || "";
  setTimeout(() => $("#login-pass")?.focus(), 30);
}
function showSetup(error = "") {
  hideAuthPanels();
  $("#login-view").hidden = false;
  $("#admin-app").hidden = true;
  $("#setup-form").hidden = false;
  $("#auth-copy").textContent = "这是首次启动，由你亲手设置管理员密码。";
  const err = $("#setup-error"); if (err) err.textContent = error || "";
  setTimeout(() => $("#setup-pass")?.focus(), 30);
}
function showBlocked() {
  hideAuthPanels();
  $("#login-view").hidden = false;
  $("#admin-app").hidden = true;
  $("#auth-blocked").hidden = false;
}
function showNetworkError(error) {
  hideAuthPanels();
  $("#login-view").hidden = false;
  $("#admin-app").hidden = true;
  $("#auth-network-error").hidden = false;
  const p = $("#auth-network-error p");
  if (p) p.textContent = error?.message || "没有连上后端。请用 启动客厅.bat 或 node server.mjs 启动服务器。";
}

function stopMessagePolling() {
  if (state.messagePoll) clearInterval(state.messagePoll);
  state.messagePoll = 0;
}
function sessionExpired() {
  if (!state.unlocked) return;
  state.unlocked = false;
  stopMessagePolling();
  state.draft = null; state.dirty = false;
  showLogin("登录已过期，请重新输入管理员密码。");
}

async function enterApp() {
  const content = await fetchRemoteContent();
  state.draft = content;
  state.savedJson = JSON.stringify(state.draft);
  state.dirty = false;
  if (!state.draft.audio) state.draft.audio = {};
  if (!Array.isArray(state.draft.audio.tracks)) state.draft.audio.tracks = [];
  if (!state.draft.model) state.draft.model = { source: "procedural", glbUrl: "", palette: {} };
  ensureObjectEntries();
  if (!state.tab) state.tab = "overview";
  state.unlocked = true;
  $("#login-view").hidden = true;
  $("#admin-app").hidden = false;
  await loadAssets({ silent: true, rerender: false });
  renderAll();
  updateSaveState("已载入", "");
  updateOverviewStatus();
  startMessagePolling();
}

async function loadAssets({ silent = false, rerender = true } = {}) {
  if (!state.unlocked) return;
  state.assetsLoading = true;
  try {
    const data = await api("/api/assets");
    state.assets = Array.isArray(data.items) ? data.items : [];
    state.assetsError = "";
  } catch (error) {
    if (error.status === 401) return;
    state.assetsError = error.message;
    if (!silent) throw error;
  } finally {
    state.assetsLoading = false;
    if (rerender && state.unlocked && state.tab === "assets") {
      const main = $("#admin-main");
      const y = main?.scrollTop || 0;
      renderTab();
      if (main) main.scrollTop = y;
    }
  }
}

async function uploadAssetFile(file, { replaceId = "" } = {}) {
  let response;
  try {
    response = await fetch(replaceId ? `/api/assets/${encodeURIComponent(replaceId)}` : "/api/assets", {
      method: replaceId ? "PUT" : "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-File-Name": encodeURIComponent(file.name || "upload"),
      },
      body: file,
    });
  } catch {
    throw new Error("没有连上后端，素材没有上传。请确认 node server.mjs 正在运行。");
  }
  let data = null;
  try { data = await response.json(); } catch { /* non-json */ }
  if (!response.ok) {
    if (response.status === 401 && state.unlocked) sessionExpired();
    const error = new Error(data?.error || `上传失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  if (Array.isArray(data?.assets)) state.assets = data.assets;
  else if (data?.asset) {
    const found = state.assets.findIndex((a) => a.id === data.asset.id);
    if (found >= 0) state.assets[found] = data.asset; else state.assets.push(data.asset);
  }
  return data?.asset;
}

function startMessagePolling() {
  stopMessagePolling();
  loadMessages({ silent: true }).catch(() => {});
  state.messagePoll = setInterval(() => {
    if (state.unlocked && !document.hidden) loadMessages({ silent: true }).catch(() => {});
  }, 25000);
}

function updateMessagesBadge() {
  const badge = $("#messages-badge");
  if (!badge) return;
  badge.textContent = state.unread > 99 ? "99+" : String(state.unread || 0);
  badge.hidden = !state.unread;
}

async function loadMessages({ silent = false } = {}) {
  if (!state.unlocked) return;
  try {
    const data = await api("/api/messages");
    state.messages = Array.isArray(data.items) ? data.items : [];
    state.messagesTotal = Number(data.total || state.messages.length);
    state.unread = Number(data.unread || 0);
    state.messagesError = "";
    updateMessagesBadge();
    if (state.tab === "messages" || state.tab === "overview") {
      const main = $("#admin-main");
      const y = main.scrollTop;
      renderTab();
      main.scrollTop = y;
    }
  } catch (error) {
    if (error.status === 401) return; // api() already sent us to the login card
    state.messagesError = error.message;
    if (state.tab === "messages") renderTab();
    if (!silent) throw error;
  }
}

function ensureObjectEntries() {
  state.draft.objects = state.draft.objects || {};
  for (const def of OBJECT_DEFINITIONS) {
    if (!state.draft.objects[def.id]) {
      state.draft.objects[def.id] = {
        label: def.label, hint: "", action: "profile", target: "", focus: "", enabled: false, order: 99,
      };
    }
  }
}

function ensureSelection() {
  const galleries = state.draft.galleries || [];
  if (!galleries.find((g) => g.id === state.selectedGalleryId)) {
    state.selectedGalleryId = galleries[0]?.id || "";
  }
  state.selectedGallery = galleries.find((g) => g.id === state.selectedGalleryId) || galleries[0] || null;
}

// ---------- small HTML builders (bound fields never re-render on input) ----------
function field(label, path, value, opts = {}) {
  const {
    type = "text", placeholder = "", hint = "", min, max, step, numbered = false, rerender = false, wide = false,
    list = "",
  } = opts;
  return `
    <label class="field ${wide ? "field--wide" : ""}">
      <span class="field-label">${esc(label)}</span>
      <input type="${type}" data-bind="${esc(path)}" value="${esc(value ?? "")}"
        ${placeholder ? `placeholder="${esc(placeholder)}"` : ""}
        ${min !== undefined ? `min="${min}"` : ""} ${max !== undefined ? `max="${max}"` : ""} ${step !== undefined ? `step="${step}"` : ""}
        ${list ? `list="${esc(list)}"` : ""} ${numbered ? 'data-number="true"' : ""} ${rerender ? 'data-rerender="true"' : ""} autocomplete="off">
      ${hint ? `<small class="field-hint">${esc(hint)}</small>` : ""}
    </label>`;
}
function numberField(label, path, value, opts = {}) {
  const html = field(label, path, value, { ...opts, type: "number", numbered: true });
  return html;
}
function textareaField(label, path, value, arrayType = "paragraphs", opts = {}) {
  const val = arrayJoin(value, arrayType);
  return `
    <label class="field field--wide">
      <span class="field-label">${esc(label)} <em>${arrayType === "paragraphs" ? "空一行分段" : "一行一条"}</em></span>
      <textarea data-bind="${esc(path)}" data-array="${arrayType}" rows="${opts.rows || 5}" ${opts.rerender ? 'data-rerender="true"' : ""}>${esc(val)}</textarea>
      ${opts.hint ? `<small class="field-hint">${esc(opts.hint)}</small>` : ""}
    </label>`;
}
function textField(label, path, value, opts = {}) {
  return textareaField(label, path, value, "lines", { rows: opts.rows || 4, hint: opts.hint });
}
function checkbox(label, path, checked, hint = "") {
  return `
    <label class="check-field">
      <input type="checkbox" data-bind="${esc(path)}" ${checked ? "checked" : ""}>
      <span><strong>${esc(label)}</strong>${hint ? `<small>${esc(hint)}</small>` : ""}</span>
    </label>`;
}
function selectField(label, path, value, options, opts = {}) {
  return `
    <label class="field ${opts.wide ? "field--wide" : ""}">
      <span class="field-label">${esc(label)}</span>
      <select data-bind="${esc(path)}" ${opts.rerender ? 'data-rerender="true"' : ""}>
        ${options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(value ?? "") ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
      </select>
      ${opts.hint ? `<small class="field-hint">${esc(opts.hint)}</small>` : ""}
    </label>`;
}
function imageField(label, path, value, opts = {}) {
  const src = safeUrl(value || "", { allowData: true });
  const dimsPath = opts.dimsPath ? ` data-dims-path="${esc(opts.dimsPath)}"` : "";
  return `
    <div class="image-field">
      <div class="image-preview ${src ? "" : "is-empty"}">
        ${src ? `<img src="${esc(src)}" alt="${esc(label)}">` : `<span>暂无图片</span>`}
      </div>
      <div class="image-field-copy">
        <span class="field-label">${esc(label)}</span>
        <input type="text" data-bind="${esc(path)}" data-preview-path="${esc(path)}" value="${esc(value || "")}" placeholder="assets/photos/your-photo.jpg" autocomplete="off">
        <div class="image-actions">
          <button type="button" class="button button--small button--ghost" data-act="pick-image" data-path="${esc(path)}" data-max="${opts.maxSide || 1600}" ${dimsPath}>上传到素材库</button>
          <span class="field-hint">JPG / PNG / WebP 会先压缩，再存入素材库并写入独立路径；也可以直接填图片 URL / 相对路径。</span>
        </div>
        ${opts.hint ? `<small class="field-hint">${esc(opts.hint)}</small>` : ""}
      </div>
    </div>`;
}
function sectionHead(kicker, title, text = "") {
  return `<header class="section-head"><span class="admin-kicker">${esc(kicker)}</span><h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ""}</header>`;
}
function card(title, inner, { kicker = "", note = "", actions = "" } = {}) {
  return `<section class="admin-card">
    <div class="card-head"><div>${kicker ? `<span class="admin-kicker">${esc(kicker)}</span>` : ""}<h2>${esc(title)}</h2></div>${actions ? `<div class="card-actions">${actions}</div>` : ""}</div>
    ${note ? `<p class="card-note">${esc(note)}</p>` : ""}
    ${inner}
  </section>`;
}
function smallButton(label, act, attrs = "", variant = "ghost") {
  return `<button type="button" class="button button--small button--${variant}" data-act="${act}" ${attrs}>${label}</button>`;
}
function assetDatalist(id, type) {
  const items = (state.assets || []).filter((a) => a.type === type);
  return `<datalist id="${esc(id)}">${items.map((a) => `<option value="${esc(a.path)}">${esc(a.title || a.originalName || a.id)}</option>`).join("")}</datalist>`;
}
function assetPathLabel(path) {
  const item = (state.assets || []).find((a) => a.path === path);
  return item ? (item.title || item.originalName || item.path) : "";
}
const AUDIO_TRIGGER_OPTIONS = [
  { value: "enter", label: "进入客厅自动（背景 / 环境）" },
  { value: "tv", label: "点击电视" },
  { value: "window", label: "点击窗户" },
  { value: "computer", label: "点击电脑" },
  { value: "object", label: "点击任意物件（下方选择）" },
  { value: "manual", label: "声音面板里手动播放" },
];
function audioTriggerLabel(track) {
  const found = AUDIO_TRIGGER_OPTIONS.find((o) => o.value === track.trigger);
  if (track.trigger === "object") return `物件：${objectLabel(track.objectId)}`;
  return found ? found.label : track.trigger;
}
function objectLabel(id) {
  return state.draft?.objects?.[id]?.label || id || "未选择物件";
}

// ---------- tabs ----------
function renderNav() {
  const items = [
    ["overview", "总览"], ["messages", "留言箱"], ["profile", "个人简介"], ["tv", "电视与场景"], ["galleries", "摄影作品集"],
    ["essays", "随笔"], ["objects", "物件绑定"], ["sound", "音频与灯光"], ["assets", "素材管理"], ["appearance", "外观与模型"], ["backup", "备份与重置"], ["account", "账户与密码"],
  ];
  $("#admin-nav").innerHTML = `
    <span class="nav-kicker">OWNER ONLY / 主人后台</span>
    ${items.map(([id, label], i) => `<button type="button" class="nav-item ${state.tab === id ? "is-active" : ""}" data-tab="${id}"><span>${pad2(i + 1)}</span>${esc(label)}${id === "messages" ? `<span class="nav-badge" id="messages-badge" ${state.unread ? "" : "hidden"}>${state.unread > 99 ? "99+" : state.unread}</span>` : ""}</button>`).join("")}
    <div class="nav-note">
      <strong>私人后台</strong>
      <span>内容、密码与访客留言都保存在这台服务器上。留言不会公开显示。</span>
    </div>`;
}

function renderOverview() {
  const d = state.draft;
  const objectCount = Object.values(d.objects || {}).filter((o) => o?.enabled !== false).length;
  const photoCount = (d.galleries || []).reduce((n, g) => n + (g.photos?.length || 0), 0);
  const galleryIds = new Set((d.galleries || []).map((g) => g.id));
  const broken = Object.entries(d.objects || {}).filter(([, o]) => o?.enabled !== false && o.action === "gallery" && !galleryIds.has(o.target));
  return `
    ${sectionHead("OVERVIEW / 总览", "内容管理", "从这里修改客厅里的每一层内容。这里不是装修工具——它改的是文字、照片、绑定与呈现方式。")}
    <p id="overview-status" class="status-line ${state.dirty ? "is-dirty" : ""}">${state.dirty ? "有修改尚未保存。保存后，客厅页面会自动刷新。" : "内容与客厅同步。你可以打开客厅查看，或继续修改。"}</p>
    <div class="stat-grid">
      <div class="stat-card"><span>PHOTO SERIES</span><strong>${pad2((d.galleries || []).length)}</strong><small>组摄影作品集</small></div>
      <div class="stat-card"><span>PHOTOGRAPHS</span><strong>${pad2(photoCount)}</strong><small>张可打开的照片</small></div>
      <div class="stat-card"><span>ESSAYS</span><strong>${pad2((d.essays?.items || []).length)}</strong><small>篇随笔</small></div>
      <div class="stat-card"><span>INTERACTIVE OBJECTS</span><strong>${pad2(objectCount)}</strong><small>个可触碰物件</small></div>
    </div>
    ${broken.length ? `<div class="notice notice--warn"><strong>有 ${broken.length} 个物件绑定了不存在的作品集：</strong>${broken.map(([id, o]) => `${esc(o.label || id)} → ${esc(o.target || "空")}`).join("；")}。可到“物件绑定”修复。</div>` : ""}
    <div class="overview-grid">
      ${card("三步更新", `
        <ol class="steps">
          <li><span>01</span><div><strong>改内容</strong><p>左侧选择栏目。文字直接输入，图片可上传或填路径。</p></div></li>
          <li><span>02</span><div><strong>保存并同步</strong><p>写入服务器的 data/content.json，并通过实时事件通知所有打开的客厅页面刷新。</p></div></li>
          <li><span>03</span><div><strong>去客厅看看</strong><p>点击右上角“打开客厅”。镜头、点击与展示形式由现有系统自动接管。</p></div></li>
        </ol>`, { kicker: "HOW IT WORKS" })}
      ${card("默认物件绑定", `
        <div class="mini-list">
          ${Object.entries(d.objects || {}).filter(([, o]) => o?.enabled !== false).sort((a, b) => (a[1].order ?? 99) - (b[1].order ?? 99)).map(([id, o]) => `<div><code>${esc(id)}</code><span>${esc(o.label || id)}</span><b>${esc(o.action)}${o.action === "gallery" ? " → " + esc(o.target) : ""}</b></div>`).join("")}
        </div>`, { kicker: "OBJECTS → CONTENT" })}
    </div>
    ${card("私有留言箱", `
      <div class="inbox-summary"><strong>${state.unread || 0}</strong><span>条未读 · 共 ${state.messagesTotal || 0} 条留言</span></div>
      <div class="button-row" style="margin:12px 0 0">${smallButton("打开留言箱 →", "goto-messages", "", "primary")}</div>
      <p class="field-hint">访客在客厅的“留言”入口提交内容；提交后只保存在服务器 data/messages.json，访客、搜索引擎和其他人都没有读取接口。</p>
    `, { kicker: "PRIVATE MESSAGES" })}
    ${card("演示内容提醒", `<p class="muted-copy">“林默”的人名、经历、信件与照片都是虚构示例，用于展示结构。修改会写入服务器 data/content.json，所有访客看到的都是同一份内容。正式上线前请替换成你自己的内容。</p>`, { kicker: "IMPORTANT" })}`;
}

function renderProfileTab() {
  const p = state.draft.profile;
  return `
    ${sectionHead("PROFILE / 个人简介", "个人简介", "这些内容会被 3D 场景里“旧电脑”的屏幕和简介面板共同使用。")}
    ${card("电脑窗口里的样子", `
      <div class="form-grid">
        ${field("显示名", "profile.name", p.name)}
        ${field("英文名 / 副标", "profile.latin", p.latin)}
        ${field("栏目标签", "profile.kicker", p.kicker)}
        ${field("一句话标题", "profile.title", p.title, { wide: true })}
      </div>
      ${imageField("头像", "profile.avatar", p.avatar, { maxSide: 600, hint: "推荐 1:1 方图。上传后自动压到 600px。" })}
      ${textareaField("简介正文（每段一行）", "profile.bio", p.bio, "lines", { rows: 5 })}
    `, { kicker: "COMPUTER → PROFILE" })}
    ${card("小事实", `
      <div class="repeat-list">
        ${(p.facts || []).map((f, i) => `<div class="repeat-row repeat-row--three">
          <label class="field"><span class="field-label">标签</span><input data-bind="profile.facts.${i}.label" value="${esc(f.label || "")}"></label>
          <label class="field field--grow"><span class="field-label">内容</span><input data-bind="profile.facts.${i}.value" value="${esc(f.value || "")}"></label>
          ${smallButton("删除", "delete-fact", `data-index="${i}"`)}
        </div>`).join("")}
      </div>
      ${smallButton("＋ 添加一条事实", "add-fact", "", "primary")}
    `, { kicker: "FACTS" })}
    ${card("链接", `
      <div class="repeat-list">
        ${(p.links || []).map((l, i) => `<div class="repeat-row repeat-row--three">
          <label class="field"><span class="field-label">按钮文字</span><input data-bind="profile.links.${i}.label" value="${esc(l.label || "")}"></label>
          <label class="field field--grow"><span class="field-label">目标地址</span><input data-bind="profile.links.${i}.url" value="${esc(l.url || "")}" placeholder="mailto:you@example.com"></label>
          ${smallButton("删除", "delete-link", `data-index="${i}"`)}
        </div>`).join("")}
      </div>
      ${smallButton("＋ 添加链接", "add-link", "", "primary")}
    `, { kicker: "LINKS" })}`;
}

function renderTvTab() {
  const tv = state.draft.tv;
  const videoWorks = Array.isArray(tv.videos) ? tv.videos : [];
  return `
    ${sectionHead("TV / 场景构思", "电视与场景", "“电视”物件打开的内容：场景构思、网站理念、图像和视频。")}
    ${card("频道标题", `
      <div class="form-grid">
        ${field("栏目标签", "tv.kicker", tv.kicker)}
        ${field("节目标题", "tv.title", tv.title, { wide: true })}
      </div>
      ${field("导语", "tv.lead", tv.lead, { hint: "会以较大的引言样式出现在简介面板顶部。" })}
      ${textareaField("正文段落", "tv.paragraphs", tv.paragraphs, "paragraphs", { rows: 7 })}
      ${textareaField("三条原则（一行一条）", "tv.pillars", tv.pillars, "lines", { rows: 4 })}
    `, { kicker: "PROGRAMME" })}
    ${card("封面图与旧版单视频", `
      ${(tv.images || []).map((src, i) => `<div class="image-list-row">
        ${imageField(`图片 ${pad2(i + 1)}${i === 0 ? "（封面）" : ""}`, `tv.images.${i}`, src, { maxSide: 1600 })}
        ${smallButton("删除这张图", "delete-tv-image", `data-index="${i}"`)}
      </div>`).join("")}
      ${smallButton("＋ 添加一张剧照", "add-tv-image", "", "primary")}
      <div class="form-grid" style="margin-top:18px">
        ${field("视频地址（MP4 / WebM 直链，或嵌入页地址）", "tv.videoUrl", tv.videoUrl, { wide: true, list: "asset-video-list", placeholder: "assets/uploads/video/… 或 https://…" })}
        ${imageField("视频封面", "tv.videoPoster", tv.videoPoster, { maxSide: 1400 })}
      </div>
      ${assetDatalist("asset-video-list", "video")}
      ${field("视频说明", "tv.videoCaption", tv.videoCaption, { wide: true })}
      <p class="field-hint">下方一旦有「影像作品（多视频）」，客厅会只显示那些作品，并忽略此处的旧版单视频地址与说明。只有还没有多视频作品时，这个旧字段才会作为单视频 / 占位画面显示。</p>
    `, { kicker: "IMAGES + VIDEO" })}
    ${card("影像作品（多视频）", `
      <div class="notice"><strong>视频播放时：</strong>页面上任意视频开始播放，都会自动静音整个客厅的其他声音（BGM、白噪音、电视、窗户、电脑等）；暂停、结束或关闭视频后恢复。每个视频都有独立的标题、封面、文字介绍与剧照截图。</div>
      ${videoWorks.length ? videoWorks.map((v, i) => `<details class="video-work-editor" ${i === 0 ? "open" : ""}>
        <summary>
          <span class="video-work-sum-kicker">${esc(v.kicker || "VIDEO WORK")}</span>
          <strong>${esc(v.title || "未命名影像")}</strong>
          <span class="summary-hint">${esc(v.meta || "")} · ${pad2((v.stills || []).length)} 张剧照</span>
        </summary>
        <div class="video-work-editor-body">
          <div class="form-grid">
            ${field("内部 ID", `tv.videos.${i}.id`, v.id || "")}
            ${field("编号 / 栏目", `tv.videos.${i}.kicker`, v.kicker || "")}
            ${field("作品标题", `tv.videos.${i}.title`, v.title || "")}
            ${field("时长 / 信息标签", `tv.videos.${i}.meta`, v.meta || "", { placeholder: "AI 影像 · 01:30" })}
            ${numberField("视频音量（0–1）", `tv.videos.${i}.volume`, v.volume ?? 0.9, { min: 0, max: 1, step: 0.01 })}
          </div>
          ${field("视频地址（MP4 / WebM）", `tv.videos.${i}.src`, v.src || "", { wide: true, list: "asset-video-list", placeholder: "assets/videos/your-film.mp4" })}
          ${imageField("视频封面", `tv.videos.${i}.poster`, v.poster || "", { maxSide: 1600 })}
          ${textareaField("视频介绍文字（空一行分段）", `tv.videos.${i}.description`, v.description || "", "paragraphs", { rows: 3 })}
          ${checkbox("循环播放这个视频", `tv.videos.${i}.loop`, !!v.loop)}
          <div class="video-work-stills-head"><div><span class="admin-kicker">STILLS</span><h4>剧照截图与文字说明</h4></div>${smallButton("＋ 添加剧照", "add-tv-video-still", `data-video-index="${i}"`, "primary")}</div>
          ${(v.stills || []).map((still, si) => `<details class="video-work-still">
            <summary><span class="photo-editor-num">${pad2(si + 1)}</span><span class="photo-editor-title">${esc(still.caption || "未命名的剧照说明")}</span><span class="photo-editor-src">${esc((still.src || "").slice(0, 60))}</span></summary>
            <div class="video-work-still-body">
              ${imageField("剧照截图", `tv.videos.${i}.stills.${si}.src`, still.src || "", { maxSide: 1600 })}
              ${field("剧照上的文字说明", `tv.videos.${i}.stills.${si}.caption`, still.caption || "", { wide: true })}
              <div class="row-tools">
                ${smallButton("↑ 上移", "move-tv-video-still", `data-video-index="${i}" data-index="${si}" data-dir="-1"`)}
                ${smallButton("↓ 下移", "move-tv-video-still", `data-video-index="${i}" data-index="${si}" data-dir="1"`)}
                ${smallButton("删除这张剧照", "delete-tv-video-still", `data-video-index="${i}" data-index="${si}"`, "danger")}
              </div>
            </div>
          </details>`).join("") || `<p class="field-hint">还没有剧照。点「＋ 添加剧照」，上传截图并写一句说明；它们会排在视频下方。</p>`}
          <div class="row-tools">
            ${smallButton("↑ 上移这部作品", "move-tv-video", `data-index="${i}" data-dir="-1"`)}
            ${smallButton("↓ 下移这部作品", "move-tv-video", `data-index="${i}" data-dir="1"`)}
            ${smallButton("删除这部影像作品", "delete-tv-video", `data-index="${i}"`, "danger")}
          </div>
        </div>
      </details>`).join("") : `<div class="empty-editor"><strong>还没有影像作品</strong><p>点下面的「添加影像作品」，放入第一个 MP4 / WebM 视频、封面、文字与剧照。</p></div>`}
      ${smallButton("＋ 添加影像作品", "add-tv-video", "", "primary")}
    `, { kicker: "VIDEO WORKS" })}`;
}

function renderGalleriesTab() {
  ensureSelection();
  const galleries = state.draft.galleries || [];
  const g = state.selectedGallery;
  const styleOptions = listGalleryStyles().map((s) => ({ value: s.id, label: s.label }));
  if (!styleOptions.length) styleOptions.push(... ["grid", "ribbon", "scatter", "narrative"].map((s) => ({ value: s, label: s })));
  const left = `<aside class="gallery-sidebar">
    <div class="sidebar-head"><strong>作品集</strong><span>${pad2(galleries.length)} 组</span></div>
    <div class="gallery-list">
      ${galleries.map((item, i) => `<div class="gallery-list-row ${item.id === state.selectedGalleryId ? "is-selected" : ""}">
        <button type="button" class="gallery-select" data-act="select-gallery" data-id="${esc(item.id)}">
          <span>${pad2(i + 1)}</span><strong>${esc(item.title || "未命名作品集")}</strong><small>${esc(item.subtitle || "")}</small>
        </button>
        <div class="gallery-row-tools">
          ${smallButton("↑", "move-gallery", `data-id="${esc(item.id)}" data-dir="-1" aria-label="上移作品集"`)}
          ${smallButton("↓", "move-gallery", `data-id="${esc(item.id)}" data-dir="1" aria-label="下移作品集"`)}
        </div>
      </div>`).join("")}
    </div>
    ${smallButton("＋ 新建作品集", "add-gallery", "", "primary")}
  </aside>`;

  let right = `<div class="empty-editor"><strong>先新建一组作品集</strong><p>每个作品集可以独立选择网格、横向画廊、桌面铺图或图文叙事。</p></div>`;
  if (g) {
    const photos = g.photos || [];
    right = `
      <div class="editor-head"><div><span class="admin-kicker">${esc(g.subtitle || "PHOTO SERIES")}</span><h2>${esc(g.title || "未命名作品集")}</h2></div>
        ${smallButton("删除整组作品集", "delete-gallery", `data-id="${esc(g.id)}"`, "danger")}</div>
      <div class="form-grid">
        ${field("标题", `galleries.${galleries.indexOf(g)}.title`, g.title, { rerender: false })}
        ${field("副标题 / 编号", `galleries.${galleries.indexOf(g)}.subtitle`, g.subtitle)}
        ${field("作品集 ID（用于绑定，不要随意改）", `galleries.${galleries.indexOf(g)}.id`, g.id, { hint: "如果改 ID，需要同步修改物件绑定。" })}
        ${selectField("展示形式", `galleries.${galleries.indexOf(g)}.display`, g.display, styleOptions, { rerender: true, hint: "展示形式来自可插拔画廊组件注册表。" })}
      </div>
      ${textareaField("作品集简介", `galleries.${galleries.indexOf(g)}.description`, g.description, "paragraphs", { rows: 2 })}
      ${g.id === "mural" ? `
        <div class="mural-editor-block">
          <div class="photo-editor-head"><div><span class="admin-kicker">WALL MURAL</span><h3>墙上的壁画贴图</h3></div></div>
          ${imageField("壁画贴图", `galleries.${galleries.indexOf(g)}.muralTexture`, g.muralTexture || "", { maxSide: 1600, hint: "保存后刷新客厅，3D 墙上的壁画会换用这张图。画面比例建议约 1.4:1；对应作品集就是本组，可在「物件绑定」把壁画指向别的作品集。" })}
        </div>` : ""}
      <details class="gallery-video-editor">
        <summary>作品集视频（可选）<span>MP4 / WebM · 在作品集顶部显示</span></summary>
        <div class="form-grid">
          ${field("视频地址（MP4 / WebM）", `galleries.${galleries.indexOf(g)}.video.src`, g.video?.src || "", { wide: true, list: "asset-video-list", placeholder: "从素材管理上传视频后复制路径，或填 https://…" })}
          ${imageField("视频封面（可选）", `galleries.${galleries.indexOf(g)}.video.poster`, g.video?.poster || "", { maxSide: 1400 })}
          ${field("视频说明", `galleries.${galleries.indexOf(g)}.video.caption`, g.video?.caption || "", { wide: true })}
          ${checkbox("循环播放视频", `galleries.${galleries.indexOf(g)}.video.loop`, !!g.video?.loop)}
        </div>
        ${assetDatalist("asset-video-list", "video")}
      </details>
      <div class="photo-editor-head"><div><span class="admin-kicker">PHOTOS</span><h3>照片与说明</h3></div>${smallButton("＋ 添加照片", "add-photo", "", "primary")}</div>
      <div class="photo-editor-list">
        ${photos.map((p, pi) => `<details class="photo-editor" ${pi === 0 ? "open" : ""}>
          <summary><span class="photo-editor-num">${pad2(pi + 1)}</span><span class="photo-editor-title">${esc(p.title || "未命名照片")}</span><span class="photo-editor-src">${esc((p.src || "").slice(0, 62))}${(p.src || "").length > 62 ? "…" : ""}</span></summary>
          <div class="photo-editor-body">
            <div class="form-grid">
              ${field("照片标题", `galleries.${galleries.indexOf(g)}.photos.${pi}.title`, p.title)}
              ${field("日期", `galleries.${galleries.indexOf(g)}.photos.${pi}.date`, p.date, { placeholder: "1999.12.31" })}
              ${field("地点", `galleries.${galleries.indexOf(g)}.photos.${pi}.place`, p.place)}
              ${numberField("宽度（像素）", `galleries.${galleries.indexOf(g)}.photos.${pi}.width`, p.width || 1600)}
              ${numberField("高度（像素）", `galleries.${galleries.indexOf(g)}.photos.${pi}.height`, p.height || 1000)}
            </div>
            ${textareaField("图片说明", `galleries.${galleries.indexOf(g)}.photos.${pi}.caption`, p.caption || "", "lines", { rows: 2 })}
            ${textareaField("图文叙事的正文（仅 narrative 形式使用）", `galleries.${galleries.indexOf(g)}.photos.${pi}.narrative`, p.narrative || "", "paragraphs", { rows: 3 })}
            ${imageField("照片文件", `galleries.${galleries.indexOf(g)}.photos.${pi}.src`, p.src, { maxSide: 1500, dimsPath: `galleries.${galleries.indexOf(g)}.photos.${pi}` })}
            <div class="row-tools">
              ${smallButton("↑ 上移", "move-photo", `data-id="${esc(g.id)}" data-index="${pi}" data-dir="-1"`)}
              ${smallButton("↓ 下移", "move-photo", `data-id="${esc(g.id)}" data-index="${pi}" data-dir="1"`)}
              ${smallButton("删除这张照片", "delete-photo", `data-id="${esc(g.id)}" data-index="${pi}"`, "danger")}
            </div>
          </div>
        </details>`).join("")}
      </div>
      <p class="field-hint">排序会直接影响网格、横向画廊、桌面铺图以及图文叙事的阅读顺序。照片长宽用于排版比例与避免加载时跳动。</p>`;
  }
  return `
    ${sectionHead("GALLERIES / 摄影作品集", "摄影作品集", "新增、删除、排序作品集和照片；修改标题、日期、地点、说明与展示形式。壁画作品集还可设置 3D 墙面贴图与作品集视频。")}
    <div class="gallery-editor">${left}<div class="gallery-editor-main">${right}</div></div>`;
}

function renderEssaysTab() {
  const e = state.draft.essays;
  const items = e.items || [];
  return `
    ${sectionHead("ESSAYS / 随笔", "书里的文字", "点击 3D 场景里的书会打开这些文章。它可以是随笔、摄影手记，或任何你想放进去的文字。")}
    ${card("栏目", `
      <div class="form-grid">
        ${field("栏目标签", "essays.kicker", e.kicker)}
        ${field("栏目标题", "essays.title", e.title, { wide: true })}
      </div>
      ${field("栏目简介", "essays.intro", e.intro, { wide: true })}
    `, { kicker: "BOOK → ESSAYS" })}
    <div class="essay-editor-head"><h2>文章 <small>${pad2(items.length)} 篇</small></h2>${smallButton("＋ 添加随笔", "add-essay", "", "primary")}</div>
    ${items.map((item, i) => `<details class="essay-editor admin-card" ${i === 0 ? "open" : ""}>
      <summary><span class="admin-card-sum-kicker">${esc(item.date || "未填日期")}</span><strong>${esc(item.title || "未命名随笔")}</strong><span class="summary-hint">点开编辑</span></summary>
      <div class="essay-editor-body">
        <div class="form-grid">
          ${field("标题", `essays.items.${i}.title`, item.title)}
          ${field("日期", `essays.items.${i}.date`, item.date, { placeholder: "1999.12.31" })}
          ${field("写于 / 地点", `essays.items.${i}.place`, item.place)}
          ${field("简短引语", `essays.items.${i}.excerpt`, item.excerpt, { wide: true })}
        </div>
        ${textareaField("正文（空一行分段）", `essays.items.${i}.body`, item.body, "paragraphs", { rows: 8 })}
        <div class="row-tools">
          ${smallButton("↑ 上移", "move-essay", `data-index="${i}" data-dir="-1"`)}
          ${smallButton("↓ 下移", "move-essay", `data-index="${i}" data-dir="1"`)}
          ${smallButton("删除这篇随笔", "delete-essay", `data-index="${i}"`, "danger")}
        </div>
      </div>
    </details>`).join("") || `<div class="empty-editor"><strong>还没有随笔</strong><p>点上面的“添加随笔”，写第一篇。</p></div>`}`;
}

function renderObjectsTab() {
  ensureObjectEntries();
  const objects = state.draft.objects;
  const galleries = state.draft.galleries || [];
  const actionOptions = ACTION_TYPES.map((a) => ({ value: a.id, label: a.label }));
  const focusOptions = [{ value: "", label: "无镜头推进（直接操作）" }, ...Object.entries(CAMERA.focus).map(([id, p]) => ({ value: id, label: `${id} · ${p.label || "镜头预设"}` }))];
  const rows = OBJECT_DEFINITIONS.map((def) => {
    const o = objects[def.id];
    const isGallery = o.action === "gallery";
    const missingTarget = isGallery && o.target && !galleries.some((g) => g.id === o.target);
    return `<div class="object-card">
      <div class="object-card-head">
        <div><code>${esc(def.id)}</code><strong>${esc(o.label || def.label)}</strong></div>
        <label class="toggle-inline"><input type="checkbox" data-bind="objects.${esc(def.id)}.enabled" ${o.enabled !== false ? "checked" : ""}><span>启用</span></label>
      </div>
      <div class="form-grid">
        ${field("显示名", `objects.${def.id}.label`, o.label)}
        ${field("悬停提示", `objects.${def.id}.hint`, o.hint, { wide: false })}
        ${selectField("点击动作", `objects.${def.id}.action`, o.action, actionOptions, { rerender: true })}
        ${isGallery ? selectField("打开哪个作品集", `objects.${def.id}.target`, o.target, [{ value: "", label: "— 未绑定 —" }, ...galleries.map((g) => ({ value: g.id, label: `${g.title || g.id} (${g.id})` }))], { hint: missingTarget ? "当前目标不存在，请重新选择。" : "" }) : ""}
        ${selectField("镜头预设", `objects.${def.id}.focus`, o.focus || "", focusOptions)}
        ${numberField("顺序（小的在前）", `objects.${def.id}.order`, o.order ?? 99, { min: 0, max: 999 })}
      </div>
      ${missingTarget ? `<p class="field-error">找不到作品集 ${esc(o.target)}，在客厅里会显示“空的书签”。</p>` : ""}
    </div>`;
  }).join("");
  return `
    ${sectionHead("OBJECTS / 物件绑定", "物件绑定", "每个 3D 物件有稳定 ID。这里把 ID 绑定到动作与内容；新增作品集后回来换一个“打开哪个作品集”即可，无需修改 3D 场景代码。")}
    <div class="notice"><strong>小提示：</strong>动作类型由点击系统在 <code>InteractionController.trigger()</code> 中解析。要增加新的动作类型，在配置里注册类型，并在该处添加一个处理器即可。</div>
    <div class="object-grid">${rows}</div>`;
}

function renderSoundTab() {
  const d = state.draft;
  const audio = d.audio || {};
  const lights = d.lights || {};
  const tracks = Array.isArray(audio.tracks) ? audio.tracks : [];
  const objectOptions = [{ value: "", label: "— 选择物件 —" }, ...OBJECT_DEFINITIONS.map((def) => ({
    value: def.id, label: `${state.draft.objects?.[def.id]?.label || def.label} (${def.id})`,
  }))];
  return `
    ${sectionHead("SOUND + LIGHT / 音频与灯光", "声音与灯光", "每条音轨独立控制素材、音量、循环、触发方式、间隔与淡入淡出。进入客厅会尝试自动播放背景音乐与白噪音；被浏览器拦截时访客会看到一次「开启声音」按钮。")}
    ${card("录音机总控", `
      <div class="form-grid">
        ${checkbox("进入首页时尝试自动播放环境音轨", "audio.autoplay", audio.autoplay !== false, "浏览器可能拦截自动播放；被拦截时会显示「开启声音」，不会强行播放。")}
        ${field("默认总音量（0–1）", "audio.masterVolume", audio.masterVolume ?? 0.62, { type: "number", numbered: true, min: 0, max: 1, step: 0.01 })}
      </div>
    `, { kicker: "PLAYBACK" })}
    ${card("声音轨道（可任意添加）", `
      <div class="channel-editor-list">
        ${tracks.map((c, i) => `<div class="channel-editor">
          <div class="channel-editor-head"><div><code>${esc(c.id || "")}</code><strong>${esc(c.label || "")}</strong><span class="channel-trigger-tag">${esc(audioTriggerLabel(c))}</span></div>
            <label class="toggle-inline"><input type="checkbox" data-bind="audio.tracks.${i}.enabled" ${c.enabled !== false ? "checked" : ""}><span>默认开启</span></label>
          </div>
          <div class="form-grid">
            ${field("显示名", `audio.tracks.${i}.label`, c.label)}
            ${field("音轨 ID（内部用，别重复）", `audio.tracks.${i}.id`, c.id)}
            ${field("说明", `audio.tracks.${i}.description`, c.description || "", { wide: true })}
            ${field("音频路径 / URL", `audio.tracks.${i}.src`, c.src || "", { wide: true, list: "asset-audio-list", placeholder: "assets/audio/bgm.wav", hint: "从「素材管理」上传音频后复制路径，或直接填这里的相对路径 / 外部 URL。" })}
            ${selectField("触发方式", `audio.tracks.${i}.trigger`, c.trigger || "manual", AUDIO_TRIGGER_OPTIONS, { rerender: true })}
            ${c.trigger === "object" ? selectField("触发物件", `audio.tracks.${i}.objectId`, c.objectId || "", objectOptions) : ""}
            ${field("音量（0–1）", `audio.tracks.${i}.volume`, c.volume ?? 0.4, { type: "number", numbered: true, min: 0, max: 1, step: 0.01 })}
            ${checkbox("循环播放（完整段后立即从头开始）", `audio.tracks.${i}.loop`, !!c.loop)}
            ${field("重复间隔（秒）", `audio.tracks.${i}.interval`, c.interval ?? 0, { type: "number", numbered: true, min: 0, max: 3600, step: 1, hint: "仅在不循环时有效：播完整段后等待这段时间再播。电视默认 30 秒。" })}
            ${field("淡入（秒）", `audio.tracks.${i}.fadeIn`, c.fadeIn ?? 0, { type: "number", numbered: true, min: 0, max: 30, step: 0.1 })}
            ${field("淡出（秒）", `audio.tracks.${i}.fadeOut`, c.fadeOut ?? 0, { type: "number", numbered: true, min: 0, max: 30, step: 0.1 })}
          </div>
          ${textareaField("播放时立即关闭的其他音轨 ID（一行一个，可空）", `audio.tracks.${i}.stopOnPlay`, c.stopOnPlay || [], "lines", { rows: 2, hint: "例如填 tv：本条音轨响起时，立即停止电视声音并取消它等待中的重播。" })}
          ${smallButton("删除这条音轨", "delete-track", `data-index="${i}"`, "danger")}
        </div>`).join("")}
      </div>
      ${smallButton("＋ 添加一条音轨", "add-track", "", "primary")}
      ${assetDatalist("asset-audio-list", "audio")}
      <p class="field-hint" style="margin-top:12px">触发方式说明：<code>enter</code> = 进入首页的背景 / 环境轨；<code>tv / window / computer</code> = 点击对应物件时；<code>object</code> = 任意选定物件；<code>manual</code> = 声音面板里手动播放。自定义音轨放在 <code>assets/audio/custom/</code>，或在素材管理上传。</p>
    `, { kicker: "TRACKS" })}
    ${card("台灯默认值", `
      <div class="form-grid">
        ${checkbox("进入时台灯亮着", "lights.lampDefaultOn", lights.lampDefaultOn !== false)}
        ${field("默认亮度（0–1.5）", "lights.lampDefaultBrightness", lights.lampDefaultBrightness ?? 0.82, { type: "number", numbered: true, min: 0, max: 1.5, step: 0.01, hint: "访客仍可在台灯面板里调节，或关掉它。" })}
      </div>
    `, { kicker: "LAMP" })}`;
}

function renderAppearanceTab() {
  const d = state.draft;
  const palette = d.model?.palette || {};
  const paletteLabels = [
    ["wall", "墙面"], ["floor", "地板"], ["wood", "家具木色"], ["woodDark", "深色木"], ["sofa", "沙发"],
    ["sofaLight", "沙发坐垫"], ["cushion", "靠枕"], ["accent", "中国红"], ["gold", "黄铜 / 金色"],
    ["curtain", "窗帘"], ["lampShade", "灯罩"], ["city", "夜景底色"],
  ];
  return `
    ${sectionHead("LOOK / 外观与模型", "外观与模型", "改配色，切换程序化模型或 GLB 模型。多数外观改动会在保存后客厅刷新时生效。")}
    ${card("展示开关", `
      <div class="form-grid">
        ${checkbox("VHS 颗粒、扫描线与时间码", "ui.vhs", d.ui?.vhs !== false)}
        ${checkbox("擦过的窗雾会缓慢再起雾", "ui.fogRefog", d.ui?.fogRefog !== false)}
      </div>
    `, { kicker: "UI OPTIONS" })}
    ${card("配色", `
      <div class="palette-grid">
        ${paletteLabels.map(([key, label]) => `<label class="color-field"><span>${esc(label)}</span><input type="color" data-bind="model.palette.${key}" value="${esc(palette[key] || "#888888")}"><code data-color-mirror="model.palette.${key}">${esc(palette[key] || "")}</code></label>`).join("")}
      </div>
      <p class="field-hint">在 3D 场景中这些值会与木纹 / 织物程序纹理相乘。改色后保存，再打开客厅即可看到。</p>
    `, { kicker: "PALETTE" })}
    ${card("模型来源", `
      <div class="form-grid">
        ${selectField("房间模型", "model.source", d.model?.source || "procedural", [{ value: "procedural", label: "程序化建模（默认，稳定）" }, { value: "glb", label: "GLB 文件替换" }], { rerender: true, hint: "GLB 加载失败会自动回退到程序化客厅。" })}
        ${field("GLB 文件地址", "model.glbUrl", d.model?.glbUrl || "", { wide: true, placeholder: "models/living-room.glb", hint: "节点名需使用 OBJ_<物件ID>（如 OBJ_computer）。镜头预设仍沿用 config/scene.js 的坐标；官方 .blend 导出的 GLB 会对齐。" })}
      </div>
      <div class="notice"><strong>替换材料 / 模型：</strong>在 <code>src/scene/</code> 中改程序化材质，或把 GLB 放进项目根目录，在 <code>model.glbUrl</code> 里填入路径并把“模型来源”设为 GLB。再把 <code>.blend</code> 工程放进 <code>blender/</code> 即可保留可编辑源文件。</div>
    `, { kicker: "MODEL" })}
    <div class="notice"><strong>进阶：</strong>调色板只覆盖程序化房间的核心颜色。更细的材质（贴图、粗糙度、发光）与程序化家具都在 <code>src/scene/RoomBuilder.js</code> 与 <code>textures.js</code> 中，模块化清晰。</div>`;
}

function renderBackupTab() {
  const d = state.draft;
  const size = new Blob([JSON.stringify(d)]).size;
  return `
    ${sectionHead("BACKUP / 备份与重置", "备份与重置", "内容保存在服务器的 data/content.json。把内容导出成 JSON，可以手动备份或迁移到另一台服务器。")}
    ${card("导入 / 导出", `
      <div class="button-row">
        <button type="button" class="button button--primary" data-act="export-json">下载 JSON 备份</button>
        <button type="button" class="button button--ghost" data-act="import-json">导入 JSON…</button>
        <button type="button" class="button button--ghost" data-act="copy-json">复制到剪贴板</button>
      </div>
      <p class="field-hint">当前内容约 <b>${(size / 1024).toFixed(1)} KB</b>。单次保存请求上限约 12MB；大量原图建议改填图片 URL 或接入对象存储。上传图片时客户端会先压到最长边 1500–1600px。</p>
      <p class="field-hint">导入会直接更新服务器内容并让客厅刷新，请先下载当前备份。</p>
    `, { kicker: "JSON" })}
    ${card("恢复默认内容", `
      <p class="muted-copy">恢复到默认示例内容。这会覆盖服务器上的全部自定义内容（留言箱不受影响）。</p>
      <button type="button" class="button button--danger" data-act="reset-content">恢复默认 Demo 内容</button>
    `, { kicker: "DANGER ZONE" })}
    <div class="notice"><strong>服务器数据：</strong>内容在 <code>data/content.json</code>，密码哈希在 <code>data/admin.json</code>，留言在 <code>data/messages.json</code>。请备份 <code>data/</code> 目录（包含会话密钥 <code>.session-secret</code>，不要发给别人）。</div>`;
}

function formatMessageTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "";
  return date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function renderMessagesTab() {
  const list = state.messages || [];
  const cards = list.map((m) => `
    <article class="message-card ${m.read ? "" : "is-unread"}" data-message-id="${esc(m.id)}">
      <div class="message-meta">
        <div class="message-from"><span class="message-dot" aria-hidden="true"></span><strong>${esc(m.name || "匿名访客")}</strong>${m.read ? "" : "<em>未读</em>"}</div>
        <time datetime="${esc(m.createdAt || "")}">${esc(formatMessageTime(m.createdAt))}</time>
      </div>
      ${m.contact ? `<p class="message-contact">联系方式：${esc(m.contact)}</p>` : ""}
      <p class="message-text">${esc(m.message || "")}</p>
      <div class="row-tools">
        ${smallButton(m.read ? "标为未读" : "标为已读", "toggle-message", `data-id="${esc(m.id)}"`)}
        ${smallButton("删除这条留言", "delete-message", `data-id="${esc(m.id)}"`, "danger")}
      </div>
    </article>`).join("");
  return `
    ${sectionHead("PRIVATE INBOX / 私有留言", "留言箱", "只有已登录的你才会看到这一页。访客从客厅的“留言”入口提交；留言内容只存在服务器 data/messages.json，公众页面和 API 都没有读取入口。")}
    <div class="inbox-toolbar">
      <div class="inbox-summary"><strong>${state.unread || 0}</strong><span>条未读 · 共 ${state.messagesTotal || 0} 条留言</span></div>
      <div class="card-actions">
        ${smallButton("刷新留言", "refresh-messages")}
        ${smallButton("全部标为已读", "mark-all-read")}
      </div>
    </div>
    ${state.messagesError ? `<div class="notice notice--warn">${esc(state.messagesError)}</div>` : ""}
    ${list.length ? `<div class="message-list">${cards}</div>` : `<div class="empty-editor"><strong>还没有人留言</strong><p>把客厅的链接发给别人后，点击右上角“留言”就能写给你。留言只有你能在这里看到。</p></div>`}
    <p class="field-hint">后台每 25 秒自动检查一次；也可以手动刷新。留言已做转义；不要点击或轻信留言中发来的链接、二维码或转账请求。</p>`;
}

function renderAccountTab() {
  return `
    ${sectionHead("ACCOUNT / 账户与密码", "管理员密码", "这里只有你一个人。修改密码后，其他设备上旧的登录会立即失效；当前页面会自动换发新会话。")}
    ${card("修改管理员密码", `
      <form id="change-password-form" class="password-form" autocomplete="off">
        <div class="form-grid">
          <label class="field field--wide"><span class="field-label">当前密码</span><input id="current-password" type="password" autocomplete="current-password" required></label>
          <label class="field"><span class="field-label">新密码（至少 8 位）</span><input id="new-password" type="password" autocomplete="new-password" minlength="8" required></label>
          <label class="field"><span class="field-label">再输入一次新密码</span><input id="confirm-new-password" type="password" autocomplete="new-password" minlength="8" required></label>
        </div>
        <p class="form-error" id="password-error" role="alert"></p>
        <button type="submit" class="button button--primary">更新密码</button>
      </form>
    `, { kicker: "CHANGE PASSWORD", note: "服务端只保存 scrypt 加盐哈希，不保存密码明文。页面上不提供密码提示。" })}
    ${card("忘记密码时", `
      <p class="muted-copy">只有在运行服务器的电脑上执行 <code>node scripts/reset-admin-password.mjs</code> 才能重设管理员密码。重置后，所有旧的登录会话都会失效。网页上没有任何找回或提示入口。</p>
      <p class="field-hint">如果你把站点公开到互联网，请让站点运行在 HTTPS 后面，并在启动服务器时设置环境变量 <code>COOKIE_SECURE=1</code>，同时阅读 <code>docs/使用与部署.md</code> 的安全说明。</p>
    `, { kicker: "RECOVERY" })}
    ${card("谁能看到什么", `
      <div class="mini-list">
        <div><code>访客</code><span>能看到客厅、提交留言；不能读取留言、不能进入后台</span><b>公开</b></div>
        <div><code>管理员</code><span>只有输入正确密码的你会拿到 HttpOnly 会话 cookie</span><b>私人</b></div>
        <div><code>留言箱</code><span>只有通过管理员会话才能调用读取 / 标记 / 删除接口</span><b>私人</b></div>
        <div><code>data/</code><span>被服务器静态白名单排除，无法通过网址访问</span><b>私有</b></div>
      </div>
    `, { kicker: "VISIBILITY" })}`;
}

function formatBytes(size) {
  const n = Number(size) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function renderAssetsTab() {
  const assets = [...(state.assets || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const counts = { all: assets.length, image: 0, audio: 0, video: 0 };
  for (const asset of assets) counts[asset.type] = (counts[asset.type] || 0) + 1;
  const filter = state.assetFilter || "all";
  const visible = filter === "all" ? assets : assets.filter((a) => a.type === filter);
  const labels = { all: "全部", image: "图片", audio: "音频", video: "视频" };
  const filterButtons = ["all", "image", "audio", "video"].map((type) => `
    <button type="button" class="asset-filter ${filter === type ? "is-active" : ""}" data-act="filter-assets" data-type="${type}">
      ${labels[type]} <small>${counts[type] || 0}</small>
    </button>`).join("");
  const cards = visible.map((asset) => {
    const isMedia = asset.type === "audio" || asset.type === "video";
    const d = asset.defaults || {};
    const preview = asset.type === "image"
      ? `<img src="${esc(safeUrl(asset.path, { allowData: true }))}" alt="${esc(asset.title || asset.id)}" loading="lazy">`
      : asset.type === "audio"
        ? `<audio controls preload="metadata" data-preview-media src="${esc(asset.path)}"></audio>`
        : `<video controls playsinline preload="metadata" data-preview-media src="${esc(asset.path)}"></video>`;
    return `<article class="asset-card asset-card--${esc(asset.type)}" data-asset-id="${esc(asset.id)}">
      <div class="asset-preview">${preview}</div>
      <div class="asset-info">
        <div class="asset-title-row">
          <input type="text" class="asset-title-input" data-asset-title="${esc(asset.id)}" value="${esc(asset.title || "")}" maxlength="100" aria-label="素材标题">
          <span class="asset-type-badge">${esc(labels[asset.type] || asset.type)}</span>
        </div>
        <code class="asset-path">${esc(asset.path)}</code>
        <p class="asset-meta">${esc(asset.originalName || "")} · ${formatBytes(asset.size)}${asset.usage ? ` · 已引用 ${asset.usage} 处` : " · 尚未被引用"}</p>
        <div class="asset-actions">
          ${smallButton("↑ 上移", "move-asset", `data-id="${esc(asset.id)}" data-dir="-1" aria-label="上移素材"`)}
          ${smallButton("↓ 下移", "move-asset", `data-id="${esc(asset.id)}" data-dir="1" aria-label="下移素材"`)}
          ${smallButton("复制路径", "copy-asset-path", `data-path="${esc(asset.path)}"`)}
          ${smallButton("替换文件", "replace-asset", `data-id="${esc(asset.id)}" data-type="${esc(asset.type)}"`)}
          ${smallButton("删除", "delete-asset", `data-id="${esc(asset.id)}" data-title="${esc(asset.title || asset.id)}"`, "danger")}
        </div>
        ${isMedia ? `<div class="asset-playback-settings">
          <label class="asset-setting-range"><span>音量 <output>${Math.round(Number(d.volume ?? 0.8) * 100)}</output></span>
            <input type="range" data-asset-default="volume" data-id="${esc(asset.id)}" min="0" max="100" step="1" value="${Math.round(Number(d.volume ?? 0.8) * 100)}" aria-label="素材默认音量">
          </label>
          <label class="check-field check-field--compact"><input type="checkbox" data-asset-default="loop" data-id="${esc(asset.id)}" ${d.loop ? "checked" : ""}><span>循环</span></label>
          <label class="check-field check-field--compact"><input type="checkbox" data-asset-default="enabled" data-id="${esc(asset.id)}" ${d.enabled !== false ? "checked" : ""}><span>启用</span></label>
          <label class="asset-setting-number"><span>间隔（秒）</span><input type="number" data-asset-default="interval" data-id="${esc(asset.id)}" min="0" max="3600" step="1" value="${Number(d.interval ?? 0)}" aria-label="素材默认重复间隔"></label>
          <span class="field-hint">素材级默认值用于预览的音量 / 循环 / 默认关闭标记，也供新音轨参考；实际逐条播放以「音频与灯光」的音轨设置为准。</span>
        </div>` : ""}
      </div>
    </article>`;
  }).join("");
  return `
    ${sectionHead("ASSETS / 素材库", "素材管理", "图片、音频、视频统一上传、预览、替换、删除与排序。每个文件都有独立路径，可被内容、音轨、作品集视频或壁画直接引用。")}
    <div class="notice"><strong>支持格式：</strong>图片 JPG / PNG / WebP · 音频 MP3 / WAV / OGG · 视频 MP4 / WebM；单文件上限 100MB。替换会覆盖同一个独立路径，旧引用继续有效（扩展名需与原文件一致）。</div>
    ${card("上传与替换", `
      <div class="asset-upload-zone">
        <div><strong>把新的图片、声音或视频放进客厅</strong><p>可以一次选多个文件。图片在后台字段里上传时会自动压缩；这里的音频、视频会按原文件保存。</p></div>
        <div class="asset-upload-action">
          <button type="button" class="button button--primary" data-act="upload-assets">＋ 上传素材</button>
          <span id="asset-upload-status" class="asset-upload-status">${state.assetBusy ? "正在上传…" : ""}</span>
        </div>
      </div>
      <input type="file" id="asset-file-input" hidden multiple accept=".jpg,.jpeg,.png,.webp,.mp3,.wav,.ogg,.mp4,.webm,image/jpeg,image/png,image/webp,audio/mpeg,audio/wav,audio/ogg,video/mp4,video/webm">
    `, { kicker: "UPLOAD" })}
    ${card("素材列表", `
      <div class="asset-filter-row">${filterButtons}</div>
      ${state.assetsError ? `<p class="field-error">素材列表读取失败：${esc(state.assetsError)}</p>` : ""}
      ${state.assetsLoading ? `<p class="empty-state">正在读取素材…</p>` : visible.length ? `<div class="asset-list">${cards}</div>` : `<div class="empty-state"><strong>${filter === "all" ? "还没有素材" : `还没有${labels[filter] || ""}素材`}</strong><p>点上方「上传素材」放进第一份文件。默认的 5 条音轨与壁画贴图已经登记在素材库里。</p></div>`}
    `, { kicker: "LIBRARY" })}
  `;
}

const TAB_RENDERERS = {
  overview: renderOverview, messages: renderMessagesTab, profile: renderProfileTab, tv: renderTvTab, galleries: renderGalleriesTab,
  essays: renderEssaysTab, objects: renderObjectsTab, sound: renderSoundTab, assets: renderAssetsTab, appearance: renderAppearanceTab, backup: renderBackupTab,
  account: renderAccountTab,
};

function applyAssetPreviewSettings() {
  if (state.tab !== "assets") return;
  for (const card of document.querySelectorAll(".asset-card")) {
    const asset = state.assets.find((a) => a.id === card.dataset.assetId);
    const media = card.querySelector("[data-preview-media]");
    if (!asset || !media) continue;
    const defaults = asset.defaults || {};
    try {
      media.volume = Math.max(0, Math.min(1, Number(defaults.volume ?? 0.8)));
      media.loop = !!defaults.loop;
    } catch { /* some browsers disallow setting volume before metadata; harmless */ }
    card.classList.toggle("is-disabled", defaults.enabled === false);
  }
}

function renderTab() {
  ensureObjectEntries();
  renderNav();
  const fn = TAB_RENDERERS[state.tab] || renderOverview;
  const main = $("#admin-main");
  const scroll = main.scrollTop;
  main.innerHTML = fn();
  applyAssetPreviewSettings();
  $("#admin-main").scrollTop = state.tab === "galleries" || state.tab === "essays" ? 0 : scroll;
}

function renderAll() {
  renderNav();
  renderTab();
  updateSaveState(state.dirty ? "有未保存的更改" : "已保存 · 同步中", state.dirty ? "dirty" : "");
}

// ---------- editing events ----------
function bindEditing() {
  const main = $("#admin-main");
  const applyEdit = (el) => {
    if (!el.dataset?.bind) return;
    const path = el.dataset.bind;
    let value;
    if (el.type === "checkbox") value = el.checked;
    else if (el.dataset.array) value = arraysFrom(el.value, el.dataset.array);
    else if (el.dataset.number === "true" || el.type === "number") value = Number(el.value);
    else value = el.value;
    setPath(state.draft, path, value);
    if (el.dataset.previewPath) {
      const img = el.closest(".image-field")?.querySelector(".image-preview img");
      const prev = el.closest(".image-field")?.querySelector(".image-preview");
      if (prev) {
        const src = safeUrl(value, { allowData: true });
        if (img) img.src = src;
        if (!img && src) {
          prev.classList.remove("is-empty");
          prev.innerHTML = `<img src="${esc(src)}" alt="图片预览">`;
        } else if (img && !src) {
          prev.classList.add("is-empty");
          prev.innerHTML = "<span>暂无图片</span>";
        }
      }
    }
    const mirror = document.querySelector(`[data-mirror="${CSS.escape(path)}"]`);
    if (mirror) mirror.textContent = value;
    const cout = document.querySelector(`[data-color-mirror="${CSS.escape(path)}"]`);
    if (cout) cout.textContent = value;
    markDirty();
  };
  main.addEventListener("input", (e) => applyEdit(e.target));
  main.addEventListener("change", (e) => {
    applyEdit(e.target);
    if (e.target.dataset?.rerender === "true") {
      // Structural/select changes that affect what fields are shown.
      state.tab = state.tab; // keep
      renderTab();
    }
  });
  main.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    e.preventDefault();
    try {
      await handleAction(btn);
    } catch (error) {
      console.error(error);
      toast("操作失败：" + (error.message || error), 4500);
    }
  });
  $("#admin-nav").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (!btn) return;
    state.tab = btn.dataset.tab;
    sessionStorage.setItem("millennium-room.admin.tab", state.tab);
    renderTab();
    if (state.tab === "messages") loadMessages({ silent: true }).catch(() => {});
    if (state.tab === "assets") loadAssets({ silent: true, rerender: true }).catch(() => {});
    $("#admin-main").focus({ preventScroll: true });
  });
}

function photoForPath(path) {
  const match = /^galleries\.(\d+)\.photos\.(\d+)\./.exec(path);
  if (!match) return null;
  return { gallery: state.draft.galleries[Number(match[1])], photo: state.draft.galleries[Number(match[1])]?.photos?.[Number(match[2])] };
}

async function moveAsset(id, dir) {
  if (!dir) return;
  const sorted = [...state.assets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const filter = state.assetFilter;
  const group = filter === "all" ? sorted : sorted.filter((a) => a.type === filter);
  const i = group.findIndex((a) => a.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= group.length) return;
  [group[i], group[j]] = [group[j], group[i]];
  let ordered;
  if (filter === "all") ordered = group;
  else {
    let gi = 0;
    ordered = sorted.map((a) => (a.type === filter ? group[gi++] : a));
  }
  try {
    const data = await api("/api/assets/reorder", { method: "PATCH", body: { ids: ordered.map((a) => a.id) } });
    state.assets = Array.isArray(data.items) ? data.items : state.assets;
    renderTab();
  } catch (error) {
    if (error.status !== 401) toast("排序失败：" + error.message, 4000);
  }
}

async function handleAction(btn) {
  const act = btn.dataset.act;
  if (!act) return;
  if (act === "pick-image") {
    const file = await pickFile(".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp");
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type) && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
      throw new Error("只支持 JPG、PNG、WebP 图片。");
    }
    btn.disabled = true;
    btn.textContent = "处理中…";
    try {
      const res = await compressImage(file, Number(btn.dataset.max) || 1600, 0.82);
      const blob = dataUrlToBlob(res.dataUrl);
      const uploadName = (file.name || "image").replace(/\.[^.]+$/, "") + ".jpg";
      const asset = await uploadAssetFile(new File([blob], uploadName, { type: blob.type || "image/jpeg" }));
      if (!asset?.path) throw new Error("素材上传成功但没有返回路径");
      setPath(state.draft, btn.dataset.path, asset.path);
      if (btn.dataset.dimsPath && res.width) {
        setPath(state.draft, btn.dataset.dimsPath + ".width", res.width);
        setPath(state.draft, btn.dataset.dimsPath + ".height", res.height);
      }
      markDirty();
      renderTab();
      toast(`图片已压缩到 ${res.width || "?"} × ${res.height || "?"} 并存入素材库：${asset.path}。记得点“保存并同步”。`, 4200);
    } finally {
      btn.disabled = false;
    }
    return;
  }

  // private inbox
  if (act === "goto-messages") {
    state.tab = "messages";
    sessionStorage.setItem("millennium-room.admin.tab", "messages");
    renderTab();
    loadMessages({ silent: true }).catch(() => {});
    return;
  }
  if (act === "refresh-messages") {
    try { await loadMessages(); toast("留言已刷新。"); }
    catch (error) { if (error.status !== 401) toast("刷新失败：" + error.message, 4000); }
    return;
  }
  if (act === "mark-all-read") {
    try {
      await api("/api/messages/read-all", { method: "POST" });
      await loadMessages({ silent: true });
      toast("全部留言已标为已读。");
    } catch (error) { if (error.status !== 401) toast("操作失败：" + error.message, 4000); }
    return;
  }
  if (act === "toggle-message") {
    const message = state.messages.find((m) => m.id === btn.dataset.id);
    if (!message) return;
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}`, { method: "PATCH", body: { read: !message.read } });
      await loadMessages({ silent: true });
    } catch (error) { if (error.status !== 401) toast("操作失败：" + error.message, 4000); }
    return;
  }
  if (act === "delete-message") {
    if (!confirm("删除这条留言？删除后无法恢复。")) return;
    try {
      await api(`/api/messages/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE" });
      await loadMessages({ silent: true });
      toast("留言已删除。");
    } catch (error) { if (error.status !== 401) toast("删除失败：" + error.message, 4000); }
    return;
  }

  // asset library
  if (act === "filter-assets") {
    state.assetFilter = ["all", "image", "audio", "video"].includes(btn.dataset.type) ? btn.dataset.type : "all";
    renderTab();
    return;
  }
  if (act === "upload-assets") {
    const input = $("#asset-file-input");
    if (!input) return;
    input.dataset.mode = "new";
    delete input.dataset.replaceId;
    input.multiple = true;
    input.accept = ".jpg,.jpeg,.png,.webp,.mp3,.wav,.ogg,.mp4,.webm,image/jpeg,image/png,image/webp,audio/mpeg,audio/wav,audio/ogg,video/mp4,video/webm";
    input.value = "";
    input.click();
    return;
  }
  if (act === "replace-asset") {
    const input = $("#asset-file-input");
    if (!input) return;
    const types = {
      image: ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp",
      audio: ".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg",
      video: ".mp4,.webm,video/mp4,video/webm",
    };
    input.dataset.mode = "replace";
    input.dataset.replaceId = btn.dataset.id || "";
    input.multiple = false;
    input.accept = types[btn.dataset.type] || types.image;
    input.value = "";
    input.click();
    return;
  }
  if (act === "copy-asset-path") {
    try {
      await navigator.clipboard.writeText(btn.dataset.path || "");
      toast("素材路径已复制，可以粘贴到音频 / 视频 / 图片字段。");
    } catch {
      toast("复制失败，请手动选择路径。");
    }
    return;
  }
  if (act === "move-asset") {
    await moveAsset(btn.dataset.id, Number(btn.dataset.dir) || 0);
    return;
  }
  if (act === "delete-asset") {
    const asset = state.assets.find((a) => a.id === btn.dataset.id);
    const title = btn.dataset.title || asset?.title || "这份素材";
    if (!confirm(`删除「${title}」？${asset?.usage ? `当前内容里有 ${asset.usage} 处引用，删除后那些图片 / 视频 / 音轨会显示为空或无法播放。` : "删除后无法恢复。"}\n\n确定删除文件与素材记录？`)) return;
    try {
      await api(`/api/assets/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE" });
      await loadAssets({ silent: true, rerender: false });
      renderTab();
      toast("素材已删除。");
    } catch (error) {
      if (error.status !== 401) toast("删除失败：" + error.message, 4500);
    }
    return;
  }

  // profile
  if (act === "add-fact") { (state.draft.profile.facts ||= []).push({ label: "新标签", value: "新内容" }); }
  else if (act === "delete-fact") { state.draft.profile.facts.splice(Number(btn.dataset.index), 1); }
  else if (act === "add-link") { (state.draft.profile.links ||= []).push({ label: "新链接", url: "" }); }
  else if (act === "delete-link") { state.draft.profile.links.splice(Number(btn.dataset.index), 1); }

  // tv images
  else if (act === "add-tv-image") { (state.draft.tv.images ||= []).push(""); }
  else if (act === "delete-tv-image") { state.draft.tv.images.splice(Number(btn.dataset.index), 1); }
  else if (act === "add-tv-video") {
    (state.draft.tv.videos ||= []).push({
      id: uid("film"), kicker: "VIDEO WORK", title: "未命名影像", meta: "", src: "", poster: "",
      description: "", volume: 0.9, loop: false, stills: [],
    });
  } else if (act === "delete-tv-video") {
    if (!confirm("删除这部影像作品及其剧照设置？")) return;
    state.draft.tv.videos.splice(Number(btn.dataset.index), 1);
  } else if (act === "move-tv-video") {
    moveArrayIndex(state.draft.tv.videos, Number(btn.dataset.index), Number(btn.dataset.dir));
  } else if (act === "add-tv-video-still") {
    const video = state.draft.tv.videos[Number(btn.dataset.videoIndex)];
    if (video) (video.stills ||= []).push({ src: "", caption: "" });
  } else if (act === "delete-tv-video-still") {
    const video = state.draft.tv.videos[Number(btn.dataset.videoIndex)];
    if (video) video.stills.splice(Number(btn.dataset.index), 1);
  } else if (act === "move-tv-video-still") {
    const video = state.draft.tv.videos[Number(btn.dataset.videoIndex)];
    if (video) moveArrayIndex(video.stills, Number(btn.dataset.index), Number(btn.dataset.dir));
  }

  // galleries
  else if (act === "select-gallery") { state.selectedGalleryId = btn.dataset.id; ensureSelection(); renderTab(); return; }
  else if (act === "add-gallery") {
    const id = uid("series");
    state.draft.galleries.push({
      id, title: "未命名作品集", subtitle: "PHOTO SERIES", description: "写一段这组照片的来由。", display: "grid",
      video: { src: "", poster: "", caption: "" },
      photos: [{ id: uid("photo"), title: "未命名照片", date: "1999.12.31", place: "", caption: "", src: "", width: 1600, height: 1067 }],
    });
    state.selectedGalleryId = id;
    ensureSelection();
  } else if (act === "delete-gallery") {
    if (!confirm("删除整组作品集？物件绑定不会自动删除，但会显示“空的书签”。")) return;
    state.draft.galleries = state.draft.galleries.filter((g) => g.id !== btn.dataset.id);
    ensureSelection();
  } else if (act === "move-gallery") {
    moveInArray(state.draft.galleries, (g) => g.id === btn.dataset.id, Number(btn.dataset.dir));
  } else if (act === "add-photo") {
    const g = state.selectedGallery;
    if (g) (g.photos ||= []).push({ id: uid("photo"), title: "未命名照片", date: "", place: "", caption: "", src: "", width: 1600, height: 1067 });
  } else if (act === "delete-photo") {
    const g = state.draft.galleries.find((x) => x.id === btn.dataset.id);
    if (g) g.photos.splice(Number(btn.dataset.index), 1);
  } else if (act === "move-photo") {
    const g = state.draft.galleries.find((x) => x.id === btn.dataset.id);
    if (g) moveArrayIndex(g.photos, Number(btn.dataset.index), Number(btn.dataset.dir));
  }

  // essays
  else if (act === "add-essay") {
    (state.draft.essays.items ||= []).push({ id: uid("essay"), title: "未命名随笔", date: "", place: "", excerpt: "", body: [""] });
  } else if (act === "delete-essay") { state.draft.essays.items.splice(Number(btn.dataset.index), 1); }
  else if (act === "move-essay") { moveArrayIndex(state.draft.essays.items, Number(btn.dataset.index), Number(btn.dataset.dir)); }

  // audio
  else if (act === "add-track") {
    (state.draft.audio.tracks ||= []).push({
      id: uid("track"), label: "自定义音轨", description: "在声音面板里手动播放，或改成点击物件触发",
      src: "", trigger: "manual", objectId: "", enabled: true, volume: 0.4,
      loop: false, interval: 0, fadeIn: 0.2, fadeOut: 0.3,
    });
  } else if (act === "delete-track") { state.draft.audio.tracks.splice(Number(btn.dataset.index), 1); }

  // backup
  else if (act === "export-json") {
    downloadText("millennium-room-content.json", exportContent(state.draft));
    toast("已下载 JSON 备份。");
    return;
  } else if (act === "import-json") {
    $("#admin-import-file").click();
    return;
  } else if (act === "copy-json") {
    await navigator.clipboard.writeText(exportContent(state.draft));
    toast("内容 JSON 已复制到剪贴板。");
    return;
  } else if (act === "reset-content") {
    if (!confirm("恢复默认 Demo 内容？服务器上的全部自定义内容会被覆盖（留言不受影响）。")) return;
    state.draft = clone(DEFAULT_CONTENT);
    ensureObjectEntries();
    ensureSelection();
    state.dirty = true;
    renderTab();
    markDirty();
    await saveDraft();
    if (!state.dirty) toast("已恢复默认 Demo 内容并同步到服务器。");
    return;
  } else {
    return;
  }
  markDirty();
  ensureSelection();
  renderTab();
}

function moveInArray(arr, predicate, dir) {
  const i = arr.findIndex(predicate);
  if (i < 0) return;
  moveArrayIndex(arr, i, dir);
}
function moveArrayIndex(arr, i, dir) {
  const j = i + dir;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

// ---------- save / auth / init ----------
async function saveDraft() {
  if (!state.unlocked || !state.draft) return;
  try {
    const size = new Blob([JSON.stringify(state.draft)]).size;
    if (size > 11.5 * 1024 * 1024) {
      toast("内容超过约 11.5 MB。服务器单次保存上限为 12 MB；请减少/压缩图片，或改用图片 URL / 对象存储。", 6500);
      return;
    }
    updateSaveState("正在保存…", "");
    await saveRemoteContent(state.draft, { notifyLocal: true });
    state.savedJson = JSON.stringify(state.draft);
    state.dirty = false;
    updateOverviewStatus();
    updateSaveState("已保存 · 所有客厅已同步", "saved");
    toast("已保存到服务器。所有打开的客厅页面会通过服务器自动刷新。", 3200);
  } catch (error) {
    if (error.status === 401) { toast("登录已过期，请重新输入密码后再保存。", 5000); return; }
    console.error(error);
    updateSaveState("保存失败，请查看提示", "error");
    toast("保存失败：" + (error.status === 413 ? "内容超过服务器 12MB 的大小限制。" : error.message), 6000);
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const pass = $("#login-pass");
  const button = $("#login-form button[type=submit]");
  const err = $("#login-error");
  if (err) err.textContent = "";
  button.disabled = true; button.textContent = "正在核对…";
  try {
    await api("/api/auth/login", { method: "POST", body: { password: pass.value }, handleAuth: false });
    pass.value = "";
    await enterApp();
  } catch (error) {
    if (err) err.textContent = error.message;
    pass.select();
  } finally {
    button.disabled = false; button.textContent = "进入";
  }
}

async function handleSetupSubmit(event) {
  event.preventDefault();
  const pass = $("#setup-pass");
  const confirm = $("#setup-confirm");
  const err = $("#setup-error");
  const button = $("#setup-form button[type=submit]");
  if (err) err.textContent = "";
  if (pass.value.length < 8) { if (err) err.textContent = "密码至少需要 8 位。"; pass.focus(); return; }
  if (pass.value !== confirm.value) { if (err) err.textContent = "两次输入的密码不一致。"; confirm.focus(); return; }
  button.disabled = true; button.textContent = "正在设置…";
  try {
    await api("/api/auth/setup", { method: "POST", body: { password: pass.value }, handleAuth: false });
    pass.value = ""; confirm.value = "";
    await enterApp();
  } catch (error) {
    if (err) err.textContent = error.message;
  } finally {
    button.disabled = false; button.textContent = "设置密码并进入";
  }
}

async function handleChangePassword(event) {
  event.preventDefault();
  const current = $("#current-password"); const next = $("#new-password"); const confirm = $("#confirm-new-password");
  const err = $("#password-error"); const button = $("#change-password-form button[type=submit]");
  if (!current || !next || !confirm) return;
  if (err) err.textContent = "";
  if (next.value.length < 8) { if (err) err.textContent = "新密码至少需要 8 位。"; next.focus(); return; }
  if (next.value !== confirm.value) { if (err) err.textContent = "两次输入的新密码不一致。"; confirm.focus(); return; }
  button.disabled = true; button.textContent = "正在更新…";
  try {
    await api("/api/auth/change-password", { method: "POST", body: { currentPassword: current.value, newPassword: next.value } });
    current.value = ""; next.value = ""; confirm.value = "";
    toast("管理员密码已更新。其他旧会话全部失效，这个页面已换发新会话。", 4800);
  } catch (error) {
    if (error.status !== 401 && err) err.textContent = error.message;
  } finally {
    button.disabled = false; button.textContent = "更新密码";
  }
}

async function handleLogout() {
  if (state.unlocked && isDirty() && !confirm("还有未保存的修改，确定退出登录？")) return;
  stopMessagePolling();
  try { await api("/api/auth/logout", { method: "POST", handleAuth: false }); } catch { /* still log out locally */ }
  state.unlocked = false; state.draft = null; state.dirty = false;
  state.messages = []; state.unread = 0; state.messagesTotal = 0;
  state.assets = []; state.assetFilter = "all"; state.assetBusy = false;
  showLogin();
}

function bindChrome() {
  $("#login-form").addEventListener("submit", handleLoginSubmit);
  $("#setup-form").addEventListener("submit", handleSetupSubmit);
  $("#btn-logout").addEventListener("click", handleLogout);
  $("#btn-save").addEventListener("click", saveDraft);
  $("#btn-discard").addEventListener("click", async () => {
    if (!isDirty()) return;
    if (!confirm("放弃尚未保存的修改，回到服务器上次保存的内容？")) return;
    try {
      state.draft = await fetchRemoteContent();
      ensureObjectEntries();
      state.savedJson = JSON.stringify(state.draft);
      state.dirty = false;
      ensureSelection();
      renderTab();
      updateSaveState("已撤销未保存的更改", "");
      updateOverviewStatus();
      toast("已撤销未保存的更改。");
    } catch (error) {
      if (error.status !== 401) toast("读取服务器内容失败：" + error.message, 4500);
    }
  });
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (state.unlocked) saveDraft();
    }
  });
  window.addEventListener("beforeunload", (e) => {
    if (state.unlocked && isDirty()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  $("#admin-import-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.galleries) || !parsed.objects) {
        throw new Error("JSON 里缺少 galleries 或 objects");
      }
      state.draft = mergeWithDefaults(parsed);
      ensureObjectEntries();
      ensureSelection();
      state.dirty = true;
      renderTab();
      markDirty();
      await saveDraft();
      if (!state.dirty) toast("已导入内容并保存到服务器，所有客厅会同步刷新。", 4000);
    } catch (error) {
      toast("导入失败：" + error.message, 5000);
    }
  });
  document.addEventListener("change", async (event) => {
    const target = event.target;
    if (!target) return;
    if (target.id === "asset-file-input") {
      let files = [...(target.files || [])];
      const mode = target.dataset.mode || "new";
      const replaceId = target.dataset.replaceId || "";
      if (mode === "replace") files = files.slice(0, 1);
      if (!files.length) return;
      state.assetBusy = true;
      const status = $("#asset-upload-status");
      if (status) status.textContent = `正在上传 ${files.length} 个文件…`;
      const errors = [];
      let ok = 0;
      for (const file of files) {
        try { await uploadAssetFile(file, { replaceId: mode === "replace" ? replaceId : "" }); ok += 1; }
        catch (error) { errors.push(`${file.name}：${error.message}`); }
      }
      state.assetBusy = false;
      await loadAssets({ silent: true, rerender: false });
      if (state.tab === "assets") renderTab();
      if (errors.length) toast(`已上传 ${ok} 个，失败 ${errors.length} 个：${errors[0]}`, 6500);
      else if (mode === "replace") toast("素材文件已替换，独立路径保持不变，所有引用继续有效。", 3800);
      else toast(`已上传 ${ok} 个素材。可以从素材列表复制路径，填进内容或音轨。`, 4000);
      return;
    }
    if (target.dataset?.assetTitle) {
      const title = target.value.trim();
      if (!title) { toast("素材标题不能为空。", 3500); return; }
      try {
        const data = await api(`/api/assets/${encodeURIComponent(target.dataset.assetTitle)}`, { method: "PATCH", body: { title } });
        if (Array.isArray(data.assets)) state.assets = data.assets;
        toast("素材标题已更新。");
      } catch (error) { if (error.status !== 401) toast("修改标题失败：" + error.message, 4500); }
      return;
    }
    if (target.dataset?.assetDefault) {
      const id = target.dataset.id;
      const asset = state.assets.find((a) => a.id === id);
      if (!asset) return;
      const key = target.dataset.assetDefault;
      const value = key === "volume" ? Number(target.value) / 100 : (key === "loop" || key === "enabled") ? target.checked : Math.max(0, Number(target.value) || 0);
      try {
        const data = await api(`/api/assets/${encodeURIComponent(id)}`, { method: "PATCH", body: { defaults: { [key]: value } } });
        if (Array.isArray(data.assets)) state.assets = data.assets;
        applyAssetPreviewSettings();
        toast("素材默认设置已保存。", 2600);
      } catch (error) { if (error.status !== 401) toast("保存素材设置失败：" + error.message, 4500); }
    }
  });
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target?.dataset?.assetDefault === "volume") {
      const out = target.closest(".asset-setting-range")?.querySelector("output");
      if (out) out.textContent = target.value;
    }
  });
  document.addEventListener("submit", (event) => {
    if (event.target?.id === "change-password-form") handleChangePassword(event);
  });
}

(async function init() {
  bindChrome();
  bindEditing();
  hideAuthPanels();
  $("#auth-loading").hidden = false;
  try {
    const status = await api("/api/auth/status", { handleAuth: false });
    state.authInitialized = !!status.initialized;
    state.authSetupAllowed = !!status.setupAllowed;
    if (status.authenticated) await enterApp();
    else if (!status.initialized) {
      if (status.setupAllowed) showSetup(); else showBlocked();
    } else showLogin();
  } catch (error) {
    console.error(error);
    showNetworkError(error);
  }
})();
