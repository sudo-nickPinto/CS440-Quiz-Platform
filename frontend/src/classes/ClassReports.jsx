import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useRemembered } from "../authenticated-demo/remember";
import ConfirmDialog from "../authenticated-demo/ConfirmDialog";
import { useAction, useApi, useResource } from "../authenticated-demo/rest";
import { useConfirm } from "../authenticated-demo/useConfirm";
import RequestError from "../authenticated-demo/RequestError";
import {
  HostResults,
  ParticipantResults,
} from "../authenticated-demo/SessionResults";
import { useFileDownload } from "../authenticated-demo/useFileDownload";
import {
  attendanceLabel,
  formatAttendanceRate,
  formatScore,
  rowLink,
  sessionResultsPath,
} from "./classHelpers";
import { DateBlock, Fraction, GoLink, ReportTable, ScoreMeter } from "./ReportTable";
import { useClassResource } from "./classResources";
import { formatDateTime } from "../formatDate";

function validId(value) {
  return (
    /^[1-9]\d*$/.test(String(value ?? "")) &&
    Number.isSafeInteger(Number(value))
  );
}

const STATUS_LABELS = { LEFT: "Left the class", REMOVED: "Removed", INVITED: "Invited" };

function ReportFrame({ classId, title, meta, actions, error, children }) {
  return (
    <section className="cl-page">
      {/* Same header as the class page: back link on top, the full-width
          title, then the buttons. */}
      <header className="cl-classbar cl-head">
        <Link
          className="cl-button cl-secondary cl-head-back"
          to={validId(classId) ? `/app/classes/${classId}` : "/app/classes"}
        >
          <span aria-hidden="true">←</span> Class
        </Link>

        <div className="cl-class-title">
          <h1 title={typeof title === "string" ? title : undefined}>{title}</h1>
        </div>

        <p className="cl-head-meta">
          {meta ?? <span className="is-role is-member">Class report</span>}
        </p>

        {actions && <div className="cl-head-actions">{actions}</div>}
      </header>

      <RequestError error={error} />

      {children}
    </section>
  );
}

function ReportRequest({ valid, resource, children }) {
  if (!valid) {
    return (
      <div className="cl-state" role="alert">
        <h2>Invalid report address</h2>
        <p>Open this report from the class page.</p>
      </div>
    );
  }

  if (resource.loading) {
    return (
      <div className="cl-state" role="status">
        <h2>Loading report…</h2>
      </div>
    );
  }

  if (resource.error) {
    return (
      <div className="cl-state">
        <RequestError error={resource.error} retry={resource.reload} />
      </div>
    );
  }

  if (!resource.data) {
    return (
      <div className="cl-state" role="status">
        <p>No report was returned.</p>
      </div>
    );
  }

  return children(resource.data);
}

// The Excel exports are built by the backend from the same reports.
function ExcelButton({ file, path, name }) {
  return (
    <button
      type="button"
      className="cl-button"
      disabled={file.busy}
      onClick={() => void file.download(path, name)}
    >
      {file.busy ? "Preparing…" : "Export Excel"}
    </button>
  );
}

function SessionReport({ report, classId, canManage, onCorrected, refreshing }) {
  const backTo = `/app/classes/${classId}`;

  /*
   * The backend determines whether the response includes everybody's
   * results or only the caller's results.
   */
  if (report.view === "host") {
    return (
      <HostResults
        report={report}
        backTo={backTo}
        backLabel="Class"
        exportPath={`/classes/${classId}/sessions/${report.session_id}/export.xlsx`}
        exportName={`class-${classId}-session-${report.session_id}-results.xlsx`}
        exportLabel="Export Excel"
        onCorrected={onCorrected}
        refreshing={refreshing}
        personLink={
          canManage
            ? (player) =>
                player.account_id
                  ? `/app/classes/${classId}/students/${player.account_id}/report`
                  : null
            : null
        }
      />
    );
  }

  if (report.view === "participant") {
    return (
      <ParticipantResults
        report={report}
        backTo={backTo}
        backLabel="Class"
      />
    );
  }

  return (
    <p className="cl-section-note" role="alert">
      The server returned an unsupported report view.
    </p>
  );
}

export function ClassSessionReportPage() {
  const { classId, sessionId } = useParams();
  const valid = validId(classId) && validId(sessionId);

  const resource = useResource(
    valid ? `/classes/${classId}/sessions/${sessionId}/results` : null,
  );
  // Only organizers can open student reports.
  const classInfo = useClassResource(valid ? classId : null);
  const canManage = classInfo.status === "ready" && classInfo.data.canManage;

  return (
    <ReportRequest valid={valid} resource={resource}>
      {(report) => (
        <SessionReport
          report={report}
          classId={classId}
          canManage={canManage}
          onCorrected={resource.refresh}
          refreshing={resource.refreshing}
        />
      )}
    </ReportRequest>
  );
}

// The old per-quiz history page. Presentations now open in place on the
// class page's Presentations tab, so old links land there.
export function ClassQuizReportRedirect() {
  const { classId } = useParams();
  return (
    <Navigate
      replace
      to={
        validId(classId)
          ? `/app/classes/${classId}?section=Presentations`
          : "/app/classes"
      }
    />
  );
}

// A 0–1 share as a whole percent, or null when there's nothing to divide.
function share(part, whole) {
  return whole > 0 ? Math.min(Math.max(part / whole, 0), 1) : null;
}

function Bar({ value, tone = "" }) {
  return (
    <span className={`sr-bar ${tone}`.trim()} aria-hidden="true">
      <i style={{ width: `${Math.round((value ?? 0) * 100)}%` }} />
    </span>
  );
}

// The four headline cards: points, attendance, accuracy, and the student's
// average next to the class average.
function StudentStats({ report }) {
  const answered = (report.correct_count ?? 0) + (report.incorrect_count ?? 0);
  const accuracy = share(report.correct_count ?? 0, answered);
  const average = report.average_score;
  const classAverage = report.class_average;
  const top = Math.max(average ?? 0, classAverage ?? 0);
  const versus =
    average != null && classAverage > 0
      ? Math.round(((average - classAverage) / classAverage) * 100)
      : null;
  const ranks = report.sessions
    .filter((session) => session.rank != null)
    .map((session) => session.rank);
  const bestRank = ranks.length ? Math.min(...ranks) : null;

  return (
    <section className="sr-stats" aria-label="Report summary">
      <article className="sr-card is-points">
        <h2>Total points</h2>
        <strong>{formatScore(report.total_points)}</strong>
        <p>
          {report.session_count
            ? `${formatScore(Math.round(average))} a game over ${formatScore(report.session_count)} ${report.session_count === 1 ? "game" : "games"}`
            : "No games played yet"}
        </p>
        {bestRank != null && (
          <span className="sr-badge">Best finish #{bestRank}</span>
        )}
      </article>

      <article className="sr-card">
        <h2>Attendance</h2>
        <strong>
          {report.attendance_rate == null
            ? "—"
            : formatAttendanceRate(report.attendance_rate)}
        </strong>
        <Bar value={report.attendance_rate} />
        <p>
          {report.attendance_session_count
            ? `Played ${formatScore(report.session_count)} of ${formatScore(report.attendance_session_count)} sessions`
            : "No eligible sessions yet"}
        </p>
      </article>

      <article className="sr-card">
        <h2>Accuracy</h2>
        <strong>{accuracy == null ? "—" : `${Math.round(accuracy * 100)}%`}</strong>
        <Bar value={accuracy} tone="is-good" />
        <p>
          {answered
            ? `${formatScore(report.correct_count)} correct · ${formatScore(report.incorrect_count)} missed`
            : "No answers yet"}
        </p>
      </article>

      <article className="sr-card is-versus">
        <h2>Vs. class</h2>
        <strong
          className={versus == null ? "" : versus >= 0 ? "is-up" : "is-down"}
        >
          {versus == null ? "—" : `${versus >= 0 ? "+" : "−"}${Math.abs(versus)}%`}
        </strong>
        <dl className="sr-compare">
          <div>
            <dt>Student</dt>
            <dd>
              <Bar value={share(average ?? 0, top)} />
              <b>{average == null ? "—" : formatScore(Math.round(average))}</b>
            </dd>
          </div>
          <div>
            <dt>Class</dt>
            <dd>
              <Bar value={share(classAverage ?? 0, top)} tone="is-muted" />
              <b>
                {classAverage == null ? "—" : formatScore(Math.round(classAverage))}
              </b>
            </dd>
          </div>
        </dl>
      </article>
    </section>
  );
}

// The student's line for one session: "4 of 5 correct · rank #2".
function sessionLine(session, status) {
  if (status !== "Played") return status === "Hosted" ? "Hosted by the student" : status;
  return `${formatScore(session.correct)} of ${formatScore(session.question_count)} correct · rank #${session.rank}`;
}

const STUDENT_COLUMNS = ["", "", "cl-num", "", "cl-top-col", "cl-go-cell"];

// One row per quiz, like the Presentations tab: a quiz presented more than
// once opens in place to list each presentation.
function StudentReport({ report, classId, accountId }) {
  const navigate = useNavigate();
  const memory = `class:${classId}:student:${accountId}`;
  const [openId, setOpenId] = useRemembered(`${memory}:open`, null);

  const best = Math.max(
    1,
    ...report.sessions.map((session) => session.points ?? 0),
  );
  const groups = new Map();
  for (const session of report.sessions) {
    const key = session.quiz_id ?? session.quiz_title;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }

  const rows = [...groups.entries()].map(([quizKey, sessions]) => {
    const latest = sessions[0];
    const once = sessions.length === 1;
    const played = sessions.filter((session) => session.played);
    const eligible = sessions.filter(
      (session) => session.attendance_status !== "HOSTED",
    );
    const average = played.length
      ? played.reduce((sum, session) => sum + session.points, 0) / played.length
      : null;
    const ranks = played.map((session) => session.rank).filter((r) => r != null);
    const bestRank = ranks.length ? Math.min(...ranks) : null;
    const open = !once && openId === quizKey;
    const toggle = () => setOpenId(open ? null : quizKey);
    const detailId = `sr-quiz-${quizKey}`;
    const status = attendanceLabel(latest.attendance_status, latest.played);
    const latestTo = latest.played
      ? sessionResultsPath(classId, latest.session_id, { canViewClassReport: true })
      : null;

    return {
      key: quizKey,
      text: latest.quiz_title,
      ...(once
        ? latestTo ? { to: latestTo } : {}
        : {
            onToggle: toggle,
            open,
            after: open && (
              <StudentSessionRows
                key={detailId}
                classId={classId}
                sessions={sessions}
                best={best}
                navigate={navigate}
              />
            ),
          }),
      leadClass: `cl-date${played.length ? "" : " sr-missed"}`,
      cells: [
        <DateBlock value={latest.started_at} />,
        <span className="cl-quiz-cell">
          {once && latestTo ? (
            <Link className="cl-quiz-name" to={latestTo}>
              {latest.quiz_title}
            </Link>
          ) : (
            <span className="cl-quiz-name">
              {latest.quiz_title}
              {!once && (
                <span className="cl-fold-count">
                  {sessions.length} presentations
                </span>
              )}
            </span>
          )}
          <small>
            {once
              ? sessionLine(latest, status)
              : `Played ${played.length} of ${eligible.length}`}
          </small>
        </span>,
        once || !eligible.length ? (
          <span className={`sr-status is-${status.toLowerCase()}`}>{status}</span>
        ) : (
          <Fraction value={played.length} total={eligible.length} />
        ),
        average == null ? (
          <span className="cl-dim">—</span>
        ) : (
          <ScoreMeter
            value={average}
            max={best}
            label={`Average ${formatScore(Math.round(average))} points`}
          />
        ),
        bestRank == null ? (
          <span className="cl-dim">—</span>
        ) : (
          <span className="cl-top-cell">
            <b>#{bestRank}</b>
            <small>{once ? "rank" : "best rank"}</small>
          </span>
        ),
        once ? (
          latestTo && (
            <GoLink to={latestTo} label={`Results for ${latest.quiz_title}`} />
          )
        ) : (
          <button
            type="button"
            className="cl-stu-tog"
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={`${open ? "Hide" : "Show"} every presentation of ${latest.quiz_title}`}
            onClick={toggle}
          />
        ),
      ],
    };
  });

  return (
    <>
      <StudentStats report={report} />

      <ReportTable
        caption="Quizzes"
        rememberAs={memory}
        noun="quiz"
        tableClass="cl-rows sr-rows"
        columnClasses={STUDENT_COLUMNS}
        headers={["Last hosted", "Quiz", "Played", "Avg points", "Best rank", ""]}
        emptyTitle="No sessions yet"
        emptyText="No completed sessions are available in this class."
        rows={rows}
      />
    </>
  );
}

// Each presentation of one quiz, under its opened row.
function StudentSessionRows({ classId, sessions, best, navigate }) {
  return sessions.map((session, index) => {
    const status = attendanceLabel(session.attendance_status, session.played);
    const to = session.played
      ? sessionResultsPath(classId, session.session_id, { canViewClassReport: true })
      : null;
    const when = formatDateTime(session.started_at);
    return (
      <tr
        key={session.session_id}
        {...(to ? rowLink(navigate, to) : null)}
        className={`cl-sess-row${to ? " cl-click-row" : " sr-missed-row"}`}
      >
        <td className="cl-sess-lead">
          <b>P{sessions.length - index}</b>
        </td>
        <td>
          <span className="cl-quiz-cell">
            {to ? (
              <Link className="cl-quiz-name" to={to}>
                {when}
              </Link>
            ) : (
              <span className="cl-quiz-name">{when}</span>
            )}
            <small>{sessionLine(session, status)}</small>
          </span>
        </td>
        <td className="cl-num">
          <span className={`sr-status is-${status.toLowerCase()}`}>{status}</span>
        </td>
        <td>
          {session.played ? (
            <ScoreMeter
              value={session.points}
              max={best}
              label={`${formatScore(session.points)} points`}
            />
          ) : (
            <span className="cl-dim">—</span>
          )}
        </td>
        <td className="cl-top-col">
          {session.rank == null ? (
            <span className="cl-dim">—</span>
          ) : (
            <span className="cl-top-cell">
              <b>#{session.rank}</b>
              <small>rank</small>
            </span>
          )}
        </td>
        <td className="cl-go-cell">
          {to && <GoLink to={to} label={`Results for ${when}`} />}
        </td>
      </tr>
    );
  });
}

// "Remove from class" lives on the student's full report, for organizers.
// It keeps the student's past results and ends their access right away.
function RemoveStudentButton({ classId, accountId, name }) {
  const api = useApi();
  const action = useAction();
  const confirmer = useConfirm();
  const navigate = useNavigate();

  async function remove() {
    const confirmed = await confirmer.confirm({
      label: "Remove student",
      title: `Remove ${name} from this class?`,
      message:
        "They lose access right away. Their past results stay in the class reports.",
      confirmLabel: "Remove from class",
    });
    if (!confirmed) return;
    const removed = await action.run(async () => {
      await api(`/classes/${classId}/members/${accountId}`, {
        method: "DELETE",
      });
      return true;
    });
    if (removed) {
      navigate(`/app/classes/${classId}?view=admin&section=Students`, {
        replace: true,
      });
    }
  }

  return (
    <>
      <ConfirmDialog confirmer={confirmer} />
      <button
        type="button"
        className="cl-secondary cl-danger"
        disabled={action.busy}
        onClick={() => void remove()}
      >
        Remove from class
      </button>
      {action.error && (
        <p className="cl-feedback cl-error" role="alert">
          {action.error.message}
        </p>
      )}
    </>
  );
}

export function ClassStudentReportPage() {
  const { classId, accountId } = useParams();
  const valid = validId(classId) && validId(accountId);

  const classInfo = useClassResource(classId);
  const canManage = classInfo.status === "ready" && classInfo.data.canManage;
  const resource = useResource(
    valid && canManage ? `/classes/${classId}/students/${accountId}/results` : null,
  );
  const file = useFileDownload();
  const canRemove = canManage && !classInfo.data.archived;

  if (valid && (
    (classInfo.status === "ready" && !canManage) ||
    resource.error?.code === "not_class_organizer"
  )) {
    return <Navigate replace to={`/app/classes/${classId}?view=user&section=Reports`} />;
  }

  return (
    <ReportFrame
      classId={classId}
      title={resource.data ? resource.data.display_name : "Student report"}
      meta={
        <>
          <span className="is-role is-member">Student report</span>
          {resource.data?.email && <span>{resource.data.email}</span>}
          {resource.data && resource.data.status !== "ACTIVE" && (
            <span>{STATUS_LABELS[resource.data.status] ?? "Not active"}</span>
          )}
        </>
      }
      actions={
        canManage && resource.data && (
          <div className="cl-actions">
            <ExcelButton
              file={file}
              path={`/classes/${classId}/students/${accountId}/export.xlsx`}
              name={`class-${classId}-student-${accountId}-results.xlsx`}
            />
            {canRemove && (
              <RemoveStudentButton
                classId={classId}
                accountId={accountId}
                name={resource.data.display_name}
              />
            )}
          </div>
        )
      }
      error={file.error}
    >
      <ReportRequest
        valid={valid}
        resource={canManage ? resource : {
          loading: classInfo.status === "loading",
          error: classInfo.error,
          reload: classInfo.reload,
        }}
      >
        {(report) => (
          <StudentReport report={report} classId={classId} accountId={accountId} />
        )}
      </ReportRequest>
    </ReportFrame>
  );
}
