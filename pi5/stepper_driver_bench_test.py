"""BENCH TEST ONLY — do not use this file to understand the rest of the codebase.

This is a one-off program for checking that a stepper motor and its driver
still move. It is inconsistent with the CNC controller. It only works with one
particular, unfinished wiring of the machine, and it will not be used in the
finished setup.

Do not infer pinouts, enable polarity, step timing, architecture, or any other
behaviour of the real machine from this script. Those details live elsewhere.
This file must not inform changes to the rest of the project.
"""

from gpiozero import OutputDevice
import time

# GPIO numbers below are for this bench wiring only.
PUL_PIN = 23
DIR_PIN = 18
ENA_PIN = 24

pul = OutputDevice(PUL_PIN, active_high=True, initial_value=False)
direction_line = OutputDevice(DIR_PIN, active_high=True, initial_value=False)
ena = OutputDevice(ENA_PIN, active_high=True, initial_value=False)

STEP_INTERVAL_S = 0.0004
PULSE_HIGH_S = 0.001
DIR_SETUP_S = 0.005
ENA_SETTLE_S = 0.25

DIR_FORWARD_ACTIVE = True

def set_enabled(enabled: bool):
    print(f"Setting enabled to : {enabled}")
    ena.off() if enabled else ena.on()

def set_direction(forward: bool):
    active = DIR_FORWARD_ACTIVE if forward else (not DIR_FORWARD_ACTIVE)
    direction_line.on() if active else direction_line.off()
    time.sleep(DIR_SETUP_S)

def step_once():
    pul.on()
    time.sleep(PULSE_HIGH_S)
    pul.off()

def main():
    set_enabled(True)
    time.sleep(ENA_SETTLE_S)

    pattern = [True, True, True]
    i = 0
    try:
        while True:
            forward = pattern[i]
            set_direction(forward)
            t0 = time.time()
            print("Stepping!...")
            step_once()
            remaining = STEP_INTERVAL_S - (time.time() - t0)
            if remaining > 0:
                time.sleep(remaining)
            i = (i + 1) % len(pattern)
    except KeyboardInterrupt:
        pass
    finally:
        set_enabled(False)

def main2():
    pin_num = 26
    pin = OutputDevice(pin_num, active_high=True, initial_value=False)
    pin.on()
    print("Switched pin on")
    time.sleep(100)
    print("Program finished")

if __name__ == "__main__":
    main()
