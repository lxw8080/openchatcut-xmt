import assert from 'node:assert/strict';
import {
  hasForcedOffthreadDecoder,
  offthreadTrimBefore,
  offthreadVideoTransparent,
  runtimeVideoDecoder,
} from './serverVideoDecoder';

const serverEnv = { isRendering: true, isClientSideRendering: false, isPlayer: false };
const browserExportEnv = { isRendering: true, isClientSideRendering: true, isPlayer: false };
const playerEnv = { isRendering: false, isClientSideRendering: false, isPlayer: true };

assert.equal(hasForcedOffthreadDecoder('http://127.0.0.1:8080/v.mp4?xmtDecoder=offthread'), true);
assert.equal(hasForcedOffthreadDecoder('http://127.0.0.1:8080/v.mp4?a=1&xmtDecoder=offthread&b=2'), true);
assert.equal(hasForcedOffthreadDecoder('http://127.0.0.1:8080/v.mp4?xmtDecoder=webcodecs'), false);
assert.equal(hasForcedOffthreadDecoder(undefined), false);

assert.equal(runtimeVideoDecoder('webcodecs', serverEnv, false, 'http://127.0.0.1/v.mp4'), 'webcodecs');
assert.equal(runtimeVideoDecoder('offthread', serverEnv, false, 'http://127.0.0.1/v.mp4'), 'offthread');
assert.equal(runtimeVideoDecoder('webcodecs', serverEnv, false, 'http://127.0.0.1/v.mp4?xmtDecoder=offthread'), 'offthread');
// Browser export and Player never switch to <OffthreadVideo>, even with query flag.
assert.equal(runtimeVideoDecoder('offthread', browserExportEnv, false, 'http://127.0.0.1/v.mp4?xmtDecoder=offthread'), 'webcodecs');
assert.equal(runtimeVideoDecoder('offthread', serverEnv, true, 'http://127.0.0.1/v.mp4?xmtDecoder=offthread'), 'webcodecs');
assert.equal(runtimeVideoDecoder('offthread', playerEnv, false, 'http://127.0.0.1/v.mp4?xmtDecoder=offthread'), 'webcodecs');

assert.ok(Math.abs(offthreadTrimBefore(30, 30) - 30.03) < 1e-9);
assert.equal(offthreadVideoTransparent('/a/b/alpha.webm?xmtDecoder=offthread'), true);
assert.equal(offthreadVideoTransparent('/a/b/cam.mp4?xmtDecoder=offthread'), false);

console.log('serverVideoDecoder.verify: OK');
