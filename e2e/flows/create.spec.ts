// Link-first create (45): name the Secret Santa, verify the organizer's email with the code from the
// mail mock, share the link; a second browser joins through it, with and without the organizer's approval.
import type { Page } from '@playwright/test';
import { expect, latestMail, ok, readSignInMail, test, uniqueEmail } from '../fixtures';
import { inviteTokenFrom } from '../api/s1-group';

/** Enters the code from the newest sign-in mail to `email`. */
const enterCode = async (page: Page, email: string, secrets: string[]) => {
  const { code, token } = readSignInMail(await latestMail(email));
  secrets.push(code, token);
  await page.getByLabel('6-digit code').fill(code);
};

/** Signed out on /new, three steps (details, name and email, code) → share screen; returns the join link it shows. */
const createSecretSanta = async (page: Page, name: string, email: string, secrets: string[]) => {
  secrets.push(email);
  await page.goto('/new');
  await expect(page.getByText('Step 1 of 3')).toBeVisible();
  await page.getByLabel("What's your Secret Santa called?").fill(name);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Step 2 of 3')).toBeVisible();
  await page.getByLabel('Your name').fill('Ann');
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText('Step 3 of 3')).toBeVisible();
  await enterCode(page, email, secrets);
  await page.getByRole('button', { name: 'Create Secret Santa' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `${name} is ready!` })).toBeVisible();
  const link = await page.getByLabel('Join link').inputValue();
  expect(link).toMatch(/\/g\/[^/]+\/join\?token=/);
  return link;
};

/** Opens the join link signed out: email → emailed code → Join → name (a new account) → Join. */
const joinWithLink = async (page: Page, link: string, name: string, email: string, secrets: string[]) => {
  secrets.push(email);
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: "You're invited!" })).toBeVisible();
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await enterCode(page, email, secrets);
  await page.getByRole('button', { name: 'Join' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join' }).click();
};

test('create, copy the link, and a second person joins through it', async ({ page, newPage, secrets }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const link = await createSecretSanta(page, 'Cousins', uniqueEmail('ann'), secrets);

  await test.step('copy the link', async () => {
    await page.getByRole('button', { name: 'Copy link' }).click();
    await expect(page.getByText('Link copied')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await page.getByRole('button', { name: 'Show QR code' }).click();
    await expect(page.getByRole('img', { name: 'QR code with the join link for Cousins' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('img', { name: 'QR code with the join link for Cousins' })).toBeHidden();
  });

  const bobPage = await newPage();
  await test.step('Bob joins with the emailed code and lands on the group', async () => {
    await joinWithLink(bobPage, link, 'Bob', uniqueEmail('bob'), secrets);
    await expect(bobPage).toHaveURL(new URL(link).pathname.replace(/\/join$/, ''));
    await expect(bobPage.getByRole('heading', { level: 1, name: 'Cousins' })).toBeVisible();
  });

  await test.step('the organizer sees Bob among the people', async () => {
    await page.getByRole('link', { name: 'Go to your group' }).click();
    await page.getByRole('tab', { name: 'People' }).click();
    await expect(page.getByRole('tabpanel', { name: 'People' }).getByText('Bob', { exact: true })).toBeVisible();
  });
});

test('signed in with a name, the details step creates; invite by email with tags; the invitee picks their name', async ({ page, newPage, signIn, signInPage }) => {
  const [ann, dee] = await Promise.all([signIn('ann'), signIn('dee')]);
  ok(await ann.trpc.mutate('group.create', { name: 'First', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  await signInPage(page, ann);
  await page.goto('/new');
  await page.getByLabel("What's your Secret Santa called?").fill('Second');
  await test.step('time and budget only once asked for; in person unless picked otherwise', async () => {
    await expect(page.getByLabel('Time')).toHaveCount(0);
    await expect(page.getByLabel('Amount')).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'In person' })).toBeChecked();
    await page.getByLabel("When's gift day?").fill('2099-12-24');
    await expect(page.getByLabel("When's gift day?")).toHaveAccessibleDescription('Christmas Eve');
    await page.getByRole('button', { name: 'Time' }).click();
    await page.getByLabel('Time').fill('19:00');
    await page.getByRole('button', { name: 'Budget' }).click();
    await page.getByLabel('Amount').fill('20');
    await page.getByRole('button', { name: 'Range' }).click();
    await page.getByLabel('Up to').fill('30');
    await page.getByRole('radio', { name: 'Online' }).check();
    await expect(page.getByRole('radio', { name: 'Online' })).toBeChecked();
  });
  await page.getByRole('button', { name: 'Create Secret Santa' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Second is ready!' })).toBeVisible();
  const groupSlug = new URL(await page.getByLabel('Join link').inputValue()).pathname.split('/')[2];
  const created = ok(await ann.trpc.query('group.get', { groupSlug }));
  expect(created.members.map((m) => m.name)).toEqual(['Ann']);
  expect(created.edition).toMatchObject({
    giftDay: { date: '2099-12-24', time: '19:00' },
    budget: { amount: 2000, maxAmount: 3000, currency: 'EUR' },
    exchangeMode: 'byPost',
  });

  await test.step('emails become tags: × and Backspace remove them, a non-address stays with a hint', async () => {
    const emails = page.getByLabel('Invite by email');
    await emails.fill(`${dee.email} extra@example.test,`);
    await page.getByRole('button', { name: 'Remove extra@example.test' }).click();
    await emails.fill('oops@example.test,');
    await emails.press('Backspace');
    await expect(page.getByRole('button', { name: 'Remove oops@example.test' })).toHaveCount(0);
    await emails.fill('nope');
    await emails.press('Enter');
    await expect(page.getByText("That's not an email address.")).toBeVisible();
    await emails.fill('');
    await page.getByRole('button', { name: 'Send invite', exact: true }).click();
    await expect(page.getByText('Invite sent', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `Remove ${dee.email}` })).toHaveCount(0);
  });

  const deePage = await newPage();
  await test.step('Dee accepts under the name she gives', async () => {
    await signInPage(deePage, dee);
    await deePage.goto(`/g/${groupSlug}/join?invite=${await inviteTokenFrom(dee.email)}`);
    await deePage.getByLabel('Your name').fill('Dee');
    await deePage.getByRole('button', { name: 'Join' }).click();
    await expect(deePage).toHaveURL(`/g/${groupSlug}`);
    expect(ok(await ann.trpc.query('group.get', { groupSlug })).members.map((m) => m.name)).toEqual(['Ann', 'Dee']);
  });

  await test.step('on the overview, Christmas Eve names gift day; hovering it shows the date and time', async () => {
    await deePage.getByRole('button', { name: 'Christmas Eve' }).hover();
    await expect(deePage.getByRole('dialog')).toHaveText('Thursday, December 24, 2099 · 19:00');
  });
});

test('with approval on, a joiner waits until the organizer lets them in', async ({ page, newPage, secrets }) => {
  const link = await createSecretSanta(page, 'Office', uniqueEmail('ann'), secrets);
  await page.getByRole('link', { name: 'Go to your group' }).click();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByText('Link settings').click();
  const approval = page.getByRole('switch', { name: 'I let people in myself' });
  await approval.click();
  await expect(approval).toBeChecked();

  const bobPage = await newPage();
  await test.step('Bob asks to join', async () => {
    await joinWithLink(bobPage, link, 'Bob', uniqueEmail('bob'), secrets);
    await expect(bobPage.getByRole('heading', { level: 1, name: 'Almost there!' })).toBeVisible();
    await bobPage.getByRole('link', { name: 'Go to my groups' }).click();
    await expect(bobPage.getByRole('heading', { level: 1, name: 'Hi Bob' })).toBeVisible();
    await expect(bobPage.getByRole('heading', { name: 'No groups yet' })).toBeVisible();
  });

  await test.step('the organizer lets Bob in', async () => {
    await page.goto(new URL(link).pathname.replace(/\/join$/, ''));
    await expect(page.getByText('1 person wants to join')).toBeVisible();
    await page.getByRole('button', { name: 'Let in' }).click();
    await expect(page.getByText('1 person wants to join')).toBeHidden();
  });

  await test.step('Bob sees the group', async () => {
    await bobPage.reload();
    const upNext = bobPage.getByRole('region', { name: 'Coming up' });
    await expect(upNext.getByRole('heading', { name: 'Office' })).toBeVisible();
    await upNext.getByRole('link', { name: 'Open group' }).click();
    await expect(bobPage.getByRole('heading', { level: 1, name: 'Office' })).toBeVisible();
  });
});

test('joining under a name someone in the group already has: the joiner picks one for this group', async ({ page, signIn, signInPage }) => {
  const [ann, other] = await Promise.all([signIn('ann'), signIn('other')]);
  const group = ok(await ann.trpc.mutate('group.create', { name: 'Twins', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  ok(await other.trpc.mutate('group.create', { name: 'Elsewhere', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  await signInPage(page, other);
  await page.goto(`/g/${group.slug}/join?token=${group.joinToken}`);
  await expect(page.getByLabel('Your name')).toHaveCount(0);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText("There's already someone called Ann here. Add an initial?")).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('Ann');
  await page.getByLabel('Your name').fill('Ann B');
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page).toHaveURL(`/g/${group.slug}`);
  expect(ok(await ann.trpc.query('group.get', { groupSlug: group.slug })).members.map((m) => m.name)).toEqual(['Ann', 'Ann B']);
  expect(ok(await other.trpc.query('account.get')).name).toBe('Ann');
});

test('a member opening the join link or their used email invite goes straight to the group', async ({ page, signIn, signInPage }) => {
  const [ann, dee] = await Promise.all([signIn('ann'), signIn('dee')]);
  const group = ok(await ann.trpc.mutate('group.create', { name: 'Again', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  ok(await ann.trpc.mutate('invite.send', { groupSlug: group.slug, email: dee.email }));
  const invite = await inviteTokenFrom(dee.email);
  ok(await dee.trpc.mutate('invite.accept', { groupSlug: group.slug, token: invite, name: 'Dee' }));
  await signInPage(page, dee);
  await page.goto(`/g/${group.slug}/join?invite=${invite}`);
  await expect(page).toHaveURL(`/g/${group.slug}`);
  await page.goto(`/g/${group.slug}/join?token=${group.joinToken}`);
  await expect(page).toHaveURL(`/g/${group.slug}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Again' })).toBeVisible();
});

test('joining with a typed name someone in the group already has: what was typed stays to add an initial to', async ({ page, signIn, signInPage }) => {
  const [ann, bob] = await Promise.all([signIn('ann'), signIn('bob')]);
  const group = ok(await ann.trpc.mutate('group.create', { name: 'Typed twins', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  await signInPage(page, bob);
  await page.goto(`/g/${group.slug}/join?token=${group.joinToken}`);
  await page.getByLabel('Your name').fill('Ann');
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText("There's already someone called Ann here. Add an initial?")).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('Ann');
});

test('declining an email invite asks first, and says so when names are drawn already', async ({ page, signIn, secrets }) => {
  const [ann, bob, cee] = await Promise.all([signIn('ann'), signIn('bob'), signIn('cee')]);
  const group = ok(await ann.trpc.mutate('group.create', { name: 'Maybe', organizerName: 'Ann', timeZone: 'Europe/Brussels', exchangeMode: 'inPerson' }));
  for (const [person, name] of [[bob, 'Bob'], [cee, 'Cee']] as const) {
    ok(await person.trpc.mutate('join.accept', { groupSlug: group.slug, token: group.joinToken, name }));
  }
  const gus = uniqueEmail('gus');
  secrets.push(gus);
  ok(await ann.trpc.mutate('invite.send', { groupSlug: group.slug, email: gus }));
  ok(await ann.trpc.mutate('draw.run', { groupSlug: group.slug, editionNumber: 1 }));
  await page.goto(`/g/${group.slug}/join?invite=${await inviteTokenFrom(gus)}`);
  await page.getByRole('button', { name: 'No thanks' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText("Names are drawn already and you're in");
  await dialog.getByRole('button', { name: 'Go back' }).click();
  await expect(dialog).toHaveCount(0);
  expect(ok(await ann.trpc.query('group.get', { groupSlug: group.slug })).members.find((m) => m.name === gus)?.status).toBe('invited');
  await page.getByRole('button', { name: 'No thanks' }).click();
  await dialog.getByRole('button', { name: 'Sit this one out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'No problem!' })).toBeVisible();
  expect(ok(await ann.trpc.query('group.get', { groupSlug: group.slug })).members.find((m) => m.name === gus)?.status).toBe('declined');
});
