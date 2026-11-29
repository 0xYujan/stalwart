const { chromium } = require('playwright');
const OUT = process.argv[2];
(async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server'] });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('https://webmail.example.test/signup/');
  await page.screenshot({ path: `${OUT}/1-signup.png`, fullPage: true });
  async function signup(name, id, user, pass) {
    await page.goto('https://webmail.example.test/signup/');
    await page.fill('#fullName', name); await page.fill('#collegeId', id);
    await page.fill('#username', user); await page.fill('#password', pass); await page.fill('#confirm', pass);
    await page.click('button[type=submit]');
    await page.waitForLoadState();
    console.log('signup', user, '->', (await page.innerText('h1')), '|', (await page.innerText('.card')).split('\n').slice(1, 2).join(' '));
  }
  await signup('Alice Test', 'STU-1', 'alice', 'Sunny-River-42');
  await page.screenshot({ path: `${OUT}/1b-signup-done.png`, fullPage: true });
  await signup('Bob Test', 'STU-2', 'bob', 'Green-Table-77');
  await signup('Mallory', 'STU-1', 'mallory', 'Sunny-River-42');

  async function login(user, pass) {
    await page.goto('https://webmail.example.test/');
    await page.fill('#rcmloginuser', user);
    await page.fill('#rcmloginpwd', pass);
    await page.click('#rcmloginsubmit');
    await page.waitForSelector('#messagelist', { state: 'attached', timeout: 20000 }); await page.waitForTimeout(1500); const err = await page.$$eval('.toast, #messagestack div', e => e.map(x => x.innerText).join(' | ')); if (err) console.log('notice:', err); if (await page.$('#rcmloginuser')) throw new Error('login failed: ' + err);
  }
  async function logout() {
    await page.goto('https://webmail.example.test/?_task=logout&_token=' + await page.evaluate(() => rcmail.env.request_token));
  }

  await login('alice@example.test', 'Sunny-River-42');
  console.log('alice logged in');
  await page.goto('https://webmail.example.test/?_task=mail&_action=compose');
  await page.waitForSelector('#compose-subject');
  await page.fill('#compose_to input, .recipient-input input', 'bob@example.test');
  await page.fill('#compose-subject', 'Hello from Alice');
  await page.fill('#composebody', 'This was sent through the college webmail.');
  await page.screenshot({ path: `${OUT}/2-compose.png` });
  await page.click('.formbuttons button.send, button.btn.send');
  await page.waitForURL(/_task=mail(?!.*compose)/, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2000);
  console.log('sent');
  await logout();

  await login('bob@example.test', 'Green-Table-77');
  await page.waitForTimeout(1500);
  const rows = await page.$$eval('#messagelist tbody tr', r => r.map(x => x.innerText.replace(/\s+/g, ' ').trim()));
  console.log('bob inbox:', JSON.stringify(rows));
  await page.screenshot({ path: `${OUT}/3-bob-inbox.png` });
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
