import { Store } from './store.ts';
import { objectId } from './model.ts';
import { saveAsset } from './assets.ts';
import type { Change } from './model.ts';

export function seed(store: Store,directory: string) {
  if (store.get("SELECT 1 FROM libraries WHERE source='demo'")) return;
  const source = 'demo';
  const personal = 'personal';
  const base = { source,protocol:1,epoch:'DEMO-1' };
  const image = saveAsset(store,directory,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2NcAAAAASUVORK5CYII=','base64'),'批注样本.png').assetId;
  const item = (key: string,title: string,year: string,publicationTitle: string,people: string[],collections: string[],added: string): Change =>
    ({op:'upsert',kind:'item',key,data:{ title,date:year,dateAdded:added,publicationTitle,itemType:'journalArticle',collections,
      creators:people.map(person => { const [firstName,lastName] = person.split('|'); return lastName ? {firstName,lastName,creatorType:'author'} : {name:person,creatorType:'author'}; }) }});
  const collection = (key: string,name: string,parent: string | null = null): Change => ({op:'upsert',kind:'collection',key,parent,data:{name}});
  const attachment = (key:string,title: string,parent: string | null, mime='application/pdf'): Change =>
    ({op:'upsert',kind:'attachment',key,parent,data:{ title,mime,linkMode:'imported_file',available:false,collections:parent ? [] : ['READ0001'] }});
  const annotation = (key:string, parent:string, comment:string, quote:string, pageLabel='3', type='highlight', index='0001'): Change =>
    ({op:'upsert',kind:'annotation',key,parent,data:{comment,quote,pageLabel,type,sortIndex:index,color:'#c59f42',position:{pageIndex:Number(pageLabel)-1},
      ...(type === 'image' ? {assetId:image} : {}) }});
  const note = (key:string,title:string,parent:string | null,html:string,tags:string[] = []): Change =>
    ({op:'upsert',kind:'note',key,parent,data:{ title,html,tags,dateModified:'2026-12-01T08:00:00Z',images:{PIC00001:image} }});
  const longQuote = 'a\u0301'.repeat(101) + ' Long quote ending: TERMINUS-ZOTERO.';
  const changes = [
    collection('REV00001','系统综述'), collection('READ0001','待读文献'), collection('METH0001','研究方法'),
    collection('METH0002','证据综合','METH0001'), collection('METH0003','证据综合','REV00001'),
    collection('EMP00001','待整理','METH0001'),
    item('PAPER001','临床研究中的因果推断方法','2025','Journal of Clinical Epidemiology',['林|晓','周|明'],['METH0001','REV00001'],'2026-12-04T08:30:00Z'),
    item('PAPER002','当代系统综述中的偏倚评估','2024','Research Synthesis Methods',['Rivera|M.','K. Patel'],['REV00001'],'2026-12-03T08:35:00Z'),
    item('PAPER003','多中心癌症筛查研究的设计与分析','2024','Clinical Trials',['陈|安','许|贺'],['READ0001'],'2026-12-02T08:35:00Z'),
    item('PAPER004','真实世界数据的研究质量框架','2023','The BMJ',['R. Chen','H. Walker'],['METH0001'],'2026-12-01T08:35:00Z'),
    item('PAPER005','从证据综合到临床实践的转化','2022','Implementation Science',['A. Morgan','B. Bell'],['METH0002'],'2026-11-30T08:35:00Z'),
    item('PAPER006','纵向研究中的缺失数据处理','2025','Statistics in Medicine',['赵|宁','Takeda|Y.'],['METH0001'],'2026-11-28T08:35:00Z'),
    item('PAPER007','贝叶斯方法在小样本试验中的应用','2021','Trials',['J. Lee','N. Carter'],['READ0001'],'2026-11-26T08:35:00Z'),
    item('PAPER008','质性证据综合的报告规范','','Qualitative Health Research',['Marin|S.'],[],'2026-11-25T08:35:00Z'),
    attachment('PDF00001','研究报告.pdf','PAPER001'), attachment('PDF00002','研究报告.pdf','PAPER001'),
    attachment('DATA0001','数据表.csv','PAPER001','text/csv'), attachment('PDF00003','研究附录.pdf','PAPER002'),
    attachment('PDF00004','筛查研究.pdf','PAPER003'), attachment('PDF00005','补充阅读材料.pdf',null),
    annotation('ANN00001','PDF00001','对照各模型的纳入标准\n核对样本量','A consistent causal model is needed across sensitivity analyses.'),
    annotation('ANN00002','PDF00002','补充 PDF 第三页',longQuote),
    annotation('ANN00003','PDF00002','','没有批注时显示引文首行\n第二行','4','underline','0002'),
    annotation('ANN00004','PDF00002','','','5','image','0003'),
    annotation('ANN00005','PDF00003','提取偏倚风险判断','Risk-of-bias assessments were performed independently.','7'),
    annotation('ANN00006','PDF00004','留意随访窗口','Differences in follow-up length affected comparability.','12'),
    note('NOTE0001','因果推断 · 方法摘要','PAPER001','<h2>纳入标准</h2><p>对照各模型的纳入标准。</p><h2>分层策略</h2><p>第一行\n第二段证据</p><p><a href="zotero://note/u/NOTE0002/?line=0">打开敏感性分析</a></p>',['method']),
    note('NOTE0002','敏感性分析备忘','PAPER001','<h2>敏感性分析</h2><p>记录不同调整模型产生的效应。</p><figure><img data-attachment-key="PIC00001" alt="样本图"><figcaption>样本中内嵌图的说明。</figcaption></figure>',['method']),
    note('NOTE0003','跨论文综述 · 方法对照',null,'<h2>偏倚对照</h2><p>两项研究的指标之间存在差异。</p><ol><li><a href="zotero://select/library/items/PAPER001">因果推断</a></li><li><a href="zotero://select/library/items/PAPER002">偏倚评估</a></li></ol>',['review']),
    note('NOTE0004','术语表',null,'<p>结局指标与混杂因素。</p>'),
  ];
  store.applyBatch({ ...base,library:personal,title:'我的文库',from:1,to:changes.length,changes });
  store.applyBatch({ ...base,library:'group-7',title:'研究组文库',from:1,to:2,changes:[
    collection('REV00001','团队阅读'),
    item('PAPER001','队列研究中选择偏倚的测定','2025','Epidemiology',['G. Singh'],['REV00001'],'2026-11-23T08:35:00Z'),
  ] });
  store.def('category',null,{name:'方法笔记',config:{tags:['method'],pinned:true}});
  store.def('category',null,{name:'综述笔记',config:{tags:['review'],pinned:true}});
  const field = store.def('field',null,{name:'研究摘记',type:'rich'}).id;
  for (const [key,rating] of [['PAPER001',3],['PAPER002',2],['PAPER003',2],['PAPER004',1],['PAPER005',3]]) {
    store.patchLocal(objectId(source,personal,key),{expectedRevision:0,rating,
      ...(key === 'PAPER001' ? {fields:{[field]:[{type:'text',text:'核对样本选择与研究设计'}]}} : {})});
  }
  store.patchLocal(objectId(source,personal,'PDF00001'),{expectedRevision:0,role:'main'});
  store.patchLocal(objectId(source,personal,'PDF00002'),{expectedRevision:0,role:'supplement'});
  store.patchLocal(objectId(source,personal,'DATA0001'),{expectedRevision:0,role:'data'});
}
