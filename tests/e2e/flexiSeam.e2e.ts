import { describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { articulateSolid, normalizeFlexiOptions } from "@/lib/flexiJoints";

type Solid = { delete?: () => void };
type Kernel = Awaited<ReturnType<typeof Module>>;
type Manifold = InstanceType<Kernel["Manifold"]>;

function dispose(values: Solid[]) {
  Array.from(new Set(values)).forEach((value) => value?.delete?.());
}

async function runtime() {
  const manifold = await Module();
  manifold.setup();
  return manifold;
}

/** The volume the cut took out of the bar within `slab` (a box), the links subtracted from it. */
function gapIn(kernel: Kernel, bar: Manifold, links: Manifold[], slab: Manifold, created: Solid[]) {
  const inside = bar.intersect(slab);
  const linked = kernel.Manifold.union(links).intersect(slab);
  const gap = inside.subtract(linked);
  created.push(inside, linked, gap);
  return gap.volume();
}

describe("flexi joints with a round seam (real Manifold kernel)", () => {
  it("cuts a knuckle and a pin round the pivot: a thin gap at the body's sides, links that still swing and never meet", async () => {
    const kernel = await runtime();
    // 90 long along x, 8 high, 16 deep (v), standing on the plate.
    const bar = kernel.Manifold.cube([90, 8, 16], true).translate([0, 4, 0]);
    const created: Solid[] = [bar];
    try {
      for (const bend of ["side", "pin"] as const) {
        const straight = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend, joints: 1, clearance: 0.4, swing: 30 }));
        const round = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend, joints: 1, clearance: 0.4, swing: 30, roundSeam: true }));
        if ("error" in straight) throw new Error(JSON.stringify(straight.error));
        if ("error" in round) throw new Error(`${bend}: ${JSON.stringify(round.error)}`);
        created.push(...straight.links, ...round.links);
        expect(round.links).toHaveLength(2);
        round.links.forEach((link) => {
          expect(link.status()).toBe("NoError");
          const pieces = link.decompose();
          created.push(...pieces);
          expect(pieces).toHaveLength(1);
        });
        const plan = round.joints[0].plan as { u: number; v: number; swing: number; seam?: number };
        // The seam reaches past the body's sides through the V the swing would open.
        expect(plan.seam).toBeGreaterThan(8 / Math.cos(plan.swing / 2));
        expect(round.links[0].minGap(round.links[1], 2)).toBeGreaterThan(0.35);
        // At the body's sides (the outer millimetre either side) the round seam leaves far less of a gap than the V.
        const sides = [-8, 7].map((z) => {
          const slab = kernel.Manifold.cube([40, 10, 1]).translate([plan.u - 20, -1, z]);
          created.push(slab);
          return slab;
        });
        const gapRound = sides.reduce((sum, slab) => sum + gapIn(kernel, bar, round.links, slab, created), 0);
        const gapStraight = sides.reduce((sum, slab) => sum + gapIn(kernel, bar, straight.links, slab, created), 0);
        expect(gapRound).toBeLessThan(0.5 * gapStraight);
        // Turned about the pivot (in the scene, about y through x = u, z = -v) as far as the swing less a little, both ways.
        const degrees = (plan.swing * 180) / Math.PI;
        for (const angle of [degrees - 3, -(degrees - 3)]) {
          const turned = round.links[1].translate([-plan.u, 0, plan.v]).rotate([0, angle, 0]).translate([plan.u, 0, -plan.v]);
          created.push(turned);
          expect(turned.minGap(round.links[0], 1)).toBeGreaterThan(0.02);
        }
      }
    } finally {
      dispose(created);
    }
  });

  it("keeps a knuckle's neck inside the round end: the top and bottom stay closed over it", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([90, 8, 16], true).translate([0, 4, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "side", joints: 1, clearance: 0.4, swing: 30, roundSeam: true }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const created: Solid[] = [bar, ...result.links];
    try {
      const plan = result.plans[0];
      expect(plan.neckBand).toBeDefined();
      const [bandLow, bandHigh] = plan.neckBand!;
      expect(bandLow).toBeGreaterThan(1);
      expect(bandHigh).toBeLessThan(7);
      // Over the neck, between the knuckle's socket and the seam, the top skin is all B's: nothing of the top is cut away there.
      const reach = plan.seam! - 0.5;
      const from = plan.u - reach;
      const to = plan.u - plan.ring - 0.5;
      const top = kernel.Manifold.cube([to - from, 0.6, 2]).translate([from, 7.4, -plan.v - 1]);
      created.push(top);
      expect(gapIn(kernel, bar, result.links, top, created)).toBeLessThan(0.01);
    } finally {
      dispose(created);
    }
  });

  it("gives a ball joint a shell as wide as the body, still turning every way", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([90, 10, 16], true).translate([0, 5, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "ball", joints: 1, clearance: 0.4, roundSeam: true }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const created: Solid[] = [bar, ...result.links];
    try {
      const [ball] = result.balls;
      expect(ball.seam).toBeGreaterThan(ball.socket);
      expect(result.links).toHaveLength(2);
      expect(result.links[0].minGap(result.links[1], 2)).toBeGreaterThan(0.35);
      const within = (ball.swing * 180) / Math.PI - 3;
      for (const rotation of [[0, within, 0], [0, -within, 0], [0, 0, within], [0, 0, -within], [within, 0, 0]] as [number, number, number][]) {
        const turned = result.links[1].translate([-ball.centre, -ball.w, ball.v]).rotate(rotation).translate([ball.centre, ball.w, -ball.v]);
        created.push(turned);
        expect(turned.minGap(result.links[0], 1)).toBeGreaterThan(0.02);
      }
    } finally {
      dispose(created);
    }
  });

  it("reads the option and leaves it off by default", () => {
    expect(normalizeFlexiOptions({ bend: "side", roundSeam: true }).roundSeam).toBe(true);
    expect(normalizeFlexiOptions({ bend: "side", roundSeam: "true" }).roundSeam).toBe(true);
    expect(normalizeFlexiOptions({ bend: "side" }).roundSeam).toBeUndefined();
  });
});
