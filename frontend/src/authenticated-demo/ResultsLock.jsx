import { useAction, useApi } from "./rest";
import RequestError from "./RequestError";
import "./results-lock.css";

// A locked quiz shows its players only their score: no questions, answers
// or explanations (backend/app/services/results_lock.py). Class organizers
// lock and unlock it from the quiz page or a session's results.

export function LockIcon({ open = false }) {
  return (
    <svg
      className="rl-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={open ? "M5 7V5a3 3 0 0 1 5.8-1" : "M5 7V5a3 3 0 0 1 6 0v2"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="3" y="7" width="10" height="7.5" rx="1.2" fill="currentColor" />
    </svg>
  );
}

export function LockedTag({ label = "Scores only" }) {
  return (
    <span className="rl-tag" title="Players see only their score">
      <LockIcon />
      {label}
    </span>
  );
}

export function ResultsLockButton({
  classId,
  quizId,
  locked,
  onChange,
  className = "",
}) {
  const api = useApi();
  const action = useAction();

  async function toggle() {
    const result = await action.run(() =>
      api(`/classes/${classId}/quizzes/${quizId}/results-lock`, {
        method: "PUT",
        body: JSON.stringify({ locked: !locked }),
      }),
    );
    if (result) onChange?.(result.results_locked);
  }

  return (
    <>
      <button
        type="button"
        className={`rl-button ${locked ? "is-locked" : ""} ${className}`.trim()}
        disabled={action.busy}
        title={
          locked
            ? "Students can see only their score. Unlock to let them review the questions and answers."
            : "Lock so students see only their score, not the questions, answers or explanations."
        }
        onClick={() => void toggle()}
      >
        <LockIcon open={locked} />
        {/* On phones only the icon shows; the text stays the button's name. */}
        <span className="rl-label">
          {action.busy ? "Saving…" : locked ? "Unlock results" : "Lock results"}
        </span>
      </button>
      {action.error && (
        <span className="rl-error">
          <RequestError error={action.error} />
        </span>
      )}
    </>
  );
}

// Shown to organizers and hosts above a locked quiz's results.
export function LockedNotice({ children }) {
  return (
    <p className="rl-notice" role="status">
      <LockIcon />
      <span>
        <b>Results locked.</b> Students see only their score, not the
        questions, answers or explanations.
      </span>
      {children}
    </p>
  );
}
