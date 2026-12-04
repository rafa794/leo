package app.orion.editor;

import android.net.Uri;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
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
        // The phone's back button goes to the page (Leo uses it as "undo", src/lib/backButton.ts): the WebView steps
        // back in its history; with nothing left there (the start screen) the app closes as usual.
        getOnBackPressedDispatcher()
            .addCallback(
                this,
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView web = getBridge().getWebView();
                        if (web.canGoBack()) web.goBack();
                        else {
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                    }
                }
            );
    }
}
