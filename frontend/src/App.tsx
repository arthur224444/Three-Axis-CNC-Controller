import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  fetchHealth,
  fetchUartLogs,
  postBatchCommands,
  postSingleCommand,
  postUartLogStart,
  type CommandResult,
  type HealthStatus,
  type UartLogReadResult,
} from "./api";
import {
  ESTOP_RESET,
  ESTOP_TRIGGER,
  FORCED,
  JOG,
  MOTION_DISABLE,
  MOTION_ENABLE,
  NOOP,
  PROTOCOL_ALPHABET,
  SPINDLE_OFF,
  SPINDLE_ON,
  STEP_LETTERS,
  applyMotionLetters,
  axisPairs,
  containsStepCommand,
  findInvalidCommandChar,
  motionEnabledAfter,
  splitManualSpindle,
  type AxisPosition,
  type CommandDef,
} from "./commands";
import { GcodePage } from "./GcodePage";
import {
  chunkCommands,
  planNeedsMotion,
  type GcodePlan,
} from "./gcode";
import { formatPosition, formatScaleSummary } from "./machine";
import { clearPassphrase, loadPassphrase, savePassphrase } from "./passphrase";

type Page = "manual" | "gcode";

function pageFromHash(): Page {
  return window.location.hash === "#gcode" ? "gcode" : "manual";
}

const HEALTH_POLL_MS = 4000;
const MOTION_REQUIRED = "You need to press Enable motion first.";
const UART_LOG_LINE_OPTIONS = [
  { value: 2000, label: "2,000 lines" },
  { value: 5000, label: "5,000 lines" },
  { value: 10000, label: "10,000 lines" },
  { value: 20000, label: "20,000 lines" },
  { value: 50000, label: "50,000 lines" },
  { value: 0, label: "All lines" },
] as const;

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard !== undefined && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the textarea path used on plain HTTP LAN pages.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
  }
}

function healthClass(health: HealthStatus | null, unreachable: boolean): string {
  if (unreachable || health === null) {
    return "health health-unknown";
  }
  if (health.status === "degraded") {
    return "health health-degraded";
  }
  return "health health-ok";
}

function healthLabel(health: HealthStatus | null, unreachable: boolean): string {
  if (unreachable) {
    return "API unreachable";
  }
  if (health === null) {
    return "Checking connection…";
  }
  if (health.simulator) {
    return `Simulator · ${health.status}`;
  }
  if (health.serial_open) {
    return `Serial open · ${health.port}`;
  }
  return `Degraded · ${health.port}`;
}

function PassphraseGate({
  error,
  onUnlock,
}: {
  error: string | null;
  onUnlock: () => void;
}) {
  const [value, setValue] = useState("");

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value;
    if (trimmed === "") {
      return;
    }
    savePassphrase(trimmed);
    setValue("");
    onUnlock();
  }

  return (
    <main className="gate">
      <h1>CNC Controller</h1>
      <p className="gate-note">
        Enter the CNC API passphrase (<code>CNC_PASSPHRASE</code> / header{" "}
        <code>X-CNC-Passphrase</code>). It is stored for this browser tab only
        and is never put in the URL.
      </p>
      <form className="gate-form" onSubmit={handleSubmit} autoComplete="off">
        <label className="sr-only" htmlFor="passphrase">
          Passphrase
        </label>
        <input
          id="passphrase"
          type="password"
          name="passphrase"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Passphrase"
        />
        <button type="submit" className="btn btn-primary" disabled={value === ""}>
          Unlock
        </button>
      </form>
      {error !== null ? <p className="error-banner">{error}</p> : null}
    </main>
  );
}

function CommandButton({
  command,
  disabled,
  className,
  onSend,
}: {
  command: CommandDef;
  disabled: boolean;
  className: string;
  onSend: (command: CommandDef) => void;
}) {
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      onClick={() => onSend(command)}
    >
      {command.label}
    </button>
  );
}

function AxisRows({
  defs,
  disabled,
  buttonClass,
  onSend,
}: {
  defs: CommandDef[];
  disabled: boolean;
  buttonClass: string;
  onSend: (command: CommandDef) => void;
}) {
  return (
    <div className="axis-rows">
      {axisPairs(defs).map(([negative, positive]) => (
        <div className="axis-row" key={negative.letter + positive.letter}>
          <CommandButton
            command={negative}
            disabled={disabled}
            className={buttonClass}
            onSend={onSend}
          />
          <CommandButton
            command={positive}
            disabled={disabled}
            className={buttonClass}
            onSend={onSend}
          />
        </div>
      ))}
    </div>
  );
}

function ResultPanel({ result, busy }: { result: CommandResult | null; busy: boolean }) {
  if (busy) {
    return (
      <section className="result result-busy" aria-live="polite">
        <strong>In flight</strong>
        <p>Waiting for the machine. Controls are locked until this finishes.</p>
      </section>
    );
  }
  if (result === null) {
    return null;
  }
  const tone = result.success ? "result-ok" : "result-fail";
  return (
    <section className={`result ${tone}`} aria-live="polite">
      <strong>
        HTTP {result.httpStatus}
        {result.success ? " · success" : " · failed"}
        {result.error !== null ? ` · ${result.error}` : ""}
      </strong>
      <p>{result.message}</p>
      {result.commands_executed !== null ? (
        <p>commands_executed: {result.commands_executed}</p>
      ) : null}
      {result.failing_frame_index !== null ? (
        <p>failing_frame_index: {result.failing_frame_index}</p>
      ) : null}
      {result.frames_sent.length > 0 ? (
        <p className="frames">
          frames_sent:{" "}
          {result.frames_sent.map((frame, index) => (
            <code key={`${index}-${frame}`}>{frame}</code>
          ))}
        </p>
      ) : null}
    </section>
  );
}

export default function App() {
  const [unlocked, setUnlocked] = useState(() => loadPassphrase() !== null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthUnreachable, setHealthUnreachable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CommandResult | null>(null);
  const [repeat, setRepeat] = useState(1);
  const [commandString, setCommandString] = useState("");
  const [commandWarn, setCommandWarn] = useState<string | null>(null);
  const [manualNotice, setManualNotice] = useState<string | null>(null);
  const [motionEnabled, setMotionEnabled] = useState(false);
  const [motionWarn, setMotionWarn] = useState<string | null>(null);
  const [uartLogMinutes, setUartLogMinutes] = useState(10);
  const [uartLogLimit, setUartLogLimit] = useState(2000);
  const [uartLogs, setUartLogs] = useState<UartLogReadResult | null>(null);
  const [uartLogBusy, setUartLogBusy] = useState(false);
  const [uartLogCopyStatus, setUartLogCopyStatus] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(() => pageFromHash());
  const [position, setPosition] = useState<AxisPosition | null>(null);
  const [gcodeRunning, setGcodeRunning] = useState(false);
  const [gcodeNotice, setGcodeNotice] = useState<string | null>(null);
  const gcodeAbort = useRef(false);

  const refreshHealth = useCallback(async () => {
    try {
      const next = await fetchHealth();
      setHealth(next);
      setHealthUnreachable(false);
    } catch {
      setHealthUnreachable(true);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
    const id = window.setInterval(() => {
      void refreshHealth();
    }, HEALTH_POLL_MS);
    return () => window.clearInterval(id);
  }, [refreshHealth]);

  useEffect(() => {
    function onHashChange() {
      setPage(pageFromHash());
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  function goToPage(next: Page) {
    setPage(next);
    const hash = next === "gcode" ? "#gcode" : "#manual";
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    }
  }

  function noteStepResult(commands: string, next: CommandResult | null) {
    if (next === null || next.unauthorized) {
      return;
    }
    if (!next.success) {
      if (containsStepCommand(commands)) {
        setPosition(null);
      }
      return;
    }
    setPosition((current) =>
      current === null ? null : applyMotionLetters(current, commands),
    );
  }

  function lockoutFrom401(next: CommandResult) {
    clearPassphrase();
    setUnlocked(false);
    setGateError(
      next.message !== ""
        ? `Passphrase rejected. ${next.message}`
        : "Passphrase rejected.",
    );
    setResult(next);
  }

  async function runCommand(
    send: (passphrase: string) => Promise<CommandResult>,
  ): Promise<CommandResult | null> {
    const passphrase = loadPassphrase();
    if (passphrase === null) {
      setUnlocked(false);
      setGateError("Passphrase is missing. Enter it again.");
      return null;
    }
    setBusy(true);
    setCommandWarn(null);
    try {
      const next = await send(passphrase);
      if (next.unauthorized) {
        lockoutFrom401(next);
        return next;
      }
      setResult(next);
      return next;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request failed";
      const failed: CommandResult = {
        httpStatus: 0,
        success: false,
        message,
        frames_sent: [],
        commands_executed: null,
        failing_frame_index: null,
        error: "network",
        unauthorized: false,
      };
      setResult(failed);
      return failed;
    } finally {
      setBusy(false);
    }
  }

  function refuseUntilMotionEnabled(): boolean {
    if (motionEnabled) {
      return false;
    }
    setMotionWarn(MOTION_REQUIRED);
    window.alert(MOTION_REQUIRED);
    return true;
  }

  function handleSingle(command: CommandDef) {
    setManualNotice(null);
    if (STEP_LETTERS.includes(command.letter) && refuseUntilMotionEnabled()) {
      return;
    }
    void runCommand((passphrase) =>
      postSingleCommand(command.path, passphrase, repeat),
    ).then((next) => {
      if (STEP_LETTERS.includes(command.letter)) {
        noteStepResult(command.letter.repeat(repeat), next);
      }
    });
  }

  function askSpindle(on: boolean) {
    window.alert(on ? "Please switch the spindle on." : "Please switch the spindle off.");
  }

  function handleSpindle(command: CommandDef) {
    const on = command.letter === "S";
    askSpindle(on);
    setResult(null);
    setCommandWarn(null);
    setManualNotice(
      on
        ? "Nothing was sent to the controller. Switch the spindle on by hand."
        : "Nothing was sent to the controller. Switch the spindle off by hand.",
    );
  }

  async function handleMotion(enabled: boolean) {
    setManualNotice(null);
    const command = enabled ? MOTION_ENABLE : MOTION_DISABLE;
    const next = await runCommand((passphrase) =>
      postSingleCommand(command.path, passphrase, 1),
    );
    if (next !== null && next.success) {
      setMotionEnabled(enabled);
      if (enabled) {
        setMotionWarn(null);
      }
    }
  }

  function handleEstopTrigger(_command?: CommandDef) {
    setManualNotice(null);
    gcodeAbort.current = true;
    setPosition(null);
    void runCommand((passphrase) =>
      postSingleCommand(ESTOP_TRIGGER.path, passphrase, 1),
    );
  }

  async function handleBatch() {
    const commands = commandString;
    if (commands.length === 0) {
      setCommandWarn("Command string is empty.");
      return;
    }
    const invalid = findInvalidCommandChar(commands);
    if (invalid !== null) {
      setCommandWarn(
        `Invalid character ${JSON.stringify(invalid.character)} at index ${invalid.index}. Allowed: ${PROTOCOL_ALPHABET}`,
      );
      return;
    }
    if (containsStepCommand(commands) && !motionEnabled) {
      setCommandWarn(MOTION_REQUIRED);
      setMotionWarn(MOTION_REQUIRED);
      window.alert(MOTION_REQUIRED);
      return;
    }

    const segments = splitManualSpindle(commands);
    const asked: string[] = [];
    let sentAny = false;
    let motionNow = motionEnabled;

    for (const segment of segments) {
      if (segment.kind === "spindle-on" || segment.kind === "spindle-off") {
        const on = segment.kind === "spindle-on";
        askSpindle(on);
        asked.push(on ? "on" : "off");
        continue;
      }
      const next = await runCommand((passphrase) =>
        postBatchCommands(segment.commands, passphrase),
      );
      if (next === null || next.unauthorized) {
        return;
      }
      sentAny = true;
      noteStepResult(segment.commands, next);
      if (next.frames_sent.length > 0 && (next.success || next.error === null)) {
        motionNow = motionEnabledAfter(next.frames_sent.join(""), motionNow);
        setMotionEnabled(motionNow);
        if (motionNow) {
          setMotionWarn(null);
        }
      }
      if (!next.success) {
        setManualNotice(
          asked.length === 0
            ? null
            : `Stopped after a failed command. Already asked you to switch the spindle ${asked.join(", then ")}.`,
        );
        return;
      }
    }

    if (!sentAny) {
      setResult(null);
    }
    setManualNotice(
      asked.length === 0
        ? null
        : `Nothing spindle-related was sent. Asked you to switch the spindle ${asked.join(", then ")}.`,
    );
  }

  async function waitWhileRunning(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (gcodeAbort.current) {
        return false;
      }
      const slice = Math.min(50, end - Date.now());
      await new Promise((resolve) => {
        window.setTimeout(resolve, slice);
      });
    }
    return !gcodeAbort.current;
  }

  async function handleGcodeRun(plan: GcodePlan) {
    setGcodeNotice(null);
    setManualNotice(null);
    if (!plan.ok) {
      return;
    }
    if (planNeedsMotion(plan) && refuseUntilMotionEnabled()) {
      return;
    }

    const passphrase = loadPassphrase();
    if (passphrase === null) {
      setUnlocked(false);
      setGateError("Passphrase is missing. Enter it again.");
      return;
    }

    gcodeAbort.current = false;
    setGcodeRunning(true);
    setBusy(true);
    setResult(null);

    let motionNow = motionEnabled;
    let stopped = false;

    try {
      for (const action of plan.actions) {
        if (gcodeAbort.current) {
          stopped = true;
          break;
        }

        if (action.kind === "set-position") {
          setPosition({ ...action.position });
          continue;
        }

        if (action.kind === "spindle-on" || action.kind === "spindle-off") {
          askSpindle(action.kind === "spindle-on");
          continue;
        }

        if (action.kind === "dwell") {
          const finished = await waitWhileRunning(action.ms);
          if (!finished) {
            stopped = true;
            break;
          }
          continue;
        }

        if (action.kind === "pause") {
          const continued = window.confirm(action.message);
          if (!continued) {
            stopped = true;
            break;
          }
          continue;
        }

        for (const chunk of chunkCommands(action.commands)) {
          if (gcodeAbort.current) {
            stopped = true;
            break;
          }
          try {
            const next = await postBatchCommands(chunk, passphrase);
            if (next.unauthorized) {
              lockoutFrom401(next);
              setPosition(null);
              return;
            }
            setResult(next);
            noteStepResult(chunk, next);
            if (next.frames_sent.length > 0 && (next.success || next.error === null)) {
              motionNow = motionEnabledAfter(next.frames_sent.join(""), motionNow);
              setMotionEnabled(motionNow);
              if (motionNow) {
                setMotionWarn(null);
              }
            }
            if (!next.success) {
              setGcodeNotice("G-code stopped after a failed command. Software position is unknown.");
              return;
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "Request failed";
            setResult({
              httpStatus: 0,
              success: false,
              message,
              frames_sent: [],
              commands_executed: null,
              failing_frame_index: null,
              error: "network",
              unauthorized: false,
            });
            setPosition(null);
            setGcodeNotice("G-code stopped after a network error. Software position is unknown.");
            return;
          }
        }
        if (stopped) {
          break;
        }
      }

      if (stopped || gcodeAbort.current) {
        setGcodeNotice("Stopped sending G-code. Check software position before running more.");
      } else {
        setPosition(plan.endPosition === null ? null : { ...plan.endPosition });
        setGcodeNotice("G-code finished.");
      }
    } finally {
      setBusy(false);
      setGcodeRunning(false);
    }
  }

  function handleUartLogStart() {
    setManualNotice(null);
    void runCommand((passphrase) => postUartLogStart(passphrase));
  }

  async function handleUartLogRead() {
    const passphrase = loadPassphrase();
    if (passphrase === null) {
      setUnlocked(false);
      setGateError("Passphrase is missing. Enter it again.");
      return;
    }
    setUartLogBusy(true);
    setUartLogCopyStatus(null);
    try {
      const next = await fetchUartLogs(passphrase, uartLogMinutes, uartLogLimit);
      if (next.unauthorized) {
        lockoutFrom401({
          httpStatus: next.httpStatus,
          success: false,
          message: next.message,
          frames_sent: [],
          commands_executed: null,
          failing_frame_index: null,
          error: "unauthorized",
          unauthorized: true,
        });
        return;
      }
      setUartLogs(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request failed";
      setUartLogs({
        httpStatus: 0,
        success: false,
        minutes: uartLogMinutes,
        limit: uartLogLimit,
        line_count: 0,
        truncated: false,
        path: "",
        lines: [],
        message,
        unauthorized: false,
      });
    } finally {
      setUartLogBusy(false);
    }
  }

  async function handleUartLogCopy() {
    if (uartLogs === null || uartLogs.lines.length === 0) {
      return;
    }
    const copied = await copyText(uartLogs.lines.join("\n"));
    setUartLogCopyStatus(copied ? "Copied log lines." : "Could not copy log lines.");
  }

  function handleForget() {
    clearPassphrase();
    setUnlocked(false);
    setGateError(null);
    setResult(null);
  }

  if (!unlocked) {
    return (
      <>
        <p className={`gate-health ${healthClass(health, healthUnreachable)}`}>
          {healthLabel(health, healthUnreachable)}
        </p>
        <PassphraseGate
          error={gateError}
          onUnlock={() => {
            setGateError(null);
            setResult(null);
            setUnlocked(true);
          }}
        />
      </>
    );
  }

  return (
    <div className={page === "gcode" ? "app app-wide" : "app"}>
      <header className="topbar">
        <div>
          <h1>CNC Controller</h1>
          <p className={healthClass(health, healthUnreachable)} title={health?.message}>
            {healthLabel(health, healthUnreachable)}
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={handleForget}>
          Forget passphrase
        </button>
      </header>

      <nav className="page-nav" aria-label="Controller pages">
        <button
          type="button"
          className={page === "manual" ? "btn btn-primary" : "btn"}
          onClick={() => goToPage("manual")}
        >
          Manual
        </button>
        <button
          type="button"
          className={page === "gcode" ? "btn btn-primary" : "btn"}
          onClick={() => goToPage("gcode")}
        >
          G-code
        </button>
      </nav>

      <ResultPanel result={result} busy={busy} />
      {manualNotice !== null ? <p className="manual-banner">{manualNotice}</p> : null}

      <div className={page === "gcode" ? "gcode-shell" : "gcode-shell page-hidden"}>
        <GcodePage
          busy={busy}
          running={gcodeRunning}
          motionEnabled={motionEnabled}
          motionWarn={motionWarn}
          position={position}
          notice={gcodeNotice}
          onEnableMotion={() => {
            void handleMotion(true);
          }}
          onDisableMotion={() => {
            void handleMotion(false);
          }}
          onEstop={() => handleEstopTrigger()}
          onEstopReset={() => handleSingle(ESTOP_RESET)}
          onSetOrigin={() => setPosition({ x: 0, y: 0, z: 0 })}
          onClearPosition={() => setPosition(null)}
          onRun={(plan) => {
            void handleGcodeRun(plan);
          }}
          onStop={() => {
            gcodeAbort.current = true;
          }}
        />
      </div>
      {page === "manual" ? (
        <>
      <section className="panel">
        <h2>Software position</h2>
        <p className="hint">
          Step size: {formatScaleSummary()}. Edit MM_PER_STEP_X,
          MM_PER_STEP_Y, and MM_PER_STEP_Z in frontend/src/machine.ts after
          measuring each ballscrew. Set origin here before using G-code.
          Jog and command-string moves update this position. A failed step or
          emergency stop marks it unknown.
        </p>
        <p className={position === null ? "motion-status motion-off" : "motion-status motion-on"}>
          {formatPosition(position)}
        </p>
        <div className="hazard-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => setPosition({ x: 0, y: 0, z: 0 })}
          >
            Set origin here (X0 Y0 Z0)
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setPosition(null)}
          >
            Mark position unknown
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>Motion</h2>
        <p className="hint">
          Enable motion powers every stepper driver and leaves them on, so the
          motors hold position, until you press Disable motion.
        </p>
        <p className={motionEnabled ? "motion-status motion-on" : "motion-status motion-off"}>
          {motionEnabled ? "Motion enabled" : "Motion disabled"}
        </p>
        {motionWarn !== null ? <p className="error-banner">{motionWarn}</p> : null}
        <div className="hazard-row">
          <button
            type="button"
            className="btn btn-motion-on"
            disabled={busy}
            onClick={() => {
              void handleMotion(true);
            }}
          >
            Enable motion
          </button>
          <button
            type="button"
            className="btn btn-motion-off"
            disabled={busy}
            onClick={() => {
              void handleMotion(false);
            }}
          >
            Disable motion
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>Jog</h2>
        <p className="hint">
          Normal steps. Press Enable motion first. Blocked while emergency stop
          is latched.
        </p>
        <AxisRows
          defs={JOG}
          disabled={busy}
          buttonClass="btn btn-jog"
          onSend={handleSingle}
        />
      </section>

      <section className="panel panel-forced">
        <h2>Forced override</h2>
        <p className="hint">
          Ignores emergency stop, and still needs Enable motion. Use to jog off
          a tripped limit — not for normal moves.
        </p>
        <AxisRows
          defs={FORCED}
          disabled={busy}
          buttonClass="btn btn-forced"
          onSend={handleSingle}
        />
      </section>

      <div className="hazard-gap" />

      <section className="panel panel-spindle">
        <h2>Spindle</h2>
        <p className="hint">
          Temporary: these buttons do not talk to the controller. You will be
          asked to switch the spindle by hand until the relay is wired.
        </p>
        <div className="hazard-row">
          <CommandButton
            command={SPINDLE_OFF}
            disabled={busy}
            className="btn btn-spindle-off"
            onSend={handleSpindle}
          />
          <CommandButton
            command={SPINDLE_ON}
            disabled={busy}
            className="btn btn-spindle-on"
            onSend={handleSpindle}
          />
        </div>
      </section>

      <section className="panel panel-estop">
        <h2>Emergency stop</h2>
        <p className="hint">
          Trigger still sends E and latches e-stop. The spindle switch is manual,
          so also switch the spindle off. Reset clears the latch so normal jogs
          can resume. Trigger always sends once, ignoring Repeat.
        </p>
        <div className="estop-stack">
          <CommandButton
            command={ESTOP_TRIGGER}
            disabled={false}
            className="btn btn-estop-trigger"
            onSend={handleEstopTrigger}
          />
          <CommandButton
            command={ESTOP_RESET}
            disabled={busy}
            className="btn btn-estop"
            onSend={handleSingle}
          />
        </div>
      </section>

      <section className="panel">
        <h2>UART debug log</h2>
        <p className="hint">
          Starts the Pi 5 UART logger service. Pico debug lines then append to{" "}
          <code>pi5/logs/pico-uart.log</code>. Choose how many recent lines to
          return, then copy them if you need the text elsewhere. This does not
          move the machine.
        </p>
        <button
          type="button"
          className="btn btn-uart-log"
          disabled={busy}
          onClick={handleUartLogStart}
        >
          Start UART logger
        </button>
        <label className="repeat uart-log-minutes">
          <span>Last minutes</span>
          <input
            type="number"
            min={1}
            max={1440}
            inputMode="numeric"
            disabled={uartLogBusy}
            value={uartLogMinutes}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (!Number.isFinite(parsed)) {
                setUartLogMinutes(10);
                return;
              }
              setUartLogMinutes(Math.min(1440, Math.max(1, parsed)));
            }}
          />
        </label>
        <label className="repeat uart-log-limit">
          <span>Lines to return</span>
          <select
            disabled={uartLogBusy}
            value={uartLogLimit}
            onChange={(event) => {
              setUartLogLimit(Number.parseInt(event.target.value, 10));
            }}
          >
            {UART_LOG_LINE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-uart-log"
          disabled={uartLogBusy}
          onClick={() => {
            void handleUartLogRead();
          }}
        >
          Read UART logs
        </button>
        {uartLogs !== null ? (
          <div className="uart-log-view" aria-live="polite">
            <p>{uartLogs.message}</p>
            {uartLogs.lines.length > 0 ? (
              <>
                <pre>{uartLogs.lines.join("\n")}</pre>
                <button
                  type="button"
                  className="btn btn-uart-log uart-log-copy"
                  disabled={uartLogBusy}
                  onClick={() => {
                    void handleUartLogCopy();
                  }}
                >
                  Copy logs
                </button>
                {uartLogCopyStatus !== null ? <p>{uartLogCopyStatus}</p> : null}
              </>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="panel">
        <h2>No-op</h2>
        <CommandButton
          command={NOOP}
          disabled={busy}
          className="btn btn-noop"
          onSend={handleSingle}
        />
      </section>

      <section className="panel">
        <h2>Repeat</h2>
        <p className="hint">
          Applies to the single-command buttons above (1–100), not the string,
          motion, spindle, or emergency-stop trigger.
        </p>
        <label className="repeat">
          <span>Times</span>
          <input
            type="number"
            min={1}
            max={100}
            inputMode="numeric"
            disabled={busy}
            value={repeat}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (!Number.isFinite(parsed)) {
                setRepeat(1);
                return;
              }
              setRepeat(Math.min(100, Math.max(1, parsed)));
            }}
          />
        </label>
      </section>

      <section className="panel">
        <h2>Command string</h2>
        <p className="hint">
          Alphabet <code>{PROTOCOL_ALPHABET}</code> (case-sensitive). Sent as{" "}
          <code>POST /commands</code>. <code>S</code> and <code>s</code> are not
          sent: you will be asked to switch the spindle on or off by hand, in
          order, and the other characters are still sent.
        </p>
        <textarea
          className="command-input"
          rows={3}
          disabled={busy}
          value={commandString}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          placeholder="e.g. XYzzxxxZZZZZ"
          onChange={(event) => {
            setCommandString(event.target.value);
            setCommandWarn(null);
          }}
        />
        {commandWarn !== null ? <p className="error-banner">{commandWarn}</p> : null}
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            void handleBatch();
          }}
        >
          Send
        </button>
      </section>
        </>
      ) : null}
    </div>
  );
}
