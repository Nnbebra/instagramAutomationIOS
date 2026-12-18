import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { ScreenStreamStatus } from '../../shared/types';

interface DeviceScreenMirrorProps {
  onClose?: () => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  deviceModel?: 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
  ipadWdaUrl?: string;
  iphoneWdaUrl?: string;
}

// Direct WDA helpers for instant execution
async function getDirectWdaSession(wdaBaseUrl = 'http://127.0.0.1:8100'): Promise<string | null> {
  try {
    const sRes = await fetch(`${wdaBaseUrl}/status`, { signal: AbortSignal.timeout(1_500) });
    if (sRes.ok) {
      const sData = await sRes.json();
      if (sData.sessionId) return sData.sessionId;
    }
    const initRes = await fetch(`${wdaBaseUrl}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: {} } }),
      signal: AbortSignal.timeout(3_000),
    });
    if (initRes.ok) {
      const initData = await initRes.json();
      return initData.sessionId || initData.value?.sessionId || null;
    }
  } catch { /* WDA not reached */ }
  return null;
}

async function performDirectTap(x: number, y: number, wdaBaseUrl = 'http://127.0.0.1:8100'): Promise<boolean> {
  const sid = await getDirectWdaSession(wdaBaseUrl);
  if (!sid) return false;
  try {
    const res = await fetch(`${wdaBaseUrl}/session/${sid}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actions: [{
          type: 'pointer',
          id: 'direct_tap',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x, y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      }),
      signal: AbortSignal.timeout(4_000),
    });
    if (res.ok) {
      void fetch(`${wdaBaseUrl}/session/${sid}/actions`, { method: 'DELETE' }).catch(() => {});
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

async function performDirectSwipe(fromX: number, fromY: number, toX: number, toY: number, duration = 250, wdaBaseUrl = 'http://127.0.0.1:8100'): Promise<boolean> {
  const sid = await getDirectWdaSession(wdaBaseUrl);
  if (!sid) return false;
  try {
    const res = await fetch(`${wdaBaseUrl}/session/${sid}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actions: [{
          type: 'pointer',
          id: 'direct_swipe',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 40 },
            { type: 'pointerMove', duration, x: toX, y: toY },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      void fetch(`${wdaBaseUrl}/session/${sid}/actions`, { method: 'DELETE' }).catch(() => {});
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

async function performDirectHome(wdaBaseUrl = 'http://127.0.0.1:8100'): Promise<boolean> {
  try {
    const res = await fetch(`${wdaBaseUrl}/wda/homescreen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch { /* ignore */ }
  return false;
}

export const DeviceScreenMirror: React.FC<DeviceScreenMirrorProps> = ({
  onClose,
  isExpanded = false,
  onToggleExpand,
  deviceModel = 'iphone-7-plus',
  ipadWdaUrl = 'http://192.168.1.39:8100',
  iphoneWdaUrl = 'http://127.0.0.1:8100',
}) => {
  const [activeMirrorDevice, setActiveMirrorDevice] = useState<'iphone-7-plus' | 'ipad-5th-gen'>(
    deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus',
  );

  useEffect(() => {
    if (deviceModel === 'ipad-5th-gen') setActiveMirrorDevice('ipad-5th-gen');
    else if (deviceModel === 'iphone-7-plus') setActiveMirrorDevice('iphone-7-plus');
  }, [deviceModel]);

  const currentWdaUrl = activeMirrorDevice === 'ipad-5th-gen' ? ipadWdaUrl : iphoneWdaUrl;

  const [status, setStatus] = useState<ScreenStreamStatus | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [currentFrameUrl, setCurrentFrameUrl] = useState<string | null>(null);
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const [tapFeedback, setTapFeedback] = useState<string | null>(null);
  const screenImgRef = useRef<HTMLImageElement>(null);
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;

  const dragStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  // Poll status periodically
  const fetchStatus = useCallback(async () => {
    try {
      if (window.testStand?.getScreenStreamStatus) {
        const s = await window.testStand.getScreenStreamStatus();
        setStatus(s);
      }
    } catch {
      // transient
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const interval = setInterval(fetchStatus, 3_000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  // High-performance, rock-solid frame loader using Base64 Data URLs
  // Completely immune to CSP blob restrictions, CORS, and memory leak revocation bugs
  useEffect(() => {
    let isMounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const loadNextFrame = async () => {
      if (isPausedRef.current) return;
      try {
        let frameDataUrl: string | null = null;

        // 1. Try IPC frame provider first (direct node buffer -> base64 data url)
        if (window.testStand?.getScreenFrame) {
          try {
            frameDataUrl = await window.testStand.getScreenFrame();
          } catch {
            // IPC fallback
          }
        }

        if (frameDataUrl && isMounted) {
          setCurrentFrameUrl(frameDataUrl);
        }
      } catch {
        // streamer reconnecting
      } finally {
        if (isMounted && !isPausedRef.current) {
          timer = setTimeout(loadNextFrame, 500);
        }
      }
    };

    void loadNextFrame();

    return () => {
      isMounted = false;
      if (timer) clearTimeout(timer);
    };
  }, [isPaused]);

  const handleToggleStream = async () => {
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    try {
      if (window.testStand?.toggleScreenStream) {
        const s = await window.testStand.toggleScreenStream(!nextPaused);
        setStatus(s);
      }
    } catch {
      // ignore
    }
  };

  const handleManualRefresh = async () => {
    void fetchStatus();
    try {
      if (window.testStand?.getScreenFrame) {
        const f = await window.testStand.getScreenFrame();
        if (f) {
          setCurrentFrameUrl(f);
          return;
        }
      }
    } catch {
      // ignore
    }
  };

  // Record mouse down for tap/swipe detection
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!screenImgRef.current) return;
    const rect = screenImgRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    if (clickX >= 0 && clickY >= 0 && clickX <= rect.width && clickY <= rect.height) {
      dragStartRef.current = { x: clickX, y: clickY, time: Date.now() };
    }
  };

  // Perform tap or swipe on mouse up
  const handleMouseUp = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!screenImgRef.current || !dragStartRef.current) return;
    const rect = screenImgRef.current.getBoundingClientRect();
    const upX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const upY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const start = dragStartRef.current;
    dragStartRef.current = null;

    const deltaX = upX - start.x;
    const deltaY = upY - start.y;
    const distance = Math.hypot(deltaX, deltaY);
    const duration = Date.now() - start.time;

    // Convert CSS pixel coordinates inside image to device native coordinates (414x736 on iPhone, 1024x768 on iPad 5)
    const targetWidth = activeMirrorDevice === 'ipad-5th-gen' ? 1024 : 414;
    const targetHeight = activeMirrorDevice === 'ipad-5th-gen' ? 768 : 736;
    const toDevice = (px: number, py: number) => ({
      x: Math.round(Math.max(0, Math.min(1, px / rect.width)) * targetWidth),
      y: Math.round(Math.max(0, Math.min(1, py / rect.height)) * targetHeight),
    });

    if (distance < 14) {
      // It's a Click / Tap
      const pt = toDevice(start.x, start.y);

      // Show visual ripple
      const rippleId = Date.now();
      setTapRipple({ x: start.x, y: start.y, id: rippleId });
      setTimeout(() => {
        setTapRipple(prev => (prev?.id === rippleId ? null : prev));
      }, 600);

      try {
        let ok = false;
        if (window.testStand?.tapScreen) {
          const res = await window.testStand.tapScreen(pt.x, pt.y);
          ok = typeof res === 'boolean' ? res : Boolean(res?.success);
        }
        if (!ok) {
          ok = await performDirectTap(pt.x, pt.y, currentWdaUrl);
        }
        setTapFeedback(ok ? `Тап (${pt.x}, ${pt.y})` : 'WDA не отвечает');
        setTimeout(() => setTapFeedback(null), 1_800);
      } catch {
        const ok = await performDirectTap(pt.x, pt.y, currentWdaUrl);
        setTapFeedback(ok ? `Тап (${pt.x}, ${pt.y})` : 'Ошибка тапа');
        setTimeout(() => setTapFeedback(null), 1_800);
      }
    } else {
      // It's a Drag / Swipe gesture
      const fromPt = toDevice(start.x, start.y);
      const toPt = toDevice(upX, upY);
      const swipeDuration = Math.max(120, Math.min(700, duration));

      let dirLabel = 'Свайп';
      if (Math.abs(deltaY) > Math.abs(deltaX)) {
        dirLabel = deltaY < 0 ? '↑ Свайп вверх' : '↓ Свайп вниз';
      } else {
        dirLabel = deltaX < 0 ? '← Свайп влево' : '→ Свайп вправо';
      }

      try {
        let ok = false;
        if (window.testStand?.swipeScreen) {
          const res = await window.testStand.swipeScreen(fromPt.x, fromPt.y, toPt.x, toPt.y, swipeDuration);
          ok = Boolean(res?.success);
        }
        if (!ok) {
          ok = await performDirectSwipe(fromPt.x, fromPt.y, toPt.x, toPt.y, swipeDuration, currentWdaUrl);
        }
        setTapFeedback(ok ? dirLabel : 'Ошибка свайпа');
        setTimeout(() => setTapFeedback(null), 1_800);
      } catch {
        const ok = await performDirectSwipe(fromPt.x, fromPt.y, toPt.x, toPt.y, swipeDuration, currentWdaUrl);
        setTapFeedback(ok ? dirLabel : 'Ошибка свайпа');
        setTimeout(() => setTapFeedback(null), 1_800);
      }
    }
  };

  // Hardware Home button press
  const handleHomeButton = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      let ok = false;
      if (window.testStand?.pressHomeScreen) {
        const res = await window.testStand.pressHomeScreen();
        ok = Boolean(res?.success);
      }
      if (!ok) {
        ok = await performDirectHome();
      }
      setTapFeedback(ok ? '🔘 Кнопка Домой' : 'Не удалось нажать Домой');
      setTimeout(() => setTapFeedback(null), 1_800);
    } catch {
      const ok = await performDirectHome();
      setTapFeedback(ok ? '🔘 Кнопка Домой' : 'Ошибка кнопки Домой');
      setTimeout(() => setTapFeedback(null), 1_800);
    }
  };

  return (
    <div className={`device-mirror-card ${isExpanded ? 'expanded' : ''}`} data-testid="device-screen-mirror">
      {/* Mirror Header */}
      <div className="mirror-header">
        <div className="mirror-title-group">
          <div className="eyebrow">ЭКРАН УСТРОЙСТВА</div>
          <div className="mirror-name-row">
            <h4>{activeMirrorDevice === 'ipad-5th-gen' ? 'iPad 5 (9.7")' : 'iPhone 11 Pro Max'}</h4>
            {deviceModel === 'both-devices' && (
              <div style={{ display: 'inline-flex', gap: '4px', marginLeft: '8px' }}>
                <button
                  type="button"
                  style={{
                    padding: '2px 8px',
                    fontSize: '10.5px',
                    fontWeight: 650,
                    borderRadius: '4px',
                    border: '1px solid #3b82f6',
                    background: activeMirrorDevice === 'iphone-7-plus' ? '#2563eb' : 'transparent',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                  onClick={() => setActiveMirrorDevice('iphone-7-plus')}
                  title="Экран iPhone (USB: 127.0.0.1:8100)"
                >
                  📱 iPhone (USB)
                </button>
                <button
                  type="button"
                  style={{
                    padding: '2px 8px',
                    fontSize: '10.5px',
                    fontWeight: 650,
                    borderRadius: '4px',
                    border: '1px solid #10b981',
                    background: activeMirrorDevice === 'ipad-5th-gen' ? '#059669' : 'transparent',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                  onClick={() => setActiveMirrorDevice('ipad-5th-gen')}
                  title="Экран iPad (Wi-Fi: 192.168.1.39:8100)"
                >
                  📟 iPad (Wi-Fi)
                </button>
              </div>
            )}
            <span className={`live-tag ${status?.connected && !isPaused ? 'live' : 'offline'}`}>
              <span className="live-pulse" />
              {isPaused ? 'ПАУЗА' : status?.connected ? `LIVE ${status.fps ? `${status.fps} FPS` : ''}` : 'ПОДКЛЮЧЕНИЕ'}
            </span>
          </div>
        </div>

        <div className="mirror-controls">
          <button
            type="button"
            className={`icon-btn ${isPaused ? 'resume' : 'pause'}`}
            onClick={handleToggleStream}
            title={isPaused ? 'Возобновить трансляцию' : 'Приостановить поток'}
          >
            {isPaused ? '▶' : '⏸'}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={handleManualRefresh}
            title="Обновить кадр вручную"
          >
            ↻
          </button>
          {onToggleExpand && (
            <button
              type="button"
              className="icon-btn expand-btn"
              onClick={onToggleExpand}
              title={isExpanded ? 'Свернуть' : 'Развернуть'}
            >
              {isExpanded ? '⤡' : '⤢'}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="icon-btn close-btn"
              onClick={onClose}
              title="Закрыть панель экрана"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Phone Case Frame */}
      <div className="iphone-case">
        {/* Top Speaker & Camera Bezel */}
        <div className="iphone-top-bezel">
          <div className="camera-dot" />
          <div className="speaker-slit" />
        </div>

        {/* Screen Display Area with interactive touch & swipe */}
        <div
          className="iphone-screen-viewport"
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          title="Кликните для тапа, потяните для свайпа"
        >
          {currentFrameUrl ? (
            <img
              ref={screenImgRef}
              src={currentFrameUrl}
              alt="Экран iPhone"
              className="iphone-stream-img"
              draggable={false}
            />
          ) : !status?.connected ? (
            <div className="screen-offline-placeholder">
              <div className="phone-icon-animated">📱</div>
              <strong>Связь с iPhone...</strong>
              <small>Проверьте USB-кабель и разблокировку телефона</small>
              <button
                type="button"
                className="secondary retry-btn"
                onClick={handleManualRefresh}
              >
                Повторить попытку
              </button>
            </div>
          ) : (
            <div className="screen-offline-placeholder">
              <div className="phone-icon-animated">📱</div>
              <strong>Загрузка экрана...</strong>
              <small>Получение видеопотока с устройства</small>
            </div>
          )}

          {/* Touch Ripple Effect */}
          {tapRipple && (
            <span
              className="touch-ripple"
              style={{ left: tapRipple.x, top: tapRipple.y }}
            />
          )}

          {/* Interactive Tap/Swipe Notification Badge */}
          {tapFeedback && (
            <div className="tap-toast-pill">
              {tapFeedback}
            </div>
          )}
        </div>

        {/* Bottom Home Button Bezel (Interactive) */}
        <div
          className="iphone-bottom-bezel interactive"
          onClick={handleHomeButton}
          title="Нажмите кнопку Домой (Home)"
        >
          <div className="home-button-ring" />
        </div>
      </div>

      {/* Mirror Footer Status */}
      <div className="mirror-footer">
        <span className="footer-status-text">
          {status?.connected
            ? 'USB Lockdown stream · Тап, свайп и Home активны'
            : (status?.error || 'Ожидание подключения...')}
        </span>
        <span className="port-badge">порт {status?.port || 8199}</span>
      </div>
    </div>
  );
};
