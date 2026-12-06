import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('./',import.meta.url));
const stage = mkdtempSync(join(tmpdir(),'zotero-desk-xpi-'));
const output = resolve(process.argv[2] ?? 'ZoteroDesk-Collector.xpi');
try {
  copyFileSync(join(root,'manifest.json'),join(stage,'manifest.json'));
  writeFileSync(join(stage,'bootstrap.js'),stripTypeScriptTypes(readFileSync(join(root,'bootstrap.ts'),'utf8'),{mode:'strip'}));
  execFileSync(process.execPath,['--check',join(stage,'bootstrap.js')]);
  rmSync(output,{force:true});
  execFileSync('zip',['-q',output,'manifest.json','bootstrap.js'],{cwd:stage});
  console.log(output);
} finally { rmSync(stage,{recursive:true,force:true}); }
