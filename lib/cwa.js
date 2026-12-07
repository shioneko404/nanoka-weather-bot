'use strict';

const axios = require('axios');
const config = require('../config.json');

const BASE_URL = 'https://opendata.cwa.gov.tw/api/v1/rest/datastore';

const ALL_COUNTIES = Object.values(config.regions).flat();

function regionOf(countyName) {
  return Object.keys(config.regions).find((region) =>
    config.regions[region].includes(countyName)
  );
}

// CWA 新舊版 JSON 欄位大小寫不同（Location / location、StartTime / startTime…），
// 依序找第一個存在的 key。
function pick(obj, ...keys) {
  for (const k of keys) if (obj?.[k] !== undefined) return obj[k];
  return undefined;
}

// 把某時段的 ElementValue 取出單一值（新版是 {Temperature: "20"} 這種具名欄位，
// 舊版是 {value: "20"}）。
function valueOf(t, ...keys) {
  const ev = pick(t, 'ElementValue', 'elementValue');
  const first = Array.isArray(ev) ? ev[0] : ev;
  const v = pick(first, ...keys, 'value');
  return v === undefined || v === '' || v === ' ' || v === '-' ? '—' : v;
}

// 抓「一週縣市天氣預報」（F-D0047-091，逐 12 小時：06-18 白天、18-06 晚上），
// 只留下目標日期（dayOffset：0 = 今天、1 = 明天）當天 06:00 之後開始的兩段。
// 以前用的 36 小時預報（F-C0032-001）只涵蓋未來 36 小時，早上抓的時候根本
// 還沒有「明天晚上」那段，所以只會顯示白天。
async function fetchForecast(dayOffset = 1) {
  const res = await axios.get(`${BASE_URL}/${config.cwaForecastDatasetId}`, {
    params: { Authorization: process.env.CWA_API_KEY },
    timeout: 15000,
  });

  const records = res.data?.records || {};
  const group = (pick(records, 'Locations', 'locations') || [])[0] || {};
  const locations = (pick(group, 'Location', 'location') || []).filter((loc) =>
    ALL_COUNTIES.includes(pick(loc, 'LocationName', 'locationName'))
  );

  // CWA 的時間戳記是台灣當地時間，VPS 主機是 UTC，不能直接用
  // new Date().toISOString() 判斷日期，要先手動轉換成台灣時間再取日期。
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  taipeiNow.setUTCDate(taipeiNow.getUTCDate() + dayOffset);
  const targetStr = taipeiNow.toISOString().slice(0, 10); // YYYY-MM-DD

  return locations.map((loc) => {
    const elements = {};
    for (const el of pick(loc, 'WeatherElement', 'weatherElement') || []) {
      const name = pick(el, 'ElementName', 'elementName');
      // 排除當天 00:00 開始的凌晨時段（早上剛發布時偶爾還會留著），
      // 只要 06 白天 / 18 晚上。
      elements[name] = (pick(el, 'Time', 'time') || []).filter((t) => {
        const start = String(pick(t, 'StartTime', 'startTime'));
        return start.startsWith(targetStr) && Number(start.slice(11, 13)) >= 6;
      });
    }

    const wx = elements['天氣現象'] || elements.Wx || [];
    const pop = elements['12小時降雨機率'] || elements.PoP12h || [];
    const minT = elements['最低溫度'] || elements.MinT || [];
    const maxT = elements['最高溫度'] || elements.MaxT || [];

    const periods = wx.map((w, i) => {
      // 直接讀字串裡的小時（"2026-10-26T18:00:00+08:00" / "2026-10-26 18:00:00"），
      // 避免受主機時區影響。
      const hour = Number(String(pick(w, 'StartTime', 'startTime')).slice(11, 13));
      const label = hour >= 6 && hour < 18 ? '白天' : '晚上';
      const weather = valueOf(w, 'Weather');
      const rain = valueOf(pop[i], 'ProbabilityOfPrecipitation');
      const tMin = valueOf(minT[i], 'MinTemperature');
      const tMax = valueOf(maxT[i], 'MaxTemperature');
      return `${label}：${weather}，降雨機率 ${rain}%，氣溫 ${tMin}°C～${tMax}°C`;
    });

    const county = pick(loc, 'LocationName', 'locationName');
    return {
      county,
      region: regionOf(county),
      lines: periods,
    };
  });
}

// 把 fetchTomorrowForecast() 的扁平清單依 config.regions 定義的順序
// （北部/中部/南部/東部/外離島）分組，同一區內維持縣市原本順序。
function groupByRegion(forecasts) {
  const byCounty = new Map(forecasts.map((f) => [f.county, f]));
  return Object.entries(config.regions).map(([region, counties]) => ({
    region,
    counties: counties.map((c) => byCounty.get(c)).filter(Boolean),
  }));
}

// 抓「陸上/海上颱風警報」（W-C0034-001）。這個資料集只有在氣象署「實際
// 針對台灣發布警報」時才有內容，跟「西太平洋所有活動中的颱風清單」
// （W-C0034-005）不同——後者不管颱風有沒有威脅台灣都會列出來，容易誤發警報。
//
// 回傳 null 表示目前沒有針對台灣的有效颱風警報（含「已解除」的情況）。
// 回傳物件表示目前有效的警報內容。
async function fetchTyphoonAlert() {
  const res = await axios.get(`${BASE_URL}/${config.cwaTyphoonDatasetId}`, {
    params: { Authorization: process.env.CWA_API_KEY },
    timeout: 15000,
  });

  const infoList = res.data?.records?.info || [];
  if (infoList.length === 0) return null;

  // 取最新一筆（依 onset 時間排序）
  const latest = [...infoList].sort(
    (a, b) => new Date(b.onset) - new Date(a.onset)
  )[0];

  if (!latest || latest.headline?.includes('解除')) return null;
  if (!latest.headline?.includes('警報')) return null;

  const sections = latest.description?.section || [];
  const fullText = sections.map((s) => `**${s.title}**\n${s.value}`).join('\n\n');

  // 從「命名與位置」段落嘗試抓出颱風中英文名稱，抓不到就用 headline 代替。
  const nameSection = sections.find((s) => s.title === '命名與位置')?.value || '';
  const nameMatch = nameSection.match(/([一-龥]{2,4})[，,、].{0,4}國際命名\s*([A-Za-z\-]+)/);
  const displayName = nameMatch
    ? `${nameMatch[1]}（${nameMatch[2]}）`
    : latest.headline;

  return {
    // 用 onset 當這次警報事件的唯一 key，同一次警報事件重複巡檢時視為同一個
    key: latest.onset,
    headline: latest.headline,
    displayName,
    fullText: fullText.slice(0, 3500),
  };
}

module.exports = {
  fetchForecast,
  fetchTomorrowForecast: () => fetchForecast(1),
  fetchTyphoonAlert,
  groupByRegion,
};
