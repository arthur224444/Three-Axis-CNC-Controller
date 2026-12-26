/** Firmware alphabet. Letter case is significant. */
export const PROTOCOL_ALPHABET = "XxYyZzAaBbCcMmSsERn";

/** Software position in millimetres. One firmware step is treated as 1 mm. */
export type AxisPosition = {
  x: number;
  y: number;
  z: number;
};

/** Jog and forced-step letters. These need Enable motion first. */
export const STEP_LETTERS = "XxYyZzAaBbCc";

export type CommandDef = {
  letter: string;
  label: string;
  path: string;
};

export const JOG: CommandDef[] = [
  { letter: "x", label: "Step X negative (x)", path: "/axis/x/backward" },
  { letter: "X", label: "Step X positive (X)", path: "/axis/x/forward" },
  { letter: "y", label: "Step Y negative (y)", path: "/axis/y/backward" },
  { letter: "Y", label: "Step Y positive (Y)", path: "/axis/y/forward" },
  { letter: "z", label: "Step Z negative (z)", path: "/axis/z/backward" },
  { letter: "Z", label: "Step Z positive (Z)", path: "/axis/z/forward" },
];

export const FORCED: CommandDef[] = [
  { letter: "a", label: "Force step X negative (a)", path: "/axis/x/backward/forced" },
  { letter: "A", label: "Force step X positive (A)", path: "/axis/x/forward/forced" },
  { letter: "b", label: "Force step Y negative (b)", path: "/axis/y/backward/forced" },
  { letter: "B", label: "Force step Y positive (B)", path: "/axis/y/forward/forced" },
  { letter: "c", label: "Force step Z negative (c)", path: "/axis/z/backward/forced" },
  { letter: "C", label: "Force step Z positive (C)", path: "/axis/z/forward/forced" },
];

export const MOTION_ENABLE: CommandDef = {
  letter: "M",
  label: "Enable motion",
  path: "/motion/enable",
};

export const MOTION_DISABLE: CommandDef = {
  letter: "m",
  label: "Disable motion",
  path: "/motion/disable",
};

export const SPINDLE_ON: CommandDef = {
  letter: "S",
  label: "Spindle on (S)",
  path: "/spindle/on",
};

export const SPINDLE_OFF: CommandDef = {
  letter: "s",
  label: "Spindle off (s)",
  path: "/spindle/off",
};

export const ESTOP_TRIGGER: CommandDef = {
  letter: "E",
  label: "Emergency stop (E)",
  path: "/emergency-stop",
};

export const ESTOP_RESET: CommandDef = {
  letter: "R",
  label: "Reset emergency stop (R)",
  path: "/emergency-stop/reset",
};

export const NOOP: CommandDef = {
  letter: "n",
  label: "Padding / no-op (n)",
  path: "/noop",
};

export type InvalidChar = {
  character: string;
  index: number;
};

export function containsStepCommand(commands: string): boolean {
  for (const character of commands) {
    if (STEP_LETTERS.includes(character)) {
      return true;
    }
  }
  return false;
}

/** Last M/m in a command string wins. Other characters leave the flag alone. */
export function motionEnabledAfter(commands: string, current: boolean): boolean {
  let enabled = current;
  for (const character of commands) {
    if (character === "M") {
      enabled = true;
    } else if (character === "m") {
      enabled = false;
    }
  }
  return enabled;
}

export function findInvalidCommandChar(commands: string): InvalidChar | null {
  for (let index = 0; index < commands.length; index += 1) {
    const character = commands[index];
    if (!PROTOCOL_ALPHABET.includes(character)) {
      return { character, index };
    }
  }
  return null;
}

/**
 * Temporary: S/s are not sent to the controller (spindle relay is unwired).
 * Consecutive identical spindle letters collapse to one prompt.
 */
export type CommandSegment =
  | { kind: "spindle-on" }
  | { kind: "spindle-off" }
  | { kind: "send"; commands: string };

export function splitManualSpindle(commands: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let pending = "";

  function flushSend() {
    if (pending.length === 0) {
      return;
    }
    segments.push({ kind: "send", commands: pending });
    pending = "";
  }

  for (const character of commands) {
    if (character !== "S" && character !== "s") {
      pending += character;
      continue;
    }
    flushSend();
    const kind = character === "S" ? "spindle-on" : "spindle-off";
    const previous = segments[segments.length - 1];
    if (previous?.kind === kind) {
      continue;
    }
    segments.push({ kind });
  }
  flushSend();
  return segments;
}

export function axisPairs(defs: CommandDef[]): [CommandDef, CommandDef][] {
  const pairs: [CommandDef, CommandDef][] = [];
  for (let i = 0; i < defs.length; i += 2) {
    pairs.push([defs[i], defs[i + 1]]);
  }
  return pairs;
}

/** Apply protocol step letters to a known software position. Other letters are ignored. */
export function applyMotionLetters(
  position: AxisPosition,
  commands: string,
): AxisPosition {
  const next = { ...position };
  for (const character of commands) {
    if (character === "X" || character === "A") {
      next.x += 1;
    } else if (character === "x" || character === "a") {
      next.x -= 1;
    } else if (character === "Y" || character === "B") {
      next.y += 1;
    } else if (character === "y" || character === "b") {
      next.y -= 1;
    } else if (character === "Z" || character === "C") {
      next.z += 1;
    } else if (character === "z" || character === "c") {
      next.z -= 1;
    }
  }
  return next;
}

export function formatPosition(position: AxisPosition | null): string {
  if (position === null) {
    return "unknown";
  }
  return `X ${position.x}  Y ${position.y}  Z ${position.z} mm`;
}
