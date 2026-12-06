import { backup } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from './store.ts';
import { assetIdValid, hash, requireValue } from './model.ts';

const [command,input,target] = process.argv.slice(2);
const defaultHome = join(homedir(),'Library','Application Support','Zotero Desk');
const sourceHome = resolve(process.env.ZOTERO_DESK_HOME ?? defaultHome);

async function create(output: string) {
  requireValue(existsSync(join(sourceHome,'library.sqlite')),'找不到本机数据库。');
  requireValue(!existsSync(output),'备份文件已存在，请使用新文件名。');
  mkdirSync(dirname(output),{recursive:true});
  const stage = mkdtempSync(join(dirname(output),'.zotero-backup-'));
  const tempZip = stage + '.zip';
  try {
    const live = new Store(join(sourceHome,'library.sqlite'),true);
    try { await backup(live.db,join(stage,'library.sqlite')); } finally { live.db.close(); }
    const snapshot = new Store(join(stage,'library.sqlite'),true);
    let assets,libraries,revision;
    try {
      assets=snapshot.all('SELECT id,mime,bytes FROM assets ORDER BY id');
      libraries=snapshot.all('SELECT source,library,id FROM libraries ORDER BY source,library');
      revision=snapshot.revision;
    } finally { snapshot.db.close(); }
    mkdirSync(join(stage,'assets'),{mode:0o700});
    for (const asset of assets) {
      requireValue(assetIdValid(asset.id),'备份资源标识无效。');
      const file=join(sourceHome,'assets',asset.id);
      requireValue(existsSync(file) && hash(readFileSync(file))===asset.id,'备份资源丢失或哈希不一致。');
      copyFileSync(file,join(stage,'assets',asset.id));
    }
    writeFileSync(join(stage,'backup.json'),JSON.stringify({
      schemaVersion:1,revision,libraries,assets,databaseHash:hash(readFileSync(join(stage,'library.sqlite'))),
    },null,2),{mode:0o600});
    execFileSync('zip',['-q','-r',tempZip,'library.sqlite','backup.json','assets'],{cwd:stage});
    execFileSync('unzip',['-tq',tempZip]);
    renameSync(tempZip,output);
    console.log('已完成备份',output);
  } finally {
    rmSync(tempZip,{force:true});rmSync(stage,{recursive:true,force:true});
  }
}

function restore(archive: string,destination: string) {
  requireValue(!existsSync(destination) || readdirSync(destination).length===0,'恢复目标必须为空目录。');
  requireValue(existsSync(archive),'找不到备份文件。');
  mkdirSync(dirname(destination),{recursive:true});
  const stage=mkdtempSync(join(dirname(destination),'.zotero-restore-'));
  function fromZip(part:string) { return execFileSync('unzip',['-p',archive,part],{maxBuffer:512*1024*1024}); }
  try {
    const listing=execFileSync('unzip',['-Z','-1',archive],{encoding:'utf8'}).trim().split('\n');
    requireValue(new Set(listing).size===listing.length && listing.every(name => ['library.sqlite','backup.json','assets/'].includes(name)
      || /^assets\/[a-f0-9]{64}$/.test(name)),'备份文件结构无效。');
    const manifest=JSON.parse(fromZip('backup.json').toString());
    requireValue(manifest.schemaVersion===1 && Array.isArray(manifest.assets) && Array.isArray(manifest.libraries),'备份版本或清单无效。');
    const database=fromZip('library.sqlite');
    requireValue(hash(database)===manifest.databaseHash,'数据库哈希校验失败。');
    writeFileSync(join(stage,'library.sqlite'),database,{mode:0o600});
    const check=new Store(join(stage,'library.sqlite'),true);
    try {
      requireValue(check.get('PRAGMA quick_check').quick_check==='ok','备份数据库完整性校验失败。');
      requireValue(check.revision===manifest.revision && JSON.stringify(check.all('SELECT source,library,id FROM libraries ORDER BY source,library'))===JSON.stringify(manifest.libraries),'源库身份或备份版本不一致。');
      requireValue(JSON.stringify(check.all('SELECT id,mime,bytes FROM assets ORDER BY id'))===JSON.stringify(manifest.assets),'资源清单和数据库不一致。');
    } finally { check.db.close(); }
    mkdirSync(join(stage,'assets'),{mode:0o700});
    for(const asset of manifest.assets){
      requireValue(assetIdValid(asset.id),'资源标识无效。');
      const content=fromZip('assets/'+asset.id);
      requireValue(hash(content)===asset.id && content.length===asset.bytes,'图片哈希校验失败。');
      writeFileSync(join(stage,'assets',asset.id),content,{mode:0o600});
    }
    if (existsSync(destination)) rmdirSync(destination);
    renameSync(stage,destination);
    console.log('已恢复',destination,'。首次启动时生成新配对凭据。');
  }finally{rmSync(stage,{recursive:true,force:true});}
}

try {
  if(command==='create'&&input) await create(resolve(input));
  else if(command==='restore'&&input&&target) restore(resolve(input),resolve(target));
  else throw Error('用法：npm run backup -- create /路径/备份.zip 或 npm run backup -- restore /路径/备份.zip /路径/空目录');
}catch(error){console.error(error.message);process.exitCode=1;}
