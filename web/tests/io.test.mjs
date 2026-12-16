// Reading input, importing events, Excel / CSV round trips and the chart.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  toPaise, toRateE4, fmtMoney, fmtShort, normalizeLoan, normalizeEvents, normalizeRefi, eventsFromRows, eventsFromJson, importEvents,
  workbookBytes, loanFromXlsx, scheduleCsv, typeOf, modeOf, EVENTS_TEMPLATE, eventToRaw, tenureMonths, blankRefi,
} from "../js/io.js";
import { compute, refinance, LoanError } from "../js/core.js";
import { readCsvRows } from "../js/tables.js";
import { readXlsx } from "../js/xlsx.js";
import { payoffSvg } from "../js/chart.js";
import { sampleState } from "../js/sample.js";
import { LoanStore } from "../js/store.js";

const enc = (s) => new TextEncoder().encode(s);

test("amounts and rates as people type them", () => {
  assert.equal(toPaise("45,00,000"), 450000000);
  assert.equal(toPaise("₹ 45,00,000.50"), 450000050);
  assert.equal(toPaise("1,234.565"), 123457);          // half up to the paisa
  assert.equal(toPaise(8997.26), 899726);
  assert.equal(toPaise("abc"), null);
  assert.equal(toPaise(""), null);
  assert.equal(toRateE4("8.5"), 85000);
  assert.equal(toRateE4("8.5%"), 85000);
  assert.equal(toRateE4("8.12345"), 81235);
  assert.equal(toRateE4("0"), 0);
  assert.equal(tenureMonths("20", "6"), 246);
  assert.equal(tenureMonths("", ""), null);
  assert.ok(Number.isNaN(tenureMonths("x", "")));
});

test("money formats: Indian grouping for rupees, western for others", () => {
  assert.equal(fmtMoney(450000000, "INR"), "₹45,00,000.00");
  assert.equal(fmtMoney(1234567890, "INR"), "₹1,23,45,678.90");
  assert.equal(fmtMoney(-899726, "INR"), "−₹8,997.26");
  assert.equal(fmtMoney(450000000, "USD"), "$4,500,000.00");
  assert.equal(fmtMoney(100, "INR", { plus: true }), "+₹1.00");
  assert.equal(fmtShort(450000000, "INR"), "₹45 L");
  assert.equal(fmtShort(1500000000, "INR"), "₹1.5 Cr");
  assert.equal(fmtShort(35000000, "USD"), "$350K");
});

test("the loan form becomes core input, with clear errors", () => {
  const L = normalizeLoan({ currency: "INR", start: "2019-05-10", amount: "45,00,000", rate: "8.5", years: "20", months: "0", firstEmi: "", rounding: "up", actualEmi: "", chargePct: "0" });
  assert.deepEqual(L, { start: "2019-05-10", principal: 450000000, rateE4: 85000, tenure: 240, firstEmi: null, emiOverride: null, rounding: "up", chargeE4: 0, grouping: "indian" });
  assert.equal(normalizeLoan({ start: "10/05/2019", amount: "100000", rate: "9", years: "1", months: "6" }).start, "2019-05-10");
  assert.throws(() => normalizeLoan({ start: "", amount: "1", rate: "1", years: "1" }), /start/);
  assert.throws(() => normalizeLoan({ start: "2019-05-10", amount: "", rate: "1", years: "1" }), /amount/);
  assert.throws(() => normalizeLoan({ start: "2019-05-10", amount: "1", rate: "x", years: "1" }), /rate/);
  assert.throws(() => normalizeLoan({ start: "2019-05-10", amount: "1", rate: "1", years: "", months: "" }), /tenure/);
  assert.throws(() => normalizeLoan({ start: "2019-05-10", amount: "1", rate: "1", years: "60" }), /50 years/);
  const R = normalizeRefi({ ...blankRefi(), date: "2027-01-10", rate: "7.5", processing: "10,000", other: "7,500" });
  assert.deepEqual(R, { date: "2027-01-10", rateE4: 75000, tenure: null, processing: 1000000, other: 750000, foreclosureE4: 0, rollIn: false });
});

test("event types and modes from loose words", () => {
  assert.equal(typeOf("Part payment"), "prepay");
  assert.equal(typeOf("ROI change"), "rate");
  assert.equal(typeOf("Annual bonus"), "annual");
  assert.equal(typeOf("Bi-weekly"), "biweekly");
  assert.equal(typeOf("Bank balance"), "balance");
  assert.equal(typeOf("Recurring prepayment"), "recurring");
  assert.equal(typeOf("teleport"), null);
  assert.equal(modeOf("Keep EMI, change tenure"), "tenure");
  assert.equal(modeOf("Keep tenure, change EMI"), "emi");
  assert.equal(modeOf("reduce EMI"), "emi");
  assert.equal(modeOf(""), "tenure");
});

test("CSV import of past events, bad rows reported and skipped", () => {
  const csv = [
    "Date,Type,Amount,Rate %,Mode,To,Every",
    "15/04/2021,Prepayment,\"2,00,000\",,Reduce tenure,,",
    "2022-06-01,Rate change,,7.9,Keep EMI change tenure,,",
    "2025-01-05,Recurring,5000,,Reduce EMI,2030-12-05,Quarterly",
    "2024-03-31,Bank balance,36,,,,",
    "2024-13-45,Prepayment,100,,,,",
    "2024-01-01,Prepayment,-5,,,,",
    "2024-01-01,Teleport,5,,,,",
    "2024-01-01,Rate change,,75,,,",
    "2024-01-01,Recurring,5,,,,weekly",
    "2024-05-01,Recurring,5,,,2024-01-01,monthly",
    "",
  ].join("\n");
  const { events, errors } = eventsFromRows(readCsvRows(csv));
  assert.equal(events.length, 4);
  assert.deepEqual(events[0], { type: "prepay", date: "2021-04-15", mode: "tenure", amount: 20000000 });
  assert.deepEqual(events[1], { type: "rate", date: "2022-06-01", mode: "tenure", rateE4: 79000 });
  assert.deepEqual(events[2], { type: "recurring", date: "2025-01-05", mode: "emi", to: "2030-12-05", amount: 500000, every: "quarterly" });
  assert.deepEqual(events[3], { type: "balance", date: "2024-03-31", amount: 3600 });
  assert.deepEqual(errors.map((e) => e.row), [6, 7, 8, 9, 10, 11]);
  assert.match(errors[0].message, /date/);
  assert.match(errors[1].message, /more than zero/);
  assert.match(errors[2].message, /unknown type "Teleport"/);
  assert.match(errors[3].message, /between 0 and 50/);
  assert.match(errors[4].message, /monthly, quarterly or yearly/);
  assert.match(errors[5].message, /before the start/);
  assert.throws(() => eventsFromRows(readCsvRows("a,b\n1,2\n")), /no Date column/);
});

test("the template CSV imports cleanly", async () => {
  const { events, errors } = await importEvents("t.csv", enc(EVENTS_TEMPLATE));
  assert.equal(errors.length, 0);
  assert.deepEqual(events.map((e) => e.type), ["prepay", "rate", "recurring", "balance"]);
});

test("JSON import", async () => {
  const json = JSON.stringify({ events: [
    { date: "2021-04-15", type: "prepayment", amount: 200000, mode: "reduce emi" },
    { date: "2022-06-01", type: "rate", rate: "7.9" },
    { date: "2023-01-01", type: "biweekly", to: "2023-12-31" },
    { date: "nope", type: "prepayment", amount: 1 },
    "junk",
    { date: "2024-01-01", type: { evil: true }, amount: 5 },
  ] });
  const { events, errors } = await importEvents("past.json", enc(json));
  assert.deepEqual(events, [
    { type: "prepay", date: "2021-04-15", mode: "emi", amount: 20000000 },
    { type: "rate", date: "2022-06-01", mode: "tenure", rateE4: 79000 },
    { type: "biweekly", date: "2023-01-01", to: "2023-12-31" },
  ]);
  assert.deepEqual(errors.map((e) => e.row), [4, 5, 6]);
  assert.throws(() => eventsFromJson("{not json"), LoanError);
  assert.throws(() => eventsFromJson('{"a":1}'), /list of events/);
});

test("Excel save and open round trip (the saved loan comes back the same)", async () => {
  const st = sampleState();
  const L = normalizeLoan(st.loan), E = normalizeEvents(st.events);
  const res = compute(L, E, "2026-12-16");
  const ref = refinance(L, E, normalizeRefi(st.refi));
  const bytes = workbookBytes(st, res, ref);
  const { sheetNames, sheets } = await readXlsx(bytes);
  assert.deepEqual(sheetNames, ["Summary", "Loan", "Events", "Schedule", "Baseline schedule", "FY summary", "Refinance", "How to edit"]);
  assert.equal(sheets.Schedule.length, res.plan.rows.length + 1);
  assert.equal(sheets["Baseline schedule"].length, res.base.rows.length + 1);
  assert.equal(sheets.Schedule[1][3], 4500000);                      // opening balance as a number
  assert.equal(sheets.Summary[6][1], res.plan.totals.interest / 100);
  const back = await loanFromXlsx(bytes, "x.xlsx");
  assert.equal(back.name, st.name);
  for (const k of ["currency", "start", "amount", "rate", "years", "months", "rounding"]) assert.equal(String(back.loan[k]), String(st.loan[k]), k);
  assert.deepEqual(back.refi, { ...st.refi, years: "", months: "" });
  const norm = (list) => normalizeEvents(list).map(({ id, ...e }) => e);
  assert.deepEqual(norm(back.events), norm(st.events));
  // and it computes the same
  const res2 = compute(normalizeLoan(back.loan), normalizeEvents(back.events), "2026-12-16");
  assert.equal(res2.plan.totals.interest, res.plan.totals.interest);
  assert.equal(res2.payoff, res.payoff);
});

test("Excel open refuses other files and keeps text as text", async () => {
  const st = { name: "=HYPERLINK(\"x\")", loan: sampleState().loan, events: [], refi: blankRefi() };
  const bytes = workbookBytes(st, null, null);
  const { sheets } = await readXlsx(bytes);
  assert.equal(sheets.Loan[1][1], "'=HYPERLINK(\"x\")");             // never a formula
  const back = await loanFromXlsx(bytes, "x.xlsx");
  assert.equal(back.name, "=HYPERLINK(\"x\")");
  const other = (await import("../js/xlsx.js")).writeXlsx([{ name: "Sheet1", rows: [["a"]] }]);
  await assert.rejects(loanFromXlsx(other, "other.xlsx"), /isn't a loan file/);
});

test("schedule CSV: numbers plain, formulas defused", () => {
  const st = sampleState();
  const res = compute(normalizeLoan(st.loan), normalizeEvents(st.events), "2026-12-16");
  const csv = scheduleCsv(res.plan.rows);
  const rows = readCsvRows(csv.replace(/^﻿/, ""));
  assert.equal(rows[0][0], "Month");
  assert.equal(rows[1][3], "4500000.00");
  assert.equal(rows.filter((r) => r.length > 1).length, res.plan.rows.length + 1);
  assert.ok(!/^[=+@]/m.test(csv.replace(/^﻿/, "")));
});

test("the payoff chart is plain SVG: no script, no event handlers, text escaped", () => {
  const st = sampleState();
  const L = normalizeLoan(st.loan);
  const res = compute(L, normalizeEvents(st.events), "2026-12-16");
  const svg = payoffSvg({ plan: res.plan, base: res.base, start: L.start, principal: L.principal, currency: "INR", title: "<script>alert(1)</script>", today: "2026-12-16" });
  assert.ok(svg.startsWith("<svg xmlns=\"http://www.w3.org/2000/svg\""));
  assert.ok(!/<script/i.test(svg));
  assert.ok(!/\son[a-z]+=/i.test(svg));
  assert.ok(!/href|<style|<foreignObject/i.test(svg));
  assert.ok(svg.includes("&lt;SCRIPT&gt;"));
  assert.ok(svg.includes("PAID OFF"));
  assert.ok(svg.includes("₹45 L") || svg.includes("₹40 L"));
  assert.equal((svg.match(/<path /g) || []).length, 2);
});

test("event round trip to the saved text form", () => {
  const raw = eventToRaw({ type: "prepay", date: "2024-01-01", amount: 12345, mode: "emi" }, "x");
  assert.deepEqual(raw, { id: "x", type: "prepay", date: "2024-01-01", to: "", every: "", amount: "123.45", rate: "", mode: "emi" });
  assert.deepEqual(normalizeEvents([raw])[0], { id: "x", type: "prepay", date: "2024-01-01", amount: 12345, mode: "emi" });
  assert.equal(eventToRaw({ type: "rate", date: "2024-01-01", rateE4: 81235, mode: "tenure" }).rate, "8.1235");
});

test("several loans kept in browser storage", () => {
  const m = new Map();
  const s = new LoanStore({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) });
  const a = sampleState();
  s.put("a", a); s.put("b", { ...a, name: "Another" });
  assert.deepEqual(s.list().map((x) => x.name), ["Another", a.name]);
  assert.equal(s.current(), "b");
  assert.deepEqual(s.get("a").events, a.events);
  s.remove("b");
  assert.equal(s.current(), null);
  m.set("vistaar.home-loan-planner.v1", "{broken");
  assert.deepEqual(s.list(), []);
});

test("the sample event files in web/samples import cleanly", async () => {
  const fs = await import("node:fs");
  for (const f of ["sample-past-events.csv", "sample-past-events.json"]) {
    const { events, errors } = await importEvents(f, new Uint8Array(fs.readFileSync(new URL("../samples/" + f, import.meta.url))));
    assert.equal(errors.length, 0, f);
    assert.equal(events.length, 4, f);
  }
});
