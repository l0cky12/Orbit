"""Rebuild the per-file ledger and (optionally) the site index from tracked working files."""
import csv, hashlib, re, subprocess
from collections import Counter
from pathlib import Path
from tree_sitter import Language, Parser
import tree_sitter_typescript as ts, tree_sitter_javascript as js
import tree_sitter_python as py, tree_sitter_rust as rs, tree_sitter_go as go
out=Path(__file__).parent
parsers={k:Parser(Language(f())) for k,f in dict(ts=ts.language_typescript,tsx=ts.language_tsx,
    js=js.language,py=py.language,rs=rs.language,go=go.language).items()}
files=sorted(p for p in subprocess.check_output(['git','ls-files','-z']).decode().split('\0') if p and not p.startswith('audit/'))
# Routing only. An association is not a claim that a proof covers a whole module.
groups=[
 ('fixtures',r'(^|/)(tests?|e2e|__tests__)/|[._](test|spec)\.|_test\.go$'),
 ('historical',r'^(prototypes?|replica)/'),
 ('delivery',r'^(\.github|scripts|tools|packaging)/|/(build|vite\.config|vitest\.config)\.'),
 ('platform',r'^src-tauri/'), ('mobile',r'^apps/'), ('desktop',r'^app/'),
 ('control',r'^packages/'), ('worker',r'^infra/'), ('sidecar',r'^sidecar/'), ('image',r'^docker/'),
 ('runtime',r'^src/'), ('support',r'')]
tags=[
 ('D2 D3',r'^src/(db\.|daemon\.|triggers/tables\.|routines/(health|routines|suggestion-tables)\.)'),
 ('L1',r'^src/(facts|memory)\.'),('C4',r'^src/abort\.'),('A2',r'^src/(attachments|workspace|windows-storage)\.|sidecar/tailnet/cmd/orbit-storage/'),
 ('I1 I2 I3 I4',r'^src/multi-agent/|^test/multi-agent-crash'),('P2',r'^src/pages/(store|tools)\.'),
 ('I4',r'^src/(engine|fake|events)\.'),('F3',r'^src/home/move\.'),
 ('E4',r'^src/(session|engine)\.'),('V3',r'^src/chat-tables\.'),
 ('V4',r'^app/src/components/dialogs/voice-dictionary\.|^src/(facts|http)\.'),
 ('R4',r'/reminders[./]'),('Q3 Q4',r'cloud-control-plane/src/(store|boxes|billing)'),
 ('S2',r'src-tauri/src/sse\.rs|^src/http\.'),
 ('E1 E2 E3 E4 D1',r'^src/(db|events|chat-tables|chat-tasks|search|home/snapshot)'),
 ('E5 E6',r'^src/(session|engine|run|events)\.'),('C1 C2 C3',r'^src/(task-capacity|engine|config)\.'),
 ('F1 F2 F3',r'chat-follow|src-tauri/src/agentd\.rs'),('N1 N2',r'/notifications/|src/(events|engine)\.'),
 ('R1 R2 R3',r'/routines[./]|^src/cron\.'),('T1 T2',r'^src/(triggers|routines)/'),
 ('V1 V2 V3',r'/voice-calls/|^src/(engine|events)\.'),('V4',r'/voice/dictionary\.'),
 ('M1 M2 M3',r'^src/meet/'),('A1',r'app/src/(core/attachments|components/chat/attachments)'),
 ('W1',r'wl_wire'),('S1',r'/sse\.|^src/http\.'),('B1',r'/usage\.'),
 ('U1',r'update-worker/'),('P1',r'^src/pages/'),('Q1 Q2',r'cloud-control-plane/src/(queue|service)'),
 ('X1',r'^src/(output|session)\.'),('G1',r'sidecar/tailnet/')]
patterns={
 'H12':r'^src/chat-follow|^src-tauri/src/agentd\.rs',
 'H13':r'^src/(db|search|chat-tables|routines/suggestion-tables|skills/skill-access)',
 'H14':r'^src/(events|engine|session|secrets|db|voice-calls/words)\.',
 'H15':r'^src/triggers/', 'H16':r'^infra/report-worker/src/',
 'H17':r'^app/src/(core/attachments|components/chat/attachments|ui/actions|native/core)',
 'H18':r'^app/src/ui/actions|^src/(chat-tasks|voice-calls|engine|events|daemon|db\.)|^apps/mobile/src/voice/|^src-tauri/src/voice',
 'H1':r'^src/(engine|events|daemon|db\.|chat-tasks|session|run|provider|.*-cli|anthropic|gemini|openai|speech|process|abort|quick-edit|selection|fake|tools)',
 'H2':r'^src/(engine|daemon|events|db\.|multi-agent|chat-|cards|pending-|decision-|approvals-)',
 'H3':r'^src/(home/snapshot|cli-backup|db\.|memory|facts|app-settings|skills|vault|keychain|secrets|attachments|library|workspace|db-backup|windows-storage)',
 'H4':r'^src/(cli-backup|daemon\.|boxes|cloud|home|sandbox|browser|computer-use|point-and-chat)|^docker/',
 'H5':r'^src/(cli-backup|cards/draft-send|mcp|google|connectors|reminders|web-search|weather|link-preview|api-)|^packages/cloud-control-plane/src/(billing|store|queue)\.',
 'H6':r'^src/(cli-backup|events|db\.|chat-tables|live-call|voice|meet|notifications|pages|triggers|routines)',
 'H7':r'^(app/|apps/|src-tauri/|src/(cli-backup|http|events)\.)', 'H8':r'^(infra/|packages/)', 'H9':r'^sidecar/',
 'H10':r'^src/', 'H11':r'^(package\.json|scripts/|tools/|packaging/|\.github/|docker/|src-tauri/build|src/(daemon\.|mcp/(connectors|presets|tailnet)))'}
sql=re.compile(r'\b(insert(?:\s+or\s+\w+)?\s+into|update|delete\s+from|alter\s+table|create\s+(?:unique\s+)?(?:table|trigger|index)|drop\s+(?:table|trigger|index))\s+(?:if\s+(?:not\s+)?exists\s+)?([\w.]+)',re.I)
roles=Counter()
stats=Counter()
mut={'assignment','assignment_expression','augmented_assignment','augmented_assignment_expression','update_expression','assignment_statement','inc_statement','dec_statement','compound_assignment_expr','short_var_declaration','delete_statement','send_statement','receive_statement','let_declaration','variable_declarator','field_definition','public_field_definition','var_spec','for_in_statement','range_clause'}
calls={'call_expression','call','method_call_expression','new_expression','macro_invocation'}
yields={'await_expression','await','yield_expression','yield','go_statement','defer_statement','select_statement','for_await_statement'}
def clean(node):
    return re.sub(r'\s+',' ',node.text[:128].decode(errors='replace'))[:96] if node else '?'
def table(path,header):
    stream=path.open('w',newline='',encoding='utf8')
    writer=csv.writer(stream,delimiter='\t',lineterminator='\n')
    writer.writerow(header.split())
    return stream,writer
m,matrix=table(out/'coverage.tsv','path group lines scan parserErrors writes calls suspension sql candidateIDs sha256')
dest=out/'generated'
dest.mkdir(exist_ok=True)
s,sites=table(dest/'sites.tsv','path line column kind target enclosing')
d,deps=table(dest/'dependencies.tsv','path line importOrTable')
for path in files:
    b=Path(path).read_bytes()
    src=b.decode(errors='replace')
    group=next(g for g,r in groups if re.search(r,path))
    roles[group]+=1
    ext=path.split('.')[-1]
    lang={'mjs':'js','cjs':'js','mts':'ts','jsx':'js'}.get(ext,ext)
    counts=Counter()
    ids=[] if group in ('fixtures','historical') else [x for x,r in tags if re.search(r,path)]
    def add(line,col,kind,target,scope):
        counts[kind]+=1
        sites.writerow([path,line,col,kind,target,scope])
    if lang in parsers:
        scan=lang
        root=parsers[lang].parse(b).root_node
        stack=[(root,'module')]
        while stack:
            n,scope=stack.pop()
            t=n.type
            if n.is_error or n.is_missing: counts['error']+=1
            if t in {'function_definition','function_declaration','method_definition','function_item','method_declaration','class_declaration','class_definition','function_expression','arrow_function'}:
                scope=clean(n.child_by_field_name('name')) if n.child_by_field_name('name') else scope+'@'+str(n.start_point.row+1)
            line,col=n.start_point
            if t in mut or (t=='unary_expression' and n.text.startswith(b'delete ')):
                add(line+1,col+1,'write',clean(n.child_by_field_name('left') or n.child_by_field_name('name') or n),scope)
            if t in calls: add(line+1,col+1,'call',clean(n.child_by_field_name('function') or n.child_by_field_name('macro') or n),scope)
            if t in yields: add(line+1,col+1,'suspend',t,scope)
            if t in {'import_statement','import_from_statement','use_declaration','import_spec','export_statement'}:
                ref=n.child_by_field_name('source')
                if ref or t!='export_statement': deps.writerow([path,line+1,clean(ref or n)])
            stack.extend((c,scope) for c in reversed(n.children))
        if counts['error']:
            for num,row in enumerate(src.splitlines(),1):
                if row.strip(): add(num,1,'line',row.strip()[:96],'parser-fallback')
        for match in sql.finditer(src):
            line=src.count('\n',0,match.start())+1
            add(line,match.start()-src.rfind('\n',0,match.start()),'sql',match.group(2),match.group(1).lower().replace('\n',' '))
            deps.writerow([path,line,'SQL '+match.group(2)])
    elif ext in {'sh','ps1','swift','cc','c','yml','yaml','html','vue','bat','cmd','sql','toml','service','desktop','podspec'} or b.startswith(b'#!') or path.endswith(('PKGBUILD','Dockerfile','/session','/start','package.json','tint2rc','tauri.conf.json','tauri.windows.conf.json')):
        scan='lines'
        for num,row in enumerate(src.splitlines(),1):
            if row.strip(): add(num,1,'line',row.strip()[:96],'unparsed')
    else: scan='data'
    if scan!='data' and group not in ('fixtures','historical'):
        ids.extend(x for x,r in patterns.items() if re.search(r,path))
        if not ids: ids.append('H11')
    if path=='test/multi-agent-crash.test.ts': ids.append('I4')
    if path=='test/crashing-daemon.mjs': ids.append('I4')
    if path=='sidecar/tailnet/node_test.go': ids.append('G1')
    if path in ('README.md','docker/orbit-box-debian13/Dockerfile.dockerignore'): ids.append('H11')
    stats.update(counts)
    stats[scan+'Files']+=1
    matrix.writerow([path,group,b.count(b'\n')+int(bool(b) and not b.endswith(b'\n')) if b'\0' not in b else '-',scan,*[counts[k] for k in ('error','write','call','suspend','sql')],' '.join(ids) or '-',hashlib.sha256(b.replace(b'\r\n',b'\n') if b'\0' not in b else b).hexdigest()])
for stream in (s,d,m): stream.close()
print('inventory',len(files),dict(sorted(roles.items())),dict(sorted(stats.items())))
