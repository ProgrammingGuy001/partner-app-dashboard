/**
 * Self-check for the pincode geofence maths. No test framework — Node strips the types.
 *   node src/lib/geo.check.ts
 */
import { distanceM, pincodeRadius } from './geo.ts';

const ok = (cond: boolean, label: string) => {
  if (!cond) throw new Error(`FAIL: ${label}`);
};

// One degree of latitude is about 111 km.
ok(Math.abs(distanceM(18, 73, 19, 73) - 111195) < 100, 'one degree of latitude');
// Pune 411038's real box (~10 km across) is capped at the backend's 5 km limit.
ok(pincodeRadius(18.4616388, 18.5520007, 73.7601712, 73.8548869) === 5000, 'large pincode capped');
// A ~3.3 x 3.2 km box needs about 2.3 km to reach its corners, rounded up to 100 m.
ok(pincodeRadius(18.5, 18.53, 73.8, 73.83) === 2300, 'mid pincode rounded up');
// A tiny box still gets the 1 km floor.
ok(pincodeRadius(18.5, 18.501, 73.8, 73.801) === 1000, 'tiny pincode floored');
console.warn('geo.check: ok');
