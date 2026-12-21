import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';
import { session, DEPT_NAME, currentDept } from './config.js';

const UNIT_PREFIX_MAP = { opd: 'BA', ipd: 'BF', erd: 'BE', comp: 'BG' };
const unitPrefix = UNIT_PREFIX_MAP[currentDept] || 'BF';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const AREA_SEG_PREFIX = 'AREA::';

let drugMasterSelectList = [];
let hierAreas = [];
let hierTables = [];
let hierLocations = [];
let hierSegments = [];
let selectedAreaId = null;
let selectedTableId = null;
let selectedTableSegmentNo = 0; // 第二層目前選中的新增分段 (0 = POOL)
let selectedSegmentNo = 0;      // 第三層目前選中的新增分段 (0 = POOL)
let areaSortable = null;
let areaModalInstance = null;
let tableModalInstance = null;
let locModalInstance = null;
let hasUnsavedHierChanges = false;
let selectedHierLocCodes = new Set();

const collapsedTableSegs = new Set();
const collapsedLocSegs = new Set();

// 依目前所在單位（opd / ipd / erd / comp）對應驗證「網站權限管理」的分層儲位維護規則
export async function openHierarchyWithAuth() {
  const userId = session?.userId || session?.id || sessionStorage.getItem('userId') || '';
  if (!userId) return alert('請先登入員工編號');

  const portalKey = `hierarchy_${currentDept || 'ipd'}`;
  toggleLoader(true, '正在驗證權限...');
  try {
    const res = await fetchBackend('checkLogin', { id: userId, portalKey });
    toggleLoader(false);
    if (!res || !res.success) {
      return alert(res?.message || `權限不足，無法進入【${DEPT_NAME}】分層儲位維護`);
    }
    initHierarchyMaintenance();
  } catch (err) {
    toggleLoader(false);
    alert('權限驗證失敗：' + err.message);
  }
}

export function toggleTableSegCollapse(segNo) {
  const key = `${selectedAreaId}_${segNo}`;
  if (collapsedTableSegs.has(key)) collapsedTableSegs.delete(key);
  else collapsedTableSegs.add(key);
  renderTablesColumn();
}

export function toggleLocSegCollapse(segNo) {
  const key = `${selectedTableId}_${segNo}`;
  if (collapsedLocSegs.has(key)) collapsedLocSegs.delete(key);
  else collapsedLocSegs.add(key);
  renderLocationsColumn();
}

// 跨層拖拉狀態（子層拖拉至父層）
let draggingTableId = null;
let draggingLocCode = null;
let droppedOnParent = false;

function segNoToLetter(segNo) {
  const n = Number(segNo) || 0;
  return n > 0 ? (ALPHABET[n - 1] || 'Z') : '0';
}

function findNextAvailableAreaCode(usedIdsSet) {
  for (let i = 0; i < ALPHABET.length; i++) {
    const code = ALPHABET[i];
    const id = `${unitPrefix}${code}`.toUpperCase();
    if (!usedIdsSet.has(id)) return { code, id };
  }
  return { code: 'Z', id: `${unitPrefix}Z` };
}

function findNextAvailableTableCodeInSeg(areaId, segNo, usedIdsSet, startMinorIdx = 0) {
  const majorChar = segNoToLetter(segNo);
  let min = startMinorIdx;
  while (min < ALPHABET.length) {
    const tCode = `${majorChar}${ALPHABET[min]}`;
    const tId = `${areaId}${tCode}`.toUpperCase();
    if (!usedIdsSet.has(tId)) {
      return { tCode, tId, nextMinor: min + 1 };
    }
    min++;
  }
  return { tCode: `${majorChar}Z`, tId: `${areaId}${majorChar}Z`.toUpperCase(), nextMinor: ALPHABET.length };
}

function findNextAvailableLocCode(tableId, segNo, usedLocSet, startSeq = 1) {
  const segChar = String(Math.max(0, Math.min(9, Number(segNo) || 0)));
  let seq = startSeq;
  while (seq <= 999) {
    const posStr = String(seq).padStart(3, '0');
    const code = `${tableId}${segChar}${posStr}`.toUpperCase();
    if (!usedLocSet.has(code)) {
      return { locCode: code, posStr, nextSeq: seq + 1 };
    }
    seq++;
  }
  return { locCode: `${tableId}${segChar}999`.toUpperCase(), posStr: '999', nextSeq: 1000 };
}

function setHierDirtyState(isDirty) {
  hasUnsavedHierChanges = isDirty;
  const badge = document.getElementById('hier-dirty-badge');
  const saveBtn = document.getElementById('btn-hier-manual-save');
  if (badge) badge.classList.toggle('d-none', !isDirty);
  if (saveBtn) {
    saveBtn.className = isDirty
      ? 'btn btn-danger btn-sm fw-bold shadow-sm'
      : 'btn btn-success btn-sm fw-bold shadow-sm';
    saveBtn.innerHTML = isDirty
      ? '<i class="bi bi-exclamation-circle-fill"></i> 存檔並更新*'
      : '<i class="bi bi-cloud-arrow-up"></i> 存檔並更新';
  }
}

export function hasUnsavedHierarchyChanges() {
  return hasUnsavedHierChanges;
}

export function confirmLeaveHierarchy() {
  if (!hasUnsavedHierChanges) return true;
  const ok = confirm('⚠️ 分層儲位維護尚有「未存檔」的排序或編碼變更！\n確定要離開嗎？（未存檔的修改將會遺失）');
  if (ok) setHierDirtyState(false);
  return ok;
}

export function initHierarchyMaintenance() {
  switchView('view-maintenance');
  const titleEl = document.getElementById('maint-dept-title');
  if (titleEl) {
    titleEl.innerHTML = `<i class="bi bi-diagram-3"></i> ${DEPT_NAME}（鎖定前綴：<code>${unitPrefix}</code>）— 分層儲位維護`;
  }
  fetchBackend('getDrugMasterSearchList').then(res => {
    if (res?.success) drugMasterSelectList = res.data || [];
  }).catch(() => {});
  loadHierarchyData();
}

export function loadHierarchyData(silent = false) {
  if (!silent) toggleLoader(true, '載入區域、盤點表、分段與儲位...');
  fetchBackend('getHierarchyData').then(res => {
    if (!silent) toggleLoader(false);
    if (!res || !res.success) return alert('載入失敗：' + (res?.message || '未知錯誤'));

    hierAreas = (res.areas || []).map(a => ({ ...a, is_locked: !!a.is_locked }));
    hierTables = (res.tables || []).map(t => ({
      ...t,
      is_locked: !!t.is_locked,
      is_section_start: Number(t.is_section_start) || 0,
      segment_no: Number(t.is_section_start) || 0
    }));
    hierLocations = (res.locations || []).map(l => ({
      ...l,
      is_locked: !!l.is_locked,
      segment_no: Number(l.row_no) || 0
    }));
    hierSegments = (res.segments || []).map(s => ({
      ...s,
      segment_no: Number(s.segment_no) || 1
    }));

    if (!selectedAreaId || !hierAreas.some(a => a.area_id === selectedAreaId)) {
      selectedAreaId = hierAreas[0]?.area_id || null;
    }
    setHierDirtyState(false);
    renderAreasColumn();
  }).catch(err => {
    if (!silent) toggleLoader(false);
    alert('連線失敗：' + err.message);
  });
}

// 僅供「拖拉排序 / 自動編碼 / 批次移動」使用：標記未存檔，等按「存檔並更新」再批次寫入
function markBatchDirty(toastMsg = '') {
  setHierDirtyState(true);
  renderAreasColumn();
  if (toastMsg) showToast(`${toastMsg}（請點右上角「存檔並更新」寫入）`, 'delete');
}

export function saveHierarchyManual() {
  if (!hasUnsavedHierChanges) {
    showToast('目前無異動資料，無需存檔');
    return;
  }
  toggleLoader(true, '正在存檔並更新分層儲位...');
  const tablesPayload = hierTables.map(t => ({
    ...t,
    is_section_start: Number(t.segment_no ?? t.is_section_start) || 0
  }));

  fetchBackend('saveFullHierarchy', {
    areas: JSON.stringify(hierAreas),
    tables: JSON.stringify(tablesPayload),
    locations: JSON.stringify(hierLocations),
    segments: JSON.stringify(hierSegments)
  }).then(res => {
    toggleLoader(false);
    if (!res || !res.success) return alert('存檔失敗：' + (res?.message || '未知錯誤'));
    setHierDirtyState(false);
    showToast('✅ 已成功存檔並更新！');
    loadHierarchyData(true);
  }).catch(err => {
    toggleLoader(false);
    alert('存檔異常：' + err.message);
  });
}

export function runAutoEncodeHierarchy() {
  if (!selectedTableId) {
    return alert('請先於左側選擇一張盤點表，再執行第三層儲位自動編碼');
  }
  const targetTable = hierTables.find(t => t.table_id === selectedTableId);
  const tblLabel = targetTable ? `${targetTable.table_id} - ${targetTable.table_name}` : selectedTableId;

  if (!confirm(`確定要針對盤點表【${tblLabel}】執行「儲位自動編碼」嗎？\n\n• 僅重編此盤點表底下「未上鎖」的儲位碼\n• 第一層區域、第二層盤點表與其他盤點表皆不受影響\n• 已上鎖 (🔒) 的儲位將維持原碼並自動避開重複\n• 執行後請記得點擊「存檔並更新」寫入資料庫`)) return;

  const otherSegments = hierSegments.filter(s => s.table_id !== selectedTableId);
  const segsForTbl = hierSegments
    .filter(s => s.table_id === selectedTableId && Number(s.segment_no) > 0)
    .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));

  const segNoRemap = {};
  const remappedSegs = segsForTbl.map((segObj, sIdx) => {
    const oldNo = Number(segObj.segment_no);
    const targetSegNo = sIdx + 1;
    segNoRemap[oldNo] = targetSegNo;
    return {
      segment_id: `${selectedTableId}_SEG_${targetSegNo}`,
      unit_code: unitPrefix,
      table_id: selectedTableId,
      segment_no: targetSegNo,
      segment_name: segObj.segment_name || `第 ${targetSegNo} 分段`
    };
  });

  const usedLocCodes = new Set(
    hierLocations
      .filter(l => (l.table_id !== selectedTableId || l.is_locked) && l.loc_code)
      .map(l => String(l.loc_code).toUpperCase())
  );

  const seqBySeg = {};
  let encodedCount = 0;

  hierLocations = hierLocations.map(l => {
    if (l.table_id !== selectedTableId) return l;

    const rawSeg = Number(l.segment_no ?? l.row_no) || 0;
    const mappedSegNo = rawSeg > 0 && segNoRemap[rawSeg] ? segNoRemap[rawSeg] : 0;
    const rowNoStr = String(mappedSegNo);

    if (l.is_locked && l.loc_code) {
      return { ...l, row_no: rowNoStr, segment_no: mappedSegNo, is_locked: true };
    }

    const startSeq = seqBySeg[mappedSegNo] || 1;
    const picked = findNextAvailableLocCode(selectedTableId, mappedSegNo, usedLocCodes, startSeq);
    usedLocCodes.add(picked.locCode);
    seqBySeg[mappedSegNo] = picked.nextSeq;
    if (picked.locCode !== String(l.loc_code || '').toUpperCase() || rowNoStr !== String(l.row_no || '')) {
      encodedCount++;
    }

    return {
      ...l,
      row_no: rowNoStr,
      pos_no: picked.posStr,
      segment_no: mappedSegNo,
      loc_code: picked.locCode,
      is_locked: false
    };
  });

  hierSegments = [...otherSegments, ...remappedSegs];
  if (selectedSegmentNo > 0 && segNoRemap[selectedSegmentNo]) {
    selectedSegmentNo = segNoRemap[selectedSegmentNo];
  }

  if (encodedCount === 0) {
    renderLocationsColumn();
    showToast('所有未上鎖儲位編碼皆已是最新，無異動');
    return;
  }

  setHierDirtyState(true);
  renderLocationsColumn();
  showToast(`已完成【${selectedTableId}】儲位自動編碼（重編 ${encodedCount} 筆），請記得點擊「存檔並更新」`, 'delete');
}

// ==========================================
// 跨層拖拉事件（子層拖拉至父層 -> 進入該父層未分配池）
// ==========================================
export function handleAreaDragOver(e) {
  if (!draggingTableId) return;
  e.preventDefault();
  e.currentTarget.classList.add('border-warning', 'border-3');
}

export function handleAreaDragLeave(e) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
}

export function handleAreaDrop(e, targetAreaId) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
  if (!draggingTableId) return;
  e.preventDefault();
  const t = hierTables.find(x => x.table_id === draggingTableId);
  if (t && t.area_code !== targetAreaId) {
    droppedOnParent = true;
    t.area_code = targetAreaId;
    t.segment_no = 0;
    t.is_section_start = 0;
    if (selectedTableId === t.table_id) selectedTableId = null;
    draggingTableId = null;
    markBatchDirty(`已將盤點表移至區域 ${targetAreaId} 的未分配池 (POOL)`);
  }
}

export function handleTableDragOver(e) {
  if (!draggingLocCode) return;
  e.preventDefault();
  e.currentTarget.classList.add('border-warning', 'border-3');
}

export function handleTableDragLeave(e) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
}

export function handleTableDrop(e, targetTableId) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
  if (!draggingLocCode) return;
  e.preventDefault();
  const l = hierLocations.find(x => x.loc_code === draggingLocCode);
  if (l && l.table_id !== targetTableId) {
    droppedOnParent = true;
    l.table_id = targetTableId;
    l.segment_no = 0;
    l.row_no = '0';
    draggingLocCode = null;
    markBatchDirty(`已將儲位移至盤點表 ${targetTableId} 的未分配池 (POOL)`);
  }
}

// ==========================================
// 第一層：區域
// ==========================================
let activeHierSearchTarget = null;

function getHierSearchKeyword() {
  const el = document.getElementById('hier-loc-search');
  return String(el?.value || '').trim().toLowerCase();
}

function hideHierSearchDropdown() {
  const dd = document.getElementById('hier-search-dropdown');
  if (dd) dd.style.display = 'none';
}

function getHierarchySearchMatches() {
  if (!activeHierSearchTarget) {
    return { active: false, matchedAreaIds: null, matchedTableIds: null, matchedLocCodes: null };
  }

  const tableMap = {};
  for (const t of hierTables) tableMap[t.table_id] = t;

  const matchedAreaIds = new Set();
  const matchedTableIds = new Set();
  const matchedLocCodes = new Set();

  const targetDrug = String(activeHierSearchTarget.drugCode || '').trim().toLowerCase();
  const targetLoc = String(activeHierSearchTarget.locCode || '').trim().toLowerCase();

  for (const l of hierLocations) {
    const sameDrug = targetDrug && String(l.drug_code || '').trim().toLowerCase() === targetDrug;
    const sameLoc = targetLoc && String(l.loc_code || '').trim().toLowerCase() === targetLoc;
    if (sameDrug || sameLoc) {
      if (l.loc_code) matchedLocCodes.add(l.loc_code);
      if (l.table_id) {
        matchedTableIds.add(l.table_id);
        const tbl = tableMap[l.table_id];
        if (tbl?.area_code) matchedAreaIds.add(tbl.area_code);
      }
    }
  }

  return { active: true, matchedAreaIds, matchedTableIds, matchedLocCodes };
}

export function onHierSearchInput() {
  const kw = getHierSearchKeyword();
  const dd = document.getElementById('hier-search-dropdown');
  if (!dd) return;

  if (activeHierSearchTarget && String(document.getElementById('hier-loc-search')?.value || '').trim() !== activeHierSearchTarget.label) {
    activeHierSearchTarget = null;
    renderAreasColumn();
  }

  if (!kw) {
    dd.style.display = 'none';
    return;
  }

  const areaMap = {};
  for (const a of hierAreas) areaMap[a.area_id] = a;
  const tableMap = {};
  for (const t of hierTables) tableMap[t.table_id] = t;

  const tokens = kw.split(/\s+/).filter(Boolean);
  const candidates = [];

  for (const l of hierLocations) {
    const tbl = tableMap[l.table_id];
    const area = tbl ? areaMap[tbl.area_code] : null;
    const hay = [l.drug_code, l.drug_name, l.loc_code, tbl?.table_id, tbl?.table_name, area?.area_id, area?.area_name].join(' ').toLowerCase();

    if (tokens.every(tok => hay.includes(tok))) {
      candidates.push({
        drugCode: l.drug_code || '',
        drugName: l.drug_name || '',
        locCode: l.loc_code || '',
        tableId: l.table_id || '',
        tableName: tbl?.table_name || l.table_id || '',
        areaId: tbl?.area_code || '',
        areaName: area?.area_name || tbl?.area_code || ''
      });
    }
  }

  const topList = candidates.slice(0, 25);
  if (!topList.length) {
    dd.innerHTML = '<div class="p-2 small text-muted">查無相符的藥品或儲位</div>';
    dd.style.display = 'block';
    return;
  }

  dd.innerHTML = topList.map((item, idx) => `
    <div class="search-dropdown-item p-2 border-bottom" style="cursor:pointer;" onclick="selectHierSearchCandidate(${idx})">
      <div class="fw-bold text-primary small">${item.drugName || '-'} <span class="text-dark">(${item.drugCode || '-'})</span></div>
      <div class="small text-muted">儲位：<strong>${item.locCode || '-'}</strong>｜${item.areaName} / ${item.tableName}</div>
    </div>
  `).join('');

  window.__hierSearchCandidates = topList;
  dd.style.display = 'block';
}

export function selectHierSearchCandidate(index) {
  const list = window.__hierSearchCandidates || [];
  const item = list[index];
  if (!item) return;

  const label = `${item.drugName} (${item.locCode || item.drugCode})`;
  activeHierSearchTarget = {
    drugCode: item.drugCode,
    locCode: item.locCode,
    tableId: item.tableId,
    areaId: item.areaId,
    label
  };

  const input = document.getElementById('hier-loc-search');
  if (input) input.value = label;
  hideHierSearchDropdown();

  if (item.areaId) selectedAreaId = item.areaId;
  if (item.tableId) selectedTableId = item.tableId;
  renderAreasColumn();
}

export function clearHierSearchFilter() {
  activeHierSearchTarget = null;
  const input = document.getElementById('hier-loc-search');
  if (input) input.value = '';
  hideHierSearchDropdown();
  renderAreasColumn();
}

export function renderAreasColumn() {
  const areaListEl = document.getElementById('hier-area-list');
  if (!areaListEl) return;
  if (!hierAreas.length) {
    areaListEl.innerHTML = '<div class="text-center text-muted small py-4">尚無區域資料，請點擊右上角新增</div>';
    selectedAreaId = null;
    renderTablesColumn();
    return;
  }

  const match = getHierarchySearchMatches();
  const visibleAreas = match.active
    ? hierAreas.filter(a => match.matchedAreaIds.has(a.area_id))
    : hierAreas;

  if (!visibleAreas.length) {
    areaListEl.innerHTML = '<div class="text-center text-muted small py-4">查無符合的區域</div>';
    selectedAreaId = null;
    renderTablesColumn();
    return;
  }

  if (!selectedAreaId || !visibleAreas.some(a => a.area_id === selectedAreaId)) {
    selectedAreaId = visibleAreas[0].area_id;
  }

  areaListEl.innerHTML = visibleAreas.map(a => {
    const active = a.area_id === selectedAreaId;
    const areaTbls = hierTables.filter(t => t.area_code === a.area_id);
    const tblCount = match.active
      ? areaTbls.filter(t => match.matchedTableIds.has(t.table_id)).length
      : areaTbls.length;

    return `
      <div class="list-group-item list-group-item-action p-2 hier-area-item ${active ? 'active bg-academic border-academic' : ''}"
           data-area-id="${a.area_id}" style="cursor:pointer;"
           onclick="selectHierArea('${a.area_id}')"
           ondragover="handleAreaDragOver(event)"
           ondragleave="handleAreaDragLeave(event)"
           ondrop="handleAreaDrop(event, '${a.area_id}')">
        <div class="d-flex justify-content-between align-items-center">
          <div class="d-flex align-items-center gap-1">
            <i class="bi bi-grip-vertical area-drag-handle opacity-75" style="cursor:grab;"></i>
            <span class="badge ${active ? 'bg-light text-dark' : 'bg-secondary'} me-1">${a.is_locked ? '🔒 ' : ''}${a.area_id}</span>
            <span class="fw-bold">${a.area_name}</span>
          </div>
          <span class="badge ${active ? 'bg-light text-dark' : 'bg-light text-dark border'}">${tblCount} 表</span>
        </div>
        <div class="d-flex justify-content-between align-items-center mt-1 ps-3">
          <small class="${active ? 'text-light' : 'text-muted'}">${a.area_desc || ''}</small>
          <div onclick="event.stopPropagation()">
            <button class="btn btn-sm ${a.is_locked ? 'btn-dark' : (active ? 'btn-outline-light' : 'btn-outline-secondary')} py-0 px-1" title="鎖定/解鎖區域編號" onclick="toggleAreaLock('${a.area_id}')">${a.is_locked ? '🔒' : '🔓'}</button>
            <button class="btn btn-sm ${active ? 'btn-outline-light' : 'btn-outline-primary'} py-0 px-1" onclick="openAreaModal('${a.area_id}')">編</button>
            <button class="btn btn-sm ${active ? 'btn-outline-light' : 'btn-outline-danger'} py-0 px-1" onclick="deleteAreaItem('${a.area_id}')">刪</button>
          </div>
        </div>
      </div>`;
  }).join('');

  if (areaSortable) {
    try { areaSortable.destroy(); } catch (e) {}
    areaSortable = null;
  }
  if (window.Sortable && !match.active) {
    areaSortable = new window.Sortable(areaListEl, {
      handle: '.area-drag-handle',
      animation: 150,
      onEnd: (evt) => {
        if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;
        const orderedIds = Array.from(areaListEl.querySelectorAll('.hier-area-item')).map(el => el.getAttribute('data-area-id'));
        hierAreas.sort((a, b) => orderedIds.indexOf(a.area_id) - orderedIds.indexOf(b.area_id));
        markBatchDirty('已更新區域排序');
      }
    });
  }

  renderTablesColumn();
}

export function selectHierArea(areaId) {
  selectedAreaId = areaId;
  selectedTableId = null;
  selectedTableSegmentNo = 0;
  renderAreasColumn();
}

// 單筆即時存檔：區域鎖定切換
export async function toggleAreaLock(areaId) {
  const a = hierAreas.find(x => x.area_id === areaId);
  if (!a) return;
  const nextLocked = !a.is_locked;
  toggleLoader(true, '更新區域鎖定狀態...');
  try {
    const res = await fetchBackend('saveAreaRecord', {
      unitCode: unitPrefix,
      oldAreaId: a.area_id,
      area: { ...a, is_locked: nextLocked }
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('更新失敗：' + (res?.message || '未知錯誤'));
    a.is_locked = nextLocked;
    renderAreasColumn();
    showToast(nextLocked ? `已鎖定區域 ${areaId} 原始編碼` : `已解除區域 ${areaId} 鎖定`);
  } catch (err) {
    toggleLoader(false);
    alert('更新異常：' + err.message);
  }
}

// ==========================================
// 第二層：盤點表（POOL 暫存池 + 分段框 + 取消分段）
// ==========================================
export async function createNewTableSegmentBox() {
  if (!selectedAreaId) return alert('請先選擇所屬區域');
  const segKey = `${AREA_SEG_PREFIX}${selectedAreaId}`;
  const existingSegs = hierSegments.filter(s => s.table_id === segKey);
  const usedNos = new Set(existingSegs.map(s => Number(s.segment_no) || 0));

  let nextNo = 1;
  while (usedNos.has(nextNo) && nextNo <= 26) nextNo++;
  if (nextNo > 26) return alert('單一區域最多支援 A～Z 分段');

  const letter = segNoToLetter(nextNo);
  const customName = prompt(`建立盤點表分段【${letter}】，請輸入分段名稱（可留空）:`, `分段 ${letter}`);
  if (customName === null) return;

  const newSeg = {
    segment_id: `AREA_${selectedAreaId}_SEG_${Date.now()}`,
    unit_code: unitPrefix,
    table_id: segKey,
    segment_no: nextNo,
    segment_name: customName.trim() || `分段 ${letter}`
  };

  const movedTables = [];
  hierTables.forEach(t => {
    const curSeg = Number(t.segment_no ?? t.is_section_start) || 0;
    const tCode = String(t.table_code || '').trim().toUpperCase();
    if (t.area_code === selectedAreaId && curSeg === 0 && tCode.startsWith(letter)) {
      movedTables.push(t);
    }
  });

  toggleLoader(true, `正在建立分段 ${letter}...`);
  try {
    const res = await fetchBackend('saveSegmentRecord', {
      unitCode: unitPrefix,
      segment: newSeg,
      autoAssignTableIds: movedTables.map(t => t.table_id)
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('建立分段失敗：' + (res?.message || '未知錯誤'));

    hierSegments.push(newSeg);
    movedTables.forEach(t => {
      t.segment_no = nextNo;
      t.is_section_start = nextNo;
    });
    selectedTableSegmentNo = nextNo;
    renderTablesColumn();
    const msg = movedTables.length > 0
      ? `已建立「分段 ${letter}」，並自動歸類 ${movedTables.length} 張盤點表`
      : `已建立盤點表「分段 ${letter}」`;
    showToast(msg);
  } catch (err) {
    toggleLoader(false);
    alert('建立分段異常：' + err.message);
  }
}

export async function deleteTableSegmentBox(segNo) {
  if (!selectedAreaId) return;
  const letter = segNoToLetter(segNo);
  if (!confirm(`確定要取消盤點表「分段 ${letter}」嗎？\n此分段內的盤點表將全部退回未分配池 (POOL)。`)) return;

  const segKey = `${AREA_SEG_PREFIX}${selectedAreaId}`;
  toggleLoader(true, `正在取消分段 ${letter}...`);
  try {
    const res = await fetchBackend('deleteSegmentRecord', {
      unitCode: unitPrefix,
      tableId: segKey,
      segmentNo: Number(segNo),
      isAreaSegment: true,
      areaId: selectedAreaId
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('取消分段失敗：' + (res?.message || '未知錯誤'));

    hierSegments = hierSegments.filter(s => !(s.table_id === segKey && Number(s.segment_no) === Number(segNo)));
    hierTables.forEach(t => {
      if (t.area_code === selectedAreaId && Number(t.segment_no ?? t.is_section_start) === Number(segNo)) {
        t.segment_no = 0;
        t.is_section_start = 0;
      }
    });
    if (Number(selectedTableSegmentNo) === Number(segNo)) selectedTableSegmentNo = 0;
    renderTablesColumn();
    showToast(`已取消分段 ${letter}，盤點表已退回未分配池`);
  } catch (err) {
    toggleLoader(false);
    alert('取消分段異常：' + err.message);
  }
}

export function selectTableSegment(segNo) {
  selectedTableSegmentNo = Number(segNo) || 0;
  renderTablesColumn();
}

export function renderTablesColumn() {
  const tblListEl = document.getElementById('hier-table-list');
  if (!tblListEl) return;

  if (!selectedAreaId) {
    tblListEl.innerHTML = '<div class="text-center text-muted small py-4">請先於左側選擇區域</div>';
    selectedTableId = null;
    renderLocationsColumn();
    return;
  }

  const match = getHierarchySearchMatches();
  const rawAreaTables = hierTables.filter(t => t.area_code === selectedAreaId);
  const areaTables = match.active
    ? rawAreaTables.filter(t => match.matchedTableIds.has(t.table_id))
    : rawAreaTables;

  if (areaTables.length > 0 && (!selectedTableId || !areaTables.some(t => t.table_id === selectedTableId))) {
    selectedTableId = areaTables[0].table_id;
  } else if (areaTables.length === 0) {
    selectedTableId = null;
  }

  const segKey = `${AREA_SEG_PREFIX}${selectedAreaId}`;
  const segs = hierSegments
    .filter(s => s.table_id === segKey && Number(s.segment_no) > 0)
    .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));
  const validSegNos = new Set(segs.map(s => Number(s.segment_no)));

  const poolTables = areaTables.filter(t => {
    const sNo = Number(t.segment_no ?? t.is_section_start) || 0;
    return sNo === 0 || !validSegNos.has(sNo);
  });

  const renderTableCards = (items) => {
    if (!items.length) return '<div class="text-center text-muted small py-2">無盤點表（可拖拉至此）</div>';
    return items.map(t => {
      const active = t.table_id === selectedTableId;
      const tblLocs = hierLocations.filter(l => l.table_id === t.table_id);
      const locCount = match.active
        ? tblLocs.filter(l => match.matchedLocCodes.has(l.loc_code)).length
        : tblLocs.length;

      return `
        <div class="list-group-item list-group-item-action p-2 hier-table-item ${active ? 'active bg-academic border-academic' : ''}"
             data-table-id="${t.table_id}" style="cursor:pointer;"
             onclick="selectHierTable('${t.table_id}')"
             ondragover="handleTableDragOver(event)"
             ondragleave="handleTableDragLeave(event)"
             ondrop="handleTableDrop(event, '${t.table_id}')">
          <div class="d-flex justify-content-between align-items-center">
            <div class="d-flex align-items-center gap-1 text-truncate">
              <i class="bi bi-grip-vertical table-drag-handle opacity-75" style="cursor:grab;"></i>
              <span class="badge ${active ? 'bg-light text-dark' : 'bg-secondary'} me-1">${t.is_locked ? '🔒 ' : ''}${t.table_id}</span>
              <span class="fw-bold text-truncate">${t.table_name}</span>
            </div>
            <span class="badge ${active ? 'bg-light text-dark' : 'bg-light text-dark border'}">${locCount} 儲</span>
          </div>
          <div class="d-flex justify-content-between align-items-center mt-1 ps-3">
            <select class="form-select form-select-sm py-0 px-1" style="font-size:0.7rem; width:auto;" onclick="event.stopPropagation()" onchange="moveTableToArea('${t.table_id}', this.value)">
              ${hierAreas.map(a => `<option value="${a.area_id}" ${a.area_id === selectedAreaId ? 'selected' : ''}>移至 ${a.area_id}</option>`).join('')}
            </select>
            <div onclick="event.stopPropagation()">
              <button class="btn btn-sm ${t.is_locked ? 'btn-dark' : (active ? 'btn-outline-light' : 'btn-outline-secondary')} py-0 px-1" title="鎖定/解鎖盤點表編號" onclick="toggleTableLock('${t.table_id}')">${t.is_locked ? '🔒' : '🔓'}</button>
              <button class="btn btn-sm ${active ? 'btn-outline-light' : 'btn-outline-primary'} py-0 px-1" onclick="openTableModal('${t.table_id}')">編</button>
              <button class="btn btn-sm ${active ? 'btn-outline-light' : 'btn-outline-danger'} py-0 px-1" onclick="deleteTableItem('${t.table_id}')">刪</button>
            </div>
          </div>
        </div>`;
    }).join('');
  };

  const isPoolCollapsed = collapsedTableSegs.has(`${selectedAreaId}_0`);
  const poolHtml = `
    <div class="card border ${selectedTableSegmentNo === 0 ? 'border-warning border-2' : 'border-warning'} mb-2 shadow-xs">
      <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center bg-warning bg-opacity-25" style="cursor:pointer;" onclick="selectTableSegment(0)">
        <div class="fw-bold small text-dark d-flex align-items-center gap-1">
          <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleTableSegCollapse(0)" title="收合/展開">${isPoolCollapsed ? '▸' : '▾'}</button>
          <span class="badge bg-warning text-dark">POOL</span>
          <span>未分配暫存池 (${poolTables.length})</span>
        </div>
        <span class="small ${selectedTableSegmentNo === 0 ? 'text-dark fw-bold' : 'text-muted'}">${selectedTableSegmentNo === 0 ? '● 新增目標' : ''}</span>
      </div>
      <div class="list-group list-group-flush hier-tbl-seg-list ${isPoolCollapsed ? 'd-none' : ''}" data-seg-no="0">
        ${renderTableCards(poolTables)}
      </div>
    </div>`;

  const segsHtml = segs.length
    ? `<div id="hier-tbl-segs-wrapper">` + segs.map((seg, idx) => {
        const sNo = Number(seg.segment_no);
        const letter = segNoToLetter(idx + 1);
        const isSel = Number(selectedTableSegmentNo) === sNo;
        const isCol = collapsedTableSegs.has(`${selectedAreaId}_${sNo}`);
        const itemsInSeg = areaTables.filter(t => (Number(t.segment_no ?? t.is_section_start) || 0) === sNo);
        return `
          <div class="card border ${isSel ? 'border-primary border-2' : 'border-secondary-subtle'} mb-2 shadow-xs hier-tbl-seg-card" data-seg-no="${sNo}">
            <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center ${isSel ? 'bg-primary bg-opacity-10' : 'bg-light'}" style="cursor:pointer;" onclick="selectTableSegment(${sNo})">
              <div class="fw-bold small text-dark text-truncate d-flex align-items-center gap-1">
                <i class="bi bi-arrows-move tbl-seg-drag-handle text-secondary" style="cursor:grab;" title="拖拉調整分段順序" onclick="event.stopPropagation()"></i>
                <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleTableSegCollapse(${sNo})" title="收合/展開">${isCol ? '▸' : '▾'}</button>
                <span class="badge bg-primary">段 ${letter}</span>
                <span class="text-truncate">${seg.segment_name || `分段 ${letter}`} (${itemsInSeg.length})</span>
              </div>
              <div class="d-flex align-items-center gap-1 flex-shrink-0" onclick="event.stopPropagation()">
                <button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" style="font-size:0.7rem;" onclick="deleteTableSegmentBox(${sNo})">取消分段</button>
              </div>
            </div>
            <div class="list-group list-group-flush hier-tbl-seg-list ${isCol ? 'd-none' : ''}" data-seg-no="${sNo}">
              ${renderTableCards(itemsInSeg)}
            </div>
          </div>`;
      }).join('') + `</div>`
    : '<div id="hier-tbl-segs-wrapper"></div>';

  tblListEl.innerHTML = poolHtml + segsHtml;

  if (window.Sortable && !match.active) {
    const tblSegsWrapper = tblListEl.querySelector('#hier-tbl-segs-wrapper');
    if (tblSegsWrapper) {
      new window.Sortable(tblSegsWrapper, {
        handle: '.tbl-seg-drag-handle',
        draggable: '.hier-tbl-seg-card',
        animation: 150,
        onEnd: (evt) => {
          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;
          const orderedOldNos = Array.from(tblSegsWrapper.querySelectorAll('.hier-tbl-seg-card'))
            .map(el => Number(el.getAttribute('data-seg-no')));

          const oldToNewSegNo = {};
          const updatedAreaSegs = [];
          orderedOldNos.forEach((oldNo, idx) => {
            const newNo = idx + 1;
            oldToNewSegNo[oldNo] = newNo;
            const origSeg = segs.find(s => Number(s.segment_no) === oldNo);
            const letter = segNoToLetter(newNo);
            updatedAreaSegs.push({
              segment_id: origSeg?.segment_id || `AREA_${selectedAreaId}_SEG_${newNo}`,
              unit_code: unitPrefix,
              table_id: segKey,
              segment_no: newNo,
              segment_name: origSeg?.segment_name || `分段 ${letter}`
            });
          });

          const usedTableIds = new Set(
            hierTables.filter(t => t.is_locked && t.table_id).map(t => String(t.table_id).toUpperCase())
          );
          hierTables.forEach(t => {
            if (t.area_code !== selectedAreaId) return;
            const curSeg = Number(t.segment_no ?? t.is_section_start) || 0;
            if (curSeg > 0 && oldToNewSegNo[curSeg]) {
              const nextSegNo = oldToNewSegNo[curSeg];
              t.segment_no = nextSegNo;
              t.is_section_start = nextSegNo;
              if (!t.is_locked) {
                const newLetter = segNoToLetter(nextSegNo);
                const rawCode = String(t.table_code || '').trim().toUpperCase();
                const minorPart = rawCode.length >= 2 ? rawCode.slice(1) : 'A';
                const candidateCode = `${newLetter}${minorPart}`;
                const candidateId = `${selectedAreaId}${candidateCode}`;
                if (!usedTableIds.has(candidateId) || candidateId === t.table_id) {
                  const oldTblId = t.table_id;
                  t.table_code = candidateCode;
                  t.table_id = candidateId;
                  usedTableIds.add(candidateId);
                  if (selectedTableId === oldTblId) selectedTableId = candidateId;
                }
              }
            }
          });

          const otherSegs = hierSegments.filter(s => s.table_id !== segKey);
          hierSegments = [...otherSegs, ...updatedAreaSegs];
          if (selectedTableSegmentNo > 0 && oldToNewSegNo[selectedTableSegmentNo]) {
            selectedTableSegmentNo = oldToNewSegNo[selectedTableSegmentNo];
          }
          markBatchDirty('已調整盤點表分段順序');
        }
      });
    }

    tblListEl.querySelectorAll('.hier-tbl-seg-list').forEach(listEl => {
      new window.Sortable(listEl, {
        group: 'hier-table-group',
        handle: '.table-drag-handle',
        draggable: '.hier-table-item',
        animation: 150,
        onStart: (evt) => {
          draggingTableId = evt.item.getAttribute('data-table-id');
          droppedOnParent = false;
        },
        onEnd: (evt) => {
          draggingTableId = null;
          if (droppedOnParent) {
            droppedOnParent = false;
            return;
          }
          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;

          const newOrderedInArea = [];
          tblListEl.querySelectorAll('.hier-tbl-seg-list').forEach(box => {
            const sNo = Number(box.getAttribute('data-seg-no')) || 0;
            box.querySelectorAll('.hier-table-item').forEach(itemEl => {
              const id = itemEl.getAttribute('data-table-id');
              const found = hierTables.find(t => t.table_id === id);
              if (found) {
                found.segment_no = sNo;
                found.is_section_start = sNo;
                newOrderedInArea.push(found);
              }
            });
          });
          const others = hierTables.filter(t => t.area_code !== selectedAreaId);
          hierTables = [...others, ...newOrderedInArea];
          markBatchDirty('已更新盤點表分段與排序');
        }
      });
    });
  }

  renderLocationsColumn();
}

export function selectHierTable(tableId) {
  selectedTableId = tableId;
  selectedSegmentNo = 0;
  renderTablesColumn();
}

// 單筆即時存檔：盤點表鎖定切換
export async function toggleTableLock(tableId) {
  const t = hierTables.find(x => x.table_id === tableId);
  if (!t) return;
  const nextLocked = !t.is_locked;
  toggleLoader(true, '更新盤點表鎖定狀態...');
  try {
    const res = await fetchBackend('saveTableRecord', {
      unitCode: unitPrefix,
      oldTableId: t.table_id,
      table: { ...t, is_locked: nextLocked, is_section_start: Number(t.segment_no ?? t.is_section_start) || 0 }
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('更新失敗：' + (res?.message || '未知錯誤'));
    t.is_locked = nextLocked;
    renderTablesColumn();
    showToast(nextLocked ? `已鎖定盤點表 ${tableId} 原始編碼` : `已解除盤點表 ${tableId} 鎖定`);
  } catch (err) {
    toggleLoader(false);
    alert('更新異常：' + err.message);
  }
}

// 單筆即時存檔：下拉移動盤點表至其他區域
export async function moveTableToArea(tableId, newAreaId) {
  const t = hierTables.find(x => x.table_id === tableId);
  if (!t || t.area_code === newAreaId) return;
  toggleLoader(true, `移動盤點表 ${tableId}...`);
  try {
    const updated = { ...t, area_code: newAreaId, segment_no: 0, is_section_start: 0 };
    const res = await fetchBackend('saveTableRecord', {
      unitCode: unitPrefix,
      oldTableId: t.table_id,
      table: updated
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('移動失敗：' + (res?.message || '未知錯誤'));
    Object.assign(t, updated);
    if (selectedTableId === tableId) selectedTableId = null;
    renderAreasColumn();
    showToast(`已將盤點表移至區域 ${newAreaId} 的未分配池 (POOL)`);
  } catch (err) {
    toggleLoader(false);
    alert('移動異常：' + err.message);
  }
}

// ==========================================
// 第三層：儲位（POOL 暫存池 + 分段框 + 取消分段 + 複製儲位）
// ==========================================
export async function createNewSegmentBox() {
  if (!selectedTableId) return alert('請先選擇盤點表');
  const segs = hierSegments.filter(s => s.table_id === selectedTableId);
  const usedNos = new Set(segs.map(s => Number(s.segment_no) || 0));
  let nextNo = 1;
  while (usedNos.has(nextNo) && nextNo <= 9) nextNo++;
  if (nextNo > 9) return alert('單一盤點表最多支援 1～9 分段');

  const customName = prompt(`建立第 ${nextNo} 分段框，請輸入分段名稱（可留空）:`, `第 ${nextNo} 分段`);
  if (customName === null) return;

  const newSeg = {
    segment_id: `${selectedTableId}_SEG_${Date.now()}`,
    unit_code: unitPrefix,
    table_id: selectedTableId,
    segment_no: nextNo,
    segment_name: customName.trim() || `第 ${nextNo} 分段`
  };

  toggleLoader(true, `建立第 ${nextNo} 分段框...`);
  try {
    const res = await fetchBackend('saveSegmentRecord', {
      unitCode: unitPrefix,
      segment: newSeg
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('建立分段失敗：' + (res?.message || '未知錯誤'));
    hierSegments.push(newSeg);
    selectedSegmentNo = nextNo;
    renderLocationsColumn();
    showToast(`已建立「第 ${nextNo} 分段框」`);
  } catch (err) {
    toggleLoader(false);
    alert('建立分段異常：' + err.message);
  }
}

export async function deleteLocSegmentBox(segNo) {
  if (!selectedTableId) return;
  if (!confirm(`確定要取消「第 ${segNo} 分段」嗎？\n此分段內的儲位將全部退回未分配池 (POOL)。`)) return;

  toggleLoader(true, `取消第 ${segNo} 分段...`);
  try {
    const res = await fetchBackend('deleteSegmentRecord', {
      unitCode: unitPrefix,
      tableId: selectedTableId,
      segmentNo: Number(segNo),
      isAreaSegment: false
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('取消分段失敗：' + (res?.message || '未知錯誤'));

    hierSegments = hierSegments.filter(s => !(s.table_id === selectedTableId && Number(s.segment_no) === Number(segNo)));
    hierLocations.forEach(l => {
      if (l.table_id === selectedTableId && Number(l.segment_no ?? l.row_no) === Number(segNo)) {
        l.segment_no = 0;
        l.row_no = '0';
      }
    });
    if (Number(selectedSegmentNo) === Number(segNo)) selectedSegmentNo = 0;
    renderLocationsColumn();
    showToast(`已取消分段 #${segNo}，儲位已退回未分配池`);
  } catch (err) {
    toggleLoader(false);
    alert('取消分段異常：' + err.message);
  }
}

export function selectLocSegment(segNo) {
  selectedSegmentNo = Number(segNo) || 0;
  renderLocationsColumn();
}

export async function duplicateLocItem(locCode) {
  const orig = hierLocations.find(l => l.loc_code === locCode);
  if (!orig) return;
  const usedLocSet = new Set(hierLocations.map(l => String(l.loc_code || '').toUpperCase()));
  const picked = findNextAvailableLocCode(orig.table_id, 0, usedLocSet, 1);

  const newLoc = {
    loc_uid: '', // 留空由後端產生全新永久鍵值
    loc_code: picked.locCode,
    unit_code: unitPrefix,
    table_id: orig.table_id,
    row_no: '0',
    pos_no: picked.posStr,
    segment_no: 0,
    is_locked: false,
    drug_code: orig.drug_code,
    drug_name: orig.drug_name,
    monthly_desc: orig.monthly_desc || '',
    drug_remark: orig.drug_remark || '',
    daily_notice: orig.daily_notice || ''
  };

  toggleLoader(true, `複製儲位 (${picked.locCode})...`);
  try {
    const res = await fetchBackend('saveLocationRecord', {
      unitCode: unitPrefix,
      oldLocCode: '',
      location: newLoc
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('複製失敗：' + (res?.message || '未知錯誤'));
    newLoc.loc_uid = res.loc_uid || '';
    hierLocations.push(newLoc);
    renderAreasColumn();
    showToast(`已複製儲位至未分配池 (${picked.locCode})`);
  } catch (err) {
    toggleLoader(false);
    alert('複製異常：' + err.message);
  }
}

export function renderLocationsColumn() {
  const container = document.getElementById('hier-segments-container');
  const titleEl = document.getElementById('hier-loc-header');
  if (!container) return;

  const tblObj = hierTables.find(t => t.table_id === selectedTableId);
  if (titleEl) {
    titleEl.innerText = tblObj ? `第三層：POOL、分段框與儲位（${tblObj.table_id} - ${tblObj.table_name}）` : '第三層：POOL、分段框與儲位';
  }

  if (!selectedTableId) {
    container.innerHTML = '<div class="text-center py-4 text-muted">請先於左側選擇盤點表</div>';
    return;
  }

  const match = getHierarchySearchMatches();
  const segs = hierSegments
    .filter(s => s.table_id === selectedTableId && Number(s.segment_no) > 0)
    .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));
  const validSegNos = new Set(segs.map(s => Number(s.segment_no)));
  const rawTableLocs = hierLocations.filter(l => l.table_id === selectedTableId);
  const tableLocs = match.active
    ? rawTableLocs.filter(l => match.matchedLocCodes.has(l.loc_code))
    : rawTableLocs;

  const poolItems = tableLocs.filter(l => {
    const sNo = Number(l.segment_no ?? l.row_no) || 0;
    return sNo === 0 || !validSegNos.has(sNo);
  });

  const renderLocRows = (items, displaySegLabel, segNumForBadge) => {
    return items.map(l => `
      <tr class="hier-loc-row" data-loc-code="${l.loc_code}">
        <td class="text-center text-nowrap">
          <i class="bi bi-grip-vertical loc-drag-handle text-secondary me-1" style="cursor:grab;"></i>
          <span class="badge ${segNumForBadge === 0 ? 'bg-warning text-dark' : 'bg-info text-dark'}">${displaySegLabel}</span>
        </td>
        <td class="fw-bold text-nowrap">
          <input type="checkbox" class="form-check-input me-1" style="cursor:pointer;" ${selectedHierLocCodes.has(l.loc_code) ? 'checked' : ''} onchange="toggleHierLocCheck('${l.loc_code}', this.checked)">
          ${l.is_locked ? '<span class="badge bg-dark me-1">🔒</span>' : ''}${l.loc_code}
        </td>
        <td class="small text-nowrap">${l.drug_code}</td>
        <td class="fw-bold">${l.drug_name}</td>
        <td class="small text-secondary">${[l.monthly_desc, l.drug_remark, l.daily_notice].filter(Boolean).join(' / ') || '-'}</td>
        <td class="text-center text-nowrap">
          <div class="d-inline-flex gap-1 align-items-center">
            <select class="form-select form-select-sm py-0 px-1" style="font-size:0.7rem; width:auto;" onchange="moveLocToTable('${l.loc_code}', this.value)">
              ${hierTables.map(t => `<option value="${t.table_id}" ${t.table_id === selectedTableId ? 'selected' : ''}>表 ${t.table_id}</option>`).join('')}
            </select>
            <button class="btn btn-sm ${l.is_locked ? 'btn-dark' : 'btn-outline-secondary'} py-0 px-1" style="font-size:0.7rem;" title="鎖定/解鎖儲位碼" onclick="toggleLocLock('${l.loc_code}')">${l.is_locked ? '🔒' : '🔓'}</button>
            <button class="btn btn-sm btn-outline-success py-0 px-1" title="複製儲位至未分配池" onclick="duplicateLocItem('${l.loc_code}')">複</button>
            <button class="btn btn-sm btn-outline-primary py-0 px-1" onclick="openLocEditModal('${l.loc_code}')">編</button>
            <button class="btn btn-sm btn-outline-danger py-0 px-1" onclick="deleteLocItem('${l.loc_code}')">刪</button>
          </div>
        </td>
      </tr>`).join('');
  };

  const isLocPoolCollapsed = collapsedLocSegs.has(`${selectedTableId}_0`);
  const poolCardHtml = `
    <div class="card border ${selectedSegmentNo === 0 ? 'border-warning border-2' : 'border-warning'} mb-3 shadow-xs">
      <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center bg-warning bg-opacity-25" style="cursor:pointer;" onclick="selectLocSegment(0)">
        <div class="fw-bold small text-dark d-flex align-items-center gap-1">
          <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleLocSegCollapse(0)" title="收合/展開">${isLocPoolCollapsed ? '▸' : '▾'}</button>
          <span class="badge bg-warning text-dark">POOL</span>
          <span>未分配分段暫存池（分段碼 0）</span>
          <span class="text-muted">(${poolItems.length} 筆)</span>
        </div>
        <span class="small text-dark fw-semibold">${selectedSegmentNo === 0 ? '● 目前新增目標' : '暫存區'}</span>
      </div>
      <div class="table-responsive ${isLocPoolCollapsed ? 'd-none' : ''}">
        <table class="table table-hover table-sm align-middle mb-0">
          <thead class="table-light">
            <tr><th class="text-center">池別</th><th>儲位碼</th><th>藥品代碼</th><th>藥品名稱</th><th>說明/備註/注意</th><th class="text-center">操作</th></tr>
          </thead>
          <tbody class="hier-seg-tbody" data-seg-no="0">
            ${renderLocRows(poolItems, 'POOL', 0) || '<tr><td colspan="6" class="text-center py-2 text-muted small">目前無未分配至分段的儲位</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;

  const segCardsHtml = segs.length > 0
    ? `<div id="hier-loc-segs-wrapper">` + segs.map((seg, sIdx) => {
        const segNo = Number(seg.segment_no) || (sIdx + 1);
        const displaySegNum = sIdx + 1;
        const isSelSeg = segNo === Number(selectedSegmentNo);
        const isCol = collapsedLocSegs.has(`${selectedTableId}_${segNo}`);
        const itemsInSeg = tableLocs.filter(l => (Number(l.segment_no ?? l.row_no) || 0) === segNo);

        return `
          <div class="card border ${isSelSeg ? 'border-primary border-2' : 'border-secondary-subtle'} mb-2 shadow-xs hier-loc-seg-card" data-seg-no="${segNo}">
            <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center ${isSelSeg ? 'bg-primary bg-opacity-10' : 'bg-light'}" onclick="selectLocSegment(${segNo})" style="cursor:pointer;">
              <div class="fw-bold small text-dark d-flex align-items-center gap-1">
                <i class="bi bi-arrows-move loc-seg-drag-handle text-secondary" style="cursor:grab;" title="拖拉調整分段順序" onclick="event.stopPropagation()"></i>
                <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleLocSegCollapse(${segNo})" title="收合/展開">${isCol ? '▸' : '▾'}</button>
                <span class="badge bg-primary">分段 #${displaySegNum}</span>
                <span>${seg.segment_name || `第 ${displaySegNum} 分段`}</span>
                <span class="text-muted">(${itemsInSeg.length} 筆)</span>
              </div>
              <div class="d-flex align-items-center gap-2" onclick="event.stopPropagation()">
                <span class="small ${isSelSeg ? 'text-primary fw-bold' : 'text-muted'}">${isSelSeg ? '● 新增目標' : ''}</span>
                <button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" style="font-size:0.7rem;" onclick="deleteLocSegmentBox(${segNo})">取消分段</button>
              </div>
            </div>
            <div class="table-responsive ${isCol ? 'd-none' : ''}">
              <table class="table table-hover table-sm align-middle mb-0">
                <thead class="table-light">
                  <tr><th class="text-center">分段</th><th>儲位碼</th><th>藥品代碼</th><th>藥品名稱</th><th>說明/備註/注意</th><th class="text-center">操作</th></tr>
                </thead>
                <tbody class="hier-seg-tbody" data-seg-no="${segNo}">
                  ${renderLocRows(itemsInSeg, `段 ${displaySegNum}`, displaySegNum) || '<tr><td colspan="6" class="text-center py-3 text-muted small">拖拉 POOL 或其他分段藥品到此分段箱，或點擊「+ 新增儲位」</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>`;
      }).join('') + `</div>`
    : '<div class="alert alert-secondary small py-2 mb-0">尚未建立分段框，請點擊上方「+ 新增分段框」建立分段箱後再拖拉 POOL 儲位進入。</div>';

  container.innerHTML = poolCardHtml + segCardsHtml;

  if (window.Sortable && !match.active) {
    const locSegsWrapper = container.querySelector('#hier-loc-segs-wrapper');
    if (locSegsWrapper) {
      new window.Sortable(locSegsWrapper, {
        handle: '.loc-seg-drag-handle',
        draggable: '.hier-loc-seg-card',
        animation: 150,
        onEnd: (evt) => {
          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;
          const orderedOldNos = Array.from(locSegsWrapper.querySelectorAll('.hier-loc-seg-card'))
            .map(el => Number(el.getAttribute('data-seg-no')));

          const oldToNewSegNo = {};
          const updatedTableSegs = [];
          orderedOldNos.forEach((oldNo, idx) => {
            const newNo = idx + 1;
            oldToNewSegNo[oldNo] = newNo;
            const origSeg = segs.find(s => Number(s.segment_no) === oldNo);
            updatedTableSegs.push({
              segment_id: origSeg?.segment_id || `${selectedTableId}_SEG_${newNo}`,
              unit_code: unitPrefix,
              table_id: selectedTableId,
              segment_no: newNo,
              segment_name: origSeg?.segment_name || `第 ${newNo} 分段`
            });
          });

          const usedLocCodes = new Set(
            hierLocations.filter(l => l.is_locked && l.loc_code).map(l => String(l.loc_code).toUpperCase())
          );
          hierLocations.forEach(l => {
            if (l.table_id !== selectedTableId) return;
            const curSeg = Number(l.segment_no ?? l.row_no) || 0;
            if (curSeg > 0 && oldToNewSegNo[curSeg]) {
              const nextSegNo = oldToNewSegNo[curSeg];
              l.segment_no = nextSegNo;
              l.row_no = String(nextSegNo);
              if (!l.is_locked) {
                const posPart = String(l.pos_no || String(l.loc_code || '').slice(-3) || '001').padStart(3, '0');
                const candidateCode = `${selectedTableId}${nextSegNo}${posPart}`.toUpperCase();
                if (!usedLocCodes.has(candidateCode) || candidateCode === l.loc_code) {
                  l.loc_code = candidateCode;
                  l.pos_no = posPart;
                  usedLocCodes.add(candidateCode);
                }
              }
            }
          });

          const otherSegs = hierSegments.filter(s => s.table_id !== selectedTableId);
          hierSegments = [...otherSegs, ...updatedTableSegs];
          if (selectedSegmentNo > 0 && oldToNewSegNo[selectedSegmentNo]) {
            selectedSegmentNo = oldToNewSegNo[selectedSegmentNo];
          }
          markBatchDirty('已調整儲位分段順序');
        }
      });
    }

    container.querySelectorAll('.hier-seg-tbody').forEach(tb => {
      new window.Sortable(tb, {
        group: 'hier-loc-group',
        handle: '.loc-drag-handle',
        draggable: '.hier-loc-row',
        animation: 150,
        onStart: (evt) => {
          draggingLocCode = evt.item.getAttribute('data-loc-code');
          droppedOnParent = false;
        },
        onEnd: (evt) => {
          draggingLocCode = null;
          if (droppedOnParent) {
            droppedOnParent = false;
            return;
          }
          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;

          const newOrderedInTable = [];
          container.querySelectorAll('.hier-seg-tbody').forEach(box => {
            const sNo = Number(box.getAttribute('data-seg-no')) || 0;
            box.querySelectorAll('.hier-loc-row').forEach(rowEl => {
              const code = rowEl.getAttribute('data-loc-code');
              const found = hierLocations.find(x => x.loc_code === code);
              if (found) {
                found.segment_no = sNo;
                found.row_no = String(sNo);
                newOrderedInTable.push(found);
              }
            });
          });

          const others = hierLocations.filter(l => l.table_id !== selectedTableId);
          hierLocations = [...others, ...newOrderedInTable];
          markBatchDirty('已更新儲位分段與排序');
        }
      });
    });
  }
}

// 單筆即時存檔：儲位鎖定切換
export async function toggleLocLock(locCode) {
  const l = hierLocations.find(x => x.loc_code === locCode);
  if (!l) return;
  const nextLocked = !l.is_locked;
  toggleLoader(true, '更新儲位鎖定狀態...');
  try {
    const res = await fetchBackend('saveLocationRecord', {
      unitCode: unitPrefix,
      oldLocCode: l.loc_code,
      location: { ...l, is_locked: nextLocked }
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('更新失敗：' + (res?.message || '未知錯誤'));
    l.is_locked = nextLocked;
    renderLocationsColumn();
    showToast(nextLocked ? `已鎖定儲位碼 ${locCode}` : `已解除儲位碼 ${locCode} 鎖定`);
  } catch (err) {
    toggleLoader(false);
    alert('更新異常：' + err.message);
  }
}

// 單筆即時存檔：下拉移動儲位至其他盤點表
export async function moveLocToTable(locCode, newTableId) {
  const l = hierLocations.find(x => x.loc_code === locCode);
  if (!l || l.table_id === newTableId) return;
  toggleLoader(true, `移動儲位 ${locCode}...`);
  try {
    const updated = { ...l, table_id: newTableId, segment_no: 0, row_no: '0' };
    const res = await fetchBackend('saveLocationRecord', {
      unitCode: unitPrefix,
      oldLocCode: l.loc_code,
      location: updated
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('移動失敗：' + (res?.message || '未知錯誤'));
    Object.assign(l, updated);
    renderAreasColumn();
    showToast(`已將儲位移至盤點表 ${newTableId} 的未分配池 (POOL)`);
  } catch (err) {
    toggleLoader(false);
    alert('移動異常：' + err.message);
  }
}

// ==========================================
// Modals（區域 / 盤點表 / 儲位 — 單筆即時存檔，無異動不更新）
// ==========================================
export function syncAreaIdPreview() {
  const code = (document.getElementById('a-area-code')?.value || '').trim().toUpperCase();
  const idEl = document.getElementById('a-area-id');
  if (idEl && code) idEl.value = `${unitPrefix}${code}`;
}

export function openAreaModal(areaId = '') {
  const existing = areaId ? hierAreas.find(a => a.area_id === areaId) : null;
  document.getElementById('a-editing-id').value = existing ? existing.area_id : '';
  const usedIds = new Set(hierAreas.map(a => String(a.area_id || '').toUpperCase()));
  const nextObj = existing ? { code: existing.area_code, id: existing.area_id } : findNextAvailableAreaCode(usedIds);
  document.getElementById('a-area-code').value = nextObj.code;
  document.getElementById('a-area-id').value = nextObj.id;
  document.getElementById('a-area-name').value = existing ? existing.area_name : '';
  document.getElementById('a-area-desc').value = existing ? existing.area_desc : '';
  const lockChk = document.getElementById('a-is-locked');
  if (lockChk) lockChk.checked = existing ? !!existing.is_locked : false;

  if (!areaModalInstance) areaModalInstance = new window.bootstrap.Modal(document.getElementById('areaEditModal'));
  areaModalInstance.show();
}

export async function submitAreaEdit() {
  const editingId = document.getElementById('a-editing-id').value.trim().toUpperCase();
  const areaCode = document.getElementById('a-area-code').value.trim().toUpperCase();
  const areaId = document.getElementById('a-area-id').value.trim().toUpperCase();
  const areaName = document.getElementById('a-area-name').value.trim();
  const areaDesc = document.getElementById('a-area-desc').value.trim();
  const isLocked = !!document.getElementById('a-is-locked')?.checked;

  if (!areaCode || !areaId || !areaName) return alert('請填寫區域代碼、區域編號與區域名稱');

  const dup = hierAreas.find(a =>
    String(a.area_id || '').toUpperCase() === areaId &&
    String(a.area_id || '').toUpperCase() !== editingId
  );
  if (dup) return alert(`❌ 區域編號重複！\n「${areaId}」已被區域【${dup.area_name}】使用，請更換其他編號。`);

  const existing = editingId ? hierAreas.find(a => a.area_id.toUpperCase() === editingId) : null;
  if (existing) {
    const isUnchanged =
      String(existing.area_code || '').toUpperCase() === areaCode &&
      String(existing.area_id || '').toUpperCase() === areaId &&
      String(existing.area_name || '').trim() === areaName &&
      String(existing.area_desc || '').trim() === areaDesc &&
      !!existing.is_locked === isLocked;
    if (isUnchanged) {
      if (areaModalInstance) areaModalInstance.hide();
      showToast('區域資料無異動，無需更新');
      return;
    }
  }

  const areaPayload = {
    area_id: areaId,
    unit_code: unitPrefix,
    area_code: areaCode,
    area_name: areaName,
    area_desc: areaDesc,
    is_locked: isLocked
  };

  toggleLoader(true, `正在儲存區域 ${areaId}...`);
  try {
    const res = await fetchBackend('saveAreaRecord', {
      unitCode: unitPrefix,
      oldAreaId: editingId,
      area: areaPayload
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('儲存區域失敗：' + (res?.message || '未知錯誤'));

    if (existing) {
      Object.assign(existing, areaPayload);
      if (editingId && editingId !== areaId) {
        hierTables.forEach(tb => { if (tb.area_code.toUpperCase() === editingId) tb.area_code = areaId; });
        hierSegments.forEach(s => { if (s.table_id === `${AREA_SEG_PREFIX}${editingId}`) s.table_id = `${AREA_SEG_PREFIX}${areaId}`; });
        if (selectedAreaId === editingId) selectedAreaId = areaId;
      }
    } else {
      hierAreas.push(areaPayload);
      selectedAreaId = areaId;
    }
    if (areaModalInstance) areaModalInstance.hide();
    renderAreasColumn();
    showToast(`✅ 已儲存區域 ${areaId}`);
  } catch (err) {
    toggleLoader(false);
    alert('儲存區域異常：' + err.message);
  }
}

export async function deleteAreaItem(areaId) {
  if (hierTables.some(t => t.area_code === areaId)) return alert('此區域底下尚有盤點表，請先移走或刪除盤點表');
  if (!confirm(`確定要刪除區域「${areaId}」嗎？`)) return;

  toggleLoader(true, `正在刪除區域 ${areaId}...`);
  try {
    const res = await fetchBackend('deleteAreaRecord', { unitCode: unitPrefix, areaId });
    toggleLoader(false);
    if (!res || !res.success) return alert('刪除區域失敗：' + (res?.message || '未知錯誤'));

    hierAreas = hierAreas.filter(a => a.area_id !== areaId);
    hierSegments = hierSegments.filter(s => s.table_id !== `${AREA_SEG_PREFIX}${areaId}`);
    if (selectedAreaId === areaId) selectedAreaId = hierAreas[0]?.area_id || null;
    renderAreasColumn();
    showToast(`✅ 已刪除區域 ${areaId}`);
  } catch (err) {
    toggleLoader(false);
    alert('刪除區域異常：' + err.message);
  }
}

export function syncTableIdPreview() {
  const areaId = (document.getElementById('t-area-id')?.value || '').trim().toUpperCase();
  const code = (document.getElementById('t-table-code')?.value || '').trim().toUpperCase();
  const idEl = document.getElementById('t-table-id');
  if (idEl && areaId && code) idEl.value = `${areaId}${code}`;
}

export function openTableModal(tableId = '') {
  if (!selectedAreaId && !tableId) return alert('請先選擇所屬區域');
  const existing = tableId ? hierTables.find(t => t.table_id === tableId) : null;
  const areaId = existing ? existing.area_code : selectedAreaId;
  document.getElementById('t-editing-id').value = existing ? existing.table_id : '';
  document.getElementById('t-area-id').value = areaId;
  const usedIds = new Set(hierTables.map(t => String(t.table_id || '').toUpperCase()));
  const nextObj = existing
    ? { tCode: existing.table_code, tId: existing.table_id }
    : findNextAvailableTableCodeInSeg(areaId, selectedTableSegmentNo, usedIds, 0);
  document.getElementById('t-table-code').value = nextObj.tCode;
  document.getElementById('t-table-id').value = nextObj.tId;
  document.getElementById('t-table-name').value = existing ? existing.table_name : '';
  document.getElementById('t-table-desc').value = existing ? existing.table_desc : '';
  const lockChk = document.getElementById('t-is-locked');
  if (lockChk) lockChk.checked = existing ? !!existing.is_locked : false;

  if (!tableModalInstance) tableModalInstance = new window.bootstrap.Modal(document.getElementById('tableEditModal'));
  tableModalInstance.show();
}

export async function submitTableEdit() {
  const editingId = document.getElementById('t-editing-id').value.trim().toUpperCase();
  const areaId = document.getElementById('t-area-id').value.trim().toUpperCase();
  let tableCode = document.getElementById('t-table-code').value.trim().toUpperCase();
  const tableId = document.getElementById('t-table-id').value.trim().toUpperCase();
  if (tableId.startsWith(areaId) && tableId.length > areaId.length) {
    tableCode = tableId.slice(areaId.length);
  }
  const tableName = document.getElementById('t-table-name').value.trim();
  const tableDesc = document.getElementById('t-table-desc').value.trim();
  const isLocked = !!document.getElementById('t-is-locked')?.checked;

  if (!tableCode || !tableId || !tableName) return alert('請填寫盤點表代碼、編號與名稱');

  const dup = hierTables.find(t =>
    String(t.table_id || '').toUpperCase() === tableId &&
    String(t.table_id || '').toUpperCase() !== editingId
  );
  if (dup) return alert(`❌ 盤點表編號重複！\n「${tableId}」已被盤點表【${dup.table_name}】使用，請更換其他編號。`);

  const firstChar = tableCode.charAt(0);
  const alphaIdx = ALPHABET.indexOf(firstChar);
  const targetSegNo = alphaIdx >= 0 ? (alphaIdx + 1) : 0;

  const existing = editingId ? hierTables.find(x => x.table_id.toUpperCase() === editingId) : null;
  if (existing) {
    const isUnchanged =
      String(existing.table_code || '').toUpperCase() === tableCode &&
      String(existing.table_id || '').toUpperCase() === tableId &&
      String(existing.area_code || '').toUpperCase() === areaId &&
      String(existing.table_name || '').trim() === tableName &&
      String(existing.table_desc || '').trim() === tableDesc &&
      (Number(existing.segment_no ?? existing.is_section_start) || 0) === targetSegNo &&
      !!existing.is_locked === isLocked;
    if (isUnchanged) {
      if (tableModalInstance) tableModalInstance.hide();
      showToast('盤點表資料無異動，無需更新');
      return;
    }
  }

  let autoSegPayload = null;
  if (targetSegNo > 0) {
    const segKey = `${AREA_SEG_PREFIX}${areaId}`;
    const hasSeg = hierSegments.some(s => s.table_id === segKey && Number(s.segment_no) === targetSegNo);
    if (!hasSeg) {
      autoSegPayload = {
        segment_id: `AREA_${areaId}_SEG_${Date.now()}`,
        unit_code: unitPrefix,
        table_id: segKey,
        segment_no: targetSegNo,
        segment_name: `分段 ${firstChar}`
      };
    }
  }

  const tablePayload = {
    table_id: tableId,
    unit_code: unitPrefix,
    area_code: areaId,
    table_code: tableCode,
    table_name: tableName,
    table_desc: tableDesc,
    segment_no: targetSegNo,
    is_section_start: targetSegNo,
    is_locked: isLocked
  };

  toggleLoader(true, `正在儲存盤點表 ${tableId}...`);
  try {
    const res = await fetchBackend('saveTableRecord', {
      unitCode: unitPrefix,
      oldTableId: editingId,
      table: tablePayload,
      autoSegment: autoSegPayload
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('儲存盤點表失敗：' + (res?.message || '未知錯誤'));

    if (autoSegPayload) hierSegments.push(autoSegPayload);
    if (existing) {
      Object.assign(existing, tablePayload);
      if (editingId && editingId !== tableId) {
        hierLocations.forEach(l => { if (l.table_id.toUpperCase() === editingId) l.table_id = tableId; });
        hierSegments.forEach(s => { if (s.table_id.toUpperCase() === editingId) s.table_id = tableId; });
        if (selectedTableId === editingId) selectedTableId = tableId;
      }
    } else {
      hierTables.push(tablePayload);
      selectedTableId = tableId;
    }
    if (tableModalInstance) tableModalInstance.hide();
    renderAreasColumn();
    showToast(targetSegNo > 0 ? `✅ 已儲存盤點表並歸類至「分段 ${firstChar}」` : `✅ 已儲存盤點表 ${tableId}`);
  } catch (err) {
    toggleLoader(false);
    alert('儲存盤點表異常：' + err.message);
  }
}

export async function deleteTableItem(tableId) {
  if (hierLocations.some(l => l.table_id === tableId)) return alert('此盤點表底下尚有儲位，請先移走或刪除儲位');
  if (!confirm(`確定要刪除盤點表「${tableId}」嗎？`)) return;

  toggleLoader(true, `正在刪除盤點表 ${tableId}...`);
  try {
    const res = await fetchBackend('deleteTableRecord', { unitCode: unitPrefix, tableId });
    toggleLoader(false);
    if (!res || !res.success) return alert('刪除盤點表失敗：' + (res?.message || '未知錯誤'));

    hierTables = hierTables.filter(t => t.table_id !== tableId);
    hierSegments = hierSegments.filter(s => s.table_id !== tableId);
    if (selectedTableId === tableId) selectedTableId = null;
    renderAreasColumn();
    showToast(`✅ 已刪除盤點表 ${tableId}`);
  } catch (err) {
    toggleLoader(false);
    alert('刪除盤點表異常：' + err.message);
  }
}

export function openLocEditModal(locCode = '') {
  if (!selectedTableId && !locCode) return alert('請先選擇盤點表');
  const existing = locCode ? hierLocations.find(l => l.loc_code === locCode) : null;
  const tblId = existing ? existing.table_id : selectedTableId;
  const defaultSeg = existing ? (Number(existing.segment_no ?? existing.row_no) || 0) : (Number(selectedSegmentNo) || 0);
  const usedLocSet = new Set(hierLocations.map(l => String(l.loc_code || '').toUpperCase()));
  const suggestedCode = existing ? existing.loc_code : findNextAvailableLocCode(tblId, defaultSeg, usedLocSet, 1).locCode;

  document.getElementById('l-editing-code').value = existing ? existing.loc_code : '';
  document.getElementById('l-table-id').value = tblId;
  document.getElementById('l-loc-code').value = suggestedCode;
  document.getElementById('l-segment-no').value = defaultSeg;
  document.getElementById('l-is-locked').checked = existing ? !!existing.is_locked : false;
  document.getElementById('l-drug-search').value = existing ? `${existing.drug_code} - ${existing.drug_name}` : '';
  document.getElementById('l-drug-code').value = existing ? existing.drug_code : '';
  document.getElementById('l-drug-name').value = existing ? existing.drug_name : '';
  document.getElementById('l-monthly-desc').value = existing ? existing.monthly_desc : '';
  document.getElementById('l-drug-remark').value = existing ? existing.drug_remark : '';
  document.getElementById('l-daily-notice').value = existing ? existing.daily_notice : '';
  const dd = document.getElementById('l-drug-dropdown');
  if (dd) dd.style.display = 'none';

  if (!locModalInstance) locModalInstance = new window.bootstrap.Modal(document.getElementById('locEditModal'));
  locModalInstance.show();
}

export function handleLocDrugFuzzySearch() {
  const kw = (document.getElementById('l-drug-search')?.value || '').toLowerCase().trim();
  const dd = document.getElementById('l-drug-dropdown');
  if (!dd) return;
  if (!kw) { dd.style.display = 'none'; return; }

  const terms = kw.split(/\s+/);
  const matches = drugMasterSelectList.filter(d => {
    const str = `${d.inv_code || ''} ${d.price_code || ''} ${d.drug_name || ''}`.toLowerCase();
    return terms.every(t => str.includes(t));
  }).slice(0, 20);

  if (!matches.length) {
    dd.innerHTML = '<div class="p-2 small text-muted">藥品主檔查無相符藥品（可直接於下方手動輸入）</div>';
    dd.style.display = 'block';
    return;
  }

  window.__hierLocPickCandidates = matches;
  dd.innerHTML = matches.map((d, idx) => {
    const code = d.inv_code || d.price_code || '';
    const safeName = String(d.drug_name || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeCode = String(code).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safePrice = String(d.price_code || '-').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `
      <div class="search-dropdown-item" onclick="pickDrugFromMasterByIndex(${idx})">
        <div class="fw-bold text-primary">${safeCode} <span class="badge bg-light text-dark border ms-1">批價: ${safePrice}</span></div>
        <div class="small text-dark">${safeName}</div>
      </div>`;
  }).join('');
  dd.style.display = 'block';
}

export function pickDrugFromMaster(code, name) {
  const codeEl = document.getElementById('l-drug-code');
  const nameEl = document.getElementById('l-drug-name');
  const searchEl = document.getElementById('l-drug-search');
  const remarkEl = document.getElementById('l-drug-remark');
  const dd = document.getElementById('l-drug-dropdown');

  if (codeEl) codeEl.value = code || '';
  if (nameEl) nameEl.value = name || '';
  if (searchEl) searchEl.value = code ? `${code} - ${name || ''}` : (name || '');

  // 若新增儲位且藥品備註欄尚未輸入，自動帶入同 drug_code 的既有備註
  const editingCode = (document.getElementById('l-editing-code')?.value || '').trim().toUpperCase();
  if (!editingCode && remarkEl && !remarkEl.value.trim() && code) {
    const matchedLoc = hierLocations.find(
      l => String(l.drug_code || '').trim().toUpperCase() === String(code).trim().toUpperCase() &&
           String(l.drug_remark || '').trim() !== ''
    );
    if (matchedLoc) {
      remarkEl.value = String(matchedLoc.drug_remark || '').trim();
    }
  }

  if (dd) dd.style.display = 'none';
}

export function pickDrugFromMasterByIndex(idx) {
  const list = window.__hierLocPickCandidates || [];
  const d = list[idx];
  if (!d) return;
  const code = d.inv_code || d.price_code || '';
  pickDrugFromMaster(code, d.drug_name || '');
}

export async function submitLocEdit() {
  const editingCode = document.getElementById('l-editing-code').value.trim().toUpperCase();
  const tblId = document.getElementById('l-table-id').value.trim().toUpperCase();
  const newLocCode = document.getElementById('l-loc-code').value.trim().toUpperCase();
  const inputSegNo = Number(document.getElementById('l-segment-no').value) || 0;
  const isLocked = !!document.getElementById('l-is-locked').checked;
  const drugCode = document.getElementById('l-drug-code').value.trim();
  const drugName = document.getElementById('l-drug-name').value.trim();
  const monthlyDesc = document.getElementById('l-monthly-desc').value.trim();
  const drugRemark = document.getElementById('l-drug-remark').value.trim();
  const dailyNotice = document.getElementById('l-daily-notice').value.trim();

  if (!newLocCode) return alert('請輸入儲位碼');
  if (!drugCode || !drugName) return alert('請填寫或從藥品主檔選取藥品代碼與藥品名稱');

  const dup = hierLocations.find(l =>
    String(l.loc_code || '').toUpperCase() === newLocCode &&
    String(l.loc_code || '').toUpperCase() !== editingCode
  );
  if (dup) {
    return alert(`❌ 儲位碼重複！\n「${newLocCode}」已被藥品【${dup.drug_code} - ${dup.drug_name}】使用（盤點表：${dup.table_id}），請更換其他編號。`);
  }

  let targetTableId = tblId;
  let targetSegNo = inputSegNo;

  if (newLocCode !== editingCode) {
    const sortedTables = [...hierTables].sort((a, b) => (b.table_id || '').length - (a.table_id || '').length);
    const matchedTbl = sortedTables.find(t => t.table_id && newLocCode.startsWith(t.table_id.toUpperCase()));
    if (matchedTbl) {
      targetTableId = matchedTbl.table_id.toUpperCase();
      const rest = newLocCode.slice(targetTableId.length);
      if (/^[0-9]/.test(rest)) {
        targetSegNo = Number(rest.charAt(0));
      }
    }
  }

  const existing = editingCode
    ? hierLocations.find(l => String(l.loc_code || '').toUpperCase() === editingCode)
    : null;

  if (existing) {
    const isUnchanged =
      String(existing.loc_code || '').toUpperCase() === newLocCode &&
      String(existing.table_id || '').toUpperCase() === targetTableId &&
      (Number(existing.segment_no ?? existing.row_no) || 0) === targetSegNo &&
      !!existing.is_locked === isLocked &&
      String(existing.drug_code || '').trim() === drugCode &&
      String(existing.drug_name || '').trim() === drugName &&
      String(existing.monthly_desc || '').trim() === monthlyDesc &&
      String(existing.drug_remark || '').trim() === drugRemark &&
      String(existing.daily_notice || '').trim() === dailyNotice;

    if (isUnchanged) {
      if (locModalInstance) locModalInstance.hide();
      showToast('儲位資料無異動，無需更新');
      return;
    }
  }

  let autoSegPayload = null;
  if (targetSegNo > 0) {
    const hasSeg = hierSegments.some(s => s.table_id === targetTableId && Number(s.segment_no) === targetSegNo);
    if (!hasSeg) {
      autoSegPayload = {
        segment_id: `${targetTableId}_SEG_${Date.now()}`,
        unit_code: unitPrefix,
        table_id: targetTableId,
        segment_no: targetSegNo,
        segment_name: `第 ${targetSegNo} 分段`
      };
    }
  }

  const locPayload = {
    loc_uid: existing ? (existing.loc_uid || '') : '',
    loc_code: newLocCode,
    unit_code: unitPrefix,
    table_id: targetTableId,
    row_no: String(targetSegNo),
    pos_no: newLocCode.slice(-3) || existing?.pos_no || '001',
    segment_no: targetSegNo,
    is_locked: isLocked,
    drug_code: drugCode,
    drug_name: drugName,
    monthly_desc: monthlyDesc,
    drug_remark: drugRemark,
    daily_notice: dailyNotice
  };

  toggleLoader(true, `正在儲存儲位 ${newLocCode}...`);
  try {
    const res = await fetchBackend('saveLocationRecord', {
      unitCode: unitPrefix,
      oldLocCode: editingCode,
      location: locPayload,
      autoSegment: autoSegPayload
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('儲存儲位失敗：' + (res?.message || '未知錯誤'));

    locPayload.loc_uid = res.loc_uid || locPayload.loc_uid;
    if (autoSegPayload) hierSegments.push(autoSegPayload);
    if (existing) Object.assign(existing, locPayload);
    else hierLocations.push(locPayload);

    // 同步前端目前載入中所有相同 drug_code 儲位的藥品備註
    const targetDrugKey = drugCode.trim().toUpperCase();
    if (targetDrugKey) {
      hierLocations.forEach(item => {
        if (String(item.drug_code || '').trim().toUpperCase() === targetDrugKey) {
          item.drug_remark = drugRemark;
        }
      });
    }

    if (locModalInstance) locModalInstance.hide();
    renderAreasColumn();
    showToast(`✅ 已儲存儲位 ${newLocCode}（同藥品備註已同步）`);
  } catch (err) {
    toggleLoader(false);
    alert('儲存儲位異常：' + err.message);
  }
}

export async function deleteLocItem(locCode) {
  if (!confirm(`確定要刪除儲位「${locCode}」嗎？`)) return;
  const target = hierLocations.find(l => l.loc_code === locCode);
  toggleLoader(true, `正在刪除儲位 ${locCode}...`);
  try {
    const res = await fetchBackend('deleteLocationRecord', {
      unitCode: unitPrefix,
      locCode,
      locUid: target?.loc_uid || ''
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('刪除儲位失敗：' + (res?.message || '未知錯誤'));

    hierLocations = hierLocations.filter(l => l.loc_code !== locCode);
    selectedHierLocCodes.delete(locCode);
    renderAreasColumn();
    showToast(`✅ 已刪除儲位 ${locCode}`);
  } catch (err) {
    toggleLoader(false);
    alert('刪除儲位異常：' + err.message);
  }
}

function syncHierBatchMoveUI() {
  const bar = document.getElementById('hier-batch-move-bar');
  const countBadge = document.getElementById('hier-checked-count');
  const tblSel = document.getElementById('hier-batch-target-table');
  if (!bar || !countBadge) return;

  const validCodesInCurrentTable = new Set(
    hierLocations.filter(l => l.table_id === selectedTableId).map(l => l.loc_code)
  );
  for (const c of Array.from(selectedHierLocCodes)) {
    if (!validCodesInCurrentTable.has(c)) selectedHierLocCodes.delete(c);
  }

  const cnt = selectedHierLocCodes.size;
  countBadge.innerText = `已選 ${cnt} 個儲位`;
  bar.classList.toggle('d-none', cnt === 0 || !selectedTableId);

  if (tblSel && cnt > 0) {
    const prevVal = tblSel.value || selectedTableId;
    tblSel.innerHTML = hierTables.map(t =>
      `<option value="${t.table_id}" ${t.table_id === prevVal ? 'selected' : ''}>${t.table_id} - ${t.table_name}</option>`
    ).join('');
    syncHierBatchTargetSegments();
  }
}

export function syncHierBatchTargetSegments() {
  const tblSel = document.getElementById('hier-batch-target-table');
  const segSel = document.getElementById('hier-batch-target-seg');
  if (!tblSel || !segSel) return;

  const targetTblId = tblSel.value;
  const segs = hierSegments
    .filter(s => s.table_id === targetTblId && Number(s.segment_no) > 0)
    .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));

  let opts = `<option value="0">POOL（分段 0）</option>`;
  segs.forEach((s, idx) => {
    const sNo = Number(s.segment_no);
    opts += `<option value="${sNo}">分段 #${idx + 1}（${s.segment_name || `第 ${sNo} 分段`}）</option>`;
  });
  segSel.innerHTML = opts;
}

export function toggleHierLocCheck(locCode, checked) {
  if (checked) selectedHierLocCodes.add(locCode);
  else selectedHierLocCodes.delete(locCode);
  syncHierBatchMoveUI();
}

export function toggleSelectAllHierLocs(selectAll) {
  if (!selectedTableId) return;
  const locs = hierLocations.filter(l => l.table_id === selectedTableId);
  if (selectAll) locs.forEach(l => selectedHierLocCodes.add(l.loc_code));
  else selectedHierLocCodes.clear();
  syncHierBatchMoveUI();
  renderLocationsColumn();
}

export function batchMoveSelectedHierLocs() {
  if (!selectedHierLocCodes.size) return alert('請先勾選要移動的儲位');
  const targetTblId = document.getElementById('hier-batch-target-table')?.value;
  const targetSegNo = Number(document.getElementById('hier-batch-target-seg')?.value) || 0;
  if (!targetTblId) return alert('請選擇目標盤點表');

  let movedCount = 0;
  hierLocations.forEach(l => {
    if (l.table_id === selectedTableId && selectedHierLocCodes.has(l.loc_code)) {
      if (l.table_id !== targetTblId || Number(l.segment_no ?? l.row_no) !== targetSegNo) {
        l.table_id = targetTblId;
        l.segment_no = targetSegNo;
        l.row_no = String(targetSegNo);
        movedCount++;
      }
    }
  });

  selectedHierLocCodes.clear();
  syncHierBatchMoveUI();
  if (movedCount === 0) {
    showToast('所選儲位已在目標位置，無異動');
    return;
  }
  markBatchDirty(`已批次移動 ${movedCount} 個儲位至 ${targetTblId}`);
}

export async function unlockAllHierarchyExceptProtected() {
  const protectedAreas = new Set(['BFY', 'BFZ']);

  const ok = confirm(
    '⚠️ 確定要取消所有區域的鎖定嗎？\n\n' +
    '• 系統將解開所有「區域、盤點表、儲位」的鎖頭\n' +
    '• 只有 BFY 與 BFZ 兩個區域會維持原本鎖定狀態，不會解開\n' +
    '• 確認後將直接存檔並更新至資料庫'
  );
  if (!ok) return;

  const isProtectedAreaCode = (code) => {
    const c = String(code || '').trim().toUpperCase();
    return protectedAreas.has(c);
  };

  // 建立受保護（BFY / BFZ）的 area_id 與 table_id 集合
  const protectedAreaIds = new Set();
  for (const a of (hierAreas || [])) {
    if (isProtectedAreaCode(a.area_code) || isProtectedAreaCode(a.area_id)) {
      protectedAreaIds.add(String(a.area_id || '').trim().toUpperCase());
    }
  }

  const protectedTableIds = new Set();
  for (const t of (hierTables || [])) {
    const aCode = String(t.area_code || '').trim().toUpperCase();
    const tId = String(t.table_id || '').trim().toUpperCase();
    if (protectedAreaIds.has(aCode) || isProtectedAreaCode(aCode) || tId.startsWith('BFY') || tId.startsWith('BFZ')) {
      protectedTableIds.add(tId);
    }
  }

  let unlockedAreaCount = 0;
  let unlockedTableCount = 0;
  let unlockedLocCount = 0;

  // 1. 區域解鎖（排除 BFY / BFZ）
  for (const a of (hierAreas || [])) {
    const aId = String(a.area_id || '').trim().toUpperCase();
    if (protectedAreaIds.has(aId) || isProtectedAreaCode(a.area_code)) continue;
    if (Number(a.is_locked) === 1 || a.is_locked === true) {
      a.is_locked = 0;
      unlockedAreaCount++;
    }
  }

  // 2. 盤點表解鎖（排除 BFY / BFZ 底下）
  for (const t of (hierTables || [])) {
    const tId = String(t.table_id || '').trim().toUpperCase();
    if (protectedTableIds.has(tId)) continue;
    if (Number(t.is_locked) === 1 || t.is_locked === true) {
      t.is_locked = 0;
      unlockedTableCount++;
    }
  }

  // 3. 儲位解鎖（排除 BFY / BFZ 底下）
  for (const l of (hierLocations || [])) {
    const tId = String(l.table_id || '').trim().toUpperCase();
    const lCode = String(l.loc_code || '').trim().toUpperCase();
    if (protectedTableIds.has(tId) || lCode.startsWith('BFY') || lCode.startsWith('BFZ')) continue;
    if (Number(l.is_locked) === 1 || l.is_locked === true) {
      l.is_locked = 0;
      unlockedLocCount++;
    }
  }

  if (unlockedAreaCount === 0 && unlockedTableCount === 0 && unlockedLocCount === 0) {
    showToast('目前除了 BFY 與 BFZ 外，沒有其他已鎖定的項目');
    return;
  }

  toggleLoader(true, '正在取消所有鎖定並更新資料庫...');
  try {
    const res = await fetchBackend('saveFullHierarchy', {
      areas: JSON.stringify(hierAreas || []),
      tables: JSON.stringify(hierTables || []),
      locations: JSON.stringify(hierLocations || []),
      segments: JSON.stringify(hierSegments || [])
    });
    toggleLoader(false);
    if (!res || !res.success) {
      return alert('取消鎖定存檔失敗：' + (res?.message || '未知錯誤'));
    }

    if (typeof renderHierarchy === 'function') renderHierarchy();
    else if (typeof loadHierarchyData === 'function') loadHierarchyData();

    showToast(`已取消鎖定：區域 ${unlockedAreaCount}、盤點表 ${unlockedTableCount}、儲位 ${unlockedLocCount}（BFY / BFZ 已保留）`);
  } catch (err) {
    toggleLoader(false);
    alert('取消鎖定異常：' + err.message);
  }
}
