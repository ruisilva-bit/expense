import assert from "node:assert/strict";
import test from "node:test";
import { parseCsv } from "./csv";
import {
  buildImportCandidates,
  cleanImportDescription,
  guessImportDateFormat,
  guessImportDecimal,
  guessImportMapping,
  parseImportAmount,
  parseImportDate,
  parseImportType,
} from "./csv-import";
import { buildTransactionsCsv } from "./transaction-export";

const FOOD = { id: "c0000000-0000-0000-0000-000000000001", name: "Alimentação", type: "expense" };
const SALARY = { id: "c0000000-0000-0000-0000-000000000003", name: "Salário", type: "income" };

test("parseImportDate: DD/MM/YYYY (/, -, .) and ISO; impossible dates rejected", () => {
  assert.equal(parseImportDate("01/03/2026", "dmy"), "2026-03-01");
  assert.equal(parseImportDate("1-3-2026", "dmy"), "2026-03-01");
  assert.equal(parseImportDate("31.12.2025", "dmy"), "2025-12-31");
  assert.equal(parseImportDate("30/02/2026", "dmy"), null);
  assert.equal(parseImportDate("2026-03-01", "dmy"), null);
  assert.equal(parseImportDate(" 2026-03-01 ", "iso"), "2026-03-01");
  assert.equal(parseImportDate("2026-03-01T10:00:00Z", "iso"), "2026-03-01");
  assert.equal(parseImportDate("01/03/2026", "iso"), null);
});

test("parseImportAmount: decimal comma or dot, thousands, sign, currency, export quote", () => {
  assert.equal(parseImportAmount("12,50", "comma"), 12.5);
  assert.equal(parseImportAmount("1.234,56", "comma"), 1234.56);
  assert.equal(parseImportAmount("-1 234,5 €", "comma"), -1234.5);
  assert.equal(parseImportAmount("'-3,00", "comma"), -3);
  assert.equal(parseImportAmount("1,234.56", "dot"), 1234.56);
  assert.equal(parseImportAmount("+7.5", "dot"), 7.5);
  assert.equal(parseImportAmount("abc", "comma"), null);
  assert.equal(parseImportAmount("", "comma"), null);
  assert.equal(parseImportAmount("1,2,3", "comma"), null);
});

test("parseImportType and cleanImportDescription", () => {
  assert.equal(parseImportType("Receita"), "income");
  assert.equal(parseImportType(" DÉBITO "), "expense");
  assert.equal(parseImportType("Transferência"), "transfer");
  assert.equal(parseImportType(""), null);
  assert.equal(parseImportType("outro"), undefined);
  assert.equal(cleanImportDescription("'=SOMA(A1)"), "=SOMA(A1)");
  assert.equal(cleanImportDescription("'normal"), "'normal");
  assert.equal(cleanImportDescription("Renda [transfer:abc] [members:x]"), "Renda");
  assert.equal(cleanImportDescription("   "), null);
});

test("guesses: mapping from PT / EN headers, date format and decimal from the data", () => {
  assert.deepEqual(guessImportMapping(["Data", "Descrição", "Categoria", "Conta", "Tipo", "Montante", "Membros"]), {
    date: 0,
    description: 1,
    amount: 5,
    type: 4,
    category: 2,
  });
  assert.deepEqual(guessImportMapping(["Date", "Memo", "Amount"]), { date: 0, description: 1, amount: 2, type: null, category: null });
  assert.equal(guessImportDateFormat([["", ""], ["05/03/2026", "x"]], 0), "dmy");
  assert.equal(guessImportDateFormat([["2026-03-05"]], 0), "iso");
  assert.equal(guessImportDecimal([["-12.50"]], 0), "dot");
  assert.equal(guessImportDecimal([["1.234,50"]], 0), "comma");
});

test("buildImportCandidates: type from column or sign, absolute amount, categories by name and type", () => {
  const rows = [
    ["05/03/2026", "Supermercado", "-23,40", "", "alimentacao"],
    ["06/03/2026", "Ordenado", "1500,00", "", "SALÁRIO"],
    ["07/03/2026", "Reembolso", "10,00", "Despesa", "Desconhecida"],
    ["31/02/2026", "", "x", "Transferência", ""],
    ["08/03/2026", "Zero", "0", "Outro", ""],
  ];
  const candidates = buildImportCandidates(
    rows,
    { date: 0, description: 1, amount: 2, type: 3, category: 4 },
    { dateFormat: "dmy", decimal: "comma", categories: [FOOD, SALARY] }
  );
  assert.deepEqual(candidates[0], {
    row: 2, date: "2026-03-05", description: "Supermercado", amount: 23.4, type: "expense", category_id: FOOD.id, errors: [], warnings: [],
  });
  assert.equal(candidates[1].type, "income");
  assert.equal(candidates[1].category_id, SALARY.id);
  assert.equal(candidates[2].type, "expense", "type column wins over the sign");
  assert.equal(candidates[2].category_id, null);
  assert.deepEqual(candidates[2].warnings, ["Categoria «Desconhecida» não encontrada: fica sem categoria."]);
  assert.deepEqual(candidates[3].errors, ["Data inválida: «31/02/2026».", "Montante inválido: «x».", "As transferências não podem ser importadas."]);
  assert.deepEqual(candidates[4].errors, ["O montante tem de ser diferente de zero.", "Tipo desconhecido: «Outro»."]);
  assert.equal(candidates[4].row, 6);
});

test("a CSV exported by T601 maps back to the same rows", () => {
  const csv = buildTransactionsCsv(
    [
      { date: "2026-03-05", description: "Pão [members:a1000000-0000-0000-0000-000000000001]", amount: "2.40", type: "expense", category_id: FOOD.id, bank_account_id: "acc", assigned_to: null },
      { date: "2026-03-06", description: "=cuidado", amount: 1500, type: "income", category_id: SALARY.id, bank_account_id: "acc", assigned_to: null },
    ],
    { categoryName: (id) => [FOOD, SALARY].find((c) => c.id === id)?.name, accountName: () => "Conta", memberName: () => "Alice" }
  );
  const parsed = parseCsv(csv);
  const mapping = guessImportMapping(parsed.headers);
  const candidates = buildImportCandidates(parsed.rows, mapping, {
    dateFormat: guessImportDateFormat(parsed.rows, mapping.date),
    decimal: guessImportDecimal(parsed.rows, mapping.amount),
    categories: [FOOD, SALARY],
  });
  assert.deepEqual(
    candidates.map(({ date, description, amount, type, category_id, errors }) => ({ date, description, amount, type, category_id, errors })),
    [
      { date: "2026-03-05", description: "Pão", amount: 2.4, type: "expense", category_id: FOOD.id, errors: [] },
      { date: "2026-03-06", description: "=cuidado", amount: 1500, type: "income", category_id: SALARY.id, errors: [] },
    ]
  );
});
