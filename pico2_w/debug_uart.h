#ifndef DEBUG_UART_H
#define DEBUG_UART_H

// UART0 debug output on GP16 (TX) and GP17 (RX).
// USB stdio remains the CNC command channel; do not use printf() for logs.

void debug_uart_init(void);
void debug_printf(const char *fmt, ...);

#endif
