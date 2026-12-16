"""Browser tests for the web app (web/), at desktop and phone width.

Serves web/ as plain static files, the way it will be hosted. Checks that the page never
contacts any other address and logs no errors. Skips when Playwright's Chromium isn't installed.
"""
from __future__ import annotations

import functools
import http.server
import os
import re
import threading
import zipfile
from pathlib import Path

import pytest

pw = pytest.importorskip("playwright.sync_api")
from playwright.sync_api import expect  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
SHOTS = Path(os.environ.get("VISTAAR_SHOTS", "ui-shots")) / "web"
VIEWPORTS = {"desktop": {"width": 1366, "height": 860}, "phone": {"width": 390, "height": 844}}
SHEETS = ["Summary", "Loan", "Events", "Schedule", "Baseline schedule", "FY summary", "Refinance", "How to edit"]


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


@pytest.fixture(scope="module")
def site():
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Quiet, directory=str(WEB)))
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


@pytest.fixture(scope="module")
def browser():
    with pw.sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except Exception as exc:  # browser not installed
            pytest.skip(f"Chromium not available: {exc}")
        yield b
        b.close()


def open_page(browser, site, vp, ctx=None):
    ctx = ctx or browser.new_context(viewport=VIEWPORTS[vp], accept_downloads=True)
    page = ctx.new_page()
    page.errors, page.outside, page.dialogs = [], [], []
    page.on("console", lambda m: m.type == "error" and page.errors.append(m.text))
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("request", lambda r: (not r.url.startswith(site) and not r.url.startswith(("blob:", "data:"))) and page.outside.append(r.url))
    page.on("dialog", lambda d: (page.dialogs.append(d.message), d.dismiss()))
    page.goto(site + "/index.html")
    expect(page.locator("#loan-select option").first).to_be_attached()
    return ctx, page


def no_overflow(page) -> bool:
    return page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


def clean(page):
    assert page.errors == [], page.errors
    assert page.outside == [], page.outside
    assert page.dialogs == [], page.dialogs


def save(dl, tmp_path) -> Path:
    path = tmp_path / dl.value.suggested_filename
    dl.value.save_as(path)
    return path


@pytest.mark.parametrize("vp", list(VIEWPORTS))
def test_sample_to_results_and_downloads(site, browser, vp, tmp_path):
    ctx, page = open_page(browser, site, vp)
    expect(page.locator("#event-list .empty")).to_be_visible()
    expect(page.locator("#results")).to_be_hidden()
    footer = page.locator("footer a")
    assert "Vistaar.space" in footer.text_content() and footer.get_attribute("href") == "https://vistaar.space"
    page.click("#btn-sample")
    expect(page.locator("#results")).to_be_visible()
    expect(page.locator("#stats .stat")).to_have_count(8)
    expect(page.locator("#stats")).to_contain_text("₹20,36,120.84")         # interest saved vs no prepayments
    expect(page.locator("#emi-hint")).to_contain_text("₹39,053.00")          # 45 L at 8.5% for 20 years, rounded up
    expect(page.locator("#event-list tbody tr")).to_have_count(8)
    expect(page.locator("#tabs button")).to_have_count(3)
    assert page.evaluate("document.querySelector('#chart').naturalWidth") > 0
    expect(page.locator("#refi-out [data-scenario]")).to_have_count(2)
    page.click('#tabs button[data-tab="fy"]')
    expect(page.locator("#table")).to_contain_text("2019-20")
    page.click('#tabs button[data-tab="schedule"]')
    with page.expect_download() as dl:
        page.click("#btn-xlsx")
    path = save(dl, tmp_path)
    assert path.name == "sample-45-lakh-home-loan-loan-plan.xlsx"
    with zipfile.ZipFile(path) as z:
        wb = z.read("xl/workbook.xml").decode()
        for s in SHEETS:
            assert f'name="{s}"' in wb, s
    with page.expect_download() as dl2:
        page.click("#btn-csv")
    csv = save(dl2, tmp_path)
    assert csv.name == "sample-45-lakh-home-loan-schedule.csv"
    assert csv.read_text(encoding="utf-8-sig").startswith("Month,Date,FY,Opening balance")
    with page.expect_download() as dl3:
        page.click("#btn-svg")
    svg = save(dl3, tmp_path).read_text(encoding="utf-8")
    assert svg.startswith("<svg") and "<script" not in svg.lower()
    assert no_overflow(page), "page is wider than the screen"
    SHOTS.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(SHOTS / f"results-{vp}.png"), full_page=True)
    clean(page)
    ctx.close()


def test_typed_loan_events_bank_match_refinance_and_reload(site, browser):
    ctx, page = open_page(browser, site, "desktop")
    page.fill("#l-name", "Flat in Kadri")
    for sel, v in {"#l-start": "2024-01-15", "#l-amount": "1,00,000", "#l-rate": "12", "#l-years": "0", "#l-months": "3"}.items():
        page.fill(sel, v)
        page.locator(sel).dispatch_event("change")
    page.select_option("#l-rounding", "paise")
    expect(page.locator("#emi-hint")).to_contain_text("₹34,002.21")
    expect(page.locator("#results")).to_be_visible()
    # a prepayment and a rate change through the form
    page.select_option("#e-type", "prepay")
    page.fill("#e-date", "2024-02-15")
    page.fill("#e-amount", "40,000")
    page.click("#btn-add-event")
    expect(page.locator("#event-list tbody tr")).to_have_count(1)
    expect(page.locator("#stats")).to_contain_text("₹736.66")               # interest saved, worked by hand
    page.select_option("#e-type", "rate")
    expect(page.locator("#e-amount")).to_be_hidden()
    page.fill("#e-date", "2024-03-01")
    page.fill("#e-rate", "12")
    page.click("#btn-add-event")
    expect(page.locator("#event-list tbody tr")).to_have_count(2)
    # check against the bank and adjust
    page.fill("#b-date", "2024-02-20")
    page.fill("#b-balance", "27,000")
    page.click("#btn-check")
    expect(page.locator("#check-result")).to_contain_text("₹26,997.79")       # after the Feb EMI and the ₹40,000 prepayment
    expect(page.locator("#check-result")).to_contain_text("+₹2.21")
    page.click("#btn-match")
    expect(page.locator("#event-list")).to_contain_text("Bank balance")
    expect(page.locator("#check-result .stat").nth(2)).to_contain_text("₹0.00")
    # refinance
    page.fill("#r-date", "2024-02-15")
    page.fill("#r-rate", "6")
    page.fill("#r-processing", "400")
    page.click("#btn-refi")
    expect(page.locator("#refi-out [data-scenario]")).to_have_count(2)
    # everything is still there after a reload
    page.reload()
    expect(page.locator("#l-name")).to_have_value("Flat in Kadri")
    expect(page.locator("#event-list tbody tr")).to_have_count(3)
    expect(page.locator("#r-rate")).to_have_value("6")
    expect(page.locator("#results")).to_be_visible()
    clean(page)
    ctx.close()


def test_excel_round_trip_between_browsers(site, browser, tmp_path):
    ctx, page = open_page(browser, site, "desktop")
    page.click("#btn-sample")
    expect(page.locator("#results")).to_be_visible()
    with page.expect_download() as dl:
        page.click("#btn-xlsx")
    path = save(dl, tmp_path)
    ctx.close()
    ctx2, page2 = open_page(browser, site, "phone")            # a fresh browser with nothing saved
    expect(page2.locator("#event-list .empty")).to_be_visible()
    page2.set_input_files("#f-open", str(path))
    expect(page2.locator("#l-name")).to_have_value("Sample: ₹45 lakh home loan")
    expect(page2.locator("#event-list tbody tr")).to_have_count(8)
    expect(page2.locator("#stats")).to_contain_text("₹20,36,120.84")
    assert no_overflow(page2), "page is wider than the screen"
    SHOTS.mkdir(parents=True, exist_ok=True)
    page2.screenshot(path=str(SHOTS / "opened-phone.png"), full_page=True)
    clean(page2)
    ctx2.close()


def test_phone_width_has_no_sideways_scroll(site, browser):
    ctx, page = open_page(browser, site, "phone")
    assert no_overflow(page), "empty page is wider than the screen"
    page.click("#btn-sample")
    expect(page.locator("#refi-out [data-scenario]")).to_have_count(2)
    for tab in ["schedule", "baseline", "fy"]:
        page.click(f'#tabs button[data-tab="{tab}"]')
        assert no_overflow(page), f"{tab}: page is wider than the screen"
    page.fill("#b-date", "2024-03-31")
    page.fill("#b-balance", "38,00,000")
    page.click("#btn-check")
    expect(page.locator("#btn-match")).to_be_visible()
    assert no_overflow(page), "page is wider than the screen"
    clean(page)
    ctx.close()


def test_imported_text_is_never_run_as_code(site, browser, tmp_path):
    ctx, page = open_page(browser, site, "desktop")
    page.click("#btn-sample")
    evil = tmp_path / "evil.csv"
    evil.write_text('date,type,amount\n2024-02-01,"<img src=x onerror=alert(1)>",5\n2027-02-01,prepayment,"<script>alert(2)</script>"\n2027-03-01,prepayment,1000\n', encoding="utf-8")
    page.set_input_files("#f-events", str(evil))
    expect(page.locator("#import-report")).to_contain_text('Row 2: unknown type "<img src=x onerror=alert(1)>"')
    expect(page.locator("#import-report")).to_contain_text("Row 3: the amount isn't a number")
    expect(page.locator("#event-list tbody tr")).to_have_count(9)
    assert page.evaluate("document.querySelectorAll('img[src=x], script:not([src])').length") == 0
    page.fill("#l-name", '<img src=y onerror=alert(3)>')
    expect(page.locator("#r-title")).to_contain_text("<img src=y onerror=alert(3)>")
    assert page.evaluate("document.querySelectorAll('img[src=y]').length") == 0
    clean(page)
    ctx.close()
