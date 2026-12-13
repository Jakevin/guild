import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
} from "@earendil-works/pi-ai";
import { StoreError } from "../errors.ts";
import {
  oauthStatus,
  piModels,
  refreshRadiusCatalog,
  watches,
  type LoginWatch,
} from "./models.ts";
import { subscriptionById, type OAuthStatus } from "./registry.ts";

function pickSelectOption(
  provider: string,
  options: readonly { id: string; label: string; description?: string }[],
): { id: string; label: string } {
  const byId = (id: string) => options.find((option) => option.id === id);
  if (provider === "openai-codex") {
    const device = byId("device_code");
    if (device) return device;
  }
  const headless = options.find((option) =>
    /device[_-]?code|headless|cli/i.test(
      `${option.id} ${option.label} ${option.description ?? ""}`,
    ),
  );
  if (headless) return headless;
  return options[0]!;
}

function answerOptionalText(
  provider: string,
  prompt: AuthPrompt,
): string | undefined {
  if (prompt.type !== "text") return undefined;
  const blob = `${prompt.message} ${prompt.placeholder ?? ""}`.toLowerCase();
  if (
    provider === "github-copilot" ||
    /enterprise|blank for github\.com|github\.com/i.test(blob)
  ) {
    return "";
  }
  if (/\bblank\b|\boptional\b|\bleave empty\b|\(empty\)/i.test(blob)) {
    return "";
  }
  return undefined;
}

function waitForPaste(watch: LoginWatch, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const finish = (value: string) => {
      watch.resolvePrompt = undefined;
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => {
      watch.resolvePrompt = undefined;
      reject(new Error("Login cancelled"));
    };
    watch.resolvePrompt = finish;
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export async function startLogin(dataDir: string, id: string): Promise<OAuthStatus> {
  const def = subscriptionById(id);
  if (!def) throw new StoreError(400, `unknown subscription ${id}`);
  const existing = watches.get(id);
  if (existing?.status === "waiting") return oauthStatus(dataDir, id);

  const models = piModels(dataDir);
  if (!models.getProvider(id)) {
    throw new StoreError(400, `unknown subscription ${id}`);
  }

  const watch: LoginWatch = {
    provider: id,
    status: "waiting",
    flow: def.flow,
  };
  watches.set(id, watch);

  let released = false;
  let release!: (error?: Error) => void;
  const firstNotice = new Promise<void>((resolve, reject) => {
    release = (error?: Error) => {
      if (released) return;
      released = true;
      if (error) reject(error);
      else resolve();
    };
  });

  const interaction: AuthInteraction = {
    async prompt(prompt) {
      if (prompt.type === "select" && prompt.options.length > 0) {
        return pickSelectOption(id, prompt.options).id;
      }
      const optional = answerOptionalText(id, prompt);
      if (optional !== undefined) return optional;
      if (prompt.type === "manual_code" || prompt.type === "text") {
        return waitForPaste(watch, prompt.signal);
      }
      throw new Error(
        `Interactive prompt required (${prompt.type}: ${prompt.message}). ` +
          "Paste the redirect URL on the settings page.",
      );
    },
    notify(event: AuthEvent) {
      if (event.type === "auth_url") watch.openUrl = event.url;
      if (event.type === "device_code") {
        watch.openUrl = event.verificationUri;
        watch.userCode = event.userCode;
      }
      if (event.type === "device_code" || event.type === "auth_url") release();
    },
  };

  const finished = models.login(id, "oauth", interaction).then(
    async () => {
      if (id === "radius") await refreshRadiusCatalog(dataDir, true);
      watch.status = "ok";
      watch.detail = `Logged in to ${id}`;
    },
    (error: unknown) => {
      watch.status = "error";
      watch.detail = error instanceof Error ? error.message : String(error);
      release(error instanceof Error ? error : new Error(watch.detail));
    },
  );
  void finished;

  try {
    await firstNotice;
  } catch (error) {
    throw new StoreError(
      502,
      error instanceof Error ? error.message : String(error),
    );
  }
  return oauthStatus(dataDir, id);
}

export async function pollLogin(dataDir: string, id: string): Promise<OAuthStatus> {
  const def = subscriptionById(id);
  if (!def) throw new StoreError(400, `unknown subscription ${id}`);
  const watch = watches.get(id);
  if (watch?.status === "error") {
    return { ...oauthStatus(dataDir, id), error: watch.detail };
  }
  return oauthStatus(dataDir, id);
}

export async function completeLogin(
  dataDir: string,
  id: string,
  input: { code?: string; url?: string },
): Promise<OAuthStatus> {
  const watch = watches.get(id);
  const value = (input.url || input.code || "").trim();
  if (!watch?.resolvePrompt) {
    throw new StoreError(400, "no pending browser login");
  }
  if (!value) throw new StoreError(400, "missing authorization code");
  watch.resolvePrompt(value);
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (watch.status !== "waiting") break;
  }
  return oauthStatus(dataDir, id);
}

export async function logoutOAuth(dataDir: string, id: string): Promise<OAuthStatus> {
  const def = subscriptionById(id);
  if (!def) throw new StoreError(400, `unknown subscription ${id}`);
  watches.delete(id);
  await piModels(dataDir).logout(id);
  return oauthStatus(dataDir, id);
}
