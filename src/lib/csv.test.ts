import assert from "node:assert/strict";
import test, { describe, it } from "node:test";
import { CSV_BOM, csvAmount, csvText, detectCsvDelimiter, escapeCsvCell, parseCsv, toCsv } from "./csv";

describe("toCsv", () => {
  it("joins with ';' and ends every row with CRLF", () => {
    assert.equal(toCsv([["a", "b"], ["c", "d"]]), "a;b\r\nc;d\r\n");
  });

  it("adds the UTF-8 BOM only when asked", () => {
    assert.equal(toCsv([["á"]], { bom: true }), `${CSV_BOM}á\r\n`);
    assert.equal(toCsv([["á"]]).startsWith(CSV_BOM), false);
  });

  it("header only for no data rows; empty input gives an empty string", () => {
    assert.equal(toCsv([["Data", "Montante"]], { bom: true }), `${CSV_BOM}Data;Montante\r\n`);
    assert.equal(toCsv([]), "");
  });

  it("quotes cells with the delimiter, quotes and line breaks", () => {
    assert.equal(toCsv([["a;b", 'say "hi"', "l1\nl2", "x\r\ny"]]), '"a;b";"say ""hi""";"l1\nl2";"x\r\ny"\r\n');
  });

  it("does not quote a plain comma (decimal comma) and honours a custom delimiter", () => {
    assert.equal(toCsv([["12,50", "a;b"]]), '12,50;"a;b"\r\n');
    assert.equal(toCsv([["12,50", "a;b"]], { delimiter: "," }), '"12,50",a;b\r\n');
  });

  it("keeps empty cells", () => {
    assert.equal(toCsv([["", "x", ""]]), ";x;\r\n");
  });

  it("does not alter signed amounts", () => {
    assert.equal(toCsv([["-12,50", "+3,00"]]), "-12,50;+3,00\r\n");
  });
});

describe("escapeCsvCell", () => {
  it("leaves simple text alone", () => {
    assert.equal(escapeCsvCell("Supermercado"), "Supermercado");
  });
});

describe("csvText (formula injection)", () => {
  it("prefixes a single quote for = + - @ tab and CR", () => {
    for (const trigger of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) {
      assert.equal(csvText(trigger), `'${trigger}`);
    }
  });

  it("does not touch normal text, nulls or text with the trigger in the middle", () => {
    assert.equal(csvText("Renda"), "Renda");
    assert.equal(csvText("a=b"), "a=b");
    assert.equal(csvText(null), "");
    assert.equal(csvText(undefined), "");
  });

  it("combines with quoting", () => {
    assert.equal(toCsv([[csvText('=HYPERLINK("x";"y")')]]), `"'=HYPERLINK(""x"";""y"")"\r\n`);
  });
});

describe("csvAmount", () => {
  it("uses a decimal comma with two decimals", () => {
    assert.equal(csvAmount(12.5), "12,50");
    assert.equal(csvAmount(0), "0,00");
    assert.equal(csvAmount(1234.567), "1234,57");
    assert.equal(csvAmount(0.1 + 0.2), "0,30");
  });

  it("keeps the sign of negative amounts (never prefixed with a quote)", () => {
    assert.equal(csvAmount(-12.5), "-12,50");
    assert.equal(csvAmount(-0.001), "0,00");
  });

  it("falls back to zero for non-finite values", () => {
    assert.equal(csvAmount(Number.NaN), "0,00");
  });
});

// ---------------------------------------------------------------------------
// T605: parseCsv

test("parseCsv: `;` with BOM and CRLF, trailing line break", () => {
  assert.deepEqual(parseCsv(`${CSV_BOM}Data;Descrição;Montante\r\n2026-03-01;Café;1,50\r\n`), {
    headers: ["Data", "Descrição", "Montante"],
    rows: [["2026-03-01", "Café", "1,50"]],
    delimiter: ";",
  });
});

test("parseCsv: `,` detected on the first line, LF and CR line ends, blank lines skipped", () => {
  const parsed = parseCsv("date,description,amount\n2026-03-01,Coffee,1.50\n\r2026-03-02,Tea,2\r\n\n");
  assert.equal(parsed.delimiter, ",");
  assert.deepEqual(parsed.rows, [
    ["2026-03-01", "Coffee", "1.50"],
    ["2026-03-02", "Tea", "2"],
  ]);
});

test("parseCsv: quotes with delimiter, escaped quotes and line breaks inside", () => {
  const parsed = parseCsv('a;b;c\r\n"x;y";"He said ""hi""";"line 1\r\nline 2"\r\n"";;\r\n');
  assert.deepEqual(parsed.rows, [
    ["x;y", 'He said "hi"', "line 1\r\nline 2"],
    ["", "", ""],
  ]);
});

test("parseCsv: delimiter detection ignores quoted separators; tie → `;`", () => {
  assert.equal(detectCsvDelimiter('"a,b,c";d;e\n1,2'), ";");
  assert.equal(detectCsvDelimiter('"a;b;c",d,e'), ",");
  assert.equal(detectCsvDelimiter("single"), ";");
});

test("parseCsv: round trip of toCsv (export → import)", () => {
  const rows = [
    ["Data", "Descrição", "Montante"],
    ["2026-03-01", 'Jantar; "especial"', "12,50"],
    ["2026-03-02", "Linha\r\nnova", "3,00"],
  ];
  const parsed = parseCsv(toCsv(rows, { bom: true }));
  assert.deepEqual([parsed.headers, ...parsed.rows], rows);
});

test("parseCsv: empty input and header only", () => {
  assert.deepEqual(parseCsv(""), { headers: [], rows: [], delimiter: ";" });
  assert.deepEqual(parseCsv(`${CSV_BOM}a;b\r\n`).rows, []);
});
