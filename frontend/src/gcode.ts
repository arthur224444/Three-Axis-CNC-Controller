/** Translate a G-code subset into the existing one-step protocol.

Millimetres are converted with the per-axis ballscrew scales in machine.ts.
The Pico still only understands XxYyZzAaBbCcMmSsERn; this module never
talks to the API itself.
*/

import {
  containsStepCommand,
  type AxisPosition,
} from "./commands";
import {
  axisFromWord,
  formatPosition,
  mmPerStep,
  mmToSteps,
  stepsToMm,
} from "./machine";

export const COMMAND_CHUNK_SIZE = 500;
export const MAX_STEP_COMMANDS = 50000;
export const MAX_DWELL_MS = 300_000;

export type Units = "mm" | "inch";
export type Plane = "xy" | "xz" | "yz";
export type MotionMode = 0 | 1 | 2 | 3 | 81 | null;

export type GcodeIssue = {
  line: number;
  message: string;
};

export type GcodeAction =
  | { kind: "send"; commands: string }
  | { kind: "set-position"; position: AxisPosition }
  | { kind: "spindle-on" }
  | { kind: "spindle-off" }
  | { kind: "dwell"; ms: number }
  | { kind: "pause"; message: string };

export type GcodePlan = {
  ok: boolean;
  errors: GcodeIssue[];
  warnings: GcodeIssue[];
  actions: GcodeAction[];
  startPosition: AxisPosition | null;
  endPosition: AxisPosition | null;
  stepCount: number;
  sendChunks: number;
};

type Word = {
  letter: string;
  value: number;
};

type PlannerState = {
  units: Units;
  absolute: boolean;
  arcAbsolute: boolean;
  plane: Plane;
  motion: MotionMode;
  retractToInitial: boolean;
  position: AxisPosition | null;
  cannedZ: number | null;
  cannedR: number | null;
  initialZ: number | null;
};

const WORD_PATTERN = /([A-Za-z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g;
const FULL_CIRCLE_EPSILON = 1e-9;

export function compileGcode(
  source: string,
  startPosition: AxisPosition | null,
): GcodePlan {
  const errors: GcodeIssue[] = [];
  const warnings: GcodeIssue[] = [];
  const actions: GcodeAction[] = [];
  const state: PlannerState = {
    units: "mm",
    absolute: true,
    arcAbsolute: false,
    plane: "xy",
    motion: null,
    retractToInitial: false,
    position: startPosition === null ? null : { ...startPosition },
    cannedZ: null,
    cannedR: null,
    initialZ: startPosition === null ? null : startPosition.z,
  };

  let stepCount = 0;
  let sawFeed = false;
  let sawSpindleSpeed = false;
  let sawCoolant = false;
  let sawToolSelect = false;
  let ended = false;

  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    if (ended) {
      break;
    }

    const stripped = stripComments(lines[index]);
    if (stripped.error !== undefined) {
      errors.push({ line: lineNumber, message: stripped.error });
      continue;
    }

    let text = stripped.text.trim();
    if (text === "" || text === "%") {
      continue;
    }
    if (text.startsWith("/")) {
      text = text.slice(1).trim();
      if (text === "") {
        continue;
      }
    }
    if (/^[Oo]\d+$/.test(text)) {
      continue;
    }

    const parsed = parseWords(text);
    if (parsed.error !== undefined) {
      errors.push({ line: lineNumber, message: parsed.error });
      continue;
    }
    if (parsed.words.length === 0) {
      errors.push({
        line: lineNumber,
        message: `Could not parse "${text}".`,
      });
      continue;
    }

    const lineErrors: string[] = [];
    const gCodes: number[] = [];
    const mCodes: number[] = [];
    const axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>> =
      {};
    let dwellP: number | null = null;
    let sawAxisMotionWord = false;

    for (const word of parsed.words) {
      const letter = word.letter;
      if (letter === "N") {
        continue;
      }
      if (letter === "G") {
        gCodes.push(word.value);
        continue;
      }
      if (letter === "M") {
        mCodes.push(word.value);
        continue;
      }
      if (letter === "F") {
        if (!sawFeed) {
          warnings.push({
            line: lineNumber,
            message:
              "Feed rate F is ignored. This machine steps at a fixed speed.",
          });
          sawFeed = true;
        }
        continue;
      }
      if (letter === "S") {
        if (!sawSpindleSpeed) {
          warnings.push({
            line: lineNumber,
            message:
              "Spindle speed S is ignored. The spindle is on/off only.",
          });
          sawSpindleSpeed = true;
        }
        continue;
      }
      if (letter === "T") {
        if (!sawToolSelect) {
          warnings.push({
            line: lineNumber,
            message: "Tool select T is ignored. There is no tool changer.",
          });
          sawToolSelect = true;
        }
        continue;
      }
      if (letter === "P") {
        dwellP = word.value;
        continue;
      }
      if (
        letter === "X" ||
        letter === "Y" ||
        letter === "Z" ||
        letter === "I" ||
        letter === "J" ||
        letter === "K" ||
        letter === "R"
      ) {
        if (axisWords[letter] !== undefined) {
          lineErrors.push(`Duplicate ${letter} word.`);
        }
        axisWords[letter] = word.value;
        if (letter === "X" || letter === "Y" || letter === "Z") {
          sawAxisMotionWord = true;
        }
        continue;
      }
      lineErrors.push(`Unsupported word ${letter}.`);
    }

    if (lineErrors.length > 0) {
      for (const message of lineErrors) {
        errors.push({ line: lineNumber, message });
      }
      continue;
    }

    let lineFailed = false;
    const fail = (message: string) => {
      errors.push({ line: lineNumber, message });
      lineFailed = true;
    };

    for (const code of gCodes) {
      if (lineFailed) {
        break;
      }
      if (code === 0 || code === 1 || code === 2 || code === 3) {
        state.motion = code;
      } else if (code === 4) {
        // Dwell is executed after modal updates; it does not change motion mode.
      } else if (code === 17) {
        state.plane = "xy";
      } else if (code === 18) {
        state.plane = "xz";
      } else if (code === 19) {
        state.plane = "yz";
      } else if (code === 20) {
        state.units = "inch";
      } else if (code === 21) {
        state.units = "mm";
      } else if (code === 80) {
        state.motion = null;
        state.cannedZ = null;
        state.cannedR = null;
      } else if (code === 81) {
        state.motion = 81;
        state.initialZ = state.position === null ? null : state.position.z;
      } else if (code === 90) {
        state.absolute = true;
      } else if (code === 91) {
        state.absolute = false;
      } else if (code === 90.1) {
        state.arcAbsolute = true;
      } else if (code === 91.1) {
        state.arcAbsolute = false;
      } else if (code === 92) {
        recordG92(state, axisWords, fail, warnings, lineNumber, actions);
      } else if (code === 93 || code === 94 || code === 95) {
        warnings.push({
          line: lineNumber,
          message: `G${trimCode(code)} feed mode is ignored. Step speed is fixed.`,
        });
      } else if (code === 98) {
        state.retractToInitial = true;
      } else if (code === 99) {
        state.retractToInitial = false;
      } else if (code === 54 || code === 55 || code === 56 || code === 57 || code === 58 || code === 59) {
        if (code !== 54) {
          warnings.push({
            line: lineNumber,
            message: `G${trimCode(code)} is treated as G54. Work offsets are not stored.`,
          });
        }
      } else if (code === 21.1 || code === 61 || code === 64) {
        warnings.push({
          line: lineNumber,
          message: `G${trimCode(code)} path control is ignored.`,
        });
      } else if (code === 28 || code === 30) {
        fail(
          `G${trimCode(code)} homing is not supported. Use Set origin here, or G92, after jogging to a known spot.`,
        );
      } else if (code === 38.2 || code === 38.3 || code === 38.4 || code === 38.5) {
        fail(`G${trimCode(code)} probing is not supported.`);
      } else if (code === 40 || code === 41 || code === 42 || code === 43 || code === 49) {
        fail(`G${trimCode(code)} cutter/tool compensation is not supported.`);
      } else if (code === 53) {
        fail("G53 machine coordinates are not supported.");
      } else if (code >= 82 && code <= 89) {
        fail(`G${trimCode(code)} canned cycle is not supported. G81 is available.`);
      } else {
        fail(`Unsupported G-code G${trimCode(code)}.`);
      }
    }

    if (lineFailed) {
      continue;
    }

    const g92OnLine = gCodes.includes(92);
    const dwellOnLine = gCodes.includes(4);

    for (const code of mCodes) {
      if (lineFailed) {
        break;
      }
      if (code === 0 || code === 1) {
        actions.push({
          kind: "pause",
          message:
            code === 0
              ? "Program pause (M0). Continue when ready."
              : "Optional pause (M1). Continue when ready.",
        });
      } else if (code === 2 || code === 30) {
        ended = true;
      } else if (code === 3) {
        actions.push({ kind: "spindle-on" });
      } else if (code === 4) {
        fail("M4 spindle reverse is not supported. Use M3 / M5.");
      } else if (code === 5) {
        actions.push({ kind: "spindle-off" });
      } else if (code === 6) {
        actions.push({
          kind: "pause",
          message: "Tool change (M6). Change the tool by hand, then continue.",
        });
      } else if (code === 7 || code === 8 || code === 9) {
        if (!sawCoolant) {
          warnings.push({
            line: lineNumber,
            message: "Coolant M7/M8/M9 is ignored. There is no coolant output.",
          });
          sawCoolant = true;
        }
      } else {
        fail(`Unsupported M-code M${trimCode(code)}.`);
      }
    }

    if (lineFailed) {
      continue;
    }

    if (dwellOnLine) {
      if (dwellP === null) {
        fail("G4 dwell needs P in seconds, for example G4 P1.5.");
        continue;
      }
      if (dwellP < 0) {
        fail("G4 dwell P must be zero or positive.");
        continue;
      }
      const ms = Math.round(dwellP * 1000);
      if (ms > MAX_DWELL_MS) {
        fail(`G4 dwell is limited to ${MAX_DWELL_MS / 1000} seconds.`);
        continue;
      }
      if (ms > 0) {
        actions.push({ kind: "dwell", ms });
      }
      continue;
    }

    const motionCodeOnLine = gCodes.some(
      (code) => code === 0 || code === 1 || code === 2 || code === 3 || code === 81,
    );
    if (
      g92OnLine &&
      !motionCodeOnLine &&
      axisWords.I === undefined &&
      axisWords.J === undefined &&
      axisWords.K === undefined &&
      axisWords.R === undefined
    ) {
      continue;
    }

    const motion = state.motion;
    const wantsMove =
      sawAxisMotionWord ||
      axisWords.I !== undefined ||
      axisWords.J !== undefined ||
      axisWords.K !== undefined ||
      axisWords.R !== undefined;

    if (!wantsMove) {
      continue;
    }

    if (motion === null) {
      fail("Axis words need a motion mode first, such as G0 or G1.");
      continue;
    }

    if (motion === 81) {
      const drilled = planCannedDrill(state, axisWords, fail, warnings, lineNumber);
      if (drilled === null) {
        continue;
      }
      stepCount += drilled.length;
      if (stepCount > MAX_STEP_COMMANDS) {
        fail(`Program is too long. Limit is ${MAX_STEP_COMMANDS} steps.`);
        continue;
      }
      pushSend(actions, drilled);
      continue;
    }

    if (motion === 2 || motion === 3) {
      const arc = planArc(state, axisWords, motion === 2, fail, warnings, lineNumber);
      if (arc === null) {
        continue;
      }
      stepCount += arc.length;
      if (stepCount > MAX_STEP_COMMANDS) {
        fail(`Program is too long. Limit is ${MAX_STEP_COMMANDS} steps.`);
        continue;
      }
      pushSend(actions, arc);
      continue;
    }

    const target = resolveLinearTarget(state, axisWords, fail, warnings, lineNumber);
    if (target === null) {
      continue;
    }
    const moved = emitLine(state, target);
    stepCount += moved.length;
    if (stepCount > MAX_STEP_COMMANDS) {
      fail(`Program is too long. Limit is ${MAX_STEP_COMMANDS} steps.`);
      continue;
    }
    pushSend(actions, moved);
  }

  const merged = mergeSendActions(actions);
  const sendChunks = merged
    .filter((action): action is { kind: "send"; commands: string } => action.kind === "send")
    .reduce((count, action) => count + chunkCommands(action.commands).length, 0);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    actions: merged,
    startPosition: startPosition === null ? null : { ...startPosition },
    endPosition: state.position === null ? null : { ...state.position },
    stepCount,
    sendChunks,
  };
}

export function chunkCommands(
  commands: string,
  size: number = COMMAND_CHUNK_SIZE,
): string[] {
  if (commands.length === 0) {
    return [];
  }
  const chunks: string[] = [];
  for (let start = 0; start < commands.length; start += size) {
    chunks.push(commands.slice(start, start + size));
  }
  return chunks;
}

export function planNeedsMotion(plan: GcodePlan): boolean {
  return plan.actions.some(
    (action) => action.kind === "send" && containsStepCommand(action.commands),
  );
}

export function formatPlanPreview(plan: GcodePlan): string {
  if (plan.actions.length === 0) {
    return "(no machine actions)";
  }
  const lines: string[] = [];
  for (const action of plan.actions) {
    if (action.kind === "send") {
      lines.push(action.commands);
    } else if (action.kind === "set-position") {
      lines.push(`[set position ${formatPosition(action.position)}]`);
    } else if (action.kind === "spindle-on") {
      lines.push("[ask: spindle on]");
    } else if (action.kind === "spindle-off") {
      lines.push("[ask: spindle off]");
    } else if (action.kind === "dwell") {
      lines.push(`[dwell ${action.ms / 1000}s]`);
    } else {
      lines.push(`[pause: ${action.message}]`);
    }
  }
  const text = lines.join("\n");
  if (text.length <= 4000) {
    return text;
  }
  return `${text.slice(0, 2000)}\n…\n${text.slice(-1500)}`;
}

function stripComments(line: string): { text: string; error?: string } {
  let text = "";
  for (let i = 0; i < line.length; i += 1) {
    const character = line[i];
    if (character === ";") {
      break;
    }
    if (character === "*") {
      break;
    }
    if (character === "(") {
      const end = line.indexOf(")", i + 1);
      if (end < 0) {
        return { text: "", error: "Unclosed comment. Add a closing )." };
      }
      i = end;
      continue;
    }
    text += character;
  }
  return { text };
}

function parseWords(text: string): { words: Word[]; error?: string } {
  const words: Word[] = [];
  WORD_PATTERN.lastIndex = 0;
  let consumed = 0;
  let match = WORD_PATTERN.exec(text);
  while (match !== null) {
    const gap = text.slice(consumed, match.index).trim();
    if (gap !== "") {
      return { words, error: `Unexpected text "${gap}".` };
    }
    words.push({
      letter: match[1].toUpperCase(),
      value: Number.parseFloat(match[2]),
    });
    consumed = match.index + match[0].length;
    match = WORD_PATTERN.exec(text);
  }
  const tail = text.slice(consumed).trim();
  if (tail !== "") {
    return { words, error: `Unexpected text "${tail}".` };
  }
  for (const word of words) {
    if (!Number.isFinite(word.value)) {
      return { words, error: `Invalid number on ${word.letter}.` };
    }
  }
  return { words };
}

function applyG92(
  state: PlannerState,
  axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>>,
  fail: (message: string) => void,
  warnings: GcodeIssue[],
  lineNumber: number,
): boolean {
  if (axisWords.X === undefined && axisWords.Y === undefined && axisWords.Z === undefined) {
    fail("G92 needs at least one of X, Y, or Z.");
    return false;
  }
  if (state.position === null) {
    if (axisWords.X === undefined || axisWords.Y === undefined || axisWords.Z === undefined) {
      fail("G92 needs X, Y, and Z while software position is unknown.");
      return false;
    }
    state.position = { x: 0, y: 0, z: 0 };
  }
  if (axisWords.X !== undefined) {
    state.position.x = unitsToSteps(axisWords.X, state.units, warnings, lineNumber, "X");
  }
  if (axisWords.Y !== undefined) {
    state.position.y = unitsToSteps(axisWords.Y, state.units, warnings, lineNumber, "Y");
  }
  if (axisWords.Z !== undefined) {
    state.position.z = unitsToSteps(axisWords.Z, state.units, warnings, lineNumber, "Z");
  }
  return true;
}

function recordG92(
  state: PlannerState,
  axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>>,
  fail: (message: string) => void,
  warnings: GcodeIssue[],
  lineNumber: number,
  actions: GcodeAction[],
): void {
  if (!applyG92(state, axisWords, fail, warnings, lineNumber) || state.position === null) {
    return;
  }
  actions.push({ kind: "set-position", position: { ...state.position } });
}

function resolveLinearTarget(
  state: PlannerState,
  axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>>,
  fail: (message: string) => void,
  warnings: GcodeIssue[],
  lineNumber: number,
): AxisPosition | null {
  if (state.position === null) {
    fail("Set origin here before running G-code, or use G92 X0 Y0 Z0.");
    return null;
  }
  const current = state.position as AxisPosition;
  const target = { ...current };
  if (axisWords.X !== undefined) {
    const deltaOrAbs = unitsToSteps(axisWords.X, state.units, warnings, lineNumber, "X");
    target.x = state.absolute ? deltaOrAbs : current.x + deltaOrAbs;
  }
  if (axisWords.Y !== undefined) {
    const deltaOrAbs = unitsToSteps(axisWords.Y, state.units, warnings, lineNumber, "Y");
    target.y = state.absolute ? deltaOrAbs : current.y + deltaOrAbs;
  }
  if (axisWords.Z !== undefined) {
    const deltaOrAbs = unitsToSteps(axisWords.Z, state.units, warnings, lineNumber, "Z");
    target.z = state.absolute ? deltaOrAbs : current.z + deltaOrAbs;
  }
  return target;
}

function planArc(
  state: PlannerState,
  axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>>,
  clockwise: boolean,
  fail: (message: string) => void,
  warnings: GcodeIssue[],
  lineNumber: number,
): string | null {
  const target = resolveLinearTarget(state, axisWords, fail, warnings, lineNumber);
  if (target === null || state.position === null) {
    return null;
  }

  const start = state.position;
  const plane = planeAxes(state.plane);
  const startASteps = axisValue(start, plane.a);
  const startBSteps = axisValue(start, plane.b);
  const endASteps = axisValue(target, plane.a);
  const endBSteps = axisValue(target, plane.b);
  const startCSteps = axisValue(start, plane.c);
  const endCSteps = axisValue(target, plane.c);
  const startA = stepsToMm(plane.a, startASteps);
  const startB = stepsToMm(plane.b, startBSteps);
  const endA = stepsToMm(plane.a, endASteps);
  const endB = stepsToMm(plane.b, endBSteps);
  const startC = stepsToMm(plane.c, startCSteps);
  const endC = stepsToMm(plane.c, endCSteps);

  let centerA: number;
  let centerB: number;

  if (axisWords.R !== undefined) {
    if (
      Math.abs(endA - startA) < FULL_CIRCLE_EPSILON &&
      Math.abs(endB - startB) < FULL_CIRCLE_EPSILON
    ) {
      fail("A full-circle arc needs I/J/K centre offsets, not R.");
      return null;
    }
    const radiusMm = toMm(axisWords.R, state.units);
    const center = centerFromRadius(startA, startB, endA, endB, radiusMm, clockwise);
    if (center === null) {
      fail("Arc radius R is too small for the start and end points.");
      return null;
    }
    centerA = center.a;
    centerB = center.b;
  } else {
    const offsetAWord = plane.offsetA;
    const offsetBWord = plane.offsetB;
    const rawA = axisWords[offsetAWord];
    const rawB = axisWords[offsetBWord];
    if (rawA === undefined && rawB === undefined) {
      fail(`G${clockwise ? 2 : 3} needs I/J/K or R.`);
      return null;
    }
    const offsetA = rawA === undefined ? 0 : toMm(rawA, state.units);
    const offsetB = rawB === undefined ? 0 : toMm(rawB, state.units);
    if (state.arcAbsolute) {
      centerA = offsetA;
      centerB = offsetB;
    } else {
      centerA = startA + offsetA;
      centerB = startB + offsetB;
    }
  }

  const radiusStart = Math.hypot(startA - centerA, startB - centerB);
  const radiusEnd = Math.hypot(endA - centerA, endB - centerB);
  if (radiusStart < FULL_CIRCLE_EPSILON) {
    fail("Arc radius is zero.");
    return null;
  }
  const radiusTolerance = Math.max(
    0.5,
    mmPerStep(plane.a),
    mmPerStep(plane.b),
  );
  if (Math.abs(radiusStart - radiusEnd) > radiusTolerance) {
    warnings.push({
      line: lineNumber,
      message: "Arc start and end radii differ by more than half a millimetre after stepping.",
    });
  }

  const fullCircle =
    Math.abs(endA - startA) < FULL_CIRCLE_EPSILON &&
    Math.abs(endB - startB) < FULL_CIRCLE_EPSILON &&
    Math.abs(endC - startC) < FULL_CIRCLE_EPSILON;

  let startAngle = Math.atan2(startB - centerB, startA - centerA);
  let endAngle = Math.atan2(endB - centerB, endA - centerA);
  let sweep = endAngle - startAngle;
  if (fullCircle) {
    sweep = clockwise ? -Math.PI * 2 : Math.PI * 2;
  } else if (clockwise) {
    if (sweep >= 0) {
      sweep -= Math.PI * 2;
    }
  } else if (sweep <= 0) {
    sweep += Math.PI * 2;
  }

  const arcLength = Math.abs(sweep) * radiusStart;
  const chordMm = Math.min(mmPerStep(plane.a), mmPerStep(plane.b), mmPerStep(plane.c));
  const segments = Math.max(1, Math.ceil(arcLength / chordMm));
  let commands = "";
  for (let i = 1; i <= segments; i += 1) {
    const fraction = i / segments;
    const angle = startAngle + sweep * fraction;
    const point: AxisPosition = { ...state.position };
    const aMm = i === segments ? endA : centerA + radiusStart * Math.cos(angle);
    const bMm = i === segments ? endB : centerB + radiusStart * Math.sin(angle);
    const cMm = i === segments ? endC : startC + (endC - startC) * fraction;
    setAxisValue(point, plane.a, i === segments ? endASteps : mmToSteps(plane.a, aMm));
    setAxisValue(point, plane.b, i === segments ? endBSteps : mmToSteps(plane.b, bMm));
    setAxisValue(point, plane.c, i === segments ? endCSteps : mmToSteps(plane.c, cMm));
    commands += emitLine(state, point);
  }
  return commands;
}

function planCannedDrill(
  state: PlannerState,
  axisWords: Partial<Record<"X" | "Y" | "Z" | "I" | "J" | "K" | "R", number>>,
  fail: (message: string) => void,
  warnings: GcodeIssue[],
  lineNumber: number,
): string | null {
  if (state.position === null) {
    fail("Set origin here before running G-code.");
    return null;
  }
  if (axisWords.Z !== undefined) {
    const z = unitsToSteps(axisWords.Z, state.units, warnings, lineNumber, "Z");
    state.cannedZ = state.absolute ? z : state.position.z + z;
  }
  if (axisWords.R !== undefined) {
    const r = unitsToSteps(axisWords.R, state.units, warnings, lineNumber, "Z");
    state.cannedR = state.absolute ? r : state.position.z + r;
  }
  if (state.cannedZ === null || state.cannedR === null) {
    fail("G81 needs Z hole depth and R retract height.");
    return null;
  }

  if (state.initialZ === null) {
    state.initialZ = state.position.z;
  }

  let commands = "";
  const xyTarget = { ...state.position };
  if (axisWords.X !== undefined) {
    const x = unitsToSteps(axisWords.X, state.units, warnings, lineNumber, "X");
    xyTarget.x = state.absolute ? x : state.position.x + x;
  }
  if (axisWords.Y !== undefined) {
    const y = unitsToSteps(axisWords.Y, state.units, warnings, lineNumber, "Y");
    xyTarget.y = state.absolute ? y : state.position.y + y;
  }
  commands += emitLine(state, xyTarget);

  const retractZ = state.retractToInitial ? state.initialZ : state.cannedR;
  commands += emitLine(state, { ...state.position, z: state.cannedR });
  commands += emitLine(state, { ...state.position, z: state.cannedZ });
  commands += emitLine(state, { ...state.position, z: retractZ });
  return commands;
}

function emitLine(state: PlannerState, target: AxisPosition): string {
  const start = state.position;
  if (start === null) {
    return "";
  }
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  const dz = target.z - start.z;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  let commands = "";
  let x = start.x;
  let y = start.y;
  let z = start.z;
  for (let i = 1; i <= steps; i += 1) {
    const nextX = start.x + Math.round((dx * i) / steps);
    const nextY = start.y + Math.round((dy * i) / steps);
    const nextZ = start.z + Math.round((dz * i) / steps);
    if (nextX !== x) {
      commands += nextX > x ? "X" : "x";
      x = nextX;
    }
    if (nextY !== y) {
      commands += nextY > y ? "Y" : "y";
      y = nextY;
    }
    if (nextZ !== z) {
      commands += nextZ > z ? "Z" : "z";
      z = nextZ;
    }
  }
  state.position = { x: target.x, y: target.y, z: target.z };
  return commands;
}

function unitsToSteps(
  value: number,
  units: Units,
  warnings: GcodeIssue[],
  lineNumber: number,
  axis: string,
): number {
  const mm = toMm(value, units);
  const machineAxis = axisFromWord(axis);
  const scale = mmPerStep(machineAxis);
  if (!(scale > 0)) {
    warnings.push({
      line: lineNumber,
      message: `${machineAxis.toUpperCase()} mm/step must be greater than zero.`,
    });
    return 0;
  }
  const steps = mmToSteps(machineAxis, mm);
  const reached = stepsToMm(machineAxis, steps);
  if (Math.abs(mm - reached) > 1e-9) {
    warnings.push({
      line: lineNumber,
      message:
        `${axis}${trimNumber(value)} ${units} rounds to ${steps} ${machineAxis.toUpperCase()} steps ` +
        `(${reached} mm at ${scale} mm/step).`,
    });
  }
  return steps;
}

function toMm(value: number, units: Units): number {
  return units === "inch" ? value * 25.4 : value;
}

function pushSend(actions: GcodeAction[], commands: string): void {
  if (commands.length === 0) {
    return;
  }
  actions.push({ kind: "send", commands });
}

function mergeSendActions(actions: GcodeAction[]): GcodeAction[] {
  const merged: GcodeAction[] = [];
  for (const action of actions) {
    const previous = merged[merged.length - 1];
    if (action.kind === "send" && previous?.kind === "send") {
      previous.commands += action.commands;
      continue;
    }
    if (action.kind === "spindle-on" && previous?.kind === "spindle-on") {
      continue;
    }
    if (action.kind === "spindle-off" && previous?.kind === "spindle-off") {
      continue;
    }
    merged.push(action.kind === "send" ? { ...action } : action);
  }
  return merged;
}

function planeAxes(plane: Plane): {
  a: "x" | "y" | "z";
  b: "x" | "y" | "z";
  c: "x" | "y" | "z";
  offsetA: "I" | "J" | "K";
  offsetB: "I" | "J" | "K";
} {
  if (plane === "xz") {
    return { a: "x", b: "z", c: "y", offsetA: "I", offsetB: "K" };
  }
  if (plane === "yz") {
    return { a: "y", b: "z", c: "x", offsetA: "J", offsetB: "K" };
  }
  return { a: "x", b: "y", c: "z", offsetA: "I", offsetB: "J" };
}

function axisValue(position: AxisPosition, axis: "x" | "y" | "z"): number {
  return position[axis];
}

function setAxisValue(
  position: AxisPosition,
  axis: "x" | "y" | "z",
  value: number,
): void {
  position[axis] = value;
}

function centerFromRadius(
  startA: number,
  startB: number,
  endA: number,
  endB: number,
  radius: number,
  clockwise: boolean,
): { a: number; b: number } | null {
  const dx = endA - startA;
  const dy = endB - startB;
  const distance = Math.hypot(dx, dy);
  if (distance < FULL_CIRCLE_EPSILON) {
    return null;
  }
  const radiusAbs = Math.abs(radius);
  if (distance > 2 * radiusAbs + 1e-9) {
    return null;
  }
  const height = Math.sqrt(Math.max(0, radiusAbs * radiusAbs - (distance * distance) / 4));
  const midA = (startA + endA) / 2;
  const midB = (startB + endB) / 2;
  const unitA = -dy / distance;
  const unitB = dx / distance;
  let side = clockwise ? -1 : 1;
  if (radius < 0) {
    side = -side;
  }
  return {
    a: midA + side * height * unitA,
    b: midB + side * height * unitB,
  };
}

function trimCode(code: number): string {
  return Number.isInteger(code) ? String(code) : String(code);
}

function trimNumber(value: number): string {
  return String(value);
}
