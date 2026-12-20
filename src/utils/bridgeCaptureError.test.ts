import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeErrorHint, bridgeErrorText } from './bridgeCaptureError';

test('bridge error text is taken from error or message', () => {
  assert.equal(bridgeErrorText({ error: 'Fingerprint capture failed: Reader open failed: DP_DEVICE_BUSY' }), 'Fingerprint capture failed: Reader open failed: DP_DEVICE_BUSY');
  assert.equal(bridgeErrorText({ message: 'x' }), 'x');
  assert.match(bridgeErrorText({}), /without details/);
});

test('common bridge errors get a plain next step', () => {
  assert.match(bridgeErrorHint('Fingerprint capture failed: U.are.U reader: Reader open failed: DP_DEVICE_BUSY'), /in use by another program/);
  assert.match(bridgeErrorHint('Fingerprint capture failed: Capture failed: DP_SUCCESS / DP_QUALITY_TIMED_OUT'), /No finger was read/);
  assert.match(bridgeErrorHint('No U.are.U reader was detected and the SecuGen reader failed: SecuGen Hamster Pro (HUPx) support requires SecuGen FDx SDK Pro for Windows runtime files.'), /SecuGen driver is missing/);
  assert.match(bridgeErrorHint('Fingerprint capture failed: No fingerprint reader was detected. Plug in the U.are.U 4500'), /Windows sees no reader/);
  assert.match(bridgeErrorHint('Fingerprint capture failed: Template extraction failed: DP_FAILURE'), /too poor/);
  assert.match(bridgeErrorHint('something else'), /bridge\.log/);
});

test('a reader that cannot be opened is told apart from a poor image', () => {
  assert.match(bridgeErrorHint('Fingerprint capture failed: U.are.U reader: Reader open failed: DP_DEVICE_FAILURE'), /could not be opened/);
});
