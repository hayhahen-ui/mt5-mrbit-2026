"""Run against a disposable D1 and Cockpit on loopback. No requests to external sites."""
import os

from playwright.sync_api import expect, sync_playwright

URL = "http://127.0.0.1:4222"
WORKER = "http://127.0.0.1:8787"
STATUS = 'section[aria-label="Đồng bộ Cockpit"] [role=status]'
ERRORS = []


def setup(context, prefix, snapshots, candles):
    def local_only(route):
        if route.request.url.startswith((URL + "/", WORKER + "/")):
            route.continue_()
        else:
            route.abort()

    context.route("**/*", local_only)
    page = context.new_page()
    # Seed only a new, isolated browser context before mounting the real production build.
    page.route(URL + "/blank.html", lambda r: r.fulfill(content_type="text/html", body="<title>seed</title>"))
    page.goto(URL + "/blank.html")
    page.evaluate("""async ([prefix, ns, nm]) => {
      const snaps = Array.from({length: ns}, (_, i) => ({
        at: 1700000000000 + i, backupId: prefix + i, prices: {EURUSD: 1},
        heat: {}, sentiment: {}, newsHigh: 0, newsTop: []
      }));
      localStorage.setItem('nexuspilot-forex-journal-v1', JSON.stringify(snaps));
      localStorage.setItem('nexuspilot-account-v1', JSON.stringify({ startBalance: prefix === 'A' ? 5000 : 1000 }));
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('nexuspilot-v1', 4);
        request.onupgradeneeded = () => {
          const log = request.result.createObjectStore('m5ShadowLog', {keyPath: ['candleT','symbol']});
          log.createIndex('due', 'due');
          for (let i = 1; i <= nm; i++) {
            log.put({v: 1, candleT: i * 300000, closedAt: (i + 1) * 300000,
              symbol: 'EURUSD', observedAt: (i + 1) * 300000, markR15: 1, markR30: 1});
          }
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = reject;
      });
    }""", [prefix, snapshots, candles])
    return page


def ready(page):
    expect(page.locator(STATUS)).to_contain_text("Đã đồng bộ", timeout=65000)


def open_cockpit(page):
    page.set_default_timeout(16000)
    page.on("dialog", lambda dialog: dialog.accept())
    page.on("pageerror", lambda error: ERRORS.append(str(error)))
    page.goto(URL)
    # In the public-build variant VITE_SYNC_KEY is absent. Enter a local test key in RAM.
    if os.getenv("TEST_MANUAL_UNLOCK"):
        page.get_by_label("Khóa đồng bộ").fill(os.environ["LOCAL_TEST_KEY"])
        page.get_by_role("button", name="Kết nối", exact=True).click()
    ready(page)


def check(page):
    return page.evaluate("""async () => {
      const db = await new Promise(resolve => {
        const r = indexedDB.open('nexuspilot-v1');
        r.onsuccess = () => resolve(r.result);
      });
      const counts = await Promise.all(['m5ShadowLog','syncOutbox'].map(n => new Promise(resolve => {
        const r = db.transaction(n).objectStore(n).count();
        r.onsuccess = () => resolve(r.result);
      })));
      db.close();
      return [JSON.parse(localStorage.getItem('nexuspilot-forex-journal-v1')).length,
        ...counts, JSON.parse(localStorage.getItem('nexuspilot-account-v1')).startBalance];
    }""")


def manual(page):
    with page.expect_response(lambda r: "/v1/changes?" in r.url):
        page.get_by_role("button", name="Đồng bộ ngay").click()
    ready(page)


def migrate(page):
    page.get_by_role("button", name="Gộp dữ liệu cũ lên D1").click()
    expect(page.get_by_text("Đã gộp dữ liệu cũ", exact=True)).to_be_visible(timeout=65000)
    ready(page)


def scenario(browser):
    ca = browser.new_context(viewport={"width": 1520, "height": 950})
    cb = browser.new_context(viewport={"width": 1380, "height": 880})
    a = setup(ca, "A", 284, 2636)
    b = setup(cb, "B", 12, 0)
    open_cockpit(a)
    migrate(a)
    assert check(a) == [284, 2636, 0, 5000], check(a)
    open_cockpit(b)
    assert check(b) == [296, 2636, 0, 5000], check(b)
    migrate(b)
    manual(a)
    assert check(a) == check(b) == [296, 2636, 0, 5000], (check(a), check(b))
    print("after merge A and B", check(a), check(b), flush=True)
    ca.set_offline(True)
    a.get_by_role("button", name="$10K", exact=True).click()
    expect(a.locator(STATUS)).to_contain_text("1 bản chờ")
    assert check(a) == [296, 2636, 1, 10000]
    print("A offline", check(a), flush=True)
    a.close()
    ca.set_offline(False)
    a = ca.new_page()
    open_cockpit(a)
    manual(b)
    assert check(a) == check(b) == [296, 2636, 0, 10000], (check(a), check(b))
    expect(b.get_by_text("đang: $10,000.00", exact=True)).to_be_visible()
    print("A reopened, B refreshed", check(a), check(b), flush=True)
    expect(b.get_by_role("button", name="BẤM TEST TELEGRAM")).to_be_visible()
    assert not ERRORS, ERRORS
    print("PASS", browser.version)


if __name__ == "__main__":
    with sync_playwright() as play:
        chrome = play.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), headless=True,
                                      args=["--disable-dev-shm-usage", "--no-proxy-server", "--disable-gpu"])
        try:
            scenario(chrome)
        finally:
            chrome.close()
