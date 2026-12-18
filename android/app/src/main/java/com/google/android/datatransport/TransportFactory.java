package com.google.android.datatransport;

/** Leo: do-nothing stand-in (see Transport): every transport it gives drops what it is sent. */
public interface TransportFactory {
    <T> Transport<T> getTransport(String name, Class<T> payloadType, Encoding encoding, Transformer<T, byte[]> transformer);
}

