#include "debug_uart.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "hardware/gpio.h"
#include "hardware/sync.h"
#include "hardware/uart.h"
#include "pico/stdlib.h"

#define DEBUG_UART_ID uart0
#define DEBUG_UART_BAUD 115200
#define DEBUG_UART_TX_PIN 16
#define DEBUG_UART_RX_PIN 17
#define DEBUG_UART_BUF_SIZE 192

static spin_lock_t *debug_uart_lock;
static int debug_uart_ready = 0;

void debug_uart_init(void) {
    if (debug_uart_ready == 1) {
        return;
    }

    uart_init(DEBUG_UART_ID, DEBUG_UART_BAUD);
    gpio_set_function(DEBUG_UART_TX_PIN, GPIO_FUNC_UART);
    gpio_set_function(DEBUG_UART_RX_PIN, GPIO_FUNC_UART);
    uart_set_hw_flow(DEBUG_UART_ID, false, false);
    uart_set_format(DEBUG_UART_ID, 8, 1, UART_PARITY_NONE);
    uart_set_fifo_enabled(DEBUG_UART_ID, true);

    debug_uart_lock = spin_lock_init((uint)spin_lock_claim_unused(true));
    debug_uart_ready = 1;
}

void debug_printf(const char *fmt, ...) {
    char buf[DEBUG_UART_BUF_SIZE];
    va_list args;
    int written;
    size_t len;
    uint32_t irq_state;

    if (debug_uart_ready == 0 || fmt == NULL) {
        return;
    }

    va_start(args, fmt);
    written = vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);

    if (written < 0) {
        return;
    }

    buf[sizeof(buf) - 1] = '\0';
    len = strlen(buf);
    if (len == 0 || buf[len - 1] != '\n') {
        if (len + 1 < sizeof(buf)) {
            buf[len] = '\n';
            buf[len + 1] = '\0';
            len += 1;
        } else {
            buf[sizeof(buf) - 2] = '\n';
            buf[sizeof(buf) - 1] = '\0';
            len = sizeof(buf) - 1;
        }
    }

    irq_state = spin_lock_blocking(debug_uart_lock);
    uart_write_blocking(DEBUG_UART_ID, (const uint8_t *)buf, len);
    spin_unlock(debug_uart_lock, irq_state);
}
