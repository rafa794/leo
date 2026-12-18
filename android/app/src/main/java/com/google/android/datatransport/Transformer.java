package com.google.android.datatransport;

/** Leo: do-nothing stand-in (see Transport). */
public interface Transformer<T, U> {
    U apply(T input);
}

