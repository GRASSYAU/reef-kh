// 鈣鎂資料檔的 GitHub 同步
//
// 作法跟 KH 的 github.js 相同，權杖也是同一個（在 KH 分頁的「設定」裡設定一次即可）。
// KH 的 github.js 把資料檔的位置固定寫在裡面，要共用就得修改它；
// 為了不影響 KH，連線的部分在這裡另外寫一份，只處理鈣鎂的資料檔。

import { DATA_FILE } from './config.js';

const TIMEOUT_MS = 15000; // 等待 GitHub 回應的時間上限
const FILE_URL = `https://api.github.com/repos/${DATA_FILE.owner}/${DATA_FILE.repo}/contents/${encodeURI(DATA_FILE.path)}`;


// ===== 呼叫 GitHub API =====

// 帶有 HTTP 狀態碼的錯誤，呼叫的地方可以依狀態碼決定要不要重試。
// 另外兩種情況：連線問題的 status 是 0，檔案內容有問題的是 -1
class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function statusMessage(status) {
  const messages = {
    401: '權杖無效或已過期，請到 KH 分頁的「設定」重新設定。',
    403: '權杖沒有這個存放庫的寫入權限，或短時間內使用太多次。',
    404: `找不到 ${DATA_FILE.path}，請確認權杖可以存取 ${DATA_FILE.owner}/${DATA_FILE.repo}，而且 ${DATA_FILE.branch} 分支上有這個檔案。`,
    409: '資料剛好被其他裝置修改，請再試一次。',
    422: 'GitHub 無法接受這次的內容，請重新整理頁面後再試。',
  };
  return messages[status] ?? `GitHub 回應錯誤（HTTP ${status}）。`;
}

async function request(token, url, options = {}) {
  // AbortController：超過時間上限就中止連線，避免網路不穩時一直卡住
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      cache: 'no-store', // 不使用快取，確保拿到的是最新內容
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!response.ok) {
      throw new GitHubError(statusMessage(response.status), response.status);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof GitHubError) {
      throw error;
    }
    // 其餘的錯誤（連不上、逾時被中止、內容讀到一半斷線）都當成連線問題
    throw new GitHubError('無法連線到 GitHub，或等待回應逾時，請檢查網路。', 0);
  } finally {
    clearTimeout(timer);
  }
}


// ===== 文字與 Base64 的轉換 =====

// GitHub API 用 Base64（一種把任意內容轉成英數字的編碼）傳送檔案內容。
// 瀏覽器內建的 btoa／atob 只能處理英數字，中文要先轉成 UTF-8 的位元組

function encodeBase64(text) {
  let binary = '';
  new TextEncoder().encode(text).forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function decodeBase64(base64) {
  const binary = atob(base64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}


// ===== 讀取與寫入資料檔 =====

// 讀取 GitHub 上最新的資料檔。回傳 records（紀錄陣列）與 sha（這個版本的識別碼，寫入時要帶回去）
export async function fetchRemoteRecords(token) {
  const data = await request(token, `${FILE_URL}?ref=${encodeURIComponent(DATA_FILE.branch)}`);
  if (data.encoding !== 'base64' || typeof data.content !== 'string') {
    throw new GitHubError('GitHub 回傳的檔案格式不符，無法讀取。', -1);
  }

  let records;
  try {
    records = JSON.parse(decodeBase64(data.content));
  } catch (error) {
    throw new GitHubError(`GitHub 上的 ${DATA_FILE.path} 不是正確的 JSON 格式。`, -1);
  }
  if (!Array.isArray(records)) {
    throw new GitHubError(`GitHub 上的 ${DATA_FILE.path} 內容不是紀錄陣列。`, -1);
  }
  return { records, sha: data.sha };
}

// 把新內容提交到 GitHub。sha 必須是剛才讀到的版本；
// 如果這段時間有其他裝置改過檔案，GitHub 會回 409，避免互相覆蓋
export async function pushRemoteRecords(token, text, sha, message) {
  await request(token, FILE_URL, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      content: encodeBase64(text),
      sha,
      branch: DATA_FILE.branch,
    }),
  });
}
