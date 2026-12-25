export {
  SUBSCRIPTIONS,
  OAUTH_PICKER_IDS,
  subscriptionById,
  subscriptionByPicker,
  type ModelEntryLite,
  type SubscriptionFlow,
  type SubscriptionDef,
  type OAuthStatus,
} from "./oauth/registry.ts";
export {
  oauthPath,
  oauthCredentialFromUnknown,
  xaiFromGrokAuthFile,
  storedAccessToken,
} from "./oauth/storage.ts";
export {
  GROK_CLI_PROXY,
  grokCliHeaders,
  parseGrokModelCatalog,
} from "./oauth/providers/xai.ts";
export { parseCodexModelCatalog } from "./oauth/providers/codex.ts";
export {
  isCopilotAutoOnlySku,
  parseCopilotPickerIds,
  copilotIdeHeaders,
} from "./oauth/providers/copilot.ts";
export {
  refreshXaiCatalog,
  refreshCodexCatalog,
  refreshCopilotCatalog,
  refreshOAuthCatalog,
  oauthStatus,
  listSubscriptions,
  accessToken,
  xaiAccessToken,
} from "./oauth/models.ts";
export {
  startLogin,
  pollLogin,
  completeLogin,
  logoutOAuth,
} from "./oauth/login.ts";
export {
  formatOAuthError,
  oauthOmitsTemperature,
  STREAM_IDLE_TIMEOUT_MS,
  LlmHttpError,
  parseRetryAfterMs,
  isTransientLlmError,
  withTransientRetries,
  StreamIdleError,
  startStreamIdle,
  completeOAuth,
} from "./oauth/complete.ts";
