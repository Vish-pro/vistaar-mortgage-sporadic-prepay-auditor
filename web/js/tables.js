// Read CSV / Excel exports into rows of cells, and parse the amounts and dates found in them.
import { readXlsx, serialToDate, XlsxError } from "./xlsx.js";

export const MAX_ROWS = 200000;
export class InputError extends Error {}

export function decodeText(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes.subarray(2));
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

function sniff(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  let best = ",", score = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = lines.map((l) => l.split(d).length - 1).filter((c) => c > 0);
    if (!counts.length) continue;
    const mode = counts.sort((a, b) => counts.filter((x) => x === b).length - counts.filter((x) => x === a).length)[0];
    const s = counts.filter((c) => c === mode).length * 10 + mode;
    if (s > score) { score = s; best = d; }
  }
  return best;
}

/** RFC 4180 CSV with quoted fields; delimiter guessed. */
export function readCsvRows(bytes) {
  const text = typeof bytes === "string" ? bytes : decodeText(bytes);
  const d = sniff(text.slice(0, 20000));
  const rows = []; let row = [], cell = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += ch;
    } else if (ch === '"' && cell === "") inQ = true;
    else if (ch === d) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
      if (rows.length >= MAX_ROWS) return rows;
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** filename + bytes -> {sheetName: rows}; CSV gives one sheet named "". */
export async function loadSheets(filename, bytes) {
  const name = filename.toLowerCase();
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (name.endsWith(".xls") && !(u8[0] === 0x50 && u8[1] === 0x4b)) {
    throw new InputError("Old .xls files can't be read here. Open it in Excel or Google Sheets and save it as .xlsx or .csv.");
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xlsm") || (u8[0] === 0x50 && u8[1] === 0x4b)) {
    try {
      const { sheetNames, sheets } = await readXlsx(u8);
      const out = {}; for (const s of sheetNames) out[s] = sheets[s].slice(0, MAX_ROWS);
      return out;
    } catch (e) {
      if (e instanceof XlsxError) throw new InputError(e.message);
      throw new InputError("This Excel file couldn't be opened. Save it again as .xlsx and retry.");
    }
  }
  return { "": readCsvRows(u8) };
}

export function normHeader(h) {
  let s = String(h ?? "").trim().toLowerCase();
  s = s.replace("₹", "").replace("(rs.)", "").replace("(rs)", "").replace("(inr)", "");
  return s.replace(/[^a-z0-9%/]+/g, " ").replace(/\s+/g, " ").trim();
}

export function matchColumns(headers, synonyms) {
  const mapping = {}, used = new Set();
  for (const exact of [true, false]) {
    for (const [fld, syns] of Object.entries(synonyms)) {
      if (fld in mapping) continue;
      for (const syn of syns) {
        const sn = normHeader(syn);
        const idx = headers.findIndex((h, i) => !used.has(i) && h && (exact ? h === sn : sn.length > 3 && h.includes(sn)));
        if (idx >= 0) { mapping[fld] = idx; used.add(idx); break; }
      }
    }
  }
  return mapping;
}

export function findHeader(rows, synonyms, scan = 40) {
  let best = [-1, {}];
  rows.slice(0, scan).forEach((row, i) => {
    const m = matchColumns((row || []).map(normHeader), synonyms);
    if (Object.keys(m).length > Object.keys(best[1]).length) best = [i, m];
  });
  return best;
}

/** -> decimal string or null. Handles 1,23,456.00 / (500) / 500 Dr / 500- / ₹ signs. */
export function parseAmount(v) {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 10000) / 10000) : null;
  let s = String(v).trim();
  if (!s || ["-", "--", "NA", "N/A", "nil", "Nil"].includes(s)) return null;
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) { neg = true; s = s.slice(1, -1); }
  const up = s.toUpperCase();
  if (up.endsWith("DR")) { neg = true; s = s.slice(0, -2); } else if (up.endsWith("CR")) s = s.slice(0, -2);
  // Strip only grouping, spaces and currency marks; anything else (letters, "1e3", markup) is not an amount.
  s = s.replace(/[,\s\u00a0]/g, "").replace(/\u2212/g, "-").replace(/^(?:₹|rs\.?|inr|\$|€|£)+/i, "").replace(/(?:₹|rs\.?|inr)$/i, "");
  if (s.endsWith("-") && (s.match(/-/g) || []).length === 1) { neg = true; s = s.slice(0, -1); }
  if (!s || s === "." || s === "-" || !/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  if (neg) s = s.startsWith("-") ? s.slice(1) : "-" + s;
  return s.replace(/^(-?)0+(?=\d)/, "$1");
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const year = (s) => { const y = parseInt(s, 10); return y < 100 ? y + 2000 : y; };
function mk(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2200)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return dt.toISOString().slice(0, 10);
}

/** -> "YYYY-MM-DD" or null */
export function parseDate(v, dayfirst = true) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === "number") return v > 20000 && v < 80000 ? serialToDate(Math.floor(v)) : null;
  let s = String(v).trim();
  if (!s) return null;
  s = s.split("T")[0].replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[APap][Mm])?$/, "").trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return mk(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})$/.exec(s);
  if (m) { const a = +m[1], b = +m[2], y = year(m[3]); return dayfirst ? mk(y, b, a) || mk(y, a, b) : mk(y, a, b) || mk(y, b, a); }
  m = /^(\d{1,2})[-/ ]?([A-Za-z]{3,9})[-/ ,]*(\d{2,4})$/.exec(s);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return mk(year(m[3]), MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
  m = /^([A-Za-z]{3,9})[-/ ](\d{1,2}),?[-/ ](\d{2,4})$/.exec(s);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return mk(year(m[3]), MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]);
  return null;
}

export function guessDayfirst(values) {
  let df = 0, mf = 0;
  for (const v of values) {
    if (typeof v !== "string") continue;
    const m = /^\s*(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(v);
    if (!m) continue;
    const a = +m[1], b = +m[2];
    if (a > 12 && b <= 12) df++; else if (b > 12 && a <= 12) mf++;
  }
  return !(mf > df);
}

export function cellText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" && Number.isInteger(v)) return String(v);
  return String(v).trim();
}

/** CSV cell that a spreadsheet will never run as a formula. */
export function csvSafe(v) {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d,]*\.?\d+$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const toCsv = (rows) => "﻿" + rows.map((r) => r.map(csvSafe).join(",")).join("\r\n") + "\r\n";
