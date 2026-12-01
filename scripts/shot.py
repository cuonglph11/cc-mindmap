import sys
from playwright.sync_api import sync_playwright
out = sys.argv[1]; click = sys.argv[2] if len(sys.argv) > 2 else None
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=__import__('os').environ.get('CHROME') or None); pg = b.new_page(viewport={'width':1440,'height':900}, device_scale_factor=1)
    pg.goto('http://127.0.0.1:7788/'); pg.wait_for_selector('.cc-node'); pg.wait_for_timeout(900)
    if click:
        pg.locator('.cc-node', has_text=click).first.click(); pg.wait_for_timeout(800)
    pg.screenshot(path=out); b.close()
