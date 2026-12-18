import { randomUUID } from "node:crypto";
import { reasonFor } from "../src/lib/audits.js";
import { test, expect } from "@playwright/test";
import { makeCase, seedFor, balances } from "../src/lib/cases.js";
async function play(page, scenario, demo, commitFirst = false) {
  const click = (name) => page.getByRole("button", { name }).click();
  async function quiz(kind) {
    for (const [i, q] of scenario.assessments[kind].entries()) {
      const wrong = demo ? kind === "pre" && i >= 3 : kind === "post" && i >= 2;
      await page
        .locator("fieldset")
        .nth(i)
        .getByRole("radio")
        .nth((q.correct + Number(wrong)) % 4)
        .check();
    }
  }
  await expect(page.getByLabel("Lesson language")).toHaveCount(0);
  await quiz("pre");
  const states = balances(scenario.events, scenario.accounts, "coordinate");
  await click(/Start the simulation/);
  for (const [i, e] of scenario.events.entries()) {
    await expect(page.getByRole("heading", { name: e.title })).toBeVisible();
    if (i < 3) await click(/Use a hint/);
    if (demo && i === 0) {
      await page.reload();
      await click(/Resume saved/);
      await expect(page.getByRole("status")).toContainText("2 / 3");
    }
    if (i === 3)
      await expect(page.getByText("No hints remaining")).toBeVisible();
    if (e.audit) {
      const commit = page.getByRole("button", {
        name: "Save my entry and reveal advisor",
      });
      if (commitFirst) {
        await expect(commit).toBeDisabled();
        const equation = page.locator(".equation-values strong");
        const before = await equation.allTextContents();
        await expect(page.getByText(/Stated confidence/)).toHaveCount(0);
        await page.getByLabel("Account row 1").selectOption("Cash");
        await page.getByLabel("Account row 2").selectOption("Owner Capital");
        await page.getByLabel("Amount row 1").fill("100");
        await page.getByLabel("Amount row 2").fill("100");
        await expect(commit).toBeDisabled();
        await page
          .getByRole("group", { name: "Side row 2" })
          .getByRole("radio", { name: "CR" })
          .check();
        await page.getByLabel("Amount row 2").fill("90");
        await expect(commit).toBeDisabled();
        await expect(page.locator("#draft-feedback")).toContainText("₹10");
        await expect(page.getByText(/Stated confidence/)).toHaveCount(0);
        await page.getByLabel("Amount row 2").fill("100");
        await commit.click();
        await expect(
          page.getByText(
            "Stated confidence " + e.audit.claimedConfidence + "%",
          ),
        ).toBeVisible();
        expect(await equation.allTextContents()).toEqual(before);
      }
      for (const line of e.audit.flawedLines)
        await page
          .getByRole("checkbox", { name: `Line ${line + 1}:`, exact: false })
          .check();
      await page
        .getByLabel("Audit reason")
        .selectOption(e.audit.valid ? "none" : reasonFor[e.audit.errorType]);
      await page.getByLabel("Your confidence").selectOption("medium");
      await page
        .getByLabel("Evidence and reason")
        .fill("I compared each account and amount with the event evidence.");
      await click(e.audit.valid ? /Accept/ : /Reject/);
      await page.getByText("Reveal advisor’s reasoning").click();
    }
    if (e.solution) {
      for (const key of ["assets", "liabilities", "equity"]) {
        const delta = states[i][key] - (states[i - 1]?.[key] || 0);
        await page
          .getByLabel("Predict " + key)
          .selectOption(
            delta > 0 ? "increase" : delta < 0 ? "decrease" : "unchanged",
          );
      }
      if (!demo && i === 0) {
        await expect(
          page.getByRole("button", { name: /Show and post/ }),
        ).toHaveCount(0);
        await click(/Check entry/);
        await expect(
          page.getByRole("button", { name: /Show and post/ }),
        ).toBeVisible();
        await click(/Show and post/);
        await expect(
          page.getByText("Worked solution posted", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: /Continue to Event 2/ }),
        ).toBeVisible();
      }
      if (demo || i !== 0) {
        while (
          (await page.getByLabel(/Account row/).count()) < e.solution.length
        )
          await click(/Add another/);
        for (const [j, line] of e.solution.entries()) {
          await page
            .getByLabel("Account row " + (j + 1))
            .selectOption(line.account);
          await page
            .getByRole("group", { name: `Side row ${j + 1}` })
            .getByRole("radio", { name: line.side === "credit" ? "CR" : "DR" })
            .check();
          await page
            .getByLabel("Amount row " + (j + 1))
            .fill(String(line.amount));
        }
        await click(/Check entry/);
        if (i === 0) {
          await expect(
            page.locator(".equation-values .delta").first(),
          ).toBeVisible();
          await click(/Undo entry/);
          await click(/Check entry/);
        }
      }
    } else {
      await click(new RegExp(e.choices[2].title));
      await expect(page.getByRole("table")).toBeVisible();
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await click(/Continue to/);
  }
  await quiz("post");
  await click(/See my learning report/);
  await expect(page.getByText(/3 of 3 hints used/)).toBeVisible();
}
test("scripted demo, tutorial recovery and download", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Guided tutorial/ }).click();
  await play(page, makeCase(), true);
  await expect(page.locator(".completion-metrics")).toContainText("3/5");
  await expect(page.locator(".completion-metrics")).toContainText("5/5");
  if (process.env.APP_DEMO) await page.waitForTimeout(6000);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /Export summary/ }).click();
  expect((await download).suggestedFilename()).toMatch(/csv$/);
});
test("classroom keys and optional reporting", async ({ request }) => {
  const post = (data) => request.post("/classroom", { data });
  const keys = await (await post({ action: "create" })).json();
  const seat = { code: keys.code, seat: 1, token: randomUUID() };
  expect((await post({ action: "join", ...seat })).ok()).toBeTruthy();
  expect((await post({ action: "dashboard", ...seat })).status()).toBe(403);
  await post({
    action: "submit",
    ...seat,
    record: {
      preScore: 2,
      postScore: 4,
      hintsUsed: 2,
      errors: { wrong_side: 2 },
      crisisChoice: "bank",
    },
  });
  expect(
    (await (await post({ action: "dashboard", ...keys })).json()).results,
  ).toHaveLength(1);
});

test("instructor creates a room and reviews submitted class data", async ({
  page,
  browser,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: /Instructor mode/i })
    .first()
    .click();
  await page.getByLabel("Class difficulty").selectOption("guided");
  await page.getByLabel(/Allow worked/).check();
  await page.getByLabel("Commit own entry before seeing the advisor").check();
  await page.getByRole("button", { name: "Create a new class" }).click();
  await expect(page.getByLabel("Class code")).not.toHaveValue("");
  const code = await page.getByLabel("Class code").inputValue();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".worksheet")).toBeVisible();
  await expect(page.getByLabel("Private instructor key")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  const student = await browser.newPage({ viewport: page.viewportSize() });
  await student.goto("/");
  await student.getByRole("button", { name: /Join class/ }).click();
  await student.getByLabel("Class code").fill(code);
  await student.getByRole("button", { name: /Join and start/ }).click();
  const scenario = makeCase(seedFor(code, 1), null, "guided");
  await play(student, scenario, false, true);
  await expect(student.getByText("Review these concepts")).toBeVisible();
  await student.getByRole("button", { name: /Share summary/ }).click();
  await expect(student.getByText("Shared with your instructor.")).toBeVisible();
  await student.close();
  await page.getByRole("button", { name: /Open or refresh dashboard/ }).click();
  await expect(
    page.getByRole("region", { name: "Class summary" }),
  ).toContainText(
    "Rejected at least one AI proposal: " +
      (scenario.events.some((e) => e.audit && !e.audit.valid) ? "100%" : "0%"),
  );
  await page.getByRole("button", { name: "Projector mode" }).click();
  await expect(
    page.getByRole("button", { name: "Exit projector mode" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export class CSV" }).click();
  expect((await download).suggestedFilename()).toBe("class-summary.csv");
});
test("sandbox balances, theme and shortcuts", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".theme")).toBeVisible();
  await page.keyboard.press("Alt+m");
  await expect(page.locator("html")).toHaveClass("dark");
  await page.getByRole("button", { name: /Free practice/ }).click();
  await page.getByLabel("Account row 1").selectOption("Cash");
  await page.getByLabel("Account row 2").selectOption("Owner Capital");
  for (const i of [1, 2])
    await page.getByLabel("Amount row " + i).fill("12500");
  await page.keyboard.press("Alt+Enter");
  await expect(page.getByRole("status")).toContainText("must match");
  await page.getByRole("radio", { name: "CR" }).last().check();
  await page.keyboard.press("Alt+Enter");
  await expect(page.locator(".equation-values")).toContainText("₹12,500");
  await page.keyboard.press("Alt+z");
  await expect(page.locator(".equation-values")).not.toContainText("₹12,500");
});
test("practice restarts with fresh predictions", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New practice case" }).click();
  for (const f of await page.locator("fieldset").all())
    await f.getByRole("radio").first().check();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "New case" }).click();
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.locator("fieldset")).toHaveCount(5);
});

test("mixed case with offsets, charges and rescheduling", async ({ page }) => {
  const seed = 3 ** 9 - 1;
  await page.addInitScript(
    (value) => {
      const random = Math.random;
      Math.random = () => (location.pathname === "/" ? value : random());
    },
    (seed + 0.5) / 1000000,
  );
  await page.goto("/");
  await page.getByRole("button", { name: "New practice case" }).click();
  await play(page, makeCase(seed), false);
  await expect(page.getByText("Concept review")).toBeVisible();
});

test("help panels start closed and previous event preserves current work", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Guided tutorial/ }).click();
  await page.getByRole("button", { name: "Back to home" }).click();
  await expect(
    page.getByRole("heading", { name: /Run the business/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Guided tutorial/ }).click();
  for (const fieldset of await page.locator("fieldset").all())
    await fieldset.getByRole("radio").first().check();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  await expect(page.locator(".guide details").first()).not.toHaveAttribute(
    "open",
    "",
  );
  await page.getByText("How do debits and credits work?").click();
  await expect(page.locator(".guide details").first()).toHaveAttribute(
    "open",
    "",
  );
  await page.getByText("Cash flow and working capital").click();
  await expect(page.locator(".guide details").nth(1)).toHaveAttribute(
    "open",
    "",
  );
  await page.getByRole("button", { name: "Back to pre-test" }).click();
  await expect(
    page.getByRole("heading", { name: /What do you already notice/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  await page.getByLabel("Account row 1").selectOption("Cash");
  await page.getByLabel("Predict assets").selectOption("increase");
  const first = makeCase().events[0];
  for (const [i, line] of first.solution.entries()) {
    await page.getByLabel(`Account row ${i + 1}`).selectOption(line.account);
    await page
      .getByRole("group", { name: `Side row ${i + 1}` })
      .getByRole("radio", { name: line.side === "credit" ? "CR" : "DR" })
      .check();
    await page.getByLabel(`Amount row ${i + 1}`).fill(String(line.amount));
  }
  await page.getByLabel("Predict liabilities").selectOption("unchanged");
  await page.getByLabel("Predict equity").selectOption("increase");
  await page.getByRole("button", { name: /Check entry/ }).click();
  await page.getByRole("button", { name: /Continue to Event 2/ }).click();
  await page.getByLabel("Predict assets").selectOption("unchanged");
  await page.getByRole("button", { name: "Previous event" }).click();
  await expect(
    page.getByRole("region", { name: "Previous event review" }),
  ).toContainText(first.title);
  await page.getByRole("button", { name: /Return to current event 2/ }).click();
  await expect(page.getByLabel("Predict assets")).toHaveValue("unchanged");
  await expect(page.locator(".guide details").first()).not.toHaveAttribute(
    "open",
    "",
  );
});

test("hard practice uses varied advanced cases", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Practice difficulty").selectOption("hard");
  await page.getByRole("button", { name: "New practice case" }).click();
  for (const group of await page.locator("fieldset").all())
    await group.getByRole("radio").first().check();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  await expect(page.locator(".event-story")).toBeVisible();
  await expect(
    page.getByLabel("Account row 1").locator("option", { hasText: "Cash" }),
  ).toHaveText("Cash");
});

test("instructor hard setting reaches a learner", async ({ request }) => {
  const room = await (
    await request.post("/classroom", { data: { action: "create", hard: true } })
  ).json();
  const joined = await (
    await request.post("/classroom", {
      data: { action: "join", code: room.code, token: randomUUID() },
    })
  ).json();
  expect(joined.hard).toBe(true);
  expect(
    makeCase(joined.seed, null, "hard")
      .variants.slice(0, 7)
      .every((v) => v >= 1),
  ).toBe(true);
});

test("classroom assigns and remembers a distinct seat per learner", async ({
  request,
}) => {
  const room = await (
    await request.post("/classroom", {
      data: { action: "create", support: true },
    })
  ).json();
  const first = await (
    await request.post("/classroom", {
      data: {
        action: "join",
        code: room.code,
        token: "11111111-1111-4111-8111-111111111111",
      },
    })
  ).json();
  const same = await (
    await request.post("/classroom", {
      data: {
        action: "join",
        code: room.code,
        token: "11111111-1111-4111-8111-111111111111",
      },
    })
  ).json();
  const second = await (
    await request.post("/classroom", {
      data: {
        action: "join",
        code: room.code,
        token: "22222222-2222-4222-8222-222222222222",
      },
    })
  ).json();
  expect(first.seat).toBe(1);
  expect(same.seat).toBe(1);
  expect(second.seat).toBe(2);
  expect(makeCase(first.seed, null, "guided").variants).not.toEqual(
    makeCase(second.seed, null, "guided").variants,
  );
});

test("static classroom copy explains the missing service", async ({ page }) => {
  await page.route("**/classroom", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<html>Static app</html>",
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Join a class" }).click();
  await page.getByLabel("Class code").fill("ABC12345");
  await page.getByRole("button", { name: "Join and start pre-test" }).click();
  await expect(page.getByRole("alert")).toContainText("no classroom server");
});

test("a hint and a further attempt precede the worked solution", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Guided tutorial/ }).click();
  for (const group of await page.locator("fieldset").all())
    await group.getByRole("radio").first().check();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  for (const account of ["assets", "liabilities", "equity"])
    await page.getByLabel(`Predict ${account}`).selectOption("increase");
  await page.getByRole("button", { name: /Check entry/ }).click();
  await expect(page.getByRole("button", { name: /Show and post/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: /Use a hint/ }).click();
  await expect(page.getByRole("button", { name: /Show and post/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: /Check entry/ }).click();
  await page.getByRole("button", { name: /Show and post/ }).click();
  await expect(
    page.getByText("Worked solution posted", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".equation-values")).toContainText("₹1,00,000");
  await page.getByRole("button", { name: /Continue to Event 2/ }).click();
  await expect(
    page.getByRole("heading", { name: "Capacity has a price" }),
  ).toBeVisible();
});

test("student simulation hides answer key and home resumes draft", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Guided tutorial/ }).click();
  for (const group of await page.locator("fieldset").all())
    await group.getByRole("radio").first().check();
  await page.getByRole("button", { name: /Start the simulation/ }).click();
  await expect(page.getByText(/Guided tutorial · Step 1/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Instructor mode/ }),
  ).toHaveCount(0);
  await page.getByLabel("Account row 1").selectOption("Cash");
  await page.getByRole("button", { name: /Home · save progress/ }).click();
  await expect(
    page.getByRole("button", { name: /Resume saved attempt/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Resume saved attempt/ }).click();
  await expect(page.getByLabel("Account row 1")).toHaveValue("Cash");
});

test("offline classroom explains the server requirement", async ({ page }) => {
  await page.goto(`file://${process.cwd()}/dist/index.html`);
  await page
    .getByRole("button", { name: /Instructor mode/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Classroom needs the local server" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create a new class" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Back to home" }).click();
  await expect(
    page.getByRole("button", { name: /Guided tutorial/ }),
  ).toBeVisible();
});

test("classroom validates audit payload and preserves commit-first setting", async ({
  request,
}) => {
  const room = await (
    await request.post("/classroom", {
      data: { action: "create", commitFirst: true },
    })
  ).json();
  const seat = { code: room.code, seat: 1, token: randomUUID() };
  const joined = await (
    await request.post("/classroom", { data: { action: "join", ...seat } })
  ).json();
  expect(joined.commitFirst).toBe(true);
  const scenario = makeCase(joined.seed);
  const audits = scenario.events
    .filter((e) => e.audit)
    .map((e) => ({
      id: e.audit.id,
      verdict: e.audit.verdict,
      errorType: e.audit.errorType,
      decision: e.audit.valid ? "accepted" : "rejected",
      linesMarked: e.audit.flawedLines,
      reason: e.audit.valid ? "none" : reasonFor[e.audit.errorType],
      learnerConfidence: "medium",
      claimedConfidence: e.audit.claimedConfidence,
    }));
  const record = {
    preScore: 2,
    postScore: 4,
    hintsUsed: 1,
    errors: {},
    crisisChoice: scenario.events[7].choices[0].id,
    audits,
  };
  expect(
    (
      await request.post("/classroom", {
        data: { action: "submit", ...seat, record },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post("/classroom", {
        data: {
          action: "submit",
          ...seat,
          record: { ...record, audits: [{ ...audits[0], reason: "garbage" }] },
        },
      })
    ).status(),
  ).toBe(400);
});
