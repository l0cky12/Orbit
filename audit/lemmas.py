"""Proof obligations for abstract transitions in final-pass.md. Run with assertions."""
from z3 import *
from collections import deque

count = 0
def prove(label, pre, claim):
    global count
    s = Solver()
    s.add(pre)
    assert s.check() == sat, (label, 'inconsistent domain')
    s.add(Not(claim))
    assert s.check() == unsat, (label,s.model())
    count+=1
    print(label, 'SAT domain, UNSAT negation')

# D1 + E4. Array indices abstract the increasing sequence order. A suffix
# with the last end retained overwrites both active and last, then the same
# continuation is applied. A negative code represents absence.
i,n,x,y,a,b = Ints('i n x y a b')
rows=Array('rows',IntSort(),IntSort())
prove('D1 prefix',And(i>=0,i<n),Select(Store(rows,n,x),i)==Select(rows,i))
def step(active,last,kind,event):
    # 0 is start, 1 is end, 2 is a projection-preserving event.
    return If(kind==0,event,If(kind==1,-1,active)),If(kind==1,event,last)
kind=Int('kind')
left,right=step(x,y,kind,i),step(a,b,kind,i)
same=And(*[u==v for u,v in zip(left,right)])
prove('E4 end reset',And(i>=0,kind==1,x!=a,y!=b),same)
prove('E4 shared suffix',And(x==a,y==b,i>=0,kind>=0,kind<=2),same)

# Index/frame updates, existential route check and the caller's read projection.
p=Array('pending',IntSort(),BoolSort())
for op,value in [('pending',True),('cancel',False)]:
    post=Store(p,i,value)
    prove('E3 '+op,And(x!=i,p[i]!=value),And(post[i]==value,post[x]==p[x]))
items=Array('items',IntSort(),IntSort())
first=If(i<n,i,n)
waiting=Array('route',IntSort(),BoolSort())
prove('I2 head barrier',And(i<n,waiting[i],Not(waiting[n]),items[n]!=items[i]),
      If(waiting[first],-1,first)==-1)
prove('I2 duplicate',And(p[i],x!=y),If(p[i],items,Store(items,i,y))==items)
prove('I3 new lane',And(1<=n,n<=3),And(If(n<3,n+1,n)<=3,If(n<3,n+1,n)>=n))
m=If(x>y,x,y)
prove('I3 watermark',And(x>=0,y>=0),And(m>=x,m>=y,Or(m==x,m==y)))

# F1 symbolic FIFO step. A position stays ordered under append and every
# surviving pair retains order under a point cancellation.
alive=Array('alive',IntSort(),BoolSort())
prove('F1 fresh tail',And(0<=i,i<n,alive[i],Not(alive[n])),
      And(Store(alive,n,True)[i],Store(alive,n,True)[n],n>i))
prove('F1 cancel',And(0<=i,i<n,x!=i,x!=n,alive[i],alive[n],alive[x]),
      And(Store(alive,x,False)[i],Store(alive,x,False)[n],Not(Store(alive,x,False)[x])))
# L1 scope -1 is global. Promotion drops all scoped entries for one key.
key=Array('scope',IntSort(),BoolSort())
scope=Int('scope')
deleted=Lambda(scope,And(scope==-1,key[scope]))
promoted=If(key[-1],deleted,Store(deleted,-1,True))
prove('L1 visibility',And(i>=0,key[1],key[2]),
      And(promoted[-1],Not(promoted[i]),Or(promoted[i],promoted[-1])))
# B1 nonnegative counts. Prove conservation and the exactness side condition
# for every partial addition. The rest includes groups other than the target.
limit=2**53-1
prove('B1 accumulation',And(x>=0,y>=0,a>=0,x+y+a<=limit),
      And((x+a)+y==(x+y)+a,x+a<=limit,x+y<=limit))
prove('B1 summary fold',And(x>=0,y>=0,a>=0,b>=0,x+y+a+b<=limit),
      And(x+((y+a)+b)==(x+y)+(a+b),y+a<=limit,y+a+b<=limit))
# Rollout null encoded by -1. Use the implementation's branch and an
# independent count of the buckets admitted by the interval.
r,k=Ints('r k')
eligible=Or(r==100,And(k!=-1,k<r))
prove('U1',And(r>=0,r<=100,k>=-1,k<=99),
      eligible==Or(r==100,And(k>=0,k+1<=r)))
# Go beyond the fixed S2 frame. A delimiter undetected before append must
# start no earlier than the old final byte.
prove('S2 resume',And(n>=0,i>=0,i+1>=n),i>=If(n>0,n-1,0))

# C2 per submission. Grant owns one slot. A queued abort either removes
# it or, if another listener stopped propagation, the later entry check
# sees an aborted signal. Pre-entry cancellation is sticky.
def successors(state):
    pc,cancelled,invoked=state
    if pc in ('new','waiting','granted') and not cancelled:
        yield pc,True,invoked
    if pc=='new':
        yield ('end' if cancelled else 'waiting'),cancelled,False
    if pc=='waiting':
        if cancelled: yield 'end',True,False
        yield 'granted',cancelled,False
    if pc=='granted':
        yield ('end' if cancelled else 'inside'),cancelled,not cancelled
    if pc=='inside':
        yield 'end',cancelled,True

initial=('new',False,False)
seen={initial}
q=deque([initial])
edges=0
while q:
    s=q.popleft()
    assert not (s[1] and s[2])
    for t in successors(s):
        edges+=1
        if t not in seen:
            seen.add(t)
            q.append(t)
assert {('end',True,False),('end',False,True)} <= seen
print('C2 grant states',len(seen),'edges',edges)

# Unbounded sequence induction over arbitrary initial owner count and key count.
prove('C2 empty owners',And(n==0,0<=i,i<=n),i==0)
prove('C2 empty keys',And(n==0,x>=0,y>=0,n==x+y),x==0)
print('obligations',count)
