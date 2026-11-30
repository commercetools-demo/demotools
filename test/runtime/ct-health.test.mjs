// `GET /api/gate?health=1` reports whether the demo's commercetools project
// still issues tokens. demo-tracker's heartbeat reads `ct` to name an expired
// trial in its down alert: from outside the demo, a suspended project answers an
// unauthenticated request exactly like a live one, so only the demo's own
// credentials can tell them apart.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';
process.env.NEXT_PUBLIC_DEMO_TRACKER_SITE = 'mydemo';
process.env.NEXT_PUBLIC_DEMO_TRACKER_URL = 'https://tracker.example.test';
process.env.CTP_AUTH_URL = 'https://auth.example.test';
process.env.CTP_PROJECT_KEY = 'proj';
process.env.CTP_CLIENT_ID = 'cid';
process.env.CTP_CLIENT_SECRET = 'secret';
process.env.CTP_SCOPES = 'view_products:proj';

const { createGateRoute } = await import('../../dist/tracker/server/routes.js');
const { resetProjectStatusCache } = await import('../../dist/ct/server/project-status.js');
const { GET } = createGateRoute({ homePath: '/en-us' });

let tokenCalls = 0;
function tokenEndpoint(status, body) {
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://auth.example.test/oauth/token')) {
      tokenCalls++;
      return new Response(JSON.stringify(body), { status });
    }
    return new Response('{}', { status: 401 }); // tracker /session: no gate cookie
  };
}

async function health(query = '?health=1') {
  const res = await GET(new Request('https://demo.example.test/api/gate' + query));
  return res.json();
}

beforeEach(() => {
  resetProjectStatusCache();
  tokenCalls = 0;
});

test('a project that issues a token is active', async () => {
  tokenEndpoint(200, { access_token: 'x' });
  const body = await health();
  assert.equal(body.ct, 'active');
  assert.equal(body.grant, true, 'the capability flag stays');
});

test('the trial-expired answer is reported as expired', async () => {
  tokenEndpoint(400, {
    statusCode: 400,
    error: 'invalid_scope',
    error_description: "The trial of project 'proj' has expired",
  });
  assert.equal((await health()).ct, 'expired');
});

test('refused credentials are rejected; a bad scope or a 5xx is no verdict', async () => {
  tokenEndpoint(401, { error: 'invalid_client' });
  assert.equal((await health()).ct, 'rejected');

  resetProjectStatusCache();
  tokenEndpoint(400, { error: 'invalid_scope', error_description: 'scope view_x is not valid' });
  assert.equal((await health()).ct, 'unknown');

  resetProjectStatusCache();
  tokenEndpoint(503, {});
  assert.equal((await health()).ct, 'unknown');
});

test('without ?health=1 the gate check never calls commercetools', async () => {
  tokenEndpoint(200, { access_token: 'x' });
  const body = await health('');
  assert.equal(body.ct, undefined);
  assert.equal(tokenCalls, 0);
});

test('repeated health checks share one token request a minute', async () => {
  tokenEndpoint(200, { access_token: 'x' });
  await health();
  await health();
  await health();
  assert.equal(tokenCalls, 1);
});

test('no CTP_* credentials is unknown, not active', async () => {
  const saved = process.env.CTP_CLIENT_SECRET;
  delete process.env.CTP_CLIENT_SECRET;
  try {
    tokenEndpoint(200, { access_token: 'x' });
    assert.equal((await health()).ct, 'unknown');
    assert.equal(tokenCalls, 0);
  } finally {
    process.env.CTP_CLIENT_SECRET = saved;
  }
});
