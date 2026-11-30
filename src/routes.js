import express from 'express';
import { findAccountByPath, getAccounts, getConfig } from './lib/config.js';
import { verifyLineSignature } from './lib/signature.js';
import { EventDedupeStore } from './lib/event-dedupe.js';
import { ReplyTokenStore } from './lib/reply-token-store.js';
import { buildEndpoint, formatMessage, lineSourceType, lineTargetId, parseEndpoint } from './lib/format.js';
import { decideInboundAccess } from './lib/access.js';
import { downloadLineMessageContent, isSafeLineMessageId } from './lib/media.js';
import { localizedNotice } from './lib/notice-text.js';
import { sendContent } from '../scripts/send.js';

function requestPath(req) {
  return req.path || req.originalUrl?.split('?')[0] || '';
}

function safeJsonParse(rawBody) {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
}

const MEDIA_MESSAGE_TYPES = new Set(['image', 'video', 'audio', 'file']);
const NOTICE_COOLDOWN_MS = 5 * 60 * 1000;

function eventText(event) {
  if (event.type !== 'message') return '';
  if (event.message?.type === 'text') return event.message.text || '';
  return '';
}

function stickerPlaceholder(message = {}) {
  const keywords = Array.isArray(message.keywords) ? message.keywords.filter(Boolean) : [];
  if (keywords.length > 0) return `[Sticker: ${keywords.join(', ')}]`;
  const ids = [message.packageId, message.stickerId].filter(Boolean).join('/');
  return ids ? `[Sticker ${ids}]` : '[Sticker]';
}

function locationPlaceholder(message = {}) {
  const label = [message.title, message.address].filter(Boolean).join(' — ');
  const lat = message.latitude;
  const lon = message.longitude;
  const coords = (typeof lat === 'number' && typeof lon === 'number') ? `(${lat}, ${lon})` : '';
  const inner = [label, coords].filter(Boolean).join(' ');
  return inner ? `[Location: ${inner}]` : '[Location]';
}

function eventPlaceholder(event) {
  if (event.type !== 'message') return '';
  if (event.message?.type === 'text') return event.message.text || '';
  if (MEDIA_MESSAGE_TYPES.has(event.message?.type)) return `<media:${event.message.type}>`;
  if (event.message?.type === 'sticker') return stickerPlaceholder(event.message);
  if (event.message?.type === 'location') return locationPlaceholder(event.message);
  return '';
}

export function registerRoutes(app, deps = {}) {
  const {
    internalToken = '',
    sendToC4 = () => {},
    replyTokenStore = new ReplyTokenStore(),
    eventDedupeStore = new EventDedupeStore({ ttlMs: getConfig().webhookDedupTtlMs }),
    decideAccess = decideInboundAccess,
    downloadMedia = downloadLineMessageContent,
    sendNotice = (endpoint, text) => sendContent(endpoint, text),
    noticeCooldownMs = NOTICE_COOLDOWN_MS,
    now = Date.now,
    logger = console
  } = deps;

  // Tell the LINE user when the agent will not answer (reply token first, then
  // push), at most once per conversation per cooldown: in a group every member
  // message is forwarded, so a Core outage must not answer each one.
  const noticeSentAt = new Map();
  const notifyUser = (endpoint, text) => {
    const { account, targetId } = parseEndpoint(endpoint);
    const key = `${account}:${targetId}`;
    const at = now();
    if (at - (noticeSentAt.get(key) ?? -Infinity) < noticeCooldownMs) {
      logger.debug?.(`[line] notice to ${key} suppressed (cooldown)`);
      return;
    }
    for (const [k, t] of noticeSentAt) if (at - t >= noticeCooldownMs) noticeSentAt.delete(k);
    noticeSentAt.set(key, at);
    Promise.resolve()
      .then(() => sendNotice(endpoint, text))
      .catch((err) => logger.warn?.(`[line] failed to send notice: ${err.message}`));
  };

  app.get('/health', (req, res) => {
    const cfg = getConfig();
    let accounts = [];
    try {
      accounts = getAccounts(cfg);
    } catch (err) {
      return res.status(500).json({ status: 'error', error: err.message });
    }
    res.json({
      status: 'ok',
      service: 'zylos-line',
      uptime: Math.floor(process.uptime()),
      enabled: !!cfg.enabled,
      accountCount: accounts.length,
      hasDefaultCredentials: !!(cfg.channelAccessToken && cfg.channelSecret),
      dmPolicy: cfg.dmPolicy || 'owner',
      groupPolicy: cfg.groupPolicy || 'allowlist'
    });
  });

  app.use('/internal/record-outgoing', express.json());
  app.post('/internal/record-outgoing', (req, res) => {
    if (!internalToken || req.headers['x-internal-token'] !== internalToken) {
      return res.status(403).json({ error: 'unauthorized' });
    }
    res.json({ ok: true });
  });

  for (const account of getAccounts()) {
    app.get(account.webhookPath, (req, res) => {
      res.json({
        ok: true,
        service: 'zylos-line',
        accountId: account.id,
        note: 'LINE verification uses signed POST with events:[]; GET is health-only.'
      });
    });

    app.post(account.webhookPath, express.raw({ type: '*/*', limit: getConfig().requestMaxBytes }), async (req, res) => {
      const cfg = getConfig();
      if (!cfg.enabled) return res.status(503).json({ error: 'disabled' });

      const selected = findAccountByPath(requestPath(req), cfg);
      if (!selected) return res.status(404).json({ error: 'unknown webhook path' });
      if (!selected.channelSecret) return res.status(503).json({ error: 'missing channelSecret' });

      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      const signature = req.headers['x-line-signature'];
      if (!verifyLineSignature(rawBody, signature, selected.channelSecret)) {
        return res.status(401).json({ error: 'invalid signature' });
      }

      const payload = safeJsonParse(rawBody);
      if (!payload || !Array.isArray(payload.events)) {
        return res.status(400).json({ error: 'invalid LINE webhook body' });
      }

      for (const event of payload.events) {
        if (eventDedupeStore.seen(selected.id, event.webhookEventId)) continue;
        const text = eventPlaceholder(event);
        if (!text) continue;

        const type = lineSourceType(event.source);
        const targetId = lineTargetId(event.source);
        if (!targetId) continue;

        const access = decideAccess({
          config: cfg,
          accountId: selected.id,
          event,
          text
        });
        if (access.notification) {
          sendToC4('line', access.notification.endpoint, access.notification.content);
        }
        if (!access.allowed) {
          logger.debug?.(`[line] dropped ${type} event: ${access.reason}`);
          continue;
        }

        let filePath = '';
        let messageText = text;
        if (MEDIA_MESSAGE_TYPES.has(event.message?.type)) {
          if (!isSafeLineMessageId(event.message?.id)) {
            logger.warn?.('[line] dropped media event with invalid message id');
            continue;
          }
          try {
            const media = await downloadMedia({
              messageId: event.message.id,
              channelAccessToken: selected.channelAccessToken,
              config: cfg
            });
            filePath = media.filePath;
          } catch (err) {
            logger.warn?.(`[line] failed to download media: ${err.message}`);
            // Don't silently drop — forward a descriptive placeholder so the
            // agent is aware and can tell the user (vs. the message vanishing).
            const tooBig = /size limit/i.test(err.message || '');
            const reason = tooBig
              ? `too large (over the ${cfg.mediaMaxMb} MB limit)`
              : 'could not be downloaded';
            messageText = `[${event.message.type} ${reason}]`;
          }
        }

        const replyKey = replyTokenStore.create({
          accountId: selected.id,
          targetId,
          replyToken: event.replyToken,
          ttlMs: cfg.replyTokenTtlMs
        });
        const endpoint = buildEndpoint(targetId, {
          type,
          accountId: selected.id,
          userId: event.source?.userId,
          replyKey
        });
        const content = formatMessage(type, event.source?.userId || 'unknown', messageText, { groupName: targetId, filePath });
        sendToC4('line', endpoint, content, {
          onNotice: (text, outcome) => notifyUser(endpoint, localizedNotice(outcome, messageText, text))
        });
      }

      res.json({ ok: true });
    });
  }
}

export function createApp(deps = {}) {
  const app = express();
  registerRoutes(app, deps);
  return app;
}
