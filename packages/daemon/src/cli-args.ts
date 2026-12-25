export type GuildCli = {
  help: boolean;
  version: boolean;
  open: boolean;
  port?: number;
  command?: "acp" | "eval";
  evalPath?: string;
  evalJson?: boolean;
  evalMaxErrorRate?: number;
  evalMaxTokens?: number;
  evalFailOnStall?: boolean;
  error?: string;
};

const HELP = `npx @kevin5251984/guild web [--port 7420] [--no-open]

Start the hall (same shape as \`npx @deepseek-ai/dsh web\`).
Listens on http://127.0.0.1:7420 unless GUILD_PORT / --port says otherwise.

  web, hall          start the hall (default)
  acp                run the ACP stdio JSON-RPC 2.0 server
  eval <path>        score saved trajectory.jsonl fixture(s)
  -p, --port <n>     listen port
  --no-open          do not open a browser
  --json             (eval) print JSON report
  --max-error-rate   (eval) fail if errorRate exceeds 0..1
  --max-tokens       (eval) fail if totalTokens exceeds n
  --fail-on-stall    (eval) fail if tool loop stall detected
  -h, --help         this text
  -v, --version      print version
`;

export function guildCliHelp(): string {
  return HELP;
}

export function parseGuildCli(argv: string[]): GuildCli {
  const args = argv.slice(2);
  const out: GuildCli = { help: false, version: false, open: true };
  const first = args[0];
  if (first === "acp") {
    out.command = "acp";
    out.open = false;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-h" || arg === "--help") {
        out.help = true;
        continue;
      }
      if (arg === "-v" || arg === "--version") {
        out.version = true;
        continue;
      }
      out.error = `unknown argument: ${arg}`;
      return out;
    }
    return out;
  }
  if (first === "eval") {
    out.command = "eval";
    out.open = false;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-h" || arg === "--help") {
        out.help = true;
        continue;
      }
      if (arg === "-v" || arg === "--version") {
        out.version = true;
        continue;
      }
      if (arg === "--json") {
        out.evalJson = true;
        continue;
      }
      if (arg === "--fail-on-stall") {
        out.evalFailOnStall = true;
        continue;
      }
      if (arg === "--max-error-rate" || arg.startsWith("--max-error-rate=")) {
        const raw = arg.startsWith("--max-error-rate=")
          ? arg.slice("--max-error-rate=".length)
          : args[++i];
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0 || value > 1) {
          out.error = `invalid --max-error-rate: ${raw ?? "(missing)"}`;
          return out;
        }
        out.evalMaxErrorRate = value;
        continue;
      }
      if (arg === "--max-tokens" || arg.startsWith("--max-tokens=")) {
        const raw = arg.startsWith("--max-tokens=")
          ? arg.slice("--max-tokens=".length)
          : args[++i];
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 0) {
          out.error = `invalid --max-tokens: ${raw ?? "(missing)"}`;
          return out;
        }
        out.evalMaxTokens = value;
        continue;
      }
      if (arg.startsWith("-")) {
        out.error = `unknown argument: ${arg}`;
        return out;
      }
      if (out.evalPath !== undefined) {
        out.error = `unexpected argument: ${arg}`;
        return out;
      }
      out.evalPath = arg;
    }
    if (!out.help && !out.version && !out.evalPath) {
      out.error = "eval requires a <path> to a trajectory.jsonl file or directory";
    }
    return out;
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "web" || arg === "hall") continue;
    if (arg === "-h" || arg === "--help") {
      out.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      out.version = true;
      continue;
    }
    if (arg === "--no-open") {
      out.open = false;
      continue;
    }
    if (arg === "-p" || arg === "--port") {
      const raw = args[++i];
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        out.error = `invalid --port: ${raw ?? "(missing)"}`;
        return out;
      }
      out.port = port;
      continue;
    }
    if (arg.startsWith("--port=")) {
      const raw = arg.slice("--port=".length);
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        out.error = `invalid --port: ${raw}`;
        return out;
      }
      out.port = port;
      continue;
    }
    out.error = `unknown argument: ${arg}`;
    return out;
  }
  return out;
}

export function shouldOpenBrowser(open: boolean, env: NodeJS.ProcessEnv): boolean {
  if (!open) return false;
  if (env.GUILD_NO_OPEN === "1" || env.GUILD_NO_OPEN === "true") return false;
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (!process.stdout.isTTY) return false;
  return true;
}
