import { parentPort, workerData } from 'worker_threads';
import { analyze } from './analyzer';

const { roots, cache } = workerData;
analyze(roots, { wasmDir: __dirname, cache, progress: (phase, done, total) => parentPort!.postMessage({ progress: { phase, done, total } }) })
  .then(snapshot => parentPort!.postMessage({ snapshot, cache }))
  .catch(error => parentPort!.postMessage({ error: String(error?.message ?? error) }));
