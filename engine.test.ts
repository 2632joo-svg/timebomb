import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, confirmInspect, flipWire, toPlayerView, buildWirePool,
  DEFAULT_BAD, handSizeOf, GameError, GameState, Rng,
} from './engine.ts';

// 再現できる乱数(mulberry32)
function seeded(seed: number): Rng {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
const count = <T,>(xs: T[], v: T) => xs.filter((x) => x === v).length;
const allWires = (s: GameState) => s.players.flatMap((p) => [...p.hand, ...p.revealed]);
const startPlay = (s: GameState, rng: Rng) =>
  s.players.reduce((acc, p) => confirmInspect(acc, p.id, rng), s);

/** 手番の人が、自分以外でカードが残っている最初の人の0番目をめくる */
function flipFirst(s: GameState, rng: Rng) {
  const target = s.players.find((p) => p.id !== s.turnPlayerId && p.hand.length > 0)!;
  return flipWire(s, s.turnPlayerId, target.id, 0, rng);
}

test('全人数でワイヤーと役職の内訳が仕様どおり', () => {
  for (let n = 4; n <= 10; n++) {
    const s = createGame(entries(n), { rng: seeded(n) });
    const w = allWires(s);
    assert.equal(w.length, n * 5);
    assert.equal(count(w, 'defuse'), n);
    assert.equal(count(w, 'bomb'), 1);
    assert.equal(count(w, 'safe'), 4 * n - 1);
    assert.equal(count(s.players.map((p) => p.role), 'bad'), DEFAULT_BAD[n]);
    assert.equal(count(s.players.map((p) => p.role), 'good'), n - DEFAULT_BAD[n]);
    s.players.forEach((p) => assert.equal(p.hand.length, 5));
  }
});

test('爆弾犯の人数を変更できる。範囲外は拒否', () => {
  const s = createGame(entries(6), { badCount: 4, rng: seeded(1) });
  assert.equal(count(s.players.map((p) => p.role), 'bad'), 4);
  assert.throws(() => createGame(entries(6), { badCount: 0 }), GameError);
  assert.throws(() => createGame(entries(6), { badCount: 6 }), GameError);
  assert.throws(() => createGame(entries(3)), GameError);
  assert.throws(() => createGame(entries(11)), GameError);
});

test('全員が確認完了するまでプレイに進まない', () => {
  const rng = seeded(2);
  let s = createGame(entries(5), { rng });
  s = confirmInspect(s, 'p0', rng);
  assert.equal(s.phase, 'inspect');
  s = confirmInspect(s, 'p0', rng); // 二重押しは無視
  assert.equal(s.inspected.length, 1);
  s = startPlay(s, rng);
  assert.equal(s.phase, 'play');
});

test('不正操作は拒否される', () => {
  const rng = seeded(3);
  let s = createGame(entries(5), { rng });
  assert.throws(() => flipWire(s, s.turnPlayerId, 'p1', 0), GameError); // 確認フェーズ
  s = startPlay(s, rng);
  const other = s.players.find((p) => p.id !== s.turnPlayerId)!;
  assert.throws(() => flipWire(s, other.id, s.turnPlayerId, 0), GameError); // 手番ではない
  assert.throws(() => flipWire(s, s.turnPlayerId, s.turnPlayerId, 0), GameError); // 自分
  assert.throws(() => flipWire(s, s.turnPlayerId, other.id, 99), GameError); // 範囲外
  assert.throws(() => flipWire(s, s.turnPlayerId, other.id, -1), GameError);
});

test('ラウンドが進むと手札が5→4→3→2枚になる', () => {
  const n = 5;
  // 爆弾・解除が出ないよう、安全だけのワイヤーに差し替えて検証
  const rng = seeded(4);
  let s = createGame(entries(n), { rng });
  s = { ...s, players: s.players.map((p) => ({ ...p, hand: p.hand.map(() => 'safe' as const) })) };
  for (let round = 1; round <= 3; round++) {
    assert.equal(s.round, round);
    s.players.forEach((p) => assert.equal(p.hand.length, handSizeOf(round)));
    s = startPlay(s, rng);
    for (let i = 0; i < n; i++) s = flipFirst(s, rng);
    assert.equal(s.phase, 'inspect');
    assert.equal(s.round, round + 1);
    // 次ラウンドは安全だけに差し替え続ける(総数のチェックのため)
    const total = s.players.reduce((a, p) => a + p.hand.length, 0);
    assert.equal(total, n * handSizeOf(round + 1));
    s = { ...s, players: s.players.map((p) => ({ ...p, hand: p.hand.map(() => 'safe' as const) })) };
  }
  assert.equal(s.round, 4);
});

test('爆弾をめくると爆弾犯側の勝ち', () => {
  const rng = seeded(5);
  let s = startPlay(createGame(entries(4), { rng }), rng);
  const actor = s.turnPlayerId;
  const target = s.players.find((p) => p.id !== actor)!;
  s = {
    ...s,
    players: s.players.map((p) => (p.id === target.id ? { ...p, hand: ['bomb', 'safe', 'safe', 'safe', 'safe'] } : p)),
  };
  s = flipWire(s, actor, target.id, 0, rng);
  assert.equal(s.phase, 'gameOver');
  assert.equal(s.winner, 'bad');
  assert.equal(s.endReason, 'bomb');
  assert.throws(() => flipFirst(s, rng), GameError);
});

test('解除がそろうと救助側の勝ち', () => {
  const rng = seeded(6);
  let s = startPlay(createGame(entries(4), { rng }), rng);
  // 他の全員の手札を解除にして、4回続けてめくる(解除は4個)
  s = { ...s, players: s.players.map((p) => ({ ...p, hand: Array(5).fill('defuse') })) };
  for (let i = 0; i < 3; i++) {
    s = flipFirst(s, rng);
    assert.equal(s.phase, 'play');
  }
  s = flipFirst(s, rng);
  assert.equal(s.phase, 'gameOver');
  assert.equal(s.winner, 'good');
  assert.equal(s.endReason, 'defused');
});

test('4ラウンドで解除がそろわなければ爆弾犯側の勝ち', () => {
  const n = 4;
  const rng = seeded(7);
  let s = createGame(entries(n), { rng });
  for (let round = 1; round <= 4; round++) {
    s = { ...s, players: s.players.map((p) => ({ ...p, hand: p.hand.map(() => 'safe' as const) })) };
    s = startPlay(s, rng);
    for (let i = 0; i < n; i++) s = flipFirst(s, rng);
  }
  assert.equal(s.phase, 'gameOver');
  assert.equal(s.winner, 'bad');
  assert.equal(s.endReason, 'timeout');
});

test('ビューに他人の役職・手札の中身が含まれない', () => {
  const rng = seeded(8);
  const s = createGame(entries(5), { rng });
  const v = toPlayerView(s, 'p0');
  assert.equal(v.me.role, s.players[0].role);
  assert.deepEqual(v.me.handSummary && Object.keys(v.me.handSummary).sort(), ['bomb', 'defuse', 'safe']);
  v.players.forEach((p) => assert.equal(p.role, null));
  const json = JSON.stringify(v);
  assert.ok(!json.includes('"hand"'));

  const played = startPlay(s, rng);
  assert.equal(toPlayerView(played, 'p0').me.handSummary, null);
  toPlayerView(played, 'p0').players.forEach((p) => assert.equal(p.hiddenCount, 5));
});

test('ゲーム終了後は全員の役職が公開される', () => {
  const rng = seeded(9);
  let s = startPlay(createGame(entries(4), { rng }), rng);
  const actor = s.turnPlayerId;
  const target = s.players.find((p) => p.id !== actor)!;
  s = { ...s, players: s.players.map((p) => (p.id === target.id ? { ...p, hand: ['bomb', 'safe', 'safe', 'safe', 'safe'] } : p)) };
  s = flipWire(s, actor, target.id, 0, rng);
  toPlayerView(s, 'p0').players.forEach((p) => assert.notEqual(p.role, null));
});

test('ワイヤー総数はラウンドが進んでも保存される(公開+手札)', () => {
  const rng = seeded(10);
  let s = startPlay(createGame(entries(6), { rng }), rng);
  for (let i = 0; i < 6 && s.phase === 'play'; i++) s = flipFirst(s, rng);
  if (s.phase !== 'gameOver') {
    const hidden = s.players.reduce((a, p) => a + p.hand.length, 0);
    assert.equal(hidden, 6 * handSizeOf(s.round));
    assert.equal(count(buildWirePool(6), 'bomb'), 1);
  }
});
