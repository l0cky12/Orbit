"""SMT checks with satisfiability controls, explicit exploration and deliberate mutants."""
from time import perf_counter
from statistics import median
from collections import deque
import z3 as z
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from sidecar.computer_use.wl_wire import _pad

def verify(name,pre,post,expected=z.unsat):
    s=z.Solver()
    s.set(timeout=10000)
    s.add(pre)
    assert s.check()==z.sat, ('inconsistent premise',name)
    s.add(z.Not(post))
    result=s.check()
    assert result==expected,(name,result,s.reason_unknown())
    print(name,'premise SAT, violation',result)

# x is the selected key, y is the sum over all other keys.
n,x,y,L,K=z.Ints('n x y L K')
def inv(n,x,y):
    return z.And(n==x+y,x>=0,y>=0,n<=L,x<=K,L>0,K>0)
def obligations(mutant):
    I=inv(n,x,y)
    return [
        (z.And(L>0,K>0),inv(0,0,0)),
        (z.And(I,n<=L if mutant=='global' else n<L,x<=K if mutant=='key' else x<K),inv(n+1,x+1,y)),
        (z.And(I,x>0),inv(n-1,x if mutant=='leak' else x-1,y)),
        (I,inv(n,x,y))]
def symbolic(mutant):
    for a,b in obligations(mutant):
        s=z.Solver()
        s.add(a)
        assert s.check()==z.sat
        s.add(z.Not(b))
        result=s.check()
        assert result in (z.sat,z.unsat)
        if result==z.sat:return 'found'
    return 'closed'

# All reachable count vectors under arbitrary arrivals, completions and stutter.
def explicit(mutant,L=4,K=2,keys=4):
    first=(0,(0,)*keys)
    seen={first}
    todo=deque([(first,0)])
    edges=0
    while todo:
        (n,v),depth=todo.popleft()
        moves=[(n,v)]
        for i,x in enumerate(v):
            if n<L+int(mutant=='global') and x<K+int(mutant=='key'):
                moves.append((n+1,v[:i]+(x+1,)+v[i+1:]))
            if x>0:moves.append((n-1,v[:i]+(x-int(mutant!='leak'),)+v[i+1:]))
        for state in moves:
            edges+=1
            m,w=state
            if m!=sum(w) or m>L or max(w)>K or min(w)<0:
                return ('found',len(seen),edges,depth+1)
            if state not in seen:
                seen.add(state)
                todo.append((state,depth+1))
    return ('closed',len(seen),edges,None)
for mutant in ('none','global','key','leak'):
    timings=[[],[]]
    for i in range(5):
        for index in (i%2,1-i%2):
            start=perf_counter()
            if index: verdict=symbolic(mutant)
            else: details=explicit(mutant);verdict=details[0]
            timings[index].append((perf_counter()-start)*1000)
            assert verdict==('closed' if mutant=='none' else 'found')
    print('C1',mutant,'BFS verdict/states/edges/depth',details,'median ms BFS/SMT',*[round(median(a),3) for a in timings])

# Euclidean decomposition rather than nonlinear div. E = 1000*seconds.
p,t,E,q,r=z.Ints('p t E q r')
due=p+q*E
slot=z.And(p>=0,t>=p,t<=4102444800000,E>=60000,E<=31536000000,q>=0,r>=0,r<E,t-p==q*E+r)
verify('R2 integer slot',slot,z.And(due<=t,due+E>t,due+E<2**53))
verify('R1 stale preview',z.And(slot,r>0),t+E==due+E,z.sat)
# Find the least stale millisecond at the minimum interval that changes the displayed minute.
for lag in [0,1]:
    a=z.And(p>=60000,p<120000,t==p+lag,E==60000)
    verify('R1 lag '+str(lag),a,(t+E)/60000==(p+E)/60000,z.sat if lag else z.unsat)
# Rendered UTF-8 lengths. B is 4000. The second line is the newest.
a,b=z.Ints('older newer')
for total in [3998,3999]:
    verify('V2 two lines sum <= '+str(total),z.And(a>=7,b>=6,a+b<=total),
           z.Implies(a+b+2>4000,b+1+23<=4000),z.sat if total==3999 else z.unsat)
verify('V1 exact fit',z.And(a>=7,a<=4000),a+1<=4000,z.sat)
w=z.Int('wire_bytes')
verify('W1 pad',w>=0,z.And((w+(4-w%4)%4)%4==0,(4-w%4)%4>=0,(4-w%4)%4<4))
assert all(_pad(i)==(-i)%4 for i in range(65536))
print('W1 implementation 65536 lengths OK')
# Same key promises only. Old cleanup is allowed to remove its own tail.
tail,old=z.Ints('tail old')
verify('Q1 newer tail preserved',z.And(old>=1,tail>old),z.If(old==tail,0,tail)==tail)
# Follow-up retirement. pending counts one owner/session. r=0 open,1 reversible,2 final.
m,status=z.Ints('pending retirement')
def good(m,status):
    return z.And(m>=0,status>=0,status<=2,z.Or(m==0,status==0))
verify('F2 base',z.BoolVal(True),good(0,0))
for label,guard,after in [
    ('insert',status==0,(m+1,status)),('consume',m>0,(m-1,status)),
    ('retire',m==0,(m,z.If(status==0,1,status))),('final',m==0,(m,2)),
    ('restore',status==1,(m,0)),('unchanged',True,(m,status))]:
    verify('F2 '+label,z.And(good(m,status),guard),z.And(good(*after),z.Implies(status==2,after[1]==2)))
