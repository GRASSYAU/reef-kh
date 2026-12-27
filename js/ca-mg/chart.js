// 圖表：用 SVG 畫鈣、鎂的趨勢圖。鈣和鎂的數值差很多，所以分成兩張圖，畫法相同
//
//   缸水    藍色圓點，用線連起來（同一缸水的連續變化）
//   新海水  橘色菱形，只畫點不連線（每次調的水是獨立的，連起來沒有意義）
//   已排除  灰色 ×，勾了「不納入統計」的讀值，不連線
//   事件    垂直的分隔線，名稱寫在圖的上方
//
// 除了顏色，形狀也不同，分不清楚顏色的人也看得出來。
// 格線、刻度、提示框的樣式沿用 KH 圖表的 class，維持一致的外觀

import { DAY_MS, formatDateWithWeekday } from '../data.js';
import { ELEMENTS } from './config.js';
import {
  SAMPLE_LABELS, describeWaterChange, describeGravity, isTest, isCounted, timeOf,
} from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// 圖表四周留白（像素）：左邊放 Y 軸刻度，右邊放最後一點的數值，下面放日期
const MARGIN = { top: 12, right: 40, bottom: 28, left: 42 };
const PLOT_HEIGHT = 168;
const EVENT_ROW = 16;      // 事件名稱每一列的高度
const MAX_EVENT_ROWS = 3;  // 事件名稱最多排幾列，超過的只畫線
const X_PADDING = 8;       // 第一點與最後一點離圖的左右邊緣留一點距離
const MIN_TICK_GAP = 44;   // X 軸相鄰兩個日期最少要隔幾個像素
const MIN_SPAN_DAYS = 14;  // 紀錄很少時，X 軸至少涵蓋這麼多天，才不會只有一天寬
const MAX_ROWS = 5;        // Y 軸最多分成幾格
const DIGIT_WIDTH = 7;     // 12px 的數字大約多寬，用來判斷標籤會不會重疊


// ===== 小工具 =====

// 建立一個 SVG 元素並設定屬性。SVG 元素必須用 createElementNS 建立
function svgEl(name, attrs = {}, text) {
  const el = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

// 建立一般的 HTML 元素。文字一律用 textContent 填入，不會被當成 HTML 執行
function htmlEl(name, className, text) {
  const el = document.createElement(name);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

// 12px 的文字有多寬（像素），用來判斷事件的名稱放不放得下。ruler 是只拿來量文字的畫布，不會顯示出來
const ruler = document.createElement('canvas').getContext('2d');
function textWidth(text) {
  if (ruler === null) {
    return text.length * 12; // 瀏覽器不提供畫布時，用最寬的中文字估計
  }
  ruler.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(text).width;
}

// 把文字縮短到指定寬度以內，放不下的部分用「…」代替
function fitText(text, maxWidth) {
  const chars = [...text];
  let fitted = text;
  while (chars.length > 1 && textWidth(fitted) > maxWidth) {
    chars.pop();
    fitted = `${chars.join('')}…`;
  }
  return fitted;
}

// 一筆紀錄用哪一種標記：不納入統計的是 'excluded'，其他的依水樣
export function markOf(record) {
  return isCounted(record) ? record.sample : 'excluded';
}

// 圖上的標記：'tank' 圓點、'new_saltwater' 菱形、'excluded' ×
function createMark(kind, cx, cy, size) {
  if (kind === 'tank') {
    return svgEl('circle', { class: 'cm-point cm-mark-tank', cx, cy, r: size });
  }
  if (kind === 'excluded') {
    const r = size * 0.8;
    return svgEl('path', {
      class: 'cross',
      d: `M${cx - r},${cy - r} L${cx + r},${cy + r} M${cx - r},${cy + r} L${cx + r},${cy - r}`,
    });
  }
  const r = size + 1; // 菱形的面積比同半徑的圓小，稍微放大看起來才一樣大
  return svgEl('path', {
    class: 'cm-point cm-mark-new',
    d: `M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} L${cx - r},${cy} Z`,
  });
}

// 圖例、提示框、列表裡的小圖示，樣式跟圖上的標記一致。'tank-line' 是圓點加上連線
export function createKey(kind) {
  const svg = svgEl('svg', { class: 'key', viewBox: '0 0 18 12', width: 18, height: 12, 'aria-hidden': 'true' });
  if (kind === 'tank-line') {
    svg.append(svgEl('line', { class: 'cm-line', x1: 1, x2: 17, y1: 6, y2: 6 }), createMark('tank', 9, 6, 4.5));
  } else {
    svg.append(createMark(kind, 9, 6, 4.5));
  }
  return svg;
}

// Y 軸要畫哪些格線：涵蓋所有數值，上下各留一點空間；間距挑最小而且不超過 MAX_ROWS 格的
function yTicks(values, gridSteps) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  let ticks = [];
  for (const step of gridSteps) {
    const from = Math.floor((min - step * 0.2) / step) * step;
    const to = Math.ceil((max + step * 0.2) / step) * step;
    ticks = [];
    for (let tick = from; tick <= to; tick += step) {
      ticks.push(tick);
    }
    if (ticks.length <= MAX_ROWS + 1) {
      break;
    }
  }
  return ticks;
}

// 某一天的中午（毫秒）。沒記時間的紀錄畫在中午，日期標籤也對準中午
function noonOf(time) {
  return Math.floor(time / DAY_MS) * DAY_MS + DAY_MS / 2;
}


// ===== 主函式 =====

// 建立一張圖，之後資料變動時呼叫回傳物件的 update() 重畫
// box：放圖的容器；area：包住圖與提示框的外層；tooltip：提示框；legend：圖例
// element：'ca' 或 'mg'
export function createChart({ box, area, tooltip, legend, element }) {
  const { name, gridSteps } = ELEMENTS[element];
  let data = null;       // 要畫的資料
  let view = null;       // 目前這次繪圖的寬度、比例尺與垂直線；沒有圖的時候是 null
  let hoverIndex = null; // 目前查看的是第幾天

  // ----- 整理要畫的資料 -----

  function prepare(records) {
    const visible = records.filter(isTest);
    const tests = visible.filter((record) => record[element] !== null);

    // 依日期分組：同一天的紀錄在圖上幾乎疊在一起，所以查看數值時以「天」為單位，一次列出當天全部
    const days = new Map();
    tests.forEach((record) => {
      if (!days.has(record.date)) {
        days.set(record.date, { date: record.date, tests: [] });
      }
      days.get(record.date).tests.push(record);
    });

    // 事件：兩張圖都畫，所以看的是鈣和鎂的全部紀錄。同一天的合併成一個，畫在當天第一筆有事件的紀錄那裡
    const events = new Map(); // 日期 → { time, names }，names 用 Set，相同的名稱只留一個
    visible.filter((record) => record.event).forEach((record) => {
      if (!events.has(record.date)) {
        events.set(record.date, { time: timeOf(record), names: new Set() });
      }
      events.get(record.date).names.add(record.event);
    });

    // 時間範圍用鈣和鎂的全部紀錄計算，兩張圖的日期才會對齊
    const times = visible.map(timeOf);
    const end = Math.max(...times);
    const start = Math.min(...times, end - MIN_SPAN_DAYS * DAY_MS);
    return { tests, days: [...days.values()], events, start, end };
  }

  // ----- 圖例：只列出實際出現的項目 -----

  function drawLegend() {
    const items = [];
    const marks = new Set(data.tests.map(markOf));
    if (marks.has('tank')) {
      items.push(['tank-line', SAMPLE_LABELS.tank]);
    }
    if (marks.has('new_saltwater')) {
      items.push(['new_saltwater', SAMPLE_LABELS.new_saltwater]);
    }
    if (marks.has('excluded')) {
      items.push(['excluded', '已排除讀值']);
    }
    legend.replaceChildren(...items.map(([kind, text]) => {
      const li = document.createElement('li');
      li.append(createKey(kind), text);
      return li;
    }));
  }

  // ----- 繪圖 -----

  function draw() {
    if (data === null) {
      return;
    }
    if (data.tests.length === 0) {
      drawEmpty();
      return;
    }
    const width = box.clientWidth;
    if (width === 0) {
      return; // 目前沒有顯示（例如在別的分頁），等顯示出來再畫
    }

    const left = MARGIN.left;
    const right = width - MARGIN.right;
    const xSpan = right - left - X_PADDING * 2;
    const x = (time) => left + X_PADDING + ((time - data.start) / (data.end - data.start)) * xSpan;

    // 有事件時，圖的上方多留幾列寫名稱
    const events = layoutEvents(x, width);
    const eventRows = Math.max(0, ...events.map((event) => event.row + 1));
    const top = MARGIN.top + eventRows * EVENT_ROW;
    const bottom = top + PLOT_HEIGHT;
    const height = bottom + MARGIN.bottom;
    const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, height, 'aria-hidden': 'true' });

    const ticks = yTicks(data.tests.map((record) => record[element]), gridSteps);
    const y = (value) => bottom - ((value - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * PLOT_HEIGHT;

    drawYAxis(svg, ticks, y, left, right);
    drawXAxis(svg, x, bottom);
    drawEvents(svg, events, top, bottom);

    // 查看數值時的垂直線，平常隱藏。先加進去，才會在資料點的下層
    const crosshair = svgEl('line', { class: 'crosshair', y1: top, y2: bottom, visibility: 'hidden' });
    svg.append(crosshair);
    drawTests(svg, x, y, xSpan);

    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', `${name}的趨勢圖，可用左右方向鍵逐日查看，完整數值請見紀錄表格`);
    box.tabIndex = 0;
    box.replaceChildren(svg);
    view = { width, x, crosshair };

    // 重畫後，如果原本正在查看某一天，就恢復顯示
    if (hoverIndex !== null) {
      showDay(Math.min(hoverIndex, data.days.length - 1));
    }
  }

  // 還沒有這個元素的測量時，用一句話代替空白的圖
  function drawEmpty() {
    view = null;
    ['role', 'aria-label', 'tabindex'].forEach((attribute) => box.removeAttribute(attribute));
    box.replaceChildren(htmlEl('p', 'cm-empty', `還沒有${name}的測量紀錄，新增之後就會畫出趨勢。`));
  }

  // 水平格線與 Y 軸刻度
  function drawYAxis(svg, ticks, y, left, right) {
    ticks.forEach((tick) => {
      svg.append(
        svgEl('line', { class: 'grid', x1: left, x2: right, y1: y(tick), y2: y(tick) }),
        svgEl('text', { class: 'tick', x: left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, String(tick)),
      );
    });
  }

  // X 軸要標哪些日期（由新到舊）。範圍短時從最後一天往回每 7 天一個；
  // 範圍長時標每月 1 日，間隔夠寬再加上 15 日，太擠就改成每 2、3、6、12 個月標一次
  function dateTicks(x) {
    const ticks = [];
    if ((data.end - data.start) / DAY_MS <= 45) {
      for (let time = noonOf(data.end); time >= data.start; time -= 7 * DAY_MS) {
        ticks.push(time);
      }
      return ticks;
    }

    const monthWidth = x(30 * DAY_MS) - x(0);
    const step = [0.5, 1, 2, 3, 6, 12].find((months) => months * monthWidth >= MIN_TICK_GAP) ?? 12;
    const daysOfMonth = step < 1 ? [15, 1] : [1];
    // 從年底往回數，不管間隔幾個月，每年的 1 月都會標到
    const lastYear = new Date(data.end).getUTCFullYear();
    for (let month = 12; Date.UTC(lastYear, month + 1, 1) > data.start; month -= Math.max(1, step)) {
      daysOfMonth.forEach((day) => {
        const time = Date.UTC(lastYear, month, day, 12);
        if (time >= data.start && time <= data.end) {
          ticks.push(time);
        }
      });
    }
    return ticks;
  }

  function drawXAxis(svg, x, bottom) {
    let limit = Infinity; // 上一個標籤（在右邊）的左緣
    dateTicks(x).forEach((time) => {
      const date = new Date(time);
      const month = date.getUTCMonth() + 1;
      const day = date.getUTCDate();
      // 1 月 1 日加上年份，資料跨年時才分得出來
      const label = month === 1 && day === 1 ? `${date.getUTCFullYear()}/1/1` : `${month}/${day}`;

      const px = x(time);
      const halfWidth = (label.length * DIGIT_WIDTH) / 2;
      if (px + halfWidth + 6 > limit) {
        return; // 會碰到右邊的標籤：跳過
      }
      limit = px - halfWidth;
      svg.append(svgEl('text', { class: 'tick', x: px, y: bottom + 20, 'text-anchor': 'middle' }, label));
    });
  }

  // 決定每個事件的名稱寫在哪裡：寫在分隔線的左邊，尾端對齊那條線；左邊放不下才寫右邊，
  // 兩邊都放不下，就寫在比較寬的那一邊並縮短文字。從最新的開始排，會疊到其他名稱的往下一列；
  // 列數用完時，比較早的就只畫線，名稱可以從提示框或歷史看
  function layoutEvents(x, width) {
    const rows = []; // 每一列目前排到的左邊界
    return [...data.events.values()].reverse().map(({ time, names }) => {
      const px = x(time);
      const name = [...names].join('、');
      const roomLeft = px - 4 - 6;            // 分隔線左邊還有多少空間
      const roomRight = width - 6 - (px + 4); // 分隔線右邊還有多少空間
      const needed = textWidth(name);
      const onLeft = needed <= roomLeft || (needed > roomRight && roomLeft >= roomRight);

      const text = fitText(name, onLeft ? roomLeft : roomRight);
      const start = onLeft ? px - 4 - textWidth(text) : px + 4;
      const end = start + textWidth(text);
      let row = rows.findIndex((edge) => end + 8 <= edge);
      if (row === -1) {
        row = rows.length;
      }
      if (row >= MAX_EVENT_ROWS) {
        return { px, row: -1 };
      }
      rows[row] = start;
      return { px, row, text, textX: onLeft ? px - 4 : px + 4, anchor: onLeft ? 'end' : 'start' };
    });
  }

  function drawEvents(svg, events, top, bottom) {
    events.forEach(({ px, row, text, textX, anchor }) => {
      svg.append(svgEl('line', { class: 'event-line', x1: px, x2: px, y1: top, y2: bottom }));
      if (row >= 0) {
        const y = MARGIN.top + row * EVENT_ROW + 7; // 跟圖的上緣隔 9 像素，才不會碰到最上面的刻度數字
        svg.append(svgEl('text', { class: 'event-label', x: textX, y, 'text-anchor': anchor }, text));
      }
    });
  }

  // 測量值：缸水的連線、所有的點，以及最後一點的數值
  function drawTests(svg, x, y, xSpan) {
    const toPoint = (record) => ({ px: x(timeOf(record)), py: y(record[element]), value: record[element] });
    const [tank, fresh, excluded] = ['tank', 'new_saltwater', 'excluded']
      .map((kind) => data.tests.filter((record) => markOf(record) === kind).map(toPoint));

    if (tank.length > 1) {
      const path = tank.map((point, i) => `${i === 0 ? 'M' : 'L'}${point.px.toFixed(1)},${point.py.toFixed(1)}`).join(' ');
      svg.append(svgEl('path', { class: 'cm-line', d: path }));
    }

    // 測量越密，點越小，才不會糊成一片
    const gap = xSpan / Math.max(1, data.days.length);
    const size = gap >= 14 ? 5 : gap >= 8 ? 4 : 3;
    fresh.forEach((point) => svg.append(createMark('new_saltwater', point.px, point.py, size)));
    tank.forEach((point) => svg.append(createMark('tank', point.px, point.py, size)));
    excluded.forEach((point) => svg.append(createMark('excluded', point.px, point.py, size)));

    // 只標最後一點的數值。新海水的數字如果會壓到其他的點或數字，就不標，改從提示框或表格看
    const labelOf = (point) => ({
      x: point.px + size + 6, y: point.py, text: String(point.value), width: String(point.value).length * DIGIT_WIDTH + 2,
    });
    const labels = [];
    if (tank.length > 0) {
      labels.push(labelOf(tank[tank.length - 1]));
    }
    if (fresh.length > 0) {
      const label = labelOf(fresh[fresh.length - 1]);
      const hitsLabel = labels.some((other) => (
        Math.abs(other.y - label.y) < 14 && label.x < other.x + other.width && other.x < label.x + label.width
      ));
      const hitsPoint = [...tank, ...excluded].some((point) => (
        Math.abs(point.py - label.y) < 12 && point.px > label.x - size && point.px < label.x + label.width + size
      ));
      if (!hitsLabel && !hitsPoint) {
        labels.push(label);
      }
    }
    labels.forEach((label) => {
      svg.append(svgEl('text', { class: 'end-label cm-end-label', x: label.x, y: label.y + 4 }, label.text));
    });
  }

  // ----- 查看某一天的數值 -----

  // 某一天在圖上的位置：當天所有紀錄的平均位置
  function dayX({ tests }) {
    return view.x(tests.reduce((sum, record) => sum + timeOf(record), 0) / tests.length);
  }

  function showDay(index) {
    hoverIndex = index;
    const day = data.days[index];
    const px = dayX(day);
    view.crosshair.setAttribute('x1', px);
    view.crosshair.setAttribute('x2', px);
    view.crosshair.setAttribute('visibility', 'visible');
    fillTooltip(day);

    // 提示框放在垂直線右邊。右邊放不下時：垂直線在右半邊就改放左邊，在左半邊則往左靠到剛好放得下
    tooltip.hidden = false;
    let left = px + 12;
    if (left + tooltip.offsetWidth > view.width) {
      left = px > view.width / 2 ? px - 12 - tooltip.offsetWidth : view.width - tooltip.offsetWidth;
    }
    left = Math.max(0, left);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${box.offsetTop + 8}px`;
  }

  function hide() {
    hoverIndex = null;
    tooltip.hidden = true;
    view?.crosshair.setAttribute('visibility', 'hidden');
  }

  // 提示框的一列：小圖示、數值（粗體）、說明
  function tipRow(kind, value, label) {
    const row = htmlEl('div', 'tip-row');
    row.append(createKey(kind), htmlEl('strong', '', value), htmlEl('span', '', label));
    return row;
  }

  function fillTooltip(day) {
    tooltip.replaceChildren(htmlEl('div', 'tip-date', formatDateWithWeekday(day.date)));

    day.tests.forEach((record) => {
      const state = isCounted(record) ? '' : '已排除';
      const label = [
        SAMPLE_LABELS[record.sample], state, describeWaterChange(record), describeGravity(record), record.time,
      ];
      tooltip.append(tipRow(markOf(record), `${record[element]} ppm`, label.filter(Boolean).join(' · ')));
    });

    const event = data.events.get(day.date);
    if (event) {
      tooltip.append(htmlEl('div', 'tip-event', `事件：${[...event.names].join('、')}`));
    }

    // 試劑：同一盒只列一次。Set 是「不重複的集合」
    const kits = new Set(day.tests.map((record) => {
      const expiry = record[`${element}_expiry`];
      return [record[`${element}_reagent`], expiry ? `效期 ${expiry}` : ''].filter(Boolean).join(' · ');
    }));
    kits.delete('');
    kits.forEach((text) => tooltip.append(htmlEl('div', 'tip-date', text)));

    const notes = day.tests.map((record) => record.note).filter(Boolean);
    if (notes.length > 0) {
      const list = htmlEl('ul', 'tip-list');
      notes.forEach((note) => list.append(htmlEl('li', '', note)));
      tooltip.append(list);
    }
  }

  // 滑鼠或手指的位置 → 最接近的那一天
  function nearestIndex(clientX) {
    const px = clientX - box.getBoundingClientRect().left;
    const distances = data.days.map((day) => Math.abs(dayX(day) - px));
    return distances.indexOf(Math.min(...distances));
  }

  // ----- 事件 -----

  const show = (event) => {
    if (view !== null) {
      showDay(nearestIndex(event.clientX));
    }
  };
  box.addEventListener('pointermove', show);
  box.addEventListener('pointerdown', show);

  // 滑鼠移開圖表時關閉提示框。觸控時手指離開螢幕也會觸發 pointerleave，
  // 這時要讓提示框留著，改成點圖表以外的地方才關閉，不然點一下就消失，來不及看
  area.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse') {
      hide();
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!area.contains(event.target)) {
      hide();
    }
  });

  // 鍵盤：圖表取得焦點後，用左右方向鍵逐日查看，Esc 關閉
  box.addEventListener('keydown', (event) => {
    if (view === null) {
      return;
    }
    if (event.key === 'Escape') {
      hide();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    event.preventDefault();
    const last = data.days.length - 1;
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    showDay(Math.min(last, Math.max(0, (hoverIndex ?? last) + step)));
  });
  box.addEventListener('blur', hide);

  // 寬度改變時重畫（包括從隱藏變成顯示）
  new ResizeObserver(() => {
    if (view === null || view.width !== box.clientWidth) {
      draw();
    }
  }).observe(box);

  return {
    update(records) {
      hide();
      data = prepare(records);
      drawLegend();
      draw();
    },
  };
}
