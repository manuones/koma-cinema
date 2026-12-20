"""Local AI Manga Panel Detector powered by Manga109 YOLOv11-m (ONNX + CoreML)."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import List, Sequence, Tuple

import numpy as np
import onnxruntime as ort
from PIL import Image

logger = logging.getLogger(__name__)

# Class indices in deepghs/manga109_yolo v2023.12.07_m_yv11
CLS_BODY = 0
CLS_FACE = 1
CLS_FRAME = 2
CLS_TEXT = 3


@dataclass
class PanelBox:
    """Normalized [0, 1] panel bounding box in page coordinates."""

    x1: float
    y1: float
    x2: float
    y2: float
    confidence: float = 1.0

    @property
    def width(self) -> float:
        return max(0.0, self.x2 - self.x1)

    @property
    def height(self) -> float:
        return max(0.0, self.y2 - self.y1)

    @property
    def area(self) -> float:
        return self.width * self.height

    @property
    def cx(self) -> float:
        return (self.x1 + self.x2) * 0.5

    @property
    def cy(self) -> float:
        return (self.y1 + self.y2) * 0.5

    def to_dict(self) -> dict:
        return {
            "x": round(self.x1, 5),
            "y": round(self.y1, 5),
            "w": round(self.width, 5),
            "h": round(self.height, 5),
            "conf": round(self.confidence, 3),
        }


def _iou_xyxy(box: np.ndarray, boxes: np.ndarray) -> np.ndarray:
    ix1 = np.maximum(box[0], boxes[:, 0])
    iy1 = np.maximum(box[1], boxes[:, 1])
    ix2 = np.minimum(box[2], boxes[:, 2])
    iy2 = np.minimum(box[3], boxes[:, 3])
    iw = np.maximum(0.0, ix2 - ix1)
    ih = np.maximum(0.0, iy2 - iy1)
    inter = iw * ih
    area1 = max(0.0, (box[2] - box[0]) * (box[3] - box[1]))
    area2 = np.maximum(0.0, (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1]))
    union = area1 + area2 - inter + 1e-9
    return inter / union


def _nms(boxes: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.45) -> List[int]:
    if len(boxes) == 0:
        return []
    order = np.argsort(scores)[::-1]
    keep: List[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        ious = _iou_xyxy(boxes[i], boxes[order[1:]])
        inds = np.where(ious <= iou_thresh)[0]
        order = order[inds + 1]
    return keep


def _intersection_area(a: PanelBox, b: PanelBox) -> float:
    iw = max(0.0, min(a.x2, b.x2) - max(a.x1, b.x1))
    ih = max(0.0, min(a.y2, b.y2) - max(a.y1, b.y1))
    return iw * ih


def _filter_nested_and_noisy_panels(panels: List[PanelBox]) -> List[PanelBox]:
    """Remove spurious outer container boxes and tiny noise boxes."""
    if not panels:
        return []

    # Drop tiny noise boxes (< 1.2% of page area)
    filtered = [p for p in panels if p.area >= 0.012 and p.width >= 0.05 and p.height >= 0.04]
    if not filtered:
        return []

    # 1. Remove outer container boxes that wrap >= 2 other panels
    to_drop = set()
    for i, a in enumerate(filtered):
        contained_count = 0
        for j, b in enumerate(filtered):
            if i == j:
                continue
            if b.area <= 0:
                continue
            inter = _intersection_area(a, b)
            if inter / b.area > 0.80 and a.area > b.area * 1.35:
                contained_count += 1
        if contained_count >= 2:
            to_drop.add(i)

    filtered = [p for idx, p in enumerate(filtered) if idx not in to_drop]

    # 2. Remove near-duplicate boxes where one is >= 85% inside a higher-confidence box
    filtered.sort(key=lambda p: p.confidence, reverse=True)
    kept: List[PanelBox] = []
    for cand in filtered:
        duplicate = False
        for k in kept:
            inter = _intersection_area(cand, k)
            min_area = min(cand.area, k.area) + 1e-9
            union = cand.area + k.area - inter + 1e-9
            if inter / union > 0.60:
                duplicate = True
                break
            # Small fragment almost completely inside an existing panel
            if inter / (cand.area + 1e-9) > 0.88 and cand.area < k.area * 0.65:
                duplicate = True
                break
        if not duplicate:
            kept.append(cand)

    return kept


def _expand_panels_for_text(panels: List[PanelBox], texts: List[PanelBox]) -> List[PanelBox]:
    """Gently expand a panel box when a speech bubble slightly crosses its border."""
    if not panels or not texts:
        return panels

    expanded = [PanelBox(p.x1, p.y1, p.x2, p.y2, p.confidence) for p in panels]
    max_expand_x = 0.06
    max_expand_y = 0.06

    for t in texts:
        if t.area <= 0:
            continue
        best_idx = -1
        best_ratio = 0.0
        for idx, p in enumerate(panels):
            inter = _intersection_area(t, p)
            ratio = inter / (t.area + 1e-9)
            if ratio > best_ratio:
                best_ratio = ratio
                best_idx = idx

        # Only attach text that clearly belongs to this panel (>= 35% inside)
        if best_idx >= 0 and best_ratio >= 0.35:
            p = expanded[best_idx]
            orig = panels[best_idx]
            # Expand slightly, capped so we never swallow a neighboring panel
            new_x1 = max(0.0, min(p.x1, max(orig.x1 - max_expand_x, t.x1 - 0.008)))
            new_y1 = max(0.0, min(p.y1, max(orig.y1 - max_expand_y, t.y1 - 0.008)))
            new_x2 = min(1.0, max(p.x2, min(orig.x2 + max_expand_x, t.x2 + 0.008)))
            new_y2 = min(1.0, max(p.y2, min(orig.y2 + max_expand_y, t.y2 + 0.008)))
            p.x1, p.y1, p.x2, p.y2 = new_x1, new_y1, new_x2, new_y2

    # Add a tiny breathing margin (0.6%) so borders aren't clipped tightly
    margin = 0.006
    for p in expanded:
        p.x1 = max(0.0, p.x1 - margin)
        p.y1 = max(0.0, p.y1 - margin)
        p.x2 = min(1.0, p.x2 + margin)
        p.y2 = min(1.0, p.y2 + margin)

    return expanded


def _find_best_horizontal_cut(panels: Sequence[PanelBox]) -> Tuple[List[PanelBox], List[PanelBox]] | None:
    """Find a horizontal cut separating panels into top and bottom groups."""
    if len(panels) <= 1:
        return None

    # Candidate cut lines: midpoints of sorted y-edges
    y_coords = sorted({p.y1 for p in panels} | {p.y2 for p in panels})
    best_cut = None
    best_score = float("inf")

    for i in range(len(y_coords) - 1):
        cut_y = (y_coords[i] + y_coords[i + 1]) * 0.5
        top = [p for p in panels if p.cy < cut_y]
        bottom = [p for p in panels if p.cy >= cut_y]
        if not top or not bottom:
            continue

        # Measure how severely any panel crosses the cut line
        max_cross_ratio = 0.0
        total_cross = 0.0
        for p in panels:
            if p.y1 < cut_y < p.y2:
                overlap = min(cut_y - p.y1, p.y2 - cut_y)
                ratio = overlap / (p.height + 1e-9)
                max_cross_ratio = max(max_cross_ratio, ratio)
                total_cross += ratio

        # Allow slight gutter bleed / tilted panels (< 22% of panel height crossing)
        if max_cross_ratio < 0.22:
            if total_cross < best_score:
                best_score = total_cross
                best_cut = (top, bottom)

    return best_cut


def _find_best_vertical_cut(panels: Sequence[PanelBox]) -> Tuple[List[PanelBox], List[PanelBox]] | None:
    """Find a vertical cut separating panels into right and left groups (RTL)."""
    if len(panels) <= 1:
        return None

    x_coords = sorted({p.x1 for p in panels} | {p.x2 for p in panels})
    best_cut = None
    best_score = float("inf")

    for i in range(len(x_coords) - 1):
        cut_x = (x_coords[i] + x_coords[i + 1]) * 0.5
        right = [p for p in panels if p.cx >= cut_x]
        left = [p for p in panels if p.cx < cut_x]
        if not right or not left:
            continue

        max_cross_ratio = 0.0
        total_cross = 0.0
        for p in panels:
            if p.x1 < cut_x < p.x2:
                overlap = min(cut_x - p.x1, p.x2 - cut_x)
                ratio = overlap / (p.width + 1e-9)
                max_cross_ratio = max(max_cross_ratio, ratio)
                total_cross += ratio

        if max_cross_ratio < 0.22:
            if total_cross < best_score:
                best_score = total_cross
                best_cut = (right, left)

    return best_cut


def sort_panels_rtl(panels: List[PanelBox]) -> List[PanelBox]:
    """Sort Japanese manga panels in authentic Right-to-Left, Top-to-Bottom reading order.

    Uses Recursive XY-Cut:
    1. Prefer horizontal cuts (top row before bottom row).
    2. When no horizontal cut exists (e.g. a tall panel on the right beside stacked panels
       on the left), apply a vertical cut and read the right column before the left column.
    3. Fallback for heavily overlapping layouts: top-to-bottom bands, then right-to-left.
    """
    if len(panels) <= 1:
        return list(panels)

    h_split = _find_best_horizontal_cut(panels)
    if h_split is not None:
        top, bottom = h_split
        return sort_panels_rtl(top) + sort_panels_rtl(bottom)

    v_split = _find_best_vertical_cut(panels)
    if v_split is not None:
        right, left = v_split
        return sort_panels_rtl(right) + sort_panels_rtl(left)

    # Fallback: sort by top edge (quantized to 8% bands), then right edge descending
    return sorted(panels, key=lambda p: (round(p.y1 / 0.08), -p.x2))


class MangaPanelDetector:
    """ONNXRuntime wrapper for deepghs/manga109_yolo YOLOv11-m."""

    def __init__(
        self,
        model_path: str | Path,
        img_size: int = 640,
        frame_conf: float = 0.35,
        text_conf: float = 0.35,
        iou_thresh: float = 0.45,
    ) -> None:
        self.model_path = Path(model_path)
        self.img_size = img_size
        self.frame_conf = frame_conf
        self.text_conf = text_conf
        self.iou_thresh = iou_thresh

        if not self.model_path.exists():
            raise FileNotFoundError(f"ONNX model not found at {self.model_path}")

        available = ort.get_available_providers()
        providers = []
        if "CoreMLExecutionProvider" in available:
            providers.append("CoreMLExecutionProvider")
        providers.append("CPUExecutionProvider")

        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(
            str(self.model_path),
            sess_options=sess_opts,
            providers=providers,
        )
        self.input_name = self.session.get_inputs()[0].name
        logger.info("Loaded Manga109 YOLOv11-m with providers: %s", self.session.get_providers())

    def _preprocess(self, image: Image.Image) -> Tuple[np.ndarray, float, float, float]:
        """Letterbox resize PIL image to (img_size, img_size) -> NCHW float32 [0, 1]."""
        rgb = image.convert("RGB")
        orig_w, orig_h = rgb.size
        scale = min(self.img_size / orig_w, self.img_size / orig_h)
        new_w = int(round(orig_w * scale))
        new_h = int(round(orig_h * scale))

        resized = rgb.resize((new_w, new_h), Image.Resampling.BILINEAR)
        canvas = Image.new("RGB", (self.img_size, self.img_size), (114, 114, 114))
        pad_x = (self.img_size - new_w) // 2
        pad_y = (self.img_size - new_h) // 2
        canvas.paste(resized, (pad_x, pad_y))

        arr = np.asarray(canvas, dtype=np.float32) / 255.0
        arr = np.transpose(arr, (2, 0, 1))[None, ...]  # [1, 3, H, W]
        return arr, scale, float(pad_x), float(pad_y)

    def detect_panels(self, image: Image.Image) -> List[PanelBox]:
        """Detect and RTL-sort panels on a single manga page image."""
        orig_w, orig_h = image.size
        inp, scale, pad_x, pad_y = self._preprocess(image)

        raw = self.session.run(None, {self.input_name: inp})[0]  # [1, 8, N]
        preds = raw[0].T  # [N, 8]: cx, cy, w, h, s0, s1, s2, s3

        cx = preds[:, 0]
        cy = preds[:, 1]
        bw = preds[:, 2]
        bh = preds[:, 3]

        x1 = (cx - bw * 0.5 - pad_x) / scale
        y1 = (cy - bh * 0.5 - pad_y) / scale
        x2 = (cx + bw * 0.5 - pad_x) / scale
        y2 = (cy + bh * 0.5 - pad_y) / scale

        x1 = np.clip(x1 / orig_w, 0.0, 1.0)
        y1 = np.clip(y1 / orig_h, 0.0, 1.0)
        x2 = np.clip(x2 / orig_w, 0.0, 1.0)
        y2 = np.clip(y2 / orig_h, 0.0, 1.0)
        boxes_xyxy = np.stack([x1, y1, x2, y2], axis=1)

        # Extract frames
        frame_scores = preds[:, 4 + CLS_FRAME]
        f_mask = frame_scores >= self.frame_conf
        f_boxes = boxes_xyxy[f_mask]
        f_scores = frame_scores[f_mask]
        f_keep = _nms(f_boxes, f_scores, self.iou_thresh)
        frames = [
            PanelBox(
                float(f_boxes[i, 0]),
                float(f_boxes[i, 1]),
                float(f_boxes[i, 2]),
                float(f_boxes[i, 3]),
                float(f_scores[i]),
            )
            for i in f_keep
        ]

        # Extract text boxes for speech-bubble bleed protection
        text_scores = preds[:, 4 + CLS_TEXT]
        t_mask = text_scores >= self.text_conf
        t_boxes = boxes_xyxy[t_mask]
        t_scores = text_scores[t_mask]
        t_keep = _nms(t_boxes, t_scores, 0.5)
        texts = [
            PanelBox(
                float(t_boxes[i, 0]),
                float(t_boxes[i, 1]),
                float(t_boxes[i, 2]),
                float(t_boxes[i, 3]),
                float(t_scores[i]),
            )
            for i in t_keep
        ]

        frames = _filter_nested_and_noisy_panels(frames)

        # Fallback: full-page splash, cover, or borderless page
        if not frames or (len(frames) == 1 and frames[0].area >= 0.78):
            return [PanelBox(0.0, 0.0, 1.0, 1.0, 1.0)]

        frames = _expand_panels_for_text(frames, texts)

        # Landscape double-page spread: sort right page panels first, then left page panels
        if orig_w > orig_h * 1.15:
            right_half = [p for p in frames if p.cx >= 0.5]
            left_half = [p for p in frames if p.cx < 0.5]
            return sort_panels_rtl(right_half) + sort_panels_rtl(left_half)

        return sort_panels_rtl(frames)
