import { parentPort, workerData } from 'worker_threads';
import { analyze } from './analyzer';
parentPort!.postMessage(analyze(workerData as string));
