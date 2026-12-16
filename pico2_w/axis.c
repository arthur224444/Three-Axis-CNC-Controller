#include "axis.h"
#include "pico/stdlib.h"
#include "pin.h"
#include "emergency_stop.h"

// Enable is active-low: 0 powers the driver, 1 turns the coils off.
// Motion stays in whichever state the last M/m command set. Steps only pulse.

int ENA_SETTLE_TIME_MS = 250;
int PUL_TIME_MS = 1;
int DIR_TIME_MS = 5;

static const AxisInfo all_axes[] = {
    {.ena_pin = 9, .dir_pin = 8, .pul_pin = 7, .axis_label = 'X'},
    {.ena_pin = 12, .dir_pin = 11, .pul_pin = 10, .axis_label = 'Y'},
    {.ena_pin = 15, .dir_pin = 14, .pul_pin = 13, .axis_label = 'Z'},
};

static const int AXIS_COUNT = 3;
static int outputs_ready = 0;
static int motion_enabled = 0;

static void configure_axis_outputs(AxisInfo axis_info) {
    initialise_output_pin_level(axis_info.pul_pin, 0);
    initialise_output_pin_level(axis_info.dir_pin, 0);
    initialise_output_pin_level(axis_info.ena_pin, 1);
}

void initialise_motion_outputs(void) {
    if (outputs_ready == 1) {
        return;
    }

    for (int i = 0; i < AXIS_COUNT; i++) {
        configure_axis_outputs(all_axes[i]);
    }
    outputs_ready = 1;
    motion_enabled = 0;
}

AxisInfo axis_info_for(char label) {
    for (int i = 0; i < AXIS_COUNT; i++) {
        if (all_axes[i].axis_label == label) {
            return all_axes[i];
        }
    }

    AxisInfo missing = {.ena_pin = -1, .dir_pin = -1, .pul_pin = -1, .axis_label = '?'};
    return missing;
}

void set_motion_enabled(int enabled) {
    initialise_motion_outputs();

    int on = (enabled == 1) ? 1 : 0;
    int level = (on == 1) ? 0 : 1;
    for (int i = 0; i < AXIS_COUNT; i++) {
        set_pin(all_axes[i].ena_pin, level);
    }
    motion_enabled = on;

    if (on == 1) {
        sleep_ms(ENA_SETTLE_TIME_MS);
    }
}

StepReturnData step(AxisInfo axis_info, int pins_initialised, int position, int direction, int force_step) {
    int success = 0;

    initialise_motion_outputs();
    pins_initialised = 1;

    if (motion_enabled == 1 && axis_info.pul_pin >= 0 &&
        (check_emergency_stop() == 0 || force_step == 1)) {

        if (direction == 1) {
            set_pin(axis_info.dir_pin, 1);
        }
        else {
            set_pin(axis_info.dir_pin, 0);
        }
        sleep_ms(DIR_TIME_MS);

        if (check_emergency_stop() == 0 || force_step == 1) {
            set_pin(axis_info.pul_pin, 1);
            sleep_ms(PUL_TIME_MS);
            set_pin(axis_info.pul_pin, 0);

            if (direction == 1) {
                position++;
            }
            else {
                position--;
            }
            success = 1;
        }
    }

    StepReturnData data;
    data.pins_initialised = pins_initialised;
    data.position = position;
    data.success = success;

    return data;
}
