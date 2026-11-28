'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const MMS = require('../js/engine.js');
const { Engine: E, Core: C, RNG, Deals, Data: D, Trade: T, Events: EV } = MMS;

const newGame = (n) => E.createGame({ players: Array.from({ length: n || 1 }, (_, i) => ({ name: `P${i + 1}` })), seed: 'business-seed', handoff: false });
const template = (id) => D.DEALS.find((t) => t.id === id);

/** Give the player a business built from a template, paid for in cash. */
function startBusiness(s, p, rng, id) {
  const t = template(id);
  const deal = Deals.build(s, p, rng, t, t.sizes[0]);
  p.cash = Math.max(p.cash, deal.cash + 1000);
  assert.equal(Deals.purchase(s, p, deal).ok, true);
  return p.businesses[p.businesses.length - 1];
}

/** Open a business and run it for `months` paydays; never rescue it. Returns the months it lasted (Infinity = still open). */
function lifetime(s, p, rng, id, months) {
  p.businesses = [];
  p.debts = [];
  const b = startBusiness(s, p, rng, id);
  for (let m = 1; m <= months; m++) {
    C.payday(s, p, rng);
    if (b.crisis) C.closeBusiness(s, p, b, rng, null, {});
    if (!p.businesses.includes(b)) return m;
  }
  return Infinity;
}

function survival(skill, trials) {
  const s = newGame(1);
  const p = s.players[0];
  const rng = RNG.makeRng(s);
  s.market.economy = 'stable';
  let y1 = 0, y3 = 0;
  for (let i = 0; i < trials; i++) {
    p.founder = Object.assign(p.founder, { level: skill, xp: 0 });
    const life = lifetime(s, p, rng, 'coffee', 36);
    if (life > 12) y1++;
    if (life > 36) y3++;
  }
  return { y1: y1 / trials, y3: y3 / trials };
}

test('launch odds add up to 100% and improve with founder skill', () => {
  const p = newGame(1).players[0];
  for (const k of [0, 1, 2, 3, 4]) {
    const odds = C.ventureOdds(p, k);
    assert.ok(Math.abs(odds.reduce((a, t) => a + t.p, 0) - 1) < 1e-9);
  }
  const raw = C.ventureOdds(p, 0), pro = C.ventureOdds(p, 4);
  const at = (o, id) => o.find((t) => t.id === id).p;
  assert.ok(at(raw, 'flop') + at(raw, 'struggle') > 0.7, 'without training, most new businesses flop or struggle');
  assert.ok(at(pro, 'flop') < at(raw, 'flop') / 1.8, 'skill cuts the flop rate');
  assert.ok(at(pro, 'breakout') > at(raw, 'breakout') * 2, 'skill makes a hit more likely');
});

test('most self-started businesses fail within a year without training; survivors often fail within a few years', () => {
  const raw = survival(0, 700);
  assert.ok(raw.y1 < 0.5, `most close in year one (${(raw.y1 * 100).toFixed(0)}% still open)`);
  assert.ok(raw.y1 > 0.25, 'but not all of them');
  assert.ok(raw.y3 < raw.y1 * 0.75, `many first-year survivors close within three years (${(raw.y3 * 100).toFixed(0)}% open at 3 years)`);
});

test('entrepreneurship classes clearly improve survival', () => {
  const raw = survival(0, 700);
  const trained = survival(3, 700);
  assert.ok(trained.y1 > raw.y1 + 0.12, `1 year: ${(raw.y1 * 100).toFixed(0)}% → ${(trained.y1 * 100).toFixed(0)}%`);
  assert.ok(trained.y3 > raw.y3 + 0.1, `3 years: ${(raw.y3 * 100).toFixed(0)}% → ${(trained.y3 * 100).toFixed(0)}%`);
});

test('crisis risk is highest while a business is young and in a recession', () => {
  const s = newGame(1);
  const p = s.players[0];
  const b = { founded: true, tier: 'steady', performance: 1, monthsOpen: 6 };
  s.market.economy = 'stable';
  const young = C.ventureHazard(s, p, b);
  assert.ok(C.ventureHazard(s, p, Object.assign({}, b, { monthsOpen: 60 })) < young / 2);
  s.market.economy = 'recession';
  assert.ok(C.ventureHazard(s, p, b) > young);
  s.market.economy = 'stable';
  p.founder.level = 3;
  assert.ok(C.ventureHazard(s, p, b) < young);
  assert.equal(C.ventureHazard(s, p, { tier: undefined }), 0, 'bought businesses never have venture crises');
});

test('a business that never gets going closes the month it opens, with a pop-up', () => {
  const s = newGame(1);
  const p = s.players[0];
  const rng = RNG.makeRng(s);
  let flopped = 0;
  for (let i = 0; i < 60 && !flopped; i++) {
    p.businesses = [];
    const b = startBusiness(s, p, rng, 'ecom');
    const popups = [];
    for (let m = 0; m < 4 && p.businesses.includes(b); m++) popups.push(...C.payday(s, p, rng).popups);
    if (b.tier === 'flop') {
      assert.equal(p.businesses.includes(b), false);
      assert.ok(popups.some((pu) => /never got off the ground/.test(pu.title)));
      flopped++;
    }
  }
  assert.ok(flopped, 'at least one flop in 60 tries');
});

test('established businesses you buy are unaffected', () => {
  const s = newGame(1);
  const p = s.players[0];
  const rng = RNG.makeRng(s);
  const b = startBusiness(s, p, rng, 'laundromat');
  assert.equal(b.founded, false);
  for (let m = 0; m < 48; m++) { C.payday(s, p, rng); assert.ok(!b.crisis); }
  assert.ok(p.businesses.includes(b), 'a laundromat does not randomly close');
});

test('a cash crunch must be decided; rescuing costs cash and keeps the business open', () => {
  const s = newGame(1);
  const p = C.currentPlayer(s);
  const rng = RNG.makeRng(s);
  const b = startBusiness(s, p, rng, 'foodtruck');
  Object.assign(b, { rampLeft: 0, tier: 'steady', base: 2000, monthsOpen: 3, crisis: { cost: 5000, reason: 'Sales slumped' } });
  p.cash = 50000;
  E.beginTurn(s);
  const c = s.turn.cards.find((x) => x.type === 'crisis');
  assert.ok(c && c.required, 'a required crisis card appears');
  s.turn.cards = [c]; // ignore whatever else this turn happened to bring
  assert.equal(E.canEndTurn(s).ok, false);
  assert.equal(T.tradeableAssets(s, p).some((a) => a.id === b.id), false, 'a business in a cash crunch cannot be traded');
  const before = p.cash, invested = b.invested;
  assert.equal(E.resolveCard(s, c.id, 'rescue').ok, true);
  assert.equal(p.cash, before - 5000);
  assert.equal(b.invested, invested + 5000);
  assert.equal(b.crisis, null);
  assert.equal(b.rescues, 1);
  assert.ok(p.businesses.includes(b));
  assert.equal(E.canEndTurn(s).ok, true);
});

test('closing in a cash crunch sells the equipment; an unpaid business loan becomes personal debt', () => {
  const s = newGame(1);
  const p = C.currentPlayer(s);
  const rng = RNG.makeRng(s);
  const b = startBusiness(s, p, rng, 'coffee');
  assert.ok(b.loan, 'coffee shops are financed');
  Object.assign(b, { rampLeft: 0, tier: 'struggle', base: -300, monthsOpen: 5, crisis: { cost: 9000, reason: 'Rent went up' } });
  p.cash = 2000;
  E.beginTurn(s);
  const c = s.turn.cards.find((x) => x.type === 'crisis');
  assert.equal(E.resolveCard(s, c.id, 'rescue').ok, false, 'cannot rescue without the cash');
  assert.equal(E.resolveCard(s, c.id, 'close').ok, true);
  assert.equal(p.businesses.includes(b), false);
  assert.ok(p.debts.some((d) => d.type === 'business' && /Leftover loan/.test(d.name)), 'the rest of the loan is still owed');
  assert.equal(p.founder.closed, 1);
});

/** Start the current player's turn with only a class invitation on the table. */
function courseTurn(s) {
  E.beginTurn(s);
  const p = C.currentPlayer(s);
  s.turn.cards = [EV.courseOffer(s, p)];
  return { p, c: s.turn.cards[0] };
}
const nextTurn = (s) => { E.endTurn(s, { force: true }); };

test('class invitations come in order: workshop, then certificate, then accelerator', () => {
  const s = newGame(1);
  let { p, c } = courseTurn(s);
  assert.equal(c.type, 'course');
  assert.equal(c.data.level, 1);
  assert.match(c.title, /Small-Business Basics Workshop/);
  p.cash = 100;
  assert.equal(E.resolveCard(s, c.id, 'enroll').ok, false, 'tuition is paid up front');
  p.cash = 20000;
  assert.equal(E.resolveCard(s, c.id, 'enroll').ok, true);
  assert.equal(p.cash, 20000 - D.COURSES[0].cost);
  assert.equal(p.stats.educationSpent, D.COURSES[0].cost);
  assert.equal(EV.courseOfferChance(p), 0, 'no invitations while enrolled');
  assert.equal(C.founderSkill(p), 0, 'skill arrives when the class ends');
  nextTurn(s);
  ({ p, c } = courseTurn(s));
  assert.equal(p.founder.level, 1);
  assert.equal(c.data.level, 2, 'the certificate is offered next');
  assert.match(c.title, /Entrepreneurship Certificate/);
  assert.equal(E.resolveCard(s, c.id, 'enroll').ok, true);
  for (let i = 0; i < D.COURSES[1].turns; i++) { nextTurn(s); E.beginTurn(s); s.turn.cards = []; }
  p = C.currentPlayer(s);
  assert.equal(p.founder.level, 2);
  assert.equal(EV.courseOffer(s, p).data.level, 3, 'then the accelerator');
  p.founder.level = 3;
  assert.equal(EV.courseOfferChance(p), 0, 'no invitations after the last class');
});

test('declining an invitation changes nothing, and a stale invitation can\'t skip ahead', () => {
  const s = newGame(1);
  const { p, c } = courseTurn(s);
  p.cash = 20000;
  const stale = EV.courseOffer(s, p);
  assert.equal(E.resolveCard(s, c.id, 'decline').ok, true);
  assert.equal(p.cash, 20000);
  assert.equal(p.founder.course, null);
  p.founder.level = 1;                       // meanwhile the workshop got done some other way
  s.turn.cards.push(stale);
  assert.equal(E.resolveCard(s, stale.id, 'enroll').ok, true);
  assert.equal(p.founder.course, null, 'an old workshop invitation does not enroll you in anything');
  assert.equal(p.cash, 20000);
});

test('class invitations pop up now and then, more often as founder skill grows', () => {
  const s = newGame(1);
  const p = s.players[0];
  const rng = RNG.makeRng(s);
  const base = EV.courseOfferChance(p);
  assert.ok(base > 0);
  startBusiness(s, p, rng, 'ecom');
  assert.equal(EV.courseOfferChance(p), base, 'running a business alone does not change the odds');
  p.businesses = [];
  p.founder.xp = 0.5;
  const withXp = EV.courseOfferChance(p);
  assert.ok(withXp > base, 'experience counts toward skill');
  p.founder.level = 2;
  assert.ok(EV.courseOfferChance(p) > withXp, 'so do finished classes');
  // Over many generated turns at skill 0, the only class ever offered is the next one in order.
  p.founder.level = 0; p.founder.xp = 0;
  let offers = 0;
  for (let i = 0; i < 400; i++) {
    s.turn = { cards: [] };
    EV.generate(s, p, rng);
    for (const c of s.turn.cards.filter((x) => x.type === 'course')) { offers++; assert.equal(c.data.level, 1); }
  }
  assert.ok(offers > 18 && offers < 55, `about one turn in 12 (${offers} of 400)`);
});

test('experience counts, but only up to one point', () => {
  const p = newGame(1).players[0];
  C.addFounderXp(p, 0.5); C.addFounderXp(p, 0.5); C.addFounderXp(p, 0.5);
  assert.equal(C.founderSkill(p), 1);
});

test('older saves without founder data still load', () => {
  const s = newGame(1);
  delete s.players[0].founder;
  const loaded = E.deserialize(E.serialize(s));
  assert.deepEqual(loaded.players[0].founder, { level: 0, course: null, xp: 0, launched: 0, closed: 0, firstYears: 0 });
});

test('self-started deals show up labeled and carry their risk', () => {
  const s = newGame(1);
  const p = s.players[0];
  const rng = RNG.makeRng(s);
  for (const id of ['ecom', 'cleaning', 'app', 'foodtruck', 'coffee', 'boutique', 'restaurant']) {
    const t = template(id);
    const d = Deals.build(s, p, rng, t, t.sizes[0]);
    assert.equal(d.founded, true, id);
    assert.equal(d.cashflow, null, 'profit is unknown until it opens');
    assert.equal(Deals.analyze(d).verdict.label, 'High risk');
  }
});

test('founder skill brings extra start-a-business ideas on top of the usual deals', () => {
  const s = newGame(1);
  const p = s.players[0];
  assert.equal(Deals.ideaChance(p), 0, 'an untrained beginner sees only the usual mix');
  const perTurn = () => {
    const rng = RNG.makeRng(s);
    let founded = 0, other = 0, ideas = 0;
    for (let i = 0; i < 3000; i++) {
      s.turn = { cards: [] };
      EV.generate(s, p, rng);
      for (const c of s.turn.cards.filter((x) => x.type === 'deal')) {
        if (c.deal.founded) founded++; else other++;
        if (c.deal.idea) { ideas++; assert.ok(c.deal.founded, 'ideas are always businesses to start'); }
      }
    }
    return { founded: founded / 3000, other: other / 3000, ideas };
  };
  const before = perTurn();
  assert.equal(before.ideas, 0);
  p.founder.level = 3;
  const after = perTurn();
  assert.ok(after.founded > before.founded * 1.8, `more ideas with all three classes (${before.founded} → ${after.founded} a turn)`);
  assert.ok(after.ideas > 0, 'some are credited to your training');
  assert.ok(Math.abs(after.other - before.other) < 0.08, `other deals are not crowded out (${before.other} → ${after.other})`);
  p.founder.level = 0; p.founder.xp = 1;
  assert.ok(Deals.ideaChance(p) > 0, 'experience counts too');
  p.retired = true;
  assert.equal(Deals.ideaChance(p), 0, 'no new ideas in retirement');
});
