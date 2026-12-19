#include "emergency_stop.h"
#include <stdio.h>
#include "spindle.h"
#include "debug_uart.h"

static volatile int machine_emergency_stopped = 0;

void emergency_stop() {
    int already_stopped = machine_emergency_stopped;
    machine_emergency_stopped = 1;
    spindle_on_off(0);  // Turns the spindle motor off
    if (already_stopped == 0) {
        debug_printf("estop: latched");
    }
}

void reset_emergency_stop() {
    int was_stopped = machine_emergency_stopped;
    machine_emergency_stopped = 0;
    if (was_stopped == 1) {
        debug_printf("estop: reset");
    }
}

int check_emergency_stop() {
    return machine_emergency_stopped;
}