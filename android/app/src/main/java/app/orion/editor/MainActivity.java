package app.orion.editor;

import android.net.Uri;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GalleryPlugin.class);
        super.onCreate(savedInstanceState);
        // Items picked in Leo's own gallery go straight to the editor's file input (real files, nothing copied);
        // any other file input still opens the system picker.
        getBridge()
            .getWebView()
            .setWebChromeClient(
                new BridgeWebChromeClient(getBridge()) {
                    @Override
                    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                        Uri[] picked = GalleryPlugin.takePending();
                        if (picked != null) {
                            callback.onReceiveValue(picked);
                            return true;
                        }
                        return super.onShowFileChooser(view, callback, params);
                    }
                }
            );
    }
}
