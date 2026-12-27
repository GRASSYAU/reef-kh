// 鈣鎂分頁的畫面：建立版面，以及把資料變成摘要、最近的紀錄與表格
// 這個檔案只負責「顯示」，不會修改資料

import { TANK_LITERS } from '../config.js';
import { formatShortDate, formatDateWithWeekday } from '../data.js';
import { ELEMENTS, SPECIFIC_GRAVITY } from './config.js';
import {
  SAMPLE_LABELS, TIMING_LABELS, describeWaterChange, describeGravity, isTest, isCounted, latestTest,
} from './store.js';
import { createKey, markOf } from './chart.js';

const ELEMENT_KEYS = Object.keys(ELEMENTS); // ['ca', 'mg']

// 建立一個 HTML 元素。文字一律用 textContent 填入，不會被當成 HTML 執行
function el(name, className, text) {
  const element = document.createElement(name);
  if (className) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}


// ===== 版面 =====

// 版面寫在這裡而不是 index.html，是為了讓鈣鎂的部分集中在自己的檔案裡。
// 下面都是固定的文字，沒有使用者輸入的內容，所以用 innerHTML 是安全的；
// 之後填入的資料（備註、試劑品牌等）則一律用 textContent

const TAB_ICONS = {
  record: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  trend: '<path d="M4 16l5-5 4 3 7-8"/><path d="M4 20h16"/>',
  history: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
};

// 排成一整條的單選按鈕。第一個是預設值
function radioGroup(label, name, options) {
  const radios = options.map(([value, text], i) => `
    <label class="cm-option"><input type="radio" name="${name}" value="${value}"${i === 0 ? ' checked' : ''}><span>${text}</span></label>`);
  return `
    <div class="cm-choice" role="radiogroup" aria-label="${label}">
      <span>${label}</span>
      <div class="cm-segment">${radios.join('')}</div>
    </div>`;
}

function recordForm() {
  const gravity = SPECIFIC_GRAVITY;
  const values = ELEMENT_KEYS.map((element) => {
    const { name, min, max, step } = ELEMENTS[element];
    return `
      <label class="cm-big">${name} (ppm)
        <input type="number" name="${element}" min="${min}" max="${max}" step="${step}" inputmode="decimal">
      </label>`;
  });
  // 效期用「年月」欄位。少數瀏覽器不支援，會變成一般的文字欄位，所以附上格式說明
  const kits = ELEMENT_KEYS.map((element) => `
      <label>${ELEMENTS[element].name}試劑品牌<input type="text" name="${element}_reagent" maxlength="30"></label>
      <label>${ELEMENTS[element].name}試劑效期<input type="month" name="${element}_expiry" placeholder="例如 2027-05"></label>`);

  return `
    <form id="cm-form" class="cm-form" novalidate>
      ${values.join('')}
      ${radioGroup('樣本', 'sample', Object.entries(SAMPLE_LABELS))}
      ${radioGroup('換水', 'water_change_timing', [['', '無'], ...Object.entries(TIMING_LABELS)])}
      <!-- 換水量：選「換水後」才顯示。最多就是整套系統的水量 -->
      <label id="cm-water" class="cm-water" hidden>
        <span>水量</span>
        <span class="cm-liters"><input type="number" name="water_change_l" min="0.5" max="${TANK_LITERS}" step="0.5" inputmode="decimal" placeholder="例如 10"><span>L</span></span>
      </label>
      <!-- 比重：選「新海水」才顯示，可以留空 -->
      <label id="cm-gravity" class="cm-gravity" hidden>
        <span>比重</span>
        <input type="number" name="specific_gravity" min="${gravity.min}" max="${gravity.max}" step="${gravity.step}" inputmode="decimal" placeholder="例如 1.026">
      </label>

      <!-- 手機才顯示：顯示會一起存入的日期、時間等，按下去展開或收起其他欄位 -->
      <button type="button" id="cm-more-toggle" class="more-toggle" aria-expanded="false">
        <span class="more-summary"></span><span class="more-label">更多欄位</span>
      </button>
      <div id="cm-more" class="cm-more collapsed">
        <label>日期<input type="date" name="date"></label>
        <div class="time-field">
          <div class="field-head">
            <label for="cm-time">時間</label>
            <button type="button" id="cm-time-clear" class="small" aria-label="清除時間" hidden>清除</button>
          </div>
          <input type="time" id="cm-time" name="time">
        </div>
        ${kits.join('')}
        <label class="cm-wide">備註<input type="text" name="note" maxlength="100" placeholder="例如：上次測完後補鈣 2.8 mL × 3 天"></label>
        <label class="cm-wide">事件（會在圖上畫出分隔線）<input type="text" name="event" maxlength="20" placeholder="例如：用上一批海水換水"></label>
        <label class="check cm-wide"><input type="checkbox" name="exclude">異常或可疑讀值，不納入統計</label>
      </div>
      <div class="form-actions">
        <button type="submit" id="cm-submit" class="primary">儲存</button>
        <button type="button" id="cm-cancel" hidden>取消</button>
        <span id="cm-form-message" class="message" role="status"></span>
      </div>
    </form>`;
}

function chartCard(element) {
  return `
    <section class="card">
      <h2>${ELEMENTS[element].name} (ppm)</h2>
      <ul class="legend"></ul>
      <div class="chart-area" data-cm-chart="${element}">
        <div class="chart"></div>
        <div class="tooltip" hidden></div>
      </div>
    </section>`;
}

// 在 root 裡建立整個版面。資料的部分先留空，由下面的函式與 app.js 填入
export function buildLayout(root) {
  root.innerHTML = `
    <header class="cm-header">
      <h1>
        <svg class="cm-icon" viewBox="0 0 512 512" aria-hidden="true">
          <rect width="512" height="512" rx="96"/><text x="256" y="236">Ca</text><text x="256" y="420">Mg</text>
        </svg>
        珊瑚缸 鈣鎂紀錄
      </h1>
      <!-- 載入中（在標題右邊）與錯誤訊息（在標題下面），沒有內容時不顯示 -->
      <p id="cm-status" class="cm-status" role="status"></p>
    </header>

    <!-- 目前狀態：手機是一張卡片，電腦是一排小卡片 -->
    <section id="cm-hero" class="hero cm-hero" data-cm-view="record" aria-label="目前狀態"></section>
    <section id="cm-tiles" class="tiles cm-tiles" aria-label="目前狀態"></section>

    <section class="card" data-cm-view="record">
      <h2 id="cm-form-title">新增紀錄</h2>
      ${recordForm()}

      <!-- 儲存狀態：還有幾項變更沒存進專案，以及相關的按鈕 -->
      <div class="save-area">
        <p id="cm-save-info">載入中…</p>
        <div class="button-row">
          <button type="button" id="cm-sync" class="primary" hidden>立即同步</button>
          <button type="button" id="cm-export-inline" hidden>匯出 JSON</button>
          <button type="button" id="cm-setup" hidden>設定 GitHub 同步</button>
          <button type="button" id="cm-discard" hidden>捨棄未儲存的變更</button>
        </div>
        <p id="cm-sync-message" class="message" role="status"></p>
      </div>
    </section>

    <section id="cm-recent" class="card recent" data-cm-view="record" aria-label="最近的紀錄"></section>

    <div class="cm-charts" data-cm-view="trend">${ELEMENT_KEYS.map(chartCard).join('')}</div>

    <section class="card" data-cm-view="history">
      <h2>所有紀錄</h2>
      <div id="cm-list" class="table-wrap"></div>
      <div class="button-row cm-list-actions">
        <button type="button" id="cm-show-all" hidden></button>
        <button type="button" id="cm-export-json">匯出 JSON</button>
        <button type="button" id="cm-export-csv">匯出 CSV</button>
      </div>
    </section>

    <!-- 手機才顯示的底部分頁列 -->
    <nav class="tab-bar" aria-label="鈣鎂的分頁">
      ${[['record', '記錄'], ['trend', '趨勢'], ['history', '歷史']].map(([tab, text]) => `
        <button type="button" data-cm-tab="${tab}"><svg viewBox="0 0 24 24" aria-hidden="true">${TAB_ICONS[tab]}</svg>${text}</button>`).join('')}
    </nav>`;
}


// ===== 紀錄的文字說明 =====

// 例如「測量（鈣 410、鎂 1290）」
export function describeRecord(record) {
  const values = ELEMENT_KEYS
    .filter((element) => record[element] !== null)
    .map((element) => `${ELEMENTS[element].name} ${record[element]}`);
  return `測量（${values.join('、')}）`;
}

// 日期與時間，例如「12/19 14:10」
export function describeWhen(record) {
  return formatShortDate(record.date) + (record.time ? ` ${record.time}` : '');
}

// 試劑與效期。兩盒同品牌時品牌只寫一次，例如「Salifert · 效期 鈣 2027-05、鎂 2027-08」
function describeKits(record) {
  const kits = ELEMENT_KEYS.filter((element) => record[element] !== null).map((element) => ({
    name: ELEMENTS[element].name,
    reagent: record[`${element}_reagent`],
    expiry: record[`${element}_expiry`],
  }));
  if (new Set(kits.map((kit) => kit.reagent)).size === 1) {
    const expiries = kits.filter((kit) => kit.expiry).map((kit) => `${kit.name} ${kit.expiry}`);
    return [kits[0].reagent, expiries.length > 0 ? `效期 ${expiries.join('、')}` : ''].filter(Boolean).join(' · ');
  }
  return kits
    .map((kit) => [kit.name, kit.reagent, kit.expiry ? `效期 ${kit.expiry}` : ''].filter(Boolean).join(' '))
    .join('、');
}


// ===== 目前狀態 =====

// 不納入統計的讀值不算，往前找最近一筆有採用的。emptyText：還沒有數值的小卡片要顯示的文字
export function renderSummary(root, records, emptyText = '還沒有紀錄') {
  const counted = records.filter(isCounted);
  const items = ELEMENT_KEYS.map((element) => ({
    name: ELEMENTS[element].name,
    tank: latestTest(counted, element, 'tank'),
    fresh: latestTest(counted, element, 'new_saltwater'),
    element,
  }));

  // 手機：一張卡片，左欄是鈣、右欄是鎂
  const pair = (term, text, unit) => {
    const item = el('div');
    const value = el('dd', '', text);
    if (unit) {
      value.append(el('span', '', unit));
    }
    item.append(el('dt', '', term), value);
    return item;
  };
  const values = el('dl', 'cm-hero-values');
  values.append(...items.map(({ name, tank, element }) => (
    pair(tank ? `${name} · ${formatShortDate(tank.date)}` : name, String(tank?.[element] ?? '—'), tank ? 'ppm' : '')
  )));
  const stats = el('dl', 'hero-stats');
  stats.append(...items.map(({ fresh, element }) => pair('新海水', String(fresh?.[element] ?? '—'))));
  root.querySelector('#cm-hero').replaceChildren(el('div', 'hero-label', '最新缸水'), values, stats);

  // 電腦：一排小卡片
  const tile = (label, sample, element) => {
    const record = latestTest(counted, element, sample);
    const card = el('div', 'tile');
    const value = el('div', 'tile-value', String(record?.[element] ?? '—'));
    // 有測過，只是都不納入統計時，不能說成「還沒有紀錄」
    let sub = latestTest(records, element, sample) ? '讀值都已排除' : emptyText;
    if (record) {
      value.append(el('span', 'tile-unit', 'ppm'));
      sub = [formatShortDate(record.date), TIMING_LABELS[record.water_change_timing]].filter(Boolean).join('，');
    }
    card.append(el('div', 'tile-label', label), value, el('div', 'tile-sub', sub));
    return card;
  };
  root.querySelector('#cm-tiles').replaceChildren(
    ...items.map(({ name, element }) => tile(`最新${name}（缸水）`, 'tank', element)),
    ...items.map(({ name, element }) => tile(`新海水${name}`, 'new_saltwater', element)),
  );
}


// ===== 手機「記錄」分頁下方的最近幾筆紀錄 =====

// 缸水或新海水的標示，前面的小圖示跟圖上的標記一樣
function sampleTag(record) {
  const tag = el('span', 'cm-sample');
  tag.append(createKey(markOf(record)), SAMPLE_LABELS[record.sample]);
  return tag;
}

export function renderRecent(container, records, kinds, limit = 5) {
  const newestFirst = records.filter(isTest).reverse().slice(0, limit);
  container.hidden = newestFirst.length === 0;

  const list = el('ul', 'recent-list cm-recent-list');
  newestFirst.forEach((record) => {
    const li = el('li');
    li.append(el('span', 'recent-date', formatDateWithWeekday(record.date)));
    ELEMENT_KEYS.filter((element) => record[element] !== null).forEach((element) => {
      li.append(el('strong', '', `${ELEMENTS[element].name} ${record[element]}`));
    });

    // 右邊：水樣，以及不納入統計、還沒存進專案的提示
    const side = el('span', 'cm-recent-side');
    side.append(sampleTag(record));
    if (!isCounted(record)) {
      side.append(el('span', '', '已排除'));
    }
    if (kinds.get(record.id) !== 'file') {
      side.append(el('span', '', '尚未儲存'));
    }
    li.append(side);
    list.append(li);
  });
  container.replaceChildren(el('h2', '', '最近的紀錄'), list);
}


// ===== 紀錄表格 =====

function createButton(text, label, onClick) {
  const button = el('button', 'small', text);
  button.type = 'button';
  button.setAttribute('aria-label', label); // 給螢幕閱讀器的完整說明
  button.addEventListener('click', onClick);
  return button;
}

// 讀值的儲存格：放在有底色的小標籤裡。name 是手機版面用的：窄螢幕沒有表頭，改在數值前面顯示名稱
function valueCell(name, reading) {
  const td = el('td', 'cm-cell-value');
  if (reading !== null) {
    const value = el('span', 'cm-value', String(reading));
    value.dataset.name = name;
    td.append(value);
  }
  return td;
}

const TABLE_HEADERS = [
  '日期', ...ELEMENT_KEYS.map((element) => `${ELEMENTS[element].name} (ppm)`), '樣本', '換水', '試劑與效期', '備註', '操作',
];

// records：所有測量紀錄（由舊到新）；kinds：每個 id 的狀態；editingId：正在編輯的那一筆
// limit：最多顯示幾筆，0 代表全部；onEdit、onDelete：按下按鈕時要呼叫的函式
export function renderTable(container, records, { kinds, editingId, limit, onEdit, onDelete }) {
  if (records.length === 0) {
    container.replaceChildren(el('p', 'cm-empty', '還沒有測量紀錄。'));
    return;
  }

  const headRow = el('tr');
  TABLE_HEADERS.forEach((text) => {
    const th = el('th', '', text);
    th.scope = 'col';
    headRow.append(th);
  });
  const thead = el('thead');
  thead.append(headRow);

  const tbody = el('tbody');
  const newestFirst = records.slice().reverse();
  (limit > 0 ? newestFirst.slice(0, limit) : newestFirst).forEach((record) => {
    const tr = el('tr', record.id === editingId ? 'editing' : '');
    tr.classList.toggle('not-counted', !isCounted(record));
    tr.append(el('td', 'cm-cell-date', [record.date, record.time].filter(Boolean).join(' ')));

    ELEMENT_KEYS.forEach((element) => tr.append(valueCell(ELEMENTS[element].name, record[element])));
    const sample = el('td');
    sample.append(sampleTag(record));
    if (record.specific_gravity) {
      sample.append(el('span', 'cm-gravity-note', describeGravity(record)));
    }
    tr.append(
      sample,
      el('td', 'cm-cell-water', describeWaterChange(record)),
      el('td', 'cm-cell-kit', describeKits(record) || undefined),
    );

    // 備註欄：先顯示狀態（不納入統計、還沒存進專案）與事件，再顯示備註
    const note = el('td', 'cm-cell-note');
    const states = [
      isCounted(record) ? '' : '已排除',
      { added: '新增，尚未儲存', modified: '已修改，尚未儲存' }[kinds.get(record.id)],
    ].filter(Boolean);
    if (states.length > 0) {
      note.append(el('span', 'cm-state', states.join('、')));
    }
    if (record.event) {
      note.append(el('span', 'event-tag', `事件：${record.event}`));
    }
    if (record.note) {
      note.append(record.note);
    }
    tr.append(note);

    const name = `${record.date} ${describeRecord(record)}`;
    const actions = el('td', 'cm-cell-actions');
    actions.append(
      createButton('編輯', `編輯 ${name} 的紀錄`, () => onEdit(record)),
      createButton('刪除', `刪除 ${name} 的紀錄`, () => onDelete(record)),
    );
    tr.append(actions);
    tbody.append(tr);
  });

  const table = el('table', 'cm-table');
  table.append(thead, tbody);
  container.replaceChildren(table);
}
