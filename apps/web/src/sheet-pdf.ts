/**
 * Drive on Android hands a Google Sheet over only as a PDF. That PDF is drawn
 * cell by cell with every border, so the table can be put together again
 * exactly: borders give the rows and columns, and each text starts in its cell.
 */
type Matrix = [number, number, number, number, number, number];
type Box = [left: number, top: number, right: number, bottom: number];
type Page = { getOperatorList(): Promise<{ fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }> };
export type PdfParts = { OPS: Record<string, number> };
export type PdfDocument = { numPages: number; getPage(page: number): Promise<Page> };
type Text = { x: number; y: number; width: number; size: number; text: string; clip?: Box };

const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];
// Sheets never turns the page, so a box stays a box. Down is positive here.
const place = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[4], -(m[3] * y + m[5])];
function boxOf(m: Matrix, points: [number, number][]): Box {
  const at = points.map(([x, y]) => place(m, x, y));
  const xs = at.map((point) => point[0]);
  const ys = at.map((point) => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The path arrives as 0 x y (move), 1 x y (line), 2/3 (curves) and 4 (close). */
function shapes(data: ArrayLike<number>): [number, number][][] {
  const out: [number, number][][] = [];
  const skip: Record<number, number> = { 2: 6, 3: 4 };
  for (let i = 0; i < data.length; ) {
    const kind = data[i++];
    if (kind === 0) out.push([[data[i], data[i + 1]]]);
    else if (kind === 1) out.at(-1)?.push([data[i], data[i + 1]]);
    i += kind < 2 ? 2 : (skip[kind] ?? 0);
  }
  return out;
}

function merged(lines: number[], gap: number): number[] {
  const out: number[] = [];
  for (const line of [...lines].sort((a, b) => a - b)) {
    if (out.length === 0 || line - out[out.length - 1] > gap) out.push(line);
  }
  return out;
}
const indexIn = (lines: number[], at: number) => lines.filter((line) => line <= at).length;

function joinLines(lines: Text[], room: number): string {
  let out = "";
  for (const [i, line] of lines.entries()) {
    if (i > 0 && !/\s$/.test(out)) {
      const before = lines[i - 1];
      // The next piece would not have fitted: a long word or link was cut. Otherwise it was a new line.
      const piece = /^[^\s./?&=_-]*[./?&=_-]?/.exec(line.text)?.[0].length ?? 0;
      const needed = (line.width * piece) / Math.max(1, line.text.length);
      const cut = before.text.endsWith("-") || /:\/\/\S*[./?&=_]$/.test(out) || before.width + needed + before.size * 0.5 >= room;
      if (!cut) out += "\n";
    }
    out += line.text;
  }
  return out.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
}

async function readPage(page: Page, OPS: PdfParts["OPS"], known: number[]): Promise<{ rows: string[][]; columns: number[] }> {
  const { fnArray, argsArray } = await page.getOperatorList();
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  let clip: Box | undefined;
  let clipNext = false;
  let size = 0;
  let textMatrix: Matrix = [1, 0, 0, 1, 0, 0];
  const saved: { matrix: Matrix; clip?: Box }[] = [];
  const texts: Text[] = [];
  const xs: number[] = [];
  const flat: Box[] = [];
  let scale = 1;
  let widest = 0;
  for (let i = 0; i < fnArray.length; i += 1) {
    const args = argsArray[i] as never[];
    switch (fnArray[i]) {
      case OPS.save:
        saved.push({ matrix, clip });
        break;
      case OPS.restore:
        ({ matrix, clip } = saved.pop() ?? { matrix, clip });
        break;
      case OPS.transform:
        matrix = times(matrix, args as unknown as Matrix);
        break;
      case OPS.clip:
      case OPS.eoClip:
        clipNext = true;
        break;
      case OPS.setFont:
        size = Number(args[1]);
        break;
      case OPS.setTextMatrix:
        textMatrix = Array.from(args[0] as ArrayLike<number>) as Matrix;
        break;
      case OPS.moveText:
        textMatrix = times(textMatrix, [1, 0, 0, 1, Number(args[0]), Number(args[1])]);
        break;
      case OPS.constructPath: {
        const data = (args[1] as (ArrayLike<number> | null)[])[0];
        if (!data) break;
        const boxes = shapes(data).map((points) => boxOf(matrix, points));
        if (clipNext && boxes.length > 0) {
          const box = boxes[0];
          widest = Math.max(widest, box[2] - box[0]);
          clip = clip
            ? [Math.max(clip[0], box[0]), Math.max(clip[1], box[1]), Math.min(clip[2], box[2]), Math.min(clip[3], box[3])]
            : box;
        } else {
          const thin = 3.5 * Math.abs(matrix[0]);
          scale = Math.abs(matrix[0]);
          for (const [left, top, right, bottom] of boxes) {
            if (right - left <= thin && bottom - top > thin) xs.push(right);
            else if (bottom - top <= thin && right - left > thin) flat.push([left, top, right, bottom]);
          }
        }
        clipNext = false;
        break;
      }
      case OPS.showText: {
        const glyphs = args[0] as unknown as ({ unicode?: string; width?: number } | number)[];
        const whole = times(matrix, textMatrix);
        let text = "";
        let width = 0;
        for (const glyph of glyphs) {
          if (typeof glyph === "number") width -= glyph;
          else if (glyph) {
            text += glyph.unicode ?? "";
            width += glyph.width ?? 0;
          }
        }
        const [x, y] = place(whole, 0, 0);
        const unit = (size * Math.abs(whole[0])) / 1000;
        if (text.trim()) texts.push({ x, y, text, size: size * Math.abs(whole[0]), width: width * unit, clip });
        break;
      }
    }
  }
  // Long texts hide the borders they run over. The page before may have shown them all.
  const seen = merged(xs, 4 * scale);
  const near = (x: number) => known.some((column) => Math.abs(column - x) <= 4 * scale);
  const columns = known.length > seen.length && seen.every(near) ? known : seen;
  // A border runs from column to column; the line under a link does not.
  const atColumn = (x: number) => columns.some((column) => Math.abs(column - x) <= 4 * scale);
  const lines = merged(
    flat.filter(([left, , right]) => atColumn(right) && (atColumn(left) || left <= columns[0])).map((box) => box[3]),
    4 * scale,
  );
  const cells = new Map<string, { row: number; column: number; lines: Text[] }>();
  for (const text of texts) {
    // A text wider than its cell is cut at the cell's edge, which names the cell even better.
    const own = text.clip && text.clip[2] - text.clip[0] < widest * 0.98 ? text.clip : undefined;
    const row = indexIn(lines, own ? (own[1] + own[3]) / 2 : text.y - text.size * 0.3);
    const column = indexIn(columns, own ? Math.max(own[0] + 2 * scale, text.x) : text.x + scale);
    const key = `${row}:${column}`;
    const cell = cells.get(key) ?? { row, column, lines: [] };
    cell.lines.push(text);
    cells.set(key, cell);
  }
  const rows: string[][] = [];
  for (const { row, column, lines: found } of cells.values()) {
    const sorted = found.sort((a, b) => (Math.abs(a.y - b.y) > a.size * 0.3 ? a.y - b.y : a.x - b.x));
    // Different styles in one line are drawn one after another.
    const joined: Text[] = [];
    for (const text of sorted) {
      const last = joined.at(-1);
      if (last && Math.abs(last.y - text.y) <= text.size * 0.3) {
        last.text += text.text;
        last.width = text.x + text.width - last.x;
      } else joined.push({ ...text });
    }
    const room = (columns[column] ?? Infinity) - (columns[column - 1] ?? Math.min(...texts.map((text) => text.x)));
    (rows[row] ??= [])[column] = joinLines(joined, room);
  }
  const used = rows.filter(Boolean);
  // The left margin is not a column.
  const first = Math.min(...used.map((row) => row.findIndex((cell) => cell !== undefined)));
  return { columns, rows: used.map((row) => Array.from({ length: row.length - first }, (_none, i) => row[i + first] ?? "")) };
}

/** Every sheet in the PDF: a page that starts with another heading row begins a new one. */
export async function tablesFromPdf(
  doc: PdfDocument,
  { OPS }: PdfParts,
  isHeading: (row: string[]) => boolean,
): Promise<{ headers: string[]; rows: string[][] }[]> {
  const tables: { headers: string[]; rows: string[][] }[] = [];
  let columns: number[] = [];
  for (let number = 1; number <= Math.min(doc.numPages, 200); number += 1) {
    const page = await readPage(await doc.getPage(number), OPS, columns);
    const { rows } = page;
    if (rows.length === 0) continue;
    columns = page.columns;
    const start = rows.slice(0, 5).findIndex(isHeading);
    const last = tables.at(-1);
    if (start >= 0) {
      const same = last && last.headers.join("|") === rows[start].join("|");
      if (!same) tables.push({ headers: rows[start], rows: [] });
      tables[tables.length - 1].rows.push(...rows.slice(start + 1));
    } else last?.rows.push(...rows);
  }
  return tables;
}
