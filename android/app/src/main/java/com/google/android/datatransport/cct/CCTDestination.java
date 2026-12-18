package com.google.android.datatransport.cct;

import com.google.android.datatransport.runtime.Destination;

/** Leo: do-nothing stand-in (see com.google.android.datatransport.Transport). */
public final class CCTDestination implements Destination {
    public static final CCTDestination INSTANCE = new CCTDestination();
    public static final CCTDestination LEGACY_INSTANCE = INSTANCE;

    private CCTDestination() {}
}

