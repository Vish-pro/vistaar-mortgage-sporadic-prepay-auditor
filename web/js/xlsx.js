// Small, dependency-free .xlsx reader and writer for the browser (and Node 18+ for tests).
// Writing: a plain zip with stored entries, so no compression library is needed.
// Reading: zip entries are inflated with the built-in DecompressionStream("deflate-raw").
// Only what a table needs: sheet names, text, numbers and booleans. No formulas are written.

export class XlsxError extends Error {}

const MAX_TOTAL = 60 * 1024 * 1024;   // refuse to unpack more than this (zip bombs)
const MAX_ENTRY = 40 * 1024 * 1024;

// ---------------- zip ----------------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");

/** files: [{name, data: Uint8Array|string}] -> Uint8Array (stored, no compression) */
export function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  const dosTime = 0, dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

async function inflateRaw(bytes, limit) {
  if (typeof DecompressionStream === "undefined") throw new XlsxError("This browser can't open Excel files. Use a recent Chrome, Edge, Firefox or Safari.");
  const ds = new DecompressionStream("deflate-raw");
  const reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
  const chunks = []; let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel(); throw new XlsxError("This file is too large to open."); }
    chunks.push(value);
  }
  const out = new Uint8Array(total); let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

/** bytes -> Map(name -> async () => Uint8Array) */
export function unzip(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new XlsxError("This isn't an Excel (.xlsx) file.");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new XlsxError("This Excel file is too large to open here.");
  const entries = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw new XlsxError("This Excel file is damaged.");
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const loc = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (usize > MAX_ENTRY) throw new XlsxError("This file is too large to open.");
    total += usize;
    if (total > MAX_TOTAL) throw new XlsxError("This file is too large to open.");
    if (loc + 30 > bytes.length || v.getUint32(loc, true) !== 0x04034b50) throw new XlsxError("This Excel file is damaged.");
    const start = loc + 30 + v.getUint16(loc + 26, true) + v.getUint16(loc + 28, true);
    if (start + csize > bytes.length) throw new XlsxError("This Excel file is damaged.");
    const raw = bytes.subarray(start, start + csize);
    entries.set(name, async () => {
      if (method === 0) return raw;
      if (method === 8) return inflateRaw(raw, Math.max(usize, 1) + 1024);
      throw new XlsxError("This Excel file uses a kind of compression this app can't read. Open it in Excel and save it again.");
    });
  }
  return entries;
}

// ---------------- xml helpers ----------------
const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
export const esc = (s) => String(s).replace(XML_BAD, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function unesc(s) {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (m, e) => {
    if (e === "lt") return "<"; if (e === "gt") return ">"; if (e === "amp") return "&";
    if (e === "quot") return '"'; if (e === "apos") return "'";
    const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  }).replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
const attr = (s, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(s); return m ? unesc(m[1]) : null; };
const texts = (s) => { let out = ""; const re = /<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g; let m; while ((m = re.exec(s))) out += m[1] ? unesc(m[1]) : ""; return out; };

export function colName(i) { let s = ""; i += 1; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; }
function colIndex(ref) { const m = /^([A-Z]+)/.exec(ref || ""); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }

// ---------------- write ----------------
/** sheets: [{name, rows: any[][], widths?: {colIndex: width}}] ; header row (index 0) is bold. */
export function writeXlsx(sheets) {
  const names = new Set();
  const files = [];
  const sheetXml = sheets.map((sh, si) => {
    let name = String(sh.name).replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || `Sheet${si + 1}`;
    while (names.has(name.toLowerCase())) name = name.slice(0, 28) + si;
    names.add(name.toLowerCase()); sh._name = name;
    const cols = sh.widths ? "<cols>" + Object.entries(sh.widths).map(([c, w]) => `<col min="${+c + 1}" max="${+c + 1}" width="${+w}" customWidth="1"/>`).join("") + "</cols>" : "";
    const rows = (sh.rows || []).map((r, ri) => {
      const cells = r.map((v, ci) => {
        const ref = colName(ci) + (ri + 1);
        const style = ri === 0 && sh.header !== false ? ' s="1"' : "";
        if (v === null || v === undefined || v === "") return "";
        if (typeof v === "boolean") return `<c r="${ref}" t="b"${style}><v>${v ? 1 : 0}</v></c>`;
        if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
        if (typeof v === "object" && v && "num" in v) return `<c r="${ref}"${style}><v>${esc(v.num)}</v></c>`;
        return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      }).join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${rows}</sheetData></worksheet>`;
  });
  files.push({ name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` });
  files.push({ name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` });
  files.push({ name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s._name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` });
  files.push({ name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` });
  files.push({ name: "xl/styles.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` });
  sheetXml.forEach((x, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: x }));
  return zip(files);
}

// ---------------- read ----------------
/** bytes -> {sheetNames: string[], sheets: {name: any[][]}} ; numbers come back as numbers, text as strings. */
export async function readXlsx(bytes) {
  const z = unzip(bytes);
  const get = async (n) => { const f = z.get(n); return f ? dec.decode(await f()) : null; };
  const wb = await get("xl/workbook.xml");
  if (!wb) throw new XlsxError("This isn't an Excel (.xlsx) file.");
  const relsXml = (await get("xl/_rels/workbook.xml.rels")) || "";
  const rels = {};
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], "Id"), t = attr(m[1], "Target");
    if (id && t) rels[id] = t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, "");
  }
  const shared = [];
  const ss = await get("xl/sharedStrings.xml");
  if (ss) for (const m of ss.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(m[1] ? texts(m[1]) : "");
  const sheetNames = [], sheets = {};
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = attr(m[1], "name"); const rid = attr(m[1], "r:id");
    if (!name) continue;
    sheetNames.push(name);
    const xml = rid && rels[rid] ? await get(rels[rid]) : null;
    sheets[name] = xml ? parseSheet(xml, shared) : [];
  }
  return { sheetNames, sheets };
}

function parseSheet(xml, shared) {
  const rows = [];
  let rowNo = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = parseInt(attr(rm[1], "r") || "", 10);
    rowNo = Number.isFinite(r) ? r - 1 : rowNo;
    if (rowNo > 200000) break;
    const row = [];
    let col = 0;
    for (const cm of (rm[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], "r"); const t = attr(cm[1], "t") || "n";
      const ci = ref ? colIndex(ref) : col;
      col = ci + 1;
      if (ci < 0 || ci > 2000) continue;
      const body = cm[2] || "";
      const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
      let val = null;
      if (t === "s") val = vm ? shared[parseInt(vm[1], 10)] ?? "" : null;
      else if (t === "inlineStr") val = texts(body);
      else if (t === "str" || t === "e") val = vm ? unesc(vm[1]) : null;
      else if (t === "b") val = vm ? vm[1].trim() === "1" : null;
      else if (vm) { const n = Number(vm[1]); val = Number.isFinite(n) ? n : unesc(vm[1]); }
      if (val !== null) row[ci] = val;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
    rows[rowNo] = row;
    rowNo += 1;
  }
  for (let i = 0; i < rows.length; i++) if (rows[i] === undefined) rows[i] = [];
  return rows;
}

/** Excel day number -> "YYYY-MM-DD" */
export function serialToDate(n) {
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}
