import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const password = `Leadform-${randomUUID()}`;
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the verified disposable publisher’s inbox');

let cookie;
let csrfToken;
async function app(path, expected = 200, method = 'GET', body, anonymous = false) {
  const headers = { Origin: origin.origin };
  if (!anonymous && cookie) headers.Cookie = cookie;
  if (!anonymous && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin), {
    headers, method, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  const session = response.headers.getSetCookie().find(value => value.startsWith('leadform.sid='));
  if (!anonymous && session) cookie = session.split(';', 1)[0];
  return response;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);
await app('/api/forms', 401);
({ csrfToken } = await (await app('/api/session')).json());
const seen = new Set((await mailbox('/messages'))['hydra:member'].map(message => message.id));
await app('/api/owner/setup-link', 200, 'POST', { email: inbox });
const deadline = Date.now() + 150_000;
let code;
while (!code && Date.now() < deadline) {
  for (const listed of (await mailbox('/messages'))['hydra:member']) {
    if (seen.has(listed.id)) continue;
    const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
    seen.add(listed.id);
    if (!message.to.some(item => item.address === inbox)) continue;
    for (const raw of message.text?.match(/https:\/\/[^\s<>]+/g) || []) {
      const url = URL.parse(raw);
      const link = url && URL.parse(url.searchParams.get('link') ?? raw);
      const next = link && URL.parse(link.searchParams.get('continueUrl') ?? '');
      if (next?.origin !== origin.origin || next.pathname !== '/') continue;
      code = link.searchParams.get('oobCode');
      if (code) break;
    }
    if (code) break;
  }
  if (!code) await pause(3_000);
}
assert.ok(code, 'The verified publisher receives the staging sign-in link');
await app('/api/owner/setup', 200, 'POST', { email: inbox, password, code });
({ csrfToken } = await (await app('/api/session')).json());
await app('/api/logout', 200, 'POST', {});
({ csrfToken } = await (await app('/api/session')).json());
await app('/api/login', 200, 'POST', { username: inbox, password });
const session = await (await app('/api/session')).json();
assert.equal(session.owner, true);
csrfToken = session.csrfToken;

let formId;
let responseId;
let messageId;
try {
  const workspace = await (await app('/api/workspace', 200, 'PUT', {
    name: 'Fictional staging workspace', alertRecipient: inbox,
  })).json();
  assert.equal(workspace.emailAvailable, true);
  assert.equal(workspace.alertRecipient === inbox, true);

  const title = `Fictional intake ${randomUUID()}`;
  const form = await (await app('/api/forms', 201, 'POST', { title })).json();
  formId = form.id;
  assert.ok(formId);
  const path = `/api/forms/${formId}`;
  const draft = await (await app(path, 200, 'PUT', {
    title, design: form.design,
    questions: [{ id: 'name', title: 'Project name', type: 'short', required: true }],
  })).json();
  await app(`${path}/publish`, 200, 'POST', { version: draft.draft_version });
  await app(`${path}/alerts`, 200, 'PUT', { enabled: true });

  const publicPath = `/api/public/forms/${formId}`;
  const published = await (await app(publicPath, 200, 'GET', undefined, true)).json();
  assert.equal(published.title, title);
  const answers = { name: `Fictional project ${randomUUID()}` };
  await app(`${publicPath}/submit`, 200, 'POST', { version: published.version, answers }, true);
  const responses = await (await app(`${path}/responses`)).json();
  assert.equal(responses.responses.length, 1);
  assert.deepEqual(responses.responses[0].answers, answers);
  responseId = responses.responses[0].id;
  assert.ok(responseId);

  const inspected = new Set();
  let accepted = 0;
  const deadline = Date.now() + 150_000;
  while ((!messageId || accepted !== 1) && Date.now() < deadline) {
    const status = await (await app(`${path}/alerts`)).json();
    assert.equal(status.enabled && status.configured, true, 'Response alerts stay enabled and configured');
    assert.equal(status.failed, 0, 'The app marked the response alert as failed');
    assert.equal(status.unconfirmed, 0, 'The response alert send was not confirmed');
    accepted = status.accepted;
    for (const summary of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(summary.id) || summary.subject !== 'New Leadform response') continue;
      const message = await mailbox(`/messages/${encodeURIComponent(summary.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (content.includes(`${origin.origin}/responses/${formId}`) && message.to.some(item => item.address === inbox)) {
        messageId = message.id;
        break;
      }
      inspected.add(summary.id);
    }
    if (!messageId || accepted !== 1) await pause(3_000);
  }
  assert.equal(accepted, 1, 'The app records a provider-accepted response alert');
  assert.ok(messageId, 'Leadform delivers an alert for the submitted form');
} finally {
  try {
    if (formId) await app(`/api/forms/${formId}`, 200, 'DELETE');
  } finally {
    await app('/api/logout', 200, 'POST', {});
  }
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: 'owner:verified-publisher' },
  database: { status: 'passed', reference: `response:${responseId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
}));
