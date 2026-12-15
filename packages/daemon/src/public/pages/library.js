const flash = document.getElementById("flash");
const { COLORS, escapeHtml, hue, initials } = window.GuildShared;
const summaryEl = document.getElementById("lib-summary");

function libSection() {
  const p = location.pathname.replace(/\/+$/, "") || "/";
  if (p === "/subagents") return "subagents";
  if (p === "/mcp") return "mcp";
  return "skills";
}
function showLib() {
  const lib = libSection();
  document.body.setAttribute("data-lib", lib);
  document.body.setAttribute(
    "data-i18n-page",
    lib === "skills" ? "library" : lib,
  );
  document.querySelectorAll(".pane-head .tab").forEach((a) => {
    a.classList.toggle("on", a.getAttribute("data-lib") === lib);
  });
  document.title = t("title." + (lib === "skills" ? "library" : lib));
}
function chipRow(counts, activeTags) {
  const allOn = activeTags.size === 0;
  return (
    '<button type="button" class="chip' +
    (allOn ? " on" : "") +
    '" data-tag="">' +
    t("library.all") +
    "</button>" +
    counts
      .map(([tag, n]) => {
        const on = activeTags.has(tag) ? " on" : "";
        return (
          '<button type="button" class="chip' +
          on +
          '" data-tag="' +
          escapeHtml(tag) +
          '">' +
          escapeHtml(tagLabel(tag)) +
          ' <span class="chip-n">' +
          n +
          "</span></button>"
        );
      })
      .join("")
  );
}
function toggleTag(activeTags, tag) {
  if (!tag || (activeTags.has(tag) && activeTags.size === 1)) {
    activeTags.clear();
  } else {
    activeTags.clear();
    if (tag) activeTags.add(tag);
  }
}
function fail(err) {
  flash.className = "error";
  flash.textContent = err && err.message ? err.message : String(err);
}
function cleanDesc(desc) {
  const raw = String(desc || "").trim();
  return /^[>|][+-]*$/.test(raw) ? "" : raw;
}
function mergeCatalog(primary, secondary) {
  const out = [];
  const bySlug = new Map();
  const byName = new Map();
  const push = (item) => {
    if (!item || !item.id) return;
    const slug = String(item.slug || "").toLowerCase();
    const name = String(item.name || "").toLowerCase();
    const hit = (slug && bySlug.get(slug)) || (name && byName.get(name));
    if (hit) {
      if (!cleanDesc(hit.description) && cleanDesc(item.description)) {
        hit.description = cleanDesc(item.description);
      }
      if (!hit.path && item.path) hit.path = item.path;
      const mergedTags = new Set([...(hit.tags || []), ...(item.tags || [])]);
      hit.tags = [...mergedTags];
      return;
    }
    const copy = Object.assign({}, item, {
      description: cleanDesc(item.description),
    });
    out.push(copy);
    if (slug) bySlug.set(slug, copy);
    if (name) byName.set(name, copy);
  };
  for (const item of Array.isArray(primary) ? primary : []) push(item);
  for (const item of Array.isArray(secondary) ? secondary : []) push(item);
  return out;
}

function initSkills() {
  let allSkills = [];
  let bots = [];
  let openId = "";
  const activeTags = new Set();
  function tagPills(skill) {
    return (skill.tags || [])
      .map((tag) => {
        const on = activeTags.has(tag) ? " on" : "";
        return (
          '<span class="mini-tag' +
          on +
          '" data-tag="' +
          escapeHtml(tag) +
          '">' +
          escapeHtml(tagLabel(tag)) +
          "</span>"
        );
      })
      .join("");
  }
  function tagCounts() {
    const counts = new Map();
    for (const skill of allSkills) {
      for (const tag of skill.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }
  function usedBy(skillId) {
    return bots.filter((bot) => (bot.skillIds || []).includes(skillId));
  }
  function cardHtml(skill) {
    const desc = skill.description || "";
    const users = usedBy(skill.id);
    const source =
      skill.source === "host"
        ? skill.hostName || skill.host || t("library.local")
        : skill.source === "catalog"
          ? t("library.catalog")
          : t("library.user");
    const sourceTitle = skill.source === "host" && skill.path ? skill.path : "";
    const who =
      skill.source === "host"
        ? '<span class="muted">' + t("library.host") + "</span>"
        : users.length === 0
          ? '<span class="muted">' + t("library.unused") + "</span>"
          : users
              .map(
                (bot) =>
                  '<a href="/edit/' +
                  encodeURIComponent(bot.id) +
                  '">' +
                  escapeHtml(bot.name) +
                  "</a>",
              )
              .join("、");
    const open = openId === skill.id;
    return (
      '<article class="lib-card' +
      (open ? " open" : "") +
      '" data-id="' +
      escapeHtml(skill.id) +
      '">' +
      '<div class="skill-ico" style="background:' +
      hue(skill.slug || skill.id) +
      '">' +
      escapeHtml(initials(skill.name)) +
      "</div>" +
      '<div class="skill-meta"><strong>' +
      escapeHtml(skill.name) +
      '<span class="source-badge"' +
      (sourceTitle ? ' title="' + escapeHtml(sourceTitle) + '"' : "") +
      ">" +
      escapeHtml(source) +
      '</span></strong><em class="lib-desc">' +
      escapeHtml(desc) +
      "</em>" +
      (skill.tags && skill.tags.length
        ? '<p class="tag-list">' + tagPills(skill) + "</p>"
        : "") +
      '<p class="used-by">' +
      who +
      "</p>" +
      (sourceTitle
        ? '<p class="hint mono" title="' +
          escapeHtml(sourceTitle) +
          '">' +
          escapeHtml(sourceTitle) +
          "</p>"
        : "") +
      "</div>" +
      (open
        ? '<pre class="lib-body">' + escapeHtml(skill.body || "") + "</pre>"
        : "") +
      "</article>"
    );
  }
  function render() {
    document.getElementById("skill-tags").innerHTML = chipRow(
      tagCounts(),
      activeTags,
    );
    const q = document.getElementById("skill-search").value.toLowerCase();
    const pool = allSkills.filter((skill) => {
      const tags = skill.tags || [];
      const tagOk =
        activeTags.size === 0 || tags.some((tag) => activeTags.has(tag));
      const hay = (
        skill.name +
        " " +
        (skill.description || "") +
        " " +
        (skill.hostName || "") +
        " " +
        (skill.path || "") +
        " " +
        tags.map(tagLabel).join(" ") +
        " " +
        tags.join(" ")
      ).toLowerCase();
      return tagOk && (!q || hay.includes(q));
    });
    const filtering = Boolean(q) || activeTags.size > 0;
    summaryEl.textContent = filtering
      ? t("library.found", { n: pool.length, total: allSkills.length })
      : t("library.count", { n: allSkills.length });
    const grid = document.getElementById("skill-grid");
    if (pool.length === 0) {
      grid.innerHTML =
        '<section class="empty">' + t("library.emptyHtml") + "</section>";
      return;
    }
    grid.innerHTML = pool.map(cardHtml).join("");
  }
  document.getElementById("skill-search").addEventListener("input", render);
  document.getElementById("skill-tags").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    toggleTag(activeTags, chip.getAttribute("data-tag"));
    render();
  });
  document.getElementById("skill-grid").addEventListener("click", (event) => {
    const mini = event.target.closest(".mini-tag");
    if (mini) {
      toggleTag(activeTags, mini.getAttribute("data-tag"));
      render();
      return;
    }
    if (event.target.closest("a")) return;
    const card = event.target.closest(".lib-card");
    if (!card) return;
    const id = card.getAttribute("data-id");
    openId = openId === id ? "" : id;
    render();
  });
  window.addEventListener("guild-locale", render);
  Promise.all([
    fetch("/library/skills").then((r) => r.json()),
    fetch("/library/skills/host").then((r) => r.json()).catch(() => []),
    fetch("/bots").then((r) => r.json()),
  ])
    .then(([skills, host, roster]) => {
      allSkills = mergeCatalog(skills, host);
      bots = Array.isArray(roster) ? roster : [];
      render();
    })
    .catch(fail);
}

function initSubagents() {
  let allAgents = [];
  let openId = "";
  const activeTags = new Set();
  function tagPills(agent) {
    return (agent.tags || [])
      .map((tag) => {
        const on = activeTags.has(tag) ? " on" : "";
        return (
          '<span class="mini-tag' +
          on +
          '" data-tag="' +
          escapeHtml(tag) +
          '">' +
          escapeHtml(tagLabel(tag)) +
          "</span>"
        );
      })
      .join("");
  }
  function tagCounts() {
    const counts = new Map();
    for (const agent of allAgents) {
      for (const tag of agent.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }
  function cardHtml(agent) {
    const desc = agent.description || "";
    const source =
      agent.source === "host"
        ? agent.hostName || agent.host || t("library.local")
        : agent.source === "catalog"
          ? t("library.catalog")
          : t("library.user");
    const sourceTitle = agent.source === "host" && agent.path ? agent.path : "";
    const who =
      agent.source === "host"
        ? '<span class="muted">' + t("subagents.host") + "</span>"
        : '<span class="muted">' + t("subagents.spawnHint") + "</span>";
    const open = openId === agent.id;
    return (
      '<article class="lib-card' +
      (open ? " open" : "") +
      '" data-id="' +
      escapeHtml(agent.id) +
      '">' +
      '<div class="skill-ico" style="background:' +
      hue(agent.slug || agent.id) +
      '">' +
      escapeHtml(initials(agent.name)) +
      "</div>" +
      '<div class="skill-meta"><strong>' +
      escapeHtml(agent.name) +
      '<span class="source-badge"' +
      (sourceTitle ? ' title="' + escapeHtml(sourceTitle) + '"' : "") +
      ">" +
      escapeHtml(source) +
      '</span></strong><em class="lib-desc">' +
      escapeHtml(desc) +
      "</em>" +
      (agent.tags && agent.tags.length
        ? '<p class="tag-list">' + tagPills(agent) + "</p>"
        : "") +
      '<p class="used-by">' +
      who +
      "</p>" +
      (sourceTitle
        ? '<p class="hint mono" title="' +
          escapeHtml(sourceTitle) +
          '">' +
          escapeHtml(sourceTitle) +
          "</p>"
        : "") +
      "</div>" +
      (open
        ? '<pre class="lib-body">' +
          escapeHtml(agent.body || agent.instructions || "") +
          "</pre>"
        : "") +
      "</article>"
    );
  }
  function render() {
    document.getElementById("agent-tags").innerHTML = chipRow(
      tagCounts(),
      activeTags,
    );
    const q = document.getElementById("agent-search").value.toLowerCase();
    const pool = allAgents.filter((agent) => {
      const tags = agent.tags || [];
      const tagOk =
        activeTags.size === 0 || tags.some((tag) => activeTags.has(tag));
      const hay = (
        agent.name +
        " " +
        (agent.description || "") +
        " " +
        (agent.hostName || "") +
        " " +
        (agent.path || "") +
        " " +
        tags.map(tagLabel).join(" ") +
        " " +
        tags.join(" ")
      ).toLowerCase();
      return tagOk && (!q || hay.includes(q));
    });
    const filtering = Boolean(q) || activeTags.size > 0;
    summaryEl.textContent = filtering
      ? t("library.found", { n: pool.length, total: allAgents.length })
      : t("subagents.count", { n: allAgents.length });
    const grid = document.getElementById("agent-grid");
    if (pool.length === 0) {
      grid.innerHTML =
        '<section class="empty">' + t("subagents.emptyHtml") + "</section>";
      return;
    }
    grid.innerHTML = pool.map(cardHtml).join("");
  }
  document.getElementById("agent-search").addEventListener("input", render);
  document.getElementById("agent-tags").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    toggleTag(activeTags, chip.getAttribute("data-tag"));
    render();
  });
  document.getElementById("agent-grid").addEventListener("click", (event) => {
    const mini = event.target.closest(".mini-tag");
    if (mini) {
      toggleTag(activeTags, mini.getAttribute("data-tag"));
      render();
      return;
    }
    if (event.target.closest("a")) return;
    const card = event.target.closest(".lib-card");
    if (!card) return;
    const id = card.getAttribute("data-id");
    openId = openId === id ? "" : id;
    render();
  });
  window.addEventListener("guild-locale", render);
  Promise.all([
    fetch("/library/subagents").then((r) => r.json()),
    fetch("/library/subagents/host").then((r) => r.json()).catch(() => []),
  ])
    .then(([guild, host]) => {
      allAgents = mergeCatalog(guild, host);
      render();
    })
    .catch(fail);
}

function initMcp() {
  let allServers = [];
  let openId = "";
  const activeTags = new Set();
  function launchLine(server) {
    const launch = server.launch || {};
    if (launch.command) {
      return [launch.command].concat(launch.args || []).join(" ");
    }
    return launch.url || "";
  }
  function tagsOf(server) {
    if (server.source === "user") return ["Guild"];
    return [server.host || "host"];
  }
  function cardHtml(server) {
    const open = openId === server.id;
    const tags = tagsOf(server);
    const cmd = launchLine(server);
    const who =
      server.source === "host" ? t("mcp.host") : t("mcp.guildHint");
    const extra = open
      ? '<pre class="lib-body">' +
        escapeHtml(cmd) +
        "</pre>" +
        (server.source === "host"
          ? ""
          : '<p class="lib-act"><button type="button" class="secondary danger" data-del="' +
            escapeHtml(server.name) +
            '">' +
            t("mcp.delete") +
            "</button></p>")
      : "";
    return (
      '<article class="lib-card' +
      (open ? " open" : "") +
      '" data-id="' +
      escapeHtml(server.id) +
      '"><div class="skill-ico" style="background:' +
      hue(server.name) +
      '">' +
      escapeHtml(initials(server.name)) +
      '</div><div class="skill-meta"><strong>' +
      escapeHtml(server.name) +
      '<span class="source-badge">' +
      escapeHtml(server.source === "host" ? (server.host || t("library.local")) : "Guild") +
      '</span></strong><em class="lib-desc mono-cmd" title="' +
      escapeHtml(cmd) +
      '">' +
      escapeHtml(cmd) +
      '</em><p class="tag-list">' +
      tags
        .map(function (tag) {
          const on = activeTags.has(tag) ? " on" : "";
          return (
            '<span class="mini-tag' +
            on +
            '" data-tag="' +
            escapeHtml(tag) +
            '">' +
            escapeHtml(tag) +
            "</span>"
          );
        })
        .join("") +
      '</p><p class="used-by">' +
      who +
      "</p></div>" +
      extra +
      "</article>"
    );
  }
  function render() {
    const q = document.getElementById("mcp-search").value.toLowerCase();
    const pool = allServers.filter((server) => {
      const tags = tagsOf(server);
      const tagOk =
        activeTags.size === 0 || tags.some((tag) => activeTags.has(tag));
      const hay = (
        server.name +
        " " +
        launchLine(server) +
        " " +
        tags.join(" ")
      ).toLowerCase();
      return tagOk && (!q || hay.includes(q));
    });
    const counts = new Map();
    for (const server of allServers) {
      for (const tag of tagsOf(server)) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    const chips = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    document.getElementById("mcp-tags").innerHTML = chipRow(chips, activeTags);
    summaryEl.textContent = t("mcp.count", { n: allServers.length });
    const grid = document.getElementById("mcp-grid");
    if (!pool.length) {
      grid.innerHTML =
        '<section class="empty">' + t("mcp.emptyHtml") + "</section>";
      return;
    }
    grid.innerHTML = pool.map(cardHtml).join("");
  }
  document.getElementById("mcp-search").addEventListener("input", render);
  document.getElementById("mcp-tags").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    toggleTag(activeTags, chip.getAttribute("data-tag"));
    render();
  });
  document.getElementById("mcp-grid").addEventListener("click", async (event) => {
    const mini = event.target.closest(".mini-tag");
    if (mini) {
      toggleTag(activeTags, mini.getAttribute("data-tag"));
      render();
      return;
    }
    const del = event.target.closest("[data-del]");
    if (del) {
      event.stopPropagation();
      const name = del.getAttribute("data-del");
      const res = await fetch("/mcp/servers/" + encodeURIComponent(name), {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        flash.className = "error";
        flash.textContent = body.error || t("deleteFailed");
        return;
      }
      location.reload();
      return;
    }
    const card = event.target.closest(".lib-card");
    if (!card) return;
    const id = card.getAttribute("data-id");
    openId = openId === id ? "" : id;
    render();
  });
  window.addEventListener("guild-locale", render);
  Promise.all([
    fetch("/mcp/servers").then((r) => r.json()),
    fetch("/mcp/host").then((r) => r.json()).catch(() => []),
  ])
    .then(([guild, host]) => {
      const guildRows = Array.isArray(guild) ? guild : [];
      const taken = new Set(
        guildRows.map((row) => String(row.name || "").toLowerCase()),
      );
      const hostRows = (Array.isArray(host) ? host : []).filter(
        (row) => !taken.has(String(row.name || "").toLowerCase()),
      );
      allServers = guildRows.concat(hostRows);
      render();
    })
    .catch(fail);
}

showLib();
const section = libSection();
if (section === "subagents") initSubagents();
else if (section === "mcp") initMcp();
else initSkills();
window.addEventListener("guild-locale", showLib);
