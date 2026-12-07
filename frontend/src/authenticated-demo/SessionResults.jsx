import { useEffect, useRef, useState } from "react";
import { readRemembered, writeRemembered } from "./remember";
import QuestionWheel from "./QuestionWheel";
import {
  Link,
  Navigate,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router";
import { useAction, useApi, useResource } from "./rest";
import { classPagePath } from "../classes/classPaths";
import { useGuestQuizPath } from "../guest/guestSession";
import RequestError from "./RequestError";
import { useFileDownload } from "./useFileDownload";
import {
  canCorrectSessionQuestion,
  canSelectCorrectChoice,
  correctionModesForChoice,
  correctionRequest,
} from "./sessionCorrections";
import "./session-results.css";
import { LockIcon, LockedNotice, ResultsLockButton } from "./ResultsLock";
import { formatDateTime } from "../formatDate";

const LABEL = {
  correct: "Correct",
  wrong: "Wrong",
  missed: "No answer",
  not_played: "Not played",
};

// Shorter words for the tags on the report card tiles.
const TAG = {
  correct: "Correct",
  wrong: "Wrong",
  missed: "Missed",
  not_played: "Skipped",
};

const fmt = (value) => Number(value).toLocaleString();

const seconds = (value) =>
  value == null ? "—" : (value / 1000).toFixed(1) + "s";

const letterOf = (index) => String.fromCharCode(65 + index);

// A result square that shows the result by color only (sky correct,
// apricot wrong, sand missed, dashed paper not played); the label is in
// the tooltip and for screen readers.
function Mark({ answer, order }) {
  return (
    <span
      className={"rr-mark " + answer.state}
      role="img"
      title={"Q" + order + ": " + LABEL[answer.state]}
      aria-label={"Q" + order + ": " + LABEL[answer.state]}
    />
  );
}

function Stat({ label, value }) {
  return (
    <div className="rr-stat">
      <small>{label}</small>
      <strong>{value}</strong>
    </div>
  );
}

function RescoreNotice({ report }) {
  if (!report.score_revision) return null;

  return (
    <aside className="rr-rescore-notice" role="status">
      <strong>Results updated</strong>
      <span>
        This session has been rescored {report.score_revision} {report.score_revision === 1 ? "time" : "times"}.
        {report.rescored_at
          ? ` Latest update: ${new Date(report.rescored_at).toLocaleString()}.`
          : ""}
      </span>
    </aside>
  );
}

function CorrectionConfirmation({ currentChoices, selectedChoice, busy, pendingMode, onConfirm, onCancel, promptRef }) {
  const modes = correctionModesForChoice(currentChoices, selectedChoice);
  const alreadyCorrect = modes[0] === "REMOVE";
  const currentLabels = currentChoices.map((choice) => choice.text).join(", ");

  return (
    <section
      className="rr-correction-prompt"
      aria-label="Confirm correct answer change"
      ref={promptRef}
      tabIndex={-1}
    >
      <p>
        <strong>Are you sure you want to make this change?</strong><br />
        Currently accepted: <b>{currentLabels}</b>. Selected: <b>{selectedChoice.text}</b>.
        Scores and ranks for this saved session will be recalculated.
      </p>
      <div className="rr-correction-actions">
        <button type="button" className="rr-button" disabled={busy} onClick={onCancel}>Cancel</button>
        {alreadyCorrect ? (
          <button type="button" className="rr-button orange" disabled={busy} onClick={() => onConfirm("REMOVE")}>
            {busy && pendingMode === "REMOVE" ? "Rescoring…" : "Remove correct answer"}
          </button>
        ) : (
          <>
            <button type="button" className="rr-button" disabled={busy} onClick={() => onConfirm("REPLACE")}>
              {busy && pendingMode === "REPLACE" ? "Rescoring…" : "Replace correct answer"}
            </button>
            <button type="button" className="rr-button orange" disabled={busy} onClick={() => onConfirm("ADD")}>
              {busy && pendingMode === "ADD" ? "Rescoring…" : "Add another correct answer"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Title({ report, host, children, backTo, backLabel }) {
  const destination =
    backTo || "/app/classes";

  const label = backLabel || "Classes";

  return (
    <header className="rr-title">
      <Link className="rr-button" to={destination}>
        ← {label}
      </Link>

      <div>
        <small>{host ? "Session results" : "Your report card"}</small>
        <h1>{report.quiz_title}</h1>
        <p>
          Hosted by {report.host_name} ·{" "}
          {formatDateTime(report.ended_at, "Session ended")}
        </p>
      </div>

      {children}
    </header>
  );
}

function AnswerDetail({ question, answer, total, nav }) {
  return (
    <section className="rr-answer-detail" aria-live="polite">
      <div className="rr-panel-heading">
        <span>
          Question {question.order} of {total}
        </span>
        <span className="rr-detail-tools">
          <span className={"rr-result " + answer.state}>
            {LABEL[answer.state]} · {fmt(answer.points)} pts
          </span>
          {nav}
        </span>
      </div>

      <div className="rr-detail-body">
        <h3>{question.text}</h3>

        <div className="rr-choices">
          {question.choices.map((choice, index) => {
            const selected = answer.choice_id === choice.id;

            return (
              <div
                key={choice.id}
                className={
                  "rr-choice " +
                  (choice.correct ? "correct" : selected ? "wrong" : "dim")
                }
              >
                <b>{letterOf(index)}</b>

                <div>
                  <strong>{choice.text}</strong>
                  <small>
                    {choice.correct && selected
                      ? "Your answer · correct"
                      : choice.correct
                        ? "Correct answer"
                        : selected
                          ? "Your answer"
                          : ""}
                  </small>
                </div>
              </div>
            );
          })}
        </div>

        <div className="rr-facts">
          <Stat
            label={"Answer time · limit " + question.seconds + "s"}
            value={seconds(answer.time_ms)}
          />

          <Stat
            label={"Points · maximum " + fmt(question.base_points)}
            value={fmt(answer.points)}
          />

          <div className="rr-explanation">
            <small>Why</small>
            <p className={question.explanation ? "" : "rr-none"}>
              {question.explanation ||
                "The host didn’t add an explanation for this one."}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function PlayerAnswers({ report, player }) {
  return (
    <div className="rr-expanded">
      <div className="rr-xp">
        <div className="rr-panel-heading">
          <span>{player.name}</span>
          <span>
            {player.correct}/{report.played_count} · {fmt(player.points)} pts
          </span>
        </div>

        <div className="rr-al-head" aria-hidden="true">
          <span />
          <span>Q</span>
          <span>Question · their answer</span>
          <span>Time</span>
          <span>Points</span>
        </div>

        {report.questions.map((q, i) => {
          const answer = player.answers[i];
          const selectedIndex = q.choices.findIndex(
            (c) => c.id === answer.choice_id,
          );
          const selected = q.choices[selectedIndex];
          const correct = q.choices
            .map((c, index) => ({ ...c, index }))
            .filter((c) => c.correct)
            .map((c) => letterOf(c.index) + ". " + c.text)
            .join(" / ");

          return (
            <div className="rr-answer-line" key={q.question_id}>
              <Mark answer={answer} order={q.order} />
              <strong>Q{q.order}</strong>

              <div>
                <strong>{q.text}</strong>
                <p>
                  {selected
                    ? letterOf(selectedIndex) + ". " + selected.text
                    : LABEL[answer.state]}
                </p>
                {answer.state !== "correct" && <small>Correct: {correct}</small>}
              </div>

              <span>{seconds(answer.time_ms)}</span>
              <strong>{fmt(answer.points)}</strong>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function People({ title, kind, people, questionIndex, onPerson }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? people : people.slice(0, 8);

  return (
    <section className="rr-people">
      <h4>
        {title} · <b>{people.length}</b>
      </h4>

      <div className="rr-chips">
        {visible.map((p) => (
          <button type="button" key={p.id} onClick={() => onPerson(p.id)}>
            {p.name}
            {kind === "correct" && (
              <span>{seconds(p.answers[questionIndex].time_ms)}</span>
            )}
          </button>
        ))}

        {!people.length && <p>Nobody.</p>}

        {people.length > 8 && (
          <button type="button" onClick={() => setExpanded(!expanded)}>
            {expanded ? "Show fewer" : "+" + (people.length - 8) + " more"}
          </button>
        )}
      </div>
    </section>
  );
}

function QuestionBreakdown({ question, index, players, onPerson, report, onCorrected, refreshing }) {
  const api = useApi();
  const applyAction = useAction();
  const [editingCorrectAnswer, setEditingCorrectAnswer] = useState(false);
  const [selectedChoiceId, setSelectedChoiceId] = useState(null);
  const [complete, setComplete] = useState("");
  const [pendingMode, setPendingMode] = useState(null);
  const correctionPrompt = useRef(null);
  const canCorrect = canCorrectSessionQuestion(report, question);
  const currentChoices = question.choices.filter((choice) => choice.correct);
  const selectedChoice = question.choices.find((choice) => choice.id === selectedChoiceId);
  const correctionBusy = applyAction.busy || refreshing;

  useEffect(() => {
    if (!selectedChoice) return undefined;
    const frame = window.requestAnimationFrame(() => {
      correctionPrompt.current?.focus();
      correctionPrompt.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedChoice]);

  function closeCorrection() {
    setEditingCorrectAnswer(false);
    setSelectedChoiceId(null);
  }

  function selectCorrectAnswer(choice) {
    if (!canSelectCorrectChoice({
      editing: editingCorrectAnswer,
      choice,
      currentChoices,
      busy: correctionBusy,
    })) return;
    setComplete("");
    setSelectedChoiceId((selectedId) =>
      selectedId === choice.id ? null : choice.id
    );
  }

  async function applyCorrection(mode) {
    if (!selectedChoice) return;
    let correctionError = null;
    setPendingMode(mode);
    const result = await applyAction.run(() =>
      api(
        `/sessions/${report.session_id}/questions/${question.session_question_id}/correct-answer`,
        {
          method: "POST",
          body: JSON.stringify(
            correctionRequest(selectedChoiceId, mode, report.score_revision),
          ),
        },
      ).catch((error) => {
        correctionError = error;
        throw error;
      }),
    );
    setPendingMode(null);
    if (!result) {
      if (correctionError?.code === "score_revision_conflict") {
        applyAction.clearError();
        closeCorrection();
        setComplete("Someone else updated these results. The latest answers and scores were loaded; review them before trying again.");
        onCorrected?.();
      }
      return;
    }
    closeCorrection();
    setComplete(`Question ${question.order} was corrected and the saved results were rescored.`);
    onCorrected?.();
  }

  const byState = (state) =>
    players.filter((p) => p.answers[index].state === state);

  const right = byState("correct").sort(
    (a, b) =>
      a.answers[index].time_ms - b.answers[index].time_ms || a.rank - b.rank,
  );

  const percentage = players.length
    ? Math.round((right.length / players.length) * 100)
    : 0;

  const groups = [
    ...question.choices.map((choice, i) => ({
      key: choice.id,
      letter: letterOf(i),
      label: letterOf(i) + ". " + choice.text,
      count: players.filter((p) => p.answers[index].choice_id === choice.id)
        .length,
      correct: choice.correct,
    })),
    {
      key: "missed",
      letter: "—",
      label: "No answer",
      count: byState("missed").length,
      missed: true,
    },
  ];

  const share = (count) =>
    players.length ? Math.round((count / players.length) * 100) : 0;

  return (
    <details className="rr-question">
      <summary>
        <span className="rr-rank pale">Q{question.order}</span>
        <strong>{question.text}</strong>
        <span className="rr-pct">
          {question.played ? (
            <>
              <span className="rr-meter" aria-hidden="true">
                <i style={{ width: percentage + "%" }} />
              </span>
              <b>{percentage}%</b>
              <span className="ui-sr"> correct</span>
            </>
          ) : (
            "Not played"
          )}
        </span>
        <i className="rr-tog" aria-hidden="true" />
      </summary>

      {!question.played ? (
        <p className="rr-padding">This question was not played.</p>
      ) : (
        <div className="rr-expanded">
          <div className="rr-xp">
            <div className="rr-panel-heading">
              <span>Q{question.order} · Answer split</span>
              <span className="rr-correction-tools">
                <span>{right.length}/{players.length} correct</span>
                {canCorrect && !editingCorrectAnswer && (
                  <button
                    type="button"
                    className="rr-edit-answer-button"
                    disabled={refreshing}
                    onClick={() => {
                      setComplete("");
                      setEditingCorrectAnswer(true);
                    }}
                  >
                    Edit correct answer
                  </button>
                )}
                {editingCorrectAnswer && (
                  <button
                    type="button"
                    className="rr-edit-answer-button"
                    disabled={correctionBusy}
                    onClick={closeCorrection}
                  >
                    Cancel edit
                  </button>
                )}
              </span>
            </div>

            {editingCorrectAnswer && (
              <p className="rr-correction-hint" role="status">
                Click an answer letter to choose the answer that should have been marked correct. Nothing changes until you confirm the rescore.
              </p>
            )}
            {complete && <p className="rr-correction-success" role="status">{complete}</p>}

            <div className="rr-breakdown">
              <div className="rr-padding">
                {groups.map((group) => {
                  const choice = question.choices.find((item) => item.id === group.key);
                  const selectable = canSelectCorrectChoice({
                    editing: editingCorrectAnswer,
                    choice,
                    currentChoices,
                    busy: correctionBusy,
                  });
                  return (
                  <div
                    className={
                      "rr-bar-row" +
                      (group.correct ? " correct" : "") +
                      (group.missed ? " is-missed" : "") +
                      (selectedChoiceId === group.key ? " is-selected" : "")
                    }
                    key={group.key}
                  >
                    {selectable ? (
                      <button
                        type="button"
                        className="rr-let rr-let-button"
                        aria-label={
                          selectedChoiceId === group.key
                            ? `Cancel selection of answer ${group.label}`
                            : `Select answer ${group.label} as correct`
                        }
                        disabled={correctionBusy}
                        onClick={() => selectCorrectAnswer(choice)}
                      >
                        {group.letter}
                      </button>
                    ) : (
                      <span className="rr-let" aria-hidden="true">{group.letter}</span>
                    )}
                    <strong>
                      {group.label}
                      {group.correct && <em> Correct</em>}
                    </strong>
                    <span className="rr-track" aria-hidden="true">
                      <i style={{ width: share(group.count) + "%" }} />
                    </span>
                    <span className="rr-n">
                      <b>{share(group.count)}%</b>
                      <small>
                        {group.count} / {players.length}
                      </small>
                    </span>
                  </div>
                  );
                })}
              </div>

              <div>
                <People
                  title="Got it right"
                  kind="correct"
                  people={right}
                  questionIndex={index}
                  onPerson={onPerson}
                />
                <People
                  title="Got it wrong"
                  kind="wrong"
                  people={byState("wrong")}
                  questionIndex={index}
                  onPerson={onPerson}
                />
                <People
                  title="No answer"
                  kind="missed"
                  people={byState("missed")}
                  questionIndex={index}
                  onPerson={onPerson}
                />
              </div>
            </div>

            <RequestError error={applyAction.error} />
            {editingCorrectAnswer && currentChoices.length > 0 && selectedChoice && (
              <CorrectionConfirmation
                currentChoices={currentChoices}
                selectedChoice={selectedChoice}
                busy={correctionBusy}
                pendingMode={pendingMode}
                promptRef={correctionPrompt}
                onCancel={closeCorrection}
                onConfirm={(mode) => void applyCorrection(mode)}
              />
            )}
          </div>
        </div>
      )}
    </details>
  );
}

/*
 * The export defaults to the host's CSV. The class report passes the
 * class session's Excel export instead.
 */
export function HostResults({
  report,
  backTo,
  backLabel,
  exportPath = `/sessions/${report.session_id}/results/export.csv`,
  exportName = `session-${report.session_id}-results.csv`,
  exportLabel = "Export CSV",
  onCorrected,
  refreshing = false,
  personLink = null,
}) {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const file = useFileDownload();

  // ?tab= wins; otherwise the tab last open on this report.
  const tabMemory = `results:${exportPath}:tab`;
  const questionsTab =
    (params.get("tab") ?? readRemembered(tabMemory)) === "questions";
  const players = report.players;

  const average = (field) =>
    players.length
      ? players.reduce((sum, p) => sum + p[field], 0) / players.length
      : 0;

  const matches = (text) =>
    text.toLowerCase().includes(query.trim().toLowerCase());

  const filteredPlayers = players.filter((p) => matches(p.name));
  const filteredQuestions = report.questions.filter((q) => matches(q.text));

  function changeTab(tab) {
    writeRemembered(tabMemory, tab);
    setQuery("");
    setParams({ tab });
  }

  function showPerson(id) {
    setQuery("");
    setParams({ tab: "leaderboard", p: String(id) });

    window.requestAnimationFrame(() => {
      const row = document.getElementById("result-person-" + id);
      row?.querySelector("summary")?.focus();
      row?.scrollIntoView({ block: "nearest" });
    });
  }

  const shown = questionsTab ? filteredQuestions.length : filteredPlayers.length;

  return (
    <div className="rr" style={{ "--q": report.questions.length }}>
      <Title report={report} host backTo={backTo} backLabel={backLabel}>
        <span className="rl-title-actions">
          {report.can_lock_results && report.quiz_class_id && (
            <ResultsLockButton
              className="rr-button"
              classId={report.quiz_class_id}
              quizId={report.quiz_id}
              locked={report.results_locked}
              onChange={onCorrected}
            />
          )}
          <button
            type="button"
            className="rr-button orange"
            disabled={file.busy}
            onClick={() => void file.download(exportPath, exportName)}
          >
            {file.busy ? "Preparing…" : exportLabel}
          </button>
        </span>
      </Title>

      <RequestError error={file.error} />
      {report.results_locked && <LockedNotice />}
      <RescoreNotice report={report} />

      <div className="rr-summary">
        <Stat label="Participants" value={report.total_participants} />
        <Stat
          label="Average correct"
          value={
            <>
              {average("correct").toFixed(1)}
              <small> / {report.played_count}</small>
            </>
          }
        />
        <Stat
          label="Average points"
          value={fmt(Math.round(average("points")))}
        />
      </div>

      <nav className="rr-tabs" aria-label="Results view">
        <button
          type="button"
          aria-pressed={!questionsTab}
          onClick={() => changeTab("leaderboard")}
        >
          Leaderboard
        </button>
        <button
          type="button"
          aria-pressed={questionsTab}
          onClick={() => changeTab("questions")}
        >
          Questions
        </button>
      </nav>

      <div className="rr-toolbar">
        <input
          type="search"
          className="ui-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={questionsTab ? "Search questions" : "Search participants"}
          placeholder={
            questionsTab ? "Search questions…" : "Search participants…"
          }
        />
        <span className="ui-count" aria-live="polite">
          <strong>{shown}</strong>
          <span>
            {questionsTab
              ? shown === 1
                ? "question"
                : "questions"
              : shown === 1
                ? "player"
                : "players"}
          </span>
        </span>
      </div>

      {questionsTab ? (
        <section aria-label="Question breakdowns">
          <div className="rr-list-heading rr-q-head" aria-hidden="true">
            <span>#</span>
            <span>Question</span>
            <span>Correct</span>
            <span />
          </div>

          {filteredQuestions.map((q) => (
            <QuestionBreakdown
              key={q.question_id}
              question={q}
              index={report.questions.indexOf(q)}
              players={players}
              onPerson={showPerson}
              report={report}
              onCorrected={onCorrected}
              refreshing={refreshing}
            />
          ))}

          {!filteredQuestions.length && (
            <p className="rr-padding">No matching questions.</p>
          )}
        </section>
      ) : (
        <section aria-label="Leaderboard">
          <div className="rr-list-heading rr-lb-head" aria-hidden="true">
            <span>Rank</span>
            <span>Participant</span>
            <span className="rr-strip">
              {report.questions.map((q) => (
                <span key={q.question_id}>{q.order}</span>
              ))}
            </span>
            <span>Correct</span>
            <span>Points</span>
            <span />
          </div>

          {filteredPlayers.map((p) => (
            <details
              className="rr-player"
              id={"result-person-" + p.id}
              key={p.id + ":" + (params.get("p") === String(p.id))}
              open={params.get("p") === String(p.id) ? true : undefined}
            >
              <summary>
                <span className="rr-rank">{p.rank}</span>
                {/* In a class, organizers can open a player's student
                    report from their name, as on the Students tab. */}
                {personLink?.(p) ? (
                  <Link
                    className="rr-name rr-name-link"
                    to={personLink(p)}
                    title={`Open ${p.name}'s report`}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {p.name}
                  </Link>
                ) : (
                  <strong className="rr-name">{p.name}</strong>
                )}

                <span className="rr-strip">
                  {p.answers.map((answer, i) => (
                    <Mark
                      key={answer.question_id}
                      answer={answer}
                      order={report.questions[i].order}
                    />
                  ))}
                </span>

                <span className="rr-correct">
                  <b>{p.correct}</b>
                  <small> / {report.played_count}</small>
                  <span className="ui-sr"> correct</span>
                </span>
                <span className="rr-points">
                  <b>{fmt(p.points)}</b>
                  <span className="ui-sr"> points</span>
                </span>
                <i className="rr-tog" aria-hidden="true" />
              </summary>

              <PlayerAnswers report={report} player={p} />
            </details>
          ))}

          {!filteredPlayers.length && (
            <p className="rr-padding">No matching participants.</p>
          )}
        </section>
      )}
    </div>
  );
}

// A locked quiz: the server sent only the score, so show the score card
// and say why the questions aren't there.
function LockedParticipantResults({ report, player, backTo, backLabel }) {
  return (
    <div className="rr rr-me rr-me-locked">
      <nav className="rr-crumbs" aria-label="Breadcrumb">
        <Link className="rr-crumb-back" to={backTo || "/app/classes"}>
          ← {backLabel || "Classes"}
        </Link>
        <div className="rr-trail">
          <span>Classes /</span>
          <span>Results /</span>
          <b>{report.quiz_title}</b>
        </div>
      </nav>

      <div className="rr-me-content">
        <section className="rr-band rl-band" aria-label="Report card">
          <div className="rr-band-title">
            <h1>{report.quiz_title}</h1>
            <p>
              Hosted by <b>{report.host_name}</b> ·{" "}
              {formatDateTime(report.ended_at, "Session ended")}
            </p>
          </div>

          <div className="rr-bstat">
            <b>
              {fmt(player.points)}
              <small>pts</small>
            </b>
            <span>Speed points</span>
          </div>

          <div className="rr-bstat">
            <b>
              {player.correct}
              <small>/ {report.played_count}</small>
            </b>
            <span>Correct</span>
          </div>

          <div className="rr-bstat">
            <span className="rr-rank-tag">
              #{player.rank} <small>of {report.total_participants}</small>
            </span>
            <span>Your rank</span>
          </div>
        </section>

        <section className="rl-locked-panel" aria-labelledby="rl-locked-title">
          <LockIcon />
          <h2 id="rl-locked-title">Results are locked</h2>
          <p>
            Your instructor locked this quiz. You can see your score, but the
            questions, answers and explanations stay hidden.
          </p>
        </section>
      </div>
    </div>
  );
}

export function ParticipantResults({ report, backTo, backLabel }) {
  const [params, setParams] = useSearchParams();
  const player = report.players[0];

  if (!player) {
    return <p className="rr-padding">No saved individual result was found.</p>;
  }

  if (report.results_locked) {
    return (
      <LockedParticipantResults
        report={report}
        player={player}
        backTo={backTo}
        backLabel={backLabel}
      />
    );
  }

  const selected = Math.max(
    0,
    report.questions.findIndex(
      (q) => String(q.question_id) === params.get("q"),
    ),
  );

  const question = report.questions[selected];
  const answer = player.answers[selected];

  const answered = player.answers.filter((a) => a.time_ms !== null);

  const average = answered.length
    ? answered.reduce((sum, a) => sum + a.time_ms, 0) / answered.length
    : null;

  const fastest = player.answers
    .filter((a) => a.state === "correct")
    .sort((a, b) => a.time_ms - b.time_ms)[0];

  const fastestQ = report.questions.find(
    (q) => q.question_id === fastest?.question_id,
  );

  const count = (state) =>
    player.answers.filter((a) => a.state === state).length;

  function selectQuestion(index) {
    if (index >= 0 && index < report.questions.length) {
      setParams(
        { q: String(report.questions[index].question_id) },
        { replace: true },
      );
    }
  }

  // Phone wheel: scroll so the top of the question card sits at the top of
  // the screen; the question and its options then fit above the wheel bar.
  function frameQuestion({ smooth = false } = {}) {
    window.requestAnimationFrame(() => {
      const detail = document.querySelector(".rr-me .rr-answer-detail");
      if (!detail) return;
      const delta = detail.getBoundingClientRect().top - 8;
      if (Math.abs(delta) < 2) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      window.scrollBy({ top: delta, behavior: smooth && !reduce ? "smooth" : "auto" });
    });
  }

  function pickFromWheel(index, { live = false } = {}) {
    selectQuestion(index);
    frameQuestion({ smooth: !live });
  }

  const last = report.questions.length - 1;
  const nav = (
    <span className="rr-tbtns">
      <button
        type="button"
        disabled={selected === 0}
        aria-label="Previous question"
        onClick={() => selectQuestion(selected - 1)}
      >
        ← {selected === 0 ? "Prev" : "Q" + report.questions[selected - 1].order}
      </button>
      <button
        type="button"
        disabled={!question || selected >= last}
        aria-label="Next question"
        onClick={() => selectQuestion(selected + 1)}
      >
        {selected >= last ? "Next" : "Q" + report.questions[selected + 1].order}{" "}
        →
      </button>
    </span>
  );

  return (
    <div className="rr rr-me">
      <nav className="rr-crumbs" aria-label="Breadcrumb">
        <Link
          className="rr-crumb-back"
          to={backTo || "/app/classes"}
        >
          ← {backLabel || "Classes"}
        </Link>
        <div className="rr-trail">
          {!backTo?.startsWith("/app/play/") && <span>Classes /</span>}
          <span>Results /</span>
          <b>{report.quiz_title}</b>
        </div>
      </nav>

      <RescoreNotice report={report} />

      <div className="rr-me-content">
        <section className="rr-band" aria-label="Report card">
          <div className="rr-band-title">
            <h1>{report.quiz_title}</h1>
            <p>
              Hosted by <b>{report.host_name}</b> ·{" "}
              {formatDateTime(report.ended_at, "Session ended")}
            </p>
          </div>

          <div className="rr-bstat">
            <b>
              {fmt(player.points)}
              <small>pts</small>
            </b>
            <span>Speed points</span>
          </div>

          <div className="rr-bstat">
            <b>
              {player.correct}
              <small>/ {report.played_count}</small>
            </b>
            <span>
              Correct · {count("wrong")} wrong · {count("missed")} missed
            </span>
          </div>

          <div className="rr-bstat">
            <b>{seconds(average)}</b>
            <span>Avg. time</span>
          </div>

          <div className="rr-bstat">
            <b>
              {fastestQ ? (
                <>
                  Q{fastestQ.order}
                  <small>{seconds(fastest.time_ms)}</small>
                </>
              ) : (
                "—"
              )}
            </b>
            <span>Fastest right</span>
          </div>

          <div className="rr-bstat">
            <span className="rr-rank-tag">
              #{player.rank} <small>of {report.total_participants}</small>
            </span>
            <span>Your rank</span>
          </div>
        </section>

        <div className="rr-reader">
          <section className="rr-answer-map" aria-label="Your answers">
            <div className="rr-panel-heading">
              <span>Your answers</span>
            </div>

            <div className="rr-tiles">
              {report.questions.map((q, i) => (
                <button
                  type="button"
                  key={q.question_id}
                  className={"rr-tile " + player.answers[i].state}
                  aria-pressed={selected === i}
                  aria-label={
                    "Question " + q.order + ": " + LABEL[player.answers[i].state]
                  }
                  onClick={() => selectQuestion(i)}
                >
                  <span className="rr-tile-top">
                    <strong>Q{q.order}</strong>
                    <span className="rr-tile-tag">
                      {TAG[player.answers[i].state]}
                    </span>
                  </span>
                  <span className="rr-tile-bottom">
                    <small>
                      {player.answers[i].points
                        ? "+" + fmt(player.answers[i].points)
                        : "0 pts"}
                    </small>
                    <small>{seconds(player.answers[i].time_ms)}</small>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <div>
            {question && answer && (
              <AnswerDetail
                question={question}
                answer={answer}
                total={report.questions.length}
                nav={nav}
              />
            )}
          </div>
        </div>
      </div>

      <QuestionWheel
        questions={report.questions}
        answers={player.answers}
        selected={selected}
        onSelect={pickFromWheel}
        onEngage={frameQuestion}
      />
    </div>
  );
}

export default function SessionResults() {
  const { view, sessionId } = useParams();
  const { search } = useLocation();

  const valid =
    /^[1-9][0-9]*$/.test(sessionId || "") &&
    Number.isSafeInteger(Number(sessionId));

  // The report doesn't say which class the session was in; the session
  // itself does. "Back" always goes to that class.
  const session = useResource(valid ? "/sessions/" + sessionId : null);
  const classId = session.data?.class_id;
  // Temporary demo: guests go back to their quiz, never to a class.
  const guestQuizPath = useGuestQuizPath();
  const back = guestQuizPath
    ? { backTo: guestQuizPath, backLabel: "Back to the quiz" }
    : classId
      ? { backTo: classPagePath(classId), backLabel: "Class" }
      : {};

  const resource = useResource(
    valid
      ? "/sessions/" +
          sessionId +
          "/report" +
          (view === "me" ? "?personal=true" : "")
      : null,
  );

  if (!valid) return <p role="alert">Invalid session ID.</p>;

  if (resource.loading) {
    return (
      <p className="rr-padding" role="status">
        Loading saved results…
      </p>
    );
  }

  if (resource.error) {
    return (
      <section className="qp-content">
        <RequestError error={resource.error} retry={resource.reload} />
        <Link to={guestQuizPath || "/app/classes"}>
          {guestQuizPath ? "Back to the quiz" : "Back to classes"}
        </Link>
      </section>
    );
  }

  const report = resource.data;
  if (!report) return null;

  const host = report.view === "host";
  const expectedView = host ? "host" : "me";

  if (view !== expectedView) {
    return (
      <Navigate
        to={"/app/results/" + expectedView + "/" + sessionId + search}
        replace
      />
    );
  }

  if (report.status === "CANCELLED") {
    return (
      <div className="rr">
        <Title report={report} host={host} {...back} />
        <p className="rr-padding">
          This session was cancelled. No quiz results were recorded.
        </p>
      </div>
    );
  }

  return host ? (
    <HostResults
      report={report}
      onCorrected={resource.refresh}
      refreshing={resource.refreshing}
      {...back}
    />
  ) : (
    <ParticipantResults report={report} {...back} />
  );
}
