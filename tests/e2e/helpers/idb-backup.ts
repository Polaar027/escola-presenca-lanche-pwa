import { promises as fs } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { BackupPayloadV1 } from '../fixtures/backup-fixtures';
import { ROUTES, TEST_IDS, navigateOpenRoute } from './school-ui';

export const IDB_NAME = 'escola_presenca_lanche_db' as const;

export interface IndexedDbSnapshot {
  exists: boolean;
  name: string;
  version: number;
  stores: Record<string, unknown[]>;
}

export interface ExportedBackupResult {
  filename: string;
  rawText: string;
  payload: BackupPayloadV1;
}

/**
 * Deletes the application's IndexedDB database (`escola_presenca_lanche_db`).
 *
 * Assumption: `indexedDB.deleteDatabase` fires `onblocked` if any open page/tab
 * still holds an active `IDBDatabase` connection without closing on `versionchange`.
 * This helper waits up to `timeoutMs` for open connections to close before rejecting;
 * callers should navigate to `about:blank` or close extra tabs beforehand if the
 * active page holds a persistent connection that does not auto-close.
 */
export async function clearIndexedDb(
  page: Page,
  timeoutMs = 5_000,
): Promise<void> {
  await page.evaluate(
    async ({ dbName, maxWaitMs }) => {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(
              new Error(
                `Timed out after ${maxWaitMs}ms waiting to delete IndexedDB "${dbName}" (possible open/blocked connection)`,
              ),
            );
          }
        }, maxWaitMs);

        const req = indexedDB.deleteDatabase(dbName);
        req.onsuccess = (): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        };
        req.onerror = (): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(req.error ?? new Error(`Failed to delete IndexedDB "${dbName}"`));
          }
        };
        req.onblocked = (): void => {
          // Wait until maxWaitMs in case open tabs release connections cleanly.
        };
      });
    },
    { dbName: IDB_NAME, maxWaitMs: timeoutMs },
  );
}

export async function readIndexedDbSnapshot(
  page: Page,
): Promise<IndexedDbSnapshot> {
  return page.evaluate(async (dbName): Promise<IndexedDbSnapshot> => {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      const found = dbs.some((db) => db.name === dbName);
      if (!found) {
        return {
          exists: false,
          name: dbName,
          version: 0,
          stores: {},
        };
      }
    }

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = (): void => resolve(req.result);
      req.onerror = (): void =>
        reject(req.error ?? new Error(`Failed to open IndexedDB "${dbName}"`));
    });

    try {
      const storeNames = Array.from(db.objectStoreNames);
      if (storeNames.length === 0) {
        return {
          exists: true,
          name: db.name,
          version: db.version,
          stores: {},
        };
      }

      const tx = db.transaction(storeNames, 'readonly');
      const entries = await Promise.all(
        storeNames.map(
          (storeName) =>
            new Promise<[string, unknown[]]>((resolve, reject) => {
              const store = tx.objectStore(storeName);
              const getAllReq = store.getAll();
              getAllReq.onsuccess = (): void =>
                resolve([storeName, getAllReq.result as unknown[]]);
              getAllReq.onerror = (): void =>
                reject(
                  getAllReq.error ??
                    new Error(`Failed to read store "${storeName}"`),
                );
            }),
        ),
      );

      return {
        exists: true,
        name: db.name,
        version: db.version,
        stores: Object.fromEntries(entries),
      };
    } finally {
      db.close();
    }
  }, IDB_NAME);
}

export async function exportBackupViaUi(
  page: Page,
): Promise<ExportedBackupResult> {
  const currentPath = new URL(page.url()).pathname;
  if (currentPath !== ROUTES.dados) {
    await navigateOpenRoute(page, ROUTES.dados);
  }

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId(TEST_IDS.DADOS_EXPORT_BTN).click();
  const download = await downloadPromise;

  let rawText = '';
  const stream = await download.createReadStream();
  if (stream) {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    rawText = Buffer.concat(chunks).toString('utf8');
  } else {
    const downloadPath = await download.path();
    if (!downloadPath) {
      throw new Error('Download stream and path are both unavailable');
    }
    rawText = await fs.readFile(downloadPath, 'utf8');
  }

  const payload = JSON.parse(rawText) as BackupPayloadV1;
  return {
    filename: download.suggestedFilename(),
    rawText,
    payload,
  };
}

export async function importBackupViaUi(
  page: Page,
  jsonContent: string | object,
  mode: 'replace' | 'merge',
): Promise<void> {
  const currentPath = new URL(page.url()).pathname;
  if (currentPath !== ROUTES.dados) {
    await navigateOpenRoute(page, ROUTES.dados);
  }

  const rawJson =
    typeof jsonContent === 'string' ? jsonContent : JSON.stringify(jsonContent);

  const importContainer = page.getByTestId(TEST_IDS.DADOS_IMPORT_INPUT);
  const inputTag = await importContainer.evaluate((el) =>
    el.tagName.toLowerCase(),
  );
  const fileInput =
    inputTag === 'input'
      ? importContainer
      : importContainer.locator('input[type="file"]').first();

  await fileInput.setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(rawJson, 'utf8'),
  });

  const modeControl = page.getByTestId(TEST_IDS.DADOS_IMPORT_MODE);
  const modeTag = await modeControl.evaluate((el) => el.tagName.toLowerCase());
  if (modeTag === 'select') {
    await modeControl.selectOption(mode);
  } else {
    const ptLabel = mode === 'replace' ? 'Substituir' : 'Mesclar';
    const radioOrBtn = modeControl
      .locator(
        `button[value="${mode}"], input[value="${mode}"]:visible, label:has-text("${ptLabel}"), button:has-text("${ptLabel}"), [value="${mode}"], button:has-text("${mode}"), label:has-text("${mode}")`,
      )
      .first();
    if ((await radioOrBtn.count()) > 0) {
      await radioOrBtn.click();
    } else {
      await modeControl.click();
    }
  }

  const confirmBtn = page.getByTestId(TEST_IDS.DADOS_IMPORT_CONFIRM);
  await expect(confirmBtn).toBeEnabled();
  await confirmBtn.click();
}
