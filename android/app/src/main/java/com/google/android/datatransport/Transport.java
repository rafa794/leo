package com.google.android.datatransport;

/**
 * Leo: do-nothing stand-ins for Google's datatransport library, which MediaPipe Tasks uses only to send usage
 * statistics to Google. The real library is excluded in app/build.gradle; nothing leaves the phone.
 */
public interface Transport<T> {
    void send(Event<T> event);
}

