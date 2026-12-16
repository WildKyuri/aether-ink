import { createDefaultFile, type BlackboardFile, type Point } from '../../src/core/entities';

/** Synthetic handwriting with mixed ink profiles, slanted paths and pressure ramps. */
export function svgDrawing(strokeCount: number, pointsPerStroke = 40, spread = 1): BlackboardFile {
  const file = createDefaultFile();
  for (let index = 0; index < strokeCount; index++) {
    const highlighter = index % 10 === 9;
    const column = index % 50;
    const row = Math.floor(index / 50);
    const originX = spread * (column * 24 - 480);
    const originY = spread * (row * 14 - 120);
    const points = Array.from({ length: pointsPerStroke }, (_, sample): Point => {
      const t = sample / Math.max(1, pointsPerStroke - 1);
      return [
        originX + 22 * t + 0.9 * Math.sin(19 * t),
        originY + 5 * Math.sin(t * 12 + index % 7) + 2.5 * t,
        0.16 + 0.72 * (0.5 + Math.sin(8 * t + index) / 2),
      ];
    });
    file.strokes.push({
      id: `trazo-${index}`,
      tool: highlighter ? 'highlighter' : 'pen',
      color: highlighter ? '#ffd64c' : index % 2 ? '#1e5f89' : '#231f20',
      size: highlighter ? 16 : index % 3 + 1,
      opacity: highlighter ? 0.25 : 0.92,
      points,
      hasPressure: true,
      ink: index % 17 ? { version: 1, smoothing: 0.3, pressureCurve: 1.2 } : undefined,
      timestamp: index,
    });
  }
  return file;
}
