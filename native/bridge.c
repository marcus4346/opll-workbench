#include <stdint.h>
#include <string.h>
#include "../vendor/emu2413/emu2413.h"

enum { OUTPUTS = 14, MAX_FRAMES = 512 };

static float buffer[MAX_FRAMES * (OUTPUTS + 1)];

void *workbench_new(uint32_t clock, uint32_t rate, uint32_t type) {
    OPLL *opll = OPLL_new(clock, rate);
    if (opll != 0) {
        OPLL_setChipType(opll, type ? 1 : 0);
        OPLL_resetPatch(opll, type ? OPLL_VRC7_TONE : OPLL_2413_TONE);
    }
    return opll;
}

void workbench_delete(OPLL *opll) {
    if (opll != 0) OPLL_delete(opll);
}

void workbench_write(OPLL *opll, uint32_t address, uint32_t value) {
    uint8_t rhythm = opll->rhythm_mode;
    OPLL_writeReg(opll, address, value);
    if (rhythm != opll->rhythm_mode) {
        memset(opll->ch_out + 6, 0, (OUTPUTS - 6) * sizeof(opll->ch_out[0]));
    }
}

void workbench_mute(OPLL *opll, uint32_t mask) { OPLL_setOutputMute(opll, mask); }

float *workbench_buffer(void) { return buffer; }

void workbench_render(OPLL *opll, uint32_t frames) {
    for (uint32_t i = 0; i < frames && i < MAX_FRAMES; ++i) {
        float *out = buffer + i * (OUTPUTS + 1);
        out[0] = OPLL_calc(opll) / 32768.0f;
        for (uint32_t voice = 0; voice < OUTPUTS; ++voice) {
            out[voice + 1] = (opll->output_mute & (1u << voice)) ? 0.0f : opll->ch_out[voice] / 4096.0f;
        }
    }
}

uint32_t workbench_envelope(OPLL *opll, uint32_t slot) {
    if (slot >= 18) return 127;
    return opll->slot[slot].eg_out | (opll->slot[slot].eg_state << 8);
}
