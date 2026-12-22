// 鈣鎂分頁的主程式：切換 KH／鈣鎂、管理鈣鎂的資料，處理表單、分頁、同步與匯出
//
// 跟 KH 的 app.js 各自獨立：有自己的資料檔與暫存，不會讀寫 KH 的紀錄。
// 兩邊共用的只有 GitHub 權杖、「自動同步」的開關，以及 config.js 裡的水量與存放庫；
// 這裡只讀取，不會修改。

import { formatDateWithWeekday } from '../data.js';
import {
  createId, emptyChanges, countChanges, describeChanges, upsertRecord, deleteRecord, downloadText,
} from '../storage.js';
import { TOKEN_KEY, getToken } from '../github.js';
import { ADDITIVES, DATA_FILE, DEFAULT_REAGENT, ELEMENTS, MAX_DOSE_ML } from './config.js';
import {
  CATEGORY_LABELS, CHANGES_KEY,
  loadRecords, prepareRecords, normalizeRecord, categoryOf, isSameContent,
  loadChanges, saveChanges, saveBaseSnapshot, loadBaseSnapshot, clearBaseSnapshot,
  applyChanges, cleanChanges, latestTest, latestDose, doseTotal, toJsonText, toCsvText,
} from './store.js';
import { fetchRemoteRecords, pushRemoteRecords } from './github.js';
import {
  buildLayout, renderSummary, renderRecent, renderTable, describeRecord, describeWhen, estimateDose,
} from './view.js';
import { createChart } from './chart.js';

const AUTO_SYNC_KEY = 'reef-kh:auto-sync'; // KH「設定」裡「自動同步」的開關，這裡只讀取
const TABLE_LIMIT = 30;                    // 表格預設只顯示最新的幾筆
const REFRESH_AFTER_MS = 5 * 60 * 1000;    // 回到頁面時，距離上次讀取超過這個時間就重新讀一次
const LEFTOVER_DELAY_MS = 4000;            // 開啟網頁後等多久，才補送上次沒送出去的變更

// 窄螢幕（手機）版面。這裡的寬度要跟 style.css、ca-mg.css 裡的一致
const mobileLayout = window.matchMedia('(max-width: 640px)');

const root = document.querySelector('#ca-mg');
const moduleButtons = document.querySelectorAll('.module-switch button');
buildLayout(root); // 先建立版面，下面才找得到裡面的元素

const $ = (selector) => root.querySelector(selector);

const statusEl = $('#cm-status');
const formTitle = $('#cm-form-title');
const formCategories = $('#cm-form-categories');
const formCategoryButtons = root.querySelectorAll('#cm-form-categories button');
const listCategoryButtons = root.querySelectorAll('#cm-list-categories button');
const tabButtons = root.querySelectorAll('[data-cm-tab]');
const saveInfo = $('#cm-save-info');
const syncButton = $('#cm-sync');
const exportInlineButton = $('#cm-export-inline');
const setupButton = $('#cm-setup');
const discardButton = $('#cm-discard');
const syncMessage = $('#cm-sync-message');
const showAllButton = $('#cm-show-all');

// 三張表單（測量、補鈣、補鎂）與各自的狀態。一次只顯示一張，切換時打到一半的內容會留著
const panels = Object.keys(CATEGORY_LABELS).map((category) => {
  const form = $(`[data-cm-form="${category}"]`);
  return {
    category,
    form,
    fields: form.elements,
    message: form.querySelector('.message'),
    submitButton: form.querySelector('[type="submit"]'),
    cancelButton: form.querySelector('[data-cm-cancel]'),
    clearTimeButton: form.querySelector('[data-cm-clear-time]'),
    moreToggle: form.querySelector('.more-toggle'),
    moreFields: form.querySelector('.cm-more'),
    estimate: form.querySelector('.cm-estimate'), // 補鈣、補鎂才有
    defaultDate: '',  // 自動帶入的日期，用來判斷使用者有沒有自己改過
    autoTime: false,  // 時間由程式自動帶入，使用者還沒自己改過
    touched: false,   // 使用者有沒有動過這張表單
  };
});
const panelOf = (category) => panels.find((panel) => panel.category === category);

const charts = Object.keys(ELEMENTS).map((element) => {
  const area = $(`[data-cm-chart="${element}"]`);
  return createChart({
    element,
    area,
    box: area.querySelector('.chart'),
    tooltip: area.querySelector('.tooltip'),
    legend: area.parentElement.querySelector('.legend'),
  });
});

// 畫面顯示的資料 = 資料檔裡的紀錄 + 在瀏覽器裡做的變更（跟 KH 相同的做法）
let base = [];                 // 資料檔裡的紀錄（來自網站上的檔案，或 GitHub 上的最新版本）
let source = 'file';           // 資料檔的來源：'file' 或 'github'
let baseIsLatest = false;      // 手上的資料檔是不是最新版本
let loadedToken = null;        // 上次讀取資料時用的權杖；null 代表還沒讀到過資料
let loadError = '';            // 完全讀不到資料時的原因；沒問題時是空字串
let lastRemoteRead = 0;        // 上次成功讀到 GitHub 資料的時間（毫秒）
let changes = emptyChanges();  // 尚未儲存的新增、修改、刪除
let records = [];              // 套用變更後的所有紀錄，由舊到新
let kinds = new Map();         // 每筆紀錄的狀態：跟資料檔一樣、新增的、還是修改過的
let editing = null;            // 正在編輯的紀錄 { id, category }；null 代表目前是「新增」模式
let returnTab = null;          // 手機上編輯完成後，要回到哪一個分頁
let listCategory = 'test';     // 「所有紀錄」目前顯示哪一類
let showAllRows = false;       // 表格是否顯示全部紀錄
let loading = false;           // 是否正在讀取資料檔
let syncing = false;           // 是否正在同步
let syncQueued = false;        // 讀取或同步進行中又要求同步：等目前的工作完成後再同步一次


// ===== 切換 KH／鈣鎂 =====

const isOpen = () => !root.hidden;

function showModule(name) {
  // ca-mg.css 依照 body 的 data-module 隱藏 KH 的部分。只是不顯示，KH 的程式與內容都不受影響
  document.body.dataset.module = name;
  root.hidden = name !== 'ca-mg';
  setPressed(moduleButtons, 'module', name);
  window.scrollTo(0, 0);
  if (isOpen()) {
    refreshAutoFields();
    refreshData(); // 第一次打開才讀取資料，所以不會拖慢 KH 的啟動
  }
}

// 一組按鈕裡，標示哪一個是目前選取的。aria-pressed 同時告訴螢幕閱讀器
function setPressed(buttons, key, value) {
  buttons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset[key] === value)));
}


// ===== 重新整理整個畫面 =====

// 資料有任何變動（載入完成、新增、修改、刪除、同步）都呼叫這個函式
function refresh() {
  ({ records, kinds } = applyChanges(base, changes));

  // 正在編輯的紀錄如果已經不存在（例如在另一台裝置被刪除了），就回到新增模式
  if (editing !== null && !records.some((record) => record.id === editing.id)) {
    leaveEdit();
  }

  renderSummary(root, records);
  renderRecent($('#cm-recent'), records, kinds);
  renderList();
  renderSaveArea();
  charts.forEach((chart) => chart.update(records));

  const skipped = records.filter((record) => categoryOf(record) === null).length;
  if (loadError !== '') {
    showStatus(loadError, true);
  } else {
    showStatus(skipped > 0 ? `有 ${skipped} 筆紀錄的格式無法辨識，沒有顯示出來（資料仍保留在檔案裡）。` : '');
  }

  // 使用者還沒動過的表單，更新成最新的預設值；動過的只更新估算，因為當天的合計可能變了
  panels.forEach((panel) => {
    if (panel.touched || isEditing(panel)) {
      updatePanel(panel);
    } else {
      fillDefaults(panel);
    }
  });
}

function renderList() {
  const list = records.filter((record) => categoryOf(record) === listCategory);
  renderTable($('#cm-list'), list, {
    category: listCategory,
    kinds,
    editingId: editing?.id,
    limit: showAllRows ? 0 : TABLE_LIMIT,
    onEdit: startEdit,
    onDelete: handleDelete,
  });
  showAllButton.hidden = showAllRows || list.length <= TABLE_LIMIT;
  showAllButton.textContent = `顯示全部 ${list.length} 筆`;
}

function setListCategory(category) {
  listCategory = category;
  showAllRows = false;
  setPressed(listCategoryButtons, 'cmCategory', category);
  renderList();
}

// 表單下方的儲存狀態：還有幾項變更沒儲存，以及要顯示哪些按鈕
function renderSaveArea() {
  const count = countChanges(changes);
  const hasToken = getToken() !== '';
  const detail = describeChanges(base, changes);

  // 有變更才需要這些按鈕。有權杖用「立即同步」，沒有權杖則提供「匯出 JSON」與設定同步的入口
  discardButton.hidden = count === 0;
  syncButton.hidden = !hasToken || count === 0;
  syncButton.disabled = syncing;
  exportInlineButton.hidden = hasToken || count === 0;
  setupButton.hidden = hasToken || count === 0;

  if (count > 0) {
    saveInfo.textContent = hasToken
      ? `有 ${count} 項變更尚未同步到 GitHub（${detail}）。`
      : `有 ${count} 項變更只存在這個瀏覽器（${detail}），尚未寫入 ${DATA_FILE.path}。`;
  } else if (loadedToken === null) {
    saveInfo.textContent = '還沒有讀到資料檔。'; // 讀取失敗時，不能說成「還沒有任何紀錄」
  } else if (records.length === 0) {
    saveInfo.textContent = '還沒有任何紀錄，從上面新增第一筆。';
  } else {
    saveInfo.textContent = source === 'github'
      ? '所有紀錄都已同步到 GitHub。'
      : `所有紀錄都已寫入 ${DATA_FILE.path}。`;
  }
}

// 變更之後：整理暫存、存檔並重畫。回傳是否成功存入瀏覽器
function commitChanges() {
  // 手上的資料檔是最新版本時，把「改回跟資料檔一樣」這類已經不算變更的項目清掉。
  // 同步進行中先不整理，等同步完成再一起處理
  if (baseIsLatest && !syncing) {
    cleanChanges(base, changes);
  }
  const saved = saveChanges(changes);
  refresh();
  return saved;
}

function showMessage(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle('error', isError);
}

const showStatus = (text, isError) => showMessage(statusEl, text, isError);


// ===== 分頁（手機版面） =====

// 切換記錄／趨勢／歷史。電腦上所有區塊都會顯示，這個設定只在窄螢幕有作用
function setTab(name) {
  root.dataset.cmCurrent = name;
  tabButtons.forEach((button) => {
    // aria-current：告訴螢幕閱讀器目前在哪一個分頁
    if (button.dataset.cmTab === name) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  });
  window.scrollTo(0, 0);
}


// ===== 表單：日期與時間自動帶入（規則跟 KH 一樣） =====

// 日期，格式 'YYYY-MM-DD'（用裝置的當地時間）
function dateText(now) {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

// 時間，格式 'HH:MM'（24 小時制，用裝置的當地時間）
function timeText(now) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

// 日期是今天就帶入現在的時間；補登其他日期時留空，避免填入錯誤的時間。
// 只在「新增」而且使用者沒自己改過時間時才會動；編輯既有紀錄時一律保留原本的時間
function applyAutoTime(panel, now) {
  if (panel.autoTime && !isEditing(panel)) {
    panel.fields.time.value = panel.fields.date.value === dateText(now) ? timeText(now) : '';
  }
}

// 頁面開著一段時間後，自動帶入的日期與時間會過時（例如過了午夜，日期還是昨天）。
// 使用者沒改過的話，更新成現在。所有表單用同一個時間點，避免剛好跨過午夜時對不上
function refreshAutoFields() {
  const now = new Date();
  const today = dateText(now);
  panels.forEach((panel) => {
    if (isEditing(panel)) {
      return;
    }
    if (panel.fields.date.value === panel.defaultDate) {
      panel.defaultDate = today;
      panel.fields.date.value = today;
    }
    applyAutoTime(panel, now);
    updatePanel(panel);
  });
}

// 每隔一段時間更新一次，讓畫面上的時間跟實際會存入的一致。
// 使用者正在操作日期或時間欄位時先不動，以免改到一半的內容被換掉
function tickAutoFields() {
  const busy = panels.some(({ fields }) => [fields.date, fields.time].includes(document.activeElement));
  if (isOpen() && document.visibilityState === 'visible' && !busy) {
    refreshAutoFields();
  }
}


// ===== 表單：內容 =====

const isEditing = (panel) => editing !== null && editing.category === panel.category;

// 顯示其中一張表單。編輯時隱藏種類按鈕，因為測量不能改成補鈣，要先儲存或取消
function showPanel(category) {
  panels.forEach((panel) => {
    panel.form.hidden = panel.category !== category;
  });
  setPressed(formCategoryButtons, 'cmCategory', category);
  formCategories.hidden = editing !== null;
}

// 清空表單，填入預設值：今天的日期、現在的時間，以及上次用的試劑或添加物
function fillDefaults(panel) {
  const { category, form, fields } = panel;
  form.reset();
  panel.touched = false;

  const now = new Date();
  panel.defaultDate = dateText(now);
  fields.date.value = panel.defaultDate;
  panel.autoTime = true;
  applyAutoTime(panel, now);

  if (category === 'test') {
    Object.keys(ELEMENTS).forEach((element) => {
      // 讀值留空，只用淡色字提示缸水上次的數值，避免沒輸入就把舊數字存進去
      const last = latestTest(records, element, 'tank');
      fields[element].placeholder = last ? `上次 ${last[element]}` : '';
      fillKit(fields, element);
    });
  } else {
    const last = latestDose(records, category);
    fields.additive.value = last?.additive || ADDITIVES[category].name;
    fields.dose_ml.placeholder = last ? `上次 ${last.dose_ml}` : '';
  }
  updatePanel(panel);
}

// 試劑的品牌與效期：沿用上一次測這個元素時填的，換新的一盒時再改
function fillKit(fields, element) {
  const last = latestTest(records, element);
  fields[`${element}_reagent`].value = last ? last[`${element}_reagent`] : DEFAULT_REAGENT;
  fields[`${element}_expiry`].value = last ? last[`${element}_expiry`] : '';
}

// 回到「新增」的樣子，並收起「更多欄位」
function resetPanel(panel) {
  fillDefaults(panel);
  panel.submitButton.textContent = '儲存';
  panel.cancelButton.hidden = true;
  setMoreFields(panel, false);
}

// 依照目前填的內容，更新欄位的停用狀態、估算與「更多欄位」按鈕上的文字
function updatePanel(panel) {
  const { category, fields } = panel;
  panel.clearTimeButton.hidden = fields.time.value === ''; // 時間有值才顯示「清除」

  if (category === 'test') {
    // 新海水沒有換水前後的分別：固定選「無」，不能改
    const isFresh = fields.sample.value === 'new_saltwater';
    fields.water_change_timing.forEach((radio) => {
      if (isFresh) {
        // 「無」的值是空字串，寫成 fields.water_change_timing.value = '' 瀏覽器會忽略，要直接設定 checked
        radio.checked = radio.value === '';
      }
      radio.disabled = isFresh;
    });
  } else {
    renderEstimate(panel);
  }
  renderMoreSummary(panel);
}

// 輸入框下方的估算。只適用設定檔裡的那個產品，換成別的產品就不顯示
function renderEstimate({ category, fields, estimate }) {
  const additive = fields.additive.value.trim();
  estimate.hidden = additive !== ADDITIVES[category].name;
  if (estimate.hidden) {
    return;
  }
  const ml = Number(fields.dose_ml.value);
  const result = estimateDose({
    element: category,
    ml: ml > 0 ? ml : null,
    othersMl: doseTotal(records, category, fields.date.value, additive, editing?.id),
    isToday: fields.date.value === dateText(new Date()),
  });
  if (estimate.textContent !== result.text) {
    estimate.textContent = result.text; // 文字沒變就不重寫，不然螢幕閱讀器每 15 秒會重唸一次
  }
  estimate.classList.toggle('over', result.over);
}

// 手機上展開或收起「更多欄位」
function setMoreFields(panel, open) {
  panel.moreFields.classList.toggle('collapsed', !open);
  panel.moreToggle.setAttribute('aria-expanded', String(open)); // 告訴螢幕閱讀器目前是展開還是收起
  renderMoreSummary(panel);
}

// 「更多欄位」按鈕上的文字：列出會一起存入的內容，讓人不用展開也知道存了什麼
function renderMoreSummary({ category, fields, moreToggle }) {
  const parts = [];
  if (fields.date.value) {
    parts.push(formatDateWithWeekday(fields.date.value) + (fields.time.value ? ` ${fields.time.value}` : ''));
  }
  if (category === 'test') {
    parts.push(...kitSummary(fields));
  }
  const expanded = moreToggle.getAttribute('aria-expanded') === 'true';
  moreToggle.querySelector('.more-summary').textContent = parts.join(' · ');
  moreToggle.querySelector('.more-label').textContent = expanded ? '收起' : '更多欄位';
}

// 試劑的摘要，例如 ['Salifert', '效期未填']。只看有填讀值的那一項；都還沒填時兩盒都看
function kitSummary(fields) {
  const elements = Object.keys(ELEMENTS);
  const filled = elements.filter((element) => fields[element].value !== '');
  const used = filled.length > 0 ? filled : elements;
  const brands = new Set(used.map((element) => fields[`${element}_reagent`].value.trim()).filter(Boolean));
  const missingExpiry = used.some((element) => fields[`${element}_expiry`].value === '');
  return [[...brands].join('／'), missingExpiry ? '效期未填' : ''].filter(Boolean);
}

// 表單欄位有變動（打字、選擇）時：
// 使用者自己改了時間（包括清空），之後就不再自動帶入；日期改了，自動帶入的時間跟著調整
function handleFormInput(panel, event) {
  panel.touched = true;
  if (event.target === panel.fields.time) {
    panel.autoTime = false;
  } else if (event.target === panel.fields.date) {
    applyAutoTime(panel, new Date());
  }
  updatePanel(panel);
}

// 「清除」時間：存成沒有時間的紀錄
function clearTime(panel) {
  const hadFocus = document.activeElement === panel.clearTimeButton;
  panel.fields.time.value = '';
  panel.autoTime = false;
  panel.touched = true;
  updatePanel(panel); // 時間空了，「清除」按鈕會隱藏
  if (hadFocus) {
    panel.fields.time.focus(); // 用鍵盤操作時，焦點不要因為按鈕隱藏而消失
  }
}


// ===== 新增、編輯、刪除 =====

// 進入「編輯」模式：把這筆紀錄的內容填進對應的表單
function startEdit(record) {
  if (editing !== null) {
    leaveEdit(); // 原本在編輯別筆：放棄那一筆的修改
  }
  const category = categoryOf(record);
  const panel = panelOf(category);
  const { fields } = panel;
  editing = { id: record.id, category };

  panel.form.reset();
  fields.date.value = record.date;
  fields.time.value = record.time;
  fields.note.value = record.note;
  if (category === 'test') {
    fields.sample.value = record.sample;
    fields.water_change_timing.value = record.water_change_timing;
    Object.keys(ELEMENTS).forEach((element) => {
      fields[element].value = record[element] ?? '';
      if (record[element] === null) {
        fillKit(fields, element); // 這次沒測的那一項：先帶入上次的試劑，要補填讀值時比較方便
      } else {
        fields[`${element}_reagent`].value = record[`${element}_reagent`];
        fields[`${element}_expiry`].value = record[`${element}_expiry`];
      }
    });
  } else {
    fields.additive.value = record.additive;
    fields.dose_ml.value = record.dose_ml;
  }

  formTitle.textContent = `編輯${CATEGORY_LABELS[category]}（${describeWhen(record)}）`;
  panel.submitButton.textContent = '儲存修改';
  panel.cancelButton.hidden = false;
  showMessage(panel.message, '');
  updatePanel(panel);
  setMoreFields(panel, true); // 編輯時所有欄位都要看得到
  showPanel(category);
  renderList();               // 重畫表格，標示正在編輯的那一列

  if (mobileLayout.matches) {
    // 手機：表單在「記錄」分頁。記下原本的分頁，編輯完再回去
    if (root.dataset.cmCurrent !== 'record') {
      returnTab = root.dataset.cmCurrent;
    }
    setTab('record');
  } else {
    panel.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    firstField(panel).focus({ preventScroll: true });
  }
}

// 結束編輯，回到「新增」模式；手機上回到原本的分頁
function leaveEdit() {
  const panel = panelOf(editing.category);
  editing = null;
  formTitle.textContent = '新增紀錄';
  resetPanel(panel);
  showPanel(panel.category);
  renderList();
  if (returnTab !== null) {
    setTab(returnTab);
    returnTab = null;
  }
}

function firstField({ category, fields }) {
  return category === 'test' ? fields.ca : fields.dose_ml;
}

// 檢查表單內容。有問題時回傳 { field, message }，沒問題回傳 null
function validatePanel({ category, fields }) {
  if (category === 'test') {
    for (const [element, { name, min, max }] of Object.entries(ELEMENTS)) {
      const field = fields[element];
      // badInput：輸入了不是數字的內容。這時 value 會是空字串，要另外判斷
      if (field.validity.badInput || (field.value !== '' && (Number(field.value) < min || Number(field.value) > max))) {
        return { field, message: `${name}請輸入 ${min} 到 ${max} 之間的數值（ppm）。` };
      }
    }
    if (fields.ca.value === '' && fields.mg.value === '') {
      return { field: fields.ca, message: '鈣和鎂至少要填一項。' };
    }
  } else {
    if (fields.additive.value.trim() === '') {
      return { field: fields.additive, message: `請輸入${ELEMENTS[category].name}添加物的名稱。` };
    }
    const ml = Number(fields.dose_ml.value);
    if (fields.dose_ml.value === '' || ml <= 0 || ml > MAX_DOSE_ML) {
      return { field: fields.dose_ml, message: `原液用量請輸入大於 0、不超過 ${MAX_DOSE_ML} 的數值（mL）。` };
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date.value)) {
    return { field: fields.date, message: '請選擇日期。' };
  }
  if (fields.date.value > dateText(new Date())) {
    return { field: fields.date, message: '日期不能是未來的日期。' };
  }

  if (category === 'test') {
    for (const [element, { name }] of Object.entries(ELEMENTS)) {
      const field = fields[`${element}_expiry`];
      const isValid = !field.validity.badInput && /^(\d{4}-(0[1-9]|1[0-2]))?$/.test(field.value.trim());
      if (fields[element].value !== '' && !isValid) {
        return { field, message: `${name}試劑的效期請填年和月，例如 2027-05。` };
      }
    }
  }
  return null;
}

// 把表單欄位的內容組成一筆紀錄（還沒有 id）
function readPanel({ category, fields }) {
  const common = { date: fields.date.value, time: fields.time.value, note: fields.note.value.trim() };
  if (category !== 'test') {
    return normalizeRecord({
      ...common,
      kind: 'dose',
      element: category,
      additive: fields.additive.value.trim(),
      dose_ml: fields.dose_ml.value,
    });
  }
  // 沒填讀值的那一項，normalizeRecord 會把它的試劑與效期也清空
  return normalizeRecord({
    ...common,
    kind: 'test',
    ca: fields.ca.value,
    mg: fields.mg.value,
    sample: fields.sample.value,
    water_change_timing: fields.water_change_timing.value,
    ca_reagent: fields.ca_reagent.value.trim(),
    ca_expiry: fields.ca_expiry.value.trim(),
    mg_reagent: fields.mg_reagent.value.trim(),
    mg_expiry: fields.mg_expiry.value.trim(),
  });
}

function handleSubmit(panel, event) {
  // 表單預設會重新載入頁面，這裡攔下來改由 JS 處理
  event.preventDefault();

  // 自動帶入的日期與時間更新成按下儲存的這一刻（使用者自己改過的不會動）
  refreshAutoFields();

  const problem = validatePanel(panel);
  if (problem !== null) {
    showMessage(panel.message, problem.message, true);
    // 有問題的欄位如果在收起來的「更多欄位」裡，先展開才看得到
    if (panel.moreFields.contains(problem.field)) {
      setMoreFields(panel, true);
    }
    problem.field.focus();
    return;
  }

  const record = readPanel(panel);
  const current = isEditing(panel) ? records.find((item) => item.id === editing.id) : null;

  if (current && isSameContent(current, record)) {
    leaveEdit();
    showMessage(panel.message, '內容沒有變更。');
    return;
  }
  if (records.some((item) => item.id !== current?.id && isSameContent(item, record))) {
    showMessage(panel.message, '已經有一筆內容完全相同的紀錄。如果真的是另外一次，請修改時間或備註。', true);
    return;
  }

  // 編輯沿用原本的 id，新增則產生新的 id
  upsertRecord(changes, { ...record, id: current ? current.id : createId() });
  if (current) {
    leaveEdit();
  } else {
    panel.touched = false; // 這一筆已經存好：重畫時會把表單清空，帶入新的預設值
    setMoreFields(panel, false);
  }
  const saved = commitChanges();
  if (mobileLayout.matches) {
    document.activeElement?.blur(); // 手機：收起螢幕鍵盤，才看得到上方更新後的數字
  } else if (!current) {
    firstField(panel).focus();
  }

  if (!saved) {
    showMessage(panel.message, '已套用，但瀏覽器無法儲存，重新整理後會消失，請立即同步或匯出 JSON。', true);
  } else {
    const reminder = getToken() !== '' && !autoSyncEnabled() ? '記得按「立即同步」。' : '';
    showMessage(panel.message, `${current ? '已修改' : '已新增'} ${describeWhen(record)} 的${describeRecord(record)}。${reminder}`);
  }
  autoSync();
}

function handleDelete(record) {
  if (!confirm(`確定要刪除 ${describeWhen(record)} 的${describeRecord(record)}嗎？`)) {
    return;
  }
  // 資料檔裡有這一筆，就要記下「這個 id 要刪除」；還沒儲存過的新紀錄，直接拿掉即可。
  // 手上的資料檔不是最新版本，或同步正在進行時，無法確定它是不是已經寫入，一律記下來比較保險
  const inBase = base.some((item) => item.id === record.id);
  deleteRecord(changes, record.id, inBase || !baseIsLatest || syncing);
  commitChanges();
  autoSync();
}

function handleDiscard() {
  if (syncing) {
    showMessage(syncMessage, '同步中，請稍候再操作。', true);
    return;
  }
  if (!confirm(`確定要捨棄 ${countChanges(changes)} 項尚未儲存的變更嗎？畫面會回到資料檔裡的內容。`)) {
    return;
  }
  changes = emptyChanges();
  commitChanges();
  showMessage(syncMessage, '已捨棄所有未儲存的變更。');
}


// ===== 載入資料 =====

// 換上剛讀到的資料檔。from：來源，'file' 或 'github'；token：讀取時用的權杖
function setBase(newRecords, from, token) {
  base = prepareRecords(newRecords);
  source = from;
  loadedToken = token;
  loadError = '';
}

// 讀取並換上 GitHub 上最新的資料檔，同時在這台裝置存一份備份。
// 回傳 sha（這個版本的識別碼，寫入時要帶回去）
async function readRemote(token) {
  const remote = await fetchRemoteRecords(token);
  setBase(remote.records, 'github', token);
  baseIsLatest = true;
  lastRemoteRead = Date.now();
  saveBaseSnapshot(base);
  return remote.sha;
}

// 有設定權杖時，優先讀 GitHub 上的最新版本；讀不到就用這台裝置上次同步的備份；
// 沒有權杖或沒有備份，就讀網站上的資料檔
async function loadData() {
  const token = getToken();
  let warning = '';

  loading = true;
  if (loadedToken === null) {
    showStatus('載入中…');
  }
  try {
    if (token === '') {
      clearBaseSnapshot(); // 權杖已移除，備份也不留在這台裝置
      setBase(await loadRecords(), 'file', token);
      baseIsLatest = true;
    } else {
      try {
        await readRemote(token);
      } catch (error) {
        baseIsLatest = false; // 以下讀到的都可能比 GitHub 上的舊，不能拿來判斷哪些變更已經寫入
        const snapshot = loadBaseSnapshot();
        if (snapshot !== null) {
          setBase(snapshot.records, 'github', token);
          warning = `讀不到 GitHub 上的最新資料（${error.message}）目前顯示的是這台裝置上次同步的資料。新的變更會先保留，連線恢復後再同步。`;
        } else {
          setBase(await loadRecords(), 'file', token);
          warning = `無法從 GitHub 讀取最新資料（${error.message}）目前顯示的是網站上的資料檔，可能不是最新的。`;
        }
      }
    }
  } catch (error) {
    // 連網站上的檔案都讀不到：維持目前的畫面並顯示原因。這台裝置上還沒送出的變更仍然看得到
    console.error(error);
    const reason = error instanceof TypeError ? '無法連線，請檢查網路。' : error.message; // fetch 連不上時是 TypeError
    loadError = `資料載入失敗：${reason}`;
  }
  loading = false;

  // 上次的變更如果已經寫進資料檔，就從暫存移除
  if (baseIsLatest && cleanChanges(base, changes)) {
    saveChanges(changes);
  }
  refresh();
  showMessage(syncMessage, warning, warning !== '');
  runQueuedSync(); // 讀取期間有人要求同步（例如資料還沒載完就按了儲存）
}

// 打開鈣鎂、回到這個頁面，或恢復連線時：需要的話重新讀取資料檔，再把還沒同步的變更送出去
async function refreshData() {
  if (loading || syncing) {
    return;
  }
  // 要重新讀取的情況：還沒讀到過；在 KH 分頁設定或移除了權杖，資料的來源不同；
  // 或是距離上次讀取有一段時間，資料可能已經在其他裝置更新過
  const token = getToken();
  const isRecent = token === '' || (baseIsLatest && Date.now() - lastRemoteRead < REFRESH_AFTER_MS);
  if (loadedToken !== token || !isRecent) {
    await loadData();
  }
  autoSync();
}


// ===== GitHub 同步 =====

// KH「設定」裡「自動同步」的開關，預設開啟
function autoSyncEnabled() {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) !== '0';
  } catch (error) {
    return true;
  }
}

// 有設定權杖、開啟自動同步，而且有還沒儲存的變更時，自動同步到 GitHub。
// 剛才讀不到 GitHub 的話先不同步：一定會失敗，還會把「目前顯示的是備份」的提醒蓋掉
function autoSync() {
  if (getToken() !== '' && autoSyncEnabled() && countChanges(changes) > 0 && (baseIsLatest || loading)) {
    handleSync();
  }
}

// 把尚未儲存的變更提交到 GitHub
async function handleSync() {
  const token = getToken();
  if (token === '') {
    return;
  }
  // 正在讀取資料檔或已經在同步：先記下來，等目前的工作完成後再同步。
  // 兩件事同時進行的話，較晚回來的舊資料可能蓋掉剛同步好的內容
  if (loading || syncing) {
    syncQueued = true;
    return;
  }

  syncing = true;
  renderSaveArea();
  showMessage(syncMessage, '同步中…');
  const clock = () => new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });

  try {
    // 最多試 3 次：讀取之後、寫入之前，如果剛好有別的寫入（409），就重新讀取再套用一次
    for (let attempt = 1; ; attempt++) {
      const sha = await readRemote(token);
      const merged = applyChanges(base, changes).records;
      const text = toJsonText(merged);

      try {
        // 內容跟 GitHub 上的一樣時（例如另一台裝置已經同步過），不需要再提交
        if (text !== toJsonText(base)) {
          const message = `更新鈣鎂紀錄（${describeChanges(base, changes)}）`;
          await pushRemoteRecords(token, text, sha, message);
        }
      } catch (error) {
        if (error.status === 409 && attempt < 3) {
          // 同一個分支不能同時寫入兩個檔案，常見的情況是 KH 剛好也在同步。等一下再試，讓 KH 先完成
          await new Promise((resolve) => {
            setTimeout(resolve, 800 * attempt);
          });
          continue;
        }
        throw error;
      }

      base = merged;
      saveBaseSnapshot(base);
      break;
    }

    // 已經寫進資料檔的變更從暫存移除；同步期間新做的變更會留著，等下一次同步
    cleanChanges(base, changes);
    saveChanges(changes);
    showMessage(syncMessage, `已同步到 GitHub（${clock()}）。`);
  } catch (error) {
    // 連線中斷或伺服器錯誤時，不確定最後一次寫入有沒有成功。
    // 重新讀一次 GitHub 上的內容來確認，以實際的內容為準
    let confirmed = false;
    if (error.status === 0 || error.status >= 500) {
      try {
        await readRemote(token);
        cleanChanges(base, changes);
        saveChanges(changes);
        confirmed = countChanges(changes) === 0;
      } catch (retryError) {
        baseIsLatest = false; // 連讀都讀不到：手上的資料檔可能已經不是最新的
      }
    }
    if (confirmed) {
      showMessage(syncMessage, `已同步到 GitHub（${clock()}）。寫入時連線曾中斷，已重新確認內容正確。`);
    } else {
      // 連不上的話，恢復連線時會自動再試；其他原因（例如權杖過期）要處理完再同步
      const retry = error.status === 0 && autoSyncEnabled() ? '，連線恢復後會再試一次' : '';
      showMessage(syncMessage, `同步失敗：${error.message}變更仍保留在這個瀏覽器${retry}。`, true);
    }
  } finally {
    syncing = false;
    refresh();
    runQueuedSync();
  }
}

// 剛才因為忙碌而延後的同步，現在補做
function runQueuedSync() {
  if (syncQueued) {
    syncQueued = false;
    if (countChanges(changes) > 0) {
      handleSync();
    }
  }
}

// 回到這個頁面，或恢復連線時。鈣鎂沒有打開、也沒有等著送出的變更時，什麼都不用做
function handleResume() {
  if (isOpen()) {
    refreshAutoFields();
  }
  if (isOpen() || countChanges(changes) > 0) {
    refreshData();
  }
}

// 權杖在 KH 分頁的「設定」裡設定：切回 KH，再按下 KH 原本就有的那顆「設定 GitHub 同步」按鈕
function openSettings() {
  showModule('kh');
  document.querySelector('#setup-button').click();
}


// ===== 啟動 =====

function init() {
  changes = loadChanges();

  moduleButtons.forEach((button) => {
    button.addEventListener('click', () => showModule(button.dataset.module));
  });
  tabButtons.forEach((button) => {
    button.addEventListener('click', () => setTab(button.dataset.cmTab));
  });

  panels.forEach((panel) => {
    panel.form.addEventListener('submit', (event) => handleSubmit(panel, event));
    panel.form.addEventListener('focusin', refreshAutoFields);
    // 有些瀏覽器的日期、時間選擇器只送出 change，所以兩種事件都要處理
    panel.form.addEventListener('input', (event) => handleFormInput(panel, event));
    panel.form.addEventListener('change', (event) => handleFormInput(panel, event));
    panel.clearTimeButton.addEventListener('click', () => clearTime(panel));
    panel.moreToggle.addEventListener('click', () => {
      setMoreFields(panel, panel.moreToggle.getAttribute('aria-expanded') !== 'true');
    });
    panel.cancelButton.addEventListener('click', () => {
      leaveEdit();
      showMessage(panel.message, '已取消編輯。');
    });
    resetPanel(panel);
  });
  setInterval(tickAutoFields, 15 * 1000); // 自動帶入的時間每 15 秒檢查一次

  // 選擇要新增的種類時，下方的「所有紀錄」跟著切換；反過來不會，避免只是看紀錄卻換掉表單
  formCategoryButtons.forEach((button) => {
    button.addEventListener('click', () => {
      showPanel(button.dataset.cmCategory);
      setListCategory(button.dataset.cmCategory);
    });
  });
  listCategoryButtons.forEach((button) => {
    button.addEventListener('click', () => setListCategory(button.dataset.cmCategory));
  });
  showAllButton.addEventListener('click', () => {
    showAllRows = true;
    renderList();
  });

  syncButton.addEventListener('click', handleSync);
  setupButton.addEventListener('click', openSettings);
  discardButton.addEventListener('click', handleDiscard);
  const exportJson = () => downloadText('ca-mg-records.json', toJsonText(records));
  exportInlineButton.addEventListener('click', exportJson);
  $('#cm-export-json').addEventListener('click', exportJson);
  $('#cm-export-csv').addEventListener('click', () => {
    downloadText('ca-mg-records.csv', toCsvText(records), 'text/csv');
  });

  // 回到這個頁面（例如手機重新打開 App）或恢復連線
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      handleResume();
    }
  });
  window.addEventListener('online', handleResume);

  // 同一個瀏覽器的另一個分頁改了暫存的變更或權杖時，這個分頁跟著更新，避免互相覆蓋
  window.addEventListener('storage', (event) => {
    if (event.key === CHANGES_KEY && !syncing) {
      changes = loadChanges();
      lastRemoteRead = 0; // 另一個分頁可能已經同步過，回到這個分頁時要重新讀取
      if (loadedToken !== null) {
        refresh();
      }
    }
    if (event.key === TOKEN_KEY) {
      renderSaveArea();
    }
  });

  renderSummary(root, [], '載入中…'); // 先用「—」占好位置，資料讀到時畫面才不會跳動
  setTab('record');
  showPanel('test');
  setPressed(listCategoryButtons, 'cmCategory', listCategory);

  // 上次離線時留下、還沒送出的變更：等 KH 載入完再送，不影響 KH 的啟動
  if (countChanges(changes) > 0) {
    setTimeout(handleResume, LEFTOVER_DELAY_MS);
  }
}

init();
