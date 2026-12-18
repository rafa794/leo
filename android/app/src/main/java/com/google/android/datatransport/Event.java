package com.google.android.datatransport;

/** Leo: do-nothing stand-in (see Transport). */
public final class Event<T> {
    private Event() {}

    public static <T> Event<T> ofData(T data) {
        return new Event<>();
    }
}

