const flash = document.getElementById("flash");
const form = document.getElementById("create-bot");
const EDIT_ID = (location.pathname.match(/^\/edit\/([^/]+)$/) || [])[1];
const { COLORS, hue, initials, escapeHtml: esc, avatarFace } = window.GuildShared;
let allSkills = [];
let selected = new Set();
let openId = "";
let activeTags = new Set();
let showAllSkills = false;
const PICKED = "__picked__";
const REST_CAP = 12;

function applyStudioCopy() {
  const submit = document.getElementById("submit-btn");
  const mdSaves = document.querySelectorAll(".save-md");
  const eyebrow = document.getElementById("page-eyebrow");
  if (eyebrow) eyebrow.hidden = true;
  if (EDIT_ID) {
    document.getElementById("page-eyebrow").textContent = t("studio.editEyebrow");
    document.getElementById("page-title").textContent = t("studio.editTitle");
    document.getElementById("page-lede").textContent = t("studio.editLede");
    document.title = t("studio.editDocTitle");
    submit.hidden = true;
    document.getElementById("listing-card").hidden = true;
    document.getElementById("delete-bot").hidden = false;
    document.getElementById("gen-look").hidden = false;
    document.getElementById("gen-look").textContent = t("studio.genLook");
    mdSaves.forEach((btn) => {
      btn.hidden = false;
      const kind = btn.getAttribute("data-save");
      btn.textContent =
        kind === "identity"
          ? t("studio.saveIdentity")
          : t("studio.saveMd", { file: mdFile(kind) });
    });
  } else {
    document.getElementById("page-eyebrow").textContent = t("studio.tonight");
    document.getElementById("page-title").textContent = t("studio.hire");
    document.getElementById("page-lede").textContent = t("studio.hireLede");
    submit.hidden = false;
    submit.textContent = t("studio.seat");
    document.getElementById("listing-card").hidden = false;
    document.getElementById("delete-bot").hidden = true;
    document.getElementById("gen-look").hidden = true;
    document.title = t("title.studio");
    mdSaves.forEach((btn) => {
      btn.hidden = true;
    });
  }
}
applyStudioCopy();

function setFlash(kind, text) {
  flash.className = kind;
  flash.textContent = text;
}
function setNodeFlash(el, kind, text) {
  if (!el) {
    setFlash(kind, text);
    return;
  }
  el.hidden = !text;
  el.className = "block-flash" + (kind ? " " + kind : "");
  el.textContent = text || "";
}
function setBlockFlash(block, kind, text) {
  setNodeFlash(block && block.querySelector(".gen-row .block-flash"), kind, text);
}
function beginBusy(button, label) {
  if (!button || button.disabled || button.getAttribute("aria-busy") === "true") {
    return false;
  }
  button.dataset.idleLabel = button.textContent;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.classList.add("is-busy");
  if (label) button.textContent = label;
  return true;
}
function endBusy(button, label) {
  if (!button) return;
  button.disabled = false;
  button.removeAttribute("aria-busy");
  button.classList.remove("is-busy");
  button.textContent = label || button.dataset.idleLabel || button.textContent;
}
function saveFlashEl(kind) {
  const btn = document.querySelector('.save-md[data-save="' + kind + '"]');
  return btn && btn.parentElement ? btn.parentElement.querySelector(".block-flash") : null;
}
function checkedIds() {
  return selected;
}
function skillKeyOf(skill) {
  return String(skill.slug || skill.name || "").toLowerCase();
}
function isChecked(skill) {
  if (!skill) return false;
  if (selected.has(skill.id)) return true;
  const key = skillKeyOf(skill);
  if (!key) return false;
  for (const id of selected) {
    const other = allSkills.find((item) => item.id === id);
    if (other && skillKeyOf(other) === key) return true;
  }
  return false;
}
function relatedIds(id) {
  const skill = allSkills.find((item) => item.id === id);
  if (!skill) return [id];
  const key = skillKeyOf(skill);
  const ids = [id];
  if (!key) return ids;
  for (const item of allSkills) {
    if (item.id !== id && skillKeyOf(item) === key) ids.push(item.id);
  }
  for (const sid of selected) {
    if (ids.includes(sid)) continue;
    const other = allSkills.find((item) => item.id === sid);
    if (other && skillKeyOf(other) === key) ids.push(sid);
  }
  return ids;
}
function mergeSkills(guild, host) {
  const out = [];
  const bySlug = new Map();
  const byName = new Map();
  const clean = (s) => {
    const v = String(s || "").trim();
    return /^[>|][+-]*$/.test(v) ? "" : v;
  };
  const push = (skill) => {
    if (!skill || !skill.id) return;
    const slug = String(skill.slug || "").toLowerCase();
    const name = String(skill.name || "").toLowerCase();
    const hit = (slug && bySlug.get(slug)) || (name && byName.get(name));
    if (hit) {
      if (!clean(hit.description) && clean(skill.description)) {
        hit.description = clean(skill.description);
      }
      return;
    }
    const copy = Object.assign({}, skill, {
      description: clean(skill.description),
    });
    if (slug) bySlug.set(slug, copy);
    if (name) byName.set(name, copy);
    out.push(copy);
  };
  for (const skill of Array.isArray(guild) ? guild : []) push(skill);
  for (const skill of Array.isArray(host) ? host : []) push(skill);
  return out;
}
function cardHtml(skill, checked) {
  const desc = skill.description || "";
  const open = openId === skill.id;
  const hostTag = skill.source === "host" ? skill.host : "";
  const pills = (skill.tags || [])
    .filter((tag) => tag !== hostTag)
    .map((tag) => {
      const on = activeTags.has(tag) ? " on" : "";
      return (
        '<button type="button" class="mini-tag' +
        on +
        '" data-tag="' +
        esc(tag) +
        '">' +
        esc(tagLabel(tag)) +
        "</button>"
      );
    })
    .join("");
  const origin =
    skill.source === "host"
      ? '<p class="hint" title="' +
        esc(skill.path || "") +
        '">' +
        esc(skill.hostName || skill.host || t("library.local")) +
        "</p>"
      : "";
  return (
    '<article class="lib-card skill-card' +
    (checked ? " on" : "") +
    (open ? " open" : "") +
    '" data-id="' +
    esc(skill.id) +
    '" data-slug="' +
    esc(skill.slug || "") +
    '">' +
    '<div class="skill-ico" style="background:' +
    hue(skill.slug || skill.id) +
    '">' +
    esc(initials(skill.name)) +
    "</div>" +
    '<div class="skill-meta"><strong>' +
    esc(skill.name) +
    '</strong><em class="lib-desc">' +
    esc(desc) +
    "</em>" +
    origin +
    (pills ? '<p class="tag-list">' + pills + "</p>" : "") +
    "</div>" +
    '<button type="button" class="skill-check" data-check="' +
    esc(skill.id) +
    '" aria-pressed="' +
    (checked ? "true" : "false") +
    '" aria-label="' +
    esc(t("studio.checkSkill", { name: skill.name })) +
    '"></button>' +
    (open
      ? '<pre class="lib-body">' +
        esc(skill.body || t("studio.skillLoading")) +
        "</pre>"
      : "") +
    "</article>"
  );
}
function visibleSkills() {
  const q = document.getElementById("skill-search").value.toLowerCase();
  const pickedOnly = activeTags.has(PICKED);
  const tags = new Set(
    [...activeTags].filter((tag) => tag && tag !== PICKED),
  );
  return allSkills.filter((skill) => {
    if (pickedOnly && !isChecked(skill)) return false;
    const skillTags = skill.tags || [];
    const tagOk =
      tags.size === 0 || skillTags.some((tag) => tags.has(tag));
    const hay = (
      skill.name +
      " " +
      (skill.description || "") +
      " " +
      (skill.hostName || "") +
      " " +
      (skill.host || "") +
      " " +
      (skill.path || "") +
      " " +
      skillTags.map(tagLabel).join(" ") +
      " " +
      skillTags.join(" ")
    ).toLowerCase();
    return tagOk && (!q || hay.includes(q));
  });
}
function renderChips() {
  const counts = new Map();
  for (const skill of allSkills) {
    for (const tag of skill.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  const tags = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const allOn = activeTags.size === 0;
  const pickedN = allSkills.filter((s) => isChecked(s)).length;
  const pickedOn = activeTags.has(PICKED) && activeTags.size === 1;
  document.getElementById("tag-row").innerHTML =
    '<button type="button" class="chip' +
    (allOn ? " on" : "") +
    '" data-tag="">' +
    t("library.all") +
    "</button>" +
    '<button type="button" class="chip' +
    (pickedOn ? " on" : "") +
    '" data-tag="' +
    PICKED +
    '">' +
    t("studio.pickedChip") +
    ' <span class="chip-n">' +
    pickedN +
    "</span></button>" +
    tags
      .map(([tag, n]) => {
        const on = activeTags.has(tag) ? " on" : "";
        return (
          '<button type="button" class="chip' +
          on +
          '" data-tag="' +
          esc(tag) +
          '">' +
          esc(tagLabel(tag)) +
          ' <span class="chip-n">' +
          n +
          "</span></button>"
        );
      })
      .join("");
}
function sortPool(list) {
  const q = document.getElementById("skill-search").value.trim();
  return list.slice().sort((a, b) => {
    if (!q) {
      const ac = isChecked(a) ? 0 : 1;
      const bc = isChecked(b) ? 0 : 1;
      if (ac !== bc) return ac - bc;
    }
    return String(a.name).localeCompare(String(b.name), "zh");
  });
}
function updateSkillSummary() {
  const guildN = allSkills.filter((s) => s.source !== "host").length;
  const hostN = allSkills.filter((s) => s.source === "host").length;
  const n = allSkills.filter((s) => isChecked(s)).length;
  document.getElementById("skill-summary").textContent = allSkills.length
    ? t("studio.picked", { n: n, guild: guildN, host: hostN })
    : t("studio.emptyLib");
}
function paintCardCheck(card, on) {
  if (!card) return;
  card.classList.toggle("on", on);
  const btn = card.querySelector("[data-check]");
  if (btn) btn.setAttribute("aria-pressed", on ? "true" : "false");
}
function syncCardChecks() {
  document.querySelectorAll(".lib-card.skill-card").forEach((card) => {
    const oldId = card.getAttribute("data-id");
    const slug = String(card.getAttribute("data-slug") || "").toLowerCase();
    let skill =
      allSkills.find((item) => item.id === oldId) ||
      allSkills.find((item) => String(item.slug || "").toLowerCase() === slug);
    if (skill && skill.id !== oldId) {
      card.setAttribute("data-id", skill.id);
      const btn = card.querySelector("[data-check]");
      if (btn) btn.setAttribute("data-check", skill.id);
      if (openId === oldId) openId = skill.id;
    }
    paintCardCheck(card, isChecked(skill || { id: oldId, slug: slug }));
  });
  updateSkillSummary();
}
function render() {
  const y = window.scrollY;
  renderChips();
  updateSkillSummary();
  const q = document.getElementById("skill-search").value.trim();
  const filtering = Boolean(q) || activeTags.size > 0;
  let pool = sortPool(visibleSkills());
  let moreHtml = "";
  if (!filtering && !showAllSkills) {
    const checked = pool.filter((s) => isChecked(s));
    const rest = pool.filter((s) => !isChecked(s));
    if (rest.length > REST_CAP) {
      pool = checked.concat(rest.slice(0, REST_CAP));
      moreHtml =
        '<button type="button" class="more" id="skill-more">' +
        t("studio.moreN", { n: rest.length - REST_CAP }) +
        "</button>";
    }
  }
  const grid = document.getElementById("skill-grid");
  if (pool.length === 0) {
    grid.innerHTML = '<p class="muted">' + t("studio.noMatch") + "</p>";
  } else {
    grid.innerHTML =
      pool.map((s) => cardHtml(s, isChecked(s))).join("") + moreHtml;
  }
  window.scrollTo(0, y);
}

function uniquePickIds(ids) {
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    const skill = allSkills.find((item) => item.id === id);
    if (!skill) continue;
    const key = skillKeyOf(skill);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(id);
  }
  return out;
}
document.getElementById("skill-pick").addEventListener("click", async () => {
  const button = document.getElementById("skill-pick");
  const flashEl = document.getElementById("skill-pick-flash");
  const soul = form.soulBody.value.trim();
  const agent = form.agentBody.value.trim();
  const position = form.positionBody.value.trim();
  const oneLiner = form.oneLiner.value.trim();
  if (!soul && !agent && !position && !oneLiner) {
    setNodeFlash(flashEl, "error", t("studio.needMdForPick"));
    return;
  }
  if (!allSkills.length) {
    setNodeFlash(flashEl, "error", t("studio.emptyLib"));
    return;
  }
  if (!beginBusy(button, t("studio.picking"))) return;
  try {
    const response = await fetch("/generate/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: form.name.value,
        handle: form.handle.value,
        oneLiner: oneLiner,
        soul: soul,
        agent: agent,
        position: position,
        skills: allSkills.map((skill) => ({
          id: skill.id,
          name: skill.name,
          slug: skill.slug || "",
          description: String(skill.description || "").slice(0, 180),
          tags: skill.tags || [],
        })),
      }),
    });
    const body = await response.json();
    if (!response.ok) {
      setNodeFlash(flashEl, "error", body.error || "pick failed");
      return;
    }
    const ids = uniquePickIds(Array.isArray(body.skillIds) ? body.skillIds : []);
    if (!ids.length) {
      setNodeFlash(flashEl, "error", t("studio.pickNone"));
      return;
    }
    selected = new Set(ids);
    activeTags = new Set([PICKED]);
    showAllSkills = false;
    render();
    if (EDIT_ID) {
      const saved = await saveSkills(flashEl);
      if (!saved) return;
    }
    setNodeFlash(
      flashEl,
      "health",
      t("studio.pickedDone", {
        n: allSkills.filter((skill) => isChecked(skill)).length,
      }),
    );
  } catch (err) {
    setNodeFlash(flashEl, "error", err.message);
  } finally {
    endBusy(button, t("studio.pickSkills"));
  }
});
document.getElementById("skill-search").addEventListener("input", () => {
  showAllSkills = false;
  render();
});
document.getElementById("skill-search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
document.getElementById("tag-row").addEventListener("click", (event) => {
  const chip = event.target.closest("[data-tag]");
  if (!chip) return;
  const tag = chip.getAttribute("data-tag");
  showAllSkills = false;
  if (!tag || (activeTags.has(tag) && activeTags.size === 1)) {
    activeTags.clear();
  } else {
    activeTags = new Set(tag ? [tag] : []);
  }
  render();
});
document.getElementById("skill-grid").addEventListener("click", (event) => {
  if (event.target.closest("#skill-more")) {
    event.preventDefault();
    showAllSkills = true;
    render();
    return;
  }
  const mini = event.target.closest(".mini-tag");
  if (mini) {
    event.preventDefault();
    event.stopPropagation();
    const tag = mini.getAttribute("data-tag");
    activeTags =
      tag && activeTags.has(tag) && activeTags.size === 1
        ? new Set()
        : new Set(tag ? [tag] : []);
    render();
    return;
  }
  const check = event.target.closest("[data-check]");
  if (check) {
    event.preventDefault();
    event.stopPropagation();
    const id = check.getAttribute("data-check");
    if (!id) return;
    const group = relatedIds(id);
    const on = group.some((sid) => selected.has(sid));
    if (on) group.forEach((sid) => selected.delete(sid));
    else selected.add(id);
    if (EDIT_ID && allSkills.filter((s) => isChecked(s)).length === 0) {
      selected.add(id);
      setFlash("error", t("studio.needSkill"));
      paintCardCheck(check.closest(".lib-card"), true);
      return;
    }
    paintCardCheck(check.closest(".lib-card"), !on);
    updateSkillSummary();
    if (EDIT_ID) saveSkills();
    return;
  }
  const card = event.target.closest(".lib-card");
  if (!card) return;
  const id = card.getAttribute("data-id");
  if (!id) return;
  openId = openId === id ? "" : id;
  render();
  const skill = allSkills.find((item) => item.id === id);
  if (openId === id && skill && skill.source === "host" && !skill.body) {
    fetch("/library/skills/host?id=" + encodeURIComponent(id))
      .then((r) => r.json())
      .then((full) => {
        if (!full || !full.body) return;
        skill.body = full.body;
        if (openId === id) render();
      })
      .catch(() => {});
  }
});

document.getElementById("listing-url").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    document.getElementById("listing-draft").click();
  }
});
document.getElementById("listing-draft").addEventListener("click", async () => {
  const button = document.getElementById("listing-draft");
  const url = document.getElementById("listing-url").value.trim();
  const listingFlash = document.getElementById("listing-flash");
  if (!url) {
    setNodeFlash(listingFlash, "error", t("studio.listingNeedUrl"));
    return;
  }
  if (!beginBusy(button, t("studio.listingBusy"))) return;
  try {
    const response = await fetch("/generate/listing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: url }),
    });
    const body = await response.json();
    if (!response.ok) {
      setNodeFlash(listingFlash, "error", body.error || "draft failed");
      return;
    }
    form.name.value = body.name || "";
    form.handle.value = body.handle || "";
    form.oneLiner.value = body.oneLiner || "";
    const fill = (kind, draft, prompt) => {
      const block = document.querySelector('[data-kind="' + kind + '"]');
      if (!block || !draft) return;
      block.querySelector(".body").value = draft.body || "";
      if (block.querySelector(".gen-name")) {
        block.querySelector(".gen-name").value = draft.name || "";
      }
      if (prompt) block.querySelector(".prompt").value = prompt;
    };
    const prompt = body.oneLiner || body.name || "";
    fill("soul", body.soul, prompt);
    fill("agent", body.agent, prompt);
    fill("position", body.position, prompt);
    setNodeFlash(
      listingFlash,
      "health",
      body.thin ? t("studio.listingThin") : t("studio.listingDone"),
    );
    setFlash(
      "health",
      body.thin ? t("studio.listingThin") : t("studio.listingDone"),
    );
  } catch (err) {
    setNodeFlash(listingFlash, "error", err.message);
  } finally {
    endBusy(button, t("studio.listingDraft"));
  }
});

document.querySelectorAll(".generate").forEach((button) => {
  button.addEventListener("click", async () => {
    const block = button.closest(".markdown-block");
    const kind = block.getAttribute("data-kind");
    const prompt = block.querySelector(".prompt").value.trim();
    if (!prompt) {
      setBlockFlash(block, "error", t("studio.needPrompt", { kind: kind }));
      return;
    }
    if (!beginBusy(button, t("studio.generating"))) return;
    try {
      const response = await fetch("/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, prompt }),
      });
      const body = await response.json();
      if (!response.ok) {
        setBlockFlash(block, "error", body.error || "generate failed");
        return;
      }
      block.querySelector(".body").value = body.body;
      block.querySelector(".gen-name").value = body.name;
      if (EDIT_ID) {
        const saved = await saveMarkdown(
          kind,
          block.querySelector(".gen-row .block-flash"),
        );
        if (saved) {
          setBlockFlash(
            block,
            "health",
            body.source === "llm"
              ? t("studio.generatedSaved", { file: mdFile(kind) })
              : t("studio.generatedSavedLocal", { file: mdFile(kind) }),
          );
        }
      } else {
        setBlockFlash(
          block,
          "health",
          body.source === "llm"
            ? t("studio.generated", { kind: kind })
            : t("studio.generatedLocal", { kind: kind }),
        );
      }
    } catch (err) {
      setBlockFlash(block, "error", err.message);
    } finally {
      endBusy(button, t("studio.genMd"));
    }
  });
});

function mdFile(kind) {
  if (kind === "soul") return "SOUL.md";
  if (kind === "agent") return "AGENTS.md";
  if (kind === "position") return "POSITION.md";
  return kind;
}
function mdDraft(kind) {
  const block = document.querySelector('[data-kind="' + kind + '"]');
  if (!block) return null;
  const body = block.querySelector(".body").value;
  const name =
    (block.querySelector(".gen-name") && block.querySelector(".gen-name").value) ||
    block.querySelector(".prompt").value;
  return { name: name, body: body };
}
async function patchBot(payload, okText, flashEl) {
  const response = await fetch("/bots/" + encodeURIComponent(EDIT_ID), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) {
    setNodeFlash(flashEl, "error", body.error || "save failed");
    return null;
  }
  setNodeFlash(flashEl, "health", okText);
  return body;
}
async function saveMarkdown(kind, flashEl) {
  if (!EDIT_ID) return null;
  const el = flashEl || saveFlashEl(kind);
  if (kind === "identity") {
    return patchBot(
      {
        name: form.name.value,
        handle: form.handle.value,
        oneLiner: form.oneLiner.value,
      },
      t("studio.savedIdentity"),
      el,
    );
  }
  const draft = mdDraft(kind);
  if (!draft || !String(draft.body || "").trim()) {
    setNodeFlash(el, "error", t("studio.needPrompt", { kind: kind }));
    return null;
  }
  return patchBot({ [kind]: draft }, t("studio.savedMd", { file: mdFile(kind) }), el);
}
document.querySelectorAll(".save-md").forEach((button) => {
  button.addEventListener("click", () => {
    saveMarkdown(button.getAttribute("data-save"));
  });
});

let skillSaveSeq = 0;
async function saveSkills(flashEl) {
  const ids = [...checkedIds()];
  if (ids.length === 0) {
    setNodeFlash(flashEl, "error", t("studio.needSkill"));
    return false;
  }
  const seq = ++skillSaveSeq;
  try {
    const response = await fetch("/bots/" + encodeURIComponent(EDIT_ID), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skillIds: ids }),
    });
    const body = await response.json();
    if (seq !== skillSaveSeq) return false;
    if (!response.ok) {
      setNodeFlash(flashEl, "error", body.error || "save failed");
      return false;
    }
    if (Array.isArray(body.skillIds)) {
      const guild = await fetch("/library/skills")
        .then((r) => r.json())
        .catch(() => []);
      const host = allSkills.filter((item) => item.source === "host");
      allSkills = mergeSkills(Array.isArray(guild) ? guild : [], host);
      selected = new Set(body.skillIds);
    }
    if (!flashEl) setFlash("health", t("studio.skillsSaved"));
    syncCardChecks();
    return true;
  } catch (err) {
    if (seq !== skillSaveSeq) return false;
    setNodeFlash(flashEl, "error", err.message);
    return false;
  }
}

document.getElementById("delete-bot").addEventListener("click", async () => {
  if (!EDIT_ID) return;
  const handle = (form.handle.value || "").replace(/^@/, "");
  if (!confirm(t("bot.deleteConfirm", { handle: handle || EDIT_ID }))) return;
  try {
    const response = await fetch("/bots/" + encodeURIComponent(EDIT_ID), {
      method: "DELETE",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || t("deleteFailed"));
    window.location.href = "/studio";
  } catch (err) {
    setFlash("error", err.message);
  }
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (EDIT_ID) {
    saveMarkdown("identity");
    return;
  }
  const payload = {
    name: form.name.value,
    handle: form.handle.value,
    oneLiner: form.oneLiner.value,
    soul: {
      name: form.soulName.value || form.querySelector('[data-kind="soul"] .prompt').value,
      body: form.soulBody.value,
    },
    agent: {
      name: form.agentName.value || form.querySelector('[data-kind="agent"] .prompt').value,
      body: form.agentBody.value,
    },
    position: {
      name:
        form.positionName.value ||
        form.querySelector('[data-kind="position"] .prompt').value,
      body: form.positionBody.value,
    },
    skillIds: [...checkedIds()],
  };
  const response = await fetch("/bots", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const body = await response.json();
  if (!response.ok) {
    setFlash("error", body.error || "create failed");
    return;
  }
  flash.className = "health";
  const chatHref = "/#d/" + encodeURIComponent(body.id);
  flash.innerHTML = t("studio.seatedHtml", { handle: body.handle, href: chatHref });
  const roster = await fetch("/bots").then((r) => r.json());
  await renderRoster(Array.isArray(roster) ? roster : []);
});
let barBots = [];
const lookBusy = new Set();

function renderSideRoster(bots) {
  const hire = document.getElementById("side-hire");
  const box = document.getElementById("side-roster");
  if (hire) hire.classList.toggle("on", !EDIT_ID);
  if (!box) return;
  box.innerHTML = (bots || [])
    .map((bot) => {
      const on = EDIT_ID === bot.id ? " on" : "";
      return (
        "<a class=\"side-sub roster-bot" +
        on +
        "\" href=\"/edit/" +
        encodeURIComponent(bot.id) +
        "\"><strong>" +
        esc((bot.main ? "★ " : "") + (bot.name || bot.handle)) +
        "</strong><em>@" +
        esc(bot.handle) +
        "</em></a>"
      );
    })
    .join("");
}

function seatAvatarHtml(bot) {
  return (
    "<span class=\"roster-av\" style=\"background:" +
    hue(bot.handle || bot.id) +
    "\">" +
    avatarFace(bot) +
    "</span>"
  );
}

async function renderRoster(bots) {
  barBots = bots || [];
  renderSideRoster(barBots);
  const grid = document.getElementById("roster-grid");
  if (!grid) return;
  const diving = {};
  try {
    const space = await fetch("/workspace").then((r) => r.json());
    (space.live || []).forEach((row) => {
      if (row && row.botId) diving[row.botId] = true;
    });
  } catch {
    /* live indicator is optional */
  }
  if (!barBots.length) {
    grid.innerHTML = "<div class=\"empty\">" + esc(t("studio.noSeats")) + "</div>";
    return;
  }
  grid.innerHTML = barBots
    .map((bot) => {
      const active = EDIT_ID === bot.id ? " on" : "";
      const liveDot = diving[bot.id]
        ? "<span class=\"roster-live-dot\" title=\"" + esc(t("studio.diving")) + "\"></span>"
        : "";
      const bio = bot.oneLiner
        ? "<p class=\"roster-bio\">" + esc(bot.oneLiner) + "</p>"
        : "";
      const mainBtn = bot.main
        ? "<button type=\"button\" class=\"secondary\" data-clear-main=\"" +
          encodeURIComponent(bot.id) +
          "\">" +
          esc(t("mainBot.clear")) +
          "</button>"
        : "<button type=\"button\" class=\"secondary\" data-set-main=\"" +
          encodeURIComponent(bot.id) +
          "\">" +
          esc(t("mainBot.set")) +
          "</button>";
      return (
        "<article class=\"roster-card" +
        active +
        "\" data-bot-id=\"" +
        esc(bot.id) +
        "\">" +
        "<div class=\"roster-card-top\">" +
        seatAvatarHtml(bot) +
        "<div class=\"roster-id\"><strong>" +
        liveDot +
        esc((bot.main ? "★ " : "") + (bot.name || bot.handle)) +
        "</strong><span>@" +
        esc(bot.handle) +
        "</span></div></div>" +
        bio +
        "<div class=\"roster-acts\">" +
        "<a class=\"primary-ghost\" href=\"/#d/" +
        encodeURIComponent(bot.id) +
        "\">" +
        esc(t("studio.chatNow")) +
        "</a>" +
        "<a href=\"/edit/" +
        encodeURIComponent(bot.id) +
        "\">" +
        esc(t("studio.editSeat")) +
        "</a>" +
        mainBtn +
        "</div></article>"
      );
    })
    .join("");
}

async function requestLook(id) {
  const bot = barBots.find((item) => item.id === id);
  if (!bot || lookBusy.has(id)) return;
  const formBtn = document.getElementById("gen-look");
  if (formBtn && EDIT_ID === id && !beginBusy(formBtn, t("studio.genLookBusy"))) {
    return;
  }
  lookBusy.add(id);
  const idFlash = document.querySelector("#create-bot > .card .block-flash");
  if (idFlash && EDIT_ID === id) {
    setNodeFlash(idFlash, "muted", t("studio.genLookBusy"));
  }
  try {
    const response = await fetch("/bots/" + encodeURIComponent(id) + "/look", {
      method: "POST",
    });
    const body = await response.json();
    if (!response.ok) {
      if (idFlash && EDIT_ID === id) {
        setNodeFlash(idFlash, "error", body.error || t("studio.genLookFail"));
      }
      return;
    }
    const i = barBots.findIndex((item) => item.id === id);
    if (i >= 0) barBots[i] = Object.assign({}, barBots[i], body);
    await renderRoster(barBots);
    if (idFlash && EDIT_ID === id) {
      setNodeFlash(idFlash, "health", t("studio.genLookDone"));
    }
  } catch {
    if (idFlash && EDIT_ID === id) {
      setNodeFlash(idFlash, "error", t("studio.genLookFail"));
    }
  } finally {
    lookBusy.delete(id);
    if (formBtn && EDIT_ID === id) endBusy(formBtn, t("studio.genLook"));
  }
}

async function markMain(id, on) {
  try {
    const res = await fetch(
      "/main-bot",
      on
        ? {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ botId: id }),
          }
        : { method: "DELETE" },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setFlash("error", body.error || t("saveFailed"));
      return;
    }
    barBots = barBots.map((item) =>
      Object.assign({}, item, { main: on && item.id === id }),
    );
    await renderRoster(barBots);
  } catch (err) {
    setFlash("error", (err && err.message) || t("saveFailed"));
  }
}

document.getElementById("roster-grid")?.addEventListener("click", (event) => {
  const setMain = event.target.closest("[data-set-main]");
  if (setMain) {
    markMain(decodeURIComponent(setMain.getAttribute("data-set-main")), true);
    return;
  }
  const clearMain = event.target.closest("[data-clear-main]");
  if (clearMain) {
    markMain(decodeURIComponent(clearMain.getAttribute("data-clear-main")), false);
  }
});

document.getElementById("studio-new-btn")?.addEventListener("click", () => {
  if (EDIT_ID) {
    location.href = "/studio#hire";
    return;
  }
  const hire = document.getElementById("hire");
  if (hire) {
    hire.hidden = false;
    hire.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  form.name?.focus();
});

document.getElementById("gen-look").addEventListener("click", () => {
  if (EDIT_ID) requestLook(EDIT_ID);
});

async function boot() {
  let guild = [];
  let host = [];
  try {
    const [g, h] = await Promise.all([
      fetch("/library/skills").then((r) => r.json()),
      fetch("/library/skills/host?body=0").then(async (r) => {
        if (!r.ok) throw new Error("host skills " + r.status);
        return r.json();
      }),
    ]);
    guild = Array.isArray(g) ? g : [];
    host = Array.isArray(h) ? h : [];
  } catch (err) {
    setFlash("error", t("studio.hostFail") + " " + (err && err.message ? err.message : err));
  }
  allSkills = mergeSkills(guild, host);
  const bots = await fetch("/bots").then((r) => r.json());
  await renderRoster(Array.isArray(bots) ? bots : []);
  if (EDIT_ID) {
    const response = await fetch("/bots/" + encodeURIComponent(EDIT_ID));
    const bot = await response.json();
    if (!response.ok) {
      setFlash("error", bot.error || t("studio.notFound"));
      return;
    }
    form.name.value = bot.name;
    form.handle.value = bot.handle;
    form.oneLiner.value = bot.oneLiner || "";
    form.soulBody.value = (bot.soul && bot.soul.body) || "";
    form.agentBody.value = (bot.agent && bot.agent.body) || "";
    form.positionBody.value = (bot.position && bot.position.body) || "";
    if (bot.soul) form.soulName.value = bot.soul.name;
    if (bot.agent) form.agentName.value = bot.agent.name;
    if (bot.position) form.positionName.value = bot.position.name;
    selected = new Set(bot.skillIds || []);
    setFlash("muted", t("studio.editing", { handle: bot.handle }));
  }
  render();
}
window.addEventListener("guild-locale", () => {
  applyStudioCopy();
  render();
  renderRoster(barBots);
});
boot().catch((err) => setFlash("error", err.message));
