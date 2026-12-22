// 鈣鎂紀錄的整理、比較、暫存與匯出
//
// 做法跟 KH 的 storage.js 一樣：在網頁上做的新增、修改、刪除，同步到 GitHub 之前先放在 localStorage，
// 內容是「相對於資料檔的變更」，用 id 指出是哪一筆。
// 欄位跟 KH 不同，所以整理與比較的部分在這裡另外寫；
// 跟欄位無關的部分（產生 id、記錄一項變更、計算筆數、下載檔案）直接使用 storage.js 的。
//
// 紀錄有兩種，用 kind 分辨：
//
//   kind: 'test' 測量
//     date                'YYYY-MM-DD'
//     time                'HH:MM'，沒記就是 ''
//     ca、mg              鈣、鎂的讀值（ppm），沒測的那一項是 null
//     sample              'tank' 缸水、'new_saltwater' 新海水
//     water_change_timing 'before' 換水前、'after' 換水後，都不是就是 ''。新海水一律是 ''
//     ca_reagent、ca_expiry、mg_reagent、mg_expiry
//                         試劑的品牌與效期（'YYYY-MM'）。沒測的那一項是 ''
//     note                備註
//
//   kind: 'dose' 添加
//     date、time、note    同上
//     element             'ca' 補鈣、'mg' 補鎂
//     additive            添加物的產品名稱
//     dose_ml             原液用量（mL）

import { emptyChanges, countChanges } from '../storage.js';
import { DATA_FILE, ELEMENTS } from './config.js';

export const CHANGES_KEY = 'reef-kh:camg-pending';
const BASE_KEY = 'reef-kh:camg-base';

// 畫面上的名稱
export const CATEGORY_LABELS = { test: '測量', ca: '補鈣', mg: '補鎂' };
export const SAMPLE_LABELS = { tank: '缸水', new_saltwater: '新海水' };
export const TIMING_LABELS = { before: '換水前', after: '換水後' };


// ===== 讀取網站上的資料檔 =====

export async function loadRecords() {
  // cache: 'no-cache'：每次都向伺服器確認檔案有沒有更新
  const response = await fetch(DATA_FILE.path, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`讀取 ${DATA_FILE.path} 失敗（HTTP ${response.status}）。`);
  }
  const records = await response.json();
  if (!Array.isArray(records)) {
    throw new Error(`${DATA_FILE.path} 的內容不是紀錄陣列。`);
  }
  return records;
}


// ===== 整理與比較 =====

// 數字，或是 null。手動編輯資料檔時可能把數字寫成 "410"，一併轉成數字
function numberOrNull(value) {
  if (value === null || value === undefined || String(value).trim() === '') {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// 把一筆紀錄補齊成完整、固定順序的欄位
export function normalizeRecord(record) {
  const common = {
    id: record.id ?? '',
    kind: record.kind,
    date: record.date ?? '',
    time: record.time ?? '',
  };

  if (record.kind === 'test') {
    const ca = numberOrNull(record.ca);
    const mg = numberOrNull(record.mg);
    const sample = record.sample === 'new_saltwater' ? 'new_saltwater' : 'tank';
    return {
      ...common,
      ca,
      mg,
      sample,
      water_change_timing: sample === 'tank' ? (record.water_change_timing ?? '') : '',
      ca_reagent: ca === null ? '' : (record.ca_reagent ?? ''),
      ca_expiry: ca === null ? '' : (record.ca_expiry ?? ''),
      mg_reagent: mg === null ? '' : (record.mg_reagent ?? ''),
      mg_expiry: mg === null ? '' : (record.mg_expiry ?? ''),
      note: record.note ?? '',
    };
  }

  if (record.kind === 'dose') {
    return {
      ...common,
      element: record.element ?? '',
      additive: record.additive ?? '',
      dose_ml: numberOrNull(record.dose_ml),
      note: record.note ?? '',
    };
  }

  // 不認得的種類：原樣保留，寫回資料檔時才不會遺失
  return record;
}

// 紀錄屬於畫面上的哪一類：'test' 測量、'ca' 補鈣、'mg' 補鎂。
// 內容不完整、無法顯示的（例如手動編輯時打錯）回傳 null，不顯示但仍保留在資料檔裡
export function categoryOf(record) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(record.date) || Number.isNaN(timeOf(record))) {
    return null;
  }
  if (record.kind === 'test') {
    return record.ca !== null || record.mg !== null ? 'test' : null;
  }
  if (record.kind === 'dose') {
    return Object.hasOwn(ELEMENTS, record.element) && record.dose_ml !== null ? record.element : null;
  }
  return null;
}

// 紀錄的時間點（毫秒），用來排序與畫圖。沒記時間（或時間格式不對）的當成中午；日期不對時是 NaN
export function timeOf(record) {
  const time = Date.parse(`${record.date}T${record.time}:00Z`);
  return Number.isNaN(time) ? Date.parse(`${record.date}T12:00:00Z`) : time;
}

// 紀錄的內容（不含 id）轉成文字，用來比較兩筆的內容是否相同
function contentText(record) {
  const { id, ...content } = normalizeRecord(record);
  return JSON.stringify(content);
}

export function isSameContent(a, b) {
  return contentText(a) === contentText(b);
}

// 把文字算成一個固定的短代碼（FNV-1a 雜湊）：相同的文字一定得到相同的結果
function hashText(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

// 從資料檔讀進來的紀錄：補齊欄位，並確保每一筆都有不重複的 id。
// 沒有 id 的（例如手動加的一行）依內容算出固定的 id，重新整理後還是同一個
export function prepareRecords(records) {
  const seenContent = new Map(); // 相同內容已經出現幾次
  const usedIds = new Set();

  return records.filter((item) => item !== null && typeof item === 'object').map((item) => {
    const record = normalizeRecord(item);
    let id = record.id;
    if (!id) {
      const text = contentText(record);
      const count = seenContent.get(text) ?? 0;
      seenContent.set(text, count + 1);
      id = `auto-${hashText(text)}-${count}`;
    }
    const original = id;
    for (let n = 2; usedIds.has(id); n++) {
      id = `${original}-${n}`;
    }
    usedIds.add(id);
    return { ...record, id };
  });
}


// ===== 讀寫暫存的變更 =====

// 讀出暫存的變更；沒有資料或讀取失敗時回傳空的變更
export function loadChanges() {
  try {
    const stored = JSON.parse(localStorage.getItem(CHANGES_KEY) ?? 'null');
    if (stored) {
      return {
        upserts: Array.isArray(stored.upserts)
          ? stored.upserts.filter((record) => record && record.id).map(normalizeRecord)
          : [],
        deletes: Array.isArray(stored.deletes) ? stored.deletes.filter((id) => typeof id === 'string') : [],
      };
    }
  } catch (error) {
    console.error(error);
  }
  return emptyChanges();
}

// 存入暫存；成功回傳 true，失敗（例如無痕模式或空間已滿）回傳 false
export function saveChanges(changes) {
  try {
    localStorage.setItem(CHANGES_KEY, JSON.stringify(changes));
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}


// ===== 資料檔的本機備份 =====

// 每次成功讀到 GitHub 上的資料檔就存一份，沒有網路時可以顯示上次同步的內容
export function saveBaseSnapshot(records) {
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify({ savedAt: Date.now(), records }));
  } catch (error) {
    console.error(error); // 空間不足時存不進去，不影響其他功能
  }
}

// 回傳 { savedAt, records }；沒有備份時回傳 null
export function loadBaseSnapshot() {
  try {
    const stored = JSON.parse(localStorage.getItem(BASE_KEY) ?? 'null');
    return stored && Array.isArray(stored.records) ? stored : null;
  } catch (error) {
    return null;
  }
}

export function clearBaseSnapshot() {
  try {
    localStorage.removeItem(BASE_KEY);
  } catch (error) {
    // 無法存取 localStorage 時，本來就沒有備份
  }
}


// ===== 把變更套用到資料檔的紀錄上 =====

// 回傳 records（套用變更後的所有紀錄，由舊到新）與 kinds（每個 id 的狀態：
// 'file' 跟資料檔一樣、'added' 新增的、'modified' 修改過的）
export function applyChanges(base, changes) {
  const upserts = new Map(changes.upserts.map((record) => [record.id, record]));
  const deletes = new Set(changes.deletes);
  const baseIds = new Set(base.map((record) => record.id));
  const records = [];
  const kinds = new Map();
  const keptContent = new Set(); // 資料檔這邊最後留下來的每一筆內容

  base.forEach((record) => {
    if (deletes.has(record.id)) {
      return; // 被刪除的：跳過
    }
    const updated = upserts.get(record.id);
    records.push(updated ?? record);
    kinds.set(record.id, updated && !isSameContent(updated, record) ? 'modified' : 'file');
    keptContent.add(contentText(updated ?? record));
  });

  // 新增的：接在後面。資料檔裡已經有內容完全相同的紀錄時不重複加入
  // （例如同一筆讀值在手機和電腦上各輸入了一次）
  changes.upserts.forEach((record) => {
    if (!baseIds.has(record.id) && !deletes.has(record.id) && !keptContent.has(contentText(record))) {
      records.push(record);
      kinds.set(record.id, 'added');
    }
  });

  // 依日期與時間排序；時間點相同（或無法辨識）的維持原本的先後順序
  records.sort((a, b) => (timeOf(a) || 0) - (timeOf(b) || 0));
  return { records, kinds };
}

// 把已經寫進資料檔的變更從暫存移除。有移除任何項目時回傳 true。
// 只能在「資料檔是最新版本」時呼叫，否則會誤刪還沒寫入的變更
export function cleanChanges(base, changes) {
  const byId = new Map(base.map((record) => [record.id, record]));
  const before = countChanges(changes);

  // 資料檔這邊最後會留下來的內容：扣掉要刪除的，被修改的以修改後的內容為準
  const upserts = new Map(changes.upserts.map((record) => [record.id, record]));
  const keptContent = new Set(
    base
      .filter((record) => !changes.deletes.includes(record.id))
      .map((record) => contentText(upserts.get(record.id) ?? record)),
  );

  changes.upserts = changes.upserts.filter((record) => {
    const inBase = byId.get(record.id);
    if (inBase) {
      return !isSameContent(inBase, record);
    }
    return !keptContent.has(contentText(record));
  });
  changes.deletes = changes.deletes.filter((id) => byId.has(id));

  return countChanges(changes) !== before;
}


// ===== 查詢（records 都是由舊到新排好的） =====

// 某一種元素的最新測量；沒有時回傳 undefined。sample：只找某一種水樣，不指定就是都可以
export function latestTest(records, element, sample) {
  return records.findLast((record) => (
    categoryOf(record) === 'test' && record[element] !== null && (sample === undefined || record.sample === sample)
  ));
}

// 最近一次補鈣或補鎂；沒有時回傳 undefined
export function latestDose(records, element) {
  return records.findLast((record) => categoryOf(record) === element);
}

// 某一天已經補了幾 mL。exceptId：不計入的那一筆（正在編輯的紀錄）
export function doseTotal(records, element, date, additive, exceptId) {
  const total = records
    .filter((record) => (
      categoryOf(record) === element && record.date === date
      && record.additive === additive && record.id !== exceptId
    ))
    .reduce((sum, record) => sum + record.dose_ml, 0);
  return Math.round(total * 100) / 100; // 避免 0.1 + 0.2 = 0.30000000000000004 這類小數誤差
}


// ===== 匯出 =====

// 轉成跟資料檔相同的排版：一筆一行
export function toJsonText(records) {
  if (records.length === 0) {
    return '[]\n';
  }
  const lines = records.map((record) => {
    const parts = Object.entries(normalizeRecord(record))
      .map(([key, value]) => `"${key}": ${JSON.stringify(value)}`);
    return `  {${parts.join(', ')}}`;
  });
  return `[\n${lines.join(',\n')}\n]\n`;
}

// CSV 的一個儲存格：內容有逗號、引號或換行時要用引號包起來。
// isText 為 true 的欄位（自由輸入的文字），開頭如果是 = + - @，
// Excel 會把它當成公式執行，所以在前面加一個單引號讓它保持純文字
function csvCell(value, isText = false) {
  let text = String(value ?? '');
  if (isText && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

// 轉成可以用 Excel 開啟的 CSV。測量與添加放在同一張表，用「類型」欄篩選
export function toCsvText(records) {
  const header = [
    '日期', '時間', '類型', '鈣 (ppm)', '鎂 (ppm)', '樣本', '換水',
    '鈣試劑', '鈣試劑效期', '鎂試劑', '鎂試劑效期', '添加物', '原液用量 (mL)', '備註',
  ];

  const lines = records
    .filter((record) => categoryOf(record) !== null)
    .map((record) => [
      csvCell(record.date),
      csvCell(record.time),
      csvCell(CATEGORY_LABELS[categoryOf(record)]),
      csvCell(record.ca),
      csvCell(record.mg),
      csvCell(SAMPLE_LABELS[record.sample]),
      csvCell(TIMING_LABELS[record.water_change_timing]),
      csvCell(record.ca_reagent, true),
      csvCell(record.ca_expiry),
      csvCell(record.mg_reagent, true),
      csvCell(record.mg_expiry),
      csvCell(record.additive, true),
      csvCell(record.dose_ml),
      csvCell(record.note, true),
    ].join(','));

  // 開頭的 \uFEFF 是 BOM（位元組順序記號），Excel 看到它才會用 UTF-8 讀檔，中文才不會變亂碼
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
}
