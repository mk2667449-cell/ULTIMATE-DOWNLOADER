import type { App } from '../app.ts';
import type { DownloadQueueMessage } from '../types/index.ts';

/** Executes one download job step. Used by waitUntil mode and by the Queue consumer. */
export async function runDownloadMessage(app: App, msg: DownloadQueueMessage): Promise<void> {
  if (msg.type === 'analyze') await app.download.runAnalysis(msg.downloadId);
  else await app.download.runDelivery(msg.downloadId, msg.selection);
}
