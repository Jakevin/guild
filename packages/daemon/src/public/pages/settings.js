let data = {
  default: null,
  reasoning: "medium",
  fast: false,
  aux: {},
  auxRoles: [],
  providers: [],
  subscriptions: [],
  webBridges: [],
  picker: [],
  recent: [],
  groups: {},
  freeScan: null,
  active: null,
};
let pendingOauth = null;
let pendingWeb = null;
let auxRole = null;
let keyTab = 0;
let subTab = "";
let openKind = "";
let openGroup = "";
const PRESETS = {
  "opencode-free": {
    id: "opencode-free",
    name: "OpenCode Free",
    baseUrl: "https://opencode.ai/zen/v1",
    api: "openai-completions",
    apiKey: "",
    models: [
      { id: "muse-spark-1.2-contributor-free", name: "Muse Spark 1.2 Contributor Free" },
      { id: "laguna-s-2.1-free", name: "Laguna S 2.1 Free" },
      { id: "mimo-v2.5-free", name: "Mimo V2.5 Free" },
    ],
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    api: "openai-completions",
    apiKey: "$OPENAI_API_KEY",
    models: [{ id: "gpt-4.1-mini", name: "GPT-4.1 mini" }, { id: "gpt-4.1", name: "GPT-4.1" }],
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
    apiKey: "$ANTHROPIC_API_KEY",
    models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
  },
  xai: {
    id: "xai",
    name: "xAI",
    baseUrl: "https://api.x.ai/v1",
    api: "openai-completions",
    apiKey: "$XAI_API_KEY",
    models: [{ id: "grok-4.6", name: "Grok 4.6" }, { id: "grok-4-fast", name: "Grok 4 Fast" }],
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    apiKey: "$OPENROUTER_API_KEY",
    models: [{ id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4" }],
  },
  ollama: {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    api: "openai-completions",
    apiKey: "ollama",
    models: [{ id: "llama3.1:8b", name: "Llama 3.1 8B" }],
  },
  google: {
    id: "google",
    name: "Google AI Studio",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    api: "openai-completions",
    apiKey: "$GEMINI_API_KEY",
    models: [{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" }],
  },
  groq: {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    api: "openai-completions",
    apiKey: "$GROQ_API_KEY",
    models: [{ id: "llama-3.3-70b-versatile", name: "Llama 3.3 70B" }],
  },
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
    apiKey: "$DEEPSEEK_API_KEY",
    models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }],
  },
  custom: {
    id: "custom",
    name: "Custom",
    baseUrl: "https://api.example.com/v1",
    api: "openai-completions",
    apiKey: "",
    models: [{ id: "my-model", name: "" }],
  },
};

const { escapeHtml, showToast } = window.GuildShared;
function flash(kind, text) {
  const el = document.getElementById("flash");
  if (kind === "health" || kind === "ok") {
    el.className = "muted";
    el.textContent = "";
    showToast(text);
    return;
  }
  el.className = kind;
  el.textContent = text;
}
function webBridgeError(code) {
  if (!code) return "";
  const key = "error." + String(code);
  const msg = t(key);
  return msg !== key ? msg : String(code);
}
function pickerGroups() {
  return data.picker || [];
}
function pickerLabel(p) {
  if (p && p.kind === "web-bridge" && p.id === "freebuff-chat") {
    return t("settings.freebuffChat");
  }
  if (p && p.kind === "commandcode") return t("settings.commandCode");
  if (p && p.kind === "antigravity") return t("settings.antigravity");
  return (p && p.name) || (p && p.id) || "";
}
function fillSelect(sel, groups, preferred) {
  sel.innerHTML = groups
    .map((p) => {
      const mark = p.ready ? "" : t("settings.notLoggedIn");
      return (
        '<option value="' +
        escapeHtml(p.id) +
        '"' +
        (p.ready ? "" : " data-locked=1") +
        ">" +
        escapeHtml(pickerLabel(p) + mark) +
        "</option>"
      );
    })
    .join("");
  const pid = (preferred && preferred.provider) || groups.find((p) => p.ready)?.id || groups[0]?.id || "";
  if (pid) sel.value = pid;
  fillModels(sel, document.getElementById(sel.id === "provider" ? "model" : "aux-model"), preferred);
  updatePickerHint(sel);
}
function fillModels(psel, msel, preferred) {
  const group = pickerGroups().find((p) => p.id === psel.value);
  msel.innerHTML = ((group && group.models) || [])
    .map(
      (m) =>
        '<option value="' +
        escapeHtml(m.id) +
        '">' +
        escapeHtml(prettyModelName(m.id, m.name)) +
        "</option>",
    )
    .join("");
  if (preferred && preferred.provider === psel.value) msel.value = preferred.model;
  if (psel.id === "provider") fillReasoning();
  updatePickerHint(psel);
}
function updatePickerHint(psel) {
  if (psel && psel.id && psel.id !== "pick") return;
  const hint = document.getElementById("picker-hint");
  if (!hint) return;
  const ref = currentRef();
  const group = pickerGroups().find((p) => p.id === (ref && ref.provider));
  if (group && group.kind === "web-bridge") {
    hint.hidden = false;
    hint.textContent = t("settings.freebuffChatHint");
  } else if (group && group.kind === "commandcode") {
    hint.hidden = false;
    hint.textContent = t("settings.commandCodeHint");
  } else if (group && group.kind === "antigravity") {
    hint.hidden = false;
    hint.textContent = t("settings.antigravityHint");
  } else if (group && group.kind === "group") {
    hint.hidden = false;
    hint.textContent = t("settings.groupsHint");
  } else if (group && group.id === "free") {
    hint.hidden = false;
    hint.textContent = freeHintText();
  } else {
    hint.hidden = true;
    hint.textContent = "";
  }
}
function reasonLabel(value) {
  if (value === "none") return t("reason.none");
  if (value === "minimal") return t("reason.min");
  if (value === "low") return t("reason.low");
  if (value === "medium") return t("reason.mid");
  if (value === "high") return t("reason.high");
  if (value === "xhigh") return t("reason.xhigh");
  if (value === "max") return t("reason.max");
  return value || "";
}
function fillReasoning() {
  const sel = document.getElementById("reasoning");
  const wrap = document.getElementById("reasoning-wrap");
  const ref = currentRef();
  const group = pickerGroups().find((p) => p.id === (ref && ref.provider));
  const model = ((group && group.models) || []).find(
    (m) => m.id === (ref && ref.model),
  );
  const spec =
    group && (group.kind === "commandcode" || group.kind === "antigravity")
      ? null
      : (model && model.reasoning) || null;
  const raw = spec && spec.supportedEfforts;
  const choices = raw && raw.length
    ? spec.mandatory
      ? raw.filter((key) => key !== "none")
      : raw.slice()
    : [];
  sel.innerHTML = choices
    .map(
      (value) =>
        '<option value="' +
        escapeHtml(value) +
        '">' +
        escapeHtml(reasonLabel(value)) +
        "</option>",
    )
    .join("");
  const want = data.reasoning;
  if (want && choices.indexOf(want) >= 0) sel.value = want;
  else if (spec && spec.defaultEffort && choices.indexOf(spec.defaultEffort) >= 0) {
    sel.value = spec.defaultEffort;
  } else if (choices.indexOf("medium") >= 0) sel.value = "medium";
  else if (choices.indexOf("high") >= 0) sel.value = "high";
  else if (choices.indexOf("low") >= 0) sel.value = "low";
  else if (choices.length) sel.value = choices[0];
  if (wrap) wrap.hidden = !choices.length;
}
function currentRef() {
  const sel = document.getElementById("pick");
  if (!sel) return null;
  const parts = String(sel.value || "").split("\u001f");
  if (!parts[0] || !parts[1]) return null;
  return { provider: parts[0], model: parts[1] };
}
function fillPick() {
  const sel = document.getElementById("pick");
  if (!sel) return;
  const current = data.default;
  sel.innerHTML = pickerGroups()
    .map((p) => {
      const models = p.models || [];
      if (!models.length) {
        return (
          '<option value="' +
          escapeHtml(p.id) +
          '\u001f" disabled>' +
          escapeHtml(pickerLabel(p) + t("settings.notLoggedIn")) +
          "</option>"
        );
      }
      return models
        .map((m) => {
          const on = current && current.provider === p.id && current.model === m.id;
          const name = prettyModelName(m.id, m.name);
          const label = p.id === "free" ? name : pickerLabel(p) + " / " + name;
          return (
            '<option value="' +
            escapeHtml(p.id + "\u001f" + m.id) +
            '"' +
            (on ? " selected" : "") +
            ">" +
            escapeHtml(label) +
            (p.ready ? "" : escapeHtml(t("settings.notLoggedIn"))) +
            "</option>"
          );
        })
        .join("");
    })
    .join("");
  fillReasoning();
  updatePickerHint();
}
function groupReady(id) {
  return Boolean((data.picker || []).find((p) => p.id === id && p.ready));
}
function prettyModelName(id, given) {
  const raw = String(id || "");
  const label = String(given || "").trim();
  if (label && label !== raw) return label;
  const core = (raw.split("/").pop() || raw).trim();
  const spaced = core
    .replace(/[:_]+/g, "-")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!spaced) return raw;
  return spaced.replace(/\b([a-z])/g, function (ch) {
    return ch.toUpperCase();
  });
}
function modelLabel(ref) {
  if (!ref || !ref.provider || !ref.model) return t("settings.noDefault");
  const group = pickerGroups().find((p) => p.id === ref.provider);
  const hit = ((group && group.models) || []).find((m) => m.id === ref.model);
  const name = prettyModelName(ref.model, hit && hit.name);
  const vendor = pickerLabel(group) || ref.provider;
  return name + " · " + vendor;
}
function modelWire(ref) {
  if (!ref || !ref.provider || !ref.model) return "";
  return ref.provider + " / " + ref.model;
}
function effectiveAux(roleId) {
  const own = (data.aux || {})[roleId];
  if (own && own.provider && own.model) {
    return { ref: own, inherited: false };
  }
  return { ref: data.default, inherited: true };
}
function uniqueId(base) {
  const used = new Set((data.providers || []).map((p) => p.id));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(base + "-" + n)) n += 1;
  return base + "-" + n;
}
function accountCard(s, kind) {
  const badge = s.connected || s.ready
    ? '<span class="badge">' + t("settings.connected") + "</span>"
    : s.pending
      ? '<span class="badge wait">' + t("settings.pending") + "</span>"
      : "";
  const id = escapeHtml(s.id);
  let actions;
  if (kind === "commandcode") {
    const paste = s.connected || s.ready
      ? ""
      : '<input type="text" data-cc-key spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="user_… / $COMMAND_CODE_API_KEY" />' +
        '<button type="button" class="secondary" data-cc-save>' + t("settings.saveKey") + "</button>";
    const sync =
      '<button type="button" class="secondary" data-cc-sync>' + t("settings.sync") + "</button>";
    actions = (s.connected || s.ready
      ? '<button type="button" class="secondary" data-cc-logout="' + id + '">' + t("settings.logout") + "</button>"
      : '<button type="button" data-cc-login="' + id + '">' + t("settings.connect") + "</button>") + paste + sync;
  } else if (kind === "antigravity") {
    actions =
      '<button type="button" class="secondary" data-agy-sync>' +
      t("settings.sync") +
      "</button>";
  } else if (kind === "web-bridge") {
    const doctor =
      '<button type="button" class="secondary" data-web-doctor="' +
      id +
      '">' +
      t("settings.doctor") +
      "</button>";
    actions = s.connected || s.ready
      ? '<button type="button" class="secondary" data-web-logout="' +
        id +
        '">' +
        t("settings.logout") +
        "</button>" +
        doctor
      : '<button type="button" data-web-login="' +
        id +
        '">' +
        t("settings.connect") +
        "</button>" +
        doctor;
  } else {
    actions = s.connected || s.ready
      ? '<button type="button" class="secondary" data-logout="' + s.id + '">' + t("settings.logout") + "</button>"
      : '<button type="button" data-login="' + s.id + '">' + t("settings.connect") + "</button>";
  }
  const title = kind === "web-bridge" ? t("settings.freebuffChat") : kind === "commandcode" ? t("settings.commandCode") : kind === "antigravity" ? t("settings.antigravity") : s.name;
  const hint = kind === "web-bridge" ? t("settings.freebuffChatHint") : kind === "commandcode" ? t("settings.commandCodeHint") : kind === "antigravity" ? t("settings.antigravityHint") : (s.hint || "");
  const loginHint = kind === "web-bridge" ? t("settings.freebuffLoginHint") : kind === "commandcode" ? t("settings.commandCodeLoginHint") : kind === "antigravity" ? t("settings.antigravityLoginHint") : (s.loginHint || "");
  const row =
    '<div class="account"><div class="account-copy"><strong>' +
    escapeHtml(title) +
    badge +
    "</strong><span class='sub'>" +
    escapeHtml(hint) +
    (s.importHint ? " · " + escapeHtml(s.importHint) : "") +
    "</span>" +
    (loginHint ? '<p class="warn">' + escapeHtml(loginHint) + "</p>" : "") +
    "</div><div class='account-act'>" +
    actions +
    "</div></div>";
  return '<div class="account-block">' + row + accountModelsHtml(s, kind) + "</div>";
}
function accountList() {
  return (data.subscriptions || [])
    .map((s) => ({ s: s, kind: "oauth" }))
    .concat(data.commandCode ? [{ s: data.commandCode, kind: "commandcode" }] : [])
    .concat(data.antigravity ? [{ s: data.antigravity, kind: "antigravity" }] : [])
    .concat((data.webBridges || []).map((s) => ({ s: s, kind: "web-bridge" })));
}
function accountTabId(item) {
  if (!item) return "";
  if (item.kind === "commandcode") return "commandcode";
  if (item.kind === "antigravity") return "antigravity";
  return item.s.pickerId || item.s.id || "";
}
function accountTabTitle(item) {
  if (item.kind === "web-bridge") return t("settings.freebuffChat");
  if (item.kind === "commandcode") return t("settings.commandCode");
  if (item.kind === "antigravity") return t("settings.antigravity");
  return item.s.name || item.s.id || "";
}
function accountTabBadge(item) {
  if (item.s.connected || item.s.ready) {
    return '<span class="badge">' + t("settings.connected") + "</span>";
  }
  if (item.s.pending) {
    return '<span class="badge wait">' + t("settings.pending") + "</span>";
  }
  return "";
}
function accountModelsHtml(s, kind) {
  const catalog = s.catalog || s.models || [];
  if (!(s.connected || s.ready) || !catalog.length) return "";
  const provider = kind === "commandcode" ? "commandcode" : kind === "antigravity" ? "antigravity" : s.pickerId || s.id;
  const shown = s.shownIds;
  const modelOn = (m) => !shown || shown.indexOf(m.id) >= 0;
  const allOn = !shown || catalog.every(modelOn);
  const nOn = catalog.filter(modelOn).length;
  const ordered = catalog.slice().sort((a, b) => (modelOn(a) ? 0 : 1) - (modelOn(b) ? 0 : 1));
  const bar =
    '<label class="account-models-bar"><input type="checkbox" data-shown-all="' +
    escapeHtml(provider) +
    '"' +
    (allOn ? " checked" : "") +
    " /><span>" +
    t("settings.selectAll") +
    " · " +
    t("settings.accountModels") +
    '</span><span class="account-models-count">' +
    nOn +
    " / " +
    catalog.length +
    "</span></label>";
  const rows = ordered
    .map((m) => {
      const on = modelOn(m);
      const idx = catalog.indexOf(m);
      return (
        '<label class="account-model' +
        (on ? " is-on" : "") +
        '"><input type="checkbox" data-shown-id="' +
        escapeHtml(provider) +
        '" data-shown="' +
        escapeHtml(m.id) +
        '" data-shown-i="' +
        idx +
        '"' +
        (on ? " checked" : "") +
        ' /><span class="name"><b>' +
        escapeHtml(prettyModelName(m.id, m.name)) +
        "</b><small>" +
        escapeHtml(m.id) +
        "</small></span></label>"
      );
    })
    .join("");
  return (
    '<div class="account-models' +
    (catalog.length > 8 ? " is-long" : "") +
    '" data-shown-box="' +
    escapeHtml(provider) +
    '">' +
    bar +
    rows +
    "</div>"
  );
}
function renderPicker() {
  fillPick();
  fillReasoning();
  document.getElementById("fast").checked = Boolean(data.fast);
  const mainNow = document.getElementById("main-now");
  if (mainNow) {
    mainNow.textContent = t("settings.currentMain", {
      name: modelLabel(data.default),
    });
  }
  const decideNow = document.getElementById("decide-now");
  if (decideNow) {
    const own = (data.aux || {}).classifier;
    decideNow.textContent = t("settings.decideNow", {
      name: own && own.provider && own.model ? modelLabel(own) : t("settings.decideInherit"),
    });
  }
  const rows = (data.auxRoles || [])
    .map((role) => {
      const eff = effectiveAux(role.id);
      const title = role.id === "classifier" ? t("settings.decide") : role.name;
      const hint = role.id === "classifier" ? t("settings.decideShort") : role.hint;
      const revert = eff.inherited
        ? ""
        : '<button type="button" class="linkish" data-aux-main="' +
          role.id +
          '">' +
          t("settings.useMain") +
          "</button>";
      const source = eff.inherited
        ? '<span class="badge">' + t("settings.inherited") + "</span>"
        : '<span class="badge wait">' + t("settings.override") + "</span>";
      const wire = modelWire(eff.ref);
      return (
        '<div class="aux-row">' +
        '<div class="aux-task"><strong>' +
        escapeHtml(title) +
        '</strong><span class="tag">' +
        escapeHtml(hint) +
        "</span></div>" +
        '<div class="aux-now"><b>' +
        escapeHtml(modelLabel(eff.ref)) +
        "</b>" +
        (wire ? '<span class="id">' + escapeHtml(wire) + "</span>" : "") +
        "</div>" +
        '<div class="aux-act">' +
        source +
        revert +
        '<button type="button" class="linkish" data-aux-change="' +
        role.id +
        '">' +
        t("settings.change") +
        "</button></div></div>"
      );
    })
    .join("");
  document.getElementById("aux").innerHTML =
    '<div class="aux-head-row"><span>' +
    t("settings.task") +
    "</span><span>" +
    t("settings.using") +
    "</span><span></span></div>" +
    rows;
}
function maskApiKey(value) {
  const key = String(value || "");
  if (key.length <= 10) return key;
  return key.slice(0, 5) + "…" + key.slice(-5);
}
function freeScanLine() {
  const scan = data && data.freeScan;
  if (!scan || !scan.checkedAt) return "";
  const when = new Date(scan.checkedAt);
  const label = Number.isNaN(when.getTime())
    ? String(scan.checkedAt)
    : when.toLocaleString();
  let line = t("settings.freeScan", {
    when: label,
    free: scan.freeCount || 0,
    eligible: scan.eligibleCount || 0,
  });
  if (typeof scan.added === "number" && typeof scan.removed === "number") {
    line +=
      " " +
      t("settings.freeScanChanges", {
        added: scan.added,
        removed: scan.removed,
      });
  }
  return line;
}
function freeHintText() {
  const extra = freeScanLine();
  return extra ? t("settings.freeHint") + " " + extra : t("settings.freeHint");
}
function isOpenCodeFree(id) {
  return id === "opencode-free" || id === "opencode_free";
}
function isFree(id) {
  return id === "free" || id === "kilo-free" || id === "kilo" || id === "kilo_free";
}
function isKeylessProvider(id) {
  return isOpenCodeFree(id) || isFree(id);
}
function storedBadge(p) {
  if (isKeylessProvider(p.id)) {
    return '<span class="badge">' + t("settings.keyless") + "</span>";
  }
  if (p.stored === "env") return '<span class="badge">env</span>';
  if (p.stored === "literal") return '<span class="badge">' + t("settings.filled") + "</span>";
  return '<span class="badge empty">' + t("settings.emptyKey") + "</span>";
}
function probeFor(id) {
  return ((data.probe || []).find((row) => row.id === id) || null);
}
function probeBadge(id) {
  const row = probeFor(id);
  if (!row) return "";
  if (row.ok && row.status === 429) {
    return '<span class="badge wait probe-flag">' + t("settings.probeBusy") + "</span>";
  }
  if (row.ok) return '<span class="badge probe-flag">' + t("settings.probeOk") + "</span>";
  return '<span class="badge empty probe-flag">' + t("settings.probeFail") + "</span>";
}
function probeHint(provider) {
  const ids = new Set(((provider && provider.models) || []).map((model) => model.id));
  const probe = (data.probe || []).filter((row) => ids.has(row.id));
  if (!probe.length) return "";
  const skip = probe.filter((row) => !row.ok);
  if (!skip.length) return "";
  return (
    '<p class="hint">' +
    t("settings.syncedSkip", {
      ok: probe.filter((row) => row.ok).length,
      names: skip.map((row) => row.id).join("、"),
    }) +
    "</p>"
  );
}
function parseEffortInput(raw) {
  return String(raw || "")
    .split(/[,，\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^[a-z][a-z0-9_-]{0,31}$/.test(item))
    .filter((item, i, all) => all.indexOf(item) === i);
}
function effortField(p, m, index, i) {
  if (isKeylessProvider(p.id)) return "";
  const catalog = m.catalogEfforts || [];
  const lab =
    '<span class="effort-lab">' + escapeHtml(t("settings.efforts")) + "</span>";
  if (catalog.length) {
    return (
      '<p class="effort-catalog">' +
      lab +
      " · " +
      escapeHtml(t("settings.effortsCatalog")) +
      " · " +
      escapeHtml(catalog.join(", ")) +
      "</p>"
    );
  }
  const manual = (m.manualEfforts || []).join(", ");
  return (
    lab +
    '<input data-p="' +
    index +
    '" data-m="' +
    i +
    '" data-f="efforts" value="' +
    escapeHtml(manual) +
    '" placeholder="' +
    escapeHtml(t("settings.effortsPlaceholder")) +
    '" spellcheck="false" autocomplete="off" />'
  );
}
function cardHtml(p, index) {
  const lock = isKeylessProvider(p.id);
  const ro = lock ? " readonly" : "";
  const modelRo = isFree(p.id) ? " readonly" : "";
  const models = (p.models || [])
    .map((m, i) => {
      return (
        '<div class="model-row"><input data-p="' + index + '" data-m="' + i +
        '" data-f="id" value="' + escapeHtml(m.id || "") +
        '" placeholder="model id"' + modelRo + ' /><input data-p="' + index + '" data-m="' + i +
        '" data-f="name" value="' + escapeHtml(m.name || "") +
        '" placeholder="' + t("settings.displayName") + '"' + modelRo + " />" +
        probeBadge(m.id) +
        (isFree(p.id)
          ? ""
          : '<button type="button" class="secondary" data-del-model="' +
            index + ":" + i + '">×</button>') +
        effortField(p, m, index, i) +
        "</div>"
      );
    })
    .join("");
  return (
    '<div class="provider-card" data-index="' + index + '">' +
    '<div class="card-head"><h3>' + escapeHtml(p.name || p.id) + storedBadge(p) +
    "</h3>" +
    (lock
      ? ""
      : '<button type="button" class="secondary" data-del-provider="' + index + '">' + t("settings.delete") + "</button>") +
    "</div>" +
    "<label>ID</label><input data-p=\"" + index + '" data-f="id" value="' + escapeHtml(p.id) + '"' + ro + " />" +
    "<label>" + t("settings.name") + "</label><input data-p=\"" + index + '" data-f="name" value="' + escapeHtml(p.name || "") + '"' + ro + " />" +
    "<label>baseUrl</label><input data-p=\"" + index + '" data-f="baseUrl" value="' + escapeHtml(p.baseUrl || "") + '"' + ro + " />" +
    '<div class="row-2"><div><label>API</label><select data-p="' + index + '" data-f="api"' +
    (lock ? " disabled" : "") + ">" +
    '<option value="openai-completions"' + (p.api !== "anthropic-messages" && p.api !== "openai-responses" ? " selected" : "") + ">openai-completions</option>" +
    '<option value="anthropic-messages"' + (p.api === "anthropic-messages" ? " selected" : "") + ">anthropic-messages</option>" +
    '<option value="openai-responses"' + (p.api === "openai-responses" ? " selected" : "") + ">openai-responses</option></select></div>" +
    (isKeylessProvider(p.id)
      ? '<div><label>API key</label><p class="hint">' + t("settings.keyless") + "</p></div>"
      : '<div><label>API key</label><input type="text" data-p="' + index + '" data-f="apiKey" spellcheck="false" autocomplete="off" autocapitalize="off" value="' +
        escapeHtml(p.apiKeyPreview || "") + '" placeholder="$ENV_VAR 或 sk-…" /></div>') +
    "</div>" +
    (isKeylessProvider(p.id)
      ? ""
      : "<label>" +
        t("settings.spareKeys") +
        '</label><textarea data-p="' +
        index +
        '" data-f="keys" rows="2" spellcheck="false" autocomplete="off">' +
        escapeHtml((p.keysPreview || []).join("\n")) +
        '</textarea><p class="hint">' +
        t("settings.spareKeysHint") +
        "</p>") +
    (isOpenCodeFree(p.id)
      ? '<p class="hint">' + t("settings.opencodeFreeHint") + "</p>"
      : isFree(p.id)
        ? '<p class="hint">' + escapeHtml(freeHintText()) + "</p>"
        : "") +
    '<div class="model-head"><label>' + t("model") + "</label>" +
    (isOpenCodeFree(p.id)
      ? '<button type="button" class="sync-free" data-sync-free="1"><span class="sync-ico" aria-hidden="true">↻</span>' + t("settings.sync") + "</button>"
      : "") +
    "</div>" +
    models +
    (lock
      ? ""
      : '<p class="hint effort-hint">' + t("settings.effortsHint") + "</p>") +
    (isOpenCodeFree(p.id) ? probeHint(p) : "") +
    (isFree(p.id)
      ? ""
      : '<button type="button" class="secondary" data-add-model="' + index + '" style="margin-top:0.55rem">' + t("settings.addModel") + "</button>") +
    '<div class="card-foot"><p class="hint">' +
    t(isKeylessProvider(p.id) ? "settings.saveKeylessHint" : "settings.saveKeyHint") +
    "</p>" +
    '<button type="button" data-save-keys="' + index + '">' +
    t("settings.saveKey") +
    "</button></div></div>"
  );
}
function flushVisibleCard() {
  const card = document.querySelector("#providers .provider-card");
  if (!card) return;
  const index = Number(card.getAttribute("data-index"));
  const p = (data.providers || [])[index];
  if (!p) return;
  const id = card.querySelector('[data-f="id"]').value.trim();
  if (isOpenCodeFree(p.id) || isOpenCodeFree(id)) {
    p.id = "opencode-free";
    p.name = "OpenCode Free";
    p.baseUrl = "https://opencode.ai/zen/v1";
    p.api = "openai-completions";
  } else if (isFree(p.id) || isFree(id)) {
    p.id = "free";
    p.name = "Free";
    p.baseUrl = "https://api.kilo.ai/api/gateway";
    p.api = "openai-completions";
    p.models = [{ id: "free", name: "Free" }];
    return;
  } else {
    if (id) p.id = id;
    p.name = card.querySelector('[data-f="name"]').value.trim();
    p.baseUrl = card.querySelector('[data-f="baseUrl"]').value.trim();
    p.api = card.querySelector('[data-f="api"]').value;
  }
  const keyEl = card.querySelector('[data-f="apiKey"]');
  const key = keyEl ? keyEl.value.trim() : "";
  if (key && key !== (p.apiKeyPreview || "")) {
    p.apiKey = key;
    p.apiKeyPreview = maskApiKey(key);
  }
  const keysEl = card.querySelector('[data-f="keys"]');
  if (keysEl) {
    const blob = keysEl.value.replace(/\r/g, "").trim();
    const preview = (p.keysPreview || []).join("\n");
    if (blob !== preview) {
      p.keys = blob ? blob.split("\n").map((line) => line.trim()).filter(Boolean) : [];
    }
  }
  const models = [];
  card.querySelectorAll(".model-row").forEach((row) => {
    const mid = row.querySelector('[data-f="id"]').value.trim();
    if (!mid) return;
    const effortsEl = row.querySelector('[data-f="efforts"]');
    const efforts = effortsEl ? parseEffortInput(effortsEl.value) : [];
    const next = {
      id: mid,
      name: row.querySelector('[data-f="name"]').value.trim(),
    };
    if (effortsEl && efforts.length) {
      next.reasoning = { supportedEfforts: efforts };
    }
    models.push(next);
  });
  p.models = models;
}
function snapshotProviders() {
  const providers = {};
  (data.providers || []).forEach((p) => {
    if (!p.id) return;
    providers[p.id] = {
      name: p.name || "",
      baseUrl: p.baseUrl || "",
      api: p.api || "openai-completions",
      apiKey: p.apiKey || "",
      ...(Array.isArray(p.keys) ? { keys: p.keys } : {}),
      models: (p.models || []).map((m) => {
        const reasoning = m.reasoning && m.reasoning.supportedEfforts
          ? { supportedEfforts: m.reasoning.supportedEfforts }
          : m.manualEfforts && m.manualEfforts.length
            ? { supportedEfforts: m.manualEfforts }
            : undefined;
        return {
          id: m.id,
          name: m.name || "",
          ...(reasoning ? { reasoning } : {}),
        };
      }),
    };
  });
  return providers;
}
function collectKeys() {
  flushVisibleCard();
  return snapshotProviders();
}
function presetLabel(key, preset) {
  return key === "custom" ? t("settings.custom") : (preset && preset.name) || key;
}
function presetHost(url) {
  try {
    return new URL(url).host;
  } catch (err) {
    return "";
  }
}
function renderPresetGrid() {
  const grid = document.getElementById("preset-grid");
  if (!grid) return;
  grid.innerHTML = Object.keys(PRESETS)
    .map((key) => {
      const preset = PRESETS[key];
      const host = key === "custom" ? "" : presetHost(preset.baseUrl);
      return (
        '<button type="button" data-preset="' +
        escapeHtml(key) +
        '">' +
        escapeHtml(presetLabel(key, preset)) +
        (host ? '<span class="hint">' + escapeHtml(host) + "</span>" : "") +
        "</button>"
      );
    })
    .join("");
}
function addFromPreset(key) {
  flushVisibleCard();
  const preset = PRESETS[key] || PRESETS.custom;
  const copy = JSON.parse(JSON.stringify(preset));
  copy.id = uniqueId(copy.id);
  copy.name = presetLabel(key, copy);
  copy.stored = copy.apiKey
    ? String(copy.apiKey).startsWith("$")
      ? "env"
      : "empty"
    : "empty";
  data.providers.push(copy);
  keyTab = data.providers.length - 1;
  openKind = "key";
  render();
}
function groupSlug(name, fallback) {
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}
function memberOptions(selected, kind) {
  return pickerGroups()
    .filter((item) => item.id !== "group")
    .map((item) => {
      const value = kind === "provider" ? item.id : "";
      if (kind === "provider") {
        return (
          '<option value="' +
          escapeHtml(item.id) +
          '"' +
          (item.id === selected ? " selected" : "") +
          ">" +
          escapeHtml(pickerLabel(item)) +
          "</option>"
        );
      }
      return value;
    })
    .join("");
}
function memberModelOptions(providerId, selected) {
  const group = pickerGroups().find((item) => item.id === providerId);
  return ((group && group.models) || [])
    .map(
      (model) =>
        '<option value="' +
        escapeHtml(model.id) +
        '"' +
        (model.id === selected ? " selected" : "") +
        ">" +
        escapeHtml(prettyModelName(model.id, model.name)) +
        "</option>",
    )
    .join("");
}
function renderGroups() {
  const box = document.getElementById("groups");
  if (!box) return;
  const groups = data.groups || {};
  const ids = openKind === "group" && openGroup && groups[openGroup] ? [openGroup] : [];
  if (!ids.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = ids
    .map((id) => {
      const group = groups[id] || {};
      const routing = group.routing || "smart";
      const members = group.members && group.members.length ? group.members : [{ provider: "", model: "" }];
      const rows = members
        .map((member, index) => {
          return (
            '<div class="model-row" data-member="' +
            index +
            '"><select data-g="provider" data-member="' +
            index +
            '">' +
            '<option value="">' +
            t("settings.provider") +
            "</option>" +
            memberOptions(member.provider, "provider") +
            '</select><select data-g="model" data-member="' +
            index +
            '">' +
            memberModelOptions(member.provider, member.model) +
            '</select><button type="button" class="secondary" data-del-member="' +
            escapeHtml(id) +
            ":" +
            index +
            '">×</button></div>'
          );
        })
        .join("");
      const mode = (value) =>
        '<option value="' +
        value +
        '"' +
        (routing === value ? " selected" : "") +
        ">" +
        t("settings.route." + value) +
        "</option>";
      return (
        '<div class="provider-card" data-group="' +
        escapeHtml(id) +
        '"><div class="card-head"><h3>' +
        escapeHtml(group.name || id) +
        '</h3><button type="button" class="secondary" data-del-group="' +
        escapeHtml(id) +
        '">' +
        t("settings.delete") +
        "</button></div><label>" +
        t("settings.name") +
        '</label><input data-g="name" value="' +
        escapeHtml(group.name || "") +
        '" /><label>' +
        t("settings.routing") +
        '</label><select data-g="routing">' +
        mode("smart") +
        mode("order") +
        mode("rotate") +
        mode("usage") +
        mode("pace") +
        "</select><label>" +
        t("settings.members") +
        "</label>" +
        rows +
        '<button type="button" class="secondary" data-add-member="' +
        escapeHtml(id) +
        '" style="margin-top:0.55rem">' +
        t("settings.addMember") +
        '</button><p style="margin-top:0.6rem"><button type="button" data-save-groups="1">' +
        t("settings.saveGroups") +
        "</button></p></div>"
      );
    })
    .join("");
}
function flushGroups() {
  if (!data.groups) data.groups = {};
  document.querySelectorAll("#groups [data-group]").forEach((card) => {
    const id = card.getAttribute("data-group");
    if (!id) return;
    const name = (card.querySelector('[data-g="name"]') || {}).value || "";
    const routing = (card.querySelector('[data-g="routing"]') || {}).value || "smart";
    const members = [];
    card.querySelectorAll("[data-member]").forEach((row) => {
      if (!row.querySelector) return;
      const providerEl = row.querySelector('[data-g="provider"]');
      const modelEl = row.querySelector('[data-g="model"]');
      if (!providerEl || !modelEl) return;
      members.push({ provider: providerEl.value, model: modelEl.value });
    });
    data.groups[id] = { name: name.trim() || id, routing, members };
  });
}
function rosterRow(attrs, title, badge, on) {
  return (
    '<button type="button" class="prov-row' +
    (on ? " on" : "") +
    '" ' +
    attrs +
    "><span>" +
    escapeHtml(title) +
    "</span>" +
    (badge || "") +
    "</button>"
  );
}
let shouldScrollDetail = false;
function parkDetails(roster) {
  const panel = roster.parentElement;
  ["accounts", "oauth-panel", "providers", "groups"].forEach((id) => {
    const node = document.getElementById(id);
    if (node && node.parentElement !== panel) panel.append(node);
  });
}
function seatOpenDetail(roster) {
  const row = roster.querySelector(".prov-row.on");
  if (!row) return;
  const id = openKind === "sub" ? "accounts" : openKind === "key" ? "providers" : openKind === "group" ? "groups" : "";
  const node = id ? document.getElementById(id) : null;
  if (!node || !node.innerHTML) return;
  row.after(node);
  if (openKind === "sub") {
    const oauth = document.getElementById("oauth-panel");
    if (oauth && !oauth.hidden) node.after(oauth);
  }
  if (shouldScrollDetail) {
    shouldScrollDetail = false;
    node.scrollIntoView({ block: "nearest" });
  }
}
function renderRoster() {
  const box = document.getElementById("roster");
  if (!box) return;
  parkDetails(box);
  const parts = [];
  accountList().forEach((item) => {
    const id = accountTabId(item);
    parts.push(
      rosterRow(
        'data-sub-tab="' + escapeHtml(id) + '"',
        accountTabTitle(item),
        accountTabBadge(item),
        openKind === "sub" && subTab === id,
      ),
    );
  });
  (data.providers || []).forEach((p, i) => {
    parts.push(
      rosterRow(
        'data-key-tab="' + i + '"',
        p.name || p.id,
        storedBadge(p),
        openKind === "key" && keyTab === i,
      ),
    );
  });
  Object.keys(data.groups || {}).forEach((id) => {
    const group = data.groups[id] || {};
    const n = (group.members || []).filter((member) => member.provider && member.model).length;
    parts.push(
      rosterRow(
        'data-group-tab="' + escapeHtml(id) + '"',
        group.name || id,
        '<span class="badge">' + escapeHtml(t("settings.groups")) + " · " + n + "</span>",
        openKind === "group" && openGroup === id,
      ),
    );
  });
  box.innerHTML = parts.join("") || '<p class="sub">' + t("settings.noProviders") + "</p>";
  const accounts = document.getElementById("accounts");
  const providers = document.getElementById("providers");
  accounts.innerHTML = "";
  providers.innerHTML = "";
  if (openKind === "sub") {
    const current = accountList().find((item) => accountTabId(item) === subTab);
    accounts.innerHTML = current ? accountCard(current.s, current.kind) : "";
    document.querySelectorAll("[data-shown-box]").forEach((shown) => syncShownBar(shown));
  } else if (openKind === "key") {
    const list = data.providers || [];
    if (keyTab < 0 || keyTab >= list.length) keyTab = Math.max(0, list.length - 1);
    const current = list[keyTab];
    providers.innerHTML = current ? cardHtml(current, keyTab) : "";
  }
  renderGroups();
  seatOpenDetail(box);
}
function render() {
  renderRoster();
  renderPicker();
  renderPresetGrid();
}
function initLoadingPick() {
  const pick = document.getElementById("pick");
  if (pick && !pick.options.length) {
    pick.innerHTML = "<option value=\"\">" + escapeHtml(t("settings.loading")) + "</option>";
  }
}
initLoadingPick();
async function load() {
  const res = await fetch("/settings/models");
  data = await res.json();
  render();
}
async function applyPicker(extra) {
  const ref = extra && extra.default ? extra.default : currentRef();
  if (ref && !groupReady(ref.provider)) {
    const group = pickerGroups().find((p) => p.id === ref.provider);
    flash(
      "error",
      t(group && group.kind === "web-bridge" ? "settings.connectFirst" : "settings.notReady"),
    );
    return;
  }
  const res = await fetch("/settings/models", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      default: ref,
      reasoning: document.getElementById("reasoning").value,
      fast: document.getElementById("fast").checked,
      aux: extra && extra.aux !== undefined ? extra.aux : data.aux || {},
    }),
  });
  const body = await res.json();
  if (!res.ok) { flash("error", body.error || "apply failed"); return; }
  data = body;
  render();
  flash("health", t("settings.applied", { name: ref ? ref.provider + " / " + ref.model : t("settings.appliedDefault") }));
}
document.getElementById("pick").addEventListener("change", () => {
  fillReasoning();
  updatePickerHint();
});
document.getElementById("apply").addEventListener("click", () => applyPicker());
document.getElementById("reset-aux").addEventListener("click", async () => {
  await applyPicker({ aux: {} });
});
function openAux(roleId) {
  auxRole = roleId;
  const role = (data.auxRoles || []).find((r) => r.id === roleId);
  const title = roleId === "classifier" ? t("settings.decide") : (role && role.name) || roleId;
  document.getElementById("aux-title").textContent = t("settings.auxChangeName", { name: title });
  fillSelect(
    document.getElementById("aux-provider"),
    pickerGroups(),
    (data.aux || {})[roleId] || data.default,
  );
  document.getElementById("aux-dialog").showModal();
}
document.getElementById("add-decide").addEventListener("click", () => openAux("classifier"));
document.getElementById("aux").addEventListener("click", async (event) => {
  const main = event.target.closest("[data-aux-main]");
  if (main) {
    const role = main.getAttribute("data-aux-main");
    const aux = { ...(data.aux || {}) };
    aux[role] = null;
    await applyPicker({ aux });
    return;
  }
  const change = event.target.closest("[data-aux-change]");
  if (!change) return;
  openAux(change.getAttribute("data-aux-change"));
});
document.getElementById("aux-provider").addEventListener("change", () => {
  fillModels(
    document.getElementById("aux-provider"),
    document.getElementById("aux-model"),
    (data.aux || {})[auxRole],
  );
});
document.getElementById("aux-cancel").addEventListener("click", () => {
  document.getElementById("aux-dialog").close();
});
document.getElementById("aux-save").addEventListener("click", async () => {
  const provider = document.getElementById("aux-provider").value;
  const model = document.getElementById("aux-model").value;
  if (!groupReady(provider)) {
    flash("error", t("settings.connectFirst"));
    return;
  }
  const aux = { ...(data.aux || {}) };
  aux[auxRole] = { provider, model };
  document.getElementById("aux-dialog").close();
  await applyPicker({ aux });
});
function orderShownRows(box) {
  const rows = Array.from(box.querySelectorAll(".account-model"));
  rows.sort((a, b) => {
    const aBox = a.querySelector("[data-shown]");
    const bBox = b.querySelector("[data-shown]");
    const aOn = aBox && aBox.checked ? 0 : 1;
    const bOn = bBox && bBox.checked ? 0 : 1;
    if (aOn !== bOn) return aOn - bOn;
    return Number((aBox && aBox.getAttribute("data-shown-i")) || 0) -
      Number((bBox && bBox.getAttribute("data-shown-i")) || 0);
  });
  rows.forEach((row) => {
    const on = Boolean(row.querySelector("[data-shown]") && row.querySelector("[data-shown]").checked);
    row.classList.toggle("is-on", on);
    box.appendChild(row);
  });
}
function syncShownBar(box) {
  const boxes = Array.from(box.querySelectorAll("[data-shown]"));
  const head = box.querySelector("[data-shown-all]");
  const n = boxes.filter((el) => el.checked).length;
  if (head) {
    head.checked = boxes.length > 0 && n === boxes.length;
    head.indeterminate = n > 0 && n < boxes.length;
  }
  const count = box.querySelector(".account-models-count");
  if (count) count.textContent = n + " / " + boxes.length;
  orderShownRows(box);
}
async function saveShown(box) {
  const id = box.getAttribute("data-shown-box");
  if (!id) return;
  const boxes = Array.from(box.querySelectorAll("[data-shown]"));
  const checked = boxes.filter((el) => el.checked).map((el) => el.getAttribute("data-shown")).filter(Boolean);
  const shownIds = checked.length === boxes.length ? null : checked;
  const res = await fetch("/settings/shown", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: id, shownIds: shownIds }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    flash("error", body.error || "save failed");
    await load();
    return;
  }
  data = body;
}
let shownSave = Promise.resolve();
function queueShown(box) {
  shownSave = shownSave.then(() => saveShown(box), () => saveShown(box));
  return shownSave;
}
let pendingCc = null;
async function pollCc() {
  if (!pendingCc) return;
  const res = await fetch("/settings/commandcode/poll", { method: "POST" });
  const body = await res.json();
  if (body.ready || body.connected) {
    pendingCc = null;
    document.getElementById("oauth-panel").hidden = true;
    flash("health", t("settings.connectedId", { id: "commandcode" }));
    await load();
    return;
  }
  if (body.error) {
    pendingCc = null;
    flash("error", body.error);
    await load();
    return;
  }
  setTimeout(pollCc, 1200);
}
document.getElementById("accounts").addEventListener("change", async (event) => {
  const box = event.target.closest("[data-shown-box]");
  if (!box) return;
  const all = event.target.closest("[data-shown-all]");
  if (all) {
    const on = event.target.checked;
    box.querySelectorAll("[data-shown]").forEach((el) => {
      el.checked = on;
    });
  }
  syncShownBar(box);
  await queueShown(box);
});
document.getElementById("accounts").addEventListener("click", async (event) => {
  const ccLogin = event.target.closest("[data-cc-login]");
  const ccLogout = event.target.closest("[data-cc-logout]");
  const ccSave = event.target.closest("[data-cc-save]");
  const ccSync = event.target.closest("[data-cc-sync]");
  const agySync = event.target.closest("[data-agy-sync]");
  if (agySync) {
    agySync.disabled = true;
    flash("", t("settings.syncing"));
    try {
      const res = await fetch("/settings/antigravity/sync", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { flash("error", body.error || t("settings.syncFailed")); return; }
      data = body;
      render();
      flash("health", t("settings.synced", { n: body.synced || 0 }));
    } finally {
      agySync.disabled = false;
    }
    return;
  }
  if (ccSync) {
    ccSync.disabled = true;
    flash("", t("settings.syncing"));
    try {
      const res = await fetch("/settings/commandcode/sync", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { flash("error", body.error || t("settings.syncFailed")); return; }
      data = body;
      render();
      flash("health", t("settings.synced", { n: body.synced || 0 }));
    } finally {
      ccSync.disabled = false;
    }
    return;
  }
  if (ccLogin) {
    const res = await fetch("/settings/commandcode/login", { method: "POST" });
    const body = await res.json();
    if (!res.ok) { flash("error", body.error || "login failed"); return; }
    if (body.loginUrl) {
      window.open(body.loginUrl, "_blank", "noopener");
      showOauthPanel({ verificationUri: body.loginUrl, flow: "pkce" });
    }
    pendingCc = "commandcode";
    flash("muted", t("settings.commandCodeLoginOpened"));
    pollCc();
    return;
  }
  if (ccLogout) {
    await fetch("/settings/commandcode/logout", { method: "POST" });
    pendingCc = null;
    await load();
    return;
  }
  if (ccSave) {
    const input = event.target.closest(".account").querySelector("[data-cc-key]");
    const apiKey = input && input.value;
    const res = await fetch("/settings/commandcode/key", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: apiKey || "" }),
    });
    const body = await res.json();
    if (!res.ok) { flash("error", body.error || "key failed"); return; }
    flash("health", t("settings.connectedId", { id: "commandcode" }));
    await load();
    return;
  }
  const webLogin = event.target.closest("[data-web-login]");
  const webLogout = event.target.closest("[data-web-logout]");
  const webDoctor = event.target.closest("[data-web-doctor]");
  if (webLogin) {
    const id = webLogin.getAttribute("data-web-login");
    const res = await fetch("/settings/web/" + id + "/login", { method: "POST" });
    const body = await res.json();
    if (res.status === 409) { flash("error", webBridgeError(body.error) || t("error.freebuff_busy")); return; }
    if (!res.ok) { flash("error", webBridgeError(body.error) || body.error || "login failed"); return; }
    if (body.error) { flash("error", webBridgeError(body.error) || body.error); return; }
    if (body.connected || body.ready) {
      pendingWeb = null;
      document.getElementById("oauth-panel").hidden = true;
      flash("health", t("settings.connectedId", { id: id }));
      await load();
      return;
    }
    if (body.loginUrl) {
      window.open(body.loginUrl, "_blank", "noopener");
      showOauthPanel({ verificationUri: body.loginUrl, flow: "device" });
    }
    pendingWeb = id;
    flash("muted", t("settings.webLoginOpened"));
    pollWeb(id);
    return;
  }
  if (webLogout) {
    await fetch("/settings/web/" + webLogout.getAttribute("data-web-logout") + "/logout", { method: "POST" });
    pendingWeb = null;
    await load();
    return;
  }
  if (webDoctor) {
    const id = webDoctor.getAttribute("data-web-doctor");
    const res = await fetch("/settings/web/" + id + "/doctor", { method: "POST" });
    const body = await res.json();
    if (res.status === 409) { flash("error", webBridgeError(body.error) || t("error.freebuff_busy")); return; }
    if (!res.ok) { flash("error", webBridgeError(body.error) || body.error || "doctor failed"); return; }
    const failed = (body.failed || []).join(", ");
    if (body.ok) flash("health", t("settings.probeOk"));
    else flash("error", failed ? t("settings.freebuffDoctorFail", { names: failed }) : (webBridgeError(body.code || body.error) || t("settings.probeFail")));
    await load();
    return;
  }
  const login = event.target.closest("[data-login]");
  const logout = event.target.closest("[data-logout]");
  if (login) {
    const id = login.getAttribute("data-login");
    const res = await fetch("/settings/oauth/" + id + "/login", { method: "POST" });
    const body = await res.json();
    if (!res.ok) { flash("error", body.error || "login failed"); return; }
    pendingOauth = id;
    showOauthPanel(body);
    flash("muted", t("settings.waitingAuth"));
    poll(id);
  }
  if (logout) {
    await fetch("/settings/oauth/" + logout.getAttribute("data-logout") + "/logout", { method: "POST" });
    await load();
  }
});
function showOauthPanel(body) {
  const panel = document.getElementById("oauth-panel");
  panel.hidden = false;
  const code = body.userCode || "";
  document.getElementById("user-code").textContent = code;
  document.getElementById("user-code").hidden = !code;
  document.getElementById("oauth-copy").textContent = code
    ? t("settings.oauthCode")
    : t("settings.oauthBrowser");
  const link = document.getElementById("verify-link");
  link.href = body.verificationUri || "#";
  const paste = document.getElementById("paste-wrap");
  paste.hidden = body.flow !== "pkce";
  document.getElementById("paste-code").value = "";
}
let oauthPollTimer = null;
let webPollTimer = null;
async function poll(id) {
  if (pendingOauth !== id) return;
  const res = await fetch("/settings/oauth/" + id + "/poll", { method: "POST" });
  const body = await res.json();
  if (body.connected || body.ready) {
    pendingOauth = null;
    document.getElementById("oauth-panel").hidden = true;
    flash("health", t("settings.connectedId", { id: id }));
    await load();
    return;
  }
  if (body.error) {
    pendingOauth = null;
    flash("error", body.error);
    return;
  }
  if (body.pending && pendingOauth === id) {
    clearTimeout(oauthPollTimer);
    oauthPollTimer = setTimeout(() => poll(id), 3000);
  }
}
async function pollWeb(id) {
  if (pendingWeb !== id) return;
  const res = await fetch("/settings/web/" + id + "/poll", { method: "POST" });
  const body = await res.json();
  if (!res.ok) {
    flash("error", webBridgeError(body.error) || body.error || "poll failed");
    return;
  }
  if (body.connected || body.ready) {
    pendingWeb = null;
    document.getElementById("oauth-panel").hidden = true;
    flash("health", t("settings.connectedId", { id: id }));
    await load();
    return;
  }
  if (body.error && body.error !== "freebuff_busy") {
    if (
      (body.pending || pendingWeb === id) &&
      (body.error === "freebuff_login_required" || body.error === "freebuff_ui_drift")
    ) {
      clearTimeout(webPollTimer);
      webPollTimer = setTimeout(() => pollWeb(id), 3000);
      return;
    }
    flash("error", webBridgeError(body.error) || body.error);
    return;
  }
  if ((body.pending || pendingWeb === id) && pendingWeb === id) {
    clearTimeout(webPollTimer);
    webPollTimer = setTimeout(() => pollWeb(id), 3000);
  }
}
document.getElementById("paste-go").addEventListener("click", async () => {
  if (!pendingOauth) return;
  const res = await fetch("/settings/oauth/" + pendingOauth + "/complete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: document.getElementById("paste-code").value }),
  });
  const body = await res.json();
  if (!res.ok) { flash("error", body.error || "complete failed"); return; }
  document.getElementById("oauth-panel").hidden = true;
  flash("health", t("settings.connectedId", { id: pendingOauth }));
  await load();
});
document.getElementById("add-provider-open").addEventListener("click", () => {
  renderPresetGrid();
  document.getElementById("add-provider-dialog").showModal();
});
document.getElementById("roster").addEventListener("click", (event) => {
  const target = event.target.closest ? event.target : event.target.parentElement;
  if (!target || !target.closest) return;
  const sub = target.closest("[data-sub-tab]");
  const key = target.closest("[data-key-tab]");
  const group = target.closest("[data-group-tab]");
  if (!sub && !key && !group) return;
  flushVisibleCard();
  flushGroups();
  if (sub) {
    const id = sub.getAttribute("data-sub-tab") || "";
    if (openKind === "sub" && subTab === id) openKind = "";
    else {
      openKind = "sub";
      subTab = id;
    }
  } else if (key) {
    const index = Number(key.getAttribute("data-key-tab"));
    if (openKind === "key" && keyTab === index) openKind = "";
    else {
      openKind = "key";
      keyTab = index;
    }
  } else if (group) {
    const id = group.getAttribute("data-group-tab") || "";
    if (openKind === "group" && openGroup === id) openKind = "";
    else {
      openKind = "group";
      openGroup = id;
    }
  }
  shouldScrollDetail = Boolean(openKind);
  render();
});
document.getElementById("preset-grid").addEventListener("click", (event) => {
  const btn = event.target.closest("[data-preset]");
  if (!btn) return;
  addFromPreset(btn.getAttribute("data-preset"));
  document.getElementById("add-provider-dialog").close();
});
document.getElementById("add-provider-cancel").addEventListener("click", () => {
  document.getElementById("add-provider-dialog").close();
});
async function syncKeyless(id, btn) {
  if (btn) btn.disabled = true;
  flash("", t("settings.syncing"));
  const path = "/settings/models/opencode-free/sync";
  try {
    const res = await fetch(path, {
      method: "POST",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      flash("error", body.error || t("settings.syncFailed"));
      return;
    }
    data = body;
    const probe = Array.isArray(body.probe) ? body.probe : [];
    const ok = probe.filter((row) => row.ok).length;
    const skip = probe.filter((row) => !row.ok);
    render();
    if (probe.length && !ok) {
      flash("error", t("settings.syncedNone"));
    } else if (skip.length) {
      flash(
        "ok",
        t("settings.syncedSkip", {
          ok: ok,
          names: skip.map((row) => row.id).join("、"),
        }),
      );
    } else {
      const n =
        ok ||
        (((data.picker || []).find((p) => p.id === id) || {}).models || [])
          .length;
      flash("ok", t("settings.synced", { n: n }));
    }
  } catch (err) {
    flash("error", err.message || t("settings.syncFailed"));
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function deleteProvider(index) {
  const doomed = (data.providers || [])[index];
  if (!doomed || isKeylessProvider(doomed.id)) return;
  const name = doomed.name || doomed.id;
  data.providers.splice(index, 1);
  if (keyTab >= data.providers.length) keyTab = Math.max(0, data.providers.length - 1);
  const res = await fetch("/settings/models", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ providers: snapshotProviders() }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    flash("error", body.error || t("deleteFailed"));
    await load();
    return;
  }
  data = body;
  render();
  flash("health", t("settings.deletedProvider", { name: name }));
}
async function saveProviderCard(index) {
  const card = document.querySelector('.provider-card[data-index="' + index + '"]');
  const label = card
    ? (card.querySelector('[data-f="name"]')?.value ||
        card.querySelector('[data-f="id"]')?.value ||
        t("settings.thisProvider")).trim()
    : t("settings.thisProvider");
  const res = await fetch("/settings/models", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ providers: collectKeys() }),
  });
  const body = await res.json();
  if (!res.ok) { flash("error", body.error || "save failed"); return; }
  data = body;
  render();
  flash("health", t("settings.savedKeyFlash", { name: label }));
}
document.getElementById("providers").addEventListener("focusin", (event) => {
  const input = event.target.closest('[data-f="apiKey"]');
  if (input) input.select();
});
document.getElementById("providers").addEventListener("focusout", (event) => {
  const input = event.target.closest('[data-f="apiKey"]');
  if (!input) return;
  flushVisibleCard();
  const card = input.closest(".provider-card");
  const index = card ? Number(card.getAttribute("data-index")) : -1;
  const p = (data.providers || [])[index];
  if (p) input.value = p.apiKeyPreview || "";
});
document.getElementById("providers").addEventListener("click", (event) => {
  const el = event.target.closest ? event.target : event.target.parentElement;
  if (!el || !el.closest) return;
  if (el.closest("[data-save-keys]")) {
    const i = Number(el.closest("[data-save-keys]").getAttribute("data-save-keys"));
    saveProviderCard(i);
    return;
  }
  const syncBtn = el.closest("[data-sync-free]");
  if (syncBtn) {
    const card = syncBtn.closest(".provider-card");
    const index = card ? Number(card.getAttribute("data-index")) : -1;
    const id = ((data.providers || [])[index] || {}).id || "opencode-free";
    syncKeyless(id, syncBtn);
    return;
  }
  if (el.closest("[data-del-provider]")) {
    const i = Number(el.closest("[data-del-provider]").getAttribute("data-del-provider"));
    deleteProvider(i);
    return;
  }
  if (el.closest("[data-add-model]")) {
    flushVisibleCard();
    const i = Number(el.closest("[data-add-model]").getAttribute("data-add-model"));
    if (isFree(((data.providers || [])[i] || {}).id)) return;
    data.providers[i].models.push({ id: "", name: "" });
    render();
  }
  if (el.closest("[data-del-model]")) {
    flushVisibleCard();
    const [pi, mi] = el.closest("[data-del-model]").getAttribute("data-del-model").split(":").map(Number);
    if (isFree(((data.providers || [])[pi] || {}).id)) return;
    data.providers[pi].models.splice(mi, 1);
    render();
  }
});
async function saveGroups() {
  flushGroups();
  const res = await fetch("/settings/models", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
    groups: Object.fromEntries(
      Object.entries(data.groups)
        .map(([id, group]) => [
          id,
          {
            ...group,
            members: (group.members || []).filter((member) => member.provider && member.model),
          },
        ])
        .filter(([, group]) => group.members.length),
    ),
  }),
  });
  const body = await res.json();
  if (!res.ok) {
    flash("error", body.error || "save failed");
    return;
  }
  data = body;
  render();
  flash("health", t("settings.groupsSaved"));
}
document.getElementById("add-group").addEventListener("click", () => {
  flushGroups();
  if (!data.groups) data.groups = {};
  const id = "g" + Date.now().toString(36);
  data.groups[id] = { name: "", routing: "smart", members: [{ provider: "", model: "" }] };
  openKind = "group";
  openGroup = id;
  shouldScrollDetail = true;
  render();
});
document.getElementById("groups").addEventListener("change", (event) => {
  const provider = event.target.closest('[data-g="provider"]');
  if (!provider) return;
  const row = provider.closest(".model-row");
  const model = row && row.querySelector('[data-g="model"]');
  if (model) model.innerHTML = memberModelOptions(provider.value, "");
});
document.getElementById("groups").addEventListener("click", (event) => {
  const el = event.target.closest ? event.target : event.target.parentElement;
  if (!el || !el.closest) return;
  if (el.closest("[data-save-groups]")) {
    saveGroups().catch((err) => flash("error", err.message));
    return;
  }
  const del = el.closest("[data-del-group]");
  if (del) {
    flushGroups();
    const id = del.getAttribute("data-del-group");
    delete data.groups[id];
    const card = del.closest("[data-group]");
    if (card) card.remove();
    if (openGroup === id) openKind = "";
    saveGroups().catch((err) => flash("error", err.message));
    return;
  }
  const add = el.closest("[data-add-member]");
  if (add) {
    flushGroups();
    const id = add.getAttribute("data-add-member");
    if (!data.groups[id]) return;
    data.groups[id].members.push({ provider: "", model: "" });
    render();
    return;
  }
  const drop = el.closest("[data-del-member]");
  if (drop) {
    flushGroups();
    const [id, index] = drop.getAttribute("data-del-member").split(":");
    if (data.groups[id]) data.groups[id].members.splice(Number(index), 1);
    render();
  }
});
window.addEventListener("guild-locale", render);
load().catch((err) => flash("error", err.message));
