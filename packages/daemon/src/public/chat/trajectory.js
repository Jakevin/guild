const trajEl = document.getElementById("traj");
let trajEvents = [];
let trajSel = 0;
let trajFollow = true;
let trajLive = false;
let trajFetch = 0;
function trajUrl() {
  return state.kind === "dm"
    ? "/dms/" + encodeURIComponent(dmApiId(state.id)) + "/trajectory"
    : "/channels/" + encodeURIComponent(state.id) + "/trajectory";
}
function prettyJson(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
function trajActor(event) {
  if (!event || event.kind === "user" || !event.botId) return t("you");
  const bot = botById(event.botId);
  if (bot) return bot.handle || bot.name;
  return String(event.botId).replace(/^bot-/, "");
}
function trajActorLabel(event) {
  if (!event || event.kind === "user" || !event.botId) return t("you");
  const bot = botById(event.botId);
  if (bot) return bot.name + " @" + bot.handle;
  return event.botId;
}
function renderTrajDetail(event) {
  const el = document.getElementById("traj-detail");
  if (!event) {
    el.innerHTML = '<p class="traj-empty">' + t("trace.pick") + "</p>";
    return;
  }
  const when = event.ts
    ? new Date(event.ts).toLocaleString(
        guildLocale() === "en" ? "en" : "zh-Hant",
        { hour12: false },
      )
    : "";
  el.innerHTML =
    "<h3>" +
    escapeHtml(String(event.kind || "").toUpperCase()) +
    "</h3><p class='meta'>" +
    escapeHtml(
      [trajActorLabel(event), when, "turn " + (event.turnId || "")]
        .filter(Boolean)
        .join(" · "),
    ) +
    "</p><h4>SUMMARY</h4><pre>" +
    escapeHtml(event.summary || "") +
    "</pre>" +
    (event.payload != null
      ? "<h4>PAYLOAD</h4><pre>" + escapeHtml(prettyJson(event.payload)) + "</pre>"
      : "") +
    (event.result
      ? "<h4>RESULT</h4><pre>" + escapeHtml(event.result) + "</pre>"
      : "") +
    (event.durationMs
      ? "<h4>TIMING</h4><pre>" + escapeHtml(String(event.durationMs) + " ms") + "</pre>"
      : "");
}
function renderTrajList() {
  const q = document.getElementById("traj-q").value.trim().toLowerCase();
  const rows = trajEvents.filter((event) => {
    if (!q) return true;
    const hay = [
      event.kind,
      trajActor(event),
      trajActorLabel(event),
      event.botId || "",
      event.summary,
      prettyJson(event.payload),
      event.result || "",
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
  const list = document.getElementById("traj-list");
  if (!rows.length) {
    list.innerHTML = '<p class="traj-empty">' + t("trace.empty") + "</p>";
    renderTrajDetail(null);
    return;
  }
  if (trajFollow) trajSel = rows.length - 1;
  if (!rows[trajSel]) trajSel = 0;
  const keepTop = list.scrollTop;
  list.innerHTML = rows
    .map((event, i) => {
      const bot = event.botId ? botById(event.botId) : null;
      const who = trajActor(event);
      const whoLabel =
        event.botId && event.kind !== "user" ? "@" + who : who;
      const glyph = bot
        ? Array.from(String(bot.name || bot.handle || "?").trim())[0] || "?"
        : Array.from(t("you"))[0] || "?";
      const av = bot
        ? '<span class="traj-av" style="background:' +
          hue(bot.handle) +
          '">' +
          (portraitUrl(bot)
            ? '<img alt="" src="' + escapeHtml(portraitUrl(bot)) + '">'
            : escapeHtml(glyph)) +
          "</span>"
        : '<span class="traj-av you">' + escapeHtml(glyph) + "</span>";
      return (
        '<button type="button" class="traj-row' +
        (i === trajSel ? " on" : "") +
        (event.isError ? " err" : "") +
        (event.live ? " live" : "") +
        '" data-i="' +
        i +
        '">' +
        av +
        '<span class="traj-who">' +
        escapeHtml(whoLabel) +
        '</span><span class="traj-kind ' +
        escapeHtml(event.kind) +
        '">' +
        escapeHtml(String(event.kind || "").toUpperCase()) +
        '</span><span class="sum">' +
        escapeHtml(event.summary || "") +
        "</span></button>"
      );
    })
    .join("");
  renderTrajDetail(rows[trajSel]);
  if (trajFollow) {
    const on = list.querySelector(".traj-row.on");
    if (on) on.scrollIntoView({ block: "nearest" });
  } else {
    list.scrollTop = keepTop;
  }
  list.querySelectorAll("[data-i]").forEach((btn) => {
    btn.addEventListener("click", () => {
      trajSel = Number(btn.getAttribute("data-i"));
      trajFollow = trajSel === rows.length - 1;
      renderTrajList();
    });
  });
}
function trajSourceLabel(source) {
  if (source === "log") return t("trace.log");
  if (source === "derived") return t("trace.derived");
  return t("trace.live");
}
function mergeLiveTraj(body) {
  if (trajEl.hidden) return;
  const liveRows = Array.isArray(body && body.traj) ? body.traj : [];
  const persisted = trajEvents.filter((event) => !event.live);
  trajEvents = persisted.concat(liveRows);
  trajLive = liveRows.length > 0;
  if (trajFollow) trajSel = Math.max(0, trajEvents.length - 1);
  else if (!trajEvents[trajSel]) trajSel = Math.max(0, trajEvents.length - 1);
  const src = document.getElementById("traj-src");
  const base = src.dataset.base || t("trace.log");
  src.textContent = trajLive ? t("trace.live") + " · " + base : base;
  src.classList.toggle("live", trajLive);
  renderTrajList();
}
async function refreshTraj(opts) {
  const silent = opts && opts.silent;
  const gen = ++trajFetch;
  const src = document.getElementById("traj-src");
  if (!silent) src.textContent = t("trace.loading");
  try {
    const res = await fetch(trajUrl());
    const body = await res.json();
    if (gen !== trajFetch || trajEl.hidden) return;
    trajEvents = Array.isArray(body.events) ? body.events : [];
    trajLive = Boolean(body.live);
    if (trajFollow) trajSel = Math.max(0, trajEvents.length - 1);
    else if (!trajEvents[trajSel]) trajSel = Math.max(0, trajEvents.length - 1);
    src.dataset.base = trajSourceLabel(body.source);
    src.textContent = trajLive
      ? t("trace.live") + " · " + src.dataset.base
      : src.dataset.base;
    src.classList.toggle("live", trajLive);
    renderTrajList();
  } catch (err) {
    if (gen !== trajFetch || trajEl.hidden) return;
    if (silent) return;
    src.textContent = "";
    src.classList.remove("live");
    document.getElementById("traj-list").innerHTML =
      '<p class="traj-empty">' + escapeHtml(err.message) + "</p>";
  }
}
async function openTraj() {
  trajEl.hidden = false;
  trajFollow = true;
  await refreshTraj();
  const url = liveUrl();
  if (!url || !currentRoomBusy()) return;
  try {
    const res = await fetch(url);
    const body = await res.json().catch(() => ({}));
    if (res.ok) mergeLiveTraj(body);
  } catch {
    /* live merge is best-effort */
  }
}
document.getElementById("traj-btn").addEventListener("click", (event) => {
  event.stopPropagation();
  if (trajEl.hidden) openTraj();
  else trajEl.hidden = true;
});
document.getElementById("traj-close").addEventListener("click", () => {
  trajEl.hidden = true;
});
document.getElementById("traj-q").addEventListener("input", () => {
  trajFollow = false;
  trajSel = 0;
  renderTrajList();
});
