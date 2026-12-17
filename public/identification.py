import csv
import json
from pathlib import Path
import re
import cv2
import numpy as np

# ==========================================
# 1. 入力元・出力設定
# ==========================================
INPUT_SOURCE_A = "undistorted_2_fruit_2_right_20261119"
INPUT_SOURCE_B = None  # 2フォルダ間同定のときはフォルダ名を指定、1フォルダ連続のときは None

DETECTIONS_JSON_PATH = "public/detections.json"  # YOLO検出結果JSONのパス
SHOW_YOLO_BOXES = True  # 起動時にYOLO検出枠を表示するか (Yキーで切替可)
SNAP_TO_YOLO_BOX = True  # 枠内クリック時に中心座標へ自動スナップするか

REVERSE_ORDER_A = False
REVERSE_ORDER_B = False

CROSS_PAIR_MODE = "index"  # "index" または "all"

OUTPUT_CSV_A = "tomatoes.csv"  # 全体通し番号, 画像識別名, 画像内通し番号, x, y
OUTPUT_CSV_B = "pair.csv"  # 同定通し番号, 全体通し番号1, 全体通し番号2, ... (昇順・可変長)

APPEND_MODE = True
START_INDEX = 0

REUSE_RADIUS = 8  # 既登録トマトとみなすクリック判定半径（元画像上のpx）
GAP = 40  # 左右画像の隙間（px）

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"}


def natural_sort_key(path_obj):
    return [
        int(text) if text.isdigit() else text.lower()
        for text in re.split(r"(\d+)", path_obj.name)
    ]


def get_image_key(path_obj):
    if path_obj.parent.name:
        return f"{path_obj.parent.name}/{path_obj.name}"
    return path_obj.name


def load_yolo_detections(json_path_str):
    """detections.json を読み込み、{filename: [boxes...]} の辞書を返す"""
    p = Path(json_path_str)
    if not p.exists():
        print(f"※YOLO検出ファイルが見つかりません（枠なしで続行します）: '{json_path_str}'")
        return {}
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
        detections = data.get("detections", {})
        if not isinstance(detections, dict):
            return {}
        print(f"✓ YOLO検出結果を読み込みました: {len(detections)} 枚分 ({json_path_str})")
        return detections
    except Exception as e:
        print(f"※detections.json の読み込みに失敗しました: {e}")
        return {}


def get_boxes_for_image(detections, path_obj, img_w, img_h):
    """正規化座標 (0〜1) を画像上のピクセル座標リストに変換して返す"""
    raw_boxes = detections.get(path_obj.name) or detections.get(get_image_key(path_obj)) or []
    pixel_boxes = []
    for b in raw_boxes:
        x1 = int(round(b["x1"] * img_w))
        y1 = int(round(b["y1"] * img_h))
        x2 = int(round(b["x2"] * img_w))
        y2 = int(round(b["y2"] * img_h))
        cx = int(round((x1 + x2) / 2))
        cy = int(round((y1 + y2) / 2))
        score = float(b.get("score", 0.0))
        pixel_boxes.append({
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "cx": cx, "cy": cy, "score": score,
        })
    return pixel_boxes


def snap_to_box_center(x, y, boxes):
    """クリック座標が枠内に入っていれば、最も面積が小さい枠の中心座標を返す"""
    if not SNAP_TO_YOLO_BOX or not boxes:
        return x, y, False
    hits = [
        b for b in boxes
        if b["x1"] <= x <= b["x2"] and b["y1"] <= y <= b["y2"]
    ]
    if not hits:
        return x, y, False
    # 枠が重なっている場合は小さい枠（手前のトマトなど）を優先
    best = min(hits, key=lambda b: (b["x2"] - b["x1"]) * (b["y2"] - b["y1"]))
    return best["cx"], best["cy"], True


def load_image_paths(source_str, reverse=False, min_count=1):
    src = Path(source_str)
    if not src.exists():
        raise FileNotFoundError(
            f"指定された入力先が見つかりません: '{source_str}'"
        )

    paths = []
    if src.is_dir():
        for p in src.iterdir():
            if (
                p.is_file()
                and not p.name.startswith(".")
                and p.suffix.lower() in IMAGE_EXTS
            ):
                paths.append(p)
        paths.sort(key=natural_sort_key, reverse=reverse)
    elif src.is_file():
        with open(src, "r", encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                first_col = line.split(",")[0].strip().strip('"').strip("'")
                p = Path(first_col)
                if not p.is_absolute() and not p.exists():
                    alt = src.parent / p
                    if alt.exists():
                        p = alt
                paths.append(p)
        if reverse:
            paths.reverse()

    if len(paths) < min_count:
        raise ValueError(
            f"'{source_str}' に有効な画像が {min_count} 枚以上見つかりませんでした（検出数: {len(paths)}枚）。"
        )
    return paths


def imread_unicode(path_obj):
    data = np.fromfile(str(path_obj), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise FileNotFoundError(f"画像の読み込みに失敗しました: {path_obj}")
    return img


def build_sorted_groups_from_pairs(matched_pairs):
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    for p in matched_pairs:
        union(p["a_global_id"], p["b_global_id"])

    groups_dict = {}
    for g_id in parent:
        root = find(g_id)
        groups_dict.setdefault(root, set()).add(g_id)

    groups = [sorted(list(s)) for s in groups_dict.values() if len(s) >= 2]
    groups.sort(key=lambda g: g[0])
    return groups


def load_existing_csv_state():
    next_global_id = START_INDEX
    local_next_by_key = {}
    existing_by_key = {}
    existing_pairs = []
    global_id_to_item = {}

    if not APPEND_MODE:
        return (
            next_global_id,
            local_next_by_key,
            existing_by_key,
            existing_pairs,
            global_id_to_item,
        )

    path_a = Path(OUTPUT_CSV_A)
    if path_a.exists():
        with open(path_a, "r", encoding="utf-8-sig", newline="") as f:
            for row in csv.reader(f):
                if len(row) < 3:
                    continue
                try:
                    g_id = int(row[0].strip())
                    img_key = row[1].strip().replace("\\", "/")
                    l_id = int(row[2].strip())
                except ValueError:
                    continue

                if g_id >= next_global_id:
                    next_global_id = g_id + 1
                prev_next_local = local_next_by_key.get(img_key, START_INDEX)
                if l_id >= prev_next_local:
                    local_next_by_key[img_key] = l_id + 1

                if len(row) >= 5:
                    try:
                        x = int(float(row[3].strip()))
                        y = int(float(row[4].strip()))
                        item = {
                            "global_id": g_id,
                            "local_id": l_id,
                            "x": x,
                            "y": y,
                            "is_new": False,
                        }
                        existing_by_key.setdefault(img_key, []).append(item)
                        global_id_to_item[g_id] = item
                    except ValueError:
                        pass

    path_b = Path(OUTPUT_CSV_B)
    if path_b.exists():
        with open(path_b, "r", encoding="utf-8-sig", newline="") as f:
            for row in csv.reader(f):
                if len(row) < 3:
                    continue
                try:
                    g_ids = [int(v.strip()) for v in row[1:] if v.strip() != ""]
                except ValueError:
                    continue
                if len(g_ids) >= 2:
                    base_id = g_ids[0]
                    for other_id in g_ids[1:]:
                        existing_pairs.append({
                            "a_global_id": base_id,
                            "b_global_id": other_id,
                            "is_new": False,
                        })

    return (
        next_global_id,
        local_next_by_key,
        existing_by_key,
        existing_pairs,
        global_id_to_item,
    )


def save_csv_files(records_by_key, matched_pairs):
    new_tomatoes = []
    for img_key, items in records_by_key.items():
        for item in items:
            if item.get("is_new", True):
                new_tomatoes.append({
                    "global_id": item["global_id"],
                    "image_key": img_key,
                    "local_id": item["local_id"],
                    "x": item["x"],
                    "y": item["y"],
                })

    new_tomatoes.sort(key=lambda d: d["global_id"])
    has_new_pairs = any(p.get("is_new", True) for p in matched_pairs)

    if not new_tomatoes and not has_new_pairs:
        print("\n※今回新規に追加されたデータがないため、CSVは更新しませんでした。")
        return

    mode_a = "a" if (APPEND_MODE and Path(OUTPUT_CSV_A).exists()) else "w"
    with open(OUTPUT_CSV_A, mode_a, newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        for item in new_tomatoes:
            writer.writerow([
                item["global_id"],
                item["image_key"],
                item["local_id"],
                item["x"],
                item["y"],
            ])

    groups = build_sorted_groups_from_pairs(matched_pairs)
    with open(OUTPUT_CSV_B, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        for idx, g_list in enumerate(groups):
            writer.writerow([START_INDEX + idx] + g_list)

    action_a = "追記" if mode_a == "a" else "新規保存"
    print("\n=== CSV保存完了 ===")
    print(f"・{OUTPUT_CSV_A}: 今回 {len(new_tomatoes)} 件を{action_a}しました。")
    print(f"・{OUTPUT_CSV_B}: {len(groups)} グループ（同定通し番号, 全体通し番号昇順）を保存しました。")


def build_image_pairs():
    if INPUT_SOURCE_B is None or str(INPUT_SOURCE_B).strip().lower() == "none":
        paths = load_image_paths(
            INPUT_SOURCE_A, reverse=REVERSE_ORDER_A, min_count=2
        )
        pair_list = [(paths[i], paths[i + 1]) for i in range(len(paths) - 1)]
        print(f"[1フォルダ連続モード] '{INPUT_SOURCE_A}' から {len(paths)} 枚 -> {len(pair_list)} ペア")
        return pair_list

    paths_a = load_image_paths(
        INPUT_SOURCE_A, reverse=REVERSE_ORDER_A, min_count=1
    )
    paths_b = load_image_paths(
        INPUT_SOURCE_B, reverse=REVERSE_ORDER_B, min_count=1
    )

    if CROSS_PAIR_MODE == "all":
        pair_list = [(pa, pb) for pa in paths_a for pb in paths_b]
    else:
        pair_len = min(len(paths_a), len(paths_b))
        pair_list = [(paths_a[i], paths_b[i]) for i in range(pair_len)]
        if len(paths_a) != len(paths_b):
            print(f"※枚数が異なるため、先頭の {pair_len} ペアを処理します (A:{len(paths_a)}枚, B:{len(paths_b)}枚)")

    print(f"[2フォルダ間モード ({CROSS_PAIR_MODE})] '{INPUT_SOURCE_A}' ({len(paths_a)}枚) vs '{INPUT_SOURCE_B}' ({len(paths_b)}枚) -> {len(pair_list)} ペア")
    return pair_list


def main():
    pair_list = build_image_pairs()
    yolo_detections = load_yolo_detections(DETECTIONS_JSON_PATH)

    (
        next_global_id,
        local_next_by_key,
        existing_by_key,
        existing_pairs,
        global_id_to_item,
    ) = load_existing_csv_state()

    existing_groups = build_sorted_groups_from_pairs(existing_pairs)
    print(f"=== 起動情報 (APPEND_MODE={APPEND_MODE}) ===")
    print(f"次の全体通し番号(G): {next_global_id}")
    print(f"復元された既登録トマト数: {len(global_id_to_item)} 個 / 既登録グループ数: {len(existing_groups)} 組")

    records_by_key = {k: list(items) for k, items in existing_by_key.items()}
    matched_pairs = list(existing_pairs)
    show_boxes = SHOW_YOLO_BOXES

    def get_records_for_path(path_obj):
        key = get_image_key(path_obj)
        if key not in records_by_key:
            if path_obj.name in records_by_key:
                records_by_key[key] = records_by_key.pop(path_obj.name)
                if path_obj.name in local_next_by_key:
                    local_next_by_key[key] = local_next_by_key.pop(path_obj.name)
            else:
                records_by_key[key] = []
        return key, records_by_key[key]

    def get_or_register_tomato(img_key, x, y):
        nonlocal next_global_id
        items = records_by_key.setdefault(img_key, [])
        for item in items:
            if np.hypot(item["x"] - x, item["y"] - y) <= REUSE_RADIUS:
                return item, False

        local_id = local_next_by_key.get(img_key, START_INDEX)
        local_next_by_key[img_key] = local_id + 1

        new_item = {
            "global_id": next_global_id,
            "local_id": local_id,
            "x": x,
            "y": y,
            "is_new": True,
        }
        items.append(new_item)
        global_id_to_item[next_global_id] = new_item
        next_global_id += 1
        return new_item, True

    for step, (path_a, path_b) in enumerate(pair_list):
        key_a, _ = get_records_for_path(path_a)
        key_b, _ = get_records_for_path(path_b)

        img_a = imread_unicode(path_a)
        img_b = imread_unicode(path_b)

        h1, w1 = img_a.shape[:2]
        h2, w2 = img_b.shape[:2]
        boxes_a = get_boxes_for_image(yolo_detections, path_a, w1, h1)
        boxes_b = get_boxes_for_image(yolo_detections, path_b, w2, h2)

        canvas_h = max(h1, h2)
        canvas_w = w1 + GAP + w2

        canvas_base = np.full(
            (canvas_h, canvas_w, 3), (50, 50, 50), dtype=np.uint8
        )
        canvas_base[:h1, :w1] = img_a
        canvas_base[:h2, w1 + GAP : w1 + GAP + w2] = img_b

        pending_a = None
        step_history = []
        stop_early = False

        zoom = 1.0
        view_x = 0.0
        view_y = 0.0
        is_panning = False
        pan_start_screen = (0, 0)
        pan_start_view = (0.0, 0.0)

        window_name = f"[{step+1}/{len(pair_list)}] {key_a} (A) vs {key_b} (B)"
        cv2.namedWindow(window_name, cv2.WINDOW_NORMAL)
        cv2.resizeWindow(window_name, 1360, 520)

        def clamp_view():
            nonlocal view_x, view_y, zoom
            zoom = max(1.0, min(zoom, 8.0))
            crop_w = canvas_w / zoom
            crop_h = canvas_h / zoom
            view_x = max(0.0, min(view_x, canvas_w - crop_w))
            view_y = max(0.0, min(view_y, canvas_h - crop_h))

        def screen_to_canvas(sx, sy):
            crop_w = canvas_w / zoom
            crop_h = canvas_h / zoom
            cx = view_x + (sx / canvas_w) * crop_w
            cy = view_y + (sy / canvas_h) * crop_h
            return int(round(cx)), int(round(cy))

        def redraw():
            disp_full = canvas_base.copy()

            # YOLO検出枠の描画
            if show_boxes:
                for b in boxes_a:
                    cv2.rectangle(disp_full, (b["x1"], b["y1"]), (b["x2"], b["y2"]), (0, 220, 255), 2)
                    cv2.circle(disp_full, (b["cx"], b["cy"]), 3, (0, 220, 255), -1)
                    cv2.putText(
                        disp_full, f"{b['score']:.2f}", (b["x1"], max(12, b["y1"] - 4)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 220, 255), 1,
                    )
                for b in boxes_b:
                    ox = w1 + GAP
                    cv2.rectangle(disp_full, (b["x1"] + ox, b["y1"]), (b["x2"] + ox, b["y2"]), (0, 220, 255), 2)
                    cv2.circle(disp_full, (b["cx"] + ox, b["cy"]), 3, (0, 220, 255), -1)
                    cv2.putText(
                        disp_full, f"{b['score']:.2f}", (b["x1"] + ox, max(12, b["y1"] - 4)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 220, 255), 1,
                    )

            items_a = records_by_key.get(key_a, [])
            items_b = records_by_key.get(key_b, [])

            for item in items_a:
                pt = (item["x"], item["y"])
                is_pending = (
                    pending_a is not None
                    and item["global_id"] == pending_a["global_id"]
                )
                if is_pending:
                    col = (0, 255, 0)
                elif item.get("is_new", True):
                    col = (255, 180, 0)
                else:
                    col = (200, 140, 255)
                cv2.circle(disp_full, pt, 5, col, -1)
                cv2.putText(
                    disp_full,
                    f"G:{item['global_id']}(L:{item['local_id']})",
                    (pt[0] + 6, pt[1] - 4),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.45,
                    col,
                    1,
                )

            for item in items_b:
                pt = (item["x"] + w1 + GAP, item["y"])
                col = (
                    (0, 200, 255)
                    if item.get("is_new", True)
                    else (200, 140, 255)
                )
                cv2.circle(disp_full, pt, 5, col, -1)
                cv2.putText(
                    disp_full,
                    f"G:{item['global_id']}(L:{item['local_id']})",
                    (pt[0] + 6, pt[1] - 4),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.45,
                    col,
                    1,
                )

            gids_a = {item["global_id"]: item for item in items_a}
            gids_b = {item["global_id"]: item for item in items_b}
            for p in matched_pairs:
                if p["a_global_id"] in gids_a and p["b_global_id"] in gids_b:
                    item_a = gids_a[p["a_global_id"]]
                    item_b = gids_b[p["b_global_id"]]
                    line_col = (
                        (0, 255, 0)
                        if p.get("is_new", True)
                        else (180, 120, 255)
                    )
                    cv2.line(
                        disp_full,
                        (item_a["x"], item_a["y"]),
                        (item_b["x"] + w1 + GAP, item_b["y"]),
                        line_col,
                        2,
                    )

            crop_w = int(round(canvas_w / zoom))
            crop_h = int(round(canvas_h / zoom))
            x1 = int(round(view_x))
            y1 = int(round(view_y))
            x2 = min(canvas_w, x1 + crop_w)
            y2 = min(canvas_h, y1 + crop_h)
            cropped = disp_full[y1:y2, x1:x2]
            disp = cv2.resize(
                cropped, (canvas_w, canvas_h), interpolation=cv2.INTER_LINEAR
            )

            box_tag = "ON" if show_boxes else "OFF"
            if pending_a is None:
                msg = f"[{step+1}/{len(pair_list)}] Zoom:{zoom:.1f}x | Y:YOLO({box_tag}) | Z/R-Click:Undo | C:Clear | Enter:Next | S:Save"
                color_msg = (0, 255, 255)
            else:
                msg = f"Selected A(G:{pending_a['global_id']}, L:{pending_a['local_id']}) -> Click SAME in RIGHT (B) | Y:YOLO({box_tag})"
                color_msg = (0, 255, 0)

            cv2.putText(
                disp, msg, (15, 30),
                cv2.FONT_HERSHEY_SIMPLEX, 0.65, color_msg, 2,
            )
            cv2.imshow(window_name, disp)

        def undo():
            nonlocal pending_a, next_global_id
            if not step_history:
                print("※この画面で取り消す操作はありません。")
                return

            last = step_history.pop()
            if last[0] == "pending":
                _, item_a, created_a = last
                if created_a:
                    records_by_key[key_a].pop()
                    global_id_to_item.pop(item_a["global_id"], None)
                    next_global_id -= 1
                    local_next_by_key[key_a] -= 1
                pending_a = None
                print(f"↩ 左画像(A)の選択 G:{item_a['global_id']} を取り消しました。")

            elif last[0] == "pair":
                _, pair_dict, item_a, created_a, item_b, created_b = last
                matched_pairs.pop()
                if created_b:
                    records_by_key[key_b].pop()
                    global_id_to_item.pop(item_b["global_id"], None)
                    next_global_id -= 1
                    local_next_by_key[key_b] -= 1
                pending_a = item_a
                step_history.append(("pending", item_a, created_a))
                print(f"↩ 紐づけ (A:{pair_dict['a_global_id']} <-> B:{pair_dict['b_global_id']}) を取り消しました。")

            redraw()

        def reset_current_step():
            while step_history:
                undo()
            print("🔄 この画面の操作をすべてリセットしました。")

        def mouse_callback(event, sx, sy, flags, param):
            nonlocal pending_a, zoom, view_x, view_y
            nonlocal is_panning, pan_start_screen, pan_start_view

            if event == cv2.EVENT_MOUSEWHEEL:
                cx_before, cy_before = screen_to_canvas(sx, sy)
                if flags > 0:
                    zoom *= 1.25
                else:
                    zoom /= 1.25
                zoom = max(1.0, min(zoom, 8.0))
                crop_w = canvas_w / zoom
                crop_h = canvas_h / zoom
                view_x = cx_before - (sx / canvas_w) * crop_w
                view_y = cy_before - (sy / canvas_h) * crop_h
                clamp_view()
                redraw()
                return

            if event == cv2.EVENT_MBUTTONDOWN or (
                event == cv2.EVENT_LBUTTONDOWN and (flags & cv2.EVENT_FLAG_SHIFTKEY)
            ):
                is_panning = True
                pan_start_screen = (sx, sy)
                pan_start_view = (view_x, view_y)
                return

            if event == cv2.EVENT_MOUSEMOVE and is_panning:
                dx_screen = sx - pan_start_screen[0]
                dy_screen = sy - pan_start_screen[1]
                crop_w = canvas_w / zoom
                crop_h = canvas_h / zoom
                view_x = pan_start_view[0] - (dx_screen / canvas_w) * crop_w
                view_y = pan_start_view[1] - (dy_screen / canvas_h) * crop_h
                clamp_view()
                redraw()
                return

            if event in (cv2.EVENT_MBUTTONUP, cv2.EVENT_LBUTTONUP) and is_panning:
                is_panning = False
                return

            if event == cv2.EVENT_LBUTTONDOWN:
                cx, cy = screen_to_canvas(sx, sy)
                if pending_a is None:
                    if cx < w1:
                        # YOLO枠内クリックなら中心にスナップ
                        tx, ty, snapped = snap_to_box_center(cx, cy, boxes_a)
                        item_a, created_a = get_or_register_tomato(key_a, tx, ty)
                        pending_a = item_a
                        step_history.append(("pending", item_a, created_a))
                        tag = "新規" if created_a else "既存ID再利用"
                        snap_tag = "/枠スナップ" if snapped else ""
                        print(f"[A選択:{tag}{snap_tag}] {key_a} | 全体:{item_a['global_id']}, 画像内:{item_a['local_id']} ({tx},{ty})")
                        redraw()
                    else:
                        print("※先に【左側】の画像(A)をクリックしてください。")
                else:
                    if cx >= w1 + GAP:
                        rx = cx - (w1 + GAP)
                        # YOLO枠内クリックなら中心にスナップ
                        tx, ty, snapped = snap_to_box_center(rx, cy, boxes_b)
                        item_b, created_b = get_or_register_tomato(key_b, tx, ty)
                        _, item_a, created_a = step_history.pop()
                        pair_dict = {
                            "a_global_id": item_a["global_id"],
                            "b_global_id": item_b["global_id"],
                            "is_new": True,
                        }
                        matched_pairs.append(pair_dict)
                        step_history.append((
                            "pair", pair_dict, item_a, created_a, item_b, created_b,
                        ))
                        snap_tag = " (枠スナップ)" if snapped else ""
                        print(f" -> [紐づけ確定{snap_tag}] A全体:{item_a['global_id']} == B全体:{item_b['global_id']}")
                        pending_a = None
                        redraw()
                    else:
                        print("※次は【右側】の画像(B)をクリックしてください。")

            elif event == cv2.EVENT_RBUTTONDOWN:
                undo()

        cv2.setMouseCallback(window_name, mouse_callback)
        redraw()

        while True:
            key = cv2.waitKey(20) & 0xFF
            if key in (13, 32):
                if pending_a is not None:
                    print("※左画像(A)だけ選択中です。右画像(B)をクリックするか、Zキーで取り消してください。")
                else:
                    break
            elif key in (ord("y"), ord("Y")):
                show_boxes = not show_boxes
                redraw()
            elif key in (ord("z"), ord("Z"), 8):
                undo()
            elif key in (ord("c"), ord("C")):
                reset_current_step()
            elif key == ord("0"):
                zoom = 1.0
                view_x = 0.0
                view_y = 0.0
                redraw()
            elif key in (ord("s"), ord("S")):
                if pending_a is not None:
                    undo()
                stop_early = True
                break
            elif key == 27:
                cv2.destroyAllWindows()
                raise KeyboardInterrupt("保存せずに中断しました。")

        cv2.destroyWindow(window_name)
        if stop_early:
            print("途中終了が選択されたため、ここまでのデータを保存します。")
            break

    save_csv_files(records_by_key, matched_pairs)


if __name__ == "__main__":
    main()