"""Compile the checked-in Rust SSE parser and tests without the GUI/network dependencies."""
import os,subprocess,tempfile,time
from pathlib import Path
s=Path('src-tauri/src/sse.rs').read_text(encoding='utf8')
assert s.count('#[derive(Default)]')==1
s=s[s.index('#[derive(Default)]'):]
assert 'struct Parser' in s and 'fn feed' in s and 'fn data_of' in s
test=r'''
#[test]
fn all_boundaries() {
    let frame="data:é\n\n: p\n\n".as_bytes();
    let mut count=0;
    for mask in 0..(1<<(frame.len()-1)) {
        let mut parser=Parser::default();
        let mut from=0;
        let mut got=Vec::new();
        for i in 1..=frame.len() {
            if i==frame.len() || (mask & (1<<(i-1)))!=0 {
                got.extend(parser.feed(&frame[from..i]));
                from=i;
            }
        }
        assert_eq!(got,["é"]);
        assert!(parser.pending.is_empty());
        count+=1;
    }
    assert_eq!(count,8192);
}
'''
with tempfile.TemporaryDirectory() as d:
    rs=Path(d)/'parser.rs'
    binary=Path(d)/('parser.exe' if os.name=='nt' else 'parser')
    rs.write_text(s+test,encoding='utf8')
    subprocess.run(['rustc','--edition=2024','--test',rs,'-o',binary],check=True,cwd=d)
    subprocess.run([binary,'--test-threads=1'],check=True,cwd=d)
    for attempt in range(50):
        try:
            binary.unlink()
            break
        except PermissionError:
            time.sleep(.1)
print('S2 8192 byte partitions OK')
