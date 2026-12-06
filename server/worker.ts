import { parentPort, workerData } from 'node:worker_threads';
import { Store } from './store.ts';
import { searchPage } from './search.ts';
import { exportSnapshot } from './export.ts';
import { ApiError } from './model.ts';

const store = new Store(workerData.database, true);
const view = new Int32Array(workerData.signal);
const cancelled = () => Atomics.load(view,0) !== 0;
try {
  const request = workerData.request;
  const result = await (workerData.kind === 'search'
    ? store.tx(() => searchPage(store,request,cancelled),false)
    : exportSnapshot(store, workerData.directory, workerData.output, request, cancelled,
      progress => parentPort.postMessage({ progress })));
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: { message:error instanceof ApiError ? error.message : '后台任务失败。', status:error.status ?? 500,
    extra:error.extra ?? {}, reason:error instanceof ApiError ? undefined : error.code ?? error.name } });
} finally {
  store.db.close();
}
