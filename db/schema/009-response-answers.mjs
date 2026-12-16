// In Unicode mode the surrogate range matches only unpaired surrogates.
const unsupportedCharacters = /[\u0000\uD800-\uDFFF]/gu;

function repairAnswers({ answers, draft_questions, published_questions }) {
  // The application has always stored an object keyed by question ID.
  const entries = Object.entries(JSON.parse(answers));
  const usedIds = new Set([
    ...entries.map(([id]) => id),
    ...JSON.parse(draft_questions).map(question => question.id),
    ...(published_questions ?? []).map(question => question.id),
  ]);
  const repaired = Object.create(null);
  let changed = false;
  for (const [id, value] of entries) {
    let key = id;
    if (!id.isWellFormed() || id.includes('\0')) {
      // Keep distinct historical IDs separate from saved and current question IDs.
      const base = `__archived_field_${Buffer.from(id, 'utf16le').toString('hex')}`;
      key = base;
      for (let suffix = 1; usedIds.has(key); suffix++) key = `${base}_${suffix}`;
      usedIds.add(key);
    }
    const answer = typeof value === 'string' ? value.replace(unsupportedCharacters, '') : value;
    repaired[key] = answer;
    changed ||= key !== id || answer !== value;
  }
  return changed ? JSON.stringify(repaired) : answers;
}

export async function migrateResponseAnswers(client) {
  const { rows: [{ applied }] } = await client.query(`
    SELECT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'responses'::regclass AND conname = 'responses_answers_jsonb_object'
    ) AS applied
  `);
  if (applied) return;

  // Schema initialization serializes migrations. Exclude writes until the check is installed.
  await client.query('LOCK TABLE responses IN ACCESS EXCLUSIVE MODE');
  let lastId = null;
  while (true) {
    // JSON.stringify escapes unsupported characters. Inspect candidates as text before casting.
    const { rows } = await client.query(`
      SELECT r.id, r.answers, f.questions AS draft_questions,
        f.published_snapshot->'questions' AS published_questions
      FROM responses r JOIN forms f ON f.id = r.form_id
      WHERE ($1::text IS NULL OR r.id > $1) AND strpos(r.answers, chr(92) || 'u') > 0
      ORDER BY r.id LIMIT 100
    `, [lastId]);
    if (!rows.length) break;
    for (const row of rows) {
      const answers = repairAnswers(row);
      if (answers !== row.answers) {
        await client.query('UPDATE responses SET answers = $1 WHERE id = $2', [answers, row.id]);
      }
    }
    lastId = rows.at(-1).id;
  }
  await client.query(`
    ALTER TABLE responses ADD CONSTRAINT responses_answers_jsonb_object
      CHECK (jsonb_typeof(answers::jsonb) = 'object')
  `);
}
