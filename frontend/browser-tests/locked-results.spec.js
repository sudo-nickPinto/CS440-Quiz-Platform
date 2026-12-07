// Locked quiz results: a player sees only their score; organizers lock and
// unlock from the quiz page and the session results. The API is mocked with
// the backend's response shapes; backend/tests/test_results_lock_api.py
// checks the real authorization and what the server leaves out.
import { expect, test } from "@playwright/test";

const CLASS_ID = 4;
const QUIZ_ID = 10;
const SESSION_ID = 21;
const TIME = "2026-12-01T15:00:00Z";

const PEOPLE = {
  organizer: { account_id: 1, role: "ADMIN", display_name: "Professor" },
  student: { account_id: 2, role: "USER", display_name: "Student" },
};

const QUESTION_TEXT = "Which layer routes packets?";
const RIGHT_ANSWER = "Network layer";
const EXPLANATION = "Routers work at layer 3.";

function fullReport(view, locked, canLock) {
  return {
    session_id: SESSION_ID,
    class_id: CLASS_ID,
    quiz_class_id: CLASS_ID,
    quiz_id: QUIZ_ID,
    view,
    status: "COMPLETED",
    quiz_title: "Networks midterm review",
    host_name: "Professor",
    ended_at: TIME,
    total_participants: 2,
    score_revision: 0,
    rescored_at: null,
    results_locked: locked,
    can_correct: canLock,
    can_lock_results: canLock,
    corrections: [],
    played_count: 1,
    questions: [
      {
        question_id: 500,
        session_question_id: 900,
        order: 1,
        text: QUESTION_TEXT,
        explanation: EXPLANATION,
        seconds: 20,
        base_points: 1000,
        played: true,
        corrected: false,
        choices: [
          { id: 1, text: RIGHT_ANSWER, correct: true },
          { id: 2, text: "Transport layer", correct: false },
        ],
      },
    ],
    players: [
      {
        id: 7,
        account_id: 2,
        name: "Student",
        rank: 1,
        points: 870,
        correct: 1,
        answers: [
          { question_id: 500, state: "correct", choice_id: 1, points: 870, time_ms: 4200 },
        ],
      },
      ...(view === "host"
        ? [{
            id: 8,
            account_id: 3,
            name: "Other student",
            rank: 2,
            points: 0,
            correct: 0,
            answers: [
              { question_id: 500, state: "wrong", choice_id: 2, points: 0, time_ms: 9000 },
            ],
          }]
        : []),
    ],
  };
}

// What the server sends a player while the quiz is locked.
function lockedPlayerReport() {
  const report = fullReport("participant", true, false);
  return {
    ...report,
    questions: [],
    corrections: [],
    players: report.players.map((player) => ({
      ...player,
      answers: [],
    })),
  };
}

async function mockApi(page, { as, locked = false }) {
  const me = PEOPLE[as];
  const organizer = as === "organizer";
  const state = { calls: [], locked };

  await page.route("**/__test_api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/__test_api", "");
    const method = request.method();
    const body = request.postData() ? request.postDataJSON() : null;
    state.calls.push({ method, path, body });
    const json = (value, status = 200) => route.fulfill({ status, json: value });

    if (method === "GET" && path === "/me") {
      return json({ ...me, is_active: true, avatar_key: null });
    }
    if (method === "GET" && path === `/sessions/${SESSION_ID}`) {
      return json({
        session_id: SESSION_ID,
        class_id: CLASS_ID,
        quiz_id: QUIZ_ID,
        status: "COMPLETED",
        join_code: "123456",
      });
    }
    if (
      method === "GET" &&
      (path === `/sessions/${SESSION_ID}/report` ||
        path === `/classes/${CLASS_ID}/sessions/${SESSION_ID}/results`)
    ) {
      if (organizer) return json(fullReport("host", state.locked, true));
      return json(
        state.locked ? lockedPlayerReport() : fullReport("participant", false, false),
      );
    }
    if (method === "GET" && path === `/quizzes/${QUIZ_ID}`) {
      return json({
        quiz_id: QUIZ_ID,
        author_id: PEOPLE.organizer.account_id,
        author_name: "Professor",
        collaborators: [],
        class_id: CLASS_ID,
        revision: 3,
        status: "PUBLISHED",
        visibility: "PRIVATE",
        created_at: TIME,
        updated_at: TIME,
        can_edit: organizer,
        hosting: { can_host: true, reason: null, message: null },
        approval_feedback: null,
        results_locked: state.locked,
        can_lock_results: organizer,
        version: {
          quiz_version_id: 100,
          version_number: 1,
          title: "Networks midterm review",
          description: null,
          created_at: TIME,
          published_at: TIME,
          questions: [],
        },
      });
    }
    if (
      method === "PUT" &&
      path === `/classes/${CLASS_ID}/quizzes/${QUIZ_ID}/results-lock`
    ) {
      state.locked = body.locked;
      return json({ quiz_id: QUIZ_ID, class_id: CLASS_ID, results_locked: body.locked });
    }
    if (method === "GET" && path === `/classes/${CLASS_ID}`) {
      return json({
        class_id: CLASS_ID,
        name: "Networks",
        current_role: organizer ? "ORGANIZER" : "MEMBER",
        membership_status: "ACTIVE",
        archived_at: null,
        join_code: "TEST1234",
        joining_open: true,
      });
    }
    // Anything else this page doesn't need (notifications, approval state).
    return json({ error: { code: "not_found", message: `${method} ${path}` } }, 404);
  });
  return state;
}

async function noHorizontalScroll(page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
}

for (const width of [1366, 390]) {
  test(`a player sees only their score on a locked quiz at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockApi(page, { as: "student", locked: true });

    await page.goto(`/app/results/me/${SESSION_ID}`);

    const card = page.getByRole("region", { name: "Report card" });
    await expect(card.getByText("870")).toBeVisible();
    await expect(card.getByText("#1")).toBeVisible();
    await expect(card.getByText("Correct", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Results are locked" })).toBeVisible();
    await expect(page.getByText(QUESTION_TEXT)).toHaveCount(0);
    await expect(page.getByText(RIGHT_ANSWER)).toHaveCount(0);
    await expect(page.getByText(EXPLANATION)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Your answers" })).toHaveCount(0);
    await noHorizontalScroll(page);
  });
}

test("the class report shows a locked quiz the same way", async ({ page }) => {
  await mockApi(page, { as: "student", locked: true });

  await page.goto(`/app/classes/${CLASS_ID}/sessions/${SESSION_ID}/report`);

  await expect(page.getByRole("heading", { name: "Results are locked" })).toBeVisible();
  await expect(page.getByText(QUESTION_TEXT)).toHaveCount(0);
});

test("an unlocked quiz still shows the player their answers", async ({ page }) => {
  await mockApi(page, { as: "student", locked: false });

  await page.goto(`/app/results/me/${SESSION_ID}`);

  await expect(page.getByRole("region", { name: "Your answers" })).toBeVisible();
  await expect(page.getByText(QUESTION_TEXT).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Results are locked" })).toHaveCount(0);
});

test("an organizer locks and unlocks results from the quiz page", async ({ page }) => {
  const state = await mockApi(page, { as: "organizer", locked: false });

  await page.goto(`/app/quizzes/${QUIZ_ID}`);
  await page.getByRole("button", { name: "Lock results" }).click();

  await expect(page.getByRole("button", { name: "Unlock results" })).toBeVisible();
  await expect(page.getByText("Results locked", { exact: true })).toBeVisible();
  expect(state.calls).toContainEqual({
    method: "PUT",
    path: `/classes/${CLASS_ID}/quizzes/${QUIZ_ID}/results-lock`,
    body: { locked: true },
  });

  await page.getByRole("button", { name: "Unlock results" }).click();
  await expect(page.getByRole("button", { name: "Lock results" })).toBeVisible();
  await expect(page.getByText("Results locked", { exact: true })).toHaveCount(0);
  expect(
    state.calls.filter((call) => call.method === "PUT").map((call) => call.body),
  ).toEqual([{ locked: true }, { locked: false }]);
});

test("an organizer sees and changes the lock on the session results", async ({ page }) => {
  const state = await mockApi(page, { as: "organizer", locked: true });

  await page.goto(`/app/classes/${CLASS_ID}/sessions/${SESSION_ID}/report`);

  await expect(page.getByText("Results locked.")).toBeVisible();
  // The organizer still has the full report.
  await expect(page.getByText("Other student").first()).toBeVisible();
  await page.getByRole("button", { name: "Unlock results" }).click();

  await expect(page.getByRole("button", { name: "Lock results" })).toBeVisible();
  await expect(page.getByText("Results locked.")).toHaveCount(0);
  expect(state.locked).toBe(false);
});

test("a student never gets the lock button", async ({ page }) => {
  await mockApi(page, { as: "student", locked: false });

  await page.goto(`/app/results/me/${SESSION_ID}`);
  await expect(page.getByRole("region", { name: "Your answers" })).toBeVisible();

  await expect(page.getByRole("button", { name: /Lock results|Unlock results/ })).toHaveCount(0);
});
