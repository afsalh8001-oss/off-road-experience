export type UpgradeId = 'mtTyres' | 'winch' | 'roofLights' | 'goldPaint';
export type MissionId = 'milk' | 'gas' | 'snacks';

export interface UpgradeDef {
  id: UpgradeId;
  label: string;
  cost: number;
  summary: string;
}

export interface MissionDef {
  id: MissionId;
  title: string;
  cargoLabel: string;
  targetS: number;
  rewardCoins: number;
  fragility: number; // multiplier on rough driving damage
  description: string;
}

export interface ActiveMissionState {
  id: MissionId;
  cargoHealth: number; // 0..100
  startedAtMs: number;
  destinationLabel: string;
  targetS: number;
}

export interface GameProgress {
  coins: number;
  upgrades: Record<UpgradeId, boolean>;
  activeMission: ActiveMissionState | null;
  completedCount: number;
  bestSummitTimeS: number | null;
  bestDamageScore: number | null; // 0..100 (higher is cleaner!)
  seenSummitCinematic: boolean;
  cupsBought: number;
}

export const PROGRESS_STORAGE_KEY = 'offroad_summit_progress_v1';

export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    id: 'mtTyres',
    label: 'M/T Off-Road Tyres',
    cost: 120,
    summary: '+24% mud & wet grip on steep climbs',
  },
  {
    id: 'winch',
    label: 'Electric Winch [K]',
    cost: 150,
    summary: 'Pull free from deep mud & stream beds',
  },
  {
    id: 'roofLights',
    label: 'Roof LED Light Bar',
    cost: 140,
    summary: 'Wide overhead beam for night monsoon runs',
  },
  {
    id: 'goldPaint',
    label: 'Munnar Tea Gold Paint',
    cost: 100,
    summary: 'Warm expedition livery unlocked',
  },
];

export const MISSION_DEFS: readonly MissionDef[] = [
  {
    id: 'milk',
    title: 'Fresh Milk Cans',
    cargoLabel: 'Milk Cans',
    targetS: 128,
    rewardCoins: 110,
    fragility: 1.25,
    description: 'Deliver chilled cans from the summit down to the upper village cottage.',
  },
  {
    id: 'gas',
    title: 'Cooking Gas Cylinder',
    cargoLabel: 'Gas Cylinder',
    targetS: 224,
    rewardCoins: 145,
    fragility: 1.55,
    description: 'Keep it smooth on the red laterite switchbacks to the lower estate house.',
  },
  {
    id: 'snacks',
    title: 'Hot Pazhampori Crate',
    cargoLabel: 'Snack Crate',
    targetS: 562,
    rewardCoins: 180,
    fragility: 1.0,
    description: 'Rush warm snacks through the rocky banana valley track.',
  },
];

export function createInitialProgress(): GameProgress {
  return {
    coins: 80, // starter coins for tea, snacks, and progress toward first upgrade
    upgrades: {
      mtTyres: false,
      winch: false,
      roofLights: false,
      goldPaint: false,
    },
    activeMission: null,
    completedCount: 0,
    bestSummitTimeS: null,
    bestDamageScore: null,
    seenSummitCinematic: false,
    cupsBought: 0,
  };
}

export function sanitizeProgress(raw: unknown): GameProgress {
  const fb = createInitialProgress();
  if (!raw || typeof raw !== 'object') return fb;
  const s = raw as Partial<GameProgress>;
  const u = (s.upgrades ?? {}) as Partial<Record<UpgradeId, boolean>>;
  return {
    coins: typeof s.coins === 'number' && Number.isFinite(s.coins) ? Math.max(0, Math.round(s.coins)) : fb.coins,
    upgrades: {
      mtTyres: Boolean(u.mtTyres),
      winch: Boolean(u.winch),
      roofLights: Boolean(u.roofLights),
      goldPaint: Boolean(u.goldPaint),
    },
    activeMission:
      s.activeMission &&
      typeof s.activeMission.cargoHealth === 'number' &&
      MISSION_DEFS.some((m) => m.id === s.activeMission?.id)
        ? {
            id: s.activeMission.id,
            cargoHealth: Math.max(0, Math.min(100, s.activeMission.cargoHealth)),
            startedAtMs: Number.isFinite(s.activeMission.startedAtMs) ? s.activeMission.startedAtMs : Date.now(),
            destinationLabel: String(s.activeMission.destinationLabel || 'Village'),
            targetS: Number.isFinite(s.activeMission.targetS) ? s.activeMission.targetS : 128,
          }
        : null,
    completedCount:
      typeof s.completedCount === 'number' && Number.isFinite(s.completedCount)
        ? Math.max(0, Math.floor(s.completedCount))
        : 0,
    bestSummitTimeS:
      typeof s.bestSummitTimeS === 'number' && Number.isFinite(s.bestSummitTimeS) && s.bestSummitTimeS > 1
        ? s.bestSummitTimeS
        : null,
    bestDamageScore:
      typeof s.bestDamageScore === 'number' && Number.isFinite(s.bestDamageScore)
        ? Math.max(0, Math.min(100, Math.round(s.bestDamageScore)))
        : null,
    seenSummitCinematic: Boolean(s.seenSummitCinematic),
    cupsBought:
      typeof s.cupsBought === 'number' && Number.isFinite(s.cupsBought)
        ? Math.max(0, Math.floor(s.cupsBought))
        : 0,
  };
}

export function loadProgress(): GameProgress {
  try {
    const raw = window.localStorage.getItem(PROGRESS_STORAGE_KEY);
    if (!raw) return createInitialProgress();
    return sanitizeProgress(JSON.parse(raw));
  } catch {
    return createInitialProgress();
  }
}

export function saveProgress(progress: GameProgress): void {
  try {
    window.localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // ignore storage quota errors
  }
}

export function buyUpgrade(progress: GameProgress, id: UpgradeId): { ok: boolean; reason: string } {
  const def = UPGRADE_DEFS.find((d) => d.id === id);
  if (!def) return { ok: false, reason: 'Unknown upgrade' };
  if (progress.upgrades[id]) return { ok: false, reason: 'Already fitted' };
  if (progress.coins < def.cost) return { ok: false, reason: `Need ${def.cost} coins` };
  progress.coins -= def.cost;
  progress.upgrades[id] = true;
  return { ok: true, reason: `${def.label} fitted!` };
}

export function buyTeaSnack(progress: GameProgress): { ok: boolean; freeFirst: boolean; cost: number } {
  const price = 20;
  if (progress.cupsBought === 0 && progress.coins < price) {
    progress.cupsBought += 1;
    return { ok: true, freeFirst: true, cost: 0 };
  }
  if (progress.coins < price) {
    return { ok: false, freeFirst: false, cost: price };
  }
  progress.coins -= price;
  progress.cupsBought += 1;
  return { ok: true, freeFirst: false, cost: price };
}

export function acceptMission(progress: GameProgress, id: MissionId, nowMs = Date.now()): ActiveMissionState | null {
  const def = MISSION_DEFS.find((m) => m.id === id);
  if (!def) return null;
  progress.activeMission = {
    id: def.id,
    cargoHealth: 100,
    startedAtMs: nowMs,
    destinationLabel: `${def.targetS}m Cottage`,
    targetS: def.targetS,
  };
  return progress.activeMission;
}

export function damageMissionCargo(progress: GameProgress, impactStrength01: number): number {
  const active = progress.activeMission;
  if (!active) return 0;
  const def = MISSION_DEFS.find((m) => m.id === active.id);
  const mult = def?.fragility ?? 1.0;
  const loss = Math.max(0, Math.min(28, impactStrength01 * 16 * mult));
  active.cargoHealth = Math.max(0, active.cargoHealth - loss);
  return loss;
}

export function completeActiveMission(progress: GameProgress): {
  reward: number;
  cargoPct: number;
  title: string;
} | null {
  const active = progress.activeMission;
  if (!active) return null;
  const def = MISSION_DEFS.find((m) => m.id === active.id);
  if (!def) {
    progress.activeMission = null;
    return null;
  }
  const pct = Math.round(active.cargoHealth);
  // Reward scales with intact cargo (min 25% payout for completing the run)
  const reward = Math.max(Math.round(def.rewardCoins * 0.25), Math.round(def.rewardCoins * (pct / 100)));
  progress.coins += reward;
  progress.completedCount += 1;
  progress.activeMission = null;
  return { reward, cargoPct: pct, title: def.title };
}

export function recordSummitRun(
  progress: GameProgress,
  elapsedS: number,
  damageScorePct: number
): { isNewBestTime: boolean; isFirstSummit: boolean; bonusCoins: number } {
  const cleanScore = Math.max(0, Math.min(100, Math.round(damageScorePct)));
  const isFirstSummit = !progress.seenSummitCinematic;
  const isNewBestTime = progress.bestSummitTimeS === null || elapsedS < progress.bestSummitTimeS;
  if (isNewBestTime && elapsedS > 1) {
    progress.bestSummitTimeS = Math.round(elapsedS * 10) / 10;
  }
  if (progress.bestDamageScore === null || cleanScore > progress.bestDamageScore) {
    progress.bestDamageScore = cleanScore;
  }
  let bonusCoins = 0;
  if (isFirstSummit) {
    bonusCoins = 120;
    progress.coins += bonusCoins;
  } else if (isNewBestTime) {
    bonusCoins = 45;
    progress.coins += bonusCoins;
  }
  return { isNewBestTime, isFirstSummit, bonusCoins };
}

export function formatTrailTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
