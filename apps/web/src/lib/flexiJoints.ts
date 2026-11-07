import type { ManifoldToplevel, Mat4 } from "manifold-3d";
import { disposeManifold, targetsToManifoldSolid } from "@/lib/editorBooleans";
import { getManifoldRuntime, type ManifoldSolid } from "@/lib/editorMeshCore";
import { t } from "@/lib/i18n";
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
export type FlexiBend = "side" | "fold" | "pin" | "chain" | "rings";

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
  clearance: number;
  swing: number;
  size?: number;
  start?: number;
  end?: number;
};

/**
 * A joint placed by hand: how far from the body's start along the axis it lies, in mm, and its own way of bending (left
 * out: the options' bend), so one body can have links like a chain down its middle and pins at its legs.
 */
export type FlexiCut = { at: number; bend?: FlexiBend };

const FLEXI_BENDS: readonly FlexiBend[] = ["side", "fold", "pin", "chain", "rings"];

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
  return bend === "fold" ? MAX_FLEXI_FOLD : bend === "pin" ? MAX_FLEXI_PIN_SWING : bend === "chain" ? MAX_FLEXI_CHAIN_SWING : MAX_FLEXI_SWING;
}

/** The swing (or fold) a way of bending starts with, in degrees. */
export function flexiDefaultSwing(bend?: FlexiBend) {
  if (bend === "rings") return DEFAULT_FLEXI_RINGS_SWING;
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
  }
  const joints = finiteNumber(value?.joints);
  if (joints !== null && joints >= 1) result.joints = clamp(Math.round(joints), 1, MAX_FLEXI_JOINTS);
  const clearance = finiteNumber(value?.clearance);
  if (clearance !== null) result.clearance = clamp(clearance, MIN_FLEXI_CLEARANCE, MAX_FLEXI_CLEARANCE);
  const swing = finiteNumber(value?.swing);
  if (swing !== null) result.swing = clamp(swing, MIN_FLEXI_SWING, flexiMaxSwing(result.bend));
  const size = finiteNumber(value?.size);
  if (size !== null && size > 0) result.size = clamp(size, 2 * MIN_KNUCKLE, 2 * MAX_KNUCKLE);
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
        return at === null ? null : { at, ...(own && own !== (result.bend ?? "side") ? { bend: own } : {}) };
      })
      .filter((cut): cut is FlexiCut => cut !== null)
      .sort((a, b) => a.at - b.at)
      .slice(0, MAX_FLEXI_JOINTS);
    if (cuts.length) result.cuts = cuts;
  }
  return result;
}

/** The options one joint is made with: its own way of bending, the swing kept within what that allows, the size only for the main way. */
export function flexiCutOptions(options: FlexiOptions, bend: FlexiBend): FlexiOptions {
  if (bend === (options.bend ?? "side")) return { ...options, bend };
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

/** The A side of a joint (towards -u): its side of the V beyond the socket's ring, the knuckle and the neck. */
function jointSideA(runtime: ManifoldToplevel, plan: FlexiJointPlan, clearance: number, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const track = <T extends { delete?: () => void }>(value: T) => {
    created.push(value);
    return value;
  };
  const half = Math.PI / 2 - plan.swing / 2;
  // Each side's edges lie half the clearance off the V's rays, so the apex moves along the axis.
  const shift = clearance / 2 / Math.sin(half);
  const ray = (from: [number, number], angle: number, length: number): [number, number] => [from[0] + length * Math.cos(angle), from[1] + length * Math.sin(angle)];
  const sector = (apex: [number, number], middle: number, spread: number, length: number) => prism(runtime, [apex, ray(apex, middle - spread, length), ray(apex, middle, length), ray(apex, middle + spread, length)], low, high, created);

  const sideA = sector([plan.u - shift, plan.v], Math.PI, half, far);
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

  const a = jointSideA(runtime, plan, clearance, low, high, far, created);

  const sideB = sector([plan.u + shift, plan.v], 0, half, far);
  const disc = track(runtime.CrossSection.circle(plan.ring, 96));
  const ringRaised = track(disc.extrude(high - low));
  const ringColumn = track(ringRaised.translate([plan.u, plan.v, low]));
  const opening = sector(pivot, Math.PI, plan.opening, 2 * plan.ring + 2);
  const ring = track(ringColumn.subtract(opening));
  const socket = knuckleColumn(runtime, plan, coneGap(clearance), low, high, created);
  const joined = track(runtime.Manifold.union([sideB, ring]));
  const b = track(joined.subtract(socket));
  return { a, b };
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
  const lean = Math.max(previous.top - previous.bottom, next.top - next.bottom) * Math.tan(Math.max(previous.swing, next.swing) / 2);
  return previous.radius + next.radius + 2 * clearance + 0.5 + lean;
}

/**
 * The folding hinges for a body in the joint frame: each sized to the body's height at its cut, with its knuckles across
 * the width the body has there (the narrowest of where the knuckles reach to either side); or why they do not fit.
 */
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
    const tall = flexiFoldProfile(height, options.clearance);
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
    const plan: FlexiFoldPlan = { u, w: (site.bottom + site.top) / 2, bottom: site.bottom, top: site.top, ...profile, bounds, swing: (options.swing * Math.PI) / 180 };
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
  const wedge = (apex: [number, number], middle: number) => across([apex, ray(apex, middle - half), ray(apex, middle), ray(apex, middle + half)], -far, far);
  const sideA = wedge([plan.u - shift, plan.w], Math.PI);
  const sideB = wedge([plan.u + shift, plan.w], 0);
  const clear = rod(-far, far, plan.radius + clearance, plan.radius + clearance);
  const box = (v0: number, v1: number) => across([[plan.u - far, low], [plan.u + far, low], [plan.u + far, high], [plan.u - far, high]], v0, v1);

  const edges = [-far, ...plan.bounds, far];
  const knucklesA: ManifoldSolid[] = [];
  const knucklesB: ManifoldSolid[] = [];
  const pins: ManifoldSolid[] = [];
  const sockets: ManifoldSolid[] = [];
  const gap = coneGap(clearance);
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const v0 = index === 0 ? edges[index] : edges[index] + clearance / 2;
    const v1 = index + 2 === edges.length ? edges[index + 1] : edges[index + 1] - clearance / 2;
    const ownSide = index % 2 === 0 ? sideA : sideB;
    const knuckle = track(track(runtime.Manifold.union([ownSide, rod(v0, v1, plan.radius, plan.radius)])).intersect(box(v0, v1)));
    (index % 2 === 0 ? knucklesA : knucklesB).push(knuckle);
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
  return { a, b };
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
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, eye, post, tongue: profile.tongue, ring, swing };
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

  const sideA = sector([plan.u - shift, plan.v], Math.PI);
  const sideB = sector([plan.u + shift, plan.v], 0);
  const clear = column(plan.ring, low, high);
  const disc = column(plan.eye, low, high);

  const outerA = track(sideA.subtract(clear));
  const window = column(plan.post + clearance, low, high);
  const eyeBand = slab(lowerTop + clearance, upperBottom - clearance);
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
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, w: site.bottom + flexiChainAxisHeight(tongue, height), tongue, bar, ...measures };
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
    while (size >= MIN_RING_SIZE - 1e-9) {
      const measures = flexiRingMeasures(size, options.clearance, options.swing);
      if (!measures) break;
      const w = site.bottom + size / 2;
      // Where each leg goes into its body, the body must be there round it.
      const reach = measures.gap / 2 + measures.embed - measures.tube;
      const ends: [number, number, number][] = [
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
        plan = { u, v: site.v, bottom: site.bottom, top: site.top, w, size, ...measures };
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
function ringSides(runtime: ManifoldToplevel, plan: FlexiRingPlan, far: number, created: { delete?: () => void }[]) {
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
 * How many ring pairs a body `length` long gets when none are asked for, the rings as large as `size` (the body's height,
 * or its width if that is less) allows.
 */
export function automaticRingJoints(length: number, size: number, clearance = FLEXI_DEFAULTS.clearance, swing = DEFAULT_FLEXI_RINGS_SWING) {
  const measures = flexiRingMeasures(Math.max(MIN_RING_SIZE, size), clearance, swing);
  if (!measures) return 1;
  const spacing = measures.gap + 2 * measures.embed + 1 + 2 * measures.tube;
  return clamp(Math.floor(length / spacing) - 1, 1, 15);
}

/** One joint's plan, with its way of bending. */
export type FlexiAnyPlan =
  | { bend: "side"; plan: FlexiJointPlan }
  | { bend: "fold"; plan: FlexiFoldPlan }
  | { bend: "pin"; plan: FlexiPinPlan }
  | { bend: "chain"; plan: FlexiChainPlan }
  | { bend: "rings"; plan: FlexiRingPlan };

export type FlexiResult = { links: ManifoldSolid[]; joints: FlexiAnyPlan[]; plans: FlexiJointPlan[]; folds: FlexiFoldPlan[]; pins: FlexiPinPlan[]; chains: FlexiChainPlan[]; rings: FlexiRingPlan[] } | { error: FlexiError };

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
            : planJoints(runtime, local, [u], own, low, high, far, created, joint === 1);
  if ("code" in planned) return "joint" in planned ? { ...planned, joint } : planned;
  return { bend, plan: planned[0] } as FlexiAnyPlan;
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
    default:
      return flexiMinimumSpacing(previous.plan, next.plan as FlexiJointPlan | FlexiPinPlan, clearance);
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

/**
 * Every joint planned, each on its own, and each checked against the one before it: a plan, or why it does not fit. A
 * joint too close to the one before is marked, not the one before.
 */
function planAll(runtime: ManifoldToplevel, local: ManifoldSolid, sites: readonly { u: number; bend: FlexiBend }[], options: FlexiOptions, low: number, high: number, far: number, created: { delete?: () => void }[]) {
  const planned: (FlexiAnyPlan | FlexiError)[] = sites.map((site, index) => planOne(runtime, local, site.u, site.bend, options, low, high, far, created, index + 1));
  for (let index = 1; index < planned.length; index += 1) {
    const previous = planned[index - 1];
    const next = planned[index];
    if ("code" in previous || "code" in next) continue;
    const need = flexiSpacing(previous, next, options.clearance);
    if (next.plan.u - previous.plan.u < need) planned[index] = { code: "tooClose", joint: index + 1, value: need };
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
      return ringSides(runtime, joint.plan, far, created);
    default:
      return jointSides(runtime, joint.plan, clearance, low, high, far, created);
  }
}

/** Pieces of a link smaller than this (in mm³) are crumbs of the cut, dropped; larger ones would fall out once printed. */
const LOOSE_CRUMB = 0.5;

/** The body in the joint frame and where its joints go, as `given` asks: by hand, or spread along it. */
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
            : automaticFlexiJoints(length, width, options.clearance, options.swing);
  /** The joints' places for `count` joints spread along the body, or null where they do not fit along it. */
  const spread = (count: number) => {
    const positions = flexiJointPositions(bounds.min[0], bounds.max[0], count, options.start, options.end);
    if (positions.some((u) => u <= bounds.min[0] + 1 || u >= bounds.max[0] - 1) || positions.some((u, index) => index > 0 && u <= positions[index - 1])) return null;
    return positions.map((u) => ({ u, bend }));
  };
  const placed = options.cuts?.length ? options.cuts.map((cut) => ({ u: bounds.min[0] + cut.at, bend: cut.bend ?? bend })) : null;
  return { axis, options, frame, local, bounds, length, low, high, far, bend, automaticCount, spread, placed };
}

/** The first joint placed by hand that lies off the body's ends (counted from 1), or 0. */
function placedOutside(placed: readonly { u: number }[], bounds: { min: number[] | readonly number[]; max: number[] | readonly number[] }) {
  const index = placed.findIndex((site) => site.u <= bounds.min[0] + 1 || site.u >= bounds.max[0] - 1);
  return index + 1;
}

/**
 * Cuts a closed body (in the scene's coordinates) into links with a joint between each two, as `options` asks. The
 * links come back in the scene's coordinates, from the body's start along the axis to its end; the caller frees them.
 * Without a joint count, fewer joints are tried when the ones the size suggests lie too close. A link that would fall
 * apart, because a cut runs through a part of the body beside the joint as well, is refused.
 */
export function articulateSolid(runtime: ManifoldToplevel, body: ManifoldSolid, given: FlexiOptions): FlexiResult {
  const created: { delete?: () => void }[] = [];
  // The links are the caller's once they are handed back; until then a failure or a link that came out empty frees them.
  const links: ManifoldSolid[] = [];
  let handedOver = false;
  try {
    const setup = flexiSetup(body, given, created);
    const { options, frame, local, bounds, low, high, far, placed } = setup;
    let joints: FlexiAnyPlan[];
    if (placed) {
      const outside = placedOutside(placed, bounds);
      if (outside) return { error: { code: "outside", joint: outside } };
      const planned = planAll(runtime, local, placed, options, low, high, far, created);
      const failed = planned.find((entry): entry is FlexiError => "code" in entry);
      if (failed) return { error: failed };
      joints = planned as FlexiAnyPlan[];
    } else {
      let count = options.joints ?? setup.automaticCount();
      for (;;) {
        const sites = setup.spread(count);
        if (!sites) return { error: { code: "tooShort" } };
        const planned = planAll(runtime, local, sites, options, low, high, far, created);
        const failed = planned.find((entry): entry is FlexiError => "code" in entry);
        if (!failed) {
          joints = planned as FlexiAnyPlan[];
          break;
        }
        if (failed.code !== "tooClose" || options.joints !== undefined || count <= 1) return { error: failed };
        count -= 1;
      }
    }

    // Each joint's two sides: the regions of the links before and after it, and for ring links the rings added to them.
    const sides = joints.map((joint) => sidesOf(runtime, joint, options.clearance, low, high, far, created));
    for (let index = 0; index <= joints.length; index += 1) {
      const before = index > 0 ? sides[index - 1].b : null;
      const after = index < joints.length ? sides[index].a : null;
      let region = before ?? after;
      if (before && after) {
        region = before.intersect(after);
        created.push(region);
      }
      const cut = local.intersect(region as ManifoldSolid);
      created.push(cut);
      if (cut.status() !== "NoError" || cut.volume() <= 1e-3) return { error: { code: "empty", joint: index + 1 } };
      const added = [index > 0 ? sides[index - 1].addB : undefined, index < joints.length ? sides[index].addA : undefined].filter((part): part is ManifoldSolid => Boolean(part));
      let link = added.length ? runtime.Manifold.union([cut, ...added]) : cut;
      created.push(link);
      if (link.status() !== "NoError") return { error: { code: "empty", joint: index + 1 } };
      // A cut through a part of the body beside the joint leaves pieces of it with nothing to hold them.
      const pieces = link.decompose();
      created.push(...pieces);
      if (pieces.length > 1) {
        const ordered = [...pieces].sort((first, second) => second.volume() - first.volume());
        const loose = ordered.slice(1).filter((piece) => piece.volume() > LOOSE_CRUMB);
        if (loose.length) {
          const box = loose[0].boundingBox();
          return { error: { code: "loose", joint: index + 1, value: loose.length + 1, from: box.min[0] - bounds.min[0], to: box.max[0] - bounds.min[0] } };
        }
        link = ordered[0];
      }
      links.push(link.transform(toWorld(frame)));
    }
    handedOver = true;
    const of = <B extends FlexiBend>(bend: B) => joints.filter((joint) => joint.bend === bend).map((joint) => joint.plan) as Extract<FlexiAnyPlan, { bend: B }>["plan"][];
    return { links, joints, plans: of("side"), folds: of("fold"), pins: of("pin"), chains: of("chain"), rings: of("rings") };
  } catch (error) {
    return { error: { code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") } };
  } finally {
    Array.from(new Set(handedOver ? created : [...created, ...links])).forEach(disposeManifold);
  }
}

/** One joint as the preview shows it, in the scene's coordinates. */
export type FlexiPreviewJoint = {
  /** How far from the body's start along the axis, in mm, and its way of bending. */
  at: number;
  bend: FlexiBend;
  /** Why it cannot be made (then it is drawn red), and what to look out for though it can (drawn amber). */
  problem: string | null;
  warning: string | null;
  /** The middle of the body's cross-section at the cut, and how wide and high that is. */
  centre: [number, number, number];
  width: number;
  height: number;
  /** Where the joint itself is, and how far round it it reaches in the plate's plane (0 for a folding hinge). */
  joint: [number, number, number];
  radius: number;
};

export type FlexiPreview = {
  axis: FlexiAxis;
  /** The axis as a direction in the scene, and where the body starts along it (scene coordinate) and how long it is. */
  normal: [number, number, number];
  start: number;
  length: number;
  joints: FlexiPreviewJoint[];
  /** Why no joints can go anywhere (then there are none), or null. */
  error: string | null;
  /** Fewer joints than the size first suggested, as the ones it suggested lie too close. */
  fewer: boolean;
};

/** Cross-section pieces smaller than this (in mm²) at a cut are left out of counting the parts it crosses. */
const CROSSED_PART = 1;

/**
 * Where the joints would go and whether each fits, without making the links: for the preview drawn on the body while the
 * panel's numbers change. Every joint is checked on its own, so the preview can mark each one that does not fit.
 */
export function previewSolid(runtime: ManifoldToplevel, body: ManifoldSolid, given: FlexiOptions): FlexiPreview {
  const created: { delete?: () => void }[] = [];
  try {
    const setup = flexiSetup(body, given, created);
    const { axis, options, frame, local, bounds, length, low, high, far, placed } = setup;
    const normal = frame.along;
    const start = bounds.min[0];
    const empty = (error: string | null): FlexiPreview => ({ axis, normal, start, length, joints: [], error, fewer: false });
    let sites = placed;
    let planned: (FlexiAnyPlan | FlexiError)[] = [];
    let fewer = false;
    if (sites) {
      planned = planAll(runtime, local, sites, options, low, high, far, created);
    } else {
      let count = options.joints ?? setup.automaticCount();
      const first = count;
      for (;;) {
        sites = setup.spread(count);
        if (!sites) return empty(flexiErrorMessage({ code: "tooShort" }));
        planned = planAll(runtime, local, sites, options, low, high, far, created);
        const close = planned.some((entry) => "code" in entry && entry.code === "tooClose");
        if (!close || options.joints !== undefined || count <= 1) break;
        count -= 1;
      }
      fewer = count < first;
    }
    const alongUp = local.transform(ALONG_UP);
    created.push(alongUp);
    const world = (u: number, v: number, w: number): [number, number, number] => [
      u * frame.along[0] + v * frame.side[0],
      w,
      u * frame.along[2] + v * frame.side[2],
    ];
    const joints = (sites ?? []).map((site, index): FlexiPreviewJoint => {
      const section = alongUp.slice(site.u);
      created.push(section);
      const parts = section.decompose();
      created.push(...parts);
      const crossed = parts.filter((part) => part.area() > CROSSED_PART).length;
      const box = section.isEmpty() ? null : (section.bounds() as Rect);
      const vMid = box ? (box.min[0] + box.max[0]) / 2 : 0;
      const wMid = box ? (box.min[1] + box.max[1]) / 2 : 0;
      const entry = planned[index];
      const at = site.u - start;
      const outside = site.u <= bounds.min[0] + 1 || site.u >= bounds.max[0] - 1;
      const problem = outside ? flexiErrorMessage({ code: "outside", joint: index + 1 }) : entry && "code" in entry ? flexiErrorMessage(entry) : null;
      const plan = entry && !("code" in entry) ? entry : null;
      const jointV = plan && "v" in plan.plan ? plan.plan.v : vMid;
      const jointW = plan ? ("w" in plan.plan ? plan.plan.w : (plan.plan.bottom + plan.plan.top) / 2) : wMid;
      const radius = !plan ? 0 : plan.bend === "side" || plan.bend === "chain" ? plan.plan.ring : plan.bend === "pin" ? plan.plan.eye : plan.bend === "rings" ? plan.plan.size / 2 : 0;
      return {
        at,
        bend: site.bend,
        problem,
        warning: !problem && crossed > 1 ? t("flexi.warning.crossed", { joint: index + 1, parts: crossed }) : null,
        centre: world(site.u, vMid, wMid),
        width: box ? box.max[0] - box.min[0] : 0,
        height: box ? box.max[1] - box.min[1] : 0,
        joint: world(site.u, jointV, jointW),
        radius,
      };
    });
    return { axis, normal, start, length, joints, error: null, fewer };
  } catch (error) {
    const box = body.boundingBox();
    const axis = given.axis ?? (box.max[0] - box.min[0] >= box.max[2] - box.min[2] ? "x" : "z");
    return { axis, normal: frameFor(axis).along, start: 0, length: 0, joints: [], error: flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }), fewer: false };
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
export async function previewFlexiShapes(targets: readonly WorkplaneShape[], given: FlexiOptions): Promise<FlexiPreview> {
  const created: ManifoldSolid[] = [];
  const failed = (error: string): FlexiPreview => ({ axis: given.axis ?? "x", normal: [1, 0, 0], start: 0, length: 0, joints: [], error, fewer: false });
  try {
    const runtime = await getManifoldRuntime();
    const built = flexiBody(runtime, targets, created);
    if ("error" in built) return failed(built.error);
    return previewSolid(runtime, built.body, given);
  } catch (error) {
    return failed(flexiErrorMessage({ code: "kernel", message: error instanceof Error ? error.message : String(error ?? "") }));
  } finally {
    Array.from(new Set(created)).forEach(disposeManifold);
  }
}
