#include "z_axis.h"
#include "axis.h"


int step_z(int direction, int force_step) {
    static int position = 0;

    StepReturnData step_data = step(axis_info_for('Z'), 1, position, direction, force_step);
    position = step_data.position;

    return step_data.success;
}
