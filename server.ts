import express from 'express';
import { createServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  createGame, confirmInspect, flipWire, toPlayerView, validateBadCount,
  DEFAULT_BAD, MIN_PLAYERS, MAX_PLAYERS, GameError, type GameState, type Rng,
} from './engine.ts';

const rng: Rng = () => randomInt(0, 2 ** 32) / 2 ** 32;

interface RP { id: string; name: string; sid: string | null; timer?: NodeJS.Timeout }
interface Room { code: string; hostId: string; players: RP[]; bad: number | null; game: GameState | null; active: number }
const rooms = new Map<string, Room>();

const app = express();
const indexPath = fileURLToPath(new URL('./index.html', import.meta.url));
app.get('/', (_req, res) => res.sendFile(indexPath));
for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
  app.get('/' + f, (_req, res) => res.sendFile(fileURLToPath(new URL('./' + f, import.meta.url))));
}
app.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json').send(JSON.stringify({
    name: 'タイムボム', short_name: 'タイムボム', start_url: '/', display: 'standalone',
    background_color: '#0e0a2e', theme_color: '#0e0a2e',
    icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
  }));
});
const http = createServer(app);
const io = new Server(http);

// ---------- 補助 ----------
const defBad = (n: number) => DEFAULT_BAD[Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, n))];
const effBad = (r: Room) => Math.min(r.bad ?? defBad(r.players.length), Math.max(1, r.players.length - 1));
const clean = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);

function payload(r: Room, id: string) {
  const g = r.game;
  return {
    meId: id,
    view: g ? toPlayerView(g, id) : null, // 他人の役職・手札の中身は含まれない
    inspected: g?.inspected ?? [],
    room: {
      code: r.code, hostId: r.hostId, stage: g ? 'game' : 'lobby',
      bad: g ? g.badCount : effBad(r), def: defBad(r.players.length), min: MIN_PLAYERS, max: MAX_PLAYERS,
      players: r.players.map((p) => ({ id: p.id, name: p.name, on: p.sid !== null })),
    },
  };
}
const send = (r: Room) => r.players.forEach((p) => p.sid && io.to(p.sid).emit('state', payload(r, p.id)));

function attach(s: Socket, r: Room, p: RP) {
  if (p.sid && p.sid !== s.id) io.to(p.sid).emit('replaced');
  clearTimeout(p.timer);
  p.sid = s.id;
  s.data = { code: r.code, pid: p.id };
  r.active = Date.now();
}

function remove(r: Room, id: string) {
  r.players = r.players.filter((p) => p.id !== id);
  if (!r.players.length) return void rooms.delete(r.code);
  if (r.hostId === id) r.hostId = r.players[0].id;
  r.bad = null; // 人数が変わったらデフォルトに戻す
  send(r);
}

type Ctx = { r: Room; p: RP };
const ctx = (s: Socket): Ctx => {
  const r = rooms.get(s.data?.code);
  const p = r?.players.find((x) => x.id === s.data?.pid);
  if (!r || !p) throw new GameError('部屋に入っていません');
  r.active = Date.now();
  return { r, p };
};
const on = (s: Socket, ev: string, fn: (c: Ctx, d: any) => void) =>
  s.on(ev, (d: any) => {
    try { const c = ctx(s); fn(c, d ?? {}); send(c.r); }
    catch (e) { s.emit('notice', e instanceof GameError ? e.message : 'エラーが発生しました'); }
  });
const needHost = (c: Ctx) => { if (c.p.id !== c.r.hostId) throw new GameError('ホストだけが操作できます'); };
const needGame = (c: Ctx) => { if (!c.r.game) throw new GameError('ゲームが始まっていません'); return c.r.game; };

// ---------- 接続 ----------
io.on('connection', (s) => {
  s.on('create', (d: any, ack?: Function) => {
    const name = clean(d?.name);
    if (!name) return ack?.({ error: '名前を入力してください' });
    if (rooms.size >= 300) return ack?.({ error: 'ただいま混み合っています' });
    let code: string;
    do { code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(24)]).join(''); } while (rooms.has(code));
    const p: RP = { id: randomUUID(), name, sid: null };
    const r: Room = { code, hostId: p.id, players: [p], bad: null, game: null, active: Date.now() };
    rooms.set(code, r);
    attach(s, r, p);
    ack?.({ code, id: p.id });
    send(r);
  });

  s.on('join', (d: any, ack?: Function) => {
    const r = rooms.get(String(d?.code ?? '').toUpperCase().trim());
    const name = clean(d?.name);
    if (!r) return ack?.({ error: '部屋が見つかりません' });
    if (!name) return ack?.({ error: '名前を入力してください' });
    if (r.game) return ack?.({ error: 'ゲーム中の部屋には入れません' });
    if (r.players.length >= MAX_PLAYERS) return ack?.({ error: '満員です' });
    if (r.players.some((x) => x.name === name)) return ack?.({ error: 'その名前は使われています' });
    const p: RP = { id: randomUUID(), name, sid: null };
    r.players.push(p);
    r.bad = null; // 人数が変わったらデフォルトに戻す
    attach(s, r, p);
    ack?.({ code: r.code, id: p.id });
    send(r);
  });

  s.on('peek', (d: any, ack?: Function) => {
    const r = rooms.get(String(d?.code ?? '').toUpperCase().trim());
    if (!r) return ack?.({ error: '招待された部屋が見つかりません' });
    ack?.({ host: r.players.find((p) => p.id === r.hostId)?.name ?? '', n: r.players.length, started: !!r.game || r.players.length >= MAX_PLAYERS });
  });

  s.on('rejoin', (d: any, ack?: Function) => {
    const r = rooms.get(String(d?.code));
    const p = r?.players.find((x) => x.id === d?.id);
    if (!r || !p) return ack?.({ error: '部屋が見つかりません' });
    attach(s, r, p);
    ack?.({ code: r.code, id: p.id });
    send(r);
  });

  on(s, 'bad', (c, d) => {
    needHost(c);
    const n = c.r.players.length;
    if (c.r.game) throw new GameError('ゲーム中は変更できません');
    if (n < MIN_PLAYERS || !validateBadCount(n, d.bad)) throw new GameError('その人数には設定できません');
    c.r.bad = d.bad;
  });
  on(s, 'resetBad', (c) => { needHost(c); c.r.bad = null; });
  on(s, 'start', (c) => {
    needHost(c);
    const { r } = c, n = r.players.length;
    if (r.game) throw new GameError('すでに始まっています');
    if (n < MIN_PLAYERS || n > MAX_PLAYERS) throw new GameError(`${MIN_PLAYERS}〜${MAX_PLAYERS}人で開始できます`);
    if (r.players.some((p) => p.sid === null)) throw new GameError('切断中のプレイヤーがいます');
    r.game = createGame(r.players.map(({ id, name }) => ({ id, name })), { badCount: effBad(r), rng });
  });
  on(s, 'confirm', (c) => { c.r.game = confirmInspect(needGame(c), c.p.id, rng); });
  on(s, 'flip', (c, d) => { c.r.game = flipWire(needGame(c), c.p.id, String(d.target), Number(d.slot), rng); });
  on(s, 'lobby', (c) => {
    needHost(c);
    c.r.game = null;
    const before = c.r.players.length;
    c.r.players = c.r.players.filter((p) => p.sid !== null); // 切断中の人は外す
    if (c.r.players.length !== before) c.r.bad = null;
  });
  on(s, 'leave', (c) => {
    s.data = {};
    if (c.r.game) { c.p.sid = null; send(c.r); } else remove(c.r, c.p.id);
  });

  s.on('disconnect', () => {
    const r = rooms.get(s.data?.code);
    const p = r?.players.find((x) => x.id === s.data?.pid);
    if (!r || !p || p.sid !== s.id) return;
    p.sid = null;
    // ロビーでは60秒だけ席を残す(ゲーム中は席を残し続ける)
    if (!r.game) p.timer = setTimeout(() => { if (p.sid === null) remove(r, p.id); }, 60_000);
    send(r);
  });
});

// 誰もいない部屋を1時間後に片付ける
setInterval(() => {
  for (const [code, r] of rooms) {
    if (r.players.every((p) => p.sid === null) && Date.now() - r.active > 3_600_000) rooms.delete(code);
  }
}, 600_000).unref();

const port = Number(process.env.PORT) || 3000;
http.listen(port, () => console.log(`http://localhost:${port}`));
