// Screen · Verify code (OTP) — no mockup; dark style per design/TOKENS.md
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { router } from 'expo-router';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslation } from 'react-i18next';
import { AppText, Button, TextField } from '@/components/ui';
import { sizes, spacing } from '@/theme/tokens';
import { emailRedirectTo, supabase } from '@/lib/supabase';
import { AuthShell } from '@/features/auth/AuthShell';
import { otpSchema, type OtpForm } from '@/features/auth/validation';
import { DEMO_CODE, isDemoPhone } from '@/features/auth/demoPersonas';
import { getPendingLogin } from '@/features/auth/pending';
import { startAdminLogin, verifyAdminLogin } from '@/features/auth/adminLogin';
import { kindOf, signInFailure } from '@/features/auth/signInError';

// "Paste code" needs expo-clipboard (in builds after 1.1): hidden where the native part is missing
const canPaste = Platform.OS === 'web' || !!requireOptionalNativeModule('ExpoClipboard');

export default function VerifyScreen() {
  const { t } = useTranslation();
  const pending = getPendingLogin();
  const phone = pending?.phone ?? '';
  const email = pending?.email ?? '';
  // super admin: the code from admin-login (sent to their email)
  const adminUser = pending?.admin ?? '';
  const demo = __DEV__ && !!phone && isDemoPhone(phone);

  // opened without a pending sign-in (e.g. app reloaded on this screen) → start over
  useEffect(() => {
    if (!phone && !email && !adminUser) router.replace('/sign-in');
  }, [phone, email, adminUser]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { control, handleSubmit, formState, setValue } = useForm<OtpForm>({
    resolver: zodResolver(otpSchema),
    defaultValues: { code: demo ? DEMO_CODE : '' },
  });

  const onSubmit = handleSubmit(async ({ code }) => {
    setServerError(null);
    if (adminUser) {
      try {
        const res = await verifyAdminLogin(adminUser, code);
        if (!res.ok) setServerError(signInFailure(t, 'admin', { name: 'AdminLogin', status: res.status ?? 401, message: `admin-login verify ${res.status ?? ''}` }));
      } catch (e) {
        setServerError(signInFailure(t, 'admin', e));
      }
      return;
    }
    // every failure says its cause with a ref, and is logged (Apple, 11 Nov: the iPad showed only "an error")
    try {
      const { error } = phone
        ? await supabase.auth.verifyOtp({ phone, token: code, type: 'sms' })
        : await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
      if (!error) return;
      if (!email || kindOf('verify', error) === 'network') return void setServerError(signInFailure(t, 'verify', error, email || undefined));
      // not the emailed code → the review login's fixed code (or the temporary shared one): quick-login turns it
      // into a one-time sign-in token
      const { data, error: fnError } = await supabase.functions.invoke<{ token_hash: string }>('quick-login', { body: { email, code } });
      if (fnError || !data?.token_hash) return void setServerError(signInFailure(t, 'quick_login', fnError ?? new Error('no token'), email));
      const res = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: 'magiclink' });
      if (res.error) setServerError(signInFailure(t, 'verify', res.error, email));
      // on success the auth guard in app/_layout.tsx swaps to the app automatically
    } catch (e) {
      setServerError(signInFailure(t, phone ? 'verify' : 'quick_login', e, email || undefined));
    }
  });

  // demo personas: the code is fixed, so sign straight in
  const autoSubmitted = useRef(false);
  useEffect(() => {
    if (demo && !autoSubmitted.current) {
      autoSubmitted.current = true;
      onSubmit();
    }
  }, [demo, onSubmit]);

  const resend = async () => {
    setServerError(null);
    setNotice(null);
    if (adminUser) {
      const { data, status } = await startAdminLogin(adminUser);
      if (data) setNotice(t('auth.resent'));
      else setServerError(signInFailure(t, 'admin', { name: 'AdminLogin', status, message: `admin-login resend ${status ?? ''}` }));
      return;
    }
    try {
      const { error } = phone
        ? await supabase.auth.signInWithOtp({ phone })
        : await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: emailRedirectTo() } });
      if (error) setServerError(signInFailure(t, 'resend', error, email || undefined));
      else setNotice(t('auth.resent'));
    } catch (e) {
      setServerError(signInFailure(t, 'resend', e, email || undefined));
    }
  };

  return (
    <AuthShell
      title={t('auth.codeTitle')}
      hint={demo ? t('auth.demoCodeHint') : adminUser ? t('auth.codeHintAdmin') : t('auth.codeHint', { to: `⁦${phone || email}⁩` })}
    >
      <Controller
        control={control}
        name="code"
        render={({ field }) => (
          <TextField
            label={t('auth.codeLabel')}
            code
            placeholder="••••••"
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            autoFocus
            maxLength={6}
            style={{ letterSpacing: 8 }}
            value={field.value}
            onChangeText={(v) => {
              field.onChange(v);
              if (v.length === 6) onSubmit();
            }}
            onSubmitEditing={() => onSubmit()}
            error={formState.errors.code?.message ? t(formState.errors.code.message) : serverError ?? undefined}
          />
        )}
      />
      {/* copied the code from the email: one tap fills it in and signs in */}
      {canPaste && (
        <Button
          label={t('auth.pasteCode')}
          variant="outline"
          onPress={async () => {
            // it used to do nothing when the copied code had spaces, Arabic digits or nothing was copied: now it reads
            // all of those, and says so when there's no code to paste
            setServerError(null);
            let text = '';
            try {
              const Clipboard = require('expo-clipboard') as typeof import('expo-clipboard');
              text = (await Clipboard.getStringAsync()) || '';
            } catch {
              // no clipboard access: same as nothing copied
            }
            const western = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
            const digits = western.match(/\d(?:[\s-]?\d){5}/)?.[0].replace(/\D/g, '');
            if (!digits) return void setServerError(t('auth.nothingToPaste'));
            setValue('code', digits);
            onSubmit();
          }}
        />
      )}
      <Button label={t('auth.verify')} onPress={onSubmit} loading={formState.isSubmitting} />
      {notice && (
        <AppText variant="caption" color="green">
          {notice}
        </AppText>
      )}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <LinkButton label={t('auth.changeEmail')} onPress={() => router.back()} />
        <LinkButton label={t('auth.resend')} onPress={resend} />
      </View>
    </AuthShell>
  );
}

function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={{ minHeight: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.xs }}
    >
      <AppText variant="small" color="primary" weight="bold">
        {label}
      </AppText>
    </Pressable>
  );
}
