import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy } from 'unpdf';

async function read() {
  const pdf = await getDocumentProxy(workerData.bytes, { isEvalSupported: false, useWasm: false, disableFontFace: true });
  try {
    const chunks = [];
    for (let index = 1; index <= Math.min(pdf.numPages, workerData.maxPages); index += 1) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      chunks.push(content.items.map(item => item.str || '').join(' ').slice(0, 100000));
      page.cleanup();
    }
    const metadata = await pdf.getMetadata().catch(() => ({}));
    const title = typeof metadata.info?.Title === 'string' ? metadata.info.Title.slice(0, 250) : '';
    const publishedAt = metadata.metadata?.get('prism:publicationdate');
    return { title, text: chunks.join('\n'), publishedAt, type: 'pdf' };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

read().then(value => parentPort.postMessage(value)).catch(() => parentPort.postMessage(null));
