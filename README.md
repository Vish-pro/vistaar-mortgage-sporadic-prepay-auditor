# Home Loan Prepayment Planner

A month-by-month planner for a home loan that has **already been running for years**:

- prepayments on their **real dates**, past and future: one-off, recurring (monthly, quarterly, yearly), a lump sum every year (a bonus each April), or **biweekly** half-EMIs,
- **floating rate changes**, keeping the EMI (what Indian banks usually do) or keeping the tenure,
- each prepayment either **reduces the tenure** or **reduces the EMI**,
- a **check against your bank statement**, with one click to adjust the plan to the bank's figure,
- a **balance transfer / refinance comparison**: EMI change, remaining interest, net saving after costs and the break-even month, with and without your planned prepayments,
- the schedule, a no-prepayment baseline, FY-wise (April–March) interest and principal, as **Excel**, **CSV** and an **SVG chart**.

Indian home loans first (₹, lakh/crore grouping, EMI rounded up to the rupee, FY April–March), but the currency is a setting, so it works for any monthly reducing-balance loan.

It is a single web page. Everything is worked out in your browser: no account, no server, nothing uploaded.

Built by [Vistaar.space](https://vistaar.space).

---

## Part 1: For everyone (no coding needed)

### Open it

Open the page in Chrome, Edge, Firefox or Safari, on a computer or a phone. Click **Try the sample** first to see a ₹45 lakh loan from 2019 with rate changes and prepayments.

### Enter your loan (block 03)

From the sanction letter or the bank's loan account page:

1. **Start (disbursal) date**, **loan amount**, **interest rate at start**, **tenure** in years and months.
2. **First EMI date**: leave empty if it was one month after disbursal. EMIs then fall on the same day each month (the last day in shorter months).
3. **EMI rounding**: most banks round the EMI **up to the next rupee** (the default). If your bank's EMI differs from what the page shows, type the bank's figure in **Bank's actual EMI**.
4. **Prepayment charges**: floating-rate home loans in India usually have none, so it is 0 by default.

### Add prepayments and rate changes (block 04)

Pick **What**, the date and the amount (or the new rate), and click **Add**. Add the past ones too: that is how the page knows where your loan really stands.

- **Prepayment (one-off)** and **Recurring prepayment**: choose **Reduce tenure** (keep the EMI, finish sooner, saves the most interest) or **Reduce EMI** (same end date, lower EMI).
- **Lump sum every year**: for a yearly bonus, until a year you choose or until the loan is paid off.
- **Rate change**: choose **Keep EMI, change tenure** (what Indian banks normally do) or **Keep tenure, change EMI**.
- **Biweekly**: half the EMI every 14 days instead of the monthly EMI. That is 26 half-EMIs a year, about 13 EMIs instead of 12.
- **Bank balance on a date**: the outstanding shown on your statement.

Got a list already? **Import past events** takes a CSV, JSON or Excel file with columns `date, type, amount, rate, mode, to, every`. Click **Download a template CSV** for an example. Rows that can't be read are listed with their row number and skipped; the rest are added.

### Match your bank balance (block 05)

Enter the date and the **principal outstanding** from your bank statement and click **Check**. The page shows its own figure for that date and the difference. Click **Adjust to match** and the plan takes the bank's figure from that day on, so everything after it starts from the real number. Common reasons for a difference: a prepayment or rate change you haven't entered, pre-EMI or broken-period interest, a different EMI rounding, or a bank that charges interest daily.

### Read the results (block 06)

- **Outstanding today**, **EMI now**, **payoff date**, **interest saved** and **time saved** against the same loan with no prepayments, total interest, interest paid so far.
- A **chart** of the outstanding balance, with and without prepayments.
- Tabs: the **schedule** month by month (date, opening, rate, EMI, interest, principal, prepayment, closing, notes), the **no-prepayment** schedule, and an **FY summary** (April to March) of interest and principal. The FY figures are for reference: file your return with the bank's interest certificate. For a self-occupied home under the old regime, the interest deduction limit has commonly been ₹2,00,000 a year; check current limits.

### Compare a balance transfer (block 07)

Enter the date you would switch, the new rate, the new tenure (leave empty to keep the months left), the processing fee, legal and valuation costs, any foreclosure charge on the old loan, and whether the costs are added to the new loan or paid upfront. Click **Compare**. You get two side-by-side comparisons, **with your planned prepayments** and **without future prepayments**: EMI change, months left, remaining interest on each loan, the **net saving after costs**, and the **break-even month**.

### Download

- **Download Excel**: Summary, Loan, Events, Schedule, Baseline schedule, FY summary, Refinance. This file is also your loan: open it on any device with **Open a loan's Excel file** (you can edit the Loan and Events sheets in Excel first).
- **Schedule CSV** and **Chart SVG**.

### Your data

Loans are saved in this browser only (several at once; pick one under **Your loans**). Nothing leaves your device: the page blocks every network connection. Clearing the browser's data deletes them, so keep an Excel copy. In a private window they last only until you close it.

### What it does not do

- Pre-EMI and broken-period interest before the first EMI month.
- Daily-balance interest (the page uses monthly reducing balance, as most Indian home loans do).
- Insurance or other charges bundled into the loan, and tax.

**A planning aid, not financial or tax advice.** Your bank's statement is the final word.

---

## Part 2: For coders

### Get the code

```bash
git clone <this repository>
cd vistaar-mortgage-sporadic-prepay-auditor
```

### Run it locally

Plain static files. Serve the `web/` folder:

```bash
python -m http.server -d web 8000
# open http://localhost:8000
```

ES modules don't load from `file://`, so open it through a server. To host it, copy `web/` (without `web/tests/`) to any static host.

### Tests

```bash
# loan arithmetic, imports, Excel / CSV round trips, the chart (Node 18+, no installs)
node --test web/tests/*.test.mjs

# browser tests at desktop (1366 px) and phone (390 px) width
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m pytest -q tests/web
```

The Node tests use hand-checked fixtures (worked separately with Python `Decimal`, half up to the paisa): the EMI formula (₹10,00,000 at 9% for 240 months = ₹8,997.2559… → ₹8,997.26), a 3-month loan line by line, principal adding back to the loan, zero rate, each event type, both prepayment modes, both rate-change modes, same-day ordering, negative amortisation and the 50-year cap, bank balance matching, a refinance break-even worked by hand, FY split, CSV / JSON import with bad rows, the Excel round trip, CSV formula defusing, and an SVG with no script.

The browser tests serve `web/` statically and check: sample → results → Excel, CSV and SVG downloads; a loan typed in with events added through the form; bank balance check and match; refinance comparison; reload keeps everything; Excel opened in a fresh browser; no sideways scrolling at phone width; no request leaving the site; no console errors; and that text from files is shown as text and never run. They skip themselves if Chromium is not installed. Screenshots go to `ui-shots/web/` (set `VISTAAR_SHOTS` to change it).

### CI

`.github/workflows/ci.yml`:

- **linux** (every push to `main` and every pull request): Node tests, then the Playwright browser tests; screenshots are uploaded as an artifact.
- **web-bundle** (only on **Run workflow**): uploads `web/` as a ready-to-host artifact.

### Layout

```
web/
  index.html            the page (strict CSP: connect-src 'none', no outside scripts or fonts)
  favicon.svg
  css/kit.css           shared Vistaar look
  css/app.css           this app's layout (and a print view)
  js/core.js            the loan arithmetic: pure, deterministic functions (money in integer paise)
  js/io.js              form input -> core input, event import (CSV/JSON/Excel), Excel and CSV output, formatting
  js/chart.js           the payoff chart as a standalone SVG string
  js/store.js           several loans in localStorage
  js/sample.js          the built-in sample loan
  js/app.js             screen logic
  js/xlsx.js            dependency-free .xlsx writer and reader
  js/tables.js          CSV reading, dates and amounts
  js/kit.js             DOM helpers (textContent only, never innerHTML)
  samples/              example past-events files (CSV and JSON)
  tests/*.test.mjs      node:test suites
tests/web/test_web_ui.py  Playwright browser tests
```

### The rules the arithmetic follows

- **Money** is whole paise (integers). Rates are held as percent × 10,000 (8.5% → 85000), so up to 4 decimals.
- **Interest** each EMI month = opening balance × annual rate ÷ 12, **rounded half up to the paisa once a month**. The opening balance is the outstanding right after the previous EMI date. Products that could pass 2^53 switch to BigInt.
- **EMI** = P·r·(1+r)^n ÷ ((1+r)^n − 1), computed as an exact BigInt fraction (`P·R·aⁿ / (D·(aⁿ − Dⁿ))` with D = 12,000,000 and a = D + R), then rounded **up to ₹1** (default), to the nearest ₹1, or to the nearest paisa.
- **Last EMI**: if less than ₹1 (100 paise) would be left after an EMI, it goes into that EMI.
- **When an event counts**: in the EMI month ending on the first EMI date on or after the event's date. **On one date** the order is: rate change → EMI → prepayments → bank balance.
- **Rate change**: applies to that whole EMI month's interest. *Keep EMI*: the tenure moves. *Keep tenure*: EMI re-worked over the months left. **Negative amortisation**: if the EMI no longer covers the interest, or the loan would pass 50 years, the EMI is raised to finish by the last projected end date, with a warning. A loan whose own EMI can't repay it within 50 years (600 EMIs) is refused with an error.
- **Prepayment**: cuts the outstanding on its own date, so it saves interest from the next EMI month. *Reduce EMI*: the EMI is re-worked over the months left. Prepayment charges = % of the amount, rounded half up, paid on top.
- **Closing with a payment**: between EMI dates the amount owed is the outstanding + that month's interest; a payment at or above it closes the loan that day, and the excess is reported as a refund. Later events are ignored with a note; events before the start date too.
- **Biweekly**: half the EMI (rounded half up to the paisa) every 14 days on real calendar dates (leap years and 28–31-day months just follow the calendar); the monthly EMI isn't paid on EMI dates inside the biweekly range. Interest is still monthly on the opening balance.
- **Bank balance event**: sets the outstanding to the given figure at the end of that date; the difference is shown as an adjustment.
- **Baseline**: the same loan and rate changes, without prepayments and without bank balance adjustments.
- **Refinance**: switch on the first regular EMI date on or after the chosen date; the new loan starts there with its first EMI one month later, at a fixed new rate (future rate changes stay with the old loan; bank balance events after the switch belong to the old loan). Tenure left empty = months left on the old loan without future prepayments. Net saving = cash paid on the old loan from the switch − (upfront costs + cash paid on the new loan). Break-even = first month where (paid so far + still owed) is lower on the new loan, costs included.
- Pre-EMI and broken-period interest are not modelled (v1).
- Text from files is only ever put on the page with `textContent`. CSV and Excel cells that start with `=`, `+`, `-` or `@` (and aren't numbers) get a leading apostrophe so a spreadsheet never runs them. The chart is SVG with presentation attributes only (no script, styles or links), shown through an `<img>`.
