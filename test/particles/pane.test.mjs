import { afterEach, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { bundlePane, loadPane as loadPaneScript } from '../support/fake-pane.mjs';
import { DEFAULTS } from '../../extensions/background-particles/src/common.js';

const repoRoot = new URL('../../extensions/background-particles/', import.meta.url).pathname;
const PAGE_SOURCE = 'background-particles-page';
let paneScript;
before(async () => { paneScript = await bundlePane(`${repoRoot}src/pane.js`); });
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

test('the extension\'s settings go to this window\'s page, and a stranger\'s are ignored', () => {
  const pane = loadPaneScript(paneScript, PAGE_SOURCE);
  assert.deepEqual(pane.toExtension, [{ type: 'ready' }]);
  pane.fromExtension({ type: 'state', config: DEFAULTS }, { length: 0 });
  assert.deepEqual(pane.toTop, []);
  pane.fromExtension({ type: 'state', config: DEFAULTS });
  assert.deepEqual(pane.toTop, [{ message: { source: 'background-particles-pane', config: DEFAULTS }, targetOrigin: '*' }]);
});

test('the controls show the settings and write the one changed', () => {
  const pane = loadPaneScript(paneScript, PAGE_SOURCE);
  pane.fromExtension({ type: 'state', config: { ...DEFAULTS, effect: 'fireflies', amount: 2, frameRate: 60 } });
  assert.equal(pane.element('effect').value, 'fireflies');
  assert.equal(pane.element('amount').value, '2');
  assert.equal(pane.element('amount-value').textContent, '200%');
  assert.equal(pane.element('frame-rate').value, '60');
  // An empty color shows the effect's own, with no reset button.
  assert.equal(pane.element('color').value, '#ffd27a');
  assert.equal(pane.element('reset-color').hidden, true);

  pane.element('speed').value = '1.5';
  pane.element('speed').dispatch('change');
  assert.deepEqual(pane.toExtension.at(-1), { type: 'setting', key: 'speed', value: 1.5 });
  pane.element('frame-rate').dispatch('change', { target: { value: '30' } });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'setting', key: 'frameRate', value: 30 });
  pane.element('color').dispatch('change', { target: { value: '#00ff88' } });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'setting', key: 'color', value: '#00ff88' });

  pane.fromExtension({ type: 'state', config: { ...DEFAULTS, color: '#00ff88' } });
  assert.equal(pane.element('reset-color').hidden, false);
  pane.element('reset-color').dispatch('click');
  assert.deepEqual(pane.toExtension.at(-1), { type: 'setting', key: 'color', value: '' });
});

test('a page the pane can\'t reach is greeted until it answers', () => {
  const pane = loadPaneScript(paneScript, PAGE_SOURCE);
  pane.fromExtension({ type: 'pageScript', path: 'background-particles/page.js?v=1' });
  assert.deepEqual(pane.toExtension.at(-1), { type: 'pageScript', added: false });
  assert.equal(pane.hellos(), 1);
  pane.fromPage();
  pane.advance(10_000);
  assert.equal(pane.hellos(), 1);
  assert.equal(pane.toExtension.some((message) => message.type === 'pageSilent'), false);
});
