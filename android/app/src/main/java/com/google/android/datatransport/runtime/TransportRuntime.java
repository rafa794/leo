package com.google.android.datatransport.runtime;

import android.content.Context;
import com.google.android.datatransport.Transport;
import com.google.android.datatransport.TransportFactory;

/** Leo: do-nothing stand-in (see com.google.android.datatransport.Transport): nothing is ever sent. */
public final class TransportRuntime {
    private static final TransportRuntime INSTANCE = new TransportRuntime();
    private static final Transport<Object> DROP = event -> {};

    private TransportRuntime() {}

    public static void initialize(Context context) {}

    public static TransportRuntime getInstance() {
        return INSTANCE;
    }

    @SuppressWarnings("unchecked")
    public TransportFactory newFactory(Destination destination) {
        return new TransportFactory() {
            @Override
            public <T> Transport<T> getTransport(String name, Class<T> payloadType, com.google.android.datatransport.Encoding encoding, com.google.android.datatransport.Transformer<T, byte[]> transformer) {
                return (Transport<T>) (Transport<?>) DROP;
            }
        };
    }
}

