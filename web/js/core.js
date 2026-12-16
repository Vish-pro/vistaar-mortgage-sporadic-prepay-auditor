// Home Loan Prepayment Planner: the arithmetic. Pure, deterministic functions with no DOM.
//
// Money is held as whole paise (1/100 of the currency unit) in ordinary integers. Interest rates
// are held as "rateE4" = annual percent x 10,000 (8.5% -> 85000), so a rate can carry 4 decimals.
//
// THE RULES (also in the README and on the page):
//  * Interest is monthly reducing balance at rate/12. Each EMI month's interest is
//    opening balance x annual rate / 12, rounded half up to the paisa, once per month.
//    The opening balance is the outstanding right after the previous EMI date.
//  * The EMI is P.r.(1+r)^n / ((1+r)^n - 1), worked out exactly with BigInt fractions, then rounded:
//    "up" = up to the next whole unit (₹1, the default, as most Indian banks do),
//    "nearest" = nearest whole unit (half up), "paise" = nearest paisa (half up).
//  * If what is left after an EMI is less than 1 unit (₹1), it is added to that EMI and the loan closes.
//  * An event is placed in the EMI month that ends on the first EMI date on or after its date.
//    Order on any one date: rate change, then the EMI, then prepayments, then a bank balance match.
//  * A rate change applies to the interest of the whole EMI month it falls in.
//  * A prepayment reduces the outstanding on its own date, so it saves interest from the next
//    EMI month on (the month it falls in was already charged on the opening balance).
//  * Biweekly: half the EMI is paid every 14 days, on the real dates, instead of the monthly EMI.
//    Interest stays monthly on the opening balance, so the gain comes from the 26 half-EMIs a year
//    (= 13 EMIs instead of 12).
//  * A payment that is more than what is owed closes the loan on its date. Between EMI dates,
//    "owed" = outstanding + that month's interest. The rest is shown as an excess to be refunded.
//  * Pre-EMI and broken-period interest (before the first EMI month) are not modelled in v1.

export class LoanError extends Error {}

export const MAX_MONTHS = 600;          // 50 years of EMIs
const D_RATE = 12000000n;               // rateE4 -> monthly fraction: rateE4 / (12 x 100 x 10,000)
const D_RATE_N = 12000000;
export const ROUNDINGS = ["up", "nearest", "paise"];
export const TYPES = ["rate", "prepay", "recurring", "annual", "biweekly", "balance"];

// ---------------- dates (always "YYYY-MM-DD" strings, compared as text) ----------------
const pad = (n) => String(n).padStart(2, "0");
export function isDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  return y >= 1900 && y <= 2300 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}
export function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
export function addMonths(date, n, anchorDay) {
  const [y, m, d] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = total - ny * 12 + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(anchorDay || d, daysInMonth(ny, nm)))}`;
}
export function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
}
export const dayOf = (date) => Number(date.slice(8, 10));
/** Indian financial year (April to March) a date falls in, by its starting year. */
export function fyOf(date) { const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)); return m >= 4 ? y : y - 1; }
export const fyLabel = (y) => `${y}-${pad((y + 1) % 100)}`;

// ---------------- money ----------------
const halfUpDiv = (n, d) => (n * 2n + d) / (2n * d);          // n >= 0, d > 0
const ceilDiv = (n, d) => (n + d - 1n) / d;

/** One month's interest on `bal` paise at `rateE4`, rounded half up to the paisa. */
export function monthlyInterest(bal, rateE4) {
  if (bal <= 0 || rateE4 <= 0) return 0;
  const n = bal * rateE4;
  if (Number.isSafeInteger(n)) {
    const q = Math.floor(n / D_RATE_N), r = n - q * D_RATE_N;
    return 2 * r >= D_RATE_N ? q + 1 : q;
  }
  return Number(halfUpDiv(BigInt(bal) * BigInt(rateE4), D_RATE));
}
/** pctE4 = percent x 10,000; result rounded half up to the paisa. */
export function percentOf(amount, pctE4) {
  if (amount <= 0 || pctE4 <= 0) return 0;
  return Number(halfUpDiv(BigInt(amount) * BigInt(pctE4), 1000000n));
}
/** The exact EMI as a fraction of paise: {num, den} (BigInt). */
export function emiExact(principal, rateE4, months) {
  if (months < 1) throw new LoanError("The tenure must be at least 1 month.");
  const P = BigInt(principal), n = BigInt(months);
  if (rateE4 === 0) return { num: P, den: n };
  const a = D_RATE + BigInt(rateE4);
  const an = a ** n, bn = D_RATE ** n;
  return { num: P * BigInt(rateE4) * an, den: D_RATE * (an - bn) };
}
export function roundEmi(ex, rounding) {
  if (rounding === "paise") return Number(halfUpDiv(ex.num, ex.den));
  if (rounding === "nearest") return Number(halfUpDiv(ex.num, ex.den * 100n)) * 100;
  return Number(ceilDiv(ex.num, ex.den * 100n)) * 100;
}
export const emiFor = (principal, rateE4, months, rounding = "up") => roundEmi(emiExact(principal, rateE4, months), rounding);
/** Exact EMI in paise as a decimal string with 4 places, e.g. "899725.9559" (for display only). */
export function emiExactPaise(principal, rateE4, months) {
  const ex = emiExact(principal, rateE4, months);
  const q = halfUpDiv(ex.num * 10000n, ex.den);
  return `${q / 10000n}.${String(q % 10000n).padStart(4, "0")}`;
}

/** Months needed to repay `bal` with EMI `emi` at `rateE4`, by the same monthly rules. Infinity if never (or > 50 years). */
export function remainingMonths(bal, rateE4, emi, limit = MAX_MONTHS) {
  let b = bal, n = 0;
  while (b > 0) {
    n++;
    if (n > limit) return Infinity;
    const owed = b + monthlyInterest(b, rateE4);
    if (owed - b >= emi) return Infinity;
    b = owed - emi < 100 ? 0 : owed - emi;
  }
  return n;
}

// ---------------- events ----------------
const ORDER = { rate: 0, bw: 1, prepay: 2, balance: 3 };
const STEP = { monthly: 1, quarterly: 3, yearly: 12 };

/** Expand the user's events into dated instances. Recurring ones stop at `to` or after 50 years. */
export function expandEvents(events, horizon) {
  const out = [];
  events.forEach((e, idx) => {
    const base = { src: idx, id: e.id };
    if (e.type === "rate") out.push({ ...base, kind: "rate", date: e.date, rateE4: e.rateE4, mode: e.mode });
    else if (e.type === "prepay") out.push({ ...base, kind: "prepay", date: e.date, amount: e.amount, mode: e.mode });
    else if (e.type === "balance") out.push({ ...base, kind: "balance", date: e.date, amount: e.amount });
    else if (e.type === "recurring" || e.type === "annual") {
      const step = e.type === "annual" ? 12 : STEP[e.every] || 1;
      const end = e.to && e.to < horizon ? e.to : horizon;
      for (let i = 0; i < 1200; i++) {
        const d = addMonths(e.date, i * step, dayOf(e.date));
        if (d > end) break;
        out.push({ ...base, kind: "prepay", date: d, amount: e.amount, mode: e.mode, recurring: true });
      }
    } else if (e.type === "biweekly") {
      const end = e.to && e.to < horizon ? e.to : horizon;
      for (let i = 0; i < 1400; i++) {
        const d = addDays(e.date, i * 14);
        if (d > end) break;
        out.push({ ...base, kind: "bw", date: d, recurring: true });
      }
    }
  });
  out.forEach((x, i) => { x.seq = i; });
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ORDER[a.kind] - ORDER[b.kind] || a.seq - b.seq));
  return out;
}

export const isPrepayType = (t) => t === "prepay" || t === "recurring" || t === "annual" || t === "biweekly";

// ---------------- validation ----------------
/** Check a normalised loan: {start, principal, rateE4, tenure, firstEmi?, anchorDay?, emiOverride?, rounding, chargeE4} */
export function checkLoan(L) {
  if (!isDate(L.start)) throw new LoanError("Enter the loan's start (disbursal) date.");
  if (!Number.isSafeInteger(L.principal) || L.principal <= 0) throw new LoanError("Enter the loan amount (more than zero).");
  if (L.principal > 1e14) throw new LoanError("That loan amount is too large for this planner.");
  if (!Number.isInteger(L.rateE4) || L.rateE4 < 0 || L.rateE4 > 500000) throw new LoanError("The interest rate must be between 0% and 50% a year.");
  if (!Number.isInteger(L.tenure) || L.tenure < 1 || L.tenure > MAX_MONTHS) throw new LoanError("The tenure must be between 1 month and 50 years.");
  if (L.firstEmi && (!isDate(L.firstEmi) || L.firstEmi <= L.start)) throw new LoanError("The first EMI date must be after the start date.");
  if (L.firstEmi && L.firstEmi > addMonths(L.start, 12)) throw new LoanError("The first EMI date must be within a year of the start date.");
  if (!ROUNDINGS.includes(L.rounding || "up")) throw new LoanError("Unknown EMI rounding.");
  if (L.emiOverride !== null && L.emiOverride !== undefined && (!Number.isSafeInteger(L.emiOverride) || L.emiOverride <= 0)) throw new LoanError("The bank's EMI must be more than zero.");
  if (L.chargeE4 && (L.chargeE4 < 0 || L.chargeE4 > 100000)) throw new LoanError("Prepayment charges must be between 0% and 10%.");
}
export function checkEvent(e, i) {
  const where = `Event ${i + 1}`;
  if (!TYPES.includes(e.type)) throw new LoanError(`${where}: unknown type.`);
  if (!isDate(e.date)) throw new LoanError(`${where}: the date is missing or not a real date.`);
  if (e.to && (!isDate(e.to) || e.to < e.date)) throw new LoanError(`${where}: the end date must be on or after the start date.`);
  if (e.type === "rate" && (!Number.isInteger(e.rateE4) || e.rateE4 < 0 || e.rateE4 > 500000)) throw new LoanError(`${where}: the new rate must be between 0% and 50%.`);
  if (["prepay", "recurring", "annual"].includes(e.type) && (!Number.isSafeInteger(e.amount) || e.amount <= 0)) throw new LoanError(`${where}: the amount must be more than zero.`);
  if (e.type === "balance" && (!Number.isSafeInteger(e.amount) || e.amount < 0)) throw new LoanError(`${where}: the bank balance can't be negative.`);
  if (e.type === "recurring" && !STEP[e.every]) throw new LoanError(`${where}: pick monthly, quarterly or yearly.`);
}

// ---------------- the simulation ----------------
/**
 * Run the loan month by month.
 * Returns {rows, emi0, warnings, notes, points, closed, payoffDate, excess, totals}.
 * rows: {k, date, opening, rateE4, emi, biweekly, interest, payment, principal, prepay, adjust, charges, closing, excess, events: [text]}
 */
export function simulate(L, events = []) {
  checkLoan(L);
  GROUP = L.grouping === "western" ? "western" : "indian";
  events.forEach(checkEvent);
  const rounding = L.rounding || "up";
  const firstEmi = L.firstEmi || addMonths(L.start, 1);
  const anchor = L.anchorDay || (L.firstEmi ? dayOf(firstEmi) : dayOf(L.start));
  const dueOf = (k) => addMonths(firstEmi, k - 1, anchor);
  const horizon = addMonths(firstEmi, MAX_MONTHS + 12, anchor);
  const warnings = [], notes = [];
  let rate = L.rateE4, bal = L.principal;
  let emi = L.emiOverride || emiFor(L.principal, rate, L.tenure, rounding);
  const emi0 = emi;
  let termEnd = L.tenure;
  if (L.emiOverride) {
    const rem = remainingMonths(bal, rate, emi);
    if (rem === Infinity) throw new LoanError("That EMI doesn't cover the interest, or would take more than 50 years to repay the loan.");
    termEnd = rem;
  }
  const inst = expandEvents(events, horizon);
  const bwRanges = events.filter((e) => e.type === "biweekly").map((e) => [e.date, e.to || "9999-12-31"]);
  const bwActive = (d) => bwRanges.some(([a, b]) => a <= d && d <= b);
  let i = 0;
  const before = [];
  while (i < inst.length && inst[i].date < L.start) { if (!inst[i].recurring) before.push(inst[i]); i++; }
  if (before.length) notes.push(`${before.length} event(s) dated before the loan started were ignored.`);

  const rows = [], points = [[L.start, bal]];
  let closed = false, payoffDate = null, totalExcess = 0, raised = 0;
  const pmt = (b, months) => emiFor(b, rate, Math.max(1, months), rounding);

  for (let k = 1; !closed; k++) {
    if (k > MAX_MONTHS) throw new LoanError("With these figures the loan would run for more than 50 years. Raise the EMI, or check the rate and the events.");
    const due = dueOf(k);
    const opening = bal;
    const row = { k, date: due, opening, rateE4: rate, emi, biweekly: false, interest: 0, payment: 0, principal: 0, prepay: 0, adjust: 0, charges: 0, closing: 0, excess: 0, events: [] };
    const period = [];
    while (i < inst.length && inst[i].date <= due) period.push(inst[i++]);
    let dirty = false;
    // 1. rate changes for this EMI month
    for (const e of period.filter((x) => x.kind === "rate")) {
      const old = rate;
      if (e.mode === "emi") {
        const left = termEnd - k + 1;
        rate = e.rateE4;
        emi = pmt(opening, left);
        row.events.push(`Rate ${fmtRate(old)} → ${fmtRate(rate)}, EMI now ${fmtAmt(emi)} (tenure kept)`);
      } else {
        rate = e.rateE4;
        const rem = remainingMonths(opening, rate, emi);
        if (rem === Infinity || k - 1 + rem > MAX_MONTHS) {
          const left = Math.max(1, termEnd - k + 1);
          emi = pmt(opening, left);
          raised++;
          warnings.push(`${e.date}: at ${fmtRate(rate)} the EMI no longer repays the loan within 50 years (negative amortisation). The EMI was raised to ${fmtAmt(emi)} so the loan still ends in ${left} month(s), as a bank would.`);
          row.events.push(`Rate ${fmtRate(old)} → ${fmtRate(rate)}, EMI raised to ${fmtAmt(emi)}`);
        } else {
          termEnd = k - 1 + rem;
          row.events.push(`Rate ${fmtRate(old)} → ${fmtRate(rate)} (EMI kept, ${rem} month(s) left)`);
        }
      }
    }
    row.rateE4 = rate;
    const interest = monthlyInterest(opening, rate);
    row.interest = interest;
    const biweekly = bwActive(due);
    row.biweekly = biweekly;
    // a balance pin can leave the EMI below the interest: raise it the same way
    if (!biweekly && opening > 0 && interest >= emi) {
      const left = Math.max(1, termEnd - k + 1);
      emi = pmt(opening, left);
      raised++;
      warnings.push(`${due}: the EMI no longer covered the month's interest, so it was raised to ${fmtAmt(emi)} to finish in ${left} month(s).`);
    }
    row.emi = emi;
    let pending = interest;

    const apply = (e, afterEmi) => {
      if (closed) { if (!e.recurring) notes.push(`${e.date}: ${KIND_NAME[e.kind]} after the loan was paid off was ignored.`); return; }
      if (e.kind === "prepay") {
        const owed = bal + pending;
        if (e.amount >= owed) {
          row.payment += pending; row.prepay += bal; row.charges += percentOf(bal, L.chargeE4 || 0);
          row.excess += e.amount - owed; totalExcess += e.amount - owed;
          row.events.push(`Prepayment ${fmtAmt(e.amount)} closes the loan` + (e.amount > owed ? ` (excess ${fmtAmt(e.amount - owed)})` : ""));
          bal = 0; pending = 0; closed = true; payoffDate = e.date;
        } else {
          bal -= e.amount; row.prepay += e.amount; row.charges += percentOf(e.amount, L.chargeE4 || 0);
          if (e.mode === "emi") {
            const left = Math.max(1, termEnd - k + (afterEmi ? 0 : 1));
            emi = pmt(bal, left);
            if (!afterEmi) row.emi = emi;
            row.events.push(`Prepayment ${fmtAmt(e.amount)}, EMI now ${fmtAmt(emi)}`);
          } else {
            dirty = true;
            if (!e.recurring) row.events.push(`Prepayment ${fmtAmt(e.amount)}`);
          }
        }
      } else if (e.kind === "bw") {
        const half = Math.floor((emi + 1) / 2);
        const owed = bal + pending;
        if (half >= owed) { row.payment += owed; bal = 0; pending = 0; closed = true; payoffDate = e.date; }
        else { bal -= half; row.payment += half; }
      } else if (e.kind === "balance") {
        const delta = e.amount - bal;
        row.adjust += delta;
        bal = e.amount;
        row.events.push(`Bank balance ${fmtAmt(e.amount)} (adjustment ${delta >= 0 ? "+" : "−"}${fmtAmt(Math.abs(delta))})`);
        if (bal === 0) { notes.push(`${e.date}: the bank balance was entered as zero, so the loan is taken as closed that day.`); pending = 0; closed = true; payoffDate = e.date; }
        dirty = true;
      }
      points.push([e.date, bal]);
    };

    // 2. events between the previous EMI date and this one
    for (const e of period) if (e.kind !== "rate" && e.date < due) apply(e, false);
    if (!closed) {
      // 3. the EMI
      bal += pending; pending = 0;
      if (!biweekly) {
        let pay = Math.min(emi, bal);
        if (bal - pay < 100) pay = bal;           // a remainder under 1 unit goes into this EMI
        bal -= pay; row.payment += pay;
        if (bal === 0) { closed = true; payoffDate = due; }
      }
      points.push([due, bal]);
      // 4. events on the EMI date itself
      for (const e of period) if (e.kind !== "rate" && e.date === due) apply(e, true);
    }
    row.principal = row.payment - row.interest;
    row.closing = bal;
    if (closed) row.date = payoffDate;
    rows.push(row);
    if (!closed && (dirty || biweekly) && !bwActive(dueOf(k + 1))) {
      const rem = remainingMonths(bal, rate, emi);
      if (rem !== Infinity) termEnd = k + rem;
    }
  }
  // one-off events that never got a month because the loan closed first
  const after = inst.slice(i).filter((e) => !e.recurring);
  if (after.length) notes.push(`${after.length} event(s) dated after the loan is paid off were ignored.`);
  if (totalExcess > 0) notes.push(`Prepayments were more than the amount owed by ${fmtAmt(totalExcess)}: that excess should come back to you.`);
  return { rows, emi0, warnings, notes, points, closed, payoffDate, excess: totalExcess, raised, totals: totalsOf(rows), firstEmi, anchor };
}

const KIND_NAME = { prepay: "A prepayment", bw: "A biweekly payment", balance: "A bank balance", rate: "A rate change" };

export function totalsOf(rows) {
  const t = { interest: 0, payment: 0, principal: 0, prepay: 0, adjust: 0, charges: 0, excess: 0, months: rows.length };
  for (const r of rows) { t.interest += r.interest; t.payment += r.payment; t.principal += r.principal; t.prepay += r.prepay; t.adjust += r.adjust; t.charges += r.charges; t.excess += r.excess; }
  t.cash = t.payment + t.prepay + t.charges;
  return t;
}

/** Principal outstanding at the end of a date (after everything dated that day). */
export function balanceOn(sim, date, start) {
  if (start && date < start) return null;
  let b = sim.points[0][1];
  for (const [d, v] of sim.points) { if (d <= date) b = v; else break; }
  return b;
}

/** FY (April-March) totals, by the date of each EMI month. */
export function fySummary(rows) {
  const map = new Map();
  for (const r of rows) {
    const fy = fyOf(r.date);
    if (!map.has(fy)) map.set(fy, { fy, label: fyLabel(fy), interest: 0, principal: 0, prepay: 0, payment: 0, charges: 0, adjust: 0, months: 0, closing: 0 });
    const f = map.get(fy);
    f.interest += r.interest; f.principal += r.principal; f.prepay += r.prepay; f.payment += r.payment; f.charges += r.charges; f.adjust += r.adjust; f.months += 1; f.closing = r.closing;
  }
  return [...map.values()].sort((a, b) => a.fy - b.fy);
}

/** Baseline: the same loan and rate changes, with no prepayments and no balance matches. */
export const baselineEvents = (events) => events.filter((e) => e.type === "rate");

/** Everything the results screen needs. today: "YYYY-MM-DD" (passed in, so results are repeatable). */
export function compute(L, events, today) {
  const plan = simulate(L, events);
  const base = simulate(L, baselineEvents(events));
  const fy = fySummary(plan.rows);
  const t = plan.totals;
  const paidRows = today ? plan.rows.filter((r) => r.date <= today) : [];
  const nextRow = today ? plan.rows.find((r) => r.date > today) : null;
  return {
    plan, base, fy,
    emi0: plan.emi0,
    emiExact: emiExactPaise(L.principal, L.rateE4, L.tenure),
    interestSaved: base.totals.interest - t.interest,
    monthsSaved: base.rows.length - plan.rows.length,
    payoff: plan.payoffDate, basePayoff: base.payoffDate,
    today: today ? {
      date: today,
      balance: today < L.start ? L.principal : balanceOn(plan, today),
      interestPaid: paidRows.reduce((a, r) => a + r.interest, 0),
      principalPaid: paidRows.reduce((a, r) => a + r.principal + r.prepay, 0),
      monthsLeft: plan.rows.filter((r) => r.date > today).length,
      emi: nextRow ? nextRow.emi : 0,
      rateE4: nextRow ? nextRow.rateE4 : plan.rows[plan.rows.length - 1].rateE4,
    } : null,
  };
}

/**
 * Check against the bank: computed balance at the end of `date` (all events included, so after
 * "adjust to match" the difference is zero) and the difference from what the bank says.
 */
export function checkBalance(L, events, date, bankBalance) {
  if (!isDate(date)) throw new LoanError("Enter the date of the bank's balance.");
  if (date < L.start) throw new LoanError("That date is before the loan started.");
  const sim = simulate(L, events);
  const computed = balanceOn(sim, date);
  const matched = events.some((e) => e.type === "balance" && e.date === date);
  return { date, computed, bank: bankBalance, difference: bankBalance - computed, matched };
}

/** The balancing event that makes future projections start from the bank's figure. */
export const matchEvent = (date, bankBalance) => ({ type: "balance", date, amount: bankBalance });

// ---------------- refinance / balance transfer ----------------
/**
 * opts: {date, rateE4, tenure (months, null = keep the months left), processing, other, foreclosureE4, rollIn}
 * Compares staying with the old loan against moving the outstanding to a new loan, from the first
 * EMI date on or after `date`. Done twice: with the planned future prepayments, and without them.
 */
export function refinance(L, events, opts) {
  if (!isDate(opts.date)) throw new LoanError("Enter the date you would switch.");
  if (!Number.isInteger(opts.rateE4) || opts.rateE4 < 0 || opts.rateE4 > 500000) throw new LoanError("The new rate must be between 0% and 50%.");
  if (opts.tenure !== null && opts.tenure !== undefined && (!Number.isInteger(opts.tenure) || opts.tenure < 1 || opts.tenure > MAX_MONTHS)) throw new LoanError("The new tenure must be between 1 month and 50 years.");
  for (const k of ["processing", "other"]) if (opts[k] < 0) throw new LoanError("Costs can't be negative.");
  if (opts.foreclosureE4 < 0 || opts.foreclosureE4 > 100000) throw new LoanError("The foreclosure charge must be between 0% and 10%.");
  const without = (evs, T) => evs.filter((e) => !(isPrepayType(e.type) && e.date > T)).map((e) => (isPrepayType(e.type) && e.type !== "prepay" && (!e.to || e.to > T) ? { ...e, to: T } : e));
  const keepSim = simulate(L, without(events, opts.date));
  const sw = keepSim.rows.find((r) => r.date >= opts.date && r.closing > 0 && r.date === addMonths(keepSim.firstEmi, r.k - 1, keepSim.anchor));
  if (!sw) throw new LoanError("The loan is paid off before that date, so there is nothing to move.");
  const keepLeft = keepSim.rows.filter((r) => r.k > sw.k).length;
  const out = { requested: opts.date, keepLeft, scenarios: [] };
  for (const withPrepay of [true, false]) {
    const oldSim = simulate(L, withPrepay ? events : without(events, opts.date));
    const swRow = oldSim.rows.find((r) => r.k === sw.k);
    if (!swRow || swRow.closing <= 0) { out.scenarios.push({ withPrepay, closedBefore: true }); continue; }
    const T = swRow.date, B = swRow.closing;
    const foreclosure = percentOf(B, opts.foreclosureE4 || 0);
    const costs = (opts.processing || 0) + (opts.other || 0) + foreclosure;
    const N = opts.tenure || keepLeft || 1;
    const NL = { start: T, principal: B + (opts.rollIn ? costs : 0), rateE4: opts.rateE4, tenure: N, firstEmi: addMonths(oldSim.firstEmi, sw.k, oldSim.anchor), anchorDay: oldSim.anchor, rounding: L.rounding || "up", emiOverride: null, chargeE4: 0 };
    let newEvents = [];
    if (withPrepay) {
      const horizon = addMonths(T, MAX_MONTHS + 12);
      for (const x of expandEvents(events.filter((e) => isPrepayType(e.type)), horizon)) {
        if (x.date <= T) continue;
        if (x.kind === "prepay") newEvents.push({ type: "prepay", date: x.date, amount: x.amount, mode: x.mode });
      }
      for (const e of events.filter((e) => e.type === "biweekly" && (!e.to || e.to > T))) {
        let d = e.date; while (d <= T) d = addDays(d, 14);
        if (!e.to || d <= e.to) newEvents.push({ type: "biweekly", date: d, to: e.to || null });
      }
    }
    const newSim = simulate(NL, newEvents);
    const oldRows = oldSim.rows.filter((r) => r.k > sw.k);
    const upfront = opts.rollIn ? 0 : costs;
    const months = Math.max(oldRows.length, newSim.rows.length);
    let cumOld = 0, cumNew = 0, intOld = 0, intNew = 0, breakEven = null;
    const series = [{ m: 0, date: T, oldBal: B, newBal: NL.principal, savings: B - (upfront + NL.principal) }];
    for (let m = 1; m <= months; m++) {
      const o = oldRows[m - 1], n = newSim.rows[m - 1];
      if (o) { cumOld += o.payment + o.prepay + o.charges; intOld += o.interest; }
      if (n) { cumNew += n.payment + n.prepay + n.charges; intNew += n.interest; }
      const oldBal = o ? o.closing : 0, newBal = n ? n.closing : 0;
      const savings = cumOld + oldBal - (upfront + cumNew + newBal);
      const date = (o && o.date) || (n && n.date);
      series.push({ m, date, oldBal, newBal, savings, intOld, intNew });
      if (breakEven === null && savings > 0) breakEven = { month: m, date };
    }
    const last = series[series.length - 1];
    out.scenarios.push({
      withPrepay, date: T, balance: B, costs: { processing: opts.processing || 0, other: opts.other || 0, foreclosure, total: costs }, rollIn: !!opts.rollIn,
      old: { emi: oldRows.length ? oldRows[0].emi : 0, rateE4: oldRows.length ? oldRows[0].rateE4 : swRow.rateE4, interest: intOld, months: oldRows.length, payoff: oldSim.payoffDate, cash: cumOld },
      new: { emi: newSim.emi0, rateE4: opts.rateE4, principal: NL.principal, tenure: N, interest: intNew, months: newSim.rows.length, payoff: newSim.payoffDate, cash: cumNew + upfront, upfront },
      emiChange: newSim.emi0 - (oldRows.length ? oldRows[0].emi : 0),
      interestSaved: intOld - intNew,
      netSaving: last.savings,
      breakEven, series, newSim,
    });
  }
  return out;
}

// plain formatting used inside notes (the page formats figures itself)
let GROUP = "indian";
export function fmtAmt(p, grouping) {
  const neg = p < 0; p = Math.abs(p);
  const units = Math.floor(p / 100), paise = p % 100;
  const g = (grouping || GROUP) === "western" ? groupWestern : groupIndian;
  return (neg ? "−" : "") + g(String(units)) + "." + pad(paise);
}
export function groupIndian(s) {
  if (s.length <= 3) return s;
  const last = s.slice(-3); let rest = s.slice(0, -3); const parts = [];
  while (rest.length > 2) { parts.unshift(rest.slice(-2)); rest = rest.slice(0, -2); }
  if (rest) parts.unshift(rest);
  return parts.join(",") + "," + last;
}
export const groupWestern = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export function fmtRate(e4) {
  let s = (e4 / 10000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return s + "%";
}
