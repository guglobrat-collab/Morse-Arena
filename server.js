require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const TelegramBot = require('node-telegram-bot-api');

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const BOT_USERNAME = (process.env.BOT_USERNAME || '').replace(/^@/, '');
const CHANNEL_USERNAME = process.env.CHANNEL_USERNAME || '';
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://morse-arena.onrender.com';
const VIP_STARS_PRICE = Number(process.env.VIP_STARS_PRICE || 150);
const VIP_DURATION_MS = 90 * 24 * 60 * 60 * 1000; // 3 месяца (90 дней)

/* ================= ЛОКАЛЬНАЯ БД (database.json) ================= */
const DB_FILE = path.join(__dirname, 'database.json');
let db = { users: {} };

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (!db.users) db.users = {};
    }
  } catch (e) {
    console.error('Ошибка чтения БД:', e.message);
  }
}
function saveDb() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}
loadDb();

function checkUserVip(user) {
  if (user.isVip && user.vipExpiresAt && Date.now() >= user.vipExpiresAt) {
    user.isVip = false;
    user.vipExpiresAt = null;
    if (user.theme === 'theme-cyber') user.theme = '';
    saveDb();
  }
  return user;
}

function getOrCreateUser(tgUser, refBy = null) {
  const id = String(tgUser.id);
  if (!db.users[id]) {
    db.users[id] = {
      id,
      name: tgUser.first_name || 'Радист',
      avatar: (tgUser.first_name || 'Р')[0].toUpperCase(),
      photoUrl: tgUser.photo_url || '',
      coins: 350,
      mmr: 0,
      wins: 0,
      wordsCompleted: 0,
      isVip: false,
      vipExpiresAt: null,
      theme: '',
      unlockedThemes: [''],
      sponsorClaimed: false,
      referredBy: null,
      referrals: [],
      achievements: {},
      achProgress: { referrals: 0 },
      regDate: new Date().toLocaleDateString('ru-RU')
    };

    if (refBy && refBy !== id && db.users[refBy]) {
      db.users[id].referredBy = refBy;
      const inviter = db.users[refBy];
      if (!inviter.referrals.some(r => r.id === id)) {
        inviter.referrals.unshift({
          id,
          name: db.users[id].name,
          avatar: db.users[id].avatar,
          mmr: 0
        });
        inviter.coins += 70;
        inviter.achProgress.referrals = inviter.referrals.length;
      }
    }
    saveDb();
  } else {
    db.users[id].name = tgUser.first_name || db.users[id].name;
    db.users[id].photoUrl = tgUser.photo_url || db.users[id].photoUrl;
    checkUserVip(db.users[id]);
  }
  return db.users[id];
}

/* ================= ПРОВЕРКА ПОДПИСИ TELEGRAM initData ================= */
function verifyTelegramInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');

  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  if (expectedHash !== hash) return null;
  const userJson = params.get('user');
  const startParam = params.get('start_param') || '';
  return {
    user: userJson ? JSON.parse(userJson) : null,
    startParam
  };
}

/* ================= TELEGRAM БОТ + ОПЛАТА STARS (VIP 3 МЕСЯЦА) ================= */
let bot = null;
if (BOT_TOKEN && BOT_TOKEN !== 'СЮДА_ТОКЕН_ОТ_BOTFATHER') {
  bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/^\/start(?:\s+(.+))?/, (msg, match) => {
    const chatId = msg.chat.id;
    const startPayload = (match && match[1] ? match[1] : '').trim();
    const refMatch = startPayload.match(/^ref_(.+)$/);

    if (msg.from) {
      getOrCreateUser(msg.from, refMatch ? refMatch[1] : null);
    }

    bot.sendMessage(
      chatId,
      '📡 *Морзе Арена* — тренируй скорость азбуки Морзе, соревнуйся в рейтинге и зови друзей!',
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: 'Играть 📡', web_app: { url: WEBAPP_URL } }]]
        }
      }
    ).catch(console.error);
  });

  bot.on('pre_checkout_query', (query) => {
    bot.answerPreCheckoutQuery(query.id, true).catch(console.error);
  });

  bot.on('message', (msg) => {
    if (msg.successful_payment) {
      const payload = msg.successful_payment.invoice_payload;
      if (payload && payload.startsWith('vip_')) {
        const userId = payload.replace('vip_', '');
        const user = db.users[userId];
        if (user) {
          const baseTime = (user.isVip && user.vipExpiresAt && user.vipExpiresAt > Date.now())
            ? user.vipExpiresAt
            : Date.now();
          user.isVip = true;
          user.vipExpiresAt = baseTime + VIP_DURATION_MS;
          if (!user.achievements.vip) {
            user.achievements.vip = true;
            user.coins += 200;
          }
          saveDb();
          const expStr = new Date(user.vipExpiresAt).toLocaleDateString('ru-RU');
          bot.sendMessage(msg.chat.id, `👑 VIP-статус «Флагман Эфира» активирован на 3 месяца (до ${expStr})!`);
        }
      }
    }
  });
}

/* ================= EXPRESS API ================= */
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/api/auth', (req, res) => {
  const { initData, devUserId } = req.body;
  let tgUser = null;
  let refBy = null;

  const verified = verifyTelegramInitData(initData);
  if (verified && verified.user) {
    tgUser = verified.user;
    if (verified.startParam.startsWith('ref_')) {
      refBy = verified.startParam.replace('ref_', '');
    }
  } else if (devUserId) {
    tgUser = { id: String(devUserId), first_name: 'Dev_PC' };
  } else {
    return res.status(401).json({ error: 'Неверная подпись Telegram' });
  }

  const user = getOrCreateUser(tgUser, refBy);
  res.json({
    user,
    config: {
      botUsername: BOT_USERNAME,
      channelUsername: CHANNEL_USERNAME,
      vipStarsPrice: VIP_STARS_PRICE
    }
  });
});

app.post('/api/sync', (req, res) => {
  const { userId, patch } = req.body;
  const user = db.users[String(userId)];
  if (!user) return res.status(404).json({ error: 'Игрок не найден' });

  const allowed = [
    'coins', 'mmr', 'wins', 'wordsCompleted', 'theme', 'unlockedThemes',
    'achievements', 'achProgress', 'lastDailyClaimDay', 'practiceCompletedCount',
    'practiceBonusClaimed', 'practiceStartTime', 'interceptsSolved', 'blindWordsSolved'
  ];
  for (const key of allowed) {
    if (patch && patch[key] !== undefined) user[key] = patch[key];
  }
  checkUserVip(user);
  saveDb();
  res.json({ ok: true, user });
});

app.get('/api/top', (req, res) => {
  const list = Object.values(db.users)
    .map(checkUserVip)
    .sort((a, b) => b.mmr - a.mmr)
    .slice(0, 100)
    .map(u => ({ id: u.id, name: u.name, avatar: u.avatar, mmr: u.mmr, vip: u.isVip }));
  res.json({ top: list });
});

app.post('/api/check-channel', async (req, res) => {
  const { userId } = req.body;
  const user = db.users[String(userId)];
  if (!user) return res.status(404).json({ error: 'Игрок не найден' });
  if (user.sponsorClaimed) return res.json({ ok: false, message: 'Награда уже получена' });
  if (!bot || !CHANNEL_USERNAME) return res.json({ ok: false, message: 'Бот или канал не настроены в .env' });

  try {
    const member = await bot.getChatMember(CHANNEL_USERNAME, Number(userId));
    const valid = ['member', 'administrator', 'creator'].includes(member.status);
    if (!valid) return res.json({ ok: false, message: 'Вы ещё не подписались на канал!' });

    user.sponsorClaimed = true;
    user.coins += 100;
    if (!user.achievements.channel) {
      user.achievements.channel = true;
      user.coins += 45;
    }
    saveDb();
    res.json({ ok: true, user });
  } catch (e) {
    res.json({ ok: false, message: 'Ошибка проверки канала (проверьте права бота)' });
  }
});

app.post('/api/create-vip-invoice', async (req, res) => {
  const { userId } = req.body;
  if (!bot) return res.status(500).json({ error: 'Бот не настроен в .env' });

  try {
    const link = await bot.createInvoiceLink(
      'VIP «Флагман Эфира» (3 месяца)',
      'Стиль Киберпанк, корона, +200 монет и повышенные награды на 90 дней',
      `vip_${userId}`,
      '',
      'XTR',
      [{ label: 'VIP на 3 месяца', amount: VIP_STARS_PRICE }]
    );
    res.json({ invoiceLink: link });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ================= ЖИВОЙ PvP ЧЕРЕЗ WEBSOCKETS ================= */
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let waitingQueue = [];
const activeRooms = new Map();

function sendWs(ws, data) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));
}

wss.on('connection', (ws) => {
  ws.userId = null;
  ws.roomId = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'find_match') {
      ws.userId = String(msg.userId);
      ws.playerMeta = { id: ws.userId, name: msg.name, mmr: msg.mmr || 0, avatar: msg.avatar || 'Р' };

      const oppIndex = waitingQueue.findIndex(item => item.ws !== ws && item.ws.readyState === 1);
      if (oppIndex !== -1) {
        const opponent = waitingQueue.splice(oppIndex, 1)[0];
        clearTimeout(opponent.fallbackTimer);

        const roomId = `room_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        ws.roomId = roomId;
        opponent.ws.roomId = roomId;

        activeRooms.set(roomId, { p1: ws, p2: opponent.ws });

        sendWs(ws, { type: 'match_found', roomId, opponent: opponent.ws.playerMeta });
        sendWs(opponent.ws, { type: 'match_found', roomId, opponent: ws.playerMeta });
      } else {
        const entry = {
          ws,
          fallbackTimer: setTimeout(() => {
            waitingQueue = waitingQueue.filter(item => item.ws !== ws);
            sendWs(ws, { type: 'fallback_bot' });
          }, 6000)
        };
        waitingQueue.push(entry);
      }
    }

    if (msg.type === 'cancel_search') {
      waitingQueue = waitingQueue.filter(item => {
        if (item.ws === ws) clearTimeout(item.fallbackTimer);
        return item.ws !== ws;
      });
    }

    if (msg.type === 'score_update' && ws.roomId) {
      const room = activeRooms.get(ws.roomId);
      if (!room) return;
      const rival = room.p1 === ws ? room.p2 : room.p1;
      sendWs(rival, { type: 'opponent_score', score: msg.score });

      if (msg.score >= 1200) {
        sendWs(ws, { type: 'match_end', win: true, reason: 'normal' });
        sendWs(rival, { type: 'match_end', win: false, reason: 'normal' });
        activeRooms.delete(ws.roomId);
        ws.roomId = null;
        rival.roomId = null;
      }
    }
  });

  ws.on('close', () => {
    waitingQueue = waitingQueue.filter(item => {
      if (item.ws === ws) clearTimeout(item.fallbackTimer);
      return item.ws !== ws;
    });

    if (ws.roomId && activeRooms.has(ws.roomId)) {
      const room = activeRooms.get(ws.roomId);
      const rival = room.p1 === ws ? room.p2 : room.p1;
      sendWs(rival, { type: 'match_end', win: true, reason: 'opponent_disconnect' });
      activeRooms.delete(ws.roomId);
      if (rival) rival.roomId = null;
    }
  });
});

server.listen(PORT, () => {
  console.log(`📡 Сервер Морзе Арены запущен: http://localhost:${PORT}`);
});
