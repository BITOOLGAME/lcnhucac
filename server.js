
'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_SESSIONS = 50;
const CACHE_MS = 7000;
const REFRESH_MS = 8000;
const DATA_FILE = path.join(__dirname, 'preds-lc79.json');

const TABLES = {
  hu: {
    label: 'LC79 Hũ',
    api: 'https://wtx.tele68.com/v1/tx/sessions'
  },
  md5: {
    label: 'LC79 MD5',
    api: 'https://wtxmd52.tele68.com/v1/txmd5/sessions'
  }
};

app.use(express.json({ limit: '30kb' }));
app.use(express.static(__dirname, { maxAge: '1h' }));

function analyzeLC79(phien, hist = []) {
  const valid = hist
    .map(item => item.result ?? item.ketqua ?? item.ket_qua)
    .filter(value => value === 'Tài' || value === 'Xỉu');

  const opposite = value => value === 'Tài' ? 'Xỉu' : 'Tài';
  const score = { 'Tài': 0, 'Xỉu': 0 };
  const signals = [];

  const add = (side, points, name) => {
    if (!Number.isFinite(points) || points <= 0) return;
    score[side] += points;
    signals.push({
      name,
      side,
      points: Number(points.toFixed(3))
    });
  };

  if (!valid.length) {
    const prediction = Number(phien) % 2 === 0 ? 'Tài' : 'Xỉu';
    return {
      prediction,
      score: 0,
      confidence: 'Thấp',
      agreement: 0,
      signals: [{ name: 'Chưa có lịch sử hợp lệ', side: prediction, points: 0 }]
    };
  }

  for (const window of [
    { size: 6, weight: 0.30 },
    { size: 12, weight: 0.25 },
    { size: 30, weight: 0.15 }
  ]) {
    const sample = valid.slice(0, window.size);
    let tai = 0, xiu = 0, total = 0;

    sample.forEach((result, index) => {
      const w = sample.length - index;
      total += w;
      if (result === 'Tài') tai += w;
      else xiu += w;
    });

    if (!total) continue;
    const diff = (tai - xiu) / total;

    if (Math.abs(diff) > 0.03) {
      add(
        diff > 0 ? 'Tài' : 'Xỉu',
        Math.abs(diff) * window.weight * 10,
        `Tần suất ${window.size} phiên`
      );
    }
  }

  const last = valid[0];
  let streak = 1;

  while (streak < valid.length && valid[streak] === last) {
    streak++;
  }

  if (streak >= 2) {
    add(last, Math.min(streak, 5) * 0.22, `Chuỗi hiện tại ${streak} phiên`);
  }

  let continuation = 0;
  let reversal = 0;

  for (let i = 1; i < valid.length; i++) {
    if (valid[i] !== last) continue;

    const w = 1 / Math.sqrt(i);
    if (valid[i - 1] === last) continuation += w;
    else reversal += w;
  }

  const transitionTotal = continuation + reversal;

  if (transitionTotal > 0) {
    const rate = (continuation + 1) / (transitionTotal + 2);
    const side = rate >= 0.5 ? last : opposite(last);
    const strength = Math.abs(rate - 0.5) * 2;

    if (strength > 0.05) {
      add(side, strength * 0.9, 'Xu hướng chuyển tiếp');
    }
  }

  for (let length = 3; length <= 6; length++) {
    if (valid.length <= length + 1) continue;

    const pattern = valid.slice(0, length).join('|');
    let same = 0;
    let switched = 0;
    let matches = 0;

    for (let start = 1; start + length < valid.length; start++) {
      if (valid.slice(start, start + length).join('|') !== pattern) continue;

      const following = valid[start - 1];
      if (!following) continue;

      matches++;
      const w = 1 / Math.sqrt(start);

      if (following === last) same += w;
      else switched += w;
    }

    const total = same + switched;

    if (matches >= 2 && total > 0) {
      const rate = (same + 1) / (total + 2);
      const side = rate >= 0.5 ? last : opposite(last);

      add(
        side,
        Math.abs(rate - 0.5) * 2 * 0.65,
        `Mẫu ${length} phiên (${matches} lần khớp)`
      );
    }
  }

  const diff = score['Tài'] - score['Xỉu'];
  const prediction = diff >= 0 ? 'Tài' : 'Xỉu';
  const total = score['Tài'] + score['Xỉu'];
  const agreement = total > 0 ? Math.abs(diff) / total : 0;

  const confidence = agreement >= 0.45
    ? 'Cao'
    : agreement >= 0.20
      ? 'Trung bình'
      : 'Thấp';

  return {
    prediction,
    score: Number(Math.abs(diff).toFixed(3)),
    confidence,
    agreement: Number(agreement.toFixed(3)),
    signals
  };
}

function normalizeSessions(raw) {
  const source = Array.isArray(raw) ? raw
    : Array.isArray(raw?.list) ? raw.list
    : Array.isArray(raw?.data) ? raw.data
    : Array.isArray(raw?.sessions) ? raw.sessions
    : Array.isArray(raw?.result) ? raw.result
    : [];

  const map = new Map();

  for (const item of source) {
    const phien = Number(
      item.id ?? item.phien ?? item.session ?? item.round ?? item.issue
    );

    const rawResult = String(
      item.resultTruyenThong ??
      item.ket_qua ??
      item.ketqua ??
      item.result ??
      item.outcome ??
      ''
    ).trim().toLowerCase();

    if (!Number.isFinite(phien) || phien <= 0) continue;

    let result = null;

    if (['tai', 'tài'].includes(rawResult)) result = 'Tài';
    if (['xiu', 'xỉu'].includes(rawResult)) result = 'Xỉu';

    if (!result) continue;

    if (!map.has(phien)) {
      map.set(phien, {
        phien,
        result,
        time: item.updatedAt ?? item.createdAt ??
          item.thoi_gian ?? item.time ?? item.timestamp ?? ''
      });
    }
  }

  return [...map.values()].sort((a, b) => b.phien - a.phien);
}

function formatTime(value) {
  if (!value) return '—';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);

  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit'
  }).format(date);
}

function emptyTableStore() {
  return {
    predictions: {},
    reverse: {
      active: false,
      normalLosses: 0,
      reverseLosses: 0
    }
  };
}

let store = {
  hu: emptyTableStore(),
  md5: emptyTableStore()
};

try {
  if (fs.existsSync(DATA_FILE)) {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));

    for (const key of Object.keys(TABLES)) {
      if (saved?.[key]?.predictions) {
        store[key] = {
          predictions: saved[key].predictions || {},
          reverse: {
            ...emptyTableStore().reverse,
            ...(saved[key].reverse || {})
          }
        };
      }
    }

    if (saved?.predictions && !saved?.md5) {
      store.md5 = {
        predictions: saved.predictions || {},
        reverse: {
          ...emptyTableStore().reverse,
          ...(saved.reverse || {})
        }
      };
    }
  }
} catch (error) {
  console.error('Không đọc được preds-lc79.json:', error.message);
}

let saveTimer;

function saveStore() {
  clearTimeout(saveTimer);

  saveTimer = setTimeout(() => {
    const temp = `${DATA_FILE}.tmp`;

    try {
      fs.writeFileSync(temp, JSON.stringify(store, null, 2));
      fs.renameSync(temp, DATA_FILE);
    } catch (error) {
      console.error('Không lưu được dữ liệu dự đoán:', error.message);
    }
  }, 250);
}

const caches = {
  hu: { at: 0, data: null, inFlight: null },
  md5: { at: 0, data: null, inFlight: null }
};

async function fetchTableSessions(table) {
  const config = TABLES[table];
  const cache = caches[table];

  if (cache.data && Date.now() - cache.at < CACHE_MS) {
    return cache.data;
  }

  if (cache.inFlight) return cache.inFlight;

  cache.inFlight = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(config.api, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          accept: 'application/json, text/plain, */*',
          'user-agent': 'Mozilla/5.0 NOVA-VN-LC79/3.0'
        }
      });

      if (!response.ok) {
        throw new Error(`${config.label} API trả về HTTP ${response.status}`);
      }

      const raw = await response.json();
      const sessions = normalizeSessions(raw);

      if (!sessions.length) {
        throw new Error(`${config.label} API không có phiên hợp lệ hoặc cấu trúc dữ liệu đã thay đổi`);
      }

      cache.at = Date.now();
      cache.data = sessions;
      return sessions;
    } finally {
      clearTimeout(timeout);
      cache.inFlight = null;
    }
  })();

  return cache.inFlight;
}

function settlePredictions(table, history) {
  const state = store[table];
  let changed = false;

  for (const item of [...history].reverse()) {
    const entry = state.predictions[item.phien];

    if (!entry || typeof entry !== 'object' || entry.evaluated) continue;

    const won = entry.prediction === item.result;

    entry.evaluated = true;
    entry.result = item.result;
    entry.won = won;
    entry.evaluatedAt = new Date().toISOString();

    if (entry.isReverse) {
      state.reverse.reverseLosses = won
        ? 0
        : (state.reverse.reverseLosses || 0) + 1;

      if (state.reverse.reverseLosses >= 2) {
        state.reverse.active = false;
        state.reverse.normalLosses = 0;
        state.reverse.reverseLosses = 0;
        console.log(`[${table}] Tự tắt đảo sau 2 lần thua liên tiếp.`);
      }
    } else {
      state.reverse.normalLosses = won
        ? 0
        : (state.reverse.normalLosses || 0) + 1;

      if (state.reverse.normalLosses >= 2) {
        state.reverse.active = true;
        state.reverse.normalLosses = 0;
        state.reverse.reverseLosses = 0;
        console.log(`[${table}] Tự bật đảo sau 2 lần thua liên tiếp.`);
      }
    }

    changed = true;
  }

  if (changed) saveStore();
}

async function getDashboard(table) {
  if (!TABLES[table]) throw new Error('Bàn không hợp lệ');

  const history = await fetchTableSessions(table);
  const state = store[table];

  settlePredictions(table, history);

  const latest = history[0];
  const nextSession = latest.phien + 1;

  if (!state.predictions[nextSession]) {
    const analysis = analyzeLC79(nextSession, history);
    const isReverse = !!state.reverse.active;

    const prediction = isReverse
      ? (analysis.prediction === 'Tài' ? 'Xỉu' : 'Tài')
      : analysis.prediction;

    state.predictions[nextSession] = {
      prediction,
      basePrediction: analysis.prediction,
      isReverse,
      evaluated: false,
      analysis: {
        score: analysis.score,
        confidence: analysis.confidence,
        agreement: analysis.agreement,
        signals: analysis.signals
      },
      createdAt: new Date().toISOString()
    };

    saveStore();
  }

  const nextEntry = state.predictions[nextSession];

  const rows = [{
    game: TABLES[table].label,
    phien: nextSession,
    time: 'Phiên kế tiếp',
    prediction: nextEntry.prediction,
    result: null,
    verify: null,
    isCorrect: null,
    isNext: true,
    isReverse: !!nextEntry.isReverse
  }];

  const predictedHistory = history.filter(item => {
    const entry = state.predictions[item.phien];
    return !!(entry && (typeof entry === 'string' || entry.prediction));
  }).slice(0, MAX_SESSIONS);

  for (const item of predictedHistory) {
    const entry = state.predictions[item.phien];
    const prediction = typeof entry === 'object'
      ? entry.prediction
      : entry;

    const correct = prediction === item.result;

    rows.push({
      game: TABLES[table].label,
      phien: item.phien,
      time: formatTime(item.time),
      prediction,
      result: item.result,
      verify: correct ? 'Đúng' : 'Sai',
      isCorrect: correct,
      isNext: false,
      isReverse: !!(entry && entry.isReverse)
    });
  }

  const verified = rows.filter(row =>
    !row.isNext && row.isCorrect !== null
  );

  return {
    game: TABLES[table].label,
    table,
    rows,
    stats: {
      total: history.length,
      pending: 1,
      wins: verified.filter(row => row.isCorrect).length,
      losses: verified.filter(row => !row.isCorrect).length
    },
    reverseMode: {
      active: !!state.reverse.active,
      lossesInReverse: state.reverse.reverseLosses || 0,
      lossesBeforeReverse: state.reverse.normalLosses || 0
    },
    latestSession: latest.phien,
    analysis: nextEntry.analysis || null,
    updatedAt: new Date().toISOString()
  };
}

app.get('/api/data', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getDashboard('md5'));
  } catch (error) {
    console.error('[MD5]', error.message);
    res.status(502).json({
      error: 'Không lấy được dữ liệu LC79 MD5',
      detail: error.message
    });
  }
});

app.get('/api/hu/data', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getDashboard('hu'));
  } catch (error) {
    console.error('[HŨ]', error.message);
    res.status(502).json({
      error: 'Không lấy được dữ liệu LC79 Hũ',
      detail: error.message
    });
  }
});

app.get('/api/:table/data', async (req, res) => {
  const table = req.params.table;

  if (!TABLES[table]) {
    return res.status(404).json({ error: 'Không tìm thấy bàn' });
  }

  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getDashboard(table));
  } catch (error) {
    console.error(`[${table}]`, error.message);
    res.status(502).json({
      error: `Không lấy được dữ liệu ${TABLES[table].label}`,
      detail: error.message
    });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'LC79',
    tables: {
      hu: { endpoint: TABLES.hu.api, configured: true },
      md5: { endpoint: TABLES.md5.api, configured: true }
    },
    updatedAt: new Date().toISOString()
  });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, game: 'LC79', tables: ['HU', 'MD5'] });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

let refreshBusy = { hu: false, md5: false };

async function backgroundRefresh(table) {
  if (refreshBusy[table]) return;

  refreshBusy[table] = true;

  try {
    await getDashboard(table);
  } catch (error) {
    console.error(`Tự cập nhật ${TABLES[table].label} lỗi:`, error.message);
  } finally {
    refreshBusy[table] = false;
  }
}

for (const table of Object.keys(TABLES)) {
  backgroundRefresh(table);
  setInterval(() => backgroundRefresh(table), REFRESH_MS);
}

app.listen(PORT, () => {
  console.log(`NOVA VN PRO LC79 đang chạy tại cổng ${PORT}`);
  console.log('HŨ:', TABLES.hu.api);
  console.log('MD5:', TABLES.md5.api);
});
