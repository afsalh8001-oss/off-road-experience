import { useEffect, useRef } from 'react';
import {
  Camera,
  Clock,
  CloudFog,
  Coins,
  Image as ImageIcon,
  Lightbulb,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Wind,
} from 'lucide-react';
import type { HudSnapshot } from '../game/engine';
import { formatTrailTime } from '../game/progression';
import { getRoadNodes, getStreamCrossings, getSummitLayout } from '../game/worldMath';

interface HudOverlayProps {
  hud: HudSnapshot;
  showFps: boolean;
  muted: boolean;
  onToggleCamera: () => void;
  onToggleLights: () => void;
  onToggleFogLights: () => void;
  onAdvanceSky: () => void;
  onToggleWipers: () => void;
  onTriggerWasher?: () => void;
  onToggleDomeLight?: () => void;
  onToggleHandbrake?: () => void;
  onToggleLowRange: () => void;
  onToggleDiffLock: () => void;
  onToggleMute: () => void;
  onResetToRoad: () => void;
  onPause: () => void;
  onIgnitionPress: () => void;
  onIgnitionRelease: () => void;
  onShiftGear: (delta: -1 | 1) => void;
  onTouchInput: (partial: { throttle?: number; brake?: number; steer?: number }) => void;
  onOpenPhotoMode: () => void;
  onToggleShop: () => void;
  onTriggerWinch: () => void;
  onToggleWalking: () => void;
  onInteract: () => void;
  onSkipCinematic: () => void;
}

export function HudOverlay({
  hud,
  showFps,
  muted,
  onToggleCamera,
  onToggleLights,
  onToggleFogLights,
  onAdvanceSky,
  onToggleWipers,
  onTriggerWasher,
  onToggleDomeLight,
  onToggleHandbrake,
  onToggleLowRange,
  onToggleDiffLock,
  onToggleMute,
  onResetToRoad,
  onPause,
  onIgnitionPress,
  onIgnitionRelease,
  onShiftGear,
  onTouchInput,
  onOpenPhotoMode,
  onToggleShop,
  onTriggerWinch,
  onToggleWalking,
  onInteract,
  onSkipCinematic,
}: HudOverlayProps) {
  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Real projected minimap of Munnar tar road, muddy trail, streams & live 4x4 arrow
  useEffect(() => {
    const canvas = mapCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const DPR = 2;
    const w = canvas.width / DPR;
    const h = canvas.height / DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(13, 21, 17, 0.90)';
    ctx.fillRect(0, 0, w, h);

    // Subtle map grid
    ctx.strokeStyle = 'rgba(242, 240, 232, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 4) * i, 0);
      ctx.lineTo((w / 4) * i, h);
      ctx.moveTo(0, (h / 4) * i);
      ctx.lineTo(w, (h / 4) * i);
      ctx.stroke();
    }

    const scale = 0.62; // px per meter
    const toMap = (wx: number, wz: number) => ({
      x: w * 0.5 - (wx - hud.vehicleX) * scale,
      y: h * 0.5 - (wz - hud.vehicleZ) * scale,
    });

    // Draw streams
    ctx.strokeStyle = '#5596a3';
    ctx.lineWidth = 4;
    for (const st of getStreamCrossings()) {
      ctx.beginPath();
      for (let a = -90; a <= 90; a += 12) {
        const meander = Math.sin(a * 0.055) * 6.5 + Math.cos(a * 0.025) * 4.0;
        const wx = st.x + st.tx * a - st.tz * meander;
        const wz = st.z + st.tz * a + st.tx * meander;
        const p = toMap(wx, wz);
        if (a === -90) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    // Draw road spline (tar = warm ivory, mud trail = ochre brown)
    const nodes = getRoadNodes();
    for (let i = 0; i < nodes.length - 1; i += 2) {
      const a = nodes[i];
      const b = nodes[Math.min(nodes.length - 1, i + 2)];
      const pa = toMap(a.x, a.z);
      const pb = toMap(b.x, b.z);
      ctx.strokeStyle = a.mudFactor > 0.35 ? '#c4833f' : '#dfe3da';
      ctx.lineWidth = a.mudFactor > 0.35 ? 3.5 : 4.2;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    // Draw summit Chaya Kada tea shop marker
    const shop = getSummitLayout().teaShop;
    const sp = toMap(shop.x, shop.z);
    if (sp.x >= -10 && sp.x <= w + 10 && sp.y >= -10 && sp.y <= h + 10) {
      ctx.fillStyle = '#d99b43';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5ecd7';
      ctx.font = 'bold 8px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('CHAYA', sp.x, sp.y - 7);
    }

    // Vehicle direction arrow centered
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(hud.heading);
    ctx.fillStyle = '#d99b43';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }, [hud.vehicleX, hud.vehicleZ, hud.heading]);

  const rpmRatio = Math.min(1, hud.rpm / 5400);
  const gearLabel = hud.gear === -1 ? 'R' : hud.gear === 0 ? 'N' : String(hud.gear);
  const ignitionLabel =
    hud.ignitionPhase === 'off'
      ? 'OFF'
      : hud.ignitionPhase === 'on'
      ? 'ON'
      : hud.ignitionPhase === 'cranking'
      ? 'CRANK'
      : 'RUN';

  return (
    <div
      className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 antialiased sm:p-5"
      data-testid="playing-hud"
    >
      {/* Top Perimeter Row */}
      <div className="flex items-start justify-between gap-4">
        {/* Top-Left: Live 2x Crisp Minimap + Sharp HTML Readout */}
        <div className="flex flex-col gap-1.5">
          <div className="relative overflow-hidden border border-[#f2f0e8]/24 bg-[#0e1512]/88">
            <canvas ref={mapCanvasRef} width={272} height={272} className="block h-[120px] w-[120px] sm:h-[136px] sm:w-[136px]" />
            <span className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 font-mono text-[10px] font-bold leading-none text-[#e6b35a]">
              N
            </span>
          </div>
          <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums text-[#e5e9e2]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)' }}>
            <span>{hud.altitudeM}m</span>
            <span aria-hidden="true">·</span>
            <span>{hud.compassDir} {hud.compassDeg}°</span>
            {showFps && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#e6c486]">{hud.fps} FPS</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 text-[10px] font-mono tabular-nums text-[#cfd6ce]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>
            <span>{hud.clockTime} IST</span>
            <span aria-hidden="true">·</span>
            <span>{hud.skyPhaseLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{hud.weatherLabel}</span>
          </div>
          <div className="flex items-center gap-2 text-[10px] font-mono tabular-nums text-[#f1cb80]" style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>
            <span className="flex items-center gap-1">
              <Coins className="h-3 w-3" /> {hud.coins}
            </span>
            {hud.trailTimeS > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatTrailTime(hud.trailTimeS)}</span>
              </>
            )}
            {hud.activeMission && hud.activeMissionLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#9de8b8]">
                  {hud.activeMissionLabel} {Math.round(hud.activeMission.cargoHealth)}%
                </span>
              </>
            )}
          </div>
        </div>

        {/* Top-Right: Compact Utility Icon Controls */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          <HudIconButton
            title="Camera [C]"
            active={hud.cameraMode === 'cockpit'}
            onClick={onToggleCamera}
          >
            <Camera className="h-4 w-4" />
          </HudIconButton>
          <HudIconButton
            title={`Headlights: ${hud.passLight ? 'PASS' : hud.headlightMode.toUpperCase()} [H] · Hold [N] Pass`}
            active={hud.headlights || hud.passLight}
            onClick={onToggleLights}
          >
            <Lightbulb className={`h-4 w-4 ${hud.headlightMode === 'high' || hud.passLight ? 'text-[#52b3ff]' : ''}`} />
          </HudIconButton>
          <HudIconButton
            title="Fog Lamps [L]"
            active={hud.fogLights}
            onClick={onToggleFogLights}
          >
            <CloudFog className="h-4 w-4" />
          </HudIconButton>
          <HudIconButton
            title="Advance Sky Time [T] (IST clock stays real)"
            active={false}
            onClick={onAdvanceSky}
          >
            <Clock className="h-4 w-4" />
          </HudIconButton>
          <HudIconButton
            title={`Wipers: ${hud.wiperMode.toUpperCase()} [F]`}
            active={hud.wipers}
            onClick={onToggleWipers}
          >
            <Wind className={`h-4 w-4 ${hud.wiperMode === 'fast' ? 'text-[#52b3ff]' : ''}`} />
          </HudIconButton>
          <HudIconButton
            title="Photo Mode [P]"
            active={hud.photoMode}
            onClick={onOpenPhotoMode}
          >
            <ImageIcon className="h-4 w-4" />
          </HudIconButton>
          <HudIconButton
            title="Recover to road [R]"
            active={false}
            onClick={onResetToRoad}
          >
            <RotateCcw className="h-4 w-4" />
          </HudIconButton>
          <HudIconButton
            title="Mute [M]"
            active={muted}
            onClick={onToggleMute}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </HudIconButton>
          <HudIconButton
            title="Pause [Esc]"
            active={false}
            onClick={onPause}
          >
            <Pause className="h-4 w-4" />
          </HudIconButton>
        </div>
      </div>

      {/* Summit Arrival Cinematic Title */}
      {hud.cinematicTitle && (
        <div
          className="pointer-events-auto fixed bottom-24 left-1/2 z-20 -translate-x-1/2 border border-[#d99b43]/55 bg-[#0e1512]/82 px-7 py-3.5 text-center"
          onClick={onSkipCinematic}
        >
          <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#d99b43]">
            ചായക്കട · Summit Reached
          </div>
          <div className="mt-1 text-xl font-bold tracking-[0.04em] text-[#f5f1e6]">
            {hud.cinematicTitle}
          </div>
          <div className="mt-1 font-mono text-[10px] text-[#aeb9af]">
            Click or press Space to skip
          </div>
        </div>
      )}

      {/* Contextual Summit Interaction Prompt */}
      {hud.interactionPrompt && !hud.cinematicTitle && (
        <div className="pointer-events-auto fixed bottom-20 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 border border-[#d99b43]/55 bg-[#0e1512]/90 px-4 py-2 font-mono text-[11px] text-[#f5ead2]">
          <span>{hud.interactionPrompt}</span>
          {hud.nearSummitShop && (
            <button
              type="button"
              onClick={onToggleShop}
              className="cursor-pointer border border-[#d99b43] bg-[#d99b43] px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#0e1512]"
            >
              Shop [U]
            </button>
          )}
          {hud.isWalking && hud.interactionPrompt.includes('[X]') && (
            <button
              type="button"
              onClick={onInteract}
              className="cursor-pointer border border-[#f2f0e8]/30 bg-[#1a261f] px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#f2efe6]"
            >
              Use [X]
            </button>
          )}
        </div>
      )}

      {/* Transient Contextual Notice (top-center so cockpit gauges & windshield stay unobstructed) */}
      {hud.notice && (
        <div className="pointer-events-none fixed top-5 left-1/2 z-20 max-w-md -translate-x-1/2 border border-[#d99b43]/45 bg-[#0e1512]/88 px-5 py-2 text-center text-xs font-medium tracking-[0.04em] text-[#f2e2c0]">
          {hud.notice}
        </div>
      )}

      {/* Bottom Perimeter Row */}
      <div className="flex items-end justify-between gap-4">
        {/* Bottom-Left: Drivetrain Switches + Mobile Touch Controls */}
        <div className="pointer-events-auto flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              tabIndex={-1}
              data-testid="hud-ignition"
              onPointerDown={() => onIgnitionPress()}
              onPointerUp={() => onIgnitionRelease()}
              onPointerLeave={() => onIgnitionRelease()}
              onPointerCancel={() => onIgnitionRelease()}
              className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                hud.ignitionPhase === 'running'
                  ? 'border-[#58b87d] bg-[#58b87d]/90 text-[#0e1512]'
                  : hud.ignitionPhase === 'cranking' || hud.ignitionPhase === 'on'
                  ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                  : 'border-[#f2f0e8]/30 bg-[#0e1512]/88 text-[#e4eae2] hover:border-[#d99b43]/80'
              }`}
              title="Tap for Ignition ON/OFF, hold 1s to crank starter [I]"
            >
              KEY {ignitionLabel} [I]
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onShiftGear(-1);
              }}
              className="min-h-[36px] cursor-pointer border border-[#f2f0e8]/22 bg-[#0e1512]/80 px-2.5 font-mono text-[11px] font-semibold uppercase text-[#e4eae2] transition-colors hover:border-[#d99b43]/70"
              title="Downshift [Q]"
            >
              [Q] -
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onShiftGear(1);
              }}
              className="min-h-[36px] cursor-pointer border border-[#f2f0e8]/22 bg-[#0e1512]/80 px-2.5 font-mono text-[11px] font-semibold uppercase text-[#e4eae2] transition-colors hover:border-[#d99b43]/70"
              title="Upshift [E]"
            >
              + [E]
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleLowRange();
              }}
              className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                hud.lowRange
                  ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                  : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#d99b43]/70'
              }`}
            >
              {hud.lowRange ? '4L' : '4H'} [G]
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleDiffLock();
              }}
              className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                hud.diffLock
                  ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                  : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#d99b43]/70'
              }`}
            >
              DIFF [B]
            </button>
            {onToggleHandbrake && (
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-handbrake"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleHandbrake();
                }}
                className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                  hud.handbrakeEngaged
                    ? 'border-[#ef5340] bg-[#ef5340] text-[#fff6f4]'
                    : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#ef5340]/70'
                }`}
                title="Toggle Handbrake [Space]"
              >
                {hud.handbrakeEngaged ? 'PARK ON' : 'PARK'} [SPC]
              </button>
            )}
            {onTriggerWasher && (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onTriggerWasher();
                }}
                className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                  hud.washerActive
                    ? 'border-[#58b8e5] bg-[#58b8e5] text-[#0e1512]'
                    : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#58b8e5]/70'
                }`}
              >
                WASH [J]
              </button>
            )}
            {onToggleDomeLight && (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleDomeLight();
                }}
                className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                  hud.domeLight
                    ? 'border-[#f0c775] bg-[#f0c775] text-[#0e1512]'
                    : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#f0c775]/70'
                }`}
              >
                DOME [K]
              </button>
            )}
            {hud.winchOwned && (
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onTriggerWinch();
                }}
                className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                  hud.winchActive
                    ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
                    : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#d99b43]/70'
                }`}
              >
                WINCH [Y]
              </button>
            )}
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleWalking();
              }}
              className={`min-h-[36px] cursor-pointer border px-3 font-mono text-[11px] font-semibold uppercase transition-colors ${
                hud.isWalking
                  ? 'border-[#58b87d] bg-[#58b87d] text-[#0e1512]'
                  : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#d99b43]/70'
              }`}
            >
              {hud.isWalking ? 'IN 4X4 [O]' : 'EXIT [O]'}
            </button>
            {hud.indicatorDir !== 0 && (
              <span className="flex min-h-[36px] animate-pulse items-center border border-[#58b87d]/80 bg-[#0e1512]/88 px-2.5 font-mono text-[11px] font-bold uppercase text-[#7fe3a3]">
                {hud.indicatorDir === -1 ? '◀ L' : 'R ▶'}
              </span>
            )}
            {hud.clutchActive && (
              <span className="flex min-h-[36px] items-center border border-[#e0a24a]/70 bg-[#0e1512]/85 px-2.5 font-mono text-[10px] font-semibold uppercase text-[#f0c783]">
                CLUTCH
              </span>
            )}
          </div>

          {/* Touch-only steering & pedals shown on compact viewports */}
          <div className="flex items-center gap-1.5 sm:hidden">
            <button
              type="button"
              aria-label="Steer left"
              onPointerDown={() => onTouchInput({ steer: -1 })}
              onPointerUp={() => onTouchInput({ steer: 0 })}
              onPointerLeave={() => onTouchInput({ steer: 0 })}
              onPointerCancel={() => onTouchInput({ steer: 0 })}
              className="h-11 w-12 border border-[#f2f0e8]/25 bg-[#0e1512]/80 text-sm font-bold text-[#f2f0e8]"
            >
              ◀
            </button>
            <button
              type="button"
              aria-label="Steer right"
              onPointerDown={() => onTouchInput({ steer: 1 })}
              onPointerUp={() => onTouchInput({ steer: 0 })}
              onPointerLeave={() => onTouchInput({ steer: 0 })}
              onPointerCancel={() => onTouchInput({ steer: 0 })}
              className="h-11 w-12 border border-[#f2f0e8]/25 bg-[#0e1512]/80 text-sm font-bold text-[#f2f0e8]"
            >
              ▶
            </button>
            <button
              type="button"
              aria-label="Brake"
              onPointerDown={() => onTouchInput({ brake: 1 })}
              onPointerUp={() => onTouchInput({ brake: 0 })}
              onPointerLeave={() => onTouchInput({ brake: 0 })}
              onPointerCancel={() => onTouchInput({ brake: 0 })}
              className="h-11 w-12 border border-[#e05b42]/50 bg-[#0e1512]/80 text-[11px] font-semibold uppercase text-[#f2c4bb]"
            >
              BRK
            </button>
            <button
              type="button"
              aria-label="Throttle"
              onPointerDown={() => onTouchInput({ throttle: 1 })}
              onPointerUp={() => onTouchInput({ throttle: 0 })}
              onPointerLeave={() => onTouchInput({ throttle: 0 })}
              onPointerCancel={() => onTouchInput({ throttle: 0 })}
              className="h-11 w-14 border border-[#d99b43]/70 bg-[#d99b43]/85 text-[11px] font-semibold uppercase text-[#0e1512]"
            >
              GAS
            </button>
          </div>
        </div>

        {/* Bottom-Right: Hero Speed, Gear, RPM Bar & Surface Readout */}
        <div className="min-w-[156px] border border-[#f2f0e8]/18 bg-[#0e1512]/82 px-4 py-3 text-right">
          <div className="flex items-baseline justify-end gap-2">
            <span
              className="font-mono text-4xl font-bold leading-none tabular-nums text-[#f5f2e9] sm:text-5xl"
              data-testid="hud-speed"
            >
              {hud.speedKmh}
            </span>
            <div className="text-left leading-tight">
              <div className="text-[10px] font-semibold tracking-[0.12em] text-[#9aa89c] uppercase">
                KM/H
              </div>
              <div className="font-mono text-sm font-bold text-[#d99b43]" data-testid="hud-gear">
                {gearLabel}
              </div>
            </div>
          </div>

          {/* Slim RPM gauge bar */}
          <div className="mt-2.5 h-1.5 w-full overflow-hidden bg-[#243129]">
            <div
              className="h-full transition-transform duration-75"
              style={{
                width: '100%',
                backgroundColor: rpmRatio > 0.82 ? '#e05b42' : '#d99b43',
                transform: `scaleX(${rpmRatio})`,
                transformOrigin: 'left center',
              }}
            />
          </div>

          <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] uppercase">
            <span className="text-[#c9d3c9]" data-testid="hud-surface">
              {hud.surface}
            </span>
            <span className="tabular-nums text-[#8f9c91]">
              {hud.rpm} RPM
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function HudIconButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={(e) => {
        e.currentTarget.blur();
        onClick();
      }}
      className={`flex h-9 w-9 cursor-pointer items-center justify-center border transition-colors ${
        active
          ? 'border-[#d99b43] bg-[#d99b43] text-[#0e1512]'
          : 'border-[#f2f0e8]/22 bg-[#0e1512]/80 text-[#e4eae2] hover:border-[#d99b43]/70'
      }`}
    >
      {children}
    </button>
  );
}
