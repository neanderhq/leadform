export async function enforceResponseAnswers(client) {
  const existing = await client.query(`
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'responses'::regclass AND conname = 'responses_answers_jsonb_check' AND convalidated
  `);
  if (existing.rowCount) return;

  // Hold the table lock through cleanup and validation so older app instances
  // cannot write incompatible answers while this upgrade is running.
  await client.query(`
    ALTER TABLE responses ADD CONSTRAINT responses_answers_jsonb_check
      CHECK (jsonb_typeof(answers::jsonb) = 'object') NOT VALID
  `);
  const { rows } = await client.query(`
    SELECT id, answers FROM responses WHERE NOT pg_input_is_valid(answers, 'jsonb')
  `);
  for (const { id, answers } of rows) {
    // Stored answers are JSON objects keyed by question ID. Decode before
    // repairing values to preserve literal escapes and valid character pairs.
    const repaired = JSON.stringify(JSON.parse(answers), (_key, value) =>
      typeof value === 'string' ? value.replaceAll('\u0000', '\ufffd').toWellFormed() : value);
    await client.query('UPDATE responses SET answers=$1 WHERE id=$2', [repaired, id]);
  }
  await client.query('ALTER TABLE responses VALIDATE CONSTRAINT responses_answers_jsonb_check');
}
