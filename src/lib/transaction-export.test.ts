import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CSV_BOM } from "./csv";
import { buildTransactionsCsv, exportFilename, exportRow, stripSystemTags, type ExportLookups } from "./transaction-export";

const M1 = "a1000000-0000-0000-0000-000000000001";
const A1 = "b0000000-0000-0000-0000-00000000000a";
const C1 = "c0000000-0000-0000-0000-000000000001";
const T1 = "e0000000-0000-0000-0000-000000000001";

const lookups: ExportLookups = {
  categoryName: (id) => (id === C1 ? "Alimentação" : undefined),
  accountName: (id) => (id === A1 ? "Conta à ordem" : undefined),
  memberName: (id) => (id === M1 ? "Alice" : undefined),
};

const base = { date: "2026-05-03", description: "Café", amount: 3.5, type: "expense", category_id: C1, bank_account_id: A1, assigned_to: M1 };

describe("stripSystemTags", () => {
  it("removes every system tag", () => {
    const raw = `Renda [members:${M1}] [transfer:${T1}:source] [loan:${T1}] [recurring:${T1}:2026-05-01] [goal:${T1}] [goal-move:allocate]`;
    assert.equal(stripSystemTags(raw), "Renda");
  });
  it("empty for null", () => assert.equal(stripSystemTags(null), ""));
});

describe("exportRow", () => {
  it("maps a normal expense", () => {
    assert.deepEqual(exportRow(base, lookups), ["2026-05-03", "Café", "Alimentação", "Conta à ordem", "Despesa", "3,50", "Alice"]);
  });

  it("goal allocate is a transfer with the reserve label", () => {
    const row = exportRow({ ...base, type: "transfer", goal_id: T1, goal_move_type: "allocate", category_id: null }, lookups);
    assert.equal(row[2], "Reserva para poupança");
    assert.equal(row[4], "Transferência");
  });

  it("neutralises formulas in text columns only (amounts keep their sign)", () => {
    const row = exportRow({ ...base, description: "=cmd|' /C calc'!A0", amount: -12.5, type: "income" }, lookups);
    assert.equal(row[1], "'=cmd|' /C calc'!A0");
    assert.equal(row[5], "-12,50");
    assert.equal(row[4], "Receita");
  });

  it("uses the member tag over assigned_to and skips unknown ids", () => {
    const row = exportRow({ ...base, description: `x [members:${M1},${T1}]` }, lookups);
    assert.equal(row[6], "Alice");
    assert.equal(row[1], "x");
  });
});

describe("buildTransactionsCsv", () => {
  it("only the header (with BOM) for no transactions", () => {
    assert.equal(buildTransactionsCsv([], lookups), `${CSV_BOM}Data;Descrição;Categoria;Conta;Tipo;Montante;Membros\r\n`);
  });

  it("quotes a description with ';' and quotes", () => {
    const csv = buildTransactionsCsv([{ ...base, description: 'a;b "c"' }], lookups);
    assert.ok(csv.includes('"a;b ""c"""'));
  });
});


describe("exportFilename", () => {
  it("is homefund-<from>-<to>.csv", () => assert.equal(exportFilename("2026-01-01", "2026-12-31"), "homefund-2026-01-01-2026-12-31.csv"));
});
