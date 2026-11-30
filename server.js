const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const API_URL = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';
const PREDS_FILE = path.join(__dirname, 'preds-lc79.json');
const MAX_SESSIONS = 50;
const CACHE_MS = 7000;

app.use(express.json({ limit: '30kb' }));
app.use(express.static(__dirname, { maxAge: '1h' }));

function predictLC79(phien, hist) {
  if (!hist || hist.length < 3) return ((phien * 7) % 3 === 0) ? 'Tài' : 'Xỉu';
  const arr = hist.slice(0, 6).map(d => d.result === 'Tài' ? 1 : 0);
  const sum = arr.reduce((a, b) => a + b, 0);
  if (sum >= 4) return 'Xỉu';
  if (sum <= 2) return 'Tài';
  return (phien % 2 === 0) ? 'Tài' : 'Xỉu';
}

function normalizeLC79(raw) {
  const source = Array.isArray(raw) ? raw
    : Array.isArray(raw?.list) ? raw.list
    : Array.isArray(raw?.data) ? raw.data
    : Array.isArray(raw?.sessions) ? raw.sessions : [];
  const out = [];
  for (const item of source) {
    const phien = Number(item.id ?? item.phien ?? item.session ?? item.round);
    const value = String(item.resultTruyenThong ?? item.ket_qua ?? item.result ?? '').trim().toLowerCase();
    if (!Number.isFinite(phien) || !phien) continue;
    let result;
    if (value === 'tai' || value === 'tài') result = 'Tài';
    else if (value === 'xiu' || value === 'xỉu') result = 'Xỉu';
    else continue;
    out.push({ phien, result, time: item.updatedAt || item.createdAt || item.thoi_gian || item.time || '' });
  }
  const unique = new Map();
  for (const item of out) unique.set(item.phien, item);
  return [...unique.values()].sort((a, b) => b.phien - a.phien);
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    day: '2-digit', month: '2-digit'
  }).format(date);
}

// Mỗi phiên lưu dự đoán + trạng thái đảo tại thời điểm dự đoán.
// Chỉ chấm kết quả các phiên có dự đoán được hệ thống tạo ra.
let store = { predictions: {}, reverse: { active: false, normalLosses: 0, reverseLosses: 0 } };
try {
  if (fs.existsSync(PREDS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(PREDS_FILE, 'utf8'));
    if (saved && saved.predictions) {
      store.predictions = saved.predictions || {};
      store.reverse = { ...store.reverse, ...(saved.reverse || {}) };
    } else if (saved && typeof saved === 'object') {
      // Tương thích dữ liệu cũ: các chuỗi dự đoán trước đây vẫn được hiển thị,
      // nhưng không được dùng để kích hoạt chế độ đảo nếu chưa có metadata.
      for (const [session, prediction] of Object.entries(saved)) {
        if (typeof prediction === 'string') {
          store.predictions[session] = { prediction, isReverse: false, evaluated: false };
        }
      }
    }
  }
} catch (error) {
  console.error('Không đọc được dữ liệu dự đoán:', error.message);
}
let saveTimer;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(PREDS_FILE, JSON.stringify(store, null, 2)); }
    catch (error) { console.error('Không lưu được dữ liệu:', error.message); }
  }, 300);
}

let cache = { at: 0, data: null };
async function fetchSessions() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(API_URL, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'NOVA-LC79/2.1' }
    });
    if (!response.ok) throw new Error(`LC79 API trả về HTTP ${response.status}`);
    const sessions = normalizeLC79(await response.json());
    if (!sessions.length) throw new Error('API LC79 không trả về danh sách phiên hợp lệ');
    cache = { at: Date.now(), data: sessions };
    return sessions;
  } finally { clearTimeout(timeout); }
}

function settlePredictions(history) {
  let changed = false;
  // Xử lý phiên cũ trước phiên mới để không đảo thứ tự các mốc thắng/thua.
  for (const item of [...history].reverse()) {
    const entry = store.predictions[item.phien];
    if (!entry || typeof entry !== 'object' || entry.evaluated) continue;
    const won = entry.prediction === item.result;
    entry.evaluated = true;
    entry.result = item.result;
    entry.won = won;
    if (entry.isReverse) {
      store.reverse.reverseLosses = won ? 0 : (store.reverse.reverseLosses || 0) + 1;
      if (store.reverse.reverseLosses >= 2) {
        store.reverse.active = false;
        store.reverse.normalLosses = 0;
        store.reverse.reverseLosses = 0;
      }
    } else {
      store.reverse.normalLosses = won ? 0 : (store.reverse.normalLosses || 0) + 1;
      if (store.reverse.normalLosses >= 2) {
        store.reverse.active = true;
        store.reverse.normalLosses = 0;
        store.reverse.reverseLosses = 0;
      }
    }
    changed = true;
  }
  if (changed) saveStore();
}

async function getDashboard() {
  const history = await fetchSessions();
  settlePredictions(history);

  const latest = history[0];
  const nextSession = latest.phien + 1;
  if (!store.predictions[nextSession]) {
    const base = predictLC79(nextSession, history);
    const isReverse = !!store.reverse.active;
    store.predictions[nextSession] = {
      prediction: isReverse ? (base === 'Tài' ? 'Xỉu' : 'Tài') : base,
      basePrediction: base,
      isReverse,
      evaluated: false
    };
    saveStore();
  }

  const nextEntry = store.predictions[nextSession];
  const rows = [{
    game: 'LC79 MD5', phien: nextSession, time: 'Phiên kế tiếp',
    prediction: nextEntry.prediction, result: null, verify: null,
    isCorrect: null, isNext: true, isReverse: !!nextEntry.isReverse
  }];

  // Chỉ hiển thị phiên đã có dự đoán được lưu.
  // Các phiên lịch sử chưa từng có dự đoán sẽ không xuất hiện dưới dạng dấu gạch.
  const predictedHistory = history
    .filter(item => {
      const entry = store.predictions[item.phien];
      return !!(entry && (typeof entry === 'string' || (typeof entry === 'object' && entry.prediction)));
    })
    .slice(0, MAX_SESSIONS);

  for (const item of predictedHistory) {
    const entry = store.predictions[item.phien];
    const prediction = typeof entry === 'object' ? entry.prediction : entry;
    const isCorrect = prediction === item.result;
    rows.push({
      game: 'LC79 MD5', phien: item.phien, time: formatTime(item.time),
      prediction, result: item.result,
      verify: isCorrect ? 'Đúng' : 'Sai',
      isCorrect, isNext: false, isReverse: !!(entry && entry.isReverse)
    });
  }

  const verified = rows.filter(row => !row.isNext && row.isCorrect !== null);
  return {
    game: 'LC79 MD5', rows,
    stats: {
      total: history.length, pending: 1,
      wins: verified.filter(row => row.isCorrect).length,
      losses: verified.filter(row => !row.isCorrect).length
    },
    reverseMode: {
      active: !!store.reverse.active,
      lossesInReverse: store.reverse.reverseLosses || 0,
      lossesBeforeReverse: store.reverse.normalLosses || 0
    },
    updatedAt: new Date().toISOString()
  };
}

app.get('/api/data', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getDashboard());
  } catch (error) {
    console.error('LC79 MD5 error:', error.message);
    res.status(502).json({ error: 'Không lấy được dữ liệu LC79 MD5', detail: error.message });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true, game: 'LC79', tables: ['HU', 'MD5'] }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
let backgroundRefreshBusy = false;
async function backgroundRefresh() {
  if (backgroundRefreshBusy) return;
  backgroundRefreshBusy = true;
  try {
    await getDashboard();
  } catch (error) {
    console.error('Tự động cập nhật LC79 MD5 thất bại:', error.message);
  } finally {
    backgroundRefreshBusy = false;
  }
}

// Backend tự đồng bộ ngay khi khởi động và tiếp tục chạy dù không có người mở giao diện.
backgroundRefresh();
setInterval(backgroundRefresh, 8000);

app.listen(PORT, () => console.log(`NOVA VN PRO · LC79 (HU placeholder + MD5) running on port ${PORT}`));
