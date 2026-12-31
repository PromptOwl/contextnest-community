import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const WRITE = { timeout: 60_000 };

// Chromium is the suite default; PO1351_BROWSER=webkit repeats these cases
// against Safari's engine without changing the shared Playwright config.
test.use({ browserName: process.env.PO1351_BROWSER || 'chromium', viewport: { width: 1440, height: 900 } });

test.describe('Existing folder selection', { tag: ['@regression', '@area-content-documents-tables-and-views', '@journey-invited-member', '@journey-nest-owner'] }, () => {
    test.skip(!samples.primary_user, 'primary_user is not configured.');

    let api;
    test.afterEach(async () => {
      await api?.deleteCreatedNests();
      api = undefined;
    });

    async function arrange(primaryUser, commonFunction, folders) {
      await primaryUser.initialize();
      api = primaryUser.newDocumentApi;
      expect(await api.canCreateNests()).toBe(true);
      const nest = await api.createNest(commonFunction.generateEntityName('strategy-vault-picker'));
      for (const folder of folders) {
        await api.createDocument(nest.id, { title: 'Outreach seed', folder });
      }
      const editor = primaryUser.newDocumentPage;
      await editor.gotoNest(nest.id);
      await editor.openNewDocument();
      return { nest, editor, page: editor.page };
    }

    async function saveInFolder(editor, nest, folder) {
      await editor.fillDocument('Outreach plan', 'Outreach for the selected accounts.');
      await editor.page.getByRole('button', { name: 'Publish', exact: true }).filter({ visible: true }).click();
      await expect.poll(async () => {
        return (await api.findDocument(nest.id, `nodes/${folder}/outreach-plan`))?.id;
      }, WRITE).toBe(`nodes/${folder}/outreach-plan`);
    }

    for (const height of [900, 600]) {
      test(`CN-CREATE-021 EX-1 scroll reaches Target Accounts and the new-folder input at ${height}px`, { tag: ['@po-1351'] }, async ({ primary_user, commonFunction }) => {
        const folders = [
          ...Array.from({ length: 35 }, (_, i) => `account-${String(i).padStart(2, '0')}`),
          'target-accounts',
        ];
        const { nest, editor, page } = await arrange(primary_user, commonFunction, folders);
        await page.setViewportSize({ width: 1440, height });
        await editor.openFolderPicker();
        const menu = editor.folderMenu;
        // Every nest starts with #general; its Channels folder is not part of
        // this fixture's user-created folder list.
        await expect(menu.getByRole('menuitem').filter({ hasNotText: /^Channels$/ })).toHaveCount(folders.length);

        // Use real wheel input, not locator.click/scrollIntoView which can make
        // even an overflow-hidden menu appear to work by scrolling it for us.
        const bounds = await menu.boundingBox();
        expect(bounds.y).toBeGreaterThanOrEqual(0);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + Math.min(bounds.height / 2, 80));
        await page.mouse.wheel(0, 4000);
        const target = menu.getByRole('menuitem', { name: 'Target Accounts', exact: true });
        await expect(target).toBeInViewport({ ratio: 1 });
        await expect(editor.newSubfolderInput).toBeInViewport({ ratio: 1 });
        const point = await target.boundingBox();
        await page.mouse.click(point.x + point.width / 2, point.y + point.height / 2);
        await expect.poll(() => editor.folderPath()).toBe('Root / Target Accounts');
        await saveInFolder(editor, nest, 'target-accounts');
      });
    }

    test('CN-CREATE-022 EX-2 a short folder list stays fully selectable', { tag: ['@po-1351'] }, async ({ primary_user, commonFunction }) => {
      const { nest, editor } = await arrange(primary_user, commonFunction, ['alpha', 'target-accounts']);
      await editor.openFolderPicker();
      await expect(editor.folderMenu.getByRole('menuitem').filter({ hasNotText: /^Channels$/ })).toHaveCount(2);
      for (const label of ['Alpha', 'Target Accounts']) {
        await expect(editor.folderMenu.getByRole('menuitem', { name: label, exact: true })).toBeInViewport({ ratio: 1 });
      }
      await editor.folderMenu.getByRole('menuitem', { name: 'Target Accounts', exact: true }).click();
      await expect.poll(() => editor.folderPath()).toBe('Root / Target Accounts');
      await saveInFolder(editor, nest, 'target-accounts');
    });

    test('CN-CREATE-023 EX-3 keyboard selection keeps a nested folder path', { tag: ['@po-1351'] }, async ({ primary_user, commonFunction }) => {
      const { nest, editor } = await arrange(primary_user, commonFunction, ['strategy/target-accounts']);
      await editor.pickFolder('Strategy');
      await editor.openFolderPicker();
      await expect(editor.folderMenu).toContainText('Subfolders');
      await editor.folderMenu.press('Home');
      await editor.page.keyboard.press('Enter');
      await expect.poll(() => editor.folderPath()).toBe('Root / Strategy / Target Accounts');
      await saveInFolder(editor, nest, 'strategy/target-accounts');
    });

    test('CN-CREATE-024 EX-4 an empty folder list still supports a new subfolder', { tag: ['@po-1351'] }, async ({ primary_user, commonFunction }) => {
      const { nest, editor } = await arrange(primary_user, commonFunction, []);
      await editor.openFolderPicker();
      await expect(editor.folderMenu.getByRole('menuitem').filter({ hasNotText: /^Channels$/ })).toHaveCount(0);
      await expect(editor.newSubfolderInput).toBeInViewport({ ratio: 1 });
      await editor.newSubfolderInput.fill('target-accounts');
      await editor.newSubfolderInput.press('Enter');
      await editor.page.keyboard.press('Escape');
      await expect.poll(() => editor.folderPath()).toBe('Root / Target Accounts');
      await saveInFolder(editor, nest, 'target-accounts');
    });
});