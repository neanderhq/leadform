import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { Client } from 'pg';
import { seed } from '../.neander/seed.mjs';
import { verifyFirstUse } from './verify-first-use.mjs';
import { startAuthEmulator } from './test-native-auth.mjs';
import { startPublisherFixture } from './publisher-fixture.mjs';
import { hashOwnerPassword } from '../owner-auth.js';
import {
  startControlledAlertProvider, verifyCampaignAttribution, verifyFollowUpQueues, verifyInlineEmbed,
  verifyResponseAlerts, verifyResponseEstimates, verifyResponseFilters, verifyUnconfiguredAlerts,
} from './verify-features.mjs';

const exec = promisify(execFile);
const image = process.env.NEANDER_TEMPLATE_IMAGE;
const databaseUrl = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
const localNode = process.env.LEADFORM_VERIFY_LOCAL_NODE === '1';
const localEnvironment = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !key.startsWith('AWS_') && !['NEANDER_EMAIL_FROM', 'LEADFORM_ALERT_TO'].includes(key)));
assert.ok(image || localNode, 'The shared verifier must supply its built image');
assert.ok(databaseUrl, 'An explicitly disposable test database is required');
assert.equal(process.env.DATABASE_URL, databaseUrl);
const origin = new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN || 'http://127.0.0.1:8080');
assert.equal(origin.protocol, 'http:');
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname));
const name = `leadform-template-check-${randomUUID().slice(0, 12)}`;
const directory = await mkdtemp(join(tmpdir(), 'leadform-template-'));
const bundle = join(directory, 'neander_environment');
const publisherAdapter = join(directory, 'publisher.cjs');
const runtimeDatabase = new URL(databaseUrl);
if (!localNode && process.platform === 'darwin' && ['localhost', '127.0.0.1'].includes(runtimeDatabase.hostname)) runtimeDatabase.hostname = 'host.docker.internal';
const environment = { DATABASE_URL: runtimeDatabase.href, OWNER_PASSWORD: process.env.OWNER_PASSWORD, SESSION_SECRET: process.env.SESSION_SECRET, APP_ORIGIN: origin.origin };
assert.ok(environment.OWNER_PASSWORD && environment.SESSION_SECRET);
const writeRuntime = options => writeFile(bundle, Object.entries({
  ...environment, NEANDER_EMAIL_API_URL: 'https://unused-gateway.example.invalid', ...options,
}).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o644 });
await writeRuntime();
const db = new Client({ connectionString: databaseUrl });
let browser;
let connected = false;
let controlledProvider;
let publisher, auth;
async function ready() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try { if ((await fetch(`${origin.origin}/api/session`)).ok) return; } catch {}
    await delay(500);
  }
  throw new Error('Built image did not become ready within 60 seconds');
}
async function json(response, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}
const networking = process.platform === 'linux' ? ['--network', 'host', '--env', `PORT=${origin.port || 80}`] : ['--publish', `127.0.0.1:${origin.port || 80}:8080`];
let localProcess;
let launchEnvironment;
async function startRuntime(settings = {}, sdkEnvironment = {}) {
  launchEnvironment = [settings, sdkEnvironment];
  if (localNode) {
    localProcess = spawn(process.execPath, ['server.js'], {
      env: { ...localEnvironment, ...environment, ...settings, ...sdkEnvironment, NODE_ENV: 'production', PORT: origin.port || 80 },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  } else {
    await writeRuntime(settings);
    await exec('docker', [
      'run', '--detach', '--name', name, '--mount', `type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,
      ...(settings.NEANDER_AUTH_CREDENTIAL_MODE === 'app-pass'
        ? ['--mount', `type=bind,src=${publisherAdapter},dst=/run/secrets/publisher.cjs,readonly`] : []),
      ...networking, ...Object.entries(sdkEnvironment).flatMap(([key, value]) => ['--env', key + '=' + value]), image,
    ], { timeout: 60000 });
  }
  await ready();
}
async function stopRuntime() {
  if (localNode) {
    if (localProcess?.exitCode === null && localProcess?.signalCode === null) {
      const finished = once(localProcess, 'exit');
      localProcess.kill();
      await finished;
    }
    localProcess = undefined;
  } else {
    await exec('docker', ['rm', '--force', name]);
  }
}
async function restart() {
  await stopRuntime();
  await startRuntime(...launchEnvironment);
}

const stem = 'leadform_' + randomUUID().replaceAll('-', '').slice(0, 12);
const freshSchema = stem + '_fresh';
const legacySchema = stem + '_legacy';
const missingRecipientSchema = stem + '_legacy_missing_recipient';
const schemas = [freshSchema, legacySchema, missingRecipientSchema];
const providerHostname = !localNode && process.platform === 'darwin' ? 'host.docker.internal' : '127.0.0.1';
function schemaUrl(url, schema) {
  const scoped = new URL(url);
  scoped.searchParams.set('options', '-c search_path=' + schema);
  return scoped.href;
}

async function verifyLegacyUpgrade(schema, authorizedRecipient) {
  const legacyDb = new Client({ connectionString: schemaUrl(databaseUrl, schema) });
  const provider = await startControlledAlertProvider();
  await legacyDb.connect();
  try {
    for (const filename of ['001-initial.sql', '002-form-publication.sql', '003-response-alerts.sql']) {
      await legacyDb.query(await readFile(new URL('../db/schema/' + filename, import.meta.url), 'utf8'));
    }
    await legacyDb.query(`
      INSERT INTO forms (id,title,created_at,updated_at,published_snapshot,alerts_enabled)
      VALUES ('legacy-form','Legacy enquiries','2026-11-15','2026-11-16',
        '{"version":1,"title":"Legacy enquiries","questions":[{"id":"notes","title":"Notes","type":"short","required":true}]}',true);
      INSERT INTO responses (id,form_id,answers,submitted_at) VALUES
        ('old-accepted','legacy-form','{"notes":"Existing notes"}','2026-11-16'),
        ('old-queued','legacy-form','{}','2026-11-17'),
        ('old-uncertain','legacy-form','{}','2026-11-18');
      INSERT INTO response_alerts (response_id,payload,state,attempts,provider_id) VALUES
        ('old-accepted','{"to":["old@example.invalid"]}','accepted',1,'prior-receipt'),
        ('old-queued','{"to":["old@example.invalid"]}','queued',0,NULL),
        ('old-uncertain','{"to":["old@example.invalid"]}','sending',1,NULL);
    `);
    const existingArchiveId = '__archived_field_6e006f007400650073000000';
    const historicalAnswers = {
      notes: 'Fictional live notes',
      [existingArchiveId]: 'An existing answer',
      'notes\0': 'Fictional \0\ud800archived notes\udc00 🌿 \\u0000',
      'notes\ud800': 'A distinct archived answer',
    };
    const repairedAnswers = {
      notes: historicalAnswers.notes,
      [existingArchiveId]: historicalAnswers[existingArchiveId],
      [`${existingArchiveId}_1`]: 'Fictional archived notes 🌿 \\u0000',
      __archived_field_6e006f0074006500730000d8: 'A distinct archived answer',
    };
    await legacyDb.query(`
      INSERT INTO responses (id,form_id,answers,submitted_at)
      VALUES ('old-archive','legacy-form',$1,'2026-11-19')
    `, [JSON.stringify(historicalAnswers)]);
    const before = await legacyDb.query('SELECT id,title,published_snapshot FROM forms');
    const responsesBefore = await legacyDb.query('SELECT * FROM responses ORDER BY id');
    const migratedResponses = responsesBefore.rows.map(row => ({
      ...row, answers: row.id === 'old-archive' ? JSON.stringify(repairedAnswers) : row.answers,
      follow_up_queue: 'General', handled_at: null, campaign_attribution: null, estimate: null,
    }));
    await startRuntime({
      ...provider.config,
      DATABASE_URL: schemaUrl(runtimeDatabase, schema),
      ...(authorizedRecipient ? { LEADFORM_ALERT_TO: authorizedRecipient } : {}),
    }, provider.sdkEnvironment(providerHostname));
    assert.deepEqual((await legacyDb.query('SELECT id,title,published_snapshot FROM forms')).rows, before.rows);
    assert.deepEqual((await legacyDb.query('SELECT * FROM responses ORDER BY id')).rows, migratedResponses);
    const optIn = () => legacyDb.query('SELECT alerts_enabled,alerts_recipient_revision FROM forms');
    assert.deepEqual((await optIn()).rows, [{ alerts_enabled:true, alerts_recipient_revision:authorizedRecipient ? 1 : null }]);
    assert.deepEqual((await legacyDb.query('SELECT alert_recipient FROM leadform_workspace')).rows,
      authorizedRecipient ? [{ alert_recipient:authorizedRecipient }] : []);
    assert.deepEqual((await legacyDb.query('SELECT state,provider_id FROM response_alerts ORDER BY response_id')).rows, [
      { state:'accepted',provider_id:'prior-receipt' }, { state:'failed',provider_id:null }, { state:'unconfirmed',provider_id:null },
    ]);
    const [runningSettings, runningSdkEnvironment] = launchEnvironment;
    await stopRuntime();
    await startRuntime({ ...runningSettings, OWNER_PASSWORD: "" }, runningSdkEnvironment);
    const owner = await browser.newContext();
    try {
      const state = await json(await owner.request.get(origin.origin + '/api/session'));
      assert.equal(state.legacyOwner, true);
      await json(await owner.request.post(origin.origin + '/api/login', {
        headers: { origin: origin.origin, 'x-csrf-token': state.csrfToken },
        data: { username: 'admin', password: environment.OWNER_PASSWORD },
      }));
      const page = await owner.newPage();
      await page.goto(origin.origin + '/responses/legacy-form');
      const search = page.getByRole('searchbox', { name: 'Search answers' });
      await search.fill('Fictional live notes');
      await search.press('Enter');
      await expect(page.locator('#response-count')).toHaveText('1 matching response');
      await expect(page.getByRole('cell', { name: 'Fictional live notes', exact: true })).toBeVisible();
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export CSV' }).click();
      const csv = await readFile(await (await downloading).path(), 'utf8');
      assert.deepEqual(csv.split('\r\n'), ['\uFEFF"Submitted","Notes"', '"2026-11-19","Fictional live notes"']);
    } finally { await owner.close(); }
    assert.deepEqual((await optIn()).rows, [{ alerts_enabled:true, alerts_recipient_revision:authorizedRecipient ? 1 : null }]);
    const submit = notes => fetch(origin.origin + '/api/public/forms/legacy-form/submit', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, submissionId: randomUUID(), answers: { notes } }),
    });
    for (const notes of ['Fictional\0notes', 'Fictional\ud800notes', 'Fictional\udc00notes']) {
      const response = await submit(notes);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).questionId, 'notes');
    }
    assert.deepEqual((await legacyDb.query('SELECT * FROM responses ORDER BY id')).rows, migratedResponses);
    if (authorizedRecipient) provider.responses.push({ status:200, body:{ MessageId:'legacy-native-accepted' } });
    const response = await submit('Fictional submission after upgrade 🌿');
    assert.equal(response.status, 200);
    assert.equal((await legacyDb.query('SELECT count(*)::int AS count FROM responses')).rows[0].count, migratedResponses.length + 1);
    console.log('Legacy answer migration and field validation verified with owner search and filtered CSV export.');
    if (authorizedRecipient) {
      await expect.poll(() => provider.requests.length).toBe(1);
      assert.deepEqual(provider.requests[0].Destination.ToAddresses, [authorizedRecipient]);
      assert.ok(provider.requests[0].Content.Simple.Body.Text.Data.includes('/responses/legacy-form'));
      await expect.poll(async () =>
        (await legacyDb.query("SELECT state FROM response_alerts WHERE provider_id='legacy-native-accepted'")).rows[0]?.state).toBe('accepted');
      console.log('Legacy opted-in form kept its setting after restart and sent the first native alert to the same authorized fictional recipient.');
    } else {
      assert.equal((await legacyDb.query('SELECT count(*)::int AS count FROM response_alerts')).rows[0].count, 3);
      assert.equal(provider.requests.length, 0);
      console.log('Legacy opted-in form retained its pending setting without sending when recipient authorization was unavailable. A historical receipt did not authorize delivery.');
    }
  } finally {
    await stopRuntime().catch(() => {});
    await legacyDb.end();
    await provider.close();
  }
}

try {
  await db.connect(); connected = true;
  for (const schema of schemas) await db.query('CREATE SCHEMA ' + schema);
  await exec('npx', ['playwright', 'install', ...(process.platform === 'linux' && !localNode ? ['--with-deps'] : []), 'chromium'], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  browser = await chromium.launch();
  auth = await startAuthEmulator(providerHostname);
  publisher = await startPublisherFixture(providerHostname);
  const ownerEmail = 'leadform-publisher@example.test';
  publisher.setEmail(ownerEmail);
  Object.assign(process.env, auth.environment);
  const { FIREBASE_AUTH_EMULATOR_HOST, ...authBindings } = auth.runtimeEnvironment;
  const freshDatabaseUrl = new URL(schemaUrl(runtimeDatabase, freshSchema));
  freshDatabaseUrl.searchParams.set('application_name', freshSchema);
  const runtimeOrigin = 'https://published-runtime.example.test';
  if (!localNode) {
    await writeFile(publisherAdapter, `exports.requestFirstPublisher = () => fetch(${JSON.stringify(publisher.url)}, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    });\n`, { mode: 0o644 });
  }
  await startRuntime({
    DATABASE_URL: freshDatabaseUrl.href,
    ...authBindings,
    ...(localNode ? { NEANDER_AUTH_FIRST_PUBLISHER_URL: publisher.url } : {
      NEANDER_AUTH_FIRST_PUBLISHER_URL: runtimeOrigin + '/cloud/auth/first-publisher',
      NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    }),
  }, { FIREBASE_AUTH_EMULATOR_HOST, NEANDER_PUBLISHED_RUNTIME_URL: runtimeOrigin });
  await verifyFirstUse({ browser, origin:origin.origin, ownerEmail, ownerPassword:environment.OWNER_PASSWORD,
    restart, publisher, db, schema:freshSchema });
  await stopRuntime();
  await verifyLegacyUpgrade(legacySchema, 'old@example.invalid');
  await verifyLegacyUpgrade(missingRecipientSchema);
  const { initializeSchema } = await import('../db/schema.mjs');
  const { Pool } = await import('pg');
  const seedPool = new Pool({ connectionString: databaseUrl });
  try { await initializeSchema(seedPool); } finally { await seedPool.end(); }
  await db.query('INSERT INTO leadform_owner(id,password_hash) VALUES(1,$1) ON CONFLICT DO NOTHING',
    [await hashOwnerPassword(environment.OWNER_PASSWORD)]);
  await startRuntime();
  assert.equal((await db.query('SELECT count(*)::int AS count FROM forms')).rows[0].count, 3);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM responses')).rows[0].count, 5);
  assert.deepEqual(await seed(databaseUrl), { created: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'UTC', extraHTTPHeaders: { origin: origin.origin } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.setDefaultTimeout(15000);
  const anonymous = await browser.newContext({viewport: {width: 375, height: 812}});
  const ownerRequest = async (method, path, options = {}) => {
    const state = await json(await context.request.get(`${origin.origin}/api/session`));
    return context.request[method](`${origin.origin}${path}`, { ...options, headers: { 'x-csrf-token': state.csrfToken, ...options.headers } });
  };
  const anonymousState = await json(await anonymous.request.get(`${origin.origin}/api/session`));

  assert.equal((await anonymous.request.get(`${origin.origin}/api/forms`)).status(), 401);
  assert.equal((await anonymous.request.post(`${origin.origin}/api/login`, { headers: { origin: origin.origin, 'x-csrf-token': anonymousState.csrfToken }, data: { username: 'admin', password: 'leadform123' } })).status(), 401);
  await page.goto(origin.origin);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill(environment.OWNER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your forms' })).toBeVisible();
  await expect(page.locator('.form-card')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Project enquiry', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.NEANDER_TEMPLATE_SCREENSHOT) await page.screenshot({ path: process.env.NEANDER_TEMPLATE_SCREENSHOT, fullPage: true, animations: 'disabled' });
  await json(await ownerRequest('post', `/api/forms`, { headers: { origin: 'https://attacker.example' }, data: {} }), 403);
  await json(await ownerRequest('post', `/api/forms`, { headers: { origin: '' }, data: {} }), 403);
  await json(await context.request.post(`${origin.origin}/api/forms`, { data: {} }), 403);
  await json(await context.request.post(`${origin.origin}/api/forms`, { headers: { 'x-csrf-token': 'wrong-fixture-token' }, data: {} }), 403);
  const fixture = await json(await context.request.get(`${origin.origin}/api/forms/sample-project-enquiry`));
  await page.goto(`${origin.origin}/edit/${fixture.id}`);
  await expect(page.getByLabel('Form title')).toHaveValue('Project enquiry');
  await page.getByLabel('Logo image URL').fill('javascript:window.__xss=1');
  assert.equal(await page.locator('#logo-preview').getAttribute('src'), null);
  await page.getByLabel('Logo image URL').fill(fixture.design.logo);

  const titleInput = page.getByLabel('Form title');
  const saveButton = page.getByRole('button', { name: 'Save draft', exact: true });
  const formEndpoint = `**/api/forms/${fixture.id}`;
  let releaseSave;
  const allowSave = new Promise(resolve => { releaseSave = resolve; });
  await page.route(formEndpoint, async route => {
    if (route.request().method() === 'PUT') await allowSave;
    await route.continue();
  });
  await titleInput.fill('Project enquiry — first save');
  const firstSave = page.waitForRequest(request =>
    request.url().endsWith(`/api/forms/${fixture.id}`) && request.method() === 'PUT');
  await saveButton.click();
  await firstSave;
  await expect(saveButton).toBeDisabled();
  await titleInput.fill('Project enquiry — edited');
  releaseSave();
  await expect(page.locator('#save-state')).toHaveText('Unsaved changes');
  await expect(titleInput).toHaveValue('Project enquiry — edited');
  await page.unroute(formEndpoint);
  assert.equal((await json(await context.request.get(`${origin.origin}/api/forms/${fixture.id}`))).title, 'Project enquiry — first save');
  await saveButton.click();
  await expect(page.locator('#save-state')).toHaveText('Saved');

  const seededPublic = await json(await anonymous.request.get(`${origin.origin}/api/public/forms/${fixture.id}`));
  assert.equal(seededPublic.title, fixture.title, 'Draft saves must preserve the seeded public form');
  const temporary = await json(await ownerRequest('post', '/api/forms', {data: {title: 'Keyboard fixture'}}), 201);
  const temporaryApi = `${origin.origin}/api/public/forms/${temporary.id}`;
  const temporaryLink = `${origin.origin}/f/${temporary.id}`;
  assert.equal((await anonymous.request.get(temporaryApi)).status(), 404);
  assert.equal((await anonymous.request.post(`${origin.origin}/api/forms/${temporary.id}/publish`, {data: {version: temporary.draft_version}})).status(), 401);
  await json(await ownerRequest('post', `/api/forms/${temporary.id}/publish`, {data: {version: temporary.draft_version}}), 400);
  await page.goto(`${origin.origin}/edit/${temporary.id}`);
  const addQuestion = page.locator('#add-question');
  await addQuestion.press('Enter');
  const firstQuestion = page.getByLabel('Question 1 text');
  await expect(firstQuestion).toBeFocused();
  await firstQuestion.fill('First');
  await addQuestion.press('Enter');
  const secondQuestion = page.getByLabel('Question 2 text');
  await expect(secondQuestion).toBeFocused();
  await secondQuestion.fill('Second');
  await page.getByRole('button', {name: 'Move question up'}).last().press('Enter');
  await expect(firstQuestion).toHaveValue('Second');
  await expect(page.getByRole('button', {name: 'Move question down'}).first()).toBeFocused();
  await expect(page.getByRole('button', {name: 'Publish', exact: true})).toBeDisabled();
  await expect(page.getByRole('button', {name: 'Copy link'})).toBeDisabled();
  await saveButton.click();
  await expect(page.locator('#save-state')).toHaveText('Saved');
  await page.reload();
  await expect(firstQuestion).toHaveValue('Second');
  await expect(page.locator('#publication-state')).toHaveText('Draft only');
  assert.equal((await anonymous.request.get(temporaryApi)).status(), 404);

  await page.getByRole('button', {name: 'Publish', exact: true}).click();
  await expect(page.locator('#publication-state')).toHaveText('Published');
  await expect(page.getByRole('button', {name: 'Copy link'})).toBeEnabled();
  const firstPublication = await json(await anonymous.request.get(temporaryApi));
  const respondent = await anonymous.newPage();
  respondent.on('pageerror', error => pageErrors.push(error.message));
  await respondent.goto(temporaryLink);
  await expect(respondent.getByRole('heading', {name: 'Keyboard fixture', exact: true})).toBeVisible();

  await titleInput.fill('Updated draft');
  await firstQuestion.fill('Updated question');
  await saveButton.click();
  await expect(page.locator('#save-state')).toHaveText('Saved');
  await page.reload();
  await expect(titleInput).toHaveValue('Updated draft');
  await expect(page.locator('#publication-state')).toHaveText('Published · Draft changes');
  assert.deepEqual(await json(await anonymous.request.get(temporaryApi)), firstPublication);
  await respondent.getByRole('textbox', {name: 'Second', exact: true}).fill('A live response while the draft is saved');
  await respondent.locator('#next').click();
  await respondent.getByRole('button', {name: 'Submit', exact: true}).click();
  await expect(respondent.getByRole('heading', {name: 'Thank you'})).toBeVisible();
  const oldResults = await json(await ownerRequest('get', `/api/forms/${temporary.id}/responses`));
  assert.equal(oldResults.questions[0].title, 'Second');
  assert.equal(oldResults.responses[0].answers[firstPublication.questions[0].id], 'A live response while the draft is saved');
  await json(await ownerRequest('post', `/api/forms/${temporary.id}/publish`, {data: {version: firstPublication.version}}), 409);

  await page.getByRole('button', {name: 'Publish changes'}).click();
  await expect(page.locator('#publication-state')).toHaveText('Published');
  await respondent.reload();
  await expect(respondent.getByRole('heading', {name: 'Updated draft', exact: true})).toBeVisible();
  await expect(respondent.getByRole('textbox', {name: 'Updated question', exact: true})).toBeVisible();
  assert.equal(respondent.url(), temporaryLink);
  assert.equal((await anonymous.request.post(temporaryApi + '/submit', {
    data: {version: firstPublication.version, answers: {}}
  })).status(), 409, 'Stale respondent versions must be rejected');
  const newResults = await json(await ownerRequest('get', `/api/forms/${temporary.id}/responses`));
  assert.equal(newResults.questions[0].title, 'Updated question');
  assert.deepEqual(newResults.responses, oldResults.responses, 'Publishing preserves stored responses');
  await json(await ownerRequest('delete', `/api/forms/${temporary.id}`));

  await respondent.goto(`${origin.origin}/f/${fixture.id}`);
  await respondent.getByLabel('What is your name?').fill('Casey Template');
  await respondent.locator('#next').click();
  await respondent.getByLabel('Your email address').fill('casey.template@example.invalid');
  await respondent.locator('#next').click();
  await expect(respondent.getByRole('button', { name: 'Website' })).toBeFocused();
  await respondent.locator('#next').press('Enter');
  await expect(respondent.getByRole('alert')).toHaveText('This question is required');
  await expect(respondent.getByRole('button', { name: 'Website' })).toBeFocused();
  const exploring = respondent.getByRole('button', { name: 'Just exploring' });
  await exploring.press('Enter');
  await expect(exploring).toHaveAttribute('aria-pressed', 'true');
  await respondent.locator('#next').press('Enter');
  const notes = respondent.getByLabel('Anything else we should know?');
  await expect(notes).toBeFocused();
  await expect(respondent.getByText('What is your budget?', { exact: true })).toHaveCount(0);
  await respondent.locator('#back').press('Enter');
  await expect(exploring).toBeFocused();
  await respondent.locator('#next').press('Enter');
  await notes.fill('A fictional browser submission.');
  const submitEndpoint = `**/api/public/forms/${fixture.id}/submit`;
  let submitCount = 0;
  await respondent.route(submitEndpoint, async route => {
    submitCount++;
    await delay(250);
    await route.continue();
  });
  await respondent.getByRole('button', { name: 'Submit' }).evaluate(button => {
    button.click();
    button.click();
  });
  await expect(respondent.getByRole('button', { name: 'Submitting…' })).toBeDisabled();
  await expect(respondent.getByRole('heading', { name: 'Thank you' })).toBeFocused();
  await respondent.unroute(submitEndpoint);
  assert.equal(submitCount, 1, 'Repeated activation should submit once');
  assert.equal(await respondent.evaluate(() => document.documentElement.scrollWidth), 375);
  await json(await anonymous.request.post(`${origin.origin}/api/public/forms/${fixture.id}/submit`, { data: { answers: { name: 'Invalid', email: 'not-an-email', service: 'Website' } } }), 400);
  const responses = await json(await context.request.get(`${origin.origin}/api/forms/${fixture.id}/responses`));
  assert.equal(responses.responses.length, 3);
  const added = responses.responses.find(response => response.answers.email === 'casey.template@example.invalid');
  assert.ok(added);
  assert.equal(added.answers.budget, undefined, 'Skipped branching answers must not be recorded');
  await page.goto(`${origin.origin}/responses/${fixture.id}`);
  await expect(page.getByText('casey.template@example.invalid', { exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  const csv = await readFile(await download.path(), 'utf8');
  assert.ok(csv.includes('casey.template@example.invalid') && csv.includes('Alex Rivera'));

  await verifyResponseFilters({ db, ownerRequest, anonymous, origin: origin.origin, page });
  await verifyFollowUpQueues({ db, ownerRequest, anonymous, origin: origin.origin, page });
  await verifyInlineEmbed({ ownerRequest, anonymous, origin: origin.origin, page });
  await verifyUnconfiguredAlerts({ db, ownerRequest, origin: origin.origin, page });

  const deletedForm = (await db.query('SELECT * FROM forms WHERE id=$1', ['sample-event-registration'])).rows[0];
  const deletedResponses = (await db.query('SELECT * FROM responses WHERE form_id=$1', [deletedForm.id])).rows;
  await json(await ownerRequest('delete', `/api/forms/${deletedForm.id}`));
  assert.deepEqual(await Promise.all([seed(databaseUrl), seed(databaseUrl)]), [{ created: false }, { created: false }]);
  assert.equal((await context.request.get(`${origin.origin}/api/forms/${deletedForm.id}`)).status(), 404);
  assert.equal((await json(await context.request.get(`${origin.origin}/api/forms/${fixture.id}`))).title, 'Project enquiry — edited');
  await restart();
  assert.equal((await json(await context.request.get(`${origin.origin}/api/session`))).owner, true, 'Owner session must survive restart');
  assert.equal((await json(await context.request.get(`${origin.origin}/api/forms/${fixture.id}`))).title, 'Project enquiry — edited');
  assert.equal((await json(await context.request.get(`${origin.origin}/api/forms/${fixture.id}/responses`))).responses.length, 3);
  // Exercise campaign attribution with the fresh API budget from the restart above.
  await verifyCampaignAttribution({ ownerRequest, anonymous, origin: origin.origin, page, respondent });
  await verifyResponseEstimates({ ownerRequest, origin: origin.origin, page, respondent });
  // Persisted editor content must remain inert in both owner and public views.
  const hostileId = 'q"/><img src=x onerror="window.__xss=1">';
  const hostileForm = await json(await ownerRequest('post', `/api/forms`, { data: { title: '<img src=x onerror="window.__xss=1">' } }), 201);
  const hostileQuestions = [{ id: hostileId, type: 'short', title: '<svg onload="window.__xss=1">', required: false }];
  const savedFixture = await json(await ownerRequest('put', `/api/forms/${hostileForm.id}`, { data: { ...hostileForm, questions: hostileQuestions } }));
  await json(await ownerRequest('post', `/api/forms/${hostileForm.id}/publish`, {data: {version: savedFixture.draft_version}}));
  await page.goto(`${origin.origin}/edit/${hostileForm.id}`);
  await expect(page.locator('[data-question]')).toHaveCount(1);
  assert.equal(await page.locator('[data-question]').getAttribute('data-question'), hostileId);
  await respondent.goto(`${origin.origin}/f/${hostileForm.id}`);
  await expect(respondent.getByRole('heading', { name: hostileQuestions[0].title, exact: true })).toBeVisible();
  for (const view of [page, respondent]) {
    assert.equal(await view.evaluate(() => window.__xss), undefined);
    assert.equal(await view.locator('img[onerror],svg[onload]').count(), 0);
  }
  await json(await ownerRequest('delete', `/api/forms/${hostileForm.id}`));
  // Failed password attempts are bounded; a different Origin never reaches login.
  assert.equal((await anonymous.request.post(`${origin.origin}/api/login`, { headers: { origin: 'https://attacker.example' }, data: {} })).status(), 403);
  let limited = false;
  for (let attempt = 0; attempt < 11; attempt++) {
    const response = await anonymous.request.post(`${origin.origin}/api/login`, { headers: { origin: origin.origin, 'x-csrf-token': anonymousState.csrfToken }, data: { username: 'admin', password: 'incorrect-fixture-password' } });
    if (response.status() === 429) { limited = true; break; }
    assert.equal(response.status(), 401);
  }
  assert.equal(limited, true, 'Password guessing must be rate limited');
  assert.deepEqual(pageErrors, []);
  await json(await ownerRequest('post', `/api/logout`));
  assert.equal((await context.request.get(`${origin.origin}/api/forms`)).status(), 401);

  // Restore only this verification's mutations to allow a repeated run on its fixture.
  await db.query('UPDATE forms SET title=$1,updated_at=$2,draft_version=$3 WHERE id=$4', [fixture.title, fixture.updated_at, fixture.draft_version, fixture.id]);
  await db.query('DELETE FROM responses WHERE id=$1', [added.id]);
  await db.query('INSERT INTO forms (id,title,description,questions,design,created_at,updated_at,draft_version,published_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [deletedForm.id, deletedForm.title, deletedForm.description, deletedForm.questions, deletedForm.design, deletedForm.created_at, deletedForm.updated_at, deletedForm.draft_version, deletedForm.published_snapshot]);
  for (const row of deletedResponses) await db.query('INSERT INTO responses (id,form_id,answers,submitted_at) VALUES ($1,$2,$3,$4)', [row.id, row.form_id, row.answers, row.submitted_at]);
  await stopRuntime();
  controlledProvider = await startControlledAlertProvider();
  await startRuntime(controlledProvider.config, controlledProvider.sdkEnvironment(providerHostname));
  const previousWorkspace = (await db.query('SELECT * FROM leadform_workspace WHERE id=1')).rows[0];
  try {
    await verifyResponseAlerts({
      page, ownerRequest, anonymous, db, origin:origin.origin, provider:controlledProvider, ownerPassword:environment.OWNER_PASSWORD, restart,
    });
  } finally {
    if (previousWorkspace) {
      await db.query('UPDATE leadform_workspace SET name=$1,alert_recipient=$2,recipient_revision=$3 WHERE id=1',
        [previousWorkspace.name, previousWorkspace.alert_recipient, previousWorkspace.recipient_revision]);
    } else {
      await db.query('DELETE FROM leadform_workspace WHERE id=1');
    }
  }
  assert.deepEqual(pageErrors, []);
  console.log((localNode ? 'Local production-process' : 'Built-image') + ' verification passed: workspace setup, owner login, seeded editor, private drafts, publication, public submission, follow-up queues, responses/CSV and restart persistence.');
} catch (error) {
  if (!localNode) {
    const logs = await exec('docker', ['logs', '--tail', '80', name]).catch(() => ({ stdout: '', stderr: '' }));
    console.error(logs.stdout, logs.stderr);
  }
  throw error;
} finally {
  if (browser) await browser.close();
  await stopRuntime().catch(() => {});
  await publisher?.close();
  await auth?.close();
  if (connected) {
    for (const schema of schemas) await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await db.end();
  }
  if (controlledProvider) await controlledProvider.close();
  await rm(directory, { recursive: true, force: true });
}
