// «Texto a voz» / dub (Voice.java): cuts a Piper voice (VITS, .onnx) in two, on the phone, once per voice:
//   front.onnx = text → how the voice moves (ONNX Runtime, processor: many small steps, a third of the work or less)
//   dec.param / dec.bin = that → sound (the HiFi-GAN decoder: only convolutions), for ncnn on the GPU
// An .onnx file is a protobuf: fields (number, kind, content) inside fields.
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

namespace voicesplit {
struct F { int n, kind; const char *from, *at, *to; uint64_t v; std::string str() const { return std::string(at, to); } };
inline uint64_t var(const char *&p, const char *e) { uint64_t v = 0; for (int s = 0; p < e; s += 7) { uint8_t c = (uint8_t) *p++; v |= (uint64_t) (c & 127) << s; if (c < 128) return v; } throw std::runtime_error("onnx"); }
inline std::vector<F> fields(const char *p, const char *e) {
    std::vector<F> r;
    while (p < e) {
        F f; f.from = p; uint64_t t = var(p, e); f.n = (int) (t >> 3); f.kind = t & 7; f.v = 0; f.at = p;
        if (f.kind == 0) f.v = var(p, e); else if (f.kind == 1) p += 8; else if (f.kind == 5) { p += 4; if (p <= e) { uint32_t x; memcpy(&x, f.at, 4); f.v = x; } }
        else if (f.kind == 2) { uint64_t l = var(p, e); if (l > (uint64_t) (e - p)) throw std::runtime_error("onnx"); f.at = p; p += l; } else throw std::runtime_error("onnx");
        if (p > e) throw std::runtime_error("onnx"); f.to = p; r.push_back(f);
    }
    return r;
}
inline void num(std::string &o, uint64_t v) { while (v > 127) { o += (char) (v | 128); v >>= 7; } o += (char) v; }
inline void put(std::string &o, int n, const std::string &c) { num(o, n << 3 | 2); num(o, c.size()); o += c; }

struct Tensor { std::vector<int> dims; std::vector<float> f; };
inline Tensor tensor(const F &x) {
    Tensor t; int type = 1; std::string raw;
    for (auto &f : fields(x.at, x.to)) {
        if (f.n == 1) { if (f.kind == 0) t.dims.push_back((int) f.v); else for (const char *p = f.at; p < f.to;) t.dims.push_back((int) var(p, f.to)); }
        else if (f.n == 2) type = (int) f.v; else if (f.n == 9) raw = f.str();
        else if (f.n == 4) { if (f.kind == 5) { float v; memcpy(&v, f.at, 4); t.f.push_back(v); } else { size_t n = t.f.size(), c = (f.to - f.at) / 4; t.f.resize(n + c); memcpy(&t.f[n], f.at, c * 4); } }
    }
    if (type != 1) { t.f.clear(); return t; } // (only numbers with decimals are needed here)
    if (!raw.empty()) { t.f.resize(raw.size() / 4); memcpy(t.f.data(), raw.data(), t.f.size() * 4); }
    return t;
}
struct Node { std::string name, op; std::vector<std::string> in, out; std::map<std::string, std::vector<int>> ints; float alpha = 0.01f; bool hasValue = false; Tensor value; const F *f; };
inline Node node(const F &x) {
    Node n; n.f = &x;
    for (auto &f : fields(x.at, x.to)) switch (f.n) {
        case 1: n.in.push_back(f.str()); break; case 2: n.out.push_back(f.str()); break; case 3: n.name = f.str(); break; case 4: n.op = f.str(); break;
        case 5: { std::string a; std::vector<int> v; float fl = 0; for (auto &g : fields(f.at, f.to)) { if (g.n == 1) a = g.str(); else if (g.n == 2) memcpy(&fl, g.at, 4); else if (g.n == 3) v.push_back((int) g.v);
                else if (g.n == 8) { if (g.kind == 0) v.push_back((int) g.v); else for (const char *p = g.at; p < g.to;) v.push_back((int) var(p, g.to)); } else if (g.n == 5) { n.value = tensor(g); n.hasValue = true; } }
            if (a == "alpha") n.alpha = fl; n.ints[a] = v; break; }
        default: break;
    }
    return n;
}
inline void save(const std::string &p, const std::string &s) { std::string t = p + ".part"; FILE *f = fopen(t.c_str(), "wb"); if (!f || fwrite(s.data(), 1, s.size(), f) != s.size()) { if (f) fclose(f); throw std::runtime_error("write"); } fclose(f); if (rename(t.c_str(), p.c_str())) throw std::runtime_error("write"); }

/** → the names of what the sound part takes: how the voice moves, then (voices with several people) who speaks */
inline std::vector<std::string> split(const std::string &all, const std::string &dir) {
    const std::string pre = "/dec/"; std::vector<F> top = fields(all.data(), all.data() + all.size()), g; std::string head;
    for (auto &f : top) if (f.n == 7) g = fields(f.at, f.to); else head.append(f.from, f.to);
    std::vector<Node> dec; std::set<std::string> made, decIn, otherIn; std::string rest; std::map<std::string, const F *> init; std::string result; std::vector<Node> other;
    for (auto &f : g) {
        if (f.n == 5) for (auto &x : fields(f.at, f.to)) if (x.n == 8) init[x.str()] = &f;
        if (f.n == 12) for (auto &x : fields(f.at, f.to)) if (x.n == 1) result = x.str();
        if (f.n != 1) continue;
        Node n = node(f);
        if (n.name.compare(0, pre.size(), pre) == 0) { for (auto &i : n.in) decIn.insert(i); for (auto &o : n.out) made.insert(o); dec.push_back(n); }
        else other.push_back(n);
    }
    // a last step may only reshape the sound: not needed
    for (size_t i = other.size(); i-- > 0;) if (!other[i].out.empty() && other[i].out[0] == result && made.count(other[i].in[0])) { result = other[i].in[0]; other.erase(other.begin() + (long) i); }
    for (auto &n : other) { for (auto &i : n.in) otherIn.insert(i); rest.append(n.f->from, n.f->to); }
    if (dec.empty() || !made.count(result)) throw std::runtime_error("not a voice I know");
    std::vector<std::string> inputs; // (the first convolution's input first)
    for (auto &n : dec) for (auto &i : n.in) if (!made.count(i) && !init.count(i)) { bool have = false; for (auto &x : inputs) have |= x == i; if (!have) inputs.push_back(i); }
    if (inputs.empty() || inputs.size() > 2 || dec.empty()) throw std::runtime_error("not a voice I know");

    // --- the sound part, as ncnn writes it ---
    std::map<std::string, Tensor> constant; std::map<std::string, int> uses, taken; std::string body, bin; int layers = 0, blobs = 0;
    for (auto &n : dec) if (n.op == "Constant") constant[n.out[0]] = n.value;
    auto weight = [&](const std::string &s) -> Tensor { if (constant.count(s)) return constant[s]; if (init.count(s)) return tensor(*init[s]); return Tensor(); };
    for (auto &n : dec) if (n.op != "Constant") for (size_t i = 0; i < n.in.size(); i++) if (!constant.count(n.in[i]) && !init.count(n.in[i])) uses[n.in[i]]++;
    std::map<std::string, std::string> nick; auto id = [&](const std::string &s) { auto &x = nick[s]; if (x.empty()) x = "b" + std::to_string(nick.size()); return x; };
    auto from = [&](const std::string &s) { return uses[s] > 1 ? id(s) + "_" + std::to_string(taken[s]++) : id(s); };
    auto layer = [&](const std::string &type, const std::vector<std::string> &in, const std::string &out, const std::string &par) {
        body += type + " l" + std::to_string(layers++) + " " + std::to_string(in.size()) + " 1"; for (auto &i : in) body += " " + i; body += " " + out + par + "\n"; blobs++; };
    auto fan = [&](const std::string &s) { int u = uses[s]; if (u < 2) return; body += "Split l" + std::to_string(layers++) + " 1 " + std::to_string(u) + " " + id(s); for (int i = 0; i < u; i++) body += " " + id(s) + "_" + std::to_string(i); body += "\n"; blobs += u; };
    for (size_t i = 0; i < inputs.size(); i++) { nick[inputs[i]] = "in" + std::to_string(i); layer("Input", {}, "in" + std::to_string(i), ""); fan(inputs[i]); }
    nick[result] = "out0";
    auto attr = [&](const Node &n, const char *a, int d) { auto f = n.ints.find(a); return f == n.ints.end() || f->second.empty() ? d : f->second[0]; };
    for (auto &n : dec) {
        char p[256] = "";
        if (n.op == "Constant") continue;
        if (n.op == "Conv" || n.op == "ConvTranspose") {
            Tensor w = weight(n.in[1]); Tensor b = n.in.size() > 2 ? weight(n.in[2]) : Tensor(); const bool up = n.op != "Conv";
            if (w.dims.size() != 3 || w.f.empty() || attr(n, "group", 1) != 1 || attr(n, "output_padding", 0)) throw std::runtime_error("not a voice I know");
            int o = up ? w.dims[1] : w.dims[0], i = up ? w.dims[0] : w.dims[1], k = w.dims[2]; std::vector<int> pad = n.ints.count("pads") ? n.ints.at("pads") : std::vector<int>{0, 0}; if (pad.size() < 2) pad = {0, 0};
            snprintf(p, sizeof p, " 0=%d 1=%d 11=1 2=%d 12=1 3=%d 13=1 4=%d 15=%d 14=0 16=0 5=%d 6=%d", o, k, attr(n, "dilations", 1), attr(n, "strides", 1), pad[0], pad[1], b.f.empty() ? 0 : 1, (int) w.f.size());
            if (up) { std::vector<float> t(w.f.size()); for (int a = 0; a < i; a++) for (int c = 0; c < o; c++) memcpy(&t[(size_t) (c * i + a) * k], &w.f[(size_t) (a * o + c) * k], k * 4); w.f.swap(t); }
            bin.append(4, 0); bin.append((const char *) w.f.data(), w.f.size() * 4); bin.append((const char *) b.f.data(), b.f.size() * 4);
            layer(up ? "Deconvolution" : "Convolution", {from(n.in[0])}, id(n.out[0]), p);
        } else if (n.op == "LeakyRelu") { snprintf(p, sizeof p, " 0=%.9e", n.alpha); layer("ReLU", {from(n.in[0])}, id(n.out[0]), p); }
        else if (n.op == "Tanh") layer("TanH", {from(n.in[0])}, id(n.out[0]), "");
        else if (n.op == "Add" || n.op == "Div" || n.op == "Mul") {
            const int op = n.op == "Add" ? 0 : n.op == "Div" ? 3 : 2; Tensor c = weight(n.in[1]);
            if (c.f.size() == 1) { snprintf(p, sizeof p, " 0=%d 1=1 2=%.9e", op, c.f[0]); layer("BinaryOp", {from(n.in[0])}, id(n.out[0]), p); }
            else if (c.f.empty() && !init.count(n.in[0])) { snprintf(p, sizeof p, " 0=%d", op); std::string a = from(n.in[0]); layer("BinaryOp", {a, from(n.in[1])}, id(n.out[0]), p); }
            else throw std::runtime_error("not a voice I know");
        } else throw std::runtime_error("not a voice I know: " + n.op);
        fan(n.out[0]);
    }
    // --- the rest: the same file without the sound part, giving what it needs ---
    for (auto &f : g) {
        if (f.n == 1 || f.n == 12 || f.n == 13) continue;
        if (f.n == 5) { std::string nm; for (auto &x : fields(f.at, f.to)) if (x.n == 8) nm = x.str(); if (decIn.count(nm) && !otherIn.count(nm)) continue; }
        rest.append(f.from, f.to);
    }
    for (auto &i : inputs) { std::string el, tt, ty, v; num(el, 1 << 3); num(el, 1); put(tt, 1, el); put(v, 1, i); put(v, 2, tt); put(rest, 12, v); }
    put(head, 7, rest);
    save(dir + "/front.onnx", head); save(dir + "/dec.bin", bin); save(dir + "/dec.param", "7767517\n" + std::to_string(layers) + " " + std::to_string(blobs) + "\n" + body);
    return inputs;
}
}
