import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { Pool } from 'pg';
import { initializeSchema } from '../db/schema.mjs';
import { applyResponseFilters, openEmailAlerts, openEmbedDialog, signInOwner } from './browser-journeys.mjs';
import { startControlledAlertProvider } from './verify-features.mjs';

const run = promisify(execFile);
const fixedTime = '2026-12-09T12:00:00.000Z';
const filterDate = fixedTime.slice(0, 10);
const appOrigin = 'https://leadform.example.invalid';
const studioOrigin = 'https://copper-finch.example.invalid';
const formId = 'copper-finch-workshops';
const title = 'Copper Finch workshop enquiries';
const description = 'Tell us which session you would like to join at the Copper Finch studio.';
const frames = JSON.parse(await readFile(new URL('./gallery-frames.json', import.meta.url), 'utf8'));
const targetDirectory = '.neander/screenshots';

async function availablePort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForReady(check, message) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await check().catch(() => false)) return;
    await delay(500);
  }
  throw new Error(message);
}

async function startDatabase(directory, password) {
  // Hosted capture uses Docker. Developers with PostgreSQL already installed
  // can instead start a private temporary cluster with its binary directory.
  const pgBin = process.env.LEADFORM_GALLERY_PG_BIN;
  if (pgBin) {
    const data = join(directory, 'postgres');
    const port = await availablePort();
    const options = { env: { ...process.env, TZ: 'UTC' }, timeout: 60_000 };
    const pg = (command, ...args) => run(join(pgBin, command), args, options);
    await pg('initdb', '-D', data, '--auth=trust', '--no-locale', '--encoding=UTF8', '--username=gallery');
    // Use only a private Unix socket. The temporary directory has mode 0700.
    const pgCtl = (...args) => pg('pg_ctl', '-D', data, '-w', ...args);
    const socket = directory.replaceAll("'", "'\\''");
    const close = () => pgCtl('-m', 'immediate', 'stop');
    try {
      await pgCtl('-l', join(directory, 'postgres.log'), '-o', `-h '' -k '${socket}' -p ${port}`, 'start');
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
    const url = new URL(`postgresql://gallery@localhost:${port}/postgres`);
    url.searchParams.set('host', directory);
    return { url: url.href, close };
  }

  const container = 'leadform-gallery-' + randomUUID();
  const docker = (...args) => run('docker', args, { timeout: 120_000 });
  const close = () => docker('rm', '--force', '--volumes', container);
  try {
    await docker('run', '--detach', '--name', container, '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_USER=gallery', '--env', `POSTGRES_PASSWORD=${password}`,
      '--env', 'POSTGRES_DB=gallery', 'postgres:16-alpine');
    const { stdout } = await docker('port', container, '5432/tcp');
    const address = stdout.trim();
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    await waitForReady(() => docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'gallery'),
      'The disposable gallery database did not become ready');
    return { url: `postgresql://gallery:${password}@${address}/gallery`, close };
  } catch (error) {
    await close().catch(() => {});
    if (error.code === 'ENOENT') throw new Error('The gallery requires Docker or local PostgreSQL binaries');
    throw new Error('Could not start the disposable gallery database', { cause: error.code });
  }
}

async function seedGallery(pool) {
  await initializeSchema(pool);
  const questions = [
    { id: 'name', title: 'Your name', type: 'short', required: true },
    { id: 'email', title: 'Contact email', type: 'email', required: true },
    { id: 'session', title: 'Which session interests you?', type: 'multiple', required: true,
      options: ['Printmaking workshop', 'Bookbinding workshop'], rules: { 'Printmaking workshop': 'experience' } },
    { id: 'experience', title: 'Have you tried printmaking before?', type: 'yesno', required: false },
  ];
  const design = { primary: '#5366d8', background: '#f8f7f4', text: '#1e1e20', logo: '' };
  const published = { version: 1, title, description, questions, design };
  await pool.query('INSERT INTO leadform_workspace (id,name,alert_recipient) VALUES (1,$1,$2)',
    ['Copper Finch Studio', 'owner@copper-finch.example.invalid']);
  await pool.query(`
    INSERT INTO forms (id,title,description,questions,design,created_at,updated_at,published_snapshot,
      alerts_enabled,alerts_recipient_revision)
    VALUES ($1,$2,$3,$4,$5,$6,$6,$7,true,1)
  `, [formId, title, description, JSON.stringify(questions), JSON.stringify(design), fixedTime, JSON.stringify(published)]);
  const responses = [
    ['Morgan Vale', 'morgan.vale', 'Printmaking workshop'],
    ['Taylor Imani', 'taylor.imani', 'Printmaking workshop'],
    ['Avery Reed', 'avery.reed', 'Bookbinding workshop'],
    ['Jordan Finch', 'jordan.finch', 'Bookbinding workshop'],
    ['Casey Rowan', 'casey.rowan', 'Printmaking workshop'],
  ];
  for (const [index, [name, email, session]] of responses.entries()) {
    const id = `workshop-response-${index + 1}`;
    const answers = { name, email: `${email}@example.invalid`, session };
    const submittedAt = `${index === 4 ? '2026-12-08' : filterDate}T0${9 - index}:15:00.000Z`;
    await pool.query('INSERT INTO responses (id,form_id,answers,submitted_at) VALUES ($1,$2,$3,$4)',
      [id, formId, JSON.stringify(answers), submittedAt]);
    await pool.query(`
      INSERT INTO response_alerts (response_id,payload,state,attempts,created_at,available_at,provider_id)
      VALUES ($1,'{}','accepted',1,$2,$2,$3)
    `, [id, submittedAt, `fictional-receipt-${index + 1}`]);
  }
}

const studioPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Copper Finch Studio workshops</title><link rel="stylesheet" href="/vendor/inter/index.css">
<style>
  body { margin: 0; background: #f2eee7; color: #332519; font: 16px/1.55 "Inter Variable", sans-serif; }
  header { background: #e7ddd0; padding: 18px max(32px, calc((100vw - 1160px) / 2)); font-weight: 700; font-size: 24px; }
  main { max-width: 1160px; margin: 56px auto; padding: 0 24px; display: grid; grid-template-columns: 1fr 1.15fr; gap: 64px; }
  h1 { font-size: 72px; line-height: 1; letter-spacing: -.045em; margin: 12px 0 24px; }
  @media (max-width: 760px) {
    main { grid-template-columns: minmax(0, 1fr); gap: 24px; margin: 24px auto; }
    h1 { font-size: 40px; overflow-wrap: anywhere; }
  }
  iframe { box-sizing: border-box; width: 100%; height: 650px; border: 1px solid #dacbbb; border-radius: 14px; display: block; }
</style></head><body><header>Copper Finch Studio</header><main>
  <section><p>Community workshops</p><h1>Make something together</h1>
  <p>Join a hands-on session in printmaking or bookbinding. Tell us what you’re interested in and we’ll help you find the right workshop.</p></section>
  <iframe title="Leadform response form" src="${appOrigin}/embed/${formId}"></iframe>
</main></body></html>`;

async function captureGallery(browser, localOrigin, password, directory) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1,
    locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', colorScheme: 'light',
  });
  const appFailures = [];
  context.on('weberror', event => appFailures.push(event.error().message));
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === studioOrigin + '/') {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: studioPage });
    }
    const studioFont = url.origin === studioOrigin && url.pathname.startsWith('/vendor/inter/');
    if (url.origin !== appOrigin && !studioFont) return route.abort();
    const response = await route.fetch({
      url: localOrigin + url.pathname + url.search, maxRedirects: 0,
      headers: { ...await request.allHeaders(), 'x-forwarded-proto': 'https' },
    });
    if (!response.ok()) appFailures.push(`${request.method()} ${url.pathname} ${response.status()}`);
    await route.fulfill({ response });
  });
  try {
    const page = await context.newPage();
    const studio = await context.newPage();
    const captures = [];
    const capture = async (view, name) => {
      const dimensions = frames[name];
      assert.deepEqual(Object.values(view.viewportSize()), dimensions, `Unexpected viewport for ${name}`);
      await expect(view.locator('.login-card')).toHaveCount(0);
      await view.mouse.move(0, 0);
      await view.evaluate(async () => {
        await document.fonts.load('400 16px "Inter Variable"');
        await document.fonts.ready;
        document.activeElement?.blur();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const screenshot = await view.screenshot({
        path: join(directory, name), animations: 'disabled', caret: 'hide', scale: 'css',
        style: '.share-dialog textarea { font-family: "Liberation Mono", monospace; }',
      });
      assert.deepEqual([screenshot.readUInt32BE(16), screenshot.readUInt32BE(20)], dimensions);
      assert.ok(!captures.some(previous => previous.equals(screenshot)), `Duplicate gallery image: ${name}`);
      captures.push(screenshot);
      assert.equal(Object.keys(frames)[captures.length - 1], name, 'Keep manifest capture order');
    };
    await page.clock.setFixedTime(new Date(fixedTime));
    await studio.clock.setFixedTime(new Date(fixedTime));
    // Use fixed fixture IDs and render the form without generating any submission or question IDs.
    await signInOwner(page, appOrigin, password);
    const resultsPath = appOrigin + '/responses/' + formId;
    const filters = { search: 'Printmaking', from: filterDate, to: filterDate };
    const verifyFilteredResults = async () => {
      await applyResponseFilters(page, filters);
      await expect(page.locator('#response-count')).toHaveText('2 matching responses');
      await expect(page.getByText('Morgan Vale', { exact: true })).toBeVisible();
      await expect(page.getByText('Taylor Imani', { exact: true })).toBeVisible();
      await expect(page.getByText('Casey Rowan', { exact: true })).toHaveCount(0);
    };

    await page.goto(resultsPath);
    await verifyFilteredResults();
    await capture(page, 'cover.png');

    await page.goto(appOrigin + '/edit/' + formId);
    await expect(page.getByLabel('Form title')).toHaveValue(title);
    await expect(page.getByRole('button', { name: 'Embed on website' })).toBeEnabled();
    await capture(page, 'form-editor.png');

    const embed = await openEmbedDialog(page);
    await expect(embed.getByLabel('Embed code')).toHaveValue(new RegExp(appOrigin + '/embed/' + formId));
    await capture(page, 'embed-setup.png');

    await studio.goto(studioOrigin);
    const respondent = studio.frameLocator('iframe');
    await expect(respondent.getByRole('heading', { name: title })).toBeVisible();
    await expect(respondent.getByLabel('Your name')).toBeVisible();
    await respondent.locator('body').evaluate(async () => {
      await document.fonts.load('400 16px "Inter Variable"');
      await document.fonts.ready;
    });
    await capture(studio, 'embedded-form.png');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(resultsPath);
    await verifyFilteredResults();
    const firstResult = page.getByText('Morgan Vale', { exact: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('#active-response-filters')).toBeInViewport();
    await expect(firstResult).toBeInViewport();
    await capture(page, 'filtered-responses.png');

    await page.goto(resultsPath);
    const alerts = await openEmailAlerts(page);
    await expect(alerts).toBeInViewport({ ratio: 1 });
    await expect(alerts.getByRole('checkbox', { name: 'Email me about new responses' })).toBeChecked();
    await expect(alerts.getByRole('status')).toHaveText('0 queued · 5 accepted by provider');
    await capture(page, 'response-alerts.png');
    assert.deepEqual(appFailures, []);
    assert.equal(captures.length, Object.keys(frames).length);
  } finally {
    await context.close();
  }
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'leadform-gallery-'));
  const password = randomBytes(24).toString('hex');
  let database, provider, server, browser;
  try {
    await run('npm', ['run', 'build'], { timeout: 60_000 });
    database = await startDatabase(directory, password);
    const pool = new Pool({ connectionString: database.url, connectionTimeoutMillis: 5_000 });
    try {
      await seedGallery(pool);
    } finally {
      await pool.end();
    }

    provider = await startControlledAlertProvider();
    const port = await availablePort();
    const localOrigin = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ['server.js'], {
      env: {
        NODE_ENV: 'production', TZ: 'UTC', PORT: String(port), LEADFORM_LISTEN_HOST: '127.0.0.1',
        APP_ORIGIN: appOrigin, DATABASE_URL: database.url, OWNER_PASSWORD: password,
        SESSION_SECRET: randomBytes(32).toString('hex'),
        ...provider.config, ...provider.sdkEnvironment('127.0.0.1'),
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    await waitForReady(async () => (await fetch(localOrigin + '/ready', { signal: AbortSignal.timeout(1_000) })).ok,
      'The gallery app did not become ready');
    browser = await chromium.launch();
    await captureGallery(browser, localOrigin, password, directory);
    assert.equal(provider.requests.length, 0, 'Capturing the gallery must not send mail');
    await mkdir(targetDirectory, { recursive: true });
    for (const name of Object.keys(frames)) await copyFile(join(directory, name), join(targetDirectory, name));
    console.log(`Captured ${Object.keys(frames).length} Leadform gallery images.`);
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        if (server?.exitCode === null && server.signalCode === null) {
          const stopped = once(server, 'exit');
          server.kill();
          await stopped;
        }
      } finally {
        try {
          await Promise.all([provider?.close(), database?.close()]);
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
}

await main();
