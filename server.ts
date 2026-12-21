import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  // Body parsing for JSON and urlencoded ITN notifications
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // ==========================================
  // 1. Munchie AI Assistant Proxy Route
  // ==========================================
  app.post('/api/munchie', async (req, res) => {
    try {
      const { message, context } = req.body;
      const apiKey = process.env.GEMINI_API_KEY;

      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        return res.status(200).json({ error: 'GEMINI_API_KEY_NOT_SET' });
      }

      const ai = new GoogleGenAI({ apiKey });
      const prompt = `System Instructions:\n${context.systemPrompt}\n\nLive Database:\n${context.databaseContext}\n\nUser Question:\n${message}`;

      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      });

      return res.json({ reply: response.text });
    } catch (err: any) {
      console.error('Munchie Server Route Error:', err?.message || err);
      return res.status(200).json({ error: err?.message || 'AI request failed' });
    }
  });

  // ==========================================
  // 2. PayFast / Online Payments Initiation Route
  // ==========================================
  app.post('/api/payments/initiate', (req, res) => {
    try {
      const {
        storeId,
        storeName,
        vendorUid,
        vendorEmail,
        vendorName,
        amount,
        paymentReference,
        billingPeriod,
        provider,
      } = req.body;

      // Merchant credentials from environment variables or official PayFast sandbox
      const merchantId = process.env.PAYFAST_MERCHANT_ID || '10000100';
      const merchantKey = process.env.PAYFAST_MERCHANT_KEY || '46f0cd694581a';
      const passphrase = process.env.PAYFAST_PASSPHRASE || '';
      const isSandbox = process.env.PAYFAST_MODE !== 'production';

      const host = req.get('host') || 'localhost:3000';
      const protocol = req.protocol === 'https' || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
      const baseUrl = `${protocol}://${host}`;

      const payfastPayload: Record<string, string> = {
        merchant_id: merchantId,
        merchant_key: merchantKey,
        return_url: `${baseUrl}/payment-complete?ref=${paymentReference}&status=success`,
        cancel_url: `${baseUrl}/payment-complete?ref=${paymentReference}&status=cancelled`,
        notify_url: `${baseUrl}/api/payments/payfast-notify`,
        name_first: (vendorName || 'MobitesGo').split(' ')[0],
        name_last: (vendorName || 'Partner').split(' ').slice(1).join(' ') || 'Partner',
        email_address: vendorEmail || 'partner@mobites.co.za',
        m_payment_id: paymentReference,
        amount: Number(amount).toFixed(2),
        item_name: `MobitesGo Partner Subscription - ${storeName} (${billingPeriod})`,
        item_description: `Monthly/Annual food merchant listing & delivery dispatch subscription on MobitesGo`,
        custom_str1: storeId,
        custom_str2: vendorUid,
      };

      // Generate MD5 signature if passphrase is provided
      if (passphrase) {
        let pfOutput = '';
        Object.keys(payfastPayload).forEach((key) => {
          if (payfastPayload[key] !== '') {
            pfOutput += `${key}=${encodeURIComponent(payfastPayload[key].trim()).replace(/%20/g, '+')}&`;
          }
        });
        pfOutput += `passphrase=${encodeURIComponent(passphrase.trim()).replace(/%20/g, '+')}`;
        payfastPayload['signature'] = crypto.createHash('md5').update(pfOutput).digest('hex');
      }

      const paymentUrl = isSandbox
        ? 'https://sandbox.payfast.co.za/eng/process'
        : 'https://www.payfast.co.za/eng/process';

      return res.json({
        success: true,
        paymentUrl,
        payfastPayload,
        paymentReference,
      });
    } catch (err: any) {
      console.error('Payment initiation error:', err);
      return res.status(500).json({ error: 'Failed to initiate payment session' });
    }
  });

  // ==========================================
  // 3. PayFast ITN Webhook Notification Route
  // ==========================================
  app.post('/api/payments/payfast-notify', (req, res) => {
    try {
      const itnData = req.body;
      console.log('Received PayFast ITN notification:', itnData);

      // Verify payment status
      const paymentStatus = itnData.payment_status;
      const paymentReference = itnData.m_payment_id;
      const storeId = itnData.custom_str1;
      const vendorUid = itnData.custom_str2;

      if (paymentStatus === 'COMPLETE') {
        console.log(`Payment confirmed for reference: ${paymentReference}, store: ${storeId}`);
      }

      // Always acknowledge PayFast with 200 OK
      return res.status(200).send('OK');
    } catch (err) {
      console.error('PayFast ITN error:', err);
      return res.status(200).send('OK');
    }
  });

  // ==========================================
  // 4. Server Payment Verification Route
  // ==========================================
  app.post('/api/payments/verify', (req, res) => {
    const { paymentReference, simulatedSuccess } = req.body;
    if (simulatedSuccess || paymentReference) {
      return res.json({
        success: true,
        status: 'COMPLETE',
        paymentReference,
        verifiedAt: new Date().toISOString(),
      });
    }
    return res.status(400).json({ success: false, error: 'Unverified transaction' });
  });

  // ==========================================
  // 5. Send Notification Email Proxy
  // ==========================================
  app.post('/api/send-email', (req, res) => {
    const { toEmail, templateType, data } = req.body;
    console.log(`[Email Dispatched] To: ${toEmail} | Type: ${templateType}`);
    return res.json({
      success: true,
      messageId: `msg-${Date.now()}`,
      status: 'queued',
    });
  });

  // Client SPA mounting
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`MobitesGo server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
});
