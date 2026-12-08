'use strict';

require('dotenv').config();
// 魔女聊天的共用設定（Gemini 金鑰等）放在另一個檔案，.env 的 WITCH_CHAT_ENV 指向它
if (process.env.WITCH_CHAT_ENV) require('dotenv').config({ path: process.env.WITCH_CHAT_ENV });
const cron = require('node-cron');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  SlashCommandBuilder,
  PermissionsBitField,
  PermissionFlagsBits,
  ChannelType,
  InteractionContextType,
  REST,
  Routes,
} = require('discord.js');

const config = require('./config.json');
const { fetchForecast, fetchTyphoonAlert, groupByRegion } = require('./lib/cwa');
const { resolveAlertToSend } = require('./lib/typhoonState');
const { getGuildConfig, setGuildConfig } = require('./lib/guildStore');
const {
  recordEvent,
  setJoinedAt,
  getUserHistory,
} = require('./lib/historyStore');

const { createWitchChat } = require('./lib/witchChat');

// 魔女聊天：有填 Gemini 金鑰才要求 GuildMessages＋MessageContent（被 @ 或回覆時讀對話）
const chatOn = Boolean(process.env.GEMINI_CHAT_API_KEY);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // 特權 intent，Developer Portal 要開並 Save
    ...(chatOn ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : []),
  ],
});
const chat = createWitchChat(client, { dir: __dirname });

function applyPresence() {
  try {
    client.user?.setPresence({ status: 'online', activities: [] });
  } catch (err) {
    console.error('setPresence failed:', err.message);
  }
}

// --- 過去能力：記錄成員異動 ---------------------------------------------------

// 機器人上線後只會記到「之後發生」的暱稱/身分組異動，這是 Discord API 本身
// 的限制，沒辦法回溯。但「加入時間」Discord 本身還留著，可以在啟動時把現有
// 成員的加入時間補齊，之後 /nanoka-lookup 至少不會查不到這一項。
async function backfillJoinDates() {
  for (const guild of client.guilds.cache.values()) {
    try {
      const members = await guild.members.fetch();
      for (const member of members.values()) {
        setJoinedAt(guild.id, member.id, member.joinedAt?.toISOString());
      }
      console.log(`已補齊 ${guild.name} 共 ${members.size} 位成員的加入時間`);
    } catch (err) {
      console.error(`補齊 ${guild.name} 成員加入時間失敗：`, err.message);
    }
  }
}

client.on('guildMemberAdd', (member) => {
  setJoinedAt(member.guild.id, member.id, member.joinedAt?.toISOString());
});

client.on('guildMemberUpdate', (oldMember, newMember) => {
  if (oldMember.nickname !== newMember.nickname) {
    recordEvent(newMember.guild.id, newMember.id, 'nickname', {
      from: oldMember.nickname || oldMember.user.username,
      to: newMember.nickname || newMember.user.username,
    });
  }

  const oldRoles = new Set(oldMember.roles.cache.keys());
  const newRoles = new Set(newMember.roles.cache.keys());

  for (const roleId of newRoles) {
    if (!oldRoles.has(roleId)) {
      const role = newMember.guild.roles.cache.get(roleId);
      recordEvent(newMember.guild.id, newMember.id, 'role_add', {
        roleName: role?.name || roleId,
      });
    }
  }
  for (const roleId of oldRoles) {
    if (!newRoles.has(roleId)) {
      const role = oldMember.guild.roles.cache.get(roleId);
      recordEvent(newMember.guild.id, newMember.id, 'role_remove', {
        roleName: role?.name || roleId,
      });
    }
  }
});

function formatHistory(history) {
  if (!history) return '沒有任何紀錄（機器人上線後這個人沒有異動過，或從未加入過）。';

  const lines = [];
  if (history.joinedAt) {
    lines.push(`加入時間：${new Date(history.joinedAt).toLocaleString('zh-TW')}`);
  }

  const events = history.events || [];
  if (events.length === 0) {
    lines.push('尚無暱稱/身分組異動紀錄。');
  } else {
    lines.push('', '── 異動紀錄（最近 50 筆）──');
    for (const e of events.slice(-20).reverse()) {
      const time = new Date(e.timestamp).toLocaleString('zh-TW');
      if (e.type === 'nickname') {
        lines.push(`[${time}] 暱稱變更：${e.detail.from} → ${e.detail.to}`);
      } else if (e.type === 'role_add') {
        lines.push(`[${time}] 新增身分組：${e.detail.roleName}`);
      } else if (e.type === 'role_remove') {
        lines.push(`[${time}] 移除身分組：${e.detail.roleName}`);
      }
    }
  }
  return lines.join('\n');
}

// --- 未來能力：天氣預報 + 颱風警報 -------------------------------------------

const FORECAST_MAX_ATTEMPTS = 3;
const FORECAST_RETRY_DELAY_MS = 60_000;

// --- 每個伺服器各自的天氣頻道 -------------------------------------------------
// 管理員用 /nanoka-setup 設定；沒設定過的伺服器不會收到預報。
// 向下相容：config.json 的 weatherChannelId 只適用於「那個頻道所在的伺服器」
// （最早部署的伺服器），而且維持原本颱風警報會 @everyone 的行為。
function resolveWeather(guildId) {
  const g = getGuildConfig(guildId);
  if (g.weatherDisabled) return null;
  if (g.weatherChannelId) {
    return { channelId: g.weatherChannelId, typhoonPing: Boolean(g.typhoonPing) };
  }
  const legacy = config.weatherChannelId
    ? client.channels.cache.get(config.weatherChannelId)
    : null;
  if (legacy && legacy.guildId === guildId) {
    return { channelId: config.weatherChannelId, typhoonPing: true, legacy: true };
  }
  return null;
}

// 回傳 [{ guild, channelId, typhoonPing }]；onlyGuildId 有值時只回傳那個伺服器。
function weatherTargets(onlyGuildId) {
  const targets = [];
  for (const guild of client.guilds.cache.values()) {
    if (onlyGuildId && guild.id !== onlyGuildId) continue;
    const w = resolveWeather(guild.id);
    if (w) targets.push({ guild, ...w });
  }
  return targets;
}

// 發到指定伺服器的頻道；頻道不存在、不屬於該伺服器或沒權限都回傳錯誤訊息，不丟例外。
async function sendToGuildChannel(guild, channelId, payload) {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return '找不到天氣頻道（可能被刪掉了），請重新 /nanoka-setup';
  try {
    await channel.send(payload);
    return null;
  } catch (err) {
    return `發送失敗：${err.message}`;
  }
}

// CWA 的預報資料集會定時更新，
// 如果我們的排程時間跟 CWA 更新的瞬間太接近，偶爾會抓到「天氣現象已經更新、
// 但溫度/降雨機率還沒跟著更新」的過渡狀態，導致抓到的資料缺溫度。
// 所以發布前先檢查，缺溫度就等 1 分鐘讓 CWA 資料穩定再重抓，最多重試幾次，
// 真的抓不到就放棄這次（不會發出缺資料的預報）。
// dayOffset：0 = 今日預報、1 = 明日預報。
async function buildForecastEmbed(dayOffset) {
  const dayLabel = dayOffset === 0 ? '今日' : '明日';
  for (let attempt = 1; attempt <= FORECAST_MAX_ATTEMPTS; attempt++) {
    const forecasts = await fetchForecast(dayOffset);
    const grouped = groupByRegion(forecasts);

    const hasTemperature = grouped.some(({ counties }) =>
      counties.some((c) => c.lines.some((line) => line.includes('°C')))
    );
    if (hasTemperature) {
      const embed = new EmbedBuilder()
        .setColor(config.forecastColor)
        .setTitle(
          dayOffset === 0 ? config.todayForecastTitle : config.forecastTitle
        );
      for (const { region, counties } of grouped) {
        if (counties.length === 0) continue;
        const text = counties
          .map((c) => `**${c.county}**\n${c.lines.join('\n')}`)
          .join('\n\n');
        embed.addFields({ name: `── ${region} ──`, value: text.slice(0, 1024) });
      }
      return embed;
    }

    console.error(`${dayLabel}天氣預報缺少溫度資料（第 ${attempt} 次嘗試）`);
    if (attempt < FORECAST_MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, FORECAST_RETRY_DELAY_MS));
    }
  }
  console.error(
    `已重試 ${FORECAST_MAX_ATTEMPTS} 次仍缺溫度資料，放棄本次發布，需人工檢查 CWA API`
  );
  return null;
}

// 回傳錯誤訊息陣列（空陣列 = 全部成功）。
async function postDailyForecast(dayOffset = 1, onlyGuildId = null) {
  const dayLabel = dayOffset === 0 ? '今日' : '明日';
  const targets = weatherTargets(onlyGuildId);
  if (targets.length === 0) return ['這個伺服器還沒設定天氣頻道，請先 /nanoka-setup weather'];
  try {
    const embed = await buildForecastEmbed(dayOffset);
    if (!embed) return ['氣象署資料暫時不完整（缺溫度），這次先不發布，請稍後再試'];

    const errors = [];
    for (const t of targets) {
      const err = await sendToGuildChannel(t.guild, t.channelId, { embeds: [embed] });
      if (err) {
        console.error(`發布${dayLabel}天氣預報到 ${t.guild.name}(${t.guild.id}) 失敗：${err}`);
        errors.push(err);
      }
    }
    console.log(`已發布${dayLabel}天氣預報到 ${targets.length - errors.length}/${targets.length} 個伺服器`);
    return errors;
  } catch (err) {
    console.error('發布天氣預報失敗：', err.message);
    return [`發布失敗：${err.message}`];
  }
}

async function checkTyphoon() {
  try {
    const alert = await fetchTyphoonAlert();
    const toSend = resolveAlertToSend(alert);
    if (!toSend) return;

    const embed = new EmbedBuilder()
      .setColor(config.typhoonColor)
      .setTitle(config.typhoonTitle)
      .setDescription(
        `**${toSend.displayName}**\n(將持續提醒到警報解除為止)\n\n${toSend.fullText}`
      );

    for (const t of weatherTargets()) {
      const payload = t.typhoonPing
        ? { content: '@everyone', embeds: [embed], allowedMentions: { parse: ['everyone'] } }
        : { embeds: [embed], allowedMentions: { parse: [] } };
      const err = await sendToGuildChannel(t.guild, t.channelId, payload);
      if (err) console.error(`颱風警報發到 ${t.guild.name}(${t.guild.id}) 失敗：${err}`);
    }
    console.log(`已發布颱風警報：${toSend.displayName}`);
  } catch (err) {
    console.error('檢查颱風警報失敗：', err.message);
  }
}

// --- 斜線指令 -----------------------------------------------------------------

const commands = [
  new SlashCommandBuilder()
    .setName('nanoka-setup')
    .setDescription('設定奈葉香在這個伺服器發天氣預報/颱風警報的頻道（需要管理伺服器權限）')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('weather')
        .setDescription('指定天氣頻道：每天 06:00 今日預報、21:00 明日預報，有颱風警報時也發在這裡')
        .addChannelOption((o) =>
          o
            .setName('頻道')
            .setDescription('要發天氣預報的文字頻道')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true)
        )
        .addBooleanOption((o) =>
          o
            .setName('颱風警報標註全體')
            .setDescription('颱風警報要不要 @everyone（預設不要）')
        )
    )
    .addSubcommand((s) =>
      s.setName('off').setDescription('停止在這個伺服器發天氣預報和颱風警報')
    )
    .addSubcommand((s) =>
      s.setName('status').setDescription('查看這個伺服器目前的天氣頻道設定')
    ),
  new SlashCommandBuilder()
    .setName('nanoka-lookup')
    .setDescription('查詢成員的加入時間與異動紀錄（僅限管理員）')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName('成員id')
        .setDescription('要查詢的成員 Discord ID（可查已離開伺服器的人）')
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName('nanoka-weather-test')
    .setDescription('立刻在這個伺服器的天氣頻道發一次預報，不用等排程（僅限管理員）')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) =>
      o
        .setName('日期')
        .setDescription('要發今日還是明日預報（預設明日）')
        .addChoices(
          { name: '今日', value: 'today' },
          { name: '明日', value: 'tomorrow' }
        )
    ),
];

async function registerCommands() {
  try {
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), {
      body: commands.map((c) => c.toJSON()),
    });
    console.log('已註冊斜線指令：/nanoka-setup /nanoka-lookup /nanoka-weather-test');
  } catch (err) {
    console.error('註冊指令失敗：', err.message);
  }
}

function isAdmin(member) {
  return Boolean(
    member?.permissions?.has(PermissionsBitField.Flags.ManageGuild)
  );
}

async function handleSetup(interaction) {
  const sub = interaction.options.getSubcommand();

  if (sub === 'weather') {
    const channel = interaction.options.getChannel('頻道', true);
    const ping = interaction.options.getBoolean('颱風警報標註全體') ?? false;
    const me = interaction.guild.members.me;
    const perms = channel.permissionsFor(me);
    const need = [
      [PermissionFlagsBits.ViewChannel, '檢視頻道'],
      [PermissionFlagsBits.SendMessages, '傳送訊息'],
      [PermissionFlagsBits.EmbedLinks, '嵌入連結'],
    ];
    const missing = need.filter(([p]) => !perms?.has(p)).map(([, n]) => n);
    if (missing.length > 0) {
      return interaction.reply({
        content: `我在 ${channel} 缺少這些權限：${missing.join('、')}。請先調整頻道權限再設定一次。`,
        ephemeral: true,
      });
    }
    setGuildConfig(interaction.guildId, {
      weatherChannelId: channel.id,
      typhoonPing: ping,
      weatherDisabled: false,
    });
    const pingNote =
      ping && !perms.has(PermissionFlagsBits.MentionEveryone)
        ? '\n⚠️ 我沒有「提及 @everyone」權限，颱風警報的 @everyone 不會真的通知到大家。'
        : '';
    return interaction.reply({
      content:
        `✅ 天氣頻道設為 ${channel}。\n` +
        `每天 06:00 發今日預報、21:00 發明日預報（台灣時間），有颱風警報時也會發在這裡` +
        `（${ping ? '會' : '不會'} @everyone）。\n用 \`/nanoka-weather-test\` 可以馬上試發一次。` +
        pingNote,
      ephemeral: true,
    });
  }

  if (sub === 'off') {
    setGuildConfig(interaction.guildId, { weatherChannelId: '', weatherDisabled: true });
    return interaction.reply({
      content: '已停止在這個伺服器發天氣預報和颱風警報。要恢復請用 `/nanoka-setup weather`。',
      ephemeral: true,
    });
  }

  // status
  const w = resolveWeather(interaction.guildId);
  return interaction.reply({
    content: w
      ? `天氣頻道：<#${w.channelId}>\n颱風警報 @everyone：${w.typhoonPing ? '會' : '不會'}`
      : '這個伺服器還沒設定天氣頻道。用 `/nanoka-setup weather` 設定。',
    ephemeral: true,
  });
}

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (!['nanoka-setup', 'nanoka-lookup', 'nanoka-weather-test'].includes(interaction.commandName)) return;

  if (!interaction.inGuild()) {
    return interaction.reply({ content: '這個指令只能在伺服器裡使用。', ephemeral: true });
  }
  if (!isAdmin(interaction.member)) {
    return interaction.reply({
      content: '這個指令需要「管理伺服器」權限才能使用。',
      ephemeral: true,
    });
  }

  if (interaction.commandName === 'nanoka-setup') {
    return handleSetup(interaction);
  }

  if (interaction.commandName === 'nanoka-weather-test') {
    await interaction.deferReply({ ephemeral: true });
    const day = interaction.options.getString('日期') ?? 'tomorrow';
    const errors = await postDailyForecast(day === 'today' ? 0 : 1, interaction.guildId);
    return interaction.editReply(
      errors.length === 0 ? '✅ 已發布測試預報。' : `❌ ${errors.join('\n')}`
    );
  }

  const targetId = interaction.options.getString('成員id', true).trim();

  if (!/^\d{15,25}$/.test(targetId)) {
    return interaction.reply({
      content: '這不是有效的 Discord ID（純數字，通常 17～20 位）。',
      ephemeral: true,
    });
  }

  const targetUser = await client.users.fetch(targetId).catch(() => null);
  const history = getUserHistory(interaction.guildId, targetId);

  const embed = new EmbedBuilder()
    .setColor(config.forecastColor)
    .setTitle(`查詢紀錄：${targetUser ? targetUser.tag : targetId}`)
    .setDescription(formatHistory(history));

  return interaction.reply({ embeds: [embed], ephemeral: true });
});

// --- 魔女聊天（只在開放的伺服器、被 @ 或被回覆時）------------------------------
client.on('messageCreate', (message) => {
  chat.handle(message);
});

client.once('clientReady', async () => {
  console.log(`黒部ナノカ 已登入：${client.user.tag}`);
  applyPresence();
  await registerCommands();
  await backfillJoinDates();

  // node-cron 會把觸發時間的 Date 物件當第一個參數傳給 callback；
  // postDailyForecast 的參數是日期偏移和重試次數，不能直接把它當 callback 傳，
  // 否則 Date 物件會蓋掉參數。
  // VPS 主機是 UTC，天氣預報和颱風警報排程要明確指定台灣時區。
  const tz = { timezone: config.forecastTimezone };
  cron.schedule(config.todayForecastCronTime, () => postDailyForecast(0), tz);
  cron.schedule(config.tomorrowForecastCronTime, () => postDailyForecast(1), tz);
  cron.schedule(config.typhoonCheckCronTime, () => checkTyphoon(), tz);
  console.log('已排程：每日天氣預報 + 颱風警報巡檢');
});

client.login(process.env.DISCORD_TOKEN);
