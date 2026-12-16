/*
 * ui.js — Renders the game in the browser and wires up every button.
 * All game rules live in the engine; this file only draws state and forwards clicks.
 */
(function () {
  'use strict';
  const { Engine: E, Core: C, Data: D, Market: M, Deals, Options: O, AI, Trade: T, Savings: SV } = window.MMS;
  const SAVE_KEY = 'mms.save.v1';
  const SETUP_KEY = 'mms.setup.v1';
  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal-root');
  const $toasts = document.getElementById('toast-root');
  const $tip = document.getElementById('tooltip');

  let S = null; // the game state
  const ui = {
    screen: 'title',
    tab: 'month',
    showPayday: false,
    modal: null,
    intro: false,
    review: false,
    chartMetric: 'netWorth',
    logFilter: 'all',
    expand: {},
    opt: { sec: 'idx', kind: 'call', strike: 2, months: 3, contracts: 1 }, // kind: call, put, straddle, wcall, wput or short
    dealView: null, // id of the deal whose pop-up is showing the player's financial statement
    cd: { id: 'online-12', payout: 'monthly', amount: '' },
    trade: null,    // the trade being put together in the Trade tab (see tradeDraft)
    botRecap: [],   // recent computer turns, each tagged with a sequence number
    recapSeen: {},  // person id → last recap sequence they've seen
    recapSeq: 0,
    setup: loadSetup()
  };

  // ================================================================ formatting
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  function money(n, dp) {
    if (!Number.isFinite(n)) return '—';
    dp = dp || 0;
    const abs = Math.abs(n);
    const s = '$' + abs.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    return (n < 0 && abs >= (dp ? 0.005 : 0.5) ? '−' : '') + s;
  }
  function signed(n) {
    if (!Number.isFinite(n)) return '—';
    const r = Math.round(n);
    return (r > 0 ? '+' : r < 0 ? '−' : '') + '$' + Math.abs(r).toLocaleString('en-US');
  }
  function compact(n) {
    const abs = Math.abs(n), sign = n < 0 ? '−' : '';
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(abs >= 1e7 ? 1 : 2)}M`;
    if (abs >= 1e4) return `${sign}$${Math.round(abs / 1e3)}k`;
    return money(n);
  }
  const pct = (x, dp = 1) => `${(x * 100).toFixed(dp)}%`;
  const spct = (x, dp = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(dp)}%`;
  const toneOf = (n) => (n > 0.0001 ? 'pos' : n < -0.0001 ? 'neg' : '');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const tip = (text) => `<span class="tip" tabindex="0" role="img" aria-label="${esc(text)}" data-tip="${esc(text)}">?</span>`;
  const mult = () => S.settings.freedomMultiple;
  const fmtMult = (x) => `${Number(x).toString()}×`;
  const botLevel = (p) => (p && p.bot ? AI.LEVELS[p.bot.level] || AI.LEVELS.normal : null);
  const botTag = (p) => (p && p.bot ? ` <span class="bot-tag" data-tip="${esc(`Computer opponent · ${botLevel(p).name}: ${botLevel(p).desc}`)}">🤖 ${esc(botLevel(p).label)}</span>` : '');

  // ================================================================ storage
  function save() {
    if (!S) return;
    try { localStorage.setItem(SAVE_KEY, E.serialize(S)); } catch (e) { /* storage unavailable (e.g. private mode) */ }
  }
  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? E.deserialize(raw) : null;
    } catch (e) { return null; }
  }
  function clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ } }
  function defaultSetup() {
    return {
      players: [0, 1].map((i) => ({ name: `Player ${i + 1}`, emoji: D.AVATARS[i], color: D.COLORS[i] })),
      timeLimit: 0, handoff: true, multiple: 2, seed: ''
    };
  }
  function loadSetup() {
    try {
      const s = JSON.parse(localStorage.getItem(SETUP_KEY));
      if (s && Array.isArray(s.players) && s.players.length) return Object.assign(defaultSetup(), s);
    } catch (e) { /* ignore */ }
    return defaultSetup();
  }
  function saveSetup() { try { localStorage.setItem(SETUP_KEY, JSON.stringify(ui.setup)); } catch (e) { /* ignore */ } }

  // ================================================================ toasts & tooltip
  function toast(msg, tone) {
    if (!msg) return;
    const el = document.createElement('div');
    el.className = `toast ${tone || ''}`;
    el.textContent = msg;
    $toasts.appendChild(el);
    setTimeout(() => el.classList.add('leaving'), 5200);
    setTimeout(() => el.remove(), 5600);
  }

  function showTip(target, build) {
    $tip.replaceChildren();
    if (typeof build === 'string') $tip.textContent = build; else build($tip);
    $tip.hidden = false;
    const r = target.getBoundingClientRect ? target.getBoundingClientRect() : target;
    const tw = $tip.offsetWidth, th = $tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2;
    let y = r.top - th - 10;
    if (y < 8) y = r.bottom + 10;
    x = Math.max(8, Math.min(window.innerWidth - tw - 8, x));
    $tip.style.left = `${x + window.scrollX}px`;
    $tip.style.top = `${y + window.scrollY}px`;
  }
  function hideTip() { $tip.hidden = true; }

  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t) showTip(t, t.dataset.tip);
  });
  document.addEventListener('mouseout', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t) showTip(t, t.dataset.tip);
  });
  document.addEventListener('focusout', (e) => { if (e.target.closest('[data-tip]')) hideTip(); });

  // ================================================================ charts
  const charts = {};

  function niceTicks(min, max, count) {
    const span = max - min || 1;
    const step0 = span / Math.max(1, count - 1);
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const norm = step0 / mag;
    const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    const ticks = [];
    for (let v = Math.floor(min / step) * step; v <= Math.ceil(max / step) * step + step / 2; v += step) ticks.push(Math.round(v / step) * step);
    return ticks;
  }

  function sparkline(values, w, h) {
    w = w || 112; h = h || 30;
    if (!values || values.length < 2) return '';
    const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    const pts = values.map((v, i) => `${(2 + i / (values.length - 1) * (w - 4)).toFixed(1)},${(h - 3 - (v - min) / span * (h - 6)).toFixed(1)}`).join(' ');
    const up = values[values.length - 1] >= values[0];
    return `<svg class="spark ${up ? 'up' : 'down'}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}"/></svg>`;
  }

  /**
   * Multi-line chart with a crosshair tooltip.
   * series: [{ name, color, values: [{ x, y }] }]
   */
  function lineChart(id, series, o) {
    o = o || {};
    const W = 720, H = o.height || 260;
    const endLabels = series.length > 1 && series.length <= 4;
    const padL = 62, padR = endLabels ? 112 : 18, padT = 14, padB = 30;
    const xs = Array.from(new Set(series.flatMap((s) => s.values.map((v) => v.x)))).sort((a, b) => a - b);
    if (!xs.length) return '<p class="muted">Not enough history yet.</p>';
    const ys = series.flatMap((s) => s.values.map((v) => v.y));
    if (o.ref != null) ys.push(o.ref.y);
    let yMin = Math.min(...ys), yMax = Math.max(...ys);
    if (o.zero) yMin = Math.min(0, yMin);
    if (yMin === yMax) { yMin -= 1; yMax += 1; }
    const ticks = niceTicks(yMin, yMax, 5);
    yMin = ticks[0]; yMax = ticks[ticks.length - 1];
    const xMin = xs[0], xMax = xs[xs.length - 1] === xs[0] ? xs[0] + 1 : xs[xs.length - 1];
    const sx = (x) => padL + (x - xMin) / (xMax - xMin) * (W - padL - padR);
    const sy = (y) => padT + (1 - (y - yMin) / (yMax - yMin)) * (H - padT - padB);
    const yFmt = o.yFmt || ((v) => compact(v));
    const xFmt = o.xFmt || ((v) => String(v));

    let g = '';
    for (const t of ticks) {
      g += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${sy(t)}" y2="${sy(t)}"/>`;
      g += `<text class="axis-label" x="${padL - 8}" y="${sy(t) + 4}" text-anchor="end">${esc(yFmt(t))}</text>`;
    }
    const base = yMin <= 0 && yMax >= 0 ? 0 : yMin;
    g += `<line class="baseline" x1="${padL}" x2="${W - padR}" y1="${sy(base)}" y2="${sy(base)}"/>`;
    const nLabels = Math.min(6, xs.length);
    for (let i = 0; i < nLabels; i++) {
      const x = xs[Math.round(i * (xs.length - 1) / Math.max(1, nLabels - 1))];
      g += `<text class="axis-label" x="${sx(x)}" y="${H - 8}" text-anchor="middle">${esc(xFmt(x))}</text>`;
    }
    if (o.ref) {
      g += `<line class="refline" x1="${padL}" x2="${W - padR}" y1="${sy(o.ref.y)}" y2="${sy(o.ref.y)}"/>`;
      g += `<text class="axis-label ref" x="${padL + 6}" y="${sy(o.ref.y) - 6}">${esc(o.ref.label)}</text>`;
    }
    for (const s of series) {
      if (!s.values.length) continue;
      const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${sx(v.x).toFixed(1)},${sy(v.y).toFixed(1)}`).join('');
      if (o.area && series.length === 1) {
        const first = s.values[0], last = s.values[s.values.length - 1];
        g += `<path class="area" fill="${s.color}" d="${d}L${sx(last.x).toFixed(1)},${sy(base)}L${sx(first.x).toFixed(1)},${sy(base)}Z"/>`;
      }
      g += `<path class="series-line" stroke="${s.color}" d="${d}"/>`;
    }
    if (endLabels) {
      const labels = series.filter((s) => s.values.length).map((s) => ({ s, y: sy(s.values[s.values.length - 1].y), x: sx(s.values[s.values.length - 1].x) }));
      labels.sort((a, b) => a.y - b.y);
      for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 15) labels[i].y = labels[i - 1].y + 15;
      const over = labels.length ? labels[labels.length - 1].y - (H - padB - 4) : 0;
      if (over > 0) labels.forEach((l) => { l.y -= over; });
      labels.forEach((l) => { l.y = Math.max(padT + 6, l.y); });
      for (const l of labels) {
        g += `<line class="label-key" x1="${l.x + 6}" x2="${l.x + 16}" y1="${l.y}" y2="${l.y}" stroke="${l.s.color}"/>`;
        g += `<text class="direct-label" x="${l.x + 20}" y="${l.y + 4}">${esc(l.s.name)}</text>`;
      }
    }
    g += `<g class="hover-layer" data-hover="${id}" visibility="hidden"><line class="crosshair" y1="${padT}" y2="${H - padB}"/>`;
    series.forEach((s, i) => { g += `<circle class="hover-dot" data-i="${i}" r="4.5" fill="${s.color}"/>`; });
    g += '</g>';
    g += `<rect class="hit" data-chart="${id}" x="${padL}" y="${padT}" width="${W - padL - padR}" height="${H - padT - padB}" tabindex="0" aria-label="${esc(o.label || 'chart')} — use arrow keys to read values"/>`;
    charts[id] = { series, xs, sx, sy, W, yFmt, xFmt, idx: xs.length - 1 };
    const legend = series.length > 1
      ? `<div class="legend">${series.map((s) => `<span class="legend-item"><svg width="16" height="8" aria-hidden="true"><line x1="1" x2="15" y1="4" y2="4" stroke="${s.color}" stroke-width="2.5" stroke-linecap="round"/></svg>${esc(s.name)}</span>`).join('')}</div>`
      : '';
    return `<div class="chart-wrap">${legend}<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || 'chart')}">${g}</svg></div>`;
  }

  function chartReadout(rect, idx, clientX, clientY) {
    const id = rect.dataset.chart;
    const ch = charts[id];
    if (!ch) return;
    ch.idx = idx;
    const x = ch.xs[idx];
    const layer = rect.ownerSVGElement.querySelector(`[data-hover="${id}"]`);
    layer.setAttribute('visibility', 'visible');
    const cl = layer.querySelector('.crosshair');
    cl.setAttribute('x1', ch.sx(x)); cl.setAttribute('x2', ch.sx(x));
    const rows = [];
    ch.series.forEach((s, i) => {
      const dot = layer.querySelector(`.hover-dot[data-i="${i}"]`);
      const pt = s.values.find((v) => v.x === x);
      if (pt) {
        dot.setAttribute('cx', ch.sx(x)); dot.setAttribute('cy', ch.sy(pt.y)); dot.setAttribute('visibility', 'visible');
        rows.push({ s, y: pt.y });
      } else dot.setAttribute('visibility', 'hidden');
    });
    rows.sort((a, b) => b.y - a.y);
    const anchor = clientX != null ? { left: clientX, right: clientX, top: clientY - 8, bottom: clientY + 8, width: 0 } : rect.getBoundingClientRect();
    showTip(anchor, (el) => {
      const h = document.createElement('div');
      h.className = 'tt-head';
      h.textContent = ch.xFmt(x);
      el.appendChild(h);
      for (const r of rows) {
        const row = document.createElement('div');
        row.className = 'tt-row';
        const key = document.createElement('span');
        key.className = 'tt-key';
        key.style.background = r.s.color;
        const v = document.createElement('b');
        v.textContent = ch.yFmt(r.y);
        const n = document.createElement('span');
        n.className = 'tt-name';
        n.textContent = r.s.name;
        row.append(key, v, n);
        el.appendChild(row);
      }
    });
  }

  function nearestIndex(ch, rect, clientX) {
    const box = rect.ownerSVGElement.getBoundingClientRect();
    const vx = (clientX - box.left) / box.width * ch.W;
    let best = 0, bd = Infinity;
    ch.xs.forEach((x, i) => { const d = Math.abs(ch.sx(x) - vx); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  document.addEventListener('pointermove', (e) => {
    const rect = e.target.closest && e.target.closest('rect.hit');
    if (!rect) return;
    const ch = charts[rect.dataset.chart];
    if (ch) chartReadout(rect, nearestIndex(ch, rect, e.clientX), e.clientX, e.clientY);
  });
  document.addEventListener('pointerout', (e) => {
    const rect = e.target.closest && e.target.closest('rect.hit');
    if (!rect) return;
    const layer = rect.ownerSVGElement.querySelector(`[data-hover="${rect.dataset.chart}"]`);
    if (layer) layer.setAttribute('visibility', 'hidden');
    hideTip();
  });
  document.addEventListener('keydown', (e) => {
    const rect = e.target.closest && e.target.closest('rect.hit');
    if (!rect || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const ch = charts[rect.dataset.chart];
    if (!ch) return;
    e.preventDefault();
    let i = ch.idx;
    if (e.key === 'ArrowLeft') i = Math.max(0, i - 1);
    if (e.key === 'ArrowRight') i = Math.min(ch.xs.length - 1, i + 1);
    if (e.key === 'Home') i = 0;
    if (e.key === 'End') i = ch.xs.length - 1;
    chartReadout(rect, i);
  });
  document.addEventListener('focusin', (e) => {
    const rect = e.target.closest && e.target.closest('rect.hit');
    if (rect && charts[rect.dataset.chart]) chartReadout(rect, charts[rect.dataset.chart].idx);
  });

  // Allocation bar (100% stacked, fixed color per category).
  const ALLOC_COLORS = { cash: D.COLORS[0], stocks: D.COLORS[1], realestate: D.COLORS[2], business: D.COLORS[3], notes: D.COLORS[4], collect: D.COLORS[5], home: D.COLORS[6], options: D.COLORS[7], cds: '#5fb3c4' };
  function allocationBar(parts) {
    const total = parts.reduce((a, p) => a + Math.max(0, p.value), 0);
    if (total <= 0) return '';
    const segs = parts.filter((p) => p.value > 0).map((p) => {
      const share = p.value / total;
      return `<div class="seg" style="flex:${share};background:${p.color}" data-tip="${esc(`${p.label}: ${money(p.value)} (${pct(share, 0)})`)}" tabindex="0"></div>`;
    }).join('');
    const legend = parts.filter((p) => p.value > 0).map((p) => `<span class="legend-item"><span class="legend-box" style="background:${p.color}"></span>${esc(p.label)} <b>${pct(p.value / total, 0)}</b> <span class="muted">${compact(p.value)}</span></span>`).join('');
    return `<div class="alloc">${segs}</div><div class="legend">${legend}</div>`;
  }

  // ================================================================ title / setup screen
  const setupHumans = () => ui.setup.players.filter((pl) => !pl.bot).length;
  function playerRow(pl, i) {
    const lastHuman = !pl.bot && setupHumans() <= 1;
    const opt = (v, label) => `<option value="${v}" ${(pl.bot || '') === v ? 'selected' : ''}>${label}</option>`;
    return `<div class="prow ${pl.bot ? 'is-bot' : ''}">
      <button class="avatar-btn" data-action="setup-emoji" data-i="${i}" style="--pc:${pl.color}" aria-label="Change avatar">${esc(pl.emoji)}</button>
      <input class="pname" data-i="${i}" value="${esc(pl.name)}" maxlength="24" aria-label="Player ${i + 1} name">
      <select class="ptype" data-i="${i}" aria-label="Who controls ${esc(pl.name)}" ${lastHuman ? 'disabled data-tip="At least one person has to play"' : ''}>
        ${opt('', '🧑 Person')}${AI.LEVEL_IDS.map((id) => opt(id, `🤖 Bot · ${AI.LEVELS[id].label}`)).join('')}
      </select>
      <button class="swatch" data-action="setup-color" data-i="${i}" style="background:${pl.color}" aria-label="Change color" data-tip="Change color"></button>
      ${ui.setup.players.length > 1 && !lastHuman ? `<button class="btn icon" data-action="setup-remove" data-i="${i}" aria-label="Remove player">✕</button>` : '<span class="icon-spacer"></span>'}
    </div>`;
  }

  function renderTitle() {
    const saved = loadSave();
    const st = ui.setup;
    const sel = (v, cur) => (String(v) === String(cur) ? 'selected' : '');
    $app.innerHTML = `
    <div class="title-wrap">
      <header class="hero">
        <div class="hero-logo" aria-hidden="true">💰</div>
        <h1>Money Making Simulator</h1>
        <p class="tagline">Turn a paycheck into passive income, escape the 9-to-5, and race your friends to <strong>financial freedom</strong>.</p>
      </header>
      ${saved ? `<section class="card resume">
        <div><div class="eyebrow">Saved game</div>
        <div class="resume-title">Month ${saved.round} · ${saved.players.map((p) => `${esc(p.emoji)} ${esc(p.name)}${p.bot ? ' 🤖' : ''}`).join(', ')}</div></div>
        <div class="btn-row"><button class="btn primary" data-action="resume">▶ Continue</button><button class="btn ghost" data-action="discard-save">Discard</button></div>
      </section>` : ''}
      <section class="card setup">
        <h2>Who's playing?</h2>
        <p class="muted">1 to 8 players. Play solo, against computer opponents, or pass-and-play with friends on this device.</p>
        <div class="prows">${st.players.map(playerRow).join('')}</div>
        ${st.players.length < 8 ? '<div class="btn-row"><button class="btn ghost" data-action="setup-add">＋ Add a person</button><button class="btn ghost" data-action="setup-add-bot">＋ Add a computer opponent 🤖</button></div>' : ''}
        ${st.players.some((pl) => pl.bot) ? `<ul class="bot-levels muted small">${AI.LEVEL_IDS.map((id) => `<li><b>🤖 ${AI.LEVELS[id].label} — ${AI.LEVELS[id].name}:</b> ${esc(AI.LEVELS[id].desc)}</li>`).join('')}</ul>` : ''}
        <h3>Options</h3>
        <div class="opts">
          <label class="opt"><span>Game length</span>
            <select data-setup="timeLimit">
              <option value="0" ${sel(0, st.timeLimit)}>No limit — play until someone is free</option>
              <option value="36" ${sel(36, st.timeLimit)}>36 months (quick)</option>
              <option value="60" ${sel(60, st.timeLimit)}>60 months</option>
              <option value="100" ${sel(100, st.timeLimit)}>100 months</option>
            </select></label>
          <label class="opt"><span>Freedom goal</span>
            <select data-setup="multiple">
              <option value="1" ${sel(1, st.multiple)}>Passive income ≥ 1× expenses (lightning round)</option>
              <option value="1.5" ${sel(1.5, st.multiple)}>Passive income ≥ 1.5× expenses (quick round)</option>
              <option value="2" ${sel(2, st.multiple)}>Passive income ≥ 2× expenses (normal round)</option>
            </select></label>
          <label class="opt"><span>Random seed <small class="muted">(optional — the same seed deals the same game)</small></span>
            <input data-setup="seed" value="${esc(st.seed)}" placeholder="leave blank for a random game" maxlength="40"></label>
          <label class="opt check"><input type="checkbox" data-setup="handoff" ${st.handoff ? 'checked' : ''}> <span>Show a “pass the device” screen between turns</span></label>
        </div>
        <button class="btn primary big" data-action="start-game">Start game ▶</button>
      </section>
      <section class="card how">
        <h2>How it works</h2>
        <ol class="how-list">
          <li><b>Payday every turn.</b> Collect your salary and passive income, then pay living expenses and debts.</li>
          <li><b>Random pop-ups.</b> Deals, luxury temptations, surprise bills, layoffs, promotions and charity drives appear at random — not every turn. Temptations come often (more often the more lavish your lifestyle), just like in real life.</li>
          <li><b>Build assets.</b> Buy stocks, real estate and businesses, pay down debt, borrow when it makes sense.</li>
          <li><b>Escape.</b> When your <em>passive</em> income reaches 2× your monthly expenses you can quit your job. First to do it wins!</li>
        </ol>
        <button class="btn ghost" data-action="open-rules">📖 Full rules &amp; tips</button>
      </section>
      <footer class="foot muted">All companies, people and events are fictional. Made for learning about money — not financial advice.
        <div><button class="btn ghost sm" data-action="open-menu">📂 Load a save file</button></div></footer>
    </div>`;
  }

  // ================================================================ game screen
  function econInfo() { return M.ECON_LABELS[S.market.economy]; }
  /** The volatility gauge ("VIX"): how wild price swings are right now. */
  function mood(fear) {
    if (fear < 0.95) return { icon: '😌', label: 'Calm' };
    if (fear < 1.15) return { icon: '🙂', label: 'Normal' };
    if (fear < 1.5) return { icon: '😟', label: 'Jumpy' };
    return { icon: '🌪️', label: 'Wild' };
  }
  /** The Fear & Greed index: what mood investors are in (0 = extreme fear, 100 = extreme greed). */
  function fng() {
    const v = M.sentiment(S);
    return Object.assign({ value: Math.round(v) }, M.sentimentMood(v));
  }
  function fngGauge(v) {
    const labels = ['Extreme fear', 'Fear', 'Neutral', 'Greed', 'Extreme greed'];
    return `<div class="fng-gauge" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(v)}" aria-label="Fear and Greed index">
      <div class="fng-bar"><span class="fng-needle" style="left:${Math.max(0, Math.min(100, v)).toFixed(1)}%"><b>${Math.round(v)}</b></span></div>
      <div class="fng-labels">${labels.map((l) => `<span>${l}</span>`).join('')}</div></div>`;
  }

  /** Whose board to show: the current player during a turn, otherwise the last person who played. */
  function viewPlayer() {
    const cur = C.currentPlayer(S);
    if (!cur.bot || S.phase === 'turn') return cur;
    return C.getPlayer(S, S.lastHumanId) || E.humans(S)[0] || cur;
  }

  function renderGame() {
    const p = viewPlayer();
    const s = C.summarize(S, p);
    const econ = econInfo();
    const fg = fng();
    const open = S.turn ? S.turn.cards.filter((c) => !c.resolved).length : 0;
    const tabs = [
      ['month', '📬 This Month', open],
      ['market', '📈 Stocks'],
      ['options', '🎯 Options & Shorts'],
      ['savings', '🏦 Savings & CDs'],
      ['portfolio', '🏠 Portfolio'],
      ['financials', '🧾 Financials'],
      ...(S.players.length > 1 ? [['trade', '🤝 Trade']] : []),
      ['debt', '💳 Debt & Budget'],
      ['standings', '🏆 Standings'],
      ['learn', '🎓 Learn'],
      ['log', '📜 Log']
    ];
    $app.innerHTML = `
    <header class="topbar">
      <div class="brand"><span aria-hidden="true">💰</span> Money Making Simulator</div>
      <div class="topinfo">
        <span class="pill">📅 Month ${S.round}${S.settings.timeLimit ? ` of ${S.settings.timeLimit}` : ''}</span>
        <span class="pill tone-${econ.tone}" data-tip="${esc(econ.desc)}">${econ.icon} Economy: ${econ.label}</span>
        <span class="pill" data-tip="The central bank's interest rate. It drives mortgage rates, bank-loan rates and bond prices.">🏦 Rate ${S.market.rate.toFixed(2)}%</span>
        <span class="pill tone-${fg.tone}" data-tip="${esc(`Fear & Greed index: ${fg.value} out of 100 (0 = extreme fear, 100 = extreme greed). ${fg.desc}`)}">${fg.icon} Fear &amp; Greed: ${fg.value} · ${fg.label}</span>
      </div>
      <div class="topactions">
        <button class="btn ghost sm" data-action="open-rules">📖 Rules</button>
        <button class="btn ghost sm" data-action="open-menu">☰ Menu</button>
      </div>
    </header>
    ${ui.review ? `<div class="review-banner">🏁 The game is over. <button class="btn sm primary" data-action="show-results">Show results</button> <button class="btn sm ghost" data-action="new-game">New game</button></div>` : ''}
    ${renderStrip()}
    <main class="layout">
      <aside class="side">${renderStatement(p, s)}</aside>
      <section class="content">
        <nav class="tabs" role="tablist">${tabs.map(([id, label, badge]) => `<button role="tab" class="tab ${ui.tab === id ? 'active' : ''}" aria-selected="${ui.tab === id}" data-action="tab" data-tab="${id}">${label}${badge ? `<span class="badge">${badge}</span>` : ''}</button>`).join('')}</nav>
        <div class="tab-body">${renderTab(p, s)}</div>
      </section>
    </main>
    ${S.phase === 'turn' && !ui.review ? renderTurnBar(p) : ''}`;
  }

  function renderStrip() {
    if (S.players.length < 2) return '';
    return `<div class="strip">${S.players.map((p, i) => {
      const s = C.summarize(S, p);
      const cur = i === S.currentIndex && !p.finished;
      return `<div class="chip ${cur ? 'current' : ''} ${p.finished ? 'finished' : ''}" style="--pc:${p.color}">
        <span class="chip-av">${esc(p.emoji)}</span>
        <div class="chip-body">
          <div class="chip-name">${esc(p.name)}${p.bot ? ' 🤖' : ''}${p.finished ? ` · 🏆 #${p.place}` : cur ? ' · now playing' : ''}</div>
          <div class="mini-meter"><div style="width:${Math.min(100, s.progress * 100).toFixed(1)}%"></div></div>
          <div class="chip-sub">${pct(Math.min(9.99, s.progress), 0)} free · ${compact(s.netWorth)} net worth</div>
        </div></div>`;
    }).join('')}</div>`;
  }

  function renderTurnBar(p) {
    const req = S.turn.cards.find((c) => c.required && !c.resolved);
    const hint = req ? (req.type === 'expense' ? `⚠️ Decide how to pay for “${esc(req.title)}” first` : req.kind === 'deal' ? `🤝 Buy or pass on “${esc(req.title)}” first` : `⚠️ Make a decision on “${esc(req.title)}” first`)
      : 'Trade stocks, pay off debt or review your portfolio — then end your turn.';
    return `<div class="turnbar" style="--pc:${p.color}">
      <div class="tb-who"><span class="chip-av">${esc(p.emoji)}</span><b>${esc(p.name)}</b><span class="muted">· Month ${S.round}</span></div>
      <div class="tb-hint">${hint}</div>
      <button class="btn primary" data-action="end-turn" ${req ? 'aria-disabled="true"' : ''}>End turn ▶</button>
    </div>`;
  }

  function row(label, value, cls, extra) {
    return `<div class="frow ${cls || ''}"><span>${label}</span><span class="num">${value}</span>${extra || ''}</div>`;
  }

  function renderStatement(p, s) {
    const life = C.lifestyleOf(p);
    const badges = [];
    if (p.finished) badges.push(['good', `🏆 Financially free (#${p.place})`]);
    if (p.unemployedTurns > 0) badges.push(['bad', `🔎 Unemployed · ${plural(p.unemployedTurns, 'turn')} left`]);
    if (p.karmaTurns > 0) badges.push(['good', `😇 Good karma · ${plural(p.karmaTurns, 'more turn')}`]);
    for (const g of p.sideGigs) badges.push(['neutral', `🛠️ ${g.title} · ${g.turnsLeft} left`]);
    badges.push(['neutral', p.ownsHome ? '🏠 Homeowner' : '🔑 Renter']);
    const rel = p.relationship;
    if (rel && rel.status === 'dating') badges.push(['good', `💕 Dating ${rel.partner.emoji} ${rel.partner.name}`]);
    else if (rel && rel.status === 'married') badges.push(['good', `💍 Married to ${rel.partner.emoji} ${rel.partner.name}`]);
    else badges.push(['neutral', rel && rel.divorces ? '💔 Single (divorced)' : '🙋 Single']);
    if (p.children) badges.push(['neutral', `👶 ${plural(p.children, 'kid')}`]);
    if (p.network && p.network.club) badges.push(['good', `🥂 ${p.network.club.name}`]);
    if (p.network && p.network.conferenceTurns > 0) badges.push(['good', `🎤 Conference contacts · ${plural(p.network.conferenceTurns, 'turn')}`]);
    const nOpts = (p.options || []).length + (p.written || []).length, nShorts = Object.keys(p.shorts || {}).length;
    if (nOpts || nShorts) badges.push(['neutral', `🎯 ${[nOpts ? plural(nOpts, 'option') : '', nShorts ? plural(nShorts, 'short') : ''].filter(Boolean).join(' · ')}`]);
    const progress = Math.min(1, s.progress);
    const ex = ui.expand;
    const passiveRows = [
      ['Dividends', s.dividends], ['Real estate', s.realEstate], ['Businesses', s.business],
      ['Side projects', s.side], ['Interest (notes)', s.interest], ['Collectible upkeep', s.collectibles], ['Short positions (fees)', s.shortCarry]
    ].filter(([, v]) => Math.abs(v) >= 0.5);
    const livingRows = D.EXPENSES.map((cat) => [cat.id === 'housing' ? (p.ownsHome ? 'Housing (taxes, insurance, upkeep)' : 'Housing (rent)') : cat.label, p.expenses[cat.id]]);
    return `<div class="card statement" style="--pc:${p.color}">
      <div class="who">
        <div class="avatar-lg">${esc(p.emoji)}</div>
        <div class="who-text"><div class="who-name">${esc(p.name)}</div>
          <div class="muted">${esc(p.job.icon)} ${esc(C.jobTitle(p))}${p.retired ? ' (retired!)' : ''}</div>
          <div class="muted">${life.icon} ${life.name} lifestyle</div></div>
      </div>
      <div class="badges">${badges.map(([t, l]) => `<span class="badge-pill ${t}">${esc(l)}</span>`).join('')}</div>
      <div class="cash-box"><span>Cash</span><b>${money(p.cash)}</b></div>
      <div class="freedom">
        <div class="freedom-head"><span>Freedom meter ${tip(`You win when PASSIVE income (money that arrives without working) reaches ${fmtMult(mult())} your total monthly expenses.`)}</span><b>${pct(s.progress, 0)}</b></div>
        <div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress * 100)}" aria-label="Progress to financial freedom"><div style="width:${(progress * 100).toFixed(1)}%"></div></div>
        <div class="freedom-sub"><b>${money(s.passive)}</b> passive of <b>${money(s.target)}</b>/mo goal <span class="muted">(${fmtMult(mult())} × ${money(s.expenses)} expenses)</span></div>
      </div>
      <div class="fin">
        <div class="fsec">Monthly income</div>
        ${row(`Salary${C.isEmployed(p) ? '' : p.retired ? ' (retired)' : ' (unemployed)'}`, money(s.salary))}
        ${s.gigs ? row('Side gigs', money(s.gigs)) : ''}
        <button class="frow toggle" data-action="toggle" data-key="passive" aria-expanded="${!!ex.passive}"><span>${ex.passive ? '▾' : '▸'} Passive income ${tip('Income from assets: dividends, rent, business profits and interest. Only this counts toward freedom.')}</span><span class="num ${toneOf(s.passive)}">${money(s.passive)}</span></button>
        ${ex.passive ? `<div class="sub-rows">${passiveRows.length ? passiveRows.map(([l, v]) => row(l, money(v), 'sub')).join('') : '<div class="frow sub muted"><span>No passive income yet</span></div>'}</div>` : ''}
        ${row('Total income', money(s.income), 'total')}
        <div class="fsec">Monthly expenses</div>
        <button class="frow toggle" data-action="toggle" data-key="living" aria-expanded="${!!ex.living}"><span>${ex.living ? '▾' : '▸'} Living expenses</span><span class="num">${money(s.living)}</span></button>
        ${ex.living ? `<div class="sub-rows">${livingRows.map(([l, v]) => row(esc(l), money(v), 'sub')).join('')}</div>` : ''}
        ${s.partner ? row(`${esc(p.relationship.partner.name)} pays half ${tip('Married couples split the household bills — living expenses and the mortgage on your home — so you pay half.')}`, `−${money(s.partner)}`, 'pos') : ''}
        ${s.children ? row(`Children (${p.children})${p.childShare < 1 ? ' — your half' : ''}`, money(s.children)) : ''}
        ${s.dating ? row(`Dating ${esc(p.relationship.partner.name)}`, money(s.dating)) : ''}
        ${s.dues ? row('Networking club dues', money(s.dues)) : ''}
        <button class="frow toggle" data-action="toggle" data-key="debt" aria-expanded="${!!ex.debt}"><span>${ex.debt ? '▾' : '▸'} Debt payments</span><span class="num">${money(s.debt)}</span></button>
        ${ex.debt ? `<div class="sub-rows">${p.debts.length ? p.debts.map((d) => row(esc(d.name), money(d.payment), 'sub')).join('') : '<div class="frow sub muted"><span>Debt-free! 🎉</span></div>'}</div>` : ''}
        ${row('Total expenses', money(s.expenses), 'total')}
        <div class="frow big"><span>Monthly cashflow ${tip('Income minus expenses. This is the money you have each month to invest or pay down debt.')}</span><span class="num ${toneOf(s.cashflow)}">${signed(s.cashflow)}</span></div>
        <div class="frow big"><span>Net worth ${tip('Everything you own (cash, stocks, property, businesses, your home) minus everything you owe.')}</span><span class="num ${toneOf(s.netWorth)}">${money(s.netWorth)}</span></div>
      </div>
    </div>`;
  }

  function renderTab(p, s) {
    switch (ui.tab) {
      case 'market': return renderMarket(p, s);
      case 'options': return renderOptions(p, s);
      case 'savings': return renderSavings(p, s);
      case 'portfolio': return renderPortfolio(p, s);
      case 'financials': return renderFinancials(p, s);
      case 'trade': return S.players.length > 1 ? renderTrade(p) : renderMonth(p, s);
      case 'debt': return renderDebt(p, s);
      case 'standings': return renderStandings();
      case 'learn': return renderLearn(p, s);
      case 'log': return renderLog();
      default: return renderMonth(p, s);
    }
  }

  // ---------------------------------------------------------------- This Month
  function renderPaydayLines(pd) {
    return `<div class="payday">${pd.lines.map((l) => `<div class="frow"><span>${esc(l.label)}</span><span class="num ${toneOf(l.amount)}">${signed(l.amount)}</span></div>`).join('')}
      <div class="frow total"><span>Net this payday</span><span class="num ${toneOf(pd.net)}">${signed(pd.net)}</span></div></div>
      ${pd.notes.length ? `<ul class="notes">${pd.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
  }

  function renderHeadlines() {
    const news = S.news || [];
    const m = S.market;
    const movers = m.order.map((id) => m.securities[id]).map((sec) => ({ sec, ch: sec.prevPrice ? sec.price / sec.prevPrice - 1 : 0 }))
      .sort((a, b) => b.ch - a.ch);
    const top = movers.slice(0, 2), bottom = movers.slice(-2).reverse();
    const mv = (x) => `<span class="mover">${esc(x.sec.icon)} ${esc(x.sec.ticker)} <b class="${toneOf(x.ch)}">${spct(x.ch)}</b></span>`;
    return `${news.length ? `<ul class="news">${news.map((n) => `<li class="tone-${n.tone}"><div>${esc(n.text)}</div>${n.lesson ? `<div class="lesson sm">💡 ${esc(n.lesson)}</div>` : ''}</li>`).join('')}</ul>` : '<p class="muted">A quiet month in the markets.</p>'}
      ${S.round > 1 ? `<div class="movers"><span class="muted">Biggest movers last month:</span> ${top.map(mv).join(' ')} · ${bottom.map(mv).join(' ')}</div>` : ''}`;
  }

  function choiceButtons(c, p) {
    if (c.type === 'info') return '';
    return c.choices.map((ch) => {
      let disabled = false, why = '';
      if (c.type === 'expense' && ch.id === 'cash' && p.cash < c.data.cost) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'charity' && ch.id === 'donate' && p.cash < c.data.amount) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'refi' && ch.id === 'accept' && p.cash < c.data.fee) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'expand' && ch.id === 'invest' && p.cash < c.data.cost) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'course' && ch.id === 'enroll' && p.cash < c.data.cost) { disabled = true; why = 'Not enough cash for the tuition'; }
      if (c.type === 'crisis' && ch.id === 'rescue' && p.cash < c.data.cost) { disabled = true; why = 'Not enough cash — sell something or borrow from the bank first'; }
      if (c.type === 'deal' && ch.id === 'buy' && p.cash < c.deal.cash) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'conference' && ch.id === 'attend' && p.cash < c.data.cost) { disabled = true; why = 'Not enough cash'; }
      if (c.type === 'club' && ch.id === 'join' && p.cash < c.data.joinFee) { disabled = true; why = 'Not enough cash for the joining fee'; }
      if (c.type === 'propose' && ch.id === 'cash' && p.cash < c.data.ring + c.data.wedding) { disabled = true; why = 'Not enough cash'; }
      return `<button class="btn ${ch.style === 'primary' ? 'primary' : 'ghost'} sm" data-action="choose" data-card="${c.id}" data-choice="${ch.id}" ${disabled ? `disabled data-tip="${why}"` : ''}>${esc(ch.label)}</button>`;
    }).join('');
  }

  function affordHelp(c, p) {
    if (c.type !== 'deal' || c.resolved || p.cash >= c.deal.cash) return '';
    const need = c.deal.cash - p.cash;
    const borrowAmt = Math.ceil(need / 1000) * 1000;
    const limit = C.loanLimit(S, p);
    return `<div class="afford">You're <b>${money(need)}</b> short. You could sell stocks or other assets, or borrow from the bank (it will lend you up to ${money(limit)}).
      ${borrowAmt <= limit ? `<button class="btn sm" data-action="borrow-buy" data-card="${c.id}">🏦 Borrow ${money(borrowAmt)} &amp; buy</button>` : ''}</div>`;
  }

  /** What you'd give up and what you'd get: the asset's numbers next to the buyer's offer. */
  function freedomImpact(p, lostCashflow, net) {
    const s = C.summarize(S, p);
    const after = s.passive - lostCashflow;
    return `<div class="impact">If you sell: passive income ${money(s.passive)} → <b>${money(after)}</b>/mo · freedom meter ${pct(s.progress, 0)} → <b>${pct(s.target > 0 ? Math.max(0, after) / s.target : 0, 0)}</b> · cash ${money(p.cash)} → <b>${money(p.cash + net)}</b></div>`;
  }

  function offerMetrics(list) {
    return `<div class="metrics">${list.map((m) => `<div class="metric ${m.tone || ''}"><span>${esc(m.label)} ${tip(m.help)}</span><b>${esc(m.value)}</b></div>`).join('')}</div>`;
  }

  function offerBody(c, p) {
    if (c.type === 'propoffer') {
      const pr = p.properties.find((x) => x.id === c.data.propId);
      if (!pr) return '';
      const sale = C.propertySale(S, pr);
      const cf = C.propertyCashflow(pr);
      const offer = c.data.offer;
      const fees = offer * (pr.land ? 0.03 : 0.06);
      const net = offer - fees - sale.loan;
      const gain = net - pr.cost;
      const kind = pr.land ? 'Land' : pr.str ? 'Short-term rental' : `Rental${pr.units > 1 ? ` · ${pr.units} units` : ''}`;
      const asset = kv('Type', kind) + kv('Bought', `Month ${pr.boughtRound} for ${money(pr.purchasePrice)}`)
        + kv('Your cash invested', money(pr.cost), '', 'The down payment (or full price) you paid out of pocket.')
        + kv('Market value now', `${money(sale.value)} (${spct(sale.value / pr.purchasePrice - 1)})`)
        + (pr.mortgage ? kv('Mortgage balance', `${money(sale.loan)} @ ${pr.mortgage.apr.toFixed(2)}%`) : '')
        + kv('Equity', money(sale.value - sale.loan), '', 'Market value minus what you still owe on the mortgage.')
        + (pr.land ? '' : kv('Rent', `${money(pr.rent)}/mo`))
        + kv(pr.land ? 'Property taxes' : 'Operating expenses', `−${money(pr.opex)}/mo`)
        + (pr.mortgage ? kv('Mortgage payment', `−${money(pr.mortgage.payment)}/mo`) : '')
        + kv('Net monthly cashflow', signed(cf), toneOf(cf) + ' strong');
      const deal = kv('Offer', `${money(offer)} (${spct(offer / sale.value - 1)} vs. market)`)
        + kv(`Selling costs (${pr.land ? 3 : 6}%)`, `−${money(fees)}`)
        + (sale.loan ? kv('Pay off mortgage', `−${money(sale.loan)}`) : '')
        + kv('You pocket', money(net), 'strong')
        + kv('Profit vs. cash invested', `${signed(gain)} (${spct(pr.cost > 0 ? gain / pr.cost : 0, 0)})`, toneOf(gain))
        + kv('Selling at market instead', `${money(sale.net)} (offer nets ${money(Math.abs(net - sale.net))} ${net >= sale.net ? 'more' : 'less'})`, '', 'What you would net listing it yourself at today\'s market value.');
      const equity = sale.value - sale.loan;
      const metrics = [
        { label: 'Return on equity', value: equity > 0 ? `${pct(cf * 12 / equity)}/yr` : '—', tone: cf > 0 ? 'good' : 'bad', help: 'Yearly cashflow divided by your equity: what the money tied up in this property earns you each year. Compare it with what the cash could earn elsewhere.' },
        { label: 'Years of cashflow', value: cf > 0 ? `${(net / (cf * 12)).toFixed(1)} yrs` : 'n/a', tone: '', help: 'How many years of this property\'s cashflow the sale proceeds equal (ignoring future rent increases and price changes).' }
      ];
      return `<h4>${esc(pr.icon)} Your ${esc(pr.name)}</h4><div class="kv-grid">${asset}</div>
        <h4>The offer</h4><div class="kv-grid">${deal}</div>${offerMetrics(metrics)}${freedomImpact(p, cf, net)}`;
    }
    if (c.type === 'bizoffer') {
      const b = p.businesses.find((x) => x.id === c.data.bizId);
      if (!b) return '';
      const profit = C.businessProfit(b);
      const cf = C.businessCashflow(b);
      const sale = C.businessSale(b);
      const offer = c.data.offer;
      const net = offer - sale.loan;
      const gain = net - b.cashInvested;
      const tier = b.founded && b.tier ? D.VENTURE_TIERS.find((t) => t.id === b.tier) : null;
      const kind = b.kind === 'side' ? 'Side project' : b.founded ? 'Self-started business' : 'Business';
      const asset = kv('Type', `${kind}${tier ? ` · ${tier.icon} ${esc(tier.label)}` : ''}`)
        + kv('Bought', `Month ${b.boughtRound} for ${money(b.invested)}`)
        + kv('Your cash invested', money(b.cashInvested))
        + kv('Risk', esc(b.risk || '—'))
        + kv('Performance', `${Math.round(b.performance * 100)}%`, '', '100% = normal. Business income drifts up and down from month to month.')
        + kv('Monthly profit', `${money(profit)}/mo`)
        + (b.loan ? kv('Loan balance', `${money(sale.loan)} @ ${b.loan.apr.toFixed(2)}%`) + kv('Loan payment', `−${money(b.loan.payment)}/mo`) : '')
        + kv('Net monthly cashflow', signed(cf), toneOf(cf) + ' strong')
        + kv('Estimated value', money(sale.value), '', 'Roughly what you could sell it for on your own today.');
      const deal = kv('Offer', money(offer))
        + (sale.loan ? kv('Pay off loan', `−${money(sale.loan)}`) : '')
        + kv('You pocket', money(net), 'strong')
        + kv('Profit vs. cash invested', `${signed(gain)} (${spct(b.cashInvested > 0 ? gain / b.cashInvested : 0, 0)})`, toneOf(gain))
        + kv('Selling on your own instead', `${money(sale.net)} (offer nets ${money(Math.abs(net - sale.net))} ${net >= sale.net ? 'more' : 'less'})`);
      const metrics = [
        { label: 'Profit multiple', value: `${(offer / Math.max(1, profit * 12)).toFixed(1)}×`, tone: '', help: 'Offer ÷ yearly profit. Small businesses usually sell for 2–5× — a higher multiple means the buyer is paying for more years of profit.' },
        { label: 'Years of cashflow', value: cf > 0 ? `${(net / (cf * 12)).toFixed(1)} yrs` : 'n/a', tone: '', help: 'How many years of this business\'s cashflow (after loan payments) the money you pocket equals.' }
      ];
      return `<h4>${esc(b.icon)} ${esc(b.name)}</h4><div class="kv-grid">${asset}</div>
        <h4>The offer</h4><div class="kv-grid">${deal}</div>${offerMetrics(metrics)}${freedomImpact(p, cf, net)}`;
    }
    if (c.type === 'homeoffer') {
      if (!p.home) return '';
      const sale = C.homeSale(S, p);
      const m = C.homeMortgage(p);
      const offer = c.data.offer;
      const fees = offer * 0.06;
      const net = offer - fees - sale.loan;
      const ownCost = p.expenses.housing + (m ? m.payment : 0);
      const rent = Deals.rentFor(sale.value);
      const rentVs = (r) => `${money(r)}/mo (${r <= ownCost ? `${money(ownCost - r)} less` : `${money(r - ownCost)} more`} than owning)`;
      const asset = kv(p.home.boughtRound ? 'Bought' : 'Owned since', p.home.boughtRound ? `Month ${p.home.boughtRound} for ${money(p.home.purchasePrice)}` : `the start (worth ${money(p.home.purchasePrice)})`)
        + kv('Market value now', `${money(sale.value)} (${spct(sale.value / p.home.purchasePrice - 1)})`)
        + (m ? kv('Mortgage balance', `${money(m.balance)} @ ${m.apr.toFixed(2)}%`) : '')
        + kv('Equity', money(sale.value - sale.loan))
        + kv('Taxes, insurance & upkeep', `−${money(p.expenses.housing)}/mo`)
        + (m ? kv('Mortgage payment', `−${money(m.payment)}/mo`) : '')
        + kv('Monthly cost of owning', `−${money(ownCost)}/mo`, 'strong');
      const deal = kv('Offer', `${money(offer)} (${spct(offer / sale.value - 1)} vs. market)`)
        + kv('Selling costs (6%)', `−${money(fees)}`)
        + (sale.loan ? kv('Pay off mortgage', `−${money(sale.loan)}`) : '')
        + kv('You pocket', money(net), 'strong')
        + kv('Similar rental', rentVs(rent), toneOf(ownCost - rent))
        + kv('Smaller rental', rentVs(rent * 0.7), toneOf(ownCost - rent * 0.7));
      return `<h4>🏠 Your home</h4><div class="kv-grid">${asset}</div><h4>The offer</h4><div class="kv-grid">${deal}</div>`;
    }
    return '';
  }

  function renderEventItem(c, p) {
    return `<div class="event tone-${c.tone} ${c.resolved ? 'done' : ''}">
      <div class="ev-icon" aria-hidden="true">${esc(c.icon)}</div>
      <div class="ev-body">
        <div class="ev-title">${esc(c.title)}</div>
        <div class="ev-text">${esc(c.text)}</div>
        ${!c.resolved ? offerBody(c, p) : ''}
        ${c.outcome ? `<div class="ev-outcome">✔ ${esc(c.outcome)}</div>` : ''}
        ${!c.resolved ? `<div class="btn-row">${choiceButtons(c, p)}</div>` : ''}
        ${c.lesson ? `<div class="lesson">💡 ${esc(c.lesson)}</div>` : ''}
      </div></div>`;
  }

  const CAT_LABELS = { realestate: 'Real estate', business: 'Business', founded: 'Start a business', side: 'Side project', startup: 'Startup investment', lending: 'Lending', collectible: 'Collectible' };
  function dealCategory(d) { return d.cat === 'business' && d.kind === 'side' ? CAT_LABELS.side : d.founded ? CAT_LABELS.founded : CAT_LABELS[d.cat]; }

  function kv(label, value, cls, help) {
    return `<div class="kv ${cls || ''}"><span>${label}${help ? ' ' + tip(help) : ''}</span><b>${value}</b></div>`;
  }

  /** Launch odds for a business started from scratch at the player's founder skill (optionally vs. another skill level). */
  function ventureOddsHtml(p, compareSkill) {
    const now = C.ventureOdds(p);
    const next = compareSkill != null ? C.ventureOdds(p, compareSkill) : null;
    return `<div class="metrics">${now.map((t, i) => `<div class="metric ${t.id === 'flop' || t.id === 'struggle' ? 'bad' : 'good'}"><span>${t.icon} ${esc(t.label)}</span><b>${pct(t.p, 0)}${next ? ` <span class="muted small">→ ${pct(next[i].p, 0)}</span>` : ''}</b></div>`).join('')}</div>`;
  }
  const skillText = (p) => `${(Math.round(C.founderSkill(p) * 10) / 10).toString()}/${D.COURSES.length + 1}`;

  function dealBody(d, p) {
    const s = C.summarize(S, p);
    let rows = '';
    if (d.cat === 'realestate' && d.land) {
      rows += kv('Price (all cash)', money(d.price)) + kv('Property taxes', `${money(d.opex)}/mo`) + kv('Monthly cashflow', signed(d.cashflow), 'neg');
    } else if (d.cat === 'realestate') {
      rows += kv('Price', money(d.price)) + kv('Down payment', `${money(d.down)} (${pct(d.down / d.price, 0)})`);
      if (d.fixer) rows += kv('Renovation', `${money(d.fixer.rehab)} · ${plural(d.fixer.turns, 'turn')}`) + kv('Value after repairs', money(d.price * d.fixer.arvMult));
      rows += kv('Mortgage', `${money(d.loan)} @ ${d.rate.toFixed(2)}%, 30 yrs`, '', 'The bank pays the rest of the price. You repay it monthly with interest; the payment is included below.');
      rows += kv(`Rent${d.units > 1 ? ` (${d.units} units)` : ''}${d.str ? ' (avg.)' : ''}`, `${money(d.rent)}/mo`);
      rows += kv('Operating expenses', `−${money(d.opex)}/mo`, '', 'Property taxes, insurance, repairs, management and vacancies.');
      rows += kv('Mortgage payment', `−${money(d.payment)}/mo`);
      rows += kv('Monthly cashflow', signed(d.cashflow), toneOf(d.cashflow) + ' strong');
    } else if (d.cat === 'business') {
      rows += kv('Price', money(d.cost));
      if (d.loan) rows += kv('Business loan', `${money(d.loan)} @ ${d.loanRate.toFixed(2)}%, 10 yrs (−${money(d.loanPayment)}/mo)`) + kv('Cash needed', money(d.cash));
      if (d.base != null) {
        rows += kv('Monthly profit', `${money(d.base)}/mo`);
        if (d.loan) rows += kv('Cashflow after loan', signed(d.cashflow), toneOf(d.cashflow) + ' strong');
      } else {
        rows += kv(d.kind === 'side' ? 'Possible income' : 'Projected profit', `${signed(d.range[0])} to ${signed(d.range[1])}/mo`, '', d.founded ? 'Unknown until it opens. The top of the range is a rare hit; many new businesses never earn anything.' : 'Unknown until it launches. The real number is revealed after the ramp-up.');
      }
      rows += kv('Risk', esc(d.risk));
      if (d.founded) rows += kv('Your founder skill', skillText(p), '', 'One point for each entrepreneurship class you finish (3 in all), plus up to 1 point of experience from running businesses. Higher skill means better launch odds and fewer crises.');
    } else if (d.cat === 'startup') {
      rows += kv('Investment', money(d.cost)) + kv('Monthly income', '$0') + kv('Resolves in', `~${plural(d.months, 'turn')}`);
    } else if (d.cat === 'lending') {
      rows += kv('Amount to lend', money(d.cost)) + kv('Interest rate', `${d.rate.toFixed(1)}%/yr`) + kv('Monthly interest', `+${money(d.monthly)}/mo`, 'pos strong') + kv('Term', `${plural(d.months, 'month')}, then your principal is returned`);
    } else if (d.cat === 'collectible') {
      rows += kv('Price', money(d.cost)) + kv('Volatility', `±${pct(d.vol * Math.sqrt(12), 0)}/yr`) + kv('Auction fee when sold', '10%');
      if (d.upkeep) rows += kv('Storage & insurance', `−${money(d.upkeep)}/mo`, 'neg');
    }
    const an = Deals.analyze(d);
    const metrics = an.metrics.map((m) => `<div class="metric ${m.tone || ''}"><span>${esc(m.label)} ${tip(m.help)}</span><b>${esc(m.value)}</b></div>`).join('');
    let impact = '';
    if (d.cashflow != null && !p.finished) {
      const newPassive = s.passive + d.cashflow;
      impact = `<div class="impact">If you buy: passive income ${money(s.passive)} → <b>${money(newPassive)}</b>/mo · freedom meter ${pct(s.progress, 0)} → <b>${pct(s.target > 0 ? Math.max(0, newPassive) / s.target : 0, 0)}</b> · cash left ${money(p.cash - d.cash)}</div>`;
    }
    const odds = d.founded ? `<div class="small muted">Your odds when it opens ${tip('Based on your founder skill. Entrepreneurship classes (offered as pop-ups) and experience shift these odds toward the good outcomes.')}</div>${ventureOddsHtml(p)}` : '';
    return `<div class="deal-meta"><span class="tag">${esc(dealCategory(d))}</span><span class="tag">${esc(d.size)} deal</span><span class="verdict ${an.verdict.tone}">${esc(an.verdict.label)}</span></div>
      <div class="kv-grid">${rows}</div>
      ${odds}
      ${metrics ? `<div class="metrics">${metrics}</div>` : ''}
      ${d.note ? `<div class="note">ℹ️ ${esc(d.note)}</div>` : ''}
      ${impact}`;
  }

  function renderDealItem(c, p) {
    const d = c.deal;
    return `<div class="deal ${c.resolved ? 'done' : ''}">
      <div class="deal-head"><span class="deal-icon" aria-hidden="true">${esc(c.icon)}</span><div><div class="deal-title">${esc(c.title)}</div><div class="muted small">${esc(c.text)}</div></div></div>
      ${dealBody(d, p)}
      ${c.outcome ? `<div class="ev-outcome">✔ ${esc(c.outcome)}</div>` : `<div class="btn-row">${choiceButtons(Object.assign({}, c, { choices: c.choices.filter((x) => x.id !== 'later') }), p)}</div>${affordHelp(c, p)}`}
      ${c.lesson ? `<div class="lesson">💡 ${esc(c.lesson)}</div>` : ''}
    </div>`;
  }

  function renderCoach(p) {
    const tips = E.coachTips(S, p);
    if (!tips.length) return '';
    return `<div class="card coach"><h3>🧑‍🏫 Money coach <span class="muted small">— tips based on your numbers</span></h3>
      <ul class="tips">${tips.map((t) => `<li><span aria-hidden="true">${t.icon}</span><span>${esc(t.text)}</span></li>`).join('')}</ul></div>`;
  }

  function renderMonth(p, s) {
    if (!S.turn) return '<div class="card"><p class="muted">Waiting for the next turn…</p></div>';
    const events = S.turn.cards.filter((c) => c.kind !== 'deal');
    const deals = S.turn.cards.filter((c) => c.kind === 'deal');
    return `<div class="grid-2">
        <div class="card"><h3>💵 Payday</h3>${renderPaydayLines(S.turn.payday)}</div>
        <div class="card"><h3>📰 Headlines this month</h3>${renderHeadlines()}</div>
      </div>
      <div class="card"><h3>🃏 Events this turn</h3>
        ${events.length ? events.map((c) => renderEventItem(c, p)).join('') : '<p class="muted">No surprises this turn. Enjoy the calm!</p>'}
      </div>
      <div class="card"><h3>🤝 Deals on the table</h3>
        ${deals.length ? deals.map((c) => renderDealItem(c, p)).join('') : '<p class="muted">No deals came your way this turn. Deals show up at random — keep some cash ready for when one does.</p>'}
      </div>
      ${renderCoach(p)}`;
  }

  // ---------------------------------------------------------------- Stocks
  function riskDots(sec) {
    const r = M.riskLevel(sec);
    return `<span class="risk" data-tip="${esc(`${r.label} risk · typical swing about ±${pct(sec.vol * Math.sqrt(12), 0)} a year`)}">${'●'.repeat(r.n)}<span class="dim">${'●'.repeat(5 - r.n)}</span></span>`;
  }

  function renderMarket(p, s) {
    const m = S.market;
    const rows = m.order.map((id) => {
      const sec = m.securities[id];
      const h = p.holdings[id];
      const ch = sec.prevPrice ? sec.price / sec.prevPrice - 1 : 0;
      const yr = M.periodReturn(sec, 12);
      const value = h ? h.shares * sec.price : 0;
      const gain = h ? value - h.costBasis : 0;
      const y = M.currentYield(sec);
      return `<tr>
        <td><button class="sec-link" data-action="stock-detail" data-id="${id}"><span class="sec-icon" aria-hidden="true">${esc(sec.icon)}</span><span><b>${esc(sec.ticker)}</b> <span class="sec-name">${esc(sec.name)}</span><br><span class="muted small">${esc(sec.sector)}</span></span></button></td>
        <td class="num">${money(sec.price, 2)}</td>
        <td class="num ${toneOf(ch)}">${spct(ch)}</td>
        <td class="num ${toneOf(yr)}"><b>${spct(yr)}</b></td>
        <td class="spark-cell">${sparkline(sec.history.slice(-13), 76)}</td>
        <td>${riskDots(sec)}</td>
        <td>${valTag(sec)}</td>
        <td class="num">${y > 0 ? `${pct(y)}<br><span class="muted small">${money(sec.div, 3)}/sh/mo</span>` : '<span class="muted">—</span>'}</td>
        <td class="num">${h ? `${h.shares.toLocaleString('en-US')} sh<br><span class="small">${money(value)} <span class="${toneOf(gain)}">(${spct(h.costBasis ? gain / h.costBasis : 0, 0)})</span></span>` : '<span class="muted">—</span>'}</td>
        <td class="trade">${S.phase === 'turn' && !p.finished ? `<input type="number" min="1" step="1" inputmode="numeric" class="qty" id="qty-${id}" placeholder="Qty" aria-label="Shares of ${esc(sec.ticker)}">
          <div class="trade-btns"><button class="btn sm primary" data-action="buy" data-id="${id}">Buy</button><button class="btn sm ghost" data-action="max-buy" data-id="${id}" data-tip="Fill in the most you can afford">Max</button>${h ? `<button class="btn sm" data-action="sell" data-id="${id}">Sell</button><button class="btn sm ghost" data-action="max-sell" data-id="${id}" data-tip="Fill in all your shares">All</button>` : ''}</div>` : ''}</td>
      </tr>`;
    }).join('');
    const md = mood(m.fear);
    const fngNow = fng();
    return `<div class="card">
      <div class="card-head"><h3>📈 Stock market</h3><div class="muted small">Cash: <b>${money(p.cash)}</b> · Stocks: <b>${money(s.stocksValue)}</b> · Dividends: <b>${money(s.dividends)}/mo</b></div></div>
      <p class="muted small">Prices update once a month, after every player has had a turn — so this month's prices are the same for everyone. Click any investment for its full chart and risk statistics. ${md.icon} Volatility right now: <b>${md.label.toLowerCase()}</b> · ${fngNow.icon} Investor mood: <b>${esc(fngNow.label.toLowerCase())}</b> (Fear &amp; Greed ${fngNow.value}).</p>
      <div class="table-wrap"><table class="data market">
        <thead><tr><th>Investment</th><th class="num">Price</th><th class="num">1 mo ${tip('Price change since last month.')}</th><th class="num">1 yr ${tip('Price change over the last 12 months — the longer-term trend. (Dividends are paid on top.)')}</th><th>Trend ${tip('Price over the last 12 months.')}</th><th>Risk ${tip('Based on volatility: how much the price typically swings. More dots = bigger swings, both up and down.')}</th><th>Value ${tip('Is the price cheap or expensive compared with what the business earns? P/E = price ÷ yearly earnings per share. Gold and crypto earn nothing, so they are compared with their long-run trend instead. Click an investment for the full valuation.')}</th><th class="num">Dividend ${tip('Dividend yield: yearly dividends ÷ price. Paid to you every payday as passive income.')}</th><th class="num">You own</th><th>Trade</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>
    ${renderFearGreed()}
    <div class="card learn-inline"><h3>🎓 Reading the market</h3>
      <ul class="tips">
        <li><span>🎢</span><span><b>Volatility differs a lot.</b> The bond fund rarely moves more than a percent or two a month; Kryptonix can move 30%+. Higher volatility means bigger potential gains <em>and</em> losses.</span></li>
        <li><span>🧺</span><span><b>Diversify.</b> One company can crash on bad news, but an index fund of 500 companies rarely moves more than a few percent. Gold and bonds often rise when stocks fall.</span></li>
        <li><span>🔄</span><span><b>The economy matters.</b> In recessions, cyclical stocks (EVs, AI, penny stocks) fall hardest while groceries, healthcare, bonds and gold hold up.</span></li>
        <li><span>🏛️</span><span><b>Interest rates move bonds.</b> When rates rise, bond and REIT prices fall — and their payouts slowly rise.</span></li>
        <li><span>😨</span><span><b>Mood swings move prices.</b> Fear and greed push prices further than the news alone would — and those mood-driven moves tend to fade. "Be fearful when others are greedy, and greedy when others are fearful."</span></li>
        <li><span>📏</span><span><b>Price vs. value.</b> Each stock has a fair value based on its earnings. Mood and hype push prices away from it, and over time they tend to drift back — so overvalued stocks tend to lag and undervalued ones tend to catch up. Check the Valuation column.</span></li>
        <li><span>💸</span><span><b>Growth vs. income.</b> Most stocks pay little or no dividend, so they won't help your freedom meter until you sell them and buy income-producing assets.</span></li>
      </ul></div>`;
  }

  function renderFearGreed() {
    const m = S.market;
    const f = fng();
    const hist = m.sentimentHistory || [];
    const ago = (k) => (hist.length > k ? hist[hist.length - 1 - k] : null);
    const moodAt = (v) => (v == null ? '—' : `${v} · ${M.sentimentMood(v).label}`);
    const values = hist.slice(-36).map((y, i, a) => ({ x: i - (a.length - 1), y }));
    const chart = values.length > 2 ? lineChart('fng', [{ name: 'Fear & Greed', color: D.COLORS[3], values }], {
      label: 'Fear and Greed index over the last three years', height: 170, yFmt: (v) => String(Math.round(v)),
      xFmt: (x) => (x === 0 ? 'now' : `${x} mo`), ref: { y: 50, label: 'neutral' }
    }) : '';
    const effects = {
      xfear: 'Stocks are being pushed below where the news alone would put them, bonds and gold are being bid up, and swings are bigger. Panic-driven drops have tended to bounce back over the following months.',
      fear: 'Stocks lean lower and safe havens lean higher. Swings are a bit bigger than usual.',
      neutral: 'Mood isn\'t adding much push either way.',
      greed: 'Stocks — especially crypto, AI and other speculative names — lean higher, and the market feels calm.',
      xgreed: 'Prices are being pushed above where the news alone would put them, and the market feels calm. Mood-driven gains tend to fade, and bubbles and crashes get more likely.'
    }[f.id];
    return `<div class="card fng-card"><div class="card-head"><h3>${f.icon} Fear &amp; Greed index ${tip('A 0–100 measure of investor mood, like the real-world Fear & Greed index. It rises when prices climb and news is exciting, and falls after drops, crashes and scary headlines.')}</h3>
        <span class="pill tone-${f.tone}"><b>${f.value}</b> · ${esc(f.label)}</span></div>
      <div class="grid-2 fng-grid"><div>${fngGauge(f.value)}
        <p class="small">${esc(f.desc)}</p>
        <p class="small muted"><b>What it does in the game:</b> ${esc(effects)}</p>
        <div class="kv-grid">${kv('A month ago', moodAt(ago(1)))}${kv('A year ago', moodAt(ago(12)))}${kv('Volatility gauge', `${mood(m.fear).icon} ${mood(m.fear).label}`, '', 'How wild price swings are right now (like the VIX). Fear makes it jumpier; greed calms it.')}</div></div>
        <div>${chart}</div></div>
      <div class="lesson">💡 <b>Fear and greed are contagious.</b> When prices rise, people pile in so they don't miss out (FOMO), pushing prices higher still; when prices fall, they panic and sell. Those mood-driven moves usually reverse, so buying in a panic and staying cautious in a euphoria has worked better than following the crowd.</div></div>`;
  }

  // ---------------------------------------------------------------- Valuation
  const METRIC_NAMES = { pe: 'P/E', pffo: 'P/FFO', ps: 'P/S' };
  const PER_SHARE = {
    pe: ['Earnings per share', 'Profit per share over the last 12 months.'],
    pffo: ['FFO per share', 'Funds from operations: a REIT\'s rent profits before property depreciation — how REITs measure earnings.'],
    ps: ['Sales per share', 'Revenue per share over the last 12 months. The company is losing money, so there are no earnings to compare.']
  };

  const VAL_SHORT = { deep: 'Very cheap', under: 'Cheap', fair: 'Fair', over: 'Pricey', xover: 'Very pricey' };
  /** Compact valuation for the market table. */
  function valTag(sec) {
    const v = M.valuation(S, sec);
    if (!v) return '<span class="muted">—</span>';
    if (v.metric === 'bond') return `<span class="small">Yield ${pct(v.yield)}</span><br><span class="muted small">rate ${pct(v.rate, 2)}</span>`;
    const trend = v.metric === 'trend';
    const head = trend ? `${spct(v.premium, 0)} trend` : `${METRIC_NAMES[v.metric]} ${v.multiple.toFixed(v.multiple < 10 ? 1 : 0)}`;
    const why = trend
      ? `${v.band.trend}. ${sec.ticker} earns nothing, so it has no fair value — this compares the price with its long-run trend (${money(v.fairPrice, 2)}).`
      : `${v.band.label}. Fair value about ${money(v.fairPrice, 2)} (normal ${METRIC_NAMES[v.metric]} ${v.fairMultiple.toFixed(1)}); the price is ${spct(v.premium, 0)} ${v.premium >= 0 ? 'above' : 'below'} it.`;
    return `<span class="small">${esc(head)}</span><br><span class="val-tag ${v.band.tone}" data-tip="${esc(why)}">${VAL_SHORT[v.band.id]}</span>`;
  }

  /** A gauge from deeply undervalued (left) to very overvalued (right). Band edges sit at 20/40/60/80%. */
  function valGauge(premium) {
    const pts = [[-0.5, 0], [-0.25, 20], [-0.08, 40], [0.08, 60], [0.25, 80], [0.6, 100]];
    let pos = premium <= pts[0][0] ? 0 : 100;
    for (let i = 1; i < pts.length; i++) {
      if (premium <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; pos = y0 + (premium - x0) / (x1 - x0) * (y1 - y0); break; }
    }
    const labels = ['Deeply undervalued', 'Undervalued', 'Fair', 'Overvalued', 'Very overvalued'];
    return `<div class="fng-gauge" role="meter" aria-valuemin="-50" aria-valuemax="60" aria-valuenow="${Math.round(premium * 100)}" aria-label="Price compared with fair value">
      <div class="fng-bar val-bar"><span class="fng-needle" style="left:${Math.max(0, Math.min(100, pos)).toFixed(1)}%"><b>${spct(premium, 0)}</b></span></div>
      <div class="fng-labels">${labels.map((l) => `<span>${l}</span>`).join('')}</div></div>`;
  }

  /** The valuation part of a stock's detail pop-up. */
  function valuationSection(sec) {
    const v = M.valuation(S, sec);
    if (!v) return '';
    if (v.metric === 'bond') {
      return `<h4>📏 Valuation</h4>
        <div class="kv-grid">${kv('Yield', pct(v.yield), '', 'Yearly payouts ÷ price: what the fund pays you per $1 invested.')}${kv('Central bank rate', pct(v.rate, 2))}
          ${kv('Yield minus the rate', spct(v.spread, 2), toneOf(v.spread))}${kv('Duration', `about ${v.duration.toFixed(0)} years`, '', 'Roughly how many percent the price moves for each 1-point change in interest rates (in the opposite direction).')}</div>
        <div class="lesson">💡 Bonds have no earnings to value: their price is set by interest rates. When rates rise, new bonds pay more, so existing bonds fall until their yield catches up. If rates hold steady, the yield is roughly what you'll earn.</div>`;
    }
    const trend = v.metric === 'trend';
    const name = METRIC_NAMES[v.metric];
    const hist = v.history;
    const values = hist.map((g, i) => ({ x: i - (hist.length - 1), y: Math.exp(g) - 1 }));
    const chart = values.length > 2 ? lineChart(`val-${sec.id}`, [{ name: trend ? 'Price vs. trend' : 'Price vs. fair value', color: D.COLORS[4], values }], {
      label: `${sec.name}: price compared with ${trend ? 'its long-run trend' : 'fair value'} over time`, height: 160,
      yFmt: (y) => spct(y, 0), xFmt: (x) => (x === 0 ? 'now' : `${x} mo`), ref: { y: 0, label: trend ? 'trend' : 'fair value' }
    }) : '';
    const pullHelp = `About ${pct(v.closed, 0)} of a gap between price and ${trend ? 'trend' : 'fair value'} tends to close in a year. This is roughly what that adds to (or takes from) the usual return over the next 12 months — on average, not a promise.`;
    let rows;
    if (trend) {
      rows = kv('Long-run trend price', money(v.fairPrice, 2), 'strong', 'Where the price would be had it followed its long-run growth path (adjusted for interest rates).')
        + kv('Price vs. trend', spct(v.premium, 0), toneOf(-v.premium))
        + kv('Typical distance from trend', `±${pct(v.typical, 0)}`, '', 'About two years in three, the price is within this distance of its trend.')
        + kv('Pull on the next year\'s return', spct(v.pull, 1), toneOf(v.pull), pullHelp);
    } else {
      const ps = PER_SHARE[v.metric];
      rows = kv(`${name} ratio`, `${v.multiple.toFixed(1)}×`, 'strong', `Price ÷ ${ps[0].toLowerCase()}: how many dollars investors pay for each $1 of ${v.metric === 'ps' ? 'yearly sales' : 'yearly profit'}.`)
        + kv(`Normal ${name} for ${esc(sec.ticker)}`, `${v.fairMultiple.toFixed(1)}×`, '', `What investors usually pay at today's interest rates (${v.baseMultiple}× at about 4%). Faster growers earn higher multiples; higher interest rates push multiples down.`)
        + kv(ps[0], money(v.perShare, 2), '', ps[1]);
      if (v.metric === 'pe' || v.metric === 'pffo') {
        rows += kv(v.metric === 'pe' ? 'Earnings yield' : 'FFO yield', pct(1 / v.multiple), '', `The flip side of the ${name}: profit per $1 invested. Compare it with the ${S.market.rate.toFixed(2)}% central bank rate — the extra is your reward for taking stock-market risk.`);
      }
      if (v.metric === 'pe') {
        rows += kv('Expected earnings growth', `${pct(v.growth, 0)}/yr`)
          + kv('PEG ratio', (v.multiple / Math.max(0.5, v.growth * 100)).toFixed(2), '', 'P/E ÷ expected growth (in %). It adjusts the P/E for growth: around 1–2 is typical; well above 2 means you are paying a lot for each point of growth.');
      }
      if (v.metric === 'ps') rows += kv('Profits', 'Losing money', 'neg', 'With no profits there is no P/E, so investors compare the price with sales and hope profits come later.');
      rows += kv('Fair value estimate', money(v.fairPrice, 2), 'strong', `${ps[0]} × the normal ${name}.`)
        + kv('Price vs. fair value', spct(v.premium, 0), toneOf(-v.premium))
        + kv('Pull on the next year\'s return', spct(v.pull, 1), toneOf(v.pull), pullHelp);
    }
    let lesson;
    if (trend) lesson = `${esc(sec.name)} produces no earnings, so there is no "fair value" to calculate — only a long-run trend. Far above trend usually means hype; far below, panic. Both tend to fade over time, but nothing stops the price going further first.`;
    else if (v.band.id === 'over' || v.band.id === 'xover') lesson = `<b>${esc(sec.ticker)} looks expensive.</b> Investors are paying ${spct(v.premium, 0)} more than its earnings normally justify. Expensive stocks can keep rising for a while, but they tend to do worse over the following years — and bad news hits them harder.`;
    else if (v.band.id === 'under' || v.band.id === 'deep') lesson = `<b>${esc(sec.ticker)} looks cheap.</b> It trades ${spct(v.premium, 0)} below what its earnings normally justify. Cheap stocks tend to catch up over time — but a stock can also be cheap because its business really is in trouble.`;
    else lesson = `<b>${esc(sec.ticker)} is priced about where its earnings suggest.</b> Its return from here should mostly come from earnings growth${sec.div > 0 ? ' and dividends' : ''}.`;
    return `<h4>📏 Valuation — <span class="val-tag ${v.band.tone}">${esc(trend ? v.band.trend : v.band.label)}</span></h4>
      ${valGauge(v.premium)}
      <div class="kv-grid">${rows}</div>
      ${chart}
      <div class="lesson">💡 ${lesson} <i>"Price is what you pay; value is what you get."</i></div>`;
  }

  function stockDetail(id) {
    const p = C.currentPlayer(S);
    const sec = S.market.securities[id];
    const h = p.holdings[id];
    const hist = sec.history;
    const n = hist.length;
    const values = hist.map((y, i) => ({ x: i - (n - 1), y }));
    const avgCost = h && h.shares ? h.costBasis / h.shares : null;
    const chart = lineChart(`stock-${id}`, [{ name: sec.ticker, color: D.COLORS[0], values }], {
      area: true, label: `${sec.name} price history`, height: 240,
      yFmt: (v) => money(v, v < 10 ? 2 : 0), xFmt: (x) => (x === 0 ? 'now' : `${x} mo`),
      ref: avgCost ? { y: avgCost, label: `your average cost ${money(avgCost, 2)}` } : null
    });
    const vol = M.annualVol(sec);
    const r = M.riskLevel(sec);
    const y = M.currentYield(sec);
    const sigmaM = sec.vol;
    const badYear = Math.exp(sec.drift * 12 - 1.65 * sigmaM * Math.sqrt(12)) - 1;
    const goodYear = Math.exp(sec.drift * 12 + 1.65 * sigmaM * Math.sqrt(12)) - 1;
    const cyc = sec.cyc >= 1.3 ? 'High — a "cyclical" investment: it booms with the economy and suffers in recessions.'
      : sec.cyc >= 0.7 ? 'Average — moves with the overall economy.'
      : sec.cyc >= 0 ? 'Low — a "defensive" investment that holds up relatively well in recessions.'
      : 'Inverse — a "safe haven" that tends to rise when the economy struggles.';
    const stats = [
      ['1-month change', spct(sec.prevPrice ? sec.price / sec.prevPrice - 1 : 0)],
      ['1-year change', spct(M.periodReturn(sec, 12))],
      ['2-year change', spct(M.periodReturn(sec, 24))],
      ['Volatility (last 2 yrs)', `±${pct(vol, 0)}/yr`, 'Annualized standard deviation of monthly returns. Roughly two-thirds of years land within this range of the average.'],
      ['Risk level', `${r.label} (${r.n}/5)`],
      ['Worst drop from a peak', pct(M.maxDrawdown(sec), 0), 'Maximum drawdown: the biggest fall from a high point to a later low in the chart above.'],
      ['Dividend yield', y > 0 ? `${pct(y)} (${money(sec.div, 3)}/share/mo)` : 'None'],
      ['Interest-rate sensitivity', `${sec.rateSens > 0 ? '+' : ''}${sec.rateSens.toFixed(1)}% per +1 pt`, 'How much the price tends to change when interest rates rise one percentage point.']
    ];
    const pos = h ? `<div class="position">You own <b>${h.shares.toLocaleString('en-US')}</b> shares worth <b>${money(h.shares * sec.price)}</b> (cost ${money(h.costBasis)}, ${spct(h.costBasis ? (h.shares * sec.price - h.costBasis) / h.costBasis : 0)}). They pay about <b>${money(h.shares * sec.div)}/mo</b> in dividends.</div>` : '';
    const trade = S.phase === 'turn' && !p.finished ? `<div class="trade-row"><input type="number" min="1" step="1" inputmode="numeric" class="qty" id="qty-${id}" placeholder="Shares" aria-label="Shares">
      <button class="btn primary" data-action="buy" data-id="${id}">Buy</button><button class="btn ghost" data-action="max-buy" data-id="${id}">Max</button>
      ${h ? `<button class="btn" data-action="sell" data-id="${id}">Sell</button><button class="btn ghost" data-action="max-sell" data-id="${id}">All</button>` : ''}
      <span class="muted small">Cash ${money(p.cash)}</span></div>
      <div class="trade-row"><button class="btn ghost sm" data-action="trade-options" data-id="${id}">🎯 Trade options or short ${esc(sec.ticker)}</button></div>` : '';
    return {
      title: `${sec.name} (${sec.ticker})`, icon: sec.icon, wide: true, dismissible: true,
      body: `<p class="muted">${esc(sec.sector)} · ${money(sec.price, 2)} per share</p>
        <p>${esc(sec.desc)}</p>
        ${chart}
        <div class="kv-grid">${stats.map(([l, v, hlp]) => kv(esc(l), esc(v), '', hlp)).join('')}</div>
        ${valuationSection(sec)}
        <div class="lesson">💡 <b>What a year might look like:</b> with ±${pct(sigmaM * Math.sqrt(12), 0)} volatility, a bad year (1 in 20) could see roughly <b>${spct(badYear, 0)}</b> and a great year <b>${spct(goodYear, 0)}</b>. Sensitivity to the economy: ${esc(cyc)}</div>
        ${pos}${trade}`,
      footer: '<button class="btn" data-action="close-modal">Close</button>'
    };
  }

  // ---------------------------------------------------------------- Options & short selling
  const KIND_LABELS = { call: '📈 Buy a call', put: '📉 Buy a put', straddle: '↕️ Buy a straddle', wcall: '💰 Sell a covered call', wput: '🛡️ Sell a cash-secured put', short: '🔻 Short sell' };
  const KIND_HELP = {
    call: 'The right to BUY 100 shares at the strike price until expiry. Pays off if the price rises above the strike.',
    put: 'The right to SELL 100 shares at the strike price until expiry. Pays off if the price falls below the strike — often used as insurance.',
    straddle: 'A call and a put at the same strike. Pays off if the price makes a big move in EITHER direction; loses if it sits still.',
    wcall: 'Sell someone the right to buy 100 of YOUR shares at the strike. You collect the premium now and time decay works for you; if the price ends above the strike, your shares are sold at the strike.',
    wput: 'Sell someone the right to sell you 100 shares at the strike. You collect the premium now and set aside the cash to buy them; if the price ends below the strike, you buy the shares at the strike.',
    short: 'Borrow shares and sell them now, hoping to buy them back cheaper later. Profits if the price falls — but losses are unlimited if it rises.'
  };
  const optKind = (k) => (k === 'wcall' ? 'call' : k === 'wput' ? 'put' : k);
  const isWrite = (k) => k === 'wcall' || k === 'wput';
  /** A money amount that scales with the number of contracts (updated live as you type). */
  const per = (amount, fmt) => `<span data-per="${amount}"${fmt ? ` data-fmt="${fmt}"` : ''}>${fmt === 'signed' ? signed(amount * (Number(ui.opt.contracts) || 1)) : money(amount * (Number(ui.opt.contracts) || 1))}</span>`;

  function payoffChart(kind, sec, q) {
    const shares = O.CONTRACT; // per contract
    const spread = Math.min(0.8, Math.max(0.3, 2.5 * q.sigma * Math.sqrt(q.T)));
    const lo = Math.max(0.01, sec.price * (1 - spread)), hi = sec.price * (1 + spread);
    const K = q.strike;
    const pl = (x) => {
      if (kind === 'wput') return (q.bid - O.intrinsic('put', x, K)) * shares;
      if (kind === 'wcall') return (Math.min(x, K) - sec.price + q.bid) * shares; // your shares + the call you sold
      return (O.intrinsic(kind, x, K) - q.ask) * shares;
    };
    const values = [];
    for (let i = 0; i <= 40; i++) { const x = lo + (hi - lo) * i / 40; values.push({ x, y: pl(x) }); }
    const what = kind === 'wcall' ? `your 100 shares plus the call you sold (measured from today's ${money(sec.price, 2)})` : 'one contract';
    return `<div class="muted small">Profit or loss for ${what} if held to expiry, by ${esc(sec.ticker)}'s price that month (today ${money(sec.price, 2)}):</div>` + lineChart('payoff', [{ name: 'Profit / loss per contract', color: D.COLORS[2], values }], {
      label: 'Profit or loss at expiry by share price', height: 200, area: true,
      yFmt: (v) => compact(v), xFmt: (x) => `${sec.ticker} at ${money(x, x < 10 ? 2 : 0)}`
    });
  }

  const GREEK_HELP = {
    iv: 'Implied volatility: the yearly swing the option price assumes. Higher IV = pricier options. It usually sits a little above the volatility the stock actually delivers, which is what option sellers earn on average.',
    delta: 'Delta: how much the option\'s price moves when the stock moves $1. Also a rough guide to the chance it ends in the money.',
    gamma: 'Gamma: how much delta itself changes when the stock moves $1. Big near the strike and close to expiry.',
    theta: 'Theta (time decay): how much value the option loses over the next month if the stock price doesn\'t move. Bad for buyers, good for sellers.',
    vega: 'Vega: how much the option\'s price changes if implied volatility rises 1 point. Options get pricier when markets get scared.',
    rho: 'Rho: how much the option\'s price changes if interest rates rise 1 point. Usually small.',
    pop: 'Probability of profit: the chance this trade makes money if held to expiry, based on implied volatility (the way brokers calculate it).'
  };

  /** The option chain: every strike for one expiry, with prices, implied volatility, greeks and odds. */
  function optionChain(sec, kind, months, si, side) {
    const strikes = O.strikes(sec);
    const rel = (k) => (Math.abs(k / sec.price - 1) < 0.005 ? 'at the money' : `${spct(k / sec.price - 1, 0)}`);
    const rows = strikes.map((K, i) => {
      const q = O.quote(S, sec.id, kind, K, months);
      const g = O.greeks(q);
      const atm = Math.abs(K / sec.price - 1) < 0.005;
      const itm = !atm && (kind === 'call' ? K < sec.price : kind === 'put' ? K > sec.price : false);
      return `<tr class="pick ${i === si ? 'cur' : ''}" data-action="opt-strike" data-i="${i}" tabindex="0" aria-selected="${i === si}">
        <td><b>${money(K, 2)}</b> <span class="muted small">${rel(K)}${itm ? ' · in the money' : ''}</span></td>
        <td class="num">${money(q.bid, 2)}</td><td class="num">${money(q.ask, 2)}</td><td class="num">${pct(q.sigma, 0)}</td>
        <td class="num">${g.delta.toFixed(2)}</td><td class="num">${g.gamma.toFixed(3)}</td><td class="num">${money(g.theta, 2)}</td>
        <td class="num">${money(g.vega, 2)}</td><td class="num">${money(g.rho, 2)}</td>
        <td class="num ${side === 'buy' ? 'strong' : ''}">${pct(O.probProfit(q, 'buy'), 0)}</td>
        <td class="num ${side === 'sell' ? 'strong' : ''}">${kind === 'straddle' ? '—' : pct(O.probProfit(q, 'sell'), 0)}</td></tr>`;
    }).join('');
    const name = { call: 'Calls', put: 'Puts', straddle: 'Straddles (call + put)' }[kind];
    return `<h4>⛓️ Option chain — ${esc(sec.ticker)} ${name.toLowerCase()}, expiring month ${S.round + months} ${tip('Every strike on offer for this expiry. Prices and greeks are per share; one contract is 100 shares. Click a row to pick that strike.')}</h4>
      <div class="table-wrap"><table class="data chain"><thead><tr><th>Strike</th><th class="num">Bid ${tip('What you get when you SELL.')}</th><th class="num">Ask ${tip('What you pay when you BUY.')}</th>
        <th class="num">IV ${tip(GREEK_HELP.iv)}</th><th class="num">Delta ${tip(GREEK_HELP.delta)}</th><th class="num">Gamma ${tip(GREEK_HELP.gamma)}</th><th class="num">Theta /mo ${tip(GREEK_HELP.theta)}</th>
        <th class="num">Vega ${tip(GREEK_HELP.vega)}</th><th class="num">Rho ${tip(GREEK_HELP.rho)}</th><th class="num">POP buyer ${tip(GREEK_HELP.pop)}</th><th class="num">POP seller ${tip(GREEK_HELP.pop)}</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }

  /** The chosen contract's odds and greeks, as dollars for your whole position (buyers and sellers see opposite signs). */
  function contractData(q, sec, side) {
    const g = O.greeks(q);
    const sg = side === 'sell' ? -1 : 1;
    const sh = O.CONTRACT;
    const exp = O.pricingVol(S, sec);
    const tile = (label, value, sub, help) => `<div class="metric"><span>${label} ${tip(help)}</span><b>${value}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    const pop = O.probProfit(q, side);
    return `<h4>📊 This contract ${tip('Per-share greeks are in the chain above. Here they are turned into dollars for your whole position, from your side of the trade.')}</h4>
      <div class="metrics">
        ${tile('Probability of profit', pct(pop, 0), side === 'sell' ? 'you keep at least part of the premium' : 'the move beats what you paid', GREEK_HELP.pop)}
        ${q.kind === 'straddle' ? '' : tile('Chance it ends in the money', pct(O.probItm(q), 0), q.kind === 'call' ? `${sec.ticker} above ${money(q.strike, 2)}` : `${sec.ticker} below ${money(q.strike, 2)}`, 'In the money at expiry: the option is worth something. For a seller, that means paying out (or delivering/buying the shares).')}
        ${tile('Implied volatility', `${pct(q.sigma, 0)}/yr`, `the stock is expected to swing about ${pct(exp, 0)}`, GREEK_HELP.iv)}
        ${tile('Delta', (sg * g.delta).toFixed(2), `${per(sg * g.delta * sh, 'signed')} if ${esc(sec.ticker)} rises $1`, GREEK_HELP.delta)}
        ${tile('Gamma', (sg * g.gamma).toFixed(3), 'change in delta per $1 move', GREEK_HELP.gamma)}
        ${tile('Theta', `${per(sg * g.theta * sh, 'signed')}/mo`, sg > 0 ? 'time decay costs you this' : 'time decay pays you this', GREEK_HELP.theta)}
        ${tile('Vega', `${per(sg * g.vega * sh, 'signed')}`, 'per +1 point of implied volatility', GREEK_HELP.vega)}
        ${tile('Rho', `${per(sg * g.rho * sh, 'signed')}`, 'per +1 point of interest rates', GREEK_HELP.rho)}
      </div>`;
  }

  function renderOptions(p, s) {
    const canAct = S.phase === 'turn' && !p.finished;
    const o = ui.opt;
    if (!KIND_LABELS[o.kind]) o.kind = 'call';
    const sec = S.market.securities[o.sec] || S.market.securities.idx;
    const secSelect = `<select data-opt="sec" aria-label="Security">${S.market.order.map((id) => {
      const x = S.market.securities[id];
      return `<option value="${id}" ${id === sec.id ? 'selected' : ''}>${esc(x.icon)} ${esc(x.ticker)} — ${esc(x.name)} · ${money(x.price, 2)}</option>`;
    }).join('')}</select>`;
    const kindBtn = (k) => `<button class="btn sm ${o.kind === k ? 'primary' : 'ghost'}" data-action="opt-kind" data-kind="${k}" aria-pressed="${o.kind === k}" data-tip="${esc(KIND_HELP[k])}">${KIND_LABELS[k]}</button>`;
    const kinds = `<div class="opt-kinds"><div class="seg-control" role="group" aria-label="Buy options"><span class="muted small">Buy</span>${['call', 'put', 'straddle'].map(kindBtn).join('')}</div>
      <div class="seg-control" role="group" aria-label="Sell options"><span class="muted small">Sell</span>${['wcall', 'wput'].map(kindBtn).join('')}</div>
      <div class="seg-control" role="group" aria-label="Short selling"><span class="muted small">Stock</span>${kindBtn('short')}</div></div>`;
    let ticket;
    if (o.kind === 'short') {
      const marginPS = sec.price * O.SHORT_MARGIN;
      const callAt = sec.price * (1 + O.SHORT_MARGIN) / O.MAINTENANCE;
      const feePS = sec.price * O.borrowRate(sec) + sec.div;
      ticket = `<p>${esc(KIND_HELP.short)}</p>
        <div class="kv-grid">${kv('Sell price now', money(sec.price, 2))}${kv('Margin deposit', `${money(marginPS, 2)}/share`, '', 'You must set aside 50% of the position\'s value in cash. It is held with the sale proceeds as collateral.')}
          ${kv('Borrow fee + dividends owed', `${money(feePS, 3)}/share/mo`, '', `The lender charges ${pct(O.borrowRate(sec) * 12, 0)}/yr to borrow this stock${sec.div > 0 ? ', and you must pay them the dividends they miss' : ''}.`)}
          ${kv('Margin call if the price reaches', money(callAt, 2), 'neg', `About ${spct(callAt / sec.price - 1, 0)} from here. Your broker would force you to buy back every share at that price.`)}
          ${kv('Most you could short', `${Math.floor(Math.max(0, p.cash) / marginPS).toLocaleString('en-US')} shares`)}</div>
        ${canAct ? `<div class="trade-row"><input type="number" min="1" step="1" inputmode="numeric" class="qty" id="short-qty" placeholder="Shares" aria-label="Shares to short"><button class="btn primary" data-action="short-sell">Short ${esc(sec.ticker)}</button><span class="muted small">Cash ${money(p.cash)}</span></div>` : ''}`;
    } else {
      const kind = optKind(o.kind);
      const side = isWrite(o.kind) ? 'sell' : 'buy';
      const strikes = O.strikes(sec);
      const si = Math.min(o.strike, strikes.length - 1);
      const K = strikes[si];
      const q = O.quote(S, sec.id, kind, K, o.months);
      const contracts = Math.max(1, Math.floor(Number(o.contracts) || 1));
      const expiry = `<div class="seg-control" role="group" aria-label="Expiry"><span class="muted small">Expires in</span>${O.EXPIRIES.map((m) => `<button class="btn sm ${m === o.months ? 'primary' : 'ghost'}" data-action="opt-months" data-months="${m}" aria-pressed="${m === o.months}">${plural(m, 'month')}</button>`).join('')}</div>`;
      const qtyInput = `<label class="opt"><span>Contracts ${tip('One contract covers 100 shares.')}</span><input type="number" min="1" step="1" inputmode="numeric" class="qty" id="opt-contracts" value="${contracts}"></label>`;
      const chain = optionChain(sec, kind, o.months, si, side);
      let body;
      if (side === 'buy') {
        const d1 = O.describe(q, 1);
        const dsc = O.describe(q, contracts);
        body = `<div class="kv-grid">${kv('Premium per share', money(q.ask, 2), '', `Fair value by the Black–Scholes formula is ${money(q.fair, 2)}/share; you buy at the ask, slightly above it. If you sell early you get the bid, slightly below.`)}${kv('Per contract (100 shares)', money(q.ask * O.CONTRACT))}
          ${kv('Total cost', per(d1.cost), 'strong')}${kv('Break-even at expiry', dsc.breakeven.map((b) => money(b, 2)).join(' or '))}
          ${kv('Most you can lose', per(d1.maxLoss), 'neg')}${kv('Most you can gain', Number.isFinite(d1.maxGain) ? per(d1.maxGain) : 'Unlimited', 'pos')}</div>
          <div class="note">ℹ️ ${esc(dsc.story)}</div>
          ${contractData(q, sec, 'buy')}
          ${payoffChart(kind, sec, q)}
          ${canAct ? `<div class="trade-row">${qtyInput}<button class="btn primary" data-action="buy-option" id="opt-go">Buy ${esc(sec.ticker)} ${{ call: 'calls', put: 'puts', straddle: 'straddles' }[kind]} · ${per(d1.cost)}</button><span class="muted small">Cash ${money(p.cash)}</span></div>` : ''}`;
      } else {
        const d1 = O.describeWrite(q, 1);
        const dsc = O.describeWrite(q, contracts);
        const h = p.holdings[sec.id];
        const free = O.freeShares(p, sec.id), locked = O.lockedShares(p, sec.id);
        const noPremium = q.bid * O.CONTRACT < 1;
        const maxC = noPremium ? 0 : kind === 'call' ? Math.floor(free / O.CONTRACT)
          : Math.floor(Math.max(0, p.cash) / Math.max(0.01, (K - q.bid) * O.CONTRACT));
        const gate = noPremium
          ? '<div class="note warn">🪶 This option is so unlikely to pay off that it\'s worth next to nothing — there\'s no premium to collect. Pick a strike closer to today\'s price or a later expiry.</div>'
          : kind === 'call'
          ? `<div class="note ${maxC ? '' : 'warn'}">📦 You own <b>${(h ? h.shares : 0).toLocaleString('en-US')}</b> ${esc(sec.ticker)} shares${locked ? ` (${locked.toLocaleString('en-US')} already back calls)` : ''} — enough for <b>${plural(maxC, 'covered call')}</b>. Each contract needs 100 shares you own.${maxC ? '' : ` <button class="linkish" data-action="stock-detail" data-id="${sec.id}">Buy ${esc(sec.ticker)} shares →</button>`}</div>`
          : `<div class="note ${maxC ? '' : 'warn'}">💵 Each contract sets aside ${money(K * O.CONTRACT)} (the strike × 100 shares) until it ends; the premium helps cover it. With ${money(p.cash)} in cash you can sell up to <b>${plural(maxC, 'contract')}</b>.</div>`;
        body = `${gate}
          <div class="kv-grid">${kv('Premium per share', money(q.bid, 2), '', `Fair value by the Black–Scholes formula is ${money(q.fair, 2)}/share; you sell at the bid, slightly below it. Buying it back early costs the ask, slightly above.`)}${kv('Per contract (100 shares)', money(q.bid * O.CONTRACT))}
            ${kv('Premium you collect now', per(d1.credit), 'pos strong')}
            ${kind === 'call' ? kv('Shares locked until it ends', `<span data-per-shares="1">${(contracts * O.CONTRACT).toLocaleString('en-US')}</span>`) : kv('Cash set aside (collateral)', per(d1.collateral))}
            ${kv('Break-even at expiry', money(dsc.breakeven[0], 2), '', kind === 'call' ? 'For your shares: today\'s price minus the premium. Below this, the shares lose more than the premium earned.' : 'The strike minus the premium: your effective purchase price if you have to buy the shares.')}
            ${kv('Return if it expires worthless', `${pct(dsc.yieldNow)} in ${plural(o.months, 'month')}`, 'pos', `${pct(dsc.annualized, 0)} a year at this pace. Compared with the ${kind === 'call' ? 'value of your shares' : 'cash you set aside'}.`)}
            ${kv('Most you can gain', per(d1.maxGain), 'pos', kind === 'call' ? 'The premium plus any rise up to the strike.' : 'Just the premium.')}
            ${kv('Most you can lose', per(d1.maxLoss), 'neg', kind === 'call' ? 'If the shares fell to $0 — the premium only cushions it a little. That risk comes from owning the stock.' : 'If the stock went to $0 you\'d still have to buy it at the strike; only the premium cushions the fall.')}</div>
          <div class="note">ℹ️ ${esc(dsc.story)}</div>
          ${contractData(q, sec, 'sell')}
          ${payoffChart(o.kind, sec, q)}
          ${canAct ? `<div class="trade-row">${qtyInput}<button class="btn primary" data-action="write-option" id="opt-go" ${maxC ? '' : 'disabled'}>Sell ${esc(sec.ticker)} ${kind === 'call' ? 'covered calls' : 'puts'} · collect ${per(d1.credit)}</button><span class="muted small">Cash ${money(p.cash)}</span></div>` : ''}`;
      }
      ticket = `<p>${esc(KIND_HELP[o.kind])}</p>${expiry}${chain}${body}`;
    }

    const optRows = (p.options || []).map((x) => {
      const xs = S.market.securities[x.secId];
      const bid = O.optionBid(S, x);
      const pl = bid - x.cost;
      const left = O.monthsLeft(S, x);
      const intr = O.intrinsic(x.kind, xs.price, x.strike) * x.shares;
      const qx = left > 0 ? O.quote(S, x.secId, x.kind, x.strike, left) : null;
      const g = qx ? O.greeks(qx) : null;
      return `<tr><td><b>${esc(O.optionLabel(x))}</b><br><span class="muted small">${x.contracts} contract${x.contracts > 1 ? 's' : ''} · ${x.shares.toLocaleString('en-US')} shares · ${esc(xs.ticker)} now ${money(xs.price, 2)}</span></td>
        <td class="num">${money(x.cost)}</td><td class="num">${money(bid)}</td><td class="num ${toneOf(pl)}"><b>${signed(pl)}</b></td>
        <td class="num">${money(intr)}</td><td class="num">${g ? `${(g.delta).toFixed(2)}<br><span class="muted small">${signed(g.theta * x.shares)}/mo</span>` : '—'}</td>
        <td>Month ${x.expiresRound}<br><span class="muted small">${plural(left, 'month')} left</span></td>
        <td>${canAct ? `<button class="btn sm" data-action="sell-option" data-id="${x.id}">Sell · ${money(bid)}</button>` : ''}</td></tr>`;
    }).join('');
    const writtenRows = (p.written || []).map((x) => {
      const xs = S.market.securities[x.secId];
      const cost = O.writtenAsk(S, x);
      const pl = x.credit - cost;
      const left = O.monthsLeft(S, x);
      const qx = left > 0 ? O.quote(S, x.secId, x.kind, x.strike, left) : null;
      const worthless = qx ? 1 - O.probItm(qx) : (O.intrinsic(x.kind, xs.price, x.strike) > 0 ? 0 : 1);
      const g = qx ? O.greeks(qx) : null;
      return `<tr><td><b>${esc(O.writtenLabel(x))}</b><br><span class="muted small">${x.contracts} contract${x.contracts > 1 ? 's' : ''} · ${x.kind === 'call' ? `${x.shares.toLocaleString('en-US')} shares locked` : `${money(x.collateral)} set aside`} · ${esc(xs.ticker)} now ${money(xs.price, 2)}</span></td>
        <td class="num">${money(x.credit)}</td><td class="num">${money(cost)}</td><td class="num ${toneOf(pl)}"><b>${signed(pl)}</b></td>
        <td class="num">${pct(worthless, 0)}</td><td class="num">${g ? `${signed(-g.theta * x.shares)}/mo` : '—'}</td>
        <td>Month ${x.expiresRound}<br><span class="muted small">${plural(left, 'month')} left</span></td>
        <td>${canAct ? `<button class="btn sm" data-action="buy-back-option" data-id="${x.id}">Buy back · ${money(cost)}</button>` : ''}</td></tr>`;
    }).join('');
    const shortPL = Object.keys(p.shorts || {}).reduce((a, id) => a + p.shorts[id].proceeds - p.shorts[id].shares * S.market.securities[id].price, 0);
    const shortRows = Object.keys(p.shorts || {}).map((id) => {
      const sh = p.shorts[id];
      const xs = S.market.securities[id];
      const owe = sh.shares * xs.price;
      const pl = sh.proceeds - owe;
      return `<tr><td><b>${esc(xs.icon)} ${esc(xs.ticker)}</b><br><span class="muted small">${sh.shares.toLocaleString('en-US')} shares short</span></td>
        <td class="num">${money(sh.proceeds / sh.shares, 2)}</td><td class="num">${money(xs.price, 2)}</td><td class="num ${toneOf(pl)}"><b>${signed(pl)}</b></td>
        <td class="num">${money(sh.collateral)}</td><td class="num neg">${money(O.marginCallPrice(sh), 2)}</td>
        <td class="trade">${canAct ? `<input type="number" min="1" step="1" inputmode="numeric" class="qty" id="cover-${id}" placeholder="Qty" aria-label="Shares to buy back">
          <div class="trade-btns"><button class="btn sm primary" data-action="cover" data-id="${id}">Buy back</button><button class="btn sm ghost" data-action="cover-all" data-id="${id}" data-tip="Fill in every share">All</button></div>` : ''}</td></tr>`;
    }).join('');

    return `<div class="card"><div class="card-head"><h3>🎯 Options &amp; short selling</h3><div class="muted small">Cash: <b>${money(p.cash)}</b> · Options (net): <b>${money(s.optionsValue)}</b> · Shorts P/L: <b class="${toneOf(shortPL)}">${signed(shortPL)}</b></div></div>
        <p class="muted small">Advanced and risky: buy options to bet on prices going up, down, or moving a lot (with leverage), or sell them to collect premiums as time runs out. Option premiums aren't passive income. Options settle automatically at the payday of the month they expire.</p>
        <div class="opt-row">${secSelect}</div>
        ${kinds}
        ${ticket}</div>
      ${optRows ? `<div class="card"><h3>Options you bought</h3><div class="table-wrap"><table class="data"><thead><tr><th>Contract</th><th class="num">Paid</th><th class="num">Sell now ${tip('What you would get selling today, at the bid price.')}</th><th class="num">Profit / loss</th><th class="num">Intrinsic ${tip('What the option would pay if it expired right now.')}</th><th class="num">Delta · theta ${tip('Delta per share, and the time decay on your whole position over the next month if the price doesn\'t move.')}</th><th>Expires</th><th></th></tr></thead><tbody>${optRows}</tbody></table></div></div>` : ''}
      ${writtenRows ? `<div class="card"><h3>Options you sold</h3><p class="muted small">You keep every premium you collected. When one ends: a covered call in the money sells your shares at the strike; a put in the money buys the shares at the strike with the cash set aside. Otherwise it simply expires.</p><div class="table-wrap"><table class="data"><thead><tr><th>Contract</th><th class="num">Collected</th><th class="num">Buy back now ${tip('What closing it today would cost, at the ask price.')}</th><th class="num">Profit / loss</th><th class="num">Chance it expires worthless ${tip('The chance you keep the whole premium and nothing changes hands, based on implied volatility.')}</th><th class="num">Time decay ${tip('Theta: what the passing of the next month earns you if the price doesn\'t move.')}</th><th>Ends</th><th></th></tr></thead><tbody>${writtenRows}</tbody></table></div></div>` : ''}
      ${shortRows ? `<div class="card"><h3>Your short positions</h3><p class="muted small">Each payday you pay borrow fees and any dividends (${money(-s.shortCarry)}/mo total). If a price climbs to its margin-call level, your broker buys the shares back for you at a loss.</p><div class="table-wrap"><table class="data"><thead><tr><th>Stock</th><th class="num">Sold at</th><th class="num">Price now</th><th class="num">Profit / loss</th><th class="num">Collateral</th><th class="num">Margin call at</th><th>Buy back</th></tr></thead><tbody>${shortRows}</tbody></table></div></div>` : ''}
      <div class="card learn-inline"><h3>🎓 How these work</h3>
        <ul class="tips">
          <li><span>📈</span><span><b>Calls</b> rise in value when the stock rises. For a small premium you control 100 shares — leverage that can multiply your money or lose all of it.</span></li>
          <li><span>📉</span><span><b>Puts</b> rise when the stock falls. Investors buy them as <i>insurance</i> on stocks they own, the way you insure a house.</span></li>
          <li><span>↕️</span><span><b>Straddles</b> (a call + a put) bet on volatility, not direction — popular before earnings seasons (every third month here).</span></li>
          <li><span>⌛</span><span><b>Time decay (theta):</b> an option loses value every month the stock doesn't move. That's why most options bought by small investors expire worthless — and why selling them can pay.</span></li>
          <li><span>💰</span><span><b>Selling options</b> flips the bet: you collect the premium up front and win if not much happens. A <i>covered call</i> earns income on shares you own but caps your upside; a <i>cash-secured put</i> pays you while you wait to buy a stock cheaper. High probability of profit, but the occasional loss can wipe out many small wins.</span></li>
          <li><span>🧮</span><span><b>The greeks</b> measure risk: <i>delta</i> (stock moves), <i>gamma</i> (how fast delta changes), <i>theta</i> (time), <i>vega</i> (volatility) and <i>rho</i> (interest rates). <b>Implied volatility</b> is what sets the price: when markets get scared, IV jumps and options get expensive — good for sellers, bad for buyers.</span></li>
          <li><span>🔻</span><span><b>Short selling</b> profits when prices fall, but a stock can rise forever — losses are unlimited, and you pay fees and dividends while you wait.</span></li>
        </ul></div>`;
  }

  // ---------------------------------------------------------------- Savings & CDs
  function cdOrderTicket(p, o) {
    if (!o) return '<p class="muted">Pick a rate from the board above.</p>';
    const bank = SV.bankOf(o.bank);
    const amount = Number(ui.cd.amount) || 0;
    const proj = SV.project(o, amount, ui.cd.payout);
    const pen = SV.penaltyMonths(o.term);
    const radio = (id, label, help) => `<label class="opt check"><input type="radio" name="cd-payout" data-cd="payout" value="${id}" ${ui.cd.payout === id ? 'checked' : ''}> <span>${label} ${tip(help)}</span></label>`;
    return `<div class="cd-ticket">
      <div class="kv-grid">${kv('Bank', `${bank.icon} ${esc(bank.name)}`)}${kv('Term', SV.termLabel(o.term))}${kv('APY', `${o.apy.toFixed(2)}%`, 'pos', 'Annual percentage yield: what you earn in a year, including interest on interest (compounding).')}${kv('Minimum deposit', money(o.min))}
        ${kv('Early-withdrawal penalty', `${pen} months of interest`, '', 'Cash out before the CD matures and the bank keeps this much interest — it can even eat into your deposit if you break the CD very early.')}</div>
      <p class="small muted">${esc(bank.desc)}${o.promo ? ' This is a limited-time special with a higher rate and a bigger minimum.' : ''}</p>
      ${radio('monthly', 'Pay me the interest every month', 'The interest lands in your cash each payday. It counts as passive income, so it moves your freedom meter.')}
      ${radio('compound', 'Let the interest compound', 'Interest stays in the CD and earns interest of its own, so you end up with a little more — but you see none of it until the CD matures, so it does not count as passive income along the way.')}
      ${S.phase === 'turn' && !p.finished ? `<div class="trade-row"><input type="number" min="${o.min}" step="100" class="qty wide" id="cd-amt" data-cd="amount" placeholder="Amount (min ${money(o.min)})" aria-label="Amount to deposit" value="${esc(ui.cd.amount)}">
        <button class="btn ghost sm" data-action="cd-max" data-tip="Fill in all your cash">All cash</button>
        <button class="btn primary" data-action="open-cd">Open CD</button></div>` : ''}
      <div class="kv-grid cd-proj">
        ${kv('Interest paid to you', `<span id="cd-proj-monthly">${money(proj.monthly)}</span>/mo`)}
        ${kv(`Back to you in ${SV.termLabel(o.term)}`, `<span id="cd-proj-maturity">${money(proj.atMaturity)}</span>`)}
        ${kv('Total interest', `<span id="cd-proj-interest">${money(proj.interest)}</span>`, 'pos')}</div>
    </div>`;
  }

  function renderSavings(p, s) {
    const offers = SV.offers(S);
    const sel = offers.find((o) => o.id === ui.cd.id) || offers.find((o) => o.id === 'online-12') || offers[0];
    ui.cd.id = sel.id;
    const regular = offers.filter((o) => !o.promo);
    const promo = offers.filter((o) => o.promo);
    const cell = (o) => {
      if (!o) return '<td class="num muted">—</td>';
      const rowBest = Math.max(...offers.filter((x) => x.term === o.term).map((x) => x.apy));
      return `<td class="num"><button class="cd-cell ${o.id === sel.id ? 'sel' : ''} ${o.apy === rowBest ? 'best' : ''}" data-action="cd-pick" data-id="${o.id}" aria-pressed="${o.id === sel.id}">${o.apy.toFixed(2)}%</button></td>`;
    };
    const rows = SV.TERMS.map((t) => `<tr><td><b>${SV.termLabel(t)}</b></td>${SV.BANKS.map((b) => cell(regular.find((o) => o.term === t && o.bank === b.id))).join('')}</tr>`).join('')
      + promo.map((o) => `<tr class="promo"><td><b>⭐ ${SV.termLabel(o.term)} special</b><br><span class="muted small">min ${money(o.min)}</span></td>${SV.BANKS.map((b) => (b.id === o.bank ? cell(o) : '<td></td>')).join('')}</tr>`).join('');
    const curve = lineChart('cd-curve', SV.BANKS.map((b, i) => ({
      name: b.short, color: D.COLORS[[0, 2, 1][i]],
      // Evenly spaced terms (3 mo … 5 yrs) so the short end is readable.
      values: SV.TERMS.map((t, i) => ({ x: i, y: (regular.find((o) => o.term === t && o.bank === b.id) || {}).apy })).filter((v) => v.y != null)
    })), { label: 'CD rates by term (the yield curve)', height: 220, yFmt: (v) => `${v.toFixed(1)}%`, xFmt: (x) => { const t = SV.TERMS[x]; return t == null ? '' : t < 12 ? `${t} mo` : `${t / 12} yr`; } });
    const slope = SV.curveSlope(S);
    const curveNote = slope > 0.3 ? 'The curve slopes <b>up</b>: longer CDs pay more, the normal reward for locking money up longer.'
      : slope < -0.15 ? 'The curve is <b>inverted</b>: short CDs pay more than long ones. Banks expect rates to fall, so they won\'t promise today\'s high rate for years. Locking in a long CD now protects you if rates do fall.'
      : 'The curve is fairly <b>flat</b>: long CDs pay about the same as short ones, so there\'s little reward for locking money up longer.';
    const mine = (p.cds || []).map((cd) => {
      const w = SV.earlyWithdrawal(cd);
      const monthly = SV.cdMonthlyInterest(cd);
      return `<tr><td><b>${esc(cd.icon)} ${SV.termAdj(cd.term)} CD</b>${cd.promo ? ' ⭐' : ''}<br><span class="muted small">${esc(cd.bankName)} · opened month ${cd.openedRound}</span></td>
        <td class="num">${cd.apy.toFixed(2)}%</td><td class="num">${money(cd.principal)}</td>
        <td class="num">${cd.payout === 'monthly' ? `<span class="pos">+${money(monthly)}/mo</span><br><span class="muted small">paid to you</span>` : `+${money(monthly)}/mo<br><span class="muted small">compounding · ${money(cd.accrued)} so far</span>`}</td>
        <td class="num"><b>${money(SV.cdValue(cd))}</b></td><td>${plural(cd.monthsLeft, 'month')}<br><span class="muted small">then ${money(SV.maturityValue(cd))}</span></td>
        <td>${S.phase === 'turn' && !p.finished ? `<button class="btn sm" data-action="break-cd" data-id="${cd.id}" data-tip="${esc(`Early-withdrawal penalty: ${w.months} months of interest (${money(w.penalty)})`)}">Cash out early · ${money(w.net)}</button>` : ''}</td></tr>`;
    }).join('');
    const best12 = SV.bestOffer(S, 12);
    return `<div class="card"><div class="card-head"><h3>🏦 Certificates of deposit (CDs)</h3>
        <div class="muted small">Cash: <b>${money(p.cash)}</b> · In CDs: <b>${money(s.cdValue)}</b> · CD interest: <b>${money(s.cdInterest)}/mo</b></div></div>
      <p class="muted small">A CD is a savings deal with a bank: you leave money with it for a set term and it pays a fixed rate, guaranteed. Rates follow the central bank rate (now <b>${S.market.rate.toFixed(2)}%</b>), change every month, and differ a lot from bank to bank. Pick a rate to see the details.</p>
      <div class="table-wrap"><table class="data cd-board"><thead><tr><th>Term</th>${SV.BANKS.map((b) => `<th class="num"><span data-tip="${esc(b.desc)}">${b.icon} ${esc(b.short)}</span></th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
      <h4>Open a CD</h4>${cdOrderTicket(p, sel)}
    </div>
    ${mine ? `<div class="card"><h3>📄 Your CDs</h3><div class="table-wrap"><table class="data"><thead><tr><th>CD</th><th class="num">APY</th><th class="num">Deposit</th><th class="num">Interest</th><th class="num">Worth now</th><th>Matures in</th><th></th></tr></thead><tbody>${mine}</tbody></table></div>
      <p class="muted small">When a CD matures, your money (plus any interest that compounded) goes back into your cash at payday.</p></div>` : ''}
    <div class="grid-2"><div class="card"><h3>📈 The yield curve ${tip('A chart of interest rates by how long you lock your money up. Its shape tells you what banks expect interest rates to do next.')}</h3>${curve}<p class="small">${curveNote}</p></div>
      <div class="card learn-inline"><h3>🎓 CDs in a nutshell</h3><ul class="tips">
        <li><span>🛡️</span><span><b>Safe.</b> Bank deposits are government-insured (up to $250,000 per bank in the U.S.), and the rate is locked in. You can't lose money — unless you cash out early.</span></li>
        <li><span>🔒</span><span><b>Not liquid.</b> Breaking a CD costs months of interest, so keep your emergency fund somewhere you can reach it.</span></li>
        <li><span>⚖️</span><span><b>Safe means modest.</b> ${best12 ? `The best 12-month CD pays ${best12.apy.toFixed(2)}%` : 'CDs pay modest rates'}: $10,000 earns about ${best12 ? money(10000 * SV.monthlyRate(best12.apy)) : '—'}/mo. Rentals and businesses can pay far more — with far more risk.</span></li>
        <li><span>🪜</span><span><b>Build a ladder.</b> Split your savings across CDs that mature at different times (3, 6, 12, 24 months…). Some money frees up often, and you still capture longer-term rates.</span></li>
        <li><span>🛍️</span><span><b>Shop around.</b> Big branch banks often pay a fraction of what online banks and credit unions pay for the exact same safety.</span></li>
      </ul><p class="small"><a href="learn.html#cds" target="_blank" rel="noopener">Read more about CDs, APY and laddering →</a></p></div></div>`;
  }

  // ---------------------------------------------------------------- Portfolio
  function renderPortfolio(p, s) {
    const canAct = S.phase === 'turn' && !p.finished;
    const props = p.properties.map((pr) => {
      const sale = C.propertySale(S, pr);
      const cf = C.propertyCashflow(pr);
      const status = pr.rehabLeft > 0 ? `<span class="badge-pill neutral">🔨 Renovating · ${plural(pr.rehabLeft, 'turn')}</span>` : pr.str ? '<span class="badge-pill neutral">Short-term rental</span>' : '';
      return `<tr><td><b>${esc(pr.icon)} ${esc(pr.name)}</b><br>${status}<span class="muted small">${pr.acquiredFrom ? `Bought from ${esc(pr.acquiredFrom)} in month ${pr.boughtRound}` : `Bought month ${pr.boughtRound} for ${money(pr.purchasePrice)}`}</span></td>
        <td class="num">${money(sale.value)}${pr.rehabLeft ? '' : `<br><span class="small ${toneOf(sale.value - pr.purchasePrice)}">${spct(sale.value / pr.purchasePrice - 1)} since bought</span>`}</td><td class="num">${pr.mortgage ? money(pr.mortgage.balance) : '—'}</td><td class="num">${money(sale.value - sale.loan)}</td>
        <td class="num">${pr.land ? '—' : money(pr.rehabLeft ? 0 : pr.rent)}</td><td class="num">−${money(pr.rehabLeft ? Math.round(pr.opex * 0.5) : pr.opex)}${pr.mortgage ? `<br><span class="muted small">−${money(pr.mortgage.payment)} mortgage</span>` : ''}</td>
        <td class="num ${toneOf(cf)}"><b>${signed(cf)}</b></td>
        <td>${canAct && !pr.rehabLeft ? `<button class="btn sm" data-action="sell-asset" data-kind="property" data-id="${pr.id}">Sell · net ${money(sale.net)}</button>` : ''}</td></tr>`;
    }).join('');
    const bizs = p.businesses.filter((b) => b.kind !== 'startup').map((b) => {
      const cf = C.businessCashflow(b);
      const sale = C.businessSale(b);
      const tier = b.founded && b.tier ? D.VENTURE_TIERS.find((t) => t.id === b.tier) : null;
      let status = b.rampLeft > 0 ? `🚧 ${b.founded ? 'Opening' : 'Launching'} · ${plural(b.rampLeft, 'turn')}` : `Performance ${Math.round(b.performance * 100)}% ${tip('100% = normal. Business income drifts up and down from month to month.')}`;
      if (tier && !b.rampLeft) status = `<span class="badge-pill ${tier.id === 'struggle' ? 'bad' : 'good'}">${tier.icon} ${esc(tier.label)}</span> <span class="muted small">open ${plural(b.monthsOpen || 0, 'month')}</span><br>${status}`;
      if (b.crisis) status = `<span class="badge-pill bad">🆘 Cash crunch</span><br>${status}`;
      const kind = b.kind === 'side' ? 'Side project' : b.founded ? 'Self-started business' : 'Business';
      return `<tr><td><b>${esc(b.icon)} ${esc(b.name)}</b><br><span class="muted small">${kind} · risk ${esc(b.risk || '—')}</span></td>
        <td>${status}</td><td class="num">${money(C.businessProfit(b))}</td><td class="num">${b.loan ? `−${money(b.loan.payment)}` : '—'}</td>
        <td class="num ${toneOf(cf)}"><b>${signed(cf)}</b></td><td class="num">${money(sale.value)}</td>
        <td>${canAct ? `<button class="btn sm" data-action="sell-asset" data-kind="business" data-id="${b.id}">Sell · net ${money(sale.net)}</button>` : ''}</td></tr>`;
    }).join('');
    const startups = p.businesses.filter((b) => b.kind === 'startup').map((b) => `<tr><td><b>${esc(b.icon)} ${esc(b.name)}</b></td><td class="num">${money(b.invested)}</td><td>~${plural(Math.max(0, b.monthsLeft), 'turn')}</td>
      <td>${canAct ? `<button class="btn sm" data-action="sell-asset" data-kind="business" data-id="${b.id}" data-tip="Early investors can sometimes sell their stake to someone else — at a steep discount.">Sell stake · ${money(b.invested * 0.5)}</button>` : ''}</td></tr>`).join('');
    const notes = p.notes.map((n) => `<tr><td><b>${esc(n.icon)} ${esc(n.name)}</b></td><td class="num">${money(n.principal)}</td><td class="num">${n.rate.toFixed(1)}%</td><td class="num pos">+${money(C.noteIncome(n))}</td><td>${plural(n.monthsLeft, 'month')}</td>
      <td>${canAct ? `<button class="btn sm" data-action="sell-asset" data-kind="note" data-id="${n.id}">Sell · ${money(n.principal * 0.95)}</button>` : ''}</td></tr>`).join('');
    const coll = p.collectibles.map((c) => `<tr><td><b>${esc(c.icon)} ${esc(c.name)}</b></td><td class="num">${money(c.cost)}</td><td class="num ${toneOf(c.value - c.cost)}">${money(c.value)}</td><td class="num">${c.upkeep ? `−${money(c.upkeep)}` : '—'}</td>
      <td>${canAct ? `<button class="btn sm" data-action="sell-asset" data-kind="collectible" data-id="${c.id}">Auction · ${money(c.value * 0.9)}</button>` : ''}</td></tr>`).join('');
    const empty = !props && !bizs && !startups && !notes && !coll && !(p.cds || []).length;
    const alloc = allocationBar([
      { label: 'Cash', value: Math.max(0, p.cash), color: ALLOC_COLORS.cash },
      { label: 'CDs', value: s.cdValue, color: ALLOC_COLORS.cds },
      { label: 'Stocks', value: s.stocksValue, color: ALLOC_COLORS.stocks },
      { label: 'Real estate equity', value: s.propValue - s.propDebt, color: ALLOC_COLORS.realestate },
      { label: 'Businesses', value: s.bizValue - s.bizDebt, color: ALLOC_COLORS.business },
      { label: 'Lending notes', value: s.notesValue, color: ALLOC_COLORS.notes },
      { label: 'Collectibles', value: s.collValue, color: ALLOC_COLORS.collect },
      { label: 'Your home (equity)', value: s.home - (p.debts.find((d) => d.type === 'mortgage') || { balance: 0 }).balance, color: ALLOC_COLORS.home },
      { label: 'Options & shorts', value: s.optionsValue + s.shortCollateral - s.shortLiability, color: ALLOC_COLORS.options }
    ]);
    const homeCard = renderHousing(p, s, canAct);
    const table = (title, head, body) => (body ? `<div class="card"><h3>${title}</h3><div class="table-wrap"><table class="data"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div></div>` : '');
    return `<div class="card"><h3>🧭 Where your money is ${tip('Asset allocation: how your wealth is split across types of assets. Spreading it out (diversifying) lowers the risk of one bad event sinking you.')}</h3>
        ${alloc || '<p class="muted">Nothing yet.</p>'}
        <div class="kv-grid">${kv('Passive income', `${money(s.passive)}/mo`, toneOf(s.passive))}${kv('Freedom goal', `${money(s.target)}/mo`)}${kv('Total assets', money(s.assets))}${kv('Total debts', money(s.liabilities))}</div></div>
      ${homeCard}
      ${empty ? '<div class="card"><p class="muted">You don\'t own any real estate, businesses or other investments yet. Deals appear at random at the start of turns — watch the <b>This Month</b> tab. Stocks are always available in the <b>Stocks</b> tab.</p></div>' : ''}
      ${table('🏘️ Real estate', ['Property', 'Value', 'Mortgage', 'Equity ' + tip('Value minus what you still owe — the part you actually own.'), 'Rent', 'Expenses', 'Cashflow', ''], props)}
      ${table('🏪 Businesses & side projects', ['Business', 'Status', 'Profit', 'Loan', 'Cashflow', 'Value ' + tip('Roughly 2.5 years of profit for businesses (1.5 for side projects).'), ''], bizs)}
      ${renderFounder(p)}
      ${table('🚀 Startup investments', ['Company', 'Invested', 'Outcome in', ''], startups)}
      ${table('📜 Lending notes', ['Note', 'Principal', 'Rate', 'Interest', 'Matures in', ''], notes)}
      ${table('💎 Collectibles', ['Item', 'Paid', 'Est. value', 'Upkeep', ''], coll)}
      ${(p.cds || []).length ? `<div class="card"><h3>🏦 CDs</h3><p>You have ${plural(p.cds.length, 'CD')} worth <b>${money(s.cdValue)}</b>, paying <b>${money(s.cdInterest)}/mo</b> in interest. <button class="btn sm ghost" data-action="tab" data-tab="savings">Manage in Savings &amp; CDs →</button></p></div>` : ''}
      <p class="small muted">Want every dollar in and out on one page? See the <button class="linkish" data-action="tab" data-tab="financials">🧾 Financials</button> tab.</p>`;
  }

  /** Entrepreneurship classes and founder skill. */
  function renderFounder(p) {
    const f = p.founder;
    const next = C.nextCourse(p);
    const steps = D.COURSES.map((c) => {
      const state = f.level >= c.level ? '✅' : f.course && f.course.level === c.level ? '⏳' : '⬜';
      return `<li>${state} <b>${esc(c.icon)} ${esc(c.name)}</b> — ${money(c.cost)}, ${plural(c.turns, 'turn')}. <span class="muted">${esc(c.desc)}</span></li>`;
    }).join('');
    const xp = Math.min(1, f.xp);
    const history = f.launched ? `You've opened ${f.launched} ${f.launched === 1 ? 'business' : 'businesses'} from scratch: ${f.closed} closed and ${f.firstYears} made it through a first year.` : 'You haven\'t started a business from scratch yet.';
    let action;
    if (f.course) action = `⏳ You're taking the <b>${esc(f.course.name)}</b>: ${plural(f.course.turnsLeft, 'turn')} to go.`;
    else if (next) action = `📬 Classes are offered in order. Watch for an invitation to the <b>${esc(next.icon)} ${esc(next.name)}</b> (${money(next.cost)}) — it pops up at random, more often as your founder skill grows.`;
    else action = '🎓 You\'ve finished every class.';
    const compare = next && !f.course ? C.founderSkill(p) + 1 : null;
    return `<div class="card"><h3>🧑‍💼 Entrepreneurship ${tip('Founder skill only affects businesses you start from scratch (the ones marked "Start a business"): better odds, and more of those ideas among your deals. Businesses you buy already have customers and a track record.')}</h3>
      <p>Founder skill: <b>${skillText(p)}</b> — ${f.level} of ${D.COURSES.length} classes finished, plus ${Math.round(xp * 100) / 100} of 1 point of experience. ${esc(history)}</p>
      <p class="small muted">💡 Ideas for businesses to start show up ${MMS.Deals.ideaChance(p) > 0 ? `more often thanks to your skill: an extra one about ${pct(MMS.Deals.ideaChance(p), 0)} of turns` : 'at the usual rate; each class makes extra ones more common'}.</p>
      <ol class="course-list">${steps}</ol>
      <div class="small muted">Launch odds for a business you start from scratch${compare != null ? ' — now → after the next class' : ''}:</div>
      ${ventureOddsHtml(p, compare)}
      <p>${action}</p>
      <div class="lesson">💡 Most new businesses fail because too few customers want what they sell at a price that covers the costs. Training doesn't guarantee success, but planning, testing an idea cheaply first, and knowing your numbers improve the odds. Experience helps too: running a business that lasts a year teaches more than any class.</div></div>`;
  }

  // ---------------------------------------------------------------- Financials
  /** One group of an income statement: a header row with its total, then each item. */
  function stmtGroup(g, sign, key) {
    const open = ui.expand[`fs-${key}`] !== false; // groups start open
    const items = g.items.map((it) => `<div class="frow sub"><span>${esc(it.label)}${it.detail ? `<br><span class="muted small">${esc(it.detail)}</span>` : ''}</span><span class="num ${sign < 0 ? '' : toneOf(it.amount)}">${sign < 0 ? (it.amount < 0 ? `−${money(-it.amount)}` : money(it.amount)) : signed(it.amount)}</span></div>`).join('');
    return `<button class="frow toggle" data-action="toggle-fs" data-key="fs-${key}" aria-expanded="${open}"><span>${open ? '▾' : '▸'} ${esc(g.label)}</span><span class="num ${sign < 0 ? '' : toneOf(g.total)}"><b>${sign < 0 ? money(g.total) : signed(g.total)}</b></span></button>
      ${open ? `<div class="sub-rows">${items}</div>` : ''}`;
  }

  function renderFinancials(p, s) {
    const st = C.statement(S, p);
    const t = st.totals;
    const income = Math.max(0, s.income);
    const savingsRate = income > 0 ? s.cashflow / income : 0;
    const coverage = s.expenses > 0 ? s.passive / s.expenses : 0;
    const homeLoan = C.homeMortgage(p);
    const housingCost = p.expenses.housing + (homeLoan ? homeLoan.payment : 0) - (C.isMarried(p) ? Math.round((p.expenses.housing + (homeLoan ? homeLoan.payment : 0)) / 2) : 0);
    const gross = s.salary + s.gigs + Math.max(0, s.passive);
    const dti = gross > 0 ? s.debt / gross : 0;
    const months = s.expenses > 0 ? p.cash / s.expenses : 0;
    const metric = (label, value, cls, help) => `<div class="metric ${cls || ''}"><span>${label}${help ? ' ' + tip(help) : ''}</span><b>${value}</b></div>`;

    // Where the money comes from / goes (bars).
    const incomeParts = [
      { label: 'Salary', value: s.salary, color: D.COLORS[0] },
      { label: 'Side gigs', value: s.gigs, color: D.COLORS[6] },
      { label: 'Real estate', value: s.realEstate, color: D.COLORS[2] },
      { label: 'Businesses & side projects', value: s.business + s.side, color: D.COLORS[3] },
      { label: 'Dividends', value: s.dividends, color: D.COLORS[1] },
      { label: 'Interest (notes & CDs)', value: s.interest + s.cdInterest, color: D.COLORS[4] }
    ];
    const half = C.isMarried(p) ? 0.5 : 1; // a spouse pays half of living costs and the home mortgage
    const ex = (id) => (p.expenses[id] || 0) * half;
    const debtInterest = t.debtInterest, debtPrincipal = t.debtPrincipal;
    // Your share of debt payments: a spouse pays half of the home mortgage.
    const debtItems = (st.expenses.find((g) => g.id === 'debt') || { items: [] }).items;
    const shareOf = (it) => (it.type === 'mortgage' ? half : 1);
    const myInterest = debtItems.reduce((a, it) => a + it.interest * shareOf(it), 0);
    const myPrincipal = debtItems.reduce((a, it) => a + it.principal * shareOf(it), 0);
    const expenseParts = [
      { label: 'Housing', value: ex('housing'), color: D.COLORS[0] },
      { label: 'Food', value: ex('food'), color: D.COLORS[1] },
      { label: 'Transportation', value: ex('transport'), color: D.COLORS[2] },
      { label: 'Utilities & insurance', value: ex('utilities') + ex('insurance'), color: D.COLORS[6] },
      { label: 'Fun & shopping', value: ex('fun') + ex('misc'), color: D.COLORS[4] },
      { label: 'Children, dating & clubs', value: s.children + s.dating + s.dues, color: D.COLORS[5] },
      { label: 'Debt interest', value: myInterest, color: D.COLORS[7] },
      { label: 'Debt principal', value: myPrincipal, color: D.COLORS[3] }
    ];

    const assets = st.assets.map((a) => row(esc(a.label), money(a.amount), 'sub')).join('');
    const liabs = st.liabilities.length ? st.liabilities.map((l) => row(esc(l.label), money(l.amount), 'sub')).join('') : '<div class="frow sub muted"><span>Nothing owed 🎉</span></div>';

    // Income, expenses and passive income over time (from the end-of-turn snapshots).
    const hist = p.history.filter((h) => h.round > 0);
    const series = [
      { name: 'Total income', color: D.COLORS[0], values: hist.filter((h) => h.income != null).map((h) => ({ x: h.round, y: h.income })) },
      { name: 'Expenses', color: D.COLORS[7], values: hist.filter((h) => h.expenses != null).map((h) => ({ x: h.round, y: h.expenses })) },
      { name: 'Passive income', color: D.COLORS[2], values: hist.map((h) => ({ x: h.round, y: h.passive })) }
    ].filter((x) => x.values.length);
    const chart = hist.length >= 2 ? lineChart('fin-history', series, { label: 'Monthly income, expenses and passive income over time', height: 220, xFmt: (x) => `Month ${x}`, zero: true })
      : '<p class="muted">Play a couple of months to see your income and expenses over time.</p>';

    const st2 = p.stats;
    const life = [
      ['Passive income collected', money(st2.passiveEarned), 'pos'],
      ['CD interest earned', money(st2.cdInterest || 0), 'pos'],
      ['Gains from selling investments', signed(st2.realizedGains), toneOf(st2.realizedGains)],
      ['Interest paid on personal debts', money(st2.interestPaid), 'neg'],
      ['Spent on luxuries', money(st2.luxurySpent), st2.luxurySpent ? 'neg' : ''],
      ['Donated to charity', money(st2.donated)],
      ...(st2.cdPenalties ? [['CD early-withdrawal penalties', money(st2.cdPenalties), 'neg']] : []),
      ...(st2.weddingSpent ? [['Spent on the wedding', money(st2.weddingSpent)]] : []),
      ...(st2.datingSpent ? [['Spent on dates', money(st2.datingSpent)]] : []),
      ...(st2.networkingSpent ? [['Spent on networking', money(st2.networkingSpent)]] : []),
      ...(st2.educationSpent ? [['Spent on entrepreneurship classes', money(st2.educationSpent)]] : []),
      ...(st2.rescueSpent ? [['Put into businesses to survive cash crunches', money(st2.rescueSpent)]] : [])
    ];

    return `<div class="card"><div class="card-head"><h3>🧾 Financial statements</h3><span class="muted small">${esc(p.emoji)} ${esc(p.name)} · month ${S.round} · monthly figures at today's prices</span></div>
        <p class="muted small">Businesses track their money with an <b>income statement</b> (what comes in and goes out each month) and a <b>balance sheet</b> (what you own and owe right now). Here are yours.</p>
        <div class="metrics">
          ${metric('Total income', `${money(s.income)}/mo`)}
          ${metric('Total expenses', `${money(s.expenses)}/mo`)}
          ${metric('Net cashflow', `${signed(s.cashflow)}/mo`, s.cashflow >= 0 ? 'good' : 'bad', 'Income minus expenses: what is left each month to invest or pay down debt.')}
          ${metric('Savings rate', pct(savingsRate, 0), savingsRate >= 0.2 ? 'good' : savingsRate < 0 ? 'bad' : '', 'Cashflow ÷ income. Saving 20% or more of what you earn is a strong habit; people who retire early often save 40–70%.')}
          ${metric('Passive covers', `${pct(coverage, 0)} of expenses`, coverage >= 1 ? 'good' : '', `Passive income ÷ expenses. At 100% your investments pay all your bills; this game asks for ${pct(mult(), 0)}.`)}
          ${metric('Debt-to-income', pct(dti, 0), dti > 0.43 ? 'bad' : dti <= 0.2 ? 'good' : '', 'Debt payments ÷ gross income. Lenders get nervous above about 36–43%.')}
          ${metric('Housing cost', gross > 0 ? `${pct(housingCost / gross, 0)} of income` : '—', gross > 0 && housingCost / gross > 0.35 ? 'bad' : '', 'Rent (or mortgage + upkeep) ÷ income. A common guideline is to keep housing under about 28–30%.')}
          ${metric('Emergency fund', `${months.toFixed(1)} months`, months >= 3 ? 'good' : 'bad', 'Cash ÷ monthly expenses. Aim for 3–6 months. (CDs are close behind, but cost a penalty to break early.)')}
        </div></div>
      <div class="grid-2 fin-grid">
        <div class="card statement-card"><h3>📥 Income statement — money in</h3>
          <div class="fsec">Earned income (you work for it)</div>
          ${st.earned.map((g, i) => stmtGroup(g, 1, `earned-${i}`)).join('')}
          ${row('Total earned income', money(t.earned), 'total')}
          <div class="fsec">Passive income (your money works for you) ${tip('Income from assets — this is what counts toward the freedom meter. Real estate and businesses are shown after their own expenses and loan payments.')}</div>
          ${st.passive.length ? st.passive.map((g) => stmtGroup(g, 1, g.id)).join('') : '<div class="frow sub muted"><span>No passive income yet — buy an asset that pays you every month.</span></div>'}
          ${t.compounding > 0.5 ? `<div class="frow sub muted"><span>Also growing inside compounding CDs (not counted until they mature)</span><span class="num">+${money(t.compounding)}</span></div>` : ''}
          ${row('Total passive income', signed(t.passive), `total ${toneOf(t.passive)}`)}
          ${row('Total income', money(t.income), 'big')}
          <h4>Where your income comes from</h4>${allocationBar(incomeParts.filter((x) => x.value > 0)) || '<p class="muted small">No income this month.</p>'}
        </div>
        <div class="card statement-card"><h3>📤 Income statement — money out</h3>
          ${st.expenses.map((g) => stmtGroup(g, -1, g.id)).join('')}
          ${row('Total expenses', money(t.expenses), 'total')}
          <div class="frow big"><span>Net monthly cashflow</span><span class="num ${toneOf(t.cashflow)}">${signed(t.cashflow)}</span></div>
          <h4>Where your money goes ${tip(C.isMarried(p) ? 'Your share, after your spouse pays half of the household bills and the home mortgage.' : 'Each slice is a share of your total monthly expenses.')}</h4>
          ${allocationBar(expenseParts) || '<p class="muted small">No expenses.</p>'}
          ${s.debt > 0 ? `<div class="lesson sm">💡 Of your ${money(s.debt)}/mo of debt payments, <b>${money(debtInterest)}</b> is interest — the true cost of borrowing — and <b>${money(debtPrincipal)}</b> pays down what you owe. As a loan shrinks, more of each payment goes to principal.${t.assetLoanInterest > 0.5 ? ` Your investment loans add another ${money(t.assetLoanInterest)}/mo of interest, already taken out of those assets' cashflow above.` : ''}</div>` : ''}
        </div>
      </div>
      <div class="grid-2 fin-grid">
        <div class="card"><h3>⚖️ Balance sheet</h3>
          <div class="fsec">Assets (what you own)</div>${assets}${row('Total assets', money(t.assets), 'total')}
          <div class="fsec">Liabilities (what you owe)</div>${liabs}${row('Total liabilities', money(t.liabilities), 'total')}
          <div class="frow big"><span>Net worth ${tip('Assets minus liabilities. Your home counts toward net worth, but not toward passive income — it doesn\'t pay you rent.')}</span><span class="num ${toneOf(t.netWorth)}">${money(t.netWorth)}</span></div>
        </div>
        <div class="card"><h3>🗓️ Since the game began</h3>
          <div class="kv-grid one-col">${life.map(([l, v, c]) => kv(esc(l), v, c)).join('')}</div>
        </div>
      </div>
      <div class="card"><h3>📉 Income vs. expenses over time</h3>${chart}
        <p class="small muted">You're financially free when the green passive-income line climbs to ${fmtMult(mult())} the expenses line. Two levers: push passive income up, and push expenses down.</p></div>
      <div class="lesson">💡 <b>Reading your statements.</b> Wealthy people and companies watch both. The income statement shows whether you're getting ahead each month; the balance sheet shows what all those months have added up to. Buying an asset moves cash into something that pays you; buying a liability (a car loan, a credit-card splurge) adds a monthly expense. <a href="learn.html#statements" target="_blank" rel="noopener">Learn more about financial statements →</a></div>`;
  }

  // ---------------------------------------------------------------- Trade (multiplayer)
  /** The trade being built this turn; starts fresh every turn. Keys are "kind:id"; stock values are share counts. */
  function tradeDraft(p) {
    const key = `${S.round}:${p.id}`;
    if (!ui.trade || ui.trade.key !== key) ui.trade = { key, to: null, give: {}, get: {}, giveCash: 0, getCash: 0 };
    const partners = S.players.filter((x) => x.id !== p.id && !x.finished);
    if (!partners.some((x) => x.id === ui.trade.to)) {
      ui.trade.to = partners.length ? partners[0].id : null;
      ui.trade.get = {};
      ui.trade.getCash = 0;
    }
    return ui.trade;
  }

  function tradeOffer(p) {
    const t = tradeDraft(p);
    const side = (sel, cash) => ({
      cash: Math.max(0, Number(cash) || 0),
      items: Object.entries(sel).filter(([, v]) => v).map(([k, v]) => {
        const i = k.indexOf(':');
        const kind = k.slice(0, i), id = k.slice(i + 1);
        return kind === 'stock' ? { kind, id, shares: Math.floor(Number(v) || 0) } : { kind, id };
      }).filter((it) => it.kind !== 'stock' || it.shares > 0)
    });
    return { from: p.id, to: t.to, give: side(t.give, t.giveCash), get: side(t.get, t.getCash) };
  }

  const ASSET_KIND_LABELS = { property: 'Real estate', business: 'Businesses & startups', note: 'Lending notes', collectible: 'Collectibles', stock: 'Stocks' };

  function assetMeta(a) {
    const bits = [`worth ${money(a.value)}`];
    if (a.loan > 0) bits.push(`<span class="neg">${money(a.loan)} loan comes with it</span>`);
    if (Math.abs(a.cashflow) >= 0.5) bits.push(`<span class="${toneOf(a.cashflow)}">${signed(a.cashflow)}/mo</span>`);
    if (a.note) bits.push(esc(a.note));
    return bits.join(' · ');
  }

  /** One column of the trade builder: everything `owner` could put in, plus cash. */
  function tradeColumn(owner, sideId, sel, cash, title) {
    const assets = T.tradeableAssets(S, owner);
    const groups = Object.keys(ASSET_KIND_LABELS).map((kind) => {
      const rows = assets.filter((a) => a.kind === kind).map((a) => {
        const key = `${a.kind}:${a.id}`;
        if (a.kind === 'stock') {
          const v = sel[key] || '';
          return `<div class="trade-item"><span class="ti-name">${esc(a.icon)} <b>${esc(a.ticker)}</b> <span class="muted small">${money(a.price, 2)}/share · ${esc(a.note)} · ${money(a.value)}</span></span>
            <span class="ti-qty"><input type="number" class="qty" min="0" max="${a.maxShares}" step="1" value="${esc(v)}" placeholder="0" data-trade-side="${sideId}" data-key="${esc(key)}" aria-label="Shares of ${esc(a.ticker)} to trade"><span class="muted small">shares</span></span></div>`;
        }
        return `<label class="trade-item"><input type="checkbox" ${sel[key] ? 'checked' : ''} data-trade-side="${sideId}" data-key="${esc(key)}">
          <span class="ti-name">${esc(a.icon)} <b>${esc(a.name)}</b><br><span class="muted small">${assetMeta(a)}</span></span>
          <b class="num">${money(a.equity)}</b></label>`;
      }).join('');
      return rows ? `<div class="trade-group"><div class="eyebrow">${ASSET_KIND_LABELS[kind]}</div>${rows}</div>` : '';
    }).join('');
    return `<div class="card"><h3>${title}</h3>
      ${groups || '<p class="muted">No assets to trade yet.</p>'}
      <div class="trade-item trade-cash"><span class="ti-name">💵 <b>Cash</b> <span class="muted small">(has ${money(owner.cash)})</span></span>
        <span class="ti-qty">$<input type="number" class="qty wide" min="0" step="100" value="${Number(cash) || ''}" placeholder="0" data-trade-side="${sideId}" data-key="cash" aria-label="Cash"></span></div>
    </div>`;
  }

  function tradeSummaryHtml(p) {
    const offer = tradeOffer(p);
    const d = T.describe(S, offer);
    const other = C.getPlayer(S, offer.to);
    if (!other) return '';
    const empty = !offer.give.items.length && !offer.get.items.length && !offer.give.cash && !offer.get.cash;
    if (empty) return `<p class="muted">Tick the assets you'd give and the ones you'd like from ${esc(other.name)}, then add cash on either side to set the price.</p>`;
    const g = d.give, r = d.get;
    const loansIn = r ? r.loan : 0, loansOut = g ? g.loan : 0;
    const rows = g && r ? `<div class="kv-grid">
        ${kv('You give (market value)', money(g.equity + g.cash), '', 'Assets at today\'s market value minus any loan that goes with them, plus cash.')}
        ${kv('You get (market value)', money(r.equity + r.cash))}
        ${kv('Net for you at market value', signed(d.netValue), toneOf(d.netValue), 'Positive means you get more than you give, judged at market prices. A trade can still make sense if it fits your plan — e.g. swapping a growth stock for a rental that pays every month.')}
        ${kv('Your monthly cashflow', `${signed(d.netCashflow)}/mo`, toneOf(d.netCashflow), 'Passive income you gain minus passive income you give up. Only passive income counts toward freedom.')}
        ${loansIn ? kv('Loans you take over', money(loansIn), 'neg') : ''}${loansOut ? kv('Loans you hand off', money(loansOut), 'pos') : ''}
        ${kv('Your cash after', money(p.cash - g.cash + r.cash))}</div>` : '';
    const warn = d.ok && d.netValue < -1000 ? `<div class="note">⚠️ At market value you'd be giving away ${money(-d.netValue)} more than you get.</div>` : '';
    const asks = (S.turn && S.turn.tradeAsks && S.turn.tradeAsks[other.id]) || 0;
    const botNote = other.bot ? `<p class="muted small">🤖 ${esc(other.name)} is a computer opponent (${esc(botLevel(other).name)}) and answers right away. It only agrees to trades that leave it better off. Offers left this month: ${Math.max(0, E.MAX_BOT_OFFERS - asks)}.</p>`
      : `<p class="muted small">${esc(other.name)} will be asked to accept or decline on this device.</p>`;
    return `${rows}${warn}${d.ok ? '' : `<div class="note">${esc(d.reason)}</div>`}${botNote}
      <div class="btn-row"><button class="btn primary" data-action="trade-propose" ${d.ok ? '' : 'disabled'}>Offer this trade to ${esc(other.name)}</button>
      <button class="btn ghost" data-action="trade-clear">Clear</button></div>`;
  }

  function updateTradeSummary() {
    const el = document.getElementById('trade-summary');
    if (el && S && S.turn) el.innerHTML = tradeSummaryHtml(C.currentPlayer(S));
  }

  function renderTrade(p) {
    const lesson = '<div class="lesson">💡 <b>Every trade has two sides.</b> A fair price is whatever both people agree on, but judge it by what it does to <i>your</i> plan: how much passive income you gain or give up, any loan you take over, and how much cash you have left for the next deal. Market value is only a starting point — an asset can be worth more to someone who needs its cashflow.</div>';
    if (!(S.phase === 'turn' && C.currentPlayer(S).id === p.id && !p.finished)) {
      return `<div class="card"><h3>🤝 Trade with other players</h3><p class="muted">You can offer trades during your own turn.</p>${lesson}</div>`;
    }
    const t = tradeDraft(p);
    const partners = S.players.filter((x) => x.id !== p.id && !x.finished);
    if (!partners.length) return `<div class="card"><h3>🤝 Trade with other players</h3><p class="muted">Everyone else has reached financial freedom, so there's no one left to trade with.</p></div>`;
    const other = C.getPlayer(S, t.to);
    return `<div class="card"><div class="card-head"><h3>🤝 Trade with</h3>
        <div class="seg-control" role="group" aria-label="Trade partner">${partners.map((x) => `<button class="btn sm ${x.id === t.to ? 'primary' : 'ghost'}" data-action="trade-to" data-id="${x.id}" aria-pressed="${x.id === t.to}">${esc(x.emoji)} ${esc(x.name)}${x.bot ? ' 🤖' : ''}</button>`).join('')}</div></div>
        <p class="muted small">Put in any mix of assets and cash on either side — you set the price. Your home, options and short positions can't be traded.</p></div>
      <div class="grid-2">${tradeColumn(p, 'give', t.give, t.giveCash, `You give (${esc(p.emoji)} ${esc(p.name)})`)}${tradeColumn(other, 'get', t.get, t.getCash, `You get (${esc(other.emoji)} ${esc(other.name)})`)}</div>
      <div class="card"><h3>📋 The deal</h3><div id="trade-summary">${tradeSummaryHtml(p)}</div>${lesson}</div>`;
  }

  // ---------------------------------------------------------------- Housing (the home you live in)
  function renderHousing(p, s, canAct) {
    const mort = C.homeMortgage(p);
    const listings = (S.turn && S.turn.playerId === p.id && S.turn.homes) || [];
    let top;
    if (p.home) {
      const sale = C.homeSale(S, p);
      const change = s.home - p.home.purchasePrice;
      const rent = Deals.rentFor(s.home);
      top = `<p><b>${esc(p.home.name || 'Your home')}</b> — you own it${p.home.boughtRound ? ` (bought in month ${p.home.boughtRound})` : ''}.</p>
        <div class="kv-grid">${kv('Estimated value', money(s.home))}${kv(p.home.boughtRound ? 'Change since you bought it' : 'Change since the game began', `${signed(change)} (${spct(change / p.home.purchasePrice)})`, toneOf(change), 'Your home moves with the regional housing market and with its own neighborhood. It is only a real gain once you sell.')}
        ${kv('Mortgage owed', mort ? money(mort.balance) : '$0 — paid off!')}${kv('Your equity', money(s.home - (mort ? mort.balance : 0)), '', 'Value minus the mortgage: the part of the house you actually own.')}
        ${kv('Monthly cost', `${money((mort ? mort.payment : 0) + p.expenses.housing)}/mo`, '', 'Mortgage payment plus property taxes, insurance and upkeep.')}${kv('If you sold today', `${money(sale.net)} after 6% costs${mort ? ' & the mortgage' : ''}`)}</div>
        ${canAct ? `<div class="btn-row"><button class="btn sm" data-action="sell-home" data-rent="similar" ${sale.net < 0 && p.cash < -sale.net ? 'disabled data-tip="Your home is underwater and you can\'t cover the difference"' : ''}>Sell &amp; rent a similar place (~${money(rent)}/mo)</button>
          <button class="btn sm ghost" data-action="sell-home" data-rent="smaller" ${sale.net < 0 && p.cash < -sale.net ? 'disabled' : ''}>Sell &amp; rent smaller (~${money(rent * 0.7)}/mo)</button></div>` : ''}`;
    } else {
      top = `<p>You rent your home for <b>${money(p.expenses.housing)}/mo</b>${C.isMarried(p) ? ' (split with your spouse)' : ''}. Renting is flexible and has no upkeep surprises, but rent tends to rise and builds no equity.</p>`;
    }
    const rows = listings.map((h) => {
      const opts = Deals.DOWN_OPTIONS.map((dp) => {
        const t = Deals.homePurchaseTerms(S, p, h, dp);
        return `<button class="btn sm ${dp === 0.2 ? 'primary' : 'ghost'}" data-action="buy-home" data-id="${h.id}" data-down="${dp}" ${!canAct || t.reason ? `disabled data-tip="${esc(t.reason || 'Not your turn')}"` : `data-tip="${esc(`${money(t.loan)} mortgage at ${t.rate.toFixed(3)}%. DTI after: ${Math.round(t.dti * 100)}%`)}"`}>${pct(dp, 0)} down: ${money(t.down + t.closing)} now · ${money(t.monthly)}/mo</button>`;
      }).join('');
      return `<tr><td><b>${esc(h.name)}</b><br><span class="muted small">${{ starter: 'Starter home', similar: 'Similar to now', upgrade: 'Upgrade' }[h.tier]} · taxes &amp; upkeep ${money(h.ownerCosts)}/mo</span></td>
        <td class="num">${money(h.price)}</td><td><div class="btn-row">${opts}</div></td></tr>`;
    }).join('');
    return `<div class="card"><h3>🏡 Where you live</h3>${top}
      ${rows ? `<h4>Homes for sale this month ${tip('New listings appear every turn. The price includes 3% closing costs on top of the down payment. Smaller down payments come with a higher interest rate.')}</h4>
        ${p.home ? '<p class="muted small">Buying another home sells your current one first — the money from the sale goes toward the new down payment.</p>' : ''}
        <div class="table-wrap"><table class="data"><thead><tr><th>Home</th><th class="num">Price</th><th>Cash now · monthly cost (mortgage + taxes &amp; upkeep)</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      <div class="lesson">💡 <b>Rent vs. buy.</b> Your home counts toward net worth, but it isn't passive income — it costs you every month. Owning builds equity and locks in your payment; renting keeps cash free to invest and lets you move cheaply. Banks usually cap all debt payments at ${pct(Deals.MAX_DTI, 0)} of income ("debt-to-income").</div></div>`;
  }

  // ---------------------------------------------------------------- Debt & budget
  function renderDebt(p, s) {
    const canAct = S.phase === 'turn' && !p.finished;
    const debts = p.debts.slice().sort((a, b) => b.apr - a.apr).map((d) => {
      const months = C.monthsToPayoff(d.balance, d.apr, d.payment);
      const left = E.interestLeft(d.balance, d.apr, d.payment);
      return `<tr><td><b>${esc(D.DEBT_TYPES[d.type] ? D.DEBT_TYPES[d.type].icon : '💳')} ${esc(d.name)}</b>${d.revolving ? `<br><span class="muted small">Minimum payment = 3% of balance</span>` : ''}</td>
        <td class="num">${money(d.balance)}</td><td class="num ${d.apr >= 15 ? 'neg' : ''}">${d.apr.toFixed(2)}%</td><td class="num">${money(d.payment)}</td>
        <td class="num">${money(d.balance * d.apr / 1200)}</td>
        <td>${Number.isFinite(months) ? `${plural(months, 'month')}<br><span class="muted small">${money(left)} interest to go</span>` : 'Never at this rate'}</td>
        <td class="trade">${canAct ? `<input type="number" min="1" step="1" class="qty" id="pay-${d.id}" placeholder="$" aria-label="Amount to pay">
          <div class="trade-btns"><button class="btn sm" data-action="pay-debt" data-id="${d.id}">Pay</button><button class="btn sm primary" data-action="payoff-debt" data-id="${d.id}" ${p.cash < d.balance ? 'disabled data-tip="Not enough cash to pay it all"' : ''}>Pay off ${money(d.balance)}</button></div>` : ''}</td></tr>`;
    }).join('');
    const loans = [
      ...p.properties.filter((x) => x.mortgage).map((x) => ({ kind: 'property', id: x.id, name: `${x.icon} ${x.name}`, loan: x.mortgage })),
      ...p.businesses.filter((x) => x.loan).map((x) => ({ kind: 'business', id: x.id, name: `${x.icon} ${x.name}`, loan: x.loan }))
    ].map((l) => {
      const months = C.monthsToPayoff(l.loan.balance, l.loan.apr, l.loan.payment);
      return `<tr><td><b>${esc(l.name)}</b></td><td class="num">${money(l.loan.balance)}</td><td class="num">${l.loan.apr.toFixed(2)}%</td><td class="num">${money(l.loan.payment)}</td>
        <td>${Number.isFinite(months) ? plural(months, 'month') : '—'}</td>
        <td class="trade">${canAct ? `<input type="number" min="1" step="1" class="qty" id="pay-${l.id}" placeholder="$" aria-label="Amount to pay">
          <div class="trade-btns"><button class="btn sm" data-action="pay-asset" data-kind="${l.kind}" data-id="${l.id}">Pay</button><button class="btn sm primary" data-action="payoff-asset" data-kind="${l.kind}" data-id="${l.id}" ${p.cash < l.loan.balance ? 'disabled data-tip="Not enough cash to pay it all"' : ''}>Pay off</button></div>` : ''}</td></tr>`;
    }).join('');
    const limit = C.loanLimit(S, p);
    const rate = C.bankRate(S);
    const ds = E.downshiftInfo(S, p);
    const life = C.lifestyleOf(p);
    return `<div class="card"><h3>💳 Personal debts</h3>
        ${debts ? `<div class="table-wrap"><table class="data"><thead><tr><th>Debt</th><th class="num">Balance</th><th class="num">APR ${tip('Annual percentage rate: the yearly interest charged on the balance.')}</th><th class="num">Payment</th><th class="num">Interest this month</th><th>Paid off in</th><th>Pay down</th></tr></thead><tbody>${debts}</tbody></table></div>
        <p class="muted small">Total owed: <b>${money(s.debtBalance)}</b> · Monthly payments: <b>${money(s.debt)}</b>. Every dollar of payments you eliminate lowers your freedom target by ${money(mult())}.</p>
        <div class="lesson">💡 <b>Two ways to pay off debt.</b> The <i>avalanche</i> method pays the highest interest rate first (sorted above) and saves the most money. The <i>snowball</i> method pays the smallest balance first for quick wins — and here, each loan paid off immediately frees up its whole monthly payment. Extra payments on fixed loans don't lower the monthly payment; they finish the loan sooner and save interest.</div>`
        : '<p>🎉 You have no personal debt. Your money is all yours!</p>'}
      </div>
      ${loans ? `<div class="card"><h3>🏘️ Investment loans</h3><p class="muted small">Mortgages and loans on your investments. Their payments are already subtracted from each asset's cashflow — paying one off turns that payment into extra passive income.</p>
        <div class="table-wrap"><table class="data"><thead><tr><th>Asset</th><th class="num">Balance</th><th class="num">APR</th><th class="num">Payment</th><th>Paid off in</th><th>Pay down</th></tr></thead><tbody>${loans}</tbody></table></div></div>` : ''}
      <div class="card"><h3>🏦 The bank</h3>
        <p>Bank loans cost <b>${rate.toFixed(2)}% APR</b> (the central bank rate + 6.5%) and are repaid over 5 years. The bank will lend you up to <b>${money(limit)}</b> — it makes sure the new payment fits within 60% of your monthly cashflow.</p>
        ${canAct ? `<div class="trade-row"><input type="number" min="1000" step="1000" class="qty wide" id="borrow-amt" placeholder="Amount (multiples of $1,000)" aria-label="Amount to borrow"><button class="btn primary" data-action="borrow" ${limit < 1000 ? 'disabled' : ''}>Borrow</button></div>` : ''}
        <div class="lesson">💡 Borrowing raises your monthly expenses, which raises your freedom target. It only makes sense if what you buy pays you more each month than the loan costs — that's "good debt".</div>
      </div>
      <div class="card"><h3>🏡 Lifestyle & budget</h3>
        <p>You live a <b>${life.icon} ${life.name}</b> lifestyle: ${esc(life.desc)} Living expenses are <b>${money(s.living)}</b>/mo${s.children ? ` plus ${money(s.children)}/mo for your children` : ''}.</p>
        <div class="kv-grid">${D.EXPENSES.map((cat) => kv(esc(cat.id === 'housing' ? (p.ownsHome ? 'Housing (taxes, insurance, upkeep)' : 'Housing (rent)') : cat.label), money(p.expenses[cat.id]))).join('')}</div>
        ${p.lifestyle > 0 ? `<p>Downshift to a <b>${ds.next.icon} ${ds.next.name}</b> lifestyle: a one-time moving cost of <b>${money(ds.cost)}</b>, then <b>${money(ds.savings)}/mo</b> lower expenses — and a <b>${money(ds.savings * mult())}/mo</b> lower freedom target.</p>
          ${canAct ? `<button class="btn" data-action="downshift" ${ds.reason ? `disabled data-tip="${esc(ds.reason)}"` : ''}>Downshift lifestyle</button>` : ''}` : '<p class="muted">You\'re already living as frugally as possible.</p>'}
      </div>
      ${renderFamilyNetwork(p, s, canAct)}`;
  }

  function renderFamilyNetwork(p, s, canAct) {
    const r = p.relationship;
    const net = p.network;
    let rel;
    if (r.status === 'dating') rel = `You're dating <b>${esc(r.partner.emoji)} ${esc(r.partner.name)}</b> (since month ${r.since}). Dates cost about <b>${money(r.datingCost)}/mo</b>. After a while together, you may get the chance to marry.`;
    else if (r.status === 'married') rel = `You're married to <b>${esc(r.partner.emoji)} ${esc(r.partner.name)}</b> (since month ${r.since}). ${esc(r.partner.name)} pays half the household bills${C.homeMortgage(p) ? ' (including the mortgage)' : ''} — <b>${money(s.partner)}/mo</b>${p.children ? ` — and half of the children's costs` : ''}.`;
    else rel = `You're single${r.divorces ? ' (divorced)' : ''}. You might meet someone at any time.`;
    const level = C.networkLevel(p);
    const parts = [];
    if (net.club) parts.push(`a member of the <b>${esc(net.club.name)}</b> (${money(net.club.dues)}/mo)`);
    if (net.conferenceTurns > 0) parts.push(`riding <b>${plural(net.conferenceTurns, 'more turn')}</b> of conference contacts`);
    const netText = level
      ? `You're ${parts.join(' and ')}. Networking level <b>${level}/2</b>: raises are ${pct(0.5 * level, 0)} more likely, promotions ${pct(0.4 * level, 0)} more likely, side gigs come more often, and a layoff would last at most ${plural(MMS.Events.maxJobSearch(p), 'month')} (instead of 6).`
      : 'No networking right now. Conference and club invitations show up at random while you have a job.';
    return `<div class="card"><h3>💞 Family &amp; network</h3>
      <p>${rel}</p>${p.children ? `<p>👶 ${p.children} ${p.children === 1 ? 'child' : 'children'} — ${money(s.children)}/mo${p.childShare < 1 ? ' (your half)' : ''}.</p>` : ''}
      <p>${netText}</p>
      ${net.club && canAct ? `<button class="btn sm" data-action="cancel-club">Cancel club membership (save ${money(net.club.dues)}/mo)</button>` : ''}
      <div class="lesson">💡 Life choices are money choices: dating, a wedding and children all raise your expenses — while a spouse who shares the bills lowers them. Networking costs money up front but can raise your pay for years.</div></div>`;
  }

  // ---------------------------------------------------------------- Standings
  function renderStandings() {
    const rows = E.standings(S).map(({ p, s }, i) => `<tr class="${p.id === viewPlayer().id ? 'cur' : ''}">
      <td>${p.place ? `🏆 ${p.place}` : i + 1}</td>
      <td><span class="dot" style="background:${p.color}"></span> ${esc(p.emoji)} <b>${esc(p.name)}</b>${botTag(p)}<br><span class="muted small">${esc(C.jobTitle(p))}</span></td>
      <td class="num">${money(p.cash)}</td><td class="num">${money(s.netWorth)}</td><td class="num">${money(s.passive)}</td><td class="num">${money(s.target)}</td>
      <td><div class="mini-meter wide" style="--pc:${p.color}"><div style="width:${Math.min(100, s.progress * 100).toFixed(1)}%"></div></div><span class="small">${pct(s.progress, 0)}</span></td></tr>`).join('');
    const metrics = { netWorth: ['Net worth', (v) => compact(v)], passive: ['Passive income / mo', (v) => compact(v)], progress: ['Freedom meter', (v) => pct(v, 0)] };
    const [mlabel, mfmt] = metrics[ui.chartMetric];
    const series = S.players.map((p) => {
      const pts = p.history.map((h) => ({ x: h.round, y: h[ui.chartMetric] }));
      const live = C.summarize(S, p);
      const lastRound = pts.length ? pts[pts.length - 1].x : -1;
      if (lastRound < S.round && !p.finished) pts.push({ x: S.round, y: ui.chartMetric === 'netWorth' ? live.netWorth : ui.chartMetric === 'passive' ? live.passive : live.progress });
      return { name: p.name, color: p.color, values: pts };
    });
    return `<div class="card"><h3>🏆 Standings</h3>
        <div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Player</th><th class="num">Cash</th><th class="num">Net worth</th><th class="num">Passive/mo</th><th class="num">Goal/mo</th><th>Freedom</th></tr></thead><tbody>${rows}</tbody></table></div></div>
      <div class="card"><div class="card-head"><h3>📉 Progress over time</h3>
        <div class="seg-control" role="group" aria-label="Chart metric">${Object.entries(metrics).map(([k, [l]]) => `<button class="btn sm ${ui.chartMetric === k ? 'primary' : 'ghost'}" data-action="chart-metric" data-metric="${k}" aria-pressed="${ui.chartMetric === k}">${l}</button>`).join('')}</div></div>
        ${lineChart('standings', series, { label: `${mlabel} by month`, yFmt: mfmt, xFmt: (x) => `Month ${x}`, zero: true })}
      </div>`;
  }

  // ---------------------------------------------------------------- Learn
  function corrOf(a, b) {
    const n = Math.min(a.history.length, b.history.length, 25);
    const ra = [], rb = [];
    for (let i = a.history.length - n + 1, j = b.history.length - n + 1; i < a.history.length; i++, j++) {
      ra.push(Math.log(a.history[i] / a.history[i - 1]));
      rb.push(Math.log(b.history[j] / b.history[j - 1]));
    }
    const ma = ra.reduce((x, y) => x + y, 0) / ra.length, mb = rb.reduce((x, y) => x + y, 0) / rb.length;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < ra.length; i++) { sab += (ra[i] - ma) * (rb[i] - mb); saa += (ra[i] - ma) ** 2; sbb += (rb[i] - mb) ** 2; }
    return sab / Math.sqrt(saa * sbb || 1);
  }

  function renderLearn(p, s) {
    const sec = S.market.securities;
    const worst = p.debts.slice().sort((a, b) => b.apr - a.apr)[0];
    const monthly = Math.max(100, Math.round(s.cashflow / 50) * 50);
    const fv = (years) => { const r = 0.1 / 12, n = years * 12; return monthly * ((Math.pow(1 + r, n) - 1) / r); };
    const months = s.expenses > 0 ? p.cash / s.expenses : 0;
    const ec = econInfo();
    const corr = corrOf(sec.aurm, sec.idx);
    const keyrYield = M.currentYield(sec.keyr);
    const topics = [
      ['🏁', 'Financial freedom', 'You are financially free when <b>passive income</b> — money that arrives whether or not you work — covers your expenses. This game asks for a safety margin of ' + fmtMult(mult()) + ' your expenses.',
        `Your passive income is ${money(s.passive)}/mo. Your goal is ${money(s.target)}/mo (${fmtMult(mult())} × ${money(s.expenses)} of expenses).`],
      ['💵', 'Cashflow', 'Income minus expenses each month. Positive cashflow is the fuel you invest; negative cashflow drains your savings.', `Your monthly cashflow is ${signed(s.cashflow)}.`],
      ['🧾', 'Financial statements', 'An <b>income statement</b> lists every dollar that comes in and goes out each month; a <b>balance sheet</b> lists what you own and what you owe. Reading both tells you whether you\'re getting ahead — and why. Your savings rate (cashflow ÷ income) is one of the most important numbers in personal finance.', `You keep ${pct(s.income > 0 ? s.cashflow / s.income : 0, 0)} of your income. See every line in the Financials tab.`],
      ['⚖️', 'Assets vs. liabilities', 'An asset puts money in your pocket every month (rentals, dividend stocks, businesses). A liability takes money out (car loans, credit cards, a boat). Wealth comes from buying assets, not liabilities.', `You own ${money(s.assets)} of assets and owe ${money(s.liabilities)}.`],
      ['❄️', 'Compound growth', 'When investment income is reinvested, it earns income of its own — a snowball. <b>Rule of 72:</b> divide 72 by your yearly return to see how many years your money takes to double (72 ÷ 8% = 9 years).', `Investing ${money(monthly)} a month at 10% a year grows to about ${money(fv(10))} in 10 years and ${money(fv(20))} in 20.`],
      ['💳', 'Interest & APR', 'APR is the yearly interest rate on a debt. Credit cards (20–28%) are some of the most expensive money you can borrow. Paying off a 25% card is like earning a guaranteed 25% return.', worst ? `Your most expensive debt is your ${worst.name} at ${worst.apr.toFixed(1)}% — about ${money(worst.balance * worst.apr / 1200)} of interest this month alone.` : 'You have no personal debt — nice!'],
      ['🏗️', 'Good debt vs. bad debt', '"Good" debt buys something that earns more than the debt costs — like a rental whose rent covers its mortgage with money left over. "Bad" debt buys things that lose value, like vacations and gadgets on a credit card.', `So far you've paid ${money(p.stats.interestPaid)} of interest on personal debts this game.`],
      ['🏠', 'Leverage', 'Using borrowed money to control a bigger asset. Put 10% down on a property and a 10% rise in its value doubles your money — but a 10% fall wipes it out. Leverage magnifies both directions.', ''],
      ['📐', 'Judging a deal', '<b>Cash-on-cash return</b> = yearly cashflow ÷ cash invested. <b>Cap rate</b> = yearly (rent − expenses) ÷ price. <b>1% rule:</b> monthly rent should be ≥ 1% of the price. <b>Payback period</b> = months to earn your cash back.', 'Every deal shows these numbers — hover the ? icons for explanations.'],
      ['🧑‍💼', 'Starting a business', 'About 1 in 5 new U.S. businesses close in their first year and about half within five. Starting from scratch is cheaper than buying an established business, but nobody knows whether customers will come until it opens. When a struggling business needs more cash, ignore the <b>sunk cost</b>: ask only whether the new money will earn more from here on.',
        (() => { const flop = C.ventureOdds(p)[0].p; return `With founder skill ${skillText(p)}, a business you start has about a ${pct(flop, 0)} chance of never getting going.${p.founder.launched ? ` You've opened ${p.founder.launched} and closed ${p.founder.closed}.` : ''} Entrepreneurship classes are offered as pop-ups, one after another.`; })()],
      ['🎢', 'Volatility & risk', 'Volatility measures how much a price swings. Investments with higher expected returns usually come with bigger swings; you are paid for taking risk, not guaranteed.', `Over the last two years: ${sec.tbnd.name} ±${pct(M.annualVol(sec.tbnd), 0)}/yr, ${sec.idx.name} ±${pct(M.annualVol(sec.idx), 0)}/yr, ${sec.kryx.name} ±${pct(M.annualVol(sec.kryx), 0)}/yr.`],
      ['🧺', 'Diversification', 'Owning many different investments so no single disaster can sink you. Combining assets that don\'t move together smooths out the ride.', `Over the last two years, gold's monthly moves had a correlation of ${corr.toFixed(2)} with the index fund (1 = always together, 0 = unrelated, −1 = opposite).`],
      ['🗽', 'Index funds', 'An index fund owns a slice of hundreds of companies at once with very low fees. Over long periods, most professional stock-pickers fail to beat a simple index fund.', ''],
      ['💸', 'Dividends & yield', 'Dividends are profits a company pays its shareholders. Yield = yearly dividends ÷ price. Healthy companies raise dividends over time, so your income grows even if you never buy another share.', `${sec.keyr.name} yields ${pct(keyrYield)}: every $10,000 invested pays about ${money(10000 * keyrYield / 12)}/mo.`],
      ['🏛️', 'Interest rates & bonds', 'When interest rates rise, older bonds paying lower rates lose value. A bond fund with a "duration" of 6 falls about 6% for every 1-point rise in rates — but its future payouts rise.', `The central bank rate is ${S.market.rate.toFixed(2)}%; a typical 30-year mortgage costs about ${M.baseMortgageRate(S).toFixed(2)}%.`],
      ['🏦', 'CDs & safe savings', 'A <b>certificate of deposit</b> locks your money up for a set term at a fixed, insured rate. <b>APY</b> includes interest on interest. Longer terms usually pay more — unless the yield curve is inverted. Breaking a CD early costs months of interest, and rates differ a lot between banks, so shop around.', (() => { const b = SV.bestOffer(S, 12); return b ? `The best 12-month CD right now pays ${b.apy.toFixed(2)}% APY: ${money(10000 * SV.monthlyRate(b.apy))}/mo for every $10,000.${s.cdValue ? ` You have ${money(s.cdValue)} in CDs.` : ''}` : ''; })()],
      ['🛟', 'Emergency fund', 'Keep 3–6 months of expenses in cash. It turns a layoff or a surprise bill into an inconvenience instead of a credit-card disaster.', `You have ${months.toFixed(1)} months of expenses in cash.`],
      ['📈', 'Lifestyle creep', 'As income rises, spending tends to rise with it — which is why some people with big salaries are still broke. Keeping expenses steady while income grows is a superpower.', `You've spent ${money(p.stats.luxurySpent)} on luxuries this game. Each $100/mo you cut lowers your freedom target by ${money(100 * mult())}/mo.`],
      ['😨', 'Fear & greed', 'Markets are moved by emotion as well as facts. When prices rise, greed and the fear of missing out pull in more buyers; when they fall, fear turns into panic-selling. The <b>Fear & Greed index</b> measures that mood from 0 to 100. Mood-driven moves tend to reverse, which is why investors say "be fearful when others are greedy, and greedy when others are fearful."', (() => { const f = fng(); return `Right now the index reads ${f.value}: ${f.label.toLowerCase()}.`; })()],
      ['🔄', 'Economic cycles', 'Economies alternate between expansions and recessions. Recessions bring layoffs and falling prices — but also bargains for people with cash ready.', `Right now the economy is ${ec.label.toLowerCase()}: ${ec.desc}`],
      ['🎯', 'Options', 'An option is a contract: a <b>call</b> gives the right to buy 100 shares at a set "strike" price before it expires; a <b>put</b> gives the right to sell. A small premium controls a lot of stock, so options are leverage. Their price depends on the stock price, the strike, the time left and — most of all — volatility (the Black–Scholes formula).', `A 3-month at-the-money call on ${sec.idx.name} costs about ${money(O.quote(S, 'idx', 'call', O.strikes(sec.idx)[2], 3).ask * 100)} per contract right now.`],
      ['🔻', 'Short selling', 'Shorting means borrowing shares, selling them, and buying them back later — profiting if the price falls. Because a price can rise without limit, so can a short seller\'s losses. Brokers demand collateral and issue margin calls when a short goes against you.', ''],
      ['🏡', 'Rent vs. buy', 'Owning builds equity and fixes your payment, but costs a down payment, closing costs, upkeep and 6% to sell. Renting is flexible and keeps cash free to invest. Neither is always better — compare the monthly cost AND what your cash could earn elsewhere.', p.home ? `Your home is worth about ${money(s.home)}; renting a similar place would cost about ${money(Deals.rentFor(s.home))}/mo.` : `You rent for ${money(p.expenses.housing)}/mo.`],
      ['💼', 'Your earning power', 'Your salary is often your biggest asset early on. Small raises compound over a career, and networking, skills and relationships ("human capital") are investments that can pay off for decades.', `You've had ${plural(p.stats.promotions, 'promotion')} and ${plural(p.stats.raises || 0, 'raise')} this game.`],
      ['💞', 'Money & relationships', 'Couples who share a household split rent, utilities and groceries — a big financial advantage. But weddings, children and especially divorce are some of life\'s biggest expenses, and money stress is a leading cause of breakups. Talk about money early.', p.relationship.status === 'married' ? `Your spouse covers ${money(s.partner)}/mo of household bills.` : ''],
      ['🎰', 'Speculation vs. investing', 'Investing means buying something for the income or value it produces. Speculating means betting on a price move — crypto, penny stocks, hot tips. Speculation can pay off, but it isn\'t a plan.', '']
    ];
    const anchors = {
      'Financial freedom': 'freedom', 'Cashflow': 'cashflow', 'Financial statements': 'statements', 'Assets vs. liabilities': 'assets', 'Compound growth': 'compound',
      'Interest & APR': 'interest', 'Good debt vs. bad debt': 'good-debt', 'Leverage': 'leverage', 'Judging a deal': 'deals', 'Starting a business': 'starting-a-business', 'Volatility & risk': 'volatility',
      'Diversification': 'diversification', 'Index funds': 'index-funds', 'Dividends & yield': 'dividends', 'Interest rates & bonds': 'bonds', 'CDs & safe savings': 'cds',
      'Emergency fund': 'emergency-fund', 'Lifestyle creep': 'lifestyle-creep', 'Fear & greed': 'fear-greed', 'Economic cycles': 'cycles', 'Options': 'options',
      'Short selling': 'shorting', 'Rent vs. buy': 'rent-vs-buy', 'Your earning power': 'earning-power', 'Money & relationships': 'relationships', 'Speculation vs. investing': 'speculation'
    };
    return `<div class="card learn-head"><div class="card-head"><h3>🎓 Money lessons</h3>
        <a class="btn primary" href="learn.html" target="_blank" rel="noopener">📚 Open the in-depth guide ↗</a></div>
        <p class="muted">The ideas behind the game, with your own numbers plugged in. Want to dig deeper? The <a href="learn.html" target="_blank" rel="noopener">in-depth guide</a> explains every idea step by step, with worked examples, calculators and a glossary of terms — it opens in a new tab, so your game stays right here.</p></div>
      <div class="learn-grid">${topics.map(([icon, title, body, you]) => `<div class="card learn-card"><h4>${icon} ${title}</h4><p>${body}</p>${you ? `<p class="you">👉 ${esc(you)}</p>` : ''}${anchors[title] ? `<a class="more" href="learn.html#${anchors[title]}" target="_blank" rel="noopener">Read more →</a>` : ''}</div>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- Log
  function renderLog() {
    const cur = C.currentPlayer(S);
    const entries = S.log.slice().reverse().filter((l) => ui.logFilter === 'all' || (ui.logFilter === 'me' ? l.pid === cur.id : !l.pid));
    const who = (pid) => { const p = pid && C.getPlayer(S, pid); return p ? `<span class="dot" style="background:${p.color}"></span>${esc(p.emoji)}` : '📰'; };
    const f = (id, label) => `<button class="btn sm ${ui.logFilter === id ? 'primary' : 'ghost'}" data-action="log-filter" data-filter="${id}" aria-pressed="${ui.logFilter === id}">${label}</button>`;
    return `<div class="card"><div class="card-head"><h3>📜 Game log</h3><div class="seg-control">${f('all', 'Everything')}${f('me', esc(cur.name))}${f('news', 'Market news')}</div></div>
      <ul class="log">${entries.slice(0, 250).map((l) => `<li class="tone-${l.tone}"><span class="log-month">M${l.round}</span><span class="log-who">${who(l.pid)}</span><span>${esc(l.text)}</span></li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul></div>`;
  }

  // ================================================================ modals
  function shell(m) {
    return `<div class="backdrop ${m.dismissible ? 'dismissible' : ''} ${m.overlay || ''}" data-backdrop>
      <div class="modal ${m.wide ? 'wide' : ''} tone-${m.tone || 'neutral'}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        ${m.dismissible ? '<button class="modal-x" data-action="close-modal" aria-label="Close">✕</button>' : ''}
        <div class="modal-head">${m.icon ? `<div class="modal-icon" aria-hidden="true">${esc(m.icon)}</div>` : ''}<h2 id="modal-title">${esc(m.title)}</h2></div>
        <div class="modal-body">${m.body}</div>
        ${m.footer ? `<div class="modal-foot">${m.footer}</div>` : ''}
      </div></div>`;
  }

  /** The player's financial statement, shown inside a deal pop-up. */
  function dealFinances(p, s) {
    const st = C.statement(S, p);
    const t = st.totals;
    const assets = st.assets.map((a) => row(esc(a.label), money(a.amount), 'sub')).join('');
    const liabs = st.liabilities.length ? st.liabilities.map((l) => row(esc(l.label), money(l.amount), 'sub')).join('') : '<div class="frow sub muted"><span>Nothing owed 🎉</span></div>';
    const gross = s.salary + s.gigs + Math.max(0, s.passive);
    const months = s.expenses > 0 ? p.cash / s.expenses : 0;
    return `<div class="grid-2 deal-fin">${renderStatement(p, s)}
      <div class="card"><h3>⚖️ Balance sheet</h3>
        <div class="fsec">Assets (what you own)</div>${assets}${row('Total assets', money(t.assets), 'total')}
        <div class="fsec">Liabilities (what you owe)</div>${liabs}${row('Total liabilities', money(t.liabilities), 'total')}
        <div class="frow big"><span>Net worth</span><span class="num ${toneOf(t.netWorth)}">${money(t.netWorth)}</span></div>
        <div class="metrics">
          <div class="metric ${months >= 3 ? 'good' : 'bad'}"><span>Emergency fund</span><b>${months.toFixed(1)} months</b></div>
          <div class="metric ${gross > 0 && s.debt / gross > 0.43 ? 'bad' : ''}"><span>Debt-to-income</span><b>${gross > 0 ? pct(s.debt / gross, 0) : '—'}</b></div>
        </div></div></div>`;
  }

  /** Inside a deal pop-up: look at your finances and borrow from the bank before saying yes or no. */
  function dealTools(c, p) {
    const s = C.summarize(S, p);
    const open = ui.dealView === c.id;
    const limit = C.loanLimit(S, p);
    const rate = C.bankRate(S);
    const example = Math.min(limit, Math.max(1000, Math.ceil(Math.max(0, c.deal.cash - p.cash) / 1000) * 1000));
    const bank = limit >= 1000
      ? `<p class="small">The bank will lend you up to <b>${money(limit)}</b> at ${rate.toFixed(2)}% APR, repaid over 5 years (for example, ${money(example)} adds about ${money(C.amortPayment(example, rate, 60))}/mo to your expenses).</p>
        <div class="trade-row"><input type="number" min="1000" step="1000" class="qty wide" id="deal-borrow-amt" placeholder="Amount (multiples of $1,000)" aria-label="Amount to borrow"><button class="btn" data-action="deal-borrow">Borrow</button></div>`
      : '<p class="small muted">The bank won\'t lend you more right now: another loan payment wouldn\'t fit within 60% of your monthly cashflow.</p>';
    return `<div class="deal-tools">
      <div class="deal-tools-head"><b>Before you decide</b> <span class="muted small">Cash ${money(p.cash)} · cashflow ${signed(s.cashflow)}/mo · net worth ${money(s.netWorth)}</span></div>
      <button class="btn sm ghost" data-action="deal-finances" data-card="${c.id}" aria-expanded="${open}">${open ? '▾ Hide' : '▸ Show'} my financial statement</button>
      ${open ? dealFinances(p, s) : ''}
      <h4>🏦 Borrow from the bank</h4>${bank}
      <p class="muted small">You need to buy or pass on this deal before doing anything else this turn.</p></div>`;
  }

  function cardModal(c) {
    const p = C.currentPlayer(S);
    const okLabel = c.tone === 'good' ? 'Nice!' : c.tone === 'bad' ? 'Ugh. OK' : 'OK';
    let footer;
    if (c.type === 'info') footer = `<button class="btn primary" data-action="choose" data-card="${c.id}" data-choice="ok">${okLabel}</button>`;
    else footer = choiceButtons(c, p).replace(/ sm"/g, '"');
    let body = `<p class="lead">${esc(c.text)}</p>`;
    if (c.kind === 'deal') body += dealBody(c.deal, p) + affordHelp(c, p) + (c.resolved ? '' : dealTools(c, p));
    if (!c.resolved) body += offerBody(c, p);
    if (c.type === 'expense') body += `<div class="note">You have ${money(p.cash)} in cash.${p.cash < c.data.cost ? ' Not enough — it will have to go on a credit card.' : ''}</div>`;
    if (c.lesson) body += `<div class="lesson">💡 ${esc(c.lesson)}</div>`;
    const kindLabel = c.kind === 'deal' ? '🤝 Deal opportunity — buy or pass' : c.type === 'expense' ? 'Unavoidable expense' : c.required ? 'You must decide' : '';
    return {
      title: c.title, icon: c.icon, tone: c.tone, wide: c.kind === 'deal' || ['propoffer', 'bizoffer', 'homeoffer'].includes(c.type),
      dismissible: !c.required,
      body: (kindLabel ? `<div class="eyebrow">${kindLabel}</div>` : '') + body,
      footer
    };
  }

  function paydayModal() {
    const pd = S.turn.payday;
    const p = C.currentPlayer(S);
    return {
      title: `Payday — Month ${S.round}`, icon: '💵', tone: pd.net >= 0 ? 'good' : 'bad', dismissible: false,
      body: `<p class="muted">${esc(p.emoji)} ${esc(p.name)} · cash ${money(pd.before)} → <b>${money(pd.after)}</b></p>${renderPaydayLines(pd)}${renderBotRecap()}`,
      footer: '<button class="btn primary" data-action="payday-ok">Continue</button>'
    };
  }

  /** What the computer opponents did since this person's last turn. */
  function renderBotRecap() {
    const me = C.currentPlayer(S).id;
    const list = ui.botRecap.filter((r) => r.seq > (ui.recapSeen[me] || 0));
    if (!list.length) return '';
    const shown = list.slice(-8);
    const items = shown.map((r) => {
      const p = C.getPlayer(S, r.playerId);
      if (!p) return '';
      const lines = r.items.slice(0, 6).map((it) => `<li class="tone-${esc(it.tone || 'neutral')}">${esc(it.text.length > 140 ? `${it.text.slice(0, 137)}…` : it.text)}</li>`).join('');
      const more = r.items.length > 6 ? `<li class="muted">…and ${r.items.length - 6} more</li>` : '';
      const status = r.won ? '🏆 reached financial freedom!' : `${pct(Math.min(9.99, r.progress || 0), 0)} free · ${compact(r.netWorth || 0)} net worth`;
      return `<div class="recap" style="--pc:${p.color}"><div class="recap-head">${esc(p.emoji)} <b>${esc(p.name)}</b> 🤖 <span class="muted small">Month ${r.round} · payday ${signed(r.net)} · ${status}</span></div>
        ${lines || more ? `<ul>${lines}${more}</ul>` : '<div class="muted small">A quiet month — no big moves.</div>'}</div>`;
    }).join('');
    return `<h3 class="recap-title">🤖 Your rivals' turns</h3>${list.length > shown.length ? `<p class="muted small">Showing the last ${shown.length} of ${list.length} turns.</p>` : ''}${items}`;
  }

  function handoffScreen() {
    const p = C.currentPlayer(S);
    const s = C.summarize(S, p);
    const news = (S.news || []).slice(0, 4);
    return `<div class="handoff" style="--pc:${p.color}">
      <div class="handoff-card">
        <div class="eyebrow">Month ${S.round}${S.settings.timeLimit ? ` of ${S.settings.timeLimit}` : ''}</div>
        <div class="avatar-xl">${esc(p.emoji)}</div>
        <h2>${esc(p.name)}'s turn</h2>
        <p>Pass the device to <b>${esc(p.name)}</b>.</p>
        <div class="handoff-stats"><span>Freedom <b>${pct(s.progress, 0)}</b></span><span>Cash <b>${money(p.cash)}</b></span><span>Net worth <b>${money(s.netWorth)}</b></span></div>
        ${news.length ? `<div class="handoff-news"><div class="muted small">This month's headlines</div><ul>${news.map((n) => `<li class="tone-${n.tone}">${esc(n.text)}</li>`).join('')}</ul></div>` : ''}
        <button class="btn primary big" data-action="start-turn">I'm ${esc(p.name)} — start my turn ▶</button>
        <button class="btn ghost sm" data-action="open-menu">☰ Menu</button>
      </div></div>`;
  }

  function introModal() {
    const cards = S.players.map((p) => {
      const s = C.summarize(S, p);
      const life = C.lifestyleOf(p);
      return `<div class="intro-card" style="--pc:${p.color}">
        <div class="intro-head"><span class="avatar-lg">${esc(p.emoji)}</span><div><b>${esc(p.name)}</b>${botTag(p)}<div class="muted small">${esc(p.job.icon)} ${esc(p.job.title)} · ${life.icon} ${life.name}</div></div></div>
        ${kv('Salary', `${money(p.job.salary)}/mo`)}${kv('Living expenses', `${money(s.living + s.children)}/mo`)}${kv('Debt payments', `${money(s.debt)}/mo`)}
        ${kv('Cashflow', signed(s.cashflow), toneOf(s.cashflow))}${kv('Starting cash', money(p.cash))}${kv('Total debt', money(s.debtBalance))}
        <div class="small muted">${p.debts.map((d) => `${esc(d.name)} ${money(d.balance)} @ ${d.apr.toFixed(1)}%`).join(' · ') || 'No debts'}</div>
        <div class="intro-goal">🎯 Freedom goal: <b>${money(s.target)}/mo</b> passive</div></div>`;
    }).join('');
    return {
      title: S.players.length > 1 ? 'Meet the players' : 'Your starting life', icon: '🎲', wide: true, dismissible: false,
      body: `<p>Jobs, lifestyles, savings and debts were dealt at random. Everyone is chasing the same thing: <b>passive income of ${fmtMult(mult())} their monthly expenses</b>. Bigger salaries usually come with bigger expenses — and bigger goals.</p><div class="intro-grid">${cards}</div>`,
      footer: '<button class="btn primary big" data-action="intro-ok">Let\'s play ▶</button>'
    };
  }

  /** A person was offered a trade: they accept or decline on the shared device. */
  function tradeModal() {
    const t = S.turn.pendingTrade;
    const d = T.describe(S, t);
    const from = C.getPlayer(S, t.from), to = C.getPlayer(S, t.to);
    if (!d.ok) {
      return { title: 'Trade offer', icon: '🤝', dismissible: false, body: `<p>This offer can't go through anymore: ${esc(d.reason)}</p>`,
        footer: '<button class="btn primary" data-action="trade-decline">OK</button>' };
    }
    const v = T.perspective(d, to.id);
    const list = (side) => {
      const items = side.items.map((a) => `<li>${esc(a.icon)} <b>${esc(a.kind === 'stock' ? `${a.shares.toLocaleString('en-US')} shares of ${a.ticker}` : a.name)}</b><br><span class="muted small">${a.kind === 'stock' ? `worth ${money(a.value)}${a.cashflow >= 0.5 ? ` · ${signed(a.cashflow)}/mo` : ''}` : assetMeta(a)}</span></li>`);
      if (side.cash > 0) items.push(`<li>💵 <b>${money(side.cash)}</b> cash</li>`);
      return items.length ? `<ul class="trade-list">${items.join('')}</ul>` : '<p class="muted">Nothing</p>';
    };
    return {
      title: `Trade offer for ${to.name}`, icon: '🤝', wide: true, dismissible: false, tone: 'neutral',
      body: `<div class="handoff-note" style="--pc:${to.color}">📱 Pass the device to <b>${esc(to.emoji)} ${esc(to.name)}</b>. ${esc(from.emoji)} ${esc(from.name)} is offering you a trade.</div>
        <div class="grid-2 trade-sides"><div><h4>You'd give</h4>${list(v.gives)}</div><div><h4>You'd get</h4>${list(v.gets)}</div></div>
        <div class="kv-grid">${kv('Net for you at market value', signed(v.netValue), toneOf(v.netValue))}${kv('Your monthly cashflow', `${signed(v.netCashflow)}/mo`, toneOf(v.netCashflow))}
          ${v.gets.loan ? kv('Loans you\'d take over', money(v.gets.loan), 'neg') : ''}${kv('Your cash after', money(to.cash - v.gives.cash + v.gets.cash))}</div>
        <div class="lesson">💡 Judge an offer by what it does to <i>your</i> passive income and net worth — not by how good it sounds. Any loan on an asset you receive becomes yours to repay.</div>`,
      footer: `<button class="btn ghost" data-action="trade-decline">Decline</button><button class="btn primary" data-action="trade-accept">Accept trade</button>`
    };
  }

  function winModal() {
    const p = C.getPlayer(S, S.pendingWin);
    const s = C.summarize(S, p);
    return {
      title: 'Financial freedom!', icon: '🎉', tone: 'good', dismissible: false, overlay: 'confetti-host',
      body: `${confetti()}<p class="lead">${esc(p.emoji)} <b>${esc(p.name)}</b>, your passive income of <b>${money(s.passive)}/mo</b> now covers ${fmtMult(mult())} your expenses of ${money(s.expenses)}/mo.</p>
        <p>Your investments pay your bills — with plenty to spare. You can quit your job and never work for money again.</p>`,
      footer: '<button class="btn primary big" data-action="claim">Quit my job &amp; claim freedom 🏆</button>'
    };
  }

  function reportCard(p) {
    const s = C.summarize(S, p);
    return `<div class="report" style="--pc:${p.color}"><div class="report-head">${esc(p.emoji)} <b>${esc(p.name)}</b>${botTag(p)} ${p.place ? `· 🏆 #${p.place}` : `· ${pct(s.progress, 0)} free`}</div>
      <div class="kv-grid">${kv('Net worth', money(s.netWorth))}${kv('Passive income', `${money(s.passive)}/mo`)}${kv('Passive income earned', money(p.stats.passiveEarned))}
      ${kv('Interest paid on debts', money(p.stats.interestPaid))}${kv('Spent on luxuries', money(p.stats.luxurySpent))}${kv('Donated to charity', money(p.stats.donated))}
      ${kv('Deals bought', String(p.stats.deals))}${kv('Times downsized', String(p.stats.timesDownsized))}${kv('Promotions', String(p.stats.promotions))}${kv('Raises', String(p.stats.raises || 0))}
      ${p.stats.networkingSpent ? kv('Spent on networking', money(p.stats.networkingSpent)) : ''}${p.stats.weddingSpent ? kv('Spent on the wedding', money(p.stats.weddingSpent)) : ''}${p.stats.datingSpent ? kv('Spent on dates', money(p.stats.datingSpent)) : ''}
      ${p.founder && p.founder.launched ? kv('Businesses started', `${p.founder.launched} opened · ${p.founder.closed} closed`) : ''}${p.stats.educationSpent ? kv('Spent on classes', money(p.stats.educationSpent)) : ''}
      ${kv('Relationship', p.relationship.status === 'married' ? `Married to ${esc(p.relationship.partner.name)}` : p.relationship.status === 'dating' ? `Dating ${esc(p.relationship.partner.name)}` : 'Single')}${p.children ? kv('Children', String(p.children)) : ''}</div></div>`;
  }

  function resultsModal() {
    const rows = E.standings(S);
    const winner = S.winners.length ? C.getPlayer(S, S.winners[S.winners.length - 1].id) : null;
    const over = S.phase === 'gameover';
    let title, intro;
    if (S.endReason === 'time') {
      const top = rows[0].p;
      title = `${top.name} wins on time!`;
      intro = `<p class="lead">Time's up after ${S.round} months. ${S.winners.length ? '' : 'Nobody quite reached financial freedom, so '}the ranking goes by progress toward freedom.</p>`;
    } else if (winner) {
      title = winner.place === 1 ? `${winner.name} wins!` : `${winner.name} takes #${winner.place}!`;
      intro = `<p class="lead">${esc(winner.emoji)} <b>${esc(winner.name)}</b> reached financial freedom in month ${S.winners[S.winners.length - 1].round}${winner.place === 1 ? ' — first to escape the 9-to-5!' : '.'}</p>`;
    } else { title = 'Game over'; intro = ''; }
    if (winner && winner.bot && winner.place === 1) intro += `<p>Beaten by a bot! ${esc(winner.name)} plays as <b>${esc(botLevel(winner).name)}</b>: ${esc(botLevel(winner).desc)} Compare its report card with yours below.</p>`;
    const remaining = E.activePlayers(S).length;
    const onlyBots = !over && !E.activeHumans(S).length;
    const footer = over
      ? '<button class="btn primary" data-action="new-game">New game</button><button class="btn ghost" data-action="review">Look at the board</button>'
      : onlyBots
        ? `<button class="btn primary" data-action="continue">Let the bots race for #${S.winners.length + 1} 🤖</button><button class="btn ghost" data-action="finish-game">End the game here</button>`
        : `<button class="btn primary" data-action="continue">Keep playing for #${S.winners.length + 1}${remaining === 1 ? ' (solo)' : ''}</button><button class="btn ghost" data-action="new-game">New game</button>`;
    return {
      title, icon: '🏆', tone: 'good', wide: true, dismissible: false,
      body: `${confetti()}${intro}<h3>Final report cards</h3><div class="report-grid">${rows.map(({ p }) => reportCard(p)).join('')}</div>
        <div class="lesson">💡 Notice the interest paid and money spent on luxuries — every dollar there was a dollar that couldn't be invested.</div>`,
      footer
    };
  }

  function confetti() {
    const bits = ['💵', '🎉', '💰', '✨', '🪙', '🎊'];
    let h = '<div class="confetti" aria-hidden="true">';
    for (let i = 0; i < 36; i++) h += `<span style="left:${(i * 37) % 100}%;animation-delay:${((i * 0.13) % 2.4).toFixed(2)}s;animation-duration:${(2.6 + (i % 5) * 0.4).toFixed(1)}s">${bits[i % bits.length]}</span>`;
    return h + '</div>';
  }

  function rulesModal() {
    return {
      title: 'How to play', icon: '📖', wide: true, dismissible: true,
      body: `<div class="rules">
        <h3>🎯 Goal</h3><p>Be the first to reach <b>financial freedom</b>: passive income (from investments) of at least <b>2× your total monthly expenses</b> (living costs + children + debt payments). When you get there, you quit your job and win. Other players can keep playing for 2nd, 3rd…</p>
        <h3>🔁 A turn</h3><ol>
          <li><b>Payday.</b> You collect your salary (unless you've been downsized) plus all passive income, then pay living expenses and debt payments. If you can't cover your bills, the shortfall goes on a credit card.</li>
          <li><b>Pop-ups.</b> Random events appear — not every turn: deals (which you must buy or pass on before doing anything else — you can still check your financial statement and borrow from the bank first), luxury temptations, emergencies, layoffs (1–6 turns without pay), raises and promotions, side gigs, buyer offers, networking invitations, dates and family news, charity drives — plus announcements when a startup you backed succeeds or fails.</li>
          <li><b>Act.</b> Buy deals, trade stocks, pay off debt, borrow from the bank, sell assets, trade with other players or downshift your lifestyle — as much as you like.</li>
          <li><b>End your turn</b> and pass the device. When everyone has played, the month ends and the market moves.</li></ol>
        <h3>💼 Your starting life</h3><p>Each player gets a random job (salary), lifestyle (expenses), savings and a mix of debts — credit cards, auto loans, personal loans and more. Everyone starts out <b>renting</b>; you can buy a home later. Jobs that need a college degree (teacher, nurse, accountant, engineer…) always come with <b>student loans</b> of roughly $22k–$38k, and graduate school multiplies that: lawyers owe about 3×, pharmacists 3.5×, dentists 4× and doctors — after about 6 more years of medical school and training — about 5×. Paying a debt off removes its monthly payment, which lowers your expenses <i>and</i> your freedom target.</p>
        <h3>💰 Ways to make money</h3><ul>
          <li><b>Stocks</b> — 12 fictional investments, from a steady index fund and bonds to big tech, AI, healthcare, a grocery chain, energy, a REIT, gold, crypto and a penny stock. Each has its own volatility, and only dividends count as passive income. Each stock also has a <b>valuation</b> (its P/E compared with normal): mood and hype push prices away from fair value, and over time they tend to drift back, so overvalued stocks tend to lag (and drop harder on bad news) while undervalued ones tend to catch up.</li>
          <li><b>Real estate</b> — condos, houses, duplexes, triplexes and fourplexes, apartment complexes, vacation rentals, fixer-uppers, commercial buildings and land. Most use a mortgage; check the cashflow after all costs.</li>
          <li><b>Businesses</b> — buy an established one (vending and ATM routes, laundromats, car washes, franchises, partnerships…) with a known profit, or <b>start one from scratch</b> (an online store, a food truck, a café, a boutique, a restaurant…). Self-started businesses are cheaper but risky: when one opens it may never get going, struggle, do OK or take off, and in its first couple of years a <b>cash crunch</b> can force you to put in more money or close it. Entrepreneurship classes, offered as pop-ups in order (workshop, then certificate, then accelerator), improve your odds and bring you more ideas for businesses to start; your progress is in the Portfolio tab.</li>
          <li><b>Side projects, startups, lending notes and collectibles</b> — from cheap lottery tickets to steady interest.</li>
          <li><b>CDs</b> — in the Savings &amp; CDs tab, lock cash up for 3 months to 5 years at a fixed, insured rate. Rates follow the central bank, vary by bank and by term, and change every month. Take the interest monthly (it counts as passive income) or let it compound; cashing out early costs 3–12 months of interest.</li></ul>
        <h3>😨 Fear &amp; Greed</h3><p>Investor mood swings between <b>extreme fear</b> and <b>extreme greed</b> (the index in the top bar, 0–100). Rising prices and exciting news make investors greedy: stocks — crypto and speculative names most of all — get an extra push up and the market calms down, but bubbles and crashes become more likely. Falling prices and scary news make them fearful: stocks get pushed down, bonds and gold get bid up and swings get bigger. Moves driven by mood alone fade over the following months.</p>
        <h3>🧾 Financials</h3><p>The Financials tab is your personal income statement and balance sheet: every source of income (salary, each rental, business, dividend, note and CD), every expense (living costs, family, and each debt payment split into interest and principal), what you own and owe, and how it has all changed over time.</p>
        <h3>🤝 Trading with other players</h3><p>In a game with more than one player, the <b>Trade</b> tab lets you offer a deal to anyone still in the race: put in any mix of your rentals, land, businesses, startup stakes, lending notes, collectibles, shares of stock and cash, ask for any of theirs, and set the price yourselves. Any mortgage or loan on an asset goes with it. A person accepts or declines on the shared device; a computer opponent answers right away and only says yes to trades that leave it better off.</p>
        <h3>🏡 Your home</h3><p>Everyone starts as a renter. Homes rise and fall in value with the regional housing market <i>and</i> their own neighborhood. Buy one of the homes listed each turn in the Portfolio tab; homeowners can later sell (6% selling costs, then the mortgage is repaid) and move back into a rental. Buying needs a down payment (5–20%) plus 3% closing costs, and the bank caps all your debt payments at 43% of your income.</p>
        <h3>📈 Raises &amp; 🤝 networking</h3><p>Raises are small, permanent bumps in pay (2–5%); promotions are bigger (8–20%) and come with a new title. Networking conferences (a one-time fee, helps for 12 months) and networking clubs (a joining fee plus monthly dues, cancel any time) make raises, promotions and side gigs more likely and cut the longest possible job search after a layoff from 6 months to 4 (one of them) or 2 (both).</p>
        <h3>💞 Relationships</h3><p>Everyone starts single. You may meet someone and start dating (dates cost money each month). After a while, you may get the chance to marry — with a big wedding paid in cash or financed, or a simple one. A spouse pays half of the household bills. Married couples may decide to have children (each parent pays half), and marriages can hit trouble: counseling often helps, but a divorce costs legal fees plus half your cash and stocks. Dating couples break up fairly often — more so if you keep putting off marriage — while married couples talk about having a baby often.</p>
        <h3>🎯 Options &amp; short selling</h3><p>In the Options &amp; Shorts tab you can buy <b>calls</b> (bet on a rise), <b>puts</b> (bet on a fall, or insure shares you own) and <b>straddles</b> (bet on a big move either way). One contract covers 100 shares; options expire in 1, 3 or 6 months and pay out automatically at that month's payday if they finish in the money. You can also <b>sell</b> options to collect the premium and profit from time decay: <b>covered calls</b> (backed by 100 shares you own per contract, which stay locked; if the price ends above the strike they're sold at the strike) and <b>cash-secured puts</b> (the strike × 100 in cash is set aside; if the price ends below the strike you buy the shares at the strike). The option chain shows each contract's implied volatility, greeks and probability of profit. <b>Short selling</b> borrows shares to sell now and buy back later: you need a 50% margin deposit, pay monthly borrow fees and dividends, and get a forced buy-back (margin call) if the price rises about 15%.</p>
        <h3>🤖 Computer opponents</h3><p>Playing alone? Add computer opponents on the setup screen. They follow exactly the same rules and get their own random cards. <b>Easy</b> bots spend freely and chase hot tips, <b>Normal</b> bots save steadily and buy solid deals, and <b>Hard</b> bots run a disciplined investor playbook. Their turns are played instantly; your payday screen shows what they did since your last turn.</p>
        <h3>😇 Charity</h3><p>Sometimes a charity drive asks for 10% of your monthly income — and if you've been laid off, 10% of the salary you'd normally earn. Donating gives you good karma for 3 turns: better deals, more good events, fewer bad ones, and lower odds of being downsized.</p>
        <h3>🏦 The bank</h3><p>You can borrow in $1,000 steps as long as the payment fits within 60% of your monthly cashflow. Borrowed money raises your expenses (and freedom target), so use it for assets that pay more than they cost.</p>
        <h3>🧠 Tips</h3><ul><li>Kill high-interest credit-card debt early — it's a guaranteed return.</li><li>Keep an emergency fund so layoffs and emergencies don't snowball into debt.</li><li>Look for deals with strong cash-on-cash returns and positive cashflow.</li><li>Growth stocks don't pay your bills; sell winners and buy income-producing assets.</li><li>Watch the <b>Money coach</b> in the This Month tab and the <b>Learn</b> tab.</li></ul>
        <p class="muted small">All companies and events are fictional. This is an educational game, not financial advice.</p></div>`,
      footer: '<button class="btn primary" data-action="close-modal">Got it</button>'
    };
  }

  function menuModal() {
    const inGame = ui.screen === 'game' && S;
    return {
      title: 'Menu', icon: '☰', dismissible: true,
      body: `<div class="menu-list">
        ${inGame ? `<button class="btn" data-action="export">💾 Download save file</button>` : ''}
        <label class="btn file-btn">📂 Load a save file<input type="file" accept=".json,application/json" id="import-file" hidden></label>
        ${inGame ? `<label class="opt check"><input type="checkbox" id="toggle-handoff" ${S.settings.handoff ? 'checked' : ''}> <span>Show the “pass the device” screen between turns</span></label>
        <p class="muted small">Your game saves automatically in this browser after every action. Seed: <code>${esc(S.seed)}</code></p>
        <button class="btn ghost" data-action="quit">🚪 Quit to title (keeps your save)</button>
        <button class="btn danger" data-action="new-game">🆕 Start a new game</button>` : ''}
      </div>`,
      footer: '<button class="btn" data-action="close-modal">Close</button>'
    };
  }

  function confirmModal(title, body, label, onConfirm, tone) {
    ui.modal = { type: 'confirm', title, body, label, onConfirm, tone };
  }

  function nextAutoModal() {
    if (ui.screen !== 'game' || !S) return null;
    if (ui.intro) return { type: 'intro', auto: true };
    if (ui.review) return null;
    if (S.phase === 'handoff') return { type: 'handoff', auto: true };
    if (S.phase === 'victory' || S.phase === 'gameover') return { type: 'results', auto: true };
    if (ui.showPayday) return { type: 'payday', auto: true };
    if (S.turn && S.turn.pendingTrade) return { type: 'trade', auto: true };
    if (S.pendingWin) return { type: 'win', auto: true };
    const c = S.turn && (S.turn.cards.find((x) => !x.seen) || S.turn.cards.find((x) => x.required && !x.resolved));
    if (c) return { type: 'card', cardId: c.id, auto: true };
    return null;
  }

  function renderModal() {
    if (!ui.modal || ui.modal.auto) ui.modal = nextAutoModal();
    const m = ui.modal;
    if (!m) { $modal.innerHTML = ''; document.body.classList.remove('modal-open'); return; }
    let spec;
    switch (m.type) {
      case 'handoff': $modal.innerHTML = handoffScreen(); document.body.classList.add('modal-open'); focusPrimary(); return;
      case 'intro': spec = introModal(); break;
      case 'payday': spec = paydayModal(); break;
      case 'card': {
        const c = S.turn && S.turn.cards.find((x) => x.id === m.cardId);
        if (!c) { ui.modal = null; return renderModal(); }
        spec = cardModal(c); break;
      }
      case 'trade': spec = tradeModal(); break;
      case 'win': spec = winModal(); break;
      case 'results': spec = resultsModal(); break;
      case 'rules': spec = rulesModal(); break;
      case 'menu': spec = menuModal(); break;
      case 'stock': spec = stockDetail(m.id); break;
      case 'confirm':
        spec = { title: m.title, icon: '❓', dismissible: true, tone: m.tone, body: m.body, footer: `<button class="btn ghost" data-action="close-modal">Cancel</button><button class="btn primary" data-action="confirm">${esc(m.label)}</button>` };
        break;
      default: ui.modal = null; return renderModal();
    }
    $modal.innerHTML = shell(spec);
    document.body.classList.add('modal-open');
    focusPrimary();
  }

  function focusPrimary() {
    const el = $modal.querySelector('.modal-foot .btn.primary:not([disabled]), .handoff .btn.primary, .modal-foot .btn');
    if (el) el.focus({ preventScroll: true });
  }

  // ================================================================ flow
  /** Show "pass the device" whenever the device has to change hands. */
  function useHandoff() {
    const last = S.lastHumanId !== undefined ? S.lastHumanId : S.lastPlayerId;
    return S.settings.handoff && E.humans(S).length > 1 && last !== C.currentPlayer(S).id;
  }

  function autoAdvance() {
    if (ui.screen !== 'game' || !S || ui.intro) return;
    // Computer opponents play their turns instantly; their recap shows at the next person's payday.
    if (S.phase === 'handoff' && E.isBot(C.currentPlayer(S))) {
      const r = E.runBots(S);
      for (const rc of r.recaps) ui.botRecap.push(Object.assign(rc, { seq: ++ui.recapSeq }));
      if (ui.botRecap.length > 200) ui.botRecap.splice(0, ui.botRecap.length - 200);
      if (r.stalled && !E.activeHumans(S).length) E.finishGame(S);
      save();
    }
    if (S.phase === 'handoff' && !useHandoff()) {
      E.beginTurn(S);
      ui.showPayday = true;
      ui.tab = 'month';
      save();
    }
  }

  function refresh() {
    hideTip();
    if (ui.screen === 'title' || !S) { renderTitle(); renderModal(); return; }
    autoAdvance();
    renderGame();
    renderModal();
  }

  function after(r) {
    if (r && r.msg) toast(r.msg, r.ok ? 'good' : 'bad');
    save();
    refresh();
  }

  function closeModal() {
    const m = ui.modal;
    if (m && m.type === 'card') E.markSeen(S, m.cardId);
    ui.modal = null;
    save();
    refresh();
  }

  function startGame() {
    const st = ui.setup;
    if (!st.players.some((pl) => !pl.bot)) return toast('At least one person has to play.', 'bad');
    const players = st.players.map((pl, i) => ({ name: (pl.name || '').trim() || `Player ${i + 1}`, emoji: pl.emoji, color: pl.color, bot: pl.bot || null }));
    S = E.createGame({ players, seed: st.seed, timeLimit: Number(st.timeLimit), handoff: !!st.handoff, freedomMultiple: Number(st.multiple) });
    ui.screen = 'game'; ui.intro = true; ui.tab = 'month'; ui.review = false; ui.showPayday = false; ui.modal = null; ui.botRecap = []; ui.recapSeen = {}; ui.recapSeq = 0;
    saveSetup();
    save();
    refresh();
  }

  function doEndTurn() {
    const r = E.endTurn(S);
    if (!r.ok) return after(r);
    ui.tab = 'month';
    ui.showPayday = false;
    ui.modal = null;
    save();
    refresh();
    window.scrollTo({ top: 0 });
  }

  function qtyValue(id) {
    const el = document.getElementById(id);
    return el ? Number(el.value) : 0;
  }

  function freeBotName() {
    const used = new Set(ui.setup.players.map((p) => p.name));
    return AI.BOT_NAMES.find((n) => !used.has(n)) || `Bot ${ui.setup.players.length + 1}`;
  }

  // ================================================================ actions
  const actions = {
    'setup-add'() {
      const used = new Set(ui.setup.players.map((p) => p.color));
      const i = ui.setup.players.length;
      ui.setup.players.push({ name: `Player ${i + 1}`, emoji: D.AVATARS[i % D.AVATARS.length], color: D.COLORS.find((c) => !used.has(c)) || D.COLORS[i % D.COLORS.length] });
      saveSetup(); refresh();
    },
    'setup-add-bot'() {
      const used = new Set(ui.setup.players.map((p) => p.color));
      const i = ui.setup.players.length;
      ui.setup.players.push({ name: freeBotName(), emoji: D.AVATARS[i % D.AVATARS.length], color: D.COLORS.find((c) => !used.has(c)) || D.COLORS[i % D.COLORS.length], bot: 'normal' });
      saveSetup(); refresh();
    },
    'setup-remove'(el) {
      const pl = ui.setup.players[Number(el.dataset.i)];
      if (pl && !pl.bot && setupHumans() <= 1) return toast('At least one person has to play.', 'bad');
      ui.setup.players.splice(Number(el.dataset.i), 1); saveSetup(); refresh();
    },
    'setup-emoji'(el) {
      const pl = ui.setup.players[Number(el.dataset.i)];
      pl.emoji = D.AVATARS[(D.AVATARS.indexOf(pl.emoji) + 1) % D.AVATARS.length];
      saveSetup(); refresh();
    },
    'setup-color'(el) {
      const pl = ui.setup.players[Number(el.dataset.i)];
      pl.color = D.COLORS[(D.COLORS.indexOf(pl.color) + 1) % D.COLORS.length];
      saveSetup(); refresh();
    },
    'start-game'() {
      if (loadSave()) confirmModal('Start a new game?', '<p>This replaces your saved game.</p>', 'Start new game', () => { clearSave(); startGame(); });
      else startGame();
      refresh();
    },
    resume() {
      const s = loadSave();
      if (!s) return toast('No saved game found.', 'bad');
      S = s; ui.screen = 'game'; ui.intro = false; ui.review = false; ui.showPayday = false; ui.modal = null; ui.tab = 'month';
      refresh();
    },
    'discard-save'() { confirmModal('Discard saved game?', '<p>This can\'t be undone.</p>', 'Discard', () => { clearSave(); refresh(); }, 'bad'); refresh(); },
    'intro-ok'() { ui.intro = false; ui.modal = null; refresh(); },
    'start-turn'() { if (S.phase !== 'handoff') return refresh(); E.beginTurn(S); ui.showPayday = true; ui.tab = 'month'; ui.modal = null; save(); refresh(); window.scrollTo({ top: 0 }); },
    'payday-ok'() { ui.showPayday = false; ui.recapSeen[C.currentPlayer(S).id] = ui.recapSeq; ui.modal = null; refresh(); },
    'finish-game'() { E.finishGame(S); ui.modal = null; save(); refresh(); },
    tab(el) { ui.tab = el.dataset.tab; refresh(); },
    toggle(el) { ui.expand[el.dataset.key] = !ui.expand[el.dataset.key]; refresh(); },
    'toggle-fs'(el) { ui.expand[el.dataset.key] = ui.expand[el.dataset.key] === false; refresh(); },
    'cd-pick'(el) { ui.cd.id = el.dataset.id; refresh(); },
    'cd-max'() {
      const input = document.getElementById('cd-amt');
      if (input) { input.value = Math.floor(C.currentPlayer(S).cash); ui.cd.amount = input.value; updateCdProjection(); input.focus(); }
    },
    'open-cd'() {
      const amt = qtyValue('cd-amt');
      const r = E.openCD(S, ui.cd.id, amt, ui.cd.payout);
      if (r.ok) ui.cd.amount = '';
      after(r);
    },
    'break-cd'(el) {
      const p = C.currentPlayer(S);
      const cd = (p.cds || []).find((x) => x.id === el.dataset.id);
      if (!cd) return;
      const w = SV.earlyWithdrawal(cd);
      confirmModal('Cash out this CD early?', `<div class="kv-grid">${kv('CD value now', money(w.value))}${kv(`Penalty (${w.months} months of interest)`, `−${money(w.penalty)}`, 'neg')}${kv('You receive', money(w.net), 'strong')}${cd.payout === 'monthly' ? kv('Monthly interest lost', signed(-SV.cdMonthlyInterest(cd))) : ''}${kv('Months it had left', String(cd.monthsLeft))}</div>
        <p class="muted small">If you wait ${plural(cd.monthsLeft, 'month')}, you get ${money(SV.maturityValue(cd))} back with no penalty.</p>`, 'Cash out early', () => after(E.breakCD(S, cd.id)), 'bad');
      refresh();
    },
    choose(el) {
      const r = E.resolveCard(S, el.dataset.card, el.dataset.choice);
      if (r.ok) {
        if (r.openTab) ui.tab = r.openTab;
        if (ui.modal && ui.modal.type === 'card') ui.modal = null;
      }
      after(r);
    },
    'borrow-buy'(el) {
      const p = C.currentPlayer(S);
      const c = S.turn.cards.find((x) => x.id === el.dataset.card);
      if (!c) return;
      const need = Math.ceil((c.deal.cash - p.cash) / 1000) * 1000;
      const b = E.borrow(S, need);
      if (!b.ok) return after(b);
      const r = E.resolveCard(S, c.id, 'buy');
      if (r.ok && ui.modal && ui.modal.type === 'card') ui.modal = null;
      after(r.ok ? { ok: true, msg: `${b.msg} ${r.msg}` } : r);
    },
    'end-turn'() {
      const can = E.canEndTurn(S);
      if (!can.ok) { ui.tab = 'month'; return after(can); }
      doEndTurn();
    },
    buy(el) { after(E.buyStock(S, el.dataset.id, qtyValue(`qty-${el.dataset.id}`))); },
    sell(el) { after(E.sellStock(S, el.dataset.id, qtyValue(`qty-${el.dataset.id}`))); },
    'max-buy'(el) {
      const sec = S.market.securities[el.dataset.id];
      const input = document.getElementById(`qty-${el.dataset.id}`);
      if (input) { input.value = Math.max(0, Math.floor(C.currentPlayer(S).cash / sec.price)); input.focus(); }
    },
    'max-sell'(el) {
      const h = C.currentPlayer(S).holdings[el.dataset.id];
      const input = document.getElementById(`qty-${el.dataset.id}`);
      if (input && h) { input.value = h.shares; input.focus(); }
    },
    'stock-detail'(el) { ui.modal = { type: 'stock', id: el.dataset.id }; refresh(); },
    'pay-debt'(el) { after(E.payDebt(S, el.dataset.id, qtyValue(`pay-${el.dataset.id}`))); },
    'payoff-debt'(el) {
      const d = C.currentPlayer(S).debts.find((x) => x.id === el.dataset.id);
      if (d) after(E.payDebt(S, d.id, d.balance));
    },
    'pay-asset'(el) { after(E.payAssetLoan(S, el.dataset.kind, el.dataset.id, qtyValue(`pay-${el.dataset.id}`))); },
    'payoff-asset'(el) { after(E.payAssetLoan(S, el.dataset.kind, el.dataset.id, Infinity)); },
    borrow() { after(E.borrow(S, qtyValue('borrow-amt'))); },
    downshift() {
      const info = E.downshiftInfo(S, C.currentPlayer(S));
      confirmModal('Downshift your lifestyle?', `<p>Move to a ${info.next.icon} <b>${info.next.name}</b> lifestyle for a one-time cost of <b>${money(info.cost)}</b>. Your living expenses drop by about <b>${money(info.savings)}/mo</b> for good.</p>`, 'Downshift', () => after(E.downshift(S)));
      refresh();
    },
    'sell-asset'(el) {
      const p = C.currentPlayer(S);
      const { kind, id } = el.dataset;
      let name = '', detail = '';
      if (kind === 'property') {
        const pr = p.properties.find((x) => x.id === id); if (!pr) return;
        const sale = C.propertySale(S, pr);
        name = pr.name;
        detail = `${kv('Market value', money(sale.value))}${kv(`Selling costs (${pr.land ? 3 : 6}%)`, `−${money(sale.fees)}`)}${sale.loan ? kv('Pay off mortgage', `−${money(sale.loan)}`) : ''}${kv('You receive', money(sale.net), 'strong')}${kv('Monthly cashflow lost', signed(-C.propertyCashflow(pr)))}`;
      } else if (kind === 'business') {
        const b = p.businesses.find((x) => x.id === id); if (!b) return;
        const sale = C.businessSale(b);
        name = b.name;
        detail = `${kv('Sale price', money(sale.value))}${sale.loan ? kv('Pay off loan', `−${money(sale.loan)}`) : ''}${kv('You receive', money(sale.net), 'strong')}${b.kind !== 'startup' ? kv('Monthly cashflow lost', signed(-C.businessCashflow(b))) : ''}`;
      } else if (kind === 'collectible') {
        const c = p.collectibles.find((x) => x.id === id); if (!c) return;
        name = c.name;
        detail = `${kv('Estimated value', money(c.value))}${kv('Auction fee (10%)', `−${money(c.value * 0.1)}`)}${kv('You receive', money(c.value * 0.9), 'strong')}`;
      } else if (kind === 'note') {
        const n = p.notes.find((x) => x.id === id); if (!n) return;
        name = n.name;
        detail = `${kv('Principal', money(n.principal))}${kv('Early-sale discount (5%)', `−${money(n.principal * 0.05)}`)}${kv('You receive', money(n.principal * 0.95), 'strong')}${kv('Monthly interest lost', signed(-C.noteIncome(n)))}`;
      }
      confirmModal(`Sell ${name}?`, `<div class="kv-grid">${detail}</div>`, 'Sell', () => after(E.sellAsset(S, kind, id)));
      refresh();
    },
    'opt-kind'(el) { ui.opt.kind = el.dataset.kind; refresh(); },
    'opt-months'(el) { ui.opt.months = Number(el.dataset.months); refresh(); },
    'opt-strike'(el) { ui.opt.strike = Number(el.dataset.i); refresh(); },
    'deal-finances'(el) { ui.dealView = ui.dealView === el.dataset.card ? null : el.dataset.card; refresh(); },
    'deal-borrow'() { after(E.borrow(S, qtyValue('deal-borrow-amt'))); },
    'trade-options'(el) { ui.opt.sec = el.dataset.id; ui.opt.strike = 2; ui.tab = 'options'; ui.modal = null; refresh(); },
    'buy-option'() {
      const sec = S.market.securities[ui.opt.sec];
      const strikes = O.strikes(sec);
      const K = strikes[Math.min(ui.opt.strike, strikes.length - 1)];
      const n = qtyValue('opt-contracts');
      ui.opt.contracts = n || 1;
      after(E.buyOption(S, ui.opt.sec, ui.opt.kind, K, ui.opt.months, n));
    },
    'write-option'() {
      const sec = S.market.securities[ui.opt.sec];
      const strikes = O.strikes(sec);
      const K = strikes[Math.min(ui.opt.strike, strikes.length - 1)];
      const n = qtyValue('opt-contracts');
      ui.opt.contracts = n || 1;
      after(E.writeOption(S, ui.opt.sec, optKind(ui.opt.kind), K, ui.opt.months, n));
    },
    'sell-option'(el) { after(E.sellOption(S, el.dataset.id)); },
    'buy-back-option'(el) {
      const p = C.currentPlayer(S);
      const o = (p.written || []).find((x) => x.id === el.dataset.id);
      if (!o) return;
      const cost = O.writtenAsk(S, o);
      confirmModal(`Buy back your ${O.writtenLabel(o)}?`, `<div class="kv-grid">${kv('Premium you collected', money(o.credit), 'pos')}${kv('Cost to buy it back now', `−${money(cost)}`, 'neg')}${kv('Profit / loss', signed(o.credit - cost), toneOf(o.credit - cost) + ' strong')}${o.collateral ? kv('Collateral returned to your cash', money(o.collateral)) : kv('Shares unlocked', o.shares.toLocaleString('en-US'))}</div>
        <p class="muted small">If you wait, it ends in month ${o.expiresRound}${O.monthsLeft(S, o) > 0 ? ' — time decay keeps working for you, but so does any risk' : ''}.</p>`, 'Buy back', () => after(E.buyBackOption(S, o.id)));
      refresh();
    },
    'short-sell'() { after(E.shortSell(S, ui.opt.sec, qtyValue('short-qty'))); },
    cover(el) { after(E.coverShort(S, el.dataset.id, qtyValue(`cover-${el.dataset.id}`))); },
    'cover-all'(el) {
      const sh = C.currentPlayer(S).shorts[el.dataset.id];
      const input = document.getElementById(`cover-${el.dataset.id}`);
      if (input && sh) { input.value = sh.shares; input.focus(); }
    },
    'sell-home'(el) {
      const p = C.currentPlayer(S);
      const rent = el.dataset.rent;
      const sale = C.homeSale(S, p);
      const newRent = C.roundTo(Deals.rentFor(sale.value) * (rent === 'smaller' ? 0.7 : 1), 5);
      const m = C.homeMortgage(p);
      const oldCost = (m ? m.payment : 0) + p.expenses.housing;
      confirmModal('Sell your home?', `<div class="kv-grid">${kv('Market value', money(sale.value))}${kv('Selling costs (6%)', `−${money(sale.fees)}`)}${sale.loan ? kv('Pay off mortgage', `−${money(sale.loan)}`) : ''}${kv('You receive', money(sale.net), 'strong')}
        ${kv('Housing cost now', `${money(oldCost)}/mo`)}${kv(rent === 'smaller' ? 'New rent (smaller place)' : 'New rent (similar place)', `${money(newRent)}/mo`)}</div>
        <p class="muted small">You still need somewhere to live: you'll move into a rental. You can buy another home later from the listings.</p>`, 'Sell & move', () => after(E.sellHome(S, rent)));
      refresh();
    },
    'buy-home'(el) {
      const p = C.currentPlayer(S);
      const h = S.turn.homes.find((x) => x.id === el.dataset.id);
      if (!h) return;
      const dp = Number(el.dataset.down);
      const t = Deals.homePurchaseTerms(S, p, h, dp);
      confirmModal(`Buy the ${h.name}?`, `<div class="kv-grid">${kv('Price', money(h.price))}${t.sale ? kv('Your current home sells for (net)', money(t.sale.net), 'pos') : ''}${kv(`Down payment (${pct(dp, 0)})`, money(t.down))}${kv('Closing costs (3%)', money(t.closing))}
        ${kv('Mortgage', `${money(t.loan)} at ${t.rate.toFixed(3)}%, 30 yrs`)}${kv('Mortgage payment', `${money(t.payment)}/mo`)}${kv('Taxes, insurance & upkeep', `${money(h.ownerCosts)}/mo`)}${kv('Debt-to-income after', pct(t.dti, 0))}</div>
        ${dp < 0.2 ? '<p class="muted small">With less than 20% down, lenders charge a higher rate because the loan is riskier.</p>' : ''}`, 'Buy this home', () => after(E.buyHome(S, h.id, dp)));
      refresh();
    },
    'cancel-club'() {
      const club = C.currentPlayer(S).network.club;
      if (!club) return;
      confirmModal('Cancel your membership?', `<p>You'll stop paying ${money(club.dues)}/mo in dues, but lose the networking boost. The joining fee is not refunded — if you rejoin later, you'd pay it again.</p>`, 'Cancel membership', () => after(E.cancelClub(S)));
      refresh();
    },
    'trade-to'(el) {
      const t = tradeDraft(C.currentPlayer(S));
      t.to = el.dataset.id; t.get = {}; t.getCash = 0;
      refresh();
    },
    'trade-clear'() { ui.trade = null; refresh(); },
    'trade-propose'() {
      const r = E.proposeTrade(S, tradeOffer(C.currentPlayer(S)));
      if (!r.ok) return after(r);
      if (r.accepted) ui.trade = null;
      ui.modal = null;
      if (!r.pending) toast(r.msg, r.accepted ? 'good' : '');
      save();
      refresh();
    },
    'trade-accept'() {
      const r = E.answerTrade(S, true);
      if (r.ok) ui.trade = null;
      ui.modal = null;
      after(r);
    },
    'trade-decline'() {
      const r = E.answerTrade(S, false);
      ui.modal = null;
      toast(r.msg, '');
      save();
      refresh();
    },
    'chart-metric'(el) { ui.chartMetric = el.dataset.metric; refresh(); },
    'log-filter'(el) { ui.logFilter = el.dataset.filter; refresh(); },
    claim() { E.claimFreedom(S); ui.modal = null; save(); refresh(); },
    continue() { E.continueGame(S); ui.modal = null; ui.tab = 'month'; save(); refresh(); },
    review() { ui.review = true; ui.modal = null; refresh(); },
    'show-results'() { ui.review = false; ui.modal = null; refresh(); },
    'new-game'() {
      const go = () => { S = null; clearSave(); ui.screen = 'title'; ui.modal = null; ui.review = false; refresh(); };
      if (S && S.phase !== 'gameover') confirmModal('Start a new game?', '<p>Your current game will be deleted.</p>', 'Yes, new game', go, 'bad');
      else go();
      refresh();
    },
    quit() { save(); S = null; ui.screen = 'title'; ui.modal = null; ui.review = false; refresh(); },
    'open-rules'() { ui.modal = { type: 'rules' }; refresh(); },
    'open-menu'() { ui.modal = { type: 'menu' }; refresh(); },
    'close-modal'() { closeModal(); },
    confirm() { const fn = ui.modal && ui.modal.onConfirm; ui.modal = null; if (fn) fn(); else refresh(); },
    export() {
      const blob = new Blob([E.serialize(S)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `money-sim-month-${S.round}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  };

  document.addEventListener('click', (e) => {
    const bd = e.target.closest('[data-backdrop]');
    if (bd && e.target === bd && bd.classList.contains('dismissible')) return closeModal();
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true' && el.dataset.action !== 'end-turn') return;
    const fn = actions[el.dataset.action];
    if (fn) { e.preventDefault(); fn(el, e); }
  });

  /** Trade-builder fields update the draft and its summary in place (no re-render, so focus stays put). */
  function tradeInput(t) {
    if (!t.dataset || !t.dataset.tradeSide || !ui.trade) return false;
    const side = t.dataset.tradeSide, key = t.dataset.key;
    if (key === 'cash') ui.trade[side === 'give' ? 'giveCash' : 'getCash'] = Math.max(0, Number(t.value) || 0);
    else ui.trade[side][key] = t.type === 'checkbox' ? t.checked : Math.max(0, Math.floor(Number(t.value) || 0));
    updateTradeSummary();
    return true;
  }

  /** Recalculate the CD order ticket's projection in place (no re-render, so focus stays put). */
  function updateCdProjection() {
    const o = SV.offers(S).find((x) => x.id === ui.cd.id);
    if (!o) return;
    const proj = SV.project(o, Number(ui.cd.amount) || 0, ui.cd.payout);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = money(v); };
    set('cd-proj-monthly', proj.monthly); set('cd-proj-maturity', proj.atMaturity); set('cd-proj-interest', proj.interest);
  }

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (tradeInput(t)) return;
    if (t.dataset && t.dataset.cd === 'amount') { ui.cd.amount = t.value; updateCdProjection(); return; }
    if (t.id === 'opt-contracts') {
      // Live-update the order ticket without re-rendering (so the button keeps working): every
      // per-contract amount is tagged with data-per.
      const n = Math.max(0, Math.floor(Number(t.value) || 0));
      ui.opt.contracts = n || 1;
      for (const el of document.querySelectorAll('[data-per]')) el.textContent = (el.dataset.fmt === 'signed' ? signed : money)(Number(el.dataset.per) * n);
      for (const el of document.querySelectorAll('[data-per-shares]')) el.textContent = (n * O.CONTRACT).toLocaleString('en-US');
      return;
    }
    if (t.classList.contains('pname')) { ui.setup.players[Number(t.dataset.i)].name = t.value; saveSetup(); }
    else if (t.dataset.setup) {
      ui.setup[t.dataset.setup] = t.type === 'checkbox' ? t.checked : t.value;
      saveSetup();
    }
  });

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (tradeInput(t)) return;
    if (t.dataset && t.dataset.cd === 'payout') { ui.cd.payout = t.value; updateCdProjection(); return; }
    if (t.dataset.setup) { ui.setup[t.dataset.setup] = t.type === 'checkbox' ? t.checked : t.value; saveSetup(); }
    if (t.classList.contains('ptype')) {
      const i = Number(t.dataset.i), pl = ui.setup.players[i];
      const bot = t.value || null;
      if (!bot === !pl.bot) pl.bot = bot; // only the difficulty changed
      else if (bot) {
        if (setupHumans() <= 1) { toast('At least one person has to play.', 'bad'); return refresh(); }
        if (/^Player \d+$/.test(pl.name.trim())) pl.name = freeBotName();
        pl.bot = bot;
      } else {
        if (AI.BOT_NAMES.includes(pl.name) || /^Bot \d+$/.test(pl.name)) pl.name = `Player ${i + 1}`;
        pl.bot = null;
      }
      saveSetup(); refresh();
    }
    if (t.id === 'toggle-handoff' && S) { S.settings.handoff = t.checked; save(); }
    if (t.dataset.opt) {
      const k = t.dataset.opt;
      if (k === 'sec') { ui.opt.sec = t.value; ui.opt.strike = 2; } else ui.opt[k] = Number(t.value);
      refresh();
    }
    if (t.id === 'import-file' && t.files && t.files[0]) {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          S = E.deserialize(String(reader.result));
          ui.screen = 'game'; ui.intro = false; ui.review = false; ui.showPayday = false; ui.modal = null; ui.tab = 'month';
          save(); toast('Save file loaded.', 'good'); refresh();
        } catch (err) { toast(err.message || 'Could not read that file.', 'bad'); }
      };
      reader.readAsText(t.files[0]);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.modal && !ui.modal.auto) { closeModal(); return; }
    if (e.key === 'Escape' && ui.modal && ui.modal.type === 'card') {
      const c = S.turn && S.turn.cards.find((x) => x.id === ui.modal.cardId);
      if (c && !c.required && c.type !== 'info') closeModal();
      return;
    }
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.action === 'opt-strike') { e.target.click(); return; }
    if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('qty')) {
      const btn = e.target.id === 'opt-contracts' ? document.getElementById('opt-go')
        : e.target.parentElement.querySelector('[data-action="buy"], [data-action="open-cd"], [data-action="pay-debt"], [data-action="pay-asset"], [data-action="borrow"], [data-action="deal-borrow"], [data-action="short-sell"], [data-action="cover"]');
      if (btn) btn.click();
    }
  });

  // ================================================================ boot
  const saved = loadSave();
  if (saved && location.hash === '#continue') { S = saved; ui.screen = 'game'; }
  refresh();
})();
