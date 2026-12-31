import { fetchBackend } from './api.js';
import { toggleLoader, switchView, showToast } from './ui.js';
import { session } from './config.js';

export let dailyItems = [];
export let dailyTables = [];
export let currentDailyTab = '未盤';

export let dailyCustomPlans = [];
export let activeDailyPlanId = 'ALL'; // 'ALL' = 全部品項（預設不隱藏）
export let isDailySortMode = false;
export let showHiddenDailyItems = false;
export let isDailyHeaderCollapsed = false;
export let selectedDailyLocs = new Set();
export let dailySapDiff = {
  hasPrevSap: false,
  currentSapDate: '',
  prevSapDate: '',
  addedDrugCodes: [],
  removedDrugCodes: []
};

let dailyAutoSyncTimer = null;
let isDailyFlushing = false;
let dailySortableInstance = null;

function getItemTrackKey(item) {
  return String(item?.locUid || item?.loc_uid || item?.locCode || '').trim();
}

function isItemMatchedInPlan(item, trackList) {
  const uid = String(item?.locUid || item?.loc_uid || '').trim();
  const code = String(item?.locCode || '').trim();
  return (trackList || []).some(k => (uid && k === uid) || (code && k === code));
}

function getPlanItemRank(item, orderList) {
  const uid = String(item?.locUid || item?.loc_uid || '').trim();
  const code = String(item?.locCode || '').trim();
  const idxUid = uid ? orderList.indexOf(uid) : -1;
  const idxCode = code ? orderList.indexOf(code) : -1;
  if (idxUid !== -1 && idxCode !== -1) return Math.min(idxUid, idxCode);
  return idxUid !== -1 ? idxUid : idxCode;
}

function isItemHiddenInPlan(item, hiddenSet) {
  if (!hiddenSet || hiddenSet.size === 0) return false;
  const uid = String(item?.locUid || item?.loc_uid || '').trim();
  const code = String(item?.locCode || '').trim();
  return (uid && hiddenSet.has(uid)) || (code && hiddenSet.has(code));
}

export function getDailyQueue() {
  try { return JSON.parse(localStorage.getItem('femh_daily_queue')) || []; }
  catch (e) { return []; }
}
function saveDailyQueue(queue) {
  localStorage.setItem('femh_daily_queue', JSON.stringify(queue));
  updateDailyPendingUI();
}
export function getDailyQueueCount() { return getDailyQueue().length; }

function updateDailyPendingUI() {
  const count = getDailyQueueCount();
  const badge = document.getElementById('daily-pending-count');
  const bar = document.getElementById('daily-pending-bar');
  if (badge) badge.innerText = count;
  if (bar) {
    if (count > 0) bar.classList.remove('d-none');
    else bar.classList.add('d-none');
  }
}

function startDailyAutoSyncTimer() {
  if (dailyAutoSyncTimer) return;
  dailyAutoSyncTimer = setInterval(() => {
    if (getDailyQueueCount() > 0 && !isDailyFlushing) {
      flushDailyQueue({ showBlockingLoader: false });
    } else if (getDailyQueueCount() === 0) {
      stopDailyAutoSyncTimer();
    }
  }, 15000);
}

function stopDailyAutoSyncTimer() {
  if (dailyAutoSyncTimer) {
    clearInterval(dailyAutoSyncTimer);
    dailyAutoSyncTimer = null;
  }
}

function applyDailyQueueToLocalState() {
  const queue = getDailyQueue();
  if (queue.length === 0) return;
  queue.forEach(req => {
    const d = req.data || {};
    const uid = String(d.locUid || d.loc_uid || '').trim();
    const code = String(d.locCode || '').trim();
    const item =
      (uid ? dailyItems.find(i => String(i.locUid || i.loc_uid || '').trim() === uid) : null) ||
      (code ? dailyItems.find(i => String(i.locCode || '').trim() === code) : null);
    if (item) {
      item.hasRecord = true;
      item.countedQty = d.handQty;
      item.status = '成立';
      item.userName = d.userName || session.name;
    }
  });
}

function rebuildDailyTables() {
  const map = new Map();
  dailyItems.forEach(item => {
    const tId = item.tableId || 'UNKNOWN';
    if (!map.has(tId)) {
      map.set(tId, {
        id: tId,
        name: item.tableName || '未分類藥架',
        desc: item.tableDesc || '',
        items: []
      });
    }
    map.get(tId).items.push(item);
  });
  dailyTables = Array.from(map.values());
}

function getActiveCustomPlan() {
  if (activeDailyPlanId === 'ALL') return null;
  return dailyCustomPlans.find(p => p.planId === activeDailyPlanId) || null;
}

export function toggleDailyHeaderCollapse() {
  isDailyHeaderCollapsed = !isDailyHeaderCollapsed;
  const bodyEl = document.getElementById('daily-header-collapsible');
  const btnEl = document.getElementById('btn-toggle-daily-header');
  if (bodyEl) bodyEl.classList.toggle('d-none', isDailyHeaderCollapsed);
  if (btnEl) {
    btnEl.innerHTML = isDailyHeaderCollapsed
      ? '<i class="bi bi-chevron-down"></i> 展開'
      : '<i class="bi bi-chevron-up"></i> 收合';
  }
}

export async function loadDailyCustomPlans() {
  if (!session.id) {
    dailyCustomPlans = [];
    activeDailyPlanId = 'ALL';
    showHiddenDailyItems = false;
    renderDailyPlanControls();
    return;
  }

  const codeToUid = new Map();
  for (const item of (dailyItems || [])) {
    const uid = String(item?.locUid || item?.loc_uid || '').trim();
    const code = String(item?.locCode || '').trim().toUpperCase();
    if (uid && code && !codeToUid.has(code)) {
      codeToUid.set(code, uid);
    }
  }
  const upgradeToUid = (key) => {
    const k = String(key || '').trim();
    if (!k) return '';
    return codeToUid.get(k.toUpperCase()) || k;
  };

  try {
    const res = await fetchBackend('getDailyCustomPlans', { userId: session.id });
    if (res && res.success && Array.isArray(res.plans)) {
      const uid = String(session.id || '').trim().toUpperCase();
      dailyCustomPlans = res.plans.map(p => ({
        ...p,
        isOwner: p.isOwner !== undefined ? !!p.isOwner : (String(p.userId || '').trim().toUpperCase() === uid),
        isPublic: !!p.isPublic,
        ownerName: p.ownerName || p.userId || '',
        locOrder: Array.from(new Set((Array.isArray(p.locOrder) ? p.locOrder : []).map(upgradeToUid).filter(Boolean))),
        hiddenLocs: Array.from(new Set((Array.isArray(p.hiddenLocs) ? p.hiddenLocs : []).map(upgradeToUid).filter(Boolean)))
      }));
      if (activeDailyPlanId !== 'ALL' && !dailyCustomPlans.some(p => p.planId === activeDailyPlanId)) {
        activeDailyPlanId = 'ALL';
        showHiddenDailyItems = false;
      }
    }
  } catch (e) {
    console.warn('載入個人化盤點表失敗:', e);
  }
  renderDailyPlanControls();
}

function renderDailyPlanControls() {
  const sel = document.getElementById('daily-plan-select');
  const pubBtn = document.getElementById('btn-toggle-daily-plan-public');
  const renameBtn = document.getElementById('btn-rename-daily-plan');
  const delBtn = document.getElementById('btn-delete-daily-plan');
  const targetSel = document.getElementById('daily-target-plan-select');
  const removeBtn = document.getElementById('btn-batch-remove-plan');
  const hiddenToggleBtn = document.getElementById('btn-toggle-daily-hidden');
  const hiddenCountEl = document.getElementById('daily-hidden-count');

  if (sel) {
    let opts = `<option value="ALL" ${activeDailyPlanId === 'ALL' ? 'selected' : ''}>全部品項（預設/單位順序）</option>`;
    dailyCustomPlans.forEach(p => {
      const tag = p.isOwner
        ? (p.isPublic ? '[我的·公開]' : '[我的]')
        : `[公開·${p.ownerName || p.userId}]`;
      opts += `<option value="${p.planId}" ${activeDailyPlanId === p.planId ? 'selected' : ''}>${tag} ${p.planName} (${p.locOrder.length})</option>`;
    });
    sel.innerHTML = opts;
  }

  const activePlan = getActiveCustomPlan();
  const isCustom = !!activePlan;
  const canManage = isCustom && !!activePlan.isOwner;

  if (pubBtn) {
    pubBtn.classList.toggle('d-none', !canManage);
    if (canManage) {
      pubBtn.className = activePlan.isPublic
        ? 'btn btn-sm btn-success fw-bold'
        : 'btn btn-sm btn-outline-info text-dark fw-bold';
      pubBtn.innerHTML = activePlan.isPublic
        ? '<i class="bi bi-globe2"></i> 公開中'
        : '<i class="bi bi-lock"></i> 不公開';
    }
  }
  if (renameBtn) renameBtn.classList.toggle('d-none', !canManage);
  if (delBtn) delBtn.classList.toggle('d-none', !canManage);
  if (removeBtn) removeBtn.classList.toggle('d-none', !isCustom);

  if (hiddenToggleBtn) {
    hiddenToggleBtn.classList.toggle('d-none', !isCustom);
    const hCnt = activePlan ? (activePlan.hiddenLocs || []).length : 0;
    if (hiddenCountEl) hiddenCountEl.innerText = hCnt;
    hiddenToggleBtn.className = showHiddenDailyItems
      ? 'btn btn-sm btn-warning text-dark fw-bold'
      : 'btn btn-sm btn-outline-secondary fw-bold';
    hiddenToggleBtn.innerHTML = showHiddenDailyItems
      ? `<i class="bi bi-eye-slash"></i> 隱藏已藏項目 (<span id="daily-hidden-count">${hCnt}</span>)`
      : `<i class="bi bi-eye"></i> 顯示已隱藏 (<span id="daily-hidden-count">${hCnt}</span>)`;
  }

  const editablePlans = dailyCustomPlans.filter(p => p.isOwner);
  if (targetSel) {
    targetSel.innerHTML = editablePlans.length
      ? editablePlans.map(p => `<option value="${p.planId}">${p.planName}${p.isPublic ? ' (公開)' : ''}</option>`).join('')
      : '<option value="">請先按「+ 新增個人表」</option>';
  }

  updateDailyBatchBarUI();
  updateDailySortButtonUI();
}

export async function toggleDailyPlanPublic() {
  const plan = getActiveCustomPlan();
  if (!plan || !plan.isOwner) return;
  const nextPublic = !plan.isPublic;

  toggleLoader(true, nextPublic ? '設為公開盤點表...' : '設為不公開盤點表...');
  const res = await fetchBackend('saveDailyCustomPlan', {
    userId: session.id,
    plan: {
      ...plan,
      ownerName: plan.ownerName || session.name || session.id,
      isPublic: nextPublic
    }
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('更新公開狀態失敗：' + (res?.message || '未知錯誤'));
  await loadDailyCustomPlans();
  showToast(nextPublic ? '已公開此盤點表，同單位藥師可使用此順序' : '已改為不公開');
}

export function toggleShowHiddenDailyItems() {
  const activePlan = getActiveCustomPlan();
  if (!activePlan) return;
  showHiddenDailyItems = !showHiddenDailyItems;
  renderDailyPlanControls();
  updateTabUI();
  renderDailyItems();
}

export async function toggleHideDailyItemInPlan(trackKey) {
  const plan = getActiveCustomPlan();
  if (!plan) return;
  const matchedItem = dailyItems.find(i => i.locUid === trackKey || i.locCode === trackKey);
  const canonicalKey = matchedItem ? getItemTrackKey(matchedItem) : trackKey;

  const set = new Set(plan.hiddenLocs || []);
  const alreadyHidden = (matchedItem && isItemHiddenInPlan(matchedItem, set)) || set.has(canonicalKey) || set.has(trackKey);

  if (alreadyHidden) {
    if (matchedItem?.locUid) set.delete(matchedItem.locUid);
    if (matchedItem?.locCode) set.delete(matchedItem.locCode);
    set.delete(canonicalKey);
    set.delete(trackKey);
  } else {
    set.add(canonicalKey);
  }
  plan.hiddenLocs = Array.from(set);

  renderDailyPlanControls();
  updateTabUI();
  renderDailyItems();

  if (plan.isOwner) {
    try {
      await fetchBackend('saveDailyCustomPlan', {
        userId: session.id,
        plan
      });
      showToast(!alreadyHidden ? '已隱藏此品項' : '已取消隱藏此品項');
    } catch (e) {
      showToast('隱藏設定同步失敗，請稍後再試', 'delete');
    }
  } else {
    showToast(!alreadyHidden ? '已暫時隱藏此品項（僅套用於目前畫面）' : '已取消隱藏此品項');
  }
}

function updateDailySortButtonUI() {
  const sortBtn = document.getElementById('btn-toggle-daily-sort');
  const saveBtn = document.getElementById('btn-save-daily-sort');
  if (sortBtn) {
    sortBtn.className = isDailySortMode
      ? 'btn btn-sm btn-warning text-dark fw-bold'
      : 'btn btn-sm btn-outline-dark fw-bold';
    sortBtn.innerHTML = isDailySortMode
      ? '<i class="bi bi-x-circle"></i> 完成排序模式'
      : '<i class="bi bi-arrow-down-up"></i> 調整順序';
  }
  if (saveBtn) {
    saveBtn.classList.toggle('d-none', !isDailySortMode);
  }
}

function updateDailyBatchBarUI() {
  const bar = document.getElementById('daily-plan-batch-bar');
  const badge = document.getElementById('daily-checked-count');
  if (!bar || !badge) return;
  const cnt = selectedDailyLocs.size;
  badge.innerText = `已勾選 ${cnt} 筆`;
  bar.classList.toggle('d-none', cnt === 0);
}

export function onDailyPlanChange(planId) {
  activeDailyPlanId = planId || 'ALL';
  if (activeDailyPlanId === 'ALL') {
    showHiddenDailyItems = false;
  }
  selectedDailyLocs.clear();
  renderDailyPlanControls();
  updateTabUI();
  renderDailyItems();
}

export async function createDailyCustomPlan() {
  if (!session.id) return alert('請先登入員工編號');
  const name = prompt('請輸入新的個人化盤點表名稱（例如：早班快盤表）：');
  if (!name || !name.trim()) return;
  const isPublic = confirm('是否要將此個人盤點表設為「公開」，讓同單位其他藥師也能使用這個順序盤點？\n\n按「確定」＝公開\n按「取消」＝不公開');

  toggleLoader(true, '建立個人化盤點表...');
  const res = await fetchBackend('saveDailyCustomPlan', {
    userId: session.id,
    plan: {
      planName: name.trim(),
      ownerName: session.name || session.id,
      isPublic,
      locOrder: [],
      hiddenLocs: [],
      sortOrder: dailyCustomPlans.length + 1
    }
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('建立失敗：' + (res?.message || '未知錯誤'));

  await loadDailyCustomPlans();
  activeDailyPlanId = res.plan.planId;
  showHiddenDailyItems = false;
  renderDailyPlanControls();
  updateTabUI();
  renderDailyItems();
  showToast(`已建立「${res.plan.planName}」${isPublic ? '（公開）' : '（不公開）'}`);
}

export async function renameDailyCustomPlan() {
  const plan = getActiveCustomPlan();
  if (!plan || !plan.isOwner) return;
  const nextName = prompt('修改個人化盤點表名稱：', plan.planName);
  if (!nextName || !nextName.trim()) return;

  toggleLoader(true, '更新盤點表名稱...');
  const res = await fetchBackend('saveDailyCustomPlan', {
    userId: session.id,
    plan: { ...plan, planName: nextName.trim() }
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('更新失敗：' + (res?.message || '未知錯誤'));
  await loadDailyCustomPlans();
  renderDailyItems();
  showToast('已更新盤點表名稱');
}

export async function deleteDailyCustomPlan() {
  const plan = getActiveCustomPlan();
  if (!plan || !plan.isOwner) return;
  if (!confirm(`確定要刪除個人化盤點表「${plan.planName}」嗎？`)) return;

  toggleLoader(true, '刪除盤點表中...');
  const res = await fetchBackend('deleteDailyCustomPlan', {
    userId: session.id,
    planId: plan.planId
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('刪除失敗：' + (res?.message || '未知錯誤'));
  activeDailyPlanId = 'ALL';
  showHiddenDailyItems = false;
  await loadDailyCustomPlans();
  updateTabUI();
  renderDailyItems();
  showToast('已刪除個人化盤點表');
}

export function toggleDailyItemCheck(trackKey, checked) {
  const key = String(trackKey || '').trim();
  if (!key) return;
  if (checked) selectedDailyLocs.add(key);
  else selectedDailyLocs.delete(key);
  updateDailyBatchBarUI();
}

export function toggleSelectAllDailyItems(selectAll) {
  const visible = getScopedDailyItemsForTab();
  if (selectAll) {
    visible.forEach(i => {
      const k = i.trackKey || getItemTrackKey(i);
      if (k) selectedDailyLocs.add(k);
    });
  } else {
    selectedDailyLocs.clear();
  }
  updateDailyBatchBarUI();
  renderDailyItems();
}

export async function batchMoveDailyItemsToPlan() {
  const targetPlanId = document.getElementById('daily-target-plan-select')?.value || '';
  if (!targetPlanId) return alert('請先選擇目標個人化盤點表');
  if (!selectedDailyLocs.size) return alert('請先勾選要移入的藥品');

  const targetPlan = dailyCustomPlans.find(p => p.planId === targetPlanId && p.isOwner);
  if (!targetPlan) return alert('只能移入您自己建立的個人化盤點表');

  const selectedTrackKeys = [];
  selectedDailyLocs.forEach(selKey => {
    const matched = dailyItems.find(
      i => getItemTrackKey(i) === selKey || String(i.locCode || '').trim() === selKey
    );
    const canonical = matched ? getItemTrackKey(matched) : selKey;
    if (canonical && !selectedTrackKeys.includes(canonical)) {
      selectedTrackKeys.push(canonical);
    }
  });

  const merged = Array.from(new Set([...(targetPlan.locOrder || []), ...selectedTrackKeys]));
  toggleLoader(true, `正在將 ${selectedTrackKeys.length} 筆移入「${targetPlan.planName}」...`);
  const res = await fetchBackend('saveDailyCustomPlan', {
    userId: session.id,
    plan: { ...targetPlan, locOrder: merged }
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('移入失敗：' + (res?.message || '未知錯誤'));

  selectedDailyLocs.clear();
  await loadDailyCustomPlans();
  updateTabUI();
  renderDailyItems();
  showToast(`已移入「${targetPlan.planName}」`);
}

export async function batchRemoveDailyItemsFromPlan() {
  const plan = getActiveCustomPlan();
  if (!plan || !selectedDailyLocs.size) return;

  const removeKeys = new Set(selectedDailyLocs);
  selectedDailyLocs.forEach(selKey => {
    const matched = dailyItems.find(
      i => getItemTrackKey(i) === selKey || String(i.locCode || '').trim() === selKey
    );
    if (matched) {
      const k = getItemTrackKey(matched);
      if (k) removeKeys.add(k);
      if (matched.locUid) removeKeys.add(String(matched.locUid).trim());
      if (matched.locCode) removeKeys.add(String(matched.locCode).trim());
    }
  });

  const nextOrder = (plan.locOrder || []).filter(key => !removeKeys.has(String(key || '').trim()));
  const nextHidden = (plan.hiddenLocs || []).filter(key => !removeKeys.has(String(key || '').trim()));

  if (!plan.isOwner) {
    plan.locOrder = nextOrder;
    plan.hiddenLocs = nextHidden;
    selectedDailyLocs.clear();
    updateTabUI();
    renderDailyItems();
    showToast('已自目前畫面移除（不會修改原作者公開表）');
    return;
  }

  toggleLoader(true, '正在自本表移除所選藥品...');
  const res = await fetchBackend('saveDailyCustomPlan', {
    userId: session.id,
    plan: { ...plan, locOrder: nextOrder, hiddenLocs: nextHidden }
  });
  toggleLoader(false);
  if (!res || !res.success) return alert('移除失敗：' + (res?.message || '未知錯誤'));

  selectedDailyLocs.clear();
  await loadDailyCustomPlans();
  updateTabUI();
  renderDailyItems();
  showToast('已自本表移除');
}

export function toggleDailySortMode() {
  isDailySortMode = !isDailySortMode;
  updateDailySortButtonUI();
  renderDailyItems();
}

function applyReorderedTrackKeys(orderedKeys) {
  const plan = getActiveCustomPlan();
  if (plan) {
    const rest = (plan.locOrder || []).filter(k => !orderedKeys.includes(k));
    plan.locOrder = [...orderedKeys, ...rest];
  } else {
    const posMap = new Map(orderedKeys.map((key, idx) => [key, idx + 1]));
    let nextSeq = orderedKeys.length + 1;
    dailyItems.forEach(item => {
      const k = getItemTrackKey(item);
      if (posMap.has(k)) {
        item.sortOrder = posMap.get(k);
      } else if (posMap.has(item.locCode)) {
        item.sortOrder = posMap.get(item.locCode);
      } else {
        item.sortOrder = nextSeq++;
      }
    });
    dailyItems.sort((a, b) =>
      (Number(a.sortOrder) || 9999) - (Number(b.sortOrder) || 9999) ||
      String(a.locCode || '').localeCompare(String(b.locCode || ''))
    );
  }
}

export function moveDailyItemOrder(trackKey, direction) {
  const list = getScopedDailyItemsForTab();
  const idx = list.findIndex(i => getItemTrackKey(i) === trackKey || i.locCode === trackKey);
  if (idx === -1) return;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= list.length) return;

  const keys = list.map(i => getItemTrackKey(i));
  const [moved] = keys.splice(idx, 1);
  keys.splice(targetIdx, 0, moved);
  applyReorderedTrackKeys(keys);
  renderDailyItems();
}

export async function saveDailyOrderToDb() {
  const plan = getActiveCustomPlan();
  if (plan) {
    if (!plan.isOwner) {
      isDailySortMode = false;
      updateDailySortButtonUI();
      renderDailyItems();
      showToast('已套用目前調整順序（公開表原作者設定維持不變）');
      return;
    }

    toggleLoader(true, `儲存「${plan.planName}」順序與隱藏設定至資料庫...`);
    const res = await fetchBackend('saveDailyCustomPlan', {
      userId: session.id,
      plan
    });
    toggleLoader(false);
    if (!res || !res.success) return alert('儲存失敗：' + (res?.message || '未知錯誤'));
    isDailySortMode = false;
    await loadDailyCustomPlans();
    renderDailyItems();
    showToast(`已儲存「${plan.planName}」順序`);
    return;
  }

  const payloadArray = dailyItems.map((item, idx) => ({
    tableId: item.tableId || '',
    locCode: item.locCode || '',
    drugCode: item.drugCode || '',
    drugName: item.drugName || '',
    sortOrder: idx + 1
  }));

  toggleLoader(true, '儲存單位每日盤點順序至資料庫...');
  const res = await fetchBackend('saveAdminSortData', { payloadArray });
  toggleLoader(false);
  if (!res || !res.success) return alert('儲存失敗：' + (res?.message || '未知錯誤'));

  isDailySortMode = false;
  updateDailySortButtonUI();
  renderDailyItems();
  showToast('已儲存單位每日盤點順序');
}

function getOrderedDailyItems() {
  const plan = getActiveCustomPlan();
  const allTodayLocMap = new Map(dailyItems.map(i => [String(i.locCode || '').trim(), i]));
  const allTodayUidMap = new Map(
    dailyItems.filter(i => i.locUid || i.loc_uid).map(i => [String(i.locUid || i.loc_uid).trim(), i])
  );

  if (!plan) {
    return [...dailyItems].sort((a, b) =>
      (Number(a.sortOrder) || 9999) - (Number(b.sortOrder) || 9999) ||
      String(a.locCode || '').localeCompare(String(b.locCode || ''))
    );
  }

  const orderList = (plan.locOrder || []).map(k => String(k || '').trim()).filter(Boolean);
  const hiddenSet = new Set((plan.hiddenLocs || []).map(k => String(k || '').trim()).filter(Boolean));

  const planItems = orderList.map((key, idx) => {
    const found = allTodayUidMap.get(key) || allTodayLocMap.get(key);
    if (found) {
      return {
        ...found,
        trackKey: getItemTrackKey(found),
        _planRank: idx,
        isMissingInTodaySap: false
      };
    }
    return {
      locUid: key.startsWith('LOC_') ? key : '',
      locCode: key,
      trackKey: key,
      _planRank: idx,
      tableId: '',
      tableName: '不在當日 SAP',
      drugCode: '',
      drugName: `儲位/SN：${key}（當日 SAP 無）`,
      isNewSap: false,
      isMissingInTodaySap: true,
      hasRecord: false,
      countedQty: '',
      status: '未盤',
      lastQty: '無',
      lastTime: ''
    };
  });

  const appendedNewSapItems = dailyItems
    .filter(i => i.isNewSap && !isItemMatchedInPlan(i, orderList))
    .map(i => ({
      ...i,
      trackKey: getItemTrackKey(i),
      _planRank: 999999,
      isMissingInTodaySap: false
    }));

  let combined = [...planItems, ...appendedNewSapItems];

  if (!showHiddenDailyItems) {
    combined = combined.filter(i => !isItemHiddenInPlan(i, hiddenSet));
  }

  // 個人表內項目依建立/排序順序在前，當日 SAP 新增（isNewSap）自動排在最後面
  combined.sort((a, b) => {
    const aNew = a.isNewSap ? 1 : 0;
    const bNew = b.isNewSap ? 1 : 0;
    if (aNew !== bNew) return aNew - bNew;

    const ra = a._planRank !== undefined ? a._planRank : getPlanItemRank(a, orderList);
    const rb = b._planRank !== undefined ? b._planRank : getPlanItemRank(b, orderList);
    if (ra !== -1 && rb !== -1) return ra - rb;
    if (ra !== -1) return -1;
    if (rb !== -1) return 1;
    return String(a.locCode || '').localeCompare(String(b.locCode || ''));
  });

  return combined;
}

function getScopedDailyItemsForTab() {
  const kwInput = document.getElementById('daily-search-input');
  const kw = kwInput ? kwInput.value.toLowerCase().trim() : '';

  return getOrderedDailyItems().filter(i => {
    const matchTab = currentDailyTab === '未盤'
      ? (!i.hasRecord || i.status === '作廢')
      : (i.hasRecord && i.status === '成立');
    if (!matchTab) return false;
    if (!kw) return true;
    return (
      (i.drugCode || '').toLowerCase().includes(kw) ||
      (i.drugName || '').toLowerCase().includes(kw) ||
      (i.locCode || '').toLowerCase().includes(kw) ||
      (i.tableName || '').toLowerCase().includes(kw)
    );
  });
}

function renderSapDiffBanner() {
  const banner = document.getElementById('daily-sap-diff-banner');
  if (!banner) return;

  const added = dailySapDiff.addedDrugCodes || [];
  const removed = dailySapDiff.removedDrugCodes || [];

  if (!dailySapDiff.hasPrevSap || (added.length === 0 && removed.length === 0)) {
    banner.classList.add('d-none');
    banner.innerHTML = '';
    return;
  }

  const removedHtml = removed.length > 0
    ? `<div class="small mt-1 text-dark"><strong>已從最新 SAP 移除代碼：</strong>${removed.join('、')}</div>`
    : '';
  const addedHtml = added.length > 0
    ? `<div class="small mt-1 text-dark"><strong>最新 SAP 新增代碼：</strong>${added.join('、')}</div>`
    : '';

  banner.className = 'alert alert-info py-2 px-3 mb-2 shadow-sm border-info';
  banner.classList.remove('d-none');
  banner.innerHTML = `
    <div class="d-flex justify-content-between align-items-center">
      <div class="fw-bold small text-dark">
        <i class="bi bi-bell-fill text-primary me-1"></i>
        SAP 異動（${dailySapDiff.prevSapDate} ➔ ${dailySapDiff.currentSapDate}）：新增 ${added.length} 項、移除 ${removed.length} 項
      </div>
      <button type="button" class="btn-close btn-sm" onclick="document.getElementById('daily-sap-diff-banner').classList.add('d-none')"></button>
    </div>
    ${addedHtml}
    ${removedHtml}
  `;
}

export function flushDailyQueue(options = {}) {
  const { showBlockingLoader = true, onComplete = null } = options;
  const queue = getDailyQueue();
  if (queue.length === 0) {
    if (onComplete) onComplete(true);
    return Promise.resolve(true);
  }

  if (isDailyFlushing) {
    if (showBlockingLoader) toggleLoader(true, `📦 正在同步 ${queue.length} 筆資料...`, true);
    return new Promise(resolve => {
      const checkInterval = setInterval(() => {
        if (!isDailyFlushing) {
          clearInterval(checkInterval);
          if (showBlockingLoader) toggleLoader(false, '', true);
          if (onComplete) onComplete(true);
          resolve(true);
        }
      }, 200);
    });
  }

  isDailyFlushing = true;
  const snapshotIds = queue.map(q => q.queueId);
  const batchPayload = queue.map(q => ({ action: q.action, data: q.data }));

  if (showBlockingLoader) toggleLoader(true, `📦 正在打包上傳 ${queue.length} 筆資料...`, true);

  return fetchBackend('syncBatchOfflineData', { batchArray: JSON.stringify(batchPayload) })
    .then(res => {
      isDailyFlushing = false;
      if (res && res.success) {
        const currentQueue = getDailyQueue();
        const remainingQueue = currentQueue.filter(q => !snapshotIds.includes(q.queueId));
        saveDailyQueue(remainingQueue);
        if (remainingQueue.length === 0) stopDailyAutoSyncTimer();

        if (showBlockingLoader) {
          toggleLoader(false, '', true);
          setTimeout(() => {
            showToast(`🎉 成功同步 ${snapshotIds.length} 筆每日盤點！`);
            if (onComplete) onComplete(true);
          }, 500);
        } else {
          if (onComplete) onComplete(true);
        }
        return true;
      } else {
        if (showBlockingLoader) {
          toggleLoader(false, '', true);
          alert("❌ 打包同步失敗：" + (res ? res.message : '未知錯誤'));
        }
        if (onComplete) onComplete(false);
        return false;
      }
    }).catch(err => {
      isDailyFlushing = false;
      if (showBlockingLoader) {
        toggleLoader(false, '', true);
        alert("⚠️ 網路異常，稍後將自動重試：" + err.message);
      } else {
        showToast('⚠️ 背景寫入延遲，將於 15 秒後自動重試', 'delete');
      }
      if (onComplete) onComplete(false);
      return false;
    });
}

export function initDailyMode() {
  currentDailyTab = '未盤';
  activeDailyPlanId = 'ALL';
  isDailySortMode = false;
  showHiddenDailyItems = false;
  isDailyHeaderCollapsed = false;
  selectedDailyLocs.clear();
  switchView('view-daily-app');

  const bodyEl = document.getElementById('daily-header-collapsible');
  const btnEl = document.getElementById('btn-toggle-daily-header');
  if (bodyEl) bodyEl.classList.remove('d-none');
  if (btnEl) btnEl.innerHTML = '<i class="bi bi-chevron-up"></i> 收合';

  const searchInput = document.getElementById('daily-search-input');
  if (searchInput) searchInput.value = '';

  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const dateSelect = document.getElementById('header-date-select');
  if (dateSelect) dateSelect.value = todayStr;
  loadDailyData(todayStr);
}

export function changeDailyDate() {
  if (getDailyQueueCount() > 0) {
    flushDailyQueue({
      showBlockingLoader: true,
      onComplete: () => { loadDailyData(document.getElementById('header-date-select').value); }
    });
    return;
  }
  loadDailyData(document.getElementById('header-date-select').value);
}

export function loadDailyData(dateStr) {
  if (dateStr && dateStr.includes('-')) dateStr = dateStr.replace(/-/g, '/');
  toggleLoader(true);
  Promise.all([
    fetchBackend('getDailyInventoryByDate', { dateStr: dateStr }),
    loadDailyCustomPlans()
  ]).then(([data]) => {
    toggleLoader(false);
    dailyItems = data.items || [];
    dailySapDiff = data.sapDiff || {
      hasPrevSap: false,
      currentSapDate: '',
      prevSapDate: '',
      addedDrugCodes: [],
      removedDrugCodes: []
    };
    if (data.selectedDate) document.getElementById('header-date-select').value = data.selectedDate.replace(/\//g, '-');
    applyDailyQueueToLocalState();
    rebuildDailyTables();
    renderSapDiffBanner();
    renderDailyPlanControls();
    updateTabUI();
    renderDailyItems();
    if (getDailyQueueCount() > 0) startDailyAutoSyncTimer();
  }).catch(err => {
    toggleLoader(false);
    document.getElementById('daily-list-area').innerHTML = `<div class="text-center p-5 text-danger fw-bold">讀取失敗：${err?.message || '未知錯誤'}</div>`;
  });
}

export function handleDailyBack() {
  if (getDailyQueueCount() > 0) {
    flushDailyQueue({
      showBlockingLoader: true,
      onComplete: () => switchView('view-mode-select')
    });
    return;
  }
  switchView('view-mode-select');
}

export function switchDailyTab(tabName) {
  if (currentDailyTab === tabName) return;
  if (tabName === '已盤' && getDailyQueueCount() > 0) {
    flushDailyQueue({
      showBlockingLoader: true,
      onComplete: () => {
        currentDailyTab = tabName;
        const searchInput = document.getElementById('daily-search-input');
        if (searchInput) searchInput.value = '';
        loadDailyData(document.getElementById('header-date-select').value);
      }
    });
    return;
  }
  currentDailyTab = tabName;
  const searchInput = document.getElementById('daily-search-input');
  if (searchInput) searchInput.value = '';
  updateTabUI();
  renderDailyItems();
}

export function updateTabUI() {
  const btnUn = document.getElementById('btn-tab-uncounted');
  const btnCo = document.getElementById('btn-tab-counted');
  if (!btnUn || !btnCo) return;
  btnUn.className = currentDailyTab === '未盤' ? 'nav-link active fw-bold border bg-academic shadow-sm text-white py-2' : 'nav-link fw-bold border text-academic shadow-sm bg-white py-2';
  btnCo.className = currentDailyTab === '已盤' ? 'nav-link active fw-bold border bg-success shadow-sm text-white py-2' : 'nav-link fw-bold border text-success shadow-sm bg-white py-2';

  const scoped = getOrderedDailyItems();
  document.getElementById('count-uncounted').innerText = scoped.filter(i => !i.hasRecord || i.status === '作廢').length;
  document.getElementById('count-counted').innerText = scoped.filter(i => i.hasRecord && i.status === '成立').length;
}

export function renderDailyItems() {
  const area = document.getElementById('daily-list-area');
  if (!area) return;
  applyDailyQueueToLocalState();

  if (dailySortableInstance) {
    try { dailySortableInstance.destroy(); } catch (e) {}
    dailySortableInstance = null;
  }

  const kwInput = document.getElementById('daily-search-input');
  const kw = kwInput ? kwInput.value.toLowerCase().trim() : '';
  const items = getScopedDailyItemsForTab();
  const activePlan = getActiveCustomPlan();
  const hiddenSet = new Set(activePlan ? (activePlan.hiddenLocs || []) : []);

  let html = '';
  const pendingCount = getDailyQueueCount();
  html += `
    <div id="daily-pending-bar" class="d-flex justify-content-between align-items-center mb-3 bg-white p-2 sticky-top shadow-sm border border-warning rounded ${pendingCount > 0 ? '' : 'd-none'}" style="top: 5px; z-index: 9;">
      <div>
        <span class="fw-bold text-dark ms-1">待同步：<span id="daily-pending-count" class="badge bg-warning text-dark fs-6 ms-1">${pendingCount}</span> 筆</span>
        <span class="text-muted small d-block ms-1" style="font-size: 0.72rem;">送出後立即背景寫入資料庫</span>
      </div>
      <button class="btn btn-sm btn-academic fw-bold px-3 py-1 shadow-sm" onclick="flushDailyQueue({ showBlockingLoader: true, onComplete: () => loadDailyData(document.getElementById('header-date-select').value) })">
        <i class="bi bi-cloud-upload"></i> 立即上傳
      </button>
    </div>`;

  if (items.length === 0) {
    html += `<div class="text-center p-5 text-muted fw-bold">${kw ? '查無符合條件的藥品' : '此區皆已盤點完成'}</div>`;
    area.innerHTML = html;
    return;
  }

  html += `<div id="daily-sortable-list">`;

  items.forEach((item, index) => {
    const tKey = item.trackKey || getItemTrackKey(item);
    const encodedName = btoa(encodeURIComponent(item.drugName || ''));
    const borderColor = index % 2 === 0 ? 'var(--academic-primary)' : '#adb5bd';
    const isChecked = selectedDailyLocs.has(tKey) || selectedDailyLocs.has(item.locCode);
    const isItemHidden = !!activePlan && isItemHiddenInPlan(item, hiddenSet);
    const newSapBadge = item.isNewSap ? `<span class="badge bg-info text-dark shadow-sm">SAP 新增</span>` : '';
    const missingSapBadge = item.isMissingInTodaySap ? `<span class="badge bg-danger text-white shadow-sm">當日 SAP 無</span>` : '';
    const hiddenBadge = isItemHidden ? `<span class="badge bg-secondary shadow-sm">已隱藏</span>` : '';

    const hideToggleBtnHtml = activePlan
      ? `<button type="button" class="btn btn-sm ${isItemHidden ? 'btn-success' : 'btn-outline-secondary'} py-0 px-2 fw-bold" onclick="toggleHideDailyItemInPlan('${tKey}')">
           <i class="bi ${isItemHidden ? 'bi-eye' : 'bi-eye-slash'}"></i> ${isItemHidden ? '顯示' : '隱藏'}
         </button>`
      : '';

    const sortControlsHtml = isDailySortMode
      ? `<div class="d-flex gap-1 ms-auto align-items-center">
           ${hideToggleBtnHtml}
           <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 fw-bold" ${index === 0 ? 'disabled' : ''} onclick="moveDailyItemOrder('${tKey}', 'up')"><i class="bi bi-arrow-up"></i> 上移</button>
           <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 fw-bold" ${index === items.length - 1 ? 'disabled' : ''} onclick="moveDailyItemOrder('${tKey}', 'down')"><i class="bi bi-arrow-down"></i> 下移</button>
         </div>`
      : (activePlan ? `<div class="d-flex gap-1 ms-auto align-items-center">${hideToggleBtnHtml}</div>` : '');

    const dragHandleHtml = isDailySortMode
      ? `<i class="bi bi-grip-vertical daily-drag-handle text-secondary fs-5 flex-shrink-0" style="cursor:grab; touch-action:none;" title="拖拉調整順序"></i>`
      : '';

    const locBadgeHtml = `<span class="badge bg-warning text-dark border border-dark-subtle shadow-sm"><i class="bi bi-geo-alt-fill"></i> 儲位：${item.locCode}</span>`;
    const tableBadgeHtml = `<span class="badge bg-white text-dark border border-secondary shadow-sm">${item.tableName || item.tableId}</span>`;
    const checkboxHtml = `<input type="checkbox" class="form-check-input mt-1 flex-shrink-0" style="width:1.15rem; height:1.15rem; cursor:pointer;" ${isChecked ? 'checked' : ''} onchange="toggleDailyItemCheck('${tKey}', this.checked)">`;
    const cardOpacityClass = isItemHidden ? 'opacity-75 bg-light' : '';

    const noticeText = String(item.infoNotice || '').trim();
    const memoText = String(item.infoMemo || '').trim();
    let hintHtml = '';
    if (noticeText) hintHtml += `<div class="text-danger small fw-bold ${memoText ? 'mb-1' : 'mb-0'}"><i class="bi bi-exclamation-triangle-fill me-1"></i>每日盤點注意事項：${noticeText}</div>`;
    if (memoText) hintHtml += `<div class="text-secondary small mb-0" style="font-size: 0.8rem;"><i class="bi bi-info-square-fill me-1"></i>藥品備註：${memoText}</div>`;

    if (currentDailyTab === '未盤') {
      const lastRecordHtml = item.lastQty !== '無'
        ? `<div class="bg-light border rounded p-2 mb-2 d-flex justify-content-between align-items-center shadow-sm"><span class="text-secondary small fw-bold"><i class="bi bi-clock-history"></i> 前次紀錄 (${item.lastTime}):</span><span class="text-academic fw-bold" style="font-size: 1.8rem; line-height: 1;">${item.lastQty}</span></div>`
        : `<div class="bg-light border rounded p-2 mb-2 text-center text-muted small shadow-sm">尚無歷史盤點紀錄</div>`;

      html += `
        <div class="card drug-card daily-sort-card mb-3 shadow-sm border-0 ${cardOpacityClass}" data-track-key="${tKey}" style="border-left: 6px solid ${borderColor} !important;">
          <div class="card-body p-3">
            <div class="d-flex align-items-start gap-2 mb-1">
              ${dragHandleHtml}
              ${checkboxHtml}
              <div class="fw-bold fs-5 text-dark flex-grow-1">${item.drugName}</div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-1 mb-2">
              ${locBadgeHtml}
              ${tableBadgeHtml}
              ${newSapBadge}
              ${missingSapBadge}
              ${hiddenBadge}
              ${sortControlsHtml}
            </div>
            ${hintHtml ? `<div class="bg-light rounded p-2 mb-2 border border-danger border-opacity-25">${hintHtml}</div>` : ''}
            ${lastRecordHtml}
            <div class="input-group shadow-sm mt-2">
              <input type="number" id="qty-${item.locCode}" class="form-control form-control-lg bg-white fw-bold text-center border-secondary" placeholder="本次數量" inputmode="numeric" pattern="[0-9]*" onkeydown="if(event.key === 'Enter') submitDailyOne('${item.locCode}', '${item.drugCode}', decodeURIComponent(atob('${encodedName}')), '${item.tableId}')">
              <button class="btn btn-outline-secondary px-3 fw-bold bg-light border-secondary" type="button" onclick="openCalculator('qty-${item.locCode}', decodeURIComponent(atob('${encodedName}')))"><i class="bi bi-calculator fs-5"></i></button>
              <button class="btn btn-academic px-4 fw-bold fs-5" onclick="submitDailyOne('${item.locCode}', '${item.drugCode}', decodeURIComponent(atob('${encodedName}')), '${item.tableId}')">送出</button>
            </div>
          </div>
        </div>`;
    } else {
      const updateInfo = (item.updateUser && item.updateTime) ? ` <span class="ms-1 badge bg-warning text-dark shadow-sm" style="font-size:0.65rem;"><i class="bi bi-pencil-square"></i> ${item.updateUser} 修改</span>` : '';
      html += `
        <div class="card drug-card daily-sort-card mb-2 shadow-sm border-0 ${cardOpacityClass}" data-track-key="${tKey}" style="border-left: 6px solid ${borderColor} !important;">
          <div class="card-body p-2">
            <div class="d-flex justify-content-between align-items-start gap-2 mb-1">
              <div class="d-flex align-items-center gap-2" style="max-width: 72%;">
                ${dragHandleHtml}
                ${checkboxHtml}
                <div class="fw-bold text-dark text-truncate">${item.drugName}</div>
              </div>
              <div class="small text-muted text-end" style="font-size:0.75rem;">${item.timeStr}${updateInfo}</div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-1 small text-secondary mb-2">
              <span class="badge bg-success">已盤點</span>
              ${locBadgeHtml}
              ${tableBadgeHtml}
              ${newSapBadge}
              ${missingSapBadge}
              ${hiddenBadge}
              ${sortControlsHtml}
            </div>
            ${hintHtml ? `<div class="bg-light rounded p-2 mb-2 border border-secondary border-opacity-25">${hintHtml}</div>` : ''}
            <div class="d-flex justify-content-between align-items-center mt-1 pt-1 border-top">
              <div class="fs-4 fw-bold text-success">${item.countedQty}</div>
              <div>
                <button class="btn btn-sm btn-outline-primary py-0 me-1" onclick="editDailyQty('${item.locCode}', '${item.countedQty}')">修改</button>
                <button class="btn btn-sm btn-outline-danger py-0" onclick="toggleDailyStatus('${item.locCode}', '作廢')">作廢</button>
              </div>
            </div>
          </div>
        </div>`;
    }
  });

  html += `</div>`;
  area.innerHTML = html;

  const sortContainer = document.getElementById('daily-sortable-list');
  if (isDailySortMode && window.Sortable && sortContainer) {
    dailySortableInstance = new window.Sortable(sortContainer, {
      handle: '.daily-drag-handle',
      draggable: '.daily-sort-card',
      animation: 150,
      onEnd: () => {
        const orderedKeys = Array.from(sortContainer.querySelectorAll('.daily-sort-card'))
          .map(el => el.getAttribute('data-track-key'))
          .filter(Boolean);
        applyReorderedTrackKeys(orderedKeys);
        renderDailyItems();
      }
    });
  }
}

function findDailyItemAfterSync(locKey, drugCode = '') {
  const key = String(locKey || '').trim();
  if (key) {
    const byUidWithSn = dailyItems.find(i => String(i.locUid || i.loc_uid || '').trim() === key && i.sn);
    if (byUidWithSn) return byUidWithSn;
    const byLocWithSn = dailyItems.find(i => String(i.locCode || '').trim() === key && i.sn);
    if (byLocWithSn) return byLocWithSn;
  }
  if (drugCode) {
    const byCode = dailyItems.find(i => i.drugCode === drugCode && i.sn);
    if (byCode) return byCode;
  }
  return (
    (key ? dailyItems.find(i => String(i.locUid || i.loc_uid || '').trim() === key || String(i.locCode || '').trim() === key) : null) ||
    null
  );
}

const submittingDailyLocs = new Set();

export async function submitDailyOne(loc, dCode, dName, tId) {
  const item =
    dailyItems.find(i => String(i.locUid || i.loc_uid || '').trim() === String(loc || '').trim()) ||
    dailyItems.find(i => i.locCode === loc);
  if (!item) return;

  const uid = String(item.locUid || item.loc_uid || '').trim();
  const code = item.locCode || loc;
  const lockKey = uid || code;
  if (submittingDailyLocs.has(lockKey)) return;

  const inputEl = document.getElementById(`qty-${code}`);
  const qty = inputEl ? inputEl.value.trim() : '';
  if (qty === '' || Number(qty) < 0) return alert('請輸入有效數量');

  const dateEl = document.getElementById('header-date-select');
  const dStr = dateEl ? dateEl.value : '';

  submittingDailyLocs.add(lockKey);
  if (inputEl) {
    inputEl.value = '';
    inputEl.disabled = true;
  }

  try {
    const now = new Date();
    item.hasRecord = true;
    item.status = '成立';
    item.countedQty = qty;
    item.userName = session.name;
    item.tStamp = now.getTime();
    item.timeStr = `${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const queue = getDailyQueue();
    const filteredQueue = queue.filter(q => {
      const qd = q.data || {};
      const qUid = String(qd.locUid || qd.loc_uid || '').trim();
      const qCode = String(qd.locCode || '').trim();
      return !((uid && qUid && qUid === uid) || (code && qCode && qCode === code));
    });

    filteredQueue.push({
      queueId: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: now.getTime(),
      action: 'submitInventory',
      data: {
        mode: '每日盤點',
        userId: session.id,
        userName: session.name,
        type: '盤點調劑台',
        actionSrc: '',
        dispType: '',
        drugCode: dCode,
        drugName: dName,
        handQty: qty,
        tableId: tId,
        locUid: uid,
        locCode: code,
        inventoryDate: dStr,
        barcode: ''
      }
    });
    saveDailyQueue(filteredQueue);

    if (navigator.vibrate) navigator.vibrate(50);
    updateTabUI();
    updateDailyPendingUI();
    renderDailyItems();

    startDailyAutoSyncTimer();
    await flushDailyQueue({ showBlockingLoader: false });
  } finally {
    setTimeout(() => {
      submittingDailyLocs.delete(lockKey);
      const nextInput = document.getElementById(`qty-${code}`);
      if (nextInput) nextInput.disabled = false;
    }, 400);
  }
}

export async function editDailyQty(locKey, currentQty) {
  let item = findDailyItemAfterSync(locKey);
  const origDrugCode = item?.drugCode || '';
  const canonicalKey = String(item?.locUid || item?.loc_uid || item?.locCode || locKey || '').trim();

  if (getDailyQueueCount() > 0 || !item || !item.sn) {
    await flushDailyQueue({ showBlockingLoader: true });
    const dateVal = document.getElementById('header-date-select')?.value || '';
    await new Promise(resolve => {
      const dStr = dateVal && dateVal.includes('-') ? dateVal.replace(/-/g, '/') : dateVal;
      fetchBackend('getDailyInventoryByDate', { dateStr: dStr }).then(data => {
        if (data && Array.isArray(data.items)) {
          dailyItems = data.items;
          applyDailyQueueToLocalState();
          rebuildDailyTables();
        }
        resolve();
      }).catch(() => resolve());
    });
    item = findDailyItemAfterSync(canonicalKey, origDrugCode);
  }

  if (!item || !item.sn) return alert('尚未取得識別碼，請重整後再試');
  const newQty = await new Promise(resolve => {
    window.resolveEditQtyModal = resolve;
    document.getElementById('edit-qty-drug-name').innerText = item.drugName;
    document.getElementById('edit-qty-old').innerText = currentQty;
    const input = document.getElementById('edit-qty-input');
    input.value = currentQty;
    new window.bootstrap.Modal(document.getElementById('editQtyModal')).show();
    document.getElementById('editQtyModal').addEventListener('shown.bs.modal', () => { input.focus(); input.select(); }, { once: true });
  });
  if (newQty === null || newQty === '') return;
  const oldQty = item.countedQty;
  item.countedQty = newQty;
  renderDailyItems();
  fetchBackend('modifyDailyRecord', { sn: item.sn, newQty: newQty, newStatus: '成立', userId: session.id, userName: session.name }).then(res => {
    if (!res.success) { item.countedQty = oldQty; renderDailyItems(); showToast('修改失敗', 'delete'); }
  }).catch(err => { item.countedQty = oldQty; renderDailyItems(); });
}

export async function toggleDailyStatus(locKey, newStatus) {
  let item = findDailyItemAfterSync(locKey);
  const origDrugCode = item?.drugCode || '';
  const canonicalKey = String(item?.locUid || item?.loc_uid || item?.locCode || locKey || '').trim();

  if (getDailyQueueCount() > 0 || !item || !item.sn) {
    await flushDailyQueue({ showBlockingLoader: true });
    const dateVal = document.getElementById('header-date-select')?.value || '';
    await new Promise(resolve => {
      const dStr = dateVal && dateVal.includes('-') ? dateVal.replace(/-/g, '/') : dateVal;
      fetchBackend('getDailyInventoryByDate', { dateStr: dStr }).then(data => {
        if (data && Array.isArray(data.items)) {
          dailyItems = data.items;
          applyDailyQueueToLocalState();
          rebuildDailyTables();
        }
        resolve();
      }).catch(() => resolve());
    });
    item = findDailyItemAfterSync(canonicalKey, origDrugCode);
  }

  if (!item || !item.sn) return alert('尚未取得識別碼，請重整後再試');
  if (newStatus === '作廢') {
    const isConfirmed = await new Promise(resolve => {
      window.resolveVoidModal = resolve;
      document.getElementById('void-drug-name').innerText = item.drugName;
      document.getElementById('void-drug-info').innerText = item.countedQty;
      new window.bootstrap.Modal(document.getElementById('voidConfirmModal')).show();
    });
    if (!isConfirmed) return;
  }
  const oldStatus = item.status;
  item.status = newStatus;
  updateTabUI();
  renderDailyItems();
  fetchBackend('modifyDailyRecord', { sn: item.sn, newQty: '', newStatus: newStatus, userId: session.id, userName: session.name }).then(res => {
    if (!res.success) { item.status = oldStatus; updateTabUI(); renderDailyItems(); }
  }).catch(err => { item.status = oldStatus; updateTabUI(); renderDailyItems(); });
}

window.resolveEditQtyModal = window.resolveEditQtyModal || null;
window.resolveVoidModal = window.resolveVoidModal || null;
window.confirmEditQty = () => { const val = document.getElementById('edit-qty-input').value; if (val === '') return alert('請輸入數量'); window.bootstrap.Modal.getInstance(document.getElementById('editQtyModal')).hide(); if (window.resolveEditQtyModal) window.resolveEditQtyModal(val); };
window.cancelEditQty = () => { window.bootstrap.Modal.getInstance(document.getElementById('editQtyModal')).hide(); if (window.resolveEditQtyModal) window.resolveEditQtyModal(null); };
window.confirmVoid = () => { window.bootstrap.Modal.getInstance(document.getElementById('voidConfirmModal')).hide(); if (window.resolveVoidModal) window.resolveVoidModal(true); };
window.cancelVoid = () => { window.bootstrap.Modal.getInstance(document.getElementById('voidConfirmModal')).hide(); if (window.resolveVoidModal) window.resolveVoidModal(false); };
