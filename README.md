# CS440-Quiz-Platform
Central repo for Gettysburg's CS440 Fall Capstone course, regarding the creation of a kahoot-style quiz platform

## Tech Stack

- Frontend: React + Vite
- Backend: FastAPI
- Database: MySQL

## Project Structure

```text
CS440-Quiz-Platform/
├── frontend/           # React frontend
├── backend/            # FastAPI backend
│   └── app/
├── meeting_minutes/
├── notes/
├── .gitignore
└── README.md
```

## Getting Started

### 1. Clone the Repository

```bash
git clone <repository-url>
cd CS440-Quiz-Platform
```

### 2. Frontend Setup

```bash
cd frontend
npm install
npm run dev
```

The frontend will run at:

```text
http://localhost:5173
```

### 3. Backend Setup

From the project root:

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload
```

Edit `backend/.env` with your MySQL credentials. The shared database is
`f26_cs440_quizdb` on `cray`; do not commit the `.env` file or its password.

The backend will run at:

```text
http://127.0.0.1:8000
```

FastAPI documentation is available at:

```text
http://127.0.0.1:8000/docs
```

The database readiness endpoint is available at:

```text
http://127.0.0.1:8000/health
```

## Authentication

Login uses Auth0 email/password (no Google sign-in); new signups verify their email, then can use the app right away. The frontend needs `frontend/.env` (copy `frontend/.env.example`); the backend needs `AUTH0_DOMAIN` and `AUTH0_AUDIENCE` in `backend/.env`. On first login the backend creates the user's row in the `account` table. See [design-docs/AUTH.md](design-docs/AUTH.md) for diagrams, local setup with a Docker MySQL, error codes and how to protect a new route.

Note: `frontend/.env.example` points at the backend on port `8001`, so run `uvicorn app.main:app --reload --port 8001`.

## API

Every REST route, who may call it and its error codes: [design-docs/API.md](design-docs/API.md). The live WebSocket: [design-docs/LIVE_PROTOCOL.md](design-docs/LIVE_PROTOCOL.md).
For optional quiz-title search in a class's completed session history, see the [class reports API](design-docs/API.md#class-reports).

## V3 Task 4: Quiz submission and approval

### 1. In plain English

An organizer spots an unclear question while reviewing a student's submission.
They choose **Edit quiz** from the preview, make the correction, and select
**Send back to student**. QuizBurg withdraws the request and tells the student to
review the changes before resubmitting. If the organizer rejects a quiz, its
**My quizzes** entry says **Rejected**. The owner and active collaborators can
open the quiz to read who rejected it and any feedback.

A student who hosts one session sees **Hosted** in their session history and
can open the host report directly. If they play a second session for zero
points and miss a third, their history shows **Played** and **Absent** for
those sessions. An organizer viewing that student's report sees 1 of 2 eligible
sessions attended (50%).

### 2. Assumptions and design choices

- `quiz.class_id` is the authoritative class. Active faculty organizers can edit
  non-archived quizzes they can already open in that class. Owners control
  publishing and collaborator management. Active class members who own or
  collaborate on a quiz can submit a published version.
- Submission rows are permanent audit history. Decisions and withdrawals are
  terminal, self-approval is allowed, and conditional updates give competing
  decisions one winner.
- A committed content change withdraws pending submissions in the same database
  transaction. The notification goes out after the commit.
- A newer draft makes the older publication stale for submission and approval
  and blocks starting a new session. Publish the revision and get it approved
  before hosting again. Existing sessions stay pinned to their original
  version, including the questions and the title shown in history.
- Archived classes keep readable submission history but cannot receive new
  submissions, approve versions, or host new sessions. Rejection and withdrawal
  remain available to close pending records.
- Inaccessible classes, submissions, and versions use non-leaking `404`
  responses. Visible users without organizer or withdrawal authority receive
  `403`.

### 3. Technical implementation

Migration `0010_quiz_submission` adds the submission model, restrictive audit
foreign keys, decision-field checks, and a stored generated
`active_version_id`. A unique key on `(class_id, active_version_id)` prevents
concurrent pending or approved duplicates while allowing rejected or withdrawn
versions to be submitted again. Migration `0020_quiz_submission_rejection_comment`
stores optional rejection feedback, and `0021_quiz_submission_returned_for_revision`
records an instructor return. The quiz page shows feedback to the owner and
active collaborators. The full submission preview has separate permissions.

Live-session creation checks the current version's approval. Completed-session
reports and exports use the stored host ID to distinguish Hosted from Absent.
A participant who scores zero still counts as Played.

See the [API reference](design-docs/API.md) for the current contract, including edit
permissions, submission decisions, feedback, and report fields. The
[Task 4 overview](design-docs/V3_TASK4_QUIZ_SUBMISSION_APPROVAL.md) and
[original Task 4 design](design-docs/V3_TASK4_SUBMISSION_APPROVAL_DRAFT.md) describe
the initial approval workflow and schema.

### 4. Run the full-stack browser checks

From `frontend/`, run `npm run test:browser:full-stack` after installing the
frontend dependencies and Playwright Chromium. Set `E2E_DATABASE_URL` to a
disposable local MySQL 8 test database with all repository migrations applied,
including `0021_quiz_submission_returned_for_revision`. Use `BACKEND_PYTHON` if
the backend Python environment lives outside `backend/.venv`. Run the browser and
backend test suites serially if they share a test database.

## Development Workflow

Before starting a new feature, update your local `main` branch:

```bash
git checkout main
git pull origin main
```

Create a new branch for your feature:

```bash
git checkout -b feature/feature-name
```

For example:

```bash
git checkout -b feature/question-response
```

After completing your work:

```bash
git add .
git commit -m "Add question response feature"
git push origin feature/question-response
```

Then create a pull request to merge the feature into `main`.

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every pull request into `main`, on every push to `main`, and by hand from **Actions → CI → Run workflow**. It has three jobs, and a ruleset on `main` requires all three to pass before a PR can merge:

| Check | What it does |
|---|---|
| `backend` | Applies every migration in `database/migrations/` to a fresh MySQL 8 container, then runs the whole pytest suite against it, including the migration, authorization, locking and optimistic-concurrency tests. Fails if any MySQL test is skipped. |
| `frontend` | `npm ci`, `npm test`, `npm run lint` and `npm run build`, with placeholder Auth0 values. |
| `containers` | Validates the Compose files with `deploy/.env.example` and builds the backend and frontend images. Images are never pushed and nothing is deployed. |

- A newer push to the same PR cancels the older run.
- When a job fails, its test reports and logs are attached to the run under **Artifacts**.
- Don't rename the jobs. Their names are the required checks in the `main` ruleset (**Settings → Rules → Rulesets**).
- Deployment stays manual ([design-docs/DEPLOYMENT.md](design-docs/DEPLOYMENT.md)) until the Reclaim migration, backups, credentials and rollback steps are settled.

To run the MySQL tests locally the way CI does, migrate a database whose name contains `test` and set `TEST_DATABASE_URL` (see `backend/.env.example`). Without it, those tests are skipped.

## Environment Variables

Do not commit passwords, API keys, database credentials, or other secrets.

Local environment variables should be stored in `.env` files, which are ignored by Git.

## Docker deployment

Production-ready Dockerfiles and Compose configuration are included for the
React frontend, FastAPI backend, and an optional persistent MySQL container.
See [design-docs/DEPLOYMENT.md](design-docs/DEPLOYMENT.md) for local verification and Reclaim
deployment instructions.
