/*
 * options.js — Options contracts (calls, puts, straddles) and short selling.
 *
 *   • Options are priced with the Black–Scholes formula, using each security's implied
 *     volatility (its current volatility plus a small premium, with a "skew" that makes
 *     downside protection on stocks dearer), the central-bank rate and its dividend yield.
 *     Players buy at the "ask" and sell at the "bid", so the bid/ask spread is a real cost.
 *   • Every quote comes with its greeks (delta, gamma, theta, vega, rho) and the probability
 *     of profit at expiry.
 *   • One contract covers 100 shares. Options are cash-settled at the expiry month's
 *     payday: an option that finishes "in the money" pays its intrinsic value; one
 *     that finishes "out of the money" expires worthless.
 *   • Selling (writing) options: collect the premium now and let time decay work for you.
 *     Like a real broker's beginner level, only covered calls (backed by 100 shares you own,
 *     which stay locked until the call ends) and cash-secured puts (the cash to buy the shares
 *     at the strike is set aside) are allowed. They settle by delivering shares: a covered call
 *     that ends in the money sells your shares at the strike; a put that ends in the money buys
 *     them at the strike with the cash you set aside.
 *   • Short selling: borrow shares and sell them now, hoping to buy them back cheaper.
 *     The sale proceeds plus a 50% margin deposit are held as collateral. Short sellers
 *     pay a monthly borrow fee and any dividends, and get a margin call (forced buy-back)
 *     if the price rises too far.
 */
(function (global) {
  'use strict';
  const MMS = global.MMS || (global.MMS = {});
  const C = () => MMS.Core;

  const CONTRACT = 100;            // shares per contract
  const EXPIRIES = [1, 3, 6];      // months
  const STRIKE_STEPS = [-0.1, -0.05, 0, 0.05, 0.1];
  const SPREAD = 0.04;             // ±4% around fair value
  const VOL_PREMIUM = 1.08;        // implied volatility runs a little above expected volatility (sellers' reward for risk)
  const WRITE_KINDS = ['call', 'put'];
  const SHORT_MARGIN = 0.5;        // initial margin: 50% of the position, on top of the proceeds
  const MAINTENANCE = 1.3;         // margin call once collateral < 130% of the cost to buy back

  // ------------------------------------------------------------------ math
  /** Standard normal CDF (Abramowitz & Stegun 7.1.26, error < 1.5e-7). */
  function normCdf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
    return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }

  /** Black–Scholes price per share. sigma & r & q are annual; T in years. */
  function blackScholes(kind, S, K, T, sigma, r, q) {
    if (kind === 'straddle') return blackScholes('call', S, K, T, sigma, r, q) + blackScholes('put', S, K, T, sigma, r, q);
    if (T <= 0 || sigma <= 0) return intrinsic(kind, S, K);
    const sq = sigma * Math.sqrt(T);
    const d1 = (Math.log(S / K) + (r - q + sigma * sigma / 2) * T) / sq;
    const d2 = d1 - sq;
    if (kind === 'call') return S * Math.exp(-q * T) * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2);
    return K * Math.exp(-r * T) * normCdf(-d2) - S * Math.exp(-q * T) * normCdf(-d1);
  }

  function intrinsic(kind, S, K) {
    if (kind === 'call') return Math.max(0, S - K);
    if (kind === 'put') return Math.max(0, K - S);
    return Math.abs(S - K);
  }

  /** Standard normal density. */
  function normPdf(x) { return Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI); }

  /** Annual volatility the market expects: the security's volatility right now. */
  function pricingVol(state, s) { return MMS.Market.currentVol(state, s) * Math.sqrt(12); }

  /** How much implied volatility tilts with the strike. Stocks: protection against a fall costs more. */
  function skewOf(s) { return s.equity ? 0.8 : s.bond ? 0.3 : s.crypto ? 0.2 : -0.2; }

  /** Implied volatility for one strike: expected volatility × a small premium × the skew. */
  function impliedVol(state, s, strike) {
    const tilt = Math.max(0.75, Math.min(1.4, 1 - skewOf(s) * Math.log(strike / s.price)));
    return pricingVol(state, s) * VOL_PREMIUM * tilt;
  }

  /** A "nice" strike spacing of at most 5% of the price, so there are always five distinct strikes. */
  function strikeStep(price) {
    const steps = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 2.5, 5, 10, 25, 50];
    let best = steps[0];
    for (const st of steps) if (st <= price * 0.05) best = st;
    return best;
  }

  /** Five strikes around today's price (about 10% below to 10% above). */
  function strikes(s) {
    const step = strikeStep(s.price);
    return STRIKE_STEPS.map((k) => Math.round(Math.max(step, Math.round(s.price * (1 + k) / step) * step) * 100) / 100);
  }

  /** A full quote for one contract type: fair value, bid and ask per share, and the implied volatility used. */
  function quote(state, secId, kind, strike, months) {
    const s = state.market.securities[secId];
    const T = Math.max(0, months) / 12;
    const sigma = impliedVol(state, s, strike);
    const r = state.market.rate / 100;
    const q = MMS.Market.currentYield(s);
    const fair = blackScholes(kind, s.price, strike, T, sigma, r, q);
    const legs = kind === 'straddle' ? 2 : 1;
    const ask = Math.max(0.01 * legs, fair * (1 + SPREAD) + 0.01 * legs);
    const bid = Math.max(0, fair * (1 - SPREAD) - 0.01 * legs);
    return { fair, bid, ask, sigma, T, r, q, price: s.price, strike, kind, months };
  }

  /**
   * The greeks per share. delta: $ change per $1 move in the stock. gamma: change in delta per $1.
   * theta: value lost over the next month if nothing else changes. vega: $ change per 1 point of
   * implied volatility. rho: $ change per 1 point of interest rates.
   */
  function greeks(q) {
    if (q.kind === 'straddle') {
      const c = greeks(Object.assign({}, q, { kind: 'call' })), p = greeks(Object.assign({}, q, { kind: 'put' }));
      const out = {};
      for (const k of Object.keys(c)) out[k] = c[k] + p[k];
      return out;
    }
    const { price: S, strike: K, T, sigma, r } = q;
    const dq = q.q || 0;
    if (T <= 0 || sigma <= 0) {
      const itm = q.kind === 'call' ? S > K : S < K;
      return { delta: itm ? (q.kind === 'call' ? 1 : -1) : 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    const sq = sigma * Math.sqrt(T);
    const d1 = (Math.log(S / K) + (r - dq + sigma * sigma / 2) * T) / sq;
    const d2 = d1 - sq;
    const eq = Math.exp(-dq * T), er = Math.exp(-r * T);
    const call = q.kind === 'call';
    const later = blackScholes(q.kind, S, K, Math.max(0, T - 1 / 12), sigma, r, dq);
    return {
      delta: call ? eq * normCdf(d1) : -eq * normCdf(-d1),
      gamma: eq * normPdf(d1) / (S * sq),
      theta: later - blackScholes(q.kind, S, K, T, sigma, r, dq),
      vega: S * eq * normPdf(d1) * Math.sqrt(T) / 100,
      rho: (call ? K * T * er * normCdf(d2) : -K * T * er * normCdf(-d2)) / 100
    };
  }

  /** Chance the stock ends above x at expiry (log-normal, implied volatility, as brokers calculate it). */
  function probAbove(q, x) {
    if (x <= 0) return 1;
    if (q.T <= 0 || q.sigma <= 0) return q.price > x ? 1 : 0;
    const sq = q.sigma * Math.sqrt(q.T);
    return normCdf((Math.log(q.price / x) + (q.r - (q.q || 0) - q.sigma * q.sigma / 2) * q.T) / sq);
  }

  /** Probability of profit at expiry for a buyer ('buy', paying the ask) or a seller ('sell', collecting the bid). */
  function probProfit(q, side) {
    const K = q.strike;
    if (side === 'sell') {
      if (q.kind === 'call') return 1 - probAbove(q, K + q.bid);
      if (q.kind === 'put') return probAbove(q, K - q.bid);
      return probAbove(q, K - q.bid) - probAbove(q, K + q.bid);
    }
    if (q.kind === 'call') return probAbove(q, K + q.ask);
    if (q.kind === 'put') return 1 - probAbove(q, K - q.ask);
    return 1 - probAbove(q, K - q.ask) + probAbove(q, K + q.ask);
  }

  /** Chance the option finishes in the money (calls: above the strike; puts: below). */
  function probItm(q) {
    if (q.kind === 'call') return probAbove(q, q.strike);
    if (q.kind === 'put') return 1 - probAbove(q, q.strike);
    return 1;
  }

  function monthsLeft(state, o) { return Math.max(0, o.expiresRound - state.round); }

  /** What an option position would fetch if sold now (at the bid). */
  function optionBid(state, o) {
    const s = state.market.securities[o.secId];
    if (!s) return 0;
    const m = monthsLeft(state, o);
    if (m <= 0) return intrinsic(o.kind, s.price, o.strike) * o.shares;
    return quote(state, o.secId, o.kind, o.strike, m).bid * o.shares;
  }

  /** Fair (mid) value of an option position, used for net worth. */
  function optionValue(state, o) {
    const s = state.market.securities[o.secId];
    if (!s) return 0;
    const m = monthsLeft(state, o);
    if (m <= 0) return intrinsic(o.kind, s.price, o.strike) * o.shares;
    return quote(state, o.secId, o.kind, o.strike, m).fair * o.shares;
  }

  function optionLabel(o) {
    const kind = { call: 'Call', put: 'Put', straddle: 'Straddle' }[o.kind];
    return `${o.ticker} $${o.strike.toFixed(o.strike < 10 ? 2 : 0)} ${kind}`;
  }

  /** Educational summary of a prospective trade: cost, break-even, max loss/gain. */
  function describe(q, contracts) {
    const shares = contracts * CONTRACT;
    const cost = q.ask * shares;
    const K = q.strike;
    const prem = q.ask;
    const out = { cost, shares, maxLoss: cost };
    if (q.kind === 'call') {
      out.breakeven = [K + prem];
      out.maxGain = Infinity;
      out.story = `You profit if the price is above $${(K + prem).toFixed(2)} when the option expires. If it ends below $${K.toFixed(2)}, the option expires worthless and you lose the ${C().money(cost)} you paid.`;
    } else if (q.kind === 'put') {
      out.breakeven = [K - prem];
      out.maxGain = Math.max(0, (K - prem) * shares);
      out.story = `You profit if the price falls below $${Math.max(0, K - prem).toFixed(2)} by expiry. If it ends above $${K.toFixed(2)}, the option expires worthless and you lose the ${C().money(cost)} you paid.`;
    } else {
      out.breakeven = [Math.max(0, K - prem), K + prem];
      out.maxGain = Infinity;
      out.story = `A bet on a BIG move in either direction: you profit if the price ends below $${Math.max(0, K - prem).toFixed(2)} or above $${(K + prem).toFixed(2)}. If the price barely moves, you lose most of the ${C().money(cost)}.`;
    }
    return out;
  }

  /** Educational summary of selling (writing) a covered call or a cash-secured put. */
  function describeWrite(q, contracts) {
    const { money } = C();
    const shares = contracts * CONTRACT;
    const credit = q.bid * shares;
    const K = q.strike, S = q.price, prem = q.bid;
    const years = Math.max(1, q.months) / 12;
    const out = { credit, shares };
    if (q.kind === 'call') {
      out.collateral = 0;
      out.breakeven = [S - prem];
      out.maxGain = credit + Math.max(0, K - S) * shares;
      out.maxLoss = Math.max(0, (S - prem) * shares);
      out.yieldNow = credit / (S * shares);
      out.annualized = out.yieldNow / years;
      out.story = `You collect ${money(credit)} now for promising to sell ${shares.toLocaleString('en-US')} shares you own at $${K.toFixed(2)}. If the price ends above $${K.toFixed(2)}, your shares are sold at the strike — you keep the premium but miss any gain above it. If it ends below, the option expires worthless: you keep the premium and your shares. The shares are locked until then.`;
    } else {
      out.collateral = K * shares;
      out.breakeven = [K - prem];
      out.maxGain = credit;
      out.maxLoss = Math.max(0, (K - prem) * shares);
      out.yieldNow = credit / out.collateral;
      out.annualized = out.yieldNow / years;
      out.story = `You collect ${money(credit)} now for promising to buy ${shares.toLocaleString('en-US')} shares at $${K.toFixed(2)} if the price ends below that. ${money(out.collateral)} of your cash is set aside to pay for them. If the price ends above $${K.toFixed(2)}, you keep the premium and get the cash back. If it ends below, you buy the shares at $${K.toFixed(2)} — an effective cost of $${Math.max(0, K - prem).toFixed(2)} after the premium — even if they're worth much less.`;
    }
    return out;
  }

  // ------------------------------------------------------------------ trading
  function buyOption(state, p, secId, kind, strike, months, contracts) {
    const { cents, money, log, nextId } = C();
    const s = state.market.securities[secId];
    contracts = Math.floor(Number(contracts));
    months = Number(months);
    strike = Number(strike);
    if (!s) return { ok: false, msg: 'Unknown security.' };
    if (!['call', 'put', 'straddle'].includes(kind)) return { ok: false, msg: 'Unknown option type.' };
    if (!EXPIRIES.includes(months)) return { ok: false, msg: 'Pick an expiry of 1, 3 or 6 months.' };
    if (!strikes(s).includes(strike)) return { ok: false, msg: 'That strike price is no longer offered — prices have moved.' };
    if (!(contracts >= 1)) return { ok: false, msg: 'Enter how many contracts to buy.' };
    const q = quote(state, secId, kind, strike, months);
    const cost = cents(q.ask * contracts * CONTRACT);
    if (cost > p.cash + 0.001) return { ok: false, msg: `${contracts} contract${contracts > 1 ? 's' : ''} cost ${money(cost)}, but you have ${money(p.cash)}.` };
    p.cash = cents(p.cash - cost);
    const o = {
      id: nextId(state, 'o'), secId, ticker: s.ticker, kind, strike, contracts, shares: contracts * CONTRACT,
      cost, boughtRound: state.round, expiresRound: state.round + months
    };
    p.options.push(o);
    p.stats.optionTrades = (p.stats.optionTrades || 0) + 1;
    log(state, `${p.name} bought ${contracts} ${optionLabel(o)} contract${contracts > 1 ? 's' : ''} for ${money(cost)}.`, 'neutral', p.id);
    return { ok: true, msg: `Bought ${contracts} ${optionLabel(o)} contract${contracts > 1 ? 's' : ''} (${o.shares.toLocaleString('en-US')} shares) for ${money(cost)}, expiring in ${months} month${months > 1 ? 's' : ''}.` };
  }

  function sellOption(state, p, optionId) {
    const { cents, money, log } = C();
    const o = p.options.find((x) => x.id === optionId);
    if (!o) return { ok: false, msg: 'That option position is gone.' };
    const proceeds = cents(optionBid(state, o));
    const gain = proceeds - o.cost;
    p.cash = cents(p.cash + proceeds);
    p.options = p.options.filter((x) => x !== o);
    p.stats.realizedGains += gain;
    log(state, `${p.name} sold ${optionLabel(o)} for ${money(proceeds)}.`, 'neutral', p.id);
    return { ok: true, msg: `Sold your ${optionLabel(o)} for ${money(proceeds)} — ${gain >= 0 ? 'a profit' : 'a loss'} of ${money(Math.abs(gain))}.` };
  }

  /** Shares of a security that back covered calls you've sold (they can't be sold until the calls end). */
  function lockedShares(p, secId) {
    return (p.written || []).filter((o) => o.kind === 'call' && o.secId === secId).reduce((a, o) => a + o.shares, 0);
  }
  function freeShares(p, secId) {
    const h = p.holdings[secId];
    return Math.max(0, (h ? h.shares : 0) - lockedShares(p, secId));
  }

  function writtenLabel(o) {
    return `${o.ticker} $${o.strike.toFixed(o.strike < 10 ? 2 : 0)} ${o.kind === 'call' ? 'covered call' : 'cash-secured put'}`;
  }

  /** Sell (write) a covered call or a cash-secured put and collect the premium at the bid. */
  function writeOption(state, p, secId, kind, strike, months, contracts) {
    const { cents, money, log, nextId } = C();
    const s = state.market.securities[secId];
    contracts = Math.floor(Number(contracts));
    months = Number(months);
    strike = Number(strike);
    if (!s) return { ok: false, msg: 'Unknown security.' };
    if (!WRITE_KINDS.includes(kind)) return { ok: false, msg: 'You can sell covered calls and cash-secured puts. (A straddle is a call and a put — sell them one at a time.)' };
    if (!EXPIRIES.includes(months)) return { ok: false, msg: 'Pick an expiry of 1, 3 or 6 months.' };
    if (!strikes(s).includes(strike)) return { ok: false, msg: 'That strike price is no longer offered — prices have moved.' };
    if (!(contracts >= 1)) return { ok: false, msg: 'Enter how many contracts to sell.' };
    const shares = contracts * CONTRACT;
    const q = quote(state, secId, kind, strike, months);
    const credit = cents(q.bid * shares);
    if (credit < 1) return { ok: false, msg: 'This option is worth next to nothing, so there\'s no premium to collect. Try a strike closer to today\'s price or a later expiry.' };
    if (kind === 'call') {
      const free = freeShares(p, secId), locked = lockedShares(p, secId);
      if (free < shares) {
        return { ok: false, msg: `Covered calls only: each contract must be backed by 100 ${s.ticker} shares you own. ${contracts} contract${contracts > 1 ? 's need' : ' needs'} ${shares.toLocaleString('en-US')} shares; you have ${free.toLocaleString('en-US')} free${locked ? ` (${locked.toLocaleString('en-US')} already back other calls)` : ''}. Buy shares in the Stocks tab first.` };
      }
    }
    const collateral = kind === 'put' ? cents(strike * shares) : 0;
    if (collateral > p.cash + credit + 0.001) {
      return { ok: false, msg: `A cash-secured put sets aside the cash to buy the shares: ${money(collateral)} (strike × ${shares.toLocaleString('en-US')} shares). With the ${money(credit)} premium you'd only have ${money(p.cash + credit)}.` };
    }
    p.cash = cents(p.cash + credit - collateral);
    const o = {
      id: nextId(state, 'w'), secId, ticker: s.ticker, kind, strike, contracts, shares, credit, collateral,
      priceAtOpen: s.price, openedRound: state.round, expiresRound: state.round + months
    };
    (p.written || (p.written = [])).push(o);
    p.stats.optionTrades = (p.stats.optionTrades || 0) + 1;
    log(state, `${p.name} sold ${contracts} ${writtenLabel(o)} contract${contracts > 1 ? 's' : ''} for ${money(credit)}.`, 'neutral', p.id);
    const hold = kind === 'call' ? `${shares.toLocaleString('en-US')} of your ${s.ticker} shares are locked until it ends` : `${money(collateral)} is set aside as collateral`;
    return { ok: true, msg: `Sold ${contracts} ${writtenLabel(o)} contract${contracts > 1 ? 's' : ''} and collected ${money(credit)}. ${hold}; it ends in month ${o.expiresRound}.` };
  }

  /** What it costs to buy back a sold option now (at the ask). */
  function writtenAsk(state, o) {
    const s = state.market.securities[o.secId];
    if (!s) return 0;
    const m = monthsLeft(state, o);
    if (m <= 0) return intrinsic(o.kind, s.price, o.strike) * o.shares;
    return quote(state, o.secId, o.kind, o.strike, m).ask * o.shares;
  }

  /** Buy back (close) an option you sold. */
  function buyBackOption(state, p, id) {
    const { cents, money, log } = C();
    const o = (p.written || []).find((x) => x.id === id);
    if (!o) return { ok: false, msg: 'That position is gone.' };
    const cost = cents(writtenAsk(state, o));
    if (cost > p.cash + o.collateral + 0.001) return { ok: false, msg: `Buying it back costs ${money(cost)}, but you have ${money(p.cash + o.collateral)} (counting the collateral it would free up). Sell something first.` };
    p.cash = cents(p.cash + o.collateral - cost);
    p.written = p.written.filter((x) => x !== o);
    const gain = o.credit - cost;
    p.stats.realizedGains += gain;
    log(state, `${p.name} bought back ${writtenLabel(o)} for ${money(cost)}.`, 'neutral', p.id);
    return { ok: true, msg: `Bought back your ${writtenLabel(o)} for ${money(cost)} — ${gain >= 0 ? 'a profit' : 'a loss'} of ${money(Math.abs(gain))} after the ${money(o.credit)} premium.${o.collateral ? ` ${money(o.collateral)} of collateral is back in your cash.` : ' Your shares are unlocked.'}` };
  }

  function shortSell(state, p, secId, shares) {
    const { cents, money, log } = C();
    const s = state.market.securities[secId];
    shares = Math.floor(Number(shares));
    if (!s) return { ok: false, msg: 'Unknown security.' };
    if (!(shares >= 1)) return { ok: false, msg: 'Enter how many shares to short.' };
    const value = cents(shares * s.price);
    const margin = cents(value * SHORT_MARGIN);
    if (margin > p.cash + 0.001) return { ok: false, msg: `Shorting ${shares.toLocaleString('en-US')} shares needs a ${money(margin)} margin deposit, but you have ${money(p.cash)}. You can short up to ${Math.floor(p.cash / (s.price * SHORT_MARGIN)).toLocaleString('en-US')}.` };
    p.cash = cents(p.cash - margin);
    const sh = p.shorts[secId] || (p.shorts[secId] = { shares: 0, proceeds: 0, collateral: 0, openedRound: state.round });
    sh.shares += shares;
    sh.proceeds = cents(sh.proceeds + value);
    sh.collateral = cents(sh.collateral + value + margin);
    log(state, `${p.name} shorted ${shares.toLocaleString('en-US')} ${s.ticker} @ $${s.price.toFixed(2)}.`, 'neutral', p.id);
    return { ok: true, msg: `Shorted ${shares.toLocaleString('en-US')} ${s.ticker} at $${s.price.toFixed(2)}. ${money(value + margin)} is held as collateral (the sale plus your ${money(margin)} deposit). You profit if ${s.ticker} falls.` };
  }

  /** Buy back shorted shares. Returns the realized gain on the covered part. */
  function closeShort(state, p, secId, shares, price) {
    const { cents } = C();
    const sh = p.shorts[secId];
    const frac = shares / sh.shares;
    const release = cents(sh.collateral * frac);
    const proceedsPart = cents(sh.proceeds * frac);
    const cost = cents(shares * price);
    p.cash = cents(p.cash + release - cost);
    sh.shares -= shares;
    sh.collateral = cents(sh.collateral - release);
    sh.proceeds = cents(sh.proceeds - proceedsPart);
    if (sh.shares <= 0) delete p.shorts[secId];
    const gain = proceedsPart - cost;
    p.stats.realizedGains += gain;
    return { gain, cost, release };
  }

  function coverShort(state, p, secId, shares) {
    const { money, log } = C();
    const s = state.market.securities[secId];
    const sh = p.shorts[secId];
    shares = Math.floor(Number(shares));
    if (!s || !sh) return { ok: false, msg: 'You have no short position there.' };
    if (!(shares >= 1)) return { ok: false, msg: 'Enter how many shares to buy back.' };
    if (shares > sh.shares) return { ok: false, msg: `You are only short ${sh.shares.toLocaleString('en-US')} shares.` };
    const r = closeShort(state, p, secId, shares, s.price);
    log(state, `${p.name} covered ${shares.toLocaleString('en-US')} ${s.ticker} short @ $${s.price.toFixed(2)}.`, 'neutral', p.id);
    return { ok: true, msg: `Bought back ${shares.toLocaleString('en-US')} ${s.ticker} for ${money(r.cost)} — ${r.gain >= 0 ? 'a profit' : 'a loss'} of ${money(Math.abs(r.gain))} on the short.` };
  }

  function borrowRate(s) { return s.penny || s.crypto ? 0.015 : s.vol > 0.1 ? 0.006 : 0.0025; }

  /** Monthly cost of holding short positions: borrow fees + dividends owed to the lender. */
  function shortCarry(state, p) {
    let t = 0;
    for (const id in p.shorts || {}) {
      const s = state.market.securities[id];
      const sh = p.shorts[id];
      if (s) t += sh.shares * (s.price * borrowRate(s) + s.div);
    }
    return t;
  }

  function shortLiability(state, p) {
    let t = 0;
    for (const id in p.shorts || {}) {
      const s = state.market.securities[id];
      if (s) t += p.shorts[id].shares * s.price;
    }
    return t;
  }

  /** Cash held as collateral: short sales plus cash-secured puts. */
  function shortCollateral(p) {
    let t = 0;
    for (const id in p.shorts || {}) t += p.shorts[id].collateral;
    for (const o of p.written || []) t += o.collateral || 0;
    return t;
  }

  /** What the options you've sold are worth (a liability: you'd have to pay this to close them). */
  function writtenValue(state, p) {
    return (p.written || []).reduce((a, o) => a + optionValue(state, o), 0);
  }

  /** Price at which a short position gets a margin call. */
  function marginCallPrice(sh) { return sh.collateral / MAINTENANCE / sh.shares; }

  /**
   * Payday processing: expire options, charge short carry, enforce margin calls.
   * Returns { optionCash, carry, popups }.
   */
  function settle(state, p, notes) {
    const { cents, money, log } = C();
    const popups = [];
    let optionCash = 0;
    for (const o of (p.options || []).slice()) {
      if (state.round < o.expiresRound) continue;
      const s = state.market.securities[o.secId];
      const px = s ? s.price : 0;
      const pay = cents(intrinsic(o.kind, px, o.strike) * o.shares);
      const gain = pay - o.cost;
      optionCash += pay;
      p.stats.realizedGains += gain;
      p.options = p.options.filter((x) => x !== o);
      const label = optionLabel(o);
      const text = pay > 0
        ? `${o.ticker} finished at $${px.toFixed(2)}, so your ${label} expired in the money and paid ${money(pay)}. You had paid ${money(o.cost)} — ${gain >= 0 ? 'a profit' : 'a loss'} of ${money(Math.abs(gain))}.`
        : `${o.ticker} finished at $${px.toFixed(2)}, so your ${label} expired worthless. The ${money(o.cost)} premium is gone.`;
      popups.push({
        icon: pay > o.cost ? '🎯' : '⌛', tone: gain >= 0 ? 'good' : 'bad',
        title: `Option expired: ${label}`, text,
        lesson: 'Options are "wasting assets": as time runs out, the chance of a big move shrinks, so their value decays. Most options bought by small investors expire worthless.'
      });
      log(state, `${p.name}'s ${label} expired (${pay > 0 ? `paid ${money(pay)}` : 'worthless'}).`, gain >= 0 ? 'good' : 'bad', p.id);
    }

    // Options you sold: keep the premium; deliver or receive shares if they end in the money.
    let collateralBack = 0, calledAway = 0;
    for (const o of (p.written || []).slice()) {
      if (state.round < o.expiresRound) continue;
      const s = state.market.securities[o.secId];
      const px = s ? s.price : 0;
      p.written = p.written.filter((x) => x !== o);
      p.stats.realizedGains += o.credit;
      const label = writtenLabel(o);
      const sh = o.shares.toLocaleString('en-US');
      let text, tone = 'good', icon = '💰';
      if (o.kind === 'put' && px < o.strike) {
        const h = p.holdings[o.secId] || (p.holdings[o.secId] = { shares: 0, costBasis: 0 });
        h.shares += o.shares;
        h.costBasis = cents(h.costBasis + o.collateral);
        const paper = (px - o.strike) * o.shares;
        text = `${o.ticker} finished at $${px.toFixed(2)}, below your $${o.strike.toFixed(2)} strike, so you were assigned: your ${money(o.collateral)} of collateral bought ${sh} shares at the strike. They're worth ${money(px * o.shares)} today (${money(Math.abs(paper))} less), but you keep the ${money(o.credit)} premium — ${paper + o.credit >= 0 ? 'still a profit' : 'a net loss'} of ${money(Math.abs(paper + o.credit))} so far.`;
        tone = paper + o.credit >= 0 ? 'good' : 'bad'; icon = '📥';
      } else if (o.kind === 'put') {
        collateralBack += o.collateral;
        text = `${o.ticker} finished at $${px.toFixed(2)}, above your $${o.strike.toFixed(2)} strike, so the put expired worthless. You keep the whole ${money(o.credit)} premium and your ${money(o.collateral)} of collateral is back in your cash.`;
      } else if (px > o.strike) {
        const h = p.holdings[o.secId];
        const have = h ? Math.min(h.shares, o.shares) : 0;
        if (have > 0) {
          const basis = cents(h.costBasis * have / h.shares);
          h.shares -= have;
          h.costBasis = cents(h.costBasis - basis);
          if (h.shares <= 0) delete p.holdings[o.secId];
          p.stats.realizedGains += have * o.strike - basis;
          calledAway += cents(have * o.strike);
        }
        const missing = o.shares - have; // shares are locked, so this only happens in odd cases
        if (missing > 0) { const owe = cents(missing * (px - o.strike)); calledAway -= owe; p.stats.realizedGains -= owe; }
        const missed = (px - o.strike) * o.shares;
        text = `${o.ticker} finished at $${px.toFixed(2)}, above your $${o.strike.toFixed(2)} strike, so your ${sh} shares were "called away": sold at the strike for ${money(o.strike * o.shares)}. You keep the ${money(o.credit)} premium, but gave up ${money(missed)} of gains above the strike.`;
        tone = missed > o.credit ? 'neutral' : 'good'; icon = '📤';
      } else {
        text = `${o.ticker} finished at $${px.toFixed(2)}, below your $${o.strike.toFixed(2)} strike, so the call expired worthless. You keep the ${money(o.credit)} premium, and your shares are unlocked.`;
      }
      popups.push({
        icon, tone, title: `Option you sold ended: ${label}`, text,
        lesson: 'Selling options is like selling insurance: time decay pays you a little almost every month, but every so often you have to pay out. Covered calls trade away big upside for steady income; cash-secured puts are a way to get paid while waiting to buy a stock at a lower price.'
      });
      log(state, `${p.name}'s ${label} ended (${o.kind === 'put' ? (px < o.strike ? 'assigned' : 'expired') : (px > o.strike ? 'shares called away' : 'expired')}).`, tone === 'bad' ? 'bad' : 'good', p.id);
    }

    const carry = cents(shortCarry(state, p));
    for (const id of Object.keys(p.shorts || {})) {
      const s = state.market.securities[id];
      const sh = p.shorts[id];
      if (!s) continue;
      if (sh.shares * s.price * MAINTENANCE > sh.collateral) {
        const shares = sh.shares;
        const r = closeShort(state, p, id, shares, s.price);
        const shortfall = Math.max(0, r.cost - r.release);
        popups.push({
          icon: '🚨', tone: 'bad', title: `Margin call: ${s.ticker}`,
          text: `${s.ticker} rose to $${s.price.toFixed(2)}, and your collateral no longer covered the risk. Your broker forced you to buy back all ${shares.toLocaleString('en-US')} shares for ${money(r.cost)}. Loss on the short: ${money(Math.abs(r.gain))}.${shortfall > 0 ? ` Your collateral fell ${money(shortfall)} short, which came out of your cash.` : ''}`,
          lesson: 'A stock can only fall to $0, but it can rise without limit — so a short seller\'s possible loss is unlimited. Margin calls force you to sell at the worst moment.'
        });
        log(state, `${p.name} got a margin call on their ${s.ticker} short (${money(r.gain)}).`, 'bad', p.id);
      }
    }
    if (notes && carry > 0) notes.push(`📉 Your short positions cost ${money(carry)} this month in borrow fees and dividends owed to the share lender.`);
    return { optionCash, carry, popups, collateralBack, calledAway };
  }

  /** Called by the market when a security splits k-for-1. */
  function applySplit(state, id, k) {
    for (const p of state.players) {
      for (const o of (p.options || []).concat(p.written || [])) if (o.secId === id) { o.shares *= k; o.strike = Math.round(o.strike / k * 10000) / 10000; }
      if (p.shorts && p.shorts[id]) p.shorts[id].shares *= k;
    }
  }

  /** Called by the market when a company goes bankrupt (price → 0) before it is replaced. */
  function applyBankruptcy(state, id) {
    const { cents, money, log } = C();
    for (const p of state.players) {
      for (const o of (p.options || []).slice()) {
        if (o.secId !== id) continue;
        const pay = cents(intrinsic(o.kind, 0, o.strike) * o.shares);
        p.cash = cents(p.cash + pay);
        p.stats.realizedGains += pay - o.cost;
        p.options = p.options.filter((x) => x !== o);
        log(state, `${p.name}'s ${optionLabel(o)} settled at $0 after the bankruptcy: ${pay > 0 ? `paid ${money(pay)}` : 'worthless'}.`, pay > o.cost ? 'good' : 'bad', p.id);
      }
      for (const o of (p.written || []).slice()) {
        if (o.secId !== id) continue;
        // Calls: worthless. Puts: the collateral buys shares that are now worth nothing.
        p.stats.realizedGains += o.credit - (o.kind === 'put' ? o.collateral : 0);
        p.written = p.written.filter((x) => x !== o);
        log(state, `${p.name}'s ${writtenLabel(o)} ended with the bankruptcy: ${o.kind === 'put' ? `the ${money(o.collateral)} collateral bought shares that are now worthless` : 'it expired worthless'}.`, o.kind === 'put' ? 'bad' : 'good', p.id);
      }
      if (p.shorts && p.shorts[id]) {
        const sh = p.shorts[id];
        const r = closeShort(state, p, id, sh.shares, 0);
        log(state, `${p.name}'s short on the bankrupt company closed at $0 — a profit of ${money(r.gain)}.`, 'good', p.id);
      }
    }
  }

  MMS.Options = {
    CONTRACT, EXPIRIES, SHORT_MARGIN, MAINTENANCE, WRITE_KINDS, VOL_PREMIUM,
    normCdf, normPdf, blackScholes, intrinsic, pricingVol, impliedVol, strikes, quote, greeks, probAbove, probProfit, probItm,
    describe, describeWrite, monthsLeft,
    optionBid, optionValue, optionLabel, buyOption, sellOption, shortSell, coverShort,
    lockedShares, freeShares, writtenLabel, writeOption, writtenAsk, writtenValue, buyBackOption,
    borrowRate, shortCarry, shortLiability, shortCollateral, marginCallPrice, settle, applySplit, applyBankruptcy
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = MMS.Options;
})(typeof window !== 'undefined' ? window : globalThis);
