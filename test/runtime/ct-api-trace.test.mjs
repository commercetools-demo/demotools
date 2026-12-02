// The commercetools API panel's recorder: secrets are masked, a recorded call
// reads back after a cursor, and the feed route answers empty with no cookie.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ctApiTraceModel as m,
  recordCtCall,
  traceStore,
  createCtTraceRoute,
} from '../../dist/ct/server/index.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';

test('redact masks secret-named fields, keeps the rest', () => {
  const out = m.redact({ email: 'a@b.c', password: 'x', nested: [{ accessToken: 't', ok: 1 }] });
  assert.equal(out.email, 'a@b.c');
  assert.equal(out.password, '••••••');
  assert.equal(out.nested[0].accessToken, '••••••');
  assert.equal(out.nested[0].ok, 1);
});

test('isTraceId accepts only v4 uuids', () => {
  assert.ok(m.isTraceId(ID));
  assert.ok(!m.isTraceId('abc'));
  assert.ok(!m.isTraceId(undefined));
});

test('projectPath strips the project key; graphql operation is named', () => {
  assert.equal(m.projectPath('/demo/carts/1?expand=x', 'demo'), '/carts/1?expand=x');
  assert.equal(m.serviceOf('/graphql'), 'graphql');
  assert.equal(m.graphqlOperation('{"query":"query Foo { a }"}'), 'Foo');
});

test('a recorded call reads back after the cursor, secrets masked; clear empties it', async () => {
  await recordCtCall({
    traceId: ID,
    startedAt: Date.now(),
    method: 'post',
    service: 'api',
    url: 'u',
    path: '/carts',
    status: 200,
    requestBody: { password: 'hunter2' },
    responseBody: { id: 1 },
  });
  const all = await traceStore().since(ID);
  assert.equal(all.length, 1);
  assert.ok(!JSON.stringify(all).includes('hunter2'));
  assert.equal((await traceStore().since(ID, all[0].id)).length, 0);
  await traceStore().clear(ID);
  assert.equal((await traceStore().since(ID)).length, 0);
});

test('feed route answers an empty list when no cookie is present', async () => {
  const { GET } = createCtTraceRoute();
  const res = await GET(new Request('http://x/api/ct-trace'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { calls: [] });
});

test('toCurl leaves the token as a variable', () => {
  assert.match(m.toCurl({ method: 'GET', url: 'https://x/y' }), /\$CTP_TOKEN/);
});

test('tracePollDelay doubles per failure and caps at the maximum', () => {
  assert.equal(m.tracePollDelay(0), m.TRACE_POLL_MS);
  assert.equal(m.tracePollDelay(1), m.TRACE_POLL_MS * 2);
  assert.equal(m.tracePollDelay(3), m.TRACE_POLL_MS * 8);
  assert.equal(m.tracePollDelay(50), m.TRACE_POLL_MAX_MS);
  assert.equal(m.tracePollDelay(-1), m.TRACE_POLL_MS);
});

test('one press of Record lasts 30 minutes', () => {
  assert.equal(m.TRACE_COOKIE_MAX_AGE_S, 1800);
});
