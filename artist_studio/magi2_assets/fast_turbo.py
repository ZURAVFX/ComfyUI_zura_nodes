"""Optional fused TurboVAED normalisation, activation and temporal edge extension."""
import torch, triton
import triton.language as tl
from types import MethodType

@triton.jit
def _rmsact(X,Y,STEPS,AREA,EPS:tl.constexpr,C:tl.constexpr,PAD:tl.constexpr,MODE:tl.constexpr,B:tl.constexpr):
    rows=tl.program_id(0)*B+tl.arange(0,B)
    f=rows//AREA
    pix=rows%AREA
    src=tl.minimum(tl.maximum(f-PAD,0),STEPS-1)*AREA+pix
    ch=tl.arange(0,C)
    valid=rows<(STEPS+2*PAD)*AREA
    z=tl.load(X+src[:,None]*C+ch[None,:],valid[:,None],0.).to(tl.float32)
    var=tl.sum(z*z,axis=1)*(1.0/C)
    y=(z*tl.rsqrt(var[:,None]+EPS)).to(tl.bfloat16).to(tl.float32)
    if MODE==1:
        y=y*tl.sigmoid(y)
    elif MODE==2:
        y=tl.maximum(0.,y)
    tl.store(Y+rows[:,None]*C+ch[None,:],y,valid[:,None])

def fuse(x,conv,eps,mode=1):
    assert x.shape[0]==1 and x.is_cuda and x.dtype==torch.bfloat16
    x=x.contiguous(memory_format=torch.channels_last_3d)
    _,c,t,h,w=x.shape
    p=conv.kernel_size[0]//2
    assert c in (64,128,256,512,1024)
    dest=torch.empty((1,c,t+2*p,h,w),device=x.device,dtype=x.dtype,memory_format=torch.channels_last_3d)
    b=8192//c
    _rmsact[(triton.cdiv((t+2*p)*h*w,b),)](x,dest,t,h*w,eps,c,p,mode,b,num_warps=4)
    return conv.conv(dest)

def resnet(self,x):
    y=fuse(x,self.conv1,self.norm1.eps,2 if self.is_upsampler_modified else 1)
    y=fuse(y,self.conv2,self.norm2.eps)
    if self.norm3 is not None:
        x=fuse(x,self.conv_shortcut,self.norm3.eps,0)
    return y.add_(x)

def decode(self,hidden_states,is_first_chunk=True):
    x=self.conv_in(hidden_states)
    x=self.mid_block(x)
    for block in self.up_blocks:
        x=block(x,is_first_chunk=is_first_chunk)
    out=fuse(x,self.conv_out,1e-8)
    b,c,t,h,w=out.shape
    return out.reshape(b,c//4,2,2,t,h,w).permute(0,1,4,5,3,6,2).contiguous().view(b,c//4,t,h*2,w*2)

def enable(model,fused=True):
    d=model.decoder
    assert d.patch_size==2 and d.use_unpatchify
    for mod in d.modules():
        if isinstance(mod,torch.nn.Conv3d): mod.to(memory_format=torch.channels_last_3d)
        elif isinstance(mod,torch.nn.Conv2d):mod.to(memory_format=torch.channels_last)
        elif fused and mod.__class__.__name__=='TurboVAEDResNetBlock3d':
            assert all(n is None or n.weight is None for n in (mod.norm1,mod.norm2,mod.norm3))
            assert isinstance(mod.nonlinearity,torch.nn.SiLU)
            mod.forward=MethodType(resnet,mod)
    if fused:d.forward=MethodType(decode,d)
    return model
