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

// 同定モーダルで表示するマッチ結果1件分
interface MatchedViewItem {
  record: TomatoRecord;
  box: DetectionBox | null;
}

interface MatchedModalState {
  clickedRecord: TomatoRecord;
  groupId: number;
  matches: MatchedViewItem[];
}

// ピクセル座標 (x, y) が最も近い検出枠を探す（モーダル内の単一枠表示用）
const findBoxByPixelCoord = (
  boxes: DetectionBox[] | undefined,
  pxX: number,
  pxY: number,
  natW: number,
  natH: number
): DetectionBox | null => {
  if (!boxes || boxes.length === 0 || natW <= 0 || natH <= 0) return null;
  const nx = pxX / natW;
  const ny = pxY / natH;

  // 1. 座標が枠内に入っているものを優先
  const inside = boxes.filter((b) => nx >= b.x1 && nx <= b.x2 && ny >= b.y1 && ny <= b.y2);
  if (inside.length > 0) {
    return inside.reduce((best, cur) => {
      const areaBest = (best.x2 - best.x1) * (best.y2 - best.y1);
      const areaCur = (cur.x2 - cur.x1) * (cur.y2 - cur.y1);
      return areaCur < areaBest ? cur : best;
    });
  }

  // 2. 枠内になければ中心が最も近いもの
  let bestBox: DetectionBox | null = null;
  let bestDist = Infinity;
  for (const b of boxes) {
    const cx = (b.x1 + b.x2) / 2;
    const cy = (b.y1 + b.y2) / 2;
    const dist = Math.hypot(cx - nx, cy - ny);
    if (dist < bestDist) {
      bestDist = dist;
      bestBox = b;
    }
  }
  return bestDist <= 0.08 ? bestBox : null;
};

// 別画像上で「クリックした実と同じ実だけ」を枠で囲んで表示するコンポーネント
const SingleMatchedImage = ({
  item,
  rawDetectionsMap,
}: {
  item: MatchedViewItem;
  rawDetectionsMap: Record<string, DetectionBox[]>;
}) => {
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null);

  // 画像が切り替わったら naturalSize をリセットして再計算させる
  useEffect(() => {
    setNatSize(null);
  }, [item.record.imageUrl]);

  const matchedBox = useMemo(() => {
    if (item.box) return item.box;
    if (!natSize) return null;
    const boxes =
      rawDetectionsMap[item.record.filename] || rawDetectionsMap[item.record.imageKey];
    return findBoxByPixelCoord(boxes, item.record.x, item.record.y, natSize.w, natSize.h);
  }, [item, natSize, rawDetectionsMap]);

  return (
    <div
      style={{
        background: '#111827',
        border: '1px solid #374151',
        borderRadius: '8px',
        padding: '10px',
      }}
    >
      <div
        style={{
          fontSize: '12px',
          color: '#93c5fd',
          marginBottom: '6px',
          fontFamily: 'monospace',
          wordBreak: 'break-all',
        }}
      >
        G:{item.record.globalId} ｜ フォルダ: {item.record.folderName || '-'} ｜ {item.record.filename}
      </div>

      <div style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
        <img
          src={item.record.imageUrl}
          alt={item.record.filename}
          onLoad={(e) => {
            setNatSize({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            });
          }}
          style={{
            width: '100%',
            height: 'auto',
            maxHeight: '55vh',
            objectFit: 'contain',
            display: 'block',
            borderRadius: '4px',
          }}
        />

        {/* 一致した1つの実だけ緑枠で囲む */}
        {matchedBox && (
          <div
            style={{
              position: 'absolute',
              left: `${matchedBox.x1 * 100}%`,
              top: `${matchedBox.y1 * 100}%`,
              width: `${(matchedBox.x2 - matchedBox.x1) * 100}%`,
              height: `${(matchedBox.y2 - matchedBox.y1) * 100}%`,
              border: '3px solid #22c55e',
              boxShadow: '0 0 8px rgba(34,197,94,0.8)',
              boxSizing: 'border-box',
              pointerEvents: 'none',
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: '-22px',
                left: 0,
                background: '#22c55e',
                color: '#000',
                fontSize: '11px',
                fontWeight: 'bold',
                padding: '1px 5px',
                borderRadius: '3px',
                whiteSpace: 'nowrap',
              }}
            >
              G:{item.record.globalId}
            </span>
          </div>
        )}

        {/* detections.json に枠が見つからなかった場合はCSV座標にマーカー表示 */}
        {!matchedBox && natSize && (
          <div
            style={{
              position: 'absolute',
              left: `${(item.record.x / natSize.w) * 100}%`,
              top: `${(item.record.y / natSize.h) * 100}%`,
              width: '28px',
              height: '28px',
              transform: 'translate(-50%, -50%)',
              border: '3px solid #22c55e',
              borderRadius: '50%',
              boxShadow: '0 0 8px rgba(34,197,94,0.8)',
              pointerEvents: 'none',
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

// 検出されたトマトのバウンディングボックス描画（枠クリックで同定検索）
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
            ? `#${idx + 1} ${box.label}(${box.rawLabel}) ${(box.score * 100).toFixed(1)}%`
            : `#${idx + 1} ${box.label} ${(box.score * 100).toFixed(1)}%`;

        return (
          <group key={idx}>
            <Line points={rectPoints} color="#ff1a1a" lineWidth={2.5} />
            {/* 枠内のクリック判定用透明プレーン */}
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
  const [matchedModal, setMatchedModal] = useState<MatchedModalState | null>(null);
  const [matchedModalIndex, setMatchedModalIndex] = useState(0);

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

  // 実の枠をクリックしたときの同定検索処理
  const handleBoxClick = (filename: string, box: DetectionBox) => {
    if (!identificationData) {
      alert('tomatoes.csv / pair.csv が読み込まれていません（public フォルダに配置してください）。');
      return;
    }

    const candidates = identificationData.tomatoesByFilename[filename] || [];
    if (candidates.length === 0) {
      alert(`この画像 (${filename}) の同定データは tomatoes.csv に登録されていません。`);
      return;
    }

    // クリックした枠の中心座標をピクセル換算して、tomatoes.csv から最も近いレコードを特定
    const imgEl = new Image();
    imgEl.onload = () => {
      const natW = imgEl.naturalWidth || 1;
      const natH = imgEl.naturalHeight || 1;
      const boxCx = ((box.x1 + box.x2) / 2) * natW;
      const boxCy = ((box.y1 + box.y2) / 2) * natH;

      let closest = candidates[0];
      let minDist = Infinity;
      for (const rec of candidates) {
        const d = Math.hypot(rec.x - boxCx, rec.y - boxCy);
        if (d < minDist) {
          minDist = d;
          closest = rec;
        }
      }

      const groupId = identificationData.groupIdByGlobalId[closest.globalId];
      const memberIds = identificationData.groupMembersByGlobalId[closest.globalId];

      if (groupId === undefined || !memberIds || memberIds.length < 2) {
        alert(`この実 (G:${closest.globalId}) は pair.csv に同定ペアが存在しません（単独登録）。`);
        return;
      }

      // クリックした実自身を除く、別フォルダ（優先）または別画像の同一実を抽出
      const otherMembers = memberIds
        .filter((id) => id !== closest.globalId)
        .map((id) => identificationData.tomatoesByGlobalId[id])
        .filter((r): r is TomatoRecord => Boolean(r));

      const diffFolderMatches = otherMembers.filter((r) => r.folderName !== closest.folderName);
      const targetMatches = diffFolderMatches.length > 0 ? diffFolderMatches : otherMembers;

      setMatchedModalIndex(0);
      setMatchedModal({
        clickedRecord: closest,
        groupId,
        matches: targetMatches.map((record) => ({ record, box: null })),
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
      result[filename] = boxes.filter((b) => b.score >= confThreshold);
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

      {/* 同定結果ポップアップ（スライドショー形式） */}
      {matchedModal && matchedModal.matches.length > 0 && (() => {
        const total = matchedModal.matches.length;
        const safeIndex = matchedModalIndex < total ? matchedModalIndex : 0;
        const currentMatch = matchedModal.matches[safeIndex];

        const handlePrevMatch = () => {
          setMatchedModalIndex((prev) => (prev - 1 + total) % total);
        };

        const handleNextMatch = () => {
          setMatchedModalIndex((prev) => (prev + 1) % total);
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
              padding: '24px',
            }}
          >
            <div
              style={{
                pointerEvents: 'auto',
                background: 'rgba(31, 41, 55, 0.96)',
                border: '2px solid #22c55e',
                borderRadius: '12px',
                padding: '16px',
                maxWidth: '520px',
                width: '100%',
                color: '#fff',
                fontFamily: 'sans-serif',
                boxShadow: '0 12px 32px rgba(0, 0, 0, 0.75)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '10px',
                }}
              >
                <div>
                  <h3 style={{ margin: 0, color: '#4ade80', fontSize: '15px' }}>
                    同定グループ #{matchedModal.groupId}（{safeIndex + 1} / {total}）
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '11px', color: '#cbd5e1', wordBreak: 'break-all' }}>
                    クリックした実: G:{matchedModal.clickedRecord.globalId} ({matchedModal.clickedRecord.folderName}/{matchedModal.clickedRecord.filename})
                  </p>
                </div>
                <button
                  onClick={() => setMatchedModal(null)}
                  style={{
                    background: '#374151',
                    color: '#fff',
                    border: '1px solid #6b7280',
                    borderRadius: '6px',
                    padding: '5px 10px',
                    cursor: 'pointer',
                    fontWeight: 'bold',
                    fontSize: '12px',
                    flexShrink: 0,
                    marginLeft: '8px',
                  }}
                >
                  閉じる ✕
                </button>
              </div>

              <SingleMatchedImage
                item={currentMatch}
                rawDetectionsMap={rawDetectionsMap}
              />

              {total > 1 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginTop: '12px',
                  }}
                >
                  <button
                    onClick={handlePrevMatch}
                    style={{
                      background: '#111827',
                      color: '#fff',
                      border: '1px solid #4b5563',
                      borderRadius: '6px',
                      padding: '6px 14px',
                      cursor: 'pointer',
                      fontSize: '13px',
                      fontWeight: 'bold',
                    }}
                  >
                    ＜ 前へ
                  </button>
                  <span style={{ fontSize: '12px', color: '#cbd5e1', fontFamily: 'monospace' }}>
                    {safeIndex + 1} / {total}
                  </span>
                  <button
                    onClick={handleNextMatch}
                    style={{
                      background: '#111827',
                      color: '#fff',
                      border: '1px solid #4b5563',
                      borderRadius: '6px',
                      padding: '6px 14px',
                      cursor: 'pointer',
                      fontSize: '13px',
                      fontWeight: 'bold',
                    }}
                  >
                    次へ ＞
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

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
                            title="クリックすると別フォルダの同一実を表示"
                          >
                            <td style={{ padding: '5px 2px', color: '#fc8181', fontWeight: 'bold' }}>#{idx + 1}</td>
                            <td style={{ padding: '5px 2px', color: '#fff' }}>
                              {box.label}
                              {box.rawLabel && box.rawLabel !== box.label && (
                                <span style={{ color: '#90cdf4', fontSize: '10px' }}> ({box.rawLabel})</span>
                              )}
                            </td>
                            <td style={{ padding: '5px 2px', color: '#68d391', fontWeight: 'bold' }}>
                              {(box.score * 100).toFixed(1)}%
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