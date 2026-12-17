package app.orion.editor;

import static org.junit.Assert.assertEquals;

import java.nio.file.Files;
import java.nio.file.Paths;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Same vectors as tests/unit/mixGain.test.ts. */
public class MixGainTest {
    @Test
    public void sharedVectors() throws Exception {
        JSONArray cases = new JSONArray(new String(Files.readAllBytes(Paths.get("../../tests/vectors/mixGain.json")), "UTF-8"));
        for (int c = 0; c < cases.length(); c++) {
            JSONObject o = cases.getJSONObject(c);
            MixGain g = MixGain.fromJson(o.getJSONArray("envelopes"));
            JSONArray t = o.getJSONArray("t"), want = o.getJSONArray("g");
            for (int i = 0; i < t.length(); i++) assertEquals("case " + c + " t=" + t.getDouble(i), want.getDouble(i), g.at(t.getDouble(i)), 1e-5);
        }
    }
}
