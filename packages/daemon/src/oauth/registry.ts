export type ModelEntryLite = { id: string; name: string };
export type SubscriptionFlow = "device" | "pkce";

export type SubscriptionDef = {
  id: string;
  pickerId: string;
  name: string;
  hint: string;
  loginHint?: string;
  flow: SubscriptionFlow;
};

export const SUBSCRIPTIONS: SubscriptionDef[] = [
  {
    id: "xai",
    pickerId: "xai-oauth",
    name: "xAI Grok",
    hint: "SuperGrok / X Premium+ 訂閱。裝置碼登入，不必貼 API key。",
    flow: "device",
  },
  {
    id: "openai-codex",
    pickerId: "openai-codex",
    name: "ChatGPT Codex",
    hint: "ChatGPT Plus/Pro 訂閱。Web 走裝置碼（與 dsh-llm-oauth 相同）。",
    loginHint:
      "先到 ChatGPT → Settings → Apps & connectors，開啟 Codex 的 device code authorization。非正式客戶端有帳號風險。",
    flow: "device",
  },
  {
    id: "anthropic",
    pickerId: "anthropic-oauth",
    name: "Claude Pro/Max",
    hint: "Claude 訂閱。瀏覽器 PKCE，完成後自動回到 Guild。",
    flow: "pkce",
  },
  {
    id: "github-copilot",
    pickerId: "github-copilot",
    name: "GitHub Copilot",
    hint: "GitHub Copilot 訂閱。裝置碼登入 github.com。",
    flow: "device",
  },
  {
    id: "openrouter",
    pickerId: "openrouter-oauth",
    name: "OpenRouter",
    hint: "OpenRouter OAuth 會換成你帳號下的 API key，從點數扣款。",
    flow: "pkce",
  },
  {
    id: "kimi-coding",
    pickerId: "kimi-coding-oauth",
    name: "Kimi Code",
    hint: "Kimi Code 訂閱。裝置碼登入 kimi.com，不必貼 API key。",
    flow: "device",
  },
  {
    id: "radius",
    pickerId: "radius-oauth",
    name: "Pi Radius",
    hint: "Pi 的 Radius 閘道（預設 radius.pi.dev）。裝置碼登入，模型清單登入後從閘道拉取。",
    flow: "device",
  },
];

export const OAUTH_PICKER_IDS = new Set(SUBSCRIPTIONS.map((s) => s.pickerId));
export const CATALOG_IDS = SUBSCRIPTIONS.map((s) => s.id);

export function subscriptionById(id: string): SubscriptionDef | undefined {
  return SUBSCRIPTIONS.find((s) => s.id === id);
}

export function subscriptionByPicker(pickerId: string): SubscriptionDef | undefined {
  return SUBSCRIPTIONS.find((s) => s.pickerId === pickerId);
}

export type OAuthStatus = {
  id: string;
  pickerId: string;
  name: string;
  hint: string;
  loginHint?: string;
  flow: SubscriptionFlow;
  connected: boolean;
  pending: boolean;
  ready: boolean;
  kind: "oauth";
  models: ModelEntryLite[];
  userCode?: string;
  verificationUri?: string;
  importHint?: string | null;
  error?: string;
};
