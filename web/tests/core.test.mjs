// Loan arithmetic, checked against figures worked out by hand (Python Decimal, half-up to the paisa).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emiExactPaise, emiFor, monthlyInterest, simulate, compute, checkBalance, matchEvent, balanceOn, refinance, fySummary,
  addMonths, addDays, fyOf, remainingMonths, expandEvents, LoanError, MAX_MONTHS, percentOf,
} from "../js/core.js";

const rs = (x) => Math.round(x * 100);          // rupees -> paise, for readable fixtures
// ₹1,00,000 at 12% (1% a month) for 3 months, EMI to the paisa, start 15 Jan 2024, EMIs on the 15th
const SMALL = { start: "2024-01-15", principal: rs(100000), rateE4: 120000, tenure: 3, rounding: "paise" };
const sumP = (rows) => rows.reduce((a, r) => a + r.principal + r.prepay, 0);

test("EMI formula: ₹10,00,000 at 9% for 240 months is ₹8,997.26 before rounding", () => {
  assert.equal(emiExactPaise(rs(1000000), 90000, 240), "899725.9559");
  assert.equal(emiFor(rs(1000000), 90000, 240, "paise"), 899726);
  assert.equal(emiFor(rs(1000000), 90000, 240, "up"), 899800);       // banks round up to ₹1
  assert.equal(emiFor(rs(1000000), 90000, 240, "nearest"), 899700);
  assert.equal(emiFor(rs(100000), 120000, 3, "paise"), rs(34002.21));
  assert.equal(emiFor(rs(1000000), 80000, 360, "paise"), rs(7337.65));
});

test("monthly interest is rounded half up to the paisa", () => {
  assert.equal(monthlyInterest(rs(66997.79), 120000), rs(669.98));   // 669.9779
  assert.equal(monthlyInterest(rs(33665.56), 120000), rs(336.66));   // 336.6556
  assert.equal(monthlyInterest(50, 120000), 1);                        // 0.50 paise -> 1
  assert.equal(monthlyInterest(49, 120000), 0);
  assert.equal(monthlyInterest(rs(1e9), 85000), monthlyInterest(rs(1e9), 85000)); // BigInt path for huge balances
  assert.equal(monthlyInterest(rs(1e10), 120000), rs(1e8));
  assert.equal(percentOf(rs(200000), 20000), rs(4000));               // 2% of ₹2,00,000
});

test("the small loan's schedule, by hand", () => {
  const s = simulate(SMALL, []);
  assert.equal(s.rows.length, 3);
  const r = s.rows;
  assert.deepEqual(r.map((x) => x.date), ["2024-02-15", "2024-03-15", "2024-04-15"]);
  assert.deepEqual(r.map((x) => x.interest), [rs(1000), rs(669.98), rs(336.66)]);
  assert.deepEqual(r.map((x) => x.closing), [rs(66997.79), rs(33665.56), 0]);
  assert.equal(r[2].payment, rs(34002.22));     // the 1-paisa remainder goes into the last EMI
  assert.equal(s.totals.interest, rs(2006.64));
  assert.equal(sumP(r), SMALL.principal);
  assert.equal(s.payoffDate, "2024-04-15");
});

test("a 20-year loan: principal repaid adds back to the loan, EMI rounded up", () => {
  const L = { start: "2019-05-10", principal: rs(4500000), rateE4: 85000, tenure: 240, rounding: "up" };
  const s = simulate(L, []);
  assert.equal(s.emi0, rs(39053));
  assert.equal(s.rows.length, 240);
  assert.equal(sumP(s.rows), L.principal);
  assert.equal(s.rows[0].interest, rs(31875));               // 45,00,000 x 8.5% / 12
  assert.ok(s.rows[239].payment < s.emi0);                    // rounding up makes the last EMI smaller
  for (const r of s.rows) assert.equal(r.opening + r.interest + r.adjust - r.payment - r.prepay, r.closing);
});

test("zero-rate loan", () => {
  const s = simulate({ start: "2024-01-01", principal: rs(120000), rateE4: 0, tenure: 12, rounding: "up" }, []);
  assert.equal(s.emi0, rs(10000));
  assert.equal(s.rows.length, 12);
  assert.equal(s.totals.interest, 0);
  assert.equal(sumP(s.rows), rs(120000));
  // zero rate with a remainder: ₹1,000 over 3 months, rounded up to ₹334
  const t = simulate({ start: "2024-01-01", principal: rs(1000), rateE4: 0, tenure: 3, rounding: "up" }, []);
  assert.deepEqual(t.rows.map((r) => r.payment), [rs(334), rs(334), rs(332)]);
});

test("dates: month ends and leap years", () => {
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonths("2023-01-31", 1), "2023-02-28");
  assert.equal(addMonths("2024-01-31", 2), "2024-03-31");
  assert.equal(addMonths("2024-02-29", 12), "2025-02-28");
  assert.equal(addDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addDays("2023-02-28", 1), "2023-03-01");
  assert.equal(fyOf("2024-03-31"), 2023);
  assert.equal(fyOf("2024-04-01"), 2024);
  // a loan disbursed on 31 Jan keeps its EMI on the last day of short months
  const s = simulate({ start: "2024-01-31", principal: rs(40000), rateE4: 0, tenure: 4, rounding: "up" }, []);
  assert.deepEqual(s.rows.map((r) => r.date), ["2024-02-29", "2024-03-31", "2024-04-30", "2024-05-31"]);
  const f = simulate({ start: "2024-01-10", firstEmi: "2024-02-05", principal: rs(40000), rateE4: 0, tenure: 2 }, []);
  assert.deepEqual(f.rows.map((r) => r.date), ["2024-02-05", "2024-03-05"]);
});

test("one-off prepayment, reduce tenure: closes the small loan a month early", () => {
  const s = simulate(SMALL, [{ type: "prepay", date: "2024-02-15", amount: rs(40000), mode: "tenure" }]);
  assert.equal(s.rows.length, 2);
  assert.equal(s.rows[0].prepay, rs(40000));
  assert.equal(s.rows[0].closing, rs(26997.79));
  assert.equal(s.rows[1].interest, rs(269.98));
  assert.equal(s.rows[1].payment, rs(27267.77));
  assert.equal(sumP(s.rows), SMALL.principal);
});

test("one-off prepayment, reduce EMI: same end date, lower EMI", () => {
  const s = simulate(SMALL, [{ type: "prepay", date: "2024-02-15", amount: rs(40000), mode: "emi" }]);
  assert.equal(s.rows.length, 3);
  assert.equal(s.rows[1].emi, rs(13701.71));
  assert.equal(s.rows[1].closing, rs(13566.06));
  assert.equal(s.rows[2].interest, rs(135.66));
  assert.equal(s.rows[2].payment, rs(13701.72));
  assert.equal(sumP(s.rows), SMALL.principal);
});

test("a prepayment between EMI dates saves interest from the next month, not the current one", () => {
  const s = simulate(SMALL, [{ type: "prepay", date: "2024-01-25", amount: rs(30000), mode: "tenure" }]);
  assert.equal(s.rows[0].interest, rs(1000));                    // still on the opening ₹1,00,000
  assert.equal(s.rows[0].closing, rs(100000 - 30000 + 1000 - 34002.21));
  assert.equal(s.rows[1].interest, rs(369.98));                  // 36,997.79 x 1%
  assert.equal(balanceOn(s, "2024-01-24"), rs(100000));
  assert.equal(balanceOn(s, "2024-01-25"), rs(70000));
});

test("rate change, keep EMI and change tenure (the Indian default)", () => {
  const s = simulate(SMALL, [{ type: "rate", date: "2024-03-01", rateE4: 240000, mode: "tenure" }]);
  assert.equal(s.rows.length, 4);
  assert.deepEqual(s.rows.map((r) => r.interest), [rs(1000), rs(1339.96), rs(686.71), rs(20.40)]);
  assert.equal(s.rows[3].payment, rs(1040.44));
  assert.ok(s.rows.every((r) => r.emi === rs(34002.21)));
  assert.equal(sumP(s.rows), SMALL.principal);
});

test("rate change, keep tenure and change EMI", () => {
  const s = simulate(SMALL, [{ type: "rate", date: "2024-03-01", rateE4: 240000, mode: "emi" }]);
  assert.equal(s.rows.length, 3);
  assert.equal(s.rows[1].emi, rs(34507.18));
  assert.equal(s.rows[1].closing, rs(33830.57));
  assert.equal(s.rows[2].interest, rs(676.61));
  assert.equal(s.rows[2].payment, rs(34507.18));
});

test("same date order: rate change, then EMI, then prepayment", () => {
  const s = simulate(SMALL, [
    { type: "prepay", date: "2024-03-15", amount: rs(10000), mode: "tenure" },
    { type: "rate", date: "2024-03-15", rateE4: 240000, mode: "tenure" },
  ]);
  assert.equal(s.rows[1].interest, rs(1339.96));                 // new rate counts for this EMI month
  assert.equal(s.rows[1].payment, rs(34002.21));                 // EMI paid before the prepayment
  assert.equal(s.rows[1].closing, rs(66997.79 + 1339.96 - 34002.21 - 10000));
  assert.equal(s.rows[2].interest, monthlyInterest(rs(24335.54), 240000));
});

test("negative amortisation: a rate rise above what the EMI covers raises the EMI, with a warning", () => {
  const L = { start: "2020-01-01", principal: rs(1000000), rateE4: 80000, tenure: 360, rounding: "up" };
  const s = simulate(L, [{ type: "rate", date: "2021-01-01", rateE4: 90000, mode: "tenure" }]);
  assert.equal(s.raised, 1);
  assert.match(s.warnings[0], /negative amortisation/);
  assert.equal(s.rows.length, 360);                               // still ends when it would have
  const after = s.rows[12];
  assert.ok(after.emi > after.interest);
  assert.equal(sumP(s.rows), L.principal);
});

test("an EMI that never repays the loan within 50 years is refused", () => {
  const L = { start: "2020-01-01", principal: rs(1000000), rateE4: 80000, tenure: 360, emiOverride: rs(6700) };
  assert.throws(() => simulate(L, []), LoanError);
  assert.throws(() => simulate({ ...L, emiOverride: rs(6000) }, []), /doesn't cover the interest/);
  assert.equal(remainingMonths(rs(1000000), 80000, rs(6666)), Infinity);
  assert.throws(() => simulate({ ...L, emiOverride: null, tenure: MAX_MONTHS + 1 }, []), /50 years/);
});

test("the bank's actual EMI is used as entered", () => {
  const s = simulate({ start: "2024-01-15", principal: rs(100000), rateE4: 120000, tenure: 3, emiOverride: rs(40000) }, []);
  assert.equal(s.emi0, rs(40000));
  assert.equal(s.rows.length, 3);
  assert.deepEqual(s.rows.map((r) => r.closing), [rs(61000), rs(21610), 0]);
  assert.equal(s.rows[2].payment, rs(21826.10));
  assert.equal(sumP(s.rows), rs(100000));
});

test("a prepayment larger than what is owed closes the loan and shows the excess", () => {
  const s = simulate(SMALL, [
    { type: "prepay", date: "2024-01-20", amount: rs(150000), mode: "tenure" },
    { type: "prepay", date: "2024-03-01", amount: rs(5000), mode: "tenure" },
    { type: "rate", date: "2024-06-01", rateE4: 90000, mode: "tenure" },
  ]);
  assert.equal(s.rows.length, 1);
  assert.equal(s.payoffDate, "2024-01-20");
  assert.equal(s.rows[0].payment, rs(1000));                      // the month's interest
  assert.equal(s.rows[0].prepay, rs(100000));
  assert.equal(s.excess, rs(49000));
  assert.ok(s.notes.some((n) => /after the loan is paid off were ignored/.test(n)));
  assert.ok(s.notes.some((n) => /excess/.test(n)));
});

test("events before the loan started are ignored with a note", () => {
  const s = simulate(SMALL, [{ type: "prepay", date: "2023-12-01", amount: rs(1000), mode: "tenure" }]);
  assert.equal(s.totals.prepay, 0);
  assert.match(s.notes[0], /before the loan started/);
});

test("recurring and annual prepayments expand on their dates", () => {
  const ev = expandEvents([
    { type: "recurring", date: "2024-01-31", every: "quarterly", amount: 100, mode: "tenure", to: "2024-12-31" },
    { type: "annual", date: "2024-04-15", amount: 500, mode: "tenure", to: "2026-04-15" },
  ], "2099-01-01");
  assert.deepEqual(ev.filter((e) => e.src === 0).map((e) => e.date), ["2024-01-31", "2024-04-30", "2024-07-31", "2024-10-31"]);
  assert.deepEqual(ev.filter((e) => e.src === 1).map((e) => e.date), ["2024-04-15", "2025-04-15", "2026-04-15"]);
  // monthly ₹10,000 on a zero-rate ₹1,20,000 loan with ₹10,000 EMIs halves the tenure
  const s = simulate({ start: "2024-01-01", principal: rs(120000), rateE4: 0, tenure: 12 }, [{ type: "recurring", date: "2024-02-01", every: "monthly", amount: rs(10000), mode: "tenure" }]);
  assert.equal(s.rows.length, 6);
  assert.equal(s.totals.prepay, rs(60000));
});

test("biweekly: half an EMI every 14 days on real dates (leap year), about 13 EMIs a year", () => {
  const L = { start: "2024-01-31", principal: rs(100000), rateE4: 0, tenure: 10, rounding: "up" };
  const s = simulate(L, [{ type: "biweekly", date: "2024-02-29" }]);
  assert.equal(s.payoffDate, "2024-11-21");                       // 20th half-EMI: 29 Feb + 19 x 14 days
  assert.equal(s.totals.payment, rs(100000));
  assert.ok(s.rows.every((r) => r.biweekly));
  // with interest: a year of biweekly pays 13 EMIs, and the loan ends years sooner
  const H = { start: "2020-01-05", principal: rs(3000000), rateE4: 85000, tenure: 240, rounding: "up" };
  const m = simulate(H, []), b = simulate(H, [{ type: "biweekly", date: "2020-02-05" }]);
  // 52 weeks hold 26 half-EMIs = 13 EMIs
  assert.equal(expandEvents([{ type: "biweekly", date: "2020-02-05" }], addDays("2020-02-05", 363)).length, 26);
  const yr = b.rows.filter((r) => r.date > "2020-01-05" && r.date <= "2021-01-05").reduce((a, r) => a + r.payment, 0);
  assert.equal(yr, 24 * Math.floor((m.emi0 + 1) / 2));          // 5 Feb 2020 .. 5 Jan 2021: 24 payments on real dates
  assert.ok(b.rows.length < m.rows.length - 30, `${b.rows.length} vs ${m.rows.length}`);
  assert.ok(b.totals.interest < m.totals.interest);
  // interest stays monthly on the opening balance
  assert.equal(b.rows[1].interest, monthlyInterest(b.rows[1].opening, 85000));
  // a biweekly range that ends goes back to monthly EMIs
  const back = simulate(H, [{ type: "biweekly", date: "2020-02-05", to: "2020-12-31" }]);
  assert.equal(back.rows.find((r) => r.date === "2021-02-05").payment, m.emi0);
  assert.equal(back.rows.find((r) => r.date === "2021-02-05").biweekly, false);
});

test("prepayment charges are a % of the amount, on top", () => {
  const s = simulate({ ...SMALL, chargeE4: 20000 }, [{ type: "prepay", date: "2024-02-15", amount: rs(40000), mode: "tenure" }]);
  assert.equal(s.totals.charges, rs(800));
  assert.equal(s.totals.cash, s.totals.payment + s.totals.prepay + rs(800));
});

test("check against the bank and adjust to match", () => {
  const ev = [{ type: "prepay", date: "2024-02-15", amount: rs(10000), mode: "tenure" }];
  const c = checkBalance(SMALL, ev, "2024-03-20", rs(23000));
  assert.equal(c.computed, rs(66997.79 - 10000 + 569.98 - 34002.21));   // after the March EMI
  assert.equal(c.difference, rs(23000) - c.computed);
  const evs = [...ev, matchEvent(c.date, c.bank)];
  const s = simulate(SMALL, evs);
  assert.equal(balanceOn(s, "2024-03-20"), rs(23000));
  // the match is dated mid-month, so like a prepayment it changes the outstanding from that day;
  // April's interest is still on the balance after the March EMI
  assert.equal(s.rows[2].adjust, c.difference);
  assert.equal(s.rows[2].interest, rs(235.66));
  assert.equal(s.rows[2].payment, rs(23235.66));
  assert.equal(s.totals.adjust, c.difference);
  // matched on an EMI date, the next month's interest starts from the bank's figure
  const onDue = simulate(SMALL, [...ev, matchEvent("2024-03-15", rs(23000))]);
  assert.equal(onDue.rows[2].opening, rs(23000));
  assert.equal(onDue.rows[2].interest, rs(230));
  // checking again after the match shows no difference
  const again = checkBalance(SMALL, evs, "2024-03-20", rs(23000));
  assert.equal(again.difference, 0);
  assert.equal(again.matched, true);
  // sum principal == loan + adjustments
  assert.equal(sumP(s.rows), SMALL.principal + s.totals.adjust);
  assert.throws(() => checkBalance(SMALL, ev, "2023-01-01", 0), /before the loan started/);
});

test("FY summary splits April to March", () => {
  const fy = fySummary(simulate(SMALL, []).rows);
  assert.deepEqual(fy.map((f) => f.label), ["2023-24", "2024-25"]);
  assert.equal(fy[0].interest, rs(1669.98));
  assert.equal(fy[1].interest, rs(336.66));
  assert.equal(fy[0].principal + fy[1].principal, SMALL.principal);
});

test("compute: interest and months saved against the no-prepayment baseline", () => {
  const r = compute(SMALL, [{ type: "prepay", date: "2024-02-15", amount: rs(40000), mode: "tenure" }], "2024-03-01");
  assert.equal(r.base.totals.interest, rs(2006.64));
  assert.equal(r.plan.totals.interest, rs(1269.98));
  assert.equal(r.interestSaved, rs(736.66));
  assert.equal(r.monthsSaved, 1);
  assert.equal(r.today.balance, rs(26997.79));
  assert.equal(r.today.interestPaid, rs(1000));
});

test("refinance break-even on a small case worked by hand", () => {
  // switch on the first EMI date to 6% (0.5% a month), keep the 2 months left, ₹400 processing upfront
  const ref = refinance(SMALL, [], { date: "2024-02-10", rateE4: 60000, tenure: null, processing: rs(400), other: 0, foreclosureE4: 0, rollIn: false });
  assert.equal(ref.keepLeft, 2);
  const s = ref.scenarios[0];
  assert.equal(s.date, "2024-02-15");
  assert.equal(s.balance, rs(66997.79));
  assert.equal(s.new.emi, rs(33750.35));
  assert.equal(s.newSim.rows[0].interest, rs(334.99));
  assert.equal(s.newSim.rows[1].interest, rs(167.91));
  assert.equal(s.old.interest, rs(1006.64));
  assert.equal(s.new.interest, rs(502.90));
  assert.equal(s.series[1].savings, rs(-65.01));                 // 67,667.77 - 67,732.78
  assert.deepEqual(s.breakEven, { month: 2, date: "2024-04-15" });
  assert.equal(s.netSaving, rs(103.74));                          // 1,006.64 - 502.90 - 400
  assert.equal(s.emiChange, rs(33750.35 - 34002.21));
  // costs rolled into the loan: the new principal carries them and the saving shrinks by their interest
  const r2 = refinance(SMALL, [], { date: "2024-02-15", rateE4: 60000, tenure: null, processing: rs(400), other: 0, foreclosureE4: 0, rollIn: true }).scenarios[0];
  assert.equal(r2.new.principal, rs(67397.79));
  assert.equal(r2.new.upfront, 0);
  assert.ok(r2.netSaving < s.netSaving && r2.netSaving > 0);
  // foreclosure charge on the old loan counts as a cost
  const r3 = refinance(SMALL, [], { date: "2024-02-15", rateE4: 60000, tenure: null, processing: 0, other: 0, foreclosureE4: 20000, rollIn: false }).scenarios[0];
  assert.equal(r3.costs.foreclosure, rs(1339.96));
  assert.equal(r3.breakEven, null);
});

test("refinance with and without planned prepayments", () => {
  const L = { start: "2019-05-10", principal: rs(4500000), rateE4: 85000, tenure: 240, rounding: "up" };
  const ev = [{ type: "recurring", date: "2025-01-10", every: "monthly", amount: rs(20000), mode: "tenure" }, { type: "prepay", date: "2023-03-01", amount: rs(500000), mode: "tenure" }];
  const ref = refinance(L, ev, { date: "2026-01-01", rateE4: 75000, tenure: null, processing: rs(10000), other: rs(5000), foreclosureE4: 0, rollIn: false });
  const [w, wo] = ref.scenarios;
  assert.equal(w.date, "2026-01-10");
  assert.ok(w.balance < wo.balance);                              // 2025's monthly prepayments already happened in "with"
  assert.ok(wo.new.months === ref.keepLeft);
  assert.ok(w.new.months < wo.new.months);                        // prepayments carried to the new loan
  assert.ok(wo.netSaving > 0 && wo.breakEven && wo.breakEven.month < 12);
  assert.throws(() => refinance(L, ev, { date: "2060-01-01", rateE4: 75000, tenure: null, processing: 0, other: 0, foreclosureE4: 0 }), /paid off before/);
});

test("validation messages", () => {
  assert.throws(() => simulate({ ...SMALL, start: "2024-02-30" }, []), /start/);
  assert.throws(() => simulate({ ...SMALL, principal: 0 }, []), /amount/);
  assert.throws(() => simulate({ ...SMALL, rateE4: 600000 }, []), /50%/);
  assert.throws(() => simulate({ ...SMALL, firstEmi: "2024-01-10" }, []), /first EMI/);
  assert.throws(() => simulate(SMALL, [{ type: "prepay", date: "2024-02-01", amount: 0 }]), /more than zero/);
  assert.throws(() => simulate(SMALL, [{ type: "recurring", date: "2024-02-01", amount: 5, every: "weekly" }]), /monthly, quarterly or yearly/);
  assert.throws(() => simulate(SMALL, [{ type: "teleport", date: "2024-02-01" }]), /unknown type/);
});
