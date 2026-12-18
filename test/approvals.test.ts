import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LISTING, PERSON, refused, world } from './helpers/fixtures.ts';

test('P2-1 submission details are refused without an approval', async (t) => {
  const { agent, find } = await world(t);
  assert.throws(() => agent.getStepDetails(find(), 'request'), refused('not_approved'));
});

test('P2-1 searching gives only the basics, not the street, phone, email or ZIP', async (t) => {
  const { agent } = await world(t);
  const shared = JSON.stringify(agent.getSearchDetails('fakebroker'));
  for (const secret of [PERSON.street, PERSON.phone, PERSON.email, PERSON.zip]) assert.ok(!shared.includes(secret));
});

test('P2-2 an approval covers one whole submission, each step once', async (t) => {
  const { agent, owner, find } = await world(t);
  const id = find();
  owner.approve([id]);
  assert.deepEqual(agent.getStepDetails(id, 'request').details, { first_name: 'Quillon', last_name: 'Testerby', email: PERSON.email });
  assert.throws(() => agent.getStepDetails(id, 'request'), refused('already_used'));
  assert.deepEqual(agent.getStepDetails(id, 'removal_form').details, { street: PERSON.street, city: PERSON.city, state: 'IL' });
  assert.throws(() => agent.getStepDetails(id, 'request'), refused('already_used'));
  agent.recordSubmission(id, 'accepted', 'Confirmed');
  assert.throws(() => agent.getStepDetails(id, 'removal_form'), refused('not_approved'));
});

test('P2-2 an approval stops working after 7 days, even halfway through, and can be renewed', async (t) => {
  const { agent, owner, find, time } = await world(t);
  const id = find();
  owner.approve([id]);
  time.pass(6.9);
  agent.getStepDetails(id, 'request');
  time.pass(0.2);
  assert.throws(() => agent.getStepDetails(id, 'removal_form'), refused('approval_expired'));
  assert.equal(agent.getPending().waiting_for_user[0]?.listing_id, id);
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
});

test('P2-3 an approval does not carry over to another listing or broker', async (t) => {
  const { agent, owner, find } = await world(t);
  const approved = find();
  const sameBroker = find('fakebroker', { ...LISTING, url: 'https://www.fakebroker.test/Q-Testerby/p999' });
  const otherBroker = find('otherbroker');
  owner.approve([approved]);
  assert.throws(() => agent.getStepDetails(sameBroker, 'request'), refused('not_approved'));
  assert.throws(() => agent.getStepDetails(otherBroker, 'request'), refused('not_approved'));
});

test('P2-3 an extra detail (the ZIP code case) stops everything until it is approved', async (t) => {
  const { agent, owner, find } = await world(t);
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  assert.ok(!('zip' in agent.getStepDetails(id, 'removal_form').details));
  assert.equal(agent.reportExtraDetails(id, 'removal_form', ['zip'], 'It also wants a ZIP code').status, 'needs_you');
  assert.throws(() => agent.getStepDetails(id, 'removal_form'), refused('not_approved'));

  const shown = owner.review()[0]!.steps.find((s) => s.id === 'removal_form')!;
  assert.ok(shown.details.some((d) => d.field === 'zip' && d.value === PERSON.zip));
  owner.approve([id]);
  // A failed attempt must not forget the ZIP code.
  agent.getStepDetails(id, 'request');
  agent.recordSubmission(id, 'failed', 'The site timed out');
  owner.approve([id]);
  assert.equal(agent.getStepDetails(id, 'removal_form').details.zip, PERSON.zip);
});

test('a second extra detail keeps the first one (the ZIP, then phone case)', async (t) => {
  const { agent, owner, find } = await world(t);
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  agent.reportExtraDetails(id, 'removal_form', ['zip'], 'It wants a ZIP code');
  owner.approve([id]);
  assert.equal(agent.getStepDetails(id, 'removal_form').details.zip, PERSON.zip);
  agent.reportExtraDetails(id, 'removal_form', ['phone'], 'It also wants a phone number');
  owner.approve([id]);
  const details = agent.getStepDetails(id, 'removal_form').details;
  assert.deepEqual([details.zip, details.phone], [PERSON.zip, PERSON.phone]);
});

test('P2-3 something Zephorget never shares cannot be approved at all', async (t) => {
  const { agent, owner, find } = await world(t);
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  agent.reportExtraDetails(id, 'removal_form', ['ssn'], 'It wants a Social Security number');
  assert.throws(() => owner.approve([id]), refused('manual_step'));
});

test('P2-3 changing the profile or recipe after approving cancels the approval', async (t) => {
  const { agent, owner, find, book } = await world(t);
  const id = find();
  owner.approve([id]);
  owner.saveProfile({ ...PERSON, street: '99 Changed Road' });
  assert.throws(() => agent.getStepDetails(id, 'request'), refused('approval_changed'));
  owner.approve([id]);
  book.get('fakebroker')!.allowed_domains.push('elsewhere.test');
  assert.throws(() => agent.getStepDetails(id, 'request'), refused('approval_changed'));
});

test('a new label or note on a site does not cancel an approval', async (t) => {
  const { agent, owner, find, book } = await world(t);
  const id = find();
  owner.approve([id]);
  const r = book.get('fakebroker')!;
  book.set('fakebroker', { ...r, last_tested: '2026-12-16', accepted_on: '2026-12-16', confirmed_on: '2026-12-16', link_checked: '2026-12-16', notes: 'New note', search_tips: 'New tip' });
  assert.ok(agent.getStepDetails(id, 'request'));
});

test('approval modes: one list by default, one at a time when strict', async (t) => {
  const { agent, owner, find, submit } = await world(t);
  const [a, b] = [find(), find('otherbroker')];
  owner.saveSettings({ approval_mode: 'every_submission' });
  assert.throws(() => owner.approve([a, b]), refused('one_at_a_time'));
  owner.approve([a]);
  assert.throws(() => owner.approve([b]), refused('one_at_a_time'));
  submit(a);
  owner.approve([b]);
  owner.saveSettings({ approval_mode: 'once_per_run' });
  const c = find('fakebroker', { ...LISTING, url: 'https://www.fakebroker.test/other' });
  assert.equal(owner.approve([b, c]).length, 2);
  assert.equal(agent.getPending().approved.length, 2);
});

test('uncertain matches start unticked, and missing details are named', async (t) => {
  const { owner, find } = await world(t);
  const id = find('fakebroker', { ...LISTING, match: 'uncertain' as never });
  assert.equal(owner.review()[0]!.ticked, false);
  const { street: _, ...noStreet } = PERSON;
  owner.saveProfile(noStreet);
  assert.throws(() => owner.approve([id]), (e: Error) => /street/.test(e.message));
});

test('the profile cannot hold an SSN, ID or relatives', async (t) => {
  const { owner } = await world(t);
  for (const extra of [{ ssn: '000-00-0000' }, { passport: 'X1' }, { relatives: ['Someone'] }]) {
    assert.throws(() => owner.saveProfile({ ...PERSON, ...extra }));
  }
});

test('the inbox link can only point at a webmail site, and Claude gets it with the email step', async (t) => {
  const { agent, owner, find, store } = await world(t);
  owner.saveSettings({ inbox_url: 'mail.google.com/mail/u/2/#inbox' });
  assert.equal(store.settings().inbox_url, 'https://mail.google.com/mail/u/2/');
  for (const bad of ['https://evil.test/mail', 'http://mail.google.com/mail/u/0/', 'https://mail.google.com.evil.test/', 'https://user:pw@mail.google.com/', 'javascript:alert(1)']) {
    assert.throws(() => owner.saveSettings({ inbox_url: bad }), refused('bad_setting'), bad);
  }
  assert.equal(store.settings().inbox_url, 'https://mail.google.com/mail/u/2/', 'a refused link changes nothing');
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  assert.equal(agent.getStepDetails(id, 'open_email').inbox_url, 'https://mail.google.com/mail/u/2/');
  assert.equal(agent.getPending().inbox_url, 'https://mail.google.com/mail/u/2/', 'also for checks and replies');
  owner.saveSettings({ inbox_url: '' });
  assert.equal(store.settings().inbox_url, '');
});
