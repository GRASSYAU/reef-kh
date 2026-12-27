// 鈣鎂分頁的設定：測量值的範圍、試劑與資料檔集中在這裡
//
// GitHub 存放庫跟 KH 共用，直接從 ../config.js 取得，不另外寫一份，以免兩邊不一致

import { GITHUB } from '../config.js';

// 兩種元素的名稱與測量值（ppm）的設定
//   min、max   可以輸入的範圍，只用來擋下打錯的數字（例如少打一位），不是建議的水質範圍
//   step       按輸入欄位的上下箭頭時，一次加減多少
//   gridSteps  圖表格線的間距，由小到大挑第一個放得下的。
//              鎂從 30 開始，是因為 Salifert 鎂試劑的一格就是 30 ppm，圖上差一格等於試劑差一格
export const ELEMENTS = {
  ca: { name: '鈣', min: 100, max: 1000, step: 5, gridSteps: [10, 20, 50, 100, 200] },
  mg: { name: '鎂', min: 300, max: 3000, step: 30, gridSteps: [30, 60, 150, 300, 600] },
};

// 新海水的比重。min、max 跟上面一樣，只用來擋下打錯的數字（例如漏打小數點），不是建議的範圍
export const SPECIFIC_GRAVITY = { min: 1.01, max: 1.04, step: 0.001 };

// 還沒有任何測量紀錄時，試劑品牌先帶入的文字；有紀錄之後改帶入上次用的
export const DEFAULT_REAGENT = 'Salifert';

// 資料檔的位置：跟 KH 同一個存放庫、同一個分支，只有檔案不同
export const DATA_FILE = { ...GITHUB, path: 'data/ca-mg-records.json' };
