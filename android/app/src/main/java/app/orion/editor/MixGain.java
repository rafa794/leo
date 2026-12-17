package app.orion.editor;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Volume of one sound piece of the native mix (NativeMix): the product of its envelopes (the clip's and every compound
 * clip it lives in). Same maths as wireGain in src/lib/timeline.ts; tests/vectors/mixGain.json keeps the two equal.
 * Volume keyframes arrive sampled every 20 ms (linear in between), as the JS mix used them.
 */
final class MixGain {
    static final class Env {
        double start, end, volume, fadeIn, fadeOut, volT0, volStep;
        float[] vol;
    }

    final Env[] envs;

    MixGain(Env[] envs) { this.envs = envs; }

    static MixGain fromJson(JSONArray a) throws Exception {
        Env[] out = new Env[a.length()];
        for (int i = 0; i < out.length; i++) {
            JSONObject o = a.getJSONObject(i);
            Env e = new Env();
            e.start = o.getDouble("start");
            e.end = o.getDouble("end");
            e.volume = o.getDouble("volume");
            e.fadeIn = o.getDouble("fadeIn");
            e.fadeOut = o.getDouble("fadeOut");
            JSONArray v = o.optJSONArray("vol");
            if (v != null && v.length() > 0) {
                e.vol = new float[v.length()];
                for (int k = 0; k < e.vol.length; k++) e.vol[k] = (float) v.getDouble(k);
                e.volT0 = o.getDouble("volT0");
                e.volStep = o.getDouble("volStep");
            }
            out[i] = e;
        }
        return new MixGain(out);
    }

    static double env(Env e, double t) {
        double v = e.volume;
        if (e.vol != null && e.volStep > 0) {
            int n = e.vol.length;
            double x = Math.max(0, Math.min(n - 1, (t - e.volT0) / e.volStep));
            int k = Math.min(n - 2, (int) Math.floor(x));
            v = k < 0 ? e.vol[0] : e.vol[k] + (e.vol[k + 1] - e.vol[k]) * (x - k);
        }
        if (e.fadeIn > 0 && t < e.start + e.fadeIn) v *= Math.max(0, (t - e.start) / e.fadeIn);
        if (e.fadeOut > 0 && t > e.end - e.fadeOut) v *= Math.max(0, (e.end - t) / e.fadeOut);
        return v;
    }

    double at(double t) {
        double g = 1;
        for (Env e : envs) g *= env(e, t);
        return g;
    }

    /** true when the gain never changes (no keys, no fades): one multiply per piece */
    boolean constant() {
        for (Env e : envs) if (e.vol != null || e.fadeIn > 0 || e.fadeOut > 0) return false;
        return true;
    }
}
