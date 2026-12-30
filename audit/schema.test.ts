import {it,expect} from 'vitest';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import Database from 'better-sqlite3';
import {makeHome,startInProcess} from '../test/helpers.js';

it('D2 records actual main schema and requires seven routine cascades',async()=>{
  const home=makeHome();
  await startInProcess(home);
  const db=new Database(join(home.path,'agentd.sqlite'),{readonly:true});
  try{
    const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    const edges=db.prepare('SELECT m.name AS child,f.id,f.seq,f."from" AS field,f."table" AS parent,f."to" AS target,f.on_delete AS action FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f WHERE m.type=? ORDER BY child,f.id,f.seq').all('table');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const routine=edges.filter(e=>e.parent==='routines');
    expect(routine.map(e=>e.child)).toEqual(['routine_alerts','routine_health','routine_owners','routine_read_bindings','trigger_events','trigger_polls','trigger_seen']);
    for(const edge of routine)expect(edge).toMatchObject({field:'routine_id',target:'id',action:'CASCADE'});
    const catalog={version:db.pragma('user_version',{simple:true}),edges,schema};
    writeFileSync('audit/schema.json',JSON.stringify(catalog,null,2)+'\n');
    console.log('D2 schema objects',schema.length,'FK column pairs',edges.length,'routine cascades',routine.length);
  }finally{db.close()}
});
