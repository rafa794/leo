// EfficientTAM-Ti at 512 px (Apache-2.0): tap an object in one picture and get its mask in the next ones. Four ncnn graphs
// (scripts/etam/mk.py): enc (picture -> features), mem (features + memory), dec (-> masks 128x128), menc (mask -> memory).
// The memory is fixed: first picture + the last two, pointers of the first + the last three (same result as the full one).
#pragma once
#include "leoatt.h"
#include <pipelinecache.h>
#include <string>
#include <algorithm>
#include <deque>

struct Etam {
    static constexpr int S = 512, T = 1024, M = 64, L = 128;
    ncnn::Net enc, mem, dec, menc;
    ncnn::PipelineCache *cache = nullptr;
    float G[2][128], E1[256], NP[256];
    ~Etam() { enc.clear(); mem.clear(); dec.clear(); menc.clear(); delete cache; }

    // gpu: <dir>/etam_x.gpu.param, else etam_x.cpu.param; the weights are the same files
    bool load(const std::string &dir, bool gpu, const std::string &cacheFile) {
        FILE *f = fopen((dir + "/etam_prompt.bin").c_str(), "rb");
        if (!f) return false;
        bool ok = fread(G, 4, 256, f) == 256 && fread(E1, 4, 256, f) == 256 && fread(NP, 4, 256, f) == 256;
        fclose(f);
        if (!ok) return false;
        bool had = false;
        if (gpu) { cache = new ncnn::PipelineCache(ncnn::get_gpu_device()); had = !cacheFile.empty() && cache->load_cache(cacheFile.c_str()) == 0; }
        struct { ncnn::Net &n; const char *name; } all[] = {{enc, "enc"}, {mem, "mem"}, {dec, "dec"}, {menc, "menc"}};
        for (auto &a : all) {
            a.n.opt.use_vulkan_compute = gpu; a.n.opt.num_threads = 4; a.n.opt.pipeline_cache = cache;
            // (sums at half precision lose the object after ~25 pictures; full ones take the same time on the S22)
            if (gpu) { leo::add(a.n); a.n.opt.use_fp16_arithmetic = false; }
            std::string p = dir + "/etam_" + a.name;
            if (a.n.load_param((p + (gpu ? ".gpu.param" : ".cpu.param")).c_str()) || a.n.load_model((p + ".bin").c_str())) return false;
        }
        if (gpu && !had && !cacheFile.empty()) { std::string t = cacheFile + ".tmp"; if (cache->save_cache(t.c_str()) == 0) rename(t.c_str(), cacheFile.c_str()); }
        return true;
    }
};

/** what is remembered of a picture: 1024 x 64 and 4 x 64 numbers */
struct EtamMem { ncnn::Mat m, p; };

struct EtamTrack {
    Etam &e;
    EtamMem first; std::deque<EtamMem> last;
    bool part = false; // only the tapped part of the thing, not all of it
    explicit EtamTrack(Etam &x) : e(x) {}

    // rgba: 512x512 picture (squashed). point: 0..1, only for the first picture. out: 128x128 logits. score > 0: object seen
    bool step(const unsigned char *rgba, const float *point, float *out, float &score, EtamMem *mem = nullptr) {
        auto back = [&](int n, int i) -> const EtamMem & { int k = (int) last.size() - n + i; return k < 0 ? first : last[k]; };
        if (!point && first.m.empty()) return false;
        EtamMem now;
        const EtamMem *ms[3] = {&first, &back(2, 0), &back(2, 1)}, *ps[4] = {&first, &back(3, 0), &back(3, 1), &back(3, 2)};
        if (!look(rgba, point, ms, ps, out, score, &now)) return false;
        if (point) { first = now; last.clear(); }
        else { last.push_back(now); if (last.size() > 3) last.pop_front(); }
        if (mem) *mem = now;
        return true;
    }

    // a picture between two already done ones (nothing is remembered of it): 97 % like following every picture
    bool between(const unsigned char *rgba, const EtamMem &a, const EtamMem &b, float *out, float &score) {
        if (first.m.empty()) return false;
        const EtamMem *ms[3] = {&first, &a, &b}, *ps[4] = {&first, &a, &a, &b};
        return look(rgba, nullptr, ms, ps, out, score, nullptr);
    }

private:
    bool look(const unsigned char *rgba, const float *point, const EtamMem *const *ms, const EtamMem *const *ps, float *out, float &score, EtamMem *now) {
        const int S = Etam::S, L = Etam::L;
        ncnn::Mat x = ncnn::Mat::from_pixels(rgba, ncnn::Mat::PIXEL_RGBA2RGB, S, S);
        const float mean[] = {123.675f, 116.28f, 103.53f}, norm[] = {1 / 58.395f, 1 / 57.12f, 1 / 57.375f};
        x.substract_mean_normalize(mean, norm);
        ncnn::Mat f, g;
        { ncnn::Extractor a = e.enc.create_extractor(); a.input("in0", x); if (a.extract("out0", f)) return false; }
        if (point) g = f;
        else {
            ncnn::Mat b(Etam::M, 3 * Etam::T + 16);
            auto put = [&](int row, const ncnn::Mat &s) { memcpy(b.row(row), s.data, (size_t) s.w * s.h * 4); };
            for (int i = 0; i < 3; i++) put(i * Etam::T, ms[i]->m);
            for (int i = 0; i < 4; i++) put(3 * Etam::T + i * 4, ps[i]->p);
            ncnn::Extractor a = e.mem.create_extractor(); a.input("in0", f); a.input("in1", b); if (a.extract("out0", g)) return false;
        }
        ncnn::Mat sp(256, 3), masks, iou, sc, ptr;
        for (int r = 0; r < 3; r++) memcpy(sp.row(r), e.NP, 1024);
        if (point) {
            float u = (point[0] * S + .5f) / S * 2 - 1, v = (point[1] * S + .5f) / S * 2 - 1, *r = sp.row(0);
            for (int i = 0; i < 128; i++) { float a = 6.2831853f * (u * e.G[0][i] + v * e.G[1][i]); r[i] = sinf(a) + e.E1[i]; r[i + 128] = cosf(a) + e.E1[i + 128]; }
        }
        { ncnn::Extractor a = e.dec.create_extractor(); a.input("in0", g); a.input("in1", sp); if (a.extract("out0", masks) || a.extract("out1", iou) || a.extract("out2", sc) || a.extract("out3", ptr)) return false; }
        score = ((float *) sc)[0];
        const float *q = iou; int k = 0;
        // the tapped picture: the 3 masks are the whole thing, a small part, a bigger part (a tap on a dog's harness scored
        // the harness best): the whole, unless a part is nearly sure and the whole isn't (a plain thing: its whole is half
        // the background); later ones: the best
        if (point) { int p = q[3] > q[2] ? 2 : 1; if (part || (q[p + 1] > .85f && q[p + 1] - q[1] > .25f)) k = p; }
        else for (int i = 1; i < 3; i++) if (q[i + 1] > q[k + 1]) k = i;
        if (score > 0) memcpy(out, masks.channel(k), L * L * 4); else for (int i = 0; i < L * L; i++) out[i] = -10;
        if (!now) return true;
        ncnn::Mat mm(S, S, 1), v;
        float *o = mm.channel(0);
        for (int y = 0; y < S; y++) {  // the mask at 512, bilinear, as the model wants it: -10…10
            float fy = std::min(std::max((y + .5f) / 4 - .5f, 0.f), L - 1.f); int y0 = std::min((int) fy, L - 2); fy -= y0;
            for (int i = 0; i < S; i++) {
                float fx = std::min(std::max((i + .5f) / 4 - .5f, 0.f), L - 1.f); int x0 = std::min((int) fx, L - 2); fx -= x0;
                const float *r = out + y0 * L + x0;
                float h = (r[0] * (1 - fx) + r[1] * fx) * (1 - fy) + (r[L] * (1 - fx) + r[L + 1] * fx) * fy;
                *o++ = point ? (h > 0 ? 10.f : -10.f) : 20.f / (1.f + expf(-h)) - 10.f;
            }
        }
        { ncnn::Extractor a = e.menc.create_extractor(); a.input("in0", f); a.input("in1", mm); if (a.extract("out0", v)) return false; }
        now->p = ncnn::Mat(Etam::M, 4); memcpy(now->p.data, ptr.row(k), 1024);
        now->m = v.clone();
        return true;
    }
};
