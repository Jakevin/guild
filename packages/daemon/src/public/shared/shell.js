(function (root) {
  function setSubpageNavOpen(on) {
    if (typeof document === "undefined") return;
    const open = Boolean(on);
    document.body.classList.toggle("nav-open", open);
    const scrim = document.getElementById("nav-scrim");
    const toggle = document.getElementById("nav-toggle");
    if (scrim) scrim.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function bindSubpageDrawer() {
    if (typeof document === "undefined") return;
    const toggle = document.getElementById("nav-toggle");
    const scrim = document.getElementById("nav-scrim");
    const sidebar = document.querySelector("body.app .sidebar");
    if (!toggle || !scrim) return;
    if (toggle.dataset.drawerBound === "1") return;
    toggle.dataset.drawerBound = "1";

    toggle.addEventListener("click", () => {
      setSubpageNavOpen(!document.body.classList.contains("nav-open"));
    });
    scrim.addEventListener("click", () => setSubpageNavOpen(false));
    if (sidebar) {
      sidebar.addEventListener("click", (event) => {
        if (event.target.closest("a")) setSubpageNavOpen(false);
      });
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && document.body.classList.contains("nav-open")) {
        setSubpageNavOpen(false);
      }
    });
  }

  let toastTimer = 0;
  function showToast(text, ms) {
    if (typeof document === "undefined") return;
    const el = document.getElementById("toast");
    if (!el || !text) return;
    el.textContent = text;
    el.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("on"), ms || 2200);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bindSubpageDrawer);
    } else {
      bindSubpageDrawer();
    }
  }

  const api = {
    setSubpageNavOpen,
    bindSubpageDrawer,
    showToast,
  };
  root.GuildShared = Object.assign(root.GuildShared || {}, api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
