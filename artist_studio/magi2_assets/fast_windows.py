"""Lean full-neighbourhood attention for the MAGI-2 local refiner. Only the optional 1080p fast path uses it."""
import torch
import triton
import triton.language as tl

@triton.jit
def _near_attend(q,k,v,indices,out,rows:tl.constexpr,nkeys, M:tl.constexpr,N:tl.constexpr):
    # Four successive query heads share one K/V head. A program attends
    # to one block's actual neighbours and text, without expanding K or V.
    bid=tl.program_id(1)
    head=tl.program_id(2)
    offsets=tl.program_id(0)*M+tl.arange(0,M)
    dims=tl.arange(0,128)
    q_index=((bid*rows+offsets//4)*32+head*4+offsets%4)*128
    Q=tl.load(q+q_index[:,None]+dims[None,:],mask=offsets[:,None]<rows*4,other=0.)
    max_score=tl.full([M],-float('inf'),tl.float32)
    total=tl.full([M],0.,tl.float32)
    weighted=tl.full([M,128],0.,tl.float32)
    for j in range(0,nkeys,N):
        cols=j+tl.arange(0,N)
        slots=tl.load(indices+bid*nkeys+cols,cols<nkeys,other=0).to(tl.int32)
        off=(slots*8+head)*128
        K=tl.load(k+off[:,None]+dims[None,:])
        scores=tl.dot(Q,tl.trans(K)) * 0.12751743082459868
        scores=tl.where(cols[None,:]<nkeys,scores,-float('inf'))
        new_max=tl.maximum(max_score,tl.max(scores,1))
        alpha=tl.exp2(max_score-new_max)
        p=tl.exp2(scores-new_max[:,None])
        total=total*alpha+tl.sum(p,1)
        V=tl.load(v+off[:,None]+dims[None,:])
        weighted=tl.dot(p.to(tl.bfloat16),V,weighted*alpha[:,None])
        max_score=new_max
    tl.store(out+q_index[:,None]+dims[None,:],weighted/total[:,None],mask=offsets[:,None]<rows*4)

def attend(q,k,v,indices,m=128,n=64,warps=4,stages=2):
    batch=indices.shape[0]
    rows=q.shape[0]//batch
    assert q.shape==(batch*rows,32,128) and k.shape==v.shape and k.shape[1:]==(8,128)
    assert q.dtype==k.dtype==v.dtype==torch.bfloat16 and k.is_contiguous() and v.is_contiguous()
    q=q.contiguous()
    out=torch.empty_like(q)
    _near_attend[(triton.cdiv(4*rows,m),batch,8)](q,k,v,indices.contiguous(),out,rows,indices.shape[1],M=m,N=n,num_warps=warps,num_stages=stages)
    return out

@triton.jit
def _swiglu(z,out,cols:tl.constexpr,block:tl.constexpr):
    i=tl.program_id(0)*block+tl.arange(0,block)
    gate=tl.minimum(tl.load(z+2*i).to(tl.float32),7.0)
    line=tl.maximum(-7.,tl.minimum(tl.load(z+2*i+1).to(tl.float32),7.0))
    tl.store(out+i,gate*tl.sigmoid(1.702*gate)*(line+1.))

def activate(z):
    out=z.new_empty(z.shape[0],z.shape[1]//2)
    assert z.is_contiguous() and out.numel()%1024==0
    _swiglu[(out.numel()//1024,)](z,out,out.shape[1],1024)
    return out
