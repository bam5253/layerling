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

describe("flexi ball joints (a ball on a neck in a socket, real Manifold kernel)", () => {
  it("joins the links with a ball that turns, bends and twists, keeps the clearance and cannot be pulled out", async () => {
    const kernel = await runtime();
    // 90 long along x, 10 high, 16 deep, standing on the plate.
    const bar = kernel.Manifold.cube([90, 10, 16], true).translate([0, 5, 0]);
    const result = articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "ball", joints: 1, clearance: 0.4 }));
    if ("error" in result) throw new Error(JSON.stringify(result.error));
    const { links, balls } = result;
    const created: Solid[] = [bar, ...links];
    try {
      expect(balls).toHaveLength(1);
      expect(links).toHaveLength(2);
      links.forEach((link) => {
        expect(link.status()).toBe("NoError");
        const pieces = link.decompose();
        created.push(...pieces);
        expect(pieces).toHaveLength(1);
        const box = link.boundingBox();
        expect(box.min[1]).toBeGreaterThanOrEqual(-1e-6);
        expect(box.max[1]).toBeLessThanOrEqual(10 + 1e-6);
      });
      expect(links[0].minGap(links[1], 2)).toBeGreaterThan(0.35);
      const [ball] = balls;
      expect(ball.ball).toBeGreaterThan(2.2);
      // The ball stands on the plate: its middle a ball's radius times the square root of two, less the foot, up.
      expect(ball.w).toBeCloseTo(ball.ball * Math.SQRT2 - ball.foot, 6);
      const swing = (ball.swing * 180) / Math.PI;
      expect(swing).toBeGreaterThanOrEqual(10);
      // About the ball's middle, in the scene (along x the side v is -z, up w is y).
      const turn = (rotation: [number, number, number]) => links[1].translate([-ball.centre, -ball.w, ball.v]).rotate(rotation).translate([ball.centre, ball.w, -ball.v]);
      const within = swing - 3;
      for (const rotation of [[0, within, 0], [0, -within, 0], [0, 0, within], [0, 0, -within], [within, 0, 0], [-within, 0, 0]] as [number, number, number][]) {
        const turned = turn(rotation);
        created.push(turned);
        expect(turned.minGap(links[0], 1)).toBeGreaterThan(0.02);
      }
      // Tilted about slanting axes too: the socket is round about the upright, the ball turned every way.
      for (const [x, z] of [[1, 1], [1, -1], [-1, 1]]) {
        const tilted = links[1].translate([-ball.centre, -ball.w, ball.v]).rotate([x * within * Math.SQRT1_2, 0, z * within * Math.SQRT1_2]).translate([ball.centre, ball.w, -ball.v]);
        created.push(tilted);
        expect(tilted.minGap(links[0], 1)).toBeGreaterThan(0.02);
      }
      // A light mesh: the socket is one solid of revolution, not many turned balls.
      links.forEach((link) => expect(link.numTri()).toBeLessThan(40000));
      // Pulled, lifted, pushed down or aside, the ball catches in its socket.
      for (const offset of [[3, 0, 0], [-3, 0, 0], [0, 3, 0], [0, -3, 0], [0, 0, 3], [0, 0, -3]] as const) {
        const moved = links[1].translate([...offset]);
        created.push(moved);
        expect(moved.minGap(links[0], 1)).toBe(0);
      }
    } finally {
      dispose(created);
    }
  });

  it("refuses a body too low for a ball and its roof", async () => {
    const kernel = await runtime();
    const bar = kernel.Manifold.cube([60, 5, 16], true).translate([0, 2.5, 0]);
    try {
      expect(articulateSolid(kernel, bar, normalizeFlexiOptions({ bend: "ball", joints: 1, clearance: 0.4 }))).toMatchObject({ error: { code: "tooFlat", joint: 1 } });
    } finally {
      dispose([bar]);
    }
  });
});
