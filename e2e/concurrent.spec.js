import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { makeCase, seedFor } from "../src/lib/cases.js";

test("simultaneous classrooms keep seats and cases distinct behind one IP", async ({
  baseURL,
}, info) => {
  test.skip(info.project.name !== "desktop", "HTTP load test runs once");
  const post = async (data) => {
    const response = await fetch(baseURL + "/classroom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const modes = ["guided", "standard", "hard"];
  const rooms = await Promise.all(
    modes.map((mode) =>
      post({
        action: "create",
        support: mode === "guided",
        hard: mode === "hard",
        commitFirst: true,
      }),
    ),
  );
  const students = rooms.flatMap(({ code }, room) =>
    Array.from({ length: 150 }, () => ({ code, room, token: randomUUID() })),
  );
  const join = ({ code, token }) => post({ action: "join", code, token });
  const assigned = await Promise.all(students.map(join));
  const failed = assigned.filter((x) => x.status !== 200);
  console.log(
    "Joins",
    assigned.length,
    "failures",
    failed.length,
    "first failure",
    failed[0],
  );
  expect(failed.length).toBe(0);
  const again = await Promise.all(students.map(join));
  expect(again).toEqual(assigned);
  const submit = (i, seat) =>
    post({
      action: "submit",
      code: students[i].code,
      token: students[i].token,
      seat,
      record: {
        preScore: 2,
        postScore: 4,
        hintsUsed: 1,
        errors: {},
        crisisChoice: "bank",
      },
    });
  expect((await submit(0, assigned[1].seat)).status).toBe(403);
  const submitted = await Promise.all(
    assigned.map((row, i) => submit(i, row.seat)),
  );
  expect(submitted.filter((x) => x.status !== 200)).toEqual([]);
  for (const [room, mode] of modes.entries()) {
    const dashboard = await post({
      action: "dashboard",
      code: rooms[room].code,
      secret: rooms[room].secret,
    });
    expect(new Set(dashboard.results.map((r) => r.seat)).size).toBe(150);
    const rows = assigned
      .filter((_, i) => students[i].room === room)
      .sort((a, b) => a.seat - b.seat);
    const structures = new Set(),
      cases = new Set(),
      errors = {};
    let last;
    for (const [i, row] of rows.entries()) {
      expect(row.seat).toBe(i + 1);
      expect(row.seed).toBe(seedFor(rooms[room].code, row.seat));
      expect(row.commitFirst).toBe(true);
      expect(row.support ? "guided" : row.hard ? "hard" : "standard").toBe(
        mode,
      );
      const c = makeCase(row.seed, null, mode);
      cases.add(JSON.stringify(c.events.map((e) => e.story)));
      structures.add(c.variants.join(""));
      const audits = c.events.map((e) => e.audit).filter(Boolean);
      expect(audits.map((a) => a.verdict).sort()).toEqual([
        "correct",
        "flawed",
      ]);
      const error = audits.find((a) => !a.valid).errorType;
      expect(error).not.toBe(last);
      last = error;
      errors[error] = (errors[error] || 0) + 1;
    }
    console.log(mode, rows.length, cases.size, structures.size, errors);
    expect(cases.size).toBe(rows.length);
    expect(structures.size).toBe(rows.length);
    expect(Object.values(errors)).toEqual([30, 30, 30, 30, 30]);
  }
});

test("separate Chrome sessions join three classes together", async ({
  browser,
  request,
  baseURL,
}, info) => {
  test.skip(info.project.name !== "desktop", "Parallel Chrome session check");
  test.setTimeout(90000);
  const rooms = await Promise.all(
    ["guided", "standard", "hard"].map(async (mode) => {
      const { code } = await (
        await request.post("/classroom", {
          data: {
            action: "create",
            support: mode === "guided",
            hard: mode === "hard",
            commitFirst: true,
          },
        })
      ).json();
      return { mode, code };
    }),
  );
  const students = await Promise.all(
    rooms.flatMap((room) =>
      Array.from({ length: 5 }, async () => {
        const page = await browser.newPage();
        // On local HTTP networks Chrome may only expose getRandomValues.
        await page.addInitScript(() =>
          Object.defineProperty(crypto, "randomUUID", { value: undefined }),
        );
        await page.goto(baseURL);
        await page.getByRole("button", { name: "Join a class" }).click();
        await page.getByLabel("Class code").fill(room.code);
        return { page, room };
      }),
    ),
  );
  try {
    const joined = await Promise.all(
      students.map(async ({ page, room }) => {
        const response = page.waitForResponse((r) =>
          r.url().endsWith("/classroom"),
        );
        await page.getByRole("button", { name: /Join and start/ }).click();
        const result = await (await response).json();
        expect(
          result.support ? "guided" : result.hard ? "hard" : "standard",
        ).toBe(room.mode);
        const scenario = makeCase(result.seed, null, room.mode);
        await expect(page.locator("fieldset")).toHaveCount(5);
        for (const q of await page.locator("fieldset").all())
          await q.getByRole("radio").first().check();
        await page
          .getByRole("button", { name: /Start the simulation/ })
          .click();
        await expect(page.locator(".progress-wrap")).toContainText(
          "Seat " + result.seat + " · Class " + room.code,
        );
        await expect(page.locator(".event-story")).toContainText(
          scenario.events[0].story,
        );
        return { room, seat: result.seat };
      }),
    );
    for (const room of rooms)
      expect(
        joined
          .filter((j) => j.room === room)
          .map((j) => j.seat)
          .sort(),
      ).toEqual([1, 2, 3, 4, 5]);
  } finally {
    await Promise.all(students.map(({ page }) => page.close()));
  }
});
