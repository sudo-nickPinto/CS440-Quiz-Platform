// The big banner label from classes-main.html ("CS 440", "ALGO"). Classes
// have no separate course code, so take a leading "CS 440"-style code from
// the name, or else its first word.
export function shortName(name) {
  const course = name.match(/^\s*([A-Za-z]{2,5})[\s-]?(\d{2,4}[A-Za-z]?)\b/);
  if (course) return `${course[1]} ${course[2]}`.toUpperCase();
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  // A short first word reads well on its own ("ARCHIVE"); a long one would
  // be cut mid-word ("INTRODUC"), so use the initials of the main words.
  if (words[0].length <= 8) return words[0].toUpperCase();
  const minor = new Set(["a", "an", "and", "&", "for", "in", "of", "on", "the", "to"]);
  const initials = words
    .filter((word) => !minor.has(word.toLowerCase()))
    .map((word) => word.match(/[A-Za-z0-9]/)?.[0] ?? "")
    .join("")
    .slice(0, 5);
  return (initials.length >= 2 ? initials : words[0]).toUpperCase();
}

export function copyText(text) {
  return navigator.clipboard?.writeText(text).catch(() => {});
}

export function pluralNoun(count, noun) {
  if (count === 1) return noun;
  return noun === "quiz" ? "quizzes" : `${noun}s`;
}

// Where a class's live session is, for the Live bar on the class page, so
// members know what they're walking into (design-docs/CLASS_APPROVAL.md §5).
export function liveState(session) {
  if (session.is_host) return "You're hosting";
  if (session.left) return "You left";
  const at = session.current_question_order;
  if (session.status === "ACTIVE" && at) {
    return session.question_count
      ? `Question ${at} of ${session.question_count}`
      : `Question ${at}`;
  }
  return "Lobby open";
}

// Whole numbers with separators; "—" when there is no value.
export function formatScore(value) {
  return value === null || value === undefined
    ? "—"
    : Number(value).toLocaleString();
}

// Report rows that open a page when clicked anywhere. Links and buttons in
// the row keep their own click, so nothing fires twice; modified clicks and
// text selection are left alone. Keyboard users use the row's own link.
const ROW_CONTROLS = "a, button, input, select, textarea, summary, label";

export function opensRow(event, selection = "") {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) &&
    !event.target?.closest?.(ROW_CONTROLS) &&
    !selection
  );
}

export function sessionResultsPath(classId, sessionId, { hosted, canViewClassReport }) {
  if (hosted) return `/app/results/host/${sessionId}`;
  return canViewClassReport
    ? `/app/classes/${classId}/sessions/${sessionId}/report`
    : null;
}

// Props for a <tr> that opens `to` (see .cl-click-row in class-admin.css).
export function rowLink(navigate, to) {
  return {
    className: "cl-click-row",
    onClick: (event) => {
      if (opensRow(event, globalThis.getSelection?.()?.toString() ?? "")) {
        navigate(to);
      }
    },
  };
}

// Sort choices for a class's "My quizzes" list (GET /classes/{id}/quizzes).
export const MY_QUIZ_SORTS = {
  recent: { label: "Recently edited", sort: "updated_at", order: "desc" },
  newest: { label: "Newest", sort: "created_at", order: "desc" },
  title: { label: "Title A–Z", sort: "title", order: "asc" },
};

export function myQuizzesPath(classId, page = 1, sortKey = "recent", pageSize = 25) {
  const choice = MY_QUIZ_SORTS[sortKey] ?? MY_QUIZ_SORTS.recent;
  return (
    `/classes/${classId}/quizzes?mine=true&page=${page}&page_size=${pageSize}` +
    `&sort=${choice.sort}&order=${choice.order}`
  );
}

export function quizAccessLabel(access) {
  return access === "OWNER" ? "Owner" : access === "EDITOR" ? "Editor" : "—";
}

export function quizStatusLabel(status) {
  return (
    { DRAFT: "Draft", PUBLISHED: "Published", ARCHIVED: "Archived" }[status] ??
    "—"
  );
}

// Sort choices for the approval queue (GET /classes/{id}/dashboard/submissions).
export const SUBMISSION_SORTS = {
  newest: { label: "Newest first", sort: "submitted_at", order: "desc" },
  oldest: { label: "Oldest first", sort: "submitted_at", order: "asc" },
  title: { label: "Quiz A–Z", sort: "title", order: "asc" },
  submitter: { label: "Submitter A–Z", sort: "submitter", order: "asc" },
};

export const SUBMISSION_FILTERS = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  WITHDRAWN: "Withdrawn",
  "": "All",
};

// The exact submitted version (V3 Task 6), or null for a bad address.
export function submissionPreviewPath(classId, submissionId) {
  const valid = (value) => /^[1-9]\d*$/.test(String(value ?? ""));
  if (!valid(classId) || !valid(submissionId)) return null;
  return `/classes/${classId}/dashboard/submissions/${submissionId}/preview`;
}

export function submissionsPath(
  classId,
  page = 1,
  sortKey = "newest",
  status = "",
  pageSize = 25,
) {
  const choice = SUBMISSION_SORTS[sortKey] ?? SUBMISSION_SORTS.newest;
  const filter = status in SUBMISSION_FILTERS && status ? `&status=${status}` : "";
  return (
    `/classes/${classId}/dashboard/submissions?page=${page}&page_size=${pageSize}` +
    `&sort=${choice.sort}&order=${choice.order}${filter}`
  );
}

// Sort choices for the approved quizzes a class can host.
export const APPROVED_SORTS = {
  recent: { label: "Recently approved", sort: "approved_at", order: "desc" },
  title: { label: "Title A–Z", sort: "title", order: "asc" },
};

export function approvedQuizzesPath(classId, page = 1, sortKey = "recent", pageSize = 24) {
  const choice = APPROVED_SORTS[sortKey] ?? APPROVED_SORTS.recent;
  return (
    `/classes/${classId}/dashboard/approved-quizzes?page=${page}&page_size=${pageSize}` +
    `&sort=${choice.sort}&order=${choice.order}`
  );
}

export function approvalLabel(status) {
  return (
    {
      PENDING: "Waiting for approval",
      APPROVED: "Approved",
      REJECTED: "Rejected",
      WITHDRAWN: "Withdrawn",
    }[status] ?? "Not submitted"
  );
}

// Admin view tabs, left to right. "Students" is the roster (students with
// their scores, plus co-organizers); "Presentations" shows class history by
// session or by quiz. Students are added from the header's "+ Add student".
export const ADMIN_SECTIONS = ["Students", "Presentations", "Approvals"];
// Maps a ?section= value onto the admin tabs, including the names of the
// tabs that were merged or removed (Quizzes, Members, Settings).
export function resolveAdminSection(requested) {
  if (requested === "Quizzes") {
    return { section: "Presentations", historyView: "quizzes" };
  }
  return {
    section: ADMIN_SECTIONS.includes(requested) ? requested : "Students",
    historyView: "sessions",
  };
}

// Member (User view) tabs. "My quizzes" contains quizzes the caller owns or
// collaborates on; "Reports" contains class sessions and personal results.
export const USER_SECTIONS = ["My quizzes", "Reports"];

export function resolveUserSection(requested) {
  if (requested === "Present" || requested === "My quizzes") {
    return "My quizzes";
  }
  if (
    requested === "Participate" ||
    requested === "History" ||
    requested === "Reports"
  ) {
    return "Reports";
  }
  return "My quizzes";
}

// My quizzes shows a withdrawn request until a new version is sent.
// Publishing (freezing a version) happens inside "Send for approval".
export function presentStatus(quiz) {
  if (quiz.status === "ARCHIVED") return { key: "archived", label: "Archived" };
  if (quiz.approval_feedback?.status === "REJECTED" || quiz.approval_status === "REJECTED") {
    return { key: "rejected", label: "Rejected" };
  }
  if (quiz.approval_feedback?.status === "WITHDRAWN") {
    return { key: "withdrawn", label: "Sent back" };
  }
  if (quiz.approval_status === "WITHDRAWN") return { key: "withdrawn", label: "Withdrawn" };
  // Sent and waiting: "Draft" next to "Withdraw request" read as unsent.
  if (quiz.status === "PUBLISHED" && quiz.approval_status === "PENDING") {
    return { key: "pending", label: "Pending" };
  }
  if (quiz.status === "PUBLISHED" && quiz.approval_status === "APPROVED") {
    return { key: "approved", label: "Approved" };
  }
  return { key: "draft", label: "Draft" };
}

// Editor tags for a quiz card or row: the first `max` names get their own
// tag, the rest fold into one "+N" tag.
export function collaboratorTags(names, max = 3) {
  const list = (names ?? []).filter(Boolean);
  return { shown: list.slice(0, max), rest: Math.max(0, list.length - max) };
}

// The one approval button on a My quizzes row and the short note under it.
//   send      Send for approval (orange; also after a rejection)
//   withdraw  Withdraw request (while waiting, for whoever sent it)
//   waiting   Waiting for approval (sent by a co-editor; not clickable)
//   approved  ✓ Approved (blue; not clickable)
// A draft on top of the published version has to be published first, and
// only the owner can publish, so co-editors can't send it.
export function approvalButton(quiz) {
  if (quiz.status === "ARCHIVED" || !quiz.my_access) return null;
  const status = quiz.approval_status;

  if (status === "APPROVED" && quiz.status === "PUBLISHED") {
    return { kind: "approved", label: "✓ Approved", disabled: true, note: null };
  }
  if (status === "PENDING" && quiz.status === "PUBLISHED") {
    return quiz.approval_sent_by_me
      ? { kind: "withdraw", label: "Withdraw request", disabled: false, note: null }
      : { kind: "waiting", label: "Waiting for approval", disabled: true, note: null };
  }

  const needsPublish = quiz.status === "DRAFT";
  const ownerOnly = needsPublish && quiz.my_access !== "OWNER";
  const note =
    status === "APPROVED"
      ? "Edited since approval"
      : status === "REJECTED"
        ? "Rejected"
        : null;
  return {
    kind: "send",
    label: "Send for approval",
    disabled: ownerOnly,
    title: ownerOnly ? "Only the quiz owner can send a new version" : undefined,
    note,
  };
}

// Sends the quiz's current content for approval. If there are edits since
// the last frozen version, publish them first (owner only), then submit
// that version.
export async function sendForApproval(api, classId, quiz) {
  let versionId = quiz.status === "PUBLISHED" ? quiz.published_version_id : null;
  if (!versionId) {
    const current = await api(`/quizzes/${quiz.quiz_id}`);
    const published = await api(
      `/classes/${classId}/quizzes/${quiz.quiz_id}/publish`,
      {
        method: "POST",
        body: JSON.stringify({ expected_revision: current.revision }),
      },
    );
    versionId = published.version.quiz_version_id;
  }
  return api(`/classes/${classId}/quiz-submissions`, {
    method: "POST",
    body: JSON.stringify({ quiz_version_id: versionId }),
  });
}

// Class rank by average points, best first. Students who never played have
// no rank; equal averages share one ("1, 1, 3").
export function studentRanks(rows) {
  const ranked = rows
    .filter((row) => row.role !== "ORGANIZER" && row.stats?.average_score != null)
    .sort((a, b) => b.stats.average_score - a.stats.average_score);
  const ranks = new Map();
  ranked.forEach((row, index) => {
    const previous = ranked[index - 1];
    const rank =
      previous && previous.stats.average_score === row.stats.average_score
        ? ranks.get(Number(previous.account_id))
        : index + 1;
    ranks.set(Number(row.account_id), rank);
  });
  return ranks;
}

const ATTENDANCE_LABELS = { HOSTED: "Hosted", PLAYED: "Played", ABSENT: "Absent" };

export function attendanceLabel(status, played) {
  return ATTENDANCE_LABELS[status] ?? (played ? "Played" : "Absent");
}

export function formatAttendanceRate(rate) {
  return rate == null ? "—" : `${Math.round(rate * 100)}%`;
}

// Colors a score chip: "miss" when absent, "hi" at or above that
// presentation's class average, otherwise "lo".
export function scoreMark(score, average) {
  if (score === null || score === undefined) return "miss";
  // No points is never "at or above average", even when everyone else in
  // that presentation also scored 0.
  if (Number(score) <= 0) return "lo";
  if (average === null || average === undefined) return "hi";
  return score >= average ? "hi" : "lo";
}

export function initials(name) {
  const words = String(name ?? "")
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2))
    .toUpperCase();
}

// Sort choices for the Students table (sorted in the browser).
export const MEMBER_SORTS = {
  name: "Name A–Z",
  average: "Best average",
  role: "Organizers first",
};

function memberName(member) {
  return (member.display_name || member.email || "").toLowerCase();
}

// Joins the member list with the organizer-only student scores. Organizers
// have no scores, so their `stats` is null.
export function membersWithStats(members, statsById, sortKey = "name") {
  const rows = members.map((member) => ({
    ...member,
    stats: statsById?.get(Number(member.account_id)) ?? null,
  }));
  const byName = (a, b) =>
    memberName(a).localeCompare(memberName(b)) ||
    Number(a.account_id) - Number(b.account_id);
  const average = (row) => row.stats?.average_score ?? -1;
  const organizerFirst = (row) => (row.role === "ORGANIZER" ? 0 : 1);

  const compare = {
    name: byName,
    average: (a, b) => average(b) - average(a) || byName(a, b),
    role: (a, b) => organizerFirst(a) - organizerFirst(b) || byName(a, b),
  }[sortKey] ?? byName;

  return rows.sort(compare);
}
