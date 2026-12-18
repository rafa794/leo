package com.google.android.datatransport;

/** Leo: do-nothing stand-in (see Transport). */
public final class Encoding {
    private Encoding() {}

    public static Encoding of(String name) {
        return new Encoding();
    }
}

