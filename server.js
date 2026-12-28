import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { isIP } from 'node:net';
import { calculateEstimate, campaignValue, defaultFollowUpQueue, maxFollowUpRules, maxQueueNameLength, readCampaign, routingChoices, validEmail, validateEstimateRule } from './public/validation.js';
import { Pool } from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { initializeSchema } from './db/schema.mjs';
import { createResponseAlerts } from './response-alerts.js';
import { AppError, sendPublisherLink, verifyPublisher } from './publisher.js';
import { checkOwnerPassword, hashOwnerPassword } from './owner-auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.join(__dirname, 'public');
for (const name of ['DATABASE_URL', 'SESSION_SECRET', 'APP_ORIGIN']) {
  if (!process.env[name]) throw new Error(`${name} is required`);
}
const appUrl = new URL(process.env.APP_ORIGIN);
const appOrigin = appUrl.origin;
const loopback = appUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
const embedAncestors = loopback
  ? 'https: http://localhost:* http://127.0.0.1:*'
  : 'https:';
const pgPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
const postgresSql = sql => {
  let parameterIndex = 0;
  return sql.replace(/\?/g, () => `$${++parameterIndex}`);
};
const db = {
  async get(sql, values = []) { return (await pgPool.query(postgresSql(sql), values)).rows[0]; },
  async all(sql, values = []) { return (await pgPool.query(postgresSql(sql), values)).rows; },
  async run(sql, values = []) { return { changes: (await pgPool.query(postgresSql(sql), values)).rowCount }; }
};
const validRecipient = address => validEmail(address) && !/[\u0000-\u0020\u007f<>,;"]/.test(address);
const alerts = createResponseAlerts(pgPool, appOrigin);
const sessionSecret = process.env.SESSION_SECRET;
const sessionStore = new (connectPgSimple(session))({ pool: pgPool, tableName: 'leadform_sessions', createTableIfMissing: false });
const app = express();
let ready = false;
app.get('/ready', (_req, res) => {
  res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).end();
});
app.use((_req, res, next) => {
  if (!ready) return res.status(503).end();
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
app.set('trust proxy', 1);
// Page shells, scripts, fonts and images are static; only API calls count toward the per-minute budget.
app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use(session({
  name: 'leadform.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  ...(sessionStore ? { store: sessionStore } : {}),
  cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
const protectMutation = (req, res, next) => {
  if (req.get('origin') !== appOrigin || !req.session.csrfToken || req.get('x-csrf-token') !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Request origin or CSRF token rejected' });
  }
  next();
};
const ownerOnly = (req, res, next) => {
  if (!req.session.owner) return res.status(401).json({ error: 'Owner login required' });
  return ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : protectMutation(req, res, next);
};
const loginLimit = rateLimit({ windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false });
const publisherLinkLimit = rateLimit({ windowMs: 15 * 60_000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false });
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const now = () => new Date().toISOString();
const defaultRouting = { defaultQueue: defaultFollowUpQueue, rules: [] };
const parseForm = ({ published_snapshot, alerts_recipient_revision: _recipientRevision, ...row }) => ({
  ...row,
  ...(row.response_count === undefined ? {} : { response_count: Number(row.response_count) }),
  questions: JSON.parse(row.questions),
  design: JSON.parse(row.design),
  follow_up_routing: row.follow_up_routing ?? defaultRouting,
  estimate_rule: row.estimate_rule ?? null,
  published_version: published_snapshot?.version ?? null
});

function ownerSession(req, res) {
  req.session.regenerate(error => {
    if (error) return res.status(500).json({ error: 'Unable to create owner session' });
    req.session.owner = true;
    req.session.save(saveError => saveError ? res.status(500).json({ error: 'Unable to create owner session' }) : res.json({ ok: true }));
  });
}
async function readOwner() {
  return db.get('SELECT email,password_hash FROM leadform_owner WHERE id=1');
}
const normalizeAddress = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
app.post('/api/login', protectMutation, loginLimit, asyncRoute(async (req, res) => {
  const { username, password } = req.body || {};
  const owner = await readOwner();
  const matches = await checkOwnerPassword(password, owner?.password_hash);
  if (!owner || !matches || normalizeAddress(username) !== (owner.email ?? 'admin')) {
    return res.status(401).json({ error: 'Incorrect username or password' });
  }
  ownerSession(req, res);
}));

function publisherAction(handler) {
  return asyncRoute(async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error instanceof AppError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });
}

app.post('/api/owner/setup-link', protectMutation, publisherLinkLimit, publisherAction(async (req, res) => {
  const email = normalizeAddress(req.body?.email);
  if (!validRecipient(email)) throw new AppError('Enter a valid email address.', 400);
  if (await readOwner()) throw new AppError('This workspace already has an owner. Sign in to continue.', 409);
  await sendPublisherLink(email, appOrigin);
  res.json({ message: 'If this is the publisher’s email, you’ll receive a sign-in link.' });
}));

const maxPendingOwnerSetups = 4;
let pendingOwnerSetups = 0;
app.post('/api/owner/setup', protectMutation, loginLimit, publisherAction(async (req, res) => {
  const { password, code } = req.body || {};
  const email = normalizeAddress(req.body?.email);
  if (!validRecipient(email)) throw new AppError('Enter a valid email address.', 400);
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new AppError('Choose a password of 12 to 128 characters.', 400);
  }
  if (typeof code !== 'string' || !code || code.length > 2048) throw new AppError('Open the sign-in link sent to your email.', 401);
  const ownerExists = () => new AppError('This workspace already has an owner. Sign in to continue.', 409);
  if (await readOwner()) throw ownerExists();
  if (pendingOwnerSetups >= maxPendingOwnerSetups) throw new AppError('Owner setup is busy. Try again in a moment.', 503);
  pendingOwnerSetups++;
  try {
    const uid = await verifyPublisher(email, code);
    const passwordHash = await hashOwnerPassword(password);
    await updateWorkspaceSettings(async client => {
      if ((await client.query('SELECT 1 FROM leadform_owner WHERE id=1')).rowCount) throw ownerExists();
      await client.query(
        'INSERT INTO leadform_owner(id,email,managed_uid,password_hash) VALUES(1,$1,$2,$3)',
        [email, uid, passwordHash],
      );
    });
  } finally {
    pendingOwnerSetups--;
  }
  ownerSession(req, res);
}));
app.post('/api/logout', ownerOnly, (req, res) => req.session.destroy(() => {
  res.clearCookie('leadform.sid', { httpOnly: true, sameSite: 'lax', secure: req.secure });
  res.json({ ok: true });
}));
app.get('/api/session', asyncRoute(async (req, res) => {
  const owner = await readOwner();
  req.session.csrfToken ||= crypto.randomBytes(32).toString('hex');
  res.json({ owner: Boolean(req.session.owner), ownerReady: Boolean(owner), legacyOwner: owner?.email === null,
    showDefaults: false, csrfToken: req.session.csrfToken });
}));

async function inTransaction(work) {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function updateWorkspaceSettings(work) {
  return inTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('leadform-workspace-settings'))");
    return work(client);
  });
}

async function adoptLegacyOwner(password) {
  if (!password) return;
  await updateWorkspaceSettings(async client => {
    const existing = await client.query('SELECT 1 FROM leadform_owner WHERE id=1');
    if (existing.rowCount) return;
    const legacyUse = await client.query(`
      SELECT 1 WHERE EXISTS (SELECT 1 FROM leadform_workspace)
        OR EXISTS (SELECT 1 FROM leadform_sessions WHERE sess->>'owner'='true')
        OR EXISTS (SELECT 1 FROM forms WHERE id NOT LIKE 'sample-%' OR updated_at<>created_at)
    `);
    if (!legacyUse.rowCount) return;
    await client.query('INSERT INTO leadform_owner(id,password_hash) VALUES(1,$1)', [await hashOwnerPassword(password)]);
  });
}

async function adoptLegacyAlertRecipient(recipient) {
  // The legacy runtime value was the authorization for opted-in forms. An
  // address in an old delivery receipt only describes a past send.
  if (!validRecipient(recipient)) return;
  await updateWorkspaceSettings(async client => {
    const pending = await client.query('SELECT 1 FROM forms WHERE alerts_enabled AND alerts_recipient_revision IS NULL LIMIT 1');
    if (!pending.rowCount) return;
    await client.query(`
      INSERT INTO leadform_workspace (id,name,alert_recipient) VALUES (1,'Workspace',$1)
      ON CONFLICT (id) DO NOTHING
    `, [recipient]);
    await client.query(`
      UPDATE forms SET alerts_recipient_revision=w.recipient_revision
      FROM leadform_workspace w
      WHERE w.id=1 AND w.alert_recipient=$1 AND forms.alerts_enabled AND forms.alerts_recipient_revision IS NULL
    `, [recipient]);
  });
}

const workspaceView = workspace => ({
  name: workspace?.name ?? null,
  alertRecipient: workspace?.alert_recipient ?? '',
  emailAvailable: alerts.available,
});
app.get('/api/workspace', ownerOnly, asyncRoute(async (_req, res) => {
  res.json(workspaceView(await db.get('SELECT name,alert_recipient FROM leadform_workspace WHERE id=1')));
}));
app.put('/api/workspace', ownerOnly, asyncRoute(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const recipient = typeof req.body?.alertRecipient === 'string' ? req.body.alertRecipient.trim() : '';
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) {
    return res.status(400).json({ error: 'Enter a workspace name between 1 and 80 characters.', field: 'name' });
  }
  if ((req.body?.alertRecipient !== undefined && typeof req.body.alertRecipient !== 'string')
      || (recipient && !validRecipient(recipient))) {
    return res.status(400).json({ error: 'Enter one valid email address or leave it blank.', field: 'alertRecipient' });
  }
  const workspace = await updateWorkspaceSettings(async client => {
    const { rows: [previous] } = await client.query('SELECT * FROM leadform_workspace WHERE id=1');
    // A second initial setup can't replace a workspace created in another tab.
    if (req.body?.initial === true && previous) return null;
    const nextRecipient = req.body?.alertRecipient === undefined ? previous?.alert_recipient ?? null : recipient || null;
    const changed = previous && nextRecipient !== previous.alert_recipient;
    const { rows: [saved] } = await client.query(`
      INSERT INTO leadform_workspace (id,name,alert_recipient) VALUES (1,$1,$2)
      ON CONFLICT (id) DO UPDATE SET name=$1,alert_recipient=$2,
        recipient_revision=leadform_workspace.recipient_revision+$3
      RETURNING name,alert_recipient
    `, [name, nextRecipient, changed ? 1 : 0]);
    if (changed) {
      await client.query(`
        UPDATE forms SET alerts_enabled=false,alerts_recipient_revision=NULL
        WHERE alerts_enabled AND alerts_recipient_revision IS NOT NULL
      `);
      await client.query("UPDATE response_alerts SET state='failed' WHERE state='queued'");
    }
    return saved;
  });
  if (!workspace) return res.status(409).json({ error: 'This workspace is already set up. Return to your forms.' });
  res.json(workspaceView(workspace));
}));

app.get('/api/forms', ownerOnly, asyncRoute(async (_req, res) => {
  const rows = await db.all(`SELECT f.*, (SELECT COUNT(*) FROM responses r WHERE r.form_id=f.id) AS response_count FROM forms f ORDER BY f.created_at DESC`);
  res.json(rows.map(parseForm));
}));
app.post('/api/forms', ownerOnly, asyncRoute(async (req, res) => {
  const id = crypto.randomUUID();
  const timestamp = now();
  const title = String(req.body?.title || 'Untitled form').slice(0, 200);
  await db.run('INSERT INTO forms (id,title,description,questions,design,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [id, title, '', '[]', JSON.stringify(defaultDesign), timestamp, timestamp]);
  res.status(201).json(parseForm(await db.get('SELECT * FROM forms WHERE id=?', [id])));
}));
const defaultDesign = { primary: '#171717', background: '#ffffff', text: '#171717', logo: '' };
const questionTypes = new Set(['short', 'email', 'number', 'multiple', 'yesno', 'rating']);
const isValidDesign = design => {
  if (!design || typeof design !== 'object' || Array.isArray(design)) return false;
  if (![design.primary, design.background, design.text].every(color => typeof color === 'string' && /^#[\da-f]{6}$/i.test(color))) return false;
  if (typeof design.logo !== 'string') return false;
  if (!design.logo) return true;
  try { return ['http:', 'https:'].includes(new URL(design.logo).protocol); } catch { return false; }
};
const validateQuestions = questions => {
  const invalid = (error, questionIndex) => ({ valid: false, error, questionIndex });
  if (!Array.isArray(questions) || questions.length > 100) return invalid('Invalid question configuration');
  const ids = new Set();
  for (const [index, question] of questions.entries()) {
    if (!question || typeof question !== 'object' || Array.isArray(question)) return invalid('Invalid question configuration', index);
    if (typeof question.id !== 'string' || !question.id || ids.has(question.id)) return invalid('Invalid question configuration', index);
    if (!questionTypes.has(question.type) || typeof question.title !== 'string' || typeof question.required !== 'boolean') return invalid('Invalid question configuration', index);
    if (question.title.length > 500) return invalid('Invalid question configuration', index);
    if (question.type === 'multiple') {
      const options = question.options;
      const normalized = Array.isArray(options) ? options.map(option => typeof option === 'string' ? option.trim() : '') : [];
      if (!Array.isArray(options) || !options.length || options.length > 50 || normalized.some(option => !option) || new Set(normalized).size !== normalized.length) {
        return invalid(`Question ${index + 1}: choice options must be unique and not empty`, index);
      }
    }
    if (['multiple', 'yesno'].includes(question.type)) {
      const allowedChoices = question.type === 'multiple' ? question.options : ['Yes', 'No'];
      if (question.rules !== undefined && (!question.rules || typeof question.rules !== 'object' || Array.isArray(question.rules))) return invalid(`Question ${index + 1}: invalid branch rules`, index);
      for (const [choice, target] of Object.entries(question.rules || {})) {
        if (!allowedChoices.includes(choice) || (target !== '' && target !== 'default' && target !== 'end' && typeof target !== 'string')) return invalid(`Question ${index + 1}: invalid branch rules`, index);
      }
      if (question.defaultNext !== undefined && question.defaultNext !== '' && question.defaultNext !== 'end' && typeof question.defaultNext !== 'string') return invalid(`Question ${index + 1}: invalid default destination`, index);
    }
    ids.add(question.id);
  }
  const indexes = new Map(questions.map((question, index) => [question.id, index]));
  for (const [index, question] of questions.entries()) {
    if (!['multiple', 'yesno'].includes(question.type)) continue;
    const validTarget = target => target === '' || target === 'end' || (indexes.has(target) && indexes.get(target) > index);
    for (const target of Object.values(question.rules || {})) {
      if (target === 'default' || validTarget(target)) continue;
      return invalid(`Question ${index + 1}: branch destinations must be later questions or End`, index);
    }
    if (!validTarget(question.defaultNext)) return invalid(`Question ${index + 1}: branch destinations must be later questions or End`, index);
  }
  return { valid: true };
};
const validQueueName = name => typeof name === 'string' && name.length > 0
  && name.length <= maxQueueNameLength && !/[\u0000-\u001f\u007f]/.test(name);

function validateRouting(routing, questions) {
  if (!routing || typeof routing.defaultQueue !== 'string' || !Array.isArray(routing.rules)
      || routing.rules.length > maxFollowUpRules) {
    return { error: `Configure a default queue and up to ${maxFollowUpRules} routing rules.` };
  }
  const defaultQueue = routing.defaultQueue.trim();
  if (!validQueueName(defaultQueue)) return { error: 'Enter a valid default queue name.' };
  const rules = [];
  const questionById = new Map(questions.map(question => [question.id, question]));
  const matches = new Set();
  for (const [index, rule] of routing.rules.entries()) {
    const label = `Follow-up rule ${index + 1}`;
    const question = questionById.get(rule?.questionId);
    if (!routingChoices(question).includes(rule?.choice)) {
      return { error: `${label}: select an available choice answer.` };
    }
    const queue = typeof rule.queue === 'string' ? rule.queue.trim() : '';
    if (!validQueueName(queue)) return { error: `${label}: enter a valid queue name.` };
    const key = JSON.stringify([rule.questionId, rule.choice]);
    if (matches.has(key)) return { error: `${label}: this choice already has a queue.` };
    matches.add(key);
    rules.push({ questionId: rule.questionId, choice: rule.choice, queue });
  }
  return { routing: { defaultQueue, rules } };
}
app.get('/api/forms/:id', ownerOnly, asyncRoute(async (req, res) => {
  const row = await db.get('SELECT * FROM forms WHERE id=?', [req.params.id]);
  row ? res.json(parseForm(row)) : res.status(404).json({ error: 'Form not found' });
}));
app.put('/api/forms/:id', ownerOnly, asyncRoute(async (req, res) => {
  const { title, description, questions, design, follow_up_routing, capture_campaign, estimate_rule } = req.body || {};
  if (capture_campaign !== undefined && typeof capture_campaign !== 'boolean') {
    return res.status(400).json({ error: 'Campaign capture must be enabled or disabled.' });
  }
  const validation = validateQuestions(questions);
  if (!validation.valid) return res.status(400).json({ error: validation.error, ...(validation.questionIndex === undefined ? {} : { questionIndex: validation.questionIndex }) });
  if (!isValidDesign(design)) return res.status(400).json({ error: 'Invalid design configuration' });
  const savedDesign = { ...defaultDesign, ...design };
  const result = await inTransaction(async client => {
    const { rows: [current] } = await client.query(
      'SELECT follow_up_routing, estimate_rule FROM forms WHERE id=$1 FOR NO KEY UPDATE', [req.params.id],
    );
    if (!current) return { status: 404, error: 'Form not found' };
    const { routing, error } = validateRouting(
      follow_up_routing === undefined ? current.follow_up_routing ?? defaultRouting : follow_up_routing,
      questions,
    );
    if (error) return { status: 400, error };
    const estimate = validateEstimateRule(estimate_rule === undefined ? current.estimate_rule : estimate_rule, questions);
    if (estimate.error) return { status: 400, error: estimate.error };
    const { rows: [row] } = await client.query(
      `UPDATE forms SET title=$1,description=$2,questions=$3,design=$4,follow_up_routing=$5,
        capture_campaign=COALESCE($6,capture_campaign),updated_at=$7,estimate_rule=$8,draft_version=draft_version+1
        WHERE id=$9 RETURNING *`,
      [String(title || 'Untitled form').slice(0, 200), String(description || '').slice(0, 2000), JSON.stringify(questions), JSON.stringify(savedDesign), JSON.stringify(routing), capture_campaign ?? null, now(), estimate.rule ? JSON.stringify(estimate.rule) : null, req.params.id],
    );
    return { row };
  });
  return result.row ? res.json(parseForm(result.row)) : res.status(result.status).json({ error: result.error });
}));
app.post('/api/forms/:id/publish', ownerOnly, asyncRoute(async (req, res) => {
  const version = req.body?.version;
  if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) {
    return res.status(400).json({ error: 'A saved draft version is required' });
  }
  const row = await db.get(`
    UPDATE forms SET published_snapshot=jsonb_build_object(
      'version', draft_version, 'title', title, 'description', description,
      'questions', questions::jsonb, 'design', design::jsonb, 'follow_up_routing', follow_up_routing,
      'capture_campaign', capture_campaign, 'estimate_rule', estimate_rule
    )
    WHERE id=? AND draft_version=? AND jsonb_array_length(questions::jsonb)>0
    RETURNING *
  `, [req.params.id, version]);
  if (row) return res.json(parseForm(row));
  const current = await db.get('SELECT draft_version FROM forms WHERE id=?', [req.params.id]);
  if (!current) return res.status(404).json({ error: 'Form not found' });
  if (current.draft_version !== version) {
    return res.status(409).json({ error: 'The saved draft changed. Reload it before publishing.' });
  }
  return res.status(400).json({ error: 'Add at least one question before publishing' });
}));
app.delete('/api/forms/:id', ownerOnly, asyncRoute(async (req, res) => {
  const result = await db.run('DELETE FROM forms WHERE id=?', [req.params.id]);
  result.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Form not found' });
}));

const responsePageSize = 20;
const responseExportMaxRows = 500;
const responseExportMaxMiB = 8;
const responseExportMaxBytes = responseExportMaxMiB * 1024 * 1024;
const validResponsePage = page => Number.isSafeInteger(page) && page >= 1 && page <= 1000000;
const formatResponse = row => ({
  id: row.id, answers: JSON.parse(row.answers), submittedAt: row.submitted_at,
  queue: row.follow_up_queue, handledAt: row.handled_at,
  campaign: row.campaign_attribution ?? {},
  ...(row.estimate ? { estimate: row.estimate } : {}),
});

app.get('/api/forms/:id/responses', ownerOnly, asyncRoute(async (req, res) => {
  const { page: rawPage = '1' } = req.query;
  const page = typeof rawPage === 'string' && /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : NaN;
  if (!validResponsePage(page)) {
    return res.status(400).json({ error: 'Invalid response page.' });
  }
  const form = await db.get('SELECT published_snapshot FROM forms WHERE id=?', [req.params.id]);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  const rows = await db.all(`
    SELECT r.id, r.answers, r.submitted_at, r.follow_up_queue, r.handled_at, r.campaign_attribution, r.estimate
    FROM (
      SELECT id, submitted_at FROM responses WHERE form_id=?
      ORDER BY submitted_at DESC, id DESC LIMIT ? OFFSET ?
    ) AS response_page JOIN responses r USING (id)
    ORDER BY response_page.submitted_at DESC, response_page.id DESC
  `, [req.params.id, responsePageSize + 1, (page - 1) * responsePageSize]);
  res.json({
    questions: form.published_snapshot?.questions ?? [],
    responses: rows.slice(0, responsePageSize).map(formatResponse),
    pageSize: responsePageSize,
    hasMore: rows.length > responsePageSize,
  });
}));

app.put('/api/forms/:id/responses/:responseId/handled', ownerOnly, asyncRoute(async (req, res) => {
  const row = await db.get(`
    UPDATE responses SET handled_at=COALESCE(handled_at, statement_timestamp())
    WHERE form_id=? AND id=? RETURNING handled_at
  `, [req.params.id, req.params.responseId]);
  return row ? res.json({ handledAt: row.handled_at }) : res.status(404).json({ error: 'Response not found' });
}));

const isUtcDay = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

app.post('/api/forms/:id/responses/query', ownerOnly, asyncRoute(async (req, res) => {
  const { search = '', from = '', to = '', queue = '', source = '', page = 1, exportAll = false } = req.body ?? {};
  if (typeof search !== 'string' || search.length > 200 || search.includes(String.fromCharCode(0))) {
    return res.status(400).json({ error: 'Enter search text of up to 200 characters.' });
  }
  if (typeof from !== 'string' || typeof to !== 'string' || (from && !isUtcDay(from)) || (to && !isUtcDay(to))) {
    return res.status(400).json({ error: 'Enter valid UTC dates.' });
  }
  if (from && to && from > to) return res.status(400).json({ error: 'End date must be on or after start date.' });
  if (!validResponsePage(page) || typeof exportAll !== 'boolean') {
    return res.status(400).json({ error: 'Invalid response page.' });
  }
  if (queue !== '' && !validQueueName(queue)) return res.status(400).json({ error: 'Invalid follow-up queue.' });
  const campaignSource = campaignValue(source);
  if (source !== '' && !campaignSource) return res.status(400).json({ error: 'Invalid campaign source.' });

  const form = await db.get(`
    SELECT published_snapshot, EXISTS (
      SELECT 1 FROM responses WHERE form_id=forms.id AND campaign_attribution IS NOT NULL
    ) AS has_campaign FROM forms WHERE id=?
  `, [req.params.id]);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  const showCampaign = form.published_snapshot?.capture_campaign === true || form.has_campaign;

  // Submission timestamps are stored as UTC ISO strings, including the existing seed and historical records.
  const term = search.trim();
  const where = ['r.form_id=?'];
  const params = [req.params.id];
  if (queue) {
    where.push('r.follow_up_queue=?');
    params.push(queue);
  }
  if (campaignSource) {
    where.push("r.campaign_attribution IS NOT NULL AND (r.campaign_attribution->>'utm_source')=?");
    params.push(campaignSource);
  }
  if (from) {
    where.push('r.submitted_at>=?');
    params.push(from + 'T00:00:00.000Z');
  }
  if (to) {
    where.push('left(r.submitted_at,10)<=?');
    params.push(to);
  }
  if (term) {
    where.push('EXISTS (SELECT 1 FROM jsonb_each_text(r.answers::jsonb) answer WHERE strpos(lower(answer.value),lower(?))>0)');
    params.push(term);
  }
  const matching = `SELECT r.id, r.submitted_at FROM responses r WHERE ${where.join(' AND ')}`;
  const questions = form.published_snapshot?.questions ?? [];
  if (exportAll) {
    // Check both limits on the same snapshot before sending answer data to Node.
    const rows = await db.all(`
      WITH candidates AS MATERIALIZED (${matching} ORDER BY r.submitted_at DESC, r.id DESC LIMIT ?),
           export_size AS (
             SELECT count(*)::int AS total,
               COALESCE(sum(octet_length(r.answers) + COALESCE(octet_length(r.campaign_attribution::text), 0)
                 + COALESCE(octet_length(r.estimate::text), 0)), 0) AS bytes
             FROM candidates JOIN responses r USING (id)
           )
      SELECT export_size.total, export_size.bytes, r.id, r.answers, r.submitted_at, r.follow_up_queue, r.handled_at,
        r.campaign_attribution, r.estimate
      FROM export_size
      LEFT JOIN candidates c ON export_size.total<=? AND export_size.bytes<=?
      LEFT JOIN responses r ON r.id=c.id
      ORDER BY c.submitted_at DESC, c.id DESC
    `, [...params, responseExportMaxRows + 1, responseExportMaxRows, responseExportMaxBytes]);
    const { total, bytes } = rows[0];
    if (total > responseExportMaxRows || Number(bytes) > responseExportMaxBytes) {
      return res.status(413).json({
        error: `CSV exports are limited to ${responseExportMaxRows} responses and ${responseExportMaxMiB} MiB of response data. Narrow your search or date range and try again.`,
      });
    }
    return res.json({ questions, showCampaign, responses: total ? rows.map(formatResponse) : [], total, pageSize: responsePageSize });
  }

  const [rows, savedQueues] = await Promise.all([db.all(`
    WITH matching AS NOT MATERIALIZED (${matching}),
         response_page AS (
           SELECT * FROM matching ORDER BY submitted_at DESC, id DESC LIMIT ? OFFSET ?
         )
    SELECT response_count.total, r.id, r.answers, r.submitted_at, r.follow_up_queue, r.handled_at, r.campaign_attribution, r.estimate
    FROM (SELECT count(*)::int AS total FROM matching) AS response_count
    LEFT JOIN response_page p ON true
    LEFT JOIN responses r ON r.id=p.id
    ORDER BY p.submitted_at DESC, p.id DESC
  `, [...params, responsePageSize, (page - 1) * responsePageSize]),
  db.all('SELECT DISTINCT follow_up_queue FROM responses WHERE form_id=?', [req.params.id])]);
  const routing = form.published_snapshot?.follow_up_routing ?? defaultRouting;
  const queues = [...new Set([routing.defaultQueue, ...routing.rules.map(rule => rule.queue),
    ...savedQueues.map(row => row.follow_up_queue)])].sort((a, b) => a.localeCompare(b));
  res.json({
    questions,
    queues,
    showCampaign,
    responses: rows[0].id === null ? [] : rows.map(formatResponse),
    total: rows[0].total,
    pageSize: responsePageSize,
  });
}));

async function alertSettings(id) {
  const form = await db.get(`
    SELECT f.alerts_enabled, f.alerts_recipient_revision, w.alert_recipient
    FROM forms f LEFT JOIN leadform_workspace w ON w.id=1 WHERE f.id=?
  `, [id]);
  if (!form) return null;
  const status = await db.get(`
    SELECT count(*) FILTER (WHERE a.state IN ('queued','sending'))::int AS queued,
           count(*) FILTER (WHERE a.state='accepted')::int AS accepted,
           count(*) FILTER (WHERE a.state='failed')::int AS failed,
           count(*) FILTER (WHERE a.state='unconfirmed')::int AS unconfirmed
    FROM response_alerts a JOIN responses r ON r.id=a.response_id WHERE r.form_id=?
  `, [id]);
  const pendingRecipient = form.alerts_enabled && form.alerts_recipient_revision === null;
  return {
    enabled: form.alerts_enabled, configured: Boolean(alerts.available && form.alert_recipient),
    ...(pendingRecipient ? { pendingRecipient } : {}), ...status,
  };
}

app.get('/api/forms/:id/alerts', ownerOnly, asyncRoute(async (req, res) => {
  void alerts.processQueue();
  const status = await alertSettings(req.params.id);
  return status ? res.json(status) : res.status(404).json({ error: 'Form not found' });
}));
app.put('/api/forms/:id/alerts', ownerOnly, asyncRoute(async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'Choose whether to enable email alerts.' });
  const result = await updateWorkspaceSettings(async client => {
    const { rows: [workspace] } = await client.query('SELECT alert_recipient,recipient_revision FROM leadform_workspace WHERE id=1');
    if (enabled && (!alerts.available || !workspace?.alert_recipient)) return 'unconfigured';
    const updated = await client.query('UPDATE forms SET alerts_enabled=$1,alerts_recipient_revision=$2 WHERE id=$3',
      [enabled, enabled ? workspace.recipient_revision : null, req.params.id]);
    return updated.rowCount ? 'updated' : 'missing';
  });
  if (result === 'unconfigured') return res.status(409).json({ error: 'Email delivery is not configured for this workspace.' });
  if (result === 'missing') return res.status(404).json({ error: 'Form not found' });
  res.json(await alertSettings(req.params.id));
}));

const publicForm = async id => {
  const row = await db.get('SELECT published_snapshot FROM forms WHERE id=?', [id]);
  return row?.published_snapshot ? { id, ...row.published_snapshot } : null;
};
app.get('/api/public/forms/:id', asyncRoute(async (req, res) => {
  const form = await publicForm(req.params.id);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  const { id, version, title, description, questions, design } = form;
  res.json({ id, version, title, description, questions, design, capture_campaign: form.capture_campaign === true });
}));
const nextId = (question, value, allQuestions, index) => {
  let target;
  if (['multiple', 'yesno'].includes(question.type)) {
    const rule = question.rules?.[String(value)];
    target = rule === 'default' ? question.defaultNext : rule ?? question.defaultNext;
  }
  if (target === 'end') return null;
  if (typeof target === 'string' && target) return allQuestions.findIndex(item => item.id === target);
  return index + 1 < allQuestions.length ? index + 1 : null;
};
const pathForAnswers = (questions, answers) => {
  const path = [];
  let index = 0;
  for (let count = 0; index !== null && index >= 0 && count < questions.length + 1; count++) {
    const question = questions[index];
    if (!question || path.includes(question.id)) break;
    path.push(question.id);
    index = nextId(question, answers[question.id], questions, index);
  }
  return path;
};
const validate = (question, answer) => {
  if (answer != null && !['string', 'number'].includes(typeof answer)) return 'Invalid answer';
  const empty = answer === undefined || answer === null || String(answer).trim() === '';
  if (question.required && empty) return 'This question is required';
  if (empty) return null;
  if (question.type === 'email' && !validEmail(String(answer))) return 'Please enter a valid email address';
  if (question.type === 'number' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(answer).trim())) return 'Please enter a valid number';
  if (question.type === 'multiple' && !(question.options || []).includes(answer)) return 'Please choose an available option';
  if (question.type === 'yesno' && !['Yes', 'No'].includes(answer)) return 'Please choose Yes or No';
  if (question.type === 'rating' && !['1', '2', '3', '4', '5'].includes(String(answer))) return 'Please choose a rating from 1 to 5';
  return null;
};
const maxAnswerBytes = 16 * 1024;
const maxResponseBytes = 64 * 1024;
const sourceHourlyLimit = 25;
const formHourlyLimit = 100;
const workspaceHourlyLimit = 300;
const alertHourlyLimit = 20;
const sourceAlertHourlyLimit = 5;
// Leave connections in the shared pool for reads, sessions and background work.
const maxPublicSubmissionTransactions = 4;
let activePublicSubmissionTransactions = 0;
const submissionBusy = { status: 503, error: 'Submissions are busy. Try again in a moment.', retryAfter: 2 };
const formChanged = { status: 409, error: 'This form changed while you were answering. Reload to use the current version.' };
const trustedClientIpHeader = process.env.TRUSTED_CLIENT_IP_HEADER;

function submissionSourceScope(req) {
  // Neander supplies the binding only when every ingress route sets the header.
  const address = trustedClientIpHeader ? req.get(trustedClientIpHeader) : undefined;
  if (!address || !isIP(address)) return null;
  const key = crypto.createHmac('sha256', sessionSecret)
    .update('leadform-submission-source:' + ipKeyGenerator(address)).digest('hex');
  return 'source:' + key;
}

async function inPublicSubmissionTransaction(work) {
  if (activePublicSubmissionTransactions >= maxPublicSubmissionTransactions) return submissionBusy;
  activePublicSubmissionTransactions++;
  try {
    return await inTransaction(async client => {
      await client.query("SET LOCAL lock_timeout = '2s'");
      return work(client);
    });
  } catch (error) {
    if (error.code === '55P03') return submissionBusy;
    throw error;
  } finally {
    activePublicSubmissionTransactions--;
  }
}

async function savePublicResponse({ form, token, responseId, cleaned, oversizedAnswer, campaign, sourceScope }) {
  const answers = JSON.stringify(cleaned);
  return inPublicSubmissionTransaction(async client => {
    // Keep the publication stable and serialize replays for this form.
    const { rows: [current] } = await client.query(
      "SELECT published_snapshot->>'version' AS version FROM forms WHERE id=$1 FOR NO KEY UPDATE", [form.id],
    );
    const findReplay = async () => {
      if (!token) return null;
      const { rows: [previous] } = await client.query(
        'SELECT answers, estimate FROM responses WHERE id=$1 AND form_id=$2', [responseId, form.id],
      );
      if (!previous) return null;
      return previous.answers === answers
        ? { status: 200, estimate: previous.estimate }
        : { status: 409, error: 'This submission was already received with different answers.' };
    };
    const replay = await findReplay();
    if (replay) return replay;
    if (current?.version !== String(form.version)) return formChanged;
    if (oversizedAnswer !== undefined) {
      return { status: 413, error: 'An answer exceeds 16 KiB. Shorten it and try again.', questionId: oversizedAnswer };
    }
    if (Buffer.byteLength(answers) > maxResponseBytes) {
      return { status: 413, error: 'Your answers exceed 64 KiB in total. Shorten them and try again.' };
    }
    const { estimate, error } = calculateEstimate(form.estimate_rule, cleaned);
    if (error) return { status: 400, error, questionId: form.estimate_rule.quantityId };

    // The schema is one workspace. Serialize admission across all its app instances.
    await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema()::text), hashtext('leadform-public-submissions'))");
    const { rows: [{ epoch_seconds }] } = await client.query(
      'SELECT floor(extract(epoch FROM statement_timestamp()))::bigint AS epoch_seconds',
    );
    const seconds = Number(epoch_seconds);
    const windowHour = Math.floor(seconds / 3600);
    const formScope = 'form:' + form.id;
    const responseScopes = ['workspace', formScope];
    if (sourceScope) responseScopes.push(sourceScope);
    const sourceAlertScope = sourceScope ? 'alert-' + sourceScope : null;
    const alertScopes = sourceAlertScope ? ['alerts', sourceAlertScope] : ['alerts'];
    const { rows: budgets } = await client.query(
      'SELECT scope, used FROM leadform_submission_budgets WHERE scope=ANY($1::text[]) AND window_hour=$2',
      [[...responseScopes, ...alertScopes], windowHour],
    );
    const used = new Map(budgets.map(({ scope, used }) => [scope, used]));
    if ((used.get(sourceScope) ?? 0) >= sourceHourlyLimit
      || (used.get(formScope) ?? 0) >= formHourlyLimit
      || (used.get('workspace') ?? 0) >= workspaceHourlyLimit) {
      return { status: 429, error: 'The submission limit has been reached. Try again later.', retryAfter: 3600 - seconds % 3600 };
    }

    const routing = form.follow_up_routing ?? defaultRouting;
    const queue = routing.rules.find(rule => Object.hasOwn(cleaned, rule.questionId)
      && cleaned[rule.questionId] === rule.choice)?.queue ?? routing.defaultQueue;
    const canQueueAlert = (used.get('alerts') ?? 0) < alertHourlyLimit
      && (used.get(sourceAlertScope) ?? 0) < sourceAlertHourlyLimit;
    const { rows: [saved] } = await client.query(`
      WITH saved AS (
        INSERT INTO responses (id,form_id,answers,submitted_at,follow_up_queue,campaign_attribution,estimate)
        VALUES ($1,$2,$3,$4,$6,$7,$8)
        ON CONFLICT (id) DO NOTHING
        RETURNING id, form_id
      ), queued AS (
        INSERT INTO response_alerts (response_id,payload,available_at)
        SELECT saved.id, delivery.binding || jsonb_build_object(
          'recipient',w.alert_recipient,'recipient_revision',w.recipient_revision,'form_id',saved.form_id
        ), now()+interval '5 seconds'
        FROM saved JOIN forms f ON f.id=saved.form_id
        JOIN leadform_workspace w ON w.id=1 AND w.recipient_revision=f.alerts_recipient_revision
        CROSS JOIN (SELECT $5::jsonb AS binding) delivery
        WHERE f.alerts_enabled AND w.alert_recipient IS NOT NULL AND delivery.binding IS NOT NULL
        RETURNING response_id
      )
      SELECT (SELECT id FROM saved) AS id, (SELECT response_id FROM queued) AS queued
    `, [responseId, form.id, answers, now(),
      alerts.binding && canQueueAlert ? JSON.stringify(alerts.binding) : null,
      queue, campaign, estimate ?? null]);
    if (!saved.id) return (await findReplay()) ?? formChanged;

    if (!used.has('workspace')) {
      // The first accepted response of the hour retires expired source counters.
      await client.query(
        `DELETE FROM leadform_submission_budgets
         WHERE (scope LIKE 'source:%' OR scope LIKE 'alert-source:%') AND window_hour < $1`,
        [windowHour],
      );
    }
    if (saved.queued) responseScopes.push(...alertScopes);
    await client.query(`
      INSERT INTO leadform_submission_budgets AS budget (scope, form_id, window_hour, used)
      SELECT scope, CASE WHEN scope=$2 THEN $3::text END, $4, 1 FROM unnest($1::text[]) AS scopes(scope)
      ON CONFLICT (scope) DO UPDATE SET window_hour=EXCLUDED.window_hour,
        used=CASE WHEN budget.window_hour=EXCLUDED.window_hour THEN budget.used+1 ELSE 1 END
    `, [responseScopes, formScope, form.id, windowHour]);
    return { status: 200, queued: saved.queued, estimate };
  });
}

app.post('/api/public/forms/:id/submit', asyncRoute(async (req, res) => {
  const form = await publicForm(req.params.id);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  const requestedVersion = req.body?.version;
  if ((form.estimate_rule || requestedVersion !== undefined) && requestedVersion !== form.version) {
    return res.status(formChanged.status).json({ error: formChanged.error });
  }
  const questions = form.questions;
  if (!questions.length) return res.status(400).json({ error: 'This form has no questions' });
  const incoming = req.body?.answers;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return res.status(400).json({ error: 'Invalid submission' });
  const path = pathForAnswers(questions, incoming);
  if (!path.length && questions.length) return res.status(400).json({ error: 'Form is not complete' });
  const cleaned = Object.create(null);
  let oversizedAnswer;
  for (const id of path) {
    const question = questions.find(item => item.id === id);
    if (!question) continue;
    const answer = incoming[id];
    const error = validate(question, answer);
    if (error) return res.status(400).json({ error, questionId: id });
    if (answer !== undefined && answer !== null) {
      const value = String(answer);
      // PostgreSQL JSONB cannot represent null characters or unpaired surrogates.
      if (/[\u0000\uD800-\uDFFF]/u.test(value)) {
        return res.status(400).json({ error: 'This answer contains unsupported characters.', questionId: id });
      }
      if (Buffer.byteLength(value) > maxAnswerBytes) oversizedAnswer ??= id;
      cleaned[id] = value;
    }
  }
  if (path.at(-1) && nextId(questions.find(item => item.id === path.at(-1)), cleaned[path.at(-1)], questions, questions.findIndex(q => q.id === path.at(-1))) !== null) return res.status(400).json({ error: 'Form is not complete' });
  const token = req.body?.submissionId;
  if ((form.estimate_rule || token !== undefined) && (typeof token !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(token))) {
    return res.status(400).json({ error: 'Invalid submission identifier' });
  }
  const responseId = token
    ? crypto.createHash('sha256').update(JSON.stringify([form.id, token.toLowerCase()])).digest('hex')
    : crypto.randomUUID();
  const tags = readCampaign(form.capture_campaign === true ? req.body?.campaign : null);
  const campaign = Object.keys(tags).length ? tags : null;
  const { status, error, questionId, retryAfter, queued, estimate } = await savePublicResponse({
    form, token, responseId, cleaned, oversizedAnswer, campaign, sourceScope: submissionSourceScope(req),
  });
  if (error) {
    if (retryAfter !== undefined) res.set('Retry-After', String(retryAfter));
    return res.status(status).json({ error, questionId });
  }
  // Keep the first send in the request. The queue can pick it up if the request exits early.
  if (queued) await alerts.processQueue(queued);
  res.json({ ok: true, ...(estimate ? { estimate } : {}) });
}));

app.get(/^\/embed\/[^/]+$/, (_req, res) => {
  res.set('Content-Security-Policy', `frame-ancestors ${embedAncestors}`);
  res.sendFile('index.html', { root: publicRoot });
});
app.use((_req, res, next) => {
  res.set('Content-Security-Policy', "frame-ancestors 'none'");
  res.set('X-Frame-Options', 'DENY');
  next();
});
app.get('/vendor/purify.min.js', (_req, res) => res.sendFile('purify.min.js', { root: path.join(__dirname, 'node_modules/dompurify/dist') }));
const interRoot = path.join(__dirname, 'node_modules/@fontsource-variable/inter');
app.get('/vendor/inter/index.css', (_req, res) => res.sendFile('index.css', { root: interRoot }));
app.use('/vendor/inter/files', express.static(path.join(interRoot, 'files'), { immutable: true, maxAge: '1y' }));
app.use(express.static(publicRoot));
app.get('/{*splat}', (_req, res) => res.sendFile('index.html', { root: publicRoot }));
const port = Number(process.env.PORT) || 3000;
app.listen(port, process.env.LEADFORM_LISTEN_HOST || '0.0.0.0');
await initializeSchema(pgPool);
await adoptLegacyOwner(process.env.OWNER_PASSWORD);
await adoptLegacyAlertRecipient(process.env.LEADFORM_ALERT_TO?.trim());
ready = true;
console.log(`Leadform listening on http://localhost:${port}`);
if (alerts.available) {
  void alerts.processQueue();
  setInterval(() => void alerts.processQueue(), 2000).unref();
}
