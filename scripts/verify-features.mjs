import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { applyResponseFilters, openEmailAlerts, openEmbedDialog } from './browser-journeys.mjs';

export const fixtureClientIpHeader = 'x-leadform-fixture-client-ip';

async function capture(page, name) {
  const directory = process.env.LEADFORM_TEST_CAPTURE_DIR;
  if (directory) await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' });
}

async function createPublished(ownerRequest, title, questions) {
  const form = await (await ownerRequest('post', '/api/forms', { data: { title } })).json();
  const draft = await ownerRequest('put', `/api/forms/${form.id}`, { data: { ...form, questions } });
  assert.equal(draft.status(), 200, 'Save the published form fixture');
  const saved = await draft.json();
  const publication = await ownerRequest('post', `/api/forms/${form.id}/publish`, { data: { version: saved.draft_version } });
  assert.ok(publication.ok());
  return publication.json();
}

export async function verifyResponseEstimates({ ownerRequest, origin, page, respondent }) {
  const form = await createPublished(ownerRequest, 'Fictional quote', [
    { id: 'plan', title: 'Plan', type: 'multiple', required: true,
      options: ['Standard', 'Premium'], rules: { Standard: 'quantity' }, defaultNext: '' },
    { id: 'delivery', title: 'Include delivery?', type: 'yesno', required: true, defaultNext: '' },
    { id: 'quantity', title: 'Quantity', type: 'number', required: true },
  ]);
  const path = `/api/forms/${form.id}`;
  const button = (view, name) => view.getByRole('button', { name, exact: true });
  try {
    await page.goto(`${origin}/edit/${form.id}`);
    await page.getByLabel('Show an estimated range after submission').check();
    await page.getByLabel('Quantity question').selectOption('quantity');
    await page.getByLabel('Rate by answer').selectOption('plan');
    await page.getByLabel('Estimate units').fill('credits');
    await page.getByLabel('Assumptions').fill('Fictional rates per unit');
    for (const [plan, low, high] of [['Standard', '2', '3'], ['Premium', '4', '5']]) {
      const rates = page.getByRole('group', { name: plan, exact: true });
      await rates.getByLabel('Low rate per unit').fill(low);
      await rates.getByLabel('High rate per unit').fill(high);
    }
    await button(page, 'Save draft').click();
    await expect(page.locator('#save-state')).toHaveText('Saved');
    await page.reload();
    await expect(page.getByRole('group', { name: 'Premium', exact: true }).getByLabel('High rate per unit')).toHaveValue('5');
    await button(page, 'Publish changes').click();
    await expect(page.locator('#save-state')).toHaveText('Published');

    const openPremium = async () => {
      await respondent.goto(`${origin}/f/${form.id}`);
      await button(respondent, 'Premium').click();
      await button(respondent, 'Next').click();
      await button(respondent, 'Yes').click();
      await button(respondent, 'Next').click();
    };
    const finish = async range => {
      await respondent.getByLabel('Quantity').fill('100');
      await button(respondent, 'Submit').click();
      await expect(respondent.getByText(range, { exact: true })).toBeVisible();
      await expect(respondent.getByText('Fictional rates per unit', { exact: true })).toBeVisible();
    };
    await openPremium();
    await finish('400–500 credits');
    await openPremium();
    await button(respondent, 'Back').click();
    await button(respondent, 'Back').click();
    await button(respondent, 'Standard').click();
    await button(respondent, 'Next').click();
    await finish('200–300 credits');

    await page.goto(`${origin}/responses/${form.id}`);
    const rows = page.locator('.responses-table tbody tr');
    await expect(rows).toHaveCount(2);
    for (const [plan, range] of [['Standard', '200–300 credits'], ['Premium', '400–500 credits']]) {
      const row = rows.filter({ hasText: plan });
      await expect(row.getByText(range, { exact: true })).toBeVisible();
      await expect(row.getByText('Fictional rates per unit', { exact: true })).toBeVisible();
    }
    const saved = await (await ownerRequest('post', `${path}/responses/query`, { data: {} })).json();
    assert.deepEqual(saved.responses.find(response => response.answers.plan === 'Standard').answers, {
      plan: 'Standard', quantity: '100',
    });

    const [plan, ...remainingQuestions] = form.questions;
    const fixedRule = {
      quantityId: 'quantity', choiceId: '', unit: 'credits', assumptions: 'Fictional rates per unit',
      rates: [{ choice: '', low: 6, high: 7 }],
    };
    const fixedDraft = await ownerRequest('put', path, { data: {
      ...form, questions: [{ ...plan, rules: { ...plan.rules, Premium: 'end' } }, ...remainingQuestions],
      estimate_rule: fixedRule,
    } });
    assert.equal(fixedDraft.status(), 200, 'Save the fixed-rate fixture');
    const fixedPublication = await ownerRequest('post', `${path}/publish`, {
      data: { version: (await fixedDraft.json()).draft_version },
    });
    assert.equal(fixedPublication.status(), 200, 'Publish the fixed-rate fixture');

    const openQuantity = async () => {
      await respondent.goto(`${origin}/f/${form.id}`);
      await button(respondent, 'Standard').click();
      await button(respondent, 'Next').click();
    };
    await openQuantity();
    await finish('600–700 credits');
    await page.reload();
    await expect(rows.getByText('600–700 credits', { exact: true })).toBeVisible();

    await openQuantity();
    await respondent.getByLabel('Quantity').fill('100');
    await button(respondent, 'Back').click();
    await button(respondent, 'Premium').click();
    await button(respondent, 'Submit').click();
    await expect(respondent.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
    await expect(respondent.getByText('Your response has been submitted.', { exact: true })).toBeVisible();
    await expect(respondent.getByText('Estimated range', { exact: true })).toHaveCount(0);

    const result = await ownerRequest('post', `${path}/responses/query`, { data: {} });
    assert.equal(result.status(), 200);
    const { responses, total } = await result.json();
    assert.equal(total, 4);
    const withoutEstimate = responses.filter(response => !Object.hasOwn(response, 'estimate'));
    assert.equal(withoutEstimate.length, 1);
    assert.deepEqual(withoutEstimate[0].answers, { plan: 'Premium' });
    console.log('Response estimates verified in Chromium: owner configuration, choice and fixed rates, skipped quantity after Back, and persisted owner results.');
  } finally {
    await ownerRequest('delete', path);
  }
}

export async function verifyFollowUpQueues({ db, ownerRequest, anonymous, origin, page }) {
  const form = await (await ownerRequest('post', '/api/forms', { data: { title: 'Fictional follow-up' } })).json();
  const path = `/api/forms/${form.id}`;
  const publicPath = `${origin}/api/public/forms/${form.id}`;
  const questions = [
    { id: 'topic', title: 'Topic', type: 'multiple', required: true,
      options: ['Web', 'Event', 'Other'], rules: { Other: 'end' }, defaultNext: '' },
    { id: 'call', title: 'Request a call?', type: 'yesno', required: true, defaultNext: '' },
  ];
  const saveDraft = data => ownerRequest('put', path, { data: { ...form, questions, ...data } });
  const query = async data => (await ownerRequest('post', `${path}/responses/query`, { data })).json();
  const editor = `${origin}/edit/${form.id}`;
  const results = `${origin}/responses/${form.id}`;
  const responseRows = page.locator('.responses-table tbody tr');
  try {
    const initialDraft = await saveDraft({});
    assert.equal(initialDraft.status(), 200);
    const invalid = await saveDraft({ follow_up_routing: {
      defaultQueue: 'General', rules: [{ questionId: 'topic', choice: 'Unknown', queue: 'Web team' }],
    } });
    assert.equal(invalid.status(), 400, 'Routing must refer to a choice that exists');

    await page.goto(editor);
    await page.getByLabel('Default queue').fill('General enquiries');
    const addRule = page.getByRole('button', { name: 'Add routing rule' });
    await addRule.click();
    const firstRule = page.getByRole('group', { name: 'Rule 1', exact: true });
    await firstRule.getByLabel('Choice question').selectOption('topic');
    await firstRule.getByLabel('Answer', { exact: true }).selectOption('Web');
    await firstRule.getByLabel('Queue name').fill('Web team');
    await addRule.click();
    const secondRule = page.getByRole('group', { name: 'Rule 2', exact: true });
    await secondRule.getByLabel('Choice question').selectOption('call');
    await secondRule.getByLabel('Answer', { exact: true }).selectOption('Yes');
    await secondRule.getByLabel('Queue name').fill('Calls team');
    const save = page.getByRole('button', { name: 'Save draft' });
    await save.click();
    await expect(page.locator('#save-state')).toHaveText('Saved');
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.locator('#publication-state')).toHaveText('Published');

    await page.reload();
    await expect(firstRule.getByLabel('Queue name')).toHaveValue('Web team');
    await firstRule.getByLabel('Queue name').fill('New web team');
    await save.click();
    await expect(page.locator('#save-state')).toHaveText('Saved');

    const previewOpened = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = await previewOpened;
    try {
      await preview.getByRole('button', { name: 'Other' }).click();
      await preview.getByRole('button', { name: 'Submit' }).click();
      await expect(preview.getByRole('heading', { name: 'Preview complete' })).toBeVisible();
    } finally {
      await preview.close();
    }
    assert.equal((await query({})).total, 0, 'Preview creates no response');

    const publication = await (await anonymous.request.get(publicPath)).json();
    assert.equal(Object.hasOwn(publication, 'follow_up_routing'), false);
    const submit = async data => {
      const response = await anonymous.request.post(`${publicPath}/submit`, { data });
      assert.equal(response.status(), 200);
      assert.deepEqual(await response.json(), { ok: true });
    };
    const web = { version: publication.version, submissionId: randomUUID(), answers: { topic: 'Web', call: 'Yes' } };
    await submit(web);
    await submit(web);
    await submit({ ...web, submissionId: randomUUID(), answers: { topic: 'Event', call: 'Yes' } });
    await submit({ ...web, submissionId: randomUUID(), answers: { topic: 'Other', call: 'Yes' } });
    assert.equal((await query({})).total, 3);
    const webResults = await query({ queue: 'Web team' });
    assert.equal(webResults.total, 1, 'The first matching rule wins and replay adds no response');
    assert.equal((await query({ queue: 'Calls team' })).total, 1);
    const general = await query({ queue: 'General enquiries' });
    assert.equal(general.total, 1, 'A skipped question cannot route a response');
    assert.deepEqual(general.responses[0].answers, { topic: 'Other' });
    const responseId = webResults.responses[0].id;
    const handledPath = `${path}/responses/${responseId}/handled`;
    assert.equal((await anonymous.request.put(origin + handledPath)).status(), 401);
    assert.equal((await page.request.put(origin + handledPath, { headers: { origin } })).status(), 403);
    assert.equal((await ownerRequest('put', `/api/forms/unrelated/responses/${responseId}/handled`)).status(), 404);

    await page.getByRole('button', { name: 'Publish changes' }).click();
    await expect(page.locator('#publication-state')).toHaveText('Published');
    const updated = await (await anonymous.request.get(publicPath)).json();
    await submit({ ...web, version: updated.version, submissionId: randomUUID() });
    assert.equal((await query({ queue: 'New web team' })).total, 1);
    await page.goto(results);
    const filter = page.getByLabel('Follow-up queue');
    await filter.selectOption('Web team');
    await expect(responseRows).toHaveCount(1);
    await expect(responseRows.first()).toContainText('Web team');
    await responseRows.first().getByRole('button', { name: 'Mark handled' }).click();
    await expect(responseRows.first().getByRole('cell', { name: 'Handled', exact: true })).toBeFocused();
    await page.reload();
    await filter.selectOption('Web team');
    await expect(responseRows).toHaveCount(1);
    await expect(responseRows.first().getByRole('cell', { name: 'Handled', exact: true })).toBeVisible();
    assert.equal((await query({ queue: 'Web team' })).responses[0].id, responseId);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM response_alerts a JOIN responses r ON r.id=a.response_id WHERE r.form_id=$1', [form.id])).rows[0].count, 0);
  } finally {
    await ownerRequest('delete', path);
  }
}

export async function verifyResponseCsv({ ownerRequest, anonymous, origin, page }) {
  const form = await createPublished(ownerRequest, 'Fictional CSV responses', [
    { id: 'label', title: 'Example', type: 'short', required: true },
    { id: 'note', title: '＝Fictional notes', type: 'short', required: true },
  ]);
  const fixtures = [
    ['Line feed', '\nFictional note', "'\nFictional note"],
    ['Tab', '\tFictional note', "'\tFictional note"],
    ['Carriage return', '\rFictional note', "'\rFictional note"],
    ['Full-width equals', '＝ Fictional note', "'＝ Fictional note"],
    ['Full-width plus', '＋ Fictional note', "'＋ Fictional note"],
    ['Full-width minus', '－ Fictional note', "'－ Fictional note"],
    ['Full-width at sign', '＠ Fictional note', "'＠ Fictional note"],
    ['Leading whitespace', ' \t＠ Fictional note', "' \t＠ Fictional note"],
    ['Ordinary text', 'Café, "sample"', 'Café, ""sample""'],
    ['Signed decimal', '-12.5', '-12.5'],
    ['Signed exponent', '+2e-3', '+2e-3'],
  ];
  try {
    for (const [label, note] of fixtures) {
      const result = await anonymous.request.post(`${origin}/api/public/forms/${form.id}/submit`, {
        data: { answers: { label, note } },
      });
      assert.equal(result.status(), 200, label);
    }
    await page.goto(`${origin}/responses/${form.id}`);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click(),
    ]);
    const [header, ...rows] = (await readFile(await download.path(), 'utf8')).split('\r\n');
    assert.equal(header, `\uFEFF"Submitted","Example","'＝Fictional notes"`);
    assert.equal(rows.length, fixtures.length);
    for (const [label, , expected] of fixtures) {
      assert.ok(rows.some(row => row.endsWith(`,"${label}","${expected}"`)), label);
    }
  } finally {
    await ownerRequest('delete', `/api/forms/${form.id}`);
  }
  console.log('Response CSV verified: public answers and headers use the text safeguard while preserving ordinary values and quoting.');
}

export async function verifyResponseFilters({ db, ownerRequest, anonymous, origin, page }) {
  const questions = [
    { id: 'message', title: 'Message', type: 'short', required: true },
    { id: 'extra', title: 'Optional note', type: 'short', required: false },
  ];
  const form = await createPublished(ownerRequest, 'Copper Finch responses', questions);
  const other = await createPublished(ownerRequest, 'Other form', questions);
  const legacyEndpoint = `/api/forms/${form.id}/responses`;
  const endpoint = legacyEndpoint + '/query';
  const start = '2025-04-10';
  const final = '2025-04-11';
  const addResponse = (formId, stamp, message, extra) => db.query(
    'INSERT INTO responses (id,form_id,answers,submitted_at) VALUES ($1,$2,$3,$4)',
    [randomUUID(), formId, JSON.stringify({ message, extra }), stamp],
  );
  try {
    for (let n = 0; n < 21; n++) {
      const stamp = n === 0 ? start + 'T00:00:00.000Z' : final + 'T23:59:59.999Z';
      await addResponse(form.id, stamp, `Copper % Finch ${n}`, n === 0 ? '=1+1, "note"' : undefined);
    }
    await addResponse(form.id, '2025-04-09T23:59:59.999Z', 'Copper % Finch before');
    await addResponse(form.id, '2025-04-12T00:00:00.000Z', 'Copper % Finch after');
    await addResponse(form.id, '2025-04-10T11:00:00.000Z', 'Copper Finch without percent');
    await addResponse(other.id, '2025-04-10T11:00:00.000Z', 'Copper % Finch other form');

    const filters = { search: 'cOpPeR % fInCh', from: start, to: final };
    const query = async (data, status = 200) => {
      const response = await ownerRequest('post', endpoint, { data });
      assert.equal(response.status(), status);
      return response.json();
    };
    const first = await query(filters);
    const second = await query({ ...filters, page: 2 });
    assert.equal(first.total, 21);
    assert.equal(first.responses.length, 20);
    assert.equal(second.responses[0].answers.message, 'Copper % Finch 0');
    assert.equal(second.responses.length, 1);
    assert.equal(new Set([...first.responses, ...second.responses].map(row => row.id)).size, 21);
    const full = await query({ ...filters, exportAll: true });
    assert.deepEqual(full.responses, [...first.responses, ...second.responses]);
    await query({ ...filters, from: final, to: start, exportAll: true }, 400);
    await query({ from: '2025-02-29' }, 400);
    assert.equal((await anonymous.request.post(origin + endpoint, { data: { exportAll: true } })).status(), 401);
    assert.equal((await page.request.post(origin + endpoint, { data: filters })).status(), 403);

    await page.goto(`${origin}/responses/${form.id}`);
    await expect(page.locator('#response-count')).toHaveText('24 completed responses');
    await capture(page, 'filters-desktop-results');
    await page.setViewportSize({ width: 375, height: 812 });
    const search = page.getByRole('searchbox', { name: 'Search answers' });
    await applyResponseFilters(page, filters);
    await expect(page.locator('#response-count')).toHaveText('21 matching responses');
    await expect(page.locator('#active-response-filters')).toContainText('cOpPeR % fInCh');
    await expect(page.locator('#next-response-page')).toBeEnabled();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    await capture(page, 'filters-phone-results');
    await page.getByRole('button', { name: 'Next page' }).press('Enter');
    await expect(page.getByText('Page 2 of 2')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Previous page' })).toBeFocused();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).press('Enter');
    const csv = await readFile(await (await downloading).path(), 'utf8');
    assert.equal(csv.split('\r\n').length, 22);
    assert.ok(csv.includes(`"Copper % Finch 0","'=1+1, ""note"""`));
    assert.ok(csv.includes('"Copper % Finch 20",""'));
    assert.ok(!csv.includes('before') && !csv.includes('after') && !csv.includes('other form'));
    await search.fill('No matching fixture');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'No matching responses' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    await capture(page, 'filters-phone-no-matches');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('button', { name: 'Clear filters' }).press('Enter');
    await expect(page.locator('#response-count')).toHaveText('24 completed responses');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByLabel('From date (UTC)').fill(final);
    await page.getByLabel('To date (UTC)').fill(start);
    await page.getByRole('button', { name: 'Apply', exact: true }).press('Enter');
    await expect(page.locator('#response-error')).toBeFocused();
    await expect(page.locator('#response-count')).toHaveText('24 completed responses');
    await page.reload();
    await expect(search).toBeEmpty();
    await expect(page.getByLabel('From date (UTC)')).toBeEmpty();
    await expect(page.locator('#response-count')).toHaveText('24 completed responses');

    const bulkDate = '2025-04-08';
    const bulkId = n => `${form.id}-bulk-${String(n).padStart(3, '0')}`;
    await db.query(`
      INSERT INTO responses (id, form_id, answers, submitted_at)
      SELECT $1 || '-bulk-' || lpad(n::text, 3, '0'), $1,
             json_build_object('message', 'Fictional bulk response')::text, $2
      FROM generate_series(1, 500) AS fixture(n)
    `, [form.id, bulkDate + 'T00:00:00.000Z']);

    const readLegacy = async (suffix, status = 200) => {
      const response = await ownerRequest('get', legacyEndpoint + suffix);
      assert.equal(response.status(), status);
      return response.json();
    };
    const legacyFirst = await readLegacy('');
    const legacySecond = await readLegacy('?page=2');
    assert.equal(legacyFirst.pageSize, 20);
    assert.equal(legacyFirst.hasMore, true);
    assert.equal(legacySecond.hasMore, true);
    assert.equal(legacyFirst.responses.length, 20);
    assert.equal(legacySecond.responses.length, 20);
    assert.deepEqual(legacyFirst.responses, (await query({})).responses);
    assert.deepEqual(legacySecond.responses, (await query({ page: 2 })).responses);
    const legacyLast = await readLegacy('?page=27');
    assert.equal(legacyLast.hasMore, false);
    assert.deepEqual(legacyLast.responses.map(row => row.id), [4, 3, 2, 1].map(bulkId));
    const legacyEmpty = await readLegacy('?page=28');
    assert.equal(legacyEmpty.hasMore, false);
    assert.deepEqual(legacyEmpty.responses, []);
    await readLegacy('?page=0', 400);
    await readLegacy('?page=1&page=2', 400);

    const bulkFilters = { from: bulkDate, to: bulkDate, search: 'fictional bulk' };
    const bulk = await query({ ...bulkFilters, exportAll: true });
    assert.equal(bulk.total, 500);
    assert.deepEqual(bulk.responses.map(row => row.id), Array.from({ length: 500 }, (_, n) => bulkId(500 - n)));
    assert.deepEqual((await query({ ...filters, exportAll: true })).responses, full.responses);
    const empty = await query({ search: 'No matching fixture', exportAll: true });
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.responses, []);
    const tooMany = await query({ exportAll: true }, 413);
    assert.deepEqual(Object.keys(tooMany), ['error']);
    assert.match(tooMany.error, /limited to 500 responses.*Narrow your search or date range/);
    await page.reload();
    await expect(page.locator('#response-count')).toHaveText('524 completed responses');
    await page.getByRole('button', { name: 'Export CSV' }).press('Enter');
    await expect(page.locator('#response-error')).toHaveText(tooMany.error);
    await expect(page.locator('#response-error')).toBeFocused();

    // Keep the row count below the cap while exceeding the byte budget with fictional answers.
    const largeDate = '2025-04-07';
    await db.query(`
      INSERT INTO responses (id, form_id, answers, submitted_at)
      SELECT $1 || '-large-' || n::text, $1,
             json_build_object('message', repeat('é', 8000), 'extra', repeat('é', 8000))::text, $2
      FROM generate_series(1, 270) AS fixture(n)
    `, [form.id, largeDate + 'T00:00:00.000Z']);
    const tooLarge = await query({ from: largeDate, to: largeDate, exportAll: true }, 413);
    assert.deepEqual(tooLarge, tooMany);
  } finally {
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (const id of [form.id, other.id]) await ownerRequest('delete', `/api/forms/${id}`);
  }
  console.log('Response filters verified: literal search, UTC boundaries, legacy pagination, CSV ordering and size limits, reload/reset, keyboard and owner/form boundaries.');
}

async function startEmbedHost(render) {
  const host = createServer((_request, reply) => {
    reply.setHeader('Content-Type', 'text/html; charset=utf-8');
    reply.end(render());
  });
  await new Promise((resolve, reject) => {
    host.once('error', reject);
    host.listen(0, '127.0.0.1', () => {
      host.off('error', reject);
      resolve();
    });
  });
  return {
    url: `http://127.0.0.1:${host.address().port}`,
    close: () => new Promise((resolve, reject) => host.close(error => error ? reject(error) : resolve())),
  };
}

export async function verifyInlineEmbed({ ownerRequest, anonymous, origin, page }) {
  const questions = [{ id: 'email', title: 'Contact email', type: 'email', required: true }];
  const response = await ownerRequest('post', '/api/forms', { data: { title: 'Copper Finch studio' } });
  assert.equal(response.status(), 201);
  const form = await response.json();
  const editor = `${origin}/edit/${form.id}`;
  const embed = `${origin}/embed/${form.id}`;
  const nested = await anonymous.newPage();
  let snippet = `<iframe title="Leadform response form" src="${embed}"></iframe>`;
  const host = await startEmbedHost(() =>
    `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Fictional studio</title><style>body{margin:12px;font:16px system-ui}button{margin-bottom:12px}</style>
      <main><h1>Copper Finch studio</h1><button autofocus>Before form</button>${snippet}<button>After form</button></main></html>`);
  try {
    const saveDraft = async (earlier, title) => {
      const saved = await ownerRequest('put', `/api/forms/${form.id}`, { data: { ...earlier, title, questions } });
      assert.ok(saved.ok());
      return saved.json();
    };
    const publish = async draft => {
      const published = await ownerRequest('post', `/api/forms/${form.id}/publish`, { data: { version: draft.draft_version } });
      assert.ok(published.ok());
      return published.json();
    };
    const draft = await saveDraft(form, form.title);
    await page.goto(editor);
    await expect(page.getByRole('button', { name: 'Embed on website' })).toBeDisabled();
    await nested.goto(host.url);
    const frame = nested.frameLocator('iframe');
    await expect(frame.getByRole('heading', { name: 'Form not found' })).toBeVisible();
    await capture(nested, 'embed-phone-unavailable');
    await publish(draft);
    await page.reload();
    const embedButton = page.getByRole('button', { name: 'Embed on website' });
    const dialog = await openEmbedDialog(page);
    snippet = await dialog.getByLabel('Embed code').inputValue();
    assert.ok(snippet.includes(`src="${embed}"`) && snippet.includes('title='));
    await capture(page, 'embed-desktop-snippet');
    await dialog.getByRole('button', { name: 'Copy embed code' }).press('Enter');
    await expect(dialog.getByRole('status')).toHaveText(/Embed code copied|Copy the selected embed code/);
    await dialog.getByRole('button', { name: 'Done' }).press('Enter');
    await expect(embedButton).toBeFocused();

    const before = nested.getByRole('button', { name: 'Before form' });
    await nested.reload();
    const input = frame.getByLabel('Contact email');
    await expect(input).toBeVisible();
    await expect(before).toBeFocused();
    assert.equal(await nested.evaluate(() => document.documentElement.scrollWidth), 375);
    await before.press('Tab');
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(frame.getByRole('alert')).toHaveText('This question is required');
    await expect(input).toBeFocused();
    await capture(nested, 'embed-phone-validation');
    await input.pressSequentially('copper.embed@example.invalid');
    await input.press('Enter');
    const confirmation = frame.getByRole('heading', { name: 'Thank you' });
    await expect(confirmation).toBeFocused();
    await capture(nested, 'embed-phone-confirmation');
    await confirmation.press('Tab');
    await expect(nested.getByRole('button', { name: 'After form' })).toBeFocused();
    await page.goto(`${origin}/responses/${form.id}`);
    await page.reload();
    await expect(page.getByText('copper.embed@example.invalid', { exact: true })).toBeVisible();
    assert.equal((await (await ownerRequest('get', `/api/forms/${form.id}/responses`)).json()).responses.length, 1);

    const newer = await saveDraft(draft, 'Copper Finch version two');
    await nested.reload();
    await expect(frame.getByRole('heading', { name: form.title })).toBeVisible();
    await publish(newer);
    await nested.reload();
    await expect(frame.getByRole('heading', { name: 'Copper Finch version two' })).toBeVisible();
    for (const route of ['/edit/', '/preview/', '/responses/', '/f/', '/Embed/']) {
      const document = await anonymous.request.get(origin + route + form.id);
      assert.equal(document.headers()['content-security-policy'], "frame-ancestors 'none'");
      assert.equal(document.headers()['x-frame-options'], 'DENY');
    }
    assert.equal((await anonymous.request.post(`${origin}/api/forms/${form.id}/responses/query`, { data: {} })).status(), 401);
    const removed = await ownerRequest('delete', `/api/forms/${form.id}`);
    assert.ok(removed.ok());
    await nested.reload();
    await expect(frame.getByRole('heading', { name: 'Form not found' })).toBeVisible();
  } finally {
    await nested.close();
    await host.close();
    await ownerRequest('delete', `/api/forms/${form.id}`);
  }
  console.log('Inline embed verified: external host, publication boundary, protected pages, 375px fit, keyboard recovery, persisted response and deletion.');
}

export async function verifyCampaignAttribution({ ownerRequest, anonymous, origin, page, respondent }) {
  const form = await createPublished(ownerRequest, 'Fictional campaign enquiries', [
    { id: 'notes', title: 'Project notes', type: 'short', required: true },
  ]);
  const ownerPath = `/api/forms/${form.id}`;
  const publicPath = `${origin}/api/public/forms/${form.id}`;
  const link = `${origin}/f/${form.id}`;
  const publicForm = async () => (await anonymous.request.get(publicPath)).json();
  const submit = async data => {
    const reply = await anonymous.request.post(`${publicPath}/submit`, { data });
    assert.equal(reply.status(), 200);
    assert.deepEqual(await reply.json(), { ok: true });
  };
  const query = async data => {
    const reply = await ownerRequest('post', `${ownerPath}/responses/query`, { data });
    assert.equal(reply.status(), 200);
    return reply.json();
  };
  const complete = async (view, notes) => {
    await view.getByLabel('Project notes').fill(notes);
    await view.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(view.getByRole('heading', { name: 'Thank you' })).toBeVisible();
  };

  await page.goto(`${origin}/edit/${form.id}`);
  const capture = page.getByRole('checkbox', { name: 'Capture campaign parameters' });
  const save = page.getByRole('button', { name: 'Save draft' });
  const publish = page.getByRole('button', { name: 'Publish changes' });
  const state = page.locator('#save-state');
  await expect(capture).not.toBeChecked();
  await capture.check();
  await save.click();
  await expect(state).toHaveText('Saved');
  assert.equal((await publicForm()).capture_campaign, false, 'Saving the draft leaves capture disabled');
  await publish.click();
  await expect(state).toHaveText('Published');
  assert.equal((await publicForm()).capture_campaign, true);

  await respondent.goto(`${link}?utm_source=Newsletter&utm_campaign=Spring&unlisted=discard`);
  const firstRequest = respondent.waitForRequest(request => request.url() === `${publicPath}/submit` && request.method() === 'POST');
  const [, first] = await Promise.all([complete(respondent, 'Newsletter enquiry'), firstRequest]);
  const payload = first.postDataJSON();
  assert.ok(payload.submissionId);
  assert.deepEqual(payload.campaign, { utm_source: 'Newsletter', utm_campaign: 'Spring' });
  const original = (await query({ source: 'Newsletter' })).responses;
  assert.equal(original.length, 1);
  await submit({ ...payload, campaign: { utm_source: 'Changed on retry' } });
  assert.deepEqual((await query({})).responses, original);

  const socialTags = new URLSearchParams({ utm_source: 'Social', utm_campaign: '<b>Launch</b>', utm_medium: '=1+1', utm_content: 'x'.repeat(201) });
  await respondent.goto(`${link}?${socialTags}`);
  await complete(respondent, 'Social enquiry');

  const embedUrl = `${origin}/embed/${form.id}?utm_source=Partner&utm_campaign=Referral`;
  const host = await startEmbedHost(() =>
    `<!doctype html><iframe title="Fictional enquiries" src="${embedUrl.replaceAll('&', '&amp;')}"></iframe>`);
  try {
    const embedNavigation = respondent.waitForResponse(
      reply => reply.url() === embedUrl && reply.request().isNavigationRequest(), { timeout: 10000 },
    );
    const [hostResponse, embedResponse] = await Promise.all([
      respondent.goto(`${host.url}/?utm_source=Host`), embedNavigation,
    ]);
    assert.equal(hostResponse.status(), 200, 'The fixture host serves the outer page');
    assert.equal(embedResponse.status(), 200, 'The iframe navigates to the tagged embed URL');
    const frame = respondent.frameLocator('iframe');
    await expect(frame.getByRole('heading', { name: form.title })).toBeVisible();
    const submitted = respondent.waitForRequest(request => request.url() === `${publicPath}/submit` && request.method() === 'POST', { timeout: 10000 });
    const [, request] = await Promise.all([complete(frame, 'Partner enquiry'), submitted]);
    assert.deepEqual(request.postDataJSON().campaign, { utm_source: 'Partner', utm_campaign: 'Referral' });
  } finally {
    await host.close();
  }
  await respondent.goto(link);
  await complete(respondent, 'Plain enquiry');

  await page.goto(`${origin}/responses/${form.id}`);
  await page.reload();
  const rows = page.locator('.responses-table tbody tr');
  const row = notes => rows.filter({ hasText: notes });
  const cell = (notes, field) => row(notes).locator(`[data-campaign="${field}"]`);
  await expect(rows).toHaveCount(4);
  for (const [notes, source, campaign] of [
    ['Newsletter enquiry', 'Newsletter', 'Spring'], ['Social enquiry', 'Social', '<b>Launch</b>'],
    ['Partner enquiry', 'Partner', 'Referral'], ['Plain enquiry', '', ''],
  ]) {
    await expect(cell(notes, 'utm_source')).toHaveText(source);
    await expect(cell(notes, 'utm_campaign')).toHaveText(campaign);
  }
  await expect(cell('Social enquiry', 'utm_campaign').locator('b')).toHaveCount(0);
  await expect(cell('Social enquiry', 'utm_content')).toBeEmpty();

  const downloadCsv = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click(),
    ]);
    return readFile(await download.path(), 'utf8');
  };
  const csv = await downloadCsv();
  assert.ok(csv.includes('"utm_source","utm_medium","utm_campaign","utm_term","utm_content"'));
  for (const fields of [
    '"Newsletter enquiry","Newsletter","","Spring","",""',
    '"Social enquiry","Social","\'=1+1","<b>Launch</b>","",""',
    '"Partner enquiry","Partner","","Referral","",""',
    '"Plain enquiry","","","","",""',
  ]) assert.ok(csv.includes(fields));

  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByLabel('Campaign source').fill('Partner');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(cell('Partner enquiry', 'utm_source')).toHaveText('Partner');
  const filtered = await downloadCsv();
  assert.ok(filtered.includes('Partner enquiry'));
  assert.equal(filtered.split('\r\n').length, 2);

  await page.goto(`${origin}/edit/${form.id}`);
  await expect(capture).toBeChecked();
  await capture.uncheck();
  await save.click();
  await expect(state).toHaveText('Saved');
  await publish.click();
  await expect(state).toHaveText('Published');
  const disabled = await publicForm();
  assert.equal(disabled.capture_campaign, false);
  assert.equal(Object.hasOwn(disabled, 'campaign'), false);
  await submit({ answers: { notes: 'Disabled' }, campaign: { utm_source: 'Ignored' } });
  assert.deepEqual((await query({ search: 'Disabled' })).responses[0].campaign, {});
  assert.deepEqual((await query({ source: 'Newsletter' })).responses, original);
  for (const [method, suffix] of [['get', ''], ['post', '/query']]) {
    assert.equal((await anonymous.request[method](`${origin}${ownerPath}/responses${suffix}`)).status(), 401);
  }
  // Delete through the owner API after the assertions so a cleanup error cannot mask a failure.
  assert.ok((await ownerRequest('delete', ownerPath)).ok());
  console.log('Campaign attribution verified: tagged links and iframe, blank results, source-filtered CSV, replay, opt-out and owner-only access.');
}

const alertRecipient = 'owner@copper-finch.example.invalid';
const controlledAlertConfig = {
  AWS_REGION: 'us-east-1',
  AWS_SES_CONFIGURATION_SET: 'leadform-fictional-fixture',
  NEANDER_EMAIL_FROM: 'forms@copper-finch.example.invalid',
};

export async function verifyUnconfiguredAlerts({ page, ownerRequest, db, origin }) {
  const endpoint = '/api/forms/sample-project-enquiry/alerts';
  const status = await ownerRequest('get', endpoint);
  assert.deepEqual(await status.json(), { enabled: false, configured: false, queued: 0, accepted: 0, failed: 0, unconfirmed: 0 });
  assert.equal((await ownerRequest('put', endpoint, { data: { enabled: true } })).status(), 409);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM response_alerts')).rows[0].count, 0);
  await page.goto(origin + '/responses/sample-project-enquiry');
  await openEmailAlerts(page);
  await expect(page.getByText('Email delivery is not configured for this workspace.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Email me about new responses' })).toBeDisabled();
  await capture(page, 'alerts-desktop-unconfigured');
}

export async function startControlledAlertProvider() {
  const requests = [];
  const responses = [];
  const server = createServer(async (request, reply) => {
    try {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v2/email/outbound-emails');
      assert.match(request.headers.authorization, /^AWS4-HMAC-SHA256 Credential=LEADFORMTESTACCESS\//);
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(body);
      const response = responses.shift();
      assert.ok(response, 'The fixture only accepts explicitly planned provider requests');
      if (response.delayMs) await delay(response.delayMs);
      reply.writeHead(response.status, { 'content-type': 'application/json', ...(response.headers ?? {}) });
      reply.end(JSON.stringify(response.body));
    } catch {
      reply.writeHead(400, { 'content-type': 'application/json' });
      reply.end(JSON.stringify({ name: 'unexpected_fixture_request' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    config: controlledAlertConfig,
    requests,
    responses,
    sdkEnvironment(hostname) {
      return {
        AWS_ENDPOINT_URL: 'http://' + hostname + ':' + server.address().port,
        AWS_ACCESS_KEY_ID: 'LEADFORMTESTACCESS',
        AWS_SECRET_ACCESS_KEY: 'leadform-fictional-fixture-secret',
      };
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

async function verifyApiBudget({ db, origin, anonymous, form, valid }) {
  const prefixes = ['api', 'apI', 'aPi', 'aPI', 'Api', 'ApI', 'APi', 'API'];
  const formPath = `/public/forms/${form.id}`;
  // Give this client its own budget while the browser tests use the runtime.
  const headers = { 'x-forwarded-for': '192.0.2.8' };
  const remainingRequests = response => Number(/;\s*r=(\d+)/.exec(response.headers().ratelimit)?.[1]);
  let remaining = 300;
  for (const prefix of prefixes) {
    const session = await anonymous.request.get(`${origin}/${prefix}/session`, { headers });
    assert.equal(session.status(), 200);
    assert.equal(remainingRequests(session), --remaining, `/${prefix}/session shares the API budget`);
    const submission = await anonymous.request.post(`${origin}/${prefix}${formPath}/submit`, { headers, data: valid });
    assert.equal(submission.status(), 200);
    assert.equal(remainingRequests(submission), --remaining, `/${prefix} submission shares the API budget`);
  }
  for (let index = 0; index < remaining; index++) {
    const response = await anonymous.request.get(`${origin}/api${formPath}`, { headers });
    assert.equal(response.status(), 200);
    await response.dispose();
  }

  const counts = async () => (await db.query(`
    SELECT (SELECT count(*) FROM leadform_sessions) AS sessions,
           (SELECT count(*) FROM responses) AS responses,
           (SELECT count(*) FROM response_alerts) AS alerts
  `)).rows[0];
  const before = await counts();
  for (const prefix of prefixes) {
    const session = await fetch(`${origin}/${prefix}/session`, { headers });
    assert.equal(session.status, 429);
    assert.equal(session.headers.get('set-cookie'), null);
    await session.body.cancel();
    const submission = await fetch(`${origin}/${prefix}${formPath}/submit`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ ...valid, submissionId: randomUUID() }),
    });
    assert.equal(submission.status, 429);
    await submission.body.cancel();
  }
  assert.deepEqual(await counts(), before);
}

async function verifySubmissionContention({ db, origin, ownerRequest, form, otherForm }) {
  const data = { answers: { note0: 'Fictional response after contention' }, version: form.published_version, submissionId: randomUUID() };
  const submit = (submission = data) => fetch(`${origin}/api/public/forms/${form.id}/submit`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(submission),
    signal: AbortSignal.timeout(6_000),
  });
  const retryable = async reply => {
    assert.equal(reply.status, 503);
    assert.ok(Number(reply.headers.get('retry-after')) > 0);
    await reply.json();
  };
  const withLock = async (sql, params, check) => {
    await db.query('BEGIN');
    try {
      await db.query(sql, params);
      await check();
    } finally {
      await db.query('ROLLBACK');
    }
  };
  const state = async () => ({
    responses: (await db.query('SELECT answers FROM responses WHERE form_id=$1', [form.id])).rows,
    budgets: (await db.query('SELECT scope, window_hour, used FROM leadform_submission_budgets ORDER BY scope')).rows,
  });
  const initial = await state();

  await withLock('SELECT id FROM forms WHERE id=$1 FOR NO KEY UPDATE', [form.id], async () => {
    let completed = 0;
    const capacity = 4;
    const pending = Promise.allSettled(Array.from({ length: capacity }, () =>
      submit({ ...data, submissionId: randomUUID() }).finally(() => { completed++; }),
    ));
    await expect.poll(async () => {
      await db.query('SELECT pg_stat_clear_snapshot()');
      const { rows: [row] } = await db.query(`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'
          AND query LIKE 'SELECT published_snapshot%FOR NO KEY UPDATE'
      `);
      return row.waiting;
    }, { timeout: 1_500, intervals: [25, 50, 100] }).toBe(capacity);

    const [excess, results, session] = await Promise.all([
      submit(),
      ownerRequest('get', `/api/forms/${otherForm.id}/responses`, { timeout: 5_000 }),
      fetch(`${origin}/api/session`, { signal: AbortSignal.timeout(5_000) }),
    ]);
    await retryable(excess);
    assert.equal(results.status(), 200);
    assert.ok(Array.isArray((await results.json()).responses));
    assert.equal(session.status, 200);
    assert.ok(session.headers.get('set-cookie'), 'Session bootstrap saves a new session');
    assert.equal((await session.json()).owner, false);
    assert.equal(completed, 0, 'Excess rejection, owner Results and session bootstrap complete before any admitted submission settles');
    for (const result of await pending) {
      if (result.status === 'rejected') throw result.reason;
      await retryable(result.value);
    }
  });

  await withLock("SELECT pg_advisory_xact_lock(hashtext(current_schema()::text), hashtext('leadform-public-submissions'))", [], async () => {
    await retryable(await submit());
  });
  assert.deepEqual(await state(), initial, 'Contention leaves responses and budgets untouched');

  const saved = await submit();
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ok: true });
  const accepted = await state();
  assert.deepEqual(accepted.responses, [{ answers: JSON.stringify(data.answers) }]);
  assert.equal(accepted.budgets.find(row => row.scope === 'form:' + form.id)?.used, 1);
  const replay = await submit();
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ok: true });
  assert.deepEqual(await state(), accepted, 'Replay after lock release leaves responses and budgets unchanged');
  console.log('Submission contention verified: form lock, workspace lock, admission limit, owner Results, session bootstrap, recovery and replay.');
}

async function verifySubmissionBudgets({ db, origin, anonymous, ownerRequest, provider }) {
  const questions = Array.from({ length: 4 }, (_, index) => ({
    id: 'note' + index, type: 'short', title: 'Note ' + index, required: false,
  }));
  const forms = [];
  const sharedAndSourceScopes = "scope IN ('workspace','alerts') OR scope LIKE 'source:%' OR scope LIKE 'alert-source:%'";
  const { rows: previousBudgets } = await db.query(
    `SELECT scope, window_hour, used FROM leadform_submission_budgets WHERE ${sharedAndSourceScopes}`,
  );
  const setBudget = (scope, used, formId = null, hoursAgo = 0) => db.query(`
    INSERT INTO leadform_submission_budgets (scope, form_id, window_hour, used)
    VALUES ($1,$2,floor(extract(epoch FROM statement_timestamp()) / 3600)::bigint - $4::bigint,$3)
    ON CONFLICT (scope) DO UPDATE SET window_hour=EXCLUDED.window_hour, used=EXCLUDED.used
  `, [scope, formId, used, hoursAgo]);
  let client = 20;
  const request = (form, answers = { note0: 'Fictional response ' + randomUUID() }) => ({
    url: `${origin}/api/public/forms/${form.id}/submit`,
    data: { answers, version: form.published_version, submissionId: randomUUID() },
  });
  const post = ({ url, data, source }) => {
    const headers = { 'x-forwarded-for': '192.0.2.' + client++ };
    if (source !== undefined) headers[fixtureClientIpHeader] = source;
    return anonymous.request.post(url, { data, headers });
  };
  const stored = async () => (await db.query(`
    SELECT r.answers, a.response_id IS NOT NULL AS alerted
    FROM responses r LEFT JOIN response_alerts a ON a.response_id=r.id
    WHERE r.form_id=ANY($1::text[]) ORDER BY r.id
  `, [forms.map(form => form.id)])).rows;

  try {
    for (const title of ['Copper Finch intake', 'Copper Finch feedback']) {
      const form = await createPublished(ownerRequest, title, questions);
      forms.push(form);
      assert.equal((await ownerRequest('put', `/api/forms/${form.id}/alerts`, { data: { enabled: true } })).status(), 200);
    }
    const [first, second] = forms;
    const oversized = await post(request(first, { note0: 'é'.repeat(8193) }));
    assert.equal(oversized.status(), 413);
    assert.equal((await oversized.json()).questionId, 'note0');
    const tooLarge = Object.fromEntries(questions.map(({ id }) => [id, 'é'.repeat(8192)]));
    assert.equal((await post(request(first, tooLarge))).status(), 413);
    assert.deepEqual(await stored(), []);

    // Leave one slot for this form and one alert slot across both forms.
    const sentBefore = provider.requests.length;
    provider.responses.push({ status: 200, body: { MessageId: 'controlled-budget-accepted' } });
    await setBudget('workspace', 1);
    await setBudget('form:' + first.id, 99, first.id);
    await setBudget('alerts', 19);
    const formRequests = [request(first), request(first), request(second)];
    const formReplies = await Promise.all(formRequests.map(post));
    assert.deepEqual(formReplies.slice(0, 2).map(reply => reply.status()).sort(), [200, 429]);
    assert.equal(formReplies[2].status(), 200);
    const accepted = formRequests.filter((_input, index) => formReplies[index].ok());
    const assertStored = async () => {
      const rows = await stored();
      assert.deepEqual(rows.map(row => row.answers).sort(), accepted.map(input => JSON.stringify(input.data.answers)).sort());
      assert.equal(rows.filter(row => row.alerted).length, 1);
    };
    await assertStored();
    await expect.poll(() => provider.requests.length).toBe(sentBefore + 1);

    // A previous-hour form budget has expired. Both forms now compete for the last workspace slot.
    await setBudget('form:' + first.id, 100, first.id, 1);
    await setBudget('alerts', 20);
    await setBudget('workspace', 299);
    const workspaceRequests = [request(first), request(second)];
    const workspaceReplies = await Promise.all(workspaceRequests.map(post));
    assert.deepEqual(workspaceReplies.map(reply => reply.status()).sort(), [200, 429]);
    const retryAfter = Number(workspaceReplies.find(reply => reply.status() === 429).headers()['retry-after']);
    assert.ok(retryAfter >= 1 && retryAfter <= 3600);
    accepted.push(workspaceRequests[workspaceReplies.findIndex(reply => reply.ok())]);
    await assertStored();

    assert.deepEqual((await Promise.all(accepted.map(post))).map(reply => reply.status()), [200, 200, 200]);
    const replay = accepted[0];
    assert.equal((await post({ ...replay, data: { ...replay.data, answers: { note0: 'Changed response' } } })).status(), 409);
    await assertStored();
    assert.equal(provider.requests.length, sentBefore + 1);
    assert.equal(provider.responses.length, 0);

    await setBudget('workspace', 3);
    await setBudget('form:' + first.id, 2, first.id);
    await setBudget('form:' + second.id, 2, second.id);
    const source = '2001:db8:12:3400::1';
    const sourceRequest = { ...request(first), source };
    assert.equal((await post(sourceRequest)).status(), 200);
    const { rows: sourceBudgets } = await db.query(
      "SELECT scope, used FROM leadform_submission_budgets WHERE scope LIKE 'source:%'",
    );
    assert.equal(sourceBudgets.length, 1);
    assert.equal(sourceBudgets[0].used, 1);
    const sourceScope = sourceBudgets[0].scope;
    // Start near the boundary with both forms and the workspace well below their caps.
    await setBudget(sourceScope, 24);
    const sameSource = [
      { ...request(first), source },
      { ...request(second), source: '2001:db8:12:3400::2' },
    ];
    const boundary = await Promise.all(sameSource.map(post));
    assert.deepEqual(boundary.map(reply => reply.status()).sort(), [200, 429],
      'Concurrent requests from one source across forms share the hourly limit');
    const retryAfterSource = Number(boundary.find(reply => reply.status() === 429).headers()['retry-after']);
    assert.ok(retryAfterSource >= 1 && retryAfterSource <= 3600);
    const budgetSnapshot = async () => (await db.query(
      'SELECT scope, used FROM leadform_submission_budgets ORDER BY scope',
    )).rows;
    const snapshot = await budgetSnapshot();
    assert.equal(snapshot.find(row => row.scope === sourceScope).used, 25);
    assert.equal(snapshot.find(row => row.scope === 'workspace').used, 5);
    const formUsage = forms.map(form => snapshot.find(row => row.scope === 'form:' + form.id).used);
    assert.deepEqual(formUsage, boundary[0].ok() ? [4, 2] : [3, 3],
      'Only accepted responses charge form quota');
    const savedAtBoundary = await stored();
    assert.equal(savedAtBoundary.length, accepted.length + 2);
    assert.equal((await post(sourceRequest)).status(), 200, 'A source at its limit can replay a saved response');
    assert.deepEqual(await budgetSnapshot(), snapshot);
    assert.deepEqual(await stored(), savedAtBoundary);
    assert.equal(provider.requests.length, sentBefore + 1);

    const denied = sameSource[boundary.findIndex(reply => reply.status() === 429)];
    assert.equal((await post({ ...denied, source: '192.0.2.100' })).status(), 200,
      'The shared form still has capacity for an independent source');
    const sourceRows = rows => rows.filter(row => row.scope.startsWith('source:'));
    const knownSources = sourceRows(await budgetSnapshot());
    assert.equal(knownSources.length, 2);
    for (const missingOrInvalid of [undefined, 'not-an-ip']) {
      assert.equal((await post({ ...request(first), source: missingOrInvalid })).status(), 200,
        'Requests without a valid trusted identity still use the aggregate limits');
    }
    const afterFallback = await budgetSnapshot();
    assert.deepEqual(sourceRows(afterFallback), knownSources);
    assert.equal(afterFallback.find(row => row.scope === 'workspace').used, 8);
    const sourceAlertScope = 'alert-' + sourceScope;
    await setBudget(sourceAlertScope, 5, null, 1);
    await setBudget(sourceScope, 25, null, 1);
    const independentScope = knownSources.find(row => row.scope !== sourceScope).scope;
    await setBudget(independentScope, 1, null, 1);
    await setBudget('workspace', 8, null, 1);
    assert.equal((await post({ ...request(first), source })).status(), 200, 'The next hour restores source capacity');
    assert.deepEqual(sourceRows(await budgetSnapshot()), [{ scope: sourceScope, used: 1 }],
      'The next hour drops expired source counters');
    assert.ok(!(await budgetSnapshot()).some(row => row.scope === sourceAlertScope),
      'The next hour also drops expired source alert counters');

    // Seed near both alert limits and exercise only the boundary submissions.
    await setBudget(sourceAlertScope, 4);
    await setBudget('alerts', 18);
    provider.responses.push(
      { status: 200, body: { MessageId: 'controlled-source-alert' } },
      { status: 200, body: { MessageId: 'controlled-independent-alert' } },
    );
    const sourceAlertRequests = [first, second].map(form => ({ ...request(form), source }));
    assert.deepEqual((await Promise.all(sourceAlertRequests.map(post))).map(reply => reply.status()), [200, 200]);
    const findStored = (rows, input) => rows.find(row => row.answers === JSON.stringify(input.data.answers));
    const sourceAlertRows = await stored();
    assert.deepEqual(sourceAlertRequests.map(input => findStored(sourceAlertRows, input)?.alerted).sort(), [false, true],
      'One source can use its last alert slot across both forms and both responses are saved');
    const sourceAlertBoundary = await budgetSnapshot();
    assert.equal(sourceAlertBoundary.find(row => row.scope === sourceAlertScope).used, 5);
    assert.equal(sourceAlertBoundary.find(row => row.scope === 'alerts').used, 19);
    const alertedRequest = sourceAlertRequests.find(input => findStored(sourceAlertRows, input).alerted);
    assert.equal((await post(alertedRequest)).status(), 200);
    assert.deepEqual(await budgetSnapshot(), sourceAlertBoundary, 'Replay charges neither alert counter');
    assert.deepEqual(await stored(), sourceAlertRows);

    const independentAlert = { ...request(second), source: '192.0.2.100' };
    assert.equal((await post(independentAlert)).status(), 200);
    assert.equal(findStored(await stored(), independentAlert)?.alerted, true,
      'Another source on the second form can still use the remaining workspace alert slot');
    const workspaceAlertBoundary = await budgetSnapshot();
    assert.equal(workspaceAlertBoundary.find(row => row.scope === 'alert-' + independentScope).used, 1);
    assert.equal(workspaceAlertBoundary.find(row => row.scope === 'alerts').used, 20);
    const cappedAlert = { ...request(first), source: independentAlert.source };
    assert.equal((await post(cappedAlert)).status(), 200);
    assert.equal(findStored(await stored(), cappedAlert)?.alerted, false,
      'The workspace alert cap still applies when a source has alert capacity');
    assert.deepEqual((await budgetSnapshot()).filter(row => row.scope.startsWith('alert')),
      workspaceAlertBoundary.filter(row => row.scope.startsWith('alert')));
    await expect.poll(() => provider.requests.length).toBe(sentBefore + 3);
    assert.equal(provider.responses.length, 0);

    const contentionForm = await createPublished(ownerRequest, 'Copper Finch contention fixture', questions);
    forms.push(contentionForm);
    await verifySubmissionContention({ db, origin, ownerRequest, form: contentionForm, otherForm: second });
  } finally {
    for (const form of forms) await ownerRequest('delete', `/api/forms/${form.id}`);
    await db.query(`DELETE FROM leadform_submission_budgets WHERE ${sharedAndSourceScopes}`);
    for (const budget of previousBudgets) {
      await db.query('INSERT INTO leadform_submission_budgets (scope,window_hour,used) VALUES ($1,$2,$3)',
        [budget.scope, budget.window_hour, budget.used]);
    }
  }
  console.log('Submission budgets verified: source isolation and hourly reset, shared form and workspace limits, UTF-8 and stored JSON limits, per-source and workspace alert caps, and side-effect-free replay.');
}

export async function verifyResponseAlerts({ page, ownerRequest, anonymous, db, origin, provider, restart, ownerPassword }) {
  await page.goto(origin);
  await page.getByLabel('Password').fill(ownerPassword);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Your forms' }).waitFor();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Workspace settings' }).click();
  const mailbox = page.getByLabel('Response alert email (optional)');
  await page.getByLabel('Workspace name').fill('Copper Finch studio');
  await mailbox.fill('invalid');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('alert')).toContainText('Enter one valid email address');
  await expect(mailbox).toBeFocused();
  await mailbox.fill(alertRecipient);
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status')).toHaveText('Workspace settings saved.');
  await page.reload();
  await expect(mailbox).toHaveValue(alertRecipient);
  assert.equal(provider.requests.length, 0);
  const questions = [
    { id: 'email', type: 'email', title: 'Contact email', required: true },
    { id: 'notes', type: 'short', title: 'Notes', required: false },
  ];
  const form = await createPublished(ownerRequest, 'Copper Finch alert trial', questions);
  const other = await createPublished(ownerRequest, 'Other alert form', questions);
  const endpoint = `/api/forms/${form.id}/alerts`;
  const get = async () => {
    const reply = await ownerRequest('get', endpoint);
    assert.ok(reply.ok());
    return reply.json();
  };
  const post = (data, id = form.id) => anonymous.request.post(`${origin}/api/public/forms/${id}/submit`, { data });

  try {
    assert.deepEqual(await get(), { enabled: false, configured: true, queued: 0, accepted: 0, failed: 0, unconfirmed: 0 });
    assert.equal((await anonymous.request.get(origin + endpoint)).status(), 401);
    assert.equal((await anonymous.request.put(origin + endpoint, { data:{enabled:true} })).status(), 401);
    assert.equal((await page.request.put(origin + endpoint, { data:{enabled:true} })).status(), 403);
    assert.equal((await ownerRequest('put', endpoint, { data:{enabled:'true'} })).status(), 400);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${origin}/responses/${form.id}`);
    const alerts = await openEmailAlerts(page);
    await expect(alerts).toBeInViewport({ ratio: 1 });
    const toggle = alerts.getByRole('checkbox', { name: 'Email me about new responses' });
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await expect.poll(async () => (await get()).enabled).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Email alerts' }).click();
    await expect(toggle).toBeChecked();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    await capture(page, 'alerts-phone-enabled');

    await page.goto(`${origin}/edit/${form.id}`);
    const previewOpened = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = await previewOpened;
    try {
      await preview.getByLabel('Contact email').fill('preview@example.invalid');
      await preview.getByRole('button', { name: 'Next' }).click();
      await preview.getByRole('button', { name: 'Submit' }).click();
      await expect(preview.getByRole('heading', { name: 'Preview complete' })).toBeVisible();
    } finally {
      await preview.close();
    }
    assert.deepEqual(await get(), { enabled: true, configured: true, queued: 0, accepted: 0, failed: 0, unconfirmed: 0 });
    assert.equal(provider.requests.length, 0, 'Preview sends no alert even when alerts are enabled');

    const valid = { answers: { email:'casey.alert@example.invalid', notes:'Fictional private answer' }, submissionId: randomUUID(), version: form.published_version };
    assert.equal((await post({ ...valid, submissionId: 'invalid' })).status(), 400);
    assert.equal((await post({ ...valid, answers: { email:'bad' } })).status(), 400);
    assert.equal((await post({ ...valid, version:other.published_version }, other.id)).status(), 200);
    assert.equal(provider.requests.length, 0);

    provider.responses.push(
      { status:429, headers:{ 'x-amzn-errortype':'TooManyRequestsException' }, body:{ message:'Fixture throttle' }, delayMs:250 },
      { status:200, body:{ MessageId:'controlled-accepted' } },
      { status:400, headers:{ 'x-amzn-errortype':'MessageRejected' }, body:{ message:'Fixture rejected' } },
      { status:503, body:{ message:'Fixture outcome unavailable' } },
    );
    const double = await Promise.all([post(valid), post(valid)]);
    assert.deepEqual(double.map(reply => reply.status()), [200, 200]);
    const persisted = await db.query('SELECT id FROM responses WHERE form_id=$1', [form.id]);
    assert.equal(persisted.rowCount, 1);
    const responseId = persisted.rows[0].id;
    const firstAttempt = await db.query('SELECT state, attempts FROM response_alerts WHERE response_id=$1', [responseId]);
    assert.deepEqual(firstAttempt.rows, [{ state:'queued', attempts:1 }]);
    assert.equal((await post({ ...valid, answers: { ...valid.answers, notes:'Different answer' } })).status(), 409);
    await expect.poll(async () => (await get()).queued).toBe(1);
    await expect.poll(() => provider.requests.length).toBe(1);
    const [first] = provider.requests;
    assert.deepEqual(first.Destination.ToAddresses, [alertRecipient]);
    assert.equal(first.FromEmailAddress, provider.config.NEANDER_EMAIL_FROM);
    assert.equal(first.ConfigurationSetName, provider.config.AWS_SES_CONFIGURATION_SET);
    const action = origin + '/responses/' + form.id;
    const { Subject, Body } = first.Content.Simple;
    assert.equal(Subject.Data, 'New Neander Lead Capture Forms response');
    assert.ok(Body.Text.Data.includes(action));
    assert.ok(Body.Html.Data.includes('href="' + action + '"'));
    for (const copy of ['A form received a new response. Sign in to view it:', 'You received this email because alerts are enabled for this form.']) {
      assert.ok(Body.Text.Data.includes(copy));
      assert.ok(Body.Html.Data.includes(copy));
    }
    assert.ok(!JSON.stringify(first).includes('Fictional private answer'));
    assert.ok(!JSON.stringify(first).includes('casey.alert@example.invalid'));
    await db.query('UPDATE response_alerts SET available_at=now() WHERE response_id=$1', [responseId]);
    await restart();
    await expect.poll(async () => (await get()).accepted).toBe(1);
    assert.deepEqual(provider.requests[1], first);
    assert.equal((await db.query('SELECT attempts,provider_id FROM response_alerts WHERE response_id=$1', [responseId])).rows[0].provider_id, 'controlled-accepted');

    assert.equal((await post({ ...valid, submissionId:randomUUID(), answers:{ email:'casey.failed@example.invalid' } })).status(), 200);
    await expect.poll(async () => (await get()).failed).toBe(1);
    await page.goto(`${origin}/responses/${form.id}`);
    await expect(page.locator('#alert-delivery')).toContainText('1 failed');
    await expect(page.locator('#alert-delivery')).toContainText('1 accepted by provider');
    await expect(page.getByText('casey.failed@example.invalid', { exact:true })).toBeVisible();
    await capture(page, 'alerts-phone-failed');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await capture(page, 'alerts-desktop-failed');

    assert.equal((await post({ ...valid, submissionId:randomUUID(), answers:{ email:'casey.unconfirmed@example.invalid' } })).status(), 200);
    await expect.poll(() => provider.requests.length).toBe(4);
    await expect.poll(async () => (await get()).unconfirmed).toBe(1);
    await restart();
    await page.reload();
    await expect(page.locator('#alert-delivery')).toContainText('1 unconfirmed');
    assert.equal(provider.requests.length, 4, 'An uncertain send must not replay after restart');

    const beforeChange = await ownerRequest('get', '/api/workspace');
    assert.equal((await beforeChange.json()).alertRecipient, alertRecipient);
    provider.responses.push({ status:429, headers:{ 'x-amzn-errortype':'TooManyRequestsException' }, body:{ message:'Fixture throttle' } });
    assert.equal((await post({ ...valid, submissionId:randomUUID(), answers:{ email:'casey.pending@example.invalid' } })).status(), 200);
    const pending = await db.query(`
      SELECT r.id FROM responses r
      WHERE r.form_id=$1 AND r.answers::jsonb->>'email'='casey.pending@example.invalid'
    `, [form.id]);
    const pendingId = pending.rows[0].id;
    const pendingState = async () =>
      (await db.query('SELECT state,attempts FROM response_alerts WHERE response_id=$1', [pendingId])).rows[0];
    await expect.poll(pendingState).toEqual({ state:'queued', attempts:1 });
    const newRecipient = 'new-owner@copper-finch.example.invalid';
    assert.equal((await ownerRequest('put', '/api/workspace', { data: {
      name:'Copper Finch studio', alertRecipient:newRecipient,
    } })).status(), 200);
    await expect.poll(async () => (await get()).enabled).toBe(false);
    assert.deepEqual(await pendingState(), { state:'failed', attempts:1 });
    assert.equal((await post({ ...valid, submissionId:randomUUID() })).status(), 200);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM responses WHERE form_id=$1', [form.id])).rows[0].count, 5);
    assert.equal(provider.requests.length, 5);
    assert.equal(provider.responses.length, 0);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM response_alerts')).rows[0].count, 4);
    const signedOut = await anonymous.newPage();
    await signedOut.goto(`${origin}/responses/${form.id}`);
    await expect(signedOut.getByRole('heading', { name:'Welcome back' })).toBeVisible();
    await signedOut.close();

    // Represent work persisted by the native SES worker before it versioned the format.
    const priorRetry = randomUUID();
    const priorInterrupted = randomUUID();
    provider.responses.push({ status:200, body:{ MessageId:'prior-native-retry' } });
    await db.query(`
      WITH added AS (
        INSERT INTO responses (id,form_id,answers,submitted_at)
        VALUES ($1,$3,'{}',now()::text), ($2,$3,'{}',now()::text)
        RETURNING id
      )
      INSERT INTO response_alerts (response_id,payload,state,attempts)
      SELECT added.id, jsonb_build_object(
        'recipient',w.alert_recipient, 'recipient_revision',w.recipient_revision,
        'form_id',$3::text, 'from',$4::text, 'configuration_set',$5::text
      ), CASE WHEN added.id=$1 THEN 'queued' ELSE 'sending' END, 1
      FROM added CROSS JOIN leadform_workspace w WHERE w.id=1
    `, [priorRetry, priorInterrupted, form.id, provider.config.NEANDER_EMAIL_FROM, provider.config.AWS_SES_CONFIGURATION_SET]);
    await restart();
    await expect.poll(() => provider.requests.length).toBe(6);
    const prior = provider.requests[5];
    assert.deepEqual(prior, {
      FromEmailAddress: first.FromEmailAddress,
      ConfigurationSetName: first.ConfigurationSetName,
      Destination: { ToAddresses: [newRecipient] },
      Content: { Simple: { Subject, Body: { Text: { Data: 'A form received a new response. Sign in to view it:\n\n' + action } } } },
    });
    const deliveryState = async id =>
      (await db.query('SELECT state,attempts FROM response_alerts WHERE response_id=$1', [id])).rows[0];
    await expect.poll(() => deliveryState(priorRetry)).toEqual({ state:'accepted', attempts:2 });
    await expect.poll(() => deliveryState(priorInterrupted)).toEqual({ state:'unconfirmed', attempts:1 });
    assert.equal(provider.requests.length, 6);

    assert.equal((await ownerRequest('put', endpoint, { data:{enabled:true} })).status(), 200);
    await verifyApiBudget({ db, origin, anonymous, form, valid });
    await verifySubmissionBudgets({ db, origin, anonymous, ownerRequest, provider });
  } finally {
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (const id of [form.id, other.id]) await ownerRequest('delete', `/api/forms/${id}`);
  }
  console.log('Email alerts verified: unconfigured and configured ownership, durable opt-in, replay isolation, private payload, controlled provider acceptance, retry after restart and terminal failure without losing responses.');
}
