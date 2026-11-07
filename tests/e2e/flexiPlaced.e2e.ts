import { describe, expect, it } from "vitest";
import Module from "manifold-3d";
import { articulateSolid, normalizeFlexiOptions, previewSolid } from "@/lib/flexiJoints";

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

  it("refuses links that would fall apart where a cut crosses a second part of the body, and the preview warns of it", async () => {
    const kernel = await runtime();
    // A U lying on the plate: two arms along x, 30 apart in depth, joined only at their left end.
    const armA = kernel.Manifold.cube([80, 8, 14], true).translate([0, 4, 0]);
    const armB = kernel.Manifold.cube([80, 8, 14], true).translate([0, 4, 30]);
    const bridge = kernel.Manifold.cube([10, 8, 44], true).translate([-35, 4, 15]);
    const body = kernel.Manifold.union([armA, armB, bridge]);
    try {
      const result = articulateSolid(kernel, body, normalizeFlexiOptions({ axis: "x", cuts: [{ at: 40 }] }));
      expect(result).toMatchObject({ error: { code: "loose", joint: 2, value: 2 } });
      const preview = previewSolid(kernel, body, normalizeFlexiOptions({ axis: "x", cuts: [{ at: 40 }] }));
      expect(preview.joints).toHaveLength(1);
      expect(preview.joints[0].problem).toBeNull();
      expect(preview.joints[0].warning).not.toBeNull();
    } finally {
      dispose([armA, armB, bridge, body]);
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
        expect(joint.height).toBeCloseTo(8, 6);
        expect(joint.width).toBeCloseTo(16, 6);
        expect(joint.radius).toBeGreaterThan(0);
        // In the scene: along x from the start, halfway up the body.
        expect(joint.centre[0]).toBeCloseTo(-40 + joint.at, 6);
        expect(joint.centre[1]).toBeCloseTo(4, 6);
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
