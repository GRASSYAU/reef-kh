// 鈣鎂分頁的設定：添加劑、試劑與資料檔的資料集中在這裡，換產品時只改這個檔案
//
// 缸子的水量與 GitHub 存放庫跟 KH 共用，直接從 ../config.js 取得，不另外寫一份，以免兩邊不一致

import { GITHUB, TANK_LITERS } from '../config.js';

// 兩種元素的名稱與測量值（ppm）的設定
//   min、max   可以輸入的範圍，只用來擋下打錯的數字（例如少打一位），不是建議的水質範圍
//   step       按輸入欄位的上下箭頭時，一次加減多少
//   gridSteps  圖表格線的間距，由小到大挑第一個放得下的。
//              鎂從 30 開始，是因為 Salifert 鎂試劑的一格就是 30 ppm，圖上差一格等於試劑差一格
export const ELEMENTS = {
  ca: { name: '鈣', min: 100, max: 1000, step: 5, gridSteps: [10, 20, 50, 100, 200] },
  mg: { name: '鎂', min: 300, max: 3000, step: 30, gridSteps: [30, 60, 150, 300, 600] },
};

// 添加劑的瓶身標示：每 labelLiters 公升的水加 labelMl 毫升原液，提高 labelRise ppm。
// dailyLimit 是標示的每日上限（ppm）
export const ADDITIVES = {
  ca: { name: 'P. Ocean 海水添加劑－鈣', labelMl: 6, labelLiters: 100, labelRise: 10, dailyLimit: 10 },
  mg: { name: 'P. Ocean 海水添加劑－鎂', labelMl: 25, labelLiters: 100, labelRise: 10, dailyLimit: 50 },
};

// 一次最多可以輸入幾 mL（一瓶的容量），用來擋下打錯的數字
export const MAX_DOSE_ML = 500;

// 還沒有任何測量紀錄時，試劑品牌先帶入的文字；有紀錄之後改帶入上次用的
export const DEFAULT_REAGENT = 'Salifert';

// 資料檔的位置：跟 KH 同一個存放庫、同一個分支，只有檔案不同
export const DATA_FILE = { ...GITHUB, path: 'data/ca-mg-records.json' };

// 1 mL 原液加進這個缸子，理論上提高多少 ppm
export function risePerMl(element) {
  const label = ADDITIVES[element];
  const perMlAtLabel = label.labelRise / label.labelMl;     // 1 mL 在標示水量中的效果
  return perMlAtLabel * (label.labelLiters / TANK_LITERS);  // 換算成這個缸子的水量
}

// 標示的每日上限換算成幾 mL。無條件捨去，照著顯示的數字加才不會剛好超過
export function maxMlPerDay(element) {
  const ml = ADDITIVES[element].dailyLimit / risePerMl(element);
  return ml < 10 ? Math.floor(ml * 10) / 10 : Math.floor(ml);
}
