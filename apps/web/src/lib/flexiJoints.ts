import type { ManifoldToplevel, Mat4 } from "manifold-3d";
import { disposeManifold, targetsToManifoldSolid } from "@/lib/editorBooleans";
import { getManifoldRuntime, type ManifoldSolid } from "@/lib/editorMeshCore";
import { numberLocale, t } from "@/lib/i18n";
import { formatLengthWithUnit } from "@/lib/measurementUnits";
import { localizedErrorDetail } from "@/lib/userErrors";
import { createLocalId } from "@/lib/localIds";
import { splitShapeFromWorldPositions } from "@/lib/modelSplit";
import { displayShapeName } from "@/lib/shapeCatalog";
import { canonicalizeShape, isNonSolidShape } from "@/lib/workplaneShapes";
import type { WorkplaneShape, WorkplaneWorkspaceSettings } from "@/types/layerling";

export type FlexiLengthWorkspace = Pick<WorkplaneWorkspaceSettings, "units" | "scale" | "accuracy"> & { inchFormat?: WorkplaneWorkspaceSettings["inchFormat"] };
const DEFAULT_FLEXI_WORKSPACE: FlexiLengthWorkspace = { units: "Metric (Default)", scale: "1:1 (millimeters)", accuracy: 1 };

/**
 * Flexi joints: a body lying flat on the plate is cut across its length into links, and every cut gets a joint printed
 * in place, so the links swing to the sides once printed (Liane's mail, 29.10.2026). One link carries a knuckle, an
 * upright column that is wider in the middle than at its ends (cones of 45 degrees, which print without support), on a
 * neck; the next one holds it in a socket round it with the clearance all round, open towards the neck, so the knuckle
 * can neither be pulled out to the side nor slide out upwards. The cut between the links is a V that opens outwards by
 * the swing angle, so the links can turn that far either way before they touch.
 *
 * Everything is worked out in the joint frame: u along the axis the body is cut across, v to the side, w up. The links
 * are meshes, made with Manifold as the split is.
 *
 * The links can instead fold up and down (Michael's mail, 01.11.2026, after HL ModTech's flexi eggs): then the axis of
 * every joint lies flat across the cut, halfway up the body, and the cut is a hinge of knuckles side by side, those of
 * the two links taking turns, with a cone on each knuckle of the one link reaching into the next knuckle of the other.
 * The cut beside the knuckles is a V seen from the side, open upwards and downwards by the fold angle.
 *
 * Or the links swing to the sides on a pin, as the legs of many printed flexi animals do: an eye and clevis. The link
 * before the cut ends in an eye, a round plate halfway up the body with a window through it; the link after the cut
 * reaches over and under the eye with two flat tongues, joined by an upright post through the window. Every part of it
 * prints without support: the tongue below lies on the plate, the eye and the tongue above bridge the clearance over the
 * part below. The cut beside the joint is the same V as for the knuckle, so the links swing wider than a knuckle lets
 * them, up to 90 degrees to either side.
 *
 * Or the links hang together like the links of a chain, as the body of many printed flexi animals does: a loop through a
 * loop. The link before the cut reaches across it with a round tongue, a ball halfway up on a neck, with a tunnel across
 * the body through it; the link after the cut reaches back beside the tongue with two arms, joined by a round crossbar
 * through the tunnel. The tongue turns about the upright inside the arms and the crossbar in the tunnel, which is widened
 * for that, so the links swing to the sides; and the tongue turns about the crossbar, so they bend up and down too. The
 * cut beside the joint is a cone about the axis on either side, and what of the joint lies outside the cones stays in a
 * ball round it, so the links turn as far as the swing in any direction, both ways at once too. The tunnel's roof is a
 * 45 degree point, the arms end behind the crossbar in a diamond, and the crossbar bridges between the arms, so it prints
 * without support.
 *
 * Or the links hang on rings, as the links of a real chain do: the bodies' ends stay a gap apart, and across it the link
 * before the cut reaches with a flat round U lying halfway up, the link after it with an upright round U standing on the
 * plate, hooked through each other with play all round. They swing, bend and twist loosely; the flat rings need support
 * when printed.
 */

/** The axis of the scene the links follow: x, or z (the depth, shown as Y). */
export type FlexiAxis = "x" | "z";

/** Which way the links move: to the sides on a knuckle or a pin, in the plate's plane; up and down, folding about the cut; or both, hanging together like a chain or on rings. */
export type FlexiBend = "side" | "fold" | "pin" | "chain" | "rings" | "ball" | "barrel";

/**
 * How many joints (left out: as many as the body's length and width suggest), the clearance and the swing to either side,
 * in mm and degrees; the knuckle's diameter at its widest (left out: the largest that fits, up to 12 mm); how far the
 * first joint lies from the body's start and the last from its end along the axis, in mm (left out: the links are as long
 * as one another). With `bend` "fold" the swing is how far the links fold up and down, and the hinge takes its size from
 * the body's height. With `bend` "pin" the size is the eye's diameter (left out: the largest that fits, up to 10 mm).
 * With `bend` "chain" the swing is how far the links turn to the sides and up and down, and the size is the tongue's
 * diameter (left out: the largest that fits, up to 9 mm). With `bend` "rings" the size is the rings' outer diameter
 * (left out: as large as the body's height and width allow).
 */
export type FlexiOptions = {
  axis?: FlexiAxis;
  bend?: FlexiBend;
  joints?: number;
  /** Joints placed by hand, in place of `joints`, `start` and `end`. */
  cuts?: FlexiCut[];
  /** Every cut turned to cross its part of the body where it is narrowest: across a curving tail, a leg off to the side. */
  follow?: boolean;
  /** Ring links' shape: round rings (the flat ones need supports), or square links standing at 45 degrees with a diamond section, which print without. */
  ringShape?: FlexiRingShape;
  /**
   * The swing the other way, in degrees, when it differs from `swing`: `swing` is then to the left (looking from the
   * body's start along the axis) or up, this to the right or down; 0 lets the links move one way only. Knuckles, pins and
   * folds only.
   */
  swingOther?: number;
  /** Folding hinges with their axis at the body's top, so the bands fold up flat onto each other (180 degrees) and not down. */
  foldFlat?: boolean;
  /**
   * Knuckles and pins: the clearance at the pivot itself (the knuckle in its socket, the eye between the tongues) half
   * as wide, so the links turn stiffly and stay where they are put, as a figure that holds its pose. The gaps elsewhere
   * keep the clearance.
   */
  holdPose?: boolean;
  /**
   * Folds: knuckle hinges (links apart), or living hinges: a V groove from the top down to a thin web across the body,
   * which stays one piece and bends there. For bodies too narrow for knuckles; print with a tough or flexible filament.
   */
  foldStyle?: "knuckle" | "living";
  /**
   * Knuckles, pins and balls: a round seam. Round the joint the cut is a circle about the pivot (a ball about the ball's
   * middle) as wide as the body there, so the gap stays a thin line however the links turn and the outline stays whole,
   * as on many printed flexi animals; one link's end is round and the other's is hollowed round it. A knuckle's neck then
   * runs halfway up inside the round end, under and over a skin, so the top and the sides stay closed.
   */
  roundSeam?: boolean;
  /**
   * Hidden barrels: how many barrels side by side across the body at every cut (1 to 8, default 1), each on its own fin
   * in its own pocket, the body's width shared out between them, as the hinges of a tank's or a bulldozer's track.
   */
  barrelCount?: number;
  clearance: number;
  swing: number;
  size?: number;
  start?: number;
  end?: number;
};

export type FlexiRingShape = "round" | "diamond";

/**
 * A joint placed by hand: how far from the body's start along the axis it lies, in mm, and its own way of bending (left
 * out: the options' bend), so one body can have links like a chain down its middle and pins at its legs. `across` (mm to
 * the side, in the body's frame) puts it only in the part of the body there, a leg say, instead of in every part the cut
 * crosses; `angle` (degrees, -90 to 90) turns the cut from straight across, instead of following the body or not.
 */
export type FlexiCut = { at: number; bend?: FlexiBend; across?: number; angle?: number };

const FLEXI_BENDS: readonly FlexiBend[] = ["side", "fold", "pin", "chain", "rings", "ball", "barrel"];

/** A way of bending as the panel or the AI names it, or null. */
export function flexiBendOf(value: unknown): FlexiBend | null {
  const bend = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (FLEXI_BENDS as readonly string[]).includes(bend) ? (bend as FlexiBend) : null;
}

export const FLEXI_DEFAULTS: FlexiOptions = { clearance: 0.4, swing: 30 };
export const MIN_FLEXI_CLEARANCE = 0.1;
export const MAX_FLEXI_CLEARANCE = 1;
export const MIN_FLEXI_SWING = 5;
export const MAX_FLEXI_SWING = 60;
/** How far folding links bend up and down at most, and by default. */
export const MAX_FLEXI_FOLD = 90;
export const DEFAULT_FLEXI_FOLD = 45;
/** The lowest body a folding hinge fits in, in mm. */
export const MIN_FOLD_HEIGHT = 3.5;
/** How far links on a pin swing to either side at most, and by default. */
export const MAX_FLEXI_PIN_SWING = 90;
export const DEFAULT_FLEXI_PIN_SWING = 45;
export const MAX_FLEXI_JOINTS = 30;
/** The knuckle's radius at its widest, in mm: smaller ones break, larger ones the automatic size does not make. */
const MIN_KNUCKLE = 2;
const AUTO_KNUCKLE = 6;
const MAX_KNUCKLE = 15;
/** The flat foot and top of the knuckle below and above its cones, in mm. */
const KNUCKLE_FOOT = 0.4;
/** The bulge of the knuckle must be at least this much to hold it in its socket, in mm. */
const MIN_BULGE = 0.6;
/** Half the neck's width at least, in mm. */
const MIN_NECK = 0.6;
/** How much of the knuckle's wall stays round it beyond the socket, in mm (and a tenth of the knuckle's radius more). */
const RING_WALL = 1.2;

function finiteNumber(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** The largest swing (or fold) a way of bending allows, in degrees. */
export function flexiMaxSwing(bend?: FlexiBend) {
  if (bend === "rings") return MAX_FLEXI_RINGS_SWING;
  if (bend === "ball") return MAX_FLEXI_BALL_SWING;
  if (bend === "barrel") return MAX_FLEXI_BARREL_SWING;
  return bend === "fold" ? MAX_FLEXI_FOLD : bend === "pin" ? MAX_FLEXI_PIN_SWING : bend === "chain" ? MAX_FLEXI_CHAIN_SWING : MAX_FLEXI_SWING;
}

/** The swing (or fold) a way of bending starts with, in degrees. */
export function flexiDefaultSwing(bend?: FlexiBend) {
  if (bend === "rings") return DEFAULT_FLEXI_RINGS_SWING;
  if (bend === "ball") return DEFAULT_FLEXI_BALL_SWING;
  if (bend === "barrel") return DEFAULT_FLEXI_BARREL_SWING;
  return bend === "fold" ? DEFAULT_FLEXI_FOLD : bend === "pin" ? DEFAULT_FLEXI_PIN_SWING : bend === "chain" ? DEFAULT_FLEXI_CHAIN_SWING : FLEXI_DEFAULTS.swing;
}

/** The options with a missing, mistyped or out-of-range value replaced by the nearest allowed one. */
export function normalizeFlexiOptions(value?: Partial<Record<keyof FlexiOptions, unknown>> | null): FlexiOptions {
  const result: FlexiOptions = { ...FLEXI_DEFAULTS };
  const axis = typeof value?.axis === "string" ? value.axis.trim().toLowerCase() : "";
  // The panel and the AI name the depth Y, as the Position card does.
  if (axis === "x") result.axis = "x";
  else if (axis === "y" || axis === "z") result.axis = "z";
  const bend = typeof value?.bend === "string" ? value.bend.trim().toLowerCase() : "";
  if (bend === "fold") {
    result.bend = "fold";
    result.swing = DEFAULT_FLEXI_FOLD;
  } else if (bend === "pin") {
    result.bend = "pin";
    result.swing = DEFAULT_FLEXI_PIN_SWING;
  } else if (bend === "chain") {
    result.bend = "chain";
    result.swing = DEFAULT_FLEXI_CHAIN_SWING;
  } else if (bend === "rings") {
    result.bend = "rings";
    result.swing = DEFAULT_FLEXI_RINGS_SWING;
  } else if (bend === "ball") {
    result.bend = "ball";
    result.swing = DEFAULT_FLEXI_BALL_SWING;
  } else if (bend === "barrel") {
    result.bend = "barrel";
    result.swing = DEFAULT_FLEXI_BARREL_SWING;
  }
  const joints = finiteNumber(value?.joints);
  if (joints !== null && joints >= 1) result.joints = clamp(Math.round(joints), 1, MAX_FLEXI_JOINTS);
  const clearance = finiteNumber(value?.clearance);
  if (clearance !== null) result.clearance = clamp(clearance, MIN_FLEXI_CLEARANCE, MAX_FLEXI_CLEARANCE);
  const swing = finiteNumber(value?.swing);
  const other = finiteNumber(value?.swingOther);
  const oneWay = other !== null && (result.bend === undefined || result.bend === "side" || result.bend === "pin" || result.bend === "fold");
  if (swing !== null) result.swing = clamp(swing, oneWay ? 0 : MIN_FLEXI_SWING, flexiMaxSwing(result.bend));
  if (oneWay) {
    result.swingOther = clamp(other, 0, flexiMaxSwing(result.bend));
    // At least one way must move.
    if (Math.max(result.swing, result.swingOther) < MIN_FLEXI_SWING) result.swing = MIN_FLEXI_SWING;
  }
  if (value?.foldFlat === true || value?.foldFlat === "true") result.foldFlat = true;
  if (value?.holdPose === true || value?.holdPose === "true") result.holdPose = true;
  if (value?.foldStyle === "living") result.foldStyle = "living";
  if (value?.roundSeam === true || value?.roundSeam === "true") result.roundSeam = true;
  const barrelCount = finiteNumber(value?.barrelCount);
  if (barrelCount !== null && Math.round(barrelCount) > 1) result.barrelCount = clamp(Math.round(barrelCount), 1, MAX_FLEXI_BARRELS);
  const size = finiteNumber(value?.size);
  if (size !== null && size > 0) {
    const range = flexiSizeRange(result.bend);
    result.size = clamp(size, range.min, range.max);
  }
  const start = finiteNumber(value?.start);
  if (start !== null && start > 0) result.start = start;
  const end = finiteNumber(value?.end);
  if (end !== null && end > 0) result.end = end;
  if (Array.isArray(value?.cuts)) {
    const cuts = (value.cuts as unknown[])
      .map((entry) => {
        const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : { at: entry };
        const at = finiteNumber(record.at);
        const own = flexiBendOf(record.bend);
        const across = finiteNumber(record.across);
        const angle = finiteNumber(record.angle);
        return at === null
          ? null
          : {
              at,
              ...(own && own !== (result.bend ?? "side") ? { bend: own } : {}),
              ...(across !== null ? { across } : {}),
              ...(angle !== null ? { angle: clamp(angle, -FOLLOW_RANGE, FOLLOW_RANGE) } : {}),
            };
      })
      .filter((cut): cut is FlexiCut => cut !== null)
      .sort((a, b) => a.at - b.at)
      .slice(0, MAX_FLEXI_JOINTS);
    if (cuts.length) result.cuts = cuts;
  }
  if (value?.follow === true || value?.follow === "true") result.follow = true;
  if (value?.ringShape === "diamond" || value?.ringShape === "round") result.ringShape = value.ringShape;
  return result;
}

/** The options one joint is made with: its own way of bending, the swing kept within what that allows, the size only for the main way. */
export function flexiCutOptions(options: FlexiOptions, bend: FlexiBend): FlexiOptions {
  // A joint is built for the larger way of two; planOne then opens each side by its own.
  if (bend === (options.bend ?? "side")) return { ...options, bend, swing: options.swingOther !== undefined ? Math.max(options.swing, options.swingOther, MIN_FLEXI_SWING) : options.swing };
  return { ...options, bend, size: undefined, swing: clamp(options.swing, MIN_FLEXI_SWING, flexiMaxSwing(bend)) };
}

/** The radial gap between two 45 degree cones that leaves `clearance` measured across their surfaces. */
function coneGap(clearance: number) {
  return clearance * Math.SQRT2;
}

function ringWall(knuckle: number) {
  return RING_WALL + 0.1 * knuckle;
}

/** The outer radius of the socket's ring round a knuckle `knuckle` wide at its widest. */
export function flexiRingRadius(knuckle: number, clearance: number) {
  return knuckle + coneGap(clearance) + ringWall(knuckle);
}

/** The largest knuckle radius whose ring fits in `halfWidth` to either side of the axis. */
export function flexiKnuckleForHalfWidth(halfWidth: number, clearance: number) {
  return (halfWidth - 0.3 - coneGap(clearance) - RING_WALL) / 1.1;
}

/** One joint as it is built. */
export type FlexiJointPlan = {
  /** Where along the axis (u) and to the side (v) the knuckle stands, and from where to where the body reaches there (w). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  /** The knuckle's radius at its widest and at its foot and top, and how high each of its cones is. */
  knuckle: number;
  foot: number;
  bulge: number;
  ring: number;
  /** Half the neck's width, how far the socket is open to either side (radians), and the swing (radians). */
  neck: number;
  opening: number;
  swing: number;
  /** Half the body's width across the cut, from v (the V opens over all of it). */
  halfWidth: number;
  /** The swing to the left and to the right (radians), when they differ; otherwise `swing` both ways. */
  spread?: [number, number];
  /** The clearance at the pivot, when it is narrower than elsewhere to hold a pose (holdPose). */
  pivot?: number;
  /** The round seam's radius about the pivot (roundSeam), and the height band the neck runs in inside it. */
  seam?: number;
  neckBand?: [number, number];
};

/** The heights of a knuckle `knuckle` wide in a body `height` high: how high each cone is, and its radius at foot and top. */
export function flexiKnuckleProfile(knuckle: number, height: number) {
  const bulge = Math.min(0.45 * knuckle, (height - 2 * KNUCKLE_FOOT) / 2);
  return { bulge, foot: knuckle - bulge };
}

/**
 * How far the socket opens round a knuckle and how wide the neck can be for the swing asked: the socket still holds the
 * knuckle where it is widest, and the neck turned as far as the swing still clears the opening where the socket is
 * narrowest, round the knuckle's foot and top. Null when no neck fits.
 */
export function flexiNeck(knuckle: number, foot: number, clearance: number, swingDegrees: number) {
  const socket = knuckle + coneGap(clearance);
  const narrowest = foot + coneGap(clearance);
  const grip = Math.max(0.5, 0.15 * knuckle);
  const opening = Math.asin(Math.min(0.95, (knuckle - grip) / socket));
  const widest = opening - Math.asin(Math.min(1, (MIN_NECK + clearance) / narrowest));
  const swing = Math.min((swingDegrees * Math.PI) / 180, widest);
  if (swing < (MIN_FLEXI_SWING * Math.PI) / 180) return null;
  const neck = Math.min(narrowest * Math.sin(opening - swing) - clearance, 0.9 * foot);
  return { opening, swing, neck: Math.max(MIN_NECK, neck) };
}

/** Where the joints lie along the axis, the body reaching from `min` to `max` there. */
export function flexiJointPositions(min: number, max: number, count: number, start?: number, end?: number) {
  const length = max - min;
  if (count === 1) {
    if (start !== undefined) return [min + start];
    if (end !== undefined) return [max - end];
    return [min + length / 2];
  }
  const first = start !== undefined ? min + start : min + length / (count + 1);
  const last = end !== undefined ? max - end : max - length / (count + 1);
  return Array.from({ length: count }, (_, index) => first + ((last - first) * index) / (count - 1));
}

/** How far the side of a joint's V lies off its apex along the axis: half the clearance off the V's ray (as jointSides). */
function flexiVShift(swing: number, clearance: number) {
  return clearance / 2 / Math.cos(swing / 2);
}

/**
 * How far apart two neighbouring joints must be, so that neither one's socket nor knuckle reaches into the other's cut,
 * and the two V cuts do not meet anywhere across the body: each opens by tan(swing / 2) over the whole width there, so
 * on a wide body V cuts that crossed left the link between them without its sides (Antigravity round 30, 7).
 * `ring` is how far round its middle a joint keeps the other link away: the socket's ring, or a pin joint's eye.
 */
export function flexiMinimumSpacing(previous: Pick<FlexiJointPlan, "v" | "ring" | "swing" | "halfWidth">, next: Pick<FlexiJointPlan, "v" | "ring" | "swing" | "halfWidth">, clearance: number) {
  const lean = Math.tan(Math.max(previous.swing, next.swing) / 2);
  const side = Math.abs(next.v - previous.v);
  // The link between them is narrowest at the body's edges: the gap there is both V sides' lean from their own apex.
  const edges = [Math.min(previous.v - previous.halfWidth, next.v - next.halfWidth), Math.max(previous.v + previous.halfWidth, next.v + next.halfWidth)];
  const vOpen = Math.max(
    ...edges.map((y) => Math.abs(y - previous.v) * Math.tan(previous.swing / 2) + Math.abs(y - next.v) * Math.tan(next.swing / 2)),
  );
  return Math.max(
    previous.ring + next.ring + 2 * clearance + 0.5,
    next.ring + 2 * clearance + 0.5 + (side + next.ring) * lean,
    previous.ring + 2 * clearance + 0.5 + (side + previous.ring) * lean,
    flexiVShift(previous.swing, clearance) + flexiVShift(next.swing, clearance) + 0.5 + vOpen,
  );
}

export type FlexiError =
  | { code: "notClosed" | "tooShort" | "kernel"; message?: string }
  | { code: "tooThin" | "tooFlat" | "tooClose" | "empty"; joint: number; value?: number }
  | { code: "foldTooThin"; joint: number; value: number; need: number }
  | { code: "foldTwoParts"; joint: number }
  | { code: "outside"; joint: number }
  | { code: "fused"; joint: number }
  | { code: "loose"; joint: number; value: number; from: number; to: number };

type Frame = { along: [number, number, number]; side: [number, number, number] };

/**
 * The joint frame, right-handed so nothing is mirrored: along the axis, to the side, and up (the scene's y). Along x the
 * side is -z, along z it is x.
 */
function frameFor(axis: FlexiAxis): Frame {
  return axis === "x" ? { along: [1, 0, 0], side: [0, 0, -1] } : { along: [0, 0, 1], side: [1, 0, 0] };
}

/** World to joint frame: the frame's axes as rows (column-major). */
function toFrame({ along, side }: Frame): Mat4 {
  return [along[0], side[0], 0, 0, along[1], side[1], 1, 0, along[2], side[2], 0, 0, 0, 0, 0, 1];
}

/** Joint frame to world: the frame's axes as columns. */
function toWorld({ along, side }: Frame): Mat4 {
  return [along[0], along[1], along[2], 0, side[0], side[1], side[2], 0, 0, 1, 0, 0, 0, 0, 0, 1];
}

/** (u, v, w) to (v, w, u): the axis up, so `slice` cuts across it. */
const ALONG_UP: Mat4 = [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1];

type Rect = { min: readonly [number, number] | number[]; max: readonly [number, number] | number[] };

/**
 * Where a joint goes in the body's cross-section at `u` (in v and w): in its largest piece, at the middle of the width
 * that piece has halfway up, and from its foot to its top there, and into how many parts the cut goes. Null where the
 * plane misses the body.
 */
function jointSite(runtime: ManifoldToplevel, alongUp: ManifoldSolid, u: number, created: { delete?: () => void }[]) {
  const section = alongUp.slice(u);
  created.push(section);
  const pieces = section.decompose();
  created.push(...pieces);
  const piece = pieces.reduce<(typeof pieces)[number] | null>((best, candidate) => (!best || candidate.area() > best.area() ? candidate : best), null);
  if (!piece || piece.area() <= 1e-6) return null;
  const bounds = piece.bounds() as Rect;
  const rect = (x0: number, y0: number, x1: number, y1: number) => runtime.CrossSection.ofPolygons([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]);
  const middle = (bounds.min[1] + bounds.max[1]) / 2;
  const band = rect(bounds.min[0] - 1, middle - 0.05, bounds.max[0] + 1, middle + 0.05);
  created.push(band);
  const across = piece.intersect(band);
  created.push(across);
  const spans = across.decompose();
  created.push(...spans);
  const widest = spans.reduce<{ from: number; to: number } | null>((best, span) => {
    const box = span.bounds() as Rect;
    return !best || box.max[0] - box.min[0] > best.to - best.from ? { from: box.min[0], to: box.max[0] } : best;
  }, null);
  if (!widest) return null;
  const v = (widest.from + widest.to) / 2;
  const post = rect(v - 0.05, bounds.min[1] - 1, v + 0.05, bounds.max[1] + 1);
  created.push(post);
  const upright = piece.intersect(post);
  created.push(upright);
  const column = upright.bounds() as Rect;
  if (!(column.max[1] > column.min[1])) return null;
  // How many separate parts the cut goes through (crumbs of a mesh left out).
  const parts = pieces.filter((candidate) => candidate.area() > 0.5).length;
  return { v, halfWidth: (widest.to - widest.from) / 2, bottom: column.min[1], top: column.max[1], parts };
}

/**
 * The joints for a body in the joint frame, sized to its cross-section at each cut and checked that the socket's ring
 * lies in the body there; or why they do not fit (joints counted from 1).
 */
function planJoints(
  runtime: ManifoldToplevel,
  body: ManifoldSolid,
  positions: readonly number[],
  options: FlexiOptions,
  low: number,
  high: number,
  far: number,
  created: { delete?: () => void }[],
  first = true,
): FlexiJointPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiJointPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    // The cut goes through two parts lying side by side (a U, a ring, a hook beside the stem): the joint would hold only
    // one of them, the other would come apart there with no joint (as planFolds).
    if (site.parts > 1) return { code: "foldTwoParts", joint: index + 1 };
    const height = site.top - site.bottom;
    const fits = flexiKnuckleForHalfWidth(site.halfWidth, options.clearance);
    let knuckle = Math.min(options.size !== undefined ? options.size / 2 : AUTO_KNUCKLE, fits);
    if (knuckle < MIN_KNUCKLE) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    let plan: FlexiJointPlan | null = null;
    let splitLink0 = false;
    while (knuckle >= MIN_KNUCKLE) {
      const { bulge, foot } = flexiKnuckleProfile(knuckle, height);
      if (bulge < MIN_BULGE) return { code: "tooFlat", joint: index + 1, value: height };
      const ring = flexiRingRadius(knuckle, options.clearance);
      // The ring round the socket must lie in the body all round, or the socket breaks open at the side.
      // Each is listed as it is made, so a failure in the next step leaves none behind.
      const disc = runtime.CrossSection.circle(ring, 48);
      created.push(disc);
      const column = disc.extrude(height - 2 * KNUCKLE_FOOT);
      created.push(column);
      const probe = column.translate([u, site.v, site.bottom + KNUCKLE_FOOT]);
      created.push(probe);
      const inside = body.intersect(probe);
      created.push(inside);
      const neck = flexiNeck(knuckle, foot, options.clearance, options.swing);
      if (inside.volume() >= 0.97 * probe.volume() && neck) {
        const candidate: FlexiJointPlan = { u, v: site.v, bottom: site.bottom, top: site.top, knuckle, foot, bulge, ring, neck: neck.neck, opening: neck.opening, swing: neck.swing, halfWidth: site.halfWidth };
        // For the first joint, verify the actual cut keeps link 0 in one piece: if the socket's clearance circle slices
        // past the start of link 0 and disconnects the neck from its side wings, try a smaller knuckle.
        if (first && index === 0) {
          const sideA = jointSideA(runtime, candidate, options.clearance, low, high, far, created);
          const link0 = body.intersect(sideA);
          created.push(link0);
          const pieces = link0.decompose();
          created.push(...pieces);
          // Only pieces this cut made count: a body in several parts along the axis has some before any joint.
          const uncut = body.trimByPlane([-1, 0, 0], -u);
          created.push(uncut);
          const before = uncut.decompose();
          created.push(...before);
          if (pieces.length > Math.max(1, before.length)) {
            splitLink0 = true;
            knuckle *= 0.85;
            continue;
          }
        }
        plan = candidate;
        break;
      }
      knuckle *= 0.85;
    }
    if (!plan) return splitLink0 ? { code: "tooShort" } : { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiMinimumSpacing(previous, plan, options.clearance)) {
      return { code: "tooClose", joint: index + 1, value: flexiMinimumSpacing(previous, plan, options.clearance) };
    }
    plans.push(plan);
  }
  return plans;
}

/** A polygon in the (u, v) plane stood up from `low` to `high`. */
function prism(runtime: ManifoldToplevel, polygon: [number, number][], low: number, high: number, created: { delete?: () => void }[]) {
  const section = runtime.CrossSection.ofPolygons([polygon]);
  created.push(section);
  const raised = section.extrude(high - low);
  created.push(raised);
  const solid = raised.translate([0, 0, low]);
  created.push(solid);
  return solid;
}

/** The knuckle's column, `grow` wider all round (the socket), from `low` to `high`; its cones where the body is at the joint. */
function knuckleColumn(runtime: ManifoldToplevel, plan: FlexiJointPlan, grow: number, low: number, high: number, created: { delete?: () => void }[]) {
  const base = plan.bottom + KNUCKLE_FOOT;
  const crown = plan.top - KNUCKLE_FOOT;
  const outline: [number, number][] = [
    [0, low],
    [plan.foot + grow, low],
    [plan.foot + grow, base],
    [plan.knuckle + grow, base + plan.bulge],
    [plan.knuckle + grow, crown - plan.bulge],
    [plan.foot + grow, crown],
    [plan.foot + grow, high],
    [0, high],
  ];
  const points = outline.filter((point, index) => index === 0 || Math.abs(point[0] - outline[index - 1][0]) > 1e-9 || Math.abs(point[1] - outline[index - 1][1]) > 1e-9);
  const segments = clamp(Math.ceil((2 * Math.PI * (plan.knuckle + grow)) / 0.5), 32, 128);
  const section = runtime.CrossSection.ofPolygons([points]);
  created.push(section);
  const turned = section.revolve(segments);
  created.push(turned);
  const solid = turned.translate([plan.u, plan.v, 0]);
  created.push(solid);
  return solid;
}

/** The V's half openings to the left (+v, or up) and the right (-v, or down), radians: half of each way's swing. */
function vEdges(swing: number, spread?: [number, number]): [number, number] {
  return spread ? [spread[0] / 2, spread[1] / 2] : [swing / 2, swing / 2];
}

/**
 * A side of a V cut as a polygon in a plane, from `apex`: the link after the cut (towards +1) has the side between the
 * rays leaving the axis by the right half opening below and the left half opening above; the link before it (-1) the
 * mirror. A straight cut is a V opened by nothing.
 */
function sectorOutline(apex: [number, number], towards: 1 | -1, left: number, right: number, far: number): [number, number][] {
  const ray = (angle: number): [number, number] => [apex[0] + far * Math.cos(angle), apex[1] + far * Math.sin(angle)];
  if (towards === 1) return [apex, ray(-Math.PI / 2 + right), ray(0), ray(Math.PI / 2 - left)];
  return [apex, ray(Math.PI / 2 + left), ray(Math.PI), ray((3 * Math.PI) / 2 - right)];
}

/** The A side of a joint (towards -u): its side of the V beyond the socket's ring, the knuckle and the neck. */
function jointSideA(runtime: ManifoldToplevel, plan: FlexiJointPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const half = Math.PI / 2 - plan.swing / 2;
  // Each side's edges lie half the clearance off the V's rays, so the apex moves along the axis.
  const shift = clearance / 2 / Math.sin(half);
  const [left, right] = vEdges(plan.swing, plan.spread);
  const sideA = prism(runtime, sectorOutline([plan.u - shift, plan.v], -1, left, right, far), low, high, created);
  const clear = track(runtime.CrossSection.circle(plan.ring + clearance, 96));
  const clearRaised = track(clear.extrude(high - low));
  const clearColumn = track(clearRaised.translate([plan.u, plan.v, low]));
  const outerA = track(sideA.subtract(clearColumn));
  const knuckle = knuckleColumn(runtime, plan, 0, low, high, created);
  const reach = plan.ring + clearance + 0.5;
  const neck = prism(runtime, [[plan.u - reach, plan.v - plan.neck], [plan.u, plan.v - plan.neck], [plan.u, plan.v + plan.neck], [plan.u - reach, plan.v + plan.neck]], low, high, created);
  return track(runtime.Manifold.union([outerA, knuckle, neck]));
}

/**
 * The two sides of a joint: what the link before it (A, towards -u) and the link after it (B) may have there. A has its
 * side of the V beyond the socket's ring, the knuckle and the neck; B its side of the V, the ring round the socket open
 * towards the neck, without the socket. The two never come nearer than the clearance, also turned by the swing.
 */
function jointSides(runtime: ManifoldToplevel, plan: FlexiJointPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  // Listed as it is made (as in foldSides), so a failure in a later step leaves none behind.
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const half = Math.PI / 2 - plan.swing / 2;
  const shift = clearance / 2 / Math.sin(half);
  const ray = (from: [number, number], angle: number, length: number): [number, number] => [from[0] + length * Math.cos(angle), from[1] + length * Math.sin(angle)];
  const sector = (apex: [number, number], middle: number, spread: number, length: number) => prism(runtime, [apex, ray(apex, middle - spread, length), ray(apex, middle, length), ray(apex, middle + spread, length)], low, high, created);
  const pivot: [number, number] = [plan.u, plan.v];
  const [left, right] = vEdges(plan.swing, plan.spread);
  const sideOf = (apex: [number, number], towards: 1 | -1) => prism(runtime, sectorOutline(apex, towards, left, right, far), low, high, created);
  if (plan.seam !== undefined) return roundSeamSides(runtime, plan, plan.seam, clearance, low, high, sideOf([plan.u - shift, plan.v], -1), sideOf([plan.u + shift, plan.v], 1), created);

  const a = jointSideA(runtime, plan, clearance, low, high, far, created);

  const sideB = sideOf([plan.u + shift, plan.v], 1);
  const disc = track(runtime.CrossSection.circle(plan.ring, 96));
  const ringRaised = track(disc.extrude(high - low));
  const ringColumn = track(ringRaised.translate([plan.u, plan.v, low]));
  const opening = sector(pivot, Math.PI, plan.opening, 2 * plan.ring + 2);
  const ring = track(ringColumn.subtract(opening));
  const socket = knuckleColumn(runtime, plan, coneGap(plan.pivot ?? clearance), low, high, created);
  const joined = track(runtime.Manifold.union([sideB, ring]));
  const b = track(joined.subtract(socket));
  return { a, b };
}

/**
 * A knuckle's two sides with a round seam (roundSeam). The link after the cut (B) has its side of the V and the whole
 * disc of the seam's radius round the pivot, with the knuckle's socket and a channel for the neck hollowed out of it; the
 * link before it (A) has its side of the V beyond the seam and the clearance, the knuckle, and the neck reaching from
 * beyond the seam to the knuckle. The disc stays in itself however B turns, so the seam stays a thin circle. The neck
 * runs in the band `neckBand` halfway up, so the channel - the neck grown by the clearance and turned as far as the links
 * swing either way - leaves a skin of B under and over it: the seam's top and sides stay closed, and the channel's roof
 * bridges over the neck as the top tongue of a pin does over its eye.
 */
function roundSeamSides(runtime: ManifoldToplevel, plan: FlexiJointPlan, seam: number, clearance: number, low: number, high: number, sideA: ManifoldSolid, sideB: ManifoldSolid, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const column = (radius: number) => {
    const circle = track(runtime.CrossSection.circle(radius, clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 48, 192)));
    return track(circle.extrude(high - low).translate([plan.u, plan.v, low]));
  };
  const [bandLow, bandHigh] = plan.neckBand ?? [low, high];
  const reach = seam + clearance + 0.5;
  const outerA = track(sideA.subtract(column(seam + clearance)));
  const knuckle = knuckleColumn(runtime, plan, 0, low, high, created);
  const neck = prism(runtime, [[plan.u - reach, plan.v - plan.neck], [plan.u, plan.v - plan.neck], [plan.u, plan.v + plan.neck], [plan.u - reach, plan.v + plan.neck]], bandLow, bandHigh, created);
  const a = track(runtime.Manifold.union([outerA, knuckle, neck]));

  // The channel: the neck grown by the clearance (and a twentieth for the chords between turns), turned about the pivot
  // as far as A turns against B: B turning to the left by the first swing turns A's neck to the right, and so on.
  const [left, right] = plan.spread ?? [plan.swing, plan.swing];
  const grow = clearance + 0.05;
  const lowW = plan.neckBand ? bandLow - clearance : low;
  const highW = plan.neckBand ? bandHigh + clearance : high;
  const slot = track(runtime.CrossSection.ofPolygons([[[-reach - 1, -plan.neck - grow], [grow, -plan.neck - grow], [grow, plan.neck + grow], [-reach - 1, plan.neck + grow]]]));
  const degreesFrom = (-left * 180) / Math.PI;
  const degreesTo = (right * 180) / Math.PI;
  const turns = Math.max(2, Math.ceil((degreesTo - degreesFrom) / 2.5));
  const slots = Array.from({ length: turns + 1 }, (_, index) => track(slot.rotate(degreesFrom + ((degreesTo - degreesFrom) * index) / turns)));
  const swept = track(runtime.CrossSection.union(slots.slice(1).map((next, index) => track(runtime.CrossSection.hull([slots[index], next])))));
  const channel = track(track(swept.extrude(highW - lowW)).translate([plan.u, plan.v, lowW]));
  const socket = knuckleColumn(runtime, plan, coneGap(plan.pivot ?? clearance), low, high, created);
  const joined = track(runtime.Manifold.union([sideB, column(seam)]));
  const b = track(track(joined.subtract(channel)).subtract(socket));
  return { a, b };
}

/**
 * How far round a joint the body reaches in its part near the cut at `u`: the farthest point of its cross-sections a
 * little either side of the cut from the upright through (v) - or, given `w`, from the point (v, w) - in mm.
 */
function bodyReach(local: ManifoldSolid, u: number, v: number, w: number | null, created: { delete?: () => void }[]) {
  const alongUp = local.transform(ALONG_UP);
  created.push(alongUp);
  let farthest = 0;
  for (const offset of [-2, -1, 0, 1, 2]) {
    const section = alongUp.slice(u + offset);
    created.push(section);
    for (const polygon of section.toPolygons()) {
      for (const point of polygon) {
        const distance = w === null ? Math.abs(point[0] - v) : Math.hypot(point[0] - v, point[1] - w);
        farthest = Math.max(farthest, distance);
      }
    }
  }
  return farthest;
}

/**
 * The round seam's radius for a joint (roundSeam): as far as the body reaches round it, through the V of its cut opened
 * by the swing (so no V is left in the body there), a little more, and at least past the joint's own ring.
 */
function seamRadius(local: ManifoldSolid, joint: FlexiAnyPlan, created: { delete?: () => void }[]) {
  if (joint.bend === "ball") {
    const plan = joint.plan;
    // A's cone round the ball's middle is open by 90 degrees less the swing from the axis.
    const reach = bodyReach(local, plan.centre, plan.v, plan.w, created);
    return Math.max(plan.socket + 0.5, reach / Math.cos(plan.swing) + 0.3);
  }
  if (joint.bend !== "side" && joint.bend !== "pin") return undefined;
  const plan = joint.plan;
  const [left, right] = plan.spread ?? [plan.swing, plan.swing];
  const reach = bodyReach(local, plan.u, plan.v, null, created);
  const least = joint.bend === "side" ? plan.ring + 1 : plan.ring + 0.5;
  return Math.max(least, reach / Math.cos(Math.max(left, right) / 2) + 0.3);
}

/** A knuckle's neck band inside a round seam: halfway up, a pin's tongue thick skin of B under and over it with the clearance; null where the body is too low, so the neck and its channel go through. */
function seamNeckBand(plan: FlexiJointPlan, clearance: number): [number, number] | undefined {
  const profile = flexiPinProfile(plan.top - plan.bottom, clearance);
  if (!profile) return undefined;
  return [plan.bottom + profile.tongue + clearance, plan.top - profile.tongue - clearance];
}

/** One folding hinge as it is built. */
export type FlexiFoldPlan = {
  /** Where along the axis (u) the hinge's axis lies and at what height (w); the knuckles' radius. */
  u: number;
  w: number;
  bottom: number;
  top: number;
  radius: number;
  /** The cone on a knuckle: its radius where it leaves the knuckle and at its tip, and how far it reaches into the next. */
  pin: number;
  tip: number;
  reach: number;
  /** Where the knuckles meet along the hinge (v), from one side of the body to the other; the knuckles before the first, between every second pair and after the last belong to the link before the cut. */
  bounds: number[];
  /** How far the links fold up and down (radians). */
  swing: number;
  /** How far up and down (radians), when they differ; otherwise `swing` both ways. */
  spread?: [number, number];
  /** The axis at the body's top, so the bands fold up flat onto each other and not down. */
  flat?: boolean;
  /** A living hinge: no knuckles, a groove down to a web `web` thick, the body one piece across it. */
  living?: boolean;
  web?: number;
};

/** The flat foot and top a folding knuckle keeps where it meets the plate and the body's top, as a share of the body's height. */
const FOLD_RADIUS = 0.55;
/** The wall round a cone's socket, and its tip at least, in mm. */
const FOLD_WALL = 0.5;
const MIN_FOLD_PIN = 0.6;
/** The cone's radius at most, in mm: grown with the height it made the knuckles so wide that a tall body found no room (Discussion #1144). */
const MAX_FOLD_PIN = 2.5;
/** How many knuckles a hinge has at most (always an odd number, so the link before the cut holds the other at both ends). */
const MAX_FOLD_KNUCKLES = 5;

/** The measures of a folding hinge in a body `height` high: the knuckles' radius, and the cone's radius, tip and reach. Null when it is too low. */
export function flexiFoldProfile(height: number, clearance: number) {
  const radius = FOLD_RADIUS * height;
  const pin = Math.min(0.6 * radius, height / 2 - FOLD_WALL - coneGap(clearance), MAX_FOLD_PIN);
  if (height < MIN_FOLD_HEIGHT || pin < MIN_FOLD_PIN) return null;
  const tip = Math.max(0.2, 0.3 * pin);
  return { radius, pin, tip, reach: pin - tip };
}

/** How wide a knuckle must be at least: room for a socket from either side and a wall between them. */
export function flexiFoldKnuckleWidth(reach: number, clearance: number) {
  return Math.max(3, 2 * (reach + coneGap(clearance)) + 1.6);
}

/** The cone's radius for which it reaches `reach` into the next knuckle (the inverse of flexiFoldProfile's tip and reach). */
function foldPinForReach(reach: number) {
  return reach >= 0.7 * (0.2 / 0.3) ? reach / 0.7 : reach + 0.2;
}

/**
 * The hinge for a body `width` wide where it goes: the profile as the height makes it when three knuckles of that size fit
 * across, otherwise with the cones made smaller until they do (Discussion #2283: a stem 18 mm wide and 8 mm high was
 * refused, though a smaller cone fits). Null when not even the smallest cone leaves room for three knuckles.
 */
export function flexiFoldFit(profile: NonNullable<ReturnType<typeof flexiFoldProfile>>, width: number, clearance: number) {
  const knuckle = (width - 1.2) / 3 - 1e-6;
  if (knuckle < flexiFoldKnuckleWidth(profile.reach, clearance) - 1e-9) {
    const reach = (knuckle - 1.6) / 2 - coneGap(clearance);
    const pin = Math.min(profile.pin, foldPinForReach(reach));
    if (knuckle < 3 || pin < MIN_FOLD_PIN - 1e-9) return null;
    const tip = Math.max(0.2, 0.3 * pin);
    return { ...profile, pin, tip, reach: pin - tip };
  }
  return profile;
}

/** How wide a body must be at least for a folding hinge: three knuckles with the smallest cone. */
export function flexiFoldMinimumWidth(clearance: number) {
  return 3 * flexiFoldKnuckleWidth(MIN_FOLD_PIN - Math.max(0.2, 0.3 * MIN_FOLD_PIN), clearance) + 1.2;
}

/** Where the knuckles of a hinge meet, the body `from` to `to` wide there: an odd number of them, as many as fit up to five. */
export function flexiFoldBounds(from: number, to: number, knuckleWidth: number) {
  const span = to - from - 1.2;
  let count = Math.min(MAX_FOLD_KNUCKLES, Math.floor(span / knuckleWidth));
  if (count % 2 === 0) count -= 1;
  if (count < 3) return null;
  const width = span / count;
  return Array.from({ length: count - 1 }, (_, index) => from + 0.6 + width * (index + 1));
}

/** How far apart two folding hinges must be, so that neither one's knuckles nor V reaches into the other's cut. */
function flexiFoldSpacing(previous: FlexiFoldPlan, next: FlexiFoldPlan, clearance: number) {
  // A hinge folding flat has a straight cut, no V.
  const lean = previous.flat || next.flat ? 0 : Math.max(previous.top - previous.bottom, next.top - next.bottom) * Math.tan(Math.max(previous.swing, next.swing) / 2);
  return previous.radius + next.radius + 2 * clearance + 0.5 + lean;
}

/**
 * The folding hinges for a body in the joint frame: each sized to the body's height at its cut, with its knuckles across
 * the width the body has there (the narrowest of where the knuckles reach to either side); or why they do not fit.
 */
/** A living hinge's web, about two layers, and half its groove's width at the web, in mm. */
const LIVING_WEB = 0.6;
const LIVING_SLOT = 0.3;

function planFolds(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiFoldPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiFoldPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    // The cut goes through two parts lying side by side (a hook beside the stem): the hinge would hold only one of them,
    // the other would come loose.
    if (site.parts > 1) return { code: "foldTwoParts", joint: index + 1 };
    const height = site.top - site.bottom;
    if (options.foldStyle === "living") {
      if (height < LIVING_WEB + 1) return { code: "tooFlat", joint: index + 1, value: height };
      const plan: FlexiFoldPlan = { u, w: site.bottom + LIVING_WEB, bottom: site.bottom, top: site.top, radius: LIVING_SLOT, pin: 0, tip: 0, reach: 0, bounds: [], swing: (options.swing * Math.PI) / 180, living: true, web: LIVING_WEB };
      const previous = plans[plans.length - 1];
      if (previous && plan.u - previous.u < flexiFoldSpacing(previous, plan, options.clearance)) return { code: "tooClose", joint: index + 1, value: flexiFoldSpacing(previous, plan, options.clearance) };
      plans.push(plan);
      continue;
    }
    // Folding flat, the axis lies on the top: the knuckles stand half out of the body, so they are a little smaller.
    const tall = flexiFoldProfile(options.foldFlat ? 0.8 * height : height, options.clearance);
    if (!tall) return { code: "tooFlat", joint: index + 1, value: height };
    let from = site.v - site.halfWidth;
    let to = site.v + site.halfWidth;
    for (const offset of [-tall.radius - options.clearance, tall.radius + options.clearance]) {
      const beside = jointSite(runtime, alongUp, u + offset, created);
      // The knuckles reach past the body's end.
      if (!beside) return { code: "tooShort" };
      from = Math.max(from, beside.v - beside.halfWidth);
      to = Math.min(to, beside.v + beside.halfWidth);
    }
    // In front of the cut the knuckles reach into one part of the body and behind it into another lying beside it (a hook
    // beside the stem): a hinge cannot cross from the one into the other.
    if (to <= from) return { code: "foldTwoParts", joint: index + 1 };
    const profile = flexiFoldFit(tall, to - from, options.clearance);
    const bounds = profile ? flexiFoldBounds(from, to, flexiFoldKnuckleWidth(profile.reach, options.clearance)) : null;
    if (!profile || !bounds) return { code: "foldTooThin", joint: index + 1, value: to - from, need: flexiFoldMinimumWidth(options.clearance) };
    const plan: FlexiFoldPlan = options.foldFlat
      ? { u, w: site.top, bottom: site.bottom, top: site.top, ...profile, bounds, swing: Math.PI, spread: [Math.PI, 0], flat: true }
      : { u, w: (site.bottom + site.top) / 2, bottom: site.bottom, top: site.top, ...profile, bounds, swing: (options.swing * Math.PI) / 180 };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiFoldSpacing(previous, plan, options.clearance)) {
      return { code: "tooClose", joint: index + 1, value: flexiFoldSpacing(previous, plan, options.clearance) };
    }
    plans.push(plan);
  }
  return plans;
}

/** (u, w, along) to (u, v, w), the third axis pointing to -v, so a section in the side view is stood up across the body. */
const SIDE_VIEW: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];

/**
 * The two sides of a folding hinge, as jointSides makes them for one that swings: the link before the cut (A) has its side
 * of the V, its knuckles and the cones on them; the link after it (B) its side of the V and its knuckles with the cones'
 * sockets. Round the other link's knuckles each keeps the clearance, also folded by the swing either way.
 */
function foldSides(runtime: ManifoldToplevel, plan: FlexiFoldPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  if (plan.living) {
    // The groove: open upwards by the fold (folding up closes it), from a slot at the web to above the body. Both sides
    // keep the web, so the body stays one piece there.
    const web = plan.w;
    const up = (plan.spread ? plan.spread[0] : plan.swing) / 2;
    const rise = high + 1 - web;
    const groove: [number, number][] = [[plan.u - plan.radius, web], [plan.u + plan.radius, web], [plan.u + plan.radius + rise * Math.tan(up), high + 1], [plan.u - plan.radius - rise * Math.tan(up), high + 1]];
    const shape = track(runtime.CrossSection.ofPolygons([groove]));
    const cut = track(track(shape.extrude(2 * far)).transform(SIDE_VIEW).translate([0, far, 0]));
    const half = (from: number, to: number) => {
      const section = track(runtime.CrossSection.ofPolygons([[[from, low - 1], [to, low - 1], [to, high + 2], [from, high + 2]]]));
      return track(track(section.extrude(2 * far)).transform(SIDE_VIEW).translate([0, far, 0]));
    };
    return { a: track(half(plan.u - far, plan.u).subtract(cut)), b: track(half(plan.u, plan.u + far).subtract(cut)) };
  }
  /** A section of the side view (u, w) stood across the body from v0 to v1. */
  const across = (polygon: [number, number][], v0: number, v1: number) => {
    const section = track(runtime.CrossSection.ofPolygons([polygon]));
    return track(track(track(section.extrude(v1 - v0)).transform(SIDE_VIEW)).translate([0, v1, 0]));
  };
  /** A round rod along v about the hinge's axis, `r0` wide at v0 and `r1` at v1. */
  const rod = (v0: number, v1: number, r0: number, r1: number) => {
    const segments = clamp(Math.ceil((2 * Math.PI * Math.max(r0, r1)) / 0.4), 32, 96);
    const [lowV, highV, lowR, highR] = v0 <= v1 ? [v0, v1, r0, r1] : [v1, v0, r1, r0];
    return track(track(track(runtime.Manifold.cylinder(highV - lowV, highR, lowR, segments)).transform(SIDE_VIEW)).translate([plan.u, highV, plan.w]));
  };
  const half = Math.PI / 2 - plan.swing / 2;
  const shift = clearance / 2 / Math.sin(half);
  const ray = (from: [number, number], angle: number): [number, number] => [from[0] + far * Math.cos(angle), from[1] + far * Math.sin(angle)];
  const [up, down] = vEdges(plan.swing, plan.spread);
  // Folding flat the cut is straight: the bands meet face to face, each half the clearance off the axis.
  const apexShift = plan.flat ? clearance / 2 : shift;
  const sideA = across(sectorOutline([plan.u - apexShift, plan.w], -1, plan.flat ? 0 : up, plan.flat ? 0 : down, far), -far, far);
  const sideB = across(sectorOutline([plan.u + apexShift, plan.w], 1, plan.flat ? 0 : up, plan.flat ? 0 : down, far), -far, far);
  const clear = rod(-far, far, plan.radius + clearance, plan.radius + clearance);
  // Folding flat the knuckles stand out of the body's top, so they are kept above it too.
  const ceiling = plan.flat ? Math.max(high, plan.w + plan.radius + 1) : high;
  const box = (v0: number, v1: number) => across([[plan.u - far, low], [plan.u + far, low], [plan.u + far, ceiling], [plan.u - far, ceiling]], v0, v1);

  const edges = [-far, ...plan.bounds, far];
  const knucklesA: ManifoldSolid[] = [];
  const knucklesB: ManifoldSolid[] = [];
  // The knuckles' round parts alone, for what stands out above the body when folding flat.
  const rodsA: ManifoldSolid[] = [];
  const rodsB: ManifoldSolid[] = [];
  const pins: ManifoldSolid[] = [];
  const sockets: ManifoldSolid[] = [];
  const gap = coneGap(clearance);
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const v0 = index === 0 ? edges[index] : edges[index] + clearance / 2;
    const v1 = index + 2 === edges.length ? edges[index + 1] : edges[index + 1] - clearance / 2;
    const ownSide = index % 2 === 0 ? sideA : sideB;
    const rodPart = rod(v0, v1, plan.radius, plan.radius);
    const knuckle = track(track(runtime.Manifold.union([ownSide, rodPart])).intersect(box(v0, v1)));
    (index % 2 === 0 ? knucklesA : knucklesB).push(knuckle);
    (index % 2 === 0 ? rodsA : rodsB).push(rodPart);
  }
  // At every meeting the A knuckle's cone crosses the gap and reaches into the B knuckle, which has its socket.
  plan.bounds.forEach((bound, index) => {
    const direction = index % 2 === 0 ? 1 : -1;
    const faceA = bound - (direction * clearance) / 2;
    const faceB = bound + (direction * clearance) / 2;
    pins.push(rod(faceA - direction * 0.05, faceB, plan.pin, plan.pin), rod(faceB, faceB + direction * plan.reach, plan.pin, plan.tip));
    sockets.push(rod(faceB - direction * 0.05, faceB + direction * (plan.reach + gap), plan.pin + gap, plan.tip));
  });
  const outerA = track(sideA.subtract(clear));
  const outerB = track(sideB.subtract(clear));
  const a = track(runtime.Manifold.union([outerA, ...knucklesA, ...pins]));
  const joinedB = track(runtime.Manifold.union([outerB, ...knucklesB]));
  const b = track(joinedB.subtract(track(runtime.Manifold.union(sockets))));
  if (!plan.flat) return { a, b };
  // What of the knuckles stands out above the body is added to each link.
  const above = track(across([[plan.u - plan.radius - 1, plan.top - 0.01], [plan.u + plan.radius + 1, plan.top - 0.01], [plan.u + plan.radius + 1, ceiling], [plan.u - plan.radius - 1, ceiling]], -far, far));
  const addA = track(track(runtime.Manifold.union([...rodsA, ...pins])).intersect(above));
  const addB = track(track(track(runtime.Manifold.union(rodsB)).subtract(track(runtime.Manifold.union(sockets)))).intersect(above));
  return { a, b, addA, addB };
}

/** One pin joint (an eye and a clevis) as it is built. */
export type FlexiPinPlan = {
  /** Where along the axis (u) and to the side (v) the pin stands, and from where to where the body reaches there (w). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  /** The eye's radius, the post's radius, and how thick each of the two tongues is. */
  eye: number;
  post: number;
  tongue: number;
  /** How far round the pin the link before the cut keeps away below and above the eye: the eye's radius and the clearance. */
  ring: number;
  /** The swing to either side (radians). */
  swing: number;
  /** Half the body's width across the cut, from v (the V opens over all of it). */
  halfWidth: number;
  /** The swing to the left and to the right (radians), when they differ; otherwise `swing` both ways. */
  spread?: [number, number];
  /** The clearance at the pivot, when it is narrower than elsewhere to hold a pose (holdPose). */
  pivot?: number;
  /** The round seam's radius about the pin (roundSeam): the eye and the tongues reach this far. */
  seam?: number;
};

/** The eye's radius when none is asked for, and the smallest and largest it may be, in mm. */
const AUTO_PIN_EYE = 5;
const MIN_PIN_EYE = 2.6;
const MAX_PIN_EYE = MAX_KNUCKLE;
/** A tongue's thickness as a share of the body's height, and at least and at most, in mm. */
const PIN_TONGUE_SHARE = 0.22;
const MIN_PIN_TONGUE = 1.2;
const MAX_PIN_TONGUE = 3;
/** The eye's height at least, the wall round its window at least, and the post's radius at least, in mm. */
const MIN_PIN_BAND = 2;
const MIN_PIN_WALL = 1.2;
const MIN_PIN_POST = 1;

/** The heights of a pin joint in a body `height` high: each tongue's thickness, and the eye's height between them. Null when it is too low. */
export function flexiPinProfile(height: number, clearance: number) {
  const tongue = clamp(PIN_TONGUE_SHARE * height, MIN_PIN_TONGUE, MAX_PIN_TONGUE);
  const band = height - 2 * tongue - 2 * clearance;
  return band >= MIN_PIN_BAND - 1e-9 ? { tongue, band } : null;
}

/** The lowest body a pin joint fits in, in mm: two thinnest tongues, the lowest eye and the clearance above and below it. */
export function flexiPinMinimumHeight(clearance: number) {
  return 2 * MIN_PIN_TONGUE + 2 * clearance + MIN_PIN_BAND;
}

/** The post's radius in an eye `eye` wide: two fifths of it, as thick as still leaves the eye a wall round its window. Null when none fits. */
export function flexiPinPost(eye: number, clearance: number) {
  const post = Math.min(0.4 * eye, eye - clearance - MIN_PIN_WALL);
  return post >= MIN_PIN_POST - 1e-9 ? post : null;
}

/** The largest eye radius whose clearance round it still lies in `halfWidth` to either side of the axis. */
export function flexiPinEyeForHalfWidth(halfWidth: number, clearance: number) {
  return halfWidth - 0.3 - clearance;
}

/**
 * The pin joints for a body in the joint frame, each sized to the body's cross-section at its cut: the tongues and the eye
 * share the body's height there, and the eye is as wide as the body leaves room for round it at every height; or why
 * they do not fit (joints counted from 1).
 */
function planPins(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiPinPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const swing = (options.swing * Math.PI) / 180;
  const plans: FlexiPinPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    const height = site.top - site.bottom;
    const profile = flexiPinProfile(height, options.clearance);
    if (!profile) return { code: "tooFlat", joint: index + 1, value: height };
    // An eye asked for smaller than holds a post is made as small as still does.
    const asked = options.size !== undefined ? Math.max(MIN_PIN_EYE, options.size / 2) : AUTO_PIN_EYE;
    let eye = Math.min(asked, MAX_PIN_EYE, flexiPinEyeForHalfWidth(site.halfWidth, options.clearance));
    let plan: FlexiPinPlan | null = null;
    while (eye >= MIN_PIN_EYE) {
      const post = flexiPinPost(eye, options.clearance);
      const ring = eye + options.clearance;
      // The eye and the tongues are cut from the body, so it must be there all round them, from its foot to its top.
      const disc = runtime.CrossSection.circle(ring, 48);
      const probe = disc.extrude(height - 0.4).translate([u, site.v, site.bottom + 0.2]);
      const inside = body.intersect(probe);
      created.push(disc, probe, inside);
      if (post !== null && inside.volume() >= 0.97 * probe.volume()) {
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, eye, post, tongue: profile.tongue, ring, swing, halfWidth: site.halfWidth };
        break;
      }
      eye *= 0.85;
    }
    if (!plan) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiMinimumSpacing(previous, plan, options.clearance)) {
      return { code: "tooClose", joint: index + 1, value: flexiMinimumSpacing(previous, plan, options.clearance) };
    }
    plans.push(plan);
  }
  return plans;
}

/**
 * The two sides of a pin joint, as jointSides makes them for a knuckle: the link before the cut (A) has its side of the V
 * beyond the clearance round the eye, and in the eye's height also the eye itself, with its window; the link after it (B)
 * has its side of the V beyond that clearance, the two tongues - its side of the V and the eye's disc, below and above
 * the eye - and the post joining them through the window. The two never come nearer than the clearance: across the V,
 * round the eye, round the post, and between the eye and the tongues.
 */
function pinSides(runtime: ManifoldToplevel, plan: FlexiPinPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const half = Math.PI / 2 - plan.swing / 2;
  const shift = clearance / 2 / Math.sin(half);
  const ray = (from: [number, number], angle: number): [number, number] => [from[0] + far * Math.cos(angle), from[1] + far * Math.sin(angle)];
  const sector = (apex: [number, number], middle: number) => prism(runtime, [apex, ray(apex, middle - half), ray(apex, middle), ray(apex, middle + half)], low, high, created);
  /** An upright round column about the pin, `radius` wide, from `from` to `to`. */
  const column = (radius: number, from: number, to: number) => {
    const circle = track(runtime.CrossSection.circle(radius, clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 32, 128)));
    return track(circle.extrude(to - from).translate([plan.u, plan.v, from]));
  };
  /** Everything from `from` to `to` in height. */
  const slab = (from: number, to: number) => prism(runtime, [[plan.u - far, plan.v - far], [plan.u + far, plan.v - far], [plan.u + far, plan.v + far], [plan.u - far, plan.v + far]], from, to, created);
  const lowerTop = plan.bottom + plan.tongue;
  const upperBottom = plan.top - plan.tongue;

  const [left, right] = vEdges(plan.swing, plan.spread);
  const sideA = prism(runtime, sectorOutline([plan.u - shift, plan.v], -1, left, right, far), low, high, created);
  const sideB = prism(runtime, sectorOutline([plan.u + shift, plan.v], 1, left, right, far), low, high, created);
  // With a round seam the eye and the tongues reach as far as the seam: the eye, between the tongues, turns in itself.
  const clear = column(plan.seam !== undefined ? plan.seam + clearance : plan.ring, low, high);
  const disc = column(plan.seam ?? plan.eye, low, high);

  const outerA = track(sideA.subtract(clear));
  const pivot = plan.pivot ?? clearance;
  const window = column(plan.post + pivot, low, high);
  const eyeBand = slab(lowerTop + pivot, upperBottom - pivot);
  const eye = track(track(track(runtime.Manifold.union([sideA, disc])).intersect(eyeBand)).subtract(window));
  const a = track(runtime.Manifold.union([outerA, eye]));

  const outerB = track(sideB.subtract(clear));
  const tongueBands = track(runtime.Manifold.union([slab(low, lowerTop), slab(upperBottom, high)]));
  const tongues = track(track(runtime.Manifold.union([sideB, disc])).intersect(tongueBands));
  const post = column(plan.post, low, high);
  const b = track(runtime.Manifold.union([outerB, tongues, post]));
  return { a, b };
}

/**
 * How many pin joints a body `length` long and `width` wide gets when none are asked for: as many as leave links long
 * enough for the spacing two eyes of the automatic size need (flexiMinimumSpacing, the body straight).
 */
export function automaticPinJoints(length: number, width: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_PIN_SWING) {
  const eye = clamp(flexiPinEyeForHalfWidth(width / 2, clearance), MIN_PIN_EYE, AUTO_PIN_EYE);
  const ring = eye + clearance;
  const spacing = 2 * ring + 2 * clearance + 0.5 + 2 * ring * Math.tan((swing * Math.PI) / 360);
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One chain-link joint (a crossbar through a tongue) as it is built. */
export type FlexiChainPlan = {
  /** Where along the axis (u) and to the side (v) the joint lies, from where to where the body reaches there, and the crossbar's height (w, flexiChainAxisHeight). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  w: number;
  /** The tongue's radius, the crossbar's radius, each arm's width, how far the arms reach behind the crossbar, and half the neck's width. */
  tongue: number;
  bar: number;
  arm: number;
  back: number;
  neck: number;
  /** The ball round the joint that holds what of the arms and the crossbar lies outside the V of the cut; and how far the link before the cut keeps away. */
  reach: number;
  ring: number;
  /** Half the body's width across the cut, from v (the V opens over all of it). */
  halfWidth: number;
  /** How far the links turn to the sides and up and down (radians). */
  swing: number;
};

/** How far chain links turn at most, and by default, in degrees: to the sides and up and down alike. */
export const MAX_FLEXI_CHAIN_SWING = 45;
export const DEFAULT_FLEXI_CHAIN_SWING = 30;
/** The tongue's radius when none is asked for, and the smallest it may be, in mm. */
const AUTO_CHAIN_TONGUE = 4.5;
const MIN_CHAIN_TONGUE = 3;
/** The crossbar's radius at least and at most, in mm. */
const MIN_CHAIN_BAR = 1;
const MAX_CHAIN_BAR = 2.5;
/** The tongue's wall above and below its tunnel, and the arm's behind the crossbar, in mm. */
const CHAIN_WALL = 1;
/** An arm's width at least and at most, in mm (two fifths of the tongue's radius between). */
const MIN_CHAIN_ARM = 1.6;
const MAX_CHAIN_ARM = 3;
/** Half the neck's width at least, in mm. */
const MIN_CHAIN_NECK = 1;

/**
 * How high above the body's foot a chain-link joint's middle lies, the tongue `tongue` wide in a body `height` high:
 * halfway up, or lower, where the tongue's ball meets the plate with its side at 45 degrees, so it stands on a flat foot
 * and prints without support.
 */
export function flexiChainAxisHeight(tongue: number, height: number) {
  return Math.min(height / 2, tongue * Math.SQRT1_2);
}

/**
 * The crossbar's radius in a tongue `tongue` wide in a body `height` high: three tenths of the tongue, as thick as still
 * leaves the tongue a wall below its tunnel and above its roof, a 45 degree point so it prints without support. Null when none fits.
 */
export function flexiChainBar(tongue: number, height: number, clearance: number) {
  const below = flexiChainAxisHeight(tongue, height);
  const above = Math.min(tongue, height - below);
  const bar = Math.min(0.3 * tongue, MAX_CHAIN_BAR, (above - CHAIN_WALL) / Math.SQRT2 - clearance, below - CHAIN_WALL - clearance);
  return bar >= MIN_CHAIN_BAR - 1e-9 ? bar : null;
}

/** The lowest body a chain-link joint fits in, in mm: the thinnest crossbar's tunnel with its pointed roof and a wall above and below. */
export function flexiChainMinimumHeight(clearance: number) {
  return 2 * ((MIN_CHAIN_BAR + clearance) * Math.SQRT2 + CHAIN_WALL);
}

/** An arm's width beside a tongue `tongue` wide. */
function chainArm(tongue: number) {
  return clamp(0.4 * tongue, MIN_CHAIN_ARM, MAX_CHAIN_ARM);
}

/** The largest tongue radius whose arms, outside the clearance round it, still lie in `halfWidth` to either side of the axis. */
export function flexiChainTongueForHalfWidth(halfWidth: number, clearance: number) {
  const room = halfWidth - 0.3 - clearance;
  const tongue = room / 1.4;
  if (0.4 * tongue < MIN_CHAIN_ARM) return room - MIN_CHAIN_ARM;
  if (0.4 * tongue > MAX_CHAIN_ARM) return room - MAX_CHAIN_ARM;
  return tongue;
}

/**
 * The rest of a chain-link joint's measures: the arms, the neck - half as wide as the tongue, and narrow enough that the
 * arms' inner corners, turned by the swing, keep the clearance from it - and the ball round the joint the arms' ends and
 * the crossbar turn in, reaching out to where the V of the cut takes over halfway up. The swing is made smaller when the
 * neck would be too thin for it; null when even the smallest swing leaves none.
 */
export function flexiChainMeasures(tongue: number, bar: number, clearance: number, swingDegrees: number) {
  const arm = chainArm(tongue);
  // Behind the crossbar an arm is a diamond round it (45 degree faces, no support), leaving half a millimetre beside it.
  const back = Math.max(bar + CHAIN_WALL, (bar + 0.5) * Math.SQRT2);
  const inner = tongue + clearance;
  const outer = inner + arm;
  const neckFor = (swing: number) => Math.min(0.5 * tongue, inner * Math.cos(swing) - back * Math.sin(swing) - clearance);
  let degrees = swingDegrees;
  while (degrees > MIN_FLEXI_SWING && neckFor((degrees * Math.PI) / 180) < MIN_CHAIN_NECK) degrees -= 1;
  const swing = (degrees * Math.PI) / 180;
  const neck = neckFor(swing);
  if (neck < MIN_CHAIN_NECK - 1e-9) return null;
  const shift = clearance / 2 / Math.sin(Math.PI / 2 - swing / 2);
  const lean = Math.tan(swing / 2);
  const reach = Math.max(Math.hypot(back, outer), Math.hypot(shift + outer * lean, outer)) + 0.2;
  return { arm, back, neck, swing, reach, ring: reach + clearance };
}

/** How far apart two chain-link joints must be: as for a knuckle in the plate's plane, and as for a fold seen from the side. */
function flexiChainSpacing(previous: FlexiChainPlan, next: FlexiChainPlan, clearance: number) {
  const lean = Math.max(previous.top - previous.bottom, next.top - next.bottom) * Math.tan(Math.max(previous.swing, next.swing) / 2);
  return Math.max(flexiMinimumSpacing(previous, next, clearance), previous.ring + next.ring + 2 * clearance + 0.5 + lean);
}

/**
 * The chain-link joints for a body in the joint frame, each sized to the body's cross-section at its cut: the tongue as
 * wide as the body leaves room for its arms round it, from the body's foot to its top; or why they do not fit.
 */
function planChains(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiChainPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiChainPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    const height = site.top - site.bottom;
    if (height < flexiChainMinimumHeight(options.clearance) - 1e-9) return { code: "tooFlat", joint: index + 1, value: height };
    const asked = options.size !== undefined ? Math.max(MIN_CHAIN_TONGUE, options.size / 2) : AUTO_CHAIN_TONGUE;
    let tongue = Math.min(asked, MAX_KNUCKLE, flexiChainTongueForHalfWidth(site.halfWidth, options.clearance));
    let plan: FlexiChainPlan | null = null;
    while (tongue >= MIN_CHAIN_TONGUE) {
      const bar = flexiChainBar(tongue, height, options.clearance);
      const measures = bar === null ? null : flexiChainMeasures(tongue, bar, options.clearance, options.swing);
      // The tongue and the arms are cut from the body, so it must be there all round them, from its foot to its top.
      const outer = tongue + options.clearance + chainArm(tongue);
      const disc = runtime.CrossSection.circle(outer, 48);
      const probe = disc.extrude(height - 0.4).translate([u, site.v, site.bottom + 0.2]);
      const inside = body.intersect(probe);
      created.push(disc, probe, inside);
      if (bar !== null && measures && inside.volume() >= 0.97 * probe.volume()) {
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, w: site.bottom + flexiChainAxisHeight(tongue, height), tongue, bar, ...measures, halfWidth: site.halfWidth };
        break;
      }
      tongue *= 0.85;
    }
    if (!plan) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiChainSpacing(previous, plan, options.clearance)) {
      return { code: "tooClose", joint: index + 1, value: flexiChainSpacing(previous, plan, options.clearance) };
    }
    plans.push(plan);
  }
  return plans;
}

/**
 * The two sides of a chain-link joint. The link before the cut (A) has its cone beyond the ball the arms turn in, an upright round tongue reaching across the cut on a neck, and through
 * the tongue a tunnel across the body for the crossbar, wide enough for it turned by the swing. The link after the cut (B)
 * has its side of the V beyond the clearance round the tongue, two arms reaching back beside the tongue, and the crossbar
 * between them through the tunnel. What of each lies outside its cone lies in a ball round the joint that the other keeps
 * clear of, so they never meet turned by up to the swing about any line across the joint.
 */
function chainSides(runtime: ManifoldToplevel, plan: FlexiChainPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const union = (parts: ManifoldSolid[]) => track(runtime.Manifold.union(parts));
  const half = Math.PI / 2 - plan.swing / 2;
  const shift = clearance / 2 / Math.sin(half);
  /** A section of the side view (u, w) stood across the body from v0 to v1. */
  const across = (polygon: [number, number][], v0: number, v1: number) => {
    const section = track(runtime.CrossSection.ofPolygons([polygon]));
    return track(track(section.extrude(v1 - v0)).transform(SIDE_VIEW).translate([0, v1, 0]));
  };
  /** An upright round column about the joint, `radius` wide. */
  const column = (radius: number) => {
    const circle = track(runtime.CrossSection.circle(radius, clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 32, 128)));
    return track(circle.extrude(high - low).translate([plan.u, plan.v, low]));
  };
  /** A round rod across the body about the crossbar's axis, `radius` wide, from v0 to v1. */
  const rod = (radius: number, v0: number, v1: number) => {
    const segments = clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 32, 128);
    return track(track(runtime.Manifold.cylinder(v1 - v0, radius, radius, segments)).transform(SIDE_VIEW).translate([plan.u, v1, plan.w]));
  };
  /** A ball round the joint, `radius` wide. */
  const sphere = (radius: number) => track(runtime.Manifold.sphere(radius, clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 32, 128)).translate([plan.u, plan.v, plan.w]));
  const inner = plan.tongue + clearance;
  const outer = inner + plan.arm;

  // Each link's side of the cut is a cone about the axis, open by the swing to the cut: turned by up to the swing about
  // any line across the joint - to the side, up or down, or both at once - the two never meet.
  const cone = (direction: 1 | -1) => {
    const solid = track(runtime.Manifold.cylinder(far, 0, far / Math.tan(plan.swing / 2), 128));
    return track(track(solid.rotate([0, direction * 90, 0])).translate([plan.u + direction * shift, plan.v, plan.w]));
  };

  // A: its V beyond the space the arms turn in, the tongue on its neck, and the tunnel through both. What of the tongue
  // and the neck lies outside the V is a ball round the joint, which stays in itself however the links turn - to the
  // sides, up and down, or both at once.
  const wedgeA = cone(-1);
  const ball = sphere(plan.tongue);
  const keptA = union([ball, wedgeA]);
  const tongue = union([ball, track(column(plan.tongue).intersect(wedgeA))]);
  const strip = prism(runtime, [[plan.u - plan.ring - 1, plan.v - plan.neck], [plan.u, plan.v - plan.neck], [plan.u, plan.v + plan.neck], [plan.u - plan.ring - 1, plan.v + plan.neck]], low, high, created);
  const neck = track(strip.intersect(keptA));
  const clearA = sphere(plan.reach + clearance);
  const outerA = track(wedgeA.subtract(clearA));
  // The tunnel: a round hole with a pointed roof, turned about the upright through the joint as far as the swing either way.
  const radius = plan.bar + clearance;
  const steps = Math.max(8, Math.ceil(radius * 8));
  const drop: [number, number][] = [[0, radius * Math.SQRT2]];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (3 * Math.PI) / 4 + (step * (3 * Math.PI)) / 2 / steps;
    drop.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
  }
  const length = outer + 1;
  const bore = across(drop, -length, length);
  const degrees = (plan.swing * 180) / Math.PI;
  const turns = Math.max(2, Math.ceil((2 * degrees) / 5));
  const bores = Array.from({ length: turns + 1 }, (_, index) => track(bore.rotate([0, 0, -degrees + (2 * degrees * index) / turns])));
  const pieces = bores.slice(1).map((next, index) => track(runtime.Manifold.hull([bores[index], next])));
  // A little twist about the body's axis: the crossbar tilts in the tunnel, so it is widened for that too. The tongue's
  // ball and the arms beside it stay as far apart however they turn about the axis, and the cut is a cone about it.
  pieces.push(track(runtime.Manifold.hull([track(bore.rotate([-CHAIN_TWIST, 0, 0])), bore, track(bore.rotate([CHAIN_TWIST, 0, 0]))])));
  const tunnel = track(union(pieces).translate([plan.u, plan.v, plan.w]));
  const a = track(union([outerA, tongue, neck]).subtract(tunnel));

  // B: its V beyond the clearance round the tongue, the arms beside the tongue and the crossbar between them.
  const clearB = union([column(inner), rod(inner, plan.v - inner, plan.v + inner)]);
  const wedgeB = cone(1);
  const outerB = track(wedgeB.subtract(clearB));
  const armPolygon = (from: number, to: number): [number, number][] => [[plan.u - plan.back, from], [plan.u + far, from], [plan.u + far, to], [plan.u - plan.back, to]];
  const armBlocks = union([prism(runtime, armPolygon(plan.v - outer, plan.v - inner), low, high, created), prism(runtime, armPolygon(plan.v + inner, plan.v + outer), low, high, created)]);
  // What of the arms lies outside the V stays in the ball the other link keeps clear of, also when the links turn to the
  // side and up or down at once; behind the crossbar that is only a diamond round it.
  const keptBall = union([wedgeB, sphere(plan.reach)]);
  const diamond: [number, number][] = [[plan.u + plan.back, plan.w], [plan.u, plan.w + plan.back], [plan.u - plan.back, plan.w], [plan.u, plan.w - plan.back]];
  const ahead = prism(runtime, [[plan.u, plan.v - far], [plan.u + far, plan.v - far], [plan.u + far, plan.v + far], [plan.u, plan.v + far]], low, high, created);
  const keptBack = union([ahead, across(diamond, plan.v - outer - 1, plan.v + outer + 1)]);
  const arms = track(track(armBlocks.intersect(keptBall)).intersect(keptBack));
  const bar = rod(plan.bar, plan.v - outer, plan.v + outer);
  const b = union([outerB, arms, bar]);
  return { a, b };
}

/** How far links like a chain twist about the body's axis either way, in degrees: a little, so a body hangs naturally. */
export const CHAIN_TWIST = 8;

/**
 * How many chain-link joints a body `length` long and `width` wide gets when none are asked for: as many as leave links
 * long enough for the spacing two joints of the automatic size need, in a body about as high as the tongue is wide.
 */
export function automaticChainJoints(length: number, width: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_CHAIN_SWING) {
  const tongue = clamp(flexiChainTongueForHalfWidth(width / 2, clearance), MIN_CHAIN_TONGUE, AUTO_CHAIN_TONGUE);
  const height = 2 * tongue;
  const bar = flexiChainBar(tongue, height, clearance) ?? MIN_CHAIN_BAR;
  const measures = flexiChainMeasures(tongue, bar, clearance, swing);
  const ring = measures?.ring ?? tongue + 4;
  const lean = Math.tan((swing * Math.PI) / 360);
  const spacing = 2 * ring + 2 * clearance + 0.5 + Math.max(2 * ring, height) * lean;
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One pair of ring links as it is built. */
export type FlexiRingPlan = {
  /** Where along the axis (u) and to the side (v) the cut lies, from where to where the body reaches there, and the rings' middle height (w). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  w: number;
  /** The rings' outer diameter, the tube's radius, and the radius of the tube's middle line round the bend. */
  size: number;
  tube: number;
  radius: number;
  /** How far apart the two bodies' ends are on the axis, and how far a ring's legs reach into its body beyond the cut's cone. */
  gap: number;
  embed: number;
  /** How far the bodies turn before they meet (radians). */
  swing: number;
  /** Round rings, or square links at 45 degrees (then `radius` is how far each leg lies from the rings' middle line). */
  shape: FlexiRingShape;
};

/** How far ring links turn at most, and by default, in degrees. */
export const MAX_FLEXI_RINGS_SWING = 45;
export const DEFAULT_FLEXI_RINGS_SWING = 30;
/** The rings' outer diameter at least, in mm, and the tube's thickness as a share of it, at least and at most in mm. */
const MIN_RING_SIZE = 8;
const RING_TUBE_SHARE = 1 / 8;
const MIN_RING_TUBE = 1;
const MAX_RING_TUBE = 4;

/**
 * The measures of a pair of rings `size` across: the tube's radius (an eighth of the size), the radius of its middle
 * line, and how far apart the bodies' ends stay. The rings' bends lie a radius apart, each reaching to the middle of the
 * other, so they hang loosely, with as much play as the tube is thick; the bodies' ends keep the clearance from the
 * other ring's tip. Null when the rings would be too small.
 */
export function flexiRingMeasures(size: number, clearance: number, swingDegrees: number) {
  if (size < MIN_RING_SIZE - 1e-9) return null;
  const tube = clamp(size * RING_TUBE_SHARE, MIN_RING_TUBE, MAX_RING_TUBE);
  const radius = size / 2 - tube;
  const gap = radius + 2 * tube + 2 * clearance;
  const swing = (clamp(swingDegrees, MIN_FLEXI_SWING, MAX_FLEXI_RINGS_SWING) * Math.PI) / 180;
  // The legs reach past where the cut's cone leaves the body's end at their distance from the axis, and two tubes further.
  const embed = (radius + tube) * Math.tan(swing / 2) + 2 * tube;
  return { tube, radius, gap, embed, swing };
}

/**
 * The measures of a pair of square links `size` across standing at 45 degrees, for printing without supports: the
 * diamond tube's half width (a seventh of the size), how far each leg lies from the links' middle line, and how far
 * apart the bodies' ends stay, so the two links hang with a tube's thickness of play. Null when they would be too small
 * to clear each other.
 */
export function flexiDiamondRingMeasures(size: number, clearance: number, swingDegrees: number) {
  if (size < MIN_RING_SIZE - 1e-9) return null;
  const tube = clamp(size / 7, 1.2, MAX_RING_TUBE);
  const radius = (size - 2 * tube) / Math.SQRT2;
  // A link's corner passes through the other link a leg's distance from each of its legs.
  if (radius - Math.SQRT2 * tube < clearance + 0.3) return null;
  const gap = 5 * tube + 4 * clearance + 0.4;
  const swing = (clamp(swingDegrees, MIN_FLEXI_SWING, MAX_FLEXI_RINGS_SWING) * Math.PI) / 180;
  const embed = radius * Math.tan(swing / 2) + 2 * tube + 0.5;
  return { tube, radius, gap, embed, swing };
}

/** How far apart two pairs of rings must be: each one's gap and the legs of both reaching into the link between them. */
function flexiRingSpacing(previous: FlexiRingPlan, next: FlexiRingPlan) {
  return previous.gap / 2 + next.gap / 2 + previous.embed + next.embed + 1;
}

/**
 * The ring pairs for a body in the joint frame: the rings as large as the body's height and its width at the cut allow
 * (or as asked), checked that the legs of both reach into the body; or why they do not fit.
 */
function planRings(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiRingPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiRingPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    const height = site.top - site.bottom;
    if (height < MIN_RING_SIZE) return { code: "tooFlat", joint: index + 1, value: height };
    if (2 * site.halfWidth - 0.6 < MIN_RING_SIZE) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    let size = Math.min(options.size ?? Infinity, height, 2 * site.halfWidth - 0.6);
    let plan: FlexiRingPlan | null = null;
    const shape = options.ringShape ?? "round";
    while (size >= MIN_RING_SIZE - 1e-9) {
      const measures = shape === "diamond" ? flexiDiamondRingMeasures(size, options.clearance, options.swing) : flexiRingMeasures(size, options.clearance, options.swing);
      if (!measures) break;
      // Square links stand with their lower legs on the body's floor; round ones in the middle of their size.
      const offset = measures.radius / Math.SQRT2;
      const w = shape === "diamond" ? site.bottom + measures.tube + offset : site.bottom + size / 2;
      // Where each leg goes into its body, the body must be there round it.
      const reach = measures.gap / 2 + measures.embed - measures.tube;
      const ends: [number, number, number][] = shape === "diamond"
        ? [
            [u - reach, site.v - offset, w - offset],
            [u - reach, site.v + offset, w + offset],
            [u + reach, site.v + offset, w - offset],
            [u + reach, site.v - offset, w + offset],
          ]
        : [
            [u - reach, site.v - measures.radius, w],
            [u - reach, site.v + measures.radius, w],
            [u + reach, site.v, w - measures.radius],
            [u + reach, site.v, w + measures.radius],
          ];
      const fits = ends.every((point) => {
        const probe = runtime.Manifold.sphere(measures.tube, 16).translate(point);
        const inside = body.intersect(probe);
        created.push(probe, inside);
        return inside.volume() >= 0.9 * probe.volume();
      });
      if (fits) {
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, w, size, ...measures, shape };
        break;
      }
      size *= 0.85;
    }
    if (!plan) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiRingSpacing(previous, plan)) {
      return { code: "tooClose", joint: index + 1, value: flexiRingSpacing(previous, plan) };
    }
    plans.push(plan);
  }
  return plans;
}

/**
 * The two sides of a pair of ring links: each body's side is a cone about the axis, open by the swing, its end a gap
 * away from the other's; the link before the cut (A) gets a flat round U lying halfway up the rings, its bend reaching
 * across the gap, and the link after it (B) an upright round U standing on the plate, its bend reaching back through
 * A's. Each U's legs run straight back into its own body. The rings come as solids of their own, added to the links.
 */
function ringSides(runtime: ManifoldToplevel, plan: FlexiRingPlan, clearance: number, far: number, created: { delete?: () => void }[]) {
  if (plan.shape === "diamond") return diamondRingSides(runtime, plan, clearance, far, created);
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const cone = (direction: 1 | -1) => {
    const solid = track(runtime.Manifold.cylinder(far, 0, far / Math.tan(plan.swing / 2), 128));
    return track(track(solid.rotate([0, direction * 90, 0])).translate([plan.u + (direction * plan.gap) / 2, plan.v, plan.w]));
  };
  const tubeSegments = clamp(Math.ceil((2 * Math.PI * plan.tube) / 0.4), 16, 48);
  const bendSegments = clamp(Math.ceil((2 * Math.PI * plan.radius) / 0.5), 32, 128);
  /** A half ring in the x y plane, its bend towards +x, about the origin. */
  const bend = () => {
    const circle = track(runtime.CrossSection.circle(plan.tube, tubeSegments).translate([plan.radius, 0]));
    return track(track(circle.revolve(bendSegments, 180)).rotate([0, 0, -90]));
  };
  /** A straight tube along the axis from u0 to u1 through (v, w). */
  const leg = (u0: number, u1: number, v: number, w: number) => {
    const solid = track(runtime.Manifold.cylinder(u1 - u0, plan.tube, plan.tube, tubeSegments));
    return track(track(solid.rotate([0, 90, 0])).translate([u0, v, w]));
  };
  const centreA = plan.u - plan.radius / 2;
  const centreB = plan.u + plan.radius / 2;
  const reach = plan.gap / 2 + plan.embed;

  const flat = track(bend().translate([centreA, plan.v, plan.w]));
  const ringA = track(runtime.Manifold.union([flat, leg(plan.u - reach, centreA + 0.01, plan.v - plan.radius, plan.w), leg(plan.u - reach, centreA + 0.01, plan.v + plan.radius, plan.w)]));

  const upright = track(track(track(bend().rotate([0, 0, 180])).rotate([90, 0, 0])).translate([centreB, plan.v, plan.w]));
  const ringB = track(runtime.Manifold.union([upright, leg(centreB - 0.01, plan.u + reach, plan.v, plan.w - plan.radius), leg(centreB - 0.01, plan.u + reach, plan.v, plan.w + plan.radius)]));

  return { a: cone(-1), b: cone(1), addA: ringA, addB: ringB };
}

/**
 * The two sides of a pair of square links standing at 45 degrees: the bodies' ends as for round rings; the link before
 * the cut (A) gets a U leaning one way, the link after it (B) one leaning the other way, hooked through each other. Each
 * U has its lower leg on the floor, a corner rising at 45 degrees and its upper leg bridging from the body to that
 * corner's top; the tube's section is a diamond, so no face overhangs more than 45 degrees and nothing needs support.
 */
function diamondRingSides(runtime: ManifoldToplevel, plan: FlexiRingPlan, clearance: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const cone = (direction: 1 | -1) => {
    const solid = track(runtime.Manifold.cylinder(far, 0, far / Math.tan(plan.swing / 2), 128));
    return track(track(solid.rotate([0, direction * 90, 0])).translate([plan.u + (direction * plan.gap) / 2, plan.v, plan.w]));
  };
  const t = plan.tube;
  const octahedron = (point: [number, number, number]): [number, number, number][] => [
    [point[0] - t, point[1], point[2]],
    [point[0] + t, point[1], point[2]],
    [point[0], point[1] - t, point[2]],
    [point[0], point[1] + t, point[2]],
    [point[0], point[1], point[2] - t],
    [point[0], point[1], point[2] + t],
  ];
  /** A straight tube of diamond section from one point to another, its ends pointed. */
  const segment = (from: [number, number, number], to: [number, number, number]) => track(runtime.Manifold.hull([...octahedron(from), ...octahedron(to)]));
  const offset = plan.radius / Math.SQRT2;
  const reach = plan.gap / 2 + plan.embed;
  const tipA = plan.u + plan.gap / 2 - clearance - t - 0.2;
  const tipB = plan.u - plan.gap / 2 + clearance + t + 0.2;
  const link = (end: number, tip: number, low: [number, number], high: [number, number]) =>
    track(runtime.Manifold.union([
      segment([end, low[0], low[1]], [tip, low[0], low[1]]),
      segment([tip, low[0], low[1]], [tip, high[0], high[1]]),
      segment([tip, high[0], high[1]], [end, high[0], high[1]]),
    ]));
  const ringA = link(plan.u - reach, tipA, [plan.v - offset, plan.w - offset], [plan.v + offset, plan.w + offset]);
  const ringB = link(plan.u + reach, tipB, [plan.v + offset, plan.w - offset], [plan.v - offset, plan.w + offset]);
  return { a: cone(-1), b: cone(1), addA: ringA, addB: ringB };
}

/**
 * How many ring pairs a body `length` long gets when none are asked for, the rings as large as `size` (the body's height,
 * or its width if that is less) allows.
 */
export function automaticRingJoints(length: number, size: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_RINGS_SWING) {
  const measures = flexiRingMeasures(Math.max(MIN_RING_SIZE, size), clearance, swing);
  if (!measures) return 1;
  const spacing = measures.gap + 2 * measures.embed + 1 + 2 * measures.tube;
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One ball joint as it is built. */
export type FlexiBallPlan = {
  /** Where the cut lies along the axis (u) and to the side (v), from where to where the body reaches there, and the ball's middle (along the axis and in height). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  centre: number;
  w: number;
  /** The ball's radius, the neck's, the flat foot it stands on, and the radius of the socket's shell round its middle. */
  ball: number;
  neck: number;
  foot: number;
  socket: number;
  /** How far the links turn every way, twisting too (radians): as asked, or less where the socket's mouth would let the ball out. */
  swing: number;
  /** The round seam's radius about the ball's middle (roundSeam): the socket's shell reaches this far. */
  seam?: number;
};

/** How far ball joints turn at most, and by default, in degrees. */
export const MAX_FLEXI_BALL_SWING = 35;
export const DEFAULT_FLEXI_BALL_SWING = 20;
/** The ball's radius at least and, left to the tool, at most; the foot's radius; the wall round the socket; all in mm. */
const MIN_BALL = 2.2;
const AUTO_BALL = 4.5;
const BALL_FOOT = 0.6;
const BALL_WALL = 1.2;

/**
 * The measures of a ball joint with a ball `radius` across: the neck (a third of the ball, 1 mm at least), the ball's
 * middle above the floor (it stands on a 45 degree cone with a small foot), the socket's shell, the swing the mouth
 * allows (the ball must not slip through it: half a millimetre to spare), and the room the body must have.
 */
export function flexiBallMeasures(radius: number, clearance: number, swingDegrees: number) {
  if (radius < MIN_BALL - 1e-9) return null;
  const neck = Math.max(1, 0.35 * radius);
  const grown = radius + clearance;
  const lift = radius * Math.SQRT2 - BALL_FOOT;
  const socket = radius * Math.SQRT2 + clearance + 1;
  let degrees = clamp(swingDegrees, MIN_FLEXI_SWING, MAX_FLEXI_BALL_SWING);
  const mouth = (value: number) => grown * Math.sin((value * Math.PI) / 180 + Math.asin(Math.min(1, (neck + clearance) / grown)));
  while (degrees > MIN_FLEXI_SWING && mouth(degrees) > radius - 0.5) degrees -= 1;
  if (mouth(degrees) > radius - 0.5) return null;
  const swing = (degrees * Math.PI) / 180;
  const height = lift + grown * Math.SQRT2 + 1;
  const halfWidth = Math.max(grown, radius * Math.SQRT2 * Math.sin(swing) + BALL_FOOT + clearance) + BALL_WALL;
  return { neck, foot: BALL_FOOT, lift, socket, swing, height, halfWidth };
}

/** How far apart two ball joints must be: the socket's shell behind each cut and the neck's root before it. */
function flexiBallSpacing(previous: FlexiBallPlan, next: FlexiBallPlan) {
  return Math.max(2 * previous.socket + 0.5, 2 * next.socket + 0.5) + 4.5;
}

/**
 * The ball joints for a body in the joint frame: the ball as large as the body's height and width at the cut allow (or
 * as asked by `size`, its diameter); or why it does not fit.
 */
function planBalls(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiBallPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiBallPlan[] = [];
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    const height = site.top - site.bottom;
    // The largest ball the height allows: lift + grown ball's pointed roof + a wall.
    const byHeight = (height - 1 - options.clearance * Math.SQRT2 + BALL_FOOT) / (2 * Math.SQRT2);
    let radius = Math.min(options.size !== undefined ? options.size / 2 : AUTO_BALL, byHeight);
    if (radius < MIN_BALL) return { code: "tooFlat", joint: index + 1, value: height };
    let plan: FlexiBallPlan | null = null;
    while (radius >= MIN_BALL - 1e-9) {
      const measures = flexiBallMeasures(radius, options.clearance, options.swing);
      if (measures && measures.halfWidth <= site.halfWidth + 1e-9 && measures.height <= height + 1e-9) {
        const centre = u + measures.socket;
        // The socket's shell must lie in the body round the ball's middle.
        const probe = runtime.Manifold.cylinder(2 * (radius + options.clearance + 0.5), radius + options.clearance + 0.5, radius + options.clearance + 0.5, 32).translate([centre, site.v, site.bottom + measures.lift - radius - options.clearance - 0.5]);
        const inside = body.intersect(probe);
        created.push(probe, inside);
        if (inside.volume() >= 0.97 * probe.volume()) {
          plan = { u, v: site.v, bottom: site.bottom, top: site.top, centre, w: site.bottom + measures.lift, ball: radius, neck: measures.neck, foot: measures.foot, socket: measures.socket, swing: measures.swing };
          break;
        }
      }
      radius *= 0.9;
    }
    if (!plan) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiBallSpacing(previous, plan)) return { code: "tooClose", joint: index + 1, value: flexiBallSpacing(previous, plan) };
    plans.push(plan);
  }
  return plans;
}

/**
 * The two sides of a ball joint. The link before the cut (A) ends in a cone pointing at the ball's middle, open by the
 * swing, a socket's shell and the clearance away from it, and carries a neck to the ball; the ball stands on the floor on
 * a 45 degree cone. The link after the cut (B) has the shell round the ball's middle and everything beyond the middle,
 * with the socket hollowed out: the ball grown by the clearance and turned every way by the swing, a 45 degree pointed
 * roof over it, and the mouth the neck swings in. Under the ball's middle a lip of B stays, so the ball cannot drop out,
 * and the mouth is narrower than the ball, so it cannot be pulled out.
 */
function ballSides(runtime: ManifoldToplevel, plan: FlexiBallPlan, clearance: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const centre: [number, number, number] = [plan.centre, plan.v, plan.w];
  const segments = clamp(Math.ceil((2 * Math.PI * (plan.ball + clearance)) / 0.4), 32, 96);
  /** The ball on its cone, grown by `grow`, about the origin. */
  const ballShape = (grow: number) => {
    const sphere = track(runtime.Manifold.sphere(plan.ball + grow, segments));
    const drop = plan.w - plan.bottom;
    // The cone from the foot on the floor to where it touches the ball at 45 degrees, its surface pushed out by `grow`.
    const top = -plan.ball / Math.SQRT2;
    const foot = plan.foot + grow * Math.SQRT2;
    const cone = track(runtime.Manifold.cylinder(top + drop + grow, foot, foot + top + drop + grow, segments).translate([0, 0, -drop - grow]));
    return track(track(runtime.Manifold.union([sphere, cone])).rotate([0, 0, 0]));
  };
  const swingDegrees = (plan.swing * 180) / Math.PI;
  // The socket: the grown ball turned every way by the swing. The ball is round about the upright, so that is a solid of
  // revolution: its outline in an upright plane, tilted either way in that plane (hulls of neighbouring tilts, the
  // outline being convex), turned about the upright. A twentieth of a millimetre more covers turns about slanting axes.
  const grow = clearance + 0.05;
  const drop = plan.w - plan.bottom;
  const z0 = -drop - grow;
  const z1 = -plan.ball / Math.SQRT2;
  const rb = plan.foot + grow * Math.SQRT2;
  const rt = rb + (z1 - z0);
  const outline = track(runtime.CrossSection.union([
    track(runtime.CrossSection.circle(plan.ball + grow, 96)),
    track(runtime.CrossSection.ofPolygons([[[-rb, z0], [rb, z0], [rt, z1], [-rt, z1]]])),
  ]));
  const tiltSteps = Math.max(2, Math.ceil(swingDegrees / 2.5));
  const tilts = Array.from({ length: 2 * tiltSteps + 1 }, (_, index) => track(outline.rotate(-swingDegrees + (index * swingDegrees) / tiltSteps)));
  const swept = track(runtime.CrossSection.union(tilts.slice(1).map((next, index) => track(runtime.CrossSection.hull([tilts[index], next])))));
  const halfPlane = track(runtime.CrossSection.ofPolygons([[[0, -4 * (drop + plan.ball + 2)], [4 * (plan.ball + 2), -4 * (drop + plan.ball + 2)], [4 * (plan.ball + 2), 4 * (plan.ball + 2)], [0, 4 * (plan.ball + 2)]]]));
  const profile = track(swept.intersect(halfPlane));
  const pieces: ManifoldSolid[] = [track(profile.revolve(96))];
  // A 45 degree pointed roof over the grown ball.
  const grown = plan.ball + clearance;
  const roof = track(runtime.Manifold.cylinder(grown / Math.SQRT2, grown / Math.SQRT2, 0, segments).translate([0, 0, grown / Math.SQRT2]));
  pieces.push(roof);
  // The mouth: the grown neck turned every way by the swing, as one hull from the middle out past the shell.
  // With a round seam the shell reaches as far as the seam, and the neck and its mouth through it.
  const shell = plan.seam ?? plan.socket;
  const neckLength = shell + clearance + 3;
  const grownNeck = track(track(runtime.Manifold.cylinder(neckLength, plan.neck + clearance, plan.neck + clearance, 24)).rotate([0, -90, 0]));
  const neckTurns: ManifoldSolid[] = [grownNeck];
  for (let azimuth = 0; azimuth < 360; azimuth += 45) {
    const axisTurn = track(grownNeck.rotate([0, 0, 0]));
    const spun = track(axisTurn.rotate([-azimuth, 0, 0]));
    const tipped = track(spun.rotate([0, 0, swingDegrees]));
    neckTurns.push(track(tipped.rotate([azimuth, 0, 0])));
  }
  const mouth = track(runtime.Manifold.hull(neckTurns));
  pieces.push(mouth);
  const socket = track(track(runtime.Manifold.union(pieces)).translate(centre));

  // A: everything within the cone pointing at the middle, open by 90 degrees less the swing, beyond the shell.
  const openA = Math.PI / 2 - plan.swing;
  const coneA = track(track(track(runtime.Manifold.cylinder(far, 0, far * Math.tan(openA), 128)).rotate([0, -90, 0])).translate(centre));
  const shellA = track(runtime.Manifold.sphere(shell + clearance, 96).translate(centre));
  const neck = track(track(track(runtime.Manifold.cylinder(neckLength, plan.neck, plan.neck, 24)).rotate([0, -90, 0])).translate(centre));
  const ball = track(ballShape(0).translate(centre));
  const a = track(runtime.Manifold.union([track(coneA.subtract(shellA)), neck, ball]));

  // B: the shell round the middle and everything beyond the middle, the socket hollowed out.
  const shellB = track(runtime.Manifold.sphere(shell, 96).translate(centre));
  const beyond = track(runtime.Manifold.cube([far, 2 * far, 2 * far]).translate([plan.centre, plan.v - far, plan.w - far]));
  const b = track(track(runtime.Manifold.union([shellB, beyond])).subtract(socket));
  return { a, b };
}

/** How many ball joints a body `length` long, `width` wide and `height` high gets when none are asked for. */
export function automaticBallJoints(length: number, width: number, height: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_BALL_SWING) {
  const radius = clamp(Math.min(AUTO_BALL, (height - 1 + BALL_FOOT) / (2 * Math.SQRT2), width / 2 - BALL_WALL - clearance), MIN_BALL, AUTO_BALL);
  const measures = flexiBallMeasures(radius, clearance, swing);
  const spacing = (measures ? 2 * measures.socket : 4 * radius) + 5;
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One hidden barrel joint as it is built. */
export type FlexiBarrelPlan = {
  /** Where the cut and the barrel's axis lie along the body (u) and to the side (v), from where to where the body reaches there, and the axis's height (w). */
  u: number;
  v: number;
  bottom: number;
  top: number;
  w: number;
  /** The barrel's radius in its middle and at its ends, half its length across the body, and how far either side of the middle it keeps its full radius. */
  barrel: number;
  end: number;
  length: number;
  flat: number;
  /** Half the fin's width (the neck, standing on the plate) and the height of its top. */
  neck: number;
  finTop: number;
  /** The seam's radius about the axis: the link after the cut owns the round end within it. */
  seam: number;
  /** How far the links fold up and down (radians). */
  swing: number;
  /** Where each barrel's middle lies to the side (v), one for every barrel side by side; the measures above are each one's. */
  lanes: number[];
};

/** How many barrels a cut may have side by side. */
export const MAX_FLEXI_BARRELS = 8;
/** How far barrel joints fold up and down at most, and by default, in degrees. */
export const MAX_FLEXI_BARREL_SWING = 45;
export const DEFAULT_FLEXI_BARREL_SWING = 30;
/** The barrel's radius at least and, left to the tool, at most; its ends' radius at least; the floor under the pocket, the skin over its roof and the wall beside its ends; all in mm. */
const MIN_BARREL = 1;
const AUTO_BARREL = 2.5;
const BARREL_END = 0.6;
const BARREL_FLOOR = 1;
const BARREL_SKIN = 1;
const BARREL_WALL = 1.2;
/** How much of the barrel's radius the fin's top stays below its axis. */
const BARREL_FIN_DROP = 0.4;

/** The barrel's radius that fits in a body `height` high: the floor, the pocket with its 45 degree pointed roof, and the skin over it. */
export function flexiBarrelRadius(height: number, clearance: number) {
  return (height - BARREL_FLOOR - BARREL_SKIN) / (1 + Math.SQRT2) - coneGap(clearance);
}

/**
 * The barrel's measures across a body `halfWidth` to either side: the fin's half width, how far its full radius reaches
 * either side of the middle (past the fin and the slot round it), half its length - its 45 degree cones running down from
 * the middle to the ends' radius, or a wall and the clearance short of the body's sides, so nothing of its underside
 * overhangs flat - and its ends' radius. Null when the body is too narrow for ends that reach past the slot.
 */
export function flexiBarrelAcross(halfWidth: number, radius: number, clearance: number) {
  const room = halfWidth - BARREL_WALL - coneGap(clearance);
  const neck = clamp(0.25 * room, 0.8, 2.5);
  const flat = neck + clearance + 0.5;
  const length = Math.min(room, flat + radius - BARREL_END);
  if (length < flat + 0.4 - 1e-9) return null;
  return { length, neck, flat, end: Math.max(BARREL_END, radius - (length - flat)) };
}

/**
 * How far round the axis at height `w` the body reaches in the side view near the cut at `u`: the farthest any point of
 * its cross-sections a little either side of the cut lies above or below the axis, in mm.
 */
function heightReach(local: ManifoldSolid, u: number, w: number, created: { delete?: () => void }[]) {
  const alongUp = local.transform(ALONG_UP);
  created.push(alongUp);
  let farthest = 0;
  for (const offset of [-2, -1, 0, 1, 2]) {
    const section = alongUp.slice(u + offset);
    created.push(section);
    for (const polygon of section.toPolygons()) for (const point of polygon) farthest = Math.max(farthest, Math.abs(point[1] - w));
  }
  return farthest;
}

/** The seam's radius about a barrel's axis for a swing: past the pocket's wall, and through the V the swing would open past the body's top and bottom. */
function barrelSeam(reach: number, pocket: number, swing: number) {
  return Math.max(pocket + BARREL_WALL, reach / Math.cos(swing / 2) + 0.3);
}

/** How far apart two barrel joints must be: both round ends and the clearance. */
function flexiBarrelSpacing(previous: FlexiBarrelPlan, next: FlexiBarrelPlan, clearance: number) {
  return previous.seam + next.seam + 2 * clearance + 1;
}

/**
 * The hidden barrel joints for a body in the joint frame: the barrel as thick as the body's height allows (or as asked by
 * `size`, its diameter), its axis low enough to leave a 45 degree roof and a skin over the pocket, as long as the width
 * allows; the swing made smaller where the fin, folded, would come out through the top; or why it does not fit.
 */
function planBarrels(runtime: ManifoldToplevel, body: ManifoldSolid, positions: readonly number[], options: FlexiOptions, created: { delete?: () => void }[]): FlexiBarrelPlan[] | FlexiError {
  const alongUp = body.transform(ALONG_UP);
  created.push(alongUp);
  const plans: FlexiBarrelPlan[] = [];
  const gap = coneGap(options.clearance);
  for (const [index, u] of positions.entries()) {
    const site = jointSite(runtime, alongUp, u, created);
    if (!site) return { code: "tooThin", joint: index + 1, value: 0 };
    const height = site.top - site.bottom;
    const barrel = Math.min(options.size !== undefined ? options.size / 2 : AUTO_BARREL, flexiBarrelRadius(height, options.clearance));
    if (barrel < MIN_BARREL - 1e-9) return { code: "tooFlat", joint: index + 1, value: height };
    // Side by side, each barrel has an equal share of the width, a wall beside its ends either side.
    const count = options.barrelCount ?? 1;
    const share = site.halfWidth / count;
    const across = flexiBarrelAcross(share, barrel, options.clearance);
    if (!across) return { code: "tooThin", joint: index + 1, value: 2 * site.halfWidth };
    const lanes = Array.from({ length: count }, (_, lane) => site.v - site.halfWidth + (2 * lane + 1) * share);
    const pocket = barrel + gap;
    const w = site.bottom + BARREL_FLOOR + pocket;
    const finTop = w - BARREL_FIN_DROP * barrel;
    const reach = heightReach(body, u, w, created);
    // Folded, the fin's top turns up about the axis; where it meets the seam it must stay a skin under the body's top.
    let degrees = clamp(options.swing, MIN_FLEXI_SWING, MAX_FLEXI_BARREL_SWING);
    const rises = (value: number) => {
      const angle = (value * Math.PI) / 180;
      const seam = barrelSeam(reach, pocket, angle);
      return { seam, top: w + seam * Math.sin(angle) - BARREL_FIN_DROP * barrel * Math.cos(angle) + options.clearance };
    };
    while (degrees > MIN_FLEXI_SWING && rises(degrees).top > site.top - 0.8 * BARREL_SKIN) degrees -= 1;
    if (rises(degrees).top > site.top - 0.8 * BARREL_SKIN) return { code: "tooFlat", joint: index + 1, value: height };
    const swing = (degrees * Math.PI) / 180;
    const plan: FlexiBarrelPlan = { u, v: site.v, bottom: site.bottom, top: site.top, w, barrel, ...across, finTop, seam: rises(degrees).seam, swing, lanes };
    const previous = plans[plans.length - 1];
    if (previous && plan.u - previous.u < flexiBarrelSpacing(previous, plan, options.clearance)) return { code: "tooClose", joint: index + 1, value: flexiBarrelSpacing(previous, plan, options.clearance) };
    plans.push(plan);
  }
  return plans;
}

/**
 * The two sides of a hidden barrel joint, a hinge folding up and down with nothing of it to be seen from above or from the
 * sides. The link after the cut (B) has its side of the V and the round end within the seam's radius about the axis,
 * with the pocket and the fin's slot hollowed out of it; the link before it (A) has its side of the V beyond the seam and
 * the clearance, the barrel and the fin. The barrel lies across the body on the axis, round about it, thickest in the
 * middle and tapering at 45 degrees to its ends (so its underside prints without support), on the fin, an upright plate
 * standing on the plate along the axis. The pocket is the barrel grown by the clearance with a 45 degree pointed roof; the
 * slot is the fin grown by the clearance and turned by the swing up and down, open only at the bottom. The barrel is
 * wider than the slot, so it cannot be pulled out or drop out; as it is round about its axis, the links fold about it.
 */
function barrelSides(runtime: ManifoldToplevel, plan: FlexiBarrelPlan, clearance: number, low: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  /** A solid of revolution about the axis across the body, from its outline (radius, offset across). */
  const aboutAxis = (outline: [number, number][], lane: number) => {
    const section = track(runtime.CrossSection.ofPolygons([outline]));
    const segments = clamp(Math.ceil((2 * Math.PI * plan.seam) / 0.4), 48, 160);
    // Revolved about the section's y, which becomes z; SIDE_VIEW then turns z into -v.
    const revolved = track(section.revolve(segments));
    return track(revolved.transform(SIDE_VIEW).translate([plan.u, lane, plan.w]));
  };
  /** A round rod about the axis, `radius` wide, across the whole body. */
  const rod = (radius: number) => {
    const segments = clamp(Math.ceil((2 * Math.PI * radius) / 0.4), 48, 192);
    return track(track(runtime.Manifold.cylinder(2 * far, radius, radius, segments)).transform(SIDE_VIEW).translate([plan.u, plan.v + far, plan.w]));
  };
  const across = (polygon: [number, number][]) => {
    const section = track(runtime.CrossSection.ofPolygons([polygon]));
    return track(track(section.extrude(2 * far)).transform(SIDE_VIEW).translate([0, plan.v + far, 0]));
  };
  const half = Math.PI / 2 - plan.swing / 2;
  const shift = clearance / 2 / Math.sin(half);
  const sideA = across(sectorOutline([plan.u - shift, plan.w], -1, plan.swing / 2, plan.swing / 2, far));
  const sideB = across(sectorOutline([plan.u + shift, plan.w], 1, plan.swing / 2, plan.swing / 2, far));

  // Every barrel side by side, each on its own fin in its own pocket and slot.
  const laneParts = (lane: number) => {
    // The barrel's outline from one end to the other (radius against the offset across), mirrored for the pocket's offset.
    const cone = plan.flat + (plan.barrel - plan.end);
    const outline = (radius: number, end: number, length: number, flat: number, coneTo: number): [number, number][] => {
      const half: [number, number][] = coneTo < length ? [[end, -length], [end, -coneTo], [radius, -flat], [radius, flat], [end, coneTo], [end, length]] : [[end, -length], [radius, -flat], [radius, flat], [end, length]];
      return [[0, -length], ...half, [0, length]];
    };
    const barrel = aboutAxis(outline(plan.barrel, plan.end, plan.length, plan.flat, cone), lane);
    // The pocket: the barrel's outline, whole across its axis, grown by the clearance with round corners, its half beside the axis turned.
    const whole = outline(plan.barrel, plan.end, plan.length, plan.flat, cone);
    const mirrored: [number, number][] = [...whole.slice(1, -1), ...whole.slice(1, -1).reverse().map(([r, t]) => [-r, t] as [number, number])];
    const grown = track(track(runtime.CrossSection.ofPolygons([mirrored])).offset(clearance, "Round", 2, 32));
    const halfPlane = track(runtime.CrossSection.ofPolygons([[[0, -plan.length - 5], [plan.barrel + 5, -plan.length - 5], [plan.barrel + 5, plan.length + 5], [0, plan.length + 5]]]));
    const pocketOutline = track(grown.intersect(halfPlane));
    const pocketSegments = clamp(Math.ceil((2 * Math.PI * plan.seam) / 0.4), 48, 160);
    const pocketBody = track(track(pocketOutline.revolve(pocketSegments)).transform(SIDE_VIEW).translate([plan.u, lane, plan.w]));
    // Its 45 degree pointed roof, a tent over it whose ridge follows the pocket's radius along the axis.
    const gap = coneGap(clearance);
    const stations: [number, number][] = (cone < plan.length
      ? [[-(plan.length + clearance), plan.end], [-cone, plan.end], [-plan.flat, plan.barrel], [plan.flat, plan.barrel], [cone, plan.end], [plan.length + clearance, plan.end]]
      : [[-(plan.length + clearance), plan.end], [-plan.flat, plan.barrel], [plan.flat, plan.barrel], [plan.length + clearance, plan.end]]).map(([t, r]) => [t, r + gap]);
    const tent = (t: number, radius: number): [number, number, number][] => [
      [plan.u - radius * Math.SQRT1_2, lane - t, plan.w + radius * Math.SQRT1_2 - 0.01],
      [plan.u + radius * Math.SQRT1_2, lane - t, plan.w + radius * Math.SQRT1_2 - 0.01],
      [plan.u, lane - t, plan.w + radius * Math.SQRT2],
    ];
    const roofs = stations.slice(1).map(([t, r], index) => track(runtime.Manifold.hull([...tent(stations[index][0], stations[index][1]), ...tent(t, r)])));
    const pocket = track(runtime.Manifold.union([pocketBody, ...roofs]));

    // The fin: from beyond the seam to the axis, from below the plate up into the barrel.
    const reach = plan.seam + clearance + 0.5;
    const fin = prism(runtime, [[plan.u - reach - 1, lane - plan.neck], [plan.u, lane - plan.neck], [plan.u, lane + plan.neck], [plan.u - reach - 1, lane + plan.neck]], low - 1, plan.finTop, created);
    // The slot: the fin grown by the clearance (and a twentieth for the chords between turns), turned about the axis.
    const grow = clearance + 0.05;
    const corners: [number, number][] = [[-reach - 2, low - 6 - plan.w], [grow, low - 6 - plan.w], [grow, plan.finTop + grow - plan.w], [-reach - 2, plan.finTop + grow - plan.w]];
    const degrees = (plan.swing * 180) / Math.PI;
    const turns = Math.max(2, Math.ceil((2 * degrees) / 2.5));
    const turned = Array.from({ length: turns + 1 }, (_, index) => {
      const angle = ((-degrees + (2 * degrees * index) / turns) * Math.PI) / 180;
      return corners.flatMap(([du, dw]) => {
        const u = plan.u + du * Math.cos(angle) - dw * Math.sin(angle);
        const w = plan.w + du * Math.sin(angle) + dw * Math.cos(angle);
        return [[u, lane - plan.neck - grow, w], [u, lane + plan.neck + grow, w]] as [number, number, number][];
      });
    });
    const slot = track(runtime.Manifold.union(turned.slice(1).map((next, index) => track(runtime.Manifold.hull([...turned[index], ...next])))));
    return { barrel, pocket, fin, slot };
  };
  const parts = plan.lanes.map(laneParts);

  const a = track(runtime.Manifold.union([track(sideA.subtract(rod(plan.seam + clearance))), ...parts.flatMap((part) => [part.barrel, part.fin])]));
  const hollows = track(runtime.Manifold.union(parts.flatMap((part) => [part.pocket, part.slot])));
  const b = track(track(runtime.Manifold.union([sideB, rod(plan.seam)])).subtract(hollows));
  return { a, b };
}

/** How many barrel joints a body `length` long and `height` high gets when none are asked for: as many as leave room for two round ends each. */
export function automaticBarrelJoints(length: number, height: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_BARREL_SWING) {
  const barrel = clamp(flexiBarrelRadius(height, clearance), MIN_BARREL, AUTO_BARREL);
  const pocket = barrel + coneGap(clearance);
  const reach = Math.max(BARREL_FLOOR + pocket, height - BARREL_FLOOR - pocket);
  const spacing = 2 * barrelSeam(reach, pocket, (swing * Math.PI) / 180) + 2 * clearance + 1;
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One joint's plan, with its way of bending. */
export type FlexiAnyPlan =
  | { bend: "side"; plan: FlexiJointPlan }
  | { bend: "fold"; plan: FlexiFoldPlan }
  | { bend: "pin"; plan: FlexiPinPlan }
  | { bend: "chain"; plan: FlexiChainPlan }
  | { bend: "rings"; plan: FlexiRingPlan }
  | { bend: "ball"; plan: FlexiBallPlan }
  | { bend: "barrel"; plan: FlexiBarrelPlan };

export type FlexiResult = { links: ManifoldSolid[]; joints: FlexiAnyPlan[]; plans: FlexiJointPlan[]; folds: FlexiFoldPlan[]; pins: FlexiPinPlan[]; chains: FlexiChainPlan[]; rings: FlexiRingPlan[]; balls: FlexiBallPlan[]; barrels: FlexiBarrelPlan[] } | { error: FlexiError };

/**
 * How many joints a body `length` long and `width` wide gets when none are asked for: as many as leave links long enough
 * for the spacing two joints of the automatic size need (flexiMinimumSpacing, the body straight), and for their V cuts
 * across the whole width.
 */
export function automaticFlexiJoints(length: number, width: number, clearance = FLEXI_DEFAULTS.clearance, swing = FLEXI_DEFAULTS.swing) {
  const knuckle = Math.max(MIN_KNUCKLE, Math.min(AUTO_KNUCKLE, flexiKnuckleForHalfWidth(width / 2, clearance)));
  const ring = flexiRingRadius(knuckle, clearance);
  const radians = (swing * Math.PI) / 180;
  // Also as far apart as the two V cuts need across the whole width, or a wide body's links lose their sides.
  const joint = { v: 0, ring, swing: radians, halfWidth: width / 2 };
  const spacing = Math.max(2 * ring + 2 * clearance + 0.5 + 2 * ring * Math.tan(radians / 2), flexiMinimumSpacing(joint, joint, clearance));
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** How many folding hinges a body `length` long gets when none are asked for: bands about 11 mm wide, as on a flexi keychain. */
export function automaticFoldJoints(length: number) {
  return clamp(Math.round(length / 11) - 1, 1, 15);
}

/** One joint planned on its own at `u`, with its own way of bending; errors name it as joint `joint`. */
function planOne(runtime: ManifoldToplevel, local: ManifoldSolid, u: number, bend: FlexiBend, options: FlexiOptions, low: number, high: number, far: number, created: { delete?: () => void }[], joint: number): FlexiAnyPlan | FlexiError {
  const own = flexiCutOptions(options, bend);
  const planned =
    bend === "fold"
      ? planFolds(runtime, local, [u], own, created)
      : bend === "pin"
        ? planPins(runtime, local, [u], own, created)
        : bend === "chain"
          ? planChains(runtime, local, [u], own, created)
          : bend === "rings"
            ? planRings(runtime, local, [u], own, created)
            : bend === "ball"
              ? planBalls(runtime, local, [u], own, created)
              : bend === "barrel"
                ? planBarrels(runtime, local, [u], own, created)
                : planJoints(runtime, local, [u], own, low, high, far, created, joint === 1);
  if ("code" in planned) return "joint" in planned ? { ...planned, joint } : planned;
  const plan = planned[0];
  // Different ways: the joint is built for the larger, each side of its V opened by its own (a narrow neck may allow less).
  if (options.swingOther !== undefined && (bend === "side" || bend === "pin" || (bend === "fold" && !options.foldFlat))) {
    const most = plan.swing;
    (plan as FlexiJointPlan | FlexiPinPlan | FlexiFoldPlan).spread = [Math.min((options.swing * Math.PI) / 180, most), Math.min((options.swingOther * Math.PI) / 180, most)];
  }
  if (options.holdPose && (bend === "side" || bend === "pin")) {
    (plan as FlexiJointPlan | FlexiPinPlan).pivot = Math.max(MIN_FLEXI_CLEARANCE, options.clearance / 2);
  }
  const result = { bend, plan } as FlexiAnyPlan;
  if (options.roundSeam && (bend === "side" || bend === "pin" || bend === "ball")) {
    (plan as FlexiJointPlan | FlexiPinPlan | FlexiBallPlan).seam = seamRadius(local, result, created);
    if (bend === "side") (plan as FlexiJointPlan).neckBand = seamNeckBand(plan as FlexiJointPlan, options.clearance);
  }
  return result;
}

/** A plan as its spacing sees it: with a round seam, the seam is how far round it the joint keeps the other link away. */
function spacingPlan<P extends { ring: number; seam?: number }>(plan: P): P {
  return plan.seam !== undefined && plan.seam > plan.ring ? { ...plan, ring: plan.seam + 0.5 } : plan;
}

/** How far apart two neighbouring joints of the same way of bending must be. */
function sameSpacing(previous: FlexiAnyPlan, next: FlexiAnyPlan, clearance: number) {
  switch (previous.bend) {
    case "fold":
      return flexiFoldSpacing(previous.plan, next.plan as FlexiFoldPlan, clearance);
    case "chain":
      return flexiChainSpacing(previous.plan, next.plan as FlexiChainPlan, clearance);
    case "rings":
      return flexiRingSpacing(previous.plan, next.plan as FlexiRingPlan);
    case "barrel":
      return flexiBarrelSpacing(previous.plan, next.plan as FlexiBarrelPlan, clearance);
    case "ball": {
      const shell = (plan: FlexiBallPlan) => (plan.seam !== undefined ? { ...plan, socket: Math.max(plan.socket, plan.seam + 0.5) } : plan);
      return flexiBallSpacing(shell(previous.plan), shell(next.plan as FlexiBallPlan));
    }
    default:
      return flexiMinimumSpacing(spacingPlan(previous.plan), spacingPlan(next.plan as FlexiJointPlan | FlexiPinPlan), clearance);
  }
}

/**
 * How far apart two neighbouring joints must be: as their way of bending asks, or, for two different ways, half of what
 * each asks of a joint like itself, and a millimetre more.
 */
export function flexiSpacing(previous: FlexiAnyPlan, next: FlexiAnyPlan, clearance: number) {
  if (previous.bend === next.bend) return sameSpacing(previous, next, clearance);
  return (sameSpacing(previous, previous, clearance) + sameSpacing(next, next, clearance)) / 2 + 1;
}

/** Pieces of a link smaller than this (in mm³) are crumbs of the cut, dropped; larger ones would fall out once printed. */
const LOOSE_CRUMB = 0.5;
/** Cross-section pieces smaller than this (in mm²) at a cut get no joint of their own and are not counted as parts. */
const CROSSED_PART = 1;
/** How far beyond its part's sides a joint's cut reaches, at most, in mm (less where another part is nearer). */
const SLAB_MARGIN = 3;

/**
 * Where one joint goes: in which cut (counted from 0), how it moves, the point the cut turns about (u, v in the body's
 * frame), how far the cut is turned from straight across (radians), and the strip across the cut (v, in the cut's own
 * frame) its gap stays in, so it cuts its own part of the body and no other. `stacked` counts parts lying over each other
 * in that strip, which share the joint.
 */
type FlexiSite = { cut: number; bend: FlexiBend; pivot: [number, number]; angle: number; slab: [number, number]; stacked: number };

/** The body turned into a cut's own frame (about the cut's pivot, so it stays where it is), and back. */
function intoCut(solid: ManifoldSolid, site: Pick<FlexiSite, "pivot" | "angle">) {
  if (Math.abs(site.angle) < 1e-9) return solid;
  const [u, v] = site.pivot;
  return solid.translate([-u, -v, 0]).rotate([0, 0, (-site.angle * 180) / Math.PI]).translate([u, v, 0]);
}

function outOfCut(solid: ManifoldSolid, site: Pick<FlexiSite, "pivot" | "angle">) {
  if (Math.abs(site.angle) < 1e-9) return solid;
  const [u, v] = site.pivot;
  return solid.translate([-u, -v, 0]).rotate([0, 0, (site.angle * 180) / Math.PI]).translate([u, v, 0]);
}

/** A point of a cut's own frame (u, v, w) in the body's frame. */
function pointOutOfCut(point: [number, number, number], site: Pick<FlexiSite, "pivot" | "angle">): [number, number, number] {
  const [u, v] = site.pivot;
  const cos = Math.cos(site.angle);
  const sin = Math.sin(site.angle);
  const du = point[0] - u;
  const dv = point[1] - v;
  return [u + du * cos - dv * sin, v + du * sin + dv * cos, point[2]];
}

type Piece = { from: number; to: number; low: number; high: number; area: number };

/** The pieces of the body's cross-section at `u` (in the frame `solid` is in): each one's extent across (v) and up (w). */
function sectionPieces(solid: ManifoldSolid, u: number, created: { delete?: () => void }[]): Piece[] {
  const upright = solid.transform(ALONG_UP);
  created.push(upright);
  const section = upright.slice(u);
  created.push(section);
  const parts = section.decompose();
  created.push(...parts);
  return parts
    .filter((part) => part.area() > CROSSED_PART)
    .map((part) => {
      const box = part.bounds() as Rect;
      return { from: box.min[0], to: box.max[0], low: box.min[1], high: box.max[1], area: part.area() };
    });
}

/** Pieces lying over or into each other across the body, joined: each group is one part a joint goes into. */
function groupPieces(pieces: readonly Piece[]): Piece[] {
  const sorted = [...pieces].sort((a, b) => a.from - b.from);
  const groups: (Piece & { count: number })[] = [];
  for (const piece of sorted) {
    const last = groups[groups.length - 1];
    if (last && piece.from < last.to - 1e-6) {
      last.to = Math.max(last.to, piece.to);
      last.low = Math.min(last.low, piece.low);
      last.high = Math.max(last.high, piece.high);
      last.area += piece.area;
      last.count += 1;
    } else groups.push({ ...piece, count: 1 });
  }
  return groups;
}

/** The strip across a cut its gap may use: its part, and up to SLAB_MARGIN beyond, but only halfway to the next part. */
function slabFor(target: Piece, others: readonly Piece[]): [number, number] {
  let from = target.from - SLAB_MARGIN;
  let to = target.to + SLAB_MARGIN;
  for (const other of others) {
    if (other === target) continue;
    if (other.to <= target.from + 1e-6) from = Math.max(from, (other.to + target.from) / 2);
    else if (other.from >= target.to - 1e-6) to = Math.min(to, (target.to + other.from) / 2);
  }
  return [from, to];
}

/** The piece of a cross-section a point across the body (v) lies in, or else the nearest. */
function pieceAt(pieces: readonly Piece[], v: number) {
  return pieces.reduce<Piece | null>((best, piece) => {
    const distance = v < piece.from ? piece.from - v : v > piece.to ? v - piece.to : 0;
    const bestDistance = !best ? Infinity : v < best.from ? best.from - v : v > best.to ? v - best.to : 0;
    return distance < bestDistance || (distance === bestDistance && best && piece.area > best.area) ? piece : best;
  }, null);
}

/** How far a cut may turn from straight across, in degrees, either way: a leg standing out to the side is cut at 90. */
const FOLLOW_RANGE = 90;

/**
 * How far to turn a cut through `pivot` so it crosses its part where it is narrowest, as one cuts across a limb or a
 * curving tail: in 5 degree steps, then to the degree. Straight across wins a tie, so a straight bar stays as it was.
 */
function followAngle(local: ManifoldSolid, pivot: [number, number], created: { delete?: () => void }[]) {
  const width = (degrees: number) => {
    const turned = intoCut(local, { pivot, angle: (degrees * Math.PI) / 180 });
    if (turned !== local) created.push(turned);
    const piece = pieceAt(groupPieces(sectionPieces(turned, pivot[0], created)), pivot[1]);
    return piece && pivot[1] >= piece.from - 0.5 && pivot[1] <= piece.to + 0.5 ? piece.to - piece.from : Infinity;
  };
  let best = 0;
  let bestWidth = width(0);
  for (let degrees = -FOLLOW_RANGE + 5; degrees <= FOLLOW_RANGE; degrees += 5) {
    if (degrees === 0) continue;
    const found = width(degrees);
    if (found < bestWidth - 0.01) {
      best = degrees;
      bestWidth = found;
    }
  }
  for (let degrees = best - 4; degrees <= best + 4; degrees += 1) {
    if (degrees === best || Math.abs(degrees) > FOLLOW_RANGE) continue;
    const found = width(degrees);
    if (found < bestWidth - 0.01) {
      best = degrees;
      bestWidth = found;
    }
  }
  return (best * Math.PI) / 180;
}

/**
 * The joints of one cut: one in every part of the body the cut crosses (parts lying over each other share one), or only
 * in the part at `across` when given. Turned by `angle`, or, following the body, across each part where it is narrowest.
 */
function sitesOfCut(local: ManifoldSolid, cut: number, u: number, bend: FlexiBend, options: FlexiOptions, created: { delete?: () => void }[], across?: number, angle?: number): FlexiSite[] {
  const straight = groupPieces(sectionPieces(local, u, created));
  const targets = across !== undefined ? [pieceAt(straight, across)].filter((piece): piece is Piece => Boolean(piece)) : straight;
  return targets.map((target) => {
    const pivot: [number, number] = [u, across ?? (target.from + target.to) / 2];
    const turn = angle !== undefined ? (angle * Math.PI) / 180 : options.follow ? followAngle(local, pivot, created) : 0;
    let pieces = straight;
    let own = target;
    if (Math.abs(turn) > 1e-9) {
      const turned = intoCut(local, { pivot, angle: turn });
      created.push(turned);
      pieces = groupPieces(sectionPieces(turned, u, created));
      own = pieceAt(pieces, pivot[1]) ?? target;
    }
    return { cut, bend, pivot, angle: turn, slab: slabFor(own, pieces), stacked: (own as Piece & { count?: number }).count ?? 1 };
  });
}

/** One joint planned in its own part, in its cut's frame. */
function planSite(runtime: ManifoldToplevel, local: ManifoldSolid, site: FlexiSite, options: FlexiOptions, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const turned = intoCut(local, site);
  if (turned !== local) created.push(turned);
  const block = runtime.Manifold.cube([2 * far, site.slab[1] - site.slab[0], high - low + 2]);
  created.push(block);
  const strip = block.translate([-far, site.slab[0], low - 1]);
  created.push(strip);
  const part = turned.intersect(strip);
  created.push(part);
  return planOne(runtime, part, site.pivot[0], site.bend, options, low, high, far, created, site.cut + 1);
}

/** How far along its cut's axis a joint reaches either way, with the V its cut opens across its strip. */
function siteReach(site: FlexiSite, joint: FlexiAnyPlan, clearance: number) {
  const half = Math.max(site.pivot[1] - site.slab[0], site.slab[1] - site.pivot[1]);
  const lean = joint.bend === "fold" && joint.plan.flat ? 0 : Math.tan(Math.min(joint.plan.swing, (170 * Math.PI) / 180) / 2);
  return sameSpacing(joint, joint, clearance) / 2 + 0.5 * half * lean;
}

/** The corners of the ground a joint takes, in the body's frame: its strip, as far along its cut as it reaches. */
function siteFootprint(site: FlexiSite, reach: number): [number, number][] {
  const [u] = site.pivot;
  return [
    [u - reach, site.slab[0]],
    [u + reach, site.slab[0]],
    [u + reach, site.slab[1]],
    [u - reach, site.slab[1]],
  ].map(([x, y]) => {
    const [pu, pv] = pointOutOfCut([x, y, 0], site);
    return [pu, pv] as [number, number];
  });
}

/** Whether two convex outlines in the plane overlap (separating axes). */
function outlinesOverlap(first: readonly [number, number][], second: readonly [number, number][]) {
  for (const outline of [first, second]) {
    for (let index = 0; index < outline.length; index += 1) {
      const [x0, y0] = outline[index];
      const [x1, y1] = outline[(index + 1) % outline.length];
      const axis = [y0 - y1, x1 - x0];
      const project = (points: readonly [number, number][]) => points.map(([x, y]) => x * axis[0] + y * axis[1]);
      const a = project(first);
      const b = project(second);
      if (Math.max(...a) <= Math.min(...b) + 1e-6 || Math.max(...b) <= Math.min(...a) + 1e-6) return false;
    }
  }
  return true;
}

/**
 * Every joint planned, each in its own part, and each checked against the others: a plan, or why it does not fit. Two
 * joints one after the other along the same part and turned alike keep apart as their ways of bending ask
 * (flexiSpacing); any others must not take the same ground. The later joint is marked, not the earlier.
 */
function planSites(runtime: ManifoldToplevel, local: ManifoldSolid, sites: readonly FlexiSite[], options: FlexiOptions, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const planned: (FlexiAnyPlan | FlexiError)[] = sites.map((site) => planSite(runtime, local, site, options, low, high, far, created));
  const lane = (first: FlexiSite, second: FlexiSite) =>
    Math.abs(first.angle - second.angle) < 1e-6 && first.slab[0] < second.slab[1] && second.slab[0] < first.slab[1];
  for (let second = 0; second < sites.length; second += 1) {
    const next = planned[second];
    if ("code" in next) continue;
    for (let first = 0; first < second; first += 1) {
      const previous = planned[first];
      if ("code" in previous || sites[first].cut === sites[second].cut) continue;
      let need = 0;
      let apart = Infinity;
      if (lane(sites[first], sites[second])) {
        // The nearest joint before it along the same part decides; one further back is checked against that one.
        const between = sites.some((site, index) => index !== first && index !== second && lane(site, sites[second]) && !("code" in planned[index]) && (site.pivot[0] - sites[first].pivot[0]) * (site.pivot[0] - sites[second].pivot[0]) < 0);
        if (between) continue;
        need = flexiSpacing(previous, next, options.clearance);
        apart = Math.abs(next.plan.u - previous.plan.u);
      } else if (outlinesOverlap(siteFootprint(sites[first], siteReach(sites[first], previous, options.clearance)), siteFootprint(sites[second], siteReach(sites[second], next, options.clearance)))) {
        need = siteReach(sites[first], previous, options.clearance) + siteReach(sites[second], next, options.clearance);
        apart = 0;
      }
      if (apart < need) {
        planned[second] = { code: "tooClose", joint: sites[second].cut + 1, value: need };
        break;
      }
    }
  }
  return planned;
}

/** The two sides of one joint, as its way of bending makes them. */
function sidesOf(runtime: ManifoldToplevel, joint: FlexiAnyPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]): { a: ManifoldSolid; b: ManifoldSolid; addA?: ManifoldSolid; addB?: ManifoldSolid } {
  switch (joint.bend) {
    case "fold":
      return foldSides(runtime, joint.plan, clearance, low, high, far, created);
    case "pin":
      return pinSides(runtime, joint.plan, clearance, low, high, far, created);
    case "chain":
      return chainSides(runtime, joint.plan, clearance, low, high, far, created);
    case "rings":
      return ringSides(runtime, joint.plan, clearance, far, created);
    case "ball":
      return ballSides(runtime, joint.plan, clearance, far, created);
    case "barrel":
      return barrelSides(runtime, joint.plan, clearance, low, far, created);
    default:
      return jointSides(runtime, joint.plan, clearance, low, high, far, created);
  }
}

/** The body in the joint frame and where its cuts go, as `given` asks: by hand, or spread along it. */
function flexiSetup(body: ManifoldSolid, given: FlexiOptions, created: { delete?: () => void }[]) {
  const box = body.boundingBox();
  const axis = given.axis ?? (box.max[0] - box.min[0] >= box.max[2] - box.min[2] ? "x" : "z");
  const options = { ...given, axis };
  const frame = frameFor(axis);
  const local = body.transform(toFrame(frame));
  created.push(local);
  const bounds = local.boundingBox();
  const length = bounds.max[0] - bounds.min[0];
  const width = bounds.max[1] - bounds.min[1];
  const low = bounds.min[2] - 1;
  const high = bounds.max[2] + 1;
  const far = 4 * Math.hypot(length, width, high - low) + 20;
  const bend = options.bend ?? "side";
  const automaticCount = () =>
    bend === "fold"
      ? automaticFoldJoints(length)
      : bend === "pin"
        ? automaticPinJoints(length, width, options.clearance, options.swing)
        : bend === "chain"
          ? automaticChainJoints(length, width, options.clearance, options.swing)
          : bend === "rings"
            ? automaticRingJoints(length, Math.min(width, high - low - 2), options.clearance, options.swing)
            : bend === "ball"
              ? automaticBallJoints(length, width, high - low - 2, options.clearance, options.swing)
              : bend === "barrel"
                ? automaticBarrelJoints(length, high - low - 2, options.clearance, options.swing)
                : automaticFlexiJoints(length, width, options.clearance, options.swing);
  /** The cuts for `count` joints spread along the body, or null where they do not fit along it. */
  const spread = (count: number) => {
    const positions = flexiJointPositions(bounds.min[0], bounds.max[0], count, options.start, options.end);
    if (positions.some((u) => u <= bounds.min[0] + 1 || u >= bounds.max[0] - 1) || positions.some((u, index) => index > 0 && u <= positions[index - 1])) return null;
    return positions.map((u) => ({ u, bend, across: undefined as number | undefined, angle: undefined as number | undefined }));
  };
  const placed = options.cuts?.length ? options.cuts.map((cut) => ({ u: bounds.min[0] + cut.at, bend: cut.bend ?? bend, across: cut.across, angle: cut.angle })) : null;
  /** Every cut's joints, one per part it crosses (or the part asked for). */
  const sitesOf = (cuts: readonly { u: number; bend: FlexiBend; across?: number; angle?: number }[]) =>
    cuts.flatMap((cut, index) => sitesOfCut(local, index, cut.u, cut.bend, options, created, cut.across, cut.angle));
  return { axis, options, frame, local, bounds, length, low, high, far, bend, automaticCount, spread, placed, sitesOf };
}

/** The first cut placed by hand that lies off the body's ends (counted from 1), or 0. */
function placedOutside(placed: readonly { u: number }[], bounds: { min: number[] | readonly number[]; max: number[] | readonly number[] }) {
  const index = placed.findIndex((site) => site.u <= bounds.min[0] + 1 || site.u >= bounds.max[0] - 1);
  return index + 1;
}

/** The joints planned for the cuts `given` asks for, fewer when spread along the body and too close; or why none fit. */
function planCuts(runtime: ManifoldToplevel, setup: ReturnType<typeof flexiSetup>, created: { delete?: () => void }[]) {
  const { options, local, low, high, far, placed } = setup;
  if (placed) {
    const outside = placedOutside(placed, setup.bounds);
    const sites = setup.sitesOf(placed);
    return { cuts: placed, sites, planned: planSites(runtime, local, sites, options, low, high, far, created), outside, fewer: false };
  }
  let count = options.joints ?? setup.automaticCount();
  const first = count;
  for (;;) {
    const cuts = setup.spread(count);
    if (!cuts) return null;
    const sites = setup.sitesOf(cuts);
    const planned = planSites(runtime, local, sites, options, low, high, far, created);
    const close = planned.some((entry) => "code" in entry && entry.code === "tooClose");
    if (!close || options.joints !== undefined || count <= 1) return { cuts, sites, planned, outside: 0, fewer: count < first };
    count -= 1;
  }
}

/**
 * Cuts a closed body (in the scene's coordinates) into links with a joint between each two, as `options` asks. Every cut
 * puts a joint in each part of the body it crosses; each joint's gap stays in its own part, and the links are the pieces
 * the gaps leave. They come back in the scene's coordinates, from the body's start along the axis to its end; the caller
 * frees them. Without a joint count, fewer joints are tried when the ones the size suggests lie too close. A cut whose
 * gap leaves its two sides joined (the body runs round it) or a piece with nothing to hold it is refused.
 */
export function articulateSolid(runtime: ManifoldToplevel, body: ManifoldSolid, given: FlexiOptions): FlexiResult {
  const created: { delete?: () => void }[] = [];
  // The links are the caller's once they are handed back; until then a failure or a link that came out empty frees them.
  const links: ManifoldSolid[] = [];
  let handedOver = false;
  try {
    const setup = flexiSetup(body, given, created);
    const { options, frame, local, bounds, low, high, far } = setup;
    const planned = planCuts(runtime, setup, created);
    if (!planned) return { error: { code: "tooShort" } };
    if (planned.outside) return { error: { code: "outside", joint: planned.outside } };
    const failed = planned.planned.find((entry): entry is FlexiError => "code" in entry);
    if (failed) return { error: failed };
    if (!planned.sites.length) return { error: { code: "tooThin", joint: 1, value: 0 } };
    const joints = planned.planned as FlexiAnyPlan[];
    const sites = planned.sites;

    // Each joint's gap: what is neither side's within its strip, turned back into the body's frame; ring links' rings.
    const gaps: ManifoldSolid[] = [];
    const added: ManifoldSolid[] = [];
    // `endA` and `endB`: how many pieces that side may have where the body ends too soon for a slice, else null.
    const probes: { a: ManifoldSolid; b: ManifoldSolid; endA: number | null; endB: number | null }[] = [];
    joints.forEach((joint, index) => {
      const site = sites[index];
      const sides = sidesOf(runtime, joint, options.clearance, low, high, far, created);
      // Along the cut only as far as both sides certainly reach (their sectors run `far` from the joint).
      const block = runtime.Manifold.cube([far, site.slab[1] - site.slab[0], high - low]);
      created.push(block);
      const strip = block.translate([site.pivot[0] - far / 2, site.slab[0], low]);
      created.push(strip);
      const either = runtime.Manifold.union([sides.a, sides.b]);
      created.push(either);
      const gap = strip.subtract(either);
      created.push(gap);
      const back = outOfCut(gap, site);
      if (back !== gap) created.push(back);
      gaps.push(back);
      for (const part of [sides.addA, sides.addB]) {
        if (!part) continue;
        const moved = outOfCut(part, site);
        if (moved !== part) created.push(moved);
        added.push(moved);
      }
      // Two thin slices of the strip just beyond the gap on either side, to tell which link lies where.
      const box = gap.boundingBox();
      const u = site.pivot[0];
      const reach = Math.max(u - box.min[0], box.max[0] - u, 0.5);
      const slice = (from: number) => {
        const block = runtime.Manifold.cube([1, site.slab[1] - site.slab[0], high - low]);
        created.push(block);
        const piece = block.translate([from, site.slab[0], low]);
        const moved = outOfCut(piece, site);
        created.push(piece);
        if (moved !== piece) created.push(moved);
        return moved;
      };
      // Near the body's end the slice lies beyond it: there a knuckle joint's own side, out to the slice, tells instead
      // (planJoints sizes the first one so its short link stays whole). The other joints leave too little body there.
      const probe = (from: number, side: ManifoldSolid, near: number) => {
        const beyond = slice(from);
        const shared = local.intersect(beyond);
        created.push(shared);
        if (joint.bend !== "side" || shared.volume() > 1e-3) return { solid: beyond, end: null };
        const block = runtime.Manifold.cube([reach + 1.5, site.slab[1] - site.slab[0], high - low]);
        created.push(block);
        const span = block.translate([near, site.slab[0], low]);
        created.push(span);
        const region = span.intersect(side);
        created.push(region);
        const moved = outOfCut(region, site);
        if (moved !== region) created.push(moved);
        return { solid: moved, end: site.stacked };
      };
      const before = probe(u - reach - 1.5, sides.a, u - reach - 1.5);
      const after = probe(u + reach + 0.5, sides.b, u);
      probes.push({ a: before.solid, b: after.solid, endA: before.end, endB: after.end });
    });
    const allGaps = runtime.Manifold.union(gaps);
    created.push(allGaps);
    const cut = local.subtract(allGaps);
    created.push(cut);
    const whole = added.length ? runtime.Manifold.union([cut, ...added]) : cut;
    created.push(whole);
    // A failed boolean comes back empty; its status says why.
    if (whole.isEmpty()) return { error: { code: "kernel", message: whole.status() } };
    const pieces = whole.decompose();
    created.push(...pieces);
    const touches = (piece: ManifoldSolid, probe: ManifoldSolid) => {
      const shared = piece.intersect(probe);
      created.push(shared);
      return shared.volume() > 1e-3;
    };
    const kept = pieces.filter((piece) => piece.volume() > LOOSE_CRUMB);
    const sideOf = kept.map((piece) => probes.map((probe) => ({ a: touches(piece, probe.a), b: touches(piece, probe.b) })));
    // A cut whose two sides are one piece moves nothing: the body runs round it, or its gap does not reach across.
    for (let index = 0; index < probes.length; index += 1) {
      // A living hinge keeps its two sides one piece on purpose.
      const living = joints[index].bend === "fold" && (joints[index].plan as FlexiFoldPlan).living;
      if (!living && sideOf.some((sides) => sides[index].a && sides[index].b)) return { error: { code: "fused", joint: sites[index].cut + 1 } };
    }
    // A short end the joint cut into several pieces: only one of them holds the joint.
    for (const [index, probe] of probes.entries()) {
      const split = (side: "a" | "b", allowed: number | null) => allowed !== null && sideOf.filter((sides) => sides[index][side]).length > allowed;
      if (split("a", probe.endA) || split("b", probe.endB)) return { error: { code: "tooShort" } };
    }
    const order = kept
      .map((piece, index) => {
        const box = piece.boundingBox();
        return { piece, index, u: (box.min[0] + box.max[0]) / 2, v: (box.min[1] + box.max[1]) / 2 };
      })
      .sort((first, second) => first.u - second.u || first.v - second.v);
    const loose = order.findIndex((entry) => !sideOf[entry.index].some((sides) => sides.a || sides.b));
    if (loose >= 0) {
      const box = order[loose].piece.boundingBox();
      return { error: { code: "loose", joint: loose + 1, value: kept.length, from: box.min[0] - bounds.min[0], to: box.max[0] - bounds.min[0] } };
    }
    for (const [index, entry] of order.entries()) {
      const link = entry.piece.transform(toWorld(frame));
      links.push(link);
      if (link.status() !== "NoError" || link.volume() <= 1e-3) return { error: { code: "empty", joint: index + 1 } };
    }
    handedOver = true;
    const of = <B extends FlexiBend>(bend: B) => joints.filter((joint) => joint.bend === bend).map((joint) => joint.plan) as Extract<FlexiAnyPlan, { bend: B }>["plan"][];
    return { links, joints, plans: of("side"), folds: of("fold"), pins: of("pin"), chains: of("chain"), rings: of("rings"), balls: of("ball"), barrels: of("barrel") };
  } catch (error) {
    return { error: { code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") } };
  } finally {
    Array.from(new Set(handedOver ? created : [...created, ...links])).forEach(disposeManifold);
  }
}

/** One joint of a cut as the preview shows it, in the scene's coordinates. */
export type FlexiPreviewPart = {
  /** The middle of its part's cross-section at the cut, how wide and high that is, and the way the cut faces. */
  centre: [number, number, number];
  width: number;
  height: number;
  normal: [number, number, number];
  /** Where the joint itself is, and how far round it it reaches in the plate's plane (0 for a folding hinge). */
  joint: [number, number, number];
  radius: number;
  problem: string | null;
};

/** One cut as the preview shows it. */
export type FlexiPreviewJoint = {
  /** How far from the body's start along the axis, in mm, and its way of bending. */
  at: number;
  bend: FlexiBend;
  /** Why it cannot be made (then it is drawn red), and what to look out for though it can (drawn amber). */
  problem: string | null;
  warning: string | null;
  /** Its joints, one in each part of the body it crosses. */
  parts: FlexiPreviewPart[];
};

export type FlexiPreview = {
  axis: FlexiAxis;
  /** The axis and the side as directions in the scene, and where the body starts along the axis (scene coordinate) and how long it is. */
  normal: [number, number, number];
  side: [number, number, number];
  start: number;
  length: number;
  joints: FlexiPreviewJoint[];
  /** Why no joints can go anywhere (then there are none), or null. */
  error: string | null;
  /** Fewer joints than the size first suggested, as the ones it suggested lie too close. */
  fewer: boolean;
};

/**
 * Where the joints would go and whether each fits, without making the links: for the preview drawn on the body while the
 * panel's numbers change. Every joint is checked on its own, so the preview can mark each one that does not fit.
 */
export function previewSolid(runtime: ManifoldToplevel, body: ManifoldSolid, given: FlexiOptions, workspace?: FlexiLengthWorkspace): FlexiPreview {
  const created: { delete?: () => void }[] = [];
  try {
    const setup = flexiSetup(body, given, created);
    const { axis, frame, local, bounds, length } = setup;
    const normal = frame.along;
    const side = frame.side;
    const start = bounds.min[0];
    const planned = planCuts(runtime, setup, created);
    if (!planned) return { axis, normal, side, start, length, joints: [], error: flexiErrorMessage({ code: "tooShort" }), fewer: false };
    const world = (point: [number, number, number]): [number, number, number] => [
      point[0] * frame.along[0] + point[1] * frame.side[0],
      point[2],
      point[0] * frame.along[2] + point[1] * frame.side[2],
    ];
    const joints = planned.cuts.map((cut, index): FlexiPreviewJoint => {
      const outside = cut.u <= bounds.min[0] + 1 || cut.u >= bounds.max[0] - 1;
      const parts = planned.sites
        .map((site, place) => ({ site, entry: planned.planned[place] }))
        .filter(({ site }) => site.cut === index)
        .map(({ site, entry }): FlexiPreviewPart & { stacked: number } => {
          const turned = intoCut(local, site);
          if (turned !== local) created.push(turned);
          const own = pieceAt(sectionPieces(turned, site.pivot[0], created).filter((piece) => piece.from < site.slab[1] && piece.to > site.slab[0]), site.pivot[1]);
          const from = own ? Math.max(own.from, site.slab[0]) : site.slab[0];
          const to = own ? Math.min(own.to, site.slab[1]) : site.slab[1];
          const lowW = own?.low ?? bounds.min[2];
          const highW = own?.high ?? bounds.max[2];
          const plan = "code" in entry ? null : entry;
          const jointV = plan && "v" in plan.plan ? plan.plan.v : (from + to) / 2;
          const jointW = plan ? ("w" in plan.plan ? plan.plan.w : (plan.plan.bottom + plan.plan.top) / 2) : (lowW + highW) / 2;
          const radius = !plan ? 0 : plan.bend === "side" ? plan.plan.seam ?? plan.plan.ring : plan.bend === "chain" ? plan.plan.ring : plan.bend === "pin" ? plan.plan.seam ?? plan.plan.eye : plan.bend === "rings" ? plan.plan.size / 2 : plan.bend === "ball" ? plan.plan.seam ?? plan.plan.socket : 0;
          const direction = pointOutOfCut([site.pivot[0] + 1, site.pivot[1], 0], site);
          return {
            centre: world(pointOutOfCut([site.pivot[0], (from + to) / 2, (lowW + highW) / 2], site)),
            width: to - from,
            height: highW - lowW,
            normal: (() => {
              const dir = world([direction[0] - site.pivot[0], direction[1] - site.pivot[1], 0]);
              return [dir[0], 0, dir[2]] as [number, number, number];
            })(),
            joint: world(pointOutOfCut([site.pivot[0], jointV, jointW], site)),
            radius,
            problem: outside ? flexiErrorMessage({ code: "outside", joint: index + 1 }) : plan ? null : flexiErrorMessage(entry as FlexiError, workspace),
            stacked: site.stacked,
          };
        });
      const problem = outside ? flexiErrorMessage({ code: "outside", joint: index + 1 }) : parts.find((part) => part.problem)?.problem ?? (parts.length ? null : flexiErrorMessage({ code: "tooThin", joint: index + 1, value: 0 }, workspace));
      const stacked = parts.find((part) => part.stacked > 1);
      return {
        at: cut.u - start,
        bend: cut.bend,
        problem,
        warning: !problem && stacked ? t("flexi.warning.crossed", { joint: index + 1, parts: stacked.stacked }) : null,
        parts: parts.map(({ stacked: _stacked, ...part }) => part),
      };
    });
    return { axis, normal, side, start, length, joints, error: null, fewer: planned.fewer };
  } catch (error) {
    const box = body.boundingBox();
    const axis = given.axis ?? (box.max[0] - box.min[0] >= box.max[2] - box.min[2] ? "x" : "z");
    return { axis, normal: frameFor(axis).along, side: frameFor(axis).side, start: 0, length: 0, joints: [], error: flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }), fewer: false };
  } finally {
    Array.from(new Set(created)).forEach(disposeManifold);
  }
}

/** The message for why the joints could not be made. */
export function flexiErrorMessage(error: FlexiError, workspace: FlexiLengthWorkspace = DEFAULT_FLEXI_WORKSPACE) {
  const length = (value = 0) => formatLengthWithUnit(value, workspace);
  switch (error.code) {
    case "notClosed":
      return t("flexi.error.notClosed");
    case "tooShort":
      return t("flexi.error.tooShort");
    case "tooThin":
      return t("flexi.error.tooThin", { joint: error.joint, size: length(error.value) });
    case "foldTooThin":
      return t("flexi.error.foldTooThin", { joint: error.joint, size: length(error.value), need: length(error.need) });
    case "foldTwoParts":
      return t("flexi.error.foldTwoParts", { joint: error.joint });
    case "tooFlat":
      return t("flexi.error.tooFlat", { joint: error.joint, size: length(error.value) });
    case "tooClose":
      return t("flexi.error.tooClose", { joint: error.joint, size: length(error.value) });
    case "empty":
      return t("flexi.error.empty", { link: error.joint });
    case "outside":
      return t("flexi.error.outside", { joint: error.joint });
    case "fused":
      return t("flexi.error.fused", { joint: error.joint });
    case "loose":
      return t("flexi.error.loose", { link: error.joint, pieces: error.value, from: length(error.from), to: length(error.to) });
    default:
      return error.message ? t("flexi.error.kernel", { message: localizedErrorDetail(error.message) }) : t("flexi.error.kernelUnknown");
  }
}

function positionsOf(mesh: ReturnType<ManifoldSolid["getMesh"]>) {
  const positions: number[] = [];
  for (let index = 0; index < mesh.triVerts.length; index += 1) {
    const offset = mesh.triVerts[index] * mesh.numProp;
    positions.push(mesh.vertProperties[offset], mesh.vertProperties[offset + 1], mesh.vertProperties[offset + 2]);
  }
  return positions;
}

export type FlexiShapesResult =
  | { links: WorkplaneShape[]; joints: number; swing: number; axis: FlexiAxis; bend: FlexiBend }
  | { links: null; error: string };

/**
 * The selected bodies made into links: the solids joined, the holes among them cut away, then cut into links with joints
 * between them. The links are meshes named after the first body and keep its colour.
 */
/** The selected bodies as one closed solid: the solids joined, the holes among them cut away; or why not. */
function flexiBody(runtime: ManifoldToplevel, targets: readonly WorkplaneShape[], created: ManifoldSolid[]): { body: ManifoldSolid; source: WorkplaneShape } | { error: string } {
  // A hidden body is left out, as the export leaves it out; holes stick out a hair, as the mould and the lid cut them
  // (Antigravity, rounds 34 and 35), so one flush with a face leaves no skin over it.
  const shown = targets.filter((shape) => !shape.hidden);
  const solids = shown.filter((shape) => !shape.hole && !isNonSolidShape(shape));
  if (!solids.length) return { error: t("flexi.error.needsBody") };
  const body = targetsToManifoldSolid(runtime, shown, created);
  if (!body) return { error: flexiErrorMessage({ code: "notClosed" }) };
  return { body, source: solids[0] };
}

/**
 * The selected bodies made into links: the solids joined, the holes among them cut away, then cut into links with joints
 * between them. The links are meshes named after the first body and keep its colour.
 */
export async function articulateShapes(targets: readonly WorkplaneShape[], given: FlexiOptions, workspace?: FlexiLengthWorkspace): Promise<FlexiShapesResult> {
  const created: ManifoldSolid[] = [];
  try {
    const runtime = await getManifoldRuntime();
    const built = flexiBody(runtime, targets, created);
    if ("error" in built) return { links: null, error: built.error };
    const { body, source } = built;
    const result = articulateSolid(runtime, body, given);
    if ("error" in result) return { links: null, error: flexiErrorMessage(result.error, workspace) };
    created.push(...result.links);
    const links: WorkplaneShape[] = [];
    for (const [index, link] of result.links.entries()) {
      const mesh = link.getMesh();
      const shape = splitShapeFromWorldPositions(source, positionsOf(mesh), createLocalId(`${source.id}-flexi-${index + 1}`), t("flexi.linkName", { name: displayShapeName(source), number: index + 1 }));
      if (!shape) return { links: null, error: flexiErrorMessage({ code: "empty", joint: index + 1 }) };
      links.push(canonicalizeShape({ ...shape, hidden: false }));
    }
    const swing = Math.min(...result.joints.map((joint) => (joint.plan.swing * 180) / Math.PI));
    const box = body.boundingBox();
    const axis = given.axis ?? (box.max[0] - box.min[0] >= box.max[2] - box.min[2] ? "x" : "z");
    return { links, joints: result.joints.length, swing: Math.round(swing), axis, bend: given.bend ?? "side" };
  } catch (error) {
    return { links: null, error: flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }) };
  } finally {
    Array.from(new Set(created)).forEach(disposeManifold);
  }
}

/** Where the joints on the selected bodies would go and whether each fits (previewSolid), without making the links. */
export async function previewFlexiShapes(targets: readonly WorkplaneShape[], given: FlexiOptions, workspace?: FlexiLengthWorkspace): Promise<FlexiPreview> {
  const created: ManifoldSolid[] = [];
  const failed = (error: string): FlexiPreview => ({ axis: given.axis ?? "x", normal: [1, 0, 0], side: [0, 0, -1], start: 0, length: 0, joints: [], error, fewer: false });
  try {
    const runtime = await getManifoldRuntime();
    const built = flexiBody(runtime, targets, created);
    if ("error" in built) return failed(built.error);
    return previewSolid(runtime, built.body, given, workspace);
  } catch (error) {
    return failed(flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }));
  } finally {
    Array.from(new Set(created)).forEach(disposeManifold);
  }
}

/** The clearances a test strip tries: the one set, a tenth of a millimetre less and more (never below the least allowed). */
export function flexiTestClearances(clearance: number) {
  const round = (value: number) => Math.round(value * 100) / 100;
  return [round(Math.max(MIN_FLEXI_CLEARANCE, clearance - 0.1)), round(clearance), round(Math.min(MAX_FLEXI_CLEARANCE, clearance + 0.1))].filter((value, index, all) => all.indexOf(value) === index);
}

export type FlexiTestResult = { strips: { clearance: number; links: WorkplaneShape[] }[] } | { strips: null; error: string };

/**
 * A test strip before a long print, on the kernel: for each of a few clearances a short bar, `width` across and `height`
 * high like the body where its joints go, cut in two with one joint as the options ask, lying in the scene from `beside`
 * (x and z it starts at, and how far apart the bars lie across the axis). Each bar is a few joints' lengths long, longer
 * where the joint needs it. The caller frees the links.
 */
export function flexiTestSolids(runtime: ManifoldToplevel, given: FlexiOptions, width: number, height: number, beside: { x: number; z: number; step: number }): { clearance: number; links: ManifoldSolid[] }[] | { error: FlexiError } {
  const axis = given.axis ?? "x";
  const strips: { clearance: number; links: ManifoldSolid[] }[] = [];
  for (const [index, clearance] of flexiTestClearances(given.clearance).entries()) {
    let made: ManifoldSolid[] | null = null;
    let last: FlexiError | null = null;
    for (const length of [3 * width + 10, 5 * width + 20, 8 * width + 30]) {
      const size: [number, number, number] = axis === "x" ? [length, height, width] : [width, height, length];
      const offset: [number, number, number] = axis === "x" ? [beside.x + length / 2, height / 2, beside.z + index * beside.step + width / 2] : [beside.x + index * beside.step + width / 2, height / 2, beside.z + length / 2];
      const bar = runtime.Manifold.cube(size, true).translate(offset);
      const result = articulateSolid(runtime, bar, { ...given, axis, clearance, joints: 1, cuts: undefined, start: undefined, end: undefined });
      bar.delete();
      if ("error" in result) {
        last = result.error;
        if (result.error.code === "tooShort" || result.error.code === "tooClose" || result.error.code === "empty") continue;
        break;
      }
      made = result.links;
      break;
    }
    if (!made) {
      strips.forEach((strip) => strip.links.forEach(disposeManifold));
      return { error: last ?? { code: "kernel" } };
    }
    strips.push({ clearance, links: made });
  }
  return strips;
}

/** The test strip's bars as bodies of the scene, named after their clearance (flexiTestSolids). */
export async function flexiTestStrips(source: WorkplaneShape, given: FlexiOptions, width: number, height: number, beside: { x: number; z: number; step: number }, workspace?: FlexiLengthWorkspace): Promise<FlexiTestResult> {
  const created: ManifoldSolid[] = [];
  try {
    const runtime = await getManifoldRuntime();
    const solids = flexiTestSolids(runtime, given, width, height, beside);
    if ("error" in solids) return { strips: null, error: flexiErrorMessage(solids.error, workspace) };
    solids.forEach((strip) => created.push(...strip.links));
    const strips: { clearance: number; links: WorkplaneShape[] }[] = [];
    for (const [index, strip] of solids.entries()) {
      const name = t("flexi.testName", { size: strip.clearance.toLocaleString(numberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
      const links: WorkplaneShape[] = [];
      for (const [number, link] of strip.links.entries()) {
        const shape = splitShapeFromWorldPositions(source, positionsOf(link.getMesh()), createLocalId(`flexi-test-${index + 1}-${number + 1}`), t("flexi.linkName", { name, number: number + 1 }));
        if (!shape) return { strips: null, error: flexiErrorMessage({ code: "empty", joint: number + 1 }) };
        links.push(canonicalizeShape({ ...shape, hidden: false }));
      }
      strips.push({ clearance: strip.clearance, links });
    }
    return { strips };
  } catch (error) {
    return { strips: null, error: flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }) };
  } finally {
    Array.from(new Set(created)).forEach(disposeManifold);
  }
}

/** The size the panel's slider offers for a way of bending, in mm: knuckle, eye, tongue, ring or ball diameter. */
export function flexiSizeRange(bend?: FlexiBend) {
  switch (bend) {
    case "pin":
      return { min: 2 * MIN_PIN_EYE, max: 2 * MAX_PIN_EYE };
    case "chain":
      return { min: 2 * MIN_CHAIN_TONGUE, max: 18 };
    case "rings":
      return { min: MIN_RING_SIZE, max: 40 };
    case "ball":
      return { min: 2 * MIN_BALL, max: 14 };
    case "barrel":
      return { min: 2 * MIN_BARREL, max: 10 };
    default:
      return { min: 2 * MIN_KNUCKLE, max: 2 * MAX_KNUCKLE };
  }
}

/** About how wide and high a body should be where the joints go, in mm, for each way of bending (as the help texts say). */
export function flexiNeeds(bend?: FlexiBend, foldStyle?: FlexiOptions["foldStyle"], barrelCount = 1) {
  switch (bend) {
    case "fold":
      return foldStyle === "living" ? { width: 2, height: LIVING_WEB + 1 } : { width: 15, height: 5 };
    case "chain":
      return { width: 14, height: 7 };
    case "rings":
      return { width: MIN_RING_SIZE, height: MIN_RING_SIZE };
    case "ball":
      return { width: 11, height: 9 };
    case "barrel":
      return { width: 10 * Math.max(1, barrelCount), height: 7 };
    default:
      return { width: 12, height: 6 };
  }
}
