function replyQuoteHtml(msg) {
  if (!msg.replyTo) return "";
  const parent = state.messages.find((item) => item.id === msg.replyTo);
  if (!parent) return "";
  const whoBot = parent.author === "you" ? null : botById(parent.author);
  const who =
    parent.author === "you"
      ? t("you")
      : whoBot
        ? "@" + whoBot.handle
        : parent.author;
  return (
    '<button type="button" class="reply-quote" data-jump="' +
    escapeHtml(msg.replyTo) +
    '"><span class="reply-quote-who">' +
    escapeHtml(who) +
    "</span><span>" +
    escapeHtml(previewLine(parent.body, { stripMarkdown: true })) +
    "</span></button>"
  );
}
function renderTermBody(command, output) {
  const code = parseExitCode(output);
  const body = stripExitMarker(output) || "(no output)";
  return (
    '<div class="term-cmd">$ ' +
    escapeHtml(command || "") +
    "</div>" +
    (code
      ? '<div class="term-exit' +
        (code === "0" ? "" : " bad") +
        '">exit ' +
        escapeHtml(code) +
        "</div>"
      : "") +
    '<pre class="term-out">' +
    escapeHtml(body) +
    "</pre>"
  );
}
function renderReadBody(output) {
  return String(output || "")
    .split("\n")
    .slice(0, 200)
    .map(function (line, i) {
      return (
        '<div class="read-line"><span class="ln">' +
        (i + 1) +
        '</span><span class="lx">' +
        escapeHtml(line) +
        "</span></div>"
      );
    })
    .join("");
}
function iconThink() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M7 1.5c-2.2 1.3-3.6 3.4-3.6 5.5 0 2 1.6 3.5 3.6 3.5s3.6-1.5 3.6-3.5c0-2.1-1.4-4.2-3.6-5.5Z" stroke="currentColor" stroke-width="1.2"/><path d="M5.2 12.2h3.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
}
function iconWrench() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M8.7 3.2a2.6 2.6 0 0 1 2.1 2.1L8.2 7.9 6.1 5.8 8.7 3.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.1 5.8 2.4 11.2l.9.9 5.4-3.7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function iconSkill() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 2.4h6.2L11 4.2v7.4H3V2.4Z" stroke="currentColor" stroke-width="1.2"/><path d="M9.1 2.4v2H11" stroke="currentColor" stroke-width="1.2"/><path d="M5 7h4M5 9.2h4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
}
function iconTerm() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1.7" y="2.4" width="10.6" height="9.2" rx="1.4" stroke="currentColor" stroke-width="1.2"/><path d="M4 6.2 5.6 7.5 4 8.8M7.2 9.2h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function iconFile() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3.2 2.3h5.1L10.8 4.8v6.9H3.2V2.3Z" stroke="currentColor" stroke-width="1.2"/><path d="M8.2 2.3v2.6h2.6" stroke="currentColor" stroke-width="1.2"/></svg>';
}
function iconFolder() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2.3 4.2h3.1l1.1 1.2h5.2v6.2H2.3V4.2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
}
function iconPencil() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M8.4 2.6 11.4 5.6 5.2 11.8H2.2v-3L8.4 2.6Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
}
function iconImage() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="2.2" y="2.8" width="9.6" height="8.4" rx="1.4" stroke="currentColor" stroke-width="1.2"/><circle cx="5.1" cy="5.7" r="1" fill="currentColor"/><path d="M2.8 10.2 5.6 7.6l2 2 1.5-1.6 2.1 2.2" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
}
function iconAudio() {
  return '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3.2 5.4h2.1L8 3.2v7.6L5.3 8.6H3.2V5.4Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9.6 5.3a2.2 2.2 0 0 1 0 3.4M11.2 4.1a4 4 0 0 1 0 5.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
}
function iconStats() {
  return '<svg width="16" height="14" viewBox="0 0 16 14" fill="none" aria-hidden="true"><rect x="1.2" y="1.2" width="13.6" height="11.6" rx="2.4" stroke="currentColor" stroke-width="1.2"/><path d="M5 10V7.1M8 10V4.4M11 10V6.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
}
function usageFor(msg, index) {
  const raw = msg && msg.usage;
  const hasReal =
    raw &&
    (raw.totalTokens || raw.input || raw.output || raw.durationMs || raw.model);
  if (hasReal) return raw;
  const prev = index > 0 ? state.messages[index - 1] : null;
  const end = Date.parse(msg.finishedAt || msg.createdAt || 0);
  const startIso =
    (raw && raw.startedAt) ||
    (msg.finishedAt ? msg.createdAt : "") ||
    (prev && prev.createdAt) ||
    "";
  const start = Date.parse(startIso || 0);
  const durationMs =
    Number.isFinite(end) && Number.isFinite(start)
      ? Math.max(0, end - start)
      : 0;
  const bot = msg.author === "you" ? null : botById(msg.author);
  const ref = (bot && bot.model) || (modelCfg && modelCfg.default);
  const tools = (msg.parts || []).filter(
    (part) => part.type === "tool" || part.type === "skill",
  ).length;
  return {
    totalTokens: Math.ceil(String(msg.body || "").length / 4),
    durationMs: durationMs,
    rounds: tools ? tools + 1 : msg.author === "you" ? 0 : 1,
    model: ref && ref.model,
    provider: ref && ref.provider,
    estimated: true,
  };
}
function statsBtnHtml(id, on) {
  return (
    '<button type="button" class="stats-ico' +
    (on ? " on" : "") +
    '" data-stats="' +
    escapeHtml(id) +
    '" title="' +
    t("stats") +
    '" aria-label="' +
    t("stats") +
    '">' +
    iconStats() +
    "</button>"
  );
}
function statsPanelHtml(usage, msg) {
  if (!usage && !msg) return "";
  const model =
    usage && (usage.model || usage.provider)
      ? displayName({
          provider: usage.provider || "",
          model: usage.model || "",
        })
      : "—";
  const cost = usage ? formatUsd(usage.costUsd) : "";
  const subTokens =
    usage && (usage.input || usage.output || usage.cacheRead)
      ? t("stats.inOut", {
          in: formatCount(usage.input || 0),
          cache: formatCount(usage.cacheRead || 0),
          out: formatCount(usage.output || 0),
        })
      : usage && usage.estimated
        ? t("stats.estimated")
        : "";
  const subTime =
    usage && usage.rounds
      ? usage.rounds + " " + t("stats.rounds")
      : usage && usage.estimated
        ? t("stats.estimated")
        : "";
  const messageId = msg && msg.id ? String(msg.id) : "";
  return (
    '<div class="stats-panel">' +
    '<div class="stats-kicker"><span>' +
    t("stats.title") +
    (usage && usage.estimated ? " · " + t("stats.estimated") : "") +
    "</span>" +
    (messageId
      ? '<button type="button" class="stats-kicker-id" data-copy-stat="' +
        escapeHtml(messageId) +
        '" title="' +
        escapeHtml(t("copy")) +
        '">' +
        escapeHtml(messageId) +
        "</button>"
      : "") +
    "</div>" +
    '<div class="stats-grid">' +
    '<div class="stats-cell"><span>' +
    t("stats.tokens") +
    "</span><b>" +
    formatCount(usage && usage.totalTokens) +
    "</b>" +
    (subTokens ? "<em>" + escapeHtml(subTokens) + "</em>" : "") +
    "</div>" +
    '<div class="stats-cell"><span>' +
    t("stats.time") +
    "</span><b>" +
    formatDuration(usage && usage.durationMs) +
    "</b>" +
    (subTime ? "<em>" + escapeHtml(subTime) + "</em>" : "") +
    "</div>" +
    '<div class="stats-cell"><span>' +
    t("stats.model") +
    "</span><b>" +
    escapeHtml(model) +
    "</b>" +
    (cost ? "<em>" + escapeHtml(cost) + "</em>" : "") +
    "</div>" +
    "</div></div>"
  );
}
function partLabel(part) {
  if (part.type === "thinking") return t("think");
  if (part.type === "skill") return t("skill");
  if (part.type === "tool") return toolTitle(part.name);
  return "";
}
function traceSummary(parts) {
  const counts = {};
  const order = [];
  for (const part of parts) {
    const label = partLabel(part);
    if (!label) continue;
    if (!counts[label]) {
      counts[label] = 0;
      order.push(label);
    }
    counts[label] += 1;
  }
  return order
    .map((label) =>
      counts[label] > 1 ? label + " ×" + counts[label] : label,
    )
    .join(" · ");
}
function disclosureRow(opts) {
  const open = opts.open ? " open" : "";
  const stateAttr = opts.running ? "running" : opts.error ? "error" : "ok";
  const summaryClass = opts.error ? "row-summary err" : "row-summary";
  const kind = opts.cardKind ? " " + opts.cardKind : "";
  const bodyClass = (opts.card ? "row-card" : "row-body") + kind;
  const inner = opts.bodyHtml
    ? opts.bodyHtml
    : opts.body
      ? escapeHtml(opts.body)
      : "";
  const body = inner
    ? "<div class=\"" + bodyClass + "\">" + inner + "</div>"
    : "";
  return (
    "<details class=\"dsh-row\" data-state=\"" +
    stateAttr +
    "\"" +
    open +
    "><summary><span class=\"row-icon\">" +
    opts.icon +
    "</span><span class=\"row-title\">" +
    escapeHtml(opts.title) +
    "</span><span class=\"row-sep\" aria-hidden></span><span class=\"" +
    summaryClass +
    "\">" +
    escapeHtml(opts.summary || "") +
    "</span></summary>" +
    body +
    "</details>"
  );
}
function toolCard(part) {
  const err = Boolean(part.isError);
  if (part.name === "run") {
    const failed = err || /\[exit code: (?!0\b)\d+\]/.test(part.output || "");
    return disclosureRow({
      title: t("bash"),
      icon: iconTerm(),
      summary: part.label || part.detail || "bash",
      bodyHtml: renderTermBody(part.detail, part.output || ""),
      card: true,
      cardKind: "terminal",
      error: failed,
    });
  }
  if (part.name === "read") {
    return disclosureRow({
      title: t("read"),
      icon: iconFile(),
      summary: part.detail || "read",
      bodyHtml: renderReadBody(part.output || ""),
      card: true,
      cardKind: "read",
      error: err,
    });
  }
  if (part.name === "write") {
    return disclosureRow({
      title: t("write"),
      icon: iconPencil(),
      summary: String(part.detail || "write").split("\n")[0],
      body: part.output || "",
      card: true,
      cardKind: "diff",
      error: err,
    });
  }
  if (part.name === "list") {
    return disclosureRow({
      title: t("list"),
      icon: iconFolder(),
      summary: part.detail || "list",
      body: part.output || "",
      card: true,
      cardKind: "search",
      error: err,
    });
  }
  if (part.name === "spawn") {
    return disclosureRow({
      title: t("spawn"),
      icon: iconWrench(),
      summary: part.label || part.detail || "spawn",
      body: part.output || "",
      card: true,
      cardKind: "search",
      error: err,
    });
  }
  if (part.name === "image_gen") {
    const src = String(part.output || "").match(/\/generated\/[A-Za-z0-9._-]+/);
    const img = src
      ? '<img class="md-img" src="' +
        src[0] +
        '" alt="' +
        escapeHtml(part.detail || "image") +
        '" loading="lazy">'
      : "";
    return disclosureRow({
      title: t("imageGen"),
      icon: iconImage(),
      summary: part.detail || "image_gen",
      bodyHtml: img + (part.output ? "<pre class=\"term-out\">" + escapeHtml(part.output) + "</pre>" : ""),
      card: true,
      cardKind: "image",
      error: err,
    });
  }
  if (part.name === "tts") {
    const src = String(part.output || "").match(/\/generated\/[A-Za-z0-9._-]+\.mp3/i);
    const audio = src
      ? '<audio class="md-audio" controls preload="none" src="' +
        src[0] +
        '"></audio>'
      : "";
    return disclosureRow({
      title: t("tts"),
      icon: iconAudio(),
      summary: part.detail || "tts",
      bodyHtml: audio + (part.output ? "<pre class=\"term-out\">" + escapeHtml(part.output) + "</pre>" : ""),
      card: true,
      cardKind: "audio",
      error: err,
    });
  }
  return disclosureRow({
    title: toolTitle(part.name),
    icon: iconWrench(),
    summary: String(part.detail || part.name).split("\n")[0],
    body: part.output || "",
    card: true,
    error: err,
  });
}
function legacyParts(body) {
  const marker = "本機\n";
  if (!String(body).startsWith(marker)) {
    return [{ type: "text", text: body }];
  }
  const rest = String(body).slice(marker.length);
  const split = rest.indexOf("\n\n");
  const log = split >= 0 ? rest.slice(0, split) : rest;
  const answer = split >= 0 ? rest.slice(split + 2) : "";
  const parts = [];
  const blocks = log.split(/\n\n/);
  for (const block of blocks) {
    const line = block.trim();
    if (!line) continue;
    if (line.startsWith("$ ")) {
      const nl = line.indexOf("\n");
      parts.push({
        type: "tool",
        name: "run",
        detail: nl === -1 ? line.slice(2) : line.slice(2, nl),
        output: nl === -1 ? "" : line.slice(nl + 1),
      });
    } else {
      parts.push({ type: "tool", name: "run", detail: "", output: line });
    }
  }
  if (answer.trim()) parts.push({ type: "text", text: answer });
  return parts;
}
function partsOf(msg) {
  if (Array.isArray(msg.parts) && msg.parts.length) return msg.parts;
  return legacyParts(msg.body || "");
}
function renderAssistant(msg) {
  const parts = partsOf(msg);
  const chunks = [];
  let texts = [];
  let trace = [];
  let traceParts = [];
  function flushTexts() {
    const cleaned = texts.map(visibleAssistantText).filter(Boolean);
    texts = [];
    if (!cleaned.length) return;
    const html =
      '<div class="bubble">' +
      cleaned
        .map(function (text) {
          return '<div class="assistant-text md">' + formatInline(text) + "</div>";
        })
        .join("") +
      "</div>";
    const joined = cleaned.join("\n\n");
    if (joined.length > 6000) {
      chunks.push(
        '<details class="dsh-trace">' +
          "<summary><span class=\"row-icon\">" +
          iconWrench() +
          '</span><span class="row-title">' +
          t("trace.long") +
          '</span><span class="row-sep" aria-hidden></span><span class="row-summary">' +
          escapeHtml(previewLine(joined, { stripMarkdown: true })) +
          "</span></summary>" +
          html +
          "</details>",
      );
      return;
    }
    chunks.push(html);
  }
  function flushTrace() {
    if (!trace.length) return;
    chunks.push(
      '<details class="dsh-trace">' +
        "<summary><span class=\"row-icon\">" +
        iconWrench() +
        '</span><span class="row-title">' +
        t("trace.steps") +
        '</span><span class="row-sep" aria-hidden></span><span class="row-summary">' +
        escapeHtml(traceSummary(traceParts)) +
        "</span></summary><div class=\"dsh-trace-body\">" +
        trace.join("") +
        "</div></details>",
    );
    trace = [];
    traceParts = [];
  }
  parts.forEach((part) => {
    if (part.type === "thinking") {
      flushTexts();
      traceParts.push(part);
      trace.push(
        disclosureRow({
          title: t("think"),
          icon: iconThink(),
          summary: firstLine(part.text),
          body: part.text,
        }),
      );
      return;
    }
    if (part.type === "skill") {
      flushTexts();
      traceParts.push(part);
      trace.push(
        disclosureRow({
          title: t("skill"),
          icon: iconSkill(),
          summary: part.name,
          body: skillInstructions(part.output || ""),
          card: true,
        }),
      );
      return;
    }
    if (part.type === "tool") {
      flushTexts();
      traceParts.push(part);
      trace.push(toolCard(part));
      return;
    }
    flushTrace();
    texts.push(part.text || "");
  });
  flushTrace();
  flushTexts();
  return (
    replyQuoteHtml(msg) +
    '<div class="assistant-doc">' +
    chunks.join("") +
    "</div>"
  );
}
