import { describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { articulateSolid, normalizeFlexiOptions } from "@/lib/flexiJoints";

type Solid = { delete?: () => void };

function dispose(values: Solid[]) {
  Array.from(new Set(values)).forEach((value) => value?.delete?.());
}

async function runtime() {
  const manifold = await Module();
  manifold.setup();
  return manifold;
}

describe("flexi links on rings (a flat and an upright round U hooked through each other, real Manifold kernel)", () => {
  it("joins the links with rings that keep the clearance, hold together and let them swing, bend and twist", async () => {
    const kernel = await runtime();
    // 90 long along x, 12 high, 16 deep, standing on the plate.
    const bar = kernel.Manifold.cube([90, 12, 16], true).translate([0, 6, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "rings", joints: 2, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, rings } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(rings).toHaveLength(2);
      expect(result.chains).toHaveLength(0);
      expect(links).toHaveLength(3);
      links.forEach((link) => {
        expect(link.status()).toBe("NoError");
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      for (let first = 0; first < links.length; first += 1) {
        for (let second = first + 1; second < links.length; second += 1) {
          expect(links[first].minGap(links[second], 2)).toBeGreaterThan(0.39);
        }
      }
      rings.forEach((ring) => {
        // As large as the body is high: an upright ring standing on the plate, the flat one halfway up.
        expect(ring.size).toBeCloseTo(12, 6);
        expect(ring.tube).toBeCloseTo(1.5, 6);
        expect(ring.radius).toBeCloseTo(4.5, 6);
        expect(ring.w).toBeCloseTo(6, 6);
      });
      // The rings stand out of the bodies: the links reach past the bar's own bounds nowhere, but into the gap between the bodies.
      const box = links[1].boundingBox();
      expect(box.min[1]).toBeGreaterThanOrEqual(-1e-6);
      expect(box.max[1]).toBeLessThanOrEqual(12 + 1e-6);

      const ring = rings[0];
      // Along x the joint frame's side (v) is -z and up (w) is y; turned about the middle of the cut.
      const turn = (rotation: [number, number, number]) => links[1].translate([-ring.u, -ring.w, ring.v]).rotate(rotation).translate([ring.u, ring.w, -ring.v]);
      for (const degrees of [-25, -10, 10, 25]) {
        for (const rotation of [[0, degrees, 0], [0, 0, degrees], [degrees, 0, 0]] as [number, number, number][]) {
          const turned = turn(rotation);
          created.push(turned);
          expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.1);
        }
      }
      // A chain's play: pulled apart a little the rings slide; further, lifted or pushed aside, they catch each other.
      const slack = links[1].translate([1, 0, 0]);
      created.push(slack);
      expect(slack.minGap(links[0], 1)).toBeGreaterThan(0.1);
      for (const offset of [[3, 0, 0], [0, 3, 0], [0, 0, 3]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("refuses a body too low for rings", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 6, 16], true).translate([0, 3, 0]);
    try {
      const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "rings", joints: 1, clearance: 0.4 }));
      expect(result).toMatchObject({ error: { code: "tooFlat", joint: 1 } });
    } finally {
      dispose([bar]);
    }
  });
});

describe("flexi ring links as square links standing at 45 degrees (printable without supports, real Manifold kernel)", () => {
  /** The steepest overhang of a solid, as the downward share of its faces' normals (-1 straight down, -0.707 at 45 degrees), leaving out faces on the plate. */
  function steepestOverhang(solid: { getMesh: () => { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number } }) {
    const mesh = solid.getMesh();
    let steepest = 0;
    for (let index = 0; index < mesh.triVerts.length; index += 3) {
      const corner = (offset: number) => {
        const at = mesh.triVerts[index + offset] * mesh.numProp;
        return [mesh.vertProperties[at], mesh.vertProperties[at + 1], mesh.vertProperties[at + 2]];
      };
      const [a, b, c] = [corner(0), corner(1), corner(2)];
      if (Math.max(a[1], b[1], c[1]) < 0.01) continue;
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      const length = Math.hypot(normal[0], normal[1], normal[2]);
      if (length < 1e-9) continue;
      steepest = Math.min(steepest, normal[1] / length);
    }
    return steepest;
  }

  it("hooks the links together with nothing overhanging more than 45 degrees, keeping the clearance and the swing", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([90, 12, 16], true).translate([0, 6, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "rings", ringShape: "diamond", joints: 2, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, rings } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(rings).toHaveLength(2);
      expect(links).toHaveLength(3);
      rings.forEach((ring) => {
        expect(ring.shape).toBe("diamond");
        expect(ring.size).toBeCloseTo(12, 6);
        // The lower legs' points on the floor.
        expect(ring.w - ring.radius / Math.SQRT2 - ring.tube).toBeCloseTo(0, 6);
      });
      links.forEach((link) => {
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
        expect(steepestOverhang(link)).toBeGreaterThan(-0.7072);
        const box = link.boundingBox();
        expect(box.min[1]).toBeGreaterThanOrEqual(-1e-6);
        expect(box.max[1]).toBeLessThanOrEqual(12 + 1e-6);
      });
      for (let first = 0; first < links.length; first += 1) {
        for (let second = first + 1; second < links.length; second += 1) {
          expect(links[first].minGap(links[second], 2)).toBeGreaterThan(0.39);
        }
      }
      const ring = rings[0];
      const turn = (rotation: [number, number, number]) => links[1].translate([-ring.u, -ring.w, ring.v]).rotate(rotation).translate([ring.u, ring.w, -ring.v]);
      for (const degrees of [-20, -10, 10, 20]) {
        for (const rotation of [[0, degrees, 0], [0, 0, degrees], [degrees, 0, 0]] as [number, number, number][]) {
          const turned = turn(rotation);
          created.push(turned);
          expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.05);
        }
      }
      // Pulled apart they catch within 4 mm; lifted or pushed aside the square links have more play, as a real chain's do, but still catch.
      for (const offset of [[4, 0, 0], [-4, 0, 0], [0, 7, 0], [0, -7, 0], [0, 0, 7], [0, 0, -7]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });
});
