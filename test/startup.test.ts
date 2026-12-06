import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const launch = fileURLToPath(new URL('../启动.command',import.meta.url));
const execute = promisify(execFile);
const settings = (port: number, directory: string) => ({
  ...process.env, ZOTERO_DESK_PORT:String(port), ZOTERO_DESK_HOME:directory,
});

async function bind(server: ReturnType<typeof createServer>) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

function close(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
}

test('重复启动使用现有服务，不初始化其他工作台的数据目录', async t => {
  const root = await mkdtemp(join(tmpdir(),'zotero-startup-'));
  const reservation = createServer();
  const port = await bind(reservation);
  await close(reservation);
  const active = join(root,'active');
  const env = settings(port,active);
  const service = spawn(launch,[],{env});
  const exited = once(service,'close');
  t.after(async () => {
    service.kill('SIGTERM');
    await exited;
    await rm(root,{recursive:true,force:true});
  });
  const [ready] = await once(service.stdout,'data',{signal:AbortSignal.timeout(5000)});
  assert.match(String(ready),new RegExp('Zotero Desk .*' + port));
  const duplicate = await execute(launch,[],{env,timeout:5000});
  assert.match(duplicate.stdout,/Zotero Desk v[\d.]+ 已在运行/);
  assert.equal(service.exitCode,null);

  const other = join(root,'other');
  await assert.rejects(execute(launch,[],{env:settings(port,other),timeout:5000}),error => {
    assert.equal(error.code,1);
    assert.match(error.stderr,/已被另一个 Zotero Desk 实例占用/);
    return true;
  });
  assert.equal(existsSync(other),false);
});

test('其他服务占用端口时提示可指定空闲端口', async t => {
  const root = await mkdtemp(join(tmpdir(),'zotero-port-conflict-'));
  const foreign = createServer((_request,response) => response.end('another application'));
  const port = await bind(foreign);
  t.after(async () => {
    await close(foreign);
    await rm(root,{recursive:true,force:true});
  });
  const directory = join(root,'unused');
  await assert.rejects(execute(launch,[],{env:settings(port,directory),timeout:5000}),error => {
    assert.equal(error.code,1);
    assert.match(error.stderr,new RegExp('端口 ' + port + ' 已被其他服务占用'));
    assert.match(error.stderr,/ZOTERO_DESK_PORT=\d+ \.\/启动\.command/);
    return true;
  });
  assert.equal(existsSync(directory),false);
});
