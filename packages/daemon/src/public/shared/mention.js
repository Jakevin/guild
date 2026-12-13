(function (root) {
  function mentionScanText(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ");
  }

  function mentionedBotIds(text, bots) {
    const scan = mentionScanText(text);
    const known = new Map(
      (bots || []).map((bot) => [String(bot.handle).toLowerCase(), bot.id]),
    );
    const out = [];
    const re = /(?:^|\s)@([A-Za-z0-9_-]+)\b/g;
    let row;
    while ((row = re.exec(scan))) {
      const id = known.get(String(row[1]).toLowerCase());
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  }

  function deferredHandles(text) {
    const raw = String(text || "");
    const out = [];
    const add = (name) => {
      const key = String(name || "").toLowerCase();
      if (key && out.indexOf(key) < 0) out.push(key);
    };
    const scan = raw.replace(/```[\s\S]*?```/g, " ");
    const cue =
      /(?:完成後|通過後|最後(?:才|由)?|才需要|才叫|才交)[^@\n]{0,24}@([A-Za-z0-9_-]+)/gi;
    const bare =
      /(?:完成後|才需要|才叫)\s*(?:call|ask|由)\s*`?@?([A-Za-z0-9_-]+)`?/gi;
    let row;
    while ((row = cue.exec(scan))) add(row[1]);
    while ((row = bare.exec(scan))) add(row[1]);
    const later =
      /^[ \t]*(?:\d+[.)、]\s*|[-*•]\s+)(?:通過後|最後|然後|之後|完成後)\s*`?@([A-Za-z0-9_-]+)`?/i;
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const hit = lines[i].match(later);
      if (hit) add(hit[1]);
    }
    return out;
  }

  function summonedBotIds(text, bots, scopeIds, opts) {
    const raw = String(text || "");
    const deferred = new Set(deferredHandles(raw));
    const members = new Set(scopeIds || []);
    const list = bots || [];
    const known = new Map(
      list
        .filter((bot) => !members.size || members.has(bot.id))
        .map((bot) => [String(bot.handle).toLowerCase(), bot.id]),
    );
    const out = [];
    const push = (id, handle) => {
      if (id && !deferred.has(handle) && !out.includes(id)) out.push(id);
    };
    let fence = false;
    const lines = raw.split(/\r?\n/);
    const lead = /^[ \t]*((?:@[A-Za-z0-9_-]+[\s,、]*)+)/;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.indexOf("```") === 0) {
        fence = !fence;
        continue;
      }
      if (fence) continue;
      const m = line.match(lead);
      if (!m) continue;
      const names = m[1].match(/@([A-Za-z0-9_-]+)/g) || [];
      for (let n = 0; n < names.length; n += 1) {
        const handle = names[n].slice(1).toLowerCase();
        push(known.get(handle), handle);
      }
    }
    if (out.length) return out;
    const fallback = mentionedBotIds(raw, list).filter((id) => {
      const bot = list.find((row) => row.id === id);
      return (
        bot &&
        (!members.size || members.has(id)) &&
        !deferred.has(String(bot.handle).toLowerCase())
      );
    });
    const limit = opts && typeof opts.fallbackLimit === "number" ? opts.fallbackLimit : 0;
    return limit > 0 ? fallback.slice(0, limit) : fallback;
  }

  const api = {
    mentionScanText,
    mentionedBotIds,
    deferredHandles,
    summonedBotIds,
  };
  root.GuildShared = Object.assign(root.GuildShared || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
