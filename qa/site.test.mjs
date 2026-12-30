// End-to-end: the real page against the real relay (wrangler dev, local) and a stand-in for Torn. Made-up keys and players.
// Clicked through like a leader and a member would. Run from the repo: node qa/site.test.mjs
import pw from '/opt/npm-tools/node_modules/playwright/index.js'; const { chromium } = pw;
import { spawn, execFileSync } from 'child_process'; import http from 'http'; import fs from 'fs'; import path from 'path'; import url from 'url';
const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..'), W = path.join(ROOT, 'worker');
const TORN = 8871, RELAY = 8872, SITE = 8873, R = `http://127.0.0.1:${RELAY}`, S = `http://127.0.0.1:${SITE}`;
execFileSync('node', [path.join(ROOT, 'site-src/build.mjs'), R, 'qa/_site.html'], { cwd: ROOT });
const html = fs.readFileSync(path.join(ROOT, 'qa/_site.html'));
const PLAYERS = { OWNERKEY00000001: [1631210, 'Darkfire'], LEADERKEY0000002: [21955, 'Charger'], RANDOMKEY0000004: [999, 'Stranger'], OLEKEY0000000005: [2222222, 'Olly'] };
const torn = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'), k = u.searchParams.get('key'), m = u.pathname.match(/^\/user\/(\d+)?\/?$/); r.setHeader('content-type', 'application/json');
  if (!PLAYERS[k]) return r.end(JSON.stringify({ error: { code: 2, error: 'Incorrect key' } }));
  if (m && m[1]) { const e = Object.values(PLAYERS).find(p => p[0] === +m[1]); return r.end(JSON.stringify(e ? { player_id: e[0], name: e[1] } : { error: { code: 6, error: 'Incorrect ID' } })) }
  const [id, name] = PLAYERS[k]; r.end(JSON.stringify({ player_id: id, name })) }).listen(TORN);
const site = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html) }).listen(SITE);
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++ };
const env = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
fs.rmSync(path.join(W, '.wrangler', 'state'), { recursive: true, force: true });
const relay = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(RELAY), '--ip', '127.0.0.1', '--var', `TORN_API:http://127.0.0.1:${TORN}`, '--var', `ALLOWED_ORIGINS:${S}`, '--show-interactive-dev-session=false'], { cwd: W, env, stdio: 'ignore', detached: true });
await new Promise((res, rej) => { const t = Date.now(); const iv = setInterval(async () => { try { if ((await fetch(R + '/terms')).ok) { clearInterval(iv); res() } } catch (e) { } if (Date.now() - t > 60000) { clearInterval(iv); rej(new Error('relay did not start')) } }, 500) });
const br = await chromium.launch();
async function page(w = 1300) { const ctx = await br.newContext({ viewport: { width: w, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.route('**/*', r => { const u = r.request().url(); return u.startsWith(S) || u.startsWith(R) ? r.continue() : r.abort() });
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load resource/.test(m.text())) p.errs.push(m.text()) }); return p }
const txt = (p, s) => p.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : '' }, s);
const vis = (p, s) => p.evaluate(s => { const e = document.querySelector(s); return !!(e && e.offsetParent) }, s);
const rows = p => p.evaluate(() => [...document.querySelectorAll('#lnT tr[data-ln]')].map(r => r.innerText.replace(/\s+/g, ' ').trim()));
const layout = p => p.evaluate(() => { const clip = (e, b) => { let x = { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, q = e.parentElement; while (q && q !== document.body) { const cs = getComputedStyle(q); if (/(auto|scroll|hidden)/.test(cs.overflowY + cs.overflowX)) { const r = q.getBoundingClientRect(); x = { left: Math.max(x.left, r.left), right: Math.min(x.right, r.right), top: Math.max(x.top, r.top), bottom: Math.min(x.bottom, r.bottom) } } q = q.parentElement } return x };
  const L = [...document.body.querySelectorAll('*')].filter(e => e.offsetParent && !(e.closest('details:not([open])') && !e.closest('summary')) && !e.closest('#toast') && !e.closest('header') && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(e => { const r = document.createRange(); r.selectNodeContents(e); return { e, b: clip(e, r.getBoundingClientRect()) } }).filter(x => x.b.right - x.b.left > 1 && x.b.bottom - x.b.top > 1);
  const o = []; for (let i = 0; i < L.length; i++)for (let j = i + 1; j < L.length; j++) { const a = L[i], c = L[j]; if (a.e.contains(c.e) || c.e.contains(a.e)) continue; const ox = Math.min(a.b.right, c.b.right) - Math.max(a.b.left, c.b.left), oy = Math.min(a.b.bottom, c.b.bottom) - Math.max(a.b.top, c.b.top); if (ox > 2 && oy > 2) o.push(a.e.textContent.trim().slice(0, 22) + ' / ' + c.e.textContent.trim().slice(0, 22)) }
  const t = document.querySelector('#lnT'), tb = t && t.offsetParent ? t.closest('.scroll').scrollWidth - t.closest('.scroll').clientWidth : 0;
  const hw = document.querySelector('header').scrollWidth - document.querySelector('header').clientWidth;
  return { sw: document.documentElement.scrollWidth, w: innerWidth, o: o.slice(0, 5), tb, hw } });
const openLoan = async p => { if (!/Testmember/.test(await txt(p, '#lnDetail h2'))) { await p.click('#lnT tr[data-ln]'); await p.waitForTimeout(400) } };
const signIn = async (p, key) => { await p.goto(S + '/#manage'); await p.waitForTimeout(400); await p.fill('#keyF input[name=key]', key); await p.click('#keyF button.pri'); await p.waitForTimeout(1200) };
try {
  // public page
  let P = await page(); await P.goto(S + '/'); await P.waitForTimeout(1200);
  ok(/How it works/.test(await txt(P, '#hiw')) && /Put 20% down/.test(await txt(P, '#hiw')) && /26 payments in all/.test(await txt(P, '#hiw')), 'public page: How it works with the real terms (20% down, 26 payments)');
  ok(/Example: a \$1\.7b piece\. You put \$340m down, then pay \$55\.6m a week for 26 weeks, \$85\.7m in interest/.test(await txt(P, '#hiw')), 'How it works example: $340m down, $55.6m a week, $85.7m interest');
  ok(/Leaving 39th The gear stays in the armoury\. The leaders decide what happens to the money you've already paid/.test(await txt(P, '#hiw')), 'leaving 39th rule as Evan set it');
  ok(/Pay off any time\. You only pay interest up to the day you pay/.test(await txt(P, '#hiw')), 'paying early rule');
  ok(!(await vis(P, '#lead')) && !(await vis(P, '#signin')) && /Leaders: sign in/.test(await txt(P, '#msg')), 'public page shows no loan data, only a leader sign-in link');
  // sign-in errors
  await signIn(P, 'RANDOMKEY0000004'); ok(/Stranger is not on the 39th loans leader list/.test(await txt(P, '#keyErr')) && !(await vis(P, '#lead')), 'non-leader key: told by name, kept out');
  await signIn(P, 'WRONGKEY00000009'); ok(/Torn said: Incorrect key/.test(await txt(P, '#keyErr')), 'wrong key: Torn\'s message shown');
  ok(await P.evaluate(() => !localStorage.getItem('loans39_key')), 'a refused key is not kept in the browser');
  // owner signs in, funds the program, adds a loan
  await signIn(P, 'OWNERKEY00000001'); ok(await vis(P, '#lead') && /Signed in as Darkfire/.test(await txt(P, '#status')), 'Darkfire signs in');
  ok(/Darkfire owner/.test(await txt(P, '#ldrList')) && /Charger/.test(await txt(P, '#ldrList')) && await vis(P, '#ldrF'), 'leader list shown; Darkfire can add leaders');
  await P.fill('#lnFundF input[name=amt]', '12b'); await P.fill('#lnFundF input[name=note]', 'Initial program funding'); await P.click('#lnFundF button.pri'); await P.waitForTimeout(800);
  ok(await P.textContent('#lnFund') === '$12.0b', 'program fund 12b');
  await P.fill('#lnNewF input[name=member]', 'Testmember'); await P.fill('#lnNewF input[name=tornId]', '1234567'); await P.fill('#lnNewF input[name=gear]', 'Marauder Body (orange)'); await P.fill('#lnNewF input[name=cost]', '30b'); await P.waitForTimeout(200);
  ok(/overcommit by \$12\.0b/.test(await txt(P, '#lnWarn')), 'a 30b loan warns it would overcommit by 12b');
  await P.fill('#lnNewF input[name=cost]', '1.7b'); await P.waitForTimeout(200); await P.click('#lnNewF button.pri'); await P.waitForTimeout(1000);
  ok((await rows(P)).some(r => /Testmember.*Marauder Body.*\$1\.70b.*\$1\.36b.*ON TRACK/.test(r)), 'loan added: 1.7b, 1.36b owed, on track');
  const link = await P.textContent('#lnLink'); ok(link.startsWith(S + '/#') && link.length > S.length + 20, 'private link shown in the loan detail');
  await P.click('#lnCopyLink'); await P.waitForTimeout(300); ok(await P.evaluate(() => navigator.clipboard.readText()) === link && /Copied Testmember's private link/.test(await txt(P, '#toastT')), 'Copy link copies it');
  // Charger logs a payment from another browser
  const C = await page(); await signIn(C, 'LEADERKEY0000002'); ok(/Signed in as Charger/.test(await txt(C, '#status')) && !(await vis(C, '#ldrF')) && /Only Darkfire can add or remove leaders/.test(await txt(C, '[data-pid="ln-leaders"]')), 'Charger signs in; can\'t change the leader list');
  await C.click('#lnT tr[data-ln]'); await C.waitForTimeout(400); await C.fill('#lnPayF input[name=note]', 'week 1'); await C.click('#lnPayF button.pri'); await C.waitForTimeout(1000);
  ok(/Charger/.test(await txt(C, '#lnDetail')) && /week 1/.test(await txt(C, '#lnDetail')), 'Charger logs a weekly payment');
  await P.reload(); await P.waitForTimeout(1500); ok((await rows(P)).some(r => /\$1\.30b/.test(r)) && /logged \$55\.6m from Testmember/.test(await txt(P, '#logL')) && /Charger/.test(await txt(P, '#logL')), 'Darkfire sees it: owed $1.30b, activity says Charger logged $55.6m');
  // the member's private page
  const M = await page(390); await M.goto(link); await M.waitForTimeout(1500);
  ok(/How it works/.test(await txt(M, '#hiw')) && /Testmember · Marauder Body \(orange\)/.test(await txt(M, '#mem')), 'member page: How it works on top, then their loan');
  const mt = await txt(M, '#mem'); ok(/STILL OWED TODAY \$1\.30b/.test(mt) && /PAID SO FAR \$55\.6m/.test(mt) && /WEEKLY PAYMENT \$55\.6m/.test(mt), 'member sees owed $1.30b, paid $55.6m, weekly $55.6m');
  ok(!/week 1/.test(mt) && !/Charger/.test(mt) && !/Darkfire/.test(mt), 'member page doesn\'t show leader notes or names');
  ok(/PAY IT ALL OFF TODAY \$1\.30b/.test(mt), 'payoff today shown');
  ok(!(await vis(M, '#lead')) && !(await vis(M, '#signin')), 'member page has no leader tools');
  const lm = await layout(M); ok(lm.sw <= lm.w && !lm.o.length && lm.hw <= 1, `member page at 390px: no sideways scroll, no overlaps ${lm.o.join(' | ')}`);
  // bad link
  const X = await page(); await X.goto(S + '/#AAAAAAAAAAAAAAAAAAAAAAAA'); await X.waitForTimeout(1200); ok(/not valid anymore/.test(await txt(X, '#mem')), 'a made-up link says it isn\'t valid');
  // new link: old one dies
  await openLoan(P); await P.click('#lnNewLink'); await P.waitForTimeout(1000); const link2 = await P.textContent('#lnLink');
  ok(link2 !== link, 'New link makes a different link'); await M.goto(link); await M.reload(); await M.waitForTimeout(1200); ok(/not valid anymore/.test(await txt(M, '#mem')), 'old link stops working');
  await M.goto(link2); await M.reload(); await M.waitForTimeout(1200); ok(/Testmember/.test(await txt(M, '#mem')), 'new link works');
  // edit, close with refund, member sees it, reopen
  await P.click('#lnDetail details summary'); await P.fill('#lnEditF input[name=gear]', 'Marauder Helmet (orange)'); await P.click('#lnEditF button.pri'); await P.waitForTimeout(900);
  ok((await rows(P)).some(r => /Marauder Helmet/.test(r)), 'Edit the loan: gear renamed');
  await P.click('#lnDetail details:nth-of-type(2) summary'); await P.fill('#lnCloseF input[name=refund]', '200m'); await P.fill('#lnCloseF input[name=note]', 'Left 39th'); await P.click('#lnCloseF button.pri'); await P.waitForTimeout(900);
  await P.click('#lnSeg button[data-f="closed"]'); await P.waitForTimeout(300); ok((await rows(P)).some(r => /Testmember.*CLOSED/.test(r)), 'closed loan moves to the Closed filter');
  ok(/Gear back in the armoury/.test(await txt(P, '#lnMeterKey')) && /Refund/.test(await txt(P, '#lnL')), 'meter shows gear back in the armoury; ledger shows the refund');
  await M.reload(); await M.waitForTimeout(1200); ok(/This loan was closed on .* You get back \$200,000,000\./.test(await txt(M, '#mem')) && !/Left 39th/.test(await txt(M, '#mem')), 'member sees it closed and the refund, not the leaders\' note');
  await openLoan(P); await P.click('#lnReopen'); await P.waitForTimeout(900); await P.click('#lnSeg button[data-f="active"]'); await P.waitForTimeout(300);
  ok((await rows(P)).some(r => /Testmember.*ON TRACK/.test(r)), 'reopened');
  // remove a payment and undo
  await openLoan(P); await P.click('#lnDetail [data-lnpay]'); await P.waitForTimeout(900); ok((await rows(P)).some(r => /\$1\.36b/.test(r)), 'remove the payment: back to 1.36b owed');
  await P.click('#toastU'); await P.waitForTimeout(900); ok((await rows(P)).some(r => /\$1\.30b/.test(r)), 'Undo puts it back');
  // delete and undo
  await P.click('#lnDel'); await P.waitForTimeout(900); ok(!(await rows(P)).length, 'delete the loan');
  await P.click('#toastU'); await P.waitForTimeout(1200); ok((await rows(P)).length === 1 && (await rows(P))[0].includes('$1.30b'), 'Undo brings it back with its payment');
  // terms change shows in How it works for everyone
  await P.fill('#lnSetF input[name=howToPay]', 'Send it to Charger in Torn'); await P.click('#lnSetF button.pri'); await P.waitForTimeout(900);
  await M.reload(); await M.waitForTimeout(1200); ok(/How to pay Send it to Charger in Torn/.test(await txt(M, '#hiw')), 'How to pay text from the terms shows on the member page');
  // leader list: add Olly by ID, Olly signs in, remove, locked out
  await P.fill('#ldrF input[name=id]', '2222222'); await P.click('#ldrF button.pri'); await P.waitForTimeout(1000); ok(/Olly/.test(await txt(P, '#ldrList')), 'Darkfire adds player 2222222: shows as Olly');
  const O = await page(); await signIn(O, 'OLEKEY0000000005'); ok(/Signed in as Olly/.test(await txt(O, '#status')), 'Olly can sign in');
  await P.click('#ldrList [data-ldel="2222222"]'); await P.waitForTimeout(900); await O.reload(); await O.waitForTimeout(1500); ok(/not on the 39th loans leader list/.test(await txt(O, '#keyErr')) && !(await vis(O, '#lead')), 'removed: Olly is signed out and kept out');
  // How it works can be folded by leaders
  await P.click('#hiwFold'); await P.waitForTimeout(200); ok(!(await vis(P, '#hiwBody')), 'leaders can hide How it works'); await P.reload(); await P.waitForTimeout(1500); ok(!(await vis(P, '#hiwBody')), 'and it stays hidden after reload'); await P.click('#hiwFold');
  // sign out
  await C.click('#signOut'); await C.waitForTimeout(400); ok(await vis(C, '#signin') && await C.evaluate(() => !localStorage.getItem('loans39_key')), 'Sign out forgets the key');
  // layout: leader view at three widths with a loan open, public and member pages
  await openLoan(P);
  for (const w of [390, 760, 1300]) { await P.setViewportSize({ width: w, height: 900 }); await P.waitForTimeout(400); const c = await layout(P); if (c.o.length) await P.locator('[data-pid="ln-detail"]').screenshot({ path: `/home/claude/shots/ov${w}.png` }); ok(c.sw <= c.w && !c.o.length && c.tb <= 1 && c.hw <= 1, `leader view ${w}px: no sideways scroll (${c.sw}), loan book fits (${c.tb}), header fits (${c.hw}), no overlaps ${c.o.join(' | ')}`) }
  for (const w of [390, 1300]) { await X.setViewportSize({ width: w, height: 900 }); await X.goto(S + '/'); await X.waitForTimeout(800); const c = await layout(X); ok(c.sw <= c.w && !c.o.length && c.hw <= 1, `public page ${w}px: fits, no overlaps ${c.o.join(' | ')}`) }
  // screenshots for a look
  await P.setViewportSize({ width: 1300, height: 900 }); await P.evaluate(() => scrollTo(0, 0)); await P.waitForTimeout(800); await P.screenshot({ path: '/home/claude/shots/w1.png' });
  await M.setViewportSize({ width: 1300, height: 900 }); await M.reload(); await M.waitForTimeout(1500); await M.screenshot({ path: '/home/claude/shots/w2.png', fullPage: true });
  await M.setViewportSize({ width: 390, height: 900 }); await M.waitForTimeout(500); await M.screenshot({ path: '/home/claude/shots/w3.png', fullPage: true });
  ok([P, C, M, X, O].every(p => !p.errs.length), 'no page errors ' + [P, C, M, X, O].flatMap(p => p.errs).join(' | '));
} catch (e) { console.log('ERROR', e); fails++ } finally { await br.close(); try { process.kill(-relay.pid, 'SIGINT') } catch (e) { } torn.close(); site.close(); fs.rmSync(path.join(ROOT, 'qa/_site.html'), { force: true }) }
console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); setTimeout(() => process.exit(fails ? 1 : 0), 1500);
