'use strict';

const fs = require('fs');
const path = require('path');

const STATE_PATH = path.join(__dirname, '..', 'data', 'typhoonState.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function save(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// alert 為 null 表示目前沒有有效警報（含已解除）－一律清空紀錄，下次
// 若有新警報會從第 1 天重新算起。
// alert 有值時，同一個 alert.key（同一次警報事件）一天只發一次，持續發
// 到警報解除為止（不設天數上限），dayNumber 只是顯示用的「第幾天」。
function resolveAlertToSend(alert) {
  if (!alert) {
    save(null);
    return null;
  }

  const state = load();
  const today = todayStr();

  if (!state || state.key !== alert.key) {
    // 新的警報事件（可能是新颱風，也可能是舊颱風的警報被重新發布）
    const fresh = { key: alert.key, daysPosted: 1, lastPostedDate: today };
    save(fresh);
    return { ...alert, dayNumber: 1 };
  }

  if (state.lastPostedDate === today) {
    return null; // 今天已經發過了
  }

  const updated = {
    key: state.key,
    daysPosted: state.daysPosted + 1,
    lastPostedDate: today,
  };
  save(updated);
  return { ...alert, dayNumber: updated.daysPosted };
}

module.exports = { resolveAlertToSend };
