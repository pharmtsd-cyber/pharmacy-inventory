import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';

const UNIT_ORDER = ['BA', 'BF', 'BE', 'BG'];
const UNIT_SHORT_MAP = { BA: '門診(BA)', BF: '住院(BF)', BE: '急診(BE)', BG: '調配(BG)' };
const UNIT_LABEL_MAP = {
  BA: '門診藥局 (BA)',
  BF: '住院藥局 (BF)',
  BE: '急診藥局 (BE)',
  BG: '調配藥局 (BG)'
};

let parsedMasterRows = [];
let parsedSapDailyRows = [];
let parsedSapMonthlyRows = [];
let masterVersionsCache = [];
let dailySnapCache = [];
let monthlySnapCache = [];
let browseDetailModalInstance = null;
let snapDetailModalInstance = null;
let currentBrowseItems = [];
let currentBrowseMode = 'sap';

function normalizeExcelDate(v) {
  if (!v) return '';
  if (typeof v === 'number' && window.XLSX) {
    const d = window.XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  const s = String(v).trim().replace(/\//g, '-');
  const m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : s.substring(0, 10);
}

function calcDiffPctNum(diff, sap) {
  const d = Number(diff) || 0;
  const s = Number(sap) || 0;
  if (s === 0) return d === 0 ? 0 : (d > 0 ? 100 : -100);
  return Math.round((d / Math.abs(s)) * 10000) / 100;
}

function fmtSignedNum(val) {
  const n = Number(val) || 0;
  if (n > 0) return `<span class="text-danger fw-bold">+${n}</span>`;
  if (n < 0) return `<span class="text-success fw-bold">${n}</span>`;
  return `<span class="text-dark fw-bold">0</span>`;
}

function fmtSignedPct(diff, sap) {
  const pct = calcDiffPctNum(diff, sap);
  const label = `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
  if (pct > 0) return `<span class="text-danger fw-bold">${label}</span>`;
  if (pct < 0) return `<span class="text-success fw-bold">${label}</span>`;
  return `<span class="text-dark fw-bold">0.00%</span>`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, s => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[s]));
}

export function initDrugMgmtPortal() {
  switchView('view-drug-mgmt');
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const monthStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

  const dStartEl = document.getElementById('dm-daily-start-date');
  const dEndEl = document.getElementById('dm-daily-end-date');
  if (dStartEl && !dStartEl.value) dStartEl.value = todayStr;
  if (dEndEl && !dEndEl.value) dEndEl.value = todayStr;

  const mEl = document.getElementById('dm-monthly-month');
  if (mEl && !mEl.value) mEl.value = monthStr;

  const sapDailyDateEl = document.getElementById('dm-sap-daily-date');
  if (sapDailyDateEl && !sapDailyDateEl.value) sapDailyDateEl.value = todayStr;
  const sapMonthlyDateEl = document.getElementById('dm-sap-monthly-date');
  if (sapMonthlyDateEl && !sapMonthlyDateEl.value) sapMonthlyDateEl.value = todayStr;

  switchDrugMgmtTab('dm-tab-master');
}

export function switchDrugMgmtTab(tabId) {
  ['dm-tab-master', 'dm-tab-sap-daily', 'dm-tab-sap-monthly', 'dm-tab-daily-res', 'dm-tab-monthly-res'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('d-none', id !== tabId);
  });
  document.querySelectorAll('#dm-tabs .nav-link').forEach(btn => {
    const active = btn.getAttribute('data-target') === tabId;
    btn.classList.toggle('active', active);
    btn.classList.toggle('bg-academic', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('bg-white', !active);
    btn.classList.toggle('text-academic', !active);
  });

  if (tabId === 'dm-tab-master') {
    loadDrugMasterStats();
    loadDrugMasterVersions();
  } else if (tabId === 'dm-tab-sap-daily') {
    loadSapHistoryList('daily');
  } else if (tabId === 'dm-tab-sap-monthly') {
    loadSapHistoryList('monthly');
  } else if (tabId === 'dm-tab-daily-res') {
    loadDailySnapshots();
  } else if (tabId === 'dm-tab-monthly-res') {
    loadMonthlySnapshots();
  }
}

export function downloadExcelTemplate(type) {
  if (!window.XLSX) return alert('Excel 套件尚未載入完成');
  const wb = window.XLSX.utils.book_new();
  let rows = [], filename = 'template.xlsx', sheetName = 'Sheet1';
  if (type === 'master') {
    sheetName = '藥品主檔'; filename = '範本_藥品主檔更新.xlsx';
    rows = [['批價代碼', '藥品學名', '藥檔狀態'], ['BAMIN0', 'Amino Acid 7% 250ml/bot (Nephrosteril)', '0']];
  } else if (type === 'daily_sap') {
    sheetName = '導入每日SAP'; filename = '範本_每日SAP上傳.xlsx';
    rows = [['物料', '未限制'], ['POTAC01', 120]];
  } else if (type === 'monthly_sap') {
    sheetName = '導入月SAP'; filename = '範本_月SAP上傳.xlsx';
    rows = [['物料', '未限制'], ['PBAMIN0', 82]];
  }
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), sheetName);
  window.XLSX.writeFile(wb, filename);
}

export function loadDrugMasterStats() {
  fetchBackend('getDrugMasterStats').then(res => {
    if (res && res.success) {
      const el = document.getElementById('dm-master-stats');
      if (el) el.innerText = `目前資料庫藥品主檔筆數：${res.count} 筆（最後更新：${res.lastUpdated}）`;
    }
  }).catch(() => {});
}

export function loadDrugMasterVersions() {
  const tbody = document.getElementById('dm-master-versions-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="text-center py-3 text-muted">載入批次紀錄中...</td></tr>';

  fetchBackend('getDrugMasterVersions').then(res => {
    masterVersionsCache = (res && res.success && Array.isArray(res.data)) ? res.data : [];
    if (!masterVersionsCache.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="text-center py-3 text-muted">目前尚無藥品主檔批次紀錄</td></tr>';
      return;
    }
    tbody.innerHTML = masterVersionsCache.map(v => `
      <tr class="${v.is_latest ? '' : 'table-light text-muted'}">
        <td class="fw-bold">
          <span class="badge ${v.is_latest ? 'bg-success' : 'bg-secondary'}">v${v.version_no || 1} ${v.is_latest ? '(目前採用)' : '(歷史版本)'}</span>
        </td>
        <td class="text-center">${Number(v.item_count) || 0} 筆</td>
        <td class="text-center small">${Number(v.replaced_count) || 0} 筆</td>
        <td class="text-center small text-muted">${escapeHtml(v.created_at || '-')}</td>
        <td class="text-center">
          <button type="button" class="btn btn-sm btn-outline-primary py-0 fw-bold" onclick="browseDrugMasterVersion('${escapeHtml(v.version_id || '')}', ${Number(v.version_no) || 1})">
            <i class="bi bi-eye"></i> 瀏覽
          </button>
        </td>
      </tr>`).join('');
  }).catch(() => {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center py-3 text-danger">批次紀錄載入失敗</td></tr>';
  });
}

export async function browseDrugMasterVersion(versionId, versionNo) {
  const verObj = masterVersionsCache.find(v => v.version_id === versionId);
  let rows = Array.isArray(verObj?.fallback_rows) ? verObj.fallback_rows : [];

  if (!rows.length && versionId && versionId !== 'CURRENT_LIVE') {
    toggleLoader(true, `讀取藥品主檔 v${versionNo} 明細...`);
    try {
      const res = await fetchBackend('getDrugMasterSearchList');
      toggleLoader(false);
      if (res && res.success && Array.isArray(res.data)) rows = res.data;
    } catch (e) {
      toggleLoader(false);
    }
  }

  openBrowseModal({
    title: `藥品主檔批次瀏覽（v${versionNo}）`,
    mode: 'master',
    summary: {
      '版本編號': `v${versionNo} (${versionId || 'CURRENT'})`,
      '建立時間': verObj?.created_at || '-',
      '藥品總筆數': `${rows.length || verObj?.item_count || 0} 筆`,
      '特殊符號轉換數': `${verObj?.replaced_count || 0} 筆`
    },
    rows
  });
}

export function handleMasterFileSelect(event) {
  const file = event.target.files[0];
  parsedMasterRows = [];
  const preview = document.getElementById('dm-master-preview');
  const btn = document.getElementById('dm-master-upload-btn');
  if (!file) { preview.innerText = '尚未選擇檔案'; btn.disabled = true; return; }

  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const wb = window.XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
      const sheetName = wb.Sheets['藥品主檔'] ? '藥品主檔' : wb.SheetNames[0];
      const raw = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
      if (raw.length <= 1) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ Excel 中沒有資料列</span>`;
        btn.disabled = true;
        return;
      }

      const h = raw[0].map(x => String(x).trim());
      const pIdx = h.indexOf('批價代碼');
      const nIdx = h.indexOf('藥品學名');
      const sIdx = h.indexOf('藥檔狀態');
      if (pIdx === -1 || nIdx === -1) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ 欄位格式不符！必須包含「批價代碼」、「藥品學名」兩個欄位</span>`;
        btn.disabled = true;
        return;
      }

      const rows = [], errors = [];
      let replacedCount = 0;

      for (let i = 1; i < raw.length; i++) {
        const r = raw[i];
        const rawPriceCode = String(r[pIdx] ?? '').trim();
        const rawDrugName = String(r[nIdx] ?? '').trim();
        if (!rawPriceCode && !rawDrugName) continue;

        const rowErrs = [];
        const pCode = rawPriceCode.toUpperCase();
        if (!pCode) rowErrs.push('批價代碼為空');
        else if (pCode.startsWith('P')) rowErrs.push(`批價代碼「${rawPriceCode}」不可為 P 開頭`);
        if (!rawDrugName) rowErrs.push('藥品學名為空');

        if (rowErrs.length) {
          errors.push(`第 ${i + 1} 列：${rowErrs.join('；')}`);
        } else {
          let cleanedCode = pCode;
          if (cleanedCode.includes('*') || cleanedCode.includes('+')) {
            cleanedCode = cleanedCode.replace(/\*/g, '8').replace(/\+/g, '9');
            replacedCount++;
          }
          rows.push({
            price_code: pCode,
            inv_code: `P${cleanedCode}`,
            drug_name: rawDrugName,
            drug_status: sIdx > -1 && String(r[sIdx] ?? '').trim() !== '' ? String(r[sIdx]).trim() : '0'
          });
        }
      }

      if (errors.length) {
        preview.innerHTML = `<div class="text-danger fw-bold mb-1">❌ 檢核失敗，共發現 ${errors.length} 筆錯誤：</div><ul class="mb-0 ps-3 text-danger" style="max-height:180px;overflow-y:auto;">${errors.slice(0, 30).map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`;
        btn.disabled = true;
        return;
      }
      if (!rows.length) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ 檔案中無有效資料列</span>`;
        btn.disabled = true;
        return;
      }

      parsedMasterRows = rows;
      preview.innerHTML = `<div class="text-success fw-bold">✅ 格式驗證通過！共解析 ${rows.length} 筆藥品主檔（特殊符號轉換 ${replacedCount} 筆），可點擊重建</div>`;
      btn.disabled = false;
    } catch (err) {
      preview.innerHTML = `<span class="text-danger fw-bold">❌ 解析失敗：${escapeHtml(err.message)}</span>`;
      btn.disabled = true;
    }
  };
  reader.readAsArrayBuffer(file);
}

export function submitRebuildDrugMaster() {
  if (!parsedMasterRows.length || !confirm(`確定要「全刪全重建」藥品主檔（${parsedMasterRows.length} 筆）嗎？`)) return;
  toggleLoader(true, `正在全刪全重建 ${parsedMasterRows.length} 筆藥品主檔...`, true);
  fetchBackend('rebuildDrugMaster', { rows: JSON.stringify(parsedMasterRows) }).then(res => {
    toggleLoader(false, '', true);
    if (!res || !res.success) return alert('重建失敗：' + (res?.message || '未知錯誤'));
    showToast(`藥品主檔重建完成（v${res.versionNo || 1}），共 ${res.count} 筆`);
    parsedMasterRows = [];
    document.getElementById('dm-master-file').value = '';
    document.getElementById('dm-master-upload-btn').disabled = true;
    loadDrugMasterStats();
    loadDrugMasterVersions();
  }).catch(err => { toggleLoader(false, '', true); alert('重建異常：' + err.message); });
}

export function handleSapFileSelectV2(sapType, event) {
  const file = event.target.files[0];
  const preview = document.getElementById(`dm-sap-${sapType}-preview`);
  const btn = document.getElementById(`dm-sap-${sapType}-btn`);
  if (sapType === 'daily') parsedSapDailyRows = []; else parsedSapMonthlyRows = [];
  if (!file) { preview.innerText = '尚未選擇檔案'; btn.disabled = true; return; }

  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const wb = window.XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
      const raw = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
      if (raw.length <= 1) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ Excel 中沒有資料列</span>`;
        btn.disabled = true;
        return;
      }

      const h = raw[0].map(x => String(x).trim());
      const mIdx = h.indexOf('物料');
      let qIdx = h.indexOf('未限制');
      if (qIdx === -1) qIdx = h.indexOf('數量');
      if (mIdx === -1 || qIdx === -1) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ 欄位格式不符！必須包含「物料」與「未限制」（或「數量」）欄位</span>`;
        btn.disabled = true;
        return;
      }

      const rows = [], errors = [];
      for (let i = 1; i < raw.length; i++) {
        const r = raw[i];
        const rawCode = String(r[mIdx] ?? '').trim();
        const rawQty = String(r[qIdx] ?? '').trim();
        if (!rawCode && !rawQty) continue;

        const rowErrs = [];
        const normCode = rawCode.toUpperCase();
        if (!normCode) rowErrs.push('物料為空');
        else if (!normCode.startsWith('P')) rowErrs.push(`物料「${rawCode}」不是 P 開頭`);

        const cleanQtyStr = rawQty.replace(/,/g, '');
        if (!cleanQtyStr) rowErrs.push('未限制數量為空');
        else if (!/^-?\d+(\.\d+)?$/.test(cleanQtyStr)) rowErrs.push(`未限制數量「${rawQty}」不是有效數字`);

        if (rowErrs.length) errors.push(`第 ${i + 1} 列：${rowErrs.join('；')}`);
        else rows.push({ drug_code: normCode, drug_name: '', qty: parseFloat(cleanQtyStr), unit: '' });
      }

      if (errors.length) {
        preview.innerHTML = `<div class="text-danger fw-bold mb-1">❌ 檢核失敗，共發現 ${errors.length} 筆錯誤：</div><ul class="mb-0 ps-3 text-danger" style="max-height:180px;overflow-y:auto;">${errors.slice(0, 30).map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`;
        btn.disabled = true;
        return;
      }
      if (!rows.length) {
        preview.innerHTML = `<span class="text-danger fw-bold">❌ 檔案中無有效資料列</span>`;
        btn.disabled = true;
        return;
      }

      if (sapType === 'daily') parsedSapDailyRows = rows; else parsedSapMonthlyRows = rows;
      preview.innerHTML = `<div class="text-success fw-bold">✅ 格式驗證通過！共 ${rows.length} 筆有效資料，可點擊上傳</div>`;
      btn.disabled = false;
    } catch (err) {
      preview.innerHTML = `<span class="text-danger fw-bold">❌ 解析失敗：${escapeHtml(err.message)}</span>`;
      btn.disabled = true;
    }
  };
  reader.readAsArrayBuffer(file);
}

export function uploadSapWithConfirm(sapType) {
  const rows = sapType === 'daily' ? parsedSapDailyRows : parsedSapMonthlyRows;
  if (!rows.length) return;
  const sapDate = document.getElementById(`dm-sap-${sapType}-date`)?.value.trim() || '';
  if (!sapDate) return alert('請先選擇「歸屬 SAP 日期」');

  const unitSelect = document.getElementById(`dm-sap-${sapType}-unit`);
  const unitCode = unitSelect.value, unitLabel = unitSelect.options[unitSelect.selectedIndex].text;
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const crossDayWarn = sapDate !== todayStr ? `\n⚠️ 注意：您選擇的日期（${sapDate}）非今日（${todayStr}）！\n` : '';

  if (!confirm(`📋 最終確認：${crossDayWarn}\n• 單位：${unitLabel}\n• 歸屬 SAP 日期：${sapDate}\n• 筆數：${rows.length} 筆\n\n確定上傳並新增版本嗎？`)) return;

  toggleLoader(true, `正在上傳 ${rows.length} 筆 SAP...`, true);
  fetchBackend('importSapBatch', {
    unitCode,
    sapType,
    rows: JSON.stringify(rows.map(r => ({ ...r, sap_date: sapDate }))),
    replaceDate: true
  }).then(res => {
    toggleLoader(false, '', true);
    if (!res || !res.success) return alert('上傳失敗：' + (res?.message || '未知錯誤'));
    showToast(`已成功上傳 ${res.count} 筆至 ${unitLabel}（${sapDate}）`);
    if (sapType === 'daily') parsedSapDailyRows = []; else parsedSapMonthlyRows = [];
    document.getElementById(`dm-sap-${sapType}-file`).value = '';
    document.getElementById(`dm-sap-${sapType}-preview`).innerText = '尚未選擇檔案';
    document.getElementById(`dm-sap-${sapType}-btn`).disabled = true;
    loadSapHistoryList(sapType);
  }).catch(err => { toggleLoader(false, '', true); alert('上傳異常：' + err.message); });
}

export function loadSapHistoryList(sapType) {
  const unitCode = document.getElementById(`dm-sap-${sapType}-unit`)?.value || 'BF';
  const tbody = document.getElementById(`dm-sap-${sapType}-tbody`);
  if (!tbody) return;
  fetchBackend('getSapSummary', { unitCode, sapType }).then(res => {
    const list = res?.data || [];
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center py-3 text-muted">目前尚無上傳紀錄</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(r => `
      <tr class="${r.is_latest ? '' : 'table-light text-muted'}">
        <td class="fw-bold">${escapeHtml(r.sap_date)}</td>
        <td class="text-center">
          <span class="badge ${r.is_latest ? 'bg-success' : 'bg-secondary'}">v${r.version_no || 1} ${r.is_latest ? '(目前採用)' : '(歷史版本)'}</span>
        </td>
        <td class="text-center">${r.item_count} 筆</td>
        <td class="text-end">${Math.round((r.total_qty || 0) * 100) / 100}</td>
        <td class="text-center small text-muted">${escapeHtml(r.created_at || '-')}</td>
        <td class="text-center text-nowrap">
          <button type="button" class="btn btn-sm btn-outline-primary py-0 me-1 fw-bold" onclick="browseSapVersion('${sapType}', '${unitCode}', '${escapeHtml(r.sap_date)}', '${escapeHtml(r.version_id || '')}', ${Number(r.version_no) || 1})">
            <i class="bi bi-eye"></i> 瀏覽
          </button>
          <button type="button" class="btn btn-sm btn-outline-danger py-0 fw-bold" onclick="rollbackSapDate('${sapType}', '${escapeHtml(r.sap_date)}', '${escapeHtml(r.version_id || '')}')">刪除此版</button>
        </td>
      </tr>`).join('');
  });
}

export async function browseSapVersion(sapType, unitCode, sapDate, versionId, versionNo) {
  toggleLoader(true, '讀取 SAP 上傳版本明細...');
  try {
    const res = await fetchBackend('getSapVersionDetail', { unitCode, sapType, sapDate, versionId });
    toggleLoader(false);
    if (!res || !res.success) return alert('讀取明細失敗：' + (res?.message || '未知錯誤'));
    const rows = res.rows || [];
    const totalQty = rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
    openBrowseModal({
      title: `${sapType === 'monthly' ? '月 SAP' : '每日 SAP'} 版本瀏覽（${sapDate} · v${versionNo}）`,
      mode: 'sap',
      summary: {
        '單位': UNIT_LABEL_MAP[unitCode] || unitCode,
        'SAP 日期': sapDate,
        '版本': `v${versionNo}`,
        '品項數 / 總數量': `${rows.length} 筆 / ${Math.round(totalQty * 100) / 100}`,
        '建立時間': res.meta?.createdAt || '-'
      },
      rows
    });
  } catch (err) {
    toggleLoader(false);
    alert('讀取明細異常：' + err.message);
  }
}

function openBrowseModal({ title, mode, summary, rows }) {
  currentBrowseMode = mode;
  currentBrowseItems = rows || [];
  document.getElementById('dm-browse-modal-title').innerText = title;
  document.getElementById('dm-browse-search').value = '';
  document.getElementById('dm-browse-summary-box').innerHTML = Object.entries(summary || {}).map(([k, v]) => `
    <div class="col-6 col-md-4">
      <div class="border rounded p-2 bg-light h-100">
        <div class="small text-muted">${escapeHtml(k)}</div>
        <div class="fw-bold text-dark">${escapeHtml(v)}</div>
      </div>
    </div>`).join('');
  switchBrowseViewMode('summary');
  renderBrowseDetailTable();
  if (!browseDetailModalInstance) browseDetailModalInstance = new window.bootstrap.Modal(document.getElementById('dmBrowseDetailModal'));
  browseDetailModalInstance.show();
}

export function switchBrowseViewMode(viewMode) {
  const isSummary = viewMode === 'summary';
  document.getElementById('dm-browse-summary-section')?.classList.toggle('d-none', !isSummary);
  document.getElementById('dm-browse-detail-section')?.classList.toggle('d-none', isSummary);
  const btnSum = document.getElementById('dm-browse-btn-summary');
  const btnDet = document.getElementById('dm-browse-btn-detail');
  btnSum?.classList.toggle('active', isSummary);
  btnSum?.classList.toggle('btn-primary', isSummary);
  btnSum?.classList.toggle('btn-outline-primary', !isSummary);
  btnDet?.classList.toggle('active', !isSummary);
  btnDet?.classList.toggle('btn-primary', !isSummary);
  btnDet?.classList.toggle('btn-outline-primary', isSummary);
}

export function renderBrowseDetailTable() {
  const thead = document.getElementById('dm-browse-thead');
  const tbody = document.getElementById('dm-browse-tbody');
  const kw = String(document.getElementById('dm-browse-search')?.value || '').trim().toLowerCase();
  if (!thead || !tbody) return;

  const filtered = kw
    ? currentBrowseItems.filter(r => Object.values(r || {}).some(v => String(v ?? '').toLowerCase().includes(kw)))
    : currentBrowseItems;

  if (currentBrowseMode === 'master') {
    thead.innerHTML = '<tr><th>#</th><th>批價代碼</th><th>加P代碼</th><th>藥品學名</th><th class="text-center">狀態</th></tr>';
    tbody.innerHTML = filtered.length
      ? filtered.slice(0, 500).map((r, i) => `
          <tr>
            <td class="text-muted small">${i + 1}</td>
            <td class="fw-bold">${escapeHtml(r.price_code || '-')}</td>
            <td class="fw-bold text-primary">${escapeHtml(r.inv_code || '-')}</td>
            <td>${escapeHtml(r.drug_name || '-')}</td>
            <td class="text-center"><span class="badge bg-light text-dark border">${escapeHtml(r.drug_status || '0')}</span></td>
          </tr>`).join('')
      : '<tr><td colspan="5" class="text-center py-4 text-muted">查無明細資料</td></tr>';
  } else {
    thead.innerHTML = '<tr><th>#</th><th>SAP 日期</th><th>物料代碼</th><th class="text-end">未限制數量</th></tr>';
    tbody.innerHTML = filtered.length
      ? filtered.slice(0, 500).map((r, i) => `
          <tr>
            <td class="text-muted small">${i + 1}</td>
            <td>${escapeHtml(r.sap_date || '-')}</td>
            <td class="fw-bold text-primary">${escapeHtml(r.drug_code || '-')}</td>
            <td class="text-end fw-bold">${Number(r.qty) || 0}</td>
          </tr>`).join('')
      : '<tr><td colspan="4" class="text-center py-4 text-muted">查無明細資料</td></tr>';
  }
}

export function rollbackSapDate(sapType, sapDate, versionId = '') {
  const unitCode = document.getElementById(`dm-sap-${sapType}-unit`).value;
  if (!confirm(`確定要刪除 ${unitCode} 在 ${sapDate} 的此筆 SAP 版本嗎？（若仍有前一版本將自動切回上一版）`)) return;
  fetchBackend('rollbackSapByDate', { unitCode, sapType, sapDate, versionId }).then(res => {
    if (res?.success) { showToast(`已刪除並更新採用版本`); loadSapHistoryList(sapType); }
  });
}

// =====================================================================
// 單位與日期篩選、分段跳轉、點帳紀錄明細
// =====================================================================
function getSelectedUnits(prefix) {
  const checked = Array.from(document.querySelectorAll(`.${prefix}-unit-chk:checked`)).map(el => el.value);
  return checked.length ? checked : [...UNIT_ORDER];
}

export function toggleAllUnitCheckboxes(prefix, selectAll) {
  document.querySelectorAll(`.${prefix}-unit-chk`).forEach(el => { el.checked = !!selectAll; });
  if (prefix === 'dm-daily') loadDailySnapshots();
  else if (prefix === 'dm-monthly') onMonthlyFilterChange();
}

export function jumpToResultSection(elementId) {
  document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// 依藥品代碼彙總各單位與數值
function aggregateByDrug(rows, actField) {
  const map = {};
  for (const r of rows || []) {
    const code = String(r.drug_code || '').trim();
    if (!code) continue;
    if (!map[code]) {
      map[code] = {
        drug_code: code,
        drug_name: r.drug_name || code,
        sap_qty: 0,
        act_qty: 0,
        diff_qty: 0,
        byUnit: {},
        records: []
      };
    }
    const sap = Number(r.sap_qty) || 0;
    const act = Number(r[actField]) || 0;
    const diff = Number(r.diff_qty) || (act - sap);
    map[code].sap_qty += sap;
    map[code].act_qty += act;
    map[code].diff_qty += diff;

    const u = r.unit_code || 'UNKNOWN';
    if (!map[code].byUnit[u]) map[code].byUnit[u] = { sap: 0, act: 0, diff: 0 };
    map[code].byUnit[u].sap += sap;
    map[code].byUnit[u].act += act;
    map[code].byUnit[u].diff += diff;
    map[code].records.push(r);
  }
  return Object.values(map).sort((a, b) => a.drug_code.localeCompare(b.drug_code));
}

export function openSnapshotDetailModal(mode, drugCode, filterDate = '') {
  const code = String(drugCode || '').trim();
  const source = mode === 'monthly' ? monthlySnapCache : dailySnapCache;
  const matched = source.filter(r =>
    String(r.drug_code || '').trim() === code &&
    (!filterDate || normalizeExcelDate(r.record_date || '') === normalizeExcelDate(filterDate))
  );

  const actField = mode === 'monthly' ? 'total_actual_qty' : 'actual_qty';
  const drugName = matched[0]?.drug_name || code;
  const titleEl = document.getElementById('dm-snap-detail-title');
  const subEl = document.getElementById('dm-snap-detail-subtitle');
  const tbody = document.getElementById('dm-snap-detail-tbody');
  if (!tbody) return;

  if (titleEl) titleEl.innerText = `${drugName} (${code}) — 點帳紀錄明細`;
  if (subEl) subEl.innerText = filterDate ? `篩選日期：${filterDate} | 共 ${matched.length} 筆` : `共 ${matched.length} 筆紀錄`;

  if (!matched.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center py-4 text-muted">查無點帳紀錄明細</td></tr>';
  } else {
    tbody.innerHTML = matched.map(r => {
      const sap = Number(r.sap_qty) || 0;
      const act = Number(r[actField]) || 0;
      const diff = Number(r.diff_qty) || (act - sap);
      return `
        <tr>
          <td class="text-nowrap">${escapeHtml(UNIT_LABEL_MAP[r.unit_code] || r.unit_code || '-')}</td>
          <td class="text-center text-nowrap">${escapeHtml(r.record_date || r.record_month || '-')}</td>
          <td class="text-end">${sap}</td>
          <td class="text-end fw-bold">${act}</td>
          <td class="text-end">${fmtSignedNum(diff)}</td>
          <td class="text-center small text-muted">${escapeHtml(r.created_at || '-')}</td>
        </tr>`;
    }).join('');
  }

  if (!snapDetailModalInstance) {
    snapDetailModalInstance = new window.bootstrap.Modal(document.getElementById('dmSnapshotDetailModal'));
  }
  snapDetailModalInstance.show();
}

// =====================================================================
// 每日盤點結果（最左邊合計 + 橫向單位/日期 + 明細按鈕）
// =====================================================================
export function generateDailySnapshotNow() {
  const units = getSelectedUnits('dm-daily');
  const unitCode = units.length === 4 ? 'ALL' : units[0];
  const dateStr = document.getElementById('dm-daily-end-date')?.value || document.getElementById('dm-daily-start-date')?.value || '';
  if (!dateStr) return alert('請選擇日期');
  toggleLoader(true, '正在結算並存檔每日盤點結果...');
  fetchBackend('generateDailySnapshotAll', { unitCode, dateStr }).then(res => {
    toggleLoader(false);
    if (!res || !res.success) return alert(res?.message || '存檔失敗');
    showToast(`已成功鎖存 ${res.count} 筆每日盤點結果`);
    loadDailySnapshots();
  }).catch(err => { toggleLoader(false); alert('存檔異常：' + err.message); });
}

export function loadDailySnapshots() {
  const startDate = document.getElementById('dm-daily-start-date')?.value || '';
  const endDate = document.getElementById('dm-daily-end-date')?.value || startDate;
  if (!startDate || !endDate) return;
  const selectedUnits = getSelectedUnits('dm-daily');
  fetchBackend('getDailySnapshotsRange', { units: selectedUnits, startDate, endDate }).then(res => {
    dailySnapCache = (res && res.success && Array.isArray(res.data)) ? res.data : [];
    renderDailyViewMode(selectedUnits);
  });
}

function renderDailyDrugRows(aggList, units, mode, filterDate = '') {
  const showUnitHorizontal = units.length > 1 && mode !== 'merge_date';
  return aggList.map(item => `
    <tr>
      <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
      <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
      <td class="text-end bg-light">${item.sap_qty}</td>
      <td class="text-end fw-bold bg-light">${item.act_qty}</td>
      <td class="text-end bg-light">${fmtSignedNum(item.diff_qty)}</td>
      <td class="text-end bg-light">${fmtSignedPct(item.diff_qty, item.sap_qty)}</td>
      ${showUnitHorizontal ? units.map(u => {
        const uObj = item.byUnit[u];
        if (!uObj) return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
        return `<td class="text-end">${uObj.sap}</td><td class="text-end fw-bold">${uObj.act}</td><td class="text-end">${fmtSignedNum(uObj.diff)}</td><td class="text-end">${fmtSignedPct(uObj.diff, uObj.sap)}</td>`;
      }).join('') : ''}
      <td class="text-center text-nowrap">
        <button type="button" class="btn btn-sm btn-outline-info py-0 fw-bold" onclick="openSnapshotDetailModal('daily', '${escapeHtml(item.drug_code)}', '${escapeHtml(filterDate)}')">
          <i class="bi bi-list-ul"></i> 明細
        </button>
      </td>
    </tr>`).join('');
}

function renderDailyHeader(units, mode) {
  const showUnitHorizontal = units.length > 1 && mode !== 'merge_date';
  const unitSpan = showUnitHorizontal ? units.length * 4 : 0;
  return `
    <tr>
      <th class="text-center align-middle" rowspan="2">藥品代碼</th>
      <th class="align-middle" rowspan="2">藥品名稱</th>
      <th class="text-center bg-dark text-white" colspan="4">合計</th>
      ${showUnitHorizontal ? units.map(u => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(UNIT_SHORT_MAP[u] || u)}</th>`).join('') : ''}
      <th class="text-center align-middle" rowspan="2">明細</th>
    </tr>
    <tr>
      <th class="text-end small bg-light">SAP數量</th>
      <th class="text-end small bg-light">實際盤點</th>
      <th class="text-end small bg-light">帳差</th>
      <th class="text-end small bg-light">帳差百分比</th>
      ${Array.from({ length: unitSpan / 4 }).map(() => `
        <th class="text-end small">SAP</th>
        <th class="text-end small">實盤</th>
        <th class="text-end small">帳差</th>
        <th class="text-end small">帳差%</th>
      `).join('')}
    </tr>`;
}

export function renderDailyViewMode(selectedUnits = null) {
  const units = selectedUnits || getSelectedUnits('dm-daily');
  const viewMode = document.getElementById('dm-daily-view-mode')?.value || 'by_date';
  const container = document.getElementById('dm-daily-result-container');
  const jumpBar = document.getElementById('dm-daily-jump-bar');
  const jumpBtns = document.getElementById('dm-daily-jump-btns');
  if (!container) return;

  if (jumpBar) jumpBar.classList.add('d-none');
  if (!dailySnapCache.length) {
    container.innerHTML = '<div class="text-center py-4 text-muted">此日期區間與選定部門尚無每日盤點結果存檔</div>';
    return;
  }

  if (viewMode === 'by_date') {
    const dates = Array.from(new Set(dailySnapCache.map(r => r.record_date).filter(Boolean))).sort();
    if (jumpBar && jumpBtns && dates.length) {
      jumpBar.classList.remove('d-none');
      jumpBar.classList.add('d-flex');
      jumpBtns.innerHTML = dates.map((d, idx) => `
        <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 fw-bold" onclick="jumpToResultSection('daily-sec-${idx}')">
          ${escapeHtml(d)}
        </button>`).join('');
    }

    container.innerHTML = dates.map((d, idx) => {
      const secId = `daily-sec-${idx}`;
      const aggList = aggregateByDrug(dailySnapCache.filter(r => r.record_date === d), 'actual_qty');
      return `
        <div id="${secId}" class="mb-4 border rounded overflow-hidden" style="scroll-margin-top:80px;">
          <div class="bg-primary bg-opacity-10 border-bottom px-3 py-2 d-flex justify-content-between align-items-center">
            <span class="fw-bold text-primary fs-6"><i class="bi bi-calendar3-event me-1"></i>盤點日期：${escapeHtml(d)}（${aggList.length} 項）</span>
            <a href="#dm-daily-jump-bar" class="small text-decoration-none fw-bold" onclick="event.preventDefault(); jumpToResultSection('dm-daily-jump-bar')">↑ 回到跳轉列</a>
          </div>
          <div class="table-responsive">
            <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
              <thead class="table-academic-head">${renderDailyHeader(units, 'by_date')}</thead>
              <tbody>${renderDailyDrugRows(aggList, units, 'by_date', d)}</tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  } else if (viewMode === 'summary') {
    const aggList = aggregateByDrug(dailySnapCache, 'actual_qty');
    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
          <thead class="table-academic-head">${renderDailyHeader(units, 'summary')}</thead>
          <tbody>${renderDailyDrugRows(aggList, units, 'summary')}</tbody>
        </table>
      </div>`;
  } else {
    // merge_date：最左邊合計，右側多日期橫向拼接欄位
    const dates = Array.from(new Set(dailySnapCache.map(r => r.record_date).filter(Boolean))).sort();
    const totalAgg = aggregateByDrug(dailySnapCache, 'actual_qty');
    const byDateMap = {};
    for (const r of dailySnapCache) {
      const code = r.drug_code;
      const d = r.record_date;
      if (!byDateMap[code]) byDateMap[code] = {};
      if (!byDateMap[code][d]) byDateMap[code][d] = { sap: 0, act: 0, diff: 0 };
      byDateMap[code][d].sap += Number(r.sap_qty) || 0;
      byDateMap[code][d].act += Number(r.actual_qty) || 0;
      byDateMap[code][d].diff += Number(r.diff_qty) || 0;
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center align-middle" rowspan="2">藥品代碼</th>
              <th class="align-middle" rowspan="2">藥品名稱</th>
              <th class="text-center bg-dark text-white" colspan="4">區間合計</th>
              ${dates.map(d => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(d)}</th>`).join('')}
              <th class="text-center align-middle" rowspan="2">明細</th>
            </tr>
            <tr>
              <th class="text-end small bg-light">SAP數量</th>
              <th class="text-end small bg-light">實際盤點</th>
              <th class="text-end small bg-light">帳差</th>
              <th class="text-end small bg-light">帳差百分比</th>
              ${dates.map(() => `
                <th class="text-end small">SAP</th>
                <th class="text-end small">實盤</th>
                <th class="text-end small">帳差</th>
                <th class="text-end small">帳差%</th>
              `).join('')}
            </tr>
          </thead>
          <tbody>
            ${totalAgg.map(item => `
              <tr>
                <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
                <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
                <td class="text-end bg-light">${item.sap_qty}</td>
                <td class="text-end fw-bold bg-light">${item.act_qty}</td>
                <td class="text-end bg-light">${fmtSignedNum(item.diff_qty)}</td>
                <td class="text-end bg-light">${fmtSignedPct(item.diff_qty, item.sap_qty)}</td>
                ${dates.map(d => {
                  const c = byDateMap[item.drug_code]?.[d];
                  if (!c) return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
                  return `<td class="text-end">${c.sap}</td><td class="text-end fw-bold">${c.act}</td><td class="text-end">${fmtSignedNum(c.diff)}</td><td class="text-end">${fmtSignedPct(c.diff, c.sap)}</td>`;
                }).join('')}
                <td class="text-center text-nowrap">
                  <button type="button" class="btn btn-sm btn-outline-info py-0 fw-bold" onclick="openSnapshotDetailModal('daily', '${escapeHtml(item.drug_code)}')">
                    <i class="bi bi-list-ul"></i> 明細
                  </button>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
}

export function exportDailySnapshotsExcel() {
  if (!window.XLSX || !dailySnapCache.length) return alert('無資料可匯出');
  const sDate = document.getElementById('dm-daily-start-date')?.value || '';
  const eDate = document.getElementById('dm-daily-end-date')?.value || '';
  const wb = window.XLSX.utils.book_new();
  const rows = [['盤點日期', '部門', '藥品代碼', '藥品名稱', 'SAP數量', '實際盤點', '帳差', '帳差百分比', '存檔時間']];
  dailySnapCache.forEach(r => rows.push([
    r.record_date, UNIT_LABEL_MAP[r.unit_code] || r.unit_code, r.drug_code, r.drug_name,
    r.sap_qty, r.actual_qty, r.diff_qty, calcDiffPctNum(r.diff_qty, r.sap_qty) + '%', r.created_at || ''
  ]));
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), '每日盤點結果');
  window.XLSX.writeFile(wb, `每日盤點結果_${sDate}_${eDate}.xlsx`);
}

// =====================================================================
// 月盤點結果（最左邊合計 + 橫向單位/SAP日期 + 明細按鈕）
// =====================================================================
function renderMonthlySapDateChecks(dates = []) {
  const wrap = document.getElementById('dm-monthly-sap-dates-wrap');
  if (!wrap) return;
  const list = Array.isArray(dates) ? dates : [];
  if (!list.length) {
    wrap.innerHTML = '<span class="small text-muted">此月份尚無 SAP 日期可選</span>';
    return;
  }
  wrap.innerHTML = list.map((d, idx) => `
    <label class="form-check form-check-inline mb-0 small fw-bold">
      <input type="checkbox" class="form-check-input dm-monthly-date-chk" value="${escapeHtml(d)}" checked onchange="renderMonthlyViewMode()">
      <span>SAP日 ${idx + 1} (${escapeHtml(d)})</span>
    </label>`).join('');
}

export function onMonthlyFilterChange() {
  const monthStr = document.getElementById('dm-monthly-month')?.value || '';
  if (!monthStr) return;
  const selectedUnits = getSelectedUnits('dm-monthly');
  fetchBackend('getMonthlySnapshotsRange', { units: selectedUnits, monthStr }).then(res => {
    monthlySnapCache = (res && res.success && Array.isArray(res.data)) ? res.data : [];
    renderMonthlySapDateChecks((res && res.success && Array.isArray(res.sapDates)) ? res.sapDates : []);
    renderMonthlyViewMode(selectedUnits, monthStr);
  });
}

export function loadMonthlySnapshots() {
  onMonthlyFilterChange();
}

function renderMonthlyDrugRows(aggList, units, mode, filterDate = '') {
  const showUnitHorizontal = units.length > 1 && mode !== 'merge_date';
  return aggList.map(item => `
    <tr>
      <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
      <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
      <td class="text-end bg-light">${item.sap_qty}</td>
      <td class="text-end fw-bold bg-light">${item.act_qty}</td>
      <td class="text-end bg-light">${fmtSignedNum(item.diff_qty)}</td>
      <td class="text-end bg-light">${fmtSignedPct(item.diff_qty, item.sap_qty)}</td>
      ${showUnitHorizontal ? units.map(u => {
        const uObj = item.byUnit[u];
        if (!uObj) return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
        return `<td class="text-end">${uObj.sap}</td><td class="text-end fw-bold">${uObj.act}</td><td class="text-end">${fmtSignedNum(uObj.diff)}</td><td class="text-end">${fmtSignedPct(uObj.diff, uObj.sap)}</td>`;
      }).join('') : ''}
      <td class="text-center text-nowrap">
        <button type="button" class="btn btn-sm btn-outline-info py-0 fw-bold" onclick="openSnapshotDetailModal('monthly', '${escapeHtml(item.drug_code)}', '${escapeHtml(filterDate)}')">
          <i class="bi bi-list-ul"></i> 明細
        </button>
      </td>
    </tr>`).join('');
}

function renderMonthlyHeader(units, mode) {
  const showUnitHorizontal = units.length > 1 && mode !== 'merge_date';
  const unitSpan = showUnitHorizontal ? units.length * 4 : 0;
  return `
    <tr>
      <th class="text-center align-middle" rowspan="2">藥品代碼</th>
      <th class="align-middle" rowspan="2">藥品名稱</th>
      <th class="text-center bg-dark text-white" colspan="4">合計</th>
      ${showUnitHorizontal ? units.map(u => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(UNIT_SHORT_MAP[u] || u)}</th>`).join('') : ''}
      <th class="text-center align-middle" rowspan="2">明細</th>
    </tr>
    <tr>
      <th class="text-end small bg-light">月SAP</th>
      <th class="text-end small bg-light">盤點總量</th>
      <th class="text-end small bg-light">帳差</th>
      <th class="text-end small bg-light">帳差百分比</th>
      ${Array.from({ length: unitSpan / 4 }).map(() => `
        <th class="text-end small">SAP</th>
        <th class="text-end small">實盤</th>
        <th class="text-end small">帳差</th>
        <th class="text-end small">帳差%</th>
      `).join('')}
    </tr>`;
}

export function renderMonthlyViewMode(selectedUnits = null, monthStr = '') {
  const units = selectedUnits || getSelectedUnits('dm-monthly');
  const mStr = monthStr || document.getElementById('dm-monthly-month')?.value || '';
  const viewMode = document.getElementById('dm-monthly-view-mode')?.value || 'by_date';
  const container = document.getElementById('dm-monthly-result-container');
  const jumpBar = document.getElementById('dm-monthly-jump-bar');
  const jumpBtns = document.getElementById('dm-monthly-jump-btns');
  if (!container) return;

  if (jumpBar) jumpBar.classList.add('d-none');

  const checkedDates = Array.from(document.querySelectorAll('.dm-monthly-date-chk:checked')).map(el => el.value);
  const hasDateFilter = document.querySelectorAll('.dm-monthly-date-chk').length > 0;

  let list = [...monthlySnapCache];
  if (hasDateFilter) {
    if (!checkedDates.length) list = [];
    else {
      list = list.filter(r => {
        const rd = normalizeExcelDate(r.record_date || '');
        return !rd || checkedDates.includes(rd);
      });
    }
  }

  if (!list.length) {
    container.innerHTML = '<div class="text-center py-4 text-muted">此月份、SAP 日期與選定單位尚無月盤點結果存檔</div>';
    return;
  }

  const effectiveDates = checkedDates.length ? checkedDates : [mStr];

  if (viewMode === 'by_date') {
    if (jumpBar && jumpBtns && effectiveDates.length) {
      jumpBar.classList.remove('d-none');
      jumpBar.classList.add('d-flex');
      jumpBtns.innerHTML = effectiveDates.map((d, idx) => `
        <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 fw-bold" onclick="jumpToResultSection('monthly-sec-${idx}')">
          ${escapeHtml(d)}
        </button>`).join('');
    }

    container.innerHTML = effectiveDates.map((d, idx) => {
      const secId = `monthly-sec-${idx}`;
      const secRows = list.filter(r => {
        const rd = normalizeExcelDate(r.record_date || '');
        return rd ? rd === d : idx === 0;
      });
      const aggList = aggregateByDrug(secRows, 'total_actual_qty');
      return `
        <div id="${secId}" class="mb-4 border rounded overflow-hidden" style="scroll-margin-top:80px;">
          <div class="bg-primary bg-opacity-10 border-bottom px-3 py-2 d-flex justify-content-between align-items-center">
            <span class="fw-bold text-primary fs-6"><i class="bi bi-calendar-month me-1"></i>日期分段：${escapeHtml(d)}（${aggList.length} 項）</span>
            <a href="#dm-monthly-jump-bar" class="small text-decoration-none fw-bold" onclick="event.preventDefault(); jumpToResultSection('dm-monthly-jump-bar')">↑ 回到跳轉列</a>
          </div>
          <div class="table-responsive">
            <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
              <thead class="table-academic-head">${renderMonthlyHeader(units, 'by_date')}</thead>
              <tbody>${renderMonthlyDrugRows(aggList, units, 'by_date', d)}</tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  } else if (viewMode === 'summary') {
    const aggList = aggregateByDrug(list, 'total_actual_qty');
    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
          <thead class="table-academic-head">${renderMonthlyHeader(units, 'summary')}</thead>
          <tbody>${renderMonthlyDrugRows(aggList, units, 'summary')}</tbody>
        </table>
      </div>`;
  } else {
    // merge_date：最左邊合計，右側多 SAP 日期橫向拼接欄位
    const totalAgg = aggregateByDrug(list, 'total_actual_qty');
    const byDateMap = {};
    for (const r of list) {
      const code = r.drug_code;
      const d = normalizeExcelDate(r.record_date || '') || effectiveDates[0];
      if (!byDateMap[code]) byDateMap[code] = {};
      if (!byDateMap[code][d]) byDateMap[code][d] = { sap: 0, act: 0, diff: 0 };
      const sap = Number(r.sap_qty) || 0;
      const act = Number(r.total_actual_qty) || 0;
      byDateMap[code][d].sap += sap;
      byDateMap[code][d].act += act;
      byDateMap[code][d].diff += (Number(r.diff_qty) || (act - sap));
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size:0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center align-middle" rowspan="2">藥品代碼</th>
              <th class="align-middle" rowspan="2">藥品名稱</th>
              <th class="text-center bg-dark text-white" colspan="4">合計</th>
              ${effectiveDates.map(d => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(d)}</th>`).join('')}
              <th class="text-center align-middle" rowspan="2">明細</th>
            </tr>
            <tr>
              <th class="text-end small bg-light">月SAP</th>
              <th class="text-end small bg-light">盤點總量</th>
              <th class="text-end small bg-light">帳差</th>
              <th class="text-end small bg-light">帳差百分比</th>
              ${effectiveDates.map(() => `
                <th class="text-end small">SAP</th>
                <th class="text-end small">實盤</th>
                <th class="text-end small">帳差</th>
                <th class="text-end small">帳差%</th>
              `).join('')}
            </tr>
          </thead>
          <tbody>
            ${totalAgg.map(item => `
              <tr>
                <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
                <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
                <td class="text-end bg-light">${item.sap_qty}</td>
                <td class="text-end fw-bold bg-light">${item.act_qty}</td>
                <td class="text-end bg-light">${fmtSignedNum(item.diff_qty)}</td>
                <td class="text-end bg-light">${fmtSignedPct(item.diff_qty, item.sap_qty)}</td>
                ${effectiveDates.map(d => {
                  const c = byDateMap[item.drug_code]?.[d];
                  if (!c) return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
                  return `<td class="text-end">${c.sap}</td><td class="text-end fw-bold">${c.act}</td><td class="text-end">${fmtSignedNum(c.diff)}</td><td class="text-end">${fmtSignedPct(c.diff, c.sap)}</td>`;
                }).join('')}
                <td class="text-center text-nowrap">
                  <button type="button" class="btn btn-sm btn-outline-info py-0 fw-bold" onclick="openSnapshotDetailModal('monthly', '${escapeHtml(item.drug_code)}')">
                    <i class="bi bi-list-ul"></i> 明細
                  </button>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
}

export function generateMonthlySnapshotNow() {
  const units = getSelectedUnits('dm-monthly');
  const unitCode = units.length === 4 ? 'ALL' : units[0];
  const monthStr = document.getElementById('dm-monthly-month')?.value || '';
  if (!monthStr) return alert('請選擇月份');
  toggleLoader(true, '正在結算並存檔月盤點結果...');
  fetchBackend('generateMonthlySnapshotAll', { unitCode, monthStr }).then(res => {
    toggleLoader(false);
    if (!res || !res.success) return alert(res?.message || '存檔失敗');
    showToast(`已成功鎖存 ${res.count} 筆月盤點結果`);
    loadMonthlySnapshots();
  }).catch(err => { toggleLoader(false); alert('存檔異常：' + err.message); });
}

export function exportMonthlySnapshotsExcel() {
  if (!window.XLSX || !monthlySnapCache.length) return alert('無資料可匯出');
  const monthStr = document.getElementById('dm-monthly-month')?.value || '';
  const wb = window.XLSX.utils.book_new();
  const rows = [['單位代碼', '單位名稱', '盤點月份', '藥品代碼', '藥品名稱', '月SAP', '盤點總量', '帳差', '帳差百分比']];
  monthlySnapCache.forEach(r => {
    const sap = Number(r.sap_qty) || 0;
    const act = Number(r.total_actual_qty) || 0;
    const diff = Number(r.diff_qty) || (act - sap);
    rows.push([
      r.unit_code, UNIT_LABEL_MAP[r.unit_code] || r.unit_code, r.record_month, r.drug_code, r.drug_name,
      sap, act, diff, calcDiffPctNum(diff, sap) + '%'
    ]);
  });
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(rows), '月盤點結果');
  window.XLSX.writeFile(wb, `月盤點結果_${monthStr}.xlsx`);
}

// =====================================================================
// 全院藥品主檔總覽
// =====================================================================
let drugMasterCatalogCache = [];
let selectedCatalogDrugKey = '';
let drugLocationsModalInstance = null;

function matchesFuzzyKeywords(text, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const target = String(text || '').toLowerCase();
  return tokens.every(tok => target.includes(tok));
}

function hideDrugMasterCatalogDropdown() {
  const dd = document.getElementById('dm-catalog-dropdown');
  if (dd) dd.style.display = 'none';
}

export function openDrugMasterListView() {
  switchView('view-drug-master-list');
  if (!drugMasterCatalogCache.length) loadDrugMasterCatalog();
  else renderDrugMasterCatalog();
}

export function loadDrugMasterCatalog() {
  toggleLoader(true, '正在載入藥品主檔與全院儲位分佈...');
  fetchBackend('getDrugMasterWithLocations')
    .then(res => {
      toggleLoader(false);
      if (!res || !res.success) return alert('載入藥品主檔失敗：' + (res?.message || '未知錯誤'));
      drugMasterCatalogCache = Array.isArray(res.data) ? res.data : [];
      renderDrugMasterCatalog();
    })
    .catch(err => { toggleLoader(false); alert('載入藥品主檔異常：' + err.message); });
}

export function onDrugMasterCatalogSearchInput() {
  const input = document.getElementById('dm-catalog-search');
  const dd = document.getElementById('dm-catalog-dropdown');
  const kw = String(input?.value || '').trim().toLowerCase();
  if (selectedCatalogDrugKey) selectedCatalogDrugKey = '';
  renderDrugMasterCatalog();
  if (!dd) return;
  if (!kw) { dd.style.display = 'none'; return; }

  const matches = drugMasterCatalogCache
    .filter(item => matchesFuzzyKeywords(`${item.inv_code || ''} ${item.price_code || ''} ${item.drug_name || ''}`, kw))
    .slice(0, 25);

  if (!matches.length) {
    dd.innerHTML = '<div class="p-2 small text-muted">查無相符藥品</div>';
    dd.style.display = 'block';
    return;
  }

  window.__dmCatalogDropdownItems = matches;
  dd.innerHTML = matches.map((item, idx) => `
    <div class="search-dropdown-item p-2 border-bottom" style="cursor:pointer;" onclick="selectDrugMasterCatalogItem(${idx})">
      <div class="fw-bold text-primary small">${escapeHtml(item.drug_name || '-')}</div>
      <div class="small text-muted">
        加P：<strong>${escapeHtml(item.inv_code || '-')}</strong>｜批價：${escapeHtml(item.price_code || '-')}｜
        <span class="badge ${(Number(item.loc_count) || 0) > 0 ? 'bg-success' : 'bg-secondary'}">儲位 ${Number(item.loc_count) || 0}</span>
      </div>
    </div>`).join('');
  dd.style.display = 'block';
}

export function selectDrugMasterCatalogItem(idx) {
  const item = (window.__dmCatalogDropdownItems || [])[idx];
  if (!item) return;
  const key = String(item.inv_code || item.price_code || '').trim().toUpperCase();
  selectedCatalogDrugKey = key;
  const input = document.getElementById('dm-catalog-search');
  if (input) input.value = `${item.drug_name || ''} (${key})`;
  hideDrugMasterCatalogDropdown();
  renderDrugMasterCatalog();
}

export function clearDrugMasterCatalogSearch() {
  selectedCatalogDrugKey = '';
  const input = document.getElementById('dm-catalog-search');
  const sel = document.getElementById('dm-catalog-loc-filter');
  if (input) input.value = '';
  if (sel) sel.value = 'ALL';
  hideDrugMasterCatalogDropdown();
  renderDrugMasterCatalog();
}

export function renderDrugMasterCatalog() {
  const kw = document.getElementById('dm-catalog-search')?.value || '';
  const locFilter = document.getElementById('dm-catalog-loc-filter')?.value || 'ALL';
  const tbody = document.getElementById('dm-catalog-tbody');
  const countEl = document.getElementById('dm-catalog-count');
  const totalEl = document.getElementById('dm-catalog-total');
  if (!tbody) return;

  const filtered = drugMasterCatalogCache.filter((item, origIdx) => {
    item.__catalogIdx = origIdx;
    const cnt = Number(item.loc_count) || 0;
    if (locFilter === 'HAS_LOC' && cnt === 0) return false;
    if (locFilter === 'NO_LOC' && cnt > 0) return false;
    if (selectedCatalogDrugKey) {
      const inv = String(item.inv_code || '').trim().toUpperCase();
      const price = String(item.price_code || '').trim().toUpperCase();
      return inv === selectedCatalogDrugKey || price === selectedCatalogDrugKey;
    }
    return matchesFuzzyKeywords(`${item.inv_code || ''} ${item.price_code || ''} ${item.drug_name || ''}`, kw);
  });

  if (countEl) countEl.innerText = filtered.length;
  if (totalEl) totalEl.innerText = drugMasterCatalogCache.length;

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4 text-muted">查無符合條件的藥品資料</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(item => {
    const cnt = Number(item.loc_count) || 0;
    return `
      <tr>
        <td class="text-center fw-bold text-academic text-nowrap">${escapeHtml(item.inv_code || '-')}</td>
        <td class="text-center text-nowrap">${escapeHtml(item.price_code || '-')}</td>
        <td class="fw-bold">${escapeHtml(item.drug_name || '-')}</td>
        <td class="text-center text-nowrap">
          <button type="button" class="btn btn-sm ${cnt > 0 ? 'btn-success' : 'btn-outline-secondary'} fw-bold px-3 rounded-pill" onclick="openDrugLocationsModal(${item.__catalogIdx})">
            ${cnt}
          </button>
        </td>
      </tr>`;
  }).join('');
}

export function openDrugLocationsModal(catalogIdx) {
  const item = drugMasterCatalogCache[catalogIdx];
  if (!item) return;

  const titleEl = document.getElementById('dm-loc-modal-title');
  const subEl = document.getElementById('dm-loc-modal-subtitle');
  const bodyEl = document.getElementById('dm-loc-modal-body');
  if (!bodyEl) return;

  const locs = Array.isArray(item.locations) ? item.locations : [];
  if (titleEl) titleEl.innerText = item.drug_name || '藥品儲位分佈明細';
  if (subEl) subEl.innerText = `加P代碼：${item.inv_code || '-'} | 批價代碼：${item.price_code || '-'} | 全院儲位總數：${locs.length}`;

  if (!locs.length) {
    bodyEl.innerHTML = '<div class="alert alert-secondary text-center mb-0">此藥品目前在各調劑單位皆尚無設定儲位</div>';
  } else {
    const UNIT_META = {
      BA: { label: '門診藥局 (BA)', color: '#1A365D' },
      BF: { label: '住院藥局 (BF)', color: '#1E4D2B' },
      BE: { label: '急診藥局 (BE)', color: '#7A1717' },
      BG: { label: '調配藥局 (BG)', color: '#4E342E' }
    };
    const grouped = {};
    for (const l of locs) {
      const u = l.unitCode || 'OTHER';
      if (!grouped[u]) grouped[u] = [];
      grouped[u].push(l);
    }
    const orderedUnits = [
      ...UNIT_ORDER.filter(u => grouped[u]?.length),
      ...Object.keys(grouped).filter(u => !UNIT_ORDER.includes(u))
    ];
    bodyEl.innerHTML = orderedUnits.map(u => {
      const meta = UNIT_META[u] || { label: u, color: '#495057' };
      const uLocs = grouped[u];
      return `
        <div class="card border mb-3 shadow-xs">
          <div class="card-header text-white py-2 px-3 d-flex justify-content-between align-items-center" style="background-color:${meta.color};">
            <span class="fw-bold">${meta.label}</span>
            <span class="badge bg-light text-dark">${uLocs.length} 個儲位</span>
          </div>
          <div class="table-responsive">
            <table class="table table-sm table-hover align-middle mb-0">
              <thead class="table-light">
                <tr><th style="width:24%;">區域</th><th style="width:34%;">盤點表</th><th style="width:42%;">儲位碼</th></tr>
              </thead>
              <tbody>
                ${uLocs.map(l => `
                  <tr>
                    <td>${escapeHtml(l.areaName || '-')}</td>
                    <td>${escapeHtml(l.tableName ? `${l.tableName} (${l.tableId})` : (l.tableId || '-'))}</td>
                    <td class="fw-bold text-primary">${escapeHtml(l.locCode || '-')}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  }

  if (!drugLocationsModalInstance) drugLocationsModalInstance = new window.bootstrap.Modal(document.getElementById('drugLocationsModal'));
  drugLocationsModalInstance.show();
}
