import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { sheetPdf } from "../../../e2e/sheet-pdf-fake.js";
import { tablesFromPdf } from "./sheet-pdf.js";

const read = async (rows: string[][], options?: Parameters<typeof sheetPdf>[1]) => {
  const doc = await pdfjs.getDocument({ data: Uint8Array.from(sheetPdf(rows, options), (char) => char.charCodeAt(0)), verbosity: 0 }).promise;
  return tablesFromPdf(doc, pdfjs, (row) => row.includes("Company"));
};
const head = ["#", "Company", "Role", "Note"];

describe("a Google Sheet that arrives as a PDF", () => {
  it("rebuilds cells, empty ones, wrapped lines, cut links and brackets", async () => {
    const tables = await read([
      head,
      ["1", "Müller (Kiel)", "Data \nEngineer E-\nCommerce", ""],
      ["2", "", "A very long role that runs far over its own cell", "https://jobs.example.\ncom/one"],
      ["3", "Acme", "", "First\nSecond"],
    ]);
    expect(tables).toEqual([
      {
        headers: head,
        rows: [
          ["1", "Müller (Kiel)", "Data Engineer E-Commerce"],
          ["2", "", "A very long role that runs far over its own cell", "https://jobs.example.com/one"],
          ["3", "Acme", "", "First\nSecond"],
        ],
      },
    ]);
  });
  it("carries on over pages, with repeated headings and hidden borders", async () => {
    const rows = [head, ...Array.from({ length: 7 }, (_none, i) => [String(i + 1), `Firm ${i + 1}`, "Role", `n${i}`])];
    expect((await read(rows, { rowsPerPage: 3, hideBorders: true }))[0].rows).toEqual(rows.slice(1));
    const repeated = [head, rows[1], head, rows[2]];
    expect(await read(repeated, { rowsPerPage: 2 })).toEqual([{ headers: head, rows: [rows[1], rows[2]] }]);
  });
  it("starts another table at another heading, and finds none in a letter", async () => {
    const other = ["Date", "Company", "Job title"];
    expect((await read([head, ["1", "A", "B", "C"], other, ["x", "y", "z"]], { rowsPerPage: 2 })).map((table) => table.headers)).toEqual([head, other]);
    expect(await read([["Dear", "Sir"]])).toEqual([]);
  });
});
