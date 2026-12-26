import { useMemo, useState, type ChangeEvent } from "react";
import { type AxisPosition } from "./commands";
import {
  COMMAND_CHUNK_SIZE,
  compileGcode,
  formatPlanPreview,
  type GcodePlan,
} from "./gcode";
import { formatPosition, formatScaleSummary } from "./machine";

const SAMPLE_PROGRAM = `G21 G90 G17
G0 X0 Y0 Z5
G0 X10 Y0
G1 Z0
G1 X10 Y10
G1 X0 Y10
G1 X0 Y0
G0 Z5
M5
M2
`;

export function GcodePage({
  busy,
  running,
  motionEnabled,
  motionWarn,
  position,
  notice,
  onEnableMotion,
  onDisableMotion,
  onEstop,
  onEstopReset,
  onSetOrigin,
  onClearPosition,
  onRun,
  onStop,
}: {
  busy: boolean;
  running: boolean;
  motionEnabled: boolean;
  motionWarn: string | null;
  position: AxisPosition | null;
  notice: string | null;
  onEnableMotion: () => void;
  onDisableMotion: () => void;
  onEstop: () => void;
  onEstopReset: () => void;
  onSetOrigin: () => void;
  onClearPosition: () => void;
  onRun: (plan: GcodePlan) => void;
  onStop: () => void;
}) {
  const [source, setSource] = useState(SAMPLE_PROGRAM);
  const [plan, setPlan] = useState<GcodePlan | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);

  const previewText = useMemo(
    () => (plan === null ? "" : formatPlanPreview(plan)),
    [plan],
  );

  function compileCurrent(): GcodePlan {
    const next = compileGcode(source, position);
    setPlan(next);
    return next;
  }

  function handlePreview() {
    compileCurrent();
  }

  function handleRun() {
    const next = compileCurrent();
    if (!next.ok) {
      return;
    }
    onRun(next);
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file === undefined) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      setSource(text);
      setFileName(file.name);
      setPlan(null);
    };
    reader.readAsText(file);
  }

  const controlsLocked = busy || running;

  return (
    <>
      <section className="panel">
        <h2>Software position</h2>
        <p className="hint">
          Step size: {formatScaleSummary()}. Edit MM_PER_STEP_X,
          MM_PER_STEP_Y, and MM_PER_STEP_Z in frontend/src/machine.ts after
          measuring each ballscrew. Jogging on the Manual page updates this
          position after you set origin. A failed move or emergency stop
          marks the position unknown.
        </p>
        <p className={position === null ? "motion-status motion-off" : "motion-status motion-on"}>
          {formatPosition(position)}
        </p>
        <div className="hazard-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={controlsLocked}
            onClick={onSetOrigin}
          >
            Set origin here (X0 Y0 Z0)
          </button>
          <button
            type="button"
            className="btn"
            disabled={controlsLocked}
            onClick={onClearPosition}
          >
            Mark position unknown
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>Motion</h2>
        <p className="hint">
          G-code moves are sent as ordinary step commands, so Enable motion
          first.
        </p>
        <p className={motionEnabled ? "motion-status motion-on" : "motion-status motion-off"}>
          {motionEnabled ? "Motion enabled" : "Motion disabled"}
        </p>
        {motionWarn !== null ? <p className="error-banner">{motionWarn}</p> : null}
        <div className="hazard-row">
          <button
            type="button"
            className="btn btn-motion-on"
            disabled={controlsLocked}
            onClick={onEnableMotion}
          >
            Enable motion
          </button>
          <button
            type="button"
            className="btn btn-motion-off"
            disabled={controlsLocked}
            onClick={onDisableMotion}
          >
            Disable motion
          </button>
        </div>
      </section>

      <section className="panel panel-estop">
        <h2>Emergency stop</h2>
        <p className="hint">
          Trigger still sends E. Stop below only stops sending further G-code
          chunks after the current request finishes.
        </p>
        <div className="estop-stack">
          <button
            type="button"
            className="btn btn-estop-trigger"
            onClick={onEstop}
          >
            Emergency stop (E)
          </button>
          <button
            type="button"
            className="btn btn-estop"
            disabled={controlsLocked}
            onClick={onEstopReset}
          >
            Reset emergency stop (R)
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>G-code</h2>
        <p className="hint">
          The page translates G-code into the existing protocol letters, then
          sends those with <code>POST /commands</code> in chunks of{" "}
          {COMMAND_CHUNK_SIZE}. Supported: G0 G1 G2 G3 G4 G17 G18 G19 G20 G21
          G54 G80 G81 G90 G91 G92 G98 G99, M0 M1 M2 M3 M5 M6 M30. F, S, T, and
          coolant codes are ignored with a warning. Spindle M3/M5 still asks
          you to switch it by hand.
        </p>
        <label className="file-load">
          <span>Load file</span>
          <input
            type="file"
            accept=".nc,.gcode,.ngc,.txt,.tap,.cnc"
            disabled={controlsLocked}
            onChange={handleFile}
          />
        </label>
        {fileName !== null ? <p className="hint">Loaded {fileName}</p> : null}
        <textarea
          className="command-input gcode-input"
          rows={12}
          disabled={controlsLocked}
          value={source}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          onChange={(event) => {
            setSource(event.target.value);
            setPlan(null);
          }}
        />
        <div className="hazard-row">
          <button
            type="button"
            className="btn"
            disabled={controlsLocked}
            onClick={handlePreview}
          >
            Preview translation
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={controlsLocked}
            onClick={handleRun}
          >
            Run G-code
          </button>
        </div>
        {running ? (
          <button
            type="button"
            className="btn btn-forced gcode-stop"
            onClick={onStop}
          >
            Stop sending
          </button>
        ) : null}
        {notice !== null ? <p className="manual-banner">{notice}</p> : null}
      </section>

      {plan !== null ? (
        <section className="panel">
          <h2>Translation</h2>
          {plan.errors.length > 0 ? (
            <div className="error-banner">
              {plan.errors.map((issue) => (
                <p key={`e-${issue.line}-${issue.message}`}>
                  Line {issue.line}: {issue.message}
                </p>
              ))}
            </div>
          ) : (
            <p className="hint">
              {plan.stepCount} step command{plan.stepCount === 1 ? "" : "s"},{" "}
              {plan.sendChunks} API chunk{plan.sendChunks === 1 ? "" : "s"}.
              End position: {formatPosition(plan.endPosition)}.
            </p>
          )}
          {plan.warnings.length > 0 ? (
            <div className="manual-banner">
              {plan.warnings.map((issue) => (
                <p key={`w-${issue.line}-${issue.message}`}>
                  Line {issue.line}: {issue.message}
                </p>
              ))}
            </div>
          ) : null}
          {plan.ok ? <pre className="gcode-preview">{previewText}</pre> : null}
        </section>
      ) : null}
    </>
  );
}
