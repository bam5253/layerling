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

describe("flexi links on a pin (eye and clevis, real Manifold kernel)", () => {
  it("cuts a flat bar into links that keep the clearance, hold together and swing as far as asked", async () => {
    const kernel = await runtime();
    // 80 long along x, 8 high, 16 deep, standing on the plate.
    const bar = kernel.Manifold.cube([80, 8, 16], true).translate([0, 4, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "pin", joints: 2, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, pins } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(pins).toHaveLength(2);
      expect(result.plans).toHaveLength(0);
      expect(result.folds).toHaveLength(0);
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
      expect(volume).toBeGreaterThan(0.8 * 80 * 8 * 16);
      pins.forEach((pin) => {
        expect(pin.eye).toBeCloseTo(5, 6);
        expect(pin.post).toBeCloseTo(2, 6);
        expect(pin.tongue).toBeCloseTo(0.22 * 8, 6);
        expect(pin.bottom).toBeCloseTo(0, 6);
        expect(pin.top).toBeCloseTo(8, 6);
        expect((pin.swing * 180) / Math.PI).toBeCloseTo(45, 6);
      });

      // The link after the first pin, turned about the pin as far as the swing either way, still clears the link before.
      const pin = pins[0];
      // Along x the joint frame's side (v) is -z.
      for (const degrees of [-44, -20, 20, 44]) {
        const turned = links[1].translate([-pin.u, 0, pin.v]).rotate([0, degrees, 0]).translate([pin.u, 0, -pin.v]);
        created.push(turned);
        expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.05);
      }
      // Turned well past the swing, the links run into each other.
      const tooFar = links[1].translate([-pin.u, 0, pin.v]).rotate([0, 120, 0]).translate([pin.u, 0, -pin.v]);
      created.push(tooFar);
      expect(tooFar.minGap(links[0], 1)).toBe(0);
    } finally {
      dispose(created);
    }
  });

  it("keeps the eye between the tongues: nothing of the clevis link in the eye's height round the window but the post", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 9, 14], true).translate([0, 4.5, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "pin", joints: 1, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const [pin] = result.pins;
    const [eyeLink, clevisLink] = result.links;
    const created: Solid[] = [bar, ...result.links];
    try {
      const middle = (pin.bottom + pin.top) / 2;
      // A thin disc at the eye's middle height, as wide as the eye: the eye link fills it but for the window, the clevis link only has the post there.
      const probe = kernel.Manifold.cylinder(0.2, pin.eye - 0.05, pin.eye - 0.05, 96).rotate([-90, 0, 0]).translate([pin.u, middle, -pin.v]);
      const eyePart = eyeLink.intersect(probe);
      const clevisPart = clevisLink.intersect(probe);
      created.push(probe, eyePart, clevisPart);
      const area = (radius: number) => Math.PI * radius * radius * 0.2;
      expect(clevisPart.volume()).toBeCloseTo(area(pin.post), 1);
      expect(eyePart.volume()).toBeCloseTo(area(pin.eye - 0.05) - area(pin.post + 0.4), 1);
      // Below the eye, the tongue of the clevis link fills the disc.
      const below = probe.translate([0, pin.bottom + pin.tongue / 2 - middle, 0]);
      const tongue = clevisLink.intersect(below);
      created.push(below, tongue);
      expect(tongue.volume()).toBeCloseTo(area(pin.eye - 0.05), 1);
    } finally {
      dispose(created);
    }
  });

  it("refuses a body too low for two tongues and an eye", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 4, 16], true).translate([0, 2, 0]);
    try {
      const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "pin", joints: 1, clearance: 0.4 }));
      expect(result).toMatchObject({ error: { code: "tooFlat", joint: 1 } });
    } finally {
      dispose([bar]);
    }
  });
});
