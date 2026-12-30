'use strict';

/**
 * NOVA GAMING - single-file server
 * Run: npm install && npm start
 * UI, CSS, SVG and browser JS are embedded in this file.
 * HŨ and MD5 have separate upstream fetchers, parsers, predictors and histories.
 */
const express = require('express');
const axios = require('axios');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const POLL_MS = Math.max(5000, Number(process.env.POLL_MS || 10000));
const API = {
  hu: process.env.HU_API_URL || 'https://wtx.tele68.com/v1/tx/sessions',
  md5: process.env.MD5_API_URL || 'https://wtxmd52.tele68.com/v1/txmd5/sessions'
};

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

const state = {
  hu: { rows: [], updatedAt: null, error: null, prediction: null, history: [] },
  md5: { rows: [], updatedAt: null, error: null, prediction: null, history: [] }
};
const PATTERNS = [
  { name: '1-1', runs: [1, 1] }, { name: '1-2-1', runs: [1, 2, 1] },
  { name: '1-3-1', runs: [1, 3, 1] }, { name: '1-4-1', runs: [1, 4, 1] },
  { name: '2-2', runs: [2, 2] }, { name: '3-3', runs: [3, 3] },
  { name: '4-4', runs: [4, 4] }, { name: '3-2-1', runs: [3, 2, 1] },
  { name: '1-2-3', runs: [1, 2, 3] }
];

function unwrapRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of ['data', 'sessions', 'list', 'result', 'records']) {
    const value = payload[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const nested of ['data', 'sessions', 'list', 'records']) {
        if (Array.isArray(value[nested])) return value[nested];
      }
    }
  }
  return [];
}

function normalizeOutcome(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim().toUpperCase();
  if (['TAI', 'TÀI', 'BIG', 'OVER'].includes(s)) return 'TAI';
  if (['XIU', 'XỈU', 'SMALL', 'UNDER'].includes(s)) return 'XIU';
  return null;
}

function parseSession(row, index) {
  if (!row || typeof row !== 'object') return null;
  const direct = normalizeOutcome(row.resultTruyenThong ?? row.result ?? row.outcome ?? row.type);
  const dice = Array.isArray(row.dices) ? row.dices.map(Number) : [];
  const point = Number(row.point ?? (dice.length ? dice.reduce((a, b) => a + b, 0) : NaN));
  let outcome = direct;
  if (!outcome && Number.isFinite(point)) outcome = point >= 11 ? 'TAI' : 'XIU';
  if (!outcome) return null;
  return {
    id: String(row.id ?? row._id ?? row.sessionId ?? index),
    outcome,
    point: Number.isFinite(point) ? point : null,
    dices: dice.length ? dice : null,
    raw: row
  };
}

function getRunLengths(outcomes) {
  const runs = [];
  for (const value of outcomes) {
    const last = runs[runs.length - 1];
    if (last && last.side === value) last.length += 1;
    else runs.push({ side: value, length: 1 });
  }
  return runs;
}

function suffixMatches(actual, expected) {
  if (actual.length < expected.length) return false;
  const tail = actual.slice(-expected.length);
  return tail.every((n, i) => n === expected[i]);
}

function predict(outcomes, source) {
  const clean = outcomes.filter(Boolean);
  if (clean.length < 8) {
    return { side: 'RANDOM', pattern: 'CHƯA ĐỦ DỮ LIỆU', confidence: 50, reason: 'Cần tối thiểu 8 kết quả hợp lệ để phân tích nhịp cầu.', method: 'INSUFFICIENT' };
  }
  const runs = getRunLengths(clean).map(r => r.length);
  let matched = null;
  for (const p of PATTERNS) {
    if (suffixMatches(runs, p.runs)) { matched = p; break; }
  }
  if (matched) {
    // Simple descriptive heuristic: for alternating 1-1, expect a flip;
    // for equal blocks, expect a flip after the second completed block;
    // other templates use the last observed run direction as a tentative continuation.
    const last = clean[clean.length - 1];
    const first = matched.runs[0];
    const lastRun = runs[runs.length - 1];
    const side = (matched.name === '1-1' || (matched.runs.length === 2 && matched.runs[0] === matched.runs[1]))
      ? (last === 'TAI' ? 'XIU' : 'TAI')
      : (lastRun < first ? (last === 'TAI' ? 'XIU' : 'TAI') : last);
    const confidence = Math.min(64, 52 + matched.runs.length * 2 + Math.min(4, clean.length / 40));
    return { side, pattern: matched.name, confidence: Number(confidence.toFixed(1)), reason: `Chuỗi độ dài nhịp gần nhất khớp mẫu ${matched.name}; đây chỉ là tín hiệu thống kê đơn giản.`, method: 'PATTERN' };
  }
  const recent = clean.slice(-12);
  const tai = recent.filter(x => x === 'TAI').length;
  const xiu = recent.length - tai;
  // No recognized pattern: explicitly use a low-confidence random fallback.
  const side = crypto.randomInt(0, 2) === 0 ? 'TAI' : 'XIU';
  return { side: 'RANDOM', pattern: 'KHÔNG RÕ CẦU', confidence: 50, reason: `Không khớp 9 mẫu đã cấu hình. 12 phiên gần nhất: Tài ${tai}, Xỉu ${xiu}. Kết quả hiển thị là ngẫu nhiên, không phải dự đoán có lợi thế.`, method: 'RANDOM' };
}

function updatePrediction(key) {
  const bucket = state[key];
  const outcomes = bucket.rows.map(r => r.outcome).reverse();
  const next = predict(outcomes, key);
  next.createdAt = new Date().toISOString();
  next.lastSessionId = bucket.rows[0]?.id ?? null;
  bucket.prediction = next;
  bucket.history.unshift({ ...next, id: `${Date.now()}-${key}` });
  bucket.history = bucket.history.slice(0, 100);
}

async function fetchTable(key) {
  try {
    const response = await axios.get(API[key], {
      timeout: 12000,
      headers: { Accept: 'application/json', 'User-Agent': 'NOVA-GAMING/1.0' },
      maxContentLength: 5 * 1024 * 1024
    });
    const parsed = unwrapRows(response.data).map(parseSession).filter(Boolean);
    if (!parsed.length) throw new Error('API phản hồi nhưng không tìm thấy danh sách phiên hợp lệ.');
    // Keep API order as returned; most session APIs put newest first.
    state[key].rows = parsed.slice(0, 200);
    state[key].updatedAt = new Date().toISOString();
    state[key].error = null;
    updatePrediction(key);
  } catch (error) {
    state[key].error = error.response
      ? `API trả mã HTTP ${error.response.status}`
      : (error.code === 'ECONNABORTED' ? 'API quá thời gian phản hồi.' : error.message);
    console.error(`[${key.toUpperCase()}]`, state[key].error);
  }
}

async function refreshAll() {
  await Promise.all([fetchTable('hu'), fetchTable('md5')]);
}

function publicState(key) {
  const bucket = state[key];
  return {
    table: key,
    updatedAt: bucket.updatedAt,
    error: bucket.error,
    total: bucket.rows.length,
    sessions: bucket.rows.slice(0, 50).map(({ id, outcome, point, dices }) => ({ id, outcome, point, dices })),
    prediction: bucket.prediction,
    history: bucket.history.slice(0, 20)
  };
}

app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'NOVA GAMING', uptime: process.uptime() }));
app.get('/api/:table', (req, res) => {
  const key = req.params.table;
  if (!['hu', 'md5'].includes(key)) return res.status(404).json({ error: 'Bàn không tồn tại.' });
  res.json(publicState(key));
});
app.post('/api/:table/refresh', async (req, res) => {
  const key = req.params.table;
  if (!['hu', 'md5'].includes(key)) return res.status(404).json({ error: 'Bàn không tồn tại.' });
  await fetchTable(key);
  res.json(publicState(key));
});
app.get('/api/:table/history', (req, res) => {
  const key = req.params.table;
  if (!['hu', 'md5'].includes(key)) return res.status(404).json({ error: 'Bàn không tồn tại.' });
  res.json({ history: state[key].history });
});

const HTML = String.raw`<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#080b13"><title>NOVA GAMING</title>
<style>
:root{color-scheme:dark;--bg:#080b13;--panel:#101725;--line:#26364b;--cyan:#55d9ff;--violet:#a78bfa;--muted:#8c9aaf;--text:#edf4ff;--green:#55d6a0;--red:#ff7185}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 50% -20%,#1b3150 0,transparent 48%),var(--bg);color:var(--text);font:15px/1.5 Inter,system-ui,-apple-system,sans-serif;min-height:100vh}.wrap{width:min(980px,100%);margin:auto;padding:22px 16px 48px}.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:24px}.brand{display:flex;align-items:center;gap:11px}.logo{width:42px;height:42px;border:1px solid #4c7895;border-radius:13px;display:grid;place-items:center;background:linear-gradient(145deg,#142d42,#111827);box-shadow:0 0 24px #36c9ff18}.brand b{font-size:18px;letter-spacing:2px}.brand small{display:block;color:var(--muted);font-size:10px;letter-spacing:2px}.status{font-size:11px;color:var(--green);border:1px solid #285b4c;border-radius:30px;padding:6px 10px}.hero{padding:26px 20px;border:1px solid #2b4962;border-radius:20px;background:linear-gradient(135deg,#142338dd,#0e1523ee);box-shadow:0 14px 45px #0005;position:relative;overflow:hidden}.hero:after{content:'';position:absolute;inset:0;pointer-events:none;border-radius:inherit;box-shadow:inset 0 0 0 1px #ffffff08,inset 0 0 30px #55d9ff08}.eyebrow{font-size:11px;color:var(--cyan);letter-spacing:2.5px;font-weight:700}.hero h1{font-size:clamp(25px,5vw,38px);margin:8px 0}.hero p{color:#aab8ca;margin:0;max-width:620px}.section-title{display:flex;align-items:center;justify-content:space-between;margin:26px 2px 12px}.section-title h2{font-size:14px;letter-spacing:1.5px;margin:0}.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.table-card{width:100%;text-align:left;color:inherit;padding:19px;border:1px solid #2a3d55;border-radius:17px;background:linear-gradient(145deg,#131e2e,#0e1420);cursor:pointer;transition:.2s;position:relative;overflow:hidden}.table-card:hover{transform:translateY(-3px);border-color:#59c9ed;box-shadow:0 12px 35px #35cfff16}.card-icon{width:45px;height:45px;display:grid;place-items:center;border:1px solid #34516b;border-radius:13px;color:var(--cyan);background:#15283a;margin-bottom:14px}.table-card.md5 .card-icon{color:var(--violet);border-color:#51436e;background:#211b35}.table-card strong{font-size:18px;display:block}.table-card small{color:var(--muted)}.arrow{position:absolute;right:17px;top:20px;color:#70849b}.view{display:none}.view.active{display:block}.back{display:inline-flex;align-items:center;gap:8px;background:#111b2a;color:#dceaff;border:1px solid #30445c;padding:10px 14px;border-radius:11px;cursor:pointer;margin:0 0 17px}.headrow{display:flex;align-items:center;justify-content:space-between;gap:10px}.headrow h2{margin:0;font-size:22px}.sub{color:var(--muted);font-size:12px}.refresh{border:1px solid #37617a;background:#12283a;color:var(--cyan);padding:9px 12px;border-radius:10px;cursor:pointer}.prediction{margin-top:16px;border:1px solid #31516b;border-radius:18px;background:linear-gradient(145deg,#14253a,#101725);padding:20px;box-shadow:0 10px 32px #0003}.pred-label{font-size:11px;color:var(--muted);letter-spacing:2px}.pred-main{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:10px 0}.side{font-size:clamp(27px,7vw,42px);font-weight:850;letter-spacing:1px}.side.tai{color:#ffbd70}.side.xiu{color:#66d6ff}.side.random{color:#b6a5d9}.confidence{font-size:22px;font-weight:750}.meta{display:flex;flex-wrap:wrap;gap:8px;margin:13px 0}.chip{border:1px solid #34465e;border-radius:8px;padding:5px 9px;color:#b8c7d9;font-size:11px}.reason{color:#aab8ca;font-size:13px;margin:8px 0 0}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:12px}.stat{padding:12px;border:1px solid #24354a;background:#0e1622;border-radius:12px}.stat small{display:block;color:var(--muted);font-size:10px}.stat b{font-size:18px}.panel{margin-top:15px;padding:16px;border:1px solid #25364b;background:#0d1420;border-radius:15px}.panel h3{font-size:13px;margin:0 0 12px;letter-spacing:1px}.sequence{display:flex;flex-wrap:wrap;gap:6px}.ball{min-width:34px;padding:6px 8px;text-align:center;border-radius:8px;font-size:11px;font-weight:750}.ball.tai{background:#49301e;color:#ffc58c;border:1px solid #80512e}.ball.xiu{background:#173b4e;color:#8ce3ff;border:1px solid #2c6d89}.history{display:grid;gap:7px}.history-row{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:9px 10px;border-radius:9px;background:#111b29;font-size:12px}.muted{color:var(--muted)}.error{color:#ff9aaa;font-size:12px;margin-top:10px}.empty{color:var(--muted);font-size:13px;padding:14px 0}.foot{text-align:center;color:#627188;font-size:10px;margin-top:28px;letter-spacing:1px}.modal{position:fixed;inset:0;background:#02050bd9;display:none;align-items:center;justify-content:center;padding:18px;z-index:5}.modal.open{display:flex}.modal-box{width:min(440px,100%);border:1px solid #3b5874;border-radius:20px;background:#101a29;padding:21px;box-shadow:0 20px 80px #000a}.modal-box h2{margin:0 0 5px}.modal-box p{margin:0 0 16px;color:var(--muted);font-size:13px}.modal-options{display:grid;grid-template-columns:1fr 1fr;gap:10px}.modal-options button{padding:16px 10px;border:1px solid #304a65;border-radius:13px;background:#142235;color:var(--text);cursor:pointer}.modal-options button:hover{border-color:var(--cyan)}@media(max-width:560px){.wrap{padding:16px 12px 36px}.hero{padding:22px 16px}.cards{gap:10px}.table-card{padding:14px}.table-card strong{font-size:15px}.table-card small{font-size:11px}.stats{gap:6px}.stat{padding:9px}.stat b{font-size:15px}}
</style></head><body><main class="wrap">
<header class="top"><div class="brand"><div class="logo"><svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 2.8 20 7v10l-8 4.2L4 17V7l8-4.2Z"/><path d="m8 12 2.5 2.5L16.5 8"/></svg></div><div><b>NOVA GAMING</b><small>SMART TABLE CENTER</small></div></div><span class="status">● SYSTEM ONLINE</span></header>
<section id="home" class="view active"><div class="hero"><div class="eyebrow">WELCOME TO NOVA</div><h1>Trung tâm dự đoán</h1><p>Chọn bàn để xem dữ liệu phiên, phân tích mẫu cầu và lịch sử đánh giá. Hai bàn hoạt động độc lập.</p></div><div class="section-title"><h2>CHỌN BÀN</h2><span class="sub">2 TABLES AVAILABLE</span></div><div class="cards"><button class="table-card" onclick="openTable('hu')"><span class="arrow">↗</span><div class="card-icon"><svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z"/><path d="M4.5 7.7 12 12l7.5-4.3M12 12v8.5"/></svg></div><strong>BÀN HŨ</strong><small>Dữ liệu Hũ · Engine riêng biệt</small></button><button class="table-card md5" onclick="openTable('md5')"><span class="arrow">↗</span><div class="card-icon"><svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3 19 6v5c0 4.7-2.8 8-7 10-4.2-2-7-5.3-7-10V6l7-3Z"/><circle cx="12" cy="11" r="2.3"/><path d="M12 13.5v2"/></svg></div><strong>BÀN MD5</strong><small>Dữ liệu MD5 · Engine riêng biệt</small></button></div></section>
<section id="table" class="view"><button class="back" onclick="goHome()"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 18-6-6 6-6M9 12h12"/></svg> Quay lại</button><div class="headrow"><div><h2 id="tableTitle">BÀN HŨ</h2><div class="sub" id="tableSub">Đang tải dữ liệu...</div></div><button class="refresh" onclick="refreshCurrent()">↻ Làm mới</button></div><div id="prediction" class="prediction"><div class="pred-label">PHÂN TÍCH PHIÊN TIẾP THEO</div><div class="empty">Đang kết nối API...</div></div><div class="stats"><div class="stat"><small>TỔNG PHIÊN TẢI</small><b id="total">—</b></div><div class="stat"><small>PHIÊN GẦN NHẤT</small><b id="latest">—</b></div><div class="stat"><small>CẬP NHẬT</small><b id="updated">—</b></div></div><div class="panel"><h3>CHUỖI KẾT QUẢ GẦN ĐÂY</h3><div id="sequence" class="sequence"><span class="empty">Chưa có dữ liệu.</span></div></div><div class="panel"><h3>LỊCH SỬ PHÂN TÍCH</h3><div id="history" class="history"><span class="empty">Chưa có lịch sử.</span></div></div><div id="error" class="error"></div></section>
<div class="foot">NOVA GAMING · DATA-DRIVEN PATTERN VIEW · FOR REFERENCE ONLY</div></main>
<div id="modal" class="modal" onclick="if(event.target===this)closeModal()"><div class="modal-box"><h2>Chọn bàn chơi</h2><p>Chọn hệ thống dữ liệu muốn truy cập.</p><div class="modal-options"><button onclick="openTable('hu');closeModal()">⬡ &nbsp; BÀN HŨ</button><button onclick="openTable('md5');closeModal()">◈ &nbsp; BÀN MD5</button></div></div></div>
<script>
let current='hu', timer=null, busy=false;
const $=id=>document.getElementById(id);
function closeModal(){$('modal').classList.remove('open')}
function openTable(key){current=key;$('home').classList.remove('active');$('table').classList.add('active');$('tableTitle').textContent=key==='hu'?'BÀN HŨ':'BÀN MD5';$('tableSub').textContent=key==='hu'?'Nguồn dữ liệu Hũ độc lập':'Nguồn dữ liệu MD5 độc lập';loadTable();if(timer)clearInterval(timer);timer=setInterval(()=>loadTable(),10000)}
function goHome(){if(timer)clearInterval(timer);timer=null;$('table').classList.remove('active');$('home').classList.add('active')}
async function loadTable(){if(busy)return;busy=true;try{const r=await fetch('/api/'+current);const d=await r.json();render(d)}catch(e){$('error').textContent='Không thể kết nối máy chủ.'}finally{busy=false}}
async function refreshCurrent(){try{$('error').textContent='Đang cập nhật...';const r=await fetch('/api/'+current+'/refresh',{method:'POST'});render(await r.json())}catch(e){$('error').textContent='Làm mới thất bại.'}}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function render(d){$('total').textContent=d.total??0;$('latest').textContent=d.sessions?.[0]?.id??'—';$('updated').textContent=d.updatedAt?new Date(d.updatedAt).toLocaleTimeString('vi-VN'):'—';$('error').textContent=d.error||'';const p=d.prediction;if(p){const side=p.side==='RANDOM'?'NGẪU NHIÊN':p.side==='TAI'?'TÀI':'XỈU';$('prediction').innerHTML='<div class="pred-label">PHÂN TÍCH PHIÊN TIẾP THEO</div><div class="pred-main"><div class="side '+(p.side==='TAI'?'tai':p.side==='XIU'?'xiu':'random')+'">'+side+'</div><div><div class="confidence">'+esc(p.confidence)+'%</div><div class="sub">Mức tham chiếu</div></div></div><div class="meta"><span class="chip">MẪU: '+esc(p.pattern)+'</span><span class="chip">ENGINE: '+esc(p.method)+'</span></div><p class="reason">'+esc(p.reason)+'</p>'}else{$('prediction').innerHTML='<div class="empty">Chưa có kết quả phân tích.</div>'}const sessions=d.sessions||[];$('sequence').innerHTML=sessions.length?sessions.slice(0,30).map(s=>'<span class="ball '+(s.outcome==='TAI'?'tai':'xiu')+'">'+(s.outcome==='TAI'?'TÀI':'XỈU')+'</span>').join(''):'<span class="empty">API chưa có dữ liệu phiên.</span>';const hist=d.history||[];$('history').innerHTML=hist.length?hist.slice(0,10).map(h=>'<div class="history-row"><span>'+esc(h.pattern)+' · '+esc(h.method)+'</span><b>'+esc(h.side==='RANDOM'?'NGẪU NHIÊN':h.side)+'</b><span class="muted">'+new Date(h.createdAt).toLocaleTimeString('vi-VN')+'</span></div>').join(''):'<span class="empty">Chưa có lịch sử phân tích.</span>'}
</script></body></html>`;

app.get('/', (_req, res) => res.type('html').send(HTML));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API endpoint không tồn tại.' });
  res.status(404).type('text').send('NOVA GAMING: page not found');
});

refreshAll().finally(() => {
  setInterval(refreshAll, POLL_MS);
  app.listen(PORT, '0.0.0.0', () => console.log(`NOVA GAMING running at http://localhost:${PORT}`));
});
