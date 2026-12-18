import { useState, useEffect, useMemo } from 'react';
import Papa, { type ParseResult } from 'papaparse';
import type { DetectionsJson, ImageItem, LogEntry } from './types/panorama';
import { PanoramaView, IMAGE_WIDTH } from './components/PanoramaView';

// 選択可能なCSV一覧とそれぞれの画像フォルダ
export const CSV_OPTIONS = [
  { id: 'images_a_0_0.csv', label: '0_0', imageDir: '/images/left' },
 // { id: 'images_a_50.csv', label: '50', imageDir: '/images/output(a_50)' },
 // { id: 'images_a_100.csv', label: '100', imageDir: '/images/output' },
 // { id: 'images_20261119.csv', label: '20261119', imageDir: '/images02/2_flower_1_right' },
  { id: '2_fruit_2_right.csv', label: 'fruit_2', imageDir: '/images02/2_fruit_2_right' },
  { id: 'undistorted_2_fruit_2_right_20261119.csv', label: 'fruit_1119', imageDir: '/images04/undistorted_2_fruit_2_right_20261119' },
  { id: 'undistorted_2_fruit_0_right_20261216.csv', label: 'fruit_1216', imageDir: '/images04/undistorted_2_fruit_0_right_20261216' },
] as const;

// tomatoes.csv 内のフォルダ名 -> public配下のURLパス の対応表
// ※実際のフォルダ配置に合わせて追加・修正してください
export const FOLDER_TO_PUBLIC_PATH: Record<string, string> = {
  undistorted_2_fruit_2_right_20261119: '/images04/undistorted_2_fruit_2_right_20261119',
  undistorted_2_fruit_0_right_20261216: '/images04/undistorted_2_fruit_0_right_20261216',
  '2_fruit_2_right': '/images02/2_fruit_2_right',
  '2_flower_1_right': '/images02/2_flower_1_right',
  left: '/images/left',
  'output(a_50)': '/images/output(a_50)',
  output: '/images/output',
};

export interface TomatoRecord {
  globalId: number;
  imageKey: string;   // 例: "undistorted_2_fruit_2_right_20261119/undistorted_xxx.jpg"
  folderName: string; // 例: "undistorted_2_fruit_2_right_20261119"
  filename: string;   // 例: "undistorted_xxx.jpg"
  localId: number;
  x: number;          // 元画像上のピクセル座標 X
  y: number;          // 元画像上のピクセル座標 Y
  imageUrl: string;   // 表示用URL
}

export interface IdentificationData {
  tomatoesByGlobalId: Record<number, TomatoRecord>;
  tomatoesByFilename: Record<string, TomatoRecord[]>;
  // 各 globalId が属するグループの globalId 一覧
  groupMembersByGlobalId: Record<number, number[]>;
  // 各 globalId のグループ番号 (pair.csv の1列目)
  groupIdByGlobalId: Record<number, number>;
}

const resolveImageUrl = (folderName: string, filename: string): string => {
  const mappedDir = FOLDER_TO_PUBLIC_PATH[folderName];
  if (mappedDir) {
    return `${mappedDir}/${filename}`;
  }
  // マッピングにない場合はフォルダ名をそのまま public 直下とみなす
  return folderName ? `/${folderName}/${filename}` : `/${filename}`;
};

// 元画像URLを取得（images_a_*系は left フォルダの .jpg、それ以外は自身の画像を使用）
const getOriginalImageUrl = (filename: string, imageDir: string): string => {
  const match = filename.match(/^(left_\d+_\d+)/i);
  if (match && imageDir.startsWith('/images/')) {
    return `/images/left/${match[1]}.jpg`;
  }
  return `${imageDir}/${filename}`;
};

const processImagesForPanorama = (
  logs: LogEntry[],
  width: number,
  imageDir: string
): ImageItem[] => {
  const result: ImageItem[] = [];
  let accumulatedX = 0;
  let accumulatedY = 0;

  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    if (!log.filename) continue;

    const dxNum = typeof log.dx === 'string' ? parseFloat(log.dx) : log.dx || 0;
    const dyNum = typeof log.dy === 'string' ? parseFloat(log.dy) : log.dy || 0;

    if (i > 0) {
      const stepX = dxNum ? dxNum / 100 : width;
      const stepY = dyNum ? dyNum / 100 : 0;
      accumulatedX += stepX;
      accumulatedY += stepY;
    }

    const cleanFilename = log.filename.trim();

    result.push({
      id: i,
      url: `${imageDir}/${cleanFilename}`,
      originalUrl: getOriginalImageUrl(cleanFilename, imageDir),
      position: [accumulatedX, accumulatedY, 0],
      filename: cleanFilename,
    });
  }
  return result;
};

export default function App() {
  const [selectedCsv, setSelectedCsv] = useState<string>(CSV_OPTIONS[0].id);
  const [loadedData, setLoadedData] = useState<{ csvId: string; logs: LogEntry[] } | null>(null);
  const [detectionData, setDetectionData] = useState<DetectionsJson | null>(null);
  const [identificationData, setIdentificationData] = useState<IdentificationData | null>(null);
  const [errorText, setErrorText] = useState<string>('');

  // 1. 選択されたCSVの読み込み
  useEffect(() => {
    let isCancelled = false;

    Papa.parse<LogEntry>(`/${selectedCsv}`, {
      download: true,
      header: true,
      skipEmptyLines: true,
      complete: (results: ParseResult<LogEntry>) => {
        if (!isCancelled) {
          setLoadedData({ csvId: selectedCsv, logs: results.data });
        }
      },
      error: () => {
        if (!isCancelled) {
          setLoadedData({ csvId: selectedCsv, logs: [] });
        }
      },
    });

    return () => {
      isCancelled = true;
    };
  }, [selectedCsv]);

  // 2. detections.json の取得＆実行中のリアルタイム監視（1秒間隔）
  useEffect(() => {
    let isMounted = true;
    let timerId: number | undefined;

    const fetchDetections = async () => {
      try {
        const res = await fetch(`/detections.json?t=${Date.now()}`);
        if (!res.ok) throw new Error('detections.json が見つかりません');
        const json = (await res.json()) as DetectionsJson;

        if (!isMounted) return;
        setDetectionData(json);
        setErrorText('');

        if (json.status !== 'completed') {
          timerId = window.setTimeout(fetchDetections, 1000);
        }
      } catch {
        if (!isMounted) return;
        setErrorText('事前検出データなし (npm run detect を実行してください)');
        timerId = window.setTimeout(fetchDetections, 2000);
      }
    };

    fetchDetections();

    return () => {
      isMounted = false;
      if (timerId) clearTimeout(timerId);
    };
  }, []);

  // 3. tomatoes.csv と pair.csv の読み込み
  useEffect(() => {
    let isCancelled = false;

    const loadIdentificationCsvs = async () => {
      try {
        const [tomatoesRes, pairRes] = await Promise.all([
          fetch(`/tomatoes.csv?t=${Date.now()}`),
          fetch(`/pair.csv?t=${Date.now()}`),
        ]);

        if (!tomatoesRes.ok || !pairRes.ok) {
          return;
        }

        const [tomatoesText, pairText] = await Promise.all([
          tomatoesRes.text(),
          pairRes.text(),
        ]);

        const tomatoesParsed = Papa.parse<string[]>(tomatoesText, {
          header: false,
          skipEmptyLines: true,
        });

        const pairParsed = Papa.parse<string[]>(pairText, {
          header: false,
          skipEmptyLines: true,
        });

        const tomatoesByGlobalId: Record<number, TomatoRecord> = {};
        const tomatoesByFilename: Record<string, TomatoRecord[]> = {};

        for (const row of tomatoesParsed.data) {
          if (row.length < 5) continue;
          const globalId = parseInt(row[0].trim(), 10);
          const imageKey = row[1].trim().replace(/\\/g, '/');
          const localId = parseInt(row[2].trim(), 10);
          const x = parseFloat(row[3].trim());
          const y = parseFloat(row[4].trim());
          if (Number.isNaN(globalId) || Number.isNaN(x) || Number.isNaN(y)) continue;

          const parts = imageKey.split('/');
          const filename = parts[parts.length - 1];
          const folderName = parts.length > 1 ? parts.slice(0, -1).join('/') : '';

          const record: TomatoRecord = {
            globalId,
            imageKey,
            folderName,
            filename,
            localId,
            x,
            y,
            imageUrl: resolveImageUrl(folderName, filename),
          };

          tomatoesByGlobalId[globalId] = record;
          if (!tomatoesByFilename[filename]) {
            tomatoesByFilename[filename] = [];
          }
          tomatoesByFilename[filename].push(record);
        }

        const groupMembersByGlobalId: Record<number, number[]> = {};
        const groupIdByGlobalId: Record<number, number> = {};

        for (const row of pairParsed.data) {
          if (row.length < 3) continue;
          const groupId = parseInt(row[0].trim(), 10);
          const members = row
            .slice(1)
            .map((v) => parseInt(v.trim(), 10))
            .filter((n) => !Number.isNaN(n));
          if (Number.isNaN(groupId) || members.length < 2) continue;

          for (const gId of members) {
            groupMembersByGlobalId[gId] = members;
            groupIdByGlobalId[gId] = groupId;
          }
        }

        if (!isCancelled) {
          setIdentificationData({
            tomatoesByGlobalId,
            tomatoesByFilename,
            groupMembersByGlobalId,
            groupIdByGlobalId,
          });
        }
      } catch {
        // CSVが未配置の場合は同定表示なしで動作を継続
      }
    };

    loadIdentificationCsvs();

    return () => {
      isCancelled = true;
    };
  }, []);

  const images = useMemo(() => {
    if (!loadedData || loadedData.csvId !== selectedCsv) return [];
    const opt = CSV_OPTIONS.find((o) => o.id === selectedCsv) || CSV_OPTIONS[0];
    return processImagesForPanorama(loadedData.logs, IMAGE_WIDTH, opt.imageDir);
  }, [loadedData, selectedCsv]);

  if (!loadedData) {
    return (
      <div style={{ color: '#fff', background: '#000', height: '100vh', padding: '20px' }}>
        データを読み込み中...
      </div>
    );
  }

  return (
    <PanoramaView
      images={images}
      detectionData={detectionData}
      identificationData={identificationData}
      errorText={errorText}
      selectedCsv={selectedCsv}
      onSelectCsv={setSelectedCsv}
    />
  );
}