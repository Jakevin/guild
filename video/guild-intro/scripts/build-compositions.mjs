import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(PROJECT_ROOT, "../..");
const MARK_SVG_SRC = join(REPO_ROOT, "site", "mark.svg");
const MARK_SVG_INLINE = readFileSync(MARK_SVG_SRC, "utf8").replace(/<\?xml[^>]*>\s*/i, "");

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sceneHeaderHtml(s) {
  return `
    <div class="scene-head">
      <div class="kicker-row">
        <span class="kicker-dot"></span>
        <span class="kicker">${esc(s.kicker)}</span>
      </div>
      <h2 class="scene-title">${esc(s.title)}</h2>
      <p class="scene-sub">${esc(s.subtitle)}</p>
    </div>
  `;
}

function renderSceneVisual(s, isZh) {
  switch (s.slug) {
    case "hook": {
      const seats = isZh
        ? [
            { tag: "I", handle: "@infra", name: "基建", color: "#5b8def" },
            { tag: "PM", handle: "@pm", name: "项目经理", color: "#2ea887" },
            { tag: "R", handle: "@rd", name: "研发", color: "#e07a3d" },
            { tag: "D", handle: "@design", name: "美术设计", color: "#7c6af7" },
            { tag: "M", handle: "@marketing", name: "营销", color: "#d4537e" },
          ]
        : [
            { tag: "I", handle: "@infra", name: "Infra", color: "#5b8def" },
            { tag: "PM", handle: "@pm", name: "Project Manager", color: "#2ea887" },
            { tag: "R", handle: "@rd", name: "RD", color: "#e07a3d" },
            { tag: "D", handle: "@design", name: "Design", color: "#7c6af7" },
            { tag: "M", handle: "@marketing", name: "Marketing", color: "#d4537e" },
          ];
      return `
        <div class="hook-stage">
          <div class="hook-left anim-box" data-anim="left">
            <div class="kicker-row">
              <span class="kicker-dot"></span>
              <span class="kicker">${esc(s.kicker)}</span>
            </div>
            <h1 class="hero-title">${esc(s.title)}</h1>
            <p class="hero-sub">${esc(s.subtitle)}</p>
            <div class="hero-specs">
              <div class="spec-cell"><b>Node ≥ 22.19</b><span>${isZh ? "本地运行" : "Local daemon"}</span></div>
              <div class="spec-cell"><b>127.0.0.1:7420</b><span>${isZh ? "深色珐琅大厅" : "Dark enamel hall"}</span></div>
              <div class="spec-cell"><b>MIT · $0</b><span>${isZh ? "开源免订阅" : "Open source"}</span></div>
            </div>
          </div>
          <div class="hook-right anim-box" data-anim="right">
            <div class="emblem-wrap">
              <div class="emblem-halo"></div>
              <div class="emblem-img emblem-svg-box">${MARK_SVG_INLINE}</div>
            </div>
            <div class="orbit-roster">
              ${seats
                .map(
                  (seat, idx) => `
                <div class="seat-pill anim-stagger" data-idx="${idx}">
                  <span class="av" style="background:${seat.color}">${seat.tag}</span>
                  <span class="seat-meta"><b>${esc(seat.handle)}</b><small>${esc(seat.name)}</small></span>
                </div>`,
                )
                .join("")}
            </div>
          </div>
        </div>
      `;
    }

    case "problem-model": {
      const roles = isZh
        ? [
            { tag: "I", handle: "@infra", desc: "环境 / 进程 / 沙箱", color: "#5b8def" },
            { tag: "PM", handle: "@pm", desc: "目标 / 排期 / 验收", color: "#2ea887" },
            { tag: "R", handle: "@rd", desc: "仓库 / 代码 / 测试", color: "#e07a3d" },
            { tag: "D", handle: "@design", desc: "视觉 / 排版 / 交互", color: "#7c6af7" },
            { tag: "M", handle: "@marketing", desc: "文案 / 传播 / 叙事", color: "#d4537e" },
          ]
        : [
            { tag: "I", handle: "@infra", desc: "Infra · Shell · Runtime", color: "#5b8def" },
            { tag: "PM", handle: "@pm", desc: "Goals · Deadlines · Scope", color: "#2ea887" },
            { tag: "R", handle: "@rd", desc: "Repo · Code · Verification", color: "#e07a3d" },
            { tag: "D", handle: "@design", desc: "UI · Tokens · Hierarchy", color: "#7c6af7" },
            { tag: "M", handle: "@marketing", desc: "Copy · Launch · Framing", color: "#d4537e" },
          ];
      return `
        ${sceneHeaderHtml(s)}
        <div class="split-2">
          <div class="panel-card muted-card anim-box" data-anim="left">
            <div class="card-bar">
              <span class="badge-muted">${isZh ? "常见单窗 AI" : "TYPICAL MONOLITH CHAT"}</span>
            </div>
            <ul class="chaos-list">
              <li><span class="dot-err"></span>${isZh ? "规划、改代码、写文案全部挤在一条上下文" : "Planning, code edits, and copy collide in one thread"}</li>
              <li><span class="dot-err"></span>${isZh ? "没有角色边界，指令互相覆盖" : "No role separation — prompts overwrite each other"}</li>
              <li><span class="dot-err"></span>${isZh ? "未经验证的幻觉结论直接混入记忆" : "Unverified guesses drift into chat history"}</li>
            </ul>
            <div class="channel-contract">
              <div class="mono-label">${isZh ? "GUILD 的做法 · 公开委托契约" : "GUILD MODEL · OPEN CONTRACT"}</div>
              <pre class="code-box">#feature-release · Channel.md
${isZh ? "目标：在今晚完成 v0.2.52 架构与页面验收。\n边界：按席位 @mention 派工，不越权抢答。" : "Goal: Ship v0.2.52 verification tonight.\nRule: @mention one seat — no uninvited replies."}</pre>
            </div>
          </div>
          <div class="panel-card active-card anim-box" data-anim="right">
            <div class="card-bar">
              <span class="badge-gold">${isZh ? "五席常驻编制 · 各自独立技能" : "FIVE NAMED SEATS · ISOLATED SKILLS"}</span>
            </div>
            <div class="role-stack">
              ${roles
                .map(
                  (r, i) => `
                <div class="role-row anim-stagger" data-idx="${i}">
                  <span class="av av-lg" style="background:${r.color}">${r.tag}</span>
                  <div class="role-text">
                    <b>${esc(r.handle)}</b>
                    <span>${esc(r.desc)}</span>
                  </div>
                  <span class="role-state">${isZh ? "待命 · 静默" : "Standby"}</span>
                </div>`,
                )
                .join("")}
            </div>
          </div>
        </div>
      `;
    }

    case "live-hall": {
      return `
        ${sceneHeaderHtml(s)}
        <div class="hall-mock anim-box" data-anim="scale">
          <aside class="hall-rail">
            <div class="rail-title">${isZh ? "据点编制 · ROSTER" : "ROSTER"}</div>
            <div class="rail-seat"><span class="av" style="background:#5b8def">I</span><span>@infra</span></div>
            <div class="rail-seat seat-active-pm"><span class="av" style="background:#2ea887">PM</span><span>@pm</span><em class="seat-tag">${isZh ? "回应中" : "Active"}</em></div>
            <div class="rail-seat seat-active-rd"><span class="av" style="background:#e07a3d">R</span><span>@rd</span><em class="seat-tag">${isZh ? "次轮" : "Next"}</em></div>
            <div class="rail-seat"><span class="av" style="background:#7c6af7">D</span><span>@design</span></div>
            <div class="rail-seat"><span class="av" style="background:#d4537e">M</span><span>@marketing</span></div>
          </aside>
          <div class="hall-main">
            <div class="hall-topbar">
              <span><b>#release-hall</b> · 127.0.0.1:7420</span>
              <span class="pill-live">${isZh ? "仅被点名席位作答" : "Only @mentioned seat replies"}</span>
            </div>
            <div class="hall-thread">
              <div class="msg-row you anim-stagger" data-idx="0">
                <div class="bubble you-bubble">
                  <div class="msg-who">${isZh ? "你" : "you"}</div>
                  <div>${isZh ? "@pm 现在最重要的一件事是什么？" : "@pm What is the single priority right now?"}</div>
                </div>
              </div>
              <div class="msg-row bot anim-stagger" data-idx="1">
                <span class="av" style="background:#2ea887">PM</span>
                <div class="bubble bot-bubble">
                  <div class="msg-who">@pm · ${isZh ? "项目经理" : "Project Manager"}</div>
                  <div>${isZh ? "先锁死今晚目标与截止线：只完成 @mention 调度验证，不开新功能分支。" : "Goal first: verify @mention dispatch and CI tests tonight. Do not start unrelated scope."}</div>
                </div>
              </div>
              <div class="msg-row you anim-stagger" data-idx="2">
                <div class="bubble you-bubble">
                  <div class="msg-who">${isZh ? "你" : "you"}</div>
                  <div>${isZh ? "@rd 检查当前代码库状态，先只读核实。" : "@rd Inspect the repo on disk and report facts only."}</div>
                </div>
              </div>
              <div class="msg-row bot anim-stagger" data-idx="3">
                <span class="av" style="background:#e07a3d">R</span>
                <div class="bubble bot-bubble">
                  <div class="msg-who">@rd · ${isZh ? "研发" : "RD"}</div>
                  <div>${isZh ? "已核对 packages/daemon：607 项测试通过（606 pass, 0 fail），未改动核心配置。" : "Checked packages/daemon on disk: 606/607 tests passing, 0 failed, zero unrequested edits."}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    case "soul-memory": {
      return `
        ${sceneHeaderHtml(s)}
        <div class="split-2">
          <div class="panel-card anim-box" data-anim="left">
            <div class="card-bar">
              <span class="badge-steel">SOUL.md · @pm</span>
              <span class="badge-gold">${isZh ? "实时改写声线" : "LIVE VOICE EDIT"}</span>
            </div>
            <pre class="code-box soul-box"># Project Manager

## Voice
- First the goal and deadline, then detail.
<span class="code-highlight">+ Start every reply with "Ship it:"
+ Keep to two crisp sentences. No bullets.</span></pre>
            <div class="soul-reply-preview anim-stagger" data-idx="1">
              <span class="av" style="background:#2ea887">PM</span>
              <div>
                <div class="msg-who">@pm · ${isZh ? "更新后下一轮" : "Next turn response"}</div>
                <div class="reply-line">${isZh ? "Ship it: 聚焦发布前最后两项测试，立即点名 @rd 合并分支。" : "Ship it: Lock the final verification pass tonight. Hand off to @rd and stay on scope."}</div>
              </div>
            </div>
          </div>
          <div class="panel-card anim-box" data-anim="right">
            <div class="card-bar">
              <span class="badge-steel">MEMORY.md</span>
              <span class="badge-green">${isZh ? "先验真，再落盘" : "VERIFIED BEFORE WRITE"}</span>
            </div>
            <div class="verify-pipeline">
              <div class="pipe-step anim-stagger" data-idx="0">
                <span class="pipe-num">01</span>
                <div><b>${isZh ? "回合执行工具调用" : "Seat executes host tools"}</b><span>run / write / browser</span></div>
              </div>
              <div class="pipe-step anim-stagger" data-idx="1">
                <span class="pipe-num">02</span>
                <div><b>${isZh ? "校验实际工具回执" : "Execution trace checked"}</b><span>${isZh ? "未实际运行与核验的结果不入库" : "Reject unverified claims before save"}</span></div>
              </div>
              <div class="pipe-step highlight-step anim-stagger" data-idx="2">
                <span class="pipe-num">03</span>
                <div><b>${isZh ? "写入本机 MEMORY.md" : "Persist to MEMORY.md"}</b><span>${isZh ? "纯文本 Markdown，人类可读可改" : "Plain Markdown memory under workspace"}</span></div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    case "master-waves": {
      return `
        ${sceneHeaderHtml(s)}
        <div class="master-board">
          <div class="master-top panel-card anim-box" data-anim="up">
            <div class="master-badge"><span class="dot-gold"></span><b>${isZh ? "公会会长 · Guild Master" : "GUILD MASTER"}</b><span>${isZh ? "只调度不开差 · 不入席位编制" : "Orchestrates channels & seats · Stays off every roster"}</span></div>
            <div class="master-tags">
              <span>${isZh ? "开设频道" : "Open Channels"}</span>
              <span>${isZh ? "增补席位" : "Create Seats"}</span>
              <span>${isZh ? "@quest / @all 广播" : "Scoped Broadcast"}</span>
            </div>
          </div>
          <div class="wave-grid">
            <div class="panel-card wave-card anim-stagger" data-idx="0">
              <div class="wave-tag">${isZh ? "WAVE 1 · 并行分波" : "WAVE 1 · PARALLEL"}</div>
              <div class="wave-item"><span class="av" style="background:#2ea887">PM</span><div><b>1. @pm</b><span>${isZh ? "拆分阶段目标与里程碑" : "Lock release scope & deadline"}</span></div></div>
              <div class="wave-item"><span class="av" style="background:#e07a3d">R</span><div><b>2. @rd</b><span>${isZh ? "扫描源码并修复回归测试" : "Inspect repo & run test suite"}</span></div></div>
            </div>
            <div class="wave-gate anim-stagger" data-idx="1">
              <div class="gate-pill">${isZh ? "「完成后」/「最后」" : "Gate · After completion"}</div>
              <div class="gate-arrow">→</div>
            </div>
            <div class="panel-card wave-card anim-stagger" data-idx="2">
              <div class="wave-tag badge-gold">${isZh ? "WAVE 2 · 顺序接力" : "WAVE 2 · STAGED"}</div>
              <div class="wave-item"><span class="av" style="background:#7c6af7">D</span><div><b>@design</b><span>${isZh ? "统一页面视觉与动效收口" : "Verify visual hierarchy & UI polish"}</span></div></div>
              <div class="wave-item"><span class="av" style="background:#d4537e">M</span><div><b>@marketing</b><span>${isZh ? "汇总发版亮点与更新说明" : "Draft release summary & site copy"}</span></div></div>
            </div>
          </div>
        </div>
      `;
    }

    case "branch-mobile": {
      return `
        ${sceneHeaderHtml(s)}
        <div class="split-2">
          <div class="panel-card anim-box" data-anim="left">
            <div class="card-bar">
              <span class="badge-gold">${isZh ? "支线分支 · BRANCH QUEST" : "BRANCH A QUEST"}</span>
            </div>
            <div class="branch-tree">
              <div class="branch-node parent-node">
                <b>#main-hall</b>
                <span>${isZh ? "主频道上下文保持干净" : "Parent channel stays clean"}</span>
              </div>
              <div class="branch-connector">↘ ${isZh ? "从某条消息分叉" : "Fork from message"}</div>
              <div class="branch-node child-node anim-stagger" data-idx="1">
                <b>#branch/perf-audit</b>
                <span>${isZh ? "继承席位编制 · Channel.md · 最近 20 条消息" : "Inherits roster, Channel.md, up to 20 messages"}</span>
              </div>
              <div class="branch-connector">↗ ${isZh ? "结案合并回主任务" : "Close merges MEMORY.md back"}</div>
            </div>
          </div>
          <div class="panel-card phone-wrap anim-box" data-anim="right">
            <div class="phone-bezel">
              <div class="phone-head">
                <span>127.0.0.1:7420<b>/m</b></span>
                <span class="pill-live">HTTP</span>
              </div>
              <div class="phone-body">
                <div class="mini-msg bot">${isZh ? "@rd 已跑完 607 项测试" : "@rd 607 tests verified"}</div>
                <div class="mini-msg you">${isZh ? "很好，准备发版推送" : "Good — tag & release next"}</div>
              </div>
              <div class="phone-actions">
                <span>${isZh ? "阅读" : "Read"}</span>
                <span>${isZh ? "回复" : "Reply"}</span>
                <span class="act-gold">${isZh ? "引导 Steer" : "Steer"}</span>
                <span class="act-red">${isZh ? "中止 Stop" : "Stop"}</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    case "harness-mcp": {
      const nodes = isZh
        ? [
            { top: "@handle", sub: "精准路由" },
            { top: "chatReply", sub: "会话装配" },
            { top: "HarnessService.turn", sub: "策略与 MCP 注入" },
            { top: "runAgentLoop", sub: "有上限循环执行" },
          ]
        : [
            { top: "@handle", sub: "Targeted dispatch" },
            { top: "chatReply", sub: "generate.ts" },
            { top: "HarnessService.turn", sub: "Policy + MCP" },
            { top: "runAgentLoop", sub: "Bounded harness" },
          ];
      return `
        ${sceneHeaderHtml(s)}
        <div class="harness-stack">
          <div class="pipeline-row anim-box" data-anim="up">
            ${nodes
              .map(
                (n, i) => `
              <div class="pipe-box anim-stagger" data-idx="${i}">
                <b>${esc(n.top)}</b>
                <span>${esc(n.sub)}</span>
              </div>
              ${i < nodes.length - 1 ? '<span class="pipe-sep">→</span>' : ""}`,
              )
              .join("")}
          </div>
          <div class="tri-grid">
            <div class="panel-card anim-stagger" data-idx="0">
              <div class="badge-steel">${isZh ? "安全并发与实时中断" : "GATED TOOLS & STEER"}</div>
              <p class="tri-body">${isZh ? "<code>gateTool</code> 校验权限后 <code>Promise.all</code> 并发执行；输入 <code>&lt;user_steer&gt;</code> 下轮生效，Stop 立刻触发 <code>AbortSignal</code>。" : "<code>gateTool</code> + <code>Promise.all</code> run bounded calls; <code>&lt;user_steer&gt;</code> injects mid-flight; Stop aborts via <code>AbortSignal</code>."}</p>
            </div>
            <div class="panel-card anim-stagger" data-idx="1">
              <div class="badge-steel">${isZh ? "零导入直连本机 MCP" : "LIVE HOST MCP STDIO"}</div>
              <p class="tri-body">${isZh ? "自动桥接本机 Claude / Cursor / Codex stdio MCP 服务，技能正文仅在调用 <code>skill</code> 时懒加载，节省上下文。" : "Reads existing Claude, Cursor, and Codex stdio configs directly — no import step. Skill bodies load lazily only when invoked."}</p>
            </div>
            <div class="panel-card anim-stagger" data-idx="2">
              <div class="badge-steel">${isZh ? "隔离快照浏览器" : "ISOLATED CHROME SNAPSHOT"}</div>
              <p class="tri-body">${isZh ? "将最近使用的 Chrome 鉴权状态快照到独立目录 <code>~/.guild/browser-profile</code>，绝不触碰你正在运行的浏览器。" : "Snapshots <code>last_used</code> Chrome auth into <code>~/.guild/browser-profile</code> — never hijacking your active Chrome profile."}</p>
            </div>
          </div>
        </div>
      `;
    }

    case "models-cron-guards": {
      return `
        ${sceneHeaderHtml(s)}
        <div class="tri-grid">
          <div class="panel-card pillar-card anim-stagger" data-idx="0">
            <div class="pillar-top">
              <span class="badge-gold">MODELS</span>
              <h3>${isZh ? "免密钥起步 + 推理档位" : "OpenCode Free & Effort"}</h3>
            </div>
            <ul class="pillar-list">
              <li>${isZh ? "默认接通 <b>OpenCode Free</b>" : "Default path works with zero API keys"}</li>
              <li>${isZh ? "支持 Antigravity / OpenAI / Anthropic" : "Switch providers anytime in <code>/settings</code>"}</li>
              <li>${isZh ? "推理强度按模型支持切换 Fast 档位" : "Effort control (<code>low</code> / <code>minimal</code>)"}</li>
            </ul>
          </div>
          <div class="panel-card pillar-card anim-stagger" data-idx="1">
            <div class="pillar-top">
              <span class="badge-steel">SCHEDULE</span>
              <h3>${isZh ? "口语化定时巡检" : "Natural-Language Cron"}</h3>
            </div>
            <ul class="pillar-list">
              <li>${isZh ? "<code>every 2h</code> / <code>in 30m</code> / <code>0 9 * * *</code>" : "Write <code>every 2h</code>, <code>in 30m</code>, or cron"}</li>
              <li>${isZh ? "独立作业页 <code>#s/&lt;id&gt;</code> 监控回流" : "Per-job sheet <code>#s/&lt;id&gt;</code>"}</li>
              <li>${isZh ? "支持暂停、恢复与一键测试执行" : "Pause, resume, or trigger test turns"}</li>
            </ul>
          </div>
          <div class="panel-card pillar-card anim-stagger" data-idx="2">
            <div class="pillar-top">
              <span class="badge-green">GUARDS</span>
              <h3>${isZh ? "本地权限与隐私护栏" : "Local Security Guards"}</h3>
            </div>
            <ul class="pillar-list">
              <li>${isZh ? "默认 <code>workspace_write</code> 沙箱" : "Default <code>workspace_write</code> sandbox"}</li>
              <li>${isZh ? "拒绝跨站 <code>Origin</code> 请求" : "Foreign <code>Origin</code> headers refused"}</li>
              <li>${isZh ? "隐藏凭证档，MCP 环境值脱敏 <code>***</code>" : "Secret files hidden; MCP env masked <code>***</code>"}</li>
            </ul>
          </div>
        </div>
      `;
    }

    case "cta-outro": {
      return `
        <div class="outro-stage">
          <div class="outro-left anim-box" data-anim="left">
            <div class="kicker-row">
              <span class="kicker-dot"></span>
              <span class="kicker">${esc(s.kicker)}</span>
            </div>
            <h2 class="outro-title">${esc(s.title)}</h2>
            <p class="hero-sub">${esc(s.subtitle)}</p>
            <div class="term-window">
              <div class="term-bar"><span>zsh · local</span><span>MIT · $0</span></div>
              <pre class="term-code"><span class="prompt">$</span> npx @kevin5251984/guild web
<span class="dim"># listening on http://127.0.0.1:7420</span></pre>
            </div>
            <div class="url-row">
              <span><b>Site</b> jakevin.github.io/guild</span>
              <span><b>GitHub</b> github.com/Jakevin/guild</span>
            </div>
          </div>
          <div class="outro-right anim-box" data-anim="right">
            <div class="emblem-wrap outro-emblem">
              <div class="emblem-halo"></div>
              <div class="emblem-img emblem-svg-box outro-svg">${MARK_SVG_INLINE}</div>
            </div>
            <div class="outro-brand">Guild · v0.2.52</div>
          </div>
        </div>
      `;
    }

    default:
      return sceneHeaderHtml(s);
  }
}

function buildHtml(timeline) {
  const isZh = timeline.locale === "zh-CN";
  const totalSec = timeline.totalDurationSec;
  const captionItems = [];

  for (const scene of timeline.scenes) {
    for (const line of scene.lines) {
      captionItems.push({
        ...line,
        sceneId: scene.id,
      });
    }
  }

  return `<!doctype html>
<html lang="${isZh ? "zh-Hans" : "en"}">
<head>
  <meta charset="utf-8" />
  <title>Guild v0.2.52 — ${isZh ? "中文介绍影片" : "Product Introduction"}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Newsreader:opsz,wght@6..72,500;6..72,600&family=Noto+Sans+SC:wght@400;500;700&family=Noto+Serif+SC:wght@500;600&display=swap" />
  <style>
    :root {
      --enamel: #0B0E12;
      --panel: #10141A;
      --lift: #161C24;
      --fill: #141A22;
      --line: #1C222C;
      --line-strong: #2B3647;
      --paper: #F3EFE6;
      --text: #E8E4DC;
      --muted: #98A0AB;
      --steel: #A8B0BC;
      --signal: #C9A227;
      --you: #B6D4C4;
      --you-text: #1A2420;
      --ok: #9fdfb2;
      --err: #f0a8a8;
      --serif: "Newsreader", "Noto Serif SC", Georgia, serif;
      --sans: "Inter", "Noto Sans SC", system-ui, sans-serif;
      --mono: "JetBrains Mono", ui-monospace, monospace;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 1920px;
      height: 1080px;
      overflow: hidden;
      background: var(--enamel);
      color: var(--text);
      font-family: var(--sans);
      -webkit-font-smoothing: antialiased;
    }
    [data-composition-id="root"] {
      position: relative;
      width: 1920px;
      height: 1080px;
      overflow: hidden;
      background:
        radial-gradient(1200px 580px at 50% -120px, rgba(168, 176, 188, 0.14), transparent 65%),
        radial-gradient(900px 520px at 85% 95%, rgba(201, 162, 39, 0.08), transparent 65%),
        var(--enamel);
    }
    .bg-grid {
      position: absolute;
      inset: 0;
      pointer-events: none;
      background-image:
        linear-gradient(to right, rgba(168, 176, 188, 0.045) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(168, 176, 188, 0.045) 1px, transparent 1px);
      background-size: 96px 96px;
    }
    .bg-vignette {
      position: absolute;
      inset: 0;
      pointer-events: none;
      background: radial-gradient(circle at 50% 45%, transparent 45%, rgba(6, 8, 11, 0.65) 100%);
    }
    .top-chrome {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 74px;
      padding: 0 72px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 2px solid var(--line);
      background: rgba(11, 14, 18, 0.85);
      z-index: 20;
    }
    .chrome-brand {
      display: flex;
      align-items: center;
      gap: 14px;
      font-family: var(--serif);
      font-size: 28px;
      font-weight: 600;
      color: var(--paper);
      letter-spacing: 0.03em;
    }
    .chrome-brand img {
      border-radius: 50%;
    }
    .chrome-meta {
      display: flex;
      align-items: center;
      gap: 18px;
      font-family: var(--mono);
      font-size: 21px;
      color: var(--steel);
    }
    .chrome-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--signal);
    }
    .progress-track {
      position: absolute;
      bottom: -2px;
      left: 0;
      right: 0;
      height: 3px;
      background: var(--line);
    }
    .progress-fill {
      width: 100%;
      height: 100%;
      transform-origin: left center;
      background: linear-gradient(90deg, var(--steel), var(--signal));
    }

    .scene {
      position: absolute;
      inset: 0;
      z-index: 10;
    }
    .scene-content {
      width: 100%;
      height: 100%;
      padding: 96px 96px 168px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 22px;
    }

    .scene-head {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .kicker-row {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .kicker-dot {
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: var(--signal);
    }
    .kicker {
      font-family: var(--mono);
      font-size: 22px;
      letter-spacing: 0.14em;
      color: var(--steel);
      text-transform: uppercase;
    }
    .scene-title {
      margin: 0;
      font-family: var(--serif);
      font-size: 62px;
      line-height: 1.12;
      letter-spacing: -0.02em;
      color: var(--paper);
    }
    .scene-sub {
      margin: 0;
      font-size: 30px;
      line-height: 1.4;
      color: var(--muted);
    }

    /* Scene 1 Hook */
    .hook-stage, .outro-stage {
      display: grid;
      grid-template-columns: 1.25fr 0.95fr;
      gap: 56px;
      align-items: center;
      width: 100%;
    }
    .hero-title {
      margin: 14px 0 18px;
      font-family: var(--serif);
      font-size: 86px;
      line-height: 1.06;
      letter-spacing: -0.03em;
      color: var(--paper);
    }
    .hero-sub {
      margin: 0 0 34px;
      font-size: 34px;
      line-height: 1.45;
      color: var(--steel);
    }
    .hero-specs {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      border: 2px solid var(--line-strong);
      border-radius: 16px;
      background: var(--panel);
      overflow: hidden;
    }
    .spec-cell {
      padding: 20px 22px;
      border-right: 2px solid var(--line);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .spec-cell:last-child { border-right: 0; }
    .spec-cell b {
      font-family: var(--mono);
      font-size: 24px;
      color: var(--paper);
    }
    .spec-cell span {
      font-size: 22px;
      color: var(--muted);
    }
    .hook-right {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 28px;
    }
    .emblem-wrap {
      position: relative;
      display: grid;
      place-items: center;
      padding: 16px;
    }
    .emblem-halo {
      position: absolute;
      width: 310px;
      height: 310px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(201, 162, 39, 0.22), rgba(168, 176, 188, 0.14) 55%, transparent 72%);
    }
    .emblem-img {
      position: relative;
      display: block;
      border-radius: 50%;
    }
    .emblem-svg-box {
      width: 230px;
      height: 230px;
    }
    .emblem-svg-box.outro-svg {
      width: 290px;
      height: 290px;
    }
    .emblem-svg-box svg {
      display: block;
      width: 100%;
      height: 100%;
    }
    .orbit-roster {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 14px;
      width: 100%;
    }
    .seat-pill {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 18px;
      border: 2px solid var(--line-strong);
      border-radius: 14px;
      background: var(--panel);
    }
    .seat-meta {
      display: flex;
      flex-direction: column;
    }
    .seat-meta b {
      font-family: var(--mono);
      font-size: 22px;
      color: var(--paper);
    }
    .seat-meta small {
      font-size: 20px;
      color: var(--muted);
    }
    .av {
      display: grid;
      place-items: center;
      width: 42px;
      height: 42px;
      border-radius: 50%;
      color: #fff;
      font-size: 18px;
      font-weight: 700;
      flex: none;
    }
    .av-lg { width: 48px; height: 48px; font-size: 20px; }

    /* Shared cards & split */
    .split-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 32px;
      width: 100%;
      align-items: stretch;
    }
    .panel-card {
      background: linear-gradient(180deg, rgba(22, 28, 36, 0.72), var(--panel));
      border: 2px solid var(--line-strong);
      border-radius: 20px;
      padding: 28px 32px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .card-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .badge-muted, .badge-gold, .badge-steel, .badge-green {
      font-family: var(--mono);
      font-size: 21px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 6px 14px;
      border-radius: 8px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
      color: var(--steel);
      align-self: flex-start;
    }
    .badge-gold { color: var(--signal); border-color: rgba(201, 162, 39, 0.5); }
    .badge-green { color: var(--ok); border-color: rgba(159, 223, 178, 0.45); }

    .chaos-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 16px;
      font-size: 26px;
      color: var(--muted);
    }
    .chaos-list li {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .dot-err {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--err);
      flex: none;
    }
    .channel-contract {
      margin-top: auto;
      padding-top: 16px;
      border-top: 2px solid var(--line);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .mono-label {
      font-family: var(--mono);
      font-size: 21px;
      color: var(--signal);
    }
    .code-box {
      margin: 0;
      padding: 20px 24px;
      border-radius: 14px;
      border: 2px solid var(--line-strong);
      background: #080B0F;
      font-family: var(--mono);
      font-size: 23px;
      line-height: 1.5;
      color: var(--paper);
      white-space: pre-wrap;
    }
    .code-highlight {
      color: var(--ok);
    }

    .role-stack {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .role-row {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 14px 18px;
      border-radius: 14px;
      border: 2px solid var(--line);
      background: var(--fill);
    }
    .role-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
    }
    .role-text b { font-family: var(--mono); font-size: 24px; color: var(--paper); }
    .role-text span { font-size: 22px; color: var(--muted); }
    .role-state {
      font-family: var(--mono);
      font-size: 20px;
      color: var(--steel);
    }

    /* Scene 3 Hall Replica */
    .hall-mock {
      display: grid;
      grid-template-columns: 310px 1fr;
      border: 2px solid var(--line-strong);
      border-radius: 22px;
      background: var(--panel);
      overflow: hidden;
      min-height: 0;
    }
    .hall-rail {
      background: var(--panel);
      border-right: 2px solid var(--line);
      padding: 18px 18px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .rail-title {
      font-family: var(--mono);
      font-size: 21px;
      color: var(--muted);
      letter-spacing: 0.1em;
      padding: 4px 10px 6px;
    }
    .rail-seat {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      border-radius: 14px;
      border: 2px solid transparent;
      font-family: var(--mono);
      font-size: 23px;
      color: var(--text);
    }
    .seat-active-pm {
      background: var(--lift);
      border-color: var(--line-strong);
      box-shadow: inset 4px 0 0 var(--signal);
    }
    .seat-active-rd {
      background: rgba(224, 122, 61, 0.12);
      border-color: rgba(224, 122, 61, 0.4);
    }
    .seat-tag {
      margin-left: auto;
      font-style: normal;
      font-size: 19px;
      color: var(--signal);
    }
    .hall-main {
      background: var(--enamel);
      display: flex;
      flex-direction: column;
    }
    .hall-topbar {
      padding: 15px 24px;
      border-bottom: 2px solid var(--line);
      background: rgba(16, 20, 26, 0.8);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: var(--mono);
      font-size: 22px;
      color: var(--steel);
    }
    .hall-topbar b { color: var(--paper); }
    .pill-live {
      padding: 5px 14px;
      border-radius: 999px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
      font-size: 20px;
      color: var(--signal);
    }
    .hall-thread {
      padding: 18px 26px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .msg-row {
      display: flex;
      align-items: flex-start;
      gap: 14px;
      max-width: 88%;
    }
    .msg-row.you {
      align-self: flex-end;
    }
    .bubble {
      padding: 12px 18px;
      border-radius: 16px;
      font-size: 24px;
      line-height: 1.35;
    }
    .you-bubble {
      background: var(--you);
      color: var(--you-text);
    }
    .bot-bubble {
      background: var(--lift);
      border: 2px solid var(--line-strong);
      color: var(--text);
    }
    .msg-who {
      font-family: var(--mono);
      font-size: 20px;
      margin-bottom: 6px;
      opacity: 0.78;
    }

    /* Scene 4 Soul & Memory */
    .soul-reply-preview {
      display: flex;
      align-items: flex-start;
      gap: 16px;
      padding: 18px 22px;
      border-radius: 16px;
      border: 2px solid rgba(46, 168, 135, 0.5);
      background: rgba(46, 168, 135, 0.1);
    }
    .reply-line {
      font-size: 26px;
      line-height: 1.4;
      color: var(--paper);
    }
    .verify-pipeline {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .pipe-step {
      display: flex;
      align-items: center;
      gap: 18px;
      padding: 20px 24px;
      border-radius: 16px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
    }
    .highlight-step {
      border-color: rgba(159, 223, 178, 0.55);
      background: rgba(159, 223, 178, 0.08);
    }
    .pipe-num {
      font-family: var(--mono);
      font-size: 28px;
      font-weight: 700;
      color: var(--signal);
    }
    .pipe-step b {
      display: block;
      font-size: 27px;
      color: var(--paper);
    }
    .pipe-step span {
      display: block;
      font-size: 23px;
      color: var(--muted);
    }

    /* Scene 5 Waves */
    .master-board {
      display: flex;
      flex-direction: column;
      gap: 24px;
      width: 100%;
    }
    .master-top {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      padding: 22px 30px;
    }
    .master-badge {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .dot-gold {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--signal);
    }
    .master-badge b { font-size: 28px; color: var(--paper); }
    .master-badge span { font-size: 24px; color: var(--muted); }
    .master-tags {
      display: flex;
      gap: 12px;
    }
    .master-tags span {
      padding: 8px 16px;
      border-radius: 999px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
      font-size: 22px;
      color: var(--steel);
    }
    .wave-grid {
      display: grid;
      grid-template-columns: 1fr 240px 1fr;
      gap: 22px;
      align-items: stretch;
    }
    .wave-card {
      gap: 18px;
    }
    .wave-tag {
      font-family: var(--mono);
      font-size: 22px;
      color: var(--steel);
    }
    .wave-item {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 18px 20px;
      border-radius: 14px;
      border: 2px solid var(--line);
      background: var(--fill);
    }
    .wave-item b { display: block; font-family: var(--mono); font-size: 26px; color: var(--paper); }
    .wave-item span { display: block; font-size: 23px; color: var(--muted); }
    .wave-gate {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 14px;
    }
    .gate-pill {
      padding: 12px 18px;
      border-radius: 14px;
      border: 2px solid rgba(201, 162, 39, 0.55);
      background: var(--panel);
      font-size: 22px;
      color: var(--signal);
      text-align: center;
    }
    .gate-arrow {
      font-size: 52px;
      color: var(--signal);
    }

    /* Scene 6 Branch + Phone */
    .branch-tree {
      display: flex;
      flex-direction: column;
      gap: 18px;
      margin-top: 8px;
    }
    .branch-node {
      padding: 22px 26px;
      border-radius: 16px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
    }
    .child-node {
      border-color: rgba(201, 162, 39, 0.55);
      background: rgba(201, 162, 39, 0.08);
    }
    .branch-node b { display: block; font-family: var(--mono); font-size: 28px; color: var(--paper); }
    .branch-node span { display: block; font-size: 24px; color: var(--muted); margin-top: 4px; }
    .branch-connector {
      font-family: var(--mono);
      font-size: 23px;
      color: var(--signal);
      padding-left: 24px;
    }
    .phone-wrap {
      align-items: center;
      justify-content: center;
    }
    .phone-bezel {
      width: 540px;
      border: 3px solid var(--line-strong);
      border-radius: 28px;
      background: var(--enamel);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .phone-head {
      padding: 18px 24px;
      border-bottom: 2px solid var(--line);
      background: var(--panel);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-family: var(--mono);
      font-size: 24px;
      color: var(--steel);
    }
    .phone-head b { color: var(--signal); }
    .phone-body {
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .mini-msg {
      padding: 14px 18px;
      border-radius: 16px;
      font-size: 24px;
      max-width: 88%;
    }
    .mini-msg.bot { background: var(--lift); border: 2px solid var(--line); color: var(--text); }
    .mini-msg.you { background: var(--you); color: var(--you-text); align-self: flex-end; }
    .phone-actions {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      padding: 16px 20px;
      background: var(--panel);
      border-top: 2px solid var(--line);
    }
    .phone-actions span {
      text-align: center;
      padding: 10px 6px;
      border-radius: 10px;
      border: 2px solid var(--line-strong);
      background: var(--fill);
      font-size: 20px;
      color: var(--text);
    }
    .phone-actions .act-gold { color: var(--signal); border-color: rgba(201, 162, 39, 0.5); }
    .phone-actions .act-red { color: var(--err); border-color: rgba(240, 168, 168, 0.45); }

    /* Scene 7 Harness */
    .harness-stack {
      display: flex;
      flex-direction: column;
      gap: 28px;
    }
    .pipeline-row {
      display: flex;
      align-items: center;
      gap: 18px;
      width: 100%;
    }
    .pipe-box {
      flex: 1;
      padding: 22px 24px;
      border-radius: 16px;
      border: 2px solid var(--line-strong);
      border-top: 4px solid var(--steel);
      background: var(--panel);
    }
    .pipe-box b { display: block; font-family: var(--mono); font-size: 26px; color: var(--paper); }
    .pipe-box span { display: block; font-size: 22px; color: var(--muted); margin-top: 6px; }
    .pipe-sep { font-size: 38px; color: var(--signal); }

    .tri-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 24px;
      width: 100%;
    }
    .tri-body {
      margin: 0;
      font-size: 25px;
      line-height: 1.55;
      color: var(--text);
    }
    .tri-body code, .pillar-list code {
      font-family: var(--mono);
      font-size: 22px;
      padding: 3px 9px;
      border-radius: 8px;
      border: 1px solid var(--line-strong);
      background: #080B0F;
      color: var(--paper);
    }

    /* Scene 8 Pillars */
    .pillar-card {
      gap: 20px;
    }
    .pillar-top h3 {
      margin: 14px 0 0;
      font-family: var(--serif);
      font-size: 34px;
      color: var(--paper);
    }
    .pillar-list {
      margin: 0;
      padding-left: 26px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      font-size: 25px;
      line-height: 1.48;
      color: var(--steel);
    }
    .pillar-list b { color: var(--paper); }

    /* Scene 9 Outro */
    .outro-title {
      margin: 14px 0 16px;
      font-family: var(--serif);
      font-size: 78px;
      line-height: 1.08;
      color: var(--paper);
    }
    .term-window {
      border: 2px solid var(--line-strong);
      border-radius: 18px;
      background: #070A0E;
      overflow: hidden;
      margin-bottom: 24px;
    }
    .term-bar {
      padding: 14px 22px;
      border-bottom: 2px solid var(--line);
      background: var(--panel);
      display: flex;
      justify-content: space-between;
      font-family: var(--mono);
      font-size: 22px;
      color: var(--steel);
    }
    .term-code {
      margin: 0;
      padding: 28px 30px;
      font-family: var(--mono);
      font-size: 32px;
      line-height: 1.55;
      color: var(--paper);
    }
    .term-code .prompt { color: var(--signal); }
    .term-code .dim { color: var(--muted); font-size: 26px; }
    .url-row {
      display: flex;
      gap: 36px;
      font-family: var(--mono);
      font-size: 24px;
      color: var(--steel);
    }
    .url-row b { color: var(--signal); margin-right: 8px; }
    .outro-right {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 22px;
    }
    .outro-brand {
      font-family: var(--serif);
      font-size: 42px;
      color: var(--paper);
      letter-spacing: 0.04em;
    }

    /* Captions (lower third, safe inside frame) */
    #caption-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 30;
    }
    .cap-slot {
      position: absolute;
      left: 140px;
      right: 140px;
      bottom: 38px;
      display: flex;
      justify-content: center;
      opacity: 0;
      visibility: hidden;
    }
    .cap-pill {
      padding: 16px 32px;
      border-radius: 16px;
      border: 2px solid var(--line-strong);
      background: rgba(11, 14, 18, 0.92);
      color: var(--paper);
      font-size: 32px;
      font-weight: 520;
      line-height: 1.38;
      text-align: center;
      max-width: 1520px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    }
  </style>
</head>
<body>
  <div
    data-composition-id="root"
    data-width="1920"
    data-height="1080"
    data-start="0"
    data-duration="${totalSec}"
  >
    <div class="bg-grid" data-layout-ignore></div>
    <div class="bg-vignette" data-layout-ignore></div>

    <header class="top-chrome" data-layout-ignore>
      <div class="chrome-brand">
        <img src="assets/mark.svg" width="38" height="38" alt="Guild" />
        <span>Guild</span>
      </div>
      <div class="chrome-meta">
        <span class="chrome-dot"></span>
        <span>v0.2.52 · 127.0.0.1:7420 · ${isZh ? "本地优先" : "LOCAL-FIRST"}</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill"></div>
      </div>
    </header>

    ${timeline.scenes
      .map(
        (s) => `
    <section
      class="scene clip"
      id="${s.id}"
      data-start="${s.startSec}"
      data-duration="${s.durationSec}"
      data-track-index="1"
    >
      <div class="scene-content">
        ${renderSceneVisual(s, isZh)}
      </div>
    </section>`,
      )
      .join("\n")}

    <div
      id="caption-layer"
      class="clip"
      data-start="0"
      data-duration="${totalSec}"
      data-track-index="3"
      data-layout-ignore
    >
      ${captionItems
        .map(
          (line) => `
      <div class="cap-slot" id="cap-${line.id}">
        <div class="cap-pill">${esc(line.text)}</div>
      </div>`,
        )
        .join("")}
    </div>

    <audio
      id="master-audio"
      data-start="0"
      data-duration="${totalSec}"
      data-track-index="2"
      src="assets/mix.m4a"
      data-volume="1"
    ></audio>
  </div>

  <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
  <script>
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true });
    const TOTAL_DURATION = ${totalSec};
    const SCENES = ${JSON.stringify(
      timeline.scenes.map((s) => ({
        id: s.id,
        startSec: s.startSec,
        endSec: s.endSec,
        durationSec: s.durationSec,
      })),
    )};
    const CAPTIONS = ${JSON.stringify(
      captionItems.map((c) => ({
        id: c.id,
        startSec: c.startSec,
        endSec: c.endSec,
      })),
    )};

    // Global deterministic progress bar across full duration
    tl.fromTo(".progress-fill", { scaleX: 0 }, { scaleX: 1, duration: TOTAL_DURATION, ease: "none" }, 0);

    // Scene choreography (use only fromTo + set, never bare .from, never dual transforms)
    for (const s of SCENES) {
      const rootEl = document.getElementById(s.id);
      if (!rootEl) continue;
      const t0 = s.startSec;
      const tExit = Math.max(t0 + 0.5, s.endSec - 0.28);

      tl.set(rootEl, { visibility: "visible", opacity: 0 }, t0);
      tl.fromTo(rootEl, { opacity: 0 }, { opacity: 1, duration: 0.35, ease: "power2.out" }, t0);

      const head = rootEl.querySelector(".scene-head");
      if (head) {
        tl.fromTo(head, { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, t0 + 0.08);
      }

      const boxes = rootEl.querySelectorAll(".anim-box");
      boxes.forEach((box, idx) => {
        const dir = box.getAttribute("data-anim");
        const startVars =
          dir === "left"
            ? { opacity: 0, x: -38 }
            : dir === "right"
              ? { opacity: 0, x: 38 }
              : dir === "scale"
                ? { opacity: 0, scale: 0.96 }
                : { opacity: 0, y: 30 };
        const endVars =
          dir === "left" || dir === "right"
            ? { opacity: 1, x: 0, duration: 0.52, ease: "expo.out" }
            : dir === "scale"
              ? { opacity: 1, scale: 1, duration: 0.55, ease: "power3.out" }
              : { opacity: 1, y: 0, duration: 0.48, ease: "power3.out" };
        tl.fromTo(box, startVars, endVars, t0 + 0.16 + idx * 0.12);
      });

      const items = rootEl.querySelectorAll(".anim-stagger");
      items.forEach((item, idx) => {
        tl.fromTo(
          item,
          { opacity: 0, y: 22 },
          { opacity: 1, y: 0, duration: 0.42, ease: "power2.out" },
          t0 + 0.34 + idx * 0.14,
        );
      });

      // Deterministic ambient pulse on emblem halo inside Scene 1 & Scene 9
      const halo = rootEl.querySelector(".emblem-halo");
      if (halo) {
        const pulseSpan = Math.max(2, s.durationSec - 1.0);
        const reps = Math.max(1, Math.floor(pulseSpan / 2.6));
        tl.fromTo(
          halo,
          { scale: 0.94, opacity: 0.55 },
          { scale: 1.08, opacity: 0.95, duration: 1.3, yoyo: true, repeat: reps * 2 - 1, ease: "sine.inOut" },
          t0 + 0.3,
        );
      }

      // Hard-kill exit boundary
      tl.fromTo(rootEl, { opacity: 1 }, { opacity: 0, duration: 0.25, ease: "power2.in" }, tExit);
      tl.set(rootEl, { opacity: 0, visibility: "hidden" }, s.endSec);
    }

    // Synced lower-third captions (single active line at any timestamp)
    for (const c of CAPTIONS) {
      const capEl = document.getElementById("cap-" + c.id);
      if (!capEl) continue;
      tl.set(capEl, { visibility: "visible", opacity: 0 }, c.startSec);
      tl.fromTo(
        capEl,
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.2, ease: "power2.out" },
        c.startSec,
      );
      const exitAt = Math.max(c.startSec + 0.25, c.endSec);
      tl.fromTo(
        capEl,
        { opacity: 1, y: 0 },
        { opacity: 0, y: -6, duration: 0.16, ease: "power2.in" },
        exitAt,
      );
      tl.set(capEl, { opacity: 0, visibility: "hidden" }, exitAt + 0.17);
    }

    window.__timelines["root"] = tl;
  </script>
</body>
</html>
`;
}

function buildForSlug(slug) {
  const timelinePath = join(PROJECT_ROOT, "assets", "audio", `timeline-${slug}.json`);
  const timeline = JSON.parse(readFileSync(timelinePath, "utf8"));
  const compDir = join(PROJECT_ROOT, slug);
  const compAssetsDir = join(compDir, "assets");
  ensureDir(compAssetsDir);

  copyFileSync(MARK_SVG_SRC, join(compAssetsDir, "mark.svg"));
  copyFileSync(timeline.audioFile, join(compAssetsDir, "mix.m4a"));

  const html = buildHtml(timeline);
  const outHtml = join(compDir, "index.html");
  writeFileSync(outHtml, html, "utf8");
  console.log(`[OK] Built composition ${outHtml} (${timeline.totalDurationSec}s)`);
}

buildForSlug("zh-cn");
buildForSlug("en");
