#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <stdint.h>

#include "hardware/spi.h"
#include "pico/stdlib.h"
#include "pico/stdio_usb.h"
#include "pico/multicore.h"

#include "axis.h"
#include "x_axis.h"
#include "y_axis.h"
#include "z_axis.h"
#include "emergency_stop.h"
#include "limit_switches.h"
#include "spindle.h"
#include "debug_uart.h"


#define SEQUENCE_LENGTH 10
uint8_t sequence[SEQUENCE_LENGTH];  // A little box in memory for holding 10 bytes received over SPI


int main() {
    initialise_motion_outputs();
    debug_uart_init();
    debug_printf("boot: UART debug ready on GP16/GP17");
    stdio_init_all();
    while (!stdio_usb_connected()) {
        sleep_ms(10);
    }
    debug_printf("boot: USB command channel connected");

    multicore_launch_core1(monitor_limit_switches);

    char current_step;

    while (true) {

        for (int i = 0; i < SEQUENCE_LENGTH; i++) {
            sequence[i] = (uint8_t)getchar();
        }

        {
            char frame_text[SEQUENCE_LENGTH + 1];
            memcpy(frame_text, sequence, SEQUENCE_LENGTH);
            frame_text[SEQUENCE_LENGTH] = '\0';
            debug_printf("frame: %s", frame_text);
        }

        char success = '1';
        int step_success = 1;

        for (int i = 0; i < SEQUENCE_LENGTH; i++) {

            if (check_emergency_stop() == 1) {
                spindle_on_off(0);

            }

            current_step = sequence[i];
            step_success = 1;

            if (current_step == 'X') {
                step_success = step_x(1, 0);

            }
            else if (current_step == 'x') {
                step_success = step_x(-1, 0);

            }
            else if (current_step == 'Y') {
                step_success = step_y(1, 0);

            }
            else if (current_step == 'y') {
                step_success = step_y(-1, 0);

            }
            else if (current_step == 'Z') {
                step_success = step_z(1, 0);

            }
            else if (current_step == 'z') {
                step_success = step_z(-1, 0);

            }

            // Force steps, ignoring emergency_stop
            else if (current_step == 'A') {
                step_success = step_x(1, 1);
            
            }
            else if (current_step == 'a') {
                step_success = step_x(-1, 1);
            
            }
            else if (current_step == 'B') {
                step_success = step_y(1, 1);
            
            }
            else if (current_step == 'b') {
                step_success = step_y(-1, 1);
            
            }
            else if (current_step == 'C') {
                step_success = step_z(1, 1);
            
            }
            else if (current_step == 'c') {
                step_success = step_z(-1, 1);
            
            }

            // Hold all stepper drivers on (M) or turn them off (m).
            // Steps do not change this. M waits for the drivers to settle.
            else if (current_step == 'M') {
                set_motion_enabled(1);
                step_success = 1;
                debug_printf("motion: enabled");

            }
            else if (current_step == 'm') {
                set_motion_enabled(0);
                step_success = 1;
                debug_printf("motion: disabled");

            }

            // Handle padding characters
            else if (current_step == 'n') {
                // Do nothing
            }

            // Spindle on/off
            else if (current_step == 'S') {
                if (check_emergency_stop() == 0) {
                    spindle_on_off(1);
                    debug_printf("spindle: on");
                }
                else {
                    debug_printf("spindle: on ignored, emergency stop active");
                }

            }
            else if (current_step == 's') {
                spindle_on_off(0);
                debug_printf("spindle: off");

            }

            // Reset emergency stop
            else if (current_step == 'R') {
                reset_emergency_stop();

            }

            // Trigger emergency stop
            else if (current_step == 'E') {
                emergency_stop();
            }

            
            else {
                spindle_on_off(0);

                success = '0';
                step_success = 0;
            }

            debug_printf(
                "cmd: '%c' ok=%d estop=%d",
                current_step,
                step_success,
                check_emergency_stop()
            );

            if (step_success == 0) {
                success = '0';
            }
        }

        debug_printf("reply: %c", success);
        putchar(success);
        fflush(stdout);

    }

    return 0;
}