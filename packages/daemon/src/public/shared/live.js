(function (root) {
  function roomLiveRows(serverLive, kind, id) {
    return (serverLive || []).filter(
      (row) => row.kind === kind && row.id === id,
    );
  }

  function liveTurnsFrom(body) {
    const rows =
      Array.isArray(body && body.bots) && body.bots.length
        ? body.bots
        : body && body.botId
          ? [body]
          : [];
    return rows
      .filter((row) => row && row.botId)
      .map((row) => ({
        botId: row.botId,
        thinking: row.thinking || "",
        steps: Array.isArray(row.steps) ? row.steps.slice(-5) : [],
        startedAt: row.startedAt || "",
        paused: Boolean(row.paused),
        grant: row.grant === "computer" ? "computer" : "",
        messageId: row.messageId ? String(row.messageId) : "",
        draft: row.draft ? String(row.draft) : "",
      }));
  }

  function parseExitCode(output) {
    const m = String(output || "").match(/\[exit code: (\d+)\]\s*$/m);
    return m ? m[1] : "";
  }

  function stripExitMarker(output) {
    return String(output || "")
      .replace(/\n?\[exit code: \d+\]\s*$/m, "")
      .trim();
  }

  function toolTitle(name, translate) {
    const tr = typeof translate === "function" ? translate : root.t || ((k) => k);
    if (name === "run") return tr("bash");
    if (name === "read") return tr("read");
    if (name === "write") return tr("write");
    if (name === "list") return tr("list");
    if (name === "spawn") return tr("spawn");
    return name || "Tool";
  }

  const api = {
    roomLiveRows,
    liveTurnsFrom,
    parseExitCode,
    stripExitMarker,
    toolTitle,
  };
  root.GuildShared = Object.assign(root.GuildShared || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
