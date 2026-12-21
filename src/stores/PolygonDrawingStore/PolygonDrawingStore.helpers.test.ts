import { describe, expect, it } from 'vitest';
import {
  checkPolygonSelfIntersection,
  findEditedPolygon,
  getPolygonBoundingBox,
  isPointInSelection,
  updatePolygonFeaturesWithIds
} from './PolygonDrawingStore.helpers';
import type { PolygonFeature } from './PolygonDrawingStore.types';

const ring = [
  [0, 0],
  [10, 0],
  [10, 4],
  [4, 4],
  [4, 10],
  [0, 10],
  [0, 0]
];

function roi(polygonId?: number, coordinates = ring): PolygonFeature {
  return { type: 'Feature', properties: { polygonId }, geometry: { type: 'Polygon', coordinates: [coordinates] } };
}

describe('ROI selection and editing', () => {
  it('excludes the notch of a concave ROI even when a point is inside its bounding box', () => {
    const bounds = getPolygonBoundingBox(ring);
    expect(isPointInSelection([2, 8], ring, bounds)).toBe(true);
    expect(isPointInSelection([8, 2], ring, bounds)).toBe(true);
    expect(isPointInSelection([8, 8], ring, bounds)).toBe(false);
    expect(isPointInSelection([12, 2], ring, bounds)).toBe(false);
  });

  it('rejects a crossing without treating the closing edge as an intersection', () => {
    expect(checkPolygonSelfIntersection(ring).hasIntersection).toBe(false);
    const crossed = [
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
      [0, 0]
    ];
    expect(checkPolygonSelfIntersection(crossed).hasIntersection).toBe(true);
  });

  it('fills missing IDs without overwriting imported ROIs or reusing their IDs', () => {
    const { featuresWithIds, nextPolygonId } = updatePolygonFeaturesWithIds([roi(), roi(7), roi(3), roi()], 1);
    expect(featuresWithIds.map((feature) => feature.properties?.polygonId)).toEqual([8, 7, 3, 9]);
    expect(nextPolygonId).toBe(10);
  });

  it('matches an edited ROI by ID even if the feature order changes', () => {
    const edited = roi(7, [[0, 0], [12, 0], ...ring.slice(2)]);
    const result = findEditedPolygon([edited, roi(3)], [roi(3), roi(7)]);
    expect(result.editedPolygonIndex).toBe(7);
    expect(result.editedPolygon).toEqual(edited);
  });
});
