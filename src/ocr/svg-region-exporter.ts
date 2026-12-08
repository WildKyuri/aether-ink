import type { Stroke } from '../core/entities';
import type { RecognitionRegion, RecognitionSnapshot, RegionAssetExporter } from '../core/recognition';
import { exportSvg } from '../core/export-service';

/** One SVG per graphic region, keeping the original stroke geometry and color. */
export class SvgRegionExporter implements RegionAssetExporter {
  export(snapshot: RecognitionSnapshot, region: RecognitionRegion): string {
    const ids = new Set(region.strokeIds);
    const strokes: Stroke[] = snapshot.strokes
      .filter((stroke) => ids.has(stroke.id))
      .map((stroke) => ({
        ...stroke,
        points: stroke.points.map((point) => [point[0], point[1], point[2]] as [number, number, number]),
      }));
    if (strokes.length === 0) throw new Error(`La región ${region.id} no contiene trazos.`);
    return exportSvg(strokes, { type: 'blank', color: 'transparent', grid: false, gridSize: 20 });
  }
}
