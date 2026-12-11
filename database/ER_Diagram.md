# Quiz Platform — ER Diagram (MVP)

This is the plan for our MySQL database: what tables we have and how they connect.

It follows the MVP scope we agreed on at the October 4, 2026 meeting. The MVP is one full flow: sign in, create a quiz, host a session, people join and answer, the session ends, and people can look at the results and export them to Excel.

The database has a few more tables than the MVP needs. They were built for the bigger semester plan (classes, working on a quiz together). We're leaving them in the database so nothing breaks, but the MVP doesn't use them. They're listed in [Tables the MVP doesn't use](#tables-the-mvp-doesnt-use).

## Diagram

This shows only the tables the MVP uses.

```mermaid
erDiagram
    ACCOUNT ||--o{ ACCOUNT_IDENTITY : "logs in with"
    ACCOUNT ||--o{ QUIZ : creates
    QUIZ ||--|{ QUIZ_VERSION : "saved as"
    QUIZ_VERSION ||--|{ QUESTION : contains
    QUESTION ||--|{ ANSWER_CHOICE : offers
    QUIZ_VERSION ||--o{ LIVE_SESSION : "played as"
    ACCOUNT ||--o{ LIVE_SESSION : hosts
    LIVE_SESSION ||--o{ SESSION_PARTICIPANT : admits
    ACCOUNT ||--o{ SESSION_PARTICIPANT : joins
    LIVE_SESSION ||--o{ SESSION_QUESTION : runs
    QUESTION ||--o{ SESSION_QUESTION : "shown as"
    SESSION_PARTICIPANT ||--o{ RESPONSE : submits
    SESSION_QUESTION ||--o{ RESPONSE : receives
    ANSWER_CHOICE ||--o{ RESPONSE : selected
    SESSION_PARTICIPANT ||--o| RESULT : earns

    ACCOUNT {
        int account_id PK
        varchar auth0_sub UK "first login only; all logins are in ACCOUNT_IDENTITY"
        varchar email UK
        varchar display_name
        enum account_type "ADMINISTRATOR = Admin; anything else = User"
        boolean is_active
        datetime created_at
    }
    ACCOUNT_IDENTITY {
        varchar auth0_sub PK "Auth0 id, one per login method"
        int account_id FK
        datetime created_at
    }
    QUIZ {
        int quiz_id PK
        int author_id FK "the creator; only they can host it"
        int class_id FK "V3 (0008): the class that owns the quiz"
        enum status "DRAFT, PUBLISHED, ARCHIVED"
        enum visibility "not used; new quizzes are PRIVATE"
        datetime deleted_at "0017: empty = not in the trash"
        datetime created_at
        datetime updated_at
    }
    QUIZ_VERSION {
        int quiz_version_id PK
        int quiz_id FK
        int version_number "always 1 in the MVP"
        varchar title
        text description
        datetime created_at
        datetime published_at "set when the quiz is saved"
    }
    QUESTION {
        int question_id PK
        int quiz_version_id FK
        int question_order "UK with quiz_version_id"
        enum question_type "MULTIPLE_CHOICE only in MVP"
        text question_text
        text explanation "not used in MVP"
        int time_limit_seconds "the question timer"
        int base_points
        int locked_by_id FK "not used in MVP"
        datetime locked_at "not used in MVP"
        datetime updated_at
    }
    ANSWER_CHOICE {
        int choice_id PK
        int question_id FK
        int choice_order "UK with question_id; drives color"
        varchar choice_text
        boolean is_correct
    }
    LIVE_SESSION {
        int session_id PK
        int quiz_version_id FK
        int host_id FK
        int group_id FK "not used in MVP; left empty"
        char join_code "unique among LOBBY/ACTIVE sessions"
        enum status "LOBBY, ACTIVE, COMPLETED, CANCELLED"
        int current_question_order "nullable"
        datetime created_at
        datetime started_at
        datetime ended_at
        datetime deleted_at "0017: empty = not in the host's trash"
    }
    SESSION_PARTICIPANT {
        int session_participant_id PK
        int session_id FK
        int account_id FK
        datetime joined_at
        datetime left_at
    }
    SESSION_QUESTION {
        int session_question_id PK
        int session_id FK
        int question_id FK
        enum status "PENDING, OPEN, CLOSED"
        datetime opened_at
        datetime closes_at "when the timer runs out"
        datetime closed_at "when it actually closed"
    }
    RESPONSE {
        int response_id PK
        int session_participant_id FK
        int session_question_id FK
        int choice_id FK "the answer they picked"
        varchar text_answer "not used in MVP"
        datetime submitted_at "millisecond precision"
        int response_time_ms
        boolean is_correct
        int points_awarded "correct + speed"
    }
    RESULT {
        int result_id PK
        int session_participant_id FK,UK
        int total_score
        int correct_count
        int final_rank "ties share a rank: 1, 2, 3, 3, 5"
        datetime computed_at
    }
```

## How the MVP uses each table

### Accounts and roles

- People sign in through Auth0. We don't store passwords.
- `account` has one row per person. `account_identity` has one row for each way that person has logged in (for example Google and email/password).
- The MVP has two roles: **User** and **Admin**.
  - The `account_type` column was built for Student, Professor and Administrator. We're not changing the column, because the login code already reads it.
  - For V3: `ADMINISTRATOR` means an approved faculty account, not a global superuser. Anything else (including empty) means User.
  - A project maintainer sets `account_type = 'ADMINISTRATOR'` by hand after confirming the account belongs to approved faculty. There is no self-service promotion endpoint.
- Hosting and joining are things a User does. They aren't roles, so they aren't stored on the account.
- Everyone is in one shared class. There's no class table in the MVP, so "in the class" just means "has an account".

### Quizzes

- A quiz is saved as `quiz` → `quiz_version` → `question` → `answer_choice`.
- Saved quizzes can't be edited in the MVP, so every quiz has just one version (version 1).
- We're keeping the version table because the quiz code is already built on it, and it's what will let us add editing later without changing old results.
- **Since V3 (0008), every quiz belongs to a class** (`quiz.class_id`). Any active member of a class can create quizzes in it (they start as drafts), and only the quiz's owner and the class's organizers can see it. Being an Admin doesn't count. The `visibility` column is ignored: `PUBLIC` doesn't show a quiz outside its class. Quizzes made before V3 can have no class until someone gives them one (see the migrations README).
- Only the person who made the quiz (`author_id`) can host it. Being able to see a quiz doesn't mean you can host it.
- Each question has its own timer (`time_limit_seconds`), its answer choices, and which choices are correct.

### Hosting and joining

- When the creator hosts a quiz, we add a row to `live_session` with a new join code.
- Hosting the same quiz again adds a new `live_session` row. Each session keeps its own results.
- Anyone who is logged in can join with the code. Joining adds a row to `session_participant`. This is what the host's lobby shows.
- The host doesn't play, so the host is never in `session_participant`.
- `live_session.group_id` is left empty. Migration `0005` made it optional for this reason.

### Running the quiz

- When a question starts, we add a row to `session_question` with the time it opened and the time its timer runs out (`closes_at`).
- A question closes when the timer runs out or when everyone has answered. `closed_at` saves when that happened.
- Each answer is a row in `response`. A person can only have one answer per question, so their first answer is final and a second one is rejected.
- An answer that comes in after `closes_at` is rejected by the backend.

### Scores and results

- Each `response` saves whether it was right, how fast it was, and how many points it got. Faster correct answers get more points. The formula is the one in the semester SRS.
- These are saved when the answer comes in. If we change the formula later, old scores stay the same.
- When the session ends, we add one `result` row per participant with their total score, how many they got right, and their final place.
- People with the same score get the same place, and the next place is skipped. For example: 1st, 2nd, 3rd, 3rd, 5th.
- The Excel export for one session reads from `session_participant`, `question`, `response` and `result`, so it always matches what the app shows.

## Classes (V2)

Migration `0006` adds classes, following the class proposal in PR #51 (`design-docs/CLASS_APPROVAL.md`). Nothing uses these tables yet. The class API comes in the next tasks.

```mermaid
erDiagram
    ACCOUNT ||--o{ "CLASS" : creates
    "CLASS" ||--o{ "CLASS_MEMBERSHIP" : has
    ACCOUNT ||--o{ "CLASS_MEMBERSHIP" : "belongs to"
    ACCOUNT |o--o{ "CLASS_MEMBERSHIP" : "invited / decided"

    "CLASS" {
        int class_id PK
        varchar name
        varchar semester "0017: Fall 2026; empty on older classes"
        int created_by_id FK
        char join_code UK "8 characters, no dash; empty when archived"
        boolean joining_open
        datetime archived_at "empty = not archived"
        datetime deleted_at "0017: empty = not in the trash"
        datetime created_at
        datetime updated_at
    }
    "CLASS_MEMBERSHIP" {
        int membership_id PK
        int class_id FK
        int account_id FK "UK with class_id"
        enum role "ORGANIZER, MEMBER"
        enum status "INVITED, ACTIVE, LEFT, REMOVED"
        enum joined_via "CREATOR, CODE, INVITE"
        int invited_by_id FK "who sent the invite"
        int decided_by_id FK "who made the last change"
        datetime decided_at
        datetime created_at
        datetime updated_at
    }
```

### How classes work

- **Anyone can make a class.** They become its first organizer: a membership with `role = ORGANIZER`, `status = ACTIVE` and `joined_via = CREATOR`. The backend saves the class and that membership together, so you never get one without the other.
- **Organizer and member are roles inside one class,** not on the account. Faculty status permits class creation, but managing a class still requires an active `ORGANIZER` membership in that class.
- **Joining:** someone joins with the class code (`joined_via = CODE`) or by accepting an invite (`INVITED`, then `ACTIVE`).
- **Leaving and removal:** leaving sets `status = LEFT`. An organizer removing someone sets `status = REMOVED`, and `decided_by_id` and `decided_at` record who did it and when.
- **One row per person per class.** Joining again, being invited again or being removed all update the same row. Past results never change, because they live in the session tables.
- **Archiving** sets `archived_at`, clears the code and closes joining. Classes are never deleted, so their history stays.
- **Unarchiving** clears `archived_at`, gives the class a new code and opens joining again (code joins still wait for an organizer).

## Semesters and the trash (0017)

- **Semesters:** `class.semester` is a label like "Fall 2026". The same course in another semester is a new class (its own code, roster and grades), so names don't have to be unique. Organizers start one from the class page (More → New semester).
- **The trash:** `class.deleted_at`, `quiz.deleted_at` and `live_session.deleted_at` are empty normally and set while the row is in the trash. Restoring empties them again. Nothing is really deleted, because results, approvals and reports point at these rows.
- **What a trashed row does:**
  - a class looks missing to everyone (its quizzes, sessions and reports with it);
  - a quiz looks missing and leaves its class's quiz lists, approval queue and hostable quizzes;
  - a session leaves hosting history, "quizzes taken", and the class's reports and grades.
- **Who can trash and restore:** a class: its active faculty organizers. A quiz: its owner. A session: its host, once it has ended. Something running live can't be trashed.

### Class rules the backend has to check

- A class always keeps at least one active organizer. Removing, demoting or letting the last one leave is refused (`409 last_organizer`).
- Roles and statuses always come from `class_membership`, never from the account or the request.
- Generating class codes (8 characters, no look-alike letters) and rate-limiting joins by code.
- Only an active faculty organizer can start a session for a class, and not in an archived class. Use `require_class_host()` in `backend/app/services/class_authorization.py`. The host must also be the quiz's author.
- Only active members can create quizzes in a class (`quiz.class_id`), and not in an archived class. A quiz is visible only to its owner and the class's organizers, and only while they're active in the class. Faculty status gives no extra quiz access.

## Quiz submission approval (V3)

Migration `0010` keeps an audit row whenever a published quiz version is
submitted to a class for approval. The Task 4 routes and service enforce the
authorization and transition rules, while the migration establishes the
database invariants that preserve the audit history under concurrency.

```mermaid
erDiagram
    "CLASS" ||--o{ QUIZ_SUBMISSION : receives
    QUIZ_VERSION ||--o{ QUIZ_SUBMISSION : "is submitted as"
    ACCOUNT ||--o{ QUIZ_SUBMISSION : submits
    ACCOUNT |o--o{ QUIZ_SUBMISSION : decides

    QUIZ_SUBMISSION {
        int submission_id PK
        int class_id FK "index/uniqueness copy; quiz.class_id is authoritative"
        int quiz_version_id FK
        int submitted_by_id FK
        enum status "PENDING, APPROVED, REJECTED, WITHDRAWN"
        int decided_by_id FK "empty only while pending"
        datetime submitted_at
        datetime decided_at "empty only while pending"
        int active_version_id UK "stored generated; private database detail"
    }
```

`active_version_id` equals `quiz_version_id` for `PENDING` and `APPROVED`
rows, and is `NULL` for `REJECTED` and `WITHDRAWN` rows. The unique key on
`(class_id, active_version_id)` prevents concurrent active duplicates while
allowing rejected or withdrawn versions to be submitted again. All four
foreign keys use `RESTRICT` so classes, versions, and actor accounts cannot be
deleted out from under submission history. A database check also requires both
decision fields to be empty for pending rows and present for terminal rows.

## Things that must be unique

- **account:** no two accounts can have the same email.
- **account_identity:** an Auth0 id belongs to exactly one account, but an account can have several.
- **quiz_version:** a quiz can't have two versions with the same number.
- **question:** two questions in the same quiz can't have the same position.
- **answer_choice:** two answers to the same question can't have the same position.
- **live_session:** two sessions that are still running can't share a join code. Once a session ends, its code can be used again.
- **session_participant:** a person can only join the same session once.
- **session_question:** a question only shows up once per session.
- **response:** a person can only answer each question once.
- **result:** each participant gets one final result.
- **class:** no two classes can have the same code. Any number of classes can have no code.
- **class_membership:** a person has at most one membership row per class.
- **quiz_submission:** a class/version pair has at most one `PENDING` or `APPROVED` row. `REJECTED` and `WITHDRAWN` rows keep their history but do not block resubmission.

## Rules the backend has to check

The database can't easily check these, so the backend code has to:

- **Who can host:** only the person who made the quiz.
- **Who can join:** anyone who is logged in. The host can't join their own session as a player.
- **Who can see results:**
  - A participant can see their own answers and score for a session they took.
  - The host can see everyone's answers and scores for a session they hosted.
  - An Admin can see everything.
  - Being able to see a quiz doesn't let you see other people's results.
- **Who can export:** the host of the session, or an Admin.
- **Matching data:** a session can only show questions from the quiz it's playing, and an answer has to be one of that question's choices.
- **No editing:** once a quiz is saved, it can't be changed.
- **Late and repeat answers:** both are rejected.
- **Joining late:** people who join late get 0 points for questions that already ended.

## Tables the MVP doesn't use

These tables exist in the database but the MVP doesn't read or write them. Please don't use them in new code.

| Table | What it was for | What happens to it |
|---|---|---|
| `course_group` | A class, with one teacher | Replaced by `class`. Will be dropped in a cleanup migration. |
| `group_membership` | Which students are in which class | Replaced by `class_membership`. Will be dropped in a cleanup migration. |
| `quiz_group` | Which classes a quiz belongs to | Not used for now. The team decided quizzes don't belong to classes yet: the host picks a class for each session instead. |
| `quiz_collaborator` | Extra people who can edit a quiz | Kept for working on a quiz together later. |

Some columns are also unused for now: `quiz.visibility`, `question.explanation`, `question.locked_by_id`, `question.locked_at`, `response.text_answer`, and `live_session.group_id`. `live_session.group_id` still points at the old `course_group` table. It will be replaced by `live_session.class_id`, which the host sets when starting a class session (task 6, PR #61).

## Left for after the MVP

- Class management (the tables exist since `0006`; the API is next).
- Professor roles and anything only a professor can do.
- Private quizzes.
- Editing a saved quiz, and working on a quiz together.
- Semester reports and other statistics.
- An admin dashboard.

## Concerns

- **Which database do we use?** For day-to-day work, everyone should use their own database on their laptop. See [`LOCAL_DATABASE_SETUP.md`](LOCAL_DATABASE_SETUP.md). Ulugbek owns the database design and the migrations, so changes to tables go through him.
- **How do we make an Admin?** Right now it's a manual change in the database. That's fine for the MVP, but we should write down who the Admins are.
