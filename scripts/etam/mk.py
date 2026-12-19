# EfficientTAM-Ti 512 (Apache-2.0) -> four ncnn graphs by hand: only layers whose Vulkan version is right and fast.
# Source: huggingface.co/egordm/efficienttam-ti-512, fp32/ in ./etam/ plus each X.onnx simplified as X.s.onnx (onnxsim;
# memory_attention with spatial_memory / _pos 3072x1x64 and obj_ptr 16x1x64). Needs onnx, onnxruntime, ncnn, numpy, pillow.
# MODE=mm (processor graphs, checked here against the original) | leo (GPU, layers of leoatt.h) | cv (GPU decoder); OUT=folder.
# The .bin files are the same in the three modes; the app wants etam_x.gpu.param (leo; dec from cv), etam_x.cpu.param (mm).
import onnx, numpy as np
from onnx import numpy_helper as nh
import os,sys
D='etam/'; MODE=os.environ.get('MODE','mm'); W16=int(os.environ.get('W16','0')); POOL=int(os.environ.get('POOL','0')); O=os.environ.get('OUT','nn')+'/'
def load(m):
    g=onnx.load(D+m+'.onnx').graph; return g,{i.name:nh.to_array(i) for i in g.initializer}
def mm(g,W,kinds=('MatMul',)):  # constants of MatMul nodes in order, with node names
    return [(n.name,W[i]) for n in g.node if n.op_type in kinds for i in n.input if i in W and W[i].ndim==2]
class G:
    def __init__(s): s.L=[]; s.B=bytearray(); s.k=0; s.cc={}; s.rc={}; s.dim={}; s.n0={}
    def lay(s,t,i,o,p='',n=None): i=[s.re(x) for x in i]; s.k+=1; s.L.append([t,n or f'{t.lower()}{s.k}',list(i),list(o),p]); return o[0]
    def nm(s): s.k+=1; return f'b{s.k}'
    def flag(s,a):
        s.B.extend((0x01306B47).to_bytes(4,'little')); b=np.ascontiguousarray(a,'<f2').tobytes(); s.B.extend(b+b'\0'*(-len(b)%4))
    def raw(s,a): s.B.extend(np.ascontiguousarray(a,'<f4').tobytes())
    # MODE cv: token tensors live as images (w=n, h=1, c=dim; names '~x'), made real tokens only when a layer needs them
    def cl(s,x):
        if x[0]=='~': return x[1:]
        if x not in s.cc: t=s.op('Permute',x,'0=1'); s.cc[x]=s.op('Reshape',t,('0=32 1=32' if MODE=='leo' and s.n0.get(x)==1024 else '0=-1 1=1')+' 2=%d'%s.dim[x])
        return s.cc[x]
    def re(s,x):
        if x[0]!='~': return x
        if x not in s.rc: s.rc[x]=s.op('Permute',s.op('Reshape',x[1:],'0=-1 1=%d'%s.dim[x]),'0=1')
        return s.rc[x]
    def lz(s,c,d): s.dim['~'+c]=d; return '~'+c
    def inp(s,n): return s.lay('Input',[],[n],'',n)
    def op(s,t,i,p=''): return s.lay(t,i if isinstance(i,list) else [i],[s.nm()],p)
    def fc(s,x,w,b,act=0):  # w [out,in]
        if MODE in('cv','leo'):
            s.dim.setdefault(x,w.shape[1]); c=s.conv(s.cl(x),w[:,:,None,None],b); c=s.op('ReLU',c) if act else c; return s.lz(c,w.shape[0])
        o=s.op('InnerProduct',x,f'0={w.shape[0]} 1={int(b is not None)} 2={w.size}'+(f' 9={act}' if act else '')); s.flag(w)
        if b is not None: s.raw(b)
        return o
    def ln(s,x,w,b,eps):
        if MODE=='leo': s.dim.setdefault(x,w.size); o=s.op('LeoLN',s.cl(x),f'0={w.size} 1={eps}'); s.raw(w); s.raw(b); return s.lz(o,w.size)
        o=s.op('LayerNorm',x,f'0={w.size} 1={eps} 2=1'); s.dim[o]=w.size; s.raw(w); s.raw(b); return o
    def const(s,a):
        a=np.asarray(a,'f4'); d=a.shape[::-1]; o=s.op('MemoryData',[],' '.join(f'{k}={v}' for k,v in zip((0,1,2),d))); s.raw(a); s.n0[o]=a.shape[0]; return o
    def bin(s,a,b,k):
        if a[0]=='~' or b[0]=='~':
            d=s.dim.get(a) or s.dim.get(b); s.dim.setdefault(a,d); s.dim.setdefault(b,d); return s.lz(s.op('BinaryOp',[s.cl(a),s.cl(b)],f'0={k}'),d)
        return s.op('BinaryOp',[a,b],f'0={k}')
    def tab(s,a):  # token table stored as a picture (dim x n), so the GPU graph needs no Permute for it
        n,d=a.shape; sh=(d,32,32) if n==1024 and MODE!='cv' else (d,1,n); o=s.const(np.ascontiguousarray(np.asarray(a,'f4').T).reshape(sh)); s.n0[o]=n
        return s.lz(o,d) if MODE in('leo','cv') else s.tok(o,n,d)
    def add(s,a,b): return s.bin(a,b,0)
    def mul(s,a,b): return s.bin(a,b,2)
    def mulc(s,a,c): return s.op('BinaryOp',a,f'0=2 1=1 2={c}')
    def gelu(s,x):
        if x[0]=='~': return s.lz(s.op('GELU',x[1:],'0=0'),s.dim[x])
        return s.op('GELU',x,'0=0')
    def rs(s,x,w,h=None,c=None,d=None): return s.op('Reshape',x,f'0={w}'+(f' 1={h}' if h else '')+(f' 11={d}' if d else '')+(f' 2={c}' if c else ''))
    def pm(s,x,k): return s.op('Permute',x,f'0={k}')
    def tok(s,x,n,c):
        if MODE=='leo': return s.lz(x,c)
        return s.pm(s.rs(x,n,c),1)          # C,H,W -> tokens
    def img(s,x,w,h,c):
        if x[0]=='~': return s.rs(x[1:],w,h,c)
        return s.rs(s.pm(x,1),w,h,c)      # tokens -> C,H,W
    def conv(s,x,w,b,st=1,pad=0,grp=1):
        o=s.op('ConvolutionDepthWise' if grp>1 else 'Convolution',x,f'0={w.shape[0]} 1={w.shape[2]} 3={st} 4={pad} 5={int(b is not None)} 6={w.size}'+(f' 7={grp}' if grp>1 else '')); s.flag(w)
        if b is not None: s.raw(b)
        return o
    def deconv(s,x,w,b): o=s.op('Deconvolution',x,f'0={w.shape[1]} 1=2 3=2 5=1 6={w.size}'); s.flag(w.transpose(1,0,2,3)); s.raw(b); return o
    def ln2(s,x,w,b,n,h):
        if MODE=='leo': return s.ln('~'+x,w.ravel(),b.ravel(),1e-6)[1:]
        c=w.size; return s.img(s.ln(s.tok(x,n*h,c),w.ravel(),b.ravel(),1e-6),n,h,c)
    def att(s,q,k,v,dk,d2=False):
        if MODE=='mm' or (MODE=='gemm' and not d2): a=s.op('Softmax',s.mulc(s.op('MatMul',[q,k],'0=1'),dk**-.5),'0=-1 1=1'); return s.op('MatMul',[a,v])
        if MODE=='leo' and d2: return s.lz(s.op('LeoAtt',[s.cl(x) for x in (q,k,v)],'0=1'),256)
        if MODE=='cv' and d2:
            f=lambda x:s.op('Reshape',s.cl(x),'0=-1 1=256')
            a=s.op('Softmax',s.op('Gemm',[f(q),f(k)],f'0={dk**-.5} 2=1'),'0=-1 1=1'); return s.lz(s.op('Reshape',s.op('Gemm',[f(v),a],'3=1'),'0=-1 1=1 2=256'),256)
        if MODE=='gemm' : a=s.op('Softmax',s.op('Gemm',[q,k],f'0={dk**-.5} 3=1'),'0=-1 1=1'); return s.op('Gemm',[a,v])
        if d2: n=s.N2; return s.rs(s.op('SDPA',[s.rs(q,256,1024,1),s.rs(k,256,n,1),s.rs(v,256,n,1)],''),256,1024)
        return s.op('SDPA',[q,k,v],'')
    def crop(s,x,ax,a,b): return s.op('Crop',x,f'-23309=1,{a} -23310=1,{b} -23311=1,{ax}')
    def save(s,f,outs):
        for i,x in enumerate(outs): s.lay('Noop',[x],[f'out{i}'],'',f'o{i}')
        cnt={}; nx={}; out=[]
        for t,n,i,o,p in s.L:
            for x in i: cnt[x]=cnt.get(x,0)+1
        for t,n,i,o,p in s.L:
            i2=[]
            for x in i:
                if cnt[x]>1: k=nx.get(x,0); nx[x]=k+1; i2.append(f'{x}_s{k}')
                else: i2.append(x)
            out.append((t,n,i2,o,p))
            for x in o:
                if cnt.get(x,0)>1: out.append(('Split','split_'+x,[x],[f'{x}_s{k}' for k in range(cnt[x])],''))
        nb=len({x for *_,o,p in out for x in o})
        open(f+'.ncnn.param','w').write(f'7767517\n{len(out)} {nb}\n'+''.join(f"{t} {n} {len(i)} {len(o)} {' '.join(i+o)} {p}\n" for t,n,i,o,p in out)); open(f+'.ncnn.bin','wb').write(s.B)
def encoder():
    g0,W=load('image_encoder'); g1,Z=load('image_encoder.s'); M=[w for _,w in mm(g0,W)]; assert len(M)==48,len(M)
    g=G(); x=g.inp('in0'); P='encoder.trunk.'
    x=g.tok(g.conv(x,W[P+'patch_embed.proj.weight'],W[P+'patch_embed.proj.bias'],16),1024,192)
    x=g.add(x,g.tab(Z['/encoder/trunk/Transpose_output_0'].reshape(1024,192)))
    T=[x]
    for l in range(12):
        p=f'{P}blocks.{l}.'; w=[a.T for a in M[l*4:l*4+4]]; win=l not in (2,5,8,11); y=g.ln(x,W[p+'norm1.weight'],W[p+'norm1.bias'],1e-6); n,B=1024,1
        if win and W16: y=g.rs(g.pm(g.rs(y,3072,2,2,16),2),192,1024); n,B=256,4
        elif win:
            B,n=9,196
            if MODE!='leo': y=g.op('Padding',g.img(y,32,32,192),'0=0 1=10 2=0 3=10 4=0')
            if MODE=='leo': assert g.L[-1][0]=='LeoLN'; g.L[-1][4]+=' 2=10'
            else: y=g.rs(g.pm(g.rs(g.tok(y,1764,192),2688,3,3,14),2),192,1764)
        qb=W[p+'attn.qkv.bias']; H=[]
        for j in range(3):
            t=g.fc(y,w[0][j*192:(j+1)*192],qb[j*192:(j+1)*192])
            H.append(t if MODE=='leo' else g.rs(g.pm(g.rs(t,64,3,B,n),2),64,n,3*B) if B>1 else g.pm(g.rs(t,64,3,n),2))
        if MODE=='leo': a=g.lz(g.op('LeoAtt',[g.cl(h) for h in H],f'0=3 1={14*win}'),192)
        else: a=g.att(*H,64); a=g.rs(g.pm(g.rs(a,64,n,B,3),2),192,n*B) if B>1 else g.rs(g.pm(a,2),192,n)
        a=g.fc(a,w[1],W[p+'attn.proj.bias'])
        if win and W16: a=g.rs(g.pm(g.rs(a,3072,16,2,2),2),192,1024)
        elif win:
            a=g.cl(a) if MODE=='leo' else g.img(g.rs(g.pm(g.rs(a,2688,14,3,3),2),192,1764),42,42,192)
            a=g.op('Crop',a,'0=0 1=0 3=32 4=32 5=192'); a=g.lz(a,192) if MODE=='leo' else g.tok(a,1024,192)
        x=g.add(x,a); T.append(x); y=g.ln(x,W[p+'norm2.weight'],W[p+'norm2.bias'],1e-6)
        x=g.add(x,g.fc(g.gelu(g.fc(y,w[2],W[p+'mlp.layers.0.bias'])),w[3],W[p+'mlp.layers.1.bias']))
        T.append(x)
    N='encoder.neck.convs.0.'; y=g.img(x,32,32,192); c=[a for k,a in W.items() if a.shape==(256,1,1)]; assert len(c)==4
    y=g.ln2(g.conv(y,W[N+'conv_1x1.weight'],None),c[0],c[1],32,32); y=g.ln2(g.conv(y,W[N+'conv_3x3.weight'],None,1,1),c[2],c[3],32,32)
    g.save(O+'etam_enc',[y]+([g.op('Reshape',g.img(t,32,32,192),'0=32 1=32 2=192') for t in T[:3]] if os.environ.get('DBG') else [])); return Z['vision_pos_enc'].reshape(256,1024).T
def memory(pos):
    g0,W=load('memory_attention'); _,Z=load('memory_attention.s'); M=[w.T for _,w in mm(g0,W)]; assert len(M)==40,len(M)
    _,E=load('memory_encoder.s'); mp=E['vision_pos_enc'].reshape(64,1024).T; tp=np.load(D+'maskmem_tpos_enc.npy').reshape(7,64)
    print('pos scale',Z['/mem_attn/Constant_output_0'])
    c=np.repeat(Z['/mem_attn/layers.0/self_attn/Constant_7_output_0'].reshape(1024,128),2,1); s=np.repeat(Z['/mem_attn/layers.0/self_attn/Constant_8_output_0'].reshape(1024,128),2,1)
    g=G(); f=g.inp('in0'); m=g.inp('in1'); x=g.add(g.tok(f,1024,256),g.tab(pos*.1))
    mk=g.add(m,g.tab(np.concatenate([mp+tp[6],mp+tp[1],mp+tp[0],np.zeros((16,64))])))
    cs=[g.tab(c),g.tab(s)]; ck=[g.tab(np.concatenate([c]*3+[np.ones((16,256))])),g.tab(np.concatenate([s]*3+[np.zeros((16,256))]))]
    def R(a): r=np.empty_like(a); r[0::2]=-a[1::2]; r[1::2]=a[0::2]; return r
    rot=lambda x,w,b,t: g.add(g.mul(g.fc(x,w,b),t[0]),g.mul(g.fc(x,R(w),R(b)),t[1]))
    for l in range(4):
        p=f'mem_attn.layers.{l}.'; w=M[l*10:l*10+10]; b=lambda n:W[p+n+'.bias']; n=lambda k,x:g.ln(x,W[p+f'norm{k}.weight'],W[p+f'norm{k}.bias'],1e-5)
        g.N2=1024; y=n(1,x); S='self_attn.'; C='cross_attn_image.'
        x=g.add(x,g.fc(g.att(rot(y,w[0],b(S+'q_proj'),cs),rot(y,w[1],b(S+'k_proj'),cs),g.fc(y,w[2],b(S+'v_proj')),256,True),w[3],b(S+'out_proj')))
        g.N2=3088; y=n(2,x)
        K,V=rot(mk,w[5],b(C+'k_proj'),ck),g.fc(m,w[6],b(C+'v_proj'))
        if POOL:
            def pool(t):
                a=g.img(g.crop(t,0,0,3072),32,96,256); a=g.op('Pooling',a,'0=1 1=2 2=2'); return g.op('Concat',[g.tok(a,768,256),g.crop(t,0,3072,3088)],'0=0')
            K,V=pool(K),pool(V); g.N2=784
        x=g.add(x,g.fc(g.att(rot(y,w[4],b(C+'q_proj'),cs),K,V,256,True),w[7],b(C+'out_proj')))
        x=g.add(x,g.fc(g.fc(n(3,x),w[8],b('linear1'),1),w[9],b('linear2')))
    g.save(O+'etam_mem',[g.img(g.ln(x,W['mem_attn.norm.weight'],W['mem_attn.norm.bias'],1e-5),32,32,256)])
def decoder(dense):
    g0,W=load('mask_decoder'); _,Z=load('mask_decoder.s'); M=[w.T for _,w in mm(g0,W)]; print('dec mm',len(M)); it=iter(M)
    g=G(); f=g.inp('in0'); sp=g.inp('in1'); pe=g.tab(Z['/transformer/Transpose_1_output_0'].reshape(1024,256)); T='dec.transformer.'
    src=g.add(g.tok(f,1024,256),g.tab(dense.reshape(256,1024).T)); t0=g.op('Concat',[g.const(Z['/Expand_output_0'].reshape(6,256)),sp],'0=0'); q=t0
    def at(p,a,k,v,na,nk,dim):
        b=lambda n:W[p+n+'.bias']; h=dim//8; H=[]
        for x,n,c in ((a,'q_proj',na),(k,'k_proj',nk),(v,'v_proj',nk)): H.append(g.pm(g.rs(g.fc(x,next(it),b(n)),h,8,c),2))
        return g.fc(g.rs(g.pm(g.att(*H,h),2),dim,na),next(it),b('out_proj'))
    for l in (0,1):
        p=f'{T}layers.{l}.'; n=lambda k,x:g.ln(x,W[p+f'norm{k}.weight'],W[p+f'norm{k}.bias'],1e-5)
        a=q if l==0 else g.add(q,t0); z=at(p+'self_attn.',a,a,q,9,9,256); q=n(1,z if l==0 else g.add(q,z))
        sk=g.add(src,pe); q=n(2,g.add(q,at(p+'cross_attn_token_to_image.',g.add(q,t0),sk,src,9,1024,128)))
        q=n(3,g.add(q,g.fc(g.fc(q,next(it),W[p+'mlp.layers.0.bias'],1),next(it),W[p+'mlp.layers.1.bias'])))
        qp=g.add(q,t0); src=n(4,g.add(src,at(p+'cross_attn_image_to_token.',g.add(src,pe),qp,q,1024,9,128)))
    q=g.ln(g.add(q,at(T+'final_attn_token_to_image.',g.add(q,t0),g.add(src,pe),src,9,1024,128)),W[T+'norm_final_attn.weight'],W[T+'norm_final_attn.bias'],1e-5)
    u=[a for a in W.values() if a.shape==(64,1,1)]; assert len(u)==2; U='dec.output_upscaling.'
    y=g.gelu(g.ln2(g.deconv(g.img(src,32,32,256),W[U+'0.weight'],W[U+'0.bias']),u[0],u[1],64,64)); y=g.gelu(g.deconv(y,W[U+'3.weight'],W[U+'3.bias'])); y=g.rs(y,128*128,32)
    def mlp(x,p): 
        for i in range(3): x=g.fc(x,W[f'{p}.layers.{i}.weight'],W[f'{p}.layers.{i}.bias'],int(i<2))
        return x
    hy=g.op('Concat',[mlp(g.crop(q,0,2+i,3+i),f'dec.output_hypernetworks_mlps.{i}') for i in (1,2,3)],'0=0'); masks=g.rs(g.op('MatMul',[hy,y]),128,128,3)
    score=mlp(g.crop(q,0,0,1),'dec.pred_obj_score_head'); iou=mlp(g.crop(q,0,1,2),'dec.iou_prediction_head'); o=g.crop(q,0,3,6)
    for i in range(3): o=g.fc(o,next(it),W[f'obj_ptr_proj.layers.{i}.bias'],int(i<2))
    g.save(O+'etam_dec',[masks,iou,score,o]); print('left',len(list(it)))
def memenc():
    _,W=load('memory_encoder'); _,Z=load('memory_encoder.s'); g=G(); f=g.inp('in0'); x=g.inp('in1'); P='enc.mask_downsampler.encoder.'
    c=[a for a in W.values() if a.ndim==3 and a.shape[1:]==(1,1)]; N=iter(c); print('menc ln',[a.shape[0] for a in c]); n=512
    cv=[W.get(P+f'{i}.weight',None) for i in (0,3,6,9,12)]; big=[Z[k] for k in ('_v_486','_v_487','_v_488','_v_489')]
    for k,i in enumerate((0,3,6,9)):
        w=cv[k] if cv[k] is not None else big[k-1]; n//=2; x=g.gelu(g.ln2(g.conv(x,w,W[P+f'{i}.bias'],2,1),next(N),next(N),n,n))
    x=g.conv(x,cv[4] if cv[4] is not None else big[3],W[P+'12.bias']); x=g.add(g.conv(f,W['enc.pix_feat_proj.weight'],W['enc.pix_feat_proj.bias']),x); M=[a.T for a in W.values() if a.ndim==2]
    for l in (0,1):
        p=f'enc.fuser.layers.{l}.'; y=g.conv(x,W[p+'dwconv.weight'],W[p+'dwconv.bias'],1,3,256); y=g.ln(g.tok(y,1024,256),next(N).ravel(),next(N).ravel(),1e-6)
        ga=W[p+'gamma']; w2=M[l*2+1]*ga[:,None]; y=g.fc(g.gelu(g.fc(y,M[l*2],W[p+'pwconv1.bias'])),w2,W[p+'pwconv2.bias']*ga); x=g.add(x,g.img(y,32,32,256))
    g.save(O+'etam_menc',[g.tok(g.conv(x,W['enc.out_proj.weight'],W['enc.out_proj.bias']),1024,64)])
if __name__=='__main__':
    import onnxruntime as ort, ncnn
    R=lambda m,**f: ort.InferenceSession(D+m+'.onnx').run(None,f); r=np.random.default_rng(1)
    sE,dE=R('prompt_encoder',point_coords=np.zeros((1,2,2),'f4'),point_labels=-np.ones((1,2),'i4'),mask_input=np.zeros((1,1,128,128),'f4'),has_mask=np.zeros(1,'f4'))
    pos=encoder(); memory(pos); decoder(dE); memenc()
    _,Wp=load('prompt_encoder'); print({k:v.shape for k,v in Wp.items() if v.size>60 and v.size<1000})
    from PIL import Image
    def run(m,ins,no):
        if MODE!='mm': return [np.zeros(1) for _ in range(no)]
        n=ncnn.Net(); n.opt.use_vulkan_compute=False; n.opt.use_fp16_arithmetic=n.opt.use_fp16_packed=n.opt.use_fp16_storage=False
        assert n.load_param(f'{O}{m}.ncnn.param')==0 and n.load_model(f'{O}{m}.ncnn.bin')==0
        e=n.create_extractor(); keep=[ncnn.Mat(np.ascontiguousarray(a,'f4')).clone() for a in ins]
        for i,a in enumerate(keep): e.input(f'in{i}',a)
        return [np.array(e.extract(f'out{i}')[1]) for i in range(no)]
    def chk(t,a,b): a=np.ravel(a);b=np.ravel(b); print(f'{t}: mean err {np.abs(a-b).mean()/np.abs(b).mean():.5f}',a.shape==b.shape)
    x=r.normal(size=(1,3,512,512)).astype('f4'); f,p=R('image_encoder',image=x); F=run('etam_enc',[x[0]],1)[0]; chk('enc',F,f)
    mk=np.zeros((1,1,512,512),'f4')-8; mk[0,0,200:400,100:300]=8; v,q=R('memory_encoder',pix_feat=f,masks=mk); V=run('etam_menc',[f[0],1/(1+np.exp(-mk[0]))*20-10],1)[0]; chk('menc',V,v.reshape(64,-1).T)
    vt=v.reshape(64,-1).T; qt=q.reshape(64,-1).T; tp=np.load(D+'maskmem_tpos_enc.npy').reshape(7,64); pt=r.normal(size=(16,64)).astype('f4')*.3
    m=R('memory_attention',curr=f,curr_pos=p,spatial_memory=np.concatenate([vt]*3)[:,None],spatial_memory_pos=np.concatenate([qt+tp[i] for i in (6,1,0)])[:,None].astype('f4'),obj_ptr=pt[:,None])[0]
    chk('mem',run('etam_mem',[f[0],np.concatenate([vt]*3+[pt])],1)[0],m)
    os.makedirs('ref',exist_ok=True); sv=lambda n,a: np.ascontiguousarray(a,'<f4').tofile('ref/'+n)
    sv('x',x[0]); sv('f',f); sv('bank',np.concatenate([vt]*3+[pt])); sv('mk',1/(1+np.exp(-mk[0]))*20-10); sv('m',m); sv('v',vt); sv('sp',sE)
    ms,iou,_,sc,op=R('mask_decoder',image_embeddings=m,sparse_prompt_embeddings=sE,dense_prompt_embeddings=dE); sv('op',op); O=run('etam_dec',[m[0],sE[0]],4)
    if MODE!='mm': sys.exit()
    up=np.stack([np.asarray(Image.fromarray(a).resize((512,512),Image.BILINEAR)) for a in O[0]]); chk('masks',up,ms[0]); print('iou',''); chk('ptr',O[3],op)
