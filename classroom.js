import { validateAuditRecords } from "./src/lib/audits.js";
import { randomBytes } from "node:crypto";
import { openStore } from "./classroom-store.js";
import { makeCase, seedFor } from "./src/lib/cases.js";
const db = await openStore();
let cleanup;
function cleanExpiredRooms() {
  if (cleanup) return;
  cleanup = (async () => {
    await db.query("DELETE FROM rooms WHERE expires <= ?", [Date.now()]);
    await db.query("DELETE FROM results WHERE code NOT IN (SELECT code FROM rooms)");
    await db.query("DELETE FROM seats WHERE code NOT IN (SELECT code FROM rooms)");
  })()
    .catch(() => console.error("Classroom database cleanup failed"))
    .finally(() => {
      cleanup = undefined;
    });
}
cleanExpiredRooms();
const cleanupTimer = setInterval(cleanExpiredRooms, 60 * 60 * 1000).unref();
export async function closeClassroomStore() {
  clearInterval(cleanupTimer);
  await cleanup;
  await db.close();
}
// Bound memory and use socket addresses, never untrusted forwarded headers.
const buckets = new Map();
function limited(key, limit) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (bucket?.until > now) return ++bucket.count > limit;
  if (buckets.size >= 10000) {
    for (const [id, entry] of buckets)
      if (entry.until <= now) buckets.delete(id);
    if (buckets.size >= 10000) return true;
  }
  buckets.set(key, { count: 1, until: now + 60000 });
  return false;
}

export async function classroom(req, res, next) {
  if (req.url != "/classroom") return next();
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  const send = (data) => res.end(JSON.stringify(data));
  const fail = (status, error) => {
    res.statusCode = status;
    return send({ error });
  };
  const ip = req.socket.remoteAddress || "local";
  const throttle = () => {
    res.statusCode = 429;
    res.setHeader("Retry-After", "60");
    return send({ error: "Too many requests. Try again in one minute." });
  };
  // A school can share a single public address. Bound total traffic separately
  // from individual student retries and instructor requests.
  if (limited("traffic:" + ip, 12000)) return throttle();
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return fail(405, "Use POST for classroom requests.");
    }
    if ((req.headers["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json")
      return fail(415, "Classroom requests must be JSON.");
    let input = "";
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 16000) {
        req.resume();
        return fail(413, "The classroom request is too large.");
      }
      input += chunk;
    }
    let payload;
    try {
      payload = JSON.parse(input);
    } catch {
      return fail(400, "The classroom request contains invalid JSON.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return fail(400, "The classroom request must be a JSON object.");
    const {
      action,
      code,
      secret,
      seat: submittedSeat,
      token,
      record,
      support,
      reveal,
      hard,
      commitFirst,
    } = payload;
    if (!["create", "dashboard", "join", "submit"].includes(action))
      return fail(400, "Unknown classroom action.");
    if (action !== "join" && action !== "submit" && limited("admin:" + ip, 120))
      return throttle();
    if (action === "create") {
      const key = randomBytes(18).toString("hex"),
        room = randomBytes(5).toString("hex").toUpperCase();
      await db.query("INSERT INTO rooms VALUES (?,?,?,?)", [
        room,
        key,
        Date.now() + 7 * 86400000,
        Number(!!support) +
          2 * Number(!!reveal) +
          4 * Number(!!hard) +
          8 * Number(!!commitFirst),
      ]);
      return send({ code: room, secret: key });
    }
    const roomUnavailable = () => fail(404, "Class not found or expired. Check the class code.");
    if (typeof code !== "string") return roomUnavailable();
    const [row] = await db.query(
      "SELECT * FROM rooms WHERE code=? AND expires>?",
      [code, Date.now()],
    );
    if (!row) return roomUnavailable();
    if (action === "dashboard") {
      if (secret !== row.secret) return fail(403, "Check your instructor key.");
      return send({
        support: Boolean(row.support & 1),
        reveal: Boolean(row.support & 2),
        hard: Boolean(row.support & 4),
        commitFirst: Boolean(row.support & 8),
        results: (
          await db.query("SELECT data FROM results WHERE code=?", [code])
        ).map((r) => JSON.parse(r.data)),
      });
    }
    if (action === "join") {
      if (typeof token !== "string" || !/^[0-9a-f-]{36}$/.test(token))
        return fail(400, "Could not identify this browser. Try joining the class again.");
      if (
        limited("join:" + code + ":" + ip, 3000) ||
        limited("retry:" + code + ":" + token, 20)
      )
        return throttle();
      const seat = await db.reserve(code, token);
      if (seat === undefined) return roomUnavailable();
      if (!seat) {
        res.statusCode = 409;
        return send({ error: "This class has reached its 999-seat limit." });
      }
      return send({
        seat,
        seed: seedFor(code, seat),
        support: Boolean(row.support & 1),
        reveal: Boolean(row.support & 2),
        hard: Boolean(row.support & 4),
        commitFirst: Boolean(row.support & 8),
      });
    }
    if (action === "submit") {
      const seat = submittedSeat;
      if (
        !Number.isInteger(seat) ||
        seat < 1 ||
        seat > 999 ||
        typeof token !== "string" ||
        !(
          await db.query(
            "SELECT 1 FROM seats WHERE code=? AND seat=? AND token=?",
            [code, seat, token],
          )
        ).length
      )
        return fail(403, "This seat could not be verified. Rejoin the class before submitting.");
      if (limited("submit:" + code + ":" + seat, 20)) return throttle();
      if (!record || typeof record !== "object" || Array.isArray(record))
        return fail(400, "The classroom report is missing or invalid.");
      const { preScore, postScore, hintsUsed, errors, crisisChoice, feedback } =
        record;
      if (
        ![preScore, postScore, hintsUsed].every(
          (x) => Number.isInteger(x) && x >= 0 && x <= 5,
        )
      )
        return fail(400, "The classroom report contains invalid scores or hint counts.");
      const scenario = makeCase(
        seedFor(code, seat),
        null,
        row.support & 1 ? "guided" : row.support & 4 ? "hard" : "standard",
      );
      let auditRecords = [];
      if (record.audits !== undefined) {
        try {
          auditRecords = validateAuditRecords(record.audits, scenario.events, scenario.seed);
        } catch {
          return fail(400, "The classroom report contains invalid audit records.");
        }
      }
      if (!scenario.events[7].choices.some((x) => x.id === crisisChoice))
        return fail(400, "The classroom report contains an invalid crisis choice.");
      const audits = Array.isArray(record.events)
        ? record.events.filter(
            (e) =>
              e?.auditDecision === "accepted" || e?.auditDecision === "rejected",
          )
        : [];
      const summary = {
        audits: auditRecords,
        auditsReviewed: Math.min(audits.length, 2),
        auditsRejected: Math.min(
          audits.filter((e) => e.auditDecision === "rejected").length,
          2,
        ),
        seat,
        preScore,
        postScore,
        hintsUsed,
        errors: Object.fromEntries(
          Object.entries(errors || {}).filter(
            ([k, v]) =>
              /^[a-z_]{1,24}$/.test(k) &&
              Number.isSafeInteger(v) &&
              v >= 0 &&
              v <= 10000,
          ),
        ),
        crisisChoice,
        feedback: String(feedback || "").slice(0, 100),
      };
      await db.query(
        "INSERT INTO results VALUES (?,?,?) ON CONFLICT(code,seat) DO UPDATE SET data=excluded.data",
        [code, seat, JSON.stringify(summary)],
      );
      return send({ ok: true });
    }
  } catch {
    console.error("Classroom request failed unexpectedly");
    return fail(503, "The classroom service is temporarily unavailable. Try again shortly.");
  }
}
