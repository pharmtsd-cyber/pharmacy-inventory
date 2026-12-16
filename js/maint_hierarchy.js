import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';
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
  selectedLocCodes: new Set(),
  baselineSnapshot: '',
  dragLocOrderSnapshot: []
};

let hierDrugMasterCache = [];
let draggingLocCode = null;

function getActiveHierarchyUnit() {
  const sel = document.getElementById('hier-unit-select');
  if (sel && sel.value) return String(sel.value).trim().toUpperCase();
  if (session && session.unitCode) return String(session.unitCode).trim().toUpperCase();
  return hierarchyState.unitCode || unitPrefix;
}

function normalizeLocForCompare(loc) {
  return {
    loc_code: String(loc.loc_code || '').trim().toUpperCase(),
    table_id: String(loc.table_id || '').trim().toUpperCase(),
    segment_no: Number(loc.segment_no) || 0,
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
    x.segment_no === y.segment_no &&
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

export function updateDirtyBadge() {
  const badge = document.getElementById('hier-dirty-badge');
  if (!badge) return;
  badge.classList.toggle('d-none', !hasUnsavedHierarchyChanges());
}

export function confirmLeaveHierarchy() {
  if (!hasUnsavedHierarchyChanges()) return true;
  return confirm('分層儲位維護尚有未存檔的變更，確定要離開嗎？');
}

export async function openHierarchyWithAuth() {
  return initHierarchyMaintenance();
}

export async function initHierarchyMaintenance() {
  switchView('view-maintenance');
  const titleEl = document.getElementById('maint-dept-title');
  const unitCode = getActiveHierarchyUnit();
  if (titleEl) {
    titleEl.innerHTML = `<i class="bi bi-diagram-3"></i> 分層儲位維護 (${unitCode})`;
  }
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
      renderHierarchyUI();
      return;
    }

    hierarchyState.areas = res.areas || [];
    hierarchyState.tables = res.tables || [];
    hierarchyState.locations = (res.locations || []).map(l => ({
      ...l,
      segment_no: Number(l.segment_no) || 0
    }));
    hierarchyState.segments = res.segments || [];
    hierarchyState.selectedLocCodes.clear();

    if (Array.isArray(res.drugMaster) && res.drugMaster.length > 0) {
      hierDrugMasterCache = res.drugMaster.map(d => ({
        invCode: String(d.inv_code || d.invCode || d.code || '').trim(),
        priceCode: String(d.price_code || d.priceCode || '').trim(),
        name: String(d.drug_name || d.drugName || d.name || '').trim()
      })).filter(d => d.invCode || d.name);
    }

    if (!hierarchyState.selectedAreaId && hierarchyState.areas.length > 0) {
      hierarchyState.selectedAreaId = hierarchyState.areas[0].area_id;
    }
    if (!hierarchyState.selectedTableId && hierarchyState.tables.length > 0) {
      const matched = hierarchyState.tables.find(t => String(t.area_code) === String(hierarchyState.selectedAreaId));
      hierarchyState.selectedTableId = matched ? matched.table_id : hierarchyState.tables[0].table_id;
    }

    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    renderHierarchyUI();
    if (!silent) showToast('已載入最新分層儲位資料');
  } catch (err) {
    if (!silent) toggleLoader(false);
    alert('載入分層儲位異常：' + err.message);
    renderHierarchyUI();
  }
}

export function renderHierarchyUI() {
  renderHierarchyAreas();
  renderHierarchyTables();
  renderHierarchySegmentsAndLocations();
  renderHierBatchMoveControls();
  updateDirtyBadge();
}

function renderHierarchyAreas() {
  const container = document.getElementById('hier-area-list');
  if (!container) return;
  if (!hierarchyState.areas.length) {
    container.innerHTML = '<div class="text-muted small p-3 text-center">尚無區域資料，請點選右上角「+ 新增區域」</div>';
    return;
  }

  container.innerHTML = hierarchyState.areas.map(a => {
    const aId = String(a.area_id || '').trim();
    const active = aId === String(hierarchyState.selectedAreaId || '');
    return `
      <div class="list-group-item list-group-item-action d-flex justify-content-between align-items-center py-2 ${active ? 'active fw-bold' : ''}"
           style="cursor:pointer;" onclick="selectHierarchyArea('${aId}')">
        <div class="text-truncate">
          <span class="badge ${active ? 'bg-light text-dark' : 'bg-secondary'} me-1">${a.area_code || aId}</span>
          <span>${a.area_name || ''}</span>
        </div>
        <div class="d-flex gap-1 ms-1">
          <button type="button" class="btn btn-sm ${active ? 'btn-light' : 'btn-outline-secondary'} py-0 px-1"
                  onclick="event.stopPropagation(); openAreaModal('${aId}')">編輯</button>
          <button type="button" class="btn btn-sm ${active ? 'btn-warning text-dark' : 'btn-outline-danger'} py-0 px-1"
                  onclick="event.stopPropagation(); deleteHierarchyArea('${aId}')">刪除</button>
        </div>
      </div>`;
  }).join('');
}

export function selectHierarchyArea(areaId) {
  hierarchyState.selectedAreaId = areaId;
  const matchedTbl = (hierarchyState.tables || []).find(t => String(t.area_code) === String(areaId));
  hierarchyState.selectedTableId = matchedTbl ? matchedTbl.table_id : '';
  hierarchyState.selectedLocCodes.clear();
  renderHierarchyUI();
}

function renderHierarchyTables() {
  const container = document.getElementById('hier-table-list');
  if (!container) return;
  const list = hierarchyState.selectedAreaId
    ? (hierarchyState.tables || []).filter(t => String(t.area_code) === String(hierarchyState.selectedAreaId))
    : (hierarchyState.tables || []);

  if (!list.length) {
    container.innerHTML = '<div class="text-muted small py-3 text-center">此區域尚無盤點表，請點選「+ 新增盤點表」</div>';
    return;
  }

  container.innerHTML = list.map(t => {
    const tId = String(t.table_id || '').trim();
    const active = tId === String(hierarchyState.selectedTableId || '');
    const locCnt = (hierarchyState.locations || []).filter(l => String(l.table_id) === tId).length;
    return `
      <div class="card mb-2 border ${active ? 'border-primary shadow-sm bg-light' : 'border-light-subtle bg-white'}"
           style="cursor:pointer;" onclick="selectHierarchyTable('${tId}')">
        <div class="card-body p-2 d-flex justify-content-between align-items-center">
          <div>
            <span class="badge ${active ? 'bg-primary' : 'bg-info text-dark'} me-1">${tId}</span>
            <span class="${active ? 'fw-bold text-primary' : 'fw-bold text-dark'}">${t.table_name || ''}</span>
            <span class="badge bg-secondary ms-1">${locCnt} 儲位</span>
          </div>
          <div class="d-flex gap-1">
            <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-1"
                    onclick="event.stopPropagation(); openTableModal('${tId}')">編輯</button>
            <button type="button" class="btn btn-sm btn-outline-danger py-0 px-1"
                    onclick="event.stopPropagation(); deleteHierarchyTable('${tId}')">刪除</button>
          </div>
        </div>
      </div>`;
  }).join('');
}

export function selectHierarchyTable(tableId) {
  hierarchyState.selectedTableId = tableId;
  hierarchyState.selectedLocCodes.clear();
  renderHierarchySegmentsAndLocations();
  renderHierBatchMoveControls();
}

function renderHierarchySegmentsAndLocations() {
  const container = document.getElementById('hier-segments-container');
  const headerEl = document.getElementById('hier-loc-header');
  if (!container) return;

  const tId = String(hierarchyState.selectedTableId || '').trim();
  const curTable = (hierarchyState.tables || []).find(t => String(t.table_id) === tId);
  if (headerEl) {
    headerEl.innerText = curTable ? `第三層：${curTable.table_name || tId} (${tId})` : '第三層：分段框與儲位';
  }

  const kw = (document.getElementById('hier-loc-search')?.value || '').toLowerCase().trim();
  let tableLocs = tId
    ? (hierarchyState.locations || []).filter(l => String(l.table_id) === tId)
    : (hierarchyState.locations || []);

  if (kw) {
    tableLocs = tableLocs.filter(l =>
      (`${l.loc_code || ''} ${l.drug_code || ''} ${l.drug_name || ''} ${l.monthly_desc || ''} ${l.drug_remark || ''} ${l.daily_notice || ''}`)
        .toLowerCase()
        .includes(kw)
    );
  }

  const tableSegs = (hierarchyState.segments || [])
    .filter(s => !tId || String(s.table_id) === tId)
    .sort((a, b) => (Number(a.segment_no) || 0) - (Number(b.segment_no) || 0));

  const segNoSet = new Set([0, ...tableSegs.map(s => Number(s.segment_no) || 1), ...tableLocs.map(l => Number(l.segment_no) || 0)]);
  const sortedSegNos = Array.from(segNoSet).sort((a, b) => a - b);

  if (!tableLocs.length && !tableSegs.length) {
    container.innerHTML = '<div class="text-muted small py-4 text-center">此盤點表尚無分段框與儲位資料</div>';
    return;
  }

  container.innerHTML = sortedSegNos.map(segNo => {
    const segMeta = tableSegs.find(s => (Number(s.segment_no) || 1) === segNo);
    const segTitle = segNo === 0 ? '未分段 (POOL)' : (segMeta?.segment_name ? `分段 ${segNo}：${segMeta.segment_name}` : `分段 ${segNo}`);
    const locsInSeg = tableLocs.filter(l => (Number(l.segment_no) || 0) === segNo);

    const rowsHtml = locsInSeg.map((loc, idx) => {
      const code = String(loc.loc_code || '').trim().toUpperCase();
      const checked = hierarchyState.selectedLocCodes.has(code) ? 'checked' : '';
      return `
        <tr draggable="true" data-loc-code="${code}"
            ondragstart="onHierarchyRowDragStart(event, '${code}')"
            ondragover="onHierarchyRowDragOver(event)"
            ondrop="onHierarchyRowDrop(event, '${code}')">
          <td class="text-center">
            <input type="checkbox" class="form-check-input" ${checked} onchange="toggleHierLocCheck('${code}', this.checked)">
          </td>
          <td class="text-center text-secondary small" style="cursor:grab;" title="拖拉調整順序">
            <i class="bi bi-grip-vertical"></i>${idx + 1}
          </td>
          <td class="fw-bold text-nowrap small">${code}</td>
          <td class="small">
            <div class="fw-bold text-dark">${loc.drug_name || ''}</div>
            <div class="text-muted" style="font-size:0.75rem;">${loc.drug_code || ''}</div>
          </td>
          <td>
            <input type="text" class="form-control form-control-sm mb-1" id="hier-desc-${code}"
                   value="${escapeAttr(loc.monthly_desc || '')}" placeholder="盤點說明" oninput="updateDirtyBadge()">
            <input type="text" class="form-control form-control-sm mb-1" id="hier-remark-${code}"
                   value="${escapeAttr(loc.drug_remark || '')}" placeholder="藥品備註" oninput="updateDirtyBadge()">
            <input type="text" class="form-control form-control-sm" id="hier-notice-${code}"
                   value="${escapeAttr(loc.daily_notice || '')}" placeholder="盤點注意" oninput="updateDirtyBadge()">
          </td>
          <td class="text-center text-nowrap">
            <button type="button" class="btn btn-sm btn-success fw-bold mb-1 py-0 px-2 d-block w-100"
                    onclick="saveSingleLocationEdit('${code}')">存此筆</button>
            <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 mb-1 d-block w-100"
                    onclick="openLocEditModal('${code}')">詳編</button>
            <button type="button" class="btn btn-sm btn-outline-danger py-0 px-2 d-block w-100"
                    onclick="deleteSingleLocation('${code}')">刪除</button>
          </td>
        </tr>`;
    }).join('');

    return `
      <div class="card mb-2 border border-secondary-subtle bg-white">
        <div class="card-header bg-light py-1 px-2 d-flex justify-content-between align-items-center">
          <span class="small fw-bold text-dark">${segTitle}</span>
          <span class="badge bg-secondary">${locsInSeg.length} 筆</span>
        </div>
        <div class="table-responsive">
          <table class="table table-sm table-bordered align-middle mb-0">
            <thead class="table-light small">
              <tr>
                <th class="text-center" style="width:34px;">選</th>
                <th class="text-center" style="width:46px;">序</th>
                <th>儲位碼</th>
                <th>藥品</th>
                <th>說明 / 備註 / 注意</th>
                <th class="text-center" style="width:74px;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="6" class="text-center text-muted small py-2">此分段目前無儲位</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
  }).join('');
}

function renderHierBatchMoveControls() {
  const bar = document.getElementById('hier-batch-move-bar');
  const countBadge = document.getElementById('hier-checked-count');
  const tblSel = document.getElementById('hier-batch-target-table');
  if (!bar) return;

  const cnt = hierarchyState.selectedLocCodes.size;
  if (countBadge) countBadge.innerText = `已選 ${cnt} 個儲位`;
  bar.classList.toggle('d-none', cnt === 0);

  if (tblSel && (hierarchyState.tables || []).length > 0) {
    const prev = tblSel.value || hierarchyState.selectedTableId || '';
    tblSel.innerHTML = (hierarchyState.tables || []).map(t =>
      `<option value="${t.table_id}">${t.table_id} - ${t.table_name || ''}</option>`
    ).join('');
    if (prev) tblSel.value = prev;
    syncHierBatchTargetSegments();
  }
}

export function toggleHierLocCheck(locCode, checked) {
  const code = String(locCode || '').trim().toUpperCase();
  if (!code) return;
  if (checked) hierarchyState.selectedLocCodes.add(code);
  else hierarchyState.selectedLocCodes.delete(code);
  renderHierBatchMoveControls();
}

export function toggleSelectAllHierLocs(selectAll) {
  const tId = String(hierarchyState.selectedTableId || '').trim();
  const list = tId
    ? (hierarchyState.locations || []).filter(l => String(l.table_id) === tId)
    : (hierarchyState.locations || []);

  if (selectAll) {
    list.forEach(l => {
      const code = String(l.loc_code || '').trim().toUpperCase();
      if (code) hierarchyState.selectedLocCodes.add(code);
    });
  } else {
    hierarchyState.selectedLocCodes.clear();
  }
  renderHierarchySegmentsAndLocations();
  renderHierBatchMoveControls();
}

export function syncHierBatchTargetSegments() {
  const tblSel = document.getElementById('hier-batch-target-table');
  const segSel = document.getElementById('hier-batch-target-seg');
  if (!tblSel || !segSel) return;
  const targetTableId = tblSel.value;
  const segs = (hierarchyState.segments || []).filter(s => String(s.table_id) === String(targetTableId));
  const options = ['<option value="0">0 (未分段 POOL)</option>'];
  segs.forEach(s => {
    options.push(`<option value="${s.segment_no}">${s.segment_no} (${s.segment_name || '分段'})</option>`);
  });
  segSel.innerHTML = options.join('');
}

export async function batchMoveSelectedHierLocs() {
  const targetTableId = document.getElementById('hier-batch-target-table')?.value || '';
  const targetSegNo = Number(document.getElementById('hier-batch-target-seg')?.value) || 0;
  if (!targetTableId || hierarchyState.selectedLocCodes.size === 0) return;

  hierarchyState.locations = (hierarchyState.locations || []).map(l => {
    const code = String(l.loc_code || '').trim().toUpperCase();
    if (hierarchyState.selectedLocCodes.has(code)) {
      return { ...l, table_id: targetTableId, segment_no: targetSegNo };
    }
    return l;
  });
  hierarchyState.selectedLocCodes.clear();
  renderHierarchyUI();
  await saveHierarchyIfChanged();
}

export function onHierSearchInput() {
  const input = document.getElementById('hier-loc-search');
  const dropdown = document.getElementById('hier-search-dropdown');
  const kw = (input?.value || '').toLowerCase().trim();

  renderHierarchySegmentsAndLocations();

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
  renderHierarchySegmentsAndLocations();
}

async function ensureHierDrugMasterLoaded() {
  if (Array.isArray(hierDrugMasterCache) && hierDrugMasterCache.length > 0) {
    return hierDrugMasterCache;
  }
  try {
    const res = await fetchBackend('getDrugMasterCatalog', {});
    const list = Array.isArray(res) ? res : (res?.drugs || res?.masterList || res?.records || []);
    hierDrugMasterCache = list.map(d => ({
      invCode: String(d.inv_code || d.invCode || d.code || '').trim(),
      priceCode: String(d.price_code || d.priceCode || '').trim(),
      name: String(d.drug_name || d.drugName || d.name || '').trim()
    })).filter(d => d.invCode || d.name);
  } catch (e) {
    hierDrugMasterCache = [];
  }
  return hierDrugMasterCache;
}

export async function handleLocDrugFuzzySearch() {
  const input = document.getElementById('l-drug-search');
  const dropdown = document.getElementById('l-drug-dropdown');
  if (!input || !dropdown) return;

  const kw = input.value.toLowerCase().trim();
  if (!kw) {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
    return;
  }

  const master = await ensureHierDrugMasterLoaded();
  const terms = kw.split(/\s+/).filter(Boolean);
  const matches = master
    .filter(d => {
      const hay = `${d.invCode} ${d.priceCode} ${d.name}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    })
    .slice(0, 15);

  if (!matches.length) {
    dropdown.innerHTML = '<div class="p-2 text-muted small">查無相符藥品</div>';
    dropdown.style.display = 'block';
    return;
  }

  dropdown.innerHTML = matches.map(d => {
    const safeInv = d.invCode.replace(/'/g, "\\'");
    const safeName = d.name.replace(/'/g, "\\'");
    return `
      <div class="search-dropdown-item" onclick="selectLocDrugCandidate('${safeInv}', '${safeName}')">
        <div class="fw-bold text-academic">${d.name}</div>
        <div class="small text-muted">加P碼: ${d.invCode || '-'} ｜ 批價碼: ${d.priceCode || '-'}</div>
      </div>`;
  }).join('');
  dropdown.style.display = 'block';
}

export function selectLocDrugCandidate(invCode, drugName) {
  const codeEl = document.getElementById('l-drug-code');
  const nameEl = document.getElementById('l-drug-name');
  const searchEl = document.getElementById('l-drug-search');
  const dropdown = document.getElementById('l-drug-dropdown');
  if (codeEl) codeEl.value = invCode || '';
  if (nameEl) nameEl.value = drugName || '';
  if (searchEl) searchEl.value = drugName ? `${drugName} (${invCode})` : (invCode || '');
  if (dropdown) {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
  }
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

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
  moved.segment_no = Number(allLocs[dstIdx]?.segment_no ?? moved.segment_no) || 0;
  allLocs.splice(dstIdx, 0, moved);
  hierarchyState.locations = allLocs;
  renderHierarchySegmentsAndLocations();
  updateDirtyBadge();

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
    updateDirtyBadge();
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
    hierarchyState.selectedLocCodes.delete(code);
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    renderHierarchyUI();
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
    updateDirtyBadge();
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
    return false;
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
      return false;
    }
    hierarchyState.baselineSnapshot = buildHierarchySnapshot();
    syncDragSnapshot();
    updateDirtyBadge();
    showToast('已儲存異動資料');
    return true;
  } catch (err) {
    toggleLoader(false);
    alert('存檔異常：' + err.message);
    return false;
  }
}

export async function saveHierarchyManual() {
  hierarchyState.locations = (hierarchyState.locations || []).map(loc => {
    const code = String(loc.loc_code || '').trim().toUpperCase();
    return {
      ...loc,
      monthly_desc: (document.getElementById(`hier-desc-${code}`)?.value ?? loc.monthly_desc ?? '').trim(),
      drug_remark: (document.getElementById(`hier-remark-${code}`)?.value ?? loc.drug_remark ?? '').trim(),
      daily_notice: (document.getElementById(`hier-notice-${code}`)?.value ?? loc.daily_notice ?? '').trim()
    };
  });
  await saveHierarchyIfChanged();
}

export function runAutoEncodeHierarchy() {
  const tId = String(hierarchyState.selectedTableId || '').trim();
  const locs = (hierarchyState.locations || []).filter(l => !tId || String(l.table_id) === tId);
  if (!locs.length) return showToast('目前沒有可自動編碼的儲位');

  let seq = 1;
  hierarchyState.locations = (hierarchyState.locations || []).map(l => {
    if (tId && String(l.table_id) !== tId) return l;
    if (l.is_locked) return l;
    const prefix = `${tId || l.table_id || 'LOC'}${String(Number(l.segment_no) || 0)}`;
    const nextCode = `${prefix}${String(seq++).padStart(3, '0')}`;
    return { ...l, loc_code: nextCode };
  });
  renderHierarchySegmentsAndLocations();
  updateDirtyBadge();
  showToast('已完成自動編碼，請按「存檔並更新」寫入');
}

export function createNewSegmentBox() {
  const tId = String(hierarchyState.selectedTableId || '').trim();
  if (!tId) return alert('請先選擇盤點表');
  const nextNo = Math.max(0, ...(hierarchyState.segments || []).filter(s => String(s.table_id) === tId).map(s => Number(s.segment_no) || 0)) + 1;
  const name = prompt(`輸入分段 ${nextNo} 名稱：`, `分段 ${nextNo}`);
  if (name === null) return;
  hierarchyState.segments.push({
    segment_id: `${tId}_SEG_${nextNo}_${Date.now()}`,
    table_id: tId,
    segment_no: nextNo,
    segment_name: name.trim() || `分段 ${nextNo}`
  });
  renderHierarchySegmentsAndLocations();
  updateDirtyBadge();
}

export function createNewTableSegmentBox() {
  createNewSegmentBox();
}

export function openAreaModal(areaId = '') {
  const found = (hierarchyState.areas || []).find(a => String(a.area_id) === String(areaId));
  document.getElementById('a-editing-id').value = found ? found.area_id : '';
  document.getElementById('a-area-code').value = found ? (found.area_code || '') : '';
  document.getElementById('a-area-id').value = found ? (found.area_id || '') : '';
  document.getElementById('a-area-name').value = found ? (found.area_name || '') : '';
  document.getElementById('a-area-desc').value = found ? (found.area_desc || '') : '';
  document.getElementById('a-is-locked').checked = !!(found && found.is_locked);
  new window.bootstrap.Modal(document.getElementById('areaEditModal')).show();
}

export function syncAreaIdPreview() {
  const code = (document.getElementById('a-area-code')?.value || '').trim().toUpperCase();
  const idEl = document.getElementById('a-area-id');
  const editing = document.getElementById('a-editing-id')?.value;
  if (idEl && !editing && code) {
    idEl.value = `${getActiveHierarchyUnit()}${code}`;
  }
}

export function submitAreaEdit() {
  const editingId = (document.getElementById('a-editing-id')?.value || '').trim();
  const areaCode = (document.getElementById('a-area-code')?.value || '').trim().toUpperCase();
  const areaId = (document.getElementById('a-area-id')?.value || '').trim().toUpperCase() || `${getActiveHierarchyUnit()}${areaCode}`;
  const areaName = (document.getElementById('a-area-name')?.value || '').trim();
  const areaDesc = (document.getElementById('a-area-desc')?.value || '').trim();
  const isLocked = document.getElementById('a-is-locked')?.checked ? 1 : 0;
  if (!areaId || !areaName) return alert('請填寫區域編號與區域名稱');

  const record = { area_id: areaId, area_code: areaCode, area_name: areaName, area_desc: areaDesc, is_locked: isLocked };
  const idx = (hierarchyState.areas || []).findIndex(a => String(a.area_id) === (editingId || areaId));
  if (idx > -1) hierarchyState.areas[idx] = record;
  else hierarchyState.areas.push(record);
  hierarchyState.selectedAreaId = areaId;

  window.bootstrap.Modal.getInstance(document.getElementById('areaEditModal'))?.hide();
  renderHierarchyUI();
  updateDirtyBadge();
}

export function openTableModal(tableId = '') {
  const areaId = String(hierarchyState.selectedAreaId || '').trim();
  if (!areaId && !tableId) return alert('請先選擇左側區域');
  const found = (hierarchyState.tables || []).find(t => String(t.table_id) === String(tableId));
  document.getElementById('t-editing-id').value = found ? found.table_id : '';
  document.getElementById('t-area-id').value = found ? (found.area_code || areaId) : areaId;
  document.getElementById('t-table-code').value = found ? (found.table_code || '') : '';
  document.getElementById('t-table-id').value = found ? (found.table_id || '') : '';
  document.getElementById('t-table-name').value = found ? (found.table_name || '') : '';
  document.getElementById('t-table-desc').value = found ? (found.table_desc || '') : '';
  document.getElementById('t-is-locked').checked = !!(found && found.is_locked);
  new window.bootstrap.Modal(document.getElementById('tableEditModal')).show();
}

export function syncTableIdPreview() {
  const code = (document.getElementById('t-table-code')?.value || '').trim().toUpperCase();
  const areaId = (document.getElementById('t-area-id')?.value || '').trim().toUpperCase();
  const idEl = document.getElementById('t-table-id');
  const editing = document.getElementById('t-editing-id')?.value;
  if (idEl && !editing && code) {
    idEl.value = `${areaId}${code}`;
  }
}

export function submitTableEdit() {
  const editingId = (document.getElementById('t-editing-id')?.value || '').trim();
  const areaCode = (document.getElementById('t-area-id')?.value || '').trim().toUpperCase();
  const tableCode = (document.getElementById('t-table-code')?.value || '').trim().toUpperCase();
  const tableId = (document.getElementById('t-table-id')?.value || '').trim().toUpperCase() || `${areaCode}${tableCode}`;
  const tableName = (document.getElementById('t-table-name')?.value || '').trim();
  const tableDesc = (document.getElementById('t-table-desc')?.value || '').trim();
  const isLocked = document.getElementById('t-is-locked')?.checked ? 1 : 0;
  if (!tableId || !tableName) return alert('請填寫盤點表編號與名稱');

  const record = { table_id: tableId, area_code: areaCode, table_code: tableCode, table_name: tableName, table_desc: tableDesc, is_locked: isLocked };
  const idx = (hierarchyState.tables || []).findIndex(t => String(t.table_id) === (editingId || tableId));
  if (idx > -1) hierarchyState.tables[idx] = record;
  else hierarchyState.tables.push(record);
  hierarchyState.selectedTableId = tableId;

  window.bootstrap.Modal.getInstance(document.getElementById('tableEditModal'))?.hide();
  renderHierarchyUI();
  updateDirtyBadge();
}

export async function openLocEditModal(locCode = '') {
  const tId = String(hierarchyState.selectedTableId || '').trim();
  if (!tId && !locCode) return alert('請先選擇盤點表');
  await ensureHierDrugMasterLoaded();
  const found = (hierarchyState.locations || []).find(l => String(l.loc_code || '').trim().toUpperCase() === String(locCode || '').trim().toUpperCase());
  document.getElementById('l-editing-code').value = found ? found.loc_code : '';
  document.getElementById('l-table-id').value = found ? (found.table_id || tId) : tId;
  document.getElementById('l-loc-code').value = found ? (found.loc_code || '') : '';
  document.getElementById('l-segment-no').value = found ? (Number(found.segment_no) || 0) : 0;
  document.getElementById('l-is-locked').checked = !!(found && found.is_locked);
  document.getElementById('l-drug-search').value = '';
  const dropdown = document.getElementById('l-drug-dropdown');
  if (dropdown) {
    dropdown.style.display = 'none';
    dropdown.innerHTML = '';
  }
  document.getElementById('l-drug-code').value = found ? (found.drug_code || '') : '';
  document.getElementById('l-drug-name').value = found ? (found.drug_name || '') : '';
  document.getElementById('l-monthly-desc').value = found ? (found.monthly_desc || '') : '';
  document.getElementById('l-drug-remark').value = found ? (found.drug_remark || '') : '';
  document.getElementById('l-daily-notice').value = found ? (found.daily_notice || '') : '';
  new window.bootstrap.Modal(document.getElementById('locEditModal')).show();
}

export async function submitLocEdit() {
  const editingCode = (document.getElementById('l-editing-code')?.value || '').trim().toUpperCase();
  const tableId = (document.getElementById('l-table-id')?.value || '').trim().toUpperCase();
  const locCode = (document.getElementById('l-loc-code')?.value || '').trim().toUpperCase();
  const segmentNo = Number(document.getElementById('l-segment-no')?.value) || 0;
  const isLocked = document.getElementById('l-is-locked')?.checked ? 1 : 0;
  const drugCode = (document.getElementById('l-drug-code')?.value || '').trim();
  const drugName = (document.getElementById('l-drug-name')?.value || '').trim();
  const monthlyDesc = (document.getElementById('l-monthly-desc')?.value || '').trim();
  const drugRemark = (document.getElementById('l-drug-remark')?.value || '').trim();
  const dailyNotice = (document.getElementById('l-daily-notice')?.value || '').trim();
  if (!locCode) return alert('請輸入儲位碼');

  const record = {
    loc_code: locCode,
    table_id: tableId,
    segment_no: segmentNo,
    is_locked: isLocked,
    drug_code: drugCode,
    drug_name: drugName,
    monthly_desc: monthlyDesc,
    drug_remark: drugRemark,
    daily_notice: dailyNotice
  };

  const idx = (hierarchyState.locations || []).findIndex(l => String(l.loc_code || '').trim().toUpperCase() === (editingCode || locCode));
  if (idx > -1) hierarchyState.locations[idx] = { ...hierarchyState.locations[idx], ...record };
  else hierarchyState.locations.push(record);

  window.bootstrap.Modal.getInstance(document.getElementById('locEditModal'))?.hide();
  renderHierarchySegmentsAndLocations();
  updateDirtyBadge();

  if (editingCode) {
    await saveSingleLocationEdit(locCode);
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
