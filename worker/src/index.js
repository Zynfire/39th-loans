// 39th Armoury Loans relay.
// A Cloudflare Worker in front of one Durable Object ("Book") that holds the whole loan book.
// Every change goes through the one object, one at a time, so two leaders saving at once never overwrite each other.
//
// Who can do what:
//   - Anyone: GET /terms (the program's terms, for the How it works panel).
//   - A member with their private link: GET /m/<token> (their own loan only, no notes, no other members).
//   - Leaders: sign in with their own Torn API key (sent as "Authorization: Torn <key>").
//     The relay asks Torn whose key it is, and only player IDs on the leader list get in.
//     Raw keys are never stored; a short-lived cache keeps a hash of the key -> player.
//   - The owner (OWNER_ID, Darkfire) is always a leader and is the only one who can change the leader list.

import { DurableObject } from 'cloudflare:workers';

const MODELS = ['amortized', 'flat', 'none'];
const DEF_TERMS = { faction: '39th', downPct: 20, weeks: 26, model: 'amortized', rate: 2, late: 1, howToPay: 'Send each payment to a 39th leader and ask them to log it here.' };
const AUTH_TTL = 15 * 60 * 1000;   // how long a checked key is trusted before asking Torn again
const LOG_MAX = 500;               // activity log entries kept

const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const num = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
const str = (v, max) => (typeof v === 'string' ? v : '').trim().slice(0, max);
const rid = (n = 9) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, n * 2); };
const token = () => { const a = new Uint8Array(18); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
async function sha256(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- validation (the page checks too, but the relay is the gate)
function cleanTerms(t) {
  const o = { ...DEF_TERMS };
  if (!t || typeof t !== 'object') return o;
  if (str(t.faction, 20)) o.faction = str(t.faction, 20);
  for (const [k, lo, hi] of [['downPct', 0, 100], ['weeks', 1, 104], ['rate', 0, 50], ['late', 0, 50]]) if (num(t[k], lo, hi)) o[k] = t[k];
  if (MODELS.includes(t.model)) o.model = t.model;
  if (typeof t.howToPay === 'string') o.howToPay = str(t.howToPay, 300);
  o.weeks = Math.round(o.weeks);
  return o;
}
function cleanLoanInput(d) {
  if (!d || typeof d !== 'object') throw new Bad('Missing loan details.');
  const L = {
    member: str(d.member, 40), tornId: str(String(d.tornId ?? ''), 12).replace(/\D/g, ''), item: str(d.item, 60), uid: str(String(d.uid ?? ''), 24),
    cost: d.cost, down: d.down, start: d.start, weeks: d.weeks, model: d.model, rate: d.rate, late: d.late,
  };
  if (!L.member) throw new Bad('Enter the member\'s name.');
  if (!L.item) throw new Bad('Enter the gear.');
  if (!num(L.cost, 1, 1e14)) throw new Bad('The cost has to be a number above zero.');
  if (!num(L.down, 0, L.cost) || L.down >= L.cost) throw new Bad('The down payment has to be less than the cost.');
  if (!isDate(L.start)) throw new Bad('The start date is not a date.');
  if (!num(L.weeks, 1, 104)) throw new Bad('Weeks to repay has to be 1 to 104.');
  L.weeks = Math.round(L.weeks);
  if (!MODELS.includes(L.model)) throw new Bad('Pick an interest type.');
  if (!num(L.rate, 0, 50)) throw new Bad('The monthly rate has to be 0 to 50%.');
  if (!num(L.late, 0, 50)) L.late = 0;
  return L;
}
function cleanPayInput(d) {
  if (!d || typeof d !== 'object') throw new Bad('Missing payment.');
  const P = { loanId: str(d.loanId, 40), date: d.date, amt: d.amt, note: str(d.note, 80) };
  if (!P.loanId) throw new Bad('Which loan?');
  if (!isDate(P.date)) throw new Bad('The payment date is not a date.');
  if (!num(P.amt, 1, 1e14)) throw new Bad('The amount has to be a number above zero.');
  return P;
}
function cleanFundInput(d) {
  if (!d || typeof d !== 'object') throw new Bad('Missing amount.');
  const F = { date: d.date, amt: d.amt, note: str(d.note, 80) };
  if (!isDate(F.date)) throw new Bad('The date is not a date.');
  if (!num(Math.abs(F.amt ?? NaN), 1, 1e15)) throw new Bad('The amount has to be a number (minus to take money out).');
  return F;
}

// ---------- the Worker: routing, CORS, and the leader check against Torn
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : {};
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' } });
    const book = env.BOOK.get(env.BOOK.idFromName('39th'));
    try {
      if (req.method === 'GET' && url.pathname === '/terms') return json(await book.terms());
      if (req.method === 'GET' && url.pathname.startsWith('/m/')) {
        const t = decodeURIComponent(url.pathname.slice(3));
        if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) return json({ error: 'This link is not valid.' }, 404);
        const r = await book.member(t);
        return r ? json(r) : json({ error: 'This link is not valid anymore. Ask a 39th leader for a new one.' }, 404);
      }
      // everything below needs a leader
      const auth = req.headers.get('Authorization') || '';
      const key = auth.startsWith('Torn ') ? auth.slice(5).trim() : '';
      if (!/^[A-Za-z0-9]{16}$/.test(key)) return json({ error: 'Sign in with your Torn API key (16 letters and numbers).' }, 401);
      const who = await book.who(await sha256(key), Number(env.OWNER_ID));
      let me = who;
      if (!me) {
        const r = await fetch(`${env.TORN_API || 'https://api.torn.com'}/user/?selections=basic&key=${encodeURIComponent(key)}&comment=39thLoans`);
        const d = await r.json().catch(() => null);
        if (!d || d.error) return json({ error: d && d.error ? `Torn said: ${d.error.error}` : 'Torn did not answer. Try again in a minute.' }, d && d.error ? 401 : 502);
        me = await book.remember(await sha256(key), { id: Number(d.player_id), name: String(d.name || '') }, Number(env.OWNER_ID));
      }
      if (!me.leader) return json({ error: `${me.name || 'This player'} is not on the 39th loans leader list. Ask Darkfire to add you.` }, 403);
      if (req.method === 'GET' && url.pathname === '/book') return json(await book.full(me));
      if (req.method === 'POST' && url.pathname === '/op') {
        const body = await req.json().catch(() => null);
        if (!body || typeof body.op !== 'string') return json({ error: 'Bad request.' }, 400);
        if (body.op === 'addLeader') {
          // look the new leader up with the signed-in owner's own key, so the list shows real names
          if (me.id !== Number(env.OWNER_ID)) return json({ error: 'Only Darkfire can change the leader list.' }, 403);
          const id = Math.round(Number(body.id));
          if (!(id > 0 && id < 1e9)) return json({ error: 'Enter a Torn player ID.' }, 400);
          const r = await fetch(`${env.TORN_API || 'https://api.torn.com'}/user/${id}?selections=basic&key=${encodeURIComponent(key)}&comment=39thLoans`);
          const d = await r.json().catch(() => null);
          if (!d || d.error || !d.player_id) return json({ error: d && d.error ? `Torn said: ${d.error.error}` : 'Could not find that player.' }, 400);
          body.name = String(d.name || '');
        }
        const res = await book.op(me, body, Number(env.OWNER_ID));
        return json(res);
      }
      return json({ error: 'Not found.' }, 404);
    } catch (e) {
      const status = e && e.status ? e.status : 500;
      return json({ error: e && e.message && status < 500 ? e.message : 'Something went wrong on the relay. Try again.' }, status);
    }
  },
};

// ---------- the loan book. Storage keys: terms, leaders, loan:<id>, pay:<id>, fund:<id>, tok:<token> -> loanId, auth:<hash>, log
export class Book extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.s = ctx.storage; }

  async terms() { return cleanTerms(await this.s.get('terms')); }
  // the leader list: stored once changed, otherwise the starting list from DEFAULT_LEADERS ("id:name,id:name")
  async rawLeaders() {
    const L = await this.s.get('leaders');
    if (Array.isArray(L)) return L;
    return String(this.env.DEFAULT_LEADERS || '').split(',').map(x => x.split(':')).filter(x => +x[0] > 0).map(([id, name]) => ({ id: +id, name: String(name || '').trim() }));
  }
  async leaders(owner) {
    const L = [...(await this.rawLeaders())];
    if (!L.some(x => x.id === owner)) L.unshift({ id: owner, name: 'Darkfire', owner: true });
    return L.map(x => ({ ...x, owner: x.id === owner }));
  }
  async who(hash, owner) {
    const a = await this.s.get('auth:' + hash);
    if (!a || a.exp < Date.now()) return null;
    return { ...a.me, leader: (await this.leaders(owner)).some(x => x.id === a.me.id) };
  }
  async remember(hash, me, owner) {
    await this.s.put('auth:' + hash, { me, exp: Date.now() + AUTH_TTL });
    // keep the owner's and leaders' names fresh
    const L = await this.rawLeaders();
    const i = L.findIndex(x => x.id === me.id);
    if (i >= 0 && me.name && L[i].name !== me.name) { L[i].name = me.name; await this.s.put('leaders', L); }
    if (me.id === owner && me.name) { const j = L.findIndex(x => x.id === owner); if (j < 0) { L.unshift({ id: owner, name: me.name }); await this.s.put('leaders', L); } }
    return { ...me, leader: (await this.leaders(owner)).some(x => x.id === me.id) };
  }
  async all(prefix) { return [...(await this.s.list({ prefix })).values()]; }

  async member(tok) {
    const id = await this.s.get('tok:' + tok);
    if (!id) return null;
    const L = await this.s.get('loan:' + id);
    if (!L || L.token !== tok) return null;
    const pays = (await this.all('pay:')).filter(p => p.loanId === id).map(p => ({ date: p.date, amt: p.amt }));
    const { token: _t, by: _b, byName: _n, closeNote: _c, ...loan } = L;   // no link, no who-wrote-it, no leader notes
    return { terms: await this.terms(), loan, payments: pays.sort((a, b) => a.date < b.date ? -1 : 1) };
  }

  async full(me) {
    const owner = Number(this.env.OWNER_ID);
    return {
      me: { id: me.id, name: me.name, owner: me.id === owner },
      terms: await this.terms(), leaders: await this.leaders(owner),
      loans: await this.all('loan:'), payments: await this.all('pay:'), fund: await this.all('fund:'),
      log: ((await this.s.get('log')) || []).slice(-150).reverse(),
    };
  }

  async log(me, text) {
    const L = (await this.s.get('log')) || [];
    L.push({ at: Date.now(), by: me.name || String(me.id), byId: me.id, text: String(text).slice(0, 200) });
    await this.s.put('log', L.slice(-LOG_MAX));
  }

  async op(me, b, owner) {
    const stamp = o => Object.assign(o, { by: me.id, byName: me.name, at: Date.now() });
    const big = n => { const a = Math.abs(n); for (const [v, u] of [[1e12, 't'], [1e9, 'b'], [1e6, 'm'], [1e3, 'k']]) if (a >= v) return (n < 0 ? '-$' : '$') + (a / v).toFixed(a / v >= 100 ? 0 : a / v >= 10 ? 1 : 2) + u; return '$' + a; };
    const getLoan = async id => { const L = await this.s.get('loan:' + str(id, 40)); if (!L) throw new Bad('That loan is not in the book anymore.', 404); return L; };
    let result = {};
    switch (b.op) {
      case 'addLoan': {
        const L = stamp(cleanLoanInput(b.loan));
        L.id = rid(); L.token = token(); L.status = 'open';
        await this.s.put('loan:' + L.id, L); await this.s.put('tok:' + L.token, L.id);
        await this.log(me, `added ${L.member}'s loan: ${L.item}, ${big(L.cost)}`);
        result = { id: L.id }; break;
      }
      case 'editLoan': {
        const L = await getLoan(b.id), N = cleanLoanInput({ ...L, ...b.loan });
        Object.assign(L, N, { editedBy: me.name, editedAt: Date.now() });
        await this.s.put('loan:' + L.id, L);
        await this.log(me, `edited ${L.member}'s loan`); break;
      }
      case 'delLoan': {
        const L = await getLoan(b.id);
        const pays = (await this.all('pay:')).filter(p => p.loanId === L.id);
        await this.s.delete(['loan:' + L.id, 'tok:' + L.token, ...pays.map(p => 'pay:' + p.id)]);
        await this.log(me, `deleted ${L.member}'s loan (${pays.length} payment${pays.length === 1 ? '' : 's'})`);
        result = { undo: { loan: L, payments: pays } }; break;
      }
      case 'restoreLoan': {
        const L = b.loan, pays = Array.isArray(b.payments) ? b.payments : [];
        if (!L || typeof L.id !== 'string' || typeof L.token !== 'string') throw new Bad('Nothing to restore.');
        if (await this.s.get('loan:' + L.id)) throw new Bad('That loan is already back.');
        const C = cleanLoanInput(L);
        const R = { ...C, id: str(L.id, 40), token: str(L.token, 64), status: L.status === 'closed' ? 'closed' : 'open', by: L.by, byName: str(L.byName, 40), at: L.at,
          ...(L.status === 'closed' ? { closedAt: L.closedAt, closedBy: str(L.closedBy, 40), closeNote: str(L.closeNote, 200), refund: num(L.refund, 0, 1e14) ? L.refund : 0, closeDate: isDate(L.closeDate) ? L.closeDate : undefined } : {}) };
        await this.s.put('loan:' + R.id, R); await this.s.put('tok:' + R.token, R.id);
        for (const p of pays) { const P = cleanPayInput(p); if (typeof p.id === 'string') await this.s.put('pay:' + str(p.id, 40), { ...P, id: str(p.id, 40), by: p.by, byName: str(p.byName, 40), at: p.at }); }
        await this.log(me, `brought back ${R.member}'s loan`); break;
      }
      case 'closeLoan': {
        // member left 39th (or the loan is ended early): gear stays in the armoury; leaders record what happens to the money already paid
        const L = await getLoan(b.id);
        if (L.status === 'closed') throw new Bad('That loan is already closed.');
        const refund = b.refund == null || b.refund === '' ? 0 : b.refund;
        if (!num(refund, 0, 1e14)) throw new Bad('The refund has to be a number (0 for none).');
        Object.assign(L, { status: 'closed', closedAt: Date.now(), closedBy: me.name, closeNote: str(b.note, 200), refund, closeDate: isDate(b.date) ? b.date : new Date().toISOString().slice(0, 10) });
        await this.s.put('loan:' + L.id, L);
        await this.log(me, `closed ${L.member}'s loan${refund ? `, refund ${big(refund)}` : ''}${L.closeNote ? ': ' + L.closeNote : ''}`); break;
      }
      case 'reopenLoan': {
        const L = await getLoan(b.id);
        if (L.status !== 'closed') throw new Bad('That loan is not closed.');
        L.status = 'open'; for (const k of ['closedAt', 'closedBy', 'closeNote', 'refund', 'closeDate']) delete L[k];
        await this.s.put('loan:' + L.id, L);
        await this.log(me, `reopened ${L.member}'s loan`); break;
      }
      case 'newLink': {
        const L = await getLoan(b.id);
        await this.s.delete('tok:' + L.token);
        L.token = token(); await this.s.put('loan:' + L.id, L); await this.s.put('tok:' + L.token, L.id);
        await this.log(me, `made a new private link for ${L.member} (the old one stopped working)`); break;
      }
      case 'addPay': {
        const P = stamp(cleanPayInput(b.pay)), L = await getLoan(P.loanId);
        P.id = rid(); await this.s.put('pay:' + P.id, P);
        await this.log(me, `logged ${big(P.amt)} from ${L.member}`);
        result = { id: P.id }; break;
      }
      case 'delPay': {
        const P = await this.s.get('pay:' + str(b.id, 40));
        if (!P) throw new Bad('That payment is not in the book anymore.', 404);
        await this.s.delete('pay:' + P.id);
        const L = await this.s.get('loan:' + P.loanId);
        await this.log(me, `removed a ${big(P.amt)} payment from ${L ? L.member : 'a deleted loan'}`);
        result = { undo: P }; break;
      }
      case 'restorePay': {
        const p = b.pay; if (!p || typeof p.id !== 'string') throw new Bad('Nothing to restore.');
        const P = cleanPayInput(p); await getLoan(P.loanId);
        await this.s.put('pay:' + str(p.id, 40), { ...P, id: str(p.id, 40), by: p.by, byName: str(p.byName, 40), at: p.at });
        await this.log(me, `put back a ${big(P.amt)} payment`); break;
      }
      case 'addFund': {
        const F = stamp(cleanFundInput(b.fund)); F.id = rid(); await this.s.put('fund:' + F.id, F);
        await this.log(me, `${F.amt < 0 ? 'took' : 'added'} ${big(Math.abs(F.amt))} ${F.amt < 0 ? 'out of' : 'to'} the program${F.note ? ': ' + F.note : ''}`);
        result = { id: F.id }; break;
      }
      case 'delFund': {
        const F = await this.s.get('fund:' + str(b.id, 40)); if (!F) throw new Bad('That entry is not there anymore.', 404);
        await this.s.delete('fund:' + F.id);
        await this.log(me, `removed a program fund entry of ${big(F.amt)}`); result = { undo: F }; break;
      }
      case 'restoreFund': {
        const f = b.fund; if (!f || typeof f.id !== 'string') throw new Bad('Nothing to restore.');
        const F = cleanFundInput(f); await this.s.put('fund:' + str(f.id, 40), { ...F, id: str(f.id, 40), by: f.by, byName: str(f.byName, 40), at: f.at });
        await this.log(me, `put back a program fund entry of ${big(F.amt)}`); break;
      }
      case 'setTerms': {
        const before = await this.terms(), T = cleanTerms(b.terms);
        await this.s.put('terms', T);
        await this.log(me, 'changed the loan terms');
        result = { undo: before }; break;
      }
      case 'addLeader': {
        if (me.id !== owner) throw new Bad('Only Darkfire can change the leader list.', 403);
        const id = Math.round(Number(b.id)), L = await this.rawLeaders();
        if (L.some(x => x.id === id) || id === owner) throw new Bad('Already a leader.');
        L.push({ id, name: str(b.name, 40) }); await this.s.put('leaders', L);
        await this.log(me, `added ${str(b.name, 40) || id} as a leader`); break;
      }
      case 'delLeader': {
        if (me.id !== owner) throw new Bad('Only Darkfire can change the leader list.', 403);
        const id = Math.round(Number(b.id));
        if (id === owner) throw new Bad('Darkfire stays on the list.');
        const L = await this.rawLeaders(), x = L.find(y => y.id === id);
        if (!x) throw new Bad('Not on the list.');
        await this.s.put('leaders', L.filter(y => y.id !== id));
        // their cached sign-ins stop working right away
        for (const [k, v] of await this.s.list({ prefix: 'auth:' })) if (v.me && v.me.id === id) await this.s.delete(k);
        await this.log(me, `removed ${x.name || id} from the leaders`); break;
      }
      default: throw new Bad('Unknown action.');
    }
    return { ok: true, ...result, book: await this.full(me) };
  }
}
