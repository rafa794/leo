// «Borrar en vídeo» with a moving camera (EraseVideo.java): what a logo hides in one picture is usually seen in another, so
// the REAL background is copied from there; LaMa only fills what is never seen. Classic way, no model (Granados et al.,
// "Background Inpainting for Videos with Dynamic Objects and a Free-Moving Camera", ECCV 2012; the idea only, our code):
// 1. every picture: follow corners round the hole → how the camera moves (a plane's perspective change between pictures);
// 2. one picture in `step` is a key: its hole is filled from the other keys, nearest first, lined up by that motion plus a
//    soft field for what one plane doesn't explain, colours brought together at the edges; the rest is for LaMa, once, and
//    later keys copy it, so it stays the same thing;
// 3. every picture takes its hole from the keys before and after it, fading from one to the other: no flicker.
// All coordinates are those of the region (the hole and what's round it) as shown; `f` = the scale the motion is looked at.
#include <jni.h>
#include <opencv2/core.hpp>
#include <opencv2/imgproc.hpp>
#include <opencv2/video/tracking.hpp>
#include <vector>
#include <algorithm>
#include <cmath>
#include <mutex>
#include <memory>
#include "bggpu.h"

using cv::Mat; using cv::Point2f; typedef cv::Matx33d H33;
namespace {
struct View { Mat rgb, g; std::vector<Point2f> pts; }; // region in colour, small grey, corners in the small one

/** q ≈ h(p), least squares on the pairs idx, sizes brought to ~1 first */
bool fitH(const std::vector<Point2f> &p, const std::vector<Point2f> &q, const std::vector<int> &idx, double s, H33 &h) {
    Mat a((int) idx.size() * 2, 8, CV_64F), b((int) idx.size() * 2, 1, CV_64F), x;
    for (int i = 0; i < (int) idx.size(); i++) {
        double X = p[idx[i]].x / s, Y = p[idx[i]].y / s, U = q[idx[i]].x / s, V = q[idx[i]].y / s;
        double r[2][8] = {{X, Y, 1, 0, 0, 0, -U * X, -U * Y}, {0, 0, 0, X, Y, 1, -V * X, -V * Y}};
        for (int k = 0; k < 8; k++) { a.at<double>(2 * i, k) = r[0][k]; a.at<double>(2 * i + 1, k) = r[1][k]; }
        b.at<double>(2 * i) = U; b.at<double>(2 * i + 1) = V;
    }
    if (idx.size() < 4) return false;
    if (idx.size() == 4 ? !cv::solve(a, b, x, cv::DECOMP_LU) : !cv::solve(a.t() * a, a.t() * b, x, cv::DECOMP_CHOLESKY)) return false;
    const double *d = x.ptr<double>();
    h = H33(d[0], d[1], d[2] * s, d[3], d[4], d[5] * s, d[6] / s, d[7] / s, 1);
    return std::isfinite(d[0]) && std::fabs(cv::determinant(h)) > 1e-3;
}
inline Point2f go(const H33 &h, Point2f p) { double w = h(2, 0) * p.x + h(2, 1) * p.y + h(2, 2); if (std::fabs(w) < 1e-9) w = 1e-9; return Point2f((float) ((h(0, 0) * p.x + h(0, 1) * p.y + h(0, 2)) / w), (float) ((h(1, 0) * p.x + h(1, 1) * p.y + h(1, 2)) / w)); }
std::vector<int> fits(const std::vector<Point2f> &p, const std::vector<Point2f> &q, const H33 &h, float t) {
    std::vector<int> o; for (int i = 0; i < (int) p.size(); i++) { Point2f d = go(h, p[i]) - q[i]; if (d.dot(d) < t * t) o.push_back(i); } return o;
}
bool ransacH(const std::vector<Point2f> &p, const std::vector<Point2f> &q, double s, H33 &h) {
    if (p.size() < 12) return false;
    cv::RNG r(7); std::vector<int> best;
    for (int i = 0; i < 200; i++) {
        std::vector<int> k(4); for (int &x : k) x = r.uniform(0, (int) p.size());
        H33 c; if (!fitH(p, q, k, s, c)) continue;
        auto in = fits(p, q, c, 1.5f); if (in.size() > best.size()) { best = in; if (best.size() > p.size() * 0.95) break; }
    }
    if (best.size() < 10) return false;
    for (int i = 0; i < 2; i++) { if (!fitH(p, q, best, s, h)) return false; best = fits(p, q, h, 1.5f); if (best.size() < 10) return false; }
    return true;
}

struct Bg {
    int W, H, w, h, step; double f;   // region, small copy, a key every `step` pictures
    cv::Rect b;                       // where pixels are needed: the hole and its soft edge
    Mat hole, keepS, seenOk;          // region: 255 = to fill; small: 255 = trust; region: 255 = real pixels
    std::vector<Point2f> ring;        // points just round the hole (small copy)
    std::vector<H33> T;               // picture 0 → picture t (small copy)
    // first pass, several pictures at once: prep(t) (any thread) then link(t) (in order); a ring as only a few are on the way
    struct Prep { Mat g; std::vector<Point2f> p; std::vector<Mat> pyr; };
    static constexpr int RING = 8;
    Prep ring8[RING]; std::mutex keyLock;
    // everything on the GPU (bggpu.h), on one thread. Camera pass: one picture ahead: link(t) starts t's corners, reads t - 1's,
    // finishes the move t - 2 → t - 1 and starts t - 1 → t. Any GPU failure throws "gpu": the Java side does the whole job
    // again on the processor.
    std::unique_ptr<bggl::GpuBg> bg; GpuCorners *gpu = nullptr; std::vector<Point2f> P1, pend; std::vector<std::vector<Point2f>> P; int lastT = -1;
    static void need(bool ok) { if (!ok) throw std::runtime_error("gpu"); }
    std::vector<Point2f> gpuRead(int t) {
        GpuCorners::Raw raw; need(gpu->read(t & 1, raw));
        raw.v.erase(std::remove_if(raw.v.begin(), raw.v.end(), [&](auto &e) { return !keepS.at<uchar>((int) (e.second >> 16), (int) (e.second & 0xffff)); }), raw.v.end());
        return GpuCorners::pick(raw, w, h, 300, 0.005, 7);
    }
    /** the move t - 1 → t (started by link(t)) → T[t] */
    void gpuPair(int t) {
        std::vector<Point2f> a, b2;
        if (!pend.empty()) {
            std::vector<cv::Vec4f> o(pend.size()); need(gpu->followed(t, o));
            for (size_t i = 0; i < o.size(); i++) { Point2f q(o[i][0], o[i][1]); if (o[i][3] > 0 && o[i][2] < 1 && trusted(q)) { a.push_back(pend[i]); b2.push_back(q); } }
        }
        H33 m; T.push_back((ransacH(a, b2, w, m) ? m : H33::eye()) * T.back());
    }
    void gpuOpen(const bggl::GpuBg::Look &l) { bg = std::make_unique<bggl::GpuBg>(); gpu = &bg->cor; bg->open(l, hole, seenOk, keepS, ring, b, f); }
    void gpuLink(int t, const uchar *y, const uchar *uv) {
        bg->upload(y, uv); if (t % step == 0) bg->keep0(t / step);
        bg->grey(gpu->pics[t % 3]); gpu->start(t);
        if (!t) T.push_back(H33::eye());
        else {
            P1 = gpuRead(t - 1); P.push_back(P1);
            if (t >= 2) gpuPair(t - 1);
            pend = P1; if (!pend.empty()) gpu->follow(t, pend);
        }
        lastT = t;
    }
    void gpuLinkEnd() { if (lastT >= 0) P.push_back(gpuRead(lastT)); if (lastT >= 1) gpuPair(lastT); bg->points(P); }
    H33 move(int t, int ts) const { return T[ts] * T[t].inv(); }
    std::vector<int> leftN;
    /** real() for all the keys: one more view each way at a time, until they have nothing empty that can be seen. A view that by
     *  the camera's move alone can't show anything new of the hole (looked at every 4 pixels, 8 of slack for the soft part) is
     *  left out: most of the far ones. */
    void gpuReal() {
        const int n = (int) bg->key.size(); for (int i = 0; i < n; i++) bg->keyOpen(i); leftN.assign(n, 1 << 30);
        std::vector<Point2f> at; for (int y = b.y; y < b.br().y; y += 4) for (int x = b.x; x < b.br().x; x += 4) if (hole.at<uchar>(y, x)) at.emplace_back((float) x, (float) y);
        std::vector<std::vector<char>> had(n, std::vector<char>(at.size(), 0)), now = had; int laid = 0;
        auto real = [&](float x, float y) { int X = cvRound(x), Y = cvRound(y); return X >= 0 && Y >= 0 && X < W && Y < H && seenOk.at<uchar>(Y, X); };
        auto news = [&](int i, int s) { // does view s add to key i? (what it surely shows → now)
            const H33 m = move(i * step, s * step); bool any = false;
            for (size_t k = 0; k < at.size(); k++) {
                if (had[i][k]) continue;
                Point2f z = go(m, Point2f((float) ((at[k].x + .5) * f - .5), (float) ((at[k].y + .5) * f - .5))); z = Point2f((float) ((z.x + .5) / f - .5), (float) ((z.y + .5) / f - .5));
                int c = 0; for (int v : {-8, 0, 8}) for (int u : {-8, 0, 8}) c += real(z.x + u, z.y + v);
                if (c) any = true; if (c == 9) now[i][k] = 1;
            }
            return any;
        };
        for (int d = 1; d * step <= REACH && d < n; d++) {
            bg->zeroLeft(); bool any = false; std::vector<char> did(n, 0);
            for (int i = 0; i < n; i++) if (leftN[i] >= 30) {
                std::vector<int> c; for (int s : {i - d, i + d}) if (s >= 0 && s < n && news(i, s)) c.push_back(s);
                for (int s : c) { bg->lay(i, i * step, s, move(i * step, s * step), 0, bg->keyG[i], s == c.back()); any = did[i] = true; laid++; }
            }
            if (!any) continue;
            // (a view may turn out not to fit: had only if what is left agrees, 16 pixels each)
            auto v = bg->left(); for (int i = 0; i < n; i++) if (did[i]) { if (v[i] <= 24 * std::count(now[i].begin(), now[i].end(), 0) + 200) had[i] = now[i]; else now[i] = had[i]; leftN[i] = v[i]; }
        }
        for (int i = 0; i < n; i++) bg->keyStore(i);
        __android_log_print(ANDROID_LOG_INFO, "LeoErase", "keys: %d views laid on %d", laid, n);
    }
    /** rest() */
    int gpuRest(int i, Mat rgb, Mat m) {
        auto finish = [&] { if (leftN[i] > 0) { bg->zeroLeft(); bg->lay(i, 0, i, H33::eye(), 2, 0, true); leftN[i] = 0; } bg->keyStore(i); bg->greyOfKey(i); return 0; };
        if (leftN[i] < 30) return finish();
        std::vector<int> c; for (int s = 0; s < i; s++) if ((i - s) * step <= REACH) c.push_back(s);
        std::sort(c.begin(), c.end(), [&](int x, int y) { return model[x] != model[y] ? model[x] > model[y] : x > y; });
        for (size_t k = 0; k < c.size() && leftN[i] >= 30; k += 3) {
            const size_t e = std::min(c.size(), k + 3); bg->zeroLeft();
            for (size_t q = k; q < e; q++) bg->lay(i, i * step, c[q], move(i * step, c[q] * step), 1, bg->keyG[i], q + 1 == e);
            leftN[i] = bg->left()[i];
        }
        if (leftN[i] < 30) return finish();
        if (leftN[i] == 1 << 30) leftN[i] = cv::countNonZero(hole(b));
        bg->keyStore(i); bg->keyOut(i, rgb); Mat w2; cv::dilate(bg->empty(i), w2, Mat::ones(5, 5, CV_8U)); w2 &= hole(b); m.setTo(0); w2.copyTo(m(b)); return leftN[i];
    }
    void gpuFrame(int t, const uchar *y, const uchar *uv) {
        need(t < (int) T.size() && t < (int) P.size()); bg->upload(y, uv);
        const int a = key(t), z = std::min(a + 1, (int) bg->key.size() - 1); const float k = (t - a * step) / (float) step;
        bg->frame(t, a, z, move(t, a * step), move(t, z * step), z == a ? 1 : 1 - k, z == a ? 0 : k, t == a * step);
    }
    std::vector<View> keys; std::vector<Mat> done, todo; std::vector<char> model;  // model: LaMa drew a part of it
    static constexpr int REACH = 96;

    void corners(const Mat &g, std::vector<Point2f> &p) const { cv::goodFeaturesToTrack(g, p, 300, 0.005, 7, keepS); }
    Mat small(const Mat &rgb) const { Mat g, s; cv::cvtColor(rgb, g, cv::COLOR_RGB2GRAY); if (f < 1) cv::resize(g, s, cv::Size(w, h), 0, 0, cv::INTER_AREA); else s = g; return s; }
    bool trusted(Point2f p) const { int x = cvRound(p.x), y = cvRound(p.y); return x >= 0 && y >= 0 && x < w && y < h && keepS.at<uchar>(y, x); }

    static void follow(const Mat &a, const Mat &b, const std::vector<Point2f> &p, std::vector<Point2f> &q, std::vector<char> &ok) {
        std::vector<uchar> s, s2; std::vector<float> e; std::vector<Point2f> r; ok.assign(p.size(), 0); if (p.empty()) return;
        const cv::Size W(21, 21); const cv::TermCriteria c(3, 20, 0.02);
        std::vector<Mat> A, B; cv::buildOpticalFlowPyramid(a, A, W, 3); cv::buildOpticalFlowPyramid(b, B, W, 3);
        cv::calcOpticalFlowPyrLK(A, B, p, q, s, e, W, 3, c); cv::calcOpticalFlowPyrLK(B, A, q, r, s2, e, W, 3, c);
        for (size_t i = 0; i < p.size(); i++) { Point2f d = r[i] - p[i]; ok[i] = s[i] && s2[i] && d.dot(d) < 1; }
    }

    /** picture t's grey copy, corners and pyramid (any thread; at most RING - 2 ahead of link) */
    void prep(int t, const Mat &rgb) {
        Prep &o = ring8[t % RING]; o.g = small(rgb); o.p.clear(); o.pyr.clear();
        corners(o.g, o.p); cv::buildOpticalFlowPyramid(o.g, o.pyr, cv::Size(21, 21), 3);
        if (t % step == 0) { View k; k.rgb = rgb.clone(); k.g = o.g; std::lock_guard<std::mutex> l(keyLock); if ((int) keys.size() <= t / step) keys.resize(t / step + 1); keys[t / step] = k; }
    }
    /** how the camera moved from t - 1 to t (in order, after prep(t)) */
    void link(int t) {
        Prep &cur = ring8[t % RING];
        if (t % step == 0) { std::lock_guard<std::mutex> l(keyLock); keys[t / step].pts = cur.p; }
        if (!t) { T.push_back(H33::eye()); return; }
        const Prep &a0 = ring8[(t - 1) % RING], &b0 = cur;
        std::vector<Point2f> q, r, a, b2; std::vector<uchar> s, s2; std::vector<float> e;
        if (!a0.p.empty()) {
            const cv::Size W(21, 21); const cv::TermCriteria c(3, 20, 0.02);
            cv::calcOpticalFlowPyrLK(a0.pyr, b0.pyr, a0.p, q, s, e, W, 3, c); cv::calcOpticalFlowPyrLK(b0.pyr, a0.pyr, q, r, s2, e, W, 3, c);
            for (size_t i = 0; i < q.size(); i++) { Point2f d = r[i] - a0.p[i]; if (s[i] && s2[i] && d.dot(d) < 1 && trusted(q[i])) { a.push_back(a0.p[i]); b2.push_back(q[i]); } }
        }
        H33 m; T.push_back((ransacH(a, b2, w, m) ? m : H33::eye()) * T.back());
    }
    int key(int t) const { return t / step; }

    /** Where the pixels of `b` of a picture at time t (grey g, corners p) are in the view s (time ts). → how alike the surroundings are (−1 = no) */
    double place(const Mat &g, const std::vector<Point2f> &p, int t, const Mat &sg, int ts, bool sWhole, Mat &map) const {
        const H33 m = T[ts] * T[t].inv();
        Mat x(h, w, CV_32FC2), warped, seen;
        for (int y = 0; y < h; y++) { Point2f *r = x.ptr<Point2f>(y); for (int i = 0; i < w; i++) r[i] = go(m, Point2f((float) i, (float) y)); }
        cv::remap(sg, warped, x, Mat(), cv::INTER_LINEAR); cv::remap(sWhole ? Mat(h, w, CV_8U, cv::Scalar(255)) : keepS, seen, x, Mat(), cv::INTER_NEAREST);
        std::vector<Point2f> q, at, d; std::vector<char> ok; follow(g, warped, p, q, ok);
        for (size_t i = 0; i < q.size(); i++) { int a = cvRound(q[i].x), c = cvRound(q[i].y); if (ok[i] && a >= 0 && c >= 0 && a < w && c < h && seen.at<uchar>(c, a)) { at.push_back(p[i]); d.push_back(q[i] - p[i]); } }
        if (d.size() < 15) return -1;
        auto mid = [](std::vector<float> v) { std::nth_element(v.begin(), v.begin() + v.size() / 2, v.end()); return v[v.size() / 2]; };
        std::vector<float> vx, vy, vr; for (auto &e : d) { vx.push_back(e.x); vy.push_back(e.y); }
        Point2f c(mid(vx), mid(vy)); for (auto &e : d) vr.push_back((float) cv::norm(e - c));
        const float lim = std::max((float) (3 * f), 3 * mid(vr)); size_t n = 0;
        for (size_t i = 0; i < d.size(); i++) if (vr[i] < lim) { at[n] = at[i]; d[n++] = d[i]; }
        at.resize(n); d.resize(n); if (n < 12) return -1;
        const float two = (float) (2 * 70 * f * 70 * f);
        auto field = [&](Point2f o) { float s = 1e-6f; Point2f v(0, 0); for (size_t i = 0; i < n; i++) { Point2f e = at[i] - o; float k = std::exp(-e.dot(e) / two) + 1e-6f; s += k; v += d[i] * k; } return v * (1 / s); };
        // alike? (correlation round the hole)
        double sa = 0, sb = 0, aa = 0, bb = 0, ab = 0; int cnt = 0;
        for (size_t i = 0; i < ring.size(); i++) {
            Point2f o = ring[i], z = o + field(o); int X = (int) z.x, Y = (int) z.y; if (z.x < 1 || z.y < 1 || X >= w - 2 || Y >= h - 2 || !seen.at<uchar>(Y, X)) continue;
            auto soft = [](const Mat &im, int x0, int y0) { int v = 0; for (int j = -1; j < 2; j++) { const uchar *r = im.ptr<uchar>(y0 + j); v += r[x0 - 1] + r[x0] + r[x0 + 1]; } return v / 9.0; };
            double u = soft(g, (int) o.x, (int) o.y), v = soft(warped, cvRound(z.x), cvRound(z.y)); sa += u; sb += v; aa += u * u; bb += v * v; ab += u * v; cnt++;
        }
        if (cnt < 30) return -1;
        const double va = aa / cnt - sa / cnt * sa / cnt, vb = bb / cnt - sb / cnt * sb / cnt;
        // (a plain wall or sky has nothing to compare: the same brightness is enough)
        const double alike = va < 9 && vb < 9 ? (std::fabs(sa - sb) / cnt < 12 ? 1 : 0) : (ab / cnt - sa / cnt * sb / cnt) / std::sqrt(std::max(1e-6, va * vb));
        // the exact place of each pixel, the soft field every 16
        const int G = 16, gw = b.width / G + 2, gh = b.height / G + 2; std::vector<Point2f> fl((size_t) gw * gh);
        for (int y = 0; y < gh; y++) for (int i = 0; i < gw; i++) fl[y * gw + i] = field(Point2f((float) ((b.x + i * G + .5) * f - .5), (float) ((b.y + y * G + .5) * f - .5)));
        map.create(b.height, b.width, CV_32FC2);
        for (int y = 0; y < b.height; y++) {
            Point2f *r = map.ptr<Point2f>(y); const int j = y / G; const float v = (y % G) / (float) G;
            for (int i = 0; i < b.width; i++) {
                const int k = i / G; const float u = (i % G) / (float) G; const Point2f *F = &fl[(size_t) j * gw + k];
                Point2f e = (F[0] * (1 - u) + F[1] * u) * (1 - v) + (F[gw] * (1 - u) + F[gw + 1] * u) * v;
                Point2f z = go(m, Point2f((float) ((b.x + i + .5) * f - .5), (float) ((b.y + y + .5) * f - .5)) + e);
                r[i] = Point2f((float) ((z.x + .5) / f - .5), (float) ((z.y + .5) / f - .5));
            }
        }
        return alike;
    }

    /** v (float, 3 channels) known where `known`: carried softly into the rest (averages of ever bigger squares, then smoothed) */
    static void spread(Mat &v, const Mat &known) {
        std::vector<Mat> V, K; Mat k0; known.convertTo(k0, CV_32F, 1 / 255.0);
        const int s = 4; Mat a, sv, sk, k3; cv::merge(std::vector<Mat>{k0, k0, k0}, k3); cv::multiply(v, k3, a);
        cv::resize(a, sv, cv::Size((v.cols + s - 1) / s, (v.rows + s - 1) / s), 0, 0, cv::INTER_AREA); cv::resize(k0, sk, sv.size(), 0, 0, cv::INTER_AREA);
        V.push_back(sv); K.push_back(sk);
        while (std::min(V.back().cols, V.back().rows) > 1) { Mat x, y; cv::Size z((V.back().cols + 1) / 2, (V.back().rows + 1) / 2); cv::resize(V.back(), x, z, 0, 0, cv::INTER_AREA); cv::resize(K.back(), y, z, 0, 0, cv::INTER_AREA); V.push_back(x); K.push_back(y); }
        Mat r;
        for (int i = (int) V.size() - 1; i >= 0; i--) {
            Mat up; if (!r.empty()) cv::resize(r, up, V[i].size(), 0, 0, cv::INTER_LINEAR);
            Mat o, ki, un = K[i] <= 0.02f; cv::max(K[i], 0.02f, ki); cv::merge(std::vector<Mat>{ki, ki, ki}, k3); cv::divide(V[i], k3, o);
            if (up.empty()) o.setTo(cv::Scalar::all(0), un); else up.copyTo(o, un);
            for (int n = 0; n < 6; n++) { Mat z; cv::blur(o, z, cv::Size(3, 3)); z.copyTo(o, un); }
            r = o;
        }
        Mat full; cv::resize(r, full, v.size(), 0, 0, cv::INTER_LINEAR); full.copyTo(v);
    }

    /** puts view `src`, seen through map, into out (b's size) where `want`; → what it covered */
    void lay(const Mat &src, const Mat &okay, const Mat &map, Mat &out, Mat &want) const {
        Mat got, ok; cv::remap(src, got, map, Mat(), cv::INTER_CUBIC, cv::BORDER_REPLICATE); cv::remap(okay, ok, map, Mat(), cv::INTER_NEAREST, cv::BORDER_CONSTANT, 0);
        Mat put = ok & want; if (cv::countNonZero(put) < 60) return;
        Mat known = ok & ~want, df; got.convertTo(got, CV_32FC3); cv::subtract(out, got, df); spread(df, known);
        Mat n = got + df; n.copyTo(out, put); want &= ~put;
    }

    /** key i from the real pixels of the others (any order, several at once) */
    void real(int i) {
        Mat out, want = hole(b).clone(); keys[i].rgb(b).convertTo(out, CV_32FC3);
        for (int d = 1; d * step <= REACH; d++) for (int s : {i - d, i + d}) {
            if (s < 0 || s >= (int) keys.size() || cv::countNonZero(want) < 30) continue;
            Mat map; if (place(keys[i].g, keys[i].pts, i * step, keys[s].g, s * step, false, map) >= 0.8) lay(keys[s].rgb, seenOk, map, out, want);
        }
        done[i] = keys[i].rgb.clone(); Mat o; out.convertTo(o, CV_8UC3); o.copyTo(done[i](b)); todo[i] = want;
    }
    /** then, in order, from what LaMa already drew in others. → how many pixels are left for it */
    int rest(int i) {
        Mat &want = todo[i]; if (cv::countNonZero(want) < 30) { patch(i); return 0; }
        std::vector<int> c; for (int s = 0; s < i; s++) if ((i - s) * step <= REACH) c.push_back(s);
        std::sort(c.begin(), c.end(), [&](int x, int y) { return model[x] != model[y] ? model[x] > model[y] : x > y; });
        Mat out; done[i](b).convertTo(out, CV_32FC3); Mat all(H, W, CV_8U, cv::Scalar(255));
        for (int s : c) { if (cv::countNonZero(want) < 30) break; Mat map; if (place(keys[i].g, keys[i].pts, i * step, gs(s), s * step, true, map) >= 0.8) lay(done[s], all, map, out, want); }
        Mat o; out.convertTo(o, CV_8UC3); o.copyTo(done[i](b));
        int n = cv::countNonZero(want); if (n < 30) { patch(i); return 0; }
        cv::dilate(want, want, Mat::ones(5, 5, CV_8U)); want &= hole(b); return n;
    }
    /** the few loose pixels */
    void patch(int i) { if (!cv::countNonZero(todo[i])) return; Mat v; done[i](b).convertTo(v, CV_32FC3); Mat u; v.copyTo(u); spread(u, ~todo[i]); Mat o; u.convertTo(o, CV_8UC3); o.copyTo(done[i](b), todo[i]); }
    std::vector<Mat> doneG; const Mat &gs(int s) { if (doneG[s].empty()) doneG[s] = small(done[s]); return doneG[s]; }

    /** picture t (region) → what goes in its hole, in rgb. false: the keys don't fit here */
    bool frame(int t, Mat &rgb) const {
        const int a = key(t), z = std::min(a + 1, (int) keys.size() - 1); if (t == a * step) { done[a](b).copyTo(rgb(b)); return true; }
        Mat g = small(rgb); std::vector<Point2f> p; corners(g, p);
        Mat sum(b.height, b.width, CV_32FC3, cv::Scalar::all(0)), here, known = ~hole(b); float ws = 0; rgb(b).convertTo(here, CV_32FC3);
        for (int i = 0; i < (z == a ? 1 : 2); i++) {
            const int s = i ? z : a; const float k = z == a ? 1 : i ? (t - a * step) / (float) step : 1 - (t - a * step) / (float) step;
            Mat map, got, df; if (place(g, p, t, doneG[s], s * step, true, map) < 0.6) continue;
            cv::remap(done[s], got, map, Mat(), cv::INTER_CUBIC, cv::BORDER_REPLICATE); got.convertTo(got, CV_32FC3); cv::subtract(here, got, df); spread(df, known); sum += (got + df) * k; ws += k;
        }
        if (ws <= 0) return false;
        Mat o; sum.convertTo(o, CV_8UC3, 1 / ws); o.copyTo(rgb(b)); return true;
    }
};
Mat wrap(JNIEnv *e, jobject b, const Bg *j, int type) { return Mat(j->H, j->W, type, e->GetDirectBufferAddress(b)); }
void fail(JNIEnv *e, const char *w) { e->ThrowNew(e->FindClass("java/lang/RuntimeException"), w); }
}

#define FN(r, n) extern "C" JNIEXPORT r JNICALL Java_app_orion_editor_RealBackground_##n
#define BEGIN try {
#define END(r) } catch (const std::exception &e) { fail(env, e.what()); return r; }

/** hole, soft: the region's size (255 = to fill; > 0 = changed pixels) */
FN(jlong, open)(JNIEnv *env, jclass, jint w, jint h, jint step, jbyteArray hole, jbyteArray soft) {
    BEGIN cv::setNumThreads(1); auto *j = new Bg; j->W = w; j->H = h; j->step = step; j->f = std::min(1.0, 640.0 / std::max(w, h)); j->w = std::max(2, (int) std::lround(w * j->f)); j->h = std::max(2, (int) std::lround(h * j->f));
        j->hole.create(h, w, CV_8U); Mat s(h, w, CV_8U); env->GetByteArrayRegion(hole, 0, w * h, (jbyte *) j->hole.data); env->GetByteArrayRegion(soft, 0, w * h, (jbyte *) s.data);
        cv::Rect e = cv::boundingRect(Mat(s > 0)); j->b = cv::Rect(e.x - 12, e.y - 12, e.width + 24, e.height + 24) & cv::Rect(0, 0, w, h); Mat wide, sm; cv::dilate(j->hole, wide, Mat::ones(13, 13, CV_8U)); cv::resize(wide, sm, cv::Size(j->w, j->h), 0, 0, cv::INTER_AREA); j->keepS = sm == 0;
        cv::dilate(j->hole, wide, Mat::ones(7, 7, CV_8U)); j->seenOk = wide == 0; j->seenOk.row(0).setTo(0); j->seenOk.row(h - 1).setTo(0); j->seenOk.col(0).setTo(0); j->seenOk.col(w - 1).setTo(0);
        Mat r1; int k = std::max(3, (int) (30 * j->f)); cv::dilate(sm, r1, Mat::ones(2 * k + 1, 2 * k + 1, CV_8U)); r1 &= j->keepS; for (int y = 1; y < j->h - 1; y += 2) for (int x = 1; x < j->w - 1; x += 2) if (r1.at<uchar>(y, x)) j->ring.push_back(Point2f((float) x, (float) y));
        return (jlong) j; END(0)
}
FN(void, close)(JNIEnv *, jclass, jlong h) { delete (Bg *) h; }
/** first pass: picture t's region (several at once, at most 6 ahead of link) */
FN(void, prep)(JNIEnv *env, jclass, jlong h, jint t, jobject rgb) { auto *j = (Bg *) h; BEGIN j->prep(t, wrap(env, rgb, j, CV_8UC3)); END() }
/** first pass, in order: the camera's move to picture t */
FN(void, link)(JNIEnv *env, jclass, jlong h, jint t) { BEGIN ((Bg *) h)->link(t); END() }
// The GPU's way, all on one thread. y, uv: the decoder's picture (EraseVideo.planes).
/** look: w, h, rot, the region's left and top; colours: kr, kb, y0, ys, cs (lama.cpp's Job). → the box whose pixels come back */
FN(jintArray, gpuOpen)(JNIEnv *env, jclass, jlong h, jintArray look, jfloatArray colours) {
    auto *j = (Bg *) h; BEGIN jint l[5]; jfloat c[5]; env->GetIntArrayRegion(look, 0, 5, l); env->GetFloatArrayRegion(colours, 0, 5, c);
        j->gpuOpen({l[0], l[1], l[2], l[3], l[4], c[0], c[1], c[2], c[3], c[4]}); jint o[4] = {j->b.x, j->b.y, j->b.width, j->b.height}; jintArray r = env->NewIntArray(4); env->SetIntArrayRegion(r, 0, 4, o); return r; END(nullptr)
}
FN(void, gpuLink)(JNIEnv *env, jclass, jlong h, jint t, jlong y, jlong uv) { BEGIN ((Bg *) h)->gpuLink(t, (const uchar *) y, (const uchar *) uv); END() }
FN(void, gpuLinkEnd)(JNIEnv *env, jclass, jlong h) { BEGIN ((Bg *) h)->gpuLinkEnd(); END() }
/** every key from the real pixels of the others → how many keys */
FN(jint, gpuReal)(JNIEnv *env, jclass, jlong h) { auto *j = (Bg *) h; BEGIN j->model.assign(j->bg->key.size(), 0); j->gpuReal(); return (jint) j->model.size(); END(0) }
FN(void, gpuFrame)(JNIEnv *env, jclass, jlong h, jint t, jlong y, jlong uv) { BEGIN ((Bg *) h)->gpuFrame(t, (const uchar *) y, (const uchar *) uv); END() }
/** picture t (at most 2 after it started) → its box, 4 bytes a pixel: y, u, v. false = the keys don't fit it */
FN(jboolean, gpuRead)(JNIEnv *env, jclass, jlong h, jint t, jobject yuv) { BEGIN return ((Bg *) h)->bg->read(t, (unsigned *) env->GetDirectBufferAddress(yuv)); END(false) }
FN(void, gpuClose)(JNIEnv *, jclass, jlong h) { auto *j = (Bg *) h; if (j->bg) j->bg->close(); j->bg.reset(); }
/** → how many keys */
FN(jint, keys)(JNIEnv *, jclass, jlong h) { auto *j = (Bg *) h; size_t n = j->keys.size(); j->done.resize(n); j->todo.resize(n); j->doneG.resize(n); j->model.assign(n, 0); return (jint) n; }
FN(void, real)(JNIEnv *env, jclass, jlong h, jint i) { BEGIN ((Bg *) h)->real(i); END() }
/** → share of the hole still empty; then rgb = key i so far and hole = what LaMa must draw */
FN(jfloat, rest)(JNIEnv *env, jclass, jlong h, jint i, jobject rgb, jobject hole) {
    auto *j = (Bg *) h; BEGIN if (j->bg) return j->gpuRest(i, wrap(env, rgb, j, CV_8UC3), wrap(env, hole, j, CV_8U)) / (float) std::max(1, cv::countNonZero(j->hole));
    int n = j->rest(i); if (n) { j->done[i].copyTo(wrap(env, rgb, j, CV_8UC3)); Mat m = wrap(env, hole, j, CV_8U); m.setTo(0); j->todo[i].copyTo(m(j->b)); } else j->gs(i); return n / (float) std::max(1, cv::countNonZero(j->hole)); END(0)
}
/** rgb: key i with LaMa's part drawn */
FN(void, drawn)(JNIEnv *env, jclass, jlong h, jint i, jobject rgb) { auto *j = (Bg *) h; BEGIN if (j->bg) { j->model[i] = 1; j->bg->keyIn(i, wrap(env, rgb, j, CV_8UC3)); j->bg->greyOfKey(i); return; } wrap(env, rgb, j, CV_8UC3).copyTo(j->done[i]); j->model[i] = 1; j->doneG[i].release(); j->gs(i); END() }
/** second pass (several at once): picture t's region, its hole filled in place. false = the keys don't fit this picture */
FN(jboolean, frame)(JNIEnv *env, jclass, jlong h, jint t, jobject rgb) { auto *j = (Bg *) h; BEGIN Mat m = wrap(env, rgb, j, CV_8UC3); return j->frame(t, m); END(false) }
