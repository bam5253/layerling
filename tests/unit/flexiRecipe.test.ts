import { describe, expect, it } from "vitest";
import { exportLylProject, importLylProject } from "@/lib/lylProject";
import { editorHistoryEntry } from "@/lib/editorHistory";
import { collectReferencedAssetIds, withoutLinksOutside } from "@/lib/newDesignFromSelection";
import { canonicalizeShape } from "@/lib/workplaneShapes";
import { DEFAULT_SNAP_GRID, DEFAULT_WORKPLANE_WORKSPACE } from "@/lib/workplaneSettings";
import type { WorkplaneShape } from "@/types/layerling";

const mesh = (id: string, x: number): WorkplaneShape =>
  canonicalizeShape({
    id,
    name: id,
    kind: "mesh",
    color: "#d41721",
    x,
    z: 0,
    elevation: 0,
    size: 10,
    width: 10,
    depth: 10,
    height: 10,
    rotation: 0,
    importedMesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], baseWidth: 1, baseDepth: 1, baseHeight: 1, triangleCount: 1, sourceFormat: "json" },
  } as WorkplaneShape);

describe("a flexi bundle's recipe in the project file", () => {
  it("keeps the bodies the links were cut from, the settings and the bundle's place, through saving and opening", async () => {
    const source = canonicalizeShape({ id: "bar", name: "Bar", kind: "box", color: "#d41721", x: 0, z: 0, elevation: 0, size: 80, width: 80, depth: 16, height: 8, rotation: 0 } as WorkplaneShape);
    const bundle = canonicalizeShape({
      ...mesh("flexi", 0),
      groupOperation: "bundle",
      groupedShapes: [mesh("link-1", -20), mesh("link-2", 20)],
      flexiSource: {
        settings: { options: { bend: "chain", clearance: 0.35, swing: 25, cuts: [{ at: 40, bend: "pin", across: 2 }] }, joints: 1 },
        before: [source],
        anchor: { x: 0, z: 0, elevation: 0, rotation: 0, rotationX: 0, rotationZ: 0, width: 80, depth: 16, height: 8, mirrored: false },
      },
    } as WorkplaneShape);
    const exported = await exportLylProject({
      projectId: "flexi",
      projectName: "Flexi",
      createdAt: 1_700_000_000_000,
      modifiedAt: 1_700_000_100_000,
      shapes: [bundle],
      history: [editorHistoryEntry([source], []), editorHistoryEntry([bundle], [])],
      historyIndex: 1,
      assets: [],
      workspace: DEFAULT_WORKPLANE_WORKSPACE,
      snapGrid: DEFAULT_SNAP_GRID,
      placementElevation: 0,
    });
    const restored = await importLylProject(exported);
    expect(restored.shapes).toHaveLength(1);
    const [loaded] = restored.shapes;
    expect(loaded.groupedShapes).toHaveLength(2);
    expect(loaded.flexiSource?.settings).toEqual(bundle.flexiSource?.settings);
    expect(loaded.flexiSource?.anchor).toEqual(bundle.flexiSource?.anchor);
    expect(loaded.flexiSource?.before).toHaveLength(1);
    expect(loaded.flexiSource?.before[0]).toMatchObject({ id: "bar", kind: "box", width: 80, depth: 16, height: 8 });
  });

  it("takes what the bodies before the cut need into a new design from the selection", () => {
    const before = { ...mesh("scan", 0), importedMesh: { ...mesh("scan", 0).importedMesh!, assetId: "asset-scan" }, moldOf: { master: "gone" } } as unknown as WorkplaneShape;
    const bundle = { ...mesh("flexi", 0), groupedShapes: [mesh("link-1", -20)], flexiSource: { settings: { options: {}, joints: 1 }, before: [before], anchor: {} } } as unknown as WorkplaneShape;
    expect([...collectReferencedAssetIds([bundle])]).toEqual(["asset-scan"]);
    expect(withoutLinksOutside([bundle])[0].flexiSource?.before[0].moldOf).toBeUndefined();
  });
});
