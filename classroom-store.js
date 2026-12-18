const schema = `
CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY, secret TEXT, expires BIGINT, support INTEGER);
CREATE TABLE IF NOT EXISTS results(code TEXT, seat INTEGER, data TEXT, PRIMARY KEY(code,seat));
CREATE TABLE IF NOT EXISTS seats(code TEXT, seat INTEGER, token TEXT, PRIMARY KEY(code,seat), UNIQUE(code,token));
`;

const candidateSql = `SELECT MIN(candidate) AS seat FROM (
  SELECT 1 AS candidate UNION ALL
  SELECT seat+1 FROM seats WHERE code=? AND seat<999
) AS candidates WHERE candidate NOT IN (SELECT seat FROM seats WHERE code=?)`;

export async function openStore(env = process.env) {
  if (env.DATABASE_URL) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 10000,
      statement_timeout: 15000,
    });
    // Never log connection strings or database error details containing data.
    pool.on("error", () => console.error("Idle database connection failed"));
    const query = async (sql, args = [], client = pool) => {
      let index = 0;
      const result = await client.query(
        sql.replace(/\?/g, () => `$${++index}`),
        args,
      );
      return result.rows;
    };
    try {
      await pool.query(schema);
    } catch (error) {
      await pool.end();
      throw error;
    }
    return {
      query,
      close: () => pool.end(),
      async reserve(code, token) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          // Serialize joins per room across connections and server instances.
          const rooms = await query(
            "SELECT code FROM rooms WHERE code=? AND expires>? FOR UPDATE",
            [code, Date.now()],
            client,
          );
          if (!rooms.length) {
            await client.query("ROLLBACK");
            return undefined;
          }
          const prior = await query(
            "SELECT seat FROM seats WHERE code=? AND token=?",
            [code, token],
            client,
          );
          let seat = prior[0]?.seat;
          if (!seat) {
            const rows = await query(candidateSql, [code, code], client);
            seat = rows[0].seat;
            if (seat)
              await query(
                "INSERT INTO seats VALUES (?,?,?)",
                [code, seat, token],
                client,
              );
          }
          await client.query("COMMIT");
          return seat;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
  }
  if (env.RENDER === "true") {
    throw Error(
      "DATABASE_URL is required on Render; local storage is not persistent.",
    );
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(env.CLASS_DB || "classes.sqlite");
  db.exec(schema);
  return {
    async query(sql, args = []) {
      return db.prepare(sql).all(...args);
    },
    close: () => db.close(),
    async reserve(code, token) {
      // Keep the SQLite transaction synchronous: no other request can interleave.
      db.exec("BEGIN IMMEDIATE");
      try {
        const room = db
          .prepare("SELECT code FROM rooms WHERE code=? AND expires>?")
          .get(code, Date.now());
        if (!room) {
          db.exec("ROLLBACK");
          return undefined;
        }
        let seat = db
          .prepare("SELECT seat FROM seats WHERE code=? AND token=?")
          .get(code, token)?.seat;
        if (!seat) {
          seat = db.prepare(candidateSql).get(code, code).seat;
          if (seat)
            db.prepare("INSERT INTO seats VALUES (?,?,?)").run(
              code,
              seat,
              token,
            );
        }
        db.exec("COMMIT");
        return seat;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
