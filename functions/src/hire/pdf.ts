/**
 * A minimal text PDF writer (no dependencies): A4 pages, Helvetica, headings and wrapped paragraphs. Enough for a
 * printable rental agreement; text is Latin-1 (other characters are replaced).
 */
const W = 595, Hh = 842, M = 50, LINE = 14;

const esc = (s: string) => s.replace(/[^\x20-\x7e\xa0-\xff]/g, (c) => ({ "—": "-", "–": "-", "’": "'", "‘": "'", "“": '"', "”": '"', "×": "x", "·": "-", "…": "..." } as Record<string, string>)[c] ?? "?")
  .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

function wrap(text: string, size: number, width: number): string[] {
  const maxChars = Math.max(20, Math.floor(width / (size * 0.5)));
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const w of para.split(/\s+/)) {
      if ((line + " " + w).trim().length > maxChars) { if (line) out.push(line); line = w; } else line = (line + " " + w).trim();
    }
    out.push(line);
  }
  return out;
}

export function textPdf(title: string, sections: { title: string; body: string[] }[], footer: string): Buffer {
  type Op = { font: "F1" | "F2"; size: number; text: string };
  const ops: Op[] = [{ font: "F2", size: 16, text: title }, { font: "F1", size: 9, text: "" }];
  for (const s of sections) {
    ops.push({ font: "F1", size: 10, text: "" }, { font: "F2", size: 12, text: s.title });
    for (const b of s.body) for (const l of wrap(b, 10, W - 2 * M)) ops.push({ font: "F1", size: 10, text: l });
  }
  const pages: Op[][] = [[]];
  let y = Hh - M;
  for (const o of ops) {
    const h = o.size > 12 ? LINE + 6 : LINE;
    if (y - h < M + 20) { pages.push([]); y = Hh - M; }
    pages[pages.length - 1].push(o); y -= h;
  }
  const objs: string[] = [];
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pages.forEach((p, i) => {
    let yy = Hh - M;
    const lines = p.map((o) => { const h = o.size > 12 ? LINE + 6 : LINE; const s = `BT /${o.font} ${o.size} Tf ${M} ${yy} Td (${esc(o.text)}) Tj ET`; yy -= h; return s; });
    lines.push(`BT /F1 8 Tf ${M} ${M - 10} Td (${esc(`${footer} - page ${i + 1} of ${pages.length}`)}) Tj ET`);
    const stream = lines.join("\n");
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${Hh}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
