DELETE FROM schema_migrations
WHERE version = '0022_quiz_results_locked';

ALTER TABLE quiz
    DROP COLUMN results_locked;
