// ゲームロジック(画面・通信なし)。状態は不変データとして扱い、操作のたびに新しい状態を返す。

export type Role = 'good' | 'bad';
export type Wire = 'safe' | 'defuse' | 'bomb';
export type Phase = 'inspect' | 'play' | 'gameOver';
export type Rng = () => number; // 0以上1未満

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const MAX_ROUND = 4;

/** 人数ごとのデフォルト爆弾犯人数 */
export const DEFAULT_BAD: Record<number, number> = {
  3: 1, 4: 2, 5: 2, 6: 2, 7: 3, 8: 3, 9: 3, 10: 4,
};

/** ラウンドごとの手札枚数(1→5, 2→4, 3→3, 4→2) */
export const handSizeOf = (round: number) => 6 - round;

export interface Player {
  id: string;
  name: string;
  role: Role;
  hand: Wire[]; // 伏せられている手札(位置は持ち主にも不明)
  revealed: Wire[]; // 公開済み
}

export interface GameState {
  phase: Phase;
  round: number;
  players: Player[];
  badCount: number;
  turnPlayerId: string;
  flipsThisRound: number;
  defuseFound: number;
  inspected: string[]; // 確認完了したプレイヤーID
  winner: Role | null;
  endReason: 'bomb' | 'defused' | 'timeout' | null;
}

export class GameError extends Error {}

// ---------- 乱数・シャッフル ----------

export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- 設定 ----------

export function validateBadCount(players: number, bad: number): boolean {
  return Number.isInteger(bad) && bad >= 1 && bad <= players - 1;
}

export function buildWirePool(n: number): Wire[] {
  return [
    ...Array<Wire>(n).fill('defuse'),
    'bomb',
    ...Array<Wire>(4 * n - 1).fill('safe'),
  ];
}

// ---------- 配札 ----------

function deal(players: Player[], pool: Wire[], round: number, rng: Rng): Player[] {
  const size = handSizeOf(round);
  const shuffled = shuffle(pool, rng);
  return players.map((p, i) => ({
    ...p,
    hand: shuffled.slice(i * size, (i + 1) * size),
  }));
}

// ---------- ゲーム開始 ----------

export function createGame(
  entries: { id: string; name: string }[],
  opts: { badCount?: number; rng?: Rng } = {},
): GameState {
  const rng = opts.rng ?? Math.random;
  const n = entries.length;
  if (n < MIN_PLAYERS || n > MAX_PLAYERS) {
    throw new GameError(`人数は${MIN_PLAYERS}〜${MAX_PLAYERS}人です`);
  }
  if (new Set(entries.map((e) => e.id)).size !== n) {
    throw new GameError('プレイヤーIDが重複しています');
  }
  const badCount = opts.badCount ?? DEFAULT_BAD[n];
  if (!validateBadCount(n, badCount)) {
    throw new GameError('爆弾犯の人数が範囲外です');
  }

  const roles: Role[] = shuffle(
    [...Array<Role>(badCount).fill('bad'), ...Array<Role>(n - badCount).fill('good')],
    rng,
  );
  const base: Player[] = entries.map((e, i) => ({
    id: e.id, name: e.name, role: roles[i], hand: [], revealed: [],
  }));
  const players = deal(base, buildWirePool(n), 1, rng);

  return {
    phase: 'inspect',
    round: 1,
    players,
    badCount,
    turnPlayerId: players[Math.floor(rng() * n)].id,
    flipsThisRound: 0,
    defuseFound: 0,
    inspected: [],
    winner: null,
    endReason: null,
  };
}

// ---------- アクション ----------

const find = (s: GameState, id: string) => {
  const p = s.players.find((x) => x.id === id);
  if (!p) throw new GameError('プレイヤーが存在しません');
  return p;
};

/** 手札の確認完了。全員そろったら手札をシャッフルしてプレイ開始 */
export function confirmInspect(s: GameState, playerId: string, rng: Rng = Math.random): GameState {
  if (s.phase !== 'inspect') throw new GameError('確認フェーズではありません');
  find(s, playerId);
  if (s.inspected.includes(playerId)) return s;

  const inspected = [...s.inspected, playerId];
  if (inspected.length < s.players.length) return { ...s, inspected };

  // 全員確認済み → 各自の手札を並べ替えて、持ち主にも位置が分からなくする
  return {
    ...s,
    phase: 'play',
    inspected: [],
    players: s.players.map((p) => ({ ...p, hand: shuffle(p.hand, rng) })),
  };
}

/** 手番のプレイヤーが、他人の手札の slot 番目をめくる */
export function flipWire(
  s: GameState,
  actorId: string,
  targetId: string,
  slot: number,
  rng: Rng = Math.random,
): GameState {
  if (s.phase !== 'play') throw new GameError('めくれるフェーズではありません');
  if (actorId !== s.turnPlayerId) throw new GameError('あなたの手番ではありません');
  if (actorId === targetId) throw new GameError('自分の手札はめくれません');
  const target = find(s, targetId);
  if (!Number.isInteger(slot) || slot < 0 || slot >= target.hand.length) {
    throw new GameError('その位置にカードはありません');
  }

  const wire = target.hand[slot];
  const players = s.players.map((p) =>
    p.id === targetId
      ? { ...p, hand: p.hand.filter((_, i) => i !== slot), revealed: [...p.revealed, wire] }
      : p,
  );
  const next: GameState = {
    ...s,
    players,
    turnPlayerId: targetId,
    flipsThisRound: s.flipsThisRound + 1,
    defuseFound: s.defuseFound + (wire === 'defuse' ? 1 : 0),
  };

  if (wire === 'bomb') return finish(next, 'bad', 'bomb');
  if (next.defuseFound === s.players.length) return finish(next, 'good', 'defused');
  if (next.flipsThisRound < s.players.length) return next;

  // ラウンド終了
  if (s.round >= MAX_ROUND) return finish(next, 'bad', 'timeout');
  const round = s.round + 1;
  const pool = players.flatMap((p) => p.hand); // 未公開のワイヤーを集めて再配布
  return {
    ...next,
    round,
    phase: 'inspect',
    flipsThisRound: 0,
    inspected: [],
    players: deal(players, pool, round, rng),
  };
}

function finish(s: GameState, winner: Role, reason: GameState['endReason']): GameState {
  return { ...s, phase: 'gameOver', winner, endReason: reason };
}

// ---------- プレイヤーごとのビュー(他人の情報は含めない) ----------

export interface PlayerView {
  phase: Phase;
  round: number;
  badCount: number;
  goodCount: number;
  turnPlayerId: string;
  flipsThisRound: number;
  flipsPerRound: number;
  defuseFound: number;
  defuseTotal: number;
  winner: Role | null;
  endReason: GameState['endReason'];
  me: {
    id: string;
    role: Role;
    /** 確認フェーズのみ。並び順は含めず、枚数だけ */
    handSummary: { defuse: number; bomb: number; safe: number } | null;
    inspected: boolean;
  };
  players: {
    id: string;
    name: string;
    hiddenCount: number; // 伏せられている枚数
    revealed: Wire[];
    role: Role | null; // gameOver のときだけ公開
    rest: Wire[] | null; // gameOver のときだけ、めくられなかったワイヤーを公開
  }[];
}

export function toPlayerView(s: GameState, viewerId: string): PlayerView {
  const me = find(s, viewerId);
  const over = s.phase === 'gameOver';
  const summary =
    s.phase === 'inspect'
      ? {
          defuse: me.hand.filter((w) => w === 'defuse').length,
          bomb: me.hand.filter((w) => w === 'bomb').length,
          safe: me.hand.filter((w) => w === 'safe').length,
        }
      : null;

  return {
    phase: s.phase,
    round: s.round,
    badCount: s.badCount,
    goodCount: s.players.length - s.badCount,
    turnPlayerId: s.turnPlayerId,
    flipsThisRound: s.flipsThisRound,
    flipsPerRound: s.players.length,
    defuseFound: s.defuseFound,
    defuseTotal: s.players.length,
    winner: s.winner,
    endReason: s.endReason,
    me: { id: me.id, role: me.role, handSummary: summary, inspected: s.inspected.includes(viewerId) },
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      hiddenCount: p.hand.length,
      revealed: p.revealed,
      role: over ? p.role : null,
      rest: over ? p.hand : null,
    })),
  };
}
