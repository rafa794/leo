package app.orion.editor;

import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** Leo is on screen (an export that ends then needs no notification, the page shows it) */
    static volatile boolean visible = false;

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
    }

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GalleryPlugin.class);
        registerPlugin(NativeExportPlugin.class);
        registerPlugin(NativeAiPlugin.class);
        registerPlugin(NativeWhisperPlugin.class);
        registerPlugin(NativeVisionPlugin.class);
        registerPlugin(PhotoSave.class);
        registerPlugin(MakeupBench.class);
        registerPlugin(RetouchView.class);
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
        // When Android kills the page's process (out of memory, e.g. a big photo tool), nobody handled it and the
        // WebView closed the whole app. Now Leo starts again on a fresh WebView instead (projects are saved as you go).
        getBridge()
            .addWebViewListener(
                new WebViewListener() {
                    @Override
                    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                        // the dead WebView can't be used again: out of the window now, destroyed with the old activity
                        ViewGroup parent = (ViewGroup) view.getParent();
                        if (parent != null) parent.removeView(view);
                        new Handler(Looper.getMainLooper()).post(MainActivity.this::recreate);
                        return true;
                    }
                }
            );
        // The phone's back button asks the page (Leo uses it as "undo", src/lib/backButton.ts, window.__orionBack); when
        // the page has nothing to do (the start screen) the app closes as usual. Not the WebView history: entries pushed
        // without a tap can be skipped, which closed the app.
        getOnBackPressedDispatcher()
            .addCallback(
                this,
                new OnBackPressedCallback(true) {
                    @Override
                    public void handleOnBackPressed() {
                        WebView web = getBridge().getWebView();
                        web.evaluateJavascript(
                            "(window.__orionBack && window.__orionBack()) ? 1 : 0",
                            r -> {
                                if ("1".equals(r)) return;
                                setEnabled(false);
                                getOnBackPressedDispatcher().onBackPressed();
                                setEnabled(true);
                            }
                        );
                    }
                }
            );
    }
}
