import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';

export function writePublisherAdapter(path) {
  return writeFile(path, `
exports.requestFirstPublisher = () => fetch(process.env.LEADFORM_TEST_PUBLISHER_URL, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
});
`, { mode: 0o644 });
}

export async function startPublisherFixture(hostname = '127.0.0.1') {
  let email = '';
  let heldResponses;
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/cloud/auth/first-publisher') {
      response.writeHead(404).end();
      return;
    }
    const send = () => response.writeHead(email ? 200 : 409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ email }));
    if (heldResponses) heldResponses.push(send);
    else send();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://${hostname}:${server.address().port}/cloud/auth/first-publisher`,
    setEmail: (value) => { email = value; },
    holdResponses() {
      assert.equal(heldResponses, undefined);
      const pending = [];
      heldResponses = pending;
      return {
        get pending() { return pending.length; },
        release() {
          heldResponses = undefined;
          for (const send of pending) send();
        },
      };
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function readPublisherLink(email) {
  const [host, project, tenant] = ['FIREBASE_AUTH_EMULATOR_HOST', 'NEANDER_AUTH_PROJECT_ID', 'NEANDER_AUTH_TENANT_ID']
    .map((key) => process.env[key]);
  assert.match(host ?? '', /^127\.0\.0\.1:\d+$/);
  assert.match(project ?? '', /^demo-leadform-/);
  assert.ok(tenant);
  const response = await fetch(`http://${host}/emulator/v1/projects/${project}/tenants/${tenant}/oobCodes`);
  assert.ok(response.ok);
  const { oobCodes } = await response.json();
  return oobCodes.findLast((link) => link.email === email && link.requestType === 'EMAIL_SIGNIN');
}
