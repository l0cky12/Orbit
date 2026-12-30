"""Minimal traces within the operation alphabets in six.md. No refined-model proof."""
from collections import deque

def explore(name, start, edges, bad, length, *, terminal=False):
    todo = deque([start])
    paths = {start: ()}
    hits = []
    count = 0
    while todo:
        state = todo.popleft()
        successors = list(edges(state))
        count += len(successors)
        if bad(state):
            hits.append(state)
            if terminal:
                assert successors and all(target == state for _, target in successors)
        for op, target in successors:
            if target not in paths:
                paths[target] = (*paths[state], op)
                todo.append(target)
    assert not bad(start) and hits
    shortest = paths[hits[0]]
    assert len(shortest) == length, shortest
    print(name, len(paths), 'states', count, 'edges', ' -> '.join(shortest))

# One live local bot. Record a completion event separately from a durable departure.
def placement(s):
    backup, frozen, remote, success = s
    if not remote:
        yield 'snapshot', (True, frozen, remote, False)
    if backup:
        yield 'restore', (backup, frozen, False, False)
    if frozen:
        yield 'retry', (backup, frozen, remote, True)
    else:
        yield 'move', (backup, True, True, True)

explore('H4', (False,)*4, placement, lambda s: s[3] and int(not s[1])+s[2] != 1, 4)

# One key, at most two high-level checkout attempts. The first local write fails.
def effects(s):
    attempts, receipt, count = s
    if attempts == 1 and receipt:
        yield 'expire', (attempts, False, count)
    if attempts < 2:
        yield ('retry' if attempts else 'accept+busy'), (attempts+1, True, count+int(not receipt))

explore('H5', (0, False, 0), effects, lambda s: s[2] > 1, 3)

# Start at the first report invocation. Restoring a cut snapshot into a new home
# leaves only the end marker. An idle observer queries the report forever.
def speech(s):
    phase, backup, words, report, failure = s
    if phase == 'writing':
        yield 'save', ('done', backup, False, True, False)
        yield 'snapshot', (phase, True, words, report, failure)
        yield 'cut', ('offline', backup, words, report, failure)
    if phase == 'offline':
        yield 'reopen', ('writing', backup, words, report, failure)
        if backup:
            yield 'restore+recover', ('idle', backup, False, False, False)
    if phase in ('done', 'idle'):
        yield 'observe', s

explore('H6', ('writing', False, True, False, False), speech,
        lambda s: s[0] == 'idle' and not any(s[2:]), 3, terminal=True)

# One chat at an equal-length fork. Units are whole turns. Include an optional
# live tail before draining every queued event, then a quiescent connection.
def projection(s):
    phase, server, view = s
    if phase == 'paused':
        yield 'resume', ('live', server, view)
        yield 'restore', ('empty', '', view)
    if phase == 'empty':
        for value in ('A','B'):
            yield 'replace '+value, ('ready', value, view)
    if phase == 'ready':
        yield 'resume', ('live', server, view)
    if phase == 'live':
        yield 'drain', ('quiet', server, view+server[len(view):])
        yield 'tail+drain', ('quiet', server+'C', view+(server+'C')[len(view):])
    if phase == 'quiet':
        yield 'heartbeat', s[0:2]+(view+server[len(view):],)

explore('H7', ('paused','A','A'), projection,
        lambda s: s[0] == 'quiet' and s[1] != s[2], 4, terminal=True)
