import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';
import { session, DEPT_NAME, currentDept } from './config.js';

const UNIT_PREFIX_MAP = { opd: 'BA', ipd: 'BF', erd: 'BE', comp: 'BG' };
const UNIT_CODES_ALL = ['BA', 'BF', 'BE', 'BG'];
const PROTECTED_SUFFIXES = ['YYY', 'ZZZ'];
const PROTECTED_EXACT_OR_PREFIX = ['BFY', 'BFZ', 'BAY', 'BAZ'];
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
let selectedHierLocUids = new Set();
let showVoidLocations = false;
let lastCheckedHierLocUid = null;

const collapsedTableSegs = new Set();
const collapsedLocSegs = new Set();

let draggingTableId = null;
let draggingLocUid = null;
let droppedOnParent = false;

function isProtectedCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return false;
  if (PROTECTED_EXACT_OR_PREFIX.some(p => c === p || c.startsWith(p))) return true;
  if (PROTECTED_SUFFIXES.some(suf => c.endsWith(suf))) return true;
  for (const u of UNIT_CODES_ALL) {
    if (
      c.startsWith(`${u}YYY`) ||
      c.startsWith(`${u}ZZZ`) ||
      c === `${u}Y` ||
      c === `${u}Z`
    ) {
      return true;
    }
  }
  return false;
}

function isProtectedArea(area) {
  if (!area) return false;
  return isProtectedCode(area.area_id) || isProtectedCode(area.area_code);
}

function getProtectedAreaIdsSet() {
  const set = new Set();
  for (const a of (hierAreas || [])) {
    if (isProtectedArea(a) && a.area_id) {
      set.add(String(a.area_id).trim().toUpperCase());
    }
  }
  return set;
}

function getProtectedTableIdsSet(protectedAreaIds = null) {
  const pAreas = protectedAreaIds || getProtectedAreaIdsSet();
  const set = new Set();
  for (const t of (hierTables || [])) {
    const tId = String(t.table_id || '').trim().toUpperCase();
    const aCode = String(t.area_code || '').trim().toUpperCase();
    if (isProtectedCode(tId) || isProtectedCode(aCode) || pAreas.has(aCode)) {
      if (tId) set.add(tId);
    }
  }
  return set;
}

function isProtectedTable(table, protectedAreaIds = null) {
  if (!table) return false;
  const pAreas = protectedAreaIds || getProtectedAreaIdsSet();
  const tId = String(table.table_id || '').trim().toUpperCase();
  const aCode = String(table.area_code || '').trim().toUpperCase();
  return isProtectedCode(tId) || isProtectedCode(aCode) || pAreas.has(aCode);
}

function isProtectedLocation(loc, protectedTableIds = null) {
  if (!loc) return false;
  const pTables = protectedTableIds || getProtectedTableIdsSet();
  const tId = String(loc.table_id || '').trim().toUpperCase();
  const lCode = String(loc.loc_code || '').trim().toUpperCase();
  return isProtectedCode(lCode) || (tId && pTables.has(tId));
}

function generateLocalLocUid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `LOC_${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  }
  return `LOC_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

function ensureLocUid(loc) {
  if (!loc) return '';
  if (!loc.loc_uid || !String(loc.loc_uid).trim()) {
    loc.loc_uid = generateLocalLocUid();
  }
  return String(loc.loc_uid).trim();
}

function isLocVoid(loc) {
  return String(loc?.status || '成立').trim() === '作廢';
}

function hasBoundDrug(loc) {
  return !!(String(loc?.drug_code || '').trim() || String(loc?.drug_name || '').trim());
}

function findLocByKey(key) {
  if (!key) return null;
  const s = String(key).trim();
  return (
    hierLocations.find(l => String(l.loc_uid || '').trim() === s) ||
    hierLocations.find(l => String(l.loc_code || '').trim().toUpperCase() === s.toUpperCase()) ||
    null
  );
}

function getActiveLocations() {
  return (hierLocations || []).filter(l => !isLocVoid(l));
}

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

/**
 * 依「單位(2) + 區域(A-Z, 1) + 盤點表(分段A-Z + 排序A-Z, 2) + 儲位(分段1-9 + 流水001-999, 4)」
 * 重新同步區域編號、盤點表分段/編號與旗下未鎖定儲位的 loc_code（全程保留 loc_uid 不變）
 */
function reencodeHierarchyCodes({ targetAreaId = null, targetTableId = null, syncTables = true, syncLocations = true } = {}) {
  const usedAreaIds = new Set(
    hierAreas.filter(a => a.is_locked && a.area_id).map(a => String(a.area_id).toUpperCase())
  );

  const areaIdRemap = {};
  hierAreas.forEach((a, aIdx) => {
    const oldId = String(a.area_id || '').toUpperCase();
    const letter = ALPHABET[aIdx] || 'Z';
    const uCode = String(a.unit_code || unitPrefix).trim().toUpperCase().slice(0, 2) || unitPrefix;

    if (!a.is_locked) {
      let candidateId = `${uCode}${letter}`;
      if (usedAreaIds.has(candidateId) && candidateId !== oldId) {
        const nextObj = findNextAvailableAreaCode(usedAreaIds);
        candidateId = nextObj.id;
      }
      a.area_code = candidateId.slice(-1);
      a.area_id = candidateId;
      usedAreaIds.add(candidateId);
      if (oldId && oldId !== candidateId) {
        areaIdRemap[oldId] = candidateId;
        if (selectedAreaId === oldId) selectedAreaId = candidateId;
      }
    } else if (oldId) {
      usedAreaIds.add(oldId);
    }
  });

  if (Object.keys(areaIdRemap).length > 0) {
    hierTables.forEach(t => {
      const aKey = String(t.area_code || '').toUpperCase();
      if (areaIdRemap[aKey]) t.area_code = areaIdRemap[aKey];
    });
    hierSegments.forEach(s => {
      if (s.table_id && s.table_id.startsWith(AREA_SEG_PREFIX)) {
        const rawA = s.table_id.slice(AREA_SEG_PREFIX.length).toUpperCase();
        if (areaIdRemap[rawA]) s.table_id = `${AREA_SEG_PREFIX}${areaIdRemap[rawA]}`;
      }
    });
  }

  const tableIdRemap = {};
  const areasToProcess = targetAreaId
    ? [String(targetAreaId).toUpperCase()]
    : hierAreas.map(a => String(a.area_id || '').toUpperCase()).filter(Boolean);

  if (syncTables) {
    const usedTableIds = new Set(
      hierTables.filter(t => t.is_locked && t.table_id).map(t => String(t.table_id).toUpperCase())
    );

    for (const aId of areasToProcess) {
      const areaSegKey = `${AREA_SEG_PREFIX}${aId}`;
      const areaSegs = hierSegments
        .filter(s => s.table_id === areaSegKey && Number(s.segment_no) > 0)
        .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));

      const segNoMap = {};
      areaSegs.forEach((sg, idx) => {
        segNoMap[Number(sg.segment_no)] = idx + 1;
      });

      const areaTbls = hierTables.filter(t => String(t.area_code || '').toUpperCase() === aId);
      const minorCounterBySeg = {};

      areaTbls.forEach(t => {
        const oldTId = String(t.table_id || '').toUpperCase();
        const rawSeg = Number(t.segment_no ?? t.is_section_start) || 0;
        const normSeg = rawSeg > 0 && segNoMap[rawSeg] ? segNoMap[rawSeg] : 0;
        t.segment_no = normSeg;
        t.is_section_start = normSeg;

        if (t.is_locked) {
          if (oldTId) usedTableIds.add(oldTId);
          return;
        }

        const startMin = minorCounterBySeg[normSeg] || 0;
        const picked = findNextAvailableTableCodeInSeg(aId, normSeg, usedTableIds, startMin);
        minorCounterBySeg[normSeg] = picked.nextMinor;
        usedTableIds.add(picked.tId);

        t.table_code = picked.tCode;
        t.table_id = picked.tId;

        if (oldTId && oldTId !== picked.tId) {
          tableIdRemap[oldTId] = picked.tId;
          if (selectedTableId === oldTId) selectedTableId = picked.tId;
        }
      });
    }

    if (Object.keys(tableIdRemap).length > 0) {
      hierLocations.forEach(l => {
        const tKey = String(l.table_id || '').toUpperCase();
        if (tableIdRemap[tKey]) l.table_id = tableIdRemap[tKey];
      });
      hierSegments.forEach(s => {
        const tKey = String(s.table_id || '').toUpperCase();
        if (tableIdRemap[tKey]) s.table_id = tableIdRemap[tKey];
      });
    }
  }

  if (syncLocations) {
    const targetTableSet = new Set();
    if (targetTableId) {
      const mapped = tableIdRemap[String(targetTableId).toUpperCase()] || String(targetTableId).toUpperCase();
      targetTableSet.add(mapped);
    } else {
      hierTables.forEach(t => {
        const aId = String(t.area_code || '').toUpperCase();
        if (areasToProcess.includes(aId) && t.table_id) {
          targetTableSet.add(String(t.table_id).toUpperCase());
        }
      });
    }

    const usedLocCodes = new Set(
      hierLocations
        .filter(l => !isLocVoid(l) && l.loc_code && (l.is_locked || !targetTableSet.has(String(l.table_id || '').toUpperCase())))
        .map(l => String(l.loc_code).toUpperCase())
    );

    for (const tId of targetTableSet) {
      const tblSegs = hierSegments
        .filter(s => String(s.table_id || '').toUpperCase() === tId && Number(s.segment_no) > 0)
        .sort((a, b) => Number(a.segment_no) - Number(b.segment_no));

      const segRemap = {};
      tblSegs.forEach((sg, idx) => {
        segRemap[Number(sg.segment_no)] = idx + 1;
      });

      const seqBySeg = {};
      hierLocations.forEach(l => {
        ensureLocUid(l);
        if (String(l.table_id || '').toUpperCase() !== tId || isLocVoid(l)) return;

        const rawSeg = Number(l.segment_no ?? l.row_no) || 0;
        const mappedSeg = rawSeg > 0 && segRemap[rawSeg] ? segRemap[rawSeg] : 0;
        l.segment_no = mappedSeg;
        l.row_no = String(mappedSeg);

        if (l.is_locked && l.loc_code) {
          usedLocCodes.add(String(l.loc_code).toUpperCase());
          return;
        }

        const startSeq = seqBySeg[mappedSeg] || 1;
        const picked = findNextAvailableLocCode(tId, mappedSeg, usedLocCodes, startSeq);
        usedLocCodes.add(picked.locCode);
        seqBySeg[mappedSeg] = picked.nextSeq;
        l.pos_no = picked.posStr;
        l.loc_code = picked.locCode;
      });
    }
  }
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

export function openHierarchyWithAuth() {
  const userId = session?.userId || session?.id || sessionStorage.getItem('userId') || '';
  if (!userId) return alert('請先登入員工編號');

  const portalKey = `hierarchy_${currentDept || 'ipd'}`;
  toggleLoader(true, '正在驗證權限...');
  fetchBackend('checkLogin', { id: userId, portalKey }).then(res => {
    toggleLoader(false);
    if (!res || !res.success) {
      return alert(res?.message || `權限不足，無法進入【${DEPT_NAME}】分層儲位維護`);
    }
    initHierarchyMaintenance();
  }).catch(err => {
    toggleLoader(false);
    alert('權限驗證失敗：' + err.message);
  });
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

export function toggleShowVoidLocations() {
  showVoidLocations = !showVoidLocations;
  renderLocationsColumn();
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
    hierLocations = (res.locations || []).map(l => {
      const copy = {
        ...l,
        is_locked: !!l.is_locked,
        segment_no: Number(l.row_no) || 0,
        status: String(l.status || '成立').trim() === '作廢' ? '作廢' : '成立'
      };
      ensureLocUid(copy);
      return copy;
    });
    hierSegments = (res.segments || []).map(s => ({
      ...s,
      segment_no: Number(s.segment_no) || 1
    }));

    if (!selectedAreaId || !hierAreas.some(a => a.area_id === selectedAreaId)) {
      selectedAreaId = hierAreas[0]?.area_id || null;
    }
    selectedHierLocUids.clear();
    lastCheckedHierLocUid = null;
    setHierDirtyState(false);
    renderAreasColumn();
  }).catch(err => {
    if (!silent) toggleLoader(false);
    alert('連線失敗：' + err.message);
  });
}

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
  hierLocations.forEach(ensureLocUid);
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

  if (!confirm(`確定要針對盤點表【${tblLabel}】執行「儲位自動編碼」嗎？\n\n• 依分段（1-9）與順序（001-999）重編此盤點表「未上鎖且未作廢」的儲位碼\n• 儲位唯一識別碼 (loc_uid) 維持不變\n• 已上鎖 (🔒) 的儲位將維持原碼並自動避開重複\n• 執行後請記得點擊「存檔並更新」寫入資料庫`)) return;

  reencodeHierarchyCodes({
    targetAreaId: targetTable?.area_code || selectedAreaId,
    targetTableId: selectedTableId,
    syncTables: false,
    syncLocations: true
  });

  setHierDirtyState(true);
  renderLocationsColumn();
  showToast(`已完成【${selectedTableId}】儲位自動編碼，請記得點擊「存檔並更新」`, 'delete');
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
    const oldArea = t.area_code;
    t.area_code = targetAreaId;
    t.segment_no = 0;
    t.is_section_start = 0;
    if (selectedTableId === t.table_id) selectedTableId = null;
    draggingTableId = null;
    reencodeHierarchyCodes({ targetAreaId, syncTables: true, syncLocations: true });
    if (oldArea && oldArea !== targetAreaId) {
      reencodeHierarchyCodes({ targetAreaId: oldArea, syncTables: true, syncLocations: true });
    }
    markBatchDirty(`已將盤點表移至區域 ${targetAreaId} 並重新編碼`);
  }
}

export function handleTableDragOver(e) {
  if (!draggingLocUid) return;
  e.preventDefault();
  e.currentTarget.classList.add('border-warning', 'border-3');
}

export function handleTableDragLeave(e) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
}

export function handleTableDrop(e, targetTableId) {
  e.currentTarget.classList.remove('border-warning', 'border-3');
  if (!draggingLocUid) return;
  e.preventDefault();
  const l = findLocByKey(draggingLocUid);
  if (l && l.table_id !== targetTableId && !isLocVoid(l)) {
    droppedOnParent = true;
    const oldTblId = l.table_id;
    l.table_id = targetTableId;
    l.segment_no = 0;
    l.row_no = '0';
    draggingLocUid = null;
    reencodeHierarchyCodes({ targetTableId, syncTables: false, syncLocations: true });
    if (oldTblId && oldTblId !== targetTableId) {
      reencodeHierarchyCodes({ targetTableId: oldTblId, syncTables: false, syncLocations: true });
    }
    markBatchDirty(`已將儲位移至盤點表 ${targetTableId} 並重新編碼`);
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
    return { active: false, matchedAreaIds: null, matchedTableIds: null, matchedLocUids: null };
  }

  const tableMap = {};
  for (const t of hierTables) tableMap[t.table_id] = t;

  const matchedAreaIds = new Set();
  const matchedTableIds = new Set();
  const matchedLocUids = new Set();

  const targetDrug = String(activeHierSearchTarget.drugCode || '').trim().toLowerCase();
  const targetUid = String(activeHierSearchTarget.locUid || '').trim();
  const targetLoc = String(activeHierSearchTarget.locCode || '').trim().toLowerCase();

  for (const l of hierLocations) {
    ensureLocUid(l);
    const sameUid = targetUid && l.loc_uid === targetUid;
    const sameDrug = targetDrug && String(l.drug_code || '').trim().toLowerCase() === targetDrug;
    const sameLoc = targetLoc && String(l.loc_code || '').trim().toLowerCase() === targetLoc;
    if (sameUid || sameDrug || sameLoc) {
      matchedLocUids.add(l.loc_uid);
      if (l.table_id) {
        matchedTableIds.add(l.table_id);
        const tbl = tableMap[l.table_id];
        if (tbl?.area_code) matchedAreaIds.add(tbl.area_code);
      }
    }
  }

  return { active: true, matchedAreaIds, matchedTableIds, matchedLocUids };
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
    ensureLocUid(l);
    const tbl = tableMap[l.table_id];
    const area = tbl ? areaMap[tbl.area_code] : null;
    const voidTag = isLocVoid(l) ? ' [已作廢]' : '';
    const hay = [l.drug_code, l.drug_name, l.loc_code, l.loc_uid, tbl?.table_id, tbl?.table_name, area?.area_id, area?.area_name, isLocVoid(l) ? '作廢' : '成立'].join(' ').toLowerCase();

    if (tokens.every(tok => hay.includes(tok))) {
      candidates.push({
        locUid: l.loc_uid,
        drugCode: l.drug_code || '',
        drugName: (l.drug_name || '') + voidTag,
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
    locUid: item.locUid,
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
        reencodeHierarchyCodes({ syncTables: true, syncLocations: true });
        markBatchDirty('已更新區域排序並重新編碼');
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
// 第二層：盤點表（POOL 暫存池 + 分段框 + 取消分段 + 挪移自動重編）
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
    reencodeHierarchyCodes({ targetAreaId: selectedAreaId, syncTables: true, syncLocations: true });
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

  const match = getHierarchySearchMatches();
  const allVisibleTables = match.active
    ? hierTables.filter(t => match.matchedTableIds.has(t.table_id))
    : [...hierTables];

  const areaValidSegMap = new Map();
  for (const a of hierAreas) {
    const aId = String(a.area_id || '').toUpperCase();
    const segKey = `${AREA_SEG_PREFIX}${aId}`;
    const validNos = new Set(
      hierSegments
        .filter(s => s.table_id === segKey && Number(s.segment_no) > 0)
        .map(s => Number(s.segment_no))
    );
    areaValidSegMap.set(aId, validNos);
  }

  // 全域未分配暫存池（跨所有區域）
  const poolTables = allVisibleTables.filter(t => {
    const aId = String(t.area_code || '').toUpperCase();
    const sNo = Number(t.segment_no ?? t.is_section_start) || 0;
    const validNos = areaValidSegMap.get(aId);
    return sNo === 0 || !validNos || !validNos.has(sNo);
  });

  const areaTables = selectedAreaId
    ? allVisibleTables.filter(t => String(t.area_code || '').toUpperCase() === String(selectedAreaId).toUpperCase())
    : allVisibleTables;

  if (areaTables.length > 0 && (!selectedTableId || !areaTables.some(t => t.table_id === selectedTableId))) {
    selectedTableId = areaTables[0].table_id;
  } else if (areaTables.length === 0 && !poolTables.some(t => t.table_id === selectedTableId)) {
    selectedTableId = null;
  }

  const segKey = selectedAreaId ? `${AREA_SEG_PREFIX}${selectedAreaId}` : '';
  const segs = selectedAreaId
    ? hierSegments
        .filter(s => s.table_id === segKey && Number(s.segment_no) > 0)
        .sort((a, b) => Number(a.segment_no) - Number(b.segment_no))
    : [];

  const renderTableCards = (items, isGlobalPool = false) => {
    if (!items.length) return '<div class="text-center text-muted small py-2">無盤點表（可拖拉至此）</div>';
    return items.map(t => {
      const active = t.table_id === selectedTableId;
      const tblLocs = getActiveLocations().filter(l => l.table_id === t.table_id);
      const locCount = match.active
        ? tblLocs.filter(l => match.matchedLocUids.has(l.loc_uid)).length
        : tblLocs.length;
      const curAreaId = String(t.area_code || selectedAreaId || '').toUpperCase();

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
              ${isGlobalPool ? `<span class="badge ${active ? 'bg-warning text-dark' : 'bg-info text-dark'} me-1">${curAreaId || '-'}</span>` : ''}
              <span class="fw-bold text-truncate">${t.table_name}</span>
            </div>
            <span class="badge ${active ? 'bg-light text-dark' : 'bg-light text-dark border'}">${locCount} 儲</span>
          </div>
          <div class="d-flex justify-content-between align-items-center mt-1 ps-3">
            <select class="form-select form-select-sm py-0 px-1" style="font-size:0.7rem; width:auto;" onclick="event.stopPropagation()" onchange="moveTableToArea('${t.table_id}', this.value)">
              ${hierAreas.map(a => `<option value="${a.area_id}" ${a.area_id === curAreaId ? 'selected' : ''}>移至 ${a.area_id}</option>`).join('')}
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

  const isPoolCollapsed = collapsedTableSegs.has('GLOBAL_0');
  const poolHtml = `
    <div class="card border ${selectedTableSegmentNo === 0 ? 'border-warning border-2' : 'border-warning'} mb-2 shadow-xs">
      <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center bg-warning bg-opacity-25" style="cursor:pointer;" onclick="selectTableSegment(0)">
        <div class="fw-bold small text-dark d-flex align-items-center gap-1">
          <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleTableSegCollapse(0)" title="收合/展開">${isPoolCollapsed ? '▸' : '▾'}</button>
          <span class="badge bg-warning text-dark">全域 POOL</span>
          <span>全區未分配暫存池 (${poolTables.length})</span>
        </div>
        <span class="small ${selectedTableSegmentNo === 0 ? 'text-dark fw-bold' : 'text-muted'}">${selectedTableSegmentNo === 0 ? '● 新增目標' : ''}</span>
      </div>
      <div class="list-group list-group-flush hier-tbl-seg-list ${isPoolCollapsed ? 'd-none' : ''}" data-seg-no="0">
        ${renderTableCards(poolTables, true)}
      </div>
    </div>`;

  const segsHtml = (selectedAreaId && segs.length > 0)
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
              ${renderTableCards(itemsInSeg, false)}
            </div>
          </div>`;
      }).join('') + `</div>`
    : '<div id="hier-tbl-segs-wrapper"></div>';

  tblListEl.innerHTML = poolHtml + segsHtml;

  if (window.Sortable && !match.active) {
    const tblSegsWrapper = tblListEl.querySelector('#hier-tbl-segs-wrapper');
    if (tblSegsWrapper && selectedAreaId) {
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

          hierTables.forEach(t => {
            if (t.area_code !== selectedAreaId) return;
            const curSeg = Number(t.segment_no ?? t.is_section_start) || 0;
            if (curSeg > 0 && oldToNewSegNo[curSeg]) {
              const nextSegNo = oldToNewSegNo[curSeg];
              t.segment_no = nextSegNo;
              t.is_section_start = nextSegNo;
            }
          });

          const otherSegs = hierSegments.filter(s => s.table_id !== segKey);
          hierSegments = [...otherSegs, ...updatedAreaSegs];
          if (selectedTableSegmentNo > 0 && oldToNewSegNo[selectedTableSegmentNo]) {
            selectedTableSegmentNo = oldToNewSegNo[selectedTableSegmentNo];
          }

          reencodeHierarchyCodes({ targetAreaId: selectedAreaId, syncTables: true, syncLocations: true });
          markBatchDirty('已調整盤點表分段並重新編碼儲位');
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

          const targetBoxSegNo = Number(listEl.getAttribute('data-seg-no')) || 0;
          const affectedAreas = new Set();

          if (targetBoxSegNo === 0) {
            listEl.querySelectorAll('.hier-table-item').forEach(itemEl => {
              const id = itemEl.getAttribute('data-table-id');
              const found = hierTables.find(t => t.table_id === id);
              if (found) {
                found.segment_no = 0;
                found.is_section_start = 0;
                if (found.area_code) affectedAreas.add(String(found.area_code).toUpperCase());
              }
            });
          } else if (selectedAreaId) {
            const newOrderedInArea = [];
            tblListEl.querySelectorAll('.hier-tbl-seg-list').forEach(box => {
              const sNo = Number(box.getAttribute('data-seg-no')) || 0;
              if (sNo === 0) return;
              box.querySelectorAll('.hier-table-item').forEach(itemEl => {
                const id = itemEl.getAttribute('data-table-id');
                const found = hierTables.find(t => t.table_id === id);
                if (found) {
                  const prevArea = found.area_code;
                  found.area_code = selectedAreaId;
                  found.segment_no = sNo;
                  found.is_section_start = sNo;
                  newOrderedInArea.push(found);
                  affectedAreas.add(String(selectedAreaId).toUpperCase());
                  if (prevArea) affectedAreas.add(String(prevArea).toUpperCase());
                }
              });
            });
            const others = hierTables.filter(t => t.area_code !== selectedAreaId);
            hierTables = [...others, ...newOrderedInArea];
          }

          for (const aId of affectedAreas) {
            reencodeHierarchyCodes({ targetAreaId: aId, syncTables: true, syncLocations: true });
          }
          markBatchDirty('已更新盤點表分段、排序並重新編碼儲位');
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

export async function moveTableToArea(tableId, newAreaId) {
  const t = hierTables.find(x => x.table_id === tableId);
  if (!t || t.area_code === newAreaId) return;
  const oldAreaId = t.area_code;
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
    reencodeHierarchyCodes({ targetAreaId: newAreaId, syncTables: true, syncLocations: true });
    if (oldAreaId) reencodeHierarchyCodes({ targetAreaId: oldAreaId, syncTables: true, syncLocations: true });
    setHierDirtyState(true);
    renderAreasColumn();
    showToast(`已將盤點表移至區域 ${newAreaId} 並重新編碼，請記得按「存檔並更新」`);
  } catch (err) {
    toggleLoader(false);
    alert('移動異常：' + err.message);
  }
}

// ==========================================
// 第三層：儲位（以 loc_uid 為主鍵，依 loc_code 排序顯示）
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
    reencodeHierarchyCodes({ targetTableId: selectedTableId, syncTables: false, syncLocations: true });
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

export async function duplicateLocItem(locKey) {
  const orig = findLocByKey(locKey);
  if (!orig) return;
  const usedLocSet = new Set(getActiveLocations().map(l => String(l.loc_code || '').toUpperCase()));
  const picked = findNextAvailableLocCode(orig.table_id, 0, usedLocSet, 1);

  const newLoc = {
    loc_uid: generateLocalLocUid(),
    loc_code: picked.locCode,
    unit_code: unitPrefix,
    table_id: orig.table_id,
    row_no: '0',
    pos_no: picked.posStr,
    segment_no: 0,
    is_locked: false,
    status: '成立',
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
    newLoc.loc_uid = res.loc_uid || newLoc.loc_uid;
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
  const voidCountInTable = hierLocations.filter(l => l.table_id === selectedTableId && isLocVoid(l)).length;
  if (titleEl) {
    const baseTitle = tblObj ? `第三層：全域 POOL、分段框與儲位（${tblObj.table_id} - ${tblObj.table_name}）` : '第三層：全域 POOL、分段框與儲位';
    titleEl.innerHTML = `
      <span>${baseTitle}</span>
      ${selectedTableId && voidCountInTable > 0 ? `<button type="button" class="btn btn-sm ${showVoidLocations ? 'btn-secondary' : 'btn-outline-secondary'} py-0 px-2 ms-2" style="font-size:0.75rem;" onclick="toggleShowVoidLocations()">${showVoidLocations ? '隱藏已作廢' : '顯示已作廢'} (${voidCountInTable})</button>` : ''}
    `;
  }

  hierLocations.forEach(ensureLocUid);
  const match = getHierarchySearchMatches();

  const tableValidSegMap = new Map();
  for (const t of hierTables) {
    const tId = String(t.table_id || '').toUpperCase();
    const validNos = new Set(
      hierSegments
        .filter(s => String(s.table_id || '').toUpperCase() === tId && Number(s.segment_no) > 0)
        .map(s => Number(s.segment_no))
    );
    tableValidSegMap.set(tId, validNos);
  }

  // 全域未分配暫存池（跨所有盤點表，僅限未作廢儲位）
  const rawGlobalPoolLocs = hierLocations
    .filter(l => {
      if (isLocVoid(l)) return false;
      const tId = String(l.table_id || '').toUpperCase();
      const sNo = Number(l.segment_no ?? l.row_no) || 0;
      const validNos = tableValidSegMap.get(tId);
      return sNo === 0 || !validNos || !validNos.has(sNo);
    })
    .sort((a, b) => String(a.loc_code || '').localeCompare(String(b.loc_code || ''), 'en', { numeric: true }));

  const poolItems = match.active
    ? rawGlobalPoolLocs.filter(l => match.matchedLocUids.has(l.loc_uid))
    : rawGlobalPoolLocs;

  const segs = selectedTableId
    ? hierSegments
        .filter(s => s.table_id === selectedTableId && Number(s.segment_no) > 0)
        .sort((a, b) => Number(a.segment_no) - Number(b.segment_no))
    : [];

  const rawTableLocs = selectedTableId
    ? hierLocations
        .filter(l => l.table_id === selectedTableId && (showVoidLocations || !isLocVoid(l)))
        .sort((a, b) => (isLocVoid(a) ? 1 : 0) - (isLocVoid(b) ? 1 : 0) || String(a.loc_code || '').localeCompare(String(b.loc_code || ''), 'en', { numeric: true }))
    : [];

  const tableLocs = match.active
    ? rawTableLocs.filter(l => match.matchedLocUids.has(l.loc_uid))
    : rawTableLocs;

  const renderLocRows = (items, displaySegLabel, segNumForBadge, isGlobalPool = false) => {
    return items.map(l => {
      const uid = ensureLocUid(l);
      const voided = isLocVoid(l);
      const rowCls = voided ? 'hier-loc-row table-secondary opacity-75' : 'hier-loc-row';
      const statusBadge = voided ? '<span class="badge bg-secondary ms-1">已作廢</span>' : '';
      const rowTblId = String(l.table_id || selectedTableId || '').toUpperCase();

      return `
        <tr class="${rowCls}" data-loc-uid="${uid}" data-loc-code="${l.loc_code || ''}">
          <td class="text-center text-nowrap">
            ${!voided ? `<i class="bi bi-grip-vertical loc-drag-handle text-secondary me-1" style="cursor:grab;"></i>` : ''}
            <span class="badge ${segNumForBadge === 0 ? 'bg-warning text-dark' : 'bg-info text-dark'}">${voided ? '作廢' : displaySegLabel}</span>
          </td>
          <td class="fw-bold text-nowrap ${voided ? 'text-decoration-line-through text-muted' : ''}">
            ${!voided ? `<input type="checkbox" class="form-check-input me-1" style="cursor:pointer;" ${selectedHierLocUids.has(uid) ? 'checked' : ''} onclick="onHierLocCheckboxClick(event, '${uid}')">` : ''}
            ${l.is_locked ? '<span class="badge bg-dark me-1">🔒</span>' : ''}${l.loc_code || '-'}${statusBadge}
          </td>
          <td class="small text-nowrap">${l.drug_code || '-'}</td>
          <td class="fw-bold">${l.drug_name || '-'}</td>
          <td class="small text-secondary">${isGlobalPool ? `<span class="badge bg-light text-dark border me-1">表 ${rowTblId || '-'}</span>` : ''}${[l.monthly_desc, l.drug_remark, l.daily_notice].filter(Boolean).join(' / ') || '-'}</td>
          <td class="text-center text-nowrap">
            <div class="d-inline-flex gap-1 align-items-center">
              ${!voided ? `
                <select class="form-select form-select-sm py-0 px-1" style="font-size:0.7rem; width:auto;" onchange="moveLocToTable('${uid}', this.value)">
                  ${hierTables.map(t => `<option value="${t.table_id}" ${t.table_id === rowTblId ? 'selected' : ''}>表 ${t.table_id}</option>`).join('')}
                </select>
                <button class="btn btn-sm ${l.is_locked ? 'btn-dark' : 'btn-outline-secondary'} py-0 px-1" style="font-size:0.7rem;" title="鎖定/解鎖儲位碼" onclick="toggleLocLock('${uid}')">${l.is_locked ? '🔒' : '🔓'}</button>
                <button class="btn btn-sm btn-outline-success py-0 px-1" title="複製儲位至未分配池" onclick="duplicateLocItem('${uid}')">複</button>
              ` : ''}
              <button class="btn btn-sm btn-outline-primary py-0 px-1" onclick="openLocEditModal('${uid}')">編</button>
              ${!voided ? `<button class="btn btn-sm btn-outline-danger py-0 px-1" title="${hasBoundDrug(l) ? '作廢儲位（保留歷史紀錄）' : '刪除空白儲位'}" onclick="deleteLocItem('${uid}')">${hasBoundDrug(l) ? '廢' : '刪'}</button>` : ''}
            </div>
          </td>
        </tr>`;
    }).join('');
  };

  const isLocPoolCollapsed = collapsedLocSegs.has('GLOBAL_0');
  const poolCardHtml = `
    <div class="card border ${selectedSegmentNo === 0 ? 'border-warning border-2' : 'border-warning'} mb-3 shadow-xs">
      <div class="card-header py-1 px-2 d-flex justify-content-between align-items-center bg-warning bg-opacity-25" style="cursor:pointer;" onclick="selectLocSegment(0)">
        <div class="fw-bold small text-dark d-flex align-items-center gap-1">
          <button type="button" class="btn btn-sm btn-link text-dark p-0 text-decoration-none fw-bold" style="width:18px;" onclick="event.stopPropagation(); toggleLocSegCollapse(0)" title="收合/展開">${isLocPoolCollapsed ? '▸' : '▾'}</button>
          <span class="badge bg-warning text-dark">全域 POOL</span>
          <span>全區未分配分段暫存池（分段碼 0）</span>
          <span class="text-muted">(${poolItems.length} 筆)</span>
        </div>
        <span class="small text-dark fw-semibold">${selectedSegmentNo === 0 ? '● 目前新增目標' : '全域暫存區'}</span>
      </div>
      <div class="table-responsive ${isLocPoolCollapsed ? 'd-none' : ''}">
        <table class="table table-hover table-sm align-middle mb-0">
          <thead class="table-light">
            <tr><th class="text-center">池別</th><th>儲位碼</th><th>藥品代碼</th><th>藥品名稱</th><th>所屬表 / 說明</th><th class="text-center">操作</th></tr>
          </thead>
          <tbody class="hier-seg-tbody" data-seg-no="0">
            ${renderLocRows(poolItems, 'POOL', 0, true) || '<tr><td colspan="6" class="text-center py-2 text-muted small">目前全區無未分配至分段的儲位</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;

  const segCardsHtml = !selectedTableId
    ? '<div class="alert alert-info small py-2 mb-0">上方為「全域未分配暫存池」；若要檢視或拖拉特定盤點表的分段箱，請先於左側選擇一張盤點表。</div>'
    : (segs.length > 0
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
                      ${renderLocRows(itemsInSeg, `段 ${displaySegNum}`, displaySegNum, false) || '<tr><td colspan="6" class="text-center py-3 text-muted small">拖拉全域 POOL 或其他分段藥品到此分段箱，或點擊「+ 新增儲位」</td></tr>'}
                    </tbody>
                  </table>
                </div>
              </div>`;
          }).join('') + `</div>`
        : '<div class="alert alert-secondary small py-2 mb-0">此盤點表尚未建立分段框，可點擊上方「+ 新增分段框」建立分段箱後再拖拉全域 POOL 儲位進入。</div>');

  container.innerHTML = poolCardHtml + segCardsHtml;

  if (window.Sortable && !match.active) {
    const locSegsWrapper = container.querySelector('#hier-loc-segs-wrapper');
    if (locSegsWrapper && selectedTableId) {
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

          hierLocations.forEach(l => {
            if (l.table_id !== selectedTableId || isLocVoid(l)) return;
            const curSeg = Number(l.segment_no ?? l.row_no) || 0;
            if (curSeg > 0 && oldToNewSegNo[curSeg]) {
              const nextSegNo = oldToNewSegNo[curSeg];
              l.segment_no = nextSegNo;
              l.row_no = String(nextSegNo);
            }
          });

          const otherSegs = hierSegments.filter(s => s.table_id !== selectedTableId);
          hierSegments = [...otherSegs, ...updatedTableSegs];
          if (selectedSegmentNo > 0 && oldToNewSegNo[selectedSegmentNo]) {
            selectedSegmentNo = oldToNewSegNo[selectedSegmentNo];
          }
          reencodeHierarchyCodes({ targetTableId: selectedTableId, syncTables: false, syncLocations: true });
          markBatchDirty('已調整儲位分段並重新編碼');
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
          draggingLocUid = evt.item.getAttribute('data-loc-uid');
          droppedOnParent = false;
        },
        onEnd: (evt) => {
          draggingLocUid = null;
          if (droppedOnParent) {
            droppedOnParent = false;
            return;
          }
          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;

          const targetBoxSegNo = Number(tb.getAttribute('data-seg-no')) || 0;
          const affectedTables = new Set();

          if (targetBoxSegNo === 0) {
            tb.querySelectorAll('.hier-loc-row').forEach(rowEl => {
              const uid = rowEl.getAttribute('data-loc-uid');
              const found = findLocByKey(uid);
              if (found && !isLocVoid(found)) {
                found.segment_no = 0;
                found.row_no = '0';
                if (found.table_id) affectedTables.add(String(found.table_id).toUpperCase());
              }
            });
          } else if (selectedTableId) {
            const orderedUidsInTable = [];
            container.querySelectorAll('.hier-seg-tbody').forEach(box => {
              const sNo = Number(box.getAttribute('data-seg-no')) || 0;
              if (sNo === 0) return;
              box.querySelectorAll('.hier-loc-row').forEach(rowEl => {
                const uid = rowEl.getAttribute('data-loc-uid');
                const found = findLocByKey(uid);
                if (found && !isLocVoid(found)) {
                  const prevTbl = found.table_id;
                  found.table_id = selectedTableId;
                  found.segment_no = sNo;
                  found.row_no = String(sNo);
                  orderedUidsInTable.push(found.loc_uid);
                  affectedTables.add(String(selectedTableId).toUpperCase());
                  if (prevTbl) affectedTables.add(String(prevTbl).toUpperCase());
                }
              });
            });

            const inTableActive = hierLocations.filter(l => l.table_id === selectedTableId && !isLocVoid(l));
            inTableActive.sort((a, b) => {
              const ia = orderedUidsInTable.indexOf(a.loc_uid);
              const ib = orderedUidsInTable.indexOf(b.loc_uid);
              return (ia === -1 ? 99999 : ia) - (ib === -1 ? 99999 : ib);
            });

            const others = hierLocations.filter(l => !(l.table_id === selectedTableId && !isLocVoid(l)));
            hierLocations = [...others, ...inTableActive];
          }

          for (const tId of affectedTables) {
            reencodeHierarchyCodes({ targetTableId: tId, syncTables: false, syncLocations: true });
          }
          markBatchDirty('已更新儲位分段、排序並重新編碼');
        }
      });
    });
  }
}

export async function toggleLocLock(locKey) {
  const l = findLocByKey(locKey);
  if (!l || isLocVoid(l)) return;
  ensureLocUid(l);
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
    showToast(nextLocked ? `已鎖定儲位碼 ${l.loc_code}` : `已解除儲位碼 ${l.loc_code} 鎖定`);
  } catch (err) {
    toggleLoader(false);
    alert('更新異常：' + err.message);
  }
}

export async function moveLocToTable(locKey, newTableId) {
  const l = findLocByKey(locKey);
  if (!l || l.table_id === newTableId || isLocVoid(l)) return;
  ensureLocUid(l);
  const oldTableId = l.table_id;
  toggleLoader(true, `移動儲位 ${l.loc_code}...`);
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
    reencodeHierarchyCodes({ targetTableId: newTableId, syncTables: false, syncLocations: true });
    if (oldTableId) reencodeHierarchyCodes({ targetTableId: oldTableId, syncTables: false, syncLocations: true });
    setHierDirtyState(true);
    renderAreasColumn();
    showToast(`已將儲位移至盤點表 ${newTableId} 並重新編碼，請記得按「存檔並更新」`);
  } catch (err) {
    toggleLoader(false);
    alert('移動異常：' + err.message);
  }
}

// ==========================================
// Modals（區域 / 盤點表 / 儲位）
// ==========================================
export function syncAreaIdPreview() {
  const codeEl = document.getElementById('a-area-code');
  const idEl = document.getElementById('a-area-id');
  if (!codeEl || !idEl) return;
  const cleaned = codeEl.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  codeEl.value = cleaned;
  idEl.value = cleaned ? `${unitPrefix}${cleaned}` : unitPrefix;
}

export function openAreaModal(areaId = '') {
  const existing = areaId ? hierAreas.find(a => a.area_id === areaId) : null;
  document.getElementById('a-editing-id').value = existing ? existing.area_id : '';
  const usedIds = new Set(hierAreas.map(a => String(a.area_id || '').toUpperCase()));
  const nextObj = existing ? { code: existing.area_code, id: existing.area_id } : findNextAvailableAreaCode(usedIds);
  const initCode = String(nextObj.code || nextObj.id?.slice(-1) || 'A').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1) || 'A';
  document.getElementById('a-area-code').value = initCode;
  document.getElementById('a-area-id').value = `${unitPrefix}${initCode}`;
  document.getElementById('a-area-name').value = existing ? existing.area_name : '';
  document.getElementById('a-area-desc').value = existing ? existing.area_desc : '';
  const lockChk = document.getElementById('a-is-locked');
  if (lockChk) lockChk.checked = existing ? !!existing.is_locked : false;

  if (!areaModalInstance) areaModalInstance = new window.bootstrap.Modal(document.getElementById('areaEditModal'));
  areaModalInstance.show();
}

export async function submitAreaEdit() {
  syncAreaIdPreview();
  const editingId = document.getElementById('a-editing-id').value.trim().toUpperCase();
  const areaCode = document.getElementById('a-area-code').value.trim().toUpperCase();
  const areaId = document.getElementById('a-area-id').value.trim().toUpperCase();
  const areaName = document.getElementById('a-area-name').value.trim();
  const areaDesc = document.getElementById('a-area-desc').value.trim();
  const isLocked = !!document.getElementById('a-is-locked')?.checked;

  if (!/^[A-Z]$/.test(areaCode) || !areaId || !areaName) {
    return alert('請填寫有效的區域代碼（A-Z 單一英文字母）與區域名稱');
  }

  const dup = hierAreas.find(a =>
    String(a.area_id || '').toUpperCase() === areaId &&
    String(a.area_id || '').toUpperCase() !== editingId
  );
  if (dup) return alert(`❌ 區域編號重複！\n「${areaId}」已被區域【${dup.area_name}】使用，請更換其他區域代碼。`);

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
  const segEl = document.getElementById('t-seg-code');
  const codeEl = document.getElementById('t-table-code');
  const idEl = document.getElementById('t-table-id');
  if (!segEl || !codeEl || !idEl) return;

  const segChar = segEl.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  const tblChar = codeEl.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  segEl.value = segChar;
  codeEl.value = tblChar;
  idEl.value = `${areaId}${segChar}${tblChar}`;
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

  const rawCode = String(nextObj.tCode || '').toUpperCase().replace(/[^A-Z]/g, '');
  const initSeg = (existing && (Number(existing.segment_no ?? existing.is_section_start) || 0) > 0)
    ? segNoToLetter(Number(existing.segment_no ?? existing.is_section_start))
    : (rawCode.charAt(0) || 'A');
  const initTbl = rawCode.length >= 2 ? rawCode.charAt(1) : (rawCode.charAt(0) || 'A');

  document.getElementById('t-seg-code').value = initSeg;
  document.getElementById('t-table-code').value = initTbl;
  document.getElementById('t-table-id').value = `${areaId}${initSeg}${initTbl}`;
  document.getElementById('t-table-name').value = existing ? existing.table_name : '';
  document.getElementById('t-table-desc').value = existing ? existing.table_desc : '';
  const lockChk = document.getElementById('t-is-locked');
  if (lockChk) lockChk.checked = existing ? !!existing.is_locked : false;

  if (!tableModalInstance) tableModalInstance = new window.bootstrap.Modal(document.getElementById('tableEditModal'));
  tableModalInstance.show();
}

export async function submitTableEdit() {
  syncTableIdPreview();
  const editingId = document.getElementById('t-editing-id').value.trim().toUpperCase();
  const areaId = document.getElementById('t-area-id').value.trim().toUpperCase();
  const segChar = document.getElementById('t-seg-code').value.trim().toUpperCase();
  const tblChar = document.getElementById('t-table-code').value.trim().toUpperCase();
  const tableId = document.getElementById('t-table-id').value.trim().toUpperCase();
  const tableCode = `${segChar}${tblChar}`;
  const tableName = document.getElementById('t-table-name').value.trim();
  const tableDesc = document.getElementById('t-table-desc').value.trim();
  const isLocked = !!document.getElementById('t-is-locked')?.checked;

  if (!/^[A-Z]$/.test(segChar) || !/^[A-Z]$/.test(tblChar) || !tableId || !tableName) {
    return alert('請填寫有效的分段（A-Z）、盤點表代碼（A-Z）與盤點表名稱');
  }

  const dup = hierTables.find(t =>
    String(t.table_id || '').toUpperCase() === tableId &&
    String(t.table_id || '').toUpperCase() !== editingId
  );
  if (dup) return alert(`❌ 盤點表編號重複！\n「${tableId}」已被盤點表【${dup.table_name}】使用，請更換其他分段或代碼。`);

  const alphaIdx = ALPHABET.indexOf(segChar);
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
        segment_name: `分段 ${segChar}`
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
    showToast(targetSegNo > 0 ? `✅ 已儲存盤點表並歸類至「分段 ${segChar}」` : `✅ 已儲存盤點表 ${tableId}`);
  } catch (err) {
    toggleLoader(false);
    alert('儲存盤點表異常：' + err.message);
  }
}

export function syncLocCodePreview() {
  const tblId = (document.getElementById('l-table-id')?.value || '').trim().toUpperCase();
  const segEl = document.getElementById('l-segment-no');
  const posEl = document.getElementById('l-pos-no');
  const locEl = document.getElementById('l-loc-code');
  if (!segEl || !posEl || !locEl) return;

  const segChar = segEl.value.replace(/[^0-9]/g, '').slice(0, 1);
  const posRaw = posEl.value.replace(/[^0-9]/g, '').slice(0, 3);
  segEl.value = segChar;
  posEl.value = posRaw;

  const paddedPos = posRaw ? posRaw.padStart(3, '0') : '000';
  locEl.value = `${tblId}${segChar || '0'}${paddedPos}`;
}

export async function deleteTableItem(tableId) {
  if (getActiveLocations().some(l => l.table_id === tableId)) return alert('此盤點表底下尚有有效儲位，請先移走或作廢儲位');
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

export function openLocEditModal(locKey = '') {
  if (!selectedTableId && !locKey) return alert('請先選擇盤點表');
  const existing = locKey ? findLocByKey(locKey) : null;
  if (existing) ensureLocUid(existing);

  const tblId = existing ? existing.table_id : selectedTableId;
  const defaultSeg = existing ? (Number(existing.segment_no ?? existing.row_no) || 0) : (Number(selectedSegmentNo) || 0);
  const usedLocSet = new Set(getActiveLocations().map(l => String(l.loc_code || '').toUpperCase()));
  const nextObj = existing
    ? {
        locCode: existing.loc_code,
        posStr: String(existing.pos_no || String(existing.loc_code || '').slice(-3) || '001').replace(/[^0-9]/g, '').padStart(3, '0').slice(-3)
      }
    : findNextAvailableLocCode(tblId, defaultSeg, usedLocSet, 1);

  const isBound = !!(existing && hasBoundDrug(existing));

  document.getElementById('l-editing-code').value = existing ? (existing.loc_uid || existing.loc_code || '') : '';
  document.getElementById('l-table-id').value = tblId;
  document.getElementById('l-segment-no').value = String(Math.max(0, Math.min(9, defaultSeg)));
  document.getElementById('l-pos-no').value = nextObj.posStr;
  document.getElementById('l-loc-code').value = `${tblId}${Math.max(0, Math.min(9, defaultSeg))}${nextObj.posStr}`;
  document.getElementById('l-is-locked').checked = existing ? !!existing.is_locked : false;

  const searchInput = document.getElementById('l-drug-search');
  const codeInput = document.getElementById('l-drug-code');
  const nameInput = document.getElementById('l-drug-name');

  if (searchInput) {
    searchInput.value = existing ? `${existing.drug_code} - ${existing.drug_name}` : '';
    searchInput.disabled = isBound;
    searchInput.placeholder = isBound ? '此儲位已綁定藥品，不可更換其他藥品' : '輸入關鍵字篩選藥品主檔...';
  }
  if (codeInput) {
    codeInput.value = existing ? existing.drug_code : '';
    codeInput.readOnly = isBound;
    codeInput.classList.toggle('bg-light', isBound);
  }
  if (nameInput) {
    nameInput.value = existing ? existing.drug_name : '';
    nameInput.readOnly = isBound;
    nameInput.classList.toggle('bg-light', isBound);
  }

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

  const editingKey = (document.getElementById('l-editing-code')?.value || '').trim();
  if (!editingKey && remarkEl && !remarkEl.value.trim() && code) {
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
  syncLocCodePreview();
  const editingKey = document.getElementById('l-editing-code').value.trim();
  const existing = editingKey ? findLocByKey(editingKey) : null;
  if (existing) ensureLocUid(existing);

  const targetTableId = document.getElementById('l-table-id').value.trim().toUpperCase();
  const segDigits = document.getElementById('l-segment-no').value.trim().replace(/[^0-9]/g, '');
  const posDigits = document.getElementById('l-pos-no').value.trim().replace(/[^0-9]/g, '');
  const targetSegNo = segDigits ? Number(segDigits) : 0;
  const posStr = posDigits ? posDigits.padStart(3, '0').slice(-3) : '001';
  const newLocCode = `${targetTableId}${targetSegNo}${posStr}`.toUpperCase();
  document.getElementById('l-pos-no').value = posStr;
  document.getElementById('l-loc-code').value = newLocCode;

  const isLocked = !!document.getElementById('l-is-locked').checked;
  let drugCode = document.getElementById('l-drug-code').value.trim();
  let drugName = document.getElementById('l-drug-name').value.trim();
  const monthlyDesc = document.getElementById('l-monthly-desc').value.trim();
  const drugRemark = document.getElementById('l-drug-remark').value.trim();
  const dailyNotice = document.getElementById('l-daily-notice').value.trim();

  if (!/^[0-9]$/.test(String(targetSegNo)) || !/^[0-9]{3}$/.test(posStr) || !newLocCode) {
    return alert('請填寫有效的分段（0-9 一位數字）與儲位（001-999 三碼數字）');
  }
  if (!drugCode || !drugName) return alert('請填寫或從藥品主檔選取藥品代碼與藥品名稱');

  if (existing && hasBoundDrug(existing)) {
    const boundCode = String(existing.drug_code || '').trim();
    const boundName = String(existing.drug_name || '').trim();
    if (boundCode && boundCode.toUpperCase() !== drugCode.toUpperCase()) {
      return alert(`❌ 此儲位已綁定藥品「${boundCode} - ${boundName}」，不可更換為其他藥品！\n若不再使用請改為作廢（留存歷史紀錄）。`);
    }
    drugCode = boundCode;
    drugName = boundName;
  }

  const dup = hierLocations.find(l =>
    !isLocVoid(l) &&
    String(l.loc_code || '').toUpperCase() === newLocCode &&
    String(l.loc_uid || '') !== String(existing?.loc_uid || '')
  );
  if (dup) {
    return alert(`❌ 儲位碼重複！\n「${newLocCode}」已被藥品【${dup.drug_code} - ${dup.drug_name}】使用（盤點表：${dup.table_id}），請更換其他分段或儲位編號。`);
  }

  if (existing) {
    const isUnchanged =
      String(existing.loc_code || '').toUpperCase() === newLocCode &&
      String(existing.table_id || '').toUpperCase() === targetTableId &&
      (Number(existing.segment_no ?? existing.row_no) || 0) === targetSegNo &&
      String(existing.pos_no || '').padStart(3, '0').slice(-3) === posStr &&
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
    loc_uid: existing ? ensureLocUid(existing) : generateLocalLocUid(),
    loc_code: newLocCode,
    unit_code: unitPrefix,
    table_id: targetTableId,
    row_no: String(targetSegNo),
    pos_no: posStr,
    segment_no: targetSegNo,
    is_locked: isLocked,
    status: existing ? (existing.status || '成立') : '成立',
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
      oldLocCode: existing?.loc_code || '',
      location: locPayload,
      autoSegment: autoSegPayload
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('儲存儲位失敗：' + (res?.message || '未知錯誤'));

    locPayload.loc_uid = res.loc_uid || locPayload.loc_uid;
    if (autoSegPayload) hierSegments.push(autoSegPayload);
    if (existing) Object.assign(existing, locPayload);
    else hierLocations.push(locPayload);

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

export async function deleteLocItem(locKey) {
  const target = findLocByKey(locKey);
  if (!target) return;
  const uid = ensureLocUid(target);
  const bound = hasBoundDrug(target);

  const confirmMsg = bound
    ? `⚠️ 儲位「${target.loc_code}」（已綁定藥品：${target.drug_code} - ${target.drug_name}）不可直接刪除。\n確定要將此儲位改為「作廢」並留存於後台供歷史查詢嗎？`
    : `確定要刪除空白儲位「${target.loc_code}」嗎？`;
  if (!confirm(confirmMsg)) return;

  toggleLoader(true, bound ? `正在作廢儲位 ${target.loc_code}...` : `正在刪除儲位 ${target.loc_code}...`);
  try {
    const res = await fetchBackend('deleteLocationRecord', {
      unitCode: unitPrefix,
      locCode: target.loc_code,
      locUid: uid
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('操作失敗：' + (res?.message || '未知錯誤'));

    if (bound || res.action === 'voided') {
      target.status = '作廢';
      target.is_locked = false;
      selectedHierLocUids.delete(uid);
      renderAreasColumn();
      showToast(`✅ 已將儲位 ${target.loc_code} 標記為「作廢」並留存歷史紀錄`);
    } else {
      hierLocations = hierLocations.filter(l => l.loc_uid !== uid);
      selectedHierLocUids.delete(uid);
      renderAreasColumn();
      showToast(`✅ 已刪除空白儲位 ${target.loc_code}`);
    }
  } catch (err) {
    toggleLoader(false);
    alert('操作異常：' + err.message);
  }
}

function getDisplayedActiveLocUidsInOrder() {
  const container = document.getElementById('hier-segments-container');
  if (!container) return [];
  const uids = [];
  container.querySelectorAll('.hier-loc-row[data-loc-uid]').forEach(rowEl => {
    const uid = String(rowEl.getAttribute('data-loc-uid') || '').trim();
    const loc = findLocByKey(uid);
    if (uid && loc && !isLocVoid(loc) && !uids.includes(uid)) {
      uids.push(uid);
    }
  });
  return uids;
}

export function onHierLocCheckboxClick(event, locUid) {
  if (event) event.stopPropagation();
  const uid = String(locUid || '').trim();
  const loc = findLocByKey(uid);
  if (!uid || !loc || isLocVoid(loc)) return;

  const isChecked = event && event.target ? !!event.target.checked : !selectedHierLocUids.has(uid);
  const shiftPressed = !!(event && event.shiftKey);

  if (shiftPressed && lastCheckedHierLocUid) {
    const orderedUids = getDisplayedActiveLocUidsInOrder();
    const startIdx = orderedUids.indexOf(lastCheckedHierLocUid);
    const endIdx = orderedUids.indexOf(uid);
    if (startIdx !== -1 && endIdx !== -1) {
      const from = Math.min(startIdx, endIdx);
      const to = Math.max(startIdx, endIdx);
      for (let i = from; i <= to; i++) {
        const rangeUid = orderedUids[i];
        if (isChecked) selectedHierLocUids.add(rangeUid);
        else selectedHierLocUids.delete(rangeUid);
      }
      lastCheckedHierLocUid = uid;
      syncHierBatchMoveUI();
      renderLocationsColumn();
      return;
    }
  }

  if (isChecked) selectedHierLocUids.add(uid);
  else selectedHierLocUids.delete(uid);
  lastCheckedHierLocUid = uid;
  syncHierBatchMoveUI();
}

function syncHierBatchMoveUI() {
  const bar = document.getElementById('hier-batch-move-bar');
  const countBadge = document.getElementById('hier-checked-count');
  const tblSel = document.getElementById('hier-batch-target-table');
  if (!bar || !countBadge) return;

  const validActiveUids = new Set(
    getActiveLocations().map(l => ensureLocUid(l))
  );
  for (const uid of Array.from(selectedHierLocUids)) {
    if (!validActiveUids.has(uid)) selectedHierLocUids.delete(uid);
  }

  const cnt = selectedHierLocUids.size;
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

export function toggleHierLocCheck(locUid, checked) {
  const uid = String(locUid || '').trim();
  if (!uid) return;
  if (checked) selectedHierLocUids.add(uid);
  else selectedHierLocUids.delete(uid);
  lastCheckedHierLocUid = uid;
  syncHierBatchMoveUI();
}

export function toggleSelectAllHierLocs(selectAll = false) {
  if (!selectAll) {
    selectedHierLocUids.clear();
    lastCheckedHierLocUid = null;
    syncHierBatchMoveUI();
    renderLocationsColumn();
    return;
  }
  if (!selectedTableId) return;
  const locs = getActiveLocations().filter(l => l.table_id === selectedTableId);
  locs.forEach(l => selectedHierLocUids.add(ensureLocUid(l)));
  syncHierBatchMoveUI();
  renderLocationsColumn();
}

export function batchMoveSelectedHierLocs() {
  if (!selectedHierLocUids.size) return alert('請先勾選要搬移的儲位');
  const targetTblId = document.getElementById('hier-batch-target-table')?.value;
  const targetSegNo = Number(document.getElementById('hier-batch-target-seg')?.value) || 0;
  if (!targetTblId) return alert('請選擇目標盤點表');

  const affectedTables = new Set();
  let movedCount = 0;

  hierLocations.forEach(l => {
    ensureLocUid(l);
    if (!isLocVoid(l) && selectedHierLocUids.has(l.loc_uid)) {
      const prevTbl = l.table_id;
      const prevSeg = Number(l.segment_no ?? l.row_no) || 0;
      if (prevTbl !== targetTblId || prevSeg !== targetSegNo) {
        if (prevTbl) affectedTables.add(String(prevTbl).toUpperCase());
        affectedTables.add(String(targetTblId).toUpperCase());
        l.table_id = targetTblId;
        l.segment_no = targetSegNo;
        l.row_no = String(targetSegNo);
        movedCount++;
      }
    }
  });

  selectedHierLocUids.clear();
  lastCheckedHierLocUid = null;
  syncHierBatchMoveUI();

  if (movedCount === 0) {
    showToast('所選儲位已在目標位置，無異動');
    return;
  }

  for (const tId of affectedTables) {
    reencodeHierarchyCodes({ targetTableId: tId, syncTables: false, syncLocations: true });
  }
  markBatchDirty(`已批次搬移 ${movedCount} 個儲位至 ${targetTblId} 並重新編碼`);
}

export function batchCopySelectedHierLocs() {
  if (!selectedHierLocUids.size) return alert('請先勾選要複製的儲位');
  const targetTblId = document.getElementById('hier-batch-target-table')?.value || selectedTableId;
  const targetSegNo = Number(document.getElementById('hier-batch-target-seg')?.value) || 0;
  if (!targetTblId) return alert('請選擇目標盤點表');

  const usedLocSet = new Set(getActiveLocations().map(l => String(l.loc_code || '').toUpperCase()));
  let copiedCount = 0;

  const sourceLocs = hierLocations.filter(l => {
    ensureLocUid(l);
    return !isLocVoid(l) && selectedHierLocUids.has(l.loc_uid);
  });

  sourceLocs.forEach(orig => {
    const picked = findNextAvailableLocCode(targetTblId, targetSegNo, usedLocSet, 1);
    usedLocSet.add(picked.locCode);

    const newLoc = {
      loc_uid: generateLocalLocUid(),
      loc_code: picked.locCode,
      unit_code: orig.unit_code || unitPrefix,
      table_id: targetTblId,
      row_no: String(targetSegNo),
      pos_no: picked.posStr,
      segment_no: targetSegNo,
      is_locked: false,
      status: '成立',
      drug_code: orig.drug_code || '',
      drug_name: orig.drug_name || '',
      monthly_desc: orig.monthly_desc || '',
      drug_remark: orig.drug_remark || '',
      daily_notice: orig.daily_notice || ''
    };
    hierLocations.push(newLoc);
    copiedCount++;
  });

  selectedHierLocUids.clear();
  lastCheckedHierLocUid = null;
  syncHierBatchMoveUI();

  if (copiedCount === 0) {
    showToast('無可複製的儲位');
    return;
  }

  reencodeHierarchyCodes({ targetTableId: targetTblId, syncTables: false, syncLocations: true });
  markBatchDirty(`已批次複製 ${copiedCount} 個儲位至 ${targetTblId}`);
}

export function batchLockSelectedHierLocs(lockState = true) {
  if (!selectedHierLocUids.size) return alert(`請先勾選要${lockState ? '上鎖' : '解鎖'}的儲位`);
  let updatedCount = 0;

  hierLocations.forEach(l => {
    ensureLocUid(l);
    if (!isLocVoid(l) && selectedHierLocUids.has(l.loc_uid)) {
      if (!!l.is_locked !== !!lockState) {
        l.is_locked = !!lockState;
        updatedCount++;
      }
    }
  });

  selectedHierLocUids.clear();
  lastCheckedHierLocUid = null;
  syncHierBatchMoveUI();

  if (updatedCount === 0) {
    showToast(`所選儲位已處於${lockState ? '上鎖' : '解鎖'}狀態`);
    return;
  }

  markBatchDirty(`已批次${lockState ? '上鎖' : '解鎖'} ${updatedCount} 個儲位`);
}

export function batchDeleteOrVoidSelectedHierLocs() {
  if (!selectedHierLocUids.size) return alert('請先勾選要刪除或作廢的儲位');

  const targets = hierLocations.filter(l => {
    ensureLocUid(l);
    return !isLocVoid(l) && selectedHierLocUids.has(l.loc_uid);
  });
  if (!targets.length) return;

  const boundCount = targets.filter(l => hasBoundDrug(l)).length;
  const unboundCount = targets.length - boundCount;

  const msg =
    `確定要處理已勾選的 ${targets.length} 個儲位嗎？\n\n` +
    (boundCount > 0 ? `• 已綁定藥品 ${boundCount} 筆：將改為「作廢」留存後台供歷史查詢\n` : '') +
    (unboundCount > 0 ? `• 空白未綁定 ${unboundCount} 筆：將直接刪除\n` : '') +
    `• 執行後請記得點擊「存檔並更新」寫入資料庫`;
  if (!confirm(msg)) return;

  const affectedTables = new Set();
  const uidsToRemove = new Set();

  targets.forEach(l => {
    if (l.table_id) affectedTables.add(String(l.table_id).toUpperCase());
    if (hasBoundDrug(l)) {
      l.status = '作廢';
      l.is_locked = false;
    } else {
      uidsToRemove.add(l.loc_uid);
    }
  });

  if (uidsToRemove.size > 0) {
    hierLocations = hierLocations.filter(l => !uidsToRemove.has(l.loc_uid));
  }

  selectedHierLocUids.clear();
  lastCheckedHierLocUid = null;
  syncHierBatchMoveUI();

  for (const tId of affectedTables) {
    reencodeHierarchyCodes({ targetTableId: tId, syncTables: false, syncLocations: true });
  }

  markBatchDirty(`已處理 ${targets.length} 個儲位（作廢 ${boundCount}、刪除 ${unboundCount}）`);
}

/**
 * 取消所有鎖定：
 * 只要區域、盤點表或儲位屬於各單位前綴 + YYY / ZZZ（及 BFY / BFZ / BAY / BAZ 等保護區）與旗下所有子項目，一律維持鎖定不解開
 */
export async function unlockAllHierarchyExceptProtected() {
  const ok = confirm(
    '⚠️ 確定要取消所有區域的鎖定嗎？\n\n' +
    '• 系統將解開其餘區域、盤點表、儲位的鎖頭\n' +
    '• 凡是各單位前綴 + YYY / ZZZ（及 BFY / BFZ / BAY / BAZ 等保護區）與旗下所有盤點表、儲位，一律保留鎖定不會解開\n' +
    '• 確認後將直接存檔並更新至資料庫'
  );
  if (!ok) return;

  const protectedAreaIds = getProtectedAreaIdsSet();
  const protectedTableIds = getProtectedTableIdsSet(protectedAreaIds);

  let unlockedAreaCount = 0;
  let unlockedTableCount = 0;
  let unlockedLocCount = 0;

  for (const a of (hierAreas || [])) {
    if (isProtectedArea(a)) continue;
    if (a.is_locked) {
      a.is_locked = false;
      unlockedAreaCount++;
    }
  }

  for (const t of (hierTables || [])) {
    if (isProtectedTable(t, protectedAreaIds)) continue;
    if (t.is_locked) {
      t.is_locked = false;
      unlockedTableCount++;
    }
  }

  for (const l of (hierLocations || [])) {
    ensureLocUid(l);
    if (isProtectedLocation(l, protectedTableIds)) continue;
    if (l.is_locked) {
      l.is_locked = false;
      unlockedLocCount++;
    }
  }

  if (unlockedAreaCount === 0 && unlockedTableCount === 0 && unlockedLocCount === 0) {
    showToast('目前除了受保護區域及旗下項目外，沒有其他已鎖定的項目');
    return;
  }

  toggleLoader(true, '正在取消所有鎖定並更新資料庫...');
  try {
    const tablesPayload = hierTables.map(t => ({
      ...t,
      is_section_start: Number(t.segment_no ?? t.is_section_start) || 0
    }));
    const res = await fetchBackend('saveFullHierarchy', {
      areas: JSON.stringify(hierAreas || []),
      tables: JSON.stringify(tablesPayload),
      locations: JSON.stringify(hierLocations || []),
      segments: JSON.stringify(hierSegments || [])
    });
    toggleLoader(false);
    if (!res || !res.success) {
      return alert('取消鎖定存檔失敗：' + (res?.message || '未知錯誤'));
    }

    setHierDirtyState(false);
    renderAreasColumn();
    showToast(`已取消鎖定：區域 ${unlockedAreaCount}、盤點表 ${unlockedTableCount}、儲位 ${unlockedLocCount}（保護區及旗下已保留）`);
  } catch (err) {
    toggleLoader(false);
    alert('取消鎖定異常：' + err.message);
  }
}
