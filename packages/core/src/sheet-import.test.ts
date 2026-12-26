import { describe, expect, it } from "vitest";
import {
  applySheetImportDecisions,
  buildHeaderSignature,
  buildSheetImportPreview,
  detectSheetLayout,
  excelSerialToIsoDate,
  extractSpreadsheetId,
  isValidSheetMapping,
  mapFreeTextStatus,
  parseCsv,
  parseFlexibleSheetDate,
  parseXlsxBuffer,
  suggestColumnMapping,
  type Job,
} from "./index.js";

const NOW_MS = new Date(2026, 11, 22, 10, 0, 0).getTime();

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate-raw");
  const writer = cs.writable.getWriter();
  void writer.write(input.slice());
  void writer.close();
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

async function buildZipBuffer(
  files: { name: string; content: string; deflate?: boolean }[],
): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const rawBytes = encoder.encode(file.content);
    const useDeflate = Boolean(file.deflate);
    const dataBytes = useDeflate ? await deflateRaw(rawBytes) : rawBytes;
    const method = useDeflate ? 8 : 0;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);
    localParts.push(localHeader, dataBytes);

    const cdHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(42, offset, true);
    cdHeader.set(nameBytes, 46);
    cdParts.push(cdHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out.buffer;
}

describe("sheet-import core", () => {
  it("detects all four known header sets (a, b, c, d)", () => {
    expect(
      detectSheetLayout([
        "#",
        "Company",
        "Role",
        "Location",
        "Applied on",
        "Result",
        "Result date",
        "Note",
        "Job link",
        "Files to upload",
      ]),
    ).toMatchObject({ layout: "career-applied", kind: "career" });

    expect(
      detectSheetLayout([
        "#",
        "Professor",
        "Institution",
        "City",
        "Email",
        "Address checked?",
        "Topic 1",
        "Topic 2",
        "Draft status",
        "Sent on",
        "Reply",
        "Next step",
      ]),
    ).toMatchObject({ layout: "phd-outreach", kind: "phd" });

    expect(
      detectSheetLayout([
        "Date",
        "Company",
        "Job title",
        "Area",
        "Pay",
        "Channel",
        "Contact",
        "Link",
        "Status",
        "Notes",
      ]),
    ).toMatchObject({ layout: "casual-jobs", kind: "casual" });

    expect(
      detectSheetLayout([
        "#",
        "Company",
        "Role",
        "Location",
        "Fit",
        "Why / gaps",
        "German needed",
        "Salary",
        "Apply via",
        "Link",
        "Docs to send",
        "Status",
        "Next step",
      ]),
    ).toMatchObject({ layout: "career-shortlist", kind: "career" });
  });

  it("maps free-text statuses, missing years, and German words accurately", () => {
    const sentShort = mapFreeTextStatus("Sent 17 Dec", "phd", NOW_MS);
    expect(sentShort.stage).toBe("applied");
    expect(sentShort.date).toBe("2026-12-17");
    expect(sentShort.dateYearGuessed).toBe(true);
    expect(sentShort.raw).toBe("Sent 17 Dec");

    const followUp = mapFreeTextStatus(
      "Sent; follow-up sent 2026-12-07",
      "phd",
      NOW_MS,
    );
    expect(followUp.stage).toBe("applied");
    expect(followUp.followUpDate).toBe("2026-12-07");
    expect(followUp.followUpYearGuessed).toBe(false);

    expect(mapFreeTextStatus("Draft ready", "career", NOW_MS).stage).toBe("ready");
    expect(mapFreeTextStatus("Absage", "career", NOW_MS).stage).toBe("rejected");
    expect(mapFreeTextStatus("Zusage erhalten", "career", NOW_MS).stage).toBe("offer");
    expect(
      mapFreeTextStatus("Vorstellungsgespräch", "career", NOW_MS).stage,
    ).toBe("interview");

    const unknown = mapFreeTextStatus("Weird custom note", "career", NOW_MS);
    expect(unknown.stage).toBe("saved");
    expect(unknown.confidence).toBe("low");
    expect(unknown.raw).toBe("Weird custom note");
  });

  it("parses CSV with BOM, semicolons, umlauts, embedded quotes/newlines, and ragged rows", () => {
    const csv =
      "\uFEFF#;Company;Role;Location;Applied on;Result;Result date;Note;Job link;Files to upload\r\n" +
      '1;Müller GmbH;Datenanalyst;"München, Bayern";17.12.2026;Sent 17 Dec;;"Line 1\nLine 2 ""quoted""";https://example.test/job;CV\r\n' +
      "2;Nordwind AG;Ingenieur;Kölner Straße\r\n";
    const table = parseCsv(csv);
    expect(table.rowCount).toBe(2);
    expect(table.rows[0][1]).toBe("Müller GmbH");
    expect(table.rows[0][3]).toBe("München, Bayern");
    expect(table.rows[0][7]).toBe('Line 1\nLine 2 "quoted"');
    expect(table.rows[1]).toHaveLength(4); // ragged short row preserved

    expect(() => parseCsv('Company,Role\n"unclosed')).toThrow(/unclosed quote/i);
    expect(() => parseCsv("   \n  ")).toThrow(/empty/i);
  });

  it("parses flexible and Excel serial dates without rolling invalid dates", () => {
    expect(parseFlexibleSheetDate("17.12.2026", NOW_MS)).toEqual({
      iso: "2026-12-17",
      yearGuessed: false,
    });
    expect(parseFlexibleSheetDate("17 Dec", NOW_MS)).toEqual({
      iso: "2026-12-17",
      yearGuessed: true,
    });
    expect(parseFlexibleSheetDate("2026-02-31", NOW_MS)).toBeNull();
    expect(excelSerialToIsoDate(46008)).toBe("2025-12-17");
  });

  it("strips unsafe links and handles re-import updates, auto-merge, and conflicts", () => {
    const csv =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Alpen Systems,Backend Dev,München,2026-12-01,Sent 17 Dec,,First note,javascript:alert(1),CV\n";
    const table = parseCsv(csv);
    const mapping = suggestColumnMapping(table.headers, [], NOW_MS);
    const p1 = buildSheetImportPreview({
      table,
      mapping,
      sourceId: "file:career.csv",
      existingJobs: [],
      nowMs: NOW_MS,
    });
    expect(p1[0].action).toBe("create");
    expect(p1[0].proposed.link).toBeUndefined();
    expect(p1[0].proposed.notes).toContain("Ignored unsafe link");

    const r1 = applySheetImportDecisions({
      existingJobs: [],
      preview: p1,
      nowMs: NOW_MS,
    });
    expect(r1.created).toBe(1);

    // Re-importing the exact same sheet creates 0 duplicates and 0 updates.
    const pSame = buildSheetImportPreview({
      table,
      mapping,
      sourceId: "file:career.csv",
      existingJobs: r1.jobs,
      nowMs: NOW_MS,
    });
    expect(pSame[0].action).toBe("unchanged");

    // User edits location in app; sheet changes result date only -> auto-merged!
    const editedLocally: Job[] = [
      { ...r1.jobs[0], place: "Berlin (Remote)" },
    ];
    const csvUpdated =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Alpen Systems,Backend Dev,München,2026-12-01,Sent 17 Dec,2026-12-20,First note,https://example.test/ok,CV\n" +
      "2,Ostsee Labs,Data Engineer,Hamburg,2026-12-21,Saved,,,https://example.test/2,CV\n";
    const p2 = buildSheetImportPreview({
      table: parseCsv(csvUpdated),
      mapping,
      sourceId: "file:career.csv",
      existingJobs: editedLocally,
      nowMs: NOW_MS,
    });
    expect(p2[0].action).toBe("update");
    expect(p2[0].autoMergedAppFields).toContain("place");
    expect(p2[0].changedFields).toContain("resultDate");
    expect(p2[1].action).toBe("create");

    const r2 = applySheetImportDecisions({
      existingJobs: editedLocally,
      preview: p2,
      nowMs: NOW_MS,
    });
    expect(r2.jobs).toHaveLength(2);
    const alpen = r2.jobs.find((j) => j.company === "Alpen Systems")!;
    expect(alpen.place).toBe("Berlin (Remote)");
    expect(alpen.resultDate).toBe("2026-12-20");

    // Now BOTH app and sheet change `place` -> conflict!
    const conflictLocally = r2.jobs.map((j) =>
      j.company === "Alpen Systems" ? { ...j, place: "Stuttgart" } : j,
    );
    const csvConflict =
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload\n" +
      "1,Alpen Systems,Backend Dev,Zürich,2026-12-01,Sent 17 Dec,2026-12-20,First note,https://example.test/ok,CV\n";
    const pConflict = buildSheetImportPreview({
      table: parseCsv(csvConflict),
      mapping,
      sourceId: "file:career.csv",
      existingJobs: conflictLocally,
      nowMs: NOW_MS,
    });
    expect(pConflict[0].action).toBe("conflict");
    expect(pConflict[0].conflictFields).toEqual([
      { field: "place", appValue: "Stuttgart", sheetValue: "Zürich" },
    ]);

    const keepApp = applySheetImportDecisions({
      existingJobs: conflictLocally,
      preview: pConflict,
      conflictChoices: { [pConflict[0].rowKey]: "keep-app" },
      nowMs: NOW_MS,
    });
    expect(
      keepApp.jobs.find((j) => j.company === "Alpen Systems")?.place,
    ).toBe("Stuttgart");

    const useSheet = applySheetImportDecisions({
      existingJobs: conflictLocally,
      preview: pConflict,
      conflictChoices: { [pConflict[0].rowKey]: "use-sheet" },
      nowMs: NOW_MS,
    });
    expect(
      useSheet.jobs.find((j) => j.company === "Alpen Systems")?.place,
    ).toBe("Zürich");
  });

  it("remembers saved column mappings by header signature", () => {
    const headers = ["Org", "Title", "City", "Outcome"];
    const sig = buildHeaderSignature(headers);
    const custom = {
      id: "saved-custom-1",
      label: "My custom sheet",
      kind: "casual" as const,
      layout: "custom" as const,
      headerSignature: sig,
      columns: {
        Org: "company" as const,
        Title: "role" as const,
        City: "location" as const,
        Outcome: "status" as const,
      },
      updatedAt: "2026-12-22T09:00:00.000Z",
    };
    expect(isValidSheetMapping(custom)).toBe(true);
    const picked = suggestColumnMapping(headers, [custom], NOW_MS);
    expect(picked.id).toBe("saved-custom-1");
    expect(picked.columns.Org).toBe("company");
    expect(picked.kind).toBe("casual");
  });

  it("parses multi-sheet deflated XLSX with umlauts, sparse cells, and date styles", async () => {
    const buf = await buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content:
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          '<sheets><sheet name="PhD" sheetId="1" r:id="rId1"/>' +
          '<sheet name="Casual" sheetId="2" r:id="rId2"/></sheets></workbook>',
        deflate: true,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships>' +
          '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Target="worksheets/sheet2.xml"/>' +
          "</Relationships>",
      },
      {
        name: "xl/sharedStrings.xml",
        content:
          '<sst><si><t>#</t></si><si><t>Professor</t></si><si><t>Institution</t></si>' +
          '<si><t>City</t></si><si><t>Dr. Schröder</t></si><si><t>Universität Köln</t></si>' +
          '<si><t>Köln</t></si></sst>',
        deflate: true,
      },
      {
        name: "xl/styles.xml",
        content:
          '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content:
          '<worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>' +
          '<c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="inlineStr"><is><t>Sent on</t></is></c></row>' +
          '<row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>4</v></c>' +
          '<c r="C2" t="s"><v>5</v></c><c r="D2" t="s"><v>6</v></c><c r="E2" s="1"><v>46008</v></c></row>' +
          '<row r="3"><c r="A3"><v>2</v></c><c r="B3" s="0"/><c r="C3" s="0"></c><c r="D3" t="inlineStr"><is><t>Bonn</t></is></c></row>' +
          "</sheetData></worksheet>",
        deflate: true,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content:
          '<worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="inlineStr"><is><t>Company</t></is></c>' +
          '<c r="B1" t="inlineStr"><is><t>Job title</t></is></c></row>' +
          '<row r="2"><c r="A2" t="inlineStr"><is><t>Bäckerei Süd</t></is></c>' +
          '<c r="B2" t="inlineStr"><is><t>Barista</t></is></c></row>' +
          "</sheetData></worksheet>",
      },
    ]);

    const parsed = await parseXlsxBuffer(buf);
    expect(parsed.sheets).toEqual(["PhD", "Casual"]);
    expect(parsed.tables.PhD.rows[0]).toEqual([
      "1",
      "Dr. Schröder",
      "Universität Köln",
      "Köln",
      "2025-12-17",
    ]);
    // Sparse row kept column alignment cleanly.
    expect(parsed.tables.PhD.rows[1]).toEqual(["2", "", "", "Bonn"]);
    expect(parsed.tables.Casual.rows[0]).toEqual(["Bäckerei Süd", "Barista"]);

    const badBuf = new TextEncoder().encode("not an xlsx").buffer;
    await expect(parseXlsxBuffer(badBuf)).rejects.toThrow(/not a valid XLSX/i);
  });

  it("handles 1,000 rows fast with zero duplicates on re-import", () => {
    const lines = [
      "#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload",
    ];
    for (let i = 1; i <= 1000; i += 1) {
      lines.push(
        `${i},Firma ${i} GmbH,Engineer ${i},München,2026-12-01,Sent 17 Dec,,Note ${i},https://example.test/${i},CV`,
      );
    }
    const table = parseCsv(lines.join("\n"));
    expect(table.rowCount).toBe(1000);
    const mapping = suggestColumnMapping(table.headers, [], NOW_MS);
    const preview = buildSheetImportPreview({
      table,
      mapping,
      sourceId: "file:big.csv",
      existingJobs: [],
      nowMs: NOW_MS,
    });
    expect(preview).toHaveLength(1000);
    const applied = applySheetImportDecisions({
      existingJobs: [],
      preview,
      nowMs: NOW_MS,
    });
    expect(applied.created).toBe(1000);
    expect(applied.jobs).toHaveLength(1000);

    const preview2 = buildSheetImportPreview({
      table,
      mapping,
      sourceId: "file:big.csv",
      existingJobs: applied.jobs,
      nowMs: NOW_MS,
    });
    expect(preview2.every((r) => r.action === "unchanged")).toBe(true);
  });

  it("extracts valid Google Sheets IDs from URLs and rejects invalid values", () => {
    expect(
      extractSpreadsheetId(
        "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0",
      ),
    ).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(extractSpreadsheetId("1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBe(
      "1AbCdEfGhIjKlMnOpQrStUvWxYz",
    );
    expect(extractSpreadsheetId("https://evil.example/sheet/123")).toBeNull();
    expect(extractSpreadsheetId("short")).toBeNull();
  });
});

describe("several trackers at once", () => {
  const nowMs = Date.parse("2026-12-23T10:00:00Z");
  const read = (rows: string[], sourceId: string, existingJobs: Job[] = [], otherSources: string[] = []) => {
    const table = parseCsv(rows.join("\n"));
    const preview = buildSheetImportPreview({ table, mapping: suggestColumnMapping(table.headers, [], nowMs), sourceId, existingJobs, otherSources, nowMs });
    return applySheetImportDecisions({ existingJobs, preview, conflictChoices: Object.fromEntries(preview.map((row) => [row.rowKey, "use-sheet" as const])), nowMs });
  };
  const phd = "#,Professor,Institution,City,Email,Address checked?,Topic 1,Topic 2,Draft status,Sent on,Reply,Next step";
  it("reads the professor's answer, not the state of the draft", () => {
    const answers: [string, string, string, string][] = [
      ["Draft ready with attachments", "2026-11-16", "Declined 17 Nov: no open position.", "rejected"],
      ["Sent; follow-up sent 2026-11-30", "2026-11-16", "", "applied"],
      ["Sent", "2026-11-20", "Auto-reply 16 Nov: very busy", "applied"],
      ["Sent", "2026-12-05", "7 Dec: positive. No open position but interested; offered video call.", "interview"],
      ["Sent", "2026-08-05", "13 Aug: no capacity for new projects at the moment.", "rejected"],
      ["Sent", "2026-12-16", "17 Dec: receipt confirmed", "applied"],
      ["Draft ready with attachments", "2026-11-16", "BOUNCED 16 Nov: address not found (not delivered).", "ready"],
      ["APPLY VIA PORTAL - deadline 10 Jan 2027", "", "", "ready"],
      ["CLOSED - deadline passed", "", "", "closed"],
      ["Duplicate of #60 - see row 61 (call open)", "", "", "closed"],
      ["NOT DRAFTED - already contacted (follow-up sent)", "", "", "saved"],
    ];
    const { jobs } = read([phd, ...answers.map(([draft, sent, reply], i) => `${i + 1},Prof ${i},Uni ${i},X,,,,,"${draft}",${sent},"${reply}",`)], "drive:PhD:Untitled");
    expect(jobs.map((job) => job.stage)).toEqual(answers.map((row) => row[3]));
    expect(jobs[7].deadline).toBe("2027-01-10");
  });
  it("counts an odd job as applied only on the day it was sent", () => {
    const { jobs } = read(["Date,Company,Job title,Area,Pay,Channel,Contact,Link,Status,Notes", "2026-12-16,A,Helfer,,,,,,Sent 17 Dec,", "2026-12-16,B,Helfer,,,,,,To fill,", "28 Dec,C,Helfer,,,,,,Scheduled for 28 Dec 08:30,", "2026-12-16,D,Helfer,,,,,,Text ready,"], "drive:Odd:Untitled");
    expect(jobs.map((job) => [job.stage, job.appliedAt])).toEqual([["applied", "2026-12-17"], ["saved", undefined], ["ready", undefined], ["ready", undefined]]);
  });
  it("keeps two trackers with the same sheet name and row numbers apart, and settles", () => {
    const career = ["#,Company,Role,Location,Applied on,Result,Result date,Note,Job link,Files to upload (Drive)", "1,Acme,Analyst,Kiel,2026-12-01,No reply yet,,,,CV.pdf", "2,Acme,Analyst,Kiel,,READY TO APPLY,,,,"];
    const local = ["#,Company,Role,Location,Fit,Why / gaps,German needed,Salary,Apply via,Link,Docs to send,Status,Next step", "1,Acme,Analyst,Husum,Strong,,,,\"Portal, deadline 08.01.2027\",,,Found,", "2,Beta,Clerk,Husum,Good,,,,,,,Skipped,"];
    let { jobs } = read(career, "drive:A:Untitled");
    jobs = read(local, "drive:B:Untitled", jobs, ["drive:A:Untitled"]).jobs;
    expect(jobs).toHaveLength(4);
    expect(jobs.find((job) => job.importKey === "drive:A:Untitled::row:1")).toMatchObject({ stage: "applied", documents: "CV.pdf" });
    expect(jobs.find((job) => job.importKey === "drive:B:Untitled::row:1")).toMatchObject({ stage: "saved", deadline: "2027-01-08" });
    for (const [rows, me, other] of [[career, "A", "B"], [local, "B", "A"]] as const) {
      expect(read([...rows], `drive:${me}:Untitled`, jobs, [`drive:${other}:Untitled`])).toMatchObject({ created: 0, updated: 0 });
    }
    // The file was renamed: the same entries, not new ones.
    expect(read(career, "drive:A new:Untitled", jobs, ["drive:B:Untitled"])).toMatchObject({ created: 0, updated: 0 });
  });
});
