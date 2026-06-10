const express = require('express');
const mysql = require('mysql2/promise');
const multer = require('multer');
const xlsx = require('xlsx');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000; // Production port (CLB-cached)
const ALT_PORT = 3002; // Alternate port (bypass CLB cache)

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

app.get(/^\/(?:index\.html)?(?:\?.*)?$/, (req, res) => {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  res.set({ 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0', 'Surrogate-Control': 'no-store', 'X-Content-Version': Date.now() });
  res.sendFile(indexPath);
});

// Alternate path to bypass cloud load balancer cache
app.get('/v2', (req, res) => {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  res.set({ 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0', 'Surrogate-Control': 'no-store', 'X-Content-Version': Date.now() });
  res.sendFile(indexPath);
});

// Redirect root to a cache-busted URL
app.get('/', (req, res) => {
  res.redirect(302, '/_/');
});

app.get('/_/', (req, res) => {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  res.set({ 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0', 'Surrogate-Control': 'no-store', 'X-Content-Version': Date.now() });
  res.sendFile(indexPath);
});

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res) => res.set('Cache-Control', 'no-cache, no-store, must-revalidate'),
}));

const pool = mysql.createPool({
  host: '127.0.0.1', port: 3306,
  user: 'root', password: 'MySQL@2026',
  database: 'dashboard', waitForConnections: true,
  connectionLimit: 10, charset: 'utf8mb4',
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const d = path.join(__dirname, 'uploads');
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    cb(null, d);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext).replace(/[^\w\u4e00-\u9fff.-]/g, '_').replace(/_+/g, '_');
    cb(null, Date.now() + '-' + base + ext);
  },
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (['.xlsx', '.xls'].some(e => file.originalname.endsWith(e))) cb(null, true);
    else cb(new Error('only .xlsx/.xls'));
  },
});

// ── Flat-file blueprint storage (fallback when MySQL is down) ──
const BLUEPRINT_FILE = path.join(__dirname, 'blueprint_data.json');
function loadBlueprintFile() {
  try {
    if (fs.existsSync(BLUEPRINT_FILE)) return JSON.parse(fs.readFileSync(BLUEPRINT_FILE, 'utf8'));
  } catch(e) {}
  return {};
}
function saveBlueprintFile(data) {
  fs.writeFileSync(BLUEPRINT_FILE, JSON.stringify(data, null, 2), 'utf8');
}

// ── KPI Extraction ──
function extractKPIs(workbook) {
  const sheetName = workbook.SheetNames[0];
  const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
  if (data.length < 4) return null;

  // Try summary row (data[1]) first — modern format from column map
  // Fall back to data[3] for legacy format
  const summaryRow = (data[1] && typeof data[1][1] === 'string' && data[1][1].includes('旗舰店')) ? 1 : 3;

  const get = (r, c) => { const v = (data[r] || [])[c]; return (v === undefined || v === '' || v === null) ? 0 : Number(v); };
  const r = summaryRow;

  return {
    // Legacy fields (backward compat for frontend buildAllFromKPI)
    v_J: get(r, 9),           // 毛利率 (not used in profit formula)
    v_AB: get(r, 7),          // 净发货金额 (was col 27 → col 7)
    v_T: get(r, 19),          // 推广占比 (not used)
    v_AZ: get(r, 51), v_BH: get(r, 59), v_AR: get(r, 8),
    v_AF: get(r, 22),         // 安装费 (was col 31 → col 22)
    v_ED: get(r, 19),         // 推广费用 (was col 133 → col 19)
    v_EL: get(r, 10),         // 预估快递费 (was col 141 → col 10)
    v_DF: get(r, 109), v_CX: get(r, 101),
    trend: [get(r,11), get(r,12), get(r,13), get(r,14)],
    rowCount: data.length - 1,

    // ★ New formula fields
    gross_profit: get(r, 8),          // 毛利
    promo_rebate: get(r, 21),         // 促销返利
    slow_special: get(r, 23),         // 滞销品特价
    project_special: get(r, 24),      // 项目特价申请
    shipping_fee: get(r, 10),         // 预估快递费
    platform_fee: get(r, 13),         // 平台扣点
    mgmt_ppl: get(r, 15),            // 管理费(人员)
    mgmt_sale: get(r, 17),           // 管理费(销售)
    promo_fee: get(r, 19),           // 推广费用
    premium_commission: get(r, 26),  // 优品额外扣点 (was col 27 → col 26)
    self_deduct: get(r, 27),         // 自补扣除金额 (was col 28 → col 27)
    guobu_unpaid: get(r, 28),        // 国补未到账金额 (was col 29 → col 28)
    net_ship: get(r, 7),             // 净发货金额
  };
}

// ── Blueprint Excel Extraction ──
// Format: Row 0 = title (含年份), Row 1 = header (品类,1月,2月,...12月), Row 2+ = per-category rows
function extractBluePrintTargets(workbook) {
  const sheetName = workbook.SheetNames[0];
  const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
  if (data.length < 3) return null;

  // Extract year from title row
  const titleRow = data[0] ? String(data[0][0] || '') : '';
  const yearMatch = titleRow.match(/(\d{4})/);
  const year = yearMatch ? yearMatch[1] : new Date().getFullYear().toString();

  // Header row: col 0 = category name, col 1-12 = 1月~12月
  const result = { year, categories: {} };
  for (let i = 2; i < data.length; i++) {
    const row = data[i];
    const catName = row[0] ? String(row[0]).trim() : '';
    if (!catName) continue;
    const targets = {};
    for (let m = 1; m <= 12; m++) {
      const month = m + '月';
      const val = parseFloat(row[m]) || 0;
      targets[month] = val;
    }
    result.categories[catName] = targets;
  }
  return result;
}

app.get('/api/health', (req, res) => res.json({ ok: true }));

// Upload
app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  try {
    const originalname = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const fileType = req.body.fileType || 'shiji';
    const period = req.body.period || '';
    const force = req.body.force === 'true' || req.body.force === true;
    const workbook = xlsx.readFile(req.file.path);

    // Special handling for blueprint uploads — store as flat file
    if (fileType === 'lantu') {
      const bpData = extractBluePrintTargets(workbook);
      if (bpData) {
        // Merge with existing
        const existing = loadBlueprintFile();
        existing[period] = { data: bpData, fileName: originalname, uploadedAt: new Date().toISOString() };
        saveBlueprintFile(existing);
      }
      // Also try MySQL if available
      try {
        const conn = await pool.getConnection();
        const kpi = extractKPIs(workbook);
        const fileBuf = fs.readFileSync(req.file.path);
        const base64 = fileBuf.toString('base64');
        const kpiJson = JSON.stringify(kpi);
        const [existing] = await conn.query('SELECT file_name, uploaded_at FROM excel_uploads WHERE file_type = ? AND period = ?', [fileType, period]);
        await conn.query('INSERT INTO excel_uploads (file_type, period, file_name, kpi_data, raw_data, uploaded_at) VALUES (?, ?, ?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE file_name=VALUES(file_name), kpi_data=VALUES(kpi_data), raw_data=VALUES(raw_data), uploaded_at=NOW()', [fileType, period, originalname, kpiJson, base64]);
        conn.release();
      } catch(mysqlErr) {}
      try { fs.unlinkSync(req.file.path); } catch(e) {}
      return res.json({ ok: true, fileType, period, isOverwrite: false });
    }

    // Standard upload (shiji, etc.) — try MySQL, fall back to file
    try {
      const conn = await pool.getConnection();
      try {
        const [existing] = await conn.query('SELECT file_name, uploaded_at FROM excel_uploads WHERE file_type = ? AND period = ?', [fileType, period]);
        const hasExisting = existing.length > 0;

        if (hasExisting && !force) {
          try { fs.unlinkSync(req.file.path); } catch(e) {}
          return res.json({
            ok: true, isOverwrite: true,
            fileName: existing[0].file_name,
            uploadedAt: existing[0].uploaded_at,
            fileType, period
          });
        }

        const kpi = extractKPIs(workbook);
        const fileBuf = fs.readFileSync(req.file.path);
        const base64 = fileBuf.toString('base64');
        const kpiJson = JSON.stringify(kpi);

        await conn.query('INSERT INTO excel_uploads (file_type, period, file_name, kpi_data, raw_data, uploaded_at) VALUES (?, ?, ?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE file_name=VALUES(file_name), kpi_data=VALUES(kpi_data), raw_data=VALUES(raw_data), uploaded_at=NOW()', [fileType, period, originalname, kpiJson, base64]);
        await conn.query('INSERT INTO upload_log (file_type, period, file_name, action, old_file_name, old_uploaded_at, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, NOW())', [fileType, period, originalname, hasExisting ? 'overwrite' : 'upload', hasExisting ? existing[0].file_name : null, hasExisting ? existing[0].uploaded_at : null]);

        res.json({ ok: true, fileType, period, kpi, isOverwrite: hasExisting });
      } finally { conn.release(); }
      try { fs.unlinkSync(req.file.path); } catch(e) {}
    } catch (mysqlErr) {
      // MySQL unavailable — store KPI + raw_xlsx in flat files
      const kpi = extractKPIs(workbook);
      const safePeriod = period.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_');
      const storeFile = path.join(__dirname, 'kpi_' + fileType + '_' + safePeriod + '.json');
      const fileBuf = fs.readFileSync(req.file.path);
      const rawBase64 = fileBuf.toString('base64');
      fs.writeFileSync(storeFile, JSON.stringify({ kpi, fileName: originalname, period, fileType, rawBase64 }, null, 2), 'utf8');
      try { fs.unlinkSync(req.file.path); } catch(e) {}
      res.json({ ok: true, fileType, period, kpi, isOverwrite: false });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get KPI by type + optional period (MySQL + file fallback)
app.get('/api/kpi/:type', async (req, res) => {
  try {
    const period = req.query.period || '';
    // Try MySQL first
    try {
      let query, params;
      if (period) { query = 'SELECT kpi_data, file_name, uploaded_at, period FROM excel_uploads WHERE file_type = ? AND period = ?'; params = [req.params.type, period]; }
      else { query = 'SELECT kpi_data, file_name, uploaded_at, period FROM excel_uploads WHERE file_type = ? ORDER BY uploaded_at DESC LIMIT 1'; params = [req.params.type]; }
      const [rows] = await pool.query(query, params);
      if (rows.length) return res.json({ kpi: rows[0].kpi_data, fileName: rows[0].file_name, uploadedAt: rows[0].uploaded_at, period: rows[0].period });
    } catch(mysqlErr) {}

    // Fallback: try flat file
    const type = req.params.type;
    const files = fs.readdirSync(__dirname).filter(f => f.startsWith('kpi_' + type + '_') && f.endsWith('.json'));
    if (files.length === 0) return res.json(null);
    // Pick newest or exact period match
    let target = files[0];
    if (period) {
      const match = files.find(f => f.includes(period.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_')));
      if (match) target = match;
    }
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, target), 'utf8'));
    res.json({ kpi: data.kpi, fileName: data.fileName, uploadedAt: data.uploadedAt || new Date().toISOString(), period: data.period });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get all KPIs
app.get('/api/kpi', async (req, res) => {
  try {
    // Try MySQL
    try {
      const [rows] = await pool.query('SELECT file_type, period, kpi_data, file_name, uploaded_at FROM excel_uploads ORDER BY file_type, period');
      const r = {};
      for (const row of rows) {
        const key = row.file_type + '_' + row.period;
        r[key] = { kpi: row.kpi_data, fileName: row.file_name, uploadedAt: row.uploaded_at, period: row.period, fileType: row.file_type };
      }
      return res.json(r);
    } catch(mysqlErr) {}

    // Fallback: flat files
    const kpiFiles = fs.readdirSync(__dirname).filter(f => f.startsWith('kpi_') && f.endsWith('.json'));
    const r = {};
    for (const f of kpiFiles) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
        const key = data.fileType + '_' + data.period;
        r[key] = data;
      } catch(e) {}
    }
    res.json(r);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Blueprint target by category + month ──
// ── Blueprint target by category + month ──
// On MySQL: lantu type stores period="2026年X月", kpi_data={"品类名": target, ...}
app.get('/api/blueprint-target', async (req, res) => {
  try {
    const category = req.query.category || '';
    const month = req.query.month || '';  // e.g. "6月"
    const period = req.query.period || ''; // e.g. "2026年6月" or "2025-06"

    // Build MySQL period filter: normalize to "XXXX年X月" format
    let likePeriod = '';
    if (period) {
      // Try to normalize: "2025-06" → "%2025年6月%", "2026年6月" → exact
      likePeriod = period.includes('年') ? period : period.replace(/-(\d{2})$/, '年$1月');
    } else if (month) {
      likePeriod = '%' + month;
    }

    let targetValues = [];

    // Try MySQL first
    try {
      let query, params;
      if (likePeriod) {
        query = 'SELECT period, kpi_data FROM excel_uploads WHERE file_type = ? AND period LIKE ? ORDER BY period DESC LIMIT 1';
        params = ['lantu', '%' + likePeriod];
      } else {
        query = 'SELECT period, kpi_data FROM excel_uploads WHERE file_type = ? ORDER BY period DESC LIMIT 1';
        params = ['lantu'];
      }
      const [rows] = await pool.query(query, params);
      if (rows.length > 0) {
        const row = rows[0];
        const kpi = typeof row.kpi_data === 'string' ? JSON.parse(row.kpi_data) : row.kpi_data;
        if (kpi && typeof kpi === 'object') {
          if (category && kpi[category] !== undefined) {
            targetValues.push({ category, target: Number(kpi[category]) || 0, source: row.period });
          } else {
            // Sum all categories
            let total = 0;
            for (const [cat, val] of Object.entries(kpi)) {
              if (typeof val === 'number' || !isNaN(parseFloat(val))) total += Number(val) || 0;
            }
            targetValues.push({ category: '全部', target: total, source: row.period });
          }
        }
      }
    } catch(mysqlErr) {}

    // Fallback: flat file (format: {period: {data: {year, categories: {cat: {1月:..., ...}}}, ...}})
    if (targetValues.length === 0) {
      const allBP = loadBlueprintFile();
      for (const [pk, bp] of Object.entries(allBP)) {
        if (!bp.data || !bp.data.categories) continue;
        if (category && bp.data.categories[category]) {
          const catTargets = bp.data.categories[category];
          const val = catTargets[month] || 0;
          targetValues.push({ category, target: val, source: pk });
          break;
        } else if (!category) {
          let total = 0;
          for (const [cat, months] of Object.entries(bp.data.categories)) {
            total += months[month] || 0;
          }
          targetValues.push({ category: '全部', target: total, source: pk });
          break;
        }
      }
    }

    res.json({ targets: targetValues });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Upload blueprint target data directly (JSON)
app.post('/api/blueprint-target', (req, res) => {
  try {
    const { period, data } = req.body;
    if (!period || !data) return res.status(400).json({ error: 'period and data required' });
    const existing = loadBlueprintFile();
    existing[period] = { data, fileName: req.body.fileName || '手动录入', uploadedAt: new Date().toISOString() };
    saveBlueprintFile(existing);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Category data API (for render-system.js) ──
app.get('/api/category-data/:type', async (req, res) => {
  try {
    const period = req.query.period || '';
    const fileType = req.params.type;

    // Try MySQL raw_data first
    try {
      let query, params;
      if (period) {
        query = 'SELECT raw_data FROM excel_uploads WHERE file_type = ? AND period = ?';
        params = [fileType, period];
      } else {
        query = 'SELECT raw_data FROM excel_uploads WHERE file_type = ? ORDER BY uploaded_at DESC LIMIT 1';
        params = [fileType];
      }
      const [rows] = await pool.query(query, params);
      if (rows.length && rows[0].raw_data) {
        const buf = Buffer.from(rows[0].raw_data, 'base64');
        const workbook = xlsx.read(buf);
        const sheetName = workbook.SheetNames[0];
        const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
        const categories = fileType === 'guihua' ? parseGuihuaRows(data) : parseCategoryRows(data);
        return res.json({ categories, period });
      }
    } catch(mysqlErr) {}

    // Fallback: try flat file with raw_data
    const kpiFiles = fs.readdirSync(__dirname).filter(f => f.startsWith('kpi_' + fileType + '_') && f.endsWith('.json'));
    if (kpiFiles.length > 0) {
      let target = kpiFiles[0];
      if (period) {
        const match = kpiFiles.find(f => f.includes(period.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_')));
        if (match) target = match;
      }
      const kpiData = JSON.parse(fs.readFileSync(path.join(__dirname, target), 'utf8'));
      // If we have rawBase64 in the flat file, parse per-category rows from it
      if (kpiData.rawBase64) {
        try {
          const buf = Buffer.from(kpiData.rawBase64, 'base64');
          const workbook = xlsx.read(buf);
          const sheetName = workbook.SheetNames[0];
          const data = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
          const categories = fileType === 'guihua' ? parseGuihuaRows(data) : parseCategoryRows(data);
          if (categories.length > 0) {
            return res.json({ categories, period: kpiData.period });
          }
        } catch(e) { /* fall through to buildCategoryFromKPI */ }
      }
      // Fall back to aggregate KPI
      if (kpiData.kpi) {
        const cat = buildCategoryFromKPI(kpiData.kpi);
        return res.json({ categories: [cat], period: kpiData.period });
      }
    }

    res.json({ categories: [] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Parse per-category rows from shiji Excel
// New format (2026-06): Row0=header, Row1=store summary, Row2+=category rows
// Column mapping: 1=name, 7=net_ship, 8=gross, 10=shipping_fee, 13=platform_fee,
//   15=mgr_ppl, 17=mgr_sale, 19=promo, 21=rebate, 22=install, 23=special,
//   24=project, 25=baiyi, 26=youpin, 27=self_deduct, 28=guobu, 29=profit, 30=year_profit
function parseCategoryRows(data) {
  const categories = [];
  // Detect store name from summary row (row index 1)
  const storeName = data[1] && data[1][1] ? String(data[1][1]).trim() : '';
  let isPddSection = false;
  const pddStoreNames = ['拼多多松下家装建材旗舰店'];
  for (let i = 2; i < data.length; i++) {
    const row = data[i];
    if (!row || !Array.isArray(row)) continue;
    const name = String(row[1] || '').trim();
    if (!name || name === storeName) continue;
    // Detect PDD store section: when we hit a PDD store name, all subsequent rows are PDD
    if (pddStoreNames.indexOf(name) >= 0) { isPddSection = true; continue; }
    // Add (pdd) suffix for categories in the PDD section
    if (isPddSection && name.indexOf('(pdd)') < 0) {
      row[1] = name + '(pdd)';
    }
    categories.push({
      name: String(row[1] || '').trim(),
      net_ship: parseFloat(row[7]) || 0,
      gross: parseFloat(row[8]) || 0,
      shipping_fee: parseFloat(row[10]) || 0,
      platform_fee: parseFloat(row[13]) || 0,
      mgr_ppl: parseFloat(row[15]) || 0,
      mgr_sale: parseFloat(row[17]) || 0,
      promo: parseFloat(row[19]) || 0,
      rebate: parseFloat(row[21]) || 0,
      install: parseFloat(row[22]) || 0,
      special: parseFloat(row[23]) || 0,
      project: parseFloat(row[24]) || 0,
      baiyi: parseFloat(row[25]) || 0,
      youpin: parseFloat(row[26]) || 0,
      self_deduct: parseFloat(row[27]) || 0,
      guobu: parseFloat(row[28]) || 0,
      profit: parseFloat(row[29]) || 0,
      year_profit: parseFloat(row[30]) || 0,
    });
  }
  return categories;
}

// Build a single category entry from aggregate KPI (fallback)


// ── Guihua (规划) specific parser ──
// Column mapping differs from shiji. Headers:
// [6]=净发货(含退差) [8]=毛利值 [10]=预估快递费 [13]=平台扣点
// [15]=管理费(人员) [17]=管理费(销售) [19]=推广费用 [21]=促销返利
// [22]=滞销品特价 [23]=国补未到账金额 [25]=优品佣金 [26]=利润
// [27]=滞销特价后利润 [28]=国补到账后利润 [32]=自补扣除金额
// Formula: 毛利+促销返利+滞销特价−快递费−平台扣点−管理费(人员)
//          −管理费(销售)−推广费−优品佣金−自补扣除
function parseGuihuaRows(data) {
  const categories = [];
  const storeName = data[1] && data[1][1] ? String(data[1][1]).trim() : '';
  for (let i = 2; i < data.length; i++) {
    const row = data[i];
    if (!row || !Array.isArray(row)) continue;
    const name = String(row[1] || '').trim();
    if (!name || name === storeName) continue;
    // Detect PDD suffix in name
    if (name.indexOf('(PDD)') >= 0 || name.indexOf('(pdd)') >= 0 || name.indexOf('（PDD）') >= 0) {
      row[1] = name.replace(/[（(]PDD[）)]/gi, '(pdd)');
    }
    const gross = parseFloat(row[8]) || 0;
    const rebate = parseFloat(row[21]) || 0;
    const special = parseFloat(row[22]) || 0;
    const shipping_fee = parseFloat(row[10]) || 0;
    const platform_fee = parseFloat(row[13]) || 0;
    const mgr_ppl = parseFloat(row[15]) || 0;
    const mgr_sale = parseFloat(row[17]) || 0;
    const promo = parseFloat(row[19]) || 0;
    const youpin = parseFloat(row[25]) || 0;
    const self_deduct = parseFloat(row[32]) || 0;
    // Planning formula: gross + rebate + special − install(0) − shipping − platform − mgr_ppl − mgr_sale − promo − youpin − self_deduct
    const arrived_profit = gross + rebate + special - shipping_fee
      - platform_fee - mgr_ppl - mgr_sale - promo - youpin - self_deduct;

    categories.push({
      name: String(row[1] || '').trim(),
      net_ship: parseFloat(row[6]) || 0,
      gross: gross,
      shipping_fee: shipping_fee,
      platform_fee: platform_fee,
      mgr_ppl: mgr_ppl,
      mgr_sale: mgr_sale,
      promo: promo,
      rebate: rebate,
      install: 0,
      special: special,
      project: parseFloat(row[24]) || 0,
      baiyi: 0,
      youpin: youpin,
      self_deduct: self_deduct,
      guobu: parseFloat(row[23]) || 0,
      profit: parseFloat(row[26]) || 0,
      year_profit: 0,
      arrived_profit: arrived_profit,
      raw_profit: parseFloat(row[28]) || 0,
    });
  }
  return categories;
}
function buildCategoryFromKPI(kpi) {
  // Try to find the right keys (could be string or already object)
  const k = typeof kpi === 'string' ? JSON.parse(kpi) : kpi;
  return {
    name: '全部品类',
    net_ship: k.net_ship || k.v_AB || 0,
    gross: k.gross_profit || k.v_AR || 0,
    mgr_ppl: k.mgmt_ppl || 0,
    mgr_sale: k.mgmt_sale || 0,
    promo: k.promo_fee || k.v_ED || 0,
    rebate: k.promo_rebate || 0,
    install: 0,
    special: k.slow_special || 0,
    project: k.project_special || 0,
    baiyi: 0,
    youpin: k.premium_commission || 0,
    self_deduct: k.self_deduct || 0,
    guobu: k.guobu_unpaid || 0,
    profit: 0,
    year_profit: 0,
  };
}

// Get upload logs
app.get('/api/upload-log', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    // Try MySQL
    try {
      const [rows] = await pool.query('SELECT id, file_type, period, file_name, action, old_file_name, old_uploaded_at, uploaded_at FROM upload_log ORDER BY uploaded_at DESC LIMIT ?', [limit]);
      return res.json(rows);
    } catch(mysqlErr) {}
    res.json([]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Raw data download
app.get('/api/raw/:type', async (req, res) => {
  try {
    const period = req.query.period || '';
    try {
      let query, params;
      if (period) { query = 'SELECT raw_data, file_name FROM excel_uploads WHERE file_type = ? AND period = ?'; params = [req.params.type, period]; }
      else { query = 'SELECT raw_data, file_name FROM excel_uploads WHERE file_type = ? ORDER BY uploaded_at DESC LIMIT 1'; params = [req.params.type]; }
      const [rows] = await pool.query(query, params);
      if (rows.length && rows[0].raw_data) {
        const buf = Buffer.from(rows[0].raw_data, 'base64');
        const safeName = (rows[0].file_name || req.params.type + '.xlsx').replace(/[^\w\u4e00-\u9fff.-]/g, '_');
        const asciiName = safeName.replace(/[^\x00-\x7f]/g, '_');
        res.set('Content-Disposition', 'attachment; filename="' + asciiName + '"; filename*=UTF-8\'\'' + encodeURIComponent(safeName));
        res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        return res.send(buf);
      }
    } catch(mysqlErr) {}
    res.status(404).json({ error: 'Not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// Query raw — parse Excel stored in MySQL and return JSON rows
app.get('/api/query-raw/:type', async (req, res) => {
  try {
    const period = req.query.period || '';
    try {
      let query, params;
      if (period) { query = 'SELECT raw_data, file_name FROM excel_uploads WHERE file_type = ? AND period = ?'; params = [req.params.type, period]; }
      else { query = 'SELECT raw_data, file_name FROM excel_uploads WHERE file_type = ? ORDER BY uploaded_at DESC LIMIT 1'; params = [req.params.type]; }
      const [rows] = await pool.query(query, params);
      if (!rows.length || !rows[0].raw_data) {
        return res.json({ rows: [], columns: [], total: 0 });
      }
      const buf = Buffer.from(rows[0].raw_data, 'base64');
      const wb = xlsx.read(buf);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const data = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
      if (data.length < 2) {
        return res.json({ rows: [], columns: [], total: 0 });
      }
      const columns = data[0].map(String);
      const rowsData = [];
      for (let i = 1; i < data.length; i++) {
        const row = {};
        for (let j = 0; j < columns.length; j++) {
          row[columns[j]] = data[i][j] !== undefined && data[i][j] !== '' ? data[i][j] : '';
        }
        rowsData.push(row);
      }
      return res.json({ rows: rowsData, columns: columns, total: rowsData.length });
    } catch(mysqlErr) {
      return res.json({ rows: [], columns: [], total: 0, error: mysqlErr.message });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// Ops analysis — per-period + per-category storage
app.post('/api/ops-analysis', async (req, res) => {
  try {
    const period = req.body.period || '';
    const category = req.body.category || '\u5168\u90e8\u54c1\u7c7b';
    const content = req.body.content || '';
    try {
      const conn = await pool.getConnection();
      try {
        await conn.query(
          'INSERT INTO ops_analysis (period, category, content) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE content=VALUES(content)',
          [period, category, content]
        );
      } finally { conn.release(); }
      return res.json({ ok: true });
    } catch(mysqlErr) {
      // Fallback: flat file
      const safeName = (period + '_' + category).replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_');
      const filePath = path.join(__dirname, 'ops_analysis_' + safeName + '.json');
      fs.writeFileSync(filePath, JSON.stringify({ period, category, content }), 'utf8');
      res.json({ ok: true });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/ops-analysis', async (req, res) => {
  try {
    const period = req.query.period || '';
    const category = req.query.category || '\u5168\u90e8\u54c1\u7c7b';
    if (!period) return res.json({ content: '' });
    try {
      const [rows] = await pool.query('SELECT content FROM ops_analysis WHERE period = ? AND category = ?', [period, category]);
      return res.json({ content: (rows[0] ? rows[0].content : '') });
    } catch(mysqlErr) {}
    // Fallback: flat file
    try {
      const safeName = (period + '_' + category).replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_');
      const filePath = path.join(__dirname, 'ops_analysis_' + safeName + '.json');
      const d = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return res.json({ content: d.content || '' });
    } catch(e) {}
    res.json({ content: '' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// ── Category Config API ──

// ── Inventory API ──
app.get('/api/inventory/kucun', async (req, res) => {
  try {
    const period = req.query.period || '';
    const category = req.query.category || '';
    if (!period) return res.json({ error: 'period required', total_skus: 0 });

    // 1. Read kucun Excel
    let rawData = null;
    try {
      const [rows] = await pool.query('SELECT raw_data FROM excel_uploads WHERE file_type = ? AND period = ?', ['kucun', period]);
      if (rows.length && rows[0].raw_data) rawData = rows[0].raw_data;
    } catch(mysqlErr) {}
    if (!rawData) {
      const f = path.join(__dirname, 'kpi_kucun_' + period.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '_') + '.json');
      if (fs.existsSync(f)) {
        const d = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (d.rawBase64) rawData = d.rawBase64;
      }
    }
    if (!rawData) return res.json({ error: 'No inventory data for ' + period, total_skus: 0 });

    const buf = Buffer.from(rawData, 'base64');
    const wb = xlsx.read(buf);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const data = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });

    // Detect column format: Format A (no date col) or Format B (with date col)
    // Format A (好伙伴): 0=货品编号,1=名称,2=类别,3=库存量,4=成本总金额,7=全年发货金额,10=半年发货金额,14=分类
    // Format B (5月库存): 0=日期,1=货品编号,2=名称,3=类别,4=库存量,5=成本总金额,8=全年发货金额,11=半年发货金额,15=分类
    const hasDateCol = data[0] && (String(data[0][0] || '').includes('日期') || String(data[0][0] || '').includes('月份'));
    const off = hasDateCol ? 1 : 0;

    let items = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row || !Array.isArray(row)) continue;
      const itemCode = String(row[0 + off] || '').trim();
      if (!itemCode) continue;
      const catName = String(row[14 + off] || row[2 + off] || '').trim();
      if (category && !catName.includes(category)) continue;

      items.push({
        item_code: itemCode,
        name: String(row[1 + off] || ''),
        category: catName,
        qty: parseFloat(row[3 + off]) || 0,
        cost_amount: parseFloat(row[4 + off]) || 0,
        year_ship: parseFloat(row[7 + off]) || 0,
        half_ship: parseFloat(row[10 + off]) || 0,
      });
    }

    let total_amount = 0, total_qty = 0;
    let slow_year_amount = 0, slow_half_amount = 0;
    let six_month_ship_total = 0;

    for (const item of items) {
      total_amount += item.cost_amount;
      total_qty += item.qty;
      six_month_ship_total += item.half_ship;
      if (item.year_ship === 0) slow_year_amount += item.cost_amount;
      if (item.half_ship === 0) slow_half_amount += item.cost_amount;
    }

    const avg_turnover = six_month_ship_total > 0
      ? (total_amount / (six_month_ship_total / 6)).toFixed(1)
      : 'N/A';
    const slow_half_rate = total_amount > 0
      ? (slow_half_amount / total_amount) * 100
      : 0;

    const slowItems = items.filter(i => i.half_ship === 0);
    slowItems.sort((a, b) => b.cost_amount - a.cost_amount);
    const top5_slow = slowItems.slice(0, 5).map(i => ({
      item_code: i.item_code,
      name: i.name,
      qty: i.qty,
      cost_amount: i.cost_amount,
      half_ship_amount: i.half_ship,
      turnover: i.half_ship > 0 ? (i.cost_amount / (i.half_ship / 6)).toFixed(1) : "N/A",
    }));

    // 2. Read ZXKC Excel
    let zxkc_provision = null, zxkc_defect = null;
    try {
      const [zrows] = await pool.query('SELECT raw_data FROM excel_uploads WHERE file_type = ? AND period = ?', ['zxkc', period]);
      if (zrows.length && zrows[0].raw_data) {
        const zbuf = Buffer.from(zrows[0].raw_data, 'base64');
        const zwb = xlsx.read(zbuf);
        const zws = zwb.Sheets[zwb.SheetNames[0]];
        const zdata = xlsx.utils.sheet_to_json(zws, { header: 1, defval: '' });
        // Row 1 is the summary row (2026年/好伙伴) with total provision & defect
        // Data rows: col5=计提金额差, col6=次品库存
        // Read summary row (index 1) for totals, or sum all data rows
        let total_provision = 0, total_defect = 0;
        // Try summary row first
        if (zdata[1] && Array.isArray(zdata[1])) {
          total_provision = parseFloat(zdata[1][5]) || 0;
          total_defect = parseFloat(zdata[1][6]) || 0;
        }
        // If summary row values are 0, sum from data rows (skip header row 0 and summary row 1)
        if (total_provision === 0 && total_defect === 0) {
          for (let i = 2; i < zdata.length; i++) {
            const zr = zdata[i];
            if (!zr || !Array.isArray(zr)) continue;
            const catName = String(zr[1] || '').trim();
            if (!catName) continue;
            total_provision += parseFloat(zr[5]) || 0;
            total_defect += parseFloat(zr[6]) || 0;
          }
        }
        zxkc_provision = total_provision;
        zxkc_defect = total_defect;
      }
    } catch(zErr) {}

    res.json({
      total_skus: items.length,
      summary: {
        total_amount,
        total_qty,
        avg_turnover,
        slow_year_amount,
        slow_half_amount,
        slow_half_rate,
      },
      zxkc_provision,
      zxkc_defect,
      top5_slow,
    });
  } catch (err) {
    res.status(500).json({ error: err.message, total_skus: 0 });
  }
});

app.get('/api/config/category', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT category, parent, person, platform_commission, tax_rate, damage_rate FROM category_config ORDER BY category');
    res.json({ categories: rows });
  } catch (err) {
    // Table might not exist yet
    try { await pool.query('CREATE TABLE IF NOT EXISTS category_config (id INT AUTO_INCREMENT PRIMARY KEY, category VARCHAR(100) NOT NULL UNIQUE, parent VARCHAR(100) DEFAULT \'\', person VARCHAR(50) DEFAULT \'\', platform_commission VARCHAR(20) DEFAULT \'\', tax_rate VARCHAR(20) DEFAULT \'\', damage_rate VARCHAR(20) DEFAULT \'\')'); } catch(e2) {}
    res.json({ categories: [] });
  }
});

app.post('/api/config/category', async (req, res) => {
  try {
    const cats = req.body.categories || [];
    // Ensure table exists
    await pool.query('CREATE TABLE IF NOT EXISTS category_config (id INT AUTO_INCREMENT PRIMARY KEY, category VARCHAR(100) NOT NULL UNIQUE, parent VARCHAR(100) DEFAULT \'\', person VARCHAR(50) DEFAULT \'\', platform_commission VARCHAR(20) DEFAULT \'\', tax_rate VARCHAR(20) DEFAULT \'\', damage_rate VARCHAR(20) DEFAULT \'\')');
    // Replace all data
    await pool.query('DELETE FROM category_config');
    for (const c of cats) {
      await pool.query('INSERT INTO category_config (category, parent, person, platform_commission, tax_rate, damage_rate) VALUES (?, ?, ?, ?, ?, ?)',
        [c.name || c.category, c.parent || '', c.person || '', c.platform_commission || '', c.tax_rate || '', c.damage_rate || '']);
    }
    res.json({ ok: true, count: cats.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// Alipay summary — parse stored alipay bill and return per-category totals
const EXCLUDED_CATEGORIES = ['新风', '官方物流送货上门服务费']; // categories to exclude from mgmt fee
app.get('/api/alipay-summary', async (req, res) => {
  try {
    const period = req.query.period || '';
    const category = req.query.category || '';
    
    // Extract month from period like "2026年5月" → "5月", or accept bare "5月"
    let monthPeriod = period.replace(/^\d{4}年/, '');
    
    // Find the latest alipay upload from MySQL
    const conn = await pool.getConnection();
    try {
      // Try to find raw_data matching the period first, then fall back to any alipay upload
      let rows;
      [rows] = await conn.query(
        'SELECT raw_data FROM excel_uploads WHERE file_type = ? AND period LIKE ? ORDER BY id DESC LIMIT 1',
        ['alip', '%' + monthPeriod + '%']
      );
      if (!rows || rows.length === 0) {
        [rows] = await conn.query(
          'SELECT raw_data FROM excel_uploads WHERE file_type = ? ORDER BY id DESC LIMIT 1',
          ['alip']
        );
      }
      if (!rows || rows.length === 0) {
        return res.json({ hasData: false, total: 0, reason: 'no_alipay_data' });
      }
      
      const buf = Buffer.from(rows[0].raw_data, 'base64');
      const wb = xlsx.read(buf);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const data = xlsx.utils.sheet_to_json(ws, { header: 1 });
      
      if (category) {
        // Check if category should be excluded
        if (EXCLUDED_CATEGORIES.includes(category)) {
          return res.json({ hasData: false, total: 0, category: category, reason: 'excluded' });
        }
        // Find matching row for this period + category
        for (let i = 0; i < data.length; i++) {
          const row = data[i];
          const rowPeriod = String(row[0] || '').trim();
          const rowCat = String(row[1] || '').trim();
          if (rowPeriod === monthPeriod && rowCat === category) {
            const total = parseFloat(row[30]) || 0;
            return res.json({ hasData: true, total: total, category: category });
          }
        }
        return res.json({ hasData: false, total: 0, category: category, reason: 'not_found' });
      } else {
        // Sum all categories for this period, excluding EXCLUDED_CATEGORIES
        let sum = 0;
        let count = 0;
        let details = [];
        for (let i = 0; i < data.length; i++) {
          const row = data[i];
          const rowPeriod = String(row[0] || '').trim();
          const rowCat = String(row[1] || '').trim();
          if (rowPeriod === monthPeriod && rowCat && rowCat !== '汇总' && !EXCLUDED_CATEGORIES.includes(rowCat)) {
            const total = parseFloat(row[30]) || 0;
            sum += total;
            count++;
            details.push({ category: rowCat, total: total });
          }
        }
        return res.json({ hasData: count > 0, total: sum, count: count, details: details });
      }
    } finally { conn.release(); }
  } catch (err) {
    console.error('Alipay summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Meeting Records API ──
app.get('/api/meetings', async (req, res) => {
  try {
    const [rows] = await pool.query(`CREATE TABLE IF NOT EXISTS meetings (
      id VARCHAR(100) PRIMARY KEY,
      date VARCHAR(20) NOT NULL DEFAULT '',
      recorder VARCHAR(100) NOT NULL DEFAULT '',
      attendees TEXT,
      notes TEXT,
      items JSON,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    const [records] = await pool.query('SELECT * FROM meetings ORDER BY date DESC, updated_at DESC');
    const result = records.map(r => ({
      id: r.id, date: r.date, recorder: r.recorder,
      attendees: r.attendees || '', notes: r.notes || '',
      items: typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || []),
      createdAt: r.created_at ? new Date(r.created_at).toLocaleString('zh-CN') : '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toLocaleString('zh-CN') : '',
    }));
    res.json(result);
  } catch (err) { console.error('GET /api/meetings:', err.message); res.json([]); }
});

app.post('/api/meetings', async (req, res) => {
  try {
    const { id, date, recorder, attendees, notes, items } = req.body;
    if (!id || !date) return res.status(400).json({ error: 'id and date required' });
    const itemsJson = JSON.stringify(items || []);
    const [existing] = await pool.query('SELECT id FROM meetings WHERE id = ?', [id]);
    if (existing.length > 0) {
      await pool.query('UPDATE meetings SET date=?, recorder=?, attendees=?, notes=?, items=? WHERE id=?',
        [date, recorder||'', attendees||'', notes||'', itemsJson, id]);
    } else {
      await pool.query('INSERT INTO meetings (id, date, recorder, attendees, notes, items) VALUES (?, ?, ?, ?, ?, ?)',
        [id, date, recorder||'', attendees||'', notes||'', itemsJson]);
    }
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/meetings/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM meetings WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.listen(PORT, '0.0.0.0', () => console.log('Dashboard server on http://0.0.0.0:' + PORT));
app.listen(ALT_PORT, '0.0.0.0', () => console.log('Dashboard server (alt) on http://0.0.0.0:' + ALT_PORT));
