import {
  MAX_IMPORT_FILE_BYTES,
  excelSerialToIsoDate,
  normalizeTableRows,
  type ParsedTable,
} from "./sheet-import.js";

const MAX_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200;

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

type ZipEntry = {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      return full;
    },
  );
}

function getAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrs);
  if (!match) return undefined;
  return decodeXmlEntities(match[1] ?? match[2] ?? "");
}

function stripCommentsAndCdata(xml: string): string {
  return xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, body: string) =>
      body
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;"),
    );
}

function parseSharedStrings(xml: string): string[] {
  const cleaned = stripCommentsAndCdata(xml);
  const out: string[] = [];
  const siRe = /<(?:\w+:)?si(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(cleaned)) !== null) {
    const body = siMatch[1];
    const tRe = /<(?:\w+:)?t(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
    let text = "";
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(body)) !== null) {
      text += decodeXmlEntities(tMatch[1]);
    }
    out.push(text);
  }
  return out;
}

function isBuiltInDateFmt(id: number): boolean {
  return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47);
}

function looksLikeDateFormatCode(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "");
  return /[dmy]/i.test(stripped) && !/^0+(?:\.0+)?%?$/.test(stripped.trim());
}

function parseDateStyleIndexes(stylesXml: string): Set<number> {
  const cleaned = stripCommentsAndCdata(stylesXml);
  const customDateFmts = new Set<number>();
  const numFmtRe = /<(?:\w+:)?numFmt\s([^>]*?)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = numFmtRe.exec(cleaned)) !== null) {
    const id = Number(getAttr(m[1], "numFmtId"));
    const code = getAttr(m[1], "formatCode") ?? "";
    if (Number.isInteger(id) && looksLikeDateFormatCode(code)) {
      customDateFmts.add(id);
    }
  }
  const dateStyles = new Set<number>();
  const cellXfsMatch =
    /<(?:\w+:)?cellXfs(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(
      cleaned,
    );
  if (!cellXfsMatch) return dateStyles;
  const xfRe = /<(?:\w+:)?xf\s([^>]*?)(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g;
  let idx = 0;
  while ((m = xfRe.exec(cellXfsMatch[1])) !== null) {
    const id = Number(getAttr(m[1], "numFmtId"));
    if (Number.isInteger(id) && (isBuiltInDateFmt(id) || customDateFmts.has(id))) {
      dateStyles.add(idx);
    }
    idx += 1;
  }
  return dateStyles;
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0]?.toUpperCase();
  if (!letters) return -1;
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[],
  dateStyles: Set<number>,
): ParsedTable {
  const cleaned = stripCommentsAndCdata(xml);
  const rows: string[][] = [];
  const rowRe = /<(?:\w+:)?row(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(cleaned)) !== null) {
    const body = rowMatch[1];
    const rowCells: string[] = [];
    let nextCol = 0;
    const cellRe =
      /<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(body)) !== null) {
      const attrs = cellMatch[1] ?? "";
      const inner = cellMatch[2] ?? "";
      const ref = getAttr(attrs, "r");
      const col = ref ? colRefToIndex(ref) : nextCol;
      if (col < 0 || col > 255) continue;
      nextCol = col + 1;
      const type = getAttr(attrs, "t") ?? "";
      const styleIdx = Number(getAttr(attrs, "s") ?? "-1");
      let value = "";
      if (type === "inlineStr") {
        const tRe = /<(?:\w+:)?t(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRe.exec(inner)) !== null) {
          value += decodeXmlEntities(tMatch[1]);
        }
      } else {
        const vMatch = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(
          inner,
        );
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (type === "s") {
          const idx = Number.parseInt(rawV, 10);
          value =
            Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
              ? sharedStrings[idx]
              : "";
        } else if (type === "b") {
          value = rawV === "1" ? "TRUE" : "FALSE";
        } else if (type === "str" || type === "e") {
          value = rawV;
        } else if (rawV !== "" && dateStyles.has(styleIdx)) {
          const iso = excelSerialToIsoDate(Number(rawV));
          value = iso ?? rawV;
        } else {
          value = rawV;
        }
      }
      while (rowCells.length <= col) rowCells.push("");
      rowCells[col] = value;
    }
    rows.push(rowCells);
  }
  return normalizeTableRows(rows);
}

function normalizeZipPath(baseDir: string, target: string): string {
  const raw = target.startsWith("/") ? target.slice(1) : `${baseDir}${target}`;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function findEocd(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let pos = bytes.length - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === EOCD_SIG) {
      return pos;
    }
  }
  return -1;
}

function readZipDirectory(buffer: ArrayBuffer): Map<string, ZipEntry> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const eocd = findEocd(bytes, view);
  if (eocd < 0) {
    throw new Error(
      "This file is not a valid XLSX spreadsheet. Nothing was imported.",
    );
  }
  const entryCount = view.getUint16(eocd + 10, true);
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(
      "This XLSX file contains too many internal entries and was rejected.",
    );
  }
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== CD_SIG) {
      throw new Error("This XLSX archive looks damaged. Nothing was imported.");
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const nameEnd = offset + 46 + nameLen;
    if (nameEnd > bytes.length) {
      throw new Error("This XLSX archive looks damaged. Nothing was imported.");
    }
    const name = decoder.decode(bytes.subarray(offset + 46, nameEnd));
    entries.set(name, {
      name,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryText(
  buffer: ArrayBuffer,
  entry: ZipEntry,
  budget: { used: number },
): Promise<string> {
  if ((entry.flags & 0x1) !== 0) {
    throw new Error(
      "Password-protected XLSX files are not supported. Export as CSV instead.",
    );
  }
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const lho = entry.localHeaderOffset;
  if (lho + 30 > bytes.length || view.getUint32(lho, true) !== LOCAL_SIG) {
    throw new Error("This XLSX file looks damaged. Nothing was imported.");
  }
  const nameLen = view.getUint16(lho + 26, true);
  const extraLen = view.getUint16(lho + 28, true);
  const dataStart = lho + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    throw new Error("This XLSX file is truncated. Nothing was imported.");
  }
  const compressed = bytes.subarray(dataStart, dataEnd);
  let rawOut: Uint8Array;
  if (entry.method === 0) {
    rawOut = compressed;
    if (budget.used + rawOut.byteLength > MAX_DECOMPRESSED_BYTES) {
      throw new Error("This XLSX file is too large when unpacked.");
    }
    budget.used += rawOut.byteLength;
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error(
        "This browser cannot unpack compressed XLSX files. Export as CSV.",
      );
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    void writer.write(compressed);
    void writer.close();
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        budget.used += value.byteLength;
        if (budget.used > MAX_DECOMPRESSED_BYTES) {
          await reader.cancel();
          throw new Error("This XLSX file is too large when unpacked.");
        }
        chunks.push(value);
      }
    }
    rawOut = new Uint8Array(total);
    let pos = 0;
    for (const chunk of chunks) {
      rawOut.set(chunk, pos);
      pos += chunk.byteLength;
    }
  } else {
    throw new Error(
      "Unsupported XLSX compression method. Export your sheet as CSV instead.",
    );
  }
  return new TextDecoder("utf-8").decode(rawOut);
}

/** Zero-dependency XLSX workbook parser using standard Web APIs
 *  (DecompressionStream + TextDecoder). Supports multi-sheet workbooks,
 *  sharedStrings, inlineStr, Excel date serials, umlauts, and ragged rows. */
export async function parseXlsxBuffer(buffer: ArrayBuffer): Promise<{
  sheets: string[];
  tables: Record<string, ParsedTable>;
}> {
  if (buffer.byteLength === 0) {
    throw new Error("The XLSX file is empty. Nothing was imported.");
  }
  if (buffer.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new Error("The XLSX file is larger than 10 MB and was rejected.");
  }
  const entries = readZipDirectory(buffer);
  const budget = { used: 0 };

  const sharedEntry = entries.get("xl/sharedStrings.xml");
  const sharedStrings = sharedEntry
    ? parseSharedStrings(await readZipEntryText(buffer, sharedEntry, budget))
    : [];

  const stylesEntry = entries.get("xl/styles.xml");
  const dateStyles = stylesEntry
    ? parseDateStyleIndexes(await readZipEntryText(buffer, stylesEntry, budget))
    : new Set<number>();

  const relsEntry = entries.get("xl/_rels/workbook.xml.rels");
  const relTargets = new Map<string, string>();
  if (relsEntry) {
    const relsXml = stripCommentsAndCdata(
      await readZipEntryText(buffer, relsEntry, budget),
    );
    const relRe = /<(?:\w+:)?Relationship\s([^>]*?)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = getAttr(rm[1], "Id");
      const target = getAttr(rm[1], "Target");
      if (id && target) {
        relTargets.set(id, normalizeZipPath("xl/", target));
      }
    }
  }

  const sheetSpecs: { name: string; path: string }[] = [];
  const wbEntry = entries.get("xl/workbook.xml");
  if (wbEntry) {
    const wbXml = stripCommentsAndCdata(
      await readZipEntryText(buffer, wbEntry, budget),
    );
    const sheetRe = /<(?:\w+:)?sheet\s([^>]*?)\/?>/g;
    let sm: RegExpExecArray | null;
    let idx = 1;
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      const name = getAttr(sm[1], "name") || `Sheet ${idx}`;
      const rId = getAttr(sm[1], "r:id");
      const target =
        (rId ? relTargets.get(rId) : undefined) ??
        `xl/worksheets/sheet${idx}.xml`;
      if (entries.has(target)) {
        sheetSpecs.push({ name, path: target });
      }
      idx += 1;
    }
  }

  if (sheetSpecs.length === 0) {
    const fallback = [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/[^/]+\.xml$/i.test(k))
      .sort();
    for (let i = 0; i < fallback.length; i += 1) {
      sheetSpecs.push({ name: `Sheet ${i + 1}`, path: fallback[i] });
    }
  }

  if (sheetSpecs.length === 0) {
    throw new Error(
      "No worksheets were found inside this XLSX file. Nothing was imported.",
    );
  }

  const tables: Record<string, ParsedTable> = {};
  const sheets: string[] = [];
  for (const spec of sheetSpecs) {
    const entry = entries.get(spec.path);
    if (!entry) continue;
    const xml = await readZipEntryText(buffer, entry, budget);
    try {
      tables[spec.name] = parseWorksheetXml(xml, sharedStrings, dateStyles);
      sheets.push(spec.name);
    } catch {
      // Skip completely empty worksheet tabs while keeping non-empty tabs.
    }
  }
  if (sheets.length === 0) {
    throw new Error(
      "Every worksheet in this XLSX file was empty. Nothing was imported.",
    );
  }
  return { sheets, tables };
}
