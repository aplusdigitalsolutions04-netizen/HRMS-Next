// @ts-nocheck
import { withApiLog } from '@/lib/api-log';
import { NextRequest, NextResponse } from 'next/server';
import { checkLoginOtp, resendLoginOtp } from '@/lib/login-otp';
import { clientIp } from '@/lib/login-guard';

// Second step of the sign-in: { challenge, code } finishes it (the answer is the same as /api/token gives); { challenge, resend: true } mails a new code.
async function POST_handler(req: NextRequest) {
  try {
    const b = await req.json().catch(() => ({}));
    const challenge = String(b.challenge || '');
    if (!challenge) return NextResponse.json({ detail: 'This sign-in has expired. Please sign in again.' }, { status: 410 });
    if (b.resend) {
      const r = await resendLoginOtp(challenge);
      if (r.error) return NextResponse.json({ detail: r.error }, { status: r.status || 400 });
      return NextResponse.json({ message: 'A new code has been sent.' });
    }
    const r = await checkLoginOtp(challenge, String(b.code || ''));
    if (r.error) return NextResponse.json({ detail: r.error }, { status: r.status || 401 });
    return NextResponse.json(r.payload);
  } catch (e: any) {
    console.error('[api/token/otp]', e?.message || e);
    return NextResponse.json({ detail: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
export const POST = withApiLog(POST_handler);
