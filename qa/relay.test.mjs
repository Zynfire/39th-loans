// Relay tests in Cloudflare's real runtime (wrangler dev, local), with a stand-in for Torn's API.
// Made-up keys and players only. Run from the repo: node qa/relay.test.mjs
import { spawn } from 'child_process'; import http from 'http'; import fs from 'fs'; import path from 'path'; import url from 'url';
const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..'), W = path.join(ROOT, 'worker');
const TORN = 8861, RELAY = 8862, ORIGIN = 'http://127.0.0.1:8863', R = `http://127.0.0.1:${RELAY}`;
const PLAYERS = { OWNERKEY00000001: [1631210, 'Darkfire'], LEADERKEY0000002: [21955, 'Charger'], LEADERKEY0000003: [1000524, 'xRun'], RANDOMKEY0000004: [999, 'Stranger'], NEWLEADKEY000005: [3000000, 'Newbie'] };
let tornCalls = 0;
const torn = http.createServer((q, r) => { tornCalls++; const u = new URL(q.url, 'http://x'), k = u.searchParams.get('key'), m = u.pathname.match(/^\/user\/(\d+)?\/?$/);
  r.setHeader('content-type', 'application/json');
  if (!PLAYERS[k]) return r.end(JSON.stringify({ error: { code: 2, error: 'Incorrect key' } }));
  if (m && m[1]) { const e = Object.values(PLAYERS).find(p => p[0] === +m[1]); return r.end(JSON.stringify(e ? { player_id: e[0], name: e[1], level: 50 } : { error: { code: 6, error: 'Incorrect ID' } })); }
  const [id, name] = PLAYERS[k]; r.end(JSON.stringify({ player_id: id, name, level: 50, gender: 'Male', status: {} })); }).listen(TORN);
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++ };
const env = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
function startRelay(fresh) {
  if (fresh) fs.rmSync(path.join(W, '.wrangler', 'state'), { recursive: true, force: true });
  const p = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(RELAY), '--ip', '127.0.0.1', '--var', `TORN_API:http://127.0.0.1:${TORN}`, '--var', `ALLOWED_ORIGINS:${ORIGIN}`, '--show-interactive-dev-session=false'], { cwd: W, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; p.stdout.on('data', d => log += d); p.stderr.on('data', d => log += d); p.log = () => log;
  return new Promise((res, rej) => { const t = Date.now(); const iv = setInterval(async () => { try { const r = await fetch(R + '/terms'); if (r.ok) { clearInterval(iv); res(p) } } catch (e) { } if (Date.now() - t > 60000) { clearInterval(iv); console.log(log); rej(new Error('relay did not start')) } }, 500) });
}
const call = async (method, p, key, body, origin = ORIGIN) => { const r = await fetch(R + p, { method, headers: { ...(key ? { Authorization: 'Torn ' + key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), Origin: origin }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json() } catch (e) { } return { status: r.status, j, h: r.headers } };
const op = (key, body) => call('POST', '/op', key, body);
const O = 'OWNERKEY00000001', C = 'LEADERKEY0000002', X = 'LEADERKEY0000003', S = 'RANDOMKEY0000004', N = 'NEWLEADKEY000005';

let relay = await startRelay(true);
try {
  let r = await call('GET', '/terms');
  ok(r.status === 200 && r.j.downPct === 20 && r.j.weeks === 26 && r.j.rate === 2 && r.j.late === 1 && r.j.faction === '39th', 'public terms: 20% down, 26 weeks, 2%/mo, 1%/wk late');
  ok(r.h.get('access-control-allow-origin') === ORIGIN, 'CORS allows the site');
  r = await call('GET', '/terms', null, null, 'https://evil.example'); ok(!r.h.get('access-control-allow-origin'), 'CORS refuses other sites');
  r = await call('GET', '/book'); ok(r.status === 401, 'no key: 401');
  r = await call('GET', '/book', 'short'); ok(r.status === 401, 'malformed key: 401');
  r = await call('GET', '/book', 'BADKEY0000000009'); ok(r.status === 401 && /Torn said: Incorrect key/.test(r.j.error), 'wrong key: Torn\'s answer passed on: ' + r.j.error);
  r = await call('GET', '/book', S); ok(r.status === 403 && /Stranger is not on the 39th loans leader list/.test(r.j.error), 'non-leader: 403 by name');
  r = await call('GET', '/book', O); ok(r.status === 200 && r.j.me.owner && r.j.me.name === 'Darkfire', 'owner signs in');
  ok(r.j.leaders.map(l => l.name).join() === 'Darkfire,Charger,xRun,Flamer', 'leader list: Darkfire + starting list: ' + r.j.leaders.map(l => l.name).join());
  r = await call('GET', '/book', C); ok(r.status === 200 && !r.j.me.owner && r.j.me.name === 'Charger', 'Charger signs in, not owner');
  const before = tornCalls; await call('GET', '/book', C); await call('GET', '/book', C); ok(tornCalls === before, 'a checked key is remembered (no extra Torn calls)');
  // fund and loans
  r = await op(C, { op: 'addFund', fund: { date: '2026-12-01', amt: 12e9, note: 'Initial program funding' } }); ok(r.status === 200 && r.j.book.fund.length === 1 && r.j.book.fund[0].byName === 'Charger', 'Charger adds 12b to the program, stamped with his name');
  r = await op(C, { op: 'addLoan', loan: { member: 'Testy', tornId: '123', item: 'Marauder Body', cost: 1.7e9, down: 1.7e9, start: '2026-12-01', weeks: 26, model: 'amortized', rate: 2, late: 1 } });
  ok(r.status === 400 && /less than the cost/.test(r.j.error), 'down payment = cost is refused');
  r = await op(C, { op: 'addLoan', loan: { member: '<b>Testy</b>', tornId: '12x3', item: 'Marauder Body', cost: 1.7e9, down: 3.4e8, start: '2026-12-01', weeks: 26, model: 'amortized', rate: 2, late: 1 } });
  ok(r.status === 200 && r.j.id, 'loan added');
  const L1 = r.j.book.loans.find(l => l.id === r.j.id); ok(L1.tornId === '123' && L1.token.length >= 20 && L1.byName === 'Charger' && L1.status === 'open', 'stored cleanly: Torn ID digits only, private link made, written by Charger');
  r = await call('GET', '/m/' + L1.token); ok(r.status === 200 && r.j.loan.member === '<b>Testy</b>' && !('token' in r.j.loan) && !('by' in r.j.loan) && !('byName' in r.j.loan) && r.j.payments.length === 0 && r.j.terms.rate === 2, 'member link: their loan only, no link, no who-wrote-it');
  r = await call('GET', '/m/AAAAAAAAAAAAAAAAAAAAAAAA'); ok(r.status === 404 && /not valid anymore/.test(r.j.error), 'a made-up link: 404');
  r = await call('GET', '/m/..%2Fbook'); ok(r.status === 404, 'a malformed link: 404');
  // payments
  r = await op(X, { op: 'addPay', pay: { loanId: L1.id, date: '2026-12-08', amt: 55603657, note: 'week 1' } }); ok(r.status === 200 && r.j.book.payments[0].byName === 'xRun', 'xRun logs a payment');
  const P1 = r.j.id;
  r = await call('GET', '/m/' + L1.token); ok(r.j.payments.length === 1 && !('note' in r.j.payments[0]) && !('byName' in r.j.payments[0]), 'member sees the payment, without the leader note or name');
  r = await op(C, { op: 'addPay', pay: { loanId: L1.id, date: '2026-12-08', amt: -5 } }); ok(r.status === 400, 'negative payment refused');
  r = await op(C, { op: 'addPay', pay: { loanId: 'nope', date: '2026-12-08', amt: 5 } }); ok(r.status === 404, 'payment on a missing loan refused');
  r = await op(C, { op: 'delPay', id: P1 }); ok(r.status === 200 && r.j.book.payments.length === 0 && r.j.undo.id === P1, 'remove a payment');
  r = await op(C, { op: 'restorePay', pay: r.j.undo }); ok(r.status === 200 && r.j.book.payments.length === 1 && r.j.book.payments[0].byName === 'xRun', 'undo puts it back, still credited to xRun');
  // two leaders at once
  await Promise.all(Array.from({ length: 20 }, (_, i) => op(i % 2 ? C : X, { op: 'addPay', pay: { loanId: L1.id, date: '2026-12-15', amt: 1e6 + i } })));
  r = await call('GET', '/book', O); ok(r.j.payments.length === 21, 'two leaders logging 20 payments at the same moment: all 21 kept: ' + r.j.payments.length);
  // delete and restore a loan with its payments
  r = await op(O, { op: 'delLoan', id: L1.id }); const undo = r.j.undo; ok(r.status === 200 && r.j.book.loans.length === 0 && r.j.book.payments.length === 0 && undo.payments.length === 21, 'delete a loan takes its 21 payments with it');
  ok((await call('GET', '/m/' + L1.token)).status === 404, 'deleted loan\'s member link stops working');
  r = await op(O, { op: 'restoreLoan', ...undo }); ok(r.status === 200 && r.j.book.loans.length === 1 && r.j.book.payments.length === 21, 'undo brings the loan and all 21 payments back');
  ok((await call('GET', '/m/' + L1.token)).status === 200, 'and the same member link works again');
  r = await op(O, { op: 'restoreLoan', ...undo }); ok(r.status === 400, 'restoring twice is refused');
  // new link
  r = await op(C, { op: 'newLink', id: L1.id }); const tok2 = r.j.book.loans[0].token; ok(tok2 !== L1.token, 'new private link made');
  ok((await call('GET', '/m/' + L1.token)).status === 404 && (await call('GET', '/m/' + tok2)).status === 200, 'old link dead, new link works');
  // close (left the faction) and reopen
  r = await op(C, { op: 'closeLoan', id: L1.id, refund: 2e8, note: 'Left 39th, refund agreed by leaders', date: '2026-12-20' }); const Lc = r.j.book.loans[0];
  ok(Lc.status === 'closed' && Lc.refund === 2e8 && Lc.closedBy === 'Charger' && Lc.closeDate === '2026-12-20', 'close a loan: refund 200m, note, who, date');
  r = await call('GET', '/m/' + tok2); ok(r.j.loan.status === 'closed' && r.j.loan.refund === 2e8 && !('closeNote' in r.j.loan), 'member sees it closed and the refund, not the leaders\' note');
  r = await op(C, { op: 'reopenLoan', id: L1.id }); ok(r.j.book.loans[0].status === 'open' && !('refund' in r.j.book.loans[0]), 'reopen it');
  // edit
  r = await op(X, { op: 'editLoan', id: L1.id, loan: { member: 'Testy2', item: 'Marauder Helmet' } }); ok(r.j.book.loans[0].member === 'Testy2' && r.j.book.loans[0].cost === 1.7e9 && r.j.book.loans[0].editedBy === 'xRun', 'edit a loan\'s details, money untouched');
  r = await op(X, { op: 'editLoan', id: L1.id, loan: { cost: -1 } }); ok(r.status === 400, 'edit with a bad cost refused');
  // terms
  r = await op(C, { op: 'setTerms', terms: { faction: '39th', downPct: 25, weeks: 500, model: 'flat', rate: 1.5, late: 2, howToPay: 'Send to Charger' } });
  ok(r.j.book.terms.downPct === 25 && r.j.book.terms.weeks === 26 && r.j.book.terms.model === 'flat' && r.j.book.terms.howToPay === 'Send to Charger', 'terms saved; an out-of-range value is ignored');
  ok((await call('GET', '/terms')).j.downPct === 25, 'public terms follow');
  // leader list
  r = await op(C, { op: 'addLeader', id: 3000000 }); ok(r.status === 403, 'only Darkfire changes the leader list');
  r = await call('GET', '/book', N); ok(r.status === 403, 'Newbie is not a leader yet');
  r = await op(O, { op: 'addLeader', id: 3000000 }); ok(r.status === 200 && r.j.book.leaders.some(l => l.id === 3000000 && l.name === 'Newbie'), 'Darkfire adds player 3000000: name looked up from Torn (Newbie)');
  r = await call('GET', '/book', N); ok(r.status === 200, 'Newbie can sign in now, even though Torn told us 15 minutes ago they were not a leader');
  r = await op(O, { op: 'delLeader', id: 3000000 }); r = await call('GET', '/book', N); ok(r.status === 403, 'removed: locked out right away');
  r = await op(O, { op: 'delLeader', id: 1631210 }); ok(r.status === 400, 'Darkfire can\'t remove himself');
  r = await call('GET', '/book', O); ok(r.j.log.length >= 20 && r.j.log[0].by === 'Darkfire' && /removed Newbie/.test(r.j.log[0].text), 'activity log records who did what: ' + r.j.log[0].text);
  r = await op(O, { op: 'nonsense' }); ok(r.status === 400, 'unknown action refused');
  // survives a restart
  try { process.kill(-relay.pid, 'SIGINT') } catch (e) { } await new Promise(r => setTimeout(r, 2500)); relay = await startRelay(false);
  r = await call('GET', '/book', O); ok(r.status === 200 && r.j.loans.length === 1 && r.j.payments.length === 21 && r.j.terms.downPct === 25, 'after a restart: loan, 21 payments and terms all still there');
} catch (e) { console.log('ERROR', e); fails++ } finally { try { process.kill(-relay.pid, 'SIGINT') } catch (e) { } torn.close() }
console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); setTimeout(() => process.exit(fails ? 1 : 0), 1500);
