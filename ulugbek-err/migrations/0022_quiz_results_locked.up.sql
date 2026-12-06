-- A locked quiz shows its players only their score: the question text,
-- answer choices, explanations and per-question results stay with the
-- class organizers and the host.
ALTER TABLE quiz
    ADD COLUMN results_locked BOOLEAN NOT NULL DEFAULT FALSE AFTER purged_at;

INSERT INTO schema_migrations (version)
VALUES ('0022_quiz_results_locked');
