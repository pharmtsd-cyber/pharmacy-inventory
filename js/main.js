import { fetchBackend } from './api.js';
import { toggleLoader, showToast } from './ui.js';
import { currentDept, session } from './config.js';

const UNIT_PREFIX_MAP = { opd: 'BA', ipd: 'BF', erd: 'BE', comp: 'BG' };
const unitPrefix = UNIT_PREFIX_MAP[currentDept] || 'BF';

let hierarchyState = {
  unitCode: unitPrefix,
  areas: [],
  tables: [],
  locations: [],
  segments: [],
  selectedAreaId: '',
  selectedTableId: '',
  baselineSnapshot: '',
  dragLocOrderSnapshot: []
};

function getActiveHierarchyUnit() {
  const sel = document.getElementById('hier-unit-select');
  return (sel && sel.value) ? String(sel.value).trim().toUpperCase() : (hierarchyState.unitCode || unitPrefix);
}

function normalizeLocForCompare(loc) {
  return {
    loc_code: String(loc.loc_code || '').trim().toUpperCase(),
    table_id: String(loc.table_id || '').trim().toUpperCase(),
    row_no: String(loc.row_no || '').trim(),
    pos_no: String(loc.pos_no || '').trim(),
    drug_code: String(loc.drug_code || '').trim(),
    drug_name: String(loc.drug_name || '').trim(),
    monthly_desc: String(loc.monthly_desc || '').trim(),
    drug_remark: String(loc.drug_remark || '').trim(),
    daily_notice: String(loc.daily_notice || '').trim(),
    is_locked: loc.is_locked ? 1 : 0
  };
}

function isSameLocationRecord(a, b) {
  if (!a || !b) return false;
  const x = normalizeLocForCompare(a);
  const y = normalizeLocForCompare(b);
  return (
    x.loc_code === y.loc_code &&
    x.table_id === y.table_id &&
    x.row_no === y.row_no &&
    x.pos_no === y.pos_no &&
    x.drug_code === y.drug_code &&
    x.drug_name === y.drug_name &&
    x.monthly_desc === y.monthly_desc &&
    x.drug_remark === y.drug_remark &&
    x.daily_notice === y.daily_notice &&
    x.is_locked === y.is_locked
  );
}

function buildHierarchySnapshot() {
  return JSON.stringify({
    areas: (hierarchyState.areas || []).map(a => ({
      area_id: String(a.area_id || '').trim().toUpperCase(),
      area_code: String(a.area_code || '').trim().toUpperCase(),
      area_name: String(a.area_name || '').trim(),
      area_desc: String(a.area_desc || '').trim(),
      is_locked: a.is_locked ? 1 : 0
    })),
    tables: (hierarchyState.tables || []).map(t => ({
      table_id: String(t.table_id || '').trim().toUpperCase(),
      area_code: String(t.area_code || '').trim().toUpperCase(),
      table_code: String(t.table_code || '').trim().toUpperCase(),
      table_name: String(t.table_name || '').trim(),
      table_desc: String(t.table_desc || '').trim(),
      is_locked: t.is_locked ? 1 : 0,
      is_section_start: Number(t.is_section_start) || 0
    })),
    locations: (hierarchyState.locations || []).map(normalizeLocForCompare),
    segments: (hierarchyState.segments || []).map(s => ({
      segment_id: String(s.segment_id || '').trim(),
      table_id: String(s.table_id || '').trim().toUpperCase(),
      segment_no: Number(s.segment_no) || 1,
      segment_name: String(s.segment_name || '').trim()
    }))
  });
}

function syncDragSnapshot() {
  hierarchyState.dragLocOrderSnapshot = (hierarchyState.locations || [])
    .map(l => String(l.loc_code || '').trim().toUpperCase())
    .filter(Boolean);
}

function hasDragOrderChanged() {
  const curOrder = (hierarchyState.locations || [])
    .map(l => String(l.loc_code || '').trim().toUpperCase())
    .filter(Boolean);
  const prevOrder = hierarchyState.dragLocOrderSnapshot || [];
  if (curOrder.length !== prevOrder.length) return true;
  for (let i = 0; i < curOrder.length; i++) {
    if (curOrder[i] !== prevOrder[i]) return true;
  }
  return false;
}

export function hasUnsavedHierarchyChanges() {
  if (!hierarchyState.baselineSnapshot) return false;
  return buildHierarchySnapshot() !== hierarchyState.baselineSnapshot;
}

export function confirmLeaveHierarchy() {
  if (!hasUnsavedHierarchyChanges()) return true;
  return confirm('分層儲位維護尚有未存檔的變更，確定要離開嗎？');
}

export async function initHierarchyMaintenance() {
  await loadHierarchyMaintenance(false);
}

export async function loadHierarchyMaintenance(silent = false) {
  const unitCode = getActiveHierarchyUnit();
  hierarchyState.unitCode = unitCode;
  if (!silent) toggleLoader(true, `載入 ${unitCode} 分層儲位架構...`);

  try {
    const res = await fetchBackend('getHierarchyData', { unitCode });
    if (!silent) toggleLoader(false);
    if (!res || !res.success) {
      alert('載入分層儲位失敗：' + (res?.message || '未知錯誤'));
      return;
    }

    hierarchyState.areas = res.areas || [];
    hierarchyState.tables = res.tables || [];
    hierarchyState.locations = res.locations || [];
    hierarchyState.segments = res.segments || [];

    if (!hierarchyState.selectedAreaId && hierarchyState.areas.length > 0) {
      hierarchyState.selectedAreaId = hierarchyState.areas[0].area_id;
    }
    if (!hierarchyState.selectedTableId && hierarchyState.tables.length > 0) {
      hierarchyState.selectedTableId = hierarchyState.tables[0].table_id;
    }

    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    renderHierarchyUI();
    if (!silent) showToast('已載入最新分層儲位資料');
  } catch (err) {
    if (!silent) toggleLoader(false);
    alert('載入分層儲位異常：' + err.message);
  }
}

export function renderHierarchyUI() {
  renderHierarchyAreas();
  renderHierarchyTables();
  renderHierarchyLocations();
}

function renderHierarchyAreas() {
  const container = document.getElementById('hier-area-list');
  if (!container) return;
  if (!hierarchyState.areas.length) {
    container.innerHTML = '<div class="text-muted small py-2">尚無區域資料</div>';
    return;
  }

  container.innerHTML = hierarchyState.areas.map(a => {
    const active = String(a.area_id) === String(hierarchyState.selectedAreaId);
    return `
      <div class="d-flex justify-content-between align-items-center p-2 mb-1 rounded border ${active ? 'bg-light border-primary fw-bold' : 'bg-white'}"
           style="cursor:pointer;" onclick="selectHierarchyArea('${a.area_id}')">
        <div>
          <span class="badge bg-secondary me-1">${a.area_code || a.area_id}</span>
          <span>${a.area_name || ''}</span>
        </div>
        <button type="button" class="btn btn-sm btn-outline-danger py-0"
                onclick="event.stopPropagation(); deleteHierarchyArea('${a.area_id}')">刪除</button>
      </div>`;
  }).join('');
}

export function selectHierarchyArea(areaId) {
  hierarchyState.selectedAreaId = areaId;
  const matchedTbl = (hierarchyState.tables || []).find(t => String(t.area_code) === String(areaId));
  hierarchyState.selectedTableId = matchedTbl ? matchedTbl.table_id : '';
  renderHierarchyUI();
}

function renderHierarchyTables() {
  const container = document.getElementById('hier-table-list');
  if (!container) return;
  const list = hierarchyState.selectedAreaId
    ? (hierarchyState.tables || []).filter(t => String(t.area_code) === String(hierarchyState.selectedAreaId))
    : (hierarchyState.tables || []);

  if (!list.length) {
    container.innerHTML = '<div class="text-muted small py-2">此區域尚無盤點表</div>';
    return;
  }

  container.innerHTML = list.map(t => {
    const active = String(t.table_id) === String(hierarchyState.selectedTableId);
    return `
      <div class="d-flex justify-content-between align-items-center p-2 mb-1 rounded border ${active ? 'bg-light border-success fw-bold' : 'bg-white'}"
           style="cursor:pointer;" onclick="selectHierarchyTable('${t.table_id}')">
        <div>
          <span class="badge bg-info text-dark me-1">${t.table_id}</span>
          <span>${t.table_name || ''}</span>
        </div>
        <button type="button" class="btn btn-sm btn-outline-danger py-0"
                onclick="event.stopPropagation(); deleteHierarchyTable('${t.table_id}')">刪除</button>
      </div>`;
  }).join('');
}

export function selectHierarchyTable(tableId) {
  hierarchyState.selectedTableId = tableId;
  renderHierarchyLocations();
}

function renderHierarchyLocations() {
  const tbody = document.getElementById('hier-location-tbody');
  if (!tbody) return;

  const kw = (document.getElementById('hier-loc-search')?.value || '').toLowerCase().trim();
  let list = hierarchyState.selectedTableId
    ? (hierarchyState.locations || []).filter(l => String(l.table_id) === String(hierarchyState.selectedTableId))
    : (hierarchyState.locations || []);

  if (kw) {
    list = list.filter(l =>
      (`${l.loc_code || ''} ${l.drug_code || ''} ${l.drug_name || ''} ${l.monthly_desc || ''} ${l.drug_remark || ''} ${l.daily_notice || ''}`)
        .toLowerCase()
        .includes(kw)
    );
  }

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center py-4 text-muted">無符合的儲位資料</td></tr>';
    return;
  }

  tbody.innerHTML = list.map((loc, idx) => {
    const code = String(loc.loc_code || '').trim();
    return `
      <tr draggable="true" data-loc-code="${code}"
          ondragstart="onHierarchyRowDragStart(event, '${code}')"
          ondragover="onHierarchyRowDragOver(event)"
          ondrop="onHierarchyRowDrop(event, '${code}')">
        <td class="text-center text-secondary" style="cursor:grab;" title="拖拉調整順序">
          <i class="bi bi-grip-vertical"></i> ${idx + 1}
        </td>
        <td class="fw-bold text-nowrap">${code}</td>
        <td class="text-nowrap">${loc.drug_code || ''}</td>
        <td class="fw-bold">${loc.drug_name || ''}</td>
        <td>
          <input type="text" class="form-control form-control-sm" id="hier-desc-${code}"
                 value="${escapeAttr(loc.monthly_desc || '')}" placeholder="盤點說明">
        </td>
        <td>
          <input type="text" class="form-control form-control-sm" id="hier-remark-${code}"
                 value="${escapeAttr(loc.drug_remark || '')}" placeholder="藥品備註">
        </td>
        <td>
          <input type="text" class="form-control form-control-sm" id="hier-notice-${code}"
                 value="${escapeAttr(loc.daily_notice || '')}" placeholder="盤點注意">
        </td>
        <td class="text-center text-nowrap">
          <button type="button" class="btn btn-sm btn-success fw-bold me-1 py-0"
                  onclick="saveSingleLocationEdit('${code}')">存此筆</button>
          <button type="button" class="btn btn-sm btn-outline-danger py-0"
                  onclick="deleteSingleLocation('${code}')">刪除</button>
        </td>
      </tr>`;
  }).join('');
}

export function onHierSearchInput() {
  const input = document.getElementById('hier-loc-search');
  const dropdown = document.getElementById('hier-search-dropdown');
  const kw = (input?.value || '').toLowerCase().trim();

  renderHierarchyLocations();

  if (!dropdown) return;
  if (!kw) {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
    return;
  }

  const matches = (hierarchyState.locations || [])
    .filter(l => (`${l.loc_code || ''} ${l.drug_code || ''} ${l.drug_name || ''}`).toLowerCase().includes(kw))
    .slice(0, 12);

  if (!matches.length) {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
    return;
  }

  dropdown.innerHTML = matches.map(m => {
    const code = String(m.loc_code || '').trim();
    const safeName = String(m.drug_name || '').replace(/'/g, "\\'");
    return `
      <div class="search-dropdown-item" onclick="selectHierSearchCandidate('${code}', '${safeName}')">
        <div class="fw-bold text-primary">${code} — ${m.drug_name || ''}</div>
        <div class="small text-muted">代碼：${m.drug_code || '-'} ｜ 盤點表：${m.table_id || '-'}</div>
      </div>`;
  }).join('');
  dropdown.style.display = 'block';
}

export function selectHierSearchCandidate(locCode, drugName = '') {
  const code = String(locCode || '').trim().toUpperCase();
  const targetLoc = (hierarchyState.locations || []).find(
    l => String(l.loc_code || '').trim().toUpperCase() === code
  );
  if (targetLoc && targetLoc.table_id) {
    hierarchyState.selectedTableId = targetLoc.table_id;
    const matchedTbl = (hierarchyState.tables || []).find(t => String(t.table_id) === String(targetLoc.table_id));
    if (matchedTbl && matchedTbl.area_code) {
      hierarchyState.selectedAreaId = matchedTbl.area_code;
    }
  }
  const input = document.getElementById('hier-loc-search');
  if (input) input.value = code || drugName;
  const dropdown = document.getElementById('hier-search-dropdown');
  if (dropdown) dropdown.style.display = 'none';
  renderHierarchyUI();
}

export function clearHierSearchFilter() {
  const input = document.getElementById('hier-loc-search');
  if (input) input.value = '';
  const dropdown = document.getElementById('hier-search-dropdown');
  if (dropdown) dropdown.style.display = 'none';
  renderHierarchyLocations();
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

let draggingLocCode = null;

export function onHierarchyRowDragStart(event, locCode) {
  draggingLocCode = String(locCode || '').trim().toUpperCase();
  if (event?.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', draggingLocCode);
  }
}

export function onHierarchyRowDragOver(event) {
  if (event) event.preventDefault();
}

export function onHierarchyRowDrop(event, targetLocCode) {
  if (event) event.preventDefault();
  const srcCode = draggingLocCode || (event?.dataTransfer ? event.dataTransfer.getData('text/plain') : '');
  const dstCode = String(targetLocCode || '').trim().toUpperCase();
  draggingLocCode = null;

  if (!srcCode || !dstCode || srcCode === dstCode) return;

  const allLocs = [...(hierarchyState.locations || [])];
  const srcIdx = allLocs.findIndex(l => String(l.loc_code || '').trim().toUpperCase() === srcCode);
  const dstIdx = allLocs.findIndex(l => String(l.loc_code || '').trim().toUpperCase() === dstCode);
  if (srcIdx === -1 || dstIdx === -1) return;

  const [moved] = allLocs.splice(srcIdx, 1);
  allLocs.splice(dstIdx, 0, moved);
  hierarchyState.locations = allLocs;
  renderHierarchyLocations();

  if (hasDragOrderChanged()) {
    saveHierarchyDragOrder();
  }
}

// 1. 單筆直接存檔（只存有異動的該筆儲位，不走整批覆蓋）
export async function saveSingleLocationEdit(locCode) {
  const code = String(locCode || '').trim().toUpperCase();
  const idx = (hierarchyState.locations || []).findIndex(l => String(l.loc_code || '').trim().toUpperCase() === code);
  if (idx === -1) return;

  const currentLoc = hierarchyState.locations[idx];
  const updatedLoc = {
    ...currentLoc,
    monthly_desc: (document.getElementById(`hier-desc-${code}`)?.value ?? currentLoc.monthly_desc ?? '').trim(),
    drug_remark: (document.getElementById(`hier-remark-${code}`)?.value ?? currentLoc.drug_remark ?? '').trim(),
    daily_notice: (document.getElementById(`hier-notice-${code}`)?.value ?? currentLoc.daily_notice ?? '').trim()
  };

  if (isSameLocationRecord(currentLoc, updatedLoc)) {
    showToast('此筆儲位資料無異動，無需存檔');
    return;
  }

  const unitCode = getActiveHierarchyUnit();
  toggleLoader(true, `儲存儲位 [${code}]...`);
  try {
    const res = await fetchBackend('saveLocationRecord', {
      unitCode,
      location: updatedLoc,
      editor: session.id || session.name || ''
    });
    toggleLoader(false);
    if (!res || !res.success) {
      alert('單筆存檔失敗：' + (res?.message || '未知錯誤'));
      return;
    }
    hierarchyState.locations[idx] = updatedLoc;
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    showToast(`已直接儲存儲位 [${code}]`);
  } catch (err) {
    toggleLoader(false);
    alert('單筆存檔異常：' + err.message);
  }
}

export async function deleteSingleLocation(locCode) {
  const code = String(locCode || '').trim().toUpperCase();
  if (!code || !confirm(`確定要刪除儲位 [${code}] 嗎？`)) return;

  const unitCode = getActiveHierarchyUnit();
  toggleLoader(true, `刪除儲位 [${code}]...`);
  try {
    const res = await fetchBackend('deleteLocationRecord', { unitCode, locCode: code });
    toggleLoader(false);
    if (!res || !res.success) {
      alert('刪除失敗：' + (res?.message || '未知錯誤'));
      return;
    }
    hierarchyState.locations = (hierarchyState.locations || []).filter(
      l => String(l.loc_code || '').trim().toUpperCase() !== code
    );
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    renderHierarchyLocations();
    showToast(`已刪除儲位 [${code}]`);
  } catch (err) {
    toggleLoader(false);
    alert('刪除異常：' + err.message);
  }
}

// 2. 拖拉排序有異動才執行批次存檔
export async function saveHierarchyDragOrder() {
  if (!hasDragOrderChanged()) {
    showToast('儲位排序無異動，無需批次存檔');
    return;
  }

  const unitCode = getActiveHierarchyUnit();
  toggleLoader(true, '偵測到拖拉排序變更，正在批次儲存順序...');
  try {
    const res = await fetchBackend('saveFullHierarchy', {
      unitCode,
      areas: JSON.stringify(hierarchyState.areas || []),
      tables: JSON.stringify(hierarchyState.tables || []),
      locations: JSON.stringify(hierarchyState.locations || []),
      segments: JSON.stringify(hierarchyState.segments || [])
    });
    toggleLoader(false);
    if (!res || !res.success) {
      alert('批次排序存檔失敗：' + (res?.message || '未知錯誤'));
      return;
    }
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    showToast('已更新拖拉後的儲位排序');
  } catch (err) {
    toggleLoader(false);
    alert('批次排序存檔異常：' + err.message);
  }
}

// 3. 整體架構存檔（同樣先比對是否有異動，無異動不送寫入）
export async function saveHierarchyIfChanged() {
  const currentSnapshot = buildHierarchySnapshot();
  if (currentSnapshot === hierarchyState.baselineSnapshot) {
    showToast('分層儲位資料無任何異動，無需存檔');
    return;
  }

  const unitCode = getActiveHierarchyUnit();
  toggleLoader(true, '正在儲存異動的分層儲位資料...');
  try {
    const res = await fetchBackend('saveFullHierarchy', {
      unitCode,
      areas: JSON.stringify(hierarchyState.areas || []),
      tables: JSON.stringify(hierarchyState.tables || []),
      locations: JSON.stringify(hierarchyState.locations || []),
      segments: JSON.stringify(hierarchyState.segments || [])
    });
    toggleLoader(false);
    if (!res || !res.success) {
      alert('存檔失敗：' + (res?.message || '未知錯誤'));
      return;
    }
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    showToast('已儲存異動資料');
  } catch (err) {
    toggleLoader(false);
    alert('存檔異常：' + err.message);
  }
}

export async function deleteHierarchyArea(areaId) {
  if (!areaId || !confirm(`確定要刪除區域 [${areaId}] 嗎？`)) return;
  const unitCode = getActiveHierarchyUnit();
  const res = await fetchBackend('deleteAreaRecord', { unitCode, areaId });
  if (!res || !res.success) return alert('刪除區域失敗：' + (res?.message || '未知錯誤'));
  if (hierarchyState.selectedAreaId === areaId) hierarchyState.selectedAreaId = '';
  await loadHierarchyMaintenance(true);
  showToast('已刪除區域');
}

export async function deleteHierarchyTable(tableId) {
  if (!tableId || !confirm(`確定要刪除盤點表 [${tableId}] 嗎？`)) return;
  const unitCode = getActiveHierarchyUnit();
  const res = await fetchBackend('deleteTableRecord', { unitCode, tableId });
  if (!res || !res.success) return alert('刪除盤點表失敗：' + (res?.message || '未知錯誤'));
  if (hierarchyState.selectedTableId === tableId) hierarchyState.selectedTableId = '';
  await loadHierarchyMaintenance(true);
  showToast('已刪除盤點表');
}
