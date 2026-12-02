/**
 * The commercetools API panel's data model: one recorded call from this
 * storefront's server to commercetools, and the pure functions that build it.
 *
 * No I/O and no Next.js imports, so the client panel and the unit tests can
 * import it. The recorder that fills it is `lib/ct/api-trace.ts`.
 */

/** The cookie that switches recording on for one browser. Its value is the trace id. */
export const TRACE_COOKIE = 'ct-api-trace';

/** How long one press of Record lasts, in seconds. The cookie expires and recording stops. */
export const TRACE_COOKIE_MAX_AGE_S = 30 * 60;

/** How often the open panel polls the feed while it answers, in milliseconds. */
export const TRACE_POLL_MS = 1500;

/** The longest wait between polls after repeated failures, in milliseconds. */
export const TRACE_POLL_MAX_MS = 30_000;

/**
 * The wait before the next poll: `TRACE_POLL_MS` while the feed answers,
 * doubling with each consecutive failure up to `TRACE_POLL_MAX_MS`.
 */
export function tracePollDelay(failures: number): number {
  const n = Math.max(0, Math.floor(failures));
  return Math.min(TRACE_POLL_MAX_MS, TRACE_POLL_MS * 2 ** Math.min(n, 16));
}

/** How many calls a trace keeps; older ones fall off the end. */
export const TRACE_LIMIT = 300;

/** How long a recorded call is kept, in milliseconds. */
export const TRACE_TTL_MS = 60 * 60 * 1000;

/** The longest body kept per call, in characters. A longer one is cut and flagged. */
export const BODY_LIMIT = 100_000;

/** Which commercetools endpoint answered. */
export type CtService = 'api' | 'graphql' | 'sessions';

export interface CtApiCall {
  /** Sortable: zero-padded start time, then a random suffix. */
  id: string;
  startedAt: number;
  durationMs: number;
  method: string;
  service: CtService;
  /** The full URL called. */
  url: string;
  /** The path below the project key, with its query: `/products?limit=20`. */
  path: string;
  /** The GraphQL operation name, or the first field queried when it has none. */
  operation?: string;
  /** HTTP status; 0 when the request never got an answer. */
  status: number;
  /** commercetools' `X-Correlation-ID`, the id its support asks for. */
  correlationId?: string;
  requestBody?: string;
  requestTruncated?: boolean;
  responseBody?: string;
  responseTruncated?: boolean;
  /** Size of the whole response body, in characters, before any cut. */
  responseSize: number;
}

/** Whether a value is a trace id this app minted: a v4 UUID, nothing else. */
export function isTraceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}

/** A call id that sorts by start time. */
export function callId(startedAt: number, random: string): string {
  return `${String(startedAt).padStart(15, '0')}-${random}`;
}

const SECRET_KEY = /pass(word)?$|secret|^token$|accessToken|refreshToken|^cvc$|^cvv$/i;

/** A copy of a JSON value with every password-, secret- or token-named field masked. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) && v != null && typeof v !== 'object' ? '••••••' : redact(v),
      ])
    );
  }
  return value;
}

/**
 * A request or response body as text for the panel: JSON with secrets masked,
 * cut at `BODY_LIMIT`. `size` is the length before the cut.
 */
export function serializeBody(body: unknown): { text?: string; truncated?: boolean; size: number } {
  if (body == null || body === '') return { size: 0 };
  let text: string;
  if (typeof body === 'string') {
    try {
      text = JSON.stringify(redact(JSON.parse(body)));
    } catch {
      text = body;
    }
  } else if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
    return { text: `<binary, ${body.byteLength} bytes>`, size: body.byteLength };
  } else {
    try {
      text = JSON.stringify(redact(body));
    } catch {
      text = String(body);
    }
  }
  const size = text.length;
  return size > BODY_LIMIT
    ? { text: text.slice(0, BODY_LIMIT), truncated: true, size }
    : { text, truncated: false, size };
}

/**
 * The path below `/<projectKey>`, with its query. A URI outside the project
 * (an absolute URL elsewhere) is returned as its pathname and query.
 */
export function projectPath(uri: string, projectKey: string): string {
  let path = uri;
  try {
    const u = new URL(uri, 'http://x');
    path = u.pathname + u.search;
  } catch {
    // keep as given
  }
  const prefix = `/${projectKey}`;
  if (path === prefix) return '/';
  return path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`)
    ? path.slice(prefix.length) || '/'
    : path;
}

/** Which service a project path belongs to. */
export function serviceOf(path: string): CtService {
  return path === '/graphql' || path.startsWith('/graphql?') ? 'graphql' : 'api';
}

/** The operation a GraphQL request body names, else its first selected field. */
export function graphqlOperation(body: unknown): string | undefined {
  let parsed: unknown = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const { query, operationName } = parsed as { query?: unknown; operationName?: unknown };
  if (typeof operationName === 'string' && operationName) return operationName;
  if (typeof query !== 'string') return undefined;
  const named = query.match(/^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/);
  if (named) return named[1];
  const field = query.match(/\{\s*([A-Za-z_][A-Za-z0-9_]*)/);
  return field?.[1];
}

/** The last path segment worth naming in a list row: `/carts/abc` → `carts/abc`. */
export function resourceLabel(path: string): string {
  const [pathname] = path.split('?');
  return pathname.replace(/^\//, '') || '/';
}

/** Short human size: `512 B`, `3.4 kB`, `1.2 MB`. */
export function formatSize(chars: number): string {
  if (chars < 1000) return `${chars} B`;
  if (chars < 1_000_000) return `${(chars / 1000).toFixed(1)} kB`;
  return `${(chars / 1_000_000).toFixed(1)} MB`;
}

/** The body as indented JSON when it parses, else as given. */
export function prettyBody(text: string | undefined): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** A GraphQL request body split into its query and variables, when it is one. */
export function graphqlParts(
  text: string | undefined
): { query: string; variables?: string } | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { query?: unknown; variables?: unknown };
    if (typeof parsed.query !== 'string') return null;
    return {
      query: parsed.query.trim(),
      variables:
        parsed.variables === undefined ? undefined : JSON.stringify(parsed.variables, null, 2),
    };
  } catch {
    return null;
  }
}

/**
 * A curl command that repeats the call. The token is left as `$CTP_TOKEN` —
 * the panel never holds one — and masked fields stay masked.
 */
export function toCurl(call: Pick<CtApiCall, 'method' | 'url' | 'requestBody'>): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const parts = [
    `curl -X ${call.method} ${q(call.url)}`,
    `  -H "Authorization: Bearer $CTP_TOKEN"`,
  ];
  if (call.requestBody) {
    parts.push(`  -H 'Content-Type: application/json'`, `  --data-raw ${q(call.requestBody)}`);
  }
  return parts.join(' \\\n');
}

/** Tone of a status for the list: ok, a client or server error, or no answer. */
export function statusTone(status: number): 'ok' | 'error' | 'none' {
  if (status === 0) return 'none';
  return status >= 400 ? 'error' : 'ok';
}

/** The decoded query parameters of a path, in order, repeats kept. */
export function queryParams(path: string): Array<[string, string]> {
  const i = path.indexOf('?');
  if (i < 0) return [];
  return [...new URLSearchParams(path.slice(i + 1)).entries()];
}
