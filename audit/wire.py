"""Linux, including WSL. A real Unix listener answers the initial Wayland sync."""
import os, socket, struct, sys, tempfile, threading
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'sidecar'))
from computer_use.wl_wire import Connection, WaylandDisconnected

def run(eof):
    with tempfile.TemporaryDirectory() as root, socket.socket(socket.AF_UNIX) as listener:
        path=root+'/display'
        listener.bind(path)
        listener.listen()
        release=threading.Event()
        def compositor():
            with listener.accept()[0] as peer:
                peer.settimeout(5)
                packet=b''
                while len(packet)<24:
                    part=peer.recv(24-len(packet))
                    assert part
                    packet+=part
                display,registry,obj,display2,sync,callback=struct.unpack('=6I',packet)
                assert (display,registry,obj,display2,sync)==(1,(12<<16)+1,2,1,12<<16)
                peer.sendall(struct.pack('=III',callback,12<<16,1))
                release.wait(6)
        thread=threading.Thread(target=compositor)
        thread.start()
        c=Connection(path)
        try:
            if eof:
                release.set()
                thread.join()
                try: c.dispatch(1)
                except WaylandDisconnected: pass
                else: raise AssertionError('EOF absent')
            c.close()
            c.close()
            if eof:
                assert c.closed and c.sock.fileno()>=0
                os.fstat(c.sock.fileno())
                print('H9 DISPROVEN EOF -> close twice, closed flag true, socket still open. Normal close passed.')
            else: assert c.sock.fileno()==-1
        finally:
            c.sock.close()
            release.set()
            thread.join()
run(False)
run(True)
