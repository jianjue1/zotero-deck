import { mkdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { cpus, platform, release, totalmem } from 'node:os';
import { Store } from '../server/store.ts';
import { objectId } from '../server/model.ts';
import { searchPage } from '../server/search.ts';

const directory=resolve(process.argv[2]);
mkdirSync(directory,{recursive:true});
const file=join(directory,'library.sqlite');
const db=new Store(file);
const scope={protocol:1,source:'benchmark',library:'personal',epoch:'bench1'};
const started=performance.now();
let ack=db.get("SELECT ack FROM libraries WHERE source='benchmark' AND library='personal'")?.ack??0;
if (!ack) {
  for(let index=0;index<10000;index+=50){
    const changes=[];
    for(let i=index;i<index+50;i++){
      const key='P-'+i;
      const att='A-'+i;
      changes.push({op:'upsert',kind:'item',key,data:{title:'临床研究样本 '+i,date:'2025',publicationTitle:'Clinical Research '+i%40,creators:[{firstName:'A.',lastName:'Reader '+i}]}});
      changes.push({op:'upsert',kind:'attachment',key:att,parent:key,data:{title:'文件 '+i+'.pdf',mime:'application/pdf'}});
      for(let j=0;j<10;j++) changes.push({op:'upsert',kind:'annotation',key:'X-'+i+'-'+j,parent:att,data:{
        sortIndex:String(j),pageLabel:String(j+1),comment:'用于检索性能测量。样本 '+i+' 批注 '+j,
        quote:'When methods are compared, independently reviewed evidence permits evaluation of variability. '+
          'This synthetic corpus preserves page locations and varies its text. '+(j===4&&i%24===0?'校准指标 ':'')+'Study '+i+' Conclusion '+j,
      }});
      for(let j=0;j<2;j++) changes.push({op:'upsert',kind:'note',key:'N-'+i+'-'+j,parent:key,data:{title:'方法笔记 '+i+' / '+j,
        html:'<h2>方法</h2><p>本条笔记用于容量验收。研究 '+i+' 的样本对照经复核。</p><p>采样批次 '+j+'</p>'}});
    }
    db.applyBatch({...scope,from:ack+1,to:ack+changes.length,changes});
    ack+=changes.length;
  }
}
db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const imported=performance.now()-started;
const measure=(fn:()=>void,count=60)=>{
  fn();
  const values=[];
  for(let i=0;i<count;i++){const t=performance.now();fn();values.push(performance.now()-t);}
  values.sort((a,b)=>a-b);
  return Number(values[Math.ceil(values.length*.95)-1].toFixed(2));
};
const directSearchP95=measure(()=>searchPage(db,{pattern:'校准指标',limit:32}));
const shortSearchP95=measure(()=>searchPage(db,{pattern:'笔记',limit:32}));
const cardP95=measure(()=>db.card(objectId('benchmark','personal','P-221')));
const coldStarted=performance.now();
const readConn=new Store(file,true);
searchPage(readConn,{pattern:'校准指标',limit:32});
const firstNewConnectionMs=performance.now()-coldStarted;
readConn.db.close();
let nextCursor: string|null=null;
let scans=0, firstRegexMs=0;
const regexStarted=performance.now();
do{
  const page=searchPage(db,{pattern:'^[^\n]{23}$',mode:'regex',cursor:nextCursor,limit:32},()=>false,2500);
  if(!scans)firstRegexMs=performance.now()-regexStarted;
  scans+=page.scanned;
  nextCursor=page.nextCursor;
}while(nextCursor);
console.log(JSON.stringify({
  system:platform()+' '+release(),cpu:cpus()[0].model,memoryGiB:Math.round(totalmem()/1024**3),sqliteBytes:statSync(file).size,
  dataset:db.all('SELECT kind,count(*) AS count FROM objects GROUP BY kind'),
  importMs:Math.round(imported),directSearchP95,shortSearchP95,cardP95,firstNewConnectionMs:Number(firstNewConnectionMs.toFixed(2)),
  noLiteralRegexFirstMs:Math.round(firstRegexMs),noLiteralRegexCompleteMs:Math.round(performance.now()-regexStarted),noLiteralRegexScanned:scans,
},null,2));
db.db.close();
