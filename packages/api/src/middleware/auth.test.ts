import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { adminRoutes } from '../routes/admin/index.js';

async function buildAdminApp() {
  const app = Fastify();
  await app.register(cookie);
  await app.register(adminRoutes, { prefix: '/api/admin' });
  return app;
}

test('admin routes require a session even when the query string mentions /auth/login', async () => {
  const app = await buildAdminApp();
  for (const url of [
    '/api/admin/seasons?x=/auth/login',
    '/api/admin/users?next=/api/admin/auth/logout',
    '/api/admin/users',
  ]) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 401, url);
  }
  const del = await app.inject({ method: 'DELETE', url: '/api/admin/seasons/1?x=/auth/login' });
  assert.equal(del.statusCode, 401);
  await app.close();
});

test('session mutations require the same CSRF header as other staff changes', async () => {
  const app = await buildAdminApp();
  try {
    for (const action of ['login', 'logout']) {
      const res = await app.inject({ method: 'POST', url: '/api/admin/auth/' + action, payload: {} });
      assert.equal(res.statusCode, 403);
    }
    const invalid = await app.inject({
      method: 'POST', url: '/api/admin/auth/login', headers: { 'x-lbss-csrf': '1' },
      payload: { email: 123, password: [] },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal((await app.inject({ method: 'GET', url: '/api/admin/auth/me' })).statusCode, 401);
  } finally { await app.close(); }
});
