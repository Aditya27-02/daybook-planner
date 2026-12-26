/** A made-up Google Sheet as Drive prints it (one character per byte): borders as thin filled boxes, one text per line of a cell. */
export function sheetPdf(rows: string[][], options: { width?: number; rowsPerPage?: number; hideBorders?: boolean } = {}): string {
  const width = options.width ?? 100;
  const perPage = options.rowsPerPage ?? 100;
  const pages: string[] = [];
  for (let start = 0; start < rows.length; start += perPage) {
    const part = rows.slice(start, start + perPage);
    let out = "q 1 0 0 -1 0 792 cm q 0.25 0 0 0.25 40 40 cm 0 0 3000 2600 re W n\n";
    part.forEach((row, r) => {
      const top = r * 60;
      row.forEach((cell, c) => {
        const left = c * width;
        // The border is missing where the text to its left runs over it.
        const over = options.hideBorders && start > 0 && c === 1;
        if (!over) out += `${left + width - 1} ${top} 1 59 re f\n`;
        out += `${left} ${top + 59} ${width} 1 re f\n`;
        cell.split("\n").forEach((line, i) => {
          if (!line) return;
          const text = line.replace(/[\\()]/g, "\\$&");
          out += `q ${left} ${top} ${over ? width * 3 : width} 59 re W n BT /F1 10 Tf 1 0 0 -1 ${left + 3} ${top + 14 + i * 15} Tm (${text}) Tj ET Q\n`;
          // The line under a link is not a border.
          if (line.startsWith("http")) out += `${left + 3} ${top + 16 + i * 15} ${line.length * 5} 1 re f\n`;
        });
      });
    });
    pages.push(`${out}Q Q`);
  }
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_page, i) => `${4 + i * 2} 0 R`).join(" ")}]>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    ...pages.flatMap((page, i) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
      `<</Length ${page.length}>>stream\n${page}\nendstream`,
    ]),
  ];
  let pdf = "%PDF-1.4\n";
  const at = objects.map((object, i) => {
    const from = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return from;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((from) => `${String(from).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}
