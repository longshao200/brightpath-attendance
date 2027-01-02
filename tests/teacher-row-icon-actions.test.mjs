import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
const start = page.indexOf('<TableRow key={String(t.id)}>', page.indexOf('<TableHead>Last Access (MYT)</TableHead>'));
const row = page.slice(start, page.indexOf('</TableRow>', start));
const action = (label) => {
  const at = row.indexOf(`<IconAction label="${label}"`);
  assert.ok(at > 0, `${label} is in the row`);
  return { line: row.slice(row.lastIndexOf('\n', at) + 1, row.indexOf('\n', at)) };
};

test('Teacher row actions are icon-only and keep their handlers', () => {
  assert.doesNotMatch(row, /<Button\b/);
  for (const [label, icon, handler] of [
    ['View', 'Eye', 'setSelectedTeacher(t)'],
    ['Enter Teacher View', 'CircleUserRound', 'enterTeacherView(t)'],
    ['Edit', 'Pencil', 'setEditTeacher(t)'],
    ['Regenerate & Copy Activation Link', 'Copy', 'copyActivationLink(t)'],
    ['Resend Email', 'Mail', 'resendActivationEmail(t)'],
    ['Reset Password', 'KeyRound', 'resetTeacherPassword(t)'],
    ['Restore', 'RotateCcw', 'action: "restore"'],
    ['Remove', 'Archive', 'action: "remove"'],
  ]) {
    const { line } = action(label);
    assert.ok(line.includes(`icon={<${icon} />}`), `${label} icon`);
    assert.ok(line.includes(handler), `${label} handler`);
    assert.ok(line.includes('target={String(t.english_name)}'), `${label} names its Teacher`);
  }
});

test('Teacher row actions keep their status and busy rules', () => {
  assert.match(action('Enter Teacher View').line, /t\.status === "ACTIVE" &&/);
  assert.match(action('Reset Password').line, /t\.status === "ACTIVE" &&.*disabled=\{passwordResetBusy === String\(t\.id\)\}/);
  assert.match(action('Resend Email').line, /t\.status !== "DISABLED" &&.*disabled=\{Boolean\(activationLinkBusy\)\}/);
  assert.match(action('Regenerate & Copy Activation Link').line, /disabled=\{activationLinkBusy === String\(t\.id\)\}/);
});

test('An icon action always has a name for screen readers and a tooltip', () => {
  const source = readFileSync(new URL('../components/icon-action.tsx', import.meta.url), 'utf8');
  assert.match(source, /aria-label=\{`\$\{label\} for \$\{target\}`\}/);
  assert.match(source, /<TooltipContent>\{label\}<\/TooltipContent>/);
});
