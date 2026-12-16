// Reading what people type and import, and writing Excel / CSV. No DOM here.
import { LoanError, isDate, fyLabel, fmtRate, groupIndian, groupWestern, MAX_MONTHS } from "./core.js";
import { readCsvRows, parseAmount, parseDate, normHeader, matchColumns, findHeader, cellText, toCsv } from "./tables.js";
import { writeXlsx, readXlsx, serialToDate } from "./xlsx.js";

export const APP_TITLE = "Home Loan Prepayment Planner";
export const VERSION = "1.0.0";

export const CURRENCIES = {
  INR: { symbol: "₹", grouping: "indian", name: "Indian rupee" },
  USD: { symbol: "$", grouping: "western", name: "US dollar" },
  EUR: { symbol: "€", grouping: "western", name: "Euro" },
  GBP: { symbol: "£", grouping: "western", name: "Pound sterling" },
  AED: { symbol: "AED ", grouping: "western", name: "UAE dirham" },
  SGD: { symbol: "S$", grouping: "western", name: "Singapore dollar" },
  AUD: { symbol: "A$", grouping: "western", name: "Australian dollar" },
  CAD: { symbol: "C$", grouping: "western", name: "Canadian dollar" },
};
export const curOf = (code) => CURRENCIES[code] || CURRENCIES.INR;

export const TYPE_LABEL = { rate: "Rate change", prepay: "Prepayment", recurring: "Recurring prepayment", annual: "Annual lump sum", biweekly: "Biweekly payments", balance: "Bank balance" };
export const MODE_LABEL = {
  rate: { tenure: "Keep EMI, change tenure", emi: "Keep tenure, change EMI" },
  prepay: { tenure: "Reduce tenure", emi: "Reduce EMI" },
};
export const EVERY_LABEL = { monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };
export const ROUNDING_LABEL = { up: "Round up to 1", nearest: "Round to nearest 1", paise: "Exact to the paisa" };

// ---------------- numbers ----------------
/** "45,00,000.50" / 4500000.5 -> 450000050 paise (half up), or null. */
export function toPaise(v) {
  const s = parseAmount(typeof v === "string" ? v.replace(/[₹$€£]|rs\.?|inr/gi, "") : v);
  if (s === null) return null;
  return decimalToInt(s, 2);
}
/** "8.5" / "8.5%" -> 85000, or null. */
export function toRateE4(v) {
  const s = parseAmount(typeof v === "string" ? v.replace(/%/g, "") : v);
  if (s === null) return null;
  return decimalToInt(s, 4);
}
function decimalToInt(s, places) {
  const neg = s.startsWith("-");
  const [ip, fp = ""] = s.replace("-", "").split(".");
  if (ip.length > 15) return null;
  const f = (fp + "0".repeat(places + 1)).slice(0, places + 1);
  let n = Number(ip || "0") * 10 ** places + Number(f.slice(0, places));
  if (Number(f[places]) >= 5) n += 1;
  if (!Number.isSafeInteger(n)) return null;
  return neg ? -n : n;
}
export const paiseStr = (p) => (p === null || p === undefined ? "" : (p < 0 ? "-" : "") + Math.floor(Math.abs(p) / 100) + "." + String(Math.abs(p) % 100).padStart(2, "0"));
export const rateStr = (e4) => (e4 === null || e4 === undefined ? "" : fmtRate(e4).replace("%", ""));

export function fmtMoney(p, code, opts = {}) {
  if (p === null || p === undefined) return "";
  const c = curOf(code);
  const neg = p < 0; const a = Math.abs(p);
  const units = String(Math.floor(a / 100)), paise = String(a % 100).padStart(2, "0");
  const g = c.grouping === "indian" ? groupIndian(units) : groupWestern(units);
  return (neg ? "−" : opts.plus && p > 0 ? "+" : "") + c.symbol + g + (opts.whole ? "" : "." + paise);
}
/** Short axis label: ₹45 L, ₹1.2 Cr, $350K, $1.2M */
export function fmtShort(p, code) {
  const c = curOf(code), u = p / 100;
  if (c.grouping === "indian") {
    if (u >= 1e7) return c.symbol + trim(u / 1e7) + " Cr";
    if (u >= 1e5) return c.symbol + trim(u / 1e5) + " L";
    if (u >= 1e3) return c.symbol + trim(u / 1e3) + "K";
    return c.symbol + trim(u);
  }
  if (u >= 1e6) return c.symbol + trim(u / 1e6) + "M";
  if (u >= 1e3) return c.symbol + trim(u / 1e3) + "K";
  return c.symbol + trim(u);
}
const trim = (x) => (Math.round(x * 10) / 10).toString();

export function fmtDate(d) {
  if (!d) return "";
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(d.slice(8, 10))} ${M[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
}
export function fmtMonths(n) {
  if (n === null || n === undefined) return "";
  const neg = n < 0; n = Math.abs(n);
  const y = Math.floor(n / 12), m = n % 12;
  const s = [y ? `${y} yr` : "", m ? `${m} mo` : ""].filter(Boolean).join(" ") || "0 mo";
  return (neg ? "−" : "") + s;
}

// ---------------- the saved form -> what core.js takes ----------------
export function blankLoan() {
  return { currency: "INR", start: "", amount: "", rate: "", years: "20", months: "0", firstEmi: "", rounding: "up", actualEmi: "", chargePct: "0" };
}
export function blankRefi() { return { date: "", rate: "", years: "", months: "", processing: "", other: "", foreclosure: "0", rollIn: false }; }

export function tenureMonths(years, months) {
  const y = String(years ?? "").trim(), m = String(months ?? "").trim();
  if (!y && !m) return null;
  if ((y && !/^\d{1,2}$/.test(y)) || (m && !/^\d{1,3}$/.test(m))) return NaN;
  return Number(y || 0) * 12 + Number(m || 0);
}

export function normalizeLoan(raw) {
  const start = parseDate(raw.start);
  if (!start) throw new LoanError("Enter the loan's start (disbursal) date.");
  const principal = toPaise(raw.amount);
  if (principal === null || principal <= 0) throw new LoanError("Enter the loan amount.");
  const rateE4 = toRateE4(raw.rate);
  if (rateE4 === null) throw new LoanError("Enter the interest rate, for example 8.5.");
  const tenure = tenureMonths(raw.years, raw.months);
  if (!tenure || !Number.isInteger(tenure)) throw new LoanError("Enter the tenure in years and months.");
  if (tenure > MAX_MONTHS) throw new LoanError("The tenure can be at most 50 years.");
  let firstEmi = null;
  if (String(raw.firstEmi || "").trim()) { firstEmi = parseDate(raw.firstEmi); if (!firstEmi) throw new LoanError("The first EMI date isn't a date."); }
  let emiOverride = null;
  if (String(raw.actualEmi || "").trim()) { emiOverride = toPaise(raw.actualEmi); if (emiOverride === null || emiOverride <= 0) throw new LoanError("The bank's EMI isn't an amount."); }
  const chargeE4 = String(raw.chargePct || "").trim() ? toRateE4(raw.chargePct) : 0;
  if (chargeE4 === null || chargeE4 < 0) throw new LoanError("Prepayment charges must be a percentage, for example 0 or 2.");
  const rounding = ["up", "nearest", "paise"].includes(raw.rounding) ? raw.rounding : "up";
  return { start, principal, rateE4, tenure, firstEmi, emiOverride, rounding, chargeE4, grouping: curOf(raw.currency).grouping };
}

export function normalizeEvent(raw) {
  const type = raw.type;
  const e = { id: raw.id, type, date: parseDate(raw.date) };
  if (raw.to && String(raw.to).trim()) e.to = parseDate(raw.to) || "bad";
  if (type === "rate") { e.rateE4 = toRateE4(raw.rate); e.mode = raw.mode === "emi" ? "emi" : "tenure"; }
  if (["prepay", "recurring", "annual"].includes(type)) { e.amount = toPaise(raw.amount); e.mode = raw.mode === "emi" ? "emi" : "tenure"; }
  if (type === "recurring") e.every = ["monthly", "quarterly", "yearly"].includes(raw.every) ? raw.every : "monthly";
  if (type === "balance") e.amount = toPaise(raw.amount);
  return e;
}
export const normalizeEvents = (list) => (list || []).map(normalizeEvent);

export function normalizeRefi(raw) {
  const date = parseDate(raw.date);
  if (!date) throw new LoanError("Enter the date you would switch.");
  const rateE4 = toRateE4(raw.rate);
  if (rateE4 === null) throw new LoanError("Enter the new interest rate.");
  const t = tenureMonths(raw.years, raw.months);
  if (Number.isNaN(t)) throw new LoanError("The new tenure isn't in years and months.");
  const money = (v, what) => { if (!String(v ?? "").trim()) return 0; const p = toPaise(v); if (p === null || p < 0) throw new LoanError(`${what} isn't an amount.`); return p; };
  const fe = String(raw.foreclosure ?? "").trim() ? toRateE4(raw.foreclosure) : 0;
  if (fe === null || fe < 0) throw new LoanError("The foreclosure charge must be a percentage.");
  return { date, rateE4, tenure: t || null, processing: money(raw.processing, "The processing fee"), other: money(raw.other, "Legal and valuation costs"), foreclosureE4: fe, rollIn: !!raw.rollIn };
}

/** core event -> the saved (text) form */
export function eventToRaw(e, id) {
  const r = { id: id || e.id || newId(), type: e.type, date: e.date || "", to: e.to || "", every: e.every || "", amount: "", rate: "", mode: e.mode || "" };
  if (e.amount !== undefined && e.amount !== null) r.amount = paiseStr(e.amount);
  if (e.rateE4 !== undefined && e.rateE4 !== null) r.rate = rateStr(e.rateE4);
  return r;
}
export const newId = () => "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------------- importing past events (CSV / JSON / Excel Events sheet) ----------------
const SYN = {
  date: ["date", "from", "from date", "start date", "start", "effective date", "effective from", "on", "value date"],
  type: ["type", "event", "kind", "event type", "what"],
  amount: ["amount", "prepayment", "prepayment amount", "value", "balance", "outstanding", "principal outstanding"],
  rate: ["rate", "rate %", "new rate", "roi", "interest rate", "rate of interest"],
  mode: ["mode", "effect", "option", "choice", "reduce"],
  to: ["to", "to date", "end", "end date", "until", "till"],
  every: ["every", "frequency", "freq", "repeat"],
};
const TYPE_WORDS = [
  ["rate", ["rate", "rate change", "roi", "roi change", "interest rate", "rate reset", "reset", "repo"]],
  ["recurring", ["recurring", "recurring prepayment", "regular prepayment", "monthly prepayment", "standing instruction"]],
  ["annual", ["annual", "annual lump sum", "bonus", "yearly bonus", "annual prepayment", "lump sum every year"]],
  ["biweekly", ["biweekly", "bi-weekly", "bi weekly", "fortnightly", "half emi every 14 days"]],
  ["balance", ["balance", "bank balance", "outstanding", "statement", "adjust", "adjustment", "balance match"]],
  ["prepay", ["prepay", "prepayment", "part payment", "part-payment", "partpayment", "lump sum", "lumpsum", "one-off", "one off", "extra", "extra payment"]],
];
export function typeOf(v) {
  const s = String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  for (const [t, words] of TYPE_WORDS) if (words.includes(s) || s === t) return t;
  for (const [t, words] of TYPE_WORDS) if (words.some((w) => w.length > 3 && s.includes(w))) return t;
  return null;
}
export function modeOf(v) {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return "tenure";
  if (s === "emi" || s.includes("change emi") || s.includes("reduce emi") || s.includes("keep tenure") || s.includes("lower emi")) return "emi";
  return "tenure";
}
function everyOf(v) {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s || s.startsWith("month") || s === "1") return "monthly";
  if (s.startsWith("quarter") || s === "3") return "quarterly";
  if (s.startsWith("year") || s.startsWith("annual") || s === "12") return "yearly";
  return null;
}

/** One record (object keyed by our field names) -> {event} or {error}. */
function recordToEvent(rec) {
  const type = typeOf(rec.type) || (rec.rate !== undefined && rec.rate !== null && String(rec.rate).trim() && !String(rec.amount ?? "").trim() ? "rate" : null);
  if (!type) return { error: rec.type ? `unknown type "${cellText(rec.type).slice(0, 40)}"` : "no type" };
  const date = parseDate(rec.date);
  if (!date) return { error: "no date, or the date isn't a real date" };
  const ev = { type, date, mode: modeOf(rec.mode) };
  if (rec.to !== undefined && rec.to !== null && String(rec.to).trim()) { ev.to = parseDate(rec.to); if (!ev.to) return { error: "the end date isn't a date" }; if (ev.to < date) return { error: "the end date is before the start date" }; }
  if (type === "rate") {
    ev.rateE4 = toRateE4(rec.rate ?? rec.amount);
    if (ev.rateE4 === null || ev.rateE4 < 0 || ev.rateE4 > 500000) return { error: "the rate isn't a percentage between 0 and 50" };
  } else if (type !== "biweekly") {
    ev.amount = toPaise(rec.amount);
    if (ev.amount === null) return { error: "the amount isn't a number" };
    if (type === "balance" ? ev.amount < 0 : ev.amount <= 0) return { error: type === "balance" ? "the balance can't be negative" : "the amount must be more than zero" };
  }
  if (type === "recurring") { ev.every = everyOf(rec.every); if (!ev.every) return { error: "every must be monthly, quarterly or yearly" }; }
  if (type === "biweekly" || type === "balance") delete ev.mode;
  return { event: ev };
}

export const MAX_IMPORT = 5000;
/** rows (first row = header) -> {events, errors: [{row, message}]} */
export function eventsFromRows(rows) {
  const [hi, map] = findHeader(rows, SYN, 10);
  if (hi < 0 || map.date === undefined) throw new LoanError("This file has no Date column. It needs at least: date, type, amount (or rate).");
  const events = [], errors = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    if (!r.some((c) => c !== null && c !== undefined && String(c).trim() !== "")) continue;
    if (events.length >= MAX_IMPORT) { errors.push({ row: i + 1, message: `only the first ${MAX_IMPORT} events are read` }); break; }
    const rec = {};
    for (const [k, idx] of Object.entries(map)) rec[k] = r[idx];
    const out = recordToEvent(rec);
    if (out.error) errors.push({ row: i + 1, message: out.error }); else events.push(out.event);
  }
  return { events, errors };
}
export function eventsFromJson(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new LoanError("This JSON file couldn't be read. Check it is valid JSON."); }
  const list = Array.isArray(data) ? data : data && Array.isArray(data.events) ? data.events : null;
  if (!list) throw new LoanError("The JSON must be a list of events, or an object with an \"events\" list.");
  const events = [], errors = [];
  list.slice(0, MAX_IMPORT).forEach((obj, i) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) { errors.push({ row: i + 1, message: "not an object" }); return; }
    const keys = Object.keys(obj); const heads = keys.map(normHeader);
    const map = matchColumns(heads, SYN); const rec = {};
    for (const [k, idx] of Object.entries(map)) { const v = obj[keys[idx]]; rec[k] = typeof v === "object" ? null : v; }
    const out = recordToEvent(rec);
    if (out.error) errors.push({ row: i + 1, message: out.error }); else events.push(out.event);
  });
  if (list.length > MAX_IMPORT) errors.push({ row: MAX_IMPORT + 1, message: `only the first ${MAX_IMPORT} events are read` });
  return { events, errors };
}
/** A dropped .csv / .json / .xlsx file -> {events, errors} */
export async function importEvents(name, bytes) {
  const lower = String(name).toLowerCase();
  if (bytes.length > 5 * 1024 * 1024) throw new LoanError("That file is larger than 5 MB.");
  if (lower.endsWith(".xlsx") || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    const { sheetNames, sheets } = await readXlsx(bytes);
    const sn = sheetNames.find((s) => s.toLowerCase() === "events") || sheetNames[0];
    return eventsFromRows(sheets[sn] || []);
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  if (lower.endsWith(".json") || /^\s*[[{]/.test(text)) return eventsFromJson(text);
  return eventsFromRows(readCsvRows(text));
}

export const EVENTS_TEMPLATE = "date,type,amount,rate,mode,to,every\n2021-04-15,prepayment,200000,,reduce tenure,,\n2022-06-01,rate change,,7.9,keep EMI change tenure,,\n2025-01-05,recurring,5000,,reduce tenure,2030-12-05,monthly\n2024-03-31,bank balance,3612450.75,,,,\n";

// ---------------- Excel ----------------
/** Excel cells never start a formula. */
export function cellSafe(v) {
  if (typeof v !== "string") return v;
  return /^[=+\-@\t\r]/.test(v) && !/^[+-]?[\d,]*\.?\d+$/.test(v) ? "'" + v : v;
}
const num = (p) => (p === null || p === undefined ? null : { num: paiseStr(p) });
const rnum = (e4) => (e4 === null || e4 === undefined ? null : { num: rateStr(e4) });

export function scheduleRows(rows, cur) {
  const head = ["Month", "Date", "FY", "Opening balance", "Rate %", "EMI", "Interest", "Principal (from EMI)", "Prepayment", "Bank balance adjustment", "Prepayment charges", "Closing balance", "Notes"];
  return [head, ...rows.map((r) => [r.k, r.date, fyLabel(Number(r.date.slice(5, 7)) >= 4 ? Number(r.date.slice(0, 4)) : Number(r.date.slice(0, 4)) - 1),
    num(r.opening), rnum(r.rateE4), num(r.payment), num(r.interest), num(r.principal), num(r.prepay), r.adjust ? num(r.adjust) : null, r.charges ? num(r.charges) : null, num(r.closing),
    cellSafe([r.biweekly ? "Biweekly (half EMI every 14 days)" : "", ...r.events].filter(Boolean).join("; "))])];
}

export function loanSheetRows(name, raw, refi) {
  const L = [["Field", "Value"],
    ["Name", cellSafe(name || "")], ["Currency", raw.currency || "INR"], ["Start (disbursal) date", raw.start || ""],
    ["Loan amount", raw.amount ? { num: String(raw.amount) } : ""], ["Interest rate % at start", raw.rate ? { num: String(raw.rate) } : ""],
    ["Tenure years", raw.years ? { num: String(raw.years) } : ""], ["Tenure months", raw.months ? { num: String(raw.months) } : ""],
    ["First EMI date", raw.firstEmi || ""], ["EMI rounding", raw.rounding || "up"], ["Bank's actual EMI", raw.actualEmi ? { num: String(raw.actualEmi) } : ""],
    ["Prepayment charges %", raw.chargePct ? { num: String(raw.chargePct) } : ""]];
  if (refi) {
    L.push(["Switch date", refi.date || ""], ["New rate %", refi.rate ? { num: String(refi.rate) } : ""], ["New tenure years", refi.years ? { num: String(refi.years) } : ""],
      ["New tenure months", refi.months ? { num: String(refi.months) } : ""], ["Processing fee", refi.processing ? { num: String(refi.processing) } : ""],
      ["Legal and valuation", refi.other ? { num: String(refi.other) } : ""], ["Foreclosure charge % on old loan", refi.foreclosure ? { num: String(refi.foreclosure) } : ""],
      ["Costs rolled into new loan", refi.rollIn ? "Yes" : "No"]);
  }
  L.push(["Made with", `${APP_TITLE} web ${VERSION} by Vistaar.space`]);
  return L;
}
export function eventSheetRows(rawEvents) {
  return [["Type", "Date", "To", "Every", "Amount", "Rate %", "Mode"], ...rawEvents.map((e) => [TYPE_LABEL[e.type] || e.type, e.date || "", e.to || "", e.type === "recurring" ? EVERY_LABEL[e.every] || "Monthly" : "",
    e.amount ? (toPaise(e.amount) === null ? cellSafe(String(e.amount)) : { num: paiseStr(toPaise(e.amount)) }) : "", e.rate ? { num: String(e.rate) } : "",
    e.type === "rate" ? MODE_LABEL.rate[e.mode === "emi" ? "emi" : "tenure"] : ["prepay", "recurring", "annual"].includes(e.type) ? MODE_LABEL.prepay[e.mode === "emi" ? "emi" : "tenure"] : ""])];
}

/** The whole workbook. res = compute() result (may be null), ref = refinance() result (may be null). */
export function workbookSheets(state, res, ref) {
  const cur = state.loan.currency || "INR";
  const sheets = [];
  if (res) {
    const t = res.plan.totals, b = res.base.totals;
    const S = [["Item", "With your prepayments", "No prepayments (baseline)"],
      ["Loan", cellSafe(state.name || ""), ""], ["Currency", cur, ""],
      ["EMI at start", num(res.emi0), num(res.base.emi0)],
      ["Months of EMIs", t.months, b.months], ["Payoff date", res.payoff || "", res.basePayoff || ""],
      ["Total interest", num(t.interest), num(b.interest)], ["Total prepayments", num(t.prepay), num(b.prepay)],
      ["Prepayment charges", num(t.charges), num(b.charges)], ["Bank balance adjustments", num(t.adjust), num(b.adjust)],
      ["Total paid (EMIs + prepayments + charges)", num(t.cash), num(b.cash)],
      ["Interest saved vs baseline", num(res.interestSaved), ""], ["Months saved vs baseline", res.monthsSaved, ""]];
    if (res.today) S.push(["Outstanding on " + res.today.date, num(res.today.balance), ""], ["Interest paid up to " + res.today.date, num(res.today.interestPaid), ""]);
    if (res.plan.excess) S.push(["Excess paid (to be refunded)", num(res.plan.excess), ""]);
    for (const w of [...res.plan.warnings, ...res.plan.notes]) S.push(["Note", cellSafe(w), ""]);
    S.push(["Rules", "Monthly reducing balance, interest = opening balance x rate / 12 rounded half up to the paisa each month. Events take effect in the EMI month ending on the next EMI date. Baseline = same loan and rate changes, no prepayments and no balance matches.", ""]);
    sheets.push({ name: "Summary", rows: S, widths: { 0: 42, 1: 30, 2: 30 } });
  }
  sheets.push({ name: "Loan", rows: loanSheetRows(state.name, state.loan, state.refi), widths: { 0: 34, 1: 40 } });
  sheets.push({ name: "Events", rows: eventSheetRows(state.events), widths: { 0: 22, 1: 12, 2: 12, 3: 10, 4: 16, 5: 8, 6: 26 } });
  if (res) {
    const w = { 1: 12, 3: 16, 5: 14, 6: 14, 7: 18, 8: 14, 11: 16, 12: 60 };
    sheets.push({ name: "Schedule", rows: scheduleRows(res.plan.rows, cur), widths: w });
    sheets.push({ name: "Baseline schedule", rows: scheduleRows(res.base.rows, cur), widths: w });
    sheets.push({ name: "FY summary", rows: [["FY (Apr-Mar)", "EMI months", "Interest", "Principal (from EMIs)", "Prepayments", "Total principal repaid", "Closing balance"],
      ...res.fy.map((f) => [f.label, f.months, num(f.interest), num(f.principal), num(f.prepay), num(f.principal + f.prepay), num(f.closing)]),
      [], ["Figures only, not tax advice. Use the bank's interest certificate for the return. For a self-occupied home under the old regime, the interest deduction limit has commonly been 2,00,000 a year: check current limits."]],
    widths: { 0: 14, 2: 16, 3: 20, 4: 14, 5: 22, 6: 16 } });
  }
  if (ref) {
    const R = [["Item", "With planned prepayments: stay", "With planned prepayments: switch", "Without future prepayments: stay", "Without future prepayments: switch"]];
    const [a, z] = ref.scenarios;
    const pair = (s, f) => (s && !s.closedBefore ? f(s) : ["", ""]);
    const line = (label, f) => R.push([label, ...pair(a, f), ...pair(z, f)]);
    line("Switch date", (s) => [s.date, s.date]);
    line("Outstanding moved", (s) => [num(s.balance), num(s.new.principal)]);
    line("Rate %", (s) => [rnum(s.old.rateE4), rnum(s.new.rateE4)]);
    line("EMI", (s) => [num(s.old.emi), num(s.new.emi)]);
    line("Months left", (s) => [s.old.months, s.new.months]);
    line("Payoff date", (s) => [s.old.payoff || "", s.new.payoff || ""]);
    line("Remaining interest", (s) => [num(s.old.interest), num(s.new.interest)]);
    line("Switching costs", (s) => ["", num(s.costs.total)]);
    line("Costs rolled into the new loan", (s) => ["", s.rollIn ? "Yes" : "No"]);
    line("Total paid from the switch date", (s) => [num(s.old.cash), num(s.new.cash)]);
    line("Net saving from switching", (s) => ["", num(s.netSaving)]);
    line("Break-even month", (s) => ["", s.breakEven ? `${s.breakEven.month} (${s.breakEven.date})` : "Never"]);
    sheets.push({ name: "Refinance", rows: R, widths: { 0: 34, 1: 26, 2: 26, 3: 26, 4: 26 } });
  }
  sheets.push({ name: "How to edit", header: false, widths: { 0: 110 }, rows: [
    ["This file is your loan. Edit the Loan and Events sheets in Excel or Google Sheets, then open it again in the planner."],
    ["Events: Type is Rate change, Prepayment, Recurring prepayment, Annual lump sum, Biweekly payments or Bank balance. Dates as YYYY-MM-DD."],
    ["Mode for a rate change: Keep EMI, change tenure / Keep tenure, change EMI. For a prepayment: Reduce tenure / Reduce EMI."],
    ["The other sheets are rewritten by the planner every time it saves."]] });
  return sheets;
}
export const workbookBytes = (state, res, ref) => writeXlsx(workbookSheets(state, res, ref));

const txt = (v) => (v === null || v === undefined ? "" : String(v).replace(/^'(?=[=+\-@])/, "").trim());
const dateTxt = (v) => (typeof v === "number" ? serialToDate(v) || "" : txt(v));

/** An Excel file saved by this planner -> {name, loan, events, refi} (the saved text form). */
export async function loanFromXlsx(bytes, filename = "loan.xlsx") {
  const { sheetNames, sheets } = await readXlsx(bytes);
  if (!sheetNames.includes("Loan") || !sheetNames.includes("Events")) throw new LoanError(`${filename} isn't a loan file from this planner. It needs a Loan sheet and an Events sheet.`);
  const info = {};
  for (const r of sheets.Loan.slice(1)) if (r && r[0]) info[String(r[0]).trim()] = r[1];
  const loan = blankLoan();
  const s = (k) => (info[k] === undefined || info[k] === null ? "" : txt(info[k]));
  loan.currency = CURRENCIES[s("Currency").toUpperCase()] ? s("Currency").toUpperCase() : "INR";
  loan.start = dateTxt(info["Start (disbursal) date"]); loan.amount = s("Loan amount"); loan.rate = s("Interest rate % at start");
  loan.years = s("Tenure years"); loan.months = s("Tenure months"); loan.firstEmi = dateTxt(info["First EMI date"]);
  loan.rounding = ["up", "nearest", "paise"].includes(s("EMI rounding")) ? s("EMI rounding") : "up";
  loan.actualEmi = s("Bank's actual EMI"); loan.chargePct = s("Prepayment charges %") || "0";
  const refi = blankRefi();
  if ("Switch date" in info) {
    refi.date = dateTxt(info["Switch date"]); refi.rate = s("New rate %"); refi.years = s("New tenure years"); refi.months = s("New tenure months");
    refi.processing = s("Processing fee"); refi.other = s("Legal and valuation"); refi.foreclosure = s("Foreclosure charge % on old loan") || "0";
    refi.rollIn = s("Costs rolled into new loan").toLowerCase() === "yes";
  }
  const { events, errors } = sheets.Events.length > 1 ? eventsFromRows(sheets.Events) : { events: [], errors: [] };
  if (errors.length) throw new LoanError(`${filename}: Events sheet row ${errors[0].row}: ${errors[0].message}.`);
  normalizeLoan(loan); // throws with a message if the Loan sheet is incomplete
  return { name: (s("Name") || filename.replace(/\.[^.]+$/, "")).slice(0, 80), loan, events: events.map((e) => eventToRaw(e)), refi };
}

// ---------------- CSV ----------------
export function scheduleCsv(rows) {
  return toCsv(scheduleRows(rows).map((r) => r.map((v) => (v && typeof v === "object" && "num" in v ? v.num : v))));
}
