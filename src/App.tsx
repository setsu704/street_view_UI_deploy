import { useState, useEffect, useMemo } from 'react';
import Papa, { type ParseResult } from 'papaparse';
import type { DetectionsJson, ImageItem, LogEntry } from './types/panorama';
import { PanoramaView, IMAGE_WIDTH } from './components/PanoramaView';

// 選択可能なCSV一覧とそれぞれの画像フォルダ
export const CSV_OPTIONS = [
  { id: 'images_a_0_0.csv', label: '0_0', imageDir: '/images/left' },
  { id: '2_fruit_2_right.csv', label: 'fruit_2', imageDir: '/images02/2_fruit_2_right' },
  { id: 'undistorted_2_fruit_2_right_20261119.csv', label: 'fruit_1119', imageDir: '/images04/undistorted_2_fruit_2_right_20261119' },
  { id: 'undistorted_2_fruit_0_right_20261216.csv', label: 'fruit_1216', imageDir: '/images04/undistorted_2_fruit_0_right_20261216' },
] as const;

// フォルダ名 -> public配下のURLパス の対応表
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
  date: string;           // 例: "20261119"
  aisle: string;          // 例: "undistorted_2_fruit_2_right"
  imageKey: string;       // 例: "undistorted_2_fruit_2_right_20261119/undistorted_xxx.jpg"
  folderName: string;     // 例: "undistorted_2_fruit_2_right_20261119"
  filename: string;       // 例: "undistorted_xxx.jpg"
  imageCount: number;
  localId: number;
  globalId: number;
  aisleTomatoId: number;
  seasonId: number;
  x1: number;             // 元画像上の左上X (px)
  y1: number;             // 元画像上の左上Y (px)
  width: number;          // 幅 (px)
  height: number;         // 高さ (px)
  cx: number;             // 中心X (px)
  cy: number;             // 中心Y (px)
  imageUrl: string;
}

export interface IdentificationData {
  recordsByGlobalId: Record<number, TomatoRecord>;
  recordsByFilename: Record<string, TomatoRecord[]>;
  recordsByImageKey: Record<string, TomatoRecord[]>;
  recordsBySeasonId: Record<number, TomatoRecord[]>;
  allDates: string[];
  seasonTotalCount: number;
}

const resolveImageUrl = (folderName: string, filename: string): string => {
  const mappedDir = FOLDER_TO_PUBLIC_PATH[folderName];
  if (mappedDir) {
    return `${mappedDir}/${filename}`;
  }
  return folderName ? `/${folderName}/${filename}` : `/${filename}`;
};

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

  // 2. detections.json の取得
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

  // 3. 4つの同定CSV (by_image, by_aisle, by_day, by_season) の読み込み
  useEffect(() => {
    let isCancelled = false;

    const loadFourCsvs = async () => {
      try {
        const [imgRes, , dayRes, seasonRes] = await Promise.all([
          fetch(`/by_image.csv?t=${Date.now()}`),
          fetch(`/by_aisle.csv?t=${Date.now()}`),
          fetch(`/by_day.csv?t=${Date.now()}`),
          fetch(`/by_season.csv?t=${Date.now()}`),
        ]);

        if (!imgRes.ok) return;

        const imgText = await imgRes.text();
        const imgParsed = Papa.parse<Record<string, string>>(imgText, {
          header: true,
          skipEmptyLines: true,
        });

        const recordsByGlobalId: Record<number, TomatoRecord> = {};
        const recordsByFilename: Record<string, TomatoRecord[]> = {};
        const recordsByImageKey: Record<string, TomatoRecord[]> = {};
        const recordsBySeasonId: Record<number, TomatoRecord[]> = {};
        const dateSet = new Set<string>();

        for (const row of imgParsed.data) {
          const globalId = parseInt(row.global_id || '', 10);
          const seasonId = parseInt(row.season_id || '', 10);
          const x1 = parseFloat(row.x1 || '0');
          const y1 = parseFloat(row.y1 || '0');
          const width = parseFloat(row.width || '0');
          const height = parseFloat(row.height || '0');
          const imageKey = (row.image_key || '').trim().replace(/\\/g, '/');

          if (Number.isNaN(globalId) || Number.isNaN(seasonId) || !imageKey) continue;

          const parts = imageKey.split('/');
          const filename = parts[parts.length - 1];
          const folderName = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
          const date = (row.date || 'unknown').trim();

          const record: TomatoRecord = {
            date,
            aisle: (row.aisle || '').trim(),
            imageKey,
            folderName,
            filename,
            imageCount: parseInt(row.image_count || '1', 10) || 1,
            localId: parseInt(row.local_id || '0', 10) || 0,
            globalId,
            aisleTomatoId: parseInt(row.aisle_tomato_id || '0', 10) || 0,
            seasonId,
            x1,
            y1,
            width,
            height,
            cx: x1 + width / 2,
            cy: y1 + height / 2,
            imageUrl: resolveImageUrl(folderName, filename),
          };

          recordsByGlobalId[globalId] = record;
          (recordsByFilename[filename] ||= []).push(record);
          (recordsByImageKey[imageKey] ||= []).push(record);
          (recordsBySeasonId[seasonId] ||= []).push(record);
          if (date && date !== 'unknown') dateSet.add(date);
        }

        // 各シーズンの履歴を日付昇順・ファイル名昇順に並べる
        for (const sId of Object.keys(recordsBySeasonId)) {
          recordsBySeasonId[Number(sId)].sort((a, b) => {
            if (a.date !== b.date) return a.date.localeCompare(b.date);
            return a.filename.localeCompare(b.filename);
          });
        }

        let seasonTotalCount = Object.keys(recordsBySeasonId).length;
        if (seasonRes.ok) {
          const sText = await seasonRes.text();
          const sParsed = Papa.parse<Record<string, string>>(sText, {
            header: true,
            skipEmptyLines: true,
          });
          if (sParsed.data.length > 0 && sParsed.data[0].season_total_count) {
            seasonTotalCount = parseInt(sParsed.data[0].season_total_count, 10) || seasonTotalCount;
          }
        }

        if (dayRes.ok) {
          const dText = await dayRes.text();
          const dParsed = Papa.parse<Record<string, string>>(dText, {
            header: true,
            skipEmptyLines: true,
          });
          for (const row of dParsed.data) {
            const d = (row.date || '').trim();
            if (d && d !== 'unknown') dateSet.add(d);
          }
        }

        if (!isCancelled) {
          setIdentificationData({
            recordsByGlobalId,
            recordsByFilename,
            recordsByImageKey,
            recordsBySeasonId,
            allDates: Array.from(dateSet).sort(),
            seasonTotalCount,
          });
        }
      } catch {
        // 4つのCSVが未配置の場合は同定表示なしで継続
      }
    };

    loadFourCsvs();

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