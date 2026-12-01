# NOTE: v2-1 and v2-7 show machine-specific MCP/skill names and are not committed. v2 demo screenshots against a running dashboard that has the e2e providers/agents (node scripts/e2e-providers.mjs --keep).
# Usage: CHROME=<headless shell> python scripts/shots-v2.py <outdir> <port> <wrong_key> <good_key_for_B>
import sys, os
from playwright.sync_api import sync_playwright
out, port, wrong = sys.argv[1], sys.argv[2], sys.argv[3]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None)
    pg = b.new_context(viewport={'width': 1440, 'height': 900}).new_page()
    pg.goto(f'http://127.0.0.1:{port}/'); pg.evaluate("localStorage.setItem('ccm-cwd','/tmp/ccm-e2e-proj')"); pg.reload()
    pg.wait_for_selector('.cc-node'); pg.wait_for_timeout(600)
    pg.locator('.cc-node.session').first.click(); pg.wait_for_timeout(1800); pg.screenshot(path=f'{out}/v2-1-mindmap-session-provider.png')
    pg.get_by_role('button', name='Providers & agents').click(); pg.wait_for_timeout(700); pg.screenshot(path=f'{out}/v2-2-providers-list.png')
    pg.get_by_role('button', name='+ Add provider').click()
    pg.get_by_placeholder('DeepSeek', exact=True).fill('Kimi'); pg.get_by_placeholder('https://api.deepseek.com/anthropic', exact=True).fill('http://127.0.0.1:7801')
    pg.get_by_placeholder('deepseek-chat', exact=True).fill('kimi-k2'); pg.get_by_placeholder('paste key (stored in macOS Keychain)', exact=True).fill(wrong)
    pg.get_by_role('button', name='Verify').click(); pg.wait_for_timeout(1200); pg.screenshot(path=f'{out}/v2-3-verify-wrong-key.png')
    pg.get_by_role('button', name='Cancel').click()
    pg.get_by_role('button', name='Agents', exact=True).click(); pg.wait_for_timeout(800); pg.screenshot(path=f'{out}/v2-4-agents-list.png')
    pg.get_by_role('button', name='Edit').first.click(); pg.wait_for_timeout(900); pg.screenshot(path=f'{out}/v2-5-agent-edit-provider.png')
    pg.keyboard.press('Escape'); pg.mouse.click(10, 10); pg.wait_for_timeout(300)
    pg.get_by_role('button', name='+ New task').click(); pg.fill('.modal input', '/tmp/ccm-e2e-proj'); pg.wait_for_timeout(700)
    pg.select_option('.modal select', 'parent-a'); pg.fill('.modal textarea', 'Delegate a ping to sub-b'); pg.wait_for_timeout(300); pg.screenshot(path=f'{out}/v2-6-new-task-provider-agent.png')
    pg.keyboard.press('Escape'); pg.mouse.click(10, 10); pg.wait_for_timeout(300)
    pg.set_viewport_size({'width': 1440, 'height': 1250})
    pg.get_by_role('button', name='Providers & agents').click(); pg.get_by_role('button', name='Agents', exact=True).click(); pg.wait_for_timeout(600)
    pg.locator('tr', has_text='only-demo1').get_by_role('button', name='Edit').click(); pg.wait_for_timeout(1200)
    pg.screenshot(path=f'{out}/v2-7-agent-skill-mcp-permissions.png')
    b.close()
