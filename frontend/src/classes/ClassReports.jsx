import { Link, Navigate, useNavigate, useParams } from "react-router";
import ConfirmDialog from "../authenticated-demo/ConfirmDialog";
import { useAction, useApi, useResource } from "../authenticated-demo/rest";
import { useConfirm } from "../authenticated-demo/useConfirm";
import RequestError from "../authenticated-demo/RequestError";
import {
  HostResults,
  ParticipantResults,
} from "../authenticated-demo/SessionResults";
import { useFileDownload } from "../authenticated-demo/useFileDownload";
import { attendanceLabel, formatAttendanceRate, rowLink, sessionResultsPath } from "./classHelpers";
import { useClassResource } from "./classResources";
import { formatDateTime } from "../formatDate";

function validId(value) {
  return (
    /^[1-9]\d*$/.test(String(value ?? "")) &&
    Number.isSafeInteger(Number(value))
  );
}

function number(value) {
  return value == null ? "—" : Number(value).toLocaleString();
}

// Averages are whole points, as on the class page (2,128, not 2,128.4).
function rounded(value) {
  return value == null ? "—" : Math.round(Number(value)).toLocaleString();
}

const date = (value) => formatDateTime(value);

function ReportFrame({ classId, title, actions, error, children }) {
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
          <span className="is-role is-member">Class report</span>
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

function Summary({ items }) {
  return (
    <section className="cl-summary" aria-label="Report summary">
      {items.map(([label, value]) => (
        <div className="cl-stat" key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </section>
  );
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

function SessionReport({ report, classId, onCorrected, refreshing }) {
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

  return (
    <ReportRequest valid={valid} resource={resource}>
      {(report) => (
        <SessionReport
          report={report}
          classId={classId}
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

function StudentReport({ report, classId }) {
  const navigate = useNavigate();

  return (
    <>
      <Summary
        items={[
          ["Sessions played", number(report.session_count)],
          ["Average points", rounded(report.average_score)],
          ["Total points", number(report.total_points)],
          [
            "Attendance",
            report.attendance_rate == null
              ? "No eligible sessions"
              : formatAttendanceRate(report.attendance_rate),
          ],
          ["Eligible sessions", number(report.attendance_session_count)],
          ["Correct answers", number(report.correct_count)],
          ["Incorrect / unanswered", number(report.incorrect_count)],
          ["Class average", rounded(report.class_average)],
        ]}
      />

      <p className="cl-section-note">
        Attendance excludes sessions the student hosted. Average points use
        sessions the student played. Unanswered questions count as incorrect.
      </p>

      <div className="cl-table-wrap">
        {/* Phones stack each row into a card; data-label names each cell. */}
        <table className="cl-table cl-stack-table">
          <caption className="cl-sr">Student session history</caption>

          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Quiz</th>
              <th scope="col">Participation</th>
              <th scope="col">Points</th>
              <th scope="col">Correct</th>
              <th scope="col">Incorrect</th>
              <th scope="col">Rank</th>
              <th scope="col">Report</th>
            </tr>
          </thead>

          <tbody>
            {report.sessions.map((session) => {
              const status = attendanceLabel(session.attendance_status, session.played);
              const played = status === "Played";
              const to = played ? sessionResultsPath(classId, session.session_id, {
                canViewClassReport: true,
              }) : null;
              return (
                <tr key={session.session_id} {...(to && rowLink(navigate, to))}>
                  <td data-label="Date">{date(session.started_at)}</td>
                  <td data-label="Quiz">{session.quiz_title}</td>
                  <td data-label="Participation">{status}</td>
                  <td data-label="Points">{played ? number(session.points) : "—"}</td>
                  <td data-label="Correct">{played ? number(session.correct) : "—"}</td>
                  <td data-label="Incorrect">{played ? number(session.incorrect) : "—"}</td>
                  <td data-label="Rank">{played ? number(session.rank) : "—"}</td>
                  <td data-label="Report">
                    {to ? (
                      <Link to={to}>Session report →</Link>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}

            {report.sessions.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <div className="cl-state">
                    <p>No completed sessions are available in this class.</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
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
      title={
        resource.data
          ? `${resource.data.display_name} — report`
          : "Student report"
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
        {(report) => <StudentReport report={report} classId={classId} />}
      </ReportRequest>
    </ReportFrame>
  );
}
