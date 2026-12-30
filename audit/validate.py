"""Join registry, inventory, evidence and current working files. Fail if coverage has drifted."""
import csv, hashlib, re, subprocess, sys
from collections import Counter
from pathlib import Path
out=Path(__file__).resolve().parent
registry={}
for line in (out/'registry.md').read_text(encoding='utf8').splitlines():
    if not re.match(r'^\| [A-Z]+\d+ ',line): continue
    key,status,prop,sites,evidence=[s.strip() for s in line.strip('|').split('|')]
    assert key not in registry and status in {'PROVEN','BOUNDED','TESTED','DISPROVEN','UNKNOWN'},key
    assert all([prop,sites,evidence])
    registry[key]=(status,prop,sites,evidence)
files=set(p for p in subprocess.check_output(['git','ls-files','-z']).decode().split('\0') if p and not p.startswith('audit/'))
with (out/'coverage.tsv').open(encoding='utf8',newline='') as f:
    rows=list(csv.DictReader(f,delimiter='\t'))
assert len(rows)==len(files) and set(row['path'] for row in rows)==files,'ledger file set differs'
assigned={key:[] for key in registry}
for row in rows:
    path=row['path']
    data=Path(path).read_bytes()
    digest=hashlib.sha256(data.replace(b'\r\n',b'\n') if b'\0' not in data else data).hexdigest()
    assert row['sha256']==digest,('drift',path)
    if row['candidateIDs']=='-':
        assert row['scan']=='data' or row['group'] in ('fixtures','historical'),path
    else:
        for key in row['candidateIDs'].split(): assigned[key].append(path)
assert all(assigned.values()),[k for k,v in assigned.items() if not v]
results=(out/'results.txt').read_text(encoding='utf8')
with (out/'followup.tsv').open(encoding='utf8',newline='') as f:
    follow=list(csv.DictReader(f,delimiter='\t'))
assert len(follow)==18 and {r['id'] for r in follow}=={'H'+str(i) for i in range(1,19)}
for record in follow:
    key=record['id']
    assert record['status']==registry[key][0] and record['observed'] and record['artifacts'],key
    for name in record['artifacts'].split():
        assert (out/name).is_file(),(key,name)
with (out/'final-pass.tsv').open(encoding='utf8',newline='') as f:
    final=list(csv.DictReader(f,delimiter='\t'))
expected=set('D1 D3 E3 E4 C2 C4 F1 F3 I2 I3 I4 L1 Q4 T1 T2 V3 V4 B1 S1 S2 U1 G1'.split())
assert len(final)==len(expected) and {r['id'] for r in final}==expected
assert Counter(r['prior'] for r in final)=={'TESTED':17,'BOUNDED':5}
report=(out/'final-pass.md').read_text(encoding='utf8')
for r in final:
    key=r['id']
    assert r['status']==registry[key][0] and r['observed'] and r['artifacts'],key
    assert f'## {key}\n' in report and f'final-pass.md#{key.lower()}' in registry[key][3],key
    for name in r['artifacts'].split():
        assert (out/name).is_file(),(key,name)
# The original results file predates the H rows and the final 22 rechecks.
bad={k for k,v in registry.items() if v[0]=='DISPROVEN' and not k.startswith('H') and k not in expected}
assert set(re.findall(r'^([A-Z]+\d+) \{"actual":',results,re.M))==bad
assert set(re.findall(r"witness\('(\w+)'",(out/'witnesses.mjs').read_text(encoding='utf8')))==bad
assert {k for k in re.search(r'Violated contracts: (.+)',results).group(1).split(', ')}==bad
print('Files',len(files),'invariants',len(registry),dict(sorted(Counter(r[0] for r in registry.values()).items())))
def table(filename, header, source):
    with filename.open('w',encoding='utf8',newline='') as f:
        w=csv.writer(f,delimiter='\t',lineterminator='\n')
        w.writerow(header)
        w.writerows(source)
if '--matrix' in sys.argv:
    table(out/'matrix.tsv',['id','status','predicate','transitions and dependencies','method or gap','candidate files'],
          ([k,*v,len(assigned[k])] for k,v in sorted(registry.items())))
    # Store the exact site join locally. Never promote a file-level association into a proof per line.
    mapping={r['path']:r['candidateIDs'] for r in rows}
    dest=out/'generated'
    with (dest/'sites.tsv').open(encoding='utf8',newline='') as f:
        records=csv.reader(f,delimiter='\t')
        header=next(records)
        table(dest/'site-matrix.tsv',header+['fileTopics'],(r+[mapping[r[0]]] for r in records))
    print('Matrix written. See registry.md for exact domains.')
