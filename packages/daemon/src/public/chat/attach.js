function hideAttach() {
  document.getElementById("attach-pop").hidden = true;
  document.getElementById("attach-sheet").hidden = true;
  state.attachSheet = null;
}
function attachPrefix(att) {
  if (
    att.image ||
    /^image\//i.test(att.mime || "") ||
    /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i.test(att.title || "")
  ) {
    return "Image";
  }
  if (att.kind === "skill") return "Skill";
  if (att.kind === "agent") return "Agent";
  if (att.kind === "git") return "Git";
  if (att.kind === "conv") return "Chat";
  if (att.kind === "rules") return "Rules";
  if (att.kind === "term") return "Bash";
  if (att.kind === "dir" || att.kind === "tree") return "Dir";
  return "File";
}
function nextAttachToken(prefix) {
  let max = 0;
  const re = new RegExp("^\\[" + prefix + " #(\\d+)\\]$");
  state.attachments.forEach((att) => {
    const hit = String(att.token || "").match(re);
    if (hit) max = Math.max(max, Number(hit[1]));
  });
  return "[" + prefix + " #" + (max + 1) + "]";
}
function insertAttachToken(token) {
  const draft = document.getElementById("draft");
  if (!draft || !token) return;
  if (draft.value.indexOf(token) !== -1) {
    draft.focus();
    return;
  }
  insertDraft(token + " ");
}
function isPreviewUrl(src) {
  return /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(
    String(src || "").trim(),
  );
}
function previewAttr(src) {
  if (!isPreviewUrl(src)) return "";
  return ' data-preview="' + escapeHtml(src) + '"';
}
function previewThumb(src) {
  if (!isPreviewUrl(src)) return "";
  return (
    '<img class="attach-thumb" alt="" src="' + escapeHtml(src) + '">'
  );
}
function wireAttachment(att) {
  const row = {
    token: att.token,
    title: att.title,
    body: att.body || "",
  };
  if (isPreviewUrl(att.preview)) row.preview = att.preview;
  return row;
}
function renderAttachChips() {
  const root = document.getElementById("attach-chips");
  root.hidden = !state.attachments.length;
  root.innerHTML = state.attachments
    .map(
      (att) =>
        '<span class="attach-chip' +
        (isPreviewUrl(att.preview) ? " has-preview" : "") +
        '"' +
        previewAttr(att.preview) +
        ">" +
        previewThumb(att.preview) +
        '<button type="button" class="attach-chip-name" data-chip-insert="' +
        escapeHtml(att.id) +
        '" title="' +
        escapeHtml(t("insert", { name: att.token })) +
        '">' +
        escapeHtml(att.title) +
        '</button><button type="button" class="attach-chip-x" data-chip="' +
        escapeHtml(att.id) +
        '" title="' +
        escapeHtml(t("remove")) +
        '" aria-label="' +
        escapeHtml(t("remove")) +
        '">×</button></span>',
    )
    .join("");
}
function addAttachment(att) {
  const item = {
    id: "a" + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
    kind: att.kind,
    title: att.title,
    body: att.body || "",
    image: Boolean(att.image),
    mime: att.mime || "",
    preview: isPreviewUrl(att.preview) ? att.preview : "",
    token: "",
  };
  item.token = nextAttachToken(attachPrefix(item));
  if (item.image && !String(item.body || "").trim()) {
    item.body = t("attach.imageBody", {
      name: item.title,
      type: item.mime || "image",
      size: att.size || 0,
      token: item.token,
    });
  }
  state.attachments.push(item);
  renderAttachChips();
  hideAttach();
  if (!att.skipInsert) insertAttachToken(item.token);
}
function clipboardFileName(file) {
  const mime = String((file && file.type) || "");
  const ext =
    mime === "image/jpeg"
      ? "jpg"
      : mime === "image/gif"
        ? "gif"
        : mime === "image/webp"
          ? "webp"
          : mime === "image/png"
            ? "png"
            : mime.indexOf("image/") === 0
              ? mime.slice(6).replace(/[^a-z0-9]+/gi, "") || "png"
              : "bin";
  return "clipboard." + ext;
}
function dtHasFiles(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  if (!types) return false;
  return Array.prototype.indexOf.call(types, "Files") >= 0;
}
function filesFromClipboard(event) {
  const dt = event.clipboardData;
  if (!dt) return [];
  const fromFiles = [...(dt.files || [])].filter(Boolean);
  if (fromFiles.length) return fromFiles;
  const out = [];
  [...(dt.items || [])].forEach((item) => {
    if (!item || item.kind !== "file") return;
    const file = item.getAsFile && item.getAsFile();
    if (file) out.push(file);
  });
  return out;
}
async function ingestFiles(list) {
  const files = [...(list || [])].filter((file) => file);
  for (const file of files) await ingestFile(file);
}
async function ingestFile(file) {
  const name = String(file.name || "").trim() || clipboardFileName(file);
  const image =
    /^image\//.test(file.type) ||
    /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i.test(name);
  const textish =
    /^text\/|^application\/(json|javascript|xml|toml|yaml)/.test(file.type) ||
    /\.(md|txt|json|js|ts|tsx|jsx|css|html|py|rs|go|toml|ya?ml|sh|c|h|cpp|java|rb|php|sql|svg)$/i.test(
      name,
    );
  if (image && !textish) {
    addAttachment({
      kind: "file",
      title: name,
      image: true,
      mime: file.type,
      size: file.size,
      preview: await imagePreviewUrl(file),
    });
    return;
  }
  if (!textish) {
    addAttachment({
      kind: "file",
      title: name,
      mime: file.type,
      size: file.size,
      body: t("attach.uploadNoPath", {
        name: name,
        type: file.type,
        size: file.size,
      }),
    });
    return;
  }
  if (file.size > 256000) {
    addAttachment({
      kind: "file",
      title: name,
      mime: file.type,
      image: image,
      size: file.size,
      body: t("attach.tooBig", { name: name }),
    });
    return;
  }
  const text = await file.text();
  addAttachment({
    kind: "file",
    title: name,
    mime: file.type,
    image: image,
    size: file.size,
    body:
      t("attach.uploadText", { name: name }) +
      "\n```\n" +
      text.slice(0, 48000) +
      "\n```",
  });
}
function composeSendBody(text) {
  const missing = state.attachments
    .map((att) => att.token)
    .filter((token) => token && text.indexOf(token) === -1);
  if (!missing.length) return text;
  const lead = missing.join(" ");
  return text ? lead + " " + text : lead;
}
function youAttachHtml(msg) {
  const atts = msg.attachments || [];
  if (!atts.length) return "";
  const images = atts.filter((att) => isPreviewUrl(att.preview));
  const imgs = images.length
    ? '<div class="msg-imgs">' +
      images
        .map((att) => {
          const src = att.preview;
          return (
            '<button type="button" class="msg-img" data-chip-insert-token="' +
            escapeHtml(att.token) +
            '" title="' +
            escapeHtml(t("insert", { name: att.token })) +
            '"><img alt="' +
            escapeHtml(att.title || att.token) +
            '" src="' +
            escapeHtml(src) +
            '"></button>'
          );
        })
        .join("") +
      "</div>"
    : "";
  const chips =
    '<div class="msg-atts">' +
    atts
      .map((att) => {
        const preview = att.preview || "";
        const showThumb = isPreviewUrl(preview) && !images.length;
        return (
          '<button type="button" class="attach-chip' +
          (showThumb ? " has-preview" : "") +
          '" data-chip-insert-token="' +
          escapeHtml(att.token) +
          '"' +
          previewAttr(preview) +
          ' title="' +
          escapeHtml(t("insert", { name: att.token })) +
          '">' +
          (showThumb ? previewThumb(preview) : "") +
          "<span>" +
          escapeHtml(att.title) +
          "</span></button>"
        );
      })
      .join("") +
    "</div>";
  return imgs + chips;
}
function formatYouBody(text, atts) {
  const previews = {};
  (atts || []).forEach((att) => {
    if (att && att.token && isPreviewUrl(att.preview)) {
      previews[att.token] = att.preview;
    }
  });
  return escapeHtml(text).replace(/\[([A-Za-z]+ #\d+)\]/g, (_m, inner) => {
    const token = "[" + inner + "]";
    const src = previews[token];
    const thumb = src
      ? '<img class="att-inline" alt="" src="' + escapeHtml(src) + '">'
      : "";
    return (
      '<code class="att-token' +
      (src ? " has-preview" : "") +
      '"' +
      previewAttr(src) +
      ">" +
      thumb +
      "[" +
      inner +
      "]</code>"
    );
  });
}
async function imagePreviewUrl(file) {
  const MAX = 360;
  const CAP = 100000;
  const raster = async (draw, w, h) => {
    if (!w || !h) return "";
    const scale = Math.min(1, MAX / Math.max(w, h));
    const dw = Math.max(1, Math.round(w * scale));
    const dh = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    draw(ctx, dw, dh);
    for (const q of [0.72, 0.52, 0.36]) {
      const out = canvas.toDataURL("image/jpeg", q);
      if (out.length <= CAP) return out;
    }
    return "";
  };
  try {
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file);
      try {
        return await raster(
          (ctx, dw, dh) => ctx.drawImage(bmp, 0, 0, dw, dh),
          bmp.width,
          bmp.height,
        );
      } finally {
        if (bmp.close) bmp.close();
      }
    }
  } catch {
    /* FileReader fallback */
  }
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    if (!/^data:image\//i.test(dataUrl)) return "";
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("preview"));
      el.src = dataUrl;
    });
    return await raster(
      (ctx, dw, dh) => ctx.drawImage(img, 0, 0, dw, dh),
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
    );
  } catch {
    return "";
  }
}
function bindImagePreview() {
  const pop = document.getElementById("img-preview");
  if (!pop) return;
  const img = pop.querySelector("img");
  let hideTimer = 0;
  let anchor = null;
  const place = () => {
    if (!anchor || pop.hidden) return;
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    let left = r.left;
    let top = r.top - h - 10;
    if (anchor.closest(".msg.you")) left = r.right - w;
    if (top < 8) top = r.bottom + 10;
    if (left + w > window.innerWidth - 8) {
      left = window.innerWidth - 8 - w;
    }
    if (left < 8) left = 8;
    if (top + h > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - 8 - h);
    }
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
  };
  const hide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      pop.hidden = true;
      img.removeAttribute("src");
      img.alt = "";
      anchor = null;
    }, 60);
  };
  const show = (el) => {
    if (el.classList.contains("msg-img") || el.closest(".msg-img")) return;
    const src = el.getAttribute("data-preview") || "";
    if (!isPreviewUrl(src)) return;
    clearTimeout(hideTimer);
    anchor = el;
    img.alt = t("attach.preview", {
      name: el.textContent || el.getAttribute("title") || "",
    });
    if (img.getAttribute("src") !== src) img.src = src;
    pop.hidden = false;
    place();
  };
  img.addEventListener("load", place);
  document.addEventListener("pointerover", (event) => {
    const el = event.target.closest("[data-preview]");
    if (el) show(el);
  });
  document.addEventListener("pointerout", (event) => {
    const el = event.target.closest("[data-preview]");
    if (!el) return;
    const next = event.relatedTarget;
    if (next && el.contains(next)) return;
    hide();
  });
  document.getElementById("thread").addEventListener(
    "scroll",
    hide,
    { passive: true },
  );
  window.addEventListener("scroll", hide, true);
}
function attachCwd() {
  return state.attachCwd || sessionStorage.getItem("guild-cwd") || "~";
}
function setAttachCwd(path) {
  state.attachCwd = path;
  try {
    sessionStorage.setItem("guild-cwd", path);
  } catch {
    /* ignore */
  }
}
function filterRows(rows, q) {
  const needle = String(q || "").toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    String(row.label || row.name || "")
      .toLowerCase()
      .includes(needle),
  );
}
function renderAttachSheet() {
  const sheet = state.attachSheet;
  const root = document.getElementById("attach-sheet");
  const title = document.getElementById("attach-sheet-title");
  const pathEl = document.getElementById("attach-path");
  const body = document.getElementById("attach-sheet-body");
  const q = document.getElementById("attach-q");
  if (!sheet) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  document.getElementById("attach-pop").hidden = true;
  title.textContent = sheet.title;
  q.hidden = sheet.kind === "term";
  q.value = sheet.q || "";
  if (sheet.path) {
    pathEl.hidden = false;
    pathEl.textContent = sheet.path;
  } else {
    pathEl.hidden = true;
    pathEl.textContent = "";
  }
  if (sheet.kind === "term") {
    body.innerHTML =
      '<form class="attach-term" id="attach-term"><input id="attach-term-cmd" placeholder="ls -la" autocomplete="off" /><button type="submit">' +
      t("add") +
      "</button></form>";
    const cmd = document.getElementById("attach-term-cmd");
    cmd.focus();
    document.getElementById("attach-term").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = cmd.value.trim();
      if (!value) return;
      addAttachment({
        kind: "term",
        title: "$ " + value,
        body: t("attach.run", { cmd: value }),
      });
    });
    return;
  }
  const rows = filterRows(sheet.rows || [], sheet.q);
  const extras = (sheet.extras || [])
    .map(
      (row) =>
        '<button type="button" class="attach-row" data-extra="' +
        escapeHtml(row.id) +
        '">' +
        escapeHtml(row.label) +
        "</button>",
    )
    .join("");
  body.innerHTML =
    extras +
    (rows.length
      ? rows
          .map(
            (row) =>
              '<button type="button" class="attach-row" data-pick="' +
              escapeHtml(row.id) +
              '">' +
              escapeHtml(row.label) +
              (row.hint ? "<em>" + escapeHtml(row.hint) + "</em>" : "") +
              "</button>",
          )
          .join("")
      : '<div class="members-empty">' + t("attach.empty") + "</div>");
}
async function hostJson(path) {
  const res = await fetch(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "request failed");
  return body;
}
async function openFsSheet(kind) {
  const listed = await hostJson(
    "/host/ls?path=" + encodeURIComponent(attachCwd()),
  );
  setAttachCwd(listed.path);
  const dirsOnly = kind === "dirs";
  const rows = (listed.entries || [])
    .filter((entry) => (dirsOnly ? entry.kind === "dir" : true))
    .map((entry) => ({
      id: entry.name,
      label: (entry.kind === "dir" ? "📁 " : "📄 ") + entry.name,
      hint: entry.kind === "dir" ? t("attach.dirs") : entry.size != null ? String(entry.size) : "",
      kind: entry.kind,
      name: entry.name,
    }));
  const extras = [];
  if (listed.parent) extras.push({ id: "..", label: t("attach.parent") });
  if (kind === "dirs" || kind === "tree") {
    extras.push({
      id: ".",
      label: kind === "tree" ? t("attach.addTree") : t("attach.addDir"),
    });
  }
  state.attachSheet = {
    kind: kind,
    title:
      kind === "tree"
        ? t("attach.tree")
        : kind === "dirs"
          ? t("attach.dirs")
          : t("attach.files"),
    path: listed.path,
    parent: listed.parent,
    q: "",
    rows: rows,
    extras: extras,
  };
  renderAttachSheet();
}
async function pickFs(id) {
  const sheet = state.attachSheet;
  if (!sheet) return;
  if (id === "..") {
    setAttachCwd(sheet.parent || "~");
    await openFsSheet(sheet.kind);
    return;
  }
  if (id === ".") {
    if (sheet.kind === "tree") {
      const tree = await hostJson(
        "/host/tree?path=" + encodeURIComponent(sheet.path),
      );
      addAttachment({
        kind: "tree",
        title: tree.path,
        body: t("attach.treeBody") + "\n```\n" + tree.text + "\n```",
      });
      return;
    }
    addAttachment({
      kind: "dir",
      title: sheet.path,
      body: t("attach.listDir", { path: sheet.path }),
    });
    return;
  }
  const row = (sheet.rows || []).find((item) => item.id === id);
  if (!row) return;
  const next = sheet.path.replace(/\/+$/, "") + "/" + row.name;
  if (row.kind === "dir") {
    setAttachCwd(next);
    await openFsSheet(sheet.kind);
    return;
  }
  if (sheet.kind !== "files") return;
  try {
    const file = await hostJson("/host/read?path=" + encodeURIComponent(next));
    addAttachment({
      kind: "file",
      title: file.name || next,
      body:
        t("attach.fileBody", {
          path: file.path,
          trunc: file.truncated ? t("attach.truncated") : "",
        }) +
        "\n```\n" +
        file.text +
        "\n```",
    });
  } catch (err) {
    addAttachment({
      kind: "file",
      title: row.name,
      body: t("attach.readFile", { path: next, err: err.message }),
    });
  }
}
async function openSkillsSheet() {
  const catalog = await loadSlashCatalog();
  const rows = (catalog.skills || []).map((item) => librarySheetRow(item));
  state.attachSheet = {
    kind: "skills",
    title: t("attach.skills"),
    q: "",
    rows: rows,
  };
  renderAttachSheet();
}
async function openAgentsSheet() {
  const catalog = await loadSlashCatalog();
  const rows = (catalog.agents || []).map((item) => librarySheetRow(item));
  state.attachSheet = {
    kind: "agents",
    title: t("attach.agents"),
    q: "",
    rows: rows,
  };
  renderAttachSheet();
}
function openConvSheet() {
  const rows = (state.channels || []).map((ch) => ({
    id: "c:" + ch.id,
    label: "#" + ch.name,
    hint: t("channels"),
  }));
  (state.bots || []).forEach((bot) => {
    rows.push({
      id: "d:" + bot.id,
      label: (bot.main ? "★ " : "") + bot.name,
      hint: "@" + bot.handle,
    });
  });
  state.attachSheet = { kind: "conv", title: t("attach.conv"), q: "", rows: rows };
  renderAttachSheet();
}
async function pickConv(id) {
  const kind = id.slice(0, 1);
  const rest = id.slice(2);
  const url =
    kind === "c"
      ? "/channels/" + encodeURIComponent(rest) + "/messages"
      : "/dms/" + encodeURIComponent(rest) + "/messages";
  const messages = await fetch(url).then((r) => r.json());
  const list = Array.isArray(messages) ? messages.slice(-12) : [];
  const title =
    kind === "c"
      ? "#" + ((state.channels.find((ch) => ch.id === rest) || {}).name || rest)
      : "@" + ((botById(rest) || {}).handle || rest);
  const body = list
    .map((msg) => {
      const who =
        msg.author === "you"
          ? t("you")
          : (botById(msg.author) || {}).handle || msg.author;
      return who + ": " + String(msg.body || "").slice(0, 400);
    })
    .join("\n");
  addAttachment({
    kind: "conv",
    title: title,
    body:
      t("attach.convBody", { title: title }) +
      "\n```\n" +
      (body || t("emptyParen")) +
      "\n```",
  });
}
async function attachGit() {
  const git = await hostJson(
    "/host/git?path=" + encodeURIComponent(attachCwd()),
  );
  addAttachment({
    kind: "git",
    title: "git " + (git.root || ""),
    body: t("attach.gitBody") + "\n```\n" + git.text + "\n```",
  });
}
async function attachRules() {
  if (state.kind === "channel") {
    const res = await fetch(
      "/channels/" + encodeURIComponent(state.id) + "/channel.md",
    );
    const payload = await res.json();
    const body =
      payload && typeof payload.body === "string" ? payload.body.trim() : "";
    addAttachment({
      kind: "rules",
      title: "Channel.md",
      body: body
        ? "Channel.md：\n" + body
        : t("attach.noChannelMd"),
    });
    return;
  }
  const bot = botById(state.id);
  if (!bot) return;
  const detail = await fetch("/bots/" + encodeURIComponent(bot.id)).then((r) =>
    r.json(),
  );
  const chunks = [
    detail.soul && detail.soul.body
      ? "# Soul\n" + String(detail.soul.body).slice(0, 1800)
      : "",
    detail.agent && detail.agent.body
      ? "# Agent\n" + String(detail.agent.body).slice(0, 1200)
      : "",
    detail.position && detail.position.body
      ? "# Position\n" + String(detail.position.body).slice(0, 800)
      : "",
  ].filter(Boolean);
  addAttachment({
    kind: "rules",
    title: t("attach.botRulesTitle", { handle: bot.handle }),
    body: chunks.join("\n\n") || t("attach.noPersona"),
  });
}
function openSlashSheet() {
  const rows = [
    { id: "channel-md", label: t("slash.editMd"), hint: t("slash.editMdHint") },
    { id: "rules", label: t("slash.rules"), hint: t("slash.rulesHint") },
    { id: "git", label: t("slash.git"), hint: "status + diff" },
    { id: "here", label: t("slash.here"), hint: t("slash.hereHint") },
    { id: "library", label: t("slash.library"), hint: "/library" },
    { id: "cron", label: t("slash.cron"), hint: t("slash.cronHint") },
  ];
  if (state.kind !== "channel") {
    rows.splice(0, 1);
    rows.splice(2, 1);
  }
  state.attachSheet = { kind: "slash", title: t("attach.slash"), q: "", rows: rows };
  renderAttachSheet();
}
async function pickSlash(id) {
  if (id === "channel-md") {
    hideAttach();
    openChannelMd();
    return;
  }
  if (id === "rules") {
    await attachRules();
    return;
  }
  if (id === "git") {
    await attachGit();
    return;
  }
  if (id === "here") {
    hideAttach();
    insertDraft("@all ");
    return;
  }
  if (id === "library") {
    window.location.href = "/library";
    return;
  }
  if (id === "cron") {
    hideAttach();
    openCronDialog();
  }
}
async function runAttach(kind) {
  if (kind === "upload") {
    document.getElementById("attach-upload").click();
    document.getElementById("attach-pop").hidden = true;
    return;
  }
  if (kind === "files") return openFsSheet("files");
  if (kind === "dirs") return openFsSheet("dirs");
  if (kind === "tree") return openFsSheet("tree");
  if (kind === "skills") return openSkillsSheet();
  if (kind === "agents") return openAgentsSheet();
  if (kind === "conv") return openConvSheet();
  if (kind === "git") return attachGit();
  if (kind === "rules") return attachRules();
  if (kind === "term") {
    state.attachSheet = { kind: "term", title: t("attach.term"), q: "", rows: [] };
    renderAttachSheet();
    return;
  }
  if (kind === "cron") {
    hideAttach();
    return openCronDialog();
  }
  if (kind === "slash") return openSlashSheet();
}
document.getElementById("composer-plus").addEventListener("click", (event) => {
  event.stopPropagation();
  const mp = document.getElementById("model-pop");
  if (mp) mp.hidden = true;
  if (typeof hideMention === "function") hideMention();
  if (typeof hideSlash === "function") hideSlash();
  const pop = document.getElementById("attach-pop");
  if (!pop.hidden || !document.getElementById("attach-sheet").hidden) {
    hideAttach();
    return;
  }
  pop.hidden = false;
});
document.getElementById("attach-pop").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-attach]");
  if (!btn) return;
  event.stopPropagation();
  try {
    await runAttach(btn.getAttribute("data-attach"));
  } catch (err) {
    alert(err.message);
  }
});
document.getElementById("attach-back").addEventListener("click", (event) => {
  event.stopPropagation();
  hideAttach();
  document.getElementById("attach-pop").hidden = false;
});
document.getElementById("attach-q").addEventListener("input", () => {
  if (!state.attachSheet) return;
  state.attachSheet.q = document.getElementById("attach-q").value;
  renderAttachSheet();
});
document.getElementById("attach-sheet").addEventListener("click", async (event) => {
  event.stopPropagation();
  const extra = event.target.closest("[data-extra]");
  const pick = event.target.closest("[data-pick]");
  try {
    if (extra) {
      const id = extra.getAttribute("data-extra");
      if (state.attachSheet && (state.attachSheet.kind === "files" || state.attachSheet.kind === "dirs" || state.attachSheet.kind === "tree")) {
        await pickFs(id);
      }
      return;
    }
    if (!pick) return;
    const id = pick.getAttribute("data-pick");
    const kind = state.attachSheet && state.attachSheet.kind;
    if (kind === "files" || kind === "dirs" || kind === "tree") await pickFs(id);
    else if (kind === "skills" || kind === "agents") {
      const row = state.attachSheet.rows.find((item) => item.id === id);
      if (!row) return;
      await attachLibraryPick(kind === "agents" ? "agent" : "skill", row);
    } else if (kind === "conv") await pickConv(id);
    else if (kind === "slash") await pickSlash(id);
  } catch (err) {
    alert(err.message);
  }
});
document.getElementById("attach-chips").addEventListener("click", (event) => {
  const insert = event.target.closest("[data-chip-insert]");
  if (insert) {
    const att = state.attachments.find(
      (item) => item.id === insert.getAttribute("data-chip-insert"),
    );
    if (att) insertAttachToken(att.token);
    return;
  }
  const chip = event.target.closest("[data-chip]");
  if (!chip) return;
  const id = chip.getAttribute("data-chip");
  const att = state.attachments.find((item) => item.id === id);
  state.attachments = state.attachments.filter((item) => item.id !== id);
  if (att && att.token) {
    const draft = document.getElementById("draft");
    draft.value = draft.value.split(att.token).join("").replace(/[ \t]{2,}/g, " ").replace(/^\s+|\s+$/g, "");
    fitDraft();
  }
  renderAttachChips();
});
document.getElementById("attach-upload").addEventListener("change", async (event) => {
  const files = [...(event.target.files || [])];
  event.target.value = "";
  await ingestFiles(files);
});
(function bindComposerDrop() {
  const form = document.getElementById("composer");
  let depth = 0;
  function setDropOn(on) {
    form.classList.toggle("drop-on", on);
  }
  form.addEventListener("dragenter", (event) => {
    if (!dtHasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    setDropOn(true);
  });
  form.addEventListener("dragover", (event) => {
    if (!dtHasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  form.addEventListener("dragleave", (event) => {
    if (!dtHasFiles(event) && depth === 0) return;
    depth = Math.max(0, depth - 1);
    if (!depth) setDropOn(false);
  });
  form.addEventListener("drop", async (event) => {
    event.preventDefault();
    depth = 0;
    setDropOn(false);
    const files = [
      ...((event.dataTransfer && event.dataTransfer.files) || []),
    ];
    await ingestFiles(files);
  });
  form.addEventListener("paste", (event) => {
    const files = filesFromClipboard(event);
    if (!files.length) return;
    const text =
      event.clipboardData && event.clipboardData.getData("text/plain");
    if (!String(text || "").trim()) event.preventDefault();
    ingestFiles(files);
  });
})();
document.addEventListener("click", (event) => {
  if (event.target.closest(".attach-wrap")) return;
  if (event.target.closest("#attach-sheet")) return;
  hideAttach();
});
