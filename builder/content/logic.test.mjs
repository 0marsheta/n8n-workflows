import test from 'node:test';
import assert from 'node:assert/strict';
import { enforceRules, normalizeHashtag, fitTo, brandFromRows, approvalMessage } from './logic.mjs';

const brand = brandFromRows([{ key: 'tone', value: 'practical' }, { key: 'banned_words', value: 'synergy, game-changer' }]);

test('hashtags normalized', () => {
  assert.equal(normalizeHashtag('#ai automation'), '#AiAutomation');
  assert.equal(normalizeHashtag('no-code'), '#NoCode');
  assert.equal(normalizeHashtag('###'), '');
});
test('fitTo trims at a word boundary', () => {
  const t = fitTo('one two three four five six seven', 20);
  assert.ok(t.length <= 20 && t.endsWith('…'), t);
});
test('X post forced under 280 chars including hashtags', () => {
  const [x] = enforceRules({ x: { text: 'word '.repeat(100), hashtags: ['automation', 'n8n', 'ai'] } }, ['x'], brand);
  assert.ok(x.char_count <= 280, String(x.char_count));
  assert.equal(x.hashtags.split(' ').length, 2);
  assert.match(x.flags, /shortened/);
  assert.match(x.flags, /hashtags trimmed/);
});
test('links removed, banned words flagged, IG max 5 tags', () => {
  const [li, ig] = enforceRules(
    { linkedin: { text: 'A real game-changer, see https://x.example/post', hashtags: [] }, instagram: { caption: 'Hi', hashtags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } },
    ['linkedin', 'instagram'],
    brand,
  );
  assert.ok(!li.text.includes('http'));
  assert.match(li.flags, /link removed/);
  assert.match(li.flags, /banned words: game-changer/);
  assert.equal(li.needs_attention, true);
  assert.equal(ig.hashtags.split(' ').length, 5);
});
test('video script formatted with scenes and only requested platforms kept', () => {
  const posts = enforceRules({ video_script: { hook: 'Stop copy-pasting', scenes: ['a', 'b'], cta: 'Follow' }, x: { text: 'x' } }, ['video_script'], brand);
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /HOOK: .*\nSCENE 1: a\nSCENE 2: b\nCTA: Follow/);
});
test('approval message lists every draft', () => {
  const m = approvalMessage({ topic: 'T', audience: 'A' }, { title: 'I', hook: 'H' }, [{ platform: 'x', text: 'post', char_count: 4, flags: '' }]);
  assert.match(m, /X \(4 chars\)\npost/);
});
