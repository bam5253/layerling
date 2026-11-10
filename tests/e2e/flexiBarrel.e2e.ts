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

describe("flexi hidden barrel joints (a barrel in a closed pocket, real Manifold kernel)", () => {
  it("folds up and down about a barrel that cannot be seen from above or the sides, nor pulled out", async () => {
    const kernel = await runtime();
    // 90 long along x, 8 high, 16 deep (v), standing on the plate.
    const bar = kernel.Manifold.cube([90, 8, 16], true).translate([0, 4, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "barrel", joints: 1, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, barrels } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(barrels).toHaveLength(1);
      expect(links).toHaveLength(2);
      links.forEach((link) => {
        expect(link.status()).toBe("NoError");
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      expect(links[0].minGap(links[1], 2)).toBeGreaterThan(0.35);
      const [plan] = barrels;
      expect(plan.barrel).toBeGreaterThanOrEqual(1);
      // The barrel tapers at 45 degrees all the way to its ends: nothing of its underside overhangs flat beside the fin.
      expect(plan.length - plan.flat).toBeCloseTo(plan.barrel - plan.end, 6);
      // The pocket's pointed roof and a skin over it fit under the top, the floor under it over the plate.
      expect(plan.w + (plan.barrel + 0.4 * Math.SQRT2) * Math.SQRT2).toBeLessThanOrEqual(8 - 1 + 1e-6);
      expect(plan.w - plan.barrel).toBeGreaterThanOrEqual(1);
      // Only the seam shows on the top (a line as wide as the clearance, a little more where it cuts the top at a slant) and on the sides.
      const top = kernel.Manifold.cube([40, 0.6, 16]).translate([plan.u - 20, 7.4, -8]);
      const sides = [-8, 7.4].map((z) => kernel.Manifold.cube([40, 8, 0.6]).translate([plan.u - 20, 0, z]));
      created.push(top, ...sides);
      // The seam, round about the axis, cuts the top at a slant: as wide there as its two circles lie apart at the top.
      const above = 8 - plan.w;
      const atTop = Math.sqrt((plan.seam + 0.4) ** 2 - above ** 2) - Math.sqrt(plan.seam ** 2 - above ** 2);
      expect(atTop).toBeLessThan(1);
      expect(gapIn(kernel, bar, links, top, created)).toBeLessThan(16 * 0.6 * (atTop + 0.05));
      for (const side of sides) expect(gapIn(kernel, bar, links, side, created)).toBeLessThan(0.6 * 0.4 * 2 * Math.PI * plan.seam * 0.5 * 1.6);
      // Folded about the axis (in the scene along z at x = u, y = w), up and down as far as the swing less a little.
      const degrees = (plan.swing * 180) / Math.PI;
      expect(degrees).toBeGreaterThanOrEqual(15);
      for (const angle of [degrees - 3, -(degrees - 3)]) {
        const turned = links[1].translate([-plan.u, -plan.w, 0]).rotate([0, 0, angle]).translate([plan.u, plan.w, 0]);
        created.push(turned);
        expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.02);
      }
      // Pulled, pushed, lifted, pressed down or slid aside, the barrel catches in its pocket.
      for (const offset of [[2, 0, 0], [-2, 0, 0], [0, 2, 0], [0, -2, 0], [0, 0, 2], [0, 0, -2]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("puts barrels side by side across a wide body, as on a track: each in its own pocket, folding and caught", async () => {
    const kernel = await runtime();
    // 90 long along x, 8 high, 40 deep (v): a track's wide link.
    const bar = kernel.Manifold.cube([90, 8, 40], true).translate([0, 4, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "barrel", joints: 1, clearance: 0.4, barrelCount: 3 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, barrels } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(links).toHaveLength(2);
      links.forEach((link) => {
        expect(link.status()).toBe("NoError");
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      expect(links[0].minGap(links[1], 2)).toBeGreaterThan(0.35);
      const [plan] = barrels;
      expect(plan.lanes).toHaveLength(3);
      // Evenly across the body, each barrel and its pocket within its own share of the width, walls between them.
      const share = 40 / 3;
      plan.lanes.forEach((lane, index) => expect(lane).toBeCloseTo(-20 + (index + 0.5) * share, 6));
      expect(2 * (plan.length + 0.4 * Math.SQRT2) + 2 * 1.2).toBeLessThanOrEqual(share + 1e-6);
      // Three fins, each a pocket: a slab across the fins' height cuts the link before the cut into three pieces under the barrels.
      const finSlab = kernel.Manifold.cube([0.6, 0.6, 40]).translate([plan.u - 0.8, 0.2, -20]);
      const fins = links[0].intersect(finSlab);
      created.push(finSlab, fins);
      const finPieces = fins.decompose();
      created.push(...finPieces);
      expect(finPieces).toHaveLength(3);
      const degrees = (plan.swing * 180) / Math.PI;
      for (const angle of [degrees - 3, -(degrees - 3)]) {
        const turned = links[1].translate([-plan.u, -plan.w, 0]).rotate([0, 0, angle]).translate([plan.u, plan.w, 0]);
        created.push(turned);
        expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.02);
      }
      for (const offset of [[2, 0, 0], [-2, 0, 0], [0, 2, 0], [0, -2, 0], [0, 0, 2], [0, 0, -2]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("refuses a body too low for the barrel's pocket, its roof and a skin", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 4.5, 16], true).translate([0, 2.25, 0]);
    try {
      expect(articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "barrel", joints: 1, clearance: 0.4 }))).toMatchObject({ error: { code: "tooFlat", joint: 1 } });
    } finally {
      dispose([bar]);
    }
  });

  it("reads the way of bending and its swing", () => {
    const options = normalizeFlexiOptions({ bend: "barrel", swing: 90 });
    expect(options.bend).toBe("barrel");
    expect(options.swing).toBe(45);
    expect(normalizeFlexiOptions({ bend: "barrel" }).swing).toBe(30);
    expect(normalizeFlexiOptions({ bend: "barrel", barrelCount: 3.4 }).barrelCount).toBe(3);
    expect(normalizeFlexiOptions({ bend: "barrel", barrelCount: 20 }).barrelCount).toBe(8);
    expect(normalizeFlexiOptions({ bend: "barrel", barrelCount: 1 }).barrelCount).toBeUndefined();
  });
});
