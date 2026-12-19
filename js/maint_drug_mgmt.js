import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';

const UNIT_ORDER = ['BA', 'BF', 'BE', 'BG'];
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
let monthlySapDatesCache = [];
let browseDetailModalInstance = null;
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
      if (res && res.success && Array.isArray(res.data)) {
        rows = res.data;
      }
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

      const rows = [];
      const errors = [];
      let replacedCount = 0;

      for (let i = 1; i < raw.length; i++) {
        const r = raw[i];
        const rawPriceCode = String(r[pIdx] ?? '').trim();
        const rawDrugName = String(r[nIdx] ?? '').trim();
        const excelRowNo = i + 1;
        if (!rawPriceCode && !rawDrugName) continue;

        const rowErrs = [];
        const pCode = rawPriceCode.toUpperCase();
        if (!pCode) rowErrs.push('批價代碼為空');
        else if (pCode.startsWith('P')) rowErrs.push(`批價代碼「${rawPriceCode}」不可為 P 開頭`);
        if (!rawDrugName) rowErrs.push('藥品學名為空');

        if (rowErrs.length > 0) {
          errors.push(`第 ${excelRowNo} 列：${rowErrs.join('；')}`);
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

      if (errors.length > 0) {
        const shown = errors.slice(0, 30).map(e => `<li>${escapeHtml(e)}</li>`).join('');
        preview.innerHTML = `<div class="text-danger fw-bold mb-1">❌ 檢核失敗，共發現 ${errors.length} 筆錯誤：</div><ul class="mb-0 ps-3 text-danger" style="max-height: 180px; overflow-y: auto;">${shown}</ul>`;
        btn.disabled = true;
        return;
      }

      if (rows.length === 0) {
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

      const rows = [];
      const errors = [];

      for (let i = 1; i < raw.length; i++) {
        const r = raw[i];
        const rawCode = String(r[mIdx] ?? '').trim();
        const rawQty = String(r[qIdx] ?? '').trim();
        const excelRowNo = i + 1;
        if (!rawCode && !rawQty) continue;

        const rowErrs = [];
        const normCode = rawCode.toUpperCase();
        if (!normCode) rowErrs.push('物料為空');
        else if (!normCode.startsWith('P')) rowErrs.push(`物料「${rawCode}」不是 P 開頭`);

        const cleanQtyStr = rawQty.replace(/,/g, '');
        if (!cleanQtyStr) rowErrs.push('未限制數量為空');
        else if (!/^-?\d+(\.\d+)?$/.test(cleanQtyStr)) rowErrs.push(`未限制數量「${rawQty}」不是有效數字`);

        if (rowErrs.length > 0) {
          errors.push(`第 ${excelRowNo} 列：${rowErrs.join('；')}`);
        } else {
          rows.push({ drug_code: normCode, drug_name: '', qty: parseFloat(cleanQtyStr), unit: '' });
        }
      }

      if (errors.length > 0) {
        const shown = errors.slice(0, 30).map(e => `<li>${escapeHtml(e)}</li>`).join('');
        preview.innerHTML = `<div class="text-danger fw-bold mb-1">❌ 檢核失敗，共發現 ${errors.length} 筆錯誤：</div><ul class="mb-0 ps-3 text-danger" style="max-height: 180px; overflow-y: auto;">${shown}</ul>`;
        btn.disabled = true;
        return;
      }

      if (rows.length === 0) {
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

  const dateInput = document.getElementById(`dm-sap-${sapType}-date`);
  const sapDate = dateInput ? dateInput.value.trim() : '';
  if (!sapDate) return alert('請先選擇「歸屬 SAP 日期」');

  const unitSelect = document.getElementById(`dm-sap-${sapType}-unit`);
  const unitCode = unitSelect.value, unitLabel = unitSelect.options[unitSelect.selectedIndex].text;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const crossDayWarn = sapDate !== todayStr ? `\n⚠️ 注意：您選擇的日期（${sapDate}）非今日（${todayStr}）！\n` : '';

  if (!confirm(`📋 最終確認：${crossDayWarn}\n• 單位：${unitLabel}\n• 歸屬 SAP 日期：${sapDate}\n• 筆數：${rows.length} 筆\n\n確定上傳並新增版本嗎？`)) return;

  const payloadRows = rows.map(r => ({ ...r, sap_date: sapDate }));
  toggleLoader(true, `正在上傳 ${payloadRows.length} 筆 SAP...`, true);
  fetchBackend('importSapBatch', { unitCode, sapType, rows: JSON.stringify(payloadRows), replaceDate: true }).then(res => {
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

  const titleEl = document.getElementById('dm-browse-modal-title');
  const sumEl = document.getElementById('dm-browse-summary-box');
  const searchEl = document.getElementById('dm-browse-search');
  if (titleEl) titleEl.innerText = title;
  if (searchEl) searchEl.value = '';

  if (sumEl) {
    sumEl.innerHTML = Object.entries(summary || {}).map(([k, v]) => `
      <div class="col-6 col-md-4">
        <div class="border rounded p-2 bg-light h-100">
          <div class="small text-muted">${escapeHtml(k)}</div>
          <div class="fw-bold text-dark">${escapeHtml(v)}</div>
        </div>
      </div>
    `).join('');
  }

  switchBrowseViewMode('summary');
  renderBrowseDetailTable();

  if (!browseDetailModalInstance) {
    browseDetailModalInstance = new window.bootstrap.Modal(document.getElementById('dmBrowseDetailModal'));
  }
  browseDetailModalInstance.show();
}

export function switchBrowseViewMode(viewMode) {
  const sumSection = document.getElementById('dm-browse-summary-section');
  const detailSection = document.getElementById('dm-browse-detail-section');
  const btnSum = document.getElementById('dm-browse-btn-summary');
  const btnDet = document.getElementById('dm-browse-btn-detail');

  const isSummary = viewMode === 'summary';
  if (sumSection) sumSection.classList.toggle('d-none', !isSummary);
  if (detailSection) detailSection.classList.toggle('d-none', isSummary);

  if (btnSum) {
    btnSum.classList.toggle('active', isSummary);
    btnSum.classList.toggle('btn-primary', isSummary);
    btnSum.classList.toggle('btn-outline-primary', !isSummary);
  }
  if (btnDet) {
    btnDet.classList.toggle('active', !isSummary);
    btnDet.classList.toggle('btn-primary', !isSummary);
    btnDet.classList.toggle('btn-outline-primary', isSummary);
  }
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
// 共用輔助：單位複選 & 分段快速跳轉
// =====================================================================
function getSelectedUnits(prefix) {
  const checked = Array.from(document.querySelectorAll(`.${prefix}-unit-chk:checked`)).map(el => el.value);
  return checked.length ? checked : [...UNIT_ORDER];
}

export function toggleAllUnitCheckboxes(prefix, selectAll) {
  document.querySelectorAll(`.${prefix}-unit-chk`).forEach(el => {
    el.checked = !!selectAll;
  });
  if (prefix === 'dm-daily') loadDailySnapshots();
  else if (prefix === 'dm-monthly') onMonthlyFilterChange();
}

export function jumpToResultSection(elementId) {
  const target = document.getElementById(elementId);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// =====================================================================
// 每日盤點結果：區間搜尋、部門單/複選、三種瀏覽模式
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

  const showUnitCol = units.length !== 1;

  if (viewMode === 'by_date') {
    const dates = Array.from(new Set(dailySnapCache.map(r => r.record_date).filter(Boolean))).sort();

    if (jumpBar && jumpBtns && dates.length > 0) {
      jumpBar.classList.remove('d-none');
      jumpBar.classList.add('d-flex');
      jumpBtns.innerHTML = dates.map((d, idx) => `
        <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 fw-bold" onclick="jumpToResultSection('daily-sec-${idx}')">
          ${escapeHtml(d)}
        </button>
      `).join('');
    }

    container.innerHTML = dates.map((d, idx) => {
      const secId = `daily-sec-${idx}`;
      const dayRows = dailySnapCache.filter(r => r.record_date === d);
      const colCount = showUnitCol ? 8 : 7;

      return `
        <div id="${secId}" class="mb-4 border rounded overflow-hidden" style="scroll-margin-top: 80px;">
          <div class="bg-primary bg-opacity-10 border-bottom px-3 py-2 d-flex justify-content-between align-items-center">
            <span class="fw-bold text-primary fs-6">
              <i class="bi bi-calendar3-event me-1"></i>盤點日期：${escapeHtml(d)}（${dayRows.length} 筆）
            </span>
            <a href="#dm-daily-jump-bar" class="small text-decoration-none fw-bold" onclick="event.preventDefault(); jumpToResultSection('dm-daily-jump-bar')">↑ 回到跳轉列</a>
          </div>
          <div class="table-responsive">
            <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
              <thead class="table-academic-head">
                <tr>
                  <th class="text-center">藥品代碼</th>
                  <th>藥品名稱 (鎖存快照)</th>
                  ${showUnitCol ? '<th>部門</th>' : ''}
                  <th class="text-end">SAP數量</th>
                  <th class="text-end">實際盤點</th>
                  <th class="text-end">帳差</th>
                  <th class="text-end">帳差百分比</th>
                  <th class="text-center">存檔時間</th>
                </tr>
              </thead>
              <tbody>
                ${dayRows.length ? dayRows.map(r => `
                  <tr>
                    <td class="text-center fw-bold">${escapeHtml(r.drug_code)}</td>
                    <td class="fw-bold">${escapeHtml(r.drug_name)}</td>
                    ${showUnitCol ? `<td class="text-nowrap">${escapeHtml(UNIT_LABEL_MAP[r.unit_code] || r.unit_code)}</td>` : ''}
                    <td class="text-end">${Number(r.sap_qty) || 0}</td>
                    <td class="text-end fw-bold">${Number(r.actual_qty) || 0}</td>
                    <td class="text-end">${fmtSignedNum(r.diff_qty)}</td>
                    <td class="text-end">${fmtSignedPct(r.diff_qty, r.sap_qty)}</td>
                    <td class="text-center small text-muted">${escapeHtml(r.created_at || '')}</td>
                  </tr>`).join('') : `<tr><td colspan="${colCount}" class="text-center py-3 text-muted">無資料</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  } else if (viewMode === 'summary') {
    const agg = {};
    for (const r of dailySnapCache) {
      const code = r.drug_code;
      if (!agg[code]) {
        agg[code] = { drug_code: code, drug_name: r.drug_name, sap_qty: 0, actual_qty: 0, diff_qty: 0, count: 0 };
      }
      agg[code].sap_qty += Number(r.sap_qty) || 0;
      agg[code].actual_qty += Number(r.actual_qty) || 0;
      agg[code].diff_qty += Number(r.diff_qty) || 0;
      agg[code].count += 1;
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center">藥品代碼</th>
              <th>藥品名稱 (鎖存快照)</th>
              <th class="text-center">筆數</th>
              <th class="text-end">SAP數量</th>
              <th class="text-end">實際盤點</th>
              <th class="text-end">帳差</th>
              <th class="text-end">帳差百分比</th>
            </tr>
          </thead>
          <tbody>
            ${Object.values(agg).sort((a, b) => a.drug_code.localeCompare(b.drug_code)).map(x => `
              <tr>
                <td class="text-center fw-bold">${escapeHtml(x.drug_code)}</td>
                <td class="fw-bold">${escapeHtml(x.drug_name)}</td>
                <td class="text-center"><span class="badge bg-light text-dark border">${x.count}</span></td>
                <td class="text-end">${x.sap_qty}</td>
                <td class="text-end fw-bold">${x.actual_qty}</td>
                <td class="text-end">${fmtSignedNum(x.diff_qty)}</td>
                <td class="text-end">${fmtSignedPct(x.diff_qty, x.sap_qty)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  } else {
    // merge_date：多日期拼接欄位
    const dates = Array.from(new Set(dailySnapCache.map(r => r.record_date).filter(Boolean))).sort();
    const drugMap = {};
    for (const r of dailySnapCache) {
      if (!drugMap[r.drug_code]) drugMap[r.drug_code] = { drug_code: r.drug_code, drug_name: r.drug_name, byDate: {} };
      if (!drugMap[r.drug_code].byDate[r.record_date]) {
        drugMap[r.drug_code].byDate[r.record_date] = { sap: 0, act: 0, diff: 0 };
      }
      drugMap[r.drug_code].byDate[r.record_date].sap += Number(r.sap_qty) || 0;
      drugMap[r.drug_code].byDate[r.record_date].act += Number(r.actual_qty) || 0;
      drugMap[r.drug_code].byDate[r.record_date].diff += Number(r.diff_qty) || 0;
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center align-middle" rowspan="2">藥品代碼</th>
              <th class="align-middle" rowspan="2">藥品名稱 (鎖存快照)</th>
              ${dates.map(d => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(d)}</th>`).join('')}
            </tr>
            <tr>
              ${dates.map(() => `
                <th class="text-end small">SAP數量</th>
                <th class="text-end small">實際盤點</th>
                <th class="text-end small">帳差</th>
                <th class="text-end small">帳差百分比</th>
              `).join('')}
            </tr>
          </thead>
          <tbody>
            ${Object.values(drugMap).sort((a, b) => a.drug_code.localeCompare(b.drug_code)).map(item => `
              <tr>
                <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
                <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
                ${dates.map(d => {
                  const cell = item.byDate[d];
                  if (!cell) {
                    return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
                  }
                  return `
                    <td class="text-end">${cell.sap}</td>
                    <td class="text-end fw-bold">${cell.act}</td>
                    <td class="text-end">${fmtSignedNum(cell.diff)}</td>
                    <td class="text-end">${fmtSignedPct(cell.diff, cell.sap)}</td>`;
                }).join('')}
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
// 月盤點結果：月份 + 兩天 SAP 日期單/複選、單位單/複選、三種瀏覽模式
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
    </label>
  `).join('');
}

export function onMonthlyFilterChange() {
  const monthStr = document.getElementById('dm-monthly-month')?.value || '';
  if (!monthStr) return;
  const selectedUnits = getSelectedUnits('dm-monthly');

  fetchBackend('getMonthlySnapshotsRange', { units: selectedUnits, monthStr }).then(res => {
    monthlySnapCache = (res && res.success && Array.isArray(res.data)) ? res.data : [];
    monthlySapDatesCache = (res && res.success && Array.isArray(res.sapDates)) ? res.sapDates : [];
    renderMonthlySapDateChecks(monthlySapDatesCache);
    renderMonthlyViewMode(selectedUnits, monthStr);
  });
}

export function loadMonthlySnapshots() {
  onMonthlyFilterChange();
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
  const allDateChks = document.querySelectorAll('.dm-monthly-date-chk');
  const hasDateFilter = allDateChks.length > 0;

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

  const showUnitCol = units.length !== 1;
  const effectiveDates = checkedDates.length ? checkedDates : [mStr];

  if (viewMode === 'by_date') {
    if (jumpBar && jumpBtns && effectiveDates.length > 0) {
      jumpBar.classList.remove('d-none');
      jumpBar.classList.add('d-flex');
      jumpBtns.innerHTML = effectiveDates.map((d, idx) => `
        <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 fw-bold" onclick="jumpToResultSection('monthly-sec-${idx}')">
          ${escapeHtml(d)}
        </button>
      `).join('');
    }

    container.innerHTML = effectiveDates.map((d, idx) => {
      const secId = `monthly-sec-${idx}`;
      const secRows = list.filter(r => {
        const rd = normalizeExcelDate(r.record_date || '');
        return rd ? rd === d : idx === 0;
      });

      return `
        <div id="${secId}" class="mb-4 border rounded overflow-hidden" style="scroll-margin-top: 80px;">
          <div class="bg-primary bg-opacity-10 border-bottom px-3 py-2 d-flex justify-content-between align-items-center">
            <span class="fw-bold text-primary fs-6">
              <i class="bi bi-calendar-month me-1"></i>日期分段：${escapeHtml(d)}（${secRows.length} 筆）
            </span>
            <a href="#dm-monthly-jump-bar" class="small text-decoration-none fw-bold" onclick="event.preventDefault(); jumpToResultSection('dm-monthly-jump-bar')">↑ 回到跳轉列</a>
          </div>
          <div class="table-responsive">
            <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
              <thead class="table-academic-head">
                <tr>
                  <th class="text-center">藥品代碼</th>
                  <th>藥品名稱 (鎖存快照)</th>
                  ${showUnitCol ? '<th>單位</th>' : ''}
                  <th class="text-end">月SAP</th>
                  <th class="text-end">調劑台</th>
                  <th class="text-end">庫存</th>
                  <th class="text-end">線上調整</th>
                  <th class="text-end">盤點總量</th>
                  <th class="text-end">帳差</th>
                  <th class="text-end">帳差百分比</th>
                </tr>
              </thead>
              <tbody>
                ${secRows.map(r => `
                  <tr>
                    <td class="text-center fw-bold">${escapeHtml(r.drug_code)}</td>
                    <td class="fw-bold">${escapeHtml(r.drug_name)}</td>
                    ${showUnitCol ? `<td class="text-nowrap">${escapeHtml(UNIT_LABEL_MAP[r.unit_code] || r.unit_code)}</td>` : ''}
                    <td class="text-end">${Number(r.sap_qty) || 0}</td>
                    <td class="text-end fw-bold">${Number(r.desk_qty) || 0}</td>
                    <td class="text-end fw-bold">${Number(r.stock_qty) || 0}</td>
                    <td class="text-end fw-bold">${Number(r.online_qty) || 0}</td>
                    <td class="text-end fw-bold">${Number(r.total_actual_qty) || 0}</td>
                    <td class="text-end">${fmtSignedNum(r.diff_qty)}</td>
                    <td class="text-end">${fmtSignedPct(r.diff_qty, r.sap_qty)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  } else if (viewMode === 'summary') {
    const agg = {};
    for (const r of list) {
      const code = r.drug_code;
      if (!agg[code]) {
        agg[code] = {
          drug_code: code, drug_name: r.drug_name,
          sap_qty: 0, desk_qty: 0, stock_qty: 0, online_qty: 0, total_actual_qty: 0, diff_qty: 0
        };
      }
      agg[code].sap_qty += Number(r.sap_qty) || 0;
      agg[code].desk_qty += Number(r.desk_qty) || 0;
      agg[code].stock_qty += Number(r.stock_qty) || 0;
      agg[code].online_qty += Number(r.online_qty) || 0;
      agg[code].total_actual_qty += Number(r.total_actual_qty) || 0;
      agg[code].diff_qty += Number(r.diff_qty) || 0;
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center">藥品代碼</th>
              <th>藥品名稱 (鎖存快照)</th>
              <th class="text-end">月SAP</th>
              <th class="text-end">調劑台</th>
              <th class="text-end">庫存</th>
              <th class="text-end">線上調整</th>
              <th class="text-end">盤點總量</th>
              <th class="text-end">帳差</th>
              <th class="text-end">帳差百分比</th>
            </tr>
          </thead>
          <tbody>
            ${Object.values(agg).sort((a, b) => a.drug_code.localeCompare(b.drug_code)).map(x => `
              <tr>
                <td class="text-center fw-bold">${escapeHtml(x.drug_code)}</td>
                <td class="fw-bold">${escapeHtml(x.drug_name)}</td>
                <td class="text-end">${x.sap_qty}</td>
                <td class="text-end fw-bold">${x.desk_qty}</td>
                <td class="text-end fw-bold">${x.stock_qty}</td>
                <td class="text-end fw-bold">${x.online_qty}</td>
                <td class="text-end fw-bold">${x.total_actual_qty}</td>
                <td class="text-end">${fmtSignedNum(x.diff_qty)}</td>
                <td class="text-end">${fmtSignedPct(x.diff_qty, x.sap_qty)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  } else {
    // merge_date：多日期拼接欄位
    const drugMap = {};
    for (const r of list) {
      const code = r.drug_code;
      if (!drugMap[code]) drugMap[code] = { drug_code: code, drug_name: r.drug_name, byKey: {} };
      const rKey = normalizeExcelDate(r.record_date || '') || effectiveDates[0];
      if (!drugMap[code].byKey[rKey]) {
        drugMap[code].byKey[rKey] = { sap: 0, act: 0, diff: 0 };
      }
      drugMap[code].byKey[rKey].sap += Number(r.sap_qty) || 0;
      drugMap[code].byKey[rKey].act += Number(r.total_actual_qty) || 0;
      drugMap[code].byKey[rKey].diff += Number(r.diff_qty) || 0;
    }

    container.innerHTML = `
      <div class="table-responsive">
        <table class="table table-bordered table-hover table-sm align-middle mb-0" style="font-size: 0.85rem;">
          <thead class="table-academic-head">
            <tr>
              <th class="text-center align-middle" rowspan="2">藥品代碼</th>
              <th class="align-middle" rowspan="2">藥品名稱 (鎖存快照)</th>
              ${effectiveDates.map(d => `<th class="text-center text-nowrap" colspan="4">${escapeHtml(d)}</th>`).join('')}
            </tr>
            <tr>
              ${effectiveDates.map(() => `
                <th class="text-end small">月SAP</th>
                <th class="text-end small">盤點總量</th>
                <th class="text-end small">帳差</th>
                <th class="text-end small">帳差百分比</th>
              `).join('')}
            </tr>
          </thead>
          <tbody>
            ${Object.values(drugMap).sort((a, b) => a.drug_code.localeCompare(b.drug_code)).map(item => `
              <tr>
                <td class="text-center fw-bold text-nowrap">${escapeHtml(item.drug_code)}</td>
                <td class="fw-bold text-nowrap">${escapeHtml(item.drug_name)}</td>
                ${effectiveDates.map(d => {
                  const cell = item.byKey[d];
                  if (!cell) {
                    return '<td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td><td class="text-end text-muted">-</td>';
                  }
                  return `
                    <td class="text-end">${cell.sap}</td>
                    <td class="text-end fw-bold">${cell.act}</td>
                    <td class="text-end">${fmtSignedNum(cell.diff)}</td>
                    <td class="text-end">${fmtSignedPct(cell.diff, cell.sap)}</td>`;
                }).join('')}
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
  const rows = [['單位代碼', '單位名稱', '盤點月份', '藥品代碼', '藥品名稱', '月SAP', '調劑台', '庫存', '線上調整', '盤點總量', '帳差', '帳差百分比']];
  monthlySnapCache.forEach(r => rows.push([
    r.unit_code, UNIT_LABEL_MAP[r.unit_code] || r.unit_code, r.record_month, r.drug_code, r.drug_name,
    r.sap_qty, r.desk_qty, r.stock_qty, r.online_qty, r.total_actual_qty, r.diff_qty, calcDiffPctNum(r.diff_qty, r.sap_qty) + '%'
  ]));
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
      if (!res || !res.success) {
        alert('載入藥品主檔失敗：' + (res?.message || '未知錯誤'));
        return;
      }
      drugMasterCatalogCache = Array.isArray(res.data) ? res.data : [];
      renderDrugMasterCatalog();
    })
    .catch(err => {
      toggleLoader(false);
      alert('載入藥品主檔異常：' + err.message);
    });
}

export function onDrugMasterCatalogSearchInput() {
  const input = document.getElementById('dm-catalog-search');
  const dd = document.getElementById('dm-catalog-dropdown');
  const rawVal = String(input?.value || '');
  const kw = rawVal.trim().toLowerCase();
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
    </div>
  `).join('');
  dd.style.display = 'block';
}

export function selectDrugMasterCatalogItem(idx) {
  const list = window.__dmCatalogDropdownItems || [];
  const item = list[idx];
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
                <tr><th style="width: 24%;">區域</th><th style="width: 34%;">盤點表</th><th style="width: 42%;">儲位碼</th></tr>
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

  if (!drugLocationsModalInstance) {
    drugLocationsModalInstance = new window.bootstrap.Modal(document.getElementById('drugLocationsModal'));
  }
  drugLocationsModalInstance.show();
}
