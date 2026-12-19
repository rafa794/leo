# LaMa («Borrar», big-lama, Apache-2.0) -> a small ncnn graph that runs on a phone's GPU: lama_fft.ncnn.param / .bin.
# Source: lama.ncnn.param / .bin = pnnx's conversion of Carve's lama_fp32.onnx (same weights), whose Fourier parts became
# ~3000 little layers (out of memory on the S22). Here they are two layers of leofft.h; batch norms are folded into the
# convolutions and the two 3x3 ones that read the same local channels are one. Any size with sides that are multiples of 8.
# Use: python mk.py <folder with lama.ncnn.*> <out folder>. Needs numpy.
import sys, numpy as np
src, out = sys.argv[1] + '/lama.ncnn', sys.argv[2] + '/lama_fft.ncnn'
raw = open(src + '.bin', 'rb').read(); at = 0
def take(n, t): 
    global at
    a = np.frombuffer(raw, t, n, at).astype('f4'); at += -(-n * np.dtype(t).itemsize // 4) * 4; return a
def flagged(n):
    global at
    f = int.from_bytes(raw[at:at + 4], 'little'); at += 4
    assert f in (0, 0x01306B47), hex(f); return take(n, '<f2' if f else '<f4')
W = []  # convolutions and batch norms, in order
for l in open(src + '.param').read().split('\n')[2:]:
    v = l.split()
    if not v: continue
    t, ni, no = v[0], int(v[2]), int(v[3]); p = dict(x.split('=') for x in v[4 + ni + no:])
    I = lambda k, d=0: int(p.get(k, d))
    if t in ('Convolution', 'Deconvolution'):
        n, o, k = I('6'), I('0'), I('1'); w = flagged(n).reshape(o, -1, k, k); W.append((w, take(o, '<f4') if I('5') else np.zeros(o, 'f4')))
    elif t == 'BatchNorm':
        c = I('0'); s, m, var, b = (take(c, '<f4') for _ in range(4)); a = s / np.sqrt(var + float(p['1'])); W.append((a, b - m * a))
    elif t == 'Gemm': assert I('5') and not I('4') and I('6'); flagged(I('8') * I('9'))
    elif t == 'MemoryData': take(I('0', 1) * max(1, I('1')) * max(1, I('2')), '<f4')
assert at == len(raw), (at, len(raw)); it = iter(W)

L, B, k = [], bytearray(), 0
def op(t, i, p='', no=1):
    global k
    i = i if isinstance(i, list) else [i]; o = []
    for _ in range(no): k += 1; o.append(f'b{k}')
    L.append([t, f'{t.lower()}{k}', i, o, p]); return o if no > 1 else o[0]
def weights(w, b):
    assert np.abs(w).max() < 6e4
    B.extend((0x01306B47).to_bytes(4, 'little')); x = w.astype('<f2').tobytes(); B.extend(x + b'\0' * (-len(x) % 4)); B.extend(b.astype('<f4').tobytes())
def conv(x, w, b, st=1, act=0): weights(w, b); return op('Convolution', x, f'0={w.shape[0]} 1={w.shape[2]} 3={st} 5=1 6={w.size}' + (f' 9={act}' if act else ''))
def deconv(x, w, b): weights(w, b); return op('Deconvolution', x, f'0={w.shape[0]} 1=3 3=2 4=1 18=1 5=1 6={w.size} 9=1')
def pad(x, n): return op('Padding', x, f'0={n} 1={n} 2={n} 3={n} 4=2')
def add(a, b): return op('BinaryOp', [a, b], '0=0')

L.append(['Input', 'in0', [], ['in0'], '']); L.append(['Input', 'in1', [], ['in1'], ''])  # in0 = RGB 0..1 with the hole at 0, in1 = hole 1
x = conv(pad(op('Concat', ['in0', 'in1'], '0=0'), 3), *next(it), act=1)
x = conv(pad(x, 1), *next(it), 2, 1); x = pad(conv(pad(x, 1), *next(it), 2, 1), 1)
l, g = conv(x, *next(it), 2, 1), conv(x, *next(it), 2, 1)
for blk in range(18):
    l0, g0 = l, g
    for _ in range(2):
        ll, gl, lg, s1, fu, s2, nl, ng = (next(it) for _ in range(8)); al, ag = nl[0][:, None, None, None], ng[0][:, None, None, None]
        a, b = op('Slice', conv(pad(l, 1), np.concatenate([ll[0] * al, lg[0] * ag]), np.concatenate([(ll[1] + gl[1]) * nl[0] + nl[1], (lg[1] + s2[1]) * ng[0] + ng[1]])), '-23300=2,128,384', 2)
        l = op('ReLU', add(a, conv(pad(g, 1), gl[0] * al, gl[1] * 0)))
        s = conv(g, *s1, act=1); f = op('LeoIRFFT', conv(op('LeoRFFT', s), *fu, act=1))
        g = op('ReLU', add(b, conv(add(s, f), s2[0] * ag, s2[1] * 0)))
    l, g = add(l0, l), add(g0, g)
x = op('Concat', [l, g], '0=0')
for _ in range(3): x = deconv(x, *next(it))
x = conv(pad(x, 3), *next(it), act=4); L.append(['Noop', 'o0', [x], ['out0'], ''])  # RGB 0..1
assert next(it, None) is None
cnt, nx, P = {}, {}, []
for t, n, i, o, p in L:
    for q in i: cnt[q] = cnt.get(q, 0) + 1
for t, n, i, o, p in L:
    j = []
    for q in i:
        if cnt[q] > 1: c = nx.get(q, 0); nx[q] = c + 1; j.append(f'{q}_s{c}')
        else: j.append(q)
    P.append((t, n, j, o, p))
    for q in o:
        if cnt.get(q, 0) > 1: P.append(('Split', 'split_' + q, [q], [f'{q}_s{c}' for c in range(cnt[q])], ''))
open(out + '.param', 'w').write(f'7767517\n{len(P)} {sum(len(o) for *_, o, p in P)}\n' + ''.join(f"{t} {n} {len(i)} {len(o)} {' '.join(i + o)} {p}\n" for t, n, i, o, p in P))
open(out + '.bin', 'wb').write(B); print(len(P), 'layers', len(B) >> 20, 'MB')
