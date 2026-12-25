import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import Module from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { examples } from '../.neander/seed.mjs';
import { sendPublisherLink, verifyPublisher } from '../publisher.js';
import { renderResponseAlert } from '../response-alert-email.js';
import { startPublisherFixture, writePublisherAdapter } from './publisher-fixture.mjs';

for (const missing of ['DATABASE_URL', 'SESSION_SECRET', 'APP_ORIGIN']) {
  test(`startup rejects missing ${missing} before serving the app`, () => {
    const env = { ...process.env, DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:9/unused', OWNER_PASSWORD: 'a-local-test-password', SESSION_SECRET: 'a-local-test-session-secret', APP_ORIGIN: 'http://127.0.0.1:8080' };
    delete env[missing];
    const result = spawnSync(process.execPath, ['server.js'], { env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${missing} is required`));
  });
}
test('seed contains fictional responses and a forward-only branching example', () => {
  assert.equal(new Set(examples.map(form => form.id)).size, examples.length);
  for (const form of examples) {
    for (const response of form.responses) if (response.email) assert.ok(response.email.endsWith('@example.invalid'));
    for (const [index, question] of form.questions.entries()) {
      for (const target of Object.values(question.rules || {})) {
        assert.ok(form.questions.findIndex(candidate => candidate.id === target) > index);
      }
    }
  }
});

import { validEmail } from '../public/validation.js';
test('email validation handles long hostile values without regex backtracking', () => {
  for (const value of ['a@example.test', 'person+tag@sub.example.test']) assert.equal(validEmail(value), true);
  for (const value of ['missing-at', 'a@b', 'a@b.', 'a@@b.test', 'a b@c.test', 'a@' + '.'.repeat(100000)]) assert.equal(validEmail(value), false);
});

test('response email encodes the same protected action in both formats', () => {
  const origin = 'https://forms.example.invalid';
  const id = 'résumé/<mark>&"\'';
  const action = origin + '/responses/' + encodeURIComponent(id);
  const originalText = 'A form received a new response. Sign in to view it:\n\n' + action;
  const old = renderResponseAlert(origin, id, false);
  const branded = renderResponseAlert(origin, id, true);

  assert.deepEqual(old, { Subject: { Data: 'New Neander Lead Capture Forms response' }, Body: { Text: { Data: originalText } } });
  assert.deepEqual(branded.Subject, old.Subject);
  assert.ok(branded.Body.Text.Data.startsWith(originalText + '\n\n'));
  assert.ok(branded.Body.Html.Data.includes('href="' + action.replaceAll("'", '&#39;') + '"'));
  assert.ok(!branded.Body.Html.Data.includes('<mark>'));
});

const runtimeOrigin = 'https://published-runtime.example.test';
const publisherEndpoint = runtimeOrigin + '/cloud/auth/first-publisher';
const publisherEmail = 'owner@example.test';

test('the mounted test adapter reads the publisher fixture URL at runtime', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'leadform-publisher-adapter-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'publisher.cjs');
  await writePublisherAdapter(path);
  const { requestFirstPublisher } = await import(pathToFileURL(path));
  const publisher = await startPublisherFixture();
  t.after(() => publisher.close());
  const previous = process.env.LEADFORM_TEST_PUBLISHER_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.LEADFORM_TEST_PUBLISHER_URL;
    else process.env.LEADFORM_TEST_PUBLISHER_URL = previous;
  });
  process.env.LEADFORM_TEST_PUBLISHER_URL = publisher.url;

  assert.equal((await requestFirstPublisher()).status, 409);
  publisher.setEmail(publisherEmail);
  const response = await requestFirstPublisher();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { email: publisherEmail });
});

function publisherEnvironment(t) {
  const originalEnv = process.env;
  process.env = {
    ...originalEnv,
    NEANDER_AUTH_FIRST_PUBLISHER_URL: publisherEndpoint,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_PUBLISHED_RUNTIME_URL: runtimeOrigin,
    NEANDER_AUTH_PROJECT_ID: 'demo-leadform-contract',
    NEANDER_AUTH_TENANT_ID: 'fixture-tenant',
    NEANDER_AUTH_API_KEY: 'leadform-fixture-key',
  };
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  delete process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  t.after(() => { process.env = originalEnv; });
}

function mockRuntimeModule(t, path, exports) {
  const require = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === path) {
      if (!exports) throw new Error('Fixture adapter unavailable');
      return exports;
    }
    return require.call(this, name);
  });
}

test('shared publisher lookup sends a tenant sign-in link only to the verified publisher', async (t) => {
  publisherEnvironment(t);
  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email: publisherEmail }));
  mockRuntimeModule(t, './publisher.cjs', { requestFirstPublisher });
  const identity = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const appOrigin = 'https://leadform.example.test';

  await sendPublisherLink('other@example.test', appOrigin);
  await assert.rejects(() => verifyPublisher('other@example.test', 'fixture-code'), { status: 403 });
  assert.equal(identity.mock.callCount(), 0);
  await sendPublisherLink(publisherEmail, appOrigin);
  assert.equal(requestFirstPublisher.mock.callCount(), 3);
  assert.equal(identity.mock.callCount(), 1);
  const [url, options] = identity.mock.calls[0].arguments;
  assert.equal(new URL(url).pathname, '/v1/accounts:sendOobCode');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(JSON.parse(options.body), {
    email: publisherEmail, requestType: 'EMAIL_SIGNIN', continueUrl: appOrigin + '/',
    canHandleCodeInApp: true, tenantId: 'fixture-tenant',
  });
});

test('published lookup fails closed for the wrong credential mode, endpoint or adapter', async (t) => {
  publisherEnvironment(t);
  const requestFirstPublisher = t.mock.fn(async () => new Response(null, { status: 409 }));
  mockRuntimeModule(t, './publisher.cjs', { requestFirstPublisher });
  const directFetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected direct request'));
  const lookup = () => sendPublisherLink(publisherEmail, 'https://leadform.example.test');

  delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  await assert.rejects(lookup, { status: 503 });
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'google-id-token';
  await assert.rejects(lookup, { status: 503 });
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'app-pass';
  for (const wrongEndpoint of [
    'http://127.0.0.1/cloud/auth/first-publisher',
    'https://other.example.test/cloud/auth/first-publisher',
    runtimeOrigin + '/cloud/auth/account-link',
  ]) {
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = wrongEndpoint;
    await assert.rejects(lookup, { status: 503 });
  }
  assert.equal(requestFirstPublisher.mock.callCount(), 0);
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = publisherEndpoint;
  await assert.rejects(lookup, { status: 409 });
  requestFirstPublisher.mock.mockImplementation(async () => Response.json({ email: '' }));
  await assert.rejects(lookup, { status: 503 });
  Module.prototype.require.mock.restore();
  mockRuntimeModule(t, './publisher.cjs');
  await assert.rejects(lookup, { status: 503 });
  assert.equal(directFetch.mock.callCount(), 0);
});

test('managed Preview setup uses the mounted owner helper and rejects a missing owner', async (t) => {
  publisherEnvironment(t);
  delete process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  const helper = '/runtime/preview.cjs';
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = helper;
  const requestPreviewOwner = t.mock.fn(async () => publisherEmail);
  mockRuntimeModule(t, helper, { requestPreviewOwner });
  const identity = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const lookup = () => sendPublisherLink(publisherEmail, 'https://leadform.example.test');
  await lookup();
  requestPreviewOwner.mock.mockImplementation(async () => null);
  await assert.rejects(lookup, { status: 403 });
  assert.equal(requestPreviewOwner.mock.callCount(), 2);
  assert.equal(identity.mock.callCount(), 1);
});
