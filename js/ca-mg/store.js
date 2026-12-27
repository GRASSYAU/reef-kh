// 鈣鎂紀錄的整理、比較、暫存與匯出
//
// 做法跟 KH 的 storage.js 一樣：在網頁上做的新增、修改、刪除，同步到 GitHub 之前先放在 localStorage，
// 內容是「相對於資料檔的變更」，用 id 指出是哪一筆。
// 欄位跟 KH 不同，所以整理與比較的部分在這裡另外寫；
// 跟欄位無關的部分（產生 id、記錄一項變更、計算筆數、下載檔案）直接使用 storage.js 的。
//
// 一筆測量紀錄的欄位：
//
//   kind                固定是 'test'（測量）
//   date                'YYYY-MM-DD'
//   time                'HH:MM'，沒記就是 ''
//   ca、mg              鈣、鎂的讀值（ppm），沒測的那一項是 null
//   sample              'tank' 缸水、'new_saltwater' 新海水
//   exclude             true 代表異常或可疑讀值，不納入統計。沒有勾選時不寫這一欄
//   water_change_timing 'before' 換水前、'after' 換水後，都不是就是 ''。新海水一律是 ''
//   water_change_l      換水量（公升）。只有換水後才有，沒有時不寫這一欄
//   ca_reagent、ca_expiry、mg_reagent、mg_expiry
//                       試劑的品牌與效期（'YYYY-MM'）。沒測的那一項是 ''
//   event               事件，例如「用上一批海水換水」。沒有時不寫這一欄
//   note                備註
//   specific_gravity    比重，例如 1.026。只有新海水才有，沒有填時不寫這一欄

import { emptyChanges, countChanges } from '../storage.js';
import { DATA_FILE } from './config.js';

export const CHANGES_KEY = 'reef-kh:camg-pending';
const BASE_KEY = 'reef-kh:camg-base';

// 畫面上的名稱
export const SAMPLE_LABELS = { tank: '缸水', new_saltwater: '新海水' };
export const TIMING_LABELS = { before: '換水前', after: '換水後' };

// 換水的說明，例如「換水後 10 L」。沒有換水時是空字串。
// \u00A0 是不換行空格：空間不夠時，數字和單位才不會被拆成兩行
export function describeWaterChange(record) {
  const timing = TIMING_LABELS[record.water_change_timing] ?? '';
  return record.water_change_l ? `${timing} ${record.water_change_l}\u00A0L` : timing;
}

// 比重至少寫到小數第三位，例如 1.03 寫成「1.030」；填得更細的（例如 1.0265）照樣顯示，不四捨五入
export function formatGravity(value) {
  return value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 10, useGrouping: false });
}

// 比重的說明，例如「比重 1.026」。沒有比重時是空字串
export function describeGravity(record) {
  return record.specific_gravity ? `比重\u00A0${formatGravity(record.specific_gravity)}` : '';
}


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

// 取出這個版本認得的欄位，補齊成完整、固定的順序。
// 值是 undefined 的，代表這一筆沒有那一欄，不會寫進資料檔。
// 以後要增加欄位時，請接在最後面：舊版網頁會把不認得的欄位放在最後，寫回時順序才會一樣
function knownFields(record) {
  const ca = numberOrNull(record.ca);
  const mg = numberOrNull(record.mg);
  const sample = record.sample === 'new_saltwater' ? 'new_saltwater' : 'tank';
  const timing = sample === 'tank' ? (record.water_change_timing ?? '') : '';
  const liters = timing === 'after' ? numberOrNull(record.water_change_l) : null;
  const gravity = sample === 'new_saltwater' ? numberOrNull(record.specific_gravity) : null;
  // 後來才增加的欄位（不納入統計、換水量、事件、比重）有內容才寫。
  // 以前的紀錄沒有這幾欄，寫回資料檔時才會跟原本一模一樣
  return {
    id: record.id ?? '',
    kind: record.kind,
    date: record.date ?? '',
    time: record.time ?? '',
    ca,
    mg,
    sample,
    exclude: record.exclude === true ? true : undefined,
    water_change_timing: timing,
    water_change_l: liters > 0 ? liters : undefined,
    ca_reagent: ca === null ? '' : (record.ca_reagent ?? ''),
    ca_expiry: ca === null ? '' : (record.ca_expiry ?? ''),
    mg_reagent: mg === null ? '' : (record.mg_reagent ?? ''),
    mg_expiry: mg === null ? '' : (record.mg_expiry ?? ''),
    event: record.event || undefined,
    note: record.note ?? '',
    specific_gravity: gravity > 0 ? gravity : undefined,
  };
}

// 取出這個版本不認得的欄位，例如較新版本的網頁才增加的
function unknownFields(record) {
  if (record.kind !== 'test') {
    return {};
  }
  const known = knownFields(record);
  return Object.fromEntries(Object.entries(record).filter(([key]) => !Object.hasOwn(known, key)));
}

// 把一筆紀錄整理成寫進資料檔的樣子：認得的欄位補齊，不認得的原樣放在最後面，才不會遺失
export function normalizeRecord(record) {
  if (record.kind !== 'test') {
    return record; // 不認得的種類：整筆原樣保留
  }
  const fields = { ...knownFields(record), ...unknownFields(record) };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

// 是不是可以顯示的測量紀錄。內容不完整的（例如手動編輯時打錯）不顯示，但仍保留在資料檔裡
export function isTest(record) {
  return record.kind === 'test'
    && /^\d{4}-\d{2}-\d{2}$/.test(record.date) && !Number.isNaN(timeOf(record))
    && (record.ca !== null || record.mg !== null);
}

// 是否採用這筆讀值。勾了「不納入統計」的不算在「最新」的數字與趨勢線裡，但圖表和歷史仍然看得到
export function isCounted(record) {
  return record.exclude !== true;
}

// 紀錄的時間點（毫秒），用來排序與畫圖。沒記時間（或時間格式不對）的當成中午；日期不對時是 NaN
export function timeOf(record) {
  const time = Date.parse(`${record.date}T${record.time}:00Z`);
  return Number.isNaN(time) ? Date.parse(`${record.date}T12:00:00Z`) : time;
}

// 紀錄的內容（不含 id）轉成文字，用來比較兩筆的內容是否相同。
// 只比較認得的欄位：不認得的這個版本不會去改，有沒有都不影響判斷
function contentText(record) {
  const { id, ...content } = record.kind === 'test' ? knownFields(record) : record;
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
    // 修改過的：表單裡沒有的欄位（這個版本不認得的）沿用資料檔裡的，才不會因為編輯而遺失
    records.push(updated ? { ...updated, ...unknownFields(record) } : record);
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
    isTest(record) && record[element] !== null && (sample === undefined || record.sample === sample)
  ));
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

// 轉成可以用 Excel 開啟的 CSV
export function toCsvText(records) {
  const header = [
    '日期', '時間', '鈣 (ppm)', '鎂 (ppm)', '樣本', '不納入統計', '換水', '換水量 (L)', '新海水比重',
    '鈣試劑', '鈣試劑效期', '鎂試劑', '鎂試劑效期', '事件', '備註',
  ];

  const lines = records
    .filter(isTest)
    .map((record) => [
      csvCell(record.date),
      csvCell(record.time),
      csvCell(record.ca),
      csvCell(record.mg),
      csvCell(SAMPLE_LABELS[record.sample]),
      csvCell(isCounted(record) ? '' : '是'),
      csvCell(TIMING_LABELS[record.water_change_timing]),
      csvCell(record.water_change_l),
      csvCell(record.specific_gravity),
      csvCell(record.ca_reagent, true),
      csvCell(record.ca_expiry),
      csvCell(record.mg_reagent, true),
      csvCell(record.mg_expiry),
      csvCell(record.event, true),
      csvCell(record.note, true),
    ].join(','));

  // 開頭的 \uFEFF 是 BOM（位元組順序記號），Excel 看到它才會用 UTF-8 讀檔，中文才不會變亂碼
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
}
