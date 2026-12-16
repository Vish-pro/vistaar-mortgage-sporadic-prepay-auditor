// Home Loan Prepayment Planner: screen logic. DOM is built with K.el / textContent only, so text
// from a file can never run as code in the page.
import K from "./kit.js";
import { compute, checkBalance, matchEvent, refinance, checkEvent, LoanError, fmtRate } from "./core.js";
import {
  CURRENCIES, curOf, TYPE_LABEL, MODE_LABEL, blankLoan, blankRefi, normalizeLoan, normalizeEvent, normalizeEvents, normalizeRefi,
  eventToRaw, newId, importEvents, EVENTS_TEMPLATE, workbookBytes, loanFromXlsx, scheduleCsv, fmtMoney, fmtDate, fmtMonths, toPaise, paiseStr,
} from "./io.js";
import { payoffSvg } from "./chart.js";
import { openStorage, LoanStore } from "./store.js";
import { sampleState, SAMPLE_NAME } from "./sample.js";

const ST = openStorage(window);
const store = new LoanStore(ST.s);
const S = { id: null, name: "", loan: blankLoan(), events: [], refi: blankRefi(), res: null, ref: null, svg: "", tab: "schedule", dirty: false };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const money = (p, opts) => fmtMoney(p, S.loan.currency, opts);
const slug = (s) => (String(s || "loan").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "loan");

// ---------- loans in this browser ----------
function persist() {
  if (!S.dirty) return;
  if (!S.id) S.id = store.newId();
  try { store.put(S.id, { name: S.name || "My home loan", loan: S.loan, events: S.events, refi: S.refi }); }
  catch (e) { K.toast(e.message, "bad"); }
  renderLoanList();
}
function renderLoanList() {
  const sel = K.clear(K.$("#loan-select"));
  const list = store.list();
  if (!S.id || !list.some((l) => l.id === S.id)) sel.append(K.el("option", { value: "", text: (S.name || "New loan") + " (not saved yet)" }));
  for (const l of list) sel.append(K.el("option", { value: l.id, text: l.name }));
  sel.value = S.id && list.some((l) => l.id === S.id) ? S.id : "";
  K.$("#store-hint").textContent = ST.ok ? `${list.length} loan${list.length === 1 ? "" : "s"} saved in this browser` : "Not saved: this browser blocks storage, so download an Excel copy before you close the tab";
}
function load(id, st) {
  S.id = id; S.name = st.name || "My home loan";
  S.loan = { ...blankLoan(), ...st.loan };
  S.events = (st.events || []).map((e) => ({ id: e.id || newId(), type: e.type, date: e.date || "", to: e.to || "", every: e.every || "", amount: e.amount || "", rate: e.rate || "", mode: e.mode || "" }));
  S.refi = { ...blankRefi(), ...(st.refi || {}) };
  S.ref = null; S.dirty = false; S.tab = "schedule";
  if (id) store.setCurrent(id);
  fillForm(); renderEvents(); recompute(); renderLoanList();
  K.clear(K.$("#refi-out")); K.clear(K.$("#check-result")); K.clear(K.$("#import-report"));
  if (S.refi.date && S.refi.rate && S.res) runRefi(false);
}
function changed() { S.dirty = true; persist(); recompute(); if (S.ref) runRefi(false); }

// ---------- loan form ----------
const LF = [["#l-start", "start"], ["#l-amount", "amount"], ["#l-rate", "rate"], ["#l-years", "years"], ["#l-months", "months"], ["#l-first", "firstEmi"], ["#l-rounding", "rounding"], ["#l-emi", "actualEmi"], ["#l-charge", "chargePct"], ["#l-currency", "currency"]];
const RF = [["#r-date", "date"], ["#r-rate", "rate"], ["#r-years", "years"], ["#r-months", "months"], ["#r-processing", "processing"], ["#r-other", "other"], ["#r-foreclosure", "foreclosure"]];
function fillForm() {
  K.$("#l-name").value = S.name;
  for (const [sel, k] of LF) K.$(sel).value = S.loan[k] ?? "";
  for (const [sel, k] of RF) K.$(sel).value = S.refi[k] ?? "";
  K.$("#r-rollin").checked = !!S.refi.rollIn;
  roundingLabels();
}
function roundingLabels() {
  const sym = curOf(S.loan.currency).symbol.trim();
  const o = K.$$("#l-rounding option");
  o[0].textContent = `Round up to ${sym}1 (most banks)`; o[1].textContent = `Round to nearest ${sym}1`; o[2].textContent = `Exact to the ${S.loan.currency === "INR" ? "paisa" : "cent"}`;
}
function readForm() {
  S.name = K.$("#l-name").value.trim().slice(0, 80);
  for (const [sel, k] of LF) S.loan[k] = K.$(sel).value.trim();
  roundingLabels();
}

// ---------- events ----------
const NEEDS = { prepay: ["amount", "mode"], rate: ["rate", "mode"], recurring: ["amount", "every", "to", "mode"], annual: ["amount", "to", "mode"], biweekly: ["to"], balance: ["amount"] };
const HELP = {
  prepay: "A one-off extra payment. Reduce tenure keeps the EMI and ends the loan sooner (saves the most interest). Reduce EMI keeps the end date and lowers the EMI.",
  rate: "A floating-rate reset. Indian banks usually keep the EMI and change the tenure.",
  recurring: "The same extra amount every month, quarter or year from this date, until the end date or until the loan is paid off.",
  annual: "The same lump sum every year on this date (for example a bonus each April), until the end date or payoff.",
  biweekly: "Pay half the EMI every 14 days from this date instead of the monthly EMI: 26 half-EMIs a year, about 13 EMIs instead of 12. Interest is still worked out monthly.",
  balance: "The principal outstanding on your bank statement on this date. The plan is adjusted to match it from that day on.",
};
function eventForm() {
  const t = K.$("#e-type").value;
  K.$$("#events-block [data-for]").forEach((n) => n.classList.toggle("hidden", !NEEDS[t].includes(n.dataset.for)));
  K.$("#e-amount-label").textContent = t === "balance" ? "Bank's outstanding" : t === "recurring" ? "Amount each time" : t === "annual" ? "Amount each year" : "Amount";
  K.$("#e-date-label").textContent = ["recurring", "annual", "biweekly"].includes(t) ? "First date" : "Date";
  const mode = K.clear(K.$("#e-mode"));
  const labels = t === "rate" ? MODE_LABEL.rate : MODE_LABEL.prepay;
  mode.append(K.el("option", { value: "tenure", text: labels.tenure }), K.el("option", { value: "emi", text: labels.emi }));
  K.$("#e-help").textContent = HELP[t];
}
function addEvent() {
  const t = K.$("#e-type").value;
  const raw = { id: newId(), type: t, date: K.$("#e-date").value, to: NEEDS[t].includes("to") ? K.$("#e-to").value : "", every: t === "recurring" ? K.$("#e-every").value : "",
    amount: NEEDS[t].includes("amount") ? K.$("#e-amount").value.trim() : "", rate: t === "rate" ? K.$("#e-rate").value.trim() : "", mode: NEEDS[t].includes("mode") ? K.$("#e-mode").value : "" };
  if (raw.amount) { const p = toPaise(raw.amount); if (p !== null) raw.amount = paiseStr(p); }
  try {
    const e = normalizeEvent(raw);
    if (e.to === "bad") throw new LoanError("The end date isn't a date.");
    checkEvent(e, S.events.length);
  } catch (err) { K.toast(String(err.message).replace(/^Event \d+: /, ""), "bad"); return; }
  if (t === "balance") S.events = S.events.filter((x) => !(x.type === "balance" && x.date === raw.date));
  S.events.push(raw);
  K.$("#e-amount").value = ""; K.$("#e-rate").value = "";
  renderEvents(); changed();
  K.toast(`${TYPE_LABEL[t]} added.`, "ok");
}
function describe(e) {
  const amt = e.amount ? money(toPaise(e.amount) ?? 0) : "";
  if (e.type === "rate") return `${e.rate}% a year`;
  if (e.type === "prepay") return amt;
  if (e.type === "recurring") return `${amt} every ${({ monthly: "month", quarterly: "quarter", yearly: "year" })[e.every] || "month"}` + (e.to ? ` until ${fmtDate(e.to)}` : " until payoff");
  if (e.type === "annual") return `${amt} every year` + (e.to ? ` until ${fmtDate(e.to)}` : " until payoff");
  if (e.type === "biweekly") return "Half EMI every 14 days" + (e.to ? ` until ${fmtDate(e.to)}` : " until payoff");
  if (e.type === "balance") return `${amt} outstanding`;
  return "";
}
function renderEvents() {
  const box = K.clear(K.$("#event-list"));
  if (!S.events.length) { box.append(K.el("div", { class: "empty", text: "No events yet. Add prepayments and rate changes above, import a file, or try the sample." })); return; }
  const list = [...S.events].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  box.append(K.el("p", { class: "label", text: `Events (${list.length})` }), K.table([
    { label: "Date", render: (e) => fmtDate(e.date) },
    { label: "What", render: (e) => TYPE_LABEL[e.type] || e.type },
    { label: "Details", render: (e) => describe(e) },
    { label: "Effect", render: (e) => (e.type === "rate" ? MODE_LABEL.rate[e.mode === "emi" ? "emi" : "tenure"] : ["prepay", "recurring", "annual"].includes(e.type) ? MODE_LABEL.prepay[e.mode === "emi" ? "emi" : "tenure"] : "") },
    { label: "", render: (e) => K.el("div", { class: "ev-actions" }, K.el("button", { type: "button", class: "small ghost", "data-remove": e.id, "aria-label": `Remove ${TYPE_LABEL[e.type]} on ${e.date}`, onclick: () => { S.events = S.events.filter((x) => x.id !== e.id); renderEvents(); changed(); } }, "Remove")) },
  ], list));
}

// ---------- results ----------
function recompute() {
  const err = K.$("#loan-error"), res = K.$("#results"), hint = K.$("#emi-hint");
  let L, E;
  try {
    L = normalizeLoan(S.loan);
    E = normalizeEvents(S.events);
    S.res = compute(L, E, today());
    S.L = L; S.E = E;
  } catch (e) {
    S.res = null;
    if (!(e instanceof LoanError)) console.error(e);
    const empty = !S.loan.start && !S.loan.amount && !S.loan.rate;
    err.textContent = empty ? "" : (e instanceof LoanError ? e.message : "Something went wrong working this out. Check the figures.");
    err.classList.toggle("hidden", empty);
    hint.textContent = empty ? "Fill in the start date, amount, rate and tenure, or try the sample." : "";
    res.classList.add("hidden");
    return;
  }
  err.classList.add("hidden");
  const r = S.res;
  const ex = Number(r.emiExact) / 100;
  hint.textContent = L.emiOverride ? `Using the bank's EMI of ${money(L.emiOverride)}. Worked out from the loan terms it would be ${money(Math.round(ex * 100))} before rounding.`
    : `EMI ${money(r.emi0)} (${money(Math.round(Number(r.emiExact)))} before rounding, ${L.tenure} months, first EMI ${fmtDate(r.plan.firstEmi)}). Pre-EMI and broken-period interest are not included.`;
  res.classList.remove("hidden");
  renderResults();
}

function stat(label, value, sub, cls) {
  return K.el("div", { class: "stat" }, K.el("div", { class: "k", text: label }), K.el("div", { class: "v" + (cls ? " " + cls : ""), text: value }), sub ? K.el("div", { class: "s", text: sub }) : null);
}
function renderResults() {
  const r = S.res, t = r.plan.totals, td = r.today;
  K.$("#r-title").textContent = "Results · " + (S.name || "My home loan");
  K.$("#r-meta").textContent = `${t.months} EMI months · ${S.events.length} event${S.events.length === 1 ? "" : "s"} · as on ${fmtDate(td.date)}`;
  const done = !td || td.balance === 0;
  K.clear(K.$("#stats")).append(
    stat("Outstanding today", money(td.balance), done ? "loan paid off" : `${td.monthsLeft} EMI months left`),
    stat("EMI now", done ? "—" : money(td.emi), done ? "" : `at ${fmtRate(td.rateE4)} a year`),
    stat("Payoff", fmtDate(r.payoff), `no prepayments: ${fmtDate(r.basePayoff)}`, "small"),
    stat("Interest saved", money(r.interestSaved), "vs no prepayments", r.interestSaved > 0 ? "pos" : r.interestSaved < 0 ? "neg" : ""),
    stat("Time saved", fmtMonths(r.monthsSaved), `${r.monthsSaved} EMI months`, r.monthsSaved > 0 ? "pos" : ""),
    stat("Total interest", money(t.interest), `no prepayments: ${money(r.base.totals.interest)}`),
    stat("Interest paid so far", money(td.interestPaid), `principal repaid ${money(td.principalPaid)}`),
    stat("Total prepaid", money(t.prepay), t.charges ? `charges ${money(t.charges)}` : "no prepayment charges"));
  const notes = K.clear(K.$("#notes"));
  const lines = [...r.plan.warnings.map((w) => ({ w: true, text: w })), ...r.plan.notes.map((n) => ({ text: n }))];
  if (r.plan.totals.adjust) lines.push({ text: `Bank balance adjustments add up to ${money(r.plan.totals.adjust, { plus: true })}. The baseline leaves them out.` });
  if (lines.length) notes.append(K.el("p", { class: "label", text: `Warnings and notes (${lines.length})` }), K.el("ul", { class: "warns" }, lines.map((l) => K.el("li", { class: l.w ? "warn" : "", text: l.text }))));
  S.svg = payoffSvg({ plan: r.plan, base: r.base, start: S.L.start, principal: S.L.principal, currency: S.loan.currency, title: (S.name || "Home loan") + " · outstanding balance", today: td.date });
  K.$("#chart").src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(S.svg);
  renderTabs();
}

const TABS = [["schedule", "Schedule"], ["baseline", "No prepayments"], ["fy", "FY summary"]];
function renderTabs() {
  const box = K.clear(K.$("#tabs"));
  const counts = { schedule: S.res.plan.rows.length, baseline: S.res.base.rows.length, fy: S.res.fy.length };
  TABS.forEach(([id, label]) => {
    const b = K.el("button", { type: "button", role: "tab", "data-tab": id, "aria-selected": id === S.tab ? "true" : "false" }, label, K.el("span", { class: "count", text: "(" + counts[id] + ")" }));
    b.addEventListener("click", () => { S.tab = id; renderTabs(); });
    box.append(b);
  });
  renderTable();
}
function moneyCell(p, signed) {
  const cls = "num" + (signed && p < 0 ? " neg" : "");
  return K.el("td", { class: cls, text: p ? money(p, signed ? { plus: true } : undefined) : p === 0 ? "—" : "" });
}
function scheduleTable(rows) {
  const now = S.res.today.date;
  const head = ["#", "Date", "Opening", "Rate", "EMI paid", "Interest", "Principal", "Prepayment", "Closing", "Notes"];
  const thead = K.el("thead", null, K.el("tr", null, head.map((h, i) => K.el("th", { class: i >= 2 && i <= 8 && i !== 3 ? "num" : null, text: h }))));
  const tbody = K.el("tbody");
  for (const r of rows) {
    const note = [r.biweekly ? "Biweekly" : "", ...r.events, r.adjust ? `Adjustment ${money(r.adjust, { plus: true })}` : "", r.excess ? `Excess ${money(r.excess)} to be refunded` : ""].filter(Boolean).join(" · ");
    tbody.append(K.el("tr", { class: [r.date <= now ? "past" : "", r.events.length || r.prepay || r.adjust ? "ev" : ""].join(" ").trim() || null },
      K.el("td", { class: "num", text: String(r.k) }), K.el("td", { class: "mono", text: r.date }),
      moneyCell(r.opening), K.el("td", { class: "mono", text: fmtRate(r.rateE4) }), moneyCell(r.payment), moneyCell(r.interest), moneyCell(r.principal, true), moneyCell(r.prepay), moneyCell(r.closing),
      K.el("td", { class: note.length > 40 ? "wrap" : null, text: note })));
  }
  const t = S.res && rows === S.res.base.rows ? S.res.base.totals : S.res.plan.totals;
  tbody.append(K.el("tr", { class: "total" }, K.el("td", { text: "" }), K.el("td", { text: "Total" }), K.el("td", { text: "" }), K.el("td", { text: "" }),
    moneyCell(t.payment), moneyCell(t.interest), moneyCell(t.principal), moneyCell(t.prepay), K.el("td", { text: "" }), K.el("td", { text: t.charges ? `Charges ${money(t.charges)}` : "" })));
  return K.el("div", { class: "table-wrap" }, K.el("table", null, thead, tbody));
}
function renderTable() {
  const box = K.clear(K.$("#table")), note = K.$("#table-note");
  if (S.tab === "fy") {
    box.append(K.table([
      { label: "FY (Apr–Mar)", render: (f) => f.label }, { label: "Months", num: true, render: (f) => String(f.months) },
      { label: "Interest", num: true, render: (f) => money(f.interest) }, { label: "Principal (EMIs)", num: true, render: (f) => money(f.principal) },
      { label: "Prepayments", num: true, render: (f) => money(f.prepay) }, { label: "Total principal", num: true, render: (f) => money(f.principal + f.prepay) },
      { label: "Closing balance", num: true, render: (f) => money(f.closing) }], S.res.fy));
    note.textContent = "By the date of each EMI month. Figures only, not tax advice: file with the bank's interest certificate. For a self-occupied home under the old regime the interest deduction limit has commonly been ₹2,00,000 a year; check current limits.";
    return;
  }
  const rows = S.tab === "baseline" ? S.res.base.rows : S.res.plan.rows;
  box.append(scheduleTable(rows));
  note.textContent = S.tab === "baseline" ? "The same loan and rate changes with no prepayments and no bank balance adjustments." : "Greyed rows are in the past. Interest each month = opening balance × rate ÷ 12, rounded to the paisa.";
}

// ---------- bank check ----------
function runCheck() {
  const box = K.clear(K.$("#check-result"));
  if (!S.res) { K.toast("Fill in the loan first.", "bad"); return; }
  const date = K.$("#b-date").value, bank = toPaise(K.$("#b-balance").value);
  if (bank === null || bank < 0) { K.toast("Enter the outstanding shown by the bank.", "bad"); return; }
  let c;
  try { c = checkBalance(S.L, S.E, date, bank); } catch (e) { K.toast(e.message, "bad"); return; }
  const diff = c.difference;
  box.append(K.el("div", { class: "check-card" },
    stat("Planner says", money(c.computed), `on ${fmtDate(c.date)}`),
    stat("Bank says", money(c.bank), "principal outstanding"),
    stat("Difference", money(diff, { plus: true }), diff === 0 ? (c.matched ? "matched on this date" : "matches to the paisa") : diff > 0 ? "bank shows more owed" : "bank shows less owed", diff === 0 ? "pos" : "neg")));
  if (diff !== 0 && c.matched) box.append(K.el("p", { class: "hint mt-16", text: "This date already has a bank balance event. Adjusting replaces it with the figure above." }));
  if (diff !== 0) {
    box.append(K.el("p", { class: "hint mt-16", text: "Common reasons: a prepayment or rate change not entered yet, pre-EMI or broken-period interest, a different EMI rounding, or the bank charging interest daily. Adjusting adds a bank balance event on this date, so everything after starts from the bank's figure." }),
      K.el("div", { class: "actions" }, K.el("button", { type: "button", class: "primary arrow", id: "btn-match", onclick: () => {
        const raw = eventToRaw(matchEvent(c.date, c.bank));
        S.events = S.events.filter((x) => !(x.type === "balance" && x.date === c.date)).concat(raw);
        renderEvents(); changed(); runCheck();
        K.toast("Adjusted: the plan now starts from the bank's figure on " + fmtDate(c.date) + ".", "ok");
      } }, "Adjust to match")));
  }
}

// ---------- refinance ----------
function readRefi() { for (const [sel, k] of RF) S.refi[k] = K.$(sel).value.trim(); S.refi.rollIn = K.$("#r-rollin").checked; }
function runRefi(loud) {
  const out = K.clear(K.$("#refi-out"));
  readRefi();
  if (!S.res) { if (loud) K.toast("Fill in the loan first.", "bad"); return; }
  let ref;
  try { ref = refinance(S.L, S.E, normalizeRefi(S.refi)); } catch (e) { S.ref = null; if (loud) K.toast(e.message, "bad"); out.append(K.el("p", { class: "note bad", text: e.message })); return; }
  S.ref = ref;
  out.append(K.el("div", { class: "refi" }, ref.scenarios.map((s) => refiPanel(s))));
  out.append(K.el("p", { class: "hint mt-16", text: `Kept tenure for the new loan = ${ref.keepLeft} months, what is left on the old loan without future prepayments. Future rate changes apply to the old loan only.` }));
}
function refiPanel(s) {
  const title = s.withPrepay ? "With your planned prepayments" : "Without future prepayments";
  if (s.closedBefore) return K.el("div", { class: "panel" }, K.el("h3", { text: title }), K.el("p", { class: "hint", text: "The loan is paid off before the switch date in this case." }));
  const good = s.netSaving > 0;
  const rows = [
    ["Outstanding on " + fmtDate(s.date), money(s.balance), money(s.new.principal)],
    ["Rate", fmtRate(s.old.rateE4), fmtRate(s.new.rateE4)],
    ["EMI", money(s.old.emi), money(s.new.emi)],
    ["Months left", String(s.old.months), String(s.new.months)],
    ["Payoff", fmtDate(s.old.payoff), fmtDate(s.new.payoff)],
    ["Remaining interest", money(s.old.interest), money(s.new.interest)],
    ["Switching costs", "—", money(s.costs.total) + (s.rollIn ? " (in the loan)" : " (upfront)")],
    ["Total paid from the switch", money(s.old.cash), money(s.new.cash)],
  ];
  return K.el("div", { class: "panel", "data-scenario": s.withPrepay ? "with" : "without" },
    K.el("h3", { text: title }),
    K.el("p", { class: "verdict " + (good ? "pos" : "neg"), text: good ? `Switching saves ${money(s.netSaving)} after costs.` : `Switching costs ${money(-s.netSaving)} more than staying.` }),
    K.el("p", { class: "hint", text: `EMI change ${money(s.emiChange, { plus: true })} a month. Interest saved ${money(s.interestSaved)} before costs of ${money(s.costs.total)}. ` + (s.breakEven ? `Break-even in month ${s.breakEven.month} (${fmtDate(s.breakEven.date)}).` : "No break-even: the costs are never recovered.") }),
    K.table([{ label: "", render: (r) => r[0] }, { label: "Stay", num: true, render: (r) => r[1] }, { label: "Switch", num: true, render: (r) => r[2] }], rows));
}

// ---------- files ----------
function download(bytes, name, type) { K.download(new Blob([bytes], { type }), name); }
async function openXlsx(files) {
  const f = files && files[0]; if (!f) return;
  try {
    if (!/\.xlsx$/i.test(f.name)) throw new LoanError("Pick a loan's Excel file (.xlsx).");
    if (f.size > 10 * 1024 * 1024) throw new LoanError("That file is larger than 10 MB.");
    const st = await loanFromXlsx(new Uint8Array(await f.arrayBuffer()), f.name);
    const same = store.list().find((l) => l.name.toLowerCase() === st.name.toLowerCase());
    const id = same ? same.id : store.newId();
    store.put(id, st);
    load(id, st);
    K.toast(same ? `Replaced ${st.name} with the file's version.` : `Opened ${st.name}.`, "ok");
  } catch (e) { K.toast(e.message || String(e), "bad"); }
  openDrop.reset();
}
async function onImport(files) {
  const f = files && files[0]; if (!f) return;
  const rep = K.clear(K.$("#import-report"));
  try {
    const { events, errors } = await importEvents(f.name, new Uint8Array(await f.arrayBuffer()));
    events.forEach((e) => S.events.push(eventToRaw(e)));
    rep.append(K.el("p", { class: "hint", text: `${events.length} event(s) added from ${f.name}.` + (errors.length ? ` ${errors.length} row(s) skipped:` : "") }));
    if (errors.length) rep.append(K.el("ul", { class: "warns" }, errors.slice(0, 20).map((x) => K.el("li", { class: "warn", text: `Row ${x.row}: ${x.message}` }))));
    renderEvents(); if (events.length) changed();
  } catch (e) { rep.append(K.el("p", { class: "note bad", text: `${f.name}: ${e.message || e}` })); }
  evDrop.reset();
}

// ---------- wiring ----------
const sel = K.$("#l-currency");
for (const [code, c] of Object.entries(CURRENCIES)) sel.append(K.el("option", { value: code, text: `${code} · ${c.name}` }));
K.$("#l-name").addEventListener("input", () => { readForm(); S.dirty = true; persist(); K.$("#r-title").textContent = "Results · " + (S.name || "My home loan"); });
for (const [s] of LF) K.$(s).addEventListener("change", () => { readForm(); changed(); });
K.$("#e-type").addEventListener("change", eventForm);
K.$("#btn-add-event").addEventListener("click", addEvent);
K.$("#btn-check").addEventListener("click", runCheck);
K.$("#btn-refi").addEventListener("click", () => { runRefi(true); if (S.ref) { S.dirty = true; persist(); } });
K.$("#loan-select").addEventListener("change", (ev) => { const id = ev.target.value; const st = id && store.get(id); if (st) load(id, st); });
K.$("#btn-new").addEventListener("click", () => {
  const n = store.list().length + 1;
  load(null, { name: `Loan ${n}`, loan: blankLoan(), events: [], refi: blankRefi() });
  K.$("#l-start").focus();
});
K.$("#btn-sample").addEventListener("click", () => {
  const have = store.list().find((l) => l.name === SAMPLE_NAME);
  const id = have ? have.id : store.newId();
  const st = sampleState();
  store.put(id, st);
  load(id, st);
  runRefi(false);
  K.toast("Sample loaded and saved in this browser as its own loan. Change anything; delete it when done.", "ok");
  K.$("#results").scrollIntoView({ behavior: "smooth", block: "start" });
});
let armed = null;
K.$("#btn-delete").addEventListener("click", (ev) => {
  const b = ev.currentTarget;
  if (!S.id) { load(null, { name: "My home loan", loan: blankLoan(), events: [], refi: blankRefi() }); return; }
  if (armed !== S.id) { armed = S.id; b.textContent = "Tap again to delete"; setTimeout(() => { armed = null; b.textContent = "Delete this loan"; }, 4000); return; }
  armed = null; b.textContent = "Delete this loan";
  const name = S.name; store.remove(S.id);
  const next = store.list()[0];
  if (next) load(next.id, store.get(next.id)); else load(null, { name: "My home loan", loan: blankLoan(), events: [], refi: blankRefi() });
  K.toast(`Deleted ${name} from this browser.`, "ok");
});
const openDrop = K.dropzone(K.$("#drop-open"), openXlsx);
const evDrop = K.dropzone(K.$("#drop-events"), onImport);
K.$("#btn-template").addEventListener("click", () => download("﻿" + EVENTS_TEMPLATE, "loan-events-template.csv", "text/csv;charset=utf-8"));
K.$("#btn-xlsx").addEventListener("click", () => {
  if (S.refi.date && S.refi.rate && !S.ref) runRefi(false);
  download(workbookBytes({ name: S.name, loan: S.loan, events: S.events, refi: S.refi }, S.res, S.ref), `${slug(S.name)}-loan-plan.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  K.toast("Excel file saved to your downloads. Open it here again any time.", "ok");
});
K.$("#btn-csv").addEventListener("click", () => { if (S.res) download(scheduleCsv(S.res.plan.rows), `${slug(S.name)}-schedule.csv`, "text/csv;charset=utf-8"); });
K.$("#btn-svg").addEventListener("click", () => { if (S.svg) download(S.svg, `${slug(S.name)}-payoff-chart.svg`, "image/svg+xml"); });

// start: the loan you had open last time, or an empty one
eventForm();
{
  const cur = store.current() || (store.list()[0] && store.list()[0].id);
  const st = cur && store.get(cur);
  if (st) load(cur, st); else load(null, { name: "My home loan", loan: blankLoan(), events: [], refi: blankRefi() });
  if (!ST.ok) K.toast("This browser is blocking storage (private mode?). Loans last until you close the tab, so download an Excel copy.", "bad");
}
