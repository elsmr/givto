import { Alert, AlertDescription } from '@/components/ui/alert';
import { FlowPage, MessageCard } from '@/components/shell/flow-page';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { LogoAnimation } from '@/components/logo-animation/logo-animation';
import { authClient } from '@/lib/client/auth';
import { useTRPC } from '@/lib/client/trpc';
import { PersonName } from '@/lib/schema/common';
import type { JoinPreview } from '@/lib/server/join-preview';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState } from 'react';
import { appErrorCode, knownAppError } from '../group/app-error-code';
import { fieldIssue, type FieldIssue } from '../group/field-issue';
import { GoogleSignIn } from '../auth/google-sign-in';
import { EmailCodeForm } from './email-code-form';
import { JoinIntro } from './join-intro';
import { useEmailCode } from './use-email-code';

const knownErrors = ['INVITE_INVALID', 'INVITE_EMAIL_MISMATCH', 'RATE_LIMITED', 'NAME_TAKEN', 'ALREADY_MEMBER'] as const;

type InviteFlowProps = { slug: string; token: string; preview: JoinPreview & { invite: { email: string } } };

/**
 * Email invite (45, secondary): bound to one address, single-use; accept to land on the group (saying your name if the
 * account has none, or when someone in the group already has it, 105), or decline (48) after confirming (115).
 */
export const InviteFlow = ({ slug, token, preview }: InviteFlowProps) => {
  const t = useTranslations('join');
  const tIssues = useTranslations('group.issues');
  const trpc = useTRPC();
  const router = useRouter();
  const session = authClient.useSession();
  const [name, setName] = useState('');
  const [ownName, setOwnName] = useState(false);
  const [nameIssue, setNameIssue] = useState<FieldIssue | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const emailCode = useEmailCode(router.asPath);
  const accept = useMutation(
    trpc.invite.accept.mutationOptions({
      onSuccess: () => {
        void session.refetch();
        void router.push(`/g/${slug}`);
      },
      // Just verified: make sure the form sees the signed-in account it now asks the name for.
      onError: (error) => {
        if (appErrorCode(error) === 'NAME_REQUIRED') void session.refetch();
        // Someone here goes by the account's name: ask for one for this group, starting from it. A typed name stays.
        const accountName = session.data?.user.name;
        if (appErrorCode(error) === 'NAME_TAKEN' && !ownName && accountName) {
          setOwnName(true);
          setName(accountName);
        }
      },
    })
  );
  const decline = useMutation(trpc.invite.decline.mutationOptions());
  const { email } = preview.invite;

  if (session.isPending) return <LogoAnimation variant="loading" />;
  if (decline.isSuccess) {
    return (
      <FlowPage title={t('invite.declined-title')}>
        <MessageCard
          actions={
            <Link href={session.data ? '/app' : '/'} className={buttonVariants()}>
              {t('invite.home')}
            </Link>
          }
        >
          <p>{t('invite.declined', { organizer: preview.organizerFirstName })}</p>
        </MessageCard>
      </FlowPage>
    );
  }

  const signedInEmail = session.data?.user.email ?? null;
  const askName = signedInEmail === email && (!session.data?.user.name || ownName);
  const acceptInvite = () => accept.mutate({ groupSlug: slug, token, ...(askName && { name }) });
  /** Runs `next` once the name, when asked, is valid. */
  const withName = (next: () => void) => {
    const issue = askName ? fieldIssue(PersonName, name) : null;
    setNameIssue(issue);
    if (!issue) next();
  };
  const send = async () => {
    setCodeSent(await emailCode.send(email));
  };
  const verify = async (otp: string) => {
    if (await emailCode.verify(email, otp)) acceptInvite();
  };
  const error = accept.error;
  const errorCode = error && appErrorCode(error) !== 'NAME_REQUIRED' && knownAppError(error, knownErrors);
  const busy = emailCode.busy || accept.isPending || accept.isSuccess || decline.isPending;

  return (
    <JoinIntro preview={preview}>
      {errorCode && (
        <Alert variant="danger">
          <AlertDescription>{t(`errors.${errorCode}`, { name: accept.variables?.name ?? session.data?.user.name ?? '' })}</AlertDescription>
        </Alert>
      )}
      {codeSent && !signedInEmail ? (
        <EmailCodeForm
          email={email}
          busy={busy}
          error={emailCode.error}
          submitLabel={t('details.join')}
          onVerify={verify}
          onResend={() => void send()}
          onChangeEmail={() => setCodeSent(false)}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <p>{signedInEmail && signedInEmail !== email ? t('invite.other-account', { email, signedInEmail }) : t('invite.for', { email })}</p>
          {askName && (
            <Field data-invalid={nameIssue ? 'true' : undefined}>
              <FieldLabel htmlFor="person-name" hint={t('details.name-help')}>
                {t('details.name')}
              </FieldLabel>
              <Input
                id="person-name"
                required
                maxLength={50}
                autoComplete="name"
                value={name}
                aria-invalid={nameIssue ? 'true' : undefined}
                aria-describedby={nameIssue ? 'person-name-error' : undefined}
                onChange={(event) => setName(event.target.value)}
              />
              {nameIssue && <FieldError id="person-name-error">{tIssues(nameIssue)}</FieldError>}
            </Field>
          )}
          {emailCode.error && <p className="text-danger">{t(`code.errors.${emailCode.error}`)}</p>}
          <div className="flex flex-col gap-3 xs:flex-row xs:flex-wrap">
            {signedInEmail === email && (
              <Button size="lg" disabled={busy} onClick={() => withName(acceptInvite)}>{t('details.join')}</Button>
            )}
            {!signedInEmail && (
              <Button size="lg" disabled={busy} onClick={() => void send()}>{t('invite.send-code')}</Button>
            )}
            {signedInEmail && signedInEmail !== email && (
              <Button size="lg" disabled={busy} onClick={() => void authClient.signOut()}>{t('invite.sign-out')}</Button>
            )}
            <Dialog>
              <DialogTrigger render={<Button size="lg" variant="neutral" disabled={busy} />}>{t('invite.decline')}</DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{t('invite.decline-title')}</DialogTitle>
                  <DialogDescription>
                    {t('invite.decline-description', { group: preview.groupName })}
                    {preview.inDraw && ` ${t('invite.decline-drawn')}`}
                  </DialogDescription>
                </DialogHeader>
                {decline.error && (
                  <p role="alert" className="text-danger">
                    {t(`errors.${knownAppError(decline.error, knownErrors)}`, { name: '' })}
                  </p>
                )}
                <DialogFooter>
                  <DialogClose render={<Button variant="neutral" />}>{t('invite.decline-cancel')}</DialogClose>
                  <Button variant="danger" disabled={busy} onClick={() => decline.mutate({ groupSlug: slug, token })}>
                    {t('invite.decline-confirm')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
          {!signedInEmail && <GoogleSignIn callbackURL={router.asPath} />}
        </div>
      )}
    </JoinIntro>
  );
};
