// Next.js App Router route factories for the demo-tracker: the first-party
// proxy (`/api/tracker/[...path]`) and the password-gate auth route (`/api/gate`).
//
// Like the chat/server factories, these take/return the standard Fetch
// Request/Response and never import `next` — so a demo's route file is a
// one-liner:
//
//   // site/app/api/tracker/[...path]/route.ts
//   import { createTrackerProxyRoute } from '@ct-demos/demotools/tracker/server';
//   const handler = createTrackerProxyRoute({ mode: 'gated' });
//   export const GET = handler, POST = handler, PUT = handler,
//     PATCH = handler, DELETE = handler, OPTIONS = handler;
//   export const dynamic = 'force-dynamic';
//
//   // site/app/api/gate/route.ts
//   import { createGateRoute } from '@ct-demos/demotools/tracker/server';
//   import { GATE_HOME_PATH } from '@/lib/gate';
//   export const { GET, POST } = createGateRoute({ homePath: GATE_HOME_PATH });
//   export const dynamic = 'force-dynamic';

import { GATE_COOKIE, JWT_RE, TRACKER_BASE_PATH, TRACKER_COOKIE, gateSlug, isGateEnabled, trackerOrigin } from '../config.js';
import { gateConsent, isGateOpen } from './gate.js';
import { getProjectStatus } from '../../ct/server/project-status.js';

// Handlers take the global `Request`, NOT a structural subset of it.
//
// A hand-rolled `interface RequestLike { method; url; headers; ... }` type-checks
// everywhere except the one place that matters. Next's route validator (generated
// by next-types-plugin) does not ask whether the handler ACCEPTS a Request — it
// reads the declared first-argument type and requires it to extend
// `Request | NextRequest`:
//
//   Diff<ParamCheck<Request | NextRequest>, { __param_type__: FirstArg<GET> }>
//
// A structural subset fails that: Request extends RequestLike, not the reverse.
// So `export const { GET, POST } = createGateRoute(...)` broke b2c-starter's build
// with `Type "RequestLike" is not a valid type for the function's first argument`
// while `tsc --noEmit` stayed green — ordinary assignability is bivariant on
// parameters, so every other check passed. See test/route-types.ts, which
// reproduces the validator's constraint. Fixed 2026-08-10.
//
// `Request` is a global from the consumer's own lib, so this still imports
// nothing from `next` — the reason the subset existed in the first place.

// The tracker's dt_session is an HS256 JWT: 3 base64url segments. We forward
// ONLY a value of this shape (never the '1' presence-marker or anything else).

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(/; */)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k) out[k] = part.slice(eq + 1).trim();
  }
  return out;
}

// What the gated proxy answers for a visitor who gave the gate no email, without the request ever reaching the tracker. `t.js` is replaced by a
// stub that installs a silent `window.dt.track`, so neither it nor the `track()`
// shim sends anything; `/session` and `/event` answer as the tracker would for
// a passed, non-consenting visitor. `no-store`, so the stub is never served
// from cache to the same browser after the visitor does consent.
const DECLINED_SCRIPT =
  '(function(){var d=window.dt||{};window.dt=Object.assign({},d,{track:function(){},consent:false});})();';

function declinedAnswer(path: string, passed: boolean): Response | null {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  if (path === 't.js') {
    return new Response(DECLINED_SCRIPT, {
      headers: {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  }
  if (path === 'session' || path === 'event') {
    return passed ? json(200, { ok: true, consent: false }) : json(401, { error: 'no session' });
  }
  return null;
}

export interface TrackerProxyOptions {
  /**
   * `'gated'` (default): the app runs its own password gate. Authenticate the
   * tracker server-side from the gate session — the gate stores the tracker's
   * `dt_session` JWT as the `demo_gate` cookie value; forward that as the
   * tracker's cookie so `t.js`'s probe returns 200. The browser is never given
   * a `dt_session` cookie (keeps it ITP-immune), so relayed Set-Cookie is
   * stripped on every path except `/auth`.
   *
   * Only a visitor who gave the gate an email is forwarded. For anyone
   * else — no cookie, or through the gate without consent — `t.js`, `/session`
   * and `/event` are answered here and nothing reaches the tracker, so no
   * page, browser or customer detail leaves the app.
   *
   * `'track-only'`: no app gate. Forward the tracker's own anonymous
   * `dt_session` cookie and let its Set-Cookie through so the first-party
   * session persists.
   *
   * Both modes strip the storefront's own cookies (never leaked to the tracker
   * origin) and drop `content-encoding`/`content-length` (fetch already decoded
   * the body — leaving them would make the browser try to decode plaintext).
   */
  mode?: 'gated' | 'track-only';
  /** Mount path to strip when deriving the upstream path. Defaults to `/api/tracker`. */
  basePath?: string;
  /** Override the tracker origin. Defaults to `trackerOrigin()`. */
  origin?: () => string;
}

export function createTrackerProxyRoute(
  opts: TrackerProxyOptions = {},
): (req: Request) => Promise<Response> {
  const mode = opts.mode ?? 'gated';
  const basePath = opts.basePath ?? TRACKER_BASE_PATH;
  const getOrigin = opts.origin ?? trackerOrigin;

  return async function handler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const upstreamPath = url.pathname.startsWith(basePath)
      ? url.pathname.slice(basePath.length)
      : url.pathname;
    const upstreamUrl = `${getOrigin()}${upstreamPath}${url.search}`;

    const headers = new Headers(req.headers);
    headers.delete('host');
    headers.delete('connection');
    headers.delete('content-length');

    const cookies = parseCookies(req.headers.get('cookie'));
    if (mode === 'gated') {
      const gate = cookies[GATE_COOKIE];
      if (await gateConsent(gate)) {
        headers.set('cookie', `${TRACKER_COOKIE}=${gate}`);
      } else {
        const local = declinedAnswer(upstreamPath.replace(/^\//, ''), await isGateOpen(gate));
        if (local) return local;
        headers.delete('cookie');
      }
    } else {
      const dt = cookies[TRACKER_COOKIE];
      if (dt) headers.set('cookie', `${TRACKER_COOKIE}=${dt}`);
      else headers.delete('cookie');
    }

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    try {
      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: hasBody ? await req.arrayBuffer() : undefined,
        redirect: 'manual',
      });
      const respHeaders = new Headers(upstream.headers);
      // fetch() already decoded the body — leaving these would make the browser
      // try to decode already-plaintext bytes and corrupt the response.
      respHeaders.delete('content-encoding');
      respHeaders.delete('content-length');
      if (mode === 'gated' && upstreamPath.replace(/^\//, '') !== 'auth') {
        respHeaders.delete('set-cookie');
      }
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    } catch {
      return new Response(JSON.stringify({ error: 'tracker upstream unreachable' }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    }
  };
}

/**
 * Options for `withGate`.
 */
export interface WithGateOptions {
  /**
   * A second way through the gate, owned by the app.
   *
   * The `demo_gate` cookie is the whole story for a shopper and half of it for
   * a demo with assisted ordering. A Customer Service agent's grant rides on
   * the storefront's own session (`CsrContext.gateBypass`) because a storefront
   * cannot mint the tracker-signed `dt_session` JWT the cookie check verifies —
   * there is nothing it could write into `demo_gate`. So the page gate reads
   * the session and lets the agent in, while a route wrapped without `bypass`
   * reads only the cookie and refuses.
   *
   * The two layers disagreeing is invisible in a first-party tab, where the
   * agent's browser usually already carries a `SameSite=Lax` `demo_gate` from
   * an ordinary visit and it rides along. Inside the Merchant Center the
   * storefront is a third-party frame, a Lax cookie is never sent, and every
   * gated route answers 401 while pages still render and the CSR banner still
   * names the customer — so it surfaces as a header swapping the shopper's name
   * for "Account", not as an error anyone can see. Measured on petco-b2c
   * 2026-09-30: `GET /api/account/profile` with no cookies answered
   * `{"error":"Demo access required"}`, the gate refusing, where the session's
   * own refusal reads `{"error":"Not authenticated"}`.
   *
   * Consulted only when the gate is on, and before the cookie — the app's check
   * is local to a session it already holds, the cookie's can reach the tracker.
   * Same order as the page gate's `isDemoGateOpen`, for the same reason.
   *
   * Only `true` opens the gate, so a bypass that returns a session object by
   * mistake grants nothing. A throw is not an answer either: a session module
   * that fails to decode falls through to the cookie check rather than taking
   * the whole API down or letting the request past.
   *
   * The library stays session-agnostic — it cannot import an app's session
   * module — and a caller that supplies no bypass gets exactly the cookie
   * check, unchanged.
   */
  bypass?: (req: Request) => boolean | Promise<boolean>;
}

/** Cheapest first: the env, then the app's own grant, then the verified cookie. */
async function apiGateOpen(req: Request, bypass: WithGateOptions['bypass']): Promise<boolean> {
  if (!isGateEnabled()) return true;
  if (bypass) {
    try {
      if ((await bypass(req)) === true) return true;
    } catch {
      // A bypass that throws has not said yes. Fall through to the cookie.
    }
  }
  return isGateOpen(parseCookies(req.headers.get('cookie'))[GATE_COOKIE]);
}

/**
 * Wrap a route handler so it answers 401 unless the caller has passed the gate.
 *
 * The gate lives in `app/[locale]/layout.tsx`, which route handlers never render
 * through — `app/api/**` sits outside the locale tree, so a gated storefront
 * still answers its own API to anyone who asks. That surface reaches the live
 * commercetools project: catalog reads, cart and customer writes, and whatever
 * an LLM-backed route costs per call.
 *
 * Enforced in the handler rather than in `middleware.ts`/`proxy.ts`, because
 * `@netlify/plugin-nextjs` does not deploy Next middleware as a routed edge
 * handler — it silently never runs, which reads as "protected" and is not. A
 * wrapper runs in the same Node lambda the app gate already runs in.
 *
 *     export const GET = withGate(async (req: NextRequest) => { ... });
 *
 * A demo whose page gate has a second way in hands it over as `bypass`, so both
 * layers answer the same question — see `WithGateOptions.bypass`:
 *
 *     export const GET = withGate(handler, { bypass: csrSessionHoldsGate });
 *
 * Inert wherever the gate is: local dev, and forks with no slug configured.
 * Leave the gate's own entry points unwrapped — the route that redeems a
 * password or a grant, the tracker proxy, and any hand-off a visitor arrives
 * through before they could hold a cookie.
 */
export function withGate<R extends Request, A extends unknown[]>(
  handler: (req: R, ...rest: A) => Response | Promise<Response>,
  opts: WithGateOptions = {},
): (req: R, ...rest: A) => Promise<Response> {
  const { bypass } = opts;
  return async function gated(req: R, ...rest: A): Promise<Response> {
    if (await apiGateOpen(req, bypass)) return handler(req, ...rest);
    return new Response(JSON.stringify({ error: 'Demo access required' }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  };
}

export interface GateRouteOptions {
  /** Where a granted visitor is sent (default-locale home, e.g. `/en-us`). */
  homePath: string;
  /** Where a failed auth redirects. Defaults to `/gate?gate_error=1`. */
  errorPath?: string;
  /** Override the tracker origin. Defaults to `trackerOrigin()`. */
  origin?: () => string;
  /** Override the configured slug. Defaults to `gateSlug()`. */
  slug?: () => string | undefined;
  /** Gate cookie lifetime. Defaults to 180 days. */
  cookieMaxAgeSeconds?: number;
}

function serializeGateCookie(value: string, maxAge: number): string {
  // SameSite=Lax (NOT None): Lax IS sent on top-level navigations, including a
  // tap from another app; None is treated as cross-site by iOS ITP.
  return `${GATE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/**
 * Build `{ GET, POST }` for the gate auth route.
 *
 * POST: validates email/password against the tracker's `/auth` (a server-side
 * fetch, invisible to the browser), then stores the tracker's `dt_session` JWT
 * as the value of the first-party `demo_gate` cookie on a relative 303 redirect
 * home. The proxy later forwards that JWT so `t.js` authenticates.
 *
 * GET: same-origin auth check for the /gate self-heal — returns `{ authed }`.
 */
export function createGateRoute(opts: GateRouteOptions): {
  GET: (req: Request) => Promise<Response>;
  POST: (req: Request) => Promise<Response>;
} {
  const errorPath = opts.errorPath ?? '/gate?gate_error=1';
  const getOrigin = opts.origin ?? trackerOrigin;
  const getSlug = opts.slug ?? gateSlug;
  const maxAge = opts.cookieMaxAgeSeconds ?? 60 * 60 * 24 * 180;

  function redirectTo(path: string, token?: string): Response {
    const headers = new Headers({ Location: path });
    if (token) headers.append('set-cookie', serializeGateCookie(token, maxAge));
    return new Response(null, { status: 303, headers });
  }

  // Redirect to an ABSOLUTE URL built from the forwarded host, so the target is
  // never ambiguous. Host comes from the headers Netlify sets, falling back to the
  // request's own URL for local dev.
  //
  // This does NOT stop a query string from following you across the redirect.
  // Netlify's Next runtime copies the incoming request's search params onto the
  // `Location` it emits — verified against logitech.ct-builders.ai 2026-08-17,
  // where an explicitly query-free absolute `https://host/en-us` still went out as
  // `https://host/en-us?t=<grant>`. Next's own dev/standalone server does not do
  // this, so it cannot be reproduced locally. That is exactly why the grant is
  // handed over as a POST form field and never as `?t=` — a request with no query
  // gives Netlify nothing to copy. See redeemGrant().
  //
  // Don't "tidy up" by clearing `target.search` here: that also ate the
  // `?gate_error=1` on the error path and silently lost the gate's error message.
  // `path`'s own query is meant to survive.
  function redirectToAbsolute(req: Request, path: string, token?: string): Response {
    const self = new URL(req.url);
    const host = req.headers.get('x-forwarded-host') || self.host;
    const proto = req.headers.get('x-forwarded-proto') || self.protocol.replace(':', '');
    return redirectTo(new URL(path, `${proto}://${host}`).toString(), token);
  }

  async function POST(req: Request): Promise<Response> {
    const site = getSlug();
    // Gate not configured (no slug) — nothing to validate against; let them in.
    if (!site) return redirectTo(opts.homePath);

    const form = await req.formData().catch(() => null);

    // Admin gate bypass, handed over as a form FIELD rather than a query param —
    // see redeemGrant() for why the tracker POSTs a self-submitting form instead
    // of just linking here.
    const grant = String(form?.get('grant') ?? '');
    if (grant) return redeemGrant(req, grant);

    // The email field is the opt-in. An address sends the visit to be recorded
    // with `consent: true`; a blank field sends the password alone, the tracker
    // records nothing, and the visitor still gets in. A 6.2/6.3 gate page still
    // open in a tab posts its email only with the box ticked, so it reads the
    // same way.
    const email = String(form?.get('email') ?? '').trim();
    const password = String(form?.get('password') ?? '');
    const body = email ? { site, email, password, consent: true } : { site, password };

    try {
      const r = await fetch(`${getOrigin()}/auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) return redirectTo(errorPath);
      // Store the tracker's dt_session JWT as the cookie VALUE. It is verified
      // against the tracker's /session, it carries the consent choice as a
      // signed claim, and the proxy forwards it so a consenting visitor's t.js
      // authenticates. Fall back to '1' only if the tracker set no cookie (an
      // abnormal path, and one that opens nothing: '1' is not JWT-shaped).
      const token = (r.headers.get('set-cookie') ?? '').match(/dt_session=([^;]+)/)?.[1] ?? '1';
      return redirectTo(opts.homePath, token);
    } catch {
      return redirectTo(errorPath);
    }
  }

  // Redeem a demo-tracker ADMIN GRANT — the "click the site link in demo-tracker
  // and land on the demo" path.
  //
  // A CT admin browsing the tracker is already IAP-authenticated and can read
  // this site's password in the column next to the link, so re-prompting is
  // friction, not security. The tracker mints a 5-minute grant JWT and hands it
  // over here.
  //
  // PREFERRED SHAPE: the tracker serves a self-submitting form that POSTs
  // `grant=<jwt>`. The grant then never appears in a URL at all — not in the
  // address bar, not in browser history, not in the `Referer` sent to the
  // third-party scripts a storefront loads, and not in the tracker's own
  // `events.path` column (all four were observed when it rode in `?t=`). A POST
  // also has no query string for Netlify's Next runtime to copy onto the
  // redirect, which is what defeated the earlier absolute-URL fix.
  //
  // `GET ?t=<grant>` is still accepted: it's what demotools 5.4.0 shipped, so a
  // demo on 5.4.0 keeps working against a newer tracker, and it's fine on hosts
  // that don't rewrite Location. New callers should POST.
  //
  // We can't verify the grant here (the tracker owns the signing secret), so we
  // trade it server-side at the tracker's `/auth/grant`, which validates the
  // signature, creates the visitor + session rows, and hands back a `dt_session`
  // — the same token POST above scrapes, so the proxy keeps authenticating
  // `t.js` unchanged.
  //
  // The `/session` re-check is NOT redundant. `/auth/grant` validates a grant
  // against its OWN claims, not against the demo presenting it, so a grant minted
  // for a DIFFERENT demo would redeem successfully and hand back a
  // valid-but-foreign session — opening this storefront and then 401-ing every
  // `t.js` `/event` with "site mismatch". Confirming the session belongs to OUR
  // slug is what keeps a grant single-site.
  async function redeemGrant(req: Request, token: string): Promise<Response> {
    const site = getSlug();
    // Gate not configured (no slug) — nothing gated, nothing to redeem.
    if (!site) return redirectToAbsolute(req, opts.homePath);

    try {
      const r = await fetch(`${getOrigin()}/auth/grant?t=${encodeURIComponent(token)}&r=%2F`, {
        redirect: 'manual',
        cache: 'no-store',
      });
      const session = (r.headers.get('set-cookie') ?? '').match(/dt_session=([^;]+)/)?.[1];
      // Shape-check for the same reason the proxy does: it forwards only a
      // JWT-shaped value, so anything else would set a cookie that opens the gate
      // but leaves t.js unauthenticated.
      if (!session || !JWT_RE.test(session)) return redirectToAbsolute(req, errorPath);

      const check = await fetch(`${getOrigin()}/session?site=${encodeURIComponent(site)}`, {
        headers: { cookie: `${TRACKER_COOKIE}=${session}` },
        cache: 'no-store',
      });
      if (!check.ok) return redirectToAbsolute(req, errorPath);

      return redirectToAbsolute(req, opts.homePath, session);
    } catch {
      return redirectToAbsolute(req, errorPath);
    }
  }

  // Two jobs, split on the presence of `?t=`:
  //
  //   /api/gate?t=<grant>  redeem an admin grant (above) and enter the storefront.
  //   /api/gate            the /gate self-heal check.
  //
  // `grant: true` is a CAPABILITY MARKER, not state: the tracker probes this
  // endpoint to decide whether this demo understands `?t=` before it sends an
  // admin here. A demo on an older demotools answers `{ authed }` only, and the
  // tracker falls back to a plain link rather than redirecting an admin to a URL
  // that would render raw JSON at them. Don't drop the flag.
  //
  // `?health=1` adds `ct`: whether this demo's commercetools project still
  // issues tokens (`active` / `expired` / `rejected` / `unknown`). demo-tracker's
  // heartbeat reads it to report an expired trial, which nothing outside the demo
  // can see: a suspended project answers an unauthenticated request exactly like
  // a live one. Public on purpose — it says whether the backend works, nothing
  // more. Only on request, so the self-heal check never waits on commercetools.
  async function GET(req: Request): Promise<Response> {
    const params = new URL(req.url).searchParams;
    const token = params.get('t');
    if (token) return redeemGrant(req, token);

    // Verified, not merely present: this answer is what /gate's self-heal uses
    // to decide it can send the visitor to the storefront. Saying yes on an
    // unverifiable cookie would bounce them straight back here.
    const authed = await isGateOpen(parseCookies(req.headers.get('cookie'))[GATE_COOKIE]);
    const body: { authed: boolean; grant: true; ct?: string } = { authed, grant: true };
    if (params.get('health') === '1') body.ct = await getProjectStatus();
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  return { GET, POST };
}
