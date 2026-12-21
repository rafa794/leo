package app.orion.editor;

import android.opengl.GLES30;
import android.opengl.GLSurfaceView;
import android.os.SystemClock;
import android.util.Base64;
import android.view.ViewGroup;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Iterator;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * Test only (src/lib/makeupBench.ts): the photo makeup pass drawn natively on a GL view, its data sent once and then only
 * the strength per frame, to see how much a native picture under the page would win over the WebGL + page canvas path.
 */
@CapacitorPlugin(name = "MakeupBench")
public class MakeupBench extends Plugin {
    private GLSurfaceView view;
    private JSObject data;
    private volatile float k = 1;
    private volatile PluginCall pending;
    private int prog;

    private static ByteBuffer buf(String b64) {
        byte[] b = Base64.decode(b64, Base64.DEFAULT);
        ByteBuffer bb = ByteBuffer.allocateDirect(b.length).order(ByteOrder.nativeOrder());
        bb.put(b).position(0);
        return bb;
    }

    private static int shader(int type, String code) {
        int s = GLES30.glCreateShader(type);
        GLES30.glShaderSource(s, code);
        GLES30.glCompileShader(s);
        int[] ok = new int[1];
        GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException(GLES30.glGetShaderInfoLog(s));
        return s;
    }

    private static void tex(int unit, int w, int h, int ifmt, int fmt, int type, ByteBuffer px) {
        int[] t = new int[1];
        GLES30.glGenTextures(1, t, 0);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t[0]);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_NEAREST);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_NEAREST);
        GLES30.glPixelStorei(GLES30.GL_UNPACK_ALIGNMENT, 1);
        GLES30.glTexImage2D(GLES30.GL_TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, px);
    }

    private void setup() throws Exception {
        JSObject d = data;
        int p = GLES30.glCreateProgram();
        GLES30.glAttachShader(p, shader(GLES30.GL_VERTEX_SHADER, "#version 300 es\nin vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }"));
        GLES30.glAttachShader(p, shader(GLES30.GL_FRAGMENT_SHADER, d.getString("fs")));
        GLES30.glBindAttribLocation(p, 0, "p");
        GLES30.glLinkProgram(p);
        GLES30.glUseProgram(p);
        prog = p;
        ByteBuffer quad = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder());
        quad.asFloatBuffer().put(new float[]{-1, -1, 1, -1, -1, 1, 1, 1});
        int[] b = new int[1];
        GLES30.glGenBuffers(1, b, 0);
        GLES30.glBindBuffer(GLES30.GL_ARRAY_BUFFER, b[0]);
        GLES30.glBufferData(GLES30.GL_ARRAY_BUFFER, 32, quad, GLES30.GL_STATIC_DRAW);
        GLES30.glEnableVertexAttribArray(0);
        GLES30.glVertexAttribPointer(0, 2, GLES30.GL_FLOAT, false, 0, 0);
        int w = d.getInt("w"), h = d.getInt("h"), mw = d.getInt("mw"), mh = d.getInt("mh");
        tex(0, w, h, GLES30.GL_RGBA8, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, buf(d.getString("pix")));
        tex(1, mw, mh, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(d.getString("t1")));
        tex(2, mw, mh, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(d.getString("t2")));
        tex(3, mw, mh, GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(d.getString("t3")));
        tex(4, mw, mh, GLES30.GL_RG32F, GLES30.GL_RG, GLES30.GL_FLOAT, buf(d.getString("t4")));
        tex(5, d.getInt("hw"), d.getInt("hh"), GLES30.GL_RGBA32F, GLES30.GL_RGBA, GLES30.GL_FLOAT, buf(d.getString("hash")));
        String lash = d.getString("lash");
        if (lash != null && !lash.isEmpty()) tex(7, d.getInt("lw"), d.getInt("lh"), GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, buf(lash));
        else tex(7, 1, 1, GLES30.GL_R32F, GLES30.GL_RED, GLES30.GL_FLOAT, ByteBuffer.allocateDirect(4).order(ByteOrder.nativeOrder()));
        String[] names = {"uPix", "uLow", "uM1", "uM2", "uM3", "uHash"};
        for (int i = 0; i < names.length; i++) GLES30.glUniform1i(GLES30.glGetUniformLocation(p, names[i]), i);
        GLES30.glUniform1i(GLES30.glGetUniformLocation(p, "uLash"), 7);
        JSONObject ints = d.getJSONObject("ints");
        for (Iterator<String> it = ints.keys(); it.hasNext(); ) {
            String n = it.next();
            JSONArray a = ints.getJSONArray(n);
            int l = GLES30.glGetUniformLocation(p, n);
            if (a.length() == 1) GLES30.glUniform1i(l, a.getInt(0));
            else if (a.length() == 2) GLES30.glUniform2i(l, a.getInt(0), a.getInt(1));
            else GLES30.glUniform4i(l, a.getInt(0), a.getInt(1), a.getInt(2), a.getInt(3));
        }
        setFloats(1);
    }

    private void setFloats(float k) {
        try {
            JSONObject fl = data.getJSONObject("floats");
            for (Iterator<String> it = fl.keys(); it.hasNext(); ) {
                String n = it.next();
                JSONArray a = fl.getJSONArray(n);
                float[] v = new float[a.length()];
                for (int i = 0; i < v.length; i++) v[i] = (float) a.getDouble(i);
                // the products' strengths follow the slider (as the page scales `amt`)
                if (n.equals("uA") || n.equals("uB")) for (int i = 0; i < 4; i++) v[i] *= k;
                if (n.equals("uC")) { v[0] *= k; v[1] *= k; }
                int l = GLES30.glGetUniformLocation(prog, n);
                if (v.length == 1) GLES30.glUniform1f(l, v[0]);
                else if (v.length == 2) GLES30.glUniform2f(l, v[0], v[1]);
                else if (v.length == 3) GLES30.glUniform3f(l, v[0], v[1], v[2]);
                else GLES30.glUniform4f(l, v[0], v[1], v[2], v[3]);
            }
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        long t0 = SystemClock.elapsedRealtime();
        data = call.getData();
        JSONArray rect = data.optJSONArray("rect");
        int rw = rect.optInt(2) - rect.optInt(0), rh = rect.optInt(3) - rect.optInt(1);
        pending = call;
        getActivity().runOnUiThread(() -> {
            view = new GLSurfaceView(getContext());
            view.setEGLContextClientVersion(3);
            view.setRenderer(new GLSurfaceView.Renderer() {
                boolean ready;
                public void onSurfaceCreated(GL10 g, EGLConfig c) {
                    try {
                        setup();
                        ready = true;
                    } catch (Exception e) {
                        PluginCall p = pending;
                        pending = null;
                        if (p != null) p.reject(String.valueOf(e));
                    }
                }
                public void onSurfaceChanged(GL10 g, int w, int h) {
                    GLES30.glViewport(0, 0, w, h);
                }
                public void onDrawFrame(GL10 g) {
                    PluginCall p = pending;
                    if (!ready || p == null) return;
                    long a = System.nanoTime();
                    setFloats(k);
                    GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4);
                    GLES30.glFinish();
                    pending = null;
                    JSObject r = new JSObject();
                    r.put("ms", (System.nanoTime() - a) / 1e6);
                    if (p.getMethodName().equals("load")) r.put("ms", SystemClock.elapsedRealtime() - t0);
                    p.resolve(r);
                }
            });
            view.setRenderMode(GLSurfaceView.RENDERMODE_WHEN_DIRTY);
            view.setZOrderOnTop(true);
            ViewGroup parent = (ViewGroup) bridge.getWebView().getParent();
            parent.addView(view, new ViewGroup.LayoutParams(rw, rh));
        });
    }

    @PluginMethod
    public void frame(PluginCall call) {
        k = call.getFloat("k", 1f);
        pending = call;
        if (view != null) view.requestRender();
    }

    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (view != null) ((ViewGroup) view.getParent()).removeView(view);
            view = null;
            data = null;
            call.resolve();
        });
    }
}

