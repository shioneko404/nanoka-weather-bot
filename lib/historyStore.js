'use strict';

// 記錄成員的加入時間、暱稱異動、身分組異動，供 /nanoka-lookup 查詢。
// 註：只會記到「機器人上線之後」發生的事件——Discord 本身不提供更早的
// 暱稱/身分組歷史紀錄，這是平台限制，不是這支程式的問題。

const fs = require('fs');
const path = require('path');

const STORE_PATH = path.join(__dirname, '..', 'data', 'history.json');
const MAX_EVENTS_PER_USER = 50;

function load() {
  try {
    return JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function save(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2));
}

function recordEvent(guildId, userId, type, detail) {
  const data = load();
  if (!data[guildId]) data[guildId] = {};
  if (!data[guildId][userId]) data[guildId][userId] = { events: [] };

  data[guildId][userId].events.push({
    type,
    detail,
    timestamp: new Date().toISOString(),
  });

  // 只保留最近 N 筆，避免單一使用者的紀錄無限膨脹
  if (data[guildId][userId].events.length > MAX_EVENTS_PER_USER) {
    data[guildId][userId].events =
      data[guildId][userId].events.slice(-MAX_EVENTS_PER_USER);
  }

  save(data);
}

function setJoinedAt(guildId, userId, joinedAt) {
  const data = load();
  if (!data[guildId]) data[guildId] = {};
  if (!data[guildId][userId]) data[guildId][userId] = { events: [] };
  data[guildId][userId].joinedAt = joinedAt;
  save(data);
}

function getUserHistory(guildId, userId) {
  const data = load();
  return data[guildId]?.[userId] || null;
}

module.exports = { recordEvent, setJoinedAt, getUserHistory };
