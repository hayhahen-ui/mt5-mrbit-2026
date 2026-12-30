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
    # Enter a local test key in RAM on each page load.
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
      const journal = await new Promise((resolve, reject) => {
        const r = db.transaction('kv').objectStore('kv').get('forex-journal');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      db.close();
      if (!Array.isArray(journal) || localStorage.getItem('nexuspilot-forex-journal-v1') !== null)
        throw new Error('Incomplete journal migration to IndexedDB');
      return [journal.length, ...counts, JSON.parse(localStorage.getItem('nexuspilot-account-v1')).startBalance];
    }""")


def manual(page):
    with page.expect_response(lambda r: "/v1/changes?" in r.url):
        page.get_by_role("button", name="Đồng bộ ngay").click()
    ready(page)


def migrate(page):
    page.get_by_role("button", name="Gộp dữ liệu cũ").click()
    expect(page.get_by_text("Đã gộp dữ liệu cũ", exact=True)).to_be_visible(timeout=65000)
    ready(page)


def stage_v5(page, prefix):
    # Simulate a quota-blocked v5 tab. Both devices have a shared kaizen ID and
    # different Neural IDs, and B has a newer outcome than A.
    page.evaluate("""async prefix => {
      const db = await new Promise(resolve => {
        const r = indexedDB.open('nexuspilot-v1');
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(['syncOutbox', 'syncState', 'neural', 'kaizen'], 'readwrite');
      const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
      const id = 'setup-' + prefix;
      const at = '2026-01-01T00:00:00Z';
      const updated_at = prefix === 'A' ? 100 : 101;
      const rows = [
        { kind: 'kaizen', id: 'K-shared', updated_at, data: { id: 'K-shared', ts: 10, factors: [],
          snapshot: {session:'London'}, outcome: prefix === 'A' ? 'SL' : 'TP' } },
        { kind: 'neural', id, updated_at, data: {id, recordedAt: at, assessment: {status:'not_trained'},
          snapshot:{setupId:id, dedupKey:id, asOf:at, features:{ missing:{} }}}}
      ];
      for (const row of rows) {
        tx.objectStore(row.kind).put(row.data);
        tx.objectStore('syncOutbox').put(row);
        tx.objectStore('syncState').put({kind:row.kind, id:row.id, updated_at, rev:0});
      }
      await done;
      db.close();
    }""", prefix)


def archive_state(page):
    return page.evaluate("""async () => {
      const db = await new Promise(resolve => {
        const r = indexedDB.open('nexuspilot-v1');
        r.onsuccess = () => resolve(r.result);
      });
      const read = (store, key) => new Promise(resolve => {
        const r = db.transaction(store).objectStore(store).get(key);
        r.onsuccess = () => resolve(r.result);
      });
      const result = [(await read('kaizen','K-shared')).outcome, (await read('neural','setup-A')).id,
        (await read('neural','setup-B')).id, (await read('syncMeta','lastPack')).rev];
      db.close();
      return result;
    }""")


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
    ca.set_offline(True)
    cb.set_offline(True)
    stage_v5(a, "A")
    stage_v5(b, "B")
    assert check(a)[2] == check(b)[2] == 2
    a.close()
    b.close()
    ca.set_offline(False)
    cb.set_offline(False)
    a, b = ca.new_page(), cb.new_page()
    open_cockpit(a)
    open_cockpit(b)
    manual(a)
    manual(b)
    result = archive_state(a)
    assert result == archive_state(b) and result[:3] == ['TP','setup-A','setup-B'], result
    assert check(a)[2] == check(b)[2] == 0
    expect(a.get_by_text("Gói R2 gần nhất #" + str(result[3]), exact=False)).to_be_visible()
    print("v5 after offline reload, both", result, flush=True)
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
