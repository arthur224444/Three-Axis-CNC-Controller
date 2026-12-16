#include "x_axis.h"
#include "axis.h"


int step_x(int direction, int force_step) {
    static int position = 0;

    StepReturnData step_data = step(axis_info_for('X'), 1, position, direction, force_step);
    position = step_data.position;

    return step_data.success;
}
