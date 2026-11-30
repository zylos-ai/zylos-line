/**
 * Language for the notice sent when Core does not take a LINE message.
 *
 * The notice goes out exactly when Core (and so the agent) cannot handle the
 * message, so the language is read from the user's own message instead of
 * anything the agent knows. Kana is checked before Han because Japanese text
 * usually contains both. Anything else, including media placeholders, gets the
 * English text from c4.js.
 */
const NOTICES = {
  zh: {
    not_stored: '抱歉，这条消息我现在没能收下，请稍后再试。',
    uncertain: '抱歉，这条消息可能没有送到我这里。如果几分钟内没有收到回复，请再发一次。'
  },
  ja: {
    not_stored: '申し訳ありません。今はこのメッセージを受け付けられませんでした。しばらくしてからもう一度お試しください。',
    uncertain: '申し訳ありません。このメッセージが届いていない可能性があります。数分たっても返信がない場合は、もう一度送ってください。'
  },
  th: {
    not_stored: 'ขออภัย ตอนนี้ยังรับข้อความนี้ไม่ได้ กรุณาลองใหม่อีกครั้งภายหลัง',
    uncertain: 'ขออภัย ข้อความนี้อาจส่งมาไม่ถึง หากไม่ได้รับการตอบกลับภายในไม่กี่นาที กรุณาส่งใหม่อีกครั้ง'
  }
};

/** @returns {'th'|'ja'|'zh'|'en'} */
export function noticeLanguage(text) {
  const s = String(text ?? '');
  if (/[\u0E00-\u0E7F]/.test(s)) return 'th';
  if (/[\u3040-\u30FF]/.test(s)) return 'ja';
  if (/[\u4E00-\u9FFF]/.test(s)) return 'zh';
  return 'en';
}

/**
 * The notice for `outcome` in the language of `userText`; `fallback` (the
 * English text) when the language is English or the outcome is not known.
 */
export function localizedNotice(outcome, userText, fallback) {
  return NOTICES[noticeLanguage(userText)]?.[outcome] ?? fallback;
}
