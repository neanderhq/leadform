import assert from 'node:assert/strict';
import { readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { readPublisherLink } from './publisher-fixture.mjs';

export async function verifyFirstUse({ browser, origin, ownerEmail, ownerPassword, restart, publisher, db, schema }) {
  const captures = process.env.LEADFORM_TEST_CAPTURE_DIR;
  const recordings = process.env.LEADFORM_TEST_VIDEO_DIR;
  const workspace = 'Harbor Studio';
  const title = 'Workshop enquiry';
  const question = 'What should we prepare?';
  const answer = 'Bring extra pencils';
  const record = recordings ? { recordVideo: { dir: recordings } } : {};
  const owner = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read','clipboard-write'], ...record });
  const external = await browser.newContext({ viewport: { width: 375, height: 812 }, ...record });
  const page = await owner.newPage();
  const response = await external.newPage();
  const snap = async (view, name) => {
    if (captures) await view.screenshot({ path: join(captures, name + '.png'), animations: 'disabled' });
    if (recordings) await delay(1200);
  };
  const saveWorkspace = async data => {
    const state = await (await owner.request.get(origin + '/api/session')).json();
    return owner.request.put(origin + '/api/workspace', { headers: { origin, 'x-csrf-token': state.csrfToken }, data });
  };

  try {
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Set up Neander Lead Capture Forms' })).toBeVisible();
    await snap(page, 'first-use-desktop-entry');
    assert.equal((await external.request.get(origin + '/api/workspace')).status(), 401);
    assert.equal((await external.request.put(origin + '/api/workspace', { data: { name: 'Outside actor' } })).status(), 401);
    const email = page.getByLabel('Email address', { exact: true });
    await email.fill('wrong-owner@example.test');
    await page.getByRole('button', { name: 'Send sign-in link' }).click();
    await expect(page.getByRole('status')).toContainText('receive a sign-in link');
    assert.equal(await readPublisherLink('wrong-owner@example.test'), undefined);
    await email.fill(ownerEmail);
    await page.getByRole('button', { name: 'Send sign-in link' }).click();
    await expect(page.getByRole('status')).toContainText('receive a sign-in link');
    const code = (await readPublisherLink(ownerEmail))?.oobCode;
    assert.ok(code);
    await page.goto(origin + '/?oobCode=' + encodeURIComponent(code));
    await email.fill('wrong-owner@example.test');
    await page.getByLabel('Password', { exact: true }).fill(ownerPassword);
    await page.getByRole('button', { name: 'Create owner account' }).click();
    await expect(page.getByRole('alert')).toContainText('Use the email address you published with in Neander');

    const state = await (await owner.request.get(origin + '/api/session')).json();
    const headers = { origin, 'x-csrf-token': state.csrfToken };
    const setupUrl = origin + '/api/owner/setup';
    const postSetup = (email, code, timeout = 15_000) =>
      owner.request.post(setupUrl, { headers, data: { code, email, password: ownerPassword }, timeout });
    const rejectedLink = await postSetup(ownerEmail, 'invalid-fixture-sign-in-code');
    assert.equal(rejectedLink.status(), 401);
    assert.deepEqual(await rejectedLink.json(), { error: 'This sign-in link is invalid or expired. Request a new link.' });
    const rejectedSession = await owner.request.get(origin + '/api/session');
    assert.equal(rejectedSession.status(), 200);
    const { owner: signedIn, ownerReady } = await rejectedSession.json();
    assert.equal(signedIn, false);
    assert.equal(ownerReady, false);
    const { rowCount: rejectedOwnerCount } = await db.query(`SELECT 1 FROM ${schema}.leadform_owner`);
    assert.equal(rejectedOwnerCount, 0);

    const setupCapacity = 4;
    const heldFailures = publisher.holdResponses();
    const failedSetups = Promise.allSettled(Array.from({ length: setupCapacity }, () =>
      postSetup('wrong-owner@example.test', code)));
    try {
      await expect.poll(() => heldFailures.pending, { timeout: 4_000 }).toBe(setupCapacity);
      const overflow = await postSetup('wrong-owner@example.test', code, 2_000);
      assert.equal(overflow.status(), 503);
      assert.deepEqual(await overflow.json(), { error: 'Owner setup is busy. Try again in a moment.' });
      assert.equal(heldFailures.pending, setupCapacity);
      const { rows: [activity] } = await db.query(`
        SELECT count(*)::int AS connections, count(xact_start)::int AS transactions
        FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1
      `, [schema]);
      assert.ok(activity.connections > 0);
      assert.equal(activity.transactions, 0);
      const unrelated = await external.request.get(origin + '/api/public/forms/first-use', { timeout: 2_000 });
      assert.equal(unrelated.status(), 404);
      assert.deepEqual(await unrelated.json(), { error: 'Form not found' });
    } finally {
      heldFailures.release();
      await failedSetups;
    }
    for (const failure of await failedSetups) {
      if (failure.status === 'rejected') throw failure.reason;
      assert.equal(failure.value.status(), 403);
      assert.deepEqual(await failure.value.json(), { error: 'Use the email address you published with in Neander.' });
    }

    const secondLink = await owner.request.post(origin + '/api/owner/setup-link', { headers, data: { email: ownerEmail } });
    assert.equal(secondLink.status(), 200);
    const secondCode = (await readPublisherLink(ownerEmail))?.oobCode;
    assert.ok(secondCode && secondCode !== code);
    await email.fill(ownerEmail);
    const heldVerified = publisher.holdResponses();
    const completed = Promise.allSettled([
      page.waitForResponse(result => result.url() === setupUrl && result.request().method() === 'POST', { timeout: 15_000 }),
      postSetup(ownerEmail, secondCode),
    ]);
    try {
      await page.getByRole('button', { name: 'Create owner account' }).click();
      await expect.poll(() => heldVerified.pending, { timeout: 4_000 }).toBe(2);
    } finally {
      heldVerified.release();
      await completed;
    }
    const setups = await completed;
    const statuses = setups.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value.status();
    });
    assert.deepEqual(statuses.sort((a, b) => a - b), [200, 409]);
    const { rows: owners } = await db.query(`SELECT email FROM ${schema}.leadform_owner`);
    assert.deepEqual(owners, [{ email: ownerEmail }]);
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible();
    await snap(page, 'first-use-desktop-setup');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    const name = page.getByLabel('Workspace name');
    await expect(name).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Create workspace' })).toBeFocused();
    assert.equal(await page.evaluate(() => document.activeElement.matches(':focus-visible')), true);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Enter a workspace name');
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toBeFocused();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    await snap(page, 'first-use-phone-error');

    await page.keyboard.type(workspace);
    await page.keyboard.press('Enter');
    const create = page.getByRole('button', { name: 'Create your first form' });
    await expect(create).toBeFocused();
    await expect(page.getByText(workspace, { exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    await snap(page, 'first-use-phone-empty');
    assert.equal((await saveWorkspace({ name: 'Former setup tab', initial: true })).status(), 409);
    assert.equal((await (await owner.request.get(origin + '/api/workspace')).json()).name, workspace);
    await page.keyboard.press('Enter');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByRole('heading', { name: 'Edit form' })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    await page.getByLabel('Form title').fill(title);
    await page.getByRole('button', { name: 'Add question' }).click();
    await page.getByRole('textbox', { name: 'Question 1 text' }).fill(question);
    await page.getByRole('checkbox', { name: 'Required' }).check();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.locator('#save-state')).toHaveText('Saved');
    assert.equal((await external.request.get(origin + '/api/public/forms/' + id)).status(), 404);
    const results = origin + '/responses/' + id;
    await page.goto(results);
    await expect(page.getByRole('heading', { name: 'No responses yet' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    await snap(page, 'first-use-desktop-no-response');
    await page.getByRole('button', { name: 'Edit form' }).click();
    await expect(page.getByRole('textbox', { name: 'Question 1 text' })).toHaveValue(question);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.locator('#publication-state')).toHaveText('Published');
    await page.reload();
    await page.getByRole('button', { name: 'Copy link', exact: true }).click();
    const publicLink = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(publicLink, origin + '/f/' + id);
    await snap(page, 'first-use-desktop-published');

    await response.goto(publicLink);
    const input = response.getByRole('textbox', { name: question });
    await expect(input).toBeFocused();
    await response.keyboard.press('Enter');
    await expect(response.getByRole('alert')).toHaveText('This question is required');
    await expect(input).toBeFocused();
    assert.equal(await response.evaluate(() => document.documentElement.scrollWidth), 375);
    await snap(response, 'first-use-phone-respondent-error');
    await response.keyboard.type(answer);
    await response.keyboard.press('Enter');
    await expect(response.getByRole('heading', { name: 'Thank you' })).toBeFocused();
    await snap(response, 'first-use-phone-respondent-done');
    assert.equal((await external.request.get(origin + '/api/forms/' + id + '/responses')).status(), 401);
    assert.equal((await external.request.post(origin + '/api/forms/' + id + '/responses/query', { data: { exportAll: true } })).status(), 401);

    await page.goto(results);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await restart();
    await page.reload();
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const stored = await (await owner.request.get(origin + '/api/forms/' + id + '/responses')).json();
    assert.equal(stored.responses.length, 1);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const file = await download;
    const csv = await readFile(await file.path(), 'utf8');
    assert.equal(csv.trim().split('\r\n').length, 2);
    assert.ok(csv.includes(question) && csv.includes(answer));
    await snap(page, 'first-use-desktop-results');
    await page.goto(origin);
    await expect(page.getByText(workspace, { exact: true })).toBeVisible();
    await expect(page.getByText('1 response', { exact: false })).toBeVisible();
    console.log('First use verified: empty migrated workspace, owner validation, private draft, keyboard-only respondent, persisted Results and CSV after restart.');
  } finally {
    const clips = [[page.video(), 'first-use-owner.webm'], [response.video(), 'first-use-respondent.webm']];
    await Promise.all([owner.close(), external.close()]);
    if (recordings) {
      for (const [clip, name] of clips) if (clip) await rename(await clip.path(), join(recordings, name));
    }
  }
}
