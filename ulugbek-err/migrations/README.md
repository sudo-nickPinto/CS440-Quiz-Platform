# Database migrations

These SQL files create our database tables. The tables match the diagram in [`../ER_Diagram.md`](../ER_Diagram.md).

**Setting up a database on your own laptop?** Follow [`../LOCAL_DATABASE_SETUP.md`](../LOCAL_DATABASE_SETUP.md) instead. It walks through everything step by step.

| File | What it does |
|---|---|
| `0001_accounts_and_groups` | `schema_migrations`, `account`, `course_group`, `group_membership` |
| `0002_quizzes` | `quiz`, `quiz_collaborator`, `quiz_group`, `quiz_version`, `question`, `answer_choice` |
| `0003_live_sessions` | `live_session`, `session_participant`, `session_question`, `response`, `result` |
| `0004_account_identity` | `account_identity` (one account, several Auth0 logins); copies existing `account.auth0_sub` values into it |
| `0005_optional_session_group` | Makes `live_session.group_id` optional. The MVP has one shared class, so sessions don't belong to a group |
| `0006_classes` | `class`, `class_membership` (classes with organizers and members, from PR #51) |
| `0007_session_class` | Adds `live_session.class_id`: the host may pick a class for a session, and then only its active members can join (task 6). NULL is an open session |
| `0008_quiz_class` | Adds `quiz.class_id`: every quiz belongs to a class, and only that class can see it (V3 task 2). Fills it in for quizzes played in exactly one class |
| `0009_quiz_collaboration` | Adds optimistic quiz revisions, collaborator permission/state, and append-only share/revocation audit events (V3 task 3) |
| `0010_quiz_submission` | Adds class quiz submission/approval audit records and concurrency-safe active-submission uniqueness (V3 task 4) |
| `0011_account_profile` | Adds `account.first_name`, `last_name` and `avatar_key`: the profile people fill in once after signing up. `display_name` becomes "first last" when it is saved |
| `0012_question_revision` | Adds per-question optimistic revisions so collaborators can save different questions concurrently |
| `0013_session_answer_correction` | Adds session-specific correct-answer overrides, score revisions, and an append-only correction audit log |
| `0014_faculty_access` | Adds `faculty_access_event`: an append-only history of faculty status granted or removed in the app (issue #116). Faculty status itself is still `account.account_type = 'ADMINISTRATOR'` |
| `0015_question_bank` | Adds `question_bank_item` (reusable copies of a person's questions) and `question.bank_question_id`, which points a question at its bank copy |
| `0016_class_roster` | Adds `REQUESTED` and `REJECTED` to `class_membership.status` (joining with the class code now waits for an organizer) and the `class_roster_entry` table for roster files imported by organizers |
| `0017_trash_and_semester` | Adds `deleted_at` to `class`, `quiz` and `live_session` for the trash (set while something is in the trash; nothing is really deleted), and `class.semester` ("Fall 2026") so the same course can run again each semester as its own class |
| `0018_roster_membership_source` | Adds `ROSTER` to `class_membership.joined_via` for students a roster import added, so a corrected roster email only removes access the roster gave (not an accepted invitation) |
| `0019_trash_expiry_and_semester_family` | Adds `purged_at` so a trashed class, quiz or session can be retired (by hand, or 30 days after `deleted_at`) and `class.parent_class_id` so later semesters of a course stay linked |
| `0020_quiz_submission_rejection_comment` | Adds nullable `quiz_submission.rejection_comment` for organizer feedback on rejected quizzes |
| `0021_quiz_submission_returned_for_revision` | Adds `quiz_submission.returned_for_revision` to mark withdrawals an organizer sent back |
| `0022_quiz_results_locked` | Adds `quiz.results_locked`: when true, players of the quiz see only their score, not the questions, answers or explanations |

Each migration comes in two files:

- `.up.sql` makes the change (usually creating tables).
- `.down.sql` undoes it.

These work on MySQL 5.7 and newer. The `CHECK` rules only work on MySQL 8.0.16 or newer, and older versions skip them without any error. To see which version you have, run `SELECT VERSION();`.

## Before you run anything

- **Ulugbek owns the database design.** If you need a table or column added or changed, ask him. He'll add the migration, so everyone's database stays the same.
- **Don't change a migration after it's been run on the shared database.** If you need to change a table, add a new file, like `0004_...`.
- **Run them in order.** Run `.up.sql` files from lowest number to highest, and `.down.sql` files from highest to lowest.
- **Check what's already been run.** Every migration adds a row to the `schema_migrations` table when it runs. To see them:

  ```sql
  SELECT * FROM schema_migrations ORDER BY version;
  ```

## Running the migrations

Run this from the main project folder. Your database login info is in `backend/.env`.

```bash
for f in ulugbek-err/migrations/*.up.sql; do
  echo "Running $f"
  mysql -h "$DB_HOST" -u "$DB_USERNAME" -p "$DB_DATABASE" < "$f" || break
done
```

To run just one file:

```bash
mysql -h "$DB_HOST" -u "$DB_USERNAME" -p "$DB_DATABASE" < ulugbek-err/migrations/0003_live_sessions.up.sql
```

## Undoing the migrations

**Careful: this deletes the tables and all the data in them.**

```bash
for f in $(ls ulugbek-err/migrations/*.down.sql | sort -r); do
  echo "Undoing $f"
  mysql -h "$DB_HOST" -u "$DB_USERNAME" -p "$DB_DATABASE" < "$f" || break
done
```

## Testing on your own computer

See [`../LOCAL_DATABASE_SETUP.md`](../LOCAL_DATABASE_SETUP.md). It sets up a MySQL database in Docker that only you use.

## Notes for backend code

- **Times:** every time column is saved in UTC, so the backend should always save UTC times.
- **Finding a session by its join code:** use the `active_join_code` column, not `join_code`. `active_join_code` is empty once a session ends, which lets old codes be used again.
- **Reordering questions or answers:** two questions in the same version can't have the same position, and neither can two answers to the same question. To swap two of them, move one to a temporary position first, or renumber them all in one `UPDATE`.
- **Replacing a question's answers:** delete the old answers before adding the new ones. If the new ones are added first, they clash with the old ones that have the same position, and the database rejects them.
- **Sessions and groups:** leave `live_session.group_id` empty for the MVP. Use `live_session.class_id` (0007) for the session's class.
- **Classes:** use `class` and `class_membership`, not the old `course_group` and `group_membership`. Classes are archived, never deleted: a class with members can't be deleted. Archiving can be undone (`POST /classes/{id}/unarchive`).
- **The trash (0017):** "deleting" a class, a quiz or a hosted session sets its `deleted_at`, and restoring sets it back to `NULL`. Rows are never really deleted. Code that lists or reports on classes, quizzes or sessions must leave out rows with `deleted_at` set. The shared loaders already do (`get_class` in `class_authorization.py`, `_quiz_query` in `quizzes.py`); new queries that read `live_session` directly need `LiveSession.deleted_at.is_(None)`. See `backend/app/services/trash.py`.
- **Quizzes and classes:** `quiz.class_id` (0008) is the class that owns the quiz. Every new quiz gets one. It's only allowed to be empty for quizzes made before V3. See "Quizzes without a class" below.
- **Quiz submissions:** `quiz.class_id` is authoritative. `quiz_submission.class_id` (0010) repeats it only for indexes and uniqueness, so the backend must verify they match before inserting. Submission rows are audit history and their foreign keys use `RESTRICT`.
- **Deleting quizzes:** you can't delete a quiz that has already been played. Set its `status` to `'ARCHIVED'`, or move it to the trash (`deleted_at`), instead.
- **Rules the database doesn't check:** some rules have to be checked in the backend code. They're listed at the top of `0003_live_sessions.up.sql` and in the "Rules the backend has to check" section of `ER_Diagram.md`.

## Quizzes without a class

Since V3, every quiz belongs to a class. Migration `0008` fills in `quiz.class_id` on its own when a quiz was played in exactly one class. Every other old quiz stays empty, and **someone has to decide** what happens to it before V3 goes live.

1. List the quizzes that still have no class:

   ```sql
   SELECT quiz.quiz_id, quiz.author_id, account.email, quiz.status, quiz.created_at
   FROM quiz
   JOIN account ON account.account_id = quiz.author_id
   WHERE quiz.class_id IS NULL
   ORDER BY quiz.author_id, quiz.quiz_id;
   ```

2. For each one, either:
   - **give it a class**, preferably one its author is an active member of:

     ```sql
     UPDATE quiz SET class_id = 12 WHERE quiz_id = 34;
     ```

   - **or park it in a legacy class** if no real class needs it. Make one archived class to hold old quizzes, then move them into it. Archived classes can't get new quizzes or class sessions, but the history stays:

     ```sql
     INSERT INTO class (name, created_by_id, join_code, joining_open, archived_at)
     VALUES ('Pre-V3 quizzes', 1, NULL, FALSE, UTC_TIMESTAMP(3));

     UPDATE quiz SET class_id = LAST_INSERT_ID(), status = 'ARCHIVED'
     WHERE quiz_id IN (34, 35);
     ```

     Use a faculty account's ID for `created_by_id`, and run the `UPDATE` right after the `INSERT` so `LAST_INSERT_ID()` still points at the new class.

3. Once the first query returns no rows, a later migration can make `quiz.class_id` required.

Until then, a quiz without a class is visible only to its author.

## Returning a quiz for revision

`0021_quiz_submission_returned_for_revision` adds
`quiz_submission.returned_for_revision`. Existing withdrawals default to
false. Apply it after the rejection-comment migration before running the new
backend.

## Locked quiz results

`0022_quiz_results_locked` adds `quiz.results_locked` (default false, so
existing quizzes stay open). Class organizers turn it on or off with
`PUT /classes/{class_id}/quizzes/{quiz_id}/results-lock`. Apply it before
running the backend that reads the column.
