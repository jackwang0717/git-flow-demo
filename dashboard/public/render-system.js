// ═══════════════════════════════════════════════════════════════════
// Dashboard Data Layer & Render System
// Called by index.html inline JS after init
// ═══════════════════════════════════════════════════════════════════

// ── Globals ───────────────────────────────────────────────────────
let CATEGORY_DATA = [];
let BLUEPRINT_DATA = {};
let ALL_PERIODS = [];

// ── Escaping helpers (used by render-system and inline) ───
function escAttr(s) { return String(s).replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
const __dataCache = {};

// ── Period Setup ──────────────────────────────────────────────────
async function loadPeriods() {
  try {
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const months = new Set();
    for (let y = 2026; y <= curYear; y++) {
      const mStart = (y === 2026) ? 1 : 1;
      const mEnd = (y === curYear) ? curMonth : 12;
      for (let m = mStart; m <= mEnd; m++) {
        months.add(y + '年' + m + '月');
      }
    }
    ALL_PERIODS = ['', ...Array.from(months).sort()];
    const sel = document.getElementById('selPeriod');
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = ALL_PERIODS.map(p => '<option value="' + escAttr(p) + '">' + (p || '— 选择月份 —') + '</option>').join('');
    if (cur && ALL_PERIODS.includes(cur)) sel.value = cur;
    else if (ALL_PERIODS.length > 1) {
      var prevM = curMonth - 1, prevY = curYear;
      if (prevM < 1) { prevM = 12; prevY--; }
      var prevLabel = prevY + '年' + prevM + '月';
      sel.value = ALL_PERIODS.includes(prevLabel) ? prevLabel : ALL_PERIODS[1];
    }
  } catch(e) { console.error('loadPeriods:', e); }
}

// ── Data Loading ──────────────────────────────────────────────────
async function loadCategoryData(period) {
  if (!period) { CATEGORY_DATA = []; return []; }
  const key = 'cat_' + period;
  if (__dataCache[key]) { CATEGORY_DATA = __dataCache[key]; return CATEGORY_DATA; }
  try {
    const resp = await fetch('/api/category-data/shiji?period=' + encodeURIComponent(period));
    const result = await resp.json();
    CATEGORY_DATA = result.categories || [];
    __dataCache[key] = CATEGORY_DATA;
    return CATEGORY_DATA;
  } catch(e) { console.error('loadCategoryData:', e); CATEGORY_DATA = []; return []; }
}

async function loadBlueprintData(period) {
  if (!period) { BLUEPRINT_DATA = {}; return {}; }
  const key = 'bp_' + period;
  if (__dataCache[key]) { BLUEPRINT_DATA = __dataCache[key]; return BLUEPRINT_DATA; }
  try {
    const resp = await fetch('/api/kpi/lantu?period=' + encodeURIComponent(period));
    const result = await resp.json();
    BLUEPRINT_DATA = result.kpi || {};
    __dataCache[key] = BLUEPRINT_DATA;
    return BLUEPRINT_DATA;
  } catch(e) { BLUEPRINT_DATA = {}; return {}; }
}

// ── Parent-group helpers (PDD suffix handling) ───────────────────
function _expandParentCats(catVal, perVal, cfgCats) {
  var childMap = {};
  cfgCats.forEach(function(c){ if(c.parent) { (childMap[c.parent]=childMap[c.parent]||[]).push(c.name); } });
  var filterCats = [];
  if (catVal && catVal !== '全部' && catVal !== '全部品类') {
    if (childMap[catVal] && childMap[catVal].length > 0) {
      filterCats = childMap[catVal];
    } else {
      filterCats = [catVal];
    }
  } else if (perVal) {
    cfgCats.forEach(function(c){ if (c.person === perVal) filterCats.push(c.name); });
  }
  return filterCats;
}

function _matchApiCategories(apiCats, filterCats) {
  // Build a name->entry map from API data
  var nameMap = {};
  apiCats.forEach(function(c) { nameMap[c.name] = c; });
  // Direct match each filter category against API data
  var matched = [];
  filterCats.forEach(function(fc) {
    if (nameMap[fc]) matched.push(nameMap[fc]);
  });
  return matched;
}

// ── Filter Helpers ────────────────────────────────────────────────
function getFilteredCategoryData() {
  const selCat = document.getElementById('selCategory');
  const selPer = document.getElementById('selPerson');
  const catVal = selCat ? selCat.value : '';
  const perVal = selPer ? selPer.value : '';
  const cfg = getFixedConfig();
  const cfgCats = (cfg && cfg.categories) || [];
  const filterCats = _expandParentCats(catVal, perVal, cfgCats);
  if (filterCats.length > 0) {
    return _matchApiCategories(CATEGORY_DATA, filterCats);
  }
  return CATEGORY_DATA;
}

function computeAggregate(filtered) {
  const fields = ['net_ship','gross','mgr_ppl','mgr_sale','promo','rebate','install','special','project','baiyi','youpin','self_deduct','guobu','profit','year_profit','platform_fee','shipping_fee','tax_fee','damage_fee'];
  const agg = {};
  fields.forEach(f => agg[f] = 0);
  filtered.forEach(c => { fields.forEach(f => { agg[f] += (c[f] || 0); }); });
  agg.gross_rate = agg.net_ship > 0 ? agg.gross / agg.net_ship : 0;
  return agg;
}

function fmtNum(n) {
  if (n === undefined || n === null || isNaN(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e8) return (n/1e8).toFixed(2) + '亿';
  if (abs >= 1e4) return (n/1e4).toFixed(2) + '万';
  return n.toFixed(2);
}
function fmtPct(n) { if (n == null || isNaN(n)) return '--'; return (n * 100).toFixed(2) + '%'; }

// ── Render All ────────────────────────────────────────────────────
function renderAll() {
  const filtered = getFilteredCategoryData();
  const agg = computeAggregate(filtered);
  const ns = agg.net_ship;
  const $ = id => document.getElementById(id);
  if ($('kpi-gross')) $('kpi-gross').textContent = fmtNum(agg.gross);
  const rebateSum = agg.rebate + agg.guobu + agg.special + agg.project;
  if ($('kpi-rebate')) $('kpi-rebate').textContent = fmtNum(rebateSum);

  // Income chart
  const incomeItems = [
    { name:'净发货金额', col:'net_ship' },
    { name:'促销返利', col:'rebate' },
    { name:'安装费', col:'install' },
    { name:'滞销品特价', col:'special' },
    { name:'国补', col:'guobu' },
  ];
  const incomeChart = incomeItems.map(it => { const v = agg[it.col] || 0; return { name: it.name, prev: 0, cur: v, next: 0, hb: '', hbDir: '' }; });
  if ($('incomeGroupedBars')) renderUnifiedChart('incomeGroupedBars', incomeChart);
  renderFixedCosts(agg, ns, filtered);
  const floatItems = [
    { name:'管理费(人员)', col:'mgr_ppl' },
    { name:'管理费(销售)', col:'mgr_sale' },
    { name:'推广费用', col:'promo' },
    { name:'优品额外扣点', col:'youpin' },
    { name:'百亿活动扣费', col:'baiyi' },
    { name:'自补扣除金额', col:'self_deduct' },
  ];
  const floatChart = floatItems.map(it => { const v = agg[it.col] || 0; return { name: it.name, prev: 0, cur: v, next: 0, hb: '', hbDir: '' }; });
  if ($('floatCostGroupedBars')) renderUnifiedChart('floatCostGroupedBars', floatChart);
  renderCoreExpenses(agg, ns);
}

// ── Fixed Cost Cards ──────────────────────────────────────────────
function renderFixedCosts(agg, netShip, filtered) {
  const cfg = getFixedConfig();
  let platTotal = 0, taxTotal = 0, lossTotal = 0;
  const data = (filtered && filtered.length > 0) ? filtered : CATEGORY_DATA;
  if (cfg && cfg.categories) {
    data.forEach(c => {
      const config = cfg.categories.find(cc => cc.name === c.name) || cfg.categories.find(cc => cc.name === c.name + '（PDD）');
      if (config) platTotal += (c.net_ship || 0) * (parseFloat(config.pointRate) || 0) / 100;
      taxTotal += (c.net_ship || 0) * 0.018;
      lossTotal += (c.net_ship || 0) * 0.009;
    });
  }
  const freightTotal = netShip * 0.022;
  const container = document.querySelector('.fixed-cost-grid');
  if (!container) return;
  const cards = container.querySelectorAll('.fixed-cost-card');
  if (cards.length < 4) return;
  cards[0].querySelector('.fc-value').textContent = fmtNum(freightTotal);
  cards[0].querySelector('.fc-sub').textContent = '占净发货 ' + fmtPct(freightTotal / (netShip || 1));
  cards[1].querySelector('.fc-value').textContent = fmtNum(platTotal);
  cards[1].querySelector('.fc-sub').textContent = '占净发货 ' + fmtPct(platTotal / (netShip || 1));
  cards[2].querySelector('.fc-value').textContent = fmtNum(taxTotal);
  cards[2].querySelector('.fc-sub').textContent = '占净发货 ' + fmtPct(taxTotal / (netShip || 1));
  cards[3].querySelector('.fc-value').textContent = fmtNum(lossTotal);
  cards[3].querySelector('.fc-sub').textContent = '占净发货 ' + fmtPct(lossTotal / (netShip || 1));
}

// ── Core Expense Cards ────────────────────────────────────────────
function renderCoreExpenses(agg, netShip) {
  const container = document.querySelector('.kpi-grid.cols-3');
  if (!container) return;
  const cards = container.querySelectorAll('.kpi-card.elevated');
  if (cards.length < 3) return;
  const shipCost = agg.net_ship - agg.gross;
  cards[0].querySelector('.kpi-value').textContent = fmtNum(shipCost);
  cards[0].querySelector('.kpi-sub').innerHTML = '占净发货 ' + fmtPct(shipCost / (netShip || 1));
  cards[1].querySelector('.kpi-value').textContent = fmtNum(agg.mgr_sale);
  cards[1].querySelector('.kpi-sub').innerHTML = '占净发货 ' + fmtPct(agg.mgr_sale / (netShip || 1));
  cards[2].querySelector('.kpi-value').textContent = fmtNum(agg.promo);
  cards[2].querySelector('.kpi-sub').innerHTML = '占净发货 ' + fmtPct(agg.promo / (netShip || 1));
}

// ── Period change handler (called from inline JS) ─────────────────
async function onPeriodChange(period) {
  if(typeof loadDashboard==="function") await loadDashboard();
  if (!period) { CATEGORY_DATA = []; BLUEPRINT_DATA = {}; return; }
  await Promise.all([loadCategoryData(period), loadBlueprintData(period)]);
  renderAll();
}
