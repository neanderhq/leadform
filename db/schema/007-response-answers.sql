DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'responses'::regclass AND conname = 'responses_answers_jsonb_object'
  ) THEN
    LOCK TABLE responses IN ACCESS EXCLUSIVE MODE;

    -- Preserve escaped backslashes and valid surrogate pairs. Remove only the
    -- escapes JSONB cannot represent, leaving the rest of the stored JSON intact.
    WITH normalized AS MATERIALIZED (
      SELECT id, regexp_replace(answers COLLATE "C",
        $pattern$(\\\\|\\u[dD][89aAbB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})$pattern$,
        $replacement$\1$replacement$, 'g') AS answers
      FROM responses
      WHERE strpos(answers, $escape$\u$escape$) > 0
    )
    UPDATE responses
    SET answers = normalized.answers
    FROM normalized
    WHERE responses.id = normalized.id AND responses.answers <> normalized.answers;

    ALTER TABLE responses ADD CONSTRAINT responses_answers_jsonb_object
      CHECK (jsonb_typeof(answers::jsonb) = 'object');
  END IF;
END;
$migration$;
