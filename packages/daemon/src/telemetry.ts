import { randomBytes } from "node:crypto";
import { guildVersion } from "./version.ts";

/**
 * Minimal zero-dependency OTLP HTTP/JSON GenAI span exporter.
 *
 * Strictly NO-OP when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset.
 * Prompt/completion content is omitted by default unless
 * `OTEL_GENAI_CAPTURE_CONTENT=1`.
 */

export const GEN_AI_ATTR = {
  operationName: "gen_ai.operation.name",
  providerName: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  responseModel: "gen_ai.response.model",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  inputMessages: "gen_ai.input.messages",
  outputMessages: "gen_ai.output.messages",
  toolName: "gen_ai.tool.name",
  agentName: "gen_ai.agent.name",
} as const;

export type AttrValue = string | number | boolean;
export type SpanAttributes = Record<string, AttrValue | undefined>;

export type OtlpAttribute = {
  key: string;
  value:
    | { stringValue: string }
    | { intValue: string }
    | { doubleValue: number }
    | { boolValue: boolean };
};

export type OtlpSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpAttribute[];
  status: { code: number; message?: string };
};

export type TelemetryOptions = {
  env?: NodeJS.ProcessEnv;
  endpoint?: string;
  captureContent?: boolean;
  serviceName?: string;
  fetch?: typeof globalThis.fetch;
};

export type SpanHandle = {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly enabled: boolean;
  setAttribute(key: string, value: AttrValue | undefined): void;
  setAttributes(attrs: SpanAttributes): void;
  setContent(kind: "input" | "output", value: string): void;
  setStatus(code: "ok" | "error", message?: string): void;
  recordException(error: unknown): void;
  end(): void;
};

export type GenAiSpanInput = {
  name?: string;
  operation: string;
  provider?: string;
  model?: string;
  agentName?: string;
  toolName?: string;
  parentSpanId?: string;
  traceId?: string;
  inputContent?: string;
  attributes?: SpanAttributes;
};

export type GenAiSpanUsage = {
  inputTokens?: number;
  outputTokens?: number;
  responseModel?: string;
  outputContent?: string;
};

export type FlushResult = {
  exported: number;
  skipped: boolean;
  status?: number;
  error?: string;
};

const MAX_BUFFERED_SPANS = 512;
const SPAN_KIND_INTERNAL = 1;
const STATUS_UNSET = 0;
const STATUS_OK = 1;
const STATUS_ERROR = 2;

const pendingSpans: OtlpSpan[] = [];

function resolveEndpoint(opts?: TelemetryOptions): string {
  const raw = opts?.endpoint ?? (opts?.env ?? process.env).OTEL_EXPORTER_OTLP_ENDPOINT ?? "";
  return raw.trim().replace(/\/+$/, "");
}

export function isTelemetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean((env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "").trim());
}

export function shouldCaptureGenAiContent(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OTEL_GENAI_CAPTURE_CONTENT === "1";
}

function tracesUrl(endpoint: string): string {
  if (/\/v1\/traces$/i.test(endpoint)) return endpoint;
  return `${endpoint}/v1/traces`;
}

function nowUnixNano(): bigint {
  return BigInt(Date.now()) * 1_000_000n;
}

function encodeAttributes(attrs: Record<string, AttrValue>): OtlpAttribute[] {
  const out: OtlpAttribute[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === "string") {
      out.push({ key, value: { stringValue: value } });
    } else if (typeof value === "boolean") {
      out.push({ key, value: { boolValue: value } });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      if (Number.isInteger(value)) {
        out.push({ key, value: { intValue: String(value) } });
      } else {
        out.push({ key, value: { doubleValue: value } });
      }
    }
  }
  return out;
}

function createNoopSpan(): SpanHandle {
  return {
    traceId: "",
    spanId: "",
    enabled: false,
    setAttribute() {},
    setAttributes() {},
    setContent() {},
    setStatus() {},
    recordException() {},
    end() {},
  };
}

export function startSpan(
  name: string,
  attributes: SpanAttributes = {},
  opts?: TelemetryOptions & { traceId?: string; parentSpanId?: string },
): SpanHandle {
  const endpoint = resolveEndpoint(opts);
  if (!endpoint) return createNoopSpan();

  const env = opts?.env ?? process.env;
  const captureContent = opts?.captureContent ?? shouldCaptureGenAiContent(env);
  const traceId = opts?.traceId && /^[0-9a-f]{32}$/i.test(opts.traceId)
    ? opts.traceId.toLowerCase()
    : randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  const parentSpanId =
    opts?.parentSpanId && /^[0-9a-f]{16}$/i.test(opts.parentSpanId)
      ? opts.parentSpanId.toLowerCase()
      : undefined;

  const startMs = nowUnixNano();
  const startHr = process.hrtime.bigint();
  const attrs: Record<string, AttrValue> = {};
  let statusCode = STATUS_UNSET;
  let statusMessage: string | undefined;
  let ended = false;

  const applyAttr = (key: string, value: AttrValue | undefined) => {
    if (value === undefined) return;
    if (
      !captureContent &&
      (key === GEN_AI_ATTR.inputMessages || key === GEN_AI_ATTR.outputMessages)
    ) {
      return;
    }
    attrs[key] = value;
  };

  for (const [k, v] of Object.entries(attributes)) {
    applyAttr(k, v);
  }

  return {
    traceId,
    spanId,
    parentSpanId,
    enabled: true,
    setAttribute: applyAttr,
    setAttributes(next) {
      for (const [k, v] of Object.entries(next)) applyAttr(k, v);
    },
    setContent(kind, value) {
      if (!captureContent) return;
      applyAttr(
        kind === "input" ? GEN_AI_ATTR.inputMessages : GEN_AI_ATTR.outputMessages,
        value,
      );
    },
    setStatus(code, message) {
      statusCode = code === "error" ? STATUS_ERROR : STATUS_OK;
      statusMessage = message;
    },
    recordException(error) {
      statusCode = STATUS_ERROR;
      statusMessage = error instanceof Error ? error.message : String(error);
      attrs["exception.message"] = statusMessage;
      if (error instanceof Error && error.name) {
        attrs["exception.type"] = error.name;
      }
    },
    end() {
      if (ended) return;
      ended = true;
      const elapsed = process.hrtime.bigint() - startHr;
      const endNano = startMs + (elapsed > 0n ? elapsed : 0n);
      const span: OtlpSpan = {
        traceId,
        spanId,
        ...(parentSpanId ? { parentSpanId } : {}),
        name,
        kind: SPAN_KIND_INTERNAL,
        startTimeUnixNano: startMs.toString(),
        endTimeUnixNano: endNano.toString(),
        attributes: encodeAttributes(attrs),
        status:
          statusMessage !== undefined
            ? { code: statusCode, message: statusMessage }
            : { code: statusCode },
      };
      if (pendingSpans.length >= MAX_BUFFERED_SPANS) {
        pendingSpans.shift();
      }
      pendingSpans.push(span);
    },
  };
}

export async function withGenAiSpan<T>(
  input: GenAiSpanInput,
  fn: (span: SpanHandle, recordUsage: (usage: GenAiSpanUsage) => void) => Promise<T> | T,
  opts?: TelemetryOptions,
): Promise<T> {
  const name =
    input.name ||
    (input.model ? `${input.operation} ${input.model}` : input.operation);
  const span = startSpan(
    name,
    {
      [GEN_AI_ATTR.operationName]: input.operation,
      [GEN_AI_ATTR.providerName]: input.provider,
      [GEN_AI_ATTR.requestModel]: input.model,
      [GEN_AI_ATTR.agentName]: input.agentName,
      [GEN_AI_ATTR.toolName]: input.toolName,
      ...input.attributes,
    },
    {
      ...opts,
      traceId: input.traceId,
      parentSpanId: input.parentSpanId,
    },
  );
  if (input.inputContent !== undefined) {
    span.setContent("input", input.inputContent);
  }
  const recordUsage = (usage: GenAiSpanUsage) => {
    if (usage.inputTokens !== undefined) {
      span.setAttribute(GEN_AI_ATTR.inputTokens, usage.inputTokens);
    }
    if (usage.outputTokens !== undefined) {
      span.setAttribute(GEN_AI_ATTR.outputTokens, usage.outputTokens);
    }
    if (usage.responseModel !== undefined) {
      span.setAttribute(GEN_AI_ATTR.responseModel, usage.responseModel);
    }
    if (usage.outputContent !== undefined) {
      span.setContent("output", usage.outputContent);
    }
  };
  try {
    const result = await fn(span, recordUsage);
    span.setStatus("ok");
    return result;
  } catch (error) {
    span.recordException(error);
    throw error;
  } finally {
    span.end();
  }
}

export function pendingSpanCount(): number {
  return pendingSpans.length;
}

export function clearPendingSpans(): void {
  pendingSpans.length = 0;
}

export function buildOtlpPayload(
  spans: OtlpSpan[],
  serviceName = "guildd",
) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: encodeAttributes({
            "service.name": serviceName,
            "service.version": guildVersion(),
          }),
        },
        scopeSpans: [
          {
            scope: {
              name: "@kevin5251984/guild",
              version: guildVersion(),
            },
            spans,
          },
        ],
      },
    ],
  };
}

export async function flushSpans(opts?: TelemetryOptions): Promise<FlushResult> {
  const endpoint = resolveEndpoint(opts);
  if (!endpoint) {
    pendingSpans.length = 0;
    return { exported: 0, skipped: true };
  }
  if (pendingSpans.length === 0) {
    return { exported: 0, skipped: false };
  }
  const batch = pendingSpans.splice(0, pendingSpans.length);
  const env = opts?.env ?? process.env;
  const serviceName = opts?.serviceName ?? env.OTEL_SERVICE_NAME ?? "guildd";
  const fetchFn = opts?.fetch ?? globalThis.fetch;
  try {
    const response = await fetchFn(tracesUrl(endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildOtlpPayload(batch, serviceName)),
    });
    return {
      exported: response.ok ? batch.length : 0,
      skipped: false,
      status: response.status,
      ...(response.ok ? {} : { error: `OTLP HTTP ${response.status}` }),
    };
  } catch (error) {
    return {
      exported: 0,
      skipped: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
