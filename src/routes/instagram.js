const express = require('express');
// Tashqi API'larga timeout bilan so'rov (ilgari timeout yo'q edi — provayder osilsa webhook/yuborish osilardi, audit I-15/I-18)
const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 10000), ...opts });

const router = express.Router();
const crypto = require('crypto');
const prisma = require('../config/database');
const dealSignals = require('../services/dealSignals');
const { protect, requirePermission, requireSection, requireRole } = require('../middleware/auth')

// ── TARIF: "AI-agent (Instagram / Telegram)" ──────────────────────
// Narxlar jadvalida bu Premium imkoniyati (Boshlang'ich va Standart
// uchun "—"). Ilgari avtomatik javob beruvchi hech qanday tarif
// tekshiruvisiz ishga tushardi: yagona to'siq `instagramAiEnabled`
// sozlamasi edi, uni yoquvchi kartochka esa faqat interfeysda
// yashirilgan (hasIntegration('ai')) — ya'ni /api/instagram/ai-settings
// ga to'g'ridan-to'g'ri PATCH yuborib, Standart tarifda ham yoqib
// olish mumkin edi. Demo'da edition.js yo'q — u yerda hamma narsa ochiq.
let _edition;
try { _edition = require('../config/edition'); }
catch (e) { _edition = { hasModule: () => true }; }
const aiAgentYoqilganmi = () => _edition.hasModule('ai');

// Marshrut himoyachisi — edition.requireModule bilan bir xil javob shakli.
function requireAiAgent(req, res, next) {
  if (aiAgentYoqilganmi()) return next();
  return res.status(404).json({ message: "AI-agent bu tarifga kirmaydi" });
}


// Meta (Facebook/Instagram) X-Hub-Signature-256 signature verification for
// the native Meta-API webhook branch (body.object === 'instagram') — mirrors
// the pattern already used in src/routes/webhook.js for Lead-Ads webhooks.
// Scoped to that branch only: Wazzup-relay payloads (body.messages array)
// don't carry this header at all, so they must never be checked against it.
function verifyMetaSignature(req) {
  const signature = req.headers['x-hub-signature-256'];
  const appSecret = process.env.APP_SECRET;

  if (!appSecret) {
    if (process.env.NODE_ENV === 'production') {
      console.error('[Instagram Webhook Secure] APP_SECRET o\'rnatilmagan — signature tekshiruvi majburiy.');
      return false;
    }
    console.warn('[Instagram Webhook Secure] APP_SECRET o\'rnatilmagan — signature tekshiruvi o\'tkazib yuborildi (dev).');
    return true;
  }

  if (!signature) {
    console.error('[Instagram Webhook Secure] Signature xabari headerlarda topilmadi.');
    return false;
  }

  try {
    const elements = signature.split('=');
    const signatureHash = elements[1];

    const expectedHash = crypto
      .createHmac('sha256', appSecret)
      .update(req.rawBody || '')
      .digest('hex');

    const sigBuffer = Buffer.from(signatureHash || '', 'hex');
    const expectedBuffer = Buffer.from(expectedHash, 'hex');

    if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      console.error('[Instagram Webhook Secure] Signature mos kelmadi (Signature Mismatch).');
      return false;
    }
    return true;
  } catch (error) {
    console.error('[Instagram Webhook Secure] Imzoni tekshirishda xatolik:', error.message);
    return false;
  }
}

// Kompaniyaning O'Z kaliti ustun; env (WAZZUP_API_KEY) faqat eski
// bitta-kompaniyali o'rnatishlar uchun zaxira. (Ilgari env birinchi edi —
// ko'p kompaniyali rejimda hamma bitta Wazzup akkaunti orqali yozardi.)
function getWazzupApiKey(settings) {
  if (settings?.wazzupApiKey && settings.wazzupApiKey.trim()) return settings.wazzupApiKey.trim();
  if (settings?.instagramAccessToken && settings.instagramAccessToken.trim().length === 32) {
    return settings.instagramAccessToken.trim();
  }
  const envKey = process.env.WAZZUP_API_KEY;
  if (envKey && envKey.trim() && (!settings || settings.tenantId === 1)) return envKey.trim();
  return null;
}

// Har bir tashkilot o'z Wazzup24/Instagram webhook manzilida o'zining
// noyob Tenant.webhookToken'ini ishlatadi (Integratsiyalar sahifasida
// ko'rsatiladi) — shu orqali kelgan xabar qaysi kompaniyaga tegishli
// ekani aniqlanadi.
// SECURITY: ilgari token berilmasa yoki noto'g'ri bo'lsa ham so'rov
// jim tarzda tenant 1'ga tushirilar edi — bu shuni anglatardiki, token
// bilmagan HAR QANDAY kishi manzilni topib, tenant 1'ga soxta
// Instagram/Wazzup xabar yoki mijoz kirita olardi. Endi token DB'dagi
// biror tashkilotnikiga mos kelmasa (yoki eski, bitta-tashkilotli
// o'rnatish uchun WEBHOOK_SECRET_TOKEN'ga teng bo'lmasa), so'rov rad
// etiladi — xuddi webhook.js'dagi Make/Yuboraman tokenlari kabi.
async function resolveWebhookTenantId(token) {
  if (token) {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { webhookToken: token } });
      if (tenant) return tenant.id;
    } catch (e) {}
  }
  const legacySecret = process.env.WEBHOOK_SECRET_TOKEN;
  if (legacySecret && token === legacySecret) return 1;
  return null;
}

// Webhook Verification (Instagram/Wazzup needs this when subscribing)
router.get('/webhook/:token?', async (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  // Handle Wazzup verification ping
  if (!mode && !token && !challenge) {
    return res.status(200).send('OK');
  }

  const tenantId = await resolveWebhookTenantId(req.params.token);
  if (!tenantId) return res.sendStatus(401);
  const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
  // SECURITY: kodga yozilgan standart token ("selo-crm-verify-token") olib
  // tashlandi — u ochiq edi. Token sozlanmagan bo'lsa tasdiqlash ishlamaydi.
  const VERIFY_TOKEN = settings?.instagramVerifyToken || process.env.INSTAGRAM_VERIFY_TOKEN || null;

  if (mode && token) {
    if (VERIFY_TOKEN && mode === 'subscribe' && token === VERIFY_TOKEN) {
      console.log('WEBHOOK_VERIFIED');
      // SECURITY: challenge text/plain va faqat xavfsiz belgilar — aks holda
      // `hub.challenge=<script>...` HTML sifatida qaytib, reflected XSS bo'lardi.
      if (typeof challenge !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(challenge)) return res.sendStatus(400);
      res.status(200).type('text/plain').send(challenge);
    } else {
      res.sendStatus(403);
    }
  } else {
    res.status(400).json({ error: 'Missing mode or token' });
  }
});

// Receive messages from Instagram / Wazzup
router.post('/webhook/:token?', async (req, res) => {
  const body = req.body || {};
  const tenantId = await resolveWebhookTenantId(req.params.token);

  // Immediately respond with 200 OK to Wazzup test pings or empty bodies
  if (!body.object && (!body.messages || !Array.isArray(body.messages))) {
    return res.status(200).send('OK');
  }

  // SECURITY: token DB'dagi biror tashkilotnikiga (yoki legacy sirga) mos
  // kelmasa, so'rov shu yerda rad etiladi — soxta xabar/mijoz kiritilmaydi.
  if (!tenantId) return res.sendStatus(401);

  // Handle Wazzup Webhook Payload
  if (body.messages && Array.isArray(body.messages)) {
    // Senior implementation: fetch active Wazzup channels list to find target channel ID matching configured settings
    const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
    const WAZZUP_API_KEY = getWazzupApiKey(settings);
    let targetChannelId = null;
    let telegramChannelId = null;

    if (WAZZUP_API_KEY) {
      try {
        const channelRes = await fetchT('https://api.wazzup24.com/v3/channels', {
          headers: {
            'Authorization': `Bearer ${WAZZUP_API_KEY}`
          }
        });
        if (channelRes.ok) {
          const channels = await channelRes.json();
          if (Array.isArray(channels)) {
            const targetPageId = settings?.instagramPageId;
            const matchedChannel = channels.find(c => c.transport === 'instagram' && c.state === 'active' && c.instId === targetPageId)
              || channels.find(c => c.transport === 'instagram' && c.state === 'active' && c.plainId === 'selo.premium')
              || channels.find(c => c.transport === 'instagram' && c.state === 'active');
            
            if (matchedChannel) {
              targetChannelId = matchedChannel.channelId;
              console.log(`[Wazzup Webhook] Resolved active Instagram channel to ${matchedChannel.plainId} (ID: ${targetChannelId})`);
            }

            const matchedTgChannel = channels.find(c => (c.transport === 'telegram' || c.transport === 'tgapi') && c.state === 'active');
            if (matchedTgChannel) {
              telegramChannelId = matchedTgChannel.channelId;
              console.log(`[Wazzup Webhook] Resolved active Telegram channel to ${matchedTgChannel.plainId} (ID: ${telegramChannelId})`);
            }
          }
        }
      } catch (err) {
        console.error('[Wazzup Webhook] Error resolving active channels:', err);
      }
    }

    for (const msg of body.messages) {
      if (msg.chatType !== 'instagram' && msg.chatType !== 'instagramComment' && msg.chatType !== 'telegram') continue;

      // Prefix messageId if it is a comment
      const messageId = msg.chatType === 'instagramComment' ? `comment_${msg.messageId}` : msg.messageId;
      let text = msg.text || '';
      if ((msg.chatType === 'instagram' || msg.chatType === 'instagramComment') && msg.instPost && msg.instPost.url) {
        text += `\n\n📌 [Instagram Post: ${msg.instPost.url}]`;
      }
      const isEcho = msg.isEcho || false;
      const clientIgId = msg.chatId;

      // Extract attachment if present
      let attachmentType = null;
      let attachmentUrl = null;
      if (msg.type && msg.type !== 'text') {
        attachmentType = msg.type; // image, audio, video, document, etc.
        attachmentUrl = msg.contentUri || null;
      }

      try {
        // Find or create Client
        let client = null;
        if (msg.chatType === 'instagram' || msg.chatType === 'instagramComment') {
          client = await prisma.client.findFirst({
            where: { instagramId: clientIgId, tenantId }
          });

          if (!client) {
            let clientName = msg.contact?.name || `Instagram Izoh Lead (${clientIgId})`;
            let username = msg.contact?.username || null;

            if (username) {
              try {
                const existingClient = await prisma.client.findFirst({
                  where: { instagramUsername: username, tenantId }
                });
                if (existingClient) {
                  client = await prisma.client.update({
                    where: { id: existingClient.id },
                    data: {
                      instagramId: clientIgId,
                      name: clientName,
                      notes: msg.chatType === 'instagramComment' ? 'Instagram Comment (izoh) orqali murojaat.' : existingClient.notes
                    }
                  });
                  console.log(`[Wazzup Webhook] Re-mapped client ${client.name} (ID: ${client.id}) to new chatId: ${clientIgId}`);
                }
              } catch (findErr) {
                console.error('Error looking up client by username in Wazzup webhook:', findErr);
              }
            }

            if (!client) {
              try {
                client = await prisma.client.create({
                  data: {
                    name: clientName,
                    instagramId: clientIgId,
                    instagramUsername: username,
                    notes: msg.chatType === 'instagramComment' 
                      ? 'Instagram Comment (izoh) orqali yangi murojaat.' 
                      : 'Instagram Direct orqali yangi murojaat.',
                    tenantId
                  }
                });
              } catch (createErr) {
                if (createErr.code === 'P2002') {
                  client = await prisma.client.findFirst({
                    where: { instagramId: clientIgId, tenantId }
                  });
                } else {
                  throw createErr;
                }
              }
            }
          }
        } else if (msg.chatType === 'telegram') {
          client = await prisma.client.findFirst({
            where: { telegramId: clientIgId, tenantId }
          });

          if (!client) {
            let clientName = msg.contact?.name || `Telegram Lead (${clientIgId})`;
            let username = msg.contact?.username || null;

            if (username) {
              try {
                const existingClient = await prisma.client.findFirst({
                  where: { telegramUsername: username, tenantId }
                });
                if (existingClient) {
                  client = await prisma.client.update({
                    where: { id: existingClient.id },
                    data: {
                      telegramId: clientIgId,
                      name: clientName
                    }
                  });
                  console.log(`[Wazzup Webhook] Re-mapped client ${client.name} (ID: ${client.id}) to new Telegram chatId: ${clientIgId}`);
                }
              } catch (findErr) {
                console.error('Error looking up client by username in Wazzup webhook:', findErr);
              }
            }

            if (!client) {
              try {
                client = await prisma.client.create({
                  data: {
                    name: clientName,
                    telegramId: clientIgId,
                    telegramUsername: username,
                    notes: 'Telegram (Wazzup) orqali yangi murojaat.',
                    tenantId
                  }
                });
              } catch (createErr) {
                if (createErr.code === 'P2002') {
                  client = await prisma.client.findFirst({
                    where: { telegramId: clientIgId, tenantId }
                  });
                } else {
                  throw createErr;
                }
              }
            }
          }
        }

        // Auto-extract phone and city from incoming messages (only if they are not echo)
        if (!isEcho && text) {
          const extracted = extractClientDetails(text);
          if (extracted) {
            const clientUpdate = {};
            if (extracted.phone && !client.phone) clientUpdate.phone = extracted.phone;
            if (extracted.city && !client.city) clientUpdate.city = extracted.city;

            if (Object.keys(clientUpdate).length > 0) {
              client = await prisma.client.update({
                where: { id: client.id },
                data: clientUpdate
              });
            }
          }
        }

        // Determine sender/recipient based on isEcho
        const senderId = isEcho ? 'CRM' : clientIgId;
        const recipientId = isEcho ? clientIgId : 'CRM';

        if (msg.chatType === 'telegram') {
          let savedMsg = null;
          let isExisting = false;

          // 1. Check if message already exists by crmMessageId or messageId
          // BUG FIX: TelegramMessage'da @@unique([tenantId, messageId])
          // KOMPOZIT kalit, lekin bu yerda messageId yolg'iz maydon deb
          // so'ralgan edi — Prisma har doim PrismaClientValidationError
          // qaytarardi, natijada har bir kiruvchi Wazzup Telegram xabari
          // jimgina yo'qolib, DB'ga hech qachon yozilmasdi (webhook baribir
          // 200 qaytargani uchun sezilmagan).
          if (msg.crmMessageId) {
            savedMsg = await prisma.telegramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId: msg.crmMessageId } } });
          }
          if (!savedMsg) {
            savedMsg = await prisma.telegramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } } });
          }
          // 2. If echo, match by recent outgoing message within 60s
          if (!savedMsg && isEcho) {
            const oneMinAgo = new Date(Date.now() - 60000);
            savedMsg = await prisma.telegramMessage.findFirst({
              where: {
                clientId: client.id,
                isOutgoing: true,
                createdAt: { gte: oneMinAgo }
              },
              orderBy: { createdAt: 'desc' }
            });
          }

          if (savedMsg) {
            isExisting = true;
            savedMsg = await prisma.telegramMessage.update({
              where: { id: savedMsg.id },
              data: {
                messageId,
                text: text || savedMsg.text,
                attachmentType: attachmentType || savedMsg.attachmentType,
                attachmentUrl: attachmentUrl || savedMsg.attachmentUrl
              }
            });
          } else {
            savedMsg = await prisma.telegramMessage.create({
              data: {
                messageId,
                text,
                senderId,
                recipientId,
                timestamp: msg.dateTime ? new Date(msg.dateTime) : (msg.timestamp ? new Date(msg.timestamp * 1000) : new Date()),
                isOutgoing: isEcho,
                clientId: client.id,
                attachmentType,
                attachmentUrl
              }
            });
          }

          // Increment telegram unread count if incoming
          if (!isEcho) {
            await prisma.client.update({
              where: { id: client.id },
              data: { telegramUnreadCount: { increment: 1 } }
            });
          } else {
            // Reset to 0 since we replied
            await prisma.client.update({
              where: { id: client.id },
              data: { telegramUnreadCount: 0 }
            }).catch(err => console.error('Error resetting telegram unread count in echo webhook:', err));
          }

          // Broadcast to client-side UI only if not existing
          if (!isExisting) {
            const broadcast = req.app.get('broadcast');
            if (broadcast) {
              broadcast({
                type: 'telegram_message',
                clientId: client.id,
                tenantId,
                message: {
                  ...savedMsg,
                  timestamp: savedMsg.timestamp.toISOString()
                }
              });
            }
          }
        } else {
          let savedMsg = null;
          let isExisting = false;

          // 1. Check if message already exists by crmMessageId or messageId
          // BUG FIX: xuddi shu compound-unique muammosi InstagramMessage'da
          // ham bor edi — messageId yolg'iz maydon emas, natijada har bir
          // kiruvchi Instagram DM/izoh xatolik bilan yo'qolib ketardi.
          if (msg.crmMessageId) {
            savedMsg = await prisma.instagramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId: msg.crmMessageId } } });
          }
          if (!savedMsg) {
            savedMsg = await prisma.instagramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } } });
          }
          // 2. If echo, match by recent outgoing message within 60s
          if (!savedMsg && isEcho) {
            const oneMinAgo = new Date(Date.now() - 60000);
            savedMsg = await prisma.instagramMessage.findFirst({
              where: {
                clientId: client.id,
                isOutgoing: true,
                createdAt: { gte: oneMinAgo }
              },
              orderBy: { createdAt: 'desc' }
            });
          }

          if (savedMsg) {
            isExisting = true;
            savedMsg = await prisma.instagramMessage.update({
              where: { id: savedMsg.id },
              data: {
                messageId,
                text: text || savedMsg.text,
                attachmentType: attachmentType || savedMsg.attachmentType,
                attachmentUrl: attachmentUrl || savedMsg.attachmentUrl
              }
            });
          } else {
            savedMsg = await prisma.instagramMessage.create({
              data: {
                messageId,
                text,
                senderId,
                recipientId,
                timestamp: msg.dateTime ? new Date(msg.dateTime) : (msg.timestamp ? new Date(msg.timestamp * 1000) : new Date()),
                isOutgoing: isEcho,
                clientId: client.id,
                attachmentType,
                attachmentUrl
              }
            });
          }

          // Increment instagram unread count if incoming
          if (!isEcho) {
            await prisma.client.update({
              where: { id: client.id },
              data: { instagramUnreadCount: { increment: 1 } }
            });
          } else {
            // Reset to 0 since we replied
            await prisma.client.update({
              where: { id: client.id },
              data: { instagramUnreadCount: 0 }
            }).catch(err => console.error('Error resetting instagram unread count in echo webhook:', err));
          }

          // Broadcast to client-side UI only if not existing
          const broadcast = req.app.get('broadcast');
          if (!isExisting) {
            if (broadcast) {
              broadcast({
                type: 'instagram_message',
                clientId: client.id,
                tenantId,
                message: {
                  ...savedMsg,
                  timestamp: savedMsg.timestamp.toISOString()
                }
              });
            }

            // Selo AI avtomatik javob beruvchi — faqat mijozdan yangi,
            // hali mavjud bo'lmagan xabar kelganda ishga tushadi (fire and
            // forget, webhook javobini kutdirmaydi).
            if (!isEcho && text && text.trim() && aiAgentYoqilganmi()) {
              const { maybeAutoReplyToInstagram } = require('../services/instagramAiAssistant');
              maybeAutoReplyToInstagram({ tenantId, clientId: client.id, broadcast }).catch(e =>
                console.error('[Instagram AI] Auto-reply ishga tushmadi:', e.message)
              );
            }
          }
        }
      } catch (err) {
        console.error('Error processing Wazzup message:', err);
      }
    }
    return res.status(200).send('EVENT_RECEIVED');
  }

  // Handle Meta API Webhook Payload
  if (body.object === 'instagram') {
    // SECURITY: unlike the Wazzup-relay branch above, this is the native
    // Meta-API webhook — it must carry a valid X-Hub-Signature-256 HMAC
    // proving the request really came from Meta, same as webhook.js's
    // Lead-Ads webhook already enforces.
    if (!verifyMetaSignature(req)) {
      return res.sendStatus(401);
    }
    for (const entry of body.entry) {
      if (entry.messaging) {
        for (const webhookEvent of entry.messaging) {
          const senderId = webhookEvent.sender.id;
          const recipientId = webhookEvent.recipient.id;

          if (webhookEvent.message && (webhookEvent.message.text || webhookEvent.message.attachments)) {
            const messageId = webhookEvent.message.mid;
            const text = webhookEvent.message.text || '';
            const isEcho = webhookEvent.message.is_echo || false;

            // Determine if the message is outgoing (sent by our page) or incoming (sent by the client)
            const isOutgoing = isEcho;
            const clientIgId = isOutgoing ? recipientId : senderId;

            // Handle attachments (images, voice notes/audio, etc.)
            let attachmentType = null;
            let attachmentUrl = null;
            if (webhookEvent.message.attachments && webhookEvent.message.attachments.length > 0) {
              const attachment = webhookEvent.message.attachments[0];
              attachmentType = attachment.type; // image, audio, video, file
              if (attachment.payload && attachment.payload.url) {
                attachmentUrl = attachment.payload.url;
              }
            }

            try {
              // Try to find if client exists
              let client = await prisma.client.findFirst({
                where: { instagramId: clientIgId, tenantId }
              });

              // If client exists but doesn't have instagramUsername, fetch and update it
              if (client && !client.instagramUsername) {
                const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
                const PAGE_ACCESS_TOKEN = settings?.instagramAccessToken || process.env.META_PAGE_ACCESS_TOKEN;
                if (PAGE_ACCESS_TOKEN) {
                  try {
                    const profileRes = await fetchT(`https://graph.facebook.com/v19.0/${clientIgId}?fields=username,name&access_token=${PAGE_ACCESS_TOKEN}`);
                    const profileData = await profileRes.json();
                    if (profileData && profileData.username) {
                      client = await prisma.client.update({
                        where: { id: client.id },
                        data: {
                          name: profileData.name || profileData.username,
                          instagramUsername: profileData.username
                        }
                      });
                    }
                  } catch (profileErr) {
                    console.error('Error updating instagram profile:', profileErr);
                  }
                }
              }

              // If not, fetch Meta Profile and check if client already exists by Username to prevent duplicates when switching accounts
              if (!client) {
                const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
                const PAGE_ACCESS_TOKEN = settings?.instagramAccessToken || process.env.META_PAGE_ACCESS_TOKEN;

                let username = null;
                let clientName = `Instagram Lead (${clientIgId})`;

                if (PAGE_ACCESS_TOKEN) {
                  try {
                    const profileRes = await fetchT(`https://graph.facebook.com/v19.0/${clientIgId}?fields=username,name&access_token=${PAGE_ACCESS_TOKEN}`);
                    const profileData = await profileRes.json();
                    if (profileData && profileData.username) {
                      username = profileData.username;
                      clientName = profileData.name || profileData.username;

                      // Check if client with this username already exists in our CRM
                      const existingClient = await prisma.client.findFirst({
                        where: { instagramUsername: username, tenantId }
                      });

                      if (existingClient) {
                        client = await prisma.client.update({
                          where: { id: existingClient.id },
                          data: {
                            instagramId: clientIgId,
                            name: clientName
                          }
                        });
                        console.log(`[Instagram Webhook] Re-mapped client ${client.name} (ID: ${client.id}) to new ID: ${clientIgId}`);
                      }
                    }
                  } catch (profileErr) {
                    console.error('Error fetching instagram profile:', profileErr);
                  }
                }

                // If still no client found/mapped, create a new one
                if (!client) {
                  const previewText = text ? text.substring(0, 50) : `[${attachmentType || 'Fayl'}]`;
                  client = await prisma.client.create({
                    data: {
                      tenantId,
                      name: clientName,
                      instagramId: clientIgId,
                      instagramUsername: username,
                      notes: `Instagram orqali yangi murojaat. Xabar: "${previewText}..."`
                    }
                  });
                }
              }

              // Redelivery-dedup guard: Meta retries webhook deliveries, and
              // this upsert alone can't tell us whether this messageId was
              // genuinely new — checked explicitly so the AI auto-reply
              // below never fires twice for the same incoming message.
              // BUG FIX: same tenantId+messageId compound-unique issue as
              // the Wazzup branch above — a bare messageId is not a valid
              // unique key, so this native Meta webhook path also threw on
              // every message and never persisted anything.
              const existingMsg = await prisma.instagramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } } });
              const isNewMessage = !existingMsg;

              // Save the message
              const savedMsg = await prisma.instagramMessage.upsert({
                where: { tenantId_messageId: { tenantId, messageId } },
                update: {
                  text,
                  attachmentType,
                  attachmentUrl
                },
                create: {
                  tenantId,
                  messageId,
                  text,
                  senderId,
                  recipientId,
                  timestamp: new Date(webhookEvent.timestamp),
                  isOutgoing,
                  clientId: client.id,
                  attachmentType,
                  attachmentUrl
                }
              });

              // Increment instagram unread count if incoming
              if (!isOutgoing) {
                await prisma.client.update({
                  where: { id: client.id },
                  data: { instagramUnreadCount: { increment: 1 } }
                });
              } else {
                // Reset to 0 since we replied
                await prisma.client.update({
                  where: { id: client.id },
                  data: { instagramUnreadCount: 0 }
                }).catch(err => console.error('Error resetting instagram unread count in Meta echo webhook:', err));
              }

              // Real-time WebSocket broadcast
              const broadcast = req.app.get('broadcast');
              if (broadcast) {
                broadcast({
                  type: 'instagram_message',
                  clientId: client.id,
                  tenantId,
                  message: {
                    ...savedMsg,
                    timestamp: savedMsg.timestamp.toISOString()
                  }
                });
              }

              // Selo AI avtomatik javob beruvchi — faqat mijozdan yangi,
              // hali mavjud bo'lmagan xabar kelganda ishga tushadi (fire and
              // forget, webhook javobini kutdirmaydi). Ilgari faqat
              // Wazzup-relay filialida ulangan edi; native Meta-API
              // filialida ham xuddi shu dedup himoyasi bilan ishga tushiriladi.
              if (!isOutgoing && isNewMessage && text && text.trim() && aiAgentYoqilganmi()) {
                const { maybeAutoReplyToInstagram } = require('../services/instagramAiAssistant');
                maybeAutoReplyToInstagram({ tenantId, clientId: client.id, broadcast }).catch(e =>
                  console.error('[Instagram AI] Auto-reply ishga tushmadi:', e.message)
                );
              }

            } catch (err) {
              console.error('Error saving instagram message:', err);
            }
          }
        }
      }
    }
    res.status(200).send('EVENT_RECEIVED');
  } else {
    res.status(200).send('OK');
  }
});

// GET /api/instagram/clients
router.get('/clients', protect, requireSection('instagram'), async (req, res) => {
  try {
    const clients = await prisma.client.findMany({
      where: { instagramId: { not: null }, tenantId: req.user.tenantId },
      include: {
        messages: {
          orderBy: { timestamp: 'desc' },
          take: 1
        }
      },
      orderBy: { updatedAt: 'desc' },
      take: 3000 // safety cap — this list only grows over time otherwise
    });
    res.json(clients);
  } catch (error) {
    console.error('Error fetching instagram clients:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/instagram/messages/:clientId
router.get('/messages/:clientId', protect, requireSection('instagram'), async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const client = await prisma.client.findFirst({ where: { id: clientId, tenantId: req.user.tenantId } });
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Reset unread count when opening the chat
    await prisma.client.update({
      where: { id: clientId },
      data: { instagramUnreadCount: 0 }
    }).catch(err => console.error('Error resetting unread count:', err));

    // Fetch the most recent 500 messages (long-running chats can otherwise
    // grow to thousands of rows, slowing this endpoint down over time),
    // then reverse back to chronological order for the client.
    const messages = await prisma.instagramMessage.findMany({
      where: { clientId, tenantId: req.user.tenantId },
      orderBy: { timestamp: 'desc' },
      take: 500
    });
    res.json(messages.reverse());
  } catch (error) {
    console.error('Error fetching instagram messages:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Chiquvchi Instagram xabarini yuborish — operator UI'dan ham, Selo AI
// avtomatik javob beruvchisidan ham shu funksiya orqali yuboriladi, shuning
// uchun tenant izolyatsiyasi va Wazzup/Meta yuborish logikasi bitta joyda.
// SECURITY: avval bu logika to'g'ridan-to'g'ri route ichida edi va
// `companySettings.findFirst()` (tenantId'siz) hamda `client.findUnique`
// (tenantId'siz) ishlatardi — ya'ni istalgan tashkilot boshqa tashkilotning
// Wazzup kaliti bilan, boshqa tashkilotning mijoziga xabar yubora olardi.
async function sendInstagramMessageCore({ tenantId, clientId, text, attachmentUrl, attachmentType, senderId = 'CRM', isAiGenerated = false }) {
  const client = await prisma.client.findFirst({ where: { id: Number(clientId), tenantId } });
  if (!client || !client.instagramId) {
    return { status: 404, body: { error: 'Client or Instagram ID not found' } };
  }

  const recipientId = client.instagramId;
  const settings = await prisma.companySettings.findFirst({ where: { tenantId } });

  // Bu mijoz bilan suhbat Umnico orqali boshlangan bo'lsa, javob ham shu
  // orqali yuboriladi (Wazzup bilan aralashtirib yubormaslik uchun).
  if (client.umnicoLeadId && settings?.umnicoApiToken) {
    try {
      const { sendUmnicoMessage } = require('./umnico');
      await sendUmnicoMessage({ tenantId, clientId: client.id, text });
      const savedMsg = await prisma.instagramMessage.create({
        data: {
          tenantId,
          messageId: `umnico_out_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          text: text || null,
          senderId,
          recipientId,
          timestamp: new Date(),
          isOutgoing: true,
          clientId: client.id,
          attachmentType: attachmentType || null,
          attachmentUrl: attachmentUrl || null,
          isAiGenerated
        }
      });
      if (!isAiGenerated) dealSignals.markFirstResponse({ tenantId, clientId: client.id, via: 'message' }).catch(() => {}); // operator javobi — lid taymeri to'xtaydi
      await prisma.client.update({ where: { id: client.id }, data: { instagramUnreadCount: 0 } }).catch(() => {});
      return { status: 200, body: savedMsg, clientId: client.id };
    } catch (umnicoErr) {
      console.error('[Umnico Send] Xato:', umnicoErr.message);
      return { status: 400, body: { error: umnicoErr.message } };
    }
  }

  const WAZZUP_API_KEY = getWazzupApiKey(settings);

  // 1. If Wazzup API Key is present, send via Wazzup
  if (WAZZUP_API_KEY) {
    const messageId = `out_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const savedMsg = await prisma.instagramMessage.create({
      data: {
        tenantId,
        messageId,
        text: text || null,
        senderId,
        recipientId,
        timestamp: new Date(),
        isOutgoing: true,
        clientId: client.id,
        attachmentType: attachmentType || null,
        attachmentUrl: attachmentUrl || null,
        isAiGenerated
      }
    });
    if (!isAiGenerated) dealSignals.markFirstResponse({ tenantId, clientId: client.id, via: 'message' }).catch(() => {}); // operator javobi — lid taymeri to'xtaydi

    try {
      const channelRes = await fetchT('https://api.wazzup24.com/v3/channels', {
        headers: { 'Authorization': `Bearer ${WAZZUP_API_KEY}` }
      });
      const channels = await channelRes.json();

      const targetPageId = settings?.instagramPageId;
      const igChannel = channels.find(c => c.transport === 'instagram' && c.state === 'active' && c.instId === targetPageId)
        || channels.find(c => c.transport === 'instagram' && c.state === 'active' && c.plainId === 'selo.premium')
        || channels.find(c => c.transport === 'instagram' && c.state === 'active')
        || channels[0];

      if (!igChannel) {
        await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
        return { status: 400, body: { error: 'Faol Wazzup Instagram kanali topilmadi.' } };
      }

      const isCommentThread = (client.notes && client.notes.toLowerCase().includes('comment'))
        || (client.notes && client.notes.toLowerCase().includes('izoh'))
        || (recipientId && recipientId.startsWith('comment_'));
      const targetChatType = isCommentThread ? 'instagramComment' : 'instagram';

      const wazzupPayload = {
        channelId: igChannel.channelId,
        chatId: recipientId,
        chatType: targetChatType,
        crmMessageId: messageId
      };
      if (attachmentUrl) {
        wazzupPayload.contentUri = attachmentUrl;
        if (text) wazzupPayload.text = text;
      } else {
        wazzupPayload.text = text;
      }

      const sendRes = await fetchT('https://api.wazzup24.com/v3/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${WAZZUP_API_KEY}` },
        body: JSON.stringify(wazzupPayload)
      });

      const sendResult = await sendRes.json();
      if (sendRes.status >= 400 || (sendResult && sendResult.error)) {
        console.error('Wazzup API Error:', sendResult);
        await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
        return { status: 400, body: { error: (sendResult && sendResult.error) || 'Wazzup API Error' } };
      }

      await prisma.client.update({ where: { id: client.id }, data: { instagramUnreadCount: 0 } })
        .catch(err => console.error('Error resetting unread count:', err));

      return { status: 200, body: savedMsg, clientId: client.id };
    } catch (apiErr) {
      console.error('Failed to send via Wazzup API:', apiErr);
      await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
      return { status: 500, body: { error: apiErr.message || 'Failed to connect to Wazzup API' } };
    }
  }

  // 2. Fallback to Meta API if Wazzup is not configured
  const PAGE_ACCESS_TOKEN = (settings?.instagramAccessToken && settings.instagramAccessToken.length > 32) ? settings.instagramAccessToken : process.env.META_PAGE_ACCESS_TOKEN;

  const messageId = `out_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const savedMsg = await prisma.instagramMessage.create({
    data: { tenantId, messageId, text, senderId, recipientId, timestamp: new Date(), isOutgoing: true, clientId: client.id, isAiGenerated }
  });
  if (!isAiGenerated) dealSignals.markFirstResponse({ tenantId, clientId: client.id, via: 'message' }).catch(() => {}); // operator javobi — lid taymeri to'xtaydi

  if (PAGE_ACCESS_TOKEN) {
    try {
      const response = await fetchT(`https://graph.facebook.com/v19.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { id: recipientId }, message: { text } })
      });
      const result = await response.json();
      if (result.error) {
        console.error('Meta API Error:', result.error);
        await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
        return { status: 400, body: { error: result.error.message || 'Meta API Error', details: result.error } };
      }
    } catch (apiErr) {
      console.error('Failed to send to Meta API:', apiErr);
      await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
      return { status: 500, body: { error: apiErr.message || 'Failed to connect to Meta API' } };
    }
  } else {
    await prisma.instagramMessage.delete({ where: { id: savedMsg.id } });
    return { status: 400, body: { error: 'Instagram Access Token topilmadi. Sozlamalarni tekshiring.' } };
  }

  await prisma.client.update({ where: { id: client.id }, data: { instagramUnreadCount: 0 } })
    .catch(err => console.error('Error resetting unread count:', err));

  return { status: 200, body: savedMsg, clientId: client.id };
}

const { generateRealisticClientReply } = require('../utils/aiChatResponder');

// POST /api/instagram/messages
router.post('/messages', protect, requireSection('instagram'), requirePermission('instagram.send'), async (req, res) => {
  try {
    const { clientId, text, attachmentUrl, attachmentType } = req.body;
    const result = await sendInstagramMessageCore({
      tenantId: req.user.tenantId, clientId, text, attachmentUrl, attachmentType
    });

    if (result.status === 200) {
      const broadcast = req.app.get('broadcast');
      if (broadcast) {
        broadcast({
          type: 'instagram_message',
          clientId: result.clientId,
          tenantId: req.user.tenantId,
          message: { ...result.body, timestamp: result.body.timestamp.toISOString() }
        });
      }

      // Demo: soxta mijoz javobi — faqat DEMO_SIMULATION=true bo'lsa
      // (src/config/demo.js). Haqiqiy tizimda mijoz aytmagan gap saqlanmaydi.
      if (require('../config/demo').isDemoSimulation()) setTimeout(async () => {
        try {
          const client = await prisma.client.findUnique({ where: { id: result.clientId } });
          if (!client) return;

          const replyText = generateRealisticClientReply(text, client.name);
          const replyTime = new Date();
          const incomingMsg = await prisma.instagramMessage.create({
            data: {
              tenantId: req.user.tenantId,
              messageId: 'ig_sim_' + Date.now(),
              text: replyText,
              senderId: client.instagramId || 'ig_user_' + client.id,
              recipientId: 'page_selo',
              timestamp: replyTime,
              isOutgoing: false,
              clientId: client.id,
              createdAt: replyTime
            }
          });

          await prisma.client.update({
            where: { id: client.id },
            data: { instagramUnreadCount: { increment: 1 } }
          }).catch(() => {});

          if (broadcast) {
            broadcast({
              type: 'instagram_message',
              clientId: client.id,
              tenantId: req.user.tenantId,
              message: { ...incomingMsg, timestamp: incomingMsg.timestamp.toISOString() }
            });
          }
        } catch (simErr) {
          console.warn('Instagram AI reply simulation warning:', simErr.message);
        }
      }, 1200);
    }
    res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Error sending instagram message:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── Selo AI Instagram Yordamchisi sozlamalari (Integratsiyalar sahifasi) ──
router.get('/ai-settings', protect, requireAiAgent, requireRole('admin'), async (req, res) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({
      instagramAiEnabled: settings?.instagramAiEnabled || false,
      instagramAiPrompt: settings?.instagramAiPrompt || ''
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/ai-settings', protect, requireAiAgent, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Faqat administrator sozlashi mumkin' });
    const { instagramAiEnabled, instagramAiPrompt } = req.body;
    const data = {};
    if (instagramAiEnabled !== undefined) data.instagramAiEnabled = !!instagramAiEnabled;
    if (instagramAiPrompt !== undefined) data.instagramAiPrompt = String(instagramAiPrompt).slice(0, 4000);

    const existing = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } });
    const updated = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({
      instagramAiEnabled: updated?.instagramAiEnabled || false,
      instagramAiPrompt: updated?.instagramAiPrompt || ''
    });
  } catch (error) {
    console.error('Error saving Instagram AI settings:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Helper: Auto-extract Phone & City from chat message text
function extractClientDetails(text) {
  if (!text) return null;
  const lowerText = text.toLowerCase();
  const updates = {};

  // 1. Phone Extraction (Uzbek format phone numbers, e.g. +998901234567, 901234567, 90 123 45 67)
  const phoneRegex = /(?:\+?998)?\s?\(?\d{2}\)?\s?\d{3}\s?\d{2}\s?\d{2}/;
  const match = text.match(phoneRegex);
  if (match) {
    let clean = match[0].replace(/[^\d]/g, '');
    if (clean.length === 9) {
      clean = '+998' + clean;
    } else if (clean.length === 12 && clean.startsWith('998')) {
      clean = '+' + clean;
    }
    if (clean.startsWith('+998') && clean.length === 13) {
      updates.phone = clean;
    }
  }

  // 2. City Extraction
  const cityMappings = [
    { keys: ['tashkent', 'toshkent'], name: 'Toshkent' },
    { keys: ['samarqand', 'samarkand'], name: 'Samarqand' },
    { keys: ['buxoro', 'bukhara'], name: 'Buxoro' },
    { keys: ['qarshi', 'karshi'], name: 'Qarshi' },
    { keys: ['namangan'], name: 'Namangan' },
    { keys: ['andijon', 'andijan'], name: 'Andijon' },
    { keys: ['farg', 'fergana'], name: 'Farg\'ona' },
    { keys: ['nukus'], name: 'Nukus' },
    { keys: ['jizzax', 'jizzakh'], name: 'Jizzax' },
    { keys: ['guliston'], name: 'Guliston' },
    { keys: ['termiz'], name: 'Termiz' },
    { keys: ['navoiy', 'navoi'], name: 'Navoiy' },
    { keys: ['urganch', 'urgench'], name: 'Urganch' },
    { keys: ['kokand', 'qo\'qon'], name: 'Qo\'qon' },
    { keys: ['chirchiq'], name: 'Chirchiq' },
    { keys: ['xiva', 'khiva'], name: 'Xiva' },
    { keys: ['marg'], name: 'Marg\'ilon' }
  ];

  for (const mapping of cityMappings) {
    if (mapping.keys.some(key => lowerText.includes(key))) {
      updates.city = mapping.name;
      break;
    }
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

const fs = require('fs');
const path = require('path');

// POST /api/instagram/upload-base64
router.post('/upload-base64', protect, requireSection('instagram'), async (req, res) => {
  try {
    const { base64Data, fileName, mimeType } = req.body;
    if (!base64Data) {
      return res.status(400).json({ error: 'Fayl ma\'lumotlari (base64) topilmadi' });
    }

    // Convert base64 to buffer
    const buffer = Buffer.from(base64Data, 'base64');
    
    // Ensure public/uploads directory exists
    const uploadsDir = require('../config/persistentDir').UPLOADS_DIR;
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    // Generate a unique file name. Faqat xavfsiz kengaytmalarga ruxsat —
    // aks holda .html/.svg kabi fayllar yuklab, keyin ularga to'g'ridan-to'g'ri
    // havola orqali kirilsa stored-XSS xavfi tug'iladi.
    const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.mp3', '.ogg', '.mp4', '.doc', '.docx'];
    let ext = path.extname(fileName || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) ext = '.jpg';
    // SECURITY: mazmun kengaytmaga mos bo'lishi shart (ichida HTML bo'lgan
    // "rasm.jpg" o'tmaydi). Nom taxmin qilib bo'lmaydigan UUID — fayl
    // tashqi xizmat (Wazzup) yuklab olishi uchun ochiq URL'da turadi,
    // shuning uchun manzilning o'zi maxfiy bo'lishi kerak (ilgari
    // vaqt + 0..9999 edi, ya'ni ketma-ket sanab topish mumkin edi).
    if (!require('../utils/fileSniff').matchesExtension(buffer, ext)) {
      return res.status(400).json({ error: 'Fayl turi kengaytmasiga mos emas' });
    }
    const newFileName = `inst_${require('crypto').randomUUID()}${ext}`;
    const filePath = path.join(uploadsDir, newFileName);

    fs.writeFileSync(filePath, buffer);

    // Host sarlavhasiga tayanmaslik uchun PUBLIC_BASE_URL afzal (sarlavhani
    // so'rov yuboruvchi o'zgartira oladi — saqlanadigan URL buzilmasin).
    const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const fileUrl = `${baseUrl}/uploads/${newFileName}`;
    res.json({ fileUrl });
  } catch (error) {
    console.error('Error uploading base64 file:', error);
    res.status(500).json({ error: 'Fayl yuklashda xatolik yuz berdi' });
  }
});


// F-16: chat sahifasidan mijoz kartasini tahrirlash — maydon turi va
// uzunligi cheklanadi (ism ichidagi < > olib tashlanadi). undefined —
// maydon yuborilmagan; null — tur noto'g'ri (400).
function _chatClientField(v, max, stripTags) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  let s = String(v).trim();
  if (stripTags) s = s.replace(/[<>]/g, '');
  return s.slice(0, max);
}

// POST /api/instagram/update-client
// F-16: mijozni tahrirlash uchun /api/clients PATCH bilan bir xil
// "clients.edit" ruxsati talab qilinadi.
router.post('/update-client', protect, requireSection('instagram'), requirePermission('clients.edit'), async (req, res) => {
  try {
    const clientId = Number(req.body.clientId);
    if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: 'clientId majburiy' });
    const name = _chatClientField(req.body.name, 200, true);
    const phone = _chatClientField(req.body.phone, 50);
    const email = _chatClientField(req.body.email, 200);
    const city = _chatClientField(req.body.city, 100);
    const notes = _chatClientField(req.body.notes, 5000);
    if ([name, phone, email, city, notes].includes(null)) {
      return res.status(400).json({ error: "Maydon turi noto'g'ri" });
    }

    const existing = await prisma.client.findFirst({ where: { id: clientId, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: 'Client not found' });

    const client = await prisma.client.update({
      where: { id: clientId },
      data: {
        // Ism bo'sh/yuborilmagan bo'lsa eskisi qoladi (ilgari undefined edi — xuddi shunday).
        ...(name ? { name } : {}),
        phone: phone || null,
        email: email || null,
        city: city || null,
        notes: notes || null
      }
    });

    res.json(client);
  } catch (error) {
    console.error('Error updating client:', error);
    res.status(500).json({ error: 'Mijoz ma\'lumotlarini saqlashda xatolik yuz berdi' });
  }
});

// POST /api/instagram/iframe-url
// Wazzup iframe ham Instagram, ham Telegram sahifasidan chaqiriladi —
// bo'lim ruxsati chatType bo'yicha tekshiriladi (faqat Telegram'ga ruxsati
// bor operator ham o'z chatini ocha olsin).
router.post('/iframe-url', protect, (req, res, next) =>
  requireSection(req.body?.chatType === 'telegram' ? 'telegram' : 'instagram')(req, res, next), async (req, res) => {
  try {
    const { clientId, chatType } = req.body;
    if (!clientId) {
      return res.status(400).json({ error: 'clientId is required' });
    }

    const client = await prisma.client.findFirst({
      where: { id: Number(clientId), tenantId: req.user.tenantId }
    });

    if (!client) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    const WAZZUP_API_KEY = getWazzupApiKey(settings);

    if (!WAZZUP_API_KEY) {
      return res.status(400).json({ error: 'Wazzup API Key not configured' });
    }

    const chatId = chatType === 'telegram' ? client.telegramId : client.instagramId;
    if (!chatId) {
      return res.status(400).json({ error: 'Client has no chatId for ' + chatType });
    }

    const user = await prisma.user.findUnique({
      where: { id: Number(req.userId) }
    });
    const userName = user?.fullName || user?.email || 'Manager';

    const payload = {
      user: {
        id: req.userId.toString(),
        name: userName
      },
      scope: 'card',
      filter: [
        {
          chatType: chatType === 'telegram' ? 'telegram' : 'instagram',
          chatId: chatId
        }
      ],
      activeChat: {
        chatType: chatType === 'telegram' ? 'telegram' : 'instagram',
        chatId: chatId
      }
    };

    const wazzupRes = await fetchT('https://api.wazzup24.com/v3/iframe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${WAZZUP_API_KEY}`
      },
      body: JSON.stringify(payload)
    });

    if (wazzupRes.ok) {
      const data = await wazzupRes.json();
      res.json({ url: data.url });
    } else {
      const errorText = await wazzupRes.text();
      console.error('Wazzup Iframe API Error:', wazzupRes.status, errorText);
      res.status(500).json({ error: 'Failed to fetch iframe URL from Wazzup' });
    }
  } catch (error) {
    console.error('Error generating iframe URL:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.sendInstagramMessageCore = sendInstagramMessageCore;
module.exports = router;
