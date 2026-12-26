import type { AxisPosition } from "./commands";

/**
 * Millimetres travelled by one firmware step on each axis.
 * Replace these after measuring the ballscrews. Each value must be > 0.
 *
 * Example: 200 X steps move 25 mm → MM_PER_STEP_X = 25 / 200 = 0.125
 */
export const MM_PER_STEP_X = 1;
export const MM_PER_STEP_Y = 1;
export const MM_PER_STEP_Z = 1;

export type MachineAxis = "x" | "y" | "z";

export function mmPerStep(axis: MachineAxis): number {
  if (axis === "x") {
    return MM_PER_STEP_X;
  }
  if (axis === "y") {
    return MM_PER_STEP_Y;
  }
  return MM_PER_STEP_Z;
}

export function axisFromWord(letter: string): MachineAxis {
  const upper = letter.toUpperCase();
  if (upper === "X" || upper === "A" || upper === "I") {
    return "x";
  }
  if (upper === "Y" || upper === "B" || upper === "J") {
    return "y";
  }
  return "z";
}

export function stepsToMm(axis: MachineAxis, steps: number): number {
  return steps * mmPerStep(axis);
}

export function mmToSteps(axis: MachineAxis, mm: number): number {
  return Math.round(mm / mmPerStep(axis));
}

export function formatMm(mm: number): string {
  const rounded = Math.round(mm * 10000) / 10000;
  return String(rounded);
}

export function formatScaleSummary(): string {
  return (
    `X ${formatMm(MM_PER_STEP_X)} mm/step, ` +
    `Y ${formatMm(MM_PER_STEP_Y)} mm/step, ` +
    `Z ${formatMm(MM_PER_STEP_Z)} mm/step`
  );
}

export function formatPosition(position: AxisPosition | null): string {
  if (position === null) {
    return "unknown";
  }
  return (
    `X ${formatMm(stepsToMm("x", position.x))}  ` +
    `Y ${formatMm(stepsToMm("y", position.y))}  ` +
    `Z ${formatMm(stepsToMm("z", position.z))} mm`
  );
}
