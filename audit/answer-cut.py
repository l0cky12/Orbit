"""Delay just the failed writer. The original test will time out and close its pipes."""
import json
from pathlib import Path
import subprocess
import tempfile

root = Path('sidecar/tailnet').resolve()
name = 'TestFailedAnswerStopsServingWithInputOpen'
cmd = ['go','test','-count=1','-timeout=60s','-run','^'+name+'$','-v']
subprocess.run(cmd, cwd=root, check=True)
with tempfile.TemporaryDirectory() as d:
    overlay = {}
    for file in ['node.go','node_test.go']:
        source = root / file
        target = Path(d) / file
        s = source.read_text(encoding='utf8')
        if file == 'node.go':
            needle = 'n.out = nil'
            extra = '''
        if errors.Is(err, io.ErrShortWrite) {
            fmt.Println("G1 write failed")
            <-auditResume
        }'''
            assert s.count(needle) == 1
            s = s.replace(needle, needle+extra)
            s += '\nvar auditResume = make(chan struct{})\n'
        else:
            # Delay test cleanup only AFTER the fixture's own deferred pipe closes.
            # A buffered result is already observable by this point, or can be
            # obtained before the test context is canceled.
            head, tail = s.split('func '+name,1)
            needle = 'defer requests.Close()'
            observer = '''
    done := make(chan error, 1)
    defer func(){
        defer close(auditResume)
        select {
        case result := <-done:
            fmt.Printf("G1 serve returned %v\\n",result)
        case <-time.After(15*time.Second):
            fmt.Println("G1 inconclusive")
        }
    }()
    '''
            tail = tail.replace('done := make(chan error, 1)','',1)
            s = head+'func '+name+tail.replace(needle,observer+needle,1)
        target.write_text(s,encoding='utf8')
        overlay[str(source)]=str(target)
    f=Path(d)/'overlay.json'
    f.write_text(json.dumps({'Replace':overlay}),encoding='utf8')
    r=subprocess.run(cmd+['-overlay',str(f)],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    print(r.stdout)
    assert r.returncode != 0
    markers=['G1 write failed','the sidecar kept waiting for input after a failed answer','G1 serve returned <nil>']
    assert all(m in r.stdout for m in markers)
    assert [r.stdout.index(m) for m in markers] == sorted(r.stdout.index(m) for m in markers)
    print('G1 reproduced expected fixture failure and nil return')
