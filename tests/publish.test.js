'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { validateDraft, publish, flatten } = require('../scripts/lib/publish');
const { issueType, issueOwner, parentOf } = require('../scripts/lib/model');

const verifyT1 = { kind: 'T1', profile: 'unit' };

function draft(overrides = {}) {
  return {
    assignee: 'dongq',
    sprint: '2026-S10',
    story: { id: 'S', title: 'Login', verify: verifyT1 },
    milestones: [{
      id: 'M1',
      title: 'Backend',
      verify: verifyT1,
      tasks: [
        { id: 'T1', title: 'Model', acceptance: ['a'], scope: ['src/model/**'], verify: verifyT1 },
        { id: 'T2', title: 'API', acceptance: ['b'], scope: ['src/api/**'], verify: verifyT1, dependsOn: ['T1'] }
      ]
    }],
    ...overrides
  };
}

function fakeHost() {
  const issues = [];
  const labels = [];
  return {
    issues,
    labels,
    ensureLabels: n => labels.push(...n),
    createIssue: ({ title, body, labels: l, assignee }) => {
      issues.push({ number: issues.length + 1, title, body, labels: l.map(name => ({ name })), assignees: assignee ? [{ login: assignee }] : [], state: 'open' });
      return issues.length;
    },
    updateIssueBody: (n, body) => { issues[n - 1].body = body; }
  };
}

test('valid draft passes validation', () => {
  assert.deepStrictEqual(validateDraft(draft()), []);
});

test('assignee, acceptance, scope and verify profile are mandatory', () => {
  const d = draft({ assignee: '' });
  d.milestones[0].tasks[0].acceptance = [];
  d.milestones[0].tasks[0].scope = [];
  d.milestones[0].tasks[1].verify = { kind: 'T1' };
  const errors = validateDraft(d).join('\n');
  assert.match(errors, /assignee is required/);
});

test('missing acceptance/scope/profile are each reported', () => {
  const d = draft();
  d.milestones[0].tasks[0].acceptance = [];
  d.milestones[0].tasks[0].scope = [];
  d.milestones[0].tasks[1].verify = { kind: 'T1' };
  const errors = validateDraft(d).join('\n');
  assert.match(errors, /task T1: acceptance criteria are required/);
  assert.match(errors, /task T1: scope/);
  assert.match(errors, /task T2: verify.profile is required for T1/);
});

test('T3 needs no profile; unknown kind is rejected', () => {
  const d = draft();
  d.milestones[0].tasks[0].verify = { kind: 'T3' };
  assert.deepStrictEqual(validateDraft(d), []);
  d.milestones[0].tasks[0].verify = { kind: 'T9' };
  assert.match(validateDraft(d).join('\n'), /verify.kind must be one of/);
});

test('dependsOn must reference a task in the draft; cycles are rejected', () => {
  const d = draft();
  d.milestones[0].tasks[1].dependsOn = ['NOPE'];
  assert.match(validateDraft(d).join('\n'), /dependsOn NOPE/);
  const c = draft();
  c.milestones[0].tasks[0].dependsOn = ['T2'];
  assert.throws(() => flatten(c), /cycle/);
});

test('dry-run creates nothing', () => {
  const host = fakeHost();
  const result = publish(host, draft());
  assert.strictEqual(result.dryRun, true);
  assert.strictEqual(host.issues.length, 0);
  assert.strictEqual(result.plan.length, 4);
});

test('a mockup story preserves its approved merge mode and delivery scope on publication', () => {
  const delivery = '## Delivery\n\n- Verify three appointment cards in a desktop and mobile viewport.\n- Deliver index.html and screenshots.';
  for (const mergeMode of ['approve-each', 'auto-when-verified']) {
    const plan = draft();
    Object.assign(plan.story, { title: 'Appointment dashboard mockup', kind: 'design', body: delivery, mergeMode });
    plan.milestones[0].tasks = [{
      id: 'T1', kind: 'design', title: 'Implement and verify the mockup',
      acceptance: ['Run node verify.mjs and confirm the three cards have confirmation controls.'],
      scope: ['index.html', 'verify.mjs'], verify: verifyT1,
    }];
    const host = fakeHost();
    assert.strictEqual(publish(host, plan).ok, true);
    assert.deepStrictEqual(host.issues, []);
    assert.strictEqual(publish(host, plan, { apply: true }).ok, true);
    assert.ok(host.issues[0].body.startsWith(delivery));
    assert.ok(host.issues[0].body.includes(`\nMerge-Mode: ${mergeMode}\n`));
    assert.match(host.issues[2].body, /node verify\.mjs/);
    assert.match(host.issues[2].body, /Scope: index\.html, verify\.mjs/);
  }
});

test('apply creates parents first, links children, labels with sprint and assignee', () => {
  const host = fakeHost();
  const result = publish(host, draft(), { apply: true, orchestrator: 'session-abc' });
  assert.strictEqual(result.ok, true);
  const [story, milestone, t1, t2] = host.issues;
  assert.strictEqual(issueType(story), 'story');
  assert.strictEqual(issueType(milestone), 'milestone');
  assert.strictEqual(issueOwner(t1), 'dongq');
  assert.strictEqual(parentOf(milestone), story.number);
  assert.strictEqual(parentOf(t1), milestone.number);
  assert.match(t2.body, /Depends-On: #3/);
  assert.match(t1.body, /Verify-Profile: unit/);
  assert.match(t1.body, /Scope: src\/model\/\*\*/);
  assert.match(story.body, /Orchestrator: session-abc/);
  assert.match(story.body, /- \[ \] #2 Backend/);
  assert.match(milestone.body, /- \[ \] #3 Model/);
  assert.match(milestone.body, /- \[ \] #4 API/);
  assert.ok(host.labels.includes('sprint:2026-S10'));
});

test('resuming with saved state creates no duplicates', () => {
  const host = fakeHost();
  const state = { numbers: {} };
  publish(host, draft(), { apply: true, state });
  const before = host.issues.length;
  publish(host, draft(), { apply: true, state });
  assert.strictEqual(host.issues.length, before);
});

test('invalid draft is never published', () => {
  const host = fakeHost();
  const result = publish(host, draft({ assignee: '' }), { apply: true });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(host.issues.length, 0);
});

test('issueOwner prefers the assignee and falls back to the owner label', () => {
  assert.strictEqual(issueOwner({ assignees: [{ login: 'a' }], labels: [{ name: 'owner:b' }] }), 'a');
  assert.strictEqual(issueOwner({ assignees: [], labels: [{ name: 'owner:b' }] }), 'b');
  assert.strictEqual(issueOwner({ labels: [] }), null);
});

test('a scope path with parentheses reads back from the published Scope line unchanged', () => {
  const { renderBody } = require('../scripts/lib/publish');
  const { scopeParts } = require('../scripts/lib/weaken');
  const scope = ['src/app/(auth)/actions.ts', 'app/(group)/[id]/page.tsx', 'tests/auth/**'];
  const body = renderBody({ key: 'T1', type: 'task', parent: null, node: { acceptance: ['a'], verify: { kind: 'T0' }, scope } }, new Map());
  assert.deepStrictEqual(scopeParts(body), { globs: scope, ignored: [] });
});
