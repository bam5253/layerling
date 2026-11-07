"use client";

import { GuideHelpLink } from "@/components/GuideHelpLink";
import { MovableToolPanel } from "@/components/workplane/MovableToolPanel";
import { Check, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { EdgeModifierSlider } from "@/components/workplane/EdgeModifierPanel";
import { flexiMaxSwing, MAX_FLEXI_CLEARANCE, MAX_FLEXI_JOINTS, MIN_FLEXI_CLEARANCE, MIN_FLEXI_SWING, type FlexiBend, type FlexiCut } from "@/lib/flexiJoints";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/useLanguage";
import { useState } from "react";
import { displayToMillimeters, formatMeasurementNumber, lengthDisplayUnit, millimetersToDisplay, parseMeasurementInput } from "@/lib/measurementUnits";
import type { WorkplaneWorkspaceSettings } from "@/types/layerling";

/** What the panel edits: the axis ("auto" is the body's longer side), the joints, and the knuckle's size and the end links when not left to the tool. */
export type FlexiToolSettings = {
  axis: "auto" | "x" | "z";
  bend: FlexiBend;
  joints: number;
  clearance: number;
  swing: number;
  autoSize: boolean;
  size: number;
  evenLinks: boolean;
  start: number;
  end: number;
  /** The joints placed by hand (in place of the count and the ends), each perhaps with its own way of bending. */
  byHand: boolean;
  cuts: FlexiCut[];
};

/** What the preview found for each joint, in the order of the joints along the body. */
export type FlexiPanelPreview = {
  joints: readonly { at: number; problem: string | null; warning: string | null }[];
  error: string | null;
  fewer: boolean;
  checking: boolean;
};

const AXES: readonly FlexiToolSettings["axis"][] = ["auto", "x", "z"];
const BENDS: readonly FlexiBend[] = ["side", "pin", "fold", "chain", "rings"];

/**
 * Flexi joints (Liane's mail, 29.10.2026): a flat body cut into links along its length, with a joint printed in place
 * at every cut, so the links swing to the sides - a fish, a snake or a dragon of one's own drawing; or swing wider on a
 * pin through an eye, as the legs of a flexi animal do; or fold up and down, as the bands of a flexi keychain do
 * (Michael's mail, 01.11.2026); or hang together like a chain, turning both ways, as the body of a flexi animal does,
 * or on rings hooked through each other, as a real chain does.
 */
export function FlexiPanel({
  targetName,
  settings,
  length,
  workspace,
  busy,
  error,
  preview,
  onChange,
  onAddJoint,
  onApply,
  onCancel,
}: {
  targetName: string;
  settings: FlexiToolSettings;
  /** The body's length along the chosen axis, in mm: as far as the first and the last joint can lie from its ends. */
  length: number;
  workspace: WorkplaneWorkspaceSettings;
  busy: boolean;
  error: string | null;
  preview: FlexiPanelPreview | null;
  onChange: (patch: Partial<FlexiToolSettings>) => void;
  /** Adds a joint where the joints are farthest apart. */
  onAddJoint: () => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  useLanguage();
  const title = t("flexi.title");
  const endMax = Math.max(1, Math.round(length / 2));
  const fold = settings.bend === "fold";
  const pin = settings.bend === "pin";
  const chain = settings.bend === "chain";
  const rings = settings.bend === "rings";
  return (
    <MovableToolPanel className="edge-modifier-panel shell-panel offset-panel flexi-panel" ariaLabel={title}>
      {(handleProps) => (<>
      <div className="edge-modifier-header movable" title={t("panel.moveHint")} {...handleProps}>
        <div>
          <strong>{title}</strong>
          <span>{t("flexi.subtitle")}</span>
        </div>
        <div className="panel-header-actions">
          <GuideHelpLink section="flexi" />
          <button type="button" aria-label={t("flexi.cancel")} onClick={onCancel}><X size={20} /></button>
        </div>
      </div>

      <div className="edge-modifier-target">
        <strong>{targetName}</strong>
        <span>{t(fold ? "flexi.helpFold" : pin ? "flexi.helpPin" : chain ? "flexi.helpChain" : rings ? "flexi.helpRings" : "flexi.help")}</span>
      </div>

      <div className="edge-modifier-field shell-openings" role="radiogroup" aria-label={t("flexi.axis")}>
        <span>{t("flexi.axis")}</span>
        <div className="shell-opening-options">
          {AXES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={settings.axis === option}
              className={settings.axis === option ? "active" : ""}
              disabled={busy}
              onClick={() => onChange({ axis: option })}
            >
              {t(`flexi.axis.${option}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="edge-modifier-field shell-openings" role="radiogroup" aria-label={t("flexi.bend")}>
        <span>{t("flexi.bend")}</span>
        <div className="shell-opening-options">
          {BENDS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={settings.bend === option}
              className={settings.bend === option ? "active" : ""}
              disabled={busy}
              onClick={() => onChange({ bend: option })}
            >
              {t(`flexi.bend.${option}`)}
            </button>
          ))}
        </div>
      </div>

      <label className="edge-modifier-field offset-copy">
        <input type="checkbox" checked={settings.byHand} disabled={busy} onChange={(event) => onChange({ byHand: event.target.checked })} />
        <span>{t("flexi.byHand")}</span>
      </label>
      {settings.byHand ? (
        <div className="flexi-joint-list">
          <span className="shell-openings-summary">{t("flexi.byHandHint")}</span>
          {settings.cuts.length ? null : <span className="shell-openings-summary">{t("flexi.noJoints")}</span>}
          {settings.cuts.map((cut, index) => {
            const found = preview?.joints[index];
            const note = found?.problem ?? found?.warning ?? null;
            const setCut = (patch: Partial<FlexiCut>) => onChange({ cuts: settings.cuts.map((entry, place) => (place === index ? { ...entry, ...patch } : entry)) });
            return (
              <div key={index} className={`flexi-joint-row ${found?.problem ? "bad" : found?.warning ? "warn" : ""}`}>
                <div className="flexi-joint-fields">
                  <strong>{t("flexi.joint", { joint: index + 1 })}</strong>
                  <FlexiJointAtField
                    label={t("flexi.jointAt", { joint: index + 1 })}
                    value={cut.at}
                    max={length}
                    workspace={workspace}
                    disabled={busy}
                    // Back in order along the body once typed, so the joints keep their numbers from the start.
                    onCommit={(at) => onChange({ cuts: settings.cuts.map((entry, place) => (place === index ? { ...entry, at } : entry)).sort((a, b) => a.at - b.at) })}
                  />
                  <select
                    aria-label={t("flexi.jointBend", { joint: index + 1 })}
                    value={cut.bend ?? settings.bend}
                    disabled={busy}
                    onChange={(event) => {
                      const own = event.currentTarget.value as FlexiBend;
                      setCut({ bend: own === settings.bend ? undefined : own });
                    }}
                  >
                    {BENDS.map((option) => <option key={option} value={option}>{t(`flexi.bend.${option}`)}</option>)}
                  </select>
                  <button
                    type="button"
                    className="flexi-joint-remove"
                    aria-label={t("flexi.removeJoint", { joint: index + 1 })}
                    title={t("flexi.removeJoint", { joint: index + 1 })}
                    disabled={busy}
                    onClick={() => onChange({ cuts: settings.cuts.filter((_, place) => place !== index) })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                {note ? <span className="flexi-joint-note">{note}</span> : null}
              </div>
            );
          })}
          <button type="button" className="secondary flexi-joint-add" disabled={busy || settings.cuts.length >= MAX_FLEXI_JOINTS} onClick={onAddJoint}>
            <Plus size={15} />
            {t("flexi.addJoint")}
          </button>
        </div>
      ) : (
      <EdgeModifierSlider
        label={t("flexi.joints")}
        value={settings.joints}
        min={1}
        max={MAX_FLEXI_JOINTS}
        step={1}
        workspace={workspace}
        disabled={busy}
        onChange={(value) => onChange({ joints: Math.round(value) })}
      />
      )}

      <EdgeModifierSlider
        label={t("flexi.clearance")}
        value={settings.clearance}
        min={MIN_FLEXI_CLEARANCE}
        max={MAX_FLEXI_CLEARANCE}
        step={0.05}
        workspace={workspace}
        length
        disabled={busy}
        onChange={(value) => onChange({ clearance: value })}
      />
      <span className="shell-openings-summary">{t("flexi.clearanceHint")}</span>

      <EdgeModifierSlider
        label={t(fold ? "flexi.fold" : "flexi.swing")}
        value={settings.swing}
        min={MIN_FLEXI_SWING}
        max={flexiMaxSwing(settings.bend)}
        step={1}
        unit="°"
        workspace={workspace}
        disabled={busy}
        onChange={(value) => onChange({ swing: value })}
      />

      {fold ? null : (
        <label className="edge-modifier-field offset-copy">
          <input type="checkbox" checked={settings.autoSize} disabled={busy} onChange={(event) => onChange({ autoSize: event.target.checked })} />
          <span>{t("flexi.autoSize")}</span>
        </label>
      )}
      {fold || settings.autoSize ? null : (
        <EdgeModifierSlider
          label={t(pin ? "flexi.pinSize" : chain ? "flexi.chainSize" : rings ? "flexi.ringsSize" : "flexi.size")}
          value={settings.size}
          min={4}
          max={30}
          step={0.5}
          workspace={workspace}
          length
          disabled={busy}
          onChange={(value) => onChange({ size: value })}
        />
      )}

      {settings.byHand ? null : (<>
      <label className="edge-modifier-field offset-copy">
        <input type="checkbox" checked={settings.evenLinks} disabled={busy} onChange={(event) => onChange({ evenLinks: event.target.checked })} />
        <span>{t("flexi.evenLinks")}</span>
      </label>
      {settings.evenLinks ? null : (<>
        <EdgeModifierSlider
          label={t("flexi.start")}
          value={Math.min(settings.start, endMax)}
          min={1}
          max={endMax}
          step={0.5}
          workspace={workspace}
          length
          disabled={busy}
          onChange={(value) => onChange({ start: value })}
        />
        <EdgeModifierSlider
          label={t("flexi.end")}
          value={Math.min(settings.end, endMax)}
          min={1}
          max={endMax}
          step={0.5}
          workspace={workspace}
          length
          disabled={busy}
          onChange={(value) => onChange({ end: value })}
        />
      </>)}
      </>)}
      <FlexiPreviewSummary preview={preview} byHand={settings.byHand} count={settings.byHand ? settings.cuts.length : null} />

      {error ? <div className="edge-modifier-error" role="alert">{error}</div> : null}
      <div className="edge-modifier-footer">
        <button type="button" className="secondary" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" className="primary" disabled={busy} onClick={onApply}>
          {busy ? <LoaderCircle className="edge-modifier-spinner" size={17} /> : <Check size={17} />}
          {busy ? t("flexi.working") : t("flexi.apply")}
        </button>
      </div>
      </>)}
    </MovableToolPanel>
  );
}

/** How the joints fit, as the preview drawn on the body found: all, or which do not and why. */
function FlexiPreviewSummary({ preview, byHand, count }: { preview: FlexiPanelPreview | null; byHand: boolean; count: number | null }) {
  if (!preview) return null;
  if (preview.checking) return <span className="shell-openings-summary flexi-preview-status">{t("flexi.checking")}</span>;
  if (preview.error) return <div className="edge-modifier-error" role="status">{preview.error}</div>;
  const joints = preview.joints;
  if (!joints.length || (count !== null && count !== joints.length)) return null;
  const misfits = joints.filter((joint) => joint.problem);
  // By hand, each row says what is wrong with its joint; spread along the body, the problems are listed here.
  const notes = byHand ? [] : joints.map((joint) => joint.problem ?? joint.warning).filter((note): note is string => Boolean(note));
  return (
    <div className="flexi-preview-status" role="status">
      <span className={`shell-openings-summary ${misfits.length ? "bad" : ""}`}>
        {misfits.length ? t("flexi.jointsMisfit", { count: misfits.length, joints: joints.length }) : t("flexi.jointsFit", { joints: joints.length })}
      </span>
      {preview.fewer ? <span className="shell-openings-summary">{t("flexi.fewer", { joints: joints.length })}</span> : null}
      {notes.map((note, index) => <span key={index} className="flexi-joint-note">{note}</span>)}
    </div>
  );
}

/**
 * A joint's distance from the body's start: a text field read as the other measure fields are (comma or point,
 * fractions, sums; #210), in the design's unit, taken when left or on Enter, Escape keeping the value.
 */
function FlexiJointAtField({ label, value, max, workspace, disabled, onCommit }: {
  label: string;
  value: number;
  max: number;
  workspace: WorkplaneWorkspaceSettings;
  disabled: boolean;
  onCommit: (at: number) => void;
}) {
  const shown = formatMeasurementNumber(millimetersToDisplay(value, workspace), workspace.accuracy);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const typed = parseMeasurementInput(draft);
    setDraft(null);
    if (!Number.isFinite(typed)) return;
    const at = Math.min(Math.max(0, displayToMillimeters(typed, workspace)), max);
    if (Math.abs(at - value) > 1e-9) onCommit(at);
  };
  return (
    <>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? shown}
        disabled={disabled}
        onFocus={(event) => {
          setDraft(shown);
          event.currentTarget.select();
        }}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <span>{lengthDisplayUnit(workspace).label}</span>
    </>
  );
}
