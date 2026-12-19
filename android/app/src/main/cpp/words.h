// «Traducir vídeo» (block 5 of docs/agents/native-inventory.md): runs the Firefox Translations models (Mozilla, MPL-2.0,
// architecture "base-memory": 6 encoder layers with attention, 4 decoder layers with an SSRU) on the processor. No library:
// the file reader, the SentencePiece (unigram) text ↔ numbers part and the network are all here, whole numbers of 8 bits
// as the files have them. Small model, word by word: a GPU has nothing to gain. Checked against numpy / sentencepiece.
#pragma once
#include <algorithm>
#include <atomic>
#include <cfloat>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>
#if defined(__aarch64__)
#include <arm_neon.h>
#if defined(__ANDROID__)
#include <sys/auxv.h>
#endif
#endif

namespace words {
typedef std::vector<float> Vec;
typedef int8_t i8;

inline std::string slurp(const std::string &p) {
    FILE *f = fopen(p.c_str(), "rb"); if (!f) throw std::runtime_error("no " + p);
    std::string s; fseek(f, 0, SEEK_END); s.resize(ftell(f)); fseek(f, 0, SEEK_SET);
    size_t n = fread(&s[0], 1, s.size(), f); fclose(f); if (n != s.size()) throw std::runtime_error("read " + p); return s;
}

// ---- sums of products of 8-bit numbers ----
#if defined(__aarch64__)
inline bool hasDot() {
#if defined(__ANDROID__)
    static const bool d = getauxval(AT_HWCAP) & (1 << 20); return d; // HWCAP_ASIMDDP
#else
    return true;
#endif
}
/** x · 4 rows of w at once (n a multiple of 16) */
__attribute__((target("dotprod"))) inline void dot4(const i8 *x, const i8 *w, int n, int32_t *o) {
    int32x4_t a = vdupq_n_s32(0), b = a, c = a, d = a; const i8 *w1 = w + n, *w2 = w1 + n, *w3 = w2 + n;
    for (int i = 0; i < n; i += 16) { int8x16_t v = vld1q_s8(x + i); a = vdotq_s32(a, v, vld1q_s8(w + i)); b = vdotq_s32(b, v, vld1q_s8(w1 + i)); c = vdotq_s32(c, v, vld1q_s8(w2 + i)); d = vdotq_s32(d, v, vld1q_s8(w3 + i)); }
    o[0] = vaddvq_s32(a); o[1] = vaddvq_s32(b); o[2] = vaddvq_s32(c); o[3] = vaddvq_s32(d);
}
inline int32_t dot1(const i8 *x, const i8 *w, int n) {
    int32x4_t s = vdupq_n_s32(0);
    for (int i = 0; i < n; i += 16) { int8x16_t a = vld1q_s8(x + i), b = vld1q_s8(w + i); s = vpadalq_s16(s, vmull_s8(vget_low_s8(a), vget_low_s8(b))); s = vpadalq_s16(s, vmull_s8(vget_high_s8(a), vget_high_s8(b))); }
    return vaddvq_s32(s);
}
#else
inline bool hasDot() { return false; }
inline void dot4(const i8 *, const i8 *, int, int32_t *) {}
inline int32_t dot1(const i8 *x, const i8 *w, int n) { int32_t s = 0; for (int i = 0; i < n; i++) s += (int16_t) x[i] * w[i]; return s; }
#endif

/** y = x W + b; the file keeps W by columns, so every result is one row of w */
struct Lin {
    const i8 *w = nullptr; const float *b = nullptr; int in = 0, out = 0; float qa = 1, k = 1;
    void run(const float *x, float *y) const {
        alignas(16) i8 q[4096];
        for (int i = 0; i < in; i++) { float v = x[i] * qa; q[i] = (i8) lrintf(v < -127 ? -127 : v > 127 ? 127 : v); }
        int i = 0;
        if (hasDot()) for (; i + 4 <= out; i += 4) { int32_t s[4]; dot4(q, w + (size_t) i * in, in, s); for (int j = 0; j < 4; j++) y[i + j] = (float) s[j] * k; }
        for (; i < out; i++) y[i] = (float) dot1(q, w + (size_t) i * in, in) * k;
        if (b) for (i = 0; i < out; i++) y[i] += b[i];
    }
};

/** SentencePiece unigram: text ↔ numbers */
class Pieces {
    struct R { const char *p, *e; // a protobuf, field by field
        uint64_t var() { uint64_t v = 0; for (int s = 0; p < e; s += 7) { uint8_t c = (uint8_t) *p++; v |= (uint64_t) (c & 127) << s; if (c < 128) break; } return v; }
        bool next(int &n, uint64_t &v, std::string &s) {
            if (p >= e) return false; uint64_t t = var(); n = (int) (t >> 3); v = 0;
            switch (t & 7) { case 0: v = var(); break; case 1: p += 8; break; case 5: { uint32_t x; memcpy(&x, p, 4); v = x; p += 4; break; } case 2: { size_t l = var(); if (l > (size_t) (e - p)) throw std::runtime_error("vocab"); s.assign(p, l); p += l; break; } default: throw std::runtime_error("vocab"); }
            return true;
        } };
    std::vector<std::string> piece; std::vector<int> type; std::unordered_map<std::string, std::pair<int, float>> id;
    std::vector<uint32_t> trie; std::string forms; size_t longest = 1; float low = 0; int byte[256];
    static int len(unsigned char c) { return c < 0x80 ? 1 : c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC0 ? 2 : 1; }
    /** the longest piece of s at i that has a normal form (a darts double array) → its length, 0 = none */
    size_t form(const std::string &s, size_t i, uint32_t &v) const {
        if (trie.empty()) return 0;
        auto off = [](uint32_t u) { return (u >> 10) << ((u & (1u << 9)) >> 6); };
        size_t best = 0; uint32_t at = off(trie[0]);
        for (size_t j = i; j < s.size(); j++) {
            uint8_t c = (uint8_t) s[j]; at ^= c; if (at >= trie.size()) break;
            uint32_t u = trie[at]; if ((u & ((1u << 31) | 0xFF)) != c) break;
            at ^= off(u); if (at >= trie.size()) break;
            if ((u >> 8) & 1) { best = j + 1 - i; v = trie[at] & ((1u << 31) - 1); }
        }
        return best;
    }
    std::string normal(const std::string &s) const {
        std::string o; const std::string sp = "\xE2\x96\x81"; bool gap = true; // (spaces at the start and doubled ones go)
        for (size_t i = 0; i < s.size();) {
            uint32_t v = 0; size_t n = form(s, i, v); std::string t;
            if (n) t = std::string(&forms[v]); else { n = std::min<size_t>(len((unsigned char) s[i]), s.size() - i); t = s.substr(i, n); }
            for (char c : t) { if (c == ' ') gap = true; else { if (gap) o += sp; gap = false; o += c; } }
            i += n;
        }
        return o;
    }
public:
    int eos = 0, unk = 1;
    void load(const std::string &file) {
        std::string all = slurp(file), s, t; int n, k; uint64_t v; R r{all.data(), all.data() + all.size()}; low = FLT_MAX; std::fill(byte, byte + 256, -1);
        while (r.next(n, v, s)) {
            if (n == 1) {
                R q{s.data(), s.data() + s.size()}; std::string p; float sc = 0; int ty = 1;
                while (q.next(k, v, t)) { if (k == 1) p = t; else if (k == 2) { uint32_t x = (uint32_t) v; memcpy(&sc, &x, 4); } else if (k == 3) ty = (int) v; }
                int i = (int) piece.size(); piece.push_back(p); type.push_back(ty);
                if (ty == 2) unk = i; if (ty == 6) byte[strtol(p.c_str() + 3, nullptr, 16) & 255] = i; if (p == "</s>") eos = i;
                if (ty == 1 || ty == 4) { id[p] = {i, ty == 4 ? 0.f : sc}; longest = std::max(longest, p.size()); if (ty == 1) low = std::min(low, sc); }
            } else if (n == 3) {
                R q{s.data(), s.data() + s.size()};
                while (q.next(k, v, t)) if (k == 2 && t.size() > 4) { uint32_t z; memcpy(&z, t.data(), 4); if (z + 4 > t.size()) throw std::runtime_error("vocab"); trie.resize(z / 4); memcpy(trie.data(), t.data() + 4, z / 4 * 4); forms = t.substr(4 + z); }
            }
        }
    }
    size_t size() const { return piece.size(); }
    std::vector<int> encode(const std::string &text) const {
        std::string s = normal(text); size_t n = s.size(); std::vector<float> best(n + 1, -FLT_MAX); std::vector<std::pair<int, int>> from(n + 1, {0, -1}); best[0] = 0;
        for (size_t i = 0; i < n; i += len((unsigned char) s[i])) {
            if (best[i] == -FLT_MAX) continue;
            size_t one = std::min<size_t>(len((unsigned char) s[i]), n - i); bool single = false;
            for (size_t l = one; i + l <= n && l <= longest;) {
                auto f = id.find(s.substr(i, l));
                if (f != id.end()) { float c = best[i] + f->second.second; if (l == one) single = true; if (c > best[i + l]) { best[i + l] = c; from[i + l] = {(int) i, f->second.first}; } }
                if (i + l >= n) break; l += len((unsigned char) s[i + l]);
            }
            if (!single) { float c = best[i] + low - 10; if (c > best[i + one]) { best[i + one] = c; from[i + one] = {(int) i, unk}; } }
        }
        std::vector<int> o;
        for (size_t e = n; e > 0; e = from[e].first) {
            if (from[e].second != unk) o.push_back(from[e].second);
            else if (byte[0] >= 0) for (size_t j = e; j-- > (size_t) from[e].first;) o.push_back(byte[(uint8_t) s[j]]); // a rare sign: its bytes
            else if (o.empty() || o.back() != unk) o.push_back(unk);
        }
        std::reverse(o.begin(), o.end()); return o;
    }
    std::string decode(const std::vector<int> &ids) const {
        std::string o; for (int i : ids) { if (i < 0 || i >= (int) piece.size() || type[i] == 3) continue; if (type[i] == 2) { o += " "; continue; }
            if (type[i] == 6) { o += (char) strtol(piece[i].c_str() + 3, nullptr, 16); continue; } o += piece[i]; }
        for (size_t p; (p = o.find("\xE2\x96\x81")) != std::string::npos;) o.replace(p, 3, " ");
        size_t a = o.find_first_not_of(' '); if (a == std::string::npos) return ""; return o.substr(a, o.find_last_not_of(' ') - a + 1);
    }
};

class Model {
    struct Item { const char *p; int rows, cols; float m; };
    std::string raw; std::unordered_map<std::string, Item> it;
    int D = 0, F = 0, V = 0, E = 0, L = 0; static constexpr int H = 8;
    const i8 *emb = nullptr; float em = 1; Lin logits;
    struct Att { Lin q, k, v, o; const float *s, *b; };
    struct Ff { Lin a, b; const float *s, *t; };
    struct Enc { Att a; Ff f; };
    struct Dec { Lin w, wf; const float *s, *t; Att a; Ff f; };
    std::vector<Enc> enc; std::vector<Dec> dec;

    const Item &get(const std::string &n) const { auto f = it.find(n); if (f == it.end()) throw std::runtime_error("no " + n); return f->second; }
    const float *fl(const std::string &n) const { return (const float *) get(n).p; }
    Lin lin(const std::string &w, const std::string &b) const {
        const Item &i = get(w); Lin l; l.w = (const i8 *) i.p; l.in = i.rows; l.out = i.cols; l.b = b.empty() ? nullptr : fl(b); l.qa = *fl(w + "_QuantMultA"); l.k = 1 / (l.qa * i.m);
        if (l.in % 16 || l.in > 4096) throw std::runtime_error("size"); return l;
    }
    Att att(const std::string &p) const { return {lin(p + "Wq", p + "bq"), lin(p + "Wk", p + "bk"), lin(p + "Wv", p + "bv"), lin(p + "Wo", p + "bo"), fl(p + "Wo_ln_scale"), fl(p + "Wo_ln_bias")}; }
    Ff ff(const std::string &p) const { return {lin(p + "W1", p + "b1"), lin(p + "W2", p + "b2"), fl(p + "ffn_ln_scale"), fl(p + "ffn_ln_bias")}; }

    void norm(float *x, const float *s, const float *b) const {
        float m = 0, v = 0; for (int i = 0; i < D; i++) m += x[i]; m /= D;
        for (int i = 0; i < D; i++) { x[i] -= m; v += x[i] * x[i]; }
        v = 1 / sqrtf(v / D + 1e-6f); for (int i = 0; i < D; i++) x[i] = x[i] * v * s[i] + b[i];
    }
    void place(float *x, int at) const { // word + where it is
        float r = sqrtf((float) D); int h = D / 2;
        for (int i = 0; i < D; i++) x[i] *= r;
        for (int i = 0; i < h; i++) { float a = at / powf(10000.f, (float) i / (h - 1)); x[i] += sinf(a); x[h + i] += cosf(a); }
    }
    void word(int id, float *x) const { const i8 *e = emb + (size_t) id * D; for (int i = 0; i < D; i++) x[i] = e[i] / em; }
    /** x (one word) looks at the n words whose k and v are given */
    void look(const Att &a, float *x, const float *k, const float *v, int n, Vec &tmp) const {
        tmp.assign(2 * D + n, 0.f); float *q = &tmp[0], *o = q + D, *w = o + D; const int d = D / H; const float sc = 1 / sqrtf((float) d);
        a.q.run(x, q);
        for (int h = 0; h < H; h++) {
            float top = -FLT_MAX, sum = 0;
            for (int j = 0; j < n; j++) { float s = 0; const float *kj = k + (size_t) j * D + h * d; for (int i = 0; i < d; i++) s += q[h * d + i] * kj[i]; w[j] = s * sc; top = std::max(top, w[j]); }
            for (int j = 0; j < n; j++) sum += w[j] = expf(w[j] - top);
            for (int j = 0; j < n; j++) { const float p = w[j] / sum, *vj = v + (size_t) j * D + h * d; for (int i = 0; i < d; i++) o[h * d + i] += p * vj[i]; }
        }
        a.o.run(o, q); for (int i = 0; i < D; i++) x[i] += q[i]; norm(x, a.s, a.b);
    }
    void feed(const Ff &f, float *x, Vec &tmp) const {
        tmp.resize(F + D); f.a.run(x, &tmp[0]); for (int i = 0; i < F; i++) tmp[i] = std::max(0.f, tmp[i]);
        f.b.run(&tmp[0], &tmp[F]); for (int i = 0; i < D; i++) x[i] += tmp[F + i]; norm(x, f.s, f.t);
    }
    void keys(const Att &a, const Vec &x, int n, Vec &k, Vec &v) const { k.resize((size_t) n * D); v.resize((size_t) n * D); for (int j = 0; j < n; j++) { a.k.run(&x[(size_t) j * D], &k[(size_t) j * D]); a.v.run(&x[(size_t) j * D], &v[(size_t) j * D]); } }

public:
    Pieces text;
    Model(const std::string &model, const std::string &vocab) {
        text.load(vocab); raw = slurp(model); const char *p = raw.data(), *end = p + raw.size(); auto need = [&](size_t n) { if (n > (size_t) (end - p)) throw std::runtime_error("model"); };
        uint64_t h[2]; need(16); memcpy(h, p, 16); p += 16; if (h[0] != 1 || h[1] > 5000) throw std::runtime_error("model");
        std::vector<uint64_t> q(h[1] * 4); need(q.size() * 8); memcpy(q.data(), p, q.size() * 8); p += q.size() * 8;
        std::vector<std::string> nm; for (size_t i = 0; i < h[1]; i++) { need(q[i * 4]); nm.emplace_back(p); p += q[i * 4]; }
        std::vector<std::vector<int>> sh; for (size_t i = 0; i < h[1]; i++) { size_t n = q[i * 4 + 2]; need(n * 4); std::vector<int> s(n); memcpy(s.data(), p, n * 4); p += n * 4; sh.push_back(s); }
        uint64_t off; need(8); memcpy(&off, p, 8); p += 8; need(off); p += off;
        for (size_t i = 0; i < h[1]; i++) {
            need(q[i * 4 + 3]); int r = sh[i].size() > 1 ? sh[i][sh[i].size() - 2] : 1, c = sh[i].empty() ? 1 : sh[i].back(); float m = 1;
            size_t n = (size_t) r * c; if (q[i * 4 + 1] == 0x4101) { if (n + 4 > q[i * 4 + 3]) throw std::runtime_error("model"); memcpy(&m, p + n, 4); } else if (q[i * 4 + 1] == 0x404 && n * 4 > q[i * 4 + 3]) throw std::runtime_error("model");
            it[nm[i]] = {p, r, c, m}; p += q[i * 4 + 3];
        }
        const Item &w = get("Wemb"); V = w.rows; D = w.cols; emb = (const i8 *) w.p; em = w.m; if (V != (int) text.size() || D % 16) throw std::runtime_error("vocab size");
        F = get("encoder_l1_ffn_W1").cols;
        while (it.count("encoder_l" + std::to_string(E + 1) + "_self_Wq")) { std::string s = "encoder_l" + std::to_string(++E) + "_"; enc.push_back({att(s + "self_"), ff(s + "ffn_")}); }
        while (it.count("decoder_l" + std::to_string(L + 1) + "_rnn_W")) { std::string s = "decoder_l" + std::to_string(++L) + "_"; dec.push_back({lin(s + "rnn_W", ""), lin(s + "rnn_Wf", s + "rnn_bf"), fl(s + "rnn_ffn_ln_scale"), fl(s + "rnn_ffn_ln_bias"), att(s + "context_"), ff(s + "ffn_")}); }
        // the words themselves are the last layer (by rows already)
        logits.w = emb; logits.in = D; logits.out = V; logits.b = fl("decoder_ff_logit_out_b"); logits.qa = *fl("none_QuantMultA"); logits.k = 1 / (logits.qa * em);
        if (!E || !L) throw std::runtime_error("layers");
    }
    std::string line(const std::string &s, const std::atomic<bool> &stop) const {
        std::vector<int> ids = text.encode(s); if (ids.empty()) return ""; if (ids.size() > 400) ids.resize(400); ids.push_back(text.eos);
        const int n = (int) ids.size(), most = std::min(400, n * 3 + 10); Vec x((size_t) n * D), k, v, t;
        for (int j = 0; j < n; j++) { word(ids[j], &x[(size_t) j * D]); place(&x[(size_t) j * D], j); }
        for (auto &e : enc) { if (stop) return ""; keys(e.a, x, n, k, v); for (int j = 0; j < n; j++) { look(e.a, &x[(size_t) j * D], k.data(), v.data(), n, t); feed(e.f, &x[(size_t) j * D], t); } }
        std::vector<Vec> dk(L), dv(L), c(L, Vec(D, 0.f)); for (int l = 0; l < L; l++) keys(dec[l].a, x, n, dk[l], dv[l]);
        std::vector<int> out; Vec y(D, 0.f), f(D), w(D), o(V);
        for (int at = 0; at < most && !stop; at++) {
            place(y.data(), at);
            for (int l = 0; l < L; l++) {
                const Dec &d = dec[l]; d.wf.run(y.data(), f.data()); d.w.run(y.data(), w.data());
                for (int i = 0; i < D; i++) { float g = 1 / (1 + expf(-f[i])); c[l][i] = g * c[l][i] + (1 - g) * w[i]; y[i] += std::max(0.f, c[l][i]); }
                norm(y.data(), d.s, d.t); look(d.a, y.data(), dk[l].data(), dv[l].data(), n, t); feed(d.f, y.data(), t);
            }
            logits.run(y.data(), o.data()); int b = 0; for (int i = 1; i < V; i++) if (i != text.unk && o[i] > o[b]) b = i;
            if (b == text.eos) break; out.push_back(b); word(b, y.data());
        }
        return text.decode(out);
    }
    /** several lines at once, one per thread */
    template <class P> std::vector<std::string> lines(const std::vector<std::string> &in, int threads, const std::atomic<bool> &stop, P on) const {
        std::vector<std::string> out(in.size()); std::atomic<size_t> next{0}; std::atomic<int> done{0}; std::vector<std::thread> t;
        auto work = [&] { for (size_t i; (i = next++) < in.size() && !stop;) { out[i] = line(in[i], stop); done++; } };
        for (int i = 1; i < threads; i++) t.emplace_back(work);
        for (size_t i; (i = next++) < in.size() && !stop;) { out[i] = line(in[i], stop); done++; on((float) done / in.size()); }
        for (auto &x : t) x.join(); return out;
    }
};
}
