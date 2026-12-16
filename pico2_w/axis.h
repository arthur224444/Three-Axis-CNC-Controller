#ifndef AXIS_H
#define AXIS_H

typedef struct {
    int ena_pin;
    int dir_pin;
    int pul_pin;
    char axis_label;
} AxisInfo;

typedef struct {
    int position;
    int pins_initialised;
    int success;
} StepReturnData;

void initialise_motion_outputs(void);

void set_motion_enabled(int enabled);

AxisInfo axis_info_for(char label);

StepReturnData step(AxisInfo, int, int, int, int);

#endif