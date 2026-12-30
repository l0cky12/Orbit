"""Small refinement lemmas and complete finite transition closures. See followup.md."""
from collections import deque
from z3 import *

def closure(label, start, edges, check, required):
    seen, todo, count = {start}, deque([start]), 0
    while todo:
        state = todo.popleft()
        check(state)
        for nxt in edges(state):
            count += 1
            if nxt not in seen:
                seen.add(nxt)
                todo.append(nxt)
    assert required <= seen, required-seen
    print(label, len(seen), 'reachable states', count, 'edges; fixed point, witnesses reached')

# Home transfer. An in-flight upload can arrive even after cancellation, and
# either receipt can be lost. Restart loads the same departure/receipt pair.
def home(s):
    source, receipt = s
    yield s  # restart or loss
    if source == 'local':
        yield 'paused', receipt
    if source != 'local':
        for request in ('installed','cancelled'):
            yield source, receipt or request
        if receipt == 'installed':
            yield 'done',receipt
        if receipt == 'cancelled':
            yield 'back',receipt

def unique(s):
    source,receipt=s
    count=int(source in ('local','back'))+int(receipt=='installed')
    assert count<=1 and (source not in ('done','back') or count==1)

closure('H4 Home model',('local',None),home,unique,
        {('done','installed'),('back','cancelled'),('paused','installed')})

# ReportRecord. Each request that returns 'new' owns one send permission.
# Lookup completions write a number, never issue a new permission. Include
# spurious search matches and lost responses. No expiry within the epoch.
def reports(s):
    record,owner,n=s
    yield s
    if record=='empty':
        yield 'held','may_send',n
    if record!='empty':
        yield 'done',owner,n  # finish from a lookup, even a wrong match
    if owner=='may_send':
        yield record,'inflight',n
        yield record,'release',n # budget / token failure
        yield record,None,n  # abandon
    if owner=='inflight':
        yield record,'release',n # definitive refusal
        yield record,None,n      # lost, no effect
        yield record,None,n+1    # one remote commit, ack optional
    if owner=='release':
        yield 'done' if record=='done' else 'empty',None,n

def one(s):
    record,owner,n=s
    assert record!='empty' or owner is None
    assert n<=1 and (n==0 or (owner is None and record!='empty'))

closure('H16 report model',('empty',None,0),reports,one,
        {('held',None,1),('done',None,1),('held','release',0),('done','inflight',0)})

def lemma(name, domain, goal):
    solver=Solver()
    solver.set(timeout=5000)
    solver.add(domain)
    assert solver.check()==sat, name+' vacuous or unknown'
    solver.add(Not(goal))
    assert solver.check()==unsat, (name,solver.reason_unknown())
    print(name,'premise SAT, negation UNSAT')

# Arbitrary finite event vectors, arbitrary session-independent row cleaning
# represented by clean. A changed row may strip thinking from the whole read.
S=SeqSort(IntSort())
p,s,cp,cs=Consts('p s cp cs',S)
strip=Function('strip',S,S)
base=Concat(p,s)
clean=Concat(cp,cs)
full=If(clean==base,base,strip(clean))
hit,version= Bools('hit version')
use=And(hit,version,cs==s)
returned=If(use,Concat(p,cs),full)
lemma('H14 clean suffix fast path',And(Length(p)>0,Length(s)>0,hit,version,cp==p,cs==s),returned==full)
lemma('H14 masked suffix / miss',And(Not(use),Length(s)>0,cs!=s),returned==full)
lemma('H14 all branches',Implies(And(hit,version),cp==p),returned==full)

# All externally idle transitions of the specific accepted, non-remote task.
# Does a fair suffix force an end? The periodic tick is enabled forever.
open_turn,running,approval,pending,remote,aborted=Bools('open running approval pending remote aborted')
tick,duplicate,read_only= Bools('tick duplicate read_only')
post_started=And(duplicate,Not(open_turn)) # same ID, over-approximate if no open turn
kick=Or(post_started,aborted,And(pending,Not(open_turn)),remote,approval)
stranded=And(open_turn,Not(running),Not(approval),Not(pending),Not(remote),Not(aborted))
lemma('H1 H2 H18 no kick on idle suffix',And(stranded,Or(tick,duplicate,read_only)),Not(kick))
