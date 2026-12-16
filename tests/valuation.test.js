'use strict';
/*
 * Stock valuation (fair value, P/E and mean reversion), option greeks and probability of profit,
 * selling covered calls and cash-secured puts, and deals that need a yes or no.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const MMS = require('../js/engine.js');
const { Engine: E, Core: C, Market: M, Options: O, RNG } = MMS;

const newGame = (n, extra) => E.createGame(Object.assign({ players: Array.from({ length: n || 1 }, (_, i) => ({ name: `P${i + 1}` })), seed: 'valuation-seed', handoff: false }, extra));
function quietTurn(s) {
  E.beginTurn(s);
  s.turn.cards = [];
  s.pendingWin = null;
  return C.currentPlayer(s);
}
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;
/** Move to the payday after `months` months with no other cards in the way. */
function skipMonths(s, months, beforePayday) {
  for (let i = 0; i < months; i++) {
    E.endTurn(s, { force: true });
    if (i === months - 1 && beforePayday) beforePayday();
    E.beginTurn(s);
    s.pendingWin = null;
  }
}

// ------------------------------------------------------------------ valuation
test('every stock, gold and crypto has a valuation; the bond fund is valued by its yield', () => {
  const s = newGame(1);
  for (const id of s.market.order) {
    const sec = s.market.securities[id];
    const v = M.valuation(s, sec);
    assert.ok(v, `${id} has a valuation`);
    if (sec.bond) { assert.equal(v.metric, 'bond'); assert.ok(v.yield > 0); continue; }
    assert.ok(v.fairPrice > 0 && Number.isFinite(v.multiple), `${id} has a fair value and multiple`);
    assert.ok(near(v.multiple, sec.price / v.perShare, 1e-9));
    assert.ok(near(v.fairPrice, v.perShare * v.fairMultiple, 1e-9));
    assert.ok(v.band && v.band.label, `${id} has a verdict`);
    assert.equal(Math.sign(v.pull), -Math.sign(v.gap), 'overvalued pulls returns down, undervalued pulls them up');
  }
  assert.equal(M.valuation(s, s.market.securities.idx).metric, 'pe');
  assert.equal(M.valuation(s, s.market.securities.keyr).metric, 'pffo');
  assert.equal(M.valuation(s, s.market.securities.penny).metric, 'ps');
  assert.equal(M.valuation(s, s.market.securities.kryx).metric, 'trend');
});

test('earnings surprises move fair value along with the price', () => {
  const s = newGame(1);
  const sec = s.market.securities.mega;
  const rng = RNG.makeRng(s);
  // Rounds that are a multiple of 3 are earnings seasons: the gap should not jump with the surprise.
  let worst = 0;
  for (let t = 1; t <= 60; t++) {
    s.round = t;
    const before = M.valGap(sec);
    M.update(s, rng);
    if (t % 3 === 0) worst = Math.max(worst, Math.abs(M.valGap(sec) - before));
  }
  assert.ok(worst < 0.4, `valuation gap moved at most ${worst.toFixed(2)} in an earnings month`);
});

test('overvalued stocks tend to underperform undervalued ones over the next year', () => {
  const fwd = { under: [], over: [] };
  for (let g = 0; g < 40; g++) {
    const st = { rngState: RNG.seedFromString(`val-${g}`), players: [], round: 0, log: [] };
    const rng = RNG.makeRng(st);
    M.initMarket(st, rng);
    const path = [];
    for (let t = 1; t <= 120; t++) {
      st.round = t;
      M.update(st, rng);
      const sec = st.market.securities.idx;
      path.push({ price: sec.price, prem: M.valuation(st, sec).premium });
    }
    for (let i = 0; i + 12 < path.length; i++) {
      if (path[i].prem < -0.08) fwd.under.push(Math.log(path[i + 12].price / path[i].price));
      if (path[i].prem > 0.08) fwd.over.push(Math.log(path[i + 12].price / path[i].price));
    }
  }
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  assert.ok(fwd.under.length > 100 && fwd.over.length > 100, 'both happen often');
  assert.ok(avg(fwd.under) > avg(fwd.over) + 0.04, `undervalued ${avg(fwd.under).toFixed(3)} vs overvalued ${avg(fwd.over).toFixed(3)}`);
});

test('prices stay near fair value over the long run (the gap is centred on zero)', () => {
  const gaps = [];
  for (let g = 0; g < 30; g++) {
    const st = { rngState: RNG.seedFromString(`gap-${g}`), players: [], round: 0, log: [] };
    const rng = RNG.makeRng(st);
    M.initMarket(st, rng);
    for (let t = 1; t <= 120; t++) { st.round = t; M.update(st, rng); }
    for (const id of ['idx', 'mega', 'vitl', 'frsh', 'hlio']) gaps.push(M.valGap(st.market.securities[id]));
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  assert.ok(Math.abs(median) < 0.06, `median gap ${median.toFixed(3)}`);
});

test('saves from before valuations get fundamentals when loaded', () => {
  const s = newGame(1);
  const old = JSON.parse(E.serialize(s));
  for (const id in old.market.securities) { const x = old.market.securities[id]; delete x.val; delete x.fund; delete x.rateAdj; delete x.valHist; delete x.fAdj; }
  const loaded = E.deserialize(JSON.stringify(old));
  const v = M.valuation(loaded, loaded.market.securities.idx);
  assert.ok(v && near(v.premium, 0, 1e-9), 'starts at fair value');
  E.beginTurn(loaded);
  assert.equal(E.endTurn(loaded, { force: true }).ok, true);
});

// ------------------------------------------------------------------ greeks & odds
test('greeks behave as expected for calls and puts', () => {
  const q = { kind: 'call', price: 100, strike: 100, T: 0.25, sigma: 0.3, r: 0.04, q: 0.01, bid: 0, ask: 0 };
  const c = O.greeks(q), p = O.greeks(Object.assign({}, q, { kind: 'put' }));
  assert.ok(c.delta > 0.45 && c.delta < 0.65, `call delta ${c.delta}`);
  assert.ok(near(c.delta - p.delta, Math.exp(-0.01 * 0.25), 1e-6), 'call delta − put delta = e^(−qT)');
  assert.ok(near(c.gamma, p.gamma, 1e-9) && c.gamma > 0);
  assert.ok(c.theta < 0 && p.theta < 0, 'time decay costs option buyers');
  assert.ok(c.vega > 0 && near(c.vega, p.vega, 1e-9));
  assert.ok(c.rho > 0 && p.rho < 0);
  // Delta matches a finite-difference estimate.
  const bump = O.blackScholes('call', 100.01, 100, 0.25, 0.3, 0.04, 0.01) - O.blackScholes('call', 99.99, 100, 0.25, 0.3, 0.04, 0.01);
  assert.ok(near(c.delta, bump / 0.02, 1e-3));
});

test('quotes carry implied volatility with a skew, and probability of profit', () => {
  const s = newGame(1);
  const sec = s.market.securities.idx;
  const ks = O.strikes(sec);
  const ivLow = O.quote(s, 'idx', 'put', ks[0], 3).sigma, ivHigh = O.quote(s, 'idx', 'put', ks[4], 3).sigma;
  assert.ok(ivLow > ivHigh, 'protection against a fall costs more (volatility skew)');
  assert.ok(O.quote(s, 'idx', 'call', ks[2], 3).sigma > O.pricingVol(s, sec), 'implied volatility carries a small premium');
  for (const kind of ['call', 'put']) {
    const q = O.quote(s, 'idx', kind, ks[2], 3);
    const buy = O.probProfit(q, 'buy'), sell = O.probProfit(q, 'sell');
    assert.ok(buy > 0 && buy < 0.5, `${kind} buyers usually lose (${buy.toFixed(2)})`);
    assert.ok(sell > 0.5 && sell <= 1 - buy + 1e-9, `${kind} sellers usually win (${sell.toFixed(2)}), though both sides pay the spread`);
    assert.ok(O.probItm(q) > 0 && O.probItm(q) < 1);
  }
});

// ------------------------------------------------------------------ selling options
test('covered calls need 100 shares per contract, which stay locked until the call ends', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  p.cash = 1e6;
  const sec = s.market.securities.mega;
  const K = O.strikes(sec)[4];
  assert.equal(E.writeOption(s, 'mega', 'call', K, 1, 1).ok, false, 'no shares, no covered call');
  E.buyStock(s, 'mega', 150);
  assert.equal(E.writeOption(s, 'mega', 'call', K, 1, 2).ok, false, '150 shares only cover one contract');
  const cash = p.cash;
  const r = E.writeOption(s, 'mega', 'call', K, 1, 1);
  assert.equal(r.ok, true, r.msg);
  const w = p.written[0];
  assert.ok(w.credit > 0 && near(p.cash, cash + w.credit), 'the premium is paid now');
  assert.equal(O.lockedShares(p, 'mega'), 100);
  assert.equal(E.sellStock(s, 'mega', 100).ok, false, 'locked shares can\'t be sold');
  assert.equal(E.sellStock(s, 'mega', 50).ok, true, 'free shares can');
  assert.equal(MMS.Trade.tradeableAssets(s, p).find((a) => a.id === 'mega'), undefined, 'locked shares can\'t be traded');
  // Price ends below the strike: the call expires, the premium stays, the shares unlock.
  skipMonths(s, 1, () => { sec.price = K - 5; });
  assert.equal(p.written.length, 0);
  assert.equal(p.holdings.mega.shares, 100);
  assert.equal(O.lockedShares(p, 'mega'), 0);
  assert.ok(s.turn.cards.some((c) => /Option you sold ended/.test(c.title)));
});

test('a covered call that ends in the money sells the shares at the strike', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  p.cash = 1e6;
  const sec = s.market.securities.vitl;
  E.buyStock(s, 'vitl', 100);
  const K = O.strikes(sec)[3];
  assert.equal(E.writeOption(s, 'vitl', 'call', K, 1, 1).ok, true);
  skipMonths(s, 1, () => { sec.price = K + 20; });
  assert.equal(p.holdings.vitl, undefined, 'the shares were called away');
  const line = s.turn.payday.lines.find((l) => /Covered calls exercised/.test(l.label));
  assert.ok(line && near(line.amount, K * 100, 0.01), 'paid the strike for the shares');
});

test('cash-secured puts set cash aside, and buy the shares at the strike if assigned', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  const sec = s.market.securities.frsh;
  const K = O.strikes(sec)[1];
  p.cash = K * 50;
  assert.equal(E.writeOption(s, 'frsh', 'put', K, 3, 1).ok, false, 'not enough cash to secure it');
  p.cash = K * 100 + 1000;
  const nw = C.summarize(s, p).netWorth;
  assert.equal(E.writeOption(s, 'frsh', 'put', K, 3, 1).ok, true);
  const w = p.written[0];
  assert.ok(near(w.collateral, K * 100));
  assert.ok(near(p.cash, 1000 + w.credit), 'collateral leaves cash; the premium arrives');
  const after = C.summarize(s, p).netWorth;
  assert.ok(after < nw && nw - after < w.credit * 0.2, 'selling at the bid costs only the spread in net worth');
  skipMonths(s, 3, () => { sec.price = K - 4; });
  assert.equal(p.written.length, 0);
  assert.equal(p.holdings.frsh.shares, 100, 'assigned: bought 100 shares');
  assert.ok(near(p.holdings.frsh.costBasis, K * 100), 'at the strike');
});

test('a cash-secured put that ends out of the money returns the collateral', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  const sec = s.market.securities.idx;
  const K = O.strikes(sec)[1];
  p.cash = K * 200;
  assert.equal(E.writeOption(s, 'idx', 'put', K, 3, 2).ok, true);
  const w = p.written[0];
  skipMonths(s, 3, () => { sec.price = K * 1.2; });
  const line = s.turn.payday.lines.find((l) => /Put collateral returned/.test(l.label));
  assert.ok(line && near(line.amount, w.collateral), 'collateral comes back at payday');
  assert.equal(p.holdings.idx, undefined);
});

test('options you sold can be bought back early', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  const sec = s.market.securities.hlio;
  const K = O.strikes(sec)[2];
  p.cash = K * 100 + 500;
  assert.equal(E.writeOption(s, 'hlio', 'put', K, 6, 1).ok, true);
  const w = p.written[0];
  const cost = O.writtenAsk(s, w);
  assert.ok(cost > w.credit, 'buying back right away costs the bid/ask spread');
  const cash = p.cash;
  assert.equal(E.buyBackOption(s, w.id).ok, true);
  assert.ok(near(p.cash, cash + w.collateral - cost, 0.01));
  assert.equal(p.written.length, 0);
});

test('splits and bankruptcies handle options you sold', () => {
  const s = newGame(1);
  const p = quietTurn(s);
  p.cash = 1e6;
  E.buyStock(s, 'mega', 100);
  const K = O.strikes(s.market.securities.mega)[4];
  E.writeOption(s, 'mega', 'call', K, 6, 1);
  O.applySplit(s, 'mega', 10);
  p.holdings.mega.shares *= 10; // the market does this for holdings
  assert.equal(p.written[0].shares, 1000);
  assert.ok(near(p.written[0].strike, K / 10, 1e-6));
  assert.equal(O.lockedShares(p, 'mega'), 1000);

  const pn = s.market.securities.penny;
  const Kp = O.strikes(pn)[2];
  E.writeOption(s, 'penny', 'put', Kp, 6, 1);
  const cash = p.cash;
  O.applyBankruptcy(s, 'penny');
  assert.equal(p.written.filter((o) => o.secId === 'penny').length, 0);
  assert.ok(near(p.cash, cash), 'the collateral was used to buy worthless shares');
});

// ------------------------------------------------------------------ deals need a decision
test('a deal must be bought or passed before the turn can end — borrowing is still allowed', () => {
  const s = newGame(1, { seed: 'deal-decide' });
  let c = null;
  for (let i = 0; i < 60 && !c; i++) {
    E.beginTurn(s);
    s.pendingWin = null;
    c = s.turn.cards.find((x) => x.kind === 'deal');
    if (!c) E.endTurn(s, { force: true });
  }
  assert.ok(c, 'a deal came up');
  for (const x of s.turn.cards) if (x !== c && !x.resolved) E.resolveCard(s, x.id, MMS.Events.defaultChoice(x, C.currentPlayer(s)));
  assert.equal(c.required, true);
  assert.ok(!c.choices.some((ch) => ch.id === 'later'), 'no "decide later"');
  assert.equal(E.canEndTurn(s).ok, false);
  assert.equal(E.endTurn(s).ok, false);
  const p = C.currentPlayer(s);
  const limit = C.loanLimit(s, p);
  if (limit >= 1000) assert.equal(E.borrow(s, 1000).ok, true, 'the bank still lends while a deal is open');
  assert.equal(E.resolveCard(s, c.id, 'pass').ok, true);
  assert.equal(c.resolved, true);
  assert.equal(E.endTurn(s).ok, true);
});

test('saves with an undecided "decide later" deal load as a deal that needs a decision', () => {
  const s = newGame(1, { seed: 'deal-decide' });
  let c = null;
  for (let i = 0; i < 60 && !c; i++) {
    E.beginTurn(s);
    s.pendingWin = null;
    c = s.turn.cards.find((x) => x.kind === 'deal');
    if (!c) E.endTurn(s, { force: true });
  }
  const old = JSON.parse(E.serialize(s));
  const oc = old.turn.cards.find((x) => x.id === c.id);
  oc.required = false; oc.seen = true;
  oc.choices.splice(1, 0, { id: 'later', label: 'Decide later this turn' });
  const loaded = E.deserialize(JSON.stringify(old));
  const lc = loaded.turn.cards.find((x) => x.id === c.id);
  assert.equal(lc.required, true);
  assert.ok(!lc.choices.some((ch) => ch.id === 'later'));
});
