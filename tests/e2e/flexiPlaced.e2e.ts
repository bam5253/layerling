import { describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { articulateSolid, flexiTestClearances, flexiTestSolids, normalizeFlexiOptions, previewSolid } from "@/lib/flexiJoints";

type Solid = { delete?: () => void };

function dispose(values: Solid[]) {
  Array.from(new Set(values)).forEach((value) => value?.delete?.());
}

async function runtime() {
  const manifold = await Module();
  manifold.setup();
  return manifold;
}

describe("flexi joints placed by hand, each with its own way of bending (real Manifold kernel)", () => {
  it("makes a chain joint and a pin joint in one bar, every link one piece and clear of the others", async () => {
    const kernel = await runtime();
    // 120 long along x, 10 high, 18 deep, standing on the plate, from x = -60 to 60.
    const bar = kernel.Manifold.cube([120, 10, 18], true).translate([0, 5, 0]);
    const options = normalizeFlexiOptions({ bend: "side", clearance: 0.4, cuts: [{ at: 80, bend: "pin" }, { at: 40, bend: "chain" }] });
    // Sorted along the body, the main way of bending left out of each cut.
    expect(options.cuts).toEqual([{ at: 40, bend: "chain" }, { at: 80, bend: "pin" }]);
    const result = articulateSolid(kernel, bar, options);
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const created: Solid[] = [bar, ...result.links];
    try {
      expect(result.joints.map((joint) => joint.bend)).toEqual(["chain", "pin"]);
      expect(result.chains).toHaveLength(1);
      expect(result.pins).toHaveLength(1);
      expect(result.chains[0].u).toBeCloseTo(-20, 6);
      expect(result.pins[0].u).toBeCloseTo(20, 6);
      expect(result.links).toHaveLength(3);
      result.links.forEach((link) => {
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      for (let first = 0; first < result.links.length; first += 1) {
        for (let second = first + 1; second < result.links.length; second += 1) {
          expect(result.links[first].minGap(result.links[second], 2)).toBeGreaterThan(0.39);
        }
      }
    } finally {
      dispose(created);
    }
  });

  it("refuses a joint off the body and one too close to the one before", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([80, 8, 16], true).translate([0, 4, 0]);
    try {
      expect(articulateSolid(kernel, bar, normalizeFlexiOptions({ cuts: [{ at: 30 }, { at: 95 }] }))).toMatchObject({ error: { code: "outside", joint: 2 } });
      expect(articulateSolid(kernel, bar, normalizeFlexiOptions({ cuts: [{ at: 30 }, { at: 33 }] }))).toMatchObject({ error: { code: "tooClose", joint: 2 } });
    } finally {
      dispose([bar]);
    }
  });

  it("puts a joint in every part a cut crosses, and refuses a cut whose sides the body joins round it", async () => {
    const kernel = await runtime();
    // A U lying on the plate: two arms along x, 30 apart in depth, joined only at their left end.
    const armA = kernel.Manifold.cube([80, 8, 14], true).translate([0, 4, 0]);
    const armB = kernel.Manifold.cube([80, 8, 14], true).translate([0, 4, 30]);
    const bridge = kernel.Manifold.cube([10, 8, 44], true).translate([-35, 4, 15]);
    const body = kernel.Manifold.union([armA, armB, bridge]);
    // Closed at the right end too, it is a frame: one arm cut alone still hangs on the other.
    const closing = kernel.Manifold.cube([10, 8, 44], true).translate([35, 4, 15]);
    const frame = kernel.Manifold.union([body, closing]);
    const created: Solid[] = [armA, armB, bridge, body, closing, frame];
    try {
      const result = articulateSolid(kernel, body, normalizeFlexiOptions({ axis: "x", cuts: [{ at: 40 }] }));
      if ("error" in result) throw new Error(JSON.stringify(result.error));
      created.push(...result.links);
      expect(result.joints).toHaveLength(2);
      expect(result.links).toHaveLength(3);
      result.links.forEach((link) => {
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
      for (let first = 0; first < result.links.length; first += 1) {
        for (let second = first + 1; second < result.links.length; second += 1) {
          expect(result.links[first].minGap(result.links[second], 2)).toBeGreaterThan(0.39);
        }
      }
      const preview = previewSolid(kernel, body, normalizeFlexiOptions({ axis: "x", cuts: [{ at: 40 }] }));
      expect(preview.joints).toHaveLength(1);
      expect(preview.joints[0].parts).toHaveLength(2);
      expect(preview.joints[0].problem).toBeNull();
      expect(preview.joints[0].warning).toBeNull();
      // Along x the side is -z: the arm at z = 30 is at -30 across.
      expect(articulateSolid(kernel, frame, normalizeFlexiOptions({ axis: "x", cuts: [{ at: 40, across: -30 }] }))).toMatchObject({ error: { code: "fused", joint: 1 } });
    } finally {
      dispose(created);
    }
  });

  it("turns a cut to follow the body: across a leg standing out to the side, leaving the body it stands on whole", async () => {
    const kernel = await runtime();
    // A bar along x and a leg 12 wide standing out from its front (+z) by 40.
    const bar = kernel.Manifold.cube([100, 10, 14], true).translate([0, 5, 0]);
    const leg = kernel.Manifold.cube([12, 10, 44], true).translate([0, 5, 27]);
    const body = kernel.Manifold.union([bar, leg]);
    const created: Solid[] = [bar, leg, body];
    try {
      const options = normalizeFlexiOptions({ axis: "x", follow: true, cuts: [{ at: 50, across: -30 }] });
      const preview = previewSolid(kernel, body, options);
      expect(preview.joints[0].problem).toBeNull();
      const [part] = preview.joints[0].parts;
      // The cut faces along the leg (z), across 12 mm of it.
      expect(Math.abs(part.normal[2])).toBeCloseTo(1, 3);
      expect(part.width).toBeCloseTo(12, 3);
      const result = articulateSolid(kernel, body, options);
      if ("error" in result) throw new Error(JSON.stringify(result.error));
      created.push(...result.links);
      expect(result.links).toHaveLength(2);
      const boxes = result.links.map((link) => link.boundingBox());
      // One link is the bar with the leg's root, the other the leg's tip.
      const tip = boxes.find((box) => box.max[0] - box.min[0] < 20);
      expect(tip).toBeDefined();
      expect(tip!.min[2]).toBeGreaterThan(20);
      expect(result.links[0].minGap(result.links[1], 2)).toBeGreaterThan(0.39);
      result.links.forEach((link) => {
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
      });
    } finally {
      dispose(created);
    }
  });

  it("previews every joint on its own: where it is, whether it fits, and fewer joints when the suggested ones lie too close", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([80, 8, 16], true).translate([0, 4, 0]);
    try {
      const spread = previewSolid(kernel, bar, normalizeFlexiOptions({ bend: "pin" }));
      expect(spread.error).toBeNull();
      expect(spread.axis).toBe("x");
      expect(spread.start).toBeCloseTo(-40, 6);
      expect(spread.length).toBeCloseTo(80, 6);
      expect(spread.joints.length).toBeGreaterThan(0);
      spread.joints.forEach((joint) => {
        expect(joint.problem).toBeNull();
        expect(joint.warning).toBeNull();
        expect(joint.bend).toBe("pin");
        expect(joint.parts).toHaveLength(1);
        const [part] = joint.parts;
        expect(part.height).toBeCloseTo(8, 6);
        expect(part.width).toBeCloseTo(16, 6);
        expect(part.radius).toBeGreaterThan(0);
        // In the scene: along x from the start, halfway up the body, the cut facing along x.
        expect(part.centre[0]).toBeCloseTo(-40 + joint.at, 6);
        expect(part.centre[1]).toBeCloseTo(4, 6);
        expect(part.normal).toEqual([1, 0, 0]);
      });
      const placed = previewSolid(kernel, bar, normalizeFlexiOptions({ cuts: [{ at: 20 }, { at: 22 }, { at: 60, bend: "pin" }, { at: 79.5 }] }));
      expect(placed.joints.map((joint) => joint.at)).toEqual([20, 22, 60, 79.5]);
      expect(placed.joints.map((joint) => joint.bend)).toEqual(["side", "side", "pin", "side"]);
      expect(placed.joints[0].problem).toBeNull();
      expect(placed.joints[1].problem).not.toBeNull();
      expect(placed.joints[2].problem).toBeNull();
      expect(placed.joints[3].problem).not.toBeNull();
      const crowded = previewSolid(kernel, bar, normalizeFlexiOptions({ start: 38, end: 38 }));
      expect(crowded.fewer).toBe(true);
    } finally {
      dispose([bar]);
    }
  });
});

describe("flexi test strip (real Manifold kernel)", () => {
  it("makes one short bar per clearance beside the body, each two links on one joint", async () => {
    const kernel = await runtime();
    expect(flexiTestClearances(0.4)).toEqual([0.3, 0.4, 0.5]);
    expect(flexiTestClearances(0.1)).toEqual([0.1, 0.2]);
    const strips = flexiTestSolids(kernel, normalizeFlexiOptions({ axis: "x", bend: "pin", clearance: 0.4 }), 16, 8, { x: -40, z: 20, step: 24 });
    if ("error" in strips) throw new Error(JSON.stringify(strips.error));
    const created: Solid[] = strips.flatMap((strip) => strip.links);
    try {
      expect(strips.map((strip) => strip.clearance)).toEqual([0.3, 0.4, 0.5]);
      strips.forEach((strip, index) => {
        expect(strip.links).toHaveLength(2);
        // Side by side in depth, beside the body (z from 20), each 16 deep and 8 high on the plate.
        strip.links.forEach((link) => {
          const box = link.boundingBox();
          expect(box.min[2]).toBeGreaterThan(20 + index * 24 - 0.01);
          expect(box.max[2]).toBeLessThan(20 + index * 24 + 16.01);
          expect(box.min[1]).toBeCloseTo(0, 3);
        });
        expect(strip.links[0].minGap(strip.links[1], 2)).toBeGreaterThan(strip.clearance - 0.02);
      });
    } finally {
      dispose(created);
    }
  });
});
