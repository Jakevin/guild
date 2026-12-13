const membersPop = document.getElementById("members-pop");
function toggleMembersPop() {
  if (state.kind !== "channel") return;
  membersPop.hidden = !membersPop.hidden;
}
document.getElementById("members-btn").addEventListener("click", (event) => {
  event.stopPropagation();
  toggleMembersPop();
});
document.getElementById("members-wrap").addEventListener("click", async (event) => {
  const profile = event.target.closest("[data-bot-id]");
  if (profile && !event.target.closest("[data-remove],[data-add]")) {
    event.preventDefault();
    showBotCard(botById(profile.getAttribute("data-bot-id")), profile);
    return;
  }
  const add = event.target.closest("[data-add]");
  const kick = event.target.closest("[data-remove]");
  if (!add && !kick) return;
  if (state.kind !== "channel") return;
  event.preventDefault();
  event.stopPropagation();
  if (kick) {
    if (state.id === "channel-general") return;
    await fetch(
      "/channels/" +
        encodeURIComponent(state.id) +
        "/members/" +
        encodeURIComponent(kick.getAttribute("data-remove")),
      { method: "DELETE" },
    );
  } else {
    const res = await fetch(
      "/channels/" + encodeURIComponent(state.id) + "/members",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: add.getAttribute("data-add") }),
      },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(
        body.error || t("members.full", { max: CHANNEL_ROSTER_CAP }),
        3200,
      );
      return;
    }
  }
  await loadWorkspace();
  membersPop.hidden = false;
});

const channelMdDialog = document.getElementById("channel-md");
async function openChannelMd(event) {
  if (state.kind !== "channel") return;
  if (event) event.preventDefault();
  const [notes, memory] = await Promise.all([
    fetch("/channels/" + encodeURIComponent(state.id) + "/channel.md").then((r) => r.json()),
    fetch("/channels/" + encodeURIComponent(state.id) + "/memory.md").then((r) => r.json()),
  ]);
  document.getElementById("channel-md-body").value =
    notes && typeof notes.body === "string" ? notes.body : "";
  document.getElementById("channel-memory-body").value =
    memory && typeof memory.body === "string" ? memory.body : "";
  const channelProposal = document.getElementById("channel-memory-proposal");
  channelProposal.hidden = true;
  channelProposal.textContent = "";
  document.getElementById("channel-memory-ask").value = "";
  await fillMemoryLog(
    "/channels/" + encodeURIComponent(state.id) + "/memory.md/log",
    "channel-memory-log",
  );
  const ch = currentChannel();
  const locked = Boolean(
    ch && (ch.id === "channel-general" || ch.name === "general"),
  );
  const nameEl = document.getElementById("channel-md-name");
  nameEl.value = ch ? ch.name : "";
  nameEl.disabled = locked;
  const del = document.getElementById("channel-md-del");
  const branched = Boolean(ch && ch.parentId);
  del.hidden = locked;
  del.setAttribute("data-i18n", branched ? "branch.close" : "channel.delete");
  del.textContent = t(branched ? "branch.close" : "channel.delete");
  channelMdDialog.showModal();
}
const botMemoryDialog = document.getElementById("bot-memory");
let memoryBotId = "";
async function openBotMemory(bot) {
  if (!bot) return;
  memoryBotId = bot.id;
  const payload = await fetch(
    "/bots/" + encodeURIComponent(bot.id) + "/memory.md",
  ).then((r) => r.json());
  document.getElementById("bot-memory-body").value =
    payload && typeof payload.body === "string" ? payload.body : "";
  const botProposal = document.getElementById("bot-memory-proposal");
  botProposal.hidden = true;
  botProposal.textContent = "";
  document.getElementById("bot-memory-ask").value = "";
  await fillMemoryLog(
    "/bots/" + encodeURIComponent(bot.id) + "/memory.md/log",
    "bot-memory-log",
  );
  hideBotCard();
  botMemoryDialog.showModal();
}
async function fillMemoryLog(url, selectId) {
  const sel = document.getElementById(selectId);
  sel.innerHTML = "";
  const empty = document.createElement("option");
  empty.value = "";
  empty.textContent = t("memory.logEmpty");
  sel.appendChild(empty);
  try {
    const payload = await fetch(url).then((r) => r.json());
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    entries.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = String(item.id || "").replace(/T/, " ");
      sel.appendChild(opt);
    });
    sel.disabled = entries.length === 0;
  } catch {
    sel.disabled = true;
  }
}
async function restoreMemory(opts) {
  const sel = document.getElementById(opts.selectId);
  const id = sel && sel.value;
  if (!id) {
    showToast(t("memory.logEmpty"), 2200);
    return;
  }
  const res = await fetch(opts.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: id }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    showToast(payload.error || t("memory.restoreFailed"), 3200);
    return;
  }
  document.getElementById(opts.textareaId).value =
    payload && typeof payload.body === "string" ? payload.body : "";
  await fillMemoryLog(opts.logUrl, opts.selectId);
  showToast(t("memory.restored"), 2200);
}
async function runMemoryTidy(opts) {
  const textarea = document.getElementById(opts.textareaId);
  const button = document.getElementById(opts.buttonId);
  const proposal = document.getElementById(opts.proposalId);
  const askEl = document.getElementById(opts.askId);
  const draft = textarea.value;
  const ask = askEl ? askEl.value : "";
  if (!String(draft).trim()) {
    showToast(t("memory.tidyEmpty"), 2200);
    return;
  }
  button.disabled = true;
  button.textContent = t("memory.tidying");
  if (askEl) askEl.disabled = true;
  try {
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts.body(draft, ask)),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(payload.error || t("memory.tidyFailed"), 3200);
      return;
    }
    if (typeof payload.body === "string") textarea.value = payload.body;
    const bits = [];
    if (payload.plan) bits.push(payload.plan);
    if (Array.isArray(payload.needs) && payload.needs.length) {
      bits.push(t("memory.needs") + "\n- " + payload.needs.join("\n- "));
    }
    if (Array.isArray(payload.dropped) && payload.dropped.length) {
      bits.push(t("memory.dropped") + "\n- " + payload.dropped.join("\n- "));
    }
    if (!bits.length && typeof payload.proposal === "string" && payload.proposal.trim()) {
      bits.push(payload.proposal.trim());
    }
    if (bits.length) {
      proposal.hidden = false;
      proposal.textContent = bits.join("\n\n");
    } else {
      proposal.hidden = true;
      proposal.textContent = "";
    }
    showToast(t("memory.tidySaved"), 2200);
    if (opts.logUrl && opts.selectId) {
      await fillMemoryLog(opts.logUrl, opts.selectId);
    }
  } catch (err) {
    showToast(t("memory.tidyFailed"), 3200);
  } finally {
    button.disabled = false;
    button.textContent = t("memory.tidy");
    if (askEl) askEl.disabled = false;
  }
}
const botCard = document.getElementById("bot-card");
let cardBotId = "";
let cardAnchor = null;
function hideBotCard() {
  botCard.hidden = true;
  cardBotId = "";
  cardAnchor = null;
  const profile = document.getElementById("bot-card-profile");
  const picker = document.getElementById("bot-card-picker");
  if (profile) profile.hidden = false;
  if (picker) picker.hidden = true;
}
function placeBotCard() {
  const anchor = cardAnchor;
  if (!anchor || botCard.hidden) return;
  const rect = anchor.getBoundingClientRect();
  const width = botCard.offsetWidth || 280;
  const height = botCard.offsetHeight || 220;
  let left = rect.left;
  let top = rect.bottom + 8;
  if (left + width > window.innerWidth - 12) {
    left = window.innerWidth - width - 12;
  }
  if (left < 12) left = 12;
  if (top + height > window.innerHeight - 12) {
    top = rect.top - height - 8;
  }
  if (top < 12) top = 12;
  botCard.style.left = left + "px";
  botCard.style.top = top + "px";
}
function fillBotCardModel() {
  const btn = document.getElementById("bot-card-model");
  if (!btn) return;
  const bot = botById(cardBotId);
  const ref = botModelRef(bot);
  const name = displayName(ref);
  const spec = (() => {
    if (!ref) return null;
    const hit = allModels().find(
      (row) => row.provider === ref.provider && row.model === ref.model,
    );
    if (!hit || hit.kind === "commandcode" || hit.kind === "antigravity") return null;
    return hit.reasoning || null;
  })();
  const choices = effortChoices(spec);
  const reasonVal = clampEffort(
    ref && ref.reasoning,
    spec,
    Boolean(modelCfg && modelCfg.fast),
  );
  const reason = choices.length ? reasonLabel(reasonVal) : "";
  btn.textContent = reason ? name + " " + reason : name;
}
function setBotCardPicker(on) {
  const profile = document.getElementById("bot-card-profile");
  const picker = document.getElementById("bot-card-picker");
  if (profile) profile.hidden = Boolean(on);
  if (picker) picker.hidden = !on;
  if (on) {
    const q = document.getElementById("bot-card-model-q");
    if (q) q.value = "";
    renderBotCardModels();
    if (q) q.focus();
  }
  placeBotCard();
}
function showBotCard(bot, anchor) {
  if (!bot || !anchor) return;
  cardBotId = bot.id;
  cardAnchor = anchor;
  document.getElementById("bot-card-av").textContent = initials(bot.name);
  document.getElementById("bot-card-av").style.background = hue(bot.handle);
  document.getElementById("bot-card-name").textContent = bot.name;
  document.getElementById("bot-card-handle").textContent = "@" + bot.handle;
  document.getElementById("bot-card-bio").textContent =
    bot.oneLiner || "";
  document.getElementById("bot-card-dm").setAttribute("href", "#d/" + bot.id);
  document.getElementById("bot-card-bare").setAttribute("href", "#b/" + bot.id);
  document.getElementById("bot-card-edit").setAttribute(
    "href",
    "/edit/" + encodeURIComponent(bot.id),
  );
  fillBotCardModel();
  const profile = document.getElementById("bot-card-profile");
  const picker = document.getElementById("bot-card-picker");
  if (profile) profile.hidden = false;
  if (picker) picker.hidden = true;
  botCard.hidden = false;
  placeBotCard();
}
document.getElementById("head-id").addEventListener("click", (event) => {
  if (state.kind === "channel") {
    openChannelMd(event);
    return;
  }
  event.preventDefault();
  const bot = botById(state.id);
  if (bot) showBotCard(bot, event.currentTarget);
});
document.getElementById("thread").addEventListener("click", (event) => {
  if (
    event.target.closest(
      "[data-live-stop], [data-live-pause], [data-live-continue], [data-live-steer], [data-live-computer-allow], [data-live-computer-deny]",
    )
  )
    return;
  const av = event.target.closest(
    ".avatar[data-bot-id], button.name[data-bot-id]",
  );
  if (!av) return;
  event.preventDefault();
  const bot = botById(av.getAttribute("data-bot-id"));
  showBotCard(bot, av);
});
document.getElementById("bot-card-dm").addEventListener("click", () => {
  hideBotCard();
});
document.getElementById("bot-card-bare").addEventListener("click", () => {
  hideBotCard();
});
document.getElementById("bot-card-del").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  deleteBot(cardBotId).catch((err) => showToast(err.message));
});
document.addEventListener("click", (event) => {
  if (!membersPop.hidden && !event.target.closest("#members-wrap")) {
    membersPop.hidden = true;
  }
  if (botCard.hidden) return;
  if (event.target.closest("#bot-card")) return;
  if (event.target.closest("[data-bot-id]")) return;
  if (event.target.closest("#head-id")) return;
  hideBotCard();
});
document.getElementById("channel-md-cancel").addEventListener("click", () => {
  channelMdDialog.close();
});
document.getElementById("channel-md-save").addEventListener("click", async () => {
  const ch = currentChannel();
  const locked = Boolean(
    ch && (ch.id === "channel-general" || ch.name === "general"),
  );
  const name = document.getElementById("channel-md-name").value.trim();
  if (!locked) {
    if (!name) {
      alert(t("channel.nameRequired"));
      return;
    }
    const renamed = await fetch("/channels/" + encodeURIComponent(state.id), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!renamed.ok) {
      const payload = await renamed.json().catch(() => ({}));
      alert(payload.error || t("saveFailed"));
      return;
    }
  }
  const notes = document.getElementById("channel-md-body").value;
  const memory = document.getElementById("channel-memory-body").value;
  const [notesRes, memoryRes] = await Promise.all([
    fetch("/channels/" + encodeURIComponent(state.id) + "/channel.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: notes }),
    }),
    fetch("/channels/" + encodeURIComponent(state.id) + "/memory.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: memory }),
    }),
  ]);
  if (!notesRes.ok) {
    const payload = await notesRes.json().catch(() => ({}));
    alert(payload.error || t("saveFailed"));
    return;
  }
  if (!memoryRes.ok) {
    const payload = await memoryRes.json().catch(() => ({}));
    alert(payload.error || t("saveFailed"));
    return;
  }
  channelMdDialog.close();
  await loadWorkspace();
});
function startChannelMemoryTidy() {
  if (state.kind !== "channel") return;
  runMemoryTidy({
    url: "/channels/" + encodeURIComponent(state.id) + "/memory.md/tidy",
    textareaId: "channel-memory-body",
    buttonId: "channel-memory-tidy",
    proposalId: "channel-memory-proposal",
    askId: "channel-memory-ask",
    logUrl: "/channels/" + encodeURIComponent(state.id) + "/memory.md/log",
    selectId: "channel-memory-log",
    body: (draft, ask) => ({
      body: draft,
      ask,
      channelMd: document.getElementById("channel-md-body").value,
    }),
  });
}
function startBotMemoryTidy() {
  if (!memoryBotId) return;
  runMemoryTidy({
    url: "/bots/" + encodeURIComponent(memoryBotId) + "/memory.md/tidy",
    textareaId: "bot-memory-body",
    buttonId: "bot-memory-tidy",
    proposalId: "bot-memory-proposal",
    askId: "bot-memory-ask",
    logUrl: "/bots/" + encodeURIComponent(memoryBotId) + "/memory.md/log",
    selectId: "bot-memory-log",
    body: (draft, ask) => ({ body: draft, ask }),
  });
}
document.getElementById("channel-memory-tidy").addEventListener("click", startChannelMemoryTidy);
document.getElementById("bot-memory-tidy").addEventListener("click", startBotMemoryTidy);
document.getElementById("channel-memory-restore").addEventListener("click", () => {
  if (state.kind !== "channel") return;
  restoreMemory({
    url: "/channels/" + encodeURIComponent(state.id) + "/memory.md/restore",
    logUrl: "/channels/" + encodeURIComponent(state.id) + "/memory.md/log",
    selectId: "channel-memory-log",
    textareaId: "channel-memory-body",
  });
});
document.getElementById("bot-memory-restore").addEventListener("click", () => {
  if (!memoryBotId) return;
  restoreMemory({
    url: "/bots/" + encodeURIComponent(memoryBotId) + "/memory.md/restore",
    logUrl: "/bots/" + encodeURIComponent(memoryBotId) + "/memory.md/log",
    selectId: "bot-memory-log",
    textareaId: "bot-memory-body",
  });
});
document.getElementById("channel-memory-ask").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  startChannelMemoryTidy();
});
document.getElementById("bot-memory-ask").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  startBotMemoryTidy();
});
document.getElementById("bot-memory-cancel").addEventListener("click", () => {
  botMemoryDialog.close();
});
document.getElementById("bot-memory-save").addEventListener("click", async () => {
  if (!memoryBotId) return;
  const body = document.getElementById("bot-memory-body").value;
  const res = await fetch(
    "/bots/" + encodeURIComponent(memoryBotId) + "/memory.md",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: body }),
    },
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(payload.error || t("saveFailed"));
    return;
  }
  botMemoryDialog.close();
});
document.getElementById("bot-card-memory").addEventListener("click", (event) => {
  event.preventDefault();
  const handle = document.getElementById("bot-card-handle").textContent.replace(/^@/, "");
  const bot = state.bots.find((item) => item.handle === handle);
  openBotMemory(bot);
});
document.getElementById("bot-card-model").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  setBotCardPicker(true);
});
document.getElementById("bot-card-picker-back").addEventListener("click", (event) => {
  event.preventDefault();
  setBotCardPicker(false);
});
document.getElementById("bot-card-model-q").addEventListener("input", () => {
  renderBotCardModels();
});
document.getElementById("bot-card-model-q").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
  event.stopPropagation();
});
document.getElementById("bot-card-model-list").addEventListener("click", async (event) => {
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
  const ok = await applyChatModel(
    { provider: row.provider, model: row.model },
    cardBotId,
  );
  if (ok) setBotCardPicker(false);
});
document.getElementById("channel-md-del").addEventListener("click", async () => {
  const ch = currentChannel();
  try {
    if (ch && ch.parentId) await closeBranch(state.id, ch);
    else await deleteChannel(state.id, ch && ch.name);
    channelMdDialog.close();
  } catch (err) {
    alert(err.message);
  }
});
const dialog = document.getElementById("invite");
function openInvite() {
  if (state.kind !== "channel") return;
  const ch = currentChannel();
  const taken = new Set((ch && ch.memberIds) || []);
  const available = state.bots.filter((bot) => !bot.main && !taken.has(bot.id));
  const open = Math.max(
    0,
    CHANNEL_ROSTER_CAP - ((ch && ch.memberIds && ch.memberIds.length) || 0),
  );
  const full = !isGeneralChannel(ch) && open === 0;
  document.getElementById("pick").innerHTML = full
    ? '<p class="meta">' + t("members.full", { max: CHANNEL_ROSTER_CAP }) + "</p>"
    : available.length
    ? available
        .map(
          (bot) =>
            '<label><input type="checkbox" name="bot" value="' +
            escapeHtml(bot.id) +
            '" />' +
            escapeHtml(bot.name) +
            " @" +
            escapeHtml(bot.handle) +
            "</label>",
        )
        .join("")
    : '<p class="meta">' + t("members.allIn") + "</p>";
  dialog.showModal();
}
document.getElementById("invite-cancel").addEventListener("click", () => dialog.close());
document.getElementById("invite-save").addEventListener("click", async () => {
  const ids = [...document.querySelectorAll('#pick input[name="bot"]:checked')].map(
    (el) => el.value,
  );
  for (const botId of ids) {
    const res = await fetch(
      "/channels/" + encodeURIComponent(state.id) + "/members",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId }),
      },
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      showToast(
        body.error || t("members.full", { max: CHANNEL_ROSTER_CAP }),
        3200,
      );
      break;
    }
  }
  dialog.close();
  await loadWorkspace();
});
