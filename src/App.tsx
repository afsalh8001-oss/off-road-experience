import { useCallback, useEffect, useRef, useState } from 'react';
import {
  OffroadGameEngine,
  type GamePhase,
  type HudSnapshot,
  type ShowroomMode,
} from './game/engine';
import {
  loadSettings,
  saveSettings,
  type GameSettings,
  type PaintColorId,
} from './game/settings';
import { LoadingScreen } from './components/LoadingScreen';
import { MainMenu } from './components/MainMenu';
import { ShowroomOverlay } from './components/ShowroomOverlay';
import { HudOverlay } from './components/HudOverlay';
import { SettingsModal } from './components/SettingsModal';
import { PauseModal } from './components/PauseModal';

const INITIAL_HUD: HudSnapshot = {
  speedKmh: 0,
  rpm: 0,
  gear: 0,
  altitudeM: 1520,
  compassDir: 'N',
  compassDeg: 0,
  surface: 'tar',
  lowRange: false,
  diffLock: false,
  headlights: true,
  wipers: false,
  doorsOpen: false,
  cameraMode: 'chase',
  fps: 60,
  distanceM: 0,
  vehicleX: 0,
  vehicleZ: 14,
  heading: 0,
  roadS: 14,
  inBananaTrail: false,
  ignitionPhase: 'off',
  clutchActive: false,
  shiftActive: false,
  indicatorDir: 0,
  notice: null,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<OffroadGameEngine | null>(null);
  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const settingsRef = useRef<GameSettings>(settings);
  settingsRef.current = settings;

  const [phase, setPhase] = useState<GamePhase>('loading');
  const [showroomMode, setShowroomMode] = useState<ShowroomMode>('exterior');
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadLabel, setLoadLabel] = useState('Preparing Munnar hills');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [webglError, setWebglError] = useState<string | null>(null);

  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;

  // Keep body data-state synchronized for accessibility and state checks
  useEffect(() => {
    document.body.dataset.state = phase;
  }, [phase]);

  const applyPhase = useCallback((next: GamePhase) => {
    phaseRef.current = next;
    setPhase(next);
    document.body.dataset.state = next;
    engineRef.current?.setPhase(next);
  }, []);

  const handleSettingsChange = useCallback((next: GameSettings) => {
    setSettings(next);
    saveSettings(next);
    engineRef.current?.applySettings(next);
  }, []);

  const handleToggleMute = useCallback(() => {
    const cur = settingsRef.current;
    handleSettingsChange({ ...cur, muted: !cur.muted });
  }, [handleSettingsChange]);

  const handleSelectPaint = useCallback((id: PaintColorId) => {
    const cur = settingsRef.current;
    const next = { ...cur, paintColor: id };
    setSettings(next);
    saveSettings(next);
    engineRef.current?.setPaintColor(id);
  }, []);

  const handleOpenShowroom = useCallback(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    setShowroomMode('exterior');
    applyPhase('showroom');
  }, [applyPhase]);

  const handleShowroomModeChange = useCallback((mode: ShowroomMode) => {
    setShowroomMode(mode);
    engineRef.current?.setShowroomMode(mode);
  }, []);

  // Mount Three.js WebGL2 engine once in isolated container
  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const autostart = new URLSearchParams(window.location.search).get('autostart') === '1';

    try {
      const engine = new OffroadGameEngine(el, settingsRef.current, {
        onLoadProgress: (progress, label) => {
          setLoadProgress(progress);
          setLoadLabel(label);
        },
        onFirstFrameRendered: () => {
          const target: GamePhase = autostart ? 'playing' : 'title';
          phaseRef.current = target;
          setPhase(target);
          document.body.dataset.state = target;
          engine.setPhase(target);
        },
        onHudUpdate: (snapshot) => {
          setHud(snapshot);
        },
        onPhaseRequestPause: () => {
          if (settingsOpenRef.current) {
            setSettingsOpen(false);
            return;
          }
          if (phaseRef.current === 'playing') {
            phaseRef.current = 'paused';
            setPhase('paused');
            document.body.dataset.state = 'paused';
            engine.setPhase('paused');
          }
        },
        onQuickToggleSetting: (key) => {
          if (key === 'muted') {
            const cur = settingsRef.current;
            const next = { ...cur, muted: !cur.muted };
            setSettings(next);
            saveSettings(next);
            engine.applySettings(next);
          }
        },
      });
      engineRef.current = engine;
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'WebGL2 unavailable in this browser.');
    }

    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // Single authoritative keyboard handler for Title / Showroom / Pause / Settings handshake
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (settingsOpenRef.current && e.code === 'Escape') {
        e.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (phaseRef.current === 'title' && !settingsOpenRef.current) {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          applyPhase('playing');
        }
      } else if (phaseRef.current === 'showroom') {
        if (e.code === 'Escape') {
          e.preventDefault();
          applyPhase('title');
        } else if (e.code === 'KeyO') {
          e.preventDefault();
          engineRef.current?.toggleDoors();
        } else if (e.code === 'KeyH') {
          e.preventDefault();
          engineRef.current?.toggleHeadlights();
        } else if (e.code === 'KeyF') {
          e.preventDefault();
          engineRef.current?.toggleWipers();
        }
      } else if (phaseRef.current === 'playing') {
        if (e.code === 'Escape' || e.code === 'KeyP') {
          e.preventDefault();
          applyPhase('paused');
        }
      } else if (phaseRef.current === 'paused') {
        if (e.code === 'Escape' || e.code === 'KeyP') {
          e.preventDefault();
          if (settingsOpenRef.current) {
            setSettingsOpen(false);
          } else {
            applyPhase('playing');
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [applyPhase]);

  const handlePlay = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    applyPhase('playing');
  };

  const handleRestart = () => {
    engineRef.current?.restartFromStart();
    applyPhase('playing');
  };

  const handleQuitToMenu = () => {
    setSettingsOpen(false);
    engineRef.current?.restartFromStart();
    applyPhase('title');
  };

  if (webglError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#0e1512] p-8 text-center text-[#f2f0e8]">
        <h1 className="text-3xl font-bold tracking-[0.06em]" style={{ fontFamily: 'var(--font-display)' }}>
          OFF ROAD EXPERIENCE
        </h1>
        <p className="mt-3 max-w-md text-sm text-[#aeb9af]">{webglError}</p>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0e1512]">
      {/* Isolated WebGL2 canvas mount container */}
      <div ref={mountRef} className="fixed inset-0 h-full w-full" data-testid="game-viewport" />

      {phase === 'loading' && (
        <LoadingScreen progress={loadProgress} label={loadLabel} />
      )}

      {phase === 'title' && !settingsOpen && (
        <MainMenu
          paintColor={settings.paintColor}
          onPlay={handlePlay}
          onOpenShowroom={handleOpenShowroom}
          onOpenSettings={() => setSettingsOpen(true)}
          onSelectPaint={handleSelectPaint}
        />
      )}

      {phase === 'showroom' && (
        <ShowroomOverlay
          mode={showroomMode}
          paintColor={settings.paintColor}
          doorsOpen={hud.doorsOpen}
          headlights={hud.headlights}
          wipers={hud.wipers}
          onModeChange={handleShowroomModeChange}
          onSelectPaint={handleSelectPaint}
          onToggleDoors={() => engineRef.current?.toggleDoors()}
          onToggleLights={() => engineRef.current?.toggleHeadlights()}
          onToggleWipers={() => engineRef.current?.toggleWipers()}
          onPlay={handlePlay}
          onBack={() => applyPhase('title')}
          onLoadGlb={(file) => {
            void engineRef.current?.loadVehicleGlb(file);
          }}
        />
      )}

      {phase === 'playing' && (
        <HudOverlay
          hud={hud}
          showFps={settings.showFps}
          muted={settings.muted}
          onToggleCamera={() => engineRef.current?.toggleCamera()}
          onToggleLights={() => engineRef.current?.toggleHeadlights()}
          onToggleWipers={() => engineRef.current?.toggleWipers()}
          onToggleLowRange={() => engineRef.current?.toggleLowRange()}
          onToggleDiffLock={() => engineRef.current?.toggleDiffLocks()}
          onToggleMute={handleToggleMute}
          onResetToRoad={() => engineRef.current?.resetToRoad()}
          onPause={() => applyPhase('paused')}
          onIgnitionPress={() => engineRef.current?.pressIgnition()}
          onIgnitionRelease={() => engineRef.current?.releaseIgnition()}
          onShiftGear={(delta) => engineRef.current?.shiftGear(delta)}
          onTouchInput={(p) => engineRef.current?.setTouchInput(p)}
        />
      )}

      {phase === 'paused' && !settingsOpen && (
        <PauseModal
          hud={hud}
          onResume={() => applyPhase('playing')}
          onOpenSettings={() => setSettingsOpen(true)}
          onRestart={handleRestart}
          onQuitToMenu={handleQuitToMenu}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onChange={handleSettingsChange}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
