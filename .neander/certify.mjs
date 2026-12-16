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
  const questions = [{
    id: 'topic', title: 'Enquiry topic', type: 'multiple', required: true,
    options: ['Website', 'Workshop', 'Other'], defaultNext: '',
  }, { id: 'name', title: 'Project name', type: 'short', required: true }];
  const routing = {
    defaultQueue: 'General enquiries',
    rules: [
      { questionId: 'topic', choice: 'Website', queue: 'Web projects' },
      { questionId: 'topic', choice: 'Workshop', queue: 'Workshop bookings' },
    ],
  };
  const saveDraft = async (follow_up_routing, capture_campaign) => (await app(path, 200, 'PUT', {
    title, design: form.design,
    questions, follow_up_routing, capture_campaign,
  })).json();
  const draft = await saveDraft(routing, true);
  await app(`${path}/publish`, 200, 'POST', { version: draft.draft_version });
  await app(`${path}/alerts`, 200, 'PUT', { enabled: true });

  const changed = await saveDraft({
    ...routing,
    rules: [{ ...routing.rules[0], queue: 'Web consultations' }, routing.rules[1]],
  }, false);
  const publicPath = `/api/public/forms/${formId}`;
  const readPublic = async () => (await app(publicPath, 200, 'GET', undefined, true)).json();
  const published = await readPublic();
  assert.equal(published.title, title);
  assert.equal(published.version, draft.draft_version, 'Saving draft routing keeps the previous publication live');
  assert.equal(Object.hasOwn(published, 'follow_up_routing'), false, 'Public forms omit queue names and routing rules');
  assert.equal(published.capture_campaign, true, 'A saved draft leaves the live opt-in enabled');
  const makeSubmission = (topic, version = published.version) => ({
    version, submissionId: randomUUID(),
    answers: { topic, name: `Fictional project ${randomUUID()}` },
  });
  const submit = data => app(`${publicPath}/submit`, 200, 'POST', data, true);
  const query = async (queue, filters = {}) => (await app(`${path}/responses/query`, 200, 'POST', { queue, ...filters })).json();
  const enquiries = [
    ['Web projects', makeSubmission('Website')],
    ['Workshop bookings', makeSubmission('Workshop')],
    ['General enquiries', makeSubmission('Other')],
  ];
  enquiries[0][1].campaign = { utm_source: 'Newsletter', utm_campaign: 'Spring', unlisted: 'Ignored' };
  enquiries[1][1].campaign = { utm_source: 'Partner', utm_campaign: '<b>Referral</b>', utm_content: 'x'.repeat(201) };
  for (const [, submission] of enquiries) await submit(submission);
  await submit({ ...enquiries[0][1], campaign: { utm_source: 'Changed on retry' } });
  assert.equal((await query('')).total, 3, 'Replay adds no response');
  for (const [queue, submission] of enquiries) {
    const result = await query(queue);
    assert.equal(result.total, 1, `Exactly one response in ${queue}`);
    assert.equal(result.responses[0].queue, queue);
    assert.deepEqual(result.responses[0].answers, submission.answers);
  }
  const [original] = (await query('Web projects')).responses;
  assert.deepEqual(original.campaign, { utm_source: 'Newsletter', utm_campaign: 'Spring' });
  assert.deepEqual((await query('Workshop bookings')).responses[0].campaign, { utm_source: 'Partner', utm_campaign: '<b>Referral</b>' });
  assert.deepEqual((await query('General enquiries')).responses[0].campaign, {});
  assert.deepEqual((await query('', { source: 'Newsletter', exportAll: true })).responses, [original]);
  assert.equal((await query('', { source: 'Changed on retry' })).total, 0);
  assert.equal(Object.hasOwn(await readPublic(), 'campaign'), false, 'Public forms omit saved campaign values');
  responseId = original.id;
  assert.equal(original.handledAt, null);
  const handle = `${path}/responses/${responseId}/handled`;
  await app(path, 401, 'GET', undefined, true);
  await app(`${path}/responses`, 401, 'GET', undefined, true);
  await app(`${path}/responses/query`, 401, 'POST', { queue: 'Web projects' }, true);
  await app(handle, 401, 'PUT', undefined, true);
  const handled = await (await app(handle, 200, 'PUT')).json();
  assert.ok(handled.handledAt);
  assert.deepEqual(await (await app(handle, 200, 'PUT')).json(), handled, 'Handling is idempotent');
  assert.equal((await query('Web projects')).responses[0].handledAt, handled.handledAt, 'Reopening Results preserves handling');

  await app(`${path}/publish`, 200, 'POST', { version: changed.draft_version });
  const afterPublish = await readPublic();
  assert.equal(afterPublish.version, changed.draft_version);
  assert.equal(afterPublish.capture_campaign, false);
  const newEnquiry = makeSubmission('Website', afterPublish.version);
  newEnquiry.campaign = { utm_source: 'Ignored after opt-out' };
  await submit(newEnquiry);
  const historical = await query('Web projects');
  assert.equal(historical.total, 1, 'The old queue remains filterable after republishing');
  assert.deepEqual(historical.responses[0], { ...original, ...handled });
  const newQueue = await query('Web consultations');
  assert.equal(newQueue.total, 1);
  assert.deepEqual(newQueue.responses[0].answers, newEnquiry.answers);
  assert.deepEqual(newQueue.responses[0].campaign, {});
  assert.deepEqual((await query('', { source: 'Newsletter' })).responses, [{ ...original, ...handled }]);
  assert.equal((await query('')).total, 4);

  const inspected = new Set();
  const delivered = new Set();
  const expectedAlerts = 4;
  let accepted = 0;
  const deadline = Date.now() + 150_000;
  while ((delivered.size < expectedAlerts || accepted !== expectedAlerts) && Date.now() < deadline) {
    const status = await (await app(`${path}/alerts`)).json();
    assert.equal(status.enabled && status.configured, true, 'Response alerts stay enabled and configured');
    assert.equal(status.failed, 0, 'The app marked the response alert as failed');
    assert.equal(status.unconfirmed, 0, 'The response alert send was not confirmed');
    accepted = status.accepted;
    assert.equal(status.queued + accepted <= expectedAlerts, true, 'Replay adds no alert');
    for (const summary of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(summary.id) || summary.subject !== 'New Leadform response') continue;
      const message = await mailbox(`/messages/${encodeURIComponent(summary.id)}`);
      inspected.add(summary.id);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (content.includes(`${origin.origin}/responses/${formId}`) && message.to.some(item => item.address === inbox)) {
        messageId = message.id;
        delivered.add(message.id);
      }
    }
    if (delivered.size < expectedAlerts || accepted !== expectedAlerts) await pause(3_000);
  }
  assert.equal(accepted, expectedAlerts, 'One provider-accepted response alert per saved response');
  assert.equal(delivered.size, expectedAlerts, 'Each alert reaches the same inbox with the private Results link');
  console.log('Follow-up queues verified: two choice routes, default, draft isolation, historical route, persisted handling, replay, and anonymous denial.');
  console.log('Campaign attribution API verified: allowlist, value bounds, source-filtered export data, replay and published opt-out.');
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
