function cronRoomId() {
  if (state.kind === "dm") return "dm-" + state.id;
  return state.id;
}
async function loadCronJobs() {
  const id = cronRoomId();
  if (!id) return [];
  const res = await fetch("/cron?room=" + encodeURIComponent(id));
  const body = await res.json().catch(() => ({}));
  return Array.isArray(body.jobs) ? body.jobs : [];
}
function cronWhen(iso) {
  const d = new Date(iso || "");
  if (!Number.isFinite(d.getTime())) return String(iso || "");
  return d.toLocaleString();
}
function formatAgo(iso) {
  const when = new Date(iso || "");
  const ms = Date.now() - when.getTime();
  if (!Number.isFinite(ms) || ms < 0) return cronWhen(iso);
  if (ms < 45 * 1000) return t("cron.justNow");
  if (ms < 50 * 60 * 1000) {
    return t("cron.minsAgo", { n: Math.max(1, Math.round(ms / 60000)) });
  }
  if (ms < 20 * 60 * 60 * 1000) {
    return t("cron.hoursAgo", { n: Math.max(1, Math.round(ms / 3600000)) });
  }
  return formatUpdated(iso);
}
function cronSheetEl() {
  return document.getElementById("cron-sheet");
}
function hideCronSheet() {
  const el = cronSheetEl();
  if (el) el.hidden = true;
}
function cronSheetEditing() {
  const root = cronSheetEl();
  const a = document.activeElement;
  return Boolean(
    root &&
      a &&
      root.contains(a) &&
      (a.tagName === "INPUT" || a.tagName === "TEXTAREA"),
  );
}
function applyCronRoom(job) {
  if (!job || job.scope === "bot" || !job.roomId) return;
  const roomId = String(job.roomId || "");
  if (roomId.indexOf("dm-") === 0) {
    state.kind = "dm";
    state.id = roomId.slice(3);
    return;
  }
  if (roomId) {
    state.kind = "channel";
    state.id = roomId;
  }
}
function cronBotHtml(msg) {
  const bot = botById(msg.author);
  const actor = liveActorHtml(
    bot || {
      id: msg.author,
      name: msg.author,
      handle: "",
    },
  );
  return (
    '<article class="msg bot cron-reply">' +
    actor.av +
    '<div class="msg-main">' +
    actor.head +
    renderAssistant(msg) +
    "</div></article>"
  );
}
function fillCronSheet(job, opts) {
  const historyOnly = opts && opts.historyOnly;
  if (!historyOnly) {
    const on = document.getElementById("cron-sheet-on");
    const label = document.getElementById("cron-sheet-on-label");
    const name = document.getElementById("cron-sheet-name");
    const prompt = document.getElementById("cron-sheet-prompt");
    const when = document.getElementById("cron-sheet-when");
    const next = document.getElementById("cron-sheet-next");
    const runBtn = document.getElementById("cron-sheet-run");
    if (on) on.checked = !job.paused;
    if (label) {
      label.textContent = job.paused ? t("cron.pausedLabel") : t("cron.enabled");
    }
    if (name && document.activeElement !== name) name.value = job.name || "";
    if (prompt && document.activeElement !== prompt) prompt.value = job.prompt || "";
    if (when && document.activeElement !== when) when.value = job.schedule || "";
    if (next) {
      next.textContent = job.paused
        ? t("cron.pausedLabel")
        : t("cron.next", { when: cronWhen(job.nextRunAt) });
    }
    if (runBtn) {
      runBtn.disabled = Boolean(job.running);
      runBtn.textContent = job.running ? t("busy") : t("cron.test");
    }
    const delivWrap = document.getElementById("cron-sheet-delivery-wrap");
    if (delivWrap) {
      delivWrap.hidden = job.scope === "bot";
      delivWrap.querySelectorAll("[name=cron-sheet-delivery]").forEach((el) => {
        el.checked = el.value === (job.delivery || "hall");
      });
    }
  }
  const log = document.getElementById("cron-sheet-log");
  if (log) {
    const replies = (Array.isArray(job.messages) ? job.messages : []).filter(
      (msg) => msg && msg.author && msg.author !== "you",
    );
    log.innerHTML = replies.length
      ? replies.map(cronBotHtml).join("")
      : '<p class="cron-runs-empty">' +
        escapeHtml(t("cron.logEmpty")) +
        "</p>";
    if (replies.length) hydrateHtmlPreviews(log);
  }
  const box = document.getElementById("cron-sheet-runs");
  if (!box) return;
  const runs = Array.isArray(job.runs) ? job.runs : [];
  if (!runs.length) {
    box.innerHTML =
      '<li class="cron-runs-empty">' + escapeHtml(t("cron.historyEmpty")) + "</li>";
    return;
  }
  box.innerHTML = runs
    .map((run) => {
      const status = run.status === "failed" || run.status === "skipped" ? run.status : "ok";
      const mark =
        status === "ok" ? "✓" : status === "failed" ? "✕" : "–";
      const title = run.error
        ? escapeHtml(run.error)
        : escapeHtml(t("cron." + status));
      return (
        '<li class="cron-run"><span>' +
        escapeHtml(formatAgo(run.finishedAt || run.startedAt)) +
        '</span><span class="cron-run-mark ' +
        status +
        '" title="' +
        title +
        '">' +
        mark +
        "</span></li>"
      );
    })
    .join("");
}
async function loadCronJob(id) {
  const res = await fetch("/cron/" + encodeURIComponent(id));
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || t("cron.saveFailed"));
  return body;
}
async function showCronSheet(id, opts) {
  if (!id) {
    hideCronSheet();
    return false;
  }
  try {
    const job = await loadCronJob(id);
    applyCronRoom(job);
    fillCronSheet(job, opts);
    renderHead();
    renderNav();
    const el = cronSheetEl();
    if (el) el.hidden = false;
    return true;
  } catch {
    hideCronSheet();
    return false;
  }
}
function closeCronSheet() {
  state.cronOpen = "";
  hideCronSheet();
  setHash();
  renderNav();
  loadMessages().catch(() => {});
}
async function saveCronSheet(fields) {
  const id = state.cronOpen;
  if (!id) return;
  const res = await fetch("/cron/" + encodeURIComponent(id), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fields),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(body.error || t("cron.saveFailed"));
    return;
  }
  fillCronSheet(body);
  loadNavCron().catch(() => {});
}
async function renderCronList() {
  const box = document.getElementById("cron-list");
  const jobs = await loadCronJobs();
  if (!jobs.length) {
    box.innerHTML = '<div class="cron-empty">' + t("cron.empty") + "</div>";
    return;
  }
  box.innerHTML = jobs
    .map((job) => {
      const pauseLabel = job.paused ? t("cron.resume") : t("cron.pause");
      const pauseAct = job.paused ? "resume" : "pause";
      const err =
        job.lastStatus === "failed" && job.lastError
          ? " · " + escapeHtml(job.lastError)
          : "";
      return (
        '<div class="cron-row" data-cron-id="' +
        escapeHtml(job.id) +
        '"><div><b>' +
        escapeHtml(job.name) +
        "</b><span>" +
        escapeHtml(job.schedule) +
        " · " +
        t("cron.next", { when: cronWhen(job.nextRunAt) }) +
        (job.paused ? " · paused" : "") +
        err +
        '</span></div><div class="cron-acts">' +
        '<button type="button" data-cron-act="' +
        pauseAct +
        '">' +
        pauseLabel +
        '</button><button type="button" data-cron-act="run">' +
        t("cron.run") +
        '</button><button type="button" class="ghost danger" data-cron-act="remove">' +
        t("cron.remove") +
        "</button></div></div>"
      );
    })
    .join("");
}
function fillCronDialogBots() {
  const sel = document.getElementById("cron-bot");
  const scope = document.getElementById("cron-scope")?.value || "channel";
  const ch = currentChannel();
  const members = ch ? ch.members || [] : [];
  const dmBot =
    state.kind === "dm" && state.id ? botById(state.id) : null;
  const bots =
    scope === "bot"
      ? state.bots || []
      : members.length
        ? members
        : dmBot
          ? [dmBot]
          : state.bots || [];
  sel.innerHTML = bots
    .map(
      (bot) =>
        '<option value="' +
        escapeHtml(bot.id) +
        '">@' +
        escapeHtml(bot.handle) +
        "</option>",
    )
    .join("");
  const row = document.getElementById("cron-delivery-row");
  if (row) row.hidden = scope === "bot";
}
async function openCronDialog() {
  const dialog = document.getElementById("cron-dialog");
  const scopeSel = document.getElementById("cron-scope");
  const ch = currentChannel();
  if (scopeSel) {
    scopeSel.value = ch || (state.kind === "dm" && state.id) ? "channel" : "bot";
  }
  fillCronDialogBots();
  await renderCronList();
  dialog.showModal();
  const ask = document.getElementById("cron-ask");
  if (ask) ask.focus();
}
document.getElementById("cron-sheet-back").addEventListener("click", () => {
  closeCronSheet();
});
document.getElementById("cron-sheet-delivery-wrap")?.addEventListener("change", (event) => {
  const el = event.target.closest("[name=cron-sheet-delivery]");
  if (!el || !el.checked) return;
  saveCronSheet({ delivery: el.value });
});
document.getElementById("cron-scope")?.addEventListener("change", () => {
  fillCronDialogBots();
});
document.getElementById("cron-sheet-on").addEventListener("change", async (event) => {
  const id = state.cronOpen;
  if (!id) return;
  const act = event.target.checked ? "resume" : "pause";
  const res = await fetch(
    "/cron/" + encodeURIComponent(id) + "/" + act,
    { method: "POST" },
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    event.target.checked = !event.target.checked;
    alert(body.error || t("cron.saveFailed"));
    return;
  }
  await showCronSheet(id);
  loadNavCron().catch(() => {});
});
document.getElementById("cron-sheet-del").addEventListener("click", async () => {
  const id = state.cronOpen;
  if (!id) return;
  const sure = await askConfirm({
    title: t("cron.deleteConfirm"),
    danger: true,
    ok: t("delete"),
  });
  if (!sure) return;
  const res = await fetch("/cron/" + encodeURIComponent(id), { method: "DELETE" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(body.error || t("deleteFailed"));
    return;
  }
  closeCronSheet();
  loadNavCron().catch(() => {});
});
document.getElementById("cron-sheet-run").addEventListener("click", async () => {
  const id = state.cronOpen;
  if (!id) return;
  const btn = document.getElementById("cron-sheet-run");
  if (btn) btn.disabled = true;
  let job;
  try {
    job = await loadCronJob(id);
  } catch (err) {
    if (btn) {
      btn.disabled = false;
      btn.textContent = t("cron.test");
    }
    alert(err.message || t("cron.saveFailed"));
    return;
  }
  applyCronRoom(job);
  closeCronSheet();
  loadNavCron().catch(() => {});
  const res = await fetch("/cron/" + encodeURIComponent(id) + "/run", {
    method: "POST",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) alert(body.error || t("cron.saveFailed"));
});
["cron-sheet-name", "cron-sheet-prompt", "cron-sheet-when"].forEach((fid) => {
  const el = document.getElementById(fid);
  if (!el) return;
  el.addEventListener("blur", () => {
    const fields =
      fid === "cron-sheet-name"
        ? { name: el.value }
        : fid === "cron-sheet-prompt"
          ? { prompt: el.value }
          : { schedule: el.value };
    saveCronSheet(fields);
  });
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && fid !== "cron-sheet-prompt") {
      event.preventDefault();
      el.blur();
    }
  });
});
document.getElementById("cron-cancel").addEventListener("click", () => {
  document.getElementById("cron-dialog").close();
});
document.getElementById("cron-add").addEventListener("click", async () => {
  const botId = document.getElementById("cron-bot").value;
  const ask = document.getElementById("cron-ask").value.trim();
  const when = (document.getElementById("cron-when")?.value || "").trim();
  const scope = document.getElementById("cron-scope")?.value || "channel";
  const delivery =
    document.getElementById("cron-delivery")?.value || "hall";
  const bot = botById(botId);
  if (!bot) {
    alert(t("cron.needSeat"));
    return;
  }
  if (!ask) {
    alert(t("cron.needAsk"));
    return;
  }
  const ch = currentChannel();
  const roomId =
    ch && ch.id
      ? ch.id
      : state.kind === "dm" && state.id
        ? "dm-" + state.id
        : "";
  if (scope === "bot" || when) {
    if (scope === "channel" && !roomId) {
      alert(t("cron.needSeat"));
      return;
    }
    const res = await fetch("/cron", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        botId: botId,
        prompt: ask,
        schedule: when || ask,
        name: ask.replace(/\s+/g, " ").slice(0, 28),
        scope: scope,
        delivery: scope === "bot" ? "sheet" : delivery,
        roomId: scope === "channel" ? roomId : undefined,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(body.error || t("cron.saveFailed"));
      return;
    }
    document.getElementById("cron-ask").value = "";
    document.getElementById("cron-when").value = "";
    document.getElementById("cron-dialog").close();
    await loadNavCron();
    location.hash = "#s/" + encodeURIComponent(body.id);
    return;
  }
  const raw = "@" + bot.handle + " " + t("cron.askBody", { ask: ask });
  document.getElementById("cron-ask").value = "";
  document.getElementById("cron-dialog").close();
  const split = splitSendTargets([botId]);
  if (split.fresh.length) {
    await flushSend(raw, [], "", [botId], botId);
  } else {
    enqueuePending({
      raw: raw,
      packed: [],
      replyTo: "",
      botIds: [botId],
      assigneeId: botId,
    });
  }
});
document.getElementById("cron-list").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-cron-act]");
  const row = event.target.closest("[data-cron-id]");
  if (!row) return;
  const id = row.getAttribute("data-cron-id");
  if (!btn) {
    document.getElementById("cron-dialog").close();
    location.hash = "#s/" + encodeURIComponent(id);
    return;
  }
  const act = btn.getAttribute("data-cron-act");
  if (act === "remove") {
    const res = await fetch("/cron/" + encodeURIComponent(id), { method: "DELETE" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      alert(body.error || "cron failed");
      return;
    }
  } else {
    const res = await fetch(
      "/cron/" + encodeURIComponent(id) + "/" + act,
      { method: "POST" },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(body.error || "cron failed");
      return;
    }
  }
  await renderCronList();
  loadNavCron().catch(() => {});
});
let modelCfg = {
  default: null,
  reasoning: "medium",
  fast: false,
  recent: [],
  picker: [],
};
function setModelPickerVisible(on) {
  const wrap = document.querySelector(".model-wrap");
  if (wrap) wrap.hidden = !on;
  if (!on) document.getElementById("model-pop").hidden = true;
}
function activeModelRef() {
  if (state.kind === "dm") {
    const bot = botById(state.id);
    if (bot && bot.model && bot.model.provider) return bot.model;
  }
  return null;
}
function modelGlyph(kind, name) {
  const hay = String(name || "");
  if (kind === "commandcode") return { mark: "⌘", tone: "" };
  if (kind === "antigravity") return { mark: "✧", tone: "gemini" };
  if (/claude|anthropic/i.test(hay)) return { mark: "✶", tone: "claude" };
  if (/grok|xai/i.test(hay)) return { mark: "✦", tone: "grok" };
  if (/gpt|openai|codex/i.test(hay)) return { mark: "◎", tone: "openai" };
  if (/gemini|google/i.test(hay)) return { mark: "✧", tone: "gemini" };
  if (kind === "oauth") return { mark: "⌁", tone: "" };
  return { mark: "●", tone: "" };
}
function allModels() {
  const rows = [];
  for (const p of modelCfg.picker || []) {
    for (const m of p.models || []) {
      rows.push({
        provider: p.id,
        model: m.id,
        name: m.name || m.id,
        group: p.name || p.id,
        ready: Boolean(p.ready),
        kind: p.kind || "key",
        reasoning: m.reasoning || null,
      });
    }
  }
  return rows;
}
function displayName(ref) {
  if (!ref) return t("local");
  const hit = allModels().find(
    (row) => row.provider === ref.provider && row.model === ref.model,
  );
  return hit ? hit.name : ref.model;
}
function reasonLabel(value) {
  if (value === "none") return t("reason.none");
  if (value === "minimal") return t("reason.min");
  if (value === "low") return t("reason.low");
  if (value === "medium") return t("reason.mid");
  if (value === "high") return t("reason.high");
  if (value === "xhigh") return t("reason.xhigh");
  if (value === "max") return t("reason.max");
  return value || t("reason.mid");
}
function activeReasoningSpec() {
  const ref = activeModelRef();
  if (!ref) return null;
  const hit = allModels().find(
    (row) => row.provider === ref.provider && row.model === ref.model,
  );
  if (!hit || hit.kind === "commandcode" || hit.kind === "antigravity") return null;
  return hit.reasoning || null;
}
function effortChoices(spec) {
  const raw = spec && spec.supportedEfforts;
  if (!raw || !raw.length) return [];
  return spec.mandatory
    ? raw.filter((key) => key !== "none")
    : raw.slice();
}
function clampEffort(want, spec, fast) {
  const choices = effortChoices(spec);
  if (!choices.length) return "";
  if (fast) {
    if (choices.indexOf("low") >= 0) return "low";
    if (choices.indexOf("minimal") >= 0) return "minimal";
    return choices[choices.length - 1];
  }
  if (want && choices.indexOf(want) >= 0) return want;
  if (spec.defaultEffort && choices.indexOf(spec.defaultEffort) >= 0) {
    return spec.defaultEffort;
  }
  if (choices.indexOf("medium") >= 0) return "medium";
  if (choices.indexOf("high") >= 0) return "high";
  if (choices.indexOf("low") >= 0) return "low";
  return choices[0];
}
function speedLabel() {
  return modelCfg.fast ? t("speed.fast") : t("speed.normal");
}
function showModelSheet(name) {
  ["models", "reasoning", "speed", "advanced"].forEach((id) => {
    const el = document.getElementById("model-sheet-" + id);
    if (el) el.hidden = id !== name;
  });
  document.querySelectorAll(".model-nav [data-sheet]").forEach((btn) => {
    btn.classList.toggle("on", btn.getAttribute("data-sheet") === name);
  });
}
function paneModels(needle) {
  const q = String(
    needle != null
      ? needle
      : document.getElementById("model-q")?.value || "",
  )
    .trim()
    .toLowerCase();
  return allModels().filter((row) => {
    if (!row.ready) return false;
    if (!q) return true;
    return (
      row.name.toLowerCase().includes(q) ||
      row.model.toLowerCase().includes(q) ||
      row.group.toLowerCase().includes(q)
    );
  });
}
function modelChoiceHtml(row, current) {
  const on =
    current &&
    current.provider === row.provider &&
    current.model === row.model
      ? " on"
      : "";
  const locked = row.ready ? "" : " locked";
  const glyph = modelGlyph(row.kind, row.group + " " + row.name);
  const tick = on ? '<span class="tick">✓</span>' : "";
  const label = row.provider === "free" ? row.name || "Free" : row.name + " · " + row.group;
  return (
    '<button type="button" class="model-choice' +
    on +
    locked +
    '" data-provider="' +
    escapeHtml(row.provider) +
    '" data-model="' +
    escapeHtml(row.model) +
    '"><span class="glyph' +
    (glyph.tone ? " " + glyph.tone : "") +
    '">' +
    glyph.mark +
    '</span><span class="model-choice-name">' +
    escapeHtml(label) +
    "</span>" +
    tick +
    "</button>"
  );
}
function modelListHtml(current, needle) {
  const recents = (modelCfg.recent || [])
    .map((ref) =>
      allModels().find(
        (row) =>
          row.ready &&
          row.provider === ref.provider &&
          row.model === ref.model,
      ),
    )
    .filter(Boolean);
  const q = String(needle || "").trim();
  const rows = paneModels(q);
  let html = "";
  if (!q && recents.length) {
    const shown = recents.filter((row) =>
      rows.some(
        (r) => r.provider === row.provider && r.model === row.model,
      ),
    );
    if (shown.length) {
      html +=
        '<div class="model-sec">' +
        t("recent") +
        "</div>" +
        shown.map((row) => modelChoiceHtml(row, current)).join("");
    }
  }
  const rest = q
    ? rows
    : rows.filter(
        (row) =>
          !recents.some(
            (r) => r.provider === row.provider && r.model === row.model,
          ),
      );
  if (rest.length) {
    html +=
      '<div class="model-sec">' +
      (q ? t("searchResults") : t("allModels")) +
      "</div>" +
      rest.map((row) => modelChoiceHtml(row, current)).join("");
  }
  return html || '<p class="model-empty">' + t("noModels") + "</p>";
}
function renderBotCardModels() {
  const list = document.getElementById("bot-card-model-list");
  if (!list) return;
  const bot = botById(cardBotId);
  const needle = document.getElementById("bot-card-model-q")?.value || "";
  list.innerHTML = modelListHtml(botModelRef(bot), needle);
}
function renderModelList() {
  const current = activeModelRef();
  const needle = (document.getElementById("model-q")?.value || "").trim();
  document.getElementById("model-results").innerHTML = modelListHtml(
    current,
    needle,
  );
  document.getElementById("model-fast").checked = Boolean(modelCfg.fast);
  const spec = activeReasoningSpec();
  const choices = effortChoices(spec);
  const currentRef = activeModelRef();
  const reasonVal = clampEffort(
    currentRef && currentRef.reasoning,
    spec,
    Boolean(modelCfg.fast),
  );
  const reasonSel = document.getElementById("model-reasoning");
  reasonSel.innerHTML = choices
    .map(
      (value) =>
        '<option value="' +
        value +
        '">' +
        reasonLabel(value) +
        "</option>",
    )
    .join("");
  if (reasonVal) reasonSel.value = reasonVal;
  const reasonRow = document.querySelector('.model-nav [data-sheet="reasoning"]');
  if (reasonRow) reasonRow.hidden = !choices.length;
  if (!choices.length) {
    const pane = document.getElementById("model-sheet-reasoning");
    if (pane && !pane.hidden) showModelSheet("models");
  }
  const reason = choices.length ? reasonLabel(reasonVal) : "";
  const speed = speedLabel();
  const name = displayName(current);
  document.getElementById("model-btn-label").textContent = current
    ? name + (reason ? " " + reason : "")
    : name;
  document.getElementById("model-row-model").textContent = name;
  document.getElementById("model-row-reason").textContent = reason || "—";
  document.getElementById("model-row-speed").textContent = speed;
  document.getElementById("model-reason-list").innerHTML = choices
    .map((value) => {
      const on = reasonVal === value ? " on" : "";
      const tick = on ? '<span class="tick">✓</span>' : "";
      return (
        '<button type="button" class="model-choice' +
        on +
        '" data-reason="' +
        value +
        '">' +
        reasonLabel(value) +
        tick +
        "</button>"
      );
    })
    .join("");
  const fast = Boolean(modelCfg.fast);
  document.getElementById("model-speed-list").innerHTML =
    '<button type="button" class="model-choice' +
    (fast ? "" : " on") +
    '" data-fast="0">' +
    t("speed.normal") +
    (fast ? "" : '<span class="tick">✓</span>') +
    "</button>" +
    '<button type="button" class="model-choice' +
    (fast ? " on" : "") +
    '" data-fast="1">' +
    t("speed.fast") +
    (fast ? '<span class="tick">✓</span>' : "") +
    "</button>";
}
async function loadModelPick() {
  modelCfg = await fetch("/settings/models").then((r) => r.json());
  renderModelList();
  renderNav();
}
async function applyChatModel(ref, botId) {
  const id =
    (botId && String(botId)) ||
    (state.kind === "dm" && !isPeerDm() ? state.id : "");
  const bot = botById(id);
  if (!bot || !ref || !ref.provider || !ref.model) return false;
  const spec = (() => {
    const hit = allModels().find(
      (row) => row.provider === ref.provider && row.model === ref.model,
    );
    if (!hit || hit.kind === "commandcode" || hit.kind === "antigravity") return null;
    return hit.reasoning || null;
  })();
  const fromComposer = !botId;
  const want = fromComposer
    ? document.getElementById("model-reasoning").value || ref.reasoning
    : ref.reasoning || (bot.model && bot.model.reasoning);
  const fast = fromComposer
    ? Boolean(document.getElementById("model-fast").checked)
    : Boolean(modelCfg.fast);
  const reason = clampEffort(want, spec, fast);
  const next = { provider: ref.provider, model: ref.model };
  if (reason) next.reasoning = reason;
  const res = await fetch("/bots/" + encodeURIComponent(bot.id), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: next }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    alert(body.error || t("modelSwitchFailed"));
    return false;
  }
  const updated = await res.json();
  const i = state.bots.findIndex((item) => item.id === bot.id);
  if (i >= 0) state.bots[i] = { ...state.bots[i], model: updated.model };
  if (fromComposer) {
    const nextFast = document.getElementById("model-fast").checked;
    if (Boolean(modelCfg.fast) !== Boolean(nextFast)) {
      await fetch("/settings/models", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fast: nextFast }),
      }).then(async (r) => {
        if (r.ok) modelCfg = await r.json();
      });
    }
  }
  renderModelList();
  renderNav();
  fillBotCardModel();
  return true;
}
const modelPop = document.getElementById("model-pop");
document.getElementById("model-btn").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (state.kind !== "dm") return;
  if (typeof hideAttach === "function") hideAttach();
  if (typeof hideMention === "function") hideMention();
  if (typeof hideSlash === "function") hideSlash();
  modelPop.hidden = !modelPop.hidden;
  if (!modelPop.hidden) {
    showModelSheet("models");
    renderModelList();
    const q = document.getElementById("model-q");
    if (q) {
      q.value = "";
      q.focus();
    }
  }
});
document.getElementById("model-pop").addEventListener("click", (event) => {
  const sheet = event.target.closest("[data-sheet]");
  if (!sheet) return;
  event.stopPropagation();
  showModelSheet(sheet.getAttribute("data-sheet"));
  if (sheet.getAttribute("data-sheet") === "models") {
    document.getElementById("model-q")?.focus();
  }
});
document.getElementById("model-q").addEventListener("input", renderModelList);
document.getElementById("model-q").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
  event.stopPropagation();
});
document.getElementById("model-results").addEventListener("click", async (event) => {
  const item = event.target.closest("[data-provider][data-model]");
  if (!item) return;
  const row = allModels().find(
    (m) =>
      m.provider === item.getAttribute("data-provider") &&
      m.model === item.getAttribute("data-model"),
  );
  if (!row) return;
  if (!row.ready) {
    window.location.href = "/settings";
    return;
  }
  await applyChatModel({ provider: row.provider, model: row.model });
});
document.getElementById("model-reason-list").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-reason]");
  if (!btn) return;
  document.getElementById("model-reasoning").value = btn.getAttribute("data-reason");
  await applyChatModel(activeModelRef());
});
document.getElementById("model-speed-list").addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-fast]");
  if (!btn) return;
  document.getElementById("model-fast").checked = btn.getAttribute("data-fast") === "1";
  await applyChatModel(activeModelRef());
});
document.getElementById("model-reasoning").addEventListener("change", () => {
  applyChatModel(activeModelRef());
});
document.getElementById("model-fast").addEventListener("change", () => {
  applyChatModel(activeModelRef());
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".model-wrap")) modelPop.hidden = true;
});
