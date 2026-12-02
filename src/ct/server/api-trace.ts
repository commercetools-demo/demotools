import type { Middleware, MiddlewareRequest, MiddlewareResponse } from '@commercetools/ts-client';
import {
  TRACE_COOKIE,
  TRACE_LIMIT,
  TRACE_TTL_MS,
  callId,
  graphqlOperation,
  isTraceId,
  projectPath,
  serializeBody,
  serviceOf,
  type CtApiCall,
  type CtService,
} from '../api-trace/model.js';

/**
 * The recorder behind the commercetools API panel.
 *
 * Every call the storefront's server makes to commercetools passes through
 * `ctTraceMiddleware` (wired into the app's commercetools client). When the incoming request
 * carries the `ct-api-trace` cookie, the call is recorded under that cookie's
 * trace id and `GET /api/ct-trace` hands the panel everything recorded since
 * the last poll. With no cookie the middleware costs one cookie read.
 *
 * Recordings live in Netlify Blobs on a deployed site and in memory locally.
 * Memory is not enough on Netlify: one page fires several `/api` requests in
 * parallel, each can land on a different function instance, and the poll lands
 * on yet another — so a shared store is the only place they all meet.
 */

/** Whether the panel and its recorder are switched on for this deployment. */
export function ctApiPanelEnabled(): boolean {
  return process.env.NEXT_PUBLIC_CT_API_PANEL !== 'false';
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface TraceStore {
  put(traceId: string, call: CtApiCall): Promise<void>;
  /** Calls with an id greater than `after`, oldest first, at most `TRACE_LIMIT`. */
  since(traceId: string, after?: string): Promise<CtApiCall[]>;
  clear(traceId: string): Promise<void>;
}

const memory = ((globalThis as { __ctApiTrace?: Map<string, CtApiCall[]> }).__ctApiTrace ??=
  new Map<string, CtApiCall[]>());

const memoryStore: TraceStore = {
  async put(traceId, call) {
    const list = memory.get(traceId) ?? [];
    list.push(call);
    list.sort((a, b) => (a.id < b.id ? -1 : 1));
    memory.set(traceId, list.slice(-TRACE_LIMIT));
  },
  async since(traceId, after) {
    const cutoff = Date.now() - TRACE_TTL_MS;
    return (memory.get(traceId) ?? []).filter(
      (c) => c.startedAt >= cutoff && (!after || c.id > after)
    );
  },
  async clear(traceId) {
    memory.delete(traceId);
  },
};

const BLOB_STORE = 'ct-api-trace';

function onNetlify(): boolean {
  return Boolean(
    process.env.NETLIFY_BLOBS_CONTEXT ||
    (globalThis as { netlifyBlobsContext?: unknown }).netlifyBlobsContext
  );
}

async function blobs() {
  // @ts-ignore optional peer dependency, only present on Netlify
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: BLOB_STORE, consistency: 'strong' });
}

const blobStore: TraceStore = {
  async put(traceId, call) {
    await (await blobs()).setJSON(`${traceId}/${call.id}`, call);
  },
  async since(traceId, after) {
    const store = await blobs();
    const { blobs: listed } = await store.list({ prefix: `${traceId}/` });
    const keys = listed.map((b) => b.key).sort();
    const cutoff = callId(Date.now() - TRACE_TTL_MS, '');
    const expired = keys.filter((k) => k.slice(traceId.length + 1) < cutoff);
    const overflow = keys.length - expired.length - TRACE_LIMIT;
    const stale = [
      ...expired,
      ...keys.filter((k) => !expired.includes(k)).slice(0, Math.max(0, overflow)),
    ];
    // Housekeeping rides on the poll, a few keys at a time.
    void Promise.allSettled(stale.slice(0, 25).map((k) => store.delete(k)));
    const staleSet = new Set(stale);
    const fresh = keys.filter(
      (k) => !staleSet.has(k) && (!after || k.slice(traceId.length + 1) > after)
    );
    const calls = await Promise.all(
      fresh.map((k) => store.get(k, { type: 'json' }) as Promise<CtApiCall | null>)
    );
    return calls.filter((c): c is CtApiCall => !!c);
  },
  async clear(traceId) {
    const store = await blobs();
    const { blobs: listed } = await store.list({ prefix: `${traceId}/` });
    await Promise.allSettled(listed.map((b) => store.delete(b.key)));
  },
};

export function traceStore(): TraceStore {
  return onNetlify() ? blobStore : memoryStore;
}

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

/**
 * The trace id of the request being served, or null when it is not recording —
 * no cookie, panel switched off, or no request at all (a build, a script).
 */
export async function currentTraceId(): Promise<string | null> {
  if (!ctApiPanelEnabled() || process.env.NEXT_PHASE === 'phase-production-build') return null;
  try {
    // @ts-ignore next is the consumer's, not this package's
    const { cookies } = await import('next/headers');
    const value = (await cookies()).get(TRACE_COOKIE)?.value;
    return isTraceId(value) ? value : null;
  } catch {
    return null;
  }
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** Write a call after the response is sent where possible, so tracing adds no latency. */
async function persist(traceId: string, call: CtApiCall): Promise<void> {
  const write = () =>
    traceStore()
      .put(traceId, call)
      .catch((err) => console.warn('[ct-api-trace] could not record a call:', err));
  try {
    // @ts-ignore next is the consumer's, not this package's
    const { after } = await import('next/server');
    after(write);
  } catch {
    await write();
  }
}

export interface RecordInput {
  traceId: string;
  startedAt: number;
  method: string;
  service: CtService;
  url: string;
  path: string;
  status: number;
  requestBody?: unknown;
  responseBody?: unknown;
  correlationId?: string;
}

/** Record one call. Never throws. */
export async function recordCtCall(input: RecordInput): Promise<void> {
  try {
    const req = serializeBody(input.requestBody);
    const res = serializeBody(input.responseBody);
    const call: CtApiCall = {
      id: callId(input.startedAt, randomSuffix()),
      startedAt: input.startedAt,
      durationMs: Date.now() - input.startedAt,
      method: input.method.toUpperCase(),
      service: input.service,
      url: input.url,
      path: input.path,
      operation: input.service === 'graphql' ? graphqlOperation(input.requestBody) : undefined,
      status: input.status,
      correlationId: input.correlationId,
      requestBody: req.text,
      requestTruncated: req.truncated,
      responseBody: res.text,
      responseTruncated: res.truncated,
      responseSize: res.size,
    };
    await persist(input.traceId, call);
  } catch (err) {
    console.warn('[ct-api-trace] could not record a call:', err);
  }
}

function headerValue(headers: Record<string, unknown> | undefined, name: string) {
  if (!headers) return undefined;
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
  const v = Array.isArray(hit) ? hit[0] : hit;
  return typeof v === 'string' ? v : undefined;
}

/**
 * The ts-client middleware. It sits outermost, so it sees the request as the
 * SDK built it (a path under the project key) and the response after retries.
 */
export function ctTraceMiddleware(projectKey: string, apiUrl: string): Middleware {
  return (next) => async (request: MiddlewareRequest) => {
    const traceId = await currentTraceId();
    if (!traceId) return next(request);
    const startedAt = Date.now();
    const path = projectPath(request.uri ?? '', projectKey);
    const base = {
      traceId,
      startedAt,
      method: request.method ?? 'GET',
      service: serviceOf(path),
      url: `${apiUrl.replace(/\/$/, '')}${request.uri ?? ''}`,
      path,
      requestBody: request.body,
    };
    let response: MiddlewareResponse;
    try {
      response = await next(request);
    } catch (err) {
      const e = err as {
        statusCode?: number;
        status?: number;
        body?: unknown;
        error?: unknown;
        headers?: Record<string, unknown>;
      };
      await recordCtCall({
        ...base,
        status: e.statusCode ?? e.status ?? 0,
        responseBody: e.body ?? e.error ?? { message: String((err as Error)?.message ?? err) },
        correlationId: headerValue(e.headers, 'x-correlation-id'),
      });
      throw err;
    }
    await recordCtCall({
      ...base,
      status: response.statusCode ?? (response.error ? 500 : 200),
      responseBody: response.error
        ? ((response.error as { body?: unknown }).body ?? response.error)
        : response.body,
      correlationId: headerValue(
        response.headers ??
          (response.error as { headers?: Record<string, unknown> } | undefined)?.headers,
        'x-correlation-id'
      ),
    });
    return response;
  };
}

/**
 * The panel's feed as route handlers, so an app's route is three lines:
 *
 *   // app/api/ct-trace/route.ts
 *   export const dynamic = 'force-dynamic';
 *   const { GET: get, DELETE: del } = createCtTraceRoute();
 *   export const GET = withGate(get);      // app/api/** sits outside the gated layout
 *   export const DELETE = withGate(del);
 *
 * GET ?after=<call id> → `{ calls }`, oldest first. DELETE → clears the trace.
 * A browser only ever reads the trace its own cookie names.
 */
export function createCtTraceRoute() {
  const NO_STORE = { 'Cache-Control': 'no-store' };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...NO_STORE },
    });
  return {
    async GET(req: Request): Promise<Response> {
      if (!ctApiPanelEnabled()) return json({ error: 'disabled' }, 404);
      const traceId = await currentTraceId();
      if (!traceId) return json({ calls: [] });
      const after = new URL(req.url).searchParams.get('after') ?? undefined;
      try {
        return json({ calls: await traceStore().since(traceId, after) });
      } catch (err) {
        console.warn('[ct-api-trace] could not read the trace:', err);
        return json({ error: 'trace_unavailable' }, 503);
      }
    },
    async DELETE(_req?: Request): Promise<Response> {
      if (!ctApiPanelEnabled()) return json({ error: 'disabled' }, 404);
      const traceId = await currentTraceId();
      if (traceId) await traceStore().clear(traceId);
      return new Response(null, { status: 204 });
    },
  };
}
