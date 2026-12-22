// 鈣鎂分頁的畫面：建立版面，以及把資料變成摘要、最近的紀錄、表格與補充量的估算
// 這個檔案只負責「顯示」，不會修改資料

import { formatShortDate, formatDateWithWeekday } from '../data.js';
import { TANK_LITERS } from '../config.js';
import { ADDITIVES, ELEMENTS, MAX_DOSE_ML, maxMlPerDay, risePerMl } from './config.js';
import {
  CATEGORY_LABELS, SAMPLE_LABELS, TIMING_LABELS, categoryOf, latestDose, latestTest,
} from './store.js';
import { createKey } from './chart.js';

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
// 之後填入的資料（備註、產品名稱等）則一律用 textContent

const TAB_ICONS = {
  record: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  trend: '<path d="M4 16l5-5 4 3 7-8"/><path d="M4 20h16"/>',
  history: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
};

// 「測量／補鈣／補鎂」的按鈕
function categoryButtons(id, label) {
  const buttons = Object.entries(CATEGORY_LABELS)
    .map(([category, text]) => `<button type="button" data-cm-category="${category}">${text}</button>`);
  return `<div id="${id}" class="range-buttons" role="group" aria-label="${label}">${buttons.join('')}</div>`;
}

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

// 每張表單都有的部分：「更多欄位」裡的日期、時間、備註，以及儲存按鈕。
// extra：放在時間與備註之間的其他欄位
function commonFields(category, extra, notePlaceholder) {
  return `
    <!-- 手機才顯示：顯示會一起存入的日期、時間等，按下去展開或收起其他欄位 -->
    <button type="button" class="more-toggle" aria-expanded="false">
      <span class="more-summary"></span><span class="more-label">更多欄位</span>
    </button>
    <div class="cm-more collapsed">
      <label>日期<input type="date" name="date"></label>
      <div class="time-field">
        <div class="field-head">
          <label for="cm-${category}-time">時間</label>
          <button type="button" class="small" data-cm-clear-time aria-label="清除時間" hidden>清除</button>
        </div>
        <input type="time" id="cm-${category}-time" name="time">
      </div>
      ${extra}
      <label class="cm-wide">備註<input type="text" name="note" maxlength="100" placeholder="${notePlaceholder}"></label>
    </div>
    <div class="form-actions">
      <button type="submit" class="primary">儲存</button>
      <button type="button" data-cm-cancel hidden>取消</button>
      <span class="message" role="status"></span>
    </div>`;
}

function testForm() {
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
    <form class="cm-form" data-cm-form="test" novalidate>
      ${values.join('')}
      ${radioGroup('樣本', 'sample', Object.entries(SAMPLE_LABELS))}
      ${radioGroup('換水', 'water_change_timing', [['', '無'], ...Object.entries(TIMING_LABELS)])}
      ${commonFields('test', kits.join(''), '例如：重測、換新的一盒試劑')}
    </form>`;
}

function doseForm(element) {
  return `
    <form class="cm-form" data-cm-form="${element}" novalidate hidden>
      <label class="cm-wide">${ELEMENTS[element].name}添加物<input type="text" name="additive" maxlength="40"></label>
      <label class="cm-wide cm-big">原液用量 (mL)
        <input type="number" name="dose_ml" min="0" max="${MAX_DOSE_ML}" step="0.1" inputmode="decimal">
      </label>
      <p class="cm-estimate" aria-live="polite" hidden></p>
      ${commonFields(element, '', '例如：分兩次加')}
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
      <div class="card-head">
        <h2 id="cm-form-title">新增紀錄</h2>
        ${categoryButtons('cm-form-categories', '要新增的紀錄種類')}
      </div>
      ${testForm()}
      ${ELEMENT_KEYS.map(doseForm).join('')}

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
      <div class="card-head">
        <h2>所有紀錄</h2>
        ${categoryButtons('cm-list-categories', '要查看的紀錄種類')}
      </div>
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

// 例如「測量（鈣 410、鎂 1290）」、「補鈣（2 mL）」
export function describeRecord(record) {
  const category = categoryOf(record);
  if (category !== 'test') {
    return `${CATEGORY_LABELS[category]}（${record.dose_ml} mL）`;
  }
  const values = ELEMENT_KEYS
    .filter((element) => record[element] !== null)
    .map((element) => `${ELEMENTS[element].name} ${record[element]}`);
  return `${CATEGORY_LABELS.test}（${values.join('、')}）`;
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

// emptyText：還沒有數值的小卡片要顯示的文字
export function renderSummary(root, records, emptyText = '還沒有紀錄') {
  const items = ELEMENT_KEYS.map((element) => ({
    name: ELEMENTS[element].name,
    tank: latestTest(records, element, 'tank'),
    fresh: latestTest(records, element, 'new_saltwater'),
    dose: latestDose(records, element),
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
  stats.append(
    ...items.map(({ fresh, element }) => pair('新海水', String(fresh?.[element] ?? '—'))),
    ...items.map(({ dose, element }) => (
      pair(`上次${CATEGORY_LABELS[element]}`, dose ? `${formatShortDate(dose.date)} · ${dose.dose_ml} mL` : '—')
    )),
  );
  root.querySelector('#cm-hero').replaceChildren(el('div', 'hero-label', '最新缸水'), values, stats);

  // 電腦：一排小卡片
  const tile = (label, value, unit, sub) => {
    const card = el('div', 'tile');
    const valueEl = el('div', 'tile-value', value);
    if (unit) {
      valueEl.append(el('span', 'tile-unit', unit));
    }
    card.append(el('div', 'tile-label', label), valueEl, el('div', 'tile-sub', sub));
    return card;
  };
  const testTile = (label, record, element) => (record
    ? tile(label, String(record[element]), 'ppm', [formatShortDate(record.date), TIMING_LABELS[record.water_change_timing]].filter(Boolean).join('，'))
    : tile(label, '—', '', emptyText));
  root.querySelector('#cm-tiles').replaceChildren(
    ...items.map(({ name, tank, element }) => testTile(`最新${name}（缸水）`, tank, element)),
    ...items.map(({ name, fresh, element }) => testTile(`新海水${name}`, fresh, element)),
    ...items.map(({ dose, element }) => (dose
      ? tile(`上次${CATEGORY_LABELS[element]}`, String(dose.dose_ml), 'mL', formatShortDate(dose.date))
      : tile(`上次${CATEGORY_LABELS[element]}`, '—', '', emptyText))),
  );
}


// ===== 手機「記錄」分頁下方的最近幾筆紀錄 =====

// 缸水或新海水的標示，前面的小圖示跟圖上的標記一樣
function sampleTag(record) {
  const tag = el('span', 'cm-sample');
  tag.append(createKey(record.sample), SAMPLE_LABELS[record.sample]);
  return tag;
}

export function renderRecent(container, records, kinds, limit = 5) {
  const newestFirst = records.filter((record) => categoryOf(record) !== null).reverse().slice(0, limit);
  container.hidden = newestFirst.length === 0;

  const list = el('ul', 'recent-list cm-recent-list');
  newestFirst.forEach((record) => {
    const li = el('li');
    li.append(el('span', 'recent-date', formatDateWithWeekday(record.date)));
    if (record.kind === 'test') {
      ELEMENT_KEYS.filter((element) => record[element] !== null).forEach((element) => {
        li.append(el('strong', '', `${ELEMENTS[element].name} ${record[element]}`));
      });
    } else {
      li.append(el('strong', '', `${CATEGORY_LABELS[record.element]} ${record.dose_ml} mL`));
    }

    // 右邊：水樣，以及還沒存進專案的提示
    const side = el('span', 'cm-recent-side');
    if (record.kind === 'test') {
      side.append(sampleTag(record));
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

// 數值的儲存格：放在有底色的小標籤裡。name 是手機版面用的：窄螢幕沒有表頭，改在數值前面顯示名稱
function valueCell(name, text) {
  const td = el('td', 'cm-cell-value');
  if (text !== null) {
    const value = el('span', 'cm-value', String(text));
    value.dataset.name = name;
    td.append(value);
  }
  return td;
}

const TABLE_HEADERS = {
  test: ['日期', ...ELEMENT_KEYS.map((element) => `${ELEMENTS[element].name} (ppm)`), '樣本', '換水', '試劑與效期', '備註', '操作'],
  dose: ['日期', '原液用量', '添加物', '備註', '操作'],
};

// records：這一類的所有紀錄（由舊到新）；kinds：每個 id 的狀態；editingId：正在編輯的那一筆
// limit：最多顯示幾筆，0 代表全部；onEdit、onDelete：按下按鈕時要呼叫的函式
export function renderTable(container, records, { category, kinds, editingId, limit, onEdit, onDelete }) {
  if (records.length === 0) {
    container.replaceChildren(el('p', 'cm-empty', `還沒有${CATEGORY_LABELS[category]}紀錄。`));
    return;
  }

  const headRow = el('tr');
  TABLE_HEADERS[category === 'test' ? 'test' : 'dose'].forEach((text) => {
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
    tr.append(el('td', 'cm-cell-date', [record.date, record.time].filter(Boolean).join(' ')));

    if (category === 'test') {
      ELEMENT_KEYS.forEach((element) => tr.append(valueCell(ELEMENTS[element].name, record[element])));
      const sample = el('td');
      sample.append(sampleTag(record));
      tr.append(
        sample,
        el('td', '', TIMING_LABELS[record.water_change_timing]),
        el('td', 'cm-cell-kit', describeKits(record) || undefined),
      );
    } else {
      tr.append(
        valueCell(CATEGORY_LABELS[category], `${record.dose_ml} mL`),
        el('td', 'cm-cell-additive', record.additive || undefined),
      );
    }

    // 備註欄：還沒存進專案的，先顯示狀態
    const note = el('td', 'cm-cell-note');
    const state = { added: '新增，尚未儲存', modified: '已修改，尚未儲存' }[kinds.get(record.id)];
    if (state) {
      note.append(el('span', 'cm-state', state));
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


// ===== 補充量的估算 =====

const formatRise = (value) => (value < 1 ? value.toFixed(2) : value.toFixed(1));

// 依瓶身標示估算會上升多少 ppm。
// ml：這次的用量，還沒填是 null；othersMl：同一天其他紀錄的合計；isToday：日期是不是今天
// 回傳 { text, over }，over 為 true 代表當天合計超過瓶身標示的每日上限
export function estimateDose({ element, ml, othersMl, isToday }) {
  const perMl = risePerMl(element);
  const { dailyLimit } = ADDITIVES[element];
  const name = ELEMENTS[element].name;
  // 數字和單位之間用不斷行空白（\u00A0），避免被拆成兩行
  const ppm = (value) => `${value}\u00A0ppm`;
  const limit = `瓶身標示一天最多 ${ppm(dailyLimit)}，約\u00A0${maxMlPerDay(element)}\u00A0mL`;
  const dayName = isToday ? '今天' : '當天';

  const total = (ml ?? 0) + othersMl;
  // 多留 0.05 ppm：顯示到小數一位時跟上限一樣的，不算超過
  const over = total * perMl > dailyLimit + 0.05;

  const parts = [];
  if (ml !== null) {
    parts.push(`約上升 ${ppm(formatRise(ml * perMl))}`);
  }
  if (othersMl > 0) {
    parts.push(ml === null
      ? `${dayName}已補 ${othersMl}\u00A0mL，約上升 ${ppm(formatRise(total * perMl))}`
      : `${dayName}合計約 ${ppm(formatRise(total * perMl))}`);
  }
  if (parts.length === 0) {
    parts.push(`這缸 ${TANK_LITERS} 公升，每 1\u00A0mL 約讓${name}上升 ${ppm(formatRise(perMl))}`);
  }

  if (!over) {
    return { text: `${parts.join('，')}；${limit}。`, over };
  }
  const advice = isToday && ml !== null ? '，建議分幾天加' : '';
  return {
    text: `${parts.join('，')}，超過瓶身標示的一天 ${ppm(dailyLimit)}（約\u00A0${maxMlPerDay(element)}\u00A0mL）${advice}。`,
    over,
  };
}
