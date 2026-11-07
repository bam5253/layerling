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

describe("flexi joints swinging further one way than the other (real Manifold kernel)", () => {
  it("opens a knuckle's V and a pin's V by their own swing to the left and to the right", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([80, 8, 16], true).translate([0, 4, 0]);
    const created: Solid[] = [bar];
    try {
      for (const [bend, left, right] of [["side", 40, 10], ["pin", 80, 20]] as const) {
        const options = normalizeFlexiOptions({ bend, joints: 1, clearance: 0.4, swing: left, swingOther: right });
        expect(options.swingOther).toBe(right);
        const result = articulateSolid(kernel, bar, options);
        if ("error" in result) throw new Error(JSON.stringify(result.error));
        created.push(...result.links);
        const [joint] = result.joints;
        const plan = joint.plan as { u: number; v: number; swing: number; spread?: [number, number] };
        // Each way as asked, or as far as the neck allows (a knuckle's narrow neck may allow less).
        expect(plan.spread?.[0]).toBeCloseTo(Math.min((left * Math.PI) / 180, plan.swing), 6);
        expect(plan.spread?.[1]).toBeCloseTo((right * Math.PI) / 180, 6);
        expect(plan.spread![0]).toBeGreaterThan(plan.spread![1] + 0.2);
        expect(result.links[0].minGap(result.links[1], 2)).toBeGreaterThan(0.39);
        // Along x the side (v, the left looking along x) is -z; turning about y by a positive angle swings +x towards -z.
        const turn = (degrees: number) => result.links[1].translate([-plan.u, 0, plan.v]).rotate([0, degrees, 0]).translate([plan.u, 0, -plan.v]);
        const towardsLeft = turn((plan.spread![0] * 180) / Math.PI - 4);
        const towardsRight = turn(-right - 15);
        created.push(towardsLeft, towardsRight);
        expect(towardsLeft.minGap(result.links[0], 1)).toBeGreaterThan(0.05);
        expect(towardsRight.minGap(result.links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("lets a body swing one way only with 0 the other way", async () => {
    const options = normalizeFlexiOptions({ bend: "side", swing: 0, swingOther: 30 });
    expect(options.swing).toBe(0);
    expect(options.swingOther).toBe(30);
    // Both 0 would not move at all: one way gets the least swing.
    expect(normalizeFlexiOptions({ bend: "pin", swing: 0, swingOther: 0 }).swing).toBe(5);
    // Chains and rings turn alike every way: no second swing.
    expect(normalizeFlexiOptions({ bend: "chain", swing: 20, swingOther: 5 }).swingOther).toBeUndefined();
  });

  it("folds flat: the hinge on the top lets a band fold up onto the one before it, not down", async () => {
    const kernel = await runtime();
    // 80 long along x, 6 high, 24 deep.
    const bar = kernel.Manifold.cube([80, 6, 24], true).translate([0, 3, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "fold", foldFlat: true, joints: 1, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const created: Solid[] = [bar, ...result.links];
    try {
      const [fold] = result.folds;
      expect(fold.flat).toBe(true);
      expect(fold.w).toBeCloseTo(6, 6);
      expect(result.links).toHaveLength(2);
      result.links.forEach((link) => {
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      // As for any folding hinge, measured across the cones' 45 degree faces.
      expect(result.links[0].minGap(result.links[1], 2)).toBeGreaterThan(0.25);
      // The knuckles stand out of the top.
      expect(Math.max(...result.links.map((link) => link.boundingBox().max[1]))).toBeGreaterThan(6.5);
      // About the hinge's axis (along z at the cut, on the top): a positive turn about z lifts +x.
      const fold3 = (degrees: number) => result.links[1].translate([-fold.u, -fold.w, 0]).rotate([0, 0, degrees]).translate([fold.u, fold.w, 0]);
      for (const degrees of [45, 90, 135, 170]) {
        const folded = fold3(degrees);
        created.push(folded);
        expect(folded.minGap(result.links[0], 1)).toBeGreaterThan(0.05);
      }
      const down = fold3(-15);
      created.push(down);
      expect(down.minGap(result.links[0], 1)).toBe(0);
      // Pulled apart, the hinge holds.
      const pulled = result.links[1].translate([3, 0, 0]);
      created.push(pulled);
      expect(pulled.minGap(result.links[0], 1)).toBe(0);
    } finally {
      dispose(created);
    }
  });
});

describe("flexi joints that hold their pose (real Manifold kernel)", () => {
  it("narrows only the pivot's clearance, so the links still turn and keep apart elsewhere", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([80, 8, 16], true).translate([0, 4, 0]);
    const created: Solid[] = [bar];
    try {
      for (const bend of ["side", "pin"] as const) {
        const loose = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend, joints: 1, clearance: 0.4 }));
        const stiff = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend, joints: 1, clearance: 0.4, holdPose: true }));
        if ("error" in loose || "error" in stiff) throw new Error("no links");
        created.push(...loose.links, ...stiff.links);
        const plan = stiff.joints[0].plan as { u: number; v: number; swing: number; pivot?: number };
        expect(plan.pivot).toBeCloseTo(0.2, 6);
        const looseGap = loose.links[0].minGap(loose.links[1], 2);
        const stiffGap = stiff.links[0].minGap(stiff.links[1], 2);
        // The narrowest gap is now at the pivot, about half the clearance (a knuckle's measured across its 45 degree cones).
        expect(stiffGap).toBeLessThan(looseGap - 0.1);
        expect(stiffGap).toBeGreaterThan(0.13);
        const turned = stiff.links[1].translate([-plan.u, 0, plan.v]).rotate([0, ((plan.swing * 180) / Math.PI) * 0.8, 0]).translate([plan.u, 0, -plan.v]);
        created.push(turned);
        expect(turned.minGap(stiff.links[0], 1)).toBeGreaterThan(0.05);
      }
    } finally {
      dispose(created);
    }
  });
});

describe("living hinges (real Manifold kernel)", () => {
  it("cuts V grooves down to a thin web in a body too narrow for knuckles, leaving it one piece that folds up", async () => {
    const kernel = await runtime();
    // 60 long, 4 high, only 8 deep: too narrow for a knuckle hinge.
    const bar = kernel.Manifold.cube([60, 4, 8], true).translate([0, 2, 0]);
    const created: Solid[] = [bar];
    try {
      expect(articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "fold", joints: 2, clearance: 0.4 }))).toMatchObject({ error: { code: "foldTooThin" } });
      const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "fold", foldStyle: "living", joints: 2, clearance: 0.4, swing: 90 }));
      if ("error" in result) throw new Error(JSON.stringify(result.error));
      created.push(...result.links);
      expect(result.folds).toHaveLength(2);
      expect(result.links).toHaveLength(1);
      const [body] = result.links;
      expect(body.decompose()).toHaveLength(1);
      result.folds.forEach((fold) => {
        expect(fold.living).toBe(true);
        // At the groove only the web is left: nothing of the body above 0.6 mm in a thin slice there.
        const slice = kernel.Manifold.cube([0.4, 10, 20], true).translate([fold.u, 5 + 0.7, 0]);
        const left = body.intersect(slice);
        const web = kernel.Manifold.cube([0.4, 0.5, 20], true).translate([fold.u, 0.25, 0]);
        const kept = body.intersect(web);
        created.push(slice, left, web, kept);
        expect(left.volume()).toBeLessThan(1e-6);
        expect(kept.volume()).toBeGreaterThan(0.4 * 0.5 * 8 * 0.9);
      });
    } finally {
      dispose(created);
    }
  });
});
