/* RNNoise 0.2's NEON path (vec_neon.h) includes os_support.h, which its release doesn't ship: only OPUS_CLEAR is used. */
#ifndef LEO_OS_SUPPORT_H
#define LEO_OS_SUPPORT_H
#include "common.h"
#define OPUS_CLEAR(dst, n) RNN_CLEAR(dst, n)
#endif
