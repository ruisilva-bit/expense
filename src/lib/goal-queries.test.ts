import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  applyGoalQuery,
  closeGoalsQuery,
  dashboardGoalsQuery,
  GOAL_COLUMNS,
  goalQueryColumns,
  goalsByIdQuery,
  rulesGoalsQuery,
} from "./goal-queries";

const specs = {
  close: closeGoalsQuery("acc"),
  rules: rulesGoalsQuery("acc"),
  byId: goalsByIdQuery(["g1"]),
  dashboard: dashboardGoalsQuery(["acc"]),
};

test("goal queries only use columns that public.goals has (never family_id)", () => {
  assert.ok(!(GOAL_COLUMNS as readonly string[]).includes("family_id"));
  for (const [name, spec] of Object.entries(specs)) {
    for (const column of goalQueryColumns(spec)) {
      assert.ok((GOAL_COLUMNS as readonly string[]).includes(column), `${name}: ${column}`);
      assert.notEqual(column, "family_id", name);
    }
  }
});

test("goal queries are scoped by account", () => {
  assert.deepEqual(specs.close.eq, [["bank_account_id", "acc"]]);
  assert.deepEqual(specs.rules.eq, [["bank_account_id", "acc"]]);
  assert.deepEqual(specs.dashboard.in, { column: "bank_account_id", values: ["acc"] });
  assert.ok(specs.close.select.includes("annual_since"));
  assert.deepEqual(specs.byId.select, ["id", "bank_account_id", "account_id"]);
});

test("applyGoalQuery sends exactly the spec to the builder", () => {
  const calls: unknown[][] = [];
  const builder = {
    eq: (c: string, v: string) => (calls.push(["eq", c, v]), builder),
    in: (c: string, v: readonly string[]) => (calls.push(["in", c, v]), builder),
  };
  applyGoalQuery({ select: (cols: string) => (calls.push(["select", cols]), builder) }, specs.close);
  applyGoalQuery({ select: (cols: string) => (calls.push(["select", cols]), builder) }, specs.dashboard);
  assert.deepEqual(calls, [
    ["select", "id,name,current_amount,target_amount,deadline,is_annual,annual_since"],
    ["eq", "bank_account_id", "acc"],
    ["select", "id,name,current_amount,bank_account_id,account_id"],
    ["in", "bank_account_id", ["acc"]],
  ]);
});

/** Regression guard: no `from("goals")` chain in the app code filters or selects family_id. */
test("source: no from(\"goals\") query mentions family_id", () => {
  const root = join(process.cwd(), "src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) files.push(path);
    }
  };
  walk(root);
  const offenders: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/from\(\s*["']goals["']\s*\)/g)) {
      // The chain: the rest of the line, then every following line that starts with `.`.
      const [first, ...next] = source.slice(match.index).split("\n");
      const chain = [first];
      for (const line of next) {
        if (!/^\s*\./.test(line)) break;
        chain.push(line);
      }
      if (chain.join("\n").includes("family_id")) offenders.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
    }
  }
  assert.deepEqual(offenders, []);
});
