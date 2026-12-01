# Demo screenshots for v1.1 (collapse, agents, show-done). Usage: CHROME=<headless shell> python shots.py <outdir> <port>
import sys, os
from playwright.sync_api import sync_playwright
out, port = sys.argv[1], sys.argv[2]
url = f'http://127.0.0.1:{port}/'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None)
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    pg = ctx.new_page()
    pg.goto(url); pg.evaluate("localStorage.clear()"); pg.reload()
    pg.wait_for_selector('.cc-node'); pg.wait_for_timeout(900)
    pg.screenshot(path=f'{out}/1-default-done-hidden.png')                 # done hidden (default)
    pg.get_by_label('Show done').check(); pg.wait_for_timeout(700)
    pg.screenshot(path=f'{out}/2-show-done.png')
    pg.get_by_role('button', name='Collapse all').click(); pg.wait_for_timeout(700)
    pg.screenshot(path=f'{out}/3-collapse-all.png')
    pg.get_by_role('button', name='Expand all').click(); pg.wait_for_timeout(400)
    pg.locator('.cc-node.agent', has_text='researcher').first.click(); pg.wait_for_timeout(700)   # collapse one agent
    pg.screenshot(path=f'{out}/4-collapse-one-agent.png')
    pg.reload(); pg.wait_for_selector('.cc-node'); pg.wait_for_timeout(800)   # persists after reload
    pg.screenshot(path=f'{out}/5-persist-after-reload.png')
    pg.get_by_role('button', name='+ New task').click(); pg.fill('.modal input', '/tmp/ccm-demo-a'); pg.wait_for_timeout(700)
    pg.select_option('.modal select', 'researcher'); pg.fill('.modal textarea', 'Summarise this folder'); pg.wait_for_timeout(300)
    pg.screenshot(path=f'{out}/6-new-task-agent-select.png')
    b.close()
