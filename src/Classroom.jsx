import { AuditResults } from "./AuditResults";
import { useState, useEffect, useRef } from "react";
import { seedFor, makeCase, balances, money } from "./lib/cases";
export async function request(payload, signal) {
  let r;
  try {
    r = await fetch("/classroom", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw Error(
      "Cannot reach the classroom server. Open the app from the server address your instructor shared.",
    );
  }
  if (!r.headers.get("content-type")?.includes("application/json"))
    throw Error(
      "This copy of the app has no classroom server. Use the shared classroom URL, not a standalone file or static site.",
    );
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Classroom request failed.");
  return data;
}
export function Room({ teacher, onJoin, onClose }) {
  const [code, C] = useState(""),
    [seat, S] = useState(1),
    [secret, K] = useState(""),
    [results, R] = useState(null),
    [error, E] = useState(""),
    [support, H] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [commitFirst, setCommitFirst] = useState(false);
  const [hard, setHard] = useState(false);
  const [auto, setAuto] = useState(true);
  const [projector, setProjector] = useState(false);
  const [teacherStep, setTeacherStep] = useState("setup");
  const dashboardRequest = useRef(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const dashboardOpen = results !== null;

  useEffect(() => () => dashboardRequest.current?.abort(), []);

  async function refreshDashboard() {
    if (dashboardRequest.current) return;
    const controller = new AbortController();
    dashboardRequest.current = controller;
    setRefreshing(true);
    try {
      const data = await request(
        { action: "dashboard", code, secret },
        AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      );
      if (controller.signal.aborted) return;
      R(data.results);
      H(data.support);
      setReveal(data.reveal);
      setHard(data.hard);
      setCommitFirst(data.commitFirst);
      setLastUpdated(new Date());
      E("");
    } catch (error) {
      if (!controller.signal.aborted) E(error.message);
    } finally {
      if (dashboardRequest.current === controller) {
        dashboardRequest.current = null;
        if (!controller.signal.aborted) setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    if (!teacher || !auto || !dashboardOpen || !code || !secret) return;
    const timer = setInterval(refreshDashboard, 15000);
    return () => clearInterval(timer);
  }, [teacher, auto, code, secret, dashboardOpen]);

  function resetDashboard() {
    dashboardRequest.current?.abort();
    dashboardRequest.current = null;
    setRefreshing(false);
    setLastUpdated(null);
    R(null);
    E("");
  }

  async function run(action) {
    E("");
    try {
      const storageKey = `books-class-seat-${code}`;
      let token = action === "join" ? localStorage.getItem(storageKey) : null;
      if (action === "join" && !token) {
        // randomUUID needs HTTPS, but students can join over local Wi-Fi.
        token = Array.from(crypto.getRandomValues(new Uint8Array(18)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join("");
        localStorage.setItem(storageKey, token);
      }
      const data = await request({
        action,
        code,
        seat: action === "join" ? 0 : seat,
        token,
        secret,
        support,
        reveal,
        hard,
        commitFirst,
      });
      if (action === "create") {
        C(data.code);
        K(data.secret);
        R([]);
        setTeacherStep("created");
      }
      if (action === "join") {
        S(data.seat);
        onJoin({ ...data, code, mode: "Classroom" });
      }
    } catch (error) {
      E(error.message);
    }
  }
  const current = makeCase(
    seedFor(code, Number.isInteger(seat) && seat > 0 && seat <= 999 ? seat : 1),
    null,
    support ? "guided" : hard ? "hard" : "standard",
  );
  const totals = {};
  results?.forEach((r) =>
    Object.entries(r.errors).forEach(
      ([k, v]) => (totals[k] = (totals[k] || 0) + v),
    ),
  );
  if (location.protocol === "file:")
    return (
      <dialog open className="room" aria-label="Classroom needs a server">
        <button onClick={onClose}>Back to home</button>
        <h2>Classroom needs the local server</h2>
        <p>
          This standalone file runs the tutorial and practice. It cannot create
          a shared class or accept class codes.
        </p>
        <p>
          From the project folder, run <code>npm run dev</code>, then open the
          localhost address shown in the terminal. Create the class there before
          sharing its code with learners.
        </p>
      </dialog>
    );
  return (
    <dialog
      open
      aria-label={teacher ? "Instructor workspace" : "Join a class"}
      className={`room ${projector ? "projector" : ""}`}
    >
      <button onClick={onClose}>Back</button>
      <h2>{teacher ? "Instructor workspace" : "Join a class"}</h2>
      {teacher && !projector && teacherStep === "setup" && (
        <>
          <label>
            Class difficulty{" "}
            <select
              disabled={results !== null}
              value={support ? "guided" : hard ? "hard" : "standard"}
              onChange={(e) => {
                H(e.target.value === "guided");
                setHard(e.target.value === "hard");
              }}
            >
              <option value="guided">Foundation · simpler event mix</option>
              <option value="standard">Mixed · compound entries</option>
              <option value="hard">Hard · advanced event mix</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              disabled={results !== null}
              checked={reveal}
              onChange={(e) => setReveal(e.target.checked)}
            />{" "}
            Allow worked entries after two attempts
          </label>
          <label>
            <input
              type="checkbox"
              checked={commitFirst}
              onChange={(e) => setCommitFirst(e.target.checked)}
            />{" "}
            Commit own entry before seeing the advisor
          </label>
          <button onClick={() => run("create")}>Create a new class</button>
          <button onClick={() => setTeacherStep("reopen")}>
            Reopen an existing class
          </button>
          <p>
            Share only the class code. Save your private key for reopening the
            dashboard. Classes expire after seven days.
          </p>
          <p className="classroom-server-note">
            Students must open this app from the same running classroom server.
            A localhost or 127.0.0.1 address works only on this computer.
          </p>
        </>
      )}
      {teacher && teacherStep !== "setup" && !projector && (
        <button
          onClick={() => {
            setTeacherStep("setup");
            resetDashboard();
            C("");
            K("");
          }}
        >
          Set up another class
        </button>
      )}
      <div hidden={projector || (teacher && teacherStep === "setup")}>
        {teacher && teacherStep === "created" && (
          <p role="status">
            Class created. Share the class code with students. Save the private
            key for yourself. They also need the app address from the same
            server; the code alone does not open the class.
          </p>
        )}
        {teacher && teacherStep === "reopen" && (
          <p>
            Enter a class code and the private key from a class you already
            created.
          </p>
        )}
        <label>
          Class code
          <input
            value={code}
            onChange={(e) => {
              C(e.target.value.toUpperCase().trim());
              resetDashboard();
            }}
          />
        </label>
        {teacher && (
          <label>
            Private instructor key
            <input
              value={secret}
              onChange={(e) => {
                K(e.target.value);
                resetDashboard();
              }}
            />
          </label>
        )}
        {!teacher && (
          <p>
            Your anonymous seat is assigned when you join. On the report page
            you can share your scores, hint count, errors, decision and feedback
            with the instructor. Each seat keeps its latest submission.
          </p>
        )}
        <button
          disabled={teacher && refreshing}
          onClick={() => (teacher ? refreshDashboard() : run("join"))}
        >
          {teacher ? "Open or refresh dashboard" : "Join and start pre-test"}
        </button>
      </div>
      <p role="alert">{error}</p>
      {teacher && results && (
        <>
          <button onClick={() => setProjector(!projector)}>
            {projector ? "Exit projector mode" : "Projector mode"}
          </button>
          <label>
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
            />
            Auto-refresh every 15 seconds
          </label>
          <p>
            {lastUpdated ? (
              <>
                Last updated{" "}
                <time dateTime={lastUpdated.toISOString()}>
                  {lastUpdated.toLocaleTimeString()}
                </time>
              </>
            ) : (
              "Waiting for the first dashboard refresh."
            )}
            {refreshing && " Refreshing…"}
          </p>
          <h3>{results.length} reports received</h3>
          <button onClick={() => exportClass(results)}>Export class CSV</button>
          <ClassSummary results={results} totals={totals} />
          <AuditResults
            classroom
            audits={results.flatMap((r) => r.audits || [])}
          />
          {results.length > 0 && (
            <>
              <p>
                Average gain{" "}
                {(
                  results.reduce((s, r) => s + r.postScore - r.preScore, 0) /
                  results.length
                ).toFixed(1)}{" "}
                out of 5
              </p>
              <p>
                {Object.entries(totals)
                  .map(([k, v]) => k.replaceAll("_", " ") + " × " + v)
                  .join(" · ")}
              </p>
              {!projector &&
                results.map((r) => (
                  <p key={r.seat}>
                    Seat {r.seat} · {r.preScore}/5 → {r.postScore}/5 · Hints
                    used {r.hintsUsed} · {r.crisisChoice} · {r.feedback}
                  </p>
                ))}
            </>
          )}
          <div hidden={projector}>
            <label>
              Answer key for seat
              <input
                type="number"
                min="1"
                max="999"
                value={seat}
                onChange={(e) =>
                  S(Math.min(999, Math.max(1, Number(e.target.value) || 1)))
                }
              />
            </label>
            <h3>
              Seat {seat} · {current.company}
            </h3>
            <p>
              Allow 5 minutes for the pre-test, 30 for entries, 10 for the
              crisis, 7 for collection and post-test, and 8 for discussion. Ask
              which evidence establishes payment and when revenue was earned.
            </p>
            <details>
              <summary>Instructor key and common mistakes</summary>
              {current.events.map((e, i) => (
                <p key={e.id}>
                  {i + 1}.{" "}
                  {e.solution
                    ?.map(
                      (l) => l.side + " " + l.account + " " + money(l.amount),
                    )
                    .join(" · ") || e.choices.find((c) => c.best).text}
                  <br />
                  {e.commonMistake}
                </p>
              ))}
              {current.events[7].choices.map((c) => {
                const s = balances(current.events, current.accounts, c.id).at(
                  -1,
                );
                return (
                  <p key={c.id}>
                    {c.title} · Closing cash {money(s.values.Cash)}, assets{" "}
                    {money(s.assets)}, liabilities {money(s.liabilities)},
                    equity {money(s.equity)}
                  </p>
                );
              })}
            </details>
            <button onClick={() => window.print()}>
              Print student worksheet
            </button>
          </div>
          <article className="worksheet">
            <h2>
              {current.company} · Seat {seat}
            </h2>
            {current.events.map((e, i) => (
              <section key={e.id}>
                {i + 1}. {e.story} {e.prompt}{" "}
                {e.choices?.map((c) => c.title + " — " + c.text).join(" / ")}
                {e.audit && (
                  <p>
                    Audit the advisor. “{e.audit.rationale}”{" "}
                    {e.audit.proposal
                      .map(
                        (l) => l.side + " " + l.account + " " + money(l.amount),
                      )
                      .join(" · ")}
                    . Identify any incorrect line and explain your choice.
                  </p>
                )}
              </section>
            ))}
          </article>
        </>
      )}
    </dialog>
  );
}

function ClassSummary({ results, totals }) {
  if (!results.length) return <p>No submissions yet.</p>;
  const hints = results.map((r) => r.hintsUsed).sort((a, b) => a - b);
  const middle = Math.floor(hints.length / 2);
  const median =
    hints.length % 2 ? hints[middle] : (hints[middle - 1] + hints[middle]) / 2;
  const reviewed = results.filter((r) => r.auditsReviewed > 0);
  const rejected = reviewed.filter((r) => r.auditsRejected > 0).length;
  const common = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];
  const split = results.reduce(
    (a, r) => ({ ...a, [r.crisisChoice]: (a[r.crisisChoice] || 0) + 1 }),
    {},
  );
  return (
    <section aria-label="Class summary" aria-live="polite">
      <p>
        Rejected at least one AI proposal:{" "}
        {reviewed.length
          ? Math.round((rejected / reviewed.length) * 100) + "%"
          : "No audit data"}{" "}
        ({reviewed.length} reports with audit data)
      </p>
      <p>
        Most common error:{" "}
        {common
          ? common[0].replaceAll("_", " ") + " × " + common[1]
          : "None recorded"}{" "}
        · Median hints: {median}
      </p>
      <p>
        Crisis choices:{" "}
        {Object.entries(split)
          .map(
            ([k, v]) =>
              `${k}: ${v} (${Math.round((v / results.length) * 100)}%)`,
          )
          .join(" · ")}
      </p>
    </section>
  );
}
function exportClass(results) {
  const columns = [
    "seat",
    "preScore",
    "postScore",
    "hintsUsed",
    "crisisChoice",
    "auditsReviewed",
    "auditsRejected",
    "auditVerdicts",
    "auditErrorTypes",
    "auditDecisions",
    "auditLinesMarked",
    "auditReasons",
    "learnerConfidences",
    "aiConfidences",
    "auditReasonsCorrect",
    "audits",
    "errors",
    "feedback",
  ];
  results = results.map((r) => {
    const audits = r.audits || [];
    return {
      ...r,
      ...Object.fromEntries(
        Object.entries({
          auditVerdicts: "verdict",
          auditErrorTypes: "errorType",
          auditDecisions: "decision",
          auditLinesMarked: "linesMarked",
          auditReasons: "reason",
          learnerConfidences: "learnerConfidence",
          aiConfidences: "claimedConfidence",
          auditReasonsCorrect: "reasonCorrect",
        }).map(([column, key]) => [
          column,
          JSON.stringify(audits.map((a) => a[key])),
        ]),
      ),
    };
  });
  // Quote CSV fields and neutralize spreadsheet formula prefixes.
  const cell = (value) =>
    '"' +
    String(value ?? "")
      .replace(/^[=+@\-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const csv = [
    columns.join(","),
    ...results.map((r) =>
      columns
        .map((k) =>
          cell(["errors", "audits"].includes(k) ? JSON.stringify(r[k]) : r[k]),
        )
        .join(","),
    ),
  ].join("\r\n");
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "class-summary.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
