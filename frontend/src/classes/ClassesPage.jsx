import { useState } from "react";
import { useRemembered } from "../authenticated-demo/remember";
import { Link, useNavigate } from "react-router";

import { useAction, useApi } from "../authenticated-demo/rest";
import { useClassesResource } from "./classResources";
import { ClassCard, ResourceMessage } from "./ClassUI";
import SelectMenu from "./SelectMenu";
import { groupCourses, semesterChoices, semesterFor } from "./semesters";
import "./class-lifecycle.css";
import { useAccount } from "../authenticated-demo/account";

const FILTERS = [
  { value: "all", label: "All classes" },
  { value: "active", label: "Active classes" },
  { value: "managed", label: "Classes I manage" },
  { value: "member", label: "Classes I participate in" },
  { value: "archived", label: "Archived classes" },
];

export default function ClassesPage() {
  const api = useApi();
  const action = useAction();
  const navigate = useNavigate();
  const resource = useClassesResource();

  const [panel, setPanel] = useState(null);
  const [notice, setNotice] = useState(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [query, setQuery] = useRemembered("classes:query", "");
  const [filter, setFilter] = useRemembered("classes:filter", "all");

  const account = useAccount();
  const canCreateClass = account.is_active === true && account.role === "ADMIN";
  const [semester, setSemester] = useState(() => semesterFor());

  const ready = resource.status === "ready";
  const records = ready ? resource.data : [];

  const invitations = records.filter(
    (item) => item.membershipStatus === "INVITED",
  );
  // Asked to join with the class code; an organizer hasn't decided yet.
  const requests = records.filter(
    (item) => item.membershipStatus === "REQUESTED",
  );

  // One card per course: the semesters of a course you organize share a
  // card, which opens the newest active semester.
  const classes = groupCourses(
    records.filter(
      (item) =>
        item.membershipStatus !== "INVITED" &&
        item.membershipStatus !== "REQUESTED",
    ),
  );

  const visible = classes
    .filter((item) =>
      item.name.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .filter((item) => {
      if (filter === "archived") return item.archived;
      if (filter === "active") return !item.archived;
      if (filter === "managed") return item.canManage && !item.archived;
      if (filter === "member") return !item.canManage && !item.archived;
      return true;
    })
    // Alphabetical, people scan it by name; archived classes go last.
    .sort(
      (a, b) =>
        Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name),
    );

  function togglePanel(nextPanel) {
    setPanel((current) => (current === nextPanel ? null : nextPanel));
  }

  async function createClass(event) {
    event.preventDefault();

    const trimmedName = name.trim();
    if (!trimmedName) return;

    if (!canCreateClass) return;

    const created = await action.run(() =>
      api("/classes", {
        method: "POST",
        body: JSON.stringify({ name: trimmedName, semester }),
      }),
    );

    if (created) {
      navigate(`/app/classes/${created.class_id}`);
    }
  }

  async function joinClass(event) {
    event.preventDefault();

    const joined = await action.run(() =>
      api("/classes/join", {
        method: "POST",
        body: JSON.stringify({ code }),
      }),
    );

    if (!joined) return;
    if (joined.membership_status === "REQUESTED") {
      // Not in the class yet: an organizer approves the request.
      setPanel(null);
      setCode("");
      setNotice(
        `Request sent to ${joined.name}. You'll get an email when an organizer accepts it.`,
      );
      resource.reload();
      return;
    }
    navigate(`/app/classes/${joined.class_id}`);
  }

  async function respondToInvitation(classId, decision) {
    const succeeded = await action.run(async () => {
      await api(`/classes/${classId}/invite/${decision}`, {
        method: "POST",
      });

      // Declining returns HTTP 204, so return our own success value.
      return true;
    });

    if (!succeeded) return;

    if (decision === "accept") {
      navigate(`/app/classes/${classId}`);
    } else {
      resource.reload();
    }
  }

  return (
    <section className="cl-page" aria-labelledby="classes-heading">
      <div className="cl-titlebar">
        <h1 id="classes-heading">
          Classes
          {ready && (
            <small>
              {/* "0 managed" means nothing to students; show it to faculty. */}
              {canCreateClass || classes.some((item) => item.canManage)
                ? `${classes.filter((item) => item.canManage).length} managed · `
                : ""}
              {classes.filter((item) => !item.canManage).length} joined
            </small>
          )}
        </h1>

        {canCreateClass && (
          <button
            type="button"
            className="cl-new"
            aria-expanded={panel === "create"}
            aria-controls="class-create-panel"
            onClick={() => togglePanel("create")}
            disabled={action.busy}
          >
            + New class
          </button>
        )}

        <button
          type="button"
          className="cl-join"
          aria-expanded={panel === "join"}
          aria-controls="class-join-panel"
          onClick={() => togglePanel("join")}
        >
          Join class
        </button>
      </div>

      {action.error && (
        <p className="cl-feedback cl-error" role="alert">
          {action.error.message}
        </p>
      )}

      {notice && !action.error && (
        <p className="cl-feedback" role="status">
          {notice}
        </p>
      )}

      {canCreateClass && panel === "create" && (
        <form
          id="class-create-panel"
          className="cl-inline-panel"
          onSubmit={createClass}
        >
          <h2>New class</h2>

          <label>
            Class name
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Class name, e.g. CS 216 Data Structures"
              maxLength={100}
              required
              disabled={action.busy}
            />
          </label>

          <div className="cl-semester-field">
            <span aria-hidden="true">Semester</span>
            <SelectMenu
              label="Semester"
              value={semester}
              options={semesterChoices().map((item) => ({
                value: item,
                label: item,
              }))}
              onChange={setSemester}
              disabled={action.busy}
            />
          </div>

          <button type="submit" disabled={action.busy || !name.trim()}>
            {action.busy ? "Saving…" : "Create class →"}
          </button>

          <button
            type="button"
            onClick={() => setPanel(null)}
            disabled={action.busy}
          >
            Close
          </button>
        </form>
      )}

      {panel === "join" && (
        <form
          id="class-join-panel"
          className="cl-inline-panel"
          onSubmit={joinClass}
        >
          <h2>Join a class</h2>

          <label>
            Class code
            <input
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="ABCD-2345"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              maxLength={20}
              required
              disabled={action.busy}
            />
          </label>

          <button type="submit" disabled={action.busy || !code.trim()}>
            {action.busy ? "Joining…" : "Join class →"}
          </button>

          <button
            type="button"
            onClick={() => setPanel(null)}
            disabled={action.busy}
          >
            Close
          </button>
        </form>
      )}

      {ready && invitations.length > 0 && (
        <section
          className="cl-invitations"
          aria-labelledby="class-invitations-heading"
        >
          <h2 id="class-invitations-heading">Class invitations</h2>

          {invitations.map((item) => (
            <article className="cl-invitation" key={item.id}>
              <div>
                <h3>{item.name}</h3>
                <p>
                  You have been invited to join this class.
                  {item.archived && " This class is archived."}
                </p>
              </div>

              <div className="cl-actions">
                <button
                  type="button"
                  disabled={action.busy}
                  onClick={() => respondToInvitation(item.id, "accept")}
                >
                  Accept
                </button>

                <button
                  type="button"
                  disabled={action.busy}
                  onClick={() => respondToInvitation(item.id, "decline")}
                >
                  Decline
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {ready && requests.length > 0 && (
        <section
          className="cl-invitations"
          aria-labelledby="class-requests-heading"
        >
          <h2 id="class-requests-heading">Waiting for approval</h2>

          {requests.map((item) => (
            <article className="cl-invitation" key={item.id}>
              <div>
                <h3>{item.name}</h3>
                <p>
                  You asked to join this class. An organizer needs to accept
                  your request; you&apos;ll get an email when they do.
                </p>
              </div>
            </article>
          ))}
        </section>
      )}

      <div className="cl-toolbar">
        <label className="cl-search">
          <span className="cl-sr">Search classes</span>
          <input
            type="search"
            placeholder="Search classes…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            disabled={!ready}
          />
        </label>

        <SelectMenu
          label="Show"
          className="cl-filter"
          value={filter}
          options={FILTERS}
          onChange={setFilter}
          disabled={!ready}
        />

        {canCreateClass && (
          <Link className="cl-button cl-secondary cl-trash-link" to="/app/classes/trash">
            Trash
          </Link>
        )}

        {/* Not shown, but read out when a search or filter changes the list. */}
        <span className="cl-sr" aria-live="polite">
          {ready
            ? `${visible.length} ${visible.length === 1 ? "class" : "classes"}`
            : ""}
        </span>
      </div>

      {!ready ? (
        <ResourceMessage resource={resource} />
      ) : classes.length === 0 ? (
        <div className="cl-state">
          <h2>No classes yet</h2>
          <p>
            {canCreateClass
              ? "Create a class for your students, or join one with a class code."
              : "Join a class with the code your instructor gave you. Your quizzes and drafts live inside your classes."}
          </p>
          <div className="cl-actions">
            {canCreateClass && (
              <button type="button" onClick={() => setPanel("create")}>
                + New class
              </button>
            )}
            <button type="button" onClick={() => setPanel("join")}>
              Join class
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="cl-state">
          <h2>No matching classes</h2>
          <p>Try another search or change the class filter.</p>
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            Clear search and filter
          </button>
        </div>
      ) : (
        <div className="cl-grid">
          {visible.map((item) => (
            <ClassCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </section>
  );
}
