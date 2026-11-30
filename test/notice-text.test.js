import { describe, expect, it } from 'vitest';
import { GENERIC_REJECT_REPLY, UNCERTAIN_REPLY } from '../src/lib/c4.js';
import { localizedNotice, noticeLanguage } from '../src/lib/notice-text.js';

describe('noticeLanguage', () => {
  it.each([
    ['你好，在吗', 'zh'],
    ['こんにちは、元気ですか', 'ja'],
    ['日本語の文章です', 'ja'],
    ['สวัสดีครับ', 'th'],
    ['hello', 'en'],
    ['[image could not be downloaded]', 'en'],
    ['', 'en'],
    [undefined, 'en']
  ])('%s -> %s', (text, lang) => {
    expect(noticeLanguage(text)).toBe(lang);
  });
});

describe('localizedNotice', () => {
  it('answers in the language of the user message, per outcome', () => {
    expect(localizedNotice('not_stored', '你好', GENERIC_REJECT_REPLY)).toMatch(/稍后再试/);
    expect(localizedNotice('uncertain', '你好', UNCERTAIN_REPLY)).toMatch(/再发一次/);
    expect(localizedNotice('not_stored', 'こんにちは', GENERIC_REJECT_REPLY)).toMatch(/もう一度お試しください/);
    expect(localizedNotice('uncertain', 'สวัสดี', UNCERTAIN_REPLY)).toMatch(/ส่งใหม่/);
  });

  it('keeps the English text for English messages and unknown outcomes', () => {
    expect(localizedNotice('not_stored', 'hello', GENERIC_REJECT_REPLY)).toBe(GENERIC_REJECT_REPLY);
    expect(localizedNotice('uncertain', 'hello', UNCERTAIN_REPLY)).toBe(UNCERTAIN_REPLY);
    expect(localizedNotice(undefined, '你好', 'try later')).toBe('try later');
  });
});
