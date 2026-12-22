import React, { useMemo, useRef, useState, useEffect, Suspense } from 'react';
import { Canvas, useThree, useFrame, type ThreeEvent } from '@react-three/fiber';
import { Image as DreiImage, OrbitControls, PerspectiveCamera, Grid, Line, Text } from '@react-three/drei';
import * as THREE from 'three';
import type { DetectionBox, DetectionsJson, ImageItem } from '../types/panorama';
import { CSV_OPTIONS, type IdentificationData, type TomatoRecord } from '../App';

const BUILD_TIME = new Date().toLocaleString('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export const IMAGE_WIDTH = 3.2;
export const IMAGE_HEIGHT = 2.4;
const ROW_GAP = 0.25;

const OPACITY_VISIBLE = 0.95;
const OPACITY_INVISIBLE = 0.5;
const CURVE_FACTOR = 0.000015;
const DEFAULT_CONFIDENCE_THRESHOLD = 0.25;

type DisplayMode = 'detection_only' | 'compare' | 'original_only';
type ViewerMode = 'single' | 'group';

interface FlipbookState {
  seasonId: number;
  history: TomatoRecord[];      // 日付・ファイル名昇順の全履歴
  uniqueDates: string[];        // このシーズンIDが存在する日付一覧（昇順）
  initialIndex: number;
}

const formatDateLabel = (d: string) => {
  if (/^\d{8}$/.test(d)) {
    return `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6, 8)}`;
  }
  return d;
};

const toInputDate = (d: string) => {
  if (/^\d{8}$/.test(d)) {
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }
  return '';
};

const fromInputDate = (d: string) => d.replace(/-/g, '');

// パラパラ漫画ディスプレイ本体（仮想視点回転・ズーム・同一日付内の端クリック移動・全体/個別切替・カレンダー・詳細パネル）
const TomatoFlipbookModal = ({
  state,
  identificationData,
  onClose,
}: {
  state: FlipbookState;
  identificationData: IdentificationData;
  onClose: () => void;
}) => {
  const [currentIndex, setCurrentIndex] = useState(state.initialIndex);
  const [viewerMode, setViewerMode] = useState<ViewerMode>('single');
  const [showDetailPanel, setShowDetailPanel] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null);

  // クリックしながら仮想視点（首振り）を動かす状態
  const [zoom, setZoom] = useState(1);
  const [viewAngle, setViewAngle] = useState({ yaw: 0, pitch: 0 });
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origYaw: number;
    origPitch: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    origYaw: 0,
    origPitch: 0,
  });
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // キャッシュ済みですでに読込完了している画像でも確実に naturalWidth / naturalHeight を取得する
  const syncImageSize = () => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setNatSize({ w: img.naturalWidth, h: img.naturalHeight });
    }
  };

  useEffect(() => {
    setCurrentIndex(state.initialIndex);
    setViewerMode('single');
    setZoom(1);
    setViewAngle({ yaw: 0, pitch: 0 });
    requestAnimationFrame(syncImageSize);
  }, [state]);

  const currentRecord = state.history[currentIndex] || state.history[0];
  const currentDate = currentRecord.date;
  const currentDatePos = state.uniqueDates.indexOf(currentDate);
  const prevDate = currentDatePos > 0 ? state.uniqueDates[currentDatePos - 1] : null;
  const nextDate =
    currentDatePos >= 0 && currentDatePos < state.uniqueDates.length - 1
      ? state.uniqueDates[currentDatePos + 1]
      : null;

  // 同じ画像内のすべての実（全体表示で他を青枠にするため）
  const sameImageRecords = useMemo(() => {
    return (
      identificationData.recordsByImageKey[currentRecord.imageKey] ||
      identificationData.recordsByFilename[currentRecord.filename] || [currentRecord]
    );
  }, [identificationData, currentRecord]);

  // 現在の画像と「同じ日付」に属する履歴インデックス一覧
  const sameDateIndices = useMemo(() => {
    return state.history
      .map((rec, idx) => ({ rec, idx }))
      .filter((x) => x.rec.date === currentDate)
      .map((x) => x.idx);
  }, [state.history, currentDate]);

  const posInSameDate = sameDateIndices.indexOf(currentIndex);
  const canMovePrevInDay = posInSameDate > 0;
  const canMoveNextInDay = posInSameDate >= 0 && posInSameDate < sameDateIndices.length - 1;

  // 指定した日付で「正面に一番近い」インデックスを探す
  const findBestIndexForDate = (targetDate: string) => {
    const indices = state.history
      .map((rec, idx) => ({ rec, idx }))
      .filter((x) => x.rec.date === targetDate);
    if (indices.length === 0) return currentIndex;
    return indices[0].idx;
  };

  const jumpToDate = (targetDate: string) => {
    const idx = findBestIndexForDate(targetDate);
    setCurrentIndex(idx);
    setZoom(1);
    setViewAngle({ yaw: 0, pitch: 0 });
    setShowCalendar(false);
    requestAnimationFrame(syncImageSize);
  };

  // 同じ日付の中だけで前後に移動する
  const moveFrame = (delta: number) => {
    const nextPos = posInSameDate + delta;
    if (nextPos < 0 || nextPos >= sameDateIndices.length) return;
    const nextIdx = sameDateIndices[nextPos];
    if (nextIdx !== currentIndex) {
      setCurrentIndex(nextIdx);
      setZoom(1);
      setViewAngle({ yaw: 0, pitch: 0 });
      requestAnimationFrame(syncImageSize);
    }
  };

  // 仮想視点（rotateY / rotateX）＋ 個別ズームの計算（実描画サイズ基準）
  const computedImageStyle = useMemo<React.CSSProperties>(() => {
    const base: React.CSSProperties = {
      position: 'relative',
      width: '100%',
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      transformOrigin: 'center center',
      transformStyle: 'preserve-3d',
      transition: dragRef.current.active ? 'none' : 'transform 0.12s ease-out',
    };

    const rotateTransform = `rotateY(${viewAngle.yaw}deg) rotateX(${viewAngle.pitch}deg)`;

    if (viewerMode === 'single' && natSize && viewportRef.current) {
      const vpW = viewportRef.current.clientWidth || 720;
      const vpH = viewportRef.current.clientHeight || 420;
      const imgRatio = natSize.w / natSize.h;
      const vpRatio = vpW / vpH;
      const renderW = imgRatio > vpRatio ? vpW : vpH * imgRatio;
      const renderH = imgRatio > vpRatio ? vpW / imgRatio : vpH;

      const boxCxPct = currentRecord.cx / natSize.w;
      const boxCyPct = currentRecord.cy / natSize.h;
      const boxWRatio = Math.max(0.05, currentRecord.width / natSize.w);
      const boxHRatio = Math.max(0.05, currentRecord.height / natSize.h);
      const baseScale = Math.min(0.62 / boxWRatio, 0.62 / boxHRatio, 6.0);
      const totalScale = Math.max(1.2, baseScale) * zoom;

      const tx = (0.5 - boxCxPct) * renderW * totalScale;
      const ty = (0.5 - boxCyPct) * renderH * totalScale;

      return {
        ...base,
        transform: `${rotateTransform} translate(${tx}px, ${ty}px) scale(${totalScale})`,
      };
    }

    return {
      ...base,
      transform: `${rotateTransform} scale(${zoom})`,
    };
  }, [viewerMode, natSize, currentRecord, zoom, viewAngle]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    setZoom((prev) => Math.max(0.5, Math.min(8, prev * factor)));
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origYaw: viewAngle.yaw,
      origPitch: viewAngle.pitch,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      dragRef.current.moved = true;
    }

    // 動いた量に応じて首振り角度を計算（±35度で制限）
    const sensitivity = 0.15;
    const nextYaw = Math.max(-35, Math.min(35, dragRef.current.origYaw + dx * sensitivity));
    const nextPitch = Math.max(-35, Math.min(35, dragRef.current.origPitch - dy * sensitivity));
    setViewAngle({ yaw: nextYaw, pitch: nextPitch });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (wasMoved || !viewportRef.current) return;

    // 画面端をクリックしたら同じ日付内でその方向の撮影画像へ移動
    const rect = viewportRef.current.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    if (relX < 0.18) {
      moveFrame(-1);
    } else if (relX > 0.82) {
      moveFrame(1);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000000,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        pointerEvents: 'none',
        padding: '20px',
      }}
    >
      <div style={{ display: 'flex', gap: '12px', alignItems: 'stretch', pointerEvents: 'auto' }}>
        {/* メインのパラパラ漫画ディスプレイ */}
        <div
          style={{
            width: '720px',
            maxWidth: '90vw',
            background: 'rgba(17, 24, 39, 0.96)',
            border: '2px solid #22c55e',
            borderRadius: '12px',
            color: '#fff',
            fontFamily: 'sans-serif',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.8)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* ヘッダー部分 */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              padding: '10px 14px',
              background: '#0f172a',
              borderBottom: '1px solid #334155',
              position: 'relative',
            }}
          >
            {/* 左：シーズン番号と日時 */}
            <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#4ade80' }}>
              {viewerMode === 'single' ? (
                <>
                  シーズン番号: S:{currentRecord.seasonId} ｜ 日時: {formatDateLabel(currentRecord.date)}
                </>
              ) : (
                <>
                  全体表示（房） ｜ S:{currentRecord.seasonId} ｜ {formatDateLabel(currentRecord.date)}
                </>
              )}
            </div>

            {/* 中央：「全体を見る」「個別に見る」ボタン */}
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                onClick={() => {
                  setViewerMode('single');
                  setZoom(1);
                  setViewAngle({ yaw: 0, pitch: 0 });
                }}
                style={{
                  background: viewerMode === 'single' ? '#16a34a' : '#334155',
                  color: '#fff',
                  border: '1px solid #4ade80',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                }}
              >
                個別に見る
              </button>
              <button
                onClick={() => {
                  setViewerMode('group');
                  setZoom(1);
                  setViewAngle({ yaw: 0, pitch: 0 });
                }}
                style={{
                  background: viewerMode === 'group' ? '#2563eb' : '#334155',
                  color: '#fff',
                  border: '1px solid #60a5fa',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                }}
              >
                全体を見る
              </button>
            </div>

            {/* 右：カレンダー ＆ 閉じるボタン */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button
                onClick={() => setShowCalendar((v) => !v)}
                style={{
                  background: '#1e293b',
                  color: '#fff',
                  border: '1px solid #64748b',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
                title="日付を選択"
              >
                📅 カレンダー
              </button>
              <button
                onClick={onClose}
                style={{
                  background: '#374151',
                  color: '#fff',
                  border: '1px solid #6b7280',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </div>

            {/* カレンダーポップオーバー */}
            {showCalendar && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  right: '14px',
                  marginTop: '6px',
                  background: '#1e293b',
                  border: '1px solid #475569',
                  borderRadius: '8px',
                  padding: '10px',
                  zIndex: 50,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                  width: '210px',
                }}
              >
                <div style={{ fontSize: '11px', color: '#cbd5e1', marginBottom: '6px' }}>
                  日付を選択して移動:
                </div>
                <input
                  type="date"
                  value={toInputDate(currentDate)}
                  onChange={(e) => {
                    const picked = fromInputDate(e.target.value);
                    if (state.uniqueDates.includes(picked)) {
                      jumpToDate(picked);
                    }
                  }}
                  style={{
                    width: '100%',
                    marginBottom: '8px',
                    padding: '4px',
                    borderRadius: '4px',
                    border: '1px solid #64748b',
                    background: '#0f172a',
                    color: '#fff',
                  }}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '120px', overflowY: 'auto' }}>
                  {state.uniqueDates.map((d) => (
                    <button
                      key={d}
                      onClick={() => jumpToDate(d)}
                      style={{
                        padding: '3px 6px',
                        fontSize: '11px',
                        borderRadius: '4px',
                        border: 'none',
                        cursor: 'pointer',
                        background: d === currentDate ? '#22c55e' : '#334155',
                        color: d === currentDate ? '#000' : '#fff',
                        fontWeight: d === currentDate ? 'bold' : 'normal',
                      }}
                    >
                      {formatDateLabel(d)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 画像表示エリア（仮想視点回転・ホイールズーム・同一日付内の端クリック移動） */}
          <div
            ref={viewportRef}
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => {
              dragRef.current.active = false;
            }}
            style={{
              position: 'relative',
              width: '100%',
              height: '420px',
              background: '#000',
              overflow: 'hidden',
              perspective: '900px',
              cursor: dragRef.current.active ? 'grabbing' : 'grab',
              userSelect: 'none',
            }}
          >
            <div style={computedImageStyle}>
              {/* 内側 div を「黒帯を除いた画像ピッタリ」のサイズにする */}
              <div
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  lineHeight: 0,
                }}
              >
                <img
                  ref={imgRef}
                  src={currentRecord.imageUrl}
                  alt={currentRecord.filename}
                  draggable={false}
                  onLoad={(e) => {
                    setNatSize({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    });
                  }}
                  style={{
                    maxWidth: '720px',
                    maxHeight: '420px',
                    width: 'auto',
                    height: 'auto',
                    display: 'block',
                    pointerEvents: 'none',
                  }}
                />

                {/* 全体モードのとき: クリックした実を赤、他の実を青で囲む */}
                {viewerMode === 'group' && natSize && (
                  <>
                    {sameImageRecords.map((rec) => {
                      const isTarget = rec.seasonId === currentRecord.seasonId;
                      const color = isTarget ? '#ef4444' : '#3b82f6';
                      return (
                        <div
                          key={rec.globalId}
                          style={{
                            position: 'absolute',
                            left: `${(rec.x1 / natSize.w) * 100}%`,
                            top: `${(rec.y1 / natSize.h) * 100}%`,
                            width: `${(rec.width / natSize.w) * 100}%`,
                            height: `${(rec.height / natSize.h) * 100}%`,
                            border: `3px solid ${color}`,
                            boxSizing: 'border-box',
                            pointerEvents: 'none',
                          }}
                        />
                      );
                    })}
                  </>
                )}
              </div>
            </div>

            {/* 端クリック移動の薄いガイド（同じ日付内に前/次があるときだけ表示） */}
            {canMovePrevInDay && (
              <div
                style={{
                  position: 'absolute',
                  left: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'rgba(255,255,255,0.6)',
                  fontSize: '20px',
                  pointerEvents: 'none',
                }}
              >
                ‹
              </div>
            )}
            {canMoveNextInDay && (
              <div
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'rgba(255,255,255,0.6)',
                  fontSize: '20px',
                  pointerEvents: 'none',
                }}
              >
                ›
              </div>
            )}
          </div>

          {/* フッター：前の日 / 詳細 / 次の日 */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 14px',
              background: '#0f172a',
              borderTop: '1px solid #334155',
            }}
          >
            <button
              disabled={!prevDate}
              onClick={() => prevDate && jumpToDate(prevDate)}
              style={{
                background: prevDate ? '#1e293b' : '#111827',
                color: prevDate ? '#fff' : '#475569',
                border: '1px solid #475569',
                borderRadius: '6px',
                padding: '6px 12px',
                cursor: prevDate ? 'pointer' : 'not-allowed',
                fontSize: '12px',
                fontWeight: 'bold',
              }}
            >
              ＜ 前の日{prevDate ? `（${formatDateLabel(prevDate)}）` : ''}
            </button>

            <button
              onClick={() => setShowDetailPanel((v) => !v)}
              style={{
                background: showDetailPanel ? '#0d9488' : '#334155',
                color: '#fff',
                border: '1px solid #2dd4bf',
                borderRadius: '6px',
                padding: '6px 18px',
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 'bold',
              }}
            >
              詳細
            </button>

            <button
              disabled={!nextDate}
              onClick={() => nextDate && jumpToDate(nextDate)}
              style={{
                background: nextDate ? '#1e293b' : '#111827',
                color: nextDate ? '#fff' : '#475569',
                border: '1px solid #475569',
                borderRadius: '6px',
                padding: '6px 12px',
                cursor: nextDate ? 'pointer' : 'not-allowed',
                fontSize: '12px',
                fontWeight: 'bold',
              }}
            >
              次の日{nextDate ? `（${formatDateLabel(nextDate)}）` : ''} ＞
            </button>
          </div>
        </div>

        {/* 右隣に表示される詳細パネル（無地） */}
        {showDetailPanel && (
          <div
            style={{
              width: '260px',
              background: '#f8fafc',
              border: '2px solid #94a3b8',
              borderRadius: '12px',
              boxShadow: '0 16px 40px rgba(0, 0, 0, 0.5)',
            }}
          />
        )}
      </div>
    </div>
  );
};

// カメラのスムーズな追従制御
const CameraRig = ({
  targetX,
  targetY,
  defaultZ,
  navTrigger,
  resetTrigger,
}: {
  targetX: number;
  targetY: number;
  defaultZ: number;
  navTrigger: number;
  resetTrigger: number;
}) => {
  const { camera, controls } = useThree();
  const isTransitioning = useRef(false);
  const lastNavTrigger = useRef(navTrigger);
  const lastResetTrigger = useRef(resetTrigger);

  const goalTarget = useRef(new THREE.Vector3(targetX, targetY, 0));
  const goalCamPos = useRef(new THREE.Vector3(targetX, targetY, defaultZ));

  useEffect(() => {
    if (navTrigger !== lastNavTrigger.current) {
      lastNavTrigger.current = navTrigger;
      const orbit = controls as unknown as { target: THREE.Vector3 } | null;
      const currentTarget = orbit ? orbit.target.clone() : new THREE.Vector3(targetX, targetY, 0);
      const offset = camera.position.clone().sub(currentTarget);
      const nextTarget = new THREE.Vector3(targetX, currentTarget.y, currentTarget.z);
      goalTarget.current.copy(nextTarget);
      goalCamPos.current.copy(nextTarget).add(offset);
      isTransitioning.current = true;
    }
  }, [navTrigger, targetX, targetY, camera, controls]);

  useEffect(() => {
    if (resetTrigger !== lastResetTrigger.current) {
      lastResetTrigger.current = resetTrigger;
      goalTarget.current.set(targetX, targetY, 0);
      goalCamPos.current.set(targetX, targetY, defaultZ);
      isTransitioning.current = true;
    }
  }, [resetTrigger, targetX, targetY, defaultZ]);

  useEffect(() => {
    const orbit = controls as unknown as {
      addEventListener?: (event: string, listener: () => void) => void;
      removeEventListener?: (event: string, listener: () => void) => void;
    } | null;

    if (!orbit || !orbit.addEventListener || !orbit.removeEventListener) return;
    const handleUserInteract = () => {
      isTransitioning.current = false;
    };
    orbit.addEventListener('start', handleUserInteract);
    return () => {
      orbit.removeEventListener?.('start', handleUserInteract);
    };
  }, [controls]);

  useFrame((_, delta) => {
    if (!isTransitioning.current) return;
    const dampSpeed = Math.min(1, 6 * delta);
    const orbit = controls as unknown as { target: THREE.Vector3; update: () => void } | null;
    camera.position.lerp(goalCamPos.current, dampSpeed);
    if (orbit) {
      orbit.target.lerp(goalTarget.current, dampSpeed);
      orbit.update();
    }
    const dist =
      camera.position.distanceTo(goalCamPos.current) +
      (orbit ? orbit.target.distanceTo(goalTarget.current) : 0);
    if (dist < 0.01) {
      camera.position.copy(goalCamPos.current);
      if (orbit) {
        orbit.target.copy(goalTarget.current);
        orbit.update();
      }
      isTransitioning.current = false;
    }
  });

  return null;
};

// 検出されたトマトのバウンディングボックス描画
const TomatoBoundingBoxes = ({
  filename,
  detections,
  onBoxClick,
}: {
  filename: string;
  detections: DetectionBox[];
  onBoxClick: (filename: string, box: DetectionBox) => void;
}) => {
  if (!detections || detections.length === 0) return null;

  return (
    <group position={[0, 0, 0.02]}>
      {detections.map((box, idx) => {
        const left = (box.x1 - 0.5) * IMAGE_WIDTH;
        const right = (box.x2 - 0.5) * IMAGE_WIDTH;
        const top = (0.5 - box.y1) * IMAGE_HEIGHT;
        const bottom = (0.5 - box.y2) * IMAGE_HEIGHT;
        const width = right - left;
        const height = top - bottom;
        const cx = (left + right) / 2;
        const cy = (top + bottom) / 2;

        const rectPoints: [number, number, number][] = [
          [left, top, 0],
          [right, top, 0],
          [right, bottom, 0],
          [left, bottom, 0],
          [left, top, 0],
        ];

        const labelText =
          box.rawLabel && box.rawLabel !== box.label
            ? `#${idx + 1} ${box.label || 'tomato'}(${box.rawLabel}) ${((box.score ?? 1) * 100).toFixed(1)}%`
            : `#${idx + 1} ${box.label || 'tomato'} ${((box.score ?? 1) * 100).toFixed(1)}%`;

        return (
          <group key={idx}>
            <Line points={rectPoints} color="#ff1a1a" lineWidth={2.5} />
            <mesh
              position={[cx, cy, 0.005]}
              onClick={(e) => {
                e.stopPropagation();
                if (e.delta <= 5) {
                  onBoxClick(filename, box);
                }
              }}
              onPointerOver={(e) => {
                e.stopPropagation();
                document.body.style.cursor = 'pointer';
              }}
              onPointerOut={(e) => {
                e.stopPropagation();
                document.body.style.cursor = 'auto';
              }}
            >
              <planeGeometry args={[width, height]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            </mesh>
            <Text
              position={[left, top + 0.06, 0.01]}
              fontSize={0.085}
              color="#ff3333"
              anchorX="left"
              anchorY="bottom"
              outlineWidth={0.01}
              outlineColor="#000000"
            >
              {labelText}
            </Text>
          </group>
        );
      })}
    </group>
  );
};

// 3D空間上の各画像パネル
const ImagePanel = ({
  url,
  originalUrl,
  filename,
  position,
  index,
  detections = [],
  showDetections = true,
  showOriginalBelow = false,
  onSelect,
  onBoxClick,
}: {
  url: string;
  originalUrl: string;
  filename: string;
  position: [number, number, number];
  index: number;
  detections?: DetectionBox[];
  showDetections?: boolean;
  showOriginalBelow?: boolean;
  onSelect: (index: number) => void;
  onBoxClick: (filename: string, box: DetectionBox) => void;
}) => {
  const groupRef = useRef<THREE.Group>(null!);
  const topMeshRef = useRef<THREE.Mesh>(null!);
  const bottomMeshRef = useRef<THREE.Mesh>(null!);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (hovered) {
      document.body.style.cursor = 'pointer';
    }
    return () => {
      document.body.style.cursor = 'auto';
    };
  }, [hovered]);

  useFrame(({ camera }) => {
    if (!groupRef.current || !topMeshRef.current) return;
    const distanceX = Math.abs(position[0] - camera.position.x);
    const dynamicZ = -Math.pow(distanceX, 2) * CURVE_FACTOR;
    groupRef.current.position.set(position[0], position[1], dynamicZ);
    const isFront = distanceX < IMAGE_WIDTH * 0.5;
    groupRef.current.renderOrder = isFront ? 999 : index;

    const targetOpacity =
      distanceX < IMAGE_WIDTH * 0.6 || hovered ? OPACITY_VISIBLE : OPACITY_INVISIBLE;

    const topMat = topMeshRef.current.material;
    if (topMat && 'opacity' in topMat) {
      (topMat as THREE.Material & { opacity: number }).opacity = THREE.MathUtils.lerp(
        (topMat as THREE.Material & { opacity: number }).opacity,
        targetOpacity,
        0.1
      );
    }

    if (bottomMeshRef.current) {
      const bottomMat = bottomMeshRef.current.material;
      if (bottomMat && 'opacity' in bottomMat) {
        (bottomMat as THREE.Material & { opacity: number }).opacity = THREE.MathUtils.lerp(
          (bottomMat as THREE.Material & { opacity: number }).opacity,
          targetOpacity,
          0.1
        );
      }
    }
  });

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta <= 5) {
      onSelect(index);
    }
  };

  const bottomOffsetY = -(IMAGE_HEIGHT + ROW_GAP);
  const topImageUrl = showDetections ? url : originalUrl;

  return (
    <group
      ref={groupRef}
      position={[position[0], position[1], position[2]]}
      renderOrder={index}
      onClick={handleClick}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        setHovered(false);
      }}
    >
      <group position={[0, 0, 0]}>
        <DreiImage
          ref={topMeshRef}
          url={topImageUrl}
          scale={[IMAGE_WIDTH, IMAGE_HEIGHT]}
          transparent
          opacity={OPACITY_INVISIBLE}
          side={THREE.DoubleSide}
        />
        {showDetections && (
          <TomatoBoundingBoxes
            filename={filename}
            detections={detections}
            onBoxClick={onBoxClick}
          />
        )}
      </group>

      {showOriginalBelow && (
        <group position={[0, bottomOffsetY, 0]}>
          <DreiImage
            ref={bottomMeshRef}
            url={originalUrl}
            scale={[IMAGE_WIDTH, IMAGE_HEIGHT]}
            transparent
            opacity={OPACITY_INVISIBLE}
            side={THREE.DoubleSide}
          />
        </group>
      )}
    </group>
  );
};

// --- スタイル定義 ---
const uiContainerStyle: React.CSSProperties = {
  position: 'absolute',
  bottom: '30px',
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: '20px',
  zIndex: 10,
  background: 'rgba(0,0,0,0.7)',
  padding: '10px 20px',
  borderRadius: '30px',
  border: '1px solid #444',
};

const arrowButtonStyle: React.CSSProperties = {
  width: '50px',
  height: '50px',
  borderRadius: '50%',
  border: '2px solid #fff',
  background: '#333',
  color: '#fff',
  fontSize: '24px',
  cursor: 'pointer',
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
};

const labelStyle: React.CSSProperties = {
  color: '#fff',
  fontFamily: 'monospace',
  textAlign: 'center',
  minWidth: '140px',
};

const getControlPanelStyle = (isOpen: boolean): React.CSSProperties => ({
  position: 'absolute',
  top: '55px',
  right: '20px',
  zIndex: 100,
  background: 'rgba(0, 0, 0, 0.85)',
  padding: isOpen ? '14px 16px' : '10px 14px',
  borderRadius: '12px',
  border: '1px solid #444',
  color: '#fff',
  width: isOpen ? '300px' : 'auto',
  fontFamily: 'sans-serif',
  fontSize: '12px',
  transition: 'all 0.2s ease',
});

const toggleButtonStyle: React.CSSProperties = {
  background: '#2d3748',
  color: '#fff',
  border: '1px solid #4a5568',
  borderRadius: '4px',
  padding: '3px 8px',
  cursor: 'pointer',
  fontSize: '10px',
  whiteSpace: 'nowrap',
};

const resetButtonStyle: React.CSSProperties = {
  width: '100%',
  marginTop: '14px',
  padding: '8px 12px',
  background: '#2c5282',
  color: '#fff',
  border: '1px solid #4299e1',
  borderRadius: '6px',
  fontWeight: 'bold',
  fontSize: '12px',
  cursor: 'pointer',
  transition: 'background 0.2s',
};

const progressPanelStyle: React.CSSProperties = {
  position: 'absolute',
  top: '55px',
  left: '20px',
  zIndex: 100,
  background: 'rgba(0, 0, 0, 0.85)',
  padding: '14px',
  borderRadius: '12px',
  border: '1px solid #319795',
  color: '#e2e8f0',
  width: '380px',
  fontFamily: 'monospace',
  fontSize: '11px',
};

interface PanoramaViewProps {
  images: ImageItem[];
  detectionData: DetectionsJson | null;
  identificationData: IdentificationData | null;
  errorText: string;
  selectedCsv: string;
  onSelectCsv: (csv: string) => void;
}

export function PanoramaView({
  images,
  detectionData,
  identificationData,
  errorText,
  selectedCsv,
  onSelectCsv,
}: PanoramaViewProps) {
  const initialPos = images[0]?.position || [0, 0, 0];

  const [targetCameraPos, setTargetCameraPos] = useState<[number, number]>([initialPos[0], initialPos[1]]);
  const [navTrigger, setNavTrigger] = useState(0);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [displayMode, setDisplayMode] = useState<DisplayMode>('detection_only');
  const [confThreshold, setConfThreshold] = useState(DEFAULT_CONFIDENCE_THRESHOLD);
  const [showDetailsPanel, setShowDetailsPanel] = useState(true);
  const [showControlsPanel, setShowControlsPanel] = useState(false);
  const [leftTab, setLeftTab] = useState<'current' | 'logs'>('current');
  const [flipbook, setFlipbook] = useState<FlipbookState | null>(null);

  const logContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logContainerRef.current && leftTab === 'logs') {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [detectionData?.logs, leftTab]);

  useEffect(() => {
    if (images.length > 0) {
      setTargetCameraPos([images[0].position[0], images[0].position[1]]);
      setResetTrigger((prev) => prev + 1);
    }
  }, [images]);

  const currentImageIdx = useMemo(() => {
    const idx = images.findIndex((d) => Math.abs(d.position[0] - targetCameraPos[0]) < 0.001);
    return idx === -1 ? 0 : idx;
  }, [images, targetCameraPos]);

  const handleSelectImage = (index: number) => {
    const targetImg = images[index];
    if (!targetImg) return;
    setTargetCameraPos([targetImg.position[0], targetImg.position[1]]);
    setNavTrigger((n) => n + 1);
  };

  // 実の枠をクリックしたとき: by_image.csv から season_id の全履歴を取得し最古のものを開く
  const handleBoxClick = (filename: string, box: DetectionBox) => {
    if (!identificationData) {
      alert('by_image.csv などの同定CSVが読み込まれていません（public フォルダに配置してください）。');
      return;
    }

    const candidates = identificationData.recordsByFilename[filename] || [];
    if (candidates.length === 0) {
      alert(`この画像 (${filename}) の同定データは by_image.csv に登録されていません。`);
      return;
    }

    const imgEl = new Image();
    imgEl.onload = () => {
      const natW = imgEl.naturalWidth || 1;
      const natH = imgEl.naturalHeight || 1;
      const boxCx = ((box.x1 + box.x2) / 2) * natW;
      const boxCy = ((box.y1 + box.y2) / 2) * natH;

      let closest = candidates[0];
      let minDist = Infinity;
      for (const rec of candidates) {
        const d = Math.hypot(rec.cx - boxCx, rec.cy - boxCy);
        if (d < minDist) {
          minDist = d;
          closest = rec;
        }
      }

      const history = identificationData.recordsBySeasonId[closest.seasonId] || [closest];
      const uniqueDates = Array.from(new Set(history.map((r) => r.date))).sort();

      setFlipbook({
        seasonId: closest.seasonId,
        history,
        uniqueDates,
        initialIndex: 0,
      });
    };

    const targetImg = images.find((i) => i.filename === filename);
    imgEl.src = targetImg ? targetImg.originalUrl || targetImg.url : candidates[0].imageUrl;
  };

  const moveLeft = () => {
    if (currentImageIdx > 0) handleSelectImage(currentImageIdx - 1);
  };

  const moveRight = () => {
    if (currentImageIdx < images.length - 1) handleSelectImage(currentImageIdx + 1);
  };

  const handleChangeDisplayMode = (mode: DisplayMode) => {
    setDisplayMode(mode);
    setResetTrigger((n) => n + 1);
  };

  const handleResetView = () => {
    const currentImg = images[currentImageIdx];
    if (currentImg) setTargetCameraPos([currentImg.position[0], currentImg.position[1]]);
    setResetTrigger((n) => n + 1);
  };

  const rawDetectionsMap = detectionData?.detections || {};

  const filteredDetectionsMap = useMemo(() => {
    const result: Record<string, DetectionBox[]> = {};
    for (const [filename, boxes] of Object.entries(rawDetectionsMap)) {
      result[filename] = boxes.filter((b) => (b.score ?? 1.0) >= confThreshold);
    }
    return result;
  }, [rawDetectionsMap, confThreshold]);

  const currentImage = images[currentImageIdx];
  const currentBoxes = currentImage ? filteredDetectionsMap[currentImage.filename] || [] : [];
  const currentDetectionsCount = currentBoxes.length;

  const totalImages = detectionData?.totalImages || images.length || 0;
  const processedImages = detectionData?.processedImages ?? totalImages;
  const progressPercent = totalImages > 0 ? Math.round((processedImages / totalImages) * 100) : 0;
  const isRunning = detectionData?.status === 'running';

  const headerStatus = errorText
    ? errorText
    : isRunning
    ? `YOLO26 検出実行中... (${processedImages}/${totalImages}枚)`
    : detectionData
    ? `事前検出データ読込済 (${detectionData.detectedImagesCount}/${totalImages}枚で反応 / 計${detectionData.totalBoxesCount}個)`
    : '検出データ待機中...';

  const showDetections = displayMode !== 'original_only';
  const showOriginalBelow = displayMode === 'compare';
  const verticalCenterOffset = showOriginalBelow ? -(IMAGE_HEIGHT + ROW_GAP) / 2 : 0;
  const targetCameraZ = showOriginalBelow ? IMAGE_WIDTH * 2.1 : IMAGE_WIDTH * 1.5;
  const gridY = showOriginalBelow
    ? -IMAGE_HEIGHT * 1.5 - ROW_GAP - 0.2
    : -IMAGE_HEIGHT / 2 - 0.2;

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#000', overflow: 'hidden', position: 'relative' }}>
      {/* ヘッダー */}
      <header
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          background: 'rgba(230, 255, 250, 0.95)',
          borderBottom: '2px solid #319795',
          padding: '10px 0',
          textAlign: 'center',
          color: '#234e52',
          zIndex: 999999,
          pointerEvents: 'none',
          fontFamily: 'sans-serif',
        }}
      >
        <p style={{ margin: 0, fontSize: '14px', fontWeight: 'bold' }}>
          検証用ビルド日時: {BUILD_TIME} ｜ {headerStatus}
        </p>
      </header>

      {/* パラパラ漫画ディスプレイ */}
      {flipbook && identificationData && (
        <TomatoFlipbookModal
          state={flipbook}
          identificationData={identificationData}
          onClose={() => setFlipbook(null)}
        />
      )}

      {/* 左上: 検出データ詳細 ＆ 実行ログパネル */}
      <div style={progressPanelStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <span style={{ fontWeight: 'bold', color: isRunning ? '#f6e05e' : '#4fd1c5', fontSize: '12px' }}>
            {isRunning ? `● 検出処理中 (${progressPercent}%)` : `✓ YOLO検出データ (${progressPercent}%)`}
          </span>
          <button onClick={() => setShowDetailsPanel(!showDetailsPanel)} style={toggleButtonStyle}>
            {showDetailsPanel ? 'パネルを隠す' : '詳細を表示'}
          </button>
        </div>

        <div style={{ width: '100%', height: '6px', background: '#2d3748', borderRadius: '3px', overflow: 'hidden', marginBottom: '8px' }}>
          <div
            style={{
              width: `${progressPercent}%`,
              height: '100%',
              background: errorText ? '#f56565' : isRunning ? '#ecc94b' : '#38b2ac',
              transition: 'width 0.3s ease',
            }}
          />
        </div>

        {detectionData && (
          <div style={{ marginBottom: showDetailsPanel ? '8px' : 0, color: '#cbd5e0' }}>
            全体: {processedImages}/{totalImages}枚 ｜ 反応: {detectionData.detectedImagesCount}枚 (計 {detectionData.totalBoxesCount}個)
          </div>
        )}

        {showDetailsPanel && (
          <>
            <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
              <button
                onClick={() => setLeftTab('current')}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: '6px',
                  border: '1px solid #4fd1c5',
                  background: leftTab === 'current' ? '#285e61' : '#1a202c',
                  color: '#fff',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                現在の画像の検出詳細 ({currentDetectionsCount}個)
              </button>
              <button
                onClick={() => setLeftTab('logs')}
                style={{
                  flex: 1,
                  padding: '5px 8px',
                  borderRadius: '6px',
                  border: '1px solid #4a5568',
                  background: leftTab === 'logs' ? '#2d3748' : '#1a202c',
                  color: '#cbd5e0',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  fontSize: '11px',
                }}
              >
                全体ログ ({detectionData?.logs?.length || 0}行)
              </button>
            </div>

            {leftTab === 'current' ? (
              <div
                style={{
                  maxHeight: '220px',
                  overflowY: 'auto',
                  background: 'rgba(0, 0, 0, 0.7)',
                  padding: '8px',
                  borderRadius: '6px',
                  border: '1px solid #2d3748',
                }}
              >
                <div style={{ color: '#81e6d9', marginBottom: '6px', fontWeight: 'bold' }}>
                  対象: {currentImage?.filename || '-'} (しきい値 {Math.round(confThreshold * 100)}% 以上)
                </div>

                {currentBoxes.length === 0 ? (
                  <div style={{ color: '#a0aec0', padding: '6px 0' }}>
                    この画像で検出されたトマトはありません
                  </div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #4a5568', color: '#a0aec0', textAlign: 'left' }}>
                        <th style={{ padding: '4px 2px' }}>No</th>
                        <th style={{ padding: '4px 2px' }}>ラベル</th>
                        <th style={{ padding: '4px 2px' }}>信頼度</th>
                        <th style={{ padding: '4px 2px' }}>大きさ(幅×高)</th>
                        <th style={{ padding: '4px 2px' }}>中心位置</th>
                      </tr>
                    </thead>
                    <tbody>
                      {currentBoxes.map((box, idx) => {
                        const widthPct = ((box.x2 - box.x1) * 100).toFixed(1);
                        const heightPct = ((box.y2 - box.y1) * 100).toFixed(1);
                        const centerX = (((box.x1 + box.x2) / 2) * 100).toFixed(0);
                        const centerY = (((box.y1 + box.y2) / 2) * 100).toFixed(0);
                        return (
                          <tr
                            key={idx}
                            onClick={() => currentImage && handleBoxClick(currentImage.filename, box)}
                            style={{ borderBottom: '1px solid #2d3748', cursor: 'pointer' }}
                            title="クリックすると過去画像をパラパラ表示"
                          >
                            <td style={{ padding: '5px 2px', color: '#fc8181', fontWeight: 'bold' }}>#{idx + 1}</td>
                            <td style={{ padding: '5px 2px', color: '#fff' }}>
                              {box.label || 'tomato'}
                              {box.rawLabel && box.rawLabel !== box.label && (
                                <span style={{ color: '#90cdf4', fontSize: '10px' }}> ({box.rawLabel})</span>
                              )}
                            </td>
                            <td style={{ padding: '5px 2px', color: '#68d391', fontWeight: 'bold' }}>
                              {((box.score ?? 1) * 100).toFixed(1)}%
                            </td>
                            <td style={{ padding: '5px 2px', color: '#cbd5e0' }}>
                              {widthPct}% × {heightPct}%
                            </td>
                            <td style={{ padding: '5px 2px', color: '#cbd5e0' }}>
                              ({centerX}%, {centerY}%)
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
              <div
                ref={logContainerRef}
                style={{
                  maxHeight: '220px',
                  overflowY: 'auto',
                  overflowX: 'auto',
                  background: 'rgba(0, 0, 0, 0.7)',
                  padding: '8px',
                  borderRadius: '6px',
                  border: '1px solid #2d3748',
                  lineHeight: '1.5',
                }}
              >
                {detectionData?.logs && detectionData.logs.length > 0 ? (
                  detectionData.logs.map((log, i) => (
                    <div key={i} style={{ whiteSpace: 'nowrap' }}>
                      {log}
                    </div>
                  ))
                ) : (
                  <div style={{ color: '#a0aec0' }}>{errorText || 'ログデータがありません'}</div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 右上: 表示コントロール */}
      <div style={getControlPanelStyle(showControlsPanel)}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            marginBottom: showControlsPanel ? '10px' : 0,
          }}
        >
          <span style={{ fontWeight: 'bold', color: '#00ffcc', whiteSpace: 'nowrap' }}>
            Display Controls
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {!showControlsPanel && (
              <button
                type="button"
                onClick={handleResetView}
                title="視点をリセット (Reset View)"
                style={{
                  background: '#2c5282',
                  color: '#fff',
                  border: '1px solid #4299e1',
                  borderRadius: '4px',
                  padding: '3px 8px',
                  cursor: 'pointer',
                  fontSize: '10px',
                  whiteSpace: 'nowrap',
                }}
              >
                視点リセット
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowControlsPanel(!showControlsPanel)}
              style={toggleButtonStyle}
            >
              {showControlsPanel ? '閉じる ▲' : '設定を開く ▼'}
            </button>
          </div>
        </div>

        {showControlsPanel && (
          <>
            <div style={{ marginBottom: '12px', paddingBottom: '10px', borderBottom: '1px solid #444' }}>
              <div style={{ fontSize: '10px', color: '#a0aec0', marginBottom: '6px' }}>
                CSVデータセット ({selectedCsv})
              </div>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  background: '#1a202c',
                  borderRadius: '6px',
                  padding: '3px',
                  border: '1px solid #4a5568',
                  gap: '3px',
                }}
              >
                {CSV_OPTIONS.map((opt) => {
                  const isSelected = selectedCsv === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelectCsv(opt.id)}
                      style={{
                        flex: '1 1 auto',
                        padding: '4px 8px',
                        fontSize: '11px',
                        fontWeight: isSelected ? 'bold' : 'normal',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        background: isSelected ? '#319795' : 'transparent',
                        color: isSelected ? '#fff' : '#cbd5e0',
                        transition: 'all 0.15s',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#ff6666', fontWeight: 'bold' }}>
                <input
                  type="radio"
                  name="displayMode"
                  checked={displayMode === 'detection_only'}
                  onChange={() => handleChangeDisplayMode('detection_only')}
                />
                検出画像のみ（赤枠あり）
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#63b3ed', fontWeight: 'bold' }}>
                <input
                  type="radio"
                  name="displayMode"
                  checked={displayMode === 'compare'}
                  onChange={() => handleChangeDisplayMode('compare')}
                />
                上下で比較（上:検出 / 下:元画像）
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', color: '#e2e8f0' }}>
                <input
                  type="radio"
                  name="displayMode"
                  checked={displayMode === 'original_only'}
                  onChange={() => handleChangeDisplayMode('original_only')}
                />
                元画像のみ（赤枠なし）
              </label>
            </div>

            {showDetections && (
              <div>
                <label style={{ display: 'block', marginBottom: '4px', color: '#ccc' }}>
                  Confidence Threshold: {Math.round(confThreshold * 100)}%
                </label>
                <input
                  type="range"
                  min="0.15"
                  max="0.80"
                  step="0.05"
                  value={confThreshold}
                  onChange={(e) => setConfThreshold(parseFloat(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
            )}

            <button
              type="button"
              onClick={handleResetView}
              style={resetButtonStyle}
              onMouseEnter={(e) => (e.currentTarget.style.background = '#3182ce')}
              onMouseLeave={(e) => (e.currentTarget.style.background = '#2c5282')}
            >
              視点をリセット (Reset View)
            </button>
          </>
        )}
      </div>

      {/* 3D空間キャンバス */}
      <Canvas>
        <PerspectiveCamera
          makeDefault
          position={[initialPos[0], initialPos[1] + verticalCenterOffset, targetCameraZ]}
          fov={60}
          far={100000}
        />

        <OrbitControls
          makeDefault
          enableDamping
          dampingFactor={0.1}
          target={[initialPos[0], initialPos[1] + verticalCenterOffset, 0]}
          enableZoom={true}
          enableRotate={true}
          enablePan={true}
          zoomToCursor={true}
          minDistance={0.5}
          maxDistance={50}
        />

        <CameraRig
          targetX={targetCameraPos[0]}
          targetY={targetCameraPos[1] + verticalCenterOffset}
          defaultZ={targetCameraZ}
          navTrigger={navTrigger}
          resetTrigger={resetTrigger}
        />

        <color attach="background" args={['#111']} />
        <ambientLight intensity={2} />

        <Grid
          position={[initialPos[0], gridY, 0]}
          args={[2000, 2000]}
          cellSize={1}
          cellThickness={0.2}
          cellColor="#444444"
          sectionSize={5}
          sectionThickness={0.5}
          sectionColor="#777777"
          fadeDistance={50}
          infiniteGrid
        />

        <Suspense fallback={null}>
          {images.map((img, idx) => (
            <ImagePanel
              key={`${selectedCsv}-${img.id}`}
              index={idx}
              url={img.url}
              originalUrl={img.originalUrl || img.url}
              filename={img.filename}
              position={img.position}
              detections={filteredDetectionsMap[img.filename]}
              showDetections={showDetections}
              showOriginalBelow={showOriginalBelow}
              onSelect={handleSelectImage}
              onBoxClick={handleBoxClick}
            />
          ))}
        </Suspense>
      </Canvas>

      {/* 下部ナビゲーションUI */}
      <div style={uiContainerStyle}>
        <button style={arrowButtonStyle} onClick={moveLeft}>
          ←
        </button>
        <div style={labelStyle}>
          Image: {currentImageIdx + 1} / {images.length} <br />
          <span style={{ fontSize: '11px', color: '#ff6666' }}>
            検出トマト数: {currentDetectionsCount}個
          </span>
        </div>
        <button style={arrowButtonStyle} onClick={moveRight}>
          →
        </button>
      </div>
    </div>
  );
}