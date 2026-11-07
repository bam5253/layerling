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

describe("flexi links like a chain (a crossbar through a tongue, real Manifold kernel)", () => {
  it("cuts a bar into links that keep the clearance, hold together, and turn to the sides and up and down as far as asked", async () => {
    const kernel = await runtime();
    // 90 long along x, 10 high, 18 deep, standing on the plate.
    const bar = kernel.Manifold.cube([90, 10, 18], true).translate([0, 5, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "chain", joints: 2, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, chains } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(chains).toHaveLength(2);
      expect(result.plans).toHaveLength(0);
      expect(result.pins).toHaveLength(0);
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
      const volume = links.reduce((sum, link) => sum + link.volume(), 0);
      expect(volume).toBeGreaterThan(0.75 * 90 * 10 * 18);
      chains.forEach((chain) => {
        expect(chain.tongue).toBeCloseTo(4.5, 6);
        // Low enough for the tongue's ball to stand on the plate with a 45 degree side.
        expect(chain.w).toBeCloseTo(4.5 * Math.SQRT1_2, 6);
        expect((chain.swing * 180) / Math.PI).toBeCloseTo(30, 6);
        expect(chain.neck).toBeGreaterThanOrEqual(1);
      });

      const chain = chains[0];
      // Along x the joint frame's side (v) is -z and up (w) is y. Turned about the upright through the joint (y) ...
      const turnUpright = (degrees: number) => links[1].translate([-chain.u, -chain.w, chain.v]).rotate([0, degrees, 0]).translate([chain.u, chain.w, -chain.v]);
      // ... and about the crossbar (across the body, z).
      const turnAcross = (degrees: number) => links[1].translate([-chain.u, -chain.w, chain.v]).rotate([0, 0, degrees]).translate([chain.u, chain.w, -chain.v]);
      for (const degrees of [-29, -15, 15, 29]) {
        const sideways = turnUpright(degrees);
        const bent = turnAcross(degrees);
        created.push(sideways, bent);
        expect(sideways.minGap(links[0], 1)).toBeGreaterThan(0.35);
        expect(bent.minGap(links[0], 1)).toBeGreaterThan(0.35);
      }
      // Both at once, as the joint moves - about the crossbar, then about the tongue's upright - as far as the swing in all.
      for (const [across, upright] of [[20, 20], [-20, 20], [20, -20], [-20, -20], [10, 27], [27, -10]]) {
        const both = links[1].translate([-chain.u, -chain.w, chain.v]).rotate([0, 0, across]).rotate([0, upright, 0]).translate([chain.u, chain.w, -chain.v]);
        created.push(both);
        expect(both.minGap(links[0], 1)).toBeGreaterThan(0.3);
      }
      // A little twist about the body's axis (x).
      for (const degrees of [-6, 6]) {
        const twisted = links[1].translate([0, -chain.w, chain.v]).rotate([degrees, 0, 0]).translate([0, chain.w, -chain.v]);
        created.push(twisted);
        expect(twisted.minGap(links[0], 1)).toBeGreaterThan(0.05);
      }
      // Turned well past the swing, the links run into each other.
      for (const tooFar of [turnUpright(90), turnAcross(90)]) {
        created.push(tooFar);
        expect(tooFar.minGap(links[0], 1)).toBe(0);
      }
      // They hang together: pulled apart along the axis, lifted or pushed sideways, the crossbar catches in the tunnel.
      for (const offset of [[3, 0, 0], [0, 3, 0], [0, 0, 3]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("refuses a body too low for the tunnel and its walls", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 5, 18], true).translate([0, 2.5, 0]);
    try {
      const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "chain", joints: 1, clearance: 0.4 }));
      expect(result).toMatchObject({ error: { code: "tooFlat", joint: 1 } });
    } finally {
      dispose([bar]);
    }
  });
});
