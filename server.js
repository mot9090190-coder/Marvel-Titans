const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true, methods: ['GET', 'POST'] },
  pingInterval: 12000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});
app.use(express.json({ limit: '32kb' }));
app.use(express.static(__dirname, { extensions: ['html'] }));
app.get('/healthz', (_req, res) => res.json({ ok: true, game: 'FuzzyJine 3D', rooms: rooms.size }));
app.get('/api/status', (_req, res) => res.json({ online: true, rooms: rooms.size, ai: Boolean(process.env.DEEPSEEK_API_KEY) }));

const rooms = new Map();
const histories = new Map();
const rate = new Map();
let globalAiLast = 0;
let aiWindowStart = Date.now();
let aiCallsThisHour = 0;
const AI_HOURLY_LIMIT = 80;
const BOT_NAMES = ['Bumble', 'Noodle', 'Pogo', 'Mango', 'Wobble', 'Tiko', 'Bop'];
const clean = (v, n = 24) => String(v ?? '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, n);
const roomCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();

function roomSummary(room) {
  return { code: room.code, count: room.players.size, hostId: room.hostId, settings: room.settings, players: [...room.players.values()].map(p => ({ id: p.id, name: p.name })) };
}
function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (room) {
    room.players.delete(socket.id);
    room.snapshots?.delete(socket.id);
    const combined = new Map();
    for (const snapshot of room.snapshots?.values() || []) for (const player of snapshot) combined.set(player.id, player);
    room.state = { players: [...combined.values()].slice(0, 24), props: room.propsState || [], settings: room.settings, sentAt: Date.now() };
    io.to(code).emit('game:state', room.state);
    socket.to(code).emit('game:player-left', { id: socket.id });
    if (!room.players.size) {
      rooms.delete(code);
      histories.delete(code);
    } else if (room.hostId === socket.id) {
      room.hostId = room.players.keys().next().value;
      io.to(code).emit('game:host', { hostId: room.hostId });
    }
  }
  socket.leave(code);
  socket.data.roomCode = null;
}

io.on('connection', socket => {
  socket.on('game:create', ({ name, map, mode, bots } = {}, ack = () => {}) => {
    leaveRoom(socket);
    let code = roomCode();
    while (rooms.has(code)) code = roomCode();
    const validMaps = ['lifts', 'tower', 'ring', 'reactor', 'trucks', 'subway', 'wheel', 'containers', 'blimp', 'billboard', 'girders', 'buoy', 'grind', 'incinerator', 'chutes', 'vents', 'gondola', 'crane', 'trawler'], validModes = ['melee', 'gang', 'survival', 'last', 'soccer'];
    const room = { code, hostId: socket.id, players: new Map(), snapshots: new Map(), state: null, propsState: [], settings: { map: validMaps.includes(map) ? map : 'lifts', mode: validModes.includes(mode) ? mode : 'melee', bots: Math.max(0, Math.min(7, Number.isFinite(Number(bots)) ? Math.floor(Number(bots)) : 5)) }, createdAt: Date.now() };
    rooms.set(code, room);
    joinRoom(socket, room, name, ack);
  });

  socket.on('game:join', ({ code, name } = {}, ack = () => {}) => {
    const room = rooms.get(clean(code, 12).toUpperCase());
    if (!room) return ack({ ok: false, error: 'Комната не найдена. Проверь код.' });
    if (room.players.size >= 8) return ack({ ok: false, error: 'Комната заполнена (максимум 8 игроков).' });
    leaveRoom(socket);
    joinRoom(socket, room, name, ack);
  });

  function joinRoom(socket, room, name, ack) {
    const player = { id: socket.id, name: clean(name, 16) || 'Player', joinedAt: Date.now() };
    room.players.set(socket.id, player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    ack({ ok: true, code: room.code, hostId: room.hostId, players: roomSummary(room).players, settings: room.settings, state: room.state });
    socket.to(room.code).emit('game:player-joined', player);
    socket.emit('game:room', roomSummary(room));
  }

  socket.on('game:state', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !payload || !Array.isArray(payload.players)) return;
    // Each player publishes their local snapshot; the host also includes its locally simulated bots.
    const players = payload.players.slice(0, 16).map(p => ({
      id: clean(p.id, 32), name: clean(p.name, 16), x: finite(p.x), y: finite(p.y), z: finite(p.z),
      qx: finite(p.qx), qy: finite(p.qy), qz: finite(p.qz), qw: finite(p.qw), alive: p.alive !== false,
      bot: Boolean(p.bot), color: Math.max(0, Math.min(0xffffff, Number(p.color) || 0x888888)),
      rig: Array.isArray(p.rig) ? p.rig.slice(0, 16).map(r => ({ x: finite(r.x), y: finite(r.y), z: finite(r.z), qx: finite(r.qx), qy: finite(r.qy), qz: finite(r.qz), qw: finite(r.qw) })) : []
    }));
    room.snapshots.set(socket.id, players);
    if (socket.id === room.hostId && Array.isArray(payload.props)) room.propsState = payload.props.slice(0, 64).map(p => ({ id: clean(p.id, 32), x: finite(p.x), y: finite(p.y), z: finite(p.z), qx: finite(p.qx), qy: finite(p.qy), qz: finite(p.qz), qw: finite(p.qw) })).filter(p => p.id);
    const combined = new Map();
    for (const snapshot of room.snapshots.values()) for (const player of snapshot) combined.set(player.id, player);
    room.state = { players: [...combined.values()].slice(0, 24), props: room.propsState || [], settings: room.settings, sentAt: Date.now() };
    socket.to(code).volatile.emit('game:state', room.state);
  });

  socket.on('game:attack', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    const targetId = clean(payload?.targetId, 32);
    if (!targetId || targetId === socket.id || !room.state?.players?.some(p => p.id === targetId)) return;
    const now = Date.now();
    if (now - (socket.data.lastGameAttack || 0) < 120) return;
    socket.data.lastGameAttack = now;
    const dx = finite(payload?.dx), dz = finite(payload?.dz);
    const length = Math.hypot(dx, dz) || 1;
    io.to(code).emit('game:attack', { from: socket.id, targetId, dx: dx / length, dz: dz / length });
  });

  socket.on('game:prop-impulse', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || socket.id === room.hostId) return;
    const id = clean(payload?.id, 32);
    if (!id || !room.propsState?.some(p => p.id === id)) return;
    const now = Date.now();
    if (now - (socket.data.lastPropImpulse || 0) < 140) return;
    socket.data.lastPropImpulse = now;
    const dx = finite(payload?.dx), dy = finite(payload?.dy), dz = finite(payload?.dz);
    const length = Math.hypot(dx, dy, dz) || 1;
    io.to(room.hostId).emit('game:prop-impulse', { id, dx: dx / length, dy: dy / length, dz: dz / length });
  });

  socket.on('game:prop-grab', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || socket.id === room.hostId) return;
    const id = clean(payload?.id, 32), action = payload?.action === 'release' ? 'release' : 'grab';
    if (!id || (action === 'grab' && !room.propsState?.some(p => p.id === id))) return;
    const now = Date.now();
    if (action === 'grab' && now - (socket.data.lastPropGrab || 0) < 100) return;
    if (action === 'grab') socket.data.lastPropGrab = now;
    io.to(room.hostId).emit('game:prop-grab', { from: socket.id, id, action });
  });

  socket.on('game:player-grab', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    const targetId = clean(payload?.targetId, 32), action = payload?.action === 'release' ? 'release' : 'grab';
    if (!targetId || targetId === socket.id) return;
    const isPlayer = room.players.has(targetId), isBot = room.state?.players?.some(p => p.id === targetId && p.bot);
    if (action === 'grab' && (!isPlayer && !isBot || !room.state?.players?.some(p => p.id === socket.id))) return;
    if (action === 'release' && !isPlayer && !targetId.startsWith('bot')) return;
    const now = Date.now();
    if (action === 'grab' && now - (socket.data.lastPlayerGrab || 0) < 100) return;
    if (action === 'grab') socket.data.lastPlayerGrab = now;
    io.to(isPlayer ? targetId : room.hostId).emit('game:player-grab', { from: socket.id, targetId, action });
  });

  socket.on('game:chat', payload => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    const text = clean(payload?.text, 180);
    if (!text) return;
    io.to(code).emit('game:chat', { id: socket.id, name: room.players.get(socket.id)?.name || 'Player', text, at: Date.now() });
  });

  socket.on('bot:chat', async (payload, ack = () => {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'Сначала войди в комнату.' });
    const now = Date.now();
    const last = rate.get(socket.id) || 0;
    if (now - last < 6000) return ack({ ok: false, error: 'Подожди несколько секунд перед следующим сообщением боту.' });
    if (now - globalAiLast < 1800) return ack({ ok: false, error: 'Сейчас другой игрок общается с ботом. Попробуй чуть позже.' });
    if (now - aiWindowStart >= 60 * 60 * 1000) { aiWindowStart = now; aiCallsThisHour = 0; }
    if (aiCallsThisHour >= AI_HOURLY_LIMIT) return ack({ ok: false, error: 'Лимит общения с ботами на этот час исчерпан.' });
    rate.set(socket.id, now);
    globalAiLast = now;
    aiCallsThisHour++;
    const message = clean(payload?.text, 300);
    if (!message) return ack({ ok: false, error: 'Пустое сообщение.' });
    if (!process.env.DEEPSEEK_API_KEY) return ack({ ok: false, error: 'ИИ временно не подключён: владелец должен добавить DEEPSEEK_API_KEY в Render.' });
    const bot = BOT_NAMES.includes(payload?.bot) ? payload.bot : BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)];
    const history = histories.get(code) || [];
    const context = clean(payload?.context, 240);
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + process.env.DEEPSEEK_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: 'Ты игровой персонаж ' + bot + ' в мультяшной физической арене FuzzyJine 3D. Общайся по-русски коротко, живо и разнообразно (1-2 предложения), можешь шутить, обсуждать матч и предлагать временный союз. Не выдавай себя за реального человека. Не используй оскорбления, угрозы или графические описания. Контекст матча: ' + (context || 'обычный раунд') },
            ...history.slice(-10),
            { role: 'user', content: clean(room.players.get(socket.id)?.name || 'Игрок', 16) + ': ' + message }
          ],
          temperature: 0.85,
          max_tokens: 100,
          stream: false
        }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('AI provider status ' + response.status);
      const data = await response.json();
      const answer = clean(data.choices?.[0]?.message?.content, 260) || 'Хм, я задумался. Скажи ещё раз!';
      history.push({ role: 'user', content: message }, { role: 'assistant', content: answer });
      histories.set(code, history.slice(-20));
      const result = { ok: true, bot, text: answer };
      io.to(code).emit('game:chat', { id: 'bot:' + bot, name: bot, text: answer, at: Date.now(), bot: true });
      ack(result);
    } catch (error) {
      ack({ ok: false, error: 'Бот сейчас не смог ответить. Попробуй чуть позже.' });
    }
  });

  socket.on('disconnect', () => {
    leaveRoom(socket);
    rate.delete(socket.id);
  });
});
function finite(n) { const v = Number(n); return Number.isFinite(v) ? Math.max(-1000, Math.min(1000, v)) : 0; }

const PORT = process.env.PORT || 10000;
server.listen(PORT, '0.0.0.0', () => console.log('FuzzyJine 3D server listening on ' + PORT));
