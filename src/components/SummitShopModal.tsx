import { Check, Coffee, Coins, Package, Wrench, X } from 'lucide-react';
import {
  formatTrailTime,
  MISSION_DEFS,
  UPGRADE_DEFS,
  type GameProgress,
  type MissionId,
  type UpgradeId,
} from '../game/progression';

interface SummitShopModalProps {
  progress: GameProgress;
  onAcceptMission: (id: MissionId) => void;
  onBuyUpgrade: (id: UpgradeId) => void;
  onBuyChaya: () => void;
  onClose: () => void;
}

export function SummitShopModal({
  progress,
  onAcceptMission,
  onBuyUpgrade,
  onBuyChaya,
  onClose,
}: SummitShopModalProps) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 p-4"
      data-testid="summit-shop-modal"
    >
      <div className="w-full max-w-2xl border border-[#d99b43]/40 bg-[#101814]/96 text-[#f2efe6] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#f2f0e8]/15 px-5 py-3.5">
          <div>
            <h2 className="text-lg font-bold tracking-[0.04em]">
              ചായക്കട · Chaya Kada &amp; Outpost
            </h2>
            <p className="font-mono text-[11px] text-[#aeb9af]">
              {progress.cupsBought} chaya served
              {progress.bestSummitTimeS !== null && (
                <> · Best climb {formatTrailTime(progress.bestSummitTimeS)}</>
              )}
              {progress.bestDamageScore !== null && (
                <> · Clean score {progress.bestDamageScore}%</>
              )}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 border border-[#d99b43]/60 bg-[#1b241f] px-3 py-1 font-mono text-xs font-semibold text-[#f1cb80]">
              <Coins className="h-3.5 w-3.5" /> {progress.coins}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close shop"
              className="flex h-8 w-8 cursor-pointer items-center justify-center border border-[#f2f0e8]/22 text-[#d6dcd5] hover:border-[#d99b43]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid gap-5 p-5 sm:grid-cols-2">
          {/* Delivery Missions */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#d99b43]">
              <Package className="h-3.5 w-3.5" /> Delivery Missions
            </div>
            {MISSION_DEFS.map((m) => {
              const isActive = progress.activeMission?.id === m.id;
              return (
                <div
                  key={m.id}
                  className="border border-[#f2f0e8]/15 bg-[#15201a] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{m.title}</span>
                    <span className="font-mono text-[11px] text-[#f1cb80]">
                      +{m.rewardCoins}c
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#aab5ab]">
                    {m.description}
                  </p>
                  <button
                    type="button"
                    onClick={() => onAcceptMission(m.id)}
                    className={`mt-2.5 w-full cursor-pointer border py-1.5 font-mono text-[10px] font-semibold uppercase transition-colors ${
                      isActive
                        ? 'border-[#58b87d] bg-[#58b87d]/20 text-[#97eab6]'
                        : 'border-[#d99b43]/60 bg-[#d99b43]/90 text-[#0e1512] hover:bg-[#e8ad56]'
                    }`}
                  >
                    {isActive ? `Active · ${Math.round(progress.activeMission!.cargoHealth)}% intact` : 'Accept Delivery'}
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={onBuyChaya}
              className="flex w-full cursor-pointer items-center justify-center gap-2 border border-[#f2f0e8]/22 bg-[#1a261f] py-2 font-mono text-[11px] uppercase text-[#f1cb80] hover:border-[#d99b43]"
            >
              <Coffee className="h-3.5 w-3.5" />
              {progress.cupsBought === 0 && progress.coins < 20
                ? 'First Chaya & Pazhampori (Free)'
                : 'Buy Chaya & Pazhampori (20c)'}
            </button>
          </div>

          {/* 4x4 Upgrades */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#d99b43]">
              <Wrench className="h-3.5 w-3.5" /> Vehicle Upgrades
            </div>
            {UPGRADE_DEFS.map((u) => {
              const owned = progress.upgrades[u.id];
              const canAfford = progress.coins >= u.cost;
              return (
                <div
                  key={u.id}
                  className="border border-[#f2f0e8]/15 bg-[#15201a] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{u.label}</span>
                    {owned ? (
                      <span className="flex items-center gap-1 font-mono text-[10px] text-[#7fe3a3]">
                        <Check className="h-3.5 w-3.5" /> Fitted
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] text-[#f1cb80]">
                        {u.cost}c
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#aab5ab]">
                    {u.summary}
                  </p>
                  {!owned && (
                    <button
                      type="button"
                      disabled={!canAfford}
                      onClick={() => onBuyUpgrade(u.id)}
                      className={`mt-2.5 w-full border py-1.5 font-mono text-[10px] font-semibold uppercase transition-colors ${
                        canAfford
                          ? 'cursor-pointer border-[#d99b43] bg-[#d99b43] text-[#0e1512] hover:bg-[#e8ad56]'
                          : 'cursor-not-allowed border-[#f2f0e8]/12 bg-[#111915] text-[#6d786f]'
                      }`}
                    >
                      {canAfford ? `Buy · ${u.cost}c` : `Need ${u.cost - progress.coins} more`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
