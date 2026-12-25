import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearPendingSpans,
  flushSpans,
  GEN_AI_ATTR,
  isTelemetryEnabled,
  pendingSpanCount,
  startSpan,
  withGenAiSpan,
} from "../src/telemetry.ts";

function attrMap(span: { attributes: Array<{ key: string; value: Record<string, unknown> }> }) {
  const out: Record<string, unknown> = {};
  for (const attr of span.attributes) {
    out[attr.key] = Object.values(attr.value)[0];
  }
  return out;
}

test("telemetry is strictly a NO-OP when OTEL_EXPORTER_OTLP_ENDPOINT is unset", async () => {
  clearPendingSpans();
  let fetchCalled = false;
  const env: NodeJS.ProcessEnv = {};
  assert.equal(isTelemetryEnabled(env), false);

  const span = startSpan("chat test", { [GEN_AI_ATTR.operationName]: "chat" }, { env });
  assert.equal(span.enabled, false);
  span.end();

  const out = await withGenAiSpan(
    { operation: "chat", provider: "openai", model: "gpt-4.1", inputContent: "secret" },
    async () => "ok",
    { env },
  );
  assert.equal(out, "ok");
  assert.equal(pendingSpanCount(), 0);

  const flushed = await flushSpans({
    env,
    fetch: (async () => {
      fetchCalled = true;
      return new Response("", { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(flushed.skipped, true);
  assert.equal(flushed.exported, 0);
  assert.equal(fetchCalled, false);
});

test("telemetry exports OTLP HTTP/JSON GenAI spans and redacts content by default", async () => {
  clearPendingSpans();
  const env: NodeJS.ProcessEnv = {
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318/",
  };
  assert.equal(isTelemetryEnabled(env), true);

  await withGenAiSpan(
    {
      operation: "chat",
      provider: "anthropic",
      model: "claude-sonnet-4",
      inputContent: "TOP SECRET PROMPT",
    },
    async (_span, recordUsage) => {
      recordUsage({
        inputTokens: 120,
        outputTokens: 45,
        outputContent: "TOP SECRET COMPLETION",
      });
      return "done";
    },
    { env },
  );

  let sentUrl = "";
  let sentBody: Record<string, unknown> | null = null;
  const flushed = await flushSpans({
    env,
    fetch: (async (url, init) => {
      sentUrl = String(url);
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });

  assert.equal(flushed.exported, 1);
  assert.equal(flushed.skipped, false);
  assert.equal(flushed.status, 200);
  assert.equal(sentUrl, "http://127.0.0.1:4318/v1/traces");

  const resourceSpans = (sentBody as { resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ traceId: string; spanId: string; attributes: Array<{ key: string; value: Record<string, unknown> }> }> }> }> }).resourceSpans;
  const span = resourceSpans[0].scopeSpans[0].spans[0];
  assert.match(span.traceId, /^[0-9a-f]{32}$/);
  assert.match(span.spanId, /^[0-9a-f]{16}$/);
  const attrs = attrMap(span);
  assert.equal(attrs[GEN_AI_ATTR.operationName], "chat");
  assert.equal(attrs[GEN_AI_ATTR.providerName], "anthropic");
  assert.equal(attrs[GEN_AI_ATTR.requestModel], "claude-sonnet-4");
  assert.equal(attrs[GEN_AI_ATTR.inputTokens], "120");
  assert.equal(attrs[GEN_AI_ATTR.outputTokens], "45");
  assert.equal(attrs[GEN_AI_ATTR.inputMessages], undefined);
  assert.equal(attrs[GEN_AI_ATTR.outputMessages], undefined);
});

test("telemetry captures prompt/completion only when OTEL_GENAI_CAPTURE_CONTENT=1", async () => {
  clearPendingSpans();
  const env: NodeJS.ProcessEnv = {
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318/v1/traces",
    OTEL_GENAI_CAPTURE_CONTENT: "1",
  };
  await withGenAiSpan(
    {
      operation: "chat",
      provider: "openai",
      model: "gpt-4.1",
      inputContent: "hello",
    },
    async (_span, recordUsage) => {
      recordUsage({ outputContent: "world" });
    },
    { env },
  );

  let sentUrl = "";
  let capturedAttrs: Record<string, unknown> = {};
  await flushSpans({
    env,
    fetch: (async (url, init) => {
      sentUrl = String(url);
      const body = JSON.parse(String(init?.body)) as {
        resourceSpans: Array<{
          scopeSpans: Array<{
            spans: Array<{ attributes: Array<{ key: string; value: Record<string, unknown> }> }>;
          }>;
        }>;
      };
      capturedAttrs = attrMap(body.resourceSpans[0].scopeSpans[0].spans[0]);
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });

  assert.equal(sentUrl, "http://127.0.0.1:4318/v1/traces");
  assert.equal(capturedAttrs[GEN_AI_ATTR.inputMessages], "hello");
  assert.equal(capturedAttrs[GEN_AI_ATTR.outputMessages], "world");
});
