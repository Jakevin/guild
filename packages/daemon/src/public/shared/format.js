(function (root) {
  const COLORS = ["#7c6af7", "#5b8def", "#2ea887", "#e07a3d", "#d4537e"];
  const SEAT_HUE = {
    infra: "#5b8def",
    pm: "#2ea887",
    rd: "#e07a3d",
    design: "#7c6af7",
    marketing: "#d4537e",
  };

  function hue(key) {
    const seat = SEAT_HUE[String(key).toLowerCase()];
    if (seat) return seat;
    let n = 0;
    for (const ch of String(key)) n = (n + ch.charCodeAt(0) * 17) % COLORS.length;
    return COLORS[n];
  }

  function initials(name) {
    const parts = String(name).replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/);
    if (parts[0] && /[A-Za-z]/.test(parts[0][0])) {
      const letters = parts.slice(0, 2).map((p) => p[0]).filter(Boolean);
      if (
        letters.length === 2 &&
        /[A-Za-z]/.test(letters[0]) &&
        /[A-Za-z]/.test(letters[1])
      ) {
        return letters.join("").toUpperCase();
      }
      return letters[0].toUpperCase();
    }
    const glyph = Array.from(String(name).replace(/\s+/g, ""))[0] || "?";
    return glyph;
  }

  function portraitUrl(bot) {
    const url = bot && typeof bot.portrait === "string" ? bot.portrait.trim() : "";
    return url.indexOf("/generated/") === 0 ? url : "";
  }

  function avatarFace(bot) {
    const src = portraitUrl(bot);
    if (src) return '<img alt="" src="' + escapeHtml(src) + '">';
    return escapeHtml(initials((bot && (bot.name || bot.handle)) || "?"));
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatInline(text) {
    return typeof root.renderMarkdown === "function"
      ? root.renderMarkdown(text)
      : escapeHtml(text);
  }

  function firstLine(text) {
    const raw = String(text || "").trim();
    const nl = raw.indexOf("\n");
    return nl === -1 ? raw : raw.slice(0, nl);
  }

  function skillInstructions(output) {
    const raw = String(output || "");
    const m = raw.match(/<skill_instructions>([\s\S]*?)<\/skill_instructions>/i);
    return (m ? m[1] : raw).trim();
  }

  function visibleAssistantText(text) {
    return String(text || "")
      .replace(/<skill_content\b[\s\S]*?<\/skill_content>/gi, "")
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
      .replace(/<available_skills>[\s\S]*?<\/available_skills>/gi, "")
      .trim();
  }

  function previewLine(text, opts) {
    if (opts && opts.stripMarkdown) {
      return String(text || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\|\s*:?-{2,}:?\s*/g, " ")
        .replace(/\|/g, " ")
        .replace(/(?:^|\n)\s*(?:[-*•+]|\d+[.)])\s+/g, " ")
        .replace(/[*_`#]+/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, opts.limit || 88);
    }
    return firstLine(text).replace(/\s+/g, " ").slice(0, (opts && opts.limit) || 120);
  }

  function formatCount(n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    return Math.round(Number(n)).toLocaleString();
  }

  function formatDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return "—";
    if (n < 1000) return "<1s";
    if (n < 60_000) {
      const sec = n / 1000;
      return (sec < 10 ? sec.toFixed(1) : Math.round(sec)) + "s";
    }
    const m = Math.floor(n / 60_000);
    const s = Math.round((n % 60_000) / 1000);
    return m + "m " + s + "s";
  }

  function formatUsd(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return "";
    if (v < 0.01) return "$" + v.toFixed(4);
    return "$" + v.toFixed(3);
  }

  function relTime(iso, translate) {
    const tr = typeof translate === "function" ? translate : root.t || ((k) => k);
    if (!iso) return tr("noActivity");
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return tr("noActivity");
    const d = Date.now() - at;
    if (d < 45000) return tr("justNow");
    if (d < 3600000) {
      return tr("minutesAgo", { n: Math.max(1, Math.floor(d / 60000)) });
    }
    const when = new Date(at);
    return (
      String(when.getMonth() + 1).padStart(2, "0") +
      "/" +
      String(when.getDate()).padStart(2, "0")
    );
  }

  const api = {
    COLORS,
    SEAT_HUE,
    hue,
    initials,
    portraitUrl,
    avatarFace,
    escapeHtml,
    formatInline,
    firstLine,
    skillInstructions,
    visibleAssistantText,
    previewLine,
    formatCount,
    formatDuration,
    formatUsd,
    relTime,
  };
  root.GuildShared = Object.assign(root.GuildShared || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
