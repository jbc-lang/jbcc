/* Preloaded into TAFC so that every time stamp in a fixture is the same. */
#include <time.h>

time_t time(time_t *out)
{
    time_t fixed = 1800000000;
    if (out) *out = fixed;
    return fixed;
}
