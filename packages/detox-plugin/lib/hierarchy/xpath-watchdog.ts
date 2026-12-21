/** Thread of the child process of `XPathRunner`: ends the process when it runs past its deadline or the server is gone. */
import {parentPort, workerData} from 'node:worker_threads';

const CHECK_MS = 250;
const {deadline, parent} = workerData as {deadline: Float64Array; parent: number};

setInterval(() => {
  // A busy evaluation sees neither the closed channel nor its own timer
  const late = deadline[0] > 0 && Date.now() > deadline[0];
  if (late || process.ppid !== parent) {
    process.kill(process.pid, 'SIGKILL');
  }
}, CHECK_MS);
parentPort?.postMessage('ready');
