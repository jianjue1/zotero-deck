import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Store } from '../server/store.ts';
import { seed } from '../server/demo.ts';
import { objectId, previewQuote, hash, readNote } from '../server/model.ts';
import { searchPage } from '../server/search.ts';
import { exportSnapshot } from '../server/export.ts';
import { saveAsset } from '../server/assets.ts';

function fixture(t: any) {
  const dir=mkdtempSync(join(tmpdir(),'desk-test-'));
  const db=new Store(join(dir,'library.sqlite'));
  seed(db,dir);
  t.after(()=>{db.db.close();rmSync(dir,{recursive:true,force:true});});
  return {db,dir};
}
const id = (key:string,library='personal') => objectId('demo',library,key);
const batch = (db:Store,changes:any[],library='personal') => {
  const current=db.get("SELECT ack,epoch FROM libraries WHERE source='demo' AND library=?",library);
  return db.applyBatch({protocol:1,source:'demo',library,epoch:current.epoch,from:current.ack+1,to:current.ack+changes.length,changes});
};
const upsert=(db:Store,key:string,overrides:any={},library='personal')=>{
  const {data,kind,parent}=db.row(id(key,library));
  return {op:'upsert',key,kind,parent:parent?db.row(parent).key:null,data:{...data,...overrides}};
};

test('T01–02 文献稳定 ID、作者、分类递归和独立附件重新归属',t=>{
  const {db}=fixture(t);
  assert.equal(db.listItems({}).total,10);
  const rows=db.listItems({limit:2});
  assert.equal(rows.items.length,2);
  assert.notEqual(db.listItems({limit:2,cursor:rows.nextCursor}).items[0].id,rows.items[0].id);
  assert.equal(db.card(id('PAPER001')).creators[0].firstName,'林');
  assert.notEqual(id('PAPER001'),id('PAPER001','group-7'));
  assert.equal(db.listItems({collectionId:id('METH0001')}).total,3);
  assert.equal(db.listItems({collectionId:id('METH0001'),recursive:true}).total,4);
  assert.ok(db.collections().items.some(collection=>collection.id===id('EMP00001')));
  assert.equal(db.listItems({view:'unfiled'}).total,1);
  const standalone=id('PDF00005');
  db.patchLocal(standalone,{expectedRevision:0,role:'supplement'});
  batch(db,[{...upsert(db,'PDF00005'),parent:'PAPER001'},{op:'upsert',kind:'annotation',key:'ORPHAN-ANNOTATION',parent:'PDF00005',data:{quote:'reparented'}}]);
  const attached=db.card(id('PAPER001')).attachments.find(value=>value.id===standalone);
  assert.equal(attached.role,'supplement'); assert.equal(attached.annotations[0].quote,'reparented');
  batch(db,[{op:'trash',key:'METH0001',kind:'collection'}]);
  assert.equal(db.collectionInfo(id('METH0002')),null);
  assert.equal(db.card(id('PAPER001')).local.rating,3);
  batch(db,[{op:'restore',key:'METH0001',kind:'collection'}]);
  assert.equal(db.collectionInfo(id('METH0002')).path,'研究方法 / 证据综合');
});

test('T03 本地编辑校验、并发版本、图文顺序和字段改名',t=>{
  const {db,dir}=fixture(t);
  const paper=id('PAPER001');
  const field=db.defs('field')[0].id;
  const image=db.get('SELECT id FROM assets').id;
  const buffer=readFileSync(join(dir,'assets',image));
  const second=Buffer.from([...buffer,0]);
  const next=saveAsset(db,dir,second,'figure2.png').assetId;
  assert.notEqual(image,next);
  let local=db.local(paper);
  const rich=[{type:'text',text:'新研究设计'},{type:'image',assetId:image,caption:'第一图'},{type:'text',text:'观察值'},{type:'image',assetId:next,caption:'第二图'}];
  for (let rating=0;rating<=3;rating++) local=db.patchLocal(paper,{expectedRevision:local.revision,rating,fields:{[field]:rich}}).local;
  assert.throws(()=>db.patchLocal(paper,{expectedRevision:0,rating:2}),{status:409});
  assert.throws(()=>db.patchLocal(paper,{expectedRevision:local.revision,rating:4}),{status:422});
  assert.throws(()=>db.patchLocal(paper,{expectedRevision:local.revision,title:'invalid'}),{status:422});
  db.def('field',field,{name:'改名后的字段'});
  batch(db,[upsert(db,'PAPER001',{title:'更改源标题'})]);
  const reopened=new Store(join(dir,'library.sqlite'));
  try {
    assert.deepEqual(reopened.local(paper).fields[field],rich);
    assert.equal(reopened.local(paper).rating,3);
    assert.equal(searchPage(reopened,{pattern:'第二图 改名后的字段'}).items[0].id,paper);
  } finally { reopened.db.close(); }
});

test('T04 注释省略、全文、页码及附件身份',t=>{
  const {db}=fixture(t);
  assert.equal(previewQuote('a\u0301'.repeat(100)),'a\u0301'.repeat(100));
  assert.equal(previewQuote('a\u0301'.repeat(101)),'a\u0301'.repeat(99)+'…');
  const annex=db.card(id('PAPER001')).attachments.find(att=>att.id===id('PDF00002'));
  assert.match(annex.annotations[0].quote,/TERMINUS-ZOTERO\.$/);
  assert.equal(annex.annotations[1].summary,'没有批注时显示引文首行');
  assert.match(annex.annotations[2].summary,/图像批注/);
  batch(db,[upsert(db,'PDF00002',{available:true})]);
  assert.equal(db.openSource({id:annex.id,annotationId:annex.annotations[0].id}).url,'zotero://open-pdf/library/items/PDF00002?annotation=ANN00002&page=3');
  assert.throws(()=>db.openSource({id:id('PDF00001'),annotationId:annex.annotations[0].id}),{status:422});
});

test('T05 独立笔记引用、图片、标签与人工分类共存、HTML 允许列表',t=>{
  const {db}=fixture(t);
  const note=id('NOTE0003');
  assert.equal(db.note(note).relatedPapers.length,2);
  assert.ok(db.card(id('PAPER001')).notes.some(value=>value.id===note));
  assert.ok(db.card(id('PAPER002')).notes.some(value=>value.id===note));
  assert.ok(db.note(id('NOTE0002')).resources[0].assetId);
  const method=db.defs('category').find(cat=>cat.name==='方法笔记').id;
  const child=id('NOTE0001');
  db.setCategories(child,{expectedRevision:0,categoryIds:[method]});
  assert.deepEqual(db.categories(child).map(cat=>cat.origin),['manual','rule']);
  batch(db,[upsert(db,'NOTE0001',{tags:[]})]);
  assert.equal(db.categories(child)[0].origin,'manual');
  assert.equal(db.listNotes({categoryId:method,paperId:id('PAPER001')}).items.length,2);
  const parsed=readNote('<h2>原笔记</h2><p onclick="bad()">内容 <img src="https://example.invalid/image"><a href="javascript:bad()">链接</a><script>隐藏</script></p>','personal');
  assert.match(parsed.html,/原笔记/);
  assert.doesNotMatch(parsed.html,/bad\(|隐藏|example\.invalid/);
  assert.equal(db.note(child).links[0].line,0);
});

test('笔记卡片的正文预览从标题后的非空行开始',t=>{
  const {db}=fixture(t);
  const longFirstLine = '标题'.repeat(70);
  batch(db,[
    upsert(db,'NOTE0001',{title:'重要性评级： ★★★★☆',html:'<p>重要性评级：&nbsp; ★★★★☆</p><p><br></p><p>实验结论<br>第三行</p>'}),
    upsert(db,'NOTE0002',{title:'方法摘要 样本来源 第三行',html:'<p>方法摘要<br><br>样本来源<br>第三行</p>'}),
    upsert(db,'NOTE0003',{title:longFirstLine.slice(0,120),html:`<h2>${longFirstLine}</h2><p>引文分析 <a href="zotero://select/library/items/PAPER001">原文</a></p>`}),
    upsert(db,'NOTE0004',{title:'只有标题',html:'<p>只有标题</p>'}),
  ]);
  const notes = db.listNotes({}).items;
  const excerpt = (key: string) => notes.find(note => note.id === id(key))?.excerpt;
  assert.equal(excerpt('NOTE0001'),'实验结论');
  assert.equal(excerpt('NOTE0002'),'样本来源');
  assert.equal(notes.find(note => note.id === id('NOTE0002'))?.title,'方法摘要');
  assert.equal(excerpt('NOTE0003'),'引文分析 原文');
  assert.equal(excerpt('NOTE0004'),'');

  const paperNotes = db.card(id('PAPER001')).notes;
  assert.equal(paperNotes.find(note => note.id === id('NOTE0001'))?.excerpt,'实验结论');
  assert.equal(paperNotes.find(note => note.id === id('NOTE0003'))?.excerpt,'引文分析 原文');
  assert.equal(db.note(id('NOTE0001')).excerpt,'实验结论');
  assert.match(db.note(id('NOTE0001')).html,/重要性评级/);

  batch(db,[upsert(db,'NOTE0004',{title:'另设的标题',html:'<p>第一行正文<br>后续内容</p>'})]);
  assert.equal(db.note(id('NOTE0004')).excerpt,'第一行正文');
});

test('T06 中文短词、Unicode 大小写、跨字段、正则、位置和取消',t=>{
  const {db}=fixture(t);
  assert.ok(searchPage(db,{pattern:'癌'}).items.some(row=>row.id===id('PAPER003')));
  assert.ok(searchPage(db,{pattern:'偏倚'}).items.some(row=>row.id===id('NOTE0003')));
  assert.equal(searchPage(db,{pattern:'"research synthesis" 偏倚'}).items[0].id,id('PAPER002'));
  assert.equal(searchPage(db,{pattern:'TERMINUS-ZOTERO',filters:{rating:'3',field:'PDF 引文'}}).items[0].hits[0].location.attachmentId,id('PDF00002'));
  assert.equal(searchPage(db,{pattern:'第一行.第二段',mode:'regex',dotAll:true}).items[0].hits[0].location.paragraphId,'p-3');
  assert.throws(()=>searchPage(db,{pattern:'(?=x)',mode:'regex'}),{status:422});
  assert.throws(()=>searchPage(db,{pattern:'(x)\\1',mode:'regex'}),{status:422});
  assert.throws(()=>searchPage(db,{pattern:'.',mode:'regex'},()=>true),{status:499});
});

test('T08 增量批次幂等、缺口、暂存切换、删后恢复与本地数据保留',t=>{
  const {db}=fixture(t);
  const snapshot=db.card(id('PAPER001'));
  const sequence=db.get("SELECT ack FROM libraries WHERE source='demo' AND library='personal'").ack+1;
  const payload={protocol:1,source:'demo',library:'personal',epoch:'DEMO-1',from:sequence,to:sequence,changes:[{op:'trash',kind:'item',key:'PAPER001'}]};
  const committed=db.applyBatch(payload);
  assert.equal(db.applyBatch(payload).revision,committed.revision);
  assert.throws(()=>db.applyBatch({...payload,from:sequence+2,to:sequence+2}),{status:409});
  assert.equal(db.listItems({view:'trash'}).items[0].id,snapshot.id);
  assert.ok(!searchPage(db,{pattern:'TERMINUS-ZOTERO'}).items.length);
  batch(db,[{op:'restore',kind:'item',key:'PAPER001'}]);
  assert.equal(db.card(snapshot.id).local.rating,3);
  const base={protocol:1,source:'demo',library:'personal',epoch:'E2',token:'snapshot'};
  db.snapshot({...base,action:'begin'});
  assert.throws(()=>db.snapshot({...base,action:'part',part:1,changes:[]}),{status:409});
  db.snapshot({...base,action:'part',part:0,changes:[upsert(db,'PAPER001',{title:'暂存论文'})]});
  assert.equal(db.card(snapshot.id).title,snapshot.title);
  db.snapshot({...base,action:'part',part:1,changes:[upsert(db,'PAPER001',{title:'导入期间修改'})]});
  const result=db.snapshot({...base,action:'commit',part:2,through:4});
  assert.equal(db.snapshot({...base,action:'commit',part:2,through:4}).ackThrough,result.ackThrough);
  assert.equal(db.card(snapshot.id).title,'导入期间修改');
  assert.equal(db.card(snapshot.id).local.rating,3);
  assert.equal(db.getRaw(id('PAPER002')).state,'deleted');
  assert.equal(db.listItems({}).total,2);
});

test('T09 全库、分类、独立笔记搜索快照和包内资源哈希',async t=>{
  const {db,dir}=fixture(t);
  const all=join(dir,'all.zip');
  const exported=await exportSnapshot(db,dir,all,{scope:'all'},()=>false,()=>{});
  assert.equal(exported.counts['papers.jsonl'],9);
  const read = (path:string,name:string) => execFileSync('unzip',['-p',path,name]);
  const lines = (path:string,name:string) => read(path,name).toString().trim().split('\n').filter(Boolean).map(x=>JSON.parse(x));
  const manifest=JSON.parse(read(all,'manifest.json').toString());
  for (const asset of manifest.assets) assert.equal(hash(read(all,asset.path)),asset.hash);
  assert.ok(lines(all,'papers.jsonl').some(paper=>paper.attachments.some(att=>att.annotations.some(ann=>ann.quote.endsWith('TERMINUS-ZOTERO.')))));
  const subset=join(dir,'collection.zip');
  await exportSnapshot(db,dir,subset,{scope:'collection',collectionId:id('METH0001'),recursive:false},()=>false,()=>{});
  assert.equal(lines(subset,'papers.jsonl').length,3);
  const result=join(dir,'note.zip');
  await exportSnapshot(db,dir,result,{scope:'search',search:{pattern:'指标之间',filters:{kind:'note'}}},()=>false,()=>{});
  assert.equal(lines(result,'papers.jsonl').length,0);
  const [note]=lines(result,'notes.jsonl');
  assert.equal(note.noteId,id('NOTE0003'));
  assert.equal(note.relatedPapers.filter(paper=>!paper.inScope).length,2);
});
